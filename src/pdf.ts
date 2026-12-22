// Reading PDFs with pdf.js: page geometry, text, positioned words, vector shapes,
// images, annotations and tables. Every position is in PDF points on the page as
// displayed (its /Rotate and crop box applied), origin top left, y down; that is
// the page preview's pixel grid divided by dpi / 72.
import { join } from "node:path";
import { PNG } from "pngjs";
import type * as PdfJs from "pdfjs-dist/legacy/build/pdf.mjs";
import { ToolError } from "./process.js";

type Lib = typeof PdfJs;
export type Pdf = PdfJs.PDFDocumentProxy;
export type Page = PdfJs.PDFPageProxy;
type Matrix = [number, number, number, number, number, number];
let lib: Promise<Lib> | undefined;
// pdf.js parses in this process: its worker module is registered as the "fake
// worker", so the single-file server bundle needs no worker file or thread. Loaded
// on first use, so a server that never reads a PDF never parses pdf.js.
function pdfjs(): Promise<Lib> {
  return lib ??= (async () => {
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    return import("pdfjs-dist/legacy/build/pdf.mjs");
  })();
}
// Larger images are left out by pdf.js rather than decoded (a 600 dpi A4 scan is 35 MP).
const MAX_IMAGE_PIXELS = 50_000_000;
export class PasswordRequired extends ToolError {}
export const NEEDS_PASSWORD = "This file is protected by a password needed to open it. Ask the user for the password, then call open_source again with it as the file's password. Never guess or try passwords.";
export async function loadPdf(data: Uint8Array, dataDir: string): Promise<Pdf> {
  const { getDocument } = await pdfjs();
  // pdf.js refuses these folders unless they end in "/" (even on Windows, where
  // Node's file system reads "C:\...\cmaps/name.bcmap" all the same).
  const dir = (name: string) => `${join(dataDir, name)}/`;
  // No scripting or XFA; fonts, CMaps and decoders come from local files only.
  const task = getDocument({
    data, cMapUrl: dir("cmaps"), standardFontDataUrl: dir("standard_fonts"), wasmUrl: dir("wasm"), iccUrl: dir("iccs"),
    enableXfa: false, fontExtraProperties: true, maxImageSize: MAX_IMAGE_PIXELS, verbosity: 0,
  });
  try { return await task.promise; } catch (e) {
    await task.destroy().catch(() => undefined);
    const name = (e as { name?: string }).name;
    if (name === "PasswordException") throw new PasswordRequired(NEEDS_PASSWORD);
    throw new ToolError(`pdf.js cannot read this PDF (${name === "InvalidPDFException" ? "invalid or damaged PDF structure" : String((e as Error).message ?? e).slice(0, 200)}).`);
  }
}

