import type {ManagementPrompt,Choice} from "./luxnora/ManagementReview";
import {ManagementReview} from "./luxnora/ManagementReview";
import {Trend,type Line} from "./Trend";
import {memo,useEffect,useMemo,useRef,useState} from "react";
import type {SeriesAndDays} from "./counterEvents";
import type {Day} from "./counterLifecycle";
import {readComparisonDays} from "./counterComparisonData";
import {aggregateComparison,fiscalYear,hourMs,type ComparisonDay} from "./counterComparisonMetrics";
import {csv} from "./counterManagementData";

type Dataset={key:string;name:string;title:string;days:Day[]};
type AnnualDataset=Dataset & {year:number};
type DisplayRow={key:string;title:string;days:ComparisonDay[]};
type Snapshot={at:number;groups:DisplayRow[]};
const dateTime=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",dateStyle:"short",timeStyle:"short"});
const numberText=new Intl.NumberFormat("ja-JP",{maximumFractionDigits:1});
const metric=(value:number|null)=>value===null?"—":numberText.format(value);

function datasets(catalog:SeriesAndDays):Dataset[] {
  const byEvent=new Map<string,Day[]>();
  for (const day of catalog.days) {
    const rows=byEvent.get(day.eventId)??[];
    rows.push(day);
    byEvent.set(day.eventId,rows);
  }
  return catalog.series.flatMap(series=>{
    const days=byEvent.get(series.id)?.sort((a,b)=>a.date.localeCompare(b.date));
    return days?.length?[{key:series.id,name:series.name,title:series.name+" · "+days[0].date,days}]:[];
  }).sort((a,b)=>b.days[0].date.localeCompare(a.days[0].date));
}

function annualDatasets(events:Dataset[]):AnnualDataset[] {
  return events.flatMap(event=>{
    const byYear=new Map<number,Day[]>();
    for (const day of event.days) {
      const year=fiscalYear(day.date),days=byYear.get(year)??[];
      days.push(day);
      byYear.set(year,days);
    }
    return [...byYear].map(([year,days])=>({key:year+"/"+event.key,name:event.name,
      title:year+"年度 · "+event.name+" · "+days[0].date,days,year}));
  }).sort((a,b)=>b.year-a.year);
}

function coverage(row:DisplayRow) {
  const summary=aggregateComparison(row.days);
  const unavailable=row.days.filter(day=>day.status==="unavailable").length;
  const unopened=row.days.filter(day=>day.status==="unopened").length;
  const provisional=summary.loaded-summary.verified;
  const state=[summary.verified?summary.verified+"日確定":"",provisional?provisional+"日暫定":"",
    unopened?unopened+"日未開場":"",unavailable?unavailable+"日取得不可":""].filter(Boolean).join(" / ");
  return {...summary,state};
}

