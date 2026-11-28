import { PersonCamera, dummyFigure } from "./camera.js?v=7";
import { makePiece } from "./cutout.js?v=7";
import { sfx } from "./sound.js?v=7";

const { Engine, Bodies, Body, Composite, Vertices, Common } = Matter;
if (window.decomp) Common.setDecomp(window.decomp);

const $ = (id) => document.getElementById(id);

/* ================================================================== *
 * 設定
 * ================================================================== */
const WORLD_W = 500;                                   // ワールドの横幅（単位 ≒ px）
const PLATFORM = { x: 250, top: 0, w: 320, h: 46 };    // 土台（上面が y=0、上がマイナス）
const PIECE_SIZE = 175;                                // 1ピースの最大サイズ
const HOVER_GAP = 80;                                  // タワーの頂上から浮かせる距離
const FALL_Y = PLATFORM.h + 60;                        // これより下に落ちたらアウト
const UNIT_PER_M = 100;                                // 100 単位 = 1m 表示
const ROT_STEP = Math.PI / 12;                         // 回転 15°
const PLAYERS = [
  { name: "P1", color: "#ff6b57", rgb: [255, 107, 87] },
  { name: "P2", color: "#2ab3a6", rgb: [42, 179, 166] },
];

/* ================================================================== *
 * 状態
 * ================================================================== */
const cam = new PersonCamera($("camVideo"));
const S = {
  phase: "title",        // title | capture | place | settle | over
  mode: "solo",          // solo | versus
  turn: 0,               // 今の手番（versus）
  lastPlacer: 0,
  useDummy: false,
  modelReady: false,
  pieces: [],            // { body, img, scale, c, owner }
  pending: null,         // 落とす前のピース
  shot: null,            // 撮影したピース（確認中）
  settle: null,
  maxHeight: 0,
  camTop: null,
};

/* ================================================================== *
 * 物理
 * ================================================================== */
const engine = Engine.create({ positionIterations: 10, velocityIterations: 8 });
engine.gravity.y = 1;

function resetWorld() {
  Composite.clear(engine.world, false);
  const ground = Bodies.rectangle(PLATFORM.x, PLATFORM.top + PLATFORM.h / 2, PLATFORM.w, PLATFORM.h, {
    isStatic: true, friction: 1, frictionStatic: 1.5, chamfer: { radius: 6 },
  });
  Composite.add(engine.world, ground);
  S.pieces = [];
  S.pending = null;
  S.maxHeight = 0;
  S.camTop = null;
}

function makePending(piece) {
  const scale = Math.min(1.4, PIECE_SIZE / Math.max(piece.img.width, piece.img.height));
  const verts = piece.poly.map(([x, y]) => ({ x: x * scale, y: y * scale }));
  return { piece, scale, verts, c: Vertices.centre(verts), x: WORLD_W / 2, angle: 0, y: 0 };
}

// 回転させたときの、重心から見た左右・下端
function rotatedExtent(p) {
  const cos = Math.cos(p.angle), sin = Math.sin(p.angle);
  let minX = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of p.verts) {
    const dx = v.x - p.c.x, dy = v.y - p.c.y;
    const rx = dx * cos - dy * sin, ry = dx * sin + dy * cos;
    minX = Math.min(minX, rx); maxX = Math.max(maxX, rx); maxY = Math.max(maxY, ry);
  }
  return { minX, maxX, maxY };
}

function towerTop() {
  let t = PLATFORM.top;
  for (const p of S.pieces) if (p.body.position.y < FALL_Y) t = Math.min(t, p.body.bounds.min.y);
  return t;
}

function updatePendingPos() {
  const p = S.pending;
  const e = rotatedExtent(p);
  p.x = Math.min(WORLD_W - e.maxX - 4, Math.max(-e.minX + 4, p.x));
  p.y = towerTop() - HOVER_GAP - e.maxY;
}

