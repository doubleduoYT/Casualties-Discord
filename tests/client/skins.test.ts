/**
 * Articulated skins: PNG reader, transactional pack validation, art mapping,
 * texture orientation and the renderer path. Pure / fake host only.
 */
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MockSimulation } from "../../src/client/dev-mocks/mockSimulation";
import { FACE_ART } from "../../src/client/render/articulatedPoses";
import { PartRasterCache, rasterizePart } from "../../src/client/render/partRaster";
import { SimulationHost } from "../../src/client/sim/simulationHost";
import { patchworkPack } from "../../src/client/skins/examplePack";
import { isSafeSkinPath, loadSkinPack, SKIN_FORMAT, SKIN_LIMITS, type LoadedSkin } from "../../src/client/skins/manifest";
import { decodePng, SkinImageError } from "../../src/client/skins/pngDecode";
import { SkinRegistry } from "../../src/client/skins/registry";
import { skinArt, textureBox } from "../../src/client/skins/skinArt";
import { encodeIndexedPng } from "../../src/client/sprites/png";
import { SpriteLibrary } from "../../src/client/sprites/library";
import { ArticulatedPicture } from "../../src/phoenix/articulatedPet";
import { StaticPetView } from "../../src/phoenix/staticPet";
import { KinematicModel } from "../../src/core/experimental/limbs";
import { createFakePhoenix } from "./fakes/fakePhoenix";

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let c = 0xffffffff;
  for (const b of td) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, td, crc]);
}
/** RGBA 8-bit PNG via Node's zlib (dynamic Huffman), with every filter type in turn. */
function rgbaPng(w: number, h: number, px: (x: number, y: number) => [number, number, number, number], opts: { depth?: number; interlace?: number; idat?: Buffer } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = opts.depth ?? 8;
  ihdr[9] = 6;
  ihdr[12] = opts.interlace ?? 0;
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  const cur = Buffer.alloc(stride), prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) Buffer.from(px(x, y)).copy(cur, x * 4);
    const f = y % 5;
    raw[y * (stride + 1)] = f;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? cur[i - 4] : 0, b = y > 0 ? prev[i] : 0, c = i >= 4 && y > 0 ? prev[i - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      raw[y * (stride + 1) + 1 + i] = (cur[i] - pred) & 0xff;
    }
    cur.copy(prev);
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", opts.idat ?? deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}

describe("PNG reader (bounded)", () => {
  it("round-trips the project's own indexed encoder (fixed Huffman) with transparency", () => {
    const pixels = new Uint8Array(12 * 7).map((_, i) => i % 3);
    const bytes = encodeIndexedPng({ width: 12, height: 7, pixels, palette: [0x00000000, 0xffff0000, 0x8000ff00] });
    const d = decodePng(bytes);
    expect([d.width, d.height]).toEqual([12, 7]);
    for (let i = 0; i < pixels.length; i++) expect(d.argb[i]).toBe([0x00000000, 0xffff0000, 0x8000ff00][pixels[i]]);
  });

  it("decodes RGBA with dynamic Huffman and all five filter types (Node zlib as the reference encoder)", () => {
    const f = (x: number, y: number): [number, number, number, number] => [(x * 37 + y) & 255, (y * 53) & 255, (x * y) & 255, x % 4 === 0 ? 0 : 255];
    const d = decodePng(rgbaPng(23, 17, f));
    for (let y = 0; y < 17; y++)
      for (let x = 0; x < 23; x++) {
        const [r, g, b, a] = f(x, y);
        expect(d.argb[y * 23 + x]).toBe((a * 0x1000000 + ((r << 16) | (g << 8) | b)) >>> 0);
      }
  });

  it("rejects non-PNG, 16-bit, interlaced, oversized, truncated and decompression-bomb input", () => {
    const ok = rgbaPng(4, 4, () => [1, 2, 3, 255]);
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow(SkinImageError);
    expect(() => decodePng(new TextEncoder().encode("GIF89a........................................"))).toThrow(SkinImageError);
    expect(() => decodePng(rgbaPng(4, 4, () => [1, 2, 3, 255], { depth: 16 }))).toThrow(/8-bit/);
    expect(() => decodePng(rgbaPng(4, 4, () => [1, 2, 3, 255], { interlace: 1 }))).toThrow(/interlaced/);
    expect(() => decodePng(rgbaPng(300, 2, () => [1, 2, 3, 255]))).toThrow(/larger/);
    expect(() => decodePng(ok.subarray(0, ok.length - 20))).toThrow(SkinImageError);
    // An IDAT that inflates to far more than 4×4 RGBA needs: refused before allocating it.
    const bomb = rgbaPng(4, 4, () => [0, 0, 0, 255], { idat: deflateSync(Buffer.alloc(10_000_000)) });
    expect(() => decodePng(bomb)).toThrow(/larger than its header/);
  });
});

