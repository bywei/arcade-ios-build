(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.NetplayVoice=factory();}(this,function(){
 'use strict';
 function encode(value){var sample=Math.max(-32768,Math.min(32767,Math.round(value*32767))),sign=sample<0?128:0;if(sign)sample=-sample;sample=Math.min(32635,sample)+132;var exponent=7;for(var bit=16384;exponent>0&&!(sample&bit);bit>>=1)exponent--;return (~(sign|(exponent<<4)|((sample>>(exponent+3))&15)))&255;}
 function decode(value){value=(~value)&255;var sample=(((value&15)<<3)+132)<<((value>>4)&7);sample-=132;return (value&128?-sample:sample)/32768;}
 function Voice(send){this.send=send;this.enabled=false;this.muted=false;this.generation=0;this.sequence=0;this.context=null;this.stream=null;this.node=null;this.times={};}
 function stopStream(stream){if(!stream)return;var tracks=stream.getTracks?stream.getTracks():stream.getAudioTracks?stream.getAudioTracks():[];for(var i=0;i<tracks.length;i++){tracks[i].enabled=false;if(tracks[i].stop)tracks[i].stop();}if(stream.stop)stream.stop();}
 Voice.prototype.start=function(){var self=this,generation=++this.generation;var media=typeof navigator!=='undefined'&&navigator.mediaDevices;
  var capture=media&&media.getUserMedia?media.getUserMedia.bind(media):function(constraints){return new Promise(function(resolve,reject){var old=navigator.getUserMedia||navigator.webkitGetUserMedia;if(!old)return reject(Error('当前设备或浏览器不支持麦克风语音'));old.call(navigator,constraints,resolve,reject);});};
  return capture({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false}).then(function(stream){
   if(generation!==self.generation){stopStream(stream);throw Error('已取消语音');}
   self.stream=stream;var Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)throw Error('当前设备不支持语音播放');self.context=new Audio();self.enabled=true;self.sequence=0;self.muted=false;self.times={};
   var source=self.context.createMediaStreamSource(stream),node=self.context.createScriptProcessor(1024,1,1),silent=self.context.createGain();silent.gain.value=0;source.connect(node);node.connect(silent);silent.connect(self.context.destination);self.node=node;self.source=source;self.silent=silent;
   var sum=0,count=0,phase=0,packet=new Uint8Array(160),offset=0;
   node.onaudioprocess=function(event){if(!self.enabled||self.muted)return;var input=event.inputBuffer.getChannelData(0);for(var i=0;i<input.length;i++){sum+=input[i];count++;phase+=8000;if(phase>=self.context.sampleRate){phase-=self.context.sampleRate;packet[offset++]=encode(sum/count);sum=0;count=0;if(offset===160){var data='';for(var j=0;j<160;j++)data+=String.fromCharCode(packet[j]);self.send({type:'VOICE',sequence:++self.sequence,data:btoa(data)});offset=0;}}}};
   if(self.context.state==='suspended')return self.context.resume();
  }).catch(function(error){if(generation===self.generation)self.stop();throw error;});
 };
 Voice.prototype.receive=function(packet){if(!this.enabled||!this.context||typeof packet.data!=='string'||packet.data.length!==216)return;var raw;try{raw=atob(packet.data);}catch(ignore){return;}if(raw.length!==160)return;var buffer=this.context.createBuffer(1,160,8000),samples=buffer.getChannelData(0);for(var i=0;i<160;i++)samples[i]=decode(raw.charCodeAt(i));var source=this.context.createBufferSource();source.buffer=buffer;source.connect(this.context.destination);var now=this.context.currentTime,at=Math.max(now+.02,this.times[packet.memberId]||0);if(at>now+.2)at=now+.02;this.times[packet.memberId]=at+.02;source.start(at);};
 Voice.prototype.mute=function(){this.muted=!this.muted;if(this.stream)this.stream.getAudioTracks().forEach(function(track){track.enabled=!this.muted;},this);return this.muted;};
 Voice.prototype.stop=function(){this.generation++;this.enabled=false;stopStream(this.stream);if(this.node){this.node.onaudioprocess=null;this.node.disconnect();}if(this.source)this.source.disconnect();if(this.silent)this.silent.disconnect();if(this.context&&this.context.close)this.context.close().catch(function(){});else if(this.context&&this.context.suspend)this.context.suspend().catch(function(){});this.stream=this.context=this.node=this.source=this.silent=null;this.times={};};
 Voice.encode=encode;Voice.decode=decode;return Voice;
}));
