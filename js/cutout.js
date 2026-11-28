// マスク（人らしさ 0〜1）から「シール風の切り抜き画像」と「当たり判定の多角形」を作る

/**
 * @param {HTMLCanvasElement} src   元画像（マスクと同じ向き）
 * @param {Float32Array} conf       人らしさ (mw*mh)
 * @returns {{img: HTMLCanvasElement, poly: number[][], rawCount: number} | null}
 */
export function makePiece(src, conf, mw, mh, { eps = 1.5, border = 2, gridMax = 160 } = {}) {
  const W = src.width, H = src.height;

  // (a) 縮小しながら平均 → 二値化（周囲に余白を付ける）
  const s = Math.max(1, Math.ceil(Math.max(mw, mh) / gridMax));
  const iw = Math.ceil(mw / s), ih = Math.ceil(mh / s);
  const P = border + 2;
  const gw = iw + 2 * P, gh = ih + 2 * P;
  let grid = new Uint8Array(gw * gh);
  for (let gy = 0; gy < ih; gy++) {
    for (let gx = 0; gx < iw; gx++) {
      let sum = 0, n = 0;
      const y1 = Math.min(mh, (gy + 1) * s), x1 = Math.min(mw, (gx + 1) * s);
      for (let y = gy * s; y < y1; y++)
        for (let x = gx * s; x < x1; x++) { sum += conf[y * mw + x]; n++; }
      grid[(gy + P) * gw + gx + P] = sum / n > 0.5 ? 1 : 0;
    }
  }

  // (b) 細いノイズを消す → 一番大きい塊だけ残す
  grid = morph(morph(grid, gw, gh, false), gw, gh, true);
  const comp = largestComponent(grid, gw, gh);
  if (comp.area < 40) return null;

  // (c) シールのフチの分だけ太らせる（当たり判定もフチ込みになる）
  let bin = comp.bin;
  for (let i = 0; i < border; i++) bin = morph(bin, gw, gh, true);

  // (d) 外周 → 多角形
  const contour = traceContour(bin, gw, gh);
  if (contour.length < 3) return null;
  const kx = (W / mw) * s, ky = (H / mh) * s;
  const raw = contour.map(([x, y]) => [(x - P + 0.5) * kx, (y - P + 0.5) * ky]);
  let poly = rdpClosed(raw, eps * kx);
  if (poly.length < 3) poly = raw;

  // (e) マスクを透明度にした写真
  const full = document.createElement("canvas");
  full.width = W; full.height = H;
  const fctx = full.getContext("2d");
  fctx.drawImage(src, 0, 0);
  const id = fctx.getImageData(0, 0, W, H);
  const d = id.data;
  for (let y = 0; y < H; y++) {
    const my = Math.min(mh - 1, (y * mh / H) | 0);
    for (let x = 0; x < W; x++) {
      const mx = Math.min(mw - 1, (x * mw / W) | 0);
      const i = (y * W + x) * 4 + 3;
      d[i] = d[i] * smoothstep(0.35, 0.65, conf[my * mw + mx]);
    }
  }
  fctx.putImageData(id, 0, 0);

  // (f) 外接矩形で切り出し、白フチ + 影を付ける
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of raw) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const pad = Math.ceil(kx * 2) + 8;
  const ox = Math.floor(minX - pad), oy = Math.floor(minY - pad);
  const cw = Math.ceil(maxX + pad) - ox, ch = Math.ceil(maxY + pad) - oy;

  const shape = document.createElement("canvas");
  shape.width = cw; shape.height = ch;
  const sctx = shape.getContext("2d");
  sctx.fillStyle = sctx.strokeStyle = "#fff";
  sctx.beginPath();
  raw.forEach(([x, y], i) => (i ? sctx.lineTo(x - ox, y - oy) : sctx.moveTo(x - ox, y - oy)));
  sctx.closePath();
  sctx.fill();
  sctx.lineWidth = kx;
  sctx.lineJoin = "round";
  sctx.stroke();

  const photo = document.createElement("canvas");
  photo.width = cw; photo.height = ch;
  const pctx = photo.getContext("2d");
  pctx.drawImage(full, -ox, -oy);
  pctx.globalCompositeOperation = "destination-in";
  pctx.drawImage(shape, 0, 0);

  const out = document.createElement("canvas");
  out.width = cw; out.height = ch;
  const octx = out.getContext("2d");
  octx.shadowColor = "rgba(40,30,80,.35)";
  octx.shadowBlur = Math.max(4, kx * 1.5);
  octx.shadowOffsetY = Math.max(2, kx * 0.6);
  octx.drawImage(shape, 0, 0);
  octx.shadowColor = "transparent";
  octx.drawImage(photo, 0, 0);

  return { img: out, poly: poly.map(([x, y]) => [x - ox, y - oy]), rawCount: raw.length };
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// 3x3 の収縮 (dilate=false) / 膨張 (dilate=true)
function morph(src, w, h, dilate) {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let v = dilate ? 0 : 1;
      outer:
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const p = src[(y + dy) * w + x + dx];
          if (dilate && p) { v = 1; break outer; }
          if (!dilate && !p) { v = 0; break outer; }
        }
      out[y * w + x] = v;
    }
  }
  return out;
}

