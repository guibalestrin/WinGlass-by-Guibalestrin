// Exercise the actual debounced SearchWidget effect with deliberately late IPC replies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/widgets/SearchWidget.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('SearchWidget.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let effect;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes('ipc.searchInstalledApps(q)')) effect = node.arguments[0].getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert(effect, 'Debounced search effect was not found');
for (const query of ['notepad', 'C:\\Windows']) {
  let answer, scheduled;
  const state = { hits: [], paths: [], open: false, errors: [] };
  const reply = new Promise(resolve => { answer = resolve; });
  const context = {
    q: query, preview: false, seq: { current: 0 },
    window: { setTimeout: fn => { scheduled = fn; return 1; }, clearTimeout() {} },
    looksLikePath: q => q.startsWith('C:'),
    ipc: { searchInstalledApps: () => reply, completePath: () => reply, listApps: async () => [], getLayout: async () => [], clipboardList: async () => [] },
    setHits: v => state.hits = v, setPaths: v => state.paths = v,
    setOpen: v => state.open = v, setSelected() {}, setWindows() {}, setClips() {}, setHung() {},
    matchesWord: () => false, KILL_WORDS: [], getHub: () => ({}),
    setError: v => state.errors.push(v), errorMessage: String,
  };
  vm.createContext(context);
  vm.runInContext(ts.transpileModule(`var effect = ${effect};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const cleanup = context.effect();
  scheduled(); // Start a request, then clear the query before its answer arrives.
  cleanup();
  context.q = '';
  context.effect();
  answer([{ name: 'late answer', path: 'C:\\late.exe' }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.open, false, `${query}: a cleared search must stay closed`);
  assert.equal(state.hits.length, 0);
  assert.equal(state.paths.length, 0);
  assert.equal(state.errors.length, 0);
}
console.log('search races: late app/path replies after clearing the query ignored');
