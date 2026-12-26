(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.RemoteCatalogModel=factory();}(this,function(){
 'use strict';
 function hash(v){return typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);}
 function id(v){return typeof v==='string'&&(/^[a-z0-9][a-z0-9_-]{0,99}$/.test(v)||(/^remote-[A-Za-z0-9_.-]{1,93}$/.test(v)&&v.indexOf('..')<0));}
 function url(v){return typeof v==='string'&&/^https:\/\/[^\s]+$/i.test(v);}
 function text(v,max){return typeof v==='string'&&v.length<=max;}
 function normalizeGame(value){
  if(!value||typeof value!=='object'||!id(value.id)||value.id.slice(0,7)!=='remote-'||!hash(value.hash)||!text(value.title,100)||!value.title)throw new Error('远程游戏清单含有无效游戏');
  var game={id:value.id,title:value.title,version:text(value.version||'',100)?value.version||'远程目录':'远程目录',system:text(value.system||'nes',20)?value.system||'nes':'nes',aliases:text(value.aliases||'',500)?value.aliases||'':'',py_full:text(value.py_full||'',300)?value.py_full||'':'',py_abbr:text(value.py_abbr||'',120)?value.py_abbr||'':'',players:text(value.players||'待确认',40)?value.players||'待确认':'待确认',genre:text(value.genre||'',40)?value.genre||'':'',hash:hash(value.hash)?String(value.hash).toLowerCase():'',bytes:Number(value.bytes)||0,path:text(value.path||'',220)?value.path||'':'',dependencies:Array.isArray(value.dependencies)?value.dependencies.filter(function(v){return id(v);}):[],bundledPaths:Array.isArray(value.bundledPaths)?value.bundledPaths.filter(function(v){return text(v,220);}):[],remote:true,remoteCatalog:true,downloadId:text(value.downloadId||'',160)?value.downloadId||'':'',downloadVerified:value.downloadVerified===true,planRevision:text(value.planRevision||'',100)?value.planRevision||'':'',delivery:text(value.delivery||'provider-ticket',40)?value.delivery||'provider-ticket':'provider-ticket',coverUrl:'',coverThumbUrl:'',hasPreview:value.hasPreview===true,installUrl:'',installHeaders:{},installBytes:Number(value.installBytes)||0,installSha256:hash(value.installSha256)?String(value.installSha256).toLowerCase():''};
  if(Array.isArray(value.publicSources))game.publicSources=value.publicSources.slice(0,10);
  if(value.coverUrl!==undefined&&value.coverUrl!==''){if(!url(value.coverUrl))throw new Error('远程游戏封面地址无效：'+value.id);game.coverUrl=value.coverUrl;}
  if(value.coverThumbUrl!==undefined&&value.coverThumbUrl!==''){if(!url(value.coverThumbUrl))throw new Error('远程游戏缩略图地址无效：'+value.id);game.coverThumbUrl=value.coverThumbUrl;}
  if(value.installUrl!==undefined&&value.installUrl!==''){if(!url(value.installUrl)||!game.installBytes||!game.installSha256)throw new Error('远程游戏安装信息不完整：'+value.id);game.installUrl=value.installUrl;}
  if(['nes','gba','md','sfc','gbc','wsc','pce','sms','gg','tg','sg1k','sgx','ngp','lynx','a2600','a7800','vb','arcade','neogeo','cps1','cps2','pgm','konami','sega','irem'].indexOf(game.system)<0||!isFinite(game.bytes)||game.bytes<1||game.bytes>8589934592||!(/^[A-Za-z0-9._/-]{1,239}$/).test(game.path)||/(^|\/)\.\.?(\/|$)|\/\/|^\/|\/$/.test(game.path))throw new Error('远程游戏文件信息无效');
  if(game.installUrl&&(!isFinite(game.installBytes)||game.installBytes<1||game.installBytes>8589934592))throw new Error('远程游戏安装大小无效');
  if(value.group&&id(value.group))game.group=value.group;
  game.art='imported-game.svg';
  return game;
 }
 function normalize(value){
  if(!value||typeof value!=='object'||(Number(value.schema)!==1&&Number(value.schema)!==2)||value.kind!=='game-catalog'||!Array.isArray(value.games))throw new Error('远程游戏目录格式不受支持');
  if(value.games.length>50000)throw new Error('远程游戏目录数量超过限制');
  var seen=Object.create(null),seenHash=Object.create(null),games=value.games.filter(function(item){return item&&item.visible!==false&&item.downloadable!==false;}).map(normalizeGame).filter(function(game){if(seen[game.id]||seenHash[game.hash])return false;seen[game.id]=true;seenHash[game.hash]=true;return true;});
  return {releaseTag:String(value.releaseTag||value.version||''),games:games};
 }
 // 已安装的游戏会丢掉目录里的封面与人数，按 hash、下载标识、名称依次回填。
 function titleKey(value){return String(value||'').toLowerCase().replace(/\s+/g,'').replace(/[()（）·・:：\-_]/g,'');}
 function merge(local,remote){var ids=Object.create(null),hashes=Object.create(null),covers=Object.create(null),localHashes=Object.create(null),byDownload=Object.create(null),byTitle=Object.create(null);(remote||[]).forEach(function(g){covers[g.hash]=g;if(g.downloadId)byDownload[g.downloadId]=g;var key=titleKey(g.title)+'|'+g.system;if(key&&!byTitle[key])byTitle[key]=g;});var out=(local||[]).map(function(g){var art=covers[g.hash]||(g.downloadId?byDownload[g.downloadId]:null)||byTitle[titleKey(g.title)+'|'+(g.system||'nes')]||null;if(!art)return g;var plain=!g.art||g.art==='imported-game.svg'||g.art==='art/imported.svg',needPlayers=!g.players||g.players==='待确认',fillCover=plain&&!!cover(art);if(!fillCover&&!needPlayers&&g.genre&&g.downloadId)return g;var copy={};Object.keys(g).forEach(function(k){copy[k]=g[k];});if(fillCover){copy.coverThumbUrl=art.coverThumbUrl;copy.coverUrl=art.coverUrl;copy.hasPreview=art.hasPreview;}if(needPlayers&&art.players&&art.players!=='待确认')copy.players=art.players;if(!copy.genre&&art.genre)copy.genre=art.genre;if(!copy.downloadId&&art.downloadId)copy.downloadId=art.downloadId;return copy;});out.forEach(function(g){if(g&&g.id)ids[g.id]=true;if(g&&g.hash){hashes[g.hash]=true;if(!g.remoteCatalog)localHashes[g.hash]=true;}});(remote||[]).forEach(function(g){if(g&&g.id&&!ids[g.id]&&!localHashes[g.hash]){out.push(g);ids[g.id]=true;}});return out;}

 function cover(game){return game&&(game.coverThumbUrl||game.coverUrl)||'';}
 function largeCover(game){return game&&(game.hasPreview&&game.coverUrl||game.coverThumbUrl||game.coverUrl)||'';}
 function usesProviderTicket(game){return !!(game&&game.remote&&!game.installUrl&&game.delivery==='provider-ticket'&&id(game.id)&&game.id.slice(0,7)==='remote-');}
 function pending(game){return usesProviderTicket(game)&&game.downloadVerified!==true;}
 function requestable(game){return !!(game&&game.remote&&!game.remoteUnavailable&&(game.installUrl||usesProviderTicket(game)));}
 function installable(game){return !!(game&&game.remote&&!game.remoteUnavailable&&((game.installUrl&&game.installBytes>0&&hash(game.installSha256))||(game.downloadVerified===true&&usesProviderTicket(game))));}
 return {normalize:normalize,normalizeGame:normalizeGame,merge:merge,cover:cover,largeCover:largeCover,installable:installable,requestable:requestable,pending:pending,usesProviderTicket:usesProviderTicket};
}));
