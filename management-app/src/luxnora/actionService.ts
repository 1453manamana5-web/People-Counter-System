import {issue,watchCommandResult} from "../CounterStationCommands";
import {editCounterSchedule,operateCounterDay,publishCounterEnrollment,type CounterSeries} from "../counterEvents";
import {commandLabels} from "../counterLifecycle";
import {correctedPassage,matchingRecords,revisionName} from "./passageAction";
import {recordVisitorGroup,reviseCounterPassage,saveCounterStation,type CounterOperation} from "../counterManagementData";
import {backupFile,dateText,download,graphImage,passageCsv,reportRange,visitCsv} from "../counterReport";
import {luxRange,type Evidence} from "./assistant";
import {actionLabel,blockedReason,candidates,remoteProblem,sideName,staleReview,targetLabel} from "./actionPolicy";
import type {ActionContext,Change,Confirmation,FileRequest,Outcome} from "./actionTypes";
import {assignmentKey,recipients,type Controls,remoteNames} from "./operations";

const failed=(text:string):Outcome=>({ok:false,text});
function userError(error:unknown){
  if(error instanceof Error&&!("code" in error))return error.message;
  if((error as {code?:string})?.code==="permission-denied")return "承認と割り当てを確認してください。";
  return "通信のため結果を確認できません。再試行する前に最新の状態を確認してください。";
}

export async function applyChange(e:Evidence,context:ActionContext,series:CounterSeries|undefined,
  operator:string,p:Change,check:Confirmation):Promise<Outcome>{
  const reason=blockedReason(e,p,context,check,Date.now());
  const day=e.day;
  if(reason||!day)return failed(reason||staleReview);
  const done=(text:string)=>({ok:true,text:targetLabel(e)+"\n"+text});
  switch(p.kind){
    case "day":{
      await operateCounterDay(day.id,day.version,p.operation,{empty:!!check.empty,synced:context.synced,
        checked:{name:e.name,venue:context.venue,start:day.start,end:day.end,stations:e.stations.filter(s=>s.status==="approved")}});
      return done(p.operation==="finish"?"開催日を終了し、受付端末の承認を解除しました。":
        "「"+commandLabels[p.operation]+"」を保存しました。"+(p.operation==="close"?"退場の計測は開催日の終了まで続きます。":""));
    }
    case "schedule":{
      if(!series||series.id!==day.eventId||series.name!==e.name||series.venue!==context.venue)return failed(staleReview);
      const fields={name:series.name,venue:series.venue,start:day.start,end:day.end,...p.fields};
      await editCounterSchedule(series,day,fields);
      return done("イベント情報を保存しました。"+fields.name+" · "+fields.venue+" · "+fields.start+"〜"+fields.end+"（日本時間）");
    }
    case "enrollment":
      await publishCounterEnrollment(day.id,{name:e.name,version:day.version});
      return done("受付端末から接続を申請できるようにしました。");
    case "rename":{
      const station=e.stations.find(s=>s.role===p.side&&s.mode===e.mode&&s.status==="approved");
      if(!station)return failed(staleReview);
      await saveCounterStation(day.id,station.uid,{name:p.name},undefined,{dayVersion:day.version,station});
      return done(sideName[p.side]+"の端末名を「"+p.name.trim()+"」に変更しました。");
    }
    case "request":{
      const station=candidates(p,context).find(s=>s.uid===check.requestUid);
      if(!station)return failed(staleReview);
      const role=p.decision==="approved"?check.assignedRole??station.role:station.role;
      const name=p.decision==="approved"?check.assignedName?.trim()??station.name:station.name;
      await saveCounterStation(day.id,station.uid,{status:p.decision,role,name},undefined,{dayVersion:day.version,station});
      return done("「"+name+"」の申請を"+(p.decision==="approved"?sideName[role]+"として承認":"却下")+"しました。");
    }
    case "revision":{
      const target=matchingRecords(e,p).find(row=>row.id===check.recordId);
      if(!target)return failed(staleReview);
      const after=correctedPassage(target,p);
      await reviseCounterPassage(day.id,e.mode,target,after,p.reason,[],undefined,{version:day.version,operator});
      return done(dateText(target.at)+"の"+(target.direction==="in"?"入場":"退場")+"について「"+revisionName(p)+"」を保存しました。元の記録と修正履歴は残ります。");
    }
    case "passage":{
      if(!p.direction||p.at==null)return failed("通過日時と方向を確認してください。");
      await recordVisitorGroup(day.id,e.mode,day.version,{...p,direction:p.direction,at:p.at},operator);
      return done(dateText(p.at)+"の"+(p.direction==="in"?"入場":"退場")+"を"+p.count+"人分追加しました。");
    }
  }
}

