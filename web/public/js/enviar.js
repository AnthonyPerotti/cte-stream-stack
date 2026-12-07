// Envia várias câmeras, microfones e a tela deste computador para o servidor,
// tudo em uma única página. Cada fonte é uma conexão WebRTC (WHIP) separada,
// com seu próprio nome: o MediaMTX disponibiliza cada uma ao OBS em
// rtsp://mediamtx:8554/<nome>. Se uma fonte cair, só ela reconecta.
'use strict';

const $ = (id) => document.getElementById(id);

const global = {
  pass: $('pass'),
  bitrate: $('bitrate'),
  codec: $('codec'),
  net: $('net'),
  add: $('add'),
  startAll: $('start-all'),
  stopAll: $('stop-all'),
  hint: $('global-hint'),
  slots: $('slots'),
  template: $('slot-template'),
};

const isFirefox = /firefox/i.test(navigator.userAgent);
const STORAGE_KEY = 'cte-enviar-v2';

let cameras = [];   // dispositivos de vídeo
let mics = [];      // dispositivos de áudio
let audioCtx = null;
const slots = [];

// ---------- Utilidades ----------

function authHeader() {
  return 'Basic ' + btoa('cte:' + global.pass.value);
}

// Chrome/Edge codificam H.264 pela placa de vídeo; no Firefox o H.264 depende
// do plugin OpenH264, que pode não estar instalado, então lá o padrão é VP8.
function chosenCodec() {
  if (global.codec.value !== 'auto') return global.codec.value;
  return isFirefox ? 'vp8' : 'h264';
}

function preferCodec(transceiver) {
  if (!RTCRtpSender.getCapabilities || !transceiver.setCodecPreferences) return;
  const mime = 'video/' + chosenCodec();
  const codecs = RTCRtpSender.getCapabilities('video').codecs;
  const first = codecs.filter((c) => c.mimeType.toLowerCase() === mime);
  const others = codecs.filter((c) => c.mimeType.toLowerCase() !== mime);
  if (first.length) transceiver.setCodecPreferences([...first, ...others]);
}

// Opus em estéreo e com mais qualidade (padrão do navegador é mono ~32 kbps)
function tuneOpus(sdp) {
  return sdp.replace(/a=fmtp:(\d+) (.*minptime=\d+.*)/g, (line, pt, params) => {
    if (!sdp.includes(`a=rtpmap:${pt} opus/48000`)) return line;
    return `a=fmtp:${pt} ${params};stereo=1;sprop-stereo=1;maxaveragebitrate=128000`;
  });
}

// Modo TCP: remove do SDP do servidor os candidatos UDP, forçando a mídia por TCP.
// Em UDP, pacotes perdidos no caminho (Tailscale, Wi-Fi, rede entre prédios)
// corrompem a imagem até o próximo quadro-chave; por TCP eles são reenviados.
function filterCandidates(sdp) {
  if (global.net.value !== 'tcp') return sdp;
  const lines = sdp.split('\r\n');
  const isUdp = (l) => l.startsWith('a=candidate:') && / udp /i.test(l);
  const hasTcp = lines.some((l) => l.startsWith('a=candidate:') && / tcp /i.test(l));
  if (!hasTcp) return sdp;
  return lines.filter((l) => !isUdp(l)).join('\r\n');
}

function waitIceGathering(conn, timeoutMs = 3000) {
  if (conn.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      conn.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => conn.iceGatheringState === 'complete' && done();
    conn.addEventListener('icegatheringstatechange', check);
    setTimeout(done, timeoutMs);
  });
}

function resolveSessionUrl(location) {
  if (!location) return null;
  // O MediaMTX responde com caminho relativo a ele; o Caddy publica em /webrtc/
  if (location.startsWith('/') && !location.startsWith('/webrtc/')) location = '/webrtc' + location;
  return new URL(location, window.location.href).toString();
}

