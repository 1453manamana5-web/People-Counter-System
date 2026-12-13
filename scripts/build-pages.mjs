import {mkdir,writeFile,readFile,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
const out='_site';
await mkdir(out);
const assets=['style.css','device-approval.css','app.mjs','pages-storage.mjs'];
for(const file of assets)await copyFile(join('public',file),join(out,file));
await writeFile(join(out,'api.mjs'),`// Static GitHub Pages adapter. Contains no network connector.
export const mode='local', pagesPreview=true, queueScope='people-counter-pages-v1';
export {session,call} from './pages-storage.mjs';
`);
const html=await readFile(join('public','index.html'),'utf8');
if(!html.includes('<html lang="ja">')||!html.includes('id="startup"'))throw Error('unexpected page structure');
const buildId=process.env.GITHUB_SHA||'local-preview';
if(!/^(?:[a-f0-9]{40}|local-preview)$/.test(buildId))throw Error('unexpected build revision');
for(const [dir,view,label] of [['','desk','受付'],['people-counter','desk','受付'],['counter-management','manage','管理']]){
 if(dir)await mkdir(join(out,dir));
 const prefix=dir?'../':'./';
 const page=html
  .replace('<html lang="ja">','<html lang="ja" data-view="'+view+'">')
  .replace(/<title>[^<]+<\/title>/,'<title>人数カウント｜'+label+'（公開確認版）</title>')
  .replace('</head>','<meta name="people-counter-build" content="'+buildId+'">\n</head>')
  .replace('<div id="startup"', '<div class="panel" role="note"><strong>公開確認版</strong><p>記録はこのブラウザーにだけ保存され、他の端末と共有されません。実際の受付には使わず、操作の確認に使ってください。</p><a href="'+prefix+'people-counter/">受付</a> ・ <a href="'+prefix+'counter-management/">管理</a></div>\n    <div id="startup"')
  .replace(/(href|src)="\.\/(style\.css|device-approval\.css|app\.mjs)"/g,(_,kind,file)=>kind+'="'+prefix+file+'"');
 await writeFile(join(out,dir,'index.html'),page);
}
await writeFile(join(out,'.nojekyll'),'');
console.log('Built public, browser-only Pages preview. No Firebase settings or database included.');
