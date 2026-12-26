(function(root){
 'use strict';
 root.ControllerSettings=function(c){
  var M=root.HallModel,s=c.state,scope='global',player=1,draft=null,origin=null,capture=null,combo=null,macro=null,last=null;
  var codes=[96,97,109,108,19,20,21,22,99,100,102,103,104,105,106,107];
  function cfg(){return s.prefs.controllers||M.defaults();}
  function mapping(){var v=cfg(),hash=scope==='game'&&s.current?s.current.hash:'',m=M.effective(v,hash,player),local=v.games[hash]&&v.games[hash][player];if(scope==='game'&&(!local||local.stickSensitivity===undefined))delete m.stickSensitivity;return m;}
  function sensitivity(){return draft.stickSensitivity||(scope==='game'?M.effective(cfg(),'',player).stickSensitivity:'standard');}
  function devices(){if(c.native&&c.native.controllerSnapshot)return JSON.parse(c.native.controllerSnapshot());var out=[],pads=navigator.getGamepads?navigator.getGamepads():[];for(var i=0;i<pads.length;i++)if(pads[i])out.push({id:i,key:'web:'+pads[i].id,name:pads[i].id,axes:Array.prototype.slice.call(pads[i].axes,0,4)});return out;}
  function effectiveDevices(list){var result=M.assignments(list.map(function(d){return d.key;}),cfg().devices||{},c.native?4:2);list.forEach(function(d){if(typeof d.player==='number')result[d.key]=d.player;});return result;}
  function persist(next){M.validConfig(next);var prefs=Object.assign({},s.prefs,{controllers:next});return c.store.set('prefs',prefs).then(function(){s.prefs=prefs;c.apply();});}
  function dirty(){return draft&&JSON.stringify(draft)!==origin;}
  function leave(next){if(!dirty())return next();c.dialog('保存按键修改？','<p>这些修改尚未保存。</p>',[{text:'保存',fn:function(){save().then(next).catch(c.error);}},{text:'放弃',fn:function(){draft=null;next();}},{text:'继续编辑',primary:true,fn:c.render}]);}
  function open(game){scope=game?'game':'global';player=1;edit();}
  function edit(){draft=mapping();origin=JSON.stringify(draft);s.page='controller-map';c.render('cp-bind:'+targets()[0]);}
  function save(){var next=M.clone(cfg());if(scope==='game'){var h=s.current.hash;if(!next.games[h])next.games[h]={};if(draft.inherit){delete next.games[h][player];if(!Object.keys(next.games[h]).length)delete next.games[h];}else next.games[h][player]=M.clone(draft);}else next.global[player]=M.clone(draft);return persist(next).then(function(){draft=mapping();origin=JSON.stringify(draft);c.toast('按键设置已保存');c.render();});}
  function controls(){return scope==='game'?(c.gameControls?c.gameControls(player):M.gameControls(s.current,null,player)):null;}
  function targets(){var profile=controls();return profile?profile.buttons:[0,1,2,3,4,5,6,7,8,9,10,11];}
  function targetName(i){var profile=controls();return profile?M.controlName(profile,i):name(i);}
  function name(i){return M.names[i]||('按键 '+i);}
  function feedback(){return last?last.text+' · '+(last.down?'按下':'已松开'):'按手柄按钮查看键码';}
  function record(code,down,id,rawLabel){
   if(s.page!=='controller-map'||!down&&(!last||last.id!==id||last.code!==code))return;
   var list=devices(),device=list.filter(function(d){return d.id===id;})[0],assigned=effectiveDevices(list),p=device?assigned[device.key]||0:player,source=codes.indexOf(c.canonical(id,code)),map=p===player?draft:M.effective(cfg(),scope==='game'&&s.current?s.current.hash:'',p),target=map&&map.bindings[source]!==undefined?map.bindings[source]:source;
   if(down)last={id:id,code:code,down:true,text:(p?p+'P':'未分配玩家')+' · '+(rawLabel||'安卓键码 '+code)+' → '+(source<0?'未分配':name(target))};else last.down=false;
   var el=document.getElementById('controller-feedback');if(el){el.textContent=feedback();el.title=el.textContent;}
  }
  function controlsSummary(){
   var profile=controls(),actions=profile.buttons.filter(function(i){return [0,1,8,9,10,11].indexOf(i)>=0;});
   function keys(buttons){var directions=[4,5,6,7].every(function(i){return buttons.indexOf(i)>=0;});return buttons.filter(function(i){return !directions||i<5||i>7;}).map(function(i){return directions&&i===4?'方向键':name(i);}).join('/');}
   if(!profile.reported)return '通用：'+keys(profile.buttons);
   var common=profile.buttons.filter(function(i){return actions.indexOf(i)<0;});
   return '核心：'+(keys(actions)||'无')+(common.length?'　通用：'+keys(common):'');
  }
  function render(){
   var b=c.btn,html=c.title(scope==='game'?'当前游戏手柄设置':'手柄设置',scope==='game'?'暂停菜单':'设置')+'<main class="controller-map-main'+(scope==='global'?' controller-map-global':' controller-map-game')+'"><div class="cartridge settings-panel controller-map-panel">';
    html+='<div class="controller-map-heading"><strong>'+c.esc(scope==='game'?s.current.title+' · '+player+'P':'通用玩家配置 · '+player+'P')+'</strong><div class="controller-map-actions">'+b('1P','cp-player','1',player===1?'active':'')+b('2P','cp-player','2',player===2?'active':'')+(c.native?b('3P','cp-player','3',player===3?'active':'')+b('4P','cp-player','4',player===4?'active':''):'')+b('刷新设备','cp-refresh')+'</div></div>';
    html+='<p class="controller-map-scope">'+(scope==='game'?'默认继承通用配置；仅调整当前游戏、当前玩家的键位。 '+c.esc(controlsSummary()):'设备原有映射仍作为输入基础；保存后作为当前玩家的通用配置。')+'</p><div class="controller-map-layout"><section class="controller-map-inputs" aria-label="游戏输入"><h3>游戏输入</h3><div class="controller-map-grid">';
    html+=targets().map(function(target){var source=target;Object.keys(draft.bindings).forEach(function(k){if(draft.bindings[k]===target)source=Number(k);});return '<div class="controller-input-row"><span>'+c.esc(targetName(target))+'</span>'+b('来源：'+name(source),'cp-bind',String(target))+'</div>';}).join('');
    html+=[16,17].map(function(k){var source=draft.axes[k]===undefined?k-16:draft.axes[k];return '<div class="controller-input-row"><span>方向摇杆 '+(k===16?'X':'Y')+'</span>'+b(['左X','左Y','右X','右Y'][source],'cp-axis',String(k))+'</div>';}).join('');
    html+='<div class="controller-input-row"><span>摇杆灵敏度</span>'+b({low:'低 80%',standard:'标准 65%',high:'高 50%'}[sensitivity()],'cp-sensitivity')+'</div>';
    html+='</div></section><aside class="controller-map-info" aria-label="设备与校准"><div class="controller-feedback-row"><h3>设备与校准</h3><p id="controller-feedback" class="input-feedback" title="'+c.esc(feedback())+'">'+c.esc(feedback())+'</p></div>';
    var list=devices(),assigned=effectiveDevices(list);
    html+=list.length?list.map(function(d){var p=assigned[d.key]||0;return '<div class="controller-device"><strong title="'+c.esc(d.name)+'">'+c.esc(d.name)+'</strong><small>'+(p?'已分配 '+p+'P':'不参与游戏')+'</small><div class="controller-device-actions">'+b('分配玩家','cp-assign',encodeURIComponent(d.key))+b('校准摇杆','cp-calibrate',encodeURIComponent(d.key),'',null,!p)+'</div></div>';}).join(''):'<p class="controller-devices-empty">尚未检测到手柄，请连接后按键或选择刷新设备。</p>';
    if(scope==='game')html+='<p class="game-controls-note">左侧为游戏输出键，“来源”为手柄实际按钮；摇杆用于输出方向键。</p>';
    if(c.keyboardStatus)html+='<div class="controller-device"><strong>键盘</strong><small id="keyboard-status">'+c.esc(c.keyboardStatus())+'</small>'+b('键盘设置','cp-keyboard')+'</div>';
    html+='<p class="controller-devices-note">校准前请先移动摇杆并松开。玩家分配和校准确认后立即生效，按键修改需点击保存。</p></aside></div>';
    if(scope==='game')html+='<section class="controller-map-combos" aria-label="一键组合"><div class="controller-combo-heading"><h3>一键组合</h3>'+b('添加组合','cp-combo')+'</div><div class="controller-combo-list">'+((draft.combos||[]).length?draft.combos.map(function(x,i){return b(name(x.trigger)+' → '+comboLabel(x.outputs)+'（删除）','cp-combo-delete',String(i));}).join(''):'<p>尚未设置组合，选择“添加组合”开始。</p>')+'</div></section>';
    if(scope==='game')html+='<section class="controller-map-combos" aria-label="顺序组合"><div class="controller-combo-heading"><h3>顺序组合</h3>'+b('添加顺序组合','cp-macro')+'</div><div class="controller-combo-list">'+((draft.macros||[]).length?draft.macros.map(function(x,i){return b(macroText(x)+'（删除）','cp-macro-delete',String(i));}).join(''):'<p>尚未设置顺序组合，选择“添加顺序组合”开始。</p>')+'</div></section>';
    html+='<div class="controller-map-actions controller-map-footer">'+b('保存','cp-save','','primary')+b(scope==='game'?'恢复继承':'恢复默认','cp-reset')+b('返回','cp-back')+'</div>';

   return html+'</div></main>';
  }
  function closeCapture(){capture=null;if(c.native&&c.native.setKeyboardCapture)c.native.setKeyboardCapture(false);}
  function startCapture(kind,target){capture={kind:kind,target:target,token:Date.now()};if((kind==='macro'||kind==='macro-key')&&c.native&&c.native.setKeyboardCapture)c.native.setKeyboardCapture(true);var token=capture.token,focus=kind==='combo'?'cp-combo:':kind==='macro'||kind==='macro-key'?'cp-macro':kind==='bind'?'cp-bind:'+target:'cp-bind:'+target;var title=kind==='macro-key'?'请按键盘按键':'请按手柄按钮';var hint=kind==='macro-key'?'请按下作为连招触发键的键盘按键，20 秒后自动取消。':kind==='macro'?'请按下作为连招触发键的手柄按键（任意键都可以），20 秒后自动取消。':'请按下'+(kind==='combo'?'空闲的组合触发键':'作为“'+c.esc(name(target))+'”的按钮')+'，20 秒后自动取消。';c.dialog(title,'<p>'+hint+'</p>',[{text:'取消',primary:true,fn:function(){closeCapture();c.render(focus);}}]);s.dialog.onBack=closeCapture;s.dialog.returnFocus=focus;setTimeout(function(){if(capture&&capture.token===token){closeCapture();s.dialog=null;c.toast('未收到按键，已取消');c.render(focus);}},20000);}
  function key(code,down,id,rawLabel,repeat){record(code,down,id,rawLabel);if(!capture)return false;if(!down||repeat)return true;
   // 手柄返回键(4)通常是取消；但如果这个设备已经把它录成 SELECT（keymaps 4→109），它就该当普通按钮用，
   // 否则电视手柄一按投币键就把映射弹窗关掉。
   if(code===4&&c.canonical(id,code)===4){var focus=s.dialog&&s.dialog.returnFocus;closeCapture();s.dialog=null;c.render(focus);return true;}
   if(capture.kind==='macro-key')return true;
   if(capture.kind==='macro'){closeCapture();s.dialog=null;var devList=devices(),dev=devList.filter(function(d){return d.id===id;})[0],trigger={type:'pad',code:code,descriptor:dev?dev.key:''};if((draft.macros||[]).some(function(x){return x.trigger&&x.trigger.type==='pad'&&x.trigger.code===code;})){c.toast('该按键已被其他组合使用');c.render('cp-macro');return true;}if(!macro){c.render();return true;}macro.trigger=trigger;macroDialog();return true;}
   var source=codes.indexOf(c.canonical(id,code));if(source<0)return true;var cap=capture;closeCapture();s.dialog=null;
   if(cap.kind==='combo'){var system=s.current.system||'nes';if(system==='arcade')system='cps1';if(!M.comboFree(source,draft,system)||draft.combos.some(function(x){return x.trigger===source;})){c.toast('该按钮已用于游戏或菜单，请选择空闲键');c.render();return true;}combo.trigger=source;comboDialog();return true;}
   if(draft.combos.some(function(x){return x.trigger===source;})){c.toast('按钮已用于组合，请先移除组合');c.render();return true;}
   var target=cap.target,other=null;
   for(var k=0;k<16;k++)if(k!==source&&(draft.bindings[k]===undefined?k:draft.bindings[k])===target)other=k;
   function apply(){delete draft.inherit;draft.bindings[source]=target;if(other!==null){delete draft.bindings[other];c.toast('原「'+name(other)+'」已恢复默认');}record(code,true,id,rawLabel);c.render('cp-bind:'+target);}
   apply();return true;
  }
  var COMBO_DIRS=[['4','上'],['5','下'],['6','左'],['7','右'],['4,6','左上'],['4,7','右上'],['5,6','左下'],['5,7','右下']];
  function comboLabel(list){var dirs={4:'上',5:'下',6:'左',7:'右'},seen={},out=[];for(var i=0;i<list.length;i++){var b=list[i];if(b>=4&&b<=7){if(seen[b])continue;var other=null;for(var j=i+1;j<list.length;j++){var c=list[j];if(c>=4&&c<=7&&c!==b&&!seen[c]){other=c;break;}}seen[b]=true;if(other!==null){seen[other]=true;var key=[b,other].sort().join(',');out.push(key==='4,6'?'左上':key==='4,7'?'右上':key==='5,6'?'左下':key==='5,7'?'右下':dirs[b]+dirs[other]);}else out.push(dirs[b]);}else out.push(name(b));}return out.join(' + ');}
  function comboDialog(){var dirHtml=COMBO_DIRS.map(function(pair){var list=pair[0].split(',').map(Number),active=list.every(function(i){return combo.outputs.indexOf(i)>=0;});return c.btn(pair[1],'cp-combo-diag',pair[0],active?'active':'');}).join('');var buttonTargets=targets().filter(function(i){return i<4||i>7;});var body='<p>选择至少两个输出，按住触发键时同时输出；斜向会同时按下对应的两个方向。</p><div class="combo-trigger-row"><strong>触发键</strong>'+c.btn(combo.trigger===null?'请选择触发键':'触发键：'+name(combo.trigger),'cp-combo-trigger','',combo.trigger===null?'primary':'','cp-combo-trigger:')+'</div><div class="combo-direction-row"><strong>方向（含斜向）</strong>'+dirHtml+'</div>'+(buttonTargets.length?'<div class="combo-button-row"><strong>按键</strong>'+buttonTargets.map(function(i){return c.btn(c.esc(targetName(i)),'cp-combo-output',String(i),combo.outputs.indexOf(i)>=0?'active':'');}).join('')+'</div>':'');
   c.dialog('编辑一键组合',body,[{text:'完成',primary:true,fn:function(){if(combo.trigger===null||combo.outputs.length<2){c.toast('请选择触发键和至少两个输出');comboDialog();return;}delete draft.inherit;draft.combos.push({trigger:combo.trigger,outputs:combo.outputs.slice()});combo=null;c.render();}},{text:'取消',fn:function(){combo=null;c.render();}}]);var trigger=typeof document==='undefined'?null:document.querySelector('.modal [data-focus="cp-combo-trigger:"]');if(trigger)trigger.focus();}
  function triggerText(t){if(!t)return '未设置触发键';if(t.type==='key')return '键盘 '+(t.label||('键码 '+t.code));var i=codes.indexOf(t.code);return '手柄 '+(i>=0?name(i):('键码 '+t.code));}
  function stepText(step){var dirs={4:'上',5:'下',6:'左',7:'右'},out=[];step.forEach(function(b){out.push(b>=4&&b<=7?'方向'+dirs[b]:name(b));});return out.join('+');}
  function macroText(m){return triggerText(m.trigger)+' → '+m.steps.length+' 步';}
  function macroDialog(){
   var chips=[['A',0],['B',1],['SELECT',2],['START',3],['方向上',4],['方向下',5],['方向左',6],['方向右',7],['↖ 左上','4,6'],['↗ 右上','4,7'],['↙ 左下','5,6'],['↘ 右下','5,7']];
   var steps=macro.steps.length?macro.steps.map(function(s,i){return (i+1)+'.'+stepText(s);}).join(' → '):'尚未添加步骤';
   var body='<p>顺序输出：按下触发键后依次出招，每步 3 帧（约 50 毫秒）；某一步只有动作键时，会与上一步的方向同时按下，适合必杀指令。</p>'
    +'<p class="combo-steps">步骤：'+c.esc(steps)+'</p>'
    +'<p>已选 '+macro.steps.length+' 步（至少 2 步）</p>'
    +'<div class="combo-direction-row">'+chips.map(function(x){return c.btn(x[0],'cp-macro-step',String(x[1]),'','cp-macro-step:'+x[1]);}).join('')+'</div>'
    +'<div class="combo-trigger-row"><strong>触发键</strong>'+c.btn(macro.trigger&&macro.trigger.type==='pad'?triggerText(macro.trigger):'选择手柄触发键','cp-macro-pad','','','cp-macro-pad:')+c.btn(macro.trigger&&macro.trigger.type==='key'?triggerText(macro.trigger):'选择键盘触发键','cp-macro-key','','','cp-macro-key:')+'</div>'
    +'<p>触发键可以是任意按键；设置后该键在游戏中只触发这条连招，不再输出游戏按键。</p>'
    +'<div class="combo-trigger-row"><strong>编辑</strong>'+c.btn('撤销一步','cp-macro-undo')+c.btn('清空步骤','cp-macro-clear')+'</div>'
    +'<p>输出方式：顺序</p>';
   c.dialog('编辑一键组合',body,[{text:'完成',primary:true,fn:macroDone},{text:'取消',fn:function(){macro=null;c.render();}}]);
   var first=typeof document==='undefined'?null:document.querySelector('.modal [data-focus="cp-macro-step:4"]');if(first)first.focus();
  }
  function macroDone(){
   if(!macro.trigger){c.toast('请先选择触发键');macroDialog();return;}
   if(macro.steps.length<2){c.toast('至少需要两个步骤');macroDialog();return;}
   if((draft.macros||[]).some(function(x){return x.trigger&&x.trigger.type===macro.trigger.type&&x.trigger.code===macro.trigger.code;})){c.toast('该触发键已被其他组合使用');macroDialog();return;}
   delete draft.inherit;draft.macros=(draft.macros||[]).concat([{trigger:macro.trigger,steps:macro.steps.slice(),frames:3,tail:9}]);macro=null;c.render();
  }
  function androidCode(e){
   if(typeof e.androidKeyCode==='number'&&e.androidKeyCode>0)return e.androidKeyCode;
   var k=String(e.key||'');
   if(k.length===1){var ch=k.toUpperCase();if(ch>='A'&&ch<='Z')return 29+ch.charCodeAt(0)-65;if(ch>='0'&&ch<='9')return 7+Number(ch);}
   if(k===' ')return 62;if(k==='Enter')return 66;
   var f=/^F([1-9]|1[0-2])$/.exec(k);if(f)return 130+Number(f[1]);
   var n=typeof e.keyCode==='number'?e.keyCode:0;return n>0&&n<256?n:0;
  }
  function keyboardKey(e,down){
   if(!capture||capture.kind!=='macro-key')return false;
   if(!down||e.repeat)return true;
   var input=root.KeyboardInput,key=input?input.normalize(e.key):String(e.key||''),code=androidCode(e);
   if(key==='Escape'){closeCapture();s.dialog=null;c.render('cp-macro');return true;}
   if(!code){c.toast('这个按键没有可用的键码，请换一个');return true;}
   if((draft.macros||[]).some(function(x){return x.trigger&&x.trigger.type==='key'&&x.trigger.code===code;})){c.toast('该按键已被其他组合使用');return true;}
   if(!macro){closeCapture();s.dialog=null;c.render();return true;}
   macro.trigger={type:'key',code:code,label:input?input.label(key):key};
   closeCapture();s.dialog=null;macroDialog();return true;
  }
  function calibrate(key){var list=devices(),device=list.filter(function(d){return d.key===key;})[0],p=effectiveDevices(list)[key],samples=[],cancelled=false;if(!device||!p)return;
   c.dialog('正在校准摇杆','<p>请松开摇杆，持续采样约两秒。</p>',[{text:'取消',fn:function(){cancelled=true;c.render();}}]);s.dialog.onBack=function(){cancelled=true;};
   function sample(){if(cancelled)return;var row=devices().filter(function(d){return d.key===key;})[0];if(!row||row.axes.length<2){s.dialog=null;c.toast('请先移动摇杆并松开，再重试');c.render();return;}samples.push(row.axes.slice(0,4));if(samples.length<10){setTimeout(sample,200);return;}
    var center=[];for(var i=0;i<row.axes.length&&i<4;i++){var values=samples.map(function(v){return Number(v[i])||0;});if(Math.max.apply(null,values)-Math.min.apply(null,values)>.08){s.dialog=null;c.toast('摇杆未稳定，请松开后重试');c.render();return;}center[i]=values.reduce(function(a,b){return a+b;},0)/values.length;if(Math.abs(center[i])>.75){s.dialog=null;c.toast('摇杆偏移过大，请检查手柄');c.render();return;}}
    c.dialog('保存校准结果？','<p>中心偏移：'+center.map(function(v){return v.toFixed(2);}).join(' / ')+'</p>',[{text:'保存',primary:true,fn:function(){var next=M.clone(cfg());next.calibration[p]={device:key,center:center};persist(next).then(c.render).catch(c.error);}},{text:'取消',fn:c.render}]);
   }sample();
  }
  function action(action,arg){if(action.indexOf('cp-')!==0)return false;switch(action){
   case'cp-open':open(false);break;case'cp-game':open(true);break;case'cp-refresh':c.render();break;
   case'cp-back':back();break;case'cp-player':leave(function(){player=Number(arg);edit();});break;
   case'cp-keyboard':leave(function(){if(!draft){draft=mapping();origin=JSON.stringify(draft);}c.openKeyboard();});break;
   case'cp-bind':startCapture('bind',Number(arg));break;case'cp-save':try{save().catch(c.error);}catch(e){c.error(e);}break;
   case'cp-reset':draft=scope==='game'?M.effective(cfg(),'',player):{bindings:{},combos:[],axes:{}};if(scope==='game'){delete draft.stickSensitivity;draft.inherit=true;}c.render();break;
   case'cp-sensitivity':var levels=['low','standard','high'];delete draft.inherit;draft.stickSensitivity=levels[(levels.indexOf(sensitivity())+1)%levels.length];c.render('cp-sensitivity:');break;
   case'cp-axis':var k=Number(arg),axis=draft.axes[k]===undefined?k-16:draft.axes[k],other=k===16?17:16,otherValue=draft.axes[other]===undefined?other-16:draft.axes[other],next=(axis+1)%4;delete draft.inherit;draft.axes[k]=next;if(otherValue===next)draft.axes[other]=axis;[18,19].forEach(function(key){var occupied=[draft.axes[16]===undefined?0:draft.axes[16],draft.axes[17]===undefined?1:draft.axes[17]],used=key===19?draft.axes[18]:-1;for(var i=0;i<4;i++)if(occupied.indexOf(i)<0&&i!==used){draft.axes[key]=i;break;}});c.render();break;
   case'cp-combo':combo={trigger:null,outputs:[]};comboDialog();break;case'cp-combo-trigger':startCapture('combo');break;case'cp-combo-diag':var diag=String(arg).split(',').map(Number),diagOn=diag.every(function(x){return combo.outputs.indexOf(x)>=0;});diag.forEach(function(x){var di=combo.outputs.indexOf(x);if(diagOn){if(di>=0)combo.outputs.splice(di,1);}else if(di<0)combo.outputs.push(x);});comboDialog();break;case'cp-combo-output':var i=combo.outputs.indexOf(Number(arg));if(i<0)combo.outputs.push(Number(arg));else combo.outputs.splice(i,1);comboDialog();break;
   case'cp-combo-delete':delete draft.inherit;draft.combos.splice(Number(arg),1);c.render();break;
   case'cp-macro':macro={trigger:null,steps:[],frames:3};macroDialog();break;
   case'cp-macro-step':if(macro){macro.steps.push(String(arg).split(',').map(Number));macroDialog();}break;
   case'cp-macro-undo':if(macro){macro.steps.pop();macroDialog();}break;
   case'cp-macro-clear':if(macro){macro.steps=[];macroDialog();}break;
   case'cp-macro-pad':startCapture('macro');break;
   case'cp-macro-key':startCapture('macro-key');break;
   case'cp-macro-delete':delete draft.inherit;if(draft.macros)draft.macros.splice(Number(arg),1);c.render();break;
   case'cp-calibrate':calibrate(decodeURIComponent(arg));break;
   case'cp-assign':var key=decodeURIComponent(arg);c.dialog('分配玩家','<p>占用同一玩家的设备会交换分配；选择不参与可停用该手柄。</p>',(c.native?[1,2,3,4,0]:[1,2,0]).map(function(p){return {text:p?p+'P':'不参与',fn:function(){var next=M.clone(cfg()),current=effectiveDevices(devices()),old=current[key]||0;Object.keys(current).forEach(function(k){next.devices[k]=current[k];if(k!==key&&p>0&&current[k]===p)next.devices[k]=old;});next.devices[key]=p;persist(next).then(c.render).catch(c.error);}};}).concat([{text:'取消',primary:true,fn:c.render}]));break;
  }return true;}
  function back(){if(capture){closeCapture();s.dialog=null;c.render();return true;}if(s.page!=='controller-map')return false;leave(function(){draft=null;s.page=scope==='game'?'playing':'settings';if(scope==='game')s.paused=true;c.render();});return true;}
  return {render:render,action:action,back:back,capture:key,keyboardKey:keyboardKey,config:function(g){var v=cfg();return {effective:{1:M.effective(v,g?g.hash:'',1),2:M.effective(v,g?g.hash:'',2),3:M.effective(v,g?g.hash:'',3),4:M.effective(v,g?g.hash:'',4)},assignments:v.devices||{},calibration:v.calibration||{}};},devices:devices,assignments:effectiveDevices,disconnected:function(){if(capture){closeCapture();s.dialog=null;c.render();c.toast('手柄已断开，修改草稿已保留');}}};
 };
}(this));
