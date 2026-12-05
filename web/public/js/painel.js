// Painel enxuto do OBS: cenas, fontes da cena, áudio, transmissão, gravação e
// prévia. Fala com o OBS pelo obs-websocket, através do Caddy (/obs-ws/).

import { ObsWs, SUB_ALL, SUB_VOLUME_METERS } from './obsws.js';
import { addSourceToScene, createCameraScene, createLayoutScene, nextFreeCamName } from './obsactions.js';

const $ = (sel) => document.querySelector(sel);
const PASS_KEY = 'cte-painel-pass';
const PREVIEW_KEY = 'cte-painel-preview';
const WS_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/obs-ws/`;
// Servidor personalizado, como a equipe já usa no OBS: só a chave muda
const YT_SERVER = 'rtmp://a.rtmp.youtube.com/live2';

const ENCODERS = {
  x264: 'x264 — processador',
  obs_x264: 'x264 — processador',
  qsv: 'Intel Quick Sync — GPU',
  obs_qsv11: 'Intel Quick Sync — GPU',
  obs_qsv11_v2: 'Intel Quick Sync — GPU',
  ffmpeg_vaapi: 'VA-API — GPU',
  ffmpeg_vaapi_tex: 'VA-API — GPU',
  obs_ffmpeg_vaapi_tex: 'VA-API — GPU',
};

let obs = null;
let password = '';
let connected = false;
let reconnectTimer = null;

const state = {
  program: '',
  mixer: new Map(),   // inputName -> { el, kind, dragging, muted, peak }
  stream: { active: false, state: '', lastBytes: 0, lastTime: 0, kbps: 0 },
  record: { active: false, state: '', lastPath: '' },
};

// ---------- Conexão ----------

function setConn(kind, text) {
  $('#conn-dot').className = 'dot ' + kind;
  $('#conn-text').textContent = text;
}

async function connect() {
  clearTimeout(reconnectTimer);
  setConn('warn', 'Conectando…');
  obs = new ObsWs();
  registerEvents(obs);
  try {
    await obs.connect(WS_URL, password, SUB_ALL | SUB_VOLUME_METERS);
  } catch (e) {
    connected = false;
    if (e.code === 4009) {
      localStorage.removeItem(PASS_KEY);
      showLogin('Senha incorreta.');
      setConn('err', 'Senha incorreta');
    } else if ($('#painel').hidden) {
      showLogin('Não foi possível conectar ao OBS. Ele está ligado?');
      setConn('err', 'Sem conexão');
    } else {
      scheduleReconnect();
    }
    return;
  }
  connected = true;
  setConn('ok', 'Conectado');
  $('#login').hidden = true;
  $('#painel').hidden = false;
  await loadAll();
}

function scheduleReconnect() {
  setConn('warn', 'Sem conexão com o OBS — tentando de novo…');
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, 3000);
}

function showLogin(msg) {
  $('#painel').hidden = true;
  $('#login').hidden = false;
  $('#login-msg').textContent = msg || '';
  $('#login-btn').disabled = false;
}

$('#login').addEventListener('submit', (ev) => {
  ev.preventDefault();
  password = $('#ws-pass').value;
  if ($('#remember').checked) localStorage.setItem(PASS_KEY, password);
  else localStorage.removeItem(PASS_KEY);
  $('#login-btn').disabled = true;
  $('#login-msg').textContent = 'Conectando…';
  connect();
});

// ---------- Erros visíveis ----------

function report(e) {
  console.error(e);
  alert('O OBS recusou: ' + (e && e.message ? e.message : e));
}

// ---------- Carga inicial ----------

async function loadAll() {
  await Promise.all([loadScenes(), loadMixer(), loadStreamKey(), loadEncoder(), suggestCamName()]);
  await Promise.all([loadItems(), pollOutputs(), pollStats()]);
}

// ---------- Cenas ----------

async function loadScenes() {
  const r = await obs.call('GetSceneList');
  state.program = r.currentProgramSceneName;
  // sceneIndex 0 é a última da lista do OBS: mostramos na mesma ordem dele
  const scenes = [...r.scenes].sort((a, b) => b.sceneIndex - a.sceneIndex);
  const box = $('#scenes');
  box.replaceChildren();
  for (const s of scenes) {
    const b = document.createElement('button');
    b.className = 'scene';
    b.textContent = s.sceneName;
    b.dataset.name = s.sceneName;
    b.addEventListener('click', () => {
      obs.call('SetCurrentProgramScene', { sceneName: s.sceneName }).catch(report);
    });
    box.append(b);
  }
  markProgram();
}

function markProgram() {
  for (const b of $('#scenes').children) b.classList.toggle('active', b.dataset.name === state.program);
  $('#items-scene').textContent = state.program ? `— ${state.program}` : '';
}

// ---------- Fontes da cena (mostrar/ocultar) ----------

async function loadItems() {
  if (!state.program) return;
  const scene = state.program;
  const r = await obs.call('GetSceneItemList', { sceneName: scene });
  if (scene !== state.program) return;
  const box = $('#items');
  box.replaceChildren();
  const items = [...r.sceneItems].sort((a, b) => b.sceneItemIndex - a.sceneItemIndex);
  if (!items.length) box.textContent = 'Cena vazia.';
  for (const it of items) {
    const wrap = document.createElement('span');
    wrap.className = 'item-wrap';

    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'item' + (it.sceneItemEnabled ? ' on' : '');
    b.dataset.id = it.sceneItemId;
    b.title = 'Clique para mostrar/ocultar na cena';
    b.innerHTML = '<span class="eye"></span><span></span>';
    b.lastChild.textContent = it.sourceName;
    b.addEventListener('click', () => {
      const enabled = !b.classList.contains('on');
      obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId: it.sceneItemId, sceneItemEnabled: enabled })
        .catch(report);
    });

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'item-remove';
    x.title = 'Tirar desta cena';
    x.textContent = '✕';
    x.addEventListener('click', () => {
      if (!confirm(`Tirar "${it.sourceName}" da cena "${scene}"?`)) return;
      obs.call('RemoveSceneItem', { sceneName: scene, sceneItemId: it.sceneItemId }).catch(report);
    });

    wrap.append(b, x);
    box.append(wrap);
  }
  await fillAddItem(items.map((it) => it.sourceName));
}

// Lista de "Adicionar à cena": fontes do OBS que ainda não estão nesta cena,
// ou uma nova câmera/microfone pelo nome usado na aba Enviar
async function fillAddItem(inScene) {
  const { inputs } = await obs.call('GetInputList');
  const sel = $('#add-item-select');
  const keep = sel.value;
  sel.replaceChildren();
  for (const i of inputs) {
    if (inScene.includes(i.inputName)) continue;
    sel.append(new Option(i.inputName, i.inputName));
  }
  sel.append(new Option('Nova câmera ou microfone pelo nome…', '__new'));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  $('#add-item-name').hidden = sel.value !== '__new';
}

$('#add-item-select').addEventListener('change', () => {
  $('#add-item-name').hidden = $('#add-item-select').value !== '__new';
  if (!$('#add-item-name').hidden) $('#add-item-name').focus();
});

async function runForm(msgEl, button, fn) {
  msgEl.textContent = '';
  msgEl.className = 'form-msg';
  button.disabled = true;
  try {
    msgEl.textContent = await fn();
    msgEl.classList.add('ok-text');
  } catch (e) {
    msgEl.textContent = e.message;
    msgEl.classList.add('err-text');
  } finally {
    button.disabled = false;
  }
}

$('#add-item-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const scene = state.program;
  const sel = $('#add-item-select').value;
  const name = sel === '__new' ? $('#add-item-name').value.trim() : sel;
  runForm($('#add-item-msg'), ev.submitter || $('#add-item-form button'), async () => {
    if (!name) throw new Error('Escolha uma fonte ou digite um nome');
    await addSourceToScene(obs, scene, name);
    $('#add-item-name').value = '';
    await loadItems();
    return `"${name}" adicionada a "${scene}"`;
  });
});

async function suggestCamName() {
  try {
    $('#new-scene-name').placeholder = await nextFreeCamName(obs);
    await fillLayoutSelects();
  } catch { /* ignora */ }
}

// Câmeras para os modelos: fontes recebidas da aba Enviar (fontes de mídia),
// menos as que têm cara de microfone (audio1, audio2…)
async function fillLayoutSelects() {
  const { inputs } = await obs.call('GetInputList');
  const cams = inputs
    .filter((i) => i.inputKind === 'ffmpeg_source' && !/^(audio|mic)/i.test(i.inputName))
    .map((i) => i.inputName);
  ['#layout-a', '#layout-b'].forEach((sel, idx) => {
    const el = $(sel);
    const keep = el.value;
    el.replaceChildren(...cams.map((n) => new Option(n, n)));
    if (cams.includes(keep)) el.value = keep;
    else if (cams[idx]) el.value = cams[idx];
  });
}

$('#layout-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const layout = $('#layout-type').value;
  const a = $('#layout-a').value;
  const b = $('#layout-b').value;
  runForm($('#layout-msg'), ev.submitter || $('#layout-form button'), async () => {
    const sceneName = await createLayoutScene(obs, layout, a, b);
    return `Cena "${sceneName}" criada`;
  });
});

$('#new-scene-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const input = $('#new-scene-name');
  const name = input.value.trim() || input.placeholder;
  runForm($('#new-scene-msg'), ev.submitter || $('#new-scene-form button'), async () => {
    const sceneName = await createCameraScene(obs, name);
    input.value = '';
    await suggestCamName();
    return `Cena "${sceneName}" criada. Envie com o nome "${name}" na aba Enviar.`;
  });
});

// ---------- Áudio ----------

let mixerReloadTimer = null;
function reloadMixerSoon() {
  clearTimeout(mixerReloadTimer);
  mixerReloadTimer = setTimeout(() => loadMixer().catch(console.error), 300);
}

function dbText(db) {
  return db <= -60 ? '-∞ dB' : `${db.toFixed(1)} dB`;
}

async function loadMixer() {
  const { inputs } = await obs.call('GetInputList');
  const box = $('#mixer');
  const rows = [];
  state.mixer.clear();

  for (const input of inputs) {
    let vol;
    try { vol = await obs.call('GetInputVolume', { inputName: input.inputName }); }
    catch { continue; } // fonte sem áudio
    const { inputMuted } = await obs.call('GetInputMute', { inputName: input.inputName });

    const el = $('#mixer-row').content.firstElementChild.cloneNode(true);
    const entry = { el, kind: input.inputKind, dragging: false, muted: inputMuted, peak: 0 };
    el.querySelector('.mix-name').textContent = input.inputName;

    const slider = el.querySelector('.vol');
    slider.value = Math.max(-60, vol.inputVolumeDb);
    el.querySelector('.mix-db').textContent = dbText(Number(slider.value));
    slider.addEventListener('pointerdown', () => { entry.dragging = true; });
    slider.addEventListener('pointerup', () => { entry.dragging = false; });
    slider.addEventListener('change', () => { entry.dragging = false; });
    slider.addEventListener('input', () => {
      const db = Number(slider.value);
      el.querySelector('.mix-db').textContent = dbText(db);
      obs.call('SetInputVolume', { inputName: input.inputName, inputVolumeDb: db <= -60 ? -100 : db })
        .catch(console.error);
    });

    el.querySelector('.mute').addEventListener('click', () => {
      obs.call('SetInputMute', { inputName: input.inputName, inputMuted: !entry.muted }).catch(report);
    });

    state.mixer.set(input.inputName, entry);
    setMuted(input.inputName, inputMuted);
    rows.push(el);
  }

  box.replaceChildren(...rows);
  if (!rows.length) box.textContent = 'Nenhuma fonte de áudio.';
  pollMedia().catch(console.error);
}

function setMuted(name, muted) {
  const m = state.mixer.get(name);
  if (!m) return;
  m.muted = muted;
  m.el.classList.toggle('muted-row', muted);
  const btn = m.el.querySelector('.mute');
  btn.textContent = muted ? 'Mudo ✓' : 'Mudo';
  btn.classList.toggle('active', muted);
}

// Medidores: os eventos chegam ~20x/s; desenhamos no ritmo da tela
function drawMeters() {
  for (const m of state.mixer.values()) {
    const db = m.peak > 0 ? 20 * Math.log10(m.peak) : -100;
    const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
    m.el.querySelector('.meter-bar').style.width = pct + '%';
  }
  requestAnimationFrame(drawMeters);
}
requestAnimationFrame(drawMeters);

// Situação do sinal de cada câmera/microfone vindo do navegador
const MEDIA_STATES = {
  OBS_MEDIA_STATE_PLAYING: ['ok', 'recebendo'],
  OBS_MEDIA_STATE_OPENING: ['warn', 'abrindo…'],
  OBS_MEDIA_STATE_BUFFERING: ['warn', 'carregando…'],
  OBS_MEDIA_STATE_PAUSED: ['warn', 'pausado'],
};

async function pollMedia() {
  for (const [name, m] of state.mixer) {
    if (m.kind !== 'ffmpeg_source' && m.kind !== 'vlc_source') continue;
    let st = 'OBS_MEDIA_STATE_NONE';
    try { st = (await obs.call('GetMediaInputStatus', { inputName: name })).mediaState; } catch { /* ignora */ }
    const [kind, text] = MEDIA_STATES[st] || ['', 'sem sinal'];
    m.el.querySelector('.media-dot').className = 'dot media-dot ' + kind;
    m.el.querySelector('.mix-signal').textContent = text;
  }
}

// ---------- Transmissão e gravação ----------

function fmtTime(tc) {
  return tc ? tc.split('.')[0] : '00:00:00';
}

function fmtSize(bytes) {
  if (bytes > 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  return (bytes / 1024 ** 2).toFixed(0) + ' MB';
}

async function pollOutputs() {
  const [s, r] = await Promise.all([obs.call('GetStreamStatus'), obs.call('GetRecordStatus')]);

  // Transmissão
  const now = performance.now();
  if (s.outputActive && state.stream.lastTime) {
    const dt = (now - state.stream.lastTime) / 1000;
    if (dt > 0 && s.outputBytes >= state.stream.lastBytes) {
      state.stream.kbps = ((s.outputBytes - state.stream.lastBytes) * 8) / 1000 / dt;
    }
  }
  state.stream.lastBytes = s.outputBytes;
  state.stream.lastTime = now;
  state.stream.active = s.outputActive;

  const sBtn = $('#stream-btn');
  if (s.outputReconnecting) {
    $('#stream-state').textContent = 'Reconectando…';
    $('#stream-state').className = 'out-state warn';
  } else if (s.outputActive) {
    $('#stream-state').textContent = 'AO VIVO ' + fmtTime(s.outputTimecode);
    $('#stream-state').className = 'out-state live';
  } else {
    $('#stream-state').textContent = state.stream.state === 'OBS_WEBSOCKET_OUTPUT_STARTING' ? 'Iniciando…' : 'Fora do ar';
    $('#stream-state').className = 'out-state';
  }
  if (s.outputActive) {
    const lost = s.outputTotalFrames ? (100 * s.outputSkippedFrames / s.outputTotalFrames) : 0;
    $('#stream-info').textContent =
      `${Math.round(state.stream.kbps)} kbps · perdidos ${s.outputSkippedFrames} (${lost.toFixed(1)}%)` +
      (s.outputCongestion > 0.1 ? ' · rede congestionada' : '');
  } else {
    $('#stream-info').textContent = '';
  }
  sBtn.textContent = s.outputActive ? 'Encerrar transmissão' : 'Iniciar transmissão';
  sBtn.classList.toggle('stop', s.outputActive);
  $('#live-badge').hidden = !s.outputActive;

  // Gravação
  state.record.active = r.outputActive;
  const rBtn = $('#rec-btn');
  if (r.outputActive) {
    $('#rec-state').textContent = (r.outputPaused ? 'Pausada ' : 'Gravando ') + fmtTime(r.outputTimecode);
    $('#rec-state').className = 'out-state live';
    $('#rec-info').textContent = fmtSize(r.outputBytes);
  } else {
    $('#rec-state').textContent = 'Parada';
    $('#rec-state').className = 'out-state';
    $('#rec-info').textContent = state.record.lastPath ? 'Último arquivo: ' + state.record.lastPath.split('/').pop() : '';
  }
  rBtn.textContent = r.outputActive ? 'Parar gravação' : 'Gravar';
  rBtn.classList.toggle('stop', r.outputActive);
  $('#rec-badge').hidden = !r.outputActive;
}

$('#stream-btn').addEventListener('click', async () => {
  if (state.stream.active) {
    if (!confirm('Encerrar a transmissão ao vivo?')) return;
    obs.call('StopStream').catch(report);
  } else {
    obs.call('StartStream').catch(report);
  }
});

$('#rec-btn').addEventListener('click', () => {
  if (state.record.active) {
    if (!confirm('Parar a gravação?')) return;
    obs.call('StopRecord').catch(report);
  } else {
    obs.call('StartRecord').catch(report);
  }
});

// ---------- Chave do YouTube e codificador ----------

async function loadStreamKey() {
  const r = await obs.call('GetStreamServiceSettings');
  const st = r.streamServiceSettings || {};
  const where = st.service || st.server || 'servidor personalizado';
  $('#key-state').textContent = st.key ? `configurada (${where})` : 'não configurada';
  $('#key-state').className = st.key ? '' : 'warn-text';
}

$('#yt-save').addEventListener('click', async () => {
  const key = $('#yt-key').value.trim();
  if (!key) { alert('Cole a chave da transmissão do YouTube.'); return; }
  try {
    await obs.call('SetStreamServiceSettings', {
      streamServiceType: 'rtmp_custom',
      streamServiceSettings: { server: YT_SERVER, key, use_auth: false },
    });
    $('#yt-key').value = '';
    await loadStreamKey();
  } catch (e) { report(e); }
});

async function loadEncoder() {
  try {
    const mode = (await obs.call('GetProfileParameter', { parameterCategory: 'Output', parameterName: 'Mode' })).parameterValue;
    const param = mode === 'Advanced'
      ? { parameterCategory: 'AdvOut', parameterName: 'Encoder' }
      : { parameterCategory: 'SimpleOutput', parameterName: 'StreamEncoder' };
    const r = await obs.call('GetProfileParameter', param);
    const enc = r.parameterValue || r.defaultParameterValue || '';
    const text = ENCODERS[enc] || enc;
    $('#encoder-info').textContent = 'Codificador de vídeo: ' + text +
      (/x264/.test(enc) ? '. Para aliviar o processador do servidor, use FFmpeg VAAPI H.264 em Configurações → Saída (modo avançado do OBS).' : '.');
  } catch (e) { console.error(e); }
}

// ---------- Estatísticas ----------

async function pollStats() {
  const s = await obs.call('GetStats');
  const lostRender = s.renderTotalFrames ? 100 * s.renderSkippedFrames / s.renderTotalFrames : 0;
  $('#stats').textContent =
    `OBS: ${s.cpuUsage.toFixed(0)}% CPU · ${s.activeFps.toFixed(0)} fps` +
    (lostRender > 0.5 ? ` · ${lostRender.toFixed(1)}% quadros atrasados` : '') +
    ` · disco livre ${(s.availableDiskSpace / 1024).toFixed(0)} GB`;
}

let tick = 0;
let polling = false;
setInterval(async () => {
  if (!connected || polling) return;
  polling = true;
  tick++;
  try {
    await pollOutputs();
    if (tick % 2 === 0) await Promise.all([pollStats(), pollMedia()]);
  } catch (e) { console.error(e); }
  polling = false;
}, 1000);

// ---------- Prévia (captura do programa) ----------

let previewBusy = false;
async function previewLoop() {
  const rate = Number($('#preview-rate').value);
  $('#preview-off').hidden = rate > 0;
  const visible = !document.hidden && document.body.dataset.view === 'painel';
  if (rate > 0 && connected && visible && state.program && !previewBusy) {
    previewBusy = true;
    try {
      const r = await obs.call('GetSourceScreenshot', {
        sourceName: state.program, imageFormat: 'jpg', imageWidth: 640, imageCompressionQuality: 60,
      });
      $('#preview').src = r.imageData;
    } catch { /* cena trocou no meio do caminho */ }
    previewBusy = false;
  }
  setTimeout(previewLoop, rate > 0 ? rate : 500);
}

$('#preview-rate').value = localStorage.getItem(PREVIEW_KEY) || '500';
$('#preview-rate').addEventListener('change', () => localStorage.setItem(PREVIEW_KEY, $('#preview-rate').value));
previewLoop();

// ---------- Eventos do OBS ----------

function registerEvents(o) {
  o.on('ConnectionClosed', () => {
    connected = false;
    scheduleReconnect();
  });
  o.on('CurrentProgramSceneChanged', (d) => {
    state.program = d.sceneName;
    markProgram();
    loadItems().catch(console.error);
  });
  o.on('SceneListChanged', () => loadScenes().catch(console.error));
  o.on('SceneNameChanged', () => loadScenes().catch(console.error));
  for (const ev of ['SceneItemCreated', 'SceneItemRemoved', 'SceneItemListReindexed']) {
    o.on(ev, (d) => { if (d.sceneName === state.program) loadItems().catch(console.error); });
  }
  o.on('SceneItemEnableStateChanged', (d) => {
    if (d.sceneName !== state.program) return;
    const b = $(`#items .item[data-id="${d.sceneItemId}"]`);
    if (b) b.classList.toggle('on', d.sceneItemEnabled);
  });
  for (const ev of ['InputCreated', 'InputRemoved', 'InputNameChanged']) {
    o.on(ev, () => {
      reloadMixerSoon();
      suggestCamName();
      loadItems().catch(console.error); // atualiza a lista de "Adicionar à cena"
    });
  }
  o.on('InputVolumeChanged', (d) => {
    const m = state.mixer.get(d.inputName);
    if (!m || m.dragging) return;
    const db = Math.max(-60, d.inputVolumeDb);
    m.el.querySelector('.vol').value = db;
    m.el.querySelector('.mix-db').textContent = dbText(db);
  });
  o.on('InputMuteStateChanged', (d) => setMuted(d.inputName, d.inputMuted));
  o.on('InputVolumeMeters', (d) => {
    for (const inp of d.inputs) {
      const m = state.mixer.get(inp.inputName);
      if (!m) continue;
      let peak = 0;
      for (const ch of inp.inputLevelsMul || []) peak = Math.max(peak, ch[1] || 0);
      m.peak = peak;
    }
  });
  o.on('StreamStateChanged', (d) => {
    state.stream.state = d.outputState;
    pollOutputs().catch(console.error);
  });
  o.on('RecordStateChanged', (d) => {
    state.record.state = d.outputState;
    if (d.outputPath) state.record.lastPath = d.outputPath;
    pollOutputs().catch(console.error);
  });
  o.on('CurrentProfileChanged', () => {
    loadEncoder().catch(console.error);
    loadStreamKey().catch(console.error);
  });
}

// ---------- Início ----------

const saved = localStorage.getItem(PASS_KEY);
if (saved) {
  password = saved;
  $('#remember').checked = true;
  $('#login-msg').textContent = 'Conectando…';
  connect();
} else {
  showLogin('');
}
