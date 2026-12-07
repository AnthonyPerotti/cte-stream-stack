const express = require('express');
const path = require('path');
const http = require('http');
const { CameraManager } = require('./camera-manager');
const { NetworkScanner } = require('./network-scanner');
const StreamManager = require('./stream-manager');
const { RelayManager } = require('./relay-manager');
const { startBridge } = require('./bridge');
const { createTailnet } = require('./tailnet');
const { openAppWindow } = require('./app-window');
const settings = require('./settings');
const { TrackingManager } = require('./tracking/tracker');
const net = require('net');

const app = express();
// 3738: não conflita com o PrismCam (3737), que pode estar aberto no mesmo PC
const PORT = process.env.PORT || 3738;
// Ponte: página do servidor em http://127.0.0.1:3739 e vídeo WebRTC por TCP na 3740
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT) || 3739;
const ICE_PORT = Number(process.env.ICE_PORT) || 3740;

// Middleware

// Quem pode usar o agente pelo navegador: a tela do próprio agente
// (localhost) e a página do servidor da CTE Stream configurado. Enquanto o
// servidor não está configurado, aceita páginas de endereços de rede interna
// (a página configura o agente no primeiro envio). Qualquer outro site é
// recusado, para não poder mexer nas câmeras a partir de uma página qualquer.
const PRIVATE_HOST = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)|\.ts\.net$/;

function originAllowed(origin) {
  if (!origin) return true; // mesma origem, curl, <img>
  let u;
  try { u = new URL(origin); } catch (e) { return false; }
  const host = u.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return true;
  const s = cameraManager.getSettings();
  if (s.host) return host === s.host || (s.allowedOrigins || []).includes(origin);
  return u.protocol === 'https:' && PRIVATE_HOST.test(host);
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!originAllowed(origin)) return res.status(403).json({ error: 'Origem não autorizada' });
  if (origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    // Chrome: página de um servidor da rede acessando este computador (localhost)
    if (req.headers['access-control-request-private-network']) res.set('Access-Control-Allow-Private-Network', 'true');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json());
