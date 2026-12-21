import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Activity, AudioLines, CalendarDays, ChevronDown, FolderOpen, LayoutGrid, ListMusic,
  Music2, Pause, Play, Search, Settings2, SkipBack, SkipForward, Sun, Timer, Volume2, VolumeX,
} from "lucide-react";
import { PanelBackdrop, type BackdropState } from "./PanelBackdrop";
import { IslandCards } from "./IslandCards";
import { IslandTools, islandPages, type IslandPage } from "./IslandTools";
import { LiveLyrics } from "../widgets/LiveLyrics";
import { useAudio } from "../widgets/VolumeWidget";
import { useI18n } from "../i18n";
import { GLASS_TINTS } from "../engine/ThemeEngine";
import { formatClock, formatTime } from "../lib/format";
import { useAmbientColors } from "../lib/useAmbient";
import { useMedia, useNow, useSettings } from "../lib/hooks";
import { errorMessage, ipc } from "../lib/ipc";
import { useTransport } from "../lib/useTransport";

const glyphs = {media:Music2, cards:LayoutGrid, now:Sun, calendar:CalendarDays, search:Search, shelf:FolderOpen, timers:Timer, system:Activity};

function Sound({fail}:{fail:(e:unknown)=>void}) {
  const {t}=useI18n();
  const audio=useAudio();
  const [draft,setDraft]=useState<number|null>(null);
  const volume=draft??audio.volume;
  const mute=t(audio.muted?"volume.unmute":"volume.mute");
  return <div className="di-sound">
    <button title={mute} aria-label={mute} disabled={!audio.available} onClick={()=>void ipc.audioSetMute(null).catch(fail)}>
      {audio.muted?<VolumeX size={16}/>:<Volume2 size={16}/>}
    </button>
    <input type="range" aria-label={t("volume.title")} title={volume+"%"} disabled={!audio.available}
      value={volume} style={{"--fill":(audio.muted?0:volume)+"%"} as CSSProperties}
      onChange={e=>setDraft(+e.target.value)}
      onBlur={()=>setDraft(null)} onPointerCancel={()=>setDraft(null)}
      onPointerUp={e=>void ipc.audioSetVolume(+e.currentTarget.value).catch(fail).finally(()=>setDraft(null))}
      onKeyUp={e=>{if(draft!==null)void ipc.audioSetVolume(+e.currentTarget.value).catch(fail).finally(()=>setDraft(null));}}/>
  </div>;
}

function Player({fail}:{fail:(e:unknown)=>void}) {
  const {t}=useI18n();
  const media=useMedia();
  const [lyrics,setLyrics]=useState(()=>localStorage.getItem("winglass.lyrics")==="on");
  const [seek,setSeek]=useState<number|null>(null);
  const {playing,run}=useTransport(media,fail);
  const now=useNow(playing?250:1000);
  const elapsed=media.status==="Playing"&&media.positionAt>0?Math.max(0,now-media.positionAt):0;
  const duration=Math.max(0,media.durationMs);
  const position=seek??Math.min(duration,media.positionMs+elapsed);
  const commit=(value:number)=>{if(media.canSeek&&duration)void ipc.mediaSeek(value).catch(fail);setSeek(null);};
  return <div className="di-player">
    <div className="di-track">
      <div className="di-art">{media.thumbnail?<img src={media.thumbnail} draggable={false} alt=""/>:<Music2 size={32}/>}</div>
      <div className="min-w-0 flex-1">
        <strong className="block truncate">{media.title||t("media.notPlaying")}</strong>
        <span className="block truncate">{media.artist|| (media.available?media.album:t("media.hint"))}</span>
      </div>
      <button className="di-lyrics" disabled={!media.title} title={t("lyrics.toggle")} aria-label={t("lyrics.toggle")} aria-pressed={lyrics}
        onClick={()=>{localStorage.setItem("winglass.lyrics",lyrics?"off":"on");setLyrics(!lyrics);}}><ListMusic size={18}/></button>
    </div>
    <div dir="ltr" className="di-seek">
      <input type="range" min={0} max={duration||1} step={1} value={position} disabled={!media.canSeek||!duration}
        aria-label={t("media.seek")} style={{"--fill":position/(duration||1)*100+"%"} as CSSProperties}
        onChange={e=>setSeek(+e.target.value)} onBlur={()=>setSeek(null)} onPointerCancel={()=>setSeek(null)}
        onPointerUp={e=>commit(+e.currentTarget.value)} onKeyUp={e=>{if(seek!==null)commit(+e.currentTarget.value);}}/>
      <span>{formatClock(position/1000)}</span><span>−{formatClock((duration-position)/1000)}</span>
    </div>
    <div className="di-bottom" dir="ltr">
      <Sound fail={fail}/>
      <div className="di-transport">
        <button disabled={!media.canPrevious} onClick={()=>run("previous")} aria-label={t("common.previous")}><SkipBack/></button>
        <button disabled={!media.available} onClick={()=>run("toggle")} aria-label={t(playing?"common.pause":"common.play")}>{playing?<Pause/>:<Play/>}</button>
        <button disabled={!media.canNext} onClick={()=>run("next")} aria-label={t("common.next")}><SkipForward/></button>
      </div>
      <span className="di-state">{media.available&&<>{playing&&<AudioLines size={15}/>}{t(playing?"media.playing":"media.paused")}</>}</span>
    </div>
    {lyrics&&media.title&&<div className="di-line"><LiveLyrics key={media.title+media.artist} media={media}/></div>}
  </div>;
}