export interface PdfMetadata {
  title: string | null; author: string | null; subject: string | null; keywords: string | null; creator: string | null; producer: string | null;
  created: string | null; modified: string | null; pdf_version: string | null;
}
export async function pdfMetadata(doc: Pdf) {
  const { PDFDateString } = await pdfjs();
  const { info } = await doc.getMetadata() as { info: Record<string, unknown> };
  const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : null;
  const date = (v: unknown) => { const d = typeof v === "string" ? PDFDateString.toDateObject(v) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };
  const metadata: PdfMetadata = {
    title: text(info.Title), author: text(info.Author), subject: text(info.Subject), keywords: text(info.Keywords), creator: text(info.Creator), producer: text(info.Producer),
    created: date(info.CreationDate), modified: date(info.ModDate), pdf_version: text(info.PDFFormatVersion),
  };
  return { metadata, encrypted: !!info.EncryptFilterName, has_form_fields: !!info.IsAcroFormPresent || !!info.IsXFAPresent };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
// Row-vector convention, as in PDF: apply m, then n.
const mul = (m: readonly number[], n: readonly number[]): Matrix => [
  m[0]! * n[0]! + m[1]! * n[2]!, m[0]! * n[1]! + m[1]! * n[3]!, m[2]! * n[0]! + m[3]! * n[2]!, m[2]! * n[1]! + m[3]! * n[3]!,
  m[4]! * n[0]! + m[5]! * n[2]! + n[4]!, m[4]! * n[1]! + m[5]! * n[3]! + n[5]!,
];
const at = (m: readonly number[], x: number, y: number): [number, number] => [x * m[0]! + y * m[2]! + m[4]!, x * m[1]! + y * m[3]! + m[5]!];
const viewport = (page: Page) => page.getViewport({ scale: 1 });
const box = (points: [number, number][]) => {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};
export function pageInfo(page: Page) {
  const v = viewport(page);
  return { page: page.pageNumber, width_pt: r2(v.width), height_pt: r2(v.height), rotation: page.rotate };
}

// Text runs as pdf.js extracts them, in content order: the PDF's own reading order.
export interface Run { str: string; x: number; y: number; width: number; size: number; eol: boolean }
export async function textRuns(page: Page): Promise<Run[]> {
  const vp = viewport(page).transform, content = await page.getTextContent();
  return content.items.flatMap((item) => {
    if (!("str" in item)) return [];
    const m = mul(item.transform, vp);
    return [{ str: item.str, x: m[4], y: m[5], width: item.width, size: Math.hypot(m[2], m[3]), eol: item.hasEOL }];
  });
}
export const charCount = (runs: Run[]) => runs.reduce((n, r) => n + r.str.replace(/\s/g, "").length, 0);
// Plain text in reading order: a new line where pdf.js marks one or the baseline
// moves, a space where runs are visibly apart.
export function plainText(runs: Run[]): string {
  let out = "", prev: Run | undefined;
  for (const run of runs) {
    if (prev && run.str && out && !out.endsWith("\n")) {
      if (Math.abs(run.y - prev.y) > 0.5 * Math.max(1, Math.min(run.size, prev.size))) out += "\n";
      else if (run.x - (prev.x + prev.width) > 0.15 * run.size && !/\s$/.test(out) && !/^\s/.test(run.str)) out += " ";
    }
    out += run.str;
    if (run.eol && !out.endsWith("\n")) out += "\n";
    if (run.str) prev = run;
  }
  return out.replace(/[ \t]+\n/g, "\n").trim();
}
// Text placed on a character grid, like pdftotext -layout: columns stay aligned
// and wide vertical gaps become blank lines. Positions are relative to the
// leftmost text on the page.
export function layoutText(runs: Run[]): string {
  const items = runs.filter((r) => r.str.trim() && r.size > 0);
  if (!items.length) return "";
  const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
  const sizes = items.map((r) => r.size), perChar = items.filter((r) => r.str.length >= 2).map((r) => r.width / r.str.length);
  const cell = Math.max(1, perChar.length ? median(perChar) : median(sizes) * 0.5), left = Math.min(...items.map((r) => r.x));
  const lines: { y: number; size: number; runs: Run[] }[] = [];
  for (const run of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && Math.abs(run.y - line.y) <= 0.5 * Math.min(line.size, run.size)) line.runs.push(run);
    else lines.push({ y: run.y, size: run.size, runs: [run] });
  }
  const gaps = lines.slice(1).map((line, i) => line.y - lines[i]!.y), pitch = gaps.length ? Math.max(median([...gaps]), 1) : 1;
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (i > 0) for (let n = Math.min(2, Math.round((line.y - lines[i - 1]!.y) / pitch) - 1); n > 0; n--) out.push("");
    let text = "", end = -Infinity;
    for (const run of line.runs.sort((a, b) => a.x - b.x)) {
      const column = Math.round((run.x - left) / cell), str = run.str.trim();
      if (column > text.length) text += " ".repeat(column - text.length);
      else if (text && !text.endsWith(" ") && run.x - end > 0.1 * run.size) text += " ";
      text += str; end = run.x + run.width;
    }
    out.push(text.trimEnd());
  });
  return out.join("\n");
}

