// Configuration and router adapted from childhood-arcade-tt v2-model.js.
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.HallModel=factory();}(this,function(){
 'use strict';
 var names=['A','B','SELECT','START','方向上','方向下','方向左','方向右','X','Y','L1','R1','L2','R2','左摇杆按下','右摇杆按下','左摇杆横轴','左摇杆纵轴','右摇杆横轴','右摇杆纵轴'];
 function clone(v){return JSON.parse(JSON.stringify(v));}
 function object(v){return !!v&&typeof v==='object'&&!Array.isArray(v);}
 function integer(v,min,max){return typeof v==='number'&&isFinite(v)&&Math.floor(v)===v&&v>=min&&v<=max;}
 function defaults(){return {schema:1,theme:'cinema',smooth:false,global:{},games:{},devices:{},calibration:{},menu:{confirm:0,back:1,pause:20},updates:{lastCheck:0,app:null,resources:null},resourceVersion:null};}
 function menu(m){if(!m||!integer(m.confirm,0,20)||!integer(m.back,0,20)||!integer(m.pause,0,20)||(m.confirm>=16&&m.confirm<20)||(m.back>=16&&m.back<20)||(m.pause>=16&&m.pause<20)||m.confirm===m.back||m.confirm===m.pause||m.back===m.pause)throw Error('菜单按键无效或冲突');}
 function validConfig(v){if(!v||v.schema!==1||['classic','gray','dark','light','cinema'].indexOf(v.theme)<0||typeof v.smooth!=='boolean'||!object(v.global)||!object(v.games)||!object(v.menu))throw Error('设置格式无效');['devices','calibration','updates'].forEach(function(k){if(v[k]!==undefined&&!object(v[k]))throw Error('设置分区格式无效：'+k);});if(v.resourceVersion!==undefined&&v.resourceVersion!==null)version(v.resourceVersion);
  function mapping(m,combo){if(!m||typeof m!=='object'||Array.isArray(m))throw Error('按键表格式无效');if(m.bindings!==undefined&&!object(m.bindings))throw Error('按键表格式无效');var outputsSeen={},sources={};Object.keys(m.bindings||{}).forEach(function(k){var b=m.bindings[k];if(!/^(0|[1-9][0-9]*)$/.test(k)||!integer(Number(k),0,15)||!integer(b,0,15)||outputsSeen[b])throw Error('普通按键存在冲突');outputsSeen[b]=true;sources[k]=true;});if(!Array.isArray(m.combos||[]))throw Error('组合格式无效');(m.combos||[]).forEach(function(c){if(!c||Array.isArray(c.seq)&&!Array.isArray(c.outputs))return;if(!combo||!integer(c.trigger,0,15)||!Array.isArray(c.outputs)||c.outputs.length<2||c.outputs.length>12||sources[c.trigger])throw Error('组合触发键存在冲突');var outputs={};c.outputs.forEach(function(b){if(!integer(b,0,11)||outputs[b])throw Error('组合输出无效');outputs[b]=true;});sources[c.trigger]=true;});var axisSeen={};if(m.axes!==undefined&&!object(m.axes))throw Error('轴映射无效');Object.keys(m.axes||{}).forEach(function(k){if(!/^(16|17|18|19)$/.test(k)||!integer(m.axes[k],0,3)||axisSeen[m.axes[k]])throw Error('轴映射冲突');axisSeen[m.axes[k]]=true;});var effectiveAxes={};[16,17,18,19].forEach(function(k){var physical=(m.axes||{})[k]===undefined?k-16:m.axes[k];if(effectiveAxes[physical])throw Error('轴映射冲突');effectiveAxes[physical]=true;});if(m.stickSensitivity!==undefined&&['low','standard','high'].indexOf(m.stickSensitivity)<0)throw Error('摇杆灵敏度无效');if(m.macros!==undefined)macros(m.macros);if(m.menu)menu(m.menu);}
  Object.keys(v.global).forEach(function(p){if(!/^[1-4]$/.test(p))throw Error('玩家无效');mapping(v.global[p],false);});Object.keys(v.games).forEach(function(h){if(!/^[a-f0-9]{64}$/.test(h)||!object(v.games[h]))throw Error('游戏身份无效');Object.keys(v.games[h]).forEach(function(p){if(!/^[1-4]$/.test(p))throw Error('玩家无效');mapping(v.games[h][p],true);});});
  menu(v.menu);var assigned={};Object.keys(v.devices||{}).forEach(function(id){var p=v.devices[id];if(!integer(p,0,4)||(p>0&&assigned[p]))throw Error('玩家分配冲突');if(p>0)assigned[p]=true;});Object.keys(v.calibration||{}).forEach(function(p){var a=v.calibration[p];if(!/^[1-4]$/.test(p)||!a||!Array.isArray(a.center)||a.center.length>16||a.center.some(function(x){return typeof x!=='number'||!isFinite(x)||Math.abs(x)>.75;}))throw Error('校准数据无效');});return v;
 }
 function recoverInputs(prefs){
  var recovered=[],v=prefs.controllers,c=v===undefined?null:Object.assign(defaults(),object(v)?clone(v):{});
  if(c){
   if(v&&v.schema!==undefined&&v.schema!==1)throw Error('手柄设置来自其他版本，请使用对应应用');
   if(!object(v))recovered.push('手柄配置');
   migrate(c);
   ['global','games','devices','calibration'].forEach(function(k){if(!object(c[k])){c[k]={};recovered.push(k);}});
   if(['classic','gray','dark','light','cinema'].indexOf(c.theme)<0){c.theme='cinema';recovered.push('手柄配置格式');}
   if(typeof c.smooth!=='boolean'){c.smooth=false;recovered.push('手柄配置格式');}
   if(!object(c.updates)){c.updates={};recovered.push('手柄配置格式');}
   try{if(c.resourceVersion!==null&&c.resourceVersion!==undefined)version(c.resourceVersion);}catch(e){c.resourceVersion=null;recovered.push('资源版本');}
   try{menu(c.menu);}catch(e){c.menu=defaults().menu;recovered.push('菜单键');}
   var check=function(section,key,value){var probe=defaults();probe[section][key]=value;validConfig(probe);};
   ['global','games','calibration'].forEach(function(section){Object.keys(c[section]).forEach(function(k){
    if(section==='games'&&/^[a-f0-9]{64}$/.test(k)&&object(c.games[k])){
     Object.keys(c.games[k]).forEach(function(p){try{var probe=defaults();probe.games[k]={};probe.games[k][p]=c.games[k][p];validConfig(probe);}catch(e){delete c.games[k][p];recovered.push('游戏按键 '+p+'P');}});
    }else try{check(section,k,c[section][k]);}catch(e){delete c[section][k];recovered.push(section+':'+k);}
   });});
   var used={};Object.keys(c.devices).forEach(function(k){var p=c.devices[k];if(!integer(p,0,4)||(p&&used[p])){delete c.devices[k];recovered.push('玩家分配');}else if(p)used[p]=true;});
   validConfig(c);
  }
  var maps=prefs.keymaps===undefined?{}:object(prefs.keymaps)?clone(prefs.keymaps):{},targets=[19,20,21,22,96,97,99,100,102,103,104,105,106,107,108,109];
  if(prefs.keymaps!==undefined&&!object(prefs.keymaps))recovered.push('设备按键');
  Object.keys(maps).forEach(function(id){if(!object(maps[id])){delete maps[id];recovered.push('设备按键');return;}Object.keys(maps[id]).forEach(function(k){if(!/^(0|[1-9][0-9]*)$/.test(k)||!integer(Number(k),0,65535)||targets.indexOf(maps[id][k])<0){delete maps[id][k];recovered.push('设备按钮');}});});
  return {controllers:c,keymaps:maps,recovered:recovered};
 }
 function effective(config,hash,player){var g=config.games[hash],global=config.global[player]||{},m=clone(g&&g[player]||global);m.bindings=m.bindings||{};m.combos=m.combos||[];m.axes=m.axes||{};m.menu=m.menu||clone(config.menu);m.stickSensitivity=m.stickSensitivity||global.stickSensitivity||'standard';return m;}
 var LEGACY_CODES=[96,97,109,108,19,20,21,22,99,100,102,103,104,105,106,107];
 function legacyKeyCode(name){if(!name)return 0;var s=String(name),ch;if(s.length===1){ch=s.toUpperCase();if(ch>='A'&&ch<='Z')return 29+ch.charCodeAt(0)-65;if(ch>='0'&&ch<='9')return 7+Number(ch);}var map={ArrowUp:19,ArrowDown:20,ArrowLeft:21,ArrowRight:22,Enter:66,Backspace:67,Escape:111,' ':62,Space:62,Tab:61,Shift:59,Control:113,Alt:57};return map[s]||0;}
 // 4.0 及更早版本把顺序输出存在 combos[].seq 里：读入时折成 macros，避免升级后连招静默消失。
 function migrate(config){
  if(!config)return config;
  var maps=[config.global||{}];
  Object.keys(config.games||{}).forEach(function(h){maps.push(config.games[h]||{});});
  maps.forEach(function(group){
   Object.keys(group).forEach(function(p){
    var m=group[p];if(!m||!Array.isArray(m.combos)||!m.combos.length)return;
    var keep=[],added=[];
    m.combos.forEach(function(x){
     if(!x||!Array.isArray(x.seq)||!x.seq.length||Array.isArray(x.outputs)&&x.outputs.length){keep.push(x);return;}
     var code=0,label=null,type='pad';
     if(Array.isArray(x.keys)&&x.keys.length){type='key';label=x.keys[0];}
     if(x.kc!==undefined&&x.kc!==null){type='key';code=Number(x.kc)||0;}
     else if(type==='key')code=legacyKeyCode(label);
     else{var idx=Number(x.btn!==undefined?x.btn:x.trigger);if(idx>=0&&idx<LEGACY_CODES.length)code=LEGACY_CODES[idx];}
     if(!code){keep.push(x);return;}
     added.push({trigger:{type:type,code:code,label:label},steps:x.seq.slice(0,24),frames:3,tail:9});
    });
    if(added.length){m.combos=keep;m.macros=(m.macros||[]).concat(added);}
   });
  });
  return config;
 }
 function axis(v,center){v=typeof v==='number'&&isFinite(v)?v:0;center=center||0;return Math.max(-1,Math.min(1,(v-center)/(v>=center?1-center:1+center)));}
 function stickThreshold(sensitivity,held){if(sensitivity==='low')return held ? .75 : .80;if(sensitivity==='high')return held ? .45 : .50;return held ? .60 : .65;}
 function assignments(ids,config,maxPlayers){maxPlayers=maxPlayers||2;var out={},used={};ids.forEach(function(id){if(config[id]!==undefined){out[id]=config[id];if(out[id]>0)used[out[id]]=true;}});ids.forEach(function(id){if(out[id]===undefined){out[id]=0;for(var p=1;p<=maxPlayers;p++)if(!used[p]){out[id]=p;break;}if(out[id]>0)used[out[id]]=true;}});return out;}
 function outputs(system){if(system==='gbc'||system==='pce')return [0,1,2,3,4,5,6,7];if(system==='wsc')return [0,1,2,3,4,5,6,7,8,9,10,11];if(system==='sms'||system==='gg'||system==='sg1k')return [0,1,3];if(system==='tg'||system==='sgx')return [0,1,2,3];if(system==='a2600')return [0,2,3,10,11];if(system==='a7800')return [0,1,2,3];if(system==='vb')return [0,1,2,3,10,11];return system==='nes'?[0,1,2,3,4,5,6,7]:system==='gba'?[0,1,2,3,4,5,6,7,10,11]:system==='sfc'||system==='md'||system==='cps1'||system==='cps2'?[0,1,2,3,4,5,6,7,8,9,10,11]:[0,1,2,3,4,5,6,7,8,9];}
 function gameControls(game,report,player){
  var system=game&&game.system||'nes',buttons=[],labels={};player=player||1;
  if(game&&report&&report.hash===game.hash&&Array.isArray(report.buttons))report.buttons.forEach(function(entry){
   if(entry.player!==player||!integer(entry.button,0,11)||typeof entry.description!=='string'||!entry.description.trim())return;
   if(buttons.indexOf(entry.button)<0)buttons.push(entry.button);labels[entry.button]=entry.description.trim().slice(0,100);
  });
  var reported=buttons.length>0;
  if(!reported&&['gbc','wsc','pce','sms','gg','sg1k','tg','sgx','a2600','a7800','vb'].indexOf(system)>=0){buttons=outputs(system);if(system==='wsc')labels={2:'旋转画面 / 方向组',8:'Y 方向上',9:'Y 方向下',10:'Y 方向左',11:'Y 方向右'};if(system==='pce')labels={0:'I',1:'II',2:'SELECT',3:'RUN'};if(system==='sms'||system==='gg'||system==='sg1k')labels={0:'1',1:'2',3:'START'};if(system==='tg'||system==='sgx')labels={0:'I',1:'II',2:'SELECT',3:'RUN'};if(system==='a2600')labels={0:'开火',2:'SELECT',3:'RESET',10:'L（左难度）',11:'R（右难度）'};if(system==='a7800')labels={0:'1',1:'2',2:'SELECT',3:'START'};if(system==='vb')labels={0:'A',1:'B',2:'SELECT',3:'START',10:'L',11:'R'};}
  else if(!reported)buttons=system==='nes'?[0,1,2,3,4,5,6,7]:system==='gba'?[0,1,2,3,4,5,6,7,10,11]:system==='md'?[0,1,3,4,5,6,7,8,9,10,11]:[0,1,2,3,4,5,6,7,8,9,10,11];
  buttons.sort(function(a,b){return a-b;});
  return {buttons:buttons,labels:labels,reported:reported,player:player,system:system};
 }
 function controlName(profile,button){var name=names[button]||('按键 '+button),label=profile.labels[button];return label&&label.toLowerCase()!==name.toLowerCase()?name+' · '+label:name;}
 function controlsText(profile){
  var actions=profile.buttons.filter(function(button){return [0,1,8,9,10,11].indexOf(button)>=0;}),other=profile.buttons.filter(function(button){return actions.indexOf(button)<0;});
  function label(button){return controlName(profile,button);}
  return profile.reported?'当前游戏动作键（核心上报，'+actions.length+' 个）：'+(actions.map(label).join(' / ')||'无')+(other.length?'；其他输入：'+other.map(label).join(' / '):''):'平台通用键位，以游戏支持为准：'+profile.buttons.map(label).join(' / ');
 }
 function turboControls(profile){
  var codes=[96,97,109,108,19,20,21,22,99,100,102,103];
  var buttons=profile.buttons.filter(function(b){return [0,1,8,9,10,11].indexOf(b)>=0;});
  if(profile.system==='nes'){if(buttons.indexOf(1)>=0)buttons.push(8);if(buttons.indexOf(0)>=0)buttons.push(9);}
  return buttons.map(function(b){return {code:codes[b],label:profile.system==='nes'&&b===8?'X（B 连发）':profile.system==='nes'&&b===9?'Y（A 连发）':controlName(profile,b)};});
 }
 function comboFree(trigger,m,system){if(!integer(trigger,0,15)||m.bindings[trigger]!==undefined)return false;var mm=m.menu||{};if(trigger===mm.pause||trigger===mm.confirm||trigger===mm.back)return false;return outputs(system).indexOf(trigger)<0;}
 // 顺序组合的触发键与游戏输出解耦：任意键码都能当触发键，只要求组合之间不重复。
 function macros(list){
  if(!Array.isArray(list)||list.length>12)throw Error('顺序组合格式无效');
  var used={};
  list.forEach(function(m){
   if(!m||typeof m!=='object')throw Error('顺序组合格式无效');
   var t=m.trigger;
   if(!t||(t.type!=='pad'&&t.type!=='key')||!integer(t.code,0,1000))throw Error('顺序组合触发键无效');
   var key=t.type+':'+t.code;
   if(used[key])throw Error('顺序组合触发键重复');
   used[key]=true;
   if(!Array.isArray(m.steps)||m.steps.length<2||m.steps.length>24)throw Error('顺序组合步骤数量无效');
   m.steps.forEach(function(step){
    if(!Array.isArray(step)||step.length<1||step.length>2)throw Error('顺序组合步骤无效');
    var seen={};
    step.forEach(function(b){if(!integer(b,0,11)||seen[b])throw Error('顺序组合步骤无效');seen[b]=true;});
    if((seen[4]&&seen[5])||(seen[6]&&seen[7]))throw Error('顺序组合不能同时按下相反方向');
   });
   if(m.frames!==undefined&&!integer(m.frames,1,10))throw Error('顺序组合帧数无效');
  });
  return list;
 }
 function Router(send){this.send=send;this.sources={};this.held={};}
 Router.prototype.release=function(){var self=this;Object.keys(this.held).forEach(function(k){var a=k.split(':');self.send(Number(a[0]),Number(a[1]),false);});this.sources={};this.held={};};
 Router.prototype.releaseSource=function(prefix){var self=this;Object.keys(this.sources).forEach(function(k){var first=k.indexOf(':'),second=k.indexOf(':',first+1),identity=k.slice(second+1);if(identity.indexOf(prefix)===0)self.input(Number(k.slice(0,first)),Number(k.slice(first+1,second)),false,{},identity);});};
 Router.prototype.input=function(player,source,down,mapping,identity){var key=player+':'+source+':'+(identity||'default');if(!down){var previous=this.sources[key];if(!previous)return;delete this.sources[key];for(var i=0;i<previous.length;i++){var id=player+':'+previous[i];if(--this.held[id]===0){delete this.held[id];this.send(player,previous[i],false);}}return;}if(this.sources[key])return;
  var outputs=null;(mapping.combos||[]).forEach(function(c){if(c.trigger===source)outputs=c.outputs.slice();});if(!outputs){var b=mapping.bindings&&mapping.bindings[source];outputs=[b===undefined?source:b];}this.sources[key]=outputs;for(var j=0;j<outputs.length;j++){var k=player+':'+outputs[j];if(!this.held[k]){this.held[k]=0;this.send(player,outputs[j],true);}this.held[k]++;}
 };
 function version(v){if(typeof v!=='string'||!/^\d+\.\d+\.\d+$/.test(v))throw Error('版本号格式无效');var parts=v.split('.').map(Number);if(v.length>32||parts.some(function(n){return !integer(n,0,2147483647);}))throw Error('版本号超出有效范围');return parts;}
 function compare(a,b){var x=version(a),y=version(b);for(var i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i]?1:-1;return 0;}
 function release(v,kind,current,api){if(!v||v.schema!==1||v.kind!==kind||v.channel!=='stable')throw Error('更新清单格式或渠道不匹配');version(v.version);if(!integer(v.minApi,21,100)||typeof v.url!=='string'||!/^https:\/\//.test(v.url)||!/^[a-f0-9]{64}$/.test(v.sha256)||!integer(v.bytes,1,2147483647)||!Array.isArray(v.changes)||v.changes.some(function(s){return typeof s!=='string'||s.length>500;}))throw Error('更新清单字段无效');return {release:clone(v),compatible:api>=v.minApi,available:compare(v.version,current)>0&&api>=v.minApi};}
 function safePath(s){return typeof s==='string'&&/^[a-zA-Z0-9_./-]{1,180}$/.test(s)&&s[0]!=='/'&&s.indexOf('\\')<0&&!s.split('/').some(function(x){return !x||x==='.'||x==='..';});}
 function pack(manifest,current,installed){if(!manifest||manifest.schema!==1||manifest.kind!=='game-resources'||!Array.isArray(manifest.games)||!Array.isArray(manifest.files)||manifest.games.length<1||manifest.files.length<1||manifest.games.length>1000||manifest.files.length>5000)throw Error('不是有效的游戏资源包');version(manifest.version);if(compare(current,manifest.minHallVersion)<0)throw Error('请先更新游戏大厅');var paths={},hashes={},ids={},bytes=0,duplicates=0,resourceLimit=8*1024*1024*1024-1;
  manifest.files.forEach(function(f){if(!safePath(f.path)||paths[f.path]||!integer(f.bytes,1,resourceLimit)||!/^[a-f0-9]{64}$/.test(f.sha256)||bytes>resourceLimit-f.bytes)throw Error('文件路径、大小或校验无效或超过8GiB安全上限');paths[f.path]=f;bytes+=f.bytes;});
  manifest.games.forEach(function(g){if(!g||!/^[a-z0-9-]{1,100}$/.test(g.id)||ids[g.id]||!paths[g.path]||paths[g.path].sha256!==g.hash||paths[g.path].bytes!==g.bytes||hashes[g.hash]||typeof g.title!=='string'||!g.title.length||g.title.length>100||['nes','gba','md','sfc','gbc','wsc','pce','neogeo','cps1','cps2','konami','pgm','sega','irem'].indexOf(g.system)<0)throw Error('游戏目录与文件不匹配');if(g.system!=='nes'&&(typeof g.engineId!=='string'||!/^[a-z0-9-]{1,100}$/.test(g.engineId)||!/^[a-f0-9]{64}$/.test(g.coreHash)))throw Error('缺少匹配的模拟核心标识');if(g.system!=='nes'&&!(installed||[]).some(function(x){return x.engineId===g.engineId&&x.coreHash===g.coreHash;}))throw Error('模拟核心不匹配，请先更新游戏大厅');if(g.bios){var sibling=g.path.slice(0,g.path.lastIndexOf('/')+1)+g.bios;if(!safePath(g.bios)||g.bios.indexOf('/')>=0||!paths[sibling]||paths[sibling].sha256!==g.biosHash)throw Error('缺少配套BIOS或校验不匹配');}if(g.dependencies&&!Array.isArray(g.dependencies))throw Error('依赖清单格式无效');['version','aliases','genre','players','group','art'].forEach(function(k){if(g[k]!==undefined&&(typeof g[k]!=='string'||g[k].length>500))throw Error('游戏资料字段无效');});if(g.art&&!safePath(g.art))throw Error('封面路径无效');if((installed||[]).some(function(x){return x.id===g.id&&x.hash!==g.hash;}))throw Error('版本标识冲突，请保留不同版本的独立标识');ids[g.id]=true;hashes[g.hash]=true;if((installed||[]).some(function(x){return x.hash===g.hash;}))duplicates++;(g.dependencies||[]).forEach(function(path){if(!paths[path])throw Error('缺少配套依赖：'+path);});});return {games:manifest.games.length,duplicates:duplicates,added:manifest.games.length-duplicates,bytes:bytes,requiredBytes:bytes*2+10485760};
 }
 function axisTargets(mapping,physical){var result=[];[16,17].forEach(function(logical){if(((mapping.axes||{})[logical]===undefined?logical-16:mapping.axes[logical])===physical)result=result.concat(logical===16?[6,7]:[4,5]);});return result;}
 return {recoverInputs:recoverInputs,migrate:migrate,axisTargets:axisTargets,order:[4,5,6,7,16,17,18,19,0,1,8,9,10,11,12,13,14,15,3,2],names:names,defaults:defaults,validConfig:validConfig,effective:effective,axis:axis,stickThreshold:stickThreshold,assignments:assignments,outputs:outputs,gameControls:gameControls,controlName:controlName,controlsText:controlsText,turboControls:turboControls,comboFree:comboFree,Router:Router,compare:compare,release:release,safePath:safePath,pack:pack,clone:clone};
}));
