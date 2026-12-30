import {sideOf,stripNames,unsafeInstruction,type InstructionContext} from "./actionLanguage";
import type {Proposal} from "./actionTypes";
import {clocksIn,instructionDates,normalizeInstruction} from "./instructionTime";
import {parseIntent,type Clarification} from "./intent";
import type {PlanRequest,Remote} from "./operations";
import type {DayAction,ToolRequest} from "./workspaceTools";

const requestVerb=/お願い|頼む|頼み|しといて|やって|して|変え|動か|作って|つくって|とめて|止めて|休ま[せし]|休めて|切って|始めて|閉めて|開けて|させて|やっといて|やっておいて|やっとく|にしたい|ください|欲しい|ほしい|使えるように|直して|入れて|に戻|始めよ|進めて|送り直|終わらせて|走らせて/;
const remoteTerms:Record<Remote["action"],RegExp>={
  pause:/一時停止|止め|とめ|休(?:ま|め|憩|止)|ストップ|ポーズ/,
  resume:/再開|復帰|動か|戻し|再稼働|走らせ|元どおり|続け|再スタート/,
  diagnose:/診断|点検|チェック|検査|調べ|ヘルスチェック/,
  sync:/同期|再送|送り直|通信.*再試行|サーバー.*送/,
  camera:/カメラ.*(?:再取得|再接続|つなぎ直|再起動|取り直)/,
  engine:/(?:認識|AI).*(?:再起動|再初期化|リスタート)/i,
  recalibrate:/再調整|調整し直|キャリブレーション/,
  stop:/(?:計測|認識|カウント).*(?:完全(?:に)?停|完全に止め|終了)/,
};
const dayTerms:Record<DayAction,RegExp>={
  trial:/試験|テスト|リハーサル/,prepare:/準備(?:中)?に戻|試験.*(?:終|止)/,
  open:/開場|本番.*(?:始|切替|開始)|会場.*開け/,restrict:/(?:入場|入館|入るの).*(?:制限|規制|絞)/,
  unrestrict:/(?:制限|規制).*(?:解除|解い|外し|終わ|やめ)/,close:/閉場|会場.*閉め/,
  reopen:/閉場.*(?:取り消|取消|戻|中止)/,finish:/(?:開催日|イベント|今日の開催).*(?:終了|終わらせ)/,
  verify:/(?:集計|人数|記録).*(?:確定|最終承認)/,
};
const ambiguous={kind:"help",message:"変更・送信はしていません。「入口を一時停止して」「開場時刻を10時に変更して」のように、対象と操作を組み合わせてください。"} as const;
type Decision=PlanRequest|Proposal|Clarification|{kind:"tool";request:ToolRequest}|undefined;

// Schema validation prevents arbitrary payloads. These checks additionally bind
// a model proposal to the operator's words, including dates, subject and action.
export function modelDecision(answer:string,raw:string,ctx:InstructionContext,workspace:boolean):Decision{
  const parsed=parseIntent(answer,raw,ctx.now,ctx.selected,ctx.previous,workspace);
  if(!parsed||parsed.kind==="help"||parsed.kind==="visit"||parsed.kind==="health")return parsed;
  if(parsed.kind==="tool"&&!parsed.request.operation&&!parsed.request.schedule)return parsed;
  const text=normalizeInstruction(raw),q=stripNames(text.replace(/\s/g,""));
  if(unsafeInstruction(raw)||!requestVerb.test(q)||/[。;；\n]|過去|前週|先週|先月|昨年|去年|そのうち|ふりを|と言って|とは言|って返|[「『].*命令/.test(q))return ambiguous;
  const dates=instructionDates(q,ctx.now),times=clocksIn(q);
  if(parsed.kind==="event"){
    if(!/登録|新規|作成|作っ|つくっ|設け|新設|予定.*入れ/.test(q)||dates.length>1||times.length>2)return ambiguous;
    const {name,venue,days:[day]}=parsed.draft;
    if(name&&!text.includes(name)||venue&&!text.includes(venue)||day.date&&dates[0]?.date!==day.date||
      day.start&&times[0]?.time!==day.start||day.end&&times.at(-1)?.time!==day.end)return ambiguous;
    return parsed;
  }
  if(dates.some(d=>!d.date||d.date!==ctx.day))return ambiguous;
  if(parsed.kind==="tool"){
    const {schedule,operation}=parsed.request;
    if(schedule){
      const start=/開場|開始/.test(q),end=/閉場|終了/.test(q);
      if(start===end||start!==(schedule.field==="start")||times.length!==1||times[0].time!==schedule.time||!/変更|変え|設定|修正|直し|にして/.test(q))return ambiguous;
      return {kind:"schedule",fields:{[schedule.field]:schedule.time}};
    }
    if(!operation||times.length||!dayTerms[operation].test(q))return ambiguous;
    const matches=(Object.keys(dayTerms) as DayAction[]).filter(key=>dayTerms[key].test(q));
    if(matches.some(key=>key!==operation&&!(operation==="reopen"&&key==="close")&&
      !(operation==="unrestrict"&&key==="restrict")&&!(operation==="prepare"&&key==="trial")))return ambiguous;
    return {kind:"day",operation};
  }
  if(times.length||/履歴|映像|管理|録画|通知|電源|閉場|開場|予定|制限|未同期|未送信|音楽|時計|マイク|タイマー|アラーム|表示|画面|照明|動画|音声|共有/.test(q)||
     !remoteTerms[parsed.action].test(q)||ctx.mode&&(ctx.mode==="live"?/試験|テスト/.test(q):/本番/.test(q)))return ambiguous;
  const hits=(Object.keys(remoteTerms) as Remote["action"][]).filter(key=>remoteTerms[key].test(q));
  if(hits.some(key=>key!==parsed.action&&!(parsed.action==="stop"&&key==="pause")))return ambiguous;
  const side=sideOf(q,ctx);
  if(parsed.kind==="choose"||!side||side!==parsed.side)return {kind:"choose",action:parsed.action};
  return parsed;
}

export function advice(answer:string){
  const content=answer.slice(0,2400);
  const claims=/(?:実行|送信|変更|設定|停止|再開|開場|閉場|承認|修正|追加|再同期|作成|保存|削除|出力|確定|ダウンロード|診断|解除)(?:が|を)?(?:完了|済み|いたしました|しました|しておきました)|止めました|開けました|閉めました|処理が完了/;
  return claims.test(content.replace(/[*_\s]/g,""))?
    "AIの回答からは操作結果を確認できません。今回の依頼による変更・送信はありません。操作する場合は対象と作業を指定してください。":content;
}
