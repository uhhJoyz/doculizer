// End-to-end check of a built plugin folder: launch both of its servers exactly
// as its .mcp.json tells ChatGPT Desktop to, draw artwork with VectorCraft, then design, export,
// preview (and zoom into) and save a real document that contains it, once with text wrapped
// around it, then open the saved PDF and Word files as source files and read them back,
// check them for the user's edits (then edit the Word file and find the edit), and
// recreate a Typst-made PDF page for page with design_typst, checked against it, and
// export that recreation as an editable Word copy, checked page by page, then
// recreate a fillable PDF form under the strict form check and fill it (Unicode
// text in the bundled Noto Sans), and recreate a form without fields and write
// entries onto it, checked first, then protect and optimize a
// PDF with the bundled qpdf and open it with its password, repair a truncated
// PDF, recover a broken one from its bytes, OCR a scanned page and check the
// banner's lettering with the bundled tesseract.js.
// Uses temporary data and output folders; the user's own files are untouched.
//
//   <plugin>/runtime/node build/smoke.mjs <plugin>
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import proposal from "../examples/proposal.json" with { type: "json" };
import { PREAMBLE, formTypst, pageCall, pageFunction, rotatedCall, type ReadImage, type ReadPage } from "../test/recreation.js";
import { fillablePagesTypst, fillableForm, flatFormTypst } from "../test/form-fixture.js";

