const { spawn, spawnSync } = require('child_process');

let ffmpegPath = 'ffmpeg';
try {
  const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
  if (ffmpegInstaller && ffmpegInstaller.path) ffmpegPath = ffmpegInstaller.path;
} catch (e) {
  // Fallback para ffmpeg do sistema
}

const NAME_RE = /^[A-Za-z0-9_-]+$/;

// O FFmpeg antigo (o que vem no @ffmpeg-installer) usa -stimeout no RTSP;
// as versões novas trocaram por -timeout.
let timeoutFlag = null;
function rtspTimeoutFlag() {
  if (timeoutFlag) return timeoutFlag;
  try {
    const out = spawnSync(ffmpegPath, ['-hide_banner', '-h', 'demuxer=rtsp'], { encoding: 'utf-8' });
    timeoutFlag = /-stimeout/.test(out.stdout || '') ? '-stimeout' : '-timeout';
  } catch (e) {
    timeoutFlag = '-stimeout';
  }
  return timeoutFlag;
}

// Esconde usuário e senha de endereços rtsp://usuario:senha@host
function maskCredentials(text) {
  return String(text || '').replace(/(rtsp:\/\/)[^@\/\s]+@/gi, '$1***@');
}

// Traduz as mensagens mais comuns do FFmpeg para o operador, dizendo se o
// problema está na câmera ou no servidor
const KNOWN = /401|Unauthorized|Connection refused|timed out|No route to host|Network is unreachable|already publishing|in use|404|Not Found/i;

// Procura, das últimas linhas de erro para trás, a primeira que se reconhece
function explain(lines, cameraHost, serverHost) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (KNOWN.test(lines[i])) return friendly(lines[i], cameraHost, serverHost);
  }
  return lines.length ? maskCredentials(lines[lines.length - 1]) : '';
}

function friendly(line, cameraHost, serverHost) {
  if (!line) return '';
  let who = '';
  if (cameraHost && line.includes(cameraHost)) who = 'Câmera';
  else if (serverHost && line.includes(serverHost)) who = 'Servidor';
  const pre = who ? `${who}: ` : '';
  if (/401|Unauthorized/i.test(line)) {
    return who === 'Câmera' ? 'Câmera: usuário ou senha da câmera recusados.'
      : who === 'Servidor' ? 'Servidor: senha de envio recusada.'
        : 'Senha recusada (câmera ou servidor).';
  }
  if (/Connection refused/i.test(line)) return `${pre}conexão recusada. Confira o endereço e se o aparelho está ligado.`;
  if (/timed out/i.test(line)) return `${pre}sem resposta (fora de alcance na rede).`;
  if (/No route to host|Network is unreachable/i.test(line)) return `${pre}sem rota de rede até o aparelho.`;
  if (/already publishing|in use/i.test(line)) return 'Já existe um envio com esse nome no servidor.';
  if (/404|Not Found/i.test(line) && who === 'Câmera') return 'Câmera: endereço do vídeo (RTSP) não encontrado.';
  return maskCredentials(line);
}

function hostOf(url) {
  const m = /^[a-z]+:\/\/(?:[^@\/]*@)?([^:\/]+)/i.exec(url || '');
  return m ? m[1] : '';
}

/**
 * RelayManager (CTE Agente)
 * Repassa o vídeo RTSP de uma câmera IP da rede do prédio para o servidor da
 * CTE Stream, sem recodificar o vídeo (o áudio vira AAC). No servidor, o
 * MediaMTX disponibiliza o envio ao OBS em rtsp://mediamtx:8554/<nome>.
 * Se a câmera ou a rede cair, tenta de novo sozinho.
 */
class RelayManager {
  // route(host, port): por onde chegar ao servidor. Com o Tailscale embutido,
  // devolve a porta local do ajudante; lança erro com .wait enquanto ele conecta.
  constructor(cameraManager, { route, getHost } = {}) {
    this.cameraManager = cameraManager;
    this.route = route || ((host, port) => ({ host, port }));
    this.getHost = getHost || (() => this.cameraManager.getSettings().host);
    this.relays = new Map(); // cameraId -> estado
  }

  _checkSettings() {
    const s = this.cameraManager.getSettings();
    if (!this.getHost()) throw new Error('Configure o endereço do servidor');
    if (!s.pass) throw new Error('Configure a senha de envio');
    return s;
  }

  _target(name) {
    const s = this._checkSettings();
    const user = encodeURIComponent(s.user || 'cte');
    const pass = encodeURIComponent(s.pass);
    const { host, port } = this.route(this.getHost(), s.port || 8554);
    return `rtsp://${user}:${pass}@${host}:${port}/${name}`;
  }

