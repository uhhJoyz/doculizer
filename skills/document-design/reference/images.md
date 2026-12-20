# Images

Add images when they serve the document: a logo or mark, a cover illustration, icons, a diagram, a chart, or anything the user asks for. Don't pad a document with decoration the brief doesn't call for.

**Where images come from.** Follow the saved `image_source` unless the user asks for something else in this conversation. An explicit request wins for this document and doesn't change the saved preference.
- `generated`, or the user asks you to make an image: draw it with VectorCraft (below).
- `bring_your_own`: ask for the user's image files (absolute paths on this computer) and use those. If they have none, offer to draw one with VectorCraft; don't make images without their go-ahead.
- `stock`: stock photo search isn't available. Say so, then offer the user's own files or a drawn image.
- Not configured: ask whether to draw images or use their files, unless the request already says.

**Draw with VectorCraft.** This plugin bundles VectorCraft's MCP server: the `vectorcraft` tools for shapes, paths, text, paint, effects, Pathfinder, graphs and export. It runs without a window and may read and write only `image_folder` from `get_design_options`.
1. Plan each image: subject, composition, aspect ratio and colors. Start each image as its own document with `command_run` `file.new` and `width`/`height` in points matching its aspect ratio; otherwise the artboard is a full US Letter page. Use the document's palette hex values, and the user's recorded `color_terms` for any color words ([color-vocabulary.md](color-vocabulary.md)), so images match the design.
2. Build it with `draw_shape`, `draw_path`, `add_text`, `set_paint`, `transform`, `pathfinder` and `apply_effect`; use `create_graph` for charts, with only data the user supplied. `list_commands` finds every other command. New shapes get a black 1-pt outline unless you pass `stroke: "none"` or an explicit stroke. Give `add_text` the document's `font` (Noto Sans unless the design uses another), `size` and `color`, or convert finished lettering with the `type.createOutlines` command, so it looks the same in the PDF and in Word.
3. Look at it with `render_preview` and fix problems before using it.
4. `export` it as SVG into `image_folder` with a descriptive name, such as `<image_folder>/cover-illustration.svg`. Export PNG instead when the art depends on raster effects such as blurs. Keep each file's absolute path.

**Fall back to built-in image generation only for art styles.** When the user asks for a style vector drawing can't reasonably recreate (photorealism, painterly or watercolor textures, detailed realistic illustration and the like), use ChatGPT's built-in image generation for that image. Save the result as a PNG file, in `image_folder` when you can, and use its absolute path. Tell the user which images were drawn with VectorCraft and which were generated. If the VectorCraft tools are unavailable or fail, report that and ask before switching to built-in generation; never switch silently. Never present a generated image as a real photograph of real people, places or events.

**Place images.** Add one `image` block per image: absolute `path`, `alt` (what it shows, for readers who can't see it), optional `caption`, `width_pct` of the text column (default 100) and `align`. The design keeps its own copy of each file; to change an image, export it again and render a new revision with `design_document`. Check every page an image lands on with `get_page_preview`: an image can't break across pages, so one taller than the space left moves to the next page. Reduce `width_pct` if that leaves a large gap or the image overflows. Both Word modes include the images as pictures.
