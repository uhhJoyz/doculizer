import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, type Config } from "../src/config.js";
import { documentSchema } from "../src/model.js";

export const sample = () => documentSchema.parse({ title: "Project brief", blocks: [{ type: "paragraph", text: "Hello, café 世界 👋" }] });
export async function testConfig(extra: Partial<Config> = {}): Promise<Config> {
  // Saved deliverables land inside the temporary data directory, created on first save.
  const dataDir = await mkdtemp(join(tmpdir(), "doculizer-test-"));
  // qpdf and OCR data come only from the package build (integration tests set
  // them); unit tests never fall back to a qpdf installed on the machine.
  const env = { TYPST_BIN: process.env.TYPST_BIN, WORDCRAFT_BIN: process.env.WORDCRAFT_BIN, DOCULIZER_TYPST_PACKAGES: process.env.DOCULIZER_TYPST_PACKAGES, QPDF_BIN: process.env.QPDF_BIN ?? "/nonexistent/qpdf", DOCULIZER_TESSDATA: process.env.DOCULIZER_TESSDATA };
  return { ...config(env), dataDir, imageDir: join(dataDir, "images"), outputDir: join(dataDir, "Saved"), ...extra };
}