export interface FontInfo { bold: boolean; italic: boolean; ascent: number; descent: number; serif?: true; monospace?: true }
export interface Word {
  text: string; x: number; y: number; width: number; height: number; baseline: number; size: number;
  font: string; bold?: true; italic?: true; color: string | null; angle?: number; invisible?: true;
  field?: true; // drawn by a form field (its value, border or background), not the page
  origin?: [x: number, y: number]; // where a turned word's baseline starts (its box is the turned glyphs' bounds)
  length?: number; // with metrics, for a turned word: from its origin to where its baseline ends
}
export interface Shape {
  kind: "line" | "rect" | "path"; x: number; y: number; width: number; height: number;
  x1?: number; y1?: number; x2?: number; y2?: number; d?: string;
  stroke: string | null; fill: string | null; stroke_width?: number; dash?: number[]; even_odd?: true; opacity?: number;
  field?: true;
}
export interface PlacedImage { x: number; y: number; width: number; height: number; ref: unknown; mask: string | null; field?: true }
export interface Graphics { words: Word[]; shapes: Shape[]; segments: Segment[]; images: PlacedImage[]; fonts: Record<string, FontInfo> }
// A straight painted edge, the raw material of ruled tables.
export type Segment = [x1: number, y1: number, x2: number, y2: number];
interface FontObject { name?: string; loadedName?: string; bold?: boolean; italic?: boolean; black?: boolean; ascent?: number; descent?: number; fontMatrix?: number[]; isSerifFont?: boolean; isMonospace?: boolean }
interface Glyph { text: string; ox: number; oy: number; ex: number; ey: number; corners: [number, number][]; size: number; font: string; color: string | null; angle: number; invisible: boolean; field: boolean }
interface State {
  field: boolean; // inside a form field's appearance
  ctm: Matrix; fill: string | null; stroke: string | null; lineWidth: number; dash: number[]; fillAlpha: number; strokeAlpha: number;
  font?: FontObject; fontName: string; fontSize: number; direction: number; charSpacing: number; wordSpacing: number; hScale: number; leading: number; rise: number; mode: number;
  tm: Matrix; x: number; y: number; lineX: number; lineY: number;
}
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
// pdf.js passes matrices and dash arrays as plain or typed arrays.
const list = (v: unknown): number[] | null => v && typeof v === "object" && "length" in v ? Array.from(v as ArrayLike<number>) : null;
const color = (args: unknown[]) => typeof args[0] === "string" ? args[0] : Array.isArray(args) && args.length >= 3 ? `#${args.slice(0, 3).map((v) => Math.round(Number(v)).toString(16).padStart(2, "0")).join("")}` : null;
// Interpret the page's operator list the way pdf.js's canvas renderer does,
// tracking the transform, colors and text state, to place every glyph, painted
// path and image on the page, marking what form fields draw. metrics adds what
// laying the page out again needs: turned words' lengths and long paths' data.
export async function pageGraphics(page: Page, metrics = false): Promise<Graphics> {
  const { OPS } = await pdfjs();
  const vp = viewport(page).transform as Matrix, operators = await page.getOperatorList();
  const widgets = new Set(operators.fnArray.includes(OPS.beginAnnotation) ? (await page.getAnnotations() as { id: string; subtype: string }[]).filter((a) => a.subtype === "Widget").map((a) => String(a.id)) : []);
  const glyphs: Glyph[] = [], shapes: Shape[] = [], segments: Segment[] = [], images: PlacedImage[] = [], fonts: Record<string, FontInfo> = {};
  const stack: State[] = [];
  const initial = (ctm: Matrix, field = false): State => ({ field, ctm, fill: "#000000", stroke: "#000000", lineWidth: 1, dash: [], fillAlpha: 1, strokeAlpha: 1, fontName: "", fontSize: 0, direction: 1, charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0, mode: 0, tm: IDENTITY, x: 0, y: 0, lineX: 0, lineY: 0 });
  let s = initial(IDENTITY);
  const moveText = (x: number, y: number) => { s.x = s.lineX += x; s.y = s.lineY += y; };
  const unitSquare = (m: Matrix) => box([at(m, 0, 0), at(m, 1, 0), at(m, 0, 1), at(m, 1, 1)]);
  const place = (ref: unknown, mask: boolean, m = mul(s.ctm, vp)) => images.push({ ...unitSquare(m), ref, mask: mask ? s.fill ?? "#000000" : null, ...s.field ? { field: true as const } : {} });
  for (let i = 0; i < operators.fnArray.length; i++) {
    const fn = operators.fnArray[i], args = (operators.argsArray[i] ?? []) as unknown[];
    switch (fn) {
      case OPS.save: stack.push({ ...s }); break;
      case OPS.restore: case OPS.paintFormXObjectEnd: s = stack.pop() ?? s; break;
      case OPS.paintFormXObjectBegin: stack.push({ ...s }); if (list(args[0])?.length === 6) s.ctm = mul(list(args[0])!, s.ctm); break;
      case OPS.transform: s.ctm = mul(args as number[], s.ctm); break;
      // An annotation's appearance (a filled-in field, a stamp) starts from the
      // page's default state, mapped onto its rectangle: its matrix, then the fit.
      case OPS.beginAnnotation: stack.push({ ...s }); s = initial(mul(list(args[3]) ?? IDENTITY, list(args[2]) ?? IDENTITY), widgets.has(String(args[0]))); break;
      case OPS.endAnnotation: s = stack.pop() ?? s; break;
      case OPS.setFillRGBColor: s.fill = color(args); break;
      case OPS.setStrokeRGBColor: s.stroke = color(args); break;
      case OPS.setFillColorN: s.fill = "pattern"; break;
      case OPS.setStrokeColorN: s.stroke = "pattern"; break;
      case OPS.setLineWidth: s.lineWidth = Number(args[0]); break;
      case OPS.setDash: s.dash = list(args[0]) ?? []; break;
      case OPS.setGState:
        for (const [key, value] of (args[0] ?? []) as [string, unknown][]) {
          if (key === "LW") s.lineWidth = Number(value);
          else if (key === "D" && Array.isArray(value)) s.dash = list(value[0]) ?? [];
          else if (key === "CA") s.strokeAlpha = Number(value);
          else if (key === "ca") s.fillAlpha = Number(value);
        }
        break;
      case OPS.beginText: s.tm = IDENTITY; s.x = s.y = s.lineX = s.lineY = 0; break;
      case OPS.setTextMatrix: s.tm = (list(args[0]) ?? args) as Matrix; s.x = s.y = s.lineX = s.lineY = 0; break;
      case OPS.moveText: moveText(Number(args[0]), Number(args[1])); break;
      case OPS.setLeadingMoveText: s.leading = Number(args[1]); moveText(Number(args[0]), Number(args[1])); break;
      case OPS.setLeading: s.leading = -Number(args[0]); break;
      case OPS.nextLine: moveText(0, s.leading); break;
      case OPS.setCharSpacing: s.charSpacing = Number(args[0]); break;
      case OPS.setWordSpacing: s.wordSpacing = Number(args[0]); break;
      case OPS.setHScale: s.hScale = Number(args[0]) / 100; break;
      case OPS.setTextRise: s.rise = Number(args[0]); break;
      case OPS.setTextRenderingMode: s.mode = Number(args[0]); break;
      case OPS.setFont: {
        let font: FontObject | undefined;
        try { font = page.commonObjs.get(String(args[0])) as FontObject; } catch { font = undefined; }
        const size = Number(args[1]);
        s.font = font; s.fontSize = Math.abs(size); s.direction = size < 0 ? -1 : 1;
        if (font) {
          s.fontName = (font.name ?? font.loadedName ?? "unknown").replace(/^[A-Z]{6}\+/, "");
          const unit = (v: number | undefined, fallback: number) => typeof v === "number" && Number.isFinite(v) && v !== 0 ? (Math.abs(v) > 3 ? v / 1000 : v) : fallback;
          fonts[s.fontName] ??= {
            bold: !!(font.bold || font.black) || /bold|black|heavy|semibold|demi/i.test(s.fontName), italic: !!font.italic || /italic|oblique/i.test(s.fontName),
            ascent: r2(unit(font.ascent, 0.8)), descent: r2(unit(font.descent, -0.2)), ...font.isSerifFont ? { serif: true as const } : {}, ...font.isMonospace ? { monospace: true as const } : {},
          };
        }
        break;
      }
      case OPS.showText: {
        const font = s.font, info = fonts[s.fontName];
        if (!font || !info || s.fontSize === 0) break;
        const advanceScale = s.fontSize * (font.fontMatrix?.[0] ?? 0.001), th = s.hScale * s.direction;
        const m = mul(mul(s.tm, s.ctm), vp), size = s.fontSize * Math.hypot(m[2], m[3]), angle = Math.atan2(m[1], m[0]) * 180 / Math.PI;
        const low = s.y + s.rise + info.descent * s.fontSize, high = s.y + s.rise + info.ascent * s.fontSize;
        const glyphColor = s.mode % 4 === 1 ? s.stroke : s.fill, invisible = s.mode % 4 === 3;
        let x = 0;
        for (const glyph of (args[0] ?? []) as ({ unicode: string; width: number; isSpace: boolean } | number)[]) {
          if (typeof glyph === "number") { x -= glyph * s.fontSize / 1000; continue; }
          const advance = glyph.width * advanceScale, x0 = s.x + x * th, x1 = s.x + (x + advance) * th;
          const [ox, oy] = at(m, x0, s.y + s.rise), [ex, ey] = at(m, x1, s.y + s.rise);
          glyphs.push({ text: glyph.unicode ?? "", ox, oy, ex, ey, corners: [at(m, x0, low), at(m, x1, low), at(m, x0, high), at(m, x1, high)], size, font: s.fontName, color: glyphColor, angle, invisible, field: s.field });
          x += advance + ((glyph.isSpace ? s.wordSpacing : 0) + s.charSpacing) * s.direction;
        }
        s.x += x * th;
        break;
      }
      case OPS.constructPath: {
        const paint = Number(args[0]);
        const fill = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(paint);
        const stroke = [OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(paint);
        if (!fill && !stroke) break; // clipping paths paint nothing
        const data = (args[1] as ArrayLike<number>[] | undefined)?.[0];
        if (!data) break;
        const m = mul(s.ctm, vp), shape = pathShape(data, m, [OPS.closeStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(paint), metrics);
        if (!shape) break;
        const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])); // line widths scale with the transform's area
        const alpha = Math.min(fill ? s.fillAlpha : 1, stroke ? s.strokeAlpha : 1);
        shapes.push({
          ...shape.shape, stroke: stroke ? s.stroke : null, fill: fill ? s.fill : null,
          ...stroke ? { stroke_width: r2(s.lineWidth * scale) } : {}, ...stroke && s.dash.length ? { dash: s.dash.map((v) => r2(v * scale)) } : {},
          ...[OPS.eoFill, OPS.eoFillStroke, OPS.closeEOFillStroke].includes(paint) ? { even_odd: true as const } : {}, ...alpha < 1 ? { opacity: r2(alpha) } : {}, ...s.field ? { field: true as const } : {},
        });
        segments.push(...shape.segments);
        break;
      }
      // pdf.js turns a 1x1 stencil mask into this: a filled unit square.
      case OPS.paintSolidColorImageMask: {
        const b = unitSquare(mul(s.ctm, vp));
        shapes.push({ kind: "rect", x: r2(b.x), y: r2(b.y), width: r2(b.width), height: r2(b.height), stroke: null, fill: s.fill, ...s.field ? { field: true as const } : {} });
        segments.push([b.x, b.y, b.x + b.width, b.y], [b.x, b.y + b.height, b.x + b.width, b.y + b.height], [b.x, b.y, b.x, b.y + b.height], [b.x + b.width, b.y, b.x + b.width, b.y + b.height]);
        break;
      }
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: place(args[0], false); break;
      case OPS.paintImageMaskXObject: place(args[0], true); break;
      case OPS.paintImageXObjectRepeat: {
        const [ref, sx, sy, positions] = args as [unknown, number, number, number[]];
        for (let k = 0; k + 1 < (positions?.length ?? 0); k += 2) place(ref, false, mul(mul([sx, 0, 0, sy, positions[k]!, positions[k + 1]!], s.ctm), vp));
        break;
      }
      case OPS.paintImageMaskXObjectGroup:
        for (const image of (args[0] ?? []) as { transform?: number[] }[]) place(image, true, mul(mul(image.transform ?? IDENTITY, s.ctm), vp));
        break;
    }
  }
  return { words: words(glyphs, metrics), shapes, segments, images, fonts };
}
// One painted path: a line, an axis-aligned rectangle or a general path (SVG path
// data in page coordinates; long data only when whole is set), plus its straight segments.
function pathShape(data: ArrayLike<number>, m: Matrix, close: boolean, whole = false) {
  const parts: string[] = [], points: [number, number][] = [], segments: Segment[] = [], subpaths: [number, number][][] = [];
  let current: [number, number][] = [], curved = false;
  const p = (k: number) => at(m, data[k]!, data[k + 1]!);
  const fmt = (pt: [number, number]) => `${r2(pt[0])} ${r2(pt[1])}`;
  const closePath = () => { if (current.length > 1) segments.push([...current.at(-1)!, ...current[0]!]); parts.push("Z"); };
  for (let k = 0; k < data.length;) {
    const op = data[k++];
    if (op === 0) { current = [p(k)]; subpaths.push(current); points.push(current[0]!); parts.push(`M ${fmt(current[0]!)}`); k += 2; }
    else if (op === 1) { const pt = p(k); if (current.length) segments.push([...current.at(-1)!, ...pt]); current.push(pt); points.push(pt); parts.push(`L ${fmt(pt)}`); k += 2; }
    else if (op === 2) { const pts = [p(k), p(k + 2), p(k + 4)]; current.push(pts[2]!); points.push(...pts); parts.push(`C ${pts.map(fmt).join(" ")}`); curved = true; k += 6; }
    else if (op === 3) { const pts = [p(k), p(k + 2)]; current.push(pts[1]!); points.push(...pts); parts.push(`Q ${pts.map(fmt).join(" ")}`); curved = true; k += 4; }
    else if (op === 4) closePath();
    else break;
  }
  if (close && parts.at(-1) !== "Z") closePath();
  if (!points.length) return null;
  const b = box(points), bounds = { x: r2(b.x), y: r2(b.y), width: r2(b.width), height: r2(b.height) };
  const only = subpaths.length === 1 ? subpaths[0]! : null;
  if (only && !curved && only.length === 2 && parts.at(-1) !== "Z") return { shape: { kind: "line" as const, ...bounds, x1: r2(only[0]![0]), y1: r2(only[0]![1]), x2: r2(only[1]![0]), y2: r2(only[1]![1]) }, segments };
  const corners = only && !curved ? (only.length === 5 && Math.hypot(only[4]![0] - only[0]![0], only[4]![1] - only[0]![1]) < 0.01 ? only.slice(0, 4) : only) : null;
  if (corners?.length === 4 && corners.every((c, k) => { const n = corners[(k + 1) % 4]!; return Math.abs(c[0] - n[0]) < 0.01 || Math.abs(c[1] - n[1]) < 0.01; })) return { shape: { kind: "rect" as const, ...bounds }, segments };
  const d = parts.join(" ");
  return { shape: { kind: "path" as const, ...bounds, ...whole || d.length <= 4000 ? { d } : {} }, segments };
}
// Glyphs join into a word while their style matches and each starts where the
// last ended; whitespace and gaps end words. A word whose style changes part way
// through arrives as adjacent pieces.
function words(glyphs: Glyph[], metrics = false): Word[] {
  const out: { word: Word; glyph: Glyph; corners: [number, number][] }[] = [];
  let current: (typeof out)[number] | undefined;
  for (const g of glyphs) {
    if (!g.text.trim()) { current = undefined; continue; }
    const prev = current?.glyph;
    // Distance from the last glyph's end along and across the baseline; kerning may overlap.
    const a = g.angle * Math.PI / 180, dx = prev ? g.ox - prev.ex : 0, dy = prev ? g.oy - prev.ey : 0;
    const along = dx * Math.cos(a) + dy * Math.sin(a), across = Math.abs(dy * Math.cos(a) - dx * Math.sin(a));
    if (current && prev && prev.font === g.font && Math.abs(prev.size - g.size) < 0.01 && prev.color === g.color && prev.invisible === g.invisible && prev.field === g.field && Math.abs(prev.angle - g.angle) < 0.5
      && along > -0.5 * g.size && along < 0.15 * g.size && across < 0.2 * g.size) {
      current.word.text += g.text; current.glyph = g; current.corners.push(...g.corners);
      continue;
    }
    current = { word: { text: g.text, x: 0, y: 0, width: 0, height: 0, baseline: r2(g.oy), size: r2(g.size), font: g.font, color: g.color, ...Math.abs(g.angle) > 0.5 ? { angle: r2(g.angle), origin: [r2(g.ox), r2(g.oy)] as [number, number] } : {}, ...g.invisible ? { invisible: true as const } : {}, ...g.field ? { field: true as const } : {} }, glyph: g, corners: [...g.corners] };
    out.push(current);
  }
  return out.map(({ word, glyph, corners }) => {
    const b = box(corners), length = word.origin && metrics ? { length: r2(Math.hypot(glyph.ex - word.origin[0], glyph.ey - word.origin[1])) } : {};
    return { ...word, text: word.text.replace(/[ﬀ-ﬆ]/g, (c) => c.normalize("NFKC")), x: r2(b.x), y: r2(b.y), width: r2(b.width), height: r2(b.height), ...length };
  });
}
export function styleWords(words: Word[], fonts: Record<string, FontInfo>): Word[] {
  return words.map((w) => ({ ...w, ...fonts[w.font]?.bold ? { bold: true as const } : {}, ...fonts[w.font]?.italic ? { italic: true as const } : {} }));
}

