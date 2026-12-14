const { build } = require("esbuild");
const { getQuickJS } = require("quickjs-emscripten");
const { resolve } = require("node:path");
const { arch, platform, cpus } = require("node:os");

async function main() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: resolve(__dirname, "../.."),
      contents: `
        import { KinematicModel } from "./src/core/experimental/limbs";
        import { SkeletalAnimator } from "./src/core/experimental/limbs/animation";
        import { ArticulatedCharacter } from "./src/core/experimental/limbs/character";
        import { presentPose } from "./src/client/render/limbPresentation";
        import { articulatedTree } from "./src/phoenix/articulatedTree";
        import { articulatedFrame } from "./src/client/render/limbArt";
        const rig = new KinematicModel();
        const animator = new SkeletalAnimator(rig);
        const pose = new Float32Array(rig.rig.parts.length * 3);
        const items = [];
        const camera = { facing:"right", pxPerUnit:72, originX:180, originY:200 };
        const body = { facing:"right", pxPerUnit:72 };
        const idle = new ArticulatedCharacter(rig);
        idle.advance(0);
        animator.setStance("walk");
        function launchBatch(boundsX) {
          const actor = new ArticulatedCharacter(rig, { boundsX });
          actor.advance(0);
          let steps = 0;
          for (let i=0;i<8;i++) {
            if (!actor.beginGrab(i) || !actor.moveGrab(i % 2 ? 1 : -1, 0.8, i + 0.1)
              || !actor.releaseGrab(i + 0.11)) throw Error("grab or release rejected");
            let event;
            for (let tick=0;actor.needsTime;tick++) {
              if (tick >= 800) throw Error("ragdoll exceeded tick budget");
              event = actor.advance(1/60);
              actor.readPose(pose);
              steps++;
            }
            if(event !== "settled" && event !== "timed-out") throw Error("unexpected ragdoll outcome");
            if (!actor.recover(event === "timed-out")) throw Error("recovery refused");
            for (let tick=0;actor.needsTime;tick++) {
              if (tick >= 80) throw Error("recovery exceeded tick budget");
              event=actor.advance(1/60); steps++;
            }
            if(event !== "recovered") throw Error("unexpected recovery outcome");
          }
          return steps;
        }
        globalThis.runSample = name => {
          if (name === "projection" || name === "transforms" || name === "tree") {
            animator.sample(pose);
            presentPose(rig.rig, pose, camera, items);
          }
          const staticFrame = name === "tree" ? articulatedFrame(items, body) : null;
          const start = Date.now();
          let count = 0;
          if (name === "idle") {
            for (;count<100000;count++) if(idle.advance(0.05) !== null) throw Error("idle published");
          } else if (name === "skeleton") {
            for (;count<2000;count++) { animator.advance(1/60); animator.sample(pose); }
          } else if (name === "projection") {
            for (;count<2000;count++) presentPose(rig.rig,pose,camera,items);
          } else if (name === "transforms") {
            for (;count<1000;count++) articulatedFrame(items,body);
          } else if (name === "tree") {
            const options = { idPrefix:"bench-", rotation:"centre-cw-degrees" };
            for (;count<1000;count++) articulatedTree(staticFrame, options);
          } else {
            count = launchBatch(name === "boundedThrows" ? [-2.5,2.5] : undefined);
          }
          return { ms:Date.now()-start,count };
        };
      `,
    },
    bundle: true, write: false, format: "iife", target: "es2023",
  });
  const vm = (await getQuickJS()).newContext();
  function dump(handle) {
    try { return vm.dump(handle); } finally { handle.dispose(); }
  }
  const evalCode = source => dump(vm.unwrapResult(vm.evalCode(source)));
  try {
    evalCode(outputFiles[0].text);
    const cases = {};
    for (const name of ["idle","skeleton","projection","transforms","tree","boundedThrows","unboundedThrows"]) {
      const run = () => evalCode(`runSample(${JSON.stringify(name)})`);
      run();
      const before = dump(vm.runtime.computeMemoryUsage());
      const trials = Array.from({ length: 5 }, () => {
        const result = run();
        return { ...result, microsecondsPerCall: result.ms * 1000 / result.count };
      });
      const after = dump(vm.runtime.computeMemoryUsage());
      cases[name] = { trials, memoryBefore: before.memory_used_size, memoryAfter: after.memory_used_size,
        objectsBefore: before.obj_count, objectsAfter: after.obj_count };
    }
    console.log(JSON.stringify({ platform: platform(), arch: arch(), cpu: cpus()[0]?.model, node: process.version, quickjs: require("../../node_modules/quickjs-emscripten/package.json").version, cases }, null, 2));
  } finally { vm.dispose(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
