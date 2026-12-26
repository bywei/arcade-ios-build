(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./vendor/pako.min.js'),require('./library.js'));else root.NetplaySnapshot=factory(root.pako,root.ArcadeLib);}(this,function(pako,lib){
 'use strict';
 var MAX=8*1024*1024,MAX_TEXT=16*1024*1024;
 function encode(value){var text=JSON.stringify(value);if(text.length>MAX_TEXT)throw Error('联机进度过大');var data=pako.gzip(text);if(data.length>MAX)throw Error('联机进度压缩后过大');return {data:data,sha256:lib.sha256(data)};}
 function decode(data,sha){data=new Uint8Array(data);if(data.length>MAX||lib.sha256(data)!==sha)throw Error('联机进度下载不完整或校验失败');var chunks=[],size=0,inflate=new pako.Inflate({to:'string'});inflate.onData=function(chunk){size+=chunk.length;if(size>MAX_TEXT)throw Error('联机进度解压后过大');chunks.push(chunk);};inflate.push(data,true);if(inflate.err)throw Error('联机进度压缩格式无效');var value=JSON.parse(chunks.join(''));if(!value||value.schema!==1||!value.state||!/^[a-f0-9]{64}$/.test(value.hash)||typeof value.engine!=='string'||typeof value.frames!=='number'||value.frames<0||value.frames%1)throw Error('联机进度格式无效');return value;}
 function run(kind,value,sha){
  var worker=null,timer=null,settled=false,rejectWork;
  function cleanup(){clearTimeout(timer);if(worker){worker.terminate();worker=null;}}
  var promise=new Promise(function(resolve,reject){
   rejectWork=reject;
   function finish(error,result){if(settled)return;settled=true;cleanup();if(error)reject(error);else resolve(result);}
   if(typeof Worker!=='undefined'){
    try{worker=new Worker('netplay-worker.js');}catch(ignore){}
    if(worker){timer=setTimeout(function(){finish(Error('联机进度处理超时'));},30000);worker.onmessage=function(event){finish(event.data.error?Error(event.data.error):null,event.data.value);};worker.onerror=function(){finish(Error('联机进度处理失败'));};try{worker.postMessage({kind:kind,value:value,sha256:sha});}catch(error){finish(error);}return;}
   }
   timer=setTimeout(function(){try{finish(null,kind==='encode'?encode(value):decode(value,sha));}catch(error){finish(error);}},0);
  });
  promise.abort=function(){if(settled)return;settled=true;cleanup();rejectWork(Error('已取消联机进度处理'));};return promise;
 }
 return {encode:encode,decode:decode,run:run};
}));
