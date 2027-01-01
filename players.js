"use strict";
// All clients parse the link themselves. Only fixed provider origins can become iframes.
function sourceFor(raw) {
  const u = new URL(raw);
  const local = ['localhost','127.0.0.1'].includes(location.hostname);
  if (u.username || u.password || (u.protocol !== 'https:' &&
      !(local && u.protocol === 'http:' && u.hostname === location.hostname))) throw Error();
  const host = u.hostname.replace(/^(www|m|music)\./,'');
  const path = u.pathname, q = u.searchParams;
  if (['youtube.com','youtube-nocookie.com','youtu.be'].includes(host)) {
    const id = host === 'youtu.be' ? path.split('/')[1] :
      path.match(/^\/(?:embed|shorts|live|v)\/([\w-]+)/)?.[1] || q.get('v');
    if (!/^[\w-]{11}$/.test(id || '')) throw Error();
    return {type:'YouTube', id};
  }
  if (host === 'rutube.ru') {
    const id = path.match(/^\/(?:video\/(?:private\/)?|shorts\/|play\/embed\/)([a-f0-9]{32}|\d+)(?:\/|$)/i)?.[1];
    if (!id) throw Error();
    const src = new URL('https://rutube.ru/play/embed/'+id);
    if (q.get('p')) src.searchParams.set('p',q.get('p'));
    return {type:'RUTUBE',src};
  }
  if (/^vk(video)?\.(com|ru)$/.test(host)) {
    const match = (q.get('z') || path).match(/(?:^|\/)(?:video|clip)(-?\d+)_(\d+)/);
    const oid = match?.[1] || q.get('oid'), id = match?.[2] || q.get('id');
    if (!/^-?\d+$/.test(oid) || !/^\d+$/.test(id)) throw Error();
    const src = new URL('https://vkvideo.ru/video_ext.php');
    src.search = new URLSearchParams({oid,id,js_api:1,autoplay:0});
    if (q.get('hash')) src.searchParams.set('hash',q.get('hash'));
    return {type:'VK Видео',src};
  }
  // Extensionless CDN links are valid too. Let the browser decode the resource.
  return {type:'Видеофайл',src:u};
}

const scripts = new Map();
function loadScript(url) {
  if (!scripts.has(url)) scripts.set(url,new Promise((resolve,reject)=>{
    const s=document.createElement('script');
    s.src=url; s.onload=resolve;
    s.onerror=()=>{scripts.delete(url); reject(Error('network'))};
    document.head.append(s);
  }));
  return scripts.get(url);
}

