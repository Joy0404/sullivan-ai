// Short utterances avoid platform limits. Retry an engine interruption once per
// chunk. An explicit stop changes the generation and must never retry.
function speechParts(text) {
  const spoken = String(text).replace(/(\d)\.(?=\d)/g, '$1점');
  const phrases = globalThis.SullivanSpeechProfile?.speechChunks(spoken) || [spoken];
  return phrases.flatMap(phrase => phrase.match(/[\s\S]{1,72}(?:\s+|$)|[\s\S]{1,72}/g) || []);
}

function speakPart(text, options, valid, setCancel, onStart) {
  const synth = globalThis.speechSynthesis;
  return new Promise((resolve, reject) => {
    let timer, utterance, retries = 0, lastProgress;
    function cleanup() {
      clearTimeout(timer);
      if (utterance) utterance.onend = utterance.onerror = utterance.onstart = utterance.onboundary = null;
    }
    const stop = () => {cleanup();resolve();};
    function attempt() {
      if (!valid()) return stop();
      utterance = new SpeechSynthesisUtterance(text);
      Object.assign(utterance, options);
      lastProgress = Date.now();
      const watch = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!valid()) return stop();
          // Drivers may start speaking without sending the start event.
          if ((synth.speaking || synth.pending) && Date.now()-lastProgress < 90000) {watch();return;}
          cleanup();
          synth.cancel();
          failed('synthesis-failed');
        }, 15000);
      };
      function failed(reason) {
        cleanup();
        if (!valid()) return resolve();
        if (retries++ === 0 && ['interrupted','canceled'].includes(reason)) {
          timer = setTimeout(attempt, 100);
        } else reject(new Error(reason));
      }
      utterance.onstart = () => {lastProgress=Date.now();watch();onStart?.();};
      utterance.onboundary = () => {lastProgress=Date.now();watch();};
      utterance.onend = () => {cleanup();resolve();};
      utterance.onerror = event => failed(event.error);
      watch();
      try {synth.resume?.();synth.speak(utterance);} catch (error) {cleanup();reject(error);}
    }
    setCancel(stop);
    attempt();
  });
}

// Speech owns a cancellation generation. Old completion callbacks can never resume a stopped lesson.
export class StudentSpeech {
  constructor(media, settings, output) { this.media = media; this.settings = settings; this.output = output; this.generation = 0; this.active = false; }
  cancel(preserveResume = false) { this.generation++; this.active = false; this.pending?.(); this.pending = null;this.media.cancelPendingPlay?.(); if (!preserveResume) this.resumeIntent = null; globalThis.speechSynthesis?.cancel(); }
  async say(text, {resume = true, purpose='lesson'} = {}) {
    this.beforeSpeak?.(purpose);
    this.cancel(true); const ticket = this.generation; this.active = true;this.purpose=purpose;
    const fence = this.media.fence,intendedPlaying=this.media.wantsPlayback;
    let mediaReady=false;
    try {
    await this.media.claimForSpeech?.();
    if (ticket !== this.generation) return;
    const state = await this.media.state();
    if (ticket !== this.generation) return;
    const wasPlaying = !state.paused || intendedPlaying || (this.resumeIntent?.fence === fence && this.resumeIntent.playing);
    this.resumeIntent = {fence, playing: wasPlaying};
    await this.media.pause(false);
    if (ticket !== this.generation) return;
    mediaReady=true;
    this.output(text,{purpose});
    const settings = this.settings();
    if (settings.reader_mode) {
      this.active = false; this.resumeIntent = null;this.media.wantsPlayback=false; return; // Screen-reader users resume explicitly after reading.
    }
    if(!globalThis.speechSynthesis||!globalThis.SpeechSynthesisUtterance){
      this.output(text,{unavailable:true});
      throw new Error('앱 음성을 사용할 수 없습니다. 읽기 영역에서 내용을 확인하거나 외부 스크린리더를 사용하세요.');
    }
      const chunks=speechParts(text);
      for (const [index,chunk] of chunks.entries()) {
        if (ticket !== this.generation) return;
        const options = {lang:'ko-KR',volume:settings.speech_volume};
        const profile={warm:[1,.99],calm:[.94,.98],clear:[1.02,1.01]}[settings.speech_style]||[1,1];
        const opening=index===0&&chunks.length>1,closing=index===chunks.length-1&&chunks.length>1;
        options.rate=Math.max(.75,Math.min(1.25,settings.speech_rate*profile[0]*(opening?.98:closing?.97:1)));
        options.pitch=Math.max(.8,Math.min(1.2,(settings.speech_pitch||1)*profile[1]*(closing?.98:1)));
        const voices=globalThis.speechSynthesis.getVoices?.()||[];
        const voice=globalThis.SullivanSpeechProfile?.select(voices,settings.voice_uri)||voices.find(v=>v.voiceURI===settings.voice_uri)||voices.find(v=>String(v.lang).toLowerCase().startsWith('ko'));
        if (voice) options.voice = voice;
        await speakPart(chunk, options, () => ticket === this.generation, cancel => {this.pending=cancel;});
        if(ticket === this.generation)this.pending=null;
        if(index<chunks.length-1&&ticket===this.generation)await new Promise(resolve=>{
          const timer=setTimeout(()=>{if(this.pending===cancel)this.pending=null;resolve();},/[.!?]$/.test(chunk)?130:70);
          const cancel=()=>{clearTimeout(timer);resolve();};this.pending=cancel;
        });
      }
      if (ticket === this.generation && this.media.fence === fence && resume && wasPlaying)await this.media.play(fence).catch(error=>{error.mediaFailure=true;throw error;});
      if (ticket === this.generation){this.resumeIntent = null;if(!resume)this.media.wantsPlayback=false;}
    } catch (error) { if (ticket === this.generation) { this.resumeIntent = null;this.media.wantsPlayback=false;if(!mediaReady)error.mediaFailure=true; throw error; } }
    finally { if (ticket === this.generation){this.active = false;this.purpose=null;} }
  }
}

