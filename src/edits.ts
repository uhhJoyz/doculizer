// The user's edits to delivered files: what changed between a saved file's
// baseline (the file exactly as Doculizer delivered it) and the file as it is now,
// and where each change belongs in the design's canonical source. Word files are
// compared in WordCraft's native JSON: paragraphs with their runs, tables, images,
// headers, footers and page setup for structured designs, whose paragraphs carry
// hidden bookmarks naming their place in the spec (wordcraft.ts ANCHOR), and text
// boxes, tables, shapes and pictures by page for a Typst design's copy. Comments
// and tracked changes are proposals, kept apart from the edits. PDFs are compared
// by their words, read with pdf.js, and their annotations; saved Typst sources and
// specs line by line and block by block; a filled form by its fields' values and
// the text written on it. Everything read from the files is untrusted data.
import { createHash } from "node:crypto";
import { documentSchema, invertedColors, plain, resolvePalette, spans, wrappedBlocks, type Block, type DocumentSpec, type RichText } from "./model.js";
import { ANCHOR } from "./wordcraft.js";
import { loadPdf, pageAnnotations, pageGraphics, pageInfo, styleWords, type Annotation, type Word } from "./pdf.js";
import { ToolError } from "./process.js";
import type { BlockStart } from "./store.js";
import type { FormField } from "./forms.js";

export interface Box { x: number; y: number; width: number; height: number }
// A place in the canonical source. Structured designs: the block (and list item,
// table row and column, or span) or a part of the document; an insertion follows
// `after` ("start": before everything). Typst designs and PDFs: the page and the
// rectangle (points, origin top left) and the Typst source lines that most likely
// place that text. Forms: the field, or the entry written there (an index into
// annotate_form's form_fields).
export interface Where {
  part?: "title" | "subtitle" | "header" | "footer" | "caption" | "callout_title" | "attribution";
  block?: number; last_block?: number; item?: number; row?: number; column?: number; span?: number;
  after?: Where | "start";
  page?: number; box?: Box; line?: number;
  typst?: { line: number; code: string }[];
  field?: string; entry?: number;
}
export interface Change {
  type: "inserted" | "deleted" | "changed" | "moved";
  what: "text" | "formatting" | "style" | "list" | "alignment" | "table" | "row" | "column" | "cell" | "image" | "shape" | "text_box" | "page" | "page_setup" | "page_numbers" | "typst" | "block" | "field";
  where: Where;
  before?: string; after?: string;
  edits?: { before: string; after: string }[]; // word-level, within a changed text
  detail?: Record<string, unknown>;
  representable: boolean; reason?: string;
}
export interface Comment { id: string; author: string | null; date: string | null; text: string; on: string; where: Where; resolved: boolean; reply_to?: string }
export interface Tracked { where: Where; changes: { type: "insert" | "delete" | "format" | "paragraph_split" | "paragraph_join"; text: string; author: string | null; date: string | null; to?: Fmt }[]; if_accepted: string }
export interface AddedAnnotation { page: number; type: string; box: Box; contents?: string; author?: string; url?: string; text_under?: string; removed?: true; where: Where }
export interface FileDiff { changes: Change[]; comments: Comment[]; tracked_changes: Tracked[]; annotations: AddedAnnotation[]; notes: string[] }
// An image the user added, kept so the agent can place it: written to the image folder by the caller.
export interface NewImage { name: string; bytes: Buffer }
export interface DiffContext { design: StructuredDesign | TypstDesign | FormDesign; images: NewImage[] }
export interface StructuredDesign { kind: "document"; spec: DocumentSpec; positions?: BlockStart[] }
export interface TypstDesign { kind: "typst"; source: string; pages: PdfPage[] }
// A filled form: the PDF as delivered, its fields, and the entries annotate_form wrote (displayed points).
export interface FormDesign { kind: "form"; pages: PdfPage[]; fields: FormField[]; entries: { index: number; page: number; box: Box }[] }

export const MAX_CHANGES = 1000;
const MAX_TEXT = 2000, MAX_EDITS = 20, MAX_CELLS = 4_000_000;
const clip = (s: string, n = MAX_TEXT) => s.length <= n ? s : `${s.slice(0, n)}…`;
const r1 = (n: number) => Math.round(n * 10) / 10;
const rect = (b: Box): Box => ({ x: r1(b.x), y: r1(b.y), width: r1(b.width), height: r1(b.height) });

// ---------------------------------------------------------------------------
// Alignment
// Pairs of equal items in order: the longest common subsequence by key. Common
// ends are matched first; a middle too large to align stays unmatched.
export function align<T>(a: readonly T[], b: readonly T[], key: (x: T) => string): [number, number][] {
  const ka = a.map(key), kb = b.map(key), head: [number, number][] = [], tail: [number, number][] = [];
  let s = 0, ea = ka.length, eb = kb.length;
  while (s < ea && s < eb && ka[s] === kb[s]) { head.push([s, s]); s++; }
  while (ea > s && eb > s && ka[ea - 1] === kb[eb - 1]) { ea--; eb--; tail.unshift([ea, eb]); }
  const n = ea - s, m = eb - s;
  if (n && m && n * m <= MAX_CELLS) {
    const w = m + 1, L = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = ka[s + i] === kb[s + j] ? L[(i + 1) * w + j + 1]! + 1 : Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
    for (let i = 0, j = 0; i < n && j < m;) {
      if (ka[s + i] === kb[s + j]) { head.push([s + i, s + j]); i++; j++; }
      else if (L[(i + 1) * w + j]! >= L[i * w + j + 1]!) i++; else j++;
    }
  }
  return [...head, ...tail];
}
// The stretches between matched pairs: a[a0, a1) became b[b0, b1).
export function hunks(pairs: [number, number][], na: number, nb: number) {
  const out: { a0: number; a1: number; b0: number; b1: number }[] = [];
  let pa = 0, pb = 0;
  for (const [i, j] of [...pairs, [na, nb] as [number, number]]) {
    if (i > pa || j > pb) out.push({ a0: pa, a1: i, b0: pb, b1: j });
    pa = i + 1; pb = j + 1;
  }
  return out;
}
const tokens = (text: string) => [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], at: m.index! }));
// What changed in a text, word by word.
export function wordEdits(before: string, after: string) {
  const a = tokens(before), b = tokens(after);
  return hunks(align(a, b, (t) => t.text), a.length, b.length).slice(0, MAX_EDITS)
    .map((h) => ({ before: clip(a.slice(h.a0, h.a1).map((t) => t.text).join(" "), 500), after: clip(b.slice(h.b0, h.b1).map((t) => t.text).join(" "), 500) }));
}
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
// Text compared across renderings: no spaces, line-break hyphens or case.
const loose = (s: string) => s.normalize("NFKC").replace(/[\s­‐-]/g, "").toLowerCase();

