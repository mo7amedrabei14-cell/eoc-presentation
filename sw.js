/* EOC Command Deck — durable, version-checked offline package. */
const CACHE_PREFIX = "eoc-presentation-";
const CACHE_NAME = CACHE_PREFIX + "__EOC_CACHE_VERSION__";
const CACHE_VERSION = CACHE_NAME.slice(CACHE_PREFIX.length);
const OFFLINE_SCOPE = new URL(self.registration.scope);
const READY_MARKER = "offline-ready.json";

function send(port,payload){
  try{port?.postMessage(payload);}catch(_error){}
}

function isInsideScope(url){
  return url.origin===OFFLINE_SCOPE.origin && url.pathname.startsWith(OFFLINE_SCOPE.pathname);
}

function mimeLooksWrong(url,response){
  const path=new URL(url).pathname.toLowerCase();
  const media=/\.(?:png|jpe?g|webp|gif|svg|avif|ico|mp4|webm|mov|m4v|ogv|m3u8|mpd|ts|m4s|mp3|wav|ogg|m4a|aac|vtt|srt)$/.test(path);
  const type=response.headers.get("content-type")||"";
  return media && /text\/html/i.test(type);
}

function packagePaths(manifest){
  return [
    "./",
    "./index.html",
    "./eoc-command-deck.html",
    "./offline-assets.json",
    "./sw.js",
    ...manifest.assets
  ];
}

