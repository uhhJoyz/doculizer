# Typography and visual style

Read this before choosing the fonts, the corner style or inverted callouts of a `design_document` design, and before a revision that changes its look.

## Fonts

`get_design_options` `fonts` lists the fonts bundled with Doculizer, each with its `category`, the `roles` it suits, its `faces` and its `character`. Nothing needs installing: the PDF uses them and the editable Word file embeds them, so both look the same on any computer. Choose from them. `other_fonts` are installed on this computer or built into Typst; a Word file shows them only where they are installed, so use one only when the user names it or a recreation needs it, and say so.

Choose a font for each role, by the size it is set at:

- `typography.font`, the body text (paragraphs, lists, tables, callouts, captions): a family whose `roles` include `body`, readable at 9–12 pt. Never a display or handwriting face.
- `typography.heading_fonts`: `title`, `h1`, `h2` and `h3`. A level left out takes the one above it: `h1` the body font, `h2` `h1`, `h3` `h2`, and `title` `h1`. So set `h1` alone to give the title and every heading one face, and set `h3` back to the body font where small headings need a text face.
  - `title` (2.5 times the body size) is the most expressive choice: a display face (DM Serif Display, Abril Fatface, Bebas Neue, Oswald) or the heading face. Caveat (handwriting) only for an informal card, note or invitation.
  - `h1` (1.65 times) and `h2` (1.3 times): the heading face, usually the same for both. Display faces work at `h1` when they suit the tone; Abril Fatface and Bebas Neue never go below it.
  - `h3` (1.1 times, close to body size): a text face, usually the body font. Never a display face; they fall apart at small sizes.
- Headings in a family without a bold face (no `bold` in `faces`: DM Serif Display, Abril Fatface, Bebas Neue) stay at its regular weight. That is intended: those faces are heavy already.

Pair them with restraint:

- One family for the body and one for headings, at most; the title may add a third. One family for everything, varied by size and weight, is often best (a report all in Source Serif 4, a guide all in Lato).
- Contrast, not conflict: a serif body with sans headings (Source Serif 4 and Montserrat, Lora and Poppins, Merriweather and Fira Sans), or a sans body with serif or slab headings (Lato and Zilla Slab, Atkinson Hyperlegible and Arvo). Never two similar serifs or two similar sans together.
- Match the document's purpose and tone:

| Document | Body | Headings | Title |
| --- | --- | --- | --- |
| Business report, proposal | Source Serif 4 | Montserrat | Montserrat |
| Technical documentation, data-heavy pages | Fira Sans or IBM Plex Serif | Fira Sans or IBM Plex Mono | the headings' face |
| Formal letter, academic, legal | EB Garamond or Source Serif 4 | the body's family | the body's family |
| Essay, story, menu, hospitality | Lora or Spectral | the body's family | DM Serif Display |
| Newsletter, brochure | Merriweather or Lato | Zilla Slab or Montserrat | Arvo or Oswald |
| Friendly guide, children, community | Lato or Poppins | Poppins | Poppins |
| Health care, accessibility, instructions for anyone | Atkinson Hyperlegible, `size_pt` 12 or more | Atkinson Hyperlegible | Atkinson Hyperlegible |
| Poster, flyer, event | Lato or Fira Sans | Oswald | Bebas Neue or Abril Fatface |
| Invitation, card | EB Garamond or Lora | the body's family | Caveat or DM Serif Display |
| Magazine, cultural program | Spectral | DM Serif Display for `h1`, Spectral for `h2` and `h3` | DM Serif Display |

- Fonts the user names win, and so do saved defaults they gave. Name the fonts you chose in one short line of the reply.
- Noto Sans covers the most languages. For Greek, Cyrillic or other scripts, check the preview: a family without those letters falls back to another font for them.
- Lettering inside images is drawn in VectorCraft's own fonts: see [images.md](images.md).

## Inverted callouts

A callout with `inverted: true` turns the page's lightness around: on a light page a dark block (the palette's primary color) with light text, on a dark page a light block with dark text. It is the strongest emphasis a design has. Use it without hesitation for the point the reader must not miss: a safety warning or hard rule ("Nothing to eat after midnight"), a deadline, the decision or the one number that matters, the call to action, the takeaway of a section.

- Keep it short: an optional `title` and one to three sentences.
- Keep its force: about one per page or section, never two in a row, never for routine tips (use a regular callout) or long passages.
- Its spans keep its own text color (span `color` is ignored inside it); links stay underlined. Bold and italic still work.

## One cohesive visual style

Decide the document's visual language once, at the start, and apply it to every element. Change it only when the user explicitly asks.

- **Corners.** `corners: "rounded"` gives callouts, tables and placed images 8-pt rounded corners (and dividers round ends); `"square"`, the default, keeps them all square. Decide from the images and the tone: art that hinges on rounded edges (soft icons, rounded rectangles, pill shapes, friendly illustration) means rounded; crisp, geometric, technical or formal art means square. Then draw every image to match ([images.md](images.md)): rounded corners, round joins and round caps in a rounded design; square corners and miter joins in a square one. Never mix them: no rounded art in a square design, no sharp boxes in a rounded one. The user's own images decide it too: rounded photos or icons call for rounded corners.
- **The same choices everywhere:** one illustration style and stroke weight, the palette's colors in the same jobs throughout (primary for headings and inverted callouts, accent for highlights), and each heading level in its one font.
- **Revisions keep it.** Keep `corners`, the fonts and the illustration style in every revision unless the user asks to change them; an image added later matches the ones already there.
- Word draws callout and table corners square (it has no rounded cells); pictures keep their rounded corners. Mention this only if the user asks how the Word file looks or the corners matter to them.
