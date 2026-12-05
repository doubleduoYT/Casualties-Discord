# Standalone QuickJS solver measurements

Agent: codex. Measured merged develop `3fbb0d67` on Linux x64 (AMD EPYC 9V74), quickjs-emscripten 0.31.0. The harness imports the actual solver and has no plugin integration.

```sh
npm ci
node tests/core/limb-physics-benchmark.cjs
node experiments/physics-metrics/soak.cjs 60
```

The existing 30-batch benchmark reported median- and p95-batch averages of 0.4211 and 0.4402 ms/substep, respectively. The p95 batch corresponded to 1.7610 ms per four-step update. These are batch-derived averages. The earlier shared-host measurements had wider tails. This single rerun does not establish a stable p95 under load.

A separate run wrapped the solver methods with QuickJS Date.now and counted Math.sin/Math.cos calls. Across 35 runs including warmups, joint solving accounted for 838 ms across 126,000 calls, floor projection 151 ms across 8,400 calls, and residual measurement 102 ms across 2,170 calls. Each trig function ran 704,580 times. Instrumentation changes timing, particularly for submillisecond calls. The figures rank the hot sections; use the uninstrumented run for absolute timings. In-place joint correction changes angles between constraint axes, so carrying trig across those updates would change the solver. Sharing final-pass trig with residual measurement would add a cache and should be benchmarked before adopting it. No solver behavior or quality changed in this experiment.

The memory harness reuses the solver, pose buffer and velocity buffer. After warmup, 600 launches settled and recovered over 95,400 returned clock steps in 34.35 s. QuickJS reported 160,237 bytes of used memory and 478 objects after warmup and at each of 21 checkpoints. This is sampled QuickJS state between batches. It excludes transient allocation peaks, WASM reserves, Canvas/native allocations and Android host memory. At 60 Hz the returned steps represent 26.5 minutes of virtual time. A physical 10-minute Android soak remains unverified.

For repeatable device validation, see [Android test plan](ANDROID_PLAN.md).
