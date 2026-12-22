import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts, degrees, rgb } from "pdf-lib";
import { config } from "../src/config.js";
import { loadPdf, pageGraphics, type Graphics, type Word } from "../src/pdf.js";
import {
  checkLayout, checkValues, copyFields, drawEntries, EntryFonts, fillFields, flattenFields, formFields, formLayoutSchema, formStructure, pdfjsFrame, shown, unfilledRequired, unshown, viewCopy, type FillValue, type Frame,
} from "../src/forms.js";
import { formChanges, readPdfPages } from "../src/edits.js";
import { fillableForm } from "./form-fixture.js";

const pdfjsData = config().pdfjsData;
// A Noto Sans for text Helvetica can't write: the package's, else one installed here.
const noto = ["build/doculizer-linux-x64/fonts/NotoSans-Regular.ttf", "/usr/share/fonts/noto/NotoSans-Regular.ttf", "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"].find((p) => existsSync(p));

// pdf.js takes over the buffer it reads: give it copies.
const fieldsOf = async (bytes: Uint8Array) => { const doc = await loadPdf(bytes.slice(), pdfjsData); try { return await formFields(doc); } finally { await doc.loadingTask.destroy(); } };
const graphics = async (bytes: Uint8Array, n = 1): Promise<Graphics & { frame: Frame; annotations: number }> => {
  const doc = await loadPdf(bytes.slice(), pdfjsData);
  try { const page = await doc.getPage(n); return { ...await pageGraphics(page), frame: pdfjsFrame(page), annotations: (await page.getAnnotations()).length }; } finally { await doc.loadingTask.destroy(); }
};
const inside = (w: Word, box: { x: number; y: number; width: number; height: number }) => w.x >= box.x - 1 && w.x + w.width <= box.x + box.width + 1 && w.y >= box.y - 1 && w.y + w.height <= box.y + box.height + 1;

test("fillable fields are read with their types, places, options, values and flags", async () => {
  const fields = await fieldsOf(await fillableForm());
  assert.deepEqual(fields.map((f) => [f.field_id, f.type, f.page]), [
    ["applicant.name", "text", 1], ["office.use", "text", 1], ["agree", "checkbox", 1], ["color", "radio_group", 1], ["langs", "choice", 1], ["country", "choice", 1], ["code", "text", 2],
  ]);
  const by = Object.fromEntries(fields.map((f) => [f.field_id, f]));
  assert.deepEqual([by["applicant.name"]!.rect, by["applicant.name"]!.box, by["applicant.name"]!.required, by["applicant.name"]!.value], [[99.5, 689.5, 300.5, 712.5], { x: 99.5, y: 79.5, width: 201, height: 23 }, true, ""]);
  assert.deepEqual([by.agree!.checked_value, by.agree!.unchecked_value, by.agree!.value], ["Yes", "Off", "Off"]);
  assert.deepEqual(by.color!.radio_options!.map((o) => [o.value, o.page, o.box.x]), [["Red", 1, 99.5], ["Blue", 1, 149.5]]);
  assert.equal(by.color!.rect, undefined, "a radio group's places are its options'");
  assert.deepEqual(by.country!.choice_options, [{ value: "US", text: "United States" }, { value: "CA", text: "Canada" }]);
  assert.deepEqual([by.langs!.multi_select, by.langs!.value], [true, []]);
  assert.deepEqual([by["office.use"]!.read_only, by["office.use"]!.value], [true, "X12"]);
  assert.deepEqual([by.code!.max_length, by.code!.multiline], [5, undefined]);
});

