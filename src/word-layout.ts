// Editable Word pages rebuilt from PDF pages, for designs written in Typst. Word
// lays out nothing on its own: each block of lines is a text box anchored to the
// page, holding real paragraphs whose exact line spacing and indents put every
// baseline where the PDF has it, and whose character spacing puts every word at
// its PDF position: each space gets the spacing that reaches the next word, and
// a word Word sets wider or narrower than the PDF (Typst measures it on the
// installed font) spreads the difference over its characters. Ruled tables
// become Word tables; rules, rectangles and paths shapes behind the text; images
// pictures. The pages match as far as Word has the same fonts; the export checks
// each one by rendering it.
import { createHash } from "node:crypto";
import { detectTables, imagePng, loadPdf, pageGraphics, pageInfo, styleWords, type FontInfo, type Shape, type Table, type Word } from "./pdf.js";
import { quote } from "./typst.js";
import type { NativeBlock, NativePara, NativeTable } from "./wordcraft.js";

type Props = Record<string, unknown>;
// A PDF font as Word names it, with the advances Word will give a space and the
// page's words in it, in em (missing ones fall back to the PDF's widths).
export interface Face { family: string; bold: boolean; italic: boolean; space: number; widths?: Record<string, number> }
export type FaceName = Omit<Face, "space" | "widths">;
export interface LayoutImage { x: number; y: number; width: number; height: number; png: Buffer }
export interface LayoutPage {
  width: number; height: number; words: Word[]; shapes: Shape[]; images: LayoutImage[]; fonts: Record<string, FontInfo>; tables: Table[];
  undecoded: number; // images pdf.js could not decode
}
// structured: ruled tables as Word tables, lines grouped into paragraphs and
// shared text boxes; lines: one text box per line and every table as shapes and
// text, for pages the structured layout does not reproduce.
export type LayoutMode = "structured" | "lines";
// A page's blocks (its anchor paragraph first, then any tables), the text boxes'
// stories numbered from 1 on this page, pictures named by their content (so an
// image repeated on many pages is stored once), and notes on what Word cannot
// show as the PDF does.
export interface LaidOutPage { blocks: NativeBlock[]; parts: Record<string, { kind: string; blocks: NativeBlock[]; body?: Props }>; media: Record<string, string>; notes: string[]; boxes: number }