// 単純多角形（凹形状OK）の、重心まわりの慣性モーメント
function polygonInertia(verts, mass) {
  const c = Vertices.centre(verts);
  let num = 0, den = 0;
  for (let i = 0; i < verts.length; i++) {
    const ax = verts[i].x - c.x, ay = verts[i].y - c.y;
    const j = verts[(i + 1) % verts.length];
    const bx = j.x - c.x, by = j.y - c.y;
    const cr = ax * by - bx * ay;           // 符号付き（凹の部分を正しく引く）
    num += cr * (ax * ax + ax * bx + bx * bx + ay * ay + ay * by + by * by);
    den += cr;
  }
  return (mass * num) / (6 * den);
}

function dropPending() {
  const p = S.pending;
  if (!p || S.phase !== "place") return;
  const opts = { friction: 0.9, frictionStatic: 1.5, restitution: 0, density: 0.002 };
  let c = p.c, body = null, shape = p.verts;
  try { body = Bodies.fromVertices(p.x, p.y, [p.verts.map((v) => ({ ...v }))], opts); }
  catch (e) { console.warn(e); }
  // 凹形状の分割に失敗したら凸包にする
  const area = Math.abs(Vertices.area(p.verts, true));
  if (!body || !isFinite(body.area) || body.area < area * 0.6 || body.area > area * 1.4) {
    console.warn("分割に失敗したので凸包を使います");
    shape = Vertices.hull(Vertices.clockwiseSort(p.verts.map((v) => ({ ...v }))));
    c = Vertices.centre(shape);
    body = Bodies.fromVertices(p.x, p.y, [shape.map((v) => ({ ...v }))], opts);
  }
  // Matter.js は分割した形の慣性モーメントを 1/10 前後に小さく見積もるため、
  // 元の多角形から正しく計算し直す（これをしないと異常に回りやすい）
  Body.setInertia(body, polygonInertia(shape, body.mass) * Body._inertiaScale);
  Body.setAngle(body, p.angle);
  Composite.add(engine.world, body);
  S.pieces.push({ body, img: p.piece.img, scale: p.scale, c, owner: S.turn });
  S.pending = null;
  S.lastPlacer = S.turn;
  S.phase = "settle";
  S.settle = { t: 0, still: 0 };
  sfx.drop();
  updateUI();
}

function checkFallen() {
  return S.pieces.some((p) => p.body.position.y > FALL_Y + 40 || p.body.bounds.min.y > FALL_Y);
}

function isStill() {
  return S.pieces.every((p) => p.body.speed < 0.25 && Math.abs(p.body.angularVelocity) < 0.01);
}

/* ================================================================== *
 * 進行
 * ================================================================== */
function startGame(mode) {
  sfx.unlock();
  S.mode = mode;
  S.turn = 0;
  resetWorld();
  hide("title"); hide("over");
  show("hud");
  goCapture();
}

async function goCapture() {
  S.phase = "capture";
  S.shot = null;
  diag.since = 0;
  const pl = PLAYERS[S.turn];
  $("capTitle").textContent = S.mode === "versus" ? `${pl.name} の番！ポーズをとって` : "ポーズをとって！";
  $("capTitle").style.color = S.mode === "versus" ? pl.color : "";
  $("capture").style.setProperty("--pc", S.mode === "versus" ? pl.color : "var(--accent)");
  setCapState("live");
  show("capture");
  updateUI();
  if (S.useDummy) return;
  try {
    $("capMsg").textContent = "カメラを起動中…";
    await cam.start();
    applyCameraLayout();
    $("capMsg").textContent = "全身が映るように少し離れてね";
    $("btnFlip").hidden = !(await cam.hasMultipleCameras());
    diag.since = performance.now(); diag.lastTime = -1;
  } catch (e) {
    console.error(e);
    S.useDummy = true;
    $("capMsg").textContent = "カメラが使えないので人形で遊びます";
    setCapState("live");
  }
}

