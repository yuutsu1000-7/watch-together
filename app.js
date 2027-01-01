"use strict";
const $=id=>document.getElementById(id);
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const match=location.hash.match(/^#(host|room)=([a-f0-9]{32})$/);
let host=!match;
const room=match?.[2] || token();
const invite=new URL(location.href);
invite.hash='room='+room;
$('link').value=invite.href;
// A reload keeps the tab's identity. A copied link carries only the room id.
const prior=history.state?.room===room ? history.state : null;
const tab=prior?.tab || token();
const serverToken=prior?.serverToken || token();
function remember(remote=null){
  history.replaceState({room,tab,serverToken,remote},'',invite.href);
}
remember(prior?.remote);
$('exit').onclick=()=>location.replace('./');
$('invite').onclick=async()=>{
  try{
    await navigator.clipboard.writeText(invite.href);
    const node=$('invite').lastChild;
    node.textContent='Скопировано';
    setTimeout(()=>node.textContent='Пригласить',2200);
  } catch {
    $('copyBox').hidden=false; $('link').select();
  }
};
function notice(text=''){
  $('notice').hidden=!text; $('notice').textContent=text;
}
function problem(text=''){
  $('problem').hidden=!text; $('problem').textContent=text;
}

// The first available tab holds the room address. Any participant can take
// it over when the previous owner is gone, including after a full restart.
let peer, channel, retry, deadline, live=false, stopped=false, delay=0;
let generation=0, lastContact=0, failures=0, handoffs=0;
let established=false, iceTimer, resumeProbe;
const address='duet-'+room;
const voice=setupVoice({isHost:()=>host,send,token,call:(stream,id)=>peer.call(channel.peer,stream,{metadata:{id}})});
function status(label,connected=false){
  live=connected;
  voice.online(connected);
  $('status').textContent=label;
  $('status').classList.toggle('live',connected);
  $('message').disabled=$('chat').querySelector('button').disabled=!connected;
  $('waiting').textContent=connected?'Вы вдвоём. Напишите первое сообщение.':'Чат доступен, когда в комнате двое.';
  describe();
}
function send(msg){
  if(channel?.open && live){
    const c=channel;
    try{c.send(msg)}catch{queueMicrotask(()=>lost(c))}
  }
}
function resetConnection(){
  generation++;
  clearTimeout(deadline); clearTimeout(retry);clearTimeout(iceTimer);
  resumeProbe=null;delay=0;
  const old=peer;
  peer=null;channel=null;live=false;
  old?.destroy();
}
function failure(text){
  resetConnection();
  status('Нет связи');
  $('again').hidden=false;
  notice(text);
  if(++failures<=2 && navigator.onLine) retry=setTimeout(()=>start(true),failures*3500);
}
function nextRole(owner){
  if(++handoffs>3) return failure('Не удалось занять адрес комнаты. Повторите подключение.');
  resetConnection();
  retry=setTimeout(()=>start(owner),250);
}
function releaseChannel(){
  const old=channel;
  channel=null;
  clearTimeout(iceTimer);clearTimeout(deadline);
  voice.online(false);
  live=false; delay=0;
  old?.close();
}
function lost(c){
  if(c!==channel || stopped) return;
  if(!live) return failure('Прямое соединение не установлено. Попробуйте другую сеть или повторите подключение.');
  saveRoom();
  // Keep a healthy listener alive while the guest refreshes or changes networks.
  if(host && peer?.open && !peer.disconnected){
    releaseChannel();
    status('Ожидаем второго участника');
    return;
  }
  resetConnection();
  status('Собеседник отключился');
  handoffs=0;
  retry=setTimeout(()=>start(true),400);
}
function connected(){
  clearTimeout(deadline);
  failures=handoffs=0;
  lastContact=Date.now();
  $('again').hidden=true;
  status('В комнате 2 из 2',true);notice();
}
function bind(c){
  if(!c) return failure('Не удалось открыть канал связи.');
  // A fresh connection from this same tab supersedes a half-open WebRTC channel.
  if(host && channel && c.metadata?.room===room && c.metadata?.tab &&
     c.metadata.tab===channel.metadata?.tab) releaseChannel();
  if(channel || (host && c.metadata?.room!==room)){
    c.on('open',()=>{c.send({kind:'full'});setTimeout(()=>c.close(),500)});
    return;
  }
  channel=c;
  c.peerConnection?.addEventListener('iceconnectionstatechange',()=>{
    if(channel!==c) return;
    clearTimeout(iceTimer);
    const ice=c.peerConnection?.iceConnectionState;
    if(ice==='failed')lost(c);
    else if(ice==='disconnected')iceTimer=setTimeout(()=>lost(c),6000);
  });
  clearTimeout(deadline);
  deadline=setTimeout(()=>lost(c),14000);
  c.on('error',()=>lost(c));
  c.on('close',()=>lost(c));
  c.on('data',data=>{if(channel===c){lastContact=Date.now();receive(data)}});
  c.on('open',()=>{
    if(channel!==c) return c.close();
    if(host){
      connected();
      remember(c.peer);
      leader=true;
      send({kind:'welcome',url:videoURL,id:mediaId,...snapshot(),history:true,active:established,tab});
      established=true;
      ping();
    }
  });
}
function dial(p){
  bind(p.connect(address,{reliable:true,serialization:'json',metadata:{room,tab}}));
}
// If the owner's IP changed, the surviving guest might not yet have seen ICE
// fail. Ask that exact session to redial on a new channel, without waiting for it.
function notifyGuest(p,id){
  if(!/^guest-[0-9a-f]{32}$/.test(id))return;
  const probe=resumeProbe=p.connect(id,{serialization:'json',metadata:{resume:tab}});
  if(!probe)return;
  probe.on('error',()=>{});
  setTimeout(()=>{if(probe===resumeProbe)probe.close()},3500);
}
async function start(owner){
  if(stopped) return;
  resetConnection();
  const current=generation;
  host=owner;
  status('Подключение…');
  $('again').hidden=true;
  notice();
  if(!navigator.onLine) return failure('Нет доступа к интернету. Вернёмся в комнату при восстановлении сети.');
  deadline=setTimeout(()=>failure('Сервер связи не ответил. Видео и история доступны на этом устройстве.'),11000);
  try{
    await loadScript('./peerjs.min.js');
    if(current!==generation) return;
    const p=peer=new Peer(owner?address:'guest-'+token(),{token:serverToken});
    p.on('open',()=>{
      if(current!==generation || live || channel) return;
      clearTimeout(deadline);
      if(owner){
        failures=handoffs=0;
        status('Ожидаем второго участника');
        if(prior?.remote && !established) notifyGuest(p,prior.remote);
      }else dial(p);
    });
    p.on('call',call=>voice.answer(call,current===generation && live && call.peer===channel?.peer));
    p.on('connection',c=>{
      if(current!==generation) return c.close();
      if(owner) return bind(c);
      if(live && c.peer===address && c.metadata?.resume && c.metadata.resume===channel?.ownerTab){
        c.close();
        releaseChannel();
        status('Восстанавливаем связь…');
        dial(p);
      }else c.close();
    });
    p.on('error',e=>{
      if(current!==generation || live) return;
      if(owner && resumeProbe && e.type==='peer-unavailable')return;
      if(e.type==='unavailable-id' && owner) return nextRole(false);
      if(e.type==='peer-unavailable' && !owner) return nextRole(true);
      failure('Ошибка связи ('+e.type+'). Проверьте доступ к PeerJS и повторите подключение.');
    });
    p.on('disconnected',()=>{
      if(current!==generation) return;
      // Existing WebRTC connections can outlive the signalling socket.
      retry=setTimeout(()=>{
        if(current!==generation || !p.disconnected) return;
        if(!live) return failure('Потеряна связь с сервером. Попробуйте другую сеть.');
        if(!p.destroyed) p.reconnect();
      },2200);
    });
  }catch{
    if(current===generation) failure('Не удалось запустить PeerJS. Проверьте соединение и повторите попытку.');
  }
}
function reconnect(){failures=handoffs=0;start(host)}
$('again').onclick=reconnect;
window.addEventListener('offline',()=>failure('Нет доступа к интернету. Ждём восстановления сети.'));
window.addEventListener('online',()=>{if(!live)reconnect()});
window.addEventListener('pagehide',()=>{
  saveRoom();
  stopped=true;
  voice.online(false);resetConnection();
});
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload()});
window.addEventListener('hashchange',()=>location.reload());
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) saveRoom();
  else if(!live && !$('again').hidden) reconnect();
  else if(live){lastContact=Date.now();ping()}
});
function ping(){send({kind:'ping',sent:performance.now()})}

