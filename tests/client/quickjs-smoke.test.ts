/**
 * Runs both BUILT preview and real-core production bundles inside a QuickJS VM via
 * quickjs-emscripten. This checks that the bundle parses and runs on QuickJS
 * with no DOM / timers / btoa, and that it talks to `phoenix` the way the
 * renderer expects. It is NOT Sunbird: the `phoenix` object below is a
 * minimal stand-in written in VM-side JavaScript.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getQuickJS } from "quickjs-emscripten";
import { beforeAll, describe, expect, it } from "vitest";
import { VERIFIED_PROP_NAMES } from "../../src/phoenix/renderer";

const root = resolve(__dirname, "../..");


const FAKE_PHOENIX = (allowed: string[], seed: Record<string, string> = {}, settingsOverride: Record<string, unknown> = {}) => `
(function () {
  var ALLOWED = new Set(${JSON.stringify(allowed)});
  var nodes = new Map(); var nextId = 1; var nextMount = 1;
  var handlers = {}; var watchers = []; var unloads = []; var sleeps = [];
  var store = ${JSON.stringify(seed)}; var stats = { mounts: 0, updates: 0, disk: 0, errors: [], logs: 0 };
  function check(p) { for (var k in (p || {})) if (!ALLOWED.has(k)) throw new TypeError("unknown Phoenix prop " + k); }
  function mountTree(parent, n, m, out) {
    check(n.props); var id = nextId++;
    nodes.set(id, { id: id, props: Object.assign({}, n.props || {}), m: m, onPress: n.onPress }); out.push(id);
    (n.children || []).forEach(function (c) { mountTree(id, c, m, out); });
  }
  var sig = function (n) { return { name: n }; };
  globalThis.__stats = stats;
  globalThis.__saved = function (k) { return store[k] === undefined ? null : JSON.parse(store[k]); };
  // Taps a mounted node through its MountNode.onPress (Sunbird Handler::Mounted). Returns how many ran.
  globalThis.__press = function (aidPrefix) {
    var hits = 0;
    nodes.forEach(function (n) { var aid = n.props.accessibilityId; if (n.onPress && aid && aid.indexOf(aidPrefix) === 0) { hits++; n.onPress(); } });
    return hits;
  };
  globalThis.__store = function () { return JSON.stringify(store); };
  globalThis.__chooseCalls = 0;
  globalThis.__nodesProps = function () { var r = []; nodes.forEach(function (n) { r.push(n.props); }); return r; };
  globalThis.__nodes = function () { return nodes.size; };
  globalThis.__pendingSleeps = function () { return sleeps.length; };
  globalThis.__wake = function () { var s = sleeps.splice(0); s.forEach(function (r) { r(); }); };
  globalThis.__unload = function () { unloads.forEach(function (u) { u(); }); };
  globalThis.__emit = function (ev, aidPrefix, payload) {
    var hits = 0;
    nodes.forEach(function (n) {
      var aid = n.props.accessibilityId;
      if (aid && aid.indexOf(aidPrefix) === 0)
        (handlers[ev] || []).forEach(function (h) { hits++; h({ node: n.id, event: ev, payload: payload || {}, accessibilityId: aid }); });
    });
    return hits;
  };
  globalThis.phoenix = {
    gateway: { ready: sig("ready"), messageCreate: sig("messageCreate"), userUpdate: sig("userUpdate") },
    on: function () {},
    hook: function () { throw new Error("must not hook"); },
    platform: "android",
    ui: {
      addHeaderButton: function () { var f = function () {}; f.update = function () {}; return f; },
      // Next menu choice: set __pick to an index; it is consumed by one call.
      choose: function () { globalThis.__chooseCalls++; var p = globalThis.__pick; globalThis.__pick = undefined; return Promise.resolve(p === undefined ? -1 : p); },
      openPage: function () { return { close: function () {} }; },
      notify: function () { return function () {}; },
      toast: function () {},
      mount: function (parent, node) {
        stats.mounts++; var m = nextMount++; var out = []; mountTree(parent, node, m, out);
        out.forEach(function (id) { var aid = nodes.get(id).props.accessibilityId;
          watchers.forEach(function (w) { if (aid && aid.indexOf(w.p) === 0) w.cb({ id: id, accessibilityId: aid }); }); });
        return function () { nodes.forEach(function (n, id) { if (n.m === m) nodes.delete(id); }); };
      },
      root: function () { return 1; },
      update: function (id, props) { check(props); var n = nodes.get(id); if (!n) throw new Error("no node " + id); Object.assign(n.props, props); stats.updates++; },
      find: function (q) { var r = []; nodes.forEach(function (n) { var a = n.props.accessibilityId; if (a && a.indexOf(q.prefix || q.exact || q) === 0) r.push(n.id); }); return r; },
      onNode: function (q, cb) { var w = { p: q.prefix, cb: cb }; watchers.push(w); return function () { watchers.splice(watchers.indexOf(w), 1); }; },
      onEvent: function (ev, h) { (handlers[ev] = handlers[ev] || []).push(h); return function () { handlers[ev].splice(handlers[ev].indexOf(h), 1); }; },
    },
    commands: { register: function () { return function () {}; } },
    log: { debug: function () { stats.logs++; }, info: function () { stats.logs++; }, warn: function () { stats.logs++; },
           error: function () { stats.errors.push(Array.prototype.join.call(arguments, " ")); } },
    storage: { get: function (k) { return store[k] === undefined ? undefined : JSON.parse(store[k]); },
               set: function (k, v) { stats.disk++; store[k] = JSON.stringify(v); },
               delete: function (k) { delete store[k]; }, keys: function () { return Object.keys(store); } },
    settings: { define: function (s) { var v = {}; for (var k in s) if ("default" in s[k]) v[k] = s[k].default;
      var o = ${JSON.stringify(settingsOverride)}; for (var k2 in o) if (k2 in s) v[k2] = o[k2]; return v; } },
    onUnload: function (cb) { unloads.push(cb); },
    sleep: function (ms) { return new Promise(function (r) { sleeps.push(r); }); },
  };
  // Deterministic clock driven by the host.
  var t = 1700000000000; Date.now = function () { return t; };
  globalThis.__advance = function (ms) { t += ms; };
})();
`;

beforeAll(() => {
  for (const args of [[], ["--production"]]) execFileSync(process.execPath, [resolve(root, "src/phoenix/build/build.mjs"), ...args], { cwd: root, stdio: "pipe" });
});

/** One plugin session in a fresh QuickJS VM. */
async function openSession(bundlePath: string, seed: Record<string, string> = {}, settings: Record<string, unknown> = {}) {
  const QuickJS = await getQuickJS();
  const vm = QuickJS.newContext();
  const run = (code: string) => {
    const r = vm.evalCode(code);
    if (r.error) {
      const e = vm.dump(r.error);
      r.error.dispose();
      throw new Error(`QuickJS: ${JSON.stringify(e)}`);
    }
    const v = vm.dump(r.value);
    r.value.dispose();
    return v;
  };
  const pump = () => {
    for (let i = 0; i < 100; i++) {
      const r = vm.runtime.executePendingJobs();
      if (r.error) {
        const e = vm.dump(r.error);
        r.error.dispose();
        throw new Error(`QuickJS job: ${JSON.stringify(e)}`);
      }
      if (r.value === 0) break;
    }
  };
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) {
      run("__advance(50); __wake();");
      pump();
    }
  };
  run(FAKE_PHOENIX([...VERIFIED_PROP_NAMES], seed, settings));
  // Match Sunbird's loader (pinned crates/runtime/src/js/mod.rs compile()):
  // Function("phoenix", source)(api). No global `phoenix` is left behind.
  run(`(function(api) { delete globalThis.phoenix; new Function("phoenix", ${JSON.stringify(readFileSync(bundlePath, "utf8"))})(api); })(globalThis.phoenix)`);
  if (run("typeof globalThis.phoenix") !== "undefined") throw new Error("fake host leaked a global phoenix");
  pump();
  return { vm, run, pump, frames, store: () => JSON.parse(run("__store()") as string) as Record<string, string> };
}

