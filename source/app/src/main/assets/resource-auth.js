(function(root){
 'use strict';
 function tvField(label){return root.NativeArcade?' data-account-keyboard="'+label+'"':'';}
 function createKeyboard(){
  var layer=null,id='',value='',cursor=0,masked=false,mode='lower',focused=null;
  function close(save,restore){
   var field=document.getElementById(id);layer.parentNode.removeChild(layer);layer=null;focused=null;
   if(field&&save){field.value=value;var event=document.createEvent('Event');event.initEvent('input',true,false);field.dispatchEvent(event);}
   id=value='';cursor=0;if(field&&restore!==false)field.focus();
  }
  function preview(){var text=masked?value.replace(/[\s\S]/g,'•'):value;
   layer.querySelector('.account-keyboard-before').textContent=text.slice(0,cursor);
   layer.querySelector('.account-keyboard-after').textContent=text.slice(cursor);
  }
  function edit(key){
   if(key==='done'||key==='cancel'){close(key==='done');return;}
   if(key==='case'||key==='symbols'){mode=key==='case'?(mode==='upper'?'lower':'upper'):(mode==='symbols'?'lower':'symbols');layout(key);return;}
   if(key==='cursor-left')cursor=Math.max(0,cursor-1);
   else if(key==='cursor-right')cursor=Math.min(value.length,cursor+1);
   else if(key==='delete'){if(cursor>0){value=value.slice(0,cursor-1)+value.slice(cursor);cursor--;}}
   else{value=value.slice(0,cursor)+key+value.slice(cursor);cursor+=key.length;}
   preview();
  }
  function layout(preferred){
   var letters=mode==='symbols'?['!@#$%^&*()','-_=+[]{}\\|',';:\'",.<>/?`~']:['qwertyuiop','asdfghjkl','zxcvbnm'];
   if(mode==='upper')letters=letters.map(function(row){return row.toUpperCase();});
   var rows=['1234567890'].concat(letters).map(function(row){return row.split('').map(function(c){return [c,c];});});
   rows.push([['case',mode==='upper'?'小写':'大写'],['symbols',mode==='symbols'?'字母':'符号'],[' ','空格'],['cursor-left','光标←'],['cursor-right','光标→'],['delete','删除'],['done','完成'],['cancel','取消']]);
   var keys=layer.querySelector('.account-keyboard-keys');keys.innerHTML='';
   var selected=null;rows.forEach(function(row){var line=document.createElement('div');line.className='account-keyboard-row';
    row.forEach(function(entry){var button=document.createElement('button');button.type='button';button.textContent=entry[1];button.setAttribute('data-key',entry[0]);line.appendChild(button);if(entry[0]===preferred)selected=button;});keys.appendChild(line);
   });(selected||keys.querySelector('button')).focus();
  }
  function open(field){
   if(!field||!field.id)return false;
   if(layer)return true;
   id=field.id;value=field.value;cursor=value.length;masked=field.type==='password';mode='lower';
   layer=document.createElement('div');layer.className='account-keyboard-layer';
   layer.innerHTML='<section class="account-keyboard" role="dialog" aria-modal="true" aria-labelledby="account-keyboard-title"><h2 id="account-keyboard-title"></h2><div class="account-keyboard-value"><span class="account-keyboard-before"></span><span class="account-keyboard-cursor" aria-hidden="true"></span><span class="account-keyboard-after"></span></div><div class="account-keyboard-keys"></div></section>';
   layer.querySelector('h2').textContent='输入'+(field.getAttribute('data-account-keyboard')||field.getAttribute('aria-label')||'文字');
   layer.addEventListener('focusin',function(e){if(e.target.tagName==='BUTTON')focused=e.target;});
   layer.addEventListener('click',function(e){if(e.target.tagName==='BUTTON')edit(e.target.getAttribute('data-key'));});
   document.body.appendChild(layer);preview();layout('q');return true;
  }
  function navigate(key){
   if(!layer)return false;
   if(key==='back'){close(false);return true;}
   var from=focused||layer.querySelector('button');
   if(key==='confirm'){from.click();return true;}
   if(key==='left'||key==='right'){var next=key==='left'?from.previousElementSibling:from.nextElementSibling;if(next)next.focus();return true;}
   var row=key==='up'?from.parentNode.previousElementSibling:from.parentNode.nextElementSibling;
   if(row){var bounds=from.getBoundingClientRect(),center=(bounds.left+bounds.right)/2,best=null,distance=Infinity;
    Array.prototype.forEach.call(row.children,function(button){var b=button.getBoundingClientRect(),d=Math.abs((b.left+b.right)/2-center);if(d<distance){best=button;distance=d;}});if(best)best.focus();}
   return true;
  }
  return {open:open,navigate:navigate,key:function(e,key,down){
   if(!layer)return false;
   e.preventDefault();if(!down)return true;
   var direction={ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right',Enter:'confirm',Escape:'back',Tab:e.shiftKey?'left':'right'}[key];
   if(direction){if(key!=='Enter'||!e.repeat)navigate(direction);}
   else if(key==='Backspace')edit('delete');
   else if(!e.ctrlKey&&!e.altKey&&!e.metaKey&&e.key&&e.key.length===1)edit(e.key);
   return true;
  },sync:function(){if(layer){if(!document.getElementById(id))close(false,false);else if(focused)focused.focus();}}};
 }
 root.ResourceAuth={createKeyboard:createKeyboard,create:function(session,env){
  var mode='login',registration=true,flow=null,timer=null,generation=0,error='',captcha=null,user='',busy=false,opened=false,assist=false,draft={};
  function field(id,label,type,value){return '<label>'+env.esc(label)+'<input id="'+id+'" data-focus="'+id+'" type="'+(type||'text')+'" value="'+env.esc(value||'')+'" autocomplete="off"'+tvField(label)+'></label>';}
  function input(id){var n=document.getElementById(id);return n?n.value:'';}
  // 记住已填写的账号密码，任何一次重绘都不会把输入清空。
  function capture(){['resource-auth-user','resource-auth-password','resource-auth-confirm','resource-auth-code'].forEach(function(id){var node=document.getElementById(id);if(node)draft[id]=node.value;});if(draft['resource-auth-user']!==undefined)user=draft['resource-auth-user'];}
  function wechat(){return env.wechat?env.wechat():null;}
  function stop(){generation++;clearTimeout(timer);var old=flow;flow=null;if(old)session.deviceCancel(old).catch(function(){});}
  function change(){capture();if(opened)env.change();}
  function image(){var own=generation;return session.api('/captchaImage').then(function(v){if(own===generation)captcha=v;});}
  // 只换验证码图片，不再重建二维码流程和整页。
  function refreshCaptcha(){if(busy)return true;busy=true;error='';image().then(function(){var node=document.querySelector('img.netplay-captcha');if(node&&captcha&&captcha.img)node.src='data:image/gif;base64,'+captcha.img;else change();},function(failure){error=failure.message;change();}).then(function(){busy=false;});return true;}
  function success(v){if(v.registered){user=v.username||user;mode='login';error='注册成功，请登录';stop();return prepare();}if(v.token){session.token=v.token;stop();opened=false;env.success();}}
  function poll(own){timer=setTimeout(function(){if(own!==generation||!flow||!opened)return;if(Date.now()>flow.localExpiry){flow=null;error='二维码已过期，请刷新';change();return;}session.deviceResult(flow).then(function(v){if(own!==generation||!opened)return;if(v.state==='SUCCESS')return success(v);if(v.state!=='PENDING')throw Error('二维码已失效，请刷新');poll(own);}).catch(function(e){if(own!==generation)return;error=e.message;if(flow&&Date.now()<flow.localExpiry)poll(own);change();});},2000);}
  // 联机页的扫码辅助：不占常驻空间，点按钮后在账号表单上覆盖显示大二维码。
  function assistLayer(b,e){
   var qrHtml;
   if(flow){var qr=root.qrcode(0,'M');qr.addData(flow.qrUrl);qr.make();qrHtml='<div class="resource-auth-qr">'+qr.createSvgTag({scalable:true,margin:2})+'</div>';}
   else qrHtml='<div class="netplay-qr-placeholder"><p role="status">'+(busy?'正在生成二维码…':'二维码暂不可用')+'</p></div>';
   var note='手机扫码后填写账号信息，电视会自动填入。二维码 120 秒内有效'+(error?'；'+e(error):'')+'。';
   return '<div class="netplay-auth-assist-layer" role="dialog" aria-label="手机扫码辅助填写"><div class="netplay-auth-assist-box"><div class="netplay-auth-assist-qr">'+qrHtml+'</div><div class="netplay-auth-assist-text"><h4>手机扫码辅助填写</h4><p>'+note+'</p><div class="netplay-auth-actions">'+b('刷新二维码','resource-auth-refresh','qr','',null,busy)+b('关闭','resource-auth-assist-close','','',null,false)+'</div></div></div></div>';
  }
  // 覆盖层出现后焦点要进到层内，关闭后回到「手机扫码」按钮，遥控器才走得通。
  function focusByKey(key){var nodes=document.querySelectorAll('[data-focus]');for(var i=0;i<nodes.length;i++)if(nodes[i].getAttribute('data-focus')===key){nodes[i].focus();return;}}
  function focusAssist(){var box=document.querySelector('.netplay-auth-assist-layer');var first=box&&box.querySelector('button:not(:disabled)');if(first)first.focus();}
  function prepare(){
   if(!opened)return Promise.resolve();
   stop();busy=true;captcha=null;change();var own=generation;
   var flowJob=session.deviceSession(mode).then(function(v){
    if(own!==generation){session.deviceCancel(v).catch(function(){});return;}
    v.localExpiry=Date.now()+v.expiresIn*1000;flow=v;poll(own);
   }).catch(function(e){if(own===generation)error=e.message;});
   var captchaJob=image().catch(function(){});
   Promise.all([flowJob,captchaJob]).then(function(){if(own===generation){busy=false;change();if(assist)focusAssist();}});
  }
  return {
   opened:function(){return opened;},mode:function(){return mode;},busy:function(){return busy;},assistOpen:function(){return assist;},capture:capture,
   open:function(){opened=true;assist=false;error='';return session.api('/app/arcade/auth/config').then(function(v){registration=v.registrationEnabled!==false;if(!registration)mode='login';},function(){}).then(prepare);},
   close:function(){opened=false;assist=false;stop();},
   // 切换联机服务器后，旧地址的图形验证码和二维码流程一律作废。
   reset:function(){captcha=null;flow=null;error='';draft={};user='';if(opened)return prepare();return Promise.resolve();},
   render:function(variant){
    var b=env.btn,e=env.esc,inline=variant==='inline';
    // 验证码行：输入框、图片、刷新按钮同一行，两页保持一致。联机页空间紧张，标签改成输入框占位符。
    var codeRow=captcha&&captcha.img?'<div class="netplay-auth-captcha'+(inline?' netplay-auth-captcha-compact':'')+'">'+(inline?'':'<label for="resource-auth-code">图形验证码</label>')+'<div class="netplay-auth-captcha-controls"><input id="resource-auth-code" data-focus="resource-auth-code" type="text" value="'+e(draft['resource-auth-code']||'')+'" placeholder="'+(inline?'图形验证码':'')+'" aria-label="图形验证码" autocomplete="off"'+tvField('图形验证码')+'><img class="netplay-captcha" src="data:image/gif;base64,'+e(captcha.img)+'" alt="图形验证码">'+b('刷新','resource-auth-refresh','captcha','netplay-auth-refresh',null,busy)+'</div></div>':'';
    var hint=error||(busy?'正在准备…':'');
    if(inline&&!hint)hint='';
    else if(!hint)hint=mode==='register'?'填写账号信息完成注册，可返回登录后用手机扫码辅助填写':'填写账号信息，或用手机扫码辅助填写';
    var html='<h3>'+(inline?'账号':'游戏厅账号')+(mode==='register'?'注册':'登录')+'</h3>'+(hint?'<p class="notice" role="status">'+e(hint)+'</p>':'');
    html+='<div class="netplay-auth-grid">';
    html+='<section class="netplay-auth-col netplay-auth-form-col"><div class="netplay-form netplay-auth-form">'+field('resource-auth-user','账号','text',user)+field('resource-auth-password','密码','password',draft['resource-auth-password'])+(mode==='register'?field('resource-auth-confirm','确认密码','password',draft['resource-auth-confirm']):'')+codeRow+'<div class="netplay-auth-actions">'+b(mode==='register'?'注册':'登录','resource-auth-submit','','primary',null,busy)+b(mode==='login'?'切换注册':'返回登录','resource-auth-mode','','netplay-auth-mode',null,busy||!registration)+(inline?b('手机扫码','resource-auth-assist','','netplay-auth-assist-toggle',null,busy):'')+(root.NativeArcade?b('屏幕键盘','screen-keyboard','account','netplay-auth-mode',null,busy):'')+'</div><p class="netplay-auth-note">密码和登录凭证不会写入存档或备份。</p></div></section>';
    var wx=wechat();
    // 账号页保留右侧二维码栏；联机页改成按钮 + 覆盖层，避免压缩输入框高度。
    if(!inline){
     html+='<section class="netplay-auth-col netplay-auth-qr-col"><div class="netplay-auth-card"><div class="netplay-auth-assist-qr">';
     if(flow){var qr=root.qrcode(0,'M');qr.addData(flow.qrUrl);qr.make();html+='<div class="netplay-payment-qr resource-auth-qr">'+qr.createSvgTag({scalable:true,margin:2})+'</div>';}
     else html+='<div class="netplay-qr-placeholder"><p role="status">'+(busy?'正在生成二维码…':'二维码暂不可用')+'</p></div>';
     html+='</div><div class="netplay-auth-assist-text"><h4>手机扫码辅助填写</h4><p class="netplay-auth-card-note">手机扫码后填写账号信息，电视自动接收结果。二维码 120 秒内有效。</p><div class="netplay-auth-actions">'+b('刷新二维码','resource-auth-refresh','qr','',null,busy)+'</div></div></div>';
     if(env.wechatEnabled&&env.wechatEnabled()&&wx)html+='<div class="netplay-auth-card netplay-auth-wechat-card">'+wx.render(true)+'</div>';
     html+='</section>';
    }
    html+='</div>';
    if(inline&&assist)html+=assistLayer(b,e);
    return html;
   },
   action:function(name,arg){
    var wx=wechat();if(wx&&env.wechatEnabled&&env.wechatEnabled()&&wx.action(name))return true;
    if(name.indexOf('resource-auth-')!==0)return false;
    if(name==='resource-auth-back'){this.close();env.back();return true;}
    if(name==='resource-auth-assist-close'){capture();assist=false;error='';change();focusByKey('resource-auth-assist:');return true;}
    if(busy)return true;
    if(name==='resource-auth-assist'){capture();assist=!assist;error='';if(assist&&!flow)prepare();else change();if(assist)focusAssist();return true;}
    if(name==='resource-auth-mode'){capture();assist=false;mode=mode==='login'?'register':'login';error='';prepare();}
    else if(name==='resource-auth-refresh'){if(arg==='qr'){capture();prepare();}else refreshCaptcha();}
    else if(name==='resource-auth-submit'){user=input('resource-auth-user').trim();var password=input('resource-auth-password'),confirm=input('resource-auth-confirm'),code=input('resource-auth-code');if(!user||!password){error='请填写账号和密码';change();return true;}if(mode==='register'&&password!==confirm){error='两次密码不一致';change();return true;}busy=true;error='';var own=generation;var job=mode==='register'?session.api('/app/arcade/auth/register','POST',{username:user,password:password,confirmPassword:confirm,code:code,uuid:captcha&&captcha.uuid||''}).then(function(){return {registered:true,username:user};}):session.api('/app/arcade/auth/login','POST',{username:user,password:password,code:code,uuid:captcha&&captcha.uuid||''});job.then(function(v){if(own===generation)return success(v);}).catch(function(e){if(own!==generation)return;error=e.message;return image().catch(function(){});}).then(function(){if(own===generation){busy=false;change();}});}
    return true;
   }
  };
 }};
}(window));
