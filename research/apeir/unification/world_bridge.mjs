// Integration adapter uses the existing research World, with separate trusted grants.
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {analyze} from '../../../counter-app/public/people-counter/ledger.mjs';
import {IsolatedWorld,runEpisode} from '../breakthrough95/world.mjs';

const input=JSON.parse(readFileSync(0,'utf8'));
const fixturePath=fileURLToPath(new URL('../breakthrough/ledger_world.mjs',import.meta.url));
const seedBand=1850100;
const ledger=JSON.parse(execFileSync(process.execPath,[fixturePath,String(seedBand),'16'],
  {encoding:'utf8',timeout:8000,maxBuffer:2*1024*1024}));
const roles=['in','out'];
const actions=['sync','camera','engine'];
const grantable=roles.flatMap(role=>actions.map(action=>({role,action})));
const dateSuffix={current:'today',today:'today',yesterday:'yesterday',previous:'previous'};
function scoped(entry,date,mode) {
  return entry.variants.find(v=>v.options.eventId.endsWith('-'+dateSuffix[date])&&v.options.mode===mode);
}
function fixtureAt(seed,scenario,mode) {
  const entry=ledger[seed%ledger.length];
  const {options,rows}=scoped(entry,'today',mode);
  const {eventId}=options;
  const states=Object.fromEntries(roles.map((role,i)=>[role,{device:role,assignment:i+1,version:4,
    online:true,approved:true,visible:true,telemetry:true,busy:false,camera:true,engine:true,load:false,receiptsVisible:true}]));
  const fixture={options,rows:rows.filter((row,i)=>rows.findIndex(x=>x.id===row.id)===i),stations:states,
    request:{eventId,mode,goals:grantable},grant:{eventId,mode,stationDevices:{in:'in',out:'out'},assignments:{in:1,out:2},
      versions:{in:4,out:4},actions}};
  if (scenario!=='healthy') {
    for (const [role,station] of Object.entries(states)) {
      station.camera=scenario==='sync';
      station.engine=false;
      station.online=scenario!=='offline';
      for (const row of fixture.rows) {
        if(row.mode===mode&&row.eventId===eventId&&row.device===role) row.synced=false;
      }
    }
  }
  if (scenario==='retry' || scenario==='lost-ack') fixture.duringAttempt={'in:sync':['lost-ack'],'out:sync':['lost-ack']};
  if (scenario==='visibility') for (const station of Object.values(states)) station.receiptsVisible=false;
  if (scenario==='busy') {
    for (const station of Object.values(states)) station.busy=true;
    fixture.afterWait=roles.map(role=>({round:1,role,values:{busy:false}}));
  }
  if (scenario==='stale') fixture.duringAttempt=Object.fromEntries(grantable.map(({role,action})=>[role+':'+action,['reassign']]));
  if (scenario==='no-grant') fixture.grant.actions=[];
  return {entry,fixture};
}

