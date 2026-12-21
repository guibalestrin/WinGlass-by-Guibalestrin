import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { BatteryCharging, CalendarDays, ChartNoAxesCombined, Clock3, CloudSun, Cpu, Disc3, Trash2, X, Globe2, HardDrive, Image as Photo, MemoryStick, Music2, Pause, Play, StickyNote, Timer, Watch, Wifi } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { useI18n } from "../i18n";
import { PreviewContext, useSettings, useLocalState, useMedia, useNow, usePreview, useProvider, useTelemetry } from "../lib/hooks";
import { formatBytesPerSecond, formatTime } from "../lib/format";
import { useTransport } from "../lib/useTransport";
import { errorMessage, subscribe } from "../lib/ipc";
import { CARD_PREFIX, cardMotion, clampUnit, kinds, readCard, removeCard, saveCard, placeCard, type CardKind, type DesktopCard } from "../lib/desktopCards";
import { PomodoroWidget, StopwatchWidget } from "../widgets/UtilityWidgets";
import { conditionKey, weatherIcon } from "../widgets/WeatherWidget";
import type { CalendarData, WeatherData } from "../types/winglass";

export const icons = { stocks: ChartNoAxesCombined, photo: Photo, clock: Clock3, weather: CloudSun, calendar: CalendarDays, notes: StickyNote, music: Disc3, pomodoro: Timer, stopwatch: Watch, cpu: Cpu, ram: MemoryStick, disk: HardDrive, network: Wifi, battery: BatteryCharging };
export const colors: Record<CardKind, string> = { stocks:"#74e6b2", photo:"#d5a9ea", clock:"#ffcc92", weather:"#a5ddff", calendar:"#ff958d", notes:"#f6d57e", music:"#f7a7bd", pomodoro:"#f79d8d", stopwatch:"#ffbd77", cpu:"#8de4d1", ram:"#b9aefa", disk:"#8ac3ff", network:"#8edff1", battery:"#9fe398" };