// Send once per target. Observation is cancellable, the submitted command isn't.
// Each station's accepted and executed states are tracked separately.
export async function runRemote(e:Evidence,...[request,expected,monitor]:Parameters<Controls["dispatch"]>){
  const problem=remoteProblem(e,request,Date.now());
  const day=e.day;
  if(!day||expected!==assignmentKey(e,request)||problem||monitor?.signal.aborted)
    return {sent:false,ok:false,text:problem||staleReview};
  const targets=recipients(e.stations,e.mode,request);
  const messages=targets.map(()=>"送信中…");
  const summary=()=>targetLabel(e)+" · "+remoteNames[request.action]+"\n"+targets.map((s,i)=>
    sideName[s.role]+"「"+s.name+"」　"+messages[i]).join("\n");
  const results=await Promise.all(targets.map(async(s,i)=>{
    const update=(text:string)=>{
      messages[i]=text;
      if(monitor&&!monitor.signal.aborted)monitor.progress(summary());
    };
    let sent=false;
    try{
      const id=await issue(day.id,s.uid,request.action,{role:s.role,mode:e.mode,device:s.device,assignment:s.updatedAt,version:s.configVersion,pendingOnly:request.pendingOnly});
      sent=true;
      update("送信済み・端末の受信待ち");
      if(!monitor)return {sent,ok:false};
      const result=await watchCommandResult(day.id,s.uid,id,monitor.signal,update);
      update(result.text);
      return {sent,ok:result.ok};
    }catch(error){
      update(userError(error));
      return {sent,ok:false};
    }
  }));
  return {sent:results.every(r=>r.sent),ok:results.every(r=>r.ok),text:summary()};
}

export async function exportRequestedFile(e:Evidence,scope:string,venue:string|undefined,operations:CounterOperation[]|undefined,
  request:FileRequest,signal:AbortSignal):Promise<Outcome>{
  const from=e.config?.opened,to=Math.min(request.asOf??Date.now(),e.config?.closed??Infinity);
  if(!scope||from==null||!operations||!e.analysis||!e.ledgerFromServer||signal.aborted)
    return failed("対象の開催日の通過記録をサーバーで確認できません。");
  const {format,period,direction}=request;
  const bounds=luxRange(period,from,to);
  const range=reportRange(e.analysis,bounds.from,bounds.to,bounds.untilExclusive);
  if(!range.valid)return failed("指定期間と計測期間が重なっていません。");
  const key="counter-"+scope+"-"+e.mode;
  const selected=range.records.filter(row=>!direction||row.direction===direction);
  let blob:Blob,description=actionLabel(request),suffix=direction?"-"+direction:"";
  let count=selected.length;
  if(format==="json"){
    if(direction||period!==undefined)return failed("復元用バックアップは開催日全体で出力してください。");
    if(operations.length>5000)return failed("この開催日は5,000件を超えるため、現行の復元上限を超えます。");
    blob=backupFile(scope,e.mode,e.name,venue,from,to,operations);
    count=operations.length;
  }else if(format==="png"){
    if(direction)return failed("滞在人数の推移には両方向の記録が必要です。");
    blob=await graphImage(range,e.name+" · "+(e.mode==="test"?"試験":"本番"));
  }else if(format==="passages"){
    const rows=e.analysis.effective.filter(row=>(!direction||row.direction===direction)&&(period===undefined||
      row.at>=range.start&&(row.at<range.end||!bounds.untilExclusive&&row.at===range.end))).sort((a,b)=>b.at-a.at);
    count=rows.length;
    suffix="-records"+suffix;
    blob=passageCsv(rows);
  }else blob=visitCsv(selected);
  if(signal.aborted)return failed("出力を中止しました。");
  const filename=key+suffix+"."+(format==="passages"?"csv":format);
  download(blob,filename);
  const details=(direction?sideName[direction]+" · ":"")+dateText(range.start)+"〜"+dateText(range.end)+"（日本時間）";
  const status=e.current||e.sealed?"":"\n未同期や通信状況により集計が変わる場合があります。";
  return {ok:true,text:targetLabel(e)+"\n"+details+"\n"+description+"しました（"+count+"件）。ダウンロードを開始しました。"+status};
}
