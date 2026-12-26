(function(){
 'use strict';
 var params={};location.search.replace(/^\?/,'').split('&').forEach(function(x){var p=x.split('=');if(p[0])params[p[0]]=decodeURIComponent(p.slice(1).join('=')||'');});
 var socket=null,mask=0,seq=0,paired=false,device='phone-'+Math.random().toString(36).slice(2,8),timer=null,pointers={},commandPoints={},joyId=null,joyButtons=[],directionMode=false,lastTouch=0;
 var state=document.getElementById('state'),message=document.getElementById('message'),pair=document.getElementById('pair'),controller=document.getElementById('controller'),code=document.getElementById('code'),name=document.getElementById('name');
 var bridge=params.app==='1'&&window.parent!==window&&window.parent.NativeArcade;
 var playerSeat=1,connectionLabel='',browserResume='',browserRetryTimer=null,browserDisconnect=false;
 var mode='lan',attempt=0,pending=false,selected=null,retrying=false,retryTimer=null,scanTimer=null,scanStream=null,scanGeneration=0,bluetoothTimer=null,bluetoothView='',autoBluetoothAttempted=false;
 var recent=null;
 var joystick=document.getElementById('joystick'),knob=joystick.querySelector('i'),dpad=document.getElementById('dpad'),buttons=Array.prototype.slice.call(document.querySelectorAll('[data-button]'));
 // 强制横/竖屏时整页被 CSS 旋转 90°，clientX/clientY 与元素局部坐标差一个旋转，先换回局部增量再算方向
 var rotSign=0;
 function toLocal(dx,dy){return rotSign===1?[dy,-dx]:rotSign===-1?[-dy,dx]:[dx,dy];}
 function say(v){message.textContent=v;state.textContent=v;}
 var diagEvents=[],diagClicks=0,diagLastTap=0;
 function diagState(){return socket?['CONNECTING','OPEN','CLOSING','CLOSED'][socket.readyState]:'none';}
 function diagEnv(){return ['协议 '+location.protocol,'主机 '+location.host,'路径 '+location.pathname,'ticket '+(params.ticket?'有':'无'),'UA '+(navigator.userAgent||''),'屏幕 '+window.innerWidth+'x'+window.innerHeight].join('\n');}
 function diagLog(label,detail){var now=new Date();var ts=now.toTimeString().slice(0,8)+'.'+('00'+now.getMilliseconds()).slice(-3);diagEvents.push(ts+'  '+label+(detail?'  '+detail:''));if(diagEvents.length>60)diagEvents.shift();renderDiag();}
 function renderDiag(){var panel=document.getElementById('diag-panel');if(!panel)return;document.getElementById('diag-env').textContent=diagEnv();document.getElementById('diag-log').textContent=diagEvents.join('\n')||'暂无事件';}
 function toggleDiag(show){var panel=document.getElementById('diag-panel');panel.hidden=typeof show==='boolean'?!show:!panel.hidden;if(!panel.hidden)renderDiag();}
 var diagTitle=document.getElementById('pad-title');
 if(diagTitle)diagTitle.addEventListener('click',function(){var now=Date.now();diagClicks=(now-diagLastTap<1500)?diagClicks+1:1;diagLastTap=now;if(diagClicks>=5){diagClicks=0;toggleDiag();}});
 var diagClose=document.getElementById('diag-close');
 if(diagClose)diagClose.onclick=function(){toggleDiag(false);};
 diagLog('页面加载','state='+diagState());
 if(!params.ticket){state.textContent='请输入电视上的 6 位确认码';message.textContent='手机和电视连同一个 Wi-Fi，手输地址也能配对';}
 function send(v){if(bridge){if(paired)bridge.phonePadSend(attempt,JSON.stringify(v));}else if(socket&&socket.readyState===1)socket.send(JSON.stringify(v));}
 function input(){if(paired)send({type:'input',device:device,seq:++seq,mask:mask});}
 function feedback(){buttons.forEach(function(b){var active=!!(mask&(1<<Number(b.getAttribute('data-button'))));b.classList.toggle('pressed',active);b.setAttribute('aria-pressed',String(active));});}
 function sync(){var next=0;Object.keys(pointers).forEach(function(id){var b=pointers[id].button;if(b!==null)next|=1<<b;});joyButtons.forEach(function(b){next|=1<<b;});if(mask!==next){mask=next;input();}feedback();}
 function clearPoint(p){if(p.dot&&p.dot.parentNode)p.dot.parentNode.removeChild(p.dot);p.dot=null;}
 function point(p,b,x,y){clearPoint(p);if(!b)return;var dot=document.createElement('span'),r=b.getBoundingClientRect(),local=toLocal(x-r.left-r.width/2,y-r.top-r.height/2),w=rotSign?r.height:r.width,h=rotSign?r.width:r.height;dot.className='touch-point';dot.style.left=Math.max(0,Math.min(w,w/2+local[0]))+'px';dot.style.top=Math.max(0,Math.min(h,h/2+local[1]))+'px';b.appendChild(dot);p.dot=dot;}
 function releaseAll(){Object.keys(commandPoints).forEach(function(id){clearPoint(commandPoints[id]);commandPoints[id].element.classList.remove('pressed');});commandPoints={};Object.keys(pointers).forEach(function(id){clearPoint(pointers[id]);});pointers={};joyButtons=[];joyId=null;knob.style.transform='translate(0,0)';joystick.classList.remove('engaged');mask=0;feedback();if(paired)send({type:'release',device:device,seq:++seq,mask:0});}
 function showController(show){
  document.body.classList.toggle('controller-connected',show);
  pair.hidden=show;controller.hidden=!show;document.getElementById('disconnect').hidden=!paired;
  if(bridge)document.getElementById('pad-switch').hidden=!show;
  if(show){markSizeDirty();resizeControls();}
  else if(editingMode)setEditing(false);
 }
 function receive(v){
  diagLog('收到消息',v.type||'?');
  if(v.type==='accepted'){
   releaseAll();paired=true;seq=0;setPending(false);retrying=false;
   if(bridge){
    selected.resume=v.resume||'';selected.name=v.host||selected.name;
    recent={mode:mode,name:selected.name,target:selected.target.split('?')[0]};
    try{localStorage.setItem('arcade-pad-recent',JSON.stringify(recent));}catch(ignore){}
   }
   showController(true);
   playerSeat=v.player>=1&&v.player<=4?v.player:1;browserResume=v.resume||'';browserDisconnect=false;connectionLabel='已连接'+(bridge?' · '+selected.name+' · '+(mode==='bluetooth'?'蓝牙':'局域网'):'')+' · '+playerSeat+'P';say(connectionLabel);
   if(timer)clearInterval(timer);timer=setInterval(input,33);input();
  }else if(v.type==='seat'){if(paired)say(connectionLabel+(v.active?'':' · 当前游戏最多 '+(v.limit||2)+' 人，等待下一局'));}
  else if(v.type==='pending')say('等待电视允许连接…');
  else if(v.type==='rejected'){
   if(bridge){stopNative();say(v.message||'电视拒绝连接');}
   else say(v.message||'电视拒绝连接');
  }
 }
 function disconnectState(){
  paired=false;releaseAll();if(timer)clearInterval(timer);timer=null;
  setPending(false);showController(false);
 }
 function scheduleBrowserReconnect(){
  if(socket||browserRetryTimer!==null||!browserResume||document.hidden)return;
  say('连接中断，正在重连…');
  browserRetryTimer=setTimeout(function(){
   browserRetryTimer=null;
   if(!socket&&browserResume&&!document.hidden)connect(true);
  },500);
 }
 function connect(reconnect){
  if(bridge){connectLan();return;}
  if(socket)return;
  if(browserRetryTimer!==null)clearTimeout(browserRetryTimer);
  browserRetryTimer=null;
  if(reconnect!==true){browserResume='';browserDisconnect=false;}
  // 手输 IP:端口 打开时没有 ticket —— 这不是失效，用电视上的确认码配对即可。
  if(!params.ticket)diagLog('手动输入地址','无 ticket，改用确认码配对');
  var value=code.value.trim();if(reconnect!==true&&!/^\d{6}$/.test(value)){say('请输入电视上的 6 位确认码');return;}
  device=name.value.trim()||device;
  var wsUrl=(location.protocol==='https:'?'wss://':'ws://')+location.host+'/remote/ws'+(params.ticket&&reconnect!==true?'?ticket='+encodeURIComponent(params.ticket):'');
  diagLog('发起连接',location.host);
  var next;
  try{next=new WebSocket(wsUrl);}catch(error){browserResume='';diagLog('浏览器无法建立连接',error.name);say('浏览器无法连接电视，请用手机系统浏览器打开扫码地址');return;}
  socket=next;
  var opened=false,closeMessage='';
  say(reconnect===true?'连接中断，正在重连…':'正在连接电视…');
  next.onopen=function(){if(socket!==next)return;opened=true;diagLog('WebSocket 打开','state=OPEN');send({type:'pair',code:value,device:device,resume:reconnect===true?browserResume:''});if(reconnect!==true)say('等待电视允许连接…');};
  next.onmessage=function(e){if(socket!==next)return;try{var v=JSON.parse(e.data);if(v.type==='rejected')closeMessage=v.message||'电视拒绝连接';receive(v);}catch(ignore){}};
  next.onclose=function(e){
   if(socket!==next)return;
   e=e||{};diagLog('连接关闭','code='+e.code+' reason='+(e.reason||'')+' wasClean='+e.wasClean+' state='+diagState());
   socket=null;
   var retry=paired&&!browserDisconnect&&!closeMessage&&browserResume;
   disconnectState();
   if(retry){if(document.hidden)say('连接中断，回到此页面后自动重连');else scheduleBrowserReconnect();return;}
   browserResume='';
   say(browserDisconnect?'已断开连接':closeMessage||(reconnect===true?'重连失败，请重新连接':opened?'电视连接已中断，请确认电视仍在游戏厅后重试':'无法建立手柄连接，请确认同一局域网，或用手机系统浏览器重新打开'));
  };
  next.onerror=function(){if(socket===next)diagLog('连接错误','state='+diagState());};
 }
 if(!bridge)document.addEventListener('visibilitychange',function(){if(!document.hidden)scheduleBrowserReconnect();});
 document.getElementById('connect').onclick=connect;
 document.getElementById('disconnect').onclick=function(){if(bridge){stopNative();say('已断开连接');}else{browserDisconnect=true;browserResume='';releaseAll();if(socket){send({type:'disconnect',seq:++seq});socket.close();}}};
 function setPending(value){
  pending=value;
  if(!bridge)return;
  el('pad-cancel').hidden=!value;el('connect').disabled=value;
  el('pad-recent').disabled=value;el('pad-scan').disabled=value;
 }
 function el(id){return document.getElementById(id);}
 function stopNative(){
  releaseAll();attempt++;if(retryTimer)clearTimeout(retryTimer);retryTimer=null;
  bridge.phonePadDisconnect();disconnectState();selected=null;retrying=false;stopScan();
 }
 function setMode(next){
  stopNative();mode=next;autoBluetoothAttempted=false;el('pad-lan-fields').hidden=next!=='lan';el('pad-bt-fields').hidden=next!=='bluetooth';el('connect').hidden=next!=='lan';
  el('pad-lan').setAttribute('aria-pressed',String(next==='lan'));el('pad-bt').setAttribute('aria-pressed',String(next==='bluetooth'));
  el('pad-recent').hidden=!recent||recent.mode!==next;
  if(recent&&recent.mode===next)el('pad-recent').textContent='最近连接 · '+recent.name;
  if(next==='lan'){if(bluetoothTimer)clearTimeout(bluetoothTimer);bluetoothTimer=null;if(bridge.bluetoothPadStopSearch)bridge.bluetoothPadStopSearch();say('扫描二维码，或输入电视地址和配对码');}
  else{say('正在搜索已配对的蓝牙电视…');if(bridge.bluetoothPadPrepare)bridge.bluetoothPadPrepare(false);pollBluetooth();}
 }
 function lanTarget(value){
  var match=/^(?:http:\/\/)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})(?:\/remote\/?)?(?:\?ticket=([a-f0-9]{64}))?$/i.exec(value.trim());
  if(!match||+match[2]<1||+match[2]>65535)return null;
  var parts=match[1].split('.').map(Number);
  if(parts.some(function(n){return n>255;})||!(parts[0]===10||parts[0]===172&&parts[1]>=16&&parts[1]<=31||parts[0]===192&&parts[1]===168))return null;
  return {target:'http://'+match[1]+':'+Number(match[2])+'/remote/'+(match[3]?'?ticket='+match[3].toLowerCase():''),name:match[1],ticket:!!match[3]};
 }
 function connectLan(){
  if(pending)return;
  var target=lanTarget(el('pad-address').value);
  if(!target){say('请输入电视配对页的局域网地址和端口');return;}
  target.code=code.value.trim();
  if(!target.ticket&&!/^\d{6}$/.test(target.code)){say('请输入电视上的 6 位配对码');return;}
  startNative(target,false);
 }
 function startNative(target,resume){
  stopScan();selected=target;device=name.value.trim()||device;
  setPending(true);say(resume?'连接中断，正在重连…':mode==='bluetooth'?'正在连接 '+target.name+'，请按系统提示完成蓝牙配对':'正在连接 '+target.name+'…');
  bridge.phonePadConnect(++attempt,mode,resume&&mode==='lan'?target.target.split('?')[0]:target.target,JSON.stringify({type:'pair',code:target.code||'',device:device,resume:resume?target.resume||'':''}));
 }
 function pollBluetooth(){
  if(bluetoothTimer)clearTimeout(bluetoothTimer);
  if(mode!=='bluetooth'||document.hidden)return;
  var status;
  try{status=JSON.parse(bridge.bluetoothPadStatus(false));}catch(ignore){status={};}
  var devices=(status.devices||[]).slice();
  devices.sort(function(a,b){return Number(b.bonded)-Number(a.bonded)||a.name.localeCompare(b.name);});
  var view=JSON.stringify([devices,status.supported,status.searching,status.error,pending,paired]);
  if(view!==bluetoothView){
   bluetoothView=view;el('pad-devices').textContent='';
   devices.forEach(function(d){
    var button=document.createElement('button');button.type='button';button.textContent=d.name+' · '+d.id.slice(-5)+(d.bonded?' · 已配对':'');button.disabled=pending;
    button.onclick=function(){if(!pending&&!paired){startNative({target:d.id,name:d.name},false);pollBluetooth();}};
    el('pad-devices').appendChild(button);
   });
   if(!pending&&!paired&&!autoBluetoothAttempted&&devices.length){
    var automatic=null;
    if(recent&&recent.mode==='bluetooth')automatic=devices.filter(function(d){return d.id===recent.target;})[0]||null;
    if(!automatic&&devices.length===1&&devices[0].bonded)automatic=devices[0];
    if(automatic){autoBluetoothAttempted=true;startNative({target:automatic.id,name:automatic.name},false);return;}
   }
   if(!pending&&!paired){
    if(status.error)say(status.error);
    else if(!status.supported)say('此设备未检测到可用蓝牙，可使用局域网');
    else if(status.searching)say('正在搜索蓝牙电视…');
    else if(devices.length)say('请选择电视');
   }
  }
  el('pad-search').disabled=pending||!status.supported;
  bluetoothTimer=setTimeout(pollBluetooth,550);
 }
 function stopScan(){
  scanGeneration++;if(scanTimer)clearTimeout(scanTimer);scanTimer=null;
  if(scanStream){scanStream.getTracks().forEach(function(track){track.stop();});scanStream=null;}
  if(bridge){el('pad-camera').srcObject=null;el('pad-camera').hidden=true;el('pad-stop-scan').hidden=true;el('pad-scan').disabled=false;}
 }
 function scan(){
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){say('当前系统无法扫码，可以手动输入电视地址和配对码');return;}
  var generation=++scanGeneration,video=el('pad-camera'),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  el('pad-scan').disabled=true;el('pad-stop-scan').hidden=false;
  function fail(){if(generation===scanGeneration){stopScan();say('无法使用相机，请检查权限或手动连接');}}
  function readFrame(){
   if(generation!==scanGeneration)return;
   if(video.videoWidth){
    canvas.width=Math.min(480,video.videoWidth);canvas.height=Math.round(canvas.width*video.videoHeight/video.videoWidth);
    ctx.drawImage(video,0,0,canvas.width,canvas.height);
    var pixels=ctx.getImageData(0,0,canvas.width,canvas.height),result=window.jsQR(pixels.data,canvas.width,canvas.height,{inversionAttempts:'dontInvert'});
    var target=result&&lanTarget(result.data);
    if(target&&target.ticket){el('pad-address').value=target.target;startNative(target,false);return;}
   }
   scanTimer=setTimeout(readFrame,170);
  }
  function openCamera(){
   if(generation!==scanGeneration)return;
   navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false}).then(function(stream){
    if(generation!==scanGeneration){stream.getTracks().forEach(function(track){track.stop();});return;}
    scanStream=stream;video.srcObject=stream;video.hidden=false;
    var play=video.play();if(play&&play.catch)play.catch(fail);
    say('将电视上的二维码放进画面');readFrame();
   },fail);
  }
  if(window.jsQR)openCamera();else{
   var script=document.createElement('script');script.src='../vendor/jsQR.js';script.onload=openCamera;script.onerror=fail;document.head.appendChild(script);
  }
 }
 if(bridge){
  el('pad-title').hidden=true;el('pad-exit').hidden=false;el('pad-modes').hidden=false;el('pad-scan-fields').hidden=false;
  el('pad-exit').onclick=function(){window.parent.ArcadeExitPhonePad();};
  el('pad-switch').onclick=function(){if(!paired||window.confirm('切换连接方式会暂时断开手柄，继续吗？'))setMode(mode==='lan'?'bluetooth':'lan');};
  el('pad-lan').onclick=function(){setMode('lan');};
  el('pad-bt').onclick=function(){setMode('bluetooth');};
  el('pad-recent').onclick=function(){
   if(!recent||pending||recent.mode!==mode)return;
   if(mode==='lan'){
    el('pad-address').value=recent.target;code.focus();say('请输入电视当前显示的配对码');
   }else startNative({target:recent.target,name:recent.name},false);
  };
  el('pad-preview').onclick=function(){stopNative();showController(true);say('手柄预览 · 未连接');};
  el('pad-scan').onclick=scan;el('pad-stop-scan').onclick=stopScan;
  el('pad-search').onclick=function(){bridge.bluetoothPadPrepare(false);pollBluetooth();};
  el('pad-cancel').onclick=function(){stopNative();say('已取消连接');};
  window.ArcadePhonePadClose=function(){stopNative();if(bluetoothTimer)clearTimeout(bluetoothTimer);};
  window.ArcadePhonePadPause=function(pairing){
   if(paired||pending&&!pairing){stopNative();say('连接已暂停，请重新连接');}
   // The camera permission prompt itself can pause the Activity.
   if(scanStream){stopScan();say('扫码已暂停');}
  };
  window.ArcadePhonePadEvent=function(id,json){
   if(id!==attempt)return;
   var v;try{v=JSON.parse(json);}catch(ignore){return;}
   if(v.type!=='closed'){
    if(v.type==='accepted'&&document.hidden){stopNative();say('连接已暂停，请重新连接');return;}
    receive(v);return;
   }
   var reconnect=paired&&!retrying&&selected&&selected.resume&&!document.hidden;
   disconnectState();
   if(reconnect){
    retrying=true;setPending(true);say('连接中断，正在重连…');
    retryTimer=setTimeout(function(){retryTimer=null;startNative(selected,true);},500);
   }else{selected=null;retrying=false;say(v.message||'连接已断开，请重试');}
  };
  window.addEventListener('keydown',function(e){if(e.key==='Escape'||e.keyCode===27){e.preventDefault();window.parent.ArcadeExitPhonePad();}});
  document.addEventListener('visibilitychange',function(){if(document.hidden)window.ArcadePhonePadPause(mode==='bluetooth');else if(mode==='bluetooth')pollBluetooth();});
  try{recent=JSON.parse(localStorage.getItem('arcade-pad-recent'));}catch(ignore){}
  setMode(recent&&recent.mode==='bluetooth'?'bluetooth':'lan');
 }
 function gameButton(target){while(target&&target!==controller){if(target.getAttribute&&target.getAttribute('data-button')!==null)return target;target=target.parentNode;}return null;}
 function startButton(id,b,x,y){if(!paired)return;pointers[id]={button:Number(b.getAttribute('data-button')),dot:null};point(pointers[id],b,x,y);sync();}
 function moveButton(id,x,y){var p=pointers[id];if(!p)return;var b=gameButton(document.elementFromPoint(x,y));p.button=b?Number(b.getAttribute('data-button')):null;point(p,b,x,y);sync();}
 function endButton(id){if(!pointers[id])return;clearPoint(pointers[id]);delete pointers[id];sync();}
 buttons.forEach(function(b){
  if(window.PointerEvent){
   b.addEventListener('pointerdown',function(e){e.preventDefault();if(e.button>0)return;b.setPointerCapture(e.pointerId);startButton('p'+e.pointerId,b,e.clientX,e.clientY);});
   b.addEventListener('pointermove',function(e){if(pointers['p'+e.pointerId]){e.preventDefault();moveButton('p'+e.pointerId,e.clientX,e.clientY);}});
   ['pointerup','pointercancel','lostpointercapture'].forEach(function(type){b.addEventListener(type,function(e){e.preventDefault();endButton('p'+e.pointerId);});});
  }else{
   b.addEventListener('touchstart',function(e){e.preventDefault();lastTouch=Date.now();Array.prototype.forEach.call(e.changedTouches,function(t){startButton('t'+t.identifier,b,t.clientX,t.clientY);});},{passive:false});
   b.addEventListener('touchmove',function(e){e.preventDefault();Array.prototype.forEach.call(e.changedTouches,function(t){moveButton('t'+t.identifier,t.clientX,t.clientY);});},{passive:false});
   ['touchend','touchcancel'].forEach(function(type){b.addEventListener(type,function(e){e.preventDefault();Array.prototype.forEach.call(e.changedTouches,function(t){endButton('t'+t.identifier);});},{passive:false});});
   b.addEventListener('mousedown',function(e){if(Date.now()-lastTouch<700)return;e.preventDefault();startButton('mouse',b,e.clientX,e.clientY);});
  }
  b.addEventListener('click',function(e){e.preventDefault();});
 });
 window.addEventListener('mousemove',function(e){moveButton('mouse',e.clientX,e.clientY);});window.addEventListener('mouseup',function(){endButton('mouse');});
 function joy(x,y){var r=joystick.getBoundingClientRect(),local=toLocal(x-r.left-r.width/2,y-r.top-r.height/2),dx=local[0],dy=local[1],d=Math.sqrt(dx*dx+dy*dy),size=rotSign?r.height:r.width,limit=size*.32,slot=Math.round(Math.atan2(dy,dx)/(Math.PI/4));
  joyButtons=d<=size*.14?[]:slot===0?[7]:slot===1?[5,7]:slot===2?[5]:slot===3?[5,6]:slot===4||slot===-4?[6]:slot===-3?[4,6]:slot===-2?[4]:[4,7];
  if(d>limit){dx*=limit/d;dy*=limit/d;}knob.style.transform='translate('+dx+'px,'+dy+'px)';joystick.classList.add('engaged');sync();
 }
 function joyEnd(id){if(joyId!==id)return;joyId=null;joyButtons=[];knob.style.transform='translate(0,0)';joystick.classList.remove('engaged');sync();}
 if(window.PointerEvent){
  joystick.addEventListener('pointerdown',function(e){e.preventDefault();if(!paired||joyId!==null||e.button>0)return;joyId=e.pointerId;joystick.setPointerCapture(e.pointerId);joy(e.clientX,e.clientY);});
  joystick.addEventListener('pointermove',function(e){if(joyId===e.pointerId){e.preventDefault();joy(e.clientX,e.clientY);}});
  ['pointerup','pointercancel','lostpointercapture'].forEach(function(type){joystick.addEventListener(type,function(e){joyEnd(e.pointerId);});});
 }else{
  joystick.addEventListener('touchstart',function(e){e.preventDefault();if(!paired||joyId!==null)return;var t=e.changedTouches[0];joyId=t.identifier;joy(t.clientX,t.clientY);},{passive:false});
  joystick.addEventListener('touchmove',function(e){e.preventDefault();Array.prototype.forEach.call(e.changedTouches,function(t){if(t.identifier===joyId)joy(t.clientX,t.clientY);});},{passive:false});
  ['touchend','touchcancel'].forEach(function(type){joystick.addEventListener(type,function(e){e.preventDefault();Array.prototype.forEach.call(e.changedTouches,function(t){joyEnd(t.identifier);});},{passive:false});});
 }
 Array.prototype.forEach.call(document.querySelectorAll('[data-command]'),function(b){
  function down(id,e){var p={element:b};commandPoints[id]=p;point(p,b,e.clientX,e.clientY);b.classList.add('pressed');}
  function up(id){var p=commandPoints[id];if(p){clearPoint(p);delete commandPoints[id];}if(!Object.keys(commandPoints).some(function(k){return commandPoints[k].element===b;}))b.classList.remove('pressed');}
  if(window.PointerEvent){b.addEventListener('pointerdown',function(e){down('p'+e.pointerId,e);});['pointerup','pointercancel','lostpointercapture','pointerleave'].forEach(function(type){b.addEventListener(type,function(e){up('p'+e.pointerId);});});}
  else{b.addEventListener('touchstart',function(e){Array.prototype.forEach.call(e.changedTouches,function(t){down('t'+t.identifier,t);});},{passive:true});['touchend','touchcancel'].forEach(function(type){b.addEventListener(type,function(e){Array.prototype.forEach.call(e.changedTouches,function(t){up('t'+t.identifier);});});});}
  b.onclick=function(){if(!paired)return;releaseAll();send({type:'command',device:device,seq:++seq,command:b.getAttribute('data-command')});};});
 var LAYOUTS=[['modern','菱形'],['arc','街机弧形'],['row','横排'],['grid','方形']],layoutIndex=0,actionsEl=controller.querySelector('.actions'),layoutBtn=document.getElementById('layout-mode');
 function applyLayout(i,remember){markSizeDirty();layoutIndex=(i+LAYOUTS.length)%LAYOUTS.length;var it=LAYOUTS[layoutIndex];actionsEl.className='actions';controller.setAttribute('data-layout',it[0]);layoutBtn.textContent='布局：'+it[1];if(typeof tuneBtnRange!=='undefined'&&tuneBtnRange)syncTuneUI();layoutBtn.setAttribute('aria-pressed',String(layoutIndex>0));if(remember){try{localStorage.setItem('arcade-pad-layout',it[0]);}catch(err){}}resizeControls();}
 layoutBtn.onclick=function(){releaseAll();applyLayout(layoutIndex+1,true);};
 (function(){var saved='modern';try{saved=localStorage.getItem('arcade-pad-layout')||'modern';}catch(err){}for(var k=0;k<LAYOUTS.length;k++)if(LAYOUTS[k][0]===saved){layoutIndex=k;break;}applyLayout(layoutIndex,false);})();
 var SCREENS=[['auto','自动'],['land','横屏'],['port','竖屏']],screenIndex=0,screenBtn=document.getElementById('screen-mode'),mainEl=document.querySelector('main');
 function wantLandscape(){var vw=window.innerWidth,vh=window.innerHeight,mode=SCREENS[screenIndex][0];return mode==='land'||(mode==='auto'&&vw>vh);}
 function applyScreen(remember){markSizeDirty();var vw=window.innerWidth,vh=window.innerHeight,physLand=vw>vh,it=SCREENS[screenIndex],wantLand=wantLandscape();rotSign=wantLand!==physLand?(wantLand?1:-1):0;screenBtn.textContent='屏幕：'+it[1];screenBtn.setAttribute('aria-pressed',String(screenIndex!==0));mainEl.classList.remove('rot');mainEl.style.position='';mainEl.style.left='';mainEl.style.top='';mainEl.style.width='';mainEl.style.height='';mainEl.style.transform='';mainEl.style.transformOrigin='';if(wantLand!==physLand){mainEl.classList.add('rot');mainEl.style.position='fixed';mainEl.style.left='0px';mainEl.style.top='0px';mainEl.style.transformOrigin='0 0';mainEl.style.width=vh+'px';mainEl.style.height=vw+'px';mainEl.style.transform=wantLand?'translateX('+vw+'px) rotate(90deg)':'translateY('+vh+'px) rotate(-90deg)';}controller.setAttribute('data-orient',wantLand?'land':'port');if(remember){try{localStorage.setItem('arcade-pad-screen',it[0]);}catch(err){}}if(editingMode&&typeof tuneBtnRange!=='undefined'&&tuneBtnRange)syncTuneUI();resizeControls();}
 screenBtn.onclick=function(){releaseAll();screenIndex=(screenIndex+1)%SCREENS.length;applyScreen(true);};
 (function(){var saved='auto';try{saved=localStorage.getItem('arcade-pad-screen')||'auto';}catch(err){}for(var k=0;k<SCREENS.length;k++)if(SCREENS[k][0]===saved){screenIndex=k;break;}applyScreen(false);})();
 document.getElementById('direction-mode').onclick=function(){releaseAll();markSizeDirty();directionMode=!directionMode;joystick.hidden=directionMode;dpad.hidden=!directionMode;this.textContent=directionMode?'切换摇杆':'切换方向键';this.setAttribute('aria-pressed',String(directionMode));resizeControls();};
 document.getElementById('help-toggle').onclick=function(){releaseAll();markSizeDirty();var help=document.getElementById('controller-help');help.hidden=!help.hidden;this.setAttribute('aria-expanded',String(!help.hidden));resizeControls();};
 window.addEventListener('blur',releaseAll);window.addEventListener('pagehide',releaseAll);document.addEventListener('visibilitychange',function(){if(document.hidden)releaseAll();});
 function preventPageGesture(e){if(paired&&e.cancelable)e.preventDefault();}
 ['touchmove','wheel','gesturestart','dragstart','selectstart','contextmenu'].forEach(function(type){document.addEventListener(type,preventPageGesture,{passive:false});});
 var layoutFrame=null,lastVpW=window.innerWidth,lastVpH=window.innerHeight;
 var baseArea=null;function markSizeDirty(){baseArea=null;}
 // 基准尺寸只取"未缩放"的那一份：先把调参写进去的内联尺寸清掉再量，避免越调越大。
 function clearTuneSizes(){
  [joystick,dpad].forEach(function(el){el.style.width='';el.style.height='';el.style.left='';el.style.top='';el.style.fontSize='';});
  Array.prototype.forEach.call(document.querySelectorAll('.shoulders button[data-button]'),function(b){b.style.height='';b.style.minHeight='';b.style.minWidth='';b.style.fontSize='';b.style.padding='';b.style.transform='';b.style.transformOrigin='';b.style.left='';b.style.top='';});
  Array.prototype.forEach.call(actionsEl.children,function(b){b.style.width='';b.style.height='';b.style.fontSize='';b.style.left='';b.style.top='';});
 }
 function measureBase(){clearTuneSizes();var ar=controller.querySelector('.controls');return {w:Math.max(0,ar.offsetWidth),h:Math.max(0,ar.offsetHeight)};}
 var TUNE_KEY='arcade-pad-tune',TUNE_IDS=['modern','arc','row','grid'],TUNE_ORIENTS=['land','port'],tune={layouts:{}};
 function newLayoutTune(o){o=o||{};var ab=Array.isArray(o.abxy)&&o.abxy.length===4?o.abxy.map(function(p){return {x:Number(p&&p.x)||0,y:Number(p&&p.y)||0};}):[{x:0,y:0},{x:0,y:0},{x:0,y:0},{x:0,y:0}];return {btn:Number(o.btn)||100,stick:Number(o.stick)||100,sh:Number(o.sh)||100,stickPos:{x:Number(o.stickPos&&o.stickPos.x)||0,y:Number(o.stickPos&&o.stickPos.y)||0},abxy:ab,shPos:o.shPos&&typeof o.shPos==='object'?o.shPos:{}};}
 function tuneSlot(id){return id+'@'+(wantLandscape()?'land':'port');}
 TUNE_IDS.forEach(function(id){TUNE_ORIENTS.forEach(function(o){tune.layouts[id+'@'+o]=newLayoutTune();});});
 tune.panelPos=null;
 try{var raw=localStorage.getItem(TUNE_KEY);if(raw){var t=JSON.parse(raw);if(t&&typeof t==='object'){if(t.panelPos&&typeof t.panelPos==='object'){tune.panelPos={x:Number(t.panelPos.x)||0,y:Number(t.panelPos.y)||0};}
  if(t.layouts&&typeof t.layouts==='object'){
   // 旧版一套参数横竖共用，升级时横竖两份都继承它，之后各改各的
   TUNE_IDS.forEach(function(id){var shared=t.layouts[id];TUNE_ORIENTS.forEach(function(o){var saved=t.layouts[id+'@'+o]||shared;if(saved)tune.layouts[id+'@'+o]=newLayoutTune(saved);});});
  }else{var legacy={btn:Number(t.btn)||100,stick:Number(t.stick)||100,sh:Number(t.shoulder)||100,stickPos:t.stickPos||{x:0,y:0},shPos:t.shPos||{}};TUNE_IDS.forEach(function(id){TUNE_ORIENTS.forEach(function(o){tune.layouts[id+'@'+o]=newLayoutTune({btn:legacy.btn,stick:legacy.stick,sh:legacy.sh,stickPos:legacy.stickPos,shPos:legacy.shPos,abxy:(t.off&&t.off[id])||null});});});}}}}catch(err){}
 function saveTune(){try{localStorage.setItem(TUNE_KEY,JSON.stringify(tune));}catch(err){}}
 function curTune(){var id=tuneSlot(LAYOUTS[layoutIndex][0]);if(!tune.layouts[id])tune.layouts[id]=newLayoutTune();return tune.layouts[id];}
 function resizeControls(){
  var m=document.querySelector('main');if(!m.classList.contains('rot'))m.style.height=Math.floor(window.visualViewport?window.visualViewport.height:window.innerHeight)+'px';
  if(controller.hidden)return;
  if(!baseArea)baseArea=measureBase();
  var mode=LAYOUTS[layoutIndex][0],land=wantLandscape(),w=baseArea.w,h=baseArea.h,rows=mode==='modern'?3:mode==='grid'?2:mode==='row'?1:(land?2:4),cols=mode==='modern'?3:(mode==='grid'?2:(mode==='row'?4:(land?3:1)));
  var stick,button,lt=curTune();
  if(land){stick=Math.floor(Math.min(w*.26,mode==='row'?h*.48:h-12));button=mode==='row'?Math.min((w-36)/4,h*.50,152):Math.min((h-14)/rows,(w-stick-14)/cols,h*.34,152);}
  else{stick=Math.floor(Math.min(w*((mode==='modern'||mode==='grid')?.36:.44),mode==='row'?h*.52:h-14));button=mode==='row'?Math.min((w-56)/4,h*.44,116):Math.min((h-26)/rows,(w-stick-24)/cols,w*.24,116);}
  stick=Math.max(80,Math.floor(stick*(lt.stick/100)));
  var bsize=Math.max(36,Math.floor(button*(lt.btn/100)));
  joystick.style.width=joystick.style.height=dpad.style.width=dpad.style.height=stick+'px';joystick.style.left=dpad.style.left=(lt.stickPos.x||0)+'px';joystick.style.top=dpad.style.top=(lt.stickPos.y||0)+'px';joystick.style.fontSize=Math.max(16,Math.min(30,stick*.12))+'px';
  // 肩键只用 transform 缩放：不改行高，就不会把中间区和动作键一起挤动
  var shScale=Math.max(.5,Math.min(2,lt.sh/100));
  Array.prototype.forEach.call(document.querySelectorAll('.shoulders button[data-button]'),function(b){var k=b.getAttribute('data-button'),p=lt.shPos[k]||{x:0,y:0};b.style.height='';b.style.minHeight='';b.style.minWidth='';b.style.fontSize='';b.style.padding='';b.style.transform='scale('+shScale+')';b.style.transformOrigin='50% 50%';b.style.left=(p.x||0)+'px';b.style.top=(p.y||0)+'px';});
  var offs=lt.abxy;
  Array.prototype.forEach.call(controller.querySelectorAll('.actions button'),function(b,i){var o=offs[i]||{x:0,y:0};b.style.width=b.style.height=bsize+'px';b.style.fontSize=Math.max(15,Math.min(32,bsize*.32))+'px';b.style.left=(o.x||0)+'px';b.style.top=(o.y||0)+'px';});
 }
 var editingMode=false,tunePanel=document.getElementById('tune-panel'),tuneToggle=document.getElementById('tune-toggle'),tuneBtnRange=document.getElementById('tune-btn'),tuneStickRange=document.getElementById('tune-stick'),tuneShRange=document.getElementById('tune-shoulder');
 function syncTuneUI(){var lt=curTune();tuneBtnRange.value=String(lt.btn);tuneStickRange.value=String(lt.stick);tuneShRange.value=String(lt.sh);}
 function setEditing(on){markSizeDirty();editingMode=on;document.body.classList.toggle('editing',on);tunePanel.hidden=!on;tuneToggle.setAttribute('aria-pressed',String(on));tuneToggle.textContent=on?'调整中':'调整';if(on){placePanel();syncTuneUI();var help=document.getElementById('controller-help');if(help&&!help.hidden){help.hidden=true;document.getElementById('help-toggle').setAttribute('aria-expanded','false');}}resizeControls();if(on&&!tune.panelPos)placePanel();}
 tuneToggle.onclick=function(){releaseAll();setEditing(!editingMode);};
 tuneBtnRange.oninput=function(){curTune().btn=Number(this.value)||100;resizeControls();saveTune();};
 tuneStickRange.oninput=function(){curTune().stick=Number(this.value)||100;resizeControls();saveTune();};
 tuneShRange.oninput=function(){curTune().sh=Number(this.value)||100;resizeControls();saveTune();};
 document.getElementById('tune-reset').onclick=function(){tune.layouts[tuneSlot(LAYOUTS[layoutIndex][0])]=newLayoutTune();saveTune();syncTuneUI();resizeControls();};
 document.getElementById('tune-done').onclick=function(){setEditing(false);};
 function applyPanelPos(){if(!tune.panelPos)return;var w=tunePanel.offsetWidth||320,h=tunePanel.offsetHeight||140,x=Math.max(4,Math.min(window.innerWidth-w-4,tune.panelPos.x)),y=Math.max(4,Math.min(window.innerHeight-h-4,tune.panelPos.y));tunePanel.style.transform='none';tunePanel.style.left=x+'px';tunePanel.style.bottom='auto';tunePanel.style.top=y+'px';}
 function placePanel(){
  tunePanel.classList.remove('tune-compact','tune-bar');tunePanel.style.width='';
  if(tune.panelPos){applyPanelPos();return;}
  var dir=document.querySelector('.direction-area').getBoundingClientRect(),act=actionsEl.getBoundingClientRect();
  var vw=window.innerWidth,vh=window.innerHeight,land=vw>vh;
  var gapL=Math.max(6,Math.round(dir.right)+8),gapR=Math.min(vw-6,Math.round(act.left)-8),avail=gapR-gapL;
  if(land&&avail>0){
   var w=tunePanel.offsetWidth||420;
   if(avail>=w){tunePanel.style.transform='none';tunePanel.style.bottom='auto';tunePanel.style.left=Math.round(gapL+(avail-w)/2)+'px';tunePanel.style.top=Math.max(6,Math.round((vh-tunePanel.offsetHeight)/2))+'px';return;}
   if(avail>=230){tunePanel.classList.add('tune-compact');tunePanel.style.width=avail+'px';tunePanel.style.transform='none';tunePanel.style.bottom='auto';tunePanel.style.left=gapL+'px';tunePanel.style.top=Math.max(6,Math.round((vh-tunePanel.offsetHeight)/2))+'px';return;}
   tunePanel.classList.add('tune-bar');tunePanel.style.transform='';tunePanel.style.left='';tunePanel.style.top='';tunePanel.style.bottom='2px';return;
  }
  tunePanel.style.transform='';tunePanel.style.left='';tunePanel.style.top='';tunePanel.style.bottom='';
 }
 tunePanel.addEventListener('pointerdown',function(e){if(e.target&&e.target.closest&&e.target.closest('input,button'))return;e.preventDefault();var r=tunePanel.getBoundingClientRect(),ox=r.left,oy=r.top,sx=e.clientX,sy=e.clientY;tunePanel.style.transform='none';tunePanel.style.bottom='auto';tunePanel.style.left=ox+'px';tunePanel.style.top=oy+'px';
  function mv(ev){var nx=ox+ev.clientX-sx,ny=oy+ev.clientY-sy;nx=Math.max(4,Math.min(window.innerWidth-tunePanel.offsetWidth-4,nx));ny=Math.max(4,Math.min(window.innerHeight-tunePanel.offsetHeight-4,ny));tunePanel.style.left=nx+'px';tunePanel.style.top=ny+'px';tune.panelPos={x:nx,y:ny};}
  function up(){document.removeEventListener('pointermove',mv);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',up);saveTune();}
  document.addEventListener('pointermove',mv);document.addEventListener('pointerup',up);document.addEventListener('pointercancel',up);
 },true);

 function nearPoint(el,x,y,pad){var r=el.getBoundingClientRect(),dx=Math.max(r.left-x,0,x-r.right),dy=Math.max(r.top-y,0,y-r.bottom);return Math.hypot(dx,dy)<=pad;}
 function snapTarget(x,y){
  var t=document.elementFromPoint(x,y);
  var hit=t&&t.closest?t.closest('.shoulders button[data-button],.actions button,#joystick,#dpad'):null;
  if(hit)return hit;
  var best=null,bestD=1e9,list=[];
  Array.prototype.forEach.call(document.querySelectorAll('.shoulders button[data-button]'),function(b){var r=b.getBoundingClientRect(),dx=Math.max(r.left-x,0,x-r.right),dy=Math.max(r.top-y,0,y-r.bottom),d=Math.hypot(dx,dy);if(d<bestD){bestD=d;best=b;}});
  if(best&&bestD<=46)return best;
  Array.prototype.forEach.call(document.querySelectorAll('.actions button'),function(b){var r=b.getBoundingClientRect(),dx=Math.max(r.left-x,0,x-r.right),dy=Math.max(r.top-y,0,y-r.bottom),d=Math.hypot(dx,dy);if(d<bestD){bestD=d;best=b;}});
  return best&&bestD<=30?best:null;
 }
 function startDrag(el,e){
  if(!el)return;e.preventDefault();e.stopPropagation();
  var kind=el.closest('.shoulders')?'sh':(el.id==='joystick'||el.id==='dpad'||el.classList.contains('joystick')||el.classList.contains('dpad')?'dir':'ab'),obj,ox,oy,sx=e.clientX,sy=e.clientY;
  if(kind==='sh'){var sk=el.getAttribute('data-button'),lt2=curTune();obj=lt2.shPos[sk]||(lt2.shPos[sk]={x:0,y:0});}
  else if(kind==='dir'){obj=curTune().stickPos;}
  else{var idx=Array.prototype.indexOf.call(actionsEl.children,el),offs2=curTune().abxy;obj=offs2[idx]||(offs2[idx]={x:0,y:0});}
  ox=obj.x||0;oy=obj.y||0;
  function mv(ev){obj.x=Math.round(ox+ev.clientX-sx);obj.y=Math.round(oy+ev.clientY-sy);el.style.left=obj.x+'px';el.style.top=obj.y+'px';}
  function up(){document.removeEventListener('pointermove',mv);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',up);saveTune();}
  document.addEventListener('pointermove',mv);document.addEventListener('pointerup',up,{passive:false});
  document.addEventListener('pointercancel',up);
 }
 controller.addEventListener('pointerdown',function(e){
  if(!editingMode)return;
  var el=(e.target&&e.target.closest)?e.target.closest('.shoulders button[data-button],.actions button,#joystick,#dpad'):null;
  if(!el)el=snapTarget(e.clientX,e.clientY);
  if(!el)return;
  startDrag(el,e);
 },true);
function scheduleLayout(){releaseAll();
  var vw=window.innerWidth,vh=window.innerHeight;
  if(vw!==lastVpW||vh!==lastVpH){lastVpW=vw;lastVpH=vh;markSizeDirty();}
  if(editingMode){if(layoutFrame!==null)return;layoutFrame=requestAnimationFrame(function(){layoutFrame=null;
   // 调参时只有真的翻转了横竖屏才重排，其余情况只挪面板，避免拖拽中被挤动
   var wantEdit=wantLandscape(),curEdit=controller.getAttribute('data-orient')==='land';
   if(wantEdit!==curEdit)applyScreen(false);
   placePanel();
  });return;}
  if(layoutFrame!==null)return;layoutFrame=requestAnimationFrame(function(){layoutFrame=null;
  var want=wantLandscape(),cur=controller.getAttribute('data-orient')==='land';
  if(want!==cur)applyScreen(false);else resizeControls();
  if(editingMode)placePanel();
 });}
 window.addEventListener('resize',scheduleLayout);window.addEventListener('orientationchange',scheduleLayout);if(window.visualViewport)window.visualViewport.addEventListener('resize',scheduleLayout);resizeControls();
})();
