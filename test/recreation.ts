// What an agent writes to recreate pages from read_source's words, vectors and
// images, as reference/recreate-in-typst.md describes: one function per page
// that places every element at its position, and one #page call per page, so
// page operations are edits of those calls; a form's recreation leaves out what
// its fields draw. Shared by the integration and smoke tests.
import { quote } from "../src/typst.js";

export interface ReadWord { text: string; x: number; baseline: number; size: number; font: string; bold?: boolean; italic?: boolean; color: string | null; angle?: number; origin?: [number, number]; field?: boolean }
export interface ReadVector { kind: "line" | "rect" | "path"; x: number; y: number; width: number; height: number; x1?: number; y1?: number; x2?: number; y2?: number; d?: string; stroke: string | null; fill: string | null; stroke_width?: number; even_odd?: boolean; field?: boolean }
export interface ReadImage { path: string; x: number; y: number; width: number; height: number; field?: boolean }
export interface ReadPage { page: number; width_pt: number; height_pt: number; words?: ReadWord[]; vectors?: ReadVector[]; images?: ReadImage[] }

// Text placed by its baseline: with both edges at the baseline, dy is the baseline.
export const PREAMBLE = `#set text(top-edge: "baseline", bottom-edge: "baseline")\n#let at(x, y, body) = place(top + left, dx: x * 1pt, dy: y * 1pt, body)\n`;
// The family of a PDF font name such as ABCDEF+NotoSans-BoldItalic: Noto Sans.
export const family = (font: string) => font.replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0]!.replace(/([a-z])([A-Z])/g, "$1 $2");
const n = (v: number) => +v.toFixed(2);
// Vectors first (fills under text), then images, then the words.
export function pageFunction(name: string, page: ReadPage, assetName: (image: ReadImage, index: number) => string): string {
  const body: string[] = [];
  const stroke = (v: ReadVector) => v.stroke && v.stroke !== "pattern" ? `${n(v.stroke_width ?? 1)}pt + rgb(${quote(v.stroke)})` : "none";
  const fill = (v: ReadVector) => v.fill && v.fill !== "pattern" ? `rgb(${quote(v.fill)})` : "none";
  for (const v of page.vectors ?? []) {
    if (v.kind === "line") body.push(`place(top + left, line(start: (${n(v.x1!)}pt, ${n(v.y1!)}pt), end: (${n(v.x2!)}pt, ${n(v.y2!)}pt), stroke: ${stroke(v)}))`);
    else if (v.kind === "rect") body.push(`at(${n(v.x)}, ${n(v.y)}, rect(width: ${n(v.width)}pt, height: ${n(v.height)}pt, fill: ${fill(v)}, stroke: ${stroke(v)}))`);
    else {
      // Paths as inline SVG over the whole page, in page points.
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width_pt}" height="${page.height_pt}" viewBox="0 0 ${page.width_pt} ${page.height_pt}"><path d="${v.d}" fill="${v.fill && v.fill !== "pattern" ? v.fill : "none"}"${v.even_odd ? ' fill-rule="evenodd"' : ""} stroke="${v.stroke && v.stroke !== "pattern" ? v.stroke : "none"}" stroke-width="${v.stroke_width ?? 1}"/></svg>`;
      body.push(`place(top + left, image(bytes(${quote(svg)}), format: "svg", width: ${page.width_pt}pt))`);
    }
  }
  page.images?.forEach((image, i) => body.push(`at(${n(image.x)}, ${n(image.y)}, image(${quote(assetName(image, i))}, width: ${n(image.width)}pt, height: ${n(image.height)}pt, fit: "stretch"))`));
  for (const w of page.words ?? []) {
    const style = `${w.bold ? `, weight: "bold"` : ""}${w.italic ? `, style: "italic"` : ""}`;
    const word = `text(font: ${quote(family(w.font))}, size: ${n(w.size)}pt${style}, fill: rgb(${quote(w.color ?? "#000000")}), ${quote(w.text)})`;
    // A turned word turns about the start of its baseline.
    body.push(w.angle && w.origin ? `at(${n(w.origin[0])}, ${n(w.origin[1])}, rotate(${w.angle}deg, origin: bottom + left, reflow: false, ${word}))` : `at(${n(w.x)}, ${n(w.baseline)}, ${word})`);
  }
  return `#let ${name}() = {\n  ${body.join("\n  ")}\n}\n`;
}
export const pageCall = (name: string, width: number, height: number, extra = "") => `#page(width: ${width}pt, height: ${height}pt, margin: 0pt${extra}, ${name}())\n`;
// The same page turned clockwise by 90 degrees: the page's sides swap, and its
// content turns about its top-left corner and moves right by the old height.
export const rotatedCall = (name: string, width: number, height: number) =>
  `#page(width: ${height}pt, height: ${width}pt, margin: 0pt, place(top + left, dx: ${height}pt, rotate(90deg, origin: top + left, reflow: false, block(width: ${width}pt, height: ${height}pt, ${name}()))))\n`;
// A PDF form's recreation (reference/forms.md): every page without what its
// fields draw, the standard PDF fonts as Typst draws them, images under their
// exported file names; for compare_to { form: true }.
const STANDARD: Record<string, string> = { Helvetica: "Nimbus Sans", Times: "Nimbus Roman", Courier: "Nimbus Mono PS" };
export function formTypst(pages: ReadPage[], assetName: (image: ReadImage, index: number) => string = (image) => image.path.split(/[/\\]/).pop()!): string {
  const kept = pages.map((p) => ({ ...p, words: p.words?.filter((w) => !w.field).map((w) => ({ ...w, font: STANDARD[family(w.font)] ?? w.font })), vectors: p.vectors?.filter((v) => !v.field), images: p.images?.filter((i) => !i.field) }));
  return PREAMBLE + kept.map((p) => pageFunction(`p${p.page}`, p, assetName)).join("") + kept.map((p) => pageCall(`p${p.page}`, p.width_pt, p.height_pt)).join("");
}