// 映像の縦横比・鏡写し・切り替えボタンの表示を合わせる
function applyCameraLayout() {
  const f = $("frame");
  f.style.setProperty("--ar", `${cam.video.videoWidth} / ${cam.video.videoHeight}`);
  f.style.setProperty("--arn", cam.aspect.toFixed(4));
  f.classList.toggle("mirror", cam.mirror);
  $("btnFlip").textContent = cam.facing === "user" ? "⇄ 外カメラ" : "⇄ 内カメラ";
}

async function flipCamera() {
  if (countdownTimer) return;
  $("btnFlip").disabled = true;
  $("capMsg").textContent = "カメラを切り替え中…";
  try {
    await cam.switchFacing();
    diag.since = performance.now();
    $("capMsg").textContent = cam.facing === "user" ? "全身が映るように少し離れてね" : "撮る人を画面に入れてね";
  } catch (e) {
    console.error(e);
    $("capMsg").textContent = "カメラを切り替えられませんでした";
  }
  applyCameraLayout();
  $("btnFlip").disabled = false;
}

// 映像が止まっていないか監視して、止まっていたら画面に状態と再開ボタンを出す
const diag = { since: 0, lastTime: -1, lastMove: 0 };
function checkCamera(now) {
  if (!cam.stream || !diag.since) { $("camDiag").hidden = true; return; }
  const st = cam.status();
  if (st.time !== diag.lastTime) { diag.lastTime = st.time; diag.lastMove = now; }
  const stuck = now - Math.max(diag.lastMove, diag.since) > 2000;
  $("camDiag").hidden = !stuck;
  if (stuck) {
    $("camDiagText").textContent =
      `映像が届いていません（サイズ ${st.size} / 状態 ${st.ready} / ${st.paused ? "停止中" : "再生中"} / カメラ ${st.track}）`;
  }
}

async function resumeCamera() {
  $("camDiag").hidden = true;
  diag.since = performance.now();
  try {
    if (cam.status().track !== "live") { cam.stop(); await cam.start(); applyCameraLayout(); }
    else await cam.resume();
  } catch (e) {
    console.error(e);
    $("capMsg").textContent = "カメラを再開できませんでした: " + e.message;
  }
}

function setCapState(st) {
  $("capture").dataset.state = st;
  $("capture").dataset.dummy = S.useDummy ? "1" : "0";
  $("btnShoot").textContent = S.useDummy ? "人形をつくる" : "撮影する（3秒）";
}

let countdownTimer = null;
function shoot() {
  if (S.phase !== "capture") return;
  if (S.useDummy) { finishShot(dummyFigure()); return; }
  if (countdownTimer) return;
  let n = 3;
  $("countdown").textContent = n;
  sfx.tick();
  $("btnShoot").disabled = true;
  countdownTimer = setInterval(() => {
    n--;
    if (n > 0) { $("countdown").textContent = n; sfx.tick(); return; }
    clearInterval(countdownTimer); countdownTimer = null;
    $("countdown").textContent = "";
    $("btnShoot").disabled = false;
    sfx.shutter();
    flash();
    finishShot(cam.capture());
  }, 1000);
}

function finishShot(data) {
  const piece = data && makePiece(data.src, data.conf, data.w, data.h, { eps: 1.5, border: 2 });
  if (!piece) {
    $("capMsg").textContent = "人が見つからなかった…もう一回！";
    return;
  }
  S.shot = piece;
  setCapState("review");               // 先に表示しないと canvas の大きさが 0 になる
  const cv = $("shotView");
  const box = cv.getBoundingClientRect();
  cv.width = Math.round(box.width * devicePixelRatio);
  cv.height = Math.round(box.height * devicePixelRatio);
  const g = cv.getContext("2d");
  const k = Math.min(cv.width / piece.img.width, cv.height / piece.img.height) * 0.9;
  g.clearRect(0, 0, cv.width, cv.height);
  g.drawImage(piece.img, (cv.width - piece.img.width * k) / 2, (cv.height - piece.img.height * k) / 2,
    piece.img.width * k, piece.img.height * k);
  $("capMsg").textContent = "このポーズでいく？";
}

