/**
 * Tracking automático de pessoa.
 *
 * Para cada câmera com tracking ligado:
 *   1. Um processo FFmpeg lê o sub-stream RTSP e entrega quadros RGB pequenos (320x180).
 *   2. O detector encontra as pessoas no quadro mais recente (quadros antigos são descartados).
 *   3. O alvo é mantido entre quadros pela proximidade com a posição anterior.
 *   4. A distância do alvo até o ponto de enquadramento vira um comando PTZ proporcional.
 */
const { spawn } = require('child_process');
const EventEmitter = require('events');
const { detectPeople, loadModel, getBackend } = require('./detector');
const settings = require('../settings');

let ffmpegPath = 'ffmpeg';
try {
  ffmpegPath = require('@ffmpeg-installer/ffmpeg').path || ffmpegPath;
} catch (e) {}

const FRAME_W = 320;
const FRAME_H = 180;
const FRAME_BYTES = FRAME_W * FRAME_H * 3;
const ANALYSIS_FPS = 8;
// Quadros seguidos sem ver o alvo antes de parar a câmera
const LOST_FRAMES_STOP = 4;
// Quadros seguidos sem ver o alvo antes de escolher outra pessoa
const LOST_FRAMES_RESET = 24;

function center(b) {
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

function directionFor(dx, dy) {
  const v = dy < 0 ? 'up' : dy > 0 ? 'down' : '';
  const h = dx < 0 ? 'left' : dx > 0 ? 'right' : '';
  return v + h; // ex: 'upleft', 'right', '' (centralizado)
}

class CameraTracker {
  constructor(manager, camera, options) {
    this.manager = manager;
    this.camera = camera;
    this.options = options;
    this.proc = null;
    this.pending = null; // quadro mais recente aguardando análise
    this.busy = false;
    this.stopped = false;
    this.target = null; // caixa do alvo atual
    this.lostFrames = 0;
    this.lastCommand = null; // { direction, speed }
    this.commandInFlight = false;
    this.queuedCommand = null;
    this.people = [];
    this.fps = 0;
    this.frameCount = 0;
    this.fpsTimer = null;
    this.error = null;
    this.restartTimer = null;
  }

  start() {
    this._spawnFfmpeg();
    this.fpsTimer = setInterval(() => {
      this.fps = this.frameCount;
      this.frameCount = 0;
    }, 1000);
  }

  _rtspUrl() {
    const protocol = this.manager.cameraManager.getProtocol(this.camera.type);
    let url = protocol.getRtspUrl(this.camera);
    // Datavideo: o sub-stream (av1) é bem mais leve para analisar
    if (this.camera.type === 'datavideo') url = url.replace('/live/av0', '/live/av1');
    return url;
  }

  _spawnFfmpeg() {
    if (this.stopped) return;
    const url = this._rtspUrl();
    const args = [
      // RTSP: TCP e sem buffer de entrada (menor atraso). Arquivo (testes): ritmo de tempo real.
      ...(url.startsWith('rtsp://') ? ['-rtsp_transport', 'tcp', '-fflags', 'nobuffer'] : ['-re']),
      '-i', url,
      '-an',
      '-vf', `fps=${ANALYSIS_FPS},scale=${FRAME_W}:${FRAME_H}`,
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-'
    ];
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    this.proc = proc;
    let buf = Buffer.alloc(0);

    proc.stdout.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= FRAME_BYTES) {
        this.pending = buf.subarray(0, FRAME_BYTES);
        buf = buf.subarray(FRAME_BYTES);
      }
      if (buf.length === 0) buf = Buffer.alloc(0);
      this._processNext();
    });

    proc.on('close', () => {
      if (this.proc !== proc || this.stopped) return;
      this.error = 'Stream da câmera interrompido, tentando reconectar...';
      this._halt();
      this.restartTimer = setTimeout(() => this._spawnFfmpeg(), 3000);
    });
    proc.on('error', (err) => {
      this.error = `FFmpeg: ${err.message}`;
    });
  }

  async _processNext() {
    if (this.busy || !this.pending || this.stopped) return;
    const frame = Buffer.from(this.pending);
    this.pending = null;
    this.busy = true;
    try {
      const people = await detectPeople(frame, FRAME_W, FRAME_H, this.options.minScore);
      this.error = null;
      this.frameCount++;
      this.people = people;
      this._update(people);
    } catch (err) {
      this.error = `Detecção: ${err.message}`;
    } finally {
      this.busy = false;
      if (this.pending) setImmediate(() => this._processNext());
    }
  }

  /** Escolhe o alvo: a pessoa mais próxima do alvo anterior, ou a maior da cena. */
  _pickTarget(people) {
    if (people.length === 0) return null;
    if (this.target) {
      const prev = center(this.target);
      let best = null;
      let bestDist = Infinity;
      for (const p of people) {
        const c = center(p);
        const d = Math.hypot(c.x - prev.x, c.y - prev.y);
        if (d < bestDist) {
          bestDist = d;
          best = p;
        }
      }
      // Se a pessoa mais próxima "pulou" longe demais, considera que é outra pessoa
      const maxJump = Math.max(0.25, this.target.w * 1.5);
      if (bestDist <= maxJump) return best;
      return null;
    }
    return people.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
  }

  _update(people) {
    const found = this._pickTarget(people);
    if (found) {
      this.target = found;
      this.lostFrames = 0;
    } else {
      this.lostFrames++;
      if (this.lostFrames >= LOST_FRAMES_STOP) this._halt();
      if (this.lostFrames >= LOST_FRAMES_RESET) this.target = null;
      return;
    }

    const { deadzone, maxSpeed, framingY } = this.options;
    // Ponto de interesse: parte de cima da caixa (rosto/peito), não o centro do corpo
    const focusX = found.x + found.w / 2;
    const focusY = found.y + found.h * 0.2;
    const errX = focusX - 0.5;
    const errY = focusY - framingY;

    const dx = Math.abs(errX) > deadzone ? Math.sign(errX) : 0;
    const dy = Math.abs(errY) > deadzone ? Math.sign(errY) : 0;
    const direction = directionFor(dx, dy);
    if (!direction) {
      this._halt();
      return;
    }

    // Velocidade proporcional ao erro, em degraus para não inundar a câmera de comandos
    const err = Math.max(dx ? Math.abs(errX) : 0, dy ? Math.abs(errY) : 0);
    const ratio = Math.min(1, (err - deadzone) / (0.5 - deadzone));
    const speed = Math.max(1, Math.round(maxSpeed * (0.25 + 0.75 * ratio)));
    this._send({ direction, speed });
  }

  _halt() {
    if (this.lastCommand && this.lastCommand.direction !== 'stop') {
      this._send({ direction: 'stop', speed: 0 });
    }
  }

  _send(cmd) {
    const last = this.lastCommand;
    if (last && last.direction === cmd.direction && Math.abs(last.speed - cmd.speed) < 2) return;
    this.lastCommand = cmd;
    this.queuedCommand = cmd;
    this._flushCommand();
  }

  async _flushCommand() {
    if (this.commandInFlight || !this.queuedCommand) return;
    const cmd = this.queuedCommand;
    this.queuedCommand = null;
    this.commandInFlight = true;
    const cm = this.manager.cameraManager;
    try {
      if (cmd.direction === 'stop') {
        await cm.ptzStop(this.camera.id);
      } else {
        await cm.ptzMove(this.camera.id, cmd.direction, cmd.speed, cmd.speed);
      }
    } catch (err) {
      this.error = `PTZ: ${err.message}`;
    } finally {
      this.commandInFlight = false;
      if (this.queuedCommand) this._flushCommand();
    }
  }

  stop() {
    this.stopped = true;
    clearInterval(this.fpsTimer);
    clearTimeout(this.restartTimer);
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill('SIGTERM');
      } catch (e) {}
    }
    // Garante que a câmera não fique se movendo sozinha
    this.manager.cameraManager.ptzStop(this.camera.id).catch(() => {});
  }

  status() {
    return {
      cameraId: this.camera.id,
      active: true,
      fps: this.fps,
      error: this.error,
      people: this.people,
      target: this.target && this.lostFrames < LOST_FRAMES_STOP ? this.target : null,
      moving: this.lastCommand ? this.lastCommand.direction : 'stop'
    };
  }
}

