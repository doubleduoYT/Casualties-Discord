/** A tiny palette-indexed raster used to draw placeholder pixel art. */
export class PixelCanvas {
  readonly px: Uint8Array;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.px = new Uint8Array(width * height);
  }
  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.px[y * this.width + x];
  }
  set(x: number, y: number, c: number) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.px[y * this.width + x] = c;
  }
  rect(x: number, y: number, w: number, h: number, c: number) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  /** Draws pixels from a string grid; '.' is skipped, other chars map via `key`. */
  stamp(x: number, y: number, rows: readonly string[], key: Record<string, number>) {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) {
        const c = key[row[i]];
        if (c !== undefined) this.set(x + i, y + j, c);
      }
    });
  }
  /** Paints index `c` on transparent pixels 4-adjacent to any opaque pixel. */
  outline(c: number) {
    const marks: number[] = [];
    for (let y = 0; y < this.height; y++)
      for (let x = 0; x < this.width; x++) {
        if (this.get(x, y) !== 0) continue;
        if (this.get(x - 1, y) || this.get(x + 1, y) || this.get(x, y - 1) || this.get(x, y + 1)) marks.push(y * this.width + x);
      }
    for (const m of marks) this.px[m] = c;
  }
}

/** Packs frames into a grid, upscaled by an integer factor (nearest neighbour). */
export function packGrid(frames: readonly PixelCanvas[], cols: number, scale: number) {
  const fw = frames[0].width;
  const fh = frames[0].height;
  const rows = Math.ceil(frames.length / cols);
  const width = fw * cols * scale;
  const height = fh * rows * scale;
  const pixels = new Uint8Array(width * height);
  frames.forEach((f, n) => {
    const ox = (n % cols) * fw * scale;
    const oy = Math.floor(n / cols) * fh * scale;
    for (let y = 0; y < fh; y++)
      for (let x = 0; x < fw; x++) {
        const c = f.px[y * fw + x];
        if (!c) continue;
        for (let sy = 0; sy < scale; sy++) {
          const row = (oy + y * scale + sy) * width + ox + x * scale;
          pixels.fill(c, row, row + scale);
        }
      }
  });
  return { width, height, pixels, frameWidth: fw * scale, frameHeight: fh * scale, cols, rows };
}
