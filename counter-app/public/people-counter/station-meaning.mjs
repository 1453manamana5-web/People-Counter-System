// Same local Ruri encoder as the manager. The worker never receives a frame,
// identity or station snapshot. Only fixed action candidates can be returned.
const examples={
  start:["カメラで人を数え始めて","人数の計測を開始してください","受付のカウントを始めたい"],
  pause:["人を数えるのを少し休んで","一旦カウントを止めて","計測を一時中断して","人のカウントをいったん休んでほしい"],
  resume:["また人数を数えて","中断していた計測を続けて","カウントを元に戻して"],
  stop:["カメラを完全に切って","計測を終了してカメラを止めて"],
  sync:["残っている記録を同期して","まだ送れていない分をサーバーに送って"],
  diagnose:["カメラがちゃんと動いているか調べて","受付の調子をチェックして"],
  occupancy:["会場にはどれだけ人がいますか","中にいる人の数を知りたい"],
  network:["まだ送っていない件数は","同期はどこまで進んでる"],
  camera:["カメラの映像をつなぎ直して","カメラを再接続して"],
  engine:["認識エンジンを立ち上げ直して","検出AIを再起動して"],
  reverse:["人が進む向きを逆にして","通過方向を反転して"],
  tracking:["追跡している人のIDを見せて","人の軌跡を表示してください"],
  hideTracking:["追跡の線を非表示にして","追跡情報を隠して"],
  offline:["ネットが切れても使えるように準備して","オフラインでも計測できるようにして"],
  lines:["白い枠に合わせてラインを提案して","判定線の位置のおすすめを教えて"],
  pin:["今の設定を固定して","設定が勝手に変わらないよう固定して"],
  restore:["検証済みの設定に戻して","最後に検証した設定を復元して"],
  ignore:["操作をやめて","停止する方法を教えて","今はそのままにして","別の端末を操作して"],
};
let ready;
async function initialize(){
  const base=new URL("../luxnora-assets/",import.meta.url).href;
  const {env,pipeline}=await import(base+"transformers.min.js");
  env.allowRemoteModels=false;env.allowLocalModels=true;env.localModelPath=base;
  env.backends.onnx.wasm.numThreads=1;
  env.backends.onnx.wasm.wasmPaths=base+"wasm/";
  const extract=await pipeline("feature-extraction","ruri-v3-30m",{device:"wasm",dtype:"q8"});
  const embed=async rows=>(await extract(rows.map(t=>"トピック: "+t),{pooling:"mean",normalize:true})).tolist();
  const samples=Object.entries(examples).flatMap(([op,rows])=>rows.map(text=>({op,text})));
  const refs=[];
  for(let i=0;i<samples.length;i+=8)refs.push(...await embed(samples.slice(i,i+8).map(s=>s.text)));
  return async text=>{
    const [v]=await embed([text]);
    const scores=new Map();
    refs.forEach((ref,i)=>{
      const op=samples[i].op;
      scores.set(op,Math.max(scores.get(op)??-1,ref.reduce((sum,n,j)=>sum+n*v[j],0)));
    });
    const [a,b]=[...scores].sort((x,y)=>y[1]-x[1]);
    return a[1]>=.86&&a[1]-b[1]>=.04?a[0]:null;
  };
}
self.onmessage=async({data})=>{
  try{self.postMessage(await (await (ready??=initialize()))(data));}
  catch{self.postMessage(null);}
};