type View="day"|"year";
async function loadComparison(catalog:SeriesAndDays,plan:Dataset[],view:View,average:boolean,signal:AbortSignal):Promise<Snapshot>{
  const groups:DisplayRow[]=[];
  for (const item of plan) {
    const days=await readComparisonDays(item.days,signal);
    signal.throwIfAborted();
    groups.push({key:item.key,title:item.title,days});
  }
  if(average&&view==="year"){
    const loaded=new Map(groups.flatMap(g=>g.days).map(d=>[d.id,d]));
    const earlier=catalog.days.filter(d=>d.stage==="finished"&&d.date<plan[0].days[0].date);
    const extra=await readComparisonDays(earlier.filter(d=>!loaded.has(d.id)),signal);
    signal.throwIfAborted();
    for(const d of extra)loaded.set(d.id,d);
    groups.push({key:"mean",title:"過去平均",days:earlier.map(d=>loaded.get(d.id)!)});
  }
  return {at:Date.now(),groups};
}
function comparisonRows(snapshot:Snapshot|null,view:View,allDays:boolean){
  const rows=snapshot?.groups.filter(g=>g.key!=="mean").flatMap(group=>view==="day"&&!allDays
    ? group.days.map(day=>({key:day.id,title:day.date,days:[day]})): [group])??[];
  return rows.map(row=>({...row,result:coverage(row)}));
}
function exportComparison(snapshot:Snapshot,view:View,allDays:boolean){
    const summaries=comparisonRows(snapshot,view,allDays);
    const data=csv([["本番のみ","集計取得時刻（JST）",dateTime.format(snapshot.at)],
      ["集計対象","確定日数","記録取得日数","対象日数","累計入場（回）","累計退場（回）","開場時間（時間）",
        "1時間あたり入場（回）","最大滞在（人）","最大滞在時刻（JST）","確定平均滞在（分）","整合性の指摘（件）","データ状態"],
      ...summaries.map(({title,result:r})=>[title,r.verified,r.loaded,r.expected,r.loaded?r.entries:null,r.loaded?r.exits:null,
        r.loaded?r.duration/hourMs:null,r.rate,r.loaded?r.peak:null,r.peakAt===null?null:dateTime.format(r.peakAt),
        r.average===null?null:r.average/60000,r.issues,r.state])]);
    const url=URL.createObjectURL(new Blob([data],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");
    link.href=url;link.download="counter-"+(view==="year"?"annual":"days")+"-live.csv";
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
}

export function ComparisonReview({prompt,catalog,selectedId,canAct}:{
  prompt:ManagementPrompt;catalog:SeriesAndDays;selectedId?:string;canAct:()=>boolean
}){
  const a=prompt.action;
  const [first,setFirst]=useState<string>();
  const [second,setSecond]=useState<string>();
  const [busy,setBusy]=useState(false);
  const abort=useRef<AbortController|null>(null);
  useEffect(()=>()=>abort.current?.abort(),[]);
  if(a.op!=="compare")return null;
  const events=datasets(catalog);
  const annual=annualDatasets(events);
  const byYear=a.basis==="year";
  const options=byYear?annual:events;
  const years=Array.from(prompt.source.normalize("NFKC").matchAll(/(\d{4})年度?/g),m=>Number(m[1]));
  const identity=(item:Dataset)=>JSON.stringify([item.key,item.title,item.days.map(d=>d.id)]);
  const candidates=(name?:string,year?:number)=>options.filter(t=>
    (!name||t.name===name)&&(!year||fiscalYear(t.days[0].date)===year));
  const primary=candidates(a.name,years[0]);
  const current=primary.filter(t=>t.days.some(d=>d.eventId===selectedId));
  const chosen=first===undefined?(primary.length===1?primary[0]:!a.name&&current.length===1?current[0]:undefined)
    :primary.find(t=>identity(t)===first);
  const alternatives=candidates(a.other,years[1]).filter(t=>t.key!==chosen?.key);
  const other=second===undefined?(alternatives.length===1?alternatives[0]:undefined):alternatives.find(t=>identity(t)===second);
  const plan=chosen?(byYear?(other?[chosen,other]:[]):[chosen]):[];
  const choose=(title:string,items:Dataset[],value:Dataset|undefined,set:(value:string)=>void)=>
    <label>{title}<select disabled={busy} value={value?identity(value):""} onChange={e=>set(e.target.value)}>
      <option value="">選択してください</option>
      {items.map(t=><option key={t.key} value={identity(t)}>{t.title}</option>)}
    </select></label>;
  const disabled=!primary.length||byYear&&!alternatives.length?"該当する比較対象がありません。":
    !plan.length?"比較対象を選択してください。":"";
  const target:Choice={key:"compare",label:"本番の集計"+(byYear&&a.average?"（過去平均を含む）":""),match:true,
    detail:plan.map(t=>t.title).join(" と "),disabled,
    run:async()=>{
      const controller=new AbortController();
      abort.current=controller;
      const result=await loadComparison(catalog,plan,a.basis,a.average,controller.signal);
      if(!canAct()||controller.signal.aborted)return {ok:false,text:"接続または権限が変わりました。"};
      const rows=comparisonRows(result,a.basis,false);
      if(!rows.some(r=>r.result.loaded))return {ok:false,text:"対象の本番記録を取得できませんでした。"};
      const lines=rows.map(({title,result:r})=>title+" · "+(r.loaded?"入場 "+r.entries+"回、退場 "+r.exits+"回、最大滞在 "+r.peak+"人":"記録なし")+"（"+r.state+"）");
      const mean=result.groups.find(t=>t.key==="mean");
      if(mean){
        const r=coverage(mean);
        lines.push("過去平均 · 1時間あたりの入場 "+metric(r.rate)+"回（"+r.state+"）");
      }
      if(a.exportCsv)exportComparison(result,a.basis,false);
      return {ok:true,text:(a.exportCsv?"比較結果のCSVダウンロードを開始しました。":"比較結果")+"\n"+lines.join("\n")};
    }};
  return <ManagementReview {...prompt} busy={value=>{setBusy(value);prompt.busy(value)}} canAct={canAct}
    fields={<>{(!chosen||primary.length>1||first!==undefined)&&choose("対象イベント",primary,chosen,v=>{setFirst(v);setSecond(undefined)})}
      {byYear&&(!other||alternatives.length>1||second!==undefined)&&choose("比較先",alternatives,other,setSecond)}</>}
    choices={[target]} button={a.exportCsv?"比較してCSVを保存":"比較を実行"}/>;
}

export function CounterComparison({catalog,initialSeriesId,initialView,initialAverage=false}:{initialAverage?:boolean;catalog:SeriesAndDays;initialSeriesId?:string;initialView?:"day"|"year"}) {
  const events=useMemo(()=>datasets(catalog),[catalog]);
  const annual=useMemo(()=>annualDatasets(events),[events]);
  const [view,setView]=useState<"day"|"year">(initialView??"day");
  useEffect(()=>{if(initialView)setView(initialView);},[initialView]);
  const [eventKey,setEventKey]=useState(initialSeriesId??"");
  const [annualKeys,setAnnualKeys]=useState<[string,string]>(["",""]);
  const [average,setAverage]=useState(initialAverage);
  const [allDays,setAllDays]=useState(false);
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const flight=useRef<AbortController|null>(null);
  useEffect(()=>()=>flight.current?.abort(),[]);
  const selected=events.find(item=>item.key===eventKey)??events[0];
  const primary=annual.find(item=>item.key===annualKeys[0])??annual.find(item=>item.key===item.year+'/'+initialSeriesId)??annual[0];
  const alternatives=annual.filter(item=>item.key!==primary?.key);
  const secondary=alternatives.find(item=>item.key===annualKeys[1])??alternatives[0];
  const appointment=[selected,primary,secondary].map(item=>item?.key+":"+item?.title+":"+item?.days.map(day=>day.id).join(",")).join("|");
  useEffect(()=>{clear();},[appointment]);

  function clear() {
    flight.current?.abort();
    flight.current=null;
    setPending(false);
    setSnapshot(null);
    setError("");
  }
  async function load() {
    const plan=view==="day"?[selected]:[primary,secondary];
    if (plan.some(item=>!item) || flight.current) return;
    const controller=new AbortController();
    flight.current=controller;
    setPending(true);setError("");setSnapshot(null);
    try {
      setSnapshot(await loadComparison(catalog,plan,view,average,controller.signal));
    } catch {
      if (!controller.signal.aborted) setError("集計を取得できませんでした。通信を確認して再試行してください。");
    } finally {
      if (flight.current===controller) {flight.current=null;setPending(false);}
    }
  }
  const summaries=comparisonRows(snapshot,view,allDays);
  const maxRate=Math.max(1,...summaries.map(({result})=>result.rate??0));
  function exportCsv() {
    if (!snapshot) return;
    exportComparison(snapshot,view,allDays);
  }

  return <section className="cm-section" aria-labelledby="cm-comparison-title">
    <h2 id="cm-comparison-title">開催日・年度の比較</h2>
    {view==="year"&&<label><input type="checkbox" checked={average} onChange={e=>{clear();setAverage(e.target.checked)}}/> 過去平均を重ねる（基準の開催日より前に終了した全開催日の記録を取得）</label>}
    <p className="cm-caption">人数カウントの本番記録を使用します。入退場は再入場を含む回数です。</p>
    {!events.length?<p className="cm-empty">人数カウント専用イベントを作成すると比較できます。</p>:<>
      <div className="cm-form">
        <label>比較方法
          <select value={view} onChange={event=>{clear();setView(event.target.value==="year"?"year":"day");}}>
            <option value="day">開催日別・全日程</option><option value="year">2つのイベント・年度</option>
          </select>
        </label>
        {view==="day"?<label>対象イベント<select value={selected?.key??""}
          onChange={event=>{clear();setEventKey(event.target.value);}}>
          {events.map(item=><option key={item.key} value={item.key}>{item.title}</option>)}
        </select></label>:<>
          <label>対象年度・イベント<select value={primary?.key??""}
            onChange={event=>{clear();setAnnualKeys([event.target.value,annualKeys[1]]);}}>
            {annual.map(item=><option key={item.key} value={item.key}>{item.title}</option>)}
          </select></label>
          <label>比較する年度・イベント<select value={secondary?.key??""} disabled={!alternatives.length}
            onChange={event=>{clear();setAnnualKeys([annualKeys[0],event.target.value]);}}>
            {!alternatives.length&&<option value="">比較できる別のイベントがありません</option>}
            {alternatives.map(item=><option key={item.key} value={item.key}>{item.title}</option>)}
          </select></label>
        </>}
        <button type="button" disabled={pending||(view==="year"?!secondary:!selected)} onClick={()=>void load()}>
          {pending?"取得中…":snapshot?"最新の記録で再集計":"比較を表示"}
        </button>
      </div>
      {view==="year"&&<p className="cm-caption">年度は4月から翌年3月です。選んだ2つのイベントを、実際の開場時間で比較します。</p>}
      {error&&<p role="alert" className="cm-warning">{error}</p>}
      {pending&&<p role="status" className="cm-caption">開催日ごとの集計を取得しています。</p>}
    </>}
    {snapshot&&<>
      <div className="cm-form">
        {view==="day"&&<label>表示範囲<select value={allDays?"all":"each"} onChange={event=>setAllDays(event.target.value==="all")}>
          <option value="each">開催日ごと</option><option value="all">全日程の合計</option>
        </select></label>}
        <button type="button" onClick={exportCsv}>比較結果のCSV</button>
      </div>
      <ComparisonPlot groups={snapshot.groups}/><p className="cm-caption">取得日時 {dateTime.format(snapshot.at)}（日本時間）</p>
      {summaries.some(({result})=>result.verified<result.expected)&&<p className="cm-warning" role="status">
        暫定値を含みます。取得できた開場日の小計を表示し、未同期・欠損・未開場の記録がある場合は変わることがあります。
      </p>}
      <div className="cm-table-wrap" tabIndex={0} role="region" aria-label="比較結果">
        <table><thead><tr><th scope="col">対象</th><th scope="col">取得状況</th><th scope="col">累計入場</th>
          <th scope="col">累計退場</th><th scope="col">開場時間</th><th scope="col">1時間あたり入場</th>
          <th scope="col">最大滞在</th><th scope="col">確定平均滞在</th></tr></thead>
          <tbody>{summaries.map(({key,title,result:r})=><tr key={key}>
            <th scope="row">{title}</th><td>{r.loaded}/{r.expected}日取得<br/>{r.state}{r.issues>0&&<><br/>整合性の指摘 {r.issues}件</>}</td>
            <td>{r.loaded?metric(r.entries)+"回":"—"}</td><td>{r.loaded?metric(r.exits)+"回":"—"}</td>
            <td>{r.loaded?metric(r.duration/hourMs)+"時間":"—"}</td><td>{metric(r.rate)}{r.rate!==null?"回":""}</td>
            <td>{r.loaded?metric(r.peak)+"人":"—"}{r.peakAt!==null&&<><br/>{dateTime.format(r.peakAt)}</>}</td>
            <td>{r.average===null?"算出不可":metric(r.average/60000)+"分"}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <h3>1時間あたりの入場回数</h3>
      <dl className="cm-definition">{summaries.map(({key,title,result:r})=><div key={key} style={{display:"contents"}}>
        <dt>{title}</dt><dd>{r.rate===null?"算出不可":<><meter style={{width:"min(55%, 240px)",marginInlineEnd:"0.5rem"}}
          min={0} max={maxRate} value={r.rate} aria-label={title+"の1時間あたり入場回数"}/>{metric(r.rate)}回</>}</dd>
      </div>)}</dl>
      <p className="cm-caption">平均滞在時間は、対象の全開催日が確定した場合に、総滞在時間を累計入場回数で割って計算します。</p>
    </>}
  </section>;
}

// Align by the time on the event clock in Japan. Outside opening hours there is
// no sample, so closed venues do not dilute the mean.
const ComparisonPlot=memo(function ComparisonPlot({groups}:{groups:DisplayRow[]}){
  const lines:Line[]=[];
  const minute=60000;
  for(const [i,group] of groups.entries()){
    const sums=new Map<number,{sum:number;n:number}>();
    for(const day of group.days){
      if(!("bounds" in day)||!day.bounds||!day.timeline)continue;
      const midnight=Date.parse(day.date+"T00:00:00+09:00");
      let pos=0,count=0;
      for(let t=Math.ceil((day.bounds.from-midnight)/minute)*minute;t<=Math.min(86400000,day.bounds.to-midnight);t+=minute){
        while(pos<day.timeline.length&&day.timeline[pos].at<=midnight+t)count=day.timeline[pos++].occupancy;
        const at=t-32400000,row=sums.get(at)??{sum:0,n:0};
        sums.set(at,{sum:row.sum+count,n:row.n+1});
      }
    }
    const points=[...sums].sort(([a],[b])=>a-b).map(([at,v])=>({at,occupancy:Math.round(v.sum/v.n*10)/10}));
    if(points.length)lines.push({name:group.title,points,color:group.key==="mean"?"#753bb7":["#0756d9","#ba4b07"][i],dashed:group.key==="mean"});
  }
  if(!lines.length)return null;
  return <><Trend title="同じ時刻の滞在人数" lines={lines} from={Math.min(...lines.map(l=>l.points[0].at))} to={Math.max(...lines.map(l=>l.points.at(-1)!.at))}/>
    <p className="cm-caption">開場中の各日を1分ごとに集計。複数日ある場合は同時刻の平均値です。{groups.length!==lines.length?"表示できない系列があります。":""}</p></>;
});
