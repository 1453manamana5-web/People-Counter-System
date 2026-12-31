import {correctedPassage,matchingRecords,revisionName} from "./passageAction";
import {actionsFor,commandLabels,scheduleValid,stageLabels} from "../counterLifecycle";
import type {CounterStation} from "../counterManagementData";
import type {Evidence} from "./assistant";
import type {ActionContext,Confirmation,Proposal} from "./actionTypes";
import {assignmentKey,recipients,remoteNames,type Remote} from "./operations";

export const sideName={in:"入口",out:"出口",all:"入口と出口"};
export const modeName={live:"本番",test:"試験"};
export const fieldName={start:"開場予定",end:"閉場予定",name:"イベント名",venue:"会場"};
export const fileName={csv:"来場者のCSV",passages:"通過記録のCSV",png:"滞在人数のグラフPNG",json:"開催日のJSONバックアップ"};
export const targetLabel=(e:Evidence)=>[e.name,e.day?.date,modeName[e.mode]].filter(Boolean).join(" · ");
export function actionLabel(p:Proposal){
  switch(p.kind){
    case "remote":return (p.pendingOnly?"未同期のある":"")+sideName[p.side]+"の"+remoteNames[p.action];
    case "event":return "イベントを作成";
    case "day":return commandLabels[p.operation];
    case "schedule":return "イベント情報を変更";
    case "enrollment":return "受付端末の接続申請を開始";
    case "request":return "受付端末の申請を"+(p.decision==="approved"?"承認":"却下");
    case "rename":return sideName[p.side]+"の端末名を変更";
    case "revision":return revisionName(p);
    case "passage":return (p.direction==="in"?"入場":p.direction==="out"?"退場":"通過")+"を"+p.count+"人分追加";
    case "file":return fileName[p.format]+"を出力";
  }
}

