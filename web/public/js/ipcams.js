// Câmeras IP na aba Enviar. Quem pega o vídeo e controla o PTZ é o CTE Agente
// aberto neste mesmo computador (http://127.0.0.1:3738); esta parte da página só
// conversa com ele. O agente repassa o vídeo ao servidor, que entrega ao OBS
// como rtsp://mediamtx:8554/<nome>, igual às câmeras do navegador.
'use strict';

(function () {
  const AGENT = 'http://127.0.0.1:3738';
  const byId = (id) => document.getElementById(id);
  const NAME_RE = /^[A-Za-z0-9_-]+$/;
  const TYPES = { datavideo: 'Datavideo', 'generic-onvif': 'ONVIF' };
  const STATES = {
    enviando: ['ok', 'Enviando para o servidor'],
    conectando: ['warn', 'Conectando…'],
    erro: ['err', 'Com problema'],
    parado: ['', 'Parado'],
  };

  let found = false;
  let settings = null;
  const cards = new Map(); // cameraId -> elementos

  async function agent(path, opts = {}, timeoutMs = 4000) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(AGENT + path, {
        ...opts,
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `O agente respondeu ${r.status}`);
      return j;
    } finally {
      clearTimeout(t);
    }
  }

  function setAgentState(kind, text) {
    byId('agent-dot').className = 'dot ' + kind;
    byId('agent-state').textContent = text;
  }

  // ---------- Encontrar o agente ----------

  async function detect() {
    try {
      settings = await agent('/api/agent/settings', {}, 1500);
      if (settings.agent !== 'cte-agente') throw new Error('não é o CTE Agente');
      if (!found) {
        found = true;
        byId('agent-missing').hidden = true;
        byId('agent-ok').hidden = false;
      }
      setAgentState('ok', `CTE Agente aberto neste computador (versão ${settings.version})`);
      await refresh();
    } catch (e) {
      if (found || byId('agent-missing').hidden) {
        found = false;
        byId('agent-ok').hidden = true;
        byId('agent-missing').hidden = false;
        select(null);
        cards.clear();
        byId('ipcam-list').replaceChildren();
      }
      setAgentState('', 'CTE Agente não está aberto neste computador');
    }
  }

  // ---------- Lista de câmeras ----------

  // Seguir pessoa (tracking): só aparece em agentes que já têm a função
  let tracking = null; // { cameraId: status } ou null se o agente não tem
  let trackSettings = null;

  async function refreshTracking() {
    try {
      const r = await agent('/api/tracking');
      tracking = Object.fromEntries((r.trackers || []).map((t) => [t.cameraId, t]));
      if (!trackSettings) trackSettings = await agent('/api/tracking/settings');
    } catch (e) {
      tracking = null;
    }
    for (const c of cards.values()) updateTracking(c);
  }

  function updateTracking(c) {
    const has = tracking !== null;
    c.trackRow.hidden = !has;
    c.trackOpts.hidden = !has;
    if (!has) return;
    const t = tracking[c.cam.id];
    if (c.trackBusy) return;
    c.track.classList.toggle('on', !!t);
    c.track.textContent = t ? 'Parar de seguir' : 'Seguir pessoa';
    let s = '';
    if (t) {
      if (t.error) s = t.error;
      else if (t.target) s = `seguindo · ${t.people.length} pessoa(s) · ${t.fps} quadros/s`;
      else s = `procurando pessoa… · ${t.fps} quadros/s`;
    }
    c.trackStatus.textContent = s;
    if (trackSettings && !c.trackFilled) {
      c.trackFilled = true;
      c.root.querySelectorAll('[data-track]').forEach((input) => {
        input.value = trackSettings[input.dataset.track];
        showTrackValue(input);
      });
    }
  }

  function showTrackValue(input) {
    const v = Number(input.value);
    input.nextElementSibling.textContent = input.dataset.track === 'maxSpeed' ? String(v) : Math.round(v * 100) + '%';
  }

  setInterval(() => {
    if (found && tracking && Object.keys(tracking).length) refreshTracking();
  }, 1000);

  async function refresh() {
    const [{ cameras }, { relays }] = await Promise.all([agent('/api/cameras'), agent('/api/relay')]);
    refreshTracking();
    const relayOf = Object.fromEntries(relays.map((r) => [r.cameraId, r]));
    const list = byId('ipcam-list');

    for (const id of [...cards.keys()]) {
      if (!cameras.some((c) => c.id === id)) {
        if (selected === cards.get(id)) select(null);
        cards.get(id).root.remove();
        cards.delete(id);
      }
    }

    if (!cameras.length) {
      list.innerHTML = '<p class="hint">Nenhuma câmera no agente. Adicione pelo IP ou procure na rede.</p>';
      return;
    }
    if (!cards.size) list.replaceChildren();

    cameras.forEach((cam, i) => {
      let c = cards.get(cam.id);
      if (!c) {
        c = buildCard(cam, relayOf[cam.id], i);
        cards.set(cam.id, c);
        list.append(c.root);
      }
      updateCard(c, relayOf[cam.id] || { state: 'parado' });
    });
  }

  function buildCard(cam, relay, index) {
    const root = byId('ipcam-template').content.firstElementChild.cloneNode(true);
    const q = (s) => root.querySelector(s);
    const c = {
      root,
      cam,
      dot: q('.slot-head .dot'),
      name: q('.relay-name'),
      toggle: q('.relay-toggle'),
      status: q('.relay-status'),
      img: q('.ipcam-img'),
      showImg: q('.show-img'),
      saveMode: q('.preset-save'),
      running: false,
    };

    q('.ipcam-title').textContent = `${cam.name} (${cam.ip})`;
    q('.ipcam-kind').textContent = TYPES[cam.type] || cam.type || '';
    c.name.value = (relay && relay.name) || `ipcam${index + 1}`;

    c.toggle.addEventListener('click', () => toggleRelay(c));

    // Clicar no quadro escolhe a câmera que o teclado controla
    root.addEventListener('pointerdown', () => select(c));

    q('.test').addEventListener('click', async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true;
      c.status.textContent = 'Testando a conexão com a câmera…';
      try {
        const r = await agent(`/api/cameras/${cam.id}/test`, { method: 'POST' }, 15000);
        c.status.textContent = r.connected
          ? `Câmera respondeu${r.message ? ': ' + r.message : ''}`
          : `A câmera não respondeu${r.message ? ': ' + r.message : ''} (confira IP, usuário e senha)`;
      } catch (e) {
        c.status.textContent = 'Teste: ' + e.message;
      } finally {
        b.disabled = false;
      }
    });

    q('.remove').addEventListener('click', async () => {
      if (!confirm(`Remover "${cam.name}" do agente?`)) return;
      try {
        await agent(`/api/cameras/${cam.id}`, { method: 'DELETE' });
        await refresh();
      } catch (e) { alert(e.message); }
    });

    // Imagem da câmera (sub-stream leve, só quando pedida: poupa o computador)
    c.showImg.addEventListener('click', () => {
      c.img.hidden = false;
      c.showImg.hidden = true;
      c.img.src = `${AGENT}/api/cameras/${cam.id}/mjpeg?quality=sd&t=${Date.now()}`;
    });
    c.img.addEventListener('click', () => {
      c.img.removeAttribute('src');
      c.img.hidden = true;
      c.showImg.hidden = false;
    });
    c.img.title = 'Clique para esconder a imagem';

    // ---------- PTZ ----------
    const ptz = (path, body) => agent(`/api/ptz/${cam.id}/${path}`, { method: 'POST', body: JSON.stringify(body || {}) })
      .then((r) => {
        if (r && r.success === false) c.status.textContent = 'PTZ: a câmera não aceitou o comando (confira usuário/senha ou se ela tem PTZ)';
        return r;
      })
      .catch((e) => { c.status.textContent = 'PTZ: ' + e.message; });

    // Velocidades: guardadas neste computador, por câmera
    const SPEED_KEY = 'cte-ptz-' + cam.id;
    const saved = JSON.parse(localStorage.getItem(SPEED_KEY) || '{}');
    const speeds = {};
    for (const k of ['pan', 'tilt', 'zoom']) {
      const input = q(`.${k}-speed`);
      const val = q(`.${k}-val`);
      if (saved[k] != null) input.value = saved[k];
      val.textContent = input.value;
      speeds[k] = () => Number(input.value);
      input.addEventListener('input', () => {
        val.textContent = input.value;
        localStorage.setItem(SPEED_KEY, JSON.stringify({ pan: speeds.pan(), tilt: speeds.tilt(), zoom: speeds.zoom() }));
      });
    }

    const flash = (b) => {
      if (!b) return;
      b.classList.add('flash');
      setTimeout(() => b.classList.remove('flash'), 300);
    };

    const focusAuto = q('.focus-auto');
    const focusMode = q('.focus-mode');
    const setFocusMode = (auto) => {
      focusAuto.classList.toggle('active', auto);
      focusMode.textContent = auto ? 'auto' : 'manual';
    };

    // Comandos que o teclado também usa
    c.move = (direction) => ptz('move', { direction, panSpeed: speeds.pan(), tiltSpeed: speeds.tilt() });
    c.stop = () => ptz('stop');
    c.zoom = (action) => ptz('zoom', { action, speed: speeds.zoom() });
    c.zoomStop = () => ptz('zoom', { action: 'stop' });
    c.home = () => { flash(q('.home')); ptz('home'); };
    c.gotoPreset = (n) => {
      flash(c.presetButtons[n]);
      c.status.textContent = `Indo para a posição ${n}`;
      ptz('preset/goto', { preset: n });
    };
    c.setPreset = async (n) => {
      await ptz('preset/set', { preset: n });
      flash(c.presetButtons[n]);
      c.status.textContent = `Posição atual gravada no número ${n}`;
    };

    // Segura o botão para mover, solta para parar
    const hold = (b, start, stop) => {
      b.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        b.setPointerCapture?.(ev.pointerId);
        start();
      });
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
    };

    root.querySelectorAll('[data-dir]').forEach((b) => hold(b, () => c.move(b.dataset.dir), c.stop));
    root.querySelectorAll('[data-zoom]').forEach((b) => hold(b, () => c.zoom(b.dataset.zoom), c.zoomStop));
    root.querySelectorAll('[data-focus]').forEach((b) => hold(b, () => {
      setFocusMode(false);
      ptz('focus', { action: b.dataset.focus, speed: 4 });
    }, () => ptz('focus', { action: 'stop' })));
    focusAuto.addEventListener('click', () => {
      setFocusMode(true);
      ptz('focus', { action: 'autofocus' });
    });

    q('.home').addEventListener('click', c.home);

    const presets = q('.presets');
    c.presetButtons = {};
    for (let n = 1; n <= 9; n++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = n;
      b.title = `Posição ${n} (tecla ${n})`;
      b.addEventListener('click', async () => {
        if (c.saveMode.checked) {
          c.saveMode.checked = false;
          await c.setPreset(n);
        } else {
          c.gotoPreset(n);
        }
      });
      c.presetButtons[n] = b;
      presets.append(b);
    }

    // Outras posições (1 a 255)
    const presetNum = q('.preset-num');
    const otherPreset = () => {
      const n = Number(presetNum.value);
      if (!Number.isInteger(n) || n < 1 || n > 255) {
        c.status.textContent = 'Posição: use um número de 1 a 255';
        return null;
      }
      return n;
    };
    q('.preset-go').addEventListener('click', () => { const n = otherPreset(); if (n) c.gotoPreset(n); });
    q('.preset-set').addEventListener('click', () => { const n = otherPreset(); if (n) c.setPreset(n); });

    // Seguir pessoa
    c.track = q('.track');
    c.trackRow = q('.track-row');
    c.trackOpts = q('.track-opts');
    c.trackStatus = q('.track-status');
    c.toggleTracking = async () => {
      if (!tracking || c.trackBusy) return;
      const on = !!tracking[cam.id];
      c.trackBusy = true;
      c.track.disabled = true;
      if (!on) c.trackStatus.textContent = 'Ligando (a primeira vez carrega a detecção, pode levar alguns segundos)…';
      try {
        await agent(`/api/tracking/${cam.id}/${on ? 'stop' : 'start'}`, { method: 'POST' }, 60000);
      } catch (e) {
        c.trackStatus.textContent = 'Seguir pessoa: ' + e.message;
      } finally {
        c.trackBusy = false;
        c.track.disabled = false;
        await refreshTracking();
      }
    };
    c.track.addEventListener('click', c.toggleTracking);
    let saveTimer = null;
    root.querySelectorAll('[data-track]').forEach((input) => {
      input.addEventListener('input', () => {
        showTrackValue(input);
        clearTimeout(saveTimer);
        saveTimer = setTimeout(async () => {
          try {
            trackSettings = await agent('/api/tracking/settings', { method: 'PUT', body: JSON.stringify({ [input.dataset.track]: Number(input.value) }) });
            for (const o of cards.values()) if (o !== c) o.trackFilled = false;
          } catch (e) { c.trackStatus.textContent = 'Seguir pessoa: ' + e.message; }
        }, 300);
      });
    });
    updateTracking(c);

    return c;
  }

  // ---------- Teclado ----------
  // Controla a câmera escolhida (a última clicada), como no PrismCam.

  let selected = null;
  function select(c) {
    if (selected === c) return;
    if (selected) selected.root.classList.remove('selected');
    selected = c;
    if (c) c.root.classList.add('selected');
  }

  const KEY_DIRS = { arrowup: 'up', w: 'up', arrowdown: 'down', s: 'down', arrowleft: 'left', a: 'left', arrowright: 'right', d: 'right' };
  const ZOOM_IN = ['e', '+', '='];
  const ZOOM_OUT = ['q', '-', '_'];
  const CODE_KEYS = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyQ: 'q', KeyE: 'e', KeyH: 'h', NumpadAdd: '+', NumpadSubtract: '-' };

  function keyOf(ev) {
    const k = (ev.key || '').toLowerCase();
    if (KEY_DIRS[k] || ZOOM_IN.includes(k) || ZOOM_OUT.includes(k) || k === 'h' || k === 'home' || k === 't') return k;
    if (CODE_KEYS[ev.code]) return CODE_KEYS[ev.code];
    if (ev.code === 'KeyT') return 't';
    const d = /^(?:Digit|Numpad)([1-9])$/.exec(ev.code || '');
    if (d) return d[1];
    return /^[1-9]$/.test(k) ? k : null;
  }

  function keyboardActive(ev) {
    if (!selected || !selected.root.isConnected) return false;
    if (byId('view-enviar').hidden) return false;
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return false;
    const t = ev.target;
    return !(t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)));
  }

  let moving = null; // direção em movimento pelo teclado
  let zooming = false;

  window.addEventListener('keydown', (ev) => {
    if (!keyboardActive(ev)) return;
    const k = keyOf(ev);
    if (!k) return;
    ev.preventDefault();
    if (ev.repeat) return;
    const c = selected;
    if (KEY_DIRS[k]) {
      moving = KEY_DIRS[k];
      c.move(moving);
    } else if (ZOOM_IN.includes(k) || ZOOM_OUT.includes(k)) {
      zooming = true;
      c.zoom(ZOOM_IN.includes(k) ? 'zoomin' : 'zoomout');
    } else if (k === 'h' || k === 'home') {
      c.home();
    } else if (k === 't') {
      c.toggleTracking();
    } else {
      c.gotoPreset(Number(k));
    }
  });

  window.addEventListener('keyup', (ev) => {
    if (!selected) return;
    const k = keyOf(ev);
    if (!k) return;
    if (KEY_DIRS[k] && moving === KEY_DIRS[k]) {
      moving = null;
      selected.stop();
    } else if (zooming && (ZOOM_IN.includes(k) || ZOOM_OUT.includes(k))) {
      zooming = false;
      selected.zoomStop();
    }
  });

  // Se a janela perde o foco com uma tecla apertada, para a câmera
  window.addEventListener('blur', () => {
    if (!selected) return;
    if (moving) { moving = null; selected.stop(); }
    if (zooming) { zooming = false; selected.zoomStop(); }
  });

  function updateCard(c, r) {
    const [kind, text] = STATES[r.state] || STATES.parado;
    c.running = r.state !== 'parado';
    c.dot.className = 'dot ' + kind;
    let t = text;
    if (r.state === 'enviando' && r.bitrateKbps) t += ` · ${r.bitrateKbps} kbps`;
    if (r.message) t += ` — ${r.message}`;
    if (r.state === 'enviando') t += ` · no Painel, use + Nova cena de câmera com o nome ${r.name}`;
    c.status.textContent = t;
    c.toggle.textContent = c.running ? 'Parar' : 'Enviar';
    c.toggle.classList.toggle('stop', c.running);
    c.name.disabled = c.running;
    if (r.name && c.running) c.name.value = r.name;
  }

  // Liga/desliga o envio. Antes de ligar, passa ao agente o endereço deste
  // servidor e a senha de envio do topo da página: ninguém precisa configurar
  // o agente à mão.
  async function toggleRelay(c) {
    c.toggle.disabled = true;
    try {
      if (c.running) {
        await agent(`/api/relay/${c.cam.id}/stop`, { method: 'POST' });
      } else {
        const name = c.name.value.trim();
        if (!NAME_RE.test(name)) throw new Error('Nome no OBS: use só letras, números, - e _');
        const pass = byId('pass').value;
        // Página aberta pela ponte do agente (127.0.0.1): o agente já sabe qual é o servidor
        const viaAgent = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
        const host = viaAgent ? settings && settings.host : location.hostname;
        if (!pass && !(settings && settings.hasPass && settings.host === host)) {
          byId('pass').focus();
          throw new Error('Informe a senha de envio no topo da página');
        }
        const patch = { port: 8554, user: 'cte' };
        if (!viaAgent) patch.host = location.hostname;
        if (pass) patch.pass = pass;
        settings = { ...settings, ...(await agent('/api/agent/settings', { method: 'PUT', body: JSON.stringify(patch) })) };
        await agent(`/api/relay/${c.cam.id}/start`, { method: 'POST', body: JSON.stringify({ name }) });
      }
      await refresh();
    } catch (e) {
      c.status.textContent = e.message;
    } finally {
      c.toggle.disabled = false;
    }
  }

  // ---------- Adicionar câmera / procurar na rede ----------

  async function addCamera(ip, name) {
    await agent('/api/cameras', {
      method: 'POST',
      body: JSON.stringify({
        ip,
        name: name || undefined,
        username: byId('ipcam-user').value.trim() || 'admin',
        password: byId('ipcam-pass').value || 'admin',
        type: byId('ipcam-type').value,
      }),
    }, 15000);
    await refresh();
  }

  function msg(text, kind) {
    const m = byId('ipcam-msg');
    m.textContent = text;
    m.className = 'form-msg ' + (kind || '');
  }

  byId('ipcam-add').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const ip = byId('ipcam-ip').value.trim();
    msg('Adicionando…');
    try {
      await addCamera(ip, byId('ipcam-name').value.trim());
      byId('ipcam-ip').value = '';
      byId('ipcam-name').value = '';
      msg(`Câmera ${ip} adicionada`, 'ok-text');
    } catch (e) { msg(e.message, 'err-text'); }
  });

  byId('ipcam-scan').addEventListener('click', async () => {
    const box = byId('scan-results');
    box.replaceChildren();
    try {
      const typed = byId('ipcam-subnet').value.trim().replace(/\.$/, '');
      if (typed && !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(typed)) throw new Error('Rede: use os três primeiros números, ex.: 192.168.0');
      const defaultSubnet = typed || (await agent('/api/network-interfaces')).defaultSubnet;
      if (!typed) byId('ipcam-subnet').value = defaultSubnet;
      const { scanId } = await agent('/api/scan', { method: 'POST', body: JSON.stringify({ subnet: defaultSubnet }) });
      msg(`Procurando câmeras em ${defaultSubnet}.x…`);
      let st;
      do {
        await new Promise((r) => setTimeout(r, 1000));
        st = await agent(`/api/scan/${scanId}`);
        msg(`Procurando câmeras em ${defaultSubnet}.x… ${st.progress}%`);
      } while (st.status !== 'completed');

      const known = new Set([...cards.values()].map((c) => c.cam.ip));
      const fresh = st.found.filter((f) => !known.has(f.ip));
      msg(st.found.length ? `${st.found.length} câmera(s) encontrada(s)` : 'Nenhuma câmera encontrada nesta rede', st.found.length ? 'ok-text' : '');
      for (const f of fresh) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'secondary';
        b.textContent = `+ ${f.name || f.ip}`;
        b.addEventListener('click', async () => {
          b.disabled = true;
          try { await addCamera(f.ip, f.name); b.remove(); } catch (e) { msg(e.message, 'err-text'); b.disabled = false; }
        });
        box.append(b);
      }
    } catch (e) { msg(e.message, 'err-text'); }
  });

  // ---------- Início ----------

  let started = false;
  function start() {
    if (started) return;
    started = true;
    detect();
    setInterval(detect, 3000);
  }

  window.addEventListener('cte:open-enviar', start, { once: true });
})();
