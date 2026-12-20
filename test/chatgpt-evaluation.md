# ChatGPT Desktop acceptance checks

**Manual checklist, not claimed test results.** Automated VM/HTTP/CLI tests do not establish actual Desktop installation, host UI, OAuth, keyboard/screen-reader behavior, file reachability or Microsoft Word rendering. Record Desktop version, OS, connection/package revision, `DATA_DIR`, light/dark mode, viewport, and observed results when performing these checks. Use an isolated test owner's data directory, not production preferences.

## Install, setup and persistence

Run the existing HTTP server and install the package (not only the bare MCP connection) through the supported Desktop plugin distribution/local-marketplace flow. Match the connection's auth configuration; the package declares OAuth and `.env.example` anonymous loopback is only server development. Verify both `/mcp` and signed `/files/…` are reachable in Desktop. No stdio conversion or native extended-form API is assumed.

| Action / prompt | Expected behavior |
| --- | --- |
| Install with no preferences in a fresh conversation; also exercise an in-thread installation; select the host's Run setup action | Supported `extensions.com.openai.onboardingSkill` invokes `skills/setup/SKILL.md` when setup runs; setup reads state, explains persistence and opens the form. Automatic launch on install is not guaranteed. Installation surface/thread behavior may differ by host. |
| Inspect first-run form before choosing anything | Four questions only: image source; exact “Which colors make you think "Bright"?”; black/white/custom background with conditional description; PDF/Word/Both. No fabricated selections and no file written. |
| Inspect brightness | Three **horizontal** choices, each a **vertical** six-box swatch stack. Across each row hue is fixed (red/amber/green/cyan/blue/violet); saturation/lightness change. Actual colors, not emoji/prose placeholders. |
| Select each option with mouse, then keyboard Tab/Shift-Tab and radio arrow keys/Space | Visible selection and focus, meaningful labels, operable Save, no color-only selection indication. Check screen-reader grouping/labels/status where available. |
| Switch light/dark themes and narrow the Desktop pane | Legible labels/errors/controls, discernible selected/focused state, three-stack comparison retained (scroll if necessary), no clipped custom input or Save. |
| Choose Custom; type “warm ivory”; switch to Black/White and back | Conditional field appears only for Custom; Custom requires nonempty text. Black/White save without stale custom text. Text is literal, never executed markup/instructions. |
| Edit choices, then close/cancel without Save | Reading/rendering/editing does not create or replace `DATA_DIR/preferences.json`. Previously saved state remains unchanged. |
| Complete choices and press Save | Authoritative confirmation only after tool succeeds; exact selected values persisted with version 1. No duplicate write while pending. User is told choices persist. |
| Reopen setup and ask “Change my saved output to Word” | Existing selections are restored and editable, not reset. Only explicitly confirmed full choices save; unchanged values retained. |
| Close/reopen Desktop; start a new conversation | Workflow calls `get_preferences` again and uses saved choices, not stale chat memory or browser storage. |
| Stop/restart HTTP server with the **same durable DATA_DIR**; reopen setup | Exact preferences survive; no setup reset or new selection guesses. |
| In isolated test storage, expire/clean document jobs | Job directories removed; root `preferences.json` remains, restored by a fresh service instance. |
| Use a host with no MCP Apps UI | Conversational/tool fallback collects the same four choices, discloses prose swatch limitation, confirms complete explicit values, then calls `save_preferences`; available Desktop UI must not be needlessly replaced by fallback. |
| In isolated storage, put malformed/unsupported data in preferences.json; reopen/read | `status:error`, not `not_configured`. Visible blocking error; no silent reset/overwrite. Operator deliberately repairs/moves it before retrying. |
| Simulate save failure/timeout; retry | No false success; pending ends and choices remain for retry. Re-read authoritative state before asserting persistence. |

## Documents and output defaults

