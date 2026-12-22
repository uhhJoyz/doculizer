// Forms. A PDF's fillable fields as pdf.js reads them; the layout of a form
// without fields (labels, rules, checkboxes, rows) for placing entries; the check
// of those entries' boxes; the form's own fields copied into its recreation in
// Typst, which is what gets filled; and the two ways it is filled: its fields
// set with pdf-lib, appearances generated, or the entries' text drawn onto its
// pages. Also the copy of a PDF with its annotations' appearances drawn into the
// page content, so renderers that draw page content only (Typst) show what a PDF
// viewer shows, and the copy without its fields that a recreation reproduces.
//
// Positions follow read_source: points on the page as displayed (rotation and
// crop box applied), origin top left, y down. A field's rect is the PDF's own
// [left, bottom, right, top] in page coordinates, y up.
import { z } from "zod";
import {
  PDFAcroButton, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObjectCopier, PDFRef, PDFStream, PDFTextField, PDFDropdown, PDFOptionList,
  StandardFonts, concatTransformationMatrix, degrees, drawObject, popGraphicsState, pushGraphicsState, rgb, type PDFFont, type PDFObject, type PDFPage,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { Graphics, Page, Pdf } from "./pdf.js";
import { text } from "./model.js";
import { revisionShape } from "./recreate.js";
import { ToolError } from "./process.js";

export type Rect = [left: number, bottom: number, right: number, top: number];
export type Bounds = [x0: number, top: number, x1: number, bottom: number];
export interface Box { x: number; y: number; width: number; height: number }
const r1 = (n: number) => Math.round(n * 10) / 10, r2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// The page as displayed: its crop box (within the media box) turned by /Rotate.
export interface Frame { width: number; height: number; rotation: 0 | 90 | 180 | 270; view: Rect }
const quarter = (angle: number) => ((Math.round(angle / 90) % 4 + 4) % 4) * 90 as Frame["rotation"];
const frame = (view: Rect, angle: number): Frame => {
  const rotation = quarter(angle), w = view[2] - view[0], h = view[3] - view[1];
  return { width: rotation % 180 ? h : w, height: rotation % 180 ? w : h, rotation, view };
};
export const pdfjsFrame = (page: Page) => frame(page.view as Rect, page.rotate);
function libFrame(page: PDFPage): Frame {
  const crop = page.getCropBox(), media = page.getMediaBox();
  const view: Rect = [Math.max(crop.x, media.x), Math.max(crop.y, media.y), Math.min(crop.x + crop.width, media.x + media.width), Math.min(crop.y + crop.height, media.y + media.height)];
  return frame(view, page.getRotation().angle);
}
// Page coordinates (y up) to displayed ones and back, as pdf.js's viewport maps them.
export function shown(f: Frame, x: number, y: number): [number, number] {
  const [x0, y0, x1, y1] = f.view;
  return f.rotation === 90 ? [y - y0, x - x0] : f.rotation === 180 ? [x1 - x, y - y0] : f.rotation === 270 ? [y1 - y, x1 - x] : [x - x0, y1 - y];
}
export function unshown(f: Frame, x: number, y: number): [number, number] {
  const [x0, y0, x1, y1] = f.view;
  return f.rotation === 90 ? [y + x0, x + y0] : f.rotation === 180 ? [x1 - x, y + y0] : f.rotation === 270 ? [x1 - y, y1 - x] : [x + x0, y1 - y];
}
const shownBox = (f: Frame, r: Rect): Box => {
  const [a, b] = shown(f, r[0], r[1]), [c, d] = shown(f, r[2], r[3]);
  return { x: r2(Math.min(a, c)), y: r2(Math.min(b, d)), width: r2(Math.abs(c - a)), height: r2(Math.abs(d - b)) };
};
const normal = (r: unknown): Rect => { const [a = 0, b = 0, c = 0, d = 0] = Array.isArray(r) ? r.map(Number) : []; return [r2(Math.min(a, c)), r2(Math.min(b, d)), r2(Math.max(a, c)), r2(Math.max(b, d))]; };

// ---------------------------------------------------------------------------
// Fillable fields
export const FIELD_TYPES = ["text", "checkbox", "radio_group", "choice", "signature", "button"] as const;
export interface FormField {
  field_id: string; type: (typeof FIELD_TYPES)[number]; page: number;
  rect?: Rect; box?: Box; // a radio group's positions are its options'
  value: string | string[] | null;
  label?: string; // the form's own description of the field (its tooltip)
  checked_value?: string; unchecked_value?: string;
  radio_options?: { value: string; page: number; rect: Rect; box: Box }[];
  choice_options?: { value: string; text: string }[];
  multiline?: true; max_length?: number; multi_select?: true; editable?: true; required?: true; read_only?: true; hidden?: true;
}
interface Widget { page: number; rect: Rect; box: Box; data: Record<string, any> }
// Every field of the document from its widgets, grouped by fully qualified name
// and sorted by page, then top to bottom and left to right. A check box whose
// widgets turn on different values is a choice of one, like a radio group.
export async function formFields(doc: Pdf): Promise<FormField[]> {
  const widgets = new Map<string, Widget[]>();
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    try {
      const f = pdfjsFrame(page);
      for (const data of await page.getAnnotations() as Record<string, any>[]) {
        if (data.subtype !== "Widget" || typeof data.fieldName !== "string" || !data.fieldName) continue;
        const rect = normal(data.rect), list = widgets.get(data.fieldName) ?? [];
        list.push({ page: n, rect, box: shownBox(f, rect), data });
        widgets.set(data.fieldName, list);
      }
    } finally { page.cleanup(); }
  }
  const text = (v: unknown) => typeof v === "string" ? v : null;
  const fields = [...widgets].map(([id, list]): FormField => {
    const first = list[0]!, d = first.data;
    const flags = {
      ...list.some((w) => w.data.required) ? { required: true as const } : {}, ...list.some((w) => w.data.readOnly) ? { read_only: true as const } : {},
      ...list.every((w) => w.data.hidden) ? { hidden: true as const } : {}, ...text(d.alternativeText)?.trim() ? { label: d.alternativeText.trim().slice(0, 500) } : {},
    };
    const place = { page: first.page, rect: first.rect, box: first.box };
    if (d.fieldType === "Btn" && !d.pushButton) {
      const on = [...new Set(list.map((w) => String((d.radioButton ? w.data.buttonValue : w.data.exportValue) ?? "")).filter((v) => v && v !== "Off"))];
      const value = text(d.fieldValue) ?? null;
      if (d.checkBox && on.length <= 1) return { field_id: id, type: "checkbox", ...place, value: value === on[0] ? on[0]! : "Off", checked_value: on[0] ?? "Yes", unchecked_value: "Off", ...flags };
      return {
        field_id: id, type: "radio_group", page: first.page, value: value && value !== "Off" ? value : null,
        radio_options: list.flatMap((w) => { const v = String((w.data.radioButton ? w.data.buttonValue : w.data.exportValue) ?? ""); return v && v !== "Off" ? [{ value: v, page: w.page, rect: w.rect, box: w.box }] : []; }), ...flags,
      };
    }
    if (d.fieldType === "Ch") {
      const options = (Array.isArray(d.options) ? d.options : []).map((o: { exportValue?: unknown; displayValue?: unknown }) => ({ value: String(o.exportValue ?? o.displayValue ?? ""), text: String(o.displayValue ?? o.exportValue ?? "") }));
      const value = Array.isArray(d.fieldValue) ? d.fieldValue.map(String) : text(d.fieldValue);
      return { field_id: id, type: "choice", ...place, value: d.multiSelect ? (Array.isArray(value) ? value : value ? [value] : []) : Array.isArray(value) ? value[0] ?? null : value || null, choice_options: options, ...d.multiSelect ? { multi_select: true as const } : {}, ...d.combo && d.fieldFlags & 1 << 18 ? { editable: true as const } : {}, ...flags };
    }
    if (d.fieldType === "Tx") return { field_id: id, type: "text", ...place, value: text(d.fieldValue) ?? "", ...d.multiLine ? { multiline: true as const } : {}, ...d.maxLen > 0 ? { max_length: d.maxLen } : {}, ...flags };
    return { field_id: id, type: d.fieldType === "Sig" ? "signature" : "button", ...place, value: null, ...flags };
  });
  const top = (f: FormField) => f.box ?? f.radio_options?.[0]?.box ?? { x: 0, y: 0 };
  return fields.sort((a, b) => a.page - b.page || top(a).y - top(b).y || top(a).x - top(b).x);
}