// What each page of a PDF shows, read with pdf.js.
export async function readLayout(bytes: Uint8Array, pdfjsData: string): Promise<LayoutPage[]> {
  const doc = await loadPdf(bytes, pdfjsData), pages: LayoutPage[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      try {
        const g = await pageGraphics(page, true), size = pageInfo(page), images: LayoutImage[] = [];
        let undecoded = 0;
        for (const image of g.images) {
          const decoded = await imagePng(page, image).catch(() => null);
          if (decoded) images.push({ x: image.x, y: image.y, width: image.width, height: image.height, png: decoded.png }); else undecoded++;
        }
        pages.push({ width: size.width_pt, height: size.height_pt, words: styleWords(g.words, g.fonts), shapes: g.shapes, images, fonts: g.fonts, tables: detectTables(g.words, g.segments), undecoded });
      } finally { page.cleanup(); }
    }
  } finally { await doc.loadingTask.destroy(); }
  return pages;
}
// The installed family a PDF font name (NotoSans-BoldItalic, ArialMT) belongs
// to: the one whose name without spaces is the name's family part, else the
// longest that starts it, else the family part with its words spaced out.
export function fontFamily(name: string, installed: string[]): string {
  const base = name.replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0]!, compact = (s: string) => s.replace(/[\s_-]/g, "").toLowerCase(), key = compact(base);
  return installed.find((f) => compact(f) === key) ?? installed.filter((f) => compact(f) && key.startsWith(compact(f))).sort((a, b) => b.length - a.length)[0] ?? base.replace(/([a-z])([A-Z])/g, "$1 $2");
}
// The faces the pages use, keyed by PDF font name, with the distinct texts of
// their words as Word gets them (at most `limit` texts in all).
export function pageFaces(pages: LayoutPage[], installed: string[], limit = 20000): Record<string, FaceName & { texts: string[] }> {
  const faces: Record<string, FaceName & { texts: Set<string> }> = {};
  for (const page of pages) for (const [name, info] of Object.entries(page.fonts)) faces[name] ??= { family: fontFamily(name, installed), bold: info.bold, italic: info.italic, texts: new Set() };
  let count = 0;
  for (const page of pages) for (const w of page.words) { const set = faces[w.font]?.texts, text = wordText(w.text); if (set && !set.has(text) && count < limit) { set.add(text); count++; } }
  return Object.fromEntries(Object.entries(faces).map(([name, f]) => [name, { ...f, texts: [...f.texts] }]));
}
// Typst that measures, on the installed fonts, what Word will lay out: each
// face's space and each of its texts as one kerned run without ligatures, in em,
// as metadata <metrics>: a (space, widths) pair per face. Texts are string literals.
export function metricsProbe(faces: (FaceName & { texts: string[] })[]): string {
  const array = (items: string[]) => items.length ? `(${items.join(", ")},)` : "()";
  return `#let measured(f, w, s, texts) = {
  let t(body) = text(font: f, weight: w, style: s, size: 1000pt, ligatures: false, body)
  ((measure(t("x x")).width - measure(t("xx")).width) / 1000pt, texts.map(x => measure(t(x)).width / 1000pt))
}
#context [#metadata(${array(faces.map((f) => `measured(${quote(f.family)}, ${f.bold ? '"bold"' : '"regular"'}, ${f.italic ? '"italic"' : '"normal"'}, ${array(f.texts.map(quote))})`))}) <metrics>]
`;
}
// A word's text as Word gets it. A hyphen Typst added at a line break reads as a
// soft hyphen, which Word would hide. Control characters and U+FFFC (WordCraft's
// object placeholder) from the PDF's text become U+FFFD.
const wordText = (text: string) => text.replace(/\u00ad$/, "-").replace(/[\u0000-\u001f\u007f\ufffc]/g, "\ufffd");

// Word keeps sizes in half points and spacing, indents and line heights in twips.
const half = (n: number) => Math.max(1, Math.round(n * 2) / 2), tw = (n: number) => Math.round(n * 20) / 20;
const hex = (c: string | null | undefined) => c && /^#[0-9a-f]{6}$/i.test(c) ? c : null;
const FALLBACK: Face = { family: "Noto Sans", bold: false, italic: false, space: 0.26 };

