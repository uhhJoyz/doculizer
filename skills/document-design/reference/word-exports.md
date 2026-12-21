# Word exports

`export_docx` writes Word files from the existing design without rewriting its content. It has two modes:

- **Editable**, used for every delivery. For a `design_document` design it keeps text, styles (each heading level's font included), palette, tables, lists, callouts (inverted ones too), images (wrapped ones float with Word's own text wrapping; rounded corners kept) and page settings, but not exact line breaks or pagination, and callouts and tables get square corners. Say so when delivering it. The bundled fonts it uses are embedded in the file, so it looks right without installing anything; the warnings name any other font, which must be installed wherever the file is opened. Its paragraphs carry hidden bookmarks naming their place in the design, so edits the user makes in Word map back exactly ([user-edits.md](user-edits.md)). A `design_typst` design's editable file keeps the layout instead (below).
- **Visual**: closely reproduces the Typst pages as full-page images. Its text can't be edited or searched, links don't work, and it isn't an accessible text document. Make it only when the user asks for a Word copy that looks exactly like the PDF, after explaining those limits, and attach it alongside or instead of the editable file as they ask. If they want exact appearance and editable text in one file, explain that no single file does both and offer both Word modes.

## Editable Word copies of Typst designs

For a design made with `design_typst` (a recreation, or pages merged, rotated, cropped or watermarked), `export_docx` in editable mode rebuilds the design's own PDF pages in Word: every page at its exact size, its text as real, editable text in text boxes anchored where the PDF has it (lines that share a column grouped into paragraphs), ruled tables as Word tables, rules, rectangles and paths as shapes behind the text, and embedded images as pictures. Then each page is rendered with WordCraft and compared with the PDF page by the recreation check.

- `export.pages` gives per page `pass`, `layout` (`structured`, or `lines` when the page had to be laid out line by line to match), `missing_pct`, `extra_pct`, `largest_patch_px`, `differences` (in points) and `notes`; `verification` sums it up. Pages that pass look like the PDF in WordCraft's rendering.
- When delivering, name every page that doesn't pass and why, from its notes: turned text (Word turns the text box, WordCraft's check renderer doesn't), gradient fills left out, or a font that isn't installed. Never call such a page matching; the PDF stays exact.
- State the limits: Word doesn't reflow text from one box into another, so a longer edit may need its box widened or moved; tools that read only body text may skip text in boxes (Word's Find and word count include it); fonts bundled with Doculizer are embedded in the file, any other must be installed wherever it is opened (warnings list a used font that is neither bundled nor installed here); the check uses WordCraft's renderer, not Microsoft Word.
- Make the visual Word file instead only when the user wants a file that looks exactly like the PDF and doesn't need to edit it.

## Reporting

Report each Word file's mode, limitations and any tool warnings. Visual and Typst-copy verifications compare WordCraft's rendering against Typst, not Microsoft Word; never claim universal pixel parity. Do not hide a failed render check.
