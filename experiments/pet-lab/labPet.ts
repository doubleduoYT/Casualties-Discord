/**
 * One continuously animated, touchable articulated pet over the lab
 * transport. Pure (no DOM): the browser page and the Node tests drive it.
 *
 *  - Motion, ragdoll and recovery: the canonical ArticulatedCharacter
 *    (continuous policy, its own fixed 60 Hz solver; presentation rate is
 *    the policy's hz). No second physics system.
 *  - Drawing: ONE mount with 16 stable part keys. Pose changes are transform
 *    batches; skin, face, facing and layer changes are appearance batches.
 *    Never a remount per frame.
 *  - Art: the same skin pipeline as the plugin (loadSkinPack/skinArt) or the
 *    default placeholder art (FACE_ART).
 */
import { ArticulatedCharacter, type CharacterPublication } from "../../src/core/experimental/limbs/character";
import type { CharacterAction, CharacterStance } from "../../src/core/experimental/limbs/animation";
import { KinematicModel, type PartId } from "../../src/core/experimental/limbs";
import { FACE_ART, type FaceName } from "../../src/client/render/articulatedPoses";
import type { PartArt, TextureRef } from "../../src/client/render/limbArt";
import { FAR_SHADE } from "../../src/client/render/limbArt";
import { presentPose, type DrawItem, type Facing } from "../../src/client/render/limbPresentation";
import type { LoadedSkin } from "../../src/client/skins/manifest";
import { skinArt } from "../../src/client/skins/skinArt";
import { ExperimentalBodyCondition, type ConditionInput } from "../../src/core/experimental/limbs/condition";
import { presentBodyCondition, type ConditionPresentation } from "../../src/core/experimental/limbs/conditionPresentation";
import { withConditionOverlays } from "../../src/client/render/conditionArt";
import { GestureController } from "./gestures";
import type { DetailSpec, LabHost, Owner, PartSpec, TransformPatch } from "./labHost";
import { PetPublisher } from "./publisher";

export interface LabPetOptions {
  /** Screen px per model unit. */
  pxPerUnit: number;
  /** Floor line and stage width, screen px. */
  floorY: number;
  stageWidth: number;
  /** Presentation rate (the solver keeps its own 60 Hz). */
  hz?: number;
  reducedMotion?: boolean;
  /** Monotonic milliseconds. */
  now: () => number;
}

/** Transient faces, seconds. */
const FACE_HOLD = { pet: 1.2, recovered: 1.0 };

const norm = (deg: number) => {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return Math.round(d * 100) / 100;
};

export class LabPet {
  readonly model = new KinematicModel();
  readonly character: ArticulatedCharacter;
  readonly publisher: PetPublisher;
  readonly gestures: GestureController;
  readonly owner: Owner;
  private readonly pose: Float32Array;
  private items: DrawItem[] = [];
  private skin: LoadedSkin | null = null;
  private face: FaceName = "normal";
  private faceUntil = 0;
  private transientFace: FaceName | null = null;
  private appearanceKey = "";
  private originX: number;
  private dirty = true;
  /** Isolated #51 synthetic body condition: cosmetic input only, no gameplay authority. */
  readonly body = new ExperimentalBodyCondition();
  private alertness = 1;
  readonly condition: ConditionPresentation = { stance: null, reaction: null, expression: null, strideScale: 1, parts: {} };
  private userStance: CharacterStance = "stand";
  private conditionStance: CharacterStance | null = null;
  private nextPainAt = 0;
  private conditionKey = "";
  readonly log: string[] = [];
  readonly stats = { frames: 0, posesPublished: 0, events: {} as Record<string, number>, recoveries: 0 };

  constructor(
    private readonly host: LabHost,
    private readonly o: LabPetOptions,
  ) {
    this.originX = o.stageWidth / 2;
    const left = (0 - this.originX) / o.pxPerUnit, right = (o.stageWidth - this.originX) / o.pxPerUnit;
    this.character = new ArticulatedCharacter(this.model, { floorY: 0, boundsX: [left, right] }, this.policy());
    this.pose = new Float32Array(this.model.rig.parts.length * 3);
    this.owner = host.connect((e) => this.onPointer(e));
    this.publisher = new PetPublisher(host, this.owner, this.model.rig.parts.map((p) => p.id), () => o.now());
    this.gestures = new GestureController(this.character, () => ({ pxPerUnit: o.pxPerUnit, facingSign: this.character.facing === "left" ? -1 : 1 }), {
      onPet: (part) => {
        if (this.character.react("pet")) this.flash(part === "head" ? "bliss" : "happy", FACE_HOLD.pet);
        this.character.setHeadTarget(part === "head" ? 0.18 : -0.05);
        this.note(`pet ${part}`);
      },
      onGrab: (part) => {
        this.flash("scared", 30);
        this.note(`grab ${part}`);
      },
      onRelease: () => this.note("release"),
      onCancel: () => {
        this.transientFace = null;
        this.dirty = true;
        this.note("gesture cancelled");
      },
      onTap: (part) => this.note(`tap ${part} (menu)`),
    });
  }

