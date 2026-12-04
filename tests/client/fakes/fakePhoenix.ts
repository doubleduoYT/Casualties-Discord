/**
 * Test double for Sunbird's `phoenix` object. NOT the real runtime: it mirrors
 * the behaviours verified in sunbird@9823d96 that the plugin depends on.
 *  - mount() returns only a remover; ids are found by accessibilityId.
 *  - Unknown prop names throw (runtime-mobile/src/js/wire.rs parse_props).
 *  - storage.set counts as a disk write (runtime/src/js/storage.rs).
 */
import type { MountNode, PhoenixApi, Sig, ViewEvent } from "../../../src/phoenix/sunbird-api";
import { VERIFIED_PROP_NAMES, EVENTS } from "../../../src/phoenix/renderer";

export interface FakeNode {
  id: number;
  kind: string;
  props: Record<string, unknown>;
  parent: number | "root";
  mountId: number;
}

export interface FakeOptions {
  /** Deliver node ids through onNode (true) or only through find(). */
  onNode?: boolean;
  hooks?: boolean;
  gatewayEvents?: string[];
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
  const allowed = new Set([...VERIFIED_PROP_NAMES]);

  const checkProps = (props: Record<string, unknown> = {}) => {
    for (const k of Object.keys(props)) if (!allowed.has(k)) throw new TypeError(`unknown Phoenix prop ${JSON.stringify(k)}`);
  };

  const gatewayNames = opts.gatewayEvents ?? ["ready", "userUpdate", "messageCreate", "messageUpdate", "messageDelete"];
  const gateway: Record<string, Sig<unknown>> = {};
  for (const n of gatewayNames) gateway[n] = { toString: () => `gateway.${n}` } as unknown as Sig<unknown>;

  const mountTree = (parent: number | "root", n: MountNode, mountId: number, created: number[]) => {
    checkProps(n.props);
    const id = nextId++;
    nodes.set(id, { id, kind: n.kind ?? "view", props: { ...(n.props ?? {}) }, parent, mountId });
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
          if (!aid) continue;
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
      const s = sleeps.splice(0);
      for (const r of s) r();
      await new Promise((r) => setTimeout(r, 0));
    },
    unload() {
      for (const u of unloads) u();
    },
    emitView(event: string, node: number, payload: unknown = {}, accessibilityId?: string | null) {
      const n = nodes.get(node);
      const ev: ViewEvent = { node, event, payload, accessibilityId: accessibilityId !== undefined ? accessibilityId : ((n?.props.accessibilityId as string) ?? null) };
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
    hasEventHandlers(e: keyof typeof EVENTS) {
      return (eventHandlers.get(EVENTS[e])?.size ?? 0) > 0;
    },
  };
}