// UI guidance must work before selecting a lecture and without a media lease.
export class StudentAnnouncer {
  constructor(settings, report, busy=()=>false){this.settings=settings;this.report=report;this.busy=busy;this.generation=0;this.utterance=null;}
  cancel(preserve=false){
    this.waitingFocus=null;
    this.waitingStatus=null;
    clearTimeout(this.timer);
    if(this.delegated){
      this.delegated=false;
      this.lessonSpeaker?.cancel(preserve);
    }
    this.generation++;
    if(this.utterance){
      this.stopPart?.();
      this.stopPart=null;
      this.utterance=null;
      globalThis.speechSynthesis?.cancel();
    }
  }
  status(text){
    this.waitingStatus=text;
    this.finishGuidance(this.generation);
  }
  finishGuidance(ticket){
    if(ticket!==this.generation || this.utterance || this.delegated)return;
    if(this.lessonSpeaker?.active){
      clearTimeout(this.timer);
      this.timer=setTimeout(()=>this.finishGuidance(ticket),100);
      return;
    }
    const focus=this.waitingFocus, status=this.waitingStatus;
    this.waitingFocus=null;
    this.waitingStatus=null;
    if(focus){
      this.say(focus);
      this.waitingStatus=status;
    }else if(status)this.say(status);
  }
  say(text,{force=false}={}){
    const settings=this.settings();
    if(settings.reader_mode||(!force&&!settings.focus_voice)||this.busy()||!String(text).trim())return;
    if(!force && (this.utterance||this.delegated)){
      this.waitingFocus=text;
      return;
    }
    if(this.lessonSpeaker?.active && this.lessonSpeaker.purpose==='lesson'){
      this.waitingFocus=text;
      this.finishGuidance(this.generation);
      return;
    }
    this.cancel(true);const ticket=this.generation;
    if(this.lessonReady?.()){
      this.delegated=true;
      this.lessonSpeaker.say(text,{purpose:'guidance'}).catch(error=>{if(ticket===this.generation)this.report(error.message);}).finally(()=>{if(ticket===this.generation){this.delegated=false;this.finishGuidance(ticket);}});return;
    }
    if(!globalThis.speechSynthesis||!globalThis.SpeechSynthesisUtterance){this.report('앱 음성을 지원하지 않는 브라우저입니다. 외부 스크린리더를 사용하세요.');return;}
    this.utterance=true;
    const options={lang:'ko-KR',rate:settings.speech_rate,volume:settings.speech_volume,pitch:settings.speech_pitch||1};
    const voices=speechSynthesis.getVoices?.()||[];
    const voice=globalThis.SullivanSpeechProfile?.select(voices,settings.voice_uri)||voices.find(v=>v.voiceURI===settings.voice_uri)||voices.find(v=>v.lang.toLowerCase().startsWith('ko'));
    if(voice)options.voice=voice;
    const valid=()=>ticket===this.generation;
    const read=async()=>{
      try {
        for(const part of speechParts(text)){
          if(!valid())return;
          await speakPart(part,options,valid,cancel=>{this.stopPart=cancel;},()=>this.report('앱 음성 안내가 켜져 있습니다.'));
        }
      } catch {
        if(valid())this.report('음성을 재생하지 못했습니다. 음성 안내 시작·시험에서 출력 장치를 확인하세요.');
      } finally {
        if(valid()){this.stopPart=null;this.utterance=null;this.finishGuidance(ticket);}
      }
    };
    void read();
  }
}

export function controlDescription(element){
  const plain=node=>{if(node.nodeType===3)return node.nodeValue;if(node.nodeType!==1||node.matches('input,textarea,select,[aria-hidden=true]'))return '';return [...node.childNodes].map(plain).join(' ');};
  const labelled=element.getAttribute('aria-labelledby');
  let label=labelled?labelled.split(/\s+/).map(id=>element.ownerDocument.getElementById(id)?.textContent||'').join(' '):element.getAttribute('aria-label');
  if(!label)label=element.labels?.length?[...element.labels].map(plain).join(' '):plain(element);
  label=label.replace(/\s+/g,' ').trim();
  if(element.type==='checkbox')label+=element.checked?'. 켜짐.':'. 꺼짐.';
  if(element.tagName==='SELECT')label+=`. ${element.selectedOptions[0]?.textContent||''}`;
  const units={speech_rate:'배',speech_volume:'','speech-pitch':'배','video-volume':''};
  const numeric=Object.hasOwn(units,element.name)?element.name:element.id;
  if(element.type==='number'&&Object.hasOwn(units,numeric)&&element.value!==''&&Number.isFinite(Number(element.value)))label+=`. 현재 ${element.value}${units[numeric]}.`;
  if(element.tagName==='SUMMARY')label+=element.parentElement.open?'. 펼쳐짐.':'. 접힘.';
  if(element.getAttribute('aria-pressed')==='true')label+='. 선택됨.';
  if(element.getAttribute('aria-current'))label+='. 현재 항목.';
  if(element.type==='password')label+='. 비밀번호 입력.';
  return label;
}