// Persist only on this device, under this room's random link.
const roomKey='watch-v4:'+room;
function readLocal(key){
  try{return JSON.parse(localStorage.getItem(key))}catch{return null}
}
const saved=readLocal(roomKey)||{};
let messages=[], saveFailed=false;
function saveRoom(){
  try{
    let state=snapshot();
    // Do not replace the last position with zero while a new player is seeking.
    if(target && (!player?.ready || settling || (player.time===0 && target.t>1 && !leader))){
      state={t:target.t,run:target.run,rev:revision};
    }
    localStorage.setItem(roomKey,JSON.stringify({messages,url:videoURL,id:mediaId,...state}));
  }catch{
    if(!saveFailed){$('storageError').hidden=false;saveFailed=true}
  }
}
function addMessage(item,mine,save=true){
  if(!item || typeof item.text!=='string' || !item.text.trim() || !/^[a-f0-9]{32}$/.test(item.id) ||
     !Number.isSafeInteger(item.at) || messages.some(x=>x.id===item.id)) return;
  const row={id:item.id,text:item.text.slice(0,1500),at:item.at,mine};
  const pos=messages.findIndex(x=>x.at>row.at);
  const log=$('messages'),el=document.createElement('div');
  $('waiting').hidden=true;
  el.className='bubble'+(mine?' mine':'');
  el.textContent=row.text;
  if(pos<0){messages.push(row);log.append(el)}
  else{messages.splice(pos,0,row);log.insertBefore(el,log.children[pos+1])}
  if(messages.length>200){messages.shift();log.children[1].remove()}
  log.scrollTop=log.scrollHeight;
  if(save)saveRoom();
}
function shareHistory(known){
  const ids=new Set(Array.isArray(known)?known.slice(-200):[]);
  // Individual messages stay below the WebRTC JSON transport's frame limit.
  for(const {id,text,at} of messages)if(!ids.has(id))send({kind:'historyItem',id,text,at});
}
function restore(){
  if(Array.isArray(saved.messages))
    for(const item of saved.messages.slice(-200)) addMessage(item,!!item.mine,false);
  if(typeof saved.url==='string' && saved.url && /^[a-f0-9]{32}$/.test(saved.id) &&
     Number.isFinite(saved.t) && saved.t>=0 && Number.isSafeInteger(saved.rev)){
    revision=saved.rev;
    media(saved.url,saved.id,{t:saved.t,run:!!saved.run,at:now()});
  }
}
$('chat').onsubmit=e=>{
  e.preventDefault();
  const text=$('message').value.trim();
  if(!live || !text) return;
  const item={kind:'chat',id:token(),text,at:Date.now()};
  send(item);addMessage(item,true);$('message').value='';
};

