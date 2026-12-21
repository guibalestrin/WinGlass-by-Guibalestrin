// Logical desktop placement without opening Explorer windows.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/lib/desktopCards.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
for (const [width,height] of [[1366,768],[1920,1080],[1280,720]]) {
  const stored = {};
  const localStorage = Object.create({ getItem(key){return this[key] ?? null;} });
  vm.runInNewContext(code,{exports:stored,require:()=>({}),screen:{availWidth:width,availHeight:height},localStorage});
  const placed = [];
  for (const size of ["s","m","s","l","m","s"]) {
    const point = stored.nextCardPosition(size);
    const w = size==="s"?156:326, h = size==="l"?326:156;
    const x = Math.round(point.x*(width-w)), y = Math.round(point.y*(height-h));
    assert(x>=94 && y>=94 && x+w<=width-94 && y+h<=height-94);
    assert(placed.every(c=>x+w<=c.x || x>=c.x+c.w || y+h<=c.y || y>=c.y+c.h));
    const id = String(placed.length);
    localStorage[stored.CARD_PREFIX+id] = JSON.stringify({...point,id,size,kind:"clock",symbols:[]});
    placed.push({x,y,w,h});
  }
}
console.log("desktop cards: mixed sizes, free placement and dock clearance passed");

// The native command can close the caller synchronously. Reopening the app
// must never restore a deleted card, even if that webview cannot run callbacks.
{
  const api = {}, calls = [], frames = new Map();
  let nextFrame = 0, fail = false, resolveMove;
  const card = { id:"widget-1", kind:"clock", size:"s", x:.2, y:.3, symbols:[] };
  const localStorage = Object.create({
    getItem(key){ return this[key] ?? null; },
    setItem(key,value){ this[key] = value; },
    removeItem(key){ delete this[key]; }
  });
  async function invoke(name,args) {
    assert.equal(name,"desktop_card");
    calls.push(args);
    if (args.remove && !args.preview) {
      assert.equal(api.readCard(card.id),null);
      if (fail) throw Error("Explorer unavailable");
    }
    if (args.motion) await new Promise(resolve=>{ resolveMove = resolve; });
  }
  vm.runInNewContext(code,{
    exports:api,require:()=>({invoke}),localStorage,window:{dispatchEvent(){}},Event,
    requestAnimationFrame(cb){frames.set(++nextFrame,cb);return nextFrame;},
    cancelAnimationFrame(token){frames.delete(token);}
  });
  const tick = () => {
    const batch = [...frames.values()];
    frames.clear();
    batch.forEach(cb=>cb());
  };
  await api.saveCard(card);
  const motion = api.cardMotion(card.id,card.size);
  motion.move({x:.4,y:.5});
  motion.move({x:.6,y:.8});
  assert.equal(frames.size,1);
  tick();
  assert.equal(calls.at(-1).x,.6);
  motion.move({x:.9,y:.9});
  assert.equal(frames.size,0);
  const stopped = motion.stop();
  resolveMove();
  await stopped;
  tick();
  assert.equal(calls.length,2);
  assert.equal(api.readCard(card.id).x,.2);
  const ghost = api.cardMotion("preview-1",card.size,card.kind);
  ghost.move({x:.3,y:.7});
  tick();
  await ghost.stop();
  assert.equal(calls.at(-2).preview,"clock");
  assert.equal(calls.at(-2).motion,false);
  assert.equal(calls.at(-1).remove,true);
  assert.equal(calls.at(-1).id,"preview-1");
  fail = true;
  await assert.rejects(api.removeCard(card),/Explorer unavailable/);
  assert.equal(api.readCard(card.id).id,card.id);
  fail = false;
  await api.removeCard(card);
  assert.equal(api.desktopCards().length,0);
  console.log("desktop cards: transient drag, preview cleanup, removal and recovery passed");
}
