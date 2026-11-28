// カメラ + MediaPipe 人物セグメンテーション
// AIライブラリは loadModel() の中で読み込む。
// 先頭で import すると、読み込みに失敗したときにゲーム全体が動かなくなるため。
const TASKS = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite";

function withTimeout(promise, ms, what) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}が時間切れになりました`)), ms)),
  ]);
}

function isIOS() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export class PersonCamera {
  /** @param {HTMLVideoElement} video 画面に置いた video 要素（iOS は DOM 上にないと映らない） */
  constructor(video) {
    this.video = video;
    video.setAttribute("playsinline", "");
    video.setAttribute("muted", "");
    video.setAttribute("autoplay", "");
    video.playsInline = true;
    video.muted = true;
    this.seg = null;
    this.stream = null;
    this.facing = "user";      // user = 内カメラ / environment = 外カメラ
    this.mirror = true;        // 内カメラのときだけ鏡写しにする
    this.latest = null;
    this.lastTime = -1;
    this.invert = false;
    this.tintImg = null;
  }

  /**
   * AIモデルを読み込む。iPhone では GPU 版の初期化が返ってこないことがあるので、
   * 時間切れで次の方法に切り替える。
   * @param {(msg: string) => void} onStage 進み具合の表示用
   */
  async loadModel(onStage = () => {}) {
    onStage("AIライブラリを読み込み中…");
    const { FilesetResolver, ImageSegmenter } = await withTimeout(import(TASKS), 30000, "AIライブラリの読み込み");
    onStage("AIエンジンを読み込み中…");
    const fileset = await withTimeout(FilesetResolver.forVisionTasks(WASM), 30000, "AIエンジンの読み込み");
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: "VIDEO",
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
    // iPhone / iPad は CPU を先に試す（GPU 版が固まりやすい）
    // ※ 約10MBのAIエンジン本体はここで初めてダウンロードされるので、時間切れは長めにしている
    const order = isIOS() ? ["CPU", "GPU"] : ["GPU", "CPU"];
    let lastErr = null;
    for (const delegate of order) {
      try {
        onStage(`AIモデルを準備中…（${delegate}）`);
        this.seg = await withTimeout(ImageSegmenter.createFromOptions(fileset, opts(delegate)), 40000, `${delegate} での準備`);
        this.delegate = delegate;
        return;
      } catch (e) {
        console.warn(`${delegate} で初期化できませんでした`, e);
        lastErr = e;
      }
    }
    throw lastErr;
  }

  async start() {
    if (this.stream && this.stream.getVideoTracks().some((t) => t.readyState === "live")) {
      // iPhone は非表示になった video を止めるので、毎回再生し直す
      await this.resume();
      return;
    }
    this.stop();
    await this.open();
  }

  async resume() {
    try { await this.video.play(); } catch (e) { console.warn("play() 失敗", e); }
  }

  // 診断用の状態
  status() {
    const v = this.video;
    const t = this.stream?.getVideoTracks()[0];
    return {
      size: `${v.videoWidth}x${v.videoHeight}`,
      ready: v.readyState,
      paused: v.paused,
      track: t ? t.readyState : "なし",
      time: v.currentTime,
    };
  }

  async open() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: { ideal: this.facing } },
      audio: false,
    });
    const settings = this.stream.getVideoTracks()[0]?.getSettings?.() || {};
    // PC のカメラは facingMode を返さないことが多いので、その場合は内カメラ扱い
    this.mirror = (settings.facingMode || this.facing) !== "environment";
    this.video.srcObject = this.stream;
    await this.resume();
    if (!this.video.videoWidth) {
      await new Promise((r) => this.video.addEventListener("loadedmetadata", r, { once: true }));
    }
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.latest = null;
    this.lastTime = -1;
  }

  // 内カメラ ⇔ 外カメラ
  async switchFacing() {
    const prev = this.facing;
    this.facing = prev === "user" ? "environment" : "user";
    this.stop();
    try {
      await this.open();
    } catch (e) {
      this.facing = prev;
      await this.open();
      throw e;
    }
  }

  async hasMultipleCameras() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === "videoinput").length > 1;
    } catch { return false; }
  }

  get running() { return !!this.stream && this.video.readyState >= 2 && this.video.videoWidth > 0; }
  get aspect() { return this.video.videoWidth && this.video.videoHeight ? this.video.videoWidth / this.video.videoHeight : 4 / 3; }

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

  // 検出結果の色付けだけを透明な canvas に描く（映像は video 要素がそのまま表示）
  drawTint(canvas, tintColor = [255, 255, 255]) {
    const ctx = canvas.getContext("2d");
    if (!this.latest) { ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
    const { data, w, h } = this.latest;
    if (canvas.width !== w || canvas.height !== h || !this.tintImg || this.tintImg.width !== w || this.tintImg.height !== h) {
      canvas.width = w; canvas.height = h;
      this.tintImg = ctx.createImageData(w, h);
    }
    const px = this.tintImg.data;
    for (let i = 0; i < data.length; i++) {
      px[i * 4] = tintColor[0]; px[i * 4 + 1] = tintColor[1]; px[i * 4 + 2] = tintColor[2];
      px[i * 4 + 3] = data[i] > 0.5 ? 90 : 0;
    }
    ctx.putImageData(this.tintImg, 0, 0);
  }

  // 撮影：画面の見た目と同じ向きにそろえて返す
  capture() {
    if (!this.running || !this.latest) return null;
    const W = this.video.videoWidth, H = this.video.videoHeight;
    const src = document.createElement("canvas");
    src.width = W; src.height = H;
    const c = src.getContext("2d");
    if (this.mirror) { c.translate(W, 0); c.scale(-1, 1); }
    c.drawImage(this.video, 0, 0, W, H);
    const { data, w, h } = this.latest;
    if (!this.mirror) return { src, conf: data.slice(), w, h };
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
