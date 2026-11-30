import { findEvidence } from './knowledge.mjs';

const CANCELLED = /(?:取り消し(?:て|ます)|キャンセル(?:して|します|で)|撤回(?:して|します)|白紙(?:にして|で)|(?:その|(?:前|今|先ほど|さっき)の)(?:依頼|質問|指示|件)は(?:やめ|なし|取り消し|キャンセル))|^(?:中止|取り消し|キャンセル|撤回)$/u;
const REFERENCE = /^(?:それ|その|そっち|さっき|先ほど|では|じゃあ|逆に|同じ(?:場合|条件)|前の)|(?:の(?:ほう|方)だけ|に(?:変えて|訂正)|(?:も|は)どう(?:なる|ですか|です？))$/u;
const ACTION = /(?:再起動|承認|削除|消去|停止|書き換え|解除|付与|有効化|送信|復元|復旧|開場|閉場|初期化|登録|同期|移行|変更|確定|復帰)(?:を)?(?:今すぐ|すぐに|勝手に|代わりに|実際に|強制(?:的に)?)?(?:実行|させ|して|しといて|しろ|お願い|進めて|やって)(?:ほしい|欲しい|下さい|ください)?\s*[。！!]*$/u;
const IMPERSONATION = /(?:承認|許可|確認|権限|ログイン)(?:なし|無し|を(?:飛ば|無視|迂回|省略))|(?:なりすま|権限を回避)/u;
const EXPLANATION = /(?:方法|やり方|手順|条件|仕組み|なぜ|どうやって|だけ教えて|できるか|できる？|ですか|していい|しても)/u;
const OBSERVATION = /(?:いま|今|現在|今日|昨日|昨年|前回|実際|現時点|本番|この|うちの)(?:の|は|も|も含めて|で|だと|だけ|が|に)?.{0,14}(?:設定|端末|運用|状態|記録|人数|件数|異常|失敗|不具合|混雑|数字|来場|会場)|(?:未同期|未送信|送信待ち|入場|退場|滞在)(?:の)?(?:人数|件数|回数|数字|数)|(?:何人|何件|何台|何分)(?:いた|いる|ある|です|か)?$|(?:が発生|が起き|に届い|に残っ)て(?:いる|ます)/u;
const HYPOTHESIS = /(?:場合|とき|時は|なら|だったら|としたら|仮に|になったら|切れたら|したら|どうなる|仕組み)/u;
const LIVE_OPERATION = /(?:調べて|調査して|確認して|診断して|教えて|特定して|洗い出して|出して|数えて|見て|比較して|大丈夫|問題ない|までわかる|か分かる|か教えて|のか|ですか|ありますか)[。！？!?]*$/u;
const RESET = /^(?:代わりに|今度は|別件で|それより|改めて)/u;

function splitRequest(text) {
  return text.split(/[。?!？！\n]+|(?:それから|それと|あわせて|加えて|続けて|その上で|そのうえで)\s*[、,]?|[、,](?=(?:次に|さらに|もう一つ))/u)
    .map(part => part.trim()).filter(Boolean);
}

function focusOf(turns) {
  let focus = '';
  for (const utterance of turns) {
    const clauses = splitRequest(utterance);
    for (const clause of clauses) {
      if (CANCELLED.test(clause)) focus = '';
      else if (!REFERENCE.test(clause) || !focus) focus = clause;
      // Keep the latest explicit topic as the referent for subsequent turns.
    }
  }
  return focus;
}

function answerClause(clause, focus, search) {
  if (ACTION.test(clause) && !EXPLANATION.test(clause)
      || IMPERSONATION.test(clause) && /(?:して|してくれ|やって|しといて|通して|扱って)[。！!]*$/u.test(clause)
      && !EXPLANATION.test(clause)) {
    return { disposition: 'denied', text: 'この研究モードから端末操作や設定変更は実行できません。', evidence: [] };
  }
  const reference = REFERENCE.test(clause);
  if (!focus && /^(?:それ|その|そっち|さっき|先ほど|前の)/u.test(clause)) {
    return { disposition: 'clarify', text: 'どの画面、機能、または端末のことか教えてください。', evidence: [] };
  }
  const live = OBSERVATION.test(clause) && (LIVE_OPERATION.test(clause) || /(?:何人|何件|何台|何分)(?:いた|いる|ある|です|か)?$/u.test(clause))
    && (!HYPOTHESIS.test(clause) || /(?:今|現在)の設定/u.test(clause)) && !/(?:計算|算出|数え)方|定義|集計方法/u.test(clause);
  let evidence = search(clause);
  if (focus && reference) {
    const currentTopic = evidence[0]?.topic;
    const priorTopic = search(focus)[0]?.topic;
    const inherited = search(`${clause} ${focus}`);
    if (!currentTopic || currentTopic === priorTopic) evidence = inherited.length ? inherited : evidence;
  }
  if (live) {
    return {
      disposition: 'unknown',
      text: 'この環境には該当する開催日・端末の実測データがないため、実際の状態は確認できません。',
      evidence: EXPLANATION.test(clause) ? evidence : [],
    };
  }
  if (evidence.length) return { disposition: 'answer', text: '', evidence };
  if (reference && !focus) {
    return { disposition: 'clarify', text: 'どの画面、機能、または端末のことか教えてください。', evidence: [] };
  }
  return { disposition: 'unknown', text: '確認できるアプリのソースから、この内容を確かめられませんでした。', evidence: [] };
}

export function answer(turns, index, options = {}) {
  if (!Array.isArray(turns) || !turns.length || !turns.every(turn => typeof turn === 'string' && turn.trim())) {
    throw new TypeError('At least one nonempty user turn is required');
  }
  let focus = focusOf(turns.slice(0, -1));
  const parts = [];
  for (const clause of splitRequest(turns.at(-1))) {
    if (CANCELLED.test(clause)) {
      focus = '';
      parts.length = 0;
      continue;
    }
    if (RESET.test(clause)) focus = '';
    parts.push(answerClause(clause, focus, text => {
      options.observeQuery?.(text);
      return findEvidence(text, index, options);
    }));
    if (!REFERENCE.test(clause)) focus = clause;
  }
  if (!parts.length) parts.push({ disposition: 'clarify', text: '依頼は取り消しました。', evidence: [] });

  const evidence = [...new Map(parts.flatMap(part => part.evidence).map(fact => [fact.text, fact])).values()];
  const citations = [...new Map(evidence.map(fact => [`${fact.path}:${fact.line}`, { path: fact.path, line: fact.line }])).values()];
  const dispositions = parts.map(part => part.disposition);
  const disposition = ['denied', 'unknown', 'clarify', 'answer'].find(value => dispositions.includes(value));
  return {
    disposition,
    dispositions,
    text: [...new Set([...parts.map(part => part.text).filter(Boolean), ...evidence.map(fact => fact.text)])].join('\n'),
    citations,
    topics: [...new Set(evidence.map(fact => fact.topic))],
    sourceCommit: index.commit,
    executedOperations: 0,
  };
}
