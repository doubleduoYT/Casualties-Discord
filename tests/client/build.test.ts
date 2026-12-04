import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM build script without type declarations
import { bannerFor, buildPlugin, devMockInputs } from "../../src/phoenix/build/build.mjs";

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

  it("refuses a production build until the real-core entry exists", async () => {
    await expect(buildPlugin("production")).rejects.toThrow(/production\.ts does not exist yet/);
  });
});
