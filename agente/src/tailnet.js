// Tailscale embutido: abre o ajudante cte-tailnet (Go) e diz em que porta de
// 127.0.0.1 está cada porta do servidor. Sem chave ou sem o ajudante, o agente
// usa a rede direta, como antes.
//
// A chave é procurada, nesta ordem:
//   1. tailscale.txt ao lado do .exe ou na pasta de dados (para trocar a chave
//      sem montar o .exe de novo);
//   2. a chave embutida na montagem do .exe (src/embedded-key.js, fora do git);
//   3. tailscale-authkey.txt na pasta do agente (desenvolvimento).

const { spawn } = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// Pasta ao lado do agente (no .exe, a pasta do pendrive onde ele está)
const BASE = process.env.CTE_AGENT_DIR || ROOT;

function readKey() {
  const dirs = [process.env.CTE_EXE_DIR, BASE].filter(Boolean);
  for (const f of dirs.map((d) => path.join(d, 'tailscale.txt'))) {
    try { const k = fs.readFileSync(f, 'utf8').trim(); if (k) return k; } catch (e) {}
  }
  try { const k = require('./embedded-key'); if (k) return String(k).trim(); } catch (e) {}
  try { return fs.readFileSync(path.join(ROOT, 'tailscale-authkey.txt'), 'utf8').trim(); } catch (e) {}
  return '';
}

function findHelper() {
  const name = process.platform === 'win32' ? 'cte-tailnet.exe' : 'cte-tailnet';
  for (const dir of [path.join(BASE, 'bin'), path.join(ROOT, 'bin'), BASE]) {
    const f = path.join(dir, name);
    if (fs.existsSync(f)) return f;
  }
  return '';
}

class Tailnet extends EventEmitter {
  constructor({ key, bin, ports = [443, 8189, 8554] }) {
    super();
    this.key = key;
    this.bin = bin;
    this.ports = ports;
    this.server = '';
    this.state = 'parado'; // conectando | conectado | erro | parado
    this.message = '';
    this.ip = '';
    this.forwards = {};
    this.proc = null;
    this.retry = null;
    this.log = null;
  }

  start(server) {
    this.stop();
    this.server = server;
    if (!server) { this.state = 'erro'; this.message = 'Endereço do servidor não configurado'; return; }
    this._spawn();
  }

  _spawn() {
    this.state = 'conectando';
    this.message = '';
    this.forwards = {};
    // Registro detalhado do Tailscale em tailscale.log (pasta de dados): é o que
    // explica uma falha de conexão num PC específico
    if (!this.log) {
      try { this.log = fs.createWriteStream(path.join(BASE, 'tailscale.log'), { flags: 'w' }); } catch (e) { this.log = null; }
    }
    if (this.log) this.log.write(`\n=== ${new Date().toISOString()} conectando a ${this.server}\n`);
    // Sem -dir: o ajudante usa uma pasta temporária e apaga ao sair (gravar
    // registros sem parar no pendrive corrompe arquivos)
    const proc = spawn(this.bin, ['-server', this.server, '-ports', this.ports.join(',')], {
      env: { ...process.env, TS_AUTHKEY: this.key, TS_NO_LOGS_NO_SUPPORT: 'true', CTE_TAILNET_DEBUG: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;
    let buf = '';
    let lastErr = '';
    proc.stdout.on('data', (c) => {
      buf += c.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let ev;
        try { ev = JSON.parse(line); } catch (e) { continue; }
        if (ev.event === 'ready') {
          this.state = 'conectado';
          this.ip = ev.ip;
          this.forwards = ev.forwards || {};
          console.log(`  Tailscale: conectado como ${ev.hostname} (${ev.ip})`);
          this.emit('ready');
        } else if (ev.event === 'error') {
          lastErr = ev.message;
          if (this.log) this.log.write(`ERRO: ${ev.message}\n`);
        }
      }
    });
    proc.stderr.on('data', (c) => {
      // Só até conectar: depois o registro cresceria sem parar no pendrive
      if (this.log && this.state !== 'conectado') this.log.write(c);
      if (process.env.CTE_TAILNET_DEBUG) process.stderr.write(c);
    });
    proc.on('error', (e) => { lastErr = e.message; });
    proc.on('close', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.forwards = {};
      this.state = 'erro';
      this.message = lastErr || `O Tailscale parou (código ${code})`;
      console.log(`  Tailscale: ${this.message}; nova tentativa em 10 s`);
      this.retry = setTimeout(() => this._spawn(), 10000);
    });
  }

  // Porta local que leva a esta porta do servidor (ou null, se ainda não conectou)
  port(remote) {
    return this.state === 'conectado' ? this.forwards[String(remote)] || null : null;
  }

  status() {
    return { state: this.state, message: this.message, ip: this.ip };
  }

  stop() {
    clearTimeout(this.retry);
    const p = this.proc;
    this.proc = null;
    this.state = 'parado';
    this.forwards = {};
    if (!p || p.exitCode !== null) return Promise.resolve();
    // Fechar a entrada faz o ajudante sair da rede e encerrar; se travar, força
    return new Promise((resolve) => {
      const t = setTimeout(() => { try { p.kill(); } catch (e) {} resolve(); }, 5000);
      p.once('close', () => { clearTimeout(t); resolve(); });
      try { p.stdin.end(); } catch (e) {}
    });
  }
}

// Cria o Tailscale embutido se houver chave e ajudante; senão, null (rede direta)
function createTailnet() {
  if (process.env.CTE_NO_TAILNET) return null;
  const key = readKey();
  const bin = findHelper();
  if (!key || !bin) return null;
  return new Tailnet({ key, bin });
}

module.exports = { createTailnet };
