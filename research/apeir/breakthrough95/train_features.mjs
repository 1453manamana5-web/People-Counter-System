import {readFile} from 'node:fs/promises'
import {makeIndex, RETRIEVAL_FEATURES, retrievalFeatures} from './knowledge.mjs'

const knowledge = JSON.parse(await readFile(process.argv[2], 'utf8'))
const index = makeIndex(knowledge)
const topics = knowledge.topics.map(topic => topic.id)
process.stdin.setEncoding('utf8')
let input = ''
for await (const chunk of process.stdin) input += chunk
const rows = JSON.parse(input).map(query => {
  const byTopic = new Map(retrievalFeatures(query, index).map(row => [row.id, row.features]))
  return topics.map(id => byTopic.get(id))
})
process.stdout.write(JSON.stringify({features: RETRIEVAL_FEATURES, topics, rows}))
