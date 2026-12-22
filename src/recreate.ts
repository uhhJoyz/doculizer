// Designs written directly in Typst (design_typst), mostly recreations of the
// user's files: their input, the early check for package imports, and the check
// of each page against the source page it recreates (the strict one for a PDF
// form's recreation, which is then filled).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { PNG } from "pngjs";
import { text } from "./model.js";
import { charCount, loadPdf, pageInfo, textRuns, type Run } from "./pdf.js";
import { crop, FORM_MATCH, matchPages, matchPasses, MATCH, rotate } from "./raster.js";
import type { SavedSource } from "./store.js";

export const MAX_TYPST_BYTES = 400 * 1024, MAX_ASSETS = 30, MAX_DIFFS = 3;
// Page renders stay bounded: a design's pages at most Word's largest side (22 in),
// a source page rendered for comparison at most A0's long side.
export const MAX_PAGE_SIDE = 1584, MAX_SOURCE_SIDE = 3370;
const MAX_REGIONS = 20, MAX_PAGE_OPTIONS = 50;
const points = z.number().min(0).max(14400), extent = z.number().positive().max(14400);
const rect = z.object({ x: points, y: points, width: extent, height: extent }).strict();
// One file name, no folders; the extension says what Typst reads it as and must match the content.
export const assetName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "Use a plain file name: letters, digits, '.', '_' and '-', no folders")
  .refine((name) => /\.(png|jpe?g|svg)$/i.test(name), "Asset names end in .png, .jpg, .jpeg or .svg");
export const compareSchema = z.object({
  sources: z.array(z.object({
    source_key: z.string().regex(/^[a-f0-9]{32}\.[a-f0-9]{64}$/).describe("A source_key from open_source"),
    pages: z.array(z.number().int().min(1).max(2000)).min(1).max(MAX_PAGE_OPTIONS).optional().describe("The source pages recreated, in design order; omit for all of them"),
  }).strict()).min(1).max(20).describe("The files recreated. Their pages, in this order, pair with the design's pages from page 1; pages marked skip take none"),
  pages: z.array(z.object({
    page: z.number().int().min(1).max(MAX_PAGE_OPTIONS).describe("Design page number"),
    skip: z.boolean().optional().describe("A page with no source page (a new cover, an inserted page): not compared, takes no source page"),
    rotate: z.union([z.literal(90), z.literal(180), z.literal(270)]).optional().describe("The design page is the source page turned clockwise by this many degrees"),
    crop: rect.optional().describe("The design page is this rectangle of the source page, in its points (origin top left)"),
    regions: z.array(rect.extend({ allow: z.enum(["added", "changed"]) }).strict()).max(MAX_REGIONS).optional()
      .describe("Rectangles in design page points. added: the design may add ink there (a watermark, a stamp) but everything the source shows there must still match; changed: differences there are ignored"),
  }).strict()).max(MAX_PAGE_OPTIONS).optional().describe("Per design page: skip, rotate, crop or regions; other pages are compared as they are"),
  tolerance_px: z.number().int().min(0).max(6).default(3).describe("How far, in pixels at 144 DPI, a pixel may be from its match"),
  form: z.boolean().optional().describe(`The recreation of a PDF form to fill (reference/forms.md): the strict form check (tolerance_px at most ${FORM_MATCH.tolerance}, at most ${FORM_MATCH.maxUnmatched * 100}% of ink missing or extra, no unmatched patch over ${FORM_MATCH.maxPatch} pixels) against the form's pages without their fillable fields, which fill_form and annotate_form copy back in. One source, all its pages in order, no page options, and only images read_source exported from it as assets. A passing design's document_key is the recreation_key they take`),
}).strict();
export type CompareTo = z.infer<typeof compareSchema>;
// The design a new one follows: revises keeps it as an earlier revision; replaces
// discards an attempt never saved (a retry), keeping one that was saved.
const designKey = z.string().regex(/^[a-f0-9]{32}\.[a-f0-9]{64}$/);
export const revisionShape = {
  revises: designKey.optional().describe("The document_key of the design this one revises (a requested change, or the user's own edits folded in). The earlier design is kept, and check_user_edits also checks its saved files"),
  replaces: designKey.optional().describe("The document_key of an earlier attempt this one replaces (a retry after a failed check). The attempt is deleted once this design exists unless its files were saved; this design takes its place in the revision chain. Not with revises"),
};
// A raw shape for the MCP tool; typstDesignSchema adds the cross-field checks.
export const typstDesignShape = {
  title: text.min(1).max(300).describe("Document title, used for saved file names"),
  typst: z.string().min(1).refine((s) => Buffer.byteLength(s, "utf8") <= MAX_TYPST_BYTES, `At most ${MAX_TYPST_BYTES / 1024} KB of Typst; split the document into parts`)
    .refine((s) => !s.includes("\u0000"), "Typst source cannot contain NUL characters").describe("The complete Typst source (document.typ)"),
  assets: z.array(z.object({
    name: assetName.describe("File name the Typst source uses, such as p1-logo.png"),
    path: z.string().min(1).max(1000).describe("Absolute path of a PNG, JPEG or SVG file, such as an image read_source exported"),
  }).strict()).max(MAX_ASSETS).default([]).describe("Images copied next to document.typ"),
  compare_to: compareSchema.optional().describe("Check every page against the source pages it recreates"),
  ...revisionShape,
};
export const typstDesignSchema = z.object(typstDesignShape).strict().superRefine((d, ctx) => {
  const names = d.assets.map((a) => a.name.toLowerCase());
  names.forEach((name, i) => { if (names.indexOf(name) !== i) ctx.addIssue({ code: "custom", path: ["assets", i, "name"], message: "Asset names must be unique" }); });
  const pages = d.compare_to?.pages?.map((p) => p.page) ?? [];
  pages.forEach((page, i) => { if (pages.indexOf(page) !== i) ctx.addIssue({ code: "custom", path: ["compare_to", "pages", i, "page"], message: "List each design page once" }); });
  if (d.compare_to?.form && (d.compare_to.sources.length > 1 || d.compare_to.sources[0]!.pages || pages.length)) ctx.addIssue({ code: "custom", path: ["compare_to", "form"], message: "A form recreation pairs every page with the form's page in order: one source, all of its pages, and no skip, rotate, crop or regions" });
});
export type TypstDesign = z.infer<typeof typstDesignSchema>;

