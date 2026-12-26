(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.CheatCodes=factory();}(this,function(){
 'use strict';
 var MAX_ENTRIES=2000,MAX_CODE=4096,MAX_ACTIVE=256;
 function normalize(code,system){
  code=String(code||'').replace(/\r\n?/g,'\n').replace(/[＋➕]\uFE0F?/g,'+').replace(/[：]/g,':').replace(/[－−]/g,'-').trim().toUpperCase();
  if(!code)throw Error('请先输入代码');
  if(code.length>MAX_CODE)throw Error('每组代码最多 '+MAX_CODE+' 个字符，请按功能分组');
  var tokens=code.split(/[+\s]+/),lines=[],i,token,value;
  if(tokens.some(function(t){return !t;}))throw Error('代码开头或结尾不能是加号');
  if(system==='gba'){
   for(i=0;i<tokens.length;i++){
    token=tokens[i];
    if(/^[0-9A-F]{12}$/.test(token)||/^[0-9A-F]{16}$/.test(token)){lines.push(token.slice(0,8)+' '+token.slice(8));continue;}
    if(!/^[0-9A-F]{8}$/.test(token))throw Error('GBA 每行需为 8 位代码、空格、2、4 或 8 位数值；请检查占位符与缺失字符');
    value=tokens[++i];if(!/^(?:[0-9A-F]{2}|[0-9A-F]{4}|[0-9A-F]{8})$/.test(value||''))throw Error('GBA 代码后缺少 2、4 或 8 位数值');
    lines.push(token+' '+value);
   }
  }else{
   tokens.forEach(function(t){
    if(system==='nes'){
     if(!/^(?:[APZLGITYEOXUKSVN]{6}|[APZLGITYEOXUKSVN]{8}|[0-9A-F]{8}|[0-9A-F]{4}:[0-9A-F]{2}|[0-9A-F]{4}\?[0-9A-F]{2}:[0-9A-F]{2})$/.test(t))throw Error('NES 需完整 Game Genie、PAR 或地址码；含 XX、?? 的占位码需先填写');
    }else if(system==='sfc'){
     if(/^[0-9A-F]{6}:[0-9A-F]{2}$/.test(t))t=t.replace(':','');
     if(!/^(?:[0-9A-F]{8}|[0-9A-F]{4}-[0-9A-F]{4})$/.test(t))throw Error('SFC 需 8 位 PAR 或 XXXX-XXXX 代码；请检查占位符和码制');
    }else if(system==='md'){
     if(/^[0-9A-F]{10}$/.test(t))t=t.slice(0,6)+':'+t.slice(6);
     if(!/^(?:[0-9A-F]{6}:(?:[0-9A-F]{2}|[0-9A-F]{4})|[ABCDEFGHJKLMNPRSTVWXYZ0-9]{4}-[ABCDEFGHJKLMNPRSTVWXYZ0-9]{4})$/.test(t))throw Error('MD 需 Game Genie 或 6 位地址:数值；请检查占位符与缺失字符');
    }else throw Error('当前平台暂不支持金手指');
    lines.push(t);
   });
  }
  if(lines.length>MAX_ACTIVE)throw Error('每组代码最多 '+MAX_ACTIVE+' 行');
  return {code:lines.join('\n'),lines:lines};
 }
 function compile(entries,system){
  if(!Array.isArray(entries)||entries.length>MAX_ENTRIES)throw Error('金手指列表最多 '+MAX_ENTRIES+' 条');
  var codes=[];
  entries.forEach(function(c){if(!c.on)return;var parsed=normalize(c.code,system);codes=codes.concat(parsed.lines);});
  if(codes.length>MAX_ACTIVE)throw Error('同时开启的代码合计最多 '+MAX_ACTIVE+' 行，请先关闭部分条目');
  // mGBA requires dependent lines to remain in order in its shared cheat set.
  return system==='gba'&&codes.length?[codes.join('+')]:codes;
 }
 function parse(text,system){
  var rows={},entries=[],rejected=[];
  String(text).replace(/^\uFEFF/,'').split(/\r?\n/).forEach(function(line){
   var m=line.match(/^\s*cheat(\d+)_(\w+)\s*=\s*(.*?)\s*$/i);if(!m)return;
   var value=m[3];if(value.charAt(0)==='"'&&value.charAt(value.length-1)==='"')value=value.slice(1,-1).replace(/\\"/g,'"').replace(/\\\\/g,'\\');
   var row=rows[m[1]]||(rows[m[1]]={});row[m[2].toLowerCase()]=value;
  });
  Object.keys(rows).sort(function(a,b){return Number(a)-Number(b);}).forEach(function(index){
   var row=rows[index],desc=(row.desc||('代码 '+(Number(index)+1))).slice(0,500);
   try{
    if(row.handler!==undefined&&row.handler!=='0')throw Error('暂不支持前端内存处理类代码，请使用核心代码');
    var result=normalize(row.code,system);
    entries.push({desc:desc,code:result.code,on:false});
   }catch(e){rejected.push({index:index,desc:desc,reason:e.message});}
  });
  if(!Object.keys(rows).length)rejected.push({desc:'文件',reason:'没有识别到 RetroArch 格式的金手指条目'});
  return {entries:entries,rejected:rejected};
 }
 return {normalize:normalize,compile:compile,parse:parse,MAX_ENTRIES:MAX_ENTRIES,MAX_CODE:MAX_CODE,MAX_ACTIVE:MAX_ACTIVE};
}));
