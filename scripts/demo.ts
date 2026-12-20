import { readFile, mkdir, copyFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { config } from "../src/config.js";
import { DocumentService } from "../src/service.js";

const cfg = config({ ...process.env, ALLOW_ANONYMOUS_LOCAL: process.env.ALLOW_ANONYMOUS_LOCAL ?? "true" });
const service = new DocumentService(cfg);
await service.init();
const input = JSON.parse(await readFile(resolve(process.argv[2] ?? "examples/proposal.json"), "utf8"));
const { record, documentKey } = await service.design(input);
const output = resolve("output"); await mkdir(output, { recursive: true });
for (const mode of ["visual", "editable"] as const) {
  const { info } = await service.export(documentKey, mode);
  await copyFile(join(service.store.dir(record.id), info.file), join(output, info.file));
  console.log(`${mode}: ${info.page_count} pages. ${info.verification}`);
}
for (const name of ["document.pdf", "document.typ", "document.json"]) await copyFile(join(service.store.dir(record.id), name), join(output, name));
const current = await service.store.authorize(documentKey);
await writeFile(join(output, "verification.json"), JSON.stringify(Object.values(current.exports), null, 2));
console.log(`Demo files: ${output}`);
