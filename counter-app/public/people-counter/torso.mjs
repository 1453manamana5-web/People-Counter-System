import { inferPartMask } from './torso-decoder.mjs?v=18';
const TF_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@4.22.0/dist/tf-backend-wasm.min.js';
const WASM_PATH = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@4.22.0/dist/';
const BODY_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow-models/body-pix@2.2.1/dist/body-pix.min.umd.js';
const scripts = new Map();
let runtimePromise = null;
function script(url) {
  if (scripts.has(url)) return scripts.get(url);
  const promise = new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element.src = url; element.crossOrigin = 'anonymous';
    element.onload = resolve;
    element.onerror = () => { scripts.delete(url); element.remove(); reject(new Error('胴体確認のプログラムを読み込めませんでした')); };
    document.head.append(element);
  });
  scripts.set(url, promise); return promise;
}
async function runtime() {
  if (!runtimePromise) runtimePromise = (async () => {
    await script(TF_URL);
    const tf = globalThis.tf;
    try {
      await script(WASM_URL);
      tf.wasm.setWasmPaths(WASM_PATH);
      if (!await tf.setBackend('wasm')) throw new Error('WASM unavailable');
      await tf.ready();
    } catch {
      if (!await tf.setBackend('webgl')) throw new Error('このブラウザで胴体確認を実行できません。Safariを更新して再試行してください。');
      await tf.ready();
    }
    await script(BODY_URL);
    if (!globalThis['body-pix']?.load) throw new Error('胴体確認のプログラムを準備できませんでした');
    return globalThis['body-pix'];
  })().catch(error => { runtimePromise = null; throw error; });
  return runtimePromise;
}
// Spend a bounded mask pixel budget on a single shared view of small
// people. A shared crop keeps overlapping boxes on the same part mask.
export function personFocus(detections, width, height, maskWidth = 288) {
  if (!detections?.length || !(width > 0 && height > 0 && maskWidth > 0)) return null;
  let left = width, top = height, right = 0, bottom = 0;
  let largest = 0;
  const crowded = detections.length >= 3;
  for (const detection of detections) {
    const b = detection?.boundingBox;
    if (!b || ![b.originX, b.originY, b.width, b.height].every(Number.isFinite) ||
      b.width <= 0 || b.height <= 0 || b.height >= height * 0.42 ||
      b.originX >= width || b.originY >= height || b.originX + b.width <= 0 || b.originY + b.height <= 0) return null;
    largest = Math.max(largest, b.height);
    // Leave context for shoulders, feet, walking motion and box jitter.
    const dx = crowded ? b.height * 0.18 : Math.max(b.width * 0.5, b.height * 0.35);
    const dy = b.height * (crowded ? 0.12 : 0.24);
    left = Math.min(left, b.originX - dx);
    top = Math.min(top, b.originY - dy);
    right = Math.max(right, b.originX + b.width + dx);
    bottom = Math.max(bottom, b.originY + b.height + dy);
  }
  const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top));
  const w = Math.min(width, Math.ceil(right)) - x, h = Math.min(height, Math.ceil(bottom)) - y;
  // Keep the normal budget for close visitors, small groups and the
  // 320px retry. Only a distant crowd needs more samples across each torso.
  const boost = crowded && largest < height * 0.28 && maskWidth === 288;
  const budget = Math.min(width, boost ? 352 : maskWidth) ** 2 * height / width;
  const scale = Math.min(1, Math.sqrt(budget / (w * h)), (boost ? 608 : 544) / w, 384 / h);
  if (w * h > width * height * 0.75 || Math.min(w, h) * scale < 32) return null;
  // BodyPix runs on a stride-16 grid. Avoid another resize and padding
  // when possible, without enlarging the original camera image.
  const align = size => {
    const pixels = size * scale;
    if (!crowded || pixels < 96) return Math.round(pixels);
    return Math.min(size, Math.round((pixels - 1) / 16) * 16 + 1);
  };
  return { crop: { x, y, width: w, height: h }, width: align(w), height: align(h) };
}

export async function createTorsoVerifier() {
  const bodyPix = await runtime();
  const model = await bodyPix.load({ architecture: 'MobileNetV1', outputStride: 16, multiplier: 0.75, quantBytes: 2 });
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return {
    async detect(frame, maskWidth, detections) {
      const view = context && personFocus(detections, frame.width, frame.height, maskWidth);
      if (!view) return inferPartMask(globalThis.tf, model, frame, maskWidth);
      const { crop, width, height } = view;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(frame, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
      const mask = await inferPartMask(globalThis.tf, model, canvas, width);
      // One transient luminance channel restricted to torso pixels. No
      // image, face or descriptor is kept by the tracker.
      let luma;
      try {
        const rgba = context.getImageData(0, 0, width, height).data;
        luma = new Uint8Array(mask.data.length);
        for (let i = 0; i < mask.data.length; i++) {
          if (mask.data[i] !== 12 && mask.data[i] !== 13) continue;
          const j = i * 4;
          luma[i] = (77 * rgba[j] + 150 * rgba[j + 1] + 29 * rgba[j + 2]) >> 8;
        }
      } catch { /* Motion matching still works when pixel reads are blocked. */ }
      return { ...mask, crop, luma };
    },
    close() { canvas.width = canvas.height = 0; model.dispose(); },
  };
}