function acceptShot() {
  if (!S.shot || S.phase !== "capture") return;
  S.pending = makePending(S.shot);
  S.shot = null;
  hide("capture");
  S.phase = "place";
  updatePendingPos();
  sfx.turn();
  updateUI();
}

function endTurn() {
  S.maxHeight = Math.max(S.maxHeight, PLATFORM.top - towerTop());
  if (S.mode === "versus") S.turn = 1 - S.turn;
  goCapture();
}

function gameOver() {
  if (S.phase === "over") return;
  const loser = S.lastPlacer;
  S.phase = "over";
  S.pending = null;
  hide("capture");
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; $("countdown").textContent = ""; }
  sfx.fall();
  updateUI();
  const count = S.pieces.length - 1;     // 最後に落としたピースは数えない
  S.maxHeight = Math.max(S.maxHeight, PLATFORM.top - towerTop());
  const h = (S.maxHeight / UNIT_PER_M).toFixed(1);
  if (S.mode === "versus") {
    const w = PLAYERS[1 - loser];
    $("overTitle").textContent = `${w.name} の勝ち！`;
    $("overTitle").style.color = w.color;
    $("overSub").textContent = `${PLAYERS[loser].name} が落としてしまった… / ${count}こ・${h}m`;
  } else {
    $("overTitle").textContent = "くずれた！";
    $("overTitle").style.color = "";
    $("overSub").textContent = `記録 ${count}こ・${h}m`;
  }
  setTimeout(() => { sfx.win(); show("over"); }, 1400);
}

function backToTitle() {
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; $("countdown").textContent = ""; }
  resetWorld();
  S.phase = "title";
  hide("capture"); hide("over"); hide("hud");
  show("title");
  updateUI();
}

/* ================================================================== *
 * UI
 * ================================================================== */
function show(id) { $(id).hidden = false; }
function hide(id) { $(id).hidden = true; }

function flash() {
  const f = $("flash");
  f.classList.remove("on"); void f.offsetWidth; f.classList.add("on");
}

function updateUI() {
  const versus = S.mode === "versus";
  const pl = PLAYERS[S.turn];
  $("turnBadge").textContent = versus ? `${pl.name} の番` : "ひとりで積む";
  $("turnBadge").style.background = versus ? pl.color : "var(--ink)";
  $("controls").hidden = S.phase !== "place";
}

function updateHud() {
  const h = Math.max(0, PLATFORM.top - towerTop());
  $("hudHeight").textContent = (h / UNIT_PER_M).toFixed(1) + "m";
  $("hudCount").textContent = S.pieces.length + "こ";
}

/* ================================================================== *
 * 描画
 * ================================================================== */
const canvas = $("world");
const g = canvas.getContext("2d");
let scale = 1, viewH = 1000;

function resize() {
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * devicePixelRatio);
  canvas.height = Math.round(r.height * devicePixelRatio);
  scale = canvas.width / WORLD_W;
  viewH = canvas.height / scale;
}
window.addEventListener("resize", resize);

function targetCamTop() {
  const base = PLATFORM.top - viewH * 0.7;           // 土台を画面の 70% の位置に
  let top = towerTop();
  if (S.pending) top = Math.min(top, S.pending.y - PIECE_SIZE * 0.6);
  else top -= HOVER_GAP + PIECE_SIZE;
  return Math.min(base, top - viewH * 0.18);
}

