import {findingText,type Finding} from "./operations";
import type {Evidence,Target} from "./assistant";
import type {ViewState} from "./capabilities";
import {stageLabels} from "../counterLifecycle";

export const destinations = {
  occupancy:"ホーム", graph:"滞在人数の推移", compare:"比較", records:"通過記録",
  event:"イベント管理", stations:"受付端末", in:"入口端末", out:"出口端末", settings:"設定",
} as const satisfies Partial<Record<Target,string>>;
export type Destination = keyof typeof destinations;
export const safeTarget = (key:unknown):Destination|undefined =>
  typeof key==="string" && Object.hasOwn(destinations,key) ? key as Destination : undefined;
export const items = {
  occupancy:"現在の滞在人数", entries:"累計入場", exits:"累計退場", peak:"最大滞在人数",
  mean:"平均滞在人数", in:"入口端末", out:"出口端末", graph:"滞在人数の推移",
  records:"通過記録", event:"開催状況", stations:"受付端末", settings:"設定", compare:"比較",
} as const;
export type Pick = {item:keyof typeof items; at?:number; hourly?:boolean};
export type ScreenView = {
  findings?:Finding[];
  page:ViewState["page"]; create:boolean; tab:number; selected?:Pick;
  direction?:"in"|"out"|"all"; requests:number; invalid:number; hasEvent:boolean;
};
const clock = new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const hour = 3600000;
// Trend.tsx draws the time axis between 4% and 96% of the plot width.
export function timeAt(start:number,end:number,fraction:number) {
  if(![start,end,fraction].every(Number.isFinite)||end<=start)return undefined;
  const relative=Math.max(0,Math.min(1,(fraction-.04)/.92));
  return Math.round(start+(end-start)*relative);
}
function valueAt(rows:{at:number;occupancy:number}[],at:number){
  let lo=0,hi=rows.length;
  while(lo<hi){
    const mid=Math.floor((lo+hi)/2);
    if(rows[mid].at<=at)lo=mid+1;else hi=mid;
  }
  return lo===0?0:rows[lo-1].occupancy;
}
const flags:Record<string,string> = {none:"なし",paused:"停止指示",network:"通信",camera:"カメラ",storage:"保存",setup:"設置",recalibrate:"再調整"};
const on = (v?:boolean) => v==null?"不明":v?"稼働":"停止";
const titles = {home:"ホーム",records:"通過記録",settings:"設定",event:"イベント管理",
  analysis:"分析",stations:"受付端末"};
export function screenTitle(v:ScreenView) {
  if(v.create) return "新規イベント作成";
  if(v.page==="stations") return ["受付端末","管理端末","承認待ち","端末履歴"][v.tab]??"端末";
  if(v.page==="analysis") return ["分析","比較","記録","レポート"][v.tab]??"分析";
  return titles[v.page];
}

