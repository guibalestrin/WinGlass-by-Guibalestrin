// Test the production executable with a disposable profile and restore the Windows taskbar.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
const exe = resolve(process.argv[2] ?? 'src-tauri/target/debug/winglass.exe');
const helper = fileURLToPath(new URL('./win-helper.ps1', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const exited = child => child.exitCode !== null || child.signalCode !== null;
function probe(action, pid = 0) {
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', action, '-ProcessId', String(pid)], { encoding: 'utf8', windowsHide: true }));
}
async function until(fn, timeout = 40000) {
  const end = Date.now() + timeout;
  do { if (await fn()) return; await sleep(100); } while (Date.now() < end);
  throw new Error('Startup check timed out');
}
assert(existsSync(exe), 'Build the executable first');
assert(!/winglass.exe/i.test(execFileSync('tasklist', ['/FI', 'IMAGENAME eq winglass.exe', '/NH'], { encoding: 'utf8', windowsHide: true })), 'Quit WinGlass before testing');
const original = probe('taskbar');
assert(original.visible, 'The native taskbar must be visible before this test');
const profile = mkdtempSync(join(tmpdir(), 'winglass-startup-'));
const roaming = join(profile, 'Roaming'), local = join(profile, 'Local');
mkdirSync(roaming); mkdirSync(local);
// A fullscreen app in the user's desktop must not legitimately hide this startup-test dock.
mkdirSync(join(roaming, 'winglass'));
const db = new DatabaseSync(join(roaming, 'winglass/winglass.db'));
db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
db.prepare('INSERT INTO kv VALUES (?, ?, ?)').run('settings', JSON.stringify({ schema: 8, hasCompletedSetup: true, hideOnFullscreen: false, autoHideDock: false, gameMode: false }), Date.now());
db.close();
const stateFile = join(roaming, 'winglass/taskbar_state.json');
const env = { ...process.env, APPDATA: roaming, LOCALAPPDATA: local, WEBVIEW2_USER_DATA_FOLDER: join(local, 'WebView2') };
delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
let app;
try {
  for (let cycle = 0; cycle < 3; cycle++) {
    app = spawn(exe, [], { env, cwd: join(process.env.WINDIR, 'System32'), windowsHide: true, stdio: 'ignore' });
    await until(() => exited(app) || existsSync(stateFile));
    assert(!exited(app), 'Normal startup must remain running');
    await until(() => probe('windows', app.pid).visible > 0, 8000);
    const ready = probe('windows', app.pid);
    assert(ready.visible > 0, 'Painted dock must be visible');
    assert.equal(ready.trayVisible, false, 'Native taskbar must be hidden once the dock is ready');
    const duplicate = spawn(exe, [], { env, windowsHide: true, stdio: 'ignore' });
    await until(() => exited(duplicate), 5000);
    assert.equal(duplicate.exitCode, 0);
    assert(existsSync(stateFile), 'Duplicate launch must not restore the active instance taskbar');
    console.log(`PASS Startup ${cycle + 1}: dock visible, native taskbar hidden, duplicate rejected`);
    app.kill();
    await until(() => exited(app) && !existsSync(stateFile));
    const after = probe('taskbar');
    assert.equal(after.visible, true);
    assert.equal(after.autoHide, original.autoHide);
    console.log(`PASS Recovery ${cycle + 1}: native taskbar restored after forced exit`);
    await sleep(1500);
  }
  assert.match(readFileSync(join(roaming, 'winglass/exit.log'), 'utf8'), /guardian:.*exit code 0x[1-9a-f][0-9a-f]*/i);
} finally {
  if (app && !exited(app)) { app.kill(); await sleep(4000); }
  for (let i = 0; i < 10; i++) {
    try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(500); }
  }
  assert(!existsSync(profile), 'Disposable profile must be removed');
}
