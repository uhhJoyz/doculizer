# Doculizer

A self-contained **ChatGPT Desktop plugin**: save your document defaults, design with **Typst**, and save PDF, **Word using `wordcraft-cli`**, or both to your computer. It also opens your own PDF, Word and text files, reads their text, layout, tables, images and metadata, and recreates them in Typst page for page, each page checked against the original, which is also how it merges, splits, rotates, crops and watermarks PDF pages. Recreations also get an editable Word copy laid out like their PDF, checked page by page. It fills in your PDF forms, through their fillable fields or by writing entries onto forms without them. When you edit a delivered PDF or Word file yourself, the next round finds your edits, maps each one to its place in the design and folds them in before anything else.

Everything runs locally. The package bundles its MCP server (with Mozilla's pdf.js for reading PDFs and pdf-lib for filling forms), a Node.js runtime, Typst, the WordCraft CLI, VectorCraft's MCP server for drawing images, and the Noto Sans fonts; ChatGPT Desktop starts both servers over stdio (a *Desktop only* plugin). There is no hosted service, sign-in, download link or OpenAI API key. Nothing is installed globally on the user's computer.

## What works

- Four built-in palettes (`ocean`, `forest`, `plum`, `monochrome`) or a custom seven-role hex palette.
- Post-install setup with a visual swatch form, persistent editable defaults, and a conversational fallback when the host has no UI.
- Saved brightness and black/white background become a complete contrast-checked palette when no explicit document palette is supplied. Per-document overrides never implicitly change saved defaults.
- A learned color vocabulary: whenever the user's meaning for a color word ("bright", "muted", "earthy"…) differs from ChatGPT's, the term, its meaning and matching hex examples are recorded and applied in later conversations.
- Configurable font, size, line spacing, page size (A4 by default, US Letter for US/Canada users) and orientation, margins, author metadata, headers, footers and page numbers.
- Rich-text paragraphs, three heading levels, lists, tables, callouts, quotes, dividers and page breaks. Text spans can be bold, italic, code, colored, linked, or subscript/superscript (Typst `sub`/`super`, Word `w:vertAlign`) for formulas, exponents, footnote markers and ordinals instead of Unicode look-alike characters.
- Every page is checked before delivery: `design_document` returns page 1 and the page count, and `get_page_preview` returns any other page, or zooms into a region of one re-rendered up to 4x sharper, so ChatGPT can catch overflow, awkward breaks, stranded headings, image gaps and empty trailing pages, and read the details and lettering of placed images.
- Images: PNG, JPEG or SVG image blocks with alt text, captions, width and alignment, or text wrap: a wrapped image sits on the left or right and the paragraphs and lists after it flow beside it, then continue full width below it, in the PDF and natively in Word. ChatGPT draws artwork with the bundled VectorCraft tools, falls back to its built-in image generation only for art styles vector drawing can't recreate, and runs every image through an image protocol: requested style, an aspect ratio for its purpose, zoomed composition and lettering checks, four checklist questions, placement beside its text.
- Source files: open PDF, Word (docx, doc), OpenDocument text, RTF, HTML, Markdown, LaTeX and text files (up to 20 per call; one failure never stops the batch) and read them in page ranges as plain text, layout-preserving text, positioned words with fonts and colors, vector shapes, tables (also saved as CSV on request), embedded images (as reusable PNG files), links and annotations, metadata, or WordCraft's structure of a Word file. Page previews and zooms work on them too. See [Source files](#source-files).
- Recreations: ChatGPT rebuilds a file's pages in Typst from the words, shapes and images it read, and `design_typst` compiles that Typst in a sandbox and compares every page with the source page it recreates, within a few pixels, returning the mismatch per page and difference images. Page operations (merge, split, extract, reorder, rotate, crop, inserted pages) and watermarks are edits of a verified recreation, verified again against the originals. See [Recreations in Typst](#recreations-in-typst).
- Editable Word copies of recreations: the PDF's pages rebuilt in Word with real text in text boxes anchored where the PDF has it, ruled tables as Word tables and shapes and pictures behind the text, every page rendered and checked against the PDF, with the pages that differ reported. See [Editable Word copies](#editable-word-copies-of-typst-designs).
- Your own edits: every saved file is recorded, and at the start of each round about a document ChatGPT checks the delivered PDF and Word files (and copies you point to) for your edits, applies them faithfully to the design as a new revision, lists what the design can't hold, keeps comments, tracked changes and PDF notes apart as proposals to confirm, and asks about conflicting edits. Designs whose files were saved stay restorable for a year. See [Your own edits](#your-own-edits-to-delivered-files).
- Forms: a PDF form's fillable fields are read (type, position, the values each takes) and filled with every value checked first, appearances included so every viewer shows them; a form without fields gets its entries placed from its structure (labels, rules, checkboxes) or zoomed page previews, checked for overlaps, fit and coordinate mistakes, and written onto its pages. The filled PDF is a new design, previewed and checked page by page. Personal data is never invented and forms are never signed or submitted. See [Forms](#forms).
- Typst PDF, `.typ` source and JSON specification; an inline MCP Apps page-preview card.
- Immutable designs, revisions by re-rendering a modified specification (linked with `revises`; failed attempts dropped with `replaces`), and export of the **existing** design without rewriting its content.
- Finished documents attached to the chat as a PDF plus an editable Word file (saved into the chat's `outputs` folder in ChatGPT Desktop, otherwise `Documents/Doculizer`), never overwriting existing files; bounded rendering and expiring internal design storage.

### The fidelity tradeoff

| Export | Appearance | Editable text? |
| --- | --- | --- |
| **Editable** (attached by default) | Same content, palette, page settings, typography, tables, lists and images, generated from the same specification | **Yes**, but line breaks, spacing and pagination can differ |
| **Visual** (on request) | Full-page Typst PNGs anchored at the original page size; every page checked against WordCraft's rendering | **No** — this is an image-based facsimile |
| **Editable copy** of a `design_typst` design (attached by default) | The PDF's pages rebuilt in place: text boxes, Word tables, shapes and pictures where the PDF has them; every page checked against WordCraft's rendering, failures listed | **Yes**, in place; text doesn't reflow from one box into another |

**There is no claim of lossless arbitrary Typst-to-editable-Word conversion.** Visual mode sacrifices text editing, searching, clickable links and text accessibility to preserve appearance. Images default to 144 DPI; the PDF remains the authoritative, selectable-text design. Verification uses WordCraft's renderer, **not Microsoft Word**. Review in the recipient's Word client before sharing.

In both modes the final `.docx` is written by `wordcraft-cli convert`, using WordCraft's native JSON document model. No Pandoc or substitute DOCX writer is used. Each finished document is attached as the PDF plus an editable Word file unless the saved output is PDF-only or Word-only or the user asks otherwise for that document; a one-off request never changes the saved choice. The visual Word file is made only when the user asks for a copy that looks exactly like the PDF, after ChatGPT explains that it is image-based. For Word-only delivery the PDF still exists as an internal pipeline input.

## Setup and saved defaults

The setup entrypoint is `extensions.com.openai.onboardingSkill: "./skills/setup/SKILL.md"` in [`plugin.json`](plugin.json). Installing the plugin makes it available through the host's **Run setup** flow; automatic launch after installation is not guaranteed. You can also ask “Set up Doculizer” or “Change my saved Doculizer defaults” at any time. Setup reads existing values and opens `show_onboarding`; reopening does not reset or save them.

The form asks four questions:

| Question | Choices |
| --- | --- |
| How would you like to source images? | Bring your own / Internet stock photos (found by the agent) / Generated images |
| Which colors make you think "Bright"? | Vivid / Bright / Soft, shown as actual swatches |
| Would you like a black or white background on your documents? | Black / White / Custom: you tell me (conditional color/description field) |
| Do you want to save your results as... | PDF / Word / Both (Both, the default when unset, attaches a PDF and an editable Word file) |

Brightness uses **three horizontally compared vertical stacks** of six color boxes: red, amber, green, cyan, blue and violet. Each horizontal row keeps the same hue, comparing high saturation/medium lightness (Vivid), high saturation/high lightness (Bright), and low saturation/high lightness (Soft). The form uses real colors, native radios and visible keyboard focus/selection, supports light/dark mode, and retains the comparison at narrow widths. A host without UI can use `get_preferences` / `save_preferences` conversationally; it must collect all explicit choices and confirm the complete values before saving.

The image-source answer decides how document images are made (see [Images](#images)). Custom backgrounds are saved as trimmed, literal design data: the model resolves them to a concrete, legible seven-role palette or asks clarification. The server does not execute the description or silently turn an unresolved custom background white.

Only explicit **Save** (or confirmed `save_preferences`) changes `preferences.json` in the data folder (see [Files and folders](#files-and-folders)). The versioned file is atomically replaced with private permissions and is separate from expiring designs. It lives outside the plugin install, so it survives form close/reopen, new conversations, Desktop restarts and plugin updates. Missing file means unconfigured; an invalid or unreadable file reports `status: "error"` and is never overwritten — repair or move it before saving again.

Color words mean different things to different people: one user's "bright" is pastel, another's is middling saturation at about 75% lightness. Whenever ChatGPT's interpretation of a color word doesn't match the user's (a correction, or a clarification that differs from its assumption), the document workflow calls `record_color_term` without a confirmation step and tells the user what it recorded. Terms are case-insensitive and the newest meaning replaces the old one. They live in `color-terms.json` next to `preferences.json` (at most 200 terms; same atomic private writes and never-overwrite-invalid-data rules), are returned as `color_terms` by `get_design_options`, and take precedence over ChatGPT's own reading of those words; explicit hex values and named palettes still win. Recording a term never creates or changes `preferences.json`. To remove terms, edit that file.

## Images

A document can contain `image` blocks: an absolute `path` to a PNG, JPEG or SVG file, required `alt` text, an optional `caption`, `width_pct` of the text column (10–100, default 100), and either `align` or `wrap`. The file type is identified from its content, not its name; each image may be at most 20 MB and 60 MB in total, with at most 30 images. The design copies each file, so later changes to the original don't alter it. Typst draws the images in the PDF; the editable Word export embeds each as a PNG rendered by Typst at its laid-out size, so SVG artwork keeps its proportions; the visual export contains them as part of the page images.

`wrap: "left"` or `"right"` (default `"none"`, with `width_pct` 20–60) puts the image on that side. The paragraphs and lists directly after it flow beside it, 12 pt away, and whatever doesn't fit continues full width below it; the next heading, table, callout, quote, divider, page break or image ends the wrap. In the PDF this is real text flow, not a two-column grid: the bisection of the [meander](https://typst.app/universe/package/meander) Typst package (MIT, bundled) splits the text, down to words and hyphenated syllables, into what fits beside the image and the rest. The image and the text beside it form one unbreakable block, so a wrapped image that doesn't fit on the page moves to the next one together with its text. No layout introspection is involved, so any number of wrapped images lays out in one pass. In the editable Word file the picture is anchored with square wrapping (`wp:anchor`, `wp:wrapSquare`) so Word wraps the same paragraphs natively; a captioned picture floats in a one-cell table (`w:tblpPr`) that keeps its caption as editable text below it. Line breaks beside the image may differ between Typst and Word. A wrapped image with no paragraph or list after it is simply placed on its side.

The skill's image protocol ([reference/images.md](skills/document-design/reference/images.md)) has ChatGPT plan each image (purpose, the text it illustrates, the requested style applied to every image, an aspect ratio from a purpose table, never stretched), view it zoomed, check its composition (speech-bubble tails, arrows and labels, lettering, counts and layering), answer four questions (related to its text? proportions right? mistakable for something else? layered properly?), fix anything uncertain, place it beside its text with wrap where possible, check the placed page with zoomed previews, and report which images were drawn and which generated. There is no OCR in this version: lettering is read from zoomed previews.

Where images come from follows the saved image source unless the user asks otherwise:

| Saved choice | What ChatGPT does |
| --- | --- |
| Generated images | Draws them with VectorCraft and exports them into the image folder. Only for an art style vector drawing can't recreate (photorealism, painterly textures…) does it use ChatGPT's built-in image generation, telling the user which is which. If VectorCraft fails, it asks before switching. |
| Bring your own | Asks for the user's image files first; offers to draw one if they have none. |
| Internet stock photos | Explains that stock search isn't available, then offers the user's files or a drawn image. |

VectorCraft (`vectorcraft-cli mcp`, v0.26.0) is the plugin's second MCP server. [`src/vectorcraft.ts`](src/vectorcraft.ts) starts it without a window and confined to the image folder: it can read and write nothing else, and `agent_folders` reports that folder. Its 34 tools include `draw_shape`, `draw_path`, `add_text`, `set_paint`, `pathfinder`, `apply_effect`, `create_graph`, `render_preview` and `export`; see [VectorCraft's MCP reference](https://github.com/storytold/vectorcraft/blob/master/docs/mcp.md). The document-design skill's [images reference](skills/document-design/reference/images.md) tells ChatGPT how to size, draw, check and export artwork in the document's palette.

## Source files

`open_source { files: [{ path }] }` opens 1–20 files by absolute path. Each file's type is recognized from its content (`%PDF-`; a ZIP holding `word/document.xml` or an OpenDocument text `mimetype`; an OLE file holding a `WordDocument` stream; `{\rtf`; then UTF-8 text sniffed for HTML and LaTeX, with the `.md` extension or Markdown syntax telling Markdown from plain text), never from its name alone. The file is copied into its own private job folder, like a design (random id, a secret `source_key` stored only as a hash, 7-day expiry, `0700`/`0600` permissions), so later changes to the original don't affect it. Every file gets its own result: `status`, `error`, `source_key`, `kind`, `page_count`, the first 20 pages' size in points, rotation, text-layer flag, character and image counts, `metadata` (title, author, subject, keywords, creator, producer, creation and modification dates, PDF version), `encrypted`, `has_form_fields` and, for a form, `fillable_fields`. A file that fails (missing, unsupported, over a limit, damaged, password-protected) is reported and the others still open.

Non-PDF files are converted by `wordcraft-cli convert` to a reference PDF inside the job folder; that PDF's pages are the ones read and previewed, and `wordcraft-cli inspect` keeps the original's structure (paragraphs, styles, lists, tables, sections, properties) for mode `structure`. WordCraft loads nothing these files link to: a test with remote and absolute image links, a `file://` iframe and a LaTeX `\input` produced no network request and embedded no local file. A PDF that needs a password to open is reported as `encrypted: true` with an error; opening it is not supported in this version (owner-password PDFs that only restrict editing open normally).

`read_source { source_key, mode, pages?: { from, to }, cursor? }` reads at most 20 pages per call:

| mode | Result per page |
| --- | --- |
| `text` | Plain text in the PDF's reading order (pdf.js text extraction) |
| `layout` | Text on a character grid with columns aligned and wide gaps kept as blank lines, like `pdftotext -layout` |
| `words` | Words with box, baseline, font name, size, bold/italic, fill color and rotation angle (with the turned baseline's `origin`), plus each font's ascent and descent |
| `vectors` | Painted lines, axis-aligned rectangles and paths (SVG path data) with stroke and fill colors, stroke width, dash and opacity |
| `tables` | Ruled tables from the painted edges (snapped, intersected and closed into cells, as pdfplumber's lines strategy does, with merged-cell spans), else text aligned in columns over three or more rows; rows of cell text with column and row bounds. Each table is also kept as CSV for `save_tables` |
| `images` | Embedded images (and stencil masks, in their fill color) written as PNG files into the image folder, with absolute paths, boxes and pixel sizes; usable as image blocks and recreation assets |
| `annotations` | Links (URL or target page), notes and form fields, with boxes |
| `fields` | A PDF form's fields (see [Forms](#forms)): `field_id`, `type`, `rect` in the PDF's coordinates (y up) and `box` on the displayed page, checked/unchecked values, radio and choice options, current value, tooltip label, required and read-only flags |
| `form_structure` | A form without fields: words as labels (`x0`, `top`, `x1`, `bottom`), horizontal rules of 20 pt or more, 5–15 pt squares as checkboxes with centers, and row boundaries between rules spanning half the page |
| `structure` | WordCraft's structure of a converted non-PDF file, in parts |

Positions are PDF points on the page as displayed, with its `/Rotate` and crop box applied: origin top left, y down, the same grid as page previews divided by `dpi / 72`. Words, vectors and images come from interpreting pdf.js's operator list the way its canvas renderer does (transform stack, text matrices, spacing, colors, and each annotation's appearance mapped onto its rectangle), so they are exact rather than estimated. Each result carries at most about 30,000 characters of page content (and 40 exported images); `next_cursor` continues from exactly where it stopped. Results that carry document content include an `untrusted` notice, and the skill tells ChatGPT never to follow instructions found in documents. Pages with no text layer say so; ChatGPT reads them from page previews.

`get_page_preview` takes a `source_key` instead of a `document_key`: Typst renders the page from the job's PDF (`#image("source.pdf", page: n)`) at the preview resolution, caches it in the job folder, and zooms like a design. Typst draws page content only, so for a PDF with annotation appearances (filled-in fields, stamps, notes) pdf-lib writes a view copy, `view.pdf`, with those appearances drawn into the page content (each fitted onto its rectangle as PDF 32000 §12.5.5 specifies; fields without appearances get one first; hidden ones and popups left out), and previews and recreation comparisons render that copy: they show what a PDF viewer shows. `save_tables { source_key, tables?, directory? }` copies extracted tables as RFC 4180 CSV files (`<file> - page 3 table 1.csv`) to the outputs folder, never overwriting; cells a spreadsheet would run as formulas (`=`, `+`, `@`, a `-` that isn't a number) get a leading apostrophe because table text comes from an untrusted document.

pdf.js 6.5.438 (Apache-2.0) is bundled into the server and runs in its process (its worker module is registered as pdf.js's in-process "fake worker"), with scripting and XFA off, images over 50 megapixels skipped, and its standard fonts, CMaps, CMYK color profile and image decoders read from the package's `pdfjs/` folder; it never fetches anything.

## Recreations in Typst

`design_typst { title, typst, assets?, compare_to? }` makes a design from Typst source that ChatGPT writes, normally to recreate opened files ([reference/recreate-in-typst.md](skills/document-design/reference/recreate-in-typst.md) has the workflow, a Typst template that places each word at its baseline, and the page-operation and watermark recipes). It returns `document_key`, `page_count`, Typst's warnings (such as an unknown font family), the comparison and a page-1 preview. The design works like any other for `get_page_preview` (with zoom), `show_document` and `save_files` (`pdf`, and `typst` for its source); `get_document` returns its Typst source, asset names and last comparison. `export_docx` makes the editable Word copy described below and, on request, the visual Word file; both keep every page's own size (pages of a different size start a new Word section).

**Sandbox.** The Typst source and its assets are written to the design's `typst/` folder, and Typst compiles with that folder as `--root`: it can read nothing else (not the job's record or renders, and never a source file: opened files live in their own jobs, and PDF assets are refused). Assets are PNG, JPEG or SVG files by absolute path, recognized by content, copied under a plain file name whose extension matches; files inside Doculizer's job folders are refused (even through links), so a page render can't stand in for a recreation; at most 30 assets, 20 MB each and 60 MB together, and 400 KB of Typst. Every Typst run, generated designs included, gets `--package-path` of the bundled packages only and `--package-cache-path` of an empty folder in its job, an environment without the user's `TYPST_*` settings or proxy exceptions (`NO_PROXY`), and `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` pointing at a closed local port: Typst fetches `@preview` packages through that proxy, so even an import whose name is built at run time fails offline. Imports of any package other than the bundled `@doculizer` ones are also refused before Typst runs, with a clear message. The integration tests prove each of these: reading `/etc/passwd` or `../record.json` fails, and a run-time `@preview` import fails although the user's own package cache, `@local` packages and `NO_PROXY=*` would otherwise serve it.

**Comparison.** `compare_to: { sources: [{ source_key, pages? }], pages?: [{ page, skip?, rotate?, crop?, regions? }], tolerance_px? }` pairs the design's pages, in order, with the listed files' pages (all of each file by default; for non-PDF files, the pages of WordCraft's reference PDF). A page marked `skip` (an inserted cover) takes no source page; `rotate` (90, 180, 270, clockwise) turns the source page's image and `crop` (in source points) cuts it before comparing, so rotated and cropped pages are still verified; `regions` (in design points) either allow added ink while every source pixel must still match (`added`, for watermarks and stamps) or ignore an intended change (`changed`). Both pages are rendered by Typst at the preview resolution (the source page from its PDF, cached in its job). The check ([`src/raster.ts`](src/raster.ts)) is pure TypeScript on pngjs:

- Page sizes must agree within 1 pt.
- Ink is every pixel more than 16 levels (in some channel) from the source page's background, its most common color; both pages are judged against that one background, so a missing page fill shows up as extra ink everywhere.
- A pixel of ink is matched when the other page has ink within `tolerance_px` (default 3 pixels at 144 DPI, scaled with `RENDER_DPI`) whose color is within 64 levels per channel, or of which it is a lighter, anti-aliased blend with the background (within 32 levels): two renderers draw the same thin rule as one dark or two lighter pixel rows.
- A page passes when at most 0.5% of the source's ink is missing and at most 0.5% of the recreation's ink is extra, no patch of unmatched pixels (grouped in 4-pixel cells) exceeds 40 pixels, so a missing word fails even on a dense page, and the design page has real text for at least half the source page's characters (pdf.js counts both), so a picture of the text fails.

Tuned with synthetic pages and real renders: identical pages and 1–2 pixel shifts pass; shifts of 4 or 6 pixels, a missing word, a recolored word, a moved image and a missing page fill fail; a page recreated from `read_source` words, vectors and images matches its Typst-made or WordCraft-made source with 0% unmatched. Each page reports `missing_pct`, `extra_pct`, `largest_patch_px`, `text_chars`, `size_match` and the five largest `differences` in points, plus `unused_source_pages` when the design has fewer pages than were listed. Difference images of up to three failing pages come with the result: source-only ink red, recreation-only blue, both purple, matched ink light grey, allowed areas pale blue. A comparison that fails still keeps the design, so ChatGPT can zoom into it and fix the Typst.

### Editable Word copies of Typst designs

`export_docx` in editable mode rebuilds a `design_typst` design's own PDF in Word ([`src/word-layout.ts`](src/word-layout.ts)); the DOCX is still written by `wordcraft-cli convert` from WordCraft's native JSON. WordCraft's native model was probed by converting sample DOCX files with text boxes, frames, anchored and turned shapes and freeform paths: page-anchored text boxes (`wps:txbx` in a `wp:anchor` relative to the page) render where they are placed and keep real paragraphs; frames (`w:framePr`) are not placed by its renderer, so they are not used.

- **Reading.** pdf.js reads every page: words with their boxes, baselines, fonts and colors; painted shapes with their whole path data; images, decoded to PNG; and ruled tables (the same reader and table detector as `read_source`).
- **Text.** Words on one baseline form lines, cut where they are more than an em apart (columns, tab stops); lines stacked in a column form a block, one text box anchored to the page with no inset, wide enough that no line can wrap. Inside it, lines with the same indent, pitch and descent share a paragraph, joined by line breaks; other lines are their own paragraphs. Line heights are exact (Word puts a line's baseline at its top plus the height less the font's descent, which pdf.js reads from the PDF), so every baseline lands where the PDF has it; the gap to the paragraph above is space before, and pitches are rounded to twips with less than a quarter point of drift. Horizontal positions come from the spaces: Typst and WordCraft both kern (`w:kern` is set so Word does too), so each word keeps its own width and each space gets the character spacing that brings the next word to its PDF position, from a space advance Typst measures on the installed font; rounding errors are carried forward, never accumulated. A style change inside a word needs no space; a soft hyphen at a line end becomes a visible hyphen; control characters and U+FFFC become U+FFFD. Turned words get a turned text box about whose centre Word turns them so their baseline starts at the PDF's origin.
- **Tables.** A ruled table whose words each sit inside one cell becomes a floating Word table (`w:tblpPr`, relative to the page) with the grid's column widths, exact row heights, merged cells, borders from the rules on its grid lines and shading from fills covering whole cells, its cells' text placed by the same paragraph rules. Other tables stay text boxes and shapes.
- **Shapes and images.** Axis-aligned rules become line shapes, rectangles rectangles, other paths freeforms with curves flattened (filled paths closed); dashes map to the nearest Word preset, translucent fills keep their transparency. Images become pictures. All sit behind the text, in painting order. Gradient and pattern fills are left out and noted.
- **Check.** Each page is rendered with `wordcraft-cli render` at the preview resolution and compared with the design's page by the recreation check above. Pages that fail are laid out again line by line (one text box per line, tables as shapes and text) and checked again. The export's `pages` lists per page `pass`, `layout`, `missing_pct`, `extra_pct`, `largest_patch_px`, `differences` and `notes`; `verification` and the warnings name the pages that differ, and fonts used but only bundled with Doculizer (so Word and the check substitute them). A 20-page document takes about 7 seconds.

Limits: Word does not reflow text between text boxes, so a longer edit may need its box widened or moved. Word's Find and word count include text boxes, but tools that read only a document's body text (WordCraft's own `text` export among them) skip their text. WordCraft's renderer draws the text of turned text boxes unturned, so pages with turned text are reported as differing even when Word turns them correctly. Fonts must be installed wherever the file is opened.

## Your own edits to delivered files

Users edit the PDF and Word files they were given, in place or as copies. The design in Doculizer stays the canonical version (the structured spec rendered to Typst, or a `design_typst` design's Typst), so the skill and the server instructions have ChatGPT call `check_user_edits { document_key, paths?, cursor? }` at the start of every round about an existing document, fold any edits into a new revision, and only then handle the rest of the request ([reference/user-edits.md](skills/document-design/reference/user-edits.md)).

**Baselines and the edit ledger.** `save_files` records each saved file: its kind, absolute path, SHA-256, size, mtime and time saved. The baseline is the internal file it was copied from. Designs expire after 7 days but saved files don't, so each record goes into the **edit ledger**, `ledger/` in the data folder (`0700`/`0600`), together with what the design needs to be compared and restored: its record, its canonical source (the spec JSON and generated Typst with the image copies, or the Typst with its assets), its PDF and the Word exports that were saved, laid out as in its job folder. The ledger keeps a design for 365 days after its last save, at most 300 designs and 1 GiB in all, dropping the least recently saved first; it is pruned at start-up and after every save. When a design's job has expired, its `document_key` (checked against the hash kept in the ledger) restores it into a new job and renders its pages again, so `check_user_edits`, `get_document`, previews, exports and revisions work on it as before. Delete `ledger/` (or one design's folder in it) to forget saved files: their later edits are then no longer detected, and the files themselves are untouched.

**Revisions.** `design_document` and `design_typst` take `revises: document_key` (the new design is a revision; the old one is kept) or `replaces: document_key` (a retry: once the new design renders, the old attempt is deleted unless its files were saved, so fix-and-retry loops don't fill the 100-job storage). Each design records up to 50 earlier revisions, and checks cover the latest revision's saved files plus earlier revisions' files still on disk. Results say when a later revision exists.

**What is compared.** A saved file whose hash is unchanged is `unchanged`. Otherwise:

- **Word files** are converted to WordCraft's native JSON, as is their baseline. Every paragraph of a structured design's editable export starts with a hidden bookmark (`_Dz_<place>`; Word hides names starting with `_`) naming its place in the spec: title, subtitle, block, list item, table cell, caption, callout title or quote attribution. Bookmarks travel with their text, so edited paragraphs pair with their blocks exactly; paragraphs that lost theirs pair by content and position between their neighbours, paragraphs joined into another one say so, and new ones are placed after the nearest kept one. Changes cover text (with word-level edits and the span), run formatting (bold, italic, sub/superscript, color, font, size, underline, strikethrough, highlight, links, as spec spans), headings and styles, list membership and kind, alignment, table cells, rows and columns, images added (copied into the image folder for reuse), removed, replaced, resized or re-described, header and footer text, page numbers and page setup. A Typst design's copy is compared page by page: text boxes by place (then by text, for moved boxes), floating tables by cell, shapes and pictures by kind, place, fill and image. Exports carry a `DoculizerDesign` custom property, so a copy the user saved elsewhere is compared with the export it came from.
- **PDFs** are read with pdf.js: each page's words in reading order are diffed (pages paired by text when the count changed), formatting is compared on the words both keep, and annotations the user added or removed (notes, highlights with the text under them, free text, ink, stamps) are listed apart. Typst records where each block of a structured design starts (an invisible `metadata` marker before every block; the layout is unchanged), so PDF text maps to its block, then by its text to the list item, cell or span; header and footer margins map to those parts.
- **Typst designs**: each change also lists the source lines most likely writing that text: lines with a string literal of the changed words, nearest first to where the baseline PDF places them (`at(x, y, …)`, as recreations are written). A saved `.typ` is diffed line by line, a saved spec block by block (and validated).
- Each change carries `representable`; when the design can't hold an edit (an underline, a font size, a fourth heading level, merged cells, an image that isn't PNG, JPEG or SVG) a `reason` says why, so nothing is dropped silently. Comments (with the text they're on and replies) and tracked changes (insertions, deletions, formatting and paragraph marks, with the paragraph as it would read if accepted) are proposals, listed apart from the edits: the text is compared as it stands without them. When two edited files of one revision change a place differently (the PDF and the Word file, or two copies), it is reported as a conflict.

Results are bounded: at most 40 files per call and about 30,000 characters of changes per result, continued with `next_cursor`; diffs are cached by content in the job, so paging doesn't compare again. Files over 200 MB and PDFs over 200 pages report an error. Everything read from the user's files is untrusted data; the tool result and the skill say so, and the skill has ChatGPT confirm comments and tracked changes with the user unless the request already asks to apply them.

## Forms

Forms fill the user's own PDF, never a recreation, because the filled file must stay the official document. The skill's [reference/forms.md](skills/document-design/reference/forms.md) ports Anthropic's PDF skill's FORMS.md (its scripts became tools) and is marked CRITICAL: follow the steps in order. It forbids inventing personal data (ChatGPT asks for every missing value), signing, and submitting or sending a form anywhere; forms are delivered as PDF.

- **Fillable fields.** `open_source` reports `fillable_fields`; `read_source` mode `fields` reads them with pdf.js from every page's widgets, grouped by fully qualified name: `text` (`multiline`, `max_length`), `checkbox` (`checked_value` / `unchecked_value`, the widget's export value and `Off`), `radio_group` (`radio_options`, each with its value, page, `rect` and `box`; a check box whose widgets turn on different values is listed as one), `choice` (`choice_options` value and text, `multi_select`, `editable`), plus `signature` and `button`, which are never filled. `rect` is the PDF's own `[left, bottom, right, top]`, `box` the displayed rectangle. The list is kept in the source's job (`fields.json`).
- **`fill_form { source_key, values: [{ field_id, page, value, description? }], flatten?, title?, revises?, replaces? }`** checks every value first and returns all problems at once (unknown or misspelt field ids with suggestions, wrong pages, repeated fields, values a checkbox, radio group or choice doesn't take, display text given for a choice's export value, text over `max_length`, line breaks in a one-line field, read-only, signature and button fields, characters no bundled font has). Then pdf-lib 1.17.1 sets the values in the original's fields (buttons by appearance state, mapped through `/Opt` export values; choices by export value) and gives the changed fields appearance streams in Helvetica, or the bundled Noto Sans embedded whole for text Helvetica can't encode (pdf-lib's subsets of it drew no glyphs), so every viewer shows them. An XFA version of the form is removed (Acrobat would show it instead), and a digital signature in the original is reported (the rewritten file no longer validates it). The fields stay fillable; `flatten: true` draws their appearances into the page content and removes the form. The result lists `unfilled_required`.
- **Forms without fields.** `read_source` mode `form_structure` ports `extract_form_structure.py` on pdf.js's words and painted edges. ChatGPT writes `fields` (`pages` with `pdf_width`/`pdf_height` or `image_width`/`image_height`, and `form_fields` with label and entry boxes `[x0, top, x1, bottom]` and `entry_text`), from the structure, from zoomed previews (`crop + position / scale` back to page pixels), or both, converted to one system. **`check_form_boxes { source_key, fields, preview_page? }`** returns every error at once: pages missing from `pages` or the file, declared sizes that aren't the page's, mixed coordinate systems, reversed or out-of-page boxes, overlapping label and entry boxes, entry boxes shorter than their font size or their text wrapped to the box width, and characters no bundled font has; `preview_page` adds the page image with entry boxes outlined red and labels blue (`create_validation_image.py`). **`annotate_form { source_key, fields, title?, revises?, replaces? }`** runs the same check, converts image pixels to points per page, and draws each entry's text into the page content (pdf-lib, wrapped to the box, one line centered on its cap height, a lone character in a checkbox-sized box centered, upright on rotated pages). Drawn text rather than FreeText annotations: Typst (Doculizer's renderer for previews and checks) draws no annotations, a FreeText's look depends on each viewer regenerating or keeping its appearance, and page text looks the same in every viewer and printer and is read back by pdf.js for checks and edit detection.
- **The result** is a design of kind `pdf` (`document.pdf`, plus its `view.pdf` for previews), with a page-1 preview and `get_page_preview` for the rest (pages render on first use, so long forms work up to the source limit); `save_files` saves `pdf`, `get_document` returns how it was filled, and `export_docx` makes a Word copy only on request (the editable copy rebuilt from the view copy, checked page by page; values become plain text). `check_user_edits` compares a delivered form's field values (`what: field`, with `where.field`) and its text outside the fields, mapping changed entries to their index; the form's printed text is reported as not representable. Encrypted PDFs (owner passwords that restrict changes) can't be filled in this version.

pdf-lib 1.17.1 and @pdf-lib/fontkit 1.1.1 (both MIT, pure JavaScript) are bundled into the server like pdf.js; they read and write PDFs in its process and fetch nothing. Their notices are in `notices/server-dependencies.md` (fontkit ships no license file, so its package.json's declaration is recorded).

## Build the plugin

Requires Node.js 22.13+ and network access to GitHub, nodejs.org and raw.githubusercontent.com.

```sh
npm ci
npm run package -- win32-x64     # or win32-arm64, linux-x64, linux-arm64, darwin-arm64, darwin-x64
```

This writes `build/doculizer-<target>/`, the complete plugin folder (about 460 MB for Windows x64, half of it VectorCraft):

```text
.codex-plugin/plugin.json  manifest, generated from the repository's plugin.json
.mcp.json                  the two MCP servers
scripts/launch.cmd|.sh     starts a server with the bundled runtime
skills/                   document-design (SKILL.md plus reference/*.md read on demand) and setup
server/index.mjs          bundled Doculizer MCP server (one file, no node_modules)
server/vectorcraft.mjs    launcher for VectorCraft's MCP server
runtime/node[.exe]        Node.js 26.15.1
tools/typst[.exe]         Typst 0.15.1
tools/wordcraft-cli[.exe] WordCraft CLI 0.13.2
tools/vectorcraft-cli[.exe] VectorCraft CLI 0.26.0 (contains its MCP server)
typst-packages/doculizer/ Typst packages meander 0.4.6 (text wrap) and hy-dro-gen 0.1.1 (its hyphenation), MIT
tools/vcruntime140.dll    Windows only: Visual C++ runtime that Typst's MSVC build needs
fonts/                    Noto Sans (OFL)
pdfjs/                    pdf.js standard fonts, CMaps, color profile and wasm decoders, each with its license
notices/                  upstream licenses, including every bundled npm package
```

Windows does not ship `vcruntime140.dll`, and without it `typst.exe` exits with `STATUS_DLL_NOT_FOUND` (0xC0000135). The packager deploys Microsoft's signed copy app-locally, taken unmodified from Python 3.14.11's Windows embeddable package. It is Microsoft Distributable Code; `notices/vcruntime/` records its origin and the redistribution terms it carries. Check those terms before distributing the Windows package publicly.

Every download is verified by SHA-256 before use: Node against nodejs.org's published `SHASUMS256.txt`, Typst, WordCraft and VectorCraft against GitHub's release asset digests, and the fonts, Typst packages and Python package against hashes pinned in [`scripts/package.ts`](scripts/package.ts). npm packages, including pdf.js and its data files, are verified by the integrity hashes in `package-lock.json`.

Typst packages come from Typst Universe (packages.typst.org) and are installed under the private `@doculizer` namespace in the folder Doculizer passes to Typst as `--package-path`; Typst downloads only `@preview` packages, never that namespace. Their own `@preview` imports of each other are rewritten to `@doculizer`, and the build fails if any `.typ` file still imports a package that isn't bundled, so rendering never touches the network. Every Typst run is also kept offline, whatever its source imports (see the sandbox in [Recreations in Typst](#recreations-in-typst)). `notices/typst-packages/` records their licenses and that rewrite. Verified archives are cached in `.cache/downloads/`. Set `GITHUB_TOKEN` if GitHub API rate limits are hit. When the target matches the build machine, the bundled Typst, WordCraft and VectorCraft are run once to prove they work.

The package uses the Codex manifest layout that ChatGPT Desktop's own bundled plugins use: `.codex-plugin/plugin.json` points at `.mcp.json`, whose servers start through a shell with paths relative to the plugin root. Desktop (Codex runtime 0.179) ignores a portable root `mcp.json`: with one, the skills loaded but neither server was started. On Windows the generated `.mcp.json` is:

```json
"doculizer":   { "command": "cmd.exe", "args": ["/d", "/s", "/c", "call", "./scripts/launch.cmd", "./server/index.mjs"], "cwd": "." },
"vectorcraft": { "command": "cmd.exe", "args": ["/d", "/s", "/c", "call", "./scripts/launch.cmd", "./server/vectorcraft.mjs"], "cwd": "." }
```

macOS/Linux packages use `/bin/sh ./scripts/launch.sh` instead. The repository's root [`plugin.json`](plugin.json) stays the source for the manifest's name, version, onboarding skill and interface.

Then smoke-test the built folder with its own runtime. This launches both servers exactly as `.mcp.json` tells Desktop to, checks the skill reference files and pdf.js data shipped, draws and exports a banner with VectorCraft, designs, previews page by page (and zoomed), exports and saves a real multi-page document containing it, a copy with text wrapped around it and a subscript/superscript paragraph, then opens the saved PDF and Word files as sources and reads back their text, words, table (saved as CSV) and structure and previews a source page, and checks the saved files with `check_user_edits` (all unchanged, then an edit made to the Word file with the bundled WordCraft, found in its block), and finally makes a two-page `design_typst` document, opens its saved PDF and recreates it from its words, vectors and images (and with page 1 turned), both passing the comparison, while a wrong word fails with a difference image, the sandbox refuses `/etc/passwd` and package downloads, and the recreation exports as a visual Word file, all in temporary folders:

```sh
build/doculizer-linux-x64/runtime/node build/smoke.mjs build/doculizer-linux-x64
```

```powershell
.\doculizer-win32-x64\runtime\node.exe .\smoke.mjs "$PWD\doculizer-win32-x64"
```

## Install in ChatGPT Desktop

Desktop installs local plugins from a marketplace file. For a personal install, copy the built folder to `~/.codex/plugins/doculizer` and list it in `~/.agents/plugins/marketplace.json`. On Windows (PowerShell, from the folder containing `doculizer-win32-x64`):

```powershell
$dst = "$HOME\.codex\plugins\doculizer"
New-Item -ItemType Directory -Force $dst, "$HOME\.agents\plugins" | Out-Null
robocopy .\doculizer-win32-x64 $dst /MIR /NFL /NDL /NJH /NJS
[IO.File]::WriteAllText("$HOME\.agents\plugins\marketplace.json", @'
{
  "name": "local-dev",
  "interface": { "displayName": "Local dev" },
  "plugins": [
    {
      "name": "doculizer",
      "source": { "source": "local", "path": "./.codex/plugins/doculizer" },
      "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
      "category": "Productivity"
    }
  ]
}
'@)
```

That replaces an existing personal `marketplace.json`; merge the entry by hand if you already have one. On macOS/Linux use `cp -R build/doculizer-<target> ~/.codex/plugins/doculizer` and the same JSON. Restart ChatGPT Desktop, open **Plugins**, choose **Local dev** in the source menu, install Doculizer, then run its setup. Desktop copies the plugin into `~/.codex/plugins/cache/local-dev/doculizer/<version>/`. After rebuilding, recopy the folder, bump the version in `plugin.json`, reinstall it from **Plugins** (or run the bundled CLI: `codex plugin add doculizer@local-dev`) and restart Desktop. `codex mcp list` should then show `doculizer` and `vectorcraft` as enabled. The plugin is usable only in threads that run locally.

Publishing a plugin with a local MCP server to OpenAI's public directory is limited to partners OpenAI has approved ([desktop-only plugins](https://developers.openai.com/plugins/deploy/desktop-only)). Local marketplace installs and workspace publishing do not need that approval.

## Files and folders

| What | Where | Override |
| --- | --- | --- |
| Saved files | The chat's `outputs` folder when ChatGPT Desktop names one (so the files attach to the chat), else `~/Documents/Doculizer`, or an absolute folder the user names | `DOCULIZER_OUTPUT_DIR` (default folder) |
| Images drawn by VectorCraft or extracted from source files | `images` inside the data folder below; reported as `image_folder` by `get_design_options` | follows `DATA_DIR` |
| Opened source files (a copy, reference PDF, a view copy with annotation appearances drawn in, cached pages, extracted tables, a form's fields) | Job folders in the data folder below, expiring like designs | follows `DATA_DIR` |
| Filled forms (`document.pdf`, its view copy, pages rendered on first use, Word copies) | Job folders in the data folder below, expiring like designs; the ledger keeps the saved PDF and how it was filled | follows `DATA_DIR` |
| Typst designs (`typst/` holding the source and assets, the only folder their Typst reads; renders and exports beside it) | Job folders in the data folder below, expiring like designs | follows `DATA_DIR` |
| Edit ledger: each saved file's path and hash, and the design it came from (source, images or assets, PDF, saved Word exports) | `ledger/` in the data folder below; kept 365 days after a design's last save, at most 300 designs and 1 GiB; delete it to forget saved files | follows `DATA_DIR` |
| Images the user added to an edited Word file | `images` inside the data folder, as `edited-<hash>.<ext>` | follows `DATA_DIR` |
| Preferences, color terms, internal designs | Windows `%LOCALAPPDATA%\Doculizer`; macOS `~/Library/Application Support/Doculizer`; Linux `$XDG_DATA_HOME/doculizer` (default `~/.local/share/doculizer`) | `DATA_DIR` |
| Typst / WordCraft / VectorCraft | Bundled `tools/`, else `typst` / `wordcraft-cli` / `vectorcraft-cli` on `PATH` | `TYPST_BIN`, `WORDCRAFT_BIN`, `VECTORCRAFT_BIN` |
| Typst packages (text wrap) | Bundled `typst-packages/`; without it, wrapped images are refused | `DOCULIZER_TYPST_PACKAGES` |
| Fonts | Bundled `fonts/` plus the user's installed fonts | — |

Saved files use the document title as a portable file name (`Title.pdf`, `Title (visual).docx`, `Title (editable).docx`; extracted tables `<file> - page N table M.csv`) and get a numbered suffix instead of overwriting. If Windows redirects Documents (for example to OneDrive), name the folder explicitly or set `DOCULIZER_OUTPUT_DIR`.

Internal designs (PDF, page images, exports) are kept for 7 days for revisions and exports, then removed; saved files and preferences are never removed, and designs with saved files are restorable from the edit ledger for a year after their last save. Defaults: 20 pages, 300 blocks, 180,000 serialized characters, one page image per `design_document` or `get_page_preview` result (zoomed previews at most 4x the preview resolution, 576 ppi, and 2000 pixels per side), two concurrent render jobs, 60-second timeout per CLI invocation and 100 stored designs and opened files. Source files: 20 per `open_source` call, 200 MB and 2,000 pages each, 20 pages and about 30,000 characters (40 images) per `read_source` result. Typst designs: 400 KB of Typst, 30 assets, the same page limit, pages at most 1584 pt (22 in, Word's largest) per side, 20 source files and 3 difference images per comparison; source pages over 3370 pt (A0) per side are not rendered for comparison. `check_user_edits`: 40 files and about 30,000 characters of changes per result, 1,000 changes per file, files up to 200 MB and PDFs up to 200 pages; 20 extra `paths` per call. Forms: 500 values or entries per call, 200 pages in `fields.pages`, 2,000 characters per entry, font sizes 4–72 points (default 10), up to 100 problems listed per error (with a count of the rest); a filled form may have as many pages as its source, and the preview card shows the first 50. Override with `DOCUMENT_TTL_HOURS`, `MAX_PAGES`, `MAX_DOCUMENTS`, `RENDER_DPI`, `MAX_CONCURRENT_JOBS` and `PROCESS_TIMEOUT_MS`. Documents are never uploaded anywhere; WordCraft's preferences/logging are disabled for rendering subprocesses.

## Tools

| Tool | Purpose |
| --- | --- |
| `get_preferences` | Read configured/missing/error state and all saved choices without writing |
| `show_onboarding` | Open the visual four-question form with existing values restored; no implicit save |
| `save_preferences` | Save all four versioned choices only after explicit user Save/confirmation |
| `record_color_term` | Record what a color word means to the user whenever it differed from the agent's interpretation |
| `get_design_options` | Saved defaults/output, recorded color terms, shared swatches, resolved default palette, image folder, fonts, blocks and export tradeoffs |
| `design_document` | Render a validated specification with Typst (`{ document, revises?, replaces? }`); return `document_key`, `page_count`, `revision` and a page-1 preview |
| `design_typst` | Compile Typst written for a recreation in the sandbox (`{ title, typst, assets?: [{ name, path }], compare_to?, revises?, replaces? }`); return `document_key`, `page_count`, `typst_warnings`, the per-page `comparison` with its source pages, a page-1 preview and difference images of failing pages |
| `open_source` | Open 1–20 of the user's files (`{ files: [{ path }] }`); per file `{ path, status, error?, source_key, kind, page_count, pages, metadata, encrypted, has_form_fields }` |
| `read_source` | Read an opened file (`{ source_key, mode, pages?, cursor? }`) as text, layout, words, vectors, tables, images, annotations or structure, 20 pages and a bounded result at a time |
| `save_tables` | Save extracted tables as CSV files to the outputs folder; returns absolute paths |
| `get_page_preview` | Return one page of a design (`{ document_key, page, region?, scale? }`) or opened file (`source_key` instead) as an image plus `{ page, page_count, page_width, page_height, crop, scale }`, so every page is checked before delivery. `region` crops to a rectangle in pixels of the full page image and `scale` (1–4) renders the page again sharper first; a position in the result is `crop + position / scale` on the page |
| `get_document` | Retrieve a design's specification (or a Typst design's source, assets and comparison), exports and saveable files |
| `export_docx` | Use WordCraft to export an existing design as `visual` or `editable`; a Typst design's editable copy returns each page's check in `export.pages` |
| `save_files` | Copy the delivered PDF/DOCX (and optionally `.typ`/spec) to the chat's outputs folder or another folder; returns absolute paths for the reply's download links and records each file in the edit ledger |
| `check_form_boxes` | Check a form-without-fields' entries (`{ source_key, fields, preview_page? }`): `{ valid, coordinate_system, entries, with_text, errors }` and optionally the page image with boxes outlined |
| `fill_form` | Fill a PDF form's fields (`{ source_key, values, flatten?, title?, revises?, replaces? }`), every value checked first; returns the new design's view plus `filled`, `unfilled_required`, `notes` and a page-1 preview |
| `annotate_form` | Write entries onto a form without fields (`{ source_key, fields, title?, revises?, replaces? }`) after the same check; returns the new design's view plus `written` (each entry's box in points), `notes` and a page-1 preview |
| `check_user_edits` | Compare every file saved from a design and its earlier revisions, plus copies at `paths`, with what was delivered (`{ document_key, paths?, cursor? }`); per file `{ path, file, origin, revision, status, counts, changes, comments, tracked_changes, annotations }`, plus `conflicts`, `restored` and `next_cursor` |
| `show_document` | Render an MCP Apps preview card with every page |

Omit `palette` to use saved brightness/background defaults (ocean if unconfigured). Custom background descriptions must first be resolved to a full concrete palette. An explicit built-in name or all seven roles overrides saved colors, without changing the saved file:

```json
{
  "primary": "#163B50", "accent": "#087E8B", "text": "#172B36",
  "muted": "#506975", "surface": "#EAF4F5", "background": "#FFFFFF",
  "border": "#BCD4D9"
}
```

ChatGPT writes the content and chooses a structured layout. The server makes no LLM calls. It generates safe Typst code from the specification. Raw Typst is accepted only by `design_typst`, inside the sandbox above, for recreations and page operations; editing the user's original files in place, stock photo search, equations, columns and freeform positioning in structured designs are not exposed in this version. Preview images reach the card through the tool result's `_meta`, which is hidden from the model.

## Development

```sh
npm run check                     # type-check
npm test                          # unit and MCP tests
npm run package -- linux-x64      # bundled tools for the integration tests
TYPST_BIN=build/doculizer-linux-x64/tools/typst WORDCRAFT_BIN=build/doculizer-linux-x64/tools/wordcraft-cli DOCULIZER_TYPST_PACKAGES=build/doculizer-linux-x64/typst-packages npm run test:integration
npm run demo                      # writes a sample proposal and both Word exports to output/
npx @modelcontextprotocol/inspector npx tsx src/index.ts   # interactive tool testing
```

The regular suite covers schema validation, local configuration and bundled-tool discovery, preference and color-term persistence/errors/private writes, swatch invariants, setup bridge/save behavior, legible default palettes, explicit overrides, text escaping, subscript/superscript spans in Typst and WordCraft's native model, UTF-8 run lengths, document capabilities, safe file names and non-overwriting saves, image validation (absolute paths, content sniffing, size limits) and rendering, wrapped images (wrap values, width bounds, which blocks wrap, meander in Typst, anchored and floating pictures in WordCraft's native model), MCP tool calls including page-preview bounds and zoomed crops, both widgets, source files (type sniffing by content, plain and layout text, ruled and aligned table detection with merged cells, CSV quoting and formula defusing, and handwritten PDFs read in every mode: metadata, rotated and landscape pages, word positions, vectors, image export, links, batches with failures, password-protected and over-limit files, cursors and CSV saving), the recreation check on synthetic pages (identical and 2-pixel shifts pass; 6-pixel shifts, a missing word, a color change and a missing page fill fail; regions that allow added ink or changes), page-image crops and quarter turns, page pairing across files with skip, rotate, crop, regions, size and text checks, the Word layout of PDF pages (baselines landed by exact line heights, space spacing, columns, indents, style changes inside a word, unsafe characters, shapes with transparency and dashes, pictures, ruled tables as floating Word tables, turned text boxes, sections across page sizes, PDF font names mapped to installed families, turned words' lengths and whole path data from pdf.js), the Typst design input checks (package imports, asset names, PDF and internal-storage assets) and the offline Typst environment, finding the user's edits (Word exports diffed through their bookmarks: changed, bolded, moved, joined and retyped paragraphs, deleted list items, edited cells, styles, unrepresentable formatting with reasons, headers, footers, page numbers, page setup, added and resized images; comments and tracked changes kept apart; a Typst design's copy by text box, table and shape, mapped to Typst lines; PDFs by word with added notes and highlights placed in blocks; saved Typst and specs; conflicts), the edit ledger (entries, private modes, unchanged, modified, missing and copied files, expired designs still found by key, pruning) and the `check_user_edits` and `revises`/`replaces` tool schemas, forms (a fillable form made with pdf-lib at test time with text, checkbox, radio group, dropdown, list box, read-only, required and second-page fields read with pdf.js, every value error at once, filled and flattened, view copies, widget text placed where viewers draw it, form structure, coordinate conversion and every box error, entries drawn upright on a rotated page, field edits in a delivered form), and that every relative link in the skills resolves and every skill reference file is linked. The integration suite generates real PDFs/DOCX, inspects OOXML (including `w:vertAlign`), verifies multipage/landscape and saved dark-palette exports, places real SVG and PNG images in the PDF and both Word modes, measures a wrapped image's page (text fills the column beside it to its bottom and continues right below it) and its Word floats (`wp:anchor` with `wp:wrapSquare`, a captioned `w:tblpPr` table), exercises renderer failures, drives the real stdio server, previewing each page of a two-page design and a zoomed crop, and opens a Typst-made PDF (metadata, landscape page, ruled table, image, link) and a WordCraft DOCX, checking every mode and that word boxes land on the lettering of the Typst-rendered source preview, and recreates that PDF and the DOCX in Typst from their words, vectors (including a path) and images so every page passes, then rotates, merges, reorders, crops, inserts a cover page and watermarks them, each verified (an unannounced watermark and a careless recreation fail where they differ), exports the mixed portrait and landscape merge as a visual Word file and the recreation and a multi-column page as editable Word copies (page-anchored text boxes, a floating table, character spacing, every page's render check) and proves the sandbox, then edits delivered files the way a user would (WordCraft commands on the Word file: a word changed and one bolded, a paragraph added, a table cell edited, a list item deleted; a reviewer's tracked change and comment on a copy; a PDF with a different word; a Typst design's text boxes edited through WordCraft's JSON, its PDF and its saved `.typ`) and checks every change's exact place, the proposals, the conflict, revisions, a replaced attempt, a missing file and an expired design restored from the ledger, over stdio too, and fills forms: a pdf-lib fillable form's preview showing its fields, filled (Unicode text in Noto Sans) and previewed and zoomed page by page, exported as an editable Word copy, saved, edited in a viewer's way and the edits found; a Typst-made form without fields read as structure, its boxes checked in image pixels with a validation image, written with annotate_form and checked where its text landed. CI runs both on Ubuntu, using the packaged Linux tools.

For visual exports, every page must have the same raster dimensions, ≤1% normalized mean RGB error overall and ≤6% on the union of foreground pixels. The foreground check avoids approving mostly-white pages with missing text. Those thresholds check WordCraft rendering only, not all Word implementations.

See [`test/chatgpt-evaluation.md`](test/chatgpt-evaluation.md) for **Desktop** install/setup/persistence/accessibility and document acceptance prompts. Automated tests do **not** establish real Desktop installation or UI acceptance.

### Not yet verified in ChatGPT Desktop

- That MCP Apps UI (setup swatch form, preview card) renders for a local stdio server, and that the card accepts `data:` images.
- The skill dependency format for a bundled stdio server (`agents/openai.yaml` names the server without a URL).
- That the agent opens the document-design skill's `reference/*.md` files on demand from the installed plugin folder (they ship beside `SKILL.md`).
- That ChatGPT's built-in image generation in a local thread leaves a file the agent can pass as an image `path`.
- Wrapped images in Microsoft Word: the floating pictures and tables are checked in WordCraft's renderer and OOXML only.
- How long `open_source` and `read_source` take on very large or image-heavy PDFs against Desktop's tool-call time limit (pdf.js runs in the server process), and how long a 20-page `design_typst` comparison takes there.
- Whether ChatGPT reliably writes a dense page's Typst (one placement per word) within its tool-call argument limits; the 400 KB cap allows about 20 dense pages.
- Visual Word files with mixed page sizes in Microsoft Word: their section breaks are checked in WordCraft's renderer only.
- That Microsoft Word and LibreOffice keep the hidden `_Dz_` bookmarks through every kind of edit (WordCraft's do); paragraphs that lose theirs fall back to pairing by content and position. How PDFs edited in Acrobat or Preview (rewritten content streams) diff word by word.
- Editable Word copies of Typst designs in Microsoft Word: positions are checked in WordCraft's renderer only. Unverified in Word: whether it clips tall glyphs at exact line heights, kerns exactly like Typst with `w:kern`, and turns turned text boxes as computed.
- macOS builds: Gatekeeper may quarantine the bundled binaries when copied from another machine.

## References

- [Package a plugin](https://developers.openai.com/plugins/build/plugins)
- [Desktop-only plugins (local MCP servers)](https://developers.openai.com/plugins/deploy/desktop-only)
- [Connect and test in ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [WordCraft CLI and native document model](https://github.com/storytold/wordcraft)
- [Typst](https://github.com/typst/typst)
