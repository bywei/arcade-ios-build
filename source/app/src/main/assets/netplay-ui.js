(function(root){
 'use strict';
 root.NetplayUI={create:function(env){
  var state=env.state,error='',pending=null,busy=false,captcha=null,wechatEnabled=false,wechatConfigId=0,server='https://childhood.kugent.com/prod-api';
  function voiceControls(){var button=document.getElementById('netplay-voice');if(button){button.style.display=session&&session.active&&state.page==='playing'?'':'none';button.textContent=session&&session.voice.enabled?'关闭语音':'开启语音';}}
  var loginDraft={};
  // 登录状态在本机保留 90 天，避免每次开电视都要重新输入账号密码。
  var loginKey='netplay-login:v1',loginTTL=90*24*60*60*1000;
  function saveLogin(){if(!root.Store||!root.Store.set)return;root.Store.set(loginKey,{token:session.token,base:server,time:Date.now()}).catch(function(){});}
  function clearLogin(){if(!root.Store||!root.Store.set)return;root.Store.set(loginKey,null).catch(function(){});}
  function restoreLogin(){if(!root.Store||!root.Store.get)return;root.Store.get(loginKey).then(function(saved){if(!saved||!saved.token||saved.base!==server)return;if(Date.now()-(saved.time||0)>loginTTL){clearLogin();return;}session.configure(server,saved.token);redraw();},function(){});}
  function redraw(){voiceControls();if(state.page==='netplay'){if(session.token)loginDraft={};else ['netplay-user','netplay-password','netplay-code'].forEach(function(id){var node=document.getElementById(id);if(node)loginDraft[id]=node.value;});var active=document.activeElement,keep=active&&active.getAttribute&&active.getAttribute('data-focus'),inside=active&&active.closest&&active.closest('main');env.render((inside&&keep)||(session.token?'':'netplay-login:'));}}
  var session=new root.NetplaySession(env.engine,{onChange:function(){if(session.active&&session.client&&session.client.state!=='RUNNING'&&!state.loading){state.page='netplay';state.paused=false;}redraw();},onError:function(message){error=message;redraw();},onPlaying:function(){state.page='playing';state.paused=false;state.loading=false;env.render();env.scale();voiceControls();},onLeft:function(){if(state.page==='netplay'||state.page==='playing'){state.page=state.current?'detail':'settings';state.paused=false;env.render('start:');}}});
  session.configure(server,'');restoreLogin();
  var authOnly=false,authDone=null;
  var auth=root.ResourceAuth.create(session,{esc:env.esc,btn:env.btn,change:redraw,back:function(){authOnly=false;authDone=null;state.page=state.current?'detail':'settings';env.render('start:');},success:function(){saveLogin();authOnly=false;var done=authDone;authDone=null;if(done)done();else redraw();},wechat:function(){return wechat;},wechatEnabled:function(){return wechatEnabled;}});
  var billing=NetplayBilling.create(session,{esc:env.esc,btn:env.btn,change:redraw,confirm:function(title,body,yes){env.dialog(title,body,[{text:'确认',fn:yes},{text:'取消',primary:true,fn:redraw}],1);}});
  var social=NetplaySocial.create(session,{esc:env.esc,btn:env.btn,change:redraw,currentGame:function(){return state.current;},join:function(room){launch(room,false);},confirm:function(title,body,yes){env.dialog(title,body,[{text:'确认',fn:yes},{text:'取消',primary:true,fn:redraw}],1);}});
  var wechat=NetplayWechat.create(session,{esc:env.esc,btn:env.btn,change:redraw,confirm:function(title,body,yes){env.dialog(title,body,[{text:'确认绑定',fn:yes},{text:'取消',primary:true,fn:redraw}],1);}});
  function input(id){var node=document.getElementById(id);return node?node.value.trim():'';}
  // 刷新验证码只换图片，避免整页重新渲染导致输入内容、焦点和滚动位置丢失。
  function refreshCaptcha(){if(busy)return;busy=true;session.configure(server,session.token);session.api('/captchaImage').then(function(value){captcha=value;var image=document.querySelector('img.netplay-captcha');if(image&&value&&value.img){image.src='data:image/gif;base64,'+value.img;}else{redraw();}},function(failure){error=failure.message;if(env.toast)env.toast(error);redraw();}).then(function(){busy=false;});}
  function field(id,label,type,value){return '<label>'+env.esc(label)+'<input id="'+id+'" data-focus="'+id+'" type="'+(type||'text')+'" value="'+env.esc(value||'')+'" autocomplete="off"></label>';}
  function work(fn){busy=true;error='';return Promise.resolve().then(fn).catch(function(failure){error=failure.message;if(env.toast)env.toast(error);}).then(function(){busy=false;redraw();});}
  function refreshWechat(){var own=++wechatConfigId,base=session.base;wechatEnabled=false;return session.api('/app/arcade/auth/wechat/config').then(function(value){if(own===wechatConfigId&&base===session.base)wechatEnabled=!!value&&value.enabled===true;},function(){}).then(function(){if(own===wechatConfigId)redraw();});}
  function launch(room,watch){if(!session.token){error='请先登录联机账号';redraw();return;}pending={room:room,watch:watch};env.start();}
  function leave(){env.dialog('离开联机房间？','<p>本机原有存档会保留。房主离开后房间将结束。</p>',[{text:'离开',fn:function(){work(function(){return session.leave();});}},{text:'取消',primary:true,fn:redraw}],1);}
  return {
   session:session,rememberAuthInput:auth.capture,
   authenticate:function(done){authDone=done;authOnly=true;state.page='netplay';refreshWechat();auth.open();env.render();},
   pending:function(){return !!pending;},
   loaded:function(){var value=pending;pending=null;state.page='netplay';state.loading=false;state.paused=false;env.render();return session.open(value.room,value.watch);},
   failed:function(message){pending=null;error=message;},
   pause:function(){if(!session.active)return false;session.pause();return true;},
   back:function(){if(state.page!=='netplay')return false;if(authOnly){auth.close();authOnly=false;authDone=null;state.page=state.current?'detail':'settings';env.render('start:');return true;}if(auth.assistOpen()){auth.action('resource-auth-assist-close');return true;}if(billing.opened()){billing.close();return true;}if(social.opened()){social.close();return true;}if(wechat.opened()){wechat.close();return true;}if(session.active)leave();else{loginDraft={};state.page=state.current?'detail':'settings';env.render('start:');}return true;},
   render:function(){if(authOnly)return env.title('游戏厅账号')+'<main class="netplay-layout netplay-auth-layout"><section class="cartridge netplay-panel netplay-auth-panel">'+auth.render()+'</section></main>';var b=env.btn,e=env.esc,client=session.client,active=session.active;
    if(wechat.opened()&&session.token)return env.title('微信授权')+'<main class="netplay-layout"><section class="cartridge netplay-panel">'+wechat.render()+'</section></main>';
    if(social.opened())return env.title('好友与联机排行')+'<main class="netplay-layout"><section class="cartridge netplay-panel">'+social.render()+'</section></main>';
    if(billing.opened())return env.title('联机会员')+'<main class="netplay-layout netplay-billing-layout"><section class="cartridge netplay-panel netplay-billing-panel">'+billing.render()+'</section></main>';
    var hall=false,body='<p class="netplay-status" role="status" aria-live="polite">'+e(busy?'正在处理，请稍候…':session.status)+'</p>'+(error?'<p class="notice" role="alert">'+e(error)+'</p>':'');
    if(active&&!client){body+='<p>正在准备连接，原有进度会保留。</p>'+b('取消联机','netplay-leave');}
    else if(active&&client){body+='<h3>'+e(state.current&&state.current.title||'网络联机')+'</h3><p>房间号：<strong>'+e(client.roomId||'正在分配…')+'</strong> · '+(client.seat?client.seat+'P':'观战')+'</p><div class="netplay-members">'+session.members.map(function(member){return '<div class="cartridge"><strong>'+e(member.seat?member.seat+'P':'观战')+'</strong><span>'+e(member.role==='HOST'?'房主':'成员 '+member.memberId)+'</span><small>'+(member.connected?(member.ready?'已准备':'已连接'):'断线，保留座位中')+'</small></div>';}).join('')+'</div><p>联机期间暂停会通知房间成员；画面设置仍保留本机偏好，金手指与 AI 队友不参与联机。</p><div class="buttons">';
     if(client.state==='WAITING'&&client.seat)body+=b('准备','netplay-ready','','primary')+(client.seat===1?b('开始联机','netplay-start'):'');
     if(client.state==='PAUSED'&&client.seat===1)body+=b('同步并继续','netplay-resume','','primary');
     body+=b('邀请好友','netplay-social')+b(session.voice.enabled?'关闭语音':'开启语音','netplay-voice')+(session.voice.enabled?b(session.voice.muted?'取消静音':'麦克风静音','netplay-voice-mute'):'')+b('离开房间','netplay-leave')+'</div>';
    }else{
     hall=true;var side='',room='';
     if(state.developerMode)side+='<div class="netplay-form">'+field('netplay-server','联机服务器','url',server)+b('保存地址','netplay-configure')+'</div>';
     if(!session.token)side+='<div class="netplay-auth-inline'+(auth.mode&&auth.mode()==='register'?' is-register':'')+'">'+auth.render('inline')+'</div>';
     else side+='<p class="netplay-signed-in">已登录 · '+(wechatEnabled?b('绑定微信','netplay-wechat'):'')+b('好友与邀请','netplay-social')+b('会员与套餐','netplay-membership')+b('退出账号','netplay-logout')+'</p>';
     if(state.current)room+='<h3>当前游戏：'+e(state.current.title)+'</h3><div class="buttons">'+b('创建双人房间','netplay-create','','primary',null,busy||!session.token)+'</div><div class="netplay-form netplay-room-form">'+field('netplay-room','输入房间号')+b('加入游玩','netplay-join')+b('加入观战','netplay-watch')+b('刷新房间','netplay-list')+'</div>';
     else room+='<p class="netplay-login-help">联机游玩：从游戏详情进入“网络联机”，双方需使用相同游戏和匹配的核心。</p>';
     room+='<div class="netplay-room-list">'+(session.rooms.length?'':'<p class="netplay-room-empty">暂无房间，可直接创建双人房间或输入房间号加入。</p>')+session.rooms.map(function(room){return '<div class="setting-row"><span><strong>'+e(room.roomId)+'</strong><small>'+e(room.state)+' · '+room.members+' 位成员'+'</small></span><span>'+b('加入','netplay-room-join',room.roomId)+b('观战','netplay-room-watch',room.roomId)+'</span></div>';}).join('')+'</div>';
     body+='<div class="netplay-body'+(session.token?' single':'')+'"><section class="netplay-col netplay-col-account">'+side+'</section><section class="netplay-col netplay-col-room">'+room+'</section></div>';
    }
    return env.title('网络联机')+'<main class="netplay-layout"><section class="cartridge netplay-panel'+(!session.token&&!active?' netplay-login-panel':'')+(hall?' netplay-hall-panel':'')+'">'+body+'</section></main>';
   },
   action:function(name,arg){
    if(authOnly&&['home','settings','search','detail','about'].indexOf(name)>=0){auth.close();authOnly=false;authDone=null;}
    if(auth.action(name,arg))return true;
    if(name==='netplay'){if(state.current&&root.ArcadeLib.isHandheld(state.current)){error='GBA 交换和对战需要专用联机线协议，当前不支持';}state.page='netplay';refreshWechat();if(!session.token){session.configure(server,session.token);if(!auth.opened())auth.open();}env.render(session.token?'netplay-membership:':'resource-auth-user');return true;}
    if(!session.active&&['home','settings','search'].indexOf(name)>=0){if(billing.opened())billing.close();if(social.opened())social.close();if(wechat.opened())wechat.close();loginDraft={};}
    if(session.active&&['home','settings','search'].indexOf(name)>=0){leave();return true;}
    if(name==='netplay-wechat'&&!wechatEnabled)return true;
    if(billing.action(name,arg)||social.action(name,arg)||wechat.action(name,arg))return true;if(name.indexOf('netplay-')!==0)return false;if(busy)return true;
    if(name==='netplay-voice'){work(function(){return session.toggleVoice();});}
    else if(name==='netplay-voice-mute'){session.voice.mute();redraw();}
    else if(name==='netplay-configure'){if(!state.developerMode)return true;work(function(){var value=root.NetplaySession.baseUrl(input('netplay-server'));session.configure(value,value===server?session.token:'');if(value!==server){captcha=null;if(auth.reset)auth.reset();}server=value;refreshWechat();session.update('服务器地址已保存（仅本次运行）');});}
    else if(name==='netplay-captcha'){refreshCaptcha();}
    else if(name==='netplay-login'){var user=input('netplay-user'),password=(document.getElementById('netplay-password')||{}).value||'',code=input('netplay-code');work(function(){session.configure(server,'');return session.login(user,password,code,captcha&&captcha.uuid||'').then(function(value){loginDraft={};saveLogin();if(wechat.opened())wechat.close();return value;});});}
    else if(name==='netplay-logout'){work(function(){return session.api('/app/arcade/auth/logout','POST',{}).catch(function(){}).then(function(){session.token='';session.rooms=[];clearLogin();auth.close();session.configure(server,'');auth.open();session.update('已退出账号');});});}
    else if(name==='netplay-create')launch(null,false);
    else if(name==='netplay-join'||name==='netplay-watch'){var room=input('netplay-room');if(!/^[a-zA-Z0-9_-]{4,80}$/.test(room)){error='请输入有效房间号';redraw();}else launch(room,name==='netplay-watch');}
    else if(name==='netplay-room-join'||name==='netplay-room-watch')launch(arg,name==='netplay-room-watch');
    else if(name==='netplay-list')work(function(){return session.list();});
    else if(name==='netplay-ready'){try{session.ready();}catch(failure){error=failure.message;redraw();}}
    else if(name==='netplay-start'){try{session.start();}catch(failure){error=failure.message;redraw();}}
    else if(name==='netplay-resume'){try{session.resume();}catch(failure){error=failure.message;redraw();}}
    else if(name==='netplay-leave')leave();
    return true;
   }
  };
 }};
}(window));
