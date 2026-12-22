// RapidOCR (PP-OCRv6) のブラウザ実装: 検出→行切り出し→認識(CTC)。すべて端末内で処理し、画像は外部送信しない。
// 使い方: await RapidOCR.recognize(canvasOrImage) -> { text, lines: [{text, score}], ms }
(function () {
  const BASE = document.currentScript ? document.currentScript.src.replace(/[^/]+$/, "") : "ocr-rapid/";
  let _sess = null, _dict = null, _loading = null;

  async function load() {
    if (_sess) return _sess;
    if (_loading) return _loading;
    _loading = (async () => {
      if (!window.ort) {
        await new Promise((res, rej) => {
          const s = document.createElement("script");
          s.src = BASE + "ort.wasm.min.js";
          s.onload = res; s.onerror = rej;
          document.head.appendChild(s);
        });
      }
      ort.env.wasm.wasmPaths = BASE;
      ort.env.wasm.numThreads = 1;
      const opt = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
      const [det, rec, dict] = await Promise.all([
        ort.InferenceSession.create(BASE + "det.onnx", opt),
        ort.InferenceSession.create(BASE + "rec.onnx", opt),
        fetch(BASE + "dict.json").then(r => r.json()),
      ]);
      _dict = dict;
      _sess = { det, rec };
      return _sess;
    })();
    return _loading;
  }

  function toCanvas(source, maxSide) {
    const w = source.naturalWidth || source.width, h = source.naturalHeight || source.height;
    const scale = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
    const c = document.createElement("canvas");
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
    return c;
  }

  async function detect(sess, canvas) {
    // 長辺960以下・32の倍数にリサイズ
    let scale = Math.min(1, 960 / Math.max(canvas.width, canvas.height));
    let rw = Math.max(32, Math.round(canvas.width * scale / 32) * 32);
    let rh = Math.max(32, Math.round(canvas.height * scale / 32) * 32);
    const c = document.createElement("canvas");
    c.width = rw; c.height = rh;
    const ctx = c.getContext("2d");
    ctx.drawImage(canvas, 0, 0, rw, rh);
    const img = ctx.getImageData(0, 0, rw, rh).data;
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    const data = new Float32Array(3 * rw * rh);
    for (let i = 0; i < rw * rh; i++) {
      for (let ch = 0; ch < 3; ch++) {
        data[ch * rw * rh + i] = (img[i * 4 + ch] / 255 - mean[ch]) / std[ch];
      }
    }
    const out = await sess.det.run({ x: new ort.Tensor("float32", data, [1, 3, rh, rw]) });
    const key = Object.keys(out)[0];
    const map = out[key].data, mw = out[key].dims[3], mh = out[key].dims[2];
    // 2値化→連結成分→バウンディングボックス（DB後処理の近似）
    const bin = new Uint8Array(mw * mh);
    for (let i = 0; i < mw * mh; i++) bin[i] = map[i] > 0.3 ? 1 : 0;
    const label = new Int32Array(mw * mh).fill(-1);
    const boxes = [];
    const stack = [];
    for (let s = 0; s < mw * mh; s++) {
      if (!bin[s] || label[s] >= 0) continue;
      const id = boxes.length;
      let minx = mw, maxx = 0, miny = mh, maxy = 0, area = 0, sum = 0;
      stack.length = 0; stack.push(s); label[s] = id;
      while (stack.length) {
        const p = stack.pop();
        const px = p % mw, py = (p / mw) | 0;
        if (px < minx) minx = px; if (px > maxx) maxx = px;
        if (py < miny) miny = py; if (py > maxy) maxy = py;
        area++; sum += map[p];
        if (px > 0 && bin[p - 1] && label[p - 1] < 0) { label[p - 1] = id; stack.push(p - 1); }
        if (px < mw - 1 && bin[p + 1] && label[p + 1] < 0) { label[p + 1] = id; stack.push(p + 1); }
        if (py > 0 && bin[p - mw] && label[p - mw] < 0) { label[p - mw] = id; stack.push(p - mw); }
        if (py < mh - 1 && bin[p + mw] && label[p + mw] < 0) { label[p + mw] = id; stack.push(p + mw); }
      }
      const meanProb = sum / Math.max(1, area);
      if (area < 40 || meanProb < 0.5) continue;
      // unclip近似: 面積と外周から拡張量を出す
      const bw = maxx - minx + 1, bh = maxy - miny + 1;
      const off = (area * 1.5) / (2 * (bw + bh));
      boxes.push({ minx: minx - off, maxx: maxx + off, miny: miny - off, maxy: maxy + off });
    }
    // 元画像座標へ
    const sx = canvas.width / mw, sy = canvas.height / mh;
    const res = boxes.map(b => ({
      x: Math.max(0, b.minx * sx), y: Math.max(0, b.miny * sy),
      w: Math.min(canvas.width, (b.maxx + 1) * sx) - Math.max(0, b.minx * sx),
      h: Math.min(canvas.height, (b.maxy + 1) * sy) - Math.max(0, b.miny * sy),
    })).filter(b => b.w >= 8 && b.h >= 8);
    // 読み順: 行（y中心の近さ）→ x
    res.sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || a.x - b.x);
    const rows = [];
    for (const b of res) {
      const cy = b.y + b.h / 2;
      const row = rows.find(r => Math.abs(r.cy - cy) < Math.max(b.h, r.h) * 0.6);
      if (row) { row.items.push(b); row.cy = (row.cy * (row.items.length - 1) + cy) / row.items.length; row.h = Math.max(row.h, b.h); }
      else rows.push({ cy, h: b.h, items: [b] });
    }
    rows.sort((a, b) => a.cy - b.cy);
    const ordered = [];
    for (const r of rows) { r.items.sort((a, b) => a.x - b.x); ordered.push(...r.items); }
    return ordered;
  }

  async function recognizeLine(sess, canvas, box) {
    const padY = box.h * 0.25, padX = 4;
    const x0 = Math.max(0, box.x - padX), y0 = Math.max(0, box.y - padY);
    const x1 = Math.min(canvas.width, box.x + box.w + padX), y1 = Math.min(canvas.height, box.y + box.h + padY);
    const cw = Math.max(4, Math.round(x1 - x0)), ch = Math.max(4, Math.round(y1 - y0));
    const H = 48;
    const W = Math.max(8, Math.min(2048, Math.round(H * cw / ch)));
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(canvas, x0, y0, cw, ch, 0, 0, W, H);
    const img = ctx.getImageData(0, 0, W, H).data;
    const data = new Float32Array(3 * H * W);
    for (let i = 0; i < H * W; i++) {
      for (let chn = 0; chn < 3; chn++) data[chn * H * W + i] = (img[i * 4 + chn] / 255 - 0.5) / 0.5;
    }
    const out = await sess.rec.run({ x: new ort.Tensor("float32", data, [1, 3, H, W]) });
    const key = Object.keys(out)[0];
    const probs = out[key].data, T = out[key].dims[1], C = out[key].dims[2];
    let text = "", prev = -1, confSum = 0, confN = 0;
    for (let t = 0; t < T; t++) {
      let best = 0, bestV = -Infinity;
      const off = t * C;
      for (let i = 0; i < C; i++) if (probs[off + i] > bestV) { bestV = probs[off + i]; best = i; }
      if (best !== prev) {
        if (best !== 0) {
          text += best <= _dict.length ? _dict[best - 1] : " ";
          confSum += bestV; confN++;
        }
      }
      prev = best;
    }
    return { text, score: confN ? confSum / confN : 0 };
  }

  async function recognize(source) {
    const t0 = performance.now();
    const sess = await load();
    const canvas = source instanceof HTMLCanvasElement ? source : toCanvas(source, 0);
    const boxes = await detect(sess, canvas);
    const lines = [];
    for (const b of boxes) {
      const r = await recognizeLine(sess, canvas, b);
      const t = r.text.replace(/\s+/g, " ").trim();
      if (t) lines.push({ text: t, score: r.score });
    }
    return { text: lines.map(l => l.text).join("\n"), lines, ms: Math.round(performance.now() - t0) };
  }

  window.RapidOCR = { recognize, load };
})();
