type Sample={at:number;occupancy:number};
type Scale=(value:number)=>number;

// Draw only the visible samples. Never interpolate across the whole idle interval.
export function occupancyPath(rows:Sample[],x:Scale,y:Scale,radius:number){
  if(!rows.length)return "";
  const start=x(rows[0].at),end=x(rows[rows.length-1].at);
  const changes=[{at:start,value:rows[0].occupancy}];
  for(const row of rows){
    const last=changes[changes.length-1],at=x(row.at);
    if(last.value===row.occupancy)continue;
    const prev=changes[changes.length-2];
    // Coalesce a burst in one direction only. Never discard a peak or trough.
    if(prev&&at-last.at<=radius*.4&&(row.occupancy-last.value)*(last.value-prev.value)>0){
      last.value=row.occupancy;
    }else changes.push({at,value:row.occupancy});
  }
  let path="M"+start+" "+y(changes[0].value);
  for(let i=1;i<changes.length;i++){
    const prev=changes[i-1],p=changes[i],next=changes[i+1];
    const left=Math.max(p.at-radius,i===1?start:(prev.at+p.at)/2);
    const right=Math.min(p.at+radius,next?(p.at+next.at)/2:end);
    const a=y(prev.value),b=y(p.value),half=(right-left)/2;
    path+=" H"+left+" C"+(left+half)+" "+a+" "+(right-half)+" "+b+" "+right+" "+b;
  }
  return path+" H"+end;
}
