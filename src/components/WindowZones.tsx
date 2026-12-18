import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { ipc, errorMessage } from "../lib/ipc";
import type { AppEntry } from "../types/winglass";

export function WindowZones(){
  const {t}=useI18n();
  const [apps,setApps]=useState<AppEntry[]>([]),[target,setTarget]=useState(Number(localStorage.getItem("winglass.snap.target"))),[err,setErr]=useState("");
  useEffect(()=>{void ipc.listApps().then(setApps).catch(e=>setErr(errorMessage(e)));
    const sync=()=>setTarget(Number(localStorage.getItem("winglass.snap.target")));
    window.addEventListener("storage",sync);return()=>window.removeEventListener("storage",sync);
  },[]);
  const windows=apps.flatMap(a=>a.windows);
  const selected=windows.some(w=>w.hwnd===target)?target:windows[0]?.hwnd;
  return <main className="wg-look"><header data-tauri-drag-region>{t("tools.snap")}<button aria-label={t("common.close")} onClick={()=>void ipc.closeWindow("window-zones")}>×</button></header>
    <select value={selected??""} onChange={e=>setTarget(Number(e.target.value))}>{windows.map(w=><option key={w.hwnd} value={w.hwnd}>{w.title}</option>)}</select>
    <div className="wg-zones">{[["left","right"],["third1","third2","third3"],["tl","tr","bl","br"]].map(group=><div key={group[0]} style={{gridTemplateColumns:`repeat(${group.length===3?3:2},1fr)`}}>{group.map((zone,i)=><button disabled={!selected} key={zone} aria-label={t("tools.zone",{i:i+1,n:group.length})} onClick={()=>selected&&void ipc.snapWindow(selected,zone).then(()=>ipc.closeWindow("window-zones")).catch(e=>setErr(errorMessage(e)))}>{i+1}</button>)}</div>)}</div>{err&&<p role="alert">{err}</p>}</main>;
}
