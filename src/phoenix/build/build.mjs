// Bundles src/phoenix/index.ts into dist/casualties-discord.js for Sunbird.
// Mirrors sunbird web/tools/bundle-plugins.ts: esbuild IIFE, es2023, opened by `// @` lines.
import { build } from "esbuild";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const out = resolve(root, "dist/casualties-discord.js");
const src = readFileSync(resolve(root, "src/phoenix/manifest.ts"), "utf8");
const pick = (k) => new RegExp(`${k}:\\s*"([^"]*)"`).exec(src)?.[1];
const perms = /permissions:\s*\[([^\]]*)\]/.exec(src)?.[1].match(/"([^"]+)"/g)?.map((s) => s.slice(1, -1)) ?? [];
const banner = [
  `// @description ${pick("description")}`,
  `// @version ${pick("version")}`,
  `// @author ${pick("author")}`,
  `// @platform ${pick("platform")}`,
  perms.length ? `// @permissions ${perms.join(" ")}` : null,
].filter(Boolean).join("\n");

mkdirSync(dirname(out), { recursive: true });
await build({
  entryPoints: [resolve(root, "src/phoenix/index.ts")],
  bundle: true,
  format: "iife",
  target: "es2023",
  platform: "neutral",
  minify: process.argv.includes("--minify"),
  banner: { js: banner },
  outfile: out,
  logLevel: "warning",
  legalComments: "inline",
});
console.log(`built ${out} (${statSync(out).size} bytes)`);
