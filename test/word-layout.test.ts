import { test } from "node:test";
import assert from "node:assert/strict";
import { fontFamily, layoutPage, metricsProbe, pageFaces, polylines, type Face, type LayoutPage } from "../src/word-layout.js";
import { layoutDocument, type NativePara, type NativeTable } from "../src/wordcraft.js";
import { loadPdf, pageGraphics, type Shape, type Word } from "../src/pdf.js";
import { config } from "../src/config.js";
import { makePdf, text } from "./pdf-fixture.js";

type Obj = Record<string, any>;
const fonts = { "NotoSans-Regular": { bold: false, italic: false, ascent: 1.07, descent: -0.29 }, "NotoSans-Bold": { bold: true, italic: false, ascent: 1.07, descent: -0.29 } };
const faces: Record<string, Face> = { "NotoSans-Regular": { family: "Noto Sans", bold: false, italic: false, space: 0.26 }, "NotoSans-Bold": { family: "Noto Sans", bold: true, italic: false, space: 0.26 } };
const word = (text: string, x: number, baseline: number, width: number, extra: Partial<Word> = {}): Word => ({ text, x, y: baseline - 10, width, height: 13, baseline, size: 10, font: "NotoSans-Regular", color: "#000000", ...extra });
const page = (extra: Partial<LayoutPage> = {}): LayoutPage => ({ width: 595, height: 842, words: [], shapes: [], images: [], fonts, tables: [], undecoded: 0, ...extra });
const anchor = (laid: ReturnType<typeof layoutPage>) => laid.blocks[0] as NativePara;
const boxes = (laid: ReturnType<typeof layoutPage>) => (anchor(laid).objects ?? []).filter((o) => o.kind === "textBox") as Obj[];
const body = (laid: ReturnType<typeof layoutPage>, box: Obj) => laid.parts[String(box.story)]!.blocks as NativePara[];
// Where Word puts each line's baseline: exact line heights stack from the box's
// top, and a baseline sits at its line's top plus the height less the descent.
function baselines(box: Obj, paras: NativePara[], descent: number) {
  let top = box.float.y as number;
  return paras.flatMap((p) => {
    const L = (p.props.lineSpacing as { value: number }).value, lines = p.text.split("\n");
    top += p.props.spaceBefore as number;
    return lines.map(() => { top += L; return Math.round((top - descent) * 100) / 100; });
  });
}

test("text is laid out in page-anchored text boxes whose exact line heights land every baseline", () => {
  const words = [
    word("Report", 72, 70, 60, { size: 18, font: "NotoSans-Bold" }),
    ...[100, 114.8, 129.6].flatMap((b, i) => [word(`line${i}`, 72, b, 25), word("of", 101, b, 10), word("text", 115, b, 20)]),
    word("Second", 72, 150, 35), word("paragraph", 110, 150, 45),
    word("Far", 400, 100, 20), // another column on a shared baseline
  ];
  const laid = layoutPage(page({ words }), faces, "structured"), [main, far] = boxes(laid);
  assert.equal(boxes(laid).length, 2, "the column far to the right is its own box");
  assert.deepEqual([main!.float.hRel, main!.float.vRel, main!.float.wrap, main!.float.x], ["page", "page", "inFrontOfText", 72]);
  const paras = body(laid, main!);
  assert.deepEqual(paras.map((p) => p.text), ["Report", "line0 of text\nline1 of text\nline2 of text", "Second paragraph"], "lines with one pitch and indent share a paragraph");
  assert.deepEqual(paras.map((p) => (p.props.lineSpacing as { rule: string }).rule), ["exactly", "exactly", "exactly"]);
  // Heading and body share the descent ratio, so every baseline is checked with it.
  const got = baselines(main!, paras, 0.29 * 10), want = [70, 100, 114.8, 129.6, 150];
  // The 18 pt heading's descent is larger: its own baseline lands 0.29 * 8 pt lower in this replay.
  got[0] = Math.round((got[0]! - 0.29 * 8) * 100) / 100;
  got.forEach((b, i) => assert.ok(Math.abs(b - want[i]!) <= 0.06, `baseline ${i}: ${b} vs ${want[i]}`));
  // The gap after "line0" is 4 pt; a 10 pt space is 2.6 pt, so its run adds 1.4 pt.
  const runs = paras[1]!.runs, gap = runs[1]!;
  assert.deepEqual([paras[1]!.text.slice(5, 6), gap.props?.spacing, gap.props?.kern, gap.props?.font], [" ", 1.4, 1, "Noto Sans"]);
  assert.equal(body(laid, far!)[0]!.text, "Far");
  assert.equal(far!.float.x, 400);
  assert.equal(anchor(laid).text, "￼".repeat(2));
  // Line by line: every line its own box.
  assert.equal(boxes(layoutPage(page({ words }), faces, "lines")).length, 6);
});

