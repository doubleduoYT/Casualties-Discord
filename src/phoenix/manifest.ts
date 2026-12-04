/**
 * Plugin manifest, written as Sunbird `// @` header lines by build.mjs.
 * Format verified against sunbird web/tools/bundle-plugins.ts `banner()`.
 *
 * permissions: `hooks` is required for the raw view tree (`ui.mount`,
 * `ui.update`, `ui.find`, `ui.onEvent`) that draws the pet; per phoenix.d.ts
 * it "includes everything above", so `gateway` is implied. The plugin makes
 * no Discord API writes and no HTTP requests.
 * platform: the raw view tree lives in Sunbird's mobile runtime; desktop is
 * not targeted.
 */
export const manifest = {
  description: "Unofficial Casualties: Unknown fan virtual pet with survival care (local only)",
  version: "0.1.0-alpha",
  author: "DoubDu (HGSoft)",
  platform: "mobile",
  permissions: ["hooks"],
} as const;
