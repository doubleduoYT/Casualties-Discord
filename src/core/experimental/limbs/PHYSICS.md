# LIMB-002 cosmetic articulated physics

Agent: codex. The module is headless and experimental. Parameters are independently authored for normalized body-height units. This module has no production imports, renderer dependencies, injuries, saving, or shared interface changes.

## Interface and state

Construct CosmeticPhysics with an existing KinematicModel and optional floorY and settleTimeoutSteps. Full geometry has 16 parts and 15 joints, with the same pose stride and optional tail as LIMB-001. The built-in gravity is 5.5 body heights/s², with original damping and tangential friction. Colliders use the rotated part boxes against one horizontal floor. No self collision or restitution is modeled.

- Read mode and settlement separately. The client exclusively owns its posed samples via setPosedPose; it must freeze its rendered root during ragdoll and recovery. A new ragdoll preserves the exact current pose, uses consecutive active timed samples when available, or a supplied root linear/angular velocity otherwise. The first timed sample, including after a pause or a posed handback, only establishes a baseline. Recovery can be interrupted into ragdoll with its current velocity and pose.
- advance(seconds) consumes a rational 60 Hz clock from integer microseconds. It accepts up to one second of input per call, runs at most four substeps, drops excess whole debt within the accepted interval, and retains the fractional remainder. Calls can return clock steps while posed or held. Pause drops debt and invalidates old posed velocity samples.
- A ragdoll is settled only after 24 consecutive supported quiet ticks with anchor error ≤0.018 body units and angle-limit error ≤0.060 rad. The default timeout is 720 active ticks. Timed-out poses are held, separately labeled, and require recover(true). This opt-in recovery can start from an airborne timeout pose.
- Recovery preserves the capture and blends parent-local offsets, shortest relative angles and residual anchor gaps. It lifts the pose as a unit if needed to keep the floor clear. At 39 ticks it hands back grounded stand and zero velocity. Endpoint comparisons allow Float32 round-off.
- readPose(out) and readVelocity(out) reuse optional caller-owned Float32Array buffers. Angle stays radians, linear velocity uses body heights per second. Out-of-range transient coordinates reset to a grounded canonical pose and increment numericalResets. Read lastHandoff to distinguish "numerical-reset" from "recovered". Invalid samples are rejected before mutation. Dataset-specific tolerances are not guarantees for arbitrary poses.

## Regression and measurement

For a full rig launched from pelvis y=1.28, floor y=0.15, angle 0.4 rad and initial root x velocity 1 and angular velocity 2, sampling each tick on Node gave settlement at tick 126. Peak anchor error was 0.01579 body units and peak angle-limit error was 0.18732 rad. Final errors were 0.00393 body units and 0.03826 rad; worst floor gap was −9.7e−9 body units at Float32 output precision. This fixture uses tolerance-based iterative constraints. Peak in-motion angle error can exceed the settled tolerance.

Run the standalone benchmark with Node after npm ci.

```sh
node tests/core/limb-physics-benchmark.cjs
```

Measured in standalone QuickJS via quickjs-emscripten 0.31.0 on cloud Linux x64, AMD EPYC 9V74. Thirty measured batches after five warmups, with 15 four-step updates per batch. The fixture starts airborne and runs through initial floor contacts. Setup is outside timing; one VM invocation and result conversion per batch are included. Median batch 23.309 ms, p95 batch 24.122 ms. Median batch average 0.3885 ms per substep. The p95 batch corresponds to an average of 0.4020 ms/substep or 1.6081 ms/four-step update. These are batch-derived averages, not individual frame percentiles.

The stabilization sweep settled all 45 cases with exact replay and zero numerical resets. The grid used root y ∈ {0.8, 1.6, 3}, angles ∈ {−2, −1, 0, 1, 2}, spins ∈ {−4, 0, 4} and vx = 1.5, comparing 50 ms updates against pairs of 25 ms updates. The maximum sampled anchor gap was 0.05778 in motion. The supported quiet fixture at x=1, y=0.5 and angle=2 reached settlement on tick 164 at 0.05415 rad angle-limit residual. That fixture motivated the revised 0.060 rad gate. Forced airborne timeout remains covered.

The post-stabilization QuickJS rerun on the same reported CPU model measured 27.039 ms median batch and 32.301 ms p95 batch, corresponding to 0.4507 and 0.5384 ms/substep, respectively. The p95 batch average was 2.1534 ms per four-step update. These cloud measurements exceeded the provisional numeric budgets below.

Provisional Android targets remain ≤0.5 ms p95 per substep, ≤2 ms p95 per four-step update, and no sustained heap growth in a 10-minute soak. Android, host rendering time, individual-step percentiles, and the memory soak are unmeasured. Claude can review snapshot publication and mode handoff separately. Continuous or discrete native presentation is outside LIMB-002.

### Exact trigonometry reuse after PR #30

The wall-clock regression was variable: a fresh uninstrumented baseline produced 0.4762 ms/substep at the p95 batch versus the earlier 0.5384. Separate QuickJS instrumentation of 35 fixture runs (including warmups) counted 126,000 joint solves, 8,400 floor projections and 2,170 residual measurements. Sum of coarse, instrumented Date.now intervals was 925 ms, 171 ms and 99 ms respectively. These intervals include instrumentation overhead and are useful for ranking only.

The solver now computes sine and cosine once per body within each constraint axis, then recomputes for the next axis after angles have changed. Residual measurement also reuses values within each joint. Floor projection already computes one sine and cosine per part and pass. It remains unchanged. Instrumented sine and cosine counts each fell from 1,273,680 to 704,580 (44.7%). Iteration count, position/angle correction order, and settlement criteria are unchanged.

A fresh uninstrumented optimized run measured 0.4089 ms/substep median batch average, 0.4524 ms/substep p95 batch average and 1.8097 ms per four-step update at that batch. In three additional interleaved baseline/optimized runs on the shared Linux x64 host while tests were running, median-batch averages ranged 0.371–0.482 baseline and 0.351–0.384 optimized. Their p95-batch averages ranged 0.541–0.733 baseline and 0.572–0.799 optimized. The tails overlap and do not establish a p95 improvement. Android timings and memory targets remain unverified.

A temporary standalone QuickJS differential harness compared the merged and optimized solvers across all 45 launch cases. Every output pose and velocity element (including signed zero), residual, mode, settlement, reset count and recovery handoff matched at each of 8,559 ticks. The committed replay sweep also validates settled poses and equivalent time partitions. The existing explicit airborne timeout test remains active.

### Optional side walls

Pass `boundsX: [min, max]` in absolute model units to constrain drag,
ragdoll, and recovery. The caller supplies the screen-to-model mapping.
The walls contain the rotated boxes for every part. Projection translates
the entire pose to preserve joint geometry, removes outward velocity, and
damps vertical movement on contact. A wall does not count as floor support.
If an intermediate pose becomes wider than the span, the solver reports
`numerical-reset` and restores a wall-contained standing pose. A span that
cannot fit the standing pose is rejected when constructing the solver.
Caller-authored poses outside configured walls are rejected without changing
state. Omit `boundsX` to keep free horizontal motion.

Wall projection and posed validation reuse a solver-owned offset pair. Callers can also provide a reusable pair to `horizontalOffsetRange`, or receive a separate result when no pair is supplied. Standalone QuickJS differential testing against `f234f5f` matched each pose, velocity, residual and transition across 689 ticks, with and without walls. This verifies fixture equivalence and avoids transient arrays without establishing a wall-clock performance gain.
