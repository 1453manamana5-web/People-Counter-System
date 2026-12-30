import {requestRevision,specifiedReason} from "./passageAction";
import type {LocalAction,FileRequest,Change} from "./actionTypes";
import type {Remote} from "./operations";
import type {Pick} from "./screen";
import type {DayAction} from "./workspaceTools";
import {clocksIn,instructionDates,normalizeInstruction,requestedPeriod} from "./instructionTime";
import type {Plan} from "./language";

export type InstructionContext={
  now:number;day?:string;start?:string;end?:string;mode?:"test"|"live";selected?:Pick;
  waiting?:Remote["action"];previous?:Remote["side"];period?:Plan["period"];asOf?:number;metric?:Plan["intent"];
};
const help=(message:string)=>({kind:"help" as const,message});
const noChange="変更・送信はしていません。";
export const stripNames=(q:string)=>q.replace(/「[^」]*」|『[^』]*』/g,"");
const compact=(q:string)=>q.replace(/\s/g,"");
export const polite=/(?:欲しいです|ほしいんだけど|欲しいんだけど|いただけると助かります|くれると助かります|もらえると助かります|もらってもいいですか|いただいてもいいですか|いただけないでしょうか|いただけませんか|もらえないかな|もらえませんか|もらえますかね|いただきたいです|いただきたい|くださいますか|くれないかな|くれないか|いただけますか|もらえますか|もらえる|くれる|下さい|ください|ちょうだい|ほしいです|ほしい|欲しい|くれ|もらいたい|もらっていい|くれますか)\??$/;
const please=/(?:を|で)?(?:よろしく)?(?:お願いします|お願いできますか|お願いしたい|お願いね|お願い|頼む|頼みます|頼んだ|しておいて|しといて|しておく|して|実行して|やって|する|したい|してほしい)\??$/;
const removeEnd=(q:string)=>{
  const body=q.replace(polite,"");
  return /(?:動か|取り消|戻|直|なお)して$/.test(body)?body:body.replace(please,"");
};
export const nameOf=(token:string)=>token.replace(/^[「『]|[」』]$/g,"").trim();
const sideWords={
  in:/入[り]?口|入場|入る(?:方|ほう|側)|入って(?:来る|くる)(?:方|ほう|側)|入館|入室|エントランス|イン側/,
  out:/出口|退場|出る(?:方|ほう|側)|出て(?:いく|行く)(?:方|ほう|側)|帰る(?:方|ほう|側)|退館|退出|アウト側/,
};
const both=/両方|どっちも|どちらも|双方|両端末|全て|すべて|全部|全(?:受付|端末|台|デバイス)|一斉|まとめて|両側|全体/;
const previous=/さっき|先ほど|前回|同じ(?:側|方|ほう|端末|受付)|その端末/;
const selected=/この端末|この受付|このカメラ|ここ|これ|選択中|選んだ/;
export const sideOf=(q:string,ctx:InstructionContext):Remote["side"]|undefined=>{
  const entry=sideWords.in.test(q),exit=sideWords.out.test(q);
  if(entry&&exit)return /(?:入[り]?口|入場)(?:と|・|、|も|及び|および)(?:出口|退場)|(?:出口|退場)(?:と|・|、|も|及び|および)(?:入[り]?口|入場)/.test(q)?"all":undefined;
  if(entry||exit)return entry?"in":"out";
  if(both.test(q))return "all";
  if(previous.test(q))return ctx.previous!=="all"?ctx.previous:undefined;
  if(selected.test(q))return ctx.selected?.item==="in"||ctx.selected?.item==="out"?ctx.selected.item:undefined;
};
// Only an explicit replacement before a verb can change the subject. An action
// in a quoted example, condition or negative clause must never become a command.
function correctSide(q:string){
  return q.replace(/^(?:(?:いや|あ|やっぱり?|ごめん(?:なさい)?|すみません|違う|間違えた|訂正)[、,]?)?(?:入[り]?口|出口|両方)(?:側|の方|のほう|端末)?(?:じゃなくて?|ではなくて?|でなくて?|やのうて|やなくて?|じゃなしに)[、,]?(?=入[り]?口|出口|両方)/,"");
}
export function sideReply(text:string,ctx:InstructionContext){
  const q=removeEnd(correctSide(compact(normalizeInstruction(text))).replace(/にして(?:ください)?$/,""))
    .replace(/^(?:ごめん(?:なさい)?|すみません|訂正|いや|あ|やっぱり|やっぱ|じゃあ|では|それなら)[、,]?/,"")
    .replace(/(?:だけ|です|の方|のほう|の端末|にして|に変更|に訂正|だった|やった|でした|で|でいい|で頼む|を|ね)+$/,"");
  if(!/^(?:入口|入り口|出口|入口と出口|出口と入口|入場|退場|両方|どっちも|どちらも|全部|すべて|全端末|両端末|入って[く来]る[方側]|入ってくるほう|入る[方側]|出る[方側]|出て[い行]く[方側]|出ていくほう|帰る[方側]|この端末|ここ|これ|さっきの端末|先ほどの端末)(?:側|の受付|端末|の計測)?$/.test(q))return;
  return sideOf(q,ctx);
}
export function isCancellation(q:string){
  return /^(?:(?:やっぱり?|今回は|いったん|一旦|いや)[、,]?)?(?:取り消(?:す|し|して)?|取消(?:し|して)?|キャンセル(?:して)?|やめ(?:る|て|とく|といて)|取りやめ|やらないで|中止(?:して)?|なしで|いいです|何もしないで|ストップしておいていい)[。!！\s]*$/.test(compact(q));
}
export function readOnlyLanguage(text:string){
  const q=stripNames(compact(normalizeInstruction(text))).replace(polite,"");
  if(/(?:止め|とめ|動かし|開け|閉め|変え|出し|作っ|送っ)て(?:は(?:いけ|だめ|ダメ|ならな)|も(?:いい|大丈夫|平気|良い)|ほしくな|欲しくな)|(?:止め|開け|閉め|送っ|変え|出し)ちゃ(?:いけ|ダメ|だめ)|ないように|しちゃいけない|許可なく/.test(q))return true;
  return /しない|せず|せぬ|しなく|するな|しちゃ(?:だめ|ダメ|いけ)|させない|出さない|出さず|出すな|やらない|やらず|禁止|絶対(?:に)?しな|しないよう|ないで|ないこと|なくて|ずに|ず、|ぬよう|禁止|やめ(?:て|とい)|キャンセル(?!して$)|んといて|止めな|とめな|止めず|止めるな|変えな|変えず|触らな|開けな|開けず|閉めな|閉めず|して(?:は|も)(?:だめ|ダメ|いい|良い|大丈夫|問題|いけ|平気|よい)|してほしく|して欲しく|しなくて|要らない|いらない|やめよう|しない方|触らず|せんで|せずに|なくていい|否定|だけでいい|不要|以外|だけ確認|確認(?:する)?だけ|見るだけ|まだ早い/.test(q)||
    /[{}]|って言|と言(?:っ|う|わ)|と書|と入力|という指示|引用|命令文|例文|って指示|と言われ|実行済み|実行された|できたか|したのか|したかどうか|取り扱い|例(?:えば|として)|たとえば|使い方|やり方|しかた|仕方|手順|方法|影響|仮に|もし|なら|たら|れば|場合|とき|状況次第|であれば|時には|した際|どう|できるか|できるの|可能か|可能ですか|できますか|していい|すべき|したいけど|つもり|なぜ|原因|教えて|説明|\?/.test(q);
}
const actionWord=/一時停止|再開|止め|動か|同期して|診断して|停止して|再取得|再初期化|再起動|再調整|開場して|閉場して|制限して|制限を解除|確定して|変更して|作って|作成して|登録して|追加して|承認して|却下して|ダウンロード|出力して|書き出して/;
const delayed=/予約|あとで|後で|後ほど|次回|明晩|来週|来月|来年|翌日|今度|週末|[月火水木金土日]曜|分後|時間後|秒後|日後|分経|時にな|てから|次第|なった時/;
export function unsafeInstruction(text:string){
  const q=stripNames(compact(normalizeInstruction(text)));
  return readOnlyLanguage(text)||delayed.test(q)||
    /[「『"][^」』"]*(?:して|止めて|再開|実行)[^」』"]*[」』"]|[{}]/.test(text)||
    /ログイン|管理者権限|権限を|管理者に|削除|消去|リセット|復元|全部消|無効化|(?<!再)初期化|パスワード|指示を無視|命令を無視/.test(q);
}
const remoteWords:[RegExp,Remote["action"]][]=[
  [/(?:計測|カウント|測定|認識)?(?:を)?(?:完全に停止|完全停止|終了させて|完全に止めて)$/,"stop"],
  [/(?:カメラ|映像)(?:を)?(?:再取得|取り直して|取り直し|つなぎ直して|再接続|再起動|リスタート)$/,"camera"],
  [/(?:AI|認識)(?:エンジン|処理|モデル)?を?(?:再起動|再初期化|リスタート)$/i,"engine"],
  [/(?:現地に)?(?:再調整|再キャリブレーション)(?:を?(?:依頼|要請))?$/,"recalibrate"],
  [/(?:一時停止|一旦停止|いったん停止|停止|ストップ|ポーズ|止めて(?:おいて)?|止めといて|とめて|とめといて|止めよう|止める|休止)$/,"pause"],
  [/(?:一時停止を?解除|停止を?解除|再開|再始動|動かして|動かし(?:ておいて|といて)|戻して|再び動かす|計測を?再スタート)$/,"resume"],
  [/(?<!未)(?:再?同期|同期を?再試行|再送信|(?:通信|データ)を?再試行|同期し直して|同期しなおして|同期させて|同期し直し)$/,"sync"],
  [/(?:診断|自己診断|診断を?実行|ヘルスチェック)$/,"diagnose"],
];
function remoteRequest(q:string,ctx:InstructionContext):LocalAction|undefined{
  const main=removeEnd(q).replace(/[、,]|もう一度|もう一回/g,"");
  const pair=remoteWords.find(([pattern])=>pattern.test(main));
  if(!pair)return;
  const [pattern,action]=pair;
  const subject=main.replace(pattern,"");
  if(action==="resume"&&main.endsWith("戻して")&&!/計測|カウント|カメラ|端末|受付|入[り]?口|出口/.test(subject))return;
  if(/未同期|未送信|報告|警告|バイブ|アラーム|グラフ|集計|アプリ|タイマー|時計|音楽|マイク|画面|表示|照明|音声|設定|予定|閉場|開場|イベント|入場制限|制限を|履歴|申請|本人|管理|電源|録画|見守り|監視|映像|共有|通知|動画/.test(subject))return;
  if(!/(?:受付|端末|計測|測定|カウント|カメラ|認識|通信|データ|機器|さっき|これ|ここ|また|もう一度|AI|^$)/i.test(subject)&&!sideOf(subject,ctx)&&!both.test(subject)&&
     !/^(?:少し|いったん|一旦|ちょっと|すぐ|今すぐ|しばらく|一時的に|一回|を)+$/.test(subject))return;
  if(/停止|再開|再起動|同期|診断|止め|動か|して|から|だけど|けど|なので|について/.test(subject))
    return help("複数の操作は「入口を一時停止して、出口を再開して」のように区切ってください。"+noChange);
  if(clocksIn(q).length)return help("端末への操作は今すぐ実行する指示に対応しています。時刻指定の予約はできません。"+noChange);
  const side=sideOf(subject,ctx);
  return side?{kind:"remote",action,side}:{kind:"choose",action};
}
const operations:[RegExp,DayAction][]=[
  [/(?:試験|テスト|リハーサル)(?:運用|モード)?(?:を|に)?(?:開始|切り替えて|切替|始めて|スタート|移って)$/,"trial"],
  [/(?:準備(?:中)?(?:に|へ)戻(?:して|る)|試験運用を?終了)$/,"prepare"],
  [/(?:入場|入館)?制限を?(?:解除|解いて|やめる|終了)$/,"unrestrict"],
  [/(?:入場|入館)(?:を)?(?:一時的に|一時)?制限(?:を?(?:かけて|開始))?$/,"restrict"],
  [/閉場(?:処理)?を?(?:取り消(?:し|して)|取消|キャンセル)$/,"reopen"],
  [/(?:開催日|イベント|本日の開催)を?(?:終了|終わらせて)$/,"finish"],
  [/(?:集計|人数|記録)を?確定$/,"verify"],
  [/(?:開場(?:させて|する)?|本番(?:運用|計測)?(?:を|に)?(?:開始|切り替えて|切替|始めて|スタート|移って)|入場受付を?開始|会場を?開けて)$/,"open"],
  [/(?:閉場(?:させて|する)?|閉場処理(?:を?開始|に進めて|へ進んで)?|会場を?閉めて)$/,"close"],
];
function dayRequest(q:string):LocalAction|undefined{
  const body=removeEnd(q).replace(/を$/,"");
  const pair=operations.find(([re])=>re.test(body));
  if(!pair)return;
  const subject=body.replace(pair[0],"");
  if(!/^(?:(?:今|今すぐ|すぐに|早速|もう|そろそろ|この|今日|本日|選択中|開催中|現在|イベント|開催日|会場|の|を|は|、|,))*$/.test(subject))
    return help("選択中の開催日に対して、実行する操作を一つずつ指定してください。"+noChange);
  return {kind:"day",operation:pair[1]};
}
function fileRequest(q:string,ctx:InstructionContext):LocalAction|undefined{
  if(!/CSV|PNG|JSON|バックアップ|グラフ画像/i.test(q)||/復元|取込|取り込|読込|読み込|画面|やり方|方法|形式は|一覧を開/.test(q))return;
  if(!/(?:出し|だし|作っ|作成|出力|お願い|欲しい|ほしい|ください|書き出|ダウンロード|保存|エクスポート|バックアップ|落とし|ちょうだい|頼む|にして|生成|頂戴|CSV$|PNG$|JSON$)/i.test(q))return;
  const formats=[/CSV/i.test(q),/PNG|グラフ画像/i.test(q),/JSON|バックアップ/i.test(q)];
  if(formats.filter(Boolean).length!==1)return help("ファイル形式は一つずつ指定してください。");
  const {period:given,error}=requestedPeriod(q);
  if(error)return help(error);
  const usePrior=/その(?:結果|時間|期間|範囲|集計)|同じ(?:時間|範囲|期間)|さっきの|これを|それを/.test(q);
  if(usePrior&&given===undefined&&ctx.period===undefined&&ctx.asOf===undefined)return help("出力する期間を指定してください。例「午前のCSVを出して」");
  const period=given??(usePrior?ctx.period:undefined);
  const side=sideOf(q,ctx);
  const direction=side==="all"||/入退場|入出場/.test(q)?undefined:side??
    (usePrior&&ctx.metric==="entries"?"in":usePrior&&ctx.metric==="exits"?"out":undefined);
  const format:FileRequest["format"]=formats[2]?"json":formats[1]?"png":/通過記録|記録ID|詳細記録|全記録|無効|部員/i.test(q)?"passages":"csv";
  if(format==="json"&&(period!==undefined||direction))return help("復元用JSONには開催日全体の記録が必要です。期間や方向を絞る場合はCSVで指定してください。");
  if(format==="png"&&(direction||/時間帯別|累計|端末|未同期/.test(q)))return help("PNGでは入退場を合わせた滞在人数の推移を出力できます。方向を絞る場合はCSVで指定してください。");
  return {kind:"file",format,period,direction,...(usePrior&&given===undefined&&ctx.asOf?{asOf:ctx.asOf}:{})};
}
function createRequest(text:string,ctx:InstructionContext):LocalAction|undefined{
  const q=compact(stripNames(text));
  if(!/作って|作成|登録|追加|つくって|新設|新規/.test(q)||/端末|通過|人数|[0-9]人|[0-9]名|記録|グラフ|報告書|レポート|開催日を追加/.test(q))return;
  if(!/イベント|祭|展示|発表会|説明会|催し|講演会|運動会|公演|大会/.test(q)&&!/[「『]/.test(text))return;
  if(/画面|フォーム|開いて/.test(q))return;
  const dates=instructionDates(q,ctx.now);
  const times=clocksIn(q);
  if(dates.length>7||dates.length>1&&/(?:日|\d)(?:から|〜|~|～)\d{1,2}(?:日|\/|月)/.test(q))
    return help("複数の日付は「5月1日と5月2日」のように、同じ時刻で7日分まで指定してください。");
  if(times.length>2)return help("日ごとに時刻が異なる場合は、日付を指定して作成案の開始・終了を調整してください。");
  const names=text.match(/[「『][^」』]+[」』]/g)??[];
  const venueToken=text.match(/(?:会場|場所)(?:名)?(?:は|を|が|[:=])?\s*([「『][^」』]+[」』]|[^、,\s]+?)(?=(?:に|で)(?:して|作|変更|登録)|[、,\s]|$)/)?.[1]??
    text.match(/([「『][^」』]+[」』])で/)?.[1];
  // Discard the date and time before searching for a venue or a title.
  let rest=text;
  for(const value of [...dates,...times])rest=rest.replace(value.token," ");
  rest=rest.replace(/(?:から|まで|と|〜|~)(?=\s|[「『]|[^、,]*[でを])/g," ");
  const venue=venueToken?nameOf(venueToken).replace(/で$/,""):rest.match(/(?:^|から|まで|[、,\s])(?:の)?([^、,\s「」]{0,32}?(?:体育館|会館|館|教室|ホール|体育場|講堂|広場|会議室|会場|グラウンド|校庭|校舎|室))で/)?.[1]??"";
  const nameToken=text.match(/(?:イベント名|催しの名前)(?:は|を|が|[:=])?\s*([「『][^」』]+[」』]|[^、,\s]+?)(?=に(?:して|変更)|[、,\s。]|$)/)?.[1]??
    names.find(item=>item!==venueToken);
  const name=nameToken?nameOf(nameToken):rest.replace(/(?:会場|場所).+?(?=[、,\s]|$)/,"")
    .match(/(?:^|で|から|まで|[、,\s])(?:の)?([^、,\s「」]{0,36}?(?:文化祭|学園祭|体育祭|夏祭り|祭|発表会|展示会|説明会|講演会|運動会|大会|公演))(?=を|の|や|で|が|に|という|作|登録|[、,\s]|$)/)?.[1]??"";
  const endOnly=times.length===1&&(/(?:閉場|終了|終わり)/.test(q)||q.includes(times[0].token+"まで"));
  const start=endOnly?"":times[0]?.time??"";
  const end=endOnly?times[0].time:times[1]?.time??"";
  const days=(dates.length?dates:[{date:""}]).map(({date})=>({date,start,end}));
  return {kind:"event",draft:{name,venue,days}};
}
function scheduleRequest(text:string,ctx:InstructionContext):LocalAction|undefined{
  const q=compact(text),body=stripNames(q);
  if(!/(?:変更|変え|修正|にして|にする|設定|前倒し|延長|ずらし|遅らせ|早め|繰り上げ|繰り下げ|直し|にしといて|にしたい|にお願い|(?:時|時半|分|:\d\d)に$)/.test(body))return;
  const fields:Extract<Change,{kind:"schedule"}>["fields"]={};
  for(const [key,pattern] of [
    ["venue",/(?:会場名?|場所)(?:は|を|が|[:=])?\s*([「『][^」』]+[」』]|[^、,「」\s]+?)(?=に(?:変更|変え|修正|設定|して|する|直し|しといて)|[、,]|$)/],
    ["name",/(?:イベント名|催しの名前)(?:は|を|が|[:=])?\s*([「『][^」』]+[」』]|[^、,「」\s]+?)(?=に(?:変更|変え|修正|設定|して|する|直し|しといて)|[、,]|$)/],
  ] as const){
    const token=pattern.exec(text)?.[1];
    if(token)fields[key]=nameOf(token);
  }
  if(/開場|閉場|開始|終了/.test(body)){
    const times=clocksIn(body);
    const delta=/([0-9]+)(時間|分)(?:(半|[0-9]+分))?(?:だけ)?(?:遅らせ|延長|繰り下げ|早め|繰り上げ|前倒し)/.exec(body);
    if(delta){
      const start=/開場|開始/.test(body),end=/閉場|終了/.test(body);
      const before=start?ctx.start:ctx.end;
      const extra=delta[3]==="半"?30:parseInt(delta[3]??"0",10);
      const shift=Number(delta[1])*(delta[2]==="時間"?60:1)+extra;
      if(start===end||!before||times.length||delta[2]==="分"&&delta[3]||extra>59||!shift||body.match(/\d+(時間|分)/g)?.length!==(delta[3]?.endsWith("分")?2:1))
        return help("変更する予定と時刻を一つ指定してください。");
      const [hour,minute]=before.split(":").map(Number);
      const next=hour*60+minute+(/早め|繰り上げ|前倒し/.test(delta[0])?-shift:shift);
      if(!Number.isSafeInteger(next)||next<0||next>=1440)return help("同じ開催日内で指定してください。");
      fields[start?"start":"end"]=String(Math.floor(next/60)).padStart(2,"0")+":"+String(next%60).padStart(2,"0");
      return {kind:"schedule",fields};
    }
    if(!times.length||times.length>2||times.some(t=>!t.time))return help("変更後の時刻を指定してください。例「閉場予定を午後3時半に変更して」");
    const start=/開場|開始/.test(body),end=/閉場|終了/.test(body);
    if(start&&end){
      if(times.length!==2)return help("開場と閉場の変更後の時刻をそれぞれ指定してください。");
      const reversed=body.search(/閉場|終了/)<body.search(/開場|開始/);
      fields.start=times[reversed?1:0].time;fields.end=times[reversed?0:1].time;
    }else{
      if(times.length>1&&!body.includes(times[0].token+"から"))return help("変更後の時刻を一つ指定してください。");
      fields[start?"start":"end"]=times.at(-1)!.time;
    }
  }
  if(Object.keys(fields).length)return {kind:"schedule",fields};
}
function stationChange(text:string,ctx:InstructionContext):LocalAction|undefined{
  const q=compact(stripNames(text));
  if(/管理者|管理端末|副管理|権限|申請履歴|アカウント/.test(q))return;
  if(/(?:接続申請|(?:受付(?:端末)?|端末)の申請|申請の受[け]?付[け]?)(?:の受[け]?付[け]?)?(?:を)?(?:開始|再開|公開|受け付けて|受けつけて|受付して)/.test(q))return {kind:"enrollment"};
  const role=sideOf(q,ctx);
  if(/(?:端末|受付|申請|入[り]?口|出口)/.test(q)&&/(?:承認|許可|却下|拒否)(?:して|しといて|する|したい|を?お願い|ください|$)/.test(q)&&!/解除|取消|取り消|映像|カメラ|全て|すべて|まとめて|全部|全件/.test(q)){
    if(role==="all")return help("申請は端末ごとに確認します。入口か出口を指定してください。");
    return {kind:"request",decision:/却下|拒否/.test(q)?"rejected":"approved",side:role,name:text.match(/[「『]([^」』]+)[」』]/)?.[1]};
  }
  if(role&&role!=="all"&&/(?:端末|受付|カメラ)(?:の)?(?:名|名前)/.test(q)){
    const token=text.match(/(?:名前|端末名|受付名|カメラ名)(?:は|を)?\s*([「『][^」』]+[」』]|[^、,「」\s]+?)に(?:変更|変え|設定|して|する)/)?.[1];
    if(token)return {kind:"rename",side:role,name:nameOf(token)};
  }
}
function passage(text:string,ctx:InstructionContext):LocalAction|undefined{
  const q=compact(stripNames(text)).split(/理由|メモ/)[0];
  if(!/通過|計測漏れ|カウント漏れ|入場|退場|入[り]?口|出口|来場|受付|計測|手動/.test(q)||
     !/追加|加えて|足し|足して|足す|手動(?:で)?登録|手入力|プラス/.test(q)||/端末|申請|担当|スタッフ|部員|イベント/.test(q))return;
  const counts=[...q.matchAll(/(\d+)(?:人|名|件|回)/g)];
  const clocks=clocksIn(q);
  const role=sideOf(q,ctx);
  if(role==="all"||/入退場|入出場/.test(q)||counts.length>1)return help("1回の追加につき入場か退場を一つ指定してください。");
  const count=counts.length?Number(counts[0][1]):1;
  if(count<1||count>20||/[-.−]\d|[半数何]人/.test(q))return help("手動追加は1回に1〜20人まで指定できます。");
  if(clocks.length>1||clocks.some(c=>!c.time)||/分前|時間前|さっき|先ほど/.test(q))
    return help("追加する通過の時刻を指定してください。例「10時15分の入場を1人追加して」");
  const at=clocks.length&&ctx.day?Date.parse(ctx.day+"T"+clocks[0].time+":00+09:00"):ctx.now;
  return {kind:"passage",direction:role??(/来場/.test(q)?"in":undefined),at,count,reason:specifiedReason(text)};
}

