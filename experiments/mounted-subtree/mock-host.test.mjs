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
  assert.equal(host.dispatch(owner, handle, 1), true);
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
  assert.equal(host.dispatch(other, handle, 1), false);
  host.remove(other, handle);
  host.dispatch(owner, handle, 1);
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
  assert.equal(host.dispatch(owner, handle, 1), false);
  assert.equal(host.enqueue(owner, next, batch(handle, 2)).status, "stale");
  assert.deepEqual(hand(host, owner, next), {});
});

test("one in-flight batch, increasing sequences, retry of busy and no replay", async () => {
  const { host, owner, handle } = setup();
  const first = host.enqueue(owner, handle, batch(handle, 1));
  assert.equal(host.enqueue(owner, handle, batch(handle, 2)).status, "busy");
  assert.equal(host.enqueue(owner, handle, batch(handle, 1)).status, "invalid");
  host.dispatch(owner, handle, 1);
  assert.equal(await first.application, "applied");
  const next = host.enqueue(owner, handle, batch(handle, 4));
  host.dispatch(owner, handle, 4);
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
    assert.equal(host.dispatch(owner, handle, 1), false);
    assert.deepEqual(hand(host, owner, handle), {});
  }
  const valid = host.enqueue(owner, handle, batch(handle, 1));
  host.dispatch(owner, handle, 1);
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
  host.dispatch(other, otherMount, 1);
  assert.equal(await unaffected.application, "applied");
});

test("pending creation is invisible and cannot resurrect after remove, root loss or unload", async () => {
  const { host, owner } = setup();
  for (const reason of ["remove", "root", "unload"]) {
    const connection = reason === "unload" ? host.connect() : owner;
    const request = host.queueMount(connection, ["hand"]);
    assert.equal(request.status, "queued");
    assert.equal(host.snapshot(connection, request.handle), null);
    assert.equal(host.enqueue(connection, request.handle, batch(request.handle, 1)).status, "busy");
    if (reason === "remove") host.remove(connection, request.handle);
    if (reason === "root") host.replaceRoot(1);
    if (reason === "unload") host.unload(connection);
    assert.equal(await request.application, reason === "root" ? "stale" : "closed");
    assert.equal(host.dispatchMount(connection, request.handle), false);
    assert.equal(host.snapshot(connection, request.handle), null);
  }
  const fresh = host.queueMount(owner, ["hand"]);
  assert.equal(host.dispatchMount(owner, fresh.handle), true);
  assert.equal(await fresh.application, "applied");
  assert.deepEqual(hand(host, owner, fresh.handle), {});
});

test("acknowledgments time out at the deadline and release bounded queue capacity", async () => {
  const host = new MockMountedSubtreeHost();
  const owner = host.connect();
  host.replaceRoot(1);
  const requests = Array.from({ length: 8 }, () => host.queueMount(owner, ["hand"]));
  assert.ok(requests.every(request => request.status === "queued"));
  assert.equal(host.queueMount(owner, ["hand"]).status, "busy");
  let completed = false;
  requests[0].application.then(() => { completed = true; });
  host.advanceClock(7);
  await Promise.resolve();
  assert.equal(completed, false);
  host.advanceClock(1);
  assert.deepEqual(await Promise.all(requests.map(request => request.application)), Array(8).fill("timed-out"));
  assert.ok(requests.every(request => !host.dispatchMount(owner, request.handle)));

  const handle = host.mount(owner, ["hand"]);
  const queued = host.enqueue(owner, handle, batch(handle, 1));
  host.advanceClock(8);
  assert.equal(await queued.application, "timed-out");
  assert.equal(host.dispatch(owner, handle, 1), false);
  assert.deepEqual(hand(host, owner, handle), {});
  assert.equal(host.enqueue(owner, handle, batch(handle, 1)).status, "invalid");
  const next = host.enqueue(owner, handle, batch(handle, 2));
  assert.equal(host.dispatch(owner, handle, 2), true);
  assert.equal(await next.application, "applied");
});

