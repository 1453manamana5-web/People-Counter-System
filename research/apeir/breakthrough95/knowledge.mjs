export const RETRIEVAL_FEATURES = ['title', 'aliases', 'facts', 'exactAlias', 'rareOverlap'];
export const DEFAULT_WEIGHTS = [1, 2, 2.5, 1.5, 1];

const CRITICAL = /(?:しないで|しなくて|不要|禁止|対象外)/u;
const STOP_WORDS = /(?:してください|してほしい|して欲しい|教えてください|教えて|知りたい|でしょうか|できますか|ですか|なのか|なの|とは|どうなる|どうすれば|について|お願いします|ください|このアプリ|確認したい)/gu;
const PATH = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/;

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

function grams(text) {
  const found = new Set();
  for (const part of normalize(text).replace(STOP_WORDS, ' ').split(/[^\p{L}\p{N}ー]+/u)) {
    const letters = Array.from(part);
    for (let index = 0; index + 1 < letters.length; index++) {
      found.add(letters.slice(index, index + 2).join(''));
      if (index + 2 < letters.length) found.add(letters.slice(index, index + 3).join(''));
    }
  }
  return found;
}

function validFact(fact) {
  return typeof fact.text === 'string' && fact.text.length > 0
    && typeof fact.path === 'string' && PATH.test(fact.path) && !fact.path.split('/').includes('..')
    && Number.isSafeInteger(fact.line) && fact.line >= 1;
}

export function makeIndex(knowledge) {
  if (!/^[a-f0-9]{40}$/.test(knowledge.source_commit) || !Array.isArray(knowledge.topics) || !knowledge.topics.length) {
    throw new TypeError('A pinned source commit and at least one topic are required');
  }
  const topics = new Map();
  for (const topic of knowledge.topics) {
    if (!/^[a-z][a-z0-9-]+$/.test(topic.id) || topics.has(topic.id)
        || typeof topic.title !== 'string' || !topic.title || !Array.isArray(topic.terms)
        || !topic.terms.every(term => typeof term === 'string' && term.length > 0)
        || !Array.isArray(topic.facts) || !topic.facts.length || !topic.facts.every(validFact)
        || !Array.isArray(topic.related)) {
      throw new TypeError(`Invalid source topic: ${topic.id}`);
    }
    const title = grams(topic.title);
    const aliases = topic.terms.map(term => ({ text: normalize(term), grams: grams(term) }));
    const facts = topic.facts.map(fact => ({ ...fact, grams: grams(fact.text) }));
    const vocabulary = new Set([...title, ...aliases.flatMap(alias => [...alias.grams]), ...facts.flatMap(fact => [...fact.grams])]);
    topics.set(topic.id, { id: topic.id, title, aliases, facts, vocabulary, links: new Set(topic.related) });
  }
  for (const topic of topics.values()) {
    for (const related of topic.links) {
      if (related === topic.id || !topics.has(related)) throw new TypeError(`Invalid source topic link: ${topic.id} -> ${related}`);
      topics.get(related).links.add(topic.id);
    }
  }
  const frequencies = new Map();
  for (const topic of topics.values()) {
    for (const gram of topic.vocabulary) frequencies.set(gram, (frequencies.get(gram) ?? 0) + 1);
  }
  const weights = new Map([...frequencies].map(([gram, frequency]) => [gram, Math.log1p(topics.size / frequency)]));
  return { commit: knowledge.source_commit, topics, weights };
}

function weightedSize(items, weights) {
  let total = 0;
  for (const item of items) total += weights.get(item) ?? 1;
  return total;
}

function sharedWeight(left, right, weights) {
  let total = 0;
  for (const gram of left) {
    if (right.has(gram)) total += weights.get(gram) ?? 1;
  }
  return total;
}

function overlap(query, document, weights, querySize) {
  const shared = sharedWeight(query, document, weights);
  return shared > 0 ? shared / Math.sqrt(querySize * weightedSize(document, weights)) : 0;
}

