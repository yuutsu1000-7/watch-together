"use strict";
function setupVoice({isHost,send,token,call}){
  const el=id=>document.getElementById(id);
  const devices=navigator.mediaDevices, mic=el('mic'), noise=el('noise'), remote=el('remote');
  const btn=el('voice'), hang=el('hang'), hear=el('hear');
  let online=false, session=null, other='', otherMuted=false, link=null, timer, info='';
  let chosen='', joinTimer, waitingCall;
  try{
    chosen=localStorage.getItem('watch-mic')||'';
    const level=localStorage.getItem('watch-noise');
    if(level && /^[0-3]$/.test(level))noise.value=level;
  }catch{}
  if(chosen){mic.add(new Option('Сохранённый микрофон',chosen));mic.value=chosen}
  function saveMic(){chosen=mic.value;try{localStorage.setItem('watch-mic',chosen)}catch{}}
  const stop=stream=>stream?.getTracks().forEach(t=>t.stop());
  const report=()=>send({kind:'voice',id:session?.id||'',muted:!!session?.muted});
  function show(){
    const joined=!!session?.id;
    btn.disabled=!online || (!!session && !joined);
    btn.classList.toggle('active',joined && !session.muted);
    el('voiceLabel').textContent=!session?'Голосовой чат':!joined?'Подключение…':
      session.muted?'Включить микрофон':'Выключить микрофон';
    hang.hidden=!session;
    el('voiceState').textContent=info || (!online?'':!session?(other?'Собеседник в голосовом чате':''):
      !joined?'Разрешите доступ к микрофону':!other?(session.muted?'Микрофон выключен. Ждём собеседника.':'Микрофон включён. Ждём собеседника.'):
      !remote.srcObject?'Соединяем…':otherMuted?'Собеседник выключил микрофон':'Голосовая связь установлена');
    el('micNote').hidden=joined;
  }
  async function list(){
    if(!devices?.enumerateDevices) return;
    try{
      const choices=(await devices.enumerateDevices()).filter(d=>d.kind==='audioinput' && d.deviceId && d.deviceId!=='default');
      if(!choices.length && chosen && !session?.id)return;
      const selected=mic.value;
      mic.replaceChildren(new Option('По умолчанию',''));
      choices.forEach((d,i)=>mic.add(new Option(d.label||'Микрофон '+(i+1),d.deviceId)));
      if(choices.some(d=>d.deviceId===selected)) mic.value=selected;
    }catch{el('micError').textContent='Не удалось получить список микрофонов.'}
  }
  el('settings').onclick=()=>{el('audioSettings').showModal();list()};
  devices?.addEventListener?.('devicechange',list);

  function disconnect(){
    clearTimeout(timer);
    const old=link;link=null;
    remote.srcObject=null;hear.hidden=true;
    old?.close();
  }
  function leave(message=''){
    clearTimeout(joinTimer);clearTimeout(waitingCall);
    const s=session;session=null;
    if(s?.id && online) report();
    disconnect();
    if(s){
      stop(s.raw);stop(s.out?.stream);
      s.ctx?.close().catch(()=>{});
    }
    info=message;mic.disabled=noise.disabled=false;
    el('micError').textContent='';
    show();
  }
  async function playRemote(){
    if(!session) return;
    try{
      await session.ctx.resume();
      if(remote.srcObject) await remote.play();
      hear.hidden=true;
    }catch{if(session && remote.srcObject)hear.hidden=false}
  }
  hear.onclick=playRemote;
  function hook(c){
    if(!c) return leave('Связь не установлена. Войдите снова.');
    clearTimeout(waitingCall);link=c;
    const fail=()=>{if(c===link) leave('Звонок завершён. Можно подключиться снова.')};
    timer=setTimeout(fail,18000);
    c.on('error',fail);
    c.on('close',()=>{if(c===link){disconnect();other='';show()}});
    c.on('stream',stream=>{
      if(c!==link) return;
      clearTimeout(timer);
      remote.srcObject=stream;
      playRemote(); show();
    });
  }
  // Only the owner dials. The guest's one-time id comes over the room data channel.
  function connect(){
    clearTimeout(waitingCall);
    if(!session?.id || !other || link) return;
    if(!isHost()){
      waitingCall=setTimeout(()=>leave('Нет ответа от собеседника. Войдите в голосовой чат ещё раз.'),20000);
      return;
    }
    try{hook(call(session.out.stream,other))}catch{leave('Звонок не удался. Войдите снова.')}
  }
  async function capture(s){
    const id=mic.value;
    const stream=await devices.getUserMedia({video:false,audio:{
      ...(id?{deviceId:{exact:id}}:{}),channelCount:1,
      echoCancellation:true,noiseSuppression:noise.value!=='0',autoGainControl:false
    }});
    if(session!==s){stop(stream);return}
    let input;
    try{input=s.ctx.createMediaStreamSource(stream);input.connect(s.gate)}
    catch(e){stop(stream);throw e}
    const track=stream.getAudioTracks()[0];
    track.enabled=!s.muted;
    track.onended=()=>{if(session===s && s.raw===stream) leave('Микрофон отключён. Выберите другой и войдите снова.')};
    s.input?.disconnect();stop(s.raw);
    s.input=input;s.raw=stream;s.device=id;
    list();
  }
  mic.onchange=async()=>{
    const s=session;
    if(!s?.id){saveMic();return}
    mic.disabled=true;el('micError').textContent='';
    try{await capture(s);if(session===s)saveMic()}
    catch{if(session===s){mic.value=s.device;el('micError').textContent='Не удалось переключить микрофон. Остался предыдущий.'}}
    finally{if(session===s)mic.disabled=false}
  };
  noise.onchange=async()=>{
    try{localStorage.setItem('watch-noise',noise.value)}catch{}
    const s=session;
    if(!s?.id) return;
    s.gate.port.postMessage(+noise.value);
    const track=s.raw.getAudioTracks()[0];
    try{
      await track.applyConstraints({echoCancellation:true,noiseSuppression:noise.value!=='0',autoGainControl:false});
    }catch{el('micError').textContent='Браузер не изменил встроенное подавление шума. Фильтр пауз работает.'}
  };
  async function join(){
    if(!online || session) return;
    if(!devices?.getUserMedia){info='Браузер не поддерживает доступ к микрофону.';show();return}
    const s=session={muted:false,id:''};
    joinTimer=setTimeout(()=>{if(session===s) leave('Не удалось включить микрофон. Проверьте разрешение и попробуйте снова.')},25000);
    mic.disabled=noise.disabled=true;info='';show();
    try{
      s.ctx=new AudioContext();
      await s.ctx.resume();
      if(session!==s)return;
      await s.ctx.audioWorklet.addModule('./gate.js');
      if(session!==s) return;
      s.gate=new AudioWorkletNode(s.ctx,'speech-gate',{channelCount:1,channelCountMode:'explicit',outputChannelCount:[1]});
      s.gate.port.postMessage(+noise.value);
      s.out=s.ctx.createMediaStreamDestination();
      s.gate.connect(s.out);
      await capture(s);
      if(session!==s) return;
      clearTimeout(joinTimer);s.id=token();mic.disabled=noise.disabled=false;
      report();connect();show();
    }catch(e){
      if(session===s)leave(e.name==='NotAllowedError'?'Разрешите микрофон в настройках сайта и войдите снова.':
        e.name==='NotFoundError' || e.name==='OverconstrainedError'?'Микрофон не найден. Выберите другой в настройках.':
        'Не удалось включить микрофон. Проверьте устройство и поддержку Web Audio.');
    }
  }
  btn.onclick=()=>{
    if(!session) return join();
    if(!session.id) return;
    session.muted=!session.muted;
    for(const stream of [session.raw,session.out.stream])
      stream.getAudioTracks().forEach(track=>track.enabled=!session.muted);
    report();show();
  };
  hang.onclick=()=>leave();
  return {
    online(value){
      online=value;
      if(!online){other='';leave()}else show();
    },
    receive(m){
      if(typeof m.id!=='string' || (m.id && !/^[a-f0-9]{32}$/.test(m.id))) return;
      if(other && other!==m.id) disconnect();
      other=m.id;otherMuted=!!m.muted;
      connect();show();
    },
    answer(c,member){
      if(isHost() || !member || !session?.id || link || c.metadata?.id!==session.id){c.close();return}
      hook(c);c.answer(session.out.stream);
    }
  };
}

