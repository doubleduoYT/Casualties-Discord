/**
 * Browser page for the pet lab. The page plays the HOST: it hit-tests its
 * own DOM nodes for touch, dispatches/acknowledges batches once per
 * animation frame, and renders only the host's APPLIED state. The pet code
 * (LabPet) never touches the DOM.
 *
 * Browser evidence only. Nothing here is Sunbird or Android.
 */
import { LabHost, type PartSpec, type DetailSpec } from "./labHost";
import { LabPet } from "./labPet";
import { GESTURE } from "./gestures";
import { SkinRegistry } from "../../src/client/skins/registry";
import type { CharacterAction, CharacterStance } from "../../src/core/experimental/limbs/animation";
import { PART_IDS, type PartId } from "../../src/core/experimental/limbs";
import type { ConditionInput } from "../../src/core/experimental/limbs/condition";

const W = 640, H = 340, FLOOR = 300, P = 150;
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const stage = $<HTMLDivElement>("#stage");
const stats = $<HTMLPreElement>("#stats");
const out = $<HTMLOutputElement>("output");
stage.style.cssText += `width:${W}px;height:${H}px`;

// ------------------------------------------------------------ clock
const selftest = new URLSearchParams(location.search).has("selftest");
let virtualMs = performance.now();
const now = () => (selftest ? virtualMs : performance.now());

// ------------------------------------------------------------ host + pet
let host = new LabHost(1);
const skins = new SkinRegistry((id, e) => console.warn(id, e));
let pet = new LabPet(host, { pxPerUnit: P, floorY: FLOOR, stageWidth: W, hz: 30, now });
let hostAcks = true;

// ------------------------------------------------------------ host rendering (applied state only)
const nodes = new Map<string, { el: HTMLDivElement; spec: PartSpec | null; gen: number }>();
const texUrls = new Map<string, string>();

function textureUrl(id: string): string {
  let u = texUrls.get(id);
  if (u) return u;
  const t = host.texture(id);
  if (!t) return "";
  const c = document.createElement("canvas");
  c.width = t.width;
  c.height = t.height;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(t.width, t.height);
  for (let i = 0; i < t.argb.length; i++) {
    const v = t.argb[i];
    img.data[i * 4] = (v >>> 16) & 255;
    img.data[i * 4 + 1] = (v >>> 8) & 255;
    img.data[i * 4 + 2] = v & 255;
    img.data[i * 4 + 3] = v >>> 24;
  }
  ctx.putImageData(img, 0, 0);
  u = c.toDataURL();
  texUrls.set(id, u);
  return u;
}

const css = (argb: number) => `rgba(${(argb >>> 16) & 255},${(argb >>> 8) & 255},${argb & 255},${((argb >>> 24) / 255).toFixed(3)})`;

function detailEl(d: DetailSpec, partW: number, partH: number): HTMLElement {
  const e = document.createElement("div");
  e.style.cssText = `position:absolute;left:${partW / 2 + d.x - d.w / 2}px;top:${partH / 2 + d.y - d.h / 2}px;width:${d.w}px;height:${d.h}px;pointer-events:none;image-rendering:pixelated;`;
  if (d.texture) {
    e.style.backgroundImage = `url(${textureUrl(d.texture)})`;
    e.style.backgroundSize = "100% 100%";
    if (d.unflip) e.style.transform = "scaleX(-1)"; // authored left art: cancel the part's mirror
  } else e.style.background = css(d.color);
  return e;
}

function buildPart(el: HTMLDivElement, s: PartSpec) {
  el.replaceChildren();
  el.style.width = `${s.w}px`;
  el.style.height = `${s.h}px`;
  el.style.zIndex = String(10 + s.layer);
  el.style.filter = s.shade < 1 ? `brightness(${s.shade})` : "";
  const inner = document.createElement("div");
  inner.style.cssText = `position:absolute;inset:0;${s.mirror ? "transform:scaleX(-1);" : ""}`;
  for (const d of s.details) if (d.order < 0) inner.append(detailEl(d, s.w, s.h));
  if (s.base) inner.append(detailEl(s.base, s.w, s.h));
  else {
    const b = document.createElement("div");
    b.style.cssText = `position:absolute;inset:0;background:${css(s.color)};pointer-events:none`;
    inner.append(b);
  }
  for (const d of s.details) if (d.order >= 0) inner.append(detailEl(d, s.w, s.h));
  el.append(inner);
}

