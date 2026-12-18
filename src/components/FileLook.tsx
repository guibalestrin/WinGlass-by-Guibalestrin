import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { ipc } from "../lib/ipc";

const key="winglass.look.path";
export async function showFile(path:string) {
  localStorage.setItem(key,path);
  await ipc.openWindow("file-look");
}
function PdfPreview({url}:{url:string}) {
  const canvas=useRef<HTMLCanvasElement>(null), [page,setPage]=useState(1), [count,setCount]=useState(0), [error,setError]=useState("");
  useEffect(()=>{
    let alive=true, cleanup=()=>{};
    async function render(){
      const pdf=await import("pdfjs-dist");
      pdf.GlobalWorkerOptions.workerSrc=(await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
      if(!alive)return;
      const task=pdf.getDocument({url});
      cleanup=()=>{void task.destroy();};
      const doc=await task.promise;
      if(!alive)return;
      setCount(doc.numPages);
      const sheet=await doc.getPage(page);
      if(!alive || !canvas.current)return;
      const natural=sheet.getViewport({scale:1});
      const viewport=sheet.getViewport({scale:Math.min(2,1100/natural.width,1500/natural.height)});
      const el=canvas.current;el.width=viewport.width;el.height=viewport.height;
      await sheet.render({canvas:el,viewport}).promise;
    }
    void render().catch(e=>alive&&setError(String(e)));
    return()=>{alive=false;cleanup();};
  },[url,page]);
  return <div className="wg-pdf"><canvas ref={canvas}/><div><button disabled={page<=1} onClick={()=>setPage(page-1)}>‹</button> {page} / {count||"…"} <button disabled={page>=count} onClick={()=>setPage(page+1)}>›</button></div>{error}</div>;
}
const mime:Record<string,string>={jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",bmp:"image/bmp",gif:"image/gif",mp3:"audio/mpeg",wav:"audio/wav",ogg:"audio/ogg",m4a:"audio/mp4",mp4:"video/mp4",webm:"video/webm",mov:"video/quicktime",pdf:"application/pdf"};
export function FileLook(){
  const {t}=useI18n();
  const [path,setPath]=useState(()=>localStorage.getItem(key)??""), [url,setUrl]=useState(""), [text,setText]=useState<string|null>(null), [error,setError]=useState("");
  const type=mime[path.split(".").pop()?.toLowerCase()??""];
  useEffect(()=>{
    const storage=(e:StorageEvent)=>{if(e.key===key)setPath(e.newValue??"");};
    const close=(e:KeyboardEvent)=>{if(e.code==="Space"||e.key==="Escape"){e.preventDefault();void ipc.closeWindow("file-look");}};
    window.addEventListener("storage",storage);window.addEventListener("keydown",close);
    return()=>{window.removeEventListener("storage",storage);window.removeEventListener("keydown",close);};
  },[]);
  useEffect(()=>{
    let active=true, object="";
    setUrl("");setText(null);setError("");
    void invoke<ArrayBuffer>("preview_file",{path}).then(bytes=>{
      if(!active)return;
      if(type){object=URL.createObjectURL(new Blob([bytes],{type}));setUrl(object);}
      else setText(new TextDecoder().decode(bytes.slice(0,256*1024))+(bytes.byteLength>256*1024?"\n…":""));
    }).catch(e=>active&&setError(String(e)));
    return()=>{active=false;if(object)URL.revokeObjectURL(object);};
  },[path,type]);
  return <main className="wg-look"><header data-tauri-drag-region>{path.split(/[\\/]/).pop()}<button aria-label={t("common.close")} onClick={()=>void ipc.closeWindow("file-look")}>×</button></header>
    {error?<p role="alert">{error}</p>:text!==null?<pre>{text}</pre>:!url?<p>{t("common.loading")}</p>:type==="application/pdf"?<PdfPreview key={url} url={url}/>:type.startsWith("image")?<img src={url} alt={path}/>:type.startsWith("audio")?<audio controls src={url}/>:<video controls src={url}/>}</main>;
}