type Request=Extract<Proposal,{kind:"request"}>;
export function candidates(p:Request,context?:ActionContext){
  return (context?.pending??[]).filter(s=>s.status==="pending"&&(!p.name||p.name===s.name)&&(!p.side||s.role===p.side));
}
function identity(station:CounterStation){
  return [station.uid,station.role,station.name,station.status,station.device,station.requestedAt,station.updatedAt];
}
// Bind reviews to the same manager scope, version, schedule and devices.
// A new heartbeat alone is not a reassignment and need not reset confirmation.
export function reviewKey(e:Evidence,p:Proposal,context?:ActionContext){
  if(p.kind==="remote")return assignmentKey(e,p);
  const day=e.day;
  const base=[e.scope,e.name,e.mode,day?.id,day?.date,day?.stage,day?.version,day?.start,day?.end,context?.venue,context?.admin];
  if(p.kind==="revision")return JSON.stringify([...base,...matchingRecords(e,p).map(r=>[r.originalId,r.id,r.at,r.direction,r.source])]);
  if(p.kind==="request")return JSON.stringify([...base,candidates(p,context).map(identity),e.stations.map(identity)]);
  if(p.kind==="rename"||p.kind==="day"||p.kind==="event")return JSON.stringify([...base,e.stations.map(identity)]);
  return JSON.stringify(base);
}
export function remoteProblem(e:Evidence,p:Remote,now:number){
  if(!e.day||e.day.stage==="finished"||!e.stationsFromServer)
    return "現在の開催日と区分で操作できる端末を確認できません。";
  const targets=recipients(e.stations,e.mode,p);
  for(const role of p.side==="all"?["in","out"] as const:[p.side]){
    const selection=targets.filter(s=>s.role===role);
    if(selection.length!==1)return sideName[role]+"の承認済み端末を1台に特定できません。割り当てと運用区分を確認してください。";
    const s=selection[0];
    if(!s.lastSeen||s.lastSeen>now+30000||now-s.lastSeen>90000||s.updatedAt==null||s.lastSeen<s.updatedAt)
      return sideName[role]+"の通信と割り当てを確認してください。受付画面を開いてから再度お試しください。";
    if(p.pendingOnly&&(p.action!=="sync"||s.pending==null||s.pending<=0))
      return sideName[role]+"の未同期が解消されたか、現在の件数を確認できません。";
    if(!(Number(s.version)>=15))return sideName[role]+"の受付アプリを更新してください。";
    if(s.configVersion!==e.day.version)return sideName[role]+"が最新の開催状態を確認するまでお待ちください。";
  }
  return "";
}
const invalidName=(s:string)=>!s.trim()||s.trim().length>100||/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(s);
export const staleReview="対象または開催状態が変わりました。取り消してからもう一度依頼してください。";
export function blockedReason(e:Evidence,p:Proposal,context:ActionContext|undefined,check:Confirmation,now:number){
  if(check.key!==reviewKey(e,p,context))return staleReview;
  if(p.kind==="event"){
    const {name,venue,days}=p.draft;
    if(invalidName(name)||invalidName(venue)||name.trim().startsWith("【ゴミ箱】"))return "イベント名と会場を入力してください。";
    if(!days.length||days.length>7||days.some(day=>!scheduleValid(day))||new Set(days.map(d=>d.date)).size!==days.length)
      return "開催日・開始・終了を確認してください。日付の重複を避け、終了を開始より後にしてください。";
    return "";
  }
  if(p.kind==="file")return !e.ledgerFromServer||!e.analysis||e.config?.opened==null?"サーバーで開催日の集計を確認できません。":"";
  const day=e.day;
  if(!day)return "対象の開催日を選択してください。";
  if(context&&!context.ready)return "最新の開催状態・権限と通信を確認してください。";
  if(p.kind==="remote")return remoteProblem(e,p,now);
  if(!context)return "操作に必要な管理情報がありません。";
  switch(p.kind){
    case "day":{
      if(!actionsFor(day).includes(p.operation))return "現在は"+stageLabels[day.stage]+"です。「"+commandLabels[p.operation]+"」は実行できません。";
      if(p.operation==="verify"&&!context.synced)return "集計を確定するには滞在0人・全記録の同期と整合性の確認が必要です。";
      if((p.operation==="finish"||p.operation==="verify")&&!check.empty)return "会場内の確認が必要です。";
      return "";
    }
    case "schedule":{
      const {start=day.start,end=day.end,name=e.name,venue=context.venue}=p.fields;
      if(!context.venue||!venue||invalidName(venue)||invalidName(name)||name.trim().startsWith("【ゴミ箱】"))return "イベント名と会場を確認してください。";
      if((start!==day.start||end!==day.end)&&day.stage!=="prepare")return "予定時刻を変更できるのは準備中の開催日です。";
      if(!scheduleValid({date:day.date,start,end}))return "終了を開始より後の時刻にしてください。";
      if(name.trim()===e.name&&venue.trim()===context.venue&&start===day.start&&end===day.end)return "現在の設定と同じです。";
      return "";
    }
    case "enrollment":return day.stage==="finished"?"終了した開催日には接続申請できません。":"";
    case "request":{
      if(!context.admin)return "受付端末の承認・却下には管理者権限が必要です。";
      if(day.stage==="finished")return "開催日は終了しています。";
      const requests=candidates(p,context);
      const target=requests.find(s=>s.uid===check.requestUid);
      if(!target)return requests.length?"対象の申請を選んでください。":"該当する承認待ちの受付端末がありません。";
      if(check.assignedName!==undefined&&(invalidName(check.assignedName)||check.assignedName.length>60))return "端末名は1〜60文字で入力してください。";
      if(p.decision==="approved"&&e.stations.some(s=>s.role===(check.assignedRole??target.role)))return "その役割は別の端末が使用中です。";
      return "";
    }
    case "rename":{
      if(invalidName(p.name)||p.name.trim().length>60)return "新しい端末名を60文字以内で指定してください。";
      const targets=e.stations.filter(s=>s.role===p.side&&s.status==="approved"&&s.mode===e.mode);
      if(targets.length!==1)return "対象の受付端末を特定できません。";
      return targets[0].name===p.name.trim()?"現在の端末名と同じです。":"";
    }
    case "revision":{
      if(e.config?.verified||day.finalized!=null)return "集計確定済みです。管理者は「集計確定を取り消して」と依頼できます。";
      if(!e.ledgerFromServer||e.config?.opened==null||context.unreadable)return "通過記録と計測期間をサーバーで確認してください。";
      const records=matchingRecords(e,p);
      const target=records.find(r=>r.id===check.recordId);
      if(!target)return records.length?"候補から修正する1件を選んでください。":"該当する通過記録はありません。";
      if(e.analysis?.issues.some(issue=>issue.target===target.originalId&&/競合|欠損|ID重複/.test(issue.code)))
        return "修正履歴に競合または欠損があります。対象の記録の詳細を依頼してください。";
      const after=correctedPassage(target,p);
      if(after.at===target.at&&after.direction===target.direction&&after.invalid===target.invalid&&after.person===target.person)
        return "元の記録と修正内容が同じです。";
      if(!after.invalid&&(!Number.isSafeInteger(after.at)||after.at<e.config.opened||after.at>Math.min(now,e.config.closed??Infinity)))
        return "通過時刻は開場から現在または終了までの間で指定してください。";
      return !p.reason.trim()||p.reason.length>180?"修正理由を180文字以内で入力してください。":"";
    }
    case "passage":{
      if(!p.direction)return "入場か退場を選んでください。";
      if(!Number.isSafeInteger(p.count)||p.count<1||p.count>20)return "追加する人数を1〜20人の範囲で入力してください。";
      if(e.config?.verified||day.finalized!=null)return "集計確定済みです。管理者は「集計確定を取り消して」と依頼できます。";
      if(e.config?.opened==null||!e.ledgerFromServer||context.unreadable)return "計測期間と通過記録を確認できません。";
      if(p.at==null||!Number.isSafeInteger(p.at)||p.at<e.config.opened||p.at>Math.min(now,e.config.closed??Infinity))
        return "開場から現在または終了までの通過時刻を指定してください。";
      return !p.reason.trim()||p.reason.length>180?"追加の理由を180文字以内で入力してください。":"";
    }
  }
}