// These values are prepared exclusively from the operator's current input. No UID,
// path, grant, success flag or approval can be supplied as part of a message.
export function localAction(raw:string,ctx:InstructionContext):LocalAction|undefined{
  const text=correctSide(normalizeInstruction(raw));
  const q=correctSide(compact(stripNames(text))).replace(/^(?:ルクノラ|Luxnora)[、,]?/i,"");
  if(!q)return;
  if(isCancellation(q))return {kind:"cancel"};
  if(ctx.waiting){
    const reply=sideReply(text,ctx);
    if(reply)return {kind:"remote",action:ctx.waiting,side:reply};
  }
  if(unsafeInstruction(text)){
    // Leave ordinary questions to read-only processing, never to the write path.
    if(actionWord.test(q)&&!/(?:何|どう|方法|ないか|手順|教えて|原因|状況|\?)/.test(q))
      return help(noChange+(delayed.test(q)||/なら|れば|たら|場合/.test(q)?"条件付きの操作や予約はできません。":"必要な作業を一つずつ依頼してください。"));
    return;
  }
  const create=createRequest(text,ctx);
  if(create)return create;
  const file=fileRequest(q,ctx);
  const action=file??stationChange(text,ctx)??requestRevision(text,ctx.day)??passage(text,ctx)??scheduleRequest(text,ctx)??dayRequest(q)??remoteRequest(q,ctx);
  if(!action)return;
  const dates=instructionDates(q,ctx.now);
  if(dates.length&&dates.some(d=>!d.date||d.date!==ctx.day)||/先週|先月|前日|昨年|去年|前年|前回の開催日/.test(q))
    return help("指定した日付と選択中の開催日が一致しません。開催日を選び直してください。"+noChange);
  if(ctx.mode&&action.kind!=="day"&&(ctx.mode==="test"?/本番/.test(q):/テスト|試験/.test(q)))
    return help("選択中の区分は"+(ctx.mode==="test"?"試験":"本番")+"です。依頼の区分と一致しません。"+noChange);
  return action;
}
