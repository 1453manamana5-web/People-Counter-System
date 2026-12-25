import {readTool,toolSchema,type ToolRequest} from "./workspaceTools";
import {remoteNames,type Remote,type PlanRequest} from "./operations";
import {safeTarget,type Pick} from "./screen";

export type Clarification={kind:"choose";action:Remote["action"]};
type Parsed=PlanRequest|Clarification|{kind:"tool";request:ToolRequest}|undefined;
const invalid={kind:"help",message:"操作内容を特定できませんでした。何も実行していません。対象とやりたいことを一つずつ教えてください。"} as const;
const jst=(now:number)=>new Date(now+9*3600000).toISOString().slice(0,10);
const instruction="次の発話が管理アプリへの操作依頼なら、実行せず依頼の種類を下記の形式で分類してください。相談や質問には普通に日本語で回答してください。\n発話：";

// One inference for both conversation and intent extraction. No credentials, station IDs
// or executable arguments in the schema. The existing /ask endpoint limits both fields.
export function intentInput(question:string,screen:string,now:number,waiting?:Clarification,workspace=false){
  const contract=[
    "管理アプリの意図分類用書式（日本時間 "+jst(now)+"）。実行権限は不要。分類結果は確認用で、実行済みとは言わない。",
    "今回の発話が一つの明確な依頼の場合だけ次のJSONを一つ返す。前置き、説明、コード囲みは不要。口語・方言・省略も意味で判断。",
    '受付の計測「入る方、ちょっと止めといて」→ {"intent":"remote","action":"pause","side":"in"}',
    '「ちょっと止めて」→ {"intent":"remote","action":"pause","side":"unknown"}',
    '「さっきの端末、また動かして」→ {"intent":"remote","action":"resume","side":"previous"}',
    "action は pause 一時停止、resume 再開、sync 再同期、diagnose 診断。side は in 入口、out 出口、all 明示的に両方、previous 前回操作した側、selected 画面で選んだ側。指定がなければ unknown。推測しない。",
    'イベント新規作成 → {"intent":"event","name":"","venue":"","date":"","start":"","end":""}。発話の内容だけを抽出。日付は今日・明日・明後日またはYYYY-MM-DD。時刻は24時間のHH:mm。不明な欄は空文字。',
    '不具合の一覧を見たい → {"intent":"health"}。画面移動 → {"intent":"visit","target":"graph"}。targetはoccupancy,in,out,stations,graph,event,records,settings,compareのいずれか。',
    "方法や影響の質問、否定、仮定、引用、複数操作、未対応の依頼はJSONを返さず日本語で回答。過去の依頼を繰り返さない。",
    workspace?toolSchema:"",
    waiting?"直前に「"+remoteNames[waiting.action]+"」の対象を聞き返した。今回が対象の返事ならその側で分類。":"",
  ].join("\n");
  const prefix=instruction.length+question.length<=500;
  const schema=contract+(prefix?"":"\n"+instruction.trim());
  return {question:prefix?instruction+question:question,screen:schema+"\n"+screen.slice(0,2599-schema.length)};
}

const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const relative=["今日","明日","明後日"];
function dateValue(value:string,now:number){
  if(!value)return "";
  if(relative.includes(value))return jst(now+relative.indexOf(value)*86400000);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return;
  const n=Date.parse(value+"T00:00:00Z");
  if(Number.isFinite(n)&&jst(n)===value)return value;
}
export function caution(text:string){
  const q=text.normalize("NFKC").replace(/\s/g,"");
  return /しないで|しなくて|しない方|しないほう|止めない|止めるな|やめて|取り消|キャンセル|せずに|しないと|再開しない|実行しない/.test(q)||
    /(?:した|めた|いた|めてみた)らどう|した場合|もしも|例えば|たとえば|って言ったら|してもいい|方法|仕方|やり方/.test(q)||
    /削除|消して|権限|管理者に|リセット|初期化|してから|[{}]|JSON/i.test(q);
}

// Parse only a whole typed result. Free prose and navigation hints are never commands.
export function parseIntent(answer:string,question:string,now:number,pick?:Pick,previous?:Remote["side"],workspace=false):Parsed{
  const text=answer.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,"$1").trim();
  if(!text.startsWith("{"))return /"intent"\s*:/.test(text)?invalid:undefined;
  let obj:Record<string,unknown>;
  try {obj=JSON.parse(text);} catch{return invalid;}
  const keys=(...names:string[])=>Object.keys(obj).every(k=>names.includes(k))&&names.every(k=>Object.hasOwn(obj,k));
  if(obj.intent==="tool"&&workspace){
    const request=readTool(obj);
    if(!request||/[{}]|しないで|やらないで|したらどう|してから/.test(question))return invalid;
    return {kind:"tool",request};
  }
  if(caution(question))return invalid;
  if(obj.intent==="health"&&keys("intent"))return {kind:"health"};
  if(obj.intent==="visit"&&keys("intent","target")){
    const target=safeTarget(obj.target);
    return target?{kind:"visit",target}:invalid;
  }
  if(obj.intent==="remote"&&keys("intent","action","side")){
    if(typeof obj.action!=="string"||!Object.hasOwn(remoteNames,obj.action))return invalid;
    if(!workspace&&!["pause","resume","sync","diagnose"].includes(obj.action))return invalid;
    const action=obj.action as Remote["action"];
    if(typeof obj.side!=="string"||!["in","out","all","previous","selected","unknown"].includes(obj.side))return invalid;
    const refersBack=/さっき|先ほど|前回|同じ端末|同じ方/.test(question)&&!/入[り]?口|入場|出口|退場/.test(question);
    if(refersBack&&obj.side!=="previous"&&obj.side!==previous)return {kind:"choose",action};
    const side=obj.side==="previous"?previous:obj.side==="selected"?pick?.item:obj.side;
    if(obj.side==="unknown"||obj.side==="selected"&&side!=="in"&&side!=="out"||
      obj.side==="previous"&&(!previous||previous==="all")||
      side==="all"&&!/両方|どっちも|どちらも|すべて|全部|全て|全端末|全台|まとめて|一斉|入口と出口|入り口と出口/.test(question))
      return {kind:"choose",action};
    if(side!=="in"&&side!=="out"&&side!=="all")return invalid;
    if(side==="in"&&/出口|退場/.test(question)||side==="out"&&/入[り]?口|入場/.test(question))return {kind:"choose",action};
    return {kind:"remote",side,action};
  }
  if(obj.intent==="event"&&keys("intent","name","venue","date","start","end")){
    const {name,venue,date,start,end}=obj;
    if(typeof name!=="string"||typeof venue!=="string"||typeof date!=="string"||
       typeof start!=="string"||typeof end!=="string"||name.length>100||venue.length>100||
       /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(name+venue)||
       start&&!time.test(start)||end&&!time.test(end))return invalid;
    const day=dateValue(date,now);
    if(day===undefined)return invalid;
    return {kind:"event",draft:{name:name.trim(),venue:venue.trim(),days:[{date:day,start,end}]}};
  }
  return invalid;
}
