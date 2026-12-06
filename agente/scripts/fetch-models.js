/**
 * Baixa o modelo de detecção de pessoas (COCO-SSD Lite MobileNet v2, TensorFlow.js)
 * para a pasta models/coco-ssd. Rode com: npm run fetch-models
 *
 * O modelo é distribuído pelo projeto TensorFlow.js sob licença Apache 2.0.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const BASE = 'https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/';
const OUT = path.join(process.cwd(), 'models', 'coco-ssd');

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} em ${url}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const modelJson = await get(BASE + 'model.json');
  fs.writeFileSync(path.join(OUT, 'model.json'), modelJson);
  const model = JSON.parse(modelJson.toString('utf-8'));
  const files = model.weightsManifest.flatMap((g) => g.paths);
  for (const f of files) {
    const buf = await get(BASE + f);
    fs.writeFileSync(path.join(OUT, f), buf);
    console.log(`  ${f} (${(buf.length / 1024).toFixed(0)} KB)`);
  }
  console.log(`Modelo salvo em ${OUT}`);
})().catch((err) => {
  console.error('Falha ao baixar o modelo:', err.message);
  process.exit(1);
});
