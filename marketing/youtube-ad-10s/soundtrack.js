'use strict';
/* Composes the ad's soundtrack from scratch (so it is original and
   royalty-free) and returns it as a 48 kHz stereo WAV buffer.
   120 BPM: one beat is 0.5 s, one bar is 2 s, and every scene is one bar. */
const RATE = 48000, LENGTH = 10;

function soundtrack() {
  const n = RATE * LENGTH, L = new Float64Array(n), R = new Float64Array(n), echo = new Float64Array(n);
  const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
  let seed = 7;
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2147483648 - 1; };

  // Adds fn(secondsSinceStart) to the mix. wet feeds the echo.
  const add = (at, dur, gain, pan, fn, wet = 0) => {
    const a = Math.round(at * RATE), len = Math.round(dur * RATE);
    const gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
    for (let i = 0; i < len && a + i < n; i++) {
      if (a + i < 0) continue;
      const v = fn(i / RATE) * Math.min(1, (len - i) / 240);
      L[a + i] += v * gl; R[a + i] += v * gr; echo[a + i] += v * gain * wet;
    }
  };
  const sin = (f, s) => Math.sin(2 * Math.PI * f * s);

  const pluck = (at, midi, gain, pan = 0, decay = 7) => {
    const f = hz(midi);
    add(at, .9, gain, pan, (s) => Math.min(1, s * 400) * (sin(f, s) * Math.exp(-decay * s) + .45 * sin(f * 2, s) * Math.exp(-decay * 1.7 * s) + .22 * sin(f * 4, s) * Math.exp(-decay * 3.5 * s)), .35);
  };
  const kick = (at, gain = .8) => add(at, .32, gain, 0, (s) => Math.sin(2 * Math.PI * (48 * s + 5.2 * (1 - Math.exp(-28 * s)))) * Math.exp(-11 * s) + .25 * noise() * Math.exp(-300 * s));
  const clap = (at, gain = .32) => { let lp = 0; add(at, .24, gain, 0, (s) => { const x = noise(); lp += .35 * (x - lp); return (x - lp) * (Math.exp(-22 * s) + .6 * Math.exp(-120 * Math.abs(s - .012))); }, .2); };
  const hat = (at, gain = .07) => { let lp = 0; add(at, .06, gain, .25, (s) => { const x = noise(); lp += .7 * (x - lp); return (x - lp) * Math.exp(-70 * s); }); };
  const bass = (at, midi, dur, gain = .34) => { const f = hz(midi); add(at, dur, gain, 0, (s) => Math.min(1, s * 200) * Math.tanh(1.6 * (sin(f, s) + .35 * sin(2 * f, s))) * Math.exp(-2.2 * s)); };
  const pad = (at, notes, dur, gain) => notes.forEach((m, k) => {
    const f = hz(m);
    add(at, dur, gain, (k % 2 ? .6 : -.6), (s) => Math.min(1, s * 8) * Math.min(1, (dur - s) * 5) * (sin(f, s) + sin(f * 1.004, s) + .3 * sin(f * 2.002, s)) / 2, .2);
  });
  const whoosh = (at, dur, gain, peak = .7) => { let a = 0, b = 0; add(at, dur, gain, 0, (s) => {
    const k = s / dur, env = k < peak ? Math.pow(k / peak, 2) : Math.pow(1 - (k - peak) / (1 - peak), 2), c = .03 + .3 * env;
    a += c * (noise() - a); b += c * .25 * (a - b); return (a - b) * env * 2; }, .1); };
  const pop = (at, f, gain = .3, pan = 0) => add(at, .12, gain, pan, (s) => Math.sin(2 * Math.PI * (f * s + f * .9 * s * s * 4)) * Math.exp(-34 * s), .25);

  // Bar chords: F, G, C, Am–G, C. Warm, bright, resolves on the name.
  // Bar 1 – the question: sparse, curious.
  [[0, 65], [.25, 69], [.5, 72], [.75, 76], [1, 77], [1.25, 76], [1.5, 72]].forEach(([t, m], i) => pluck(t, m, .3, i % 2 ? .4 : -.4));
  pad(0, [53, 60, 64], 2, .05); kick(0, .55); kick(1, .55);
  pop(.9, 320, .2, .4); pop(.98, 420, .2, -.4);
  whoosh(1.6, .5, .5);

  // Bar 2 – the quiz: groove comes in, a pop on each pick, then a riser.
  [67, 71, 74, 79, 74, 71, 74, 79].forEach((m, i) => pluck(2 + i * .25, m, .2, i % 2 ? .5 : -.5, 9));
  [2, 2.5, 3, 3.5].forEach((t) => kick(t, .7)); [2.5, 3.5].forEach((t) => clap(t, .22));
  for (let t = 2.25; t < 4; t += .5) hat(t);
  [2, 2.5, 3, 3.5].forEach((t) => bass(t + .01, 43, .42));
  pop(2.75, 520, .4, -.5); pop(3.25, 520, .4, .5);
  pluck(3.5, 86, .3, 0, 5); pluck(3.56, 91, .3, 0, 5);
  whoosh(3.45, .7, .6, .78);

  // Bar 3 – the match: the count climbs, the hit lands on the beat at 5 s.
  kick(4, .8); bass(4, 41, .9, .3); pad(4, [53, 60, 65, 69], 1, .05);
  for (let i = 0; i < 16; i++) { const k = i / 15, at = 4.12 + .84 * (1 - Math.pow(1 - k, .8)); pluck(at, 72 + Math.round(k * 14), .07 + .08 * k, k - .5, 16); }
  whoosh(4.35, .7, .45, .9);
  kick(5, 1); clap(5, .5); bass(5, 36, .95, .42);
  add(5, 1.4, .22, 0, (s) => noise() * Math.exp(-4.5 * s), .3);
  pad(5, [60, 64, 67, 72], 1, .075);
  [72, 76, 79, 84, 88].forEach((m, i) => pluck(5 + i * .035, m, .3, (i - 2) * .3, 3.6));
  kick(5.5, .7); clap(5.75, .2);

  // Bar 4 – vote, chat, climb: a stab as each column lands.
  [[6, 45, [69, 72, 76]], [6.5, 45, [71, 74, 77]], [7, 43, [74, 79, 83]], [7.5, 43, [76, 79, 86]]].forEach(([t, b, ch], i) => {
    kick(t, .85); bass(t + .01, b, .45, .38); ch.forEach((m, k) => pluck(t, m, .22, (k - 1) * .5, 6));
    hat(t + .25, .09); if (i % 2) clap(t, .34);
  });
  [5.86, 6.36, 6.86].forEach((t) => whoosh(t, .3, .32));
  pop(6.62, 480, .22, -.1); pop(6.95, 620, .22, .1); pop(7.28, 540, .22, -.1);
  [79, 83, 86].forEach((m, i) => pluck(7.38 + i * .09, m, .2, .5, 9));
  whoosh(7.55, .6, .55, .75);

  // Bar 5 – the name: full chord, a three-note signature, and it rings out.
  kick(8, 1); clap(8, .36); bass(8, 36, 1.9, .42); pad(8, [60, 64, 67, 71], 1.9, .065);
  [72, 76, 79].forEach((m, k) => pluck(8, m, .26, (k - 1) * .5, 3));
  pluck(8.5, 79, .34, -.2, 4); pluck(8.75, 83, .34, .2, 4); pluck(9, 84, .42, 0, 2.6); pluck(9, 96, .16, 0, 4);
  kick(9, .6); pop(9.46, 700, .25);

  // Ping-pong echo, soft limiter, and a fade that ends with the picture.
  const d = Math.round(.1875 * RATE), wl = new Float64Array(n), wr = new Float64Array(n);
  for (let i = d; i < n; i++) { wl[i] = echo[i - d] * .5 + wr[i - d] * .42; wr[i] = wl[i - d] * .8; }
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const fade = Math.min(1, (n - i) / (RATE * .45));
    buf.writeInt16LE(Math.round(Math.tanh((L[i] + wl[i] * .5) * .9) * fade * 30000), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.tanh((R[i] + wr[i] * .5) * .9) * fade * 30000), 46 + i * 4);
  }
  return buf;
}

module.exports = { soundtrack };
