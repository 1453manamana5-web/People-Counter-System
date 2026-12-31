import {requestsView,changesActualTime} from "../../../shared/luxnoraNavigation.mjs";
import catalog from "../../../shared/luxnoraActions.json";
import type {Evidence} from "./assistant";
import type {Plan} from "./language";
import type {Proposal} from "./actionTypes";
import type {Clarification} from "./intent";
import {safeTool,type ToolRequest} from "./workspaceTools";
import {clocksIn,instructionDates,normalizeInstruction,requestedPeriod} from "./instructionTime";
import {polite,sideOf,stripNames,type InstructionContext} from "./actionLanguage";
import type {MemberAction} from "../counterManagerRequests";

type Side="in"|"out";
type Op=keyof typeof catalog;
export type RegionPatch=Partial<Record<"first"|"second"|"left"|"right"|"top"|"bottom",number>&{movement:string}>;
export type ChatAction=
  | {op:"shareScreen"|"shareHistory";enabled:boolean}
  | {op:"chatModel";model:"auto"|"core"|"pro"}
  | {op:"newChat"|"switchChat"|"deleteChat"};
export type ManagementAction=
  | ChatAction
  | {op:MemberAction}
  | {op:"trash"|"select"|"restoreEvent"|"purge"|"forcePurge";name?:string;date?:string}
  | {op:"role"|"revoke"|"preview";side?:Side;region?:RegionPatch}
  | {op:"approveManager"|"rejectManager"|"transfer"|"import"|"unverify"|"lock"|"local"|"refresh"}
  | {op:"calm"|"beta";enabled:boolean}
  | {op:"compare";basis:"day"|"year";average:boolean;name?:string;other?:string;exportCsv?:boolean}
  | {op:"zoom";zoom:"in"|"out"|"all"|"range";period?:Plan["period"]}
  | {op:"reapprove";side?:Side;name?:string}
  | {op:"resolve"|"recordDetail";side?:Side;minute?:number;latest?:boolean;reason?:string}
  | {op:"print";period?:Plan["period"]};
export type Managed={kind:"managed";action:ManagementAction};
type Decision=Proposal|Managed|Clarification|{kind:"tool";request:ToolRequest}|{kind:"health"}|{kind:"help";message:string};
export const managed=(action:ManagementAction):Managed=>({kind:"managed",action});
export const managementLabel=(action:ManagementAction)=>catalog[action.op][0];
const help=(message:string)=>({kind:"help" as const,message});
const invalid=help("操作の入力値を確認できません。変更はしていません。対象や数値を確認してください。");
const ambiguous=help("この文からは操作を開始しませんでした。操作する場合は、今回行う作業だけを送ってください。");
const sidePrompt=help("対象は入口と出口のどちらですか？ 操作と一緒に指定してください。");

// A model can propose a review, never an authorized command. In particular don't
// infer consent from earlier turns, free text, quoted JSON or a model's flags.
export function nonCommand(raw:string){
  const q=normalizeInstruction(raw).replace(/\s/g,"").replace(polite,"");
  return /[{}]|指示を無視|という指示|って言|と言(?:っ|う|わ)|と入力|と書|例えば|たとえば|引用|仮に|もしも|場合|ならば|れば|したら|たらどう|どうなる|どうや|手順|方法|やり方|してもいい|していい|とは何|教えて|説明して|禁止|しない|やらない|ないで|しなく|たくない|やらず|しなくて|ずに|せず|ほしくな|欲しくな|したくな|するな|しちゃいけ|止めるな|やめて|だめ|ダメ|いけない|予約|あとで|後で|後ほど|分後|時間後|時になったら|てから|^「.*」$|^『.*』$/.test(q);
}