function packageUrls(manifest){
  const urls=[];
  const seen=new Set();
  for(const path of packagePaths(manifest)){
    const url=new URL(path.replace(/^\.\//,""),OFFLINE_SCOPE);
    if(!isInsideScope(url)) throw new Error("ملف خارج مجلد العرض: "+path);
    if(!seen.has(url.href)){
      seen.add(url.href);
      urls.push({url:url.href,path});
    }
  }
  return urls;
}

async function inspectOfflineVersion(version){
  const name=CACHE_PREFIX+version;
  const names=await caches.keys();
  if(!names.includes(name)){
    return {type:"status",version,complete:false,total:0,cached:0,missing:["offline cache"],reason:"cache-not-found"};
  }

  const cache=await caches.open(name);
  const manifestUrl=new URL("offline-assets.json",OFFLINE_SCOPE).href;
  const manifestResponse=await cache.match(manifestUrl);
  if(!manifestResponse){
    return {type:"status",version,complete:false,total:0,cached:0,missing:["offline-assets.json"],reason:"manifest-not-cached"};
  }

  let manifest;
  try{manifest=await manifestResponse.json();}
  catch(_error){
    return {type:"status",version,complete:false,total:0,cached:0,missing:["valid offline-assets.json"],reason:"manifest-invalid"};
  }

  if(!manifest || manifest.version!==version || !Array.isArray(manifest.assets)){
    return {type:"status",version,complete:false,total:0,cached:0,missing:["matching package manifest"],reason:"manifest-version-mismatch"};
  }

  const urls=packageUrls(manifest);
  const missing=[];
  let cached=0;
  for(const item of urls){
    const response=await cache.match(item.url,{ignoreSearch:true});
    if(response && response.ok && response.type!=="opaque" && !mimeLooksWrong(item.url,response)) cached++;
    else missing.push(item.path);
  }

  const complete=missing.length===0;
  if(complete){
    // This marker is a durable commit record. The full file-by-file check above
    // remains authoritative, so a stale marker can never hide an evicted file.
    const markerUrl=new URL(READY_MARKER,OFFLINE_SCOPE).href;
    try{
      await cache.put(markerUrl,new Response(JSON.stringify({
        version,
        total:urls.length,
        verifiedAt:new Date().toISOString()
      }),{headers:{"Content-Type":"application/json; charset=utf-8"}}));
    }catch(_error){}
  }

  return {
    type:"status",
    version,
    complete,
    total:urls.length,
    cached,
    missing,
    reason:complete?"complete":"files-missing"
  };
}

async function notifyProgress(port,done,total,url){
  send(port,{
    type:"progress",
    done,
    total,
    file:new URL(url).pathname.split("/").pop()||"presentation"
  });
}

async function prepareOfflinePackage(port){
  // Reopening the deck after a restart must validate, not download, a package
  // that was already committed successfully.
  const existing=await inspectOfflineVersion(CACHE_VERSION);
  if(existing.complete){
    return {
      type:"complete",
      version:CACHE_VERSION,
      total:existing.total,
      cached:existing.cached,
      failures:[],
      complete:true,
      reused:true
    };
  }

  const cache=await caches.open(CACHE_NAME);
  const manifestUrl=new URL("offline-assets.json",OFFLINE_SCOPE).href;
  const manifestResponse=await fetch(manifestUrl,{cache:"no-store",credentials:"same-origin"});
  if(!manifestResponse.ok){
    throw new Error("تعذّر تحميل قائمة الملفات (HTTP "+manifestResponse.status+"). تأكد من اكتمال نشر GitHub Pages.");
  }

  const manifest=await manifestResponse.json();
  if(!manifest || manifest.version!==CACHE_VERSION || !Array.isArray(manifest.assets)){
    throw new Error("إصدار قائمة الملفات لا يطابق إصدار مكوّن التخزين. حدّث الصفحة بعد اكتمال النشر.");
  }

  const urls=packageUrls(manifest);
  const failures=[];
  let done=0;
  const total=urls.length;

  // Three concurrent downloads limit memory and network pressure.
  for(let offset=0;offset<urls.length;offset+=3){
    const batch=urls.slice(offset,offset+3);
    await Promise.all(batch.map(async(item)=>{
      try{
        const request=new Request(item.url,{method:"GET",credentials:"same-origin"});
        let cached=await cache.match(request);
        if(cached && mimeLooksWrong(item.url,cached)){
          await cache.delete(request);
          cached=null;
        }

        if(!cached){
          const response=await fetch(request,{cache:"reload"});
          if(!response.ok || response.type==="opaque"){
            throw new Error("HTTP "+response.status);
          }
          if(mimeLooksWrong(item.url,response)){
            throw new Error("الرابط أعاد صفحة HTML بدل ملف الصورة أو الوسائط.");
          }

          await cache.put(request,response.clone());
          cached=await cache.match(request);
          if(!cached) throw new Error("تعذّر التحقق من كتابة الملف داخل التخزين.");
        }
      }catch(error){
        failures.push({
          url:item.url,
          reason:error?.message||"Download failed"
        });
      }finally{
        done++;
        await notifyProgress(port,done,total,item.url);
      }
    }));
  }

  const verified=await inspectOfflineVersion(CACHE_VERSION);
  const complete=failures.length===0 && verified.complete && done===total;

  if(complete){
    // Delete older versions only after every file in the new version has been
    // read back successfully from Cache Storage.
    const names=await caches.keys();
    await Promise.all(names
      .filter(name=>name.startsWith(CACHE_PREFIX) && name!==CACHE_NAME)
      .map(name=>caches.delete(name)));
  }else{
    for(const missing of (verified.missing||[])){
      failures.push({url:missing,reason:"لم يُعثر على الملف بعد الكتابة والتحقق."});
    }
  }

  return {
    type:"complete",
    version:CACHE_VERSION,
    total,
    cached:verified.cached||0,
    failures,
    complete
  };
}

self.addEventListener("install",event=>{
  event.waitUntil(self.skipWaiting());
});

async function matchPreviousCache(request){
  const names=(await caches.keys()).filter(name=>name.startsWith(CACHE_PREFIX) && name!==CACHE_NAME).reverse();
  for(const name of names){
    const previous=await caches.open(name);
    const response=await previous.match(request,{ignoreSearch:true});
    if(response) return response;
  }
  return null;
}

self.addEventListener("activate",event=>{
  // Keep the last fully saved copy until a newer package passes full verification.
  event.waitUntil(self.clients.claim());
});

function createRangeResponse(cachedResponse,rangeHeader){
  return cachedResponse.arrayBuffer().then(buffer=>{
    const size=buffer.byteLength;
    const match=/^bytes=(\d*)-(\d*)$/.exec(rangeHeader||"");
    if(!match || (!match[1] && !match[2])){
      return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+size}});
    }

    let start;
    let end;
    if(!match[1]){
      const suffixLength=Number(match[2]);
      start=Math.max(0,size-suffixLength);
      end=size-1;
    }else{
      start=Number(match[1]);
      end=match[2]?Math.min(Number(match[2]),size-1):size-1;
    }

    if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start>=size || start>end){
      return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+size}});
    }

    const headers=new Headers(cachedResponse.headers);
    headers.set("Accept-Ranges","bytes");
    headers.set("Content-Range","bytes "+start+"-"+end+"/"+size);
    headers.set("Content-Length",String(end-start+1));
    return new Response(buffer.slice(start,end+1),{status:206,statusText:"Partial Content",headers});
  });
}

