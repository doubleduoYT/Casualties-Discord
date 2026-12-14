// Materialize Codex-authored 8×8 teal checker art. Run with the target folder as the sole argument.
const { copyFileSync, mkdirSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const target = resolve(process.argv[2] ?? "dist/example-skin");
mkdirSync(target, { recursive: true });
copyFileSync(join(__dirname, "skin.json"), join(target, "skin.json"));
writeFileSync(join(target, "teal.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAN0lEQVR4nGPIm9jDYDOx5z8I54HpnWCcB6EZ0CR7kCXBmAFVsgdFEsRmQJXEsOI/naxgwGMFAwDySZu/+fZUEAAAAABJRU5ErkJggg==", "base64"));
