const assert = require("node:assert/strict");
const { join } = require("node:path");
const test = require("node:test");
const { Simulation } = require(join(process.env.CORE_BUILD, "core/index.js"));

const feed = { type: "feed", itemId: "oat-bar" };
const drink = { type: "drink", itemId: "water-flask" };
const rest = { type: "rest" };
const wake = { type: "wake" };

test("initial snapshot follows the shared contract and is detached", () => {
  const simulation = new Simulation("test-pet");
  const snapshot = simulation.snapshot();
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.petId, "test-pet");
  assert.equal(snapshot.revision, 0);
  snapshot.stats.health = 0;
  snapshot.inventory[0].quantity = 0;
  assert.equal(simulation.snapshot().stats.health, 100);
  assert.equal(simulation.snapshot().inventory[0].quantity, 5);
});

test("tick clamps long intervals and rejects invalid elapsed values without changing the save", () => {
  const simulation = new Simulation();
  simulation.tick(0.5);
  const before = simulation.save();
  for (const invalid of [-1, -Infinity, Infinity, NaN, 0, "4", null]) {
    simulation.tick(invalid);
    assert.equal(simulation.save(), before);
  }
  const expected = new Simulation();
  expected.tick(0.5);
  expected.tick(300);
  assert.deepEqual(simulation.tick(1e99), expected.snapshot());
  assert.equal(simulation.snapshot().revision, 300);
});

test("fractional tick partitions and save/resume preserve the same progression", () => {
  const batch = new Simulation();
  const split = new Simulation();
  batch.tick(12.75);
  for (let i = 0; i < 127; i++) split.tick(0.1);
  split.tick(0.05);
  assert.equal(split.save(), batch.save());
  const resumed = new Simulation("different-id");
  assert.equal(resumed.load(split.save()).ok, true);
  resumed.tick(0.25);
  batch.tick(0.25);
  assert.equal(resumed.save(), batch.save());
  assert.equal(resumed.snapshot().revision, 13);
});

test("feeding and drinking restore their own stats and spend exactly one item", () => {
  const simulation = new Simulation();
  assert.equal(simulation.dispatch(feed).snapshot.stats.satiety, 100);
  assert.equal(simulation.dispatch(drink).snapshot.stats.hydration, 100);
  assert.deepEqual(simulation.snapshot().inventory.map(item => item.quantity), [4, 4]);
  const before = simulation.save();
  for (const invalid of [feed, drink, wake, { type: "feed", itemId: "water-flask" },
    { type: "drink", itemId: "missing" }, { type: "feed" }, { type: "unknown" }, null]) {
    assert.equal(simulation.dispatch(invalid).ok, false);
    assert.equal(simulation.save(), before);
  }
});

test("consuming the final item removes its stack and subsequent attempts fail", () => {
  const simulation = new Simulation();
  for (let i = 0; i < 5; i++) {
    simulation.tick(1);
    assert.equal(simulation.dispatch(feed).ok, true);
  }
  simulation.tick(1);
  assert.equal(simulation.snapshot().inventory.some(item => item.itemId === feed.itemId), false);
  const before = simulation.save();
  assert.equal(simulation.dispatch(feed).reason, "out-of-stock");
  assert.equal(simulation.save(), before);
});

test("rest recovers energy, wake returns to awake and fully rested pets wake automatically", () => {
  const simulation = new Simulation();
  simulation.tick(10);
  const energy = simulation.snapshot().stats.energy;
  assert.equal(simulation.dispatch(rest).snapshot.condition, "sleeping");
  assert.equal(simulation.dispatch(rest).ok, false);
  assert.equal(simulation.dispatch(feed).ok, false);
  assert.ok(simulation.tick(10).stats.energy > energy);
  assert.equal(simulation.dispatch(wake).snapshot.condition, "awake");
  assert.equal(simulation.dispatch(rest).ok, true);
  assert.equal(simulation.tick(300).condition, "awake");
});

test("deprivation incapacitates and nutrition supports recovery", () => {
  const simulation = new Simulation();
  const save = JSON.parse(simulation.save());
  save.stats.hydration = 0.01;
  save.stats.health = 0.1;
  assert.equal(simulation.load(JSON.stringify(save)).ok, true);
  const down = simulation.tick(1);
  assert.equal(down.stats.health, 0);
  assert.equal(down.stats.hydration, 0);
  assert.equal(down.condition, "incapacitated");
  assert.equal(simulation.dispatch(rest).ok, false);
  assert.equal(simulation.dispatch(drink).ok, true);
  assert.equal(simulation.tick(1).condition, "awake");
});

test("unsupported or corrupt saves are rejected atomically", () => {
  const simulation = new Simulation();
  simulation.tick(1.75);
  const before = simulation.save();
  const save = JSON.parse(before);
  const invalid = [
    "{malformed", "null", "[]", 9,
    JSON.stringify({ ...save, schemaVersion: 2 }),
    JSON.stringify({ ...save, petId: "" }),
    JSON.stringify({ ...save, pendingMicros: 1_000_000 }),
    JSON.stringify({ ...save, revision: Number.MAX_SAFE_INTEGER + 1 }),
    JSON.stringify({ ...save, condition: "dead" }),
    JSON.stringify({ ...save, condition: "awake", stats: { ...save.stats, energy: 0 } }),
    JSON.stringify({ ...save, stats: { ...save.stats, health: -1 } }),
    JSON.stringify({ ...save, stats: { ...save.stats, happiness: NaN } }),
    JSON.stringify({ ...save, inventory: [...save.inventory.slice(0, 1), save.inventory[0]] }),
    JSON.stringify({ ...save, inventory: [{ itemId: "oat-bar", quantity: 1.5 }] }),
    JSON.stringify({ ...save, inventory: [{ itemId: "unknown", quantity: 1 }] }),
  ];
  for (const data of invalid) {
    assert.equal(simulation.load(data).ok, false, String(data));
    assert.equal(simulation.save(), before);
  }
});

