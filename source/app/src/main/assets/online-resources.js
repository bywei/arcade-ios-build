(function(){
 'use strict';
 function versionParts(value){var match=String(value||'').match(/\d+(?:\.\d+){0,3}/);return match?match[0].split('.').map(Number):[0];}
 function compareVersions(a,b){var av=versionParts(a),bv=versionParts(b);for(var i=0;i<4;i++){var x=av[i]||0,y=bv[i]||0;if(x!==y)return x>y?1:-1;}return 0;}
 function validHash(value){return /^[a-f0-9]{64}$/i.test(String(value||''));}
 function validResource(value){
  if(!value||typeof value!=='object')return false;
  if(!value.id||!value.version||!value.name||!value.description)return false;
  if(!(Number(value.bytes)>0)||!validHash(value.sha256)||!/^https:\/\/[^\s]+$/i.test(String(value.url||'')))return false;
  if(value.gameHashes!==undefined&&(!Array.isArray(value.gameHashes)||value.gameHashes.some(function(hash){return !validHash(hash);})))return false;
  if(value.coreRequirements!==undefined&&!Array.isArray(value.coreRequirements))return false;
  if(value.biosRequirements!==undefined&&(!Array.isArray(value.biosRequirements)||value.biosRequirements.some(function(b){return !b.name||!validHash(b.sha256);})))return false;
  if(value.provides!==undefined&&(!Array.isArray(value.provides)||value.provides.some(function(b){return !b.name||!validHash(b.sha256);})))return false;
  if(value.dependsOn!==undefined&&(!Array.isArray(value.dependsOn)||value.dependsOn.some(function(id){return typeof id!=='string'||!id;})))return false;
  if(value.type==='bios'&&(!value.provides||!value.provides.length))return false;
  return true;
 }
 function normalizeResource(value){
  if(!validResource(value))throw new Error('资源索引包含无效资源条目');
  return {id:String(value.id),version:String(value.version),name:String(value.name),description:String(value.description),bytes:Number(value.bytes),expandedBytes:Number(value.expandedBytes)||0,requiredBytes:Number(value.requiredBytes)||0,sha256:String(value.sha256).toLowerCase(),url:String(value.url),type:value.type==='bios'?'bios':'games',dependsOn:(value.dependsOn||[]).slice(),provides:(value.provides||[]).map(function(b){return {name:String(b.name),sha256:String(b.sha256).toLowerCase()};}),gameCount:Number(value.gameCount)||0,gameHashes:Array.isArray(value.gameHashes)?value.gameHashes.map(function(x){return String(x).toLowerCase();}):[],coreRequirements:Array.isArray(value.coreRequirements)?value.coreRequirements.map(function(core){return {id:String(core.id||''),version:String(core.version||''),profileSha256:String(core.profileSha256||''),abis:Array.isArray(core.abis)?core.abis.map(String):[],required:core.required!==false};}):[],biosRequirements:Array.isArray(value.biosRequirements)?value.biosRequirements.map(function(bios){return {name:String(bios.name||''),sha256:String(bios.sha256||'').toLowerCase(),required:bios.required!==false,bundled:bios.bundled!==false,packageId:String(bios.packageId||'')};}):[],biosStatus:value.biosStatus==='unverified'?'unverified':'',verificationStatus:value.verificationStatus==='unverified'?'unverified':'',minHallVersion:String(value.minHallVersion||''),publicSources:Array.isArray(value.publicSources)?value.publicSources.slice(0,10):[]};
 }
 function normalizeMetadata(value){
  if(!value||typeof value!=='object'||Number(value.schema)!==1||value.kind!=='game-resource-index'||!Array.isArray(value.resources))throw new Error('资源索引格式不受支持');
  if(!value.resources.length)throw new Error('资源索引没有可下载内容');
  var resources=value.resources.map(normalizeResource),ids={};resources.forEach(function(r){if(ids[r.id])throw new Error('资源索引包含重复 ID');ids[r.id]=true;});
  return {releaseTag:String(value.releaseTag||''),resources:resources};
 }
 function resolvePreview(payload){
  if(payload&&payload.kind==='preview-release-list'&&Array.isArray(payload.releases)){
   var releases=payload.releases.slice().sort(function(a,b){return compareVersions(b&&b.tag,a&&a.tag);});
   for(var i=0;i<releases.length;i++)try{var metadata=releases[i].metadata;return {releaseTag:String(releases[i].tag||metadata.releaseTag||''),fallback:i>0,resources:normalizeMetadata(metadata).resources};}catch(ignore){}
   throw new Error('没有找到有效的在线资源索引');
  }
  return normalizeMetadata(payload);
 }
 function compare(resource,local){
  local=local||{};var hashes=local.hashes||{},record=local.record||{},installed=0,total=resource.gameHashes.length;
  resource.gameHashes.forEach(function(hash){if(hashes[hash]||record.installedHashes&&record.installedHashes.indexOf(hash)>=0)installed++;});
  var required=resource.coreRequirements||[],available=local.coreIds||{},missing=required.filter(function(core){return core.required&&(!available[core.id]||core.profileSha256&&available[core.id]!==core.profileSha256);});
  var downloaded=record.status==='downloaded'&&record.sha256===resource.sha256;
  var bios=local.bios||{},packages=local.packages||{};
  var missingBios=(resource.biosRequirements||[]).filter(function(b){return b.required&&!b.bundled&&!bios[b.name+':'+b.sha256];});
  var missingPackages=(resource.dependsOn||[]).filter(function(id){return !packages[id];});
  var imported=resource.type==='bios'?(resource.provides||[]).length>0&&resource.provides.every(function(b){return !!bios[b.name+':'+b.sha256];}):installed>0&&total>0&&installed>=total;
  return {installed:installed,total:total,downloaded:downloaded,imported:imported,missingCores:missing,missingBios:missingBios,missingPackages:missingPackages,downloading:record.status==='downloading',failed:record.status==='failed',cancelled:record.status==='cancelled'};
 }
 function formatBytes(bytes){var n=Number(bytes)||0;if(n>=1024*1024*1024)return (n/1024/1024/1024).toFixed(2)+' GB';if(n>=1024*1024)return (n/1024/1024).toFixed(1)+' MB';if(n>=1024)return (n/1024).toFixed(1)+' KB';return n+' B';}
 function installPlan(resources,hash){
  var targets=resources.filter(function(r){return r.type!=='bios'&&r.gameHashes.indexOf(hash)>=0;}).sort(function(a,b){return a.bytes-b.bytes;});
  if(!targets.length)throw new Error('在线资源暂未收录这个游戏版本，可稍后重试或在设置中导入自己的资源。');
  var byId={},visiting={},visited={},queue=[];resources.forEach(function(r){byId[r.id]=r;});
  function visit(r){
   if(visited[r.id])return;if(visiting[r.id])throw new Error('资源包依赖顺序有误，请联系发布者更新资源清单。');visiting[r.id]=true;
   var dependencies=r.dependsOn.slice();
   r.biosRequirements.forEach(function(b){if(!b.required||b.bundled)return;var provider=b.packageId?byId[b.packageId]:resources.filter(function(p){return p.provides.some(function(x){return x.name===b.name&&x.sha256===b.sha256;});})[0];
    if(!provider||!provider.provides.some(function(x){return x.name===b.name&&x.sha256===b.sha256;}))throw new Error('在线清单缺少匹配的基础资源：'+b.name+'，请联系发布者补齐。');
    if(dependencies.indexOf(provider.id)<0)dependencies.push(provider.id);
   });
   dependencies.forEach(function(id){if(!byId[id])throw new Error('在线清单缺少配套资源包，请联系发布者补齐。');visit(byId[id]);});
   visiting[r.id]=false;visited[r.id]=true;queue.push(r);
  }
  visit(targets[0]);return queue;
 }
 function installAllPlan(resources){
  var byId={},visiting={},visited={},queue=[];resources.forEach(function(r){byId[r.id]=r;});
  function visit(r){
   if(visited[r.id])return;if(visiting[r.id])throw new Error('资源包依赖顺序有误，请联系发布者更新资源清单。');visiting[r.id]=true;
   var dependencies=r.dependsOn.slice();
   r.biosRequirements.forEach(function(b){if(!b.required||b.bundled)return;var provider=b.packageId?byId[b.packageId]:resources.filter(function(p){return p.provides.some(function(x){return x.name===b.name&&x.sha256===b.sha256;});})[0];
    if(!provider||!provider.provides.some(function(x){return x.name===b.name&&x.sha256===b.sha256;}))throw new Error('在线清单缺少匹配的基础资源：'+b.name+'，请联系发布者补齐。');
    if(dependencies.indexOf(provider.id)<0)dependencies.push(provider.id);
   });
   dependencies.forEach(function(id){if(!byId[id])throw new Error('在线清单缺少配套资源包，请联系发布者补齐。');visit(byId[id]);});
   visiting[r.id]=false;visited[r.id]=true;queue.push(r);
  }
  resources.forEach(visit);return queue;
 }
 window.OnlineResourceModel={compare:compare,compareVersions:compareVersions,formatBytes:formatBytes,normalizeMetadata:normalizeMetadata,resolvePreview:resolvePreview,installPlan:installPlan,installAllPlan:installAllPlan};
}());