test("fill values: every problem is returned at once", async () => {
  const bytes = await fillableForm(), fields = await fieldsOf(bytes), fonts = await EntryFonts.open(await PDFDocument.create(), null);
  const errors = await checkValues(fields, [
    { field_id: "name", page: 1, value: "Ada" },
    { field_id: "agree", page: 2, value: "On" },
    { field_id: "color", page: 1, value: "Green" },
    { field_id: "country", page: 1, value: "Canada" },
    { field_id: "langs", page: 1, value: ["English", "Latin"] },
    { field_id: "code", page: 2, value: "1234567" },
    { field_id: "applicant.name", page: 1, value: "Ada\nLovelace" },
    { field_id: "office.use", page: 1, value: "Y" },
    { field_id: "agree", page: 1, value: "/Yes" },
    { field_id: "applicant.name", page: 1, value: "Ada 😀" },
  ], fonts);
  const expected = [
    /values\[0\] \("name"\): no field has this field_id\. Did you mean "applicant\.name"\?/, /values\[1\] \("agree"\): the field is on page 1, not page 2/, /checked_value "Yes" or its unchecked_value "Off", not "On"/,
    /"Green"/, /"Canada" is not among the choice_options' values "US", "CA"\. Pass the value, not the text: "CA" for "Canada"/, /"Latin" is not among/, /holds at most 5 characters; this value has 7/,
    /holds one line; the value has line breaks/, /read-only/, /values\[8\] \("agree"\): this field is given more than once/, /values\[9\].*given more than once/, /no bundled font can draw "😀"/,
  ];
  for (const pattern of expected) assert.ok(errors.some((e) => pattern.test(e)), `${pattern}\n${errors.join("\n")}`);
  assert.equal(errors.filter((e) => /values\[8\]/.test(e)).length, 1, "a checkbox value may carry the name's slash");
  assert.deepEqual(await checkValues(fields, [{ field_id: "country", page: 1, value: "CA" }, { field_id: "langs", page: 1, value: ["English", "German"] }], fonts), []);
  assert.deepEqual(unfilledRequired(fields, [{ field_id: "agree", page: 1, value: "Yes" }]), ["applicant.name"]);
});

test("filled fields keep their form, get appearances viewers and pdf.js draw, and flatten into page content", async () => {
  const bytes = await fillableForm(), fields = await fieldsOf(bytes), doc = await PDFDocument.load(bytes), fonts = await EntryFonts.open(doc, null);
  const values: FillValue[] = [
    { field_id: "applicant.name", page: 1, value: "Ada Lovelace" }, { field_id: "agree", page: 1, value: "Yes" }, { field_id: "color", page: 1, value: "Blue" },
    { field_id: "country", page: 1, value: "CA" }, { field_id: "langs", page: 1, value: ["English", "German"] }, { field_id: "code", page: 2, value: "AB12" },
  ];
  assert.deepEqual(await checkValues(fields, values, fonts), []);
  await fillFields(doc, fields, values, fonts);
  const filled = await doc.save({ updateFieldAppearances: false }), after = await fieldsOf(filled), by = Object.fromEntries(after.map((f) => [f.field_id, f]));
  assert.deepEqual([by["applicant.name"]!.value, by.agree!.value, by.color!.value, by.country!.value, by.langs!.value, by.code!.value], ["Ada Lovelace", "Yes", "Blue", "CA", ["English", "German"], "AB12"]);
  // pdf.js maps each widget's appearance onto its rectangle: the value's words sit inside the field.
  const page = await graphics(filled), box = by["applicant.name"]!.box!;
  for (const text of ["Ada", "Lovelace"]) assert.ok(page.words.some((w) => w.text === text && inside(w, box)), `${text} inside ${JSON.stringify(box)}: ${JSON.stringify(page.words.map((w) => [w.text, w.x, w.y]))}`);
  // The view copy draws the appearances into the page content and drops the annotations.
  const view = await viewCopy(filled), seen = await graphics(view!);
  assert.equal(seen.annotations, 0);
  assert.ok(seen.words.some((w) => w.text === "Lovelace" && inside(w, box)));
  assert.equal(await viewCopy(await (await PDFDocument.create()).save()), null, "nothing to draw");
  // Flattened: no fields left, the values are page content where they were.
  const flat = await PDFDocument.load(filled);
  flattenFields(flat);
  const flattened = await flat.save();
  assert.deepEqual(await fieldsOf(flattened), []);
  const flatPage = await graphics(flattened);
  assert.equal(flatPage.annotations, 0);
  assert.ok(flatPage.words.some((w) => w.text === "Lovelace" && inside(w, box)));
  assert.ok((await graphics(flattened, 2)).words.some((w) => w.text === "AB12"));
});

// The fixture form's recreation as design_typst makes it: the same pages and printed text, no fields.
async function recreation() {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText("Name", { x: 50, y: 700, size: 12, font }); doc.addPage([612, 792]);
  return doc;
}