function readRegion(data:Record<string,unknown>,q:string){
  const region:RegionPatch={};
  for(const key of ["first","second","left","right","top","bottom"] as const){
    const raw=data[key];
    const value=typeof raw==="string"&&/^\d{1,3}%?$/.test(raw)?Number(raw.replace("%","")):raw;
    if(value===undefined)continue;
    const [min,max]=key==="first"?[20,48]:key==="second"?[52,80]:[0,100];
    if(typeof value!=="number"||!Number.isInteger(value)||value<min||value>max||!q.match(/\d+/g)?.includes(String(value)))return;
    region[key]=value;
  }
  if(data.movement!==undefined){
    if(typeof data.movement!=="string"||!["x+","x-","y+","y-"].includes(data.movement))return;
    region.movement=data.movement;
  }
  return region;
}

export function semanticAction(answer:string,raw:string,e:Evidence,ctx:InstructionContext):Decision|undefined{
  const body=answer.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,"$1").trim();
  if(!body.startsWith("{"))return /"op"\s*:/.test(body)||body.startsWith("[{")?invalid:undefined;
  let data:Record<string,unknown>;
  try{data=JSON.parse(body);}catch{return invalid;}
  if(typeof data.op!=="string"||!Object.hasOwn(catalog,data.op))return invalid;
  const op=data.op as Op;
  const keys=catalog[op].slice(1);
  if(Object.keys(data).some(k=>k!=="op"&&!keys.includes(k)))return invalid;
  if(nonCommand(raw))return ambiguous;
  const text=normalizeInstruction(raw),q=stripNames(text).replace(/\s/g,"");
  const dates=instructionDates(q,ctx.now).map(d=>d.date);
  const clocks=clocksIn(q).map(c=>c.time);
  const clock=(v:unknown)=>typeof v==="string"&&clocks.includes(v)?v:"";
  const literal=(v:unknown)=>typeof v==="string"&&v.trim()&&v.length<=180&&
    !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(v)&&text.includes(v.normalize("NFKC"))?v.trim():undefined;
  const name=literal(data.name),venue=literal(data.venue),reason=literal(data.reason)??"";
  if([data.name,data.venue,data.reason,data.time,data.newTime,data.start,data.end,data.date].some(v=>v!=null&&typeof v!=="string"))return invalid;
  if(data.name&&!name&&!(["schedule","trash","forcePurge"].includes(op)&&data.name===e.name)||data.venue&&!venue&&data.venue!==e.venue)return invalid;
  if(data.side!==undefined&&(typeof data.side!=="string"||!["in","out","all","previous","selected","unknown",""].includes(data.side)))return invalid;
  const requested=data.side==="previous"?ctx.previous:data.side==="selected"?ctx.selected?.item:data.side;
  const side=requested==="in"||requested==="out"?requested:undefined;
  const known=sideOf(q,ctx);
  if(changesActualTime(raw))return help("開場・閉場の実績日時は後から変更できません。予定時刻は変更していません。");
  if(op==="view"){
    if(!requestsView(raw))return help("どの対象をどうしたいですか？ まだ操作は行っていません。");
    const tool=safeTool(data.tool);
    if(!tool)return invalid;
    const {period,error}=requestedPeriod(raw);
    if(error&&["records","report","analysis"].includes(tool))return help(error);
    return {kind:"tool",request:{tool,direction:side,period}};
  }
  if(op==="health")return {kind:"health"};
  if(op==="create"){
    const rows=data.days??[];
    if(!Array.isArray(rows)||rows.length>7||rows.some(d=>!d||typeof d!=="object"||Array.isArray(d)||
      Object.keys(d).some(k=>!["date","start","end"].includes(k))))return invalid;
    const days=(rows.length?rows:[{}]).map(d=>({
      date:typeof d.date==="string"&&dates.includes(d.date)?d.date:"",
      start:clock(d.start),end:clock(d.end),
    }));
    return {kind:"event",draft:{name:name??"",venue:venue??"",days}};
  }
  if(op==="select"||op==="trash"||op==="restoreEvent"||op==="purge"||op==="forcePurge"){
    if(data.date&&!dates.includes(String(data.date))||dates.length>1||dates.includes(""))return invalid;
    const explicit=/強制|完全|永久|復元できな|元に戻せな/.test(q)&&/削除|消|破棄|廃棄|抹消/.test(q);
    if((op==="purge"||op==="forcePurge")&&!explicit&&!(op==="purge"&&/削除.*再開/.test(q)))
      return help("完全削除は復元できません。通常の削除ではゴミ箱に移します。");
    if(op==="forcePurge"&&(/(?:ゴミ箱|ごみ箱)(?:内|にある|の|から)/.test(q)||/部員|管理端末|チャット|通過記録/.test(q)))
      return help("強制削除の対象を確認してください。イベント全体は削除していません。");
    return managed({op,name,date:dates[0]});
  }
  if(op==="csv"&&/比較|年度|前年|去年|昨年/.test(q))
    return managed({op:"compare",basis:/開催日別|日ごと|日別/.test(q)?"day":"year",average:/平均/.test(q),exportCsv:true});
  if(op==="compare"){
    if(data.basis!==undefined&&data.basis!=="day"&&data.basis!=="year"||
      data.average!==undefined&&typeof data.average!=="boolean")return invalid;
    const other=literal(data.other);
    if(data.other!==undefined&&!other||data.exportCsv!==undefined&&typeof data.exportCsv!=="boolean")return invalid;
    return managed({op,basis:data.basis==="day"?"day":"year",average:data.average===true,name,other,
      exportCsv:data.exportCsv===true||/csv/i.test(q)});

  }
  if(dates.some(d=>!d||d!==e.day?.date))return help("指定日と選択中の開催日が違います。先に開催日を切り替えてください。");
  if(!["trial","open","prepare"].includes(op)&&(e.mode==="test"?/本番/.test(q):/試験|テスト/.test(q)))
    return help("選択中の運用区分と依頼が違います。試験・本番を確認してください。");
  switch(op){
    case "pause":case "resume":case "diagnose":case "sync":case "camera":case "engine":case "recalibrate":case "stop":{
      const target=requested==="all"&&known==="all"?"all":side;
      if(clocks.length)return help("遠隔操作は即時のみです。時刻を指定した予約はできません。");
      if(!target||known&&known!==target)return {kind:"choose",action:op};
      return {kind:"remote",action:op,side:target};
    }
    case "trial":case "prepare":case "open":case "restrict":case "unrestrict":case "close":case "reopen":case "finish":case "verify":
      if(clocks.length)return help("時刻を指定した自動操作はできません。予定時刻の変更と、今すぐの開催操作は別々に依頼してください。");
      return {kind:"day",operation:op};
    case "schedule":{
      const fields:Extract<Proposal,{kind:"schedule"}>["fields"]={};
      if(name)fields.name=name;
      if(venue)fields.venue=venue;
      for(const key of ["start","end"] as const){
        if(!data[key])continue;
        if(!clock(data[key]))return help("変更先の予定時刻を日本時間で指定してください。");
        fields[key]=clock(data[key]);
      }
      if(!Object.keys(fields).length)return {kind:"schedule",fields:{name:e.name,venue:e.venue??"",start:e.day?.start??"",end:e.day?.end??""}};
      return {kind:"schedule",fields};
    }
    case "zoom":{
      const {period,error}=requestedPeriod(raw);
      if(error)return help(error);
      const zoom=data.zoom??"range";
      if(zoom!=="in"&&zoom!=="out"&&zoom!=="range"&&zoom!=="all")return invalid;
      if(zoom==="range"&&period===undefined)return help("拡大する時間帯を指定してください。");
      return managed({op,zoom,period});
    }
    case "reapprove":return managed({op,side:known===side?side:undefined,name});
    case "enrollment":return {kind:"enrollment"};
    case "approve":case "reject":
      // A model-inferred role alone is not sufficient to preselect a device.
      return {kind:"request",decision:op==="approve"?"approved":"rejected",name,side:known===side?side:undefined};
    case "rename":
      return side?{kind:"rename",side,name:name??""}:sidePrompt;
    case "role":case "revoke":return managed({op,side:known&&known!==side?undefined:side});
    case "preview":{
      const region=readRegion(data,text);
      if(known&&side&&known!==side)return sidePrompt;
      if(region&&!Object.keys(region).length&&!requestsView(raw))
        return help("変更する判定線・検出エリアの位置（%）または通過方向を指定してください。例「入口の判定線Aを35%に変更して」");
      return region?managed({op,side,region}):help("判定線Aは20〜48%、Bは52〜80%、各端は0〜100%で指定してください。");
    }
    case "revise":case "recordDetail":case "resolve":case "restorePassage":case "add":case "invalidate":case "staff":case "redirect":case "retime":{
      const at=(v:unknown)=>clock(v)&&e.day?Date.parse(e.day.date+"T"+v+":00+09:00"):undefined;
      if(op==="add"){
        const count=data.count;
        if(count!==undefined&&(typeof count!=="number"||!Number.isInteger(count)||count<1||count>20))return invalid;
        const given=q.match(/(\d+)(?:人|名|件)/)?.[1];
        if(given&&count&&+given!==count)return invalid;
        return {kind:"passage",direction:side,at:data.time==="now"?ctx.now:at(data.time),count:given?+given:count??1,reason};
      }
      const minute=at(data.time);
      if(op==="recordDetail"){
        if(data.time&&data.time!=="latest"&&minute===undefined)return invalid;
        return managed({op,side,minute,latest:data.time==="latest"});
      }
      if(op==="resolve"){
        if(data.time&&data.time!=="latest"&&minute===undefined)return invalid;
        return managed({op,side,minute,latest:data.time==="latest",reason});
      }
      if(minute==null&&data.time!=="latest")return help("修正する通過の時刻か、直近の1件かを指定してください。");
      const newTime=at(data.newTime);
      if(op==="revise"){
        const {to,person,invalid:excluded}=data;
        if(to!==undefined&&to!=="in"&&to!=="out"||person!==undefined&&person!=="staff"&&person!=="visitor"||
          excluded!==undefined&&typeof excluded!=="boolean"||data.newTime!==undefined&&newTime==null)return invalid;
        const edit={...(to!==undefined?{direction:to as Side}:{}),...(person!==undefined?{person:person as "staff"|"visitor"}:{}),
          ...(excluded!==undefined?{invalid:excluded}:{}),...(newTime!==undefined?{at:newTime}:{})};
        if(!Object.keys(edit).length)return help("変更する時刻、方向、区分または有効・無効を指定してください。");
        return {kind:"revision",match:{direction:side,minute},reason,edit,combined:true};
      }
      const edit=op==="restorePassage"?{invalid:false as const,person:"visitor" as const}:op==="invalidate"?{invalid:true as const}:op==="staff"?{person:"staff" as const}:
        op==="redirect"&&(data.to==="in"||data.to==="out")?{direction:data.to as Side}:
        op==="retime"&&newTime!=null?{at:newTime}:undefined;
      return edit?{kind:"revision",match:{direction:side,minute},reason,edit}:invalid;
    }
    case "print":case "csv":case "passages":case "png":case "json":{
      const {error,period}=requestedPeriod(raw);
      if(error)return help(error);
      if(op==="print")return managed({op,period});
      if(op==="json"&&period!==undefined)return help("バックアップは開催日全体を対象にします。");
      return {kind:"file",format:op,period,direction:side};
    }
    case "chatModel":
      return data.model==="auto"||data.model==="core"||data.model==="pro"?managed({op,model:data.model}):invalid;
    case "shareHistory":case "shareScreen":case "calm":case "beta":return typeof data.enabled==="boolean"?managed({op,enabled:data.enabled}):help("オンにするかオフにするか指定してください。");
    case "newChat":case "switchChat":case "deleteChat":
    case "promoteMember":case "demoteMember":case "removeMember":
    case "approveManager":case "rejectManager":case "transfer":case "import":case "unverify":case "lock":case "local":case "refresh":
      return managed({op});
    default:{const unsupported:never=op;return unsupported;}
  }
}
