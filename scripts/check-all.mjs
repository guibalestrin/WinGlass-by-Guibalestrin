// Run the existing pure checks without launching the desktop app or touching user data.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const checks = ["ambient", "lyrics", "browser-menus", "calc", "clipboard", "dock-apps", "desktop-cards", "glass", "recipes", "search", "search-requests", "search-races", "hit-regions", "transport"];
for (const check of checks) {
  const script = fileURLToPath(new URL(`check-${check}.mjs`, import.meta.url));
  const result = spawnSync(process.execPath, [script], { stdio: "inherit", shell: false });
  if (result.error) console.error(result.error.message);
  if (result.error || result.status !== 0) process.exit(result.status ?? 1);
}
console.log(`${checks.length} checks passed.`);
