import {commandLabels,type Command} from "../counterLifecycle";
import {readPeriod,type Plan} from "./language";
import type {Remote} from "./operations";
import type {Target} from "./assistant";

// A tool selects a local view. It never supplies a UID, document path or write payload.
export const toolNames={
  menu:"すべての機能",alerts:"通知・要確認の端末",overview:"来場状況",analysis:"人数の推移・分析",compare:"開催日・年度比較",
  report:"レポート・CSV・PNG・PDF・JSON出力",records:"記録の検索・追加・修正",restore:"集計の再確認・バックアップ復元",
  stations:"受付端末・カメラ・遠隔操作",in:"入口の詳細・映像",out:"出口の詳細・映像",
  requests:"承認待ち・接続申請",members:"管理端末・権限の引き継ぎ",history:"申請・操作履歴",
  event:"イベントの選択・削除",create:"イベントを新規作成",schedule:"イベント名・会場・予定時刻",trash:"ゴミ箱・イベント復元",
  day:"開場・閉場・集計確定",mode:"開催日の切替",settings:"設定・同期情報・ロック",
} as const;
export type Tool=keyof typeof toolNames;
export type DayAction=Exclude<Command,"unverify">;
export type ToolRequest={tool:Tool;direction?:"in"|"out";period?:Plan["period"];operation?:DayAction;schedule?:{field:"start"|"end";time:string}};
export const groups:{name:string;tools:Tool[]}[]=[
  {name:"イベント",tools:["event","create","schedule","day","mode","trash"]},
  {name:"データ",tools:["overview","analysis","compare","report","records","restore"]},
  {name:"端末と設定",tools:["stations","in","out","requests","members","history","alerts","settings"]},
];
export const targetTools:Record<Target,Tool>={
  occupancy:"overview",graph:"analysis",records:"records",stations:"stations",in:"in",out:"out",compare:"compare",
  settings:"settings",event:"event","new-event":"create",
};
export function safeTool(value:unknown):Tool|undefined{
  return typeof value==="string"&&Object.hasOwn(toolNames,value)?value as Tool:undefined;
}
export function operationFor(value:unknown):DayAction|undefined{
  return typeof value==="string"&&value!=="unverify"&&Object.hasOwn(commandLabels,value)?value as DayAction:undefined;
}
export const toolSchema=[
  '専用チャットの機能表示は {"intent":"tool","tool":"requests"}。操作自体は実行せず、該当する機能を分類するだけ。',
  Object.entries(toolNames).map(([id,name])=>id+"="+name).join("、"),
  '開催操作の確認は {"intent":"tool","tool":"day","operation":"open"}。',
  Object.entries(commandLabels).filter(([id])=>id!=="unverify").map(([id,name])=>id+"="+name).join("、"),
  '予定時刻変更は {"intent":"tool","tool":"schedule","field":"end","time":"15:00"}。fieldはstartかend。',
  "受付のremoteにはcamera=カメラ再取得、engine=認識再初期化、recalibrate=現地再調整依頼、stop=計測を完全に停止もある。映像を見る場合はtoolのinかout。"
].join("\n");

export function readTool(value:Record<string,unknown>):ToolRequest|undefined{
  const tool=safeTool(value.tool);
  if(value.intent!=="tool"||!tool)return;
  const n=Object.keys(value).length;
  if(n===2)return {tool};
  if(n===3&&tool==="day"){
    const operation=operationFor(value.operation);
    if(operation)return {tool,operation};
  }
  if(n===4&&tool==="schedule"&&(value.field==="start"||value.field==="end")&&
     typeof value.time==="string"&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time))
    return {tool,schedule:{field:value.field,time:value.time}};
}