// An image's pixels as PNG; a stencil mask is painted in its fill color on transparency.
export async function imagePng(page: Page, image: PlacedImage): Promise<{ png: Buffer; width: number; height: number } | null> {
  type Data = { width: number; height: number; kind?: number; data?: Uint8Array | Uint8ClampedArray | string };
  const resolve = (ref: string) => new Promise<Data | null>((done) => {
    const objs = ref.startsWith("g_") ? page.commonObjs : page.objs, timer = setTimeout(() => done(null), 10000);
    objs.get(ref, (value: unknown) => { clearTimeout(timer); done(value as Data); });
  });
  let img = (typeof image.ref === "string" ? await resolve(image.ref) : image.ref) as Data | null;
  if (img && typeof img.data === "string") img = { ...img, ...await resolve(img.data) };
  if (!img?.data || typeof img.data === "string" || !(img.width > 0 && img.height > 0)) return null;
  const { width, height } = img, src = img.data, out = new PNG({ width, height }), rowBytes = (width + 7) >> 3;
  const bit = (x: number, y: number) => (src[y * rowBytes + (x >> 3)]! >> (7 - (x & 7))) & 1;
  if (image.mask) {
    const rgb = /^#[0-9a-f]{6}$/i.test(image.mask) ? [1, 3, 5].map((k) => parseInt(image.mask!.slice(k, k + 2), 16)) : [0, 0, 0];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out.data.set([...rgb, bit(x, y) ? 0 : 255], (y * width + x) * 4);
  } else if (img.kind === 1) {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const v = bit(x, y) ? 255 : 0; out.data.set([v, v, v, 255], (y * width + x) * 4); }
  } else if (img.kind === 2) {
    for (let k = 0, n = width * height; k < n; k++) out.data.set([src[k * 3]!, src[k * 3 + 1]!, src[k * 3 + 2]!, 255], k * 4);
  } else if (img.kind === 3) out.data.set(src.subarray(0, width * height * 4));
  else return null;
  return { png: PNG.sync.write(out), width, height };
}

