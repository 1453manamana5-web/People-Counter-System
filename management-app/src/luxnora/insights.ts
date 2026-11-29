import {answer,diagnose,luxRange,type Evidence} from "./assistant";
import type {Plan} from "./language";
import {recoveryReports} from "./visual";

export type Point={label:string;value:number|null;at?:number};
export const labels={entries:"時間帯別入場",exits:"時間帯別退場",occupancy:"会場内人数の推移",cumulative:"累計来場（入場回数）",dwell:"平均滞在時間",crowd:"混雑状況（時間帯別最大滞在）",stations:"端末の稼働状況",sync:"端末別の未同期件数",report:"開催実績報告書"};
const formatter=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
export const timeLabel=(at:number)=>formatter.format(at);
const hour=3600000;

export function insights(plan:Plan,data:Evidence) {
  const kind=plan.chart;
  if(!kind)return null;
  const stations=data.stations.filter(station=>station.mode===data.mode&&station.status==="approved"&&(!plan.role||station.role===plan.role));
  const fresh=(station:Evidence["stations"][number])=>station.lastSeen!=null&&data.now-station.lastSeen<=180000&&station.alert!=="network";
  if(kind==="sync"||kind==="stations") {
    const points:Point[]=stations.map(station=>({label:station.name,value:!fresh(station)?null:
      kind==="sync"?station.pending??null:station.camera==null||station.ai==null?null:Number(station.camera&&station.ai)}));
    return {title:labels[kind],points,unit:kind==="sync"?"件":"",kind,partial:!data.current};
  }
  const {analysis,config}=data;
  if(!analysis||config?.opened==null)return {title:labels[kind],kind,points:[],unit:"",partial:true};
  const {from,to,untilExclusive}=luxRange(plan.period,config.opened,Math.min(data.now,config.closed??Infinity));
  const within=(at:number)=>at>=from&&(at<to||at===to&&!untilExclusive);
  const rangeValid=from<=to;
  const bins=new Map<number,{entries:number;exits:number;peak:number}>();
  const step=Math.max(1,Math.ceil((to-from)/hour/48))*hour;
  const start=Math.floor(from/step)*step;
  const prior=analysis.timeline.filter(point=>point.at<from).at(-1)?.occupancy??0;
  const timeline=analysis.timeline.filter(point=>within(point.at));
  let last=prior, index=0;
  const hasObservations=analysis.effective.some(row=>!row.invalid&&row.person==="visitor");
  if(rangeValid&&hasObservations)for(let at=start;at<=to&&(at<to||!untilExclusive);at+=step) {
    const slot={entries:0,exits:0,peak:last};
    while(index<timeline.length&&timeline[index].at<at+step) {
      last=timeline[index++].occupancy;
      slot.peak=Math.max(slot.peak,last);
    }
    bins.set(at,slot);
  }
  for(const row of analysis.effective) {
    if(!within(row.at)||row.invalid||row.person!=="visitor")continue;
    const slot=bins.get(Math.floor(row.at/step)*step);
    if(slot)slot[row.direction==="in"?"entries":"exits"]++;
  }
  const slots=[...bins].map(([at,slot])=>({at,label:timeLabel(at),...slot}));
  const average=plan.period===undefined?(analysis.sumAverage??(data.current?analysis.estimate:null)):null;
  let total=analysis.effective.filter(row=>row.at<from&&!row.invalid&&row.person==="visitor"&&row.direction==="in").length;
  const points:Point[]=kind==="dwell"?(average==null?[]:[{label:analysis.sumAverage==null?"暫定":"確定",value:Math.round(average/6000)/10}]):kind==="occupancy"&&rangeValid&&hasObservations?
    [{at:from,label:timeLabel(from),value:prior},...timeline.map(point=>({at:point.at,label:timeLabel(point.at),value:point.occupancy})),
      {at:to,label:timeLabel(to),value:timeline.at(-1)?.occupancy??prior}]:
    slots.map(slot=>({...slot,value:kind==="cumulative"?(total+=slot.entries):kind==="crowd"?slot.peak:kind==="exits"?slot.exits:slot.entries}));
  return {title:labels[kind],kind,points,unit:kind==="dwell"?"分":kind==="occupancy"||kind==="crowd"?"人":"回",partial:!data.current,
    report:kind==="report"?{name:data.name,date:data.day?.date,mode:data.mode,range:timeLabel(from)+" ～ "+timeLabel(to),
      entries:analysis.entries,exits:analysis.exits,peak:analysis.timeline.length?Math.max(...slots.map(slot=>slot.peak),0):null,average,
      provisional:analysis.sumAverage==null,issues:analysis.issues.length,slots,
      terminals:stations.map(station=>station.name+"："+diagnose(station,data.now)),
      recovery:recoveryReports(data).map(item=>item.text),
      summary:answer({intent:"briefing",focus:false,readOnly:true},data).text}:undefined};
}
export type Insight=NonNullable<ReturnType<typeof insights>>;
