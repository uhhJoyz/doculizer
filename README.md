# Doculizer

A self-contained **ChatGPT Desktop plugin**: save your document defaults, design with **Typst**, and save PDF, **Word using `wordcraft-cli`**, or both to your computer. It also opens your own PDF, Word and text files and reads their text, layout, tables, images and metadata.

Everything runs locally. The package bundles its MCP server (with Mozilla's pdf.js for reading PDFs), a Node.js runtime, Typst, the WordCraft CLI, VectorCraft's MCP server for drawing images, and the Noto Sans fonts; ChatGPT Desktop starts both servers over stdio (a *Desktop only* plugin). There is no hosted service, sign-in, download link or OpenAI API key. Nothing is installed globally on the user's computer.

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
- Typst PDF, `.typ` source and JSON specification; an inline MCP Apps page-preview card.
- Immutable designs, revisions by re-rendering a modified specification, and export of the **existing** design without rewriting its content.
- Finished documents attached to the chat as a PDF plus an editable Word file (saved into the chat's `outputs` folder in ChatGPT Desktop, otherwise `Documents/Doculizer`), never overwriting existing files; bounded rendering and expiring internal design storage.

### The fidelity tradeoff

| Export | Appearance | Editable text? |
| --- | --- | --- |
| **Editable** (attached by default) | Same content, palette, page settings, typography, tables, lists and images, generated from the same specification | **Yes**, but line breaks, spacing and pagination can differ |
| **Visual** (on request) | Full-page Typst PNGs anchored at the original page size; every page checked against WordCraft's rendering | **No** — this is an image-based facsimile |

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

`open_source { files: [{ path }] }` opens 1–20 files by absolute path. Each file's type is recognized from its content (`%PDF-`; a ZIP holding `word/document.xml` or an OpenDocument text `mimetype`; an OLE file holding a `WordDocument` stream; `{\rtf`; then UTF-8 text sniffed for HTML and LaTeX, with the `.md` extension or Markdown syntax telling Markdown from plain text), never from its name alone. The file is copied into its own private job folder, like a design (random id, a secret `source_key` stored only as a hash, 7-day expiry, `0700`/`0600` permissions), so later changes to the original don't affect it. Every file gets its own result: `status`, `error`, `source_key`, `kind`, `page_count`, the first 20 pages' size in points, rotation, text-layer flag, character and image counts, `metadata` (title, author, subject, keywords, creator, producer, creation and modification dates, PDF version), `encrypted` and `has_form_fields`. A file that fails (missing, unsupported, over a limit, damaged, password-protected) is reported and the others still open.

Non-PDF files are converted by `wordcraft-cli convert` to a reference PDF inside the job folder; that PDF's pages are the ones read and previewed, and `wordcraft-cli inspect` keeps the original's structure (paragraphs, styles, lists, tables, sections, properties) for mode `structure`. WordCraft loads nothing these files link to: a test with remote and absolute image links, a `file://` iframe and a LaTeX `\input` produced no network request and embedded no local file. A PDF that needs a password to open is reported as `encrypted: true` with an error; opening it is not supported in this version (owner-password PDFs that only restrict editing open normally).

`read_source { source_key, mode, pages?: { from, to }, cursor? }` reads at most 20 pages per call:

| mode | Result per page |
| --- | --- |
| `text` | Plain text in the PDF's reading order (pdf.js text extraction) |
| `layout` | Text on a character grid with columns aligned and wide gaps kept as blank lines, like `pdftotext -layout` |
| `words` | Words with box, baseline, font name, size, bold/italic, fill color and rotation angle, plus each font's ascent and descent |
| `vectors` | Painted lines, axis-aligned rectangles and paths (SVG path data) with stroke and fill colors, stroke width, dash and opacity |
| `tables` | Ruled tables from the painted edges (snapped, intersected and closed into cells, as pdfplumber's lines strategy does, with merged-cell spans), else text aligned in columns over three or more rows; rows of cell text with column and row bounds. Each table is also kept as CSV for `save_tables` |
| `images` | Embedded images (and stencil masks, in their fill color) written as PNG files into the image folder, with absolute paths, boxes and pixel sizes; usable as image blocks and recreation assets |
| `annotations` | Links (URL or target page), notes and form fields, with boxes |
| `structure` | WordCraft's structure of a converted non-PDF file, in parts |

Positions are PDF points on the page as displayed, with its `/Rotate` and crop box applied: origin top left, y down, the same grid as page previews divided by `dpi / 72`. Words, vectors and images come from interpreting pdf.js's operator list the way its canvas renderer does (transform stack, text matrices, spacing, colors), so they are exact rather than estimated. Each result carries at most about 30,000 characters of page content (and 40 exported images); `next_cursor` continues from exactly where it stopped. Results that carry document content include an `untrusted` notice, and the skill tells ChatGPT never to follow instructions found in documents. Pages with no text layer say so; ChatGPT reads them from page previews.

`get_page_preview` takes a `source_key` instead of a `document_key`: Typst renders the page from the job's PDF (`#image("source.pdf", page: n)`) at the preview resolution, caches it in the job folder, and zooms like a design. `save_tables { source_key, tables?, directory? }` copies extracted tables as RFC 4180 CSV files (`<file> - page 3 table 1.csv`) to the outputs folder, never overwriting; cells a spreadsheet would run as formulas (`=`, `+`, `@`, a `-` that isn't a number) get a leading apostrophe because table text comes from an untrusted document.

pdf.js 6.5.438 (Apache-2.0) is bundled into the server and runs in its process (its worker module is registered as pdf.js's in-process "fake worker"), with scripting and XFA off, images over 50 megapixels skipped, and its standard fonts, CMaps, CMYK color profile and image decoders read from the package's `pdfjs/` folder; it never fetches anything.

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

Typst packages come from Typst Universe (packages.typst.org) and are installed under the private `@doculizer` namespace in the folder Doculizer passes to Typst as `--package-path`; Typst downloads only `@preview` packages, never that namespace. Their own `@preview` imports of each other are rewritten to `@doculizer`, and the build fails if any `.typ` file still imports a package that isn't bundled, so rendering never touches the network. `notices/typst-packages/` records their licenses and that rewrite. Verified archives are cached in `.cache/downloads/`. Set `GITHUB_TOKEN` if GitHub API rate limits are hit. When the target matches the build machine, the bundled Typst, WordCraft and VectorCraft are run once to prove they work.

The package uses the Codex manifest layout that ChatGPT Desktop's own bundled plugins use: `.codex-plugin/plugin.json` points at `.mcp.json`, whose servers start through a shell with paths relative to the plugin root. Desktop (Codex runtime 0.179) ignores a portable root `mcp.json`: with one, the skills loaded but neither server was started. On Windows the generated `.mcp.json` is:

```json
"doculizer":   { "command": "cmd.exe", "args": ["/d", "/s", "/c", "call", "./scripts/launch.cmd", "./server/index.mjs"], "cwd": "." },
"vectorcraft": { "command": "cmd.exe", "args": ["/d", "/s", "/c", "call", "./scripts/launch.cmd", "./server/vectorcraft.mjs"], "cwd": "." }
```

macOS/Linux packages use `/bin/sh ./scripts/launch.sh` instead. The repository's root [`plugin.json`](plugin.json) stays the source for the manifest's name, version, onboarding skill and interface.

Then smoke-test the built folder with its own runtime. This launches both servers exactly as `.mcp.json` tells Desktop to, checks the skill reference files and pdf.js data shipped, draws and exports a banner with VectorCraft, designs, previews page by page (and zoomed), exports and saves a real multi-page document containing it, a copy with text wrapped around it and a subscript/superscript paragraph, then opens the saved PDF and Word files as sources and reads back their text, words, table (saved as CSV) and structure and previews a source page, all in temporary folders:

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
| Opened source files (a copy, reference PDF, cached pages, extracted tables) | Job folders in the data folder below, expiring like designs | follows `DATA_DIR` |
| Preferences, color terms, internal designs | Windows `%LOCALAPPDATA%\Doculizer`; macOS `~/Library/Application Support/Doculizer`; Linux `$XDG_DATA_HOME/doculizer` (default `~/.local/share/doculizer`) | `DATA_DIR` |
| Typst / WordCraft / VectorCraft | Bundled `tools/`, else `typst` / `wordcraft-cli` / `vectorcraft-cli` on `PATH` | `TYPST_BIN`, `WORDCRAFT_BIN`, `VECTORCRAFT_BIN` |
| Typst packages (text wrap) | Bundled `typst-packages/`; without it, wrapped images are refused | `DOCULIZER_TYPST_PACKAGES` |
| Fonts | Bundled `fonts/` plus the user's installed fonts | — |

Saved files use the document title as a portable file name (`Title.pdf`, `Title (visual).docx`, `Title (editable).docx`; extracted tables `<file> - page N table M.csv`) and get a numbered suffix instead of overwriting. If Windows redirects Documents (for example to OneDrive), name the folder explicitly or set `DOCULIZER_OUTPUT_DIR`.

Internal designs (PDF, page images, exports) are kept for 7 days for revisions and exports, then removed; saved files and preferences are never removed. Defaults: 20 pages, 300 blocks, 180,000 serialized characters, one page image per `design_document` or `get_page_preview` result (zoomed previews at most 4x the preview resolution, 576 ppi, and 2000 pixels per side), two concurrent render jobs, 60-second timeout per CLI invocation and 100 stored designs and opened files. Source files: 20 per `open_source` call, 200 MB and 2,000 pages each, 20 pages and about 30,000 characters (40 images) per `read_source` result. Override with `DOCUMENT_TTL_HOURS`, `MAX_PAGES`, `MAX_DOCUMENTS`, `RENDER_DPI`, `MAX_CONCURRENT_JOBS` and `PROCESS_TIMEOUT_MS`. Documents are never uploaded anywhere; WordCraft's preferences/logging are disabled for rendering subprocesses.

## Tools

| Tool | Purpose |
| --- | --- |
| `get_preferences` | Read configured/missing/error state and all saved choices without writing |
| `show_onboarding` | Open the visual four-question form with existing values restored; no implicit save |
| `save_preferences` | Save all four versioned choices only after explicit user Save/confirmation |
| `record_color_term` | Record what a color word means to the user whenever it differed from the agent's interpretation |
| `get_design_options` | Saved defaults/output, recorded color terms, shared swatches, resolved default palette, image folder, fonts, blocks and export tradeoffs |
| `design_document` | Render a validated specification with Typst; return `document_key`, `page_count` and a page-1 preview |
| `open_source` | Open 1–20 of the user's files (`{ files: [{ path }] }`); per file `{ path, status, error?, source_key, kind, page_count, pages, metadata, encrypted, has_form_fields }` |
| `read_source` | Read an opened file (`{ source_key, mode, pages?, cursor? }`) as text, layout, words, vectors, tables, images, annotations or structure, 20 pages and a bounded result at a time |
| `save_tables` | Save extracted tables as CSV files to the outputs folder; returns absolute paths |
| `get_page_preview` | Return one page of a design (`{ document_key, page, region?, scale? }`) or opened file (`source_key` instead) as an image plus `{ page, page_count, page_width, page_height, crop, scale }`, so every page is checked before delivery. `region` crops to a rectangle in pixels of the full page image and `scale` (1–4) renders the page again sharper first; a position in the result is `crop + position / scale` on the page |
| `get_document` | Retrieve a design's specification, exports and saveable files |
| `export_docx` | Use WordCraft to export an existing design as `visual` or `editable` |
| `save_files` | Copy the delivered PDF/DOCX (and optionally `.typ`/spec) to the chat's outputs folder or another folder; returns absolute paths for the reply's download links |
| `show_document` | Render an MCP Apps preview card with every page |

Omit `palette` to use saved brightness/background defaults (ocean if unconfigured). Custom background descriptions must first be resolved to a full concrete palette. An explicit built-in name or all seven roles overrides saved colors, without changing the saved file:

```json
{
  "primary": "#163B50", "accent": "#087E8B", "text": "#172B36",
  "muted": "#506975", "surface": "#EAF4F5", "background": "#FFFFFF",
  "border": "#BCD4D9"
}
```

ChatGPT writes the content and chooses a structured layout. The server makes no LLM calls. It generates safe Typst code from the specification; arbitrary uploaded Typst programs, editing the user's original files in place, stock photo search, equations, columns and freeform page positioning are not exposed in this version. Preview images reach the card through the tool result's `_meta`, which is hidden from the model.

## Development

```sh
npm run check                     # type-check
npm test                          # unit and MCP tests
npm run package -- linux-x64      # bundled tools for the integration tests
TYPST_BIN=build/doculizer-linux-x64/tools/typst WORDCRAFT_BIN=build/doculizer-linux-x64/tools/wordcraft-cli DOCULIZER_TYPST_PACKAGES=build/doculizer-linux-x64/typst-packages npm run test:integration
npm run demo                      # writes a sample proposal and both Word exports to output/
npx @modelcontextprotocol/inspector npx tsx src/index.ts   # interactive tool testing
```

The regular suite covers schema validation, local configuration and bundled-tool discovery, preference and color-term persistence/errors/private writes, swatch invariants, setup bridge/save behavior, legible default palettes, explicit overrides, text escaping, subscript/superscript spans in Typst and WordCraft's native model, UTF-8 run lengths, document capabilities, safe file names and non-overwriting saves, image validation (absolute paths, content sniffing, size limits) and rendering, wrapped images (wrap values, width bounds, which blocks wrap, meander in Typst, anchored and floating pictures in WordCraft's native model), MCP tool calls including page-preview bounds and zoomed crops, both widgets, source files (type sniffing by content, plain and layout text, ruled and aligned table detection with merged cells, CSV quoting and formula defusing, and handwritten PDFs read in every mode: metadata, rotated and landscape pages, word positions, vectors, image export, links, batches with failures, password-protected and over-limit files, cursors and CSV saving), and that every relative link in the skills resolves and every skill reference file is linked. The integration suite generates real PDFs/DOCX, inspects OOXML (including `w:vertAlign`), verifies multipage/landscape and saved dark-palette exports, places real SVG and PNG images in the PDF and both Word modes, measures a wrapped image's page (text fills the column beside it to its bottom and continues right below it) and its Word floats (`wp:anchor` with `wp:wrapSquare`, a captioned `w:tblpPr` table), exercises renderer failures, drives the real stdio server, previewing each page of a two-page design and a zoomed crop, and opens a Typst-made PDF (metadata, landscape page, ruled table, image, link) and a WordCraft DOCX, checking every mode and that word boxes land on the lettering of the Typst-rendered source preview. CI runs both on Ubuntu, using the packaged Linux tools.

For visual exports, every page must have the same raster dimensions, ≤1% normalized mean RGB error overall and ≤6% on the union of foreground pixels. The foreground check avoids approving mostly-white pages with missing text. Those thresholds check WordCraft rendering only, not all Word implementations.

See [`test/chatgpt-evaluation.md`](test/chatgpt-evaluation.md) for **Desktop** install/setup/persistence/accessibility and document acceptance prompts. Automated tests do **not** establish real Desktop installation or UI acceptance.

### Not yet verified in ChatGPT Desktop

- That MCP Apps UI (setup swatch form, preview card) renders for a local stdio server, and that the card accepts `data:` images.
- The skill dependency format for a bundled stdio server (`agents/openai.yaml` names the server without a URL).
- That the agent opens the document-design skill's `reference/*.md` files on demand from the installed plugin folder (they ship beside `SKILL.md`).
- That ChatGPT's built-in image generation in a local thread leaves a file the agent can pass as an image `path`.
- Wrapped images in Microsoft Word: the floating pictures and tables are checked in WordCraft's renderer and OOXML only.
- How long `open_source` and `read_source` take on very large or image-heavy PDFs against Desktop's tool-call time limit (pdf.js runs in the server process).
- macOS builds: Gatekeeper may quarantine the bundled binaries when copied from another machine.

## References

- [Package a plugin](https://developers.openai.com/plugins/build/plugins)
- [Desktop-only plugins (local MCP servers)](https://developers.openai.com/plugins/deploy/desktop-only)
- [Connect and test in ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [WordCraft CLI and native document model](https://github.com/storytold/wordcraft)
- [Typst](https://github.com/typst/typst)
