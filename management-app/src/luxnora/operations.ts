import type {EventDraft} from "../CounterEventPanels";
import type {CounterStation} from "../counterManagementData";
import type {Evidence} from "./assistant";
import type {ActionContext,Change,Confirmation,FileRequest,Outcome,Progress} from "./actionTypes";
import type {Destination,Pick} from "./screen";

export const remoteNames={pause:"一時停止",resume:"再開",sync:"同期を再試行",diagnose:"端末診断",stop:"計測を停止",camera:"カメラを再取得",engine:"認識エンジンを再初期化",recalibrate:"現地に再調整を依頼"};
export type Remote={kind:"remote";side:"in"|"out"|"all";action:keyof typeof remoteNames;pendingOnly?:true};
export type PlanRequest=Remote|{kind:"event";draft:EventDraft}|{kind:"help";message:string}|{kind:"health"}|{kind:"visit";target:Destination};
export type Controls={
  renderManagement?:(props:import("./ManagementReview").ManagementPrompt)=>import("react").ReactNode;
  trashCurrent?:()=>Promise<string>;
  catalog?:import("../counterEvents").SeriesAndDays|null;
  create:(draft:EventDraft)=>Promise<boolean|Outcome>;
  dispatch:(request:Remote,expected:string,monitor?:{progress:Progress;signal:AbortSignal})=>Promise<{sent:boolean;text:string;ok?:boolean}>;
  context?:ActionContext;
  openTool?:(request:import("./workspaceTools").ToolRequest)=>void;
  manage?:(request:Change,confirmation:Confirmation)=>Promise<Outcome>;
  exportFile?:(request:FileRequest,signal:AbortSignal)=>Promise<Outcome>;
  allowed:boolean;
};
const pad=(n:number)=>String(n).padStart(2,"0");
function clock(text:string){
  const m=/^(午前|午後)?(\d{1,2})(?:時(?:(\d{1,2})分|半)?|:(\d{2}))$/.exec(text);
  if(!m||m[1]&&Number(m[2])>12)return "";
  const h=m[1]?Number(m[2])%12+(m[1]==="午後"?12:0):Number(m[2]);
  return pad(h)+":"+(text.endsWith("半")?"30":pad(Number(m[3]??m[4]??0)));
}
// Fast path for explicit local requests. Never feed generated prose into this parser.
export function requestFor(question:string,now:number,pick?:Pick):PlanRequest|undefined {
  const text=question.normalize("NFKC").trim().replace(/[。!]+$/,"").trim();
  const compact=text.replace(/\s/g,"");
  const pages:Record<string,Destination>={ホーム:"occupancy",設定:"settings",分析:"graph",グラフ:"graph",比較:"compare",記録:"records",通過記録:"records",受付端末:"stations",端末:"stations",入口:"in",出口:"out",イベント:"event",イベント管理:"event"};
  const visit=/^(.+?)(?:画面)?(?:を|に|へ)?(?:開いて|移動して|見せて|表示して)$/.exec(compact);
  if(visit&&Object.hasOwn(pages,visit[1]))return {kind:"visit",target:pages[visit[1]]};
  if(/^(?:今の?|現在の?|受付の?|端末の?|計測の?)?(?:異常|トラブル|問題|不具合|異常な端末|要確認の端末|端末の状態)(?:は|を|が)?(?:ある|ありますか|ない|ないか|教えて|見せて|確認して|チェックして|一覧)?\??$/.test(compact))return {kind:"health"};
  const m=/^(入口|入り口|出口|全て|すべて|全|両方|この端末|この受付|ここ)(?:の)?(?:受付)?(?:カメラ|端末)?(?:の)?(?:計測|カウント|測定)?(?:を)?(一時停止|再開|同期|再同期|診断)(?:を)?(?:して|する|してください|お願い|お願いします)?$/.exec(compact);
  if(m){
    const side=/^こ/.test(m[1])?pick?.item:m[1]==="出口"?"out":/^(入口|入り口)$/.test(m[1])?"in":"all";
    if(side!=="in"&&side!=="out"&&side!=="all")return {kind:"help",message:"入口か出口を指定してください。例「入口の計測を一時停止して」"};
    return {kind:"remote",side,action:m[2]==="一時停止"?"pause":m[2]==="再開"?"resume":m[2]==="診断"?"diagnose":"sync"};
  }
  if(!/(イベント|文化祭|学園祭|体育祭)/.test(compact)||!/(?:作成|登録|追加|作って|つくって|作る)(?:して|する|してください|ください|お願い|お願いします)?$/.test(compact))return;
  const jst=new Date(now+9*3600000);
  const dateToken=text.replace(/「[^」]*」/g,"").match(/今日|明日|明後日|(?:(\d{4})[年\/-])?(\d{1,2})[月\/-](\d{1,2})日?/);
  let date="";
  if(dateToken){
    if(dateToken[2])date=(dateToken[1]??jst.getUTCFullYear())+"-"+pad(+dateToken[2])+"-"+pad(+dateToken[3]);
    else date=new Date(jst.getTime()+["今日","明日","明後日"].indexOf(dateToken[0])*86400000).toISOString().slice(0,10);
  }
  const times=text.replace(/「[^」]*」/g,"").match(/(?:午前|午後)?\d{1,2}(?:時(?:\d{1,2}分|半)?|:\d{2})/g)??[];
  const venue=text.match(/(?:会場(?:は|[:=])?|場所(?:は|[:=])?)\s*「([^」]+)」/)?.[1]??text.match(/(?:^|まで|[、,\s])([^、,\s「」0-9]{0,30}(?:館|教室|ホール|体育場|グラウンド))で/)?.[1]??"";
  const name=text.replace(/(?:会場|場所)(?:は|[:=])?\s*「[^」]*」/g,"").match(/「([^」]+)」/)?.[1]??
    compact.match(/文化祭|学園祭|体育祭/)?.[0]??"";
  return {kind:"event",draft:{name,venue,days:[{date,start:clock(times[0]??""),end:clock(times[1]??"")}]}};
}
export function recipients(stations:CounterStation[],mode:Evidence["mode"],r:Remote){
  return stations.filter(s=>s.status==="approved"&&s.mode===mode&&(r.side==="all"||r.side===s.role));
}
export function assignmentKey(e:Evidence,r:Remote){
  return JSON.stringify([e.scope,e.mode,e.name,e.day?.id,e.day?.date,e.day?.version,e.day?.stage,...recipients(e.stations,e.mode,r)
    .map(s=>[s.uid,s.device,s.name,s.role,s.updatedAt,s.configVersion])]);
}