function fillDeviceSelect(select, devices, kind, current) {
  select.innerHTML = '';
  if (kind === 'mic') select.add(new Option('Sem microfone', 'none'));
  devices.forEach((d, i) => {
    const label = d.label || (kind === 'mic' ? `Microfone ${i + 1}` : `Câmera ${i + 1}`);
    select.add(new Option(label, d.deviceId));
  });
  if (kind === 'camera' && !devices.length) select.add(new Option('Nenhuma câmera encontrada', ''));
  if (current && [...select.options].some((o) => o.value === current)) select.value = current;
}

function nextFreeName(prefix) {
  const used = new Set(slots.map((s) => s.name()));
  for (let i = 1; ; i++) {
    if (!used.has(prefix + i)) return prefix + i;
  }
}

// ---------- Uma fonte ----------

class Slot {
  constructor(cfg = {}) {
    const node = global.template.content.firstElementChild.cloneNode(true);
    const q = (sel) => node.querySelector(sel);
    this.el = {
      root: node,
      name: q('.name'),
      dot: q('.dot'),
      remove: q('.remove'),
      video: q('video'),
      meterBar: q('.meter-bar'),
      source: q('.source'),
      cameraOpts: q('.camera-opts'),
      camera: q('.camera'),
      resolution: q('.resolution'),
      fpsOpts: q('.fps-opts'),
      fps: q('.fps'),
      mic: q('.mic'),
      rawAudio: q('.raw-audio'),
      screenOpts: q('.screen-opts'),
      screenAudio: q('.screen-audio'),
      toggle: q('.toggle'),
      status: q('.status-text'),
      stats: q('.stats'),
      obsUrl: q('.obs-url'),
    };

    this.stream = null;
    this.extraTracks = []; // faixas originais quando o áudio é mixado (tela + microfone)
    this.mixCtx = null;
    this.pc = null;
    this.sessionUrl = null;
    this.sending = false;
    this.retryTimer = null;
    this.statsTimer = null;
    this.meterRaf = null;
    this.analyser = null;
    this.lastBytes = 0;
    this.lastTime = 0;
    this.connectedAt = 0;

    const e = this.el;
    e.source.value = cfg.source || 'camera';
    e.resolution.value = cfg.resolution || '1280x720';
    e.fps.value = cfg.fps || '30';
    e.rawAudio.checked = cfg.rawAudio !== false;
    e.screenAudio.checked = cfg.screenAudio !== false;
    e.name.value = cfg.name || nextFreeName(e.source.value === 'none' ? 'audio' : 'cam');
    this.fillDevices(cfg.camera, cfg.mic);
    this.updateLayout();

    e.source.addEventListener('change', () => {
      this.updateLayout();
      this.refreshPreview();
      saveConfig();
    });
    for (const el of [e.camera, e.resolution, e.fps, e.mic, e.rawAudio, e.screenAudio]) {
      el.addEventListener('change', () => {
        this.refreshPreview();
        saveConfig();
      });
    }
    e.name.addEventListener('input', () => {
      this.updateLayout();
      saveConfig();
    });
    e.toggle.addEventListener('click', () => (this.sending ? this.stop() : this.start()));
    e.remove.addEventListener('click', () => removeSlot(this));

    global.slots.appendChild(node);
    this.refreshPreview();
  }

  name() {
    return this.el.name.value.trim();
  }

  config() {
    const e = this.el;
    return {
      name: e.name.value,
      source: e.source.value,
      camera: e.camera.value,
      resolution: e.resolution.value,
      fps: e.fps.value,
      mic: e.mic.value,
      rawAudio: e.rawAudio.checked,
      screenAudio: e.screenAudio.checked,
    };
  }

  fillDevices(camera, mic) {
    const e = this.el;
    fillDeviceSelect(e.camera, cameras, 'camera', camera || e.camera.value);
    // Por padrão: microfone na primeira fonte de vídeo, nenhum nas demais
    let micValue = mic || e.mic.value;
    if (!micValue) micValue = slots.length === 0 && mics.length ? mics[0].deviceId : 'none';
    fillDeviceSelect(e.mic, mics, 'mic', micValue);
  }

