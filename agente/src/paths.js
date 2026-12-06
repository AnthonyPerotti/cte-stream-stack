// Pastas do CTE Agente, com os mesmos nomes do paths.js do PrismCam, para que
// os arquivos copiados de lá (tracking/) funcionem sem mudança.
const path = require('path');

/** Pasta do programa (src/, public/, models/). */
const APP_ROOT = path.join(__dirname, '..');

/** Pasta de dados: ao lado do .exe no pendrive (cte-agente-dados), ou a do projeto. */
const DATA_DIR = process.env.CTE_AGENT_DIR || APP_ROOT;

module.exports = {
  APP_ROOT,
  DATA_DIR,
  SETTINGS_PATH: path.join(DATA_DIR, 'settings.json'),
};
