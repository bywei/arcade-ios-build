(function(root){
 'use strict';
 root.NetplaySocial={create:function(session,env){var opened=false,me=null,friends=[],invites=[],ranking=[],history=[],error='',timer=null,busy=false,view='friends',page=0;
  function refresh(){return session.api('/app/arcade/social/me').then(function(value){me=value;if(!value.enabled)return;return Promise.all([session.api('/app/arcade/social/friends'),session.api('/app/arcade/social/invitations')]).then(function(values){friends=values[0];invites=values[1];});});}
  function work(fn){busy=true;error='';return Promise.resolve().then(fn).catch(function(failure){error=failure.message;}).then(function(){busy=false;env.change();});}
  function poll(){clearTimeout(timer);if(!opened)return;timer=setTimeout(function(){refresh().then(function(){if(!opened)return;env.change();poll();}).catch(function(failure){error=failure.message;env.change();});},10000);}
  return {
   opened:function(){return opened;},close:function(){opened=false;clearTimeout(timer);env.change();},
   render:function(){var e=env.esc,b=env.btn,items=view==='ranking'?ranking:view==='history'?history:friends;page=Math.max(0,Math.min(page,Math.ceil(items.length/10)-1));var out='<h3>好友、邀请与联机排行</h3>'+(error?'<p class="notice" role="alert">'+e(error)+'</p>':'');if(!me)return out+'<p>正在读取账号信息…</p>';out+='<p>我的好友标识：<strong>'+e(me.userId)+'</strong> · '+e(me.alias)+'</p>';if(!me.enabled)return out+'<p>服务器尚未开启好友与排行服务，请联系维护者启用。</p>'+b('返回联机','netplay-social-back');
    out+='<div class="netplay-form"><label>好友标识<input id="netplay-friend" inputmode="numeric" data-focus="netplay-friend"></label>'+b('申请添加','netplay-friend-add')+b('刷新','netplay-social-refresh')+b('好友与申请','netplay-friends')+b('活跃排行','netplay-ranking')+b('我的联机记录','netplay-history')+'</div>';
    if(view==='friends'&&invites.length)out+='<h4>房间邀请</h4>'+invites.map(function(item){return '<div class="setting-row"><span>好友 '+e(item.sender_id)+' 邀请你加入房间 '+e(item.room_id)+'</span>'+b('加入房间','netplay-invite-accept',item.invite_id)+'</div>';}).join('');
    if(view==='friends')out+='<h4>好友与申请</h4>'+friends.slice(page*10,page*10+10).map(function(item){var status=item.status==='ACCEPTED'?'已成为好友':String(item.requester_id)===String(me.userId)?'等待对方确认':'申请添加你';return '<div class="setting-row"><span><strong>'+e(item.nick_name||'玩家 '+item.friend_id)+'</strong><small>标识 '+e(item.friend_id)+' · '+status+'</small></span><span>'+(item.status==='ACCEPTED'?(session.active?b('邀请到当前房间','netplay-friend-invite',item.friend_id):'')+b('移除好友','netplay-friend-remove',item.friend_id):String(item.requester_id)!==String(me.userId)?b('接受','netplay-friend-accept',item.friend_id)+b('拒绝','netplay-friend-decline',item.friend_id):'')+'</span></div>';}).join('')+(!friends.length?'<p>暂无好友，可以交换好友标识后申请添加。</p>':'');
    if(view==='ranking')out+='<h4>联机活跃排行</h4><p>按服务器确认的游玩时长统计；满 30 秒的已结束对局才计入场次，不代表游戏内积分。</p>'+ranking.slice(page*10,page*10+10).map(function(item,index){return '<div class="setting-row"><span>'+(page*10+index+1)+' · '+e(item.nick_name||'玩家 '+item.user_id)+'</span><span>'+Math.floor(item.played_ms/60000)+' 分钟 · '+item.sessions+' 场</span></div>';}).join('');
    if(view==='history')out+='<h4>最近联机记录</h4>'+history.slice(page*10,page*10+10).map(function(item){return '<div class="setting-row"><span>房间 '+e(item.room_id)+'</span><span>'+Math.floor(item.played_ms/1000)+' 秒 · '+e(item.ended_at)+'</span></div>';}).join('');
    if(items.length>10)out+='<div class="buttons">'+b('上一页','netplay-social-page','-1','',null,page===0)+'<span>第 '+(page+1)+' / '+Math.ceil(items.length/10)+' 页</span>'+b('下一页','netplay-social-page','1','',null,(page+1)*10>=items.length)+'</div>';
    return out+b('返回联机','netplay-social-back');
   },
   action:function(name,arg){
    if(name==='netplay-social'){opened=true;view='friends';page=0;work(refresh).then(poll);return true;}if(name==='netplay-social-back'){opened=false;clearTimeout(timer);env.change();return true;}if(name==='netplay-social-refresh'){work(refresh);return true;}
    if(name==='netplay-friends'){view='friends';page=0;env.change();return true;}
    if(name==='netplay-social-page'){page+=Number(arg);env.change();return true;}
    if(name==='netplay-friend-add'){var input=document.getElementById('netplay-friend'),id=input&&input.value.trim();if(!/^[0-9]{1,19}$/.test(id)){error='请输入正确的好友标识';env.change();return true;}work(function(){return session.api('/app/arcade/social/friends/'+id,'POST',{}).then(refresh);});return true;}
    if(['netplay-friend-accept','netplay-friend-decline','netplay-friend-remove'].indexOf(name)>=0){var operation=name.split('-').pop();var apply=function(){work(function(){return session.api('/app/arcade/social/friends/'+arg+'/'+operation,'POST',{}).then(refresh);});};if(operation==='remove')env.confirm('移除好友？','<p>双方的游戏和存档会保留，之后可以重新申请添加。</p>',apply);else apply();return true;}
    if(name==='netplay-friend-invite'){if(session.client)work(function(){return session.api('/app/arcade/social/friends/'+arg+'/invite','POST',{roomId:session.client.roomId});});return true;}
    if(name==='netplay-invite-accept'){if(!env.currentGame()){error='请先选择与好友一致的游戏，再从游戏详情进入好友邀请';env.change();return true;}work(function(){return session.api('/app/arcade/social/invitations/'+arg+'/accept','POST',{}).then(function(value){opened=false;clearTimeout(timer);env.join(value.room_id);});});return true;}
    if(name==='netplay-ranking'){work(function(){return session.api('/app/arcade/social/ranking').then(function(value){ranking=value;view='ranking';page=0;});});return true;}
    if(name==='netplay-history'){work(function(){return session.api('/app/arcade/social/history').then(function(value){history=value;view='history';page=0;});});return true;}return false;
   }
  };
 }};
}(window));
