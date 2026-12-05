// Janela própria do CTE Agente: abre o site numa janela do Edge (ou Chrome)
// em modo aplicativo, sem barra de endereço nem abas, com cara de programa.
// O Edge já vem em todo Windows: nada é instalado.
//
// A janela usa um perfil próprio, guardado ao lado do agente (no pendrive):
// a permissão de câmera/microfone, a senha lembrada e as fontes da aba Enviar
// ficam salvas e valem em qualquer PC onde o pendrive for usado.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function findBrowser() {
  if (process.platform !== 'win32') return '';
  const env = process.env;
  const bases = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const rel = [
    ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
    ['Google', 'Chrome', 'Application', 'chrome.exe'],
  ];
  for (const r of rel) {
    for (const b of bases) {
      const f = path.join(b, ...r);
      if (fs.existsSync(f)) return f;
    }
  }
  return '';
}

/**
 * Abre a URL numa janela própria. Devolve false se não achou Edge/Chrome
 * (aí quem chamou abre o navegador padrão).
 * onClose é chamado quando a janela é fechada pelo usuário.
 */
function openAppWindow(url, { profileDir, onClose } = {}) {
  const exe = process.env.CTE_BROWSER === 'padrao' ? '' : findBrowser();
  if (!exe) return false;
  fs.mkdirSync(profileDir, { recursive: true });
  const args = [
    `--app=${url}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,msEdgeSidebarV2,msHubApps,EdgeCollections',
    '--window-size=1440,900',
  ];
  const started = Date.now();
  const proc = spawn(exe, args, { stdio: 'ignore', windowsHide: false });
  proc.on('error', () => {});
  proc.on('exit', () => {
    // Saída quase imediata: a janela já estava aberta e o pedido foi
    // repassado a ela (não é o usuário fechando)
    if (Date.now() - started > 4000 && onClose) onClose();
  });
  return true;
}

module.exports = { openAppWindow, findBrowser };
