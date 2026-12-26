(function(root){
 'use strict';
 // 联机会员：电视端用扫码（二维码），手机端在应用内打开支付宝手机网站收银台，付完回来自动收口。
 root.NetplayBilling={create:function(session,env){var opened=false,member=null,order=null,qr=null,payUrl=null,error='',busy=false,timer=null,history=[],keys={};
  function change(){env.change();}
  function clean(failure){var text=String(failure&&failure.message!=null?failure.message:(failure==null?'':failure));return /^class |^java\.|Exception|java\.sql|java\.time|\bat ([\w$]+\.)+[\w]+\(/.test(text)?'服务器处理请求时出错，请稍后重试':text;}
  // 业务错误码直译，避免把 PAYMENT_CHANNEL_LOCKED 这类内部码丢给用户看。
  var CODES={PAYMENT_PREPARING_RETRY:'支付信息还在准备，请等几秒再试。',PAYMENT_CHANNEL_LOCKED:'这个订单已经按扫码发起过，请在订单里继续扫码付款，或重新下单。',PAYMENT_WAP_UNSUPPORTED:'当前支付渠道不支持应用内付款，请改用扫码支付。',PAYMENT_UNAVAILABLE:'支付渠道暂时不可用，请稍后重试。',ORDER_NOT_PAYABLE:'订单已失效，请重新下单。',PAYMENT_CHANNEL_NOT_CONFIGURED:'服务器还没有配置这种支付渠道。',ORDER_RATE_LIMIT:'待付款订单太多了，先处理已有订单再下单。',BILLING_DISABLED_FREE_PLAY:'服务器当前开启免费联机，不需要购买套餐。'};
  function describe(failure){var text=String(failure&&failure.message!=null?failure.message:(failure==null?'':failure));return CODES[text]||clean(failure);}
  function work(fn){busy=true;error='';return Promise.resolve().then(fn).catch(function(failure){error=describe(failure);}).then(function(){busy=false;change();});}
  function bridge(){try{return root.NativeArcade||(env&&env.native)||null;}catch(ignore){return null;}}
  function television(){try{var node=bridge();return !!(node&&node.isTelevision&&node.isTelevision());}catch(ignore){return false;}}
  // 只有手机端且原生桥能开收银台时才走端内闭环；浏览器和电视端都继续用二维码。
  function inAppPay(){var node=bridge();return !television()&&!!(node&&node.openPayUrl);}
  function refresh(){return session.api('/app/arcade/billing/membership').then(function(value){member=value;});}
  function poll(number,count){clearTimeout(timer);if(!opened)return;timer=setTimeout(function(){session.api('/app/arcade/billing/orders/'+number).then(function(value){if(!opened)return;order=value;if(value.status==='PAID'||value.status==='REFUNDED'){if(value.status==='PAID')keys={};qr=null;payUrl=null;refresh().then(change);return;}change();if(count<120)poll(number,count+1);}).catch(function(failure){error=describe(failure);change();});},5000);}
  function openPortal(url){var node=bridge();payUrl=url;if(!url||!node||!node.openPayUrl){error='没有拿到收银台地址，请稍后重试';return;}try{node.openPayUrl(url,order?order.order_no:'');}catch(failure){error=describe(failure);}poll(order.order_no,0);}
  function plans(){var b=env.btn,e=env.esc,portal=inAppPay();return '<div class="netplay-plans">'+member.plans.filter(function(plan){return plan.enabled;}).map(function(plan){
    return '<section class="cartridge netplay-plan"><h4>'+e(plan.title)+'</h4><p class="netplay-plan-price">¥'+(plan.amountFen/100).toFixed(2)+' / '+(Number(plan.days)===-1?'永久有效':plan.days+' 天')+'</p><div class="netplay-plan-actions">'+member.channels.filter(function(channel){return !portal||channel!=='wechat';}).map(function(channel){return b(channel==='wechat'?'微信支付':'支付宝','netplay-buy',plan.id+'|'+channel,'',null,busy);}).join('')+'</div></section>';}).join('')+'</div>';}
  // 收银台关掉或失败时原生会回调这里：带消息就展示，能对上订单就立刻查一次，不必干等 5 秒。
  root.NetplayPayClosed=function(number,message){if(message)error=String(message);if(order&&number&&order.order_no===number)qr=null;if(!opened)return;change();if(order&&number&&order.order_no===number)poll(number,0);};
  return {
   opened:function(){return opened;},close:function(){opened=false;clearTimeout(timer);change();},
   render:function(){var b=env.btn,e=env.esc;if(!member)return '<p role="status">正在读取会员信息…</p>';
    var out='<div class="netplay-billing-head"><h3>联机会员</h3><p>'+(member.free?'当前免费联机，无需购买套餐。':member.hostAllowed?(member.permanent?'永久会员，长期有效':'会员有效至 '+e(new Date(member.expiresAt).toLocaleString())):'当前没有有效的房主权益。')+'</p>'+(error?'<p class="notice" role="alert">'+e(error)+'</p>':'')+(busy?'<p role="status">正在处理，请稍候…</p>':'')+'</div>';
    if(qr){var image=root.qrcode(0,'M');image.addData(qr);image.make();out+='<div class="netplay-payment-qr">'+image.createSvgTag({scalable:true,margin:2})+'<p>请使用对应支付软件扫码；可以关闭此页面，付款结果会由服务器保存。</p></div>';}
    else if(payUrl)out+='<div class="netplay-payment-portal"><p>已在应用内打开支付宝收银台。付款完成后回到游戏厅，这里会自动确认。</p>'+b('重新打开收银台','netplay-reopen','','',null,busy)+'</div>';
    if(order)out+='<div class="setting-row netplay-order-row"><span><strong>订单 '+e(order.order_no)+'</strong><small>¥'+(order.amount_fen/100).toFixed(2)+' · '+e({PENDING:'等待付款',PAID:'已付款，会员已开通',REFUNDING:'退款处理中',REFUNDED:'已退款'}[order.status]||order.status)+'</small></span>'+b('检查结果','netplay-payment-check',order.order_no)+(order.status==='PAID'?b('申请退款','netplay-refund',order.order_no):'')+'</div>';
    if(!member.free&&!member.channels.length)out+='<p class="notice" role="alert">服务器已开启收费，但尚未配置可用支付渠道，请联系维护者。</p>';
    if(!member.free)out+=plans()+'<p class="netplay-billing-note">价格以服务器订单为准；付款经服务器核验后生效。七天内未使用的订单可申请退款，创建或使用付费房间后不可退款。</p>';
    if(history.length)out+='<h4>最近订单</h4>'+history.map(function(item){return '<div class="setting-row"><span>'+e(item.plan_title)+' · ¥'+(item.amount_fen/100).toFixed(2)+' · '+e(item.status)+'</span>'+b('查看','netplay-payment-check',item.order_no)+'</div>';}).join('');
    return out+'<div class="buttons">'+(!member.free?b('历史订单','netplay-order-history'):'')+b('返回联机','netplay-billing-back')+'</div>';
   },
   action:function(name,arg){if(name==='netplay-membership'){opened=true;work(refresh);return true;}if(name==='netplay-billing-back'){opened=false;clearTimeout(timer);change();return true;}if(name==='netplay-buy'){
     if(busy)return true;var parts=arg.split('|'),key=keys[arg]||(keys[arg]='purchase-'+Date.now()+'-'+Math.random().toString(36).slice(2)),portal=inAppPay();
     env.confirm('确认购买？','<p>'+(portal?'将创建订单并在应用内打开支付宝收银台，付款完成后回到游戏厅即可看到结果。':'将按所选套餐创建订单，扫码付款后开通权益。')+'</p>',function(){work(function(){return session.api('/app/arcade/billing/orders','POST',{planId:parts[0],channel:parts[1]},false,{'Idempotency-Key':key}).then(function(value){order=value;qr=null;payUrl=null;
       if(!portal)return session.api('/app/arcade/billing/orders/'+value.order_no+'/checkout','POST',{}).then(function(result){qr=result.qrCode;poll(order.order_no,0);});
       return session.api('/app/arcade/billing/orders/'+value.order_no+'/checkout/wap','POST',{}).then(function(result){openPortal(result.payUrl);});});});});return true;
    }if(name==='netplay-reopen'){if(busy)return true;work(function(){if(payUrl){openPortal(payUrl);return null;}if(!order)throw new Error('没有待付款的订单');return session.api('/app/arcade/billing/orders/'+order.order_no+'/checkout/wap','POST',{}).then(function(result){openPortal(result.payUrl);});});return true;
    }if(name==='netplay-payment-check'){work(function(){return session.api('/app/arcade/billing/orders/'+arg).then(function(value){order=value;if(value.status==='PAID'||value.status==='REFUNDED'){if(value.status==='PAID')keys={};qr=null;payUrl=null;}return refresh();});});return true;}
    if(name==='netplay-order-history'){work(function(){return session.api('/app/arcade/billing/orders').then(function(value){history=value;});});return true;}
    if(name==='netplay-refund'){env.confirm('申请退还这个订单？','<p>服务器会检查付款时间和使用情况；退款后对应会员时长会扣除。</p>',function(){work(function(){return session.api('/app/arcade/billing/orders/'+arg+'/refund','POST',{}).then(function(value){order=value;if(value.status==='REFUNDING')poll(arg,0);return refresh();});});});return true;}return false;
   }
  };
 }};
}(window));
