/* fx-rush-audio：尖峰對決的配樂與音效。全部用 Web Audio 即時合成，沒有音檔。旋律是為這段演出新寫的。

   配樂：120 BPM、G 大調，像玩具樂隊（木琴、撥弦、低音號、木魚、鈴）。譜寫在「演出秒數」上，
         每 25ms 把接下來 0.14 秒內的十六分音符排進 AudioContext；慢動作時拍子跟著變慢。
   音效：訂閱 RUSH 的事件。積木聲用五聲音階，跟配樂同調，密集出現也不會吵。
   混音：配樂、音效 → 壓縮器 → 柔性限幅（0.85·tanh，輸出一定小於 1）→ 主音量。
   每次開演建一個 AudioContext，結束淡出後整個關掉，不會留下任何節點。
   檢查用：RUSH.audio.render() 把最近一場的事件紀錄（RUSH.log）離線算成波形，回傳 {buffer, peak, rms}。 */
(() => {
'use strict';
const R = window.RUSH, AC = window.AudioContext || window.webkitAudioContext;
if (!R || !AC) return;
const hz = m => 440 * Math.pow(2, (m - 69) / 12), rnd = (a, b) => a + Math.random() * (b - a);
const PENTA = [67, 69, 71, 74, 76, 79, 81, 83, 86, 88, 91];

function Engine(ctx){
  const SR = ctx.sampleRate, E = { ctx };
  const G = v => { const g = ctx.createGain(); g.gain.value = v; return g; };
  const noiseBuf = (() => { const b = ctx.createBuffer(1, SR * 2, SR), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return b; })();
  const ir = (() => { const n = Math.floor(SR * 1.5), b = ctx.createBuffer(2, n, SR); for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); let lp = 0; for (let i = 0; i < n; i++) { const t = i / n; lp += (.75 - .6 * t) * ((Math.random() * 2 - 1) - lp); d[i] = lp * Math.pow(1 - t, 3.2); } } return b; })();
  const out = E.out = G(1), clip = ctx.createWaveShaper(), comp = ctx.createDynamicsCompressor(), pre = G(.25);
  { const n = 4097, c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = .85 * Math.tanh((i / (n - 1) * 2 - 1) * 4 / .85); clip.curve = c; }
  comp.threshold.value = -15; comp.ratio.value = 3; comp.attack.value = .004; comp.release.value = .18; comp.knee.value = 8;
  const mus = E.mus = G(.62), sfx = G(.8), verb = ctx.createConvolver(), wet = G(.34); verb.buffer = ir;
  mus.connect(comp); sfx.connect(comp); verb.connect(wet); wet.connect(comp); comp.connect(pre); pre.connect(clip); clip.connect(out); out.connect(ctx.destination);
  const send = G(.5); send.connect(verb);
  // 一個音：聲源 → 包絡 → 聲道 → 匯流排
  const voice = (bus, at, a, peak, dec, pan = 0, rev = .3) => {
    const g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(peak, at + a); g.gain.setTargetAtTime(0, at + a, dec / 3);
    let h = g; if (pan) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); g.connect(p); h = p; }
    h.connect(bus); if (rev) { const w = G(rev); h.connect(w); w.connect(send); } return g;
  };
  const osc = (dst, type, f, at, dur, f1) => { const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, at); if (f1) o.frequency.exponentialRampToValueAtTime(f1, at + dur * .8); o.connect(dst); o.start(at); o.stop(at + dur); return o; };
  const filt = (dst, type, f, q = .8) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.connect(dst); return b; };
  const noise = (dst, at, dur, rate = 1) => { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.playbackRate.value = rate; s.connect(dst); s.start(at, Math.random()); s.stop(at + dur); return s; };

  /* ---------- 樂器 ---------- */
  E.marimba = (at, m, v = .3, pan = 0, bus = mus) => { const f = hz(m), g = voice(bus, at, .002, v, .34, pan, .35); osc(g, 'sine', f, at, .7); const h = voice(bus, at, .001, v * .28, .07, pan, 0); osc(h, 'sine', f * 3.94, at, .16); };
  E.bell = (at, m, v = .14, pan = 0, bus = mus) => { const f = hz(m), g = voice(bus, at, .002, v, 1.1, pan, .7); osc(g, 'sine', f, at, 1.5); const h = voice(bus, at, .001, v * .4, .4, pan, .4); osc(h, 'sine', f * 2.76, at, .6); };
  E.pluck = (at, m, v = .16, pan = 0) => { const g = voice(mus, at, .003, v, .18, pan, .2), f = filt(g, 'lowpass', 2600); f.frequency.setValueAtTime(3200, at); f.frequency.exponentialRampToValueAtTime(500, at + .2); osc(f, 'triangle', hz(m), at, .4); osc(f, 'square', hz(m) * 1.002, at, .4); };
  E.bass = (at, m, len = .22, v = .34) => { const g = voice(mus, at, .006, v, len, 0, 0), f = filt(g, 'lowpass', 620); osc(f, 'triangle', hz(m), at, len + .3); osc(f, 'square', hz(m), at, len + .3); };
  E.tuba = (at, m, len = .3, v = .3) => { const g = voice(mus, at, .025, v, len * 1.4, -.1, .25), f = filt(g, 'lowpass', 300, 1.6); f.frequency.setValueAtTime(240, at); f.frequency.linearRampToValueAtTime(760, at + .06); f.frequency.setTargetAtTime(260, at + .08, .12); osc(f, 'sawtooth', hz(m), at, len + .35); osc(f, 'sawtooth', hz(m) * 1.004, at, len + .35); };
  E.brass = (at, ns, len = .3, v = .1) => { for (const m of ns) { const g = voice(mus, at, .02, v, len * 1.3, (m % 5 - 2) * .15, .35), f = filt(g, 'lowpass', 900); f.frequency.setValueAtTime(700, at); f.frequency.linearRampToValueAtTime(2600, at + .05); f.frequency.setTargetAtTime(900, at + .06, .15); osc(f, 'sawtooth', hz(m), at, len + .3); } };
  E.pad = (at, ns, len, v = .035) => { for (const m of ns) for (const d of [-5, 6]) { const g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v, at + .4); g.gain.setValueAtTime(v, at + Math.max(.45, len - .4)); g.gain.linearRampToValueAtTime(0, at + len + .3); g.connect(mus); g.connect(send); const o = osc(filt(g, 'lowpass', 900), 'sawtooth', hz(m), at, len + .4); o.detune.value = d; } };
  E.kick = (at, v = .55, bus = mus) => { const g = voice(bus, at, .002, v, .2, 0, 0); osc(g, 'sine', 125, at, .34, 44); };
  E.clap = (at, v = .22) => { for (const d of [0, .012, .026]) { const g = voice(mus, at + d, .001, v * (d ? .7 : 1), .09, .05, .3); noise(filt(g, 'bandpass', 1500, .9), at + d, .16); } };
  E.shaker = (at, v = .06, pan = .3) => { const g = voice(mus, at, .008, v, .05, pan, 0); noise(filt(g, 'highpass', 6500), at, .1); };
  E.wood = (at, hi, v = .16) => { const g = voice(mus, at, .001, v, .06, hi ? .25 : -.25, .25); osc(g, 'sine', hi ? 1180 : 860, at, .12, hi ? 1050 : 760); };
  E.tom = (at, f, v = .4) => { const g = voice(mus, at, .002, v, .24, 0, .3); osc(g, 'sine', f, at, .4, f * .55); };

  /* ---------- 音效 ---------- */
  const pop = (at, m, v = .2, pan = 0) => { const g = voice(sfx, at, .002, v, .08, pan, .2); osc(g, 'sine', hz(m) * .62, at, .16, hz(m)); };
  const whoosh = (at, dur, f0, f1, v = .22, pan = 0) => { const g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v, at + dur * .45); g.gain.linearRampToValueAtTime(0, at + dur); const p = ctx.createStereoPanner(); p.pan.setValueAtTime(-pan, at); p.pan.linearRampToValueAtTime(pan, at + dur); g.connect(p); p.connect(sfx); p.connect(send); const f = filt(g, 'bandpass', f0, 1.1); f.frequency.setValueAtTime(f0, at); f.frequency.exponentialRampToValueAtTime(f1, at + dur); noise(f, at, dur + .05); };
  const thud = (at, v = .7, f = 92) => { const g = voice(sfx, at, .003, v, .42, 0, .25); osc(g, 'sine', f, at, .7, 34); const h = voice(sfx, at, .002, v * .35, .12, 0, .2); noise(filt(h, 'lowpass', 520), at, .25); };
  const honk = (at, ms, len = .16, v = .09, pan = 0) => { for (const m of ms) { const g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v, at + .012); g.gain.setValueAtTime(v, at + len); g.gain.linearRampToValueAtTime(0, at + len + .04); const p = ctx.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(sfx); p.connect(send); const f = filt(g, 'bandpass', 1250, .7); osc(f, 'square', hz(m), at, len + .06); osc(f, 'sawtooth', hz(m) * 1.003, at, len + .06); } };
  E.honk = honk;
  let step = 0;
  E.fx = {
    block: (at, p) => pop(at, PENTA[Math.min(10, (p.l || 0) * 2 + (step++ % 3))] - 5, .15, rnd(-.6, .6)),
    thread: at => E.bell(at, PENTA[step++ % 11] + 12, .05, rnd(-.8, .8), sfx),
    merge: (at, p) => { whoosh(at, p.small ? .8 : 1.5, 380, 2800, p.small ? .2 : .3, .7); [67, 71, 74, 79, 83].forEach((m, i) => E.bell(at + i * .06, m + 12, .07, i * .3 - .6, sfx)); },
    light: (at, p) => { E.bell(at, 79 + [0, 4, 7, 9, 12, 16, 19, 21, 24][p.i % 9], .15, 0, sfx); pop(at, 86, .1); },
    toss: at => { pop(at, PENTA[3 + (step++ % 6)], .17, rnd(-.7, .7)); const g = voice(sfx, at, .001, .12, .05, rnd(-.5, .5), .2); noise(filt(g, 'bandpass', 2100, 2), at, .1); },
    chain: (at, p, r) => {
      thud(at, .75, 105); const d = Math.max(.9, p.dur || 1.4) / r, n = Math.min(46, 16 + Math.round(p.n / 4));
      for (let i = 0; i < n; i++) { const u = Math.pow(i / n, .8), a = at + .08 + u * d + rnd(0, .03); pop(a, PENTA[Math.floor(rnd(0, 6) + u * 5)] + (i % 4 ? 0 : 12), .2 * (1 - u * .5), rnd(-.9, .9)); if (i % 5 === 0) E.marimba(a, PENTA[Math.min(10, Math.floor(u * 11))] + 12, .15, rnd(-.6, .6), sfx); }
      whoosh(at + .05, d + .5, 260, 3600, .3, .3); thud(at + d * .5, .42, 80);
      [79, 83, 86, 91, 95].forEach((m, i) => E.bell(at + d * .8 + i * .07, m, .09, i * .35 - .7, sfx));
    },
    rain: (at, p, r) => { const dur = Math.min(12, p.dur) / r, g = ctx.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(.075, at + 1.6); g.gain.setValueAtTime(.075, at + dur - 1); g.gain.linearRampToValueAtTime(0, at + dur + .6); g.connect(sfx); noise(filt(filt(g, 'highpass', 1100), 'lowpass', 6200), at, dur + .7); const h = voice(sfx, at + .3, .25, .32, 1.6, 0, .4); noise(filt(h, 'lowpass', 170), at + .3, 2.4); },
    stack: (at, p) => { E.tom(at, 92 + 90 * (p.k || 0), .26); pop(at, 62 + Math.round((p.k || 0) * 19), .14); },
    settle: (at, p) => { thud(at, p.big ? .95 : .72, p.big ? 84 : 98); if (p.big) honk(at + .32, [55, 59], .3, .06); },
    melt: (at, p) => { const i = Math.floor((p.k || 0) * 15); E.marimba(at, 67 + [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31, 33][i], .3, rnd(-.4, .4), sfx); for (let j = 0; j < 4; j++) pop(at + .03 + j * .035, PENTA[(i + j * 2) % 11] + 12, .09, rnd(-.8, .8)); },
    brick: (at, p, r) => { if (p.mode === 'burst') return; const d = Math.min(3, p.radius / (p.speed || 160)) / r, n = 14; for (let i = 0; i < n; i++) E.marimba(at + d * i / n, PENTA[i % 11] - 12, .09, rnd(-.7, .7), sfx); whoosh(at, d + .8, 300, 1300, .14, .4); },
    convoy: at => { honk(at, [67, 71], .1, .09, -.4); honk(at + .16, [67, 71], .2, .09, -.4); whoosh(at + .1, 1.8, 300, 1300, .2, .8); },
    lane: at => { whoosh(at, .8, 500, 2200, .2, .6); for (let i = 0; i < 7; i++) pop(at + i * .07, PENTA[i], .12, i * .25 - .8); },
    fence: at => { for (let i = 0; i < 4; i++) { const a = at + i * .12, g = voice(sfx, a, .001, .22, .07, i * .4 - .6, .25); osc(g, 'triangle', 420, a, .14, 260); } },
    knot: at => { thud(at, .4, 120); honk(at + .2, [58, 63], .12, .06, .3); },
    restore: (at, p, r) => { const d = (p.dur || 3) / r; whoosh(at, d * .8, 2600, 420, .2, -.5); for (let i = 0; i < 20; i++) pop(at + .25 + d * .8 * i / 20, PENTA[10 - (i % 11)], .1, rnd(-.8, .8)); }
  };
  E.warp = r => { E.mus.gain.setTargetAtTime(r < .8 ? .4 : .62, ctx.currentTime, .1); };
  return E;
}