function renderHost() {
  const live = host.renderState();
  const seen = new Set<string>();
  for (const m of live) {
    for (const [key, tr] of m.transforms) {
      const id = `${m.generation}:${key}`;
      seen.add(id);
      let n = nodes.get(id);
      if (!n) {
        const el = document.createElement("div");
        el.className = "part";
        el.dataset.key = key;
        el.dataset.gen = String(m.generation);
        stage.append(el);
        n = { el, spec: null, gen: m.generation };
        nodes.set(id, n);
      }
      const spec = m.specs.get(key) ?? null;
      if (spec && spec !== n.spec) {
        buildPart(n.el, spec);
        n.spec = spec;
      }
      if (n.spec && tr.translateX !== undefined) {
        n.el.style.transform = `translate(${tr.translateX! - n.spec.w / 2}px,${tr.translateY! - n.spec.h / 2}px) rotate(${tr.rotation ?? 0}deg)`;
        n.el.style.visibility = "visible";
      } else n.el.style.visibility = "hidden"; // created but not yet positioned: never drawn at 0,0
    }
  }
  for (const [id, n] of nodes) if (!seen.has(id)) (n.el.remove(), nodes.delete(id));
}

// ------------------------------------------------------------ host touch (hit test on its own nodes)
function report(e: PointerEvent, phase: "down" | "move" | "up" | "cancel") {
  const hit = phase === "down" ? (document.elementFromPoint(e.clientX, e.clientY)?.closest(".part") as HTMLElement | null) : null;
  const r = stage.getBoundingClientRect();
  host.pointer({ key: hit?.dataset.key ?? null, generation: hit ? Number(hit.dataset.gen) : null, pointerId: e.pointerId, phase, x: e.clientX - r.left, y: e.clientY - r.top, t: now() / 1000 });
}
stage.addEventListener("pointerdown", (e) => {
  report(e, "down");
  try {
    stage.setPointerCapture(e.pointerId);
  } catch {
    /* synthetic events have no active pointer */
  }
});
stage.addEventListener("pointermove", (e) => report(e, "move"));
stage.addEventListener("pointerup", (e) => report(e, "up"));
stage.addEventListener("pointercancel", (e) => report(e, "cancel"));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pet.cancelInteraction("page hidden");
});

// ------------------------------------------------------------ frame loop
let last = now();
function step(dtMs: number) {
  if (selftest) virtualMs += dtMs;
  const t = now();
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  pet.frame(dt);
  host.hostFrame({ transforms: hostAcks, appearance: hostAcks });
  renderHost();
}
function loop() {
  step(0);
  showStats();
  requestAnimationFrame(loop);
}

function showStats() {
  const p = pet.publisher.stats, c = pet.character;
  stats.textContent = [
    `mode ${c.mode}  clip ${c.clip}  facing ${c.facing}  gesture ${pet.gestures.state}`,
    `mounts ${p.mounts}  generation ${pet.publisher.generation}  live host mounts ${host.liveMounts}`,
    `transform batches ${p.transformBatches} applied ${p.transformApplied} coalesced ${p.coalesced} timed-out ${p.timedOut}`,
    `appearance batches ${p.appearanceBatches} applied ${p.appearanceApplied}  textures ${host.textureUse.count} (${(host.textureUse.bytes / 1024).toFixed(0)} KiB)`,
    `touch delivered ${host.stats.delivered} unattributed downs ${host.stats.unattributedDowns} stale downs ${host.stats.staleDowns}`,
    `condition ${pet.condition.stance ?? "-"} / ${pet.condition.expression ?? "-"}  mobility ${pet.condition.strideScale.toFixed(2)}  marked parts ${Object.entries(pet.condition.parts).map(([k, v]) => `${k}:${v}`).join(" ") || "none"}`,
    `pets ${pet.gestures.stats.pets} grabs ${pet.gestures.stats.grabs} releases ${pet.gestures.stats.releases} cancels ${pet.gestures.stats.cancels} recoveries ${pet.stats.recoveries}`,
    "", ...pet.log.slice(-8),
  ].join("\n");
}

