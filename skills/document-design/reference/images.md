# Images

Add images when they serve the document: a logo or mark, a cover illustration, icons, a diagram, a chart, or anything the user asks for. Don't pad a document with decoration the brief doesn't call for. Every image, whether drawn, generated or the user's own, goes through the protocol below before it is delivered.

**Where images come from.** Follow the saved `image_source` unless the user asks for something else in this conversation. An explicit request wins for this document and doesn't change the saved preference.
- `generated`, or the user asks you to make an image: draw it with VectorCraft (below).
- `bring_your_own`: ask for the user's image files (absolute paths on this computer) and use those. If they have none, offer to draw one with VectorCraft; don't make images without their go-ahead.
- `stock`: stock photo search isn't available. Say so, then offer the user's own files or a drawn image.
- Not configured: ask whether to draw images or use their files, unless the request already says.

**Draw with VectorCraft.** This plugin bundles VectorCraft's MCP server: the `vectorcraft` tools for shapes, paths, text, paint, effects, Pathfinder, graphs and export. It runs without a window and may read and write only `image_folder` from `get_design_options`. Start each image as its own document with `command_run` `file.new` and `width`/`height` in points (otherwise the artboard is a full US Letter page). Build it with `draw_shape`, `draw_path`, `add_text`, `set_paint`, `transform`, `pathfinder` and `apply_effect`; use `create_graph` for charts, with only data the user supplied. `list_commands` finds every other command. New shapes get a black 1-pt outline unless you pass `stroke: "none"` or an explicit stroke. Lettering uses VectorCraft's own fonts (`command_run` `text.fontList` lists them), which include Noto Sans and Source Serif 4 but not the other fonts bundled with Doculizer: give `add_text` the document's font when VectorCraft has it, otherwise the closest family it lists, with the document's `size` and `color`, then convert the finished lettering with the `type.createOutlines` command, so it looks the same in VectorCraft's preview, the PDF and Word. `export` it as SVG into `image_folder` with a descriptive name, such as `<image_folder>/cover-illustration.svg`; export PNG instead when the art depends on raster effects such as blurs. Keep each file's absolute path.

**Fall back to built-in image generation only for art styles.** When the user asks for a style vector drawing can't reasonably recreate (photorealism, painterly or watercolor textures, detailed realistic illustration and the like), use ChatGPT's built-in image generation for that image. Save the result as a PNG file, in `image_folder` when you can, and use its absolute path. If the VectorCraft tools are unavailable or fail, report that and ask before switching to built-in generation; never switch silently. Never present a generated image as a real photograph of real people, places or events.

## The image protocol

Follow these steps, in order, for every image.

### 1. Plan it before drawing

- **Purpose and place:** what the image is for, which paragraph or section it illustrates, and where it will sit (beside or right after that text).
- **Style:** use the style the user asked for, and the same style for every image in the document. With no stated style, match the document's palette and tone (the palette's hex values, the user's `color_terms` for any color words, see [color-vocabulary.md](color-vocabulary.md)) and say which style you chose.
- **Corners and edges:** match the document's `corners` ([typography-and-style.md](typography-and-style.md)), deciding it now if the design doesn't have it yet. In a rounded design, draw rectangles with a corner `radius`, strokes with `join: "round"` and `cap: "round"`, and soft shapes; in a square one, `radius` 0, `join: "miter"` and crisp geometry. Use one stroke weight throughout. The design clips every placed image to its corners, so don't draw a frame or a background card with other corners around the art.
- **Aspect ratio** (width:height), from its purpose:

| Purpose | Aspect ratio |
| --- | --- |
| Logo, icon, badge | 1:1 |
| Step or spot illustration beside a heading and its text | 1:1 to 4:3 |
| Banner or header strip (one per document at most) | 3:1 to 4:1 |
| Hero or cover image | 16:9 or 3:2; full-page art uses the page's own ratio (A4 1:1.41, Letter 1:1.29, inverted in landscape) |
| Portrait, headshot, single character | 4:5 |
| Side image with text wrapped around it | 1:1 to 3:4 |
| Chart or graph | 4:3 or 16:9 |
| Diagram, flowchart, map, timeline | Sized to its content, without empty margins |

The VectorCraft artboard (`file.new` `width`/`height`), or the size you request from built-in generation (the closest it offers), uses that ratio. Draw each illustration at its content's own aspect ratio, filling the artboard: never a mostly-empty decorative strip around a small subject (a 530×74 band with an icon in the middle wastes the page; draw the icon square instead). Never stretch an image to fit: the PDF and Word keep each image's proportions, so change its `width_pct` or its placement, not its shape. If a user's own image has a ratio that doesn't suit its purpose, place it unchanged and tell them.

### 2. Draw it, then look at it

Draw it, then view it with `render_preview`. Look at the whole image, then again at a large `max_side` (up to 4096) to inspect details: faces, hands, small parts and lettering. For a generated or user-supplied image, look at it in the design with `get_page_preview` zoomed in (step 5).

### 3. Check the composition