test("repeated reload, root recreation and remove restore capacity and settle every receipt", async () => {
  const host = new MockMountedSubtreeHost();
  for (let iteration = 0; iteration < 32; iteration++) {
    host.replaceRoot(11);
    const owner = host.connect();
    const mounts = Array.from({ length: 8 }, () => host.queueMount(owner, ["hand"]));
    assert.ok(mounts.every(request => request.status === "queued"));
    const [first, second] = mounts;
    assert.equal(host.dispatchMount(owner, first.handle), true);
    const update = host.enqueue(owner, first.handle, batch(first.handle, 1));
    assert.equal(update.status, "queued");
    host.remove(owner, second.handle);
    host.remove(owner, second.handle);
    const expected = iteration % 2 ? "closed" : "stale";
    if (expected === "stale") host.replaceRoot(null);
    host.unload(owner);
    host.unload(owner);
    assert.equal(await first.application, "applied");
    assert.equal(await second.application, "closed");
    assert.equal(await update.application, expected);
    assert.deepEqual(await Promise.all(mounts.slice(2).map(request => request.application)), Array(6).fill(expected));
    assert.equal(host.dispatch(owner, first.handle, 1), false);
    assert.equal(host.snapshot(owner, first.handle), null);
  }
});

test("late dispatch for an expired sequence cannot apply or acknowledge its replacement", async () => {
  const { host, owner, handle } = setup();
  const expired = host.enqueue(owner, handle, batch(handle, 1));
  host.advanceClock(8);
  assert.equal(await expired.application, "timed-out");

  const newer = host.enqueue(owner, handle, batch(handle, 2));
  let outcome;
  newer.application.then(value => { outcome = value; });
  assert.equal(host.dispatch(owner, handle, 1), false);
  assert.deepEqual(hand(host, owner, handle), {});
  await Promise.resolve();
  assert.equal(outcome, undefined);
  assert.equal(host.dispatch(owner, handle, 2), true);
  assert.equal(await newer.application, "applied");
  assert.deepEqual(hand(host, owner, handle), { translateX: 2 });
  assert.equal(host.dispatch(owner, handle, 2), false);
});


// Transport-phase tests model lost acknowledgments, not actual JNI behavior.
test("submission and native application do not acknowledge until the matching receipt", async () => {
  const { host, owner, handle } = setup();
  const request = host.enqueue(owner, handle, batch(handle, 1));
  let result;
  request.application.then(value => { result = value; });
  assert.equal(host.acknowledge(owner, handle, 1), false);
  assert.equal(host.submit(owner, handle, 1), true);
  assert.deepEqual(hand(host, owner, handle), {});
  assert.equal(host.applySubmitted(owner, handle, 2), false);
  assert.equal(host.applySubmitted(owner, handle, 1), true);
  assert.deepEqual(hand(host, owner, handle), { translateX: 1 });
  await Promise.resolve();
  assert.equal(result, undefined);
  assert.equal(host.enqueue(owner, handle, batch(handle, 2)).status, "busy");
  assert.equal(host.acknowledge(owner, handle, 2), false);
  assert.equal(host.acknowledge(owner, handle, 1), true);
  assert.equal(await request.application, "applied");
  assert.equal(host.acknowledge(owner, handle, 1), false);
});

test("lost completion after submission or application quarantines until authoritative cleanup", async () => {
  for (const applied of [false, true]) {
    const { host, owner, handle } = setup();
    const request = host.enqueue(owner, handle, batch(handle, 1));
    assert.equal(host.submit(owner, handle, 1), true);
    if (applied) assert.equal(host.applySubmitted(owner, handle, 1), true);
    host.advanceClock(8);
    assert.equal(await request.application, "unknown");
    assert.equal(host.snapshot(owner, handle), null);
    assert.equal(host.enqueue(owner, handle, batch(handle, 2)).status, "quarantined");
    assert.equal(host.applySubmitted(owner, handle, 1), false);
    assert.equal(host.acknowledge(owner, handle, 1), false);
    const others = Array.from({ length: 7 }, () => host.mount(owner, ["hand"]));
    assert.ok(others.every(Boolean));
    assert.equal(host.mount(owner, ["hand"]), null);
    host.remove(owner, handle);
    const fresh = host.mount(owner, ["hand"]);
    assert.ok(fresh);
    assert.notEqual(fresh.generation, handle.generation);
    const next = host.enqueue(owner, fresh, batch(fresh, 1));
    assert.equal(host.acknowledge(owner, handle, 1), false);
    assert.equal(host.dispatch(owner, fresh, 1), true);
    assert.equal(await next.application, "applied");
    assert.deepEqual(hand(host, owner, fresh), { translateX: 1 });
  }
});