// ------------------------------------------------------------ controls
$<HTMLSelectElement>("#skin").onchange = (e) => pet.setSkin(skins.get((e.target as HTMLSelectElement).value));
$<HTMLSelectElement>("#stance").onchange = (e) => pet.setStance((e.target as HTMLSelectElement).value as CharacterStance);
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-act]")) b.onclick = () => pet.react(b.dataset.act as CharacterAction);
$<HTMLButtonElement>("#face").onclick = () => pet.setFacing(pet.character.facing === "right" ? "left" : "right");
$<HTMLButtonElement>("#root").onclick = () => host.replaceRoot(Math.floor(Math.random() * 1e6) + 2);
$<HTMLInputElement>("#acks").onchange = (e) => (hostAcks = (e.target as HTMLInputElement).checked);
const policy = () => pet.setPolicy(Number($<HTMLSelectElement>("#hz").value), $<HTMLInputElement>("#reduced").checked);
$<HTMLSelectElement>("#hz").onchange = policy;
$<HTMLInputElement>("#reduced").onchange = policy;
$<HTMLButtonElement>("#reload").onclick = () => {
  pet.dispose();
  host = new LabHost(1);
  pet = new LabPet(host, { pxPerUnit: P, floorY: FLOOR, stageWidth: W, hz: Number($<HTMLSelectElement>("#hz").value), now });
};

// ------------------------------------------------------------ synthetic condition panel (#51, isolated)
const CHANNELS = ["integrity", "pain", "bleed", "impairment"] as const;
const partSel = $<HTMLSelectElement>("#part");
for (const id of PART_IDS) partSel.add(new Option(id, id));
partSel.value = "leftThigh";
function syncSliders() {
  const p = pet.body.readPart(partSel.value as PartId);
  for (const c of CHANNELS) $<HTMLInputElement>(`#c-${c}`).value = String(p[c]);
}
partSel.onchange = syncSliders;
for (const c of CHANNELS)
  $<HTMLInputElement>(`#c-${c}`).oninput = (e) =>
    pet.setPartCondition(partSel.value as PartId, { [c]: Number((e.target as HTMLInputElement).value) } as ConditionInput);
$<HTMLInputElement>("#alert").oninput = (e) => pet.setAlertness(Number((e.target as HTMLInputElement).value));
$<HTMLButtonElement>("#adv60").onclick = () => (pet.advanceCondition(60), syncSliders());
$<HTMLButtonElement>("#adv1h").onclick = () => (pet.advanceCondition(3600), syncSliders());
const LEGS = ["leftThigh", "rightThigh", "leftShin", "rightShin"] as const;
const HEALTHY: ConditionInput = { integrity: 1, pain: 0, bleed: 0, impairment: 0 };
function applyPreset(name: string) {
  for (const id of PART_IDS) pet.body.setPart(id, HEALTHY);
  let alert = 1;
  if (name === "legs") for (const id of LEGS) pet.body.setPart(id, { integrity: 0.4, pain: 0.6, impairment: 0.7 });
  if (name === "arm") pet.body.setPart("leftForearm", { integrity: 0.6, pain: 0.4, bleed: 0.5 });
  if (name === "tired") alert = 0.25;
  if (name === "collapse") alert = 0.05;
  $<HTMLInputElement>("#alert").value = String(alert);
  pet.setAlertness(alert); // also refreshes the presentation
  syncSliders();
}
$<HTMLSelectElement>("#preset").onchange = (e) => applyPreset((e.target as HTMLSelectElement).value);
syncSliders();