export interface Annotation { type: string; x: number; y: number; width: number; height: number; url?: string; page?: number; contents?: string; author?: string; field_name?: string; field_type?: string }
export async function pageAnnotations(doc: Pdf, page: Page): Promise<Annotation[]> {
  const vp = viewport(page).transform, text = (v: unknown) => typeof v === "string" && v.trim() ? v.slice(0, 2000) : undefined;
  const target = async (dest: unknown): Promise<number | undefined> => {
    try {
      const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
      const ref = Array.isArray(explicit) ? explicit[0] : undefined;
      return ref && typeof ref === "object" ? await doc.getPageIndex(ref as { num: number; gen: number }) + 1 : Number.isInteger(ref) ? (ref as number) + 1 : undefined;
    } catch { return undefined; }
  };
  return Promise.all((await page.getAnnotations()).map(async (a: Record<string, any>) => {
    const [x1, y1, x2, y2] = (a.rect ?? [0, 0, 0, 0]) as number[], b = box([at(vp, x1!, y1!), at(vp, x2!, y2!)]);
    const url = text(a.url ?? a.unsafeUrl), page = a.dest ? await target(a.dest) : undefined;
    return {
      type: String(a.subtype ?? "Unknown"), x: r2(b.x), y: r2(b.y), width: r2(b.width), height: r2(b.height),
      ...url ? { url } : {}, ...page ? { page } : {}, ...text(a.contentsObj?.str) ? { contents: text(a.contentsObj.str) } : {}, ...text(a.titleObj?.str) ? { author: text(a.titleObj.str) } : {},
      ...text(a.fieldName) ? { field_name: text(a.fieldName) } : {}, ...text(a.fieldType) ? { field_type: text(a.fieldType) } : {},
    };
  }));
}

