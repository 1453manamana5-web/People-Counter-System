import {pathToFileURL} from "node:url";
const [file,entry]=process.argv.slice(2);
const {getLlama,LlamaChatSession}=await import(pathToFileURL(entry));
const llama=await getLlama({gpu:false,logLevel:"error"});
const model=await llama.loadModel({modelPath:file});
const grammar=await llama.createGrammarForJsonSchema({type:"object",properties:{order:{type:"array",items:{enum:["count","warning","unavailable"]}}},required:["order"],additionalProperties:false});
const context=await model.createContext({contextSize:1024,threads:4});
const samples=[
 {query:"出口で送っていない件数と異常を教えて",facts:{count:"未同期は4件",warning:"カメラの異常報告"},required:["count","warning"]},
 {query:"去年の資料がないなら今年の入場回数だけを",facts:{count:"入場1回",unavailable:"前年資料なし"},required:["count","unavailable"]},
 {query:"出口の状態を簡潔に説明して",facts:{warning:"カメラの異常報告"},required:["warning"]},
];
const results=[];
try {
 for(const item of samples){
  const sequence=context.getSequence();
  try{
   const session=new LlamaChatSession({contextSequence:sequence,systemPrompt:"日本語の要求と確認済みの根拠を読み、回答に使う根拠IDを重要な順にJSONで返してください。入力にないIDは選ばないでください。"});
   const start=performance.now();
   let error;
   const raw=await session.prompt(JSON.stringify({query:item.query,facts:item.facts})+"\n/no_think",{grammar,temperature:0,maxTokens:32,signal:AbortSignal.timeout(15000)}).catch(reason=>{error=reason.name;return "";});
   let ordered;
   try {ordered=JSON.parse(raw).order;} catch {ordered=[];}
   const accepted=Array.isArray(ordered)&&ordered.length===item.required.length&&
    new Set(ordered).size===ordered.length&&item.required.every(id=>ordered.includes(id)&&Object.hasOwn(item.facts,id));
   results.push({query:item.query,raw,accepted,error,ms:performance.now()-start,
    rendered:(accepted?ordered:item.required).map(id=>item.facts[id]).join("。")});
  } finally {sequence.dispose();}
 }
} finally {await context.dispose();await model.dispose();await llama.dispose();}
console.log(JSON.stringify(results,null,2));
