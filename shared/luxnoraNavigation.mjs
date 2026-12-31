// Navigation requires its own request. A model hint, topic or target alone
// cannot open a management panel, even on cached clients using actions-v2.
export function requestsView(raw){
  const q=raw.normalize("NFKC").replace(/「[^」]*」|『[^』]*』|\s/g,"").replace(/[。!?]+$/,"");
  if(/ないで|しない|せず|やめて|禁止|手順|方法|どうや|[{}]/.test(q))return false;
  if(/^(?:何ができる|できること|全機能|機能一覧|すべての機能)$/.test(q))return true;
  const show=/(?:見せて|見たい|開いて|開きたい|表示(?:して|したい)?|移動して|一覧|検索して|絞り込んで)(?:ほしい|欲しい|ください|下さい|くれる|もらえる|お願い(?:します)?)?$/;
  if(!show.test(q))return false;
  if(/(?:画面|パネル|ページ|一覧)(?:を|へ|に)?$/.test(q.replace(show,"")))return true;
  return !/変更|削除|消し|作成|追加|修正|取り消|復元|開始|停止|再開|解除|送信|保存|書き出|適用|承認して|却下して|切り替/.test(q);
}

export function changesActualTime(raw){
  const q=raw.normalize("NFKC").replace(/「[^」]*」|『[^』]*』|\s/g,"");
  return /開場|閉場|開閉場/.test(q)&&/実績|実際|実時刻|実日時/.test(q)&&
    /変更|修正|訂正|書き換|変え|直し|ずら|にして|設定/.test(q);
}