  private policy() {
    return { mode: "continuous" as const, hz: this.o.hz ?? 30, reducedMotion: !!this.o.reducedMotion };
  }

  private note(s: string) {
    this.log.push(s);
    if (this.log.length > 40) this.log.shift();
  }

  private flash(face: FaceName, seconds: number) {
    this.transientFace = face;
    this.faceUntil = this.o.now() / 1000 + seconds;
    this.dirty = true;
  }

  // ------------------------------------------------------------ controls

  setSkin(skin: LoadedSkin | null) {
    this.skin = skin;
    if (skin)
      for (const t of skin.textures.values())
        if (!this.host.hasTexture(t.id) && !this.host.uploadTexture(this.owner, t.id, t.width, t.height, t.argb)) {
          this.note(`texture ${t.id} rejected by the host budget; default look`);
          this.skin = null;
          break;
        }
    this.appearanceKey = ""; // force an appearance update (no remount)
    this.dirty = true;
  }

  setFace(face: FaceName) {
    this.face = face;
    this.dirty = true;
  }

  setStance(stance: CharacterStance) {
    this.userStance = stance;
    this.applyStance();
  }

  /** Condition stance wins; walking needs enough leg mobility. */
  private applyStance() {
    let want: CharacterStance = this.conditionStance ?? this.userStance;
    if (want === "walk" && this.condition.strideScale < 0.3) want = "stand";
    if (this.character.setStance(want)) this.note(`stance ${want}`);
    this.dirty = true;
  }

  // ------------------------------------------------------------ isolated body-condition lab (#51)

  setPartCondition(id: PartId, input: ConditionInput) {
    this.body.setPart(id, input);
    this.refreshCondition();
  }

  setAlertness(a: number) {
    this.alertness = Math.max(0, Math.min(1, a));
    this.refreshCondition();
  }

  /** Whole seconds of synthetic recovery (the model caps a call at 300 s). */
  advanceCondition(seconds: number) {
    let left = Math.max(0, Math.floor(seconds));
    while (left > 0) {
      const n = Math.min(300, left);
      this.body.advance(n);
      left -= n;
    }
    this.refreshCondition();
  }

  private refreshCondition() {
    presentBodyCondition(this.body, this.alertness, this.condition);
    const c = this.condition;
    const key = JSON.stringify([c.stance, c.reaction, c.expression, Object.entries(c.parts).sort()]);
    if (key === this.conditionKey) return;
    this.conditionKey = key;
    this.conditionStance = c.stance;
    this.applyStance();
    this.appearanceKey = ""; // per-part variants / overlays changed
    this.dirty = true;
    this.note(`condition: ${c.stance ?? "-"} ${c.expression ?? "-"} parts ${Object.keys(c.parts).length} mobility ${c.strideScale.toFixed(2)}`);
  }

  react(action: CharacterAction) {
    if (this.character.react(action)) this.note(`react ${action}`);
  }

  setFacing(f: Facing) {
    this.gestures.cancel(null);
    if (this.character.setFacing(f)) this.note(`facing ${f}`);
    this.dirty = true;
  }

  setPolicy(hz: number, reducedMotion: boolean) {
    this.o.hz = hz;
    this.o.reducedMotion = reducedMotion;
    this.character.setPolicy(this.policy());
  }

  /** External cancellation: root change, navigation, visibility loss, unload. */
  cancelInteraction(reason: string) {
    this.gestures.cancel(null);
    this.character.clearClock();
    this.note(`cancel: ${reason}`);
  }

  dispose() {
    this.gestures.cancel(null);
    this.publisher.dispose();
    this.host.unload(this.owner);
  }

  // ------------------------------------------------------------ frame

