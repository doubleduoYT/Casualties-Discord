import assert from "node:assert/strict";
import { test } from "node:test";
import { MockMountedSubtreeHost } from "./mock-host.mjs";

function setup() {
  const host = new MockMountedSubtreeHost();
  const owner = host.connect();
  host.replaceRoot(1);
  const handle = host.mount(owner, ["hand", "foot"]);
  return { host, owner, handle };
}
const batch = (handle, sequence, transforms = [{ key: "hand", translateX: sequence }]) =>
  ({ generation: handle.generation, sequence, transforms });
const hand = (host, owner, handle) => host.snapshot(owner, handle)?.get("hand");

test("queue acknowledgment precedes dispatch and does not mutate the visible snapshot", async () => {
  const { host, owner, handle } = setup();
  const input = batch(handle, 1, [{ key: "hand", translateX: 20 }, { key: "foot", rotation: 5 }]);
  const reply = host.enqueue(owner, handle, input);
  assert.equal(reply.status, "queued");
  let completed = false;
  reply.application.then(() => { completed = true; });
  await Promise.resolve();
  assert.equal(completed, false);
  assert.deepEqual(hand(host, owner, handle), {});
  input.transforms[0].translateX = 99;
  assert.equal(host.dispatch(owner, handle), true);
  assert.equal(await reply.application, "applied");
  assert.deepEqual([...host.snapshot(owner, handle)], [
    ["hand", { translateX: 20 }], ["foot", { rotation: 5 }],
  ]);
});

test("ownership and handle identity are scoped to one plugin connection", async () => {
  const { host, owner, handle } = setup();
  const other = host.connect(), foreign = host.mount(other, ["hand"]);
  assert.equal(host.enqueue(other, handle, batch(handle, 1)).status, "closed");
  assert.equal(host.enqueue(owner, { ...handle }, batch(handle, 1)).status, "closed");
  const queued = host.enqueue(owner, handle, batch(handle, 1));
  assert.equal(host.dispatch(other, handle), false);
  host.remove(other, handle);
  host.dispatch(owner, handle);
  assert.equal(await queued.application, "applied");
  assert.deepEqual(hand(host, other, foreign), {});
});

test("root removal drops pending work and numeric ID reuse creates a fresh generation", async () => {
  const { host, owner, handle } = setup();
  const queued = host.enqueue(owner, handle, batch(handle, 1));
  host.replaceRoot(null);
  assert.equal(host.mount(owner, ["hand"]), null);
  host.replaceRoot(1);
  const next = host.mount(owner, ["hand"]);
  assert.notEqual(next.generation, handle.generation);
  assert.equal(await queued.application, "stale");
  assert.equal(host.dispatch(owner, handle), false);
  assert.equal(host.enqueue(owner, next, batch(handle, 2)).status, "stale");
  assert.deepEqual(hand(host, owner, next), {});
});

test("one in-flight batch, increasing sequences, retry of busy and no replay", async () => {
  const { host, owner, handle } = setup();
  const first = host.enqueue(owner, handle, batch(handle, 1));
  assert.equal(host.enqueue(owner, handle, batch(handle, 2)).status, "busy");
  assert.equal(host.enqueue(owner, handle, batch(handle, 1)).status, "invalid");
  host.dispatch(owner, handle);
  assert.equal(await first.application, "applied");
  const next = host.enqueue(owner, handle, batch(handle, 4));
  host.dispatch(owner, handle);
  assert.equal(await next.application, "applied");
  for (const old of [1, 3, 4, NaN, Infinity, 4.5]) {
    assert.equal(host.enqueue(owner, handle, batch(handle, old)).status, "invalid");
  }
  assert.deepEqual(hand(host, owner, handle), { translateX: 4 });
});

test("invalid batches are atomic and do not consume sequences", async () => {
  const { host, owner, handle } = setup();
  assert.equal(host.mount(owner, ["hand", "hand"]), null);
  assert.equal(host.mount(owner, Array(1)), null);
  assert.equal(host.mount(owner, ["a", undefined]), null);
  const wide = host.mount(owner, Array.from({ length: 33 }, (_, i) => `part${i}`));
  const tooMany = Array.from({ length: 33 }, (_, i) => ({ key: `part${i}`, translateX: i }));
  assert.equal(host.enqueue(owner, wide, batch(wide, 1, tooMany)).status, "invalid");
  assert.ok(Array.from(host.snapshot(owner, wide).values()).every(props => Object.keys(props).length === 0));
  for (const invalid of [
    { key: "missing", translateX: 10 }, { key: "foot", translateX: Infinity },
    { key: "foot", rotation: 361 }, { key: "foot", color: 10 }, { key: "foot" },
    { key: "foot", translateX: 1, [Symbol()]: 2 }, { key: "hand", translateY: 4 }, null,
  ]) {
    const transforms = [{ key: "hand", translateX: 90 }, invalid];
    assert.equal(host.enqueue(owner, handle, batch(handle, 1, transforms)).status, "invalid");
    assert.equal(host.dispatch(owner, handle), false);
    assert.deepEqual(hand(host, owner, handle), {});
  }
  const valid = host.enqueue(owner, handle, batch(handle, 1));
  host.dispatch(owner, handle);
  assert.equal(await valid.application, "applied");
});

test("idempotent removal and unload cancel queued work, with isolation of other mounts", async () => {
  const { host, owner, handle } = setup();
  const sibling = host.mount(owner, ["foot"]), other = host.connect();
  const otherMount = host.mount(other, ["hand"]);
  const removed = host.enqueue(owner, handle, batch(handle, 1));
  const unloaded = host.enqueue(owner, sibling, batch(sibling, 1, [{ key: "foot", rotation: 2 }]));
  const unaffected = host.enqueue(other, otherMount, batch(otherMount, 1));
  host.remove(owner, handle);
  host.remove(owner, handle);
  host.unload(owner);
  host.unload(owner);
  assert.equal(await removed.application, "closed");
  assert.equal(await unloaded.application, "closed");
  assert.equal(host.snapshot(owner, sibling), null);
  assert.equal(host.mount(owner, ["hand"]), null);
  host.dispatch(other, otherMount);
  assert.equal(await unaffected.application, "applied");
});