test("form fields are marked in what pdf.js reads, and the form's printed pages leave them out", async () => {
  const bytes = await fillableForm(), page = await graphics(bytes), word = (t: string) => page.words.find((w) => w.text === t);
  assert.deepEqual([word("Name")?.field, word("X12")?.field], [undefined, true], "the read-only field's value is the field's, the label the page's");
  assert.ok(page.shapes.some((s) => s.field) && page.shapes.every((s) => s.field), "the field borders are the fields'");
  const printed = await viewCopy(bytes, false), seen = await graphics(printed!);
  assert.deepEqual([seen.annotations, seen.words.map((w) => w.text), seen.shapes.length], [0, ["Name"], 0]);
  assert.deepEqual(await fieldsOf(printed!), []);
  assert.equal(await viewCopy(await (await PDFDocument.create()).save(), false), null, "nothing to drop");
});

test("a form's fields are copied into its recreation where the form shows them, filled there, read back and flattened", async () => {
  const bytes = await fillableForm(), source = await fieldsOf(bytes), target = await recreation();
  assert.deepEqual(copyFields(await PDFDocument.load(bytes), target), []);
  const copied = await target.save({ updateFieldAppearances: false });
  assert.deepEqual(await fieldsOf(copied), source, "the same names, types, pages, rects, boxes, options, values and flags");
  assert.ok((await graphics(copied)).words.some((w) => w.text === "X12" && w.field && inside(w, source.find((f) => f.field_id === "office.use")!.box!)), "the read-only value shows where it did");
  const values: FillValue[] = [{ field_id: "applicant.name", page: 1, value: "Ada Lovelace" }, { field_id: "agree", page: 1, value: "Yes" }, { field_id: "color", page: 1, value: "Blue" }, { field_id: "country", page: 1, value: "CA" }, { field_id: "code", page: 2, value: "AB12" }];
  const fonts = await EntryFonts.open(target, null);
  assert.deepEqual(await checkValues(source, values, fonts), []);
  await fillFields(target, source, values, fonts);
  const filled = await target.save({ updateFieldAppearances: false }), by = Object.fromEntries((await fieldsOf(filled)).map((f) => [f.field_id, f]));
  assert.deepEqual([by["applicant.name"]!.value, by.agree!.value, by.color!.value, by.country!.value, by.code!.value, by["office.use"]!.value], ["Ada Lovelace", "Yes", "Blue", "CA", "AB12", "X12"]);
  const page = await graphics(filled), box = by["applicant.name"]!.box!;
  assert.ok(page.words.some((w) => w.text === "Lovelace" && inside(w, box)) && page.words.some((w) => w.text === "Name" && !w.field), "the value in its field, over the recreation's own text");
  const flattened = await PDFDocument.load(filled);
  flattenFields(flattened);
  const flat = await flattened.save();
  assert.deepEqual(await fieldsOf(flat), []);
  assert.ok((await graphics(flat)).words.some((w) => w.text === "Lovelace" && inside(w, box) && !w.field), "flattened into the page content");
});

test("on a page the form turns with /Rotate, copied fields keep their displayed place and their values stand upright", async () => {
  const form = await PDFDocument.create(), page = form.addPage([612, 792]);
  page.setRotation(degrees(90));
  // Upright on the turned page: the widget's own rotation (/MK /R) turns its appearance back.
  const field = form.getForm().createTextField("turned");
  field.addToPage(page, { x: 100, y: 300, width: 40, height: 200, borderColor: rgb(0, 0, 0) });
  field.acroField.getWidgets()[0]!.getOrCreateAppearanceCharacteristics().setRotation(90);
  field.setFontSize(12); field.setText("Ada");
  const bytes = await form.save(), [before] = await fieldsOf(bytes), target = await PDFDocument.create();
  target.addPage([792, 612]);
  copyFields(await PDFDocument.load(bytes), target);
  const copied = await target.save({ updateFieldAppearances: false }), [after] = await fieldsOf(copied);
  assert.deepEqual([after!.box, after!.value], [before!.box, "Ada"]);
  assert.deepEqual(after!.rect, [before!.box!.x, 612 - before!.box!.y - before!.box!.height, before!.box!.x + before!.box!.width, 612 - before!.box!.y].map((v) => Math.round(v * 100) / 100));
  const [original, turned] = [await graphics(bytes), await graphics(copied)], word = (g: Graphics) => g.words.find((w) => w.text === "Ada")!;
  assert.ok(word(original).angle === undefined && inside(word(original), before!.box!), JSON.stringify(word(original)));
  assert.deepEqual([word(turned), turned.shapes], [word(original), original.shapes], "the form's own appearance shows the same on the unturned page");
  const fonts = await EntryFonts.open(target, null);
  await fillFields(target, [after!], [{ field_id: "turned", page: 1, value: "Bo" }], fonts);
  const filled = (await graphics(await target.save({ updateFieldAppearances: false }))).words.find((w) => w.text === "Bo")!;
  assert.ok(filled.angle === undefined && inside(filled, after!.box!), `a new value stands upright: ${JSON.stringify(filled)}`);
});