class TrackingManager extends EventEmitter {
  constructor(cameraManager) {
    super();
    this.cameraManager = cameraManager;
    this.trackers = new Map();
  }

  async start(cameraId, overrides = {}) {
    const camera = this.cameraManager.get(cameraId);
    if (!camera) throw new Error('Câmera não encontrada');
    if (this.trackers.has(cameraId)) return this.status(cameraId);

    // Carrega o modelo antes de começar (pode baixar na primeira vez)
    await loadModel();

    const options = { ...settings.get().tracking, ...overrides };
    const tracker = new CameraTracker(this, camera, options);
    this.trackers.set(cameraId, tracker);
    tracker.start();
    console.log(`[Tracking] Ligado para ${camera.name} (${camera.ip})`);
    return this.status(cameraId);
  }

  stop(cameraId) {
    const tracker = this.trackers.get(cameraId);
    if (!tracker) return false;
    tracker.stop();
    this.trackers.delete(cameraId);
    console.log(`[Tracking] Desligado para ${tracker.camera.name}`);
    return true;
  }

  /** Atualiza as opções de todos os trackers ativos (ex: mudou a sensibilidade). */
  applySettings() {
    const opts = settings.get().tracking;
    for (const t of this.trackers.values()) t.options = { ...t.options, ...opts };
  }

  status(cameraId) {
    const tracker = this.trackers.get(cameraId);
    return tracker ? tracker.status() : { cameraId, active: false };
  }

  statusAll() {
    return {
      backend: getBackend(),
      trackers: Array.from(this.trackers.values()).map((t) => t.status())
    };
  }

  stopAll() {
    for (const id of Array.from(this.trackers.keys())) this.stop(id);
  }
}

module.exports = { TrackingManager };
