import mark from "./motion.svg?url";

export type Model="luxnora"|"apeir";
export const visualProfiles={
  luxnora:{name:"Luxnora",material:"solid-glass",logo:mark+"#idle",analysisLogo:mark+"#checking"},
  apeir:{name:"Luxnora Apeir",material:"fluid-glass",logo:mark+"#idle",analysisLogo:mark+"#checking"},
} as const;

// The preview fixture supplies its own readiness. Production has one connected model.
export const productionAvailability={luxnora:true,apeir:false} as const;
export function availableModel(requested:Model,available:Readonly<Record<Model,boolean>>):Model {
  return available[requested]?requested:"luxnora";
}
