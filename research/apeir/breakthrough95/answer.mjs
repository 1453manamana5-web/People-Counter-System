import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { answer } from './assistant.mjs';
import { makeIndex, RETRIEVAL_FEATURES } from './knowledge.mjs';

const args = process.argv.slice(2);
const flags = new Set(args);
const modelAt = args.indexOf('--weights');
const index = makeIndex(JSON.parse(await readFile(new URL('./app_knowledge.json', import.meta.url), 'utf8')));
const options = { expand: !flags.has('--single-topic') };
if (modelAt !== -1) {
  const model = JSON.parse(await readFile(args[modelAt + 1], 'utf8'));
  if (JSON.stringify(model.features) !== JSON.stringify(RETRIEVAL_FEATURES)) throw new Error('Incompatible retrieval model');
  options.weights = model.weights;
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  const { id, turns, semantics } = JSON.parse(line);
  if (flags.has('--queries')) {
    const queries = new Set();
    answer(turns, index, { ...options, observeQuery: text => queries.add(text) });
    console.log(JSON.stringify({ id, queries: [...queries] }));
  } else {
    console.log(JSON.stringify({ id, ...answer(turns, index, { ...options,
      semantics: flags.has('--semantic-scores') ? semantics : undefined }) }));
  }
}
