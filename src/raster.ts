// Page images: sizes, crops and quarter turns, and the two pixel checks: the
// render check of visual Word exports (comparePng) and the tolerance check of
// recreations against their source pages (matchPages).
import { PNG } from "pngjs";

export interface Region { x: number; y: number; width: number; height: number }
// PNG IHDR: width and height in pixels at bytes 16 and 20.
export function pngSize(png: Buffer) { return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }; }
// A JPEG's pixel size and color components, from its frame header.
export function jpegFrame(bytes: Buffer): { width: number; height: number; components: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1]!, length = bytes.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5), components: bytes[i + 9]! };
    i += 2 + length;
  }
  return null;
}
export function crop(source: PNG, r: Region): PNG {
  const out = new PNG({ width: r.width, height: r.height });
  for (let y = 0; y < r.height; y++) {
    const start = ((r.y + y) * source.width + r.x) * 4;
    source.data.copy(out.data, y * r.width * 4, start, start + r.width * 4);
  }
  return out;
}
export const cropPng = (png: Buffer, r: Region): Buffer => PNG.sync.write(crop(PNG.sync.read(png), r));
// Rectangle outlines drawn onto an image (pixels; clipped to it), width px wide.
export function outline(image: PNG, rects: (Region & { color: [number, number, number] })[], width = 2): PNG {
  const set = (x: number, y: number, c: [number, number, number]) => { if (x >= 0 && y >= 0 && x < image.width && y < image.height) image.data.set([...c, 255], (y * image.width + x) * 4); };
  for (const r of rects) {
    const x0 = Math.round(r.x), y0 = Math.round(r.y), x1 = Math.round(r.x + r.width) - 1, y1 = Math.round(r.y + r.height) - 1;
    for (let k = 0; k < width; k++) {
      for (let x = x0; x <= x1; x++) { set(x, y0 + k, r.color); set(x, y1 - k, r.color); }
      for (let y = y0; y <= y1; y++) { set(x0 + k, y, r.color); set(x1 - k, y, r.color); }
    }
  }
  return image;
}
// Turn an image clockwise by a multiple of 90 degrees.
export function rotate(source: PNG, degrees: 0 | 90 | 180 | 270): PNG {
  if (degrees === 0) return source;
  const { width: w, height: h } = source, turned = degrees !== 180;
  const out = new PNG({ width: turned ? h : w, height: turned ? w : h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [u, v] = degrees === 90 ? [h - 1 - y, x] : degrees === 180 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x];
    source.data.copy(out.data, (v * out.width + u) * 4, (y * w + x) * 4, (y * w + x) * 4 + 4);
  }
  return out;
}

// Normalized mean absolute RGB error, composited on white. Dimensions must match.
export function comparePng(a: Buffer, b: Buffer): { mean: number; foreground: number } | null {
  const x = PNG.sync.read(a), y = PNG.sync.read(b);
  if (x.width !== y.width || x.height !== y.height) return null;
  let error = 0, foregroundError = 0, foregroundPixels = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    let pixelError = 0, active = false;
    for (let c = 0; c < 3; c++) {
      const left = x.data[i + c]! * x.data[i + 3]! / 255 + 255 - x.data[i + 3]!;
      const right = y.data[i + c]! * y.data[i + 3]! / 255 + 255 - y.data[i + 3]!;
      pixelError += Math.abs(left - right);
      if (left < 240 || right < 240) active = true;
    }
    error += pixelError;
    if (active) { foregroundPixels++; foregroundError += pixelError; }
  }
  return { mean: error / (x.width * x.height * 3 * 255), foreground: foregroundPixels ? foregroundError / (foregroundPixels * 3 * 255) : 0 };
}

