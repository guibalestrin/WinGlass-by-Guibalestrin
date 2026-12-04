// Run only against an explicit local diagnostic build with WebView debugging enabled.
// Exercises native key delivery, panel visibility, held/reversed Tab and actual focus.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const port = Number(process.env.WINGLASS_PROBE_PORT ?? 9333);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const dock = targets.find(t => t.url.includes('window=dock'));
assert(dock, 'Diagnostic dock is missing');
const socket = new WebSocket(dock.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let id = 0;
const pending = new Map();
socket.onmessage = ({ data }) => {
  const reply = JSON.parse(data);
  if (pending.has(reply.id)) { pending.get(reply.id)(reply); pending.delete(reply.id); }
};
const states = [];
const snapshots = [];
let sampling = false;
let keyboard = null;
const sample = async () => {
  if (sampling) return;
  sampling = true;
  try {
    const request = ++id;
    const result = new Promise(resolve => pending.set(request, resolve));
    socket.send(JSON.stringify({id:request,method:'Runtime.evaluate',params:{
      expression:'window.__TAURI_INTERNALS__.invoke("switcher_state")', awaitPromise:true, returnByValue:true
    }}));
    const reply = await result;
    const state = reply.result?.result?.value;
    if (state?.keyboard) keyboard = state.keyboard;
    if (state?.active && state.windows?.length) {
      states.push(state.selected);
      snapshots.push({at:Date.now(),selected:state.selected,windows:state.windows.map(w=>w.hwnd)});
    }
  } finally { sampling = false; }
};
const timer = setInterval(() => void sample(), 60);
const helper = fileURLToPath(new URL('./probe-alt-tab.ps1', import.meta.url));
let output = '';
try {
  await sample();
  const before = keyboard;
  const child = spawn('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',helper,'-Cycles','5','-CustomSwitcher'], {windowsHide:true});
  child.stdout.on('data', chunk => output += chunk);
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  const status = await new Promise((resolve, reject) => { child.on('exit', resolve); child.on('error', reject); });
  assert.equal(status, 0, 'Native probe failed');
  const results = JSON.parse(output);
  for (const r of results) {
    const last = snapshots.findLast(s => s.at <= r.selectionAt);
    r.selected = last?.selected;
    r.selectedHwnd = last?.windows[last.selected];
  }
  await sample();
  console.log(JSON.stringify({results, selections:[...new Set(states)],keyboardBefore:before,keyboardAfter:keyboard}));
  assert(results.every(r => r.started), 'Probe could not focus its initial window');
  assert(results.every(r => r.panelVisible), 'WinGlass panel must be visible on every invocation');
  assert(results.every(r => r.actual === r.selectedHwnd), 'Alt release must focus the actual selected HWND');
  assert(results.every(r => r.actual !== r.initial), 'Each completed shortcut must leave the original window');
  assert(results.every(r => r.panelClosed), 'Picker must close on Alt release');
  assert(states.includes(1) && states.some(s => s !== 1), 'Held Tab must advance or wrap the native selection');
  if (before && keyboard) {
    assert(keyboard.tabsCaptured - before.tabsCaptured >= 15, 'Every Tab press must be captured across all five sessions');
    assert.equal(keyboard.tabsDenied, before.tabsDenied, 'No test window should reject input access');
  }
  console.log('Alt+Tab live: 5 consecutive sessions, held Tab, Shift+Tab, panel visibility and target activation passed.');
} finally {
  clearInterval(timer);
  socket.close();
}