export type Finding={target:"in"|"out"|"records"|"stations";title:string;advice:string;uid?:string};
const warnings:Record<string,[string,string]>={
  storage:["保存エラー","受付端末で空き容量と未同期件数を確認してください。"],
  camera:["カメラ要確認","カメラの許可と映像を確認してください。"],
  network:["通信不安定","ネット接続と同期状況を確認してください。"],
  setup:["設置要確認","検出エリアと判定ラインを確認してください。"],
  recalibrate:["再調整が必要","受付端末で再調整を行ってください。"]
};
export function detect(e:Evidence,invalid=0):Finding[]{
  const findings:Finding[]=[];
  const active=e.config?.opened!=null&&e.config.closed==null&&!e.config.paused;
  const approved=e.stations.filter(s=>s.status==="approved");
  if(e.stationsFromServer){
    for(const side of ["in","out"] as const){
      if(active&&!approved.some(s=>s.role===side&&s.mode===e.mode))
        findings.push({target:side,title:"対応する端末なし",advice:"受付の承認と試験・本番の区分を確認してください。"});
    }
    for(const s of approved){
      const add=(title:string,advice:string)=>findings.push({uid:s.uid,target:s.role,title,advice});
      if(s.lastSeen==null||e.now-s.lastSeen>180000){
        add("通信未確認","最後の通信を確認できません。端末の電源とネット接続を確認してください。");continue;
      }
      if(s.alert&&Object.hasOwn(warnings,s.alert))add(...warnings[s.alert]);
      if((s.pending??0)>0)add("未同期 "+s.pending+"件","同期が完了するまで端末のデータを消さないでください。");
      if(!active||s.mode!==e.mode||s.alert==="paused")continue;
      if(s.alert!=="camera"&&(s.camera===false||s.ai===false))
        add(s.camera===false?"カメラ停止":"認識停止","意図した停止か確認し、必要なら受付で再開してください。");
      if(!e.ledgerFromServer||s.ai!==true||s.camera!==true)continue;
      const scores=(e.analysis?.effective??[]).flatMap(row=>{
        if(row.device!==s.device||row.source!=="auto"||row.invalid||row.direction!==s.role||
           row.at<Math.max(e.config!.opened!,e.now-15*60000)||row.at>e.now)return [];
        const score=Number(row.reason?.match(/^認識信頼度 (\d{1,3}(?:\.\d+)?)%$/)?.[1]);
        return score>=0&&score<=100?[{at:row.at,score}]:[];
      }).sort((a,b)=>b.at-a.at);
      if(scores.length>=10){
        const mean=(i:number)=>scores.slice(i,i+5).reduce((sum,r)=>sum+r.score,0)/5;
        const recent=mean(0),prior=mean(5);
        if(prior-recent>=15)add("認識信頼度が低下", "直近15分内の前の5件平均 "+prior.toFixed(1)+"% → 最新5件平均 "+recent.toFixed(1)+"%。照明と画角を確認してください。信頼度は計測の正答率ではありません。");
      }
    }
  }else if(active)findings.push({target:"stations",title:"端末情報が未確認",advice:"管理端末の通信状態を確認してください。"});
  if(invalid)findings.push({target:"records",title:"読取不可 "+invalid+"件",advice:"同期状態と元の記録を確認してください。"});
  if(e.ledgerFromServer&&e.analysis?.issues.length)findings.push({target:"records",title:"集計の要確認 "+e.analysis.issues.length+"件",advice:e.analysis.occupancy<0?"滞在人数が負です。入場記録の欠落や時刻のずれを確認してください。":"通過記録の欠損や重複、時刻ずれを確認してください。"});
  return findings;
}
export function findingText(f:Finding){
  return ({in:"入口",out:"出口",records:"記録",stations:"受付"})[f.target]+"　"+f.title+"。"+f.advice;
}
