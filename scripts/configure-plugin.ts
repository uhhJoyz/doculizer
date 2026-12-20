import { readFile, writeFile } from "node:fs/promises";

const [address, appId] = process.argv.slice(2);
if (!address) throw new Error("Usage: npm run configure-plugin -- https://your-domain.example/mcp [plugin_asdk_app_ID]");
const url = new URL(address);
if (url.protocol !== "https:" || url.pathname !== "/mcp" || url.search || url.hash || url.username || url.password) throw new Error("Supply your real HTTPS /mcp endpoint without credentials, query or fragment");
if (appId && !/^plugin_asdk_app_[a-zA-Z0-9_]+$/.test(appId)) throw new Error("Expected the technical plugin_asdk_app_… ID from ChatGPT, not its display name");
const mcp = JSON.parse(await readFile("mcp.json", "utf8"));
mcp.mcpServers.doculizer.url = url.href;
await writeFile("mcp.json", JSON.stringify(mcp, null, 2) + "\n");
for (const skill of ["document-design", "setup"]) {
  const path = `skills/${skill}/agents/openai.yaml`;
  const yaml = await readFile(path, "utf8");
  await writeFile(path, yaml.replace(/      url: .*/, `      url: ${JSON.stringify(url.href)}`));
}
if (appId) {
  await writeFile(".app.json", JSON.stringify({ apps: { doculizer: { id: appId } } }, null, 2) + "\n");
  const manifest = JSON.parse(await readFile("plugin.json", "utf8"));
  manifest.extensions["com.openai"].apps = "./.app.json";
  await writeFile("plugin.json", JSON.stringify(manifest, null, 2) + "\n");
}
console.log(`Configured Doculizer's remote endpoint: ${url.href}. No credentials were written to the package.`);
