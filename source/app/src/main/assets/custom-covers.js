(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.CustomGameCovers=factory();}(this,function(){
 'use strict';
 var MAX_BYTES=10*1024*1024;
 function key(game,hash){var text=(game.system||'nes')+'|'+(game.group||game.id);return hash(new Uint8Array(unescape(encodeURIComponent(text)).split('').map(function(c){return c.charCodeAt(0);}))); }
 function television(native){try{return !!(native&&native.isTelevision&&native.isTelevision());}catch(ignore){return false;}}
 function create(env){
  var index={},session=null,pollTimer=null,pending={},sequence=0,cache={},urls=[];
  function gameKey(g){return key(g,env.hash);}
  function initialize(){return Promise.resolve().then(function(){return env.native&&env.native.customCoverIndex?JSON.parse(env.native.customCoverIndex()):env.store.get('custom-cover-index');}).then(function(v){if(v&&v.__readError)throw Error('自定义封面索引无法读取，原文件已保留');index=v&&typeof v==='object'&&!Array.isArray(v)?v:{};});}
  function image(g,alt,large){var entry=index[gameKey(g)];if(!entry)return '';var ref=large?entry.image:entry.thumbnail;return '<img src="'+env.esc(env.native?ref:'imported-game.svg')+'"'+(!env.native?' data-user-cover="'+env.esc(ref)+'"':'')+' alt="'+env.esc(alt||g.title)+'" onerror="this.onerror=null;this.src=\'imported-game.svg\';">';}
  function hydrate(){[env.app,env.overlay].forEach(function(container){Array.prototype.forEach.call(container.querySelectorAll('img[data-user-cover]'),function(img){var ref=img.getAttribute('data-user-cover');if(!cache[ref])cache[ref]=env.store.get(ref).then(function(blob){if(!blob)return null;var url=URL.createObjectURL(blob);urls.push(url);return url;});cache[ref].then(function(url){if(url&&container.contains(img))img.src=url;}).catch(function(){});});});}
  function request(method,args){return new Promise(function(resolve,reject){var id=++sequence;pending[id]={resolve:resolve,reject:reject};try{env.native[method].apply(env.native,[id].concat(args||[]));}catch(e){delete pending[id];reject(e);}});}
  function result(id,ok,json){var task=pending[id];if(!task)return;delete pending[id];if(!ok){task.reject(Error(json));return;}try{task.resolve(JSON.parse(json));}catch(e){task.reject(e);}}
  function api(path,body){return fetch('/__covers/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})}).then(function(r){if(!r.ok)throw Error('扫码上传服务尚未启动，请使用局域网预览脚本或安装版');return r.json();});}
  function stopUpload(){clearTimeout(pollTimer);pollTimer=null;if(env.native&&env.native.coverUploadStop)env.native.coverUploadStop();else if(session&&session.ticket)api('stop',{ticket:session.ticket}).catch(function(){});}
  function close(){if(session&&session.busy){show();return;}stopUpload();if(env.native&&env.native.discardCustomCover)env.native.discardCustomCover();session=null;env.state.dialog=null;env.render('order-cover:');}
  function show(){if(!session)return;var s=session,actions=[],qr='',e=env.esc;
   if(s.url&&env.qrcode){var code=env.qrcode(0,'M');code.addData(s.url);code.make();qr=code.createSvgTag({scalable:true,margin:8});}
   var body='<p class="cover-editor-title">'+e(s.game.title)+'<small>同一游戏的版本共用封面；封面确认后单独保存，不改变排序草稿。</small></p><div class="cover-editor-body"><div class="cover-editor-preview">'+(s.candidate?'<img src="'+e(s.candidate.preview)+'" alt="待保存的封面预览">':env.preview?env.preview(s.game):'<p>请选择图片或通过手机扫码上传</p>')+'</div><div class="cover-editor-copy">'+(qr?'<a class="cover-upload-qr" href="'+e(s.url)+'" target="_blank" rel="noopener noreferrer" aria-label="打开手机上传页">'+qr+'</a><p>手机与本机连接同一 Wi-Fi，扫码选择图片。<br>二维码 10 分钟内有效。</p>':'<p>支持 JPG、PNG、WebP，最大 10 MiB；保存时自动生成缩略图。</p>')+'<p role="status">'+e(s.message||'选择一种方式更换封面，预览后再确认。')+'</p></div></div>';
   if(s.candidate)actions.push({text:s.busy?'正在保存…':'使用此封面',primary:true,fn:save});
   var scan={text:s.url?'重新生成二维码':'手机扫码上传',primary:!s.candidate&&television(env.native),fn:scanUpload};
   var file={text:'选择图片文件',primary:!s.candidate&&!television(env.native),fn:chooseFile};
   actions=actions.concat(television(env.native)?[scan,file]:[file,scan]);
   if(index[s.key])actions.push({text:'恢复默认封面',fn:restore});
   actions.push({text:'取消',fn:close});
   env.dialog('自定义游戏封面',body,actions,0,'cover-editor-modal');env.state.dialog.onBack=close;
   hydrate();if(s.busy)Array.prototype.forEach.call(env.overlay.querySelectorAll('button'),function(b){b.disabled=true;});
  }
  function open(g){if(!g)return;session={game:g,key:gameKey(g),candidate:null,message:'',busy:false,ticket:''};show();if(env.qrcode)scanUpload(true);}
  function failure(s,error){if(session!==s)return;s.busy=false;s.message=error.message||String(error);show();}
  function normalized(file){return new Promise(function(resolve,reject){
   if(!file||file.size<1||file.size>MAX_BYTES)return reject(Error('图片大小需在 10 MiB 以内'));
   var url=URL.createObjectURL(file),img=new Image();img.onload=function(){URL.revokeObjectURL(url);if(img.width*img.height>32000000)return reject(Error('图片分辨率过大，请选择 3200 万像素以内的图片'));
    try{var draw=function(limit){var scale=Math.min(1,limit/img.width,limit/img.height),c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.width*scale));c.height=Math.max(1,Math.round(img.height*scale));var ctx=c.getContext('2d');ctx.fillStyle='#101820';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);return c.toDataURL('image/jpeg',.86);};resolve({image:draw(1600),thumbnail:draw(384)});}catch(e){reject(e);}
   };img.onerror=function(){URL.revokeObjectURL(url);reject(Error('无法读取图片，请选择 JPG、PNG 或 WebP 图片'));};img.src=url;
  });}
  function setCandidate(s,candidate){if(session!==s)return;s.busy=false;s.candidate=candidate;s.message='图片已就绪，请确认使用此封面。';show();}
  function chooseFile(){if(!session)return;var s=session;stopUpload();s.ticket='';s.url='';show();var input=document.createElement('input');input.type='file';input.accept='image/jpeg,image/png,image/webp';input.hidden=true;document.body.appendChild(input);input.onchange=function(){var file=input.files&&input.files[0];input.parentNode.removeChild(input);if(!file||session!==s)return;s.busy=true;s.message='正在处理图片…';show();var task=env.native?new Promise(function(resolve,reject){if(file.size<1||file.size>MAX_BYTES)return reject(Error('图片大小需在 10 MiB 以内'));var reader=new FileReader();reader.onload=function(){resolve(reader.result);};reader.onerror=function(){reject(Error('图片读取失败，请重新选择'));};reader.readAsDataURL(file);}).then(function(data){return request('stageCustomCover',[data]);}).then(function(v){setCandidate(s,{preview:v.image,stage:v.stage});}):normalized(file).then(function(value){setCandidate(s,{preview:value.image,data:value});});task.catch(function(e){failure(s,e);});};input.addEventListener('cancel',function(){if(input.parentNode)input.parentNode.removeChild(input);});input.click();}
  function poll(s){clearTimeout(pollTimer);pollTimer=setTimeout(function(){if(session!==s||!s.ticket)return;var read=env.native?Promise.resolve().then(function(){return JSON.parse(env.native.coverUploadStatus());}):api('status',{ticket:s.ticket});read.then(function(info){if(session!==s)return;if(info.state==='ready'){stopUpload();s.ticket='';s.url='';if(env.native){setCandidate(s,{stage:info.stage,preview:info.image});return;}s.busy=true;s.message='正在处理上传图片…';show();return fetch(info.image).then(function(r){return r.blob();}).then(normalized).then(function(value){setCandidate(s,{preview:value.image,data:value});});}if(info.state==='expired')throw Error('二维码已过期，请重新生成');if(info.error)throw Error(info.error);poll(s);}).catch(function(e){stopUpload();s.ticket='';s.url='';failure(s,e);});},700);}
  function scanUpload(quiet){if(!session)return;var s=session;stopUpload();s.busy=!quiet;if(!quiet)s.message='正在生成上传二维码…';show();var start=env.native?Promise.resolve().then(function(){return JSON.parse(env.native.coverUploadStart());}):api('start');start.then(function(info){if(info.error)throw Error(info.error);s.busy=false;s.url=info.url;s.ticket=info.ticket||'native';s.message='等待手机上传图片。';show();poll(s);}).catch(function(e){if(quiet){if(session!==s)return;s.busy=false;s.url='';s.ticket='';s.message='';show();return;}failure(s,e);});}
  function browserCommit(s,remove){return env.store.db().then(function(db){return new Promise(function(resolve,reject){var next=Object.assign({},index),old=next[s.key],entry=null,t=db.transaction('items','readwrite'),os=t.objectStore('items');
   if(remove)delete next[s.key];else{var base='custom-cover:'+s.key+':'+Date.now()+'-'+(++sequence);entry={image:base,thumbnail:base+'-thumb'};next[s.key]=entry;os.put(dataBlob(s.candidate.data.image),entry.image);os.put(dataBlob(s.candidate.data.thumbnail),entry.thumbnail);}
   os.put(next,'custom-cover-index');if(old){os.delete(old.image);os.delete(old.thumbnail);}t.oncomplete=function(){resolve(entry);};t.onerror=t.onabort=function(){reject(t.error||Error('封面保存失败，原封面已保留'));};
  });});}
  function dataBlob(data){var raw=atob(data.split(',')[1]),bytes=new Uint8Array(raw.length);for(var i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);return new Blob([bytes],{type:'image/jpeg'});}
  function finish(s,entry){if(session!==s)return;if(entry)index[s.key]=entry;else delete index[s.key];urls.forEach(function(url){URL.revokeObjectURL(url);});urls=[];cache={};s.busy=false;stopUpload();session=null;env.state.dialog=null;env.render('order-cover:');env.toast(entry?'自定义封面已保存':'已恢复默认封面');}
  function save(){var s=session;if(!s||!s.candidate||s.busy)return;stopUpload();s.ticket='';s.url='';s.busy=true;s.message='正在保存封面…';show();var task=env.native?request('saveCustomCover',[s.key,s.candidate.stage]):browserCommit(s,false);task.then(function(entry){finish(s,entry);}).catch(function(e){failure(s,e);});}
  function restore(){var s=session;if(!s||s.busy)return;stopUpload();s.ticket='';s.url='';s.busy=true;show();var task=env.native?request('removeCustomCover',[s.key]):browserCommit(s,true);task.then(function(){if(env.native&&env.native.discardCustomCover)env.native.discardCustomCover();finish(s,null);}).catch(function(e){failure(s,e);});}
  return {initialize:initialize,image:image,hydrate:hydrate,open:open,result:result};
 }
 return {create:create,key:key,television:television,MAX_BYTES:MAX_BYTES};
}));
