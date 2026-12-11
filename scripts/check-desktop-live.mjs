// Explicit diagnostic build only (port 9333). Uses a disposable profile and restores the shell.
// Quit an existing WinGlass instance first; never points at the user's database.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const exe = resolve(process.argv[2] ?? 'src-tauri/target/debug/winglass.exe');
const profile = mkdtempSync(join(tmpdir(), 'winglass-desktop-'));
const roaming = join(profile, 'Roaming');
const local = join(profile, 'Local');
mkdirSync(roaming); mkdirSync(local);
const stateFile = join(roaming, 'winglass/taskbar_state.json');
const helper = fileURLToPath(new URL('./win-helper.ps1', import.meta.url));
const results = [];
const sockets = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 8000) {
  const end = Date.now() + timeout;
  let lastError;
  do { try { const value = await fn(); if (value) return value; } catch (error) { lastError = error; } await sleep(60); } while (Date.now() < end);
  throw new Error(`Timed out waiting for desktop state${lastError ? `: ${lastError.message}` : ''}`);
}
async function check(name, fn) {
  if (process.env.WINGLASS_CHECK_FILTER && !new RegExp(process.env.WINGLASS_CHECK_FILTER).test(name)) return;
  try { const detail = await fn(); results.push({ name, ok: true }); console.log(`PASS ${name}${detail ? `: ${JSON.stringify(detail)}` : ''}`); }
  catch (error) { results.push({ name, ok: false, error: String(error) }); console.error(`FAIL ${name}: ${error.stack}`); }
}
function taskbar() {
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', 'taskbar'], { encoding: 'utf8', windowsHide: true }));
}
async function targets() { return (await (await fetch('http://127.0.0.1:9333/json')).json()).filter(t => t.type === 'page'); }
async function page(label) {
  const target = await until(async () => (await targets()).find(t => t.url.includes(`window=${label}`)), 30000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(ws);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const reply = JSON.parse(data);
    if (pending.has(reply.id)) { pending.get(reply.id)(reply); pending.delete(reply.id); }
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
    pending.set(id, reply => { clearTimeout(timeout); reply.error ? reject(new Error(JSON.stringify(reply.error))) : resolve(reply.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.exception?.value ?? reply.exceptionDetails.text);
    return reply.result?.value;
  };
  const invoke = (cmd, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  await until(() => evaluate("!!document.querySelector('#root')?.firstChild"));
  return { evaluate, invoke, send };
}
let app, fixture, dock, fixtureCall;
let original;
try {
  assert(existsSync(exe), 'Diagnostic binary is missing');
  assert(!/winglass.exe/i.test(execFileSync('tasklist', ['/FI', 'IMAGENAME eq winglass.exe', '/NH'], { encoding: 'utf8', windowsHide: true })), 'Quit WinGlass before running desktop checks');
  original = taskbar();
  if (!original.visible) console.log('INFO Native taskbar initially hidden; recovery must make it reachable');
  app = spawn(exe, [], { env: { ...process.env, APPDATA: roaming, LOCALAPPDATA: local, WEBVIEW2_USER_DATA_FOLDER: join(local, 'WebView2') }, windowsHide: true, stdio: 'ignore' });
  dock = await page('dock');
  const patch = async values => {
    const settings = await dock.invoke('get_settings');
    await dock.invoke('update_settings', { settings: { ...settings, ...values } });
    await sleep(300);
  };
  const freshSettings = await dock.invoke('get_settings');
  if (!freshSettings.hasCompletedSetup) await until(async () => (await targets()).some(t => t.url.includes('window=setup')));
  await patch({ hasCompletedSetup: true, hideOnFullscreen: true, autoHideDock: false, gameMode: false });
  await dock.invoke('close_window', { label: 'setup' });
  await until(async () => !(await targets()).some(t => t.url.includes('window=setup')));

  await check('Clipboard panel animation, warm reuse and idle memory release', async () => {
    const coldStart = performance.now();
    await dock.invoke('open_window', { label: 'clipboard' });
    let clip = await page('clipboard');
    try { await until(() => clip.evaluate('getComputedStyle(document.querySelector("[role=dialog]")).opacity === "1" && document.querySelector("[role=dialog]").getAnimations().every(a => a.playState === "finished")')); }
    catch (error) {
      console.log('CLIPBOARD INITIAL', await clip.evaluate('JSON.stringify({focus:document.hasFocus(), opacity:getComputedStyle(document.querySelector("[role=dialog]")).opacity, animations:document.querySelector("[role=dialog]").getAnimations().map(a=>({state:a.playState,time:a.currentTime})), error:document.querySelector("[role=alert]")?.textContent})'), await dock.invoke('plugin:window|is_visible', {label:'clipboard'}));
      throw error;
    }
    const coldMs = Math.round(performance.now() - coldStart);
    const origin = await clip.evaluate('performance.timeOrigin');
    const warmMs = [];
    const frameGaps = [];
    for (let cycle = 0; cycle < 3; cycle++) {
      await clip.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}))');
      await until(async () => !(await dock.invoke('plugin:window|is_visible', { label: 'clipboard' })));
      await clip.evaluate(`window.__clipFrames = []; (() => {
        let previous, first;
        const frame = time => {
          first ??= time;
          if (previous !== undefined) window.__clipFrames.push(time - previous);
          previous = time;
          if (time - first < 240) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      })()`);
      const start = performance.now();
      await dock.invoke('open_window', { label: 'clipboard' });
      await until(() => clip.evaluate('getComputedStyle(document.querySelector("[role=dialog]")).opacity === "1"'));
      warmMs.push(Math.round(performance.now() - start));
      frameGaps.push(...await clip.evaluate('window.__clipFrames'));
      assert.equal(await clip.evaluate('performance.timeOrigin'), origin, 'Consecutive openings must reuse the same webview');
      assert.equal(await clip.evaluate('document.documentElement.dataset.closing'), undefined, 'A cached panel must not retain the generic exit state');
    }
    if (process.env.WINGLASS_CLIPBOARD_SCREENSHOT) {
      const shot = await clip.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(resolve(process.env.WINGLASS_CLIPBOARD_SCREENSHOT), Buffer.from(shot.data, 'base64'));
    }
    await clip.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}))');
    await until(async () => !(await dock.invoke('plugin:window|is_visible', { label: 'clipboard' })));
    await until(async () => !(await targets()).some(t => t.url.includes('window=clipboard')), 16000);
    await dock.invoke('open_window', { label: 'clipboard' });
    clip = await page('clipboard');
    try { await until(() => clip.evaluate('getComputedStyle(document.querySelector("[role=dialog]")).opacity === "1"')); }
    catch (error) {
      console.log('CLIPBOARD DIAGNOSTIC', await clip.evaluate('JSON.stringify({ready:document.readyState, focus:document.hasFocus(), opacity:getComputedStyle(document.querySelector("[role=dialog]")).opacity, animations:document.querySelector("[role=dialog]").getAnimations().map(a=>({state:a.playState,time:a.currentTime})), error:document.querySelector("[role=alert]")?.textContent})'), await dock.invoke('plugin:window|is_visible', {label:'clipboard'}));
      throw error;
    }
    assert.notEqual(await clip.evaluate('performance.timeOrigin'), origin, 'Idle expiry must destroy the webview');
    await clip.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}))');
    frameGaps.sort((a, b) => a - b);
    return { coldMs, warmMs, frameMedianMs: Math.round(frameGaps[Math.floor(frameGaps.length / 2)] * 10) / 10, frameP95Ms: Math.round(frameGaps[Math.floor(frameGaps.length * 0.95)] * 10) / 10, idleWebviewDestroyed: true };
  });

  await check('Fresh profile and hidden native taskbars', async () => {
    assert.equal(freshSettings.language, 'pt');
    assert.equal(freshSettings.taskbarMode, 'completely_hidden');
    assert.equal(taskbar().visible, false);
    assert(existsSync(stateFile));
  });
  await check('Native read APIs', async () => {
    const commands = ['list_apps', 'get_layout', 'get_dock_layout', 'get_providers', 'get_brightness', 'audio_state', 'get_audio_sessions', 'media_state', 'mic_state', 'top_processes', 'system_details', 'get_tray_icons', 'recent_files', 'virtual_desktops', 'bluetooth_devices', 'usb_drives', 'notification_history', 'get_secret_names', 'shelf_list'];
    for (const cmd of commands) {
      console.log(`INFO reading ${cmd}`);
      try { const result = await dock.invoke(cmd); assert.notEqual(result, undefined, cmd); }
      catch (error) {
        if (cmd === 'bluetooth_devices' && /Bluetooth discovery timed out/.test(error.message)) {
          console.log('INFO Bluetooth service did not answer; bounded error returned');
        } else throw new Error(`${cmd}: ${error.message}`);
      }
    }
    return { commands: commands.length };
  });
  await check('Notes and todo persistence', async () => {
    await dock.invoke('save_note', { id: 'regression', content: 'á漢字\nsecond line' });
    assert.equal(await dock.invoke('get_note', { id: 'regression' }), 'á漢字\nsecond line');
    const todos = await dock.invoke('add_todo', { list: 'regression', text: 'test task' });
    const todo = todos.find(t => t.text === 'test task');
    assert(todo);
    await dock.invoke('set_todo_done', { list: 'regression', id: todo.id, done: true });
    assert((await dock.invoke('list_todos', { list: 'regression' })).find(t => t.id === todo.id).done);
    await dock.invoke('delete_todo', { list: 'regression', id: todo.id });
    assert.equal((await dock.invoke('list_todos', { list: 'regression' })).length, 0);
  });
  await check('Search index, icons and path completion', async () => {
    const apps = await dock.invoke('search_installed_apps', { query: 'notepad' });
    assert(apps.length > 0);
    assert((await dock.invoke('get_app_icon', { key: apps[0].path }))?.startsWith('data:image/png'));
    const paths = await dock.invoke('complete_path', { query: '%WINDIR%\\sys' });
    assert(paths.length > 0);
    assert(paths.every(p => /^[a-z]:\\/i.test(p.path)));
  });
  await check('Invalid targets return errors', async () => {
    for (const [cmd, args] of [['launch_app', { path: 'https://example.com' }], ['activate_window', { hwnd: 0 }], ['open_path', { path: '\\\\server\\share' }], ['save_layout', { layout: {} }], ['power_action', { action: 'invalid' }], ['open_window', { label: 'invalid' }]]) {
      await assert.rejects(() => dock.invoke(cmd, args), undefined, cmd);
    }
  });
  await check('Right-clicking popup icons and Ctrl+P cannot open printing', async () => {
    const before = await dock.invoke('get_settings');
    await until(() => dock.evaluate("!!document.querySelector('[data-testid=volume-widget]')"));
    await dock.evaluate("document.querySelector('[data-testid=volume-widget]').click()");
    await until(() => dock.evaluate("!!document.querySelector('[data-testid=volume-popover]')"));
    const prevented = await dock.evaluate(`(() => {
      const icon = document.querySelector('[data-testid=volume-popover] svg');
      const event = new MouseEvent('contextmenu', {bubbles:true,cancelable:true});
      icon.dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    assert.equal(prevented, true, 'Popover stopPropagation must not leak the browser menu');
    const point = await dock.evaluate("(() => {const r=document.querySelector('[data-testid=volume-popover] svg').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
    await dock.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'right',buttons:2,clickCount:1,...point});
    await dock.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'right',buttons:0,clickCount:1,...point});
    await dock.evaluate("window.__printKeyPrevented=false;window.addEventListener('keydown',e=>{if(e.ctrlKey&&e.key.toLowerCase()==='p')window.__printKeyPrevented=e.defaultPrevented;},true)");
    await dock.send('Input.dispatchKeyEvent', {type:'rawKeyDown',modifiers:2,key:'p',code:'KeyP',windowsVirtualKeyCode:80});
    await dock.send('Input.dispatchKeyEvent', {type:'keyUp',modifiers:2,key:'p',code:'KeyP',windowsVirtualKeyCode:80});
    assert.equal(await dock.evaluate('window.__printKeyPrevented'), true);
    assert.equal((await dock.invoke('get_settings')).schema, before.schema, 'IPC must still answer after right-click/printing shortcut');
    await dock.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await dock.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until(() => dock.evaluate("!document.querySelector('[data-testid=volume-popover]')"));
    assert.equal(await dock.evaluate(`(() => {
      const field=document.createElement('input');document.body.append(field);
      const event=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});field.dispatchEvent(event);field.remove();
      return event.defaultPrevented;
    })()`), false, 'Text fields keep their editing menus');
  });
  await check('Every dock edge and size', async () => {
    for (const position of ['top', 'bottom', 'left', 'right']) for (const size of ['compact', 'medium', 'large']) {
      await patch({ position, size });
      assert.equal((await dock.invoke('get_dock_layout')).position, position);
      assert(await dock.evaluate("!!document.querySelector('.lb-pill')"));
    }
    await patch({ position: 'bottom', size: 'medium' });
  });
  await check('Settings, picker and all widget previews', async () => {
    for (const label of ['settings', 'picker', 'center']) {
      await dock.invoke('open_window', { label });
      const modal = await page(label);
      assert((await modal.evaluate('document.body.innerText')).length > 10);
      if (label === 'picker') {
        const count = await modal.evaluate("document.querySelectorAll('[data-widget-tile]').length");
        assert(count >= 40, `Only ${count} widget previews`);
        console.log(`INFO ${count} widget previews rendered`);
      }
      await dock.invoke('close_window', { label });
      await until(async () => !(await targets()).some(t => t.url.includes(`window=${label}`)));
    }
  });
  await check('Lazy toast creation and content', async () => {
    await dock.invoke('push_toast', { spec: { id: 'regression', title: 'Regression toast', subtitle: 'test', kind: 'system', durationMs: 1500 } });
    const toast = await page('toast');
    await until(async () => (await toast.evaluate('document.body.innerText')).includes('Regression toast'));
  });

  fixture = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./probe-desktop.ps1', import.meta.url))], { windowsHide: true });
  const lines = createInterface({ input: fixture.stdout });
  const queue = [], waiters = [];
  lines.on('line', line => waiters.length ? waiters.shift()(JSON.parse(line)) : queue.push(JSON.parse(line)));
  fixture.stderr.on('data', chunk => process.stderr.write(chunk));
  const nextLine = () => Promise.race([queue.length ? Promise.resolve(queue.shift()) : new Promise(resolve => waiters.push(resolve)), sleep(15000).then(() => { throw new Error('Native fixture timed out'); })]);
  const native = await nextLine();
  console.log(`INFO native fixture ${JSON.stringify(native)}`);
  fixtureCall = async args => { fixture.stdin.write(JSON.stringify(args) + '\n'); return nextLine(); };
  const clickApp = async id => {
    await dock.evaluate("if (!window.__probePointerInstalled) { window.__probePointerInstalled=true; document.addEventListener('pointermove', e => window.__probePointer={x:e.clientX,y:e.clientY},true); }");
    await until(async () => {
      const point = await dock.evaluate(`(async () => { const el=[...document.querySelectorAll('[data-app-id]')].find(el=>el.dataset.appId===${JSON.stringify(id)}); if(!el) return null; el.scrollIntoView({block:'nearest',inline:'nearest'}); const [o,s]=await Promise.all([window.__TAURI_INTERNALS__.invoke('plugin:window|inner_position',{label:'dock'}),window.__TAURI_INTERNALS__.invoke('plugin:window|inner_size',{label:'dock'})]); const r=el.getBoundingClientRect(),d=s.width/innerWidth; return {x:Math.round(o.x+(r.x+r.width/2)*d),y:Math.round(o.y+(r.y+r.height/2)*d)}; })()`);
      if (!point) return false;
      await fixtureCall({ action: 'move', ...point });
      await sleep(120);
      return dock.evaluate(`(() => { const p=window.__probePointer; return !!p && document.elementFromPoint(p.x,p.y)?.closest('[data-app-id]')?.dataset.appId === ${JSON.stringify(id)}; })()`);
    });
    await fixtureCall({ action: 'click' });
  };

  await check('Search popup follows a dock revealed by the Windows key', async () => {
    await patch({ autoHideDock: true, hideOnFullscreen: false });
    let cycles = 0;
    for (const position of ['bottom', 'top', 'left', 'right']) {
      for (const size of (position === 'bottom' || position === 'top' ? ['compact', 'medium', 'large'] : ['medium'])) {
        await patch({ position, size });
        await fixtureCall({ action: 'focus' });
        const away = await dock.evaluate('({x:Math.round(screen.width*devicePixelRatio/2),y:Math.round(screen.height*devicePixelRatio/2)})');
        await fixtureCall({ action: 'move', ...away });
        await until(() => dock.evaluate("document.documentElement.dataset.hidden === 'true'")).catch(async (error) => {
          const state = await dock.evaluate("({hidden: document.documentElement.dataset.hidden, active: document.activeElement?.tagName, focus: document.hasFocus()})");
          throw new Error(`${position}/${size} did not auto-hide: ${JSON.stringify(state)}`, { cause: error });
        });
        await dock.evaluate(`(() => {
          window.__popupSamples=[];
          const until=performance.now()+1800;
          const sample=t=>{
            const popup=document.querySelector('[data-testid=search-results]')?.closest('.lb-pop');
            const pill=document.querySelector('.lb-pill');
            if(popup&&pill){
              const a=pill.getBoundingClientRect(),b=popup.getBoundingClientRect();
              window.__popupSamples.push({t,opacity:Number(getComputedStyle(pill).opacity),gap:${JSON.stringify(position)}==='bottom'?a.top-b.bottom:${JSON.stringify(position)}==='top'?b.top-a.bottom:${JSON.stringify(position)}==='left'?b.left-a.right:a.left-b.right});
            }
            if(t<until) window.__popupFrame=requestAnimationFrame(sample);
          };
          window.__popupFrame=requestAnimationFrame(sample);
        })()`);
        await fixtureCall({ action: 'key', key: cycles++ % 2 ? 0x5C : 0x5B });
        await until(() => dock.evaluate("document.activeElement?.tagName === 'INPUT' && !!document.querySelector('[data-testid=search-results]') && document.documentElement.dataset.hidden === 'false'"));
        await sleep(700);
        const samples = await dock.evaluate('cancelAnimationFrame(window.__popupFrame); window.__popupSamples');
        const settled = samples.slice(-4);
        assert(settled.length === 4 && settled.every(s => s.opacity > 0.99 && s.gap >= 2), `${position}/${size}: popup overlaps dock: ${JSON.stringify(settled)}`);
        assert(samples.filter(s => s.opacity > 0.99).every(s => s.gap >= -3), `${position}/${size}: popup did not follow the reveal animation`);
        await fixtureCall({ action: 'key', key: 0x1B });
        await until(() => dock.evaluate("!document.querySelector('[data-testid=search-results]')"));
      }
    }
    await patch({ position: 'bottom', size: 'medium', autoHideDock: false, hideOnFullscreen: true });
    return { cycles, positions: 4, sizes: 3, keys: 'left/right Win', overlap: false };
  });
  await check('Native Windows panels stay blocked even with Search and Center disabled', async () => {
    await patch({ winKeySearch: false, winACenter: false, disabledModules: ['search'] });
    const chords = [
      [0x5B], [0x5C], [0x5B, 0x41], [0x5B, 0x45], [0x5B, 0x52],
      [0x5C, 0x53], [0x5B, 0x49], [0x5B, 0x58], [0x5B, 0x57],
      [0x5B, 9], [0x5B, 0x44], [0x11, 0x1B], [0x11, 0x10, 0x1B],
      [0x12, 0x1B], [0x12, 0x20],
    ];
    try {
      for (let cycle = 0; cycle < 3; cycle++) for (const keys of chords) {
        await fixtureCall({ action: 'focus' });
        const before = (await dock.invoke('switcher_state')).keyboard;
        console.log(`INFO blocking ${cycle + 1}: ${keys.map(k => k.toString(16)).join('+')}`);
        const result = await fixtureCall({ action: 'chord', keys });
        const after = (await dock.invoke('switcher_state')).keyboard;
        if (keys.some(k => k === 0x5B || k === 0x5C)) {
          assert(after.shellBlocked && after.winBlocked - before.winBlocked >= 2, `Windows-key hook missed ${JSON.stringify({cycle,keys,before,after,result})}`);
        }
        assert.deepEqual(result.leaked, [], `Native panel leaked for ${keys.map(k => k.toString(16)).join('+')}`);
        // The shell must stay closed; another already-open app may independently take focus.
        assert.equal(after.winEvents, after.winBlocked, 'Every Windows-key event must be consumed');
      }
    } finally { await patch({ winKeySearch: true, winACenter: true, disabledModules: [] }); }
    return { sequences: chords.length * 3, includesBothWinKeys: true };
  });

  await check('Explorer taskbar reappearance is suppressed on every monitor', async () => {
    const samples = [];
    for (let i = 0; i < 8; i++) {
      const result = await fixtureCall({ action: 'show-trays' });
      assert(result.trays.length > 0);
      assert(result.trays.every(t => t.hidden && t.hideMs < 350), JSON.stringify(result));
      samples.push(...result.trays.map(t => t.hideMs));
    }
    return { attempts: samples.length, maxHideMs: Math.max(...samples) };
  });
  await check('Actual dock clicks minimize and restore repeatedly', async () => {
    await patch({ autoHideDock: false });
    await dock.evaluate(`{
      window.__activationCalls = [];
      const fetch = window.fetch;
      window.fetch = (url, options) => {
        if (String(url).endsWith('/activate_window')) window.__activationCalls.push(JSON.parse(options.body));
        return fetch(url, options);
      };
    }`);
    await dock.evaluate("window.__probeClicks=[]; document.addEventListener('click', e => window.__probeClicks.push({app:e.target.closest('[data-app-id]')?.dataset.appId,tag:e.target.tagName}),true)");
    for (const animate of [false, true]) {
      await patch({ macosWindowAnimation: animate });
      for (let i = 0; i < 4; i++) {
        assert.equal((await fixtureCall({ action: 'focus' })).foreground, native.hwnd);
        const entry = await until(async () => (await dock.invoke('list_apps')).find(a => a.windows.some(w => w.hwnd === native.hwnd)));
        // The poll can still contain a stale list; wait until the DOM has the icon.
        const clickIcon = () => clickApp(entry.id);
        await sleep(180);
        await clickIcon();
        await until(async () => (await fixtureCall({ action: 'state' })).iconic).catch(async error => {
          console.log('INFO minimize failure', { animate, cycle: i + 1, native: await fixtureCall({action:'state'}), clicks: await dock.evaluate('window.__probeClicks'), activations: await dock.evaluate('window.__activationCalls'), app: JSON.stringify((await dock.invoke('list_apps')).find(a => a.id === entry.id)) });
          throw error;
        });
        await clickIcon();
        await until(async () => { const s = await fixtureCall({ action: 'state' }); return !s.iconic && s.foreground === native.hwnd; }).catch(async error => {
          console.log('INFO restore failure', { animate, cycle: i + 1, native: await fixtureCall({action:'state'}), clicks: await dock.evaluate('window.__probeClicks'), widgets: await dock.evaluate("[...document.querySelectorAll('[data-widget=apps]')].map(e=>e.innerText+' '+e.firstElementChild?.title)") });
          throw error;
        });
        await sleep(450);
      }
    }
    return { cycles: 8, animation: 'off/on' };
  });
  await check('App icons reorder only during deliberate drags', async () => {
    const entry = await until(async () => (await dock.invoke('list_apps')).find(a => a.windows.some(w => w.hwnd === native.hwnd)));
    const target = entry.id;
    const settings = await dock.invoke('get_settings');
    let origin;
    const move = ({ x, y }) => fixtureCall({ action: 'move', x: Math.round(origin.x + x * origin.scale), y: Math.round(origin.y + y * origin.scale) });
    const order = async () => (await dock.invoke('get_settings')).appOrder;
    const transforms = () => dock.evaluate("[...document.querySelectorAll('[data-app-id]')].map(el => el.style.translate).filter(Boolean)");
    try {
      await patch({ appOrder: [target], hideOnFullscreen: false, autoHideDock: false, position: 'bottom', macosWindowAnimation: false });
      assert.equal((await fixtureCall({ action: 'focus' })).foreground, native.hwnd);
      origin = await dock.evaluate(`(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        const position = await invoke('plugin:window|inner_position', {label:'dock'});
        const size = await invoke('plugin:window|inner_size', {label:'dock'});
        return { ...position, scale: size.width / innerWidth };
      })()`);
      await dock.evaluate(`{
        window.__appPointerEvents = [];
        const trace = ({ type, buttons, clientX, screenX, target }) => {
          if (type !== 'pointermove' || buttons & 1) window.__appPointerEvents.push({ type, clientX, screenX, id: target.closest?.('[data-app-id]')?.dataset.appId });
        };
        const events = ['pointerdown', 'pointermove', 'pointerup', 'click'];
        for (const event of events) document.addEventListener(event, trace, true);
        window.__restoreAppPointerProbe = () => {
          for (const event of events) document.removeEventListener(event, trace, true);
        };
      }`);
      const [first, second] = await until(() => dock.evaluate(`(() => {
        const buttons = [...document.querySelectorAll('[data-app-id]')];
        if (buttons.length < 2 || buttons[0].dataset.appId !== ${JSON.stringify(target)}) return null;
        buttons[0].scrollIntoView({block:'nearest', inline:'nearest'});
        return buttons.slice(0, 2).map(el => {
          const r = el.getBoundingClientRect();
          return { id: el.dataset.appId, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
      })()`));
      const { x, y } = first;
      const nearby = { x: x + 9, y };
      const next = { x: second.x, y: second.y };
      const across = { x: next.x + 4 * Math.sign(next.x - x), y: next.y };
      const away = { x, y: y - 80 };

      await move({ x, y });
      await fixtureCall({ action: 'press' });
      await move(nearby);
      assert.deepEqual(await transforms(), [], `Click jitter must leave the strip stationary. Pointer events: ${JSON.stringify(await dock.evaluate('window.__appPointerEvents'))}`);
      await fixtureCall({ action: 'release' });
      await until(async () => (await fixtureCall({ action: 'state' })).iconic).catch(async () => {
        assert.fail(`The click did not minimize the fixture. Pointer events: ${JSON.stringify(await dock.evaluate('window.__appPointerEvents'))}`);
      });
      assert.deepEqual(await order(), [target]);
      await clickApp(target);
      await until(async () => {
        const state = await fixtureCall({ action: 'state' });
        return !state.iconic && state.foreground === native.hwnd;
      });

      await move({ x, y });
      await fixtureCall({ action: 'press' });
      await move(away);
      await fixtureCall({ action: 'release' });
      await move(across);
      assert.deepEqual(await transforms(), [], 'Hover after release outside must not start a drag');
      assert.deepEqual(await order(), [target]);

      const startDrag = async () => {
        await move({ x, y });
        await fixtureCall({ action: 'press' });
        await move({ x: x + 14 * Math.sign(next.x - x), y });
        await move(across);
        await until(async () => (await transforms()).length > 0);
      };
      await startDrag();
      await dock.evaluate("window.dispatchEvent(new Event('blur'))");
      await fixtureCall({ action: 'release' });
      await until(async () => (await transforms()).length === 0);
      assert.deepEqual(await order(), [target], 'Lost focus must cancel the reorder');

      await startDrag();
      await fixtureCall({ action: 'release' });
      await until(async () => (await order()).slice(0, 2).join('|') === [second.id, target].join('|'));
      assert.equal((await fixtureCall({ action: 'state' })).iconic, false, 'Dragging must not minimize the app');
    } finally {
      await fixtureCall({ action: 'release' });
      await dock.evaluate('window.__restoreAppPointerProbe?.()');
      const { appOrder, hideOnFullscreen, position, autoHideDock, macosWindowAnimation } = settings;
      await patch({ appOrder, hideOnFullscreen, position, autoHideDock, macosWindowAnimation });
    }
    return { clickJitterPx: 9, releaseOutside: true, blur: true, deliberateDrop: true };
  });
  await check('Lone Windows key wakes and focuses Search from fullscreen', async () => {
    await patch({ autoHideDock: true });
    for (let i = 0; i < 6; i++) {
      const focused = await fixtureCall({ action: 'fullscreen' });
      assert.equal(focused.foreground, native.hwnd);
      await until(() => dock.evaluate("document.documentElement.dataset.hidden === 'true'"));
      await sleep(400);
      await fixtureCall({ action: 'key', key: i % 2 ? 0x5C : 0x5B });
      await until(() => dock.evaluate("document.activeElement?.tagName === 'INPUT' && !!document.querySelector('[data-testid=search-results]') && document.documentElement.dataset.hidden !== 'true'")).catch(async error => {
        console.log('INFO Windows-key failure', { cycle: i + 1, native: await fixtureCall({action:'state'}), keyboard: (await dock.invoke('switcher_state')).keyboard, web: await dock.evaluate("({hidden:document.documentElement.dataset.hidden,active:document.activeElement?.tagName,search:!!document.querySelector('[data-testid=search-results]')})") });
        throw error;
      });
      await fixtureCall({ action: 'type', text: '12345*2' });
      assert.equal(await dock.evaluate('document.activeElement.value'), '12345*2');
      await fixtureCall({ action: 'key', key: 0x1B });
      await until(() => dock.evaluate("!document.querySelector('[data-testid=search-results]')"));
    }
    return { cycles: 6, keys: 'left/right Win', typing: true };
  });
  await check('Auto-hide retracts and returns at the screen edge', async () => {
    await patch({ autoHideDock: true });
    // Leave fullscreen by focusing the dock through the keyboard, then dismiss the search.
    await fixtureCall({ action: 'key', key: 0x5B });
    await until(() => dock.evaluate("!!document.querySelector('[data-testid=search-results]')"));
    await fixtureCall({ action: 'key', key: 0x1B });
    const edge = await dock.evaluate('({x:Math.round((screenX+innerWidth/2)*devicePixelRatio),y:Math.round((screenY+innerHeight)*devicePixelRatio)-1})');
    await fixtureCall({ action: 'move', x: 10, y: 200 });
    await until(() => dock.evaluate("document.documentElement.dataset.hidden === 'true'"));
    await fixtureCall({ action: 'move', ...edge });
    await until(() => dock.evaluate("document.documentElement.dataset.hidden === 'false'"));
    await patch({ autoHideDock: false });
  });
  await check('Pinned icon starts an application and shows its running window', async () => {
    await patch({ autoHideDock: false });
    const target = join(process.env.WINDIR ?? 'C:\\Windows', 'System32', 'charmap.exe');
    assert(existsSync(target));
    const previousWindows = new Set((await dock.invoke('list_apps')).flatMap(a => a.windows.map(w => w.hwnd)));
    let opened = [];
    try {
      await dock.invoke('pin_app', { target, name: 'Character Map regression', iconKey: target });
      await clickApp(target);
      opened = await until(async () => {
        const app = (await dock.invoke('list_apps')).find(a => a.pinnedPath === target);
        return app?.windows.length ? app.windows : null;
      });
      assert(opened.length > 0);
    } finally {
      for (const window of opened.filter(w => !previousWindows.has(w.hwnd))) await dock.invoke('close_app_window', { hwnd: window.hwnd });
      await dock.invoke('unpin_app', { target });
    }
  });
  await check('Native Alt+Tab sessions', async () => {
    // Each native fixture owns its windows; finish the fullscreen fixture before switching probes.
    fixture.stdin.end('{"action":"quit"}\n');
    await until(() => fixture.exitCode !== null);
    fixture = null;
    const child = spawn(process.execPath, [fileURLToPath(new URL('./check-alt-tab-live.mjs', import.meta.url))], { windowsHide: true, stdio: 'inherit' });
    assert.equal(await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); }), 0);
  });
  await check('Emergency recovery restores taskbar and persists native mode', async () => {
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', 'hotkey'], { windowsHide: true });
    await until(async () => (await dock.invoke('get_settings')).taskbarMode === 'native');
    assert.equal(taskbar().visible, true);
    assert.equal(existsSync(stateFile), false);
    await dock.invoke('set_taskbar_mode', { mode: 'completely_hidden' });
  });
  await check('Guardian restores the shell after a forced exit', async () => {
    assert(existsSync(stateFile));
    app.kill();
    await until(() => !existsSync(stateFile));
    const restored = taskbar();
    assert.equal(restored.visible, true);
    assert.equal(restored.autoHide, original.autoHide);
  });
  await check('Relaunch persists data and graceful quit restores the shell', async () => {
    await sleep(1200);
    app = spawn(exe, [], { env: { ...process.env, APPDATA: roaming, LOCALAPPDATA: local, WEBVIEW2_USER_DATA_FOLDER: join(local, 'WebView2') }, windowsHide: true, stdio: 'ignore' });
    dock = await page('dock');
    assert.equal(await dock.invoke('get_note', { id: 'regression' }), 'á漢字\nsecond line');
    assert.equal((await dock.invoke('get_settings')).taskbarMode, 'completely_hidden');
    void dock.invoke('restore_taskbar_and_quit').catch(() => {});
    await until(() => app.exitCode !== null);
    assert.equal(existsSync(stateFile), false);
    const restored = taskbar();
    assert.equal(restored.visible, true);
    assert.equal(restored.autoHide, original.autoHide);
  });
} catch (error) {
  results.push({ name: 'Desktop harness', ok: false, error: String(error) });
  console.error(error.stack);
} finally {
  fixture?.stdin.end('{"action":"quit"}\n');
  sockets.forEach(ws => ws.close());
  if (app && app.exitCode === null) {
    try { execFileSync('taskkill', ['/PID', String(app.pid)], { windowsHide: true, stdio: 'ignore' }); } catch {}
    await sleep(3500);
    if (app.exitCode === null) app.kill();
  }
  await sleep(1500);
  if (original) await check('Final shell is visible with its original AppBar state', async () => {
    const restored = taskbar();
    assert.equal(restored.visible, true);
    assert.equal(restored.autoHide, original.autoHide);
  });
  for (let i = 0; i < 8; i++) {
    try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(500); }
  }
  await check('Disposable profile removed', () => assert(!existsSync(profile)));
}
console.log(`${results.filter(r => r.ok).length}/${results.length} desktop checks passed`);
if (results.some(r => !r.ok)) process.exitCode = 1;