test("a word Word sets wider or narrower than the PDF (tracking, subscript glyphs) spreads the difference over its characters", () => {
  // "H2O" is 20 pt wide in the PDF, but Word's full-size 2 makes it 23 pt: each gap loses 1.5 pt and the next word stays put.
  const measured = { ...faces, "NotoSans-Regular": { ...faces["NotoSans-Regular"]!, widths: { H2O: 2.3, and: 1.7 } } };
  const laid = layoutPage(page({ words: [word("H2O", 72, 100, 20), word("and", 96, 100, 17)] }), measured, "structured");
  const [h2o, space, and] = body(laid, boxes(laid)[0]!)[0]!.runs;
  assert.deepEqual([h2o!.props?.spacing, space!.props?.spacing, and!.props?.spacing], [-1.5, 2.9, undefined]);
});

test("lines of a block keep their own indents; a style change mid-word needs no space; unsafe characters are replaced", () => {
  const words = [
    word("Centered", 100, 100, 50), word("wider", 80, 115, 30), word("line", 113, 115, 20),
    word("Bold", 72, 140, 25, { font: "NotoSans-Bold" }), word("face", 97, 140, 22), // one word, two styles
    word("a￼b\u0007c", 72, 160, 30), word("hy­", 72, 175, 12),
  ];
  const laid = layoutPage(page({ words }), faces, "structured"), paras = boxes(laid).flatMap((b) => body(laid, b));
  const centered = paras.find((p) => p.text === "Centered")!, wider = paras.find((p) => p.text === "wider line")!;
  assert.equal((wider.props.indentLeft as number) - (centered.props.indentLeft as number), -20);
  const styled = paras.find((p) => p.text.startsWith("Bold"))!;
  assert.equal(styled.text, "Boldface\na\ufffdb\ufffdc", "U+FFFC is WordCraft's object placeholder and never comes from text");
  assert.ok(paras.some((p) => p.text === "hy-"), "a line-end soft hyphen shows");
  assert.deepEqual(styled.runs.slice(0, 2).map((r) => [r.len, r.props?.bold ?? false]), [[4, true], [4, false]], "no space between the two styles of one word");
});

test("shapes become Word shapes behind the text, images pictures, and unsupported paint is noted", () => {
  const shapes: Shape[] = [
    { kind: "rect", x: 10, y: 20, width: 100, height: 50, stroke: "#0000ff", fill: "#ff0000", stroke_width: 2 },
    { kind: "rect", x: 10, y: 80, width: 40, height: 10, stroke: null, fill: "#00ff00", opacity: 0.25 },
    { kind: "line", x: 10, y: 100, width: 200, height: 0, x1: 10, y1: 100, x2: 210, y2: 100, stroke: "#333333", fill: null, stroke_width: 1, dash: [3, 3] },
    { kind: "line", x: 10, y: 110, width: 50, height: 30, x1: 10, y1: 140, x2: 60, y2: 110, stroke: "#333333", fill: null, stroke_width: 1 },
    { kind: "path", x: 0, y: 0, width: 20, height: 20, d: "M 0 10 C 0 0 20 0 20 10 L 10 20", stroke: null, fill: "#ba3862" },
    { kind: "rect", x: 0, y: 0, width: 5, height: 5, stroke: null, fill: "pattern" },
  ];
  const laid = layoutPage(page({ shapes, images: [{ x: 300, y: 400, width: 100, height: 50, png: Buffer.from("png") }] }), faces, "structured");
  const objects = anchor(laid).objects as Obj[];
  assert.deepEqual(objects.map((o) => o.kind ?? o.type), ["rectangle", "rectangle", "line", "freeform", "freeform", "image"]);
  assert.ok(objects.every((o) => o.float.wrap === "behindText" && o.float.hRel === "page"));
  assert.deepEqual(objects.map((o) => o.float.z), [1, 2, 3, 4, 5, 6], "painting order");
  assert.deepEqual(objects[1]!.fill, { type: "solid", color: "#00ff00", transparency: 75 });
  assert.deepEqual([objects[2]!.h, objects[2]!.extra], [0, { dash: "dash" }]);
  assert.deepEqual(objects[3]!.freeform.paths, [{ pts: [[0, 30], [50, 0]], closed: false }]);
  const curve = objects[4]!.freeform.paths[0];
  assert.ok(curve.closed && curve.pts.length > 6, "a filled curve is flattened and closed");
  assert.match(objects[5]!.media, /^image-[0-9a-f]{16}\.png$/);
  assert.deepEqual(Object.keys(laid.media), [objects[5]!.media], "pictures are named by content, so a repeated image is stored once");
  assert.deepEqual(laid.notes, ["1 gradient or pattern fill(s) left out"]);
});

