import {localAction,nameOf,polite,unsafeInstruction,type InstructionContext} from "./actionLanguage";
import type {LocalAction} from "./actionTypes";
import {sideName} from "./actionPolicy";
import type {Evidence} from "./assistant";
import {normalizeInstruction} from "./instructionTime";
import type {Remote} from "./operations";

type Context=Omit<InstructionContext,"day"|"start"|"end"|"mode">;
const help=(message:string)=>({kind:"help" as const,message});
const pendingWord=/未同期|未送信|同期待ち|送信待ち|まだ(?:届いて|送れて|反映されて|同期できて)い?ない/;
const pendingVerb=/(?:再?同期|再?送信|再送|同期を?再試行|送って|同期し直して|送り直して)(?:して|したい|しといて|する|を)?(?:ほしい|欲しい|ください|お願い(?:します)?|くれる\??|もらえる\??)?$/;
function requestSync(q:string,e:Evidence,now:number):LocalAction|undefined{
  if(!pendingWord.test(q)||!pendingVerb.test(q.replace(pendingWord,""))||unsafeInstruction(q))return;
  if(!/^(?:(?:全て|すべて|全部|両方|両|全|入口|入り口|出口|受付|の|と|も|が|に|ある|残ってる|残っている|溜まっている|たまっている|端末|データ|記録|分|だけ|を|で|は|から|サーバー|カメラ|まとめて|今すぐ|[、,]))*$/.test(q.replace(pendingWord,"").replace(pendingVerb,"")))
    return help("同期する端末を指定してください。例「未同期のある端末だけ再同期して」");
  if(!e.stationsFromServer||!e.day)return help("受付端末の最新の同期状況を取得できません。送信していません。");
  const entry=/入[り]?口/.test(q),exit=/出口/.test(q);
  const roles=entry===exit?["in","out"] as const:entry?["in"] as const:["out"] as const;
  const targets=[] as Array<"in"|"out">;
  for(const role of roles){
    const active=e.stations.filter(s=>s.role===role&&s.status==="approved"&&s.mode===e.mode);
    if(!active.length)continue;
    const [s]=active;
    if(active.length!==1||!s.lastSeen||s.lastSeen>now+30000||now-s.lastSeen>90000||s.pending==null||
       !s.updatedAt||s.lastSeen<s.updatedAt||s.configVersion!==e.day.version)
      return help(sideName[role]+"の未同期件数を確認できません。送信していません。最新の状態を確認してください。");
    if(s.pending>0)targets.push(role);
  }
  if(!targets.length){
    const connected=e.stations.some(s=>s.status==="approved"&&s.mode===e.mode&&(roles as readonly string[]).includes(s.role));
    return help(connected?"対象端末の未同期は0件です。再同期の指示は送信していません。":"対象の承認済み端末を確認できません。");
  }
  return {kind:"remote",action:"sync",side:targets.length===2?"all":targets[0],pendingOnly:true};
}

// Resolve a device *name* only against the current approved assignments. No
// user-provided identifier or generated text is ever used as a Firestore path.
function requestByName(text:string,e:Evidence,ctx:InstructionContext):LocalAction|undefined{
  if(unsafeInstruction(text))return;
  const match=/^(?:端末|受付端末|受付)?([「『][^」』]+[」』])(?:の端末)?([をにでのは、,].*)$/.exec(text);
  if(!match)return;
  const action=localAction("この端末"+match[2],{...ctx,selected:undefined,waiting:undefined});
  if(action?.kind!=="choose")return;
  const name=nameOf(match[1]);
  const stations=e.stations.filter(s=>s.mode===e.mode&&s.status==="approved"&&s.name.normalize("NFKC")===name);
  if(!e.stationsFromServer||stations.length!==1)return help("その名前の受付端末を1台に特定できません。入口か出口を指定してください。");
  return {kind:"remote",action:action.action,side:stations[0].role};
}

// Both chat variants and the classic panel resolve against the same snapshot.
export function operatorRequest(raw:string,e:Evidence,context:Context):LocalAction|undefined{
  const ctx={...context,day:e.day?.date,start:e.day?.start,end:e.day?.end,mode:e.mode};
  const text=normalizeInstruction(raw);
  return requestSync(text.replace(/\s/g,""),e,ctx.now)??requestByName(text,e,ctx)??localAction(raw,ctx);
}
export function previousTarget(last:{remote:Remote;key:string;at:number}|undefined,now:number,key?:string){
  return last&&now>=last.at&&now-last.at<300000&&last.key===key?last.remote.side:undefined;
}

// Only the original, standalone user message may prepare a deletion of the current event.
export function eventTrashRequest(raw:string):"confirm"|"clarify"|undefined{
  const q=raw.normalize("NFKC").trim().replace(/[ \t、,]/g,"").replace(/[。!]+$/,"");
  if(!/イベント/.test(q)||!/削除|消し|消す|消去|ゴミ箱|ごみ箱/.test(q))return;
  const request=q.replace(/^(?:ルクノラ|Luxnora)/i,"").replace(/^(?:お願い(?:します)?|すみません|ちょっと)/,"")
    .replace(polite,"").replace(/(?:お願い(?:します)?)\??$/,"");
  const verb=/(?:削除|消去)(?:して(?:おいて)?|しといて|したい(?:です)?|を)?$|消し(?:て(?:おいて)?|といて|たい(?:です)?)$|(?:ゴミ箱|ごみ箱)(?:へ|に)(?:移して|入れて|送って)?$/;
  if(!verb.test(request))return;
  const target=request.replace(verb,"").replace(/(?:を|の|は)$/,"");
  if(/^(?:今の|現在の|この|今選んで(?:いる|る)|(?:今|現在)?(?:選択中|表示中|開いている|開いてる|選択している|使っている)の?)イベント$/.test(target))return "confirm";
  if(/(?:チャット|履歴|記録|端末|開催日|データ|復元|戻し|取り消し|画面|開い|方法|やり方)/.test(target))return;
  return "clarify";
}
export const trashHint="削除するイベントを選択して「このイベントをゴミ箱に移して」と単独で送ってください。全日程が対象です。完全削除は行いません。";
