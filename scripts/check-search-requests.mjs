import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createSearchRequests } from "../src/lib/searchRequests.ts";

const requests = createSearchRequests();
let opens = 0;
// Native event arrives while fullscreen has unmounted the widget.
requests.request();
assert.equal(opens, 0);
let off = requests.subscribe(() => opens++);
assert.equal(opens, 1, "wake-up must deliver the request after Search remounts");
requests.request();
assert.equal(opens, 2, "visible Search must still receive repeated Win presses");
off();
requests.request();
requests.request();
off = requests.subscribe(() => opens++);
assert.equal(opens, 4, "preserve repeated requests during a hidden interval");
let duplicates = 0;
const offDuplicate = requests.subscribe(() => duplicates++);
requests.request();
assert.equal(opens, 5);
assert.equal(duplicates, 0, "a duplicate widget must not handle the same shortcut");
offDuplicate();
off();
off = requests.subscribe(() => opens++);
assert.equal(opens, 5, "remounting must not replay an already consumed request");
off();

// Exercise the real persistent hub listener: a native search event while hidden
// must reach the widget that subscribes only after fullscreen has cleared.
const pipeline = createSearchRequests();
const handlers = new Map();
const hub = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL("../src/engine/DataHub.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: hub,
  require(name) {
    if (name === "react") return { useSyncExternalStore() {} };
    if (name === "./EventBus") return { bus: { emit() {} } };
    if (name === "../lib/searchRequests") return { searchRequests: pipeline };
    if (name === "../lib/format") return { startTimeFormatted() {} };
    if (name === "../i18n") return { normalizeLang: (lang) => lang, setActiveLang() {} };
    if (name === "../lib/ipc") return {
      isExtraDock: false,
      ipc: {
        getSettings: async () => ({ language: "pt", position: "bottom" }),
        getProviders: async () => [],
        mediaState: async () => ({}),
      },
      subscribe(event, handler) { handlers.set(event, handler); return () => handlers.delete(event); },
    };
    throw new Error(name);
  },
  window: { location: { search: "?window=dock" } },
  document: { documentElement: { dataset: {} } },
  URLSearchParams,
});
const stop = hub.startHub();
handlers.get("dock:fullscreen")(true);
assert.equal(hub.getHub().fullscreen, true);
handlers.get("search:open")(null);
handlers.get("dock:fullscreen")(false);
assert.equal(hub.getHub().fullscreen, false);
let received = 0;
const offRemounted = pipeline.subscribe(() => received++);
assert.equal(received, 1, "the real hub must preserve Win while fullscreen has no Search listener");
handlers.get("search:open")(null);
assert.equal(received, 2);
offRemounted();
stop();
assert.equal(handlers.size, 0);
console.log("search requests: ok");