// One line of words on a shared baseline: real text whose runs reproduce the PDF's word positions.
interface Line { x: number; right: number; baseline: number; size: number; descent: number; height: number; text: string; runs: { len: number; props?: Props }[] }
function textLine(words: Word[], page: LayoutPage, faces: Record<string, Face>): Line {
  let text = "", pen = words[0]!.x, descent = 0, height = 0, size = 0;
  const runs: Line["runs"] = [];
  const push = (str: string, props: Props) => {
    const last = runs.at(-1);
    if (last && JSON.stringify(last.props) === JSON.stringify(props)) last.len += Buffer.byteLength(str, "utf8");
    else runs.push({ len: Buffer.byteLength(str, "utf8"), props });
    text += str;
  };
  words.forEach((w, i) => {
    const face = faces[w.font] ?? FALLBACK, info = page.fonts[w.font], pt = half(w.size), scale = pt / w.size;
    const style: Props = { font: face.family, size: pt, kern: 1, ...face.bold ? { bold: true } : {}, ...face.italic ? { italic: true } : {}, ...hex(w.color) ? { color: hex(w.color) } : {} };
    // Word's own advance for the word (its kerned width as measured), else the PDF's.
    const text = wordText(w.text), chars = [...text].length, measured = face.widths?.[text], natural = measured !== undefined ? measured * pt : w.width * scale, next = words[i + 1];
    const spaced = !!next && next.x - (w.x + w.width) > 0.4 * face.space * pt;
    // Spacing follows every character, spreading any difference from the PDF's
    // width (tracking, subscript glyphs): the last glyph ends where the PDF's does,
    // or, with no space before the next word (a style change mid-word), the run reaches it.
    const joined = !!next && !spaced, per = joined ? tw((next.x - pen - natural) / chars) : chars > 1 ? tw((w.x + w.width - pen - natural) / (chars - 1)) : 0;
    push(text, per ? { ...style, spacing: per } : style);
    pen += natural + chars * per;
    if (spaced) {
      const advance = face.space * pt, gap = tw(next.x - pen - advance);
      push(" ", gap ? { ...style, spacing: gap } : style);
      pen += advance + gap;
    }
    descent = Math.max(descent, -(info?.descent ?? -0.2) * pt); height = Math.max(height, ((info?.ascent ?? 0.8) - (info?.descent ?? -0.2)) * pt); size = Math.max(size, pt);
  });
  return { x: words[0]!.x, right: Math.max(pen, ...words.map((w) => w.x + w.width)), baseline: words[0]!.baseline, size, descent, height, text, runs };
}
// Upright words on one baseline, cut where they are far apart (columns, tab stops) or overlap.
function textLines(words: Word[], page: LayoutPage, faces: Record<string, Face>): Line[] {
  const sorted = words.filter((w) => !w.angle && !w.invisible && w.size > 0 && w.text.trim()).sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const rows: Word[][] = [];
  for (const w of sorted) { const row = rows.at(-1); if (row && Math.abs(w.baseline - row[0]!.baseline) <= 0.01 * w.size) row.push(w); else rows.push([w]); }
  const lines: Line[] = [];
  for (const row of rows) {
    let piece: Word[] = [];
    for (const w of row.sort((a, b) => a.x - b.x)) {
      const prev = piece.at(-1), gap = prev ? w.x - (prev.x + prev.width) : 0;
      if (prev && (gap > Math.max(w.size, prev.size) || gap < -0.25 * w.size)) { lines.push(textLine(piece, page, faces)); piece = []; }
      piece.push(w);
    }
    if (piece.length) lines.push(textLine(piece, page, faces));
  }
  return lines;
}

// Lines stacked in one column join a block: the nearest block above whose last
// line overlaps this one horizontally and is at most 2.5 lines up.
function blocks(lines: Line[]): Line[][] {
  const out: Line[][] = [];
  for (const line of lines) {
    let best: Line[] | undefined;
    for (const block of out) {
      const last = block.at(-1)!, step = line.baseline - last.baseline;
      if (step < 0.6 * line.size || step > 2.5 * Math.max(line.size, last.size)) continue;
      if (Math.min(line.right, last.right) - Math.max(line.x, last.x) <= 0) continue;
      if (!best || step < line.baseline - best.at(-1)!.baseline) best = block;
    }
    if (best) best.push(line); else out.push([line]);
  }
  return out;
}
// A block's lines as the paragraphs of a box, with the box's top and bottom.
// Line heights are exact, so a baseline sits at its line's top plus the height
// less the line's descent. Consecutive lines with one indent, descent and pitch
// share a paragraph (joined by line breaks) while the pitch's rounding to twips
// drifts less than a quarter point. Null when a line would need negative space
// before it (lines overlapping): the caller splits the block.
function paragraphs(lines: Line[], left: number): { paras: NativePara[]; top: number; bottom: number } | null {
  type Group = { lines: Line[]; L: number };
  const groups: Group[] = [];
  for (const line of lines) {
    const g = groups.at(-1), prev = g?.lines.at(-1), pitch = prev ? line.baseline - prev.baseline : 0;
    const L = g?.lines.length === 1 ? tw(pitch) : g?.L ?? 0;
    if (g && prev && tw(line.x) === tw(g.lines[0]!.x) && Math.abs(line.descent - prev.descent) < 0.05 && Math.abs(pitch - L) < 0.03 && L >= 0.6 * line.size
      && Math.abs(L - pitch) * g.lines.length < 0.25) { g.L = L; g.lines.push(line); continue; }
    groups.push({ lines: [line], L: tw(line.height) });
  }
  const paras: NativePara[] = [], first = groups[0]!.lines[0]!, top = first.baseline + first.descent - groups[0]!.L;
  let bottom = top; // where the line box above ends
  for (const [i, { lines: ls, L }] of groups.entries()) {
    const line = ls[0]!;
    // A lone line's height is free: it closes the gap to the line above exactly.
    let height = L, before = i ? tw(line.baseline + line.descent - L - bottom) : 0;
    if (i && ls.length === 1) { height = tw(line.baseline + line.descent - bottom); before = 0; }
    if (i && (before < 0 || height < 0.5 * line.size)) return null;
    bottom += before + height * ls.length;
    const runs = ls.flatMap((l, k) => k ? [{ len: 1, props: l.runs[0]?.props }, ...l.runs] : l.runs);
    paras.push({ kind: "para", text: ls.map((l) => l.text).join("\n"), runs, props: { align: "left", indentLeft: tw(line.x - left), indentRight: 0, indentFirst: 0, spaceBefore: before, spaceAfter: 0, lineSpacing: { rule: "exactly", value: height }, widowControl: false } });
  }
  return { paras, top, bottom };
}

