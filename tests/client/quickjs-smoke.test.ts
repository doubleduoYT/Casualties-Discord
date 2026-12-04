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


const FAKE_PHOENIX = (allowed: string[]) => `
(function () {
  var ALLOWED = new Set(${JSON.stringify(allowed)});
  var nodes = new Map(); var nextId = 1; var nextMount = 1;
  var handlers = {}; var watchers = []; var unloads = []; var sleeps = [];
  var store = {}; var stats = { mounts: 0, updates: 0, disk: 0, errors: [], logs: 0 };
  function check(p) { for (var k in (p || {})) if (!ALLOWED.has(k)) throw new TypeError("unknown Phoenix prop " + k); }
  function mountTree(parent, n, m, out) {
    check(n.props); var id = nextId++;
    nodes.set(id, { id: id, props: Object.assign({}, n.props || {}), m: m }); out.push(id);
    (n.children || []).forEach(function (c) { mountTree(id, c, m, out); });
  }
  var sig = function (n) { return { name: n }; };
  globalThis.__stats = stats;
  globalThis.__saved = function (k) { return store[k] === undefined ? null : JSON.parse(store[k]); };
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
      choose: function () { return Promise.resolve(-1); },
      openPage: function () { return { close: function () {} }; },
      notify: function () { return function () {}; },
      toast: function () {},
      mount: function (parent, node) {
        stats.mounts++; var m = nextMount++; var out = []; mountTree(parent, node, m, out);
        out.forEach(function (id) { var aid = nodes.get(id).props.accessibilityId;
          watchers.forEach(function (w) { if (aid && aid.indexOf(w.p) === 0) w.cb({ id: id, accessibilityId: aid }); }); });
        return function () { nodes.forEach(function (n, id) { if (n.m === m) nodes.delete(id); }); };
      },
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
    settings: { define: function (s) { var v = {}; for (var k in s) if ("default" in s[k]) v[k] = s[k].default; return v; } },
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

  it("starts, animates on phoenix.sleep, survives a tap, and cleans up on unload", async () => {
    const QuickJS = await getQuickJS();
    const vm = QuickJS.newContext();
    try {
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

      run(FAKE_PHOENIX([...VERIFIED_PROP_NAMES]));
      // Match Sunbird's real loader: Function("phoenix", source)(api).
      // The fake initially exposes an API solely to hand it into this wrapper.
      // Remove the global before evaluating the bundle to catch silent no-op entry bugs.
      run(`(function(api) { delete globalThis.phoenix; new Function("phoenix", ${JSON.stringify(readFileSync(bundlePath, "utf8"))})(api); })(globalThis.phoenix)`);
      expect(run("typeof globalThis.phoenix")).toBe("undefined");
      pump();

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
});
