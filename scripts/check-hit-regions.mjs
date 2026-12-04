// Exercise the actual interaction bookkeeping with a delayed native bridge and browser events.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/hitRegions.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const frames = [];
const events = new Map();
const calls = [];
let now = 0;
let heartbeat;
class Input {}
const exports = {};
vm.runInNewContext(compiled, {
  exports,
  require: (name) => {
    if (name === "react") return { useEffect() {} };
    if (name === "./ipc") return {
      ipc: { setHitRegions: (...args) => new Promise((resolve, reject) => calls.push({ args, resolve, reject })) },
    };
    throw new Error(`unexpected import: ${name}`);
  },
  performance: { now: () => now },
  requestAnimationFrame: (callback) => (frames.push(callback), frames.length),
  ResizeObserver: class { observe() {} disconnect() {} },
  HTMLInputElement: Input,
  HTMLTextAreaElement: Input,
  document: { activeElement: null, hasFocus: () => false, documentElement: { dataset: {} } },
  window: {
    innerWidth: 1200,
    setInterval: (callback) => { heartbeat = callback; },
    addEventListener: (name, callback) => events.set(name, callback),
  },
});
const flush = async () => {
  for (const frame of frames.splice(0)) frame();
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const first = exports.pushCapture();
await flush();
assert.equal(calls.length, 1);
assert.equal(calls[0].args[1], true);
first();
await flush();
assert.equal(calls.length, 1, "only one native request may be in flight");
calls[0].resolve();
await flush();
await flush();
assert.equal(calls.length, 2);
assert.equal(calls[1].args[1], false, "release queued during a pending request must reach native code last");
calls[1].resolve();
await flush();

const stale = exports.pushCapture();
events.get("blur")();
const current = exports.pushCapture();
stale();
await flush();
assert.equal(calls.at(-1).args[1], true, "old cleanup cannot release a new capture after blur");
calls.at(-1).resolve();
await flush();
current();
current();
await flush();
assert.equal(calls.at(-1).args[1], false);
calls.at(-1).resolve();
await flush();

const before = calls.length;
now = 1000;
heartbeat();
await flush();
assert.equal(calls.length, before + 1, "unchanged regions must renew the native input lease");
calls.at(-1).reject(new Error("temporary bridge failure"));
await flush();
heartbeat();
await flush();
assert.equal(calls.length, before + 2, "a failed heartbeat must be retried");
calls.at(-1).resolve();
await flush();
exports.pushCapture();
events.get("pagehide")();
await flush();
assert.equal(calls.at(-1).args[1], false);
console.log("hit regions: ok");
