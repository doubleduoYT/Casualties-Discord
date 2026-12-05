/**
 * Test double for Sunbird's `phoenix` object. NOT the real runtime: it mirrors
 * the behaviours verified in sunbird@9823d96 that the plugin depends on.
 *  - mount() returns only a remover; ids are found by accessibilityId.
 *  - Unknown prop names throw (runtime-mobile/src/js/wire.rs parse_props).
 *  - storage.set counts as a disk write (runtime/src/js/storage.rs).
 *
 * `mirror: "sunbird"` models what the pinned source actually does with
 * plugin mounts (issue #13): the mount is applied later by the patches worker
 * (here: on the next wake() or flushMounts()), is dropped when there is no
 * root, and its nodes never reach the Mirror, so find/onNode never see them
 * and view events on them carry `accessibilityId: null`. The default
 * ("ideal") keeps the older optimistic behaviour for the existing tests.
 */
import type { MountNode, PhoenixApi, Sig, ViewEvent } from "../../../src/phoenix/sunbird-api";
import { VERIFIED_PROP_NAMES, EVENTS } from "../../../src/phoenix/renderer";

export interface FakeNode {
  id: number;
  kind: string;
  props: Record<string, unknown>;
  parent: number | "root";
  mountId: number;
  /** MountNode.onPress: Sunbird runs it through Handler::Mounted, no id needed. */
  onPress?: () => void;
}

export interface FakeOptions {
  /** Deliver node ids through onNode (true) or only through find(). */
  onNode?: boolean;
  hooks?: boolean;
  gatewayEvents?: string[];
  /** "ideal" (default, optimistic) or "sunbird" (faithful to 9823d96, see header). */
  mirror?: "ideal" | "sunbird";
  /** ui.root() result in "sunbird" mode; null = root not drawn yet. */
  rootReady?: boolean;
  /** Overrides for settings.define defaults (the user's stored values). */
  settings?: Record<string, unknown>;
}

