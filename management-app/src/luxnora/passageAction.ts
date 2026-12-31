import type {CounterPassageFields,EffectiveCounterPassage} from "../counterManagementData";
import {clocksIn} from "./instructionTime";
import type {Evidence} from "./assistant";
import type {LocalAction} from "./actionTypes";

export type Revision={
  kind:"revision";
  match:{direction?:"in"|"out";minute?:number;source?:"auto"|"manual"};
  edit:Partial<Pick<CounterPassageFields,"invalid"|"direction"|"person"|"at">>;
  combined?:boolean;
  reason:string;
};
const help=(message:string):LocalAction=>({kind:"help",message});
export function specifiedReason(text:string){
  const value=text.match(/(?:理由|メモ)(?:は|が|[:=])?\s*([「『][^」』]+[」』]|[^、,]+)$/)?.[1]??"";
  return value.replace(/^[「『]|[」』]$/g,"").trim();
}
export function requestRevision(text:string,date?:string):LocalAction|undefined{
  const q=text.split(/(?:、|,|\s)*(?:理由|メモ)(?:は|が|[:=])?/)[0].replace(/\s/g,"").replace(/[、,]$/,"");
  if(!/通過|記録|入場|退場|入[り]?口|出口|カウント|来場/.test(q)||
    !/無効|取り消|取消|除外|変更|直し|訂正|修正|減ら|部員扱い|にして/.test(q)||
    /イベント|申請|制限|管理|端末名|予定|開場|閉場|集計確定|計測方向|通過方向|権限|カメラ設定|判定線/.test(q))return;
  if(!/直近|最後|最新|一番新しい|さっき|先ほど|記録|履歴|数え|通過|\d+(?:人|名|件|回|時|:\d)/.test(q))return;
  const counts=[...q.matchAll(/(\d+)(?:人|名|件|回)/g)];
  if(/すべて|全て|全部|一括|まとめて|全件|全員|複数|数件|数人|両方|何件|何人|以降|まで|分前|時間前/.test(q)||
    counts.some(m=>m[1]!=="1")||counts.length>1)return help("記録の修正は1件ずつ行えます。対象の方向と通過時刻を指定してください。");
  const clocks=clocksIn(q);
  const latest=/直近|最後|最新|一番新しい|さっき|先ほど/.test(q);
  if(!latest&&!clocks.length)return help("どの通過記録か指定してください。例「直近の入場を1件取り消して、理由は二重計測」");
  if(clocks.some(t=>!t.time)||clocks.length>2||clocks.length&&!date)return help("通過時刻を確認してください。");
  const stamp=(time:string)=>Date.parse(date+"T"+time+":00+09:00");
  const destination=/(入場|退場|入[り]?口|出口)(?:の記録|扱い)?(?:に|へ)(?:訂正|変更|修正|直し|変え|して)/.exec(q);
  const filter=destination?q.slice(0,destination.index):q;
  const entry=/入[り]?口|入場|来場/.test(filter),exit=/出口|退場/.test(filter);
  if(entry&&exit||/入退場|入出場/.test(filter))return help("対象の通過は入場と退場のどちらかを指定してください。");
  const match:Revision["match"]={};
  if(entry||exit)match.direction=entry?"in":"out";
  if(/手動|手入力/.test(q))match.source="manual";
  if(/自動|カメラ/.test(q))match.source="auto";
  const cancel=/無効|取り消|取消|除外|減ら/.test(q);
  const staff=/部員(?:扱い)?(?:に|へ|として|で)/.test(q);
  const changes=[cancel,staff,!!destination].filter(Boolean).length;
  if(changes>1||changes&&clocks.length===(latest?1:2))
    return help("対象の通過と修正する項目を確認してください。");
  const changeTime=!cancel&&!staff&&!destination&&/訂正|変更|修正|直し|変え|にして/.test(q);
  if(clocks.length>(changeTime?1:0))match.minute=stamp(clocks[0].time);
  if(!latest&&match.minute===undefined||latest&&match.minute!==undefined||clocks.length>1&&!changeTime)
    return help("対象を「直近の入場」または「10時15分の退場」のように指定してください。");
  let edit:Revision["edit"];
  if(cancel)edit={invalid:true};
  else if(staff)edit={person:"staff"};
  else if(destination)edit={direction:/入/.test(destination[1])?"in":"out"};
  else if(changeTime&&clocks.length)edit={at:stamp(clocks.at(-1)!.time)};
  else return help("記録を集計から除外するか、正しい通過方向・時刻・区分を指定してください。");
  return {kind:"revision",match,edit,reason:specifiedReason(text)};
}

// Bind a relative description to the matching record(s) on this day. If a
// group crossed together the user must choose one entry explicitly.
export function matchingRecords(e:Evidence,p:Revision){
  const {minute,direction,source}=p.match;
  const choices:EffectiveCounterPassage[]=[];
  let last=-Infinity;
  const restoring="invalid" in p.edit&&!p.edit.invalid;
  for(const row of e.analysis?.effective??[]){
    const excluded=row.invalid||row.person!=="visitor";
    if(!p.combined&&restoring!==excluded)continue;
    if(row.mode!==e.mode||row.eventId!==e.day?.id||
      direction&&row.direction!==direction||source&&row.source!==source)continue;
    if(minute!==undefined){
      if(row.at<minute||row.at>=minute+60000)continue;
    }else{
      if(row.at<last)continue;
      if(row.at>last){choices.length=0;last=row.at;}
    }
    choices.push(row);
  }
  return choices.sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id));
}
export function correctedPassage(record:EffectiveCounterPassage,p:Revision):CounterPassageFields{
  const copy={at:record.at,direction:record.direction,invalid:record.invalid,person:record.person};
  const clock="at" in p.edit&&p.edit.at!==record.at?{}:{clockWarning:record.clockWarning,clockUncertainty:record.clockUncertainty};
  return {...copy,...clock,...p.edit};
}
export function revisionName(p:Revision){
  if(p.combined)return "通過1件の指定項目をまとめて修正";
  return "invalid" in p.edit?(p.edit.invalid?"通過1件を集計から除外":"通過1件を来場者の集計に戻す"):"direction" in p.edit?"通過方向を修正":
    "person" in p.edit?"通過1件を部員に変更":"通過時刻を修正";
}
