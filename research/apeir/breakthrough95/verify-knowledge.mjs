import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { makeIndex } from './knowledge.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const data = JSON.parse(await readFile(new URL('./app_knowledge.json', import.meta.url), 'utf8'));
const index = makeIndex(data);
const tracked = new Map();
let citedFacts = 0;
for (const topic of index.topics.values()) {
  for (const fact of topic.facts) {
    if (!tracked.has(fact.path)) {
      const file = git('show', `${index.commit}:${fact.path}`);
      tracked.set(fact.path, file.replace(/\n$/, '').split('\n'));
    }
    if (!tracked.get(fact.path)[fact.line - 1]?.trim()) {
      throw new Error(`Missing source line ${fact.path}:${fact.line} at ${index.commit}`);
    }
    citedFacts++;
  }
}
const ref = process.argv[2];
if (ref) {
  const revision = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  const changed = git('diff', '--name-only', index.commit, revision, '--', 'management-app', 'counter-app', 'shared', 'firestore.rules').trim();
  if (changed) throw new Error(`Review catalog against ${revision}. Changed app sources:\n${changed}`);
}
console.log(`${index.commit}: ${index.topics.size} topics, ${citedFacts} cited facts, ${tracked.size} source files`);
