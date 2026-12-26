'use strict';
// Conservative ES5 local-name mangling: public properties and cross-file globals stay intact.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {minify}=require('./js-protection/node_modules/terser');
const acorn=require('./js-protection/node_modules/acorn');
const digest=text=>crypto.createHash('sha256').update(text).digest('hex');
const options={ecma:5,compress:{defaults:true,passes:2},mangle:{toplevel:false,eval:false},
 format:{ecma:5,ascii_only:false,comments:/@license|@preserve|^!/},sourceMap:false};
async function protect(text,file){
 const result=await minify({[file]:text},options);
 if(!result.code)throw Error('Empty protected JavaScript: '+file);
 acorn.parse(result.code,{ecmaVersion:5,allowReserved:true});
 return result.code+'\n';
}
(async()=>{
 const assets=path.resolve(process.argv[2]),report=path.resolve(process.argv[3]),entries={};
 for(const file of fs.readdirSync(assets).filter(file=>file.endsWith('.js')&&file!=='catalog.js').sort()){
  const target=path.join(assets,file),source=fs.readFileSync(target,'utf8'),output=await protect(source,file);
  fs.writeFileSync(target,output,'utf8');entries[file]={sourceSha256:digest(source),outputSha256:digest(output),sourceBytes:Buffer.byteLength(source),outputBytes:Buffer.byteLength(output)};
 }
 const htmlPath=path.join(assets,'index.html'),source=fs.readFileSync(htmlPath,'utf8');
 let output='',last=0;
 for(const match of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
  if(/\bsrc\s*=/i.test(match[1])||!match[2].trim())continue;
  output+=source.slice(last,match.index)+'<script'+match[1]+'>'+await protect(match[2],'inline-script')+'</script>';last=match.index+match[0].length;
 }
 output+=source.slice(last);fs.writeFileSync(htmlPath,output,'utf8');
 entries['index.html']={sourceSha256:digest(source),outputSha256:digest(output),sourceBytes:Buffer.byteLength(source),outputBytes:Buffer.byteLength(output)};
 fs.writeFileSync(report,JSON.stringify({tool:'terser',version:require('./js-protection/node_modules/terser/package.json').version,ecma:5,entries},null,2)+'\n','utf8');
 console.log('Protected '+Object.keys(entries).length+' application scripts/HTML assets; ES5 syntax verified.');
})().catch(error=>{console.error(error);process.exitCode=1;});
