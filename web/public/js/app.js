// Abas da página única: Painel, Enviar e OBS completo.
// Trocar de aba só mostra/esconde seções, sem recarregar a página: o envio de
// câmera, a conexão do painel e a do OBS completo continuam abertos.
'use strict';

(function () {
  const VIEWS = ['painel', 'enviar', 'obs'];
  const OBS_URL = 'obs/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=obs/websockify';
  const opened = new Set();

  function show(view) {
    if (!VIEWS.includes(view)) view = 'painel';
    document.body.dataset.view = view;
    for (const v of VIEWS) document.getElementById('view-' + v).hidden = v !== view;
    for (const a of document.querySelectorAll('.tabs a')) a.classList.toggle('active', a.dataset.view === view);

    // Cada aba só é preparada na primeira vez que é aberta: assim quem usa só o
    // painel não recebe o pedido de câmera, e o OBS completo só carrega se usado.
    if (!opened.has(view)) {
      opened.add(view);
      if (view === 'enviar') window.dispatchEvent(new Event('cte:open-enviar'));
      if (view === 'obs') document.getElementById('obs-frame').src = OBS_URL;
    }
  }

  window.addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1));

  // Aviso na aba "Enviar" enquanto alguma fonte estiver enviando
  setInterval(() => {
    const sending = document.querySelector(
      '#slots .slot-head .dot.ok, #slots .slot-head .dot.warn, #ipcam-list .slot-head .dot.ok, #ipcam-list .slot-head .dot.warn');
    document.getElementById('send-live').hidden = !sending;
  }, 1000);
})();
