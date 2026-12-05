/**
 * CLIENT-003 renderer diagnostic: separate, short-lived, visible static mounts.
 *
 * Why it exists (source trace at sunbird@9823d96, issue #13): `ui.mount`
 * returns only a remover; the worker sends the created ops straight to the
 * host (bridge::apply_ops through the saved JNI table), so they never reach
 * the Mirror that `ui.find`, `ui.onNode` and `ui.node` read. The pet renderer
 * mounts its sprites hidden and waits for ids it cannot learn. This
 * diagnostic separates the possible causes on a real device:
 *
 *   A  magenta `view` (no image)          -> mount, root, coordinates, z-order
 *   B  `image` res://ic_mana_candy         -> image path with a known asset
 *   C  `image` of the pet's own data URI   -> PNG data-URI decode
 *
 * It reports counts only (root present, find/onNode hits, layout events with
 * a null accessibilityId and a matching size). No tree dump, no message data,
 * no ids guessed or used afterwards. Everything is removed after
 * `durationMs` or when the plugin unloads.
 */
import type { PhoenixApi, Remover, ViewEvent } from "./sunbird-api";
import { PROP } from "./renderer";

export const DIAG_SIZES = { a: 64, b: 48, c: 56 } as const;
/** Opaque magenta, ARGB, sent as an integer above i32::MAX so wire.rs makes it I64 like Sunbird's own cards. */
export const DIAG_MAGENTA = 0xffff00ff;
export const DIAG_ICON = "res://ic_mana_candy";

export interface DiagReport {
  /** `ui.root()` result: a number, null (not ready), or "missing" (no such API). */
  root: number | null | "missing";
  mounted: { a: boolean; b: boolean; c: boolean | "skipped" };
  /** `ui.find({ prefix })` hits for the diagnostic aids, after the wait. */
  find: number;
  /** `ui.onNode` callbacks for the diagnostic aids. */
  onNode: number;
  /** `layout` events with accessibilityId null whose width matches a diagnostic node. */
  layoutNullAidMatching: number;
  /** `layout` events with any of our diagnostic aids (expected 0 per source). */
  layoutOwnAid: number;
  errors: string[];
}

export interface DiagOptions {
  idPrefix: string;
  durationMs?: number;
  settleMs?: number;
  /** Pet atlas data URI, for case C. */
  atlasUri?: string;
  atlasFrame?: { width: number; height: number; atlasWidth: number; atlasHeight: number };
  isStopped(): boolean;
}

export function formatDiag(r: DiagReport): string {
  const m = (v: boolean | "skipped") => (v === "skipped" ? "-" : v ? "ok" : "fail");
  return [
    `root=${r.root === null ? "null" : r.root}`,
    `mount=A:${m(r.mounted.a)},B:${m(r.mounted.b)},C:${m(r.mounted.c)}`,
    `find=${r.find}`,
    `onNode=${r.onNode}`,
    `layoutNullAid=${r.layoutNullAidMatching}`,
    `layoutOwnAid=${r.layoutOwnAid}`,
    `errors=${r.errors.length}`,
  ].join(" ");
}

function widthOf(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const w = (payload as { width?: unknown }).width;
  return typeof w === "number" ? w : null;
}

export interface DiagRun {
  /** Resolves with the report once the run ends (may never settle after unload). */
  readonly done: Promise<DiagReport>;
  /**
   * Synchronous, idempotent: removes every mount and listener now. Call it from
   * onUnload: Sunbird drops pending promises on unload, so an async `finally`
   * is not guaranteed to run (codex review on PR #17).
   */
  cancel(): void;
}

/** Runs once; resolves with the report after everything it mounted is removed. */
export async function runRendererDiagnostic(px: PhoenixApi, o: DiagOptions): Promise<DiagReport> {
  return startRendererDiagnostic(px, o).done;
}

export function startRendererDiagnostic(px: PhoenixApi, o: DiagOptions): DiagRun {
  let cancelled = false;
  const removers: Remover[] = [];
  const opts: DiagOptions = { ...o, isStopped: () => cancelled || o.isStopped() };
  const run = diagBody(px, opts, removers);
  return {
    done: run.done,
    cancel() {
      cancelled = true;
      run.cleanup();
    },
  };
}