// ---------------------------------------------------------------------------
// A form without fields, as structure: every word as a label, horizontal rules
// (entry lines, box edges, row dividers), small squares that are checkboxes, and
// the rows between rules spanning half the page or more.
export const MIN_RULE = 20;
export interface FormStructure {
  labels: { text: string; x0: number; top: number; x1: number; bottom: number }[];
  lines: { y: number; x0: number; x1: number }[];
  checkboxes: { x0: number; top: number; x1: number; bottom: number; center_x: number; center_y: number }[];
  row_boundaries: { row_top: number; row_bottom: number; row_height: number }[];
}
export function formStructure(g: Graphics, pageWidth: number): FormStructure {
  const labels = g.words.filter((w) => w.text.trim()).map((w) => ({ text: w.text, x0: r1(w.x), top: r1(w.y), x1: r1(w.x + w.width), bottom: r1(w.y + w.height) }));
  // Horizontal edges within 2 pt of each other are one rule (a thin bar has two).
  const edges = g.segments.filter(([x1, y1, x2, y2]) => Math.abs(y1 - y2) < 0.5 && Math.abs(x1 - x2) >= 1).map(([x1, y1, x2, y2]) => ({ y: (y1 + y2) / 2, x0: Math.min(x1, x2), x1: Math.max(x1, x2) })).sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const merged: { y: number; ys: number[]; x0: number; x1: number }[] = [];
  for (const e of edges) {
    // Rules are made in y order: only the last few can be this close.
    let same: (typeof merged)[number] | undefined;
    for (let k = merged.length - 1; k >= 0 && merged[k]!.y >= e.y - 3; k--) { const m = merged[k]!; if (Math.abs(m.y - e.y) <= 2 && e.x0 <= m.x1 + 1 && e.x1 >= m.x0 - 1) { same = m; break; } }
    if (same) { same.ys.push(e.y); same.y = same.ys.reduce((a, b) => a + b, 0) / same.ys.length; same.x0 = Math.min(same.x0, e.x0); same.x1 = Math.max(same.x1, e.x1); }
    else merged.push({ ...e, ys: [e.y] });
  }
  const lines = merged.filter((m) => m.x1 - m.x0 >= MIN_RULE).map((m) => ({ y: r1(m.y), x0: r1(m.x0), x1: r1(m.x1) })).sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const seen = new Set<string>(), checkboxes: FormStructure["checkboxes"] = [];
  for (const s of g.shapes) {
    if (s.kind !== "rect" || s.width < 5 || s.width > 15 || s.height < 5 || s.height > 15 || Math.abs(s.width - s.height) >= 2) continue;
    const key = `${Math.round(s.x)},${Math.round(s.y)},${Math.round(s.width)}`;
    if (seen.has(key)) continue; // filled and stroked separately
    seen.add(key);
    checkboxes.push({ x0: r1(s.x), top: r1(s.y), x1: r1(s.x + s.width), bottom: r1(s.y + s.height), center_x: r1(s.x + s.width / 2), center_y: r1(s.y + s.height / 2) });
  }
  const ys = [...new Set(lines.filter((l) => l.x1 - l.x0 > pageWidth / 2).map((l) => l.y))].sort((a, b) => a - b);
  const row_boundaries = ys.slice(1).map((y, i) => ({ row_top: ys[i]!, row_bottom: y, row_height: r1(y - ys[i]!) }));
  return { labels, lines, checkboxes: checkboxes.sort((a, b) => a.top - b.top || a.x0 - b.x0), row_boundaries };
}

