import {useEffect,useRef,useState} from "react";
import type {Evidence,Target} from "./assistant";
import {modelTransition,motionChannels,type Processing} from "./motion";
import {availableModel,productionAvailability,visualProfiles,type Model} from "./profiles";
import {qualitySettings,useRenderer,type QualitySetting} from "./rendering";
import {recoveryReports,visualAlert} from "./visual";

export type PreviewState={requested:Model;apeirReady:boolean;phase:Processing;quality:QualitySetting};

function preference<T extends string>(key:string,options:readonly T[],fallback:T):T {
  try {return options.find(option=>option===localStorage.getItem(key))??fallback;}
  catch {return fallback;}
}

export function useExperience(evidence:Evidence,processing:Processing,autoStage:number,target?:Target,preview?:PreviewState) {
  const dock=useRef<HTMLElement>(null);
  const [open,setOpen]=useState(false);
  const [size,setSize]=useState<number|null>(null);
  const [support,setSupport]=useState(()=>preference("pcs-counter-lux-support",["onRequest","smart","active"],"smart"));
  const [quality,setQuality]=useState(()=>preference("pcs-lxf-quality",qualitySettings,"auto"));
  const phase=preview?.phase??processing;
  const availability=preview?{luxnora:true,apeir:preview.apeirReady}:productionAvailability;
  const model=availableModel(preview?.requested??"luxnora",availability);
  const rawAlert=visualAlert(evidence);
  const alert=support==="onRequest"&&rawAlert?.severity!=="critical"?null:rawAlert;
  const recovery=support==="onRequest"?[]:recoveryReports(evidence);
  const lastAlert=useRef<typeof alert>(null);
  const alertIdentity=alert&&[alert.severity,...alert.messages].sort().join("\n");
  useEffect(()=>{
    const previous=lastAlert.current;
    lastAlert.current=alert;
    if(!alert||alert.severity==="minor") return;
    const newAlert=alert.severity!==previous?.severity||alert.messages.some(message=>!previous?.messages.includes(message));
    if(newAlert&&alert.severity==="critical"){setOpen(true);setSize(size=>Math.max(2,size??autoStage));}
  },[alertIdentity,autoStage]); // Report identity excludes repeated snapshots.

  const stage=size??autoStage;
  const rendering=useRenderer(dock,open,preview?.quality??quality,[model,phase,stage,alert?.severity,target].join(":"));
  const [settledModel,setSettledModel]=useState<Model>("luxnora");
  const [reconstructed,setReconstructed]=useState(()=>!!preview&&
    preference("pcs-lxf-preview-reconstruction",["seen","new"],"new")==="seen");
  const transition=modelTransition(settledModel,model,reconstructed);
  const channels=motionChannels(open,phase,alert?.severity,rendering.quality,rendering.reduced,rendering.hidden,!!transition);
  const activeTransition=channels.transition?transition:null;
  const profile=visualProfiles[activeTransition==="reconstruction"?"luxnora":model];

  function finishTransition() {
    setSettledModel(model);
    if(preview&&model==="apeir"&&!reconstructed) {
      setReconstructed(true);
      try {localStorage.setItem("pcs-lxf-preview-reconstruction","seen");}catch{}
    }
  }

  useEffect(()=>{
    if(!transition||activeTransition) return;
    if(!open&&transition==="reconstruction"&&!rendering.reduced&&!rendering.hidden&&
      rendering.quality!=="static"&&alert?.severity!=="critical") return;
    finishTransition();
  },[model,transition,activeTransition,open,rendering.reduced,rendering.hidden,rendering.quality,alert?.severity]);

  return {dock,open,setOpen,stage,setSize,support,quality,phase,model,profile,availability,alert,recovery,rendering,channels,
    transition:activeTransition,finishTransition,
    changeSupport(value:typeof support) {
      setSupport(value);
      if(!preview) try {localStorage.setItem("pcs-counter-lux-support",value);}catch{}
    },
    changeQuality(value:QualitySetting) {
      setQuality(value);
      if(!preview) try {localStorage.setItem("pcs-lxf-quality",value);}catch{}
    },
  };
}
