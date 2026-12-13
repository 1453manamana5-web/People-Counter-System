import {firebaseConnection} from './firebase-config.mjs';

// Default local mode uses only this Windows PC's loopback server.
export const mode=firebaseConnection?'firebase':'local';
export const authMethod=mode==='firebase'?'approved-device':'local';
export const queueScope=firebaseConnection
 ? 'firebase:'+'spark'+':'+String(firebaseConnection.config?.projectId??'unconfigured')+':'+String(firebaseConnection.eventId??'unconfigured')
 : 'desk';
const localUser=Object.freeze({uid:'local-workstation',role:'admin'});
let services;
function apiError(code,message){
 const err=new Error(message);err.code=code;return err;
}
const known=new Set(['state','record','history','control','deviceStatus','requestDevice','listDevices','decideDevice']);
const approvalActions=new Set(['deviceStatus','requestDevice','listDevices','decideDevice']);
function normalize(action,value,input){
 if(!value||typeof value!=='object')throw apiError('bad-response','応答を確認できませんでした。');
 if(action==='record'){
  const id=value.ackId??value.opId;
  if(typeof id!=='string'||id!==input.id)throw apiError('bad-response','どの記録への応答か確認できませんでした。');
  return {...value,ackId:id,opId:id};
 }
 return value;
}
async function localCall(action,input){
 let response;
 try{
  response=await fetch('/api',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,input}),cache:'no-store',signal:AbortSignal.timeout(10000)});
 }catch{throw apiError('offline','このPCの受付サーバーと通信できません。');}
 const value=await response.json().catch(()=>null);
 if(!response.ok)throw apiError(value?.code??'unavailable',value?.message??'受付サーバーからの応答を確認できません。');
 return normalize(action,value,input);
}
function validateConnection(x){
 const projectId=x?.config?.projectId;
 if(x?.engine!=='spark'||typeof projectId!=='string'||!/^[a-z][a-z0-9-]{4,62}$/.test(projectId)||!/^[A-Za-z0-9_-]{1,60}$/.test(x?.eventId??''))
  throw apiError('failed-precondition','Firebaseの接続設定が未完了です。');
 if(x.emulator===true){
  if(!projectId.startsWith('demo-'))throw apiError('failed-precondition','テスト接続には demo- で始まる専用IDを指定してください。');
 }else if(projectId!=='people-counter-system-aed75'||x.confirmExistingSparkProject!==projectId){
  throw apiError('failed-precondition','既存の無料Firebaseへの接続は確認後のみ有効にします。');
 }
 return projectId;
}
async function init(){
 const x=firebaseConnection;
 validateConnection(x);
 const base='https://www.gstatic.com/firebasejs/13.4.0/firebase-';
 const [apps,authmod]=await Promise.all(['app','auth'].map(n=>import(base+n+'.js')));
 const sdk=await import(base+'firestore.js');
 const {createSparkApi}=await import('./spark-firestore.mjs');
 const app=apps.initializeApp(x.config,'people-counter-spark-v1');
 const auth=authmod.getAuth(app),db=sdk.getFirestore(app);
 if(x.emulator===true){
  authmod.connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});
  sdk.connectFirestoreEmulator(db,'127.0.0.1',8080);
 }
 await auth.authStateReady();
 return {auth,authmod,spark:createSparkApi({sdk,db,auth,eventId:x.eventId})};
}
async function firebaseApi(){
 if(!services)services=init().catch(e=>{services=undefined;throw e;});
 try{return await services;}catch(e){if(e.code)throw e;throw apiError('unavailable','Firebaseの接続に失敗しました。');}
}
export async function session(){
 if(mode==='local')return localUser;
 const {auth}=await firebaseApi();return auth.currentUser?{uid:auth.currentUser.uid,role:null}:null;
}
export async function signIn(){
 if(mode==='local')return localUser;
 const {auth,authmod}=await firebaseApi();
 try{const result=await authmod.signInAnonymously(auth);return {uid:result.user.uid,role:null};}
 catch{throw apiError('unauthenticated','端末の認証に失敗しました。');}
}
export async function signOut(){
 if(mode==='local')return;
 throw apiError('failed-precondition','端末のIDを保持するため、ログアウトせずに画面を閉じてください。');
}
export async function call(action,input={}){
 if(!known.has(action))throw apiError('invalid-argument','対応していない操作です。');
 if(approvalActions.has(action)&&authMethod!=='approved-device')throw apiError('failed-precondition','端末承認は無料Firebaseモードでのみ使用できます。');
 if(mode==='local')return localCall(action,input);
 const {auth,spark}=await firebaseApi();
 const uid=auth.currentUser?.uid;
 if(!uid)throw apiError('unauthenticated','端末を認証してください。');
 const value=await spark.call(action,input);
 if(auth.currentUser?.uid!==uid)throw apiError('unauthenticated','端末の認証状態が変わりました。');
 return normalize(action,value,input);
}