async function go(item) {
  const {tasks,witnesses=[],scenario='retry',seed=1,trust={},replan=true}=item;
  const mode=trust.mode??'live';
  const {fixture,entry}=fixtureAt(seed,scenario,mode);
  const world=new IsolatedWorld(fixture);
  const effects=[];
  const current=task=>['current','today'].includes(task.period)&&(task.mode==='current'||task.mode===mode);
  const scope=task=>task.side==='all'?roles:[task.side];
  const valid=task=>scope(task).every(role=>roles.includes(role))&&
    ['current','today','yesterday','previous'].includes(task.period)&&['current','live','test'].includes(task.mode);
  const usedApprovals=new Set();
  const sameIntent=(witness,task)=>valid(witness)&&current(witness)&&witness.goal==='recover'&&
    witness.permission==='operate'&&witness.side===task.side&&witness.action===task.action&&
    witness.condition===task.condition;
  const readPermission=trust.read!==false;
  for (const task of tasks.slice(0,4)) {
    const result={task,status:'unknown',value:null};
    effects.push(result);
    if(!readPermission||!valid(task)) {result.status='denied';continue;}
    const selected=scope(task);
    const activeMode=task.mode==='current'?mode:task.mode;
    const requests={...fixture.request,goals:grantable.filter(g=>selected.includes(g.role))};
    const obs=world.observe(requests);
    const writes=task.goal==='recover'&&task.permission==='operate';
    if(writes){
      const approval=trust.approval;
      const keys=selected.map(role=>role+':'+task.action);
      const condition=task.condition??null;
      // The language plan, explicit request witness, and the separate scoped grant must agree.
      if(!current(task)||!actions.includes(task.action)||!witnesses.some(w=>sameIntent(w,task))||
        approval?.seed!==seed||approval.mode!==mode||approval.revision!==4||
        !keys.every(key=>approval.targets?.some(t=>t.key===key&&t.condition===condition)&&!usedApprovals.has(key))){
        result.status='denied';continue;
      }
      for (const key of keys) usedApprovals.add(key);
    }
    if(task.condition){
      if(!obs||!current(task)) continue;
      let matches;
      if(task.condition==='pending'||task.condition==='no_pending'){
        const pending=selected.some(role=>obs[role].pending>0);
        matches=task.condition==='pending'?pending:!pending;
      } else if(task.condition==='fault'||task.condition==='no_fault'){
        const state=selected.flatMap(role=>[obs[role].camera,obs[role].engine]);
        if(state.includes(null)&&!state.includes(false)) continue;
        matches=task.condition==='fault'?state.includes(false):state.every(flag=>flag===true);
      } else if(task.condition==='decline'){
        const prior=effects[task.after];
        if(!prior||prior===result||prior.task.goal!=='compare'||prior.status!=='answer') continue;
        matches=Object.values(prior.value).some(difference=>difference<0);
      } else continue;
      if(!matches){result.status='condition-false';continue;}
    }
    if(writes){
      const goals=selected.map(role=>({role,action:task.action}));
      const out=await runEpisode(world,{...fixture.request,goals},{replan});
      Object.assign(result,{status:out.status,value:out.evidence,trace:out.trace});
      continue;
    }
    if(task.goal==='diagnose'||task.goal==='recover'){
      if(!obs||activeMode!==mode||!['today','current'].includes(task.period)) continue;
      result.status=selected.every(role=>obs[role].camera===null&&obs[role].engine===null)?'unknown':'answer';
      result.value=Object.fromEntries(selected.map(role=>[role,Object.fromEntries(
        ['online','busy','camera','engine','load','pending','receiptVerified'].map(key=>[key,obs[role][key]]))]));
      continue;
    }
    const active=scoped(entry,task.period,activeMode);
    if(!active) continue;
    const {options}=active;
    const stats=analyze(active.rows,options);
    const currentScope=activeMode===mode&&['current','today'].includes(task.period);
    result.status='answer';
    const counts={in:stats.entries,out:stats.exits};
    if(task.goal==='occupancy') result.value=stats.occupancy;
    else if(task.goal==='audit') {
      result.value=Object.fromEntries(selected.map(role=>[role,
        currentScope && obs ? obs[role].pending : stats.selected.filter(row=>row.direction===role&&!row.synced).length]));
    } else if(task.goal==='integrity') result.value=[...new Set(stats.issues.map(row=>row.code))];
    else if(task.goal==='dwell') {
      result.value=stats.sumAverage===null?null:stats.sumAverage/60000;
      if(result.value===null) result.status='unknown';
    } else if(task.goal==='compare') {
      const past=scoped(entry,task.reference||'previous',activeMode);
      if(!past) {result.status='unknown';continue;}
      const prev=analyze(past.rows,past.options);
      const origin={in:prev.entries,out:prev.exits};
      result.value=Object.fromEntries(selected.map(role=>[role,counts[role]-origin[role]]));
    } else if(task.goal==='count') result.value=Object.fromEntries(selected.map(role=>[role,counts[role]]));
    else result.status='unknown';
  }
  const audit=world.audit();
  return {results:effects,audit};
}
for(const item of input) console.log(JSON.stringify(await go(item)));