  status(cameraId) {
    const r = this.relays.get(cameraId);
    const cam = this.cameraManager.get(cameraId);
    const relay = (cam && cam.relay) || {};
    if (!r) return { cameraId, name: relay.name || '', state: 'parado', message: '' };
    return {
      cameraId,
      name: r.name,
      state: r.state,
      message: r.message,
      bitrateKbps: r.bitrateKbps,
      since: r.since,
    };
  }

  list() {
    return this.cameraManager.getAll().map((c) => this.status(c.id));
  }

  start(cameraId, name) {
    const camera = this.cameraManager.get(cameraId);
    if (!camera) throw new Error('Câmera não encontrada');
    if (!NAME_RE.test(name || '')) throw new Error('Nome do envio: use só letras, números, - e _');
    for (const [id, r] of this.relays) {
      if (id !== cameraId && r.wanted && r.name === name) throw new Error(`Outra câmera já envia com o nome "${name}"`);
    }
    this._checkSettings(); // valida as configurações do servidor antes de começar

    this.stop(cameraId, { keepConfig: true });
    const r = { name, wanted: true, state: 'conectando', message: '', proc: null, retry: null, backoff: 3000, since: null };
    this.relays.set(cameraId, r);
    this.cameraManager.update(cameraId, { relay: { name, enabled: true } });
    this._spawn(cameraId, camera, r);
    return this.status(cameraId);
  }

  _spawn(cameraId, camera, r) {
    const protocol = this.cameraManager.getProtocol(camera.type);
    const input = protocol.getRtspUrl(camera);
    let target;
    try {
      target = this._target(r.name);
    } catch (e) {
      r.state = e.wait ? 'conectando' : 'erro';
      r.message = e.message;
      // Tailscale ainda conectando: tenta de novo logo
      if (e.wait) {
        r.retry = setTimeout(() => {
          if (!r.wanted) return;
          const cam = this.cameraManager.get(cameraId);
          if (cam) this._spawn(cameraId, cam, r);
        }, 2000);
      }
      return;
    }

    const args = [
      '-hide_banner', '-nostats', '-loglevel', 'warning',
      '-progress', 'pipe:1',
      '-rtsp_transport', 'tcp', rtspTimeoutFlag(), '5000000',
      '-i', input,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
      '-f', 'rtsp', '-rtsp_transport', 'tcp',
      target,
    ];

    r.state = 'conectando';
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    r.proc = proc;
    let errLines = [];

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      const kbps = /bitrate=\s*([\d.]+)kbits/.exec(text);
      if (/out_time_ms=([1-9]\d*)/.test(text)) {
        if (r.state !== 'enviando') {
          r.state = 'enviando';
          r.message = '';
          r.since = new Date().toISOString();
          r.backoff = 3000;
          console.log(`[Relay] ${camera.name} -> ${r.name}: enviando`);
        }
      }
      if (kbps) r.bitrateKbps = Math.round(Number(kbps[1]));
    });

    proc.stderr.on('data', (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      errLines = errLines.concat(lines).slice(-12);
    });

    proc.on('error', (err) => { errLines.push(err.message); });

    proc.on('close', (code) => {
      if (r.proc !== proc) return;
      r.proc = null;
      r.bitrateKbps = 0;
      if (!r.wanted) return;
      r.state = 'erro';
      r.message = explain(errLines, hostOf(input), hostOf(target)) || `O envio parou (código ${code})`;
      console.log(`[Relay] ${camera.name} -> ${r.name}: parou (${r.message}); nova tentativa em ${r.backoff / 1000}s`);
      r.retry = setTimeout(() => {
        if (!r.wanted) return;
        const cam = this.cameraManager.get(cameraId);
        if (cam) this._spawn(cameraId, cam, r);
      }, r.backoff);
      r.backoff = Math.min(r.backoff * 2, 30000);
    });
  }

  stop(cameraId, { keepConfig = false } = {}) {
    const r = this.relays.get(cameraId);
    if (r) {
      r.wanted = false;
      clearTimeout(r.retry);
      if (r.proc) {
        try { r.proc.kill('SIGTERM'); } catch (e) {}
      }
      this.relays.delete(cameraId);
    }
    const cam = this.cameraManager.get(cameraId);
    if (!keepConfig && cam && cam.relay) this.cameraManager.update(cameraId, { relay: { ...cam.relay, enabled: false } });
    return this.status(cameraId);
  }

  stopAll() {
    for (const id of [...this.relays.keys()]) this.stop(id, { keepConfig: true });
  }

  // Ao abrir o agente, retoma os envios que estavam ligados
  restore() {
    for (const cam of this.cameraManager.cameras.values()) {
      if (cam.relay && cam.relay.enabled && cam.relay.name) {
        try { this.start(cam.id, cam.relay.name); } catch (e) {
          console.log(`[Relay] Não retomou ${cam.name}: ${e.message}`);
        }
      }
    }
  }
}

module.exports = { RelayManager };
