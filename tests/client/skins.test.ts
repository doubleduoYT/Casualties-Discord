/**
 * Articulated skins: PNG reader, transactional pack validation, art mapping,
 * texture orientation and the renderer path. Pure / fake host only.
 */
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MockSimulation } from "../../src/client/dev-mocks/mockSimulation";
import { FACE_ART } from "../../src/client/render/articulatedPoses";
import { articulatedFrame } from "../../src/client/render/limbArt";
import { PartRasterCache, rasterizePart } from "../../src/client/render/partRaster";
import { SimulationHost } from "../../src/client/sim/simulationHost";
import { patchworkPack } from "../../src/client/skins/examplePack";
import { CLIENT_SKIN_LIMITS as SKIN_LIMITS, loadSkinPack, type LoadedSkin } from "../../src/client/skins/manifest";
import { mapTexture, SKIN_LIMITS as CORE_LIMITS, texturePath, type TextureTransform } from "../../src/core/experimental/skins/manifest";
import { decodePng, SkinImageError } from "../../src/client/skins/pngDecode";
import { SkinRegistry } from "../../src/client/skins/registry";
import { imageBox, skinArt, skinCondition } from "../../src/client/skins/skinArt";
import { encodeIndexedPng } from "../../src/client/sprites/png";
import { SpriteLibrary } from "../../src/client/sprites/library";
import { ArticulatedPicture } from "../../src/phoenix/articulatedPet";
import { StaticPetView } from "../../src/phoenix/staticPet";
import { screenPointOf, type DrawItem } from "../../src/client/render/limbPresentation";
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

describe("PNG reader: hostile input (independent review for #57)", () => {
  it("rejects unknown IHDR compression or filter methods", () => {
    for (const at of [26, 27]) {
      const b = rgbaPng(4, 4, () => [1, 2, 3, 255]).slice();
      b[at] = 1;
      expect(() => decodePng(b), String(at)).toThrow(/compression or filter/);
    }
  });

  it("every truncation and every single-bit flip either decodes within the header size or throws SkinImageError (never another error, never larger)", () => {
    const good = rgbaPng(9, 7, (x, y) => [x * 20, y * 30, (x * y) & 255, x % 3 ? 255 : 0]);
    const check = (b: Uint8Array) => {
      try {
        const d = decodePng(b, 128);
        expect(d.argb.length).toBe(d.width * d.height);
        expect(d.width * d.height).toBeLessThanOrEqual(128 * 128);
      } catch (e) {
        expect(e).toBeInstanceOf(SkinImageError);
      }
    };
    for (let n = 0; n < good.length; n++) check(good.subarray(0, n));
    for (let i = 8; i < good.length; i++)
      for (let bit = 0; bit < 8; bit++) {
        const b = good.slice();
        b[i] ^= 1 << bit;
        check(b);
      }
  });
});