// ---------------------------------------------------------------------------
// WordCraft's native JSON
type Props = Record<string, unknown>;
interface NRun { len: number; props?: Props }
interface NPara { kind: "para"; text?: string; runs?: NRun[]; props?: Props; mark?: Props; objects?: Props[]; section?: Props }
interface NCell { props?: Props; blocks?: NBlock[] }
interface NTable { kind: "table"; props?: Props; grid?: number[]; rows?: { props?: Props; cells?: NCell[] }[] }
type NBlock = NPara | NTable;
export interface Native {
  body?: NBlock[]; parts?: Record<string, { kind?: string; blocks?: NBlock[] }>; lastSection?: Props;
  comments?: Record<string, { author?: string; date?: string; parent?: number | string | null; resolved?: boolean; part?: number | string }>;
  revisions?: { kind?: string; author?: string; date?: string }[]; media?: Record<string, string>;
  numbering?: { abstracts?: { id?: number; levels?: { format?: string }[] }[]; nums?: { id?: number; abstractId?: number }[] };
  customProps?: { name?: string; value?: unknown }[];
  styles?: { defaultChr?: Props };
}
// Character formatting as the spec's spans name it, plus what they can't hold.
export interface Fmt { bold?: true; italic?: true; script?: "sub" | "super"; color?: string; font?: string; size?: number; underline?: string; strike?: true; highlight?: string; link?: string }
export function colorHex(v: unknown): string | null {
  if (typeof v === "string") return /^#?[0-9a-f]{6}$/i.test(v) ? `#${v.replace("#", "").toUpperCase()}` : null;
  const rgb = Array.isArray(v) ? v : v && typeof v === "object" && Array.isArray((v as { Rgb?: unknown }).Rgb) ? (v as { Rgb: unknown[] }).Rgb : null;
  return rgb && rgb.length >= 3 ? `#${rgb.slice(0, 3).map((c) => Math.max(0, Math.min(255, Math.round(Number(c)))).toString(16).padStart(2, "0")).join("").toUpperCase()}` : null;
}
// Formatting a run states explicitly; the document's default font, size and
// color count as none (Word may write them out on text the user types).
function fmt(p: Props | undefined, defaults?: Props): Fmt {
  const f: Fmt = {};
  if (!p) return f;
  if (defaults) p = Object.fromEntries(Object.entries(p).filter(([k, v]) => !(k === "font" || k === "size" || k === "color") || (k === "color" ? colorHex(v) !== colorHex(defaults.color) : v !== defaults[k])));
  if (p.bold) f.bold = true;
  if (p.italic) f.italic = true;
  if (p.vertAlign === "subscript") f.script = "sub"; else if (p.vertAlign === "superscript") f.script = "super";
  const color = colorHex(p.color); if (color) f.color = color;
  if (typeof p.font === "string") f.font = p.font;
  if (typeof p.size === "number") f.size = p.size;
  if (typeof p.underline === "string" && p.underline !== "none") f.underline = p.underline;
  if (p.strike || p.dstrike) f.strike = true;
  if (p.highlight && p.highlight !== "none") f.highlight = typeof p.highlight === "string" ? p.highlight : colorHex(p.highlight) ?? "on";
  const link = typeof p.link === "string" ? p.link : p.link && typeof p.link === "object" ? (p.link as { url?: unknown; target?: unknown }).url ?? (p.link as { target?: unknown }).target : undefined;
  if (typeof link === "string") f.link = link;
  return f;
}
const fmtKey = (f: Fmt) => JSON.stringify(Object.entries(f).sort(([a], [b]) => a.localeCompare(b)));
interface Img { hash: string; w: number; h: number; alt: string; type: string | null; bytes: Buffer }
interface Para {
  text: string; // as it stands without the tracked proposals (insertions out, deletions in), objects out
  accepted: string; // with every tracked proposal accepted
  segs: { from: number; to: number; fmt: Fmt }[];
  anchors: string[]; style: string | null; list: { num: number; level: number } | null; align: string | null;
  images: Img[]; pageField: boolean; markIns: boolean; markDel: boolean;
  tracked: { type: "insert" | "delete" | "format"; text: string; rev: number; to?: Fmt }[];
  comments: { id: string; at: number; end: boolean }[];
}
function parsePara(p: NPara, doc: Native): Para {
  const bytes = Buffer.from(p.text ?? "", "utf8"), objects = p.objects ?? [];
  const para: Para = { text: "", accepted: "", segs: [], anchors: [], style: typeof p.props?.style === "string" ? p.props.style : null, list: null, align: null, images: [], pageField: false, markIns: typeof p.mark?.ins === "number", markDel: typeof p.mark?.del === "number", tracked: [], comments: [] };
  const numbering = p.props?.numbering as { num?: number; level?: number } | undefined;
  if (numbering && typeof numbering.num === "number" && numbering.num > 0) para.list = { num: numbering.num, level: numbering.level ?? 0 };
  if (typeof p.props?.align === "string") para.align = p.props.align === "both" ? "justify" : p.props.align;
  let k = 0, pos = 0;
  const object = (o: Props | undefined) => {
    if (!o) return;
    if (o.type === "bookmarkStart" && typeof o.name === "string" && o.name.startsWith(ANCHOR)) para.anchors.push(o.name.slice(ANCHOR.length));
    else if (o.type === "image" && typeof o.media === "string") {
      const data = doc.media?.[o.media], bytes = data ? Buffer.from(data, "base64") : Buffer.alloc(0);
      para.images.push({ hash: createHash("sha256").update(bytes).digest("hex"), w: Number(o.w) || 0, h: Number(o.h) || 0, alt: typeof o.alt === "string" ? o.alt : "", type: sniff(bytes), bytes });
    } else if (o.type === "field" && typeof o.instr === "string" && /\bPAGE\b/.test(o.instr)) para.pageField = true;
    else if ((o.type === "commentStart" || o.type === "commentEnd") && o.id !== undefined) para.comments.push({ id: String(o.id), at: para.text.length, end: o.type === "commentEnd" });
  };
  const runs: NRun[] = [...p.runs ?? []], covered = runs.reduce((n, r) => n + r.len, 0);
  if (covered < bytes.length) runs.push({ len: bytes.length - covered });
  for (const run of runs) {
    const str = bytes.subarray(pos, pos + run.len).toString("utf8"), props = run.props ?? {};
    pos += run.len;
    const ins = typeof props.ins === "number", del = typeof props.del === "number", change = props.fmtChange as { rev?: number; old?: Props } | undefined;
    const f = fmt(change ? change.old : props, doc.styles?.defaultChr);
    let visible = "";
    for (const ch of str) {
      if (ch === "￼") { object(objects[k++]); continue; }
      visible += ch;
      if (!del) para.accepted += ch;
      if (ins) continue;
      const last = para.segs.at(-1), at = para.text.length;
      para.text += ch;
      if (last && last.to === at && fmtKey(last.fmt) === fmtKey(f)) last.to += ch.length; else para.segs.push({ from: at, to: at + ch.length, fmt: f });
    }
    if (!visible) continue;
    const tracked = ins ? { type: "insert" as const, rev: Number(props.ins) } : del ? { type: "delete" as const, rev: Number(props.del) } : change ? { type: "format" as const, rev: Number(change.rev), to: fmt(props, doc.styles?.defaultChr) } : null;
    if (!tracked) continue;
    const last = para.tracked.at(-1);
    if (last && last.type === tracked.type && last.rev === tracked.rev) last.text += visible; else para.tracked.push({ ...tracked, text: visible });
  }
  return para;
}
function sniff(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return /^\s*(<\?xml[^>]*\?>\s*)?<svg[\s/>]/i.test(bytes.subarray(0, 1024).toString("utf8")) ? "svg" : null;
}
// The formatting of each character of a paragraph's text.
const formatAt = (p: Para, at: number) => p.segs.find((s) => at >= s.from && at < s.to)?.fmt ?? {};
// A paragraph's text as spec spans: runs of one formatting.
function spansOf(p: Para, from = 0, to = p.text.length) {
  return p.segs.filter((s) => s.to > from && s.from < to).map((s) => ({ text: p.text.slice(Math.max(s.from, from), Math.min(s.to, to)), ...s.fmt }));
}
const listKind = (doc: Native, num: number) => {
  const abstractId = doc.numbering?.nums?.find((n) => n.id === num)?.abstractId ?? num;
  const format = doc.numbering?.abstracts?.find((a) => a.id === abstractId)?.levels?.[0]?.format;
  return format === "bullet" || format === "none" ? "bullet" : "ordered";
};
const paraText = (blocks: NBlock[] | undefined, doc: Native) => (blocks ?? []).filter((b): b is NPara => b.kind === "para").map((b) => parsePara(b, doc));

// A place named by an anchor bookmark (see wordcraft.ts).
export function anchorPlace(anchor: string): Where | null {
  if (anchor === "title" || anchor === "subtitle") return { part: anchor };
  const m = /^(\d{1,4})(?:_i(\d{1,4})|_r(\d{1,4})_c(\d{1,2})|_(cap|ttl|att))?$/.exec(anchor);
  if (!m) return null;
  const parts = { cap: "caption", ttl: "callout_title", att: "attribution" } as const;
  return { block: Number(m[1]), ...m[2] ? { item: Number(m[2]) } : {}, ...m[3] ? { row: Number(m[3]), column: Number(m[4]) } : {}, ...m[5] ? { part: parts[m[5] as keyof typeof parts] } : {} };
}

// ---------------------------------------------------------------------------
// Word files of structured designs
interface PUnit { kind: "para"; para: Para; anchor: string | null }
interface TUnit { kind: "table"; block: number | null; rows: { cells: { text: string; anchor: Where | null; merged: boolean; paras: Para[] }[] }[] }
type Unit = PUnit | TUnit;
// The body in reading order: paragraphs (also those of one-cell tables: callouts,
// captioned pictures) and grid tables. A paragraph whose break was inserted as a
// tracked proposal joins the next one, as the text stands without proposals.
function bodyUnits(doc: Native): Unit[] {
  const out: Unit[] = [];
  let pending: Para | null = null;
  const push = (para: Para) => {
    if (pending) { para = joinParas(pending, para); pending = null; }
    if (para.markIns) { pending = para; return; }
    out.push({ kind: "para", para, anchor: para.anchors.find((a) => anchorPlace(a)) ?? null });
  };
  for (const b of doc.body ?? []) {
    if (b.kind === "para") { push(parsePara(b, doc)); continue; }
    const rows = b.rows ?? [], cells = rows.flatMap((r) => r.cells ?? []);
    const paras = rows.map((r) => (r.cells ?? []).map((c) => paraText(c.blocks, doc)));
    const anchored = paras.flat(2).flatMap((p) => p.anchors).map(anchorPlace).find((w) => w?.row !== undefined);
    if (cells.length > 1 || anchored) {
      out.push({ kind: "table", block: anchored?.block ?? null, rows: rows.map((r, i) => ({ cells: (r.cells ?? []).map((c, j) => {
        const ps = paras[i]![j]!, anchor = ps.flatMap((p) => p.anchors).map(anchorPlace).find((w) => w?.row !== undefined) ?? null;
        return { text: ps.map((p) => p.text).join("\n"), anchor, merged: Number(c.props?.span ?? 1) > 1 || (c.props?.vmerge ?? "none") !== "none", paras: ps };
      }) })) });
    } else for (const p of paras.flat(2)) push(p);
  }
  if (pending) out.push({ kind: "para", para: pending, anchor: null });
  return out;
}
function joinParas(a: Para, b: Para): Para {
  const shift = a.text.length;
  return { ...a, text: a.text + b.text, accepted: a.accepted + b.accepted, segs: [...a.segs, ...b.segs.map((s) => ({ ...s, from: s.from + shift, to: s.to + shift }))], anchors: [...a.anchors, ...b.anchors], images: [...a.images, ...b.images], tracked: [...a.tracked, ...b.tracked], comments: [...a.comments, ...b.comments.map((c) => ({ ...c, at: c.at + shift }))], markIns: b.markIns, pageField: a.pageField || b.pageField };
}
const unitKey = (u: Unit) => u.kind === "para" ? `p:${u.para.style ?? ""}:${u.para.text}:${u.para.images.map((i) => i.hash).join(",")}` : `t:${u.rows.map((r) => r.cells.map((c) => c.text).join("\t")).join("\n")}`;
const unitAnchor = (u: Unit) => u.kind === "para" ? u.anchor : u.block === null ? null : `t${u.block}`;
// Base and edited units paired: by their anchors (the longest run in order; the
// rest moved), then between those by equal content, then in order by kind.
function pairUnits(base: Unit[], edit: Unit[]) {
  const byAnchor = new Map<string, number>();
  base.forEach((u, i) => { const a = unitAnchor(u); if (a && !byAnchor.has(a)) byAnchor.set(a, i); });
  const used = new Set<number>(), anchored: [number, number][] = [];
  edit.forEach((u, j) => {
    const candidates = u.kind === "para" ? u.para.anchors : [unitAnchor(u)].filter((a): a is string => !!a);
    for (const a of candidates) { const i = byAnchor.get(a); if (i !== undefined && !used.has(i) && base[i]!.kind === u.kind) { used.add(i); anchored.push([i, j]); break; } }
  });
  // The longest increasing run of base indices stays in place; other anchored pairs moved.
  const spine = longestIncreasing(anchored.map(([i]) => i)).map((k) => anchored[k]!), moved = anchored.filter((p) => !spine.includes(p));
  // Base units whose anchor sits in another edited paragraph were joined into it: not paired by place.
  const joined = new Set(edit.flatMap((u) => u.kind === "para" ? u.para.anchors : []).map((a) => byAnchor.get(a)).filter((i): i is number => i !== undefined));
  const pairs: [number, number][] = [...anchored], takenB = new Set([...anchored.map(([i]) => i), ...joined]), takenE = new Set(anchored.map(([, j]) => j));
  let pb = -1, pe = -1;
  for (const [nb, ne] of [...spine, [base.length, edit.length] as [number, number]]) {
    const gb = range(pb + 1, nb).filter((i) => !takenB.has(i)), ge = range(pe + 1, ne).filter((j) => !takenE.has(j));
    const same = align(gb.map((i) => base[i]!), ge.map((j) => edit[j]!), unitKey);
    pairs.push(...same.map(([x, y]) => [gb[x]!, ge[y]!] as [number, number]));
    // Between equal neighbours, what's left pairs up in order when kinds agree: a changed paragraph.
    for (const h of hunks(same, gb.length, ge.length)) {
      for (let k = 0; k < Math.min(h.a1 - h.a0, h.b1 - h.b0); k++) {
        const i = gb[h.a0 + k]!, j = ge[h.b0 + k]!;
        if (base[i]!.kind === edit[j]!.kind && !(base[i]!.kind === "para" && edit[j]!.kind === "para" && (edit[j] as PUnit).para.anchors.some((a) => byAnchor.has(a)))) pairs.push([i, j]);
      }
    }
    pb = nb; pe = ne;
  }
  pairs.sort((a, b) => a[1] - b[1]);
  return { pairs, moved: new Set(moved.map(([, j]) => j)) };
}
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);
function longestIncreasing(values: number[]): number[] {
  const tails: number[] = [], prev = values.map(() => -1);
  values.forEach((v, i) => {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (values[tails[mid]!]! < v) lo = mid + 1; else hi = mid; }
    if (lo) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  });
  const out: number[] = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = prev[i]!) out.unshift(i);
  return out;
}