// Explicit requests for private management screens stay on the device.
const routes:[RegExp,Tool][]=[
  [/全機能|すべての機能|できること|何ができる|機能一覧|ツール一覧/,"menu"],
  [/通知|要確認の端末|見守り|監視/,"alerts"],
  [/ゴミ箱|イベント.*(?:戻|復元)|削除したイベント/,"trash"],
  [/イベント.*(?:消し|削除|選び|選択|切り替)/,"event"],
  [/集計確定.*取消|集計確定.*取り消|バックアップ.*復元|JSON.*(?:読|復元|取込|取り込)|記録.*復元/i,"restore"],
  [/管理者にして|管理者.*(?:渡|譲|移|変更|引き継)|権限.*(?:渡|譲|変更|引き継)|管理端末一覧/,"members"],
  [/承認待ち|申請一覧|申請.*(?:承認|却下|拒否|確認)|端末.*承認して/,"requests"],
  [/申請履歴|端末履歴|操作履歴|開催履歴/,"history"],
  [/本番.*(?:切替|切り替|変え)|(?:試験|テスト).*(?:集計|切替|切り替|モード)/,"mode"],
  [/通過記録.*CSV|記録.*(?:修正|訂正|追加|直し)|手動補正|未計測.*通過/i,"records"],
  [/CSV|PDF|PNG|JSON|バックアップ|印刷|レポート|データ出力|報告書/i,"report"],
  [/判定ライン|判定線|検出エリア|映像|遠隔操作|端末.*(?:解除|登録|ペアリング)|申請を受け付け/,"stations"],
  [/予定時刻|開場時間|閉場時間|イベント名|会場.*(?:変え|変更)/,"schedule"],
  [/画面.*ロック|外観|端末UID|システム情報|同期設定/i,"settings"],
];
const phase:[RegExp,DayAction][]=[
  [/試験運用を?開始|テスト運用を?始め/,"trial"],[/準備に戻/,"prepare"],
  [/入場制限を?(?:解除|やめ)/,"unrestrict"],[/入場を?(?:一時)?制限/,"restrict"],
  [/閉場処理を?(?:取消|取り消|キャンセル)/,"reopen"],[/開催日を?終了|イベントを?終了/,"finish"],
  [/集計を?確定/,"verify"],[/開場(?:して|する|させて|をお願い)/,"open"],[/閉場(?:して|する|させて|をお願い)/,"close"],
];
export function explicitTool(question:string):ToolRequest|undefined{
  const q=question.normalize("NFKC").replace(/\s/g,"");
  if(/しないで|しなくて|やめと|せずに|方法|やり方|教えて|仕方|なぜ|原因|どうなる|したら|してから|[{}]/.test(q))return;
  if(/^(?:何ができる|できること|全機能|機能一覧|すべての機能)[?。!]*$/.test(q))return {tool:"menu"};
  if(/(?:新規|新しい)?イベント.*(?:作成|登録|作って|つくって)|(?:文化祭|学園祭).*作って/.test(q))return;
  if(/(?:開場|開始|閉場|終了).*(?:時刻|時間|予定|時|:).*(?:変更|変え|設定)/.test(q)){
    const m=/(午前|午後)?(\d{1,2})(?:時(半|\d{1,2}分)?|:(\d{2}))/.exec(q);
    if(!m||+m[2]>23||m[1]&&+m[2]>12||q.match(/(?:\d時|\d:\d)/g)?.length!==1)return {tool:"schedule"};
    const h=m[1]?+m[2]%12+(m[1]==="午後"?12:0):+m[2];
    const min=m[3]==="半"?30:parseInt(m[3]??m[4]??"0",10);
    if(min>59)return {tool:"schedule"};
    return {tool:"schedule",schedule:{field:/閉場|終了/.test(q)?"end":"start",time:String(h).padStart(2,"0")+":"+String(min).padStart(2,"0")}};
  }
  if(!/(開い|発行|書き出|見せ|確認し|出し|出力|したい|お願い|表示|して|たい|移動|始め|変え|戻して|貸し|渡し|譲っ|消し|切り替|直し|保存|印刷|作っ|まとめ|受け付け|進め|取り消|選び|再開|開始|一覧|できる)/.test(q))return;
  for(const [pattern,tool] of routes){
    if(!pattern.test(q))continue;
    if(tool==="report")return reportFor(q);
    if(tool==="stations"){
      const entry=/入[り]?口/.test(q),exit=/出口/.test(q);
      if(entry!==exit)return {tool:entry?"in":"out"};
    }
    return {tool};
  }
  if(!/予約|時に|分後|しない|しなく|ないで|禁止|してほしくない|してはいけ|してはだめ|って言|せんといて|した場合|してもいい/.test(q)){
    for(const [pattern,operation] of phase)if(pattern.test(q))return {tool:"day",operation};
  }
}