test("copying leaves field actions and a signature's value behind, and says so", async () => {
  const doc = await PDFDocument.load(await fillableForm()), page = doc.getPage(1);
  doc.getForm().getTextField("applicant.name").acroField.dict.set(PDFName.of("AA"), doc.context.obj({ K: { S: "JavaScript", JS: PDFString.of("app.alert(1)") } }));
  const sig = doc.context.register(doc.context.obj({ FT: "Sig", T: PDFString.of("sign"), V: { Type: "Sig", Filter: "Adobe.PPKLite" }, Type: "Annot", Subtype: "Widget", Rect: [100, 100, 250, 130], P: page.ref }));
  page.node.addAnnot(sig); doc.getForm().acroForm.addField(sig);
  const target = await recreation(), notes = copyFields(doc, target);
  assert.equal(notes.length, 2); assert.match(notes.join(" "), /scripts, calculations, submit buttons[\s\S]*signature was not copied/);
  const copied = await PDFDocument.load(await target.save({ updateFieldAppearances: false })), dict = (name: string) => copied.getForm().getField(name).acroField.dict;
  assert.equal(dict("applicant.name").has(PDFName.of("AA")), false);
  assert.deepEqual([dict("sign").has(PDFName.of("V")), dict("sign").lookup(PDFName.of("FT"))?.toString()], [false, "/Sig"]);
  assert.ok(copied.getPage(1).node.Annots()!.asArray().some((a) => copied.context.lookup(a) instanceof PDFDict && copied.context.lookup(a, PDFDict).get(PDFName.of("T"))?.toString() === "(sign)"), "the empty signature field is still there to sign");
});

test("text Helvetica can't encode is written in the bundled Noto Sans", { skip: !noto && "no Noto Sans file here" }, async () => {
  const bytes = await fillableForm(), fields = await fieldsOf(bytes), doc = await PDFDocument.load(bytes), fonts = await EntryFonts.open(doc, new Uint8Array(await readFile(noto!)));
  const values = [{ field_id: "applicant.name", page: 1, value: "Łukasz Żółć" }];
  assert.deepEqual(await checkValues(fields, values, fonts), []);
  await fillFields(doc, fields, values, fonts);
  const filled = await doc.save({ updateFieldAppearances: false });
  assert.ok((await graphics(filled)).words.some((w) => w.text === "Łukasz" && /NotoSans/.test(w.font)));
  assert.ok((await checkValues(fields, [{ field_id: "applicant.name", page: 1, value: "😀" }], fonts))[0]!.includes("no bundled font"));
});

