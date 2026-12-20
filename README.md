# Doculizer

A self-contained **ChatGPT Desktop plugin**: save your document defaults, design with **Typst**, and save PDF, **Word using `wordcraft-cli`**, or both to your computer.

Everything runs locally. The package bundles its MCP server, a Node.js runtime, Typst, the WordCraft CLI and the Noto Sans fonts; ChatGPT Desktop starts the server over stdio (a *Desktop only* plugin). There is no hosted service, sign-in, download link or OpenAI API key. Nothing is installed globally on the user's computer.

## What works

- Four built-in palettes (`ocean`, `forest`, `plum`, `monochrome`) or a custom seven-role hex palette.
- Post-install setup with a visual swatch form, persistent editable defaults, and a conversational fallback when the host has no UI.
- Saved brightness and black/white background become a complete contrast-checked palette when no explicit document palette is supplied. Per-document overrides never implicitly change saved defaults.
- A learned color vocabulary: whenever the user's meaning for a color word ("bright", "muted", "earthy"…) differs from ChatGPT's, the term, its meaning and matching hex examples are recorded and applied in later conversations.
- Configurable font, size, line spacing, page size/orientation, margins, headers, footers and page numbers.
- Rich-text paragraphs, three heading levels, lists, tables, callouts, quotes, dividers and page breaks.
- Typst PDF, `.typ` source and JSON specification; an inline MCP Apps page-preview card.
- Immutable designs, revisions by re-rendering a modified specification, and export of the **existing** design without rewriting its content.
- Final files saved to `Documents/Doculizer` (or a folder the user names), never overwriting existing files; bounded rendering and expiring internal design storage.

### The fidelity tradeoff

| Export | Appearance | Editable text? |
| --- | --- | --- |
| **Visual** (default) | Full-page Typst PNGs anchored at the original page size; every page checked against WordCraft's rendering | **No** — this is an image-based facsimile |
| **Editable** | Same content, palette, page settings, typography, tables and lists, generated from the same specification | **Yes**, but line breaks, spacing and pagination can differ |

**There is no claim of lossless arbitrary Typst-to-editable-Word conversion.** Visual mode sacrifices text editing, searching, clickable links and text accessibility to preserve appearance. Images default to 144 DPI; the PDF remains the authoritative, selectable-text design. Verification uses WordCraft's renderer, **not Microsoft Word**. Review in the recipient's Word client before sharing.

In both modes the final `.docx` is written by `wordcraft-cli convert`, using WordCraft's native JSON document model. No Pandoc or substitute DOCX writer is used. Saved Word/Both output is standing permission to export, but **does not choose editability**: ChatGPT must explain/resolve that tradeoff before export. Word-only delivery saves the DOCX only; the PDF still exists as an internal pipeline input. Both saves PDF and DOCX. An explicit one-document request wins without changing saved choices.

## Setup and saved defaults

The setup entrypoint is `extensions.com.openai.onboardingSkill: "./skills/setup/SKILL.md"` in [`plugin.json`](plugin.json). Installing the plugin makes it available through the host's **Run setup** flow; automatic launch after installation is not guaranteed. You can also ask “Set up Doculizer” or “Change my saved Doculizer defaults” at any time. Setup reads existing values and opens `show_onboarding`; reopening does not reset or save them.

The form asks four questions:

| Question | Choices |
| --- | --- |
| How would you like to source images? | Bring your own / Internet stock photos (found by the agent) / Generated images |
| Which colors make you think "Bright"? | Vivid / Bright / Soft, shown as actual swatches |
| Would you like a black or white background on your documents? | Black / White / Custom: you tell me (conditional color/description field) |
| Do you want to save your results as... | PDF / Word / Both |

Brightness uses **three horizontally compared vertical stacks** of six color boxes: red, amber, green, cyan, blue and violet. Each horizontal row keeps the same hue, comparing high saturation/medium lightness (Vivid), high saturation/high lightness (Bright), and low saturation/high lightness (Soft). The form uses real colors, native radios and visible keyboard focus/selection, supports light/dark mode, and retains the comparison at narrow widths. A host without UI can use `get_preferences` / `save_preferences` conversationally; it must collect all explicit choices and confirm the complete values before saving.

**Image sourcing is a stored preference only. Image search, generation and embedding are not implemented.** Custom backgrounds are saved as trimmed, literal design data: the model resolves them to a concrete, legible seven-role palette or asks clarification. The server does not execute the description or silently turn an unresolved custom background white.

