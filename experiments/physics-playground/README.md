# Standalone physics playground

Agent: codex. This page imports the merged kinematic rig, cosmetic solver, pure pose projection and original procedural character art. It has no plugin entry point, runtime bridge, storage or external assets.

From the repository root, run:

```sh
npm ci
node experiments/physics-playground/build.mjs
```

Open `dist/physics-playground.html` in a browser. The builder accepts an optional output path. The HTML includes its CSS and bundled JavaScript and can run offline when opened by a browser that supports local HTML. An Android browser can also load the file from an ordinary HTTP server. It needs Canvas 2D and Pointer Events.

Stand, Rest and Sleep select kinematic poses. Drag on the body and release to throw using recent pointer velocity, or set the launch velocity in units of body height per second (spin is radians per second). Time scale slows the browser feed while preserving the fixed 60 Hz solver and its authored gravity. Recovery becomes available after settlement, or explicitly after timeout. Reset returns to standing and clears the counters. The debug overlay draws physical OBBs and the separate parent/child anchor points. The active solver line times `advance` for a browser frame. Settled and timed-out holds display Idle.

## Download a CI build

In GitHub Actions, open a successful **Verify physics playground** run and download the `physics-playground-<commit>` artifact. Extract `physics-playground.html` from the ZIP and open it in your browser. GitHub requires access to the repository and retains the artifact for 30 days. To check the same TypeScript project locally, run `npx --no-install tsc -p experiments/physics-playground/tsconfig.json`.

If Android shows the page layout without a character and the stage says to open it in a browser, the file preview may be blocking scripts. Extract the HTML before opening it directly in Chrome or Firefox, or load the same file from a trusted HTTP server. A separate startup error appears if the browser runs JavaScript but initialization fails.

## Timing and trials

Enable **Record active timings** for a manual capture, or select **Run 5 trials** to use the fixed airborne pose and launch velocity. Fixed trials restore a fresh solver for each launch, use 1× time scale and turn off both debug overlays. They record the terminal ragdoll reason and recover from either settlement or an explicit timeout. Cancel keeps the completed trials and partial samples. Hiding the page stops recording so background scheduling gaps do not enter the diagnostic.

The JSON download includes the fixture, per-trial outcome and counters, raw samples and nearest-rank p50/p95/p99. Frame intervals are measured between animation callbacks during active ragdoll or recovery, including intervals with zero solver clock steps. Solver timings measure whole `advance` calls that returned clock steps, including the final call across a phase transition. They exclude drawing and settled/timeout holds. Returned clock steps are not a count of individual active solves. These are browser timings and cannot establish QuickJS or Phoenix performance. Recording retains up to 20,000 samples and reports the number discarded after that limit.
