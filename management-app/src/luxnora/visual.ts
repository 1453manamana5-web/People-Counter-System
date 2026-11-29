import {diagnose,type Evidence} from "./assistant";

export const severityLabel={minor:"通信・同期の注意",warning:"注意",critical:"重大な異常"};

export function visualAlert(evidence:Evidence):{severity:keyof typeof severityLabel;messages:string[]}|null {
  if(evidence.config?.opened==null||evidence.config.closed!=null) return null;
  const reports=evidence.stations.filter(station=>station.status==="approved"&&station.mode===evidence.mode&&
    station.lastSeen!=null&&evidence.now-station.lastSeen<=180000);
  const stopped=(station:Evidence["stations"][number])=>!evidence.config?.paused&&
    station.alert==="camera"&&station.camera===false&&station.ai===false&&station.lux?.activity?.state==="failed";
  const ranked=reports.flatMap(station=>{
    const severity=station.alert==="storage"||stopped(station)?3:
      station.alert==="camera"||station.alert==="recalibrate"?2:1;
    if(station.alert&&["storage","camera","network","recalibrate"].includes(station.alert)) {
      const text=stopped(station)?"計測停止。停止中の通過を確認し、必要に応じて手動計測に切り替えてください。":diagnose(station,evidence.now);
      return [{severity,text:station.name+"："+text}];
    }
    return (station.pending??0)>0?[{severity,text:station.name+"：未同期 "+station.pending+"件。"}]:[];
  }).sort((a,b)=>b.severity-a.severity);
  const messages=ranked.map(report=>report.text);
  for(const [role,label] of [["in","入口"],["out","出口"]] as const) {
    if(!reports.some(station=>station.role===role)) messages.push(label+"の通信を現在確認できません。");
  }
  return messages.length?{severity:ranked[0]?.severity===3?"critical":ranked[0]?.severity===2?"warning":"minor",messages}:null;
}

export function recoveryReports(evidence:Evidence) {
  const labels:Record<string,string>={recovering:"自動復旧中",verified:"端末で復旧を確認",failed:"端末の確認が必要"};
  return evidence.stations.flatMap(station=>{
    const activity=station.lux?.activity;
    if(station.status!=="approved"||station.mode!==evidence.mode||!activity||
      evidence.now-activity.at>180000||station.lastSeen==null||evidence.now-station.lastSeen>180000) return [];
    if(activity.state==="verified"&&(station.camera!==true||station.ai!==true||station.alert!=="none")) return [];
    const phase=activity.state==="recovering"&&station.camera===true&&station.ai===true?"動作を検証中":labels[activity.state];
    return phase?[{id:station.uid,at:activity.at,text:station.name+"："+phase}]:[];
  });
}
