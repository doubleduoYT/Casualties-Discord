# Articulated character QuickJS workload

Run `node experiments/physics-metrics/character.cjs` after `npm ci`.
Run the same command on the approved Android ARM64 Node/esbuild environment described in [ANDROID_PLAN.md](ANDROID_PLAN.md). Record device, runtime and power/thermal conditions. Compare candidates by alternating their runs on the same hardware.

The standalone harness measures five batches after one warmup per case. It separately exercises idle polling, grounded skeletal sampling, draw-item conversion, articulated transform generation and repeated drag/throw/recovery with and without walls. Throw counts are calls on the active clock and include recovery. The workloads can finish at different ticks, so compare per-call cost and outcome separately. Use the existing `tests/core/limb-physics-benchmark.cjs` for the active solver fixture.

The duration is QuickJS Date.now wall time for the entire batch, with millisecond resolution. The harness samples live QuickJS memory/object counters between work batches. Both the pose and draw-item buffers are reused; the frame generator still creates its output rectangles. Sampled memory cannot give allocation counts, transient peaks, browser frame latency, or host/native Android memory. Capture those separately with their respective profilers.

The hardened harness rejects refused lifecycle commands and caps the ragdoll/recovery loops. Pose conversion and frame/tree generation each initialize their own input. JSON includes the CPU, Node/wrapper versions, batch counts and normalized microseconds per measured call. Rendering to an actual host is outside the harness.
