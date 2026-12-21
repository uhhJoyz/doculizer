import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hasBold, type FontFace } from "./fonts.js";
import { dimensions, headingFonts, invertedColors, resolvePalette, spans, tableHeaderText, WRAP_GAP, wrapSide, type DocumentSpec, type RichText } from "./model.js";
import type { LaidOutPage } from "./word-layout.js";

type Props = Record<string, unknown>;
export interface NativePara {
  kind: "para"; text: string; runs: { len: number; props?: Props }[];
  props: Props; mark?: Props; objects?: Props[];
  section?: Props; // ends a section: the page setup of the pages before it
}
export interface NativeTable { kind: "table"; grid: number[]; props: Props; rows: { props: Props; cells: { props: Props; blocks: NativeBlock[] }[] }[] }
export type NativeBlock = NativePara | NativeTable;
export interface NativeDocument {
  body: NativeBlock[]; lastSection: Props; core: Props; settings: Props;
  styles?: Props; numbering?: { abstracts: Props[]; nums: Props[] };
  parts?: Record<string, { kind: string; blocks: NativeBlock[] }>;
  media?: Record<string, string>;
  customProps?: { name: string; value: string }[];
  // Package parts WordCraft writes as they are (base64), with its records of their content types and relationships.
  passthrough?: Record<string, string>;
}
// Every paragraph of an editable export starts with a hidden bookmark (Word
// hides names starting with "_") naming its place in the specification: title,
// subtitle, a block index, then _i<item> for list items, _r<row>_c<column> for
// table cells (row 0 the header), _cap, _ttl or _att for a caption, callout title
// or quote attribution. Bookmarks travel with their text when the user edits the
// file, so edits.ts maps each edited paragraph to its exact block.
export const ANCHOR = "_Dz_";
function anchored(p: NativePara, place: string): NativePara {
  const name = ANCHOR + place;
  return { ...p, text: `￼￼${p.text}`, runs: [{ len: 6 }, ...p.runs], objects: [{ type: "bookmarkStart", name }, { type: "bookmarkEnd", name }, ...p.objects ?? []] };
}
// A custom document property naming the design and export a Word file came
// from, so a copy the user saved elsewhere is compared with the right baseline.
export const DESIGN_PROPERTY = "DoculizerDesign";
// `ink` is an inverted callout's text color, which its spans and links keep.
function paragraph(t: RichText, d: DocumentSpec, props: Props = {}, chr: Props = {}, ink?: string): NativePara {
  const palette = resolvePalette(d), ss = spans(t);
  return {
    kind: "para", text: ss.map((s) => s.text).join(""),
    runs: ss.map((s) => ({ len: Buffer.byteLength(s.text, "utf8"), props: {
      ...chr, ...(s.bold ? { bold: true } : {}), ...(s.italic ? { italic: true } : {}),
      ...(s.code ? { font: "DejaVu Sans Mono" } : {}),
      ...(s.script ? { vertAlign: s.script === "sub" ? "subscript" : "superscript" } : {}),
      ...(s.color && !ink ? { color: palette[s.color] } : {}),
      ...(s.link ? { link: s.link, underline: "single", color: ink ?? palette.accent } : {}),
    } })), props: { style: "Normal", ...props }, mark: chr,
  };
}
function base(d: DocumentSpec): NativeDocument {
  const { w, h } = dimensions(d), m = d.page.margin_pt;
  return {
    body: [], lastSection: { pageW: w, pageH: h, landscape: d.page.orientation === "landscape", marginTop: m, marginBottom: m, marginLeft: m, marginRight: m, header: m / 2, footer: m / 2 },
    core: { title: d.title, creator: d.author ?? "", description: "Designed with Typst; exported with WordCraft CLI" },
    settings: { pageColor: resolvePalette(d).background, majorFont: headingFonts(d)[1], minorFont: d.typography.font },
  };
}
// A placed image for the editable export: PNG bytes rendered at its laid-out size in points.
export interface RasterImage { data: Buffer; w: number; h: number }
// `images` holds one raster per image block, in block order.
export function editableDocument(d: DocumentSpec, images: RasterImage[] = []): NativeDocument {
  const doc = base(d), p = resolvePalette(d), size = d.typography.size_pt, fonts = headingFonts(d);
  const style = (id: string, chr: Props, para: Props = {}) => ({ id, name: id, kind: "paragraph", basedOn: id === "Normal" ? null : "Normal", next: "Normal", quick: true, chr, para });
  // A heading or title font other than the body's, bold only where the family has a bold face.
  const face = (family: string) => ({ ...family !== d.typography.font ? { font: family } : {}, bold: hasBold(family) });
  doc.styles = {
    defaultChr: { font: d.typography.font, size, color: p.text },
    defaultParaPresent: true,
    defaultPara: { spaceBefore: 0, spaceAfter: 8, lineSpacing: { rule: "multiple", value: d.typography.line_height }, widowControl: true },
    styles: [
      style("Normal", {}), style("Title", { ...face(fonts.title), size: size * 2.5, color: p.primary }, { spaceAfter: 6, keepNext: true }),
      style("Subtitle", { size: size * 1.15, color: p.muted }, { spaceAfter: 14, keepNext: true }),
      ...([1, 2, 3] as const).map((level) => style(`Heading${level}`, { ...face(fonts[level]), size: size * [1.65, 1.3, 1.1][level - 1]!, color: level === 3 ? p.accent : p.primary }, { spaceBefore: 14, spaceAfter: 6, keepNext: true, keepLines: true, outlineLevel: level - 1 })),
    ],
  };
  doc.body.push(anchored(paragraph(d.title, d, { style: "Title" }), "title"));
  if (d.subtitle) doc.body.push(anchored(paragraph(d.subtitle, d, { style: "Subtitle" }), "subtitle"));
  doc.numbering = { abstracts: [], nums: [] };
  doc.media = {};
  let listId = 0, image = 0;
  // A square-wrapped picture waiting for the heading that leads its run.
  let pending: { picture: Props; place: string } | null = null;
  const border = (color: string, width: number) => ({ style: "single", width, color });
  for (const [i, b] of d.blocks.entries()) {
    switch (b.type) {
      case "heading": {
        const heading = paragraph(b.text, d, { style: `Heading${b.level}` });
        // The picture's bookmark follows the heading's, so the paragraph still maps
        // to the heading, and edits to the picture to its image block (edits.ts).
        doc.body.push(anchored(pending ? anchored({ ...heading, text: `\ufffc${heading.text}`, runs: [{ len: 3 }, ...heading.runs], objects: [pending.picture] }, pending.place) : heading, `${i}`));
        pending = null;
        break;
      }
      case "paragraph": doc.body.push(anchored(paragraph(b.text, d, { align: b.align ?? "left" }), `${i}`)); break;
      case "list": {
        const id = ++listId;
        doc.numbering.abstracts.push({ id, levels: [{ start: 1, format: b.ordered ? "decimal" : "bullet", text: b.ordered ? "%1." : "•", align: "left", indent: 18, hanging: 12, suffix: "tab", chr: { font: d.typography.font } }] });
        doc.numbering.nums.push({ id, abstractId: id, startOverrides: [] });
        doc.body.push(...b.items.map((t, k) => anchored(paragraph(t, d, { numbering: { num: id, level: 0 }, spaceAfter: 4 }), `${i}_i${k}`)));
        break;
      }
      case "table": {
        const ratios = b.widths ?? b.headers.map(() => 1), sum = ratios.reduce((a, v) => a + v, 0);
        const width = dimensions(d).w - 2 * d.page.margin_pt, grid = ratios.map((v) => width * v / sum);
        const borders = Object.fromEntries(["top", "bottom", "left", "right", "between", "inside_v"].map((key) => [key, border(p.border, 0.5)]));
        doc.body.push({ kind: "table", grid, props: { width, fixed: true, borders, cellMargins: [7, 7, 7, 7] }, rows: [b.headers, ...b.rows].map((row, r) => ({
          props: { header: r === 0, cantSplit: true },
          cells: row.map((t, col) => ({ props: { width: grid[col], span: 1, shading: r === 0 ? p.primary : r % 2 === 0 ? p.surface : p.background }, blocks: [anchored(paragraph(t, d, { spaceAfter: 0 }, r === 0 ? { bold: true, color: tableHeaderText(p.primary) } : {}), `${i}_r${r}_c${col}`)] })),
        })) });
        // Word requires a paragraph after a table.
        doc.body.push(paragraph("", d, { spaceAfter: 6, lineSpacing: { rule: "exactly", value: 1 } }));
        break;
      }
      case "callout": {
        // Word draws a cell's corners square, whatever the design's corners.
        const blocks: NativeBlock[] = [], inverted = b.inverted ? invertedColors(p) : null;
        if (inverted) {
          if (b.title) blocks.push(anchored(paragraph(b.title, d, { spaceAfter: 5, keepNext: true }, { bold: true, size: size * 1.15, color: inverted.ink }), `${i}_ttl`));
          blocks.push(anchored(paragraph(b.text, d, { spaceAfter: 0 }, { color: inverted.ink }, inverted.ink), `${i}`));
        } else {
          if (b.title) blocks.push(anchored(paragraph(b.title, d, { spaceAfter: 5, keepNext: true }, { bold: true, color: p.primary }), `${i}_ttl`));
          blocks.push(anchored(paragraph(b.text, d, { spaceAfter: 0 }), `${i}`));
        }
        const cell = inverted ? { span: 1, shading: inverted.fill } : { span: 1, shading: p.surface, borders: { left: border(p.accent, 3) } };
        doc.body.push({ kind: "table", grid: [dimensions(d).w - 2 * d.page.margin_pt], props: { widthPct: 100, fixed: true, cellMargins: inverted ? [12, 12, 12, 12] : [10, 10, 10, 10] }, rows: [{ props: { cantSplit: true }, cells: [{ props: cell, blocks }] }] });
        doc.body.push(paragraph("", d, { spaceAfter: 6, lineSpacing: { rule: "exactly", value: 1 } }));
        break;
      }
      case "quote":
        doc.body.push(anchored(paragraph(b.text, d, { indentLeft: 12, borders: { left: border(p.accent, 2) } }, { italic: true }), `${i}`));
        if (b.attribution) doc.body.push(anchored(paragraph(`— ${b.attribution}`, d, { indentLeft: 12 }, { color: p.muted }), `${i}_att`));
        break;
      case "divider": doc.body.push(anchored(paragraph("", d, { borders: { bottom: border(p.border, 0.6) }, lineSpacing: { rule: "exactly", value: 1 } }), `${i}`)); break;
      case "page_break": doc.body.push(anchored(paragraph("\f", d, { spaceAfter: 0 }), `${i}`)); break;
      case "image": {
        const raster = images[image++];
        if (!raster) throw new Error("Missing raster for an image block");
        const media = `image-${image}.png`, picture = { type: "image", media, w: raster.w, h: raster.h, alt: b.alt };
        doc.media[media] = raster.data.toString("base64");
        const side = wrapSide(d.blocks, i);
        if (side) {
          // The same heading, paragraphs and lists as in the PDF follow, and Word
          // wraps them natively. A floating one-cell table keeps a caption, as
          // editable text, with its picture; its dist is [left, top, right, bottom] in points.
          const left = side === "left", hAlign = left ? "start" : "end";
          if (b.caption) doc.body.push({ kind: "table", grid: [raster.w], props: { width: raster.w, fixed: true, cellMargins: [0, 0, 0, 0], float: { hRel: "column", vRel: "paragraph", x: 0, y: 0, hAlign, dist: left ? [0, 0, WRAP_GAP, 6] : [WRAP_GAP, 0, 0, 6] } },
            rows: [{ props: { cantSplit: true }, cells: [{ props: { width: raster.w, span: 1 }, blocks: [
              anchored({ kind: "para", text: "\ufffc", runs: [{ len: 3 }], props: { style: "Normal", spaceAfter: 4, lineSpacing: { rule: "multiple", value: 1 } }, objects: [picture] }, `${i}`),
              anchored(paragraph(b.caption, d, { spaceAfter: 0 }, { size: size * 0.85, color: p.muted }), `${i}_cap`),
            ] }] }] });
          else {
            // Otherwise a picture with square wrap, anchored to the heading leading its
            // run, so it starts level with the heading, or to an empty one-point paragraph.
            const square = { ...picture, float: { wrap: "square", wrapText: left ? "right" : "left", hRel: "column", vRel: "paragraph", x: 0, y: 0, hAlign, dist: WRAP_GAP, distTop: 0, distBottom: 6 } };
            if (d.blocks[i + 1]?.type === "heading") pending = { picture: square, place: `${i}` };
            else doc.body.push(anchored({ kind: "para", text: "\ufffc", runs: [{ len: 3 }], props: { style: "Normal", spaceAfter: 0, lineSpacing: { rule: "exactly", value: 1 } }, objects: [square] }, `${i}`));
          }
          break;
        }
        const align = b.wrap === "left" || b.wrap === "right" ? b.wrap : b.align;
        doc.body.push(anchored({ kind: "para", text: "\ufffc", runs: [{ len: 3 }], props: { style: "Normal", align, spaceAfter: b.caption ? 4 : 8, keepNext: !!b.caption }, objects: [picture] }, `${i}`));
        if (b.caption) doc.body.push(anchored(paragraph(b.caption, d, { align }, { size: size * 0.85, color: p.muted }), `${i}_cap`));
        break;
      }
    }
  }
  doc.parts = {};
  if (d.header) {
    doc.parts["1"] = { kind: "header", blocks: [paragraph(d.header, d, { spaceAfter: 0 }, { size: 8, color: p.muted })] };
    doc.lastSection.headers = { default: 1 };
  }
  if (d.footer || d.page_numbers) {
    const f = paragraph(d.footer ?? "", d, { spaceAfter: 0, tabs: [{ pos: dimensions(d).w - 2 * d.page.margin_pt, align: "right" }] }, { size: 8, color: p.muted });
    if (d.page_numbers) {
      f.text += "\t\ufffc"; f.runs.push({ len: 4, props: { size: 8, color: p.muted } });
      f.objects = [{ type: "field", instr: "PAGE", result: "1" }];
    }
    doc.parts["2"] = { kind: "footer", blocks: [f] };
    doc.lastSection.footers = { default: 2 };
  }
  return doc;
}

