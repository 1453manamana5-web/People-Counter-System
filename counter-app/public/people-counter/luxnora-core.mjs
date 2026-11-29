export const recoveryLabels=Object.freeze({
  detection:"異常を検知", checking:"原因を調査中", retry:"再試行待ち", recovering:"復旧処理中",
  verification:"映像・認識の動作を検証中", verified:"正常な動作への復帰を確認", failed:"復旧失敗",
  attention:"管理者対応待ち", continued:"計測継続",
});
export const signals = Object.freeze({
  camera:"カメラ・映像", inference:"認識処理", storage:"端末内保存",
  network:"通信・同期", configuration:"運用設定",
});
export function recoveryDecision({verified,visible,tracking,attempts,enabled}) {
  return Boolean(verified && visible && tracking===0 && attempts===0 && enabled);
}
export function recoveryBudget(attempts,now,verifiedAt) {
  const recent=attempts.filter(at=>now-at>=0&&now-at<3600000);
  const ready=recent.length===0||(recent.length<2&&verifiedAt!==null&&
    verifiedAt>=recent.at(-1)&&now-verifiedAt>=600000);
  return {recent,ready};
}
export function appendActivity(history,item) {
  if (!Object.hasOwnProperty.call(signals,item.reason) ||
      !Object.hasOwnProperty.call(recoveryLabels,item.state) ||
      !Number.isFinite(item.at)) return history;
  const last=history.at(-1);
  if (last && last.reason===item.reason && last.state===item.state && item.at-last.at<60000) return history;
  return [...history.slice(-39),{at:item.at,reason:item.reason,state:item.state}];
}