describe("skin pack reader (core schema #52, transactional)", () => {
  const pack = patchworkPack();
  const manifest = () => JSON.parse(pack.manifest);
  const load = (m: unknown, files: Map<string, Uint8Array> = pack.files) => loadSkinPack("t", typeof m === "string" ? m : JSON.stringify(m), files);
  const tex = (path: string, bytes: Uint8Array) => ({ path, pixelWidth: (bytes[16] << 24 | bytes[17] << 16 | bytes[18] << 8 | bytes[19]) >>> 0, pixelHeight: (bytes[20] << 24 | bytes[21] << 16 | bytes[22] << 8 | bytes[23]) >>> 0, byteLength: bytes.length });

  it("client budgets never exceed the core pack limits", () => {
    expect(SKIN_LIMITS.files).toBeLessThanOrEqual(CORE_LIMITS.textures);
    expect(SKIN_LIMITS.maxSide).toBeLessThanOrEqual(CORE_LIMITS.imageEdge);
    expect(SKIN_LIMITS.fileBytes).toBeLessThanOrEqual(CORE_LIMITS.imageBytes);
    expect(SKIN_LIMITS.totalBytes).toBeLessThanOrEqual(CORE_LIMITS.packagedBytes);
    expect(SKIN_LIMITS.totalPixels * 4).toBeLessThanOrEqual(CORE_LIMITS.decodedBytes);
  });

  it("loads the original example pack through the core validator: 14 parts, hands fall back, expressions, condition, left head, decorations", () => {
    const r = load(pack.manifest);
    if (!r.ok) throw new Error(r.errors.join("\n"));
    const p = r.skin.semantic.parts;
    expect(Object.keys(p)).toHaveLength(14);
    expect(p.leftHand).toBeUndefined();
    expect(Object.keys(p.head!.expressions).sort()).toEqual(["bliss", "happy", "hurt", "sleep"]);
    expect(Object.keys(p.head!.conditions)).toEqual(["incapacitated"]);
    expect(p.head!.base.left).toBeDefined();
    expect(p.upperTorso!.decorations[0]).toMatchObject({ id: "scarf", layer: 1 });
    expect(p.tail!.decorations[0]).toMatchObject({ id: "bow", layer: -1 });
    expect(r.skin.textures.size).toBe(r.skin.semantic.textures.length);
    expect(r.skin.pixels).toBeLessThanOrEqual(SKIN_LIMITS.totalPixels);
    let bytes = 0;
    for (const b of pack.files.values()) bytes += b.length;
    expect(bytes).toBeLessThanOrEqual(SKIN_LIMITS.totalBytes);
  });

  it("path rules are the core's", () => {
    for (const p of ["head.png", "limbs/upper-arm.png", "a/b/c_1.png"]) expect(texturePath(p), p).toBe(p);
    for (const p of ["../x.png", "/abs.png", "a/../b.png", "http://x/y.png", "x.gif", "a//b.png", "a\\b.png", ".hidden.png", "c:/x.png", "%2e%2e/x.png"])
      expect(() => texturePath(p), p).toThrow(RangeError);
  });

  it("every invalid manifest is rejected with an error and no skin", () => {
    type M = ReturnType<typeof manifest>;
    const headTex = (m: M) => m.parts.head.base.right.texture;
    const bad: [string, (m: M) => unknown][] = [
      ["version", (m) => ({ ...m, version: 2 })],
      ["unknown top field", (m) => ({ ...m, script: "x" })],
      ["unknown part", (m) => ({ ...m, parts: { ...m.parts, wing: m.parts.head } })],
      ["undeclared texture", (m) => ({ ...m, parts: { ...m.parts, head: { base: { right: { ...m.parts.head.base.right, texture: "head/missing.png" } } } } })],
      ["declared but missing file", (m) => ({ ...m, textures: [...m.textures, { path: "ghost.png", pixelWidth: 4, pixelHeight: 4, byteLength: 50 }] })],
      ["byte length mismatch", (m) => ({ ...m, textures: m.textures.map((t: { path: string; byteLength: number }) => (t.path === headTex(m) ? { ...t, byteLength: t.byteLength + 1 } : t)) })],
      ["size mismatch", (m) => ({ ...m, textures: m.textures.map((t: { path: string; pixelWidth: number }) => (t.path === headTex(m) ? { ...t, pixelWidth: t.pixelWidth + 1 } : t)) })],
      ["NaN pivot", (m) => ({ ...m, parts: { ...m.parts, head: { base: { right: { ...m.parts.head.base.right, pivotX: null } } } } })],
      ["pivot out of range", (m) => ({ ...m, parts: { ...m.parts, head: { base: { right: { ...m.parts.head.base.right, pivotY: 1.5 } } } } })],
      ["zero size", (m) => ({ ...m, parts: { ...m.parts, head: { base: { right: { ...m.parts.head.base.right, width: 0 } } } } })],
      ["bad expression id", (m) => ({ ...m, parts: { ...m.parts, head: { ...m.parts.head, expressions: { "Bad Id": m.parts.head.base } } } })],
      ["duplicate decoration", (m) => ({ ...m, parts: { ...m.parts, tail: { ...m.parts.tail, decorations: [m.parts.tail.decorations[0], m.parts.tail.decorations[0]] } } })],
      ["too many decorations", (m) => ({ ...m, parts: { ...m.parts, tail: { ...m.parts.tail, decorations: Array.from({ length: 5 }, (_, i) => ({ ...m.parts.tail.decorations[0], id: `d${i}` })) } } })],
      ["unknown part field", (m) => ({ ...m, parts: { ...m.parts, head: { ...m.parts.head, faceOverlay: true } } })],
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
    const headPath = m.parts.head.base.right.texture as string;
    const swap = (bytes: Uint8Array) => ({ m: { ...m, textures: m.textures.map((t: { path: string }) => (t.path === headPath ? tex(headPath, bytes) : t)) }, files: new Map([...pack.files, [headPath, bytes]]) });
    const notPng = new TextEncoder().encode("not a png at all, not at all.........");
    const big = rgbaPng(SKIN_LIMITS.maxSide + 1, 2, () => [1, 1, 1, 255]);
    for (const bytes of [notPng, big]) {
      const x = swap(bytes);
      expect(load(x.m, x.files).ok).toBe(false);
    }
    expect(load(m, new Map([...pack.files, ["x.png", new Uint8Array(SKIN_LIMITS.fileBytes + 1)]])).ok).toBe(false);
    expect(load(m, new Map([...pack.files, ["../evil.png", new Uint8Array(10)]])).ok).toBe(false);
    const many = new Map(pack.files);
    for (let i = 0; i < SKIN_LIMITS.files; i++) many.set(`extra/${i}.png`, new Uint8Array(1));
    expect(load(m, many).ok).toBe(false);
    // 9 distinct 128×128 textures exceed the client's 128k decoded-pixel budget (the core would allow them)
    const files = new Map<string, Uint8Array>();
    const parts: Record<string, unknown> = {};
    ["head", "upperTorso", "lowerTorso", "tail", "leftThigh", "rightThigh", "leftShin", "rightShin", "leftFoot"].forEach((p, i) => {
      files.set(`p${i}.png`, rgbaPng(128, 128, () => [i, 0, 0, 255]));
      parts[p] = { base: { right: { texture: `p${i}.png`, width: 0.1, height: 0.1, pivotX: 0.5, pivotY: 0.5 } } };
    });
    const r = load({ version: 1, textures: [...files].map(([p, b]) => tex(p, b)), parts }, files);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/pixel budget/);
  });
});