// Pages of floating content, one after another. Each keeps its own size (a Typst
// design may mix them): a page whose size differs from the next one's ends its
// section, and the next section starts on a new page; a page the size of the one
// before starts with a page break. Every page's blocks begin and end with a paragraph.
function paginate(doc: NativeDocument, pages: { w: number; h: number; blocks: NativeBlock[] }[]) {
  const section = (w: number, h: number) => ({ ...doc.lastSection, pageW: w, pageH: h, landscape: w > h });
  for (const [index, { w, h, blocks }] of pages.entries()) {
    const previous = pages[index - 1], next = pages[index + 1], first = blocks[0] as NativePara, last = blocks.at(-1) as NativePara;
    first.props = { pageBreakBefore: !!previous && previous.w === w && previous.h === h, ...first.props };
    if (next && (next.w !== w || next.h !== h)) last.section = { ...section(w, h), start: "nextPage" };
    doc.body.push(...blocks);
  }
  doc.lastSection = section(pages.at(-1)!.w, pages.at(-1)!.h);
}
// A Typst design has no spec, so it gets plain page settings with no margins.
const plain = (title: string, description: string): NativeDocument => ({
  body: [], core: { title, creator: "", description }, settings: {},
  lastSection: { marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0, header: 0, footer: 0 },
});
const anchorProps = { spaceBefore: 0, spaceAfter: 0, lineSpacing: { rule: "exactly", value: 1 } };
// An honest facsimile, not an editable conversion: one full-page image anchored
// to each physical page. No inline image line-height overflow or blank end page.
export async function visualDocument(d: DocumentSpec | { title: string }, pages: { file: string; w: number; h: number }[]): Promise<NativeDocument> {
  const description = "Visual facsimile: Typst-rendered page images, not editable text. Original PDF and source are supplied separately.";
  const doc = "blocks" in d ? base(d) : plain(d.title, description), media: Record<string, string> = {};
  doc.core.description = description;
  doc.media = media;
  paginate(doc, await Promise.all(pages.map(async ({ file, w, h }, index) => {
    const name = `page-${index + 1}.png`;
    media[name] = (await readFile(file)).toString("base64");
    return { w, h, blocks: [{ kind: "para" as const, text: "￼", runs: [{ len: 3 }], props: { ...anchorProps },
      objects: [{ type: "image", media: name, w, h, alt: `${d.title} — page ${index + 1}. Visual copy; see the original PDF for selectable text.`, float: { wrap: "behindText", hRel: "page", vRel: "page", x: 0, y: 0 } }] }] };
  })));
  return doc;
}
// The font families a document's text names (styles, runs, list markers), and
// whether any of it is bold or italic: the faces an editable Word file needs.
export function usedFonts(doc: NativeDocument): { families: Set<string>; bold: boolean; italic: boolean } {
  const families = new Set<string>();
  let bold = false, italic = false;
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!value || typeof value !== "object") return;
    for (const [key, v] of Object.entries(value)) {
      if (key === "font" && typeof v === "string") families.add(v);
      else if (key === "bold" && v === true) bold = true;
      else if (key === "italic" && v === true) italic = true;
      else walk(v);
    }
  };
  walk([doc.body, doc.styles, doc.parts, doc.numbering]);
  return { families, bold, italic };
}
export interface EmbeddedFace { family: string; face: FontFace; data: Buffer }
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const EMBED: Record<FontFace, string> = { regular: "embedRegular", bold: "embedBold", italic: "embedItalic", bold_italic: "embedBoldItalic" };
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const base64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
// Embed font files in the Word file, as Word does with "Embed fonts in the
// file" (kept when the user saves it again in Word): each face an obfuscated
// part of the font table (ECMA-376 Part 1, 17.8.1: the first 32 bytes XORed with
// the 16 bytes of the face's key, a GUID read from its last byte back). The parts
// reach WordCraft as passthrough parts, with the content types and
// relationships it records for embedded parts it reads from a file.
export function embedFonts(doc: NativeDocument, faces: EmbeddedFace[]) {
  if (!faces.length) return;
  const passthrough = doc.passthrough ??= {}, records = ["P\tword/fontTable.xml\tapplication/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"], relationships: string[] = [];
  const families = new Map<string, string[]>(), order = Object.keys(EMBED);
  [...faces].sort((a, b) => a.family.localeCompare(b.family) || order.indexOf(a.face) - order.indexOf(b.face)).forEach(({ family, face, data }, i) => {
    const hex = createHash("sha256").update(data).digest("hex").slice(0, 32).toUpperCase();
    const key = `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}}`, mask = Buffer.from(hex, "hex").reverse();
    const obfuscated = Buffer.from(data);
    for (let k = 0; k < 32; k++) obfuscated[k]! ^= mask[k % 16]!;
    const part = `word/fonts/font${i + 1}.odttf`, id = `rIdFont${i + 1}`;
    passthrough[part] = obfuscated.toString("base64");
    records.push(`P\t${part}\tapplication/vnd.openxmlformats-officedocument.obfuscatedFont`);
    relationships.push(`R\tword/fontTable.xml\t${id}\t${R}/font\t${part}\tI`);
    families.set(family, [...families.get(family) ?? [], `<w:${EMBED[face]} r:id="${id}" w:fontKey="${key}"/>`]);
  });
  passthrough["word/fontTable.xml"] = base64(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:fonts xmlns:w="${W}" xmlns:r="${R}">${[...families].map(([family, embeds]) => `<w:font w:name="${xml(family)}">${embeds.join("")}</w:font>`).join("")}</w:fonts>`);
  passthrough["wordcraft:embedded.parts"] = base64(`${[...records, ...relationships].join("\n")}\n`);
  passthrough["wordcraft:settings.orig"] = base64(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W}"><w:embedTrueTypeFonts/></w:settings>`);
}
// An editable copy of a PDF's pages, each rebuilt by layoutPage (word-layout.ts):
// text in text boxes, tables, shapes and pictures anchored where the PDF has them.
export function layoutDocument(title: string, pages: { w: number; h: number; laid: LaidOutPage }[]): NativeDocument {
  const doc = plain(title, "Editable copy of a PDF's pages: text boxes, tables, shapes and pictures placed where the PDF has them.");
  const parts: NonNullable<NativeDocument["parts"]> = doc.parts = {}, media: Record<string, string> = doc.media = {};
  let stories = 0; // numbered across the document
  paginate(doc, pages.map(({ w, h, laid }) => {
    const offset = stories, [anchor, ...rest] = laid.blocks as [NativePara, ...NativeBlock[]];
    stories += laid.boxes;
    for (const [id, part] of Object.entries(laid.parts)) parts[String(offset + Number(id))] = part;
    Object.assign(media, laid.media);
    return { w, h, blocks: [{ ...anchor, objects: anchor.objects?.map((o) => typeof o.story === "number" ? { ...o, story: o.story + offset } : o) }, ...rest] };
  }));
  return doc;
}