/* ================= 譜：k 是第幾個十六分音符（0.125 秒） ================= */
const CH = { G: [43, [55, 59, 62]], D: [38, [54, 57, 62]], Em: [40, [55, 59, 64]], C: [36, [55, 60, 64]], Am: [45, [57, 60, 64]], B7: [47, [54, 57, 63]], F: [41, [53, 57, 60]], Fd: [42, [54, 57, 60]], A7: [45, [55, 61, 64]] };
const MEL_A = [[74, 0, 79, 83, 81, 79, 76, 74], [78, 81, 0, 74, 0, 76, 78, 0], [79, 0, 76, 79, 83, 0, 81, 79], [76, 79, 84, 0, 83, 79, 76, 0], [74, 0, 79, 83, 86, 0, 83, 79], [81, 0, 78, 81, 84, 81, 78, 74]];
const MEL_B = [[76, 0, 0, 75, 76, 0, 71, 0], [72, 0, 0, 71, 72, 0, 67, 0], [69, 0, 72, 0, 76, 0, 74, 72], [71, 0, 75, 0, 78, 0, 81, 0], [79, 0, 78, 76, 0, 71, 76, 0]];
const MEL_W = [[79, 83, 86, 0, 88, 86, 83, 79], [84, 0, 88, 86, 84, 0, 79, 84], [86, 0, 90, 88, 86, 0, 81, 86], [91, 0, 86, 83, 79, 83, 86, 91]];
const BAR = 2, S16 = .125;
function score(E, k, at, len, win){
  const t = k * S16, bar = Math.floor(k / 16), s = k % 16, e8 = s % 2 ? -1 : s / 2;
  const comp = (c, st = [4, 12]) => { if (st.includes(s)) for (const n of CH[c][1]) E.pluck(at, n + 12, .085, (n % 3 - 1) * .4); };
  const drums = (full = 1) => { if (s % 8 === 0) E.kick(at, .5); if (s % 8 === 4) E.clap(at, .17 * full); if (s % 2 === 0) E.shaker(at, s % 4 ? .07 : .04); };
  const mel = (row, v = .27) => { if (e8 >= 0 && row[e8]) E.marimba(at, row[e8], v, .12); };
  if (t < 8) {              // 紅綠燈滴答、喇叭聲：城市還卡著
    if (s % 4 === 0) E.wood(at, s % 8 === 0, .15); if (bar > 0 && s % 4 === 2) E.shaker(at, .045);
    if (s === 0 || s === 6 || s === 10) E.bass(at, [40, 40, 36, 38][bar], .16, .26);
    if (bar % 2 === 1 && (s === 4 || s === 7)) E.honk(at, bar === 1 ? [64, 68] : [62, 67], .1, .045, bar === 1 ? -.5 : .5);
    if (bar === 3 && s >= 8 && s % 2 === 0) E.pluck(at, 62 + (s - 8), .13);
  } else if (t < 20) {
    const b = bar - 4, c = ['G', 'D', 'Em', 'C', 'G', 'D'][b]; drums(b > 1 ? 1 : .5); comp(c, b > 1 ? [2, 6, 10, 14] : [4, 12]); mel(MEL_A[b]);
    if (s === 0 || s === 6 || s === 8 || s === 14) E.bass(at, CH[c][0] + (s === 14 ? 7 : 0), .2, .32); if (s === 0) E.pad(at, CH[c][1], BAR * len / S16, .02);
  } else if (t < 30) {      // 拉鋸：小調、低音一直推
    const b = bar - 10, c = ['Em', 'C', 'Am', 'B7', 'Em'][b]; drums(); mel(MEL_B[b], .25); if (s % 2 === 0) E.bass(at, CH[c][0] + (s % 4 ? 12 : 0), .1, .27); if (s === 0 || s === 3) E.brass(at, CH[c][1], .16, .05); comp(c, [6, 14]);
  } else if (t < 36) {
    const b = bar - 15, c = ['C', 'D', 'G'][b]; drums(); if (s % 2 === 0) E.bass(at, CH[c][0] + (s % 4 ? 12 : 0), .12, .3); if (s === 0 || s === 6 || s === 12) E.brass(at, CH[c][1].map(n => n + 12), .2, .055);
    if (e8 >= 0) E.marimba(at, CH[c][1][e8 % 3] + 12 + (e8 > 3 ? 12 : 0), .2, .2);
  } else if (t < 48) {      // 高塔越疊越高：低音號走路，和弦一步步往上
    const b = bar - 18, c = ['Em', 'F', 'Fd', 'G', 'A7', 'B7'][b]; if (s % 4 === 0) E.tuba(at, CH[c][0] + (s % 8 ? 7 : 0) - (CH[c][0] > 42 ? 0 : 0), .2, .24 + b * .012);
    if (s % 8 === 4) for (const n of CH[c][1]) E.pluck(at, n + 12, .1); if (b > 1 && s % 2 === 0) E.shaker(at, .03 + b * .012); if (s % 8 === 0) E.kick(at, .35 + b * .03);
    if (b > 0 && (s === 0 || s === 6 || s === 12)) E.marimba(at, CH[c][1][(s / 6) | 0] + 12, .22); if (b >= 4 && s % (b === 5 && s >= 8 ? 1 : 2) === 0) E.tom(at, 90 + s * 6 + (b - 4) * 40, .16); if (s === 0) E.pad(at, CH[c][1], BAR * len / S16, .02 + b * .003);
  } else if (t < 56) {
    const b = bar - 24;
    if (win === 'jam') {    // 壅塞贏：慢半拍的大搖大擺
      const c = ['Em', 'C', 'B7', 'Em'][b]; if (s % 8 === 0) { E.tuba(at, CH[c][0], .42, .34); E.kick(at, .5); } if (s % 8 === 4) { E.tuba(at, CH[c][0] + 7, .24, .22); E.brass(at, CH[c][1], .2, .05); E.clap(at, .1); }
      const m = [[64, 0, 0, 67, 66, 0, 64, 0], [60, 0, 0, 64, 62, 0, 60, 0], [59, 0, 63, 0, 66, 0, 69, 0], [67, 0, 64, 0, 52, 0, 0, 0]][b]; if (e8 >= 0 && m[e8]) E.marimba(at, m[e8] + 12, .24);
    } else {
      const c = ['G', 'C', 'D', 'G'][b]; drums(); mel(MEL_W[b], .27); if (e8 >= 0 && MEL_W[b][e8] && e8 % 2 === 0) E.bell(at, MEL_W[b][e8] + 12, .06); if (s % 2 === 0) E.bass(at, CH[c][0] + (s % 4 ? 12 : 0), .12, .3);
      if (s === 0 || s === 6 || s === 12) E.brass(at, CH[c][1].map(n => n + 12), .24, .06); if (s === 0) E.pad(at, CH[c][1], BAR * len / S16, .025);
    }
  } else if (t < 59) {      // 收尾
    if (bar === 28) { if (s === 0 || s === 8) { const c = s ? 'D' : 'C'; for (const n of CH[c][1]) E.pluck(at, n + 12, .12); E.bass(at, CH[c][0], .4, .3); } if (s % 4 === 0) E.marimba(at, [79, 76, 78, 81][s / 4], .24); }
    if (bar === 29 && s === 0) { for (const n of [55, 59, 62, 67, 71]) E.marimba(at, n + 12, .15); E.bass(at, 43, .9, .32); [79, 83, 86, 91].forEach((n, i) => E.bell(at + i * .09, n, .1, i * .4 - .6)); }
  }
}
// 自由模式：小聲的八小節循環
function loopScore(E, k, at, len){
  const bar = Math.floor(k / 16) % 8, s = k % 16, c = ['G', 'C', 'Em', 'D', 'G', 'C', 'Am', 'D'][bar];
  if (s === 0 || s === 10) E.bass(at, CH[c][0], .24, .2); if (s % 8 === 4) for (const n of CH[c][1]) E.pluck(at, n + 12, .05, (n % 3 - 1) * .4); if (s % 4 === 2) E.shaker(at, .03); if (s % 8 === 0) E.kick(at, .2);
  const m = [[79, 0, 0, 83, 0, 81, 0, 0], [76, 0, 0, 79, 0, 0, 0, 0], [71, 0, 74, 0, 76, 0, 0, 0], [78, 0, 0, 74, 0, 0, 0, 0]][bar % 4]; if (bar < 6 && s % 2 === 0 && m[s / 2]) E.marimba(at, m[s / 2], .13);
}

