import assert from "node:assert/strict";
import { parseLyrics, lyricAt } from "../src/lib/lyrics.ts";

const lines = parseLyrics("[ar:Test]\n[00:03.2][00:07.000]Again\r\n[00:01.04]First\n[00:05.5]");
assert.deepEqual([0, 1040, 3199, 3200, 5900, 7010, 1200].map(ms => lyricAt(lines, ms)),
  ["", "First", "First", "Again", "", "Again", "First"]);
assert.deepEqual(parseLyrics("plain lyrics\n[00:99]invalid"), []);
console.log("lyrics: ok");
