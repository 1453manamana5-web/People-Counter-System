import {adminGroups,adminOps,type AdminOp} from "./adminCommands";

export function AdminMenu({disabled,choose}:{disabled:boolean;choose:(op:AdminOp)=>void}){
  return <select aria-label="管理者専用操作" value="" style={{maxWidth:"100%",marginBottom:4}}
    disabled={disabled} onChange={event=>choose(event.currentTarget.value as AdminOp)}>
    <option value="" disabled>管理者専用操作</option>
    {adminGroups.map(group=><optgroup key={group.title} label={group.title}>
      {group.ops.map(op=><option key={op} value={op}>{adminOps[op]}</option>)}
    </optgroup>)}
  </select>;
}

export function AdminActions({disabled,choose}:{disabled:boolean;choose:(op:AdminOp)=>void}){
  return <div className="lx-catalog" role="group" aria-label="管理者専用の実行操作">
    {adminGroups.map(group=><section key={group.title}>
      <h2>{group.title}</h2>
      {group.ops.map(op=><button type="button" className="plain" key={op} disabled={disabled}
        onClick={()=>choose(op)}>{adminOps[op]}</button>)}
    </section>)}
  </div>;
}