test("entry boxes: coordinate systems, conversion and every error at once", async () => {
  const pages = [{ width: 612, height: 792 }, { width: 792, height: 612 }], fonts = await EntryFonts.open(await PDFDocument.create(), null);
  const layout = (input: unknown) => formLayoutSchema.parse(input);
  // Image pixels (the full page image at 144 DPI) convert to points per page.
  const image = await checkLayout(layout({ pages: [{ page_number: 1, image_width: 1224, image_height: 1584 }], form_fields: [
    { page_number: 1, description: "Name", label_bounding_box: [100, 190, 180, 214], entry_bounding_box: [200, 190, 600, 224], entry_text: { text: "Ada" } },
  ] }), pages, fonts);
  assert.deepEqual([image.errors, image.system, image.entries[0]!.box], [[], "image", [100, 95, 300, 112]]);
  const checked = await checkLayout(layout({
    pages: [{ page_number: 1, pdf_width: 612, pdf_height: 792 }, { page_number: 2, image_width: 1000, image_height: 1000 }, { page_number: 3, pdf_width: 10, pdf_height: 10 }, { page_number: 1, pdf_width: 600, pdf_height: 792 }],
    form_fields: [
      { page_number: 1, description: "Overlaps its label", label_bounding_box: [72, 100, 150, 110], entry_bounding_box: [140, 98, 340, 112], entry_text: { text: "x" } },
      { page_number: 1, description: "Too short", entry_bounding_box: [72, 200, 300, 208], entry_text: { text: "x", font_size: 10 } },
      { page_number: 1, description: "Too much text", entry_bounding_box: [72, 300, 120, 320], entry_text: { text: "a long answer that wraps onto several lines" } },
      { page_number: 1, description: "Reversed", entry_bounding_box: [300, 420, 200, 400] },
      { page_number: 1, description: "Off the page", entry_bounding_box: [500, 700, 700, 720] },
      { page_number: 1, description: "Emoji", entry_bounding_box: [72, 500, 300, 520], entry_text: { text: "😀" } },
      { page_number: 4, description: "Unlisted", entry_bounding_box: [1, 1, 2, 2] },
      { page_number: 1, description: "Hits another entry", entry_bounding_box: [300, 98, 400, 112] },
    ],
  }), pages, fonts);
  for (const pattern of [/lists page 1 twice/, /Page 1 is 612 x 792 points as displayed, not 600 x 792/, /Page 2: an image of 1000 x 1000 pixels does not have the page's proportions/, /Page 3 does not exist: the file has 2/,
    /Use one coordinate system for the whole file: convert every image coordinate to PDF points \(pdf_x = image_x \* pdf_width \/ image_width/, /"Overlaps its label"\): its label and entry boxes overlap/,
    /"Too short"\): the entry box is 8 points tall, too short for 10-point text/, /"Too much text"\): the text needs \d lines/, /"Reversed"\): the entry box \[300, 420, 200, 400\] must be \[x0, top, x1, bottom\]/,
    /"Off the page"\): the entry box .* reaches outside the page/, /"Emoji"\): no bundled font can draw "😀" \(U\+1F600\)/, /"Unlisted"\) is on page 4, which pages doesn't list/,
    /The entry box of form_fields\[0\] .* overlaps the entry box of form_fields\[7\]/]) assert.ok(checked.errors.some((e) => pattern.test(e)), `${pattern}\n${checked.errors.join("\n")}`);
  assert.equal(checked.system, "mixed");
  assert.throws(() => layout({ pages: [{ page_number: 1, pdf_width: 612, pdf_height: 792, extra: 1 }], form_fields: [{ page_number: 1, description: "x", entry_bounding_box: [0, 0, 1, 1] }] }));
  const neither = await checkLayout(layout({ pages: [{ page_number: 1 }, { page_number: 2, pdf_width: 792 }], form_fields: [{ page_number: 1, description: "x", entry_bounding_box: [1, 1, 20, 20] }] }), pages, fonts);
  assert.ok(neither.errors.some((e) => /Page 1: give either pdf_width and pdf_height .* not neither/.test(e)) && neither.errors.some((e) => /Page 2: give both pdf_width and pdf_height/.test(e)), neither.errors.join("\n"));
});

test("entries are drawn upright where the displayed page has their boxes, rotated pages included", async () => {
  for (const rotation of [0, 90, 180, 270]) {
    const doc = await PDFDocument.create(), page = doc.addPage([612, 792]);
    page.setRotation(degrees(rotation));
    const shownSize = rotation % 180 ? { width: 792, height: 612 } : { width: 612, height: 792 }, fonts = await EntryFonts.open(doc, null);
    const { errors, entries } = await checkLayout(formLayoutSchema.parse({ pages: [{ page_number: 1, pdf_width: shownSize.width, pdf_height: shownSize.height }], form_fields: [
      { page_number: 1, description: "Name", entry_bounding_box: [100, 100, 400, 120], entry_text: { text: "Simpson" } },
      { page_number: 1, description: "Yes box", entry_bounding_box: [100, 200, 109, 209], entry_text: { text: "X", font_size: 8 } },
      { page_number: 1, description: "Address", entry_bounding_box: [100, 300, 160, 360], entry_text: { text: "12 Evergreen Terrace" } },
    ] }), [shownSize], fonts);
    assert.deepEqual(errors, []);
    await drawEntries(doc, entries, fonts);
    const read = await graphics(await doc.save()), word = (t: string) => read.words.find((w) => w.text === t)!;
    assert.ok(read.words.every((w) => w.angle === undefined), `rotation ${rotation}: words are upright`);
    assert.ok(inside(word("Simpson"), { x: 100, y: 100, width: 300, height: 20 }) && word("Simpson").x < 101, `rotation ${rotation}: ${JSON.stringify(word("Simpson"))}`);
    const x = word("X");
    assert.ok(Math.abs(x.x + x.width / 2 - 104.5) < 0.6 && inside(x, { x: 100, y: 200, width: 9, height: 9 }), `rotation ${rotation}: a checkbox mark is centered: ${JSON.stringify(x)}`);
    assert.deepEqual(read.words.filter((w) => w.y > 290).map((w) => w.text), ["12", "Evergreen", "Terrace"]);
    assert.ok(word("Terrace").y > word("12").y + 10, "wrapped onto lines inside the box");
  }
});

