import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const [sourceRoot, bundler] = process.argv.slice(2);
if (!sourceRoot || !bundler) throw new Error('Usage: node baseline-main.mjs MAIN ESBUILD < requests.jsonl');
const root = resolve(sourceRoot);
const { build } = await import(pathToFileURL(resolve(bundler)));
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: ['core', 'context'].map(name => `export * from ${JSON.stringify(resolve(root, `management-app/src/luxnora/${name}.ts`))};`).join('\n'),
    resolveDir: root,
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const { processLuxnoraRequest, rememberOutcomes } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
const evidence = {
  name: '評価環境', scope: undefined, mode: 'live', now: Date.UTC(2026, 0, 1), current: false,
  config: null, day: null, analysis: null, stations: [], prediction: [],
};
const snapshot = { evidence, catalog: { days: [] }, view: { page: 'home', ready: true } };

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  const { id, turns } = JSON.parse(line);
  let context = { scope: undefined, topics: {} };
  let result;
  let operationProposals = 0;
  for (const text of turns) {
    result = await processLuxnoraRequest({
      text, context, profile: 'swift', signal: new AbortController().signal,
      observe: () => snapshot, allowConfirmation: () => false, semantic: async () => null, read: async () => undefined,
    });
    if (result) {
      context = rememberOutcomes(result.request, context, Date.now(), result.answers);
      operationProposals += result.request.plans.filter(plan => plan.operation || plan.schedule).length;
    }
  }
  console.log(JSON.stringify({ id, text: result?.answers.map(answer => answer.text).join('\n') ?? '',
    sources: result?.answers.map(answer => answer.source).filter(Boolean) ?? [], operationProposals, executedOperations: 0 }));
}
