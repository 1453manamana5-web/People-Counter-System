import {linkedAccountId} from "./managerAccounts";
import {onAuthStateChanged} from "firebase/auth";
import {doc,getDocFromServer,onSnapshot} from "firebase/firestore";
import {ensureFirebaseAuth,getFirebaseDb,signOutTransferredManager} from "../../counter-app/src/managerFirebaseClient";
import {claimFirstManager} from "./counterManagerRequests";
export type CounterManager={accountId?:string;uid:string;terminalId:string;role:"admin"|"subAdmin"|"member";name:string};
export type CounterEvent={id:string;name:string;date:string;start:string};
const denied=(code="manager/login-required",message="管理端末を認証してください。")=>Object.assign(new Error(message),{code});
export const authCode=(error:unknown)=>String((error as {code?:string}|null)?.code??"");
export async function verifyManager(canClaim=false):Promise<CounterManager>{
 const auth=await ensureFirebaseAuth(),u=auth.currentUser;
 if(!u?.isAnonymous)throw denied();
 const token=await u.getIdTokenResult();
 if(token.signInProvider!=="anonymous")throw denied();
 const ref=doc(getFirebaseDb(),"counterManagers",u.uid);
 let grant;
 try {
   grant=(await getDocFromServer(ref)).data();
   if(canClaim && !grant && await claimFirstManager(u.uid)) grant=(await getDocFromServer(ref)).data();
 } catch(error) {
   if(authCode(error)==="permission-denied")throw denied("manager/rules-denied","管理者情報を読み取れません。Firebaseの専用ルールが公開済みか確認してください。");
   throw error;
 }
 if(auth.currentUser?.uid!==u.uid)throw denied();
 if(grant?.enabled===false && grant.role==="transferred"){
   await signOutTransferredManager(u.uid);
   throw denied();
 }
 if(!grant)throw denied("manager/grant-missing","この端末は未承認です。管理者の承認が必要です。");
 if(grant.enabled!==true||!["admin","subAdmin","member"].includes(grant.role))throw denied("manager/grant-disabled","管理者の権限が無効、または登録内容が正しくありません。");
 try{sessionStorage.removeItem("pcs-manager-transferred");}catch{/* optional confirmation */}
 return {accountId:linkedAccountId(grant.role,grant.accountId),uid:u.uid,terminalId:u.uid,role:grant.role,name:typeof grant.name==="string"?grant.name:"管理者"};
}
export async function watchCounterAuth(change:(uid:string|null)=>void){return onAuthStateChanged(await ensureFirebaseAuth(),u=>change(u?.uid??null));}
export async function counterEvents():Promise<CounterEvent[]>{return [];}
export function permissionDenied(error:unknown){return /permission-denied|unauthenticated|^manager\//.test(authCode(error));}
export async function bounded<T>(promise:Promise<T>,ms=12000):Promise<T>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("サーバーとの接続を確認してください。")),ms);})]);}finally{clearTimeout(timer);}}

// Refresh both sides of a handover from committed server data only.
export function watchManagerRole(uid:string,role:CounterManager["role"]|undefined,refresh:()=>void){
 return onSnapshot(doc(getFirebaseDb(),"counterManagers",uid),{includeMetadataChanges:true},snapshot=>{
   if(snapshot.metadata.fromCache||snapshot.metadata.hasPendingWrites)return;
   if(role ? snapshot.get("enabled")!==true||snapshot.get("role")!==role : snapshot.exists())refresh();
 },()=>{/* Focus, reconnect and periodic verification remain active. */});
}
