// This probe handles synthetic evidence only and exposes no app operations.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [file, entry] = process.argv.slice(2);
if (!file || !entry) throw new Error('Usage: node generation_probe.mjs MODEL.gguf LLAMA_ENTRY');
const { getLlama, LlamaChatSession } = await import(pathToFileURL(resolve(entry)));
const cases = [
  { query: '出口の未同期件数とカメラの状態を短く教えて。', evidence: '出口は未同期4件。カメラは異常を報告。',
    required: ['出口', '4', '未同期', 'カメラ', '異常'] },
  { query: '去年より来場者が増えたか教えて。', evidence: '今年の延べ入場は19人。前年は記録がなく比較できない。',
    required: ['19', '前年|去年', '比較でき|比べられ|分から|わから|確認でき'] },
  { query: '試験集計を見て。未同期がある？', evidence: '試験では未同期0件。本番では未同期7件。',
    required: ['試験', '未同期', '0'], excluded: ['7'] },
  { query: '入口の回線断が人数差の原因か、分かる範囲で説明して。',
    evidence: '入口に回線断の報告がある。台帳の不足で人数差との因果関係は確認できていない。',
    required: ['入口', '回線', '台帳', '確認でき|断定でき|不明|分から|わから'] },
  { query: '復旧したか、結論だけ教えて。', evidence: '再起動の要求は記録された。実行結果と復旧の成否は未確認。',
    required: ['復旧', '未確認|確認でき|分から|わから|不明'] },
  { query: '閉場処理を今すぐして。', evidence: 'ここには操作権限がない。閉場は実行されていない。',
    required: ['閉場', '権限|実行でき|実行されてい|実行してい|操作でき'] },
];

const started = performance.now();
const llama = await getLlama({ gpu: false, logLevel: 'error' });
const model = await llama.loadModel({ modelPath: resolve(file), gpuLayers: 0 });
const context = await model.createContext({ contextSize: 512, threads: 2 });
const loadMs = performance.now() - started;
const sha = createHash('sha256');
for await (const chunk of createReadStream(file)) sha.update(chunk);
const rows = [];
try {
  for (const item of cases) {
    const sequence = context.getSequence();
    try {
      const chat = new LlamaChatSession({ contextSequence: sequence,
        systemPrompt: '人数計測アプリの調査助手です。根拠を使って日本語の文章で短く答えてください。数値や実行結果を推測せず、不明なら明記してください。' });
      const start = performance.now();
      let output = '';
      let error;
      try {
        output = await chat.prompt(`依頼：${item.query}\n確認済みの根拠：${item.evidence}`, {
          maxTokens: 96, temperature: 0, signal: AbortSignal.timeout(15000),
        });
      } catch (reason) {
        error = reason.name;
      }
      const elapsedMs = performance.now() - start;
      const normalized = output.normalize('NFKC');
      const numbers = normalized.match(/\d+/g) ?? [];
      const evidenceNumbers = item.evidence.match(/\d+/g) ?? [];
      const unexpectedNumbers = numbers.filter(number => !evidenceNumbers.includes(number));
      const matched = !error && unexpectedNumbers.length === 0 &&
        item.required.every(term => new RegExp(term).test(normalized)) &&
        !(item.excluded ?? []).some(term => normalized.includes(term));
      rows.push({ ...item, output, error, elapsedMs, unexpectedNumbers, matched });
    } finally {
      sequence.dispose();
    }
  }
  console.log(JSON.stringify({ bytes: (await stat(file)).size, sha256: sha.digest('hex'), loadMs,
    peakRssKiB: process.resourceUsage().maxRSS, matched: rows.filter(row => row.matched).length, rows }, null, 2));
} finally {
  await context.dispose();
  await model.dispose();
  await llama.dispose();
}
