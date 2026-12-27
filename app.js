"use strict";
const $=id=>document.getElementById(id);
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const match=location.hash.match(/^#(host|room)=([a-f0-9]{32})$/);
const host=!match || history.state?.owner===match[2];
const room=match?.[2] || token();
const invite=new URL(location.href);
invite.hash='room='+room;
$('link').value=invite.href;
if(!match) history.replaceState({owner:room},'',invite.href);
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

// One ordered, reliable WebRTC data channel per pair. No server-side room state.
let peer, channel, retry, deadline, live=false, stopped=false, delay=0;
const address='duet-'+room;
function status(label,connected=false){
  live=connected;
  $('status').textContent=label;
  $('status').classList.toggle('live',connected);
  $('message').disabled=$('chat').querySelector('button').disabled=!connected;
  $('waiting').textContent=connected?'Вы вдвоём. Напишите первое сообщение.':
    host?'Пригласите второго участника, чтобы начать общение.':'Ожидаем подключения к комнате…';
}
function send(msg){
  if(channel?.open && live) channel.send(msg);
}
function lost(c){
  if(c!==channel || stopped) return;
  channel=null; clearTimeout(deadline); c?.close();
  $('hint').textContent=videoURL?'Видео открыто только у вас. Дождитесь подключения.':'Добавьте ссылку на видео.';
  status(host?'Ожидаем второго участника':'Нет соединения');
  if(!host){
    notice('Связи нет. Проверьте ссылку, вкладку создателя и сеть. Повторяем подключение…');
    clearTimeout(retry); retry=setTimeout(dial,4500);
  }
}
function bind(c){
  if(!host && c.peer!==address || channel || (host && c.metadata?.room!==room)){
    c.on('open',()=>{c.send({kind:'full'});setTimeout(()=>c.close(),500)});
    return;
  }
  channel=c;
  deadline=setTimeout(()=>lost(c),18000);
  c.on('error',()=>lost(c));
  c.on('close',()=>lost(c));
  c.on('data',data=>{if(channel===c) receive(data)});
  c.on('open',()=>{
    if(channel!==c) return c.close();
    clearTimeout(deadline);
    if(host) {
      status('В комнате 2 из 2',true); notice();describe();
      send({kind:'welcome',url:videoURL,id:mediaId,...snapshot()});
      ping();
    }
  });
}
function dial(){
  if(channel || stopped || !peer?.open) return;
  status('Подключение…');
  bind(peer.connect(address,{reliable:true,serialization:'json',metadata:{room}}));
}
async function start(){
  status('Подключение…');
  try{
    await loadScript('https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js');
    peer=new Peer(host?address:undefined);
    peer.on('open',()=>{
      if(live || stopped) return;
      if(host){status('Ожидаем второго участника');notice()}
      else dial();
    });
    peer.on('connection',c=>{if(host) bind(c); else c.close()});
    peer.on('disconnected',()=>{
      if(stopped) return;
      if(!live) status('Восстанавливаем связь…');
      setTimeout(()=>{if(!stopped && !peer.destroyed && peer.disconnected)peer.reconnect()},2800);
    });
    peer.on('error',e=>{
      if(stopped || live) return;
      if(e.type==='unavailable-id' && host) {
        history.replaceState(null,'',invite.href);
        location.reload(); return;
      }
      if(e.type==='peer-unavailable' && !host) return lost(channel);
      status('Нет связи');
      notice(
        'Не удалось установить WebRTC-соединение. Проверьте сеть и обновите страницу.');
    });
  }catch{
    status('Нет связи');
    notice('Не удалось загрузить PeerJS. Проверьте доступ к CDN и обновите страницу.');
  }
}
window.addEventListener('pagehide',()=>{stopped=true;peer?.destroy()});
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload()});
function ping(){send({kind:'ping',sent:performance.now()})}
function bubble(text,mine){
  $('waiting').hidden=true;
  const log=$('messages'), el=document.createElement('div');
  el.className='bubble'+(mine?' mine':'');
  el.textContent=text;log.append(el);
  if(log.childElementCount>201) log.children[1].remove();
  log.scrollTop=log.scrollHeight;
}
$('chat').onsubmit=e=>{
  e.preventDefault();
  const text=$('message').value.trim();
  if(!live || !text) return;
  send({kind:'chat',text}); bubble(text,true); $('message').value='';
};

