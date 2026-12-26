(function(){
'use strict';
var coreMissing=[];
[['ArcadeEngine',window.ArcadeEngine],['GameLibraryStore',window.GameLibraryStore],['NetplayUI',window.NetplayUI],['LanRemoteUI',window.LanRemoteUI],['ArcadeDiagnostics',window.ArcadeDiagnostics],['ArcadeLib',window.ArcadeLib],['HallModel',window.HallModel]].forEach(function(pair){if(!pair[1])coreMissing.push(pair[0]);});
if(coreMissing.length){try{if(window.ArcadeStartup&&window.ArcadeStartup.fail)window.ArcadeStartup.fail('缺少组件 '+coreMissing.join('、')+'，安装包可能不完整，请重新安装');}catch(ignore){}return;}
if(!Object.assign)Object.assign=function(target){for(var i=1;i<arguments.length;i++){var source=arguments[i];if(source)Object.keys(source).forEach(function(k){target[k]=source[k];});}return target;};
var app=document.getElementById('app'),overlay=document.getElementById('overlay'),play=document.getElementById('play-screen');
var engine=new ArcadeEngine(document.getElementById('screen')),native=window.NativeArcade||null,dbPromise=null;
engine.onGeometryChanged=function(){if(state.page==='playing')applyScale();};
var Store={
 db:function(){if(!dbPromise)dbPromise=new Promise(function(resolve,reject){var req=indexedDB.open('childhood-arcade',1);req.onupgradeneeded=function(){req.result.createObjectStore('items');};req.onsuccess=function(){resolve(req.result);};req.onerror=function(){reject(new Error('无法打开本地存档空间'));};});return dbPromise;},
 get:function(key){if(native)return Promise.resolve().then(function(){var text=native.readStore(key);if(!text)return null;var value=JSON.parse(text);if(value&&value.__readError)throw new Error('本地数据无法读取，文件已保留');return value;});return Store.db().then(function(db){return new Promise(function(resolve,reject){var r=db.transaction('items').objectStore('items').get(key);r.onsuccess=function(){resolve(r.result===undefined?null:r.result);};r.onerror=function(){reject(new Error('读取本地数据失败'));};});});},
 set:function(key,value){if(native)return Promise.resolve().then(function(){if(!native.writeStore(key,JSON.stringify(value)))throw new Error('保存失败，请检查电视剩余空间');});return Store.db().then(function(db){return new Promise(function(resolve,reject){var t=db.transaction('items','readwrite');t.objectStore('items').put(value,key);t.oncomplete=function(){resolve();};t.onerror=t.onabort=function(){reject(new Error('保存失败，请检查可用存储空间'));};});});},
 batch:function(entries){if(native)return Promise.resolve().then(function(){if(!native.writeBatch(JSON.stringify(entries)))throw new Error('恢复失败，原有存档未更改');});return Store.db().then(function(db){return new Promise(function(resolve,reject){var t=db.transaction('items','readwrite'),os=t.objectStore('items');entries.forEach(function(x){os.put(x.value,x.key);});t.oncomplete=function(){resolve();};t.onerror=t.onabort=function(){reject(new Error('恢复失败，原有存档未更改'));};});});},
 keys:function(){if(native)return Promise.resolve().then(function(){return JSON.parse(native.listStoreKeys());});return Store.db().then(function(db){return new Promise(function(resolve,reject){var out=[],r=db.transaction('items').objectStore('items').openCursor();r.onsuccess=function(){var c=r.result;if(c){out.push(c.key);c.continue();}else resolve(out);};r.onerror=function(){reject(new Error('读取存档列表失败'));};});});}
};
var libraryStore=GameLibraryStore.create(Store,native,function(message){if(window.ArcadeStartup&&window.ArcadeStartup.status)window.ArcadeStartup.status(message);});
var THEMES=[['cinema','影院','当前默认主题 · 沉浸式大图与自适应网格'],['classic','经典','复古纸感电视主题'],['gray','灰度','低饱和电视主题'],['dark','深色','暗光环境主题'],['light','浅色','高可读浅色主题']];
var THEME_IDS=THEMES.map(function(t){return t[0];});
var state={libraryLoading:true,page:'home',tab:'全部游戏',settingsSection:'home',query:'',players:'全部',genre:'全部',installed:'全部',current:null,dialog:null,pendingUpdate:null,availableUpdate:null,testUpdate:null,releaseDownload:{status:"none"},onlineResources:{status:'idle',releaseTag:'',fallback:false,resources:[],records:{},lastChecked:0,error:'',storage:null},paused:false,slots:[],slotMode:'save',loading:false,busy:false,blocked:false,packProgress:null,gameLoad:null,focus:{},orderDraft:null,orderSelected:null,orderMoving:false,dragOrder:null,morePlatforms:false,moreActive:false,custom:[],prefs:{volume:70,favorites:[],recent:[],welcome:false,theme:'cinema',layout:'cinema',scale:'original',video:'hd',focusSound:true,turboRate:2,turbo:{nes:[99,100],arcade:[],gba:[],md:[],sfc:[],gbc:[],wsc:[],pce:[]},keymaps:{},buddy:false,buddyFire:true}};
var netplayUI=window.netplayUI=NetplayUI.create({state:state,engine:engine,render:render,scale:applyScale,start:function(){startGame();},toast:toast,esc:esc,btn:btn,title:title,dialog:dialog});
var accountKeyboard=ResourceAuth.createKeyboard(),textEditField=null,textEditId=0,lastAccountField='';
function editableField(field){
 return field&&!field.disabled&&(!field.readOnly||field.arcadeMenuFocus)&&(field.tagName==='TEXTAREA'||field.tagName==='INPUT'&&/^(text|search|password|tel|number|email|url)$/.test(field.type));
}
// WebView can open the IME even when the menu moved focus programmatically.
function parkTextField(field){
 if(native&&native.beginTextInput&&editableField(field)){
  field.arcadeMenuFocus=true;
  field.readOnly=true;
 }
}
function beginTextEdit(field){
 if(!editableField(field))return false;
 if(textEditField===field)return true;
 endTextEdit();
 textEditField=field;textEditId++;
 if(field.arcadeMenuFocus){field.arcadeMenuFocus=false;field.readOnly=false;}
 field.focus();
 if(native&&native.beginTextInput)native.beginTextInput(textEditId);
 return true;
}
function endTextEdit(){
 if(!textEditField)return;
 var field=textEditField;
 textEditField=null;
 if(field===document.activeElement)parkTextField(field);
 if(native&&native.endTextInput)native.endTextInput(textEditId);
}
// 云存档（save-sync.js）通过 window.netplayUI.session 判断登录态，这里必须挂到 window 上。
var lanRemoteUI=LanRemoteUI.create({state:state,render:render,change:function(){render();},focusedKey:focusedKey,esc:esc,btn:btn,title:title,dialog:dialog});
var customCoversAPI=window.CustomGameCovers;
if(!customCoversAPI){
 if(window.ArcadeStartup&&window.ArcadeStartup.status)window.ArcadeStartup.status('自定义封面组件未加载，先跳过封面功能…');
 customCoversAPI={create:function(){return{initialize:function(){return Promise.resolve();},image:function(){return '';},hydrate:function(){},open:function(){toast('自定义封面组件未加载，请重新安装完整安装包');},result:function(){}};}};
}
var customCovers=customCoversAPI.create({store:Store,native:native,state:state,app:app,overlay:overlay,hash:ArcadeLib.sha256,esc:esc,dialog:dialog,render:render,toast:toast,qrcode:window.qrcode,preview:function(g){return gameImage(g,g.title,true);}});
var runJournal=ArcadeDiagnostics.journal(window);
var games=[],toastTimer,lastUI=0,gamepadState={},webPlayers={},nativeDevices={},lastPadUI=0,launchId=0,loadTimer=null;
var pagedLibrary=null;
var gameIndex=null,indexedGames=null,indexedLength=-1,artworkCache=Object.create(null),visibleCache=null;
var browseState={key:null,page:0,size:40,list:[],edgeHeld:null,loading:false},browsePreferred=null;
var cinemaLibrary={key:'',pages:Object.create(null),list:[]},cinemaHeroRendered='';
var installationCache=Object.create(null),installationEpoch=0,installationTimer=null,installationRequest=null,installationSequence=0;
function installationKey(g){return g.hash+'|'+(g.path||'');}
function invalidateInstallations(){installationEpoch++;installationCache=Object.create(null);}
function installationBadge(g,family){return '<span class="game-install-badge" data-install-game="'+esc(g.id)+'"'+(family?' data-install-family="true"':'')+'>未安装</span>';}
function installationGames(badge){var g=gameBy(badge.getAttribute('data-install-game'));return !g?[]:badge.hasAttribute('data-install-family')?familyVersions(g):[g];}
function updateInstallationBadges(){
 Array.prototype.forEach.call(app.querySelectorAll('[data-install-game]'),function(badge){var versions=installationGames(badge);badge.classList.toggle('is-missing',versions.length>0&&versions.every(function(g){return installationCache[installationKey(g)]===false;}));});
}
function gameInstallationsResult(request,json){var pending=installationRequest;if(!pending||pending.id!==request)return;try{pending.resolve(JSON.parse(json));}catch(e){pending.resolve([]);}}
function previewGameInstalled(g){
 if(g.remoteCatalog)return Promise.resolve(false);
 if(g.custom&&(!g.path||!native&&ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g)))return Store.db().then(function(db){return new Promise(function(resolve){var r=db.transaction('items').objectStore('items').count('rom:'+g.hash);r.onsuccess=function(){resolve(r.result>0);};r.onerror=function(){resolve(null);};});}).catch(function(){return null;});
 if(!g.path)return Promise.resolve(null);
 return new Promise(function(resolve){var x=new XMLHttpRequest();x.open('HEAD',g.path,true);x.timeout=5000;x.onload=function(){resolve(x.status===200?true:x.status===404||x.status===410?false:null);};x.onerror=x.ontimeout=x.onabort=function(){resolve(null);};x.send();});
}
function checkInstallationBatch(games){
 if(native){if(!native.checkGameInstallations)return Promise.resolve([]);return new Promise(function(resolve){installationRequest.resolve=resolve;try{native.checkGameInstallations(installationRequest.id,JSON.stringify(games.map(function(g){return {hash:g.hash,path:g.path||'',system:g.system||'nes',custom:!!g.custom};})));}catch(e){resolve([]);}});}
 var results=[],offset=0;
 function step(){if(offset>=games.length)return Promise.resolve(results);var chunk=games.slice(offset,offset+4);offset+=chunk.length;return Promise.all(chunk.map(previewGameInstalled)).then(function(values){Array.prototype.push.apply(results,values);return step();});}
 return step();
}
function hydrateInstallations(){
 updateInstallationBadges();clearTimeout(installationTimer);
 installationTimer=setTimeout(function(){
  if(installationRequest||state.page==='playing'||state.page==='loading')return;
  var pending=[],seen=Object.create(null);
  Array.prototype.forEach.call(app.querySelectorAll('[data-install-game]'),function(badge){installationGames(badge).forEach(function(g){var key=installationKey(g);if(!seen[key]&&!Object.prototype.hasOwnProperty.call(installationCache,key)){seen[key]=true;pending.push(g);}});});
  if(!pending.length)return;
  var batch=pending.slice(0,64),epoch=installationEpoch;installationRequest={id:++installationSequence};
  checkInstallationBatch(batch).then(function(values){if(epoch===installationEpoch)batch.forEach(function(g,i){installationCache[installationKey(g)]=values[i]===true?true:values[i]===false?false:null;});},function(){if(epoch===installationEpoch)batch.forEach(function(g){installationCache[installationKey(g)]=null;});}).then(function(){installationRequest=null;hydrateInstallations();});
 },0);
}
function initializePreferences(saved){
 if(saved!==null&&saved!==undefined&&(typeof saved!=='object'||Array.isArray(saved)))throw Error('历史设置格式无效');
 if(saved&&Number(saved.dataSchema||0)>1)throw Error('设置来自更新的应用，请使用对应版本');
 var defaults=state.prefs,next=Object.assign({},defaults,saved||{}),recovery=HallModel.recoverInputs(next);
 if(THEME_IDS.indexOf(next.theme)<0)next.theme='cinema';
 next.layout=next.theme==='cinema'?'cinema':'grid';
 next.turbo=Object.assign({},defaults.turbo,(saved||{}).turbo||{});next.screenControls=ScreenControls.normalize(next.screenControls);next.dataSchema=1;
 if(recovery.controllers)next.controllers=recovery.controllers;
 if(recovery.recovered.length)next.keymaps=recovery.keymaps;
 var backup=recovery.recovered.length?Store.set('input-recovery',{created:Date.now(),controllers:saved&&saved.controllers||null,keymaps:saved&&saved.keymaps||null,recovered:recovery.recovered}):Promise.resolve();
 return backup.then(function(){if(recovery.recovered.length||!saved||saved.dataSchema!==1)return Store.set('prefs',next);}).then(function(){state.prefs=next;applyTheme();applyFastForwardPreference();if(recovery.recovered.length)state.inputRecoveryMessage='部分按键设置异常，已保留原配置并恢复可用设置；其他数据不受影响';});
}
function applyTheme(){var theme=THEME_IDS.indexOf(state.prefs.theme)>=0?state.prefs.theme:'cinema';state.prefs.theme=theme;document.documentElement.setAttribute('data-theme',theme);document.documentElement.setAttribute('data-hall-lightweight',state.prefs.hallLightweight===true?'true':'false');var meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.setAttribute('content',{classic:'#f4ebd8',gray:'#e2e5e8',dark:'#0d1420',light:'#fbf7ef',cinema:'#07101c'}[theme]);}
function ensureGameIndex(){if(indexedGames!==games||indexedLength!==games.length){gameIndex=ArcadeLib.createIndex(games);indexedGames=games;indexedLength=games.length;visibleCache=null;artworkCache=Object.create(null);}return gameIndex;}
function pageList(list){if(pagedLibrary&&pagedLibrary.active())return (pagedLibrary.page(list,browsePreferred)||[]).map(typeof viewGame==='function'?viewGame:function(x){return x;});var key=[state.page,state.tab,state.query,state.players,state.genre,state.installed].join('|');if(browseState.key!==key){browseState.key=key;browseState.page=0;}if(browsePreferred&&/^(game|order):/.test(browsePreferred)){var id=browsePreferred.slice(browsePreferred.indexOf(':')+1);for(var i=0;i<list.length;i++)if(familyId(list[i])===id){browseState.page=Math.floor(i/browseState.size);break;}}browseState.list=list;browseState.page=Math.max(0,Math.min(browseState.page,Math.max(0,Math.ceil(list.length/browseState.size)-1)));var start=browseState.page*browseState.size;return list.slice(start,start+browseState.size).map(typeof viewGame==='function'?viewGame:function(x){return x;});}
function pageColumns(){var cards=app.querySelectorAll('.grid [data-action="detail"],.grid [data-action="order-select"]');if(!cards.length)return 1;for(var i=1;i<cards.length;i++)if(cards[i].offsetTop>cards[0].offsetTop+5)return i;return cards.length;}
function turnPage(direction,column,lastRow){if(pagedLibrary&&pagedLibrary.active())return pagedLibrary.move(direction,column,lastRow,pageColumns());if(browseState.loading)return false;browseState.list=state.page==='organize'?ArcadeLib.indexedOrder(ensureGameIndex(),state.orderDraft).cards:visibleGames();var page=browseState.page+direction,total=Math.ceil(browseState.list.length/browseState.size);if(page<0||page>=total)return false;var columns=pageColumns(),start=page*browseState.size,end=Math.min(browseState.list.length,start+browseState.size),offset=lastRow?Math.floor((end-start-1)/columns)*columns:0;var target=Math.min(end-1,start+offset+(column||0)),game=browseState.list[target],contextKey=browseState.key;browseState.page=page;browseState.loading=true;var label=document.getElementById('browse-position');if(label)label.textContent='正在加载…';requestAnimationFrame(function(){try{if(browseState.key===contextKey)refreshResults((state.page==='organize'?'order:':'game:')+familyId(game),true);}finally{browseState.loading=false;}});return true;}
function cinemaHeroCopy(g){return '<small>精选游戏 · '+esc(platformLabel(g))+'</small><h2>'+esc(g.title)+'</h2><p class="cinema-hero-players">'+((typeof playersLabel==='function'?playersLabel(g):(g&&g.players))?esc((typeof playersLabel==='function'?playersLabel(g):(g&&g.players)))+' · ':'')+(familyCount(g)>1?familyCount(g)+'个版本':'当前版本')+'</p>'+(g.genre?'<p class="cinema-hero-meta">'+esc(g.genre)+'</p>':'');}
function resetCinemaHome(home,main){if(home)home.classList.remove('is-browsing','is-scrolled');if(main){var behavior=main.style.scrollBehavior;main.style.scrollBehavior='auto';main.scrollTop=0;main.style.scrollBehavior=behavior;syncCinemaViewport(main);}}
function cinemaNavBottom(){var nav=app.querySelector('.library-nav'),secondary=nav&&nav.querySelector('.library-secondary');return Math.max(nav?nav.getBoundingClientRect().bottom:0,secondary?secondary.getBoundingClientRect().bottom:0);}
function syncCinemaViewport(main){var home=app.querySelector('.cinema-home'),scrolling=main.scrollTop>8,cut=Math.max(0,cinemaNavBottom()-main.getBoundingClientRect().top+12),clip=scrolling?'inset('+cut+'px 0 0 0)':'';if(main.__cinemaClip!==clip){main.__cinemaClip=clip;main.style.clipPath=clip;main.style.webkitClipPath=clip;}main.classList.toggle('is-scrolled',scrolling);if(home)home.classList.toggle('is-scrolled',scrolling);if(main.querySelector('.cinema-empty'))main.style.paddingTop=cut+'px';}
var cinemaHeroTimer=null,cinemaHeroPending=null;
function applyCinemaHero(){cinemaHeroTimer=null;var g=cinemaHeroPending;cinemaHeroPending=null;if(!g)return;var hero=app.querySelector('.cinema-hero');if(!hero)return;cinemaHeroRendered=familyId(g);var copy=hero.querySelector('.cinema-hero-copy');if(copy)copy.innerHTML=cinemaHeroCopy(g);var art=hero.querySelector('.cinema-hero-art');if(art){art.innerHTML=gameImage(g,g.title+'游戏背景',state.prefs.hallLightweight!==true);if(customCovers)customCovers.hydrate();if(typeof remoteCovers!=='undefined'&&remoteCovers)remoteCovers.scan();}}
function cinemaHeroFocus(){var target=document.querySelector('.cinema-grid .cinema-card:focus');if(!target||!document.documentElement.matches('[data-theme="cinema"]'))return;var g=gameBy(target.getAttribute('data-arg')),hero=app.querySelector('.cinema-hero'),home=app.querySelector('.cinema-home');if(!g||!hero)return;var row=Math.floor(Array.prototype.indexOf.call(app.querySelectorAll('.cinema-grid .cinema-card'),target)/Math.max(1,cinemaGridColumns(app.querySelector('.cinema-grid'))));if(row===0){var scroller=app.querySelector('.cinema-scroll');if(scroller&&scroller.scrollTop>8)resetCinemaHome(home,scroller);var heroKey=familyId(g);if(cinemaHeroRendered!==heroKey){cinemaHeroPending=g;if(typeof setTimeout!=='function'){applyCinemaHero();}else{if(cinemaHeroTimer)clearTimeout(cinemaHeroTimer);cinemaHeroTimer=setTimeout(applyCinemaHero,120);}}}Array.prototype.forEach.call(app.querySelectorAll('.cinema-grid .cinema-card'),function(card){card.classList.toggle('is-active',card===target);});if(home)home.classList.toggle('is-browsing',row>0);}
function cinemaGridColumns(grid){
 // 不能用 gridTemplateColumns：旧内核（如 Chromium 52）没有 Grid，计算值是 none，
 // 之前直接当成 1 列，于是 up/down 实际按「单列」换算成 ±1，变成了左右挪一格；
 // left/right 又因为 column 恒为 0 被当成到边，跳到导航栏或翻页按钮。
 // 和 pageColumns() 一样按真实换行位置数第一行，grid 与 flex 回退都适用。
 var cards=grid.querySelectorAll('.cinema-card');
 if(cards.length>1){for(var i=1;i<cards.length;i++)if(cards[i].offsetTop>cards[0].offsetTop+5)return i;return cards.length;}
 var tracks=getComputedStyle(grid).gridTemplateColumns;
 return tracks&&tracks!=='none'?Math.max(1,tracks.split(' ').filter(Boolean).length):1;}
function revealCinemaCard(card,alignGrid,instant){var main=app.querySelector('.cinema-scroll'),grid=card&&card.closest?card.closest('.cinema-grid'):app.querySelector('.cinema-grid'),footer=app.querySelector('footer'),home=app.querySelector('.cinema-home');if(!main||!grid)return;var cards=grid.querySelectorAll('.cinema-card'),index=Array.prototype.indexOf.call(cards,card);if(index>=0&&index<cinemaGridColumns(grid)){resetCinemaHome(home,main);return;}var mainRect=main.getBoundingClientRect(),topLimit=cinemaNavBottom()+12,footRect=footer?footer.getBoundingClientRect():null,bottomLimit=(footRect?footRect.top:mainRect.bottom)-12,target=main.scrollTop,gridTop=grid.getBoundingClientRect().top-mainRect.top+main.scrollTop;if(alignGrid){target=Math.max(0,gridTop-topLimit+mainRect.top);}else if(card&&card.getBoundingClientRect){var cardRect=card.getBoundingClientRect();if(cardRect.bottom>bottomLimit)target+=cardRect.bottom-bottomLimit;else if(cardRect.top<topLimit&&target<=main.scrollTop)target=Math.max(0,target-(topLimit-cardRect.top));}if(home)home.classList.toggle('is-browsing',target>8);if(Math.abs(target-main.scrollTop)>2){if(main.scrollTo)main.scrollTo({top:target,behavior:instant||state.prefs.hallLightweight===true?'auto':'smooth'});else main.scrollTop=target;}}
undefined

undefined
undefined
// Appended pages can start mid-row; preserve the cell directly below the current card.
function cinemaGridMove(dir){if(state.dialog||state.paused||state.packProgress||state.gameLoad||state.page!=='home'||!document.documentElement||!document.documentElement.matches('[data-theme="cinema"]'))return false;var grid=app.querySelector('.cinema-grid'),active=document.activeElement;if(!grid||!active||active.getAttribute('data-action')!=='detail'||!grid.contains(active))return false;var cards=Array.prototype.slice.call(grid.querySelectorAll('.cinema-card')),index=cards.indexOf(active),columns=cinemaGridColumns(grid),row=Math.floor(index/columns),column=index%columns,target=null,home=app.querySelector('.cinema-home'),main=app.querySelector('.cinema-scroll');if(index<0)return false;if(dir==='left'){if(column===0){focusKey('tab:'+state.tab);return true;}target=cards[index-1];}else if(dir==='right'){if(column===columns-1||index===cards.length-1){var tools=app.querySelector('[data-action="browse"][data-arg="1"]:not(:disabled)')||app.querySelector('[data-action="browse-tools"]');if(tools){tools.focus();revealCinemaCard(tools,false);}return true;}target=cards[index+1];}else if(dir==='up'){if(row===0){resetCinemaHome(home,main);focusKey('tab:'+state.tab);return true;}target=cards[index-columns];}else if(dir==='down'){target=index+columns<cards.length?cards[index+columns]:null;if(row===0&&target){target.focus({preventScroll:true});cinemaHeroFocus();revealCinemaCard(target,true);return true;}if(!target){var nextOffset=index+columns-cards.length;if(pagedLibrary&&pagedLibrary.active()){cinemaTurn={column:column,columns:columns};if((cinemaPaging=true)&&pagedLibrary.move(1,nextOffset,false,columns))return true;cinemaPaging=false;cinemaTurn=null;return true;}var all=visibleGames(),nextPage=browseState.page+1;if(nextPage<Math.ceil(all.length/browseState.size)){var nextGame=all[Math.min(nextPage*browseState.size+nextOffset,all.length-1)];browseState.page=nextPage;syncCinemaResults('game:'+familyId(nextGame));toast('已加载更多游戏');return true;}if(index<cards.length-1)target=cards[cards.length-1];else return true;}}if(target){var targetRow=Math.floor(Array.prototype.indexOf.call(cards,target)/Math.max(1,columns));if(dir==='up'&&targetRow===0){resetCinemaHome(home,main);target.focus();cinemaHeroFocus();return true;}target.focus({preventScroll:true});cinemaHeroFocus();var realign=dir==='down'&&row===0;revealCinemaCard(target,realign,realign);if(dir==='down'&&targetRow>=Math.max(0,Math.floor((cards.length-1)/Math.max(1,columns))-2)&&pagedLibrary&&pagedLibrary.active())pagedLibrary.warm();return true;}return false;}

function gridMove(dir){if(cinemaGridMove(dir))return true;if(state.dialog||state.paused||state.packProgress||state.gameLoad||['home','search','organize'].indexOf(state.page)<0)return false;var from=document.activeElement;if(!from||!from.getAttribute||['detail','order-select'].indexOf(from.getAttribute('data-action'))<0)return false;var cards=Array.prototype.slice.call(app.querySelectorAll('.grid [data-action="detail"],.grid [data-action="order-select"]')),index=cards.indexOf(from),columns=pageColumns(),column=index%columns,target=index+(dir==='up'?-columns:dir==='down'?columns:dir==='left'?-1:1);if(index<0)return false;
 if(dir==='down'&&target>=cards.length&&Math.floor(index/columns)<Math.floor((cards.length-1)/columns)){target=cards.length-1;}
 if((dir==='up'&&target<0)||(dir==='down'&&target>=cards.length)){if(browseState.edgeHeld===dir||browseState.loading)return true;var moved=turnPage(dir==='down'?1:-1,column,dir==='up');if(moved){browseState.edgeHeld=dir;return true;}if(dir==='down'){browseState.edgeHeld=dir;toast(state.libraryLoading?'游戏目录仍在加载，稍后可继续浏览':'已经到底了');return true;}return false;}
 if(dir==='left'&&column===0){focusKey(state.page==='home'?'tab:'+state.tab:state.page==='search'?'query':'order-save:');return true;}if(dir==='right'&&(column===columns-1||index===cards.length-1)){var tools=app.querySelector('[data-action="browse"][data-arg="1"]:not(:disabled)')||app.querySelector('[data-action="browse-tools"]');if(tools)tools.focus();return true;}if(target>=0&&target<cards.length){cards[target].focus();keepVisible(cards[target]);if(dir==='down'&&Math.floor(target/columns)>=Math.max(0,Math.floor((cards.length-1)/columns)-1)&&pagedLibrary&&pagedLibrary.active())pagedLibrary.warm();return true;}return false;}
// 人数只在信息可信时显示；导入或目录缺失的占位值不落到界面上。
function playersLabel(g){var value=g&&g.players;return !value||value==='待确认'||value==='未知'?'':value;}
function playersPart(g){var value=(typeof playersLabel==='function'?playersLabel(g):(g&&g.players));return value?esc(value)+' · ':'';}
function playersTail(g){var value=(typeof playersLabel==='function'?playersLabel(g):(g&&g.players));return value?' · '+esc(value):'';}
// 本机显示覆盖：名称、分类、人数只改界面，不动游戏文件和目录数据。
var gameOverrides=Object.create(null);
function viewGame(g){if(!g)return g;var o=gameOverrides[g.id];if(!o)return g;var copy={};Object.keys(g).forEach(function(k){copy[k]=g[k];});if(o.title)copy.title=o.title;if(o.genre!==undefined)copy.genre=o.genre;if(o.players!==undefined)copy.players=o.players;return copy;}
function saveOverride(id,patch){var next=Object.assign({},gameOverrides[id]||{},patch);gameOverrides[id]=next;return Store.set('game-overrides',gameOverrides).catch(function(e){toast(e.message);});}
// 已安装的远程游戏会丢失目录里的封面字段，这里按 hash、下载标识、名称三条线索回填。
var remoteCoverByHash=Object.create(null),remoteCoverByTitle=Object.create(null);
function coverTitleKey(title){return String(title||'').toLowerCase().replace(/\s+/g,'').replace(/[()（）·・:：\-_]/g,'');}
function indexRemoteCovers(list){(list||[]).forEach(function(g){if(!g||!g.remoteCatalog)return;if(!RemoteCatalogModel.cover(g))return;remoteCoverByHash[g.hash]=g;if(g.downloadId)remoteCoverByHash['d:'+g.downloadId]=g;var key=coverTitleKey(g.title);if(key&&!remoteCoverByTitle[key])remoteCoverByTitle[key]=g;});}
function remoteCoverRecord(g){if(!g)return null;var hit=remoteCoverByHash[g.hash]||(g.downloadId?remoteCoverByHash['d:'+g.downloadId]:null)||remoteCoverByTitle[coverTitleKey(g.title)];return hit&&RemoteCatalogModel.cover(hit)?hit:null;}
function hydrateCovers(){if(customCovers)customCovers.hydrate();remoteCovers.scan();if(!Store.releaseCovers)return;Store.releaseCovers();Array.prototype.forEach.call(app.querySelectorAll('img[data-cover]'),function(img){Store.coverUrl(img.getAttribute('data-cover')).then(function(url){if(url&&app.contains(img))img.src=url;}).catch(function(){});});}
function esc(x){return String(x===undefined?'':x).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function icon(name){var shapes={download:'<path class="download-arrow" d="M12 2v13m-5-5l5 5 5-5"/><path d="M4 17v4h16v-4"/>',search:'<circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/>',settings:'<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10l2 2M5 19l2-2M17 7l2-2"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 10v6m0-9h.01"/>',back:'<path d="M20 12H4m6-6l-6 6 6 6"/>',pad:'<path d="M7 7h10c5 0 7 12 3 12l-5-3H9l-5 3C0 19 2 7 7 7z"/><path d="M7 10v5m-2-2h4m7-2h.1m3 3h.1"/>',save:'<path d="M4 3h13l4 4v14H3V3zM7 3v6h10V3M7 21v-8h10v8"/>',play:'<path d="M7 3l14 9-14 9z"/>'};return '<svg viewBox="0 0 24 24" aria-hidden="true">'+(shapes[name]||shapes.pad)+'</svg>';}
function libraryActionPending(action){return state.libraryLoading&&['organize','import-games','import-pack','scan-import','select-games','online-import','check-resources','clear-games','import-backup','scan-backups'].indexOf(action)>=0;}
function btn(text,action,arg,cls,focus,disabled){var pending=libraryActionPending(action)&&!disabled;disabled=disabled||pending;return '<button class="'+(cls||'')+'" data-action="'+action+'" data-arg="'+esc(arg||'')+'" data-focus="'+esc(focus||action+':'+(arg||''))+'"'+(pending?' data-library-pending="true"':'')+(disabled?' disabled':'')+'>'+text+'</button>';}
function header(){var actions=state.page==='organize'?btn('取消整理','order-cancel')+btn(state.busy?'保存中…':'保存顺序','order-save','','primary','order-save:',state.busy):(state.page==='home'?btn('整理首页','organize'):'')+(state.page==='search'?btn('← 返回游戏厅','home'):state.page==='detail'?btn('← 返回游戏厅','back'):'')+btn(lanRemoteUI.label()==='虚拟手柄'?icon('pad')+'虚拟手柄':icon('pad')+lanRemoteUI.label(),'lan-remote','','lan-remote-header')+(state.page==='home'&&pspReceiverAvailable()?btn('PSP 大屏接收','psp-receiver'):'')+btn(icon('search')+'搜索','search')+btn(icon('info')+'关于<span class="update-indicator" aria-hidden="true">'+icon('download')+'</span>','about','','about-button')+btn(icon('settings')+'设置','settings');return '<header><img class="brand-logo" src="brand-logo.png" alt="" aria-hidden="true"><h1 class="brand-title"><span class="brand-subtitle">空正定制版</span><span class="brand-name">童年游戏厅'+(window.ARCADE_PREVIEW?' · 测试版':'')+'</span></h1><div class="console-line" aria-hidden="true"></div><div class="header-actions">'+actions+'</div></header>';}
var BROWSE_FILTERS=['全部','已安装','未安装'];
function setBrowseFilter(value){
 if(BROWSE_FILTERS.indexOf(value)<0||state.installed===value)return;
 state.installed=value;browseState.filterChanged=true;browseState.page=0;browseState.key=null;
 Store.set('browse-filter',value).catch(function(e){toast(e.message);});
 render('browse-filter:'+value);
}
function browseFilter(){return '<span class="browse-filter" role="group" aria-label="按安装状态筛选">'+BROWSE_FILTERS.map(function(v){var on=state.installed===v;return '<button type="button" class="'+(on?'is-on':'')+'" data-action="browse-filter" data-arg="'+v+'" data-focus="browse-filter:'+v+'" aria-pressed="'+(on?'true':'false')+'">'+v+'</button>';}).join('')+'</span>';}
function footer(){var browse=state.page==='home'||state.page==='search'||state.page==='organize';return '<footer><div class="key-hints"><span><b class="key">方向</b>选择</span><span><b class="key">确定</b>确认</span><span><b class="key">返回</b>返回</span></div>'+(browse?'<div class="browse-controls" aria-label="浏览全部游戏">'+btn('上一页','browse','-1')+'<span id="browse-position" aria-live="polite"></span>'+btn('下一页','browse','1')+(state.page==='organize'?'':browseFilter())+btn(state.page==='home'?'分类':state.page==='search'?'筛选':'整理工具','browse-tools')+'</div>':'')+'<small id="library-status">'+libraryStatus()+'</small></footer>';}
function updateBrowse(){var cinemaScroll=app.querySelector('.cinema-scroll');if(cinemaScroll)syncCinemaViewport(cinemaScroll);remoteCovers.scan();var label=document.getElementById('browse-position');if(!label||['home','search','organize'].indexOf(state.page)<0)return;var count=pagedLibrary&&pagedLibrary.active()?pagedLibrary.total():browseState.list.length,total=Math.max(1,Math.ceil(count/browseState.size));label.textContent=(browseState.page+1)+' / '+total+' 页 · '+count+' 款'+(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.pending()?'（检索中）':state.libraryLoading?'（加载中）':'');var prev=app.querySelector('[data-action="browse"][data-arg="-1"]'),next=app.querySelector('[data-action="browse"][data-arg="1"]');if(prev){prev.disabled=browseState.page===0;prev.setAttribute('aria-disabled',String(prev.disabled));}if(next){next.disabled=!state.libraryLoading&&browseState.page>=total-1;next.setAttribute('aria-disabled',String(next.disabled));}}
function scrollBrowse(direction){if(state.prefs.layout==='cinema')cinemaPaging=true;var moved=turnPage(direction,0,direction<0);if(!moved&&direction>0&&state.libraryLoading)toast('游戏目录仍在加载，稍后可继续浏览');if(!moved)cinemaPaging=false;return moved;}
function hallShortcut(command,repeat){
 if(state.busy||state.dialog||state.packProgress||state.gameLoad)return false;
 if(command==='home'?['home','search','detail','settings'].indexOf(state.page)<0:['home','search'].indexOf(state.page)<0)return false;
 if(repeat)return true;
 if(command==='next'){scrollBrowse(1);return true;}
 if(command==='home'){
  if(state.page==='search'){browseState.page=0;refreshResults('query',true);}
  else{var previous=state.page;state.page='home';state.tab='全部游戏';browseState.page=0;browseState.key=null;if(previous==='home')refreshResults('tab:全部游戏',true);else render('tab:全部游戏');}
 }else{browseState.page=0;refreshResults(state.page==='search'?'query':'tab:'+state.tab,true);}
 var main=app.querySelector('main');if(main){if(state.page==='search'&&command==='home')focusKey('query');else{var first=main.querySelector('[data-action="detail"]');if(first)first.focus();}main.scrollTop=0;updateBrowse();}return true;
}

function title(name,back,extra){return '<div class="page-title">'+btn('← 返回'+(back||'游戏厅'),'back')+'<h2>'+name+'</h2>'+(extra?'<small>'+esc(extra)+'</small>':'')+'</div>';}
function screw(){return '<i class="screw left">+</i><i class="screw right">+</i>';}
function card(g){return '<button class="cartridge" data-action="detail" data-arg="'+esc(g.id)+'" data-focus="game:'+esc(familyId(g))+'"><span class="game-cover">'+gameImage(g,g.title+'实际游戏画面')+'</span>'+installationBadge(g,true)+'<span class="label"><strong>'+esc(g.title)+'</strong><small>'+[ArcadeLib.isArcade(g)?'街机':'',(typeof playersLabel==='function'?playersLabel(g):(g&&g.players)),familyCount(g)>1?familyCount(g)+'个版本':''].filter(Boolean).map(esc).join(' · ')+'</small></span>'+screw()+'</button>';}
function gameBy(id){return pagedLibrary&&pagedLibrary.active()&&pagedLibrary.game(id)||ensureGameIndex().byId[id];}
function platformLabel(g){return ArcadeLib.platformLabel(g);}
// 人数只在信息可信时显示；导入或目录缺失的占位值不落到界面上。
function familyId(g){return g.group||g.id;}
function familyVersions(g){return pagedLibrary&&pagedLibrary.active()&&pagedLibrary.family(g)||ensureGameIndex().families[familyId(g)]||[g];}
function familyCount(g){return g.directoryFamilyCount||familyVersions(g).length;}
function uniqueGames(list){var seen={},out=[];list.forEach(function(g){var id=familyId(g);if(!seen[id]){seen[id]=true;out.push(g);}});return out;}
function isFavorite(g){return state.prefs.favorites.indexOf(familyId(g))>=0;}
function chooseVersion(){if(pagedLibrary&&pagedLibrary.active()&&!pagedLibrary.familyLoaded(state.current)){var currentGame=state.current;toast('正在读取游戏版本…');pagedLibrary.loadFamily(currentGame).then(function(){if(state.current===currentGame&&state.page==='detail')chooseVersion();}).catch(function(e){toast(e.message);});return;}var current=state.current,versions=familyVersions(current),selected=0;versions.forEach(function(g,i){if(g.id===current.id&&g.hash===current.hash)selected=i;});var buttons=versions.map(function(g){return {text:g.version+(g.id===current.id&&g.hash===current.hash?' · 当前':''),primary:g.id===current.id&&g.hash===current.hash,fn:function(){showDetail(g.id);}};});buttons.push({text:'返回游戏详情',fn:function(){render('versions:');}});dialog('选择游戏版本','<p>同一游戏的不同版本独立保存进度。切换版本不会覆盖已有存档。</p>',buttons,selected);state.dialog.returnFocus='versions:';}

function installedVisible(g){if(state.installed==='全部')return true;var v=installationCache[installationKey(g)];return state.installed==='已安装'?v!==false:v===false;}
function visibleGames(){if(pagedLibrary&&pagedLibrary.active())return pagedLibrary.list(browsePreferred);var ix=ensureGameIndex(),cacheKey=JSON.stringify([state.page,state.tab,state.query,state.players,state.genre,state.installed,state.prefs.homeOrder,state.prefs.favorites,state.prefs.recent]);if(visibleCache&&visibleCache.key===cacheKey)return visibleCache.list;var qTokens=ArcadeLib.tokenize(state.query),scores=Object.create(null),favorites=Object.create(null),recent=Object.create(null);state.prefs.favorites.forEach(function(id){favorites[id]=true;});state.prefs.recent.forEach(function(id,i){recent[id]=i+1;});var out=ArcadeLib.indexedOrder(ix,state.prefs.homeOrder).games.filter(function(g){if(typeof installedVisible==='function'&&!installedVisible(g))return false;if(state.page==='search'){var s=ArcadeLib.matchGame(g,ix,qTokens);if(!s)return false;scores[g.id]=s;return (state.players==='全部'||g.players===state.players)&&(state.genre==='全部'||g.genre===state.genre);}if(state.tab==='红白机')return !g.system||g.system==='nes';if(state.tab==='街机')return ArcadeLib.isArcade(g);if(state.tab==='GBA')return ArcadeLib.isHandheld(g);if(state.tab==='MD')return ArcadeLib.isMd(g);if(state.tab==='SFC')return ArcadeLib.isSfc(g);if(TAB_SYSTEM[state.tab])return g.system===TAB_SYSTEM[state.tab];if(state.tab==='双人合作')return g.players==='双人合作';if(state.tab==='我的收藏')return !!favorites[familyId(g)];if(state.tab==='最近玩过')return !!recent[g.id];return true;});if(state.page==='search'&&qTokens.length)out.sort(function(a,b){return (scores[b.id]||0)-(scores[a.id]||0);});if(state.page==='home'&&state.tab==='最近玩过')out.sort(function(a,b){return recent[a.id]-recent[b.id];});out=uniqueGames(out);visibleCache={key:cacheKey,list:out};return out;}

// 机型 tab 的候选池：顺序即折叠顺序（越靠后越先被收进「更多」）。
// 是否显示只看资源数量，放不放得下交给 fitHomeTabs 按真实宽度测量。
var PLATFORM_TABS=[['gba','GBA'],['md','MD'],['sfc','SFC'],['gbc','GBC'],['wsc','WSC'],['pce','PCE'],['sms','SMS'],['gg','GG'],['sg1k','SG-1000'],['tg','TG-16'],['sgx','SGX'],['ngp','NGP'],['lynx','Lynx'],['a2600','2600'],['a7800','7800'],['vb','VB'],['psp','PSP'],['ps1','PS1']];
var TAB_SYSTEM={};PLATFORM_TABS.forEach(function(item){TAB_SYSTEM[item[1]]=item[0];});
function platformTabCounts(){return pagedLibrary&&pagedLibrary.active()&&pagedLibrary.stats()?pagedLibrary.stats().categories:ensureGameIndex().categories;}
function homeTabs(){var counts=platformTabCounts(),tabs=['全部游戏','红白机'];if(counts.arcade)tabs.push('街机');PLATFORM_TABS.forEach(function(item){if(counts[item[0]])tabs.push(item[1]);});return tabs;}
// 机型不再是「固定二级」：全部进候选池，由 fitHomeTabs 按宽度决定谁被收进「更多」。
function morePlatformTabs(){return [];}
function homeNavKey(){return homeTabs().concat(['更多'],morePlatformTabs(),['双人合作','我的收藏','最近玩过'],['展开:'+!!state.morePlatforms,'激活:'+!!state.moreActive,'收缩:'+(state.navHidden||[]).join(',')]).join('|');}
function allHomeTabs(){return homeTabs().concat(morePlatformTabs());}
var navFitCache={key:'',hidden:[]};
/* 账号页（登录/注册）是一块固定高度的面板（height:100% + overflow:hidden）。
   电视分辨率偏低、系统字体偏大或带显示安全区时，内容会比面板高，底部按钮和说明就被裁掉。
   这里按面板真实可用高度等比缩小字号，直到装得下；缩到下限仍放不下时才交给面板滚动。 */
function fitAuthPanel(){
 var panel=document.querySelector('.netplay-auth-panel');
 if(!panel)return;
 panel.style.fontSize='';
 var size=parseFloat(window.getComputedStyle(panel).fontSize)||12.8,i;
 for(i=0;i<4;i++){
  var avail=panel.clientHeight,need=panel.scrollHeight;
  if(!avail||need<=avail+1)return;
  size=Math.max(8.5,size*avail/need*0.98);
  panel.style.fontSize=size.toFixed(2)+'px';
 }
}
function fitHomeTabs(){var all=allHomeTabs(),utility=['双人合作','我的收藏','最近玩过'],host=(typeof app!=='undefined'&&app)||(typeof document!=='undefined'?document.body:null);if(!host||typeof document==='undefined'||!document.createElement)return [];var viewport=typeof window==='undefined'?1280:(window.innerWidth||1280);var key=viewport+'x'+(typeof window==='undefined'?720:(window.innerHeight||720))+'|'+state.prefs.theme+'|'+state.prefs.layout+'|'+all.join(',');if(navFitCache.key===key)return navFitCache.hidden;var probe=document.createElement('div');probe.className='library-nav';probe.style.cssText='position:absolute;left:-99999px;top:0;width:100%;visibility:hidden;pointer-events:none';host.appendChild(probe);function wrapped(hidden){var visible=all.filter(function(t){return hidden.indexOf(t)<0;});probe.innerHTML='<nav class="library-primary">'+visible.map(function(t){return btn(esc(t),'tab',t);}).join('')+(visible.length<all.length?btn('更多','more-platforms','','','more-platforms:',false):'')+utility.map(function(t){return btn(esc(t),'tab',t);}).join('')+'</nav>';var buttons=probe.querySelectorAll('button'),first=buttons.length?buttons[0].offsetTop:0;for(var i=0;i<buttons.length;i++)if(buttons[i].offsetTop>first+2)return true;return false;}var hidden=[],maxHide=Math.max(0,all.length-2);for(var count=1;count<=maxHide&&wrapped(hidden);count++)hidden=all.slice(all.length-count);host.removeChild(probe);navFitCache={key:key,hidden:hidden};return hidden;}
function renderHomeNav(){var hidden=fitHomeTabs(),all=allHomeTabs();state.navHidden=hidden;var tabs=all.filter(function(t){return hidden.indexOf(t)<0;}),more=all.filter(function(t){return hidden.indexOf(t)>=0;}),expanded=!!state.morePlatforms&&more.length,utility=['双人合作','我的收藏','最近玩过'],key=homeNavKey(),primary=tabs.concat(more.length?['更多']:[]).concat(utility),primarySelected=function(t){return !expanded&&t===state.tab?'selected':''};return '<div class="library-nav" data-library-categories="'+esc(key)+'"><nav class="library-primary'+(primary.length>8?' nav-many':'')+'">'+tabs.map(function(t){return btn(esc(t),'tab',t,primarySelected(t));}).join('')+(more.length?btn('更多 '+(expanded?'▲':'▼'),'more-platforms','',expanded&&state.moreActive?'selected':'','more-platforms:',false):'')+utility.map(function(t){return btn(esc(t),'tab',t,primarySelected(t));}).join('')+'</nav>'+(expanded?'<nav class="library-secondary" aria-label="更多游戏平台">'+more.map(function(t){return btn(esc(t),'tab',t,t===state.tab?'selected':'');}).join('')+'</nav>':'')+'</div>';}
function homeResults(list){if(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.error())return '<div class="empty"><h2>游戏检索未完成</h2><p>'+esc(pagedLibrary.error())+'</p>'+btn('重试','directory-retry','','primary')+'</div>';if(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.pending()&&!list.length)return '<div class="empty"><h2>正在读取游戏…</h2></div>';return list.length?'<div class="grid">'+list.map(card).join('')+'</div>':'<div class="empty"><h2>'+(state.libraryLoading?'正在准备游戏目录…':state.tab==='我的收藏'?'还没有收藏的游戏':'这里还没有游戏')+'</h2><p>'+(state.libraryLoading?'其余游戏正在后台加载，请稍候。':'进入游戏详情可以收藏，开始游玩后会出现在最近玩过。')+'</p>'+(games.length?btn('查看全部游戏','tab','全部游戏','primary'):btn('导入自己的游戏','import-games','','primary'))+'</div>';}
function cinemaLibraryKey(){return [state.tab,state.query,state.players,state.genre].join('|');}
var cinemaPaging=false,cinemaTurn=null;
function cinemaLibraryList(page){var key=cinemaLibraryKey();if(cinemaLibrary.key!==key){cinemaLibrary={key:key,pages:Object.create(null),list:[]};}if(page&&page.length)cinemaLibrary.pages[browseState.page]=page.slice();Object.keys(cinemaLibrary.pages).forEach(function(k){if(Number(k)<browseState.page-1)delete cinemaLibrary.pages[k];});var seen=Object.create(null),out=[];Object.keys(cinemaLibrary.pages).map(Number).sort(function(a,b){return a-b;}).forEach(function(index){cinemaLibrary.pages[index].forEach(function(game){var family=familyId(game);if(seen[family])return;seen[family]=true;out.push(game);});});cinemaLibrary.list=out;return out;}
function renderHome(){var list=pageList(visibleGames());if(state.prefs.layout==='cinema')return renderCinemaHome(cinemaLibraryList(list));return renderHomeNav()+'<main id="scroll-main" class="classic-home-scroll"><div id="game-results">'+homeResults(list)+'</div></main>';}
function cinemaCard(g,active){return '<button class="cinema-card'+(active?' is-active':'')+'" data-action="detail" data-arg="'+esc(g.id)+'" data-focus="game:'+esc(familyId(g))+'"><span class="game-cover">'+gameImage(g,g.title+'实际游戏画面')+'</span>'+installationBadge(g,true)+'<span class="label"><strong>'+esc(g.title)+'</strong><small>'+esc((typeof playersLabel==='function'?playersLabel(g):(g&&g.players)))+'</small></span></button>';}
function renderCinemaHome(list){var first=list[0],selected=first&&focusedKey()&&/^game:/.test(focusedKey())?gameBy(focusedKey().slice(5)):null,hero=selected||first;var feature=hero?'<div class="cinema-hero"><div class="cinema-hero-art">'+gameImage(hero,hero.title+'游戏背景',state.prefs.hallLightweight!==true)+'</div><div class="cinema-hero-shade"></div><div class="cinema-hero-info"><div class="cinema-hero-copy">'+(hero?cinemaHeroCopy(hero):'')+'</div></div></div>':'<div class="cinema-empty"><h2>'+(state.libraryLoading?'游戏库正在准备':'这里还没有游戏')+'</h2><p>'+(state.libraryLoading?'导入游戏后即可在这里开始。':'进入游戏详情可以收藏，开始游玩后会出现在最近玩过。')+'</p>'+(!state.libraryLoading?btn('导入自己的游戏','import-games','','primary'):'')+'</div>';
 return '<div class="cinema-home'+(!hero?' is-empty':'')+'">'+(hero?feature:'')+'<div class="cinema-blur-backdrop" aria-hidden="true"></div>'+renderHomeNav()+'<main id="scroll-main" class="cinema-scroll">'+(list.length?'<section class="grid cinema-grid" aria-label="游戏库">'+list.map(function(g){return cinemaCard(g,hero&&familyId(g)===familyId(hero));}).join('')+'</section>':feature||((pagedLibrary&&pagedLibrary.active()&&pagedLibrary.error())?'<div class="empty"><h2>游戏检索未完成</h2><p>'+esc(pagedLibrary.error())+'</p>'+btn('重试','directory-retry','','primary')+'</div>':(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.pending())?'<div class="empty"><h2>正在读取游戏…</h2></div>':'<div class="empty"><h2>这个分类还没有游戏</h2><p>换一个标签看看，或到「设置」里检查游戏目录。</p></div>'))+'</main></div>';}
function shortRemoteStatus(value){return value&&value.length>56?value.slice(0,56)+'…':value;}function libraryStatus(){var brief=shortRemoteStatus(remoteStatus);if(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.stats()){var stats=pagedLibrary.stats();return stats.families+'款游戏 · '+stats.versions+'个版本'+(brief?' · '+brief:'');}return (state.libraryLoading?'已加载 ':'')+ensureGameIndex().count+'款游戏 · '+games.length+'个版本'+(state.libraryLoading?' · 目录准备中…':'')+(brief?' · '+brief:'');}
function updateLibraryStatus(){var label=document.getElementById('library-status');if(label)label.textContent=libraryStatus();var heading=document.getElementById('search-heading');if(heading)heading.textContent=searchHeading();updateBrowse();}
function syncCinemaResults(preferred){var grid=app.querySelector('.cinema-grid'),main=app.querySelector('.cinema-scroll'),focus=preferred||focusedKey(),all=visibleGames(),page=pageList(all),list=cinemaLibraryList(page),desired=list.map(function(g){return g.id;}),instant=cinemaPaging;if(!desired.length&&grid&&pagedLibrary&&pagedLibrary.active()&&pagedLibrary.pending()&&grid.querySelectorAll('.cinema-card').length){updateLibraryStatus();return true;}if(!grid||!desired.length){render(focus);return false;}var cards=Array.prototype.slice.call(grid.querySelectorAll('.cinema-card')),existing=cards.map(function(card){return card.getAttribute('data-arg');});if(existing.join('\u0000')===desired.join('\u0000')){browsePreferred=null;updateLibraryStatus();cinemaPaging=false;return true;}
 // Page turns only append: keep the on-screen cards, drop the ones that scrolled out of the window, then add the rest.
 var keep=0;for(var offset=0;offset<existing.length;offset++){var size=existing.length-offset;if(size>desired.length)continue;var same=true;for(var i=0;i<size;i++)if(existing[offset+i]!==desired[i]){same=false;break;}if(same){keep=size;break;}}
 if(!keep){if(existing.length){if(!cinemaPaging){render(focus);return false;}var activeEl=document.activeElement,activeIndex=activeEl&&grid.contains(activeEl)?existing.indexOf(activeEl.getAttribute('data-arg')):-1,activeColumns=Math.max(1,cinemaGridColumns(grid)),activeColumn=activeIndex>=0?activeIndex%activeColumns:0,activeRow=activeIndex>=0?Math.floor(activeIndex/activeColumns):0;var swapHtml=list.map(function(g){return cinemaCard(g);});for(var si=0;si<swapHtml.length;si++){if(!cards[si]){grid.insertAdjacentHTML('beforeend',swapHtml[si]);continue;}if(existing[si]!==desired[si])cards[si].outerHTML=swapHtml[si];}for(var sj=swapHtml.length;sj<cards.length;sj++)cards[sj].remove();hydrateCovers();hydrateInstallations();cinemaPaging=false;cinemaTurn=null;browsePreferred=null;var swappedCards=grid.querySelectorAll('.cinema-card'),swapColumns=Math.max(1,cinemaGridColumns(grid)),swapPick=null;if(main){var swapMaxTop=Math.max(0,main.scrollHeight-main.clientHeight);if(main.scrollTop>swapMaxTop)main.scrollTop=swapMaxTop;}if(swappedCards.length){var swapRow=Math.min(activeRow,Math.floor((swappedCards.length-1)/swapColumns));swapPick=swappedCards[Math.min(swappedCards.length-1,swapRow*swapColumns+activeColumn)]||swappedCards[Math.min(swappedCards.length-1,swapRow*swapColumns)];}if(swapPick){swapPick.focus({preventScroll:true});cinemaHeroFocus();}updateLibraryStatus();remoteCovers.scan();return true;}}
 var anchor=keep<existing.length?cards[keep]:null,anchorTop=anchor?anchor.getBoundingClientRect().top:0;
 if(anchor){for(var drop=0;drop<existing.length-keep;drop++)cards[drop].remove();}
 var appended=desired.slice(keep);
 if(appended.length){grid.insertAdjacentHTML('beforeend',list.slice(keep).map(function(g){return cinemaCard(g);}).join(''));hydrateCovers();hydrateInstallations();}
 if(anchor&&main)main.scrollTop+=anchor.getBoundingClientRect().top-anchorTop;cinemaPaging=false;browsePreferred=null;updateLibraryStatus();remoteCovers.scan();
 // 一页 40 条不是列数的整数倍，新页区块会整体错位；翻页后按「视觉同一列」选落点，避免焦点横向跳列。
 if(cinemaTurn){var turnInfo=cinemaTurn;cinemaTurn=null;var turnColumns=cinemaGridColumns(grid),turnCards=grid.querySelectorAll('.cinema-card'),pick=-1;for(var t=keep;t<turnCards.length;t++){if(t%turnColumns===turnInfo.column){pick=t;break;}}if(pick<0)pick=Math.min(turnCards.length-1,keep);var pickCard=turnCards[pick];if(pickCard){pickCard.focus({preventScroll:true});cinemaHeroFocus();revealCinemaCard(pickCard,false,instant);}return !!appended.length;}
 if(/^game:/.test(focus)){var target=app.querySelector('.cinema-grid .cinema-card[data-focus="'+focus+'"]');if(target){target.focus({preventScroll:true});cinemaHeroFocus();revealCinemaCard(target,false,instant);}}
 remoteCovers.scan();return !!appended.length;}
function refreshResults(preferred,resetScroll){if(state.page==='home'&&state.prefs.layout==='cinema'&&!state.dialog){if(/^browse:/.test(String(preferred||''))){updateLibraryStatus();return;}syncCinemaResults(preferred);return;}var target=document.getElementById('game-results');if(!target||['home','search','organize'].indexOf(state.page)<0||state.dialog){render(preferred);return;}var focus=preferred||focusedKey(),scroll=state.page==='search'?app.querySelector('.search-results'):app.querySelector('main'),top=scroll?scroll.scrollTop:0;browsePreferred=focus;var all=state.page==='organize'&&!(pagedLibrary&&pagedLibrary.active())?ArcadeLib.indexedOrder(ensureGameIndex(),state.orderDraft).cards:visibleGames(),list=pageList(all);target.innerHTML=state.page==='home'?homeResults(list):state.page==='search'?searchResults(list):orderResults(list);browsePreferred=null;
 if(state.page==='home'){var nav=app.querySelector('.library-nav');if(nav.getAttribute('data-library-categories')!==homeNavKey())nav.outerHTML=renderHomeNav();else Array.prototype.forEach.call(nav.querySelectorAll('button[data-action="tab"]'),function(button){button.classList.toggle('selected',button.getAttribute('data-arg')===state.tab);});}
 if(state.page==='search'){var query=document.getElementById('query');if(query&&!query.arcadeComposing&&query.value!==state.query)query.value=state.query;Array.prototype.forEach.call(app.querySelectorAll('.filters button'),function(button){button.classList.toggle('active',button.getAttribute('data-arg')===(button.getAttribute('data-action')==='players'?state.players:state.genre));});}
 if(state.page==='organize'){var toolbar=app.querySelector('.order-toolbar');toolbar.outerHTML=renderOrderToolbar(all);}
 if(scroll)scroll.scrollTop=resetScroll?0:top;hydrateCovers();hydrateInstallations();updateLibraryStatus();if(!textEditField)focusKey(focus);}

function startOrganize(){if(pagedLibrary&&pagedLibrary.active()){state.busy=true;toast('正在读取游戏顺序…');pagedLibrary.order().then(function(ids){state.busy=false;state.orderBaseline=ids.slice();state.orderDraft=ids;state.orderSelected=ids[0]||null;state.orderMoving=false;state.page='organize';render(state.orderSelected?'order:'+state.orderSelected:'order-save:');}).catch(function(e){state.busy=false;toast(e.message);});return;}state.orderDraft=ArcadeLib.indexedOrder(ensureGameIndex(),state.prefs.homeOrder).order.slice();state.orderSelected=state.orderDraft[0]||null;state.orderMoving=false;state.page='organize';render(state.orderSelected?'order:'+state.orderSelected:'order-save:');}
function orderDirty(){if(pagedLibrary&&pagedLibrary.active())return JSON.stringify(state.orderDraft)!==JSON.stringify(state.orderBaseline);return JSON.stringify(state.orderDraft)!==JSON.stringify(ArcadeLib.indexedOrder(ensureGameIndex(),state.prefs.homeOrder).order);}
function closeOrganize(){state.orderDraft=null;state.orderSelected=null;state.orderMoving=false;state.dragOrder=null;state.page='home';state.tab='全部游戏';render('organize:');}
function cancelOrganize(){if(!orderDirty())return closeOrganize();dialog('放弃这次整理？','<p>还没有保存，原来的首页顺序会保留。</p>',[{text:'继续整理',primary:true,fn:function(){render('order:'+state.orderSelected);}},{text:'放弃更改',fn:closeOrganize}]);}
function moveOrder(index,focus){state.orderDraft=ArcadeLib.moveHomeGame(state.orderDraft,state.orderSelected,index);if(focus.indexOf('order:')!==0)state.orderMoving=false;refreshResults(focus);}
function orderColumns(){var cards=app.querySelectorAll('[data-action="order-select"]');if(!cards.length)return 1;for(var i=1;i<cards.length;i++)if(cards[i].offsetTop>cards[0].offsetTop+5)return i;return cards.length;}
function saveOrder(){if(!state.orderDraft)return;var next=Object.assign({},state.prefs,{homeOrder:state.orderDraft.slice()}),selected=state.orderSelected;state.busy=true;render('order-save:');Store.set('prefs',next).then(function(){state.prefs=next;state.busy=false;state.orderDraft=null;state.orderSelected=null;state.orderMoving=false;state.page='home';state.tab='全部游戏';render(selected?'game:'+selected:'organize:');toast('首页顺序已保存');}).catch(function(e){state.busy=false;errorDialog('顺序没有保存',e,function(){render('order-save:');});});}
function resetOrder(){dialog('恢复经典排序？','<p>按熟悉的经典游戏重新排列，点击保存后生效。</p>',[{text:'恢复经典排序',fn:function(){if(pagedLibrary&&pagedLibrary.active()){pagedLibrary.order([]).then(function(ids){state.orderDraft=ids;state.orderSelected=ids[0]||null;state.orderMoving=false;render(state.orderSelected?'order:'+state.orderSelected:'order-save:');}).catch(function(e){toast(e.message);});return;}state.orderDraft=ArcadeLib.indexedOrder(ensureGameIndex(),[]).order.slice();state.orderSelected=state.orderDraft[0]||null;state.orderMoving=false;render(state.orderSelected?'order:'+state.orderSelected:'order-save:');}},{text:'取消',primary:true,fn:function(){render();}}],1);}
function renderOrderToolbar(all){if(pagedLibrary&&pagedLibrary.active())all={length:state.orderDraft.length};var selected=gameBy(state.orderSelected)||(ensureGameIndex().families[state.orderSelected]||[])[0],index=state.orderDraft.indexOf(state.orderSelected);return '<div class="order-toolbar"><div class="order-caption" role="status"><strong>'+(selected?esc(selected.title)+' · 第 '+(index+1)+' / '+all.length+' 位':'还没有游戏')+'</strong><p>'+(state.orderMoving?'移动中：方向键调整位置，确定键放下。':'确定选中游戏，进入上方操作栏；选择“移动位置”后用方向键排序。')+'</p></div><div class="order-actions">'+btn('移动位置','order-move','','',null,!selected)+btn('前移','order-shift','-1','',null,index<=0)+btn('后移','order-shift','1','',null,index<0||index>=all.length-1)+btn('置顶','order-top','','',null,index<=0)+btn('移至末尾','order-bottom','','',null,index<0||index>=all.length-1)+btn('修改封面','order-cover','','',null,!selected)+btn('恢复经典排序','order-reset')+'</div></div>';}
function orderResults(list){if(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.pending()&&!list.length)return '<div class="empty"><h2>正在读取游戏…</h2></div>';return '<div class="grid order-grid">'+list.map(function(g,i){var id=familyId(g),isSelected=id===state.orderSelected;return '<button class="cartridge order-card'+(isSelected&&state.orderMoving?' is-moving':'')+'" draggable="true" data-action="order-select" data-arg="'+esc(id)+'" data-focus="order:'+esc(id)+'" aria-pressed="'+isSelected+'" aria-label="第'+(browseState.page*browseState.size+i+1)+'位 '+esc(g.title)+'"><span class="order-number">'+(browseState.page*browseState.size+i+1)+'</span>'+gameImage(g,g.title)+'<span class="label"><strong>'+esc(g.title)+'</strong><small>'+(isSelected?(state.orderMoving?'移动中 · 确定键放下':'已选中 · 确定键操作'):esc((typeof playersLabel==='function'?playersLabel(g):(g&&g.players))))+'</small></span>'+screw()+'</button>';}).join('')+'</div>'+(list.length?'':'<div class="empty"><h2>还没有游戏</h2><p>导入游戏后就可以整理首页。</p></div>');}
function renderOrganize(){var all=pagedLibrary&&pagedLibrary.active()?visibleGames():ArcadeLib.indexedOrder(ensureGameIndex(),state.orderDraft).cards;return title('整理首页')+renderOrderToolbar(all)+'<main id="scroll-main"><div id="game-results">'+orderResults(pageList(all))+'</div></main>';}

function remotePrimaryButton(g,text,action,arg,classes){if(ArcadeLib.corePending&&ArcadeLib.corePending(g.system))return btn('暂不支持运行',action,arg,classes);if(g!==remoteInstallGame)return btn(text,action,arg,classes);var p=state.remoteProgress||{},percent=p.total?Math.min(100,Math.floor(p.done*100/p.total)):0;var html=btn('下载中 '+percent+'%<small>'+esc(p.message||'正在准备资源')+'</small>',action,arg,(classes||'')+' remote-download-button');return html.replace('<button ','<button aria-busy="true" style="background-image:linear-gradient(to right,rgba(255,255,255,.25) '+percent+'%,transparent '+percent+'%)" ');}
function detailHeading(g,cls){var long=(g.title||'').length>26?' is-long':'';return '<div class="detail-heading'+(cls?' '+cls:'')+long+'"><h2 title="'+esc(g.title)+'">'+esc(g.title)+'</h2><button class="detail-settings" data-action="game-settings" data-focus="game-settings:" aria-label="游戏设置" title="游戏设置">设置</button></div>';}
function pspGame(g){return !!g&&g.system==='psp';}
function pspReceiverAvailable(){return native&&native.isTelevision&&native.isTelevision()&&native.pspStreamAvailable&&native.pspStreamAvailable();}
function pspCastButton(g){return pspGame(g)&&native&&native.pspAvailable&&native.pspAvailable()&&native.pspStreamAvailable&&native.pspStreamAvailable()?btn('投到电视','psp-cast'):'';}
function startPsp(game,restore,cast){
 if(!native||!native.pspAvailable||!native.pspAvailable())return dialog('请在支持 PSP 的安卓手机上打开','<p>电视可使用「PSP 大屏接收」播放手机画面。</p>',[{text:'返回',primary:true,fn:function(){render('start:');}}]);
 native.openPsp(game.hash,restore,cast);
}
function gameDescription(g){
 return g.description?'<p class="detail-note">'+esc(g.description)+'</p>':'';
}
function renderDetail(){var g=state.current;if(!g)return '';if(state.prefs.layout==='cinema')return renderCinemaDetail(g);var recent=latestGameSlot(state.slots)||latestGameSlot(detailMultitapSlots);var remoteText=g.remoteCatalog?(RemoteCatalogModel.requestable(g)?(netplayUI&&netplayUI.session&&netplayUI.session.token?'下载安装':'登录下载'):(RemoteCatalogModel.pending(g)?'资源待发布':'暂不可用')):(recent?'从头开始':'开始游戏');return title('游戏详情')+'<main><div class="details"><div class="cartridge hero-cartridge">'+gameImage(g,g.title,true)+'<span class="label"><strong>'+esc(g.title)+'</strong><small>'+platformLabel(g)+'</small></span>'+screw()+'</div><div class="detail-copy">'+(typeof detailHeading==='function'?detailHeading(g):'<h2>'+esc(g.title)+'</h2>')+'<p>'+(typeof playersPart==='function'?playersPart(g):'')+esc(platformLabel(g))+'</p><div class="version version-picker"><span>版本：'+esc(g.version)+'</span>'+(familyCount(g)>1?btn('切换版本（'+familyCount(g)+'）','versions'):'')+'</div>'+gameDescription(g)+gameSourceSummary(g)+'<div class="stack">'+continueGameButton(g)+pspCastButton(g)+remotePrimaryButton(g,remoteText+'<small>'+(g.remoteCatalog?(RemoteCatalogModel.requestable(g)?'仅安装当前游戏':(RemoteCatalogModel.pending(g)?'资源待发布，暂时无法下载':'暂未提供单独安装资源')):'进入原游戏标题画面')+'</small>'+installationBadge(g,false),'start','',''+(!recent?'primary':''))+'</div><div class="detail-minor">'+(!pspGame(g)&&!ArcadeLib.isHandheld(g)&&!(ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g))?btn('网络联机','netplay'):'')+btn('操作说明','help')+btn('检查资源','check-game')+btn(isFavorite(g)?'取消收藏':'加入收藏','favorite')+'</div>'+(g===remoteInstallGame?btn('取消下载','cancel-remote'):'')+'<p class="detail-note">'+(pspGame(g)?'使用实体手柄或手机屏幕按键游玩。投到电视需要两端连接同一局域网。':g.system==='ps1'?'使用单盘 CHD 在安卓设备上游玩。':ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g)?'当前卡带平台暂不支持网络联机；操作以原游戏为准。':ArcadeLib.isHandheld(g)?'GBA当前支持单机游玩，暂不支持联机交换或对战。':'单双人模式请在原游戏菜单中选择。')+'</p></div></div></main>';}
function searchHeading(){if(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.pending())return '正在检索游戏…';return state.libraryLoading?'正在准备完整目录，当前搜索结果尚未完整…':'匹配游戏';}
function searchResults(list){if(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.error())return '<div class="empty"><h2>游戏检索未完成</h2><p>'+esc(pagedLibrary.error())+'</p>'+btn('重试','directory-retry','','primary')+'</div>';if(pagedLibrary&&pagedLibrary.active()&&pagedLibrary.pending()&&!list.length)return '<div class="empty"><p>请稍候，正在整理搜索结果。</p></div>';return (list.length?'<div class="grid">'+list.map(card).join('')+'</div>':'<div class="empty"><h2>'+(state.libraryLoading?'目录正在加载，请稍候…':'没有找到匹配的游戏')+'</h2><p>'+(state.libraryLoading?'当前结果尚未完整，加载完成后将自动更新。':'试试其他名称或拼音首字母，也可以清除筛选条件。')+'</p>'+btn('清空搜索与筛选','clear-all','','primary')+btn('查看全部游戏','home')+'</div>');}
function renderCinemaDetail(g){var recent=latestGameSlot(state.slots)||latestGameSlot(detailMultitapSlots),remoteText=g.remoteCatalog?(RemoteCatalogModel.requestable(g)?(netplayUI&&netplayUI.session&&netplayUI.session.token?'下载安装':'登录下载'):(RemoteCatalogModel.pending(g)?'资源待发布':'暂不可用')):(recent?'从头开始':'开始游戏');return '<main class="cinema-detail-page"><div class="cinema-detail-backdrop" aria-hidden="true">'+gameImage(g,g.title+'游戏背景',true)+'</div><section class="cinema-detail-art">'+gameImage(g,g.title+'游戏画面',true)+'<div class="cinema-detail-shade"></div><span class="cinema-detail-frame" aria-hidden="true"></span></section><section class="cinema-detail-copy"><small class="cinema-detail-platform">'+esc(platformLabel(g))+(typeof playersTail==='function'?playersTail(g):'')+'</small>'+(typeof detailHeading==='function'?detailHeading(g,'cinema-detail-heading'):'<h2>'+esc(g.title)+'</h2>')+'<p class="cinema-detail-summary">'+esc(g.genre||'')+'</p><div class="version-picker cinema-detail-version"><span>版本：'+esc(g.version)+'</span>'+(familyCount(g)>1?btn('切换版本（'+familyCount(g)+'）','versions'):'<small>当前仅有此版本</small>')+'</div>'+gameDescription(g)+gameSourceSummary(g)+'<div class="cinema-primary-actions">'+continueGameButton(g)+pspCastButton(g)+remotePrimaryButton(g,remoteText+'<small>'+(g.remoteCatalog?(RemoteCatalogModel.requestable(g)?'仅安装当前游戏':(RemoteCatalogModel.pending(g)?'资源待发布，暂时无法下载':'暂未提供单独安装资源')):'进入原游戏标题画面')+'</small>'+installationBadge(g,false),'start','',recent?'':'primary')+'</div><div class="cinema-secondary-actions">'+btn('操作说明','help')+btn('检查资源','check-game')+btn(isFavorite(g)?'取消收藏':'加入收藏','favorite')+(!pspGame(g)&&!ArcadeLib.isHandheld(g)&&!(ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g))?btn('网络联机','netplay'):'')+'</div>'+(g===remoteInstallGame?btn('取消下载','cancel-remote'):'')+'<p class="cinema-detail-note">'+(pspGame(g)?'使用实体手柄或手机屏幕按键游玩。投到电视需要两端连接同一局域网。':g.system==='ps1'?'使用单盘 CHD 在安卓设备上游玩。':ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g)?'当前卡带平台暂不支持网络联机；操作以原游戏为准。':ArcadeLib.isHandheld(g)?'GBA当前支持单机游玩，暂不支持联机交换或对战。':'单双人模式请在原游戏菜单中选择。')+'</p></section></main>';}
var GAME_GENRES=['动作','射击','益智','竞速','体育','棋牌','格斗','角色扮演','其他'],GAME_PLAYERS=['单人游戏','双人合作','双人对战','轮流游玩'];
function renderGameSettings(){var g=state.current;if(!g)return '';var currentPlayers=(typeof playersLabel==='function'?playersLabel(g):(g&&g.players))||'未设置';
 return title('游戏设置','游戏详情','只改本机显示，不改游戏文件')+'<main class="game-settings"><section class="cartridge settings-panel game-settings-panel"><div class="game-settings-cover">'+gameImage(g,g.title+'封面',true)+'</div><div class="game-settings-fields">'+
 '<div class="setting-row"><div><strong>封面</strong><small>更换后首页、详情页共用同一张封面；可随时恢复默认</small></div><div class="setting-actions">'+btn('更换封面','game-cover','','primary')+'</div></div>'+
 '<div class="setting-row"><div><strong>名称</strong><small>仅修改本机显示的名称，不影响游戏文件</small></div><div class="setting-actions"><input id="game-name" data-focus="game-name" value="'+esc(g.title)+'" maxlength="60" aria-label="游戏名称">'+btn('保存名称','game-name-save')+(native?btn('屏幕键盘','screen-keyboard','game-name'):'')+'</div></div>'+
 '<div class="setting-row"><div><strong>分类</strong><small>用于搜索页的类型筛选</small></div><div class="setting-actions">'+GAME_GENRES.map(function(x){return btn(x,'game-genre',x,(g.genre||'')===x?'active':'');}).join('')+'</div></div>'+
 '<div class="setting-row"><div><strong>人数</strong><small>当前：'+esc(currentPlayers)+'</small></div><div class="setting-actions">'+GAME_PLAYERS.map(function(x){return btn(x,'game-players',x,currentPlayers===x?'active':'');}).join('')+'</div></div>'+
 '<div class="setting-row"><div><strong>删除存档</strong><small>清空四个存档位和游戏内电池存档，收藏与封面保留</small></div><div class="setting-actions">'+btn('删除存档','game-delete-saves')+'</div></div>'+
 '<div class="setting-row"><div><strong>删除游戏资源</strong><small>删除已安装的游戏文件和封面，收藏、设置与存档默认保留</small></div><div class="setting-actions">'+(g.remoteCatalog?'<small>这个版本尚未安装到本机，安装后才可删除</small>':btn('删除游戏','game-delete'))+'</div></div>'+
 '</div></section></main>';}
function confirmDeleteSaves(){var g=state.current;if(!g)return;dialog('删除这个游戏的存档？','<p>'+esc(g.title)+' 的即时存档和游戏内存档会被清空，游戏本体和封面保留。</p><p class="notice">删除后无法恢复，可先到“存档备份”导出备份。</p>',[{text:'删除存档',fn:function(){deleteGameSaves(g);}},{text:'取消',primary:true,fn:function(){render('game-delete-saves:');}}],1);}
function deleteGameSaves(g){toast('正在删除存档…');var jobs=[];[0,1,2,3,4,5].forEach(function(n){jobs.push(Store.set(gameSlotKey(g,n,false),null));if(g.system==='sfc')jobs.push(Store.set(gameSlotKey(g,n,true),null));});if(native&&native.deleteGameSaves)jobs.push(Promise.resolve().then(function(){if(!native.deleteGameSaves(g.hash))throw new Error('设备端电池存档删除失败');}));Promise.all(jobs).then(function(){state.slots=[];detailMultitapSlots=[];render('game-delete-saves:');toast('存档已删除');},function(e){errorDialog('存档没有删除',e);});}
function confirmDeleteGame(){var g=state.current;if(!g)return;dialog('删除这个游戏？','<p>'+esc(g.title)+' 的安装文件和封面会被删除，收藏、设置和存档默认保留。</p><p class="notice">删除后可以从扩展目录重新安装。</p>',[{text:'删除游戏',fn:function(){deleteGame(g);}},{text:'取消',primary:true,fn:function(){render('game-delete:');}}],1);}
function deleteGame(g){if(native&&native.deleteGame){state.busy=true;render();native.deleteGame(g.hash);return;}dialog('无法删除','<p>当前版本尚不支持删除游戏资源，请更新应用后重试。</p>',[{text:'知道了',primary:true,fn:function(){render('game-delete:');}}]);}
function gameDeleted(ok,message){state.busy=false;if(!ok){errorDialog('删除没有完成',new Error(message||'请稍后重试'));return;}toast(message||'游戏已删除');state.current=null;state.page='home';state.tab='全部游戏';reloadCustomGames().then(function(){render('tab:全部游戏');}).catch(function(e){errorDialog('游戏目录读取失败',e);});}
function gameSummary(g){var genre=g&&g.genre?' · '+g.genre:'';return (g&&g.version?'版本 '+g.version:'当前版本')+genre;}
function renderCinemaSearch(list){return '<main class="cinema-search-page"><aside class="search-tools" aria-label="搜索工具"><div class="search-bar"><input id="query" type="search" data-focus="query" value="'+esc(state.query)+'" placeholder="中文名、俗称或拼音首字母" aria-label="搜索游戏">'+btn('清空','clear-query')+'</div><div class="cartridge keyboard"><div class="letters">'+'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').map(function(l){return btn(l,'type',l);}).join('')+'</div><div class="keyboard-actions">'+btn('删除','delete-char')+btn('中文输入','input')+'</div></div></aside><section class="search-results" aria-label="匹配游戏"><div class="filters"><div class="filter-group"><span class="filter-label">人数：</span><div class="filter-options">'+['全部','单人游戏','双人合作','双人对战','轮流游玩'].map(function(x){return btn(x==='单人游戏'?'单人':x,'players',x,state.players===x?'active':'');}).join('')+'</div></div><div class="filter-group"><span class="filter-label">类型：</span><div class="filter-options">'+['全部','动作','射击','益智','竞速','体育','棋牌','格斗','角色扮演'].map(function(x){return btn(x,'genre',x,state.genre===x?'active':'');}).join('')+'</div></div></div><h3 id="search-heading">'+searchHeading()+'</h3><div id="game-results" class="cinema-search-results">'+searchResults(list)+'</div></section></main>';}
function renderSearch(){var list=pageList(visibleGames()),letters='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');var searchTools='<aside class="search-tools" aria-label="搜索工具"><div class="search-bar"><input id="query" type="search" data-focus="query" value="'+esc(state.query)+'" placeholder="中文名、俗称或拼音首字母" aria-label="搜索游戏">'+btn('清空','clear-query')+'</div><div class="cartridge keyboard"><div class="letters">'+letters.map(function(l){return btn(l,'type',l);}).join('')+'</div><div class="keyboard-actions">'+btn('删除','delete-char')+btn('中文输入','input')+'</div>'+screw()+'</div></aside>';var filters='<div class="filters"><div class="filter-group"><span class="filter-label">人数：</span><div class="filter-options">'+['全部','单人游戏','双人合作','双人对战','轮流游玩'].map(function(x){return btn(x==='单人游戏'?'单人':x,'players',x,state.players===x?'active':'');}).join('')+'</div></div><div class="filter-group"><span class="filter-label">类型：</span><div class="filter-options">'+['全部','动作','射击','益智','竞速','体育','棋牌','格斗','角色扮演'].map(function(x){return btn(x,'genre',x,state.genre===x?'active':'');}).join('')+'</div></div></div>';if(state.prefs.layout==='cinema')return renderCinemaSearch(list);return '<main class="search-page">'+searchTools+'<section class="search-results" aria-label="匹配游戏">'+filters+'<h3 id="search-heading">'+searchHeading()+'</h3><div id="game-results">'+searchResults(list)+'</div></section></main>';}
// ---- 会员权益与支付宝支付（只走支付宝：微信链路没打通就不显示）----
var MEMBER_PLANS=[{type:'MONTHLY',name:'月卡',price:18,period:'30 天',note:'先试一个月'},{type:'YEARLY',name:'年卡',price:128,period:'365 天',note:'每月约 10.7 元，最常用'},{type:'FAMILY',name:'家庭卡',price:198,period:'365 天',note:'全家设备共用权益'}];
function memberToken(){try{return (netplayUI&&netplayUI.session&&netplayUI.session.token)||'';}catch(e){return '';}}
function memberState(){if(!state.member)state.member={loading:false,loaded:false,benefits:null,prices:null,orders:[],plans:MEMBER_PLANS,selected:'YEARLY',error:'',message:'',polling:false,orderNo:''};return state.member;}
function memberTime(value){if(value==null||value==='')return null;if(typeof value==='number')return new Date(value);var text=String(value);if(/^\d{10,}$/.test(text))return new Date(Number(text));var date=new Date(text.replace(/-/g,'/'));return isNaN(date.getTime())?null:date;}
function memberDateText(value){var date=memberTime(value);return date?date.getFullYear()+'/'+(date.getMonth()+1)+'/'+date.getDate():'';}
function memberPlanName(type){return ({MONTHLY:'月卡',YEARLY:'年卡',FAMILY:'家庭卡'})[type]||String(type||'套餐');}
function memberOrderStatus(status){return ({PENDING:'待付款',PAID:'已付款',REFUNDING:'退款中',REFUNDED:'已退款',CLOSED:'已关闭'})[status]||String(status||'');}
function memberPrice(plan){var prices=memberState().prices||{},value=prices[plan.type];return typeof value==='number'?value:(Number(value)||plan.price);}
function memberActiveOrder(){var list=memberState().orders||[],now=Date.now(),best=null,bestEnd=0;
 for(var i=0;i<list.length;i++){var order=list[i];if(!order||order.paymentStatus!=='PAID')continue;var date=memberTime(order.endDate),end=date?date.getTime():0;if(end&&end<now)continue;if(!best||end>=bestEnd){best=order;bestEnd=end;}}
 return best;}
function openMember(){var m=memberState();m.error='';if(!memberToken()){m.loaded=false;return;}m.loading=true;render(focusedKey());if(native&&native.memberCenter){native.memberCenter(memberToken());return;}m.loading=false;m.loaded=true;m.error='浏览器预览无法读取会员信息，请在手机或平板应用内查看';render(focusedKey());}
function memberCenterResult(ok,benefitsJson,plansJson,message){
 var m=memberState();m.loading=false;m.loaded=true;m.error=ok?'':(message||'会员信息读取失败');
 if(ok){try{var data=JSON.parse(benefitsJson||'{}');m.benefits=data||{};if(data&&data.prices)m.prices=data.prices;if(data&&data.orders)m.orders=data.orders;}catch(e){m.error='会员信息解析失败';}}
 try{var plans=JSON.parse(plansJson||'[]');if(plans&&plans.length)m.plans=plans;}catch(e){}
 if(state.page==='settings'&&state.settingsSection==='member'&&!state.dialog)render(focusedKey());
}
function memberBuy(planType){
 var m=memberState();
 if(m.polling||m.loading)return;
 m.polling=true;m.error='';m.message='正在创建订单…';m.selected=planType;render('member-buy:'+planType);
 if(native&&native.memberOrder){native.memberOrder(memberToken(),planType);return;}
 m.polling=false;memberOrderResult(false,'','','当前环境不支持支付');
}
function memberOrderResult(ok,orderNo,amount,message){
 var m=memberState();m.polling=false;
 if(!ok){m.error=message||'下单失败';m.message='';render(focusedKey());return;}
 m.orderNo=orderNo;m.amount=amount;m.message='正在打开支付宝收银台…';render(focusedKey());
 if(native&&native.memberPay){native.memberPay(memberToken(),orderNo);return;}
 m.error='当前环境不支持支付';m.message='';render(focusedKey());
}
function memberPayResult(ok,message){
 var m=memberState();
 if(!ok){m.polling=false;m.error=message||'无法打开收银台';m.message='';render(focusedKey());return;}
 m.message='请在收银台完成支付，付完回到大厅会自动核对订单';m.polling=true;render(focusedKey());
}
function memberPaid(orderNo,status){
 var m=memberState();m.polling=false;
 if(status==='PAID'){m.message='支付成功，会员已开通';toast('支付成功，会员已开通');openMember();return;}
 if(status==='PENDING'){m.message='还没有收到支付结果，可稍后点“刷新”再核对';}
 else if(status==='UNKNOWN'){m.message='暂时查询不到支付结果，可稍后点“刷新”再核对';}
 else{m.message='订单状态：'+memberOrderStatus(status);}
 render(focusedKey());
}
function renderMemberPanel(){
 var m=memberState(),b=m.benefits||{},free=b.FREE||{},premium=b.PREMIUM||{};
 if(!memberToken())return '<h3>会员权益</h3><p class="settings-intro">会员权益绑定游戏厅账号，登录后即可查看权益、购买套餐。</p><div class="setting-actions">'+btn('登录游戏厅账号','netplay')+'</div>';
 if(m.loading&&!m.loaded)return '<h3>会员权益</h3><p role="status">正在读取会员信息…</p>';
 var active=memberActiveOrder(),plans=(m.plans&&m.plans.length?m.plans:MEMBER_PLANS).slice(),selected=null;
 for(var i=0;i<plans.length;i++)if(plans[i].type===m.selected)selected=plans[i];
 if(!selected)selected=plans[1]||plans[0];
 var rows=[['联系人上限','contactLimit'],['家人席位','familyLimit'],['相册容量','photoLimit'],['视频功能','videoEnabled'],['云备份','cloudBackup']];
 var value=function(map,key){var v=map[key];if(v===undefined||v===null)return '—';if(v===-1)return '不限';if(typeof v==='boolean')return v?'支持':'不支持';return String(v);};
 var table='<table class="member-table"><thead><tr><th>权益</th><th>免费</th><th>会员</th></tr></thead><tbody>'+rows.map(function(row){return '<tr><td>'+row[0]+'</td><td>'+value(free,row[1])+'</td><td class="member-on">'+value(premium,row[1])+'</td></tr>';}).join('')+'</tbody></table>';
 var cards='<div class="member-plans">'+plans.map(function(plan){var on=m.selected===plan.type;return '<section class="cartridge member-plan'+(on?' member-plan-on':'')+'"><h4>'+esc(plan.name)+'</h4><p class="member-price">¥'+memberPrice(plan)+'</p><small>'+esc(plan.period||'')+(plan.note?' · '+esc(plan.note):'')+'</small>'+btn(on?'已选':'选择','member-plan',plan.type,on?'active':'')+'</section>';}).join('')+'</div>';
 var pay='<div class="member-pay"><div><strong>支付宝</strong><small>在应用内完成付款，付完自动回到大厅核对订单</small></div>'+btn('支付宝支付 ¥'+memberPrice(selected),'member-buy',selected.type,'primary',null,m.polling||m.loading)+'</div><p class="notice">微信支付链路暂未开通，因此不显示微信入口。价格以服务端订单为准。</p>';
 var orders=(m.orders||[]).slice(0,6).map(function(order){return '<div class="setting-row"><span><strong>'+esc(memberPlanName(order.planType))+' · ¥'+esc(String(order.amount==null?'':order.amount))+'</strong><small>'+esc(order.orderNo||'')+' · '+esc(memberOrderStatus(order.paymentStatus))+(memberDateText(order.paidAt||order.startDate)?' · '+esc(memberDateText(order.paidAt||order.startDate)):'')+'</small></span></div>';}).join('');
 if(orders)orders='<h4>最近订单</h4>'+orders;
 var status=active?'会员有效至 '+esc(memberDateText(active.endDate)||'长期有效'):'当前未开通会员';
 return '<h3>会员权益</h3><p class="settings-intro">会员权益由账号体系统一下发，会员身份对所有已登录设备生效。</p><div class="member-status"><strong>'+status+'</strong><small>'+(active?esc(memberPlanName(active.planType))+' · 订单 '+esc(active.orderNo||''):'开通后立即生效，可随时在应用内续费')+'</small></div>'+(m.message?'<p class="notice" role="status">'+esc(m.message)+'</p>':'')+(m.error?'<p class="notice" role="alert">'+esc(m.error)+'</p>':'')+table+cards+pay+orders+'<div class="setting-actions">'+btn('刷新会员信息','member-refresh','','',null,m.loading)+'</div>';
}
function renderSettings(){
 var row=function(label,note,controls){return '<div class="setting-row"><div><strong>'+label+'</strong><small>'+note+'</small></div><div class="setting-actions">'+controls+'</div></div>';};
 var sections=[['controllers','手柄设置'],['av','画面与声音'],['theme','主题外观'],['backup','存档备份'],['resources','游戏资源'],['netplay','网络联机'],['member','会员权益']],section=state.settingsSection,body='';
 if(section==='home')body='<h3>设置</h3><p class="settings-intro">管理游戏资源，调整画面、声音和手柄，备份自己的游戏进度。</p><div class="settings-home">'+sections.map(function(item){return btn(item[1],'settings-section',item[0]);}).join('')+'</div>';
 if(section==='controllers')body=row('操作与按键','配置手柄与键盘、玩家分配与摇杆校准',btn('手柄按键设置','page','keymap')+btn('键盘设置','kb-open')+btn('玩家分配与校准','cp-open'))+row('连发与测试','调整连发速度并测试手柄与键盘按键',btn('连发设置','page','turbo')+btn('手柄、键盘与连发测试','page','padtest'))+row('屏幕按键与虚拟手柄','手机或平板可使用本机屏幕按键。扫码或蓝牙连接的手机与实体手柄共用 1P～4P',btn('屏幕按键设置','screen-open')+btn('虚拟手柄','lan-remote'))+row('AI 队友','支持 NES、街机、MD、SFC；GBA、GBC、WSC、PCE 暂不支持',btn('关闭','buddy','off',state.prefs.buddy?'':'active')+btn('跟随我','buddy','on',state.prefs.buddy?'active':''))+row('操作说明','查看键盘操作和手柄按键',btn('操作说明','help'))+(native&&native.setHoldFastForwardEnabled?row('按住快进','单机中按住 1P 手柄的 R3（按下右摇杆）以 2× 游玩，松开恢复。自定义映射和顺序宏优先。',btn('开','hold-fast-forward','on',state.prefs.holdFastForward===true?'active':'')+btn('关','hold-fast-forward','off',state.prefs.holdFastForward!==true?'active':'')):'');
 if(section==='av')body=row('画面比例','选择保持比例、像素清晰或铺满屏幕',btn('原始比例','scale','original',state.prefs.scale==='original'?'active':'')+btn('整数缩放','scale','integer',state.prefs.scale==='integer'?'active':'')+btn('全屏铺满','scale','fullscreen',state.prefs.scale==='fullscreen'?'active':''))+row('游戏音量','仅调整游戏厅内的声音',btn('−','volume','-10')+'<span style="margin:0 1em">'+state.prefs.volume+'%</span>'+btn('+','volume','10'))+row('画面模式','高清：边缘平滑；CRT：扫描线怀旧效果',VIDEO.map(function(v){return btn(v[1],'video',v[0],state.prefs.video===v[0]?'active':'');}).join(''))+row('选中音效','遥控器在游戏卡片间移动时播放短提示音',btn('开','focus-sound','on',state.prefs.focusSound!==false?'active':'')+btn('关','focus-sound','off',state.prefs.focusSound===false?'active':''));
  if(section==='theme')body='<p class="settings-intro">选择游戏厅的界面主题。影院主题自带配套的大图首页与自适应游戏网格，其他主题使用经典网格。</p>'+row('界面主题','影院包含配套首页外观；切换主题会同步切换对应的页面布局',THEMES.map(function(t){return btn(t[1],'theme',t[0],state.prefs.theme===t[0]?'active':'');}).join(''))+'<p class="theme-description">'+esc((THEMES.filter(function(t){return t[0]===state.prefs.theme;})[0]||THEMES[0])[2])+'</p><p class="notice">主题只改变界面外观，不影响游戏画面、存档、按键、资源和显示比例。</p>'+row('大厅显示','轻量模式减少动效，影院首页使用缩略图。',btn('完整','hall-lightweight','off',state.prefs.hallLightweight!==true?'active':'')+btn('轻量','hall-lightweight','on',state.prefs.hallLightweight===true?'active':''));
 if(section==='backup')body=row('导出备份','含存档、收藏、首页顺序和设置，不含游戏文件；导出带时间戳的 .arcadebak',btn('导出备份','export'))+row('恢复备份','先校验再恢复，失败保留原有数据；兼容旧版 JSON 备份',btn('扫描 / 查看备份','scan-backups')+btn('选择备份文件','import-backup'))+row('更新前自动备份','大厅安装更新前必须完成本地备份，失败则停止安装',btn('查看自动备份','auto-backup'))+row('云存档',cloudEntryNote(),btn(cloudEntryButton(),'cloud-entry','','',null,false)+(cloudEntryManage()?btn('管理','cloud-manage'):''))+(native&&native.isTelevision&&!native.isTelevision()&&native.openPspBackup&&(native.pspAvailable&&native.pspAvailable())?row('PSP 存档','导出或恢复 PSP 即时存档与游戏内存档',btn('PSP 存档备份','psp-backup')):'');
 if(section==='resources')body=row('游戏库','扫描或选择导入；安卓支持 NES、GBC、WSC、PCE、SMS、GG、SG-1000、TG-16 卡带、GBA、MD/SMD、SFC、街机和 PS1 CHD'+(native&&native.pspAvailable&&native.pspAvailable()?'，手机还支持 PSP ISO':''),btn('扫描导入游戏','scan-import','','',null,state.busy)+btn('选择导入游戏','select-games','','',null,state.busy)+btn('在线更新','online-resources')+btn('检查全部资源','check-resources'))+(pspReceiverAvailable()?row('PSP 大屏接收','与安卓手机配对后，可在电视使用手柄游玩',btn('PSP 大屏接收','psp-receiver')):'')+row('存储管理','设置游戏存储位置，或清理已导入资源；可选择保留存档和设置',btn('扩展盘设置','game-storage')+btn('导出资源包','export-game-resources','','primary')+btn('清空游戏资源','clear-games'))+row('软件与资源说明','查看软件版本、更新和资源说明，或重新同步扩展目录',btn('软件与资源说明','about')+btn('重新同步扩展目录','remote-resync'));
 if(section==='netplay')body='<p>登录账号即可创建、加入双人房间或观战，会员与套餐以服务端展示为准。</p>'+btn('登录与查看房间','netplay');
 if(section==='member')body=renderMemberPanel();
 if(section==='storage')body=renderGameStorage();
 return title('设置')+'<main class="settings-layout"><aside class="settings-sidebar" aria-label="设置分类">'+sections.map(function(item){return btn(item[1],'settings-section',item[0],section===item[0]?'active':'');}).join('')+'</aside><section class="cartridge settings-panel settings-content'+(section==='controllers'?' settings-compact':'')+(section==='av'?' settings-av':'')+'" aria-label="设置内容">'+body+screw()+'</section></main>';
}
function renderGameStorage(){
 var data=state.gameStorage||{},config=data.config||{},disks=data.disks||[],path=config.selectedPath;
 return '<p class="notice">游戏可存放在多块盘上，存档、收藏和设置保存在本机。选择路径不会搬移已有游戏；扩展盘上的游戏需连接原盘才能游玩。</p><div class="storage-current"><strong>已选路径</strong><p>'+(path?esc(path)+(config.connected?'':' · 未连接'):'尚未设置')+'</p><p>当前策略：'+(config.preferExternal?'优先使用所选扩展盘':'内部存储优先，空间不足时使用所选扩展盘')+'</p></div><div class="setting-actions">'+btn(config.preferExternal?'优先扩展盘：开':'优先扩展盘：关','storage-preferred','','',null,!!data.loading)+btn('重新检测读写与空间','game-storage','','',null,!!data.loading)+btn('返回游戏资源','settings-section','resources')+'</div><p role="status">'+esc(data.loading?'正在检测可读取、写入的外接存储…':data.error||'')+'</p><div class="storage-disks">'+disks.map(function(d,i){return '<div class="storage-disk"><p>'+esc(d.path)+'</p><small>可用 '+storageBytes(d.available)+' · '+(d.writable?'读写校验通过':'只读或读写校验失败')+'</small>'+btn('使用此路径','storage-select',String(i),'',null,!d.writable||!!data.loading)+'</div>';}).join('')+(!data.loading&&!disks.length?'<p>未发现可写扩展盘。请连接 U 盘或 SD 卡后重新检测；只读设备不能存放新游戏。</p>':'')+'</div>';
}
function openGameStorage(){
 state.busy=false;state.packProgress=null;state.dialog=null;state.page='settings';state.settingsSection='storage';
 state.gameStorage=state.gameStorage||{config:{},disks:[]};state.gameStorage.loading=true;state.gameStorage.error='';render();
 if(native&&native.scanGameStorage){native.scanGameStorage();return;}
 state.gameStorage.loading=false;state.gameStorage.error='浏览器预览无法检测真实 U 盘，请在安卓设备上使用此功能。';render('game-storage:');
}
function exportGameResources(){
 if(!native||!native.exportImportedResources){toast('请在安卓设备上导出资源包');return;}
 dialog('导出资源包','<p>将当前已导入的游戏资源重新整理为标准资源包，保存到当前游戏存储目录下的“童年游戏厅资源包”文件夹。</p><p class="notice">不包含存档、收藏、设置或模拟器核心；导出前会重新校验资源文件。</p>',[{text:'开始导出',primary:true,fn:function(){state.busy=true;state.packProgress={kind:'export',done:0,total:0,name:'正在整理已导入资源包'};render('cancel-export-resources:');native.exportImportedResources();}},{text:'取消',fn:function(){render('export-game-resources:');}}],1);
}
function resourceExportProgress(done,total,message){if(!state.packProgress||state.packProgress.kind!=='export')return;state.packProgress.done=done;state.packProgress.total=total;state.packProgress.name=message||'正在整理已导入资源包';render('cancel-export-resources:');}
function resourceExportResult(ok,message){state.busy=false;state.packProgress=null;if(ok)dialog('资源包已导出','<p>'+esc(message||'资源包已保存到当前游戏存储目录。')+'</p><p class="notice">可以将 ZIP 复制到 U 盘或其他设备分享。</p>',[{text:'知道了',primary:true,fn:function(){render('export-game-resources:');}}],0);else errorDialog('资源包导出没有完成',new Error(message||'请检查存储空间和已导入资源'));}

function gameStorageResult(ok,raw){invalidateInstallations();var data=state.gameStorage||{};if(ok){try{data=JSON.parse(raw);}catch(e){ok=false;raw='无法读取存储检测结果';}}data.loading=false;data.error=ok?'':raw;state.gameStorage=data;if(state.settingsSection==='storage'&&state.page==='settings')render(data.disks&&data.disks.length?'storage-select:0':'game-storage:');}
function saveGameStorage(index,preferred){if(!native||!native.configureGameStorage){toast('请在安卓设备上设置扩展盘');return;}state.gameStorage.loading=true;render();native.configureGameStorage(index,preferred);}
var clearGamePlan=null;
function openClearGames(){
 clearGamePlan={keepSaves:true,keepPrefs:true,downloads:false};showClearGames();
}
function showClearGames(){
 var plan=clearGamePlan;
 dialog('清空游戏资源','<p>清理本机和已连接扩展盘中，本应用已导入的游戏、公共基础资源及兼容缓存。内置游戏和未连接的扩展盘不清理，导出的备份文件保留。</p><div class="clear-game-options">'+btn('保留存档与金手指：'+(plan.keepSaves?'是':'否'),'clear-games-option','keepSaves',plan.keepSaves?'active':'')+btn('保留收藏与设置：'+(plan.keepPrefs?'是':'否'),'clear-games-option','keepPrefs',plan.keepPrefs?'active':'')+btn('同时删除已下载资源包：'+(plan.downloads?'是':'否'),'clear-games-option','downloads',plan.downloads?'active':'')+'</div><p class="notice">建议先在“存档备份”导出备份。清空后可重新导入；未连接的盘需连接后再次清理。</p>'+(!native?'<p class="notice">当前为预览，清空过程为模拟，不删除浏览器或设备数据。</p>':''),[{text:'下一步',fn:confirmClearGames},{text:'取消',primary:true,fn:function(){clearGamePlan=null;render('clear-games:');}}],1,'clear-games-modal');
}
function confirmClearGames(){
 var plan=Object.assign({},clearGamePlan);
 dialog('确认清空？','<p>将删除应用管理的已导入游戏资源'+(plan.downloads?'和已下载资源包':'')+'。</p><p>'+esc(plan.keepSaves?'保留存档与金手指。':'同时删除存档与金手指。')+'</p><p>'+esc(plan.keepPrefs?'保留收藏、按键等设置。':'同时重置收藏与应用设置。')+'</p><p class="notice">删除后无法直接撤销，原始资源包与导出的备份不会删除。</p>',[{text:'确认清空',fn:function(){runClearGames(plan);}},{text:'返回检查',primary:true,fn:showClearGames}],1,'clear-games-modal');state.dialog.onBack=showClearGames;
}
function runClearGames(plan){
 state.busy=true;dialog('正在清空游戏资源','<p>正在处理，请勿拔出扩展盘或关闭应用…</p>',[{text:'正在清空',fn:function(){}}]);
 if(native&&native.clearGameResources){native.clearGameResources(plan.keepSaves,plan.keepPrefs,plan.downloads);return;}
 gameResourcesCleared(!native,native?'当前安装版本不支持清空，请升级后使用。':'预览演示完成，未删除任何数据。');
}
function gameResourcesCleared(ok,message){
 state.busy=false;clearGamePlan=null;invalidateInstallations();
 dialog(ok?'清空结果':'清空未完成','<p>'+esc(message)+'</p><p class="notice">'+(native?'返回后重新加载列表，重新导入同一游戏可读取保留的兼容存档。':'真实删除范围和存档保留需安卓设备验证。')+'</p>',[{text:native?'重新加载':'返回',primary:true,fn:function(){if(native)location.reload();else render('clear-games:');}}]);
}
function gameStorageSaved(ok,message){if(!ok){state.gameStorage.loading=false;state.gameStorage.error=message;render();return;}toast(message);openGameStorage();}
function renderWelcome(){var steps=[['选游戏','pad','方向键移动，确定键查看游戏'],['开始玩','play','选择开始游戏，或继续上次进度'],['保存进度','save','打开暂停菜单，保存后下次接着玩']];return '<main class="welcome"><h2>欢迎回到童年的游戏时光</h2><p>选一款游戏，随时开始，也能随时接着玩。</p><div class="welcome-grid">'+steps.map(function(s){return '<div class="cartridge"><strong>'+s[0]+'</strong>'+icon(s[1])+'<p>'+s[2]+'</p>'+screw()+'</div>';}).join('')+'</div><p class="footnote">遥控器可浏览大厅，可连接兼容手柄，手机和平板也可开启屏幕按键。</p><div class="enter">'+btn('进入游戏厅','welcome-done','','primary')+'</div></main>';}
function formatTime(t){var d=new Date(t);return d.getFullYear()+'/'+(d.getMonth()+1)+'/'+d.getDate()+' '+('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2);}
function cloudState(){return state.cloud||(state.cloud={});}
function cloudId(){return state.current?SaveSync.gameIdOf(state.current):'';}
function cloudOn(){var info=cloudState();return !!(info.game&&info.game.enabled);}
function cloudRefresh(){
 var id=cloudId();
 if(!id){
  // 设置页/存档页可能没有选中游戏，此时只刷新账号额度，仍要让云存档行从「登录」变成会员态。
  if(!SaveSync.loggedIn()){cloudState().loading=false;return Promise.resolve();}
  cloudState().loading=true;
  return SaveSync.quotaRefresh().then(function(q){
   var info=cloudState();info.loading=false;if(q)info.quota=q;
   if(state.page==='settings'&&state.settingsSection==='backup')render(focusedKey());
  });
 }
 cloudState().loading=true;
 return SaveSync.load(id).then(function(value){
  var key=focusedKey();state.cloud={game:value,quota:value.quota,loading:false};
  if(state.page==='slots'&&!state.dialog)render(key);
  else if(state.page==='settings'&&state.settingsSection==='backup')render(key);
 });
}
function cloudCard(){
 var info=cloudState(),q=info.quota||(SaveSync.quota?SaveSync.quota():null),g=info.game,enabled=!!(g&&g.enabled),body,buttons;
 if(!SaveSync.loggedIn()){
  body='<p class="cloud-copy">登录后可在电视和手机之间接着玩。</p>';
  buttons=btn('登录','cloud-login','','primary');
 }else if(info.loading&&!q){
  body='<p class="cloud-copy">正在读取云存档…</p>';buttons='';
 }else if(!q){
  body='<p class="cloud-copy">暂时无法读取云存档信息。</p>';buttons=btn('重试','cloud-retry');
 }else{
  var used=q.used||0,cap=q.permanent?'不限':String(q.limit),next=q.next;
  if(enabled){
   var sync=g&&g.lastSavedAt?('最近同步：'+esc(g.lastDeviceName||'本机')+' · '+formatTime(g.lastSavedAt)):'保存一次后即会上传';
   body='<p class="cloud-copy">额度 '+used+'/'+cap+(next?' · '+esc(next.label)+(next.limit<0?' 不限':' '+next.limit+' 个'):'')+'</p><p class="cloud-copy cloud-copy-sub">'+sync+'</p>';
   buttons=btn('管理','cloud-manage')+btn('关闭','cloud-toggle','off');
  }else if(!q.member){
   var expired=!!(q.expiresAt&&q.expiresAt<Date.now());
   body='<p class="cloud-copy">'+(expired?'会员已于 '+formatTime(q.expiresAt)+' 到期，已有云端记录只读。':'云存档是会员权益，开通后本游戏进度可在电视和手机上接着玩。')+'</p>';
   buttons=btn(expired?'续费会员':'开通云存档','cloud-upgrade','','primary');
  }else{
   body='<p class="cloud-copy">开启后本游戏进度可在电视和手机上接着玩。</p><p class="cloud-copy cloud-copy-sub">已存 '+used+'/'+cap+(next?' · 升级'+esc(next.label)+(next.limit<0?' 不限':' '+next.limit+' 个'):'')+'</p>';
   buttons=!q.permanent&&used>=q.limit?btn('额度已满 · 管理','cloud-manage','','primary')+btn('升级','cloud-upgrade'):btn('开启云同步','cloud-toggle','on','primary');
  }
 }
 var label=enabled?'已开启':(q&&q.member?'已关闭':(SaveSync.loggedIn()?'会员权益':'未登录'));
 return '<section class="cloud-card" aria-label="云同步"><div class="cloud-head"><strong>云同步</strong><span class="cloud-state'+(enabled?' on':'')+'">'+label+'</span></div>'+body+'<div class="cloud-actions">'+buttons+'</div></section>';
}
function cloudQuota(){return (state.cloud&&state.cloud.quota)||(SaveSync.quota?SaveSync.quota():null);}
function cloudEntryNote(){
 if(!SaveSync.loggedIn())return '未登录，登录后可用';
 var q=cloudQuota();if(!q)return '点开查看已开启的游戏与额度';
 if(q.expiresAt&&q.expiresAt<Date.now())return '会员已到期，已有云端记录只读 90 天';
 if(!q.member)return '会员权益，开通后可在电视和手机之间同步';
 return '已开启 '+(q.used||0)+' 个游戏 · '+(q.permanent?'不限':(q.used||0)+'/'+q.limit);
}
function cloudEntryButton(){if(!SaveSync.loggedIn())return '登录';var q=cloudQuota();return q&&q.member?'查看':'开通云存档';}
function cloudEntryManage(){var q=cloudQuota();return !!(q&&q.member&&q.used>0);}
function cloudLogin(){var back=state.page,focus=focusedKey();netplayUI.authenticate(function(){state.page=back;cloudRefresh().then(function(){if(state.page!==back)return;render(focus||'cloud-toggle:on');});});}
function cloudUpgrade(){
 var q=cloudQuota(),next=q&&q.next;
 dialog('开通云存档','<p>云存档是会员权益，开通后本游戏的进度会在电视和手机之间同步，换设备也能接着玩。</p>'+
  (next?'<p class="notice">'+esc(next.label)+'可存 '+(next.limit<0?'不限数量的游戏':next.limit+' 个游戏')+'；额度只限制云存档，本机存档不受影响。</p>':'')+
  (q&&q.member?'<p class="notice">你当前额度 '+q.used+'/'+(q.permanent?'不限':q.limit)+'，升级后可开启更多游戏。</p>':''),
  [{text:'查看会员套餐',primary:true,fn:function(){state.page='netplay';state.settingsSection='netplay';netplayUI.action('netplay-membership');}},{text:'以后再说',fn:function(){render('cloud-action:');}}],0);
}
function cloudManage(reason){
 if(!SaveSync.loggedIn())return cloudLogin();
 SaveSync.list().then(function(value){cloudManageDialog(value,reason);},function(error){toast(SaveSync.friendly(error.code)||error.message);});
}
function cloudManageDialog(value,reason){
 var q=value.quota||{},list=value.games||[],gamesHtml=list.length?list.map(function(item){
  return '<div class="setting-row cloud-manage-row"><span><strong>'+esc(item.title||item.gameId)+'</strong><small>'+esc(item.lastDeviceName||'尚未同步')+(item.lastSavedAt?' · '+formatTime(item.lastSavedAt):'')+'</small></span>'+btn('关闭','cloud-close',item.gameId)+'</div>';
 }).join(''):'<p class="notice">还没有开启任何游戏。进入游戏 → 暂停 → 保存进度，在存档页顶部开启。</p>';
 dialog('云存档管理','<p>已用 '+(q.used||0)+' / '+(q.permanent?'不限':(q.limit||0))+'</p>'+(reason==='full'?'<p class="notice">额度已满，关闭一个游戏会立即释放额度。</p>':'')+gamesHtml,
  [{text:q.next?'升级容量':'关闭',fn:function(){if(q.next){state.dialog=null;cloudUpgrade();}else{state.dialog=null;render('cloud-action:');}}},{text:'返回',primary:true,fn:function(){state.dialog=null;render('cloud-action:');}}],1,'cloud-manage-modal');
}
function cloudClose(gameId){
 var toggle=function(){SaveSync.toggle(gameId,'',false).then(function(){quotaRefreshCache();toast('已关闭云同步，额度已释放');cloudManage();},function(error){toast(SaveSync.friendly(error.code)||error.message);});};
 dialog('关闭这个游戏的云同步？','<p>云端记录会被删除，额度立即释放；本机存档不受影响。</p>',[{text:'关闭并删除云端',fn:toggle},{text:'取消',primary:true,fn:function(){cloudManage();}}],1);
}
function quotaRefreshCache(){SaveSync.quotaRefresh().then(function(q){if(q&&state.cloud)state.cloud.quota=q;});}
function cloudToggle(enabled){
 var g=state.current,id=cloudId();if(!g||!id)return;
 if(!SaveSync.loggedIn())return cloudLogin();
 if(!enabled){
  dialog('关闭云同步？','<p>关闭后本游戏的云端记录会被删除，额度立即释放；本机存档不受影响。</p>',[{text:'关闭并删除云端',fn:function(){SaveSync.toggle(id,g.title,false).then(function(){toast('已关闭云同步');cloudRefresh();},function(error){toast(SaveSync.friendly(error.code)||error.message);});}},{text:'取消',primary:true,fn:function(){render('cloud-toggle:on');}}],1);
  return;
 }
 SaveSync.toggle(id,g.title,true).then(function(value){
  var q=value.quota||{},cap=q.permanent?'不限':(q.limit||0);
  toast('已开启云存档（'+(q.used||0)+'/'+cap+'）');
  return SaveSync.align(g,state.slots).then(function(result){
   if(result&&result.status==='download'&&result.record){
    var record=result.record;record.slot=result.slot;
    return Store.set('slot:'+g.hash+':'+result.slot,record).then(function(){state.slots[result.slot]=record;toast('已读取云端进度（'+(result.deviceName||'云端')+'）');});
   }
   if(result&&result.status==='empty')toast('云端还没有记录，下次保存会自动上传');
  }).then(function(){cloudRefresh();});
 },function(error){
  if(error.code==='SAVE_REQUIRES_MEMBERSHIP')return cloudUpgrade();
  if(error.code==='SAVE_QUOTA_GAMES')return cloudManage('full');
  if(error.code==='AUTH_REQUIRED')return cloudLogin();
  toast(SaveSync.friendly(error.code)||error.message);
 });
}
function cloudSaveResult(result){
 if(!result)return;
 var game=state.current;
 if(result.status==='stale'&&result.saveId)return SaveSync.fetchRecord(result.saveId).then(function(value){
  var record=value.record,slot=Number(value.slot);record.slot=slot;record.fromDevice=value.deviceName||'云端';
  if(!game)return;
  return Store.set('slot:'+game.hash+':'+slot,record).then(function(){if(state.current===game&&state.slots&&!activeSfcMultitap())state.slots[slot]=record;toast('本机进度较旧，已改用云端（'+record.fromDevice+'）');});
 }).catch(function(){});
 if(result.status==='queued')toast('已保存到本机 · 待同步');
 if(result.status==='off'&&result.reason==='SAVE_REQUIRES_MEMBERSHIP')toast('已保存到本机 · 云存档会员已到期');
 if(result.status==='off'&&result.reason==='SAVE_QUOTA_GAMES')toast('已保存到本机 · 云存档额度已满');
}
function cloudUpload(slot,record){
 if(!cloudOn()||!state.current||activeSfcMultitap())return;
 var game=state.current;
 SaveSync.save(game,slot,record).then(cloudSaveResult).catch(function(){});
}
function cloudEntry(){if(!SaveSync.loggedIn())return cloudLogin();var q=cloudQuota();if(!q||!q.member)return cloudUpgrade();return cloudManage();}
function renderSlots(){
 var loading=state.loading,slots=[0,1,2,3],exitSlots=[];
 if(state.slotMode==='load'){
  exitSlots=state.slots.slice(4,6).filter(function(s){return !!s;}).sort(function(a,b){return b.time-a.time;});
  slots=slots.concat(exitSlots.map(function(s){return s.slot;}));
  slots=slots.concat([4,5].filter(function(n){return state.slots[n]===false;}));
 }
 var saving=state.slotMode==='save';
 return title(saving?'保存进度':'读取进度','暂停菜单',state.current.title+' · '+state.current.version)+'<main>'+(loading?'<div class="loading">正在读取本地存档…</div>':(activeSfcMultitap()?'<p class="slot-note">本地四人存档</p>':'<div class="cloud-slot">'+cloudCard()+'</div>')+'<div class="grid slots">'+slots.map(function(n){
  var s=state.slots[n],failed=s===false;
  var label=n>=4?(failed?'退出存档槽 '+(n-3):s===exitSlots[0]?'退出存档':'上一次退出存档'):n===0?'快速存档':'手动存档 '+n;
  var status=failed?'读取失败':s?'已有进度':'暂无存档';
  var detail=failed?'原存档已保留':s?formatTime(s.time)+(s.fromDevice?' · '+esc(s.fromDevice):''):saving?'可保存新进度':'不可读取';
  var action=saving?(failed?'覆盖存档':'保存到这里'):s?'读取此进度':'';
  return '<button class="cartridge" data-action="slot" data-arg="'+n+'" data-focus="slot:'+n+'"'+(!s&&!saving?' disabled':'')+'><span class="label"><strong>'+label+'</strong></span>'+(s?'<img src="'+esc(s.image)+'" alt="保存时的游戏画面">':'<span class="slot-empty">'+(saving&&!failed?'+':'—')+'</span>')+'<span class="label"><strong>'+status+'</strong><small>'+detail+'</small><span class="slot-action">'+action+'</span></span>'+screw()+'</button>';
 }).join('')+'</div><p class="slot-note">'+(saving?'选择已有存档时，会先确认是否覆盖。':'读取后将替换当前进度，确认后再继续。')+'</p>')+'</main>';}
function focusedKey(){var el=document.activeElement;return el&&el.getAttribute('data-focus');}
function focusKey(key){var area=state.dialog||(state.page==='playing'&&state.paused)||state.packProgress||state.gameLoad?overlay:app;var all=area.querySelectorAll('button:not(:disabled),input,textarea,[data-cheat-report],[data-resource-reading]');var el=null;for(var i=0;i<all.length;i++)if(all[i].getAttribute('data-focus')===key){el=all[i];break;}if(!el)el=all[0];if(el){el.focus();keepVisible(el);}}
function keepVisible(el){var parent=el.parentNode,scroll=null;while(parent&&parent!==document){if(parent.classList&&(parent.classList.contains('cheat-scroll')||parent.classList.contains('modal')||parent.classList.contains('settings-content')||parent.classList.contains('search-results')||parent.classList.contains('search-tools')||parent.classList.contains('cinema-detail-copy')||parent.classList.contains('controller-combo-list')||parent.classList.contains('controller-map-info')||parent.classList.contains('controller-map-grid'))){scroll=parent;break;}parent=parent.parentNode;}var main=scroll||app.querySelector('main');if(main&&main.contains(el)){var b=el.getBoundingClientRect(),p=main.getBoundingClientRect(),inset=scroll&&scroll.classList.contains('cinema-detail-copy')?10:0;if(b.bottom+inset>p.bottom)main.scrollTop+=b.bottom-p.bottom+10;if(b.top-inset<p.top)main.scrollTop-=p.top-b.top+10;}}
function packProgressDetail(){var p=state.packProgress;if(p.automatic&&p.stage==='download')return '下载 '+OnlineResourceModel.formatBytes(p.done)+' / '+OnlineResourceModel.formatBytes(p.total)+'：'+p.name;return p.total?(p.done+'/'+p.total+'：'+(p.name||'正在处理')):(p.name||'正在扫描设备存储和外接存储，查找资源包…');}
function restoreImportFocus(){
 if(!state.packProgress||state.dialog)return;
 if(native&&native.focusImportControls)native.focusImportControls();
 var result=overlay.querySelector('#pack-result');if(result&&result.scrollHeight>result.clientHeight+1){result.focus();return;}
 focusKey(state.packProgress.status?((state.packProgress.status==='storage-low'||state.packProgress.status==='failure')?'close-import-progress:':'close-custom-import:'):'cancel-pack:');
}
function packResultKey(key){
 var result=overlay.querySelector('#pack-result');if(!state.packProgress||!state.packProgress.status||!result)return false;
 if(document.activeElement!==result){if(key==='up'||key==='left'){result.focus();return true;}if(key==='page-up'||key==='page-down'||key==='top'||key==='bottom')result.focus();else return false;}
 var max=Math.max(0,result.scrollHeight-result.clientHeight),step=Math.max(40,Math.round(result.clientHeight/4));
 if(key==='up'||key==='down'||key==='page-up'||key==='page-down'||key==='top'||key==='bottom'){
  if(key==='down'&&result.scrollTop>=max-1){var button=overlay.querySelector('button:not(:disabled)');if(button)button.focus();return true;}
  result.scrollTop=key==='top'?0:key==='bottom'?max:Math.max(0,Math.min(max,result.scrollTop+(key==='up'?-step:key==='down'?step:key==='page-up'?-result.clientHeight:result.clientHeight)));return true;
 }
 if(key==='right'||key==='confirm'){var button=overlay.querySelector('button:not(:disabled)');if(button)button.focus();return true;}
 return key==='left';
}
function updatePackProgress(){
 var p=state.packProgress,detail=overlay.querySelector('#pack-detail'),meter=overlay.querySelector('#pack-meter');
 if(!p||p.status||!detail||!meter)return;
 detail.textContent=packProgressDetail();meter.style.display=p.total?'block':'none';meter.max=p.total||1;meter.value=Math.min(p.total||0,p.done||0);
 overlay.querySelector('#pack-activity').textContent=p.total?'正在处理游戏文件，请稍候…':'正在扫描并校验，请稍候…';
 if(!overlay.contains(document.activeElement))restoreImportFocus();
}
function renderPackProgress(){
 var p=state.packProgress,custom=p.kind==='games'||p.kind==='check',status=p.status,body,controls,titleText;
 if(status){
   body='<div class="pack-status '+status+'">'+esc(p.name)+'</div>'+(status==='storage-low'?'<p class="notice">'+(custom?'已处理游戏 ':'已完成资源包 ')+(p.completed||0)+' 个，失败 '+(p.failed||0)+' 个，未处理 '+(p.pending||0)+' 个。已完成的内容保留，可清理空间或选择扩展盘后重新导入，已完成内容不会重复复制。</p>':'');
  titleText=status==='partial'?'导入部分完成':p.kind==='check'?'资源检查结果':p.kind==='online'?(status==='success'?'资源包导入完成':status==='failure'?'资源包导入失败':status==='storage-low'?'存储空间不足':'已取消导入'):status==='success'?'导入完成':status==='failure'?'导入失败':status==='storage-low'?'存储空间不足':'已取消导入';
  controls=(status==='storage-low'||status==='failure'||status==='partial')?'<div class="buttons">'+(status==='storage-low'?btn('设置扩展盘','game-storage'):'')+btn(status==='failure'||status==='partial'?'返回':'确认','close-import-progress','','primary')+'</div>':(custom||p.kind==='online')?'<div class="buttons">'+btn('完成','close-custom-import','','primary')+'</div>':'';
 }else{
  body='<progress id="pack-meter" class="pack-progress" max="'+(p.total||1)+'" value="'+Math.min(p.total||0,p.done||0)+'"'+(p.total?'':' style="display:none"')+'></progress><div id="pack-activity" class="pack-spinner">'+(p.total?'正在处理游戏文件，请稍候…':'正在扫描并校验，请稍候…')+'</div>';
  titleText=p.automatic?'正在下载安装游戏':p.kind==='remote'?'正在下载安装游戏':custom?'正在导入游戏':p.kind==='export'?'正在导出资源包':'正在导入游戏资源包';
  controls='<div class="buttons">'+btn(p.cancelling?'正在取消…':p.automatic?'取消安装':p.kind==='remote'?'取消下载':p.kind==='export'?'取消导出':'取消导入','cancel-pack','','primary','cancel-pack:',!!p.cancelling)+'</div>';
 }
 return '<div class="modal-backdrop"><section class="modal pack-modal'+(status?' pack-result-modal':'')+'" role="dialog" aria-modal="true" aria-label="'+titleText+'"><h2>'+titleText+'</h2>'+(status?'<div id="pack-result" class="pack-result-body" tabindex="0" role="region" aria-label="结果明细，上下键滚动查看">'+body+'</div><p class="pack-result-hint">↑↓ 滚动查看 · → 操作按钮 · 返回关闭</p>':'<p id="pack-detail" class="sub">'+esc(packProgressDetail())+'</p>'+body)+controls+'</section></div>';
}function renderGameLoad(){
 return '<section class="game-load-screen" role="dialog" aria-modal="true" aria-label="正在打开游戏"><div class="game-load-brand">童年游戏厅<span>CHILDHOOD ARCADE</span></div>'+btn('取消加载 · Esc / 返回','back','','game-load-cancel','cancel-load:')+
  '<div class="game-load-stage"><div class="game-load-visual" aria-hidden="true"><svg class="game-load-arcade" viewBox="0 0 240 240"><path class="game-load-cabinet" d="M65 16h110l9 27-10 104 17 30v47H49v-47l17-30L56 43z"/><path d="M57 43h126M67 147h107M49 177h142M75 30h90M93 200h54"/><path class="game-load-monitor" d="M77 58h86l-5 69H82z"/><g class="game-load-pixels"><path d="M101 77h7v7h24v-7h7v7h7v25h-7v-8h-7v8h-24v-8h-7v8h-7V84h7z"/><path class="game-load-eyes" d="M108 89v5m24-5v5"/></g><g class="game-load-stick"><path d="M90 164v-13"/><circle cx="90" cy="146" r="6"/></g><path d="M82 165h16"/><circle class="game-load-key" cx="139" cy="160" r="5"/><circle class="game-load-key" cx="158" cy="160" r="5"/></svg><div class="game-load-dots"><i></i><i></i><i></i></div></div><h2>'+esc(state.current.title)+'</h2><p>正在唤醒童年的快乐</p></div>'+
  '<div class="game-load-bottom"><div class="game-load-caption"><strong>正在打开游戏<span class="game-load-ellipsis" aria-hidden="true">…</span></strong><span id="game-load-elapsed"></span></div><div class="game-load-meter" role="progressbar" aria-label="正在准备游戏资源"><span></span></div><p id="game-load-message" role="status"></p><p class="game-load-hint">电视端保留原始资源；仅缓存最近游戏的兼容副本，失败或取消后清理。</p></div></section>';
}
function updateGameLoad(){
 if(state.page!=='loading'||!state.gameLoad)return;
 var p=state.gameLoad,message=document.getElementById('game-load-message'),elapsed=document.getElementById('game-load-elapsed'),button=overlay.querySelector('[data-focus="cancel-load:"]');
 if(message)message.textContent=p.message||'正在准备游戏…';
 if(elapsed)elapsed.textContent='已用时 '+Math.floor((Date.now()-p.started)/1000)+' 秒';
 if(button){button.textContent=p.cancelling?'正在取消…':'取消加载 · Esc / 返回';button.setAttribute('aria-disabled',p.cancelling?'true':'false');}
}
function gameLoadProgress(progress){if(state.page!=='loading'||!state.gameLoad)return;runJournal.stage(progress.message||'准备游戏');state.gameLoad.message=progress.message||state.gameLoad.message;state.gameLoad.cancelling=!!progress.cancelling;updateGameLoad();}
 function renderFailure(failure){
 // 单个页面渲染出错时不能再让界面停在旧画面上：状态已经切走、按键又被新页面吞掉，表现就是「点一下就卡死」。
 var message=String(failure&&failure.message||failure||'未知错误');
 if(window.console)console.error('页面渲染失败',failure);
 return '<main class="settings-layout"><section class="cartridge settings-panel"><h3>页面渲染失败</h3><p class="notice">'+esc(message)+'</p><p class="notice">已回到安全页面，可就近反馈这个提示。</p><div class="setting-actions">'+btn('返回游戏厅','home','','primary')+btn('回到设置','settings-section','home')+'</div></section></main>';
}
function render(preferred){endTextEdit();browsePreferred=preferred||null;var old=focusedKey();if(old&&state.page!=='playing')state.focus[state.page]=old;var gaming=state.page==='playing',arcadeLoading=state.page==='loading'&&state.current&&ArcadeLib.isExternal(state.current);document.documentElement.classList.toggle('gba-playing',!!(gaming&&ArcadeLib.isHandheld(state.current)));document.documentElement.classList.toggle('cinema-home-active',state.page==='home'&&state.prefs.layout==='cinema');document.documentElement.classList.toggle('cinema-detail-active',state.page==='detail'&&state.prefs.layout==='cinema');app.style.display=gaming?'none':'flex';play.classList.toggle('game-fast-forward',gaming&&!state.paused&&engine.gameSpeed===2);play.style.display=gaming||arcadeLoading?'flex':'none';play.style.opacity=arcadeLoading?'0':'';play.style.pointerEvents=arcadeLoading?'none':'';if(gaming&&!state.pauseHideArmed){state.pauseHideArmed=true;hidePauseLater();}else if(!gaming&&state.pauseHideArmed){state.pauseHideArmed=false;clearTimeout(pauseHideTimer);var pauseBtn=document.getElementById('pause-button');if(pauseBtn)pauseBtn.classList.remove('is-hidden');}if(native&&native.setKeyboardCapture)native.setKeyboardCapture((gaming&&!state.paused)||state.page==='keyboard-map'||state.page==='controller-map'||state.page==='padtest');if(!gaming){var content;try{content=state.loading&&state.page==='loading'?'<main class="loading">正在打开游戏…'+(state.current&&ArcadeLib.isExternal(state.current)?'<p class="notice">正在准备游戏，请稍候。按返回可取消。</p>':'')+'</main>':state.page==='home'?renderHome():state.page==='organize'?renderOrganize():state.page==='detail'?renderDetail():state.page==='game-settings'?renderGameSettings():state.page==='search'?renderSearch():state.page==='netplay'?netplayUI.render():state.page==='lan-remote'?lanRemoteUI.render():state.page==='settings'?renderSettings():state.page==='online-resources'?renderOnlineResources():state.page==='screen-controls'?screenControls.render():state.page==='controller-map'?inputSettings.render():state.page==='keyboard-map'?keyboardSettings.render():state.page==='keymap'?renderKeymap():state.page==='turbo'?renderTurbo():state.page==='padtest'?renderPadtest():state.page==='slots'?renderSlots():renderWelcome();}catch(failure){if(native&&native.setKeyboardCapture)native.setKeyboardCapture(false);content=renderFailure(failure);}app.innerHTML=header()+content+footer();browsePreferred=null;hydrateCovers();hydrateInstallations();var scrolling=app.querySelector('main');if(scrolling)scrolling.addEventListener('scroll',updateBrowse,false);updateBrowse();}
 overlay.innerHTML='';if(state.dialog){var d=state.dialog;overlay.innerHTML='<div class="modal-backdrop"><section class="modal '+(d.cls||'')+'" role="dialog" aria-modal="true" aria-label="'+esc(d.title)+'"><h2'+(d.title==='软件与资源说明'?' data-action="diagnostics-unlock"':'')+'>'+esc(d.title)+'</h2><div'+(d.cls==='cheat-modal'?' class="cheat-scroll"':'')+'>'+d.body+'</div><div class="buttons">'+d.buttons.map(function(b,i){return btn(esc(b.text),'dialog',String(i),b.primary?'primary':'','dialog:'+i,state.busy||b.disabled);}).join('')+'</div></section></div>';focusKey(typeof d.focus==='string'?d.focus:'dialog:'+(d.focus===undefined?0:d.focus));}
 else if(state.page==='loading'&&state.gameLoad){overlay.innerHTML=renderGameLoad();updateGameLoad();}
 else if(state.packProgress){overlay.innerHTML=renderPackProgress();restoreImportFocus();requestAnimationFrame(restoreImportFocus);}
 else if(state.paused&&gaming){overlay.innerHTML=renderPause();focusKey(preferred||'exit:');}
else if(!gaming){focusKey(preferred||state.focus[state.page]||(state.page==='home'?'tab:'+state.tab:''));}
var grid=app.querySelector('.cinema-grid');if(grid&&document.documentElement.matches('[data-theme="cinema"]')){grid.addEventListener('focusin',function(event){if(event.target&&event.target.classList&&event.target.classList.contains('cinema-card'))cinemaHeroFocus();},false);}var cinemaScroll=app.querySelector('.cinema-scroll');if(cinemaScroll){cinemaScroll.addEventListener('scroll',function(){if(cinemaScroll.__syncQueued)return;cinemaScroll.__syncQueued=true;requestAnimationFrame(function(){cinemaScroll.__syncQueued=false;syncCinemaViewport(cinemaScroll);if(typeof remoteCovers!=='undefined'&&remoteCovers)remoteCovers.scan();});},false);cinemaHeroFocus();syncCinemaViewport(cinemaScroll);}
updateReleaseIndicators();if(screenControls)screenControls.sync();fitAuthPanel();if(accountKeyboard)accountKeyboard.sync();
}
function toast(text){clearTimeout(toastTimer);var el=document.getElementById('toast');el.textContent=text;el.style.display='block';toastTimer=setTimeout(function(){el.style.display='none';},3500);}
// 游戏中的暂停提示只在进入游戏后显示 10 秒，之后不再自动出现。
var pauseHideTimer=null;
function hidePauseLater(){var button=document.getElementById('pause-button');if(!button)return;button.classList.remove('is-hidden');clearTimeout(pauseHideTimer);pauseHideTimer=setTimeout(function(){button.classList.add('is-hidden');},10000);}
function persistPrefs(){return Store.set('prefs',state.prefs).catch(function(e){toast(e.message);});}
function dialog(titleText,body,buttons,focus,cls,returnFocus){state.dialog={title:titleText,body:body,buttons:buttons,focus:focus,cls:cls,returnFocus:returnFocus};render();}
function gameImage(g,alt,large){var custom=customCovers&&customCovers.image(g,alt,large);if(custom)return custom;var remote=g&&(large?RemoteCatalogModel.largeCover(g):RemoteCatalogModel.cover(g)),record=null;if(!remote&&g&&ArcadeLib.isDefaultArtwork(g.art)){record=typeof remoteCoverRecord==='function'?remoteCoverRecord(g):null;if(record)remote=large?RemoteCatalogModel.largeCover(record):RemoteCatalogModel.cover(record);}if(remote){var source=record||g,fallback=large&&source.hasPreview&&source.coverThumbUrl&&source.coverThumbUrl!==remote?source.coverThumbUrl:'';return '<img src="imported-game.svg" data-remote-cover="'+esc(remote)+'"'+(large?' data-remote-large="1"':'')+(fallback?' data-remote-fallback="'+esc(fallback)+'"':'')+' data-remote-hash="'+esc(g.hash)+'" alt="'+esc(alt||g.title)+'">';}var art=g&&(state.page!=='detail'&&g.thumbnail?g.thumbnail:g.art);if(g&&(g.custom||g.imported||g.remoteCatalog)&&ArcadeLib.isDefaultArtwork(art)){var key=g.hash||g.id||g.title;if(!Object.prototype.hasOwnProperty.call(artworkCache,key))artworkCache[key]=ArcadeLib.matchArtwork(g,window.GAME_CATALOG);art=artworkCache[key]||art;}var cover=String(art||'').indexOf('library-cover:')===0?String(art).slice(14):null;return '<img src="'+esc(cover?'imported-game.svg':art||'imported-game.svg')+'"'+(cover?' data-cover="'+esc(cover)+'"':'')+' alt="'+esc(alt||'游戏图片')+'" onerror="this.onerror=null;this.src=\'imported-game.svg\';">';}
function errorDialog(titleText,e,back){dialog(titleText,'<p>'+esc(e.message||String(e))+'</p>',[{text:'返回',fn:back||function(){render();}}]);}
function releaseVersion(v){var m=String(v||'').match(/\d+(?:\.\d+){0,2}/);if(!m)return null;return m[0].split('.').map(function(x){return Number(x);});}
function newerRelease(latest,current){var a=releaseVersion(latest),b=releaseVersion(current);if(!a||!b)return false;for(var i=0;i<3;i++){var av=a[i]||0,bv=b[i]||0;if(av!==bv)return av>bv;}return false;}
function newerVersionCode(latest,current){return Number(latest)>0&&Number(latest)>Number(current||0);}
/* 同一个版本号（如 3.0.2 与 3.0.2-test.95）不能只看 -test 后缀：正式版的 versionCode（4199）本来就大于测试版（4195），
   否则测试版永远等不到正式版。先比 versionCode，两者相同才回落到“正式版优先于同名测试版”。 */
function newerReleaseBuild(latest,latestCode,current,currentCode){var a=releaseVersion(latest),b=releaseVersion(current);if(a&&b&&a[0]===b[0]&&a[1]===b[1]&&a[2]===b[2]){var at=/-test/i.test(String(latest)),bt=/-test/i.test(String(current));if(at!==bt)return !at;var lc=Number(latestCode)||0,cc=Number(currentCode)||0;if(lc!==cc)return lc>cc;}if(newerRelease(latest,current))return true;if(newerRelease(current,latest))return false;return newerVersionCode(latestCode,currentCode);}
/* 正式版已经比测试版新（或不比它旧）时，关于页不该再挂一条更旧的测试包，否则点下去就是 404。 */
function testUpdateWorthShowing(test,remote){if(!test||!test.available)return false;var testCode=Number(test.versionCode)||0;if(!testCode)return false;if(remote){var releaseCode=Number(remote.latestCode)||0;if(releaseCode>=testCode)return false;}return true;}
function releaseUpdateContent(u){
 var website=typeof u.websiteUrl==='string'&&/^https:\/\/[^\s]+$/i.test(u.websiteUrl)&&u.websiteUrl.length<=500?u.websiteUrl:'https://childhood.kugent.com/',qr='';
 if(window.qrcode)try{var code=window.qrcode(0,'M');code.addData(website);code.make();qr=code.createSvgTag({scalable:true,margin:8}).replace('xMinYMin meet','xMidYMid meet');}catch(ignore){}
 var notes=Array.isArray(u.releaseNotes)?u.releaseNotes.filter(function(note){return typeof note==='string'&&note.trim();}).slice(0,8):[];
 return '<div class="update-content"><div class="update-copy" tabindex="0" role="region" aria-label="更新内容，上下键滚动查看"><div class="update-versions"><p>当前版本 <strong>'+esc(u.current)+'</strong></p><p>最新版本 <strong>'+esc(u.latest)+'</strong></p></div>'+iosUpdateHint()+'<h3>新版本功能概要</h3>'+(notes.length?'<ul>'+notes.map(function(note){return '<li>'+esc(note.slice(0,120))+'</li>';}).join('')+'</ul>':'<p class="notice">此版本暂未提供功能概要，可扫码查看官方教程与资讯。</p>')+'</div><div class="update-website">'+(qr?'<div class="update-qr" role="img" aria-label="官网教程与资讯二维码">'+qr+'</div>':'')+'<p>扫码查看官方教程与资讯</p><small>'+esc(website)+'</small></div></div>';
}
function isIOSClient(){return typeof window.ARCADE_IOS!=='undefined';}
function iosUpdateHint(){return isIOSClient()?'<p class="notice">iOS 版不能自己换包：点下面的按钮打开 IPA 口袋，装上新版 IPA 就完成了更新。</p>':'';}
function showPendingUpdate(){var u=state.pendingUpdate;if(!u||state.dialog||state.busy||state.page==='playing')return;state.pendingUpdate=null;dialog('发现新版本',releaseUpdateContent(u),[{text:isIOSClient()?'去 IPA 口袋更新':'下载 APK',primary:true,fn:function(){downloadUpdate(u);}},{text:'稍后再说',fn:function(){render();}}],0,'update-modal');}
function releaseCheckResult(current,currentCode,latest,latestCode,url,downloadUrl,fileName,sha256,bytes,remoteCatalogTag,releaseNotes,websiteUrl){if(typeof remoteDirectory!=='undefined'&&remoteDirectory&&remoteDirectory.setVersion)remoteDirectory.setVersion(remoteCatalogTag||'');if(typeof remoteDirectory!=='undefined'&&remoteDirectory)remoteDirectory.start();if(!newerReleaseBuild(latest,latestCode,current,currentCode))return;state.availableUpdate=state.pendingUpdate={current:current,currentCode:currentCode||0,latest:latest,latestCode:latestCode||0,url:url||'https://gitee.com/jiavir/childhood-arcade/releases',downloadUrl:downloadUrl||'',fileName:fileName||'childhood-arcade-update.apk',sha256:sha256||'',bytes:bytes||0,releaseNotes:Array.isArray(releaseNotes)?releaseNotes:[],websiteUrl:websiteUrl||'https://childhood.kugent.com/'};updateReleaseIndicators();showPendingUpdate();}
function downloadUpdate(update){if(!update||!update.downloadUrl){toast(isIOSClient()?'这个版本没有安装包地址，请打开 IPA 口袋手动装新版':'该发行版没有可下载的APK，请打开发布页');render();return;}if(native&&native.downloadReleaseApk){native.downloadReleaseApk(update.downloadUrl,update.fileName,update.latest||update.versionName,update.latestCode||update.versionCode||0,update.sha256||'',update.bytes||0);toast(isIOSClient()?'正在打开 IPA 口袋，用它装上新版…':'正在准备下载 APK…');}else toast(isIOSClient()?'预览版不能安装，请用 IPA 口袋装新版':'预览版不支持下载 APK，请打开发布页');render();}
function releaseDownloadResult(ok,message){refreshReleaseDownload();var text=String(message||(ok?'APK 下载已开始':'APK 下载失败'));toast(text.length>80?text.slice(0,78)+'…':text);}
function checkForUpdates(){if(native&&native.checkForUpdates)native.checkForUpdates();else if(remoteDirectory)remoteDirectory.start();}
function releaseUpdateBody(){return '<section id="release-update-panel" class="release-update-panel"><div class="release-update-row release-update-release"><div class="release-update-info"><p id="release-update-current" class="release-update-current"></p><p id="release-update-version" class="release-update-version"></p><p id="release-update-message" class="release-update-message" role="status"></p></div><div class="release-update-actions"><progress id="release-update-meter" max="100" value="0"></progress>'+btn('安装更新','install-update','','primary')+'</div></div><div id="test-update-panel" class="release-update-row test-update-panel"><div class="test-update-info"><strong>测试版</strong><p id="test-update-message" role="status">正在检查测试版本…</p></div>'+btn('下载测试版','download-test-update','','secondary')+'</div></section>'; }
function updateReleaseIndicators(){
 var d=state.releaseDownload||{},remote=state.pendingUpdate||state.availableUpdate,downloading=d.status==='downloading'||d.status==='verifying',ready=d.status==='ready',remoteOnly=!!remote&&!ready&&!downloading&&!d.version;
 Array.prototype.forEach.call(document.querySelectorAll('.about-button'),function(button){button.classList.toggle('update-downloading',downloading);button.classList.toggle('update-unread',ready&&!!d.unread);button.setAttribute('aria-label',downloading?'关于，APK 正在下载':ready&&d.unread?'关于，新版本已下载':'关于');});
 var panel=document.getElementById('release-update-panel');if(!panel)return;
 var current=d.current||(remote&&remote.current)||(!native?'2.0.1':'读取中…'),hasUpdate=!!(d.version||d.fileName||downloading||ready||remote),target=document.getElementById('release-update-version'),message=document.getElementById('release-update-message'),currentEl=document.getElementById('release-update-current');
 currentEl.textContent='当前版本：'+current+(hasUpdate?'':' · 暂无可用更新，暂无下载');
 target.textContent=hasUpdate?(d.version?'更新版本：'+d.version:d.fileName?'更新安装包：'+d.fileName:remote?'最新版本：'+remote.latest:'正在处理更新'):' ';target.style.display=hasUpdate?'':'none';
 var percent=d.total>0?Math.min(100,Math.floor((d.done||0)*100/d.total)):null;
 message.textContent=hasUpdate?(d.message||'')+(downloading&&percent!==null?'（'+percent+'%）':''):'';message.style.display=hasUpdate&&!!message.textContent?'':'none';
 var meter=document.getElementById('release-update-meter');meter.style.display=downloading?'block':'none';if(percent===null)meter.removeAttribute('value');else meter.value=percent;
var install=overlay.querySelector('[data-action="install-update"],[data-action="download-release-update"]'),actions=overlay.querySelector('.release-update-actions');if(install){install.textContent=remoteOnly?(isIOSClient()?'去 IPA 口袋更新':'下载 APK'):'安装更新';install.setAttribute('data-action',remoteOnly?'download-release-update':'install-update');install.style.display=(ready||remoteOnly)?'':'none';install.disabled=ready?!1:!remoteOnly;}if(actions)actions.style.display=(ready||downloading||remoteOnly)?'':'none';
 var testPanel=document.getElementById('test-update-panel'),testMessage=document.getElementById('test-update-message'),testButton=overlay.querySelector('[data-action="download-test-update"]');if(testPanel&&testMessage&&testButton){var test=state.testUpdate,available=testUpdateWorthShowing(test,remote);testPanel.style.display=available?'flex':'none';if(available){testMessage.textContent=test.versionName;testButton.style.display='';testButton.disabled=false;}else{testMessage.textContent='';}}
}
function applyReleaseDownload(d){if(!d)return;if(state.dialog&&state.dialog.kind==='about'&&d.status==='ready'&&d.unread&&native&&native.markReleaseDownloadRead){native.markReleaseDownloadRead();d.unread=false;}state.releaseDownload=d;updateReleaseIndicators();}
function releaseDownloadStateResult(json){try{applyReleaseDownload(JSON.parse(json));}catch(e){}}
function refreshReleaseDownload(){
 if(!native)return;
 if(native.requestReleaseDownloadState){try{native.requestReleaseDownloadState();return;}catch(e){}}
 if(!native.releaseDownloadState)return;
 try{applyReleaseDownload(JSON.parse(native.releaseDownloadState()));}catch(e){}
}
function releaseInstallResult(ok,message){refreshReleaseDownload();if(!ok)toast(message||'无法打开安装界面，请重试');}

var detailMultitapSlots=[];
function activeSfcMultitap(){return !!(engine.nativeActive&&engine.multitap);}
function gameSlotKey(game,n,multitap){return 'slot:'+game.hash+':'+n+(multitap?':multitap':'');}
function readGameSlot(game,n,multitap){
 // null 是空槽，false 表示读取失败。两者都不会参与继续存档和云端对齐。
 return Store.get(gameSlotKey(game,n,multitap)).then(function(saved){
  if(saved==null)return null;
  if(n>=4&&(saved.schema!==1||saved.hash!==game.hash||!saved.state||typeof saved.time!=='number'||!isFinite(saved.time)))return false;
  saved.slot=n;return saved;
 }).catch(function(){return false;});
}
function readExitSlots(game,multitap){
 return Promise.all([4,5].map(function(n){return readGameSlot(game,n,multitap);}));
}
function readSlots(game,multitap){
 var manual=Promise.all([0,1,2,3].map(function(n){return readGameSlot(game,n,multitap);}));
 return Promise.all([manual,readExitSlots(game,multitap)]).then(function(groups){return groups[0].concat(groups[1]);});
}
function restoreLaunchSlot(game,slot,multitap,isCurrent){
 function restore(n){
  return Store.get(gameSlotKey(game,n,multitap)).then(function(saved){
   if(!isCurrent())throw new Error('已取消游戏加载');
   if(!saved)throw new Error('这个位置还没有存档');
   return engine.restore(saved);
  });
 }
 return restore(slot).then(function(){return false;},function(error){
  if(slot<4||!isCurrent())throw error;
  return restore(slot===4?5:4).then(function(){return true;},function(){throw error;});
 });
}
function showOtherSaves(game,failedSlot,multitap,error,request){
 var body='<p>'+esc(error.message)+'</p>';
 return readSlots(game,multitap).then(function(slots){
  if(request!==launchId||state.current!==game||state.page!=='detail')return;
  var alternatives=slots.filter(function(saved){return saved&&saved.slot!==failedSlot;})
   .sort(function(a,b){return b.time-a.time;});
  var buttons=alternatives.map(function(saved){
   var label=saved.slot>=4?'退出存档':saved.slot===0?'快速存档':'手动存档 '+saved.slot;
   return {text:label+' · '+formatTime(saved.time),fn:function(){startGame(saved.slot,multitap);}};
  });
  buttons.push({text:'返回',primary:true,fn:function(){render('continue:');}});
  dialog('无法恢复所选进度',body+(alternatives.length?'<p>选择同一游玩模式的其他进度。</p>':''),buttons,buttons.length-1);
 });
}
function loadSlots(multitap){var game=state.current;return readSlots(game,multitap).then(function(slots){if(state.current===game)state.slots=slots;return slots;});}
function latestGameSlot(slots){return slots.filter(function(s){return !!s;}).sort(function(a,b){return b.time-a.time;})[0];}
function continueGameButton(game){
 if(pspGame(game))return native&&native.pspAvailable&&native.pspAvailable()&&native.pspHasSave(game.hash)?btn('继续存档','continue','','primary'):'';
 return game.remoteCatalog||!latestGameSlot(state.slots)&&!latestGameSlot(detailMultitapSlots)?'':btn('继续存档<small>从上次保存的位置继续</small>','continue','','primary');
}
function continueGame(){
 if(pspGame(state.current))return startPsp(state.current,true,false);
 var normal=latestGameSlot(state.slots),multitap=latestGameSlot(detailMultitapSlots);
 if(normal&&multitap){
  return dialog('选择要继续的存档','<p>两种模式各自保存进度。</p>',[
   {text:'普通存档 · '+formatTime(normal.time),primary:normal.time>=multitap.time,fn:function(){startGame(normal.slot,false);}},
   {text:'四人存档 · '+formatTime(multitap.time),primary:multitap.time>normal.time,fn:function(){startGame(multitap.slot,true);}},
   {text:'返回',fn:function(){render('continue:');}}
  ],multitap.time>normal.time?1:0,null,'continue:');
 }
 if(multitap)return startGame(multitap.slot,true);
 if(normal)return startGame(normal.slot,false);
}
function showDetail(id){var g=viewGame(gameBy(id));if(!g)return;if(state.page==='home'||state.page==='search')state.returnBrowse={page:state.page,tab:state.tab,query:state.query,players:state.players,genre:state.genre,installed:state.installed,focus:'game:'+familyId(g)};state.current=g;state.page='detail';state.slots=[];detailMultitapSlots=[];render('start:');
 var groups=[loadSlots()];
 if(native&&!g.remoteCatalog&&g.system==='sfc')groups.push(readSlots(g,true));
 Promise.all(groups).then(function(slots){if(state.page==='detail'&&state.current===g){detailMultitapSlots=slots[1]||[];render();}}).catch(function(e){if(state.current===g)toast(e.message);});}
function binaryFromBytes(bytes){var s='';for(var i=0;i<bytes.length;i+=8192)s+=String.fromCharCode.apply(null,bytes.subarray(i,i+8192));return s;}
function bytesFromBinary(str){var b=new Uint8Array(str.length);for(var i=0;i<str.length;i++)b[i]=str.charCodeAt(i)&255;return b;}
function getROM(g){if(g.custom&&(!g.path||!native&&ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g)))return Store.get('rom:'+g.hash).then(function(s){if(!s)throw new Error('找不到导入的游戏文件');return atob(s);});if(native)return Promise.resolve().then(function(){var s=native.readAsset(g.path);if(!s)throw new Error('无法读取本地游戏文件');return atob(s);});return new Promise(function(resolve,reject){var x=new XMLHttpRequest();x.open('GET',g.path,true);x.responseType='arraybuffer';x.onload=function(){if(x.status!==200&&x.status!==0)return reject(new Error('游戏文件无法打开'));resolve(binaryFromBytes(new Uint8Array(x.response)));};x.onerror=function(){reject(new Error('游戏文件无法读取，请重试'));};x.send();});}
function startGame(slot,multitap){if(window.ARCADE_NATIVE_FULLSCREEN&&native&&native.launchGame&&state.current&&!pspGame(state.current)){window.ARCADE_IOS_EXIT=function(){state.loading=false;state.gameLoad=null;state.page='detail';state.paused=false;render('start:');};state.page='loading';state.loading=true;state.gameLoad={started:Date.now(),message:'正在启动游戏…'};render();native.launchGame(state.current.hash);return Promise.resolve();}if(pspGame(state.current)&&!state.current.remoteCatalog)return startPsp(state.current,false,false);if(state.current&&ArcadeLib.corePending&&ArcadeLib.corePending(state.current.system))return dialog('这台主机暂不支持启动','<p>'+esc(ArcadeLib.platformLabel(state.current))+' 目前只做归类展示，对应的模拟核心还没有接入，所以暂时不能进入游戏。</p><p>游戏资源、收藏和存档都会保留；核心接入后可以直接开玩。</p>',[{text:'知道了',primary:true,fn:function(){render();}}],0,'core-pending');if(state.current&&state.current.remoteCatalog)return installRemoteGame();if(builtinGame(state.current)&&installationCache[installationKey(state.current)]===false)return missingGameDownload(state.current);if(screenControls&&screenControls.beforeStart(slot,function(n){return runGame(n,multitap);}))return;if(!multitap&&slot!=null&&slot<4&&cloudOn())return cloudBeforeContinue(state.current,Number(slot));return runGame(slot,multitap);}
function cloudBeforeContinue(g,slot){
 return SaveSync.load(SaveSync.gameIdOf(g)).then(function(){
  var cloud=SaveSync.latest(SaveSync.gameIdOf(g),slot);if(!cloud)return runGame(slot);
  return Store.get('slot:'+g.hash+':'+slot).then(function(local){
   if(local&&local.time>=cloud.savedAt)return runGame(slot);
   return SaveSync.fetchRecord(cloud.saveId).then(function(value){
    var record=value.record;record.slot=slot;record.fromDevice=value.deviceName||'云端';
    return Store.set('slot:'+g.hash+':'+slot,record).then(function(){state.slots[slot]=record;toast('已读取云端进度（'+record.fromDevice+'）');return runGame(slot);});
   });
  });
 }).catch(function(){return runGame(slot);});
}
function runGame(slot,multitap){
 gameControlReport=null;gameControlChecked=false;var g=state.current,request=++launchId,usedPreviousExit=false,restoring=false;runJournal.begin(g);pushInputConfig(g);applyVideo();applyBuddy(g,false);var cheatsReady=loadCheats(g);engine.ensureAudio();state.page='loading';state.loading=true;state.dialog=null;state.gameLoad={started:Date.now(),message:'正在准备游戏…',cancelling:false};render();clearInterval(loadTimer);loadTimer=setInterval(updateGameLoad,500);
 var load=ArcadeLib.isExternal(g)?Promise.resolve(null):getROM(g);
 return Promise.all([load,cheatsReady]).then(function(values){return values[0];}).then(function(binary){if(request!==launchId)throw new Error('已取消游戏加载');if(!ArcadeLib.isExternal(g)&&ArcadeLib.sha256(bytesFromBinary(binary))!==g.hash)throw new Error('游戏文件与目录中的版本不一致');var mode=slot!=null?!!multitap:netplayUI.pending()?false:undefined;return engine.load(binary,g.hash,g,mode);}).then(function(){if(request!==launchId)throw new Error('已取消游戏加载');engine.setVolume(state.prefs.volume/100);if(slot!=null){restoring=true;return restoreLaunchSlot(g,slot,multitap,function(){return request===launchId;}).then(function(usedPrevious){restoring=false;usedPreviousExit=usedPrevious===true;});}}).then(function(){if(request!==launchId)return;if(netplayUI.pending()){clearInterval(loadTimer);state.gameLoad=null;return netplayUI.loaded();}if(cheatAllowed(g))applyCheats();clearInterval(loadTimer);state.gameLoad=null;state.page='playing';state.loading=false;state.paused=false;state.dialog=null;state.prefs.recent=state.prefs.recent.filter(function(x){return x!==g.id;});state.prefs.recent.unshift(g.id);persistPrefs();render();applyScale();engine.resume();if(!engine.nativeActive)runJournal.finish('ready');else runJournal.stage('等待画面输出');if(usedPreviousExit)toast('已读取上一份可用的退出存档');else if(engine.audioError)toast(engine.audioError);else if(ArcadeLib.isArcade(g))toast('街机：SELECT投币，START加入；返回键暂停');}).catch(function(e){if(request!==launchId)return;netplayUI.failed(e.message);engine.close();clearInterval(loadTimer);state.gameLoad=null;state.loading=false;state.page='detail';state.paused=false;if(e.cancelled){runJournal.finish('cancelled');render('start:');return;}runJournal.failure('启动失败',e);runJournal.finish('failed');if(restoring){render();return showOtherSaves(g,slot,multitap,e,request);}if(builtinGame(g)&&/游戏资源未找到|无法读取本地游戏文件|游戏文件无法打开/.test(e.message))return missingGameDownload(g);dialog('暂时无法打开游戏','<p>'+esc(e.message)+'</p><p>'+(/FBA2012|内核|不匹配|校验|压缩包/.test(e.message)?'这个资源包的内容与当前内核不是同一套，需要换成对应版本；已有存档会保留。':'可以在设置页导入游戏资源包后再试。已有存档会保留。')+'</p>',[{text:'前往设置',fn:function(){state.page='settings';render('scan-import:');}},{text:'重试',fn:function(){startGame(slot,multitap);}},{text:'返回',primary:true,fn:function(){render();}}],2,'game-load-error');});
}
function pause(){if(netplayUI.pause())return;if(screenControls)screenControls.clear();if(webInputRouter)webInputRouter.release();gamepadState={};if(state.page!=='playing'||state.dialog)return;engine.pause();refreshGameControls();state.paused=true;gamepadState={};render();}
function resume(){if(state.blocked){disconnected(state.blocked);return;}state.dialog=null;state.page='playing';state.paused=false;render();applyScale();engine.resume();}
function applyScale(){engine.applyScale(state.prefs.scale);var c=document.getElementById('screen'),w=ArcadeLib.isHandheld(state.current)?240:320,h=ArcadeLib.isHandheld(state.current)?160:240,g=engine.displayGeometry&&engine.displayGeometry(),portrait=g&&g.height>g.width,cartridge=g&&ArcadeLib.isCartridge&&ArcadeLib.isCartridge(state.current);if(portrait||cartridge){w=g.width;h=g.height;}if(state.prefs.scale==='integer'){var s=Math.max(1,Math.floor(Math.min(window.innerWidth/w,window.innerHeight/h)));c.style.width=(w*s)+'px';c.style.height=(h*s)+'px';c.style.maxWidth=portrait||cartridge?'none':'';c.style.maxHeight=portrait||cartridge?'none':'';}else if(state.prefs.scale==='fullscreen'){c.style.width='100vw';c.style.height='100vh';c.style.maxWidth='none';c.style.maxHeight='none';}else if(cartridge){var cartridgeRatio=state.current.system==='pce'||state.current.system==='ps1'?4/3:w/h,cartridgeWidth=Math.min(window.innerWidth,window.innerHeight*cartridgeRatio);c.style.width=cartridgeWidth+'px';c.style.height=(cartridgeWidth/cartridgeRatio)+'px';c.style.maxWidth='none';c.style.maxHeight='none';}else if(portrait){var width=Math.min(window.innerWidth,window.innerHeight*3/4);c.style.width=width+'px';c.style.height=(width*4/3)+'px';c.style.maxWidth='none';c.style.maxHeight='none';}else{c.style.width='';c.style.height='';c.style.maxWidth='';c.style.maxHeight='';}}
function showSlots(mode){engine.pause();state.paused=false;state.slotMode=mode;state.page='slots';state.loading=true;render();var slotMain=app.querySelector('main');if(slotMain)slotMain.scrollTop=0;loadSlots(activeSfcMultitap()).then(function(slots){state.loading=false;var latest=mode==='load'?latestGameSlot(slots):null;render('slot:'+(latest?latest.slot:0));}).catch(function(e){state.loading=false;errorDialog('无法读取存档列表',e,function(){state.page='playing';state.paused=true;render();});});if(!activeSfcMultitap())cloudRefresh();}
function saveSlot(n,onSuccess){if(state.busy)return;state.busy=true;toast('正在保存…');var game=state.current,multitap=activeSfcMultitap(),s;try{s=engine.snapshot();s.time=Date.now();s.image=engine.thumbnail();s.title=game.title;}catch(e){state.busy=false;runJournal.failure('保存进度',e);return errorDialog('无法保存',e);}
var target=n===null?readExitSlots(game,multitap).then(function(exits){
 var latest=latestGameSlot(exits);
 if(latest)s.time=Math.max(s.time,latest.time+1);
 return !latest||latest.slot===5?4:5;
 }):Promise.resolve(n);
 return target.then(function(slot){s.slot=slot;return Store.set(gameSlotKey(game,slot,multitap),s);}).then(function(){
 state.busy=false;state.slots[s.slot]=s;toast('进度已保存');if(s.slot<4)cloudUpload(s.slot,s);if(onSuccess)onSuccess();else{state.page='playing';state.paused=true;render();}}).catch(function(e){state.busy=false;runJournal.failure('保存进度',e);errorDialog('保存没有完成',e,function(){state.page='playing';state.paused=true;render();});});}
function chooseSlot(n){if(state.busy)return;var s=state.slots[n];if(state.slotMode==='save'){if(n<0||n>3)return;if(s==null)return saveSlot(n);dialog('覆盖这个存档吗？',s===false?'<p>原存档读取失败，确认后会被当前进度替换。</p>':'<p>原来的截图和进度将被当前进度替换。</p>',[{text:'覆盖并保存',fn:function(){saveSlot(n);}},{text:'取消',primary:true,fn:function(){render('slot:'+n);}}],1);}else if(s){dialog('读取这个进度吗？','<p>读取后会替换当前游玩状态，尚未保存的进度不会保留。</p>',[{text:'读取并继续',fn:function(){state.busy=true;Promise.resolve().then(function(){return engine.restore(s);}).then(function(){state.busy=false;if(cheatAllowed(state.current))applyCheats();resume();}).catch(function(e){state.busy=false;runJournal.failure('读取进度',e);errorDialog('无法读取存档',e);});}},{text:'取消',primary:true,fn:function(){render('slot:'+n);}}],1);}}
function finishExit(){
  if(screenControls)screenControls.clear();
 var origin=state.returnBrowse,focus=origin?origin.focus:state.current?'game:'+familyId(state.current):'tab:全部游戏';
 engine.close();state.paused=false;state.blocked=false;state.dialog=null;state.page=origin?origin.page:'home';state.tab=origin?origin.tab:'全部游戏';
 if(origin){state.query=origin.query;state.players=origin.players;state.genre=origin.genre;state.installed=origin.installed||'全部';}
 render(focus);
}
function askExit(){engine.pause();dialog('返回游戏厅','<p>是否保存当前进度再返回？</p><p class="notice">保存并返回会更新退出存档，并保留上一份退出进度。</p>',[{text:'保存并返回',fn:function(){saveSlot(null,finishExit);}},{text:'直接返回',primary:true,fn:finishExit},{text:'取消',fn:function(){state.paused=true;render();}}],1,'game-exit-confirm');}
function help(){
 var wasPaused=state.paused,inGame=state.page==='playing'||state.page==='detail'||state.page==='slots',g=inGame?state.current:null;
 var extra=ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g),gba=ArcadeLib.isHandheld(g),md=ArcadeLib.isMd(g),sfc=ArcadeLib.isSfc(g),arcade=g?ArcadeLib.isArcade(g):games.some(function(game){return ArcadeLib.isArcade(game);});
 function table(label,headers,rows,details){return '<section class="help-group"><h3>'+esc(label)+'</h3><table><thead><tr>'+headers.map(function(h){return '<th scope="col">'+esc(h)+'</th>';}).join('')+'</tr></thead><tbody>'+rows.map(function(row){return '<tr>'+row.map(function(cell,i){return '<'+(i?'td':'th scope="row"')+'>'+esc(cell)+'</'+(i?'td':'th')+'>';}).join('')+'</tr>';}).join('')+'</tbody></table>'+(details||'')+'</section>';}
 var headers=['操作','1P 键盘','2P 键盘','手柄'],rows=[['移动','方向键','W / A / S / D','方向键 / 摇杆'],['动作 A / B','Z / X','G / H','A / B'],['开始','Enter','T','START'],['选择','Shift','R','SELECT']];
 var label='游戏基本操作',notes='';
 if(gba){label='GBA 基本操作';headers=['操作','1P 键盘','手柄'];rows=[['移动','方向键','方向键 / 摇杆'],['动作 A / B','Z / X','A / B'],['肩键 L / R','Q / E','L1 / R1'],['开始','Enter','START'],['选择','Shift','SELECT']];notes='<h3>GBA 游玩提示</h3><p>支持单机游玩，暂不支持联机交换或对战。</p><p>暂停后可使用大厅即时存档，游戏菜单中的保存也会保留；无需投币。</p>';}
 else if(md){label='MD 基本操作';rows=[['移动','方向键','W / A / S / D','方向键 / 摇杆'],['动作 A / B / C','Z / X / C','G / H / J','A / B / X'],['动作 X / Y / Z','B / V / N','U / K / I','L1 / Y / R1'],['开始','Enter','T','START'],['模式','Shift','R','SELECT']];notes='<h3>MD 游玩提示</h3><p>三键游戏使用 A / B / C；六键游戏增加 X / Y / Z。</p><p>暂停后可保存和读取进度；无需投币。</p>';}
 else if(sfc){label='SFC 基本操作';rows=[['移动','方向键','W / A / S / D','方向键 / 摇杆'],['动作 B / A / Y / X','Z / X / C / V','G / H / J / K','A / B / X / Y'],['肩键 L / R','Q / E 或 B / N','U / I','L1 / R1'],['开始','Enter','T','START'],['选择','Shift','R','SELECT']];notes='<h3>SFC 游玩提示</h3><p>表中动作名称对应原主机按键，手柄列对应大厅手柄按键。</p><p>暂停后可使用大厅即时存档，游戏菜单中的保存也会保留；无需投币。</p>';}
 else if(extra){var manual=ArcadeLib.cartridgeManual(g.system)||{};label=g.system.toUpperCase()+' 卡带操作';headers=['操作','1P 键盘','手柄'];rows=[['移动','方向键','方向键 / 摇杆'],[manual.buttons||'A / B','Z / X','A / B'],[manual.start||'开始','Enter','START'],[manual.select||'选择 / SELECT','Shift','SELECT']];(manual.extra||[]).forEach(function(r){rows.push(r);});notes='<h3>游玩提示</h3><p>当前为新增卡带平台，暂不支持联机、AI 队友和金手指。</p>'+(manual.notes||[]).join('');}
 else if(!g)rows.push(['GBA 肩键','Q / E','单机游玩','L1 / R1']);
 var body='<div class="modal-help"><section class="help-common"><h3>通用操作</h3><p><strong>大厅：</strong>方向键选择 · Enter 确认 · Esc 返回 · Start / T 顶部 · Select / Shift 下一屏 · Home / R 大厅<br><strong>触屏：</strong>手机或平板可在设置及暂停菜单开启屏幕按键，支持 1P 操作。<br><strong>暂停：</strong>Esc / 遥控器返回键 / 手柄菜单键；手柄在大厅使用方向键与确认 / 返回键。</p></section><div class="help-columns">'+table(label,headers,rows);
 if(arcade){body+=table('街机操作',headers,[['四动作键','Z / X / C / V','G / H / J / K','A / B / X / Y'],['六键补充','B / N','U / I','L1 / R1'],['投币','Shift','R','SELECT' ]],'<p class="help-buddy"><strong>AI 队友：</strong>在手柄设置中开启。2P 有实体手柄或手机手柄时，由真人控制。</p>');}
 else body+='<section class="help-group help-tips">'+(notes||'<h3>游玩提示</h3><p>单双人模式请在原游戏菜单中选择。</p><p>暂停后可保存和读取进度。</p>')+'</section>';
 body+='</div>'+(arcade?'<div class="help-steps"><strong>双人加入</strong><p>连接两只手柄 → 1P SELECT 投币、START 加入 → 2P SELECT 投币、START 加入</p></div>':'')+'<p class="notice">表内为默认键位，自定义后以“手柄按键设置 / 键盘设置”为准。手柄型号不同，菜单确认 / 返回键请以实际测试为准。</p></div>';
 state.dialog={title:'操作说明',cls:'help-modal',body:body,buttons:[{text:'知道了',primary:true,fn:function(){state.paused=wasPaused;render();}}]};render();
}
function controllerNames(){var out=[];Object.keys(nativeDevices).forEach(function(id){out.push('安卓输入设备 '+id);});try{var ps=navigator.getGamepads?navigator.getGamepads():[];for(var i=0;i<ps.length;i++)if(ps[i])out.push(ps[i].id);}catch(e){}return out;}
function controllers(){var names=controllerNames();dialog('手柄检测','<p>'+(names.length?'已检测到：'+names.map(esc).join('<br>'):'当前尚未检测到手柄输入。连接后按任意按键，再重新检测。')+'</p><p class="notice">首次实际接入时核对一号、二号玩家与所有按键；暂不代表已通过设备兼容测试。</p>',[{text:'重新检测',primary:true,fn:controllers},{text:'返回',fn:function(){render();}}]);}
function disconnected(player){
 if(!player||!state.current||(!engine.nes&&!engine.arcade&&!engine.nativeActive))return;state.blocked=player;if(state.page!=='playing')return;engine.pause();state.paused=true;
 var buttons=[{text:'检查手柄',primary:true,fn:controllers},{text:'返回游戏厅',fn:askExit}];
 if(player===1&&screenControls&&screenControls.capabilities().touchSupported)buttons.unshift({text:'使用屏幕按键继续',primary:true,fn:function(){screenControls.takeover();}});
 dialog((player===2?'二':'一')+'号手柄已断开','<p>游戏已暂停，请重新连接手柄。'+(player===1&&buttons.length===3?'也可以改用屏幕按键继续。':'')+'</p>',buttons);
}
function downloadJSON(text,name){if(native&&native.backupExportLocations&&native.exportBackupTo&&native.isTelevision&&native.isTelevision()){chooseBackupDestination(text);return;}if(native){native.exportBackup(text);return;}var url=URL.createObjectURL(new Blob([text],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(url);},3000);toast('备份文件已准备下载');}
var backupExportText=null,backupExportRequest=0,backupExportTargets=[];
function closeBackupDestination(){backupExportText=null;backupExportRequest++;render('export:');}
function chooseBackupDestination(text){
 backupExportText=text;backupExportTargets=[];var request=++backupExportRequest;
 dialog('选择备份保存位置','<p>正在查找本机与已连接的 U 盘、存储卡…</p>',[{text:'取消',primary:true,fn:closeBackupDestination}],0,'backup-browser');
 state.dialog.onBack=closeBackupDestination;native.backupExportLocations(request);
}
function backupExportLocationsResult(request,json,error){
 if(request!==backupExportRequest||!state.dialog||state.dialog.title!=='选择备份保存位置')return;
 if(error){backupExportText=null;return errorDialog('无法选择保存位置',new Error(error),closeBackupDestination);}
 try{
  backupExportTargets=JSON.parse(json);if(!Array.isArray(backupExportTargets))throw Error('保存位置列表格式无效');
  var body='<p>选择本机或外部存储，备份将保存到对应的“童年游戏厅备份”文件夹。</p><div class="backup-file-list">'+backupExportTargets.map(function(t,i){return btn('<strong>'+esc(t.label)+(t.writable?'':' · 不可写')+'</strong><small>'+esc(t.path)+'</small>','export-backup-to',String(i),'',null,!t.writable);}).join('')+'</div><p class="notice">未显示 U 盘时，请确认已连接并选择“刷新位置”；不可写的存储无法直接导出。</p>';
  dialog('选择备份保存位置',body,[{text:'刷新位置',fn:function(){chooseBackupDestination(backupExportText);}},{text:'取消',primary:true,fn:closeBackupDestination}],1,'backup-browser');state.dialog.onBack=closeBackupDestination;
 }catch(e){backupExportText=null;errorDialog('无法选择保存位置',e,closeBackupDestination);}
}
function exportBackupTo(index){
 var target=backupExportTargets[index];if(!target||!target.writable||!backupExportText)return;
 var json=backupExportText;backupExportText=null;render('export:');toast('正在导出备份…');native.exportBackupTo(json,target.index,backupExportRequest);
}
function exportBackup(){if(native&&native.prepareBackup){toast('正在整理备份…');native.prepareBackup();return;}toast('正在整理备份…');(engine.flushBatterySaves?engine.flushBatterySaves():Promise.resolve()).then(function(){return Store.keys();}).then(function(keys){keys=keys.filter(function(k){return /^slot:/.test(k)||/^battery:/.test(k)||/^cheats:/.test(k)||k==='prefs';});return Promise.all(keys.map(function(k){return Store.get(k).then(function(v){return {key:k,value:v};});}));}).then(function(entries){downloadJSON(JSON.stringify({schema:1,app:'childhood-arcade',created:Date.now(),entries:entries.filter(function(entry){return entry.value!==null;})}),backupFilename('存档备份'));}).catch(function(e){errorDialog('导出没有完成',e);});}
function backupPrepared(json,error){
 if(error)return errorDialog('备份没有完成',new Error(error));
 try{
  var backup=ArcadeLib.validateBackup(JSON.parse(json));
  if(backup.skippedEntries>0)return dialog('导出可用备份',backupOmissions(backup),[
   {text:'导出备份',fn:function(){downloadJSON(json,backupFilename('存档备份'));}},
   {text:'返回',primary:true,fn:function(){render('export:');}}
  ],1);
  downloadJSON(json,backupFilename('存档备份'));
 }catch(e){errorDialog('备份没有完成',e);}
}
function backupOmissions(backup){
 var count=backup.skippedEntries;
 return typeof count==='number'&&isFinite(count)&&count>0?'<p class="notice">'+Math.floor(count)+' 项格式异常的数据未纳入备份，设备原文件已保留。</p>':'';
}
function confirmRestore(backup,cancel){var b=ArcadeLib.validateBackup(backup);dialog('恢复这个备份吗？','<p>备份包含 '+b.entries.length+' 项存档、收藏或设置数据。同位置的现有数据会被替换，游戏文件不受影响。</p>',[{text:'恢复备份',fn:function(){toast('正在恢复…');Store.batch(b.entries).then(function(){return Store.get('prefs');}).then(function(p){if(p)state.prefs=Object.assign(state.prefs,p);applyTheme();applyFastForwardPreference();engine.setVolume(state.prefs.volume/100);render();toast('备份已恢复');}).catch(function(e){errorDialog('恢复没有完成',e);});}},{text:'取消',primary:true,fn:cancel||function(){render();}}],1);}
var backupFiles=[],backupRequest=0,backupSelected=null;
function backupFilename(label){return '童年游戏厅_'+label+'_'+new Date().toISOString().replace(/[-:TZ.]/g,'')+'.arcadebak';}
function backupNameAllowed(name){return /\.arcadebak$/i.test(name)||(/^童年游戏厅_/.test(name)&&/(存档备份|更新前备份).*\.json$/i.test(name));}
function closeBackupBrowser(){backupRequest++;backupSelected=null;render('scan-backups:');}
function chooseBackupFiles(){
 if(native&&native.scanBackups){scanBackups();return;}
 document.getElementById('restore-file').click();
}
function scanBackups(){
 if(!native||!native.scanBackups){document.getElementById('restore-directory').click();return;}
 var request=++backupRequest;backupFiles=[];
 dialog('扫描备份','<p>正在扫描设备存储和 U 盘中的 .arcadebak 及旧版备份文件…</p>',[{text:'返回',primary:true,fn:closeBackupBrowser}],0,'backup-browser');
 state.dialog.onBack=closeBackupBrowser;
 native.scanBackups(request);
}
function backupScanResult(request,json,error){
 if(request!==backupRequest||!state.dialog||state.dialog.cls!=='backup-browser')return;
 if(error)return errorDialog('无法扫描备份',new Error(error),closeBackupBrowser);
 try{backupFiles=JSON.parse(json);if(!Array.isArray(backupFiles))throw Error('备份列表格式无效');showBackupFiles();}catch(e){errorDialog('无法扫描备份',e,closeBackupBrowser);}
}
function selectedBackupFiles(files,directory){
 backupRequest++;backupFiles=Array.prototype.slice.call(files).filter(function(f){return directory?backupNameAllowed(f.name):/\.(arcadebak|json)$/i.test(f.name);}).map(function(f){return {name:f.name,path:f.webkitRelativePath||f.name,size:f.size,modified:f.lastModified,file:f};});
 backupFiles.sort(function(a,b){return b.modified-a.modified;});showBackupFiles();
}
function showBackupFiles(){
 var body='<p>选择一份备份查看详情，再确认恢复。按文件修改时间从新到旧排列。</p>';
 body+=backupFiles.length?'<div class="backup-file-list">'+backupFiles.map(function(f,i){return btn('<strong>'+esc(f.name)+'</strong><small>'+esc(formatTime(f.modified))+' · '+(f.size<1024*1024?(f.size/1024).toFixed(1)+' KB':(f.size/1024/1024).toFixed(2)+' MB')+'</small><small>'+esc(f.path)+'</small>','view-backup',String(i));}).join('')+'</div>':'<p>没有找到备份。请将 .arcadebak 文件放到设备下载目录或 U 盘，再重新扫描。请确认已授予存储权限。旧版“童年游戏厅_存档备份.json”也可识别。</p>';
 if(!native)body+='<p class="notice">网页预览需手动选择备份所在文件夹，无法直接扫描电视或电脑全部存储。</p>';
 dialog('备份文件（'+backupFiles.length+'）',body,[{text:'重新扫描',fn:scanBackups},{text:'返回',primary:true,fn:closeBackupBrowser}],1,'backup-browser');
 state.dialog.onBack=closeBackupBrowser;
}
function viewBackupFile(index){
 var file=backupFiles[index];if(!file)return;
 backupSelected=file;var request=++backupRequest;
 dialog('查看备份','<p>正在读取并校验：'+esc(file.name)+'</p>',[{text:'返回列表',fn:showBackupFiles}],0,'backup-browser');
 state.dialog.onBack=showBackupFiles;
 if(file.size>50*1024*1024)return backupReadResult(request,null,'备份文件过大，请选择50MB以内的备份');
 if(native&&native.readBackup){native.readBackup(file.index,request);return;}
 var reader=new FileReader();reader.onload=function(){backupReadResult(request,reader.result,null);};reader.onerror=function(){backupReadResult(request,null,'备份文件无法读取');};reader.readAsText(file.file,'UTF-8');
}
function backupReadResult(request,json,error){
 if(request!==backupRequest||!state.dialog||state.dialog.title!=='查看备份')return;
 if(error)return errorDialog('无法使用这个备份',new Error(error),showBackupFiles);
 try{showBackupFile(ArcadeLib.validateBackup(JSON.parse(json)),backupSelected);}catch(e){errorDialog('无法使用这个备份',e instanceof SyntaxError?new Error('备份文件已损坏或不是有效的备份格式，请选择其他文件。'):e,showBackupFiles);}
}
function showBackupFile(backup,file){
 var slots=0,batteries=0;backup.entries.forEach(function(e){if(e.key.indexOf('slot:')===0)slots++;if(e.key.indexOf('battery:')===0)batteries++;});
 var created=typeof backup.created==='number'&&isFinite(backup.created)&&backup.created>0?formatTime(backup.created):'时间未记录';
 dialog('查看备份','<p><strong>'+esc(file.name)+'</strong></p><p>备份时间：'+esc(created)+'</p><p>即时存档 '+slots+' 项 · 游戏内存档 '+batteries+' 项 · 共 '+backup.entries.length+' 项数据</p><p class="notice">备份已通过校验，不包含游戏文件。恢复前会再次确认。</p>'+backupOmissions(backup),[{text:'恢复这份备份',fn:function(){confirmRestore(backup,function(){showBackupFile(backup,file);});}},{text:'返回列表',primary:true,fn:showBackupFiles}],1,'backup-browser');
 state.dialog.onBack=showBackupFiles;
}
function viewAutomaticBackup(part){
 if(!native||!native.readAutomaticBackup)return dialog('更新前自动备份','<p>自动备份仅在 APK 内发起更新安装前生成。电脑预览可使用导出备份和选择备份文件。</p>',[{text:'返回',primary:true,fn:function(){render('auto-backup:');}}]);
 dialog('查看自动备份','<p>正在读取最近一次更新前备份…</p>',[{text:'返回',fn:function(){render('auto-backup:');}}]);
 if(part&&native.readAutomaticBackupPart)native.readAutomaticBackupPart(part);else native.readAutomaticBackup();
}
function automaticBackupResult(json,error){
 if(!state.dialog||state.dialog.title!=='查看自动备份')return;
 var back=function(){render('auto-backup:');};
 if(error)return errorDialog('自动备份无法读取',new Error(error),back);
 if(!json)return dialog('更新前自动备份','<p>暂无自动备份。通过大厅安装更新前，会自动生成并校验本地备份，保留最近一次记录。</p>',[{text:'返回',primary:true,fn:back}]);
 try{showAutomaticBackup(validateAutomaticBackup(JSON.parse(json)));}catch(e){errorDialog('自动备份无法使用',e,back);}
}
function validateAutomaticBackup(backup){
 try{return ArcadeLib.validateBackup(backup);}catch(error){
  if(!backup||!Array.isArray(backup.entries))throw error;
  var section=Object.assign({},backup,{entries:[]});
  ArcadeLib.validateBackup(section);
  var counts=Object.create(null);
  backup.entries.forEach(function(entry){
   if(entry&&typeof entry.key==='string')counts[entry.key]=(counts[entry.key]||0)+1;
  });
  var single={schema:section.schema,app:section.app,entries:[]};
  section.entries=backup.entries.filter(function(entry){
   if(!entry||counts[entry.key]!==1)return false;
   single.entries[0]=entry;
   try{ArcadeLib.validateBackup(single);return true;}catch(invalid){return false;}
  });
  if(!section.entries.length&&!(section.parts>1))throw error;
  var skipped=Number.isInteger(section.skippedEntries)&&section.skippedEntries>0?section.skippedEntries:0;
  section.skippedEntries=skipped+backup.entries.length-section.entries.length;
  return section;
 }
}
function showAutomaticBackup(backup){
 var slots=0,batteries=0;backup.entries.forEach(function(e){if(e.key.indexOf('slot:')===0)slots++;if(e.key.indexOf('battery:')===0)batteries++;});
 var created=typeof backup.created==='number'&&isFinite(backup.created)&&backup.created>0?formatTime(backup.created):'时间未记录';
 var part=backup.part,parts=backup.parts,buttons=backup.entries.length?[
  {text:'导出这份备份',fn:function(){downloadJSON(JSON.stringify(backup),backupFilename('更新前备份'+(parts>1?'_第'+part+'份':'')));if(!state.dialog)render('auto-backup:');}},
  {text:'恢复这份备份',fn:function(){confirmRestore(backup,function(){showAutomaticBackup(backup);});}}
 ]:[];
 if(part>1)buttons.push({text:'上一份',fn:function(){viewAutomaticBackup(part-1);}});
 if(part<parts)buttons.push({text:'下一份',fn:function(){viewAutomaticBackup(part+1);}});
 buttons.push({text:'返回',primary:true,fn:function(){render('auto-backup:');}});
 var position=parts>1?'<p>第 '+esc(part)+' / '+esc(parts)+' 份 · 可逐份恢复或导出</p>':'';
 dialog('更新前自动备份','<p>最近备份：'+esc(created)+'</p>'+position+'<p>即时存档 '+slots+' 项 · 游戏内存档 '+batteries+' 项<br>共 '+backup.entries.length+' 项数据，包含备份时的收藏、首页顺序和设置（如有），不包含游戏文件。</p><p class="notice">'+(backup.entries.length?'备份已通过校验。恢复前会再次确认。':'这份备份没有可恢复的数据。')+'</p>'+backupOmissions(backup),buttons,buttons.length-1,'backup-browser');
}
function resourceCheckResult(message){invalidateInstallations();state.cancelCheck=null;state.busy=true;state.packProgress={kind:'check',status:'success',name:message};render();}
function checkResources(list){state.busy=true;state.packProgress={kind:'check',name:'正在准备资源检查…',done:0,total:list.length};render();if(native&&native.checkResources){native.checkResources(JSON.stringify(list));return;}var cancelled=false;state.cancelCheck=function(){cancelled=true;};var i=0,errors=[];function next(){if(cancelled)return resourceCheckResult('已取消资源检查');if(i>=list.length)return resourceCheckResult('已检查 '+i+' 个，异常 '+errors.length+' 个。\n'+errors.join('\n'));var g=list[i++];customGameProgress(i-1,list.length,'正在检查：'+g.title);var read=g.custom?Store.get('rom:'+g.hash).then(function(v){if(!v)throw Error('预览版没有此资源');var raw=atob(v),bytes=new Uint8Array(raw.length);for(var k=0;k<raw.length;k++)bytes[k]=raw.charCodeAt(k);return bytes;}):fetch(g.path).then(function(r){if(!r.ok)throw Error('未安装');return r.arrayBuffer();}).then(function(b){return new Uint8Array(b);});read.then(function(b){if(ArcadeLib.sha256(b)!==g.hash)throw Error('校验失败');}).catch(function(e){errors.push(g.title+'：'+e.message);}).then(function(){setTimeout(next,0);});}next();}
function chooseGameImport(){startCombinedImport();}
function selectGameImport(){
 if(storageWarning(selectGameImport))return;
 if(native&&native.pickCustomGames){state.busy=true;state.packProgress={kind:'games',done:0,total:0,name:'请选择散装游戏文件或游戏资料包，可多选…'};render();native.pickCustomGames();return;}
 if(native){toast('当前安装版本不支持选择文件导入，请使用扫描导入游戏');return;}
 var input=document.getElementById('import-files');input.accept='.nes,.gb,.gbc,.ws,.wsc,.pce,.sms,.gg,.sg,.tg,.sgx,.ngp,.ngc,.ngpc,.lnx,.a26,.a78,.vb,.32x';input.click();
}
function startCombinedImport(skipStorageWarning){
 if(!skipStorageWarning&&storageWarning(function(){startCombinedImport(true);})){return;}
 state.busy=true;state.packProgress={kind:'games',done:0,total:0,name:'正在扫描游戏文件和资源包…'};render();
 if(native&&native.scanAndImportGames){native.scanAndImportGames();return;}
 if(native){customGamesResult(false,'当前安装版本尚不支持统一扫描，请升级后重试。');return;}
 state.packProgress={kind:'games',status:'success',name:'预览演示：统一扫描会识别游戏资源包、公共基础包和散装游戏，先导入基础包和资源包，再处理散装游戏。重复内容跳过，单项错误汇总显示。浏览器无法扫描真实电视存储，本次未导入或修改任何文件。'};render();
}
function customGameProgress(done,total,message){if(!state.packProgress||state.packProgress.kind!=='games'&&state.packProgress.kind!=='check')return;state.packProgress.done=done;state.packProgress.total=total;state.packProgress.name=message;updatePackProgress();}
function reloadCustomGames(){invalidateInstallations();return Store.get('custom').then(function(list){if(!Array.isArray(list))throw Error('游戏目录格式无效，已有列表已保留');state.custom=list;return remoteDirectory.rebuild().then(function(){if(pagedLibrary&&pagedLibrary.supported())return pagedLibrary.prepare();});});}
function customGamesResult(ok,message){
 reloadCustomGames().catch(function(error){ok=false;message+='；读取游戏列表失败：'+error.message;}).then(function(){state.busy=true;state.packProgress={kind:'games',status:!ok&&/^(导入已取消|已取消文件选择)/.test(message)?'cancelled':String(message||'').indexOf('部分完成')===0?'partial':ok?'success':'failure',name:message};render();});
}
function customGameStorageLow(completed,failed,pending,message){reloadCustomGames().then(function(){render();}).catch(function(e){toast(e.message);});state.busy=true;state.packProgress={kind:'games',status:'storage-low',completed:completed||0,failed:failed||0,pending:pending||0,name:message||'应用数据目录可用空间不足，导入已暂停'};render();}
function importGames(files){var jobs=Array.prototype.slice.call(files);var count=0;var chain=Promise.resolve();jobs.forEach(function(file){chain=chain.then(function(){return new Promise(function(resolve,reject){var reader=new FileReader();reader.onload=function(){resolve(new Uint8Array(reader.result));};reader.onerror=function(){reject(new Error('读取游戏文件失败'));};reader.readAsArrayBuffer(file);});}).then(function(bytes){var system=ArcadeLib.identifyCartridge(bytes,file.name);if(system){var hash=ArcadeLib.sha256(bytes),known=ensureGameIndex().byHash[hash];if(known&&!known.remoteCatalog)return;var g={id:'user-'+hash.slice(0,16),hash:hash,title:file.name.replace(/\.[^.]+$/,''),system:system,path:system+'/roms/user-'+hash.slice(0,40)+'.'+system,bytes:bytes.length,aliases:'',genre:'动作',players:'',version:'自行导入',custom:true,sourceName:file.name,art:'imported-game.svg'};return Store.set('rom:'+hash,btoa(binaryFromBytes(bytes))).then(function(){return Store.putGame(g);}).then(function(saved){var index=ensureGameIndex();state.custom.push(saved);games.push(saved);ArcadeLib.appendIndex(index,[saved]);indexedGames=games;indexedLength=games.length;visibleCache=null;count++;});}if(bytes[0]!==78||bytes[1]!==69||bytes[2]!==83||bytes[3]!==26)throw new Error('这不是有效的NES游戏文件');var hash=ArcadeLib.sha256(bytes);var known=ensureGameIndex().byHash[hash];if(known&&!known.remoteCatalog)return;var binary=binaryFromBytes(bytes),probe=new jsnes.NES({emulateSound:false});probe.loadROM(binary);probe.frame();var c=document.createElement('canvas');c.width=256;c.height=240;var ctx=c.getContext('2d'),im=ctx.createImageData(256,240);for(var i=0;i<61440;i++){var v=probe.ppu.buffer[i];im.data[i*4]=v&255;im.data[i*4+1]=(v>>8)&255;im.data[i*4+2]=(v>>16)&255;im.data[i*4+3]=255;}ctx.putImageData(im,0,0);var g={id:'user-'+hash.slice(0,16),hash:hash,title:file.name.replace(/\.nes$/i,''),aliases:'',genre:'动作',players:'',version:'自行导入',custom:true,sourceName:file.name,art:ArcadeLib.matchArtwork({system:'nes',hash:hash,sourceName:file.name},window.GAME_CATALOG)||c.toDataURL('image/png')};return Store.set('rom:'+hash,btoa(binary)).then(function(){return Store.putGame(g).then(function(saved){var index=ensureGameIndex();state.custom.push(saved);games.push(saved);ArcadeLib.appendIndex(index,[saved]);indexedGames=games;indexedLength=games.length;visibleCache=null;});}).then(function(){count++;});});});return chain.then(function(){if(remoteDirectory.records().length)return remoteDirectory.rebuild();}).then(function(){toast('已新增 '+count+' 个游戏');state.page='home';state.tab='全部游戏';render();}).catch(function(e){return (remoteDirectory.records().length?remoteDirectory.rebuild():Promise.resolve()).then(function(){render();errorDialog('导入未全部完成',e);});});}
// ---------------- 1.1：画面模式 / 连发 / 键位 / 手柄测试 ----------------
var CANON={96:'A',97:'B',99:'X',100:'Y',102:'L1',103:'R1',104:'L2',105:'R2',109:'SELECT',108:'START',98:'C',101:'Z',106:'L3',107:'R3',19:'↑',20:'↓',21:'←',22:'→'};
var MAP_STEPS=[96,97,99,100,102,103,104,105,109,108];
var gameControlReport=null,gameControlChecked=false;
function refreshGameControls(){
 gameControlChecked=true;gameControlReport=null;
 if(native&&native.nativeGameControls&&!engine.legacy)try{var report=JSON.parse(native.nativeGameControls());if(state.current&&report.hash===state.current.hash)gameControlReport=report;}catch(e){}
}
function currentGameControls(player){if(!gameControlChecked)refreshGameControls();return HallModel.gameControls(state.current,gameControlReport,player||1);}
function currentTurboControls(){
 var first=currentGameControls(1),second=currentGameControls(2),options=HallModel.turboControls(first);
 if(second.reported)HallModel.turboControls(second).forEach(function(option){if(!options.some(function(x){return x.code===option.code;}))options.push({code:option.code,label:option.label+'（2P）'});});
 return options;
}
var VIDEO=[['original','原始像素'],['hd','高清'],['crt','CRT 怀旧']];
function sysNames(){return ArcadeLib.platformShorts();}
var RATES=[[0,'关闭'],[3,'10 次/秒'],[2,'15 次/秒'],[1,'30 次/秒']];
var padInfo={},padHeld={1:{},2:{},3:{},4:{}},padLast={},turboClock=null;
function padFeedback(p,token,text,down){if(down)padLast[p]={token:token,text:text,down:true};else if(padLast[p]&&padLast[p].token===token)padLast[p].down=false;}
function padFeedbackText(p){var last=padLast[p];return last?last.text+' · '+(last.down?'按下':'已松开'):'按任意键试试';}
function sysKey(g){if(ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g))return g.system;return g&&ArcadeLib.isArcade(g)?'arcade':g&&ArcadeLib.isHandheld(g)?'gba':g&&ArcadeLib.isMd(g)?'md':g&&ArcadeLib.isSfc(g)?'sfc':'nes';}
function videoIndex(){for(var i=0;i<VIDEO.length;i++)if(VIDEO[i][0]===state.prefs.video)return i;return 1;}
function applyVideo(){var mode=VIDEO[videoIndex()][0];document.documentElement.setAttribute('data-video-mode',mode);if(native&&native.setVideoMode)native.setVideoMode(videoIndex());if(engine&&engine.setVideoMode)engine.setVideoMode(videoIndex());}
function deviceOf(id){if(!padInfo[id]){var info={};try{if(native&&native.deviceInfo)info=JSON.parse(native.deviceInfo(id));else{var pads=navigator.getGamepads?navigator.getGamepads():[],pad=pads[id];if(pad)info={name:pad.id,descriptor:'web:'+pad.id};}}catch(e){}padInfo[id]={id:id,name:info.name||('手柄 '+id),descriptor:info.descriptor||('id-'+id)};}return padInfo[id];}
function canonical(id,code){var d=deviceOf(id),m=(state.prefs.keymaps||{})[d.descriptor];var to=m&&m[code];return to?Number(to):code;}
// ---------------- 1.2：金手指 ----------------
var cheatList=[],cheatHash=null,cheatInput='',cheatFiles=[],cheatPage=0,cheatFilePage=0,cheatMessage='',cheatEdit=-1,cheatDesc='',cheatCursor=0,cheatEnd=0,cheatInputError='',cheatReadError='';
var CHEAT_KEYS='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ:+-?'.split('');
function cheatAllowed(g){return !!g&&!ArcadeLib.isArcade(g)&&!(ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g));}
function cheatSystem(){return state.current.system||'nes';}
function cheatKey(g){return 'cheats:'+g.hash;}
function applyCheats(){
 try{
  if(cheatReadError){cheatMessage=cheatReadError;return false;}var codes=CheatCodes.compile(cheatList,cheatSystem());
  if(!native||!native.setCheats||engine.legacy||engine.nativeActive===false){cheatMessage='已保存；当前预览或兼容运行模式不支持应用金手指。电视端请从头开始游戏后使用。';return false;}
  var raw=native.setCheats(JSON.stringify(codes)),result=raw?JSON.parse(raw):null;
  if(!result){cheatMessage='已保存；当前安装版本未提供提交结果，无法确认是否提交。';return false;}
  if(!result.ok)throw Error(result.error||'提交失败，请重试');
  if(!result.submitted){cheatMessage='已保存，游戏尚未就绪，请开始游戏后重试。';return false;}
  cheatMessage=codes.length?'已保存并提交代码；请回到游戏确认效果。':'已保存并停止应用代码；已改变的进度不会自动还原。';return true;
 }catch(e){cheatMessage='设置已保留，未能提交：'+e.message;return false;}
}
function saveCheats(next,done,failed){
 var g=state.current,hash=g.hash;
 try{if(cheatReadError)throw Error('金手指尚未读取，请先重新读取再修改');if(next.length>CheatCodes.MAX_ENTRIES)throw Error('每款游戏最多保存 '+CheatCodes.MAX_ENTRIES+' 条');CheatCodes.compile(next,cheatSystem());}catch(e){toast(e.message);if(failed)failed(e);return Promise.resolve(false);}
 state.busy=true;
 return Promise.resolve().then(function(){return Store.set(cheatKey(g),next);}).then(function(){
  state.busy=false;if(cheatHash!==hash)return false;cheatList=next;applyCheats();if(done)done();return true;
 },function(e){state.busy=false;toast('保存失败，未应用：'+e.message);if(failed)failed(e);else openCheats();return false;});
}
function loadCheats(g){
 cheatList=[];cheatMessage='';cheatReadError='';cheatPage=0;cheatHash=g?g.hash:null;
 if(native&&native.setCheats)try{native.setCheats('[]');}catch(ignore){}
 if(!cheatAllowed(g))return Promise.resolve();
 return Store.get(cheatKey(g)).then(function(v){if(cheatHash!==g.hash)return;cheatList=Array.isArray(v)?v.filter(function(c){return c&&typeof c.code==='string';}):[];},function(e){if(cheatHash===g.hash)cheatMessage=cheatReadError='读取金手指失败，未覆盖原列表：'+e.message;});
}
function cheatCountText(){var on=cheatList.filter(function(c){return c.on;}).length;return cheatList.length?'（'+on+' / '+cheatList.length+' 条开启）':'';}
function pauseCheat(){var g=state.current;if(g&&ArcadeLib.isArcade(g))return native&&native.arcadeCheatList?btn('街机金手指','arcade-cheat-open','','','arcade-cheat-open:'):'';if(!cheatAllowed(g))return '';return btn('金手指'+cheatCountText(),'cheat-open','','','cheat-open:');}
function canSetGameSpeed(){return !netplayUI.session.active&&!netplayUI.pending()&&engine.canSetGameSpeed&&engine.canSetGameSpeed();}
function pauseGameSpeed(){
 if(!canSetGameSpeed())return '';
 return '<div class="pause-turbo-row"><span class="pause-turbo-label">游戏速度</span><div class="pause-options">'+btn('1×','game-speed','1',engine.gameSpeed===2?'':'active')+btn('2×','game-speed','2',engine.gameSpeed===2?'active':'')+'</div></div>';
}
function renderPause(){
 var cheat=pauseCheat();
 return '<div class="modal-backdrop paused"><section class="modal pause-panel" role="dialog" aria-modal="true" aria-label="游戏已暂停"><div class="pause-heading"><h2>游戏已暂停</h2><p class="sub">'+esc(state.current.title)+' · '+esc(state.current.version)+'</p>'+(native&&native.lanRemoteStatus?btn('手柄连接','lan-remote','','pause-controller-seats'):'')+'</div><div class="pause-layout"><div class="pause-actions"><h3>游戏操作</h3>'+'<div class="pause-action-row">'+btn('返回游戏厅','exit','','primary')+btn('操作说明','help')+'</div><div class="pause-action-row">'+btn('屏幕按键','screen-open')+btn('键位与组合','cp-game')+'</div><div class="pause-action-row">'+btn('继续游戏','resume')+cheat+'</div><div class="pause-action-row">'+btn('保存进度','save-menu')+btn('读取进度','load-menu')+'</div></div><div class="pause-settings"><h3>即时设置</h3><div class="pause-turbo-row"><span class="pause-turbo-label">画面模式</span><div class="pause-options">'+btn(VIDEO[videoIndex()][1]+' · 切换','video-cycle','','','video-cycle:')+'</div></div>'+pauseGameSpeed()+pauseBuddy()+pauseTurbo()+'</div></div><div class="controls">方向键选择 · 确定键调整 · 返回键继续游戏</div></section></div>';
}
function cheatDialog(titleText,body,buttons,focus,backFn){
 dialog(titleText,body,buttons,focus,'cheat-modal');var scroll=overlay.querySelector('.cheat-modal>div:not(.buttons)');if(scroll){scroll.classList.add('cheat-scroll');if(titleText==='导入结果'){scroll.setAttribute('tabindex','0');scroll.setAttribute('data-cheat-report','');scroll.setAttribute('data-focus','cheat-report');if(scroll.scrollHeight>scroll.clientHeight+2)scroll.focus();}}state.dialog.onBack=backFn||function(){openCheats();};
}
function openCheats(focus){
 cheatPage=Math.max(0,Math.min(cheatPage,Math.ceil(cheatList.length/10)-1));var start=cheatPage*10;
 var list=cheatList.length?'<div class="cheat-list">'+cheatList.slice(start,start+10).map(function(c,n){var i=start+n;return '<div class="cheat-row">'+btn((c.on?'☑ ':'□ ')+esc(c.desc||('代码 '+(i+1)))+'<small>'+esc(c.code)+'</small>','cheat-toggle',String(i),c.on?'active':'','cheat:'+i)+btn('编辑','cheat-edit',String(i),'','ce:'+i)+btn('删除','cheat-delete',String(i),'','cd:'+i)+'</div>';}).join('')+'</div><div class="cheat-pages">'+btn('上一页','cheat-page','-1','','cheat-prev',cheatPage===0)+'<span>第 '+(cheatPage+1)+' / '+Math.ceil(cheatList.length/10)+' 页 · '+cheatCountText()+'</span>'+btn('下一页','cheat-page','1','','cheat-next',start+10>=cheatList.length)+'</div>':'<p>尚无金手指。可导入 .cht 文件，或手动输入代码。</p>';
 cheatDialog('金手指 · '+state.current.title,'<p class="notice">先保存未使用金手指的进度。关闭代码不会撤销已改变的物品或进度；异常时关闭全部代码，再读取之前的存档。代码须对应游戏版本。</p><p class="cheat-status" role="status">'+esc(cheatMessage||'导入后默认关闭，选中条目可开启。')+'</p>'+cheatLibraryButton()+(cheatReadError?btn('重新读取','cheat-reload'):list),[
  {text:'从U盘导入',fn:cheatImport},
  {text:'手动输入',fn:function(){cheatEdit=-1;cheatInputError='';cheatInput='';cheatDesc='';cheatCursor=cheatEnd=0;openCheatInput();}},
  {text:'全部关闭',fn:function(){saveCheats(cheatList.map(function(c){return {desc:c.desc,code:c.code,on:false};}),openCheats);}},
  {text:'重新提交',fn:function(){applyCheats();openCheats();}},
  {text:'返回游戏',primary:true,fn:resume}
 ],4,function(){render('cheat-open:');});
 if(focus)focusKey(focus);
 if(!cheatReadError)cheatLibraryQuery();
}
function cheatRemember(){var field=document.getElementById('cheat-input');if(field){cheatInput=field.value;cheatCursor=field.selectionStart;cheatEnd=field.selectionEnd;}var desc=document.getElementById('cheat-desc');if(desc)cheatDesc=desc.value;var position=document.getElementById('cheat-position');if(position)position.textContent='光标 '+cheatCursor+' / '+cheatInput.length+'，上限 '+CheatCodes.MAX_CODE+' 字符。';}
function cheatInsert(value){
 var before=cheatInput.slice(0,cheatCursor),after=cheatInput.slice(cheatEnd);
 if(value==='left'||value==='right'){cheatCursor=Math.max(0,Math.min(cheatInput.length,cheatCursor+(value==='left'?-1:1)));cheatEnd=cheatCursor;}
 else if(value==='delete'){if(cheatCursor===cheatEnd&&before){before=before.slice(0,-1);}cheatInput=before+after;cheatCursor=cheatEnd=before.length;}
 else {if(before.length+value.length+after.length>CheatCodes.MAX_CODE){toast('最多 '+CheatCodes.MAX_CODE+' 字符，请按功能分组');return;}cheatInput=before+value+after;cheatCursor=cheatEnd=before.length+value.length;}
}
function openCheatInput(focus){
 var examples={nes:'SXIOPO 或 00FF:09',gba:'82000568 423F\n8200056A 000F',md:'FF0000:0009',sfc:'7E123409'},keys=CHEAT_KEYS.map(function(k){return btn(k,'cheat-key',k,'','ck:'+k);}).join('');
 [['空格',' '],['换行','\n'],['光标左移','left'],['光标右移','right'],['删除','delete']].forEach(function(k){keys+=btn(k[0],'cheat-key',k[1],'','ck:'+k[0]);});
 cheatDialog(cheatEdit<0?'输入金手指代码':'编辑金手指',(cheatInputError?'<p role="alert" class="cheat-status">'+esc(cheatInputError)+'</p>':'')+'<div class="cheat-editor"><div><label>名称<input id="cheat-desc" data-focus="cheat-desc" maxlength="500" value="'+esc(cheatDesc)+'" placeholder="可选：例如无限生命"></label><label>代码<textarea id="cheat-input" data-focus="cheat-input" spellcheck="false" aria-label="金手指代码">'+esc(cheatInput)+'</textarea></label><p class="notice">当前平台 '+esc(cheatSystem().toUpperCase())+' 格式示例（不代表适用当前游戏）：</p><pre>'+esc(examples[cheatSystem()]||'')+'</pre><p class="notice">支持键盘输入、粘贴或右侧按键。GBA 代码与数值之间用空格，多行用换行；导入的 + 会自动转换。<span id="cheat-position">光标 '+cheatCursor+' / '+cheatInput.length+'，上限 '+CheatCodes.MAX_CODE+' 字符。</span></p></div><div class="cheat-keys">'+keys+'</div></div>',[
  {text:'保存（保持关闭）',fn:function(){saveCheatInput(false);}},
  {text:'保存并开启',primary:true,fn:function(){saveCheatInput(true);}},
  {text:'取消',fn:openCheats}
 ],1,openCheats);
 var field=document.getElementById('cheat-input');if(field){field.setSelectionRange(cheatCursor,cheatEnd);field.oninput=field.onselect=field.onblur=cheatRemember;}var desc=document.getElementById('cheat-desc');if(desc)desc.oninput=cheatRemember;
 if(focus)focusKey(focus);
}
function saveCheatInput(on){
 cheatRemember();var code;try{code=CheatCodes.normalize(cheatInput,cheatSystem()).code;}catch(e){cheatInputError=e.message;openCheatInput('cheat-input');return;}
 var next=cheatList.slice(),entry={desc:cheatDesc.trim()||('自定义 '+(cheatEdit<0?next.length+1:cheatEdit+1)),code:code,on:on};if(cheatEdit<0)next.push(entry);else next[cheatEdit]=entry;
 saveCheats(next,openCheats,function(e){cheatInputError='保存没有完成：'+e.message;openCheatInput();});
}
function parseCht(text){return CheatCodes.parse(text,cheatSystem());}
// ---------------- 1.2.1：自建金手指库 ----------------
// 库按平台下发，客户端用 ROM 指纹（crc32+size / sha1 / md5 / romset 名 / 标题）绑定，
// 匹配后由 Java 侧生成 .cht 文本，走的仍是上面的导入、存储、开关和 retro_cheat_set 链路。
var cheatLib={result:null,game:null,pending:false,error:'',request:0,progress:''};
function cheatLibraryPlatform(){var s=cheatSystem();return s==='nes'?'fc':s;}
function cheatLibraryStatus(){if(!native||!native.cheatLibraryStatus)return null;try{return JSON.parse(native.cheatLibraryStatus())||null;}catch(e){return null;}}
function cheatLibraryInstalled(){var st=cheatLibraryStatus(),plat=cheatLibraryPlatform();return !!(st&&st.installed&&st.installed[plat]);}
function cheatLibraryQuery(){
 var g=state.current;if(!g||!cheatAllowed(g))return;
 if(!native||!native.queryCheatLibrary||!cheatLibraryInstalled())return;
 if(cheatLib.game===g.hash&&(cheatLib.result||cheatLib.pending))return;
 cheatLib.game=g.hash;cheatLib.result=null;cheatLib.error='';cheatLib.pending=true;
 var id=++cheatLib.request;
 try{native.queryCheatLibrary(id,JSON.stringify({system:cheatSystem(),hash:g.hash,name:String(g.path||g.file||'').split(/[\\/]/).pop()||'',path:g.path||'',title:g.title||'',id:g.id||''}));}
 catch(e){cheatLib.pending=false;cheatLib.error='匹配请求失败：'+e.message;if(state.dialog)openCheats();}
}
function cheatLibraryResult(request,ok,raw){
 if(request!==cheatLib.request)return;
 cheatLib.pending=false;
 try{cheatLib.result=ok?JSON.parse(raw):null;if(!ok)cheatLib.error=String(raw||'匹配失败');}catch(e){cheatLib.result=null;cheatLib.error='匹配结果无效';}
 if(state.dialog&&String(state.dialog.title||'').indexOf('金手指')===0)openCheats();
}
function cheatLibraryProgress(platform,phase,done,total){
 var pct=Math.max(0,Math.min(100,Math.round(100*(Number(done)||0)/Math.max(1,Number(total)||1))));
 var label={start:'开始下载',unpack:'校验并解压',done:'完成'}[phase]||phase;
 cheatLib.progress=String(platform||'').toUpperCase()+' · '+label+' '+pct+'%';
 var node=document.querySelector('.cheat-modal .cheat-status');if(node)node.textContent=cheatLib.progress;
}
function cheatLibrarySynced(ok,raw){
 if(!ok&&(raw==='AUTH_REQUIRED'||raw==='AUTH_EXPIRED')){netplayUI.session.token='';cheatLibrarySync();return;}
 var data=null;try{data=ok?JSON.parse(raw):null;}catch(e){}
 if(!ok){cheatDialog('金手指库没有下载完成','<p>'+esc(raw||'未知原因')+'</p><p class="notice">请检查网络或重新登录后重试；已安装的金手指仍可离线使用。</p>',[{text:'重试',fn:cheatLibrarySync},{text:'返回',primary:true,fn:openCheats}]);return;}
 cheatLib.result=null;cheatLib.game=null;cheatLib.error='';
 cheatDialog('金手指库已就绪','<p>共 '+esc(String((data&&data.games)||0))+' 款游戏、'+esc(String((data&&data.codes)||0))+' 条代码'+(data&&data.skipped?'；'+esc(String(data.skipped))+' 个平台已是最新，跳过下载':'')+'。</p><p class="notice">进入游戏后打开金手指，会按 ROM 指纹自动匹配，点一下即可导入（默认关闭）。</p>',[{text:'查看金手指',primary:true,fn:function(){cheatLibraryQuery();openCheats();}}],0,openCheats);
}
function cheatLibrarySync(){
 if(!native||!native.syncCheatLibrary){cheatDialog('无法下载','<p>当前为浏览器预览，不支持下载金手指库，请在电视端使用。</p>',[{text:'返回',primary:true,fn:openCheats}]);return;}
 if(!netplayUI.session.token){var backPage=state.page;netplayUI.authenticate(function(){state.page=backPage;render();cheatLibrarySync();});return;}
 cheatLib.progress='';
 cheatDialog('正在下载金手指库','<p>按平台下载并逐个校验 sha256；只安装当前支持的 fc / sfc / md / gba 四个平台包。</p><p class="cheat-status" role="status">'+esc(cheatLib.progress||'准备中…')+'</p>',[{text:'请稍候',fn:function(){}}]);
 try{native.syncCheatLibrary('fc,sfc,md,gba',netplayUI.session.token);}catch(e){cheatDialog('下载没有开始','<p>'+esc(e.message)+'</p>',[{text:'重试',fn:cheatLibrarySync},{text:'返回',primary:true,fn:openCheats}]);}
}
function cheatLibraryButton(){
 var g=state.current;if(!g||!cheatAllowed(g)||!native||!native.queryCheatLibrary)return '';
 if(cheatLib.pending)return '<p class="cheat-status" role="status">金手指库匹配中…</p>';
 var r=cheatLib.game===g.hash?cheatLib.result:null;
 if(r&&r.matched&&r.available>0)return btn('从金手指库导入 '+r.available+' 条（'+esc(r.method||'匹配')+'）','cheat-library-apply','','primary','cheat-library-apply:');
 if(cheatLib.game===g.hash&&cheatLib.error)return '<p class="cheat-status">金手指库：'+esc(cheatLib.error)+'</p>'+btn('重新匹配','cheat-library-query','','','cheat-library-query:');
 if(cheatLibraryInstalled())return btn('从金手指库匹配','cheat-library-query','','','cheat-library-query:');
 return btn('下载金手指库','cheat-library-sync','','','cheat-library-sync:');
}
// ---------------- 街机金手指（FBNeo cheat.dat + core option 开关） ----------------
// 街机不用 .cht：核心自带 cheat 引擎，启动时把 cheat.dat 里属于本 romset 的每条作弊
// 变成一个 core option，前端把它置成 “1 - 名称” 就生效。这里只负责列出来和开关。
var arcadeCheat={list:[],driver:''};
function arcadeDriver(g){
 var name=String((g&&(g.path||g.file))||'').split(/[\\/]/).pop()||'';
 name=name.replace(/\.zip$/i,'').toLowerCase();
 return /^[a-z0-9_+.-]{1,64}$/.test(name)?name:'';
}
function arcadeCheatStatus(){if(!native||!native.arcadeCheatStatus)return null;try{return JSON.parse(native.arcadeCheatStatus())||null;}catch(e){return null;}}
function arcadeCheatList(driver){
 if(!native||!native.arcadeCheatList)return [];
 try{return JSON.parse(native.arcadeCheatList(driver)||'[]')||[];}catch(e){return [];}
}
function openArcadeCheats(){
 var g=state.current,driver=arcadeDriver(g),status=arcadeCheatStatus(),list=arcadeCheatList(driver);
 arcadeCheat.list=list;arcadeCheat.driver=driver;
 var html,buttons=[];
 if(status&&status.supported===false)html='<p>当前游戏使用的核心不支持街机金手指。</p>';
 else {
  if(list.length){
   html='<p class="notice">由 FBNeo 核心直接写内存，关闭不会撤销已经改掉的数值。建议只开需要的几条；发现异常先全部关闭再读档。</p><div class="cheat-list">'+list.map(function(c,i){
    return '<div class="cheat-row">'+btn((c.on?'☑ ':'□ ')+esc(c.name||c.raw||('金手指 '+(i+1))),'arcade-cheat-toggle',c.key,c.on?'active':'','ac:'+c.key)+'</div>';
   }).join('')+'</div>';
   buttons.push({text:'全部关闭',fn:function(){arcadeCheat.list.forEach(function(c){if(c.on)try{native.setArcadeCheat(c.key,false);}catch(e){}});openArcadeCheats();}});
  }else if(!status)html='<p>暂时无法读取街机金手指库状态。</p>';
  else if(!status.installed)html='<p>尚未安装街机金手指库。安装后重新进入游戏即可匹配代码。</p>';
  else if(status.requiresRestart)html='<p>街机金手指库已安装，请重新进入游戏后使用。</p>';
  else html='<p>街机金手指库已安装，当前游戏没有匹配的金手指代码。</p>';
  if(status&&status.requiresRestart&&list.length)html='<p class="notice">金手指库已更新，重新进入游戏后生效。</p>'+html;
  if(status)buttons.unshift({text:status.installed?'更新库':'下载街机金手指库',fn:arcadeCheatSync});
 }
 buttons.push({text:'返回游戏',primary:true,fn:resume});
 cheatDialog('街机金手指 · '+g.title,html,buttons,buttons.length-1,function(){render('arcade-cheat-open:');});
}
function arcadeCheatSync(){
 if(!native||!native.syncArcadeCheats){cheatDialog('无法下载','<p>当前是浏览器预览，请在电视端使用。</p>',[{text:'返回',primary:true,fn:openArcadeCheats}]);return;}
 if(!netplayUI.session.token){var backPage=state.page;netplayUI.authenticate(function(){state.page=backPage;render();arcadeCheatSync();});return;}
 cheatDialog('正在下载街机金手指','<p>下载 FBNeo 的 cheat.dat 并逐字节校验 sha256，解压后写入核心目录。</p><p class="cheat-status" role="status">准备中…</p>',[{text:'请稍候',fn:function(){}}]);
 try{native.syncArcadeCheats(netplayUI.session.token);}catch(e){cheatDialog('下载没有开始','<p>'+esc(e.message)+'</p>',[{text:'重试',fn:arcadeCheatSync},{text:'返回',primary:true,fn:openArcadeCheats}]);}
}
function arcadeCheatProgress(phase,done,total){
 var pct=Math.max(0,Math.min(100,Math.round(100*(Number(done)||0)/Math.max(1,Number(total)||1))));
 var node=document.querySelector('.cheat-modal .cheat-status');if(node)node.textContent=({download:'下载',expand:'解压'}[phase]||phase)+' '+pct+'%';
}
function arcadeCheatSynced(ok,raw){
 if(!ok&&(raw==='AUTH_REQUIRED'||raw==='AUTH_EXPIRED')){netplayUI.session.token='';arcadeCheatSync();return;}
 if(!ok){cheatDialog('街机金手指没有装好','<p>'+esc(raw||'未知原因')+'</p>',[{text:'重试',fn:arcadeCheatSync},{text:'返回',primary:true,fn:openArcadeCheats}]);return;}
 var data=null;try{data=ok?JSON.parse(raw):null;}catch(e){}
 cheatDialog('街机金手指已就绪','<p>金手指库'+(data&&data.installedNow===0?'已是最新版本':'安装完成')+'，共 '+esc(String((data&&data.cheatCount)||0))+' 条代码。</p><p class="notice">重新进入游戏后生效；每条默认关闭，需要时在街机金手指面板打开。</p>',[{text:'查看金手指',primary:true,fn:openArcadeCheats}],0,openArcadeCheats);
}
function chtMatches(file,g){
  var norm=function(value){return String(value||'').toLowerCase().replace(/\.[a-z0-9]+$/,'').replace(/[^a-z0-9\u4e00-\u9fff]+/g,'');};var n=norm(String(file.name).replace(/\.cht$/i,''));if(n.length<2)return false;
 var keys=[g.title,g.id,g.group,g.sourceName,String(g.path||'').split('/').pop()].concat(String(g.aliases||'').split(/[,，、\/／]+/));
  return keys.some(function(k){var m=norm(k);return m.length>=2&&m===n;});
}
function addCheatsFrom(files){
 var have={},next=cheatList.slice(),added=0,duplicates=0,rejected=[];cheatList.forEach(function(c){try{have[CheatCodes.normalize(c.code,cheatSystem()).code]=true;}catch(ignore){}});
 files.forEach(function(f){var result=parseCht(f.content);result.rejected.forEach(function(r){rejected.push(f.name+' · '+r.desc+'：'+r.reason);});result.entries.forEach(function(c){if(have[c.code]){duplicates++;return;}if(next.length>=CheatCodes.MAX_ENTRIES){rejected.push(f.name+' · '+c.desc+'：列表已达 '+CheatCodes.MAX_ENTRIES+' 条上限');return;}have[c.code]=true;next.push(c);added++;});});
 saveCheats(next,function(){cheatDialog('导入结果','<p>新增 '+added+' 条（默认关闭），重复 '+duplicates+' 条，未导入 '+rejected.length+' 条。</p><p>请核对游戏版本；同名文件不保证适用。主码和依赖码应按原顺序开启。</p>'+rejected.map(function(r){return '<p class="notice">'+esc(r)+'</p>';}).join(''),[{text:'查看列表',primary:true,fn:openCheats}],0,openCheats);},function(){openCheatFiles();});
}
function importStorageStatus(){if(!native||!native.importStorageStatus)return null;try{return JSON.parse(native.importStorageStatus());}catch(e){return null;}}
function storageBytes(bytes){bytes=Number(bytes)||0;if(bytes>=1024*1024*1024)return (bytes/(1024*1024*1024)).toFixed(1)+' GB';return Math.round(bytes/(1024*1024))+' MB';}
function storageWarning(next){var s=importStorageStatus();if(!s||!s.warning)return false;dialog('存储空间不足','<p>'+esc(s.error||'当前游戏存储位置空间不足')+'</p><p>剩余 '+esc(storageBytes(s.available))+'，预留 '+esc(storageBytes(s.reserve||0))+'。</p>',[{text:'选择扩展盘',primary:true,fn:openGameStorage},{text:'返回',fn:function(){render();}}]);return true;}
function cheatImport(){
 state.busy=true;cheatDialog('正在读取U盘','<p>正在查找 .cht 金手指文件…</p>',[{text:'请稍候',fn:function(){}}]);
 if(!native||!native.scanCheats){state.busy=false;cheatDialog('无法读取U盘','<p>当前浏览器预览不支持直接扫描电视U盘，可在电视端授权存储后使用。</p>',[{text:'返回',primary:true,fn:openCheats}]);return;}
 try{native.scanCheats();}catch(e){state.busy=false;cheatMessage='扫描失败：'+e.message;openCheats();}
}
function cheatScanned(raw){
 state.busy=false;var data;try{data=JSON.parse(raw);}catch(e){data={fatal:'读取结果无效'};}
 if(data.fatal){cheatDialog('导入没有完成','<p>'+esc(data.fatal)+'</p>',[{text:'重试',fn:cheatImport},{text:'返回',primary:true,fn:openCheats}]);return;}
 cheatFiles=data.files||[];cheatFilePage=0;openCheatFiles();
}
function openCheatFiles(){
 var start=cheatFilePage*10;
 cheatDialog('选择金手指文件','<p class="notice">为「'+esc(state.current.title)+'」选择对应平台与版本的文件。同名提示仅供参考。扫描范围：可访问目录 6 层，每文件不超过 512 KB，最多 200 份；较新系统受存储权限限制。</p>'+(cheatFiles.length?'<div class="cheat-list">'+cheatFiles.slice(start,start+10).map(function(f,n){var i=start+n;return btn(esc(f.name)+(chtMatches(f,state.current)?' · 同名候选':'')+'<small>'+esc(f.path||'')+'</small>','cheat-file',String(i),'','cf:'+i);}).join('')+'</div><div class="cheat-pages">'+btn('上一页','cheat-file-page','-1','','cf-prev',cheatFilePage===0)+'<span>'+ (cheatFilePage+1)+' / '+Math.ceil(cheatFiles.length/10)+' 页 · '+cheatFiles.length+' 份</span>'+btn('下一页','cheat-file-page','1','','cf-next',start+10>=cheatFiles.length)+'</div>':'<p>没有找到可读取的 .cht 文件，请检查存储权限，或将对应文件放在U盘较浅的目录。</p>'),[{text:'重新扫描',fn:cheatImport},{text:'返回',primary:true,fn:openCheats}],1,openCheats);
}
function cheatAction(name,arg){
 if(name==='cheat-reload'){loadCheats(state.current).then(function(){openCheats();});return true;}
 if(name==='cheat-open'){if(cheatHash!==state.current.hash)loadCheats(state.current).then(function(){openCheats();});else openCheats();return true;}
 if(name==='cheat-toggle'){var i=Number(arg),c=cheatList[i];if(!c)return true;var next=cheatList.slice();next[i]={desc:c.desc,code:c.code,on:!c.on};saveCheats(next,function(){openCheats('cheat:'+i);});return true;}
 if(name==='cheat-edit'){var c=cheatList[Number(arg)];if(!c)return true;cheatEdit=Number(arg);cheatInputError='';cheatInput=c.code;cheatDesc=c.desc||'';cheatCursor=cheatEnd=cheatInput.length;openCheatInput();return true;}
 if(name==='cheat-delete'){var i=Number(arg);cheatDialog('删除这条金手指？','<p>'+esc(cheatList[i].desc||'自定义代码')+'</p>',[{text:'删除',fn:function(){var next=cheatList.slice();next.splice(i,1);saveCheats(next,openCheats);}},{text:'取消',primary:true,fn:openCheats}],1,openCheats);return true;}
 if(name==='cheat-library-sync'){cheatLibrarySync();return true;}
 if(name==='cheat-library-query'){cheatLib.game=null;cheatLib.result=null;cheatLib.error='';cheatLibraryQuery();openCheats();return true;}
 if(name==='cheat-library-apply'){var r=cheatLib.result;if(!r||!r.cht||cheatLib.game!==state.current.hash)return true;addCheatsFrom([{name:'金手指库 · '+(r.title||'当前游戏'),content:r.cht}]);return true;}
 if(name==='arcade-cheat-open'){openArcadeCheats();return true;}
 if(name==='arcade-cheat-sync'){arcadeCheatSync();return true;}
 if(name==='arcade-cheat-toggle'){var key=String(arg||''),entry=null;arcadeCheat.list.forEach(function(c){if(c.key===key)entry=c;});if(!entry||!native||!native.setArcadeCheat)return true;try{native.setArcadeCheat(key,!entry.on);}catch(e){toast('金手指没有切换成功：'+e.message);}openArcadeCheats();return true;}
 if(name==='cheat-key'){cheatInsert(arg);openCheatInput('ck:'+({' ':'空格','\n':'换行',left:'光标左移',right:'光标右移',delete:'删除'}[arg]||arg));return true;}
 if(name==='cheat-page'){cheatPage+=Number(arg);openCheats(Number(arg)<0?'cheat-prev':'cheat-next');return true;}
 if(name==='cheat-file-page'){cheatFilePage+=Number(arg);openCheatFiles();focusKey(Number(arg)<0?'cf-prev':'cf-next');return true;}
 if(name==='cheat-file'){var f=cheatFiles[Number(arg)];if(!f)return true;cheatDialog('确认导入文件','<p>'+esc(f.name)+'</p><p>请确认文件的平台、地区及游戏版本与当前游戏一致。导入后默认全部关闭。</p>',[{text:'导入',primary:true,fn:function(){addCheatsFrom([f]);}},{text:'取消',fn:openCheatFiles}],0,openCheatFiles);return true;}
 return false;
}
function buddyAllowed(g){if(ArcadeLib.isCartridge&&ArcadeLib.isCartridge(g))return false;return !!g&&!ArcadeLib.isHandheld(g);}
function applyBuddy(g,join){var on=!!(state.prefs.buddy&&buddyAllowed(g)),fire=state.prefs.buddyFire!==false,arcade=!!join&&!!g&&ArcadeLib.isArcade(g);if(native&&native.setBuddy)native.setBuddy(on,fire,arcade);if(engine&&engine.setBuddy)engine.setBuddy(on,fire,arcade);}
function buddyHint(g){return ArcadeLib.isArcade(g)?'开启时会自动投币让 2P 加入；拿起 2P 手柄按任意键即可由真人接管。':'请在游戏标题画面选择双人模式（2 PLAYERS），2P 会跟着你走并自动攻击；拿起 2P 手柄即可接管。';}
function pauseBuddy(){var g=state.current;if(!buddyAllowed(g))return '';var on=!!state.prefs.buddy,fire=state.prefs.buddyFire!==false;
 return '<div class="pause-turbo pause-buddy"><div class="pause-turbo-row"><span class="pause-turbo-label">AI 队友</span><div class="pause-options">'+btn('关闭','buddy','off',on?'':'active','buddy:off')+btn('跟随我','buddy','on',on?'active':'','buddy:on')+btn(fire?'自动攻击：开':'自动攻击：关','buddy-fire','',fire?'active':'','buddy-fire:')+'</div></div>'+(on?'<p class="pause-hint">'+buddyHint(g)+'</p>':'')+'</div>';
}
function pauseTurbo(){
 var g=state.current;if(!g)return '';var sys=sysKey(g),on=(state.prefs.turbo||{})[sys]||[];
 var rate=RATES.map(function(r){return btn(r[1],'turbo-rate',String(r[0]),state.prefs.turboRate===r[0]?'active':'','turbo-rate:'+r[0]);}).join('');
 var profile=currentGameControls(1),keys=currentTurboControls().map(function(option){return btn(esc(option.label),'turbo-toggle',sys+':'+option.code,on.indexOf(option.code)>=0?'active':'','turbo-toggle:'+sys+':'+option.code);}).join('');
 return '<div class="pause-turbo"><div class="pause-turbo-row"><span class="pause-turbo-label">连发速度</span><div class="pause-options">'+rate+'</div></div><div class="pause-turbo-row"><span class="pause-turbo-label">连发按键</span><div class="pause-options">'+keys+'</div></div><p class="game-controls-note">'+(profile.reported?'仅列出核心上报的动作键；投币、开始和方向键不参与连发。':'平台通用键位，以游戏支持为准')+'</p></div>';
}
function pushInputConfig(g){if(webInputRouter)webInputRouter.release();var sys=g?sysKey(g):'nes',config={maps:state.prefs.keymaps||{},turbo:(state.prefs.turbo||{})[sys]||[],rate:state.prefs.turboRate};if(inputSettings)Object.assign(config,inputSettings.config(g));if(native&&native.setInputConfig)native.setInputConfig(JSON.stringify(config));if(engine&&engine.setInputConfig)engine.setInputConfig(config);}
function savePadPrefs(){persistPrefs();pushInputConfig(state.current);}
// 手柄按键先经过这里：键位录入、测试页显示。返回 true 表示已处理，不再用于界面导航。
function padHook(code,down,id,repeat,isGamepad,rawLabel,inputPlayer){if(isGamepad&&inputSettings&&inputSettings.capture(code,down,id,rawLabel,repeat))return true;
 if(state.page==='keymap'&&isGamepad&&down){var d=deviceOf(id);if(!state.seenPads)state.seenPads={};if(!state.seenPads[d.descriptor]){state.seenPads[d.descriptor]=d;if(!state.capture){render();return true;}}}
 var cap=state.capture;
 if(cap&&state.page==='keymap'){
  if(!isGamepad)return false;
  if(cap.disconnected){if(deviceOf(id).descriptor!==cap.descriptor)return true;cap.id=id;cap.disconnected=false;render('km-skip:');}
  if(id!==cap.id)return true;
  if(cap.review){var mapped=cap.map[code]||code;if(down&&!repeat&&(mapped===96||mapped===97)){uiKey(mapped===96?'confirm':'back');return true;}return code===4&&mapped!==4;}
  // 不少电视手柄/盒子把 SELECT 上报成返回键(4)，这一步要录的正好是 SELECT 时不能再把它当"退出"，
  // 否则一按投币键整轮录入就没了。其他步骤保留退出，但要连按两次，避免误触把草稿丢了。
  if(code===4&&MAP_STEPS[cap.step]!==109){
   if(down&&!repeat){
    if(cap.backArmed){state.capture=null;render();return true;}
    cap.backArmed=true;toast('再按一次返回键取消录入');
   }
   return true;
  }
  if(code!==4)cap.backArmed=false;
  if(code===109||code===108){cap.exitHeld=cap.exitHeld||{};if(down)cap.exitHeld[code]=true;else delete cap.exitHeld[code];if(cap.exitHeld[109]&&cap.exitHeld[108]){state.capture=null;render();return true;}}
  if(!down){if(cap.held===code){cap.held=null;cap.step++;if(cap.step>=MAP_STEPS.length)finishCapture();else render('km-skip:');}return true;}
  if(repeat||cap.held!==null&&cap.held!==undefined||code>=19&&code<=22)return true;
  if(Object.prototype.hasOwnProperty.call(cap.map,code)){toast('这个按钮已经录入，请换一个按钮或跳过');return true;}
  cap.map[code]=MAP_STEPS[cap.step];cap.held=code;toast('已收到键码 '+code+'，松开后继续');return true;
 }
 if(state.page==='padtest'){
  var p=inputPlayer===undefined?(nativeDevices[id]===undefined?1:nativeDevices[id]):inputPlayer||1,c=canonical(id,code);if(!padHeld[p])return true;
  if(down)padHeld[p][c]={raw:code};else delete padHeld[p][c];
  padFeedback(p,id+':'+code,(rawLabel||'安卓键码 '+code)+' → '+(CANON[c]||'未分配'),down);
  var h=padHeld[p];if(h[109]&&h[108]){state.page='settings';padHeld={1:{},2:{},3:{},4:{}};render();return true;}
  updatePadtest(p,id);
  // 4 只有在该手柄没把它映射成别的按钮时才当"退出测试"，否则它是玩家的投币/SELECT 键。
  return code!==4||c!==4;
 }
 return false;
}
function finishCapture(){state.capture.review=true;render('km-save:');}
function saveCapture(){
 var cap=state.capture;if(!cap||!cap.review||cap.disconnected||state.busy)return;
 var map=Object.assign({},cap.map);Object.keys(map).forEach(function(k){if(Number(k)===map[k])delete map[k];});
 var maps=Object.assign({},state.prefs.keymaps||{});maps[cap.descriptor]=map;var next=Object.assign({},state.prefs,{keymaps:maps});
 state.busy=true;render();
 return Store.set('prefs',next).then(function(){state.prefs=next;pushInputConfig(state.current);state.capture=null;state.busy=false;state.page='padtest';padHeld={1:{},2:{},3:{},4:{}};render();toast('按键已保存，请按手柄测试');}).catch(function(e){state.busy=false;errorDialog('按键没有保存',e,function(){render('km-save:');});});
}
function keymapPlayer(d){return native?(nativeDevices[d.id]||0):(inputSettings?inputSettings.assignments(inputSettings.devices())[d.descriptor]||0:0);}
function keymapDisconnected(id){
 var d=padInfo[id];if(d&&state.seenPads)delete state.seenPads[d.descriptor];delete padInfo[id];
 if(state.page!=='keymap')return;
 if(state.capture){var cap=state.capture;if(cap.id!==id)return;if(cap.held!==null&&cap.held!==undefined)delete cap.map[cap.held];cap.held=null;cap.exitHeld={};cap.disconnected=true;render();toast('手柄已断开，录入草稿保留，请连接原手柄后继续');}
 else render();
}
function keymapLabel(d){var m=(state.prefs.keymaps||{})[d.descriptor];if(!m||!Object.keys(m).length)return '默认键位';return '已自定义 '+Object.keys(m).length+' 个键';}
function renderKeymap(){
 var cap=state.capture;
 if(cap){
  var target=MAP_STEPS[cap.step],cells=MAP_STEPS.map(function(t,i){var raw=Object.keys(cap.map).filter(function(k){return cap.map[k]===t;})[0],status=i===cap.step?'current':i>cap.step?'pending':raw?'done':'skipped';return '<li class="capture-cell '+status+'"'+(i===cap.step?' aria-current="step"':'')+'><b>'+CANON[t]+'</b><span>'+(i===cap.step?'请按键':i>cap.step?'等待录入':raw?'键码 '+raw:'已跳过')+'</span></li>';}).join('');
  return title('按键设置','设置')+'<main class="capture-page"><section class="capture" aria-label="手柄按键录入"><div class="capture-heading"><p class="capture-pad" title="'+esc(cap.name)+'">'+(cap.player?cap.player+'P':'未分配玩家')+' · '+esc(cap.name)+'</p><p class="capture-step">第 '+Math.min(cap.step+1,MAP_STEPS.length)+' / '+MAP_STEPS.length+' 个</p></div><progress class="capture-progress" max="'+MAP_STEPS.length+'" value="'+cap.step+'" aria-label="已完成录入的按键数"></progress><div class="capture-body"><div class="capture-prompt" aria-live="polite"><h2>'+(cap.disconnected?'请连接原手柄':cap.review?'核对按键后保存':'请按下对应的键')+'</h2><b class="capture-key">'+(cap.disconnected?'已断开':cap.review?'已完成':CANON[target])+'</b><p>'+(cap.disconnected?'草稿已保留，原配置不变':cap.review?'核对右侧键码，保存后进入测试':'已锁定当前手柄<br>按下并松开后继续')+'</p></div><ol class="capture-grid" aria-label="按键录入状态">'+cells+'</ol></div><div class="capture-footer"><div class="capture-actions">'+(cap.disconnected?btn('重新连接后继续','km-reconnect'):cap.review?btn('保存并测试','km-save','','primary','km-save:'):btn('跳过这个键','km-skip','','','km-skip:'))+btn('取消录入','km-cancel','',cap.review?'':'primary')+'</div><p class="exit-tip">遥控器可跳过或取消；当前手柄连按两次返回键，或同时按 <b>SELECT + START</b> 退出。部分手柄的 SELECT 会以返回键上报，录到「SELECT」这一步时直接按它即可。方向键无需设置；录入后核对并保存，未保存不改变原配置。</p></div></section></main>';
 }
 var pads=Object.keys(state.seenPads||{}).map(function(k){return state.seenPads[k];});
 Object.keys(nativeDevices).forEach(function(id){var d=deviceOf(Number(id));if(!pads.some(function(x){return x.descriptor===d.descriptor;}))pads.push(d);});
 return title('按键设置','设置')+'<main>'+(pads.length?'<div class="pad-list">'+pads.map(function(d){var p=keymapPlayer(d);return '<div class="pad-card"><div><strong>'+(p?p+'P':'未分配玩家')+' · '+esc(d.name)+'</strong><small>'+keymapLabel(d)+'</small></div><div class="setting-actions">'+btn('开始设置','km-start',d.descriptor,'primary')+btn('A/B 互换','km-swap',d.descriptor)+btn('恢复默认','km-reset',d.descriptor)+'</div></div>';}).join('')+'</div>':'<div class="empty"><h2>请按一下手柄上的任意键</h2><p>游戏厅识别到手柄后，会出现在这里。</p></div>')+'<p class="notice pad-tip">每个手柄单独保存键位。Switch 风格手柄（A/B 位置相反）可以直接用“A/B 互换”。</p><p id="keyboard-status" class="keyboard-status" title="'+esc(keyboardSettings.status())+'">'+esc(keyboardSettings.status())+'</p>'+btn('键盘设置','kb-open')+'</main>';
}
function renderTurbo(){
 var rate=state.prefs.turboRate,t=state.prefs.turbo||{};
 var rows='<div class="setting-row"><div><strong>连发速度</strong><small>每秒按下的次数，跟随游戏画面帧同步</small></div><div class="setting-actions">'+RATES.map(function(r){return btn(r[1],'turbo-rate',String(r[0]),rate===r[0]?'active':'');}).join('')+'</div></div>';
 var syNames=sysNames();rows+=ArcadeLib.platformOrder().map(function(sys){var on=t[sys]||[],current=state.current&&state.paused&&sysKey(state.current)===sys,profile=current?currentGameControls(1):HallModel.gameControls({system:sys},null,1),options=current?currentTurboControls():HallModel.turboControls(profile);return '<div class="setting-row"><div><strong>'+syNames[sys]+(current?' · 当前游戏':'')+'</strong><small>'+esc(current?HallModel.controlsText(profile):'平台通用键位，以游戏支持为准')+'</small></div><div class="setting-actions">'+options.map(function(option){return btn(esc(option.label),'turbo-toggle',sys+':'+option.code,on.indexOf(option.code)>=0?'active':'');}).join('')+'</div></div>';}).join('');
 return title('连发设置','设置')+'<main class="turbo-page"><div class="cartridge settings-panel">'+rows+'<div class="setting-row"><div><strong>快捷方案</strong><small>可以随时再单独调整</small></div><div class="setting-actions">'+btn('经典：FC 的 X/Y 连发','turbo-preset','classic')+btn('全部关闭','turbo-preset','off')+btn('去测试','page','padtest','primary')+'</div></div></div></main>';
}
function padKeys(p){
 var keys=[19,20,21,22,102,103,104,105,109,108,99,100,97,96];
 var name=Object.keys(nativeDevices).filter(function(k){return nativeDevices[k]===p;}).map(function(k){return esc(deviceOf(Number(k)).name);})[0]||(keyboardSettings.available()?'键盘可用':'未连接手柄 · 键盘可直接测试');
 return '<div class="pad" id="pad-'+p+'"><div class="pad-head"><strong>'+p+'P</strong><small id="pad-name-'+p+'" title="'+name+'">'+name+'</small></div><div class="pad-body">'+keys.map(function(k){return '<span class="pk" data-k="'+k+'">'+CANON[k]+'</span>';}).join('')+'</div><p class="pad-raw" id="pad-raw-'+p+'" title="'+esc(padFeedbackText(p))+'">'+esc(padFeedbackText(p))+'</p></div>';
}
function renderPadtest(){
 var sys=state.testSys||'nes',on=((state.prefs.turbo||{})[sys]||[]).map(function(k){return CANON[k];}).join(' / ')||'无',rate=RATES.filter(function(r){return r[0]===state.prefs.turboRate;})[0];
 return title('手柄、键盘与连发测试','设置')+'<main class="padtest-page"><section class="cartridge settings-panel padtest-panel"><div class="padtest-info"><p class="exit-tip exit-tip-top">退出测试：键盘按 <b>Esc</b>，手柄按<b>「返回键」</b>，或同时按住 <b>SELECT + START</b>，遥控器按返回键也可以。</p><p id="keyboard-status" class="keyboard-status" title="'+esc(keyboardSettings.status())+'">'+esc(keyboardSettings.status())+'</p><p id="keyboard-last" class="notice">键盘将按保存的 1P / 2P 键位进行测试。</p></div><div class="padtest'+(native?' padtest-four':'')+'">'+padKeys(1)+padKeys(2)+(native?padKeys(3)+padKeys(4):'')+'</div><div class="turbo-test"><div><strong>连发预览</strong><small>按住连发键，按钮会按设置的速度闪烁 · '+(sysNames()[sys]||sys)+' 连发键：'+on+' · '+(rate?rate[1]:'')+'</small></div><span class="turbo-meter" id="turbo-meter">—</span><div class="setting-actions">'+['nes','arcade','gba','md','sfc','gbc','wsc','pce'].map(function(s){return btn(sysNames()[s]||s,'pt-sys',s,s===sys?'active':'');}).join('')+'</div></div><div class="padtest-footer">'+btn('键盘设置','kb-open')+'<p class="notice pad-tip">键盘按 Esc、遥控器按返回键，或同时按住手柄 SELECT + START 退出。</p></div></section></main>';
}
function updatePadtest(p,id,inputName){
 var pad=document.getElementById('pad-'+p);if(!pad)return;
 var held=padHeld[p],sys=state.testSys||'nes',on=(state.prefs.turbo||{})[sys]||[];
 if(padLast[p]&&!Object.keys(held).length)padLast[p].down=false;
 var name=document.getElementById('pad-name-'+p);if(name&&id!==undefined)name.textContent=deviceOf(id).name;else if(name&&inputName)name.textContent=inputName;
 Array.prototype.forEach.call(pad.querySelectorAll('.pk'),function(el){var k=Number(el.getAttribute('data-k')),pressed=Object.keys(held).some(function(key){return Number(key)===k||held[key].code===k;});el.classList.toggle('on',pressed);el.classList.toggle('turbo',pressed&&on.indexOf(k)>=0&&state.prefs.turboRate>0);});
 var last=padFeedbackText(p);
 var raw=document.getElementById('pad-raw-'+p);if(raw){raw.textContent=last||'按任意键试试';raw.title=raw.textContent;}if(name)name.title=name.textContent;
 startTurboClock();
}
function startTurboClock(){
 if(turboClock)return;var frame=0,toggles=0,last=Date.now(),phase=false,t0=Date.now();
 var loop=function(){
  if(state.page!=='padtest'){turboClock=null;return;}
  frame=Math.floor((Date.now()-t0)*60/1000);var half=state.prefs.turboRate,lamps=document.querySelectorAll('.pk.turbo');
  if(half>0&&lamps.length){var now=Math.floor(frame/half)%2===0;if(now!==phase){phase=now;if(now)toggles++;}Array.prototype.forEach.call(lamps,function(el){el.classList.toggle('lit',phase);});}
  if(Date.now()-last>=1000){var m=document.getElementById('turbo-meter');if(m)m.textContent=lamps.length?toggles+' 次/秒':'—';toggles=0;last=Date.now();}
  turboClock=requestAnimationFrame(loop);
 };
 turboClock=requestAnimationFrame(loop);
}
/* 选中音效：模拟器/电视上用 Web Audio 现场合成一声短促的「哔—啵」，
   不依赖音频文件，也不需要额外解码。默认开启，可在 设置 → 画面与声音 里关掉。 */
var UiSound=(function(){
 var ctx=null,armed=false,lastAt=0,lastEl=null;
 function on(){return !(state.prefs&&state.prefs.focusSound===false);}
 function context(){
  if(ctx)return ctx;
  var C=window.AudioContext||window.webkitAudioContext;
  if(!C)return null;
  try{ctx=new C();}catch(e){ctx=null;}
  return ctx;
 }
 function tone(ac,from,to,start,dur,type,peak){
  var osc=ac.createOscillator(),gain=ac.createGain();
  osc.type=type||'square';
  osc.frequency.setValueAtTime(from,start);
  if(to&&to!==from&&osc.frequency.linearRampToValueAtTime)osc.frequency.linearRampToValueAtTime(to,start+dur);
  gain.gain.setValueAtTime(0.0001,start);
  gain.gain.linearRampToValueAtTime(peak||0.06,start+0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001,start+dur);
  osc.connect(gain);
  gain.connect(ac.destination);
  osc.start(start);
  osc.stop(start+dur+0.02);
 }
 function play(){
  if(!on())return false;
  var ac=context();
  if(!ac)return false;
  if(ac.state==='suspended'&&ac.resume){try{ac.resume();}catch(e){}}
  var t0=ac.currentTime+0.001;
  tone(ac,880,1320,t0,0.07,'square',0.05);
  tone(ac,1760,1760,t0+0.055,0.055,'triangle',0.03);
  return true;
 }
 function arm(){armed=true;}
 function onFocus(e){
  if(!armed)return;
  var el=e.target;
  if(!el||typeof el.className!=='string')return;
  var cls=' '+el.className+' ';
  if(cls.indexOf(' cartridge ')<0&&cls.indexOf(' cinema-card ')<0&&String(el.tagName||'').toUpperCase()!=='BUTTON')return;
  if(el===lastEl)return;
  lastEl=el;
  var now=Date.now();
  if(now-lastAt<45)return;
  lastAt=now;
  play();
 }
 document.addEventListener('keydown',arm,true);
 document.addEventListener('pointerdown',arm,true);
 document.addEventListener('mousedown',arm,true);
 document.addEventListener('focusin',onFocus,true);
 return {play:play,on:on,armed:function(){return armed;}};
})();
function applyFastForwardPreference(){if(typeof native!=='undefined'&&native&&native.setHoldFastForwardEnabled)native.setHoldFastForwardEnabled(state.prefs.holdFastForward===true);}
function padAction(name,arg){
 if(name==='hold-fast-forward'){state.prefs.holdFastForward=arg==='on';applyFastForwardPreference();persistPrefs();render('hold-fast-forward:'+arg);return true;}
 if(name==='hall-lightweight'){state.prefs.hallLightweight=arg==='on';applyTheme();persistPrefs();render('hall-lightweight:'+arg);return true;}
 if(name==='game-speed'){
  if(state.page==='playing'&&state.paused&&canSetGameSpeed()&&(arg==='1'||arg==='2')&&engine.setGameSpeed(Number(arg)))render('game-speed:'+arg);
  return true;
 }
 if(name==='focus-sound'){state.prefs.focusSound=arg!=='off';persistPrefs();render('focus-sound:'+arg);toast(state.prefs.focusSound?'已开启选中音效':'已关闭选中音效');return true;}
 if(name==='video'){state.prefs.video=arg;persistPrefs();applyVideo();render('video:'+arg);return true;}
 if(name==='video-cycle'){state.prefs.video=VIDEO[(videoIndex()+1)%VIDEO.length][0];persistPrefs();applyVideo();render('video-cycle:');toast('画面：'+VIDEO[videoIndex()][1]);return true;}
 if(name==='page'){state.page=arg;state.capture=null;padHeld={1:{},2:{},3:{},4:{}};padLast={};render();return true;}
 if(name==='turbo-rate'){state.prefs.turboRate=Number(arg);savePadPrefs();render('turbo-rate:'+arg);return true;}
 if(name==='turbo-toggle'){var parts=arg.split(':'),sys=parts[0],k=Number(parts[1]),t=state.prefs.turbo=state.prefs.turbo||{},list=t[sys]=t[sys]||[],i=list.indexOf(k);if(i>=0)list.splice(i,1);else list.push(k);savePadPrefs();render('turbo-toggle:'+arg);return true;}
 if(name==='turbo-preset'){state.prefs.turbo=arg==='classic'?{nes:[99,100],arcade:[],gba:[],md:[],sfc:[],gbc:[],wsc:[],pce:[]}:{nes:[],arcade:[],gba:[],md:[],sfc:[],gbc:[],wsc:[],pce:[]};if(arg==='classic'&&!state.prefs.turboRate)state.prefs.turboRate=2;savePadPrefs();render('turbo-preset:'+arg);toast(arg==='classic'?'已设为经典连发':'已关闭全部连发');return true;}
 if(name==='buddy'){var on=arg==='on';state.prefs.buddy=on;persistPrefs();applyBuddy(state.current,on&&state.page==='playing');render('buddy:'+arg);toast(on?'AI 队友已加入，跟着你走并自动攻击':'AI 队友已离开');return true;}
 if(name==='buddy-fire'){state.prefs.buddyFire=state.prefs.buddyFire===false;persistPrefs();applyBuddy(state.current,false);render('buddy-fire:');return true;}
 if(name==='pt-sys'){state.testSys=arg;render('pt-sys:'+arg);return true;}
 if(name==='km-start'){var d=null;Object.keys(padInfo).forEach(function(id){if(padInfo[id].descriptor===arg)d=padInfo[id];});if(!d)return true;state.capture={id:d.id,descriptor:d.descriptor,name:d.name,player:keymapPlayer(d),step:0,map:{}};render('km-skip:');return true;}
 if(name==='km-save'){saveCapture();return true;}
 if(name==='km-reconnect'){var cap=state.capture;if(!cap)return true;var device=inputSettings.devices().filter(function(d){return d.key===cap.descriptor;})[0];if(!device){toast('尚未检测到原手柄，请连接后按一下按钮');return true;}cap.id=device.id;cap.disconnected=false;render(cap.review?'km-save:':'km-skip:');return true;}
 if(name==='km-skip'){var c=state.capture;if(!c||c.review||c.disconnected)return true;if(c.held!==null&&c.held!==undefined){toast('请先松开按钮');return true;}c.step++;if(c.step>=MAP_STEPS.length)finishCapture();else render('km-skip:');return true;}
 if(name==='km-cancel'){state.capture=null;render();return true;}
 if(name==='km-swap'){state.prefs.keymaps=state.prefs.keymaps||{};var m=state.prefs.keymaps[arg]||{};[[96,97],[97,96],[99,100],[100,99]].forEach(function(pr){var cur=m[pr[0]]!==undefined?m[pr[0]]:pr[0];var next=cur===pr[0]?pr[1]:pr[0];if(next===pr[0])delete m[pr[0]];else m[pr[0]]=next;});state.prefs.keymaps[arg]=m;savePadPrefs();render('km-swap:'+arg);toast('已互换 A/B 和 X/Y');return true;}
 if(name==='km-reset'){if(state.prefs.keymaps)delete state.prefs.keymaps[arg];savePadPrefs();render('km-reset:'+arg);toast('已恢复默认键位');return true;}
 return false;
 }
var RESOURCE_AGREEMENT_VERSION='1', resourceAgreementRemembered='';
function publicResourceSources(resource){
 return (Array.isArray(resource.publicSources)?resource.publicSources:[]).slice(0,10).map(function(source){
  if(!source||typeof source!=='object')return null;
  var url=typeof source.url==='string'&&source.url.length<=2048&&/^https?:\/\/[^\s/@?#]+(?:[/?#][^\s]*)?$/i.test(source.url)?source.url:'';
  var name=typeof source.name==='string'?source.name.trim().slice(0,100):'';
  if(!name&&!url)return null;
  var host=url?url.match(/^https?:\/\/([^/?#]+)/i)[1]:'';
  var recordedAt=typeof source.recordedAt==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(source.recordedAt)?source.recordedAt:'';
  return {name:name||host,url:url,host:host,recordedAt:recordedAt};
 }).filter(Boolean);
}
function resourceSourceLabel(sources){
 if(!sources.length||(sources.length===1&&/^github\.com(?::443)?$/i.test(sources[0].host)))return '发布渠道：GitHub';
 return '外部来源：'+(sources.length>1?sources.length+' 个':sources[0].name);
}
function showResourceReading(heading,body,backAction,returnFocus,reopen){
 dialog(heading,'<div class="resource-reading" tabindex="0" data-resource-reading data-focus="resource-reading" aria-label="'+esc(heading)+'正文">'+body+'</div>',[{text:'返回',primary:true,fn:backAction}],'resource-reading','resource-reading-modal',returnFocus);
 if(reopen)state.dialog.onBack=backAction;
}
function resourceSourcesBody(sources){
 return sources.map(function(source){return '<p><strong>'+esc(source.name)+'</strong>'+(source.url?'<span class="resource-source-address">'+esc(source.url)+'</span>':'')+(source.recordedAt?'<small>记录日期 '+esc(source.recordedAt)+'</small>':'')+'</p>';}).join('');
}
function gameSourceSummary(game){
 if(!game.remoteCatalog)return '';
 var sources=publicResourceSources(game);
 return '<div class="resource-source-summary"><small>'+esc(resourceSourceLabel(sources))+'</small>'+(sources.length?btn('查看来源信息','game-source'):'')+'</div>';
}
function showGameSources(){
 var sources=state.current?publicResourceSources(state.current):[];
 if(sources.length)showResourceReading('来源信息',resourceSourcesBody(sources),function(){render('game-source:');},'game-source:');
}
function resourceAgreementBody(){
 return '<p>版本 '+RESOURCE_AGREEMENT_VERSION+' · 2026-12-16 · 适用于应用内下载的游戏及配套资源</p>'+
 '<h3>权利归属</h3><p>游戏程序、名称、商标、美术和音乐等权利归各自权利人所有。</p>'+
 '<h3>下载与使用</h3><p>请在取得授权或法律允许的范围内下载和使用资源。请勿擅自商用、转售、再分发或删除权利标识。</p>'+
 '<h3>来源与版权反馈</h3><p>资源有公开来源记录时，可在应用内查看。权利人可通过应用的反馈渠道提供具体资源、版本和权利证明，申请核查及处理。</p>';
}
function confirmResourceDownload(options){
 var approved=resourceAgreementRemembered===RESOURCE_AGREEMENT_VERSION,remember=true,started=false;
 var sources=publicResourceSources(options.resource);
 var cancel=function(){render(options.returnFocus);};
 function show(focus){
  var body='<p>'+esc(options.summary)+'</p>'+(options.notice?'<p class="notice">'+esc(options.notice)+'</p>':'')+
   '<p>'+esc(resourceSourceLabel(sources))+'</p><div class="resource-confirm-links">'+
   (sources.length?btn('查看来源信息','resource-read','sources'):'')+btn('查看《游戏资源下载协议》','resource-read','agreement')+'</div>'+
   '<label class="resource-consent-option"><input type="checkbox" id="resource-consent-agree" data-focus="resource-consent-agree"'+(approved?' checked':'')+'>我已阅读并同意《游戏资源下载协议》</label>'+
   '<label class="resource-consent-option"><input type="checkbox" id="resource-consent-remember" data-focus="resource-consent-remember"'+(remember?' checked':'')+'>记住我的选择，同版本协议后续自动勾选</label>';
  var confirm={text:options.confirm,primary:true,disabled:!approved,fn:function(){
   if(!approved||started)return;
   started=true;resourceAgreementRemembered=remember?RESOURCE_AGREEMENT_VERSION:'';
   Store.set('resource-download-consent',resourceAgreementRemembered).catch(function(){toast('未能保存协议记忆，下次可能需要重新确认');});
   cancel();options.start();
  }};
  dialog(options.title,body,[{text:'返回',fn:cancel},confirm],focus||'resource-read:agreement','resource-confirm-modal',options.returnFocus);
  state.dialog.openResourceReading=function(kind){
   var isSource=kind==='sources';
   if(isSource&&!sources.length)return;
   showResourceReading(isSource?'来源信息':'游戏资源下载协议',isSource?resourceSourcesBody(sources):resourceAgreementBody(),function(){show('resource-read:'+kind);},options.returnFocus,true);
  };
  state.dialog.resourceConsentChange=function(target){
   if(target.id==='resource-consent-remember')remember=target.checked;
   if(target.id!=='resource-consent-agree')return;
   approved=target.checked;
   confirm.disabled=!approved;
   overlay.querySelector('[data-focus="dialog:1"]').disabled=!approved;
  };
 }
 show();
}
function confirmOnlineDownload(id,key){
 if(onlineDownloadActive()){toast('请先完成或取消当前下载');return;}
 var resource=state.onlineResources.resources.filter(function(r){return r.id===id;})[0];
 if(!resource)return;
 confirmResourceDownload({title:'下载这个资源包？',resource:resource,summary:resource.name+' · '+OnlineResourceModel.formatBytes(resource.bytes),
  confirm:'下载资源包',returnFocus:key||'online-download:'+id,start:function(){onlineDownload(id);}});
}
var onlineDownloadTimers={},onlineImportTimer=null,onlineInstallJob=null;
function onlineDownloadActive(){if(native&&native.onlineResourceTaskActive)return native.onlineResourceTaskActive();return native?Object.keys(state.onlineResources.records).some(function(id){return state.onlineResources.records[id].status==='downloading';}):Object.keys(onlineDownloadTimers).length>0;}
function onlineRestoreRecords(records){state.onlineResources.records=records&&typeof records==='object'?records:{};if(!onlineDownloadActive())Object.keys(state.onlineResources.records).forEach(function(id){var record=state.onlineResources.records[id];if(record.status==='downloading'){record.status='cancelled';record.done=0;}});}
function builtinGame(g){return !!g&&!g.custom&&!g.remoteCatalog&&window.GAME_CATALOG.some(function(x){return x.hash===g.hash;});}
function missingGameDownload(g){
 confirmResourceDownload({title:'游戏尚未安装',resource:g,summary:g.title+(g.version?' · '+g.version:''),
  notice:'将下载在线清单中尚未就绪的资源包及所需基础资源，并安装包内游戏。已有存档会保留。',
  confirm:'下载安装',returnFocus:'start:',start:function(){onlineInstallGame(g);}});
}
function onlineInstallGame(g){
 if(onlineInstallJob||state.busy||onlineDownloadActive()){toast('请先完成或取消当前资源任务');return;}
 onlineInstallJob={game:g,phase:'index',queue:[],at:0,id:'',cancelled:false};state.page='online-resources';state.busy=true;
 state.packProgress={kind:'online',automatic:true,stage:'index',name:'正在准备在线更新清单…'};loadOnlineResources(true);
}
function onlineInstallFailed(message,needsUpdate){
 var job=onlineInstallJob;if(!job)return;onlineInstallJob=null;state.busy=false;state.packProgress=null;
 dialog(job.cancelled?'已取消下载安装':'下载安装未完成','<p>'+esc(message)+'</p><p class="notice">已完成的安装和已下载的资源包会保留。</p>',(job.cancelled?[]:needsUpdate?[{text:'查看应用更新',primary:true,fn:about}]:[{text:'重试安装',primary:true,fn:function(){state.current=job.game;state.page='detail';missingGameDownload(job.game);}}]).concat([{text:'返回游戏详情',fn:function(){state.current=job.game;state.page='detail';render('start:');}}]));
}
function onlineInstallReady(){
 var job=onlineInstallJob;if(!job||job.phase!=='index')return;
 try{job.queue=OnlineResourceModel.installAllPlan(state.onlineResources.resources);
  var missing=[];job.queue.forEach(function(r){onlineResource(r).view.missingCores.forEach(function(c){if(missing.indexOf(c.id)<0)missing.push(c.id);});});
  if(missing.length){onlineInstallFailed('当前应用缺少所需运行组件（'+missing.join('、')+'）。这些组件随应用提供，请先检查应用更新。',true);return;}
  job.phase='ready';onlineInstallNext();
 }catch(e){onlineInstallFailed(e.message);}
}
function onlineInstallNext(){
 var job=onlineInstallJob;if(!job||job.phase!=='ready')return;if(job.cancelled){onlineInstallFailed('已停止，未继续处理后续资源包。');return;}
 while(job.at<job.queue.length-1&&onlineResource(job.queue[job.at]).view.imported)job.at++;
 if(job.at>=job.queue.length){onlineInstallJob=null;state.busy=false;state.packProgress=null;invalidateInstallations();
  dialog('游戏安装完成','<p>'+esc(job.game.title)+' 的所需资源已安装，可以返回详情开始游戏。</p>'+(!native?'<p class="notice">电脑预览为模拟安装，未写入真实游戏文件。</p>':''),[{text:'返回游戏详情',primary:true,fn:function(){state.current=ensureGameIndex().byHash[job.game.hash]||job.game;state.page='detail';render('start:');}}]);return;}
 var resource=job.queue[job.at],view=onlineResource(resource).view;job.id=resource.id;
 if(view.missingBios.length||view.missingPackages.length){onlineInstallFailed('配套基础资源尚未安装成功，已停止后续处理。');return;}
 job.phase=view.downloaded?'import':'download';state.packProgress={kind:'online',automatic:true,stage:job.phase,done:0,total:view.downloaded?(resource.gameCount||1):resource.bytes,name:'第 '+(job.at+1)+'/'+job.queue.length+' 包：'+resource.name};render('cancel-pack:');
 if(view.downloaded)onlineImport(resource.id);else onlineDownload(resource.id);
}
function onlineInstallResult(id,ok,message,saving){
 var job=onlineInstallJob;if(!job||job.id!==id||(job.phase!=='download'&&job.phase!=='import'))return;var phase=job.phase;job.phase='saving';
 Promise.resolve(saving).then(function(){if(phase==='import'&&native)return reloadCustomGames();}).then(function(){
  if(onlineInstallJob!==job)return;
  if(job.cancelled||!ok){onlineInstallFailed(message||'当前资源包未完成，已停止后续处理。');return;}
  if(phase==='import')job.at++;job.phase='ready';onlineInstallNext();
 }).catch(function(e){if(onlineInstallJob===job)onlineInstallFailed('安装记录或游戏目录未能保存：'+e.message);});
}
function onlineInstallCancel(){
 var job=onlineInstallJob;if(!job||job.cancelled)return;job.cancelled=true;state.packProgress.cancelling=true;render('cancel-pack:');
 if(job.phase==='download'){if(native&&native.cancelResourcePackDownload)native.cancelResourcePackDownload(job.id);else{clearInterval(onlineDownloadTimers[job.id]);delete onlineDownloadTimers[job.id];onlineResourceDownloadResult(job.id,false,'资源包下载已取消');}}
 else if(job.phase==='import'){if(native&&native.cancelGamePackImport)native.cancelGamePackImport();else{clearInterval(onlineImportTimer);onlineImportTimer=null;onlineResourceImportResult(job.id,false,'资源包导入已取消');}}
 else if(job.phase!=='saving')onlineInstallFailed('已停止，未继续处理后续资源包。');
}
function onlineRecordsSave(strict){return Store.set('online-resource-records',state.onlineResources.records).catch(function(e){if(strict)throw e;toast(e.message);});}
function onlineLocalHashes(){var hashes={};(state.custom||[]).forEach(function(g){if(g&&g.hash&&g.imported)hashes[String(g.hash).toLowerCase()]=true;});Object.keys(state.onlineResources.records||{}).forEach(function(id){var record=state.onlineResources.records[id];(record.installedHashes||[]).forEach(function(hash){hashes[String(hash).toLowerCase()]=true;});});return hashes;}
function onlineCoreIds(){var ids={fceumm:true,mgba:true,fba2012:true,picodrive:true,snes9x2005:true,snes9x2005plus:true,mednafen_wswan:!!native,mednafen_pce_fast:!!native};if(native&&native.onlineCoreSnapshot)try{ids=JSON.parse(native.onlineCoreSnapshot());}catch(ignore){}return ids;}
function onlineInstalledDependencies(){var bios={},packages={};Object.keys(state.onlineResources.records||{}).forEach(function(id){var record=state.onlineResources.records[id];if(record.imported)packages[id]=true;(record.installedBios||[]).forEach(function(b){bios[b.name+':'+b.sha256]=true;});});state.onlineResources.resources.forEach(function(r){if(r.type==='bios'&&r.provides.length&&r.provides.every(function(b){return bios[b.name+':'+b.sha256];}))packages[r.id]=true;});return {bios:bios,packages:packages};}
function onlineRequiredBytes(resource){return resource.requiredBytes||resource.bytes+(resource.expandedBytes||resource.bytes)+10*1024*1024;}
function onlineStorageEstimate(resource,done){var required=onlineRequiredBytes(resource),nativeStatus=importStorageStatus();if(native&&native.gameStorageStatus)try{var target=JSON.parse(native.gameStorageStatus(required));nativeStatus=target.storage||nativeStatus;if(nativeStatus)nativeStatus.source=target.external?'扩展盘':'内部存储';}catch(ignore){}if(nativeStatus){var available=Math.max(0,Number(nativeStatus.importAvailable!==undefined?nativeStatus.importAvailable:nativeStatus.available)||0),ok=!nativeStatus.warning&&available>=required;done({ok:ok,required:required,available:available,source:(nativeStatus.source||'设备内部存储')});return;}if(navigator.storage&&navigator.storage.estimate){navigator.storage.estimate().then(function(value){var available=Math.max(0,(Number(value.quota)||0)-(Number(value.usage)||0));done({ok:!available||available>=required,required:required,available:available,source:'浏览器存储'});}).catch(function(){done({ok:true,required:required,available:0,source:'浏览器存储'});});return;}done({ok:true,required:required,available:0,source:'浏览器存储'});}
function onlineResource(resource){var record=state.onlineResources.records[resource.id]||{},dependencies=onlineInstalledDependencies();return {resource:resource,record:record,view:OnlineResourceModel.compare(resource,{hashes:onlineLocalHashes(),coreIds:onlineCoreIds(),record:record,bios:dependencies.bios,packages:dependencies.packages})};}
function onlineStatusText(item){var v=item.view;if(v.downloading)return '下载中';if(v.failed)return v.imported?'已安装 · 下载失败':'下载失败';if(v.imported)return v.downloaded?'已安装（下载包仍保留）':'已安装（下载包已清理）';if(v.downloaded)return '下载完成，待导入安装';if(v.installed>0)return '部分安装 '+v.installed+'/'+v.total;return '可下载';}
function onlineResourceRow(resource){
 var item=onlineResource(resource),v=item.view,r=resource,record=item.record,required=onlineRequiredBytes(r);

 var download=v.downloading?btn('取消下载','online-cancel',r.id):btn(v.failed?'重试下载':v.downloaded?'重新下载':v.imported?'仍要下载':'下载资源包','online-download',r.id,'primary'),actions='';
 if((v.downloaded||record.status==='downloaded')&&!v.imported)actions+=btn('导入并安装','online-import',r.id,'primary');
 if(record.status==='downloaded'||record.status==='failed'||record.status==='cancelled')actions+=btn('删除下载包','online-delete',r.id);
 actions+=download;
 var status=onlineStatusText(item);

 return '<li class="online-resource-row" data-resource-id="'+esc(r.id)+'"><div class="online-resource-details"><div class="online-resource-head"><h3>'+esc(r.name)+'</h3><p>'+esc(r.description)+'</p></div><div class="online-resource-meta"><span>'+(r.type==='bios'?'基础资源 · BIOS':'游戏资源')+'</span><span>版本 '+esc(r.version)+'</span><span>下载 '+OnlineResourceModel.formatBytes(r.bytes)+'</span><span>预计占用 '+OnlineResourceModel.formatBytes(required)+'</span>'+(r.type==='bios'?'':'<span>游戏 '+(r.gameCount||r.gameHashes.length)+' 款</span>')+'</div>'+(v.imported?'<p class="online-resource-installed">本地已安装，可以使用；删除下载包只会删除安装包，不会删除已安装资源。</p>':v.downloaded?'<p class="online-resource-pending">下载包已保存，还需点击“导入并安装”才会进入游戏库并可正常使用。</p>':v.installed>0?'<p class="online-resource-installed">本地已安装 '+v.installed+' / '+v.total+' 个游戏资源。</p>':'')+(record.status==='downloading'?'<progress class="online-resource-progress" max="'+(record.total||r.bytes)+'" value="'+(record.done||0)+'"></progress>':'')+(v.failed?'<p class="online-resource-error" role="alert">'+esc(record.error||'资源包下载失败，请重试。')+'</p>':'')+'</div><div class="online-resource-controls">'+'<strong class="online-resource-status '+(v.failed?'warning':v.downloaded&&!v.imported?'pending-install':v.downloaded||v.imported?'ready':'')+'">'+esc(status)+'</strong>'+'<div class="online-resource-actions">'+actions+'</div></div></li>';
}
function onlineDependency(id){
 var resource=state.onlineResources.resources.filter(function(r){return r.id===id;})[0];if(!resource)return;
 var view=onlineResource(resource).view,ids=view.missingPackages.concat(view.missingBios.map(function(b){return b.packageId;})),target=state.onlineResources.resources.filter(function(r){return ids.indexOf(r.id)>=0;})[0];
 dialog('导入前准备基础资源','<p>这组资源需先导入配套的公共 BIOS，已下载的资源包会保留。</p>'+(target?'<p>请先下载并导入“'+esc(target.name)+'”，再回来导入这组资源。</p>':'<p>当前列表暂未提供配套资源，可在游戏资源中扫描导入合法持有的公共 BIOS 包。</p>'),(target?[{text:'前往基础资源',primary:true,fn:function(){render('online-download:'+target.id);}}]:[]).concat([{text:'返回',fn:function(){render('online-import:'+id);}}]));
}
function renderOnlineResources(){var o=state.onlineResources;if(o.status==='loading')return title('在线更新','设置')+'<main class="online-resource-page"><div class="loading">正在连接专属资源服务器…<p class="notice">正在获取最新游戏资源列表，请稍候。</p></div></main>';if(o.status==='failure')return title('在线更新','设置')+'<main class="online-resource-page"><div class="empty"><h2>在线资源暂不可用</h2><p>'+esc(o.error||'无法读取资源索引，请稍后重试。')+'</p>'+btn('重新检查','online-refresh','','primary')+'</div></main>';var storage=o.storage?'<p class="online-resource-storage '+(o.storage.ok?'':'warning')+'">'+esc(o.storage.source)+'：'+(o.storage.available?('可用 '+OnlineResourceModel.formatBytes(o.storage.available)):'可用空间待系统确认')+' · 资源包预计占用 '+OnlineResourceModel.formatBytes(o.storage.required)+'</p>':'';var note=native?'从专属资源服务器获取游戏资源，下载并校验后可导入本机。公共 BIOS 须先导入；模拟器核心随 APK 安装。':'当前为交互预览：下载、校验和导入均为模拟，不会写入真实游戏文件。公共 BIOS 须先导入；模拟器核心随 APK 安装。';var serverStatus='<p class="online-resource-server-status"><span>专属资源服务器 · '+(o.lastChecked?'上次检查 '+formatTime(o.lastChecked):'尚未检查')+'</span><small>'+note+'</small></p>';var copyright='资源包和 BIOS 为第三方提供的资源，相关名称、程序、数据及内容的著作权和其他权利归各自权利人所有。本应用不主张拥有相关资源的版权，请仅在取得合法授权或符合法律规定的范围内下载、导入和使用。';return title('在线更新','设置','资源版本 '+o.releaseTag)+'<main class="online-resource-page"><div class="online-resource-toolbar">'+serverStatus+'<div class="online-resource-tools">'+storage+btn('重新检查','online-refresh')+'</div></div><p class="notice online-resource-copyright">版权说明：'+copyright+'</p><ul class="online-resource-list" aria-label="在线资源包">'+o.resources.slice().sort(function(a,b){return (a.type==='bios'?0:1)-(b.type==='bios'?0:1);}).map(onlineResourceRow).join('')+'</ul></main>';}
function onlineResourceIndexResult(ok,text,source){var o=state.onlineResources;if(!ok){o.status='failure';o.error=text||'无法读取在线资源索引';render('online-refresh:');if(onlineInstallJob)onlineInstallFailed(o.error);return;}try{var resolved=OnlineResourceModel.resolvePreview(JSON.parse(text));o.status='ready';o.releaseTag=resolved.releaseTag;o.fallback=source!=='gitee';o.resources=resolved.resources;o.lastChecked=Date.now();Store.get('online-resource-records').then(function(records){onlineRestoreRecords(records);return onlineStorageEstimate(o.resources[0]||{bytes:0,expandedBytes:0},function(storage){o.storage=storage;render('online-refresh:');onlineInstallReady();});}).catch(function(e){if(onlineInstallJob)onlineInstallFailed(e.message);else toast(e.message);});}catch(e){o.status='failure';o.error=e.message||'资源索引格式错误';render('online-refresh:');if(onlineInstallJob)onlineInstallFailed(o.error);}}
function loadOnlineResources(force){var o=state.onlineResources;if(!force&&o.status==='ready')return;o.status='loading';o.error='';render('online-refresh:');if(native&&native.fetchOnlineResourceIndex){native.fetchOnlineResourceIndex();return;}fetch('online-resources-preview.json',{cache:'no-store'}).then(function(response){if(!response.ok)throw new Error('无法读取在线资源索引');return response.json();}).then(function(payload){var resolved=OnlineResourceModel.resolvePreview(payload);o.status='ready';o.releaseTag=resolved.releaseTag;o.fallback=resolved.fallback;o.resources=resolved.resources;o.lastChecked=Date.now();return Store.get('online-resource-records');}).then(function(records){onlineRestoreRecords(records);return onlineStorageEstimate(o.resources[0]||{bytes:0,expandedBytes:0},function(storage){o.storage=storage;render('online-refresh:');onlineInstallReady();});}).catch(function(error){o.status='failure';o.error=error.message||'资源索引格式错误';render('online-refresh:');if(onlineInstallJob)onlineInstallFailed(o.error);});}
function openOnlineResources(){state.page='online-resources';loadOnlineResources(true);}
function onlineDownload(id){if(onlineDownloadActive()){toast('请先完成或取消当前下载');return;}var resource=state.onlineResources.resources.filter(function(x){return x.id===id;})[0];if(!resource)return;onlineStorageEstimate(resource,function(storage){if(onlineDownloadActive())return;state.onlineResources.storage=storage;if(!storage.ok){if(onlineInstallJob){onlineInstallFailed('存储空间不足，请清理空间或设置扩展盘后重试。');return;}dialog('存储空间不足','<p>下载 '+esc(resource.name)+' 至少需要 '+OnlineResourceModel.formatBytes(storage.required)+'，当前可用 '+(storage.available?OnlineResourceModel.formatBytes(storage.available):'不足')+'。</p><p class="notice">请先删除不需要的下载包或清理设备空间，已安装游戏不会被删除。</p>',[{text:'选择扩展盘',primary:true,fn:openGameStorage},{text:'返回',fn:function(){render();}}]);return;}var previous=state.onlineResources.records[id]||{},record=state.onlineResources.records[id]={status:'downloading',sha256:resource.sha256,name:resource.name,total:resource.bytes,done:0,imported:previous.imported,installedHashes:(previous.installedHashes||[]).slice(),installedBios:(previous.installedBios||[]).slice()};onlineRecordsSave();render('online-cancel:'+id);if(native&&native.downloadResourcePack){native.downloadResourcePack(id,resource.url,resource.bytes,resource.sha256);return;}clearInterval(onlineDownloadTimers[id]);onlineDownloadTimers[id]=setInterval(function(){record.done=Math.min(record.total,record.done+Math.max(1048576,Math.round(record.total/12)));if(onlineInstallJob&&onlineInstallJob.id===id&&state.packProgress){state.packProgress.done=record.done;state.packProgress.total=record.total;updatePackProgress();}else if(state.page==='online-resources')render('online-cancel:'+id);if(record.done>=record.total){clearInterval(onlineDownloadTimers[id]);delete onlineDownloadTimers[id];onlineResourceDownloadResult(id,true,'资源包下载完成，已通过大小和 SHA-256 校验（预览模拟）');}},180);});}
function onlineResourceDownloadProgress(id,done,total){var record=state.onlineResources.records[id];if(!record)return;record.done=done;record.total=total||record.total;record.status='downloading';onlineRecordsSave();if(onlineInstallJob&&onlineInstallJob.id===id&&state.packProgress){state.packProgress.done=done;state.packProgress.total=total;updatePackProgress();}else if(state.page==='online-resources')render('online-cancel:'+id);}
function onlineResourceDownloadResult(id,ok,message){var record=state.onlineResources.records[id];if(!record)return;if(ok){record.status='downloaded';record.done=record.total;record.downloadedAt=Date.now();}else if(String(message||'').indexOf('取消')>=0){record.status='cancelled';record.done=0;}else{if(/HTTP\s+404\b/i.test(String(message||'')))message='下载地址不存在（HTTP 404），资源文件尚未上传或地址已失效，请联系发布者补齐文件或更新资源索引。';record.status='failed';record.done=0;record.error=message||'资源包下载失败';}var saving=onlineRecordsSave(!!onlineInstallJob);if(onlineInstallJob&&onlineInstallJob.id===id){onlineInstallResult(id,ok,message,saving);return;}if(state.page==='online-resources'){render(ok?'online-import:'+id:'online-download:'+id);toast(message|| (ok?'资源包下载完成':'资源包下载失败'));}}
function onlineResourceImportProgress(id,done,total,message){if(!state.packProgress)return;state.packProgress.done=done;state.packProgress.total=total;state.packProgress.name=message||'正在导入资源包';updatePackProgress();}
function onlineResourceImportResult(id,ok,message){
 var automatic=onlineInstallJob&&onlineInstallJob.id===id,resource=state.onlineResources.resources.filter(function(x){return x.id===id;})[0],record=state.onlineResources.records[id];
 if(record&&ok&&resource){record.status='downloaded';record.imported=true;record.installedHashes=resource.gameHashes.slice();record.installedBios=resource.provides.slice();}else if(record){record.imported=false;record.installedHashes=[];record.installedBios=[];if(/资源包尚未下载/.test(message||''))record.status='deleted';}
 var saving=onlineRecordsSave(!!automatic);if(automatic){onlineInstallResult(id,ok,message,saving);return;}
 if(native)reloadCustomGames().then(function(){render();}).catch(function(e){toast('游戏已处理，但目录未能刷新：'+e.message);});
 if(state.packProgress){state.packProgress.status=String(message||'').indexOf('部分完成')===0?'partial':ok?'success':'failure';state.packProgress.name=message|| (ok?'资源包导入完成':'资源包导入失败');render('close-custom-import:');}toast(message|| (ok?'资源包导入完成':'资源包导入失败'));
}
function onlineCancel(id){var record=state.onlineResources.records[id];if(!record)return;clearInterval(onlineDownloadTimers[id]);delete onlineDownloadTimers[id];if(native&&native.cancelResourcePackDownload)native.cancelResourcePackDownload(id);record.status='cancelled';record.done=0;onlineRecordsSave();render('online-download:'+id);toast('已取消资源包下载');}
function onlineDelete(id){var resource=state.onlineResources.resources.filter(function(x){return x.id===id;})[0],record=state.onlineResources.records[id];if(!resource||!record)return;dialog('删除下载包','<p>只删除本地下载的 '+esc(resource.name)+'，已安装的游戏、存档和收藏会保留。</p>',[{text:'删除',fn:function(){clearInterval(onlineDownloadTimers[id]);delete onlineDownloadTimers[id];if(native&&native.deleteResourcePack)native.deleteResourcePack(id);state.onlineResources.records[id]={status:'deleted',imported:record.imported,installedHashes:(record.installedHashes||[]).slice(),installedBios:(record.installedBios||[]).slice()};onlineRecordsSave();render('online-download:'+id);toast('下载包已删除，已安装游戏保留');}},{text:'取消',primary:true,fn:function(){render('online-delete:'+id);}}],1);}
function onlineImport(id){if(onlineDownloadActive()){toast('请先完成或取消当前下载');return;}var resource=state.onlineResources.resources.filter(function(x){return x.id===id;})[0],item=resource&&onlineResource(resource);if(!resource||!item)return;if(item.view.missingBios.length||item.view.missingPackages.length){onlineDependency(id);return;}if(item.view.missingCores.length){dialog('请先检查应用更新','<p>当前应用尚未包含这组资源需要的运行组件，请在“关于”中检查应用更新后再导入。</p><p class="notice">已下载的资源包会保留，无需重新下载。</p>',[{text:'查看应用更新',primary:true,fn:about},{text:'稍后',fn:function(){render();}}]);return;}if(!item.view.downloaded){toast('请先下载资源包');return;}onlineStorageEstimate(resource,function(storage){state.onlineResources.storage=storage;if(!storage.ok){if(onlineInstallJob){onlineInstallFailed('导入空间不足，请清理空间或设置扩展盘后重试。');return;}state.busy=true;state.packProgress={kind:'online',status:'storage-low',completed:0,failed:0,pending:resource.gameCount||resource.gameHashes.length||1,name:'导入前检查发现可用存储空间不足'};render();return;}if(native&&native.importOnlineResourcePack){state.busy=true;state.packProgress={kind:'online',automatic:!!onlineInstallJob,stage:'import',done:0,total:resource.gameCount||resource.gameHashes.length||1,name:'正在导入 '+resource.name};render('cancel-pack:');native.importOnlineResourcePack(id);return;}onlineBeginImport(resource,id);});}
function onlineBeginImport(resource,id){state.busy=true;state.packProgress={kind:'online',automatic:!!onlineInstallJob,stage:'import',done:0,total:resource.gameCount||resource.gameHashes.length||1,name:'正在校验并导入 '+resource.name};render('cancel-pack:');var done=0;clearInterval(onlineImportTimer);onlineImportTimer=setInterval(function(){done=Math.min(state.packProgress.total,done+Math.max(1,Math.ceil(state.packProgress.total/20)));state.packProgress.done=done;state.packProgress.name='正在导入 '+resource.name+'（'+done+'/'+state.packProgress.total+'）';if(state.page==='online-resources'||state.packProgress)render('cancel-pack:');if(done>=state.packProgress.total){clearInterval(onlineImportTimer);onlineImportTimer=null;if(onlineInstallJob){onlineResourceImportResult(id,true,'资源包导入完成（预览模拟）');return;}var record=state.onlineResources.records[id]||{};record.status='downloaded';record.imported=true;record.installedHashes=resource.gameHashes.slice();record.installedBios=resource.provides.slice();state.onlineResources.records[id]=record;onlineRecordsSave();state.packProgress.status='success';state.packProgress.name='已导入 '+resource.name;render('close-custom-import:');setTimeout(function(){if(state.packProgress&&state.packProgress.kind==='online'){state.busy=false;state.packProgress=null;render();toast('资源包导入完成（预览模拟）');}},1000);}},120);}
function onlineCancelImport(){if(onlineInstallJob){onlineInstallCancel();return;}if(native&&native.cancelGamePackImport&&state.packProgress&&!state.packProgress.status){state.packProgress.cancelling=true;render('cancel-pack:');native.cancelGamePackImport();return;}if(onlineImportTimer){clearInterval(onlineImportTimer);onlineImportTimer=null;}if(state.packProgress&&state.packProgress.kind==='online'){state.packProgress.status='cancelled';state.packProgress.name='已取消资源包导入';state.busy=true;render();setTimeout(function(){state.busy=false;state.packProgress=null;render();},700);}}
function releaseTestCheckResult(versionName,versionCode,url,downloadUrl,fileName,sha256,bytes,currentCode){state.testUpdate={available:Number(versionCode)>Number(currentCode||0),versionName:versionName||'',versionCode:Number(versionCode)||0,url:url||'',downloadUrl:downloadUrl||'',fileName:fileName||'',sha256:sha256||'',bytes:Number(bytes)||0};updateReleaseIndicators();}
var diagnosticSession=null,aboutUnlockCount=0,aboutUnlockAt=0,aboutUnlockSource='';
function aboutDiagnosticKey(key){if(key!=='left'){aboutUnlockCount=0;return false;}return unlockDiagnostics('key');}
function unlockDiagnostics(source){
 if(!state.dialog||state.dialog.kind!=='about')return false;
 var now=Date.now();if(now-aboutUnlockAt>5000||source!==aboutUnlockSource)aboutUnlockCount=0;aboutUnlockAt=now;aboutUnlockSource=source;
 if(++aboutUnlockCount<5)return false;aboutUnlockCount=0;openDiagnostics();return true;
}
function diagnosticsCrash(){try{return native&&native.crashReport?String(native.crashReport()||''):'';}catch(ignore){return '';}}
function openDiagnostics(){
 state.developerMode=true;
 diagnosticSession={device:null,report:ArcadeDiagnostics.collect(window,state,null),crash:diagnosticsCrash()};showDiagnostics();
 if(native&&native.requestDiagnostics)native.requestDiagnostics();
}
function showDiagnostics(){
 var report=diagnosticSession.report,body='<p class="diagnostic-caption">'+esc(report.time.replace('T',' ').replace('Z',' UTC'))+' · '+(native?'安装版设备信息':'浏览器预览，非电视数据')+'</p><div class="diagnostic-columns">'+report.groups.map(function(group){return '<section><h3>'+esc(group.title)+'</h3><dl>'+group.rows.map(function(row){return '<div><dt>'+esc(row[0])+'</dt><dd>'+esc(row[1])+'</dd></div>';}).join('')+'</dl></section>';}).join('')+'</div>'+(diagnosticSession.crash?'<section class="diagnostic-crash"><h3>上次崩溃</h3><pre style="white-space:pre-wrap;margin:0;max-height:220px;overflow:auto;font-size:12px">'+esc(diagnosticSession.crash)+'</pre></section>':'')+'<p class="diagnostic-note">'+esc(report.notice)+(diagnosticSession.device&&diagnosticSession.device.collectionError?' 部分读取失败：'+esc(diagnosticSession.device.collectionError):'')+'</p>';
 var focus=state.dialog&&state.dialog.kind==='diagnostics'?focusedKey():null;
 dialog('开发诊断 · 拍照反馈',body,[{text:'刷新',fn:function(){openDiagnostics();}},{text:'复制全部',fn:function(){showDiagnostics();focusKey('dialog:1');copyDiagnostics();}},{text:'返回',primary:true,fn:about}],2,'diagnostics-modal');state.dialog.kind='diagnostics';state.dialog.onBack=about;if(focus)focusKey(focus);
}
function diagnosticsResult(device){if(!state.dialog||state.dialog.kind!=='diagnostics'||!diagnosticSession)return;diagnosticSession.device=device;diagnosticSession.report=ArcadeDiagnostics.collect(window,state,device);showDiagnostics();}
function diagnosticsCopied(ok){toast(ok?'诊断信息已复制，可粘贴反馈':'复制失败，请拍照反馈');}
function copyDiagnostics(){
 if(!diagnosticSession)return;var text=ArcadeDiagnostics.text(diagnosticSession.report)+(diagnosticSession.crash?'\n\n【上次崩溃】\n'+diagnosticSession.crash:'');
 if(native&&native.copyDiagnostics){native.copyDiagnostics(text);return;}
 if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(function(){diagnosticsCopied(true);},function(){copyDiagnosticsFallback(text);});return;}
 copyDiagnosticsFallback(text);
}
function copyDiagnosticsFallback(text){
 var field=document.createElement('textarea');field.value=text;field.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';document.body.appendChild(field);field.select();var ok=false;try{ok=document.execCommand('copy');}catch(ignore){}document.body.removeChild(field);diagnosticsCopied(ok);focusKey('dialog:1');
}
function syncAboutDirectory(){if(!state.dialog||state.dialog.kind!=='about')return;var node=overlay.querySelector('.about-directory p');if(node)node.textContent=remoteStatus||'尚未同步';}
function about(){aboutUnlockCount=0;diagnosticSession=null;refreshReleaseDownload();state.testUpdate=native&&native.checkTestVersion?null:{available:false};if(state.releaseDownload.status==='ready'&&native&&native.markReleaseDownloadRead){native.markReleaseDownloadRead();state.releaseDownload.unread=false;}dialog('软件与资源说明','<div class="about-layout"><div class="about-qrcode"><div class="about-qrcode-frame"><img src="follow-qrcode.png" alt="关注抖音号 KuGent 二维码"></div><p>关注抖音号：KuGent</p></div><div class="about-copy"><p class="about-product"><strong>童年游戏厅</strong><span>空正定制版</span></p><p class="notice">红白机：电脑使用 JSNES，电视使用 FCEUmm。GBA使用mGBA（MPL-2.0）。街机：电视使用 FB Alpha 2012 / FBNeo，按 ROM 内容匹配核心；各组件保留其独立许可，街机核心含非商业限制。经典游戏和BIOS仅用于本地测试，公开再分发授权尚未确认，公开源码包不含它们和街机内核二进制。</p><p class="notice">电脑预览与APK使用相同本地界面；非 NES 平台预览需另备对应运行组件。实际电视的声音、手柄、性能仍需实测。</p><p class="about-product"><strong>扩展目录</strong></p><div class="about-directory"><p>'+esc(typeof remoteStatus==='string'&&remoteStatus?remoteStatus:'尚未同步')+'</p></div></div></div>'+releaseUpdateBody(),[{text:'返回',primary:true,fn:function(){render();}}]);state.dialog.kind='about';state.dialog.cls='about-modal';overlay.querySelector('.modal').classList.add('about-modal');updateReleaseIndicators();if(state.releaseDownload.status==='ready')focusKey('install-update:');if(native&&native.checkTestVersion)native.checkTestVersion();}
function back(){if(remoteInstallGame&&!state.dialog){dialog('取消当前下载？','<p>取消后需要重新下载，原有游戏和存档会保留。</p>',[{text:'继续下载',fn:function(){render('start:');}},{text:'取消下载',fn:function(){if(native&&native.cancelGamePackImport)native.cancelGamePackImport();render('cancel-remote:');}}],0);return;}if(state.busy||state.initializationFailed)return;if(state.page==='home'&&!state.dialog&&state.morePlatforms){state.morePlatforms=false;state.moreActive=false;render('more-platforms:');return;}if(!state.dialog&&netplayUI.back())return;if(!state.dialog&&lanRemoteUI.back())return;if(!state.dialog&&screenControls&&screenControls.back())return;if(state.dialog&&state.dialog.onBack){var onBack=state.dialog.onBack,onBackFocus=state.dialog.returnFocus;state.dialog=null;onBack();if(!state.dialog||state.dialog.cls!=='resource-confirm-modal')render(onBackFocus);return;}if(!state.dialog&&keyboardSettings&&keyboardSettings.back())return;if(!state.dialog&&inputSettings&&inputSettings.back())return;if(state.page==='organize'&&!state.dialog){if(state.orderMoving){state.orderMoving=false;render('order-move:');}else cancelOrganize();return;}if(state.page==='loading'){if(engine.cancelLoad&&engine.cancelLoad()){gameLoadProgress({message:'正在取消，等待当前内核操作结束…',cancelling:true});return;}launchId++;engine.close();clearInterval(loadTimer);state.gameLoad=null;state.loading=false;state.page='home';state.tab='全部游戏';render('tab:全部游戏');return;}if(state.dialog){var returnFocus=state.dialog.returnFocus;state.dialog=null;render(returnFocus);showPendingUpdate();return;}if(state.page==='playing'){if(state.paused)resume();else pause();}else if(state.page==='slots'){state.page='playing';state.paused=true;render();}else if(state.page==='detail'){var origin=state.returnBrowse;if(state.prefs.layout==='cinema'){var returnGame=state.current?familyId(state.current):'';state.page='home';if(origin&&origin.page==='home'&&origin.tab)state.tab=origin.tab;render(returnGame?'game:'+returnGame:'tab:'+state.tab);}else if(origin){state.page=origin.page;state.tab=origin.tab;state.query=origin.query;state.players=origin.players;state.genre=origin.genre;render(origin.focus);}else{state.page='home';render('tab:'+state.tab);}}else if(state.page==='game-settings'){state.page='detail';render('game-settings:');}else if(state.page==='online-resources'){state.page='settings';state.settingsSection='resources';render('online-resources:');}else if(state.page==='keymap'||state.page==='turbo'||state.page==='padtest'){if(state.capture){state.capture=null;render();return;}state.page='settings';padHeld={1:{},2:{},3:{},4:{}};render();}else if(state.page==='home'){dialog('退出游戏厅？','<p>游戏存档和收藏会保留。</p>',[{text:'退出',fn:function(){if(native)native.finishApp();else toast('可关闭当前浏览器标签页');}},{text:'取消',primary:true,fn:function(){render();}}],1);}else{state.page='home';state.tab='全部游戏';render('tab:全部游戏');}}
 function action(name,arg,key){if(remoteInstallGame&&['cancel-remote','back','dialog'].indexOf(name)<0){toast('正在下载安装，可先取消下载');return;}if(netplayUI.action(name,arg))return;if(lanRemoteUI.action(name,arg))return;if(state.initializationFailed&&name!=='dialog')return;if(libraryActionPending(name)){toast('游戏目录仍在准备，请稍后操作');return;}if(state.busy&&name!=='cancel-pack'&&name!=='close-custom-import'&&name!=='close-import-progress'&&name!=='game-storage')return;if((screenControls&&screenControls.action(name,arg))||(keyboardSettings&&keyboardSettings.action(name,arg))||(inputSettings&&inputSettings.action(name,arg))||padAction(name,arg)||cheatAction(name,arg))return;if(state.page==='loading'&&name!=='back')return;switch(name){case'psp-backup':if(native&&native.openPspBackup)native.openPspBackup();break;case'psp-receiver':if(pspReceiverAvailable())native.openPspReceiver();break;case'psp-cast':if(pspGame(state.current))startPsp(state.current,!!native.pspHasSave(state.current.hash),true);break;case'directory-retry':if(pagedLibrary)pagedLibrary.invalidate();break;case'remote-retry':remoteStatus='正在同步扩展目录…';render();if(remoteDirectory)remoteDirectory.retry();break;case'remote-resync':remoteStatus='正在同步扩展目录…';render('remote-resync:');if(remoteDirectory)remoteDirectory.retry();break;case'scan-import':chooseGameImport();break;case'select-games':selectGameImport();break;case'clear-games':openClearGames();break;case'clear-games-option':if(clearGamePlan&&['keepSaves','keepPrefs','downloads'].indexOf(arg)>=0){clearGamePlan[arg]=!clearGamePlan[arg];showClearGames();focusKey('clear-games-option:'+arg);}break;case'game-storage':openGameStorage();break;case'storage-select':saveGameStorage(Number(arg),!!state.gameStorage.config.preferExternal);break;case'export-game-resources':exportGameResources();break;case'storage-preferred':saveGameStorage(-1,!state.gameStorage.config.preferExternal);break;case'close-custom-import':case'close-import-progress':state.busy=false;state.packProgress=null;render();showPendingUpdate();break;case'cancel-pack':if(state.cancelCheck){state.cancelCheck();state.cancelCheck=null;return;}if(state.packProgress&&state.packProgress.kind==='export'){if(native&&native.cancelResourceExport)native.cancelResourceExport();return;}if(state.packProgress&&state.packProgress.kind==='online'){onlineCancelImport();return;}if(native&&state.packProgress&&!state.packProgress.cancelling){state.packProgress.cancelling=true;render('cancel-pack:');native.cancelGamePackImport();}break;case'dialog':var d=state.dialog,choice=d&&d.buttons[Number(arg)];if(!choice||choice.disabled)return;state.dialog=null;choice.fn();showPendingUpdate();break;case'organize':startOrganize();break;case'order-select':state.orderMoving=false;state.orderSelected=arg;refreshResults('order-cover:');break;case'order-move':if(state.orderSelected){state.orderMoving=true;refreshResults('order:'+state.orderSelected);}break;case'order-shift':moveOrder(state.orderDraft.indexOf(state.orderSelected)+Number(arg),key);break;case'order-top':moveOrder(0,key);break;case'order-bottom':moveOrder(state.orderDraft.length-1,key);break;case'order-cover':customCovers.open(gameBy(state.orderSelected)||(ensureGameIndex().families[state.orderSelected]||[])[0]);break;case'order-reset':resetOrder();break;case'order-save':saveOrder();break;case'order-cancel':cancelOrganize();break;case'browse':var browseDir=Number(arg),browseMoved=scrollBrowse(browseDir);if(browseMoved)requestAnimationFrame(function(){var same=app.querySelector('[data-action="browse"][data-arg="'+browseDir+'"]:not(:disabled)')||app.querySelector('[data-action="browse"][data-arg="'+(-browseDir)+'"]:not(:disabled)');if(same)same.focus();});break;case'browse-filter':setBrowseFilter(arg);break;case'browse-tools':focusKey(state.page==='home'?'tab:'+state.tab:state.page==='search'?'query':'order-save:');break;case'home':state.page='home';state.tab='全部游戏';state.morePlatforms=false;state.moreActive=false;state.dialog=null;browseState.key=null;render('tab:全部游戏');break;case'more-platforms':state.morePlatforms=!state.morePlatforms;state.moreActive=state.morePlatforms;render('more-platforms:');break;case'tab':state.tab=arg;state.moreActive=false;state.morePlatforms=(state.navHidden||[]).indexOf(arg)>=0;state.page='home';browseState.key=null;refreshResults('tab:'+arg,true);break;case'detail':showDetail(arg);break;case'game-settings':state.page='game-settings';render('game-cover:');break;case'game-cover':if(customCovers)customCovers.open(state.current);break;case'game-name-save':var nameInput=document.getElementById('game-name'),nameValue=nameInput?nameInput.value.trim():'';if(!nameValue){toast('请输入游戏名称');return;}if(nameValue.length>60){toast('名称最多 60 个字符');return;}saveOverride(state.current.id,{title:nameValue});state.current=viewGame(state.current);toast('名称已更新');render('game-name-save:');break;case'game-genre':saveOverride(state.current.id,{genre:arg});state.current=viewGame(state.current);render('game-genre:'+arg);break;case'game-players':saveOverride(state.current.id,{players:arg});state.current=viewGame(state.current);render('game-players:'+arg);break;case'game-delete-saves':confirmDeleteSaves();break;case'game-delete':confirmDeleteGame();break;case'versions':chooseVersion();break;case'game-source':showGameSources();break;case'resource-read':if(state.dialog&&state.dialog.openResourceReading)state.dialog.openResourceReading(arg);break;case'search':if(state.page==='playing'){pause();return;}state.page='search';render('query');break;case'settings':if(state.page==='playing'){pause();return;}state.page='settings';state.settingsSection='home';render();break;case'settings-section':state.settingsSection=arg;render(key);if(arg==='member')openMember();if(arg==='backup')SaveSync.quotaRefresh().then(function(q){if(!q)return;state.cloud=state.cloud||{};state.cloud.quota=q;if(state.page==='settings'&&state.settingsSection==='backup'&&!state.dialog)render(focusedKey());});break;case'theme':if(THEME_IDS.indexOf(arg)>=0){state.prefs.theme=arg;state.prefs.layout=arg==='cinema'?'cinema':'grid';applyTheme();persistPrefs();render('theme:'+arg);toast('已切换到'+(THEMES.filter(function(t){return t[0]===arg;})[0]||THEMES[0])[1]+'主题');}break;case'back':back();break;case'cancel-remote':if(native&&native.cancelGamePackImport)native.cancelGamePackImport();if(state.remoteProgress)remoteGameProgress(state.remoteProgress.done,state.remoteProgress.total,'正在取消，请稍候');break;case'start':if(!remoteInstallGame)startGame();break;case'continue':if(!remoteInstallGame)continueGame();break;case'resume':resume();break;case'save-menu':showSlots('save');break;case'load-menu':showSlots('load');break;case'slot':chooseSlot(Number(arg));break;case'cloud-login':cloudLogin();break;case'cloud-entry':cloudEntry();break;case'cloud-retry':cloudRefresh();break;case'cloud-toggle':cloudToggle(arg==='on');break;case'cloud-manage':cloudManage(arg);break;case'cloud-close':cloudClose(arg);break;case'cloud-upgrade':cloudUpgrade();break;case'exit':askExit();break;case'favorite':var favoriteId=familyId(state.current),idx=state.prefs.favorites.indexOf(favoriteId);if(idx<0)state.prefs.favorites.push(favoriteId);else state.prefs.favorites.splice(idx,1);persistPrefs();render('favorite:');break;case'help':help();break;case'controllers':controllers();break;case'volume':state.prefs.volume=Math.max(0,Math.min(100,state.prefs.volume+Number(arg)));engine.setVolume(state.prefs.volume/100);persistPrefs();render(key);break;case'scale':state.prefs.scale=arg;persistPrefs();applyScale();render(key);break;case'type':state.query+=arg;refreshResults(key,true);break;case'delete-char':state.query=state.query.slice(0,-1);refreshResults(key,true);break;case'clear-query':state.query='';refreshResults('query',true);break;case'clear-all':state.query='';state.players=state.genre='全部';refreshResults('query',true);break;case'players':state.players=arg;refreshResults(key,true);break;case'genre':state.genre=arg;refreshResults(key,true);break;case'input':beginTextEdit(document.getElementById('query'));break;case'welcome-done':state.prefs.welcome=true;persistPrefs();state.page='home';render((games.length?'game:'+ArcadeLib.resolveHomeOrder(games,state.prefs.homeOrder)[0]:'settings:'));break;case'auto-backup':viewAutomaticBackup();break;case'export':exportBackup();break;case'export-backup-to':exportBackupTo(Number(arg));break;case'scan-backups':scanBackups();break;case'view-backup':viewBackupFile(Number(arg));break;case'import-backup':chooseBackupFiles();break;case'check-resources':checkResources(games);break;case'check-game':checkResources([state.current]);break;case'import-games':chooseGameImport();break;case'import-pack':importPack();break;case'online-resources':openOnlineResources();break;case'online-refresh':loadOnlineResources(true);break;case'online-download':confirmOnlineDownload(arg,key);break;case'online-dependency':onlineDependency(arg);break;case'online-cancel':onlineCancel(arg);break;case'online-delete':onlineDelete(arg);break;case'online-import':onlineImport(arg);break;case'member-plan':memberState().selected=arg;render('member-plan:'+arg);break;case'member-buy':memberBuy(arg);break;case'member-refresh':openMember();break;case'about':about();break;case'diagnostics-unlock':unlockDiagnostics('title');break;case'download-test-update':if(state.testUpdate)downloadUpdate(state.testUpdate);break;case'download-release-update':if(state.pendingUpdate||state.availableUpdate)downloadUpdate(state.pendingUpdate||state.availableUpdate);break;case'install-update':if(native&&native.installReleaseApk){toast('正在校验安装包并备份存档…');native.installReleaseApk();}break;}}
function detailFocusMove(dir){
 var from=document.activeElement,version=app.querySelector('.version-picker button:not(:disabled)'),first=app.querySelector('.detail-copy .stack button:not(:disabled)')||app.querySelector('.cinema-primary-actions button:not(:disabled)');
 if(!first)return false;
 var source=app.querySelector('.resource-source-summary button'),target=null;
 if(dir==='up'&&from===first)target=source||version;
 if(dir==='up'&&from===source)target=version;
 if(dir==='down'&&from===version)target=source||first;
 if(dir==='down'&&from===source)target=first;
 if(!target)return false;target.focus();keepVisible(target);return true;
}
function orderFocusMove(dir){if(state.page!=='organize'||state.dialog||state.orderMoving||state.packProgress||state.gameLoad)return false;var actions=app.querySelector('.order-actions');if(!actions||!actions.contains(document.activeElement))return false;if(dir==='down'&&state.orderSelected){refreshResults('order:'+state.orderSelected);return true;}if(dir!=='left'&&dir!=='right')return false;var buttons=Array.prototype.slice.call(actions.querySelectorAll('button:not(:disabled)')),index=buttons.indexOf(document.activeElement),next=index+(dir==='left'?-1:1);if(next>=0&&next<buttons.length){buttons[next].focus();keepVisible(buttons[next]);}return true;}
function focusMove(dir){if((state.page==='organize'&&orderFocusMove(dir))||gridMove(dir))return;if(state.page==='detail'&&!state.dialog&&detailFocusMove(dir))return;var scope=(state.dialog||(state.page==='playing'&&state.paused)||state.packProgress||state.gameLoad)?overlay:app;var all=Array.prototype.slice.call(scope.querySelectorAll('button:not(:disabled),input,textarea,[data-cheat-report],[data-resource-reading]')).filter(function(x){return x.getBoundingClientRect().width>0;});if(!all.length)return;var from=document.activeElement;if(all.indexOf(from)<0){all[0].focus();return;}var main=app.querySelector('main'),a=from.getBoundingClientRect();if(main&&main.contains(from)){var viewport=main.getBoundingClientRect();if(a.bottom<=viewport.top||a.top>=viewport.bottom){var visible=all.filter(function(el){var r=el.getBoundingClientRect();return main.contains(el)&&r.top>=viewport.top&&r.bottom<=viewport.bottom;});if(visible.length){var target=visible[dir==='up'?visible.length-1:0];target.focus();keepVisible(target);return;}}}var x=a.left+a.width/2,y=a.top+a.height/2,best=null,score=Infinity;all.forEach(function(el){if(el===from)return;var b=el.getBoundingClientRect(),dx=b.left+b.width/2-x,dy=b.top+b.height/2-y;var main=(dir==='left'?-dx:dir==='right'?dx:dir==='up'?-dy:dy);var cross=(dir==='left'||dir==='right')?Math.abs(dy):Math.abs(dx);if(main<=5)return;var s=main+cross*2.4;if(s<score){score=s;best=el;}});if(best){best.focus();keepVisible(best);}}
var lanRemoteUiMasks={},lanRemoteUiAt=0,lanRemoteBackAt=0;
function lanRemoteInput(mask,device,seat){
 if(!device){lanRemoteUiMasks={};lanRemoteUiAt=0;return;}
 if(state.page==='padtest'){
  var old=lanRemoteUiMasks[device],p=seat||(old&&old.seat);if(!p||!padHeld[p])return;
  var codes=[96,97,109,108,19,20,21,22,99,100,102,103,104,105,106,107],before=old?old.mask:0;
  if(mask)lanRemoteUiMasks[device]={mask:mask,seat:p};else delete lanRemoteUiMasks[device];
  for(var i=0;i<16;i++)if((before^mask)&(1<<i)){var down=!!(mask&(1<<i));if(down)padHeld[p][codes[i]]={raw:codes[i]};else delete padHeld[p][codes[i]];padFeedback(p,device+':'+i,CANON[codes[i]]||'手柄按钮',down);}
  updatePadtest(p,undefined,'手机虚拟手柄');return;
 }
 if(state.page==='playing'&&!state.paused&&!state.dialog){lanRemoteUiMasks={};return;}
 var previous=0,current=0;Object.keys(lanRemoteUiMasks).forEach(function(k){previous|=typeof lanRemoteUiMasks[k]==='number'?lanRemoteUiMasks[k]:0;});
 if(mask)lanRemoteUiMasks[device]=mask;else delete lanRemoteUiMasks[device];
 Object.keys(lanRemoteUiMasks).forEach(function(k){current|=typeof lanRemoteUiMasks[k]==='number'?lanRemoteUiMasks[k]:0;});
 var changed=current&~previous,now=Date.now(),directions=[[4,'up'],[5,'down'],[6,'left'],[7,'right']];
 if(changed&((1<<0)|(1<<3))){lanRemoteUiAt=now;uiKey('confirm');return;}
 if(changed&(1<<1)){lanRemoteUiAt=now;uiKey('back');return;}
 for(var i=0;i<directions.length;i++){var bit=1<<directions[i][0];if((mask&bit)&&((changed&bit)||now-lanRemoteUiAt>=350)){lanRemoteUiAt=now;uiKey(directions[i][1]);return;}}
}
function lanRemoteCommand(command){
 if(command==='menu'){if(state.page==='playing'&&!state.paused&&!state.dialog)pause();}
 else if(command==='back'&&Date.now()-lanRemoteBackAt>=250){lanRemoteBackAt=Date.now();uiKey('back');}
}
function uiKey(key){if(accountKeyboard.navigate(key))return;if(textEditField){if(key==='back')endTextEdit();return;}if(state.dialog&&state.dialog.cls==='update-modal'){var notes=overlay.querySelector('.update-copy');if(notes&&notes.scrollHeight>notes.clientHeight+1){if(document.activeElement===notes){if(key==='up'||key==='down'){if(key==='down'&&notes.scrollTop>=notes.scrollHeight-notes.clientHeight-1)focusKey('dialog:0');else notes.scrollTop+=(key==='up'?-1:1)*notes.clientHeight*.5;return;}if(key==='left'||key==='right'||key==='confirm'){focusKey('dialog:0');return;}}else if(key==='up'){notes.focus();return;}}}if(state.dialog&&document.activeElement&&(document.activeElement.hasAttribute('data-cheat-report')||document.activeElement.hasAttribute('data-resource-reading'))){var report=document.activeElement;if(key==='up'||key==='down'){report.scrollTop+=(key==='up'?-1:1)*report.clientHeight*.6;return;}if(key==='right'||key==='confirm'){focusKey('dialog:0');return;}}if(state.dialog&&state.dialog.kind==='about'&&aboutDiagnosticKey(key))return;if(state.busy){if(state.packProgress){if(packResultKey(key))return;if(key==='back'){if(!state.packProgress.status)action('cancel-pack');else if(state.packProgress.status==='storage-low')action('close-import-progress');else if(state.packProgress.kind==='games'||state.packProgress.kind==='check')action('close-custom-import');}else if(key==='confirm'){var control=overlay.contains(document.activeElement)&&document.activeElement.tagName==='BUTTON'?document.activeElement:overlay.querySelector('button:not(:disabled)');if(control)control.click();}else focusMove(key);}return;}if(key==='back')return back();if(state.page==='organize'&&state.orderMoving&&!state.dialog){if(key==='confirm'){state.orderMoving=false;render('order-move:');return;}var step=key==='left'?-1:key==='right'?1:key==='up'?-orderColumns():key==='down'?orderColumns():0;if(step)moveOrder(state.orderDraft.indexOf(state.orderSelected)+step,'order:'+state.orderSelected);return;}if(key==='confirm'){var el=document.activeElement;if(beginTextEdit(el))return;if(el&&typeof el.click==='function')el.click();return;}focusMove(key);}
function keyEvent(e,down){if(screenControls&&down&&e.isTrusted!==false)screenControls.keyboardSeen();if(!down)browseState.edgeHeld=null;var key=KeyboardInput.normalize(e.key);if(accountKeyboard.key(e,key,down))return;if(e.isComposing||e.keyCode===229)return;if(textEditField){
 if(down&&key==='Escape'){e.preventDefault();endTextEdit();return;}
 var field=textEditField,start=field.selectionStart,end=field.selectionEnd;
 // Keep Chromium from moving out of a field at the boundary of its text.
 var atEdge=start===end&&(key==='ArrowLeft'&&start===0||key==='ArrowRight'&&end===field.value.length);
 var singleLine=field.tagName!=='TEXTAREA'&&(key==='Enter'||key==='ArrowUp'||key==='ArrowDown');
 if(atEdge||singleLine)e.preventDefault();
 return;
}if(keyboardSettings&&keyboardSettings.key(e,down)){e.preventDefault();return;}if(typeof inputSettings!=='undefined'&&inputSettings&&inputSettings.keyboardKey&&inputSettings.keyboardKey(e,down)){e.preventDefault();return;}if(state.page==='padtest'&&!state.dialog&&key!=='Escape'&&key!=='Backspace'){e.preventDefault();var hit=KeyboardInput.find(keyboardSettings.config(),key),last=document.getElementById('keyboard-last');if(last){last.textContent=keyboardSettings.feedback?keyboardSettings.feedback():'键盘：'+KeyboardInput.label(key)+(hit?' → '+hit.player+'P '+HallModel.names[hit.button]:' → 未分配游戏动作');last.title=last.textContent;}if(hit){var held=padHeld[hit.player],token='keyboard:'+key;if(down)held[token]={raw:KeyboardInput.label(key),code:inputCodes[hit.button]};else delete held[token];padFeedback(hit.player,token,'键盘 '+KeyboardInput.label(key)+' · '+(typeof e.androidKeyCode==='number'?'安卓键码 '+e.androidKeyCode:'浏览器 '+(e.code||KeyboardInput.label(key)))+' → '+(CANON[inputCodes[hit.button]]||HallModel.names[hit.button]),down);updatePadtest(hit.player,undefined,'键盘 · '+hit.player+'P');}return;}if(state.page==='playing'&&!state.paused&&!state.dialog){if(key==='Escape'||key==='Backspace'){e.preventDefault();if(down&&!e.repeat)pause();return;}var hit=KeyboardInput.find(keyboardSettings.config(),key);if(hit){e.preventDefault();webInputRouter.input(hit.player,hit.button,down,{},'keyboard:'+key);}return;}if(!down)return;var resultKey={PageUp:'page-up',PageDown:'page-down',Home:'top',End:'bottom'}[key];if(resultKey&&state.packProgress&&state.packProgress.status&&packResultKey(resultKey)){e.preventDefault();return;}if(key==='Home'&&state.page==='detail'&&!state.dialog&&!state.packProgress&&!state.gameLoad&&!state.busy){e.preventDefault();hallShortcut('home',e.repeat);return;}var shortcut=!e.ctrlKey&&!e.altKey&&!e.metaKey?({t:'top',Shift:'next',r:'home'}[key]):null;if(shortcut&&!(document.activeElement&&/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName))&&hallShortcut(shortcut,e.repeat)){e.preventDefault();return;}if((key==='PageDown'||key==='PageUp')&&(state.page==='home'||state.page==='search'||(state.page==='organize'&&!state.orderMoving))&&!state.dialog){e.preventDefault();scrollBrowse(key==='PageDown'?1:-1);return;}var el=document.activeElement;if(el&&el.id==='cheat-input'&&key!=='Escape')return;var isInput=el&&el.tagName==='INPUT';if(isInput&&key!=='Escape'&&key!=='ArrowDown'&&key!=='ArrowUp'&&key!=='Enter')return;var ui={ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right',Enter:'confirm',Escape:'back',Backspace:'back'}[key];if(ui){e.preventDefault();uiKey(ui);}}
function orderTarget(target){while(target&&target!==app){if(target.getAttribute&&target.getAttribute('data-action')==='order-select')return target;target=target.parentNode;}return null;}
app.addEventListener('dragstart',function(e){var el=orderTarget(e.target);if(state.page!=='organize'||state.busy||!el)return;state.dragOrder=el.getAttribute('data-arg');if(e.dataTransfer){e.dataTransfer.setData('text/plain',state.dragOrder);e.dataTransfer.effectAllowed='move';}el.classList.add('dragging');},false);
app.addEventListener('dragover',function(e){if(state.page==='organize'&&state.dragOrder&&orderTarget(e.target)){e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='move';}},false);
app.addEventListener('drop',function(e){var target=orderTarget(e.target),id=state.dragOrder;if(state.page!=='organize'||!id||!target)return;e.preventDefault();state.dragOrder=null;state.orderSelected=id;state.orderMoving=false;moveOrder(state.orderDraft.indexOf(target.getAttribute('data-arg')),'order:'+id);},false);
app.addEventListener('dragend',function(){state.dragOrder=null;var el=app.querySelector('.dragging');if(el)el.classList.remove('dragging');},false);
app.addEventListener('wheel',function(e){if(state.dialog||state.page==='playing')return;var main=app.querySelector('main'),delta=e.deltaY;if(!main||!delta||main.scrollHeight<=main.clientHeight)return;if(e.deltaMode===1)delta*=20;else if(e.deltaMode===2)delta*=main.clientHeight;main.scrollTop+=delta;e.preventDefault();updateBrowse();},false);
window.addEventListener('resize',updateBrowse,false);
window.addEventListener('blur',function(){webInputRouter.release();padHeld={1:{},2:{},3:{},4:{}};if(state.page==='padtest'){for(var p=1;p<=(native?4:2);p++)updatePadtest(p);}});
document.addEventListener('keydown',function(e){keyEvent(e,true);});document.addEventListener('keyup',function(e){keyEvent(e,false);});
document.addEventListener('focusin',function(e){
 var field=e.target;
 if(field.hasAttribute('data-account-keyboard'))lastAccountField=field.id;
 if(field!==textEditField)parkTextField(field);
});
document.addEventListener('focusout',function(e){
 var field=e.target;
 if(field===textEditField)endTextEdit();
 if(field.arcadeMenuFocus){field.arcadeMenuFocus=false;field.readOnly=false;}
});
document.addEventListener('click',function(e){
 var el=e.target;if(beginTextEdit(el))return;
 while(el&&el!==document&&!el.getAttribute('data-action'))el=el.parentNode;
 if(el===document||!el)return;
 var name=el.getAttribute('data-action'),arg=el.getAttribute('data-arg');
 if(name==='screen-keyboard'){
  endTextEdit();
  var field=arg==='account'?document.getElementById(lastAccountField)||document.getElementById('resource-auth-user'):document.getElementById(arg);
  if(editableField(field))accountKeyboard.open(field);
  return;
 }
 action(name,arg,el.getAttribute('data-focus'));
});
overlay.addEventListener('change',function(e){if(state.dialog&&state.dialog.resourceConsentChange)state.dialog.resourceConsentChange(e.target);});
function searchTextChanged(field){
 if(state.query===field.value)return;
 state.query=field.value;
 refreshResults('query',true);
}
document.addEventListener('compositionstart',function(e){if(e.target.id==='query')e.target.arcadeComposing=true;});
document.addEventListener('compositionend',function(e){if(e.target.id==='query'){e.target.arcadeComposing=false;searchTextChanged(e.target);}});
document.addEventListener('input',function(e){
 var field=e.target;
 if(field.hasAttribute('data-account-keyboard'))netplayUI.rememberAuthInput();
 if(field.id==='query'&&!field.arcadeComposing&&!e.isComposing)searchTextChanged(field);
});
document.getElementById('pause-button').onclick=pause;document.getElementById('netplay-voice').onclick=function(){netplayUI.action('netplay-voice');};
document.getElementById('import-files').onchange=function(e){importGames(e.target.files);e.target.value='';};document.getElementById('restore-file').onchange=function(e){if(e.target.files.length)selectedBackupFiles(e.target.files,false);e.target.value='';};document.getElementById('restore-directory').onchange=function(e){if(e.target.files.length)selectedBackupFiles(e.target.files,true);e.target.value='';};
window.addEventListener('resize',function(){if(screenControls)screenControls.clear();applyScale();if(screenControls)screenControls.sync();if(state.page==='screen-controls')render();fitAuthPanel();});window.addEventListener('blur',function(){if(state.page==='playing'&&engine.running)pause();});document.addEventListener('visibilitychange',function(){if(document.hidden&&engine.running)pause();});
window.addEventListener('gamepadconnected',function(e){var configured=(state.prefs.controllers||{}).devices||{},p=configured['web:'+e.gamepad.id]===undefined?e.gamepad.index+1:configured['web:'+e.gamepad.id];if(state.blocked===p)state.blocked=false;if(screenControls)screenControls.devicesChanged();});
window.addEventListener('gamepaddisconnected',function(e){var configured=(state.prefs.controllers||{}).devices||{},p=configured['web:'+e.gamepad.id]===undefined?webPlayers[e.gamepad.index]||0:configured['web:'+e.gamepad.id];if(screenControls){screenControls.devicesChanged();screenControls.clear();}webInputRouter.release();inputSettings.disconnected();delete gamepadState[e.gamepad.index];delete webPlayers[e.gamepad.index];keymapDisconnected(e.gamepad.index);disconnected(p);});
function pollGamepads(){if(native)return;try{var pads=navigator.getGamepads?navigator.getGamepads():[],list=inputSettings.devices(),assigned=inputSettings.assignments(list);for(var i=0;i<pads.length;i++){
 var pad=pads[i];if(!pad)continue;var playing=state.page==='playing'&&!state.paused&&!state.dialog,player=assigned['web:'+pad.id]||0,bits=[],pressed=function(n){return !!(pad.buttons[n]&&pad.buttons[n].pressed);};
 bits[0]=pressed(0);bits[1]=pressed(1);bits[8]=pressed(2);bits[9]=pressed(3);bits[10]=pressed(4);bits[11]=pressed(5);bits[12]=pressed(6);bits[13]=pressed(7);bits[14]=pressed(10);bits[15]=pressed(11);bits[2]=pressed(8);bits[3]=pressed(9);
 webPlayers[i]=player;var cal=(state.prefs.controllers||{}).calibration||{},center=cal[player]&&cal[player].device==='web:'+pad.id?cal[player].center:[],m=inputConfig(player),axes=m.axes||{},x=HallModel.axis(pad.axes[axes[16]===undefined?0:axes[16]]||0,center[axes[16]===undefined?0:axes[16]]||0),y=HallModel.axis(pad.axes[axes[17]===undefined?1:axes[17]]||0,center[axes[17]===undefined?1:axes[17]]||0),old=gamepadState[i]||[];
 if(!playing){var leftX=HallModel.axis(pad.axes[0]||0,center[0]||0),leftY=HallModel.axis(pad.axes[1]||0,center[1]||0),rightX=HallModel.axis(pad.axes[2]||0,center[2]||0),rightY=HallModel.axis(pad.axes[3]||0,center[3]||0);x=Math.abs(leftX)>=Math.abs(rightX)?leftX:rightX;y=Math.abs(leftY)>=Math.abs(rightY)?leftY:rightY;}
 var sensitivity=playing?m.stickSensitivity:'standard';bits[4]=pressed(12)||y<-HallModel.stickThreshold(sensitivity,old[4]);bits[5]=pressed(13)||y>HallModel.stickThreshold(sensitivity,old[5]);bits[6]=pressed(14)||x<-HallModel.stickThreshold(sensitivity,old[6]);bits[7]=pressed(15)||x>HallModel.stickThreshold(sensitivity,old[7]);
 if(!bits[4]&&!bits[5])browseState.edgeHeld=null;var captured=state.page==='keymap'&&!!state.capture;for(var b=0;b<16;b++)if(!!bits[b]!==!!old[b]){var rawButton=[0,1,8,9,12,13,14,15,2,3,4,5,6,7,10,11][b],rawLabel=b>=4&&b<=7&&!pressed(rawButton)?'浏览器摇杆 '+CANON[inputCodes[b]]:'浏览器 Button '+rawButton;if(padHook(inputCodes[b],bits[b],i,false,true,rawLabel,player))captured=true;}
 if(!captured&&player&&playing){for(var b=0;b<16;b++)if(bits[b]!==old[b])webInputRouter.input(player,b,bits[b],m,'gamepad:'+i);if(pressed(16)&&!old[16])pause();}
 else if(!captured&&!playing){var shortcut=pressed(16)&&!old[16]?'home':bits[3]&&!old[3]?'top':bits[2]&&!old[2]?'next':null;if(!shortcut||!hallShortcut(shortcut)){var now=Date.now(),k=bits[4]?'up':bits[5]?'down':bits[6]?'left':bits[7]?'right':bits[0]?'confirm':bits[1]?'back':null,rising=(bits[0]&&!old[0])||(bits[1]&&!old[1]);if(k&&(rising||((bits[4]||bits[5]||bits[6]||bits[7])&&now-lastPadUI>190))){uiKey(k);lastPadUI=now;}}}
 bits[16]=pressed(16);gamepadState[i]=bits;
 }}catch(e){if(window.console)console.warn(e);}requestAnimationFrame(pollGamepads);}

var nativeButtonMap={19:4,20:5,21:6,22:7,96:0,97:1,99:1,100:0,108:3,109:2,102:10,103:11,104:10,105:11};
function nativeKey(code,down,id,isGamepad,repeat){if(textEditField)return;if(!down)browseState.edgeHeld=null;if(padHook(code,down,id,repeat,isGamepad))return;if(isGamepad&&!Object.prototype.hasOwnProperty.call(nativeDevices,id)){var used=Object.keys(nativeDevices).map(function(k){return nativeDevices[k];});nativeDevices[id]=used.indexOf(1)<0?1:used.indexOf(2)<0?2:0;}var player=nativeDevices[id]||1;if(isGamepad&&down&&state.blocked===player)state.blocked=false;
if(state.page==='playing'&&!state.paused&&!state.dialog){if(isGamepad&&nativeDevices[id]===0)return;var mapped=isGamepad?canonical(id,code):code;if(code===82||code===110||(code===4&&mapped===4)){if(down&&!repeat)pause();return;}var b=nativeButtonMap[mapped];if((ArcadeLib.isArcade(state.current)||ArcadeLib.isMd(state.current)||ArcadeLib.isSfc(state.current))&&mapped===99)b=8;if((ArcadeLib.isArcade(state.current)||ArcadeLib.isMd(state.current)||ArcadeLib.isSfc(state.current))&&mapped===100)b=9;if(b!==undefined){var turbo=(state.prefs.turbo||{})[sysKey(state.current)]||[];if(turbo.indexOf(code)>=0&&engine.turboButton)engine.turboButton(player,b,down);else engine.button(player,b,down);}return;}
 if(!down||repeat)return;var mappedCode=isGamepad?canonical(id,code):code;if(mappedCode===3&&state.page==='detail'&&hallShortcut('home'))return;var shortcut=isGamepad&&(mappedCode===110||mappedCode===3)?'home':mappedCode===108?'top':mappedCode===109?'next':null;if(shortcut&&hallShortcut(shortcut))return;var key=mappedCode===19?'up':mappedCode===20?'down':mappedCode===21?'left':mappedCode===22?'right':(mappedCode===23||mappedCode===66||mappedCode===96)?'confirm':(mappedCode===4||mappedCode===97)?'back':null;if(key)uiKey(key);}
var inputSettings=null,keyboardSettings=null,screenControls=null;
var inputCodes=[96,97,109,108,19,20,21,22,99,100,102,103,104,105,106,107];
function inputConfig(player){return inputSettings?(inputSettings.config(state.current).effective[player]||{bindings:{},combos:[],axes:{}}):{};}
var webInputRouter=new HallModel.Router(function(player,button,down){if(engine.nativeActive&&native&&native.keyboardButton){native.keyboardButton(player,button,down);return;}if(!state.current||!ArcadeLib.isExternal(state.current)){if(button===8)button=1;else if(button===9)button=0;}engine.button(player,button,down);});
inputSettings=ControllerSettings({state:state,native:native,store:Store,btn:btn,esc:esc,title:title,render:render,dialog:dialog,toast:toast,canonical:canonical,gameControls:currentGameControls,keyboardStatus:function(){return keyboardSettings.status();},openKeyboard:function(){keyboardSettings.action('kb-open');},error:function(e){errorDialog('设置没有保存',e);},apply:function(){engine.releaseAll();pushInputConfig(state.current);}});
keyboardSettings=KeyboardInput.create({state:state,native:native,store:Store,btn:btn,esc:esc,title:title,names:HallModel.names,render:render,dialog:dialog,toast:toast,error:function(e){errorDialog('键盘设置没有保存',e);},release:function(){webInputRouter.release();engine.releaseAll();},clearTest:function(){padHeld={1:{},2:{},3:{},4:{}};padLast={};}});
engine.onError=function(e){runJournal.failure('游戏运行',e);state.paused=true;dialog('游戏运行已暂停','<p>'+esc(e.message||'当前游戏遇到问题')+'</p><p>已有存档会保留，可以返回大厅。</p>',[{text:'返回游戏厅',primary:true,fn:askExit}]);};
screenControls=ScreenControls.create({state:state,native:native,engine:engine,store:Store,router:webInputRouter,profile:function(){return currentGameControls(1);},assignments:function(ids){return HallModel.assignments(ids,(state.prefs.controllers||{}).devices||{});},btn:btn,esc:esc,title:title,focusedKey:focusedKey,render:render,dialog:dialog,toast:toast,pause:pause,resume:resume});
window.addEventListener('error',function(e){runJournal.failure('界面异常',e.error||e.message);});
window.addEventListener('unhandledrejection',function(e){runJournal.failure('操作异常',e.reason);});
window.Arcade={memberCenterResult:memberCenterResult,memberOrderResult:memberOrderResult,memberPayResult:memberPayResult,memberPaid:memberPaid,memberOrdersResult:function(ok,rows,message){var m=memberState();if(ok){try{m.orders=JSON.parse(rows||'[]')||[];}catch(e){m.orders=[];}}else{m.error=message||'订单读取失败';}if(state.page==='settings'&&state.settingsSection==='member'&&!state.dialog)render(focusedKey());},lanRemoteInput:lanRemoteInput,lanRemoteCommand:lanRemoteCommand,customCoverResult:function(id,ok,value){customCovers.result(id,ok,value);},netplayFrameExecuted:function(token,epoch,nextFrame,error){if(engine.netplayCompleted)engine.netplayCompleted(token,epoch,nextFrame,error);},resourceExportProgress:resourceExportProgress,resourceExportResult:resourceExportResult,gameLaunchReady:function(){runJournal.finish('ready');},gameResourcesCleared:gameResourcesCleared,gameDeleted:function(ok,message){gameDeleted(!!ok,message);},diagnosticsResult:diagnosticsResult,diagnosticsCopied:diagnosticsCopied,screenControlsConfigured:function(id,ok,message){screenControls.configured(id,ok,message);},gameStorageChanged:function(){invalidateInstallations();if(state.page==='settings'&&state.settingsSection==='storage'&&!state.busy)openGameStorage();else hydrateInstallations();},gameStorageResult:gameStorageResult,gameStorageSaved:gameStorageSaved,gameInstallationsResult:gameInstallationsResult,libraryChunk:libraryStore.receive,libraryProgress:libraryStore.progress,gameLoadProgress:gameLoadProgress,cheatScanned:cheatScanned,cheatLibraryResult:cheatLibraryResult,cheatLibraryProgress:cheatLibraryProgress,cheatLibrarySynced:cheatLibrarySynced,onlineResourceIndexResult:onlineResourceIndexResult,keyboardEvent:keyEvent,textInputClosed:function(id){if(id===textEditId&&textEditField){parkTextField(textEditField);textEditField=null;}},keyboardDevicesChanged:function(){screenControls.devicesChanged();webInputRouter.releaseSource('keyboard:');padHeld={1:{},2:{},3:{},4:{}};if(keyboardSettings)keyboardSettings.refresh();if(state.page==='padtest'){for(var p=1;p<=(native?4:2);p++)updatePadtest(p);}},storageError:function(message){toast(String(message||'游戏资源暂不可用').replace(/(?:[a-zA-Z_$][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error):\s*/g,''));},nativeRegister:function(id,player){nativeDevices[id]=player;},nativeKey:nativeKey,nativeDisconnected:function(id,assignedPlayer){screenControls.devicesChanged();if(!assignedPlayer&&!nativeDevices[id])webInputRouter.releaseSource('keyboard:');if(keyboardSettings)keyboardSettings.refresh();if(assignedPlayer)padHeld[assignedPlayer]={};else padHeld[1]={};if(state.page==='padtest'){for(var p=1;p<=(native?4:2);p++)updatePadtest(p);}if(inputSettings)inputSettings.disconnected();var p=assignedPlayer||nativeDevices[id];delete nativeDevices[id];keymapDisconnected(id);if(p&&!engine.nativeActive)disconnected(p);else if(p)toast(p+'P 手柄已断开');},lifecycleResume:function(){netplayUI.session.wake();if(state.page==='detail'&&pspGame(state.current))render();},lifecyclePause:function(){endTextEdit();if(netplayUI.session.active){netplayUI.session.suspend();return;}if(state.page==='playing'&&!state.paused)pause();},restoreImportFocus:restoreImportFocus,resourceCheckResult:resourceCheckResult,customGameProgress:customGameProgress,customGamesResult:customGamesResult,customGameStorageLow:customGameStorageLow,resourcePackScanning:resourcePackScanning,resourcePackFound:resourcePackFound,resourcePackStarted:resourcePackStarted,resourcePackProgress:resourcePackProgress,resourcePackResult:resourcePackResult,resourcePackStorageLow:resourcePackStorageLow,resourcePackCancelled:resourcePackCancelled,onlineResourceDownloadProgress:onlineResourceDownloadProgress,onlineResourceDownloadResult:onlineResourceDownloadResult,onlineResourceImportProgress:onlineResourceImportProgress,onlineResourceImportResult:onlineResourceImportResult,releaseCheckResult:releaseCheckResult,releaseDownloadResult:releaseDownloadResult,releaseDownloadStateResult:releaseDownloadStateResult,releaseInstallResult:releaseInstallResult,releaseTestCheckResult:releaseTestCheckResult,backupPrepared:backupPrepared,backupExportLocationsResult:backupExportLocationsResult,backupScanResult:backupScanResult,backupReadResult:backupReadResult,automaticBackupResult:automaticBackupResult,backupResult:function(ok,message){if(message)return dialog(ok?'备份已导出':'备份没有导出','<p>'+esc(message)+'</p>',[{text:'知道了',primary:true,fn:function(){render('export:');}}]);toast(ok?'备份已导出':'备份没有导出，可重新选择位置');},getState:function(){return {page:state.page,paused:state.paused,frames:engine.frames,game:state.current&&state.current.id,dialog:state.dialog&&state.dialog.title,busy:state.busy,audio:engine.audio&&engine.audio.state,system:engine.kind};},engine:engine,store:Store};
refreshReleaseDownload();if(native&&native.releaseDownloadState){setInterval(function(){if(!document.hidden)refreshReleaseDownload();},1500);window.addEventListener('focus',refreshReleaseDownload);document.addEventListener('visibilitychange',refreshReleaseDownload);}
pagedLibrary=PagedGameLibrary.create({native:native||window.NativeDirectoryPreview,state:state,browse:browseState,lib:ArcadeLib,change:function(preferred,reset){if(['home','search','organize'].indexOf(state.page)>=0&&!state.dialog&&!state.packProgress)refreshResults(preferred||focusedKey(),!!reset);else updateLibraryStatus();},failure:function(e){toast(e.message);}});
window.Arcade.gameDirectoryPrepared=pagedLibrary.complete;
window.Arcade.gameDirectoryResult=pagedLibrary.result;
window.Arcade.gameDirectoryOrder=pagedLibrary.complete;
window.Arcade.gameDirectoryFamily=pagedLibrary.complete;
window.Arcade.arcadeCheatSynced=arcadeCheatSynced;
window.Arcade.arcadeCheatProgress=arcadeCheatProgress;
var remoteStatus='',remoteInstallGame=null,remotePreparing=false;
var remoteDirectory=RemoteGameDirectory.create({model:RemoteCatalogModel,lib:ArcadeLib,store:Store,native:native||window.NativeDirectoryPreview,requireDescriptor:!window.ARCADE_PREVIEW,versionUrl:'https://childhood.kugent.com/upgrade/version.json',url:window.ARCADE_PREVIEW?'remote-game-catalog-preview.json':'https://childhood.kugent.com/games/remote/v2/catalog.json',local:function(){return window.GAME_CATALOG.concat(state.custom);},changed:function(){if(pagedLibrary&&pagedLibrary.supported())pagedLibrary.invalidate();},publish:function(next,index){
 games=next;gameIndex=index;indexedGames=games;indexedLength=games.length;visibleCache=null;artworkCache=Object.create(null);
 indexRemoteCovers(next);
 if(state.current&&state.page!=='playing'&&state.page!=='loading'){var current=index.byHash[state.current.hash]||viewGame(remoteCoverRecord(state.current)||state.current);if(current)state.current=viewGame(current);}
 if(['home','search'].indexOf(state.page)>=0&&!state.dialog&&!state.packProgress)refreshResults(focusedKey());else if(state.page==='detail'&&!state.dialog&&!state.packProgress)render(focusedKey());else updateLibraryStatus();
},status:function(message){remoteStatus=message;updateLibraryStatus();syncAboutDirectory();if(state.page==='settings'&&!state.dialog&&!state.busy)render();}});
var remoteCovers=RemoteGameDirectory.covers({container:app,store:Store,native:native,hash:function(url){return ArcadeLib.sha256(new Uint8Array(Array.prototype.map.call(unescape(encodeURIComponent(url)),function(c){return c.charCodeAt(0);})));}});
function remoteGameProgress(done,total,message){if(!remoteInstallGame)return;state.remoteProgress={done:done,total:total,message:message};var button=app.querySelector('[data-action="start"]');if(button){var percent=total?Math.min(100,Math.floor(done*100/total)):0;button.classList.add('remote-download-button');button.style.backgroundImage='linear-gradient(to right, rgba(255,255,255,.25) '+percent+'%, transparent '+percent+'%)';button.innerHTML='下载中 '+percent+'%<small>'+esc(message||'正在准备资源')+'</small>';}var caption=app.querySelector('[data-remote-stage]');if(caption)caption.textContent=message||'';}
function installRemoteGame(){
 var game=state.current;
 if(!game||state.busy||remoteInstallGame||remotePreparing)return;
 if(!RemoteCatalogModel.requestable(game)){
  toast(RemoteCatalogModel.pending(game)?'该版本资源尚未发布，暂时无法下载；可搜索同名的其他版本':'此游戏尚未提供单独安装资源');return;
 }
 var providerTicket=RemoteCatalogModel.usesProviderTicket(game);
 if(providerTicket&&!netplayUI.session.token&&(native||!window.ARCADE_PREVIEW)){
  netplayUI.authenticate(function(){if(state.current===game){state.page='detail';render('start:');installRemoteGame();}});return;
 }
 var summary=game.title+(game.version?' · '+game.version:'');
 var bytes=providerTicket?game.bytes:game.installBytes;
 if(bytes>0)summary+=' · '+(providerTicket?'游戏文件约 ':'约 ')+OnlineResourceModel.formatBytes(bytes);
 confirmResourceDownload({title:'下载安装这个游戏？',resource:game,summary:summary,confirm:'下载安装',returnFocus:'start:',
  notice:providerTicket?'将同时检查并下载所需配套资源。':'',start:function(){downloadRemoteGame(game);}});
}
function downloadRemoteGame(game){
 if(state.current!==game||state.page!=='detail'||state.busy||remoteInstallGame||remotePreparing)return;
 if(!RemoteCatalogModel.usesProviderTicket(game)){
  if(!native||!native.installRemoteGame){toast('下载安装需在安卓应用中测试');return;}
  remoteInstallGame=game;render('start:');
  native.installRemoteGame(game.hash,JSON.stringify({url:game.installUrl,headers:{},bytes:game.installBytes,sha256:game.installSha256}));return;
 }
 if(!native||!native.installRemotePlan){toast('下载安装需使用支持此功能的安卓应用');return;}
 var session=netplayUI.session;
 if(native.resourceApiBase)session.configure(native.resourceApiBase(),session.token);
 remotePreparing=true;toast('正在准备下载…');
 session.resourcePlan(game).then(function(plan){
  remotePreparing=false;
  if(state.current!==game||state.page!=='detail')return;
  remoteInstallGame=game;state.remoteProgress={done:0,total:plan.totalBytes,message:'正在准备资源'};
  render('start:');remoteGameProgress(0,plan.totalBytes,'正在准备资源');
  native.installRemotePlan(game.hash,JSON.stringify({api:session.base,token:session.token,plan:plan}));
 }).catch(function(error){
  remotePreparing=false;
  var code=error&&error.code||'';
  if(code==='CATALOG_STALE'||code==='RESOURCE_NOT_PUBLISHED')remoteDirectory.start(true);
  if(state.current!==game||state.page!=='detail')return;
  if(code==='SOURCE_NOT_VERIFIED'){game.remoteUnavailable=true;render('start:');toast('该版本资源尚未发布，暂时无法下载；可搜索同名的其他版本');return;}
  if(code==='SOURCE_TEMP_UNAVAILABLE'){toast('资源服务器暂时不可用，请稍后重试');return;}
  toast(error.message||'暂时无法准备下载');
 });
}
function remoteGameInstalled(ok,message){var g=remoteInstallGame;if(!g)return;remoteInstallGame=null;state.remoteProgress=null;state.busy=false;state.packProgress=null;state.dialog=null;
 reloadCustomGames().then(function(){var installed=ensureGameIndex().byHash[g.hash];if(installed){installed.coverThumbUrl=installed.coverThumbUrl||g.coverThumbUrl;installed.coverUrl=installed.coverUrl||g.coverUrl;installed.hasPreview=installed.hasPreview||g.hasPreview;installed.downloadId=installed.downloadId||g.downloadId;installed.players=playersLabel(installed)||g.players;installed.genre=installed.genre||g.genre;}state.current=installed||g;state.page='detail';render('start:');if(ok)toast('安装完成，可以开始游戏');else if(message==='AUTH_REQUIRED'||message==='AUTH_EXPIRED'){netplayUI.session.token='';toast('登录已过期，请重新登录');}else if(message==='SOURCE_NOT_VERIFIED'){if(RemoteCatalogModel.usesProviderTicket(g))g.remoteUnavailable=true;state.page='detail';render('start:');toast('该版本资源尚未发布，暂时无法下载；可搜索同名的其他版本');}else if(message==='SOURCE_TEMP_UNAVAILABLE'){toast('资源服务器暂时不可用，请稍后重试');}else if(message==='CATALOG_STALE'||message==='RESOURCE_NOT_PUBLISHED'){remoteDirectory.start(true);toast('目录有更新，正在刷新，请稍后重试');}else dialog('下载或安装未完成','<p>'+esc(message)+'</p>',[{text:'重试',primary:true,fn:installRemoteGame},{text:'返回',fn:function(){render('start:');}}],1);}).catch(function(e){errorDialog('游戏目录读取失败',e);});
}
window.addEventListener('online',function(){if(!state.libraryLoading)remoteDirectory.start(true);});
window.Arcade.remoteCatalogReady=remoteDirectory.ready;
window.Arcade.remoteCatalogStatus=remoteDirectory.status;
window.Arcade.remoteGameProgress=remoteGameProgress;
window.Arcade.remoteGameInstalled=remoteGameInstalled;
function bootStatus(message){if(window.ArcadeStartup&&window.ArcadeStartup.status)window.ArcadeStartup.status(message);}
function startLibrary(){bootStatus('正在读取自定义封面…');return customCovers.initialize().then(function(){bootStatus('正在读取本地设置…');return Promise.all([Store.get('prefs'),Store.get('resource-download-consent').catch(function(){return '';}),Store.get('browse-filter').catch(function(){return null;})]);}).then(function(values){resourceAgreementRemembered=values[1];if(!browseState.filterChanged&&BROWSE_FILTERS.indexOf(values[2])>=0)state.installed=values[2];return initializePreferences(values[0]);}).then(function(){bootStatus('正在读取游戏覆盖记录…');return Store.get('game-overrides');}).then(function(list){gameOverrides=list&&typeof list==='object'&&!Array.isArray(list)?list:Object.create(null);}).then(function(){engine.setVolume(state.prefs.volume/100);pushInputConfig(null);applyVideo();return new Promise(function(resolve,reject){
 var queue=[],head=0,builtin=0,sourceDone=false,scheduled=false,failed=false;
 function schedule(){if(scheduled||failed)return;scheduled=true;setTimeout(drain,0);}
 function fail(error){if(failed)return;failed=true;reject(error);}
 function drain(){scheduled=false;if(failed)return;try{
  var batch=null,custom=false;if(builtin<window.GAME_CATALOG.length){batch=window.GAME_CATALOG.slice(builtin,builtin+64);builtin+=batch.length;}else if(head<queue.length){batch=queue[head];queue[head++]=null;custom=true;}
  if(batch){var index=ensureGameIndex();Array.prototype.push.apply(games,batch);if(custom)Array.prototype.push.apply(state.custom,batch);ArcadeLib.appendIndex(index,batch);indexedGames=games;indexedLength=games.length;visibleCache=null;}
  var complete=sourceDone&&builtin===window.GAME_CATALOG.length&&head===queue.length;
  if(!state.startupShown&&(games.length>=40||complete)){state.page=state.prefs.welcome?'home':'welcome';render(state.page==='home'?(games.length?'game:'+ArcadeLib.indexedOrder(ensureGameIndex(),state.prefs.homeOrder).order[0]:'settings:'):'welcome-done:');state.startupShown=true;if(state.inputRecoveryMessage)toast(state.inputRecoveryMessage);pollGamepads();checkForUpdates();if(window.ArcadeStartup)window.ArcadeStartup.ready();}
  if(state.startupShown)updateLibraryStatus();else if(window.ArcadeStartup&&window.ArcadeStartup.status)window.ArcadeStartup.status('正在整理游戏列表（已处理 '+games.length+' 个版本）…');
  if(complete){state.libraryLoading=false;Array.prototype.forEach.call(app.querySelectorAll('[data-library-pending]'),function(button){button.disabled=false;button.removeAttribute('data-library-pending');});if(['home','search'].indexOf(state.page)>=0&&!state.dialog)refreshResults(focusedKey());else if(state.page==='detail'&&!state.dialog)render(focusedKey());else updateLibraryStatus();Store.libraryHealthy().catch(function(e){if(window.console)console.warn(e.message);});resolve();return;}
  if(builtin<window.GAME_CATALOG.length||head<queue.length)schedule();
 }catch(e){fail(e);}}
 bootStatus('正在读取本地游戏库…');Store.streamGames(function(batch){if(failed)return;if(batch.length)queue.push(batch);schedule();}).then(function(){sourceDone=true;schedule();},fail);
 });});}
startLibrary().catch(function(e){state.initializationFailed=true;state.page='home';render();dialog('历史数据准备未完成','<p>'+esc(e.message)+'。原数据已保留，可重新启动继续处理。</p>',[{text:'重试',primary:true,fn:function(){location.reload();}},{text:'退出',fn:function(){if(native)native.finishApp();else location.reload();}}]);if(!state.startupShown){pollGamepads();checkForUpdates();}if(window.ArcadeStartup)window.ArcadeStartup.ready();}).then(function(){if(!state.initializationFailed){if(pagedLibrary&&pagedLibrary.supported())pagedLibrary.prepare();}});
// 启动兜底：任何一环（封面索引、设置、本地库）长时间不返回，也不能把应用锁在启动页。
setTimeout(function(){
 if(state.startupShown||state.initializationFailed)return;
 try{
  state.startupShown=true;state.page=state.prefs&&state.prefs.welcome?'home':'welcome';
  try{render(state.page==='home'?(games.length?'game:'+ArcadeLib.indexedOrder(ensureGameIndex(),state.prefs.homeOrder).order[0]:'settings:'):'welcome-done:');}catch(renderError){render();}
  pollGamepads();checkForUpdates();
  if(window.ArcadeStartup&&window.ArcadeStartup.status)window.ArcadeStartup.status('启动超时，已先进入界面，游戏列表仍在后台读取…');
  if(window.ArcadeStartup)window.ArcadeStartup.ready();
  toast('启动较慢，已先进入界面，游戏列表仍在后台读取');
 }catch(e){if(window.console)console.warn('启动兜底失败',e);}
},30000);

function importPack(){chooseGameImport();}
function resourcePackScanning(){state.busy=true;state.packProgress={done:0,total:0,name:'正在扫描设备存储和外接存储，查找资源包…'};render('cancel-pack:');}
function resourcePackFound(total){if(!state.packProgress)return;state.packProgress.name='已找到 '+total+' 个资源包，正在准备导入…';updatePackProgress();}
function resourcePackStarted(total){state.busy=true;state.packProgress={done:0,total:total,name:'正在读取资源包清单…',cancelling:state.packProgress&&state.packProgress.cancelling};updatePackProgress();}
function resourcePackProgress(done,total,name){state.packProgress={done:done,total:total,name:name,cancelling:state.packProgress&&state.packProgress.cancelling};updatePackProgress();}
function resourcePackResult(ok,message){reloadCustomGames().then(function(){render();}).catch(function(e){toast(e.message);});var progress=state.packProgress||{};state.busy=true;progress.kind='pack';progress.status=String(message||'').indexOf('部分完成')===0?'partial':ok?'success':'failure';progress.name=message||(ok?'导入成功':'导入失败');if(ok&&progress.total)progress.done=progress.total;state.packProgress=progress;render();if(ok&&progress.status==='success')setTimeout(function(){state.busy=false;state.packProgress=null;render();toast(message||'游戏资源包导入成功');},1200);}
function resourcePackStorageLow(completed,failed,pending,message){reloadCustomGames().then(function(){render();}).catch(function(e){toast(e.message);});var progress=state.packProgress||{};state.busy=true;progress.status='storage-low';progress.completed=completed||0;progress.failed=failed||0;progress.pending=pending||0;progress.name=message||'应用数据目录可用空间不足，导入已暂停';state.packProgress=progress;render();}
function resourcePackCancelled(){reloadCustomGames().then(function(){render();}).catch(function(e){toast(e.message);});if(!state.packProgress){state.busy=false;return;}state.packProgress.status='cancelled';state.packProgress.cancelling=false;state.packProgress.name='已取消导入';state.busy=true;render();setTimeout(function(){state.busy=false;state.packProgress=null;render();},800);}
window.__dbg={state:state,render:render,action:action,netplay:netplayUI};}());
