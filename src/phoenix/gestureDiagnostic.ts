/**
 * Gesture delivery diagnostic (device evidence for touch, drag and throw).
 *
 * Question: on Sunbird 9823d96, do pointer events reach a node created by
 * `ui.mount`? Only `MountNode.onPress` has a traced delivery path
 * (Handler::Mounted). `press`, `longPress`, `pan` and `drag` exist in
 * props.in and `ui.onEvent`, but mounted nodes are not in the Mirror, so
 * their events may arrive with `accessibilityId: null` or not at all. No
 * drag or throw is wired until this is answered on a device.
 *
 * One static mount: a teal pad (top-left, x 8..208) with `on: [press,
 * longPress, pan, drag]` and an `onPress` callback. Two phases:
 *   idle   (`idleMs`)   - the owner does NOT touch the pad: baseline of
 *                         unattributed events from Discord's own views;
 *   active (`activeMs`) - the owner taps, long-presses and drags on the pad.
 * The report counts, per phase and event, events carrying THIS RUN's exact
 * pad accessibilityId (`own`) and events with a null accessibilityId. Any
 * other id, including another node sharing the plugin's prefix, is ignored
 * (ChatGPT review of 23ba206). Null-id counts are supporting observations
 * only: an active-minus-idle excess suggests unattributed delivery but never
 * proves the events came from the pad.
 *
 * The root is re-read every 250 ms; if it disappears or changes, sampling is
 * aborted and the report says `ended=root-lost` (incomplete). Only
 * `ended=completed` is a full sample.
 *
 * Privacy: only counts, plus the KEY NAMES (never values) of the first pan
 * and drag payload from our own pad (preferred) or, failing that, the first
 * unattributed one during the active phase. No message content, no
 * node ids kept, nothing intercepted (handlers never return true), nothing
 * stored or sent. Everything is removed at the end or on unload.
 */
import { EVENTS, PROP } from "./renderer";
import type { MountNode, PhoenixApi, Remover, ViewEvent } from "./sunbird-api";

export const GDIAG = {
  x: 8,
  y: 120,
  w: 200,
  h: 120,
  idleMs: 5000,
  activeMs: 15000,
  color: 0xff00897b,
  events: [EVENTS.press, EVENTS.longPress, EVENTS.pan, EVENTS.drag] as const,
} as const;

type GestureEvent = (typeof GDIAG.events)[number];
type Counts = Record<GestureEvent, number>;
const zero = (): Counts => ({ press: 0, longPress: 0, pan: 0, drag: 0 });

export interface GestureDiagReport {
  root: number | null | "missing";
  /** The exact pad accessibilityId of this run (unique per run). */
  padId: string;
  /** Only "completed" is a full two-phase sample. */
  ended: "completed" | "cancelled" | "stopped" | "root-lost" | "error";
  mounted: boolean;
  /** MountNode.onPress callbacks (the traced Handler::Mounted path). */
  onPress: number;
  /** Events carrying this run's exact pad accessibilityId, either phase. */
  own: Counts;
  /** Null-accessibilityId events while the pad was untouched (baseline). */
  nullIdle: Counts;
  /** Null-accessibilityId events while the owner was touching the pad. */
  nullActive: Counts;
  /** Sorted key names of the first active-phase pan / drag payload (no values). */
  panKeys: string[] | null;
  dragKeys: string[] | null;
  /** onEvent subscriptions that succeeded. */
  subscribed: number;
  removed: boolean;
  errors: string[];
}

export interface GestureDiagOptions {
  idPrefix: string;
  idleMs?: number;
  activeMs?: number;
  isStopped(): boolean;
  /** Called when the active phase starts (the plugin shows a toast). */
  onActive?(): void;
}

export interface GestureDiagRun {
  readonly done: Promise<GestureDiagReport>;
  /** Synchronous and idempotent; call from onUnload. */
  cancel(): void;
}

const fmt = (c: Counts) => `${c.press}/${c.longPress}/${c.pan}/${c.drag}`;

/** One line; counts are press/longPress/pan/drag. */
export function formatGestureDiag(r: GestureDiagReport): string {
  return [
    `root=${r.root === null ? "null" : r.root}`,
    `mount=${r.mounted ? "ok" : "fail"}`,
    `ended=${r.ended}`,
    `onPress=${r.onPress}`,
    `own=${fmt(r.own)}`,
    `nullIdle=${fmt(r.nullIdle)}`,
    `nullActive=${fmt(r.nullActive)}`,
    `panKeys=${r.panKeys ? r.panKeys.join(",") || "-" : "none"}`,
    `dragKeys=${r.dragKeys ? r.dragKeys.join(",") || "-" : "none"}`,
    `subs=${r.subscribed}`,
    `removed=${r.removed ? "yes" : "no"}`,
    `errors=${r.errors.length}`,
  ].join(" ");
}