test("a ruled table becomes a floating Word table with exact rows, borders from its rules and shading from its fills", () => {
  const xs = [72, 192, 272], ys = [100, 120, 140];
  const rules: Shape[] = [
    ...ys.map((y) => ({ kind: "line" as const, x: 72, y, width: 200, height: 0, x1: 72, y1: y, x2: 272, y2: y, stroke: "#333333", fill: null, stroke_width: 0.8 })),
    ...xs.map((x) => ({ kind: "line" as const, x, y: 100, width: 0, height: 40, x1: x, y1: 100, x2: x, y2: 140, stroke: "#333333", fill: null, stroke_width: 0.8 })),
  ];
  const fill: Shape = { kind: "rect", x: 72, y: 100, width: 200, height: 20, stroke: null, fill: "#eaf4f5" };
  const cells = [word("Item", 77, 114, 22, { font: "NotoSans-Bold" }), word("Cost", 197, 114, 22), word("Paper", 77, 134, 28), word("4", 197, 134, 6)];
  const table = { method: "ruled" as const, x: 72, y: 100, width: 200, height: 40, column_bounds: xs, row_bounds: ys, rows: [["Item", "Cost"], ["Paper", "4"]] };
  const laid = layoutPage(page({ words: [...cells, word("Below", 72, 170, 30)], shapes: [fill, ...rules], tables: [table] }), faces, "structured");
  const made = laid.blocks[1] as NativeTable;
  assert.deepEqual(laid.blocks.map((b) => b.kind), ["para", "table", "para"], "a paragraph follows the table");
  assert.deepEqual([made.grid, made.props.float, made.props.cellMargins], [[120, 80], { hRel: "page", vRel: "page", x: 72, y: 100, overlap: true }, [0, 0, 0, 0]]);
  assert.deepEqual(made.rows.map((r) => [r.props.height, r.props.heightRule]), [[20, "exact"], [20, "exact"]]);
  const first = made.rows[0]!.cells[0]!;
  assert.deepEqual([first.props.shading, (first.props.borders as Obj).top, (first.blocks[0] as NativePara).text], ["#eaf4f5", { style: "single", width: 0.8, color: "#333333" }, "Item"]);
  assert.equal((first.blocks[0] as NativePara).props.indentLeft, 5);
  assert.equal(made.rows[1]!.cells[0]!.props.shading, undefined);
  assert.deepEqual(anchor(laid).objects!.map((o) => o.kind), ["textBox"], "rules and fills became the table's borders and shading; only 'Below' is a text box");
  // In line-by-line layout, or when a word crosses a cell edge, the table stays shapes and text.
  assert.deepEqual(layoutPage(page({ words: cells, shapes: rules, tables: [table] }), faces, "lines").blocks.length, 1);
  const crossing = layoutPage(page({ words: [...cells, word("straddling", 170, 134, 40)], shapes: rules, tables: [table] }), faces, "structured");
  assert.equal(crossing.blocks.length, 1);
});

test("turned words share a turned text box whose baseline starts at their origin", () => {
  const angle = -30, a = angle * Math.PI / 180, origin: [number, number] = [372, 379.85];
  const words = [word("Tilted", 366, 355, 32, { angle, origin, length: 28.7 }), word("note", 393, 342, 28, { angle, origin: [origin[0] + 31.6 * Math.cos(a), origin[1] + 31.6 * Math.sin(a)], length: 23.6 })];
  const laid = layoutPage(page({ words }), faces, "structured"), [box] = boxes(laid);
  assert.equal(boxes(laid).length, 1);
  assert.equal(body(laid, box!)[0]!.text, "Tilted note");
  assert.equal(box!.float.rot, 330);
  // Word turns the box about its centre: the box's baseline start maps back to the origin.
  const { x, y } = box!.float, w = box!.w, h = box!.h, L = (body(laid, box!)[0]!.props.lineSpacing as { value: number }).value;
  const px = -w / 2, py = L - 0.29 * 10 - h / 2, cx = x + w / 2, cy = y + h / 2;
  assert.ok(Math.abs(cx + px * Math.cos(a) - py * Math.sin(a) - origin[0]) < 0.01 && Math.abs(cy + px * Math.sin(a) + py * Math.cos(a) - origin[1]) < 0.01);
  assert.match(laid.notes[0]!, /turned text box/);
});