// What the spec can hold: which formatting a place takes, and whether a style or
// list change fits its block.
function richField(spec: DocumentSpec, where: Where): boolean {
  const b = where.block === undefined ? undefined : spec.blocks[where.block];
  if (!b || where.part || where.row !== undefined) return false;
  return b.type === "heading" || b.type === "paragraph" || b.type === "list" || b.type === "callout" || b.type === "quote";
}
// The text color an inverted callout's runs carry, which belongs to the block, not its spans.
function invertedInk(spec: DocumentSpec, block: Block | undefined): string | null {
  return block?.type === "callout" && block.inverted ? colorHex(invertedColors(resolvePalette(spec)).ink) : null;
}
function formatFits(spec: DocumentSpec, where: Where | null, from: Fmt, to: Fmt): string | null {
  const palette = Object.entries(resolvePalette(spec)).filter(([role]) => ["primary", "accent", "text", "muted"].includes(role));
  const block = where?.block === undefined ? undefined : spec.blocks[where.block];
  const changed = new Set([...Object.keys(from), ...Object.keys(to)].filter((k) => JSON.stringify(from[k as keyof Fmt]) !== JSON.stringify(to[k as keyof Fmt])));
  // Links come with their own underline and accent color in Word.
  if (to.link || from.link) { changed.delete("underline"); if (to.color === colorHex(resolvePalette(spec).accent) || !to.color) changed.delete("color"); }
  if (where && !richField(spec, where)) return "This text takes no formatting of its own in the design (only paragraphs, headings, list items, callout and quote text do).";
  for (const k of changed) {
    if (k === "bold" || k === "script") continue;
    if (k === "italic") { if (block?.type === "quote" && where?.part !== "attribution") return "Quotes are always italic in the design."; continue; }
    if (k === "link") { if (!to.link || /^https?:\/\//i.test(to.link)) continue; return "The design links only to http(s) addresses."; }
    if (k === "color") { if (!to.color || palette.some(([, hex]) => hex.toUpperCase() === to.color) || to.color === invertedInk(spec, block)) continue; return `The design colors text only with its palette's primary, accent, text and muted colors; ${to.color} is none of them.`; }
    if (k === "font") { if (!to.font || to.font === "DejaVu Sans Mono") continue; return `Text spans can't change font (only code spans, in DejaVu Sans Mono); the document's fonts are set in typography: font for body text, heading_fonts for the title and each heading level.`; }
    if (k === "size") return "Text spans can't change size; the document's size is set once, in typography.size_pt.";
    return `The design has no ${k === "strike" ? "strikethrough" : k} for text spans.`;
  }
  return null;
}
// The palette role of a color, for spans.
function role(spec: DocumentSpec, hex: string | undefined) {
  if (!hex) return undefined;
  const found = Object.entries(resolvePalette(spec)).find(([r, v]) => ["primary", "accent", "text", "muted"].includes(r) && v.toUpperCase() === hex);
  return found?.[0];
}
// Spec spans for text the user formatted: the agent can paste them into a block.
// `ink` is the color of the inverted callout holding them, which spans leave out.
function specSpans(spec: DocumentSpec | null, spans: ({ text: string } & Fmt)[], ink: string | null = null) {
  return spans.map((s) => {
    const color = s.color === ink ? undefined : (spec && role(spec, s.color)) ?? s.color;
    return { text: s.text, ...s.bold ? { bold: true } : {}, ...s.italic ? { italic: true } : {}, ...s.font === "DejaVu Sans Mono" ? { code: true } : s.font ? { font: s.font } : {}, ...s.script ? { script: s.script } : {},
      ...s.link ? { link: s.link } : color && color !== "text" && !(s.link && color === "accent") ? { color } : {}, ...s.size ? { size: s.size } : {}, ...s.underline && !s.link ? { underline: s.underline } : {}, ...s.strike ? { strike: true } : {}, ...s.highlight ? { highlight: s.highlight } : {} };
  });
}
function blockText(b: Block | undefined): string {
  if (!b) return "";
  switch (b.type) {
    case "heading": case "paragraph": return plain(b.text);
    case "list": return b.items.map(plain).join("\n");
    case "table": return [b.headers, ...b.rows].map((r) => r.join("\t")).join("\n");
    case "callout": return `${b.title ?? ""}\n${plain(b.text)}`;
    case "quote": return `${plain(b.text)}\n${b.attribution ?? ""}`;
    case "image": return b.caption ?? "";
    default: return "";
  }
}
// The span of a block's rich text that holds a stretch of its plain text.
function spanAt(spec: DocumentSpec, where: Where, from: number, to: number): number | undefined {
  const b = where.block === undefined ? undefined : spec.blocks[where.block];
  let text: RichText | undefined;
  if (b?.type === "list" && where.item !== undefined) text = b.items[where.item];
  else if ((b?.type === "heading" || b?.type === "paragraph" || b?.type === "callout" || b?.type === "quote") && !where.part) text = b.text;
  if (text === undefined || typeof text === "string") return undefined;
  let at = 0;
  for (const [k, s] of spans(text).entries()) { if (from >= at && to <= at + s.text.length) return k; at += s.text.length; }
  return undefined;
}

// Changes in a Word export of a structured design, edited by the user.
export function wordDocumentChanges(baseDoc: Native, editDoc: Native, ctx: DiffContext & { design: StructuredDesign }): FileDiff {
  const spec = ctx.design.spec, base = bodyUnits(baseDoc), edit = bodyUnits(editDoc), changes: Change[] = [];
  const { pairs, moved } = pairUnits(base, edit), pairedBase = new Map(pairs.map(([i, j]) => [i, j])), pairedEdit = new Map(pairs.map(([i, j]) => [j, i]));
  const placeOf = (u: Unit): Where => u.kind === "table" ? (u.block === null ? {} : { block: u.block }) : u.anchor ? anchorPlace(u.anchor)! : {};
  // Each base unit's place in the spec, from its anchor; an edited unit takes its pair's.
  const baseWhere = base.map(placeOf);
  // Base units the edit lost: deleted, or joined into another paragraph.
  base.forEach((u, i) => {
    if (pairedBase.has(i)) return;
    const where = baseWhere[i]!, anchor = unitAnchor(u), into = anchor ? edit.findIndex((e) => e.kind === "para" && e.para.anchors.includes(anchor)) : -1;
    const deleted: Change = u.kind === "table"
      ? { type: "deleted", what: "table", where, before: clip(u.rows.map((r) => r.cells.map((c) => c.text).join(" | ")).join("\n")), representable: true }
      : { type: "deleted", what: u.para.images.length && !u.para.text.trim() ? "image" : "text", where, before: clip(u.para.text), representable: where.part !== "title", ...where.part === "title" ? { reason: "A design must have a title." } : {} };
    if (into >= 0) deleted.detail = { joined_into: pairedEdit.has(into) ? baseWhere[pairedEdit.get(into)!] : "a new paragraph" };
    changes.push(deleted);
  });
  edit.forEach((u, j) => {
    const i = pairedEdit.get(j);
    if (i === undefined) { changes.push(inserted(u, after(j), spec, editDoc, ctx)); return; }
    const b = base[i]!, where = baseWhere[i]!;
    if (moved.has(j)) changes.push({ type: "moved", what: b.kind === "table" ? "table" : "text", where, detail: { now_after: after(j) }, before: clip(b.kind === "para" ? b.para.text : ""), representable: true });
    if (b.kind === "table" && u.kind === "table") changes.push(...tableChanges(b, u, where));
    else if (b.kind === "para" && u.kind === "para") changes.push(...paraChanges(b.para, u.para, where, spec, baseDoc, editDoc, ctx));
  });
  // Where an inserted unit goes: after the nearest earlier unit the edit kept.
  function after(j: number): Where | "start" {
    for (let k = j - 1; k >= 0; k--) { const i = pairedEdit.get(k); if (i !== undefined) return baseWhere[i]!; }
    return "start";
  }
  changes.push(...partChanges(baseDoc, editDoc, spec), ...pageSetupChanges(baseDoc, editDoc, spec));
  const located = (u: Unit, j: number) => { const i = pairedEdit.get(j); return i === undefined ? { after: after(j) } : baseWhere[i]!; };
  const paras = edit.flatMap((u, j) => u.kind === "para" ? [{ para: u.para, where: located(u, j) }]
    : u.rows.flatMap((r, row) => r.cells.flatMap((c, column) => c.paras.map((para) => ({ para, where: c.anchor ?? { ...located(u, j), row, column } })))));
  return { changes: order(changes), ...proposals(paras, editDoc), annotations: [], notes: [] };
}
// Changes in pairs of one paragraph.
// Changes between two versions of one paragraph. Without a spec (a Typst
// design's copy) everything is representable: Typst can write any of it.
function paraChanges(b: Para, e: Para, where: Where, spec: DocumentSpec | null, baseDoc: Native, editDoc: Native, ctx: DiffContext): Change[] {
  const out: Change[] = [];
  const block = where.block === undefined ? undefined : spec?.blocks[where.block];
  if (b.text !== e.text) {
    const pre = commonPrefix(b.text, e.text), suf = commonSuffix(b.text.slice(pre), e.text.slice(pre)), span = spec ? spanAt(spec, where, pre, b.text.length - suf) : undefined;
    const fits = !spec || !(block?.type === "divider" || block?.type === "page_break" || (block?.type === "image" && !where.part));
    out.push({ type: "changed", what: "text", where: span === undefined ? where : { ...where, span }, before: clip(b.text), after: clip(e.text), edits: wordEdits(b.text, e.text), representable: fits, ...fits ? {} : { reason: "No text belongs here in the design: add it as a new paragraph block." } });
  }
  // Formatting of the words both texts share.
  const ta = tokens(b.text), te = tokens(e.text), sig = (p: Para, t: { text: string; at: number }) => [...t.text].map((_, k) => fmtKey(formatAt(p, t.at + k))).join("|");
  // Consecutive words given the same change of formatting form one change.
  let group: { from: number; to: number; efrom: number; eto: number; sigs: string } | null = null;
  const flush = () => {
    if (!group) return;
    const before = spansOf(b, group.from, group.to), afterSpans = spansOf(e, group.efrom, group.eto), from = formatAt(b, group.from);
    const reason = spec ? afterSpans.map(({ text: _, ...to }) => formatFits(spec, where, from, to)).find(Boolean) ?? null : null;
    const span = spec ? spanAt(spec, where, group.from, group.to) : undefined, ink = spec && invertedInk(spec, block);
    out.push({ type: "changed", what: "formatting", where: span === undefined ? where : { ...where, span }, before: clip(e.text.slice(group.efrom, group.eto), 500), detail: { before: specSpans(spec, before, ink), after: specSpans(spec, afterSpans, ink) }, representable: !reason, ...reason ? { reason } : {} });
    group = null;
  };
  for (const [x, y] of align(ta, te, (t) => t.text)) {
    const s = ta[x]!, t = te[y]!, sigs = `${fmtKey(formatAt(b, s.at))}>${fmtKey(formatAt(e, t.at))}`;
    if (sig(b, s) === sig(e, t)) { flush(); continue; }
    if (group && group.sigs === sigs && group.to <= s.at && group.eto <= t.at) { group.to = s.at + s.text.length; group.eto = t.at + t.text.length; }
    else { flush(); group = { from: s.at, to: s.at + s.text.length, efrom: t.at, eto: t.at + t.text.length, sigs }; }
  }
  flush();
  if ((b.style ?? "Normal") !== (e.style ?? "Normal")) {
    const level = /^Heading([1-9])$/.exec(e.style ?? "")?.[1], ok = !spec || ((block?.type === "heading" || block?.type === "paragraph") && !where.part && (!level || Number(level) <= 3) && /^(Normal|Heading[1-3]|ListParagraph)?$/.test(e.style ?? ""));
    out.push({ type: "changed", what: "style", where, detail: { before: b.style ?? "Normal", after: e.style ?? "Normal" }, representable: ok, ...ok ? {} : { reason: level && Number(level) > 3 ? "The design has three heading levels." : "Only paragraphs and headings change between paragraph and heading 1-3 in the design." } });
  }
  const lb = b.list && { kind: listKind(baseDoc, b.list.num), level: b.list.level }, le = e.list && { kind: listKind(editDoc, e.list.num), level: e.list.level };
  if (JSON.stringify(lb) !== JSON.stringify(le)) {
    const reason = !spec ? null : le && le.level > 0 ? "The design's lists have one level." : block && !["list", "paragraph"].includes(block.type) ? "Only paragraphs and list items turn into each other in the design." : null;
    out.push({ type: "changed", what: "list", where, detail: { before: lb ?? "not a list item", after: le ?? "not a list item" }, representable: !reason, ...reason ? { reason } : {} });
  }
  if ((b.align ?? "left") !== (e.align ?? "left") && !(block?.type === "image" && !where.part)) {
    const ok = !spec || (block?.type === "paragraph" && !where.part);
    out.push({ type: "changed", what: "alignment", where, detail: { before: b.align ?? "left", after: e.align ?? "left" }, representable: ok, ...ok ? {} : { reason: "Only paragraphs (and images, through their align) have their own alignment in the design." } });
  }
  // A heading leading a wrapped image's run holds that image, under the image's own bookmark.
  const pictured = spec && b.anchors.map(anchorPlace).find((w) => w?.block !== undefined && !w.part && spec.blocks[w.block]?.type === "image");
  out.push(...imageChanges(b.images, e.images, pictured || where, spec, ctx));
  return out;
}
const commonPrefix = (a: string, b: string) => { let k = 0; while (k < a.length && k < b.length && a[k] === b[k]) k++; return k; };
const commonSuffix = (a: string, b: string) => { let k = 0; while (k < a.length && k < b.length && a[a.length - 1 - k] === b[b.length - 1 - k]) k++; return k; };
function imageChanges(before: Img[], after: Img[], where: Where, spec: DocumentSpec | null, ctx: DiffContext): Change[] {
  const out: Change[] = [], column = spec ? columnWidth(spec) : 0;
  for (let k = 0; k < Math.max(before.length, after.length); k++) {
    const b = before[k], a = after[k];
    if (b && !a) { out.push({ type: "deleted", what: "image", where, representable: true }); continue; }
    if (!a) continue;
    const width_pct = column ? Math.round(a.w / column * 1000) / 10 : undefined;
    if (!b || a.hash !== b.hash) {
      const kept = keepImage(a, ctx);
      out.push({ type: b ? "changed" : "inserted", what: "image", where, detail: { path: kept, alt: a.alt, width_pt: r1(a.w), height_pt: r1(a.h), ...width_pct ? { width_pct } : {} }, representable: !!kept, ...kept ? {} : { reason: "The image is not a PNG, JPEG or SVG file; ask the user for one." } });
      continue;
    }
    if (Math.abs(a.w - b.w) > 0.5 || Math.abs(a.h - b.h) > 0.5) {
      const ok = !spec || (width_pct !== undefined && width_pct >= 10 && width_pct <= 100);
      out.push({ type: "changed", what: "image", where, detail: { resized: { before: [r1(b.w), r1(b.h)], after: [r1(a.w), r1(a.h)] }, ...width_pct ? { width_pct } : {} }, representable: ok, ...ok ? {} : { reason: "Images are 10-100% of the text column wide in the design." } });
    }
    if (a.alt !== b.alt) out.push({ type: "changed", what: "image", where, detail: { alt: { before: b.alt, after: a.alt } }, representable: true });
  }
  return out;
}
const columnWidth = (spec: DocumentSpec) => { const w = spec.page.size === "letter" ? 612 : 595.276, h = spec.page.size === "letter" ? 792 : 841.89; return (spec.page.orientation === "landscape" ? h : w) - 2 * spec.page.margin_pt; };
// An image the user added, named by its content; the caller writes it into the
// image folder and puts its path in place of the name.
function keepImage(image: Img, ctx: DiffContext): string | null {
  if (!image.type) return null;
  const name = `edited-${image.hash.slice(0, 16)}.${image.type}`;
  if (!ctx.images.some((i) => i.name === name)) ctx.images.push({ name, bytes: image.bytes });
  return name;
}
function inserted(u: Unit, after: Where | "start", spec: DocumentSpec, doc: Native, ctx: DiffContext): Change {
  if (u.kind === "table") {
    const rows = u.rows.length, columns = Math.max(0, ...u.rows.map((r) => r.cells.length)), ok = rows >= 2 && rows <= 101 && columns <= 8 && !u.rows.some((r) => r.cells.some((c) => c.merged));
    return { type: "inserted", what: "table", where: { after }, after: clip(u.rows.map((r) => r.cells.map((c) => c.text).join(" | ")).join("\n")), detail: { rows: u.rows.slice(0, 101).map((r) => r.cells.map((c) => clip(c.text, 500))) }, representable: ok, ...ok ? {} : { reason: "Design tables have a header row, 1-100 rows, at most 8 columns and no merged cells." } };
  }
  const p = u.para, level = /^Heading([1-9])$/.exec(p.style ?? "")?.[1], list = p.list && { kind: listKind(doc, p.list.num), level: p.list.level };
  const images = imageChanges([], p.images, { after }, spec, ctx);
  if (!p.text.trim() && images.length) return images[0]!;
  const reasons = [
    ...level && Number(level) > 3 ? ["The design has three heading levels."] : [],
    ...!/^(Normal|Heading[1-3]|ListParagraph|Title|Subtitle)?$/.test(p.style ?? "") ? [`The design has no paragraph style "${p.style}".`] : [],
    ...list && list.level > 0 ? ["The design's lists have one level."] : [],
    ...p.segs.map((s) => formatFits(spec, null, {}, s.fmt)).filter((r): r is string => !!r).slice(0, 1),
    ...images.some((c) => !c.representable) ? ["It holds an image that is not a PNG, JPEG or SVG file."] : [],
  ];
  return { type: "inserted", what: "text", where: { after }, after: clip(p.text), detail: { as: level ? `heading ${level}` : list ? `${list.kind} list item` : "paragraph", spans: specSpans(spec, spansOf(p)).slice(0, 100), ...p.align && p.align !== "left" ? { align: p.align } : {}, ...images.length ? { images: images.map((c) => c.detail) } : {} }, representable: !reasons.length, ...reasons.length ? { reason: reasons[0] } : {} };
}
function tableChanges(b: TUnit, e: TUnit, where: Where): Change[] {
  const out: Change[] = [], block = where.block;
  // Rows and columns of the edited table, by the anchors in their cells.
  const rowOf = e.rows.map((r) => r.cells.find((c) => c.anchor?.block === block)?.anchor?.row ?? null);
  const colCount = Math.max(0, ...e.rows.map((r) => r.cells.length)), baseCols = Math.max(0, ...b.rows.map((r) => r.cells.length));
  const colOf = Array.from({ length: colCount }, (_, j) => e.rows.map((r) => r.cells[j]?.anchor).find((a) => a?.block === block)?.column ?? null);
  b.rows.forEach((r, i) => { if (!rowOf.includes(i)) out.push({ type: "deleted", what: "row", where: { ...where, row: i }, before: clip(r.cells.map((c) => c.text).join(" | ")), representable: i > 0, ...i > 0 ? {} : { reason: "A design table needs its header row." } }); });
  e.rows.forEach((r, j) => {
    if (rowOf[j] !== null) return;
    const prev = rowOf.slice(0, j).filter((v) => v !== null).at(-1) ?? null;
    out.push({ type: "inserted", what: "row", where: { ...where, after: prev === null ? "start" : { ...where, row: prev } }, after: clip(r.cells.map((c) => c.text).join(" | ")), detail: { cells: r.cells.map((c) => clip(c.text, 500)) }, representable: prev !== null, ...prev !== null ? {} : { reason: "A row above the header has no place in a design table." } });
  });
  for (let c = 0; c < baseCols; c++) if (!colOf.includes(c)) out.push({ type: "deleted", what: "column", where: { ...where, column: c }, before: clip(b.rows.map((r) => r.cells[c]?.text ?? "").join(" | ")), representable: colCount >= 1 });
  colOf.forEach((c, j) => { if (c === null) out.push({ type: "inserted", what: "column", where: { ...where, after: j ? { ...where, column: colOf[j - 1] ?? j - 1 } : "start" }, after: clip(e.rows.map((r) => r.cells[j]?.text ?? "").join(" | ")), representable: colCount <= 8, ...colCount <= 8 ? {} : { reason: "Design tables have at most 8 columns." } }); });
  e.rows.forEach((r, j) => r.cells.forEach((cell, k) => {
    const row = rowOf[j], col = colOf[k];
    if (row === null || row === undefined || col === null || col === undefined) return;
    const before = b.rows[row]?.cells[col]?.text ?? "";
    if (before !== cell.text) out.push({ type: "changed", what: "cell", where: { ...where, row, column: col }, before: clip(before, 500), after: clip(cell.text, 500), representable: !cell.text.includes("\n"), ...cell.text.includes("\n") ? { reason: "Design table cells hold one line of plain text." } : {} });
    if (cell.merged) out.push({ type: "changed", what: "cell", where: { ...where, row, column: col }, detail: { merged: true }, representable: false, reason: "Design tables have no merged cells." });
  }));
  const rows = e.rows.length - 1;
  if (rows > 100) out.push({ type: "changed", what: "table", where, detail: { rows }, representable: false, reason: "Design tables have at most 100 rows; split it into two tables." });
  return out;
}
// Header and footer text, and the page number.
function partChanges(baseDoc: Native, editDoc: Native, spec: DocumentSpec | null): Change[] {
  const out: Change[] = [];
  for (const part of ["header", "footer"] as const) {
    const of = (doc: Native) => Object.values(doc.parts ?? {}).filter((p) => p.kind === part).flatMap((p) => paraText(p.blocks, doc));
    const b = of(baseDoc), e = of(editDoc), text = (ps: Para[]) => ps.map((p) => p.text.replace(/\t+$/, "").trim()).filter(Boolean).join("\n");
    if (text(b) !== text(e)) {
      const ok = !spec || (text(e).length <= 200 && !text(e).includes("\n"));
      out.push({ type: "changed", what: "text", where: { part }, before: clip(text(b)), after: clip(text(e)), representable: ok, ...ok ? {} : { reason: `The design's ${part} is one line of plain text, at most 200 characters.` } });
    }
    if (part === "footer" && b.some((p) => p.pageField) !== e.some((p) => p.pageField)) out.push({ type: e.some((p) => p.pageField) ? "inserted" : "deleted", what: "page_numbers", where: { part }, representable: true });
  }
  return out;
}
function pageSetupChanges(baseDoc: Native, editDoc: Native, spec: DocumentSpec | null): Change[] {
  const setup = (s: Props | undefined) => ({ width: r1(Number(s?.pageW) || 0), height: r1(Number(s?.pageH) || 0), margins: ["marginTop", "marginRight", "marginBottom", "marginLeft"].map((k) => r1(Number(s?.[k]) || 0)) });
  const b = setup(baseDoc.lastSection), e = setup(editDoc.lastSection), sections = (doc: Native) => (doc.body ?? []).filter((p) => p.kind === "para" && p.section).length;
  const out: Change[] = [];
  if (JSON.stringify(b) !== JSON.stringify(e)) {
    const size = [[595.3, 841.9, "a4"], [612, 792, "letter"]].find(([w, h]) => (Math.abs(e.width - Number(w)) < 2 && Math.abs(e.height - Number(h)) < 2) || (Math.abs(e.height - Number(w)) < 2 && Math.abs(e.width - Number(h)) < 2));
    const equal = e.margins.every((m) => Math.abs(m - e.margins[0]!) < 0.6), ok = !spec || (!!size && equal && e.margins[0]! >= 28 && e.margins[0]! <= 100);
    out.push({ type: "changed", what: "page_setup", where: {}, detail: { before: b, after: { ...e, ...size ? { size: size[2], orientation: e.width > e.height ? "landscape" : "portrait" } : {} } }, representable: ok, ...ok ? {} : { reason: "Designs are A4 or Letter, portrait or landscape, with one margin of 28-100 pt on every side." } });
  }
  if (sections(editDoc) !== sections(baseDoc) && spec) out.push({ type: "changed", what: "page_setup", where: {}, detail: { sections: sections(editDoc) + 1 }, representable: false, reason: "A structured design has one page setup for every page." });
  return out;
}
// Comments and tracked changes in the edited file, located like its paragraphs.
function proposals(paras: { para: Para; where: Where }[], doc: Native): { comments: Comment[]; tracked_changes: Tracked[] } {
  const anchors = new Map<string, { on: string; where: Where }>(), open = new Map<string, string>();
  for (const { para, where } of paras) {
    let cursor = 0;
    const take = (to: number) => { for (const [id, text] of open) open.set(id, text + para.text.slice(cursor, to)); cursor = to; };
    for (const m of [...para.comments].sort((a, b) => a.at - b.at)) {
      take(m.at);
      if (!m.end) { open.set(m.id, ""); anchors.set(m.id, { on: "", where }); }
      else if (open.has(m.id)) { anchors.set(m.id, { on: open.get(m.id)!, where: anchors.get(m.id)?.where ?? where }); open.delete(m.id); }
    }
    take(para.text.length);
    for (const [id, text] of open) open.set(id, `${text}\n`);
  }
  for (const [id, text] of open) anchors.set(id, { on: text, where: anchors.get(id)?.where ?? {} });
  const comments: Comment[] = Object.entries(doc.comments ?? {}).map(([id, c]) => ({
    id, author: c.author ?? null, date: c.date ?? null, text: clip(paraText(doc.parts?.[String(c.part)]?.blocks, doc).map((p) => p.text).join("\n")),
    on: clip(squash(anchors.get(id)?.on ?? ""), 500), where: anchors.get(id)?.where ?? {}, resolved: !!c.resolved, ...c.parent !== null && c.parent !== undefined ? { reply_to: String(c.parent) } : {},
  }));
  const who = (rev: number) => ({ author: doc.revisions?.[rev]?.author ?? null, date: doc.revisions?.[rev]?.date ?? null });
  const tracked_changes: Tracked[] = paras.filter(({ para }) => para.tracked.length || para.markIns || para.markDel).map(({ para, where }) => ({
    where, if_accepted: clip(para.accepted),
    changes: [...para.tracked.map((t) => ({ type: t.type, text: clip(t.text, 1000), ...who(t.rev), ...t.to ? { to: t.to } : {} })), ...para.markIns ? [{ type: "paragraph_split" as const, text: "", author: null, date: null }] : [], ...para.markDel ? [{ type: "paragraph_join" as const, text: "", author: null, date: null }] : []],
  }));
  return { comments, tracked_changes };
}
// Changes in reading order of the design: by block, then part.
function order(changes: Change[]): Change[] {
  const rank = (w: Where): number => w.part === "title" ? -3 : w.part === "subtitle" ? -2 : w.block !== undefined ? w.block + (w.item ?? w.row ?? 0) / 1000 : w.after === "start" ? -1 : w.after ? rank(w.after) + 0.0005 : 1e6;
  return changes.map((c, k) => ({ c, k })).sort((a, b) => rank(a.c.where) - rank(b.c.where) || a.k - b.k).map(({ c }) => c).slice(0, MAX_CHANGES);
}

// ---------------------------------------------------------------------------
// Word copies of Typst designs: text boxes, tables, shapes and pictures by page.
interface Placed { page: number; box: Box }
interface TextBox extends Placed { paras: Para[]; text: string }
interface FloatTable extends Placed { cells: string[][] }
interface Shape extends Placed { key: string; kind: string; fill: string | null; stroke: string | null; image?: Img }
function copyPages(doc: Native) {
  const boxes: TextBox[] = [], tables: FloatTable[] = [], shapes: Shape[] = [], loose: { page: number; para: Para }[] = [];
  let page = 1, first = true;
  for (const b of doc.body ?? []) {
    if (b.kind === "table") {
      const f = b.props?.float as Props | undefined;
      tables.push({ page, box: { x: Number(f?.x) || 0, y: Number(f?.y) || 0, width: (b.grid ?? []).reduce((n, v) => n + v, 0), height: (b.rows ?? []).reduce((n, r) => n + (Number(r.props?.height) || 0), 0) }, cells: (b.rows ?? []).map((r) => (r.cells ?? []).map((c) => paraText(c.blocks, doc).map((p) => p.text).join("\n"))) });
      continue;
    }
    if (!first && b.props?.pageBreakBefore === true) page++;
    first = false;
    const para = parsePara(b, doc);
    for (const o of b.objects ?? []) {
      const f = o.float as Props | undefined, box = { x: Number(f?.x) || 0, y: Number(f?.y) || 0, width: Number(o.w) || 0, height: Number(o.h) || 0 };
      if (o.kind === "textBox" && o.story !== undefined && o.story !== null) {
        const paras = paraText(doc.parts?.[String(o.story)]?.blocks, doc);
        boxes.push({ page, box, paras, text: squash(paras.map((p) => p.text).join(" ")) });
      } else if (o.type === "shape" || o.type === "image") {
        const image = o.type === "image" ? parsePara({ kind: "para", text: "￼", runs: [{ len: 3 }], objects: [o] }, doc).images[0] : undefined;
        const paint = o.fill && typeof o.fill === "object" && !Array.isArray(o.fill) && "color" in o.fill ? (o.fill as Props).color : o.fill, fill = colorHex(paint), stroke = colorHex(o.stroke);
        shapes.push({ page, box, kind: String(o.kind ?? o.type), fill, stroke, ...image ? { image } : {}, key: `${o.type}:${o.kind ?? ""}:${Math.round(box.x)}:${Math.round(box.y)}:${Math.round(box.width)}:${Math.round(box.height)}:${fill}:${stroke}:${image?.hash ?? ""}` });
      }
    }
    if (para.text.replace(/[\s\f]/g, "")) loose.push({ page, para });
    if (b.section) page++, first = true;
  }
  return { boxes, tables, shapes, loose };
}
// Changes in a Word file laid out page by page, edited by the user: a Typst
// design's editable copy, or a visual copy (page pictures) of any design.
export function wordCopyChanges(baseDoc: Native, editDoc: Native, find: Locator, ctx: DiffContext): FileDiff {
  const base = copyPages(baseDoc), edit = copyPages(editDoc), changes: Change[] = [];
  const locate: Locator = (page, box, text) => ({ page, box: rect(box), ...find(page, box, text) });
  const near = (a: Box, b: Box) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
  // Text boxes: the same place first, then the same text elsewhere (moved).
  const pair = <T extends Placed>(bs: T[], es: T[], same: (a: T, b: T) => boolean) => {
    const pairs: [T, T][] = [], left = new Set(bs);
    for (const e of es) { const b = [...left].find((b) => b.page === e.page && near(b.box, e.box)); if (b) { pairs.push([b, e]); left.delete(b); } }
    for (const e of es.filter((e) => !pairs.some(([, x]) => x === e))) { const b = [...left].find((b) => same(b, e)); if (b) { pairs.push([b, e]); left.delete(b); } }
    return { pairs, deleted: [...left], inserted: es.filter((e) => !pairs.some(([, x]) => x === e)) };
  };
  const boxes = pair(base.boxes, edit.boxes, (a, b) => a.text === b.text);
  const paraWhere = new Map<Para, Where>();
  for (const [b, e] of boxes.pairs) {
    const where = locate(b.page, b.box, b.text);
    e.paras.forEach((p) => paraWhere.set(p, where));
    if (!near(b.box, e.box) || b.page !== e.page || Math.abs(b.box.width - e.box.width) > 1 || Math.abs(b.box.height - e.box.height) > 1)
      changes.push({ type: near(b.box, e.box) && b.page === e.page ? "changed" : "moved", what: "text_box", where, before: clip(b.text, 500), detail: { before: rect(b.box), after: { page: e.page, ...rect(e.box) } }, representable: true });
    // Each change is placed by the words it touches, not the whole box.
    for (const c of paraChanges(joinAll(b.paras), joinAll(e.paras), where, null, baseDoc, editDoc, ctx)) {
      const focus = c.what === "text" ? c.edits?.map((x) => x.before).join(" ").trim() : c.what === "formatting" ? c.before : "";
      changes.push(focus ? { ...c, where: locate(b.page, b.box, focus) } : c);
    }
  }
  for (const b of boxes.deleted) changes.push({ type: "deleted", what: "text", where: locate(b.page, b.box, b.text), before: clip(b.text), representable: true });
  for (const e of boxes.inserted) { const where = { page: e.page, box: rect(e.box) }; e.paras.forEach((p) => paraWhere.set(p, where)); changes.push({ type: "inserted", what: "text", where, after: clip(e.text), detail: { spans: specSpans(null, spansOf(joinAll(e.paras))).slice(0, 100) }, representable: true }); }
  for (const { page, para } of edit.loose) { const where = { page }; paraWhere.set(para, where); changes.push({ type: "inserted", what: "text", where, after: clip(para.text), detail: { note: "typed into the page outside any text box" }, representable: true }); }
  // Tables, by place.
  const tables = pair(base.tables, edit.tables, (a, b) => JSON.stringify(a.cells) === JSON.stringify(b.cells));
  for (const [b, e] of tables.pairs) {
    const where = locate(b.page, b.box, b.cells.flat().join(" "));
    const rows = align(b.cells, e.cells, (r) => r.join("\t")), cells: Change[] = [];
    for (const h of hunks(rows, b.cells.length, e.cells.length)) {
      for (let k = 0; k < Math.max(h.a1 - h.a0, h.b1 - h.b0); k++) {
        const br = b.cells[h.a0 + k], er = e.cells[h.b0 + k];
        if (br && er) br.forEach((t, c) => { if (er[c] !== undefined && er[c] !== t) cells.push({ type: "changed", what: "cell", where: { ...where, row: h.a0 + k, column: c }, before: clip(t, 500), after: clip(er[c]!, 500), representable: true }); });
        else if (br) cells.push({ type: "deleted", what: "row", where: { ...where, row: h.a0 + k }, before: clip(br.join(" | ")), representable: true });
        else if (er) cells.push({ type: "inserted", what: "row", where: { ...where, row: h.b0 + k }, after: clip(er.join(" | ")), representable: true });
      }
    }
    changes.push(...cells);
    if (!near(b.box, e.box)) changes.push({ type: "moved", what: "table", where, detail: { before: rect(b.box), after: rect(e.box) }, representable: true });
  }
  for (const b of tables.deleted) changes.push({ type: "deleted", what: "table", where: locate(b.page, b.box, b.cells.flat().join(" ")), before: clip(b.cells.map((r) => r.join(" | ")).join("\n")), representable: true });
  for (const e of tables.inserted) changes.push({ type: "inserted", what: "table", where: { page: e.page, box: rect(e.box) }, after: clip(e.cells.map((r) => r.join(" | ")).join("\n")), representable: true });
  // Shapes and pictures, as a multiset per page: one removed and one added at the same place changed.
  const removed = [...base.shapes], added: Shape[] = [];
  for (const s of edit.shapes) { const k = removed.findIndex((r) => r.key === s.key); if (k >= 0) removed.splice(k, 1); else added.push(s); }
  for (const s of added) {
    const was = removed.findIndex((r) => r.page === s.page && r.kind === s.kind && near(r.box, s.box)), kept = s.image ? keepImage(s.image, ctx) : null;
    const old = was >= 0 ? removed.splice(was, 1)[0] : undefined;
    changes.push({ type: old ? "changed" : "inserted", what: s.image ? "image" : "shape", where: { page: s.page, box: rect(s.box) }, detail: { kind: s.kind, fill: s.fill, stroke: s.stroke, ...old ? { before: { fill: old.fill, stroke: old.stroke } } : {}, ...s.image ? { path: kept, alt: s.image.alt } : {} }, representable: !s.image || !!kept, ...!s.image || kept ? {} : { reason: "The image is not a PNG, JPEG or SVG file." } });
  }
  for (const s of removed) changes.push({ type: "deleted", what: s.kind === "image" ? "image" : "shape", where: { page: s.page, box: rect(s.box) }, detail: { kind: s.kind, fill: s.fill, stroke: s.stroke }, representable: true });
  if (JSON.stringify(baseDoc.lastSection?.pageW) !== JSON.stringify(editDoc.lastSection?.pageW) || JSON.stringify(baseDoc.lastSection?.pageH) !== JSON.stringify(editDoc.lastSection?.pageH))
    changes.push(...pageSetupChanges(baseDoc, editDoc, null));
  const paras = [...edit.boxes.flatMap((b) => b.paras), ...edit.loose.map((l) => l.para)].map((para) => ({ para, where: paraWhere.get(para) ?? {} }));
  changes.sort((a, b) => (a.where.page ?? 1e6) - (b.where.page ?? 1e6) || (a.where.box?.y ?? 0) - (b.where.box?.y ?? 0));
  return { changes: changes.slice(0, MAX_CHANGES), ...proposals(paras, editDoc), annotations: [], notes: [] };
}
const joinAll = (paras: Para[]): Para => paras.reduce((a, p) => joinParas({ ...a, text: a.text ? `${a.text} ` : a.text, accepted: a.accepted ? `${a.accepted} ` : a.accepted }, p), { text: "", accepted: "", segs: [], anchors: [], style: null, list: null, align: null, images: [], pageField: false, markIns: false, markDel: false, tracked: [], comments: [] } as Para);

// ---------------------------------------------------------------------------
// PDFs
export interface PdfPage { width: number; height: number; words: Word[]; annotations: Annotation[] }
// Each page's size, words in reading order and annotations.
export async function readPdfPages(bytes: Uint8Array, pdfjsData: string, maxPages: number): Promise<PdfPage[]> {
  const doc = await loadPdf(bytes, pdfjsData), pages: PdfPage[] = [];
  try {
    if (doc.numPages > maxPages) throw new ToolError(`The PDF has ${doc.numPages} pages; edits are compared in PDFs of at most ${maxPages}.`);
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      try {
        const g = await pageGraphics(page), size = pageInfo(page);
        pages.push({ width: size.width_pt, height: size.height_pt, words: readingOrder(styleWords(g.words, g.fonts)), annotations: await pageAnnotations(doc, page) });
      } finally { page.cleanup(); }
    }
  } finally { await doc.loadingTask.destroy(); }
  return pages;
}
// Words in reading order: lines by baseline, left to right.
export function readingOrder(words: Word[]): Word[] {
  const lines: Word[][] = [];
  for (const w of words.filter((w) => !w.invisible && w.text.trim()).sort((a, b) => a.baseline - b.baseline || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && Math.abs(w.baseline - line[0]!.baseline) <= 0.4 * Math.min(w.size, line[0]!.size)) line.push(w); else lines.push([w]);
  }
  return lines.flatMap((l) => l.sort((a, b) => a.x - b.x));
}
const union = (ws: { x: number; y: number; width: number; height: number }[]): Box => {
  const x = Math.min(...ws.map((w) => w.x)), y = Math.min(...ws.map((w) => w.y));
  return { x, y, width: Math.max(...ws.map((w) => w.x + w.width)) - x, height: Math.max(...ws.map((w) => w.y + w.height)) - y };
};
const wordFmt = (w: Word): Fmt => ({ ...w.bold ? { bold: true as const } : {}, ...w.italic ? { italic: true as const } : {}, ...w.color ? { color: w.color.toUpperCase() } : {}, size: Math.round(w.size * 2) / 2, font: w.font.replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0]! });
export type Locator = (page: number, box: Box, text: string) => Where;
// Changes between two PDFs: pages paired by their text where their counts
// differ, words diffed page by page, formatting of words both keep, and the
// annotations (notes, highlights, ink, stamps) the edited file adds or drops.
export function pdfChanges(base: PdfPage[], edit: PdfPage[], locate: Locator, spec: DocumentSpec | null): FileDiff {
  const changes: Change[] = [], annotations: AddedAnnotation[] = [], text = (p: PdfPage) => p.words.map((w) => w.text).join(" ");
  const pagePairs: [number, number][] = base.length === edit.length ? base.map((_, i) => [i, i]) : (() => {
    const same = align(base, edit, text), out = [...same];
    for (const h of hunks(same, base.length, edit.length)) for (let k = 0; k < Math.min(h.a1 - h.a0, h.b1 - h.b0); k++) out.push([h.a0 + k, h.b0 + k]);
    return out.sort((a, b) => a[0] - b[0]);
  })();
  base.forEach((p, i) => { if (!pagePairs.some(([a]) => a === i)) changes.push({ type: "deleted", what: "page", where: { page: i + 1 }, before: clip(text(p)), representable: true }); });
  edit.forEach((p, j) => { if (!pagePairs.some(([, b]) => b === j)) changes.push({ type: "inserted", what: "page", where: { page: j + 1, after: j ? { page: j } : "start" }, after: clip(text(p)), detail: { size_pt: [r1(p.width), r1(p.height)] }, representable: !spec, ...spec ? { reason: "Pages of a structured design come from its blocks; add the page's content as blocks." } : {} }); });
  for (const [i, j] of pagePairs) {
    const b = base[i]!, e = edit[j]!, page = i + 1;
    if (Math.abs(b.width - e.width) > 1 || Math.abs(b.height - e.height) > 1) changes.push({ type: "changed", what: "page_setup", where: { page }, detail: { before: [r1(b.width), r1(b.height)], after: [r1(e.width), r1(e.height)] }, representable: !spec, ...spec ? { reason: "Resize the page through page.size and orientation." } : {} });
    const pairs = align(b.words, e.words, (w) => w.text);
    for (const h of hunks(pairs, b.words.length, e.words.length)) {
      const gone = b.words.slice(h.a0, h.a1), added = e.words.slice(h.b0, h.b1), before = gone.map((w) => w.text).join(" ");
      const anchor = gone.length ? gone : [b.words[h.a0 - 1] ?? b.words[h.a0] ?? added[0]].filter((w): w is Word => !!w);
      const where = anchor.length ? locate(page, union(anchor), before || (b.words[h.a0 - 1]?.text ?? "")) : { page };
      const footerNumber = where.part === "footer" && /^\d+$/.test(added.map((w) => w.text).join(""));
      changes.push({ type: !gone.length ? "inserted" : !added.length ? "deleted" : "changed", what: "text", where: { ...where, page }, ...gone.length ? { before: clip(before) } : {}, ...added.length ? { after: clip(added.map((w) => w.text).join(" ")) } : {},
        detail: { box: rect(union(added.length ? added : gone)) }, representable: !footerNumber, ...footerNumber ? { reason: "Page numbers are counted, not written." } : {} });
    }
    let run: { words: Word[]; from: Fmt; to: Fmt } | null = null;
    const flush = () => {
      if (!run) return;
      const where = locate(page, union(run.words), run.words.map((w) => w.text).join(" ")), reason = spec ? formatFits(spec, where, run.from, run.to) : null;
      changes.push({ type: "changed", what: "formatting", where: { ...where, page }, before: clip(run.words.map((w) => w.text).join(" "), 500), detail: { before: run.from, after: run.to }, representable: !reason, ...reason ? { reason } : {} });
      run = null;
    };
    for (const [x, y] of pairs) {
      const from = wordFmt(b.words[x]!), to = wordFmt(e.words[y]!);
      if (fmtKey(from) === fmtKey(to)) { flush(); continue; }
      if (run && fmtKey(run.from) === fmtKey(from) && fmtKey(run.to) === fmtKey(to)) run.words.push(e.words[y]!); else { flush(); run = { words: [e.words[y]!], from, to }; }
    }
    flush();
    // Annotations: what the edited page has that the baseline doesn't, and the reverse.
    const key = (a: Annotation) => `${a.type}:${Math.round(a.x)}:${Math.round(a.y)}:${Math.round(a.width)}:${Math.round(a.height)}:${a.contents ?? ""}:${a.url ?? ""}`;
    const baseKeys = new Set(b.annotations.map(key)), editKeys = new Set(e.annotations.map(key));
    const note = (a: Annotation, removed: boolean, words: Word[]): AddedAnnotation => {
      const box = { x: a.x, y: a.y, width: a.width, height: a.height }, under = words.filter((w) => w.x + w.width / 2 >= a.x && w.x + w.width / 2 <= a.x + a.width && w.y + w.height / 2 >= a.y && w.y + w.height / 2 <= a.y + a.height).map((w) => w.text).join(" ");
      return { page, type: a.type, box: rect(box), ...a.contents ? { contents: clip(a.contents) } : {}, ...a.author ? { author: a.author } : {}, ...a.url ? { url: a.url } : {}, ...under ? { text_under: clip(under, 1000) } : {}, ...removed ? { removed: true as const } : {}, where: { ...locate(page, box, under), page } };
    };
    for (const a of e.annotations) if (a.type !== "Popup" && !baseKeys.has(key(a))) annotations.push(note(a, false, e.words));
    for (const a of b.annotations) if (a.type !== "Popup" && !editKeys.has(key(a))) annotations.push(note(a, true, b.words));
  }
  // A header or footer edit shows on every page: one change, with its pages.
  const repeated = new Map<string, Change>(), merged = changes.filter((c) => {
    if (c.where.part !== "header" && c.where.part !== "footer") return true;
    const key = `${c.where.part}|${c.type}|${c.before}|${c.after}`, first = repeated.get(key);
    if (!first) { repeated.set(key, c); c.detail = { ...c.detail, pages: [c.where.page] }; return true; }
    (first.detail!.pages as number[]).push(c.where.page!);
    return false;
  });
  return { changes: merged.slice(0, MAX_CHANGES), comments: [], tracked_changes: [], annotations: annotations.slice(0, MAX_CHANGES), notes: [] };
}

