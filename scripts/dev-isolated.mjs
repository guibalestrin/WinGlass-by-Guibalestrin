// `npm run dev:isolated`: `tauri dev` with its own %APPDATA% (.dev-data/), so a dev run never opens the real
// winglass.db. Needed when launched from a sandboxed shell (Claude Desktop is MSIX): its per-file copy-on-write of
// %APPDATA% paired a db with a WAL from another moment and corrupted the database (2026-12-02).
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const appData = fileURLToPath(new URL("../.dev-data/", import.meta.url));
mkdirSync(appData, { recursive: true });
console.log(`[dev-isolated] APPDATA=${appData}`);
const cli = fileURLToPath(new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
// A desktop app or PowerShell opened before Rust was installed keeps the old PATH.
const env = { ...process.env, APPDATA: appData };
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
env[pathKey] = [join(homedir(), ".cargo", "bin"), env[pathKey] ?? ""].join(delimiter);
const child = spawn(process.execPath, [cli, "dev", ...process.argv.slice(2)], {
  stdio: "inherit",
  shell: false,
  env,
});
child.on("error", (error) => {
  console.error(`[dev-isolated] ${error.message}`);
  process.exitCode = 1;
});
child.on("exit", (code) => process.exit(code ?? 1));
