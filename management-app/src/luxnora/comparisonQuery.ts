import type {SeriesAndDays} from "../counterEvents";
import type {Evidence} from "./assistant";
import {previousYearDay} from "./history";
import {instructionDates,normalizeInstruction,requestedPeriod} from "./instructionTime";
import {queryTerms,type Plan} from "./language";
import {runPlan} from "./planner";
import type {createHistoryMemo} from "./session";

type Scope={evidence:Evidence;ready:boolean;catalog?:SeriesAndDays|null};
type Input={
  text:string;prior?:Plan;now:number;signal:AbortSignal;
  scope:()=>Scope;memo?:ReturnType<typeof createHistoryMemo>;
  read:Parameters<typeof runPlan>[1]["read"];
};
type Result={text:string;plan?:Plan};
const unavailable="前年の確定日を1日に絞れません。年度比較で対象のイベントと開催日を確認してください。";
const changed="比較中に対象の開催日、記録または閲覧権限が変わりました。最新の状態でもう一度依頼してください。";

// A request for historical figures may only read one verified day of the same
// series. Never give generated text, other dates or prior operations to the planner.
export async function comparePreviousYear({text,prior,now,signal,scope,memo,read}:Input):Promise<Result>{
  const q=queryTerms(normalizeInstruction(text)).replace(/\s/g,"");
  const {evidence:e,catalog,ready}=scope();
  if(!ready||!catalog||!e.day||!e.scope||e.mode!=="live"||/試験|テスト/.test(q))
    return {text:"年度比較には、本番の開催日を選択してください。"};
  const requested=requestedPeriod(q);
  if(requested.error)return {text:requested.error};
  if(instructionDates(q,now).length||/一昨年|一番|[0-9]+年|[0-9]+月|他のイベント/.test(q))
    return {text:"日付を指定した比較は年度比較で対象の開催日を選んでください。"};
  const period=requested.period??(/全日|終日|1日分|全体|1日全体/.test(q)?undefined:prior?.period);
  if(typeof period==="number"||/平均|滞在|混雑|ピーク|最大|予測|推移|グラフ/.test(q))
    return {text:"前年度の入場・退場回数を確認できます。開催日全体、午前、午後、または時刻の範囲を指定してください。"};
  const entry=/入場|来場|入館|入退場|来た|入った/.test(q),exit=/退場|退出|入退場|帰った|出た/.test(q);
  const inherited=prior?.intent==="compare"?prior.comparisonMetric:prior?.intent;
  if(!entry&&!exit&&inherited==="occupancy")
    return {text:"前年の滞在人数は年度比較で確認してください。入場回数と退場回数はここで比較できます。"};
  const day=previousYearDay(catalog,e.day);
  if(!day)return {text:unavailable};
  const explain=/理由|なぜ|原因|どうして/.test(q);
  const metrics:("entries"|"exits")[]=entry&&exit?["entries","exits"]:exit||!entry&&inherited==="exits"?["exits"]:["entries"];
  const plans=metrics.map((metric,index):Plan=>({
    intent:"compare",previousYear:true,comparisonMetric:metric,period,focus:false,readOnly:true,
    compareDifference:/比|差|違|増|減|多|少|より|下回|上回|同じ/.test(q)||explain,
    deliverable:explain&&!index?"comparison-explanation":undefined,
    expectedDifference:!explain||index?undefined:/少な|下回|減っ/.test(q)?"lower":/多い|上回|増え/.test(q)?"higher":undefined,
  }));
  const valid=()=>{
    const current=scope();
    const next=current.evidence,selected=next.day&&previousYearDay(current.catalog??null,next.day);
    return current.ready&&next.scope===e.scope&&next.mode===e.mode&&next.day?.version===e.day?.version&&
      next.day?.id===e.day?.id&&next.sealed===e.sealed&&
      (!e.sealed||next.analysis===e.analysis)&&selected?.id===day.id&&selected.version===day.version&&
      selected.finalized===day.finalized&&selected.ended===day.ended;
  };
  const scopeKey=e.scope;
  const output=await runPlan({plans,constraints:{readOnly:true}},{
    evidence:e,catalog,signal,readDeadline:Date.now()+12000,
    read:async(candidate,window,child)=>{
      if(child.aborted||candidate.id!==day.id||!valid())return;
      const previous=!/最新|やり直|再取得|再確認/.test(q)&&memo?.get(scopeKey,day,window,Date.now());
      if(previous)return previous;
      const row=await read(day,window,child);
      if(child.aborted||!valid()||!row)return;
      if(row.status==="verified"&&row.bounds?.from===day.opened&&row.bounds.to===day.ended){
        // Keep totals only. A full event's timeline is unnecessary for comparison.
        memo?.put(scopeKey,day,window,{...row,timeline:undefined},Date.now());
        return row;
      }
    }
  },false);
  if(signal.aborted||!valid())return {text:changed};
  const answers=[...new Set(output.answers.map(item=>item.text))];
  return {text:answers.join("\n")||unavailable,plan:plans[0]};
}
