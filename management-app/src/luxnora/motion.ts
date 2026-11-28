import type {Quality} from "./rendering";

export type Processing="idle"|"analysis"|"complete"|"failed";
export type Severity="minor"|"warning"|"critical";

export function motionChannels(open:boolean,phase:Processing,severity:Severity|undefined,quality:Quality,reduced:boolean,hidden:boolean,transitioning:boolean) {
  const animated=!reduced&&!hidden&&quality!=="static";
  return {
    core:animated&&open&&phase==="analysis",
    interface:animated,
    ambient:animated&&open&&quality!=="lite"&&severity!=="critical"&&!transitioning,
    context:animated&&quality!=="lite"&&severity!=="critical",
    alert:severity,
    transition:animated&&open&&transitioning&&severity!=="critical",
  };
}