// Where text on a structured design's PDF page belongs: the header or footer
// margin, else the block whose start (recorded when it was designed) comes last
// before it. Text beside a wrapped image, and designs made before starts were
// recorded, are placed by finding the text in the blocks.
export function blockLocator(design: StructuredDesign): Locator {
  const spec = design.spec, w = spec.page.size === "letter" ? 612 : 595.276, h = spec.page.size === "letter" ? 792 : 841.89, height = spec.page.orientation === "landscape" ? w : h, margin = spec.page.margin_pt;
  const starts = design.positions ?? [];
  const byText = (text: string, candidates: number[]): Where => {
    const needle = loose(text);
    if (!needle) return {};
    const found = candidates.filter((i) => loose(blockText(spec.blocks[i])).includes(needle));
    if (found.length !== 1) return found.length > 1 ? { block: found[0]!, last_block: found.at(-1)! } : {};
    return refine(found[0]!, needle);
  };
  const refine = (i: number, needle: string): Where => {
    const b = spec.blocks[i];
    if (b?.type === "list") { const k = b.items.findIndex((t) => loose(plain(t)).includes(needle)); return k >= 0 ? { block: i, item: k } : { block: i }; }
    if (b?.type === "table") for (const [r, row] of [b.headers, ...b.rows].entries()) { const c = row.findIndex((t) => loose(t).includes(needle)); if (c >= 0) return { block: i, row: r, column: c }; }
    if (b?.type === "callout" && b.title && loose(b.title).includes(needle) && !loose(plain(b.text)).includes(needle)) return { block: i, part: "callout_title" };
    if (b?.type === "quote" && b.attribution && loose(b.attribution).includes(needle) && !loose(plain(b.text)).includes(needle)) return { block: i, part: "attribution" };
    if (b?.type === "image") return { block: i, part: "caption" };
    if (b && (b.type === "paragraph" || b.type === "heading" || b.type === "callout" || b.type === "quote") && typeof b.text !== "string") {
      const k = b.text.findIndex((s) => loose(s.text).includes(needle));
      if (k >= 0) return { block: i, span: k };
    }
    return { block: i };
  };
  return (page, box, text) => {
    if (box.y + box.height <= margin + 0.5) return { part: "header" };
    if (box.y >= height - margin - 0.5) return { part: "footer" };
    if (!starts.length) {
      if (loose(spec.title).includes(loose(text)) && loose(text)) return { part: "title" };
      return byText(text, spec.blocks.map((_, i) => i));
    }
    let found: BlockStart | undefined;
    for (const s of starts) if (s[1] < page || (s[1] === page && s[2] <= box.y + 1)) found = s;
    if (!found) return {};
    if (found[0] === "title" || found[0] === "subtitle") return { part: found[0] };
    const i = found[0], n = wrappedBlocks(spec.blocks, i);
    if (n) { const w = byText(text, range(i, i + n + 1)); return w.block !== undefined ? w : { block: i, last_block: i + n }; }
    return text ? refine(i, loose(text)) : { block: i };
  };
}
// Where text on a Typst design's page is placed in its source: the lines with a
// string literal holding its words, nearest first to where the words are on the
// baseline PDF when the line places text at(x, y) as recreations do.
export function typstLocator(design: TypstDesign): Locator {
  const literals: { line: number; text: string; at?: [number, number] }[] = [];
  const lines = design.source.split("\n");
  lines.forEach((code, k) => {
    const m = /\bat\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(code);
    for (const s of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
      let text: string;
      try { text = JSON.parse(`"${s[1]!.replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))}"`) as string; } catch { text = s[1]!; }
      if (text.trim()) literals.push({ line: k + 1, text, ...m ? { at: [Number(m[1]), Number(m[2])] as [number, number] } : {} });
    }
  });
  return (page, box, text) => {
    const where: Where = { page, box: rect(box) };
    const words = (design.pages[page - 1]?.words ?? []).filter((w) => w.x + w.width >= box.x - 2 && w.x <= box.x + box.width + 2 && w.y + w.height >= box.y - 2 && w.y <= box.y + box.height + 2);
    const wanted = [...new Set(text.split(/\s+/).filter((t) => t.length > 1 || /\w/.test(t)))].slice(0, 6);
    const scored = new Map<number, number>();
    for (const t of wanted) {
      const at = words.find((w) => w.text === t);
      for (const l of literals) {
        if (l.text !== t && !l.text.includes(t)) continue;
        const distance = at && l.at ? Math.abs(l.at[0] - at.x) + Math.abs(l.at[1] - at.baseline) : 1000, score = (l.text === t ? 0 : 1) + distance;
        scored.set(l.line, Math.min(scored.get(l.line) ?? Infinity, score));
      }
    }
    // Lines placing the words where the baseline PDF has them beat those placing them elsewhere.
    const ranked = [...scored.entries()].sort((a, b) => a[1] - b[1]), best = ranked.filter(([, score]) => score <= ranked[0]![1] + 20).slice(0, 3);
    if (best.length) where.typst = best.map(([line]) => ({ line, code: clip(lines[line - 1]!.trim(), 200) }));
    return where;
  };
}

