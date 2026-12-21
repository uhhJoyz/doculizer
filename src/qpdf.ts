// qpdf, bundled: unlocking PDFs with the user's password, protecting, optimizing,
// checking and repairing them. A password reaches qpdf only through a file in
// the job folder that only this user can read (0600), written right before the
// run and deleted right after it: never on a command line other processes can
// read, and never in results, errors, logs, records or file names. Passwords
// are used as given: never guessed, tried in variants or cracked.
import { z } from "zod";
import { execute, ToolError } from "./process.js";
import { withSecrets } from "./files.js";

// AES-256 (revision 6) uses at most 127 bytes of the UTF-8 password; one line,
// because qpdf reads a password file's first line and an argument file per line.
export const passwordSchema = z.string().min(1, "A password can't be empty.")
  .refine((p) => !/[\u0000-\u001f\u007f]/.test(p), "A password can't contain line breaks or other control characters.")
  .refine((p) => Buffer.byteLength(p) <= 127, "A password may be at most 127 bytes of UTF-8 (AES-256's limit).");
export const permissionsSchema = z.object({
  print: z.enum(["none", "low", "full"]).default("full").describe("Printing: none, low resolution only, or full"),
  modify: z.boolean().default(true).describe("Changing the content (other than the kinds below)"),
  extract: z.boolean().default(true).describe("Copying text and graphics out of the file"),
  annotate: z.boolean().default(true).describe("Adding comments and other annotations"),
  form: z.boolean().default(true).describe("Filling in form fields"),
  assemble: z.boolean().default(true).describe("Inserting, deleting and rotating pages"),
}).strict();
export type Permissions = z.infer<typeof permissionsSchema>;
export const ALL_ALLOWED: Permissions = { print: "full", modify: true, extract: true, annotate: true, form: true, assemble: true };
// A PDF's encryption as qpdf reports it, without the passwords it can recover.
export interface Encryption { revision: number; method: string; supplied: "user" | "owner" | null; permissions: Permissions }
// qpdf rejected the password (or a password is needed and none was given).
export class WrongPassword extends ToolError {}
export class QpdfMissing extends ToolError {}

export class Qpdf {
  constructor(private readonly binary: string, private readonly timeoutMs: number) {}
  // One run in dir, files named relative to it. Secret files (a password, an
  // argument file) are written privately first; secret(i) is the i-th one's
  // name. passwords are scrubbed from any error. Exit 3 is success with warnings.
  private async run(dir: string, args: (secret: (i: number) => string) => string[], secrets: string[] = [], codes = [0, 3], passwords = secrets) {
    try {
      return await withSecrets(dir, secrets, (names) => execute(this.binary, args((i) => names[i]!), dir, this.timeoutMs, process.env, codes));
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      if (/^Cannot execute/.test(e.message)) throw new QpdfMissing("qpdf, which Doculizer bundles for protected and damaged PDFs, can't run here. Reinstall the plugin.");
      // qpdf never prints a password; scrub anyway so no error can carry one.
      const stderr = scrub((e as { stderr?: string }).stderr ?? e.message, passwords);
      if (/invalid password/i.test(stderr)) throw new WrongPassword("The password is not correct for this file.");
      throw Object.assign(new ToolError(`qpdf: ${stderr.trim().split(/\r?\n/).slice(0, 12).join("\n").slice(0, 2000)}`), { stderr, code: (e as { code?: number }).code });
    }
  }
  // Encryption details, or null for a file that isn't encrypted. Throws
  // WrongPassword when the file needs a password that wasn't given or is wrong.
  async encryption(dir: string, file: string, password?: string): Promise<Encryption | null> {
    const { stdout } = await this.run(dir, (s) => [...password ? [`--password-file=${s(0)}`] : [], "--show-encryption", file], password ? [password] : []);
    if (/File is not encrypted/.test(stdout)) return null;
    // qpdf shows the encryption parameters even when the password doesn't open the file.
    if (/Incorrect password supplied/.test(stdout)) throw new WrongPassword("The password is not correct for this file.");
    // Only these lines are read; "User password = …" (which qpdf prints when it
    // can recover it) is never kept.
    const line = (label: string) => new RegExp(`^${label}: (allowed|not allowed)$`, "m").exec(stdout)?.[1] === "allowed";
    const supplied = /^Supplied password is (user|owner) password$/m.exec(stdout)?.[1] as "user" | "owner" | undefined;
    return {
      revision: Number(/^R = (\d+)$/m.exec(stdout)?.[1] ?? 0), method: /^file encryption method: (\S+)$/m.exec(stdout)?.[1] ?? "unknown", supplied: supplied ?? null,
      permissions: {
        print: line("print high resolution") ? "full" : line("print low resolution") ? "low" : "none",
        modify: line("modify other"), extract: line("extract for any purpose"), annotate: line("modify annotations"), form: line("modify forms"), assemble: line("modify document assembly"),
      },
    };
  }
  // An unencrypted copy, opened with the password (or none, for a file that only restricts changes).
  async decrypt(dir: string, input: string, output: string, password?: string) {
    await this.run(dir, (s) => [...password ? [`--password-file=${s(0)}`] : [], "--decrypt", input, output], password ? [password] : []);
  }
  // An AES-256 encrypted copy. Both passwords and every permission go through a
  // private argument file (qpdf's @file, one argument per line).
  async encrypt(dir: string, input: string, output: string, user: string, owner: string, permissions: Permissions) {
    const yn = (allowed: boolean) => allowed ? "y" : "n";
    const lines = ["--encrypt", `--user-password=${user}`, `--owner-password=${owner}`, "--bits=256", `--print=${permissions.print}`, `--modify-other=${yn(permissions.modify)}`,
      `--extract=${yn(permissions.extract)}`, `--annotate=${yn(permissions.annotate)}`, `--form=${yn(permissions.form)}`, `--assemble=${yn(permissions.assemble)}`, "--"];
    await this.run(dir, (s) => [input, `@${s(0)}`, output], [lines.join("\n")], [0], [user, owner]);
  }
  // qpdf --check: its exit code (0 fine, 3 warnings, 2 errors) and report.
  async check(dir: string, file: string) {
    const { stdout, stderr, code } = await this.run(dir, () => ["--check", file], [], [0, 2, 3]);
    return { code, output: `${stdout}\n${stderr}` };
  }
  // Rewrite a file: qpdf reads damaged files by reconstructing them, and options
  // such as --linearize change how the copy is written.
  async rewrite(dir: string, input: string, output: string, options: string[] = []) {
    const { stderr, code } = await this.run(dir, () => [...options, input, output]);
    return { warnings: code === 3, stderr };
  }
}
const scrub = (text: string, passwords: string[]) => passwords.filter((p) => p.length > 0).reduce((t, p) => t.split(p).join("•••"), text);
