import { articulatedFrame } from "../../src/client/render/limbArt";
import { presentPose, screenPointOf, type DrawItem } from "../../src/client/render/limbPresentation";
import { KinematicModel, type PoseName } from "../../src/core/experimental/limbs";
import { CosmeticPhysics, type RootVelocity } from "../../src/core/experimental/limbs/physics";

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing ${id}`);
  return node as T;
}

const canvas = element<HTMLCanvasElement>("stage");
const context = canvas.getContext("2d");
if (!context) throw new Error("Canvas 2D is unavailable");
const ctx = context;
const model = new KinematicModel();
let physics = new CosmeticPhysics(model);
let priorResets = 0;
let priorDropped = 0;
const buffer = physics.readPose();
const presented: DrawItem[] = [];
const indices = new Map(model.rig.parts.map((part, i) => [part.id, i]));
const poses = [...document.querySelectorAll<HTMLButtonElement>("[data-pose]")];
const recover = element<HTMLButtonElement>("recover");
const launch = element<HTMLButtonElement>("launch");
const controls = ["horizontal", "vertical", "spin", "speed"] as const;
const sliders = Object.fromEntries(controls.map(id => [id, element<HTMLInputElement>(id)])) as Record<typeof controls[number], HTMLInputElement>;
const anchors = element<HTMLInputElement>("anchors");
const colliders = element<HTMLInputElement>("colliders");
const stats = Object.fromEntries(["mode", "settlement", "timing", "anchor", "angle", "resets", "dropped", "handoff"].map(id => [id, element(id)]));
const camera = { x: 0, y: 0 };
let name: PoseName | null = "stand";
let lastFrame = performance.now();
let lastStats = Number.NEGATIVE_INFINITY;
let solverMs = 0;
let view = { x: 0, floor: 0, scale: 1 };
let drag: {
  id: number;
  pose: Float32Array;
  x: number;
  y: number;
  scale: number;
  points: { x: number; y: number; time: number }[];
} | null = null;

function clamp(value: number, limit: number) {
  return Math.min(limit, Math.max(-limit, value));
}

function replaceEngine(resetCounters = false) {
  priorResets = resetCounters ? 0 : priorResets + physics.numericalResets;
  priorDropped = resetCounters ? 0 : priorDropped + physics.droppedSteps;
  physics = new CosmeticPhysics(model);
}

function choosePose(pose: PoseName, resetCounters = false) {
  drag = null;
  name = pose;
  camera.x = camera.y = 0;
  if (resetCounters || physics.mode !== "posed") replaceEngine(resetCounters);
  physics.setPosedPose(model.pose(pose, buffer));
}

function throwPose(velocity: RootVelocity) {
  name = null;
  physics.enterRagdoll(velocity);
}
for (const button of poses) button.onclick = () => choosePose(button.dataset.pose as PoseName);
element("reset").onclick = () => choosePose("stand", true);
launch.onclick = () => {
  if (!drag) throwPose({
    x: sliders.horizontal.valueAsNumber, y: sliders.vertical.valueAsNumber, angle: sliders.spin.valueAsNumber,
  });
};
recover.onclick = () => { physics.recover(physics.settlement === "timed-out"); };
for (const id of controls) {
  const units = id === "speed" ? "×" : id === "spin" ? " rad/s" : " h/s";
  const update = () => { element(`${id}-value`).textContent = `${sliders[id].valueAsNumber}${units}`; };
  sliders[id].addEventListener("input", update);
  update();
}

function hit(x: number, y: number) {
  return presented.some(item => {
    const r = item.rotationDeg * Math.PI / 180;
    const dx = x - item.cx, dy = y - item.cy;
    return Math.abs(dx * Math.cos(r) + dy * Math.sin(r)) <= item.w / 2 + 8
      && Math.abs(-dx * Math.sin(r) + dy * Math.cos(r)) <= item.h / 2 + 8;
  });
}
canvas.addEventListener("pointerdown", event => {
  if (drag || event.button !== 0) return;
  const rect = canvas.getBoundingClientRect();
  if (!hit(event.clientX - rect.left, event.clientY - rect.top)) return;
  if (physics.mode !== "posed") {
    physics.readPose(buffer);
    replaceEngine();
    physics.setPosedPose(buffer);
  }
  drag = {
    id: event.pointerId, pose: physics.readPose(),
    x: event.clientX, y: event.clientY, scale: view.scale,
    points: [{ x: event.clientX, y: event.clientY, time: event.timeStamp }],
  };
  name = null;
  canvas.setPointerCapture(event.pointerId);
});

function move(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return;
  const dx = clamp((event.clientX - drag.x) / drag.scale, 20);
  const dy = clamp((drag.y - event.clientY) / drag.scale, 20);
  buffer.set(drag.pose);
  for (let i = 0; i < buffer.length; i += 3) {
    buffer[i] += dx;
    buffer[i + 1] += dy;
  }
  physics.setPosedPose(buffer);
  drag.points.push({ x: event.clientX, y: event.clientY, time: event.timeStamp });
  while (drag.points.length > 1 && event.timeStamp - drag.points[0].time > 100) drag.points.shift();
  if (drag.points.length > 16) drag.points.shift();
}

function release(event: PointerEvent, cancelled: boolean) {
  if (!drag || drag.id !== event.pointerId) return;
  if (!cancelled) move(event);
  const sample = drag.points[0];
  const seconds = (event.timeStamp - sample.time) / 1000;
  const rate = !cancelled && seconds > 0 ? 1 / (drag.scale * seconds) : 0;
  const x = clamp((event.clientX - sample.x) * rate, 10);
  const y = clamp((sample.y - event.clientY) * rate, 10);
  drag = null;
  throwPose({ x, y, angle: 0 });
}
canvas.addEventListener("pointermove", move);
canvas.addEventListener("pointerup", event => release(event, false));
canvas.addEventListener("pointercancel", event => release(event, true));
canvas.addEventListener("lostpointercapture", event => release(event, true));

function render() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const scale = Math.min(w * 0.32, h * 0.42, 165);
  physics.readPose(buffer);
  if (!drag) {
    const centered = w / 2 + (buffer[0] - camera.x) * scale;
    if (centered < w * 0.22 || centered > w * 0.78) camera.x = buffer[0] - (Math.min(w * .78, Math.max(w * .22, centered)) - w / 2) / scale;
    camera.y = Math.max(0, buffer[1] - (h * 0.68) / scale);
  }
  view = { x: w / 2 - camera.x * scale, floor: h * 0.84 + camera.y * scale, scale };
  ctx.fillStyle = "#172128";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#23333c";
  ctx.beginPath();
  const grid = scale / 2;
  for (let x = view.x % grid; x < w; x += grid) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = view.floor % grid; y < h; y += grid) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.stroke();
  ctx.fillStyle = "#243530";
  ctx.fillRect(0, view.floor, w, h);
  ctx.fillStyle = "#7da892";
  ctx.fillRect(0, view.floor, w, 1);
  presentPose(model.rig, buffer, { facing: "right", pxPerUnit: scale, originX: view.x, originY: view.floor }, presented);
  const art = articulatedFrame(presented, { facing: "right", pxPerUnit: scale });
  for (const r of art.rects) {
    ctx.save();
    ctx.translate(r.cx, r.cy);
    ctx.rotate(r.rotationDeg * Math.PI / 180);
    ctx.fillStyle = `#${(r.color & 0xffffff).toString(16).padStart(6, "0")}`;
    ctx.fillRect(-r.w / 2, -r.h / 2, r.w, r.h);
    ctx.restore();
  }
  if (colliders.checked) {
    ctx.strokeStyle = "#b1eeff";
    for (const item of presented) {
      ctx.save();
      ctx.translate(item.cx, item.cy);
      ctx.rotate(item.rotationDeg * Math.PI / 180);
      ctx.strokeRect(-item.w / 2, -item.h / 2, item.w, item.h);
      ctx.restore();
    }
  }
  if (anchors.checked) {
    ctx.strokeStyle = "#fff3a6";
    ctx.fillStyle = "#fff3a6";
    for (let i = 0; i < model.rig.parts.length; i++) {
      const joint = model.rig.parts[i].joint;
      if (!joint) continue;
      const [px, py] = screenPointOf(presented[indices.get(joint.parent)!], ...joint.parentAnchor, scale);
      const [cx, cy] = screenPointOf(presented[i], ...joint.childAnchor, scale);
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(cx, cy); ctx.stroke();
      ctx.fillRect(px - 2, py - 2, 4, 4);
      ctx.strokeRect(cx - 3, cy - 3, 6, 6);
    }
  }
}
function tick(now: number) {
  const elapsed = Math.min(0.1, (now - lastFrame) / 1000) * sliders.speed.valueAsNumber;
  lastFrame = now;
  if (physics.mode !== "posed" && !drag) {
    const start = performance.now();
    if (physics.advance(elapsed) > 0) solverMs = solverMs * 0.85 + (performance.now() - start) * 0.15;
  } else solverMs = 0;
  render();
  const canRecover = physics.settlement === "settled" || physics.settlement === "timed-out";
  recover.disabled = !canRecover;
  recover.textContent = physics.settlement === "timed-out" ? "Recover from timeout" : "Recover";
  launch.disabled = physics.mode !== "posed" || drag !== null;
  for (const button of poses) {
    button.setAttribute("aria-pressed", String(button.dataset.pose === name));
    button.disabled = physics.mode !== "posed" || drag !== null;
  }
  if (now - lastStats >= 100) {
    lastStats = now;
    stats.mode.textContent = drag ? "dragging" : physics.mode;
    stats.settlement.textContent = physics.settlement;
    stats.timing.textContent = `${solverMs.toFixed(2)} ms`;
    stats.anchor.textContent = `${physics.jointError.toFixed(4)} h`;
    stats.angle.textContent = `${physics.angleError.toFixed(4)} rad`;
    stats.resets.textContent = String(priorResets + physics.numericalResets);
    stats.dropped.textContent = String(priorDropped + physics.droppedSteps);
    stats.handoff.textContent = physics.lastHandoff ?? "—";
  }
  requestAnimationFrame(tick);
  if (canvas.clientWidth && canvas.clientHeight) element("startup").hidden = true;
}
tick(lastFrame);