Only explicit **Save** (or confirmed `save_preferences`) changes `preferences.json` in the data folder (see [Files and folders](#files-and-folders)). The versioned file is atomically replaced with private permissions and is separate from expiring designs. It lives outside the plugin install, so it survives form close/reopen, new conversations, Desktop restarts and plugin updates. Missing file means unconfigured; an invalid or unreadable file reports `status: "error"` and is never overwritten — repair or move it before saving again.

Color words mean different things to different people: one user's "bright" is pastel, another's is middling saturation at about 75% lightness. Whenever ChatGPT's interpretation of a color word doesn't match the user's (a correction, or a clarification that differs from its assumption), the document workflow calls `record_color_term` without a confirmation step and tells the user what it recorded. Terms are case-insensitive and the newest meaning replaces the old one. They live in `color-terms.json` next to `preferences.json` (at most 200 terms; same atomic private writes and never-overwrite-invalid-data rules), are returned as `color_terms` by `get_design_options`, and take precedence over ChatGPT's own reading of those words; explicit hex values and named palettes still win. Recording a term never creates or changes `preferences.json`. To remove terms, edit that file.

## Build the plugin

Requires Node.js 22.9+ and network access to GitHub, nodejs.org and raw.githubusercontent.com.

```sh
npm ci
npm run package -- win32-x64     # or win32-arm64, linux-x64, linux-arm64, darwin-arm64, darwin-x64
```

This writes `build/doculizer-<target>/`, the complete plugin folder (about 230 MB for Windows x64):

```text
plugin.json  mcp.json  skills/
server/index.mjs          bundled MCP server (one file, no node_modules)
runtime/node[.exe]        Node.js 26.15.1
tools/typst[.exe]         Typst 0.15.1
tools/wordcraft-cli[.exe] WordCraft CLI 0.13.2
tools/vcruntime140.dll    Windows only: Visual C++ runtime that Typst's MSVC build needs
fonts/                    Noto Sans (OFL)
notices/                  upstream licenses, including every bundled npm package
```

Windows does not ship `vcruntime140.dll`, and without it `typst.exe` exits with `STATUS_DLL_NOT_FOUND` (0xC0000135). The packager deploys Microsoft's signed copy app-locally, taken unmodified from Python 3.14.11's Windows embeddable package. It is Microsoft Distributable Code; `notices/vcruntime/` records its origin and the redistribution terms it carries. Check those terms before distributing the Windows package publicly.

Every download is verified by SHA-256 before use: Node against nodejs.org's published `SHASUMS256.txt`, Typst and WordCraft against GitHub's release asset digests, and the fonts and Python package against hashes pinned in [`scripts/package.ts`](scripts/package.ts). Verified archives are cached in `.cache/downloads/`. Set `GITHUB_TOKEN` if GitHub API rate limits are hit. When the target matches the build machine, the bundled Typst and WordCraft are run once to prove they work.

The generated `mcp.json` launches the bundled runtime:

```json
{ "type": "stdio", "command": "${PLUGIN_ROOT}/runtime/node.exe", "args": ["${PLUGIN_ROOT}/server/index.mjs"], "cwd": "${PLUGIN_ROOT}" }
```

Then smoke-test the built folder with its own runtime. This launches the server exactly as `mcp.json` describes and designs, exports, previews and saves a real two-page document in temporary folders:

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

That replaces an existing personal `marketplace.json`; merge the entry by hand if you already have one. On macOS/Linux use `cp -R build/doculizer-<target> ~/.codex/plugins/doculizer` and the same JSON. Restart ChatGPT Desktop, open the Plugins Directory, choose **Local dev**, install Doculizer, then run its setup. Desktop copies the plugin into `~/.codex/plugins/cache/…`; after rebuilding, recopy the folder and restart Desktop. The plugin is usable only in threads that run locally.

Publishing a plugin with a local MCP server to OpenAI's public directory is limited to partners OpenAI has approved ([desktop-only plugins](https://developers.openai.com/plugins/deploy/desktop-only)). Local marketplace installs and workspace publishing do not need that approval.

## Files and folders

| What | Where | Override |
| --- | --- | --- |
| Saved files | `~/Documents/Doculizer`, or an absolute folder the user names | `DOCULIZER_OUTPUT_DIR` |
| Preferences, color terms, internal designs | Windows `%LOCALAPPDATA%\Doculizer`; macOS `~/Library/Application Support/Doculizer`; Linux `$XDG_DATA_HOME/doculizer` (default `~/.local/share/doculizer`) | `DATA_DIR` |
| Typst / WordCraft | Bundled `tools/`, else `typst` / `wordcraft-cli` on `PATH` | `TYPST_BIN`, `WORDCRAFT_BIN` |
| Fonts | Bundled `fonts/` plus the user's installed fonts | — |

Saved files use the document title as a portable file name (`Title.pdf`, `Title (visual).docx`, `Title (editable).docx`) and get a numbered suffix instead of overwriting. If Windows redirects Documents (for example to OneDrive), name the folder explicitly or set `DOCULIZER_OUTPUT_DIR`.

Internal designs (PDF, page images, exports) are kept for 7 days for revisions and exports, then removed; saved files and preferences are never removed. Defaults: 20 pages, 300 blocks, 180,000 serialized characters, two concurrent render jobs, 60-second timeout per CLI invocation and 100 stored designs. Override with `DOCUMENT_TTL_HOURS`, `MAX_PAGES`, `MAX_DOCUMENTS`, `RENDER_DPI`, `MAX_CONCURRENT_JOBS` and `PROCESS_TIMEOUT_MS`. Documents are never uploaded anywhere; WordCraft's preferences/logging are disabled for rendering subprocesses.

## Tools

| Tool | Purpose |
| --- | --- |
| `get_preferences` | Read configured/missing/error state and all saved choices without writing |
| `show_onboarding` | Open the visual four-question form with existing values restored; no implicit save |
| `save_preferences` | Save all four versioned choices only after explicit user Save/confirmation |
| `record_color_term` | Record what a color word means to the user whenever it differed from the agent's interpretation |
| `get_design_options` | Saved defaults/output, recorded color terms, shared swatches, resolved default palette, fonts, blocks and export tradeoffs |
| `design_document` | Render a validated specification with Typst; return a page preview and `document_key` |
| `get_document` | Retrieve a design's specification, exports and saveable files |
| `export_docx` | Use WordCraft to export an existing design as `visual` or `editable` |
| `save_files` | Copy the final PDF/DOCX (and optionally `.typ`/spec) to the user's folder; returns absolute paths |
| `show_document` | Render an MCP Apps preview card with every page |

Omit `palette` to use saved brightness/background defaults (ocean if unconfigured). Custom background descriptions must first be resolved to a full concrete palette. An explicit built-in name or all seven roles overrides saved colors, without changing the saved file:

```json
{
  "primary": "#163B50", "accent": "#087E8B", "text": "#172B36",
  "muted": "#506975", "surface": "#EAF4F5", "background": "#FFFFFF",
  "border": "#BCD4D9"
}
```

ChatGPT writes the content and chooses a structured layout. The server makes no LLM calls. It generates safe Typst code from the specification; arbitrary uploaded Typst programs, imported Word files, images, equations, columns and freeform page positioning are not exposed in this version. Preview images reach the card through the tool result's `_meta`, which is hidden from the model.

## Development

```sh
npm run check                     # type-check
npm test                          # unit and MCP tests
npm run package -- linux-x64      # bundled tools for the integration tests
TYPST_BIN=build/doculizer-linux-x64/tools/typst WORDCRAFT_BIN=build/doculizer-linux-x64/tools/wordcraft-cli npm run test:integration
npm run demo                      # writes a sample proposal and both Word exports to output/
npx @modelcontextprotocol/inspector npx tsx src/index.ts   # interactive tool testing
```

The regular suite covers schema validation, local configuration and bundled-tool discovery, preference and color-term persistence/errors/private writes, swatch invariants, setup bridge/save behavior, legible default palettes, explicit overrides, text escaping, UTF-8 run lengths, document capabilities, safe file names and non-overwriting saves, MCP tool calls and both widgets. The integration suite generates real PDFs/DOCX, inspects OOXML, verifies multipage/landscape and saved dark-palette exports, exercises renderer failures, and drives the real stdio server. CI runs both on Ubuntu, using the packaged Linux tools.

For visual exports, every page must have the same raster dimensions, ≤1% normalized mean RGB error overall and ≤6% on the union of foreground pixels. The foreground check avoids approving mostly-white pages with missing text. Those thresholds check WordCraft rendering only, not all Word implementations.

See [`test/chatgpt-evaluation.md`](test/chatgpt-evaluation.md) for **Desktop** install/setup/persistence/accessibility and document acceptance prompts. Automated tests do **not** establish real Desktop installation or UI acceptance.

### Not yet verified in ChatGPT Desktop

- That Desktop expands `${PLUGIN_ROOT}` in `mcp.json`'s `command` (OpenAI's example only shows it in `args`/`cwd`).
- That MCP Apps UI (setup swatch form, preview card) renders for a local stdio server, and that the card accepts `data:` images.
- The skill dependency format for a bundled stdio server (`agents/openai.yaml` names the server without a URL).
- macOS builds: Gatekeeper may quarantine the bundled binaries when copied from another machine.

## References

- [Package a plugin](https://developers.openai.com/plugins/build/plugins)
- [Desktop-only plugins (local MCP servers)](https://developers.openai.com/plugins/deploy/desktop-only)
- [Connect and test in ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [WordCraft CLI and native document model](https://github.com/storytold/wordcraft)
- [Typst](https://github.com/typst/typst)
