(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.ScreenControls=factory();}(this,function(){
 'use strict';
 var SIZES=[60,70,85,100,115,130,150,180],DIRECTIONS=['joystick','dpad','both'];
 // 横竖屏各存一份：竖屏调好不会带偏横屏，反之亦然
 function orient(){var w=typeof window!=='undefined'&&window.innerWidth||0,h=typeof window!=='undefined'&&window.innerHeight||0;return w>h?'land':'port';}
 function slot(value,size,direction){value=value||{};var s=Number(value.size);return {size:SIZES.indexOf(s)>=0?s:size,direction:DIRECTIONS.indexOf(value.direction)>=0?value.direction:direction};}
 function current(p){var o=orient();if(p&&p[o]&&SIZES.indexOf(Number(p[o].size))>=0)return p[o];return {size:p&&SIZES.indexOf(Number(p.size))>=0?Number(p.size):100,direction:p&&DIRECTIONS.indexOf(p.direction)>=0?p.direction:'joystick'};}
 function normalize(value){value=value||{};if(value.schema!==undefined&&value.schema!==1)value={};var raw=Number(value.size),size=SIZES.indexOf(raw)>=0?raw:100,direction=DIRECTIONS.indexOf(value.direction)>=0?value.direction:'joystick';return {schema:1,mode:['auto','always','off'].indexOf(value.mode)>=0?value.mode:'auto',accepted:value.accepted===true,direction:direction,size:size,land:slot(value.land,size,direction),port:slot(value.port,size,direction),opacity:[35,55,75].indexOf(value.opacity)>=0?value.opacity:55};}
 function needPrompt(prefs,caps,declined){return prefs.mode==='auto'&&!prefs.accepted&&!declined&&caps.touchSupported&&!caps.televisionMode&&!caps.player1Gamepad&&caps.keyboardState!=='present';}
 function choose(prefs,caps,manual){return prefs.mode!=='off'&&(caps.touchSupported||manual)&&(prefs.mode==='always'||prefs.accepted&&!caps.player1Gamepad&&caps.keyboardState!=='present');}
 function layout(profile,width,height,size,direction){
  var system=profile.system||'nes',reported=profile.reported&&profile.buttons||[],base=system==='ps1'?[9,8,1,0,10,11]:system==='gbc'||system==='pce'?[1,0]:system==='wsc'?[8,9,10,11,1,0]:system==='nes'?[9,8,1,0]:system==='gba'?[10,11,1,0]:system==='a2600'?[0,10,11]:system==='a7800'?[0,1]:system==='vb'?[10,11,1,0]:[10,9,11,8,1,0];
  var actions=profile.reported?base.filter(function(b){return reported.indexOf(b)>=0||(system==='nes'&&(b===8||b===9));}):base;
  if(!actions.length)actions=base;
  var unit=Math.max(48,Math.min(60*size/100,(height-78)/3,(width-32)/9)),gap=unit*.16,edge=12;
  var labels={0:'A',1:'B',8:'X',9:'Y',10:'L',11:'R'};
  if(system==='md')labels={0:'B',1:'A',8:'C',9:'Y',10:'X',11:'Z'};
  if(system==='sfc')labels={0:'B',1:'A',8:'Y',9:'X',10:'L',11:'R'};
  if(system==='wsc')labels={0:'A',1:'B',8:'Y↑',9:'Y↓',10:'Y←',11:'Y→'};if(system==='pce')labels={0:'I',1:'II'};
  if(system==='sms'||system==='gg'||system==='sg1k')labels={0:'1',1:'2',3:'START'};
  if(system==='tg'||system==='sgx')labels={0:'I',1:'II',2:'SELECT',3:'RUN'};
  if(system==='a2600')labels={0:'开火',2:'SELECT',3:'RESET',10:'L',11:'R'};if(system==='a7800')labels={0:'1',1:'2',2:'SELECT',3:'START'};if(system==='vb')labels={0:'A',1:'B',10:'L',11:'R'};
  if(['nes','gba','md','sfc','gbc','wsc','pce','sms','gg','sg1k','tg','sgx','a2600','a7800','vb'].indexOf(system)<0)labels={0:'1',1:'2',8:'3',9:'4',10:'5',11:'6'};
  if(system==='ps1')labels={0:'×',1:'○',8:'□',9:'△',10:'L1',11:'R1'};
  var columns=actions.length===4?2:actions.length<=2?2:3,rows=Math.ceil(actions.length/columns),rightWidth=columns*unit+(columns-1)*gap;
  var rightLeft=width-edge-rightWidth,rightTop=height-edge-(actions.length===4?3*unit+2*gap:rows*unit+(rows-1)*gap),items=[];
  actions.forEach(function(b,i){var desc=profile.labels&&profile.labels[b],label=desc&&desc.length<=8?desc:labels[b],rx=rightLeft+(i%columns)*(unit+gap),ry=rightTop+Math.floor(i/columns)*(unit+gap);
   if(actions.length===4){var middleY=rightTop+unit+gap;rx=i===0||i===3?rightLeft+(rightWidth-unit)/2:(i===1?rightLeft:rightLeft+unit+gap);ry=i===0?rightTop:i===3?middleY+unit+gap:middleY;}
   items.push({button:b,label:label,turboLabel:system==='nes'&&b===9?'Y（A 连发 · 连续小跳）':system==='nes'&&b===8?'X（B 连发）':'',turbo:system==='nes'&&(b===8||b===9),x:rx,y:ry,w:unit,h:unit});
  });
  // 摇杆与十字键都占一个方形足迹；两者同显时并排，宽度不够就一起缩小
  var count=direction==='both'?2:1,leftLimit=rightLeft-edge-16,maxD=(leftLimit-(count-1)*10)/count;
  var d=Math.max(88,Math.min(unit*2.65,maxD)),x=edge,y=Math.max(64,height-edge-d),directions=[];
  function place(style,left){if(style==='joystick'){directions.push({style:'joystick',x:left,y:y,w:d,h:d});return;}
   var cell=d/3,keys=[];
   keys.push({button:4,label:'↑',x:left+cell,y:y,w:cell,h:cell});
   keys.push({button:6,label:'←',x:left,y:y+cell,w:cell,h:cell});
   keys.push({button:7,label:'→',x:left+2*cell,y:y+cell,w:cell,h:cell});
   keys.push({button:5,label:'↓',x:left+cell,y:y+2*cell,w:cell,h:cell});
   directions.push({style:'dpad',x:left,y:y,w:d,h:d,keys:keys});}
  if(direction==='dpad')place('dpad',x);
  else if(direction==='both'){place('joystick',x);place('dpad',x+d+10);}
  else place('joystick',x);
  var specialW=Math.min(76,Math.max(48,(d-8)/2)),specialY=edge,cx=x+d/2;
  items.push({button:2,label:system==='md'?'MODE':system==='wsc'?'旋转':['nes','gba','sfc','gbc','pce','a2600','a7800','vb','ps1'].indexOf(system)>=0?'SELECT':'投币',x:cx-specialW-4,y:specialY,w:specialW,h:48});
  items.push({button:3,label:system==='pce'?'RUN':system==='a2600'?'RESET':'START',x:cx+4,y:specialY,w:specialW,h:48});
  return {width:width,height:height,dpad:{x:x,y:y,w:d,h:d},directions:directions,items:items};
 }
 function inside(r,x,y){return x>=r.x&&x<r.x+r.w&&y>=r.y&&y<r.y+r.h;}
 function circleInside(r,x,y){var dx=x-(r.x+r.w/2),dy=y-(r.y+r.h/2),radius=r.w/2;return dx*dx+dy*dy<=radius*radius;}
 function joystickDirection(d,x,y){var cx=d.x+d.w/2,cy=d.y+d.h/2,dx=x-cx,dy=y-cy,r=d.w/2,dist=Math.sqrt(dx*dx+dy*dy);if(dist<r*.2)return [];if(dist>r){dx*=r/dist;dy*=r/dist;}var s=Math.round(Math.atan2(dy,dx)/(Math.PI/4)),out=[];if(s===0)out.push(7);else if(s===1)out.push(5,7);else if(s===2)out.push(5);else if(s===3)out.push(5,6);else if(s===4||s===-4)out.push(6);else if(s===-3)out.push(4,6);else if(s===-2)out.push(4);else if(s===-1)out.push(4,7);return out;}
 function hit(model,x,y,direction){
  var i,r,out=[],areas=model.directions||[];
  if(direction){
   // 摇杆手指拖到区域外也要按最近边缘算方向，所以这里不做包含判断
   for(i=0;i<areas.length;i++){r=areas[i];if(r.style==='joystick')return joystickDirection(r,x,y);}
   return [];
  }
  for(i=0;i<areas.length;i++){r=areas[i];if(r.style!=='dpad'||!r.keys)continue;for(var k=0;k<r.keys.length;k++)if(inside(r.keys[k],x,y))out.push(r.keys[k].button);}
  for(i=0;i<model.items.length;i++)if(inside(model.items[i],x,y))out.push(model.items[i].button);
  return out;
 }
 function create(c){
  var prefs=function(){return normalize(c.state.prefs.screenControls);},declined=false,selected=false,manual=false,seenKeyboard=false,lastP1=null,origin=null,layer=null,model=null,pointers={},directionId=null,signature='',revision=0,nativeKey='',nativeFailure=false;
  function capabilities(){
   if(c.native&&c.native.inputCapabilities)try{return JSON.parse(c.native.inputCapabilities());}catch(e){}
   var pads=[],p1=false,p2=false;try{var ps=navigator.getGamepads?navigator.getGamepads():[],ids=[];for(var i=0;i<ps.length;i++)if(ps[i]&&ps[i].connected!==false){pads.push(ps[i]);ids.push('web:'+ps[i].id);}var assigned=c.assignments(ids);pads.forEach(function(p){if(assigned['web:'+p.id]===1)p1=true;if(assigned['web:'+p.id]===2)p2=true;});}catch(e){}
   return {touchSupported:!!(navigator.maxTouchPoints>0||'ontouchstart' in window),multiTouchSupported:navigator.maxTouchPoints>1,televisionMode:false,player1Gamepad:p1,player2Gamepad:p2,keyboardState:seenKeyboard?'present':'unknown'};
  }
  function save(){return c.store.set('prefs',c.state.prefs).catch(function(){c.toast('本次生效，屏幕按键设置未保存');});}
  function set(name,value){var p=prefs(),box=p[orient()];
   if(name==='size'&&SIZES.indexOf(Number(value))>=0)box.size=p.size=Number(value);
   else if(name==='direction'&&DIRECTIONS.indexOf(value)>=0)box.direction=p.direction=value;
   else if(name!=='size'&&name!=='direction'){p[name]=value;if(name==='mode'&&value!=='off'){p.accepted=true;manual=true;}}
   c.state.prefs.screenControls=normalize(p);selected=choose(prefs(),capabilities(),manual);signature='';nativeFailure=false;save();}
  function beforeStart(slot,run){
   var cap=capabilities(),p=prefs();lastP1=cap.player1Gamepad;selected=choose(p,cap,manual);nativeFailure=false;
   if(!needPrompt(p,cap,declined))return false;
   var current=c.state.current,focus=c.focusedKey(),used=false;
   function next(enable){if(used||c.state.current!==current)return;used=true;if(enable){set('accepted',true);selected=true;}else declined=true;run(slot);}
   c.dialog('使用屏幕按键游玩？','<p>'+(c.native?'未检测到可用的手柄或实体键盘，可以开启屏幕按键操作游戏。':'可使用屏幕按键游玩，也可以连接手柄或使用键盘。')+'</p>'+(!cap.multiTouchSupported?'<p class="notice">当前设备未确认多点触摸能力，同时移动和动作可能受限。</p>':''),[{text:'开启屏幕按键',primary:true,fn:function(){next(true);}},{text:'暂不开启',fn:function(){next(false);}}]);
   c.state.dialog.onBack=function(){used=true;};c.state.dialog.returnFocus=focus;return true;
  }
  function clear(){Object.keys(pointers).forEach(function(id){releasePointer(id);});pointers={};directionId=null;c.router.releaseSource('touch:');}
  function releasePointer(id){var p=pointers[id];if(!p)return;p.buttons.forEach(function(b){c.router.input(1,b,false,{},'touch:'+id);});if(directionId===String(id))directionId=null;delete pointers[id];}
  function joystickArea(x,y){var areas=model&&model.directions||[];for(var i=0;i<areas.length;i++)if(areas[i].style==='joystick'&&circleInside(areas[i],x,y))return true;return false;}
  function update(id,x,y,start){
   id=String(id);var p=pointers[id];if(start){var direction=joystickArea(x,y);if(direction&&directionId!==null)return false;if(!direction&&!hit(model,x,y,false).length)return false;p=pointers[id]={direction:direction,buttons:[]};if(direction)directionId=id;}
   if(!p)return false;p.x=x;p.y=y;var next=hit(model,x,y,p.direction);p.buttons.forEach(function(b){if(next.indexOf(b)<0)c.router.input(1,b,false,{},'touch:'+id);});next.forEach(function(b){if(p.buttons.indexOf(b)<0)c.router.input(1,b,true,{},'touch:'+id);});p.buttons=next;paint();return true;
  }
  function paint(){if(!layer)return;var held={},knob=layer.querySelector?layer.querySelector('.screen-joystick-knob'):null,areas=model&&model.directions||[],joy=null;for(var i=0;i<areas.length;i++)if(areas[i].style==='joystick'){joy=areas[i];break;}Object.keys(pointers).forEach(function(id){pointers[id].buttons.forEach(function(b){held[b]=true;});if(pointers[id].direction&&knob&&joy){var d=joy,p=pointers[id],x=Math.max(d.x,Math.min(d.x+d.w,p.x)),y=Math.max(d.y,Math.min(d.y+d.h,p.y));knob.style.left=((x-d.x)/d.w*100)+'%';knob.style.top=((y-d.y)/d.h*100)+'%';}});if(layer.querySelectorAll)Array.prototype.forEach.call(layer.querySelectorAll('[data-touch-button]'),function(el){el.classList.toggle('is-down',!!held[el.getAttribute('data-touch-button')]);});if(knob&&!Object.keys(pointers).some(function(id){return pointers[id].direction;})){knob.style.left='50%';knob.style.top='50%';}}
  function build(profile,p){
   clear();if(layer)layer.remove();layer=document.createElement('div');layer.className='screen-controls';layer.style.opacity=String(p.opacity/100);layer.setAttribute('aria-label','1P 屏幕按键');document.getElementById('play-screen').appendChild(layer);model=layout(profile,layer.clientWidth||window.innerWidth,layer.clientHeight||window.innerHeight,p.size,p.direction);
   function key(r,label,b){var el=document.createElement('span');el.className='screen-control-key';el.textContent=label;el.setAttribute('data-touch-button',b);el.setAttribute('aria-label',r.turboLabel||label);if(r.turboLabel)el.title=r.turboLabel;el.style.cssText='left:'+r.x+'px;top:'+r.y+'px;width:'+r.w+'px;height:'+r.h+'px';layer.appendChild(el);}
   (model.directions||[]).forEach(function(area){
    if(area.style==='joystick'){var joystick=document.createElement('div');joystick.className='screen-joystick';joystick.setAttribute('aria-label','八向虚拟摇杆');joystick.style.cssText='left:'+area.x+'px;top:'+area.y+'px;width:'+area.w+'px;height:'+area.h+'px';joystick.innerHTML='<span class="screen-joystick-arrows" aria-hidden="true" style="font-size:'+Math.max(14,Math.round(area.w*.105))+'px">↖ ↑ ↗<br>←&nbsp;&nbsp;&nbsp;→<br>↙ ↓ ↘</span><span class="screen-joystick-knob" aria-hidden="true">●</span>';layer.appendChild(joystick);return;}
    var pad=document.createElement('div');pad.className='screen-dpad';pad.setAttribute('aria-label','十字方向键');pad.style.cssText='left:'+area.x+'px;top:'+area.y+'px;width:'+area.w+'px;height:'+area.h+'px';layer.appendChild(pad);
    area.keys.forEach(function(k){var el=document.createElement('span');el.className='screen-dpad-key '+(k.button===4?'up':k.button===5?'down':k.button===6?'left':'right');el.textContent=k.label;el.setAttribute('data-touch-button',k.button);el.setAttribute('aria-label','方向'+k.label);el.style.cssText='left:'+(k.x-area.x)+'px;top:'+(k.y-area.y)+'px;width:'+k.w+'px;height:'+k.h+'px;font-size:'+Math.max(14,Math.round(k.h*.44))+'px';pad.appendChild(el);});
   });
   model.items.forEach(function(r){key(r,r.label,r.button);});
   function point(e){var r=layer.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
   if(window.PointerEvent){
    layer.addEventListener('pointerdown',function(e){if(e.pointerType==='mouse'&&e.button!==0)return;var p=point(e);if(update(e.pointerId,p.x,p.y,true)){e.preventDefault();if(layer.setPointerCapture)layer.setPointerCapture(e.pointerId);}});
    layer.addEventListener('pointermove',function(e){var p=point(e);if(update(e.pointerId,p.x,p.y,false))e.preventDefault();});
    ['pointerup','pointercancel','lostpointercapture'].forEach(function(type){layer.addEventListener(type,function(e){releasePointer(String(e.pointerId));paint();});});
   }else{
    ['touchstart','touchmove','touchend','touchcancel'].forEach(function(type){layer.addEventListener(type,function(e){for(var i=0;i<e.changedTouches.length;i++){var t=e.changedTouches[i],p=point(t);if(type==='touchend'||type==='touchcancel')releasePointer(String(t.identifier));else update(t.identifier,p.x,p.y,type==='touchstart');}e.preventDefault();paint();},{passive:false});});
   }
  }
  function sync(){
   var s=c.state,p=prefs(),active=s.page==='playing'&&!s.paused&&!s.dialog&&!s.loading&&!s.busy,show=active&&!nativeFailure&&p.mode!=='off'&&(capabilities().touchSupported||manual)&&(p.mode==='always'||p.accepted&&selected),nativeMode=!!(c.engine.nativeActive&&!c.engine.legacy&&c.native&&c.native.configureScreenControls);
   if(nativeMode){if(layer){clear();layer.remove();layer=null;}var profile=c.profile(),cur=current(p),geometry=layout(profile,window.innerWidth,window.innerHeight,cur.size,cur.direction),config={enabled:!!show,opacity:p.opacity,width:geometry.width,height:geometry.height,dpad:geometry.dpad,directions:geometry.directions,items:geometry.items};var k=JSON.stringify(config);if(k!==nativeKey){nativeKey=k;config.sessionId=++revision;c.native.configureScreenControls(JSON.stringify(config));}return;}
   if(nativeKey&&c.native&&c.native.configureScreenControls){nativeKey='';c.native.configureScreenControls(JSON.stringify({sessionId:++revision,enabled:false}));}
   if(!show){if(layer){clear();layer.remove();layer=null;}signature='';return;}
   var currentProfile=c.profile(),key=JSON.stringify([currentProfile,p,window.innerWidth,window.innerHeight]);if(!layer||key!==signature){signature=key;build(currentProfile,p);}
  }
  function open(){origin={page:c.state.page,section:c.state.settingsSection,focus:c.focusedKey()};if(c.state.page==='playing')c.pause();c.state.page='screen-controls';c.state.dialog=null;c.render('screen-mode:'+prefs().mode);}
  function back(){if(c.state.page!=='screen-controls')return false;var o=origin||{page:'settings',section:'controllers',focus:'screen-open:'};c.state.page=o.page;c.state.settingsSection=o.section;c.state.dialog=null;if(o.page==='playing')c.state.paused=true;c.render(o.focus);return true;}
  function status(){var caps=capabilities();return (caps.touchSupported?'支持触屏'+(caps.multiTouchSupported?' · 多点触控':' · 多点触控待确认'):'当前设备未识别到触屏')+' · '+(caps.player1Gamepad?'已识别 1P 手柄':'未识别 1P 手柄')+' · '+(caps.keyboardState==='present'?'已识别实体键盘':caps.keyboardState==='unknown'?'浏览器无法确认实体键盘状态':'未识别实体键盘');}
  function render(){var p=prefs(),cur=current(p),btn=c.btn;function choices(action,values,current,suffix){return values.map(function(v){return btn(v+(suffix||'%'),'screen-'+action,String(v),v===current?'active':'');}).join('');}var directionNote={joystick:'摇杆：手指落在圆内任意位置都能给方向，容错高。',dpad:'十字键：每根手指按一个方向，斜向需两指同时按，方向更精确。',both:'两者都显示：占地方，仅在左手摇杆、右手十字键的混用习惯下才有意义。'};return c.title('屏幕按键',origin&&origin.page==='playing'?'暂停菜单':'设置')+'<main class="screen-settings cartridge"><p class="notice">屏幕按键控制 1P，2P 可连接手柄；游戏暂停时调整，继续游戏后生效。</p><p class="screen-device-status" role="status">'+c.esc(status())+'</p><section><h3>显示方式</h3><div class="buttons">'+[['auto','自动（推荐）'],['always','始终显示'],['off','关闭']].map(function(v){return btn(v[1],'screen-mode',v[0],v[0]===p.mode?'active':'');}).join('')+'</div><p>自动：缺少 1P 外设时显示；始终显示：可与手柄、键盘一起使用。</p></section><section><h3>方向键</h3><div class="buttons">'+[['joystick','摇杆'],['dpad','十字键'],['both','两者都显示']].map(function(v){return btn(v[1],'screen-direction',v[0],v[0]===cur.direction?'active':'');}).join('')+'</div><p>'+(directionNote[cur.direction]||'')+'</p></section><section><h3>按键大小</h3><div class="buttons">'+choices('size',SIZES,cur.size)+'</div><p>横屏、竖屏各存一份，当前改的是'+(orient()==='land'?'横屏':'竖屏')+'。</p></section><section><h3>透明度</h3><div class="buttons">'+choices('opacity',[35,55,75],p.opacity)+'</div></section><p class="screen-turbo-note">NES 布局右侧为 X/Y/B/A 四键；X/Y 分别沿用 B/A 连发，Y 可连续触发小跳。</p><div class="buttons">'+btn('恢复默认','screen-reset')+btn('返回','back')+'</div></main>';}
  function action(name,arg){if(name==='screen-open'){open();return true;}if(name==='screen-mode'||name==='screen-direction'||name==='screen-size'||name==='screen-opacity'){set(name.slice(7),name==='screen-mode'||name==='screen-direction'?arg:Number(arg));c.render(name+':'+arg);return true;}if(name==='screen-reset'){c.state.prefs.screenControls=normalize();manual=false;selected=false;save();c.render('screen-mode:auto');return true;}return false;}
  function takeover(){set('mode','auto');selected=true;nativeFailure=false;c.state.blocked=false;c.state.dialog=null;c.resume();}
  function configured(id,ok,message){if(id!==revision||ok)return;nativeFailure=true;c.pause();c.toast(message||'屏幕按键未能开启，请重新设置后继续');}
  return {beforeStart:beforeStart,sync:sync,clear:clear,open:open,back:back,render:render,action:action,capabilities:capabilities,takeover:takeover,configured:configured,devicesChanged:function(){var cap=capabilities();if(lastP1===false&&cap.player1Gamepad&&selected&&c.state.page==='playing'&&!c.state.paused)c.toast('已连接 1P 手柄，可在暂停菜单关闭屏幕按键');lastP1=cap.player1Gamepad;if(c.state.page==='screen-controls')c.render();},keyboardSeen:function(){seenKeyboard=true;},normalize:normalize};
 }
 return {normalize:normalize,needPrompt:needPrompt,choose:choose,layout:layout,hit:hit,create:create};
}));