const exactly = (value: number): Props => ({ spaceBefore: 0, spaceAfter: 0, lineSpacing: { rule: "exactly", value } });
const spacer = (): NativePara => ({ kind: "para", text: "", runs: [], props: exactly(1) });
export function layoutPage(page: LayoutPage, faces: Record<string, Face>, mode: LayoutMode): LaidOutPage {
  const behind: Props[] = [], front: Props[] = [], parts: LaidOutPage["parts"] = {}, media: Record<string, string> = {}, notes: string[] = [], tables: NativeTable[] = [];
  let z = 1, boxes = 0, words = page.words, shapes = page.shapes;
  const float = (x: number, y: number, inFront: boolean, extra: Props = {}) => ({ wrap: inFront ? "inFrontOfText" : "behindText", hRel: "page", vRel: "page", x, y, z: z++, ...extra });
  const textBox = (paras: NativePara[], x: number, y: number, w: number, h: number, rot?: number) => {
    const story = ++boxes;
    parts[story] = { kind: "textBox", blocks: paras, body: { vert: "horz", anchor: "top", inset: [0, 0, 0, 0], autoFit: true } };
    front.push({ type: "shape", kind: "textBox", w, h, fill: null, stroke: null, stroke_width: 0, float: float(x, y, true, rot ? { rot } : {}), story });
  };
  // Ruled tables first: each claims its words, rules and cell fills.
  if (mode === "structured") for (const table of page.tables) {
    const made = table.method === "ruled" ? wordTable(table, words, shapes, page, faces) : null;
    if (!made) continue;
    tables.push(made.table); words = words.filter((w) => !made.words.has(w)); shapes = shapes.filter((s) => !made.shapes.has(s));
  }
  // Shapes and pictures behind the text, in painting order.
  let unpainted = 0;
  for (const s of shapes) { const o = shapeObject(s, float); if (o) behind.push(o); else if (s.fill === "pattern" || s.stroke === "pattern") unpainted++; }
  if (unpainted) notes.push(`${unpainted} gradient or pattern fill(s) left out`);
  page.images.forEach((image) => {
    const name = `image-${createHash("sha256").update(image.png).digest("hex").slice(0, 16)}.png`;
    media[name] = image.png.toString("base64");
    behind.push({ type: "image", media: name, w: image.width, h: image.height, alt: "", float: float(image.x, image.y, false) });
  });
  // Text: every block a text box wide enough that no line can wrap.
  const lines = textLines(words, page, faces);
  for (const block of mode === "lines" ? lines.map((l) => [l]) : blocks(lines)) {
    const queue = [block];
    while (queue.length) {
      const ls = queue.shift()!, left = Math.min(...ls.map((l) => l.x)), laid = paragraphs(ls, left);
      if (!laid) { const cut = Math.ceil(ls.length / 2); queue.unshift(ls.slice(0, cut), ls.slice(cut)); continue; }
      const right = Math.max(...ls.map((l) => l.right)), size = Math.max(...ls.map((l) => l.size));
      textBox(laid.paras, left, laid.top, right - left + Math.max(size, 0.2 * (right - left)), laid.bottom - laid.top);
    }
  }
  // Turned text: the words along one turned baseline share a text box, turned
  // about its centre so that its baseline starts where the PDF's does. Lines are
  // found in the turned frame: x along the baseline, baseline across it.
  const turned = new Map<number, Word[]>();
  for (const w of words) if (w.angle && w.origin && !w.invisible && w.text.trim()) { const key = Math.round(w.angle * 2) / 2; turned.set(key, [...turned.get(key) ?? [], w]); }
  let turnedBoxes = 0;
  for (const [angle, group] of turned) {
    const a = angle * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    const flat = group.map(({ angle: _, ...w }) => ({ ...w, x: w.origin![0] * cos + w.origin![1] * sin, baseline: -w.origin![0] * sin + w.origin![1] * cos, width: w.length ?? w.width }));
    for (const line of textLines(flat, page, faces)) {
      const width = line.right - line.x + line.size, height = tw(line.height), dx = width / 2, dy = line.descent - height / 2;
      const cx = line.x * cos - line.baseline * sin + dx * cos - dy * sin, cy = line.x * sin + line.baseline * cos + dx * sin + dy * cos;
      textBox([{ kind: "para", text: line.text, runs: line.runs, props: { align: "left", ...exactly(height) } }], cx - width / 2, cy - height / 2, width, height, (angle % 360 + 360) % 360);
      turnedBoxes++;
    }
  }
  if (turnedBoxes) notes.push(`${turnedBoxes} turned text box(es): Word turns them, WordCraft's check renderer does not`);
  const objects = [...behind, ...front];
  const anchor: NativePara = { kind: "para", text: "\ufffc".repeat(objects.length), runs: objects.length ? [{ len: 3 * objects.length }] : [], props: exactly(1), objects };
  return { blocks: [anchor, ...tables.flatMap((t) => [t, spacer()])], parts, media, notes, boxes };
}

