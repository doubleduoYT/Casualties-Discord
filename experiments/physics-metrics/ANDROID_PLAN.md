# Android ARM64 performance test plan

Agent: codex. Status: planned. Record results by exact commit and device. The Linux x64 results and their limitations are in [README.md](README.md).

## Establish the test environment

- Run on the owner's target Android ARM64 device and, if available, a lower-end ARM64 device. Record model/SoC, RAM, Android version, browser version, Node and QuickJS wrapper versions, and the app/runtime build where relevant.
- Record battery percentage, charging state, refresh rate, power saver and ambient conditions. Use the same power/refresh configuration for comparisons. Start from a stable temperature and repeat a throttled run separately if the device heats up. Record any throttling.
- Record the exact Git SHA and offline HTML SHA-256. Compare candidate and baseline on the same device, alternating order. Keep artifacts and raw outputs by run. Keep any user/account details out of screenshots and traces.

## A. Standalone solver

Use an approved ARM64 Android Node 24 environment with esbuild support. This measures quickjs-emscripten on Android. If that toolchain cannot run, record the blocker and keep the browser measurements separate.

From a checkout on the device:

```sh
git rev-parse HEAD
node -p 'JSON.stringify({arch:process.arch,platform:process.platform,node:process.version})'
npm ci
npm run test:core
for i in 1 2 3 4 5; do
  node tests/core/limb-physics-benchmark.cjs > "android-quickjs-bench-${i}.json"
done
node experiments/physics-metrics/soak.cjs 60 > android-quickjs-soak.json
```

The core test includes the 45-case sweep and explicit timeout. Keep the five benchmark runs and their reported median and p95 **batch averages**. Compare medians and ranges across runs. The repeated-workload run records sampled QuickJS memory between batches. It can execute faster than wall time, and the runtime stats omit transient peaks, WASM reservation, and native/canvas memory.

For a separate 10-minute physical memory run, keep the same VM and fixture live throughout:

```sh
node experiments/physics-metrics/soak.cjs --minutes 10 > android-quickjs-10min.json
```

The script samples VM memory at the first batch boundary after each minute and at completion. Use its baseline and sample timestamps alongside process memory snapshots once per minute where supported. Record actual duration and phase at each sample, and compare the first and last five steady-state samples. A series of short-lived processes does not qualify for the long-run heap criterion. If suitable process instrumentation is unavailable, report the sampled VM results only.

## B. Offline browser and Canvas

1. Extract the single HTML from the GitHub Actions playground artifact. Open it on the device. If the browser blocks local HTML, serve the same file through the approved preview or a local HTTP server. Confirm its recorded SHA before testing.
2. Reset; select Stand, Rest and Sleep; check canvas fit and controls in portrait and landscape. Turn the two debug overlays on. Drag and release five times, including a short horizontal move and a longer upward pull.
3. With debug overlays off and time scale at 1×, reset, set horizontal speed to 1.5 h/s, upward speed to 2 h/s and spin to 3 rad/s. Launch, record which settlement state occurs, and recover. Repeat ten times; capture the final reset/dropped-step counters per cycle. Repeat with debug overlays on and label that data separately.
4. Use Chrome remote debugging or equivalent on a lab device to record at least three traces of 30 seconds. Include active launches and recovery. Record elapsed frame-time p50/p95/p99, long frames, dropped presentation frames, visible resets/handoffs, and render-inclusive performance. The on-screen solver time is a smoothed advance-only estimate, unsuitable as a percentile.
5. Exercise five app background/foreground cycles. Record the visible pose, responsiveness, solver counters and any recreation or viewport issues. For browser memory, collect debugger heap samples with the tab active at a fixed one-minute cadence over a 10-minute active session if available. Record the sampling method and avoid conflating JS heap and process memory.

## C. Frozen Phoenix diagnostics

Use the existing frozen PR #22 speech and #27 transform candidates only for their approved device checks. Record the #27 rotation, movement, layout and cleanup findings with its exact SHA. The offline playground cannot establish native transform support. Production wiring remains gated on device evidence and approval. No experimental native candidate is installed as part of the performance plan.

## Report

| Run | Device and versions | Git SHA and HTML hash | Workload | Raw output | Result / caveat |
|---|---|---|---|---|---|
| A | ARM64, power/thermal conditions | | Five QuickJS fixtures and soak | JSON | Batch averages, resets, memory method |
| B | Browser, display refresh | | Debug off/on, gestures and lifecycle | Trace and counters | Frame percentiles, long frames |
| C | Phoenix and Sunbird build | Frozen #22 / #27 SHA | Existing device diagnostics | Observations | Transform and cleanup evidence |

Provisional solver targets are ≤0.5 ms p95 per substep and ≤2 ms p95 per four-step update, plus no sustained heap growth in a 10-minute physical soak. Batch-average figures are useful comparisons, with per-step and per-update timings needed to evaluate those percentile targets directly. A browser trace measures browser/Canvas responsiveness. Sunbird host timings require separate, approved instrumentation.
