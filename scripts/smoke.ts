// End-to-end check of a built plugin folder: launch its server exactly as
// mcp.json describes, then design, export, preview and save a real document.
// Uses temporary data and output folders; the user's own files are untouched.
//
//   <plugin>/runtime/node build/smoke.mjs <plugin>
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import proposal from "../examples/proposal.json" with { type: "json" };

const plugin = resolve(process.argv[2] ?? ".");
const server = (JSON.parse(await readFile(join(plugin, "mcp.json"), "utf8")) as { mcpServers: Record<string, { command: string; args: string[]; cwd: string }> }).mcpServers.doculizer!;
const expand = (value: string) => value.replaceAll("${PLUGIN_ROOT}", plugin);
const temp = await mkdtemp(join(tmpdir(), "doculizer-smoke-")), output = join(temp, "Saved");
const transport = new StdioClientTransport({
  command: expand(server.command), args: server.args.map(expand), cwd: expand(server.cwd), stderr: "pipe",
  env: { ...process.env as Record<string, string>, DATA_DIR: join(temp, "data"), DOCULIZER_OUTPUT_DIR: output },
});
let log = "";
transport.stderr?.on("data", (chunk: Buffer) => { log += chunk.toString(); });
const client = new Client({ name: "doculizer-smoke", version: "1.0.0" });
const started = Date.now(), step = (name: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s  ${name}`);
async function call(name: string, args: Record<string, unknown> = {}) {
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 240000 });
  if (reply.isError) throw new Error(`${name} failed: ${JSON.stringify(reply.content)}`);
  return reply as typeof reply & { structuredContent: Record<string, any> };
}
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }

try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  check(tools.length === 10 && tools.includes("save_files"), `unexpected tools: ${tools}`);
  step(`connected; ${tools.length} tools`);
  check((await call("get_preferences")).structuredContent.status === "not_configured", "fresh data dir should be unconfigured");
  const options = (await call("get_design_options")).structuredContent;
  check(options.fonts.includes("Noto Sans"), `bundled Noto Sans not found; fonts: ${options.fonts}`);
  step("design options: Noto Sans available");
  const designed = await call("design_document", { document: proposal });
  const key = designed.structuredContent.document_key as string;
  check(designed.structuredContent.page_count === 2, "proposal should be two pages");
  check((designed.content as { type: string }[]).some((c) => c.type === "image"), "design should return a preview image");
  step("designed 2-page proposal with Typst");
  const visual = (await call("export_docx", { document_key: key, mode: "visual" })).structuredContent.export;
  check(/All 2 pages checked/.test(visual.verification), visual.verification);
  step(`visual Word export: ${visual.verification}`);
  await call("export_docx", { document_key: key, mode: "editable" });
  step("editable Word export");
  const saved = (await call("save_files", { document_key: key, files: ["pdf", "docx_visual", "docx_editable"] })).structuredContent.saved as { file: string; path: string }[];
  for (const { path } of saved) check(path.startsWith(output) && (await stat(path)).size > 1000, `bad saved file ${path}`);
  const again = (await call("save_files", { document_key: key, files: ["pdf"] })).structuredContent.saved[0].path as string;
  check(again !== saved[0]!.path && again.includes("(2)"), `second save should not overwrite: ${again}`);
  step(`saved: ${saved.map((s) => s.path).join(", ")}`);
  const shown = await call("show_document", { document_key: key });
  const previews = (shown._meta as Record<string, string[]>)["doculizer/previews"]!;
  check(previews.length === 2 && previews.every((p) => p.startsWith("data:image/png;base64,")), "preview card needs two inline pages");
  step(`preview card: ${previews.length} pages, ${Math.round(previews.join("").length / 1024)} KiB`);
  await call("record_color_term", { term: "bright", meaning: "pastel" });
  const preferences = { version: 1, image_source: "bring_your_own", brightness: "soft", background: { kind: "white" }, output: "both" };
  await call("save_preferences", { preferences });
  check((await call("get_preferences")).structuredContent.status === "configured", "preferences should persist");
  step("preferences and color vocabulary saved");
  console.log("SMOKE TEST PASSED");
} catch (error) {
  console.error(`SMOKE TEST FAILED: ${error instanceof Error ? error.message : error}\n--- server log ---\n${log}`);
  process.exitCode = 1;
} finally {
  await client.close();
  await rm(temp, { recursive: true, force: true });
}