function Trace({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return null;
  const low = Math.min(...values), high = Math.max(...values);
  const points = values.map((n,i) => (i * 100 / (values.length - 1)) + "," + (high === low ? 16 : 30 - 28 * (n-low)/(high-low))).join(" ");
  return <svg viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden><polyline points={points} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /></svg>;
}
interface Quote { symbol:string; name:string|null; price:number; previous:number|null; currency:string|null; time:number; prices:number[] }
const demo = [9,10,9.6,11,10,10.5,12,11,13,12.8,14,15];
function Stocks({ card }: { card:DesktopCard }) {
  const preview = usePreview();
  const { t, locale } = useI18n();
  const [quotes,setQuotes] = useState<Record<string,Quote>>({});
  const [done,setDone] = useState(false);
  const symbols = card.symbols.slice(0, card.size === "s" ? 1 : card.size === "m" ? 3 : 6).join(",");
  useEffect(() => {
    if (preview) return;
    let alive = true, timer = 0;
    async function refresh() {
      await Promise.all(symbols.split(",").filter(Boolean).map(async symbol => {
        try {
          const q = await invoke<Quote>("desktop_quote",{symbol});
          if (alive) setQuotes(old => ({...old,[symbol]:q}));
        } catch { /* Last successful quote keeps its original timestamp. */ }
      }));
      if (alive) { setDone(true); timer=window.setTimeout(refresh, 300_000); }
    }
    setDone(false); void refresh();
    return () => { alive=false; clearTimeout(timer); };
  },[symbols, preview]);
  return <div className="dw-quotes">{symbols.split(",").map((symbol,i) => {
    const q: Quote | undefined = preview ? { symbol, name:null, price:100+i*34, previous:98+i*34, prices:demo.map(n=>i%2 ? 20-n : n), currency:"USD",time:0 } : quotes[symbol];
    const change = q?.previous && q ? 100*(q.price/q.previous-1) : null;
    const color = change !== null && change < 0 ? "#ff989d" : "#7de3ae";
    return <div key={symbol} className="dw-quote">
      <span><b>{symbol}</b><small>{q?.time ? new Date(q.time*1000).toLocaleString(locale,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}) : preview ? t("desk.sample") : done ? t("desk.unavailable") : "…"}</small></span>
      {q && <><Trace values={q.prices} color={color}/><span className="text-end"><b>{q.price.toLocaleString(locale,{maximumFractionDigits:2})}</b><small style={{color}}>{change === null ? q.currency : (change>=0?"+":"")+change.toFixed(2)+"%"}</small></span></>}
    </div>;
  })}</div>;
}
function Stats({kind}:{kind:CardKind}) {
  const samples=useTelemetry(), s=samples.at(-1);
  const {t}=useI18n();
  if (!s) return <small>{t("common.loading")}</small>;
  const values = samples.map(v=>kind==="cpu"?v.cpuPercent:kind==="ram"?v.ramPercent:kind==="network"?v.netDownBps:kind==="battery"?v.batteryPercent??0:v.diskFreeGb);
  const value = kind==="disk" ? s.diskFreeGb.toFixed(0)+" GB" : kind==="network" ? formatBytesPerSecond(s.netDownBps) : kind==="battery" && !s.hasBattery ? "—" : Math.round(values.at(-1)??0)+"%";
  const detail = kind==="network" ? "↑ "+formatBytesPerSecond(s.netUpBps) : kind==="ram" ? s.ramUsedGb.toFixed(1)+" / "+s.ramTotalGb.toFixed(1)+" GB" : kind==="disk" ? t("desk.free") : kind==="battery" && s.charging ? t("desk.charging") : "";
  return <div className="dw-stat"><strong>{value}</strong><small>{detail}</small><Trace values={values.slice(-45)} color={colors[kind]}/></div>;
}
function ClockFace() {
  const {locale}=useI18n(), date=new Date(useNow(1000));
  const clocks=useSettings()?.worldClocks??[];
  return <div className="dw-time">
    <div><strong>{formatTime(date)}</strong>
      <b>{date.toLocaleDateString(locale,{weekday:"short"}).replace(".","")}</b></div>
    <span>{date.toLocaleDateString(locale,{month:"long",day:"numeric"})}</span>
    {clocks.slice(0,3).map(({label,timeZone},i)=>{
      let time;
      try{time=date.toLocaleTimeString(locale,{timeZone,hour:"2-digit",minute:"2-digit"});}catch{return null;}
      return <div key={i} className="dw-zone"><Globe2 size={13}/><span className="truncate">{label}</span><time>{time}</time></div>;
    })}
  </div>;
}
function WeatherFace() {
  const {data}=useProvider<WeatherData>("weather");
  const {t}=useI18n();
  if(!data)return <div className="dw-empty"><CloudSun size={28}/>{t("desk.weather")}<small>{t("desk.unavailable")}</small></div>;
  const Glyph=weatherIcon(data.code,data.isDay);
  return <div className="dw-sky" data-day={data.isDay}>
    <div><span className="truncate">{data.city}</span><Glyph size={25}/></div>
    <strong>{data.current==null?"—":Math.round(data.current)+"°"}</strong>
    <div><span className="truncate">{t(conditionKey(data.code))}</span>{(data.high!=null||data.low!=null)&&<small>{data.high!=null&&`↑ ${Math.round(data.high)}°`}　{data.low!=null&&`↓ ${Math.round(data.low)}°`}</small>}</div>
  </div>;
}
function Agenda() {
  const {data}=useProvider<CalendarData>("calendar"), {t,locale}=useI18n(), now=useNow(60000);
  const date=new Date(now);
  const entries=data?.events.filter(e=>new Date(e.end).getTime()>now).sort((a,b)=>new Date(a.start).getTime()-new Date(b.start).getTime()).slice(0,4);
  return <div className="dw-agenda">
    <div className="dw-date"><strong>{date.getDate()}</strong><div>{date.toLocaleDateString(locale,{weekday:"short"}).replace(".","")}<small>{date.toLocaleDateString(locale,{month:"short"}).replace(".","")}</small></div></div>
    <div className="dw-week">{Array.from({length:7},(_,i)=>{
      const d=new Date(now);d.setDate(date.getDate()-(date.getDay()+6)%7+i);
      return <span key={i} data-today={date.getDate()===d.getDate()}>{d.toLocaleDateString(locale,{weekday:"narrow"})}<b>{d.getDate()}</b></span>;
    })}</div>
    <div className="dw-events">{entries?.length ? entries.map(e=><p key={e.uid+e.start} className="truncate"><small>{new Date(e.start).toLocaleDateString(locale,{weekday:"short"})} {e.allDay?"":formatTime(new Date(e.start))}</small>{e.title}</p>) : <small>{t("calendar.noMore")}</small>}</div>
  </div>;
}
function Notes({card}:{card:DesktopCard}) {
  const {t}=useI18n(), preview=usePreview();
  const [note,setNote]=useLocalState("winglass.desktop.note."+card.id,"");
  return <textarea aria-label={t("desk.notes")} placeholder={t("desk.write")} value={note} disabled={preview} onChange={e=>setNote(e.target.value)} />;
}
function MusicFace() {
  const media=useMedia(), {t}=useI18n(), preview=usePreview();
  const [error,setError]=useState("");
  const {run,playing}=useTransport(media,setError);
  return <div className="dw-media" data-playing={playing}>{media.thumbnail&&<img className="dw-wash" src={media.thumbnail} alt="" draggable={false}/>}<div className="dw-record">{media.thumbnail ? <img src={media.thumbnail} alt="" draggable={false}/> : <Music2/>}</div><span><b>{media.title||t("media.notPlaying")}</b><small>{error||media.artist}</small></span><button disabled={preview||!media.available} onClick={()=>run("toggle")} aria-label={t(playing?"common.pause":"common.play")}>{playing?<Pause/>:<Play/>}</button></div>;
}
export function DesktopFace({card}:{card:DesktopCard}) {
  const {t}=useI18n(), preview=usePreview(), Icon=icons[card.kind];
  const timerProps={span:card.size==="s"?"1x1" as const:"2x1" as const,instance:{instanceId:card.id, widgetId:card.kind,span:"2x1" as const},preview};
  let body;
  switch(card.kind) {
    case "stocks": body=<Stocks card={card}/>;break;
    case "photo": body=card.photo ? <img draggable={false} className="dw-picture" src={convertFileSrc(card.photo,"wgmedia")} alt={t("desk.photo")} /> : <div className="dw-landscape"><Photo/></div>;break;
    case "clock": body=<ClockFace/>;break;
    case "weather": body=<WeatherFace/>;break;
    case "calendar": body=<Agenda/>;break;
    case "notes": body=<Notes card={card}/>;break;
    case "music": body=<MusicFace/>;break;
    case "pomodoro": body=<PomodoroWidget {...timerProps}/>;break;
    case "stopwatch": body=<StopwatchWidget {...timerProps}/>;break;
    default: body=<Stats kind={card.kind}/>;
  }
  return <article className="dw-card" data-size={card.size} data-kind={card.kind} style={{"--dw-accent":colors[card.kind]} as CSSProperties}>
    {!(["clock","weather","calendar","music","photo"] as CardKind[]).includes(card.kind)&&
      <header><Icon size={15}/><span className="truncate">{t(`desk.${card.kind}`)}</span></header>}
    {body}
  </article>;
}

