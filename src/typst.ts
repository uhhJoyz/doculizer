import { hasBold } from "./fonts.js";
import { dimensions, headingFonts, invertedColors, RADIUS, resolvePalette, spans, tableHeaderText, WRAP_GAP, WRAP_WIDTH, wrappedBlocks, wrapSide, type Block, type DocumentSpec, type RichText } from "./model.js";

// User text is ALWAYS a quoted string, never Typst markup or code.
export const quote = (s: string) => JSON.stringify(s).replace(/\u2028/g, "\\u{2028}").replace(/\u2029/g, "\\u{2029}");
// Text wrap uses meander, vendored into the bundled package directory under a
// private namespace that Typst never tries to download (see scripts/dependencies.ts).
export const MEANDER = "@doculizer/meander:0.4.6";
// Paragraph spacing, which also separates the items of a list.
const PAR_SPACING = 8;
const pt = (n: number) => `${+n.toFixed(3)}pt`;
// Headings and titles in a family without a bold face keep its regular weight.
const weight = (family: string) => hasBold(family) ? '"bold"' : '"regular"';
// A picture with the design's corners: clipped to rounded ones in a rounded design.
export const cornered = (d: DocumentSpec, file: string, alt: string | null, width = "100%") => {
  const picture = `image(${quote(file)}, width: ${d.corners === "rounded" ? "100%" : width}${alt === null ? "" : `, alt: ${quote(alt)}`})`;
  return d.corners === "rounded" ? `block(width: ${width}, radius: ${RADIUS}pt, clip: true, ${picture})` : picture;
};
// Spans of an inverted callout keep the block's own text color (inverted: true).
function rich(t: RichText, d: DocumentSpec, inverted = false): string {
  const p = resolvePalette(d);
  return spans(t).map((s) => {
    let content = `text(${quote(s.text)})`;
    if (s.code) content = `text(font: "DejaVu Sans Mono", ${content})`;
    if (s.script) content = `${s.script}(${content})`;
    if (s.bold) content = `strong(${content})`;
    if (s.italic) content = `emph(${content})`;
    if (s.color && !inverted) content = `text(fill: rgb(${quote(p[s.color])}), ${content})`;
    if (s.link) content = `link(${quote(s.link)}, ${content})`;
    return content;
  }).join(" + ");
}
// Items are code expressions: in markup, `[#a + b]` would show "+ b" as text.
const list = (b: Extract<Block, { type: "list" }>, d: DocumentSpec, spacing = "") => `${b.ordered ? "enum" : "list"}(tight: false, ${spacing}${b.items.map((t) => rich(t, d)).join(", ")})`;
// Paragraphs and lists beside a wrapped image: bare par/list elements, which
// meander can split between the space beside the image and the full width below.
function flowing(b: Block, d: DocumentSpec): string {
  if (b.type === "list") return list(b, d, `spacing: ${PAR_SPACING}pt, `);
  if (b.type !== "paragraph") throw new Error(`A ${b.type} block cannot wrap beside an image`);
  const par = b.align === "justify" ? `par(justify: true, ${rich(b.text, d)})` : `par(${rich(b.text, d)})`;
  return b.align && b.align !== "justify" ? `align(${b.align}, ${par})` : par;
}
// Real text wrap, without introspection so any number of wrapped images lay out
// in one pass. `art` is the image at its block's full width, `head` a heading
// beside it or none, `flow` the paragraphs and lists: meander's bisection splits
// them into what fits beside the image and the rest, which continues full width
// below it. The heading is never split; it keeps the space above it that headings
// have. The image and the text beside it form one unbreakable block, so Typst
// moves them to the next page together when they don't fit. As in meander's own
// layouts, a last line may reach 0.5em below the image rather than leave a
// line-high gap above the text that continues below.
// The metadata reports the layout for image_layout (imageLayout below): sizes,
// the height of the text beside the image and, when the image is taller than
// all of its text, the largest whole width_pct at which it no longer is. Widths
// are tried downwards, each measured: text height steps as lines reflow, so
// whether an image fits is not monotonic in its width and bisection could miss it.
function wrapHelper(column: number, height: number): string[] {
  return [
    `#let doculizer-wrap(id, pct, art, caption, head, flow, left: false) = context {`,
    `  let column = ${pt(column)}`,
    `  let spaced(body) = { set par(spacing: 1.2em); body }`,
    `  let picture(width) = block(width: width, { art; if caption != none { v(4pt); caption } })`,
    `  let top(room) = if head == none { 0pt } else { measure(block(width: room, spaced({ head; par[x] }))).height - measure(block(width: room, spaced(par[x]))).height }`,
    `  let width = column * pct / 100`,
    `  let room = column - width - ${WRAP_GAP}pt`,
    `  let tall = measure(picture(width)).height`,
    `  let (beside, below) = meander.internals.fill-box((width: room, height: calc.max(0pt, (tall + 0.5em - top(room)).to-absolute())), spaced(flow), size: (width: column, height: ${pt(height)}))`,
    `  let side = spaced({ head; beside })`,
    `  let text-height = measure(block(width: room, side)).height`,
    `  let fits(p) = measure(picture(column * p / 100)).height <= measure(block(width: column * (1 - p / 100) - ${WRAP_GAP}pt, spaced({ head; flow }))).height + 0.5em.to-absolute()`,
    `  let suggest = none`,
    `  if tall > text-height + 0.5em.to-absolute() and not fits(pct) {`,
    `    let short = not fits(${WRAP_WIDTH.min})`,
    `    let p = if short { ${WRAP_WIDTH.min} } else { calc.ceil(pct) - 1 }`,
    `    if not short { while not fits(p) { p -= 1 } }`,
    `    suggest = (width: p, short: short)`,
    `  }`,
    `  let above = if head == none { auto } else { measure(block(width: column, { block(text("x")); head })).height - measure(block(width: column, block(text("x")))).height - measure(block(width: column, head)).height }`,
    `  block(breakable: false, above: above, {`,
    `    [#metadata((block: id, width: width.pt(), height: measure(block(width: width, art)).height.pt(), picture: tall.pt(), text: text-height.pt(), below: measure(block(width: column, below)).height > 0pt, suggest: suggest)) <doculizer-image>]`,
    `    if left { grid(columns: (width, ${WRAP_GAP}pt, room), picture(width), [], side) } else { grid(columns: (room, ${WRAP_GAP}pt, width), side, [], picture(width)) }`,
    `  })`,
    `  below`,
    `}`,
  ];
}
// `images` names the job-local copy of each image block's file, in block order.
export function makeTypst(d: DocumentSpec, images: string[] = []): string {
  const p = resolvePalette(d), { w, h } = dimensions(d), size = d.typography.size_pt, fonts = headingFonts(d);
  const radius = d.corners === "rounded" ? `radius: ${RADIUS}pt, ` : "", border = `rgb(${quote(p.border)})`;
  const headingStyle = (level: 1 | 2 | 3, scale: number, color: string) => `#show heading.where(level: ${level}): set text(font: ${quote(fonts[level])}, size: ${pt(size * scale)}, weight: ${weight(fonts[level])}, fill: rgb(${quote(color)}))`;
  const lines = [
    `// Generated by Doculizer. Text is data, not executable markup.`,
    `#set document(title: ${quote(d.title)}, author: ${quote(d.author ?? "")})`,
    `#set page(width: ${w}pt, height: ${h}pt, margin: ${d.page.margin_pt}pt, fill: rgb(${quote(p.background)}),`,
    ` header: align(left, text(size: 8pt, fill: rgb(${quote(p.muted)}), ${quote(d.header ?? "")})),`,
    ` footer: context { text(size: 8pt, fill: rgb(${quote(p.muted)}), grid(columns: (1fr, auto), text(${quote(d.footer ?? "")}), ${d.page_numbers ? 'counter(page).display("1")' : '[]'})) })`,
    `#set text(font: ${quote(d.typography.font)}, size: ${size}pt, fill: rgb(${quote(p.text)}), top-edge: "ascender", bottom-edge: "descender")`,
    `#set par(leading: ${(d.typography.line_height - 1) * size}pt, spacing: ${PAR_SPACING}pt)`,
    `#set heading(numbering: none)`,
    headingStyle(1, 1.65, p.primary), headingStyle(2, 1.3, p.primary), headingStyle(3, 1.1, p.accent),
    `#show link: set text(fill: rgb(${quote(p.accent)}))`,
    marker('"title"'),
    `#block(below: 6pt, text(font: ${quote(fonts.title)}, size: ${size * 2.5}pt, weight: ${weight(fonts.title)}, fill: rgb(${quote(p.primary)}), ${quote(d.title)}))`,
  ];
  const column = w - 2 * d.page.margin_pt;
  if (d.blocks.some((_, i) => wrappedBlocks(d.blocks, i))) lines.splice(1, 0, `#import ${quote(MEANDER)}`, ...wrapHelper(column, h - 2 * d.page.margin_pt));
  if (d.subtitle) lines.push(marker('"subtitle"'), `#block(below: 14pt, text(size: ${size * 1.15}pt, fill: rgb(${quote(p.muted)}), ${quote(d.subtitle)}))`);
  let image = 0;
  for (let i = 0; i < d.blocks.length; i++) {
    const b = d.blocks[i]!;
    lines.push(marker(String(i)));
    switch (b.type) {
      case "heading": lines.push(`#${heading(b, d)}`); break;
      case "paragraph": lines.push(b.align === "justify" ? `#block({ set par(justify: true); ${rich(b.text, d)} })` : `#block(${b.align ? `align(${b.align}, ` : ""}${rich(b.text, d)}${b.align ? ")" : ""})`); break;
      case "list": lines.push(`#${list(b, d)}`); break;
      case "table": {
        const widths = b.widths ?? b.headers.map(() => 1);
        const cells = b.rows.flat().map((t) => `text(${quote(t)})`).join(",\n");
        // Rounded: the block draws the outer border and clips the header's fill to its corners; the table draws the lines inside.
        const stroke = radius ? `(x, y) => (left: if x > 0 { 0.5pt + ${border} }, top: if y > 0 { 0.5pt + ${border} })` : `0.5pt + ${border}`;
        lines.push(`#block(width: 100%, ${radius ? `${radius}clip: true, stroke: 0.5pt + ${border}, ` : ""}table(columns: (${widths.map((v) => `${v}fr`).join(", ")},), inset: 7pt, stroke: ${stroke}, fill: (x, y) => if y == 0 { rgb(${quote(p.primary)}) } else if calc.rem(y, 2) == 0 { rgb(${quote(p.surface)}) }, table.header(${b.headers.map((s) => `text(fill: rgb(${quote(tableHeaderText(p.primary))}), weight: "bold", ${quote(s)})`).join(", ")}), ${cells}))`);
        break;
      }
      case "callout": {
        if (b.inverted) {
          const { fill, ink } = invertedColors(p);
          lines.push(`#block(width: 100%, inset: 12pt, ${radius}fill: rgb(${quote(fill)}), { set text(fill: rgb(${quote(ink)})); show link: set text(fill: rgb(${quote(ink)})); show link: underline; ${b.title ? `text(weight: "bold", size: ${pt(size * 1.15)}, ${quote(b.title)}); parbreak();` : ""} ${rich(b.text, d, true)} })`);
        } else lines.push(`#block(width: 100%, inset: 10pt, ${radius}fill: rgb(${quote(p.surface)}), stroke: (left: 3pt + rgb(${quote(p.accent)})), { ${b.title ? `text(weight: "bold", fill: rgb(${quote(p.primary)}), ${quote(b.title)}); parbreak();` : ""} ${rich(b.text, d)} })`);
        break;
      }
      case "quote": lines.push(`#block(inset: (left: 12pt), stroke: (left: 2pt + rgb(${quote(p.accent)})), { emph(${rich(b.text, d)}); ${b.attribution ? `parbreak(); text(fill: rgb(${quote(p.muted)}), ${quote(`— ${b.attribution}`)});` : ""} })`); break;
      case "divider": lines.push(`#line(length: 100%, stroke: ${radius ? `(paint: ${border}, thickness: 0.6pt, cap: "round")` : `0.6pt + ${border}`})`); break;
      case "page_break": lines.push("#pagebreak(weak: true)"); break;
      case "image": {
        const file = images[image++];
        if (!file) throw new Error("Missing image file for an image block");
        const caption = b.caption ? `text(size: ${size * 0.85}pt, fill: rgb(${quote(p.muted)}), ${quote(b.caption)})` : "";
        const wrapped = wrappedBlocks(d.blocks, i), side = wrapSide(d.blocks, i);
        if (!side) {
          // An image wrapped left or right with no text after it just sits on its side.
          // Its metadata gives its laid-out size to image_layout.
          const width = column * b.width_pct / 100;
          lines.push(`#context block(width: 100%, breakable: false, { [#metadata((block: ${i}, width: ${+width.toFixed(3)}, height: measure(image(${quote(file)}, width: ${pt(width)})).height.pt())) <doculizer-image>]; align(${b.wrap === "left" || b.wrap === "right" ? b.wrap : b.align}, { ${cornered(d, file, b.alt, `${b.width_pct}%`)}${caption ? `; v(4pt); ${caption}` : ""} }) })`);
          break;
        }
        const run = d.blocks.slice(i + 1, i + 1 + wrapped), first = run[0], head = first?.type === "heading" ? heading(first, d) : "none";
        lines.push(`#doculizer-wrap(${i}, ${b.width_pct}, ${cornered(d, file, b.alt)}, ${caption || "none"}, ${head}, { ${run.slice(head === "none" ? 0 : 1).map((x) => flowing(x, d)).join("; ")} }${side === "left" ? ", left: true" : ""})`);
        i += wrapped;
        break;
      }
    }
    lines.push("");
  }
  // The page count, where each block starts (BlockStart in store.ts), which maps
  // the words of a PDF the user edited back to blocks (edits.ts), and each image's
  // measured layout with its page (imageLayout).
  lines.push("#context [#metadata((pages: counter(page).final().first(), blocks: query(<doculizer-block>).map(m => { let p = m.location().position(); (m.value, p.page, p.y.pt()) }), images: query(<doculizer-image>).map(m => m.value + (page: m.location().page())))) <doculizer-pages>]");
  return lines.join("\n");
}
const heading = (b: Extract<Block, { type: "heading" }>, d: DocumentSpec) => `heading(level: ${b.level}, ${rich(b.text, d)})`;
// Invisible and takes no space: the layout is the same with or without it.
// Blocks wrapped beside an image have none; their image's marker covers them.
const marker = (value: string) => `#metadata(${value}) <doculizer-block>`;

// How each image block was laid out, measured by Typst, with warnings about
// space it wastes: blank bands beside wrapped images, narrow images on a line of
// their own, and wide strips between headings and their text. One entry per
// image block (at most MAX_IMAGES).
export interface ImagePlacement {
  block: number; page: number; width_pct: number; width_pt: number; height_pt: number;
  wrapped: boolean; side: "left" | "center" | "right";
  // Wrapped images only: the blocks beside it, the height of the text beside it,
  // the blank band between that text's end and the image's bottom, whether the
  // text continues below the image, and, when the image is taller than all of its
  // text, the largest width at which it no longer is (or the smallest wrapped width).
  text_blocks?: [number, number]; text_beside_pt?: number; blank_band_pt?: number;
  text_continues_below?: boolean; suggested_width_pct?: number;
}
export interface ImageLayout { images: ImagePlacement[]; warnings: string[] }
// Strips at least this many times wider than tall are banners, not illustrations.
const STRIP_RATIO = 3;
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const r1 = (n: number) => Math.round(n * 10) / 10;
const either = (options: string[]) => options.length > 1 ? `${options.slice(0, -1).join(", ")} or ${options.at(-1)}` : options[0] ?? "";
// `measured` is the `images` list of makeTypst's <doculizer-pages> metadata. A
// blank band taller than one line of body text is a warning.
export function imageLayout(d: DocumentSpec, measured: unknown): ImageLayout {
  const blocks = d.blocks, line = d.typography.size_pt * d.typography.line_height;
  const images: ImagePlacement[] = [], warnings: string[] = [], strips: number[] = [];
  for (const m of Array.isArray(measured) ? measured as Record<string, unknown>[] : []) {
    const i = num(m?.block), page = num(m?.page), width = num(m?.width), height = num(m?.height);
    if (i === null || page === null || width === null || height === null) continue;
    const b = blocks[i], side = wrapSide(blocks, i);
    if (b?.type !== "image") continue;
    const placed: ImagePlacement = { block: i, page, width_pct: b.width_pct, width_pt: r1(width), height_pt: r1(height), wrapped: !!side, side: side ?? (b.wrap === "left" || b.wrap === "right" ? b.wrap : b.align) };
    images.push(placed);
    const before = blocks[i - 1], after = blocks[i + 1];
    if (!side) {
      if (b.width_pct > WRAP_WIDTH.max) {
        if (before?.type === "heading" && (after?.type === "paragraph" || after?.type === "list") && width >= STRIP_RATIO * height) strips.push(i);
        continue;
      }
      const fix = b.wrap === "none" ? "set wrap to auto" : b.width_pct < WRAP_WIDTH.min ? `make it at least ${WRAP_WIDTH.min}% wide` : "put it directly before the paragraphs it illustrates, or before their heading";
      warnings.push(`The image at block ${i} is narrow (${b.width_pct}%) but not wrapped: it leaves blank space ${placed.side === "center" ? "on both sides" : "beside it"}. Wrap text around it (${fix}) unless it stands alone on purpose, such as a logo or signature.`);
      continue;
    }
    const picture = num(m.picture) ?? height, text = num(m.text) ?? 0, band = Math.max(0, picture - text);
    const suggest = typeof m.suggest === "object" && m.suggest ? m.suggest as Record<string, unknown> : null, suggested = num(suggest?.width);
    Object.assign(placed, { text_blocks: [i + 1, i + wrappedBlocks(blocks, i)], text_beside_pt: r1(text), blank_band_pt: r1(band), text_continues_below: m.below === true, ...suggested === null ? {} : { suggested_width_pct: suggested } });
    if (band <= line) continue;
    const raise = after?.type !== "heading" && before?.type === "heading" ? [`move the image above the heading at block ${i - 1} so that heading sits beside it too`] : [];
    const gap = `Blank band of ${Math.round(band)} pt beside the image at block ${i}`;
    if (suggested === null) warnings.push(`${gap}, where its text breaks to continue below the image: ${either(["change width_pct by a few points so whole lines fill the space beside it", ...raise])}.`);
    else if (suggest?.short === true) warnings.push(`${gap}: its text is shorter than the image even at width_pct ${suggested}. ${either([`Use width_pct ${suggested} and add text beside it`, ...raise])}.`);
    else warnings.push(`${gap}: ${either([`use width_pct ${suggested} so it is about as tall as its text`, "add text beside it", ...raise])}.`);
  }
  if (strips.length > 1) warnings.push(`${strips.length} wide strips (${STRIP_RATIO}:1 or wider, across the column) sit between headings and their text (blocks ${strips.join(", ")}), leaving white space and no wrap: draw a square-ish spot illustration of each subject instead (1:1 to 4:3, no empty margins) and place it before its heading so the heading and text wrap beside it.`);
  return { images, warnings };
}