function render() {
  const tgt = targetCamTop();
  S.camTop = S.camTop == null ? tgt : S.camTop + (tgt - S.camTop) * 0.06;

  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.setTransform(scale, 0, 0, scale, 0, -S.camTop * scale);

  drawMarkers();
  drawPlatform();
  for (const p of S.pieces) drawPiece(p.img, p.scale, p.c, p.body.position.x, p.body.position.y, p.body.angle);

  if (S.pending) {
    const p = S.pending;
    const color = S.mode === "versus" ? PLAYERS[S.turn].color : "#4a3f8f";
    g.save();
    g.strokeStyle = color; g.globalAlpha = 0.5; g.lineWidth = 3;
    g.setLineDash([10, 10]);
    g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x, towerTop() + 400); g.stroke();
    g.restore();
    const bob = Math.sin(performance.now() / 300) * 3;
    drawPiece(p.piece.img, p.scale, p.c, p.x, p.y + bob, p.angle);
  }
}

function drawPiece(img, s, c, x, y, angle) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.drawImage(img, -c.x, -c.y, img.width * s, img.height * s);
  g.restore();
}

function drawPlatform() {
  const { x, top, w, h } = PLATFORM;
  // 柱（見た目だけ。当たり判定なし）
  const bottom = S.camTop + viewH + 20;
  const pg = g.createLinearGradient(x - 90, 0, x + 90, 0);
  pg.addColorStop(0, "#3a3470"); pg.addColorStop(0.5, "#51489a"); pg.addColorStop(1, "#3a3470");
  g.fillStyle = pg;
  g.fillRect(x - 90, top + h - 4, 180, Math.max(0, bottom - top - h));
  // 天板
  g.fillStyle = "#4a3f8f";
  roundRect(x - w / 2, top, w, h, 10); g.fill();
  g.fillStyle = "#ffcf4a";
  roundRect(x - w / 2, top, w, 12, 6); g.fill();
  g.fillStyle = "rgba(255,255,255,.18)";
  for (let i = 0; i < 6; i++) {
    g.beginPath(); g.arc(x - w / 2 + 30 + i * ((w - 60) / 5), top + 30, 4, 0, Math.PI * 2); g.fill();
  }
}

function drawMarkers() {
  g.save();
  g.font = "bold 18px system-ui, sans-serif";
  g.textBaseline = "middle";
  const first = Math.max(1, Math.floor(-(S.camTop + viewH) / UNIT_PER_M));
  const last = Math.ceil(-S.camTop / UNIT_PER_M);
  for (let m = first; m <= last; m++) {
    const y = -m * UNIT_PER_M;
    g.strokeStyle = "rgba(74,63,143,.18)";
    g.lineWidth = 2;
    g.setLineDash([8, 10]);
    g.beginPath(); g.moveTo(40, y); g.lineTo(WORLD_W, y); g.stroke();
    g.fillStyle = "rgba(74,63,143,.45)";
    g.fillText(`${m}m`, 8, y);
  }
  // 自己ベスト線
  if (S.maxHeight > 0) {
    const y = PLATFORM.top - S.maxHeight;
    g.setLineDash([]);
    g.strokeStyle = "rgba(255,107,87,.5)";
    g.beginPath(); g.moveTo(WORLD_W - 70, y); g.lineTo(WORLD_W, y); g.stroke();
  }
  g.restore();
}

