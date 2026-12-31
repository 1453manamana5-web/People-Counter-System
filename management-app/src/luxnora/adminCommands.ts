import type {Managed,ManagementAction} from "./semanticAction";
import type {Proposal} from "./actionTypes";

// Local shortcuts use the same review and transaction paths as model proposals.
export const adminOps={
  approveManager:"管理端末を承認",rejectManager:"管理端末を却下",
  promoteMember:"管理者に昇格",demoteMember:"副管理者に変更",removeMember:"部員の登録を強制削除",transfer:"管理者権限を引き継ぐ",
  approve:"受付端末を承認",reject:"受付端末を却下",role:"入口・出口を変更",revoke:"受付端末の承認解除",
  reapprove:"受付端末を再承認",
  trash:"イベントをゴミ箱へ",restoreEvent:"イベントを復元",purge:"ゴミ箱から完全削除",forcePurge:"イベントを強制削除",
  unverify:"集計確定を取り消す",import:"バックアップから復元",
} as const;
export type AdminOp=keyof typeof adminOps;
export const adminGroups=[
  {title:"管理端末・部員",ops:["approveManager","rejectManager","promoteMember","demoteMember","removeMember","transfer"]},
  {title:"受付端末",ops:["approve","reject","reapprove","role","revoke"]},
  {title:"イベント・記録",ops:["trash","restoreEvent","purge","forcePurge","unverify","import"]},
] as const satisfies readonly {title:string;ops:readonly AdminOp[]}[];

// Exact labels work without cloud inference. Free-form requests still use the
// semantic planner, which cannot choose a Firestore ID or accept a confirmation.
export function adminLabelCommand(source:string){
  const text=source.normalize("NFKC").trim().replace(/[。!]+$/,"").replace(/(?:して|してください|をお願い(?:します)?)$/,"");
  return (Object.keys(adminOps) as AdminOp[]).find(op=>adminOps[op]===text);
}
export function requiresAdmin(op:ManagementAction["op"]){
  return Object.hasOwn(adminOps,op);
}
export function adminProposal(value:string,admin:boolean){
  if(!admin||!Object.hasOwn(adminOps,value))return;
  const op=value as keyof typeof adminOps;
  if(op==="approve"||op==="reject")
    return {kind:"request",decision:op==="approve"?"approved":"rejected"} satisfies Proposal;
  return {kind:"managed",action:{op}} satisfies Managed;
}

// Match locally. Quoted names are exact even when the directory has no match.
// Never pick one UID out of multiple devices with the same display name.
export function namedTargets<T extends {name:string}>(rows:T[],source=""){
  if(source.startsWith("管理者操作 · "))return rows;
  const quotes=Array.from(source.matchAll(/「([^」]+)」|『([^』]+)』/g),m=>m[1]??m[2]);
  if(quotes.length)return rows.filter(t=>quotes.includes(t.name));
  const matches=rows.filter(t=>t.name.trim().length>=2&&source.includes(t.name));
  return matches.length?matches:rows;
}
