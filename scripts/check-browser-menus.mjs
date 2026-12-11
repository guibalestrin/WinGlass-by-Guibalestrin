// Exercise App's real event handlers, including the capture phase needed by portals.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let effect;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes('addEventListener("contextmenu"')) effect = node.arguments[0].getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert(effect, 'Global browser-menu guard must exist');
const handlers = new Map();
const context = {
  kind: 'dock', document: { documentElement: { dataset: {} } },
  ipc: { overlayReady: async () => {} },
  window: {
    addEventListener(type, fn, capture) { assert.equal(capture, true, `${type} must run before popovers stop propagation`); handlers.set(type, fn); },
    removeEventListener(type, fn, capture) { assert.equal(capture, true); assert.equal(fn, handlers.get(type)); handlers.delete(type); },
  },
};
vm.createContext(context);
vm.runInContext(ts.transpileModule(`var effect = ${effect};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
const cleanup = context.effect();
const event = fields => ({ prevented: false, preventDefault() { this.prevented = true; }, ...fields });
for (const editable of [false, true]) {
  const e = event({ target: { closest: () => editable ? {} : null } });
  handlers.get('contextmenu')(e);
  assert.equal(e.prevented, !editable, 'Block browser menus on icons/popovers; keep native text editing');
}
for (const [key, ctrlKey, metaKey, blocked] of [['p',true,false,true],['P',true,false,true],['p',false,true,true],['p',false,false,false],['c',true,false,false],['Escape',false,false,false]]) {
  const e = event({ key, ctrlKey, metaKey });
  handlers.get('keydown')(e);
  assert.equal(e.prevented, blocked, `key=${key}, ctrl=${ctrlKey}, meta=${metaKey}`);
}
cleanup();
assert.equal(handlers.size, 0);
console.log('browser menus: captured on icons/popovers, printing shortcut blocked, text editing preserved');