// ------------------------------------------------------------ self-test (real DOM PointerEvents, virtual clock)
async function runSelfTest() {
  const frames = async (n: number, ms = 1000 / 60) => {
    for (let i = 0; i < n; i++) {
      step(ms);
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const verify = (ok: unknown, label: string) => {
    if (!ok) throw new Error(label);
    checks.push(label);
  };
  const checks: string[] = [];
  const centre = (key: string) => {
    const el = [...stage.querySelectorAll<HTMLElement>(".part")].find((e) => e.dataset.key === key)!;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  /** A point where the host's own hit test finds `key` (parts overlap). */
  const pointOn = (key: string) => {
    const el = [...stage.querySelectorAll<HTMLElement>(".part")].find((e) => e.dataset.key === key)!;
    const r = el.getBoundingClientRect();
    for (let j = 1; j < 10; j++)
      for (let i = 1; i < 10; i++) {
        const x = r.left + (r.width * i) / 10, y = r.top + (r.height * j) / 10;
        if ((document.elementFromPoint(x, y)?.closest(".part") as HTMLElement | null)?.dataset.key === key) return { x, y };
      }
    throw new Error(`no visible point on ${key}`);
  };
  let pid = 10;
  const fire = (type: string, x: number, y: number, id: number) => stage.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: id, pointerType: "touch", bubbles: true }));
  const snaps: string[] = [];
  const snap = async (label: string) => {
    snaps.push(label);
    renderHost();
    showStats();
    // Optional hook for an automated browser to capture the stage (no-op otherwise).
    await (window as unknown as { __shot?: (l: string) => Promise<void> }).__shot?.(label);
  };

  await frames(60);
  verify(pet.publisher.stats.mounts === 1 && stage.querySelectorAll(".part").length === 16, "one mount, 16 stable part nodes");
  const applied0 = pet.publisher.stats.transformApplied;
  await frames(120);
  verify(pet.publisher.stats.transformApplied > applied0 + 30, "continuous idle animation through acknowledged transform batches");
  await snap("idle");

  // A press outside the pet: no ownership.
  const r = stage.getBoundingClientRect();
  fire("pointerdown", r.left + 5, r.top + 5, ++pid);
  fire("pointermove", r.left + 200, r.top + 50, pid);
  fire("pointerup", r.left + 200, r.top + 50, pid);
  verify(host.stats.unattributedDowns === 1 && host.stats.delivered === 0, "a touch outside the pet is never owned or delivered");

  // Head petting by stroking.
  let h = pointOn("head");
  fire("pointerdown", h.x, h.y, ++pid);
  for (let i = 1; i <= 8; i++) fire("pointermove", h.x + (i % 2 ? 25 : -25), h.y + 2, pid);
  fire("pointerup", h.x, h.y, pid);
  await frames(5);
  verify(pet.log.includes("pet head") && pet.character.clip === "pet", "stroking the head pets the pet");
  await snap("pet head");
  await frames(80);
  // Body petting.
  const b = pointOn("upperTorso");
  fire("pointerdown", b.x, b.y, ++pid);
  for (let i = 1; i <= 6; i++) fire("pointermove", b.x + (i % 2 ? 25 : -25), b.y, pid);
  fire("pointerup", b.x, b.y, pid);
  await frames(5);
  verify(pet.log.includes("pet upperTorso"), "stroking the body pets the pet");
  await frames(80);

  // Long-press grab by the head, drag, release with velocity.
  h = pointOn("head");
  fire("pointerdown", h.x, h.y, ++pid);
  await frames(Math.ceil((GESTURE.longPressS * 1000) / 16) + 2, 16);
  verify(pet.gestures.state === "grabbed", "a long press grabs the touched part");
  for (let i = 1; i <= 8; i++) {
    fire("pointermove", h.x + i * 14, h.y - i * 9, pid);
    await frames(1, 16);
  }
  await snap("dragging");
  verify(centre("head").x > h.x + 40, "dragging moves the applied pose");
  fire("pointerup", h.x + 8 * 14, h.y - 8 * 9, pid);
  await frames(1, 16);
  verify(pet.character.mode === "ragdoll", "release throws the pet into ragdoll physics");
  await frames(20, 16);
  await snap("ragdoll");
  let n = 0;
  while (pet.character.mode !== "posed" && n++ < 1500) await frames(1, 16);
  verify(pet.character.mode === "posed" && pet.stats.recoveries === 1, "ragdoll settles and the pet stands up through the canonical recovery");
  await snap("recovered");
  verify(pet.publisher.stats.mounts === 1, "the whole interaction used transform batches only (no remount)");

  // Skin changes during a walk.
  pet.setStance("walk");
  await frames(30);
  pet.setSkin(skins.get("patchwork"));
  await frames(30);
  verify(host.renderState()[0].specs.get("head")!.base?.texture?.startsWith("patchwork/"), "skin changes while walking (appearance update)");
  await snap("walk patchwork");
  pet.setSkin(skins.get("frost"));
  pet.setFacing("left");
  await frames(60);
  verify(host.renderState()[0].specs.get("head")!.mirror && pet.publisher.stats.mounts === 1, "second skin and a turn, still one mount");
  await snap("walk frost left");

  // Root replacement mid-drag: cancelled, then one fresh mount.
  pet.setStance("stand");
  await frames(30);
  h = pointOn("head");
  fire("pointerdown", h.x, h.y, ++pid);
  await frames(Math.ceil((GESTURE.longPressS * 1000) / 16) + 2, 16);
  fire("pointermove", h.x + 30, h.y - 20, pid);
  await frames(1, 16);
  host.replaceRoot(77);
  await frames(2, 16);
  verify(pet.gestures.state === "idle" && pet.character.mode === "posed", "root replacement cancels a drag without a throw");
  fire("pointermove", h.x + 90, h.y - 60, pid);
  verify(pet.gestures.state === "idle", "the cancelled pointer is no longer delivered");
  await frames(90);
  verify(pet.publisher.stats.mounts === 2 && host.liveMounts === 1 && stage.querySelectorAll(".part").length === 16, "one fresh mount on the new root, seeded with the latest state");

  // Isolated synthetic condition (#51): posture, expression, mobility, pain, per-part art, recovery.
  pet.setSkin(skins.get("patchwork"));
  pet.setStance("walk");
  await frames(30);
  const healthyThigh = JSON.stringify(host.renderState()[0].specs.get("leftThigh"));
  applyPreset("legs");
  await frames(60);
  verify(pet.character.clip === "exhausted" || pet.character.clip === "pain", "injured legs: the walk gives way to an exhausted posture");
  verify(pet.condition.expression === "hurt" && pet.log.includes("react pain (condition)"), "pain shows as a hurt face and a pain reaction");
  const thigh = host.renderState()[0].specs.get("leftThigh")!;
  verify(JSON.stringify(thigh) !== healthyThigh, "injured parts change art (authored variant or overlay)");
  await snap("condition legs");
  applyPreset("arm");
  await frames(30);
  verify(host.renderState()[0].specs.get("leftForearm")!.details.some((d) => d.color === 0xffb3262e), "a bleeding arm shows a stained bandage");
  await snap("condition arm");
  applyPreset("collapse");
  await frames(60);
  verify(pet.character.clip === "incapacitated", "very low alertness collapses the pet");
  await snap("condition collapsed");
  applyPreset("legs");
  pet.setAlertness(1);
  pet.advanceCondition(3 * 3600);
  await frames(150);
  verify(pet.condition.stance === null && Object.keys(pet.condition.parts).length === 0 && pet.character.clip === "walk", "synthetic recovery returns to the user's walk");
  verify(pet.publisher.stats.mounts === 2, "condition changes are appearance/transform batches (no extra mount)");
  await snap("condition recovered");
  out.dataset.status = "passed";
  out.textContent = `Passed ${checks.length} browser checks:\n- ${checks.join("\n- ")}`;
  (window as unknown as { __snaps: string[] }).__snaps = snaps;
}

if (selftest)
  runSelfTest().catch((e) => {
    out.dataset.status = "failed";
    out.textContent = String(e?.stack ?? e);
    console.error(e);
  });
else {
  out.textContent = "Interactive. Stroke the head or body to pet; press and hold a part to grab; drag and let go to throw.";
  loop();
}
