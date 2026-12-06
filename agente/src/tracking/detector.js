/**
 * Detector de pessoas baseado no modelo COCO-SSD Lite (TensorFlow.js).
 *
 * Roda inteiramente em JavaScript/WebAssembly (sem dependências nativas), então
 * funciona igual no modo desenvolvimento e na versão instalada.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { APP_ROOT, DATA_DIR } = require('../paths');

const MODEL_BASE_URL = 'https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/';
const BUNDLED_MODEL_DIR = path.join(APP_ROOT, 'models', 'coco-ssd');
const CACHED_MODEL_DIR = path.join(DATA_DIR, 'models', 'coco-ssd');

// Índice da classe "pessoa" na saída de scores do modelo COCO-SSD
const PERSON_CLASS = 0;

let tf = null;
let model = null;
let loading = null;
let backendName = null;

function httpGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} ao baixar ${url}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

function modelIsComplete(dir) {
  const jsonPath = path.join(dir, 'model.json');
  if (!fs.existsSync(jsonPath)) return false;
  try {
    const json = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
    return json.weightsManifest.flatMap((g) => g.paths).every((p) => fs.existsSync(path.join(dir, p)));
  } catch {
    return false;
  }
}

/** Encontra o modelo empacotado ou baixa uma cópia para a pasta de dados. */
async function ensureModelFiles() {
  if (modelIsComplete(BUNDLED_MODEL_DIR)) return BUNDLED_MODEL_DIR;
  if (modelIsComplete(CACHED_MODEL_DIR)) return CACHED_MODEL_DIR;

  console.log('[Tracking] Baixando modelo de detecção de pessoas (~18 MB, só na primeira vez)...');
  fs.mkdirSync(CACHED_MODEL_DIR, { recursive: true });
  const jsonBuf = await httpGet(MODEL_BASE_URL + 'model.json');
  const json = JSON.parse(jsonBuf.toString('utf-8'));
  for (const file of json.weightsManifest.flatMap((g) => g.paths)) {
    fs.writeFileSync(path.join(CACHED_MODEL_DIR, file), await httpGet(MODEL_BASE_URL + file));
  }
  // model.json por último: marca o download como completo
  fs.writeFileSync(path.join(CACHED_MODEL_DIR, 'model.json'), jsonBuf);
  console.log('[Tracking] Modelo salvo em', CACHED_MODEL_DIR);
  return CACHED_MODEL_DIR;
}

async function initBackend() {
  tf = require('@tensorflow/tfjs-core');
  require('@tensorflow/tfjs-backend-cpu');
  try {
    const wasm = require('@tensorflow/tfjs-backend-wasm');
    const wasmDir = path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm.wasm'));
    wasm.setWasmPaths(wasmDir + path.sep);
    await tf.setBackend('wasm');
  } catch (err) {
    console.warn('[Tracking] Backend WebAssembly indisponível, usando CPU (mais lento):', err.message);
    await tf.setBackend('cpu');
  }
  await tf.ready();
  backendName = tf.getBackend();
}

async function loadModel() {
  if (model) return model;
  if (loading) return loading;

  loading = (async () => {
    const dir = await ensureModelFiles();
    if (!tf) await initBackend();
    const converter = require('@tensorflow/tfjs-converter');

    const json = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'), 'utf-8'));
    const weightSpecs = json.weightsManifest.flatMap((g) => g.weights);
    const weightData = Buffer.concat(
      json.weightsManifest.flatMap((g) => g.paths).map((p) => fs.readFileSync(path.join(dir, p)))
    );
    const arrayBuffer = weightData.buffer.slice(weightData.byteOffset, weightData.byteOffset + weightData.byteLength);

    const loaded = await converter.loadGraphModel(
      tf.io.fromMemory({
        modelTopology: json.modelTopology,
        format: json.format,
        generatedBy: json.generatedBy,
        convertedBy: json.convertedBy,
        weightSpecs,
        weightData: arrayBuffer
      })
    );

    // Aquecimento: a primeira inferência compila os kernels
    const warm = tf.zeros([1, 180, 320, 3], 'int32');
    const out = await loaded.executeAsync(warm);
    tf.dispose([warm, out]);

    console.log(`[Tracking] Modelo carregado (backend: ${backendName})`);
    model = loaded;
    return model;
  })();

  try {
    return await loading;
  } finally {
    loading = null;
  }
}

/**
 * Detecta pessoas em um frame RGB.
 * @param {Buffer} rgb pixels RGB24 (width * height * 3 bytes)
 * @returns {Promise<Array<{x:number,y:number,w:number,h:number,score:number}>>} caixas normalizadas (0-1)
 */
async function detectPeople(rgb, width, height, minScore = 0.45) {
  const m = await loadModel();

  const input = tf.tensor4d(new Int32Array(rgb), [1, height, width, 3], 'int32');
  const outputs = await m.executeAsync(input);
  input.dispose();

  // Saída: [scores (1, N, classes), boxes (1, N, 1, 4) como ymin, xmin, ymax, xmax]
  const [scoresT, boxesT] = outputs;
  const numClasses = scoresT.shape[2];
  const numBoxes = scoresT.shape[1];
  const scores = scoresT.dataSync();
  const boxes = boxesT.dataSync();
  tf.dispose(outputs);

  const personScores = new Float32Array(numBoxes);
  for (let i = 0; i < numBoxes; i++) personScores[i] = scores[i * numClasses + PERSON_CLASS];

  const boxesTensor = tf.tensor2d(boxes, [numBoxes, 4]);
  const scoresTensor = tf.tensor1d(personScores);
  const keepT = await tf.image.nonMaxSuppressionAsync(boxesTensor, scoresTensor, 10, 0.5, minScore);
  const keep = keepT.dataSync();
  tf.dispose([boxesTensor, scoresTensor, keepT]);

  return Array.from(keep).map((i) => {
    const ymin = Math.max(0, boxes[i * 4]);
    const xmin = Math.max(0, boxes[i * 4 + 1]);
    const ymax = Math.min(1, boxes[i * 4 + 2]);
    const xmax = Math.min(1, boxes[i * 4 + 3]);
    return { x: xmin, y: ymin, w: xmax - xmin, h: ymax - ymin, score: personScores[i] };
  });
}

function getBackend() {
  return backendName;
}

module.exports = { loadModel, detectPeople, getBackend };