test("long runs and revision limits preserve finite valid state", () => {
  const simulation = new Simulation();
  for (let i = 0; i < 100; i++) simulation.tick(300);
  const save = JSON.parse(simulation.save());
  for (const stat of Object.values(save.stats)) assert.ok(stat >= 0 && stat <= 100);
  assert.equal(simulation.load(JSON.stringify({ ...save, revision: Number.MAX_SAFE_INTEGER })).ok, true);
  const before = simulation.save();
  simulation.tick(300);
  assert.equal(simulation.dispatch(feed).ok, false);
  assert.equal(simulation.save(), before);
});

test("repeated save and load preserves sleep state and exact replay", () => {
  const uninterrupted = new Simulation();
  let resumed = new Simulation();
  uninterrupted.dispatch(rest);
  resumed.dispatch(rest);
  for (const seconds of [0.25, 0.75, 1.5, 70, 150.25, 20]) {
    uninterrupted.tick(seconds);
    resumed.tick(seconds);
    const serialized = resumed.save();
    resumed = new Simulation();
    assert.equal(resumed.load(serialized).ok, true);
    assert.equal(resumed.save(), serialized);
    assert.equal(resumed.save(), uninterrupted.save());
  }
  assert.equal(resumed.snapshot().condition, "awake");
  assert.equal(resumed.snapshot().revision, 243);
});

const resupply = { type: "resupply" };

test("resupply recovers an empty-stock incapacitated v1 pet through existing care actions", () => {
  const simulation = new Simulation();
  const depleted = JSON.parse(simulation.save());
  depleted.condition = "incapacitated";
  Object.assign(depleted.stats, { health: 0, satiety: 0, hydration: 0 });
  depleted.inventory = [];
  depleted.pendingMicros = 250000;
  assert.equal(simulation.load(JSON.stringify(depleted)).ok, true);

  const result = simulation.dispatch(resupply);
  assert.equal(result.ok, true);
  const supplied = JSON.parse(simulation.save());
  assert.deepEqual(supplied, {
    ...depleted,
    revision: depleted.revision + 1,
    inventory: [{ itemId: "oat-bar", quantity: 2 }, { itemId: "water-flask", quantity: 2 }],
  });
  const restored = new Simulation();
  assert.equal(restored.load(simulation.save()).ok, true);
  for (const pet of [simulation, restored]) {
    const before = pet.save();
    assert.equal(pet.dispatch(resupply).reason, "supplies-available");
    assert.equal(pet.save(), before);
    assert.equal(pet.dispatch(feed).ok, true);
    assert.equal(pet.dispatch(drink).ok, true);
    assert.equal(pet.tick(0.75).condition, "awake");
  }
  assert.equal(restored.save(), simulation.save());
});

test("resupply while sleeping preserves existing stock, order and sleep", () => {
  for (const quantity of [1, 5]) {
    const simulation = new Simulation();
    const save = JSON.parse(simulation.save());
    save.inventory = [{ itemId: "water-flask", quantity }];
    save.condition = "sleeping";
    assert.equal(simulation.load(JSON.stringify(save)).ok, true);
    const result = simulation.dispatch(resupply);
    assert.equal(result.ok, true);
    assert.equal(result.snapshot.condition, "sleeping");
    assert.deepEqual(result.snapshot.inventory, [
      { itemId: "water-flask", quantity }, { itemId: "oat-bar", quantity: 2 },
    ]);
    assert.equal(simulation.dispatch(feed).reason, "pet-sleeping");
  }
});

test("repeated depletion and resupply cannot accumulate supplies", () => {
  const simulation = new Simulation();
  const save = JSON.parse(simulation.save());
  save.inventory = [{ itemId: "water-flask", quantity: 5 }];
  assert.equal(simulation.load(JSON.stringify(save)).ok, true);

  for (let cycle = 0; cycle < 4; cycle++) {
    const grant = simulation.dispatch(resupply);
    assert.equal(grant.ok, true);
    assert.deepEqual(grant.snapshot.inventory, [
      { itemId: "water-flask", quantity: 5 }, { itemId: "oat-bar", quantity: 2 },
    ]);
    assert.equal(simulation.dispatch(resupply).reason, "supplies-available");
    for (let use = 0; use < 2; use++) {
      simulation.tick(1);
      assert.equal(simulation.dispatch(feed).ok, true);
    }
    assert.equal(simulation.snapshot().inventory.length, 1);
  }
});

test("resupply rejects dead pets and exhausted revision without changing state", () => {
  const simulation = new Simulation();
  const save = JSON.parse(simulation.save());
  save.inventory = [];
  for (const [state, reason] of [
    [{ ...save, stats: { ...save.stats, health: 0 }, condition: "dead" }, "pet-dead"],
    [{ ...save, revision: Number.MAX_SAFE_INTEGER }, "revision-limit"],
  ]) {
    assert.equal(simulation.load(JSON.stringify(state)).ok, true);
    const before = simulation.save();
    assert.equal(simulation.dispatch(resupply).reason, reason);
    assert.equal(simulation.save(), before);
  }
});
