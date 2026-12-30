import {stageLabels} from "../counterLifecycle";
import {answer,luxRange,type Evidence} from "./assistant";
import {correctedStation,interpret,pendingWords,queryTerms,type Plan} from "./language";
import {insights,type Insight} from "./insights";
import {normalizeInstruction,requestedPeriod,instructionDates,clocksIn} from "./instructionTime";
import {pendingAnswer,structureObjective} from "./objective";
import {observeLedger,observeStations} from "./reasoning";
import {targetLabel} from "./actionPolicy";
import type {ScreenView} from "./screen";
import type {ToolRequest} from "./workspaceTools";

export type LocalResponse={text:string;plan?:Plan;insight?:Insight;open?:ToolRequest;autoOpen?:boolean};
const noPeriod={text:"対象の開催日を選択してください。指定した日は現在の集計に含まれていません。"};
const missing={text:"集計できる記録がありません。開催日と計測の開始状態を確認してください。"};
const readPlan=(intent:Plan["intent"],extra:Partial<Plan>={}):Plan=>({intent,focus:false,readOnly:true,...extra});
const both=/入口と出口|出口と入口|両方|両端末|全端末/;
const excludes=/どうして|なんで|作り方|使い方|やり方|方法|なぜ|原因|理由|どうすれば|できますか|したら|した場合|しくみ|仕組み|って何|とは|予測条件|説明して|修正|追加|変更|退場させ|一時停止して|再開して|再同期して|承認して|却下して|切り替え|再起動/;