/* ================= 即時播放 ================= */
let ctx = null, E = null, timer = 0, nextK = 0, clk = null, lastT = 0, lastAt = 0, last = {};
function tick(){
  if (!ctx || ctx.state !== 'running' || !R.running) return;
  const now = ctx.currentTime;
  if (R.t !== lastT) { lastT = R.t; lastAt = now; }
  if (now - lastAt > .25 || R.t === 0) { clk = null; return; }        // 畫面停了（分頁在背景）就先不排
  if (!clk || Math.abs(clk.b + (now - clk.a) * clk.r - R.t) > .2) { clk = { a: now, b: R.t, r: 1 }; nextK = Math.max(0, Math.ceil(R.t / S16 - .01)); }
  let est = clk.b + (now - clk.a) * clk.r; est += (R.t - est) * .15; const r = Math.max(.2, R.rate); clk = { a: now, b: est, r };
  E.warp(r);
  while (nextK * S16 < est + .14 * r) {
    const at = Math.max(now + .004, now + (nextK * S16 - est) / r);
    if (R.reduce && R.mode === 'show') { /* 簡化版只有結果音，不放配樂 */ } else if (R.mode === 'free') loopScore(E, nextK, at, S16 / r); else score(E, nextK, at, S16 / r, R.win);
    nextK++;
  }
}
const GAP = { block: .05, toss: .055, light: .04, thread: .05, stack: .1, chain: .25, brick: .3, melt: .05, settle: .3 };
const NAMES = ['block', 'thread', 'merge', 'light', 'toss', 'chain', 'rain', 'stack', 'settle', 'melt', 'brick', 'convoy', 'lane', 'fence', 'knot', 'restore'];
for (const n of NAMES) R.on(n, p => {
  if (!ctx || ctx.state !== 'running' || !R.running) return;
  const now = ctx.currentTime; if (now - (last[n] ?? -9) < (GAP[n] || 0)) return; last[n] = now;
  try { E.fx[n](now + .005, p, Math.max(.3, R.rate)); } catch (e) { console.error('rush audio', n, e); }
});
R.on('result', p => { if (p.still && ctx && ctx.state === 'running') [67, 71, 74, 79].forEach((m, i) => E.bell(ctx.currentTime + .1 + i * .12, m + (p.win === 'jam' ? -5 : 5), .12)); });
R.on('start', () => {
  shut(0);
  try { ctx = new AC({ latencyHint: 'interactive' }); E = Engine(ctx); E.out.gain.value = R.muted ? 0 : 1; if (ctx.state !== 'running') ctx.resume(); } catch (e) { console.warn('rush audio', e); ctx = null; return; }
  clk = null; nextK = 0; last = {}; lastT = -1; lastAt = 0; clearInterval(timer); timer = setInterval(tick, 25);
});
function shut(fade){
  clearInterval(timer); timer = 0; const c = ctx, e = E; ctx = null; E = null; if (!c) return;
  try { e.out.gain.setTargetAtTime(0, c.currentTime, Math.max(.01, fade / 4)); } catch (_) {}
  setTimeout(() => { try { c.close(); } catch (_) {} }, fade * 1000 + 60);
}
R.on('end', p => shut(p.done ? 1.4 : .45));
R.on('mute', () => { if (ctx) E.out.gain.setTargetAtTime(R.muted ? 0 : 1, ctx.currentTime, .05); });
document.addEventListener('visibilitychange', () => { if (!ctx) return; if (document.hidden) ctx.suspend(); else ctx.resume(); });