// Where a change on a form's page belongs: the entry written there, if any.
export function formLocator(design: FormDesign): Locator {
  const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  return (page, box) => {
    const entry = design.entries.find((e) => e.page === page && overlaps(e.box, box));
    return { page, box: rect(box), ...entry ? { entry: entry.index } : {} };
  };
}
// The user's edits to a delivered form: field values changed in a viewer, then
// the words on its pages outside the fields (a field's value is drawn by its
// widget and already reported as the field), and added annotations. Only field
// values and annotate_form's entries can be revised; the form's own text is the
// original's.
export function formChanges(design: FormDesign, editPages: PdfPage[], editFields: FormField[]): FileDiff {
  const value = (v: FormField["value"]) => Array.isArray(v) ? v.join(", ") : v ?? "";
  const edited = new Map(editFields.map((f) => [f.field_id, f])), changes: Change[] = [];
  const at = (f: FormField): Where => { const box = f.box ?? f.radio_options?.[0]?.box; return { page: f.page, field: f.field_id, ...box ? { box: rect(box) } : {} }; };
  for (const f of design.fields) {
    const e = edited.get(f.field_id);
    if (!e) changes.push({ type: "deleted", what: "field", where: at(f), before: clip(value(f.value)), representable: false, reason: "The form's fields come from the original PDF." });
    else if (value(e.value) !== value(f.value)) changes.push({ type: "changed", what: "field", where: at(f), before: clip(value(f.value)), after: clip(value(e.value)), detail: { type: f.type }, representable: f.type !== "signature" && f.type !== "button", ...f.type === "signature" ? { reason: "The user signed it; Doculizer never signs. A new fill would remove the signature." } : {} });
  }
  for (const e of editFields) if (!design.fields.some((f) => f.field_id === e.field_id)) changes.push({ type: "inserted", what: "field", where: at(e), after: clip(value(e.value)), representable: false, reason: "The form's fields come from the original PDF." });
  const boxes = (fields: FormField[], page: number) => fields.flatMap((f) => [...f.box && f.page === page ? [f.box] : [], ...f.radio_options?.filter((o) => o.page === page).map((o) => o.box) ?? []]);
  const outside = (pages: PdfPage[], fields: FormField[]) => pages.map((p, i) => {
    const widgets = [...boxes(design.fields, i + 1), ...boxes(fields, i + 1)];
    return { ...p, words: p.words.filter((w) => !widgets.some((b) => w.x + w.width / 2 >= b.x && w.x + w.width / 2 <= b.x + b.width && w.y + w.height / 2 >= b.y && w.y + w.height / 2 <= b.y + b.height)) };
  });
  const text = pdfChanges(outside(design.pages, design.fields), outside(editPages, editFields), formLocator(design), null);
  for (const c of text.changes) if ((c.what === "text" || c.what === "formatting") && c.where.entry === undefined) Object.assign(c, { representable: false, reason: "This is the form's own printed text, which comes from the original PDF; only field values and the entries Doculizer wrote can change." });
  for (const c of text.changes) if (c.what === "page" || c.what === "page_setup") Object.assign(c, { representable: false, reason: "A form keeps the original PDF's pages." });
  return { ...text, changes: [...changes, ...text.changes].slice(0, MAX_CHANGES) };
}