// Only the last controller sends clock corrections. A logical counter resolves
// simultaneous commands without depending on the devices' wall clocks.
function describe(){
  if(!videoURL || !player?.ready) return;
  const label=sourceFor(videoURL).type;
  $('hint').textContent=label+' · '+(!live?'Ждём второго участника.':player.embedded?'Управление зависит от сайта. При блокировке запуска нажмите ▶ в самом плеере.':'Управлять просмотром можете вы оба.');
}
let player, videoURL='', mediaId='', leader=host, revision=0;
let target=null, lastSample, quietUntil=0, check, settling=false;
const now=()=>performance.now();
function snapshot(){
  if(player?.ready && !settling){
    player.read();
    return {t:player.time,run:player.playing,rev:revision};
  }
  return {t:target?.t||0,run:target?.run||false,rev:revision};
}
function desired(){
  return target.t+(target.run ? (now()-target.at)/1000:0);
}
function publish(t,run){
  leader=true; revision++;
  target={t,run,at:now()};
  send({kind:'control',id:mediaId,t,run,rev:revision});
  saveRoom();
}
function feedback(text){
  problem(text);
  send({kind:'unconfirmed',id:mediaId});
}
function blocked(){
  feedback('Воспроизведение не началось. Нажмите ▶ в плеере на этом устройстве. Если это не помогает, источник ограничивает управление.');
}
function applyTarget(){
  if(!player?.ready || !target) return;
  player.read();
  const t=desired(),run=target.run;
  const jump=Math.abs(player.time-t)>(run ? .32 : .09);
  settling=player.embedded && (jump || run!==player.playing);
  quietUntil=now()+(settling?4300:300);
  if(!run && player.playing) player.pause();
  if(jump) player.seek(t);
  if(run && !player.playing) player.play();
  if(jump && !run && player.embedded) player.pause();
  clearTimeout(check);
  check=setTimeout(()=>{
    if(!player?.ready) return;
    player.read();
    if(run!==player.playing) {
      if(run) blocked(); else feedback('Плеер не подтвердил паузу. Попробуйте остановить видео в самом плеере.');
    } else if(jump && Math.abs(player.time-desired())>3)
      feedback('Плеер не подтвердил перемотку. Возможны реклама или ограничения источника.');
    else send({kind:'confirmed',id:mediaId});
  },5000);
}
function nativeChange(event){
  if(!player?.ready) return;
  const {time,playing}=player;
  if(target && playing===target.run && (event!=='seeked'|| Math.abs(time-desired())<.4)){
    if(event==='play' && !leader && Math.abs(time-desired())>.65)applyTarget();
    return;
  }
  if(event==='seeked' && now()<quietUntil && target && Math.abs(time-desired())<.6) return;
  clearTimeout(check); problem();
  publish(time,playing);
}
function media(raw,id,initial){
  let spec;
  try{spec=sourceFor(raw)}catch{
    problem('Проверьте адрес. Нужна полная HTTPS-ссылка на видео или файл.');return false;
  }
  player?.destroy(); clearTimeout(check);
  videoURL=raw;mediaId=id;target=initial;lastSample=null;quietUntil=0;settling=false;
  $('empty').hidden=true; $('mount').hidden=false;
  $('url').value=raw;
  $('hint').textContent='Загружаем видео…'; problem();
  player=createPlayer(spec,$('mount'),{
    ready(){
      describe();
      lastSample={time:player.time,playing:player.playing,at:now()};
      problem();applyTarget();
    },
    change:nativeChange, sample:sampleEmbedded, blocked,
    error(text){
      $('hint').textContent='Синхронизация недоступна.';
      problem(text);
      send({kind:'unavailable',id});
    }
  });
  return true;
}
$('source').onsubmit=e=>{
  e.preventDefault();
  const raw=$('url').value.trim(),id=token();
  if(!media(raw,id,null)) return;
  notice(); leader=true;revision++;saveRoom();
  send({kind:'load',url:raw,id,rev:revision,t:0,run:false});
};
// Player callbacks also fire for our own remote commands. Wait for the
// requested state before treating changes as the local user's controls.
function sampleEmbedded(){
  if(!player?.ready || !player.embedded) return;
  player.read();
  const {time,playing}=player,at=now(), prev=lastSample;
  lastSample={time,playing,at};
  if(!prev) return;
  const drift=target ? Math.abs(time-desired()) : Infinity;
  if(settling && target){
    if(!target.run && playing && !prev.playing && at<quietUntil) player.pause();
    if(playing===target.run && drift<1.4){
      settling=false;
      quietUntil=at+750;
      problem();
    }else if(at>=quietUntil) settling=false;
    return;
  }
  const dt=(at-prev.at)/1000, step=time-prev.time;
  const jumped=at>quietUntil && (step < -1.2 || step > (playing ? dt+1.4 : .65));
  if(playing!==prev.playing && target?.run===playing){
    problem();
    if(playing && !leader && drift>1.4) applyTarget();
    return;
  }
  if(playing!==prev.playing || (jumped && drift>1.1)){
    problem();clearTimeout(check);publish(time,playing);
  }
}
setInterval(sampleEmbedded,240);
setInterval(()=>{
  if(videoURL && player?.ready && player.playing)saveRoom();
  if(!live) return;
  if(!document.hidden && Date.now()-lastContact>12500)return lost(channel);
  ping();
  if(leader && player?.ready){
    const state=snapshot();
    if(state.run && !settling) send({kind:'tick',id:mediaId,...state});
  }
},3500);