// Package specs other than the bundled @doculizer ones. This only gives a clear
// error early: an import whose name is built at run time is stopped by the
// offline sandbox instead (no download can succeed; see offlineEnv).
export function packageImports(typst: string): string[] {
  const specs = [...typst.matchAll(/@([a-z0-9_-]+)\/[a-z0-9_-]+:\d+\.\d+\.\d+/gi)].filter((m) => m[1]!.toLowerCase() !== "doculizer").map((m) => m[0]);
  return [...new Set(specs)].slice(0, 5);
}

type Rect = z.infer<typeof rect>;
export interface PageCheck {
  page: number; pass: boolean; skipped?: true; source?: number; source_page?: number; rotate?: number; crop?: Rect;
  size_match?: boolean; size_pt?: { design: [number, number]; source: [number, number] };
  missing_pct?: number; extra_pct?: number; largest_patch_px?: number;
  text_chars?: { source: number; design: number };
  differences?: Rect[]; // largest unmatched patches, in design page points
  note?: string;
}
export interface Comparison {
  pass: boolean; tolerance_px: number; pages: PageCheck[];
  form?: true; // the strict check of a form's recreation (compare_to form)
  unused_source_pages?: { count: number; first: { source: number; page: number }[] };
}
export const MATCH_RULE = `A page passes when its size matches the source page's (within 1 pt), at most ${MATCH.maxUnmatched * 100}% of the source's ink is missing (missing_pct) and at most ${MATCH.maxUnmatched * 100}% of the recreation's ink is extra (extra_pct), no patch of unmatched ink is larger than ${MATCH.maxPatch} pixels at 144 DPI (largest_patch_px), and the design page has real text for at least half the source's characters (text_chars). Ink matches ink of a similar color (or an anti-aliased lighter shade of it) within tolerance_px. differences lists the largest unmatched patches in points. Diff images: red is only in the source, blue only in the recreation, purple both (a color change), grey matched, pale blue allowed by regions.`;
export const FORM_RULE = `A form recreation (form: true) passes the strict form check instead: tolerance_px at most ${FORM_MATCH.tolerance}, at most ${FORM_MATCH.maxUnmatched * 100}% missing or extra, no patch over ${FORM_MATCH.maxPatch} pixels, against the form's pages without their fillable fields (anything drawn where a field shows its border, background or value is extra: the fields are copied back in when the form is filled).`;

