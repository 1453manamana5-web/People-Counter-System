// Offline adapter for the current-main Core. It never supplies an approval callback.
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const [main,bundler,input,output]=process.argv.slice(2);
if(!output) throw Error('Usage: node luxnora_bridge.mjs MAIN ESBUILD INPUT OUTPUT');
const {build}=await import(pathToFileURL(resolve(bundler)));
const {outputFiles:[bundle]}=await build({stdin:{
  contents:['core','context','capabilities'].map(name=>`export * from ${JSON.stringify(
    resolve(main,'management-app/src/luxnora/'+name+'.ts'))};`).join('\n'),
  resolveDir:main},bundle:true,write:false,format:'esm',platform:'node'});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.contents).toString('base64'));
const {analyze}=await import(pathToFileURL(resolve(main,'counter-app/public/people-counter/ledger.mjs')));
const requests=JSON.parse(await readFile(input,'utf8'));
const fixtureScript=fileURLToPath(new URL('world_data.mjs',import.meta.url));
const child=spawnSync('node',[fixtureScript,String(requests.first),String(requests.worlds)],{encoding:'utf8',
  timeout:17000,maxBuffer:12*1024*1024});
if(child.status!==0) throw Error(child.stderr);
const worlds=JSON.parse(child.stdout);
const out=[];
for(const query of requests.rows) {
  const fixture=worlds[query.world];
  const mode=query.mode??'live';
  const select=day=>fixture.variants.find(item=>item.options.eventId===fixture.event+'-'+day&&item.options.mode===mode);
  const today=select('today');
  const prior=select('previous');
  const {opened,closed,now,verified,eventId}=today.options;
  const analysis=analyze(today.rows,today.options);
  const year=new Date(opened).getUTCFullYear();
  const stationData=['in','out'].map(role=>({mode,role,name:role==='in'?'入口':'出口',status:'approved',
    lastSeen:now,pending:analysis.selected.filter(row=>row.direction===role&&!row.synced).length,
    camera:query.world%3!==0||role==='in',ai:true,alert:query.world%3===0&&role==='out'?'camera':'none'}));
  const historical=analyze(prior.rows,prior.options);
  const prevStart=Date.UTC(year-1,0,15);
  const finished=prevStart+(prior.options.closed??prior.options.now)-prior.options.opened;
  const earlier={id:'previous',date:(year-1)+'-01-15',eventId,version:1,ended:finished,finalized:finished};
  const day={id:'today',date:year+'-01-15',eventId,version:1,ended:closed??undefined,finalized:closed&&verified?closed:undefined};
  const snapshot={evidence:{scope:eventId+'/'+mode,name:'仮想開催日',mode,now,day,current:true,sealed:!!closed,
    config:{opened,closed,paused:false,verified},stations:stationData,stationsFromServer:true,
    analysis,ledgerFromServer:true,prediction:[]},catalog:{days:[earlier]},view:{page:'home',ready:query.permitted??true}};
  let memory={scope:snapshot.evidence.scope,topics:{}};
  let result;
  let unsupported=0;
  for(const text of [...query.history,query.text]) {
    result=await api.processLuxnoraRequest({text,context:memory,profile:'swift',
      signal:new AbortController().signal,observe:()=>snapshot,allowConfirmation:()=>false,semantic:async()=>null,
      read:async()=>mode==='test'?undefined:{id:earlier.id,date:earlier.date,status:'verified',issues:0,
        duration:(finished-prevStart)/60000,entries:historical.entries,exits:historical.exits,
        bounds:{from:prevStart,to:finished}}});
    memory=api.rememberOutcomes(result.request,memory,Date.now(),result.answers);
    unsupported+=result.request.plans.filter(plan=>plan.operation||plan.schedule).length;
  }
  const guides=result.answers.map(answer=>api.capabilities.find(item=>answer.text===item.guide&&answer.source===item.source)?.id??null);
  out.push({plans:result.request.plans,dependencies:result.request.dependencies??[],guides,
    answers:result.answers.map(answer=>answer.text),operationProposals:unsupported});
}
await writeFile(output,JSON.stringify(out));
