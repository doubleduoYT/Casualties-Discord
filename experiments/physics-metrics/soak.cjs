const { performance } = require("node:perf_hooks");
const { getQuickJS } = require("quickjs-emscripten");
const { build } = require("esbuild");
const { resolve } = require("node:path");

async function main() {
  const [, , argument, duration, ...extra] = process.argv;
  const timed = argument === "--minutes";
  const batches = timed ? Infinity : Number(argument ?? 12);
  const targetMs = timed ? Number(duration) * 60_000 : Infinity;
  if (extra.length || (timed
    ? !Number.isFinite(targetMs) || targetMs < 600 || targetMs > 3_600_000
    : duration !== undefined || !Number.isSafeInteger(batches) || batches < 1 || batches > 600)) {
    throw new Error("Expected 1–600 batches or --minutes 0.01–60");
  }
  const bundle = await build({
    stdin: {
      resolveDir: resolve(__dirname, "../.."),
      contents: `
        import { KinematicModel } from "./src/core/experimental/limbs";
        import { CosmeticPhysics } from "./src/core/experimental/limbs/physics";
        const rig = new KinematicModel();
        const sim = new CosmeticPhysics(rig);
        const pose = sim.readPose(), velocity = sim.readVelocity();
        const launch = rig.forward({}, {x:0,y:1.28,angle:0.4});
        const seed = {x:1,y:0,angle:2};
        globalThis.exercise = () => {
          let total = 0;
          for (let cycle = 0; cycle < 10; cycle++) {
            sim.setPosedPose(launch);
            sim.enterRagdoll(seed);
            while (sim.settlement === "moving") {
              total += sim.advance(0.05);
              sim.readPose(pose);
              sim.readVelocity(velocity);
            }
            if (sim.settlement !== "settled" || !sim.recover()) throw Error("Expected settlement and recovery");
            while (sim.mode === "recovering") total += sim.advance(0.05);
            if (sim.numericalResets || sim.lastHandoff !== "recovered") throw Error("Unexpected handback");
          }
          return total;
        };
      `,
    },
    bundle: true, write: false, format: "iife", target: "es2023",
  });
  const quickjs = await getQuickJS();
  const vm = quickjs.newContext();
  function dump(handle) {
    try { return vm.dump(handle); } finally { handle.dispose(); }
  }
  const run = code => dump(vm.unwrapResult(vm.evalCode(code)));
  const measure = () => {
    const { memory_used_size, obj_count } = dump(vm.runtime.computeMemoryUsage());
    return { memory_used_size, obj_count };
  };
  try {
    run(bundle.outputFiles[0].text);
    run("exercise()");
    const baseline = measure();
    const samples = [];
    let totalSteps = 0;
    let elapsedMs = 0;
    let completed = 0;
    let nextCheckpointMs = 60_000;
    const wallStart = performance.now();
    while (completed < batches) {
      const start = performance.now();
      totalSteps += run("exercise()");
      elapsedMs += performance.now() - start;
      completed++;
      const wallMs = performance.now() - wallStart;
      const done = completed === batches || wallMs >= targetMs;
      if (done || (timed ? wallMs >= nextCheckpointMs : completed === 1 || completed % 3 === 0)) {
        samples.push({ batch: completed, wallMs: +wallMs.toFixed(1), ...measure() });
        nextCheckpointMs += 60_000;
      }
      if (done) break;
    }
    console.log(JSON.stringify({ baseline, samples, cycles: completed * 10, totalSteps, elapsedMs: +elapsedMs.toFixed(1) }, null, 2));
  } finally {
    vm.dispose();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