self.addEventListener("message",event=>{
  const message=event.data||{};
  const port=event.ports?.[0];

  if(message.type==="EOC_GET_VERSION"){
    send(port,{type:"version",version:CACHE_VERSION,scope:OFFLINE_SCOPE.href});
    return;
  }

  if(message.type==="EOC_CHECK_OFFLINE"){
    const version=typeof message.version==="string" && message.version ? message.version : CACHE_VERSION;
    event.waitUntil(inspectOfflineVersion(version).then(result=>send(port,result)).catch(error=>{
      send(port,{type:"error",message:error?.message||"تعذّر فحص النسخة المحفوظة."});
    }));
    return;
  }

  if(message.type==="EOC_PREPARE_OFFLINE"){
    event.waitUntil(prepareOfflinePackage(port).then(result=>send(port,result)).catch(error=>{
      send(port,{
        type:"error",
        message:error?.message||"تعذّر تجهيز ملفات العرض دون إنترنت."
      });
    }));
  }
});

self.addEventListener("fetch",event=>{
  const request=event.request;
  if(request.method!=="GET") return;

  const url=new URL(request.url);
  if(!isInsideScope(url)) return;

  event.respondWith((async()=>{
    const cache=await caches.open(CACHE_NAME);
    const rangeHeader=request.headers.get("range");

    if(rangeHeader){
      const fullRequest=new Request(url.href);
      const fullResponse=await cache.match(fullRequest)||await matchPreviousCache(fullRequest);
      if(fullResponse) return createRangeResponse(fullResponse,rangeHeader);
      try{return await fetch(request);}
      catch(_error){return new Response(null,{status:503,statusText:"Offline media is not cached"});}
    }

    const scopeRoot=OFFLINE_SCOPE.pathname;
    const isShell=request.mode==="navigate" ||
      url.pathname===scopeRoot ||
      url.pathname===new URL("index.html",OFFLINE_SCOPE).pathname ||
      url.pathname===new URL("eoc-command-deck.html",OFFLINE_SCOPE).pathname ||
      url.pathname===new URL("offline-assets.json",OFFLINE_SCOPE).pathname ||
      url.pathname===new URL("sw.js",OFFLINE_SCOPE).pathname;

    // Keep the HTML, manifest and worker script fresh while online. This also
    // lets a stale restored tab discover the published version and self-reload.
    if(isShell){
      try{
        const response=await fetch(request);
        if(response && response.ok && response.type!=="opaque"){
          await cache.put(new Request(url.href),response.clone());
        }
        if(response && response.ok) return response;
      }catch(_error){}

      return (await cache.match(request,{ignoreSearch:true})) ||
        (await cache.match(new URL("index.html",OFFLINE_SCOPE).href)) ||
        (await matchPreviousCache(request)) ||
        (await matchPreviousCache(new Request(new URL("index.html",OFFLINE_SCOPE).href))) ||
        new Response("This presentation has not been saved for offline use yet.",{
          status:503,
          headers:{"Content-Type":"text/plain; charset=utf-8"}
        });
    }

    const cached=await cache.match(request,{ignoreSearch:true});
    if(cached) return cached;

    try{
      const response=await fetch(request);
      if(response && response.ok && response.type!=="opaque"){
        await cache.put(new Request(url.href),response.clone());
      }
      return response;
    }catch(_error){
      const previous=await matchPreviousCache(request);
      if(previous) return previous;
      return new Response(null,{status:503,statusText:"Offline asset is not cached"});
    }
  })());
});
