// Test the real hook's async contract without a native player or changing system audio.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const slots = [];
let cursor = 0;
let dirty = false;
let effects = [];
const calls = [];
const errors = [];
const timers = new Map();
let timerId = 0;
const react = {
  useState(initial) {
    const slot = slots[cursor++] ?? (slots[cursor - 1] = { value: typeof initial === "function" ? initial() : initial });
    return [slot.value, (next) => {
      next = typeof next === "function" ? next(slot.value) : next;
      if (!Object.is(slot.value, next)) { slot.value = next; dirty = true; }
    }];
  },
  useRef(initial) { return slots[cursor++] ?? (slots[cursor - 1] = { current: initial }); },
  useEffect(callback, deps) {
    const i = cursor++;
    const old = slots[i];
    if (!old || deps.some((d, j) => !Object.is(d, old.deps[j]))) {
      slots[i] = { deps };
      effects.push(() => { old?.cleanup?.(); slots[i].cleanup = callback(); });
    }
  },
};
const exports = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL("../src/lib/useTransport.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports,
  require(name) {
    if (name === "react") return react;
    if (name === "./ipc") return {
      errorMessage: (e) => e.message,
      ipc: { mediaCommand: (command) => new Promise((resolve, reject) => calls.push({ command, resolve, reject })) },
    };
    throw new Error(name);
  },
  window: { setTimeout: (fn) => (timers.set(++timerId, fn), timerId), clearTimeout: (id) => timers.delete(id) },
});
let media = { status: "Paused", sourceApp: "player", title: "track" };
let controls;
function render() {
  for (let i = 0; i < 10; i++) {
    dirty = false;
    cursor = 0;
    controls = exports.useTransport(media, (error) => errors.push(error));
    const ready = effects;
    effects = [];
    ready.forEach((run) => run());
    if (!dirty) return;
  }
  throw new Error("hook did not settle");
}
async function tick() { for (let i = 0; i < 8; i++) await Promise.resolve(); render(); }
render();
controls.run("toggle");
render();
assert.equal(controls.playing, true, "feedback precedes native acknowledgement");
await tick();
assert.equal(calls[0].command, "play");
media = { ...media, status: "Playing" };
render();
calls[0].resolve();
await tick();
controls.run("toggle");
render();
assert.equal(controls.playing, false);
await tick();
assert.equal(calls[1].command, "pause");
calls[1].reject(new Error("player rejected command"));
await tick();
assert.equal(controls.playing, true, "a failed command restores the actual state");
assert.deepEqual(errors, ["player rejected command"]);
media = { ...media, status: "Paused" };
render();
controls.run("toggle");
controls.run("toggle");
await tick();
assert.equal(calls[2].command, "play");
assert.equal(calls.length, 3, "rapid clicks are serialized");
calls[2].resolve();
await tick();
assert.equal(calls[3].command, "pause");
calls[3].resolve();
await tick();
assert.equal(controls.playing, false);
console.log("transport: ok");
