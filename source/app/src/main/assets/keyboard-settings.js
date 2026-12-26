(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.KeyboardInput=factory();}(this,function(){
 'use strict';
 function clone(v){return JSON.parse(JSON.stringify(v));}
 function normalize(key){if(typeof key!=='string')return '';if(key===' ')return 'Space';if(key==='Esc')return 'Escape';return key.length===1?key.toLowerCase():key;}
 function allowed(key){return /^[a-z0-9]$/.test(key)||/^[,./;\[\]\\'`=\-]$/.test(key)||/^(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Enter|Shift|Space|Tab|F([1-9]|1[0-2]))$/.test(key);}
 function defaults(){return {schema:1,players:{1:{0:['z'],1:['x'],2:['Shift'],3:['Enter'],4:['ArrowUp'],5:['ArrowDown'],6:['ArrowLeft'],7:['ArrowRight'],8:['c'],9:['v'],10:['q','b'],11:['e','n']},2:{0:['g'],1:['h'],2:['r'],3:['t'],4:['w'],5:['s'],6:['a'],7:['d'],8:['j'],9:['k'],10:['u'],11:['i']}}};}
 function validate(config){
  if(!config||config.schema!==1||!config.players||Object.keys(config.players).sort().join(',')!=='1,2')throw Error('键盘配置格式无效');
  var used={};[1,2].forEach(function(p){var map=config.players[p];if(!map||Object.keys(map).length!==12)throw Error('键盘配置按键不完整');for(var b=0;b<12;b++){var keys=map[b];if(!Array.isArray(keys)||keys.length<1||keys.length>2)throw Error('键盘按键格式无效');keys.forEach(function(key){if(!allowed(key)||used[key])throw Error('键盘按键无效或重复');used[key]=true;});}});return config;
 }
 function find(config,key){for(var p=1;p<=2;p++)for(var b=0;b<12;b++)if(config.players[p][b].indexOf(key)>=0)return {player:p,button:b};return null;}
 function label(key){return {ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',ArrowRight:'→',Space:'空格',Tab:'Tab',Shift:'Shift',Enter:'Enter'}[key]||(key.length===1?key.toUpperCase():key);}
 function create(c){
  var s=c.state,player=1,draft=null,origin='',capture=null,seen=false,returnPage='settings',last=null;
  function config(){return s.prefs.keyboard||defaults();}
  function available(){return c.native&&c.native.keyboardSnapshot?JSON.parse(c.native.keyboardSnapshot()).length>0:seen;}
  function status(){if(c.native&&c.native.keyboardSnapshot){var list=JSON.parse(c.native.keyboardSnapshot());return list.length?'已连接键盘：'+list.map(function(d){return d.name;}).join('、'):'尚未连接实体键盘';}return seen?'已识别键盘输入 · 浏览器不提供插拔状态':'尚未收到键盘输入，请按任意键识别';}
  function refresh(){var el=document.getElementById('keyboard-status');if(el){el.textContent=status();el.title=el.textContent;}}
  function feedback(){return last?last.text+' · '+(last.down?'按下':'已松开'):'按任意键查看键码';}
  function record(e,down){
   if(['keyboard-map','padtest','controller-map'].indexOf(s.page)<0)return;
   var key=normalize(e.key);if(!down&&(!last||last.key!==key))return;
   var hit=find(s.page==='keyboard-map'&&draft?draft:config(),key),source=typeof e.androidKeyCode==='number'?'安卓键码 '+e.androidKeyCode:'浏览器 '+(e.code||label(key));
   last={key:key,down:down,text:label(key)+' · '+source+' → '+(hit?hit.player+'P '+c.names[hit.button]:'未分配')};
   var el=document.getElementById('keyboard-feedback')||document.getElementById('controller-feedback');if(el&&el.textContent!==feedback()){el.textContent=feedback();el.title=el.textContent;}
  }
  function changed(){return draft&&JSON.stringify(draft)!==origin;}
  function save(){validate(draft);var next=Object.assign({},s.prefs,{keyboard:clone(draft)});return c.store.set('prefs',next).then(function(){s.prefs=next;origin=JSON.stringify(draft);c.release();c.toast('键盘设置已保存');c.render();});}
  function leave(next){if(!changed())return next();c.dialog('保存键盘修改？','<p>这些键位尚未保存。</p>',[{text:'保存',fn:function(){save().then(next).catch(c.error);}},{text:'放弃',fn:function(){draft=null;next();}},{text:'继续编辑',primary:true,fn:c.render}]);}
  function render(){
   var b=c.btn,backLabel={'controller-map':'手柄设置',keymap:'按键设置',padtest:'测试页',playing:'暂停菜单'}[returnPage]||'设置';return c.title('键盘设置',backLabel)+'<main class="keyboard-settings"><section class="cartridge settings-panel"><div class="keyboard-heading"><h3>键盘键位 · '+player+'P</h3><div>'+b('1P','kb-player','1',player===1?'active':'')+b('2P','kb-player','2',player===2?'active':'')+b('刷新设备','kb-refresh')+'</div></div><div class="keyboard-input-status"><p id="keyboard-status" class="keyboard-status" title="'+c.esc(status())+'">'+c.esc(status())+'</p><p id="keyboard-feedback" class="input-feedback" title="'+c.esc(feedback())+'">'+c.esc(feedback())+'</p></div><p class="notice">同一键盘可供两位玩家使用。选择动作后按下新按键；保存后生效。Esc 保留为暂停 / 返回，Backspace 保留为返回。</p><div class="keyboard-binding-grid">'+Object.keys(draft.players[player]).map(function(button){return '<div class="keyboard-binding"><span>'+c.esc(c.names[button])+'</span>'+b(draft.players[player][button].map(label).join(' / '),'kb-bind',button,'','kb-bind:'+button)+'</div>';}).join('')+'</div><div class="keyboard-footer">'+b('保存','kb-save','','primary')+b('恢复全部默认','kb-reset')+b('键盘与连发测试','kb-test')+b('返回','kb-back')+'</div></section></main>';
  }
  function back(){if(capture){capture=null;s.dialog=null;c.render();return true;}if(s.page!=='keyboard-map')return false;leave(function(){draft=null;s.page=returnPage;if(returnPage==='playing')s.paused=true;c.render(returnPage==='controller-map'?'cp-keyboard:':'kb-open:');});return true;}
  function action(name,arg){if(name.indexOf('kb-')!==0)return false;switch(name){
   case'kb-open':if(s.page!=='keyboard-map')returnPage=s.page;player=1;draft=clone(config());origin=JSON.stringify(draft);s.page='keyboard-map';c.render('kb-bind:0');break;
   case'kb-player':player=Number(arg);c.render();break;
   case'kb-refresh':refresh();break;
   case'kb-bind':capture={player:player,button:Number(arg)};c.dialog('请按键盘按键','<p>请按下作为 '+player+'P「'+c.esc(c.names[arg])+'」的新按键。按 Esc 取消。</p>',[{text:'取消',primary:true,fn:function(){capture=null;c.render();}}]);s.dialog.onBack=function(){capture=null;};break;
   case'kb-save':save().catch(c.error);break;
   case'kb-reset':draft=defaults();c.render();break;
   case'kb-test':leave(function(){draft=null;s.page='padtest';c.clearTest();c.render();});break;
   case'kb-back':back();break;
  }return true;}
  function key(e,down){
   seen=true;refresh();record(e,down);if(!capture)return false;
   if(!down||e.repeat)return true;var key=normalize(e.key),cap=capture;
   if(key==='Escape'){capture=null;s.dialog=null;c.render();return true;}
   if(e.ctrlKey||e.altKey||e.metaKey||!allowed(key)){c.toast('此按键保留给系统或界面，请选择其他键');return true;}
   var used=find(draft,key);if(used&&used.player!==cap.player){c.toast('该键已用于 '+used.player+'P「'+c.names[used.button]+'」，请选择其他键');return true;}
   function apply(){if(used&&used.button!==cap.button)draft.players[cap.player][used.button]=draft.players[cap.player][cap.button].slice();draft.players[cap.player][cap.button]=[key];capture=null;s.dialog=null;c.render('kb-bind:'+cap.button);}
   capture=null;s.dialog=null;if(used&&used.button!==cap.button)c.dialog('按键已占用，交换位置？','<p>与 '+cap.player+'P「'+c.esc(c.names[used.button])+'」交换，保存后生效。</p>',[{text:'交换',fn:apply},{text:'取消',primary:true,fn:c.render}],1);else apply();return true;
  }
  return {render:render,action:action,back:back,key:key,status:status,available:available,refresh:refresh,config:config,feedback:feedback};
 }
 return {defaults:defaults,validate:validate,find:find,normalize:normalize,label:label,create:create};
}));