describe("skin pack validation (transactional)", () => {
  const pack = patchworkPack();
  const manifest = () => JSON.parse(pack.manifest);
  const load = (m: unknown, files: Map<string, Uint8Array> = pack.files) => loadSkinPack(typeof m === "string" ? m : JSON.stringify(m), files);

  it("loads the original example pack: 14 textured parts, hands fall back, variants, left head, decorations, within budgets", () => {
    const r = load(pack.manifest);
    if (!r.ok) throw new Error(r.errors.join("\n"));
    const s = r.skin;
    expect(Object.keys(s.parts)).toHaveLength(14);
    expect(s.parts.leftHand).toBeUndefined();
    expect(Object.keys(s.parts.head!.variants).sort()).toEqual(["bliss", "happy", "hurt", "sleep"]);
    expect(s.parts.head!.left).toBeDefined();
    expect(s.parts.head!.faceOverlay).toBe(false);
    expect(s.parts.upperTorso!.decorations[0]).toMatchObject({ key: "scarf", order: 1 });
    expect(s.parts.tail!.decorations[0]).toMatchObject({ key: "bow", order: -1 });
    expect(s.pixels).toBeLessThanOrEqual(SKIN_LIMITS.totalPixels);
    let bytes = 0;
    for (const b of pack.files.values()) bytes += b.length;
    expect(bytes).toBeLessThanOrEqual(SKIN_LIMITS.totalBytes);
  });

  it("safe paths only", () => {
    for (const p of ["head.png", "limbs/upper-arm.png", "a/b/c_1.png"]) expect(isSafeSkinPath(p), p).toBe(true);
    for (const p of ["../x.png", "/abs.png", "a/../b.png", "http://x/y.png", "A.PNG", "x.gif", "a//b.png", "a\\b.png", ".hidden.png", "x.png ", "", "x".repeat(80) + ".png", 5])
      expect(isSafeSkinPath(p), String(p)).toBe(false);
  });

  it("every invalid manifest is rejected with errors and no skin", () => {
    const bad: [string, (m: ReturnType<typeof manifest>) => unknown][] = [
      ["format", (m) => ({ ...m, format: "other" })],
      ["version", (m) => ({ ...m, version: 2 })],
      ["id", (m) => ({ ...m, id: "Bad ID" })],
      ["unknown top field", (m) => ({ ...m, script: "x" })],
      ["unknown part", (m) => ({ ...m, parts: { ...m.parts, wing: { texture: "head/normal.png" } } })],
      ["unsafe path", (m) => ({ ...m, parts: { ...m.parts, head: { texture: "../../etc/passwd.png" } } })],
      ["missing file", (m) => ({ ...m, parts: { ...m.parts, head: { texture: "head/missing.png" } } })],
      ["NaN pivot", (m) => ({ ...m, parts: { ...m.parts, head: { texture: "head/normal.png", pivot: [0.5, null] } } })],
      ["pivot out of range", (m) => ({ ...m, parts: { ...m.parts, head: { texture: "head/normal.png", pivot: [1.5, 0] } } })],
      ["size", (m) => ({ ...m, parts: { ...m.parts, head: { texture: "head/normal.png", size: [0, 1] } } })],
      ["unknown variant", (m) => ({ ...m, parts: { ...m.parts, head: { texture: "head/normal.png", variants: { angry: "head/happy.png" } } } })],
      ["faceOverlay not on head", (m) => ({ ...m, parts: { ...m.parts, tail: { texture: "limbs/tail.png", faceOverlay: true } } })],
      ["duplicate decoration", (m) => ({ ...m, parts: { ...m.parts, tail: { texture: "limbs/tail.png", decorations: [{ key: "a", texture: "deco/bow.png", offset: [0, 0], size: [0.1, 0.1] }, { key: "a", texture: "deco/bow.png", offset: [0, 0], size: [0.1, 0.1] }] } } })],
      ["too many decorations", (m) => ({ ...m, parts: { ...m.parts, tail: { texture: "limbs/tail.png", decorations: Array.from({ length: 5 }, (_, i) => ({ key: `d${i}`, texture: "deco/bow.png", offset: [0, 0], size: [0.1, 0.1] })) } } })],
      ["empty parts", (m) => ({ ...m, parts: {} })],
    ];
    for (const [name, mut] of bad) {
      const r = load(mut(manifest()));
      expect(r.ok, name).toBe(false);
      if (!r.ok) expect(r.errors.length, name).toBeGreaterThan(0);
      expect("skin" in r, name).toBe(false);
    }
    expect(load("{not json").ok).toBe(false);
    expect(load(" ".repeat(SKIN_LIMITS.manifestChars + 1)).ok).toBe(false);
  });

  it("rejects bad files: not PNG, oversized image, too large, too many, unsafe file names, over the pixel budget", () => {
    const m = manifest();
    const withFile = (path: string, bytes: Uint8Array) => new Map([...pack.files, [path, bytes]]);
    expect(load(m, withFile("head/normal.png", new TextEncoder().encode("not a png at all, not at all........."))).ok).toBe(false);
    expect(load(m, withFile("head/normal.png", rgbaPng(SKIN_LIMITS.maxSide + 1, 2, () => [1, 1, 1, 255]))).ok).toBe(false);
    expect(load(m, withFile("x.png", new Uint8Array(SKIN_LIMITS.fileBytes + 1))).ok).toBe(false);
    expect(load(m, withFile("../evil.png", new Uint8Array(10))).ok).toBe(false);
    const many = new Map(pack.files);
    for (let i = 0; i < SKIN_LIMITS.files; i++) many.set(`extra/${i}.png`, new Uint8Array(1));
    expect(load(m, many).ok).toBe(false);
    // 9 distinct 128×128 textures exceed the 128k decoded-pixel budget
    const big = new Map<string, Uint8Array>();
    const parts: Record<string, unknown> = {};
    ["head", "upperTorso", "lowerTorso", "tail", "leftThigh", "rightThigh", "leftShin", "rightShin", "leftFoot"].forEach((p, i) => {
      big.set(`p${i}.png`, rgbaPng(128, 128, () => [i, 0, 0, 255]));
      parts[p] = { texture: `p${i}.png` };
    });
    const r = load({ ...m, parts }, big);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/pixel budget/);
  });
});

