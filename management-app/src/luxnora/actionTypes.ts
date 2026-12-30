import type {EventDraft} from "../CounterEventPanels";
import type {CounterStation} from "../counterManagementData";
import type {Plan} from "./language";
import type {Remote} from "./operations";
import type {DayAction,ToolRequest} from "./workspaceTools";

type Side="in"|"out";
export type FileRequest={
  kind:"file";
  format:"csv"|"passages"|"png"|"json";
  period?:Plan["period"];asOf?:number;
  direction?:Side;
};
export type Change =
  | import("./passageAction").Revision
  | {kind:"day";operation:DayAction}
  | {kind:"schedule";fields:Partial<Record<"start"|"end"|"venue"|"name",string>>}
  | {kind:"enrollment"}
  | {kind:"request";decision:"approved"|"rejected";side?:Side;name?:string}
  | {kind:"rename";side:Side;name:string}
  | {kind:"passage";direction?:Side;at?:number;count:number;reason:string};
export type Proposal=Remote|Change|{kind:"event";draft:EventDraft}|FileRequest;
export type LocalAction=Proposal|{kind:"choose";action:Remote["action"]}|
  {kind:"tool";request:ToolRequest}|{kind:"help";message:string}|{kind:"cancel"};
export type ActionContext={
  ready:boolean;admin:boolean;synced:boolean;unreadable?:number;venue?:string;pending:CounterStation[];
};
export type Confirmation={
  key:string;empty?:boolean;requestUid?:string;assignedRole?:Side;assignedName?:string;recordId?:string;
};
export type Outcome={ok:boolean;text:string};
export type Progress=(message:string)=>void;
