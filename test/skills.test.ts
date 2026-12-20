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
