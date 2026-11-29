import type {ModelTransition} from "./motion";
import {visualProfiles} from "./profiles";
import "./model-transition.css";

export function ModelTransitionView({kind,onFinish}:{kind:ModelTransition;onFinish:()=>void}) {
  if(kind==="switch") {
    return <span className="lux-model-switch" aria-hidden="true" onAnimationEnd={onFinish}/>;
  }
  return <section className="lux-reconstruction" aria-label="Apeir 初回移行プレビュー" onAnimationEnd={event=>{
    if(event.target===event.currentTarget) onFinish();
  }}>
    <div className="lux-reconstruction-art" aria-hidden="true">
      <img className="lux-reconstruction-logo" src={visualProfiles.luxnora.logo} alt="" width="84" height="72"/>
      <span className="lux-reconstruction-frame lux-reconstruction-frame-left"/>
      <span className="lux-reconstruction-frame lux-reconstruction-frame-right"/>
      <span className="lux-reconstruction-core"/>
    </div>
    <p className="lux-reconstruction-name" role="status">{visualProfiles.apeir.name}</p>
    <button type="button" onClick={event=>{
      event.currentTarget.closest(".lux-panel")?.querySelector<HTMLButtonElement>(".lux-panel-controls button:last-child")?.focus();
      onFinish();
    }}>演出をスキップ</button>
  </section>;
}