  /** One client frame. `dt` seconds since the previous frame. */
  frame(dt: number) {
    const t = this.o.now() / 1000;
    this.stats.frames++;
    this.gestures.tick(t);
    if (this.condition.reaction === "pain" && t >= this.nextPainAt && this.character.mode === "posed") {
      this.nextPainAt = t + 4; // a bounded cadence, never every frame
      if (this.character.react("pain")) this.note("react pain (condition)");
    }
    const pub: CharacterPublication = this.character.advance(dt);
    if (pub && pub !== "pose") {
      this.stats.events[pub] = (this.stats.events[pub] ?? 0) + 1;
      this.note(`physics: ${pub}`);
      if (pub === "settled" || pub === "timed-out") {
        // Natural standing recovery through the canonical solver.
        if (this.character.recover(pub === "timed-out")) this.stats.recoveries++;
        this.transientFace = "hurt";
        this.faceUntil = t + 30;
      }
      if (pub === "recovered" || pub === "numerical-reset") this.flash("happy", FACE_HOLD.recovered);
    }
    if (this.transientFace && t >= this.faceUntil && this.character.mode === "posed" && this.character.settlement !== "moving") {
      this.transientFace = null;
      this.dirty = true;
    }
    if (pub !== null || this.dirty || this.character.mode !== "posed" || this.gestures.state === "grabbed") this.publishPose();
    this.publisher.flush();
  }

  private currentFace(): FaceName {
    if (this.transientFace) return this.transientFace;
    if (this.condition.expression) return this.condition.expression;
    const clip = this.character.clip;
    if (clip === "sleep") return "sleep";
    if (clip === "incapacitated") return "hurt";
    if (clip === "eat" || clip === "drink") return "eat";
    if (clip === "pain") return "hurt";
    if (clip === "exhausted") return "tired";
    return this.face;
  }

  private publishPose() {
    this.dirty = false;
    this.character.readPose(this.pose);
    const facing = this.character.facing;
    this.items = presentPose(this.model.rig, this.pose, { facing, pxPerUnit: this.o.pxPerUnit, originX: this.originX, originY: this.o.floorY }, this.items);
    const patches: TransformPatch[] = this.items.map((it) => ({ key: it.id, translateX: Math.round(it.cx * 100) / 100, translateY: Math.round(it.cy * 100) / 100, rotation: norm(it.rotationDeg) }));
    this.publisher.setTransforms(patches);
    this.stats.posesPublished++;
    const face = this.currentFace();
    const key = `${face}|${facing}|${this.skin?.id ?? "-"}|${this.conditionKey}`;
    if (key !== this.appearanceKey) {
      this.appearanceKey = key;
      this.publisher.setAppearance(this.specs(face));
    }
  }

  private specs(face: FaceName): Record<string, PartSpec> {
    const parts = this.condition.parts;
    const base: Readonly<Record<string, PartArt>> = this.skin ? skinArt(this.skin, face, this.model.rig, undefined, parts) : FACE_ART[face];
    const art = withConditionOverlays(base, this.model.rig, parts, this.skin);
    const P = this.o.pxPerUnit;
    const tex = (t: TextureRef | undefined) => (t && this.host.hasTexture(t.id) ? t.id : undefined);
    const out: Record<string, PartSpec> = {};
    for (const it of this.items) {
      const a = art[it.id];
      const left = it.mirror && a?.textureLeft !== undefined;
      const box = left ? (a.boxLeft ?? a.box) : a?.box;
      const base: DetailSpec | undefined = a?.texture
        ? { x: (box?.cx ?? 0) * P, y: -(box?.cy ?? 0) * P, w: (box?.w ?? it.w / P) * P, h: (box?.h ?? it.h / P) * P, color: 0, texture: tex(left ? a.textureLeft : a.texture), unflip: left, order: 0 }
        : undefined;
      const details: DetailSpec[] = (a?.details ?? []).map((d) =>
        it.mirror && d.left
          ? { x: d.left.x * P, y: -d.left.y * P, w: d.left.w * P, h: d.left.h * P, color: 0, texture: tex(d.left.texture), unflip: true, order: d.order ?? 0 }
          : { x: d.x * P, y: -d.y * P, w: d.w * P, h: d.h * P, color: d.color, texture: tex(d.texture), order: d.order ?? 0 },
      );
      out[it.id] = { w: it.w, h: it.h, mirror: it.mirror, layer: it.layer, shade: it.far ? FAR_SHADE : 1, color: a?.color ?? 0xffc98b52, base, details };
    }
    return out;
  }

  // ------------------------------------------------------------ touch

  private onPointer(e: { key: string | null; pointerId: number; phase: string; x: number; y: number; t: number }) {
    switch (e.phase) {
      case "down":
        if (e.key) this.gestures.down(e.pointerId, e.key as PartId, e.x, e.y, e.t);
        break;
      case "move":
        this.gestures.move(e.pointerId, e.x, e.y, e.t);
        break;
      case "up":
        this.gestures.up(e.pointerId, e.t);
        break;
      default:
        this.gestures.cancel(e.pointerId);
    }
  }
}