Look for each of these. Read every piece of lettering word by word, twice: with `check_lettering` (OCR) on the exported image (`image_path` in `image_folder`, SVG or PNG) or, once placed, on the design's page (`document_key`, `page`, and `region` for just the image), and from a zoomed view. OCR returns each word it reads with its box and `confidence`: a misspelt or missing word, `low_confidence` on plain lettering, or `at_edge` (touching the edge of what was read) means the lettering is wrong, unclear or cut off. OCR reads English only and misses decorative, curved, rotated or tiny lettering: check those by eye.
- Speech and thought bubbles sit next to their speaker, with the tail pointing at the speaker's mouth (or head, for thought), in reading order.
- Arrows, leader and callout lines reach exactly what they label.
- Labels sit next to their subject and are not cut off.
- Text in the art is spelled correctly and fully visible: `add_text` returns `overflow: true` when lines don't fit their frame, and `check_lettering` reads back exactly the words you wrote.
- Bodies and objects have the right parts, count and arrangement (fingers, limbs, wheels, legs of a chair), and items are held or attached plausibly.
- Layers are in the right order: socks under trousers and shoes, a shirt under its jacket, a label on the front of its bottle and not cut off by the bottle's edge; whatever is in front hides what is behind it.
- Overlapping elements don't clash. Check every place where shapes, lettering, symbols, outlines or shadows overlap, in the zoomed view. An overlap must never obscure the image's symbol (the icon, mark or shape it is recognized by, such as the cross on a first-aid kit or the arrows of a recycling sign): an image with its symbol covered never reaches the final document. Move whatever overlaps important information (lettering, a label, a number, a face, a data point) or feels off (colors or outlines that clash where they meet, edges that nearly touch, a shape half-covering another for no reason) until every overlap looks intentional or is gone.
- Nothing is cut off by the artboard edge unless that's the intent.

### 4. Answer the four questions

Answer each explicitly, for each image:
1. Is the image directly related to the text next to it? It must be **yes**.
2. Does it have appropriate proportions, overall and between its parts? It must be **yes**.
3. Could it be mistaken for something else? It must be **no**.
4. Does it layer its items properly, with no overlap that obscures its symbol, hides information or clashes? It must be **yes**.

An answer you are not certain of counts as a failure: fix the image and repeat steps 2 to 4. Never deliver an image that fails. If you can't fix it (for example a user's photo, or a style built-in generation keeps getting wrong), tell the user exactly what's wrong and offer a choice.

### 5. Place it with its text, then check the page

Add one `image` block per image: absolute `path`, `alt` (what it shows, for readers who can't see it), optional `caption`, `width_pct` of the text column (default 100), `wrap` (default `auto`) and `align`. The design keeps its own copy of each file; to change an image, export it again and render a new revision with `design_document`.

- **Text wraps around images by default.** Give every image that doesn't need the full column (a logo, portrait, side or spot illustration, icon, small chart) a `width_pct` between 12 and 60: with `wrap: "auto"` (the default) it sits on the right and its text flows beside it. Choose a side with `wrap: "left"` or `"right"`; `"none"` keeps an image on its own line. Full-width images (over 60%) are for one hero or cover image, wide charts and diagrams, at the width their content needs: never one per section or step.
- **What wraps beside it** is the run of blocks directly after the image: one heading, if it comes first, then the paragraphs and lists after that. Whatever doesn't fit beside the image continues full width below it. The next heading, table, callout, quote, divider, page break or image ends the run and starts below the image. So put the image block immediately before the text it illustrates: before its section's or step's heading when the heading should sit beside it, or right after the heading, before the paragraphs. A wrapped image never splits from its text: if it doesn't fit on the page, both move to the next one. In Word the picture floats with square wrapping, anchored in the heading that leads its run (a captioned one floats in a one-cell table with its caption).
- **Step-by-step guides, how-tos and checklists:** one square-ish spot illustration per step (1:1 to 4:3, drawn at that ratio), placed before the step's heading so it sits beside the heading and the step's text, at about 15–25% wide. For a playful layout, if the style calls for it, alternate the sides with explicit `"right"` and `"left"`.
- **Size it to its text.** A wrapped image should be about as tall as the text beside it. Taller leaves a blank band beside it before the next block starts below the image.
- Use `wrap: "none"` with `align` only for an image that must stand alone. An unwrapped image can't break across pages, so one taller than the space left moves to the next page and leaves a gap.
- Captions stay with their image, below it.

**Read `image_layout` after every `design_document`.** It lists each image block's page, size, whether it `wrapped` and on which `side`; for a wrapped image the height of the text beside it (`text_beside_pt`), the `blank_band_pt` between that text's end and the image's bottom, and `suggested_width_pct` when the image is taller than all of its text. Fix every blank band taller than about one line and every warning (blank bands, a narrow image left unwrapped, wide strips between headings and their text): use `suggested_width_pct`, add or move text, or move the image (above its heading, so the heading joins the run), then design again with `replaces` until no warning is left.

Then look at every page the image lands on with `get_page_preview`, and zoom in on the image and its surroundings: pass `region` (a rectangle in pixels of the full page image, `page_width` x `page_height`) and `scale` 2 to 4. Check for large gaps, overlaps, cut-off parts, and the wrap: lines beside the image are not cramped to a few words, there is no blank band beside or below it, its caption sits under it, and the image is still clear at its placed size. Fix with `width_pct`, `wrap` or the block's position and design again.

### 6. Report

In the reply, say briefly which images were drawn with VectorCraft and which were generated with built-in image generation, and any check that needed a fix.