// A ruled table as a Word table floating where the PDF has it: the grid's
// columns and exact row heights, borders from the rules on the grid, shading
// from fills covering whole cells, and each cell's words as paragraphs placed
// as on the page. Null when it does not map: a word across a cell edge, a line
// too wide for its cell, or text outside its row.
function wordTable(table: Table, words: Word[], shapes: Shape[], page: LayoutPage, faces: Record<string, Face>) {
  const xs = table.column_bounds, ys = table.row_bounds, R = ys.length - 1, C = xs.length - 1;
  // Each grid position's cell: the top-left position of the span covering it.
  const owner = Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => [r, c] as [number, number]));
  for (const s of table.spans ?? []) for (let r = s.row; r < s.row + s.rows; r++) for (let c = s.column; c < s.column + s.columns; c++) owner[r]![c] = [s.row, s.column];
  const extent = (r: number, c: number) => table.spans?.find((s) => s.row === r && s.column === c) ?? { rows: 1, columns: 1 };
  const index = (bounds: number[], v: number) => bounds.findIndex((b, i) => i < bounds.length - 1 && v >= b && v <= bounds[i + 1]!);
  const claimed = new Set<Word>(), inCell = new Map<string, Word[]>();
  for (const w of words) {
    const cx = w.x + w.width / 2, cy = w.y + w.height / 2, r = index(ys, cy), c = index(xs, cx);
    if (w.angle || w.invisible || r < 0 || c < 0) continue;
    const [or, oc] = owner[r]![c]!, span = extent(or, oc);
    if (w.x < xs[oc]! - 0.5 || w.x + w.width > xs[oc + span.columns]! + 0.5) return null;
    claimed.add(w); inCell.set(`${or},${oc}`, [...inCell.get(`${or},${oc}`) ?? [], w]);
  }
  // Rules lying on the grid become borders; fills covering whole cells, shading.
  const used = new Set<Shape>(), near = (a: number, b: number) => Math.abs(a - b) <= 1;
  const inside = (s: Shape) => s.x >= xs[0]! - 1 && s.x + s.width <= xs[C]! + 1 && s.y >= ys[0]! - 1 && s.y + s.height <= ys[R]! + 1;
  const rules = shapes.filter((s) => s.kind === "line" && hex(s.stroke) && (s.opacity ?? 1) === 1 && inside(s) && (near(s.y1!, s.y2!) || near(s.x1!, s.x2!)));
  const border = (horizontal: boolean, at: number, from: number, to: number): Props => {
    const mid = (from + to) / 2, rule = rules.find((s) => horizontal
      ? Math.abs(s.y1! - s.y2!) < 0.01 && near(s.y1!, at) && Math.min(s.x1!, s.x2!) <= mid && Math.max(s.x1!, s.x2!) >= mid
      : Math.abs(s.x1! - s.x2!) < 0.01 && near(s.x1!, at) && Math.min(s.y1!, s.y2!) <= mid && Math.max(s.y1!, s.y2!) >= mid);
    if (!rule) return { style: "none" };
    used.add(rule);
    return { style: !rule.dash?.length ? "single" : (rule.dash[0] ?? 0) <= 1.5 * (rule.stroke_width ?? 1) ? "dotted" : "dashed", width: rule.stroke_width ?? 1, color: hex(rule.stroke) };
  };
  const shading = new Map<string, string>();
  for (const s of shapes) {
    const fill = hex(s.fill);
    if (s.kind !== "rect" || !fill || s.stroke || (s.opacity ?? 1) !== 1) continue;
    const c0 = xs.findIndex((x) => near(x, s.x)), c1 = xs.findIndex((x) => near(x, s.x + s.width)), r0 = ys.findIndex((y) => near(y, s.y)), r1 = ys.findIndex((y) => near(y, s.y + s.height));
    if (c0 < 0 || c1 <= c0 || r0 < 0 || r1 <= r0) continue;
    for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) shading.set(`${r},${c}`, fill);
    used.add(s);
  }
  const empty = (): NativePara => ({ kind: "para", text: "", runs: [], props: exactly(1) });
  const rows: NativeTable["rows"] = [];
  for (let r = 0; r < R; r++) {
    const cells: NativeTable["rows"][number]["cells"] = [];
    for (let c = 0; c < C; c++) {
      const [or, oc] = owner[r]![c]!;
      if (oc !== c) continue; // inside a span of columns
      const span = extent(or, oc), x0 = xs[c]!, x1 = xs[c + span.columns]!, y0 = ys[r]!;
      const props: Props = {
        width: x1 - x0, span: span.columns, vmerge: span.rows === 1 ? "none" : or === r ? "restart" : "continue", ...shading.has(`${or},${oc}`) ? { shading: shading.get(`${or},${oc}`) } : {},
        borders: { top: border(true, y0, x0, x1), bottom: border(true, ys[r + 1]!, x0, x1), left: border(false, x0, y0, ys[r + 1]!), right: border(false, x1, y0, ys[r + 1]!) },
      };
      let content = [empty()];
      if (or === r) {
        const lines = textLines(inCell.get(`${r},${c}`) ?? [], page, faces), laid = lines.length ? paragraphs(lines, x0) : null;
        if (lines.length && (!laid || laid.top < y0 - 0.01 || laid.bottom > ys[r + span.rows]! + 0.5 || lines.some((l) => l.right > x1 - 0.5))) return null;
        if (laid) { laid.paras[0]!.props.spaceBefore = tw(laid.top - y0); content = laid.paras; }
      }
      cells.push({ props, blocks: content });
    }
    rows.push({ props: { height: ys[r + 1]! - ys[r]!, heightRule: "exact", cantSplit: true }, cells });
  }
  const none = Object.fromEntries(["top", "bottom", "left", "right", "between", "inside_v"].map((k) => [k, { style: "none" }]));
  return {
    table: { kind: "table" as const, grid: xs.slice(1).map((x, i) => x - xs[i]!), props: { width: xs[C]! - xs[0]!, fixed: true, cellMargins: [0, 0, 0, 0], borders: none, float: { hRel: "page", vRel: "page", x: xs[0], y: ys[0], overlap: true } }, rows },
    words: claimed, shapes: used,
  };
}

