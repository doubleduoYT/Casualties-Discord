/**
 * LIMB-RENDER-002 articulated pose diagnostic (device evidence only; NOT the
 * production renderer and not a pet setting).
 *
 * Shows the 16-part procedural placeholder (articulatedTree, ~28 nodes) in the
 * three named discrete poses and both facings, one picture at a time:
 * stand → rest → sleep, right then left, `dwellMs` each. Every step is ONE
 * remove + ONE mount of a static tree (the intended discrete lifecycle);
 * nothing is updated in place and nothing remounts per frame.
 *
 * Rotation: rest and sleep need native `rotation`. This diagnostic emits it
 * under the CENTRE-PIVOT HYPOTHESIS purely to observe the result; it does not
 * enable rotation anywhere else. #27 row R decides whether that hypothesis
 * holds. If R shows a different pivot, rotated steps here are expected to look
 * disjointed, and that is the finding, not a bug to patch around.
 *
 * A remover that throws ends the run with `ended=error` and no further mount
 * (Codex review of 57579c6): the old picture may still be alive, and a
 * stacked second panel would make the device result unreadable. Root
 * replacement is detected only when the numeric root id changes; a root
 * recreated with the same id between two polls cannot be seen by polling.
 *
 * The panel sits where the #17/#27 panels were seen (top-left, x 8..264).
 * A grey floor line and an orange facing marker frame each picture; six step
 * squares at the top show progress (white = current). No images, no text, no
 * viewport API, no C:U assets. `enqueueMs` is JS time inside `ui.mount` only,
 * not render time.
 */
import { KinematicModel, type PoseName } from "../core/experimental/limbs";
import { ARTICULATED_POSES, articulatedFrame } from "../client/render/limbArt";
import { presentPose, type Facing } from "../client/render/limbPresentation";
import { articulatedTree } from "./articulatedTree";
import { PROP } from "./renderer";
import type { MountNode, PhoenixApi, Remover } from "./sunbird-api";

export const ADIAG = {
  x: 8,
  y: 120,
  w: 256,
  h: 232,
  /** Floor line inside the panel and the pet's scale (points per body height). */
  floorY: 200,
  pxPerUnit: 110,
  dwellMs: 3000,
  colors: { panel: 0xf0202225, floor: 0xff9e9e9e, step: 0xff616161, current: 0xffffffff, facing: 0xfffb8c00 },
} as const;

export interface ArticulatedStep {
  pose: PoseName;
  facing: Facing;
}

/** stand, rest, sleep facing right; then the same facing left. */
export const ADIAG_STEPS: readonly ArticulatedStep[] = Object.freeze(
  (["right", "left"] as const).flatMap((facing) => ARTICULATED_POSES.map((pose) => Object.freeze({ pose, facing }))),
);

export interface ArticulatedDiagReport {
  root: number | null | "missing";
  /** Steps whose mount call returned a remover. */
  mounted: number;
  /** Removers that ran without throwing. */
  removed: number;
  /** Nodes per step (max over steps). */
  nodes: number;
  /** Max JS time inside one synchronous ui.mount call (enqueue only, not render time). */
  enqueueMsMax: number;
  /** "completed" after every step, else why it ended early. */
  ended: "completed" | "cancelled" | "stopped" | "root-lost" | "error";
  errors: string[];
}

export interface ArticulatedDiagOptions {
  idPrefix: string;
  dwellMs?: number;
  now?: () => number;
  isStopped(): boolean;
}

export interface ArticulatedDiagRun {
  readonly done: Promise<ArticulatedDiagReport>;
  /** Synchronous and idempotent; call from onUnload. */
  cancel(): void;
}

export function formatArticulatedDiag(r: ArticulatedDiagReport): string {
  return [
    `root=${r.root === null ? "null" : r.root}`,
    `steps=${r.mounted}/${ADIAG_STEPS.length}`,
    `nodes=${r.nodes}`,
    `enqueueMsMax=${r.enqueueMsMax}`,
    `removed=${r.removed}`,
    `ended=${r.ended}`,
    `errors=${r.errors.length}`,
  ].join(" ");
}

type Props = Record<string, unknown>;
const box = (x: number, y: number, w: number, h: number, color: number, extra: Props = {}, children: MountNode[] = []): MountNode => ({
  kind: "view",
  props: { [PROP.absolute]: true, [PROP.gravity]: "top|start", [PROP.translateX]: x, [PROP.translateY]: y, [PROP.width]: w, [PROP.height]: h, [PROP.background]: color, ...extra },
  children,
});

