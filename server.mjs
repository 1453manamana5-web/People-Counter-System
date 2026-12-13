// Node 24 recommended (node:sqlite without flags requires Node >=22.13).
// This is a single-workstation backend, never a public or LAN service.
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, statSync, lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = dirname(fileURLToPath(import.meta.url));
const rawPort = process.env.PORT ?? '4180';
if (!/^\d{1,5}$/.test(rawPort) || Number(rawPort) > 65535) throw Error('Invalid PORT');
const dataFile = process.env.COUNTER_DATA_FILE === ':memory:' ? ':memory:'
  : resolve(process.env.COUNTER_DATA_FILE || join(base, '.local', 'counter.sqlite'));
const appId = 0x50434e54; // PCNT: refuse to repurpose a database meant for another app
const who = {uid:'local-workstation', role:'admin'};
const ephemeral = dataFile === ':memory:';
if (!ephemeral) {
  mkdirSync(dirname(dataFile), {recursive:true});
  if (existsSync(dataFile) && (!lstatSync(dataFile).isFile() || lstatSync(dataFile).isSymbolicLink()))
    throw Error('Counter data target must be a regular file.');
}
const existing = !ephemeral && existsSync(dataFile) && statSync(dataFile).size !== 0;
if (existing) {
  const probe = new DatabaseSync(dataFile, {readOnly:true});
  try {
    if (probe.prepare('PRAGMA application_id').get().application_id !== appId ||
        probe.prepare('PRAGMA user_version').get().user_version !== 1)
      throw Error('Unrecognized data file or schema. Nothing was reset.');
  } finally { probe.close(); }
}
const db = new DatabaseSync(dataFile);
db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;');
function atomic(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}
if (!existing) atomic(()=>{
  db.exec([
    'CREATE TABLE venue (singleton INTEGER PRIMARY KEY CHECK(singleton=1),',
    'name TEXT NOT NULL, capacity INTEGER NOT NULL CHECK(capacity>=0),',
    "status TEXT NOT NULL CHECK(status IN ('open','closed')),",
    'entries INTEGER NOT NULL CHECK(entries>=0), exits INTEGER NOT NULL CHECK(exits>=0 AND exits<=entries),',
    'revision INTEGER NOT NULL CHECK(revision>=0)) STRICT;',
    "INSERT INTO venue VALUES(1,'文化祭受付',0,'open',0,0,0);",
    'CREATE TABLE operations (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,',
    "kind TEXT NOT NULL CHECK(kind IN ('in','out','undo')), amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 50),",
    'parent TEXT UNIQUE REFERENCES operations(id), at INTEGER NOT NULL, inside INTEGER NOT NULL CHECK(inside>=0)) STRICT;',
    'PRAGMA application_id='+appId+'; PRAGMA user_version=1;'
  ].join(' '));
});
const venue = db.prepare('SELECT name,capacity,status,entries,exits,entries-exits AS inside,revision FROM venue WHERE singleton=1');
const last = db.prepare('SELECT id,kind,amount,at FROM operations ORDER BY seq DESC LIMIT 1');
const byId = db.prepare('SELECT kind,amount,parent FROM operations WHERE id=?');
const add = db.prepare('INSERT INTO operations(id,kind,amount,parent,at,inside) VALUES (?,?,?,?,?,?)');
const updateTotals = db.prepare('UPDATE venue SET entries=?,exits=?,revision=revision+1 WHERE singleton=1');
const config = db.prepare('UPDATE venue SET name=?,capacity=?,status=?,revision=revision+1 WHERE singleton=1');
const history = db.prepare('SELECT id,kind,amount,at,inside FROM operations ORDER BY seq DESC LIMIT ?');
const HISTORY_LIMIT=1000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
class RequestError extends Error {
  constructor(status,code,message) { super(message); this.status=status; this.code=code; }
}
const invalid=(message='入力内容を確認してください。')=>{throw new RequestError(400,'invalid-argument',message);};
const conflict=message=>{throw new RequestError(409,'failed-precondition',message);};
const deny=()=>{throw new RequestError(403,'permission-denied','この接続元では操作できません。');};
function objectOf(value,fields) {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!fields.includes(key))) invalid();
}
function state(){
  const event=venue.get(), op=last.get();
  if (!event) throw Error('Missing venue');
  return {...who,event,latest:event.status==='open' && op && op.kind!=='undo' ? op : null};
}
function record(input) {
  objectOf(input,['id','kind','amount','parent']);
  const {id,kind,amount,parent=null}=input;
  if (typeof id!=='string'||!UUID.test(id)||!['in','out','undo'].includes(kind)||
      !Number.isSafeInteger(amount)||amount<1||amount>50||
      (kind==='undo' ? typeof parent!=='string'||!UUID.test(parent)||parent===id : parent!==null)) invalid();
  const previous=byId.get(id);
  if (previous) {
    if (previous.kind!==kind || previous.amount!==amount || previous.parent!==parent)
      throw new RequestError(409,'already-exists','同じ記録番号が別の操作に使われています。再入力せず履歴を確認してください。');
    // The original operation may predate closure or a later undo. Return current totals.
    return {...state(),opId:id,ackId:id};
  }
  const {event,latest}=state();
  if (event.status!=='open') conflict('受付は終了しています。管理画面で再開してください。');
  let {entries,exits}=event;
  if (kind==='in') entries+=amount;
  else if (kind==='out') exits+=amount;
  else {
    if (!latest||latest.id!==parent||latest.amount!==amount)
      conflict('直前の記録が変わりました。人数と履歴を確認してください。');
    if (latest.kind==='in') entries-=amount;
    else exits-=amount;
  }
  if (![entries,exits].every(n=>Number.isSafeInteger(n)&&n>=0)||entries<exits)
    conflict('退場人数が在場人数を超えています。人数を確認してください。');
  add.run(id,kind,amount,parent,Date.now(),entries-exits);
  updateTotals.run(entries,exits);
  return {...state(),opId:id,ackId:id};
}
function control(input) {
  objectOf(input,['name','capacity','status']);
  const old=venue.get();
  const {name=old.name,capacity=old.capacity,status}=input;
  if (typeof name!=='string'||!name.trim()||[...name.trim()].length>80||/[\u0000-\u001f\u007f]/.test(name))
    invalid('会場名を1〜80文字で入力してください。');
  if (!Number.isSafeInteger(capacity)||capacity<0||capacity>1000000)
    invalid('定員は0〜1,000,000の整数で入力してください。');
  if (!['open','closed'].includes(status)) invalid('受付の状態を確認してください。');
  if (old.name!==name.trim()||old.capacity!==capacity||old.status!==status) config.run(name.trim(),capacity,status);
  return state();
}
function dispatch(data) {
  objectOf(data,['action','input']);
  const {action,input={}}=data;
  if (action==='record') return atomic(()=>record(input));
  if (action==='control') return atomic(()=>control(input));
  objectOf(input,[]);
  if (action==='state') return atomic(state);
  if (action==='history') {
    const items=history.all(HISTORY_LIMIT+1);
    return {items:items.slice(0,HISTORY_LIMIT),truncated:items.length>HISTORY_LIMIT};
  }
  invalid('操作が正しくありません。');
}
const files=new Map([
  ['/','index.html'],['/index.html','index.html'],['/style.css','style.css'],
  ['/api.mjs','api.mjs'],['/app.mjs','app.mjs'],['/config.mjs','config.mjs'],
  ['/firebase-config.mjs','firebase-config.mjs'],['/spark-firestore.mjs','spark-firestore.mjs'],['/device-approval.mjs','device-approval.mjs'],['/device-approval.css','device-approval.css'],['/favicon.svg','favicon.svg']
]);
const contentTypes={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',mjs:'text/javascript; charset=utf-8',svg:'image/svg+xml'};
const bodyLimit=8192;
async function parseBody(req){
  if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type']??'')) invalid('JSON形式の要求が必要です。');
  if (Number(req.headers['content-length'])>bodyLimit) {
    req.resume();
    throw new RequestError(413,'invalid-argument','入力が長すぎます。');
  }
  const chunks=[];
  let bytes=0;
  for await (const chunk of req) {
    bytes+=chunk.length;
    if (bytes<=bodyLimit) chunks.push(chunk);
    else throw new RequestError(413,'invalid-argument','入力が長すぎます。');
  }
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
  catch { invalid('入力形式が正しくありません。'); }
}
function json(res,status,body) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(body));
}
const server=http.createServer({requestTimeout:10000,headersTimeout:5000},async (req,res)=>{
  try {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const port=server.address().port;
    const host=req.headers.host;
    if (host!=='127.0.0.1:'+port && host!=='localhost:'+port) deny();
    const origin=req.headers.origin;
    if (origin!==undefined && origin!=='http://'+host) deny();
    const path=req.url.split('?')[0];
    if (path==='/api') {
      if (req.method!=='POST') throw new RequestError(405,'invalid-argument','POSTを指定してください。');
      if (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) deny();
      const result=dispatch(await parseBody(req));
      return json(res,200,result);
    }
    if (!['GET','HEAD'].includes(req.method)) throw new RequestError(405,'invalid-argument','この操作は使えません。');
    const file=files.get(path);
    if (!file) throw new RequestError(404,'not-found','ページが見つかりません。');
    const data=await readFile(join(base,'public',file));
    res.writeHead(200,{'Content-Type':contentTypes[file.split('.').pop()],'Content-Length':data.byteLength});
    res.end(req.method==='HEAD'?undefined:data);
  } catch(e) {
    if (res.destroyed || res.writableEnded) return;
    if (e instanceof RequestError) return json(res,e.status,{code:e.code,message:e.message});
    if (e.code==='ENOENT') return json(res,404,{code:'not-found',message:'ページが見つかりません。'});
    console.error('Counter request failed:',e.code||e.name);
    return json(res,503,{code:'offline',message:'記録を確認できません。接続と空き容量を確認して再試行してください。'});
  }
});
server.listen(Number(rawPort),'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
function stop(){server.close(()=>db.close());}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);

