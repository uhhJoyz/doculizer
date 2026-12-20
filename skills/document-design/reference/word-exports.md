# Word exports

`export_docx` writes Word files from the existing design without rewriting its content. It has two modes:

- **Editable**, used for every delivery: keeps text, styles, palette, tables, lists, images (wrapped ones float with Word's own text wrapping) and page settings, but not exact line breaks or pagination. Say so when delivering it.
- **Visual**: closely reproduces the Typst pages as full-page images. Its text can't be edited or searched, links don't work, and it isn't an accessible text document. Make it only when the user asks for a Word copy that looks exactly like the PDF, after explaining those limits, and attach it alongside or instead of the editable file as they ask. If they want exact appearance and editable text in one file, explain that no single file does both and offer both Word modes.

A recreation made with `design_typst` has no editable Word export yet: deliver its PDF, and make the visual Word file only if the user asks for Word after hearing that its text won't be editable.

Report each Word file's mode, limitations and any tool warnings. A visual verification compares WordCraft's rendering against Typst, not Microsoft Word; never claim universal pixel parity. Do not hide a failed render check.