function receive(m){
  if(!m || typeof m!=='object') return;
  if(m.kind==='full' && !host && !live){
    resetConnection(); status('Комната занята'); $('again').hidden=false;
    notice('В комнате уже двое. Можно войти, когда второй участник выйдет.');return;
  }
  const welcome=m.kind==='welcome' && !host && !live;
  if(!live && !welcome) return;
  if(live && m.kind==='voice') return voice.receive(m);
  if(m.kind==='chat' || m.kind==='historyItem'){
    if(m.kind==='chat' && !m.id) return addMessage({text:m.text,id:token(),at:Date.now()},false);
    return addMessage(m,false);
  }
  if(m.kind==='history' && host && !channel.historySent){
    channel.historySent=true;
    send({kind:'known',ids:messages.map(x=>x.id)});
    shareHistory(m.ids);return;
  }
  if(m.kind==='known' && !host && !channel.historySent){channel.historySent=true;shareHistory(m.ids);return}
  if(m.kind==='ping') return send({kind:'pong',sent:m.sent});
  if(m.kind==='pong'){
    if(Number.isFinite(m.sent)) delay=Math.max(0,Math.min(1,(now()-m.sent)/2000));
    return;
  }
  if(m.kind==='confirmed' && m.id===mediaId && $('notice').textContent.startsWith('Второй плеер')) return notice();
  if(m.kind==='unconfirmed' && m.id===mediaId) return notice('Второй плеер не подтвердил команду. Проверьте воспроизведение в чате.');
  if(m.kind==='unavailable' && m.id===mediaId) return notice('У второго участника не загрузилось видео. Попробуйте другую ссылку.');
  if(!Number.isSafeInteger(m.rev) || m.rev<0 || !Number.isFinite(m.t) || m.t<0 || typeof m.run!=='boolean') return;
  if(welcome){
    const wasHere=established;
    established=true;
    remember();
    channel.ownerTab=m.tab;
    connected();ping();
    if(m.history)send({kind:'history',ids:messages.map(x=>x.id)});
    // An existing viewer's live clock takes priority over a reloading tab's cache.
    if(videoURL && (!m.url || (wasHere && !m.active) ||
       (revision>m.rev && (wasHere || !m.active)))){
      leader=true; revision=Math.max(m.rev,revision)+1;
      send({kind:'load',url:videoURL,id:mediaId,...snapshot()});saveRoom();return;
    }
    revision=m.rev;leader=false;
    if(!m.url)return;
  }
  const incoming={t:m.t+(m.run?delay:0),run:m.run,at:now()};
  if(m.kind==='tick'){
    if(m.id!==mediaId || leader || m.rev!==revision || !player?.ready || !target?.run) return;
    player.read();target=incoming;
    if(player.playing && Math.abs(player.time-desired())>(player.embedded?1.1:.55) && now()>quietUntil) applyTarget();
    return;
  }
  if(!welcome && (m.rev<revision || (m.rev===revision && host))) return;
  if(welcome || m.kind==='load'){
    if(typeof m.url!=='string' || m.url.length>4096 || !/^[a-f0-9]{32}$/.test(m.id)) return;
    if(m.id===mediaId && m.url===videoURL && player){
      target=incoming;applyTarget();
    }else if(!media(m.url,m.id,incoming))return;
    notice();
  }else if(m.kind==='control' && m.id===mediaId){
    target=incoming; problem();applyTarget();
  }else return;
  revision=m.rev;leader=false;saveRoom();
}
restore();
start(!match || !!prior?.remote);

