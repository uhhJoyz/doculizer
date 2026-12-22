// Form fixtures made at test time: a fillable PDF form written with pdf-lib, and
// the Typst for a form without fields; a small JPEG for its logo.
import { PDFDocument, PDFHexString, StandardFonts, type PDFPage } from "pdf-lib";

// A fillable form made with pdf-lib: a required text field, a checkbox, a radio
// group, a dropdown whose options have their own export values, a multi-select
// list, a read-only field, and a one-line text field with a length limit on page
// 2. Its two Letter pages are printed by pdf-lib in Helvetica, or are given
// (fillablePagesTypst, in Noto Sans, for recreations that must match exactly).
export async function fillableForm(pages?: Uint8Array): Promise<Uint8Array> {
  const doc = pages ? await PDFDocument.load(pages) : await PDFDocument.create(), form = doc.getForm();
  const [one, two] = pages ? doc.getPages() as [PDFPage, PDFPage] : [doc.addPage([612, 792]), doc.addPage([612, 792])];
  if (!pages) one.drawText("Name", { x: 50, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  const name = form.createTextField("applicant.name"); name.addToPage(one, { x: 100, y: 690, width: 200, height: 22 }); name.enableRequired();
  form.createCheckBox("agree").addToPage(one, { x: 100, y: 650, width: 14, height: 14 });
  const color = form.createRadioGroup("color");
  color.addOptionToPage("Red", one, { x: 100, y: 600, width: 14, height: 14 }); color.addOptionToPage("Blue", one, { x: 150, y: 600, width: 14, height: 14 });
  const country = form.createDropdown("country"); country.addToPage(one, { x: 100, y: 550, width: 120, height: 20 });
  country.acroField.setOptions([{ value: PDFHexString.fromText("US"), display: PDFHexString.fromText("United States") }, { value: PDFHexString.fromText("CA"), display: PDFHexString.fromText("Canada") }]);
  const langs = form.createOptionList("langs"); langs.addOptions(["English", "French", "German"]); langs.enableMultiselect(); langs.addToPage(one, { x: 300, y: 520, width: 120, height: 60 });
  const office = form.createTextField("office.use"); office.setText("X12"); office.enableReadOnly(); office.addToPage(one, { x: 400, y: 690, width: 100, height: 22 });
  const code = form.createTextField("code"); code.setMaxLength(5); code.addToPage(two, { x: 100, y: 700, width: 100, height: 22 });
  return doc.save();
}
export const fillablePagesTypst = `#set page(width: 612pt, height: 792pt, margin: 0pt)
#set text(font: "Noto Sans", size: 12pt, top-edge: "baseline", bottom-edge: "baseline")
#page(place(top + left, dx: 50pt, dy: 92pt)[Name])
#page[]
`;
// A form without fields, made with Typst: labels, entry lines,
// row rules and square checkboxes on a Letter page.
export const flatFormTypst = `#set page(width: 612pt, height: 792pt, margin: 0pt)
#set text(font: ("Noto Sans", "Liberation Sans", "DejaVu Sans"), size: 10pt)
#place(top + left, dx: 72pt, dy: 60pt, text(size: 16pt, weight: "bold")[Membership application])
#place(top + left, dx: 72pt, dy: 100pt)[Last name]
#place(top + left, dx: 140pt, dy: 112pt, line(length: 200pt, stroke: 0.6pt))
#place(top + left, dx: 360pt, dy: 100pt)[First name]
#place(top + left, dx: 420pt, dy: 112pt, line(length: 120pt, stroke: 0.6pt))
#place(top + left, dx: 50pt, dy: 130pt, line(length: 512pt, stroke: 0.6pt))
#place(top + left, dx: 72pt, dy: 140pt)[Member before?]
#place(top + left, dx: 160pt, dy: 140pt, rect(width: 9pt, height: 9pt, stroke: 0.6pt))
#place(top + left, dx: 172pt, dy: 140pt)[Yes]
#place(top + left, dx: 200pt, dy: 140pt, rect(width: 9pt, height: 9pt, stroke: 0.6pt))
#place(top + left, dx: 212pt, dy: 140pt)[No]
#place(top + left, dx: 50pt, dy: 160pt, line(length: 512pt, stroke: 0.6pt))
`;
// An 8 x 6 pixel JPEG (a red to blue gradient), for images copied as the file has them.
export const jpegLogo = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAGAAgDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABgQAAIDAAAAAAAAAAAAAAAAAAAEF2KR/8QAFQEBAQAAAAAAAAAAAAAAAAAABwj/xAAaEQAABwAAAAAAAAAAAAAAAAAAAgUXUZHh/9oADAMBAAIRAxEAPwATSI1fSqWFSZLWBdetSg16P//Z", "base64");
