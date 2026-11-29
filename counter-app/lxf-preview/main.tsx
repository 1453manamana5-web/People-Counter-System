import {useState} from "react";
import {createRoot} from "react-dom/client";
import {LuxnoraPanel} from "../../management-app/src/luxnora/LuxnoraPanel";
import type {Evidence,Target} from "../../management-app/src/luxnora/assistant";
import type {PreviewState} from "../../management-app/src/luxnora/experience";
import {qualitySettings} from "../../management-app/src/luxnora/rendering";
import "../../management-app/src/counter-management.css";
import "../../management-app/src/counter-workspace.css";
import "../../management-app/src/luxnora/visual.css";

const now=Date.now();
const station={
  uid:"preview-in",name:"入口端末",device:"模擬端末",role:"in",status:"approved",requestedAt:now,
  lastSeen:now,mode:"test",camera:true,ai:true,alert:"none",pending:0,
} as const;

function Preview() {
  const [preview,setPreview]=useState<PreviewState>({requested:"luxnora",apeirReady:false,phase:"idle",quality:"auto"});
  const [fault,setFault]=useState("none");
  const [target,setTarget]=useState<Target>();
  const [focusMessage,setFocusMessage]=useState("");
  const evidence:Evidence={
    name:"プレビュー",mode:"test",now,current:fault==="none",
    config:{opened:now-60000,closed:null,paused:false,verified:false},analysis:{
      entries:2,exits:1,occupancy:1,issues:[],sumAverage:null,estimate:null,
      effective:[{at:now-48000,direction:"in",person:"visitor",invalid:false},
        {at:now-30000,direction:"in",person:"visitor",invalid:false},
        {at:now-15000,direction:"out",person:"visitor",invalid:false}],
      timeline:[{at:now-48000,occupancy:1},{at:now-30000,occupancy:2},{at:now-15000,occupancy:1}],
    } as Evidence["analysis"],prediction:[],
    stations:[
      {...station,alert:fault==="multiple"?"storage":fault==="recovery"?"camera":fault,
        lux:fault==="recovery"?{fps:null,inferenceMs:null,activity:{state:"recovering",reason:"camera",at:now}}:undefined},
      {...station,uid:"preview-out",role:"out",name:"出口端末",alert:fault==="multiple"?"camera":"none"},
    ],
  };

  return <div className="cm-shell"><main className="cm-main">
    <div id="cm-content">
      <div className="cm-workspace-heading"><span>人数カウント管理（模擬）</span><div className="cm-workspace-tools"><LuxnoraPanel evidence={evidence} preview={preview} target={target} focusMessage={focusMessage}
      focus={next=>{setTarget(next);document.getElementById("preview-stations")?.focus();setFocusMessage("模擬の端末一覧を表示しました。");}}
      cancel={()=>{setTarget(undefined);setFocusMessage("");}}/></div></div>
      <h1>Luxnora Experience Framework</h1>
      <p>検証用プレビュー。端末とAIの状態には模擬データを使用しています。</p>
      <section className="cm-section" aria-label="模擬状態">
        <div className="cm-record-tools">
          <label>モデル <select value={preview.requested} onChange={e=>setPreview({...preview,requested:e.target.value as PreviewState["requested"]})}>
            <option value="luxnora">Luxnora</option><option value="apeir">Apeir（模擬）</option>
          </select></label>
          <label><input type="checkbox" checked={preview.apeirReady} onChange={e=>setPreview({...preview,apeirReady:e.target.checked})}/> Apeir 準備完了（模擬）</label>
          <label>処理 <select value={preview.phase} onChange={e=>setPreview({...preview,phase:e.target.value as PreviewState["phase"]})}>
            <option value="idle">待機</option><option value="analysis">分析中</option><option value="complete">完了</option><option value="failed">失敗</option>
          </select></label>
          <label>端末報告 <select value={fault} onChange={e=>setFault(e.target.value)}>
            <option value="none">異常なし</option><option value="network">通信異常</option><option value="camera">カメラ異常</option>
            <option value="storage">保存失敗</option><option value="multiple">複数の異常</option><option value="recovery">復旧中</option>
          </select></label>
          <label>品質 <select value={preview.quality} onChange={e=>setPreview({...preview,quality:e.target.value as PreviewState["quality"]})}>
            {qualitySettings.map(quality=><option key={quality}>{quality}</option>)}
          </select></label>
        </div>
        {preview.requested==="apeir"&&!preview.apeirReady&&<p role="status">模擬の準備確認に失敗したため、Luxnoraを表示しています。</p>}
      </section>
      <section className="cm-section" id="preview-stations" tabIndex={-1}><h2>登録端末（模擬）</h2><p>入口端末・出口端末</p></section>
    </div>
    </main>
  </div>;
}

createRoot(document.getElementById("lxf-preview")!).render(<Preview/>);
