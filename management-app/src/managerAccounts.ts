import type {CounterManager} from "./counterAuth";

// Profile membership is provisioned in Firestore. It is never an authentication UID.
export function linkedAccountId(role:unknown,value:unknown){
  return role==="admin"&&typeof value==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(value)?value:undefined;
}

export function activeManagers(docs:readonly {id:string;get:(key:string)=>unknown}[]):CounterManager[]{
  const rows:CounterManager[]=[];
  for(const doc of docs){
    const role=doc.get("role");
    if(doc.get("enabled")!==true||(role!=="admin"&&role!=="subAdmin"&&role!=="member"))continue;
    const name=doc.get("name");
    rows.push({uid:doc.id,terminalId:doc.id,role,name:typeof name==="string"?name:"管理端末",
      accountId:linkedAccountId(role,doc.get("accountId"))});
  }
  return rows;
}

export function managerAccounts(rows:CounterManager[]){
  const groups=new Map<string,CounterManager[]>();
  for(const row of rows){
    const id=linkedAccountId(row.role,row.accountId);
    const key=id?"account:"+id:"device:"+row.uid;
    const group=groups.get(key);
    if(group)group.push(row);
    else groups.set(key,[row]);
  }
  return Array.from(groups,([key,devices])=>{
    // A handover can retire the original device. Keep the remaining members together.
    const accountId=linkedAccountId(devices[0].role,devices[0].accountId);
    const profile=devices.find(d=>d.uid===accountId) ??
      devices.find(d=>d.name!=="管理者"&&d.name!=="管理端末"&&d.name.trim()) ?? devices[0];
    return {key,accountId,name:profile.name,devices};
  });
}