type Drag = {
  pointer:number; startX:number; startY:number; card:DesktopCard;
  move:ReturnType<typeof cardMotion>; active:boolean;
};

export function DesktopCardWindow(){
  const params=new URLSearchParams(location.search);
  const id=params.get("id")??"";
  const preview=kinds.find(k=>k===params.get("preview"));
  if(preview)return <DragPreview id={id} kind={preview} size={params.get("size")}/>;
  return <PlacedWidget id={id}/>;
}

function DragPreview({id,kind,size}:{id:string;kind:CardKind;size:string|null}){
  useEffect(()=>{
    // If the source webview closes mid-drag, never leave a floating preview behind.
    const timer=setTimeout(()=>void invoke("desktop_card",{id,size,preview:kind,x:0,y:0,remove:true,motion:false,photo:null}),30000);
    return ()=>clearTimeout(timer);
  },[id,kind,size]);
  return <div className="dw-ghost">
    <PreviewContext.Provider value={true}>
      <DesktopFace card={{id,kind,size:size==="s"||size==="l"?size:"m",x:0,y:0,symbols:["AAPL","NVDA"]}}/>
    </PreviewContext.Provider>
  </div>;
}

function PlacedWidget({id}:{id:string}){
  const {t}=useI18n();
  const [card,setCard]=useState(()=>readCard(id));
  const [error,setError]=useState("");
  const [confirm,setConfirm]=useState(false);
  const [phase,setPhase]=useState<"idle"|"move"|"drop"|"exit">("idle");
  const drag=useRef<Drag|null>(null);
  const busy=useRef(false);
  const host=useRef<HTMLDivElement>(null);

  function update(d:Drag,x:number,y:number){
    const dx=x-d.startX,dy=y-d.startY;
    if(!d.active&&Math.hypot(dx,dy)<3)return null;
    if(!d.active){d.active=true;setPhase("move");setError("");}
    return {...d.card,
      x:clampUnit(d.card.x+dx/Math.max(1,screen.availWidth-innerWidth)),
      y:clampUnit(d.card.y+dy/Math.max(1,screen.availHeight-innerHeight))};
  }

  async function finish(event?:PointerEvent<HTMLDivElement>){
    const d=drag.current;
    if(!d||(event&&event.pointerId!==d.pointer))return;
    drag.current=null;
    const final=event?update(d,event.screenX,event.screenY):null;
    busy.current=true;
    try{
      await d.move.stop();
      if(!d.active)return;
      setPhase("drop");
      const latest=readCard(id);
      if(!latest)return;
      if(!final){await placeCard(latest);return;}
      const next={...latest,x:final.x,y:final.y};
      await saveCard(next);
      setCard(next);
    }catch(e){
      setError(errorMessage(e));
      const previous=readCard(id);
      if(previous)await placeCard(previous).catch(()=>{});
    }finally{busy.current=false;}
  }

  function ask(){
    if(!busy.current&&!drag.current){setError("");setConfirm(true);}
  }
  useEffect(()=>{
    const sync=(e:StorageEvent)=>{if(e.key===CARD_PREFIX+id)setCard(readCard(id));};
    const cancel=()=>{void finish();setConfirm(false);};
    const keys=(e:KeyboardEvent)=>{
      if(e.key==="Escape")cancel();
      if(e.key==="Delete"&&!(e.target as HTMLElement)?.closest?.("textarea,input,[contenteditable=true]"))ask();
    };
    const off=subscribe("desktop:remove-request",ask);
    window.addEventListener("storage",sync);
    window.addEventListener("blur",cancel);
    window.addEventListener("keydown",keys);
    return ()=>{
      off();window.removeEventListener("storage",sync);
      window.removeEventListener("blur",cancel);
      window.removeEventListener("keydown",keys);
      void drag.current?.move.stop();
    };
  },[id]);
  async function remove(){
    if(!card||busy.current)return;
    busy.current=true;
    setPhase("exit");
    try{
      if(!matchMedia("(prefers-reduced-motion: reduce)").matches)await new Promise(resolve=>setTimeout(resolve,145));
      await removeCard(card);
      setCard(null);
    }catch(e){setPhase("idle");setConfirm(false);setError(errorMessage(e));}
    finally{busy.current=false;}
  }
  if(!card)return null;
  return <div ref={host} className="dw-host" data-phase={phase} data-confirm={confirm} tabIndex={0}
    aria-label={t(`desk.${card.kind}`)} aria-description={t("desk.tip")}
    onContextMenu={e=>{if(!(e.target as Element).closest("textarea,input")){e.preventDefault();ask();}}}
    onPointerDown={e=>{
      if(confirm||busy.current||drag.current||!e.isPrimary||e.button!==0||
        (e.target as Element).closest("button,input,textarea,select,a,[contenteditable=true]"))return;
      e.preventDefault();
      e.currentTarget.focus({preventScroll:true});
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={pointer:e.pointerId,startX:e.screenX,startY:e.screenY,card,active:false,move:cardMotion(card.id,card.size)};
    }}
    onPointerMove={e=>{
      const d=drag.current;
      if(!d||d.pointer!==e.pointerId)return;
      const next=update(d,e.screenX,e.screenY);
      if(next)d.move.move(next);
    }}
    onPointerUp={e=>void finish(e)}
    onPointerCancel={()=>void finish()} onLostPointerCapture={()=>void finish()}
    onAnimationEnd={e=>{if(phase==="drop"&&e.animationName==="dw-land")setPhase("idle");}}>
    <DesktopFace card={card}/>
    {!confirm&&<button className="dw-remove" title={t("desk.remove")} aria-label={t("desk.remove")} onClick={ask}><X size={14}/></button>}
    {confirm&&<div className="dw-confirm" role="alertdialog" aria-label={t("desk.confirm")}>
      <strong>{t("desk.confirm")}</strong>
      <button disabled={phase==="exit"} onClick={()=>void remove()}><Trash2 size={14}/>{t("common.remove")}</button>
      <button autoFocus disabled={phase==="exit"} onClick={()=>{setConfirm(false);host.current?.focus();}}>{t("desk.cancel")}</button>
    </div>}
    {error&&<button role="alert" onClick={()=>setError("")}>{error}</button>}
  </div>;
}