test("pages join one document: sections for size changes, page breaks otherwise, stories numbered across pages", () => {
  const one = (text: string) => layoutPage(page({ words: [word(text, 72, 100, 30)] }), faces, "structured");
  const doc = layoutDocument("Copy", [{ w: 595, h: 842, laid: one("a") }, { w: 595, h: 842, laid: one("b") }, { w: 842, h: 595, laid: one("c") }]);
  const paras = doc.body as NativePara[];
  assert.deepEqual(paras.map((p) => p.props.pageBreakBefore), [false, true, false]);
  assert.deepEqual([paras[0]!.section, paras[1]!.section?.pageW, paras[1]!.section?.start], [undefined, 595, "nextPage"]);
  assert.deepEqual([doc.lastSection.pageW, doc.lastSection.pageH, doc.lastSection.marginTop], [842, 595, 0]);
  assert.deepEqual(paras.map((p) => p.objects![0]!.story), [1, 2, 3]);
  assert.deepEqual(Object.entries(doc.parts!).map(([k, v]) => [k, (v.blocks[0] as NativePara).text]), [["1", "a"], ["2", "b"], ["3", "c"]]);
});

test("PDF font names map to installed families; the metrics probe quotes families and words; path data flattens", () => {
  const installed = ["Noto Sans", "Noto Sans Mono", "DejaVu Sans", "Arial", "Times New Roman"];
  assert.deepEqual(["NotoSans-BoldItalic", "NotoSansMono-Regular", "ABCDEF+DejaVuSans", "ArialMT", "TimesNewRomanPS-BoldMT", "FooBar-Regular"].map((n) => fontFamily(n, installed)),
    ["Noto Sans", "Noto Sans Mono", "DejaVu Sans", "Arial", "Times New Roman", "Foo Bar"]);
  const probe = metricsProbe([{ family: 'Evil") #panic("x', bold: true, italic: false, texts: ['#read("/etc/passwd")', "a\\b"] }, { family: "Noto Sans", bold: false, italic: false, texts: [] }]);
  assert.ok(probe.includes('measured("Evil\\") #panic(\\"x", "bold", "normal", ("#read(\\"/etc/passwd\\")", "a\\\\b",))'), probe);
  assert.ok(probe.includes('measured("Noto Sans", "regular", "normal", ())'));
  const faces = pageFaces([page({ words: [word("hy\u00ad", 0, 10, 5), word("hy\u00ad", 0, 20, 5), word("x", 0, 30, 5, { font: "NotoSans-Bold" })] })], ["Noto Sans"]);
  assert.deepEqual(faces, { "NotoSans-Regular": { family: "Noto Sans", bold: false, italic: false, texts: ["hy-"] }, "NotoSans-Bold": { family: "Noto Sans", bold: true, italic: false, texts: ["x"] } }, "each text once, as Word gets it");
  assert.deepEqual(polylines("M 0 0 L 10 0 L 10 10 Z M 20 20 L 30 30"), [{ pts: [[0, 0], [10, 0], [10, 10]], closed: true }, { pts: [[20, 20], [30, 30]], closed: false }]);
  const curve = polylines("M 0 0 Q 10 10 20 0")[0]!;
  assert.deepEqual([curve.pts[0], curve.pts.at(-1)], [[0, 0], [20, 0]]);
});

test("pageGraphics metrics: turned words' lengths and long paths' data", async () => {
  const long = Array.from({ length: 1000 }, (_, i) => `${100 + i % 50} ${100 + i} l`).join(" ");
  const pdf = makePdf({ pages: [{ width: 400, height: 400, content: [`BT /F1 12 Tf 0.866 0.5 -0.5 0.866 100 100 Tm (Tilted) Tj ET`, text(50, 300, "Plain"), `0 0 1 RG 50 50 m ${long} S`].join("\n") }] });
  const doc = await loadPdf(new Uint8Array(pdf), config().pdfjsData);
  try {
    const page = await doc.getPage(1), [plain, measured] = [await pageGraphics(page), await pageGraphics(page, true)];
    const turned = measured.words.find((w) => w.text === "Tilted")!;
    assert.ok(Math.abs(turned.length! - 29.34) < 0.05, `Helvetica "Tilted" at 12 pt is 29.34 pt long: ${turned.length}`);
    assert.equal(measured.words.find((w) => w.text === "Plain")!.length, undefined);
    assert.equal(plain.words.find((w) => w.text === "Tilted")!.length, undefined);
    assert.equal(plain.shapes[0]!.d, undefined, "read_source keeps results small");
    assert.ok(measured.shapes[0]!.d!.length > 4000);
  } finally { await doc.loadingTask.destroy(); }
});
