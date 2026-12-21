import { useDesktopDrop } from "./IslandCards";
import { useEffect, useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { useI18n } from "../i18n";
import { PreviewContext } from "../lib/hooks";
import { errorMessage, ipc } from "../lib/ipc";
import { desktopCards, kinds, nextCardPosition, normalizeSymbols, readCard, removeCard, saveCard, type CardKind, type CardSize, type DesktopCard } from "../lib/desktopCards";
import { DesktopFace, colors, icons } from "./DesktopWidgets";

export function DesktopGallery(){
  const {t}=useI18n();
  const [kind,setKind]=useState<CardKind>("stocks"),[size,setSize]=useState<CardSize>("m");
  const [items,setItems]=useState(desktopCards),[editing,setEditing]=useState<string|null>(null);
  const [symbols,setSymbols]=useState("AAPL, NVDA, PETR4.SA"),[file,setFile]=useState<File|null>(null),[fileKey,setFileKey]=useState(0);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  useEffect(()=>{const refresh=()=>setItems(desktopCards());window.addEventListener("storage",refresh);window.addEventListener("desktop-cards",refresh);return()=>{window.removeEventListener("storage",refresh);window.removeEventListener("desktop-cards",refresh);};},[]);
  function choose(k:CardKind,card?:DesktopCard){
    setKind(k);setSize(card?.size??"m");setEditing(card?.id??null);setSymbols(card?.symbols.join(", ")??"AAPL, NVDA, PETR4.SA");setFile(null);setFileKey(n=>n+1);setError("");
  }
  useEffect(()=>{
    if(editing&&!items.some(c=>c.id===editing))setEditing(null);
  },[items,editing]);
  const current=editing?items.find(c=>c.id===editing):undefined;
  const draft:DesktopCard={id:editing??"preview",kind,size,symbols:normalizeSymbols(symbols),x:current?.x??0.03+0.24*(items.length%4),y:current?.y??0.06+0.25*(Math.floor(items.length/4)%4),photo:current?.photo};
  const {dragging,handlers}=useDesktopDrop(kind,size,p=>{if(!busy)void save(p);});
  async function save(point?:{x:number;y:number}){
    setError("");setBusy(true);let uploaded:string|undefined;
    try{
      if(kind==="stocks"&&!draft.symbols.length) throw new Error(t("desk.tickers"));
      if(kind==="photo"&&file){
        const ext=({"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"} as Record<string,string>)[file.type];
        if(!ext)throw new Error(t("frame.badType"));
        if(file.size>25*1024*1024)throw new Error(t("icon.tooLarge"));
        uploaded=await ipc.mediaFrameSave(new Uint8Array(await file.arrayBuffer()),ext,null);
      }
      const old=editing?readCard(editing):null;
      const next={...draft, id:editing??crypto.randomUUID(),x:old?.x??draft.x,y:old?.y??draft.y,...(point??(old?{}:nextCardPosition(size))),photo:uploaded??old?.photo};
      await saveCard(next);
      uploaded=undefined;
      if(old?.photo&&old.photo!==next.photo)await ipc.mediaFrameDelete(old.photo);
      choose(kind,next);
    }catch(err){setError(errorMessage(err));if(uploaded)await ipc.mediaFrameDelete(uploaded).catch(()=>{});}
    finally{setBusy(false);}
  }
  async function remove(card:DesktopCard){
    setBusy(true);setError("");
    try{await removeCard(card);if(card.id===editing)choose(kind);}
    catch(err){setError(errorMessage(err));}finally{setBusy(false);}
  }
  return <div className="dw-gallery">
    <nav aria-label={t("desk.gallery")}>{kinds.map(k=>{const Glyph=icons[k];return <button key={k} disabled={busy} aria-pressed={kind===k} onClick={()=>choose(k)}><Glyph size={16} color={colors[k]}/>{t(`desk.${k}`)}</button>;})}</nav>
    <div className="dw-stage">
      <div className="dw-caption"><b>{t(`desk.${kind}`)}</b><small>{t("desk.drag")}</small></div><div {...handlers} tabIndex={0} data-moving={dragging} className="dw-preview" aria-label={t("desk.sample")}><div style={{width:size==="s"?156:326,height:size==="l"?326:156}}><PreviewContext.Provider value={true}><DesktopFace key={kind} card={draft}/></PreviewContext.Provider></div></div>
      <div className="dw-toolbar">{(["s","m","l"] as const).map(v=><button key={v} disabled={busy} aria-pressed={size===v} onClick={()=>setSize(v)}>{t(`desk.size.${v}`)}</button>)}</div>
      {kind==="stocks"&&<label>{t("desk.symbols")}<input value={symbols} onChange={e=>setSymbols(e.target.value)}/></label>}
      {kind==="photo"&&<label>{t("desk.photo")}<input key={fileKey} type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={e=>setFile(e.target.files?.[0]??null)}/></label>}
      <div className="dw-actions"><button disabled={busy} onClick={()=>void save()}>{editing?<Check size={15}/>:<Plus size={15}/>} {t(editing?"common.save":"desk.add")}</button>{current&&<button className="dw-unpin" disabled={busy} onClick={()=>void remove(current)}><Trash2 size={14}/>{t("common.remove")}</button>}{editing&&<button disabled={busy} onClick={()=>choose(kind)}>{t("desk.new")}</button>}</div>
      {error&&<p role="alert">{error}</p>}
      {items.length>0&&<section className="dw-installed"><h3>{t("desk.installed")}</h3>{items.map(card=><div key={card.id}><button disabled={busy} onClick={()=>choose(card.kind,card)}>{t(`desk.${card.kind}`)}<span className="ms-3 lb-muted">{t(`desk.size.${card.size}`)}</span></button><button disabled={busy} aria-label={t("common.remove")} onClick={()=>void remove(card)}><Trash2 size={14}/>{t("common.remove")}</button></div>)}</section>}
    </div></div>;
}
