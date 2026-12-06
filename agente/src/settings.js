// Preferências do tracking (mesmo formato do settings.js do PrismCam, sem a
// parte de atualização automática: o agente é atualizado trocando o .exe).
const fs = require('fs');
const { SETTINGS_PATH } = require('./paths');

const DEFAULTS = {
  tracking: {
    // Zona morta: quanto a pessoa pode sair do centro (fração da imagem) sem mover a câmera
    deadzone: 0.1,
    // Velocidade máxima de pan/tilt usada pelo tracking (escala 1-24)
    maxSpeed: 10,
    // Altura do enquadramento: onde o rosto/peito deve ficar (0 = topo, 1 = base)
    framingY: 0.35,
    // Confiança mínima da detecção
    minScore: 0.45,
  },
};

let current = DEFAULTS;
try {
  if (fs.existsSync(SETTINGS_PATH)) {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8'));
    current = { tracking: { ...DEFAULTS.tracking, ...(saved.tracking || {}) } };
  }
} catch (err) {
  console.warn('[Settings] settings.json inválido, usando padrões:', err.message);
}

function get() {
  return current;
}

function update(patch) {
  current = { tracking: { ...current.tracking, ...((patch && patch.tracking) || {}) } };
  try {
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.error('[Settings] Erro ao salvar:', err.message);
  }
  return current;
}

module.exports = { get, update };
