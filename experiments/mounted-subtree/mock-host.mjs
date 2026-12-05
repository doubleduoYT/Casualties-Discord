const transformLimits = new Map([["translateX", 100_000], ["translateY", 100_000], ["rotation", 360]]);
const keyPattern = /^[A-Za-z0-9_.-]{1,48}$/;
const maxBatch = 32;

/** In-memory contract model. One call to dispatch represents the native host accepting one batch. */
export class MockMountedSubtreeHost {
  #root;
  #generation = 0;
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
    if (!this.#owners.has(owner) || !this.#root) return null;
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 128) return null;
    const unique = new Set(keys);
    if (unique.size !== keys.length) return null;
    for (const key of unique) {
      if (typeof key !== "string" || !keyPattern.test(key)) return null;
    }
    const handle = Object.freeze({ generation: ++this.#generation });
    this.#mounts.set(handle, {
      owner, root: this.#root, sequence: 0, pending: null,
      transforms: new Map(Array.from(unique, key => [key, {}])),
    });
    return handle;
  }

  enqueue(owner, handle, batch) {
    const record = this.#owned(owner, handle);
    if (!record) return { status: "closed" };
    if (!batch || batch.generation !== handle.generation || record.root !== this.#root) return { status: "stale" };
    const { sequence, transforms } = batch;
    if (!Number.isSafeInteger(sequence) || sequence <= record.sequence) return { status: "invalid" };
    if (record.pending) return { status: "busy" };
    const patches = this.#validate(record, transforms);
    if (!patches) return { status: "invalid" };

    let finish;
    const application = new Promise(resolve => { finish = resolve; });
    record.sequence = sequence;
    record.pending = { patches, finish };
    return { status: "queued", application };
  }

  dispatch(owner, handle) {
    const record = this.#owned(owner, handle);
    if (!record || !record.pending) return false;
    const { patches, finish } = record.pending;
    record.pending = null;
    for (const [key, delta] of patches) {
      record.transforms.set(key, { ...record.transforms.get(key), ...delta });
    }
    finish("applied");
    return true;
  }

  snapshot(owner, handle) {
    const record = this.#owned(owner, handle);
    return record ? new Map(Array.from(record.transforms, ([key, props]) => [key, { ...props }])) : null;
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
    record.pending?.finish(status);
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
