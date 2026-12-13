import {firebaseConnection} from './firebase-config.mjs';

// Default local mode uses only this Windows PC's loopback server.
export const mode=firebaseConnection?'firebase':'local';
export const queueScope=firebaseConnection
 ? 'firebase:'+String(firebaseConnection.config?.projectId??'unconfigured')+':'+String(firebaseConnection.eventId??'unconfigured')
 : 'desk';
const localUser=Object.freeze({uid:'local-workstation',role:'admin'});
let services;
function apiError(code,message){
 const err=new Error(message);err.code=code;return err;
}
const known=new Set(['state','record','history','control']);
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
 if(typeof projectId!=='string'||!/^[a-z][a-z0-9-]{4,62}$/.test(projectId)||!/^[A-Za-z0-9_-]{1,60}$/.test(x?.eventId??''))
  throw apiError('failed-precondition','Firebaseの接続設定が未完了です。');
 if(x.emulator===true){
  if(!projectId.startsWith('demo-'))throw apiError('failed-precondition','テスト接続には demo- で始まる専用IDを指定してください。');
 }else if(!projectId.startsWith('people-counter-rebuild-')||x.confirmNewProject!==projectId){
  throw apiError('failed-precondition','新しい人数カウント専用プロジェクトの確認が必要です。');
 }
 return projectId;
}
async function init(){
 const x=firebaseConnection;
 validateConnection(x);
 const base='https://www.gstatic.com/firebasejs/13.4.0/firebase-';
 const [apps,authmod,fnmod]=await Promise.all(['app','auth','functions'].map(n=>import(base+n+'.js')));
 const app=apps.initializeApp(x.config,'people-counter-rebuild');
 const auth=authmod.getAuth(app);
 const functions=fnmod.getFunctions(app,'asia-northeast1');
 if(x.emulator===true){
  authmod.connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});
  fnmod.connectFunctionsEmulator(functions,'127.0.0.1',5001);
 }
 const invoke=fnmod.httpsCallable(functions,'counterApi',{timeout:11000});
 await auth.authStateReady();
 return {auth,authmod,invoke};
}
async function firebaseApi(){
 if(!services)services=init().catch(e=>{services=undefined;throw e;});
 try{return await services;}catch(e){if(e.code)throw e;throw apiError('unavailable','Firebaseの接続に失敗しました。');}
}
export async function session(){
 if(mode==='local')return localUser;
 const {auth}=await firebaseApi();return auth.currentUser?{uid:auth.currentUser.uid,role:null}:null;
}
export async function signIn(email,password){
 if(mode==='local')return localUser;
 const {auth,authmod}=await firebaseApi();
 try{const result=await authmod.signInWithEmailAndPassword(auth,email,password);return {uid:result.user.uid,role:null};}
 catch{throw apiError('unauthenticated','ログインできません。メールアドレスとパスワードを確認してください。');}
}
export async function signOut(){
 if(mode==='local')return;
 const {auth,authmod}=await firebaseApi();await authmod.signOut(auth);
}
export async function call(action,input={}){
 if(!known.has(action))throw apiError('invalid-argument','対応していない操作です。');
 if(mode==='local')return localCall(action,input);
 const {auth,invoke}=await firebaseApi();
 if(!auth.currentUser)throw apiError('unauthenticated','ログインしてください。');
 try{
  const res=await invoke({action,input,eventId:firebaseConnection.eventId});
  return normalize(action,res.data,input);
 }catch(e){
  if(!String(e.code??'').startsWith('functions/'))throw e;
  const code=e.code.slice('functions/'.length);
  if(['unavailable','deadline-exceeded','internal','unknown'].includes(code))throw apiError('offline','通信結果を確認できません。同じ記録で確認し直してください。');
  throw apiError(code,e.message||'操作できませんでした。');
 }
}
