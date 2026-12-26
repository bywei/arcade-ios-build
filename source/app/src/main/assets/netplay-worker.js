'use strict';
importScripts('vendor/pako.min.js','library.js','netplay-snapshot.js');
onmessage=function(event){try{var value=event.data.kind==='encode'?NetplaySnapshot.encode(event.data.value):NetplaySnapshot.decode(event.data.value,event.data.sha256);postMessage({value:value});}catch(error){postMessage({error:error.message});}};
