import type {Plan} from "./language";

const pad=(value:number)=>String(value).padStart(2,"0");
const dayMs=86_400_000;
const digits="〇一二三四五六七八九";
const kanji=(value:string)=>{
  if(value.includes("十")){
    const [tens,ones,...rest]=value.split("十");
    if(rest.length||tens.length>1||ones.length>1)return value;
    return String((tens?digits.indexOf(tens):1)*10+(ones?digits.indexOf(ones):0));
  }
  return value.split("").map(c=>digits.indexOf(c)).join("");
};

// Normalize units only. In particular do not convert the 一 in 一時停止 or names in quotes.
export function normalizeInstruction(text:string){
  return text.normalize("NFKC").trim().replace(/[。!]+$/,"").trim()
    .replace(/「[^」]*」|『[^』]*』|[〇一二三四五六七八九十]+(?=年|月|日|時(?!停止|的)|分|人|名|件)/g,
      token=>/^[「『]/.test(token)?token:kanji(token));
}
export function jstDate(now:number){
  return new Date(now+32_400_000).toISOString().slice(0,10);
}
const datePattern=/明後日|あさって|明日|あした|本日|今日|きょう|昨日|きのう|(?:(\d{4})[年\/-])?(\d{1,2})[月\/-](\d{1,2})日?/g;
export function instructionDates(text:string,now:number){
  const relative:Record<string,number>={明後日:2,あさって:2,明日:1,あした:1,本日:0,今日:0,きょう:0,昨日:-1,きのう:-1};
  return [...text.matchAll(datePattern)].map(match=>{
    const date=match[2]?(match[1]??jstDate(now).slice(0,4))+"-"+pad(+match[2])+"-"+pad(+match[3]):
      jstDate(now+relative[match[0]]*dayMs);
    const stamp=Date.parse(date+"T00:00:00Z");
    return {token:match[0],date:Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===date?date:""};
  });
}
const clockPattern=/正午|(?:午前|午後|朝|夕方|夜|お昼|昼)?\d{1,3}(?:時(?!間)(?:半|\d{1,3}分)?|:\d{1,3})/g;
function parseClock(token:string,pm=false){
  if(token==="正午")return "12:00";
  const m=/^(午前|午後|朝|夕方|夜|お昼|昼)?(\d{1,2})(?:時(?:(\d{1,2})分|半)?|:(\d{2}))$/.exec(token);
  if(!m)return "";
  let h=Number(m[2]);
  const min=token.endsWith("半")?30:Number(m[3]??m[4]??0);
  if(h>23||min>59||m[1]&&h>12)return "";
  if(m[1])h=h%12+(/午前|朝/.test(m[1])?0:12);
  else if(pm&&h>0&&h<12)h+=12;
  return pad(h)+":"+pad(min);
}
export function clocksIn(text:string){
  const matches=[...text.matchAll(clockPattern)];
  return matches.map((match,i)=>({
    token:match[0],index:match.index!,
    time:parseClock(match[0],i>0&&/午後|夕方|お昼|昼|正午/.test(matches[i-1][0])),
  }));
}
const minutes=(time:string)=>Number(time.slice(0,2))*60+Number(time.slice(-2));
type Period={period?:Plan["period"];error?:string};
const invalid={error:"期間を確認してください。例「直近30分」「午前」「10時から11時半」"};
// A malformed range must not silently download the entire ledger.
export function requestedPeriod(text:string):Period{
  const q=normalizeInstruction(text).replace(/\s/g,"")
    .replace(/(?<![\d:])(\d{1,2})(?:〜|~|–|—|-|から)(?=(?:午前|午後)?\d{1,2}時)/g,"$1時から")
    .replace(/(?:直近|過去|ここ|この|最近)(?:の)?半時間/,"直近30分")
    .replace(/^(\d+(?:時間|分)(?:間|半)?)(?=の|だけ|分の)/,"直近$1");
  const clocks=clocksIn(q);
  const relative=[...q.matchAll(/(?:直近|過去|ここ|この|最近|最後)(?:の)?(\d+)(分|時間)(?:間)?(半|\d+分)?/g)];
  if(relative.length){
    if(relative.length>1||clocks.length||/午前|午後/.test(q))return invalid;
    const [,value,unit,extra]=relative[0];
    const mins=extra==="半"?30:parseInt(extra??"0",10);
    const period=Number(value)*(unit==="時間"?60:1)+mins;
    return unit==="分"&&extra||mins>59||period<=0||period>1440?invalid:{period};
  }
  if(clocks.some(c=>!c.time))return invalid;
  if(clocks.length){
    const [start,end]=clocks;
    const from=minutes(start.time);
    if(clocks.length===2){
      const between=q.slice(start.index+start.token.length,end.index);
      const to=minutes(end.time);
      return /^(?:から|〜|~|–|—|-)$/.test(between)&&from<to?{period:{from,to}}:invalid;
    }
    if(clocks.length!==1)return invalid;
    const tail=q.slice(start.index+start.token.length);
    if(/^台/.test(tail)&&from%60===0)return {period:{from,to:from+60}};
    if(/^(?:から|以降)/.test(tail))return {period:{from,to:1440}};
    if(/^まで/.test(tail)&&from>0)return {period:{from:0,to:from}};
    return invalid;
  }
  if(/直近|過去\d|最近\d|\d+(?:時間|分)|午前.*午後|午後.*午前/.test(q))return invalid;
  return /午前/.test(q)?{period:"am"}:/午後/.test(q)?{period:"pm"}:{};
}
