// Runs the headless condition laboratory (experiments/pet-lab/conditionLab.ts).
// Usage: node experiments/pet-lab/condition-lab.mjs [legs|arm|collapse|all] [default|patchwork|frost]
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const result = await build({ entryPoints: [resolve(here, "conditionLab.ts")], bundle: true, write: false, format: "esm", platform: "node", target: "es2022" });
const mod = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
const [scenario = "all", skin = "patchwork"] = process.argv.slice(2);
for (const name of scenario === "all" ? ["legs", "arm", "collapse"] : [scenario]) {
  console.log(`\n== ${name} (${skin}) — synthetic, cosmetic only ==`);
  console.table(mod.runConditionLab(name, skin));
}
