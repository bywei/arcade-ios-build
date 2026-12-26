(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.ArcadeDiagnostics=factory();}(this,function(){
 'use strict';
 var missing='未读取',preview='仅安装版可读取';
 function color(value){return String(value||missing).replace(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/g,function(all,r,g,b){return '#'+[r,g,b].map(function(n){return ('0'+Number(n).toString(16)).slice(-2);}).join('');});}
 function journal(win){
  var data={launch:null,errors:[]},storage=null;
  try{storage=win.localStorage;var saved=storage&&JSON.parse(storage.getItem('arcade-runtime')||'null');if(saved&&Array.isArray(saved.errors)){data.errors=saved.errors.slice(-10);if(saved.launch&&typeof saved.launch==='object')data.launch=saved.launch;}}catch(ignored){}
  function text(v,max){return String(v||'').slice(0,max);}
  function write(){try{if(storage)storage.setItem('arcade-runtime',JSON.stringify(data));}catch(ignored){}}
  function stage(value){if(!data.launch||data.launch.stage===value)return;data.launch.stage=text(value,160);data.launch.elapsed=Math.max(0,Date.now()-data.launch.at);write();}
  return {
   begin:function(game){data.launch={at:Date.now(),game:text(game.id,100),title:text(game.title,100),version:text(game.version,100),stage:'检查资源',status:'loading',elapsed:0};write();},
   stage:stage,
   finish:function(status){if(!data.launch)return;data.launch.status=status;if(status==='ready'||status==='cancelled')stage(status==='ready'?'画面帧已输出':'已取消加载');write();},
   failure:function(kind,error){if(data.launch&&data.launch.status==='loading')data.launch.status='failed';data.errors.push({at:Date.now(),kind:text(kind,30),message:text(error&&error.message||error,350),game:data.launch&&data.launch.title||'大厅',stage:data.launch&&data.launch.stage||''});data.errors=data.errors.slice(-10);write();},
   snapshot:function(){return JSON.parse(JSON.stringify(data));}
  };
 }
 function collect(win,state,device){
  var doc=win.document,info=device||{},installed=!!win.NativeArcade,unknown=installed?missing:preview,ua=win.navigator.userAgent||'',chrome=ua.match(/(?:Chrome|Chromium)\/([\d.]+)/),prefs=state.prefs||{};
  function style(selector,prop){var el=doc.querySelector(selector);return el?color(win.getComputedStyle(el).getPropertyValue(prop)):'无此元素';}
  function media(query){return win.matchMedia?win.matchMedia(query).matches?'是':'否':'不支持检测';}
  function supports(prop,value){return win.CSS&&win.CSS.supports?win.CSS.supports(prop,value)?'支持':'不支持':'无法检测';}
  // 封面区高度塌陷与图片加载失败在截图上都表现为"没有封面"，这里把两者分开记录。
  function cover(){var box=doc.querySelector('.cinema-card .game-cover')||doc.querySelector('.cartridge .game-cover');if(!box)return '当前页无卡片';var img=box.querySelector&&box.querySelector('img');try{return '容器 '+Math.round(box.getBoundingClientRect().height)+'px / 图片 '+(img?Math.round(img.getBoundingClientRect().height)+'px · '+(img.naturalWidth||0)+'×'+(img.naturalHeight||0)+(img.complete?'':' 未完成'):'无图片元素');}catch(e){return '无法测量';}}
  function theme(){var el=doc.documentElement;return el&&el.getAttribute&&el.getAttribute('data-theme')||'(未设置)';}
  // 方向键错位通常是换行列数算错：这里直接数第一行有几张卡，和导航实际使用的判定一致。
  function grid(){var box;try{box=doc.querySelector('.cinema-grid');}catch(e){return '无法测量';}if(!box||!box.querySelectorAll)return '当前页无网格';var cards=box.querySelectorAll('.cinema-card');if(!cards||!cards.length)return '无卡片';var cols=cards.length;try{for(var i=1;i<cards.length;i++){if(cards[i].offsetTop>cards[0].offsetTop+5){cols=i;break;}}}catch(e){return '无法测量';}return '列 '+cols+' / 卡片 '+cards.length+' / 容器 '+Math.round(box.getBoundingClientRect().width)+'px';}
  var rootStyle=win.getComputedStyle(doc.documentElement),devices=info.inputs||[],runtime=info.runtime||{},game=state.current,history=journal(win).snapshot(),last=history.launch,recent=history.errors[history.errors.length-1];
  var launchStage=last&&last.stage||'';if(last&&last.status==='loading'&&info.nativeLaunchAt>=last.at)launchStage=info.nativeLaunchStage||launchStage;
  var bootLines=String(info.bootLog||'').split('\n').filter(function(v){return v.replace(/\s+/g,'').length>0;}).slice(-6),crashLines=String(info.lastCrash||'').split('\n').filter(function(v){return v.replace(/\s+/g,'').length>0;}).slice(0,6);
  var bootRows=bootLines.length?bootLines.map(function(v,i){return [i===0?'启动记录':'',v];}):[['启动记录',installed?missing:'仅安装版可读取']];
  var crashRows=crashLines.length?crashLines.map(function(v,i){return [i===0?'上次崩溃':'',v];}):[['上次崩溃','未记录']];
  var security=info.security||{},securityRows;
  if(!info.security)securityRows=[['安装包校验',installed?missing:'仅安装版可读取']];
  else securityRows=[['安装包签名',security.signature||unknown],['前端资源',security.assets||unknown],
   ['调试状态',(security.debugger||unknown)+' / 跟踪：'+(security.tracer||unknown)],
   ['功能限制',security.restricted?'已限制联机账号与云端能力':'未限制']];
  if(info.manifestSignatures){securityRows.push(['目录签名',info.manifestSignatures['remote-catalog']||'本次未请求（保留本地目录）']);securityRows.push(['金手指签名',info.manifestSignatures['cheat-index']||'本次未同步']);}
  var groups=[{title:'系统与版本',rows:[
   ['运行环境',installed?'安卓安装版':'浏览器预览（非电视数据）'],
   ['应用版本',info.version||state.releaseDownload&&state.releaseDownload.current||unknown],
   ['品牌 / 型号',info.device||unknown],['安卓 / API',info.android||unknown],['系统固件',info.firmware||unknown],
   ['网页组件',info.webview||unknown],['Chromium',chrome?chrome[1]:'未识别，请复制完整信息'],
   ['架构 / 内存',info.hardware||unknown],['内部存储',info.storage||unknown]
  ]},{title:'启动记录',rows:bootRows.concat(crashRows)},{title:'安全校验',rows:securityRows},{title:'屏幕与配色',rows:[
   ['物理屏幕',info.screen||unknown],['页面尺寸',win.innerWidth+' × '+win.innerHeight+' · DPR '+win.devicePixelRatio],
   ['系统深色',info.night||unknown],['网页深色偏好',media('(prefers-color-scheme: dark)')+'（检测值）'],
   ['辅助显示',info.accessibility||unknown],['网页改色配置',info.darkening||unknown],
   ['样式能力','变量 '+supports('--arcade-test','1')+' / 网格 '+supports('display','grid')+' / 缩放 '+supports('font-size','clamp(12px,2vw,24px)')+' / 比例 '+supports('aspect-ratio','4/3')],
   ['当前主题',theme()],
   ['主题变量',color(rootStyle.getPropertyValue('--paper').trim())+' / '+color(rootStyle.getPropertyValue('--yellow').trim())+' / '+color(rootStyle.getPropertyValue('--red').trim())],
   ['实际背景','根 '+style('html','background-color')+' / 页面 '+style('body','background-color')+' / 卡片 '+style('.cartridge','background-color')],
   ['实际文字','标题 '+style('header','color')+' / 导航 '+style('nav button','color')+' / 名称 '+style('.cartridge .label','color')],
   ['封面渲染',cover()],
   ['影院网格',grid()]
  ]},{title:'输入与运行',rows:[
   ['输入设备',devices.length?devices.map(function(d){return d.name+' ['+d.type+']';}).join('；'):installed?info.inputs?'未检测到实体设备':missing:'仅安装版可完整读取'],
   ['页面状态',state.page+' / '+(state.paused?'已暂停':'未暂停')+' / '+doc.visibilityState],
   ['当前游戏',game?game.title||game.id:'未选择'],['画面 / 声音',(prefs.scale||'original')+' / '+(prefs.video||'hd')+' / 音量 '+(prefs.volume===undefined?'未知':prefs.volume)],
   ['原生显示',(info.rendering||unknown)+(info.rootBackground?' / 底层 '+info.rootBackground:'')],['透明状态',doc.documentElement.classList.contains('native-running')?'native-running 存在':'大厅背景模式'],
   ['游戏核心',runtime.engine||'未启动或未读取'],['游戏画面',runtime.videoWidth?runtime.videoWidth+' × '+runtime.videoHeight+' / 旋转 '+runtime.videoRotation:'未启动或未读取'],
   ['安装授权',info.install||unknown],['最近启动',last?last.title+' · '+launchStage+(last.status==='loading'?'（未记录完成）':last.status==='failed'?'（未完成）':''):'未记录'],
   ['运行 / 最近异常',runtime.error||(recent?recent.kind+'：'+recent.message:'当前未报告（不代表历史无错误）')]
  ]}];
  return {time:new Date(Date.now()+8*3600000).toISOString().slice(0,19).replace('T',' ')+' 北京时间',groups:groups,userAgent:ua,device:info,history:history,notice:'仅本机读取；长内容请复制全部。厂商护眼、强制改色需手动确认；页面计算颜色不代表最终显示颜色。'};
 }
 function text(report){return '童年游戏厅 · 诊断信息\n采集时间：'+report.time+'\n'+report.groups.map(function(g){return '\n'+g.title+'\n'+g.rows.map(function(r){return r[0]+'：'+r[1];}).join('\n');}).join('\n')+'\n\n完整浏览器标识：'+report.userAgent+'\n原始设备信息：'+JSON.stringify(report.device)+'\n最近操作记录：'+JSON.stringify(report.history)+'\n说明：'+report.notice;}
 return {journal:journal,collect:collect,text:text};
}));
