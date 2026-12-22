// RapidOCR (PP-OCRv6) のブラウザ実装: 検出→輪郭ベースの矩形化→傾き補正つき切り出し→認識(CTC)。
// すべて端末内で処理し、画像は外部送信しない。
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

  // 凸包（monotone chain）
  function convexHull(pts) {
    if (pts.length < 3) return pts.slice();
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const pt of p) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
      lower.push(pt);
    }
    for (let i = p.length - 1; i >= 0; i--) {
      const pt = p[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
      upper.push(pt);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  // 最小面積矩形（rotating calipers）: {cx, cy, w, h, angle}（angleはx軸に対する回転）
  function minAreaRect(pts) {
    const hull = convexHull(pts);
    if (hull.length < 2) return null;
    if (hull.length === 2) {
      const [a, b] = hull;
      const w = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return { cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, w, h: 1, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    }
    let best = null;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const cos = Math.cos(-ang), sin = Math.sin(-ang);
      let minx = 1e18, maxx = -1e18, miny = 1e18, maxy = -1e18;
      for (const pt of hull) {
        const rx = pt[0] * cos - pt[1] * sin, ry = pt[0] * sin + pt[1] * cos;
        if (rx < minx) minx = rx; if (rx > maxx) maxx = rx;
        if (ry < miny) miny = ry; if (ry > maxy) maxy = ry;
      }
      const w = maxx - minx, h = maxy - miny, area = w * h;
      if (!best || area < best.area) {
        const ccx = (minx + maxx) / 2, ccy = (miny + maxy) / 2;
        const cos2 = Math.cos(ang), sin2 = Math.sin(ang);
        best = { area, w, h, angle: ang, cx: ccx * cos2 - ccy * sin2, cy: ccx * sin2 + ccy * cos2 };
      }
    }
    // 横長に正規化（w >= h）
    if (best.h > best.w) { const t = best.w; best.w = best.h; best.h = t; best.angle += Math.PI / 2; }
    return best;
  }

  function rectCorners(r, expand) {
    const w = r.w / 2 + expand, h = r.h / 2 + expand;
    const cos = Math.cos(r.angle), sin = Math.sin(r.angle);
    return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => [r.cx + x * cos - y * sin, r.cy + x * sin + y * cos]);
  }

  async function detect(sess, canvas) {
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
      for (let ch = 0; ch < 3; ch++) data[ch * rw * rh + i] = (img[i * 4 + ch] / 255 - mean[ch]) / std[ch];
    }
    const out = await sess.det.run({ x: new ort.Tensor("float32", data, [1, 3, rh, rw]) });
    const key = Object.keys(out)[0];
    const map = out[key].data, mw = out[key].dims[3], mh = out[key].dims[2];
    const bin = new Uint8Array(mw * mh);
    for (let i = 0; i < mw * mh; i++) bin[i] = map[i] > 0.3 ? 1 : 0;
    const label = new Int32Array(mw * mh).fill(-1);
    const quads = [];
    const stack = [];
    for (let s = 0; s < mw * mh; s++) {
      if (!bin[s] || label[s] >= 0) continue;
      const id = quads.length;
      let area = 0, sum = 0;
      const boundary = [];
      stack.length = 0; stack.push(s); label[s] = id;
      while (stack.length) {
        const p = stack.pop();
        const px = p % mw, py = (p / mw) | 0;
        area++; sum += map[p];
        let edge = false;
        if (px > 0) { if (bin[p - 1]) { if (label[p - 1] < 0) { label[p - 1] = id; stack.push(p - 1); } } else edge = true; }
        if (px < mw - 1) { if (bin[p + 1]) { if (label[p + 1] < 0) { label[p + 1] = id; stack.push(p + 1); } } else edge = true; }
        if (py > 0) { if (bin[p - mw]) { if (label[p - mw] < 0) { label[p - mw] = id; stack.push(p - mw); } } else edge = true; }
        if (py < mh - 1) { if (bin[p + mw]) { if (label[p + mw] < 0) { label[p + mw] = id; stack.push(p + mw); } } else edge = true; }
        if (edge) boundary.push([px, py]);
      }
      const score = sum / Math.max(1, area);
      if (area < 40 || score < 0.6 || boundary.length < 4) { quads.push(null); continue; }
      const rect = minAreaRect(boundary);
      if (!rect) { quads.push(null); continue; }
      // unclip: 面積×1.5/外周 だけ広げる（メーカー方式）
      const expand = (rect.w * rect.h * 1.5) / (2 * (rect.w + rect.h));
      quads.push(rectCorners(rect, expand));
    }
    const valid = quads.filter(Boolean);
    // 元画像座標へ
    const sx = canvas.width / mw, sy = canvas.height / mh;
    const res = valid.map(q => q.map(([x, y]) => [x * sx, y * sy]));
    // 読み順: 上端y→xで並べ、yが重なる行は入れ替える（メーカーの sorted_boxes 相当）
    const topY = q => Math.min(...q.map(p => p[1]));
    const topX = q => Math.min(...q.map(p => p[0]));
    res.sort((a, b) => topY(a) - topY(b) || topX(a) - topX(b));
    for (let i = 0; i < res.length - 1; i++) {
      for (let j = i; j > 0; j--) {
        const a = res[j], b = res[j - 1];
        const aY = topY(a), bY = topY(b), aH = Math.max(...a.map(p => p[1])) - aY;
        if (aY < bY + aH * 0.5 && topX(a) < topX(b)) { res[j] = b; res[j - 1] = a; } else break;
      }
    }
    return res;
  }

  function solveHomography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const n = 8;
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      const ta = A[col]; A[col] = A[piv]; A[piv] = ta;
      const tb = b[col]; b[col] = b[piv]; b[piv] = tb;
      const d = A[col][col];
      for (let j = col; j < n; j++) A[col][j] /= d; b[col] /= d;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = A[r][col]; if (!f) continue;
        for (let j = col; j < n; j++) A[r][j] -= f * A[col][j];
        b[r] -= f * b[col];
      }
    }
    return [...b, 1];
  }

  // 四隅の四角形を横長の帯に射影変換して切り出す（行の傾き補正）
  function warpQuad(srcCanvas, quad) {
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    let [tl, tr, br, bl] = quad;
    // 角の順序を TL,TR,BR,BL に整える
    const pts = quad.slice().sort((a, b) => a[1] - b[1]);
    const top = pts.slice(0, 2).sort((a, b) => a[0] - b[0]);
    const bot = pts.slice(2, 4).sort((a, b) => a[0] - b[0]);
    tl = top[0]; tr = top[1]; br = bot[1]; bl = bot[0];
    const w = Math.max(4, Math.round(Math.max(dist(tl, tr), dist(bl, br))));
    const h = Math.max(4, Math.round(Math.max(dist(tl, bl), dist(tr, br))));
    const out = document.createElement("canvas");
    out.width = w; out.height = h;
    const octx = out.getContext("2d");
    const od = octx.createImageData(w, h);
    const sd = srcCanvas.getContext("2d").getImageData(0, 0, srcCanvas.width, srcCanvas.height);
    const sdata = sd.data, odata = od.data, W = srcCanvas.width, H = srcCanvas.height;
    const Hm = solveHomography([[0, 0], [w, 0], [w, h], [0, h]], [tl, tr, br, bl]);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const den = Hm[6] * x + Hm[7] * y + Hm[8];
      const sx = (Hm[0] * x + Hm[1] * y + Hm[2]) / den, sy = (Hm[3] * x + Hm[4] * y + Hm[5]) / den;
      const o = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx >= W - 1 || sy >= H - 1) { odata[o] = 255; odata[o + 1] = 255; odata[o + 2] = 255; odata[o + 3] = 255; continue; }
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
      for (let ch = 0; ch < 3; ch++) {
        const i00 = (y0 * W + x0) * 4 + ch, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
        odata[o + ch] = (sdata[i00] * (1 - fx) + sdata[i10] * fx) * (1 - fy) + (sdata[i01] * (1 - fx) + sdata[i11] * fx) * fy;
      }
      odata[o + 3] = 255;
    }
    octx.putImageData(od, 0, 0);
    return out;
  }

  async function recognizeLine(sess, canvas, quad) {
    const strip = warpQuad(canvas, quad);
    const H = 48;
    const W = Math.max(8, Math.min(2048, Math.round(H * strip.width / strip.height)));
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(strip, 0, 0, W, H);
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
      if (best !== prev && best !== 0) {
        text += best <= _dict.length ? _dict[best - 1] : " ";
        confSum += bestV; confN++;
      }
      prev = best;
    }
    return { text, score: confN ? confSum / confN : 0 };
  }

  async function recognize(source) {
    const t0 = performance.now();
    const sess = await load();
    const canvas = source instanceof HTMLCanvasElement ? source : toCanvas(source, 0);
    const quads = await detect(sess, canvas);
    const lines = [];
    for (const q of quads) {
      const r = await recognizeLine(sess, canvas, q);
      const t = r.text.replace(/\s+/g, " ").trim();
      if (t) lines.push({ text: t, score: r.score });
    }
    return { text: lines.map(l => l.text).join("\n"), lines, ms: Math.round(performance.now() - t0) };
  }

  window.RapidOCR = { recognize, load };
})();
