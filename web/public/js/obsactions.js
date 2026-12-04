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

// Câmera ocupa a tela toda, mantendo a proporção (como "Ajustar à tela" no OBS)
async function fitToScreen(obs, sceneName, sceneItemId) {
  const v = await obs.call('GetVideoSettings');
  await obs.call('SetSceneItemTransform', {
    sceneName,
    sceneItemId,
    sceneItemTransform: {
      positionX: 0,
      positionY: 0,
      alignment: 5,
      boundsType: 'OBS_BOUNDS_SCALE_INNER',
      boundsAlignment: 0,
      boundsWidth: v.baseWidth,
      boundsHeight: v.baseHeight,
    },
  });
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
  const inputs = await inputMap(obs);
  if (mic && mic !== camName && inputs.has(mic)) {
    await obs.call('CreateSceneItem', { sceneName, sourceName: mic });
  }
  return sceneName;
}
