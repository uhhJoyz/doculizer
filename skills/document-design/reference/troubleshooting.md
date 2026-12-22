# Troubleshooting

Read this when a tool returns an error or a result you didn't expect: a file that won't open or read, a page without text, fonts that don't match, limits, a busy renderer, time limits, a recreation that won't pass its comparison, or a Word conversion that fails. Report every failure to the user plainly; never invent a file, a path, a value or a passing result.

## A file needs a password

`open_source` returns `status: "error"` and `encrypted: true` with a message saying a password is needed (PDF, or a Word file protected with a password). Ask the user for it and call `open_source` again with `password`; a wrong password says so. Never guess, try variants or look for passwords in other files. `encrypted: true` on a file that opened means it is protected but readable: `protection` says how it was unlocked and what its author restricts. Details: [security-and-repair.md](security-and-repair.md).

## A damaged file

- `open_source` returns `status: "damaged"`: pdf.js can't read the PDF, but it has a `source_key`. Call `check_pdf` with `repair: true` and read the repaired source; if repair fails, recover the content with `read_source_bytes` and rebuild it ([security-and-repair.md](security-and-repair.md)).
- A file that opens but reads oddly (missing pages, empty text, garbled characters): `check_pdf` it. Warnings mean qpdf found problems; a repaired copy may read better.
- "Unsupported file type": the content isn't a PDF, Word, OpenDocument text, RTF, HTML, Markdown, LaTeX or UTF-8 text file. A PDF whose header is destroyed is not recognized: ask for another copy. Spreadsheets and presentations are not supported.

## Pages without text: scans and outlined text

A page with `has_text_layer: false` (and `no_text_layer` in the `open_source` result) is an image: a scan, a photo of a page, or text drawn as outlines. Read it with `read_source` mode `ocr` (English, at most 5 pages per call):

- `text` is the page's text line by line; `words` have boxes in points like mode `words`, `confidence` (0–100) and `low_confidence` below 70. `ocr.mean_confidence` summarizes the page.
- OCR misreads: check every `low_confidence` word and every name, number, amount and date that matters against `get_page_preview`, zoomed in on its box (pixels = points × `page_width` / `width_pt`). Tell the user the text was recognized from an image.
- Handwriting, stamps, poor scans, tiny print and non-English text read badly or not at all. Other languages are not bundled: read them from zoomed previews and say so.
- To make a scan searchable or editable, recreate it ([recreate-in-typst.md](recreate-in-typst.md)): the scan as the page image plus the OCR words as invisible text, or the text retyped as real text.

## Fonts

- `design_document` refuses a font that is neither bundled nor installed: choose one from `get_design_options` `fonts` (bundled, embedded in Word files) or `other_fonts` (installed here).
- `typst_warnings` names a font family that isn't available, and `export_docx` warnings list fonts Word won't find. Use the nearest available substitute (`fonts` first, then `other_fonts`; same-width families first: Liberation Sans for Helvetica/Arial, Liberation Serif for Times, Liberation Mono for Courier) and tell the user which fonts were substituted.
- Fonts can't be uploaded as assets. A recreation in a substitute font may not pass the comparison where widths differ: see below.
- Characters no bundled font has (`fill_form`, `check_form_boxes` errors): only Latin, Greek and Cyrillic text has a bundled font for forms. Ask the user how to write the value.

## Limits and long files

- Opening: 20 files per call, 200 MB and 2,000 pages per file. Split larger files first (ask the user).
- Reading: 20 pages per `read_source` call (5 with OCR); follow `next_cursor` until there is none, then read the next range. Read only what the task needs.
- Designs: 20 pages by default, 400 KB of Typst and 30 assets per `design_typst` call. Recreate longer files in parts, each verified, and deliver the parts.
- Storage: about 100 designs and opened files are kept for a week. Retry failed attempts with `replaces` so they don't fill it. "Document storage is full": wait for older ones to expire, or ask the user to delete old job folders in the data folder named in the error.

## "The document renderer is busy"

Two render jobs run at a time. Wait a moment and call again; don't start several heavy calls (OCR, recreations, exports) at once.

## Time limits

Every program run stops after 60 seconds by default (`PROCESS_TIMEOUT_MS`). A Typst design that times out has too much in it (very many placed elements on one page, huge images): split it into parts or simplify. OCR of a very large or busy page can time out too: read fewer pages per call. A repeated time-out on a file is worth reporting with the file's size and page count.

## A recreation doesn't pass its comparison

Read `comparison.pages`: `missing_pct` (source ink missing), `extra_pct` (ink the source doesn't have), `largest_patch_px` and `differences` (rectangles in points), and look at the difference images (red only in the source, blue only in the recreation, purple a color change). Then zoom into the same `region` of both pages with `get_page_preview`. Common causes:

- Text shifted or wrapped differently: a substitute font with other widths, a wrong size, or text placed by line instead of by word. Place words at their `x` and `baseline` as [recreate-in-typst.md](recreate-in-typst.md) shows.
- A missing rule, box or fill: read `vectors` for that page again; check the stroke width and color.
- An image in the wrong place or size: use the box `read_source` `images` returned.
- `size_match: false`: use the source page's exact `width_pt` and `height_pt`.
- Text that is a picture: the comparison requires real text (`text_chars`).
- An intended change (a watermark, an edit): mark its area in `regions` as `added` or `changed`.
- A form's recreation (`form: true`, the strict check): blue where a field's border, background or value would be means something `read_source` marks `field: true` was drawn: leave it out. Many small differences all over the text mean a different font: the form's own family, or for standard PDF fonts that aren't embedded Nimbus Sans, Nimbus Roman and Nimbus Mono PS. Words drifting by a pixel along their length mean kerning: `#set text(kerning: false)`. `design_typst` refuses images that aren't the form's own exported files.

Stop after five rounds for a part and tell the user which pages still differ and how. A form whose recreation doesn't pass isn't filled: tell the user why ([forms.md](forms.md)).

## WordCraft conversion failures

- Opening a Word, OpenDocument, RTF, HTML, Markdown or LaTeX file fails with "WordCraft could not convert": the file may be damaged, in an unsupported variant, or need a password (then the message says so). Ask for another copy, or a PDF of it.
- `export_docx` fails or reports pages that differ: the PDF is still exact. Deliver it, name the Word pages that differ, and offer the visual Word copy only if the user needs a look-alike.
- "Cannot execute …": a bundled tool is missing; the plugin needs reinstalling. Report it; don't work around it.
