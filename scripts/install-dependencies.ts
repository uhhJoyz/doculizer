// The installers' dependency step, bundled into every plugin folder as
// scripts/install-dependencies.mjs: download and verify the third-party components
// its dependencies.txt pins (see dependencies.ts) for this computer, keeping the
// downloads in the given folder.
//
//   <node> scripts/install-dependencies.mjs <plugin folder> <download folder>
import { resolve } from "node:path";
import { installDependencies } from "./dependencies.js";

const [root, cache] = process.argv.slice(2);
if (!root || !cache) throw new Error("Usage: install-dependencies.mjs <plugin folder> <download folder>");
await installDependencies(resolve(root), `${process.platform}-${process.arch}`, resolve(cache));