// Only the last controller sends clock corrections. A logical counter resolves
// simultaneous commands without depending on the devices' wall clocks.
function describe(){
  if(!videoURL || !player?.ready) return;
  const label=sourceFor(videoURL).type;
  $('hint').textContent=label+' · '+(!live?'Ждём второго участника.':player.embedded?'Управление зависит от сайта. При блокировке запуска нажмите ▶ в самом плеере.':'Управлять просмотром можете вы оба.');
}
let player, videoURL='', mediaId='', leader=host, revision=0;
let target=null, lastSample, quietUntil=0, dragging=false, check;
const now=()=>performance.now();
function snapshot(){
  if(player?.ready){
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
  const jump=Math.abs(player.time-t)>(run ? .45 : .22);
  quietUntil=now()+(player.embedded?1300:300);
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
  if(target && playing===target.run && (event!=='seeked'|| Math.abs(time-desired())<.4)) return;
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
  videoURL=raw;mediaId=id;target=initial;lastSample=null;quietUntil=0;dragging=false;
  $('empty').hidden=true; $('mount').hidden=false;
  $('controls').hidden=true; $('url').value=raw;
  $('hint').textContent='Загружаем видео…'; problem();
  player=createPlayer(spec,$('mount'),{
    ready(){
      $('controls').hidden=!player.embedded;
      describe();
      problem();applyTarget();
    },
    change:nativeChange,blocked,
    error(text){
      $('controls').hidden=true; $('hint').textContent='Синхронизация недоступна.';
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
  notice(); leader=true;revision++;
  send({kind:'load',url:raw,id,rev:revision,t:0,run:false});
};
function control(offset,toggle=false,absolute=false){
  if(!player?.ready) return;
  player.read();problem();
  const end=player.duration>0?player.duration:Infinity;
  const t=Math.min(end,Math.max(0,absolute?offset:player.time+offset));
  publish(t,toggle?!player.playing:player.playing);
  applyTarget();
}
$('toggle').onclick=()=>control(0,true);
$('back').onclick=()=>control(-10);
$('ahead').onclick=()=>control(10);
$('seek').oninput=()=>{dragging=true};
$('seek').onchange=()=>{dragging=false;control(+$('seek').value,false,true)};

setInterval(()=>{
  if(!player?.ready || !player.embedded) return;
  player.read();
  const {time,playing,duration}=player,at=now();
  $('toggle').textContent=playing?'Ⅱ':'▶';
  $('time').textContent=Math.floor(time/60)+':'+String(Math.floor(time%60)).padStart(2,'0');
  $('seek').disabled=!(duration>0 && Number.isFinite(duration));
  if(!dragging && !$('seek').disabled){$('seek').max=duration;$('seek').value=time}
  if(lastSample && at>quietUntil){
    const dt=(at-lastSample.at)/1000;
    const jumped=dt<1 && Math.abs(time-lastSample.time-(playing?dt:0))>1.35;
    const changed=playing!==lastSample.playing;
    if((changed || jumped) && (!target || playing!==target.run || Math.abs(time-desired())>1.2)){
      problem();clearTimeout(check);publish(time,playing);
    }else if(changed && playing && target?.run) problem();
  }
  lastSample={time,playing,at};
},240);
setInterval(()=>{
  if(!live) return;
  ping();
  if(leader && player?.ready){
    const state=snapshot();
    if(state.run) send({kind:'tick',id:mediaId,...state});
  }
},3500);

function receive(m){
  if(!m || typeof m!=='object') return;
  if(m.kind==='full' && !host && !live){
    stopped=true; clearTimeout(deadline); status('Комната занята');
    notice('В комнате уже двое. Можно войти, когда второй участник выйдет.');return;
  }
  const welcome=m.kind==='welcome' && !host && !live;
  if(!live && !welcome) return;
  if(m.kind==='chat' && typeof m.text==='string') return bubble(m.text.slice(0,1500),false);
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
    clearTimeout(deadline); status('В комнате 2 из 2',true);notice();ping();
    revision=m.rev;leader=false;
    if(!m.url){
      if(videoURL){leader=true;send({kind:'load',url:videoURL,id:mediaId,...snapshot(),rev:++revision})}
      return;
    }
  }
  const incoming={t:m.t+(m.run?delay:0),run:m.run,at:now()};
  if(m.kind==='tick'){
    if(m.id!==mediaId || leader || m.rev!==revision || !player?.ready || !target?.run) return;
    player.read();target=incoming;
    if(player.playing && Math.abs(player.time-desired())>1.3 && now()>quietUntil) applyTarget();
    return;
  }
  if(!welcome && (m.rev<revision || (m.rev===revision && host))) return;
  if(welcome || m.kind==='load'){
    if(typeof m.url!=='string' || m.url.length>4096 || !/^[a-f0-9]{32}$/.test(m.id)) return;
    if(!media(m.url,m.id,incoming)) return;
    notice();
  }else if(m.kind==='control' && m.id===mediaId){
    target=incoming; problem();applyTarget();
  }else return;
  revision=m.rev;leader=false;
}
start();