test("page frames map points both ways for every rotation; form structure finds labels, rules, checkboxes and rows", () => {
  for (const rotation of [0, 90, 180, 270] as const) {
    const frame: Frame = { width: rotation % 180 ? 800 : 600, height: rotation % 180 ? 600 : 800, rotation, view: [0, 0, 600, 800] };
    for (const [x, y] of [[10, 20], [599, 1], [300, 790]] as [number, number][]) assert.deepEqual(unshown(frame, ...shown(frame, x, y)), [x, y]);
    const [dx, dy] = shown(frame, 0, 0);
    assert.ok(dx >= 0 && dy >= 0 && dx <= frame.width && dy <= frame.height);
  }
  const w = (text: string, x: number, y: number): Word => ({ text, x, y, width: 30, height: 10, baseline: y + 8, size: 10, font: "Helvetica", color: "#000000" });
  const s = formStructure({ words: [w("Last", 72, 100), w("name", 105, 100), w(" ", 140, 100)], fonts: {}, images: [],
    segments: [[140, 112, 340, 112], [140, 113, 340, 113], [345, 112, 360, 112], [50, 130, 562, 130], [50, 160, 300, 160], [300, 160, 562, 160], [50, 300, 100, 300]],
    shapes: [{ kind: "rect", x: 160, y: 140, width: 9, height: 9, stroke: "#000000", fill: null }, { kind: "rect", x: 160, y: 140, width: 9, height: 9, stroke: null, fill: "#ffffff" }, { kind: "rect", x: 10, y: 10, width: 30, height: 9, stroke: "#000000", fill: null }] }, 612);
  assert.deepEqual(s.labels.map((l) => l.text), ["Last", "name"]);
  assert.deepEqual(s.lines, [{ y: 112.5, x0: 140, x1: 340 }, { y: 130, x0: 50, x1: 562 }, { y: 160, x0: 50, x1: 562 }, { y: 300, x0: 50, x1: 100 }]);
  assert.deepEqual(s.checkboxes, [{ x0: 160, top: 140, x1: 169, bottom: 149, center_x: 164.5, center_y: 144.5 }]);
  assert.deepEqual(s.row_boundaries, [{ row_top: 130, row_bottom: 160, row_height: 30 }]);
});

test("a delivered form's edits: field values changed in a viewer, and printed text that isn't the user's to revise", async () => {
  const bytes = await fillableForm(), doc = await PDFDocument.load(bytes), fonts = await EntryFonts.open(doc, null), fields = await fieldsOf(bytes);
  await fillFields(doc, fields, [{ field_id: "applicant.name", page: 1, value: "Ada" }, { field_id: "agree", page: 1, value: "Yes" }], fonts);
  const delivered = await doc.save({ updateFieldAppearances: false });
  // The user changes a value and ticks nothing off in their viewer, and adds a word to the page.
  const edited = await PDFDocument.load(delivered);
  edited.getForm().getTextField("applicant.name").setText("Ada King");
  edited.getForm().getCheckBox("agree").uncheck();
  edited.getPage(0).drawText("Extra", { x: 50, y: 400, size: 12, font: await edited.embedFont(StandardFonts.Helvetica) });
  const after = await edited.save();
  const design = { kind: "form" as const, pages: await readPdfPages(delivered.slice(), pdfjsData, 10), fields: await fieldsOf(delivered), entries: [] };
  const diff = formChanges(design, await readPdfPages(after.slice(), pdfjsData, 10), await fieldsOf(after));
  const fieldChanges = diff.changes.filter((c) => c.what === "field").map((c) => [c.where.field, c.before, c.after, c.representable]);
  assert.deepEqual(fieldChanges, [["applicant.name", "Ada", "Ada King", true], ["agree", "Yes", "Off", true]]);
  const text = diff.changes.filter((c) => c.what === "text");
  assert.deepEqual(text.map((c) => [c.after, c.representable]), [["Extra", false]], "a field's value is not reported again as page text");
  assert.match(text[0]!.reason!, /form's own printed text/);
});