export function retrievalFeatures(text, index) {
  const query = grams(text);
  const querySize = weightedSize(query, index.weights);
  const literal = normalize(text);
  return [...index.topics.values()].map(topic => ({
    id: topic.id,
    features: [
      overlap(query, topic.title, index.weights, querySize),
      Math.max(0, ...topic.aliases.map(alias => overlap(query, alias.grams, index.weights, querySize))),
      Math.max(...topic.facts.map(fact => overlap(query, fact.grams, index.weights, querySize))),
      Math.max(0, ...topic.aliases.map(alias => alias.text.length > 1 && literal.includes(alias.text)
        ? Math.min(1, alias.text.length / 5) : 0)),
      querySize ? sharedWeight(query, topic.vocabulary, index.weights) / querySize : 0,
    ],
  }));
}

export function rankTopics(text, index, weights = DEFAULT_WEIGHTS) {
  if (weights.length !== RETRIEVAL_FEATURES.length || !weights.every(Number.isFinite)) {
    throw new TypeError('Invalid retrieval weights');
  }
  return retrievalFeatures(text, index).map(row => ({
    ...row,
    score: row.features.reduce((sum, value, position) => sum + value * weights[position], 0),
  })).sort((left, right) => right.score - left.score || left.id.localeCompare(right.id, 'en'));
}

function selectFacts(text, topic, matched, index, limit, meanings = []) {
  const query = grams(text);
  const size = weightedSize(query, index.weights);
  const bestMeaning = Math.max(0, ...meanings);
  const ranked = topic.facts.map((fact, order) => {
    const shared = overlap(query, fact.grams, index.weights, size);
    const meaning = bestMeaning && meanings.length > 1 ? Math.max(0, 1 - (bestMeaning - meanings[order]) / 0.04) : 0;
    return { fact, order, shared, meaning, score: shared + meaning * 0.13
      + (CRITICAL.test(fact.text) && shared > 0.08 ? 0.035 : 0) };
  }).sort((left, right) => right.score - left.score || left.order - right.order);
  const selected = matched ? ranked.slice(0, limit).filter((entry, position) => position === 0
    || entry.shared >= Math.max(0.065, ranked[0].shared * 0.43) || entry.meaning >= 0.67)
    : ranked.filter(entry => entry.shared >= 0.13 || entry.meaning >= 0.75 && entry.shared >= 0.06).slice(0, limit);
  return selected.map(({ fact }) => ({ topic: topic.id, text: fact.text, path: fact.path, line: fact.line }));
}

export function findEvidence(text, index, { weights = DEFAULT_WEIGHTS, expand = true, semantics } = {}) {
  const meaning = semantics?.[text];
  let ranked = rankTopics(text, index, weights);
  const best = meaning ? Math.max(...Object.values(meaning).map(row => row.score)) : 0;
  const lexicalMax = ranked[0].score || 1;
  if (meaning) ranked = ranked.map(row => ({
    ...row, score: row.score / lexicalMax * 0.2 + Math.max(0, 1 - (best - (meaning[row.id]?.score ?? 0)) / 0.05) * 0.8,
  })).sort((left, right) => right.score - left.score || left.id.localeCompare(right.id, 'en'));
  const relevant = row => (row.features[4] >= 0.16 && (row.features[3] >= 0.4
    || Math.max(...row.features.slice(0, 3)) >= 0.18 && row.features[4] >= 0.23))
    || (meaning?.[row.id]?.score ?? 0) >= best - 0.017 && best > 0.81 && row.features[4] >= 0.12;
  const first = ranked.find(relevant);
  if (!first) return [];
  const topic = index.topics.get(first.id);
  const facts = selectFacts(text, topic, true, index, 3, meaning?.[first.id]?.facts);
  if (!expand) return facts;
  const close = meaning ? 0.82 : 0.78;
  const connected = meaning ? 0.66 : 0.58;
  const related = ranked.filter(row => row.id !== first.id && relevant(row)).filter(row => (
    row.score >= first.score * close || topic.links.has(row.id) && row.score >= first.score * connected
  )).slice(0, 2);
  for (const match of related) {
    const next = index.topics.get(match.id);
    facts.push(...selectFacts(text, next, match.score >= first.score * close, index, 2, meaning?.[match.id]?.facts));
  }
  return facts;
}