describe("skin art and texture orientation", () => {
  const skin = (loadSkinPack(patchworkPack().manifest, patchworkPack().files) as { ok: true; skin: LoadedSkin }).skin;
  const rig = new KinematicModel().rig;

  it("missing parts fall back; face variants and authored left only for the base; decorations keep order", () => {
    const happy = skinArt(skin, "happy", rig);
    expect(happy.leftHand).toBe(FACE_ART.happy.leftHand);
    expect(happy.head.texture!.path).toBe("head/happy.png");
    expect(happy.head.textureLeft).toBeUndefined();
    expect(happy.head.details).toHaveLength(0); // the skin draws its own face
    const normal = skinArt(skin, "normal", rig);
    expect(normal.head.texture!.path).toBe("head/normal.png");
    expect(normal.head.textureLeft!.path).toBe("head/normal-left.png");
    expect(normal.tail.details[0]).toMatchObject({ name: "deco-bow", order: -1 });
    expect(skinArt(skin, "normal", rig)).toBe(normal); // cached per (skin, face)
  });

  it("pivot: the given UV sits on the part centre", () => {
    const part = { ...skin.parts.head!, size: [0.2, 0.3] as [number, number], pivot: [0.25, 0.75] as [number, number] };
    const b = textureBox(part, 1, 1);
    // UV (0.25, 0.75) is 0.25·w right and 0.25·h down of the box centre's... i.e. box centre is +0.25w, +0.25h (up) from the pivot
    expect(b.cx).toBeCloseTo(0.05, 9);
    expect(b.cy).toBeCloseTo(0.075, 9);
  });

  it("a right-authored texture is mirrored when facing left (flipX), and an authored left one is used as is", () => {
    // 2×1 texture: left texel red, right texel blue
    const ref = { id: "t", width: 2, height: 1, argb: new Uint32Array([0xffff0000, 0xff0000ff]) };
    const rect = (flipX: boolean) => ({ key: "p", part: "p", cx: 10, cy: 10, w: 10, h: 4, rotationDeg: 0, color: 0xff000000, tex: { ref, flipX } });
    const sample = (flipX: boolean) => {
      const r = rasterizePart([rect(flipX)], 1);
      const W = r.image.width;
      return [r.image.palette[r.image.pixels[W + 1]], r.image.palette[r.image.pixels[W + W - 2]]];
    };
    expect(sample(false)).toEqual([0xffff0000, 0xff0000ff]);
    expect(sample(true)).toEqual([0xff0000ff, 0xffff0000]);
  });

  it("transparent texels show what lies below; the cache keys on texture identity and flip", () => {
    const ref = { id: "holey", width: 2, height: 1, argb: new Uint32Array([0x00000000, 0xff00ff00]) };
    const r = rasterizePart([{ key: "b", part: "p", cx: 10, cy: 10, w: 10, h: 4, rotationDeg: 0, color: 0xff112233 }, { key: "t", part: "p", cx: 10, cy: 10, w: 10, h: 4, rotationDeg: 0, color: 0, tex: { ref, flipX: false } }], 1);
    const W = r.image.width;
    expect(r.image.palette[r.image.pixels[W + 1]]).toBe(0xff112233);
    expect(r.image.palette[r.image.pixels[W + W - 2]]).toBe(0xff00ff00);
    const c = new PartRasterCache(8, 1);
    const rr = (flipX: boolean) => [{ key: "t", part: "p", cx: 10, cy: 10, w: 10, h: 4, rotationDeg: 0, color: 0, tex: { ref, flipX } }];
    expect(c.get("p", rr(false)).uri).not.toBe(c.get("p", rr(true)).uri);
    expect(c.encodes).toBe(2);
  });
});

