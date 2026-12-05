// Ponte do CTE Agente: o navegador do prédio abre http://127.0.0.1:3739 e o
// agente leva tudo até o servidor da CTE Stream por uma única saída
// (hoje a rede direta; depois, o Tailscale embutido no agente).
//
//  - Página, painel e websockets (obs-websocket, noVNC): repassados por HTTPS.
//  - Vídeo da webcam (WebRTC): na resposta WHIP do servidor, os candidatos são
//    trocados por um só, 127.0.0.1:<porta TCP>, e essa porta é repassada à
//    porta de ICE-TCP do MediaMTX (8189). Assim o navegador nunca precisa
//    alcançar o servidor diretamente.
//
// Tudo escuta só em 127.0.0.1: nada fica aberto para a rede do prédio e o
// Windows não pede liberação de firewall.

const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');

const LOCAL = '127.0.0.1';

function isIp(host) {
  return net.isIP(host.replace(/^\[|\]$/g, '')) !== 0;
}

// Troca todos os candidatos de cada m= da resposta SDP por um candidato TCP local
function rewriteAnswer(sdp, port) {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const cand = `a=candidate:1 1 tcp 2130706431 ${LOCAL} ${port} typ host tcptype passive`;
  const out = [];
  let inMedia = false;
  let added = false;
  const flush = () => {
    if (inMedia && !added) out.push(cand);
  };
  for (const line of sdp.split(eol)) {
    if (line.startsWith('m=')) {
      flush();
      inMedia = true;
      added = false;
      out.push(line);
      continue;
    }
    if (line.startsWith('a=candidate:')) continue;
    if (line === 'a=end-of-candidates' && inMedia) {
      if (!added) out.push(cand);
      added = true;
      out.push(line);
      continue;
    }
    if (line === '' ) continue;
    out.push(line);
  }
  flush();
  return out.join(eol) + eol;
}

/**
 * @param {object} o
 * @param {() => string} o.getHost  endereço do servidor (ex.: 172.16.1.227)
 * @param {(port: number) => net.Socket} o.dial  abre uma conexão TCP até essa porta do servidor
 * @param {number} o.port      porta da página local (3739)
 * @param {number} o.icePort   porta local do vídeo WebRTC por TCP (3740)
 * @param {number} [o.serverIcePort] porta de ICE-TCP do MediaMTX (8189)
 */
function startBridge({ getHost, dial, notReady = () => '', port, icePort, serverIcePort = 8189, log = console }) {
  const tlsOpts = (host) => ({ rejectUnauthorized: false, servername: isIp(host) ? undefined : host });

  // Conexões HTTPS até o servidor sempre pela saída escolhida (dial).
  // Sem keep-alive: se a saída mudar (Tailscale reconectou em outra porta),
  // nenhuma conexão antiga fica presa.
  const agent = new https.Agent({ keepAlive: false, maxSockets: 32 });
  agent.createConnection = (opts) => {
    const host = getHost();
    return tls.connect({ socket: dial(443), ...tlsOpts(host) });
  };

  function upstreamHeaders(req, host) {
    const h = { ...req.headers, host };
    if (h.origin) h.origin = `https://${host}`;
    if (h.referer) h.referer = h.referer.replace(/^https?:\/\/[^/]+/, `https://${host}`);
    return h;
  }

  const server = http.createServer((req, res) => {
    const host = getHost();
    if (!host) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<p>O CTE Agente ainda não sabe o endereço do servidor. Configure em ' +
        `<a href="http://localhost:${process.env.PORT || 3738}/servidor.html">Enviar ao servidor</a>.</p>`);
    }
    // Tailscale embutido ainda conectando: página que se recarrega sozinha
    const wait = notReady();
    if (wait) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '3' });
      return res.end('<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="3">' +
        '<title>CTE Agente</title><body style="font-family:sans-serif;background:#111;color:#ddd;padding:2em">' +
        `<h2>CTE Agente</h2><p>${wait.replace(/[<>&]/g, '')}</p><p>A página abre sozinha assim que conectar.</p>`);
    }
    const isWhip = req.method === 'POST' && /\/whip$/.test(req.url.split('?')[0]);
    const headers = upstreamHeaders(req, host);
    if (isWhip) headers['accept-encoding'] = 'identity';

    const up = https.request({ host, port: 443, method: req.method, path: req.url, headers, agent }, (ur) => {
      const h = { ...ur.headers };
      if (h.location) h.location = h.location.replace(new RegExp(`^https?://${host.replace(/[.[\]]/g, '\\$&')}(:443)?`), '');
      if (isWhip && ur.statusCode === 201) {
        const chunks = [];
        ur.on('data', (c) => chunks.push(c));
        ur.on('end', () => {
          const body = rewriteAnswer(Buffer.concat(chunks).toString('utf8'), icePort);
          delete h['transfer-encoding'];
          h['content-length'] = Buffer.byteLength(body);
          res.writeHead(ur.statusCode, h);
          res.end(body);
        });
        return;
      }
      res.writeHead(ur.statusCode, h);
      ur.pipe(res);
    });
    up.on('error', (e) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Servidor da CTE Stream fora de alcance (${e.code || e.message})`);
    });
    if (!isWhip) return req.pipe(up);
    // Oferta do navegador sem os candidatos dele: o servidor não alcança o PC do
    // prédio, e assim a conexão sempre passa pela ponte (127.0.0.1 por TCP)
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const offer = Buffer.concat(chunks).toString('utf8')
        .split(/\r?\n/).filter((l) => !l.startsWith('a=candidate:')).join('\r\n');
      up.setHeader('content-length', Buffer.byteLength(offer));
      up.end(offer);
    });
  });

  // Websockets (obs-websocket do painel, noVNC do OBS completo)
  server.on('upgrade', (req, sock, head) => {
    const host = getHost();
    if (!host || notReady()) return sock.destroy();
    let up;
    try { up = tls.connect({ socket: dial(443), ...tlsOpts(host) }); } catch (e) { return sock.destroy(); }
    const headers = upstreamHeaders(req, host);
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(headers)) {
      for (const val of Array.isArray(v) ? v : [v]) raw += `${k}: ${val}\r\n`;
    }
    up.once('secureConnect', () => {
      up.write(raw + '\r\n');
      if (head && head.length) up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    const end = () => { up.destroy(); sock.destroy(); };
    up.on('error', end);
    sock.on('error', end);
    up.on('close', end);
    sock.on('close', end);
  });

  // Vídeo WebRTC por TCP: 127.0.0.1:icePort -> MediaMTX:8189
  const ice = net.createServer((sock) => {
    let up;
    try { up = dial(serverIcePort); } catch (e) { return sock.destroy(); }
    const end = () => { up.destroy(); sock.destroy(); };
    up.on('error', end);
    sock.on('error', end);
    up.on('close', end);
    sock.on('close', end);
    up.pipe(sock);
    sock.pipe(up);
  });

  server.listen(port, LOCAL, () => log.log(`  Ponte: http://${LOCAL}:${port} -> servidor da CTE Stream`));
  ice.listen(icePort, LOCAL);
  for (const s of [server, ice]) {
    s.on('error', (e) => log.error(`  Ponte: porta em uso ou erro (${e.code || e.message})`));
  }
  return { server, ice };
}

module.exports = { startBridge, rewriteAnswer };
