// Câmeras IP na aba Enviar. Quem pega o vídeo e controla o PTZ é o CTE Agente
// aberto neste mesmo computador (http://127.0.0.1:3738); esta parte da página só
// conversa com ele. O agente repassa o vídeo ao servidor, que entrega ao OBS
// como rtsp://mediamtx:8554/<nome>, igual às câmeras do navegador.
'use strict';

(function () {
  const AGENT = 'http://127.0.0.1:3738';
  const byId = (id) => document.getElementById(id);
  const NAME_RE = /^[A-Za-z0-9_-]+$/;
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
        cards.clear();
        byId('ipcam-list').replaceChildren();
      }
      setAgentState('', 'CTE Agente não está aberto neste computador');
    }
  }

  // ---------- Lista de câmeras ----------

  async function refresh() {
    const [{ cameras }, { relays }] = await Promise.all([agent('/api/cameras'), agent('/api/relay')]);
    const relayOf = Object.fromEntries(relays.map((r) => [r.cameraId, r]));
    const list = byId('ipcam-list');

    for (const id of [...cards.keys()]) {
      if (!cameras.some((c) => c.id === id)) {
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
      speed: q('.ptz-speed'),
      saveMode: q('.preset-save'),
      running: false,
    };

    q('.ipcam-title').textContent = `${cam.name} (${cam.ip})`;
    c.name.value = (relay && relay.name) || `ipcam${index + 1}`;

    c.toggle.addEventListener('click', () => toggleRelay(c));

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

    // PTZ: segura o botão para mover, solta para parar
    const ptz = (path, body) => agent(`/api/ptz/${cam.id}/${path}`, { method: 'POST', body: JSON.stringify(body || {}) })
      .then((r) => {
        if (r && r.success === false) c.status.textContent = 'PTZ: a câmera não aceitou o comando (confira usuário/senha ou se ela tem PTZ)';
        return r;
      })
      .catch((e) => { c.status.textContent = 'PTZ: ' + e.message; });

    root.querySelectorAll('[data-dir]').forEach((b) => {
      const start = (ev) => {
        ev.preventDefault();
        b.setPointerCapture?.(ev.pointerId);
        const s = Number(c.speed.value);
        ptz('move', { direction: b.dataset.dir, panSpeed: s, tiltSpeed: s });
      };
      const stop = () => ptz('stop');
      b.addEventListener('pointerdown', start);
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
    });

    root.querySelectorAll('[data-zoom]').forEach((b) => {
      b.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        b.setPointerCapture?.(ev.pointerId);
        ptz('zoom', { action: b.dataset.zoom, speed: 4 });
      });
      const stop = () => ptz('zoom', { action: 'stop' });
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
    });

    q('.home').addEventListener('click', () => ptz('home'));

    const presets = q('.presets');
    for (let n = 1; n <= 6; n++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = n;
      b.title = `Posição ${n}`;
      b.addEventListener('click', async () => {
        if (c.saveMode.checked) {
          await ptz('preset/set', { preset: n });
          c.saveMode.checked = false;
          c.status.textContent = `Posição atual gravada no botão ${n}`;
        } else {
          ptz('preset/goto', { preset: n });
        }
      });
      presets.append(b);
    }

    return c;
  }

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

  async function addCamera(ip) {
    await agent('/api/cameras', {
      method: 'POST',
      body: JSON.stringify({
        ip,
        username: byId('ipcam-user').value.trim() || 'admin',
        password: byId('ipcam-pass').value || 'admin',
        type: 'datavideo',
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
      await addCamera(ip);
      byId('ipcam-ip').value = '';
      msg(`Câmera ${ip} adicionada`, 'ok-text');
    } catch (e) { msg(e.message, 'err-text'); }
  });

  byId('ipcam-scan').addEventListener('click', async () => {
    const box = byId('scan-results');
    box.replaceChildren();
    try {
      const { defaultSubnet } = await agent('/api/network-interfaces');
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
          try { await addCamera(f.ip); b.remove(); } catch (e) { msg(e.message, 'err-text'); b.disabled = false; }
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
