(function(root){
 'use strict';
 root.LanRemoteUI={create:function(env){
  var state=env.state,nativeBridge=root.NativeArcade||null,info={},bluetooth={},timer=null,frame=null,origin=null,phoneExitFocus=null;
  function read(value){try{return typeof value==='string'?JSON.parse(value):value||{};}catch(ignore){return {};}}
  function caps(){return read(nativeBridge&&nativeBridge.inputCapabilities?nativeBridge.inputCapabilities():'{}');}
  function phone(){var c=caps();return !!(nativeBridge&&nativeBridge.phonePadPage&&c.touchSupported&&c.televisionMode===false);}
  function sessions(){return info.sessions||((info.state==="connected"||info.state==="pending")?[{id:"",device:info.device,player:info.player,transport:info.transport,approved:info.approved||info.state==="connected"}]:[]);}
  function refresh(){if(!nativeBridge)return;info=read(nativeBridge.lanRemoteStatus());bluetooth=read(nativeBridge.bluetoothPadStatus?nativeBridge.bluetoothPadStatus(true):'{}');}
  function poll(){clearTimeout(timer);if(state.page!=='lan-remote')return;timer=setTimeout(function(){
   var previous=JSON.stringify([info.state,info.sessions,info.physical,info.localPlayerLimit,info.device,info.transport,info.error,info.url,bluetooth.listening,bluetooth.enabled,bluetooth.error]),before=info.state;
   refresh();
   if(previous!==JSON.stringify([info.state,info.sessions,info.physical,info.localPlayerLimit,info.device,info.transport,info.error,info.url,bluetooth.listening,bluetooth.enabled,bluetooth.error])){
    var pending=sessions().filter(function(c){return !c.approved;})[0],focused=env.focusedKey&&env.focusedKey();
    if(pending&&before!=='pending'&&(!focused||focused==='lan-remote-restart:'))env.render('lan-remote-reject:'+pending.id);
    else env.change();
   }
   poll();
  },350);}
  function start(regenerate){
   refresh();
   if(nativeBridge){
    var result=read(regenerate&&nativeBridge.lanRemoteRefresh?nativeBridge.lanRemoteRefresh():!info.running?nativeBridge.lanRemoteStart():null);
    refresh();if(result.error)info.error=result.error;
   }
   poll();
  }
  function stop(){clearTimeout(timer);timer=null;if(nativeBridge)nativeBridge.lanRemoteStop();info={};bluetooth={};}
  function closePhone(){
   if(!frame)return false;
   var child=frame.contentWindow;if(child&&child.ArcadePhonePadClose)child.ArcadePhonePadClose();
   nativeBridge.phonePadPage(false);frame.parentNode.removeChild(frame);frame=null;
   if(phoneExitFocus&&phoneExitFocus.focus&&document.contains(phoneExitFocus))phoneExitFocus.focus();
   return true;
  }
  function open(){
   if(phone()){
    if(frame)return;
    phoneExitFocus=document.activeElement;nativeBridge.phonePadPage(true);
    frame=document.createElement('iframe');frame.className='phone-pad-frame';frame.title='虚拟手柄';
    frame.setAttribute('allow','camera');
    frame.src='remote/index.html?app=1';document.body.appendChild(frame);frame.focus();return;
   }
   origin={page:state.page,section:state.settingsSection};
   state.page='lan-remote';start(false);
   env.render(info.url?'lan-remote-restart:':bluetooth.supported?'lan-remote-bluetooth:':'lan-remote-restart:');
  }
  function back(){
   if(closePhone())return true;
   if(state.page!=='lan-remote')return false;
   refresh();if(sessions().some(function(c){return c.approved;})){clearTimeout(timer);timer=null;}else stop();
   state.page=origin?origin.page:'settings';state.settingsSection=origin?origin.section:'controllers';env.render(state.page==='playing'?'pause-controller-seats':'lan-remote:');return true;
  }
  function label(){
   if(phone())return '虚拟手柄';
   if(state.page!=='lan-remote')refresh();
   var count=sessions().filter(function(c){return c.approved;}).length;if(count)return count+' 部手机已连接';
   return '连接手机手柄';
  }
  function qr(url){if(!url||!root.qrcode)return '';try{var code=root.qrcode(0,'M');code.addData(url);code.make();return '<div class="lan-remote-qr">'+code.createImgTag(4,16,'手机手柄配对二维码')+'</div>';}catch(ignore){return '';}}
  function render(){
   var e=env.esc,b=env.btn;
   var lan='<section class="pad-pair-column pad-pair-lan">'+qr(info.url)+
    '<div class="pad-pair-copy"><h3>局域网扫码</h3><p>手机和电视连到同一网络后扫码。</p>'+
    (info.url?'<p><strong>'+e(info.host+':'+info.port)+'</strong> · 配对码 <strong>'+e(info.code||'')+'</strong></p>':'<p role="status">'+e(info.error||'暂无局域网地址，连接网络后重试。')+'</p>')+
    '<div class="setting-actions">'+b(info.url?'刷新二维码':'重新检测','lan-remote-restart')+
    (info.url?b('手动连接说明','lan-remote-address'):'')+'</div></div></section>';
   var bt='<section class="pad-pair-column"><h3>蓝牙连接</h3><p>无需 Wi-Fi。手机打开「虚拟手柄 → 蓝牙连接」，选择这台电视。</p>'+
    '<p>电视：<strong>'+e(bluetooth.name||'当前电视')+'</strong></p>'+
    '<p role="status">'+e(bluetooth.error||(bluetooth.listening?'等待手机连接…':bluetooth.supported?'完成系统蓝牙配对后即可连接。':nativeBridge?'此电视未检测到可用蓝牙。':'电脑预览不连接蓝牙。'))+'</p>'+
    '<div class="setting-actions">'+b(bluetooth.listening?'断开并停止蓝牙':bluetooth.permission&&!bluetooth.enabled?'开启蓝牙':'开始蓝牙配对','lan-remote-bluetooth','','',null,!bluetooth.supported)+'</div></section>';
   var all=sessions(),physical=info.physical||[],seats=[],limit=info.localPlayerLimit||4;
   for(var p=1;p<=4;p++){
    var entry=all.concat(physical).filter(function(c){return Number(c.player)===p;})[0];
    seats.push('<div class="pad-seat"><strong>'+p+'P</strong><span>'+e(entry?entry.device||'手柄':'空闲')+'</span><small>'+e(entry?(entry.transport==='physical'?'实体手柄':entry.transport==='bluetooth'?'蓝牙':'局域网')+(p>limit?' · 当前游戏等待':''):'等待连接')+'</small>'+(entry&&entry.transport!=='physical'?b('断开','lan-remote-disconnect',entry.id):'')+'</div>');
   }
   var pending=all.filter(function(c){return !c.approved;}).map(function(c){return '<div class="pad-pending"><span>'+e(c.device)+' 请求连接</span>'+b('拒绝','lan-remote-reject',c.id)+b('允许','lan-remote-approve',c.id,'primary')+'</div>';}).join('');
   var count=all.filter(function(c){return c.approved;}).length+physical.length;
   return env.title('连接手机手柄',origin&&origin.page==='playing'?'暂停菜单':null,'玩家席位 '+count+'/4')+'<main class="lan-remote-page cartridge"><div class="pad-pair-columns">'+lan+bt+'</div><div class="pad-seat-grid">'+seats.join('')+'</div>'+(pending?'<div class="pad-pending-list">'+pending+'</div>':'')+'<div class="lan-remote-actions pad-pair-footer">'+b('返回','back')+'</div></main>';
  }
  function action(name,arg){
   if(name==='lan-remote'){if(state.page!=='lan-remote')open();return true;}
   if(name==='lan-remote-start'||name==='lan-remote-restart'){start(name==='lan-remote-restart');env.render('lan-remote-restart:');return true;}
   if(name==='lan-remote-address'){if(env.dialog){
    var addresses=info.addresses&&info.addresses.length?info.addresses:[info.host];
    env.dialog('手动连接','<p>在手机 App 或浏览器输入电视地址，再填写配对码。</p>'+addresses.map(function(address){return '<p>'+env.esc(address+':'+info.port)+'</p>';}).join('')+'<p>配对码 '+env.esc(info.code||'')+'</p>',[{text:'返回',primary:true,fn:function(){env.render('lan-remote-address:');}}],0,'','lan-remote-address:');
   }return true;}
   if(name==='lan-remote-bluetooth'){if(nativeBridge){if(bluetooth.listening)nativeBridge.bluetoothPadStop();else nativeBridge.bluetoothPadPrepare(true);}poll();return true;}
   if(name==='lan-remote-approve'){if(nativeBridge){if(arg&&nativeBridge.lanRemoteApproveSession)nativeBridge.lanRemoteApproveSession(arg);else nativeBridge.lanRemoteApprove();}refresh();env.render('lan-remote-restart:');return true;}
   if(name==='lan-remote-reject'||name==='lan-remote-disconnect'||name==='lan-remote-stop'){
    var target=info.transport==='bluetooth'?'lan-remote-bluetooth:':'lan-remote-restart:';
    if(nativeBridge&&arg&&nativeBridge.remotePadDisconnectSession)nativeBridge.remotePadDisconnectSession(arg);else if(nativeBridge&&nativeBridge.remotePadDisconnect)nativeBridge.remotePadDisconnect();else stop();
    refresh();env.render(target);poll();return true;
   }
   return false;
  }
  root.ArcadePhonePadEvent=function(attempt,json){if(frame&&frame.contentWindow.ArcadePhonePadEvent)frame.contentWindow.ArcadePhonePadEvent(attempt,json);};
  root.ArcadeExitPhonePad=closePhone;
  root.ArcadeRemotePadPause=function(pairing){if(frame&&frame.contentWindow.ArcadePhonePadPause)frame.contentWindow.ArcadePhonePadPause(pairing);};
  root.ArcadeRemotePadResume=function(){if(state.page==='lan-remote'&&!frame){refresh();if(!info.running)start(false);env.change();}};
  return {open:open,back:back,render:render,action:action,label:label,stop:stop};
 }};
}(window));
