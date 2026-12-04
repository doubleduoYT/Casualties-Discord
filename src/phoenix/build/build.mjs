// Bundles a Sunbird plugin: esbuild IIFE, es2023, opened by `// @` header
// lines (Sunbird crates/runtime/src/update.rs, installer.rs: one .js file).
//
//   node src/phoenix/build/build.mjs                 -> preview build (mock simulation)
//   node src/phoenix/build/build.mjs --production    -> production build (real core)
//
// The production build inspects esbuild's module graph and FAILS if anything
// from src/client/dev-mocks is bundled (INT-001 gate A).
import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export const TARGETS = {
  preview: {
    entry: "src/phoenix/preview.ts",
    out: "dist/casualties-discord-preview.js",
    descriptionPrefix: "[PREVIEW — mock simulation, not the game core] ",
    versionSuffix: "+preview",
  },
  production: {
    // Real core only; validated before the output is written.
    entry: "src/phoenix/production.ts",
    out: "dist/casualties-discord.js",
    descriptionPrefix: "",
    versionSuffix: "",
  },
};

/** Inputs of a bundle that come from development mocks. */
export function devMockInputs(metafile) {
  return Object.keys(metafile.inputs).filter((p) => p.replace(/\\/g, "/").includes("src/client/dev-mocks/"));
}

export function bannerFor(target) {
  const src = readFileSync(resolve(root, "src/phoenix/manifest.ts"), "utf8");
  const pick = (k) => new RegExp(`${k}:\\s*"([^"]*)"`).exec(src)?.[1];
  const perms = /permissions:\s*\[([^\]]*)\]/.exec(src)?.[1].match(/"([^"]+)"/g)?.map((s) => s.slice(1, -1)) ?? [];
  const t = TARGETS[target];
  return [
    `// @description ${t.descriptionPrefix}${pick("description")}`,
    `// @version ${pick("version")}${t.versionSuffix}`,
    `// @author ${pick("author")}`,
    `// @platform ${pick("platform")}`,
    perms.length ? `// @permissions ${perms.join(" ")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Validate before publishing; a rejected bundle cannot write its bytes to disk. */
export function publishBundle(target, result, out) {
  const mocks = devMockInputs(result.metafile);
  if (target === "production" && mocks.length) {
    rmSync(out, { force: true });
    throw new Error(`production bundle contains development mocks: ${mocks.join(", ")}`);
  }
  if (result.outputFiles?.length !== 1) {
    rmSync(out, { force: true });
    throw new Error("expected a single plugin output");
  }
  writeFileSync(out, result.outputFiles[0].contents);
  return mocks;
}

export async function buildPlugin(target = "preview", { minify = false } = {}) {
  const t = TARGETS[target];
  if (!t) throw new Error(`unknown target ${target}`);
  const entry = resolve(root, t.entry);
  const out = resolve(root, t.out);
  if (!existsSync(entry)) {
    rmSync(out, { force: true });
    throw new Error(`${t.entry} does not exist yet: the production entry is added by INT-001 after the core (PR #1) is merged.`);
  }
  mkdirSync(dirname(out), { recursive: true });
  try {
    const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    target: "es2023",
    platform: "neutral",
    minify,
    banner: { js: bannerFor(target) },
    outfile: out,
    logLevel: "warning",
    legalComments: "inline",
    metafile: true,
    write: false,
    });
    const mocks = publishBundle(target, result, out);
    return { out, bytes: statSync(out).size, mocks };
  } catch (err) {
    rmSync(out, { force: true });
    throw err;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv.includes("--production") ? "production" : "preview";
  try {
    const r = await buildPlugin(target, { minify: process.argv.includes("--minify") });
    console.log(`built ${target}: ${r.out} (${r.bytes} bytes)${r.mocks.length ? " [contains dev mock]" : ""}`);
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err));
    process.exit(1);
  }
}
