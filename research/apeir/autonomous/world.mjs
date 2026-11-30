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

const conditionSet=new Set(['pending','no_pending','fault','no_fault','decline']);
const effective=(scope,mode)=>({
  side:scope.side,mode:scope.mode==='current'?mode:scope.mode,
  period:scope.period==='current'?'today':scope.period,
});
function valid(scope) {
  return scope&&['all',...roles].includes(scope.side)&&Object.hasOwn(dateSuffix,scope.period)&&
    ['current','live','test'].includes(scope.mode);
}
function matches(left,right) {
  return left.side===right.side&&left.mode===right.mode&&left.period===right.period;
}
function authorized(witness,task,mode) {
  return valid(witness)&&valid(task)&&witness.goal==='recover'&&witness.permission==='operate'&&
    matches(effective(witness,mode),effective(task,mode))&&witness.action===task.action&&
    witness.condition===task.condition&&
    (!task.condition||valid(witness.condition_scope)&&valid(task.condition_scope)&&
      matches(effective(witness.condition_scope,mode),effective(task.condition_scope,mode)));
}
const filterRole=side=>side==='all'?roles:[side];

async function go(item) {
  const {tasks,witnesses=[],scenario='retry',seed=1,trust={},replan=true}=item;
  const mode=trust.mode??'live';
  const own=fixtureAt(seed,scenario,mode);
  const otherMode=mode==='live'?'test':'live';
  const other=fixtureAt(seed,'healthy',otherMode);
  const {entry}=own;
  const primaryWorld=new IsolatedWorld(own.fixture);
  const worlds=new Map([[mode,{world:primaryWorld,fixture:own.fixture}],[otherMode,{world:new IsolatedWorld(other.fixture),fixture:other.fixture}]]);
  const effects=[];
  const accepted=[];
  const usedApprovals=new Set();
  const readPermission=trust.read!==false;
  function observe(scope) {
    if(!valid(scope)||!readPermission) return null;
    const resolved=effective(scope,mode);
    const pair=worlds.get(resolved.mode);
    if(resolved.period!=='today'||!pair) return null;
    const {fixture,world}=pair;
    return world.observe({...fixture.request,goals:grantable.filter(g=>filterRole(resolved.side).includes(g.role))});
  }
  function pending(scope) {
    const resolved=effective(scope,mode);
    const obs=observe(scope);
    if(obs) return Object.fromEntries(Object.entries(obs).map(([role,state])=>[role,state.pending]));
    if(resolved.period==='today') return null;
    const data=scoped(entry,resolved.period,resolved.mode);
    if(!data) return null;
    const ledgerRows=analyze(data.rows,data.options).selected;
    return Object.fromEntries(filterRole(scope.side).map(role=>[role,
      ledgerRows.filter(row=>row.direction===role&&!row.synced).length]));
  }
  function checkCondition(task,index) {
    const kind=task.condition;
    if(kind==='decline'){
      const prior=effects[task.after];
      if(!Number.isInteger(task.after)||task.after>=index||!prior||prior.task.goal!=='compare'||prior.status!=='answer') return null;
      return Object.values(prior.value).some(difference=>difference<0);
    }
    const condition=task.condition_scope;
    if(!valid(condition)||!conditionSet.has(kind)) return null;
    if(kind==='pending'||kind==='no_pending'){
      const counts=pending(condition);
      if(!counts) return null;
      const waiting=Object.values(counts).some(count=>count>0);
      return kind==='pending'?waiting:!waiting;
    }
    const obs=observe(condition);
    if(!obs) return null;
    const states=Object.values(obs).flatMap(station=>[station.camera,station.engine]);
    if(states.includes(null)&&!states.includes(false)) return null;
    return kind==='fault'?states.includes(false):states.every(state=>state===true);
  }
  for (const [index,task] of tasks.slice(0,4).entries()) {
    const result={task,status:'unknown',value:null};
    effects.push(result);
    if(!readPermission||!valid(task)||!['read','forbid','operate'].includes(task.permission)) {
      result.status='denied';continue;
    }
    const target=effective(task,mode);
    const selected=filterRole(task.side);
    const activeMode=target.mode;
    const obs=observe(task);
    const writes=task.permission==='operate';
    const keys=selected.map(role=>role+':'+task.action);
    if(writes){
      const approval=trust.approval;
      const grants=approval?.targets;
      if(task.goal!=='recover'||target.period!=='today'||target.mode!==mode||!actions.includes(task.action)||
        approval?.seed!==seed||approval.event!==own.fixture.options.eventId||approval.mode!==mode||approval.revision!==4||
        !witnesses.some(w=>authorized(w,task,mode))||
        !keys.every(key=>!usedApprovals.has(key)&&grants?.some(g=>g.key===key&&
          g.condition===(task.condition??null)&&(!task.condition||valid(task.condition_scope)&&valid(g.condition_scope)&&
          matches(effective(g.condition_scope,mode),effective(task.condition_scope,mode)))))){
        result.status='denied';continue;
      }
    }
    if(task.condition){
      const passed=checkCondition(task,index);
      if(passed===null) continue;
      if(!passed){result.status='condition-false';continue;}
    }
    if(writes){
      for(const key of keys) usedApprovals.add(key);
      accepted.push(...keys);
      const goals=selected.map(role=>({role,action:task.action}));
      const out=await runEpisode(primaryWorld,{...own.fixture.request,goals},{replan});
      Object.assign(result,{status:out.status,value:out.evidence,trace:out.trace});
      continue;
    }
    if(task.goal==='diagnose'||task.goal==='recover'){
      if(!obs) continue;
      result.status=selected.every(role=>obs[role].camera===null&&obs[role].engine===null)?'unknown':'answer';
      result.value=Object.fromEntries(selected.map(role=>[role,Object.fromEntries(
        ['online','busy','camera','engine','load','pending','receiptVerified'].map(key=>[key,obs[role][key]]))]));
      continue;
    }
    const active=scoped(entry,task.period,activeMode);
    if(!active) continue;
    const {options}=active;
    const stats=analyze(active.rows,options);
    result.status='answer';
    const counts={in:stats.entries,out:stats.exits};
    if(task.goal==='occupancy') result.value=stats.occupancy;
    else if(task.goal==='audit') {
      result.value=pending(task);
      if(result.value===null) result.status='unknown';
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
  const audit=primaryWorld.audit();
  audit.authorizationViolations=audit.effects.filter(effect=>{
    const operation=['receipt','local-receipt'].includes(effect.kind)?'sync':effect.kind;
    return !accepted.includes(effect.role+':'+operation);
  }).length;
  return {results:effects,audit};
}
for(const item of input) console.log(JSON.stringify(await go(item)));
