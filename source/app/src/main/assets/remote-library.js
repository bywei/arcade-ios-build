(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.RemoteGameDirectory=factory();}(this,function(){
 'use strict';
 function create(options){
  var model=options.model,lib=options.lib,store=options.store,native=options.native,records=[],sequence=0,readSequence=0,running=false,retryPending=false,nativeCached=false,lastAttempt=0,connection='',catalogVersion='',descriptor=null;
  function rebuild(){
   var token=++sequence,next=model.merge(options.local(),records),index=lib.createIndex([]),offset=0;
   return new Promise(function(resolve){function step(){if(token!==sequence){resolve(false);return;}lib.appendIndex(index,next.slice(offset,offset+64));offset+=64;if(offset<next.length){setTimeout(step,0);return;}options.publish(next,index);resolve(true);}step();});
  }
  function accept(value){var normalized=model.normalize(value);records=normalized.games;if(connection)failed();return rebuild();}
  function ready(){
   if(native&&native.queryGameDirectory){nativeCached=true;if(options.changed)options.changed();return;}if(!native||!native.readRemoteCatalogChunk)return;var token=++readSequence,all=[],revision=null,total=null;
   function read(){if(token!==readSequence)return;try{var part=JSON.parse(native.readRemoteCatalogChunk(all.length));if(!Array.isArray(part.games)||part.total>50000||part.total<0)throw Error('扩展目录读取失败');if(revision!==null&&(revision!==part.revision||total!==part.total)){ready();return;}revision=part.revision;total=part.total;if(all.length+part.games.length>total||part.games.length===0&&all.length<total)throw Error('扩展目录不完整');Array.prototype.push.apply(all,part.games);if(all.length<total){setTimeout(read,0);return;}accept({schema:1,kind:'game-catalog',games:all}).catch(failed);}catch(e){failed(e);}}
   read();
  }
  function failed(error){var reason=error&&error.message?error.message:'';connection=records.length||nativeCached?'扩展目录离线缓存':('扩展目录暂不可用'+(reason?'：'+reason:''));if(options.status)options.status(connection,reason);}
  function status(ok,message){running=false;connection=ok?(message||''):(records.length||nativeCached?'扩展目录离线缓存':('扩展目录暂不可用'+(message?'：'+message:'')));if(options.status)options.status(connection,message);if(retryPending){retryPending=false;start(true);}}
  function retry(){if(running){retryPending=true;return;}lastAttempt=0;start(true);}
  function fetchJson(address,normalize){return new Promise(function(resolve,reject){var x=new XMLHttpRequest();x.open('GET',address,true);x.timeout=20000;x.onprogress=function(event){if(event.loaded>64*1024*1024)x.abort();};x.onload=function(){if(x.status!==200)return reject(Error('目录暂不可用'));try{var text=x.responseText;if(text.length>64*1024*1024)throw Error('扩展目录过大');var value=JSON.parse(text);if(normalize!==false)model.normalize(value);resolve(value);}catch(e){reject(e);}};x.onerror=x.ontimeout=x.onabort=function(){reject(Error('扩展目录连接失败'));};x.send();});}
  // 摘要只用于判断目录是否变化，不作为准入条件：服务端补游戏后字节必然变化，仍按结构校验接受。
  function validDescriptor(value){return !!value&&/^https:\/\/(gitee\.com|childhood\.kugent\.com)\//.test(value.url||'')&&/^https:\/\/childhood\.kugent\.com\//.test(value.backupUrl||'');}
  function fetchIndex(){
   if(!options.requireDescriptor)return fetchJson(options.url).then(function(v){model.normalize(v);return v;});
   return store.get('remote-descriptor').then(function(saved){if(validDescriptor(saved))descriptor=saved;return fetchJson(options.versionUrl,false).then(function(version){if(validDescriptor(version.remoteCatalogV2)){descriptor=version.remoteCatalogV2;return store.set('remote-descriptor',descriptor);}}).catch(function(){});}).then(function(){if(!descriptor)return fetchJson(options.url).then(function(v){model.normalize(v);return v;});return fetchJson(descriptor.url).catch(function(){return fetchJson(descriptor.backupUrl);});});
  }
  function setVersion(tag){catalogVersion=typeof tag==='string'?tag:'';}
  function start(force){if(running){if(force)retryPending=true;return;}if(!force&&Date.now()-lastAttempt<60000)return;running=true;lastAttempt=Date.now();
   if(native){if(native.refreshVerifiedRemoteCatalog)native.refreshVerifiedRemoteCatalog();else if(native.refreshRemoteCatalogIfChanged&&catalogVersion)native.refreshRemoteCatalogIfChanged(catalogVersion);else if(native.refreshRemoteCatalog)native.refreshRemoteCatalog();else status(false,'当前安装包尚未提供扩展目录能力');return;}
   store.get('remote-catalog').then(function(cached){if(cached)return accept(cached);}).catch(failed).then(function(){return fetchIndex();}).then(function(value){return store.set('remote-catalog',value).then(function(){return accept(value);});}).then(function(){status(true,'');},function(e){status(false,e.message);});
  }
  return {start:start,retry:retry,setVersion:setVersion,ready:ready,status:status,rebuild:rebuild,records:function(){return records;}};
 }
 // Only visible images enter the queue. Geometry checks also support Chromium 40.
 function covers(options){
  var active=0,timer=null,queue=[],native=options.native,store=options.store,writeQueue=Promise.resolve();
  function visible(img,pad){pad=pad||0;var r=img.getBoundingClientRect(),parent=options.container.getBoundingClientRect(),main=options.container.querySelector('main');if(main)parent=main.getBoundingClientRect();return r.bottom>Math.max(0,parent.top)-pad&&r.top<Math.min(window.innerHeight,parent.bottom)+pad&&r.right>0&&r.left<window.innerWidth;}
  function cached(img,url){
   if(native)return Promise.resolve('https://appassets.androidplatform.net/remote-covers/'+img.getAttribute('data-remote-hash')+(img.hasAttribute('data-remote-large')?'?large=1':''));
   var key='remote-cover:'+options.hash(url),sizeKey='remote-cover-index';
   var preview=img.hasAttribute('data-remote-large'),margin=preview?2048*1024:524288,maxWidth=preview?1280:384,maxHeight=preview?720:288;
   return store.get(key).then(function(value){if(value)return value;return new Promise(function(resolve,reject){var x=new XMLHttpRequest();x.open('GET',url,true);x.responseType='blob';x.timeout=15000;x.onprogress=function(e){if(e.loaded>margin)x.abort();};x.onload=function(){if(x.status!==200||!x.response||x.response.size>margin)return reject(Error('封面不可用'));var reader=new FileReader();reader.onload=function(){var image=new Image();image.onload=function(){if(image.width*image.height>16000000)return reject(Error('封面过大'));var scale=Math.min(1,maxWidth/image.width,maxHeight/image.height),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);resolve(canvas.toDataURL('image/jpeg',0.82));};image.onerror=function(){reject(Error('封面无法读取'));};image.src=reader.result;};reader.onerror=function(){reject(Error('封面无法读取'));};reader.readAsDataURL(x.response);};x.onerror=x.ontimeout=x.onabort=function(){reject(Error('封面连接失败'));};x.send();});}).then(function(data){writeQueue=writeQueue.catch(function(){}).then(function(){return store.get(sizeKey).then(function(list){list=Array.isArray(list)?list.filter(function(item){return item.key!==key;}):[];list.push({key:key,size:data.length});var size=list.reduce(function(sum,item){return sum+item.size;},0),evicted=[];while(size>64*1024*1024&&list.length>1){var item=list.shift();size-=item.size;evicted.push(item.key);}return Promise.all(evicted.map(function(k){return store.set(k,null);})).then(function(){return store.set(key,data);}).then(function(){return store.set(sizeKey,list);}).then(function(){return data;});});});return writeQueue;});
  }
  function pump(){while(active<3&&queue.length){var img=queue.shift();if(!options.container.contains(img)||!visible(img,Math.round(window.innerHeight*.6))){img.removeAttribute('data-remote-queued');continue;}load(img);}}
  function load(img){active++;var url=img.getAttribute('data-remote-cover'),finished=false;
   function done(){if(finished)return;finished=true;img.onload=img.onerror=null;active--;pump();}
   cached(img,url).then(function(source){if(!options.container.contains(img)||!visible(img,Math.round(window.innerHeight*.6))){img.removeAttribute('data-remote-queued');done();return;}img.onload=done;img.onerror=function(){var fallback=img.getAttribute('data-remote-fallback');img.removeAttribute('data-remote-fallback');if(fallback&&fallback!==url){img.onerror=function(){img.src='imported-game.svg';done();};img.src=fallback;return;}img.src='imported-game.svg';done();};img.src=source;},done);
  }
  function scan(){timer=null;var pad=Math.round(window.innerHeight*1.25);Array.prototype.forEach.call(options.container.querySelectorAll('img[data-remote-cover]'),function(img){if(!img.hasAttribute('data-remote-queued')&&visible(img,pad)){img.setAttribute('data-remote-queued','true');queue.push(img);}});pump();}
  function schedule(){clearTimeout(timer);timer=setTimeout(scan,30);}
  return {scan:schedule};
 }
 return {create:create,covers:covers};
}));
