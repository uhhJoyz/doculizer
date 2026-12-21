import { readFile } from "node:fs/promises";
import { dimensions, resolvePalette, spans, tableHeaderText, WRAP_GAP, wrapSide, type DocumentSpec, type RichText } from "./model.js";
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
function paragraph(t: RichText, d: DocumentSpec, props: Props = {}, chr: Props = {}): NativePara {
  const palette = resolvePalette(d), ss = spans(t);
  return {
    kind: "para", text: ss.map((s) => s.text).join(""),
    runs: ss.map((s) => ({ len: Buffer.byteLength(s.text, "utf8"), props: {
      ...chr, ...(s.bold ? { bold: true } : {}), ...(s.italic ? { italic: true } : {}),
      ...(s.code ? { font: "DejaVu Sans Mono" } : {}),
      ...(s.script ? { vertAlign: s.script === "sub" ? "subscript" : "superscript" } : {}),
      ...(s.color ? { color: palette[s.color] } : {}),
      ...(s.link ? { link: s.link, underline: "single", color: palette.accent } : {}),
    } })), props: { style: "Normal", ...props }, mark: chr,
  };
}
function base(d: DocumentSpec): NativeDocument {
  const { w, h } = dimensions(d), m = d.page.margin_pt;
  return {
    body: [], lastSection: { pageW: w, pageH: h, landscape: d.page.orientation === "landscape", marginTop: m, marginBottom: m, marginLeft: m, marginRight: m, header: m / 2, footer: m / 2 },
    core: { title: d.title, creator: d.author ?? "", description: "Designed with Typst; exported with WordCraft CLI" },
    settings: { pageColor: resolvePalette(d).background, majorFont: d.typography.font, minorFont: d.typography.font },
  };
}
// A placed image for the editable export: PNG bytes rendered at its laid-out size in points.
export interface RasterImage { data: Buffer; w: number; h: number }
// `images` holds one raster per image block, in block order.
export function editableDocument(d: DocumentSpec, images: RasterImage[] = []): NativeDocument {
  const doc = base(d), p = resolvePalette(d), size = d.typography.size_pt;
  const style = (id: string, chr: Props, para: Props = {}) => ({ id, name: id, kind: "paragraph", basedOn: id === "Normal" ? null : "Normal", next: "Normal", quick: true, chr, para });
  doc.styles = {
    defaultChr: { font: d.typography.font, size, color: p.text },
    defaultParaPresent: true,
    defaultPara: { spaceBefore: 0, spaceAfter: 8, lineSpacing: { rule: "multiple", value: d.typography.line_height }, widowControl: true },
    styles: [
      style("Normal", {}), style("Title", { size: size * 2.5, bold: true, color: p.primary }, { spaceAfter: 6, keepNext: true }),
      style("Subtitle", { size: size * 1.15, color: p.muted }, { spaceAfter: 14, keepNext: true }),
      ...[1, 2, 3].map((level) => style(`Heading${level}`, { bold: true, size: size * [1.65, 1.3, 1.1][level - 1]!, color: level === 3 ? p.accent : p.primary }, { spaceBefore: 14, spaceAfter: 6, keepNext: true, keepLines: true, outlineLevel: level - 1 })),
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
        const blocks: NativeBlock[] = [];
        if (b.title) blocks.push(anchored(paragraph(b.title, d, { spaceAfter: 5, keepNext: true }, { bold: true, color: p.primary }), `${i}_ttl`));
        blocks.push(anchored(paragraph(b.text, d, { spaceAfter: 0 }), `${i}`));
        doc.body.push({ kind: "table", grid: [dimensions(d).w - 2 * d.page.margin_pt], props: { widthPct: 100, fixed: true, cellMargins: [10, 10, 10, 10] }, rows: [{ props: { cantSplit: true }, cells: [{ props: { span: 1, shading: p.surface, borders: { left: border(p.accent, 3) } }, blocks }] }] });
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
