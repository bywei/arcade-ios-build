(function(root){
 'use strict';
 /** 云存档：逐游戏开关 + 以最新为准 + 最近 2 条。未开启的游戏一个请求都不发。 */
 var DEVICE_KEY='cloud-device:v1', PENDING='cloud-pending:', device=null, quotaCache=null, cache={}, flushing={};

 function fail(code,message){var error=Error(message||code);error.code=code;return error;}
 function session(){return root.netplayUI&&root.netplayUI.session;}
 function loggedIn(){var s=session();return !!(s&&s.token);}
 function call(path,method,data){var s=session();if(!s||!s.token)return Promise.reject(fail('AUTH_REQUIRED','请先登录游戏厅账号'));return s.api(path,method,data);}
 function enc(value){return encodeURIComponent(String(value));}
 function uuid(){if(root.crypto&&root.crypto.randomUUID)return root.crypto.randomUUID();return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var r=Math.random()*16|0;return (c==='x'?r:r&0x3|0x8).toString(16);});}

 function deviceInfo(){
  if(device)return Promise.resolve(device);
  return root.Store.get(DEVICE_KEY).then(function(saved){
   if(saved&&saved.id){device=saved;return saved;}
   var ua=root.navigator?root.navigator.userAgent||'':'',model='Android',name;
   var match=ua.match(/Android[^;]*;\s*([^;)]+?)\s*(?:Build\/|\))/i);if(match&&match[1]&&match[1].length<40)model=match[1];
   var tv=/TV|BRAVIA|MiTV|Android TV|SHIELD|Box|EMU/i.test(ua)||!(root.matchMedia&&root.matchMedia('(pointer:coarse)').matches);
   name=(tv?'TV · ':'Phone · ')+model.slice(0,26);
   device={id:uuid(),name:name};root.Store.set(DEVICE_KEY,device).catch(function(){});return device;
  });
 }

 function gameIdOf(game){return game&&(game.id||game.hash)?String(game.id||game.hash):'';}

 function load(gameId){
  if(!loggedIn()){cache[gameId]={enabled:false,records:[],quota:quotaCache,error:'AUTH_REQUIRED'};return Promise.resolve(cache[gameId]);}
  return call('/app/arcade/saves?gameId='+enc(gameId)).then(function(value){
   value.loading=false;cache[gameId]=value;quotaCache=value.quota;
   return flush(gameId).then(function(){return value;});
  }).catch(function(error){
   var fallback=cache[gameId]||{enabled:false,records:[],quota:quotaCache};
   fallback.loading=false;fallback.error=error.code||error.message;cache[gameId]=fallback;return fallback;
  });
 }

 function game(gameId){return cache[gameId]||null;}
 function quota(){return quotaCache;}
 function quotaRefresh(){
  if(!loggedIn())return Promise.resolve(null);
  return call('/app/arcade/saves/quota').then(function(value){quotaCache=value;return value;},function(){return quotaCache;});
 }
 function list(){
  if(!loggedIn())return Promise.reject(fail('AUTH_REQUIRED','请先登录游戏厅账号'));
  return call('/app/arcade/saves/games?limit=50').then(function(value){quotaCache=value.quota||quotaCache;return value;});
 }

 function toggle(gameId,title,enabled){
  return call('/app/arcade/saves/game','PUT',{gameId:gameId,title:title||'',enabled:!!enabled}).then(function(value){
   quotaCache=value.quota;
   var entry=cache[gameId]||{};entry.enabled=!!enabled;entry.quota=value.quota;entry.error=null;cache[gameId]=entry;
   if(!enabled){entry.records=[];return entry;}
   return load(gameId).then(function(loaded){return loaded;});
  });
 }

 function pendingKey(gameId,slot){return PENDING+gameId+':'+slot;}

 function payload(game,slot,record){
  var copy={},keys=Object.keys(record||{});
  for(var i=0;i<keys.length;i++)if(keys[i]!=='image')copy[keys[i]]=record[keys[i]];
  return {engineId:String(record.engine||''),romHash:game.hash,kind:'state',slot:slot,savedAt:Number(record.time)||Date.now(),
   frames:Number(record.frames)||0,deviceId:device?device.id:'',deviceName:device?device.name:'',
   thumb:record.image?String(record.image).slice(0,100000):null,record:copy};
 }

 function send(gameId,body){
  return call('/app/arcade/saves?gameId='+enc(gameId),'POST',body).then(function(value){
   var entry=cache[gameId];if(entry&&value.quota){entry.quota=value.quota;quotaCache=value.quota;}
   return value;
  });
 }

 /** 保存一条进度；失败自动重试，仍失败则留待下次进入存档页补传。 */
 function save(game,slot,record){
  var gameId=gameIdOf(game),tries=0;
  return deviceInfo().then(function(){
   var body=payload(game,slot,record);
   function attempt(){
    return send(gameId,body).then(function(value){
     if(value.stale)return {status:'stale',gameId:gameId,saveId:value.saveId,savedAt:value.savedAt,deviceName:value.deviceName,slot:value.slot};
     root.Store.set(pendingKey(gameId,slot),null).catch(function(){});
     return {status:'ok',gameId:gameId,saveId:value.saveId,savedAt:value.savedAt,quota:value.quota};
    },function(error){
     if(error.code==='AUTH_REQUIRED'||error.code==='SAVE_GAME_DISABLED'||error.code==='SAVE_REQUIRES_MEMBERSHIP')return {status:'off',gameId:gameId,reason:error.code};
     if(++tries>=3)return root.Store.set(pendingKey(gameId,slot),body).catch(function(){}).then(function(){return {status:'queued',gameId:gameId,reason:error.message};});
     return new Promise(function(resolve){setTimeout(resolve,tries===1?1200:4000);}).then(attempt);
    });
   }
   return attempt();
  });
 }

 function flush(gameId){
  if(!loggedIn())return Promise.resolve();
  return root.Store.keys?root.Store.keys().then(function(keys){
   var mine=(keys||[]).filter(function(key){return key.indexOf(PENDING+gameId+':')===0;});
   if(!mine.length)return null;
   return mine.reduce(function(chain,key){return chain.then(function(){return root.Store.get(key).then(function(body){
    if(!body)return null;
    return send(gameId,body).then(function(){return root.Store.set(key,null);},function(){return null;});
   });});},Promise.resolve());
  }):Promise.resolve();
 }

 /** 云端某槽位的最新记录（state）；没有则返回 null。 */
 function latest(gameId,slot){
  var entry=cache[gameId];if(!entry||!entry.records)return null;var best=null;
  entry.records.forEach(function(item){if(item.kind!=='state'||Number(item.slot)!==Number(slot))return;if(!best||item.savedAt>best.savedAt)best=item;});
  return best;
 }

 function newest(gameId){
  var entry=cache[gameId];if(!entry||!entry.records||!entry.records.length)return null;var best=null;
  entry.records.forEach(function(item){if(item.kind!=='state')return;if(!best||item.savedAt>best.savedAt)best=item;});
  return best;
 }

 function fetchRecord(saveId){
  return call('/app/arcade/saves/'+enc(saveId)).then(function(value){
   if(!value||!value.record)throw fail('SAVE_NOT_FOUND','这条云端进度已被替换或删除');
   return value;
  });
 }

 /** 开启后对齐一次：本地与云端谁新就留谁。 */
 function align(game,slots){
  var gameId=gameIdOf(game),cloud=newest(gameId),local=null,localSlot=-1;
  (slots||[]).slice(0,4).forEach(function(record,index){if(!record)return;if(!local||record.time>local.time){local=record;localSlot=index;}});
  if(!cloud)return Promise.resolve({status:'empty'});
  if(local&&local.time>=cloud.savedAt)return save(game,localSlot,local);
  return fetchRecord(cloud.saveId).then(function(value){return {status:'download',slot:cloud.slot,record:value.record,deviceName:value.deviceName,savedAt:value.savedAt};});
 }

 function friendly(code){
  var messages={AUTH_REQUIRED:'请先登录游戏厅账号',SAVE_REQUIRES_MEMBERSHIP:'云存档是会员权益，开通后即可使用',SAVE_QUOTA_GAMES:'云存档额度已满，可以关闭其它游戏或升级会员',SAVE_GAME_DISABLED:'这个游戏还没有开启云存档',SAVE_GAME_NOT_FOUND:'没有找到这个游戏的云存档',SAVE_NOT_FOUND:'这条云端进度已被替换或删除',SAVE_TOO_LARGE:'这条进度超过 8 MiB，仅保存在本机',SAVE_STALE:'云端进度更新，已改用云端'};
  return messages[code]||code;
 }

 root.SaveSync={load:load,game:game,quota:quota,quotaRefresh:quotaRefresh,list:list,toggle:toggle,save:save,latest:latest,newest:newest,align:align,fetchRecord:fetchRecord,flush:flush,device:deviceInfo,friendly:friendly,loggedIn:loggedIn,gameIdOf:gameIdOf,reset:function(){device=null;quotaCache=null;cache={};flushing={};}};
}(window));