import {csv,type CounterMode,type CounterOperation,type EffectiveCounterPassage,type analyze} from "../../counter-app/public/people-counter/ledger.mjs";

type Analysis=ReturnType<typeof analyze>;
const formatter=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
export const dateText=(at:number)=>formatter.format(at);

// Use the same interval and ledger for manual reports, spoken requests and downloads.
// A fixed end such as noon belongs to the following period. A live end is inclusive.
export function reportRange(report:Analysis,start:number,end:number,untilExclusive=false){
  const valid=Number.isFinite(start)&&Number.isFinite(end)&&end>start;
  const within=(at:number)=>at>=start&&(at<end||at===end&&!untilExclusive);
  const series=valid?report.timeline.filter(point=>within(point.at)):[];
  const first=report.timeline.reduce((value,point)=>point.at<start?point.occupancy:value,0);
  const records=valid?report.effective.filter(row=>within(row.at)&&!row.invalid&&row.person==="visitor"):[];
  const slots=new Map<number,{in:number;out:number}>();
  let entries=0,exits=0;
  for(const row of records){
    const hour=Math.floor(row.at/3600000)*3600000;
    const slot=slots.get(hour)??{in:0,out:0};
    slot[row.direction]++;
    slots.set(hour,slot);
    if(row.direction==="in")entries++;
    else if(row.direction==="out")exits++;
  }
  const hours=[...slots].sort(([a],[b])=>a-b);
  const peak=series.reduce((state,point)=>point.occupancy>state.occupancy?point:state,{at:start,occupancy:first});
  const last=series.at(-1)?.occupancy??first;
  return {valid,start,end,series,first,records,entries,exits,peak,last,hours};
}
export type ReportRange=ReturnType<typeof reportRange>;

export function confidence(row:EffectiveCounterPassage){
  const score=row.source==="auto"&&row.reason?.match(/^認識信頼度 (\d{1,3}(?:\.\d+)?)%$/)?.[1];
  return score?score+"%":"—";
}
const csvBlob=(content:string)=>new Blob([content],{type:"text/csv;charset=utf-8"});
export function visitCsv(records:EffectiveCounterPassage[]){
  return csvBlob(csv([["日時（UTC）","記録","区分"],...records.map(row=>[
    new Date(row.at).toISOString(),row.direction==="in"?"入場":"退場",row.source==="auto"?"自動":"手動"])]));
}
export function passageCsv(records:EffectiveCounterPassage[]){
  return csvBlob(csv([["記録ID","日時（UTC）","方向","区分","無効","認識信頼度"],...records.map(row=>
    [row.originalId,new Date(row.at).toISOString(),row.direction==="in"?"入場":"退場",row.person==="staff"?"部員":"来場者",row.invalid?"無効":"",confidence(row)])]));
}
export function backupFile(scope:string,mode:CounterMode,name:string,venue:string|undefined,from:number,to:number,rows:CounterOperation[]){
  return new Blob([JSON.stringify({schema:"counter-day-backup",version:1,scope,mode,name,venue,
    savedAt:Date.now(),window:{from,to},operations:rows},null,2)],{type:"application/json"});
}
export function download(contents:Blob,name:string){
  const url=URL.createObjectURL(contents);
  const anchor=document.createElement("a");
  try{
    anchor.download=name;
    anchor.href=url;
    document.body.append(anchor);
    anchor.click();
  }finally{
    anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
  }
}
export async function graphImage({valid,start,end,series,first}:ReportRange,name:string):Promise<Blob>{
  if(!valid)throw new Error("集計期間がありません。");
  const canvas=document.createElement("canvas");
  canvas.width=1100;canvas.height=560;
  const ctx=canvas.getContext("2d");
  if(!ctx)throw new Error("このブラウザではグラフ画像を生成できません。");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,1100,560);
  ctx.fillStyle="#20272b";ctx.font="24px sans-serif";ctx.fillText("滞在人数の推移",42,45);
  ctx.font="15px sans-serif";ctx.fillText(name+" · "+dateText(start)+"–"+dateText(end),42,73,990);
  const lo=series.reduce((a,b)=>Math.min(a,b.occupancy),Math.min(first,0));
  const hi=series.reduce((a,b)=>Math.max(a,b.occupancy),Math.max(first,1));
  const x=(at:number)=>90+(at-start)/(end-start)*950;
  const y=(n:number)=>474-(n-lo)/(hi-lo)*350;
  ctx.font="15px sans-serif";
  for(const mark of new Set([lo,0,hi])){
    ctx.strokeStyle="#e0e4e6";ctx.beginPath();ctx.moveTo(90,y(mark));ctx.lineTo(1040,y(mark));ctx.stroke();
    ctx.fillText(String(mark),50,y(mark)+5);
  }
  ctx.strokeStyle="#1b639d";ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(x(start),y(first));
  let previous=first;
  for(const point of series){ctx.lineTo(x(point.at),y(previous));ctx.lineTo(x(point.at),y(point.occupancy));previous=point.occupancy;}
  ctx.lineTo(x(end),y(previous));ctx.stroke();
  ctx.fillStyle="#20272b";ctx.fillText(dateText(start),90,515);ctx.textAlign="right";ctx.fillText(dateText(end),1040,515);
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error("グラフ画像を保存できませんでした。")),"image/png"));
}
