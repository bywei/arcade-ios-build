(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.ArcadeLib=factory();}(this,function(){
 'use strict';
 function halfWidth(s){return String(s||'').replace(/[\uFF01-\uFF5E]/g,function(c){return String.fromCharCode(c.charCodeAt(0)-0xFEE0);}).replace(/\u3000/g,' ');}
 function stripBrackets(s){return String(s||'').replace(/[\(（\[【][^\)）\]】]*[\)）\]】]/g,'');}
 function normalize(s){return halfWidth(s).toUpperCase().replace(/[\s\-_,，。·]/g,'');}
 function cleanText(){var parts=Array.prototype.slice.call(arguments,0);return stripBrackets(parts.filter(Boolean).join(' '));}
 function fileName(value){return String(value||'').split(/[\\/]/).pop().replace(/\.[^.]+$/,'');}
 function dropHex(s){return String(s||'').replace(/[0-9a-fA-F]{8,}/g,'');}
 function tokenize(q){return halfWidth(q).toUpperCase().split(/[\s,，、/／|；;]+/).map(function(t){return t.replace(/[\-_。·]/g,'');}).filter(Boolean);}
 function splitAliases(text){var out=[],seen={};String(text||'').split(/[,，、/／|；;]+/).forEach(function(segment){var n=normalize(stripBrackets(segment));if(n&&!seen[n]){seen[n]=true;out.push(n);}});return out;}
 function scoreHit(text,token){if(!text||!token)return 0;if(text===token)return 3;if(text.indexOf(token)===0)return 2;if(text.indexOf(token)>=0)return 1;return 0;}
 function matchGame(g,ix,tokens){if(!tokens||!tokens.length)return 1;var t=(ix.title&&ix.title[g.id])||'',a=(ix.alias&&ix.alias[g.id])||[],pf=(ix.pyFull&&ix.pyFull[g.id])||'',pa=(ix.pyAbbr&&ix.pyAbbr[g.id])||'',k=(ix.key&&ix.key[g.id])||'';var score=0;for(var i=0;i<tokens.length;i++){var tok=tokens[i],aliasBest=0;for(var j=0;j<a.length;j++)aliasBest=Math.max(aliasBest,scoreHit(a[j],tok));var best=Math.max(scoreHit(t,tok)*3,aliasBest*2,scoreHit(pf,tok)*1.5,scoreHit(pa,tok),scoreHit(k,tok));if(!best)return 0;score+=best;}return score;}
 function matches(g,q){var tokens=tokenize(q);if(!tokens.length)return true;var text=normalize(cleanText(g.title,g.aliases));return tokens.every(function(tok){return text.indexOf(tok)>=0;});}
 function isDefaultArtwork(art){return !art||art==='imported-game.svg'||art==='art/imported.svg';}
 function artworkKey(value){return String(value||'').toLowerCase().replace(/\.(nes|gb|gbc|ws|wsc|pce|gba|md|gen|smd|bin|sfc|smc|rom|zip)$/i,'').replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）|【[^】]*】/g,'').replace(/[^a-z0-9\u3400-\u9fff]/g,'');}
 function artworkFile(value){return String(value||'').split(/[\\/]/).pop();}
 function artworkPlatform(game){return isArcade(game)?'arcade':game.system||'nes';}
 function matchArtwork(game,catalog){
  var candidates=(catalog||[]).filter(function(g){return artworkPlatform(g)===artworkPlatform(game)&&!isDefaultArtwork(g.art);});
  function unique(list,family){var covers=list.map(function(g){var parent=family&&g.group?candidates.filter(function(p){return p.id===g.group;})[0]:null;return parent?parent.art:g.art;});return covers.every(function(art){return art===covers[0];})?covers[0]:null;}
  var exact=game.hash?candidates.filter(function(g){return g.hash===game.hash;}):[];
  if(exact.length)return unique(exact);
  var names=[game.sourceName,artworkFile(game.path),game.driver,game.title];
  for(var i=0;i<names.length;i++){
   var name=artworkKey(artworkFile(names[i]));if(name.length<2)continue;
   var files=candidates.filter(function(g){return [g.id,artworkFile(g.path),g.driver].some(function(k){return artworkKey(k)===name;});});
   if(files.length)return unique(files,false);
   var found=candidates.filter(function(g){var keys=[g.title].concat(String(g.aliases||'').split(/[,，、/／]/));return keys.some(function(k){return artworkKey(k)===name;});});
   if(found.length)return unique(found,true);
  }
  return null;
 }
 function sha256(bytes){
  var k=[],h=[],n=2;while(k.length<64){var prime=true;for(var d=2;d*d<=n;d++)if(n%d===0){prime=false;break;}if(prime){if(h.length<8)h.push((Math.sqrt(n)%1*4294967296)|0);k.push((Math.pow(n,1/3)%1*4294967296)|0);}n++;}
  var len=bytes.length,padded=((len+9+63)>>6)<<6,data=new Uint8Array(padded);data.set(bytes);data[len]=128;var bits=len*8;
  for(var j=0;j<8;j++)data[padded-1-j]=Math.floor(bits/Math.pow(256,j))&255;
  function r(x,n){return (x>>>n)|(x<<(32-n));}
  var w=new Int32Array(64);
  for(var off=0;off<padded;off+=64){for(var i=0;i<16;i++){var p=off+i*4;w[i]=(data[p]<<24)|(data[p+1]<<16)|(data[p+2]<<8)|data[p+3];}
   for(i=16;i<64;i++){var a=w[i-15],b=w[i-2];w[i]=((r(a,7)^r(a,18)^(a>>>3))+w[i-16]+(r(b,17)^r(b,19)^(b>>>10))+w[i-7])|0;}
   var a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],v=h[7];
   for(i=0;i<64;i++){var t1=(v+(r(e,6)^r(e,11)^r(e,25))+((e&f)^((~e)&g))+k[i]+w[i])|0;var t2=((r(a,2)^r(a,13)^r(a,22))+((a&b)^(a&c)^(b&c)))|0;v=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0;}
   var vals=[a,b,c,d,e,f,g,v];for(i=0;i<8;i++)h[i]=(h[i]+vals[i])|0;
  }
  return h.map(function(x){return ('00000000'+(x>>>0).toString(16)).slice(-8);}).join('');
 }
 var classicHomeOrder=['contra','mario','battlecity','chipdale','chipdale2','snowbros','tmnt2','superc','rivercity','kuniofight','jackal','dragon2','mario3','kof97','kof98','kage','ninjagaiden','adventure','bomberman','mightyfinalfight','megaman2','kirby','battletoads','circus','kunioleague'];
 function homeId(g){return g.group||g.id;}
 function appendIndex(index,batch){batch.forEach(function(g){index.games.push(g);index.byId[g.id]=g;if(g.hash)index.byHash[g.hash]=g;var id=homeId(g);if(!index.families[id]){index.families[id]=[];index.order.push(id);index.count++;}index.families[id].push(g);var title=cleanText(g.title),alias=cleanText(g.aliases),key=cleanText(dropHex(g.id),dropHex(g.driver),g.sourceName,dropHex(fileName(g.path)));index.search[g.id]=normalize(title+' '+alias);index.title[g.id]=normalize(title);index.alias[g.id]=splitAliases(g.aliases);index.pyFull[g.id]=normalize(g.py_full);index.pyAbbr[g.id]=normalize(g.py_abbr);index.key[g.id]=normalize(key);var category=isArcade(g)?'arcade':g.system||'nes';index.categories[category]=(index.categories[category]||0)+1;if(g.players==='双人合作')index.categories.coop=(index.categories.coop||0)+1;});index.revision++;index.sorted=null;return index;}
 function createIndex(games){return appendIndex({games:[],byId:Object.create(null),byHash:Object.create(null),families:Object.create(null),search:Object.create(null),title:Object.create(null),alias:Object.create(null),pyFull:Object.create(null),pyAbbr:Object.create(null),key:Object.create(null),categories:Object.create(null),order:[],count:0,revision:0,sorted:null},games);}
 function indexedOrder(index,saved){var cached=index.sorted;if(cached&&cached.saved===saved&&cached.length===(saved?saved.length:0))return cached;var seen=Object.create(null),order=[],ranks=Object.create(null);(validHomeOrder(saved)?saved:[]).concat(classicHomeOrder,index.order).forEach(function(id){if(index.families[id]&&!seen[id]){seen[id]=true;ranks[id]=order.length;order.push(id);}});var games=index.games.map(function(g,i){return {game:g,position:i};}).sort(function(a,b){return ranks[homeId(a.game)]-ranks[homeId(b.game)]||a.position-b.position;}).map(function(x){return x.game;});var shown=Object.create(null),cards=games.filter(function(g){var id=homeId(g);if(shown[id])return false;shown[id]=true;return true;});index.sorted={saved:saved,length:saved?saved.length:0,order:order,ranks:ranks,games:games,cards:cards};return index.sorted;}

 function validGameId(id){return typeof id==='string'&&(/^[a-z0-9-]{1,100}$/.test(id)||(/^remote-[A-Za-z0-9_.-]{1,93}$/.test(id)&&id.indexOf('..')<0));}
 function validHomeOrder(value){var seen=Object.create(null);return Array.isArray(value)&&value.length<=100000&&!value.some(function(id){if(!validGameId(id)||seen[id])return true;seen[id]=true;return false;});}
 function resolveHomeOrder(games,saved){var available={},base=[],seen={},out=[];games.forEach(function(g){var id=homeId(g);if(!available[id]){available[id]=true;base.push(id);}});var ids=(validHomeOrder(saved)?saved:[]).concat(classicHomeOrder,base);ids.forEach(function(id){if(available[id]&&!seen[id]){seen[id]=true;out.push(id);}});return out;}
 function sortHomeGames(list,all,saved){var ranks={},order=resolveHomeOrder(all,saved);order.forEach(function(id,i){ranks[id]=i;});return list.map(function(g,i){return {game:g,index:i};}).sort(function(a,b){return ranks[homeId(a.game)]-ranks[homeId(b.game)]||a.index-b.index;}).map(function(x){return x.game;});}
 function moveHomeGame(order,id,index){var copy=order.slice(),from=copy.indexOf(id);if(from<0)return copy;copy.splice(from,1);copy.splice(Math.max(0,Math.min(copy.length,index)),0,id);return copy;}
 function validateBackup(value){if(!value||value.schema!==1||value.app!=='childhood-arcade'||!Array.isArray(value.entries))throw new Error('这不是有效的游戏厅备份');
  var seen={};value.entries.forEach(function(x){if(!x||typeof x.key!=='string'||!(/^(slot:[a-f0-9]{64}:[0-5](?::multitap)?|battery:[a-f0-9]{64}(?::multitap)?|cheats:[a-f0-9]{64}|prefs)$/).test(x.key)||seen[x.key])throw new Error('备份含有无效或重复条目');seen[x.key]=true;if(x.key.indexOf('slot:')===0&&(!x.value||x.value.schema!==1||x.value.hash!==x.key.split(':')[1]||!x.value.state))throw new Error('备份中的游戏版本不匹配');var multitap=/:multitap$/.test(x.key);if(/^(slot|battery):/.test(x.key)&&multitap!==(/^snes9x2005multitap-native-[a-f0-9]{12}$/).test(x.value&&x.value.engine))throw new Error('备份中的四人存档模式不匹配');if(x.key.indexOf('battery:')===0)validateBattery(x.value,x.key.split(':')[1]);if(x.key.indexOf('cheats:')===0&&(!Array.isArray(x.value)||x.value.length>2000||x.value.some(function(c){return !c||typeof c.code!=='string'||c.code.length>4096||typeof c.on!=='boolean'||(c.desc!==undefined&&(typeof c.desc!=='string'||c.desc.length>500));})))throw new Error('备份中的金手指格式无效');if(x.key==='prefs'){var p=x.value;if(!p||typeof p!=='object'||Array.isArray(p))throw new Error('备份设置格式无效');if(typeof p.volume!=='number'||!isFinite(p.volume)||p.volume<0||p.volume>100||['original','integer','fullscreen'].indexOf(p.scale)<0||typeof p.welcome!=='boolean')throw new Error('备份设置超出有效范围');if(p.controllers!==undefined){if(typeof HallModel==='undefined')throw Error('手柄配置组件未就绪');HallModel.validConfig(p.controllers);}if(p.keyboard!==undefined){if(typeof KeyboardInput==='undefined')throw Error('键盘配置组件未就绪');KeyboardInput.validate(p.keyboard);}if(p.homeOrder!==undefined&&!validHomeOrder(p.homeOrder))throw new Error('备份中的首页顺序格式无效');['favorites','recent'].forEach(function(k){if(!Array.isArray(p[k])||p[k].length>100000||p[k].some(function(id){return !validGameId(id);}))throw new Error('备份中的游戏列表格式无效');});}});return value;
 }
 function validateBattery(v,hash,engine){if(!v||v.schema!==1||!((v.format==='nes-sram-base64'&&((/^fceumm-(ejs|native)-[a-f0-9]{12}$/).test(v.engine)||v.engine==='jsnes-2.1.0'))||(v.format==='gba-sram-base64'&&(/^mgba-(ejs|native)-[a-f0-9]{12}$/).test(v.engine))||(v.format==='md-sram-base64'&&(/^picodrive-(ejs|native)-[a-f0-9]{12}$/).test(v.engine))||(v.format==='sfc-sram-base64'&&(/^(snes9x-ejs|snes9x2005(?:plus|multitap)?-native)-[a-f0-9]{12}$/).test(v.engine))||((v.format==='ps1-sram-base64'&&/^pcsx-rearmed-native-[a-f0-9]{12}$/.test(v.engine))||(v.format==='gbc-sram-base64'&&/^mgba-native-[a-f0-9]{12}$/.test(v.engine))||(v.format==='wsc-sram-base64'&&/^mednafen-wswan-native-[a-f0-9]{12}$/.test(v.engine))||(v.format==='pce-sram-base64'&&/^mednafen-pce-fast-native-[a-f0-9]{12}$/.test(v.engine))||((v.format==='sms-sram-base64'||v.format==='gg-sram-base64')&&/^picodrive-native-(unknown|[a-f0-9]{12})$/.test(v.engine))))||v.hash!==hash||!(/^[a-f0-9]{64}$/).test(hash)||engine&&v.engine!==engine||!Number.isInteger(v.bytes)||v.bytes<0||v.bytes===0&&!(v.format==='gbc-sram-base64'&&v.rtc)||v.bytes>1048576||typeof v.data!=='string'||v.data.length>1398104||!(/^[a-f0-9]{64}$/).test(v.sha256))throw new Error('游戏内存档身份或大小无效');var raw;try{raw=atob(v.data);}catch(e){throw new Error('游戏内存档编码无效');}var bytes=new Uint8Array(raw.length);for(var i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);if(bytes.length!==v.bytes||sha256(bytes)!==v.sha256)throw new Error('游戏内存档校验失败，原数据已保留');if(v.rtc!==undefined){if(v.format!=='gbc-sram-base64'||typeof v.rtc!=='string'||!Number.isInteger(v.rtcBytes)||v.rtcBytes<1||v.rtcBytes>4096||v.rtc.length>5500)throw Error('时钟存档格式无效');var rtc;try{rtc=atob(v.rtc);}catch(e){throw Error('时钟存档编码无效');}var clock=new Uint8Array(rtc.length);for(var j=0;j<rtc.length;j++)clock[j]=rtc.charCodeAt(j);if(clock.length!==v.rtcBytes||sha256(clock)!==v.rtcSha256)throw Error('时钟存档校验失败');}return bytes;}
 // 平台注册表：新增平台只在这里加一条，标签、连发页、操作说明、卡带识别都从这里取。
 var PLATFORM_ORDER=['nes','arcade','gba','md','sfc','gbc','wsc','pce','sms','gg','sg1k','tg','sgx','ngp','lynx','a2600','a7800','vb','psp','ps1'];
 var ARCADE_LABELS={arcade:'FB Alpha 2012',neogeo:'Neo Geo',cps1:'CPS1',konami:'Konami',pgm:'IGS PGM',cps2:'CPS2',sega:'Sega',irem:'Irem'};
 var PLATFORMS={
  nes:{short:'红白机 FC',label:'FC / NES',family:'nes'},
  arcade:{short:'街机',label:'街机 / ',family:'arcade'},
  gba:{short:'GBA',label:'Game Boy Advance / GBA',family:'handheld'},
  md:{short:'世嘉 MD',label:'Mega Drive / MD',family:'md'},
  psp:{short:'PSP',label:'PlayStation Portable / PSP',family:'psp'},
  ps1:{short:'PS1',label:'PlayStation / PS1',family:'cartridge',
   manual:{buttons:'× / ○ / □ / △',start:'开始 / START',select:'选择 / SELECT',extra:[['肩键','L / R','L1 / R1']],notes:['<p>支持单盘 CHD 和标准数字手柄。</p>']}},
  sfc:{short:'超任 SFC',label:'Super Nintendo / SFC',family:'sfc'},
  gbc:{short:'Game Boy / GBC',label:'Game Boy / Game Boy Color',family:'cartridge',extensions:['gb','gbc'],
   manual:{buttons:'A / B',start:'开始',select:'选择 / SELECT',extra:[],notes:[]}},
  wsc:{short:'WonderSwan / Color',label:'WonderSwan / Color',family:'cartridge',extensions:['ws','wsc'],
   manual:{buttons:'A / B',start:'开始',select:'切换方向',extra:[['Y 方向组','C / V / Q / E','X / Y / L1 / R1']],notes:['<p>SELECT 切换横竖画面与活动方向组；Y 组依次为上、下、左、右。</p>']}},
  pce:{short:'PCE HuCard',label:'PC Engine / HuCard',family:'cartridge',extensions:['pce'],
   manual:{buttons:'I / II',start:'开始 / RUN',select:'选择 / SELECT',extra:[],notes:['<p>仅支持 HuCard 卡带；不支持 PCE CD 和光盘镜像。</p>']}},
  sms:{short:'世嘉 SMS',label:'Master System / SMS',family:'cartridge',extensions:['sms'],
   manual:{buttons:'1 / 2',start:'开始 / START',select:'选择 / SELECT',extra:[],notes:['<p>仅支持 Master System 卡带；不支持扩展槽外设与光枪。</p>']}},
  sg1k:{short:'SG-1000',label:'SG-1000',family:'cartridge',extensions:['sg'],
   manual:{buttons:'1 / 2',start:'开始 / START',select:'无（本机只有 START）',extra:[],notes:['<p>SG-1000 卡带没有 SELECT 键，只有 START；与 Master System 共用同一核心。</p>']}},
  gg:{short:'Game Gear',label:'Game Gear / GG',family:'cartridge',extensions:['gg'],
   manual:{buttons:'1 / 2',start:'开始 / START',select:'选择 / SELECT',extra:[],notes:['<p>仅支持 Game Gear 卡带；不支持 Master Gear 转接器与电视调谐器。</p>']}},
  tg:{short:'TG-16',label:'TurboGrafx-16 / TG-16',family:'cartridge',
   manual:{buttons:'I / II',start:'开始 / RUN',select:'选择 / SELECT',extra:[],notes:['<p>TG-16 与 PC Engine 同为 8 位 HuCard 硬件，共用同一核心；卡带后缀仍是 .pce，按美版区域运行。</p>']}},
  sgx:{short:'SuperGrafx',label:'SuperGrafx / SGX',family:'cartridge',extensions:['sgx'],corePending:true,
   manual:{buttons:'I / II',start:'开始 / RUN',select:'选择 / SELECT',extra:[],notes:['<p>SuperGrafx 目前只做归类展示：对应核心尚未验证，启动会提示暂不支持，不会黑屏。</p>']}},
  ngp:{short:'Neo Geo Pocket',label:'Neo Geo Pocket / Color',family:'cartridge',extensions:['ngp','ngc','ngpc','npc'],
   manual:{buttons:'A / B',start:'开始 / START',select:'选择 / OPTION',extra:[],notes:['<p>仅支持 NGP/NGPC 卡带；NGP 黑白机与 NGPC 共用同一核心。</p>']}},
  lynx:{short:'Atari Lynx',label:'Atari Lynx / LNX',family:'cartridge',extensions:['lnx'],
   manual:{buttons:'A / B',start:'暂停 / PAUSE',select:'选项 1 / 选项 2',extra:[],notes:['<p>仅支持带 LYNX 文件头的 .lnx 卡带；画面可竖可横，默认按卡带方向显示。</p>']}},
  a2600:{short:'Atari 2600',label:'Atari 2600',family:'cartridge',extensions:['a26','a2600'],
   manual:{buttons:'开火',start:'重置 / RESET',select:'游戏选择 / SELECT',extra:[['难度开关','左 / 右','L / R']],notes:['<p>仅支持 .a26 卡带；单键摇杆，SELECT 为游戏选择、START 为重置，L / R 为左右难度开关。</p>']}},
  a7800:{short:'Atari 7800',label:'Atari 7800',family:'cartridge',extensions:['a78','a7800'],
   manual:{buttons:'1 / 2',start:'开始 / START',select:'选择 / SELECT',extra:[],notes:['<p>仅支持 .a78 卡带（可带 128 字节 A78 头）；不支持 2600 兼容模式下的旧卡带，请按 .a26 导入。</p>']}},
  vb:{short:'Virtual Boy',label:'Virtual Boy / VB',family:'cartridge',extensions:['vb','vboy'],
   manual:{buttons:'A / B',start:'开始 / START',select:'选择 / SELECT',extra:[['右侧手柄','L / R','L / R']],notes:['<p>仅支持 .vb 卡带；原机为红黑立体画面，这里按单屏 2D 显示，L / R 对应右侧手柄。</p>']}}
 };
 // 屏幕按键（手机/平板）每平台一份键位画像；dpad 支持 'dpad'|'joystick'|'both'，orientation 供默认朝向参考。
 var TOUCH_PROFILES={
  nes:{dpad:'both',buttons:['A','B','SELECT','START']},
  arcade:{dpad:'both',buttons:['A','B','X','Y','L1','R1','SELECT','START']},
  gba:{dpad:'both',buttons:['A','B','L','R','SELECT','START']},
  md:{dpad:'both',buttons:['A','B','C','START']},
  sfc:{dpad:'both',buttons:['A','B','X','Y','L','R','SELECT','START']},
  gbc:{dpad:'both',buttons:['A','B','SELECT','START']},
  wsc:{dpad:'both',buttons:['A','B','X','Y','START']},
  pce:{dpad:'both',buttons:['I','II','RUN','SELECT']},
  sms:{dpad:'both',buttons:['1','2','START']},
  sg1k:{dpad:'both',buttons:['1','2','START']},
  gg:{dpad:'both',buttons:['1','2','START']},
  tg:{dpad:'both',buttons:['I','II','RUN','SELECT']},
  sgx:{dpad:'both',buttons:['I','II','RUN','SELECT']},
  ngp:{dpad:'both',buttons:['A','B','OPTION','START'],orientation:'auto'},
  ngc:{dpad:'both',buttons:['A','B','OPTION','START'],orientation:'auto'},
  lynx:{dpad:'both',buttons:['A','B','OPTION1','OPTION2','PAUSE'],orientation:'auto'},
  a2600:{dpad:'joystick',buttons:['开火','SELECT','RESET','L','R']},
  a7800:{dpad:'joystick',buttons:['1','2','SELECT','START']},
  vb:{dpad:'both',buttons:['A','B','L','R','SELECT','START'],orientation:'landscape'}
 };
 function touchProfile(system){
  var p=system&&Object.prototype.hasOwnProperty.call(TOUCH_PROFILES,system)?TOUCH_PROFILES[system]:null;
  if(!p)return null;
  return {orientation:p.orientation||'auto',dpad:p.dpad||'both',buttons:p.buttons.slice(0)};
 }
 function platformEntry(system){return system&&Object.prototype.hasOwnProperty.call(PLATFORMS,system)?PLATFORMS[system]:null;}
 function platformLabel(g){if(!g)return '';if(Object.prototype.hasOwnProperty.call(ARCADE_LABELS,g.system))return '街机 / '+ARCADE_LABELS[g.system];var p=platformEntry(g.system);return (p&&p.label)||'FC / NES';}
 function platformShorts(){var out={};PLATFORM_ORDER.forEach(function(id){out[id]=PLATFORMS[id].short;});return out;}
 function platformOrder(){return PLATFORM_ORDER.slice();}
 function cartridgeManual(system){var p=platformEntry(system);return p&&p.family==='cartridge'?p.manual:null;}
 // 只做归类展示、尚未接入原生核心的平台：可以出现在列表和标签页，但启动前要明确提示。
 function corePending(system){var p=platformEntry(system);return !!(p&&p.corePending);}
 function isArcade(g){return !!g&&Object.prototype.hasOwnProperty.call(ARCADE_LABELS,g.system);}
 function isHandheld(g){var p=platformEntry(g&&g.system);return !!p&&p.family==='handheld';}
 function isMd(g){var p=platformEntry(g&&g.system);return !!p&&p.family==='md';}
 function isSfc(g){var p=platformEntry(g&&g.system);return !!p&&p.family==='sfc';}
 function identifyCartridge(bytes,name){
  var ext=String(name||'').toLowerCase().split('.').pop(),n=bytes.length,system=null;
  Object.keys(PLATFORMS).forEach(function(id){var p=PLATFORMS[id];if(!p.pending&&p.extensions&&p.extensions.indexOf(ext)>=0)system=id;});
  if(!system)return null;
  if(system==='gbc'){
   if(n<32768||n>8388608||n%16384||bytes[260]!==206||bytes[261]!==237||bytes[262]!==102||bytes[263]!==102)throw Error('GB/GBC 卡带文件头或大小无效');
   var sum=0;for(var i=308;i<333;i++)sum=(sum-bytes[i]-1)&255;if(sum!==bytes[333])throw Error('GB/GBC 文件头校验失败');
   var code=bytes[328],expected=code<=8?32768*Math.pow(2,code):code===82?1179648:code===83?1310720:code===84?1572864:0;if(n!==expected)throw Error('GB/GBC 卡带大小与文件头不符');
  }else if(system==='wsc'){
   if(n<65536||n>16777216||n%65536||bytes[n-16]!==234)throw Error('WS/WSC 卡带启动头或大小无效');var sum=0;for(var i=0;i<n-2;i++)sum=(sum+bytes[i])&65535;if(sum!==(bytes[n-2]|bytes[n-1]<<8))throw Error('WS/WSC 卡带校验失败');
  }else if(system==='ngp'){
   if(n<0x10000||n>0x400000||n%0x10000)throw Error('NGP/NGPC 卡带大小无效');
   var ngpHead='';for(var q=0;q<26&&q<n;q++)ngpHead+=String.fromCharCode(bytes[q]);
   if(ngpHead.indexOf('SNK')<0)throw Error('NGP/NGPC 卡带文件头无效');
  }else if(system==='lynx'){
   if(n<0x1000||n>0x200000||n%0x40)throw Error('Lynx 卡带大小无效');
   if(bytes[0]!==0x4c||bytes[1]!==0x59||bytes[2]!==0x4e||bytes[3]!==0x58)throw Error('Lynx 卡带缺少 LYNX 文件头');
  }else if(system==='sms'||system==='gg'||system==='sg1k'){
   if(n<0x2000||n>0x80000||n%0x2000)throw Error('SMS/GG/SG-1000 卡带大小无效');
   if(system==='gg'&&n>0x20000)throw Error('GG 卡带体积超出上限');
  }else if(system==='pce'||system==='tg'){var header=n%8192===512?512:0,payload=n-header,reset=bytes[header+8190]|bytes[header+8191]<<8;if(payload<8192||payload>2621440||payload%8192||reset<8192||reset===65535)throw Error('PCE 卡带格式无效，仅支持 HuCard 卡带');}
  else if(system==='a2600'){if(n<2048||n>0x80000||n%2048)throw Error('Atari 2600 卡带大小无效');}
  else if(system==='a7800'){var a78=(n>=128&&bytes[0]===65&&bytes[1]===84&&bytes[2]===65&&bytes[3]===82&&bytes[4]===73&&bytes[5]===55&&bytes[6]===56&&bytes[7]===48&&bytes[8]===48)?128:0,body=n-a78;if(body<4096||body>0x80000||body%4096)throw Error('Atari 7800 卡带大小无效');}
  else if(system==='vb'){if(n<0x10000||n>16777216||n%1024)throw Error('Virtual Boy 卡带大小无效');}
  return system;
 }
 function isCartridge(g){var p=platformEntry(g&&g.system);return !!p&&p.family==='cartridge';}
 function isExternal(g){return isCartridge(g)||isArcade(g)||isHandheld(g)||isMd(g)||isSfc(g);}
 return {homeOrderPriority:function(saved){return (validHomeOrder(saved)?saved:[]).concat(classicHomeOrder);},appendIndex:appendIndex,indexedOrder:indexedOrder,createIndex:createIndex,isDefaultArtwork:isDefaultArtwork,matchArtwork:matchArtwork,identifyCartridge:identifyCartridge,isCartridge:isCartridge,platformLabel:platformLabel,platformShorts:platformShorts,platformOrder:platformOrder,cartridgeManual:cartridgeManual,corePending:corePending,touchProfile:touchProfile,isSfc:isSfc,isMd:isMd,validateBattery:validateBattery,isArcade:isArcade,isHandheld:isHandheld,isExternal:isExternal,normalize:normalize,matches:matches,tokenize:tokenize,matchGame:matchGame,sha256:sha256,validateBackup:validateBackup,resolveHomeOrder:resolveHomeOrder,sortHomeGames:sortHomeGames,moveHomeGame:moveHomeGame,validHomeOrder:validHomeOrder};
}));