// Tables. Ruled tables come from the painted edges: snapped into horizontal and
// vertical rules, crossed into intersections, then into the smallest closed cells
// (the approach of pdfplumber's lines strategy). Pages without rules fall back to
// text aligned in columns over at least three rows.
export interface Table {
  method: "ruled" | "aligned"; x: number; y: number; width: number; height: number;
  column_bounds: number[]; row_bounds: number[]; rows: string[][];
  spans?: { row: number; column: number; rows: number; columns: number }[];
}
const TOLERANCE = 3, ROUNDED = 12;
export function detectTables(words: Word[], segments: Segment[]): Table[] {
  const ruled = ruledTables(words, segments);
  const inside = (w: Word, t: Table) => w.x + w.width / 2 >= t.x && w.x + w.width / 2 <= t.x + t.width && w.y + w.height / 2 >= t.y && w.y + w.height / 2 <= t.y + t.height;
  return [...ruled, ...alignedTables(words.filter((w) => !ruled.some((t) => inside(w, t))))].sort((a, b) => a.y - b.y || a.x - b.x);
}
interface Edge { at: number; from: number; to: number }
function snapEdges(edges: Edge[]): Edge[] {
  const sorted = [...edges].sort((a, b) => a.at - b.at), groups: Edge[][] = [];
  for (const e of sorted) { const g = groups.at(-1); if (g && e.at - g[0]!.at <= TOLERANCE) g.push(e); else groups.push([e]); }
  const merged: Edge[] = [];
  for (const g of groups) {
    const at = g.reduce((n, e) => n + e.at, 0) / g.length;
    for (const e of [...g].sort((a, b) => a.from - b.from)) {
      const last = merged.at(-1);
      if (last && last.at === at && e.from <= last.to + TOLERANCE) last.to = Math.max(last.to, e.to);
      else merged.push({ at, from: e.from, to: e.to });
    }
  }
  return merged;
}
function ruledTables(words: Word[], segments: Segment[]): Table[] {
  const h: Edge[] = [], v: Edge[] = [];
  for (const [x1, y1, x2, y2] of segments) {
    if (Math.abs(y1 - y2) < 0.5 && Math.abs(x1 - x2) >= 2) h.push({ at: (y1 + y2) / 2, from: Math.min(x1, x2), to: Math.max(x1, x2) });
    else if (Math.abs(x1 - x2) < 0.5 && Math.abs(y1 - y2) >= 2) v.push({ at: (x1 + x2) / 2, from: Math.min(y1, y2), to: Math.max(y1, y2) });
  }
  if (h.length > 5000 || v.length > 5000) return []; // a drawing, not a table
  const hs = snapEdges(h), vs = snapEdges(v);
  // A rounded corner: a horizontal and a vertical rule that both stop short of
  // the point where they would meet (by up to its radius) reach it.
  const short = (at: number, from: number, to: number) => at >= from - ROUNDED && at < from ? "from" : at <= to + ROUNDED && at > to ? "to" : null;
  for (const he of hs) for (const ve of vs) {
    const end = short(ve.at, he.from, he.to), side = short(he.at, ve.from, ve.to);
    if (end && side) { he[end] = ve.at; ve[side] = he.at; }
  }
  // Intersections, keyed by position, with the rules through them.
  const points = new Map<string, { x: number; y: number; h: Set<number>; v: Set<number> }>();
  hs.forEach((he, hi) => vs.forEach((ve, vi) => {
    if (ve.at < he.from - TOLERANCE || ve.at > he.to + TOLERANCE || he.at < ve.from - TOLERANCE || he.at > ve.to + TOLERANCE) return;
    const key = `${ve.at},${he.at}`, p = points.get(key) ?? { x: ve.at, y: he.at, h: new Set<number>(), v: new Set<number>() };
    p.h.add(hi); p.v.add(vi); points.set(key, p);
  }));
  const shares = (a: Set<number>, b: Set<number>) => [...a].some((n) => b.has(n));
  const list = [...points.values()].sort((a, b) => a.y - b.y || a.x - b.x);
  const cells: [number, number, number, number][] = [];
  for (const p of list) {
    const below = list.filter((q) => q.x === p.x && q.y > p.y && shares(p.v, q.v));
    const right = list.filter((q) => q.y === p.y && q.x > p.x && shares(p.h, q.h));
    found: for (const b of below) for (const r of right) {
      const corner = points.get(`${r.x},${b.y}`);
      if (corner && shares(corner.h, b.h) && shares(corner.v, r.v)) { cells.push([p.x, p.y, r.x, b.y]); break found; }
    }
  }
  // Cells sharing a corner belong to one table.
  const parent = cells.map((_, i) => i), find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]!));
  const corners = new Map<string, number>();
  cells.forEach(([x0, y0, x1, y1], i) => { for (const key of [`${x0},${y0}`, `${x1},${y0}`, `${x0},${y1}`, `${x1},${y1}`]) { const j = corners.get(key); if (j === undefined) corners.set(key, i); else parent[find(i)] = find(j); } });
  const groups = new Map<number, typeof cells>();
  cells.forEach((c, i) => groups.set(find(i), [...groups.get(find(i)) ?? [], c]));
  const tables: Table[] = [];
  for (const group of groups.values()) {
    const xs = [...new Set(group.flatMap((c) => [c[0], c[2]]))].sort((a, b) => a - b), ys = [...new Set(group.flatMap((c) => [c[1], c[3]]))].sort((a, b) => a - b);
    if (xs.length < 3 || ys.length < 3) continue; // at least two rows and two columns
    const rows = Array.from({ length: ys.length - 1 }, () => Array<string>(xs.length - 1).fill("")), spans: NonNullable<Table["spans"]> = [];
    for (const [x0, y0, x1, y1] of group) {
      const column = xs.indexOf(x0), row = ys.indexOf(y0), columns = xs.indexOf(x1) - column, height = ys.indexOf(y1) - row;
      rows[row]![column] = cellText(words.filter((w) => { const cx = w.x + w.width / 2, cy = w.y + w.height / 2; return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1; }));
      if (columns > 1 || height > 1) spans.push({ row, column, rows: height, columns });
    }
    tables.push({ method: "ruled", x: r2(xs[0]!), y: r2(ys[0]!), width: r2(xs.at(-1)! - xs[0]!), height: r2(ys.at(-1)! - ys[0]!), column_bounds: xs.map(r2), row_bounds: ys.map(r2), rows, ...spans.length ? { spans } : {} });
  }
  return tables;
}
// Words in reading order: lines by baseline, left to right.
function lines(words: Word[]) {
  const out: Word[][] = [];
  for (const w of [...words].sort((a, b) => a.baseline - b.baseline || a.x - b.x)) {
    const line = out.at(-1);
    if (line && Math.abs(w.baseline - line[0]!.baseline) <= 0.4 * Math.min(w.size, line[0]!.size)) line.push(w); else out.push([w]);
  }
  return out.map((line) => line.sort((a, b) => a.x - b.x));
}
const cellText = (words: Word[]) => lines(words).map((line) => line.map((w) => w.text).join(" ")).join(" ").trim();
function alignedTables(words: Word[]): Table[] {
  type Piece = { x0: number; x1: number; words: Word[] };
  const rows = lines(words.filter((w) => !w.angle)).map((line) => {
    const segments: Piece[] = [];
    for (const w of line) {
      const last = segments.at(-1);
      if (last && w.x - last.x1 < 1.0 * w.size) { last.words.push(w); last.x1 = Math.max(last.x1, w.x + w.width); }
      else segments.push({ x0: w.x, x1: w.x + w.width, words: [w] });
    }
    return { y0: Math.min(...line.map((w) => w.y)), y1: Math.max(...line.map((w) => w.y + w.height)), size: line[0]!.size, segments };
  });
  const tables: Table[] = [];
  let run: typeof rows = [];
  const flush = () => {
    const table = run.length >= 3 ? alignedTable(run) : null;
    if (table) tables.push(table);
    run = [];
  };
  for (const row of rows) {
    const last = run.at(-1);
    if (row.segments.length >= 2 && (!last || row.y0 - last.y1 <= 1.5 * row.size)) run.push(row);
    else { flush(); if (row.segments.length >= 2) run.push(row); }
  }
  flush();
  return tables;
}
function alignedTable(rows: { y0: number; y1: number; segments: { x0: number; x1: number; words: Word[] }[] }[]): Table | null {
  // Columns are the bands where segments of different rows overlap horizontally.
  const bands: { x0: number; x1: number }[] = [];
  for (const s of rows.flatMap((r) => r.segments).sort((a, b) => a.x0 - b.x0)) {
    const last = bands.at(-1);
    if (last && s.x0 <= last.x1) last.x1 = Math.max(last.x1, s.x1); else bands.push({ x0: s.x0, x1: s.x1 });
  }
  if (bands.length < 2 || bands.length > 12) return null;
  const cells = rows.map((r) => {
    const cells = Array<string>(bands.length).fill("");
    for (const s of r.segments) {
      const k = bands.findIndex((b) => s.x0 >= b.x0 && s.x1 <= b.x1);
      if (cells[k]) return null; // two pieces of one row in one column: prose, not a table
      cells[k] = cellText(s.words);
    }
    return cells;
  });
  if (cells.some((c) => !c) || cells.filter((c) => c!.filter(Boolean).length >= 2).length < 3) return null;
  // Long cells are the lines of a multi-column page, not a table.
  const filled = cells.flatMap((c) => c!.filter(Boolean));
  if (filled.reduce((n, c) => n + c.length, 0) / filled.length > 35) return null;
  const x0 = bands[0]!.x0, x1 = bands.at(-1)!.x1, y0 = rows[0]!.y0, y1 = rows.at(-1)!.y1;
  const column_bounds = [x0, ...bands.slice(1).map((b, k) => (bands[k]!.x1 + b.x0) / 2), x1].map(r2);
  const row_bounds = [y0, ...rows.slice(1).map((r, k) => (rows[k]!.y1 + r.y0) / 2), y1].map(r2);
  return { method: "aligned", x: r2(x0), y: r2(y0), width: r2(x1 - x0), height: r2(y1 - y0), column_bounds, row_bounds, rows: cells as string[][] };
}
// RFC 4180 CSV. Cells that a spreadsheet would run as a formula get a leading
// apostrophe: table text comes from an untrusted document. Plain numbers keep
// their sign.
export function toCsv(rows: string[][]): string {
  const field = (cell: string) => {
    const safe = /^[=+@\t\r]/.test(cell) || (/^-/.test(cell) && !/^-[\d.,]+%?$/.test(cell)) ? `'${cell}` : cell;
    return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return rows.map((row) => row.map(field).join(",")).join("\r\n") + "\r\n";
}
