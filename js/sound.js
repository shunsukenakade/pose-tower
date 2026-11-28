// 効果音（WebAudio で合成。音声ファイル不要）
let ac = null;
function ctx() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  if (ac.state === "suspended") ac.resume();
  return ac;
}

function tone(freq, dur, { type = "sine", vol = 0.2, to = null, delay = 0 } = {}) {
  const a = ctx();
  const t = a.currentTime + delay;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

export const sfx = {
  unlock: () => ctx(),
  tick: () => tone(880, 0.1, { type: "square", vol: 0.06 }),
  shutter: () => { tone(1500, 0.04, { type: "square", vol: 0.08 }); tone(700, 0.08, { type: "square", vol: 0.07, delay: 0.05 }); },
  turn: () => { tone(660, 0.1, { type: "triangle", vol: 0.12 }); tone(990, 0.16, { type: "triangle", vol: 0.12, delay: 0.09 }); },
  rotate: () => tone(520, 0.06, { type: "triangle", vol: 0.1, to: 700 }),
  drop: () => tone(420, 0.18, { type: "triangle", vol: 0.2, to: 140 }),
  fall: () => tone(520, 0.9, { type: "sawtooth", vol: 0.1, to: 70 }),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.28, { type: "triangle", vol: 0.14, delay: i * 0.12 })),
};