// ---------------------------------------------------------------------------
// Saved sources: a Typst file line by line, a spec block by block.
export function typstSourceChanges(before: string, after: string): FileDiff {
  const a = before.split("\n"), b = after.split("\n"), changes: Change[] = [];
  for (const h of hunks(align(a, b, (l) => l), a.length, b.length)) {
    changes.push({ type: h.a0 === h.a1 ? "inserted" : h.b0 === h.b1 ? "deleted" : "changed", what: "typst", where: h.a0 === h.a1 ? { line: h.a0 + 1, after: h.a0 ? { line: h.a0 } : "start" } : { line: h.a0 + 1 },
      ...h.a1 > h.a0 ? { before: clip(a.slice(h.a0, h.a1).join("\n")) } : {}, ...h.b1 > h.b0 ? { after: clip(b.slice(h.b0, h.b1).join("\n")) } : {}, representable: true });
  }
  return { changes: changes.slice(0, MAX_CHANGES), comments: [], tracked_changes: [], annotations: [], notes: [] };
}
export function specChanges(before: DocumentSpec, after: string): FileDiff {
  let parsed: unknown;
  try { parsed = JSON.parse(after); } catch { return { changes: [{ type: "changed", what: "block", where: {}, representable: false, reason: "The saved spec is no longer valid JSON." }], comments: [], tracked_changes: [], annotations: [], notes: [] }; }
  const valid = documentSchema.safeParse(parsed), changes: Change[] = [], spec = (valid.success ? valid.data : parsed) as Partial<DocumentSpec>;
  for (const key of Object.keys({ ...before, ...spec }).filter((k) => k !== "blocks")) {
    const a = JSON.stringify((before as Record<string, unknown>)[key]), b = JSON.stringify((spec as Record<string, unknown>)[key]);
    if (a !== b) changes.push({ type: "changed", what: "block", where: { part: key as Where["part"] }, before: clip(a ?? "", 1000), after: clip(b ?? "", 1000), representable: valid.success });
  }
  const a = before.blocks.map((x) => JSON.stringify(x)), b = Array.isArray(spec.blocks) ? spec.blocks.map((x) => JSON.stringify(x)) : [];
  for (const h of hunks(align(a, b, (x) => x), a.length, b.length)) {
    for (let k = 0; k < Math.max(h.a1 - h.a0, h.b1 - h.b0); k++) {
      const x = a[h.a0 + k], y = b[h.b0 + k];
      changes.push({ type: x && y ? "changed" : x ? "deleted" : "inserted", what: "block", where: x ? { block: h.a0 + k } : { after: h.a0 + k ? { block: h.a0 + k - 1 } : "start" }, ...x ? { before: clip(x, 1000) } : {}, ...y ? { after: clip(y, 1000) } : {}, representable: valid.success, ...valid.success ? {} : { reason: "The edited spec does not validate; ask the user what they meant." } });
    }
  }
  return { changes: changes.slice(0, MAX_CHANGES), comments: [], tracked_changes: [], annotations: [], notes: valid.success ? [] : [`The edited spec does not validate: ${valid.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`] };
}

