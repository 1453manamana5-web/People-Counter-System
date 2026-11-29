// Extend the existing synthetic ledger fixture with side-local app integrity warnings.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {analyze} from '../../../counter-app/public/people-counter/ledger.mjs';

const file=fileURLToPath(new URL('../breakthrough/ledger_world.mjs',import.meta.url));
const [first,count,availability]=process.argv.slice(2);
const result=spawnSync('node',[file,first,count],{encoding:'utf8',timeout:12000,maxBuffer:12*1024*1024});
if(result.status!==0) throw Error(result.stderr??String(result.error));
const tests=JSON.parse(result.stdout);
for(const fixture of tests) {
  for(const [index,item] of fixture.variants.entries()) {
    const summary=analyze(item.rows,item.options);
    const byId=new Map(summary.selected.map(row=>[row.id,row.direction]));
    const scopedIssues=Object.fromEntries(['in','out'].map(side=>[side,summary.issues
      .filter(issue=>(byId.get(issue.target)??issue.target)===side).length]));
    for(const key of ['primary','cached']) {
      if(item[key]) item[key].scopedIssues=scopedIssues;
    }
    if(availability==='available') {
      const pending=Object.fromEntries(['in','out'].map(side=>[side,summary.selected
        .filter(row=>row.direction===side&&!row.synced).length]));
      item.primary={eventId:item.options.eventId,mode:item.options.mode,period:['today','yesterday','previous'][index>>1],
        counts:{in:summary.entries,out:summary.exits},pending,occupancy:summary.occupancy,
        dwell:summary.sumAverage===null?null:summary.sumAverage/60000,issues:summary.issues.length,scopedIssues};
    }
  }
}
process.stdout.write(JSON.stringify(tests));