export function MusicIsland() {
  const {t,locale}=useI18n();
  const media=useMedia(),settings=useSettings();
  const [page,setPage]=useState<IslandPage>("now");
  const [expanded,setExpanded]=useState(false);
  const busy=useRef(false);
  const [backdrop,setBackdrop]=useState<BackdropState>("pending");
  const live=!!settings && ["liquid-glass","matte-glass"].includes(settings.theme) && !settings.performanceMode && !settings.clearMode && !settings.captureVisible;
  const previousLive=useRef(live);
  useEffect(()=>{
    if(previousLive.current!==live && expanded)void ipc.sizeIsland(true).catch(fail);
    previousLive.current=live;
  },[live,expanded]);
  const [error,setError]=useState("");
  const fail=(e:unknown)=>setError(errorMessage(e));
  const date=new Date(useNow(1000));
  const playing=media.status==="Playing";
  const colors=useAmbientColors(!!settings?.musicAmbiance);
  const palette=colors.length?colors:GLASS_TINTS[settings?.glassTint??"clear"];
  const style={"--di-color":palette?.[0]??"var(--lb-accent)","--di-end":palette?.[2]??palette?.[0]??"#92a5c8",
    "--di-alpha":.80+.16*(settings?.glassFrostLevel??.2)} as CSSProperties;
  async function resize(open:boolean) {
    if(busy.current)return;
    busy.current=true;
    try{
      if(open){
        const home=islandPages.find(p=>p===settings?.islandHome);
        setPage(home??(media.available&&media.title?"media":"now"));
      }
      await ipc.sizeIsland(open);
      setExpanded(open);
      setError("");
    }catch(e){fail(e);}finally{busy.current=false;}
  }
  useEffect(()=>{
    if(expanded && document.activeElement===document.body){
      document.querySelector<HTMLButtonElement>(".di nav [aria-pressed=true]")?.focus({preventScroll:true});
    }
    if(!expanded||settings?.islandCollapse===false)return;
    const close=()=>void resize(false);
    window.addEventListener("blur",close);
    return ()=>window.removeEventListener("blur",close);
  },[expanded,settings?.islandCollapse]);
  const title=media.title||date.toLocaleDateString(locale,{weekday:"short",day:"numeric",month:"short"});
  return <section className="di" data-open={expanded} data-live={expanded&&live&&backdrop==="live"} data-theme={settings?.theme} style={style}
    onWheel={e=>{if(!expanded&&Math.abs(e.deltaY)>1)void ipc.audioStep(e.deltaY<0?2:-2).catch(fail);}}
    onKeyDown={e=>{
      if(!expanded)return;
      if(e.key==="Escape")void resize(false);
      if(!(e.target as Element).closest("input,textarea")&&["ArrowLeft","ArrowRight"].includes(e.key)){
        e.preventDefault();
        const i=(islandPages.indexOf(page)+(e.key==="ArrowLeft"?-1:1)+islandPages.length)%islandPages.length;
        setPage(islandPages[i]);
        document.getElementById("di-"+islandPages[i])?.focus();
      }
    }}>
    {!expanded?<button className="di-mini" aria-label={t("island.expand")} title={error||title} onClick={()=>void resize(true)}>
      {media.thumbnail?<img src={media.thumbnail} alt="" draggable={false}/>:<span className="di-emblem">{media.title?<Music2 size={14}/>:<Sun size={15}/>}</span>}
      <strong className="truncate">{title}</strong>
      {playing&&<span className="di-bars" aria-hidden><i/><i/><i/><i/><i/></span>}
      {settings?.islandClock!==false&&<time>{formatTime(date)}</time>}
    </button>:<>
      {live&&<PanelBackdrop island onState={setBackdrop}/>}
      <header>
        <nav>{islandPages.map(p=>{
          const Icon=glyphs[p],label=t(`ispage.${p}`);
          return <button id={"di-"+p} key={p} aria-label={label} title={label} aria-pressed={page===p}
            onClick={()=>{setPage(p);setError("");}}><Icon size={16}/>{page===p&&<span>{label}</span>}</button>;
        })}</nav>
        <button aria-label={t("sysmenu.winglassSettings")} title={t("sysmenu.winglassSettings")} onClick={()=>void ipc.openWindow("settings","island").catch(fail)}><Settings2 size={16}/></button>
        <button aria-label={t("island.collapse")} onClick={()=>void resize(false)}><ChevronDown size={17}/></button>
      </header>
      <main className="lb-thin-scroll" key={page}>
        {page==="cards"?<IslandCards/>:page==="media"?<Player fail={fail}/>:<IslandTools page={page}/>}
      </main>
      {error&&<button className="di-error truncate" title={error} onClick={()=>setError("")}>{error}</button>}
    </>}
  </section>;
}