// 8近傍で連結した一番大きい塊
function largestComponent(bin, w, h) {
  const label = new Int32Array(w * h);
  const stack = [];
  let best = 0, bestArea = 0, next = 0;
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || label[i]) continue;
    next++;
    let area = 0;
    label[i] = next; stack.push(i);
    while (stack.length) {
      const p = stack.pop();
      area++;
      const x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (bin[q] && !label[q]) { label[q] = next; stack.push(q); }
        }
    }
    if (area > bestArea) { bestArea = area; best = next; }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = best && label[i] === best ? 1 : 0;
  return { bin: out, area: bestArea };
}

// ムーア近傍追跡で外周をなぞる（時計回り, y 下向き）
const DIRS = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
const DIR_INDEX = {};
DIRS.forEach(([dx, dy], i) => { DIR_INDEX[dx + "," + dy] = i; });

function traceContour(bin, w, h) {
  let start = -1;
  for (let i = 0; i < bin.length; i++) if (bin[i]) { start = i; break; }
  if (start < 0) return [];
  const sx = start % w, sy = (start / w) | 0;
  let px = sx, py = sy, bx = sx - 1, by = sy;
  const pts = [[sx, sy]];
  let first = null;
  const maxSteps = w * h * 4;
  for (let step = 0; step < maxSteps; step++) {
    const k = DIR_INDEX[(bx - px) + "," + (by - py)];
    let nx = -1, ny = -1;
    for (let i = 1; i <= 8; i++) {
      const j = (k + i) % 8;
      const cx = px + DIRS[j][0], cy = py + DIRS[j][1];
      if (cx >= 0 && cy >= 0 && cx < w && cy < h && bin[cy * w + cx]) {
        const pj = (k + i - 1) % 8;
        bx = px + DIRS[pj][0]; by = py + DIRS[pj][1];
        nx = cx; ny = cy;
        break;
      }
    }
    if (nx < 0) break;
    if (px === sx && py === sy && first && nx === first[0] && ny === first[1]) break;
    if (!first) first = [nx, ny];
    px = nx; py = ny;
    pts.push([px, py]);
  }
  if (pts.length > 1) pts.pop();
  return pts;
}

// Ramer-Douglas-Peucker
function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    let md = 0, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const dd = len > 0
        ? Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / len
        : Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
      if (dd > md) { md = dd; mi = i; }
    }
    if (mi > 0 && md > eps) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function rdpClosed(pts, eps) {
  let far = 0, fd = -1;
  for (let i = 1; i < pts.length; i++) {
    const dd = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (dd > fd) { fd = dd; far = i; }
  }
  const A = rdp(pts.slice(0, far + 1), eps);
  const B = rdp(pts.slice(far).concat([pts[0]]), eps);
  return A.concat(B.slice(1, -1));
}
