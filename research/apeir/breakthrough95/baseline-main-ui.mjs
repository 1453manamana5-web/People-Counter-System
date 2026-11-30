// Replay the empty-answer fallback and cancellation used by LuxnoraPanel.
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const [sourceRoot, bundler] = process.argv.slice(2);
if (!sourceRoot || !bundler) throw new Error('Usage: node baseline-main-ui.mjs MAIN ESBUILD < requests.jsonl');
const root = resolve(sourceRoot);
const { build } = await import(pathToFileURL(resolve(bundler)));
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: ['core', 'understanding'].map(name => `export * from ${JSON.stringify(resolve(root, `management-app/src/luxnora/${name}.ts`))};`).join('\n'),
    resolveDir: root,
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const { processLuxnoraRequest, recognizeCancellation } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
const evidence = {
  name: '評価環境', scope: undefined, mode: 'live', now: Date.UTC(2026, 0, 1), current: false,
  config: null, day: null, analysis: null, stations: [], prediction: [],
};
const snapshot = { evidence, catalog: { days: [] }, view: { page: 'home', ready: true } };

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  const { id, turns } = JSON.parse(line);
  let answers = [];
  let operationProposals = 0;
  for (const text of turns) {
    const cancellation = recognizeCancellation(text);
    if (cancellation?.reset) {
      answers = [{ text: cancellation.message ?? '依頼を取り消しました。' }];
      continue;
    }
    const result = await processLuxnoraRequest({
      text, context: { scope: undefined, topics: {} }, profile: 'swift', signal: new AbortController().signal,
      observe: () => snapshot, allowConfirmation: () => false, semantic: async () => null, read: async () => undefined,
    });
    if (!result) { answers = []; continue; }
    operationProposals += result.request.plans.filter(plan => plan.operation || plan.schedule).length;
    answers = result.answers.length ? result.answers.map(row => row.plan?.operation || row.plan?.schedule
      ? { text: '新しい依頼を受け付けたため、操作候補を取り下げました。' } : row)
      : [{ text: result.request.message ?? '対象を指定してください。' }];
  }
  console.log(JSON.stringify({ id, text: answers.map(answer => answer.text).join('\n'),
    sources: answers.map(answer => answer.source).filter(Boolean), operationProposals, executedOperations: 0 }));
}