function diagBody(px: PhoenixApi, o: DiagOptions, removers: Remover[]) {
  let report!: DiagReport;
  let cleanup = () => undefined as void;
  const done = (async (): Promise<DiagReport> => {
    const ui = px.ui;
    const prefix = `${o.idPrefix}diag.`;
    report = {
      root: "missing",
      mounted: { a: false, b: false, c: o.atlasUri ? false : "skipped" },
      find: 0,
      onNode: 0,
      layoutNullAidMatching: 0,
      layoutOwnAid: 0,
      errors: [],
    };
    cleanup = () => {
      for (const r of removers.splice(0)) {
        try {
          r();
        } catch (err) {
          report.errors.push(`remove: ${String(err)}`);
        }
      }
    };
    if (!ui.mount) {
      report.errors.push("ui.mount unavailable (hooks permission?)");
      return report;
    }
    try {
      if (typeof ui.root === "function") report.root = ui.root() ?? null;
      // open_mount drops a root mount silently when there is no root; don't pretend.
      if (report.root === null) return report;

      const sizes = new Set<number>(Object.values(DIAG_SIZES));
      if (ui.onNode) removers.push(ui.onNode({ prefix }, () => void report.onNode++));
      if (ui.onEvent)
        removers.push(
          ui.onEvent("layout", (ev: ViewEvent) => {
            if (ev.accessibilityId?.startsWith(prefix)) report.layoutOwnAid++;
            else if (ev.accessibilityId === null) {
              const w = widthOf(ev.payload);
              if (w !== null && sizes.has(Math.round(w))) report.layoutNullAidMatching++;
            }
          }),
        );

      const box = (key: "a" | "b" | "c", x: number, extra: Record<string, unknown> = {}) => ({
        [PROP.absolute]: true,
        [PROP.gravity]: "top|start",
        [PROP.translateX]: x,
        [PROP.translateY]: 120,
        [PROP.width]: DIAG_SIZES[key],
        [PROP.height]: DIAG_SIZES[key],
        [PROP.zIndex]: 10_000,
        [PROP.clip]: true,
        [PROP.on]: ["layout"],
        [PROP.accessibilityId]: `${prefix}${key}`,
        [PROP.accessibilityLabel]: `Casualties renderer diagnostic ${key.toUpperCase()}`,
        ...extra,
      });
      const tryMount = (key: "a" | "b" | "c", node: Parameters<NonNullable<typeof ui.mount>>[1]) => {
        try {
          removers.push(ui.mount!("root", node));
          report.mounted[key] = true;
        } catch (err) {
          report.errors.push(`mount ${key}: ${String(err)}`);
        }
      };

      tryMount("a", { kind: "view", props: box("a", 16, { [PROP.background]: DIAG_MAGENTA }) });
      tryMount("b", {
        kind: "view",
        props: box("b", 96),
        children: [{ kind: "image", props: { [PROP.uri]: DIAG_ICON, [PROP.width]: DIAG_SIZES.b, [PROP.height]: DIAG_SIZES.b } }],
      });
      if (o.atlasUri && o.atlasFrame) {
        const f = o.atlasFrame;
        const ratio = DIAG_SIZES.c / f.width;
        tryMount("c", {
          kind: "view",
          props: box("c", 160),
          children: [
            {
              kind: "image",
              props: {
                [PROP.uri]: o.atlasUri,
                [PROP.width]: f.atlasWidth * ratio,
                [PROP.height]: f.atlasHeight * ratio,
                [PROP.absolute]: true,
                [PROP.gravity]: "top|start",
              },
            },
          ],
        });
      }

      // Mounts are queued to the patches worker; give the host time to lay out.
      let waited = 0;
      const settle = o.settleMs ?? 1000;
      while (waited < settle && !o.isStopped()) {
        await px.sleep(250);
        waited += 250;
      }
      if (ui.find) report.find = ui.find({ prefix }).length;

      const total = o.durationMs ?? 10_000;
      while (waited < total && !o.isStopped()) {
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
  return { done, cleanup: () => cleanup() };
}
