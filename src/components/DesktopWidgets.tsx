import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { BatteryCharging, CalendarDays, ChartNoAxesCombined, Clock3, CloudSun, Cpu, Disc3, GripHorizontal, HardDrive, Image as Photo, MemoryStick, Music2, Pause, Play, StickyNote, Timer, Watch, Wifi } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n";
import { useLocalState, useMedia, useNow, usePreview, useProvider, useTelemetry } from "../lib/hooks";
import { formatBytesPerSecond, formatTime } from "../lib/format";
import { useTransport } from "../lib/useTransport";
import { CARD_PREFIX, readCard, saveCard, type CardKind, type DesktopCard } from "../lib/desktopCards";
import { PomodoroWidget, StopwatchWidget } from "../widgets/UtilityWidgets";
import { weatherIcon } from "../widgets/WeatherWidget";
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
  return <div className="dw-stat"><small>{date.toLocaleDateString(locale,{weekday:"long"})}</small><strong>{formatTime(date)}</strong><span>{date.toLocaleDateString(locale,{month:"long",day:"numeric"})}</span></div>;
}
function WeatherFace() {
  const { data }=useProvider<WeatherData>("weather"); const {t}=useI18n();
  if (!data) return <small>{t("desk.unavailable")}</small>;
  const Glyph=weatherIcon(data.code,data.isDay);
  return <div className="dw-stat"><span>{data.city}</span><strong>{data.current == null?"—":Math.round(data.current)+"°"} <Glyph size={26}/></strong><small>↑ {data.high??"—"}° · ↓ {data.low??"—"}°</small></div>;
}
function Agenda() {
  const {data}=useProvider<CalendarData>("calendar"), {t,locale}=useI18n(), now=useNow(60000);
  const entries=data?.events.filter(e=>new Date(e.end).getTime()>now).sort((a,b)=>a.start.localeCompare(b.start)).slice(0,4);
  return <div className="dw-agenda"><strong>{new Date(now).toLocaleDateString(locale,{day:"numeric",month:"short"})}</strong>{entries?.length ? entries.map(e=><p key={e.uid+e.start}><small>{new Date(e.start).toLocaleDateString(locale,{weekday:"short"})} {e.allDay?"":formatTime(new Date(e.start))}</small>{e.title}</p>) : <small>{t("calendar.noMore")}</small>}</div>;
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
  return <div className="dw-media">{media.thumbnail ? <img src={media.thumbnail} alt="" /> : <Music2/>}<span><b>{media.title||t("media.notPlaying")}</b><small>{error||media.artist}</small></span><button disabled={preview||!media.available} onClick={()=>run("toggle")} aria-label={t(playing?"common.pause":"common.play")}>{playing?<Pause/>:<Play/>}</button></div>;
}
export function DesktopFace({card}:{card:DesktopCard}) {
  const {t}=useI18n(), preview=usePreview(), Icon=icons[card.kind];
  const timerProps={span:card.size==="s"?"1x1" as const:"2x1" as const,instance:{instanceId:card.id, widgetId:card.kind,span:"2x1" as const},preview};
  let body;
  switch(card.kind) {
    case "stocks": body=<Stocks card={card}/>;break;
    case "photo": body=card.photo ? <img className="dw-picture" src={convertFileSrc(card.photo,"wgmedia")} alt={t("desk.photo")} /> : <div className="dw-landscape"><Photo/></div>;break;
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
    <header><Icon size={15}/>{t(`desk.${card.kind}`)}</header>{body}
  </article>;
}
export function DesktopCardWindow(){
  const id=new URLSearchParams(location.search).get("id")??"";
  const [card,setCard]=useState(()=>readCard(id)), [error,setError]=useState("");
  const origin=useRef<{x:number;y:number}|null>(null);
  const {t}=useI18n();
  useEffect(()=>{const sync=(e:StorageEvent)=>{if(e.key===CARD_PREFIX+id)setCard(readCard(id));};window.addEventListener("storage",sync);return()=>window.removeEventListener("storage",sync);},[id]);
  if(!card)return null;
  return <div className="dw-host"><DesktopFace card={card}/><button className="dw-move" aria-label={t("desk.move")} title={t("desk.move")}
    onPointerDown={e=>{origin.current={x:e.screenX,y:e.screenY};e.currentTarget.setPointerCapture(e.pointerId);}}
    onPointerCancel={()=>{origin.current=null;}}
    onPointerUp={e=>{const start=origin.current;origin.current=null;if(!start)return;
      const clamp=(n:number)=>Math.min(1,Math.max(0,n));
      const next={...card,x:clamp(card.x+(e.screenX-start.x)/Math.max(1,screen.availWidth-innerWidth)),y:clamp(card.y+(e.screenY-start.y)/Math.max(1,screen.availHeight-innerHeight))};
      void saveCard(next).then(()=>{setCard(next);setError("");}).catch(err=>setError(String(err)));
    }}><GripHorizontal size={17}/></button>{error&&<small role="alert">{error}</small>}</div>;
}
