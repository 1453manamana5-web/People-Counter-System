import {luxRange,type Evidence} from "./assistant";
import {insights,timeLabel} from "./insights";
import type {ManagementAction} from "./semanticAction";
export type GraphRange={scope?:string;opened:number;from:number;to:number};

export function adjustGraph(e:Evidence,a:Extract<ManagementAction,{op:"zoom"}>,previous?:GraphRange){
  const opened=e.config?.opened,end=Math.min(e.now,e.config?.closed??Infinity);
  if(opened==null||end<=opened||!e.analysis)return {text:"計測済みの開催日を選択してください。"};
  const prior=previous?.scope===e.scope&&previous?.opened===opened&&previous.to<=end?previous:undefined;
  const {midnight,...bounds}=luxRange(a.period,opened,end);
  let {from,to}=a.zoom==="all"?{from:opened,to:end}:a.period!==undefined?bounds:prior??bounds;
  if(to<=from)return {text:"指定時間は計測期間外です。"};
  if((a.zoom==="in"||a.zoom==="out")&&a.period===undefined){
    const width=Math.min(end-opened,Math.max(1000,(to-from)*(a.zoom==="in" ? 0.5 : 2)));
    from=Math.max(opened,Math.min(end-width,(from+to-width)/2));
    to=from+width;
  }
  const chart=insights({intent:"graph",chart:"occupancy",readOnly:true,focus:false,
    period:{from:(from-midnight)/60000,to:(to-midnight+(to===end&&!bounds.untilExclusive?1:0))/60000}},e);
  if(!chart?.points.length)return {text:"この時間帯に表示できる滞在人数の記録がありません。"};
  return {text:timeLabel(from)+" 〜 "+timeLabel(to)+" の滞在人数です。",chart,
    range:{scope:e.scope,opened,from,to}};
}