// ---------------------------------------------------------------------------
// Entries for a form without fields (fields.json): per page, the coordinate
// system its boxes use, and per entry the label's and entry's boxes
// [x0, top, x1, bottom] (y down) and the text to write.
export const MAX_ENTRIES = 500, DEFAULT_FONT_SIZE = 10, LINE_SPACING = 1.2;
const coordinate = z.number().min(0).max(100000);
const bounds = z.tuple([coordinate, coordinate, coordinate, coordinate]);
export const formLayoutSchema = z.object({
  pages: z.array(z.object({
    page_number: z.number().int().min(1).max(2000),
    pdf_width: z.number().positive().max(14400).optional().describe("Page width in points, when this page's boxes are in PDF points (form_structure)"),
    pdf_height: z.number().positive().max(14400).optional(),
    image_width: z.number().int().positive().max(100000).optional().describe("Page image width in pixels, when this page's boxes are in pixels of that image (get_page_preview's page_width)"),
    image_height: z.number().int().positive().max(100000).optional(),
  }).strict()).min(1).max(200).describe("Each page with entries and its coordinate system: pdf_width and pdf_height, or image_width and image_height; one system for the whole file"),
  form_fields: z.array(z.object({
    page_number: z.number().int().min(1).max(2000),
    description: z.string().min(1).max(500).describe("What the entry is, such as 'Last name entry field'"),
    field_label: z.string().max(500).optional().describe("The form's label for it"),
    label_bounding_box: bounds.optional().describe("The label's box [x0, top, x1, bottom], y down"),
    entry_bounding_box: bounds.describe("Where the entry goes, [x0, top, x1, bottom], y down"),
    entry_text: z.object({
      text: z.string().max(2000).describe("What to write; for a checkbox, X"),
      font_size: z.number().min(4).max(72).optional().describe(`Points; default ${DEFAULT_FONT_SIZE}`),
      font_color: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional().describe("Hex color; default black"),
    }).strict().optional(),
  }).strict()).min(1).max(MAX_ENTRIES),
}).strict();
export type FormLayout = z.infer<typeof formLayoutSchema>;
// An entry ready to draw: its box in displayed points and its laid-out lines.
export interface PlacedEntry { index: number; page: number; box: Bounds; lines: string[]; size: number; color: string; font: "helvetica" | "unicode"; center: boolean }

// Text as it is drawn: NFC, tabs as spaces, control and invisible characters
// dropped, one string per line. Characters are otherwise kept exactly: what
// Helvetica lacks, Noto Sans draws.
export const drawable = (text: string) => text.normalize("NFC").replace(/\r\n?/g, "\n").replace(/[\u00ad\u200b-\u200f\u2060\u061c\u202a-\u202e\u2066-\u2069\ufeff\ufe0e\ufe0f]/g, "")
  .replace(/\t/g, " ").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "").replace(/\s+$/, "").split("\n");

// The fonts entries and field values are written in: Helvetica (a standard PDF
// font, nothing embedded) for text it can encode, else the bundled Noto Sans,
// embedded whole (pdf-lib's subsets of it draw no glyphs). pick returns the
// characters neither has instead.
export class EntryFonts {
  private helvetica?: PDFFont; private unicode?: PDFFont; private helveticaSet?: Set<number>; private unicodeSet?: Set<number>;
  constructor(private readonly doc: PDFDocument, private readonly unicodeBytes: Uint8Array | null) {}
  static async open(doc: PDFDocument, unicodeBytes: Uint8Array | null) {
    const fonts = new EntryFonts(doc, unicodeBytes);
    fonts.helvetica = await doc.embedFont(StandardFonts.Helvetica); fonts.helveticaSet = new Set(fonts.helvetica.getCharacterSet());
    return fonts;
  }
  async pick(text: string): Promise<{ font: PDFFont; kind: "helvetica" | "unicode" } | { missing: string[] }> {
    const chars = [...new Set([...text.replace(/[\n ]/g, "")])];
    if (chars.every((c) => this.helveticaSet!.has(c.codePointAt(0)!))) return { font: this.helvetica!, kind: "helvetica" };
    if (this.unicodeBytes && !this.unicode) { this.doc.registerFontkit(fontkit); this.unicode = await this.doc.embedFont(this.unicodeBytes, { subset: false }); this.unicodeSet = new Set(this.unicode.getCharacterSet()); }
    const missing = chars.filter((c) => !this.helveticaSet!.has(c.codePointAt(0)!) && !this.unicodeSet?.has(c.codePointAt(0)!));
    return missing.length ? { missing } : { font: this.unicode!, kind: "unicode" };
  }
}
// Lines of text that fit a width, breaking between words, and inside a word too long for a line.
function wrap(line: string, font: PDFFont, size: number, width: number): string[] {
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width + 0.01;
  if (fits(line)) return [line];
  const out = [""];
  for (const word of line.split(" ").filter(Boolean)) {
    const joined = out.at(-1) ? `${out.at(-1)} ${word}` : word;
    if (fits(joined)) { out[out.length - 1] = joined; continue; }
    if (out.at(-1)) out.push("");
    for (const c of word) { if (out.at(-1) && !fits(out.at(-1)! + c)) out.push(""); out[out.length - 1] += c; }
  }
  return out;
}
const height = (lines: number, size: number) => size * (1 + LINE_SPACING * (lines - 1));

