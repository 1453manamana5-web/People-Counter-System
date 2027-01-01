// BodyPix returns a stride-16 person logit and 24 part logits per grid cell.
// Interpolate directly in unpadded image coordinates. Sigmoid preserves the
// argmax and sigmoid(0) = 0.5. Background needs no part classification.
export function decodePartMask(scores, heat, cols, rows, width, height, padX = 0, padY = 0) {
  const classes = 24;
  if (scores.length !== cols * rows || heat.length !== scores.length * classes || cols < 1 || rows < 1)
    throw new Error('身体部位モデルの出力サイズが一致しません。');
  const data = new Int8Array(width * height).fill(-1);
  const scaleX = (cols - 1) / Math.max(1, width + 2 * padX - 1);
  const scaleY = (rows - 1) / Math.max(1, height + 2 * padY - 1);
  for (let y = 0; y < height; y++) {
    const sy = (y + padY) * scaleY, top = Math.floor(sy), bottom = Math.min(rows - 1, top + 1);
    const fy = sy - top;
    for (let x = 0; x < width; x++) {
      const sx = (x + padX) * scaleX, left = Math.floor(sx), right = Math.min(cols - 1, left + 1);
      const fx = sx - left;
      const a = top * cols + left, b = top * cols + right, c = bottom * cols + left, d = bottom * cols + right;
      const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
      if (!(scores[a] * wa + scores[b] * wb + scores[c] * wc + scores[d] * wd > 0)) continue;
      let best = -Infinity, id = -1;
      for (let k = 0; k < classes; k++) {
        const value = heat[a * classes + k] * wa + heat[b * classes + k] * wb +
          heat[c * classes + k] * wc + heat[d * classes + k] * wd;
        if (value > best) { best = value; id = k; }
      }
      data[y * width + x] = id;
    }
  }
  return { width, height, data };
}

// Only read the two small model grids back from TFJS. Avoid materializing
// a width × height × 24 tensor (and its sigmoid) for every camera frame.
export async function inferPartMask(tf, model, frame, maskWidth = 288) {
  const sourceH = frame.shape?.[0] || frame.height, sourceW = frame.shape?.[1] || frame.width;
  const scale = Math.min(1, maskWidth / sourceW), width = Math.round(sourceW * scale), height = Math.round(sourceH * scale);
  const targetW = Math.floor(width / 16) * 16 + 1, targetH = Math.floor(height / 16) * 16 + 1;
  const targetAspect = targetW / targetH;
  const padX = width / height < targetAspect ? Math.round((height * targetAspect - width) / 2) : 0;
  const padY = width / height >= targetAspect ? Math.round((width / targetAspect - height) / 2) : 0;
  const tensors = tf.tidy(() => {
    const input = frame.shape ? frame : tf.browser.fromPixels(frame);
    const small = width === sourceW && height === sourceH ? input : tf.image.resizeBilinear(input, [height, width]);
    const padded = tf.pad3d(small, [[padY, padY], [padX, padX], [0, 0]]);
    const resized = tf.image.resizeBilinear(padded, [targetH, targetW]);
    const output = model.baseModel.predict(resized);
    return { person: output.segmentation, parts: output.partHeatmaps };
  });
  try {
    const [scores, heat] = await Promise.all([tensors.person.data(), tensors.parts.data()]);
    const [rows, cols] = tensors.person.shape;
    return decodePartMask(scores, heat, cols, rows, width, height, padX, padY);
  } finally {
    tensors.person.dispose(); tensors.parts.dispose();
  }
}
