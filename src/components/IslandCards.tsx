import { useRef, useState, type PointerEvent } from "react";
import { useI18n } from "../i18n";
import { kinds, nextCardPosition, saveCard, type CardSize, type CardKind } from "../lib/desktopCards";
import { colors, icons } from "./DesktopWidgets";
import { errorMessage } from "../lib/ipc";

type Point = {x:number;y:number};
export function useDesktopDrop(size:CardSize, drop:(point:Point)=>void) {
  const suppressClick=useRef(false);
  const start=useRef<(Point & {id:number})|null>(null);
  const [dragging,setDragging]=useState(false);
  function cancel(){start.current=null;setDragging(false);}
  return {dragging,suppressClick, handlers:{
    onPointerDown(e:PointerEvent<HTMLElement>){
      if(!e.isPrimary||e.button!==0)return;
      suppressClick.current=false; e.currentTarget.focus();
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current={id:e.pointerId,x:e.screenX,y:e.screenY};
    },
    onPointerMove(e:PointerEvent<HTMLElement>){
      const s=start.current;
      if(s?.id===e.pointerId && Math.hypot(e.screenX-s.x,e.screenY-s.y)>6)setDragging(true);
    },
    onLostPointerCapture:cancel,onPointerCancel:cancel,
    onKeyDown(e:React.KeyboardEvent){if(e.key==="Escape"&&start.current){e.stopPropagation();suppressClick.current=true;cancel();}},
    onPointerUp(e:PointerEvent<HTMLElement>){
      if(start.current?.id!==e.pointerId)return;
      cancel();
      if(e.clientX>=0&&e.clientX<innerWidth&&e.clientY>=0&&e.clientY<innerHeight)return;
      suppressClick.current=true;
      const area=screen as Screen & {availLeft?:number;availTop?:number};
      const axis=(v:number,length:number,card:number)=>Math.max(0,Math.min(1,(v-card/2)/Math.max(1,length-card)));
      drop({x:axis(e.screenX-(area.availLeft??0),area.availWidth,size==="s"?156:326),
        y:axis(e.screenY-(area.availTop??0),area.availHeight,size==="l"?326:156)});
    }
  }};
}

function Tile({kind,report}:{kind:CardKind;report:(s:string)=>void}){
  const {t}=useI18n(),Icon=icons[kind];
  const size=["music","calendar","notes","network"].includes(kind)?"m":"s";
  const {dragging,handlers,suppressClick}=useDesktopDrop(size,point=>void add(point));
  async function add(point:Point){
    try{
      await saveCard({kind,size,id:crypto.randomUUID(),symbols:[],...point});
      report("✓ "+t(`desk.${kind}`));
    }catch(e){report(errorMessage(e));}
  }
  return <button {...handlers} data-moving={dragging} onClick={e=>{if(e.detail===0||!suppressClick.current)void add(nextCardPosition(size));}}>
    <Icon size={19} color={colors[kind]}/>{t(`desk.${kind}`)}
  </button>;
}
export function IslandCards(){
  const {t}=useI18n(),[message,report]=useState("");
  return <div className="is-cards">
    <small role="status">{message||t("desk.drag")}</small>
    {kinds.filter(k=>k!=="photo"&&k!=="stocks").map(k=><Tile key={k} kind={k} report={report}/>)}
  </div>;
}
