(function(){
  'use strict';
  var Base=window.ArcadeEngine,bridge=window.NativeArcade,ID='fceumm-native-81ebd3e72d96';
  // 由内核上报真实分辨率的平台（NES 固定 256×240，走旧路径）。
  var GEOMETRY_KINDS=['arcade','gbc','wsc','pce','sms','gg','sg1k','tg','a2600','a7800','vb','ps1'];
  function result(raw){var r=JSON.parse(raw);if(r.error)throw new Error(r.error);return r;}
  function NativeEngine(canvas){
    if(!bridge||!bridge.nativeNesAvailable||!bridge.nativeNesAvailable())return new Base(canvas);
    this.canvas=canvas;this.legacy=null;this.binary=null;this.game=null;this.hash=null;this.engineId=ID;this.volume=.7;this.gameSpeed=1;this.kind='nes';this.active=false;this.onError=null;this.healthTimer=null;
    var self=this;
    Object.defineProperty(this,'nativeActive',{get:function(){return self.active&&!self.legacy;}});
    Object.defineProperty(this,'frames',{get:function(){return self.legacy?self.legacy.frames:self.stats().frames||0;}});
    Object.defineProperty(this,'running',{get:function(){return self.legacy?self.legacy.running:!!self.stats().running;}});
    Object.defineProperty(this,'audio',{get:function(){if(self.legacy)return self.legacy.audio;return self.active?{state:self.stats().running?'running':'suspended'}:null;}});
    Object.defineProperty(this,'audioError',{get:function(){return self.legacy?(self.legacy.audioError||'旧版进度正以兼容模式运行；从头开始可使用流畅模式。'):null;}});
    Object.defineProperty(this,'nes',{get:function(){return self.legacy?self.legacy.nes:null;}});
    Object.defineProperty(this,'rom',{get:function(){return self.binary;}});
    window.addEventListener('resize',function(){if(self.active&&!self.legacy)self.syncBounds();});
  }
  NativeEngine.prototype.stats=function(){return bridge&&bridge.nativeNesStats?JSON.parse(bridge.nativeNesStats()):{};};
  NativeEngine.prototype.displayGeometry=function(){if(!this.active||this.legacy||GEOMETRY_KINDS.indexOf(this.kind)<0)return null;var s=this.stats();return s.videoWidth>0&&s.videoHeight>0?{width:s.videoWidth,height:s.videoHeight}:null;};
  NativeEngine.prototype.ensureAudio=function(){if(this.legacy)this.legacy.ensureAudio();};
  NativeEngine.prototype.load=function(binary,hash,game,multitap){
    this.close();this.binary=binary;this.hash=hash;this.game=game;this.kind=ArcadeLib.isCartridge&&ArcadeLib.isCartridge(game)?game.system:ArcadeLib.isSfc(game)?'sfc':ArcadeLib.isMd(game)?'md':ArcadeLib.isHandheld(game)?'gba':ArcadeLib.isArcade(game)?'arcade':'nes';
    var self=this;
    if(multitap&&(this.kind!=='sfc'||!bridge.nativeGameStartAsync))throw new Error('本地四人模式不可用');
    function ready(loaded){self.engineId=loaded.engine||ID;self.multitap=self.engineId.indexOf('snes9x2005multitap-native-')===0;self.active=true;self.firstFramePending=true;self.firstFrameAt=0;self.lastGeometry=null;self.setVolume(self.volume);self.healthTimer=setInterval(function(){
      if(!self.active||self.legacy)return;
      try{var s=self.stats();if(s.error)throw new Error(s.error);
        if(GEOMETRY_KINDS.indexOf(self.kind)>=0&&s.videoWidth>0&&s.videoHeight>0){var geometry=s.videoWidth+'x'+s.videoHeight;if(geometry!==self.lastGeometry){self.lastGeometry=geometry;if(self.onGeometryChanged)self.onGeometryChanged();}}
        if(self.firstFramePending&&s.running){
          if(s.drawFrames>0&&s.presentedFrames>0){self.firstFramePending=false;if(window.Arcade&&window.Arcade.gameLaunchReady)window.Arcade.gameLaunchReady();}
          else if(self.firstFrameAt&&Date.now()-self.firstFrameAt>30000)throw new Error('等待游戏画面超时，可返回重试并通过关于页面反馈诊断信息');
        }
      }catch(e){clearInterval(self.healthTimer);self.healthTimer=null;self.firstFramePending=false;self.pause();if(self.onError)self.onError(e);}
    },1000);}
    if(this.kind==='nes'&&bridge.nativeNesStartAsync||this.kind!=='nes'&&bridge.nativeGameStartAsync){
      var system=this.kind==='sfc'&&typeof multitap==='boolean'?(multitap?'sfc-multitap':'sfc-dual'):this.kind;
      result(this.kind==='nes'?bridge.nativeNesStartAsync(btoa(binary),hash):bridge.nativeGameStartAsync(system,game.path.split('/').pop(),hash));this.pendingLoad=true;this.cancellingLoad=false;
      return new Promise(function(resolve,reject){
        function poll(){
          try{
            var status=JSON.parse(bridge.nativeGameLoadState());
            if(window.Arcade&&window.Arcade.gameLoadProgress)window.Arcade.gameLoadProgress({message:self.cancellingLoad?'正在取消，等待当前内核操作结束…':status.message,cancelling:self.cancellingLoad});
            if(status.status==='loading'){setTimeout(poll,150);return;}
            self.pendingLoad=false;
            if(status.status==='cancelled'||self.cancellingLoad){bridge.nativeNesClose();var cancelled=new Error('已取消游戏加载');cancelled.cancelled=true;reject(cancelled);return;}
            if(status.status!=='ready')throw new Error(status.error||'游戏未能完成加载');
            ready(status);resolve();
          }catch(e){self.pendingLoad=false;reject(e);}
        }
        setTimeout(poll,50);
      });
    }
    var loaded=this.kind==='sfc'?result(bridge.nativeSfcStart(game.path.split('/').pop(),hash)):this.kind==='md'?result(bridge.nativeMdStart(game.path.split('/').pop(),hash)):this.kind==='gba'?result(bridge.nativeGbaStart(game.path.split('/').pop(),hash)):this.kind==='arcade'?result(bridge.nativeArcadeStart(game.path.split('/').pop(),hash)):result(bridge.nativeNesStart(btoa(binary),hash));ready(loaded);return Promise.resolve();
  };
  NativeEngine.prototype.cancelLoad=function(){if(!this.pendingLoad)return false;this.cancellingLoad=true;bridge.nativeGameCancelLoad();return true;};
  NativeEngine.prototype.syncBounds=function(){var r=this.canvas.getBoundingClientRect();bridge.nativeNesBounds(r.left,r.top,r.width,r.height,innerWidth,innerHeight);};
  NativeEngine.prototype.applyScale=function(mode){var self=this;if(this.legacy)return this.legacy.applyScale(mode);requestAnimationFrame(function(){self.syncBounds();});};
  NativeEngine.prototype.resume=function(){if(this.legacy)return this.legacy.resume();if(this.active){if(this.firstFramePending)this.firstFrameAt=Date.now();document.documentElement.classList.add('native-running');this.syncBounds();bridge.nativeNesResume();}};
  NativeEngine.prototype.pause=function(){this.firstFrameAt=0;if(this.legacy)return this.legacy.pause();bridge.nativeNesPause();if(['gba','md','sfc','gbc','wsc','pce','sms','gg','sg1k','tg','a2600','a7800','vb'].indexOf(this.kind)>=0){var health=this.stats();if(health.error&&window.Arcade&&window.Arcade.storageError)window.Arcade.storageError(health.error);}document.documentElement.classList.remove('native-running');};
  NativeEngine.prototype.releaseAll=function(){if(this.legacy)return this.legacy.releaseAll();bridge.nativeNesRelease();};
  NativeEngine.prototype.button=function(player,button,down){if(this.legacy)return this.legacy.button(player,button,down);if(this.active)bridge.nativeNesButton(player,button,!!down);};
  NativeEngine.prototype.snapshot=function(){return this.legacy?this.legacy.snapshot():result(bridge.nativeNesSnapshot());};
  NativeEngine.prototype.restore=function(save){
    var self=this;if(!save||save.schema!==1||save.hash!==this.hash||!save.state)throw new Error('存档与当前游戏版本不匹配');
    if(save.engine==='jsnes-2.1.0'&&this.kind==='nes'){
      // Retain old progress with its original interpreter; never relabel its state.
      if(this.legacy)return this.legacy.restore(save);
      var legacy=new Base(this.canvas);legacy.ensureAudio();return legacy.load(this.binary,this.hash,this.game).then(function(){try{legacy.restore(save);}catch(e){legacy.close();throw e;}bridge.nativeNesClose();self.legacy=legacy;self.legacy.setVolume(self.volume);self.legacy.setGameSpeed(self.gameSpeed);self.legacy.onError=function(e){if(self.onError)self.onError(e);};});
    }
    if(save.engine!==this.engineId||save.state.format!=='libretro-base64'||typeof save.state.data!=='string'||save.state.bytes<1||save.state.bytes>8*1024*1024||save.state.bytes%1!==0||save.frames<0||typeof save.frames!=='number'||!isFinite(save.frames)||save.frames%1!==0||save.state.data.length>Math.ceil(save.state.bytes/3)*4+16)throw new Error('存档与当前游戏版本不匹配');
    var raw;try{raw=atob(save.state.data);}catch(e){throw new Error('存档校验失败，当前进度已保留');}var bytes=new Uint8Array(raw.length);for(var i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    if(bytes.length!==save.state.bytes||ArcadeLib.sha256(bytes)!==save.state.sha256)throw new Error('存档校验失败，当前进度已保留');
    if(this.legacy)throw new Error('请从游戏详情重新打开，再读取此进度；当前进度已保留');
    result(bridge.nativeNesRestore(JSON.stringify(save)));
  };
  NativeEngine.prototype.thumbnail=function(){return this.legacy?this.legacy.thumbnail():bridge.nativeNesImage();};
  NativeEngine.prototype.canSetGameSpeed=function(){return this.legacy?this.legacy.canSetGameSpeed():this.active&&!!bridge.nativeNesGameSpeed;};
  NativeEngine.prototype.setGameSpeed=function(speed){
    if(!this.canSetGameSpeed())return false;
    var applied=this.legacy?this.legacy.setGameSpeed(speed):bridge.nativeNesGameSpeed(speed);
    if(applied)this.gameSpeed=speed;
    return applied;
  };
  NativeEngine.prototype.setVolume=function(value){this.volume=value;if(this.legacy)this.legacy.setVolume(value);else bridge.nativeNesVolume(value);};
  NativeEngine.prototype.close=function(){if(this.pendingLoad){this.cancelLoad();return;}this.gameSpeed=1;if(this.healthTimer){clearInterval(this.healthTimer);this.healthTimer=null;}if(this.legacy){var audio=this.legacy.audio;this.legacy.close();if(audio&&audio.state!=='closed')audio.close().catch(function(){});this.legacy=null;}bridge.nativeNesClose();if(['gba','md','sfc','gbc','wsc','pce','sms','gg','sg1k','tg','a2600','a7800','vb'].indexOf(this.kind)>=0){var health=this.stats();if(health.error&&window.Arcade&&window.Arcade.storageError)window.Arcade.storageError(health.error);}document.documentElement.classList.remove('native-running');this.active=false;};
  NativeEngine.PreviewEngine=Base;
  window.ArcadeEngine=NativeEngine;
}());