export function reportFor(question:string):ToolRequest{
  const {period}=readPeriod(question);
  return period?{tool:"report",period}:{tool:"report"};
}

// A shortcut only prepares a review. Free-form language still goes through the model.
export function remoteShortcut(question:string):Remote|undefined{
  const match=/^(入口|入り口|出口|両方|全端末|全ての端末)(?:の)?(?:受付端末の|端末の)?(カメラを?再取得|認識(?:エンジン|処理)を?再(?:初期化|起動)|現地に?再調整を?依頼|再調整を?依頼|計測を?完全に停止)(?:して|してください|お願い|お願いします)?[。!]*$/.exec(question.normalize("NFKC").replace(/\s/g,""));
  if(!match)return;
  const side=match[1]==="出口"?"out":match[1].startsWith("入")?"in":"all";
  const action=match[2].startsWith("カメラ")?"camera":match[2].startsWith("認識")?"engine":match[2].startsWith("計測")?"stop":"recalibrate";
  return {kind:"remote",side,action};
}

// Only split independent instructions. Never detach a condition or a negation.
export function splitInstructions(question:string):string[]{
  const q=question.trim();
  if(/しない|しなく|せず|ずに|不要|拒否せず|。?と言|って言|と入力|例文|しちゃ(?:だめ|ダメ|いけ)|欲しく|ほしく|やらない|出さな|しなけれ|せんで|ないで|止めな|止めず|するな|ほしくない|欲しくない|してもいい|してはいけ|んといて|やめて|禁止|以外|なら|れば|場合|たら|とき|時に|なければ|できれば|方法|やり方|手順|説明|例えば|仮に|「|」|『|』|["{}]/.test(q))return [q];
  // A continuation supplying fields belongs to the same draft. In particular
  // a reason after 「追加して、」 must never become an unrelated cloud message.
  if(/(?:[、,，。;；]|\n)\s*(?:理由|メモ|会場|場所|イベント名|日付|開催日|時間|人数|名前)(?:は|が|[:：=])/.test(q))return [q];
  const pair=/^((?:(?:本日|今日|午前中?|午後|直近[0-9０-９]+(?:分|時間)|今)(?:の)?)?(?:集計|人数|入場者数|退場者数|入退場|レポート|報告書))と(?:その|同じ期間の)?(CSV|グラフ)(?:を|も)?(?:出して|お願い|作って|見せて)(?:ください)?[。！!]*$/i.exec(q.replace(/\s/g,""));
  if(pair)return [pair[1]+"を教えて",/^csv$/i.test(pair[2])?"同じ期間のCSVを出して":"同じ期間のグラフを見せて"];
  const shared=/^((?:入口|出口|グラフ|分析|比較|通過記録|記録|端末|設定|イベント|承認待ち|ゴミ箱)(?:(?:と|、|,|，|・)(?:入口|出口|グラフ|分析|比較|通過記録|記録|端末|設定|イベント|承認待ち|ゴミ箱))+)(の映像)?(?:を|も)?(?:見せて|開いて|表示して|出して)[。！!]*$/.exec(q.replace(/\s/g,""));
  if(shared)return shared[1].split(/と|、|,|，|・/).map(name=>name+(shared[2]??"")+"を見せて");
  const parts=q.replace(/(して|見せて|開いて|出して|教えて|お願い|止めて|止めといて|動かして|作って)(?:から|そして|それから|あと)?(?=入口|出口|承認待ち|ゴミ箱|グラフ|記録|端末|分析|設定|レポート)/g,"$1\n")
    .split(/(?:[\n。;；]+|(?<=して|開いて|見せて|出して|教えて|お願い|止めて|止めといて|動かして|作って|ください|ます|する|確認|一時停止|再開|診断|同期|から)[、,，]+|そして|それから|続いて)/)
    .map(s=>s.replace(/(して|見せて|開いて)から$/,"$1").replace(/^[\s、,，]*(?:あと|次に|それと|さらに)?\s*/,"").trim()).filter(Boolean);
  return parts.length>1?parts:[q];
}
