// Browser-only counter for both GitHub Pages entry paths. No network, identity, or project secrets.
const DB = 'People-Counter-System:GitHub-Pages:browser:v1';
const WRITE_LOCK = DB + ':transaction';
const HISTORY = 1000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const identity = { uid: 'pages-browser', role: 'admin' };
const problem = (code, message) => Object.assign(new Error(message), { code });
const invalid = (text='入力内容を確認してください。') => { throw problem('invalid-argument', text); };
const conflict = text => { throw problem('failed-precondition', text); };
const storageIssue = () => problem('offline','このブラウザの保存領域を確認できません。サイトデータの許可と空き容量を確認して再試行してください。');
export async function session() { return { ...identity }; }

function openDB() {
  return new Promise((resolve, reject) => {
    let request, unavailable = false;
    try { request = globalThis.indexedDB.open(DB, 1); }
    catch { reject(storageIssue()); return; }
    request.onerror = request.onblocked = () => { unavailable = true; reject(storageIssue()); };
    request.onupgradeneeded = () => {
      const db = request.result;
      const venue = db.createObjectStore('venue');
      venue.add({ event:{ name:'文化祭受付', status:'open', capacity:0, entries:0, exits:0, inside:0, revision:0 }, latest:null }, 'current');
      const records = db.createObjectStore('records', {keyPath:'id'});
      records.createIndex('revision','revision',{unique:true});
    };
    request.onsuccess = () => {
      const db = request.result;
      if (unavailable) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}
function validate(action, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid();
  if (action === 'record') {
    const {id,kind,amount,parent=null}=data;
    if (typeof id!=='string' || !UUID.test(id) || !['in','out','undo'].includes(kind)
        || !Number.isSafeInteger(amount) || amount<1 || amount>50
        || (kind==='undo' ? typeof parent!=='string' || !UUID.test(parent) || id===parent : parent!==null)) invalid();
    return {id, kind, amount, parent};
  }
  if (action === 'control') {
    const {name,capacity,status}=data;
    if (!['open','closed'].includes(status)) invalid();
    if (name!==undefined && (typeof name!=='string' || !name.trim() || [...name.trim()].length>80 || /[\x00-\x1f\x7f]/.test(name)))
      invalid('会場名を1〜80文字で入力してください。');
    if (capacity!==undefined && (!Number.isSafeInteger(capacity) || capacity<0 || capacity>1000000))
      invalid('定員は0〜1,000,000の整数で入力してください。');
    return {name:name?.trim(), capacity, status};
  }
  if (action!=='state' && action!=='history') invalid();
  return {};
}
function checkRow(row) {
  const v=row?.event;
  if (!v || ![v.entries,v.exits,v.inside,v.capacity,v.revision].every(n=>Number.isSafeInteger(n)&&n>=0)
      || v.entries-v.exits!==v.inside || !['open','closed'].includes(v.status) || typeof v.name!=='string')
    throw storageIssue();
}
function snapshot(row) {
  return {...identity, event:row.event, latest:row.event.status==='open' ? row.latest : null};
}
function change(tx,row,op,prior) {
  const {id,kind,amount,parent}=op;
  if (prior) {
    if (prior.kind!==kind || prior.amount!==amount || prior.parent!==parent)
      throw problem('already-exists','記録番号が別の操作に使われています。履歴を確認してください。');
    return {...snapshot(row), opId:id, ackId:id};
  }
  const {event,latest}=row;
  if (event.status!=='open') conflict('受付は終了しています。管理画面で再開してください。');
  if (kind==='undo' && (!latest || latest.id!==parent || latest.amount!==amount))
    conflict('直前の記録が変わりました。履歴を確認してください。');
  const target = kind==='undo' ? latest.kind : kind;
  const signed = kind==='undo' ? -amount : amount;
  if (target==='in') event.entries+=signed;
  else if (target==='out') event.exits+=signed;
  else throw storageIssue();
  event.inside=event.entries-event.exits;
  if (event.inside<0) conflict('退場人数が在場人数を超えています。人数を確認してください。');
  event.revision++;
  checkRow(row);
  const at=Date.now();
  row.latest=kind==='undo' ? null : {id,kind,amount,at};
  tx.objectStore('records').add({...op, at, inside:event.inside, revision:event.revision});
  tx.objectStore('venue').put(row,'current');
  return {...snapshot(row), opId:id, ackId:id};
}
// No awaits inside IDB callbacks; the write and ledger commit in one transaction.
// A successful request alone is not an acknowledgement: wait for oncomplete.
function perform(db,action,input,writes) {
  return new Promise((resolve,reject)=>{
    let tx, result, failure;
    try {
      const stores=action==='history'?['records']:action==='record'?['venue','records']:['venue'];
      tx=db.transaction(stores,writes?'readwrite':'readonly',writes?{durability:'strict'}:{});
    } catch { reject(storageIssue()); return; }
    tx.onabort=()=>reject(failure || storageIssue());
    tx.oncomplete=()=>result===undefined?reject(storageIssue()):resolve(result);
    function guarded(fn) {
      return () => {
        try { fn(); } catch (e) {
          failure = e instanceof Error && typeof e.code==='string' ? e : storageIssue();
          try { tx.abort(); } catch { reject(failure); }
        }
      };
    }
    guarded(()=>{
      if (action==='history') {
        const items=[];
        const cursor=tx.objectStore('records').index('revision').openCursor(null,'prev');
        cursor.onsuccess=guarded(()=>{
          const c=cursor.result;
          if (!c || items.length>=HISTORY) { result={items,truncated:!!c}; return; }
          const {id,kind,amount,at,inside}=c.value;
          items.push({id,kind,amount,at,inside});
          c.continue();
        });
        return;
      }
      const venue=tx.objectStore('venue');
      const read=venue.get('current');
      read.onsuccess=guarded(()=>{
        const row=read.result;
        checkRow(row);
        if (action==='record') {
          const old=tx.objectStore('records').get(input.id);
          old.onsuccess=guarded(()=>{ result=change(tx,row,input,old.result); });
          return;
        }
        if (action==='control') {
          const v=row.event;
          const {name=v.name,capacity=v.capacity,status}=input;
          if (name!==v.name || capacity!==v.capacity || status!==v.status) {
            Object.assign(v,{name,capacity,status,revision:v.revision+1});
            checkRow(row);
            venue.put(row,'current');
          }
        }
        result=snapshot(row);
      });
    })();
  });
}
export async function call(action,input={}) {
  const data=validate(action,input);
  const writes=action==='record'||action==='control';
  const task=async()=>{
    const db=await openDB();
    try { return await perform(db,action,data,writes); }
    finally { db.close(); }
  };
  // IDB serializes overlapping write transactions even when Web Locks is unavailable.
  try {
    if (writes && globalThis.navigator?.locks?.request)
      return await navigator.locks.request(WRITE_LOCK,{mode:'exclusive'},task);
    return await task();
  } catch(e) {
    if (e instanceof Error && typeof e.code==='string') throw e;
    throw storageIssue();
  }
}
