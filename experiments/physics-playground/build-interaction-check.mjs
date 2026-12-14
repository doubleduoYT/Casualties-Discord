import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(process.argv[2] ?? "dist/interaction-check.html");
const result = await build({ entryPoints: [resolve(here, "interaction-check.ts")],
  bundle:true, write:false, format:"iife", target:"es2020" });
const code = result.outputFiles[0].text.replace(/<\/script/gi,"<\\/script");
await mkdir(dirname(target),{recursive:true});
await writeFile(target,`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Browser interaction check</title><h1>Browser interaction check</h1><canvas width="360" height="180"></canvas><p><output>Waiting for JavaScript</output></p><script>${code}</script></html>`);
console.log(target);
