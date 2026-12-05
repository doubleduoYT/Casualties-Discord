import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(process.argv[2] ?? "dist/physics-playground.html");
const html = await readFile(resolve(here, "index.html"), "utf8");
const result = await build({
  entryPoints: [resolve(here, "playground.ts")],
  bundle: true,
  minify: true,
  write: false,
  format: "iife",
  target: "es2020",
});
const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
await mkdir(dirname(target), { recursive: true });
await writeFile(target, html.replace("<!-- playground-bundle -->", () => `<script>${script}</script>`));
console.log(target);