function roundRect(x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/* ================================================================== *
 * メインループ
 * ================================================================== */
const DT = 1000 / 60;
let lastT = performance.now(), acc = 0;

function loop(now) {
  acc += Math.min(100, now - lastT);
  lastT = now;
  while (acc >= DT) { step(); acc -= DT; }

  if (S.phase === "capture" && !S.useDummy && $("capture").dataset.state === "live") {
    cam.update();
    checkCamera(now);
    cam.drawTint($("camTint"), S.mode === "versus" ? PLAYERS[S.turn].rgb : [255, 255, 255]);
  }
  render();
  updateHud();
  requestAnimationFrame(loop);
}

function step() {
  Engine.update(engine, DT);
  // 落ちたピースは画面外で消す
  S.pieces = S.pieces.filter((p) => {
    if (p.body.position.y > FALL_Y + 3000) { Composite.remove(engine.world, p.body); return false; }
    return true;
  });

  if (S.phase === "place" || S.phase === "settle" || S.phase === "capture") {
    if (checkFallen()) { gameOver(); return; }
  }
  if (S.phase === "place" && S.pending) updatePendingPos();
  if (S.phase === "settle") {
    S.settle.t += DT;
    S.settle.still = isStill() ? S.settle.still + 1 : 0;
    if ((S.settle.t > 600 && S.settle.still > 30) || S.settle.t > 6000) endTurn();
  }
}

/* ================================================================== *
 * 入力
 * ================================================================== */
let drag = null;
canvas.addEventListener("pointerdown", (e) => {
  if (S.phase !== "place" || !S.pending) return;
  drag = { x: e.clientX, px: S.pending.x };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (!drag || !S.pending) return;
  S.pending.x = drag.px + (e.clientX - drag.x) * devicePixelRatio / scale;
});
canvas.addEventListener("pointerup", () => { drag = null; });
canvas.addEventListener("pointercancel", () => { drag = null; });

function rotate() {
  if (S.phase !== "place" || !S.pending) return;
  S.pending.angle += ROT_STEP;
  sfx.rotate();
}

window.addEventListener("keydown", (e) => {
  if (S.phase !== "place" || !S.pending) return;
  if (e.key === "ArrowLeft") S.pending.x -= 12;
  else if (e.key === "ArrowRight") S.pending.x += 12;
  else if (e.key === "ArrowUp" || e.key === "r" || e.key === "R") rotate();
  else if (e.key === " " || e.key === "ArrowDown" || e.key === "Enter") { e.preventDefault(); dropPending(); }
});

$("btnSolo").onclick = () => startGame("solo");
$("btnVersus").onclick = () => startGame("versus");
$("chkDummy").onchange = (e) => { S.useDummy = e.target.checked; refreshTitle(); };
$("btnShoot").onclick = shoot;
$("btnReload").onclick = () => location.reload();
$("btnFlip").onclick = flipCamera;
$("btnCamResume").onclick = resumeCamera;
$("btnRetake").onclick = () => { setCapState("live"); $("capMsg").textContent = S.useDummy ? "" : "全身が映るように少し離れてね"; };
$("btnOk").onclick = acceptShot;
$("btnRotate").onclick = rotate;
$("btnDrop").onclick = dropPending;
$("btnRetry").onclick = () => startGame(S.mode);
$("btnToTitle").onclick = backToTitle;
$("btnQuit").onclick = () => { if (confirm("タイトルにもどる？")) backToTitle(); };

function refreshTitle() {
  const ok = S.useDummy || S.modelReady;
  $("btnSolo").disabled = $("btnVersus").disabled = !ok;
  if (S.useDummy) $("titleStatus").textContent = "人形モード（カメラを使いません）";
  else if (S.modelReady) $("titleStatus").textContent = "準備OK";
  else if (S.loadError) $("titleStatus").textContent = `AIモデルを読み込めませんでした（${S.loadError}）。人形モードなら遊べます`;
  else $("titleStatus").textContent = S.loadStage || "AIモデル読み込み中…";
}

/* ================================================================== *
 * 起動
 * ================================================================== */
resize();
resetWorld();
updateUI();
refreshTitle();
requestAnimationFrame(loop);

// デバッグ用
window.__game = { S, engine, startGame, dropPending, acceptShot, shoot };

// index.html の早期エラー表示に溜まっていたものを出す
(window.__pendingErr || []).forEach((m) => window.__showErr(m));

function loadModel() {
  S.loadError = null;
  $("btnReload").hidden = true;
  cam.loadModel((msg) => { S.loadStage = msg; refreshTitle(); }).then(() => {
    S.modelReady = true;
    refreshTitle();
  }).catch((e) => {
    console.error(e);
    S.loadError = e.message || String(e);
    window.__showErr?.("AI: " + S.loadError + " / " + navigator.userAgent);
    $("btnReload").hidden = false;
    refreshTitle();
  });
}
loadModel();
