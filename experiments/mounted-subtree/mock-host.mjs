const transformLimits = new Map([["translateX", 100_000], ["translateY", 100_000], ["rotation", 360]]);
const keyPattern = /^[A-Za-z0-9_.-]{1,48}$/;
const maxBatch = 32;
// Provisional mock limits. Clock units are host ticks, independent of solver ticks.
const maxMountsPerOwner = 8;
const acknowledgmentTicks = 8;

function acknowledgment(deadline) {
  let finish;
  const application = new Promise(resolve => { finish = resolve; });
  return { application, finish, deadline };
}

/** In-memory contract model. One call to dispatch represents the native host accepting one batch. */
export class MockMountedSubtreeHost {
  #root;
  #generation = 0;
  #tick = 0;
  #owners = new Set();
  #mounts = new Map();

  connect() {
    const owner = Object.freeze({});
    this.#owners.add(owner);
    return owner;
  }

  replaceRoot(numericId) {
    for (const record of this.#mounts.values()) this.#close(record, "stale");
    this.#mounts.clear();
    this.#root = numericId === null ? undefined : Object.freeze({ numericId });
  }

  mount(owner, keys) {
    const request = this.queueMount(owner, keys);
    if (request.status !== "queued") return null;
    this.dispatchMount(owner, request.handle);
    return request.handle;
  }

  queueMount(owner, keys) {
    if (!this.#owners.has(owner) || !this.#root) return { status: "closed" };
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 128) return { status: "invalid" };
    const unique = new Set(keys);
    if (unique.size !== keys.length) return { status: "invalid" };
    for (const key of unique) {
      if (typeof key !== "string" || !keyPattern.test(key)) return { status: "invalid" };
    }
    let mountsForOwner = 0;
    for (const record of this.#mounts.values()) {
      if (record.owner === owner) mountsForOwner++;
    }
    if (mountsForOwner >= maxMountsPerOwner) return { status: "busy" };
    const handle = Object.freeze({ generation: ++this.#generation });
    const creation = acknowledgment(this.#tick + acknowledgmentTicks);
    this.#mounts.set(handle, {
      owner, root: this.#root, sequence: 0, pending: null, creation, quarantined: false,
      transforms: new Map(Array.from(unique, key => [key, {}])),
    });
    return { status: "queued", handle, application: creation.application };
  }

  dispatchMount(owner, handle) {
    const record = this.#owned(owner, handle);
    if (!record?.creation) return false;
    const { finish } = record.creation;
    record.creation = null;
    finish("applied");
    return true;
  }

  // Drive this clock from a test. An expired write can never mutate a snapshot.
  advanceClock(ticks) {
    if (!Number.isSafeInteger(ticks) || ticks < 0
      || !Number.isSafeInteger(this.#tick + ticks + acknowledgmentTicks)) throw new RangeError("Invalid host ticks");
    this.#tick += ticks;
    for (const [handle, record] of this.#mounts) {
      if (record.creation && record.creation.deadline <= this.#tick) {
        this.#close(record, "timed-out");
        this.#mounts.delete(handle);
      } else if (record.pending && record.pending.deadline <= this.#tick) {
        if (record.pending.phase === "queued") {
          record.pending.finish("timed-out");
          record.pending = null;
        } else {
          this.#quarantine(record);
        }
      }
    }
  }

  enqueue(owner, handle, batch) {
    const record = this.#owned(owner, handle);
    if (!record) return { status: "closed" };
    if (record.quarantined) return { status: "quarantined" };
    if (!batch || batch.generation !== handle.generation || record.root !== this.#root) return { status: "stale" };
    const { sequence, transforms } = batch;
    if (!Number.isSafeInteger(sequence) || sequence <= record.sequence) return { status: "invalid" };
    if (record.creation || record.pending) return { status: "busy" };
    const patches = this.#validate(record, transforms);
    if (!patches) return { status: "invalid" };

    const pending = acknowledgment(this.#tick + acknowledgmentTicks);
    record.sequence = sequence;
    record.pending = { sequence, patches, phase: "queued", ...pending };
    return { status: "queued", application: pending.application };
  }

  // Separate transport submission, modeled native application and acknowledgment.
  // The convenience dispatch is the synchronous success path used by older tests.
  dispatch(owner, handle, sequence) {
    return this.submit(owner, handle, sequence)
      && this.applySubmitted(owner, handle, sequence)
      && this.acknowledge(owner, handle, sequence);
  }

  submit(owner, handle, sequence) {
    const record = this.#matching(owner, handle, sequence, "queued");
    if (!record) return false;
    record.pending.phase = "submitted";
    return true;
  }

  applySubmitted(owner, handle, sequence) {
    const record = this.#matching(owner, handle, sequence, "submitted");
    if (!record) return false;
    // One synchronous modeled host transaction; no compositor claim.
    for (const [key, delta] of record.pending.patches) {
      record.transforms.set(key, { ...record.transforms.get(key), ...delta });
    }
    record.pending.phase = "applied-awaiting-ack";
    return true;
  }

  acknowledge(owner, handle, sequence) {
    const record = this.#matching(owner, handle, sequence, "applied-awaiting-ack");
    if (!record) return false;
    const { finish } = record.pending;
    record.pending = null;
    finish("applied");
    return true;
  }

  // Transport failure after submission is ambiguous: no retry or rollback.
  failSubmitted(owner, handle, sequence) {
    const record = this.#owned(owner, handle);
    if (!record || record.quarantined || !record.pending || record.pending.sequence !== sequence
      || record.pending.phase === "queued") return false;
    this.#quarantine(record);
    return true;
  }

  #matching(owner, handle, sequence, phase) {
    const record = this.#owned(owner, handle);
    return record && !record.quarantined && record.pending && record.pending.sequence === sequence
      && record.pending.phase === phase ? record : null;
  }

  #quarantine(record) {
    record.quarantined = true;
    record.pending.finish("unknown");
    record.pending = null;
    // Retain the slot and modeled native contents until explicit cleanup.
    // The mock's remove/root loss/unload are authoritative synchronous cleanup.
  }

  snapshot(owner, handle) {
    const record = this.#owned(owner, handle);
    return record && !record.creation && !record.quarantined ? new Map(Array.from(record.transforms, ([key, props]) => [key, { ...props }])) : null;
  }

  remove(owner, handle) {
    const record = this.#owned(owner, handle);
    if (!record) return;
    this.#close(record, "closed");
    this.#mounts.delete(handle);
  }

  unload(owner) {
    this.#owners.delete(owner);
    for (const [handle, record] of this.#mounts) {
      if (record.owner !== owner) continue;
      this.#close(record, "closed");
      this.#mounts.delete(handle);
    }
  }

  #owned(owner, handle) {
    if (!this.#owners.has(owner)) return null;
    const record = this.#mounts.get(handle);
    return record?.owner === owner && record.root === this.#root ? record : null;
  }

  #close(record, status) {
    record.creation?.finish(status);
    record.pending?.finish(status);
    record.creation = null;
    record.pending = null;
    record.transforms.clear();
  }

  #validate(record, transforms) {
    if (!Array.isArray(transforms) || !transforms.length || transforms.length > maxBatch) return null;
    const patches = new Map();
    for (const patch of transforms) {
      if (!patch || typeof patch !== "object") return null;
      const { key, ...delta } = patch;
      if (!record.transforms.has(key) || patches.has(key)) return null;
      const props = Reflect.ownKeys(delta);
      if (!props.length || !props.every(prop => transformLimits.has(prop)
        && typeof delta[prop] === "number" && Number.isFinite(delta[prop])
        && Math.abs(delta[prop]) <= transformLimits.get(prop))) return null;
      patches.set(key, delta);
    }
    return patches;
  }
}
