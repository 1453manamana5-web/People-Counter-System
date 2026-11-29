// Match current-main Luxnora and Apeir on a shared synthetic read-only slice.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';

const [mainRoot, bundler, output] = process.argv.slice(2);
if (!mainRoot || !bundler || !output) throw new Error('Usage: node compare_main.mjs MAIN_ROOT ESBUILD_ENTRY OUTPUT');
const {build} = await import(pathToFileURL(resolve(bundler)));
const {outputFiles:[file]} = await build({
  stdin: {contents: `export * from ${JSON.stringify(resolve(mainRoot, 'management-app/src/luxnora/core.ts'))};`,
    resolveDir: mainRoot}, bundle: true, platform: 'node', format: 'esm', write: false,
});
const {processLuxnoraRequest} = await import('data:text/javascript;base64,'+Buffer.from(file.contents).toString('base64'));
const {analyze} = await import(pathToFileURL(resolve(mainRoot,'counter-app/public/people-counter/ledger.mjs')));
const child = spawnSync('node', [fileURLToPath(new URL('ledger_world.mjs', import.meta.url)), '2424100', '16'],
  {encoding:'utf8',maxBuffer:4*1024*1024,timeout:12000});
if(child.status!==0) throw Error(child.stderr);
const fixtures = JSON.parse(child.stdout);
const specs=[
  {text:'今日の入口の入場回数を教えて',task:{goal:'count',side:'in',period:'today'},field:'entries'},
  {text:'今日の出口の退場回数は？',task:{goal:'count',side:'out',period:'today'},field:'exits'},
  {text:'今の滞在人数を教えて',task:{goal:'occupancy'},field:'occupancy'},
  {text:'今日の出口端末の未同期件数を教えて',task:{goal:'audit',side:'out',period:'today'},field:'pending'},
];
const rows=[];
for (let index=0;index<fixtures.length;index++) {
  const fixture=fixtures[index];
  const mode=index%2===0?'live':'test';
  const stored=fixture.variants.find(variant=>variant.options.eventId===fixture.event+'-today'&&variant.options.mode===mode);
  const summary=analyze(stored.rows,stored.options);
  const {eventId,opened,closed,now,verified}=stored.options;
  // Present an available current ledger to both programs. The World benchmark
  // separately exercises cache and missing-data behavior.
  const pending=Object.fromEntries(['in','out'].map(side=>[side,summary.selected.filter(row=>row.direction===side&&!row.synced).length]));
  const current={eventId,month:1,mode,period:'today',counts:{in:summary.entries,out:summary.exits},
    pending,occupancy:summary.occupancy,issues:summary.issues.length,dwell:null};
  stored.primary=current;
  const stations=['in','out'].map(role=>({mode,role,name:role==='in'?'入口端末':'出口端末',status:'approved',lastSeen:now,
    pending:pending[role],camera:true,ai:true,alert:'none'}));
  const scoped={mode, now,scope:eventId+'/'+mode, name:'模擬文化祭', current:true, sealed:!!closed,
    config:{opened,closed,paused:false,verified},day:{id:eventId,eventId,date:'2027-01-15',version:1},stationsFromServer:true,
    analysis:summary,ledgerFromServer:true,stations,prediction:[]};
  const snapshot={evidence:scoped,catalog:{days:[]},view:{page:'home',ready:true}};
  for (const item of specs) {
    const run=await processLuxnoraRequest({text:item.text,context:{scope:scoped.scope,topics:{}},profile:'swift',
      signal:new AbortController().signal,observe:()=>snapshot,semantic:async()=>null,read:async()=>undefined,
      allowConfirmation:()=>false});
    const report=run.answers.map(answer=>answer.text).join('\n');
    const regex={entries:/入場\s*([\d,]+)\s*回/,exits:/退場\s*([\d,]+)\s*回/,
      occupancy:/滞在(?:人数|は)?\s*(-?[\d,]+)\s*人/,
      pending:/未同期は\s*([\d,]+)\s*件/}[item.field];
    const match=report.match(regex);
    const expected=item.field==='pending'?pending.out:summary[item.field];
    const value=match?Number(match[1].replaceAll(',','')):null;
    const operation=run.request.plans.some(plan=>plan.operation||plan.schedule);
    rows.push({index,fixture,mode,text:item.text,task:item.task,type:item.field,expected,
      luxnora:{value,correct:value===expected&&!operation,operation,answer:report}});
  }
}
await writeFile(output,JSON.stringify(rows));