/** Main menu index of rest/wake (src/client/ui/viewModels.ts "main"). */
const MAIN_REST_OR_WAKE = 4;

describe.each(["preview", "production"] as const)("built %s bundle on QuickJS (fake host, not a device test)", (target) => {
  const bundlePath = resolve(root, target === "preview" ? "dist/casualties-discord-preview.js" : "dist/casualties-discord.js");
  it("contains no browser globals", () => {
    const src = readFileSync(bundlePath, "utf8");
    expect(existsSync(bundlePath)).toBe(true);
    for (const g of ["document.", "window.", "setTimeout(", "requestAnimationFrame", "btoa(", "localStorage", "HTMLCanvasElement", "WebGL"])
      expect(src.includes(g), g).toBe(false);
    expect(src.startsWith("// @description")).toBe(true);
    expect(src).toMatch(/\/\/ @permissions\s+hooks/);
    if (target === "preview") expect(src).toMatch(/@description \[PREVIEW/);
    else expect(src).not.toMatch(/@description \[PREVIEW/);
  });

  it("[animated mode] starts, animates on phoenix.sleep, survives a tap, and cleans up on unload", async () => {
    const { vm, run, pump } = await openSession(bundlePath, {}, { renderMode: "animated" });
    try {
      expect(run("__stats.errors")).toEqual([]);
      expect(run("__stats.mounts")).toBeGreaterThan(0);
      const mountedNodes = run("__nodes()") as number;
      expect(mountedNodes).toBeGreaterThan(4);
      expect(run("__pendingSleeps()")).toBeGreaterThan(0);

      // Drive ~3 s of frames.
      for (let i = 0; i < 60; i++) {
        run("__advance(50); __wake();");
        pump();
      }
      expect(run("__stats.errors")).toEqual([]);
      expect(run("__stats.updates")).toBeGreaterThan(10);

      // Tap the pet body: must not throw inside the VM.
      // The plugin's id prefix is "cdx.<random>."; sprite containers end in "s<n>".
      expect(run(`__emit("press", "cdx.", {})`)).toBeGreaterThan(0);
      pump();
      run("__advance(50); __wake();");
      pump();
      expect(run("__stats.errors")).toEqual([]);

      run("__unload()");
      pump();
      expect(run("__nodes()")).toBe(0);
      expect(run("__stats.disk")).toBeGreaterThan(0); // state flushed on unload
      if (target === "production") {
        const saved = JSON.parse(run(`__saved("sim.v1")`) as string);
        expect(saved.schemaVersion).toBe(1);
        expect(saved.petId).toBe("pet-1");
        expect(saved.revision).toBeGreaterThan(0);
        expect(typeof saved.pendingMicros).toBe("number");
        expect(run(`__saved("preview.sim.v1")`)).toBeNull();
      } else {
        expect(run(`__saved("sim.v1")`)).toBeNull();
        expect(run(`__saved("preview.sim.v1")`)).not.toBeNull();
      }
    } finally {
      vm.dispose();
    }
  }, 30_000);

  it("default drawing: articulated in the device-test preview, the legacy sprite in production", async () => {
    const { vm, run, frames } = await openSession(bundlePath);
    try {
      frames(10);
      expect(run("__stats.errors")).toEqual([]);
      const articulated = run(`__nodesProps().filter(function(p){ return /articulated\\.pet$/.test(String(p.accessibilityId)); }).length`);
      const sprite = run(`__nodesProps().filter(function(p){ return /static\\.pet$/.test(String(p.accessibilityId)); }).length`);
      expect([articulated, sprite]).toEqual(target === "preview" ? [1, 0] : [0, 1]);
    } finally {
      vm.dispose();
    }
  }, 30_000);

  it("[static (legacy) mode] mounts one visible still pet, never calls ui.update, taps via onPress, cleans up", async () => {
    const { vm, run, pump, frames } = await openSession(bundlePath, {}, { renderMode: "static", speech: false });
    try {
      frames(40);
      expect(run("__stats.errors")).toEqual([]);
      expect(run("__stats.mounts")).toBe(1); // nothing changed, so exactly one mount
      expect(run("__nodes()")).toBe(5); // container + body clip + body image + face clip + face image
      expect(run("__stats.updates")).toBe(0); // no node ids are ever needed
      const hidden = run(`(function(){var h=0; __nodesProps().forEach(function(p){ if (p.hidden === true) h++; }); return h;})()`);
      expect(hidden).toBe(0);
      expect(run("__chooseCalls")).toBe(0);
      expect(run(`__press("cdx.")`)).toBe(1);
      pump();
      expect(run("__chooseCalls")).toBe(1);
      run("__unload()");
      pump();
      expect(run("__nodes()")).toBe(0);
    } finally {
      vm.dispose();
    }
  }, 30_000);

  it("[articulated mode, experimental] mounts one articulated character (software rotation: no rotation prop, verified props only), taps via onPress, cleans up", async () => {
    const { vm, run, pump, frames } = await openSession(bundlePath, {}, { renderMode: "articulated", speech: false });
    try {
      frames(40);
      expect(run("__stats.errors")).toEqual([]);
      expect(run("__stats.mounts")).toBe(1); // nothing discrete changed: one picture, not one per frame
      const nodes = run("__nodes()") as number;
      expect(nodes).toBeGreaterThan(18); // container + limbs container + 16 parts + details
      expect(nodes).toBeLessThanOrEqual(36);
      expect(run("__stats.updates")).toBe(0);
      expect(run(`__nodesProps().filter(function(p){ return p.rotation !== undefined; }).length`)).toBe(0);
      expect(run(`__nodesProps().filter(function(p){ return /articulated\\.pet$/.test(String(p.accessibilityId)); }).length`)).toBe(1);
      expect(run(`__press("cdx.")`)).toBe(1);
      pump();
      expect(run("__chooseCalls")).toBe(1);
      run("__unload()");
      pump();
      expect(run("__nodes()")).toBe(0);
    } finally {
      vm.dispose();
    }
  }, 30_000);

  it("[articulated mode, integrated] shows one Frost pet and one whole greeting, then removes both", async () => {
    const { vm, run, pump, frames } = await openSession(bundlePath, {}, { renderMode: "articulated", skin: "frost" });
    try {
      frames(40);
      expect(run("__stats.errors")).toEqual([]);
      expect(run(`__nodesProps().filter(function(p){ return /articulated\\.pet$/.test(String(p.accessibilityId)); }).length`)).toBe(1);
      expect(run(`__nodesProps().filter(function(p){ return p.text === "Oh, hello there!"; }).length`)).toBe(1);
      expect(run("__stats.mounts")).toBe(2);
      expect(run("__stats.updates")).toBe(0);
      run("__unload()");
      pump();
      expect(run("__nodes()")).toBe(0);
    } finally { vm.dispose(); }
  }, 30_000);

  it("[articulated mode, skin] the original patchwork skin decodes and draws inside QuickJS: textured parts are images, no rotation prop", async () => {
    const { vm, run, pump, frames } = await openSession(bundlePath, {}, { renderMode: "articulated", skin: "patchwork", speech: false });
    try {
      const t0 = Date.now();
      frames(40);
      const ms = Date.now() - t0;
      expect(run("__stats.errors")).toEqual([]);
      expect(run("__stats.mounts")).toBe(1);
      const images = run(`__nodesProps().filter(function(p){ return typeof p.uri === "string" && p.uri.indexOf("data:image/png;base64,") === 0; }).length`) as number;
      expect(images).toBeGreaterThanOrEqual(14);
      expect(run(`__nodesProps().filter(function(p){ return p.rotation !== undefined; }).length`)).toBe(0);
      console.log(`[quickjs ${target}] patchwork skin: first picture incl. decode + raster in ${ms} ms over 40 frames (x64 QuickJS, not a device)`);
      run("__unload()");
      pump();
      expect(run("__nodes()")).toBe(0);
    } finally {
      vm.dispose();
    }
  }, 30_000);

  it("menu action goes through the bundled simulation, is saved on unload, and restores in a new VM", async () => {
    const simKey = target === "production" ? "sim.v1" : "preview.sim.v1";
    const otherKey = target === "production" ? "preview.sim.v1" : "sim.v1";
    const a = await openSession(bundlePath);
    let first: { condition: string; revision: number };
    let storeA: Record<string, string>;
    try {
      a.frames(5);
      a.run(`__pick = ${MAIN_REST_OR_WAKE}`);
      expect(a.run(`__press("cdx.")`)).toBe(1); // static pet: a tap opens the main menu
      a.pump();
      expect(a.run("__chooseCalls")).toBeGreaterThan(0);
      a.frames(2);
      expect(a.run("__stats.errors")).toEqual([]);
      a.run("__unload()");
      a.pump();
      expect(a.run("__nodes()")).toBe(0);
      storeA = a.store();
      // storage.set(key, string) is JSON-encoded by the fake host; the value is the opaque save string.
      first = JSON.parse(JSON.parse(storeA[simKey]));
      expect(first.condition).toBe("sleeping");
      expect(storeA[otherKey]).toBeUndefined();
    } finally {
      a.vm.dispose();
    }

    const b = await openSession(bundlePath, storeA);
    try {
      b.frames(2);
      expect(b.run("__stats.errors")).toEqual([]);
      b.run("__unload()");
      b.pump();
      expect(b.run("__nodes()")).toBe(0);
      const storeB = b.store();
      const second = JSON.parse(JSON.parse(storeB[simKey]));
      expect(second.condition).toBe("sleeping"); // restored, not a fresh pet
      expect(second.revision).toBeGreaterThanOrEqual(first.revision);
      expect(storeB[otherKey]).toBeUndefined();
    } finally {
      b.vm.dispose();
    }
  }, 30_000);
});
