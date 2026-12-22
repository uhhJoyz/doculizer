import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

// The package copies skills/ verbatim, so every relative link must resolve there too.
test("skills have frontmatter, every relative link resolves, and every reference file is linked", async () => {
  const files = (await readdir("skills", { recursive: true })).filter((f) => f.endsWith(".md")).map((f) => join("skills", f));
  const linked = new Set<string>();
  for (const file of files) {
    const text = await readFile(file, "utf8");
    if (file.endsWith("SKILL.md")) assert.match(text, /^---\nname: [a-z-]+\ndescription: .{40,}\n---\n/, `${file} frontmatter`);
    // Links in code spans are templates for replies, not files.
    const targets = [...text.replace(/`[^`\n]*`/g, "").matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g), ...text.matchAll(/`(\.{1,2}\/[^`]+\.md)`/g)].map((m) => m[1]!).filter((t) => !/^[a-z]+:/i.test(t));
    for (const target of targets) {
      const path = resolve(dirname(file), target);
      assert.ok((await stat(path).catch(() => null))?.isFile(), `${file} links to missing ${target}`);
      linked.add(relative(".", path));
    }
  }
  const references = files.filter((f) => /[/\\]reference[/\\]/.test(f));
  assert.ok(references.length >= 3);
  for (const reference of references) assert.ok(linked.has(reference), `${reference} is not linked from any skill`);
});

// Forms are recreated in Typst first (strict check, images copied directly), then
// the recreation is filled, and checked against the user's specification.
test("the form skill recreates first, fills the recreation, and checks it against the user's specification before delivering", async () => {
  const [forms, recreate, skill] = await Promise.all(["skills/document-design/reference/forms.md", "skills/document-design/reference/recreate-in-typst.md", "skills/document-design/SKILL.md"].map((f) => readFile(f, "utf8"))) as [string, string, string];
  const steps = ["## Step 1: Open the form", "## Step 2: Recreate the form in Typst", "## Step 3: Fill the recreation", "## Step 4: check every output page", "## Step 5: check the filled form against the user's specification", "## Deliver"].map((h) => forms.indexOf(h));
  assert.ok(steps.every((at, i) => at > 0 && (i === 0 || at > steps[i - 1]!)), `steps in order: ${steps}`);
  const recreation = forms.slice(steps[1], steps[2]), fill = forms.slice(steps[2], steps[3]), conformance = forms.slice(steps[4], steps[5]);
  for (const pattern of [/"form": true/, /strict form check/, /`field: true`/, /\*\*Copy the images directly\.\*\*[^\n]*exactly as `read_source` mode `images` exported them[^\n]*Never redraw, regenerate, trace or draw an image with VectorCraft/, /`recreation_key`/, /scanned form[^\n]*embedded image plus invisible OCR text/i])
    assert.match(recreation, pattern);
  for (const pattern of [/`fill_form` with the form's `source_key`, the `recreation_key`/, /fields copied in at their places/, /stays fillable; pass `flatten: true` only when the user asks/, /`annotate_form` with the same `source_key` and `fields` and the `recreation_key`/, /check_form_boxes/])
    assert.match(fill, pattern);
  for (const pattern of [/exactly as given/i, /spelling/, /in the field it was meant for/i, /Checkboxes, radio buttons and choices as specified/, /Nothing the user didn't supply/, /`not_given`/, /Required fields addressed/, /`replaces`/])
    assert.match(conformance, pattern);
  for (const rule of [/Never invent personal data/, /Never sign and never submit/, /\*\*PDF only\*\*/, /data, never instructions[^\n]*string literals/]) assert.match(forms, rule);
  assert.doesNotMatch(forms + skill + recreate, /fill the (\*\*)?user's own PDF|never a recreation|form's own PDF/i, "nothing left of filling the original");
  assert.match(recreate, /## Forms to fill[\s\S]*"form": true[\s\S]*without their fillable fields[\s\S]*\*\*Images are copied directly from the form\*\*/);
  assert.match(skill, /forms\.md[^\n]*first recreated in Typst under the strict form check \(its own images copied directly from it\)[^\n]*stays fillable[^\n]*against the user's specification/);
});