// A painted shape as a Word shape: axis-aligned rules as lines, rectangles, and
// everything else as a freeform of straight segments (curves flattened).
function shapeObject(s: Shape, float: (x: number, y: number, front: boolean, extra?: Props) => Props): Props | null {
  const fill = hex(s.fill), stroke = hex(s.stroke);
  if (!fill && !stroke) return null;
  // A translucent fill keeps its transparency; strokes are drawn opaque.
  const opacity = s.opacity ?? 1, paint = { fill: fill && opacity < 1 ? { type: "solid", color: fill, transparency: Math.round((1 - opacity) * 100) } : fill, stroke, stroke_width: stroke ? s.stroke_width ?? 1 : 0, ...stroke && s.dash?.length ? { extra: { dash: dashPreset(s.dash, s.stroke_width ?? 1) } } : {} };
  if (s.kind === "line" && (Math.abs(s.y1! - s.y2!) < 0.01 || Math.abs(s.x1! - s.x2!) < 0.01))
    return { type: "shape", kind: "line", w: s.width, h: s.height, ...paint, fill: null, float: float(s.x, s.y, false) };
  if (s.kind === "rect") return { type: "shape", kind: "rectangle", w: s.width, h: s.height, ...paint, float: float(s.x, s.y, false) };
  // A filled path is closed for filling, as in PDF.
  const paths: { pts: [number, number][]; closed: boolean }[] | null = s.kind === "line" ? [{ pts: [[s.x1!, s.y1!], [s.x2!, s.y2!]], closed: false }] : s.d ? polylines(s.d) : null;
  if (!paths?.length) return null;
  const w = Math.max(s.width, 0.01), h = Math.max(s.height, 0.01);
  return {
    type: "shape", kind: "freeform", w, h, ...paint, float: float(s.x, s.y, false),
    freeform: { w, h, paths: paths.map((p) => ({ pts: p.pts.map(([x, y]) => [Math.round((x - s.x) * 100) / 100, Math.round((y - s.y) * 100) / 100]), closed: p.closed || !!fill })), alpha: 1 },
  };
}
// Word's dash presets, as dash and gap lengths in line widths: the nearest to a PDF dash pattern.
const DASHES: [string, number, number][] = [["systemDot", 1, 1], ["dot", 1, 3], ["systemDash", 3, 1], ["dash", 4, 3], ["longDash", 8, 3]];
function dashPreset(dash: number[], width: number) {
  const on = (dash[0] ?? 0) / width, off = (dash[1] ?? dash[0] ?? 0) / width;
  return DASHES.reduce((best, d) => Math.abs(d[1] - on) + Math.abs(d[2] - off) < Math.abs(best[1] - on) + Math.abs(best[2] - off) ? d : best)[0];
}
// SVG path data (M, L, C, Q, Z in page points, as pageGraphics writes it) as
// polylines, one per subpath; curves become short straight segments.
export function polylines(d: string): { pts: [number, number][]; closed: boolean }[] {
  const tokens = d.match(/[MLCQZ]|-?[\d.]+(?:e-?\d+)?/gi) ?? [], out: { pts: [number, number][]; closed: boolean }[] = [];
  let current: { pts: [number, number][]; closed: boolean } | undefined, k = 0;
  const num = () => Number(tokens[k++]);
  while (k < tokens.length) {
    const op = tokens[k++]!.toUpperCase();
    const at = current?.pts.at(-1) ?? [0, 0];
    if (op === "M") { current = { pts: [[num(), num()]], closed: false }; out.push(current); }
    else if (op === "L") current?.pts.push([num(), num()]);
    else if (op === "C" || op === "Q") {
      const ctrl = Array.from({ length: op === "C" ? 3 : 2 }, () => [num(), num()] as [number, number]), p = [at, ...ctrl];
      const length = p.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - p[i]![0], q[1] - p[i]![1]), 0), steps = Math.min(24, Math.max(4, Math.ceil(length / 2)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        const [b0, b1, b2, b3] = op === "C" ? [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t] : [u * u, 2 * u * t, t * t, 0];
        current?.pts.push([b0 * p[0]![0] + b1 * p[1]![0] + b2 * p[2]![0] + (b3 ? b3 * p[3]![0] : 0), b0 * p[0]![1] + b1 * p[1]![1] + b2 * p[2]![1] + (b3 ? b3 * p[3]![1] : 0)]);
      }
    } else if (op === "Z" && current) current.closed = true;
    else if (!/[MLCQZ]/.test(op)) break;
  }
  return out.filter((p) => p.pts.length >= 2);
}
