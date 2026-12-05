/**
 * LIMB-001 native transform diagnostic (approved 2026-12-05): one static mount
 * of original test geometry (plain coloured views, ~30 nodes) that answers, in
 * one owner run on a real device, what an articulated renderer needs to know
 * about mounted Sunbird 9823d96 views:
 *
 *   R  rotation unit and pivot  - two red bars over grey reference bars,
 *      `rotation: 30` and `rotation: 90`, each with a yellow corner marker and
 *      a white dot at the reference centre. Degrees + centre pivot: the bars
 *      turn about the white dot; the 90 bar stands upright.
 *   M  horizontal mirror        - the same "flag" twice (blue block left,
 *      orange square top-right); the second has `scaleX: -1`.
 *   L  layer order              - three overlapping squares (red, green, blue)
 *      with zIndex 3, 1, 2; and the same three without zIndex (tree order).
 *   C  nested chain             - 7 nested segments, each `rotation: 15`
 *      relative to its parent, as a limb chain would be. NESTED-TRANSFORM
 *      OBSERVATION: each child's translation is pre-compensated for a CENTRE
 *      pivot (see `chainChildOffset`), so the chain is expected to look
 *      connected only if rotation is about the view centre AND child
 *      transforms compose with the parent's. A gapped chain alone is not a
 *      host failure: the R row decides the pivot independently; the C row
 *      then only says whether nesting composes as expected.
 *
 * Layout fits a 280-point-wide strip from the left edge (panel 8..264), so
 * it stays on screen on 320-point-wide phones without a viewport API.
 * Every row is inside the panel under the centre-pivot assumption (tests).
 *
 * The tree is mounted ONCE (no per-frame remount, no ui.update), held for
 * `durationMs`, then removed. `cancel()` removes it synchronously (unload
 * safe). No viewport API, no images, no C:U or DeskSaw assets. It reports
 * counts only, plus `enqueueMs`: the time spent inside the synchronous
 * `ui.mount` call. That is JS-side enqueue time, NOT native layout or render
 * time, and must not be read as rendering performance. The visual answers
 * come from the owner.
 */
import { PROP } from "./renderer";
import type { MountNode, PhoenixApi, Remover } from "./sunbird-api";

export const TDIAG = {
  /** Panel position: top-left, where the #17 diagnostic was seen on device; x + w ≤ 280. */
  x: 8,
  y: 120,
  w: 256,
  h: 232,
  rotations: [30, 90] as const,
  chainSegments: 7,
  chainStep: 15,
  /** Chain segment box (points) and the root segment's position in the panel. */
  chainW: 6,
  chainH: 16,
  chainX: 236,
  chainY: 150,
  colors: {
    panel: 0xf0202225,
    reference: 0xff9e9e9e,
    red: 0xffe53935,
    green: 0xff43a047,
    blue: 0xff1e88e5,
    yellow: 0xffffeb3b,
    white: 0xffffffff,
    orange: 0xfffb8c00,
    flag: 0xff455a64,
  },
} as const;

export interface TransformDiagReport {
  root: number | null | "missing";
  mounted: boolean;
  /** Nodes in the mounted tree. */
  nodes: number;
  /**
   * Time spent inside the synchronous ui.mount call: JS-side enqueue only.
   * The host lays out and draws later; this is NOT render time.
   */
  enqueueMs: number;
  removed: boolean;
  errors: string[];
}

export interface TransformDiagOptions {
  idPrefix: string;
  durationMs?: number;
  now?: () => number;
  isStopped(): boolean;
}

export interface TransformDiagRun {
  readonly done: Promise<TransformDiagReport>;
  /** Synchronous and idempotent; call from onUnload. */
  cancel(): void;
}

export function formatTransformDiag(r: TransformDiagReport): string {
  return [
    `root=${r.root === null ? "null" : r.root}`,
    `mount=${r.mounted ? "ok" : "fail"}`,
    `nodes=${r.nodes}`,
    `enqueueMs=${r.enqueueMs}`,
    `removed=${r.removed ? "yes" : "no"}`,
    `errors=${r.errors.length}`,
  ].join(" ");
}

type Props = Record<string, unknown>;
const box = (x: number, y: number, w: number, h: number, color: number, extra: Props = {}, children: MountNode[] = []): MountNode => ({
  kind: "view",
  props: {
    [PROP.absolute]: true,
    [PROP.gravity]: "top|start",
    [PROP.translateX]: x,
    [PROP.translateY]: y,
    [PROP.width]: w,
    [PROP.height]: h,
    [PROP.background]: color,
    ...extra,
  },
  children,
});

const half = (v: number) => Math.round(v * 2) / 2;

/**
 * Translation of a chain child inside its parent segment so that, IF the host
 * rotates each view by `stepDeg` clockwise about its own centre, the child's
 * top-centre lands on the parent's bottom-centre (the joint). Derivation:
 * child centre = (tx + w/2, ty + h/2); its top-centre, rotated, is that centre
 * plus (h/2·sinθ, −h/2·cosθ); setting that equal to (w/2, h) gives
 * tx = −h/2·sinθ, ty = h/2 + h/2·cosθ. Rounded to 0.5 pt like the renderer
 * (joint error < 0.4 pt). Pure; exported for tests.
 */
