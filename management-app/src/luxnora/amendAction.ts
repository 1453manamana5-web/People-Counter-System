import {isCancellation,localAction,nameOf,sideReply,stripNames,unsafeInstruction,type InstructionContext} from "./actionLanguage";
import type {Proposal} from "./actionTypes";
import {clocksIn,instructionDates,normalizeInstruction} from "./instructionTime";

type Amendment={kind:"amend";proposal:Proposal}|{kind:"cancel"}|{kind:"help";message:string};
const help=(message:string):Amendment=>({kind:"help",message});
const amend=(proposal:Proposal):Amendment=>({kind:"amend",proposal});
const unknown="訂正する項目と値を一つ指定するか、上の欄で変更してください。";
const example={
  remote:"やっぱり出口で",revision:"理由は二重計測",request:"入口に訂正",rename:"名前は正門",
  event:"会場は体育館",schedule:"閉場は午後4時半",passage:"人数は3人",
};
export function amendmentExample(p:Proposal){
  if(p.kind==="day"||p.kind==="enrollment"||p.kind==="file"||p.kind==="remote"&&p.pendingOnly)return;
  if(p.kind==="schedule"&&p.fields.end===undefined)return p.fields.start!==undefined?"開場は朝9時半":p.fields.name!==undefined?"名前は夏祭り":"会場は体育館";
  return example[p.kind];
}

// A correction is an edit to the current review, never an approval, even when
// the operator types "はい" or submits by pressing Enter.
export function amendAction(p:Proposal,raw:string,ctx:InstructionContext):Amendment{
  const text=normalizeInstruction(raw).replace(/^(?:(?:あ|いや|違う|訂正|ごめん(?:なさい)?|やっぱり?|すみません)[、,\s]*)+/,"");
  if(isCancellation(text))return {kind:"cancel"};
  if(!text||!amendmentExample(p))return help(unknown);
  const side=sideReply(text,ctx);
  if(side){
    if(p.kind==="remote")return amend({...p,side});
    if(side==="all")return help("入口か出口を一つ指定してください。");
    if(p.kind==="passage")return amend({...p,direction:side});
    if(p.kind==="request"||p.kind==="rename")return amend({...p,side});
    return help(unknown);
  }
  if(unsafeInstruction(text))return help("訂正内容を確認できません。依頼をやめる場合は「キャンセル」と入力してください。");
  const q=stripNames(text).replace(/\s/g,"");
  const dates=instructionDates(q,ctx.now);
  if(p.kind!=="event"&&dates.some(d=>!d.date||d.date!==ctx.day))return help("別の開催日には変更できません。");
  const bare=text.replace(/(?:に(?:変更|修正|訂正|直し|変え)(?:して|て)?|にして|でお願い(?:します)?|です)$/,"");
  const field=/^(イベント名|名前|名称|端末名|会場名?|場所|理由|メモ)(?:を|は|が|[:=])?\s*([「『][^」』]+[」』]|[^、,。]+)$/.exec(bare);
  if(field){
    const value=nameOf(field[2]);
    if(!value||/[「」『』]/.test(value))return help(unknown);
    const key=/理由|メモ/.test(field[1])?"reason":/会場|場所/.test(field[1])?"venue":"name";
    if(key==="reason")return p.kind==="passage"||p.kind==="revision"?amend({...p,reason:value}):help(unknown);
    if(p.kind==="event")return amend({...p,draft:{...p.draft,[key]:value}});
    if(p.kind==="schedule")return amend({...p,fields:{...p.fields,[key]:value}});
    if(key==="name"&&(p.kind==="rename"||p.kind==="request"))return amend({...p,name:value});
    return help(unknown);
  }
  const repeat=localAction(text,ctx);
  if(repeat?.kind==="remote"&&p.kind==="remote")return amend(repeat);
  if(repeat?.kind==="choose"&&p.kind==="remote")return amend({...p,action:repeat.action});
  if(repeat?.kind==="schedule"&&p.kind==="schedule")return amend({...p,fields:{...p.fields,...repeat.fields}});
  if(p.kind==="passage"){
    const count=/^(?:人数(?:は|を|[:=])?)?(\d+)(?:人|名|件|回)$/.exec(bare);
    if(count)return amend({...p,count:Number(count[1])});
  }
  if(p.kind!=="event"&&p.kind!=="schedule"&&p.kind!=="passage")return help(unknown);
  if(dates.some(d=>!d.date)||dates.length>1)return help("正しい日付を一つ指定してください。");
  const clocks=clocksIn(q);
  if(clocks.some(c=>!c.time)||clocks.length>2||!dates.length&&!clocks.length)return help(unknown);
  let rest=stripNames(bare).replace(/\s/g,"");
  for(const item of [...dates,...clocks])rest=rest.replace(item.token,"");
  if(!/^(?:開場|開始|閉場|終了|予定|時刻|時間|日時|日付|日程|開催日|通過|に|は|を|から|まで|で|の|と|[~〜、,:=])*$/.test(rest))return help(unknown);
  const [first,second]=clocks;
  const start=/開場|開始/.test(rest),end=/閉場|終了/.test(rest);
  if(start&&end&&clocks.length!==2)return help("開始と終了の時刻をそれぞれ指定してください。");
  if(p.kind==="passage"){
    if(!first||second||start||end||!ctx.day)return help("通過時刻を一つ指定してください。");
    return amend({...p,at:Date.parse(ctx.day+"T"+first.time+":00+09:00")});
  }
  const patch:{start?:string;end?:string}={};
  if(second){
    if(!(start&&end)&&!/[〜~]|から/.test(rest))return help("例「9時から16時」のように指定してください。");
    const reversed=start&&end&&rest.search(/閉場|終了/)<rest.search(/開場|開始/);
    patch.start=(reversed?second:first).time;
    patch.end=(reversed?first:second).time;
  }else if(first){
    if(end||/まで/.test(rest))patch.end=first.time;
    else if(start||/から/.test(rest))patch.start=first.time;
    else if(p.kind==="schedule"&&(p.fields.start===undefined)!==(p.fields.end===undefined))
      patch[p.fields.start!==undefined?"start":"end"]=first.time;
    else return help("開場と閉場のどちらを変更するか指定してください。");
  }
  if(p.kind==="schedule")return first?amend({...p,fields:{...p.fields,...patch}}):help(unknown);
  if(dates.length&&p.draft.days.length>1)return help("複数の開催日がある場合は上の日付欄で変更してください。");
  const days=p.draft.days.map(day=>({...day,...patch,date:dates[0]?.date??day.date}));
  return amend({...p,draft:{...p.draft,days}});
}
