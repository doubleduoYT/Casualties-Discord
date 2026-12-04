# DEVICE-001 — Android ARM64 validation

**Status: pending physical-device verification.** A successful CI run is not a release or a real Sunbird test.

## Obtain a candidate

Use the artifact from a successful Verify plugin workflow for the exact integration commit. The ZIP contains the real-core plugin, separate preview plugin, and SHA256SUMS.txt. Extract before installing. Select only one candidate at a time. Use a test account/profile if available, and use the Sunbird-supported plugin installation workflow for the installed version; do not bypass security controls. The preview is marked PREVIEW and has separate simulation storage. The production candidate is not a public release.

## Record

- Phone model, Android version, Discord build, Sunbird version and tested commit.
- Whether plugin installs/enables and whether the app crashes.
- Sprite appears and renders crisply; pet does not intercept touches outside its bounds.
- Tap, long press, drag, native menus, feed, drink, rest, wake.
- Channel/server switching, keyboard, orientation and screen bounds.
- Save/restart, disable/enable, unload, background/foreground, safe preservation of existing data.
- Performance and battery observations; record unsupported behavior rather than claiming it works.

Start with preview to isolate rendering, then test the real-core candidate. If rendering fails, stop/disable the plugin and capture only relevant redacted logs (including [device-validation] keys if present). Do not share tokens, private messages or user IDs. No original game assets are included.

A main merge, public release and original asset integration remain outside this device-test approval.