export function chainChildOffset(stepDeg: number = TDIAG.chainStep, h: number = TDIAG.chainH): [number, number] {
  const t = (stepDeg * Math.PI) / 180;
  return [half((-h / 2) * Math.sin(t)), half(h / 2 + (h / 2) * Math.cos(t))];
}

/** The whole test tree. Pure; exported for tests. */
export function transformDiagTree(idPrefix: string): MountNode {
  const c = TDIAG.colors;
  const kids: MountNode[] = [];

  // R: rotation unit and pivot. Reference bar, rotated bar with a corner marker, centre dot.
  TDIAG.rotations.forEach((deg, i) => {
    const x = 16 + i * 134;
    const y = 48; // room above for the 90° bar if it turns about its centre
    kids.push(box(x, y, 80, 16, c.reference));
    kids.push(box(x, y, 80, 16, c.red, { [PROP.rotation]: deg, [PROP.accessibilityId]: `${idPrefix}tdiag.rot${deg}` }, [box(0, 0, 6, 6, c.yellow)]));
    kids.push(box(x + 38, y + 6, 4, 4, c.white));
  });

  // M: mirror. Asymmetric flag, plain and with scaleX -1.
  [1, -1].forEach((sx, i) => {
    const extra: Props = sx === -1 ? { [PROP.scaleX]: -1 } : {};
    kids.push(box(16 + i * 134, 108, 48, 32, c.flag, extra, [box(0, 0, 16, 32, c.blue), box(40, 0, 8, 8, c.orange)]));
  });

  // L: layer order. zIndex 3/1/2 (expect red over blue over green), then tree order (expect blue on top).
  [true, false].forEach((withZ, i) => {
    const sq = (k: number, color: number, z: number) => box(k * 12, k * 12, 40, 40, color, withZ ? { [PROP.zIndex]: z } : {});
    kids.push(box(16 + i * 80, 156, 64, 64, 0, {}, [sq(0, c.red, 3), sq(1, c.green, 1), sq(2, c.blue, 2)]));
  });

  // C: nested chain (observation only; see the header). Children offset for a centre pivot.
  const [dx, dy] = chainChildOffset();
  let chain: MountNode | null = null;
  for (let k = TDIAG.chainSegments - 1; k >= 0; k--) {
    const root = k === 0;
    chain = box(root ? TDIAG.chainX : dx, root ? TDIAG.chainY : dy, TDIAG.chainW, TDIAG.chainH, k % 2 ? c.yellow : c.white, { [PROP.rotation]: TDIAG.chainStep }, chain ? [chain] : []);
  }
  kids.push(chain!);

  return box(TDIAG.x, TDIAG.y, TDIAG.w, TDIAG.h, c.panel, {
    [PROP.zIndex]: 10_000,
    [PROP.pointerEvents]: "none",
    [PROP.accessibilityId]: `${idPrefix}tdiag.panel`,
    [PROP.accessibilityLabel]: "Casualties transform diagnostic",
  }, kids);
}

export function countNodes(n: MountNode): number {
  return 1 + (n.children ?? []).reduce((a, k) => a + countNodes(k), 0);
}

export function startTransformDiagnostic(px: PhoenixApi, o: TransformDiagOptions): TransformDiagRun {
  const now = o.now ?? (() => Date.now());
  const report: TransformDiagReport = { root: "missing", mounted: false, nodes: 0, enqueueMs: 0, removed: false, errors: [] };
  let remover: Remover | null = null;
  let cancelled = false;
  const cleanup = () => {
    const r = remover;
    remover = null;
    if (!r) return;
    try {
      r();
      report.removed = true;
    } catch (err) {
      report.errors.push(`remove: ${String(err)}`);
    }
  };
  const done = (async (): Promise<TransformDiagReport> => {
    const ui = px.ui;
    if (!ui.mount) {
      report.errors.push("ui.mount unavailable (hooks permission?)");
      return report;
    }
    try {
      if (typeof ui.root === "function") report.root = ui.root() ?? null;
      if (report.root === null) return report; // Sunbird would drop it silently
      const tree = transformDiagTree(o.idPrefix);
      report.nodes = countNodes(tree);
      const parent = typeof report.root === "number" ? report.root : "root";
      const t0 = now();
      remover = ui.mount(parent, tree);
      report.enqueueMs = Math.max(0, now() - t0);
      report.mounted = true;
      let waited = 0;
      const total = o.durationMs ?? 20_000;
      while (waited < total && !cancelled && !o.isStopped()) {
        await px.sleep(250);
        waited += 250;
      }
    } catch (err) {
      report.errors.push(String(err));
    } finally {
      cleanup();
    }
    return report;
  })();
  return {
    done,
    cancel() {
      cancelled = true;
      cleanup();
    },
  };
}
