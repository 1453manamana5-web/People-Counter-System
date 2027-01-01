import {useState, useSyncExternalStore} from "react";

const key="pcs-manager-layout";
function read(){
  try{return localStorage.getItem(key)==="modern";}catch{return false;}
}
function subscribe(update:()=>void){
  window.addEventListener("storage",update);
  window.addEventListener(key,update);
  return ()=>{
    window.removeEventListener("storage",update);
    window.removeEventListener(key,update);
  };
}
export function useModernLayout(){
  return useSyncExternalStore(subscribe,read,()=>false);
}

export function LayoutSetting(){
  const modern=useModernLayout();
  const [failed,setFailed]=useState(false);
  return <>
    <label className="device-option">管理画面のデザイン
      <select value={modern?"modern":"classic"} onChange={event=>{
        try{localStorage.setItem(key,event.target.value);}
        catch{setFailed(true);return;}
        setFailed(false);
        window.dispatchEvent(new Event(key));
      }}>
        <option value="classic">従来版</option>
        <option value="modern">改善版</option>
      </select>
    </label>
    {failed&&<small role="alert">ブラウザの保存設定を確認してください。</small>}
  </>;
}
