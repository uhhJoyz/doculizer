import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, type Config } from "../src/config.js";
import { documentSchema } from "../src/model.js";

export const sample = () => documentSchema.parse({ title: "Project brief", blocks: [{ type: "paragraph", text: "Hello, café 世界 👋" }] });
export async function testConfig(extra: Partial<Config> = {}): Promise<Config> {
  return { ...config({ ALLOW_ANONYMOUS_LOCAL: "true", TYPST_BIN: process.env.TYPST_BIN, WORDCRAFT_BIN: process.env.WORDCRAFT_BIN }), dataDir: await mkdtemp(join(tmpdir(), "doculizer-test-")), downloadSecret: "test-signing-secret-32-characters-long", ...extra };
}