export function createFakePhoenix(opts: FakeOptions = {}) {
  const nodes = new Map<number, FakeNode>();
  const updates: { node: number; props: Record<string, unknown> }[] = [];
  const eventHandlers = new Map<string, Set<(ev: ViewEvent) => boolean | void>>();
  const nodeWatchers: { prefix: string; cb: (n: { id: number; accessibilityId: string | null }) => void }[] = [];
  const gatewayListeners = new Map<string, Set<(p: unknown) => void>>();
  const store = new Map<string, unknown>();
  const logs: string[] = [];
  const toasts: string[] = [];
  const notifications: { title: string; body?: string }[] = [];
  const pages: { title: string; sections: unknown[] }[] = [];
  const chooseQueue: number[] = [];
  const chooseCalls: { title?: string; options?: unknown[] }[] = [];
  const unloads: (() => void)[] = [];
  const sleeps: (() => void)[] = [];
  const settingsSchemas: Record<string, import("../../../src/phoenix/sunbird-api").SettingSpec>[] = [];
  let nextId = 100;
  let nextMount = 1;
  let diskWrites = 0;
  const sunbird = opts.mirror === "sunbird";
  let rootReady = opts.rootReady ?? true;
  /** Numeric id ui.root() reports in sunbird mode. */
  let rootId = 1;
  /** Root each applied mount was attached under (sunbird mode). */
  const mountRoot = new Map<number, number>();
  /** Every MountNode.onPress handed to ui.mount, newest last; retained to model stale callbacks. */
  const allPress: (() => void)[] = [];
  /** Mounts queued for the "worker" in sunbird mode. */
  const pendingMounts: (() => void)[] = [];
  const hostLog: string[] = [];
  /** Node ids that reached the Mirror (host-created). Plugin mounts never do in sunbird mode. */
  const mirrored = (id: number) => !sunbird || !mountedIds.has(id);
  const mountedIds = new Set<number>();
  const flushMounts = () => {
    for (const m of pendingMounts.splice(0)) m();
  };
  const allowed = new Set([...VERIFIED_PROP_NAMES]);

  const checkProps = (props: Record<string, unknown> = {}) => {
    for (const k of Object.keys(props)) if (!allowed.has(k)) throw new TypeError(`unknown Phoenix prop ${JSON.stringify(k)}`);
  };

  const gatewayNames = opts.gatewayEvents ?? ["ready", "userUpdate", "messageCreate", "messageUpdate", "messageDelete"];
  const gateway: Record<string, Sig<unknown>> = {};
  for (const n of gatewayNames) gateway[n] = { toString: () => `gateway.${n}` } as unknown as Sig<unknown>;

  const checkTree = (n: MountNode) => {
    checkProps(n.props);
    for (const c of n.children ?? []) checkTree(c);
  };
  const mountTree = (parent: number | "root", n: MountNode, mountId: number, created: number[]) => {
    checkProps(n.props);
    const id = nextId++;
    nodes.set(id, { id, kind: n.kind ?? "view", props: { ...(n.props ?? {}) }, parent, mountId, onPress: n.onPress });
    created.push(id);
    for (const c of n.children ?? []) mountTree(id, c, mountId, created);
  };

  const hooks = opts.hooks ?? true;
  const ui: PhoenixApi["ui"] = {
    addHeaderButton: () => Object.assign(() => undefined, { update: () => undefined }),
    async choose(o) {
      chooseCalls.push(o);
      return chooseQueue.length ? chooseQueue.shift()! : -1;
    },
    openPage(o) {
      pages.push(o);
      return { close: () => undefined };
    },
    notify(o) {
      notifications.push(o);
      return () => undefined;
    },
    toast(t) {
      toasts.push(t);
    },
  };
  if (hooks) {
    Object.assign(ui, {
      mount(parent: number | "root", node: MountNode) {
        const mountId = nextMount++;
        checkTree(node); // wire.rs parses props synchronously and throws in the plugin call
        if (node.onPress) allPress.push(node.onPress);
        if (sunbird) {
          let removed = false;
          pendingMounts.push(() => {
            if (removed) return;
            // The worker resolves the "root" alias when the job runs (patches/mount.rs open_mount),
            // so it may pick a root other than the one the plugin looked at.
            if (parent === "root" && !rootReady) {
              hostLog.push(`mount ${mountId}: parent/root not available`);
              return;
            }
            // A numeric parent must still exist in the mirror; only the root does here.
            if (parent !== "root" && (!rootReady || parent !== rootId)) {
              hostLog.push(`mount ${mountId}: parent ${parent} not found in mirror`);
              return;
            }
            const created: number[] = [];
            mountTree(parent, node, mountId, created);
            for (const id of created) mountedIds.add(id);
            mountRoot.set(mountId, rootId);
          });
          return () => {
            removed = true;
            for (const [id, n] of nodes) if (n.mountId === mountId) nodes.delete(id);
          };
        }
        const created: number[] = [];
        mountTree(parent, node, mountId, created);
        if (opts.onNode !== false)
          for (const id of created) {
            const aid = nodes.get(id)!.props.accessibilityId as string | undefined;
            for (const w of nodeWatchers) if (aid?.startsWith(w.prefix)) w.cb({ id, accessibilityId: aid });
          }
        return () => {
          for (const [id, n] of nodes) if (n.mountId === mountId) nodes.delete(id);
        };
      },
      update(node: number, props: Record<string, unknown>) {
        checkProps(props);
        const n = nodes.get(node);
        if (!n) throw new Error(`no node ${node}`);
        Object.assign(n.props, props);
        updates.push({ node, props });
      },
      find(match: string | { exact: string } | { prefix: string }) {
        const out: number[] = [];
        for (const n of nodes.values()) {
          const aid = n.props.accessibilityId as string | undefined;
          if (!aid || !mirrored(n.id)) continue;
          if (typeof match === "string" ? aid.includes(match) : "exact" in match ? aid === match.exact : aid.startsWith(match.prefix)) out.push(n.id);
        }
        return out;
      },
      onNode(match: { prefix: string }, cb: (n: { id: number; accessibilityId: string | null }) => void) {
        const w = { prefix: match.prefix, cb };
        nodeWatchers.push(w);
        return () => nodeWatchers.splice(nodeWatchers.indexOf(w), 1);
      },
      onEvent(event: string, h: (ev: ViewEvent) => boolean | void) {
        if (!eventHandlers.has(event)) eventHandlers.set(event, new Set());
        eventHandlers.get(event)!.add(h);
        return () => eventHandlers.get(event)!.delete(h);
      },
      root() {
        return sunbird ? (rootReady ? rootId : null) : 1;
      },
    });
  }

  const px: PhoenixApi = {
    gateway,
    on(sig, listener) {
      const name = Object.keys(gateway).find((k) => gateway[k] === sig);
      if (!name) throw new TypeError("expected a hook point from phoenix.gateway");
      if (!gatewayListeners.has(name)) gatewayListeners.set(name, new Set());
      gatewayListeners.get(name)!.add(listener as (p: unknown) => void);
    },
    hook() {
      throw new Error("the plugin must not hook (modify) gateway events");
    },
    ui,
    platform: "android",
    commands: { register: () => Object.assign(() => undefined, {}) },
    log: {
      debug: (...a) => logs.push(a.join(" ")),
      info: (...a) => logs.push(a.join(" ")),
      warn: (...a) => logs.push(a.join(" ")),
      error: (...a) => logs.push(a.join(" ")),
    },
    storage: {
      get: (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : undefined),
      set: (k, v) => {
        diskWrites++;
        store.set(k, JSON.parse(JSON.stringify(v)));
      },
      delete: (k) => void store.delete(k),
      keys: () => [...store.keys()],
    },
    settings: {
      define(schema) {
        settingsSchemas.push(schema);
        const values: Record<string, unknown> = {};
        for (const [k, s] of Object.entries(schema)) if ("default" in s) values[k] = s.default;
        for (const [k, v] of Object.entries(opts.settings ?? {})) if (k in schema) values[k] = v;
        return values;
      },
    },
    onUnload: (cb) => void unloads.push(cb),
    sleep: () => new Promise<void>((r) => sleeps.push(r)),
  };

  return {
    px,
    nodes,
    updates,
    store,
    logs,
    toasts,
    notifications,
    pages,
    chooseQueue,
    chooseCalls,
    get diskWrites() {
      return diskWrites;
    },
    /** Simulates the host recreating a node: same props, new id. Returns the new id. */
    recreateNode(id: number) {
      const n = nodes.get(id)!;
      nodes.delete(id);
      const nid = nextId++;
      nodes.set(nid, { ...n, id: nid, props: { ...n.props } });
      for (const w of nodeWatchers) if ((n.props.accessibilityId as string)?.startsWith(w.prefix)) w.cb({ id: nid, accessibilityId: n.props.accessibilityId as string });
      return nid;
    },
    /** Presses a settings button from the most recent settings.define call. */
    settingsButton(key: string) {
      const spec = settingsSchemas.at(-1)?.[key] as { type: string; onPress?: () => void } | undefined;
      if (!spec || spec.type !== "button" || !spec.onPress) throw new Error(`no settings button ${key}`);
      spec.onPress();
    },
    /** Resolves every pending phoenix.sleep. */
    async wake() {
      flushMounts();
      const s = sleeps.splice(0);
      for (const r of s) r();
      await new Promise((r) => setTimeout(r, 0));
    },
    unload() {
      for (const u of unloads) u();
    },
    emitView(event: string, node: number, payload: unknown = {}, accessibilityId?: string | null) {
      const n = nodes.get(node);
      const known = mirrored(node) ? ((n?.props.accessibilityId as string) ?? null) : null;
      const ev: ViewEvent = { node, event, payload, accessibilityId: accessibilityId !== undefined ? accessibilityId : known };
      for (const h of eventHandlers.get(event) ?? []) h(ev);
    },
    emitGateway(name: string, payload: unknown) {
      for (const l of gatewayListeners.get(name) ?? []) l(payload);
    },
    nodeByAid(aid: string) {
      for (const n of nodes.values()) if (n.props.accessibilityId === aid) return n;
      return undefined;
    },
    nodesWithLabel(label: string) {
      return [...nodes.values()].filter((n) => n.props.accessibilityLabel === label);
    },
    flushMounts,
    /** Simulates the user tapping a mounted node that has an onPress callback. */
    pressMounted(id: number) {
      const n = nodes.get(id);
      if (!n?.onPress) throw new Error(`node ${id} has no onPress`);
      n.onPress();
    },
    hostLog,
    setRootReady(v: boolean) {
      rootReady = v;
    },
    /**
     * The host replaces its root view: trees attached under the old root
     * disappear from the screen (their callbacks stay registered until removed).
     */
    replaceRoot(id: number) {
      rootId = id;
      for (const [nid, n] of nodes) if (mountedIds.has(nid) && mountRoot.get(n.mountId) !== id) nodes.delete(nid);
    },
    /** Every onPress the plugin has handed to ui.mount so far, newest last (also removed ones). */
    pressHandlers: allPress,
    /** Nodes created by plugin mounts (in sunbird mode, invisible to find/onNode). */
    mountedNodes() {
      return [...nodes.values()].filter((n) => mountedIds.has(n.id));
    },
    hasEventHandlers(e: keyof typeof EVENTS) {
      return (eventHandlers.get(EVENTS[e])?.size ?? 0) > 0;
    },
  };
}
