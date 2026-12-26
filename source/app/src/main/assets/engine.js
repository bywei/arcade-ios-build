(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./vendor/jsnes.min.js'));else root.ArcadeEngine=factory(root.jsnes);}(this,function(jsnes){
  'use strict';
  function Engine(canvas){
    this.canvas=canvas;this.ctx=canvas.getContext('2d',{alpha:false});this.image=this.ctx.createImageData(256,240);this.running=false;this.gameSpeed=1;this.frames=0;this.volume=0.7;this.last=0;this.credit=0;this.rom=null;this.hash=null;this.audio=null;this.audioError=null;this.onError=null;this.turboKeys=[];this.turboRate=0;this.turboHeld=[{},{}];this.pressed=[{},{}];this.buddyOn=false;this.buddyFire=true;this.buddyJoin=false;this.p1History=[];this.p2HumanUntil=0;
    this.batteryDirty=false;this.batteryQueue=Promise.resolve();this.batteryError=null;
    this.samples=new Float32Array(32768);this.read=0;this.write=0;this.buffered=0;this.mask=32767;this.audioHalfPending=false;
    var self=this;this.tick=function(now){
      if(!self.running||self.netplayMode)return;
      try{var elapsed=Math.min(100,Math.max(0,now-self.last));self.last=now;self.credit+=elapsed*self.gameSpeed;var count=0;
        while(self.credit>=1000/60&&count<5){self.applyTurbo();self.applyBuddy();self.nes.frame();self.frames++;if(self.frames%300===0)self.saveBattery();self.credit-=1000/60;count++;}
        self.raf=requestAnimationFrame(self.tick);
      }catch(e){self.pause();if(self.onError)self.onError(e);}
    };
  }
  Engine.prototype.ensureAudio=function(){
    if(this.audio){if(this.audio.state==='suspended')this.audio.resume().catch(function(){});return;}
    var AC=window.AudioContext||window.webkitAudioContext;if(!AC){this.audioError='当前设备不支持游戏声音';return;}
    try{var self=this;this.audio=new AC();this.node=this.audio.createScriptProcessor(1024,0,2);this.gain=this.audio.createGain();this.gain.gain.value=this.volume;this.node.connect(this.gain);this.gain.connect(this.audio.destination);
      this.node.onaudioprocess=function(e){var l=e.outputBuffer.getChannelData(0),r=e.outputBuffer.getChannelData(1);for(var i=0;i<l.length;i++){if(self.running&&self.buffered>=2){l[i]=self.samples[self.read];self.read=(self.read+1)&self.mask;r[i]=self.samples[self.read];self.read=(self.read+1)&self.mask;self.buffered-=2;}else{l[i]=0;r[i]=0;}}};
      if(this.audio.state==='suspended')this.audio.resume().catch(function(){});
    }catch(e){this.audioError='声音初始化失败，可继续无声游玩';}
  };
  Engine.prototype.load=function(binary,hash){
    this.pause();this.gameSpeed=1;this.rom=binary;this.hash=hash;this.frames=0;this.batteryDirty=false;this.batteryError=null;var self=this;
    this.nes=new jsnes.NES({onBatteryRamWrite:function(){self.batteryDirty=true;},sampleRate:this.audio?this.audio.sampleRate:44100,onFrame:function(frame){if(self.netplayCatching&&self.frames%10!==0)return;var d=self.image.data;for(var i=0;i<61440;i++){var c=frame[i],p=i*4;d[p]=c&255;d[p+1]=(c>>8)&255;d[p+2]=(c>>16)&255;d[p+3]=255;}self.ctx.putImageData(self.image,0,0);},onAudioSample:function(l,r){self.queueAudio(l,r);}});
    this.nes.loadROM(binary);this.releaseAll();var nes=this.nes;
    return this.batteryQueue.then(function(){return window.Arcade.store.get('battery:'+hash);}).then(function(record){
      if(self.nes!==nes||self.hash!==hash)throw new Error('已取消游戏加载');
      if(record){var bytes=ArcadeLib.validateBattery(record,hash,'jsnes-2.1.0');if(bytes.length!==8192)throw new Error('NES 游戏内存档大小不匹配');for(var i=0;i<bytes.length;i++)nes.cpu.mem[0x6000+i]=bytes[i];}
      nes.frame();self.frames=1;self.batteryDirty=false;
    });
  };
  Engine.prototype.queueAudio=function(left,right){
    if(this.netplayCatching)return;
    if(this.gameSpeed===2){
      if(!this.audioHalfPending){this.audioLeft=left;this.audioRight=right;this.audioHalfPending=true;return;}
      left=(this.audioLeft+left)/2;right=(this.audioRight+right)/2;this.audioHalfPending=false;
    }
    if(this.buffered>30000)return;
    this.samples[this.write]=left;this.write=(this.write+1)&this.mask;
    this.samples[this.write]=right;this.write=(this.write+1)&this.mask;this.buffered+=2;
  };
  Engine.prototype.saveBattery=function(){
    if(this.netplayMode||!this.nes||!this.nes.rom.batteryRam||!this.batteryDirty)return this.batteryQueue;
    var bytes=new Uint8Array(8192),raw='',self=this,hash=this.hash;for(var i=0;i<bytes.length;i++){bytes[i]=this.nes.cpu.mem[0x6000+i]&255;raw+=String.fromCharCode(bytes[i]);}
    var record={schema:1,format:'nes-sram-base64',engine:'jsnes-2.1.0',hash:hash,bytes:bytes.length,sha256:ArcadeLib.sha256(bytes),data:btoa(raw)};this.batteryDirty=false;
    this.batteryQueue=this.batteryQueue.then(function(){return window.Arcade.store.set('battery:'+hash,record);}).then(function(){self.batteryError=null;},function(error){self.batteryError=error;if(self.hash===hash)self.batteryDirty=true;if(window.Arcade.storageError)window.Arcade.storageError('游戏内存档保存失败：'+error.message);});return this.batteryQueue;
  };
  Engine.prototype.flushBatterySaves=function(){var self=this;return this.saveBattery().then(function(){if(self.batteryError)throw self.batteryError;});};
  Engine.prototype.resume=function(){if(!this.nes||this.running)return;this.ensureAudio();this.running=true;this.credit=0;this.last=performance.now();if(!this.netplayMode)this.raf=requestAnimationFrame(this.tick);};
  Engine.prototype.pause=function(){this.saveBattery();this.running=false;if(this.raf)cancelAnimationFrame(this.raf);this.releaseAll();this.read=this.write=this.buffered=0;this.audioHalfPending=false;};
  Engine.prototype.releaseAll=function(){if(this.nes)for(var p=1;p<=2;p++)for(var b=0;b<8;b++)this.nes.buttonUp(p,b);this.turboHeld=[{},{}];this.pressed=[{},{}];this.p1History=[];};
  Engine.prototype.setInputConfig=function(config){config=config||{};this.turboRate=Math.max(0,Math.min(3,Number(config.rate)||0));var keys=config.turbo||[];this.turboKeys=[];for(var i=0;i<keys.length;i++){var raw=Number(keys[i]),button=raw===96?0:raw===97?1:raw===99?1:raw===100?0:raw===102||raw===104?2:raw===103||raw===105?3:raw; if(button>=0&&button<8&&this.turboKeys.indexOf(button)<0)this.turboKeys.push(button);}};
  Engine.prototype.turboButton=function(player,button,down){if(!this.running||!this.nes)return;if(this.turboKeys.indexOf(button)<0){this.button(player,button,down);return;}var slot=this.turboHeld[player-1]||(this.turboHeld[player-1]={});if(down){slot[button]=true;this.pressed[player-1][button]=true;}else{delete slot[button];delete this.pressed[player-1][button];this.nes.buttonUp(player,button);}};
  Engine.prototype.applyTurbo=function(){if(!this.nes||!this.turboRate)return;var half=this.turboRate===3?3:this.turboRate===2?2:1,on=((this.frames/half)&1)===0;for(var p=0;p<2;p++)Object.keys(this.turboHeld[p]).forEach(function(key){var button=Number(key);if(on)this.nes.buttonDown(p+1,button);else this.nes.buttonUp(p+1,button);},this);};
  Engine.prototype.setBuddy=function(on,fire,join){this.buddyOn=!!on;this.buddyFire=fire!==false;this.buddyJoin=!!join;this.p1History=[];this.p2HumanUntil=0;};
  Engine.prototype.applyBuddy=function(){if(!this.nes||!this.buddyOn)return;var p1=[];for(var b=0;b<8;b++)p1[b]=!!this.pressed[0][b]||!!this.turboHeld[0][b];this.p1History.push(p1);if(this.p1History.length>10)this.p1History.shift();var human=Object.keys(this.pressed[1]).length>0||Object.keys(this.turboHeld[1]).length>0;if(human)this.p2HumanUntil=this.frames+600;if(this.frames<this.p2HumanUntil)return;var delayed=this.p1History.length>8?this.p1History[0]:[];for(var b=0;b<8;b++){var pressed=!!delayed[b]&&b!==2&&b!==3;if(this.buddyFire&&b===1&&((this.frames/3)&1)===0)pressed=true;if(pressed)this.nes.buttonDown(2,b);else this.nes.buttonUp(2,b);}};
  Engine.prototype.button=function(player,button,down){if(this.turboKeys.indexOf(button)>=0){this.turboButton(player,button,down);return;}if(this.running&&this.nes){if(down)this.pressed[player-1][button]=true;else delete this.pressed[player-1][button];this.nes[down?'buttonDown':'buttonUp'](player,button);if(player===2&&down)this.p2HumanUntil=this.frames+600;}};
  Engine.prototype.setCheats=function(codes){this.cheats=Array.isArray(codes)?codes.slice(0,200):[];if(this.nes&&typeof this.nes.setCheats==='function')this.nes.setCheats(this.cheats);};
  Engine.prototype.snapshot=function(){if(!this.nes)throw new Error('没有正在运行的游戏');var state=this.nes.toJSON();delete state.romData;return {schema:1,engine:'jsnes-2.1.0',hash:this.hash,frames:this.frames,state:state};};
  Engine.prototype.restore=function(save){if(!save||save.schema!==1||save.engine!=='jsnes-2.1.0'||save.hash!==this.hash||!save.state)throw new Error('存档与当前游戏版本不匹配');var previous=this.snapshot();
    try{save.state.romData=this.rom;this.nes.fromJSON(save.state);delete save.state.romData;this.frames=save.frames||0;this.releaseAll();this.read=this.write=this.buffered=0;}
    catch(e){previous.state.romData=this.rom;this.nes.loadROM(this.rom);this.nes.fromJSON(previous.state);this.releaseAll();throw new Error('存档无法读取，当前进度已保留');}
  };
  Engine.prototype.setGameSpeed=function(speed){
    if(this.running||this.netplayMode||(speed!==1&&speed!==2))return false;
    this.gameSpeed=speed;this.credit=0;this.read=this.write=this.buffered=0;this.audioHalfPending=false;return true;
  };
  Engine.prototype.setVolume=function(v){this.volume=Math.max(0,Math.min(1,v));if(this.gain)this.gain.gain.value=this.volume;};
  Engine.prototype.thumbnail=function(){return this.canvas.toDataURL('image/png');};
  return Engine;
}));
