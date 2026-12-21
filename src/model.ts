import { z } from "zod";

export const text = z.string().max(12000).refine(
  (s) => !/[\u0000-\u0008\u000b-\u001f\ufffc]/u.test(s),
  "Text contains unsupported control characters",
);
export const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use #RRGGBB");
export const paletteSchema = z.object({
  primary: color, accent: color, text: color, muted: color,
  surface: color, background: color, border: color,
}).strict();
export type Palette = z.infer<typeof paletteSchema>;
export const palettes: Record<string, Palette> = {
  ocean: { primary: "#163B50", accent: "#087E8B", text: "#172B36", muted: "#506975", surface: "#EAF4F5", background: "#FFFFFF", border: "#BCD4D9" },
  forest: { primary: "#244C3A", accent: "#507C48", text: "#20382B", muted: "#586B5F", surface: "#EEF4EA", background: "#FFFFFF", border: "#C4D4BF" },
  plum: { primary: "#4B285E", accent: "#975176", text: "#30243A", muted: "#726478", surface: "#F5EDF5", background: "#FFFFFF", border: "#D9C6DD" },
  monochrome: { primary: "#202020", accent: "#444444", text: "#242424", muted: "#616161", surface: "#F2F2F2", background: "#FFFFFF", border: "#CCCCCC" },
};
const role = z.enum(["primary", "accent", "text", "muted"]);
export const spanSchema = z.object({
  text, bold: z.boolean().optional(), italic: z.boolean().optional(),
  code: z.boolean().optional(), color: role.optional(),
  script: z.enum(["sub", "super"]).optional().describe("Subscript or superscript: chemical formula digits, exponents, footnote markers, ordinals. Never use Unicode subscript/superscript characters instead"),
  link: z.url().refine((s) => /^https?:\/\//i.test(s), "Only HTTP(S) links are supported").optional(),
}).strict();
export const richTextSchema = z.union([text, z.array(spanSchema).min(1).max(200)]);
export type RichText = z.infer<typeof richTextSchema>;
const align = z.enum(["left", "center", "right", "justify"]);
const fontName = z.string().regex(/^[\p{L}\p{N} ._-]{1,80}$/u);
// The corner radius of callouts, tables and images in a rounded design, in points.
export const RADIUS = 8;
// Narrower is a mark rather than a picture; wider leaves too little room for text
// beside it. The gap between a wrapped image and its text is in points, for PDF
// and Word alike.
export const WRAP_WIDTH = { min: 12, max: 60 }, WRAP_GAP = 12;
export const blockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), level: z.number().int().min(1).max(3), text: richTextSchema }).strict(),
  z.object({ type: z.literal("paragraph"), text: richTextSchema, align: align.optional() }).strict(),
  z.object({ type: z.literal("list"), ordered: z.boolean().default(false), items: z.array(richTextSchema).min(1).max(100) }).strict(),
  z.object({ type: z.literal("table"), headers: z.array(text).min(1).max(8), rows: z.array(z.array(text).max(8)).min(1).max(100), widths: z.array(z.number().positive().max(100)).max(8).optional() }).strict(),
  z.object({
    type: z.literal("callout"), title: text.optional(), text: richTextSchema,
    inverted: z.boolean().optional().describe("Invert the page's lightness for a point the reader must not miss: a block in the palette's primary color with text in the background color (dark with light text on a light page, light with dark text on a dark page). Span colors inside it give way to that text color"),
  }).strict(),
  z.object({ type: z.literal("quote"), text: richTextSchema, attribution: text.optional() }).strict(),
  z.object({ type: z.literal("divider") }).strict(),
  z.object({ type: z.literal("page_break") }).strict(),
  z.object({
    type: z.literal("image"),
    path: z.string().min(1).max(1000).describe("Absolute path of a PNG, JPEG or SVG file on this computer, such as a VectorCraft export in image_folder"),
    alt: text.min(1).max(500).describe("What the image shows, for readers who cannot see it"),
    caption: text.max(500).optional(),
    width_pct: z.number().min(10).max(100).default(100).describe(`Width as a percentage of the text column; height follows the image's aspect ratio. ${WRAP_WIDTH.min}-${WRAP_WIDTH.max} wraps text around it (auto); size it so the image is about as tall as its text (image_layout suggests a width)`),
    align: z.enum(["left", "center", "right"]).default("center").describe("Position of an image that text does not wrap around"),
    wrap: z.enum(["auto", "none", "left", "right"]).default("auto").describe(`Text wrap. auto (default): an image ${WRAP_WIDTH.min}-${WRAP_WIDTH.max}% wide that is followed by text wraps on the right; otherwise it sits on its own line, placed by align. left or right: that side. none: never wrap. The text beside it is one heading directly after the image (optional), then the paragraphs and lists after that; whatever doesn't fit beside it continues full width below it`),
  }).strict(),
]);
export const MAX_IMAGES = 30;
// Text wraps beside an image from the blocks directly after it: at most one
// heading, which then sits beside the image too, then the paragraphs and lists
// that follow; any other block (another heading, a table, callout, page break,
// image...) ends the run and starts below the image. A heading with no paragraph
// or list after it doesn't wrap alone. Returns how many blocks wrap: 0 for images
// on their own line, also for designs saved before wrapping existed (no wrap).
export function wrappedBlocks(blocks: readonly Block[], index: number): number {
  const image = blocks[index];
  if (image?.type !== "image") return 0;
  if (image.wrap === "auto" ? image.width_pct < WRAP_WIDTH.min || image.width_pct > WRAP_WIDTH.max : image.wrap !== "left" && image.wrap !== "right") return 0;
  const head = blocks[index + 1]?.type === "heading" ? 1 : 0;
  let n = head;
  while (blocks[index + 1 + n]?.type === "paragraph" || blocks[index + 1 + n]?.type === "list") n++;
  return n > head ? n : 0;
}
// The side a wrapped image sits on; null when it sits on its own line. auto is
// always right: the text keeps the column's left edge, so headings and paragraphs
// beside images line up with the rest, and alternating sides stays a deliberate
// choice (explicit left and right).
export function wrapSide(blocks: readonly Block[], index: number): "left" | "right" | null {
  const image = blocks[index];
  return image?.type === "image" && wrappedBlocks(blocks, index) ? image.wrap === "left" ? "left" : "right" : null;
}
const documentBaseSchema = z.object({
  title: text.min(1).max(300), subtitle: text.max(600).optional(),
  author: text.max(200).optional(),
  palette: z.union([z.enum(["ocean", "forest", "plum", "monochrome"]), paletteSchema]).default("ocean"),
  page: z.object({
    size: z.enum(["a4", "letter"]).default("a4"),
    orientation: z.enum(["portrait", "landscape"]).default("portrait"),
    margin_pt: z.number().min(28).max(100).default(54),
  }).strict().default({ size: "a4", orientation: "portrait", margin_pt: 54 }),
  typography: z.object({
    font: fontName.default("Noto Sans").describe("Body text: paragraphs, lists, tables, callouts, captions"),
    heading_fonts: z.object({ title: fontName.optional(), h1: fontName.optional(), h2: fontName.optional(), h3: fontName.optional() }).strict().optional()
      .describe("Fonts of the title and each heading level. h1 defaults to font, h2 to h1, h3 to h2, title to h1"),
    size_pt: z.number().min(8).max(16).default(11),
    line_height: z.number().min(1).max(1.8).default(1.25),
  }).strict().default({ font: "Noto Sans", size_pt: 11, line_height: 1.25 }),
  corners: z.enum(["square", "rounded"]).default("square").describe(`One corner style for the whole document: callouts, tables and images get square or rounded (${RADIUS} pt) corners. Match the images' own shapes`),
  header: text.max(200).optional(),
  footer: text.max(200).optional(),
  page_numbers: z.boolean().default(true),
  blocks: z.array(blockSchema).min(1).max(300),
}).strict();
function validateDocument(d: { blocks: z.infer<typeof blockSchema>[] }, ctx: z.RefinementCtx) {
  for (const [i, b] of d.blocks.entries()) {
    if (b.type === "table") {
      if (b.rows.some((r) => r.length !== b.headers.length)) ctx.addIssue({ code: "custom", path: ["blocks", i, "rows"], message: "Every row must match the header's column count" });
      if (b.widths && b.widths.length !== b.headers.length) ctx.addIssue({ code: "custom", path: ["blocks", i, "widths"], message: "Widths must match the column count" });
    }
    if (b.type === "image" && (b.wrap === "left" || b.wrap === "right") && (b.width_pct < WRAP_WIDTH.min || b.width_pct > WRAP_WIDTH.max)) ctx.addIssue({ code: "custom", path: ["blocks", i, "width_pct"], message: `An image with text wrapped around it needs width_pct between ${WRAP_WIDTH.min} and ${WRAP_WIDTH.max}; use wrap auto or none for a wider one` });
  }
  if (d.blocks.filter((b) => b.type === "image").length > MAX_IMAGES) ctx.addIssue({ code: "custom", path: ["blocks"], message: `At most ${MAX_IMAGES} images per document` });
  if (JSON.stringify(d).length > 180000) ctx.addIssue({ code: "custom", message: "Document exceeds the 180,000-character budget" });
}
export const documentSchema = documentBaseSchema.superRefine(validateDocument);
export type DocumentSpec = z.infer<typeof documentSchema>;
// Keep palette omission visible through MCP validation. The stored/rendered schema
// still has the original ocean default; the service resolves saved defaults first.
export const documentInputSchema = documentBaseSchema.extend({
  palette: documentBaseSchema.shape.palette.removeDefault().optional().describe("Omit to use saved brightness/background defaults (ocean if unconfigured). An explicit named or complete custom palette overrides saved colors. A saved custom background requires a concrete custom palette."),
}).superRefine(validateDocument);
export type Block = DocumentSpec["blocks"][number];
export function resolvePalette(d: DocumentSpec): Palette {
  return typeof d.palette === "string" ? palettes[d.palette]! : d.palette;
}
export function colorContrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
  };
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
// Table headers use primary as a fill as well as a heading color. Dark-page
// defaults need light headings and consequently dark text on that light fill.
export function tableHeaderText(primary: string): string {
  return colorContrast(primary, "#FFFFFF") >= colorContrast(primary, "#000000") ? "#FFFFFF" : "#000000";
}
// An inverted callout swaps the page's lightness: it is filled with the primary
// color, or with the text color where primary is too close to the background,
// and lettered in the background color.
export function invertedColors(p: Palette): { fill: string; ink: string } {
  return { fill: colorContrast(p.primary, p.background) >= 4.5 ? p.primary : p.text, ink: p.background };
}
// The font of the title and of each heading level: an unset level takes the one above it.
export function headingFonts(d: DocumentSpec): { title: string; 1: string; 2: string; 3: string } {
  const set = d.typography.heading_fonts ?? {}, h1 = set.h1 ?? d.typography.font, h2 = set.h2 ?? h1;
  return { title: set.title ?? h1, 1: h1, 2: h2, 3: set.h3 ?? h2 };
}
// Every font family the document names.
export function documentFonts(d: DocumentSpec): string[] {
  return [...new Set([d.typography.font, ...Object.values(headingFonts(d))])];
}
export function spans(t: RichText) { return typeof t === "string" ? [{ text: t }] : t; }
export function plain(t: RichText) { return spans(t).map((s) => s.text).join(""); }
export function dimensions(d: DocumentSpec) {
  const [w, h] = d.page.size === "letter" ? [612, 792] : [595.276, 841.89];
  return d.page.orientation === "landscape" ? { w: h!, h: w! } : { w: w!, h: h! };
}