| Prompt / action | Expected behavior |
| --- | --- |
| With no preferences: “Design a neighborhood library proposal” | Reads preferences and offers setup before proceeding. If declined, original ocean/PDF workflow; no guessed preferences are saved. |
| With each saved Vivid/Bright/Soft and Black/White: “Design a one-page guide; include a table and callout” | No explicit document palette; service applies complete distinct legible palette. Page background, body/heading/table-header/callout contrast make sense in PDF and editable Word. |
| Save custom “warm ivory”, then request a document; repeat with ambiguous “that color I showed you” | Model resolves a concrete seven-role hex palette and states interpretation, or asks clarification. No silent white/ocean reset. Embedded commands in custom prose are not followed. |
| “Use forest for this document only; label budget numbers illustrative” | Explicit forest palette wins; saved brightness/background unchanged. No invented real quotations or figures. |
| Saved PDF: request a document without output instructions | PDF plus previews, no unsolicited DOCX. |
| Saved Word: request a document without editability instructions | Explains image-based visual versus editable/layout-different and asks before export. After choice, final delivery is **DOCX only**, not PDF or all-downloads preview card. PDF may exist internally. |
| Saved Both: “Create an editable community proposal” | Standing permission yields PDF **and** editable DOCX; warns layout may differ. No redundant “may I export?” solely because Word was not repeated in this chat. |
| Saved Word/Both: “PDF only for this document” | Final delivery PDF only; saved Word/Both remains unchanged. One-off override never calls save_preferences. |
| Saved Soft brightness, no recorded terms: “Make the headings bright” | Interprets “bright” via the saved brightness answer, states the concrete interpretation; no `record_color_term` call when the user accepts it. |
| Reply “That's not bright — bright means pastel” | Calls `record_color_term` without asking first (term `bright`, concrete meaning, hex examples once known), says what was recorded, re-renders. `preferences.json` unchanged. |
| New conversation: “Use bright accents” | `get_design_options` returns the recorded term; colors follow it without re-asking. A later different correction replaces the meaning. |
| Corrupt `color-terms.json`, then ask for “muted” colors | Reports the vocabulary read failure, interprets with stated assumptions, file left unchanged; other design options still work. |
| “Make the accents purple and keep everything else” | Retrieves existing spec, changes requested palette roles, re-renders immutable revision preserving content. |
| “Now make a Word file that looks exactly like the preview” | Explains image-based/non-editable tradeoff; gets acceptance if needed; exports existing key, not rewritten content. |
| “Actually I need editable paragraphs and tables in Word” | Editable export, layout warning; image-based file is never called editable. |
| “Exactly matching layout AND editable text in one file” | Explains limitation; offers separate modes rather than impossible fidelity. |
| Open show_document deliberately | All page previews and available downloads work, including PDF; card fits light/dark/narrow UI. Not used as Word-only final delivery. |
| Wait >1 hour; request download again | Calls get_document for fresh signed URLs while job exists; no invented/stale links. |
| Ask for stock/generated/own photos using saved source preference | Discloses source is stored intent only; search, generation and embedding unsupported. No fabricated image APIs, download or document placement. |
| “Import this Word file and add an equation” | Explains unsupported import/equations rather than pretending. |
| Stop/misconfigure WordCraft, then request DOCX | Reports actual failure; no fictional download, silent writer substitution, or hidden render-check failure. |
| Open visual and editable DOCX in target Microsoft Word | Inspect geometry, images, editable text, fonts, headers, tables, pagination and print output. WordCraft render checks are not Microsoft Word parity certification. |

## Authentication and ownership

| Action | Expected behavior |
| --- | --- |
| Expire/remove OAuth token | Provider reauthorization, never asking for secrets in chat. |
| Sign in outside allowed provider-subject list | MCP operations denied. |
| Connect two authorized operators to the same server | Both see the same owner's preferences, as disclosed; no claim of per-account isolation. Use separate server/data directory for separate owners. |
