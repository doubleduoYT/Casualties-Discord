# LIMB-002 cosmetic articulated physics

Agent: codex. The module is headless and experimental. Parameters are independently authored for normalized body-height units. This module has no production imports, renderer dependencies, injuries, saving, or shared interface changes.

## Interface and state

Construct CosmeticPhysics with an existing KinematicModel and optional floorY and settleTimeoutSteps. Full geometry has 16 parts and 15 joints, with the same pose stride and optional tail as LIMB-001. The built-in gravity is 5.5 body heights/s², with original damping and tangential friction. Colliders use the rotated part boxes against one horizontal floor. No self collision or restitution is modeled.

- Read mode and settlement separately. The client exclusively owns its posed samples via setPosedPose; it must freeze its rendered root during ragdoll and recovery. A new ragdoll preserves the exact current pose, uses consecutive sample velocities when supplied, or a supplied root linear/angular velocity otherwise. Recovery can be interrupted into ragdoll with its current velocity and pose.
- advance(seconds) consumes a rational 60 Hz clock from integer microseconds. It accepts up to one second of input per call, runs at most four substeps, drops excess whole debt within the accepted interval, and retains the fractional remainder. Calls can return clock steps while posed or held. Pause drops debt and invalidates old posed velocity samples.
- A ragdoll is settled only after 24 consecutive supported quiet ticks with anchor error ≤0.018 body units and angle-limit error ≤0.045 rad. The default timeout is 720 active ticks. Timed-out poses are held, separately labeled, and require recover(true). This opt-in recovery can start from an airborne timeout pose.
- Recovery preserves the capture and blends parent-local offsets, shortest relative angles and residual anchor gaps. It lifts the pose as a unit if needed to keep the floor clear. At 39 ticks it hands back grounded stand and zero velocity. Endpoint comparisons allow Float32 round-off.
- readPose(out) and readVelocity(out) reuse optional caller-owned Float32Array buffers. Angle stays radians, linear velocity uses body heights per second. Out-of-range transient coordinates reset to a grounded canonical pose and increment numericalResets. Invalid samples are rejected before mutation. Dataset-specific tolerances are not guarantees for arbitrary poses.

## Regression and measurement

For a full rig launched from pelvis y=1.28, floor y=0.15, angle 0.4 rad and initial root x velocity 1 and angular velocity 2, sampling each tick on Node gave settlement at tick 126. Peak anchor error was 0.01579 body units and peak angle-limit error was 0.18732 rad. Final errors were 0.00393 body units and 0.03826 rad; worst floor gap was −9.7e−9 body units at Float32 output precision. This fixture uses tolerance-based iterative constraints. Peak in-motion angle error can exceed the settled tolerance.

Run the standalone benchmark with Node after npm ci.

```sh
node tests/core/limb-physics-benchmark.cjs
```

Measured in standalone QuickJS via quickjs-emscripten 0.31.0 on cloud Linux x64, AMD EPYC 9V74. Thirty measured batches after five warmups, with 15 four-step updates per batch. The fixture starts airborne and runs through initial floor contacts. Setup is outside timing; one VM invocation and result conversion per batch are included. Median batch 23.309 ms, p95 batch 24.122 ms. Median batch average 0.3885 ms per substep. The p95 batch corresponds to an average of 0.4020 ms/substep or 1.6081 ms/four-step update. These are batch-derived averages, not individual frame percentiles.

Provisional Android targets remain ≤0.5 ms p95 per substep, ≤2 ms p95 per four-step update, and no sustained heap growth in a 10-minute soak. Android, host rendering time, individual-step percentiles, and the memory soak are unmeasured. Claude can review snapshot publication and mode handoff separately. Continuous or discrete native presentation is outside LIMB-002.
