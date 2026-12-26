(function(root){
 'use strict';
 var Engine=root.ArcadeEngine,bridge=root.NativeArcade;
 function checked(raw){var value=JSON.parse(raw);if(value.error)throw Error(value.error);return value;}
 var taskQueue=Promise.resolve(),taskGeneration=0;
 function task(kind,value){var born=taskGeneration;taskQueue=taskQueue.catch(function(){}).then(function(){if(kind!=='finish'&&born!==taskGeneration)throw Error('已取消联机操作');checked(bridge.nativeNetplayTask(kind,value?JSON.stringify(value):''));return new Promise(function(resolve,reject){var started=Date.now();function poll(){try{var status=JSON.parse(bridge.nativeNetplayTaskState());if(status.status==='ready')return resolve(status.value);if(status.status==='error')throw Error(status.error);if(Date.now()-started>60000)throw Error('联机操作超时');setTimeout(poll,20);}catch(error){reject(error);}}poll();});});return taskQueue;}
 function nes(engine){if(engine.legacy)throw Error('旧进度兼容模式不能联机，请从头打开游戏');var value=engine.nesEngine||engine;if((engine.kind||'nes')!=='nes'||!value.nes)throw Error('此电脑预览缺少该游戏的逐帧组件，请使用安卓安装版');return value;}
 var prototypes=[Engine.prototype];if(Engine.PreviewEngine)prototypes.push(Engine.PreviewEngine.prototype);
 prototypes.forEach(function(prototype){
 prototype.netplayPrepare=function(){
  var self=this;if(this.nativeActive)return task('prepare');
  var core=nes(this);core.pause();core.setGameSpeed(1);if(!this.netplayOriginal)this.netplayOriginal=core.snapshot();core.netplayMode=true;core.setCheats([]);
  this.netplayInputs=[0,0];this.netplayTurbo=[0,0];this.netplayStep=0;
  return Promise.resolve({engine:'jsnes-2.1.0',gameHash:core.hash,fps:60,inputMapping:[8,0,2,3,4,5,6,7],fingerprint:root.ArcadeLib.sha256(new Uint8Array(Array.prototype.map.call(core.hash+'|jsnes-2.1.0|netplay-1|'+core.nes.papu.sampleRate+'|cheats-off',function(c){return c.charCodeAt(0);})))});
 };
 prototype.netplaySnapshot=function(){return this.nativeActive?task('snapshot'):Promise.resolve(nes(this).snapshot());};
 prototype.netplayRestore=function(save){if(this.nativeActive)return task('restore',save);var core=nes(this);core.pause();core.restore(save);return Promise.resolve();};
 prototype.netplayBegin=function(epoch,frame){this.netplayEpoch=epoch;this.netplayStep=frame;this.netplayStamp=(this.netplayStamp||0)+1;this.netplayInputs=[0,0];this.netplayTurbo=[0,0];if(this.nativeActive)checked(bridge.nativeNetplayBegin(epoch,frame,this.netplayStamp));else{var core=nes(this);core.releaseAll();core.netplayMode=true;}return Promise.resolve();};
 prototype.netplayFrame=function(message){
  var self=this;this.netplayCatchup(!!message.catchup);if(message.epoch!==this.netplayEpoch||message.frame!==this.netplayStep)return Promise.reject(Error('联机游戏帧顺序不一致'));
  if(this.nativeActive){return new Promise(function(resolve,reject){var waiting={epoch:message.epoch,frame:message.frame,stamp:self.netplayStamp,resolve:resolve,reject:reject};waiting.timer=setTimeout(function(){if(self.netplayWaiting===waiting){self.netplayWaiting=null;reject(Error('等待游戏执行超时'));}},10000);self.netplayWaiting=waiting;try{checked(bridge.nativeNetplayOffer(message.epoch,message.frame,message.masks[0],message.masks[1]));}catch(error){clearTimeout(waiting.timer);self.netplayWaiting=null;reject(error);}});}
  var core=nes(this),mapping=[8,0,2,3,4,5,6,7];for(var seat=0;seat<2;seat++)for(var button=0;button<8;button++)core.nes[(message.masks[seat]&(1<<mapping[button]))?'buttonDown':'buttonUp'](seat+1,button);core.nes.frame();core.frames++;this.netplayStep++;return Promise.resolve();
 };
 prototype.netplayCompleted=function(stamp,epoch,nextFrame,error){var waiting=this.netplayWaiting;if(!waiting||waiting.stamp!==stamp||waiting.epoch!==epoch)return;if(error||nextFrame>waiting.frame){clearTimeout(waiting.timer);this.netplayWaiting=null;if(error)waiting.reject(Error(error));else{this.netplayStep=nextFrame;waiting.resolve();}}};
 prototype.netplayCancelWaiting=function(){if(this.netplayWaiting){clearTimeout(this.netplayWaiting.timer);this.netplayWaiting.reject(Error('联机会话已关闭'));this.netplayWaiting=null;}this.netplayStamp=(this.netplayStamp||0)+1;};
 prototype.netplayCatchup=function(enabled){if(this.netplayCatching===!!enabled)return;this.netplayCatching=!!enabled;if(this.nativeActive){if(bridge.nativeNetplayCatchup)bridge.nativeNetplayCatchup(!!enabled);}else{var core=this.nesEngine||this;core.netplayCatching=!!enabled;}};
 prototype.netplayInput=function(frame){if(this.nativeActive)return bridge.nativeNetplayInput(frame);var mask=this.netplayInputs?(this.netplayInputs[0]|this.netplayInputs[1]):0,held=this.netplayTurbo?(this.netplayTurbo[0]|this.netplayTurbo[1]):0,rate=(this.nesEngine||this).turboRate||0,half=rate===3?3:rate===2?2:1;if(rate&&Math.floor(frame/half)%2===0)mask|=held;return mask;};
 prototype.netplayCancelPreparation=function(){taskGeneration++;if(this.nativeActive&&bridge.nativeNetplayCancelTask)bridge.nativeNetplayCancelTask();};
 prototype.netplayFinish=function(){this.netplayCatchup(false);this.netplayCancelWaiting();var self=this;if(this.nativeActive){var current=checked(bridge.nativeNetplayStatus());return current.active?task('finish'):Promise.resolve();}var core=nes(this);core.pause();if(this.netplayOriginal)core.restore(this.netplayOriginal);this.netplayOriginal=null;core.netplayMode=false;return Promise.resolve();};
 var originalButton=prototype.button,originalRelease=prototype.releaseAll,originalClose=prototype.close;
 prototype.button=function(player,button,down){if(this.netplayOriginal){if(player<1||player>2||button<0||button>7)return;var mask=1<<[8,0,2,3,4,5,6,7][button],slot=((this.nesEngine||this).turboKeys||[]).indexOf(button)>=0?this.netplayTurbo:this.netplayInputs,index=player-1;slot[index]=down?slot[index]|mask:slot[index]&~mask;return;}return originalButton.call(this,player,button,down);};
 prototype.releaseAll=function(){if(this.netplayInputs)this.netplayInputs=[0,0];if(this.netplayTurbo)this.netplayTurbo=[0,0];return originalRelease.call(this);};
 prototype.close=function(){this.netplayCatchup(false);this.netplayCancelWaiting();var core=this.nesEngine||this;if(this.netplayOriginal&&core.nes){core.pause();core.restore(this.netplayOriginal);core.batteryDirty=false;this.netplayOriginal=null;}core.netplayMode=false;return originalClose.call(this);};
 });
}(typeof window!=='undefined'?window:globalThis));