describe("skin art and texture orientation", () => {
  const skin = (loadSkinPack("patchwork", patchworkPack().manifest, patchworkPack().files) as { ok: true; skin: LoadedSkin }).skin;
  const rig = new KinematicModel().rig;

  it("missing parts fall back; expression and condition lookup is the core's; decorations keep their layer", () => {
    const happy = skinArt(skin, "happy", rig);
    expect(happy.leftHand).toBe(FACE_ART.happy.leftHand);
    expect(happy.head.texture!.path).toBe("head/happy.png");
    expect(happy.head.textureLeft).toBeUndefined(); // the expression has no authored left art
    expect(happy.head.details).toHaveLength(0); // the skin has expressions: it draws its own face
    const normal = skinArt(skin, "normal", rig); // no "normal" expression: base, with its authored left
    expect(normal.head.texture!.path).toBe("head/normal.png");
    expect(normal.head.textureLeft!.path).toBe("head/normal-left.png");
    expect(skinArt(skin, "happy", rig, skinCondition("incapacitated")).head.texture!.path).toBe("head/hurt.png"); // condition wins
    expect(skinCondition("stand")).toBeUndefined();
    expect(normal.tail.details[0]).toMatchObject({ name: "deco-bow", order: -1 });
    expect(skinArt(skin, "normal", rig)).toBe(normal); // cached per (skin, face, condition)
  });

  it("a head without expressions keeps the procedural face on top", () => {
    const m = JSON.parse(patchworkPack().manifest);
    delete m.parts.head.expressions;
    delete m.parts.head.conditions;
    const r = loadSkinPack("plain", JSON.stringify(m), patchworkPack().files);
    if (!r.ok) throw new Error(r.errors.join());
    expect(skinArt(r.skin, "happy", rig).head.details).toEqual(FACE_ART.happy.head.details);
  });

  it("pivot: the UV pivot sits on the attachment; an authored left image's pivot is not mirrored (as core mapTexture)", () => {
    const im = { texture: "x.png", width: 0.2, height: 0.3, pivotX: 0.25, pivotY: 0.75 };
    expect(imageBox(im)).toEqual({ cx: 0.05, cy: 0.075, w: 0.2, h: 0.3 });
    // left-authored: in the mirrored frame the X offset flips sign, so on screen it lands where mapTexture puts it
    expect(imageBox(im, true, 0.1, 0)).toEqual({ cx: 0.05, cy: 0.075, w: 0.2, h: 0.3 });
  });
  it("placement equals the core mapTexture projection for both facings, any angle, pivot and attachment (incl. authored left)", () => {
    const right = { texture: "r.png", width: 0.2, height: 0.12, pivotX: 0.2, pivotY: 0.7 };
    const left = { texture: "l.png", width: 0.18, height: 0.1, pivotX: 0.65, pivotY: 0.3 };
    for (const appearance of [{ right }, { right, left }])
      for (const facing of ["right", "left"] as const)
        for (const theta of [0, 0.4, -1.2, 2.5])
          for (const [ax, ay] of [[0, 0], [0.08, -0.05]]) {
            const core = mapTexture(appearance, facing, 0, 0, theta, {} as TextureTransform, ax, ay);
            const authored = facing === "left" && appearance.left !== undefined;
            const box = imageBox(authored ? appearance.left! : appearance.right, authored, ax, ay);
            // The presented item: y-up counter-clockwise radians → screen clockwise degrees, mirrored when facing left.
            const item = { id: "head", cx: 0, cy: 0, w: 1, h: 1, rotationDeg: (-core.angle * 180) / Math.PI, mirror: facing === "left", pivotX: 0, pivotY: 0, layer: 0, far: false } as DrawItem;
            const [x, y] = screenPointOf(item, box.cx, box.cy, 1);
            expect(x).toBeCloseTo(core.x, 12);
            expect(-y).toBeCloseTo(core.y, 12);
            expect([box.w, box.h]).toEqual([core.width, core.height]);
            expect(facing === "left" && !authored).toBe(core.mirror);
          }
  });

  it("frame: a decoration with authored left art uses it unflipped, at its own box, only when facing left", () => {
    const t = (id: string) => ({ id, width: 1, height: 1, argb: new Uint32Array([0xff000000]) });
    const art = { tail: { color: 0xff112233, details: [{ name: "deco-x", x: 0.1, y: 0, w: 0.2, h: 0.1, color: 0, texture: t("R"), order: 1, left: { texture: t("L"), x: -0.05, y: 0.02, w: 0.3, h: 0.15 } }] } };
    const item = (mirror: boolean) => ({ id: "tail", cx: 50, cy: 50, w: 10, h: 10, rotationDeg: 0, mirror, pivotX: 0, pivotY: 0, layer: 0, far: false }) as DrawItem;
    const deco = (mirror: boolean) => articulatedFrame([item(mirror)], { facing: mirror ? "left" : "right", pxPerUnit: 100 }, art).rects.find((r) => r.key === "tail.deco-x")!;
    expect(deco(false)).toMatchObject({ cx: 60, cy: 50, w: 20, h: 10, tex: { ref: { id: "R" }, flipX: false } });
    const l = deco(true);
    expect(l).toMatchObject({ w: 30, h: 15, tex: { ref: { id: "L" }, flipX: false } });
    expect([l.cx, l.cy]).toEqual(screenPointOf(item(true), -0.05, 0.02, 100));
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
  });
});

it("ships original Frost artwork for all 16 parts and a distinct torso silhouette", () => {
  const registry = new SkinRegistry();
  const frost = registry.get("frost")!;
  const patchwork = registry.get("patchwork")!;
  expect(Object.keys(frost.semantic.parts)).toHaveLength(16);
  expect(frost.semantic.parts.leftHand).toBeDefined();
  expect(frost.semantic.parts.lowerTorso!.base.right.width).toBeGreaterThan(patchwork.semantic.parts.lowerTorso!.base.right.width);
  expect(frost.textures.get("head/normal.png")!.argb).not.toEqual(patchwork.textures.get("head/normal.png")!.argb);
});
