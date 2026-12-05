/** Run from repo root: node tests/core/limb-physics-benchmark.cjs */
const { performance } = require("node:perf_hooks");
const { cpus, platform, arch } = require("node:os");
const { build } = require("esbuild");
const { getQuickJS } = require("quickjs-emscripten");

async function main() {
  const iterations = 30;
  const updates = 15;
  const substeps = 4;
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { KinematicModel } from "./src/core/experimental/limbs";
        import { CosmeticPhysics } from "./src/core/experimental/limbs/physics";
        const rig = new KinematicModel();
        const start = rig.forward({}, { x: 0, y: 1.28, angle: 0.4 });
        const velocity = { x: 1, y: 0, angle: 2 };
        let engine;
        globalThis.reset = () => {
          engine = new CosmeticPhysics(rig);
          engine.setPosedPose(start);
          engine.enterRagdoll(velocity);
        };
        globalThis.exercise = () => {
          let steps = 0;
          for (let i = 0; i < ${updates}; i++) steps += engine.advance(0.066667);
          if (steps !== ${updates * substeps} || engine.settlement !== "moving" || engine.numericalResets) {
            throw new Error("Unexpected benchmark state");
          }
          return engine.jointError;
        };
      `,
    },
    bundle: true, write: false, format: "iife", target: "es2023",
  });
  const engine = await getQuickJS();
  const vm = engine.newContext();
  function run(code) {
    const result = vm.unwrapResult(vm.evalCode(code));
    try { return vm.dump(result); } finally { result.dispose(); }
  }
  try {
    run(bundle.outputFiles[0].text);
    const batches = [];
    for (let i = 0; i < iterations + 5; i++) {
      run("reset()");
      const start = performance.now();
      run("exercise()");
      if (i >= 5) batches.push(performance.now() - start);
    }
    batches.sort((a, b) => a - b);
    const median = batches[Math.ceil(batches.length * 0.5) - 1];
    const p95 = batches[Math.ceil(batches.length * 0.95) - 1];
    console.log(JSON.stringify({
      host: `${platform()} ${arch()} ${cpus()[0]?.model ?? "unknown"}`,
      runtime: "quickjs-emscripten 0.31.0", batches: iterations, updatesPerBatch: updates, substepsPerUpdate: substeps,
      medianBatchMs: +median.toFixed(3), p95BatchMs: +p95.toFixed(3),
      medianMsPerSubstep: +(median / (updates * substeps)).toFixed(4),
      p95BatchAverageMsPerSubstep: +(p95 / (updates * substeps)).toFixed(4),
      p95BatchAverageMsPerFourStepUpdate: +(p95 / updates).toFixed(4),
    }, null, 2));
  } finally {
    vm.dispose();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