// Check every entry and return all errors at once: each page's coordinate system
// (one per file, matching the real page), boxes inside the page with x0 < x1 and
// top < bottom, no two boxes on a page overlapping, entry boxes tall enough for
// their font size and their wrapped text, and characters the fonts can draw.
// pages are the file's displayed page sizes. Image coordinates convert to PDF
// points as pdf_x = image_x * pdf_width / image_width (likewise y).
export async function checkLayout(layout: FormLayout, pages: { width: number; height: number }[], fonts: EntryFonts): Promise<{ errors: string[]; entries: PlacedEntry[]; system: "pdf" | "image" | "mixed" }> {
  const errors: string[] = [], entries: PlacedEntry[] = [];
  const declared = new Map<number, FormLayout["pages"][number]>();
  for (const p of layout.pages) {
    if (declared.has(p.page_number)) errors.push(`pages lists page ${p.page_number} twice.`);
    declared.set(p.page_number, p);
    const pdf = p.pdf_width !== undefined || p.pdf_height !== undefined, image = p.image_width !== undefined || p.image_height !== undefined;
    if (pdf === image) errors.push(`Page ${p.page_number}: give either pdf_width and pdf_height (boxes in PDF points) or image_width and image_height (boxes in image pixels), not ${pdf ? "both" : "neither"}.`);
    else if (pdf ? p.pdf_width === undefined || p.pdf_height === undefined : p.image_width === undefined || p.image_height === undefined) errors.push(`Page ${p.page_number}: give both ${pdf ? "pdf_width and pdf_height" : "image_width and image_height"}.`);
    const real = pages[p.page_number - 1];
    if (!real) { errors.push(`Page ${p.page_number} does not exist: the file has ${pages.length} page(s).`); continue; }
    if (pdf && p.pdf_width !== undefined && p.pdf_height !== undefined && (Math.abs(p.pdf_width - real.width) > 1 || Math.abs(p.pdf_height - real.height) > 1))
      errors.push(`Page ${p.page_number} is ${r2(real.width)} x ${r2(real.height)} points as displayed, not ${p.pdf_width} x ${p.pdf_height}: use the page's size from form_structure or open_source.`);
    if (image && p.image_width && p.image_height && Math.abs(p.image_width / p.image_height - real.width / real.height) > 0.02 * real.width / real.height)
      errors.push(`Page ${p.page_number}: an image of ${p.image_width} x ${p.image_height} pixels does not have the page's proportions (${r2(real.width)} x ${r2(real.height)} points). Use the full page image's page_width and page_height from get_page_preview, not a zoomed crop's.`);
  }
  const systems = new Set([...declared.values()].map((p) => p.pdf_width !== undefined ? "pdf" : "image"));
  if (systems.size > 1) errors.push("Use one coordinate system for the whole file: convert every image coordinate to PDF points (pdf_x = image_x * pdf_width / image_width, pdf_y = image_y * pdf_height / image_height) and give every page pdf_width and pdf_height.");
  const name = (i: number) => `form_fields[${i}] ("${layout.form_fields[i]!.description.slice(0, 80)}")`;
  const boxes: { i: number; page: number; kind: "label" | "entry"; b: Bounds }[] = [];
  for (const [i, f] of layout.form_fields.entries()) {
    const p = declared.get(f.page_number), real = pages[f.page_number - 1];
    if (!p) { errors.push(`${name(i)} is on page ${f.page_number}, which pages doesn't list: add it with its coordinate system.`); continue; }
    if (!real) continue; // reported with the page
    // Points per unit of this page's coordinates.
    const sx = p.image_width ? real.width / p.image_width : 1, sy = p.image_height ? real.height / p.image_height : 1;
    const toPoints = (b: Bounds): Bounds => [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy];
    const limit = p.image_width && p.image_height ? [p.image_width, p.image_height] : [real.width, real.height];
    let usable = true;
    for (const [kind, b] of [["label", f.label_bounding_box], ["entry", f.entry_bounding_box]] as const) {
      if (!b) continue;
      if (b[0] >= b[2] || b[1] >= b[3]) { errors.push(`${name(i)}: the ${kind} box [${b.join(", ")}] must be [x0, top, x1, bottom] with x0 < x1 and top < bottom (y grows downward).`); usable &&= kind !== "entry"; continue; }
      if (b[2] > limit[0]! + 0.5 || b[3] > limit[1]! + 0.5) { errors.push(`${name(i)}: the ${kind} box [${b.join(", ")}] reaches outside the page (${limit[0]} x ${limit[1]}${p.image_width ? " pixels" : " points"}).`); usable &&= kind !== "entry"; continue; }
      boxes.push({ i, page: f.page_number, kind, b });
    }
    if (!usable || !f.entry_text || !drawable(f.entry_text.text).join("").trim()) continue;
    const box = toPoints(f.entry_bounding_box), size = f.entry_text.font_size ?? DEFAULT_FONT_SIZE, w = box[2] - box[0], h = box[3] - box[1];
    const lines = drawable(f.entry_text.text), picked = await fonts.pick(lines.join("\n"));
    if ("missing" in picked) { errors.push(`${name(i)}: no bundled font can draw ${picked.missing.slice(0, 10).map((c) => `"${c}" (U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`).join(", ")}. Ask the user how to write it; never change their text silently.`); continue; }
    if (h + 0.01 < size) { errors.push(`${name(i)}: the entry box is ${r1(h)} points tall, too short for ${size}-point text. Make the box taller or the font smaller.`); continue; }
    const wrapped = lines.flatMap((line) => wrap(line, picked.font, size, w));
    if (height(wrapped.length, size) > h + 0.01) { errors.push(`${name(i)}: the text needs ${wrapped.length} lines (${r1(height(wrapped.length, size))} points) at ${size} points in a box ${r1(w)} points wide, but the box is ${r1(h)} points tall. Make the box larger or the font smaller.`); continue; }
    const color = (f.entry_text.font_color ?? "000000").replace(/^#/, "").toUpperCase();
    entries.push({ index: i, page: f.page_number, box: box.map(r2) as Bounds, lines: wrapped, size, color, font: picked.kind, center: wrapped.length === 1 && [...wrapped[0]!].length === 1 && w <= 2 * size });
  }
  const overlap = (a: Bounds, b: Bounds) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
    const x = boxes[a]!, y = boxes[b]!;
    if (x.page !== y.page || !overlap(x.b, y.b)) continue;
    errors.push(x.i === y.i ? `${name(x.i)}: its label and entry boxes overlap ([${x.b.join(", ")}] and [${y.b.join(", ")}]).`
      : `The ${x.kind} box of ${name(x.i)} [${x.b.join(", ")}] overlaps the ${y.kind} box of ${name(y.i)} [${y.b.join(", ")}].`);
  }
  return { errors, entries, system: systems.size > 1 ? "mixed" : systems.has("image") ? "image" : "pdf" };
}

// Write placed entries onto the pages as text in the page content, where Typst,
// pdf.js and every viewer and printer draw it the same way (a FreeText
// annotation's look is left to each viewer, and renderers drawing only page
// content, Typst among them, leave it out).
export async function drawEntries(doc: PDFDocument, entries: PlacedEntry[], fonts: EntryFonts) {
  for (const e of entries) {
    const page = doc.getPage(e.page - 1), f = libFrame(page), picked = await fonts.pick(e.lines.join("\n"));
    if ("missing" in picked) throw new ToolError("An entry has characters no bundled font can draw."); // checked before
    const font = picked.font, [x0, top, x1, bottom] = e.box, cap = 0.72 * e.size;
    const color = rgb(...[0, 2, 4].map((k) => parseInt(e.color.slice(k, k + 2), 16) / 255) as [number, number, number]);
    // One line sits centered on its cap height; several start at the top.
    let baseline = e.lines.length === 1 ? (top + bottom) / 2 + cap / 2 : top + (e.size + cap) / 2;
    for (const line of e.lines) {
      const x = e.center ? (x0 + x1) / 2 - font.widthOfTextAtSize(line, e.size) / 2 : x0, [px, py] = unshown(f, x, baseline);
      if (line) page.drawText(line, { x: px, y: py, size: e.size, font, color, rotate: degrees(f.rotation) });
      baseline += LINE_SPACING * e.size;
    }
  }
}

// ---------------------------------------------------------------------------
// Filling fields
export const fillValueSchema = z.object({
  field_id: z.string().min(1).max(500).describe("field_id from read_source mode fields"),
  page: z.number().int().min(1).max(2000).describe("The field's page from read_source"),
  value: z.union([z.string().max(10000), z.array(z.string().max(1000)).max(100)]).describe("Text; for a checkbox its checked_value or unchecked_value; for a radio group one of its radio_options' value; for a choice one of its choice_options' value (a list for a multi_select choice)"),
  description: z.string().max(500).optional().describe("What the field is, for your own checking"),
}).strict();
export type FillValue = z.infer<typeof fillValueSchema>;
const state = (v: string) => v.replace(/^\//, "");
// Every problem with the values at once: unknown fields, wrong pages, repeated
// fields, values a field can't take, text that doesn't fit its limits or fonts.
export async function checkValues(fields: FormField[], values: FillValue[], fonts: EntryFonts): Promise<string[]> {
  const byId = new Map(fields.map((f) => [f.field_id, f])), errors: string[] = [], seen = new Set<string>();
  const list = (vs: string[]) => vs.slice(0, 30).map((v) => JSON.stringify(v)).join(", ") + (vs.length > 30 ? ", …" : "");
  for (const [i, v] of values.entries()) {
    const at = `values[${i}] (${JSON.stringify(v.field_id)})`, f = byId.get(v.field_id);
    if (!f) {
      const near = fields.filter((x) => x.field_id.toLowerCase() === v.field_id.toLowerCase() || x.field_id.endsWith(`.${v.field_id}`)).map((x) => x.field_id);
      errors.push(`${at}: no field has this field_id.${near.length ? ` Did you mean ${list(near)}?` : " Use the field_id values read_source mode fields returns."}`);
      continue;
    }
    if (seen.has(f.field_id)) errors.push(`${at}: this field is given more than once.`);
    seen.add(f.field_id);
    const pages = [...new Set([f.page, ...f.radio_options?.map((o) => o.page) ?? []])];
    if (!pages.includes(v.page)) errors.push(`${at}: the field is on page ${pages.join(" and ")}, not page ${v.page}.`);
    if (f.read_only) { errors.push(`${at}: the field is read-only; the form doesn't let it be filled.`); continue; }
    const one = typeof v.value === "string" ? v.value : null;
    if (f.type === "signature") { errors.push(`${at}: a signature field is signed by the user in their PDF viewer; Doculizer never signs.`); continue; }
    if (f.type === "button") { errors.push(`${at}: a push button holds no value.`); continue; }
    if (f.type === "checkbox") {
      if (one === null || ![f.checked_value, f.unchecked_value].includes(state(one))) errors.push(`${at}: a checkbox takes its checked_value ${JSON.stringify(f.checked_value)} or its unchecked_value ${JSON.stringify(f.unchecked_value)}, not ${JSON.stringify(v.value)}.`);
    } else if (f.type === "radio_group") {
      const options = f.radio_options!.map((o) => o.value);
      if (one === null || !options.includes(state(one))) errors.push(`${at}: a radio group takes one of its radio_options' values ${list(options)}, not ${JSON.stringify(v.value)}.`);
    } else if (f.type === "choice") {
      const options = f.choice_options!.map((o) => o.value), chosen = typeof v.value === "string" ? [v.value] : v.value;
      if (typeof v.value !== "string" && !f.multi_select) errors.push(`${at}: this choice takes one value, not a list.`);
      const unknown = chosen.filter((c) => !options.includes(c));
      if (unknown.length && !(f.editable && chosen.length === 1)) {
        const byText = unknown.map((c) => f.choice_options!.find((o) => o.text === c)).filter((o) => !!o);
        errors.push(`${at}: ${list(unknown)} ${unknown.length > 1 ? "are" : "is"} not among the choice_options' values ${list(options)}.${byText.length ? ` Pass the value, not the text: ${byText.map((o) => `${JSON.stringify(o.value)} for ${JSON.stringify(o.text)}`).join(", ")}.` : ""}`);
      } else if (f.editable && unknown.length) {
        const picked = await fonts.pick(chosen[0]!);
        if ("missing" in picked) errors.push(`${at}: no bundled font can draw ${list(picked.missing)}. Ask the user how to write it.`);
      }
    } else {
      if (one === null) { errors.push(`${at}: a text field takes a string.`); continue; }
      const text = drawable(one);
      if (f.max_length && [...one].length > f.max_length) errors.push(`${at}: the field holds at most ${f.max_length} characters; this value has ${[...one].length}. Ask the user how to shorten it.`);
      if (text.length > 1 && !f.multiline) errors.push(`${at}: the field holds one line; the value has line breaks.`);
      const picked = await fonts.pick(text.join("\n"));
      if ("missing" in picked) errors.push(`${at}: no bundled font can draw ${list(picked.missing)}. Ask the user how to write it; never change their text silently.`);
    }
  }
  return errors;
}

// Set the values (checked first) in the fields of the form's recreation with
// pdf-lib and give the changed fields appearances, so every viewer shows them.
// The fields stay fillable unless flattened.
export async function fillFields(doc: PDFDocument, fields: FormField[], values: FillValue[], fonts: EntryFonts): Promise<void> {
  const form = doc.getForm(), byId = new Map(fields.map((f) => [f.field_id, f]));
  for (const v of values) {
    const info = byId.get(v.field_id)!, field = form.getFieldMaybe(v.field_id);
    if (!field) throw new ToolError(`pdf-lib cannot find the field ${JSON.stringify(v.field_id)} that pdf.js reads in this PDF; nothing was written.`);
    if (info.type === "checkbox" || info.type === "radio_group") {
      // A button's value is a widget's export value (its /Opt entry, else the
      // name of its on state, as pdf.js reads it): the field takes that widget's
      // on state, and every widget with that state turns on.
      const acro = field.acroField as PDFAcroButton, widgets = acro.getWidgets(), exported = acro.getExportValues?.();
      const value = state(v.value as string), k = value === "Off" ? -1 : widgets.findIndex((w, i) => (exported?.[i]?.decodeText() ?? w.getOnValue()?.decodeText()) === value);
      const on = k >= 0 ? widgets[k]!.getOnValue() ?? PDFName.of(value) : PDFName.of("Off");
      acro.dict.set(PDFName.of("V"), on);
      for (const widget of widgets) widget.setAppearanceState(widget.getOnValue() === on ? on : PDFName.of("Off"));
    } else if (info.type === "choice") {
      const chosen = typeof v.value === "string" ? [v.value] : v.value;
      if (!(field instanceof PDFDropdown || field instanceof PDFOptionList)) throw new ToolError(`pdf-lib reads ${v.field_id} as another kind of field; nothing was written.`);
      // The value is the options' export values (pdf-lib would take their
      // display text); the appearance shows their display text.
      const options = field.acroField.getOptions(), dict = field.acroField.dict, index = (c: string) => options.findIndex((o) => o.value.decodeText() === c);
      const set = (texts: string[]) => dict.set(PDFName.of("V"), texts.length === 1 ? PDFHexString.fromText(texts[0]!) : doc.context.obj(texts.map((t) => PDFHexString.fromText(t))));
      const shown = chosen.map((c) => options[index(c)]?.display?.decodeText() ?? c), picked = await fonts.pick(shown.join("\n"));
      set(shown);
      if (!("missing" in picked)) field.updateAppearances(picked.font);
      set(chosen);
      const indices = chosen.map(index).filter((i) => i >= 0).sort((a, b) => a - b);
      if (indices.length) dict.set(PDFName.of("I"), doc.context.obj(indices)); else dict.delete(PDFName.of("I"));
    } else {
      if (!(field instanceof PDFTextField)) throw new ToolError(`pdf-lib reads ${v.field_id} as another kind of field; nothing was written.`);
      const text = drawable(v.value as string).join("\n"), picked = await fonts.pick(text);
      if ("missing" in picked) throw new ToolError(`No bundled font can draw the value of ${v.field_id}; nothing was written.`); // checked before
      field.setText(text);
      field.updateAppearances(picked.font);
    }
  }
}
// The values a filled form still lacks: required fields left empty.
export const unfilledRequired = (fields: FormField[], values: FillValue[]) => {
  const given = new Map(values.map((v) => [v.field_id, v.value]));
  const empty = (f: FormField) => { const v = given.get(f.field_id) ?? f.value; return v === null || v === "" || v === "Off" || (Array.isArray(v) && !v.length); };
  return fields.filter((f) => f.required && !f.read_only && f.type !== "button" && empty(f)).map((f) => f.field_id);
};

// ---------------------------------------------------------------------------
// The form's fields copied into its recreation (the same pages at the same
// sizes), which is then filled and stays fillable: every field with its name,
// type, flags, options, value and default appearance, and each widget with its
// appearances at the same place on the displayed page, turned with it where the
// form's page has a /Rotate the recreation's lacks. Field actions (scripts,
// calculations, submit buttons) stay behind, and so does a signature's value.
// Returns notes on what stayed behind.
const COPY_NOTES = {
  actions: "The form's field actions (scripts, calculations, submit buttons) were not copied: the filled form runs no code and sends nothing.",
  signature: "The form's digital signature was not copied: whoever signed it must sign the filled form again.",
};
export function copyFields(from: PDFDocument, to: PDFDocument): string[] {
  const name = PDFName.of, acro = from.catalog.lookupMaybe(name("AcroForm"), PDFDict), roots = acro?.lookupMaybe(name("Fields"), PDFArray);
  if (!acro || !roots) return [];
  const copier = PDFObjectCopier.for(from.context, to.context), sources = from.getPages(), targets = to.getPages(), notes = new Set<string>(), turned = new Set<PDFStream>();
  // Each widget's page: the one listing it in /Annots, else its /P.
  const pageOf = new Map<string, number>();
  sources.forEach((page, i) => { pageOf.set(page.ref.toString(), i); for (const a of page.node.Annots()?.asArray() ?? []) if (a instanceof PDFRef && !pageOf.has(a.toString())) pageOf.set(a.toString(), i); });
  const numbers = (a: PDFArray | undefined) => a?.asArray().map((v) => v instanceof PDFNumber ? v.asNumber() : NaN);
  const place = (item: PDFObject, dict: PDFDict, out: PDFDict, ref: PDFRef) => {
    const p = dict.get(name("P")), index = pageOf.get(item instanceof PDFRef ? item.toString() : "") ?? (p instanceof PDFRef ? pageOf.get(p.toString()) : undefined);
    const target = index === undefined ? undefined : targets[index];
    if (!target) return;
    const a = libFrame(sources[index!]!), b = libFrame(target), map = (x: number, y: number) => unshown(b, ...shown(a, x, y));
    const r = normal(numbers(dict.lookupMaybe(name("Rect"), PDFArray))), [x0, y0] = map(r[0], r[1]), [x1, y1] = map(r[2], r[3]);
    out.set(name("Rect"), to.context.obj([Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)].map(r2)));
    if (a.rotation !== b.rotation) {
      // The turn from the form's page to the recreation's, applied after each
      // appearance's matrix (its box is then fitted onto the new rectangle), and
      // the widget's own rotation, which appearances made for new values follow.
      const [ox, oy] = map(0, 0), [ax, ay] = map(1, 0), [bx, by] = map(0, 1), t = [ax - ox, ay - oy, bx - ox, by - oy];
      const states = out.lookupMaybe(name("AP"), PDFDict)?.values().map((v) => to.context.lookup(v)).flatMap((v) => v instanceof PDFDict ? v.values().map((s) => to.context.lookup(s)) : [v]) ?? [];
      for (const s of states) {
        if (!(s instanceof PDFStream) || turned.has(s)) continue;
        turned.add(s);
        const m = numbers(s.dict.lookupMaybe(name("Matrix"), PDFArray)) ?? [1, 0, 0, 1, 0, 0];
        if (m.length !== 6 || m.some((v) => !Number.isFinite(v))) continue;
        s.dict.set(name("Matrix"), to.context.obj([m[0]! * t[0]! + m[1]! * t[2]!, m[0]! * t[1]! + m[1]! * t[3]!, m[2]! * t[0]! + m[3]! * t[2]!, m[2]! * t[1]! + m[3]! * t[3]!, m[4]! * t[0]! + m[5]! * t[2]!, m[4]! * t[1]! + m[5]! * t[3]!]));
      }
      const mk = out.lookupMaybe(name("MK"), PDFDict) ?? to.context.obj({});
      mk.set(name("R"), PDFNumber.of(quarter((mk.lookupMaybe(name("R"), PDFNumber)?.asNumber() ?? 0) - (a.rotation - b.rotation))));
      out.set(name("MK"), mk);
    }
    out.set(name("P"), target.ref);
    target.node.addAnnot(ref);
  };
  const left = ["P", "Parent", "Kids", "A", "AA", "OC", "StructParent"].map(name);
  // A field and its kids (fields or widgets), linked up again in the recreation.
  const copy = (item: PDFObject, parent: PDFRef | null, type: PDFName | undefined, signed: boolean, depth: number): PDFRef | null => {
    const dict = from.context.lookup(item);
    if (!(dict instanceof PDFDict) || depth > 32) return null;
    const own = dict.lookupMaybe(name("FT"), PDFName) ?? type, clone = dict.clone(), widget = dict.lookupMaybe(name("Subtype"), PDFName) === name("Widget");
    for (const k of left) clone.delete(k);
    if (dict.has(name("A")) || dict.has(name("AA"))) notes.add(COPY_NOTES.actions);
    if (own === name("Sig") && clone.has(name("V"))) { clone.delete(name("V")); clone.delete(name("Lock")); signed = true; notes.add(COPY_NOTES.signature); }
    if (widget && signed) { clone.delete(name("AP")); clone.delete(name("AS")); } // the signature's picture
    const out = copier.copy(clone) as PDFDict, ref = to.context.register(out);
    if (parent) out.set(name("Parent"), parent);
    const kids = dict.lookupMaybe(name("Kids"), PDFArray);
    if (kids) out.set(name("Kids"), to.context.obj(kids.asArray().map((k) => copy(k, ref, own, signed, depth + 1)).filter((k) => !!k)));
    if (widget) place(item, dict, out, ref);
    return ref;
  };
  const form = to.context.obj({ Fields: roots.asArray().map((root) => copy(root, null, undefined, false, 0)).filter((k) => !!k) });
  for (const k of ["DR", "DA", "Q", "NeedAppearances"]) { const v = acro.get(name(k)); if (v) form.set(name(k), copier.copy(v)); }
  to.catalog.set(name("AcroForm"), to.context.register(form));
  return [...notes];
}
// Each page's size as displayed, in points.
export const displayedSizes = (doc: PDFDocument) => doc.getPages().map((page) => { const f = libFrame(page); return { width: r2(f.width), height: r2(f.height) }; });

// ---------------------------------------------------------------------------
// Tool inputs. A form is filled on its recreation (design_typst with compare_to
// form) with its own fields copied in; the filled copy is a new design.
const key = z.string().regex(/^[a-f0-9]{32}\.[a-f0-9]{64}$/);
const sourceKey = key.describe("The source_key open_source returned for the form PDF");
const recreated = {
  source_key: sourceKey.optional().describe("The source_key open_source returned for the form PDF, with recreation_key. Omit both only to fill the same recreation again when revising or replacing a filled form"),
  recreation_key: key.optional().describe("The document_key of the form's recreation: a design_typst design whose compare_to { sources: [{ source_key }], form: true } passed"),
};
export const checkFormBoxesShape = {
  source_key: sourceKey,
  fields: formLayoutSchema.describe("The entries to write: pages with their coordinate system, and form_fields"),
  preview_page: z.number().int().min(1).max(2000).optional().describe("Also return this page's image with every entry box outlined in red and every label box in blue"),
};
export const fillFormShape = {
  ...recreated,
  values: z.array(fillValueSchema).min(1).max(MAX_ENTRIES).describe("A value for every field being filled"),
  flatten: z.boolean().default(false).describe("Turn the fields into fixed page content so the values can't be changed; only when the user asks"),
  title: text.min(1).max(300).optional().describe("Title, used for saved file names; default the form's file name plus (filled), or the title of the filled form revised"),
  ...revisionShape,
};
export const annotateFormShape = {
  ...recreated,
  fields: formLayoutSchema.describe("The entries to write, checked with check_form_boxes first"),
  title: fillFormShape.title,
  ...revisionShape,
};
export const checkFormBoxesSchema = z.object(checkFormBoxesShape).strict();
export const fillFormSchema = z.object(fillFormShape).strict();
export const annotateFormSchema = z.object(annotateFormShape).strict();

// ---------------------------------------------------------------------------
// Annotation appearances drawn into the page content.
const ANNOTATION = { hidden: 2, noView: 32 };
// The form XObject showing an annotation now (its normal appearance, or the
// state its /AS selects), if it has one.
function appearance(doc: PDFDocument, annot: PDFDict): { ref: PDFRef; stream: PDFStream } | null {
  const ap = annot.lookupMaybe(PDFName.of("AP"), PDFDict);
  let ref = ap?.get(PDFName.of("N")), object = ref && doc.context.lookup(ref);
  if (object instanceof PDFDict) {
    const as = annot.lookupMaybe(PDFName.of("AS"), PDFName);
    ref = as ? object.get(as) : undefined; object = ref && doc.context.lookup(ref);
  }
  return ref instanceof PDFRef && object instanceof PDFStream ? { ref, stream: object } : null;
}
// Draw one annotation's appearance where a viewer shows it: its bounding box,
// transformed by its matrix, fitted onto its rectangle (PDF 32000 12.5.5).
function draw(page: PDFPage, annot: PDFDict, ap: { ref: PDFRef; stream: PDFStream }): boolean {
  const nums = (key: string) => ap.stream.dict.lookupMaybe(PDFName.of(key), PDFArray)?.asArray().map((v) => v instanceof PDFNumber ? v.asNumber() : NaN);
  const rect = normal(annot.lookupMaybe(PDFName.of("Rect"), PDFArray)?.asArray().map((v) => v instanceof PDFNumber ? v.asNumber() : 0));
  const bbox = nums("BBox"), m = nums("Matrix") ?? [1, 0, 0, 1, 0, 0];
  if (!bbox || bbox.length !== 4 || m.length !== 6 || [...bbox, ...m].some((v) => !Number.isFinite(v))) return false;
  const corners = [[bbox[0]!, bbox[1]!], [bbox[2]!, bbox[1]!], [bbox[0]!, bbox[3]!], [bbox[2]!, bbox[3]!]].map(([x, y]) => [m[0]! * x! + m[2]! * y! + m[4]!, m[1]! * x! + m[3]! * y! + m[5]!]);
  const xs = corners.map((c) => c[0]!), ys = corners.map((c) => c[1]!), minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  if (maxX - minX < 1e-6 || maxY - minY < 1e-6 || rect[2] - rect[0] < 1e-6 || rect[3] - rect[1] < 1e-6) return false;
  const a = (rect[2] - rect[0]) / (maxX - minX), d = (rect[3] - rect[1]) / (maxY - minY);
  if (!ap.stream.dict.has(PDFName.of("Subtype"))) ap.stream.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
  const name = page.node.newXObject("DzAp", ap.ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, 0, 0, d, rect[0] - minX * a, rect[1] - minY * d), drawObject(name), popGraphicsState());
  return true;
}
// Draw the appearances of a page's annotations that `which` selects and that a
// viewer shows, then drop the drawn ones (and, with removeAll, the rest of
// `which` too) from the page. Returns how many were drawn.
function drawAnnotations(doc: PDFDocument, which: (annot: PDFDict) => boolean, removeAll: boolean): number {
  let count = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    const keep: PDFObject[] = [];
    for (const item of annots.asArray()) {
      const annot = doc.context.lookup(item);
      if (!(annot instanceof PDFDict)) continue; // a dangling reference
      if (!which(annot)) { keep.push(item); continue; }
      const flags = annot.lookupMaybe(PDFName.of("F"), PDFNumber)?.asNumber() ?? 0, ap = appearance(doc, annot);
      const shown = !(flags & (ANNOTATION.hidden | ANNOTATION.noView)) && annot.lookupMaybe(PDFName.of("Subtype"), PDFName)?.asString() !== "/Popup";
      if (shown && ap && draw(page, annot, ap)) count++;
      else if (!removeAll) keep.push(item);
    }
    page.node.set(PDFName.of("Annots"), doc.context.obj(keep));
  }
  return count;
}
const isWidget = (annot: PDFDict) => annot.lookupMaybe(PDFName.of("Subtype"), PDFName)?.asString() === "/Widget";
// Flatten the form: its fields' appearances become page content and the fields
// go, so the values can no longer be changed in a viewer.
export function flattenFields(doc: PDFDocument) {
  // Values filled before without appearances (a form relying on viewers to draw them) get one first.
  try { doc.getForm().updateFieldAppearances(); } catch { /* such a field shows nothing, as before */ }
  drawAnnotations(doc, isWidget, true);
  doc.catalog.delete(PDFName.of("AcroForm"));
}
// A copy of a PDF showing what a viewer shows in its page content alone: fields
// without appearances get them, then every visible annotation's appearance is
// drawn in and that annotation dropped. Without fields, the form's fields are
// dropped instead of drawn: the form's printed pages, which its recreation
// reproduces (the fields are copied back in). Null when nothing needed
// changing, or when pdf-lib cannot read the file (an encrypted one, say).
export async function viewCopy(bytes: Uint8Array, fields = true): Promise<Uint8Array | null> {
  let doc: PDFDocument;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); } catch { return null; }
  let dropped = 0;
  if (!fields) {
    for (const page of doc.getPages()) {
      const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
      if (!annots) continue;
      const keep = annots.asArray().filter((item) => { const annot = doc.context.lookup(item); return !(annot instanceof PDFDict && isWidget(annot)); });
      dropped += annots.size() - keep.length;
      page.node.set(PDFName.of("Annots"), doc.context.obj(keep));
    }
    doc.catalog.delete(PDFName.of("AcroForm"));
  } else try {
    if (doc.catalog.has(PDFName.of("AcroForm"))) doc.getForm().updateFieldAppearances();
  } catch { /* a field pdf-lib can't give an appearance keeps none */ }
  return drawAnnotations(doc, () => true, false) + dropped ? doc.save({ updateFieldAppearances: false }) : null;
}
// Open a PDF for changing with pdf-lib, with a clear error when it can't.
export async function editablePdf(bytes: Uint8Array): Promise<PDFDocument> {
  try { return await PDFDocument.load(bytes, { updateMetadata: false }); }
  catch (e) {
    // open_source unlocks protected PDFs with qpdf; this one is still encrypted (qpdf couldn't run).
    if ((e as Error).name === "EncryptedPDFError" || /encrypt/i.test((e as Error).message)) throw new ToolError("This PDF is still encrypted: it could not be unlocked when it was opened, so it can't be filled. Reinstall the plugin (its bundled qpdf unlocks PDFs), or ask the user for an unrestricted copy.");
    throw new ToolError(`pdf-lib cannot read this PDF to fill it (${String((e as Error).message).slice(0, 200)}).`);
  }
}
