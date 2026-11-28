import {useEffect,useRef,useState,type RefObject} from "react";

export type Quality="ultra"|"standard"|"lite"|"static";
export type QualitySetting=Quality|"auto";
export const qualitySettings:readonly QualitySetting[]=["auto","standard","ultra","lite","static"];

export type PerformanceWindow={frames:number;slow:number;meanMs:number;inputMs:number};
type AutoQuality={quality:Exclude<Quality,"static">;good:number;bad:number;changedAt:number};
export const initialQuality:AutoQuality={quality:"standard",good:0,bad:0,changedAt:-Infinity};

export function evaluateWindow(state:AutoQuality,window:PerformanceWindow,now:number):AutoQuality {
  const slow=window.slow/window.frames;
  const bad=slow>=.2||window.meanMs>23||window.inputMs>80;
  const good=slow<=.03&&window.meanMs<=18.5&&window.inputMs<=40;
  const next={...state,bad:bad?state.bad+1:0,good:good?state.good+1:0};
  if(now-state.changedAt<8000) return next;
  if(next.bad>=2&&state.quality!=="lite")
    return {quality:state.quality==="ultra"?"standard":"lite",good:0,bad:0,changedAt:now};
  if(next.good>=3&&state.quality!=="ultra")
    return {quality:state.quality==="lite"?"standard":"ultra",good:0,bad:0,changedAt:now};
  return next;
}

export function useRenderer(dock:RefObject<HTMLElement|null>,active:boolean,setting:QualitySetting,activityKey:string) {
  const policy=useRef(initialQuality);
  const inputDelay=useRef(0);
  const [automatic,setAutomatic]=useState<Quality>("standard");
  const [metrics,setMetrics]=useState<PerformanceWindow|null>(null);
  const [environment,setEnvironment]=useState({hidden:false,reduced:false,dark:false,glass:true});

  useEffect(()=>{
    const reduce=matchMedia("(prefers-reduced-motion: reduce)");
    const dark=matchMedia("(prefers-color-scheme: dark)");
    const glass=CSS.supports("backdrop-filter","blur(12px)")||CSS.supports("-webkit-backdrop-filter","blur(12px)");
    const update=()=>setEnvironment({hidden:document.hidden,reduced:reduce.matches,dark:dark.matches,glass});
    const viewport=window.visualViewport;
    function adjustViewport() {
      const bottom=viewport?Math.max(0,innerHeight-viewport.height-viewport.offsetTop):0;
      dock.current?.style.setProperty("--lux-keyboard",`${bottom}px`);
      dock.current?.style.setProperty("--lux-viewport",`${viewport?.height??innerHeight}px`);
    }
    const node=dock.current;
    function recordInput(event:Event) {
      const delay=performance.now()-event.timeStamp;
      if(delay>=0&&delay<10000) inputDelay.current=Math.max(inputDelay.current,delay);
    }
    update();
    adjustViewport();
    reduce.addEventListener("change",update);
    dark.addEventListener("change",update);
    document.addEventListener("visibilitychange",update);
    viewport?.addEventListener("resize",adjustViewport);
    viewport?.addEventListener("scroll",adjustViewport);
    window.addEventListener("resize",adjustViewport);
    node?.addEventListener("pointerdown",recordInput,true);
    node?.addEventListener("keydown",recordInput,true);
    return ()=>{
      reduce.removeEventListener("change",update);
      dark.removeEventListener("change",update);
      document.removeEventListener("visibilitychange",update);
      viewport?.removeEventListener("resize",adjustViewport);
      viewport?.removeEventListener("scroll",adjustViewport);
      window.removeEventListener("resize",adjustViewport);
      node?.removeEventListener("pointerdown",recordInput,true);
      node?.removeEventListener("keydown",recordInput,true);
    };
  },[dock]);

  useEffect(()=>{
    if(!active||document.hidden||environment.hidden||!environment.glass||setting!=="auto"){
      inputDelay.current=0;
      return;
    }
    let frame=0,previous:number|undefined,frames=0,slow=0,total=0,windows=0;
    function sample(now:number) {
      if(document.hidden) return;
      if(previous!==undefined) {
        const interval=now-previous;
        total+=interval;
        if(interval>25) slow++;
        if(++frames===36) {
          const result={frames,slow,meanMs:total/frames,inputMs:inputDelay.current};
          inputDelay.current=0;
          policy.current=evaluateWindow(policy.current,result,now);
          setAutomatic(policy.current.quality);
          setMetrics(result);
          frames=slow=total=0;
          if(++windows===3) return;
        }
      }
      previous=now;
      frame=requestAnimationFrame(sample);
    }
    frame=requestAnimationFrame(sample);
    return ()=>cancelAnimationFrame(frame);
  },[active,setting,activityKey,environment.hidden,environment.glass]);

  const quality=setting==="auto"?automatic:setting;
  return {...environment,quality:!environment.glass&&(quality==="standard"||quality==="ultra")?"lite":quality,metrics} as const;
}
