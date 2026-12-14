import { ArticulatedCharacter } from "../../src/core/experimental/limbs/character";
import { KinematicModel } from "../../src/core/experimental/limbs";
import { presentPose } from "../../src/client/render/limbPresentation";

const canvas = document.querySelector("canvas")!;
const result = document.querySelector("output")!;
const model = new KinematicModel();
const actor = new ArticulatedCharacter(model, { boundsX: [-2.5, 2.5] }, { mode: "continuous" });
const pose = new Float32Array(model.rig.parts.length * 3);
const ctx = canvas.getContext("2d")!;
let down: { id: number; x: number; y: number; t: number } | null = null;

canvas.addEventListener("pointerdown", event => {
  if (down || !actor.beginGrab(event.timeStamp / 1000, "head")) return;
  down = { id:event.pointerId, x:event.clientX, y:event.clientY, t:event.timeStamp / 1000 };
});
canvas.addEventListener("pointermove", event => {
  if (down?.id !== event.pointerId) return;
  down.t = Math.max(down.t + 0.001, event.timeStamp / 1000);
  actor.moveGrab((event.clientX - down.x) / 72, (down.y - event.clientY) / 72, down.t);
});
canvas.addEventListener("pointerup", event => {
  if (down?.id !== event.pointerId) return;
  actor.releaseGrab(Math.max(down.t, event.timeStamp / 1000));
  down = null;
});
canvas.addEventListener("pointercancel", event => {
  if (down?.id !== event.pointerId) return;
  actor.cancelGrab();
  down = null;
});

function paint() {
  actor.readPose(pose);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#8fbcc3";
  for (const item of presentPose(model.rig, pose, { facing:"right",pxPerUnit:72,originX:180,originY:168 })) {
    ctx.save();
    ctx.translate(item.cx, item.cy);
    ctx.rotate(item.rotationDeg * Math.PI / 180);
    ctx.fillRect(-item.w / 2, -item.h / 2, item.w, item.h);
    ctx.restore();
  }
}

function verify(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error(label);
}

function pointer(type: string, x: number, y: number, pointerId: number) {
  canvas.dispatchEvent(new PointerEvent(type, { clientX:x, clientY:y, pointerId, pointerType:"touch" }));
}

try {
  actor.advance(0);
  actor.readPose(pose);
  const initial = [...pose];
  pointer("pointerdown",180,95,1);
  pointer("pointermove",260,45,2);
  actor.readPose(pose);
  verify(pose.every((n,i) => n === initial[i]), "foreign pointer moved the character");
  pointer("pointermove",230,55,1);
  pointer("pointercancel",230,55,1);
  actor.readPose(pose);
  verify(pose.every((n,i) => n === initial[i]), "cancel did not restore the grab pose");
  pointer("pointerdown",180,95,3);
  pointer("pointermove",230,55,3);
  pointer("pointerup",230,55,3);
  verify(actor.mode === "ragdoll", "owned release did not start ragdoll");
  let event = null;
  for (let i=0; actor.needsTime && i<725; i++) event = actor.advance(1/60) ?? event;
  verify(event === "settled" || event === "timed-out", "ragdoll failed to terminate");
  verify(actor.recover(event === "timed-out"), "recovery was rejected");
  for (let i = 0; actor.needsTime && i < 50; i++) {
    const next = actor.advance(1/60);
    if (next === "recovered" || next === "numerical-reset") {
      event = next;
      break;
    }
  }
  verify(event === "recovered", "recovery was not published");
  paint();
  result.dataset.status = "passed";
  result.textContent = "Passed: foreign pointer ignored, cancel restores pose, part grab releases to ragdoll, and recovery completes.";
} catch (error) {
  result.dataset.status = "failed";
  result.textContent = String(error);
  throw error;
}
