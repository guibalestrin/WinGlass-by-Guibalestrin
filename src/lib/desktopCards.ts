import { invoke } from "@tauri-apps/api/core";
export const kinds = ["stocks", "photo", "clock", "weather", "calendar", "notes", "music", "pomodoro", "stopwatch", "cpu", "ram", "disk", "network", "battery"] as const;
export type CardKind = typeof kinds[number];
export type CardSize = "s" | "m" | "l";
export interface DesktopCard {
  id: string; kind: CardKind; size: CardSize; x: number; y: number; symbols: string[]; photo?: string;
}
export const CARD_PREFIX = "winglass.desktop.card.";
export function readCard(id: string): DesktopCard | null {
  try {
    const c = JSON.parse(localStorage.getItem(CARD_PREFIX + id) ?? "null");
    return c?.id === id && kinds.includes(c.kind) && ["s","m","l"].includes(c.size) && Array.isArray(c.symbols) ? c : null;
  } catch { return null; }
}
export function desktopCards(): DesktopCard[] {
  return Object.keys(localStorage).filter(k => k.startsWith(CARD_PREFIX)).map(k => readCard(k.slice(CARD_PREFIX.length))).filter((c): c is DesktopCard => !!c);
}
export const placeCard = (card: DesktopCard, remove = false) => invoke<void>("desktop_card", {
  id: card.id, size: card.size, x: card.x, y: card.y, remove, photo:remove ? card.photo??null : null, motion:false, preview:null,
});
export async function saveCard(card: DesktopCard) {
  const previous = localStorage.getItem(CARD_PREFIX + card.id);
  localStorage.setItem(CARD_PREFIX + card.id, JSON.stringify(card));
  try { await placeCard(card); }
  catch (error) {
    if (previous) localStorage.setItem(CARD_PREFIX + card.id, previous);
    else localStorage.removeItem(CARD_PREFIX + card.id);
    throw error;
  }
  window.dispatchEvent(new Event("desktop-cards"));
}
export async function removeCard(card: DesktopCard) {
  // The invoking webview may be destroyed before its IPC promise resolves.
  const key=CARD_PREFIX+card.id;
  const previous=localStorage.getItem(key);
  localStorage.removeItem(key);
  window.dispatchEvent(new Event("desktop-cards"));
  try { await placeCard(card,true); }
  catch(error) {
    if(previous && !localStorage.getItem(key))localStorage.setItem(key,previous);
    window.dispatchEvent(new Event("desktop-cards"));
    throw error;
  }
}
export function normalizeSymbols(input: string) {
  return [...new Set(input.toUpperCase().split(/[,\s]+/).filter(v => /^[A-Z0-9.^=-]{1,18}$/.test(v)))].slice(0, 6);
}

/** Scan in logical desktop pixels. The native host stores fractions of usable travel. */
export function nextCardPosition(size:CardSize) {
  const width=screen.availWidth, height=screen.availHeight;
  const dims=(value:CardSize)=>({w:value==="s"?156:326,h:value==="l"?326:156});
  const {w,h}=dims(size);
  const existing=desktopCards().map(c=>{
    const d=dims(c.size);
    return {...d,x:c.x*(width-d.w),y:c.y*(height-d.h)};
  });
  // Keep the top centre free for the island, and leave room for the dock on any edge.
  for(let y=96;y+h<=height-94;y+=170){
    for(let x=104;x+w<=width-94;x+=170){
      if(existing.every(c=>x+w+10<=c.x||x>=c.x+c.w+10||y+h+10<=c.y||y>=c.y+c.h+10))
        return {x:x/(width-w),y:y/(height-h)};
    }
  }
  const n=existing.length%12;
  return {x:.08+n*.045,y:.14+n*.045};
}

export type CardPoint = Pick<DesktopCard,"x"|"y">;
export const clampUnit=(n:number)=>Math.min(1,Math.max(0,n));
export function dropPoint(size:CardSize, screenX:number, screenY:number):CardPoint {
  const area=screen as Screen & {availLeft?:number;availTop?:number};
  const axis=(v:number,length:number,side:number)=>clampUnit((v-side/2)/Math.max(1,length-side));
  return {x:axis(screenX-(area.availLeft??0),area.availWidth,size==="s"?156:326),
          y:axis(screenY-(area.availTop??0),area.availHeight,size==="l"?326:156)};
}

// Coalesce pointer events. Only one native frame can be outstanding and the last
// frame is drained before a drop, cancel or delete. Temporary frames never persist.
export function cardMotion(id:string,size:CardSize,preview:CardKind|null=null) {
  let queued:CardPoint|null=null, frame=0, closed=false, created=!preview;
  let pending:Promise<void>|null=null;
  function dispatch(){
    frame=0;
    if(closed||pending||!queued)return;
    const point=queued;
    queued=null;
    pending=invoke<void>("desktop_card",{id,size,...point,preview,motion:created,remove:false,photo:null})
      .then(()=>{created=true;})
      .catch(()=>{closed=true;})
      .finally(()=>{
        pending=null;
        if(queued&&!closed)frame=requestAnimationFrame(dispatch);
      });
  }
  return {
    move(point:CardPoint){
      if(closed)return;
      queued=point;
      if(!frame&&!pending)frame=requestAnimationFrame(dispatch);
    },
    async stop(){
      closed=true;
      cancelAnimationFrame(frame);
      await pending;
      if(preview&&created){
        await invoke<void>("desktop_card",{id,size,x:0,y:0,preview,motion:false,remove:true,photo:null});
      }
    }
  };
}