function createPlayer(spec, mount, events) {
  const life = new AbortController();
  const {signal} = life;
  let release = ()=>{};
  const p = {
    embedded: spec.type !== 'Видеофайл',
    ready:false, playing:false, time:0, duration:0,
    read(){}, destroy(){ life.abort(); clearTimeout(timeout); release(); mount.replaceChildren() }
  };
  const issue = spec.type+' не разрешает показ или не отвечает. Проверьте доступность ролика и разрешение на встраивание.';
  function fail(reason=issue) {
    if (signal.aborted) return;
    clearTimeout(timeout);
    p.ready=false;
    events.error(reason);
  }
  const timeout = setTimeout(()=>fail(spec.type==='VK Видео' ? 'VK Видео не подтвердило управление. Попробуйте адрес из кода встраивания с параметром hash.' : p.embedded ? 'Плеер не подтвердил управление. Синхронизация недоступна. Проверьте сеть или смените видео.' : 'Видео не загрузилось. Проверьте ссылку и доступ к файлу.'),16000);
  function ready(){
    if (signal.aborted || p.ready) return;
    clearTimeout(timeout);
    p.ready=true; p.read(); events.ready();
  }
  function blocked(){ if (!signal.aborted) events.blocked() }
  function frame(src){
    const f=document.createElement('iframe');
    f.title=spec.type;
    f.allow='autoplay; encrypted-media; fullscreen; picture-in-picture';
    f.allowFullscreen=true;
    f.src=src; mount.replaceChildren(f); return f;
  }
  if (!p.embedded) {
    const v=document.createElement('video');
    v.controls=true; v.playsInline=true; v.preload='auto';
    p.read=()=>{p.time=v.currentTime; p.duration=v.duration; p.playing=!v.paused && !v.ended};
    const sound=document.getElementById('enableSound');
    v.onvolumechange=()=>{if(!v.muted)sound.hidden=true};
    sound.onclick=()=>{v.muted=false;sound.hidden=true};
    p.play=()=>v.play().catch(async e=>{
      if(signal.aborted || e.name!=='NotAllowedError')return;
      if(v.muted)return blocked();
      v.muted=true;
      try{
        await v.play();
        if(!signal.aborted)sound.hidden=false;
      }catch(err){
        if(!signal.aborted){v.muted=false;if(err.name!=='AbortError')blocked()}
      }
    });
    p.pause=()=>v.pause();
    p.seek=t=>{v.currentTime=t};
    v.addEventListener('loadedmetadata',ready,{signal});
    v.addEventListener('error',()=>fail('Браузер не открыл файл. Нужна прямая ссылка на доступное видео, например MP4 или WebM. Страницы других сайтов без API не поддерживаются.'),{signal});
    for(const name of ['play','pause','seeked','ended']) v.addEventListener(name,()=>{
      if (!p.ready || v.seeking) return;
      p.read(); events.change(name);
    },{signal});
    v.onratechange=()=>{if(v.playbackRate!==1) v.playbackRate=1};
    release=()=>{sound.hidden=true;sound.onclick=null;v.removeAttribute('src');v.load()};
    mount.replaceChildren(v); v.src=spec.src;
  } else if (spec.type === 'RUTUBE') {
    const f=frame(spec.src);
    const command=(type,data={})=>f.contentWindow?.postMessage(JSON.stringify({type:'player:'+type,data}),spec.src.origin);
    p.play=()=>command('play');
    p.pause=()=>command('pause');
    p.seek=time=>command('setCurrentTime',{time});
    window.addEventListener('message',e=>{
      if(e.origin!==spec.src.origin || e.source!==f.contentWindow) return;
      let m=e.data;
      if(typeof m==='string'){try{m=JSON.parse(m)}catch{return}}
      const d=m?.data || {};
      if(Number.isFinite(d.duration)) p.duration=d.duration;
      switch(m?.type) {
        case 'player:ready': ready(); break;
        case 'player:currentTime': if(Number.isFinite(d.time)) p.time=d.time; break;
        case 'player:changeState':
          if(['playing','paused','stopped'].includes(d.state)) p.playing=d.state==='playing';
          events.sample();
          break;
        case 'player:error': fail(); break;
      }
    },{signal});
  } else if (spec.type === 'VK Видео') {
    loadScript('https://vk.com/js/api/videoplayer.js').then(()=>{
      if(signal.aborted) return;
      const f=frame(spec.src);
      const vk=VK.VideoPlayer(f);
      release=()=>vk.destroy();
      p.play=()=>vk.play(); p.pause=()=>vk.pause(); p.seek=t=>vk.seek(t);
      p.read=()=>{p.time=vk.getCurrentTime()||0; p.duration=vk.getDuration()||0};
      vk.on('inited',ready);
      vk.on('error',()=>fail('VK Видео недоступно. Попробуйте ссылку из кода встраивания с параметром hash или выберите другое видео.'));
      vk.on('autoplaySoundProhibited',blocked);
      for(const event of ['started','resumed','paused','ended'])
        vk.on(event,()=>{p.playing=['started','resumed'].includes(event);events.sample()});
    }).catch(()=>fail());
  } else {
    const init=()=>{
      if(signal.aborted) return;
      const el=document.createElement('div'); mount.replaceChildren(el);
      const yt=new YT.Player(el,{width:'100%',height:'100%',videoId:spec.id,
        playerVars:{playsinline:1,origin:location.origin},
        events:{
          onReady:ready, onAutoplayBlocked:blocked,
          onStateChange:e=>{if(!signal.aborted && [0,1,2].includes(e.data)){p.playing=e.data===1;events.sample()}},
          onError:e=>fail(issue+' Код YouTube '+e.data+'.')
        }});
      release=()=>yt.destroy();
      p.read=()=>{p.time=yt.getCurrentTime?.()||0;p.duration=yt.getDuration?.()||0};
      p.play=()=>yt.playVideo(); p.pause=()=>yt.pauseVideo(); p.seek=t=>yt.seekTo(t,true);
    };
    if(window.YT?.Player) init();
    else {
      window.onYouTubeIframeAPIReady=init;
      loadScript('https://www.youtube.com/iframe_api').catch(()=>fail());
    }
  }
  return p;
}