/* ================= 離線檢查 ================= */
async function render(win = R.win || 'flow', log = R.log, mode = 'show', dur = 60){   // 分段算（每段 10 秒，往前多算 3 秒的餘音），一次排整場會很慢
  const SR = 44100, SEG = 10, PRE = 3, N = SR * (dur + 2), buffer = new AudioBuffer({ length: N, numberOfChannels: 2, sampleRate: SR }), seen = {};
  const list = (log || []).filter(l => { if (l.t >= dur || l.t - (seen[l.n] ?? -9) < (GAP[l.n] || 0)) return false; seen[l.n] = l.t; return true; });
  for (let a = 0; a < dur + 2; a += SEG) {
    const from = Math.max(0, a - PRE), to = Math.min(a + SEG, dur + 2), oc = new OfflineAudioContext(2, Math.round(SR * (to - from)), SR), e = Engine(oc);
    for (let k = Math.ceil(from / S16 - 1e-6); k * S16 < Math.min(to, dur); k++) mode === 'free' ? loopScore(e, k, k * S16 - from, S16) : score(e, k, k * S16 - from, S16, win);
    for (const l of list) if (l.t >= from && l.t < to && e.fx[l.n]) e.fx[l.n](l.t - from + .005, l.p, 1);
    const r = await oc.startRendering(), i0 = Math.round((a - from) * SR); for (let c = 0; c < 2; c++) buffer.copyToChannel(r.getChannelData(c).subarray(i0), c, Math.round(a * SR));
  }
  let peak = 0, sum = 0; const per = [];
  for (let c = 0; c < 2; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; sum += v * v; const q = Math.floor(i / SR / 4); per[q] = Math.max(per[q] || 0, v); } }
  return { buffer, peak, rms: Math.sqrt(sum / buffer.length / 2), per: per.map(v => +v.toFixed(2)), events: (log || []).length };
}
R.audio = { render, get ctx(){ return ctx; }, stats: () => ctx ? { state: ctx.state, time: +ctx.currentTime.toFixed(2), k: nextK } : null };
})();
