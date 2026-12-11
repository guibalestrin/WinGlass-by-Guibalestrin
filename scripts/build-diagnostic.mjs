// Preserve the whole window definition: Tauri replaces arrays rather than merging their items.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const config = JSON.parse(fs.readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
for (const window of config.app.windows) {
  window.additionalBrowserArgs = `${window.additionalBrowserArgs ?? ''} --remote-debugging-port=9333 --remote-allow-origins=*`;
}
const build = spawnSync('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml'], {
  stdio: 'inherit', shell: false,
  env: { ...process.env, TAURI_CONFIG: JSON.stringify({ app: { windows: config.app.windows } }) },
});
if (build.error) console.error(build.error.message);
process.exitCode = build.status ?? 1;
