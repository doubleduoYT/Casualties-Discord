import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM build script without type declarations
import { bannerFor, buildPlugin, devMockInputs, publishBundle } from "../../src/phoenix/build/build.mjs";

describe("plugin build (INT-001 gate A)", () => {
  it("the preview build is labelled and is the only one allowed to contain the mock", async () => {
    const r = await buildPlugin("preview");
    expect(r.mocks.length).toBeGreaterThan(0);
    expect(bannerFor("preview")).toMatch(/@description \[PREVIEW/);
    expect(bannerFor("preview")).toMatch(/@version .*\+preview/);
    expect(bannerFor("production")).not.toMatch(/PREVIEW|\+preview/);
  });

  it("detects dev-mock modules in a bundle graph", () => {
    expect(devMockInputs({ inputs: { "src/phoenix/plugin.ts": {}, "src/client/dev-mocks/mockSimulation.ts": {} } })).toEqual(["src/client/dev-mocks/mockSimulation.ts"]);
    expect(devMockInputs({ inputs: { "src/core/index.ts": {}, "src/phoenix/plugin.ts": {} } })).toEqual([]);
  });

  it("builds production with the real core and no mock", async () => {
    const r = await buildPlugin("production");
    expect(r.mocks).toEqual([]);
    expect(readFileSync(r.out, "utf8")).not.toMatch(/\[PREVIEW|preview\.sim\.v1.*mockSimulation/);
    expect(r.bytes).toBeGreaterThan(0);
  });

  it("rejects a contaminated graph before publishing any file", () => {
    const dir = mkdtempSync(join(tmpdir(), "cdx-build-"));
    const out = join(dir, "bad.js");
    try {
      const result = {
        metafile: { inputs: { "src/client/dev-mocks/mockSimulation.ts": {} } },
        outputFiles: [{ contents: Buffer.from("mock payload") }],
      };
      expect(() => publishBundle("production", result, out)).toThrow(/development mocks/);
      expect(existsSync(out)).toBe(false);
      writeFileSync(out, "stale previous build");
      expect(() => publishBundle("production", result, out)).toThrow(/development mocks/);
      expect(existsSync(out)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