test("root reuse, remove and unload revoke submitted work before delayed native application", async () => {
  for (const reason of ["root", "remove", "unload"]) {
    const { host, owner, handle } = setup();
    const request = host.enqueue(owner, handle, batch(handle, 1));
    assert.equal(host.submit(owner, handle, 1), true);
    if (reason === "root") host.replaceRoot(1);
    if (reason === "remove") host.remove(owner, handle);
    if (reason === "unload") host.unload(owner);
    assert.equal(await request.application, reason === "root" ? "stale" : "closed");
    const nextOwner = reason === "unload" ? host.connect() : owner;
    const next = host.mount(nextOwner, ["hand"]);
    assert.ok(next);
    assert.equal(host.applySubmitted(owner, handle, 1), false);
    assert.equal(host.acknowledge(owner, handle, 1), false);
    assert.deepEqual(hand(host, nextOwner, next), {});
  }
});

test("ambiguous submitted failure isolates the affected mount and rejects late work", async () => {
  const { host, owner, handle } = setup();
  const other = host.connect(), sibling = host.mount(other, ["hand"]);
  const request = host.enqueue(owner, handle, batch(handle, 1));
  assert.equal(host.failSubmitted(owner, handle, 1), false);
  assert.equal(host.submit(owner, handle, 1), true);
  assert.equal(host.failSubmitted(other, handle, 1), false);
  assert.equal(host.failSubmitted(owner, handle, 2), false);
  assert.equal(host.failSubmitted(owner, handle, 1), true);
  assert.equal(await request.application, "unknown");
  assert.equal(host.failSubmitted(owner, handle, 1), false);
  assert.equal(host.applySubmitted(owner, handle, 1), false);
  assert.equal(host.acknowledge(owner, handle, 1), false);
  const healthy = host.enqueue(other, sibling, batch(sibling, 1));
  assert.equal(host.dispatch(other, sibling, 1), true);
  assert.equal(await healthy.application, "applied");
  assert.deepEqual(hand(host, other, sibling), { translateX: 1 });
});


test("missing or malformed dispatch identity is rejected without throwing", async () => {
  const { host, owner, handle } = setup();
  for (const sequence of [undefined, null, NaN, Infinity, "1", 0]) {
    for (const action of ["dispatch", "submit", "applySubmitted", "acknowledge", "failSubmitted"]) {
      assert.equal(host[action](owner, handle, sequence), false);
    }
  }
  const request = host.enqueue(owner, handle, batch(handle, 1));
  assert.equal(host.dispatch(owner, handle, undefined), false);
  assert.equal(host.dispatch(owner, handle, 1), true);
  assert.equal(await request.application, "applied");
});


test("quarantine is owner-visible until cleanup and repeated cleanup restores capacity", async () => {
  const { host, owner, handle: initial } = setup();
  const foreign = host.connect();
  host.remove(owner, initial);
  for (let i = 0; i < 32; i++) {
    const handle = host.mount(owner, ["hand"]);
    assert.ok(handle);
    const request = host.enqueue(owner, handle, batch(handle, 1));
    assert.equal(host.submit(owner, handle, 1), true);
    if (i % 2) assert.equal(host.applySubmitted(owner, handle, 1), true);
    host.advanceClock(8);
    assert.equal(await request.application, "unknown");
    assert.equal(host.enqueue(owner, handle, batch(handle, 2)).status, "quarantined");
    assert.equal(host.enqueue(foreign, handle, batch(handle, 2)).status, "closed");
    assert.equal(host.snapshot(owner, handle), null);
    host.remove(owner, handle);
    host.remove(owner, handle);
    assert.equal(host.enqueue(owner, handle, batch(handle, 2)).status, "closed");
  }
  const all = Array.from({ length: 8 }, () => host.mount(owner, ["hand"]));
  assert.ok(all.every(Boolean));
  assert.equal(host.mount(owner, ["hand"]), null);
});