// ---------------------------------------------------------------------------
// Conflicts: two edited files of one revision whose text edits differ at the
// same place (a block, or a page of a Typst design) or where only one has edits.
export interface Conflict { where: Where; files: { path: string; edits: { before: string; after: string }[] }[] }
export function conflicts(files: { path: string; changes: Change[] }[]): Conflict[] {
  const summary = (changes: Change[]) => {
    const places = new Map<string, { where: Where; deleted: Set<string>; added: Set<string>; edits: { before: string; after: string }[] }>();
    for (const c of changes) {
      if (!["text", "cell", "row", "table", "page"].includes(c.what)) continue;
      const w = c.where, base: Where = w.page !== undefined && w.block === undefined && !w.part ? { page: w.page } : w.part === "header" || w.part === "footer" || w.part === "title" || w.part === "subtitle" ? { part: w.part } : w.block !== undefined ? { block: w.block } : w.after && w.after !== "start" && w.after.block !== undefined ? { block: w.after.block } : {};
      const key = JSON.stringify(base), entry = places.get(key) ?? { where: base, deleted: new Set(), added: new Set(), edits: [] };
      const pairs = c.before !== undefined && c.after !== undefined ? wordEdits(c.before, c.after) : [{ before: c.before ?? "", after: c.after ?? "" }];
      for (const p of pairs) { p.before.split(/\s+/).filter(Boolean).forEach((t) => entry.deleted.add(t)); p.after.split(/\s+/).filter(Boolean).forEach((t) => entry.added.add(t)); }
      if (entry.edits.length < 5) entry.edits.push(...pairs.slice(0, 5 - entry.edits.length));
      places.set(key, entry);
    }
    return places;
  };
  const sums = files.map((f) => summary(f.changes)), out: Conflict[] = [];
  const sig = (e: { deleted: Set<string>; added: Set<string> } | undefined) => e ? `${[...e.deleted].sort().join(" ")}→${[...e.added].sort().join(" ")}` : "";
  for (let i = 0; i < files.length; i++) for (let j = i + 1; j < files.length; j++) {
    for (const key of new Set([...sums[i]!.keys(), ...sums[j]!.keys()])) {
      const a = sums[i]!.get(key), b = sums[j]!.get(key);
      if (sig(a) === sig(b)) continue;
      out.push({ where: (a ?? b)!.where, files: [{ path: files[i]!.path, edits: a?.edits ?? [] }, { path: files[j]!.path, edits: b?.edits ?? [] }] });
    }
  }
  return out.slice(0, 50);
}
