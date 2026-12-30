import {occupancyPath} from "./occupancyPath";
import {useId,useRef,useState} from "react";
type Point = {at:number;occupancy:number};
export type Line = {name:string; points:Point[];color?:string; dashed?:boolean;actual?:boolean};
const time = new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const seconds=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const clamp=(v:number,min:number,max:number)=>Math.min(max,Math.max(min,v));
function plotRows(rows:Point[],start:number,end:number){
  if(!rows.length||rows[0].at>end||rows[rows.length-1].at<start)return [];
  const data=rows.filter(p=>p.at>=start&&p.at<=end);
  let before:Point|undefined;for(const p of rows){if(p.at>start)break;before=p;}
  if(before&&before.at<start)data.unshift({...before,at:start});
  if(data.length&&rows.at(-1)!.at>end)data.push({...data.at(-1)!,at:end});
  // Keep extrema even for crowded intervals.
  const stride=Math.ceil(data.length/400);
  if(stride<=1)return data;
  const out:Point[]=[data[0]];
  for(let i=0;i<data.length;i+=stride){
    let low=i,high=i;
    const last=Math.min(data.length,i+stride)-1;
    for(let j=i+1;j<=last;j++){
      if(data[j].occupancy<data[low].occupancy)low=j;
      if(data[j].occupancy>data[high].occupancy)high=j;
    }
    for(const index of [...new Set([low,high,last])].sort((a,b)=>a-b))out.push(data[index]);
  }
  out.push(data.at(-1)!);
  return out;
}
export function Trend({lines,from,to,title="滞在人数の推移"}:{lines:Line[];from:number;to:number;title?:string}){
  const id=useId(), dialog=useRef<HTMLDialogElement>(null);
  const [expanded,setExpanded]=useState(false);
  const [range,setRange]=useState<[number,number]|null>(null);
  const [focus,setFocus]=useState<string|null>(null);
  const selected=lines.length>1?lines.findIndex(l=>l.name===focus):-1;
  const ink=(i:number)=>lines[i].color??"#075af7";
  const dash=(i:number)=>lines[i].dashed?"8 5":undefined;
  function legend(){
    if(lines.length<2)return null;
    return <div className="trend-key" role="group" aria-label="強調する線を選択">
      {lines.map((line,i)=><button type="button" key={i} aria-pressed={selected===i}
        onClick={()=>setFocus(selected===i?null:line.name)}>
        <svg aria-hidden="true" width="26" height="12"><path d="M2 6H24" fill="none" stroke={ink(i)}
          strokeWidth="3" strokeLinecap="round" strokeDasharray={dash(i)}/></svg>
        {line.name}</button>)}
    </div>;
  }
  const fingers=useRef(new Map<number,number>());
  const end=Math.max(to,from+1000);
  const [lo,hi]=range??[from,end];
  function zoom(scale:number,center=.5,move=0){
    const span=hi-lo,width=clamp(span/scale,Math.min(60000,end-from),end-from);
    const left=clamp(lo+(span-width)*center-span*move,from,end-width);
    setRange([left,left+width]);
  }

  function graph(start:number,finish:number,key:string){
    const groups=lines.map(line=>plotRows(line.points,start,finish));
    let top=1,bottom=0;
    for(const list of groups)for(const p of list){top=Math.max(top,p.occupancy);bottom=Math.min(bottom,p.occupancy);}
    const step=Math.max(1,Math.ceil((top-bottom)/4));
    const x=(at:number)=>4+92*(at-start)/(finish-start);
    const y=(v:number)=>90-80*(v-bottom)/(4*step);
    const order=groups.map((_,i)=>i).sort((a,b)=>Number(a===selected)-Number(b===selected));
    return <div className="trend-plot" data-lux-start={start} data-lux-end={finish} role="img" aria-label={title}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={key} x2="0" y2="1"><stop stopColor="#258aff" stopOpacity=".15"/><stop offset="1" stopColor="#258aff" stopOpacity=".02"/></linearGradient></defs>
        {[0,1,2,3,4].map(v=><path key={v} d={"M4 "+(90-v*20)+"H96"} stroke={v?"#dde6f0":"#b9c9dd"} vectorEffect="non-scaling-stroke"/>)}
        {order.map(i=>{
          const pts=groups[i];
          if(!pts.length)return null;
          const path=lines[i].actual?occupancyPath(pts,x,y,2.2)
            :"M"+pts.map(p=>x(p.at)+" "+y(p.occupancy)).join(" L");
          return <g key={i} opacity={selected<0||selected===i?1:.2}>{lines.length===1&&<path d={path+" V90 H"+x(pts[0].at)+" Z"} fill={"url(#"+key+")"}/>}
            {lines.length>1&&<path d={path} stroke="white" strokeWidth="5.5" fill="none" strokeLinejoin="round"
              vectorEffect="non-scaling-stroke" strokeDasharray={dash(i)}/>}
            <path d={path} stroke={ink(i)} vectorEffect="non-scaling-stroke" strokeDasharray={dash(i)}
              strokeWidth={selected===i?4:3} fill="none" strokeLinecap="round" strokeLinejoin="round"/></g>
        })}
      </svg>
      {order.map(i=>{
        const last=groups[i].at(-1);
        return last&&<i aria-hidden="true" key={i} className="trend-dot" style={{top:y(last.occupancy)+"%",left:x(last.at)+"%",
          background:ink(i),opacity:selected<0||selected===i?1:.2}}/>;
      })}
      {[0,1,2,3,4].map(v=><span key={v} style={{top:(90-v*20)+"%",right:"calc(96% + 7px)"}}>{bottom+v*step}</span>)}
      {(finish-start<240000?[0,2,4]:[0,1,2,3,4]).map(v=><span key={v} className={v%2?"trend-minor":undefined} style={{bottom:0,left:(4+v*23)+"%"}}>{(finish-start<240000?seconds:time).format(start+(finish-start)*v/4)}</span>)}
      {lines.length===1&&groups[0].length>0&&<strong style={{top:y(groups[0].at(-1)!.occupancy)+"%",left:x(groups[0].at(-1)!.at)+"%"}}>{groups[0].at(-1)!.occupancy}</strong>}
    </div>;
  }
  return <section className="trend" data-lux-focus="graph">
    <button className="trend-open" onClick={()=>{setRange(null);setExpanded(true);dialog.current?.showModal()}} aria-label={title+"を拡大"}>
      <b>{title}<span aria-hidden="true">⤢</span></b>{graph(from,end,id+"mini")}
    </button>
    {legend()}
    <dialog className="expanded" ref={dialog} onClose={()=>{setExpanded(false);fingers.current.clear();}}>
      <div className="pcs-row"><h2>{title}</h2><button onClick={()=>dialog.current?.close()}>閉じる</button></div>
      <div style={{touchAction:"none"}} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);fingers.current.set(e.pointerId,e.clientX)}}
        onLostPointerCapture={e=>fingers.current.delete(e.pointerId)} onPointerMove={e=>{
          const active=fingers.current,prev=active.get(e.pointerId);
          if(prev==null)return;
          const box=e.currentTarget.getBoundingClientRect();
          active.set(e.pointerId,e.clientX);
          const other=[...active].find(([k])=>k!==e.pointerId)?.[1];
          if(other==null)zoom(1,.5,(e.clientX-prev)/box.width);
          else if(Math.abs(prev-other)>8)zoom(Math.abs(e.clientX-other)/Math.abs(prev-other),clamp(((prev+other)/2-box.left)/box.width,0,1));
        }}>{expanded&&graph(lo,hi,id+"big")}</div>
      {legend()}
      <div className="pcs-row"><button onClick={()=>zoom(.5)}>－</button><button onClick={()=>setRange(null)}>全時間</button><button onClick={()=>zoom(2)}>＋</button></div>
      <p>2本指で拡大・縮小、横にスライドして時間を移動</p>
    </dialog>
  </section>;
}