// Local answers are made from the selected ledger/observations. They never
// contain an executable action or become model history.
export function localQuery(raw:string,e:Evidence,screen:ScreenView,prior?:Plan):LocalResponse|undefined{
  const q=queryTerms(normalizeInstruction(raw)).replace(/\s/g,"").replace(/\?$/,"");
  if(!q||excludes.test(q)||/昨年|去年|前年|比較|[{}]/.test(q))return;
  const hasDate=instructionDates(q,e.now);
  const corrected=prior?.intent==="stations"?correctedStation(q):undefined;
  const role=corrected??(both.test(q)?undefined:/入口/.test(q)?"in":/出口/.test(q)?"out":undefined);
  if(/(?:承認待ち|申請)(?:の件数|の数|は|が|って)*(?:何件|何台|いくつ|ある|ありますか|を教えて|は)$/.test(q))
    return {text:"承認待ちは"+screen.requests+"件です。",open:{tool:"requests"}};
  if(/^(?:今の?|現在の?|今日の?|この)?(?:イベントの?|開催日(?:の)?)?(?:開場(?:予定)?[と・]閉場(?:予定)?|開場予定|閉場予定|開催時間|開場時間|閉場時間|開場|閉場|開催状態|開催状況|イベント名|会場)(?:は|を|って)?(?:教えて|何時|いつ|どこ|どう|ですか)?(?:ですか)?$/.test(q)){
    if(!e.day)return noPeriod;
    return {text:targetLabel(e)+" · "+stageLabels[e.day.stage]+(e.venue?"\n会場 "+e.venue:"")+"\n予定は"+e.day.start+"〜"+e.day.end+"（日本時間）です。",open:{tool:"day"}};
  }
  const periodInfo=requestedPeriod(q);
  const follow=corrected||prior&&/^(?:(?:それ|その結果|同じ時間|じゃあ|では|やっぱり|いや|違う)[、,]?)?(?:を|の)?(?:入口|出口|入場|退場|滞在|累計|午前|午後|直近\d+分|直近\d+時間|全日|1日分|グラフ|報告書|レポート)(?:の方|は|も|だけ|で|にして|をお願い|を見せて|を教えて)*$/.test(q);
  const usePrevious=follow||/その(?:期間|時間|範囲|結果|集計)|この結果|同じ(?:時間|範囲|期間)|それを/.test(q);
  let period=periodInfo.period??(usePrevious&&!/全日|1日分/.test(q)?prior?.period:undefined);
  const selected=screen.selected;
  if(period===undefined&&/この時間帯|選(?:んだ|択中の)(?:時台|時間帯)|この時台/.test(q)){
    if(selected?.at==null||!Number.isFinite(selected.at))return {text:"グラフの時間帯を選ぶか、「10時台」のように指定してください。"};
    const from=new Date(selected.at+32400000).getUTCHours()*60;
    period={from,to:from+60};
  }
  let plans:Plan[]=[];
  if(pendingWords.test(q)&&!/グラフ|可視化|推移|再試行|同期して/.test(q)
      ||follow&&prior?.deliverable==="pending-records"&&role){
    if(/何台|台数|端末の数|どの端末|どっちの端末/.test(q)){
      const reports=observeStations(e,role);
      const fresh=reports.filter(r=>r.quality==="current"&&r.value.station?.pending!=null);
      const pending=fresh.filter(r=>r.value.station!.pending!>0);
      const names=pending.map(r=>(r.value.side==="in"?"入口":"出口")+" "+r.value.station!.name+"（"+r.value.station!.pending+"件）");
      return {text:targetLabel(e)+"\n未同期が確認できた端末は"+pending.length+"台です。"+names.join("、")+
        (reports.length>fresh.length?" 最新の状況が不明な側は台数に含めていません。":""),open:{tool:"stations"}};
    }
    plans=[readPlan("stations",{role,deliverable:"pending-records"})];
  }else if(/(?:報告書|レポート|印刷|PDF)/i.test(q)&&!/(?:画面|開いて|CSV|JSON|PNG|しない|せず|しなく|不要|やめて)/i.test(q)){
    plans=[readPlan("briefing",{period,chart:"report"})];
  }else if(/(?:通過記録|入場記録|退場記録|通過履歴|入退場(?:の)?記録|記録一覧)/.test(q)&&/一覧|検索|開い|絞|見せ|表示|出して|確認/.test(q)&&!/CSV|JSON/i.test(q)){
    if(periodInfo.error)return {text:periodInfo.error};
    if(hasDate.some(d=>!d.date||d.date!==e.day?.date))return noPeriod;
    const direction=role??(/入退場/.test(q)?undefined:/入場/.test(q)?"in":/退場/.test(q)?"out":undefined);
    return {text:"指定した条件で通過記録を絞り込みます。",autoOpen:true,open:{tool:"records",direction,period}};
  }else if(follow&&prior&&periodInfo.period!==undefined&&["entries","exits","occupancy","briefing","graph","crowd"].includes(prior.intent)){
    plans=[{...prior,period}];
  }else{
    if(!follow&&!/分析して|分析をして|人数|何人|何名|何回|何件|来場|入場|退場|滞在|入退場|会場内|人が|人いる|混雑|ピーク|滞留|グラフ|チャート|推移|いつ混|開場でき|開場準備|準備状況|端末の状態|計測の状態|計測漏れ|入った|出た|整合性|まとめ|集計|通信|同期|受付|入口|出口|予測|予想/.test(q))return;
    if(/画面|開いて|申請|設定|映像|切替|承認|削除|権限|カメラを|登録|接続申請|ダウンロード|書き出|止めて|再開|再調整|再取得|作って(?!$)|CSV|PNG|JSON/i.test(q))return;
    // Single hours, half hours and afternoon ranges have already been parsed in JST.
    const terms=period===undefined?q:clocksIn(q).reduce((s,c)=>s.replace(c.token,""),q);
    const parsed=interpret(terms,usePrevious?prior:undefined);
    plans=parsed.plans.filter(plan=>!plan.operation&&!plan.schedule&&
      !["event","records","routine","compare"].includes(plan.intent)).map(plan=>({...plan,focus:false,readOnly:true,
        period:period??plan.period,role:role??plan.role}));
    if(/入退場|入出場|(?:来場|入場).*退場|退場.*(?:入場|来場)/.test(q)&&
       !/履歴|予測|予想|平均|グラフ|推移|チャート|記録|理由|差分/.test(q)){
      plans=[readPlan("briefing",{period})];
    }
    if(!plans.length&&period!==undefined&&!/予測|将来|差|平均|グラフ|履歴/.test(q)){
      if(/退場|退出/.test(q))plans=[readPlan("exits",{period})];
      else if(/入場|来場/.test(q))plans=[readPlan("entries",{period})];
    }
    if(!plans.length&&/集計|分析を?して|全体の状況|運営状況/.test(q))plans=[readPlan("briefing",{period})];
    if(!plans.length&&/人数|何人|何名/.test(q)&&!/(?:入場|退場|来場|増減|予測|予想|上限|制限|定員)/.test(q))
      plans=[readPlan("briefing",{period})];
  }
  if(!plans.length)return;
  if(hasDate.some(d=>!d.date||d.date!==e.day?.date)||/先週|来週|来月|先月/.test(q))return noPeriod;
  if(!screen.hasEvent)return {text:"先に開催日を選択してください。",open:{tool:"mode"}};
  const main=plans[0];
  if(main.deliverable==="pending-records"){
    const objective=structureObjective(main,e)!;
    const result=pendingAnswer(objective,observeStations(e,main.role));
    return {text:targetLabel(e)+"\n"+result.text,plan:main};
  }
  if(periodInfo.error&&main.intent!=="forecast")return {text:periodInfo.error};
  if(main.chart==="stations"||main.chart==="sync"){
    const insight=insights(main,e);
    return insight?{text:targetLabel(e)+" · "+insight.title,insight,plan:main}:undefined;
  }
  if(main.intent==="stations"||main.intent==="readiness"){
    return {text:targetLabel(e)+"\n"+answer(main,e).text,plan:main};
  }
  if(!e.analysis||e.config?.opened==null)return missing;
  if(period!==undefined){
    const {from,to}=luxRange(period,e.config.opened,Math.min(e.now,e.config.closed??Infinity));
    if(from>=to)return {text:"指定期間と計測期間が重なっていません。"};
  }
  const ledger=observeLedger(e).value;
  if((!ledger?.consistent||ledger.occupancy<0)&&main.intent!=="issues")return {text:"記録と集計を照合できません。最新の通過記録と通信状態を確認してください。",open:{tool:"records"}};
  const chart=plans.find(p=>p.chart);
  const insight=chart?insights(chart,e)??undefined:main.intent==="crowd"?insights({...main,chart:"crowd"},e)??undefined:undefined;
  const text=plans.map(plan=>plan.chart&&insight?targetLabel(e)+" · "+insight.title:answer(plan,e).text).join("\n");
  return {text,plan:main,insight};
}
