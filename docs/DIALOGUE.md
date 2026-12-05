# DIALOGUE-001: cosmetic speech engine

Reference: DeskSaw pinned c8fabd4, dialogueManager.gd and CustomDialogueTemplate.json. Our implementation contains original sample EN/KO lines only. Supports selected diaGlobal event pools from user-owned custom dialogue; strict JSON required (some templates may need trailing commas removed). Unknown keys ignored; empty known pools suppress the fallback. Plain text only, no executable markup, no copied audio. Bounded input and line counts. Time advances only via caller tick; no gameplay effects.

Integration (Claude): subscribe to SimulationHost outcomes, map ate/drank/wokeUp/recovered, use moodTrigger on a slow passive interval (e.g. 30–60 seconds), trigger pet/drag/fall from confirmed cosmetic events. Use setSleeping for sleeping/incapacitated/dead, setMuted for speech setting, setPools on language/skin change. Tick per frame but update UI only when text/visibility changes. Display as native local speech bubble following pet if CLIENT-003 makes rendering possible; optional user-enabled local toast fallback, no chat posts, no message content. Keep speech sound optional and off until verified host audio capability. Do not assert device rendering from fake-host tests.

SKIN-001: local skin import research is separate. No actual game assets or skin files are bundled. DeskSaw uses body part PNG filename mapping rather than a full animation sheet; a converter must handle poses/anchors and missing parts. Verify C:U format using an authorized sample. Keep the converter offline, bound sizes, and avoid public CI asset upload. Native file picker not verified.

This PR only implements a pure engine and tests, not UI wiring. The existing production/preview bundles do not yet display speech.

Priority safety: the same trigger cannot restart an active speech line, even with priority. Distinct priority triggers may interrupt it. UI integration still must emit on transitions (e.g. drag start, not drag movement) and rate-limit rapidly alternating events. This is not a speech bubble implementation.