// The recreation check, in pixels at 144 DPI (scaled for other resolutions).
// Ink is every pixel whose color differs from the source page's background (its
// most common color) by more than INK in some channel; both pages are judged
// against that one background, so a missing page fill is a page full of extra
// ink. Ink is matched when the other page has ink within the tolerance radius
// whose color is similar (no channel more than COLOR apart) or which it is a
// lighter, anti-aliased blend of with the background (within BLEND): the same
// thin rule drawn by two renderers may be one dark pixel row or two lighter ones.
// A page passes when at most MAX_UNMATCHED of the source's ink is missing from
// the recreation, at most that much of the recreation's ink is extra, and no
// patch of unmatched pixels (grouped in cells of CELL pixels) is larger than
// MAX_PATCH: a page-wide fraction alone would let a missing word through on a
// dense page.
export const MATCH = { ink: 16, color: 64, blend: 32, maxUnmatched: 0.005, maxPatch: 40, cell: 4 } as const;
// The strict check a PDF form's recreation passes before it is filled: ink at
// most `tolerance` pixels from its match, and tighter limits. The form's own
// fonts and placements match exactly; a metric-compatible substitute still
// passes, a misplaced or redrawn element doesn't.
export const FORM_MATCH = { tolerance: 2, maxUnmatched: 0.003, maxPatch: 16 } as const;
export type MatchLimits = { maxUnmatched: number; maxPatch: number };
export interface MatchRegion extends Region { allow: "added" | "changed" }
export interface Match {
  missing: number; extra: number; // fractions of the source's and the recreation's ink left unmatched
  largest: number; // pixels in the largest patch of unmatched ink
  patches: (Region & { pixels: number })[]; // unmatched patches, largest first, at most 5
  diff: PNG; // source-only ink red, recreation-only blue, both purple, matched grey, allowed pale blue
}
interface Ink { r: Int16Array; g: Int16Array; b: Int16Array; on: Uint8Array } // color minus the background, and whether it is ink
// Compares the common area of two page images of (nearly) equal size. regions
// are in pixels: "added" lets the recreation add ink there (a watermark, a
// stamp) while every pixel of the source's ink must still be matched; "changed"
// ignores differences there in both directions. scale is the rendering's DPI / 144.
export function matchPages(source: PNG, design: PNG, radius: number, regions: MatchRegion[] = [], scale = 1): Match {
  const width = Math.min(source.width, design.width), height = Math.min(source.height, design.height), n = width * height;
  // RGB composited on white.
  const rgb = (png: PNG) => {
    const out = [new Uint8Array(n), new Uint8Array(n), new Uint8Array(n)] as const;
    for (let y = 0, k = 0; y < height; y++) for (let x = 0, i = y * png.width * 4; x < width; x++, i += 4, k++) {
      const alpha = png.data[i + 3]!;
      for (let c = 0; c < 3; c++) out[c]![k] = Math.round(png.data[i + c]! * alpha / 255) + 255 - alpha;
    }
    return out;
  };
  const a = rgb(source), b = rgb(design);
  // The background: the source's most common color to 4 bits per channel, averaged.
  const bins = new Int32Array(4096), bin = (k: number) => (a[0][k]! >> 4) << 8 | (a[1][k]! >> 4) << 4 | a[2][k]! >> 4;
  for (let k = 0; k < n; k++) bins[bin(k)]!++;
  let mode = 0;
  for (let i = 1; i < 4096; i++) if (bins[i]! > bins[mode]!) mode = i;
  const background = [0, 0, 0] as [number, number, number];
  for (let k = 0; k < n; k++) if (bin(k) === mode) for (let c = 0; c < 3; c++) background[c]! += a[c]![k]!;
  for (let c = 0; c < 3; c++) background[c] = Math.round(background[c]! / bins[mode]!);
  const ink = (img: typeof a): Ink => {
    const r = new Int16Array(n), g = new Int16Array(n), bl = new Int16Array(n), on = new Uint8Array(n);
    const [br, bg, bb] = background as [number, number, number];
    for (let k = 0; k < n; k++) {
      const dr = img[0][k]! - br, dg = img[1][k]! - bg, db = img[2][k]! - bb;
      r[k] = dr; g[k] = dg; bl[k] = db;
      if (dr > MATCH.ink || dr < -MATCH.ink || dg > MATCH.ink || dg < -MATCH.ink || db > MATCH.ink || db < -MATCH.ink) on[k] = 1;
    }
    return { r, g, b: bl, on };
  };
  const inkA = ink(a), inkB = ink(b);
  const allowed = new Uint8Array(n); // 1 added, 2 changed
  for (const r of regions) {
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(height, Math.ceil(r.y + r.height)); y++)
      for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(width, Math.ceil(r.x + r.width)); x++) allowed[y * width + x] = Math.max(allowed[y * width + x]!, r.allow === "changed" ? 2 : 1);
  }
  // Offsets within the radius, nearest first.
  const offsets: [number, number][] = [], reach = Math.floor(radius);
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) if (dx * dx + dy * dy <= radius * radius) offsets.push([dx, dy]);
  offsets.sort((p, q) => p[0] ** 2 + p[1] ** 2 - q[0] ** 2 - q[1] ** 2);
  const ox = Int32Array.from(offsets, (o) => o[0]), oy = Int32Array.from(offsets, (o) => o[1]), step = Int32Array.from(offsets, (o) => o[1] * width + o[0]);
  const similar = (pr: number, pg: number, pb: number, qr: number, qg: number, qb: number) => {
    if (Math.max(Math.abs(pr - qr), Math.abs(pg - qg), Math.abs(pb - qb)) <= MATCH.color) return true;
    const qq = qr * qr + qg * qg + qb * qb, t = Math.min(1, Math.max(0, (pr * qr + pg * qg + pb * qb) / qq));
    return Math.max(Math.abs(pr - t * qr), Math.abs(pg - t * qg), Math.abs(pb - t * qb)) <= MATCH.blend;
  };
  const near = (p: Ink, q: Ink, k: number, x: number, y: number) => {
    const pr = p.r[k]!, pg = p.g[k]!, pb = p.b[k]!, inside = x >= reach && y >= reach && x < width - reach && y < height - reach;
    for (let o = 0; o < step.length; o++) {
      if (!inside) { const u = x + ox[o]!, v = y + oy[o]!; if (u < 0 || v < 0 || u >= width || v >= height) continue; }
      const j = k + step[o]!;
      if (q.on[j] && similar(pr, pg, pb, q.r[j]!, q.g[j]!, q.b[j]!)) return true;
    }
    return false;
  };
  // 0 background, 1 matched, 2 missing, 3 extra, 4 both, 5 allowed
  const state = new Uint8Array(n);
  let sourceInk = 0, designInk = 0, missing = 0, extra = 0;
  for (let y = 0, k = 0; y < height; y++) for (let x = 0; x < width; x++, k++) {
    if (inkA.on[k]) {
      if (allowed[k] === 2) state[k] = 5;
      else { sourceInk++; if (near(inkA, inkB, k, x, y)) state[k] = 1; else { state[k] = 2; missing++; } }
    }
    if (inkB.on[k]) {
      if (allowed[k]) { if (!state[k]) state[k] = 5; }
      else { designInk++; if (near(inkB, inkA, k, x, y)) { if (!state[k]) state[k] = 1; } else { state[k] = state[k] === 2 ? 4 : 3; extra++; } }
    }
  }
  // Unmatched pixels grouped by cell; neighbouring cells form one patch.
  const cell = Math.max(1, Math.round(MATCH.cell * scale)), cols = Math.ceil(width / cell), rows = Math.ceil(height / cell);
  const cellPixels = new Int32Array(cols * rows), box = new Int32Array(cols * rows * 4);
  for (let y = 0, k = 0; y < height; y++) for (let x = 0; x < width; x++, k++) {
    if (state[k]! < 2 || state[k]! > 4) continue;
    const c = Math.floor(y / cell) * cols + Math.floor(x / cell);
    if (!cellPixels[c]!++) box.set([x, y, x, y], c * 4);
    else { box[c * 4] = Math.min(box[c * 4]!, x); box[c * 4 + 2] = Math.max(box[c * 4 + 2]!, x); box[c * 4 + 3] = y; }
  }
  const patches: Match["patches"] = [], seen = new Uint8Array(cols * rows);
  for (let start = 0; start < cols * rows; start++) {
    if (!cellPixels[start] || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let pixels = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    while (queue.length) {
      const c = queue.pop()!, cx = c % cols, cy = Math.floor(c / cols);
      pixels += cellPixels[c]!; x0 = Math.min(x0, box[c * 4]!); y0 = Math.min(y0, box[c * 4 + 1]!); x1 = Math.max(x1, box[c * 4 + 2]!); y1 = Math.max(y1, box[c * 4 + 3]!);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const u = cx + dx, v = cy + dy, k = v * cols + u;
        if (u >= 0 && v >= 0 && u < cols && v < rows && cellPixels[k] && !seen[k]) { seen[k] = 1; queue.push(k); }
      }
    }
    patches.push({ x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1, pixels });
  }
  patches.sort((p, q) => q.pixels - p.pixels);
  // Matched ink is a light grey of its own tone, so text on a shaded area stays legible.
  const diff = new PNG({ width, height }), palette = [[255, 255, 255], [0, 0, 0], [230, 0, 0], [0, 70, 230], [150, 0, 190], [205, 220, 245]];
  for (let k = 0; k < n; k++) {
    const s = state[k]!, img = inkA.on[k] ? a : b, grey = 255 - Math.round((255 - (img[0][k]! * 0.3 + img[1][k]! * 0.59 + img[2][k]! * 0.11)) * 0.4);
    const [r, g, bl] = s === 1 ? [grey, grey, grey] : palette[s]!;
    diff.data[k * 4] = r!; diff.data[k * 4 + 1] = g!; diff.data[k * 4 + 2] = bl!; diff.data[k * 4 + 3] = 255;
  }
  return { missing: missing / Math.max(1, sourceInk), extra: extra / Math.max(1, designInk), largest: patches[0]?.pixels ?? 0, patches: patches.slice(0, 5), diff };
}
// Whether a comparison passes, with the limits scaled to the rendering's DPI / 144.
export const matchPasses = (m: Match, scale = 1, limits: MatchLimits = MATCH) => m.missing <= limits.maxUnmatched && m.extra <= limits.maxUnmatched && m.largest <= limits.maxPatch * scale * scale;
