(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.PagedGameLibrary=factory();}(this,function(){
 'use strict';
 function create(options){
  var native=options.native,state=options.state,browse=options.browse,enabled=false,sequence=0,pending={},timer=null,queryRequest=null,context='',responseKey='',responseAnchor='',epoch=0,response=null,stats=null,error='',waiting=false,focus=null,turn=null;
  var records=Object.create(null),representatives=Object.create(null),recordOrder=[],families=Object.create(null),familyOrder=[],prefsCache=null,prefsSequence=0,lastSentPrefs=0,lastSentConfiguration=null;
  // 预取：当前页之外的相邻页先悄悄查好，方向键翻页时直接用缓存，不必等原生检索。
  var pageCache=Object.create(null),pageOrder=[],warmTimer=null,warmBusy=Object.create(null),warmRequests=Object.create(null),warmRetry=null;
  function supported(){return !!(native&&native.queryGameDirectory&&native.prepareGameDirectory);}
  function active(){return enabled;}
  function remember(game){if(!records[game.id])recordOrder.push(game.id);records[game.id]=game;var family=game.group||game.id;if(!representatives[family]||game.id===family)representatives[family]=game;while(recordOrder.length>256){var id=recordOrder.shift(),old=records[id];delete records[id];if(old&&representatives[old.group||old.id]===old)delete representatives[old.group||old.id];}}
  function get(id){if(records[id])return records[id];var found=null;if(response)response.games.some(function(g){if(g.id===id){found=g;return true;}return false;});if(found)return found;Object.keys(families).some(function(key){return families[key].some(function(g){if(g.id===id){found=g;return true;}return false;});});return found||representatives[id];}

  function prefs(order){var value=order===undefined?(state.page==='organize'?state.orderDraft:state.prefs.homeOrder):order;return {order:options.lib.homeOrderPriority(value),favorites:state.prefs.favorites||[],recent:state.prefs.recent||[]};}
  function currentPrefs(){var order=state.page==='organize'?state.orderDraft:state.prefs.homeOrder,favorites=state.prefs.favorites,recent=state.prefs.recent;
   if(!prefsCache||prefsCache.order!==order||prefsCache.favorites!==favorites||prefsCache.recent!==recent||prefsCache.orderLength!==(order?order.length:0)||prefsCache.favoriteLength!==favorites.length||prefsCache.recentLength!==recent.length){prefsCache={order:order,favorites:favorites,recent:recent,orderLength:order?order.length:0,favoriteLength:favorites.length,recentLength:recent.length,value:prefs(),id:++prefsSequence};}
   return prefsCache;
  }
  function key(){var p=currentPrefs();return [state.page,state.tab,state.query,state.players,state.genre,state.installed,p.id,epoch].join('|');}
  function notify(preferred,reset){options.change(preferred,reset);}
  function operation(method,args){return new Promise(function(resolve,reject){var id=++sequence;pending[id]={resolve:resolve,reject:reject,timer:setTimeout(function(){if(!pending[id])return;delete pending[id];reject(Error('游戏目录响应超时，请重试'));},method==='prepareGameDirectory'?120000:30000)};try{native[method].apply(native,[id].concat(args||[]));}catch(e){clearTimeout(pending[id].timer);delete pending[id];reject(e);}});}
  function complete(id,ok,json){var task=pending[id];if(!task)return;delete pending[id];clearTimeout(task.timer);if(!ok)return task.reject(Error(json||'游戏目录操作失败'));try{task.resolve(JSON.parse(json));}catch(e){task.reject(e);}}
  function prepare(){if(!supported())return Promise.resolve();return operation('prepareGameDirectory').then(function(value){stats=value;enabled=true;invalidate();},function(e){error=e.message;options.failure(e);});}
  function invalidate(){epoch++;response=null;error='';if(queryRequest)clearTimeout(queryRequest.timer);queryRequest=null;clearTimeout(timer);clearTimeout(warmTimer);warmTimer=null;clearTimeout(warmRetry);warmRetry=null;warmBusy=Object.create(null);warmRequests=Object.create(null);pageCache=Object.create(null);pageOrder=[];records=Object.create(null);representatives=Object.create(null);recordOrder=[];families=Object.create(null);familyOrder=[];if(enabled)notify();}
  function pageSlot(key,index){return key+'#'+index;}
  function pageTotal(){return Math.ceil(total()/40);}
  function putPage(key,index,value,anchor){var slot=pageSlot(key,index);if(!pageCache[slot])pageOrder.push(slot);pageCache[slot]={key:key,index:index,value:value,anchor:anchor||''};while(pageOrder.length>10)delete pageCache[pageOrder.shift()];}
  function cachedPage(key,index){var hit=pageCache[pageSlot(key,index)];return hit&&hit.key===key?hit:null;}
  function apply(value,anchor){response=value;responseKey=key();responseAnchor=anchor||'';stats=value.stats;browse.page=value.index;value.games.forEach(remember);error='';}
  function turnPreferred(value){if(!turn||!value.games.length)return null;var columns=turn.columns,offset=turn.lastRow?Math.floor((value.games.length-1)/columns)*columns:0,g=value.games[Math.min(value.games.length-1,offset+turn.column)];return (state.page==='organize'?'order:':'game:')+(g.group||g.id);}
  // 提前把下一页准备好：拿到当前页后延迟发一次静默查询，回包走 result() 分支进缓存，不改动当前页。
  function buildRequest(index,withAnchor){var p=currentPrefs(),request={page:state.page,tab:state.tab,query:state.query,players:state.players,genre:state.genre,installed:state.installed,index:index};
   if(withAnchor&&focus&&/^(game|order):/.test(focus))request.anchor=focus.slice(focus.indexOf(':')+1);
   if(lastSentPrefs!==p.id){var changed={},previous=lastSentPrefs&&lastSentConfiguration;if(!previous||previous.order!==p.order||previous.orderLength!==p.orderLength)changed.order=p.value.order;if(!previous||previous.favorites!==p.favorites||previous.favoriteLength!==p.favoriteLength)changed.favorites=p.value.favorites;if(!previous||previous.recent!==p.recent||previous.recentLength!==p.recentLength)changed.recent=p.value.recent;if(Object.keys(changed).length)request.prefs=changed;lastSentPrefs=p.id;lastSentConfiguration=p;}
   return request;}
  function warm(index){
   if(!enabled||!response)return;
   var cacheKey=key(),target=index===undefined?browse.page+1:index;
   if(target<0||target>=pageTotal())return;
   var slot=pageSlot(cacheKey,target);
   if(cachedPage(cacheKey,target))return;
   // 当前页还没回来：先别抢原生那一条检索通道，等它落地再预热，而不是直接放弃。
   if(waiting||queryRequest){if(!warmRetry){warmRetry=setTimeout(function(){warmRetry=null;warm(index);},150);}return;}
   // 原生只服务最新一次检索，被后来者顶掉的预热不会回包；留 8 秒窗口，过期允许重发。
   if(warmBusy[slot]&&Date.now()-warmBusy[slot]<8000)return;
   var request=buildRequest(target,false),id=++sequence;
   warmBusy[slot]=Date.now();warmRequests[id]={slot:slot,key:cacheKey,index:target};
   setTimeout(function(){if(warmRequests[id]){delete warmRequests[id];delete warmBusy[slot];}},8000);
   try{native.queryGameDirectory(id,JSON.stringify(request));}catch(e){delete warmRequests[id];delete warmBusy[slot];}}
  function warmResult(id,ok,json){var task=warmRequests[id];if(!task)return false;delete warmRequests[id];delete warmBusy[task.slot];if(!ok||task.key!==key())return true;try{var value=JSON.parse(json);if(!Array.isArray(value.games)||value.games.length>40||value.total<0)return true;putPage(task.key,task.index,value,'');
    // 再往前多备一页：连续翻页时也不等检索。
    var ahead=task.index+1;if(task.index===browse.page+1&&ahead<pageTotal()&&!cachedPage(task.key,ahead)){clearTimeout(warmTimer);warmTimer=setTimeout(function(){warmTimer=null;warm(ahead);},60);}
   }catch(e){}return true;}
  function scheduleWarm(delay){clearTimeout(warmTimer);warmTimer=setTimeout(function(){warmTimer=null;warm();},delay===undefined?60:delay);}
  function send(expected){timer=null;
   if(!enabled||['home','search','organize'].indexOf(state.page)<0){waiting=false;return;}
   // 键变了说明这一页已经不需要了：立刻放开等待位，并按新键重排一次，避免等待位永久卡住、把翻页按键吞掉。
   if(expected!==key()){waiting=false;schedule();return;}
   var request=buildRequest(browse.page,true);
   clearTimeout(warmTimer);warmTimer=null;clearTimeout(warmRetry);warmRetry=null;warmRequests=Object.create(null);warmBusy=Object.create(null);
   if(queryRequest)clearTimeout(queryRequest.timer);var id=++sequence;queryRequest={id:id,key:expected,index:browse.page,anchor:request.anchor||'',timer:setTimeout(function(){result(id,false,'游戏检索超时，请重试');},30000)};waiting=true;
   try{native.queryGameDirectory(id,JSON.stringify(request));}catch(e){result(id,false,e.message);}
  }
  function schedule(preferred){if(!enabled)return;var next=key(),view=[state.page,state.tab,state.query,state.players,state.genre,state.installed].join('|');if(view!==context){context=view;focus=null;browse.page=0;response=null;turn=null;error='';}
   if(preferred&&/^(game|order):/.test(preferred))focus=preferred;
   var anchor=focus&&focus.slice(focus.indexOf(':')+1),hasAnchor=!anchor||anchor===responseAnchor&&responseKey===next||response&&response.games.some(function(g){return (g.group||g.id)===anchor;});
   if(response&&responseKey===next&&response.index===browse.page&&(hasAnchor||error))return;
   if(queryRequest&&queryRequest.key===next&&queryRequest.index===browse.page)return;
   waiting=true;clearTimeout(timer);timer=setTimeout(function(){send(next);},state.page==='search'&&state.query?180:0);
  }
  function list(preferred){schedule(preferred);return response&&responseKey===key()&&response.index===browse.page?response.games:[];}
  function result(id,ok,json){if(!queryRequest||queryRequest.id!==id){warmResult(id,ok,json);return;}var task=queryRequest;clearTimeout(task.timer);queryRequest=null;if(task.key!==key()||task.index!==browse.page){waiting=false;schedule();return;}
   waiting=false;if(!ok){lastSentPrefs=0;error=json||'游戏检索失败';response={games:[],total:0,index:browse.page};responseKey=task.key;options.failure(Error(error));notify();return;}
   try{var value=JSON.parse(json);if(!Array.isArray(value.games)||value.games.length>40||value.total<0)throw Error('游戏分页数据无效');apply(value,task.anchor);var preferred=turnPreferred(value)||focus;focus=null;turn=null;putPage(task.key,value.index,value,task.anchor);notify(preferred,true);scheduleWarm(40);
   }catch(e){lastSentPrefs=0;error=e.message;response={games:[],total:0,index:browse.page};responseKey=task.key;options.failure(e);notify();}
  }
  function page(list,preferred){schedule(preferred);browse.list=list;return list;}
  function total(){return response?response.total:0;}
  function move(direction,column,lastRow,columns){var next=browse.page+direction;if(next<0||next>=pageTotal())return false;turn={column:column||0,lastRow:!!lastRow,columns:columns||1};focus=null;
   // 在途请求不能挡住翻页：翻页以缓存为准，旧请求直接作废（原生只认最新一次检索）。
   var hit=cachedPage(key(),next);
   if(queryRequest){clearTimeout(queryRequest.timer);queryRequest=null;}waiting=false;
   if(hit){browse.page=next;apply(hit.value,hit.anchor);var preferred=turnPreferred(hit.value);turn=null;notify(preferred,true);scheduleWarm(60);return true;}
   browse.page=next;schedule();notify('browse:'+direction);return true;}
  function order(value){return operation('readGameDirectoryOrder',[JSON.stringify(prefs(value))]).then(function(ids){lastSentPrefs=0;return ids;});}
  function family(game){return families[game.group||game.id]||null;}
  function familyLoaded(game){return (game.directoryFamilyCount||1)<=1||!!family(game);}
  function loadFamily(game){var id=game.group||game.id;return operation('readGameDirectoryFamily',[id]).then(function(list){list.forEach(remember);families[id]=list;familyOrder.push(id);while(familyOrder.length>8)delete families[familyOrder.shift()];return list;});}
  return {supported:supported,active:active,prepare:prepare,invalidate:invalidate,list:list,page:page,total:total,stats:function(){return stats;},pending:function(){return waiting;},error:function(){return error;},move:move,warm:function(){scheduleWarm(0);},cached:function(index){return !!cachedPage(key(),index);},game:get,family:family,familyLoaded:familyLoaded,loadFamily:loadFamily,order:order,complete:complete,result:result};
 }
 return {create:create};
}));