const keysOf = (payload: unknown): string[] => (payload && typeof payload === "object" ? Object.keys(payload).sort() : []);

/** Per-load run counter: every run gets its own pad accessibilityId. */
let runSeq = 0;

/** The pad. Pure; exported for tests. `padId` is the exact accessibilityId. */
export function gestureDiagTree(padId: string, onPress: () => void): MountNode {
  return {
    kind: "view",
    props: {
      [PROP.absolute]: true,
      [PROP.gravity]: "top|start",
      [PROP.translateX]: GDIAG.x,
      [PROP.translateY]: GDIAG.y,
      [PROP.width]: GDIAG.w,
      [PROP.height]: GDIAG.h,
      [PROP.background]: GDIAG.color,
      [PROP.zIndex]: 10_000,
      [PROP.on]: [...GDIAG.events],
      [PROP.accessibilityId]: padId,
      [PROP.accessibilityLabel]: "Casualties gesture diagnostic pad",
    },
    onPress,
  };
}

export function startGestureDiagnostic(px: PhoenixApi, o: GestureDiagOptions): GestureDiagRun {
  const padId = `${o.idPrefix}gdiag.${++runSeq}.pad`;
  const report: GestureDiagReport = {
    root: "missing", padId, ended: "completed", mounted: false, onPress: 0, own: zero(), nullIdle: zero(), nullActive: zero(),
    panKeys: null, dragKeys: null, subscribed: 0, removed: false, errors: [],
  };
  const subs: Remover[] = [];
  let remover: Remover | null = null;
  let cancelled = false;
  let finished = false;
  let phase: "idle" | "active" = "idle";
  let panOwn = false;
  let dragOwn = false;
  const cleanup = () => {
    finished = true; // late callbacks are ignored from here on
    for (const s of subs.splice(0)) {
      try {
        s();
      } catch (err) {
        report.errors.push(`unsubscribe: ${String(err)}`);
      }
    }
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
  const onView = (name: GestureEvent) => (ev: ViewEvent) => {
    if (finished) return; // never intercept: no return value
    const own = ev.accessibilityId === padId; // exact id: never a same-prefix sibling
    if (own) report.own[name]++;
    else if (ev.accessibilityId === null) (phase === "idle" ? report.nullIdle : report.nullActive)[name]++;
    else return; // any other id (same plugin prefix included): not the pad, not counted
    // Key names from our pad (any phase; attributed is certainly ours) or from
    // unattributed active-phase events. An attributed payload replaces an
    // unattributed one (Codex review of 97544de).
    if (own || phase === "active") {
      if (name === "pan" && (!report.panKeys || (own && !panOwn))) (report.panKeys = keysOf(ev.payload)), (panOwn ||= own);
      if (name === "drag" && (!report.dragKeys || (own && !dragOwn))) (report.dragKeys = keysOf(ev.payload)), (dragOwn ||= own);
    }
  };
  const done = (async (): Promise<GestureDiagReport> => {
    const ui = px.ui;
    if (!ui.mount) {
      report.errors.push("ui.mount unavailable (hooks permission?)");
      report.ended = "error";
      return report;
    }
    const readRoot = () => (typeof ui.root === "function" ? ui.root() ?? null : ("missing" as const));
    try {
      report.root = readRoot();
      if (report.root === null) {
        report.ended = "root-lost";
        return report;
      }
      if (ui.onEvent) {
        for (const name of GDIAG.events) {
          try {
            subs.push(ui.onEvent(name, onView(name)));
            report.subscribed++;
          } catch (err) {
            report.errors.push(`onEvent ${name}: ${String(err)}`);
          }
        }
      }
      remover = ui.mount(typeof report.root === "number" ? report.root : "root", gestureDiagTree(padId, () => {
        if (!finished) report.onPress++;
      }));
      report.mounted = true;
      /** False when sampling must stop: cancelled, stopped, or the root was lost/replaced. */
      const wait = async (ms: number): Promise<boolean> => {
        for (let t = 0; t < ms; t += 250) {
          if (cancelled || o.isStopped()) break;
          await px.sleep(250);
          if (cancelled || o.isStopped()) break;
          if (readRoot() !== report.root) {
            report.ended = "root-lost"; // the pad left the screen with its root: incomplete sample
            return false;
          }
        }
        if (cancelled) report.ended = "cancelled";
        else if (o.isStopped()) report.ended = "stopped";
        return report.ended === "completed";
      };
      if (!(await wait(o.idleMs ?? GDIAG.idleMs))) return report;
      phase = "active";
      o.onActive?.();
      await wait(o.activeMs ?? GDIAG.activeMs);
    } catch (err) {
      report.errors.push(String(err));
      report.ended = "error";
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
