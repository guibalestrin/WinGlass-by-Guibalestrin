import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/lib/clipboardHistory.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const context = { exports: {} };
vm.runInNewContext(compiled, context);
const { filterClips } = context.exports;
const items = [
  { id: 1, kind: 'text', text: 'Projeto WinGlass', pinned: false, at: 1 },
  { id: 2, kind: 'image', text: '', pinned: true, at: 3 },
  { id: 3, kind: 'text', text: 'Outro texto', pinned: true, at: 2 },
];
const ids = (query, filter) => Array.from(filterClips(items, query, filter), item => item.id);
assert.deepEqual(ids('', 'all'), [2, 3, 1]);
assert.deepEqual(ids('  WINGLASS ', 'all'), [1]);
assert.deepEqual(ids('', 'text'), [3, 1]);
assert.deepEqual(ids('', 'image'), [2]);
assert.deepEqual(ids('', 'pinned'), [2, 3]);
assert.deepEqual(ids('outro', 'pinned'), [3]);
assert.deepEqual(ids('missing', 'all'), []);
assert.deepEqual(items.map(item => item.id), [1, 2, 3], 'Filtering must not reorder the shared history');
console.log('clipboard: search, filters, pinning and chronological order passed');

const motionSource = fs.readFileSync(new URL('../src/lib/clipboardMotion.ts', import.meta.url), 'utf8');
const motionContext = { exports: {} };
vm.runInNewContext(ts.transpileModule(motionSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, motionContext);
const animations = [];
let hidden = 0;
let reduced = false;
const panel = { animate(frames, options) {
  let finish, cancel;
  const finished = new Promise((resolve, reject) => { finish = resolve; cancel = () => reject(Error('cancelled')); });
  const animation = { frames, options, finished, cancel, finish };
  animations.push(animation);
  return animation;
} };
const motion = motionContext.exports.clipboardMotion(panel, async () => { hidden++; }, () => reduced);
let opened = motion.show();
assert.equal(animations.at(-1).options.duration, 180);
animations.at(-1).finish();
assert.equal(await opened, true);
const closing = motion.close();
assert.equal(animations.at(-1).options.duration, 100);
opened = motion.show(); // Reopening during the exit must cancel the pending hide.
await closing;
assert.equal(hidden, 0);
animations.at(-1).finish();
assert.equal(await opened, true);
const closed = motion.close();
await motion.close(); // Duplicate blur / Escape must not schedule a second close.
animations.at(-1).finish();
await closed;
assert.equal(hidden, 1);
reduced = true;
opened = motion.show();
assert.equal(animations.at(-1).options.duration, 0);
motion.dispose();
assert.equal(await opened, false);
console.log('clipboard motion: cancellation, reopening, duplicate close and reduced motion passed');
