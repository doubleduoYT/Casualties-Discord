# Standalone physics playground

Agent: codex. This page imports the merged kinematic rig, cosmetic solver, pure pose projection and original procedural character art. It has no plugin entry point, runtime bridge, storage or external assets.

From the repository root, run:

```sh
npm ci
node experiments/physics-playground/build.mjs
```

Open `dist/physics-playground.html` in a browser. The builder accepts an optional output path. The HTML includes its CSS and bundled JavaScript and can run offline when opened by a browser that supports local HTML. An Android browser can also load the file from an ordinary HTTP server. It needs Canvas 2D and Pointer Events.

Stand, Rest and Sleep select kinematic poses. Drag on the body and release to throw using recent pointer velocity, or set the launch velocity in units of body height per second (spin is radians per second). Time scale slows the browser feed while preserving the fixed 60 Hz solver and its authored gravity. Recovery becomes available after settlement, or explicitly after timeout. Reset returns to standing and clears the counters. The debug overlay draws physical OBBs and the separate parent/child anchor points. Solver time is a smoothed browser-frame estimate for `advance`, excluding Canvas drawing.

## Download a CI build

In GitHub Actions, open a successful **Verify physics playground** run and download the `physics-playground-<commit>` artifact. Extract `physics-playground.html` from the ZIP and open it in your browser. GitHub requires access to the repository and retains the artifact for 30 days. To check the same TypeScript project locally, run `npx --no-install tsc -p experiments/physics-playground/tsconfig.json`.

If Android shows the page layout without a character and the stage says to open it in a browser, the file preview may be blocking scripts. Extract the HTML before opening it directly in Chrome or Firefox, or load the same file from a trusted HTTP server. A separate startup error appears if the browser runs JavaScript but initialization fails.
