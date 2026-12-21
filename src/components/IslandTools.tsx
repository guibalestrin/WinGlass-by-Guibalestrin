import { useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useI18n } from "../i18n";
import { useNow, usePolled, useProvider, useTelemetry } from "../lib/hooks";
import { errorMessage, ipc } from "../lib/ipc";
import { formatBytesPerSecond, formatTime } from "../lib/format";
import { showFile } from "./FileLook";
import { PomodoroWidget, StopwatchWidget } from "../widgets/UtilityWidgets";
import type { AppHit, CalendarData, ShelfItem } from "../types/winglass";
export const islandPages=["media","cards","now","calendar","search","shelf","timers","system"] as const;
export type IslandPage=typeof islandPages[number];

function Finder(){
  const {t}=useI18n();
  const [q,setQ]=useState(""),[hits,setHits]=useState<AppHit[]>([]),[err,setErr]=useState("");
  useEffect(()=>{let alive=true;const timer=setTimeout(()=>{void ipc.searchInstalledApps(q).then(list=>alive&&setHits(list.slice(0,8))).catch(e=>alive&&setErr(errorMessage(e)));},120);return()=>{alive=false;clearTimeout(timer);};},[q]);
  return <><input autoFocus aria-label={t("tools.search")} placeholder={t("tools.search")} value={q} onChange={e=>setQ(e.target.value)}/>
    <div className="is-links"><button onClick={()=>void ipc.openWindow("window-zones")}>{t("tools.snap")}</button><button onClick={()=>void ipc.openWindow("picker")}>{t("picker.title")}</button><button onClick={()=>void ipc.openWindow("settings")}>{t("sysmenu.winglassSettings")}</button></div>
    {hits.map(a=><button className="is-row" key={a.path} onClick={()=>void ipc.launchApp(a.path).catch(e=>setErr(errorMessage(e)))}>{a.name}</button>)}{err}</>;
}
function ScratchShelf(){
  const {t}=useI18n();const [items,setItems]=useState<ShelfItem[]>([]),[err,setErr]=useState("");
  useEffect(()=>{let alive=true;const list=(rows:ShelfItem[])=>{if(alive)setItems(rows);};void ipc.shelfList().then(list).catch(e=>alive&&setErr(errorMessage(e)));
    const off=getCurrentWebview().onDragDropEvent(({payload})=>{if(payload.type==="drop")void ipc.shelfAdd(payload.paths).then(list).catch(e=>alive&&setErr(errorMessage(e)));});
    return()=>{alive=false;void off.then(f=>f());};},[]);
  return <><small>{t("shelf.drop")}</small>{items.map(i=><div className="is-links" key={i.path}><button onClick={()=>void ipc.shelfOpen(i.path).catch(e=>setErr(errorMessage(e)))}>{i.name}</button>
    {!i.isDir&&<button onClick={()=>void showFile(i.path).catch(e=>setErr(errorMessage(e)))}>{t("tools.look")}</button>}</div>)}{err}</>;
}
function SystemPage(){
  const {t}=useI18n(), history=useTelemetry(), s=history.at(-1);
  const [mic]=usePolled(ipc.micState,3000,true);
  return <>{s&&<><p>CPU {Math.round(s.cpuPercent)}% · RAM {Math.round(s.ramPercent)}%</p><progress value={s.cpuPercent} max={100}/><p>↓ {formatBytesPerSecond(s.netDownBps)} · ↑ {formatBytesPerSecond(s.netUpBps)}</p></>}
    {mic?.inUse.length ? <p>● {t("tools.mic")}: {mic.inUse.join(", ")}</p>:null}</>;
}
function Dates({calendar}:{calendar:boolean}){
  const {t,locale}=useI18n();const now=new Date(useNow(60000));
  const iso=(d:Date)=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
  const [day,setDay]=useState(iso(now)),[note,setNote]=useState(()=>localStorage.getItem("winglass.island.day."+day)??"");
  const {data}=useProvider<CalendarData>("calendar");
  const date=calendar?day:iso(now);
  const entries=data?.events.filter(e=>iso(new Date(e.start))<=date&&iso(new Date(e.end))>=date)??[];
  return <>{calendar?<input aria-label={t("desk.calendar")} type="date" value={day} onChange={e=>{setDay(e.target.value);setNote(localStorage.getItem("winglass.island.day."+e.target.value)??"");}}/>:<strong>{now.toLocaleDateString(locale,{weekday:"long",day:"numeric",month:"long"})}</strong>}
    {entries.length?entries.map(e=><div key={e.uid+e.start}>{formatTime(new Date(e.start))} · {e.title}</div>):<small>{t("calendar.noMore")}</small>}
    {calendar?<textarea placeholder={t("desk.write")} value={note} onChange={e=>{localStorage.setItem("winglass.island.day."+day,e.target.value);setNote(e.target.value);}}/>:<p>{localStorage.getItem("winglass.island.day."+date)}</p>}</>;
}
export function IslandTools({page}:{page:IslandPage}){
  const props={span:"2x1" as const, instance:{instanceId:"island-timer",widgetId:"pomodoro",span:"2x1" as const}};
  return <div className="is-tools">{page==="search"?<Finder/>:page==="shelf"?<ScratchShelf/>:page==="system"?<SystemPage/>:page==="timers"?<><PomodoroWidget {...props}/><StopwatchWidget {...props}/></>:<Dates calendar={page==="calendar"}/>}</div>;
}