const plugin = resolve(process.argv[2] ?? ".");
const servers = (JSON.parse(await readFile(join(plugin, ".mcp.json"), "utf8")) as { mcpServers: Record<string, { command: string; args: string[]; cwd: string }> }).mcpServers;
const temp = await mkdtemp(join(tmpdir(), "doculizer-smoke-")), output = join(temp, "Saved");
const env = { ...process.env as Record<string, string>, DATA_DIR: join(temp, "data"), DOCULIZER_OUTPUT_DIR: output };
let log = "";
function connect(name: string) {
  const server = servers[name];
  if (!server) throw new Error(`.mcp.json has no ${name} server`);
  const transport = new StdioClientTransport({ command: server.command, args: server.args, cwd: resolve(plugin, server.cwd), env, stderr: "pipe" });
  transport.stderr?.on("data", (chunk: Buffer) => { log += `[${name}] ${chunk}`; });
  const client = new Client({ name: "doculizer-smoke", version: "1.0.0" });
  return { client, ready: client.connect(transport) };
}
const doculizer = connect("doculizer"), vectorcraft = connect("vectorcraft");
const started = Date.now(), step = (name: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s  ${name}`);
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 240000 });
  if (reply.isError) throw new Error(`${name} failed: ${JSON.stringify(reply.content)}`);
  return reply as typeof reply & { structuredContent: Record<string, any>; content: { type: string; text?: string }[] };
}
const text = (reply: { content: { type: string; text?: string }[] }) => reply.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }

try {
  await Promise.all([doculizer.ready, vectorcraft.ready]);
  const docs = doculizer.client, art = vectorcraft.client;
  const tools = (await docs.listTools()).tools.map((t) => t.name).sort(), artTools = (await art.listTools()).tools.map((t) => t.name);
  check(tools.length === 25 && ["save_files", "get_page_preview", "open_source", "read_source", "save_tables", "design_typst", "check_user_edits", "fill_form", "check_form_boxes", "annotate_form", "protect_pdf", "optimize_pdf", "check_pdf", "read_source_bytes", "use_source_pdf", "check_lettering"].every((t) => tools.includes(t)), `unexpected tools: ${tools}`);
  for (const dir of ["standard_fonts", "cmaps", "wasm", "iccs"]) check((await stat(join(plugin, "pdfjs", dir))).isDirectory(), `pdf.js data ${dir} missing`);
  for (const file of ["tessdata/eng.traineddata.gz", "tesseract/tesseract-core-simd-lstm.wasm", "tesseract/tesseract-core-lstm.wasm"]) check((await stat(join(plugin, file))).isFile(), `OCR data ${file} missing`);
  check((await stat(join(plugin, "server", "ocr-worker.mjs"))).isFile(), "OCR worker missing");
  check((await readFile(join(plugin, "LICENSE"), "utf8")).startsWith("MIT License"), "Doculizer's LICENSE missing");
  for (const file of ["images.md", "typography-and-style.md", "color-vocabulary.md", "word-exports.md", "source-documents.md", "recreate-in-typst.md", "user-edits.md", "forms.md", "security-and-repair.md", "troubleshooting.md"]) check((await stat(join(plugin, "skills", "document-design", "reference", file))).isFile(), `skill reference ${file} missing`);
  check(["draw_shape", "export", "render_preview"].every((t) => artTools.includes(t)), `VectorCraft tools missing: ${artTools}`);
  step(`connected; ${tools.length} Doculizer tools, ${artTools.length} VectorCraft tools`);
  check((await call(docs, "get_preferences")).structuredContent.status === "not_configured", "fresh data dir should be unconfigured");
  const options = (await call(docs, "get_design_options")).structuredContent;
  const families = (options.fonts as { family: string }[]).map((f) => f.family);
  check(["Noto Sans", "Montserrat", "DM Serif Display", "Lora"].every((f) => families.includes(f)) && families.length === 20, `bundled fonts missing; fonts: ${families}`);
  const folders = JSON.parse(text(await call(art, "agent_folders"))) as { write_folder: string };
  // The same folder, however spelled: VectorCraft reports it with Windows short (8.3) names expanded.
  check(realpathSync.native(folders.write_folder) === realpathSync.native(options.image_folder), `VectorCraft writes ${folders.write_folder}, Doculizer reads ${options.image_folder}`);
  step(`design options: ${families.length} bundled fonts available; VectorCraft confined to the image folder`);

  await call(art, "command_run", { id: "file.new", params: { width: 400, height: 160 } });
  await call(art, "draw_shape", { shape: "rectangle", x: 0, y: 0, width: 400, height: 160, fill: "#EAF4F5" });
  await call(art, "draw_shape", { shape: "ellipse", x: 40, y: 30, width: 100, height: 100, fill: "#087E8B" });
  await call(art, "add_text", { text: "Library", x: 170, y: 95 });
  const preview = await call(art, "render_preview", { max_side: 400 });
  check(preview.content.some((c) => c.type === "image"), "render_preview returned no image");
  const banner = join(options.image_folder, "smoke-banner.svg");
  await call(art, "export", { path: banner });
  check((await stat(banner)).size > 200, "VectorCraft export is empty");
  const outside = await art.callTool({ name: "export", arguments: { path: join(temp, "outside.svg") } });
  check(outside.isError, "VectorCraft must not write outside the image folder");
  step("VectorCraft drew and exported a banner SVG");

  const formula = { type: "paragraph", text: [{ text: "Air quality target: CO" }, { text: "2", script: "sub" }, { text: " below 800 ppm, 10" }, { text: "3", script: "super" }, { text: " visitors a day." }] };
  // The formula and the proposal's first paragraph wrap beside the second copy (the bundled meander package).
  const wrapped = { type: "image", path: banner, alt: "Library mark beside the summary", width_pct: 30, wrap: "left" };
  // Bundled heading fonts, rounded corners and an inverted callout, embedded in the Word file below.
  const document = { ...proposal, typography: { font: "Noto Sans", heading_fonts: { title: "DM Serif Display", h1: "Montserrat" } }, corners: "rounded",
    blocks: [proposal.blocks[0], { type: "image", path: banner, alt: "Library banner", caption: "Drawn in VectorCraft", width_pct: 50 }, wrapped, formula, { type: "callout", inverted: true, title: "Vote by 1 December", text: "Every household gets one vote." }, ...proposal.blocks.slice(1)] };
  const designed = await call(docs, "design_document", { document });
  const key = designed.structuredContent.document_key as string, pages = designed.structuredContent.page_count as number;
  check(pages >= 2, "proposal should be at least two pages");
  check(designed.content.some((c) => c.type === "image"), "design should return a preview image");
  for (let page = 2; page <= pages; page++) {
    const shownPage = await call(docs, "get_page_preview", { document_key: key, page });
    check(shownPage.structuredContent.page === page && shownPage.content.some((c) => c.type === "image"), `page ${page} preview missing`);
  }
  const zoom = await call(docs, "get_page_preview", { document_key: key, page: 1, region: { x: 0, y: 0, width: 300, height: 200 }, scale: 2 });
  const zoomed = zoom.content.find((c) => c.type === "image") as { data: string } | undefined;
  check(zoomed && Buffer.from(zoomed.data, "base64").readUInt32BE(16) === 600 && zoom.structuredContent.scale === 2, `zoomed preview is wrong: ${JSON.stringify(zoom.structuredContent)}`);
  step(`designed ${pages}-page proposal with the banner and a text-wrapped image, using Typst; previewed every page and zoomed in`);
  const visual = (await call(docs, "export_docx", { document_key: key, mode: "visual" })).structuredContent.export;
  check(new RegExp(`All ${pages} pages checked`).test(visual.verification), visual.verification);
  step(`visual Word export: ${visual.verification}`);
  await call(docs, "export_docx", { document_key: key, mode: "editable" });
  step("editable Word export");
  const saved = (await call(docs, "save_files", { document_key: key, files: ["pdf", "docx_visual", "docx_editable"] })).structuredContent.saved as { file: string; path: string }[];
  for (const { path } of saved) check(path.startsWith(output) && (await stat(path)).size > 1000, `bad saved file ${path}`);
  const editable = unzipSync(await readFile(saved.find((s) => s.file === "docx_editable")!.path));
  check(Object.keys(editable).some((k) => k.startsWith("word/media/")), "editable DOCX should contain the banner");
  const xml = strFromU8(editable["word/document.xml"]!);
  check(xml.includes('<w:vertAlign w:val="subscript"/>') && xml.includes('<w:vertAlign w:val="superscript"/>'), "editable DOCX should keep subscript and superscript");
  check(/<wp:anchor [^>]*>(?:(?!<\/wp:anchor>).)*<wp:wrapSquare wrapText="right"\/>/s.test(xml), "editable DOCX should wrap text around the anchored image");
  const fontTable = strFromU8(editable["word/fontTable.xml"]!), embedded = [...fontTable.matchAll(/<w:font w:name="([^"]+)"><w:embedRegular /g)].map((m) => m[1]);
  check(["DM Serif Display", "Montserrat", "Noto Sans"].every((f) => embedded.includes(f)) && Object.keys(editable).filter((k) => k.endsWith(".odttf")).length >= 6, `editable DOCX should embed its bundled fonts: ${fontTable}`);
  const again = (await call(docs, "save_files", { document_key: key, files: ["pdf"] })).structuredContent.saved[0].path as string;
  check(again !== saved[0]!.path && again.includes("(2)"), `second save should not overwrite: ${again}`);
  step(`saved: ${saved.map((s) => s.path).join(", ")}`);
  // The saved files, opened as sources: the PDF read by the bundled pdf.js, the
  // Word file through WordCraft's reference PDF; previews rendered by Typst.
  const pdfPath = saved.find((s) => s.file === "pdf")!.path, wordPath = saved.find((s) => s.file === "docx_editable")!.path;
  const opened = (await call(docs, "open_source", { files: [{ path: pdfPath }, { path: wordPath }, { path: join(temp, "missing.pdf") }] })).structuredContent;
  check(opened.opened === 2 && opened.failed === 1, `open_source: ${JSON.stringify(opened)}`);
  const [pdfSource, wordSource] = opened.sources as Record<string, any>[];
  check(pdfSource!.kind === "pdf" && pdfSource!.page_count === pages && pdfSource!.metadata.title === proposal.title, `PDF source: ${JSON.stringify(pdfSource)}`);
  check(wordSource!.kind === "docx" && wordSource!.page_count >= 1, `Word source: ${JSON.stringify(wordSource)}`);
  const read = async (source_key: string, mode: string) => (await call(docs, "read_source", { source_key, mode })).structuredContent;
  check((await read(pdfSource!.source_key, "text")).pages[0].text.includes(proposal.title), "read_source text should contain the title");
  const [table] = (await read(pdfSource!.source_key, "tables")).pages[0].tables;
  check(table?.method === "ruled" && table.rows[1][0] === "Furniture & shelving", `read_source tables: ${JSON.stringify(table)}`);
  check((await read(wordSource!.source_key, "text")).pages.some((p: { text: string }) => p.text.includes("Furniture & shelving")), "the Word file's text should read back");
  check((await read(wordSource!.source_key, "structure")).blocks.length > 5, "the Word file's structure should read back");
  const words = (await read(pdfSource!.source_key, "words")).pages[0].words;
  check(words.length > 50 && words.every((w: { x: number; size: number }) => w.x >= 0 && w.size > 0), "read_source words should be placed");
  const sourcePage = await call(docs, "get_page_preview", { source_key: pdfSource!.source_key, page: 1, region: { x: 0, y: 0, width: 400, height: 200 }, scale: 2 });
  check(sourcePage.structuredContent.page_count === pages && sourcePage.content.some((c) => c.type === "image"), "source page preview missing");
  const csv = (await call(docs, "save_tables", { source_key: pdfSource!.source_key })).structuredContent.saved as { path: string }[];
  // The budget table breaks across pages 1 and 2: one CSV per page, each with the repeated header.
  const tables = await Promise.all(csv.map((c) => readFile(c.path, "utf8")));
  check(tables.length === 2 && tables.every((t) => t.startsWith("Workstream,Allocation,Timing\r\n")) && tables.join("").includes("Furniture & shelving") && tables.join("").includes("Access & signage"), `save_tables: ${JSON.stringify(csv)}`);
  step(`opened the saved PDF and Word files as sources; read text, words, tables and structure; previewed a source page; saved a table as CSV`);
  // The user's own edit to the delivered Word file, with the bundled WordCraft: found and mapped to its block.
  const unchanged = (await call(docs, "check_user_edits", { document_key: key })).structuredContent;
  check(unchanged.checked === 4 && unchanged.modified === 0, `check_user_edits before editing: ${JSON.stringify(unchanged)}`);
  const budget = 5 + 4; // the proposal's "Illustrative budget" heading, after the four blocks added above
  execFileSync(join(plugin, "tools", `wordcraft-cli${process.platform === "win32" ? ".exe" : ""}`), ["run", "--file", wordPath, "--cmd", 'select.text={"text":"Illustrative"}', "--cmd", 'text.insert={"text":"Indicative"}', "--save", wordPath], { env: { ...process.env, WORDCRAFT_NO_PREFS: "1" }, stdio: "pipe" });
  const edits = (await call(docs, "check_user_edits", { document_key: key })).structuredContent;
  const change = edits.files.find((f: { file: string }) => f.file === "docx_editable")?.changes?.[0];
  check(edits.modified === 1 && change?.where.block === budget && change.after === "Indicative budget", `check_user_edits after editing: ${JSON.stringify(edits)}`);
  step(`check_user_edits: 4 saved files unchanged, then the user's edit to the Word file found in block ${budget}`);
  // A Typst design (two pages, A4 and landscape), saved, opened as a source and
  // recreated from its words, vectors and images, then turned: each checked.
  const sourceTypst = ['#set document(title: "Smoke source")', '#set page(paper: "a4", margin: 60pt)', '#set text(font: "Noto Sans", size: 11pt)',
    '#text(size: 20pt, weight: "bold", fill: rgb("#163B50"))[Recreation check]', "Every page of a recreation is compared with its source page.",
    '#table(columns: 2, stroke: 0.6pt + rgb("#506975"), [*Kind*], [*Result*], [Text], [Matched], [Shapes], [Matched])', '#circle(radius: 10pt, fill: rgb("#087E8B"))',
    "#page(flipped: true)[Landscape page two.]"].join("\n\n");
  const original = (await call(docs, "design_typst", { title: "Smoke source", typst: sourceTypst })).structuredContent;
  check(original.kind === "typst" && original.page_count === 2 && !original.comparison, `design_typst: ${JSON.stringify(original)}`);
  const [originalPdf, originalTyp] = (await call(docs, "save_files", { document_key: original.document_key, files: ["pdf", "typst"] })).structuredContent.saved as { path: string }[];
  check((await readFile(originalTyp!.path, "utf8")) === sourceTypst, "saved Typst source should be the design's");
  const opened2 = (await call(docs, "open_source", { files: [{ path: originalPdf!.path }] })).structuredContent.sources[0];
  const pagesRead = [await read(opened2.source_key, "words"), await read(opened2.source_key, "vectors"), await read(opened2.source_key, "images")];
  const readPages = (pagesRead[0]!.pages as ReadPage[]).map((p, k) => ({ ...p, vectors: pagesRead[1]!.pages[k].vectors, images: pagesRead[2]!.pages[k].images })) as ReadPage[];
  const recreation = PREAMBLE + readPages.map((p) => pageFunction(`p${p.page}`, p, () => "unused.png")).join("");
  const sizes = readPages.map((p) => [p.width_pt, p.height_pt] as const);
  const recreated = await call(docs, "design_typst", { title: "Smoke recreation", typst: recreation + pageCall("p1", ...sizes[0]!) + pageCall("p2", ...sizes[1]!), compare_to: { sources: [{ source_key: opened2.source_key }] } });
  check(recreated.structuredContent.comparison?.pass === true, `recreation comparison: ${JSON.stringify(recreated.structuredContent.comparison)}`);
  const turned = await call(docs, "design_typst", { title: "Smoke turned", typst: recreation + rotatedCall("p1", ...sizes[0]!), compare_to: { sources: [{ source_key: opened2.source_key, pages: [1] }], pages: [{ page: 1, rotate: 90 }] } });
  check(turned.structuredContent.comparison?.pass === true && turned.structuredContent.comparison.pages[0].rotate === 90, `rotated comparison: ${JSON.stringify(turned.structuredContent.comparison)}`);
  const wrong = await docs.callTool({ name: "design_typst", arguments: { title: "Smoke wrong", typst: recreation.replace("Recreation", "Recreating") + pageCall("p1", ...sizes[0]!), compare_to: { sources: [{ source_key: opened2.source_key, pages: [1] }] } } }, undefined, { timeout: 240000 });
  check((wrong.structuredContent as Record<string, any>)?.comparison?.pass === false && (wrong.content as { type: string }[]).filter((c) => c.type === "image").length === 2, "a wrong word should fail with a difference image");
  for (const [typst, message] of [['#read("/etc/passwd")', /file not found/], ['#import ("@prev" + "iew/example:0.1.0"): add', /failed to download package/], ['#import "@preview/example:0.1.0"', /bundled with Doculizer/]] as const) {
    const refused = await docs.callTool({ name: "design_typst", arguments: { title: "Smoke sandbox", typst } }, undefined, { timeout: 240000 });
    check(refused.isError && message.test(JSON.stringify(refused.content)), `sandbox should refuse ${typst}: ${JSON.stringify(refused.content)}`);
  }
  const recreatedVisual = (await call(docs, "export_docx", { document_key: recreated.structuredContent.document_key, mode: "visual" })).structuredContent.export;
  check(/All 2 pages checked/.test(recreatedVisual.verification), recreatedVisual.verification);
  step("design_typst: recreated a Typst PDF page for page and turned a page, both passing the comparison; a wrong word failed; sandbox refused /etc/passwd and package downloads; visual Word export of a portrait and landscape recreation");
  // The recreation's editable Word copy: placed text boxes and a Word table, each
  // page checked. Its Noto Sans is embedded, so WordCraft's check draws it even
  // where it isn't installed.
  const copy = (await call(docs, "export_docx", { document_key: recreated.structuredContent.document_key, mode: "editable" })).structuredContent.export;
  check(copy.pages.length === 2 && copy.pages.every((p: { pass: boolean }) => p.pass), `editable copy: ${JSON.stringify(copy)}`);
  const copyFile = (await call(docs, "save_files", { document_key: recreated.structuredContent.document_key, files: ["docx_editable"] })).structuredContent.saved[0].path as string;
  const copyZip = unzipSync(await readFile(copyFile)), copyXml = strFromU8(copyZip["word/document.xml"]!);
  check(/<wp:positionH relativeFrom="page">/.test(copyXml) && copyXml.includes("<wps:txbx>") && copyXml.includes("<w:tblpPr ") && copyXml.includes("Recreation") && copyXml.includes("Matched"), "the editable copy should place text boxes and a table on the page");
  check(/<w:font w:name="Noto Sans"><w:embedRegular /.test(strFromU8(copyZip["word/fontTable.xml"]!)), "the editable copy should embed Noto Sans");
  step(`editable Word copy of the recreation, Noto Sans embedded: ${copy.verification}`);
  // Forms: each recreated under the strict form check first (what its fields draw
  // left out), then a fillable form filled through its own fields copied into the
  // recreation (pdf-lib and fontkit bundled, Noto Sans from the package), and a
  // form without fields written on.
  const typstTool = join(plugin, "tools", `typst${process.platform === "win32" ? ".exe" : ""}`);
  const recreateForm = async (source_key: string, pages: number) => {
    const read = async (mode: string) => (await call(docs, "read_source", { source_key, mode, pages: { from: 1, to: pages } })).structuredContent.pages as Record<string, any>[];
    const [words, vectors, images] = [await read("words"), await read("vectors"), await read("images")];
    const typst = formTypst(words.map((p, i) => ({ page: i + 1, width_pt: p.width_pt, height_pt: p.height_pt, words: p.words, vectors: vectors[i]!.vectors, images: images[i]!.images })));
    const assets = images.flatMap((p) => p.images as ReadImage[]).map((i) => ({ name: basename(i.path), path: i.path }));
    const made = await call(docs, "design_typst", { title: "form", typst, assets, compare_to: { sources: [{ source_key }], form: true } });
    check(made.structuredContent.comparison.pass === true && made.structuredContent.comparison.form === true, `form recreation: ${JSON.stringify(made.structuredContent.comparison)}`);
    return made.structuredContent.document_key as string;
  };
  await writeFile(join(temp, "pages.typ"), fillablePagesTypst);
  execFileSync(typstTool, ["compile", "--font-path", join(plugin, "fonts"), join(temp, "pages.typ"), join(temp, "pages.pdf")], { stdio: "pipe" });
  const formPath = join(temp, "application.pdf");
  await writeFile(formPath, await fillableForm(new Uint8Array(await readFile(join(temp, "pages.pdf")))));
  const form = (await call(docs, "open_source", { files: [{ path: formPath }] })).structuredContent.sources[0];
  check(form.fillable_fields === 7, `fillable_fields: ${JSON.stringify(form)}`);
  const fields = (await call(docs, "read_source", { source_key: form.source_key, mode: "fields" })).structuredContent;
  check(fields.form.fillable === 7 && fields.pages[0].fields.some((f: { field_id: string; type: string }) => f.field_id === "color" && f.type === "radio_group"), `fields: ${JSON.stringify(fields.form)}`);
  const recreation_key = await recreateForm(form.source_key, 2);
  const badFill = await docs.callTool({ name: "fill_form", arguments: { source_key: form.source_key, recreation_key, values: [{ field_id: "colour", page: 1, value: "Blue" }, { field_id: "agree", page: 1, value: "On" }] } }, undefined, { timeout: 240000 });
  check(badFill.isError && /2 problem\(s\)/.test(JSON.stringify(badFill.content)), `bad values should all be reported: ${JSON.stringify(badFill.content)}`);
  const filledForm = await call(docs, "fill_form", { source_key: form.source_key, recreation_key, values: [{ field_id: "applicant.name", page: 1, value: "Łukasz Żółć" }, { field_id: "agree", page: 1, value: "Yes" }, { field_id: "color", page: 1, value: "Blue" }, { field_id: "country", page: 1, value: "CA" }] });
  check(filledForm.structuredContent.kind === "pdf" && filledForm.structuredContent.page_count === 2 && filledForm.content.some((c) => c.type === "image"), `fill_form: ${JSON.stringify(filledForm.structuredContent)}`);
  check((filledForm.structuredContent.read_back as { field_id: string; value: unknown }[]).some((f) => f.field_id === "applicant.name" && f.value === "Łukasz Żółć"), `fill_form read_back: ${JSON.stringify(filledForm.structuredContent.read_back)}`);
  const formPage2 = await call(docs, "get_page_preview", { document_key: filledForm.structuredContent.document_key, page: 2 });
  check(formPage2.content.some((c) => c.type === "image"), "filled form page 2 preview");
  const formFile = (await call(docs, "save_files", { document_key: filledForm.structuredContent.document_key, files: ["pdf"] })).structuredContent.saved[0].path as string;
  const reread = (await call(docs, "open_source", { files: [{ path: formFile }] })).structuredContent.sources[0];
  const refilled = (await call(docs, "read_source", { source_key: reread.source_key, mode: "fields" })).structuredContent.pages[0].fields as { field_id: string; value: unknown }[];
  check(refilled.find((f) => f.field_id === "applicant.name")?.value === "Łukasz Żółć" && refilled.find((f) => f.field_id === "color")?.value === "Blue", `saved form values: ${JSON.stringify(refilled)}`);
  const nameWords = (await call(docs, "read_source", { source_key: reread.source_key, mode: "words", pages: { from: 1, to: 1 } })).structuredContent.pages[0].words as { text: string; font: string }[];
  check(nameWords.some((w) => w.text === "Łukasz" && /NotoSans/.test(w.font)), `the name should be drawn in Noto Sans: ${JSON.stringify(nameWords.map((w) => [w.text, w.font]))}`);
  const flatSource = join(temp, "flat.typ");
  await writeFile(flatSource, flatFormTypst);
  execFileSync(typstTool, ["compile", "--font-path", join(plugin, "fonts"), flatSource, join(temp, "flat.pdf")], { stdio: "pipe" });
  const flat = (await call(docs, "open_source", { files: [{ path: join(temp, "flat.pdf") }] })).structuredContent.sources[0];
  const structure = (await call(docs, "read_source", { source_key: flat.source_key, mode: "form_structure" })).structuredContent.pages[0];
  check(structure.checkboxes.length === 2 && structure.row_boundaries.length === 1 && structure.labels.some((l: { text: string }) => l.text === "Last"), `form_structure: ${JSON.stringify(structure).slice(0, 500)}`);
  const entries = { pages: [{ page_number: 1, pdf_width: 612, pdf_height: 792 }], form_fields: [
    { page_number: 1, description: "Last name", label_bounding_box: [72, 98, 119, 109.5], entry_bounding_box: [142, 96, 340, 112], entry_text: { text: "Simpson" } },
    { page_number: 1, description: "Member before: Yes", label_bounding_box: [172, 138, 189, 149], entry_bounding_box: [160, 140, 169, 149], entry_text: { text: "X", font_size: 8 } },
  ] };
  const boxes = await call(docs, "check_form_boxes", { source_key: flat.source_key, fields: entries, preview_page: 1 });
  check(boxes.structuredContent.valid === true && boxes.content.some((c) => c.type === "image"), `check_form_boxes: ${JSON.stringify(boxes.structuredContent)}`);
  const annotated = await call(docs, "annotate_form", { source_key: flat.source_key, recreation_key: await recreateForm(flat.source_key, 1), fields: entries });
  check(annotated.structuredContent.written.map((w: { read_back: string }) => w.read_back).join(" ") === "Simpson X" && annotated.content.some((c) => c.type === "image"), `annotate_form: ${JSON.stringify(annotated.structuredContent)}`);
  step("forms: recreated under the strict form check, then filled a fillable form through its copied fields (Noto Sans for Polish letters, values read back from the saved PDF), and checked and wrote entries on a form without fields");
  // Protected, damaged and scanned files: the bundled qpdf and tesseract.js.
  const password = "smoke Pass 9";
  const optimized = (await call(docs, "optimize_pdf", { document_key: key })).structuredContent.optimized;
  check(optimized.linearized === true && optimized.bytes_after > 0, `optimize_pdf: ${JSON.stringify(optimized)}`);
  const shielded = (await call(docs, "protect_pdf", { document_key: key, user_password: password, permissions: { print: "low", modify: false } })).structuredContent;
  check(shielded.protected.from === "optimized" && !JSON.stringify(shielded).includes(password), `protect_pdf: ${JSON.stringify(shielded)}`);
  const lockedPath = (await call(docs, "save_files", { document_key: key, files: ["pdf_protected"] })).structuredContent.saved[0].path as string;
  const reopened = (await call(docs, "open_source", { files: [{ path: lockedPath }, { path: lockedPath, password }] })).structuredContent.sources as Record<string, any>[];
  check(reopened[0]!.status === "error" && reopened[0]!.encrypted === true && reopened[1]!.status === "ok" && reopened[1]!.protection.permissions.print === "low" && !JSON.stringify(reopened).includes(password), `protected copy reopened: ${JSON.stringify(reopened)}`);
  const memo = (await readFile(pdfPath)).toString("latin1");
  await writeFile(join(temp, "truncated.pdf"), Buffer.from(memo.slice(0, memo.lastIndexOf("startxref")), "latin1"));
  const catalog = memo.lastIndexOf(" obj", memo.indexOf("/Type/Catalog"));
  await writeFile(join(temp, "garbage.pdf"), Buffer.from(memo.slice(0, memo.lastIndexOf("\n", catalog)) + "\n" + "\u0000\u00ffgarbage".repeat(80), "latin1"));
  const [cut, garbage] = (await call(docs, "open_source", { files: [{ path: join(temp, "truncated.pdf") }, { path: join(temp, "garbage.pdf") }] })).structuredContent.sources as Record<string, any>[];
  const repaired = (await call(docs, "check_pdf", { source_key: cut!.source_key, repair: true })).structuredContent;
  check(repaired.status === "warnings" && repaired.repaired.status === "ok" && (await read(repaired.repaired.source_key, "text")).pages[0].text.includes(proposal.title), `check_pdf repair: ${JSON.stringify(repaired).slice(0, 600)}`);
  check(garbage!.status === "damaged", `garbage PDF: ${JSON.stringify(garbage)}`);
  const pageObjects = (await call(docs, "read_source_bytes", { source_key: garbage!.source_key, mode: "objects", type: "Page" })).structuredContent.objects as { n: number }[];
  const rawPage = (await call(docs, "read_source_bytes", { source_key: garbage!.source_key, mode: "object", object: pageObjects[0]!.n })).structuredContent;
  check(rawPage.text_runs.map((r: { text: string }) => r.text).join(" ").includes(proposal.title), `read_source_bytes: ${JSON.stringify(rawPage).slice(0, 600)}`);
  step(`qpdf: optimized (${optimized.bytes_before} -> ${optimized.bytes_after} bytes) and protected a PDF, reopened it with its password; repaired a truncated PDF; recovered a broken one's text from its bytes`);
  const scanSource = join(temp, "scan.typ");
  await writeFile(scanSource, '#set page(width: 420pt, height: 200pt, margin: 30pt)\n#set text(font: "Noto Sans", size: 16pt)\nScanned invoice 48213\n\nPayable within thirty days.\n');
  const typstBin = join(plugin, "tools", `typst${process.platform === "win32" ? ".exe" : ""}`);
  execFileSync(typstBin, ["compile", "--font-path", join(plugin, "fonts"), "--format", "png", "--ppi", "200", scanSource, join(temp, "scan.png")], { stdio: "pipe" });
  await writeFile(join(temp, "scanned.typ"), '#set page(width: 420pt, height: 200pt, margin: 0pt)\n#image("scan.png", width: 100%)\n');
  execFileSync(typstBin, ["compile", join(temp, "scanned.typ"), join(temp, "scanned.pdf")], { stdio: "pipe" });
  const scanned = (await call(docs, "open_source", { files: [{ path: join(temp, "scanned.pdf") }] })).structuredContent.sources[0];
  const ocr = (await call(docs, "read_source", { source_key: scanned.source_key, mode: "ocr" })).structuredContent.pages[0];
  check(scanned.pages[0].has_text_layer === false && /Scanned invoice 48213/.test(ocr.text) && /Payable within thirty days/.test(ocr.text) && ocr.words.every((w: { confidence: number }) => w.confidence >= 0), `OCR: ${JSON.stringify(ocr).slice(0, 600)}`);
  const lettering = (await call(docs, "check_lettering", { document_key: key, page: 1 })).structuredContent;
  check(lettering.text.includes("library"), `check_lettering: ${lettering.text.slice(0, 300)}`);
  step(`OCR (bundled tesseract.js, mean confidence ${ocr.ocr.mean_confidence}): read a scanned page; check_lettering read page 1 of the proposal`);
  const shown = await call(docs, "show_document", { document_key: key });
  const previews = (shown._meta as Record<string, string[]>)["doculizer/previews"]!;
  check(previews.length === pages && previews.every((p) => p.startsWith("data:image/png;base64,")), "preview card needs every page inline");
  step(`preview card: ${previews.length} pages, ${Math.round(previews.join("").length / 1024)} KiB`);
  await call(docs, "record_color_term", { term: "bright", meaning: "pastel" });
  const preferences = { version: 1, image_source: "generated", brightness: "soft", background: { kind: "white" }, output: "both" };
  await call(docs, "save_preferences", { preferences });
  check((await call(docs, "get_preferences")).structuredContent.status === "configured", "preferences should persist");
  step("preferences and color vocabulary saved");
  console.log("SMOKE TEST PASSED");
} catch (error) {
  console.error(`SMOKE TEST FAILED: ${error instanceof Error ? error.message : error}\n--- server logs ---\n${log}`);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([doculizer.client.close(), vectorcraft.client.close()]);
  await rm(temp, { recursive: true, force: true });
}
