// Ações de montagem do OBS usadas pelo painel: criar cena de câmera e adicionar
// fontes à cena. Separadas da tela para poderem ser testadas no servidor (Node).

export const NAME_RE = /^[A-Za-z0-9_-]+$/;
export const DEFAULT_MIC = 'audio1';

// Mesmas configurações das fontes que já vêm prontas (obs/scenes-cte.json).
// Decodificação por hardware desligada: o vídeo do navegador muda de resolução
// durante o envio e, com ela ligada, a imagem corrompe.
export function cameraSettings(name) {
  return {
    is_local_file: false,
    input: `rtsp://mediamtx:8554/${name}`,
    input_format: '',
    reconnect_delay_sec: 2,
    restart_on_activate: false,
    close_when_inactive: false,
    hw_decode: false,
    buffering_mb: 1,
    ffmpeg_options: 'rtsp_transport=tcp fflags=nobuffer',
    clear_on_media_end: false,
  };
}

// cam4 -> "Câmera 4"; tela -> "Câmera tela"
export function sceneNameFor(name) {
  const m = /^cam(\d+)$/i.exec(name);
  return m ? `Câmera ${Number(m[1])}` : `Câmera ${name}`;
}

async function inputMap(obs) {
  const { inputs } = await obs.call('GetInputList');
  return new Map(inputs.map((i) => [i.inputName, i]));
}

// Próximo nome camN que ainda não existe no OBS
export async function nextFreeCamName(obs) {
  const inputs = await inputMap(obs);
  for (let n = 1; ; n++) if (!inputs.has(`cam${n}`)) return `cam${n}`;
}

async function canvas(obs) {
  const v = await obs.call('GetVideoSettings');
  return { w: v.baseWidth, h: v.baseHeight };
}

// Encaixa a fonte num retângulo da tela, mantendo a proporção e centralizada nele
async function setBox(obs, sceneName, sceneItemId, x, y, w, h) {
  await obs.call('SetSceneItemTransform', {
    sceneName,
    sceneItemId,
    sceneItemTransform: {
      positionX: x,
      positionY: y,
      alignment: 5,
      boundsType: 'OBS_BOUNDS_SCALE_INNER',
      boundsAlignment: 0,
      boundsWidth: w,
      boundsHeight: h,
    },
  });
}

// Câmera ocupa a tela toda, mantendo a proporção (como "Ajustar à tela" no OBS)
async function fitToScreen(obs, sceneName, sceneItemId) {
  const c = await canvas(obs);
  await setBox(obs, sceneName, sceneItemId, 0, 0, c.w, c.h);
}

// Põe uma fonte na cena. Se ainda não existe uma fonte com esse nome no OBS,
// cria uma que recebe o envio com esse nome (câmera, tela ou microfone).
export async function addSourceToScene(obs, sceneName, sourceName) {
  const inputs = await inputMap(obs);
  const existing = inputs.get(sourceName);
  if (!existing && !NAME_RE.test(sourceName)) throw new Error('Nome: use só letras, números, - e _');
  let sceneItemId;
  let kind;

  if (existing) {
    const items = (await obs.call('GetSceneItemList', { sceneName })).sceneItems;
    if (items.some((it) => it.sourceName === sourceName)) {
      throw new Error(`"${sourceName}" já está nesta cena`);
    }
    ({ sceneItemId } = await obs.call('CreateSceneItem', { sceneName, sourceName }));
    kind = existing.inputKind;
  } else {
    ({ sceneItemId } = await obs.call('CreateInput', {
      sceneName,
      inputName: sourceName,
      inputKind: 'ffmpeg_source',
      inputSettings: cameraSettings(sourceName),
      sceneItemEnabled: true,
    }));
    kind = 'ffmpeg_source';
  }

  // Só câmeras recebidas são ajustadas à tela; imagens, textos etc. ficam como estão
  if (kind === 'ffmpeg_source') await fitToScreen(obs, sceneName, sceneItemId);
  return sceneItemId;
}

// Cria a cena "Câmera N" com a câmera camN (criada se preciso) e o microfone audio1
export async function createCameraScene(obs, camName, mic = DEFAULT_MIC) {
  if (!NAME_RE.test(camName)) throw new Error('Nome: use só letras, números, - e _');
  const sceneName = sceneNameFor(camName);
  const { scenes } = await obs.call('GetSceneList');
  if (scenes.some((s) => s.sceneName === sceneName)) throw new Error(`A cena "${sceneName}" já existe`);

  await obs.call('CreateScene', { sceneName });
  await addSourceToScene(obs, sceneName, camName);
  await addMic(obs, sceneName, mic, [camName]);
  return sceneName;
}

async function addMic(obs, sceneName, mic, exclude) {
  if (!mic || exclude.includes(mic)) return;
  if ((await inputMap(obs)).has(mic)) await obs.call('CreateSceneItem', { sceneName, sourceName: mic });
}

// Modelos de cena com duas câmeras
export const LAYOUTS = {
  lado: { label: 'Lado a lado', name: (a, b) => `${a} | ${b}` },
  canto: { label: 'Câmera no canto', name: (a, b) => `${a} + ${b} no canto` },
};

// Cria uma cena com duas câmeras (criadas se preciso) no modelo escolhido
// e o microfone audio1. "canto": a principal na tela toda e a segunda pequena
// no canto inferior direito, por cima.
export async function createLayoutScene(obs, layout, main, second, mic = DEFAULT_MIC) {
  const def = LAYOUTS[layout];
  if (!def) throw new Error('Modelo desconhecido');
  if (!main || !second) throw new Error('Escolha as duas câmeras');
  if (main === second) throw new Error('Escolha duas câmeras diferentes');
  const sceneName = def.name(main, second);
  const { scenes } = await obs.call('GetSceneList');
  if (scenes.some((s) => s.sceneName === sceneName)) throw new Error(`A cena "${sceneName}" já existe`);

  await obs.call('CreateScene', { sceneName });
  const idA = await addSourceToScene(obs, sceneName, main);
  const idB = await addSourceToScene(obs, sceneName, second);
  const c = await canvas(obs);

  if (layout === 'lado') {
    await setBox(obs, sceneName, idA, 0, 0, c.w / 2, c.h);
    await setBox(obs, sceneName, idB, c.w / 2, 0, c.w / 2, c.h);
  } else {
    const w = Math.round(c.w * 0.3);
    const h = Math.round(c.h * 0.3);
    const m = Math.round(c.h * 0.04);
    await setBox(obs, sceneName, idA, 0, 0, c.w, c.h);
    await setBox(obs, sceneName, idB, c.w - w - m, c.h - h - m, w, h);
  }

  await addMic(obs, sceneName, mic, [main, second]);
  return sceneName;
}
