import {useId,useState} from "react";
import {createPortal} from "react-dom";
import type {Insight} from "./insights";

export function InsightView({insight}:{insight:Insight}) {
  const id=useId();
  const [printing,setPrinting]=useState(false);
  const {title,kind,points,unit,report,partial}=insight;
  const coverage=partial?"暫定集計。通信未確認、未同期または欠損により集計が変わる場合があります。":"取得済みの記録に基づく集計です。";
  if(kind==="report") {
    if(!report)return <p>報告書を作成できる開催日の記録を取得できていません。</p>;
    const content=<article>
      <h2>{title}</h2><p>{report.name} {report.date} · {report.mode==="live"?"本番":"試験"}</p>
      <p>{report.range}（日本時間）</p><p>{coverage}</p>
      <dl><dt>累計来場・入場（再入場を含む）</dt><dd>{report.entries}回</dd><dt>退場</dt><dd>{report.exits}回</dd>
      <dt>最大同時滞在</dt><dd>{report.peak==null?"不明":report.peak+"人"}</dd>
      <dt>平均滞在時間</dt><dd>{report.average==null?"算出不可":(report.average/60000).toFixed(1)+"分（"+(report.provisional?"暫定":"確定")+"）"}</dd>
      <dt>整合性の指摘</dt><dd>{report.issues}件</dd></dl>
      <h3>時間帯別分析</h3>
      {report.slots.length?<table><thead><tr><th>開始枠（JST）</th><th>入場</th><th>退場</th><th>最大滞在</th></tr></thead>
      <tbody>{report.slots.map(slot=><tr key={slot.at}><th scope="row">{slot.label}</th><td>{slot.entries}</td><td>{slot.exits}</td><td>{slot.peak}</td></tr>)}</tbody></table>:<p>表示できる通過記録がありません。</p>}
      <h3>端末の異常・復旧</h3><p>受信した端末の最新報告を表示します。</p>
      <ul>{[...report.terminals,...report.recovery].map((text,i)=><li key={i}>{text}</li>)}</ul>
      <h3>Luxnoraの分析</h3><p>{report.summary}</p>
    </article>;
    return <div className="lux-insight">{content}<button disabled={printing} onClick={()=>{
      const node=document.getElementById("lux-print-"+id);
      if(!node)return;
      setPrinting(true);
      document.body.classList.add("lux-printing");
      node.classList.add("lux-print-active");
      try{window.print();}finally{
        node.classList.remove("lux-print-active");
        document.body.classList.remove("lux-printing");
        setPrinting(false);
      }
    }}>印刷・PDF保存</button>{createPortal(<section id={"lux-print-"+id} className="cm-print-report lux-print-document">{content}</section>,document.body)}</div>;
  }
  const numeric=points.filter(point=>point.value!=null);
  const min=numeric.reduce((lo,p)=>Math.min(lo,p.value!),0);
  const max=numeric.reduce((hi,p)=>Math.max(hi,p.value!),1);
  const y=(value:number)=>92-78*(value-min)/(max-min);
  const state=(value:number|null)=>value==null?"未確認":kind==="stations"?(value?"稼働":"停止"):value+unit;
  const line=kind==="cumulative"||kind==="occupancy";
  const start=points[0]?.at,end=points.at(-1)?.at;
  const x=(i:number)=>{
    const at=points[i].at;
    return 8+304*(at!=null&&start!=null&&end!=null&&end>start?(at-start)/(end-start):i/Math.max(1,points.length-1));
  };
  return <figure className="lux-insight"><figcaption>{title}</figcaption><p>{coverage}</p>
    {!numeric.length?<p>表示できるデータがありません。</p>:<svg viewBox="0 0 320 104" role="img" aria-label={title+"。値は下のデータ表でも確認できます。"}>
      <path d={`M4 ${y(0)}H316`} stroke="currentColor" opacity=".3"/>
      {line?<path fill="none" stroke="currentColor" strokeWidth="2" d={points.map((p,i)=>i?`H${x(i)}V${y(p.value!)}`:`M${x(i)} ${y(p.value!)}`).join("")}/>:
        points.map((p,i)=>p.value==null?null:<rect key={i} x={4+i*312/points.length} y={y(p.value)} width={Math.max(1,280/points.length)} height={Math.max(1,y(0)-y(p.value))} fill="currentColor"><title>{p.label} {state(p.value)}</title></rect>)}
    </svg>}
    {!!points.length&&<details><summary>データ表</summary><table><thead><tr><th>項目</th><th>値</th></tr></thead><tbody>
      {points.map((p,i)=><tr key={i}><th scope="row">{p.label}</th><td>{state(p.value)}</td></tr>)}
    </tbody></table></details>}
  </figure>;
}