// Quem abre o endereço do agente (http://localhost:3738) vai direto para o
// CTE Stream, pela ponte. A tela antiga do agente (herdada do PrismCam) fica em /agente.
app.get('/', (req, res) => res.redirect(`http://127.0.0.1:${BRIDGE_PORT}/#enviar`));
app.get('/agente', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.use(express.static(path.join(__dirname, '..', 'public'), { index: false }));

// Instâncias globais
const cameraManager = new CameraManager();
const networkScanner = new NetworkScanner();
const streamManager = new StreamManager(cameraManager);
const trackingManager = new TrackingManager(cameraManager);

// Tailscale embutido (com chave e ajudante presentes); senão, rede direta
const tailnet = createTailnet();
// Endereço do servidor dentro do Tailscale
const TAILNET_SERVER = process.env.CTE_SERVER || '100.126.51.31';

// Endereço do servidor: pelo Tailscale embutido, o do servidor no Tailscale
function serverHost() {
  const s = cameraManager.getSettings();
  return tailnet ? (s.tailnetHost || TAILNET_SERVER) : (s.host || '');
}

// Por onde chegar a uma porta do servidor
function route(host, port) {
  if (!tailnet) return { host, port };
  const local = tailnet.port(port);
  if (!local) {
    const e = new Error(tailnet.state === 'erro' ? `Tailscale: ${tailnet.message}` : 'Conectando ao Tailscale…');
    e.wait = true;
    throw e;
  }
  return { host: '127.0.0.1', port: local };
}

function dial(port) {
  const r = route(serverHost(), port);
  return net.connect(r.port, r.host);
}

const relayManager = new RelayManager(cameraManager, { route, getHost: serverHost });

// ============================================================
// ROTAS DA API
// ============================================================

// --- Câmeras ---

// Listar todas as câmeras configuradas
app.get('/api/cameras', (req, res) => {
  res.json({ cameras: cameraManager.getAll() });
});

// Adicionar câmera manualmente
app.post('/api/cameras', async (req, res) => {
  try {
    const { ip, name, username, password, type, rtspUrl } = req.body;
    if (!ip) {
      return res.status(400).json({ error: 'IP é obrigatório' });
    }
    const camera = await cameraManager.add({
      ip,
      name: name || `Câmera ${ip}`,
      username: username || 'admin',
      password: password || 'admin',
      type: type || 'datavideo',
      rtspUrl
    });
    res.json({ camera });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Remover câmera
app.delete('/api/cameras/:id', (req, res) => {
  trackingManager.stop(req.params.id);
  relayManager.stop(req.params.id, { keepConfig: true });
  const success = cameraManager.remove(req.params.id);
  if (success) {
    res.json({ message: 'Câmera removida' });
  } else {
    res.status(404).json({ error: 'Câmera não encontrada' });
  }
});

// Testar conexão com câmera
app.post('/api/cameras/:id/test', async (req, res) => {
  try {
    const result = await cameraManager.testConnection(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Controle PTZ ---

// Mover câmera (pan/tilt)
app.post('/api/ptz/:id/move', async (req, res) => {
  try {
    const { direction, panSpeed, tiltSpeed } = req.body;
    const result = await cameraManager.ptzMove(req.params.id, direction, panSpeed, tiltSpeed);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Parar movimento
app.post('/api/ptz/:id/stop', async (req, res) => {
  try {
    const result = await cameraManager.ptzStop(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Zoom
app.post('/api/ptz/:id/zoom', async (req, res) => {
  try {
    const { action, speed } = req.body;
    const result = await cameraManager.ptzZoom(req.params.id, action, speed);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Focus
app.post('/api/ptz/:id/focus', async (req, res) => {
  try {
    const { action, speed } = req.body;
    const result = await cameraManager.ptzFocus(req.params.id, action, speed);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Home
app.post('/api/ptz/:id/home', async (req, res) => {
  try {
    const result = await cameraManager.ptzHome(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Presets
app.post('/api/ptz/:id/preset/set', async (req, res) => {
  try {
    const { preset } = req.body;
    const result = await cameraManager.ptzSetPreset(req.params.id, preset);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/ptz/:id/preset/goto', async (req, res) => {
  try {
    const { preset } = req.body;
    const result = await cameraManager.ptzGotoPreset(req.params.id, preset);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Tracking automático de pessoa (do PrismCam) ---

app.get('/api/tracking', (req, res) => {
  res.json(trackingManager.statusAll());
});

app.get('/api/tracking/settings', (req, res) => {
  res.json(settings.get().tracking);
});

app.put('/api/tracking/settings', (req, res) => {
  const t = req.body || {};
  const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v)));
  const patch = {};
  if (t.deadzone !== undefined) patch.deadzone = clamp(t.deadzone, 0.02, 0.4);
  if (t.maxSpeed !== undefined) patch.maxSpeed = Math.round(clamp(t.maxSpeed, 1, 24));
  if (t.framingY !== undefined) patch.framingY = clamp(t.framingY, 0.1, 0.9);
  if (t.minScore !== undefined) patch.minScore = clamp(t.minScore, 0.2, 0.9);
  for (const k of Object.keys(patch)) if (Number.isNaN(patch[k])) delete patch[k];
  const updated = settings.update({ tracking: patch });
  trackingManager.applySettings();
  res.json(updated.tracking);
});

app.get('/api/tracking/:id', (req, res) => {
  res.json(trackingManager.status(req.params.id));
});

app.post('/api/tracking/:id/start', async (req, res) => {
  try {
    res.json(await trackingManager.start(req.params.id));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tracking/:id/stop', (req, res) => {
  trackingManager.stop(req.params.id);
  res.json(trackingManager.status(req.params.id));
});

// --- Snapshot / Stream ---

// Proxy de snapshot da câmera (para exibir no browser e usar no OBS)
app.get('/api/cameras/:id/snapshot', async (req, res) => {
  try {
    const quality = req.query.quality || 'hd';
    const imageBuffer = await streamManager.getSnapshot(req.params.id, quality);
    const isSvg = imageBuffer.toString('utf-8', 0, 50).includes('<svg');
    res.set('Content-Type', isSvg ? 'image/svg+xml' : 'image/jpeg');
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(imageBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// MJPEG stream em tempo real de ultrabaixa latência (Browser e OBS)
// Suporta ?quality=hd (padrão, 1080p) ou ?quality=sd (sub-stream)
app.get('/api/cameras/:id/mjpeg', (req, res) => {
  try {
    const quality = req.query.quality || 'hd';
    streamManager.pipeMjpeg(req.params.id, quality, req, res);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Alias amigável para stream ao vivo
app.get('/api/cameras/:id/live', (req, res) => {
  try {
    const quality = req.query.quality || 'hd';
    streamManager.pipeMjpeg(req.params.id, quality, req, res);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint dedicado para Fonte de Navegador do OBS Studio (100% Tela Cheia, sem bordas pretas)
app.get('/obs/camera/:id', (req, res) => {
  const camera = cameraManager.get(req.params.id);
  if (!camera) {
    return res.status(404).send('Câmera não encontrada');
  }

  const quality = req.query.quality || 'hd';
  const fit = req.query.fit || 'contain'; // 'contain' ou 'cover'

  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>PrismCam OBS — ${camera.name}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body {
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #000;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: ${fit};
      display: block;
    }
  </style>
</head>
<body>
  <img id="stream" src="/api/cameras/${req.params.id}/mjpeg?quality=${quality}" alt="Stream da Câmera" />
  <script>
    const img = document.getElementById('stream');
    img.onerror = () => {
      setTimeout(() => {
        img.src = '/api/cameras/${req.params.id}/mjpeg?quality=${quality}&t=' + Date.now();
      }, 2000);
    };
  </script>
</body>
</html>`);
});

// Retorna informações de stream RTSP e OBS
app.get('/api/cameras/:id/stream-info', (req, res) => {
  const camera = cameraManager.get(req.params.id);
  if (!camera) {
    return res.status(404).json({ error: 'Câmera não encontrada' });
  }
  const protocol = cameraManager.getProtocol(camera.type);
  res.json({
    rtsp: protocol.getRtspUrl(camera),
    obsBrowser: `http://localhost:${PORT}/obs/camera/${req.params.id}`,
    mjpeg: `http://localhost:${PORT}/api/cameras/${req.params.id}/mjpeg?quality=hd`,
    mjpegSd: `http://localhost:${PORT}/api/cameras/${req.params.id}/mjpeg?quality=sd`,
    snapshot: `http://localhost:${PORT}/api/cameras/${req.params.id}/snapshot`
  });
});

// --- CTE Agente: servidor e envio das câmeras ---

// Dados do servidor da CTE Stream (a senha não volta para a tela)
app.get('/api/agent/settings', (req, res) => {
  const s = cameraManager.getSettings();
  res.json({ agent: 'cte-agente', version: require('../package.json').version,
    host: s.host || '', port: s.port || 8554, user: s.user || 'cte', hasPass: !!s.pass,
    tailnet: tailnet ? tailnet.status() : null });
});

app.put('/api/agent/settings', (req, res) => {
  const { host, port, user, pass } = req.body || {};
  const patch = {};
  if (host !== undefined) patch.host = String(host).trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
  if (port !== undefined) patch.port = Number(port) || 8554;
  if (user !== undefined) patch.user = String(user).trim() || 'cte';
  if (pass) patch.pass = String(pass);
  cameraManager.setSettings(patch);
  const s = cameraManager.getSettings();
  res.json({ host: s.host || '', port: s.port || 8554, user: s.user || 'cte', hasPass: !!s.pass });
});

// Situação dos envios de todas as câmeras
app.get('/api/relay', (req, res) => {
  res.json({ relays: relayManager.list() });
});

// Começa a enviar a câmera ao servidor com o nome escolhido (ex.: ipcam1)
app.post('/api/relay/:id/start', (req, res) => {
  try {
    res.json(relayManager.start(req.params.id, (req.body && req.body.name || '').trim()));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/relay/:id/stop', (req, res) => {
  res.json(relayManager.stop(req.params.id));
});

// --- Varredura de Rede ---

app.post('/api/scan', async (req, res) => {
  try {
    const { subnet, startIp, endIp } = req.body;
    res.json({ message: 'Varredura iniciada', scanId: networkScanner.startScan(subnet, startIp, endIp) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/scan/:scanId', (req, res) => {
  const status = networkScanner.getScanStatus(req.params.scanId);
  if (!status) {
    return res.status(404).json({ error: 'Scan não encontrado' });
  }
  res.json(status);
});

// Informações de interfaces de rede locais
app.get('/api/network-interfaces', (req, res) => {
  const interfaces = networkScanner.getAvailableInterfaces();
  const defaultSubnet = networkScanner.getLocalSubnet();
  res.json({ interfaces, defaultSubnet });
});

// --- Servir o frontend (compatível com Express 4 e 5) ---
// Qualquer outro endereço vai para o CTE Stream (a API responde 404)
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Rota não encontrada' });
  res.redirect(`http://127.0.0.1:${BRIDGE_PORT}/#enviar`);
});

// ============================================================
// INICIAR SERVIDOR
// ============================================================

// Abre o site: janela própria (Edge em modo aplicativo) ou, sem Edge/Chrome,
// o navegador padrão. Devolve true se abriu a janela própria.
function openSite(url, onClose) {
  const opened = openAppWindow(url, {
    profileDir: path.join(process.env.CTE_AGENT_DIR || path.join(__dirname, '..'), 'navegador'),
    onClose,
  });
  if (opened) return true;
  (async () => {
    try {
      const open = (await import('open')).default;
      open(url);
    } catch (err) {
      console.log(`  Abra o navegador em: ${url}`);
    }
  })();
  return false;
}

// Só neste computador (127.0.0.1): a rede do prédio não alcança o agente e o
// Windows não pede liberação de firewall
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log('');
  console.log('  ╔═══════════════════════════════════════════╗');
  console.log('  ║          🎥 CTE Agente                    ║');
  console.log('  ║  Câmeras IP do prédio -> CTE Stream       ║');
  console.log('  ║  (derivado do PrismCam, Anthony Perotti)  ║');
  console.log('  ╠═══════════════════════════════════════════╣');
  console.log(`  ║  CTE Stream: http://127.0.0.1:${BRIDGE_PORT}         ║`);
  console.log(`  ║  API:        http://localhost:${PORT}/api    ║`);
  console.log('  ╚═══════════════════════════════════════════╝');
  console.log('');

  // Retoma os envios que estavam ligados quando o agente foi fechado
  relayManager.restore();

  if (tailnet) {
    console.log('  Tailscale embutido: conectando…');
    tailnet.start(serverHost());
  }

  // Ponte até o servidor (pelo Tailscale embutido ou pela rede direta)
  startBridge({
    getHost: serverHost,
    dial,
    notReady: () => {
      if (!tailnet && !serverHost()) {
        return 'Falta a chave do Tailscale. Coloque o arquivo tailscale.txt (com a chave tskey-auth-…) ao lado do CTE Agente.exe e abra o agente de novo.';
      }
      try { route(serverHost(), 443); return ''; } catch (e) { return e.message; }
    },
    port: BRIDGE_PORT,
    icePort: ICE_PORT,
  });

  if (process.env.NO_OPEN) return;

  // Abre sempre o site do servidor pela ponte. Se faltar algo (ex.: a chave do
  // Tailscale), a ponte mostra o aviso na própria janela.
  const url = `http://127.0.0.1:${BRIDGE_PORT}/#enviar`;

  // Fechar a janela própria encerra o agente.
  // (Sem janela própria, a frase "Mantenha esta janela aberta" faz o lançador
  // do .exe mostrar uma caixa com o botão para encerrar.)
  const opened = openSite(url, () => {
    console.log('  Janela fechada: encerrando o CTE Agente…');
    shutdown();
  });
  if (opened) console.log('  Janela do CTE Stream aberta. Fechar a janela encerra o agente.');
  else console.log('  Mantenha esta janela aberta enquanto usar o CTE Stream.');
});

// Agente já aberto neste PC (abriram o .exe de novo): só reabre a janela
server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.log(`  O CTE Agente já está aberto neste computador (porta ${PORT}). Abrindo a janela…`);
  openSite(`http://127.0.0.1:${BRIDGE_PORT}/#enviar`);
  setTimeout(() => process.exit(0), 3000);
});

// Ao fechar o agente, encerra os envios (o FFmpeg não fica rodando sozinho)
// e sai do Tailscale
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  trackingManager.stopAll();
  streamManager.stopAll();
  relayManager.stopAll();
  if (tailnet) await tailnet.stop();
  process.exit(0);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, shutdown);
}

// Aberto pelo .exe: o lançador fecha a entrada (ou some) para pedir o encerramento
if (process.env.CTE_EXE_DIR) {
  process.stdin.on('end', shutdown);
  process.stdin.on('error', shutdown);
  process.stdin.resume();
}
