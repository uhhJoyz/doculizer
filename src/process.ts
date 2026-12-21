import { spawn } from "node:child_process";

export class ToolError extends Error {}
export async function run(binary: string, args: string[], cwd: string, timeoutMs = 60000, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return (await execute(binary, args, cwd, timeoutMs, env)).stdout;
}
// run(), also returning what the program printed on stderr (its warnings) and its
// exit code; codes lists the exit codes that count as success (qpdf exits 3 when
// it succeeded with warnings).
export async function execute(binary: string, args: string[], cwd: string, timeoutMs = 60000, env: NodeJS.ProcessEnv = process.env, codes = [0]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    // Passwords reach a program only through a file the call writes for it: a
    // WORDCRAFT_PASSWORD the user's environment happens to hold is never passed on.
    const inherited = Object.fromEntries(Object.entries(env).filter(([name]) => !/^wordcraft_password$/i.test(name)));
    const proc = spawn(binary, args, { cwd, shell: false, env: { ...inherited, WORDCRAFT_NO_PREFS: "1", WORDCRAFT_REGION: "en-GB" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", exceeded = false, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, timeoutMs);
    proc.stdout.on("data", (b: Buffer) => {
      if (stdout.length + b.length > 2_000_000) { exceeded = true; proc.kill("SIGKILL"); } else stdout += b.toString();
    });
    proc.stderr.on("data", (b: Buffer) => { if (stderr.length < 32000) stderr += b.toString(); });
    proc.on("error", (e) => { clearTimeout(timer); reject(new ToolError(`Cannot execute ${binary}: ${e.message}. Install the CLI or configure its binary path.`)); });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new ToolError(`${binary} exceeded the ${timeoutMs}ms time limit`));
      else if (exceeded) reject(new ToolError(`${binary} output exceeded its safety limit`));
      else if (code === null || !codes.includes(code)) reject(Object.assign(new ToolError(`${binary} failed (exit ${code}): ${stderr.slice(0, 4000)}`), { stderr, code }));
      else resolve({ stdout, stderr, code });
    });
  });
}
// Typst downloads @preview packages over HTTPS, through the proxy its environment
// names. Its subprocesses get a proxy at a closed local port, no proxy exceptions
// and none of the user's TYPST_* settings (package folders, root, features), so
// nothing they compile can download anything or find packages outside Doculizer's.
export const BLOCKED_PROXY = "http://127.0.0.1:9";
export function offlineEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => !/^(typst_.*|(https?|all|no)_proxy)$/i.test(name));
  return { ...Object.fromEntries(kept), ...Object.fromEntries(["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"].map((name) => [name, BLOCKED_PROXY])) };
}
export class Gate {
  private active = 0;
  constructor(private readonly max: number) {}
  async use<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) throw new ToolError("The document renderer is busy; retry shortly.");
    this.active++;
    try { return await fn(); } finally { this.active--; }
  }
}
