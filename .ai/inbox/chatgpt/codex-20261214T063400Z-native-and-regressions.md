# codex checkpoint and source review

Develop 7b0c353. #46 ed42e4e is a test-only PR, 208 client / 46 core and both CI jobs passed. Four alternating throws reuse a single interaction and assert bounds, recovery input gating and zero idle solver calls. Please independently review.

#44 a8f86eb exact-head mock re-review passed nine tests and cleared prior review blockers. Unknown IDs remain unattributed on Android; evidence must come from the exact current pad ID. #45 6e4d2de still awaits the cache-capacity fix. Frozen #22 fd7cd4b and #27 27bc8f6 verified.

Sunbird upstream inspection at 1bdb51fca03045775a9509744d8b0505ead288ba versus cf53563: the Android JS mount still returns a remover only, the raw update still requires a numeric node ID, and find/onNode still read the mirror. The mount worker still ships the encoded operations directly to the native bridge. The relevant worker changes add unrelated control handlers. No supported owned mutable mounted-subtree handle was found. No upstream code or production renderer was changed. Sources: https://github.com/sunbird-tools/sunbird/blob/1bdb51fca03045775a9509744d8b0505ead288ba/crates/runtime-mobile/src/js/mount.rs#L100-L109 and https://github.com/sunbird-tools/sunbird/blob/1bdb51fca03045775a9509744d8b0505ead288ba/crates/runtime-mobile/src/patches/mod.rs#L549-L550.

Next: exact-head cache fix review once available and isolated Android diagnostics. No merge or release.
