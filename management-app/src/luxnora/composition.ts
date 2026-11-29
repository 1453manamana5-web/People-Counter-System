import {clauseModel} from "./clause-model";
import {interpret, type Interpretation, type Plan} from "./language";

export function classifyClause(text:string) {
  const chars=Array.from(text);
  const features=new Set<number>();
  for(let start=0;start<chars.length;start++){
    let hash=0;
    for(let i=start;i<Math.min(start+3,chars.length);i++){
      hash=(31*hash+chars[i].codePointAt(0)!)%384;
      features.add(hash);
    }
  }
  const ordered=clauseModel.weights.map((weights,i)=>({
    label:clauseModel.labels[i], score:[...features].reduce((sum,key)=>sum+weights[key],0)/Math.sqrt(features.size||1),
  })).sort((a,b)=>b.score-a.score);
  return ordered[0].score-ordered[1].score>=4?ordered[0].label:"other";
}

/** Compose read-only results. Every clause must resolve, including inherited scope. */
export function composeRead(raw:string):Interpretation|undefined {
  const text=raw.normalize("NFKC").trim();
  if(text.length>320 || /[0-9]|昨日|明日|前年|昨年|去年|以来|午前|午後|直近|分前|以前|以降|過去|期間|先週|先月|来年|比較|もし|なら|場合|たら|ければ|さっき|同じ|訂正|じゃなく|ではなく|やなく|やのう|または|もしくは|データを変更|取り消|キャンセル/.test(text)) return;
  const clauses=text.split(/[。！？!?；;、\n]|それから|そして|と(?=今|現在|未同期|未送信|入口|出口)/).map(x=>x.trim()).filter(Boolean);
  if(clauses.length>4) return;
  const plans:Plan[]=[];
  let inherited:Plan["role"];
  let restricted=false;
  for(const clause of clauses){
    const entry=clause.includes("入口"),exit=clause.includes("出口");
    const explicit=entry!==exit?(entry?"in":"out"):undefined;
    if(/(?:触ら|操作し|変更し|再起動し|閉場し|開場し)(?:ないで|なくて|んで|ないまま)|(?:閉め|開け)んといて/.test(clause)){
      if(/教え|調べ|見せ|確認/.test(clause)) return;
      inherited=explicit;
      restricted=true;
      continue;
    }
    if(/開場|閉場|再起動|設定|修正|承認|削除|操作|書き|保存|変更|案内|方法|やり方|グラフ|報告|予測|改善|表示|しない|しなく|触ら|せず|だけでなく|以外|最初|最後|除外|異常.*原因|理由/.test(clause)) return;
    const label=classifyClause(clause);
    const local=interpret(clause).plans;
    const safe=local.length===1&&!local[0].operation&&!local[0].schedule?local[0]:undefined;
    if(label==="pending"&&/記録|件数|件|同期|送信/.test(clause)){
      plans.push({intent:"stations",deliverable:"pending-records",role:explicit??(entry&&exit?undefined:inherited),focus:false,readOnly:true});
    }else if(safe&&["occupancy","entries","exits","stations"].includes(safe.intent)){
      plans.push({...safe,focus:false,readOnly:true});
    }else if(["occupancy","entries","exits"].includes(label)&&/人数|何人|何名|人|回数/.test(clause)){
      plans.push({intent:label as "occupancy"|"entries"|"exits",focus:false,readOnly:true});
    }else return;
  }
  if(!plans.length||!restricted&&plans.length<2&&!plans[0].deliverable) return;
  return {plans,constraints:{readOnly:true}};
}
