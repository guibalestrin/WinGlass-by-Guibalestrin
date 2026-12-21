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
