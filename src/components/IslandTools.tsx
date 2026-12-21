import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, CloudSun, FolderOpen, Mic, NotebookPen, CalendarDays, LayoutGrid, PanelsTopLeft, Settings2 } from "lucide-react";
import { weatherIcon } from "../widgets/WeatherWidget";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useI18n } from "../i18n";
import { useNow, usePolled, useProvider, useTelemetry } from "../lib/hooks";
import { errorMessage, ipc } from "../lib/ipc";
import { formatBytesPerSecond, formatTime } from "../lib/format";
import { showFile } from "./FileLook";
import { PomodoroWidget, StopwatchWidget } from "../widgets/UtilityWidgets";
import type { AppHit, CalendarData, ShelfItem, WeatherData } from "../types/winglass";
export const islandPages=["now","media","cards","calendar","timers","shelf","search","system"] as const;
export type IslandPage=typeof islandPages[number];

function Finder(){
  const {t}=useI18n();
  const [q,setQ]=useState(""),[hits,setHits]=useState<AppHit[]>([]),[err,setErr]=useState("");
  useEffect(()=>{let alive=true;const timer=setTimeout(()=>{void ipc.searchInstalledApps(q).then(list=>alive&&setHits(list.slice(0,8))).catch(e=>alive&&setErr(errorMessage(e)));},120);return()=>{alive=false;clearTimeout(timer);};},[q]);
  return <><input autoFocus aria-label={t("tools.search")} placeholder={t("tools.search")} value={q} onChange={e=>setQ(e.target.value)}/>
    <div className="di-shortcuts"><button onClick={()=>void ipc.openWindow("window-zones")}><PanelsTopLeft size={17}/>{t("tools.snap")}</button><button onClick={()=>void ipc.openWindow("picker")}><LayoutGrid size={17}/>{t("picker.title")}</button><button onClick={()=>void ipc.openWindow("settings")}><Settings2 size={17}/>{t("settings.title")}</button></div>
    {hits.map(a=><button className="is-row" key={a.path} onClick={()=>void ipc.launchApp(a.path).catch(e=>setErr(errorMessage(e)))}>{a.name}</button>)}{err}</>;
}
function ScratchShelf(){
  const {t}=useI18n();const [items,setItems]=useState<ShelfItem[]>([]),[err,setErr]=useState("");
  useEffect(()=>{let alive=true;const list=(rows:ShelfItem[])=>{if(alive)setItems(rows);};void ipc.shelfList().then(list).catch(e=>alive&&setErr(errorMessage(e)));
    const off=getCurrentWebview().onDragDropEvent(({payload})=>{if(payload.type==="drop")void ipc.shelfAdd(payload.paths).then(list).catch(e=>alive&&setErr(errorMessage(e)));});
    return()=>{alive=false;void off.then(f=>f()).catch(()=>{});};},[]);
  return <><div className="di-drop" data-empty={!items.length}><FolderOpen size={24}/>{t("shelf.drop")}</div>{items.map(i=><div className="is-links" key={i.path}><button onClick={()=>void ipc.shelfOpen(i.path).catch(e=>setErr(errorMessage(e)))}>{i.name}</button>
    {!i.isDir&&<button onClick={()=>void showFile(i.path).catch(e=>setErr(errorMessage(e)))}>{t("tools.look")}</button>}</div>)}{err}</>;
}
function SystemPage(){
  const history=useTelemetry(), s=history.at(-1);
  const [mic]=usePolled(ipc.micState,3000,true);
  const metrics=[{title:"CPU",value:s?.cpuPercent},{title:"RAM",value:s?.ramPercent}];
  return <div className="di-system">
    {metrics.map(({title,value})=><div className="di-pane" key={title}>
      <small>{title}</small><strong>{value==null?"—":Math.round(value)+"%"}</strong>
      <div className="di-meter"><i style={{width:Math.min(100,value??0)+"%"}}/></div>
    </div>)}
    <div className="di-network di-pane"><ArrowDown size={16}/>{s?formatBytesPerSecond(s.netDownBps):"—"}
      <ArrowUp size={16}/>{s?formatBytesPerSecond(s.netUpBps):"—"}</div>
    {!!mic?.inUse.length&&<div className="di-network truncate"><Mic size={14}/>{mic.inUse.join(", ")}</div>}
  </div>;
}
function Weather(){
  const {data}=useProvider<WeatherData>("weather");
  const Glyph=data?weatherIcon(data.code,data.isDay):CloudSun;
  if(!data)return null;
  return <aside><Glyph size={22}/><strong>{data.current==null?"—":Math.round(data.current)+"°"}</strong><span className="truncate">{data.city}</span></aside>;
}
function Dates({calendar}:{calendar:boolean}){
  const {t,locale}=useI18n();const now=new Date(useNow(60000));
  const iso=(d:Date)=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
  const [day,setDay]=useState(iso(now)),[note,setNote]=useState(()=>localStorage.getItem("winglass.island.day."+day)??"");
  const {data}=useProvider<CalendarData>("calendar");
  const date=calendar?day:iso(now);
  const entries=data?.events.filter(e=>iso(new Date(e.start))<=date&&iso(new Date(e.end))>=date)??[];
  const select=(value:string)=>{
    if(!value)return;
    setDay(value);
    setNote(localStorage.getItem("winglass.island.day."+value)??"");
  };
  const saved=localStorage.getItem("winglass.island.day."+date);
  return <div className="di-date">
    {calendar?<input aria-label={t("desk.calendar")} type="date" value={day} onChange={e=>select(e.target.value)}/>:
      <div className="di-day">
        <div><strong>{formatTime(now)}</strong><span>{now.toLocaleDateString(locale,{weekday:"long",day:"numeric",month:"long"})}</span></div>
        <Weather/>
      </div>}
    {!calendar&&<div className="di-week">{Array.from({length:7},(_,i)=>{
      const d=new Date(now);
      d.setDate(d.getDate()-((d.getDay()+6)%7)+i);
      return <span key={i} data-active={iso(d)===date}>{d.toLocaleDateString(locale,{weekday:"short"}).replace(".","")}<b>{d.getDate()}</b></span>;
    })}</div>}
    {calendar&&<textarea rows={2} aria-label={t("desk.notes")} placeholder={t("desk.write")} value={note}
      onChange={e=>{localStorage.setItem("winglass.island.day."+day,e.target.value);setNote(e.target.value);}}/>}
    {!calendar&&saved&&<div className="di-event"><NotebookPen size={15}/><span className="truncate">{saved}</span></div>}
    {entries.length?entries.map(e=><div className="di-event" key={e.uid+e.start}><time>{formatTime(new Date(e.start))}</time><span className="truncate">{e.title}</span></div>):
      (calendar||!saved)&&<div className="di-event"><CalendarDays size={15}/>{t("calendar.noMore")}</div>}
  </div>;
}
export function IslandTools({page}:{page:IslandPage}){
  const {t}=useI18n();
  const props={span:"2x1" as const, instance:{instanceId:"island-timer",widgetId:"pomodoro",span:"2x1" as const}};
  return <div className="is-tools" data-page={page}>{page==="search"?<Finder/>:page==="shelf"?<ScratchShelf/>:page==="system"?<SystemPage/>:page==="timers"?<><PomodoroWidget {...props}/><div><small>{t("desk.stopwatch")}</small><StopwatchWidget {...props}/></div></>:<Dates calendar={page==="calendar"}/>}</div>;
}
