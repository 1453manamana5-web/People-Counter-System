import {useId,useRef,useState} from "react";
type Point = {at:number;occupancy:number};
export type Line = {name:string; points:Point[];color?:string; dashed?:boolean};
const time = new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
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
    let low=data[i],high=low;
    for(const p of data.slice(i,i+stride)){
      if(p.occupancy<low.occupancy)low=p;
      if(p.occupancy>high.occupancy)high=p;
    }
    out.push(...[low,high].sort((a,b)=>a.at-b.at));
  }
  out.push(data.at(-1)!);
  return out;
}
export function Trend({lines,from,to,title="滞在人数の推移"}:{lines:Line[];from:number;to:number;title?:string}){
  const id=useId(), dialog=useRef<HTMLDialogElement>(null);
  const [range,setRange]=useState<[number,number]|null>(null);
  const fingers=useRef(new Map<number,number>());
  const end=Math.max(to,from+1000);
  const [lo,hi]=range??[from,end];
  function zoom(scale:number,center=.5,move=0){
    const span=hi-lo,width=clamp(span/scale,Math.min(60000,end-from),end-from);
    const left=clamp(lo+(span-width)*center-span*move,from,end-width);
    setRange([left,left+width]);
  }
  const seconds=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  function graph(start:number,finish:number,key:string){
    const groups=lines.map(line=>plotRows(line.points,start,finish));
    let top=1,bottom=0;
    for(const list of groups)for(const p of list){top=Math.max(top,p.occupancy);bottom=Math.min(bottom,p.occupancy);}
    const step=Math.max(1,Math.ceil((top-bottom)/4));
    const x=(at:number)=>4+92*(at-start)/(finish-start);
    const y=(v:number)=>90-80*(v-bottom)/(4*step);
    return <div className="trend-plot" data-lux-start={start} data-lux-end={finish} role="img" aria-label={title}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={key} x2="0" y2="1"><stop stopColor="#258aff" stopOpacity=".32"/><stop offset="1" stopColor="#258aff" stopOpacity=".02"/></linearGradient></defs>
        {[0,1,2,3,4].map(v=><path key={v} d={"M4 "+(90-v*20)+"H96"} stroke="#cfdff2" vectorEffect="non-scaling-stroke"/>)}
        {groups.map((pts,i)=>{
          if(!pts.length)return null;
          const coords=pts.map(p=>x(p.at)+","+y(p.occupancy)).join(" ");
          return <g key={i}>{lines.length===1&&<polygon points={coords+" "+x(pts.at(-1)!.at)+",90 "+x(pts[0].at)+",90"} fill={"url(#"+key+")"}/>}
            <polyline points={coords} stroke={lines[i].color??"#075af7"} vectorEffect="non-scaling-stroke" strokeDasharray={lines[i].dashed?"6 5":undefined} strokeWidth="2.5" fill="none" strokeLinejoin="round"/></g>
        })}
      </svg>
      {[0,1,2,3,4].map(v=><span key={v} style={{top:(90-v*20)+"%",right:"97%"}}>{bottom+v*step}</span>)}
      {(finish-start<240000?[0,2,4]:[0,1,2,3,4]).map(v=><span key={v} style={{bottom:0,left:(4+v*23)+"%"}}>{(finish-start<240000?seconds:time).format(start+(finish-start)*v/4)}</span>)}
      {lines.length===1&&groups[0].length>0&&<strong style={{top:y(groups[0].at(-1)!.occupancy)+"%",left:"96%"}}>{groups[0].at(-1)!.occupancy}</strong>}
    </div>;
  }
  return <section className="trend" data-lux-focus="graph">
    <button className="trend-open" onClick={()=>{setRange(null);dialog.current?.showModal()}} aria-label={title+"を拡大"}>
      <b>{title}<span aria-hidden="true">⤢</span></b>{graph(from,end,id+"mini")}
    </button>
    {lines.length>1&&<p>{lines.map(line=><span style={{color:line.color}} key={line.name}> ━ {line.name}　</span>)}</p>}
    <dialog className="expanded" ref={dialog} onClose={()=>fingers.current.clear()}>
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
        }}>{graph(lo,hi,id+"big")}</div>
      <div className="pcs-row"><button onClick={()=>zoom(.5)}>－</button><button onClick={()=>setRange(null)}>全時間</button><button onClick={()=>zoom(2)}>＋</button></div>
      <p>2本指で拡大・縮小、横にスライドして時間を移動</p>
    </dialog>
  </section>;
}
