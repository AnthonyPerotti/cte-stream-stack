// Cliente mínimo do obs-websocket (protocolo v5), sem dependências.
// Funciona no navegador e no Node 22+ (usado nos testes do servidor).

const OP = { HELLO: 0, IDENTIFY: 1, IDENTIFIED: 2, EVENT: 5, REQUEST: 6, RESPONSE: 7 };

// Todos os eventos comuns + medidores de volume (alta frequência)
export const SUB_ALL = 0x7ff;
export const SUB_VOLUME_METERS = 1 << 16;

async function sha256b64(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let bin = '';
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
  return btoa(bin);
}

export class ObsError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export class ObsWs {
  constructor() {
    this.ws = null;
    this.pending = new Map();
    this.handlers = new Map();
    this.nextId = 1;
  }

  on(eventType, fn) {
    if (!this.handlers.has(eventType)) this.handlers.set(eventType, []);
    this.handlers.get(eventType).push(fn);
  }

  emit(eventType, data) {
    for (const fn of this.handlers.get(eventType) || []) {
      try { fn(data); } catch (e) { console.error(e); }
    }
  }

  // Conecta e autentica. Resolve quando o OBS aceitar; rejeita com
  // ObsError (code 4009 = senha errada) se não conseguir.
  connect(url, password, eventSubscriptions = SUB_ALL) {
    return new Promise((resolve, reject) => {
      let identified = false;
      const ws = new WebSocket(url, 'obswebsocket.json');
      this.ws = ws;

      ws.onmessage = async (msg) => {
        let m;
        try { m = JSON.parse(msg.data); } catch { return; }
        const d = m.d || {};

        if (m.op === OP.HELLO) {
          const identify = { rpcVersion: 1, eventSubscriptions };
          if (d.authentication) {
            const secret = await sha256b64((password || '') + d.authentication.salt);
            identify.authentication = await sha256b64(secret + d.authentication.challenge);
          }
          ws.send(JSON.stringify({ op: OP.IDENTIFY, d: identify }));
        } else if (m.op === OP.IDENTIFIED) {
          identified = true;
          resolve(d);
        } else if (m.op === OP.EVENT) {
          this.emit(d.eventType, d.eventData || {});
        } else if (m.op === OP.RESPONSE) {
          const p = this.pending.get(d.requestId);
          if (!p) return;
          this.pending.delete(d.requestId);
          if (d.requestStatus && d.requestStatus.result) p.resolve(d.responseData || {});
          else p.reject(new ObsError(d.requestStatus?.comment || `falha em ${d.requestType}`, d.requestStatus?.code));
        }
      };

      ws.onclose = (ev) => {
        for (const p of this.pending.values()) p.reject(new ObsError('conexão encerrada', ev.code));
        this.pending.clear();
        if (!identified) {
          reject(new ObsError(ev.code === 4009 ? 'senha incorreta' : 'não foi possível conectar ao OBS', ev.code));
        } else {
          this.emit('ConnectionClosed', { code: ev.code, reason: ev.reason });
        }
      };

      ws.onerror = () => {};
    });
  }

  call(requestType, requestData) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new ObsError('sem conexão com o OBS'));
        return;
      }
      const requestId = String(this.nextId++);
      this.pending.set(requestId, { resolve, reject });
      this.ws.send(JSON.stringify({ op: OP.REQUEST, d: { requestType, requestId, requestData } }));
    });
  }

  close() {
    if (this.ws) this.ws.close();
  }
}
