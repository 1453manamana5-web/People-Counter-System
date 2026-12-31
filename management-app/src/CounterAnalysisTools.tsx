import {luxRange} from "./luxnora/assistant";
import type {Plan} from "./luxnora/language";
import {useEffect,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {dateText,download,graphImage,reportRange,visitCsv,backupFile} from "./counterReport";
import type {analyze,CounterOperation,CounterMode} from "./counterManagementData";

type Analysis=ReturnType<typeof analyze>;
type Range={start:number;end:number};
const jstInput=(at:number)=>new Date(at+32400000).toISOString().slice(0,16);
export function CounterAnalysisTools({printOnly,onPrinted,report,rows,from,to,mode,scope,name,venue,current,luxPeriod,luxStamp,onSelectAt}: {
  printOnly?:boolean;onPrinted?:()=>void;report:Analysis; rows:CounterOperation[]; from:number;to:number;mode:CounterMode;scope:string;
  name:string;venue?:string;current:boolean;luxPeriod?:Plan["period"];luxStamp?:number;onSelectAt?:(at:number|undefined)=>void;
}) {
  const [period,setPeriod]=useState(luxPeriod!==undefined?"lux":"all");
  const [custom,setCustom]=useState<Range|null>(null);
  const [notice,setNotice]=useState("");
  const print=useRef<HTMLElement>(null);
  const [cursor,setCursor]=useState<number|null>(null);
  useEffect(()=>{
    document.body.classList.add("cm-report-ready");
    return ()=>{if(!document.querySelector(".cm-print-report"))document.body.classList.remove("cm-report-ready");};
  },[]);
  useEffect(()=>{
    if(luxPeriod!==undefined){setPeriod("lux");setCursor(null);}
  },[luxPeriod,luxStamp]);
  const requested=luxPeriod!==undefined&&period==="lux"?luxRange(luxPeriod,from,to):null;
  const start=requested?.from??(period==="15"?Math.max(from,to-15*60000):period==="60"?Math.max(from,to-3600000):period==="custom"?Math.max(from,custom?.start??from):from);
  const end=requested?.to??(period==="custom"?Math.min(to,custom?.end??to):to);
  const range=useMemo(()=>reportRange(report,start,end,requested?.untilExclusive),[report.timeline,report.effective,start,end,requested?.untilExclusive]);
  const {valid,series,first,records,entries,exits,peak,last,hours}=range;
  // Keep the full-resolution plot stable when only the slider moves.
  const {graph,x,y,path}=useMemo(()=>{
    const graph=[{at:start,occupancy:first},...series,{at:end,occupancy:last}];
    const min=graph.reduce((value,point)=>Math.min(value,point.occupancy),0);
    const max=graph.reduce((value,point)=>Math.max(value,point.occupancy),1);
    const x=(at:number)=>30+(at-start)*530/Math.max(1,end-start);
    const y=(people:number)=>125-(people-min)*105/(max-min);
    const path=graph.reduce((line,point,index)=>index===0?"M"+x(point.at)+" "+y(point.occupancy):line+"H"+x(point.at)+"V"+y(point.occupancy),"");
    return {graph,x,y,path};
  },[series,first,last,start,end]);
  const duration=(end-start)/3600000;
  const mean=period==="all"?(report.sumAverage??(current?report.estimate:null)):null;
  const highlighted=Math.min(cursor??0,graph.length-1);
  const selectedTime=valid&&cursor!==null?graph[highlighted].at:undefined;
  useEffect(()=>{onSelectAt?.(selectedTime);},[onSelectAt,selectedTime]);
  useEffect(()=>()=>onSelectAt?.(undefined),[onSelectAt]);
  const items=[
    ["累計入場",entries+"回"],["累計退場",exits+"回"],["区間終了時の滞在",last+"人"],["最大滞在",peak.occupancy+"人"],
    ["平均滞在",mean==null?"算出不可":(mean/60000).toFixed(1)+"分 "+(report.sumAverage==null?"（暫定）":"（確定）")],
    ["1時間あたりの入場",valid?(entries/duration).toFixed(1)+"回":"—"],
  ];
  const key="counter-"+scope+"-"+mode;
  async function png(){
    try{download(await graphImage(range,name),key+".png");}
    catch(error){setNotice(error instanceof Error?error.message:"グラフ画像を保存できませんでした。");}
  }
  return <section className="cm-section cm-analysis-tools" data-lux-focus="range">
    {printOnly?<button disabled={!valid} onClick={()=>{
      if(!print.current)return;
      document.body.classList.add("lux-printing");print.current.classList.add("lux-print-active");
      try{window.print();onPrinted?.();}finally{document.body.classList.remove("lux-printing");print.current?.classList.remove("lux-print-active");}
    }}>{valid?dateText(start)+" – "+dateText(end)+" を印刷・PDF保存":"対象期間に計測がありません"}</button>:<>
    <div className="cm-section-top"><div><h2>期間別の集計</h2><p className="cm-caption">{valid?dateText(start)+" – "+dateText(end):"集計期間がありません"}</p></div>
      <label>表示期間 <select value={period} onChange={e=>{setPeriod(e.target.value);setCursor(null);}}><option value="all">選択中の開催日</option><option value="15">直近15分</option><option value="60">直近1時間</option><option value="custom">任意期間</option>{luxPeriod!==undefined&&<option value="lux">Luxnoraの指定期間</option>}</select></label></div>
    {period==="custom"&&<form className="cm-form" onSubmit={e=>{
      e.preventDefault();const fields=new FormData(e.currentTarget);
      const a=Date.parse(String(fields.get("start"))+":00+09:00"),b=Date.parse(String(fields.get("end"))+":00+09:00");
      if (!Number.isFinite(a)||!Number.isFinite(b)||a>=b) return setNotice("終了を開始より後に指定してください。");
      setNotice("");setCustom({start:a,end:b});setCursor(null);
    }}><label>開始（JST）<input type="datetime-local" name="start" required defaultValue={jstInput(start)}/></label>
      <label>終了（JST）<input type="datetime-local" name="end" required defaultValue={jstInput(end)}/></label><button>期間を適用</button></form>}
    {valid&&<dl className="cm-event-times">{items.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {valid&&<figure className="cm-plot cm-range-plot">
      <svg viewBox="0 0 585 150" role="img" aria-label="選択期間の滞在人数">
        <path className="cm-axis" d={"M30 "+y(0)+"H560"}/><path className="cm-line" d={path}/>
        <circle cx={x(graph[highlighted].at)} cy={y(graph[highlighted].occupancy)} r="4" fill="#1b639d"/>
      </svg>
      <label>グラフ上の時刻 <input type="range" min="0" max={graph.length-1} value={highlighted} onChange={e=>setCursor(Number(e.target.value))}/></label>
      <output>{dateText(graph[highlighted].at)} · {graph[highlighted].occupancy}人</output>
    </figure>}
    <div className="cm-form">
      <button disabled={!valid} onClick={()=>download(visitCsv(records),key+".csv")}>期間のCSV</button>
      <button disabled={!valid} onClick={png}>グラフPNG</button>
      <button disabled={!valid} onClick={()=>{if(print.current){window.print();}}}>報告書を印刷・PDF保存</button>
      <button onClick={()=>download(backupFile(scope,mode,name,venue,from,to,rows),key+".json")}>開催日のJSONバックアップ</button>
    </div>
    {notice&&<p role="status" className="cm-warning">{notice}</p>}
    </>}
    {createPortal(<section ref={print} className="cm-print-report">
      <h1>開催実績報告書</h1><p>{name}{venue?" · "+venue:""}　{mode==="live"?"本番":"試験"}</p>
      <p>{valid?dateText(start)+" – "+dateText(end):"—"} （日本時間）</p>
      <table><tbody>{items.map(([label,value])=><tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody></table>
      <p>{current?"入退場は実際の通過時刻に基づく集計です。":"端末状態または未同期の記録により、集計が変わる場合があります。"}</p>
      <h2>時間帯別の入退場（選択期間）</h2>
      <table><thead><tr><th>時間帯</th><th>入場</th><th>退場</th></tr></thead><tbody>{hours.map(([at,slot])=><tr key={at}><th>{dateText(at)}</th><td>{slot.in}</td><td>{slot.out}</td></tr>)}</tbody></table>
    </section>,document.body)}
  </section>;
}
