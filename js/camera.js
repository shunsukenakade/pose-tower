// カメラ + MediaPipe 人物セグメンテーション
import { FilesetResolver, ImageSegmenter } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";

const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite";

export class PersonCamera {
  constructor() {
    this.video = document.createElement("video");
    this.video.playsInline = true;
    this.video.muted = true;
    this.seg = null;
    this.stream = null;
    this.latest = null;
    this.lastTime = -1;
    this.invert = false;
    this.tint = document.createElement("canvas");
    this.tintImg = null;
  }

  async loadModel() {
    const fileset = await FilesetResolver.forVisionTasks(WASM);
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: "VIDEO",
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
    try {
      this.seg = await ImageSegmenter.createFromOptions(fileset, opts("GPU"));
    } catch (e) {
      console.warn("GPU で初期化できなかったので CPU で再試行", e);
      this.seg = await ImageSegmenter.createFromOptions(fileset, opts("CPU"));
    }
  }

  async start() {
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
  }

  get running() { return !!this.stream && this.video.readyState >= 2; }

  // 新しいフレームが来ていれば推論する
  update() {
    if (!this.seg || !this.running) return;
    if (this.video.currentTime === this.lastTime) return;
    this.lastTime = this.video.currentTime;
    this.seg.segmentForVideo(this.video, performance.now(), (r) => {
      const masks = r.confidenceMasks;
      if (!masks || !masks.length) return;
      const m = masks[0];
      const src = m.getAsFloat32Array();
      let inv = masks.length > 1;          // 多クラスモデルは [0] が背景
      if (this.invert) inv = !inv;
      const data = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) data[i] = inv ? 1 - src[i] : src[i];
      this.latest = { data, w: m.width, h: m.height };
    });
  }

  // プレビュー描画（canvas は CSS で左右反転して表示する）
  draw(canvas, tintColor = [255, 255, 255]) {
    if (!this.running) return;
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (canvas.width !== vw || canvas.height !== vh) { canvas.width = vw; canvas.height = vh; }
    const ctx = canvas.getContext("2d");
    ctx.drawImage(this.video, 0, 0, vw, vh);
    if (!this.latest) return;
    const { data, w, h } = this.latest;
    if (this.tint.width !== w || this.tint.height !== h || !this.tintImg) {
      this.tint.width = w; this.tint.height = h;
      this.tintImg = this.tint.getContext("2d").createImageData(w, h);
    }
    const px = this.tintImg.data;
    for (let i = 0; i < data.length; i++) {
      px[i * 4] = tintColor[0]; px[i * 4 + 1] = tintColor[1]; px[i * 4 + 2] = tintColor[2];
      px[i * 4 + 3] = data[i] > 0.5 ? 90 : 0;
    }
    this.tint.getContext("2d").putImageData(this.tintImg, 0, 0);
    ctx.drawImage(this.tint, 0, 0, vw, vh);
  }

  // 撮影：鏡写しの見た目と同じ向きにそろえて返す
  capture() {
    if (!this.running || !this.latest) return null;
    const W = this.video.videoWidth, H = this.video.videoHeight;
    const src = document.createElement("canvas");
    src.width = W; src.height = H;
    const c = src.getContext("2d");
    c.translate(W, 0); c.scale(-1, 1);
    c.drawImage(this.video, 0, 0, W, H);
    const { data, w, h } = this.latest;
    const conf = new Float32Array(data.length);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        conf[y * w + x] = data[y * w + (w - 1 - x)];
    return { src, conf, w, h };
  }
}

// カメラなしで遊ぶとき用のランダムなポーズの人形
export function dummyFigure() {
  const W = 480, H = 480;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const r = () => Math.random() - 0.5;
  const hue = Math.random() * 360 | 0;
  g.lineCap = g.lineJoin = "round";
  const cx = W / 2;
  const neck = [cx, 140], hip = [cx + r() * 40, 270];
  const seg = (pts, w, color) => {
    g.strokeStyle = color; g.lineWidth = w; g.beginPath(); g.moveTo(...pts[0]);
    for (const p of pts.slice(1)) g.lineTo(...p);
    g.stroke();
  };
  const limb = (s, a1, a2, l1, l2, w, color) => {
    const p1 = [s[0] + Math.cos(a1) * l1, s[1] + Math.sin(a1) * l1];
    const p2 = [p1[0] + Math.cos(a2) * l2, p1[1] + Math.sin(a2) * l2];
    seg([s, p1, p2], w, color);
  };
  const body = `hsl(${hue} 60% 58%)`, limbC = `hsl(${hue} 50% 45%)`, skin = "#f3c9a5";
  const ll = Math.PI / 2 + 0.3 + r() * 0.9, rl = Math.PI / 2 - 0.3 + r() * 0.9;
  limb(hip, ll, ll + r() * 1.2, 80, 72, 30, limbC);
  limb(hip, rl, rl + r() * 1.2, 80, 72, 30, limbC);
  const sh = [neck[0], 158];
  const la = Math.PI + r() * 2.6, ra = r() * 2.6;
  limb(sh, la, la + r() * 2.2, 66, 58, 24, skin);
  limb(sh, ra, ra + r() * 2.2, 66, 58, 24, skin);
  seg([neck, hip], 54, body);
  g.fillStyle = skin;
  g.beginPath(); g.arc(neck[0], 92, 36, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#333";
  g.beginPath(); g.arc(neck[0] - 12, 88, 4, 0, Math.PI * 2); g.arc(neck[0] + 12, 88, 4, 0, Math.PI * 2); g.fill();

  const a = g.getImageData(0, 0, W, H).data;
  const conf = new Float32Array(W * H);
  for (let i = 0; i < conf.length; i++) conf[i] = a[i * 4 + 3] / 255;
  return { src: c, conf, w: W, h: H };
}