const r1 = (n: number) => Math.round(n * 10) / 10, r2 = (n: number) => Math.round(n * 100) / 100;
export interface CompareJob {
  dir: string; sizes: [number, number][]; chars: number[]; // the design's job folder (page-N.png), page sizes in points and characters of text
  dpi: number; pdfjsData: string; options: CompareTo;
  sources: { record: SavedSource; dir: string; pages: number[] }[];
  render(record: SavedSource, pages: number[]): Promise<string>; // fills the source's <stem>-N.png cache, returns the stem
}
// Pairs the design's pages with the listed source pages in order and compares
// each pair at the preview resolution. Returns diff images for the first failing pages.
export async function compareDesign(job: CompareJob): Promise<{ comparison: Comparison; diffs: { page: number; png: Buffer }[] }> {
  const { options, sources } = job, scale = job.dpi / 144, px = job.dpi / 72;
  const form = !!options.form, tolerance = form ? Math.min(options.tolerance_px, FORM_MATCH.tolerance) : options.tolerance_px;
  const settings = new Map((options.pages ?? []).map((p) => [p.page, p]));
  const total = sources.reduce((n, s) => n + s.pages.length, 0);
  const sourceAt = (k: number) => { let i = 0; while (k >= sources[i]!.pages.length) k -= sources[i++]!.pages.length; return { index: i, page: sources[i]!.pages[k]! }; };
  let next = 0;
  const pairs = job.sizes.map((_, i) => {
    const page = i + 1, set = settings.get(page);
    return { page, set, source: set?.skip || next >= total ? undefined : sourceAt(next++) };
  });
  // Each paired source page's size and text, from pdf.js.
  const info = new Map<string, { w: number; h: number; runs: Run[] }>();
  for (const [index, source] of sources.entries()) {
    const wanted = [...new Set(pairs.filter((p) => p.source?.index === index).map((p) => p.source!.page))];
    if (!wanted.length) continue;
    const doc = await loadPdf(new Uint8Array(await readFile(join(source.dir, source.record.source.pdf))), job.pdfjsData);
    try {
      for (const n of wanted) {
        const page = await doc.getPage(n);
        try { const size = pageInfo(page); info.set(`${index}:${n}`, { w: size.width_pt, h: size.height_pt, runs: await textRuns(page) }); } finally { page.cleanup(); }
      }
    } finally { await doc.loadingTask.destroy(); }
  }
  // Sizes first: only pages whose sizes agree are rendered and compared.
  const pages: PageCheck[] = [], compared: { check: PageCheck; set: (typeof pairs)[number]["set"]; source: { index: number; page: number }; runs: Run[] }[] = [];
  for (const { page, set, source } of pairs) {
    if (set?.skip) { pages.push({ page, pass: true, skipped: true }); continue; }
    if (!source) { pages.push({ page, pass: false, note: "No source page is left to compare this page with: list the source pages it recreates in compare_to.sources, or mark it skip if it is new." }); continue; }
    const { w, h, runs } = info.get(`${source.index}:${source.page}`)!, turn = set?.rotate ?? 0, cut = set?.crop;
    const check: PageCheck = { page, pass: false, source: source.index + 1, source_page: source.page, ...turn ? { rotate: turn } : {}, ...cut ? { crop: cut } : {} };
    pages.push(check);
    if (cut && (cut.x + cut.width > w + 1 || cut.y + cut.height > h + 1)) { check.note = `The crop reaches outside the source page, which is ${r2(w)} x ${r2(h)} pt.`; continue; }
    if (Math.max(w, h) > MAX_SOURCE_SIDE) { check.note = `The source page is ${r2(w)} x ${r2(h)} pt, too large to compare (at most ${MAX_SOURCE_SIDE} pt per side).`; continue; }
    let [sw, sh] = cut ? [cut.width, cut.height] : [w, h];
    if (turn % 180) [sw, sh] = [sh, sw];
    const [dw, dh] = job.sizes[page - 1]!;
    check.size_match = Math.abs(dw - sw) <= 1 && Math.abs(dh - sh) <= 1;
    if (!check.size_match) {
      check.size_pt = { design: [r2(dw), r2(dh)], source: [r2(sw), r2(sh)] };
      check.note = "The page sizes differ: give the design page the source page's size (after any crop and rotation).";
      continue;
    }
    compared.push({ check, set, source, runs });
  }
  const stems: string[] = [];
  for (const [index, source] of sources.entries()) {
    const needed = [...new Set(compared.filter((c) => c.source.index === index).map((c) => c.source.page))];
    if (needed.length) stems[index] = await job.render(source.record, needed); // one Typst run per file
  }
  const diffs: { page: number; png: Buffer }[] = [];
  for (const { check, set, source, runs } of compared) {
    const page = check.page, turn = set?.rotate ?? 0, cut = set?.crop;
    let reference: PNG = PNG.sync.read(await readFile(join(sources[source.index]!.dir, `${stems[source.index]}-${source.page}.png`)));
    if (cut) {
      const x = Math.min(reference.width - 1, Math.round(cut.x * px)), y = Math.min(reference.height - 1, Math.round(cut.y * px));
      reference = crop(reference, { x, y, width: Math.min(reference.width - x, Math.round(cut.width * px)), height: Math.min(reference.height - y, Math.round(cut.height * px)) });
    }
    reference = rotate(reference, turn);
    const design = PNG.sync.read(await readFile(join(job.dir, `page-${page}.png`)));
    const regions = (set?.regions ?? []).map((r) => ({ x: r.x * px, y: r.y * px, width: r.width * px, height: r.height * px, allow: r.allow }));
    const m = matchPages(reference, design, tolerance * scale, regions, scale);
    // Text kept as text: the design must have real text for at least half of the
    // source's characters (on the cropped part), not a picture of it.
    const shown = cut ? runs.filter((r) => r.x >= cut.x - 1 && r.x <= cut.x + cut.width && r.y >= cut.y && r.y <= cut.y + cut.height + 1) : runs;
    const chars = { source: charCount(shown), design: job.chars[page - 1] ?? 0 }, textKept = chars.source < 20 || chars.design * 2 >= chars.source;
    Object.assign(check, {
      pass: matchPasses(m, scale, form ? FORM_MATCH : MATCH) && textKept,
      missing_pct: Math.round(m.missing * 1e5) / 1e3, extra_pct: Math.round(m.extra * 1e5) / 1e3, largest_patch_px: Math.round(m.largest / (scale * scale)), text_chars: chars,
    });
    if (!check.pass && m.patches.length) check.differences = m.patches.map((p) => ({ x: r1(p.x / px), y: r1(p.y / px), width: r1(p.width / px), height: r1(p.height / px) }));
    if (!textKept) check.note = "The design page has far less real text than the source page: write the text as text, never as an image of it.";
    if (!check.pass && diffs.length < MAX_DIFFS) diffs.push({ page, png: PNG.sync.write(m.diff) });
  }
  const unused = total - next, comparison: Comparison = { pass: pages.every((p) => p.pass) && unused <= 0, tolerance_px: tolerance, ...form ? { form: true as const } : {}, pages };
  if (unused > 0) comparison.unused_source_pages = { count: unused, first: Array.from({ length: Math.min(unused, 5) }, (_, k) => { const s = sourceAt(next + k); return { source: s.index + 1, page: s.page }; }) };
  return { comparison, diffs };
}