// No DOM text, operator IDs, event names, camera frames, free-form logs or raw ledger rows.
export function describeScreen(e:Evidence,v:ScreenView) {
  const title=screenTitle(v), a=e.analysis, pick=v.selected;
  const selectedTime=pick?.at!=null && Number.isFinite(pick.at) ? pick.at : undefined;
  const selected=pick ? items[pick.item]+(selectedTime==null?"":"・"+(pick.hourly?clock.format(selectedTime).slice(0,2)+"時台":clock.format(selectedTime))) : "";
  const label=title+(selected?" › "+selected:"");
  const lines=["画面　"+label,"集計　"+(e.mode==="test"?"試験":"本番")+"　"+clock.format(e.now)+" JST"];
  if(v.create) lines.push("作成フォームを編集中。入力内容は共有されていません。");
  else if(v.page==="settings") lines.push("管理端末の設定。個別の設定値は共有されていません。");
  else if(!v.hasEvent) lines.push("開催日未選択");
  else {
    lines.push("開催　"+(e.day?stageLabels[e.day.stage]:e.config?.closed!=null?"終了":e.config?.opened!=null?"開始済み":"未確認")+
      (e.config?.paused?"・一時停止中":""));
    if(v.page==="stations"&&v.tab===2 || v.page==="home") lines.push("接続申請　"+v.requests+"件");
    if(v.page==="records") lines.push("表示方向　"+(v.direction==="in"?"入場":v.direction==="out"?"退場":"すべて")+"（以下は両方向の全体集計）");
    if(v.page==="analysis"&&v.tab===1) lines.push("比較先の数値は未共有。以下は現在の開催日だけ。");
    if(v.page!=="stations"||v.tab===0) {
      lines.push("集計状態　"+(e.sealed?"確定済み":e.current?"同期確認済み":"暫定・同期未確認")+
        (v.invalid?"　読取不可 "+v.invalid+"件":""));
      const findings=v.findings??[];
      if(findings.length)lines.push("検知した注意点（端末の名前は非共有）　"+findings.slice(0,5).map(findingText).join(" / "));
      if(a){
        lines.push("入場 "+a.entries+"回　退場 "+a.exits+"回　滞在 "+a.occupancy+"人　要確認 "+a.issues.length+"件");
        const peak=a.timeline.reduce((best,row)=>!best||row.occupancy>best.occupancy?row:best,undefined as (typeof a.timeline)[number]|undefined);
        if(peak) lines.push("最大 "+peak.occupancy+"人（"+clock.format(peak.at)+"）");
        const start=e.config?.opened,end=e.config?.closed??e.now;
        if(start!=null&&end>start&&a.area!=null) lines.push("平均滞在人数 "+Math.round(a.area/(end-start))+"人");
        if(v.page==="analysis"||v.page==="home") {
          if(selectedTime!=null&&!pick?.hourly&&start!=null) {
            if(selectedTime>end) lines.push("予測区間を選択。選択時刻の実測値はまだありません。");
            else if(selectedTime>=start) {
              const prior=Math.max(start,selectedTime-15*60000);
              const before=valueAt(a.timeline,prior),after=valueAt(a.timeline,selectedTime);
              lines.push("滞在人数　"+clock.format(prior)+"に"+before+"人 → "+clock.format(selectedTime)+"に"+after+"人（差 "+(after-before)+"人）");
            }
          }
          // Decompose the selected interval using the same visitor filter as the ledger.
          if(start!=null&&end>start&&selectedTime==null){
            // Find the steepest net rise, without treating predictions as measurements.
            let left=0,largest=0,until=0;
            for(const point of a.timeline){
              if(point.at>end)break;
              while(left<a.timeline.length&&a.timeline[left].at<=point.at-900000)left++;
              const change=point.occupancy-(left?a.timeline[left-1].occupancy:0);
              if(change>largest){largest=change;until=point.at;}
            }
            if(largest>0)lines.push("最大の純増（最長15分） "+clock.format(Math.max(start,until-900000))+"〜"+clock.format(until)+" に "+largest+"人増加。原因は記録だけでは特定不可。");
            const since=Math.max(start,end-15*60000);
            lines.push("直近の実測区間 "+clock.format(since)+"〜"+clock.format(end)+"　滞在人数の変化 "+(valueAt(a.timeline,end)-valueAt(a.timeline,since))+"人");
          }
          if(start!=null&&end>start&&selectedTime!=null&&!pick?.hourly&&selectedTime>=start&&selectedTime<=end){
            const since=Math.max(start,selectedTime-15*60000);
            let arrivals=0,departures=0;
            for(const row of a.effective){
              if(row.invalid||row.person!=="visitor"||row.at<=since||row.at>selectedTime)continue;
              if(row.direction==="in")arrivals++;
              if(row.direction==="out")departures++;
            }
            lines.push("上記の差の内訳　入場 "+arrivals+"人・退場 "+departures+"人。来場の動機は不明。");
          }
          const slot=selectedTime==null?null:Math.floor(selectedTime/hour)*hour;
          const rows=slot==null?a.hours.slice(-12):a.hours.filter(row=>Math.abs(row.at-slot)<=hour);
          if(rows.length) lines.push("時間帯別（入場 / 退場、各時台の記録分）　"+rows.map(r=>
            (r.at===slot?"★":"")+clock.format(r.at)+" "+r.entries+"/"+r.exits).join("　"));
          if(slot!=null&&pick?.hourly){
            const current=rows.find(r=>r.at===slot),previous=rows.find(r=>r.at===slot-hour);
            if(current&&previous)lines.push("前の時台との差　入場 "+(current.entries-previous.entries)+"回・退場 "+(current.exits-previous.exits)+"回。集計途中や開場前後の短い時間帯に注意。");
          }
          if(slot!=null&&!rows.some(r=>r.at===slot)) lines.push("選択時間帯の通過集計なし");
        }
      } else lines.push("集計値なし");
      for(const side of ["in","out"] as const) {
        const st=e.stations.find(s=>s.status==="approved"&&s.role===side);
        const prefix=side==="in"?"入口　":"出口　";
        if(!st){lines.push(prefix+"承認済み端末を確認できず");continue;}
        const age=st.lastSeen==null?null:Math.max(0,Math.floor((e.now-st.lastSeen)/1000));
        const fresh=!!e.stationsFromServer&&st.lastSeen!=null&&e.now-st.lastSeen<=180000;
        const warning=st.alert&&Object.hasOwn(flags,st.alert)?flags[st.alert]:"不明";
        lines.push(prefix+(fresh?"":"現在未確認・")+(age==null?"最終通信不明":age+"秒前")+
          "　"+(!st.mode?"運用不明":st.mode===e.mode?"運用一致":"運用不一致")+
          "　カメラ "+on(st.camera)+"　認識 "+on(st.ai)+"　未同期 "+(st.pending??"不明")+"　通知 "+warning+
          (st.lux?.fps!=null?"　"+st.lux.fps+" FPS":""));
      }
    } else lines.push("個別の管理端末・申請者・履歴の詳細は共有されていません。");
  }
  const suggestion=pick?.item==="in"||pick?.item==="out"?"この端末は大丈夫？":
    selectedTime!=null?"ここでの人数の変化を説明して":v.create?"開催前に何を確認すればいい？":
    v.page==="home"?"今、優先して確認することは？":"この画面で何を確認できる？";
  return {label,lines,suggestion};
}