const model = new KinematicModel();

/** The tree for one step. Pure; exported for tests. */
export function articulatedDiagTree(step: number, idPrefix: string): MountNode {
  const { pose, facing } = ADIAG_STEPS[step];
  const c = ADIAG.colors;
  const items = presentPose(model.rig, model.pose(pose), { facing, pxPerUnit: ADIAG.pxPerUnit, originX: ADIAG.w / 2, originY: ADIAG.floorY });
  // Named static pose: align the art union to the floor line.
  const frame = articulatedFrame(items, { facing, pxPerUnit: ADIAG.pxPerUnit, floorY: ADIAG.floorY, ground: "align" });
  const kids: MountNode[] = [box(0, ADIAG.floorY, ADIAG.w, 2, c.floor)];
  ADIAG_STEPS.forEach((_, i) => kids.push(box(8 + i * 14, 8, 10, 10, i === step ? c.current : c.step)));
  kids.push(box(facing === "right" ? ADIAG.w - 22 : 12, ADIAG.floorY + 10, 10, 10, c.facing));
  // Diagnostic only: rotation under the centre-pivot hypothesis (see header).
  kids.push(articulatedTree(frame, { idPrefix: `${idPrefix}adiag.${step}.`, rotation: "centre-cw-degrees" }));
  return box(ADIAG.x, ADIAG.y, ADIAG.w, ADIAG.h, c.panel, {
    [PROP.zIndex]: 10_000,
    [PROP.pointerEvents]: "none",
    [PROP.accessibilityId]: `${idPrefix}adiag.panel`,
    [PROP.accessibilityLabel]: "Casualties articulated pose diagnostic",
  }, kids);
}

export function countNodes(n: MountNode): number {
  return 1 + (n.children ?? []).reduce((a, k) => a + countNodes(k), 0);
}

export function startArticulatedDiagnostic(px: PhoenixApi, o: ArticulatedDiagOptions): ArticulatedDiagRun {
  const now = o.now ?? (() => Date.now());
  const report: ArticulatedDiagReport = { root: "missing", mounted: 0, removed: 0, nodes: 0, enqueueMsMax: 0, ended: "completed", errors: [] };
  let remover: Remover | null = null;
  let cancelled = false;
  /** False if the previous picture may still be on screen (its remover threw). */
  const removeCurrent = (): boolean => {
    const r = remover;
    remover = null;
    if (!r) return true;
    try {
      r();
      report.removed++;
      return true;
    } catch (err) {
      report.errors.push(`remove: ${String(err)}`);
      return false;
    }
  };
  const done = (async (): Promise<ArticulatedDiagReport> => {
    const ui = px.ui;
    if (!ui.mount) {
      report.errors.push("ui.mount unavailable (hooks permission?)");
      report.ended = "error";
      return report;
    }
    try {
      const readRoot = () => (typeof ui.root === "function" ? ui.root() ?? null : ("missing" as const));
      report.root = readRoot();
      if (report.root === null) {
        report.ended = "root-lost"; // Sunbird would drop the mount silently
        return report;
      }
      const dwell = o.dwellMs ?? ADIAG.dwellMs;
      for (let step = 0; step < ADIAG_STEPS.length; step++) {
        if (cancelled) return (report.ended = "cancelled"), report;
        if (o.isStopped()) return (report.ended = "stopped"), report;
        const root = readRoot();
        if (root !== report.root) return (report.ended = "root-lost"), report; // never mount under a replaced root
        const tree = articulatedDiagTree(step, o.idPrefix);
        report.nodes = Math.max(report.nodes, countNodes(tree));
        // Discrete replacement: one remove, then one mount. If the remove failed
        // the old tree may still be alive; never stack a second picture on it.
        if (!removeCurrent()) return (report.ended = "error"), report;
        const t0 = now();
        remover = ui.mount(typeof root === "number" ? root : "root", tree);
        report.enqueueMsMax = Math.max(report.enqueueMsMax, Math.max(0, now() - t0));
        report.mounted++;
        for (let waited = 0; waited < dwell && !cancelled && !o.isStopped(); waited += 250) await px.sleep(250);
      }
    } catch (err) {
      report.errors.push(String(err));
      report.ended = "error";
    } finally {
      if (!removeCurrent()) report.ended = "error";
    }
    if (report.ended === "completed" && (cancelled || o.isStopped())) report.ended = cancelled ? "cancelled" : "stopped";
    return report;
  })();
  return {
    done,
    cancel() {
      cancelled = true;
      removeCurrent();
    },
  };
}