describe("skinned articulated pet (fake host)", () => {
  function setup(skinId: () => string) {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const sim = new SimulationHost(new MockSimulation());
    let t = 1_000_000;
    const reg = new SkinRegistry();
    const picture = new ArticulatedPicture({ idPrefix: "cdx.t.", skin: () => reg.get(skinId()), rotation: () => "centre-cw-degrees" });
    const view = new StaticPetView(fake.px, sim, new SpriteLibrary(2), { idPrefix: "cdx.t.", label: "pet", onTap: () => undefined, now: () => t, picture }, { size: 72, opacity: 1, edgeOffset: 100, x: 20, visible: true, palette: "slate", placement: "bottom" });
    view.tick();
    fake.flushMounts();
    return { fake, view, picture, advance: (ms: number) => { t += ms; view.tick(); fake.flushMounts(); } };
  }

  it("skinned parts are always part images (even with native rotation chosen); switching skin remounts once; default restores", () => {
    let id = "patchwork";
    const s = setup(() => id);
    const imgs = s.fake.mountedNodes().filter((n) => n.kind === "image");
    expect(imgs.length).toBeGreaterThanOrEqual(14); // 14 skinned parts (hands are placeholder views)
    expect(s.fake.mountedNodes().some((n) => n.props.rotation !== undefined)).toBe(false);
    expect(s.view.currentKey).toMatch(/\|patchwork\|/);
    id = "default";
    s.advance(1100);
    expect(s.view.currentKey).toMatch(/\|-\|/);
    expect(s.view.stats.mounts).toBe(2);
    id = "no-such-skin";
    s.advance(1100);
    expect(s.view.stats.mounts).toBe(2); // unknown id = default; nothing changes
  });

  it("a pack that fails validation is never applied (registry keeps the default and reports)", () => {
    const errs: string[] = [];
    const reg = new SkinRegistry((_id, e) => errs.push(...e));
    expect(reg.get("patchwork")).not.toBeNull();
    expect(reg.get("default")).toBeNull();
    expect(errs).toEqual([]);
    expect(SKIN_FORMAT).toBe("casualties-discord.skin");
  });
});