  updateLayout() {
    const e = this.el;
    e.cameraOpts.hidden = e.source.value !== 'camera';
    e.screenOpts.hidden = e.source.value !== 'screen';
    e.fpsOpts.hidden = e.source.value === 'none';
    e.root.classList.toggle('no-video', e.source.value === 'none');
    e.obsUrl.textContent = 'rtsp://mediamtx:8554/' + (this.name() || '<nome>');
  }

  setStatus(text, level = '') {
    this.el.status.textContent = text;
    this.el.dot.className = 'dot' + (level ? ' ' + level : '');
  }

  lock(locked) {
    const e = this.el;
    for (const el of [e.name, e.source, e.camera, e.resolution, e.fps, e.mic, e.rawAudio, e.screenAudio, e.remove]) el.disabled = locked;
    e.toggle.textContent = locked ? 'Parar' : 'Iniciar';
    e.toggle.classList.toggle('stop', locked);
  }

  audioConstraints() {
    const e = this.el;
    if (e.mic.value === 'none') return false;
    const c = { deviceId: { exact: e.mic.value } };
    if (e.rawAudio.checked) {
      Object.assign(c, { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 });
    }
    return c;
  }

  async getMedia() {
    const e = this.el;
    const audio = this.audioConstraints();
    const tracks = [];
    const fps = Number(e.fps.value) || 30;

    if (e.source.value === 'camera') {
      const [w, h] = e.resolution.value.split('x').map(Number);
      const video = e.camera.value
        ? { deviceId: { exact: e.camera.value }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: fps, max: fps } }
        : false;
      if (video || audio) {
        const s = await navigator.mediaDevices.getUserMedia({ video, audio });
        tracks.push(...s.getTracks());
      }
    } else if (e.source.value === 'screen') {
      // Áudio da tela: o navegador mostra "Compartilhar áudio" ao escolher a aba
      // ou a tela inteira (e a janela, onde ele permitir)
      const wantScreenAudio = e.screenAudio.checked;
      const s = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: fps, max: fps } },
        audio: wantScreenAudio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
        systemAudio: wantScreenAudio ? 'include' : 'exclude',
        windowAudio: wantScreenAudio ? 'window' : 'exclude',
      });
      // A tela vem marcada como "detalhe" e o WebRTC corta os quadros para manter a
      // nitidez (fica em ~30). Acima de 30 fps, pede prioridade para o movimento.
      for (const t of s.getVideoTracks()) {
        if (fps > 30 && 'contentHint' in t) t.contentHint = 'motion';
        tracks.push(t);
      }
      const screenTrack = s.getAudioTracks()[0];
      const micTrack = audio ? (await navigator.mediaDevices.getUserMedia({ audio })).getAudioTracks()[0] : null;
      if (screenTrack && micTrack) tracks.push(this.mixAudio([screenTrack, micTrack]));
      else if (screenTrack || micTrack) tracks.push(screenTrack || micTrack);
      this.screenAudioMissing = wantScreenAudio && !screenTrack;
    } else if (audio) {
      const s = await navigator.mediaDevices.getUserMedia({ audio });
      tracks.push(...s.getAudioTracks());
    }
    return new MediaStream(tracks);
  }

  // Junta o áudio da tela e o do microfone numa faixa só (o OBS lê uma faixa de áudio por fonte)
  mixAudio(inputs) {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2;
    for (const t of inputs) ctx.createMediaStreamSource(new MediaStream([t])).connect(dest);
    this.mixCtx = ctx;
    this.extraTracks = inputs;
    return dest.stream.getAudioTracks()[0];
  }

  releaseMedia() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.extraTracks.forEach((t) => t.stop());
    this.extraTracks = [];
    if (this.mixCtx) this.mixCtx.close().catch(() => {});
    this.mixCtx = null;
    this.stream = null;
    this.el.video.srcObject = null;
    this.stopMeter();
  }

  async refreshPreview() {
    if (this.sending) return;
    this.releaseMedia();
    if (this.el.source.value === 'screen') {
      this.setStatus('A tela será escolhida ao iniciar');
      return;
    }
    try {
      this.stream = await this.getMedia();
      this.el.video.srcObject = this.stream;
      this.startMeter();
      this.setStatus('Parado');
    } catch (err) {
      this.setStatus('Não foi possível abrir o dispositivo: ' + err.message, 'err');
    }
  }

  // Medidor de nível do microfone (útil para conferir o sinal da mesa de som)
  startMeter() {
    this.stopMeter();
    const track = this.stream && this.stream.getAudioTracks()[0];
    if (!track) return;
    try {
      if (!audioCtx) audioCtx = new AudioContext();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const src = audioCtx.createMediaStreamSource(new MediaStream([track]));
      this.analyser = audioCtx.createAnalyser();
      this.analyser.fftSize = 1024;
      src.connect(this.analyser);
      const buf = new Float32Array(this.analyser.fftSize);
      const tick = () => {
        this.analyser.getFloatTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v));
        const db = 20 * Math.log10(peak || 1e-6); // -60 dB .. 0 dB
        const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
        this.el.meterBar.style.width = pct + '%';
        this.meterRaf = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      /* sem medidor */
    }
  }

  stopMeter() {
    if (this.meterRaf) cancelAnimationFrame(this.meterRaf);
    this.meterRaf = null;
    this.analyser = null;
    this.el.meterBar.style.width = '0';
  }

  async connect() {
    const name = this.name();
    this.pc = new RTCPeerConnection({ iceServers: [] });
    const pc = this.pc;

    for (const track of this.stream.getTracks()) {
      const tr = pc.addTransceiver(track, { direction: 'sendonly', streams: [this.stream] });
      if (track.kind === 'video') preferCodec(tr);
    }

    pc.addEventListener('connectionstatechange', () => {
      if (pc !== this.pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        this.connectedAt = Date.now();
        this.setStatus('Enviando', 'ok');
      } else if (st === 'connecting') this.setStatus('Conectando…', 'warn');
      else if (st === 'disconnected') this.setStatus('Conexão instável…', 'warn');
      else if (st === 'failed') this.scheduleRetry('Conexão perdida');
    });

    const offer = await pc.createOffer();
    await pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(offer.sdp) });
    await waitIceGathering(pc);

    const res = await fetch(`webrtc/${encodeURIComponent(name)}/whip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp', Authorization: authHeader() },
      body: pc.localDescription.sdp,
    });

    if (res.status === 401) throw Object.assign(new Error('Senha de envio incorreta'), { fatal: true });
    if (res.status === 400 && /already|publishing/i.test(await res.clone().text())) {
      throw Object.assign(new Error(`Já existe um envio com o nome "${name}"`), { fatal: true });
    }
    if (!res.ok) throw new Error(`Servidor respondeu ${res.status}: ${(await res.text()).trim()}`);

    this.sessionUrl = resolveSessionUrl(res.headers.get('Location'));
    await pc.setRemoteDescription({ type: 'answer', sdp: filterCandidates(await res.text()) });
    await this.applyBitrate();
  }

  async applyBitrate() {
    if (!this.pc) return;
    const sender = this.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (!sender) return;
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) params.encodings = [{}];
    params.encodings[0].maxBitrate = Number(global.bitrate.value) * 1000;
    params.encodings[0].maxFramerate = Number(this.el.fps.value) || 30;
    // Tela a 30 fps ou menos: guarda a nitidez do texto. Acima disso: segura os quadros.
    const fps = Number(this.el.fps.value) || 30;
    params.degradationPreference = this.el.source.value === 'screen' && fps <= 30 ? 'maintain-resolution' : 'balanced';
    try {
      await sender.setParameters(params);
    } catch {
      /* navegador sem suporte: segue com o padrão */
    }
  }

  closeSession() {
    if (this.sessionUrl) {
      const url = this.sessionUrl;
      this.sessionUrl = null;
      fetch(url, { method: 'DELETE', headers: { Authorization: authHeader() } }).catch(() => {});
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
  }

  scheduleRetry(reason) {
    if (!this.sending) return;
    this.setStatus(reason + ' — tentando de novo em 3 s', 'err');
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(async () => {
      this.closeSession();
      if (!this.sending) return;
      try {
        await this.connect();
      } catch (err) {
        if (err.fatal) return this.failStop(err.message);
        this.scheduleRetry(err.message);
      }
    }, 3000);
  }

  async updateStats() {
    if (!this.pc) {
      this.el.stats.textContent = '';
      return;
    }
    const report = await this.pc.getStats();
    let text = '';
    let hasVideo = false;
    report.forEach((s) => {
      if (s.type !== 'outbound-rtp' || s.kind !== 'video') return;
      hasVideo = true;
      const now = s.timestamp;
      if (this.lastTime) {
        const kbps = Math.round(((s.bytesSent - this.lastBytes) * 8) / (now - this.lastTime));
        text = `${s.frameWidth || '?'}×${s.frameHeight || '?'} · ${Math.round(s.framesPerSecond || 0)} fps · ${kbps} kbps`;
        // Pediu 60 e está saindo bem menos: a câmera (ou a tela) não entrega isso
        const want = Number(this.el.fps.value) || 30;
        const track = this.stream && this.stream.getVideoTracks()[0];
        // Quadros que a câmera/tela realmente entrega (a configuração só diz o pedido)
        let camFps = 0;
        if (s.mediaSourceId) {
          const src = report.get(s.mediaSourceId);
          if (src && src.framesPerSecond) camFps = Math.round(src.framesPerSecond);
        }
        if (!camFps && track && track.getSettings) camFps = Math.round(track.getSettings().frameRate || 0);
        if (camFps && camFps < want * 0.8) {
          text += this.el.source.value === 'screen'
            ? ` · a tela entrega ${camFps} fps (só manda quadro novo quando a imagem muda)`
            : ` · a câmera entrega só ${camFps} fps nesta resolução`;
        }
        if (s.qualityLimitationReason && s.qualityLimitationReason !== 'none') {
          const why = { cpu: 'CPU', bandwidth: 'rede' }[s.qualityLimitationReason] || s.qualityLimitationReason;
          text += ` · limitado por ${why}`;
        }
        // Conectado há mais de 5 s e nenhum vídeo saindo: o codec não funciona neste navegador
        if (kbps === 0 && this.connectedAt && Date.now() - this.connectedAt > 5000) {
          this.setStatus('O vídeo não está saindo. Pare, troque o codec de vídeo e inicie de novo', 'err');
        } else if (kbps > 0 && this.pc.connectionState === 'connected') {
          this.setStatus('Enviando', 'ok');
        }
      }
      this.lastBytes = s.bytesSent;
      this.lastTime = now;
    });
    if (!hasVideo && this.pc.connectionState === 'connected') text = 'Enviando áudio';
    if (this.el.source.value === 'screen' && this.screenAudioMissing) {
      text += ' · Sem áudio da tela: pare e escolha de novo marcando "Compartilhar áudio" (numa aba ou na tela inteira)';
    }
    this.el.stats.textContent = text;
  }

  async start() {
    const name = this.name();
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      this.setStatus('Nome: use só letras, números, - e _', 'err');
      return;
    }
    if (slots.some((s) => s !== this && s.name() === name)) {
      this.setStatus(`Outra fonte já usa o nome "${name}"`, 'err');
      return;
    }
    if (!global.pass.value) {
      this.setStatus('Informe a senha de envio no topo da página', 'err');
      global.pass.focus();
      return;
    }

    saveConfig();
    this.el.toggle.disabled = true;
    this.setStatus('Preparando…', 'warn');

    try {
      if (!this.stream || this.el.source.value === 'screen') {
        this.releaseMedia();
        this.stream = await this.getMedia();
        this.el.video.srcObject = this.stream;
        this.startMeter();
      }
      if (!this.stream.getTracks().length) {
        throw Object.assign(new Error('Nada para enviar: escolha vídeo ou microfone'), { fatal: true });
      }
      // Se o compartilhamento de tela for encerrado pelo navegador, para esta fonte
      this.stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => this.sending && this.stop()));

      this.sending = true;
      this.lock(true);
      this.lastBytes = 0;
      this.lastTime = 0;
      this.connectedAt = 0;
      this.statsTimer = setInterval(() => this.updateStats(), 2000);
      await this.connect();
    } catch (err) {
      if (this.sending && !err.fatal) this.scheduleRetry(err.message);
      else this.failStop(err.message);
    } finally {
      this.el.toggle.disabled = false;
    }
  }

  failStop(message) {
    this.stop();
    this.setStatus(message, 'err');
  }

  stop() {
    this.sending = false;
    clearTimeout(this.retryTimer);
    clearInterval(this.statsTimer);
    this.closeSession();
    this.lock(false);
    this.el.stats.textContent = '';
    this.setStatus('Parado');
  }

  destroy() {
    this.stop();
    this.releaseMedia();
    this.el.root.remove();
  }
}

// ---------- Lista de fontes ----------

function addSlot(cfg) {
  const slot = new Slot(cfg);
  slots.push(slot);
  saveConfig();
  return slot;
}

function removeSlot(slot) {
  if (slots.length === 1) {
    slot.setStatus('Mantenha pelo menos uma fonte', 'warn');
    return;
  }
  slot.destroy();
  slots.splice(slots.indexOf(slot), 1);
  saveConfig();
}

function saveConfig() {
  const cfg = {
    bitrate: global.bitrate.value,
    codec: global.codec.value,
    net: global.net.value,
    slots: slots.map((s) => s.config()),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

function loadConfig() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

async function listDevices() {
  // Pede permissão uma vez para o navegador mostrar o nome dos dispositivos
  try {
    const tmp = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    tmp.getTracks().forEach((t) => t.stop());
  } catch {
    try {
      const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
      tmp.getTracks().forEach((t) => t.stop());
    } catch {
      /* sem permissão: a lista vem sem nomes */
    }
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  cameras = devices.filter((d) => d.kind === 'videoinput');
  mics = devices.filter((d) => d.kind === 'audioinput');
}

async function init() {
  if (!window.isSecureContext || !navigator.mediaDevices) {
    global.hint.textContent = 'Abra esta página por HTTPS para usar câmera e microfone.';
    global.startAll.disabled = true;
    global.add.disabled = true;
    return;
  }

  if (isFirefox) {
    global.hint.textContent =
      'Dica: no Firefox o vídeo é codificado pelo processador (VP8). Em computadores fracos, use Chrome ou Edge, que codificam H.264 pela placa de vídeo.';
  }

  const cfg = loadConfig();
  if (cfg.bitrate) global.bitrate.value = cfg.bitrate;
  if (cfg.codec) global.codec.value = cfg.codec;
  if (cfg.net) global.net.value = cfg.net;

  await listDevices();
  const saved = Array.isArray(cfg.slots) && cfg.slots.length ? cfg.slots : [{ name: 'cam1' }];
  saved.forEach((s) => addSlot(s));

  global.add.addEventListener('click', () => addSlot({ mic: 'none' }));
  global.startAll.addEventListener('click', () => {
    slots.filter((s) => !s.sending).forEach((s) => s.start());
  });
  global.stopAll.addEventListener('click', () => slots.forEach((s) => s.sending && s.stop()));
  global.bitrate.addEventListener('change', () => {
    saveConfig();
    slots.forEach((s) => s.applyBitrate());
  });
  global.codec.addEventListener('change', saveConfig);
  global.net.addEventListener('change', saveConfig);

  // Câmera ou microfone conectado/desconectado: atualiza as listas
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    cameras = devices.filter((d) => d.kind === 'videoinput');
    mics = devices.filter((d) => d.kind === 'audioinput');
    slots.forEach((s) => s.fillDevices());
  });

  window.addEventListener('beforeunload', (e) => {
    if (slots.some((s) => s.sending)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

// Só prepara (e pede acesso à câmera) quando a aba "Enviar" é aberta
window.addEventListener('cte:open-enviar', init, { once: true });
