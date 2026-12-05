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
 *      relative to its parent, as a limb chain would be.
 *
 * The tree is mounted ONCE (no per-frame remount, no ui.update), held for
 * `durationMs`, then removed. `cancel()` removes it synchronously (unload
 * safe). No viewport API, no images, no C:U or DeskSaw assets. It reports
 * counts and timings only; the visual answers come from the owner.
 */
import { PROP } from "./renderer";
import type { MountNode, PhoenixApi, Remover } from "./sunbird-api";

export const TDIAG = {
  /** Panel position: top-left, where the #17 diagnostic was seen on device. */
  x: 16,
  y: 120,
  w: 320,
  h: 240,
  rotations: [30, 90] as const,
  chainSegments: 7,
  chainStep: 15,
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
  /** Time the synchronous ui.mount call took (the host applies it later). */
  mountMs: number;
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
    `mountMs=${r.mountMs}`,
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

/** The whole test tree. Pure; exported for tests. */
export function transformDiagTree(idPrefix: string): MountNode {
  const c = TDIAG.colors;
  const kids: MountNode[] = [];

  // R: rotation unit and pivot. Reference bar, rotated bar with a corner marker, centre dot.
  TDIAG.rotations.forEach((deg, i) => {
    const x = 20 + i * 150;
    const y = 30;
    kids.push(box(x, y, 80, 16, c.reference));
    kids.push(box(x, y, 80, 16, c.red, { [PROP.rotation]: deg, [PROP.accessibilityId]: `${idPrefix}tdiag.rot${deg}` }, [box(0, 0, 6, 6, c.yellow)]));
    kids.push(box(x + 38, y + 6, 4, 4, c.white));
  });

  // M: mirror. Asymmetric flag, plain and with scaleX -1.
  [1, -1].forEach((sx, i) => {
    const extra: Props = sx === -1 ? { [PROP.scaleX]: -1 } : {};
    kids.push(box(20 + i * 150, 90, 48, 32, c.flag, extra, [box(0, 0, 16, 32, c.blue), box(40, 0, 8, 8, c.orange)]));
  });

  // L: layer order. zIndex 3/1/2 (expect red over blue over green), then tree order (expect blue on top).
  [true, false].forEach((withZ, i) => {
    const sq = (k: number, color: number, z: number) => box(k * 12, k * 12, 40, 40, color, withZ ? { [PROP.zIndex]: z } : {});
    kids.push(box(20 + i * 110, 150, 64, 64, 0, {}, [sq(0, c.red, 3), sq(1, c.green, 1), sq(2, c.blue, 2)]));
  });

  // C: nested chain, each segment rotated relative to its parent, attached at the parent's bottom.
  let chain: MountNode | null = null;
  for (let k = TDIAG.chainSegments - 1; k >= 0; k--) {
    chain = box(k === 0 ? 260 : 0, k === 0 ? 140 : 24, 8, 24, k % 2 ? c.yellow : c.white, { [PROP.rotation]: TDIAG.chainStep }, chain ? [chain] : []);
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
  const report: TransformDiagReport = { root: "missing", mounted: false, nodes: 0, mountMs: 0, removed: false, errors: [] };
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
      report.mountMs = Math.max(0, now() - t0);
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
