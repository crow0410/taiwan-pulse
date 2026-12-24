/* fx-battle-audio：信義區對決的配樂與音效。
   全部用 Web Audio API 即時合成，不載入任何音檔、不用外部資源。旋律與音色都是為這段原創對決寫的。

   結構
   - Engine(ctx)：建立混音匯流排與所有「樂器」和「音效」。同一套程式可以接即時的 AudioContext，
     也可以接 OfflineAudioContext（BATTLE.audio.render 用來離線算出整段波形做檢查）。
   - 配樂（SECTIONS / EVENTS / LAYERS）：以「戰鬥時間」寫成的總譜。即時播放時由排程器每 25ms
     往前看 0.12 秒（以 BATTLE.rate 換算），把這段時間內的拍點排進 AudioContext 時間。
     慢動作時拍子自然變慢，另外整條配樂匯流排會低通、新音符降音高，做出「時間變慢」的聽感。
   - 音效：訂閱 BATTLE 的事件，每個事件一個可以分辨的聲音。持續型的（屏障、吸引、蓄力、光束、領域摩擦）
     以戰鬥時間計算何時收尾，所以慢動作拉長時聲音也跟著拉長。

   混音
     音樂(乾) → 低通(慢動作) → 音樂增益(閃避) ─┐
     音樂(濕) → 低通 → 音樂濕增益 → 混響 ──────┤
     音效(乾) ───────────────────────────────┼→ 抽空閘(終幕) → 黏合壓縮器 → 後級 → 柔性限幅(±0.5) → 主音量(靜音/淡出) → 喇叭
     音效(濕) → 混響 ───────────────────────────┘                  ↑
     終幕(乾) ───────────────────────────────────────────────────┤
     終幕(濕) → 長混響 ──────────────────────────────────────────┘
   柔性限幅用 0.5·tanh(x/0.5)，輸出峰值永遠 < 0.5（約 -6 dBFS），不會破音。
   每個聲音是一個 voice：所有節點記在 voice 裡，最後一個聲源結束時全部斷開；各類 voice 有同時發聲上限，滿了就讓最舊的淡出。 */
(() => {
  const BT = window.BATTLE;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!BT || !AC) return;

  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  const rnd = (a, b) => a + Math.random() * (b - a);

  /* ======================= 音訊引擎 ======================= */
  function Engine(ctx, opt = {}){
    const SR = ctx.sampleRate;
    const E = { ctx, det: 0 };

    /* ---------- 預先算好的素材（只算一次） ---------- */
    const mkBuf = (sec, ch, fill) => {
      const b = ctx.createBuffer(ch, Math.max(1, Math.round(sec * SR)), SR);
      for (let c = 0; c < ch; c++) fill(b.getChannelData(c), c);
      return b;
    };
    const WHITE = mkBuf(2.5, 1, d => { for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; });
    // 棕噪音：白噪音積分，低頻厚，做隆隆聲和火焰
    const BROWN = mkBuf(3, 1, d => { let b = 0; for (let i = 0; i < d.length; i++) { b = (b + .02 * (Math.random() * 2 - 1)) / 1.02; d[i] = b * 3.5; } });
    // 噼啪：稀疏的極短爆點（火星、電弧）
    const CRACKLE = mkBuf(2, 1, d => {
      let env = 0;
      for (let i = 0; i < d.length; i++) { if (Math.random() < .0009) env = Math.pow(Math.random(), 1.5); env *= .985; d[i] = env * (Math.random() * 2 - 1); }
    });
    // 碎片：一開始密、後面稀的小顆粒（阻尼正弦＋噪音），像玻璃和混凝土碎塊落地
    const DEBRIS = mkBuf(1.8, 1, d => {
      for (let g = 0; g < 70; g++) {
        const t0 = Math.pow(Math.random(), 2.2) * 1.6, i0 = Math.floor(t0 * SR);
        const f = rnd(900, 6500), dec = rnd(.004, .03), amp = Math.random() * Math.pow(1 - t0 / 1.8, 1.5);
        const len = Math.floor(dec * 5 * SR), w = 2 * Math.PI * f / SR;
        for (let i = 0; i < len && i0 + i < d.length; i++) d[i0 + i] += amp * Math.exp(-i / (dec * SR)) * (Math.sin(w * i) * .7 + (Math.random() * 2 - 1) * .5);
      }
      let pk = 0; for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
      if (pk > 0) for (let i = 0; i < d.length; i++) d[i] *= .9 / pk;
    });
    // 刀風雨：2 秒立體聲循環，110 個極短的「刀片劃過」顆粒（高通噪音＋往上掃的 chirp），左右隨機分布
    const grainBuf = (sec, n, make) => {
      const len = Math.round(sec * SR), b = ctx.createBuffer(2, len, SR), L = b.getChannelData(0), R = b.getChannelData(1);
      for (let g = 0; g < n; g++) make(L, R, len);
      let pk = 0; for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
      if (pk > 0) for (let i = 0; i < len; i++) { L[i] *= .9 / pk; R[i] *= .9 / pk; }
      return b;
    };
    const fmax = SR * .45;
    const SLICES = grainBuf(2, 110, (L, R, len) => {
      const i0 = Math.floor(Math.random() * len), n = Math.floor(rnd(.015, .07) * SR), a = rnd(.3, 1), pan = rnd(-1, 1);
      const gl = Math.sqrt((1 - pan) / 2), gr = Math.sqrt((1 + pan) / 2);
      const f0 = Math.min(fmax, rnd(2500, 6000)), f1 = Math.min(fmax, f0 * rnd(1.5, 2.5)); let ph = 0, prev = 0;
      for (let i = 0; i < n; i++) {
        const u = i / n, env = u < .15 ? u / .15 : Math.exp(-(u - .15) * 5);
        ph += 2 * Math.PI * f0 * Math.pow(f1 / f0, u) / SR;
        const w = Math.random() * 2 - 1, hp = w - prev; prev = w;
        const x = (hp * .45 + Math.sin(ph) * .4) * env * a, k = (i0 + i) % len;
        L[k] += x * gl; R[k] += x * gr;
      }
    });
    // 星點：3 秒立體聲循環，A 利底亞音高的短正弦叮叮聲
    const STAR_M = [81, 85, 87, 88, 92, 93, 95, 97];
    const STARS = grainBuf(3, 42, (L, R, len) => {
      const i0 = Math.floor(Math.random() * len), f = Math.min(fmax, mtof(STAR_M[Math.floor(Math.random() * STAR_M.length)])), dec = rnd(.25, .9), n = Math.floor(dec * 4 * SR);
      const a = rnd(.2, 1), pan = rnd(-1, 1), gl = Math.sqrt((1 - pan) / 2), gr = Math.sqrt((1 + pan) / 2), w = 2 * Math.PI * f / SR;
      for (let i = 0; i < n; i++) { const x = Math.sin(w * i) * Math.exp(-i / (dec * SR)) * Math.min(1, i / 40) * a, k = (i0 + i) % len; L[k] += x * gl; R[k] += x * gr; }
    });
    // 噗：粉塵引燃的單顆爆點（悶住的噪音＋往下滑的小低音），連鎖引燃時用不同速度大量播放
    const PUFF = mkBuf(.25, 1, d => {
      let lp = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / SR, env = Math.min(1, t / .004) * Math.exp(-t / .05);
        lp += .25 * ((Math.random() * 2 - 1) - lp);
        d[i] = (lp * 2.2 + Math.sin(2 * Math.PI * (95 * t - 60 * t * t)) * .6 * Math.exp(-t / .07)) * env;
      }
    });
    // 合成脈衝響應：噪音 × 指數衰減，越後面越暗（一階低通的係數隨時間變小），前面加幾個早期反射
    const mkIR = (sec, t60) => mkBuf(sec, 2, (d, c) => {
      let lp = 0; const pre = Math.floor(.012 * SR);
      for (let i = pre; i < d.length; i++) {
        const t = (i - pre) / SR, k = Math.max(.04, .9 - .86 * t / sec);
        lp += k * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * Math.exp(-6.9 * t / t60) * Math.pow((2 - k) / k, .35) * (i > d.length * .95 ? (d.length - i) / (d.length * .05) : 1);
      }
      [.019, .027, .041, .053, .067, .083].forEach((s, j) => { const i = Math.floor((s + c * .0031) * SR); if (i < d.length) d[i] += (j % 2 ? -.5 : .6) * (1 - j * .1); });
    });
    const curve = k => { const n = 2048, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x) / Math.tanh(k); } return c; };
    const SOFT = curve(1.6), MID = curve(3), HARD = curve(7);

    /* ---------- 匯流排 ---------- */
    const node = (fn, set) => { const n = fn(); if (set) set(n); return n; };
    const G0 = v => node(() => ctx.createGain(), g => { g.gain.value = v; });
    const LP0 = () => node(() => ctx.createBiquadFilter(), f => { f.type = 'lowpass'; f.frequency.value = 20000; f.Q.value = .5; });
    const out = G0(0);                                   // 主音量：靜音、結束淡出都在這裡
    const L = .5, clipPre = G0(.25), clip = ctx.createWaveShaper();
    { const n = 4096, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = (i / (n - 1) * 2 - 1) * 4; c[i] = L * Math.tanh(x / L); } clip.curve = c; clip.oversample = '2x'; }
    const GL = { threshold: -12, knee: 6, ratio: 3, attack: .004, release: .2, ...opt.glue };
    const glue = node(() => ctx.createDynamicsCompressor(), c => { for (const k in GL) c[k].value = GL[k]; });
    const post = G0(opt.post ?? .6);
    const duck = G0(1);                                  // 終幕「抽空」：把音樂、音效、混響一起關掉
    const musIn = G0(1), musWetIn = G0(1), sfxIn = G0(1), sfxWetIn = G0(1), finIn = G0(1), finWetIn = G0(1);
    const mFilt = LP0(), mFiltW = LP0(), mGain = G0(.8), mGainW = G0(.8);
    const verb = ctx.createConvolver(); verb.buffer = mkIR(3.4, 2.8);
    const verbBig = ctx.createConvolver(); verbBig.buffer = mkIR(6.5, 5.5);
    const verbRet = G0(.9), bigRet = G0(1);
    const sfxBigIn = G0(1), verbSfxBig = ctx.createConvolver(); verbSfxBig.buffer = verbBig.buffer; const sfxBigRet = G0(.85);
    sfxBigIn.connect(verbSfxBig); verbSfxBig.connect(sfxBigRet); sfxBigRet.connect(duck);
    musIn.connect(mFilt); mFilt.connect(mGain); mGain.connect(duck);
    musWetIn.connect(mFiltW); mFiltW.connect(mGainW); mGainW.connect(verb);
    sfxIn.connect(duck); sfxWetIn.connect(verb);
    verb.connect(verbRet); verbRet.connect(duck);
    duck.connect(glue);
    finIn.connect(glue); finWetIn.connect(verbBig); verbBig.connect(bigRet); bigRet.connect(glue);
    glue.connect(post); post.connect(clipPre); clipPre.connect(clip); clip.connect(out); out.connect(ctx.destination);
    E.out = out;

    /* ---------- voice：一個聲音的所有節點 ---------- */
    // 上限：每類 voice 總數；音效另外限制「同一種招式」最多 TAGCAP 個、持續型（領域、光束…）最多 HOLDCAP 個。
    // 滿了就讓最舊的（優先挑一次性的）在 12ms 內淡出讓位，所以連續狂放同一招也不會疊爆。
    const lists = { mus: [], sfx: [], fin: [], layer: [] }, CAP = { mus: 48, sfx: 24, fin: 16, layer: 12 }, TAGCAP = 6, HOLDCAP = 6, TAGCAPS = { dustExplode: 9 };
    let live = 0;
    function voice(kind, wet = 0, pan, hold = false){
      const list = lists[kind], tag = kind === 'sfx' ? E.tag : null;
      if (!opt.noCap) {
        if (tag) { const same = list.filter(x => x.tag === tag && x.hold === hold); if (same.length >= (TAGCAPS[tag] || TAGCAP)) kill(same[0]); }
        if (hold) { const hs = list.filter(x => x.hold); if (hs.length >= HOLDCAP) kill(hs[0]); }
        if (list.length >= CAP[kind]) kill(list.find(x => !x.hold) || list[0]);
      }
      const v = { kind, tag, hold, nodes: [], srcs: [], live: 0, dead: false, ts: Infinity };
      v.out = ctx.createGain(); v.nodes.push(v.out);
      let head = v.out;
      if (pan !== undefined) { const p = ctx.createStereoPanner(); p.pan.value = pan; v.out.connect(p); v.nodes.push(p); head = p; v.pan = p; }
      const [dry, wetBus] = kind === 'fin' ? [finIn, finWetIn] : kind === 'sfx' ? [sfxIn, sfxWetIn] : [musIn, musWetIn];
      head.connect(dry); v.head = head;
      if (wet > 0) { const w = ctx.createGain(); w.gain.value = wet; head.connect(w); w.connect(wetBus); v.nodes.push(w); }
      list.push(v);
      return v;
    }
    function reg(v, s, t0, t1){
      v.nodes.push(s); v.srcs.push(s); v.live++; live++; s._t1 = t1; v.ts = Math.min(v.ts, t0);
      s.onended = () => { if (v.dead) return; live--; if (--v.live <= 0) drop(v); };
      return s;
    }
    function drop(v){
      if (v.dead) return;
      v.dead = true; live -= v.live; v.live = 0;
      for (const n of v.nodes) { try { n.disconnect(); } catch (_) {} }
      const list = lists[v.kind], i = list.indexOf(v);
      if (i >= 0) list.splice(i, 1);
    }
    const holdP = (p, t) => { if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t); else p.cancelScheduledValues(t); };
    function release(v, at, tau, tail){
      if (v.dead) return;
      const g = v.out.gain; holdP(g, at); g.setTargetAtTime(0, at, tau);
      for (const s of v.srcs) { try { s.stop(Math.min(s._t1, at + tail)); } catch (_) {} }
    }
    function kill(v){
      const i = lists[v.kind].indexOf(v); if (i >= 0) lists[v.kind].splice(i, 1);
      release(v, ctx.currentTime, .012, .08);
    }

    /* ---------- 節點小工具 ---------- */
    const gain = (v, val = 0) => { const g = ctx.createGain(); g.gain.value = val; v.nodes.push(g); return g; };
    const filt = (v, type, f, Q = .707) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = Q; v.nodes.push(b); return b; };
    const shaper = (v, c) => { const w = ctx.createWaveShaper(); w.curve = c; w.oversample = '2x'; v.nodes.push(w); return w; };
    const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
    const rawOsc = (v, type, f, t0, t1) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(t0); o.stop(t1); return reg(v, o, t0, t1); };
    function osc(v, type, f, t0, t1, det = 0){
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o._det = det;
      o.detune.value = det + (v.kind === 'mus' || v.kind === 'layer' ? E.det : 0);   // 慢動作時配樂降音高
      if (v.kind === 'layer') (v.oscs || (v.oscs = [])).push(o);
      o.start(t0); o.stop(t1);
      return reg(v, o, t0, t1);
    }
    function noise(v, buf, t0, t1, rate = 1, loop = true){
      const s = ctx.createBufferSource(); s.buffer = buf; s.loop = loop; s.playbackRate.value = rate;
      s.start(t0, loop ? Math.random() * (buf.duration - .05) : 0); s.stop(t1);
      return reg(v, s, t0, t1);
    }
    const lfo = (v, type, rate, depth, param, t0, t1) => { const o = rawOsc(v, type, rate, t0, t1), g = gain(v, depth); o.connect(g); g.connect(param); return o; };
    // 打擊包絡：attack 線性上去、指數衰減到 -80dB
    const perc = (p, t, peak, dec, att = .003) => { p.setValueAtTime(0, t); p.linearRampToValueAtTime(peak, t + att); p.exponentialRampToValueAtTime(1e-4, t + att + dec); p.setValueAtTime(0, t + att + dec + .002); };
    const glide = (p, t, a, b, dur) => { p.setValueAtTime(a, t); p.exponentialRampToValueAtTime(b, t + dur); };
    const swellTo = (p, t, peak, dur) => { p.setValueAtTime(0, t); p.linearRampToValueAtTime(peak, t + dur); };

    /* ---------- 混音控制 ---------- */
    E.setOut = (target, at, dur, linear) => {
      const g = out.gain; holdP(g, at);
      if (linear) { g.setValueAtTime(g.value, at); g.linearRampToValueAtTime(target, at + dur); } else g.setTargetAtTime(target, at, dur / 3);
    };
    let mBase = .8;
    E.duckMus = (at, amt, rec) => { for (const g of [mGain, mGainW]) { g.gain.setTargetAtTime(mBase * (1 - amt), at, .012); g.gain.setTargetAtTime(mBase, at + .09, rec / 3); } };
    E.setMusBase = (x, at) => { if (Math.abs(x - mBase) < .01) return; mBase = x; for (const g of [mGain, mGainW]) g.gain.setTargetAtTime(x, at, .4); };
    // 音效密度自動增益：最近 1.5 秒內的音效（持續型算半個）越多，音效匯流排越小聲，連放很多招總音量也不會一直往上疊
    let autoG = 1;
    E.autoGain = now => {
      let n = 0; for (const v of lists.sfx) n += v.hold ? .5 : (now - v.ts < 1.5 ? 1 : .25);
      const g = Math.min(1, 2.2 / Math.sqrt(Math.max(1, n)));
      if (Math.abs(g - autoG) > .02) { autoG = g; sfxIn.gain.setTargetAtTime(g, now, .08); sfxWetIn.gain.setTargetAtTime(g, now, .08); }
      return g;
    };
    // 慢動作：配樂低通 + 降音高（新音符用 E.det；持續層的振盪器直接改 detune）
    E.warp = (rate, at) => {
      const r = Math.max(.05, Math.min(1, rate));
      E.det = r > .97 ? 0 : 1200 * Math.log2(r) * .45;                  // rate .3 → 約 -700 cents
      const f = r > .97 ? 20000 : 350 + 17000 * Math.pow(r, 3);          // rate .3 → 約 800Hz
      mFilt.frequency.setTargetAtTime(f, at, .06); mFiltW.frequency.setTargetAtTime(f, at, .06);
      for (const v of lists.layer) for (const o of v.oscs || []) o.detune.setTargetAtTime(o._det + E.det, at, .08);
      E.rate = r;
      for (const v of lists.sfx) if (v.wlp) v.wlp.frequency.setTargetAtTime(warpCut(r), at, .08);
    };
    E.rate = 1;
    const warpCut = r => r > .97 ? 18000 : 500 + 15000 * r * r;       // rate .35 → 約 2.3kHz
    E.reset = at => {
      for (const p of [duck.gain, mGain.gain, mGainW.gain, mFilt.frequency, mFiltW.frequency]) holdP(p, at);
      for (const p of [sfxIn.gain, sfxWetIn.gain]) { holdP(p, at); p.setValueAtTime(1, at); } autoG = 1; mBase = .8;
      duck.gain.setValueAtTime(1, at); mGain.gain.setValueAtTime(.8, at); mGainW.gain.setValueAtTime(.8, at);
      mFilt.frequency.setValueAtTime(20000, at); mFiltW.frequency.setValueAtTime(20000, at); E.det = 0; E.rate = 1;
    };
    // 終幕抽空：音樂、持續層、一般音效全部在 at 收掉，只留終幕匯流排
    E.hush = at => {
      for (const k of ['mus', 'layer', 'sfx']) for (const v of [...lists[k]]) if (v.ts < at) release(v, at, .012, .1);
      holdP(duck.gain, at); duck.gain.setTargetAtTime(0, at, .012);
      E.tinnitus(at);
    };
    E.unduck = at => { holdP(duck.gain, at); duck.gain.setTargetAtTime(1, at, .12); };
    E.stopAll = () => {
      for (const k in lists) for (const v of [...lists[k]]) { for (const s of v.srcs) { try { s.stop(); } catch (_) {} } drop(v); }
    };
    E.stats = () => {
      const voices = {}; let nodes = 0;
      for (const k in lists) { voices[k] = lists[k].length; for (const v of lists[k]) nodes += v.nodes.length; }
      return { live, voices, nodes, holds: lists.sfx.filter(v => v.hold).length, autoGain: +autoG.toFixed(2) };
    };

    /* ======================= 配樂用的樂器 ======================= */
    E.kick = (at, vel = 1) => {
      const v = voice('mus', .04);
      const o = osc(v, 'sine', 150, at, at + .7); glide(o.frequency, at, 150, 44, .12);
      const g = gain(v); perc(g.gain, at, .95 * vel, .55); chain(o, shaper(v, SOFT), g, v.out);
      const n = noise(v, WHITE, at, at + .04), ng = gain(v); perc(ng.gain, at, .22 * vel, .018, .001); chain(n, filt(v, 'highpass', 2800), ng, v.out);
    };
    E.snare = (at, vel = 1, wet = .18) => {
      const v = voice('mus', wet);
      const n = noise(v, WHITE, at, at + .4), g = gain(v); perc(g.gain, at, .5 * vel, .24, .001); chain(n, filt(v, 'bandpass', 1900, .9), g, v.out);
      const h = noise(v, WHITE, at, at + .2), hg = gain(v); perc(hg.gain, at, .28 * vel, .11, .001); chain(h, filt(v, 'highpass', 5500), hg, v.out);
      const o = osc(v, 'triangle', 210, at, at + .2); glide(o.frequency, at, 210, 150, .08); const og = gain(v); perc(og.gain, at, .35 * vel, .09); chain(o, og, v.out);
    };
    E.hat = (at, vel = .5, open = false) => {
      const v = voice('mus', .06);
      const n = noise(v, WHITE, at, at + (open ? .4 : .08)), g = gain(v); perc(g.gain, at, .2 * vel, open ? .32 : .045, .001);
      chain(n, filt(v, 'highpass', 7200), g, v.out);
    };
    E.crash = (at, vel = 1) => {
      const v = voice('mus', .35);
      const n = noise(v, WHITE, at, at + 2.6), g = gain(v); perc(g.gain, at, .2 * vel, 2.4, .002); chain(n, filt(v, 'highpass', 3800), g, v.out);
      const m = noise(v, WHITE, at, at + 1.4), mg = gain(v); perc(mg.gain, at, .12 * vel, 1.2, .002); chain(m, filt(v, 'bandpass', 6200, 1.5), mg, v.out);
    };
    // 太鼓：起音時音高急降，帶一點飽和
    E.taiko = (at, vel = 1, f = 62, dec = 1.1) => {
      const v = voice('mus', .32);
      const o = osc(v, 'sine', f * 2.4, at, at + dec + .1); glide(o.frequency, at, f * 2.4, f, .05);
      const g = gain(v); perc(g.gain, at, .85 * vel, dec); chain(o, shaper(v, SOFT), g, v.out);
      const b = osc(v, 'sine', f * 1.52, at, at + .5), bg = gain(v); perc(bg.gain, at, .2 * vel, .4); chain(b, bg, v.out);
      const n = noise(v, WHITE, at, at + .2), ng = gain(v); perc(ng.gain, at, .4 * vel, .12, .001); chain(n, filt(v, 'lowpass', 800), ng, v.out);
    };
    E.tom = (at, vel, f) => E.taiko(at, vel * .6, f, .45);
    // 心跳：「咚—咚」兩下次低頻
    E.heart = (at, vel = 1) => {
      const v = voice('mus', .12);
      for (const [dt, k] of [[0, 1], [.19, .62]]) {
        const t = at + dt, o = osc(v, 'sine', 72, t, t + .5); glide(o.frequency, t, 72, 38, .14);
        const g = gain(v); perc(g.gain, t, .62 * vel * k, .32, .006); chain(o, shaper(v, MID), g, v.out);
        const n = noise(v, BROWN, t, t + .3), ng = gain(v); perc(ng.gain, t, .4 * vel * k, .2, .004); chain(n, filt(v, 'lowpass', 180), ng, v.out);
      }
    };
    E.bass = (at, midi, dur, vel = 1) => {
      const f = mtof(midi), v = voice('mus', .05);
      const lp = filt(v, 'lowpass', 160, 6);
      lp.frequency.setValueAtTime(160, at); lp.frequency.exponentialRampToValueAtTime(300 + 1400 * vel, at + .012); lp.frequency.exponentialRampToValueAtTime(220, at + dur + .05);
      const g = gain(v); perc(g.gain, at, .34 * vel, dur + .08, .004);
      chain(lp, shaper(v, SOFT), g, v.out);
      osc(v, 'sawtooth', f, at, at + dur + .15).connect(lp);
      osc(v, 'sawtooth', f, at, at + dur + .15, 8).connect(lp);
      const q = osc(v, 'square', f / 2, at, at + dur + .15), qg = gain(v, .3); chain(q, qg, lp);
    };
    E.pad = (at, midis, dur, level = .05, cutoff = 1200) => {
      const v = voice('mus', .45);
      const lp = filt(v, 'lowpass', cutoff, .6); lfo(v, 'sine', .25, cutoff * .3, lp.frequency, at, at + dur + 1.1);
      const g = gain(v); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(level, at + Math.min(.6, dur * .3)); g.gain.setValueAtTime(level, at + dur); g.gain.linearRampToValueAtTime(0, at + dur + .9);
      chain(lp, g, v.out);
      const k = 1 / Math.sqrt(midis.length);
      for (const m of midis) for (const d of [-9, 9]) { const o = osc(v, 'sawtooth', mtof(m), at, at + dur + 1, d), og = gain(v, k); chain(o, og, lp); }
    };
    // 「braam」：低音域的五度疊鋸齒，濾波器快速打開再慢慢關，像巨大的銅管
    E.braam = (at, root, dur, level = .45, dark = false) => {
      const v = voice('mus', .45), f = mtof(root);
      const lp = filt(v, 'lowpass', 110, 2.5); lp.frequency.setValueAtTime(110, at); lp.frequency.exponentialRampToValueAtTime(dark ? 900 : 2400, at + .12); lp.frequency.exponentialRampToValueAtTime(320, at + dur);
      const g = gain(v); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(level, at + .02); g.gain.setValueAtTime(level, at + dur * .3); g.gain.exponentialRampToValueAtTime(1e-4, at + dur);
      const pre = gain(v, .35); chain(pre, lp, shaper(v, MID), g, v.out);
      for (const m of [1, 1.5, 2, 3]) for (const d of [-12, 12]) osc(v, 'sawtooth', f * m, at, at + dur + .05, d).connect(pre);
      const s = osc(v, 'sine', f, at, at + dur + .05), sg = gain(v); perc(sg.gain, at, .5 * level / .45, dur, .01); chain(s, sg, v.out);
    };
    E.riser = (at, dur, level = .2) => {
      const v = voice('mus', .4);
      const n = noise(v, WHITE, at, at + dur + .05), bp = filt(v, 'bandpass', 250, 2.5); glide(bp.frequency, at, 250, 7000, dur);
      const g = gain(v); g.gain.setValueAtTime(1e-4, at); g.gain.exponentialRampToValueAtTime(level, at + dur); g.gain.linearRampToValueAtTime(0, at + dur + .03);
      chain(n, bp, g, v.out);
      const lp = filt(v, 'lowpass', 3000), sg = gain(v); sg.gain.setValueAtTime(0, at); sg.gain.linearRampToValueAtTime(level * .5, at + dur); sg.gain.linearRampToValueAtTime(0, at + dur + .03);
      chain(lp, sg, v.out);
      for (const [m, d] of [[1, -7], [1, 7], [1.5, 0]]) { const o = osc(v, 'sawtooth', 146.8 * m, at, at + dur + .05, d); glide(o.frequency, at, 146.8 * m, 587 * m, dur); o.connect(lp); }
    };
    // 反向鈸：越來越大、越來越亮，在終點一刀切掉
    E.swell = (at, dur, level = .3) => {
      const v = voice('mus', .3);
      const n = noise(v, WHITE, at, at + dur + .05), lp = filt(v, 'lowpass', 1500); glide(lp.frequency, at, 1500, 12000, dur);
      const g = gain(v); g.gain.setValueAtTime(1e-3, at); g.gain.exponentialRampToValueAtTime(level, at + dur); g.gain.linearRampToValueAtTime(0, at + dur + .03);
      chain(n, filt(v, 'highpass', 1800), lp, g, v.out);
    };
    // FM 鐘聲（調變比 3.5 → 不和諧泛音，聽起來像金屬鐘）
    E.bell = (at, midi, vel = .5, dec = 3) => {
      const v = voice('mus', .6), f = mtof(midi);
      const c = osc(v, 'sine', f, at, at + dec + .1), m = osc(v, 'sine', f * 3.5, at, at + dec + .1);
      const mg = gain(v); mg.gain.setValueAtTime(f * 2.5 * vel, at); mg.gain.exponentialRampToValueAtTime(f * .05, at + dec * .5);
      chain(m, mg); mg.connect(c.frequency);
      const g = gain(v); perc(g.gain, at, .12 * vel, dec, .002); chain(c, g, v.out);
    };
    E.pluck = (at, midi, vel = 1) => {
      const v = voice('mus', .25), f = mtof(midi);
      const lp = filt(v, 'lowpass', 4500, 4); lp.frequency.setValueAtTime(4500, at); lp.frequency.exponentialRampToValueAtTime(700, at + .18);
      const g = gain(v); perc(g.gain, at, .07 * vel, .28, .002); chain(lp, g, v.out);
      osc(v, 'sawtooth', f, at, at + .35).connect(lp); osc(v, 'sawtooth', f, at, at + .35, 7).connect(lp);
    };
    // 藍方領域的琶音：純淨的正弦＋八度，長混響
    E.glint = (at, midi, vel = .5) => {
      const v = voice('mus', .7, rnd(-.5, .5)), f = mtof(midi);
      const g = gain(v); perc(g.gain, at, .07 * vel, .9, .004); chain(g, v.out);
      osc(v, 'sine', f, at, at + 1).connect(g);
      const o2 = osc(v, 'sine', f * 2.002, at, at + 1), g2 = gain(v, .3); chain(o2, g2, g);
    };
    // 紅方領域的低音脈衝：兩個差一點的鋸齒，重失真後低通
    E.grind = (at, midi, vel = .8) => {
      const v = voice('mus', .1), f = mtof(midi);
      const lp = filt(v, 'lowpass', 650, 3), g = gain(v); perc(g.gain, at, .19 * vel, .26, .004);
      const pre = gain(v, .6); chain(pre, shaper(v, HARD), lp, g, v.out);
      osc(v, 'sawtooth', f, at, at + .35).connect(pre); osc(v, 'sawtooth', f * 1.012, at, at + .35).connect(pre);
    };
    // 遠方的鑼：不和諧分音，各自衰減
    E.gong = (at, midi, vel = .6) => {
      const v = voice('mus', .55), f = mtof(midi);
      [[1, 1, 5], [1.47, .6, 3.5], [2.09, .45, 3], [2.56, .3, 2.2], [3.37, .2, 1.6], [4.18, .12, 1.2]].forEach(([r, a, d]) => {
        const o = osc(v, 'sine', f * r, at, at + d + .1), g = gain(v); perc(g.gain, at, .1 * vel * a, d, .012); chain(o, g, v.out);
      });
      const n = noise(v, BROWN, at, at + .3), ng = gain(v); perc(ng.gain, at, .3 * vel, .2, .003); chain(n, filt(v, 'lowpass', 400), ng, v.out);
    };
    // 次低頻下墜
    E.drop = at => {
      const v = voice('mus', .3);
      const o = osc(v, 'sine', 80, at, at + 2.4); glide(o.frequency, at, 80, 26, 1.8);
      const g = gain(v); perc(g.gain, at, .6, 2.2, .01); chain(o, shaper(v, MID), g, v.out);
      const n = noise(v, BROWN, at, at + 2.2), ng = gain(v); perc(ng.gain, at, .3, 2, .02); chain(n, filt(v, 'lowpass', 120), ng, v.out);
    };

    /* ---------- 持續層（配樂的底） ---------- */
    const layerHandle = (v, rel) => ({ release: (t, r) => release(v, t, (r ?? rel) / 3, (r ?? rel) * 1.5 + .1) });
    E.layer = {
      // 開場的低沉嗡鳴：D1、A1、D2 的鋸齒，很暗的低通慢慢呼吸
      drone(at, life = 120){
        const v = voice('layer', .35), S = at + life;
        const lp = filt(v, 'lowpass', 230, 1.5); lfo(v, 'sine', .07, 110, lp.frequency, at, S);
        const g = gain(v); swellTo(g.gain, at, .1, 2.5); chain(lp, shaper(v, SOFT), g, v.out);
        for (const m of [26, 33, 38]) for (const d of [-6, 6]) osc(v, 'sawtooth', mtof(m), at, S, d).connect(lp);
        const s = osc(v, 'sine', mtof(26), at, S), sg = gain(v, .5); chain(s, sg, g);
        return layerHandle(v, 2);
      },
      // 高樓間的風
      wind(at, life = 120){
        const v = voice('layer', .2, 0), S = at + life, n = noise(v, WHITE, at, S);
        const a = filt(v, 'bandpass', 500, 1.2), b = filt(v, 'bandpass', 1300, 2);
        lfo(v, 'sine', .11, 300, a.frequency, at, S); lfo(v, 'sine', .17, 600, b.frequency, at, S); lfo(v, 'sine', .05, .5, v.pan.pan, at, S);
        const g = gain(v); swellTo(g.gain, at, .04, 2); n.connect(a); n.connect(b); a.connect(g); b.connect(g); g.connect(v.out);
        return layerHandle(v, 2);
      },
      // 第三回合的張力：D、A、E♭ 的半音摩擦，低通 13 秒慢慢打開
      tension(at, life = 120){
        const v = voice('layer', .35), S = at + life;
        const lp = filt(v, 'lowpass', 380, 2); lp.frequency.setValueAtTime(380, at); lp.frequency.linearRampToValueAtTime(1500, at + 13);
        const trem = gain(v, .75); lfo(v, 'sine', .5, .25, trem.gain, at, S);
        const g = gain(v); swellTo(g.gain, at, .13, 1.2); chain(lp, trem, g, v.out);
        for (const m of [38, 45, 51]) for (const d of [-7, 7]) osc(v, 'sawtooth', mtof(m), at, S, d).connect(lp);
        const s = osc(v, 'sine', mtof(26), at, S), sg = gain(v, .45); chain(s, sg, g);
        return layerHandle(v, 1.5);
      },
      // 藍方領域：A 利底亞（升四級）的高音正弦和弦，緩慢的音高顫動，空靈
      blueDom(at, life = 120){
        const v = voice('layer', .75, .25), S = at + life;
        const hp = filt(v, 'highpass', 300), g = gain(v); swellTo(g.gain, at, .09, 1.5); chain(hp, g, v.out);
        const vib = gain(v, 7); lfo(v, 'sine', .3, 1, vib.gain, at, S);
        [69, 73, 75, 80, 88].forEach((m, i) => { for (const d of [-4, 4]) { const o = osc(v, i % 2 ? 'triangle' : 'sine', mtof(m), at, S, d); vib.connect(o.detune); const og = gain(v, .3); chain(o, og, hp); } });
        const air = noise(v, WHITE, at, S), ag = gain(v, .012); chain(air, filt(v, 'highpass', 8000), ag, v.out);
        return layerHandle(v, .3);
      },
      // 紅方領域：D、A♭（三全音）、E♭（小二度）的鋸齒，重失真，濾波器 5.5Hz 低吼
      redDom(at, life = 120){
        const v = voice('layer', .3, -.25), S = at + life;
        const lp = filt(v, 'lowpass', 420, 4); lfo(v, 'sine', 5.5, 250, lp.frequency, at, S);
        const pre = gain(v, .5), g = gain(v); swellTo(g.gain, at, .15, 1); chain(pre, shaper(v, HARD), lp, g, v.out);
        for (const m of [26, 32, 39]) for (const d of [-10, 10]) osc(v, 'sawtooth', mtof(m), at, S, d).connect(pre);
        const s = osc(v, 'sine', mtof(26), at, S), sg = gain(v, .25); chain(s, sg, v.out);
        return layerHandle(v, .3);
      },
      // 自由模式的底：很輕的 D1/A1 低鳴＋風，循環不停（壽命 4 小時，結束時一定會被 stopAll 收掉）
      sbBed(at, life = 4 * 3600){
        const v = voice('layer', .4, 0), S = at + life;
        const lp = filt(v, 'lowpass', 200, 1.2); lfo(v, 'sine', .05, 90, lp.frequency, at, S);
        const g = gain(v); swellTo(g.gain, at, .055, 3); chain(lp, shaper(v, SOFT), g, v.out);
        for (const m of [26, 33]) for (const d of [-6, 6]) osc(v, 'sawtooth', mtof(m), at, S, d).connect(lp);
        const w = noise(v, WHITE, at, S), wb = filt(v, 'bandpass', 600, 1.4), wg = gain(v); lfo(v, 'sine', .09, 350, wb.frequency, at, S); lfo(v, 'sine', .04, .6, v.pan.pan, at, S);
        swellTo(wg.gain, at, .02, 3); chain(w, wb, wg, v.out);
        return layerHandle(v, 1.5);
      },
      // 復原：D 大調加九的溫和和弦
      restore(at){
        const v = voice('layer', .55), S = at + 30;
        const lp = filt(v, 'lowpass', 1500, .5), g = gain(v); swellTo(g.gain, at, .11, 1.4); chain(lp, g, v.out);
        [50, 54, 57, 64, 66].forEach((m, i) => { for (const d of [-5, 5]) { const o = osc(v, i % 2 ? 'sawtooth' : 'triangle', mtof(m), at, S, d), og = gain(v, i % 2 ? .25 : .5); chain(o, og, lp); } });
        const s = osc(v, 'sine', mtof(38), at, S), sg = gain(v, .5); chain(s, sg, g);
        return layerHandle(v, .6);
      }
    };

    /* ======================= 音效 ======================= */
    const SAFE = (at, dur) => at + dur * 3.5 + 3;     // 持續型音效的保險停止時間（正常會先被 release）

    // 現身：地面爆出的低頻轟＋上升（藍方空靈、紅方粗糙）
    E.appear = (at, side) => {
      const blue = side === 'blue', v = voice('sfx', .4, blue ? .25 : -.25);
      const o = osc(v, 'sine', 90, at, at + 2); glide(o.frequency, at, 90, 30, .8);
      const g = gain(v); perc(g.gain, at, .9, 1.6, .004); chain(o, shaper(v, MID), g, v.out);
      const r = noise(v, BROWN, at, at + 2.4), rg = gain(v); perc(rg.gain, at, .7, 2.1, .02); chain(r, filt(v, 'lowpass', 240), rg, v.out);
      const d = noise(v, WHITE, at, at + .5), dg = gain(v); perc(dg.gain, at, .3, .35, .002); chain(d, filt(v, 'bandpass', 900, .8), dg, v.out);
      if (blue) {
        [1, 1.5, 2.01].forEach(m => {
          const u = osc(v, 'triangle', 180 * m, at + .05, at + 1.9); glide(u.frequency, at + .05, 180 * m, 1300 * m, 1.3);
          const ug = gain(v); ug.gain.setValueAtTime(0, at); ug.gain.linearRampToValueAtTime(.1 / m, at + .9); ug.gain.exponentialRampToValueAtTime(1e-4, at + 1.85); chain(u, ug, v.out);
        });
        const a = noise(v, WHITE, at, at + 1.8), f = filt(v, 'bandpass', 1200, 4); glide(f.frequency, at, 1200, 7500, 1.4);
        const ag = gain(v); ag.gain.setValueAtTime(0, at); ag.gain.linearRampToValueAtTime(.18, at + 1.1); ag.gain.exponentialRampToValueAtTime(1e-4, at + 1.75); chain(a, f, ag, v.out);
      } else {
        const lp = filt(v, 'lowpass', 500, 3); glide(lp.frequency, at, 500, 3200, 1.1);
        const sg = gain(v); sg.gain.setValueAtTime(0, at); sg.gain.linearRampToValueAtTime(.15, at + .8); sg.gain.exponentialRampToValueAtTime(1e-4, at + 1.6);
        const pre = gain(v, .6); chain(pre, shaper(v, HARD), lp, sg, v.out);
        for (const dt of [0, 9]) { const u = osc(v, 'sawtooth', 55, at + .05, at + 1.7, dt); glide(u.frequency, at + .05, 55, 220, 1.1); u.connect(pre); }
        const c = noise(v, CRACKLE, at + .1, at + 1.7), cg = gain(v); perc(cg.gain, at + .1, .5, 1.4, .2); chain(c, filt(v, 'highpass', 2000), cg, v.out);
      }
    };

    // 屏障：玻璃般的不和諧分音（每個分音兩個差一點的正弦→拍頻閃爍），敲擊後留下帶顫音的嗡聲
    E.barrier = (at, dur) => {
      const v = voice('sfx', .55, .2), S = SAFE(at, dur), f0 = 587.3;
      const hum = gain(v); hum.gain.setValueAtTime(0, at); hum.gain.linearRampToValueAtTime(.4, at + .01); hum.gain.setTargetAtTime(.11, at + .05, .35);
      const trem = gain(v, .75); lfo(v, 'sine', 5.5, .25, trem.gain, at, S);
      chain(trem, hum, v.out);
      [[1, .5], [2.76, .3], [5.4, .16], [8.93, .07]].forEach(([r, a], i) => {
        for (const s of [-1, 1]) { const o = osc(v, 'sine', f0 * r + s * (.8 + i * .6), at, S), g = gain(v, a * .5); chain(o, g, trem); }
      });
      const n = noise(v, WHITE, at, at + .2), ng = gain(v); perc(ng.gain, at, .5, .07, .001); chain(n, filt(v, 'highpass', 3500), ng, v.out);
      const lo = osc(v, 'sine', 98, at, S), lg = gain(v); swellTo(lg.gain, at, .12, .3); chain(lo, shaper(v, SOFT), lg, v.out);
      return { release: t => release(v, t, .3, 1.6) };
    };

    // 破空：帶通噪音 1.2k→9.5k→2.6k 快速掃頻，左右甩過去
    function swish(v, at, len, peak){
      const n = noise(v, WHITE, at, at + len + .1), bp = filt(v, 'bandpass', 1200, 3.5);
      bp.frequency.setValueAtTime(1200, at); bp.frequency.exponentialRampToValueAtTime(9500, at + len * .45); bp.frequency.exponentialRampToValueAtTime(2600, at + len);
      const g = gain(v); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(peak, at + .012); g.gain.exponentialRampToValueAtTime(1e-4, at + len);
      chain(n, bp, g, v.out);
      const h = noise(v, WHITE, at, at + len + .05), hg = gain(v); perc(hg.gain, at, peak * .4, len * .6, .004); chain(h, filt(v, 'highpass', 6000), hg, v.out);
      const b = noise(v, WHITE, at, at + .3), bg = gain(v); perc(bg.gain, at, peak * .5, .16, .01); chain(b, filt(v, 'lowpass', 700), bg, v.out);
      const s = Math.random() < .5 ? -1 : 1; v.pan.pan.setValueAtTime(-.7 * s, at); v.pan.pan.linearRampToValueAtTime(.7 * s, at + len);
    }
    E.slash = (at, blocked) => {
      const v = voice('sfx', blocked ? .5 : .35, 0);
      if (!blocked) {
        swish(v, at, .34, .75);
        // 刀刃的「鏘—」：幾個不成諧和的高頻正弦
        [2637, 3951, 5521].forEach((f, i) => { const o = osc(v, 'sine', f * rnd(.98, 1.02), at + .08, at + .7), g = gain(v); perc(g.gain, at + .08, .05 - i * .012, .5, .004); chain(o, g, v.out); });
        const o = osc(v, 'sine', 140, at, at + .45); glide(o.frequency, at, 140, 55, .25); const g = gain(v); perc(g.gain, at + .02, .35, .3, .02); chain(o, g, v.out);
        return;
      }
      // 被屏障擋下：短破空 → 鏗鏘（金屬分音）＋ 玻璃共鳴 ＋ 悶擊
      swish(v, at, .17, .55);
      const t = at + .1;
      const n = noise(v, WHITE, t, t + .1), ng = gain(v); perc(ng.gain, t, .7, .03, .0005); chain(n, filt(v, 'bandpass', 3000, .5), ng, v.out);
      [[523, .25, 1.4], [1187, .2, 1.1], [1734, .16, .9], [2391, .12, .7], [3125, .09, .5], [4278, .06, .4]].forEach(([f, a, d]) => {
        const o = osc(v, 'sine', f * rnd(.99, 1.01), t, t + d + .05), g = gain(v); perc(g.gain, t, a, d, .001); chain(o, g, v.out);
      });
      [1, 2.76, 5.4].forEach((r, i) => { for (const s of [-1, 1]) { const o = osc(v, 'sine', 587.3 * r + s * 2, t, t + 1.9), g = gain(v); perc(g.gain, t, .07 / (i + 1), 1.8, .002); chain(o, g, v.out); } });
      const th = osc(v, 'sine', 110, t, t + .35); glide(th.frequency, t, 110, 55, .2); const tg = gain(v); perc(tg.gain, t, .4, .25, .002); chain(th, shaper(v, SOFT), tg, v.out);
    };

    // 切開建築：方波切碎的帶通噪音（嘶啦撕裂）＋混凝土碎裂＋碎片散落＋結構呻吟
    E.cutFx = at => {
      const v = voice('sfx', .35, rnd(-.3, .3));
      const n = noise(v, WHITE, at, at + 1), bp = filt(v, 'bandpass', 500, 1.3); glide(bp.frequency, at, 500, 2800, .6);
      const am = gain(v, .5), l = lfo(v, 'square', 24, .5, am.gain, at, at + 1); glide(l.frequency, at, 24, 70, .7);
      const g = gain(v); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(.55, at + .03); g.gain.setValueAtTime(.55, at + .4); g.gain.exponentialRampToValueAtTime(1e-4, at + .95);
      chain(n, bp, am, g, v.out);
      const c = noise(v, BROWN, at + .04, at + 1.3), cg = gain(v); perc(cg.gain, at + .04, .6, 1.1, .006); chain(c, filt(v, 'lowpass', 1500), shaper(v, HARD), cg, v.out);
      const d = noise(v, DEBRIS, at + .12, at + 2, 1, false), dg = gain(v, .55); chain(d, filt(v, 'highpass', 1200), dg, v.out);
      const o = osc(v, 'sawtooth', 62, at + .05, at + 1.8); glide(o.frequency, at + .05, 62, 36, 1.5);
      const og = gain(v); og.gain.setValueAtTime(0, at); og.gain.linearRampToValueAtTime(.3, at + .15); og.gain.exponentialRampToValueAtTime(1e-4, at + 1.7); chain(o, filt(v, 'lowpass', 280, 2), og, v.out);
    };

    // 火焰箭：棕噪音帶通往上推（呼嘯）、17Hz 搖曳、火星噼啪、低沉都卜勒
    E.fire = (at, dur) => {
      const v = voice('sfx', .3, -.4), end = at + dur;
      const fl = gain(v, .75); lfo(v, 'sine', 17, .25, fl.gain, at, end + .5);
      const g = gain(v); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(1.1, at + dur * .7); g.gain.linearRampToValueAtTime(1.25, end); g.gain.exponentialRampToValueAtTime(1e-4, end + .4);
      chain(fl, g, v.out);
      const r = noise(v, BROWN, at, end + .5), bp = filt(v, 'bandpass', 420, .8); glide(bp.frequency, at, 420, 1500, dur); chain(r, bp, fl);
      const w = noise(v, WHITE, at, end + .5), wb = filt(v, 'bandpass', 2400, 1.2); glide(wb.frequency, at, 2400, 4200, dur); const wg = gain(v, .25); chain(w, wb, wg, fl);
      const c = noise(v, CRACKLE, at, end + .4), cg = gain(v); cg.gain.setValueAtTime(0, at); cg.gain.linearRampToValueAtTime(.5, at + .1); cg.gain.exponentialRampToValueAtTime(1e-4, end + .35); chain(c, filt(v, 'highpass', 1800), cg, v.out);
      const o = osc(v, 'sawtooth', 190, at, end + .35); glide(o.frequency, at, 190, 85, dur + .2); const og = gain(v); perc(og.gain, at, .1, dur * .5 + .25, dur * .5); chain(o, filt(v, 'lowpass', 700), og, v.out);
      v.pan.pan.linearRampToValueAtTime(.4, end);
    };

    // 命中：短而硬的身體撞擊
    E.impact = (at, pw) => {
      const v = voice('sfx', .25, 0), k = .5 + .5 * pw;
      const o = osc(v, 'sine', 140, at, at + .8); glide(o.frequency, at, 140, 42, .25); const g = gain(v); perc(g.gain, at, .9 * k, .6, .002); chain(o, shaper(v, HARD), g, v.out);
      const n = noise(v, WHITE, at, at + .3), ng = gain(v); perc(ng.gain, at, .55 * k, .2, .001); chain(n, filt(v, 'lowpass', 2200), ng, v.out);
      const c = noise(v, WHITE, at, at + .1), cg = gain(v); perc(cg.gain, at, .3 * k, .05, .0005); chain(c, filt(v, 'highpass', 1800), cg, v.out);
      const b = noise(v, BROWN, at, at + 1), bg = gain(v); perc(bg.gain, at, .4 * k, .9, .005); chain(b, filt(v, 'lowpass', 300), bg, v.out);
    };

    // 衝擊波：次低頻下墜＋低通一路關上的「轟—」＋大量混響尾巴
    E.shockwave = (at, pw) => {
      const v = voice('sfx', .75, 0), k = .45 + .55 * pw;
      if (pw >= .8) E.duckMus(at, .5, .9);
      const o = osc(v, 'sine', 58, at, at + 2.3); glide(o.frequency, at, 58, 24, 1.4); const g = gain(v); perc(g.gain, at, .8 * k, 2.1, .01); chain(o, shaper(v, MID), g, v.out);
      const b = noise(v, BROWN, at, at + 2.5), lp = filt(v, 'lowpass', 1600); glide(lp.frequency, at, 1600, 110, 1.6); const bg = gain(v); perc(bg.gain, at, .75 * k, 2.3, .02); chain(b, lp, bg, v.out);
      const a = noise(v, WHITE, at, at + 1.6), bp = filt(v, 'bandpass', 1400, .6); glide(bp.frequency, at, 1400, 300, 1.3); const ag = gain(v); perc(ag.gain, at, .25 * k, 1.4, .05); chain(a, bp, ag, v.out);
    };

    // 近身互擊：全頻敲擊＋金屬分音＋環形調變的刺耳泛音＋火花噼啪
    E.clash = (at, pw) => {
      const v = voice('sfx', .4, rnd(-.3, .3)), k = .5 + .5 * pw;
      const n = noise(v, WHITE, at, at + .05), ng = gain(v); perc(ng.gain, at, .8 * k, .012, .0005); chain(n, ng, v.out);
      const m = noise(v, WHITE, at, at + .1), mg = gain(v); perc(mg.gain, at, .5 * k, .05, .0005); chain(m, filt(v, 'bandpass', 2500, 1), mg, v.out);
      [[312, .22, 1], [731, .18, .8], [1093, .14, .7], [1588, .12, .55], [2214, .09, .45], [2950, .07, .35], [3870, .05, .3]].forEach(([f, a, d], i) => {
        const o = osc(v, i < 2 ? 'triangle' : 'sine', f * rnd(.99, 1.01), at, at + d + .05), g = gain(v); perc(g.gain, at, a * k, d, .0008); chain(o, g, v.out);
      });
      const car = osc(v, 'sine', 1430, at, at + .6), rm = gain(v, 0), mod = osc(v, 'sine', 287, at, at + .6); mod.connect(rm.gain);
      const rg = gain(v); perc(rg.gain, at, .25 * k, .5, .001); chain(car, rm, rg, v.out);
      const th = osc(v, 'sine', 180, at, at + .45); glide(th.frequency, at, 180, 55, .15); const tg = gain(v); perc(tg.gain, at, .7 * k, .3, .002); chain(th, shaper(v, MID), tg, v.out);
      const s = noise(v, CRACKLE, at + .01, at + 1, 1.6), sg = gain(v); perc(sg.gain, at + .01, .6 * k, .8, .005); chain(s, filt(v, 'highpass', 3500), sg, v.out);
    };

    // 吸引：反向漩渦。窄帶通噪音被越來越快的 LFO 攪動、音量指數上升、聲像繞圈、低頻往下沉
    E.pull = (at, dur) => {
      const v = voice('sfx', .35, 0), S = SAFE(at, dur), end = at + dur;
      const g = gain(v); g.gain.setValueAtTime(.02, at); g.gain.exponentialRampToValueAtTime(.5, end); chain(g, v.out);
      const n = noise(v, WHITE, at, S), bp = filt(v, 'bandpass', 700, 6); const l1 = lfo(v, 'sine', .7, 500, bp.frequency, at, S); glide(l1.frequency, at, .7, 7, dur);
      const n2 = noise(v, WHITE, at, S), bp2 = filt(v, 'bandpass', 2400, 4); const l2 = lfo(v, 'sine', 1.1, 1200, bp2.frequency, at, S); glide(l2.frequency, at, 1.1, 9, dur);
      const g2 = gain(v, .5); chain(n, bp, g); chain(n2, bp2, g2, g);
      const o = osc(v, 'sine', 90, at, S); glide(o.frequency, at, 90, 36, dur); const og = gain(v, .9); chain(o, shaper(v, SOFT), og, g);
      const sw = osc(v, 'sawtooth', 220, at, S); glide(sw.frequency, at, 220, 70, dur); const swg = gain(v, .12); chain(sw, filt(v, 'lowpass', 600), swg, g);
      const pl = lfo(v, 'sine', .5, .8, v.pan.pan, at, S); glide(pl.frequency, at, .5, 3, dur);
      return { release: t => release(v, t, .03, .3) };
    };

    // 斥力：一次爆開。低通 7k→180 的爆炸噪音、次低頻、左右兩道往外的呼嘯
    E.push = (at, pw) => {
      const v = voice('sfx', .6, 0), k = .5 + .5 * pw;
      E.duckMus(at, .6, 1);
      const n = noise(v, WHITE, at, at + 1.5), lp = filt(v, 'lowpass', 7000); glide(lp.frequency, at, 7000, 180, .9);
      const g = gain(v); perc(g.gain, at, .9 * k, 1.3, .003); chain(n, lp, shaper(v, HARD), g, v.out);
      const o = osc(v, 'sine', 75, at, at + 2.2); glide(o.frequency, at, 75, 26, .9); const og = gain(v); perc(og.gain, at, .95 * k, 2, .005); chain(o, shaper(v, SOFT), og, v.out);
      for (const p of [-.9, .9]) {
        const w = noise(v, WHITE, at, at + 1.1), hp = filt(v, 'highpass', 3000); glide(hp.frequency, at, 3000, 400, .8);
        const pan = ctx.createStereoPanner(); pan.pan.value = p; v.nodes.push(pan);
        const wg = gain(v); perc(wg.gain, at, .35 * k, .9, .01); chain(w, hp, wg, pan, v.out);
      }
      const c = noise(v, WHITE, at, at + .1), cg = gain(v); perc(cg.gain, at, .6 * k, .04, .0005); chain(c, filt(v, 'highpass', 2000), cg, v.out);
    };

    // 蓄力：三個鋸齒指數上升三個八度，濾波器 Q 越拉越高、顫音越來越快 → 越來越緊
    E.charge = (at, dur) => {
      const v = voice('sfx', .3, 0), S = SAFE(at, dur), end = at + dur;
      const g = gain(v); g.gain.setValueAtTime(.03, at); g.gain.exponentialRampToValueAtTime(.36, end); chain(g, v.out);
      const lp = filt(v, 'lowpass', 400, 2); glide(lp.frequency, at, 400, 6000, dur); lp.Q.setValueAtTime(2, at); lp.Q.linearRampToValueAtTime(14, end);
      const trem = gain(v, .55); const tl = lfo(v, 'sine', 4, .45, trem.gain, at, S); glide(tl.frequency, at, 4, 30, dur);
      chain(lp, trem, g);
      for (const [f, d] of [[110, -6], [165, 6], [220, 0]]) { const o = osc(v, 'sawtooth', f, at, S, d); glide(o.frequency, at, f, f * 8, dur); const og = gain(v, .5); chain(o, og, lp); }
      const h = noise(v, WHITE, at, S), hb = filt(v, 'bandpass', 800, 2); glide(hb.frequency, at, 800, 9000, dur); const hg = gain(v); hg.gain.setValueAtTime(.03, at); hg.gain.exponentialRampToValueAtTime(.5, end); chain(h, hb, hg, g);
      const c = noise(v, CRACKLE, at, S), cg = gain(v); cg.gain.setValueAtTime(.1, at); cg.gain.exponentialRampToValueAtTime(1.1, end); c.playbackRate.setValueAtTime(1, at); c.playbackRate.linearRampToValueAtTime(2.2, end); chain(c, filt(v, 'highpass', 4000), cg, g);
      const s = osc(v, 'sine', 55, at, S), sg = gain(v); sg.gain.setValueAtTime(0, at); sg.gain.linearRampToValueAtTime(1, end); chain(s, shaper(v, SOFT), sg, g);
      return { release: t => release(v, t, .02, .2) };
    };

    // 光束：點火爆擊 → D 的次低頻＋重失真鋸齒和弦（6.5Hz 搖擺的低通）＋棕噪音能量呼嘯＋23Hz 顫動的嘶嘶＋電弧
    E.beam = (at, dur) => {
      const v = voice('sfx', .4, 0), S = SAFE(at, dur);
      E.duckMus(at, .6, .8);
      const b = osc(v, 'sine', 95, at, at + 1.6); glide(b.frequency, at, 95, 30, .9); const bg = gain(v); perc(bg.gain, at, .9, 1.3, .003); chain(b, shaper(v, MID), bg, v.out);
      const bn = noise(v, WHITE, at, at + .9), bf = filt(v, 'lowpass', 4000); glide(bf.frequency, at, 4000, 200, .7); const bng = gain(v); perc(bng.gain, at, .6, .8, .002); chain(bn, bf, bng, v.out);
      const core = gain(v); swellTo(core.gain, at, .4, .08);
      const lp = filt(v, 'lowpass', 1600, 4); lfo(v, 'sine', 6.5, 650, lp.frequency, at, S);
      const pre = gain(v, .5); chain(pre, shaper(v, HARD), lp, core, v.out);
      for (const [f, d] of [[73.42, -8], [73.42, 8], [110, 5], [146.8, -5], [220, 3]]) osc(v, 'sawtooth', f, at, S, d).connect(pre);
      const sub = osc(v, 'sine', 36.71, at, S), sg = gain(v); swellTo(sg.gain, at, .5, .1); chain(sub, shaper(v, SOFT), sg, v.out);
      const r = noise(v, BROWN, at, S), rg = gain(v); swellTo(rg.gain, at, .45, .15); chain(r, filt(v, 'bandpass', 900, .6), rg, v.out);
      const z = noise(v, WHITE, at, S), zm = gain(v, .6); lfo(v, 'square', 23, .4, zm.gain, at, S); const zg = gain(v); swellTo(zg.gain, at, .14, .1); chain(z, filt(v, 'highpass', 6500), zm, zg, v.out);
      const c = noise(v, CRACKLE, at, S, 1.6), cg = gain(v, .35); chain(c, filt(v, 'bandpass', 3200, .8), cg, v.out);
      return { release: t => { release(v, t, .4, 2.2); E.powerDown(t); } };
    };
    E.powerDown = at => {
      const v = voice('sfx', .45, 0);
      const o = osc(v, 'sawtooth', 140, at, at + 1.8); glide(o.frequency, at, 140, 28, 1.4);
      const lp = filt(v, 'lowpass', 900, 3); glide(lp.frequency, at, 900, 120, 1.4);
      const g = gain(v); perc(g.gain, at, .3, 1.6, .02); chain(o, lp, shaper(v, MID), g, v.out);
    };

    // 慢動作開始：「嗚——」往下沉的時間扭曲聲；結束時一個短的回彈
    E.timeDrop = at => {
      const v = voice('sfx', .5, 0);
      const o = osc(v, 'sawtooth', 260, at, at + 1.7); glide(o.frequency, at, 260, 48, 1.1);
      const lp = filt(v, 'lowpass', 2200, 2); glide(lp.frequency, at, 2200, 250, 1.1);
      const g = gain(v); perc(g.gain, at, .22, 1.5, .02); chain(o, lp, g, v.out);
      const s = osc(v, 'sine', 90, at, at + 1.8); glide(s.frequency, at, 90, 30, 1.2); const sg = gain(v); perc(sg.gain, at, .45, 1.6, .02); chain(s, shaper(v, SOFT), sg, v.out);
    };
    E.snap = at => {
      const v = voice('sfx', .3, 0);
      const n = noise(v, WHITE, at, at + .35), bp = filt(v, 'bandpass', 400, 2); glide(bp.frequency, at, 400, 5000, .25);
      const g = gain(v); g.gain.setValueAtTime(1e-3, at); g.gain.exponentialRampToValueAtTime(.22, at + .25); g.gain.linearRampToValueAtTime(0, at + .3); chain(n, bp, g, v.out);
    };

    // 領域展開：依 kind 分成四種，每種都是「展開的一擊（一次性）」＋「持續層（hold，到 at+dur 收尾）」。
    // 四種的頻段刻意錯開：dome 在中高頻閃爍、open 在 3–10kHz 的切割聲雨、void 吃掉低頻、cage 在中低頻。
    E.domain = (at, side, kind, dur) => {
      kind = kind || (side === 'blue' ? 'dome' : 'cage');
      dur = dur || 8;
      if (kind === 'void') return E.voidFx(at, dur);
      if (kind === 'open') return E.openFx(at, dur);
      const blue = kind === 'dome', v = voice('sfx', blue ? .65 : .55, blue ? .3 : -.3);
      E.duckMus(at, .5, 1.2);
      const notes = blue ? [33, 40, 45, 49, 51, 56, 59, 64, 73] : [26, 32, 38, 39, 45];
      const lp = filt(v, 'lowpass', blue ? 250 : 120, blue ? 1 : 5);
      lp.frequency.setValueAtTime(blue ? 250 : 120, at); lp.frequency.exponentialRampToValueAtTime(blue ? 5000 : 1800, at + (blue ? 1.2 : .35)); lp.frequency.exponentialRampToValueAtTime(blue ? 1500 : 500, at + 4);
      const g = gain(v); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(.5, at + (blue ? .25 : .03)); g.gain.exponentialRampToValueAtTime(1e-4, at + 4.8);
      const pre = gain(v, 1 / Math.sqrt(notes.length * 2));
      if (blue) chain(pre, lp, g, v.out); else chain(pre, shaper(v, HARD), lp, g, v.out);
      for (const m of notes) for (const d of [-8, 8]) osc(v, 'sawtooth', mtof(m), at, at + 4.9, d).connect(pre);
      const s = osc(v, 'sine', blue ? 55 : 36.71, at, at + 4), sg = gain(v); perc(sg.gain, at, .45, 3.5, .02); chain(s, shaper(v, SOFT), sg, v.out);
      if (blue) {
        [[76, 0], [81, .08], [87, .16]].forEach(([m, dt]) => {   // 鐘聲：E5、A5、D♯6
          const f = mtof(m), t = at + dt, c = osc(v, 'sine', f, t, t + 3.2), mo = osc(v, 'sine', f * 3.5, t, t + 3.2);
          const mg = gain(v); mg.gain.setValueAtTime(f * 1.5, t); mg.gain.exponentialRampToValueAtTime(f * .03, t + 1.5); chain(mo, mg); mg.connect(c.frequency);
          const cg = gain(v); perc(cg.gain, t, .08, 3, .002); chain(c, cg, v.out);
        });
        const a = noise(v, WHITE, at, at + 1.8), ag = gain(v); perc(ag.gain, at, .22, 1.5, .01); chain(a, filt(v, 'highpass', 3000), ag, v.out);
      } else {
        const n = noise(v, WHITE, at, at + 2.3), bp = filt(v, 'bandpass', 1700, 10); lfo(v, 'sine', 40, 300, bp.frequency, at, at + 2.3);
        const ng = gain(v); perc(ng.gain, at, .5, 2, .02); chain(n, bp, ng, v.out);
        const b = noise(v, BROWN, at, at + 1.5), bg = gain(v); perc(bg.gain, at, .6, 1.2, .004); chain(b, filt(v, 'lowpass', 400), bg, v.out);
      }
      // 持續層
      const h = voice('sfx', blue ? .7 : .35, blue ? .35 : -.35, true), S = SAFE(at, dur);
      if (blue) {
        // 星空：預先算好的星點（A 利底亞音高的短正弦）循環播放＋很輕的高音和弦
        const st = noise(h, STARS, at + .3, S), sg2 = gain(h); swellTo(sg2.gain, at + .3, .55, 1.5); chain(st, sg2, h.out);
        const hp = filt(h, 'highpass', 600), pad = gain(h); swellTo(pad.gain, at + .5, .035, 2); chain(hp, pad, h.out);
        for (const m of [81, 88]) for (const d of [-5, 5]) osc(h, 'sine', mtof(m), at, S, d).connect(hp);
      } else {
        // 斬擊結界：低沉不和諧的嘶吼＋較慢、較重的斬擊循環
        const lp2 = filt(h, 'lowpass', 300, 4); lfo(h, 'sine', 4, 120, lp2.frequency, at, S);
        const pre2 = gain(h, .5), gg = gain(h); swellTo(gg.gain, at, .08, 1); chain(pre2, shaper(h, HARD), lp2, gg, h.out);
        for (const m of [26, 32]) for (const d of [-9, 9]) osc(h, 'sawtooth', mtof(m), at, S, d).connect(pre2);
        const sl = noise(h, SLICES, at + .4, S, .55), sb = filt(h, 'bandpass', 1800, .7), slg = gain(h); swellTo(slg.gain, at + .4, .3, 1.2); chain(sl, sb, slg, h.out);
      }
      return { release: t => release(h, t, .35, 1.6) };
    };

    // 開放碎域：寬廣的低音和弦衝擊（左右各一組、不同的走音）→ 非常密集的高頻切割聲雨（三層、越來越密）＋建築碎成顆粒的沙沙層
    E.openFx = (at, dur) => {
      const v = voice('sfx', .5, 0);
      E.duckMus(at, .5, 1.2);
      for (const p of [-.8, .8]) {
        const pan = ctx.createStereoPanner(); pan.pan.value = p; v.nodes.push(pan);
        const lp = filt(v, 'lowpass', 150, 1.5); lp.frequency.setValueAtTime(150, at); lp.frequency.exponentialRampToValueAtTime(2600, at + .08); lp.frequency.exponentialRampToValueAtTime(380, at + 3);
        const g = gain(v); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(.34, at + .015); g.gain.exponentialRampToValueAtTime(1e-4, at + 3.6);
        const pre = gain(v, .3); chain(pre, shaper(v, MID), lp, g, pan, v.out);
        for (const m of [26, 33, 40, 45, 50]) osc(v, 'sawtooth', mtof(m), at, at + 3.7, p * 11).connect(pre);   // D1 A1 E2 A2 D3：開放的五度＋九度
      }
      const s = osc(v, 'sine', 36.71, at, at + 3), sg = gain(v); perc(sg.gain, at, .6, 2.5, .005); chain(s, shaper(v, MID), sg, v.out);
      const b = noise(v, BROWN, at, at + 1.5), bg = gain(v); perc(bg.gain, at, .5, 1.2, .003); chain(b, filt(v, 'lowpass', 600), bg, v.out);
      // 持續層
      const h = voice('sfx', .3, -.2, true), S = SAFE(at, dur), end = at + dur;
      const rain = gain(h); rain.gain.setValueAtTime(0, at); rain.gain.linearRampToValueAtTime(.5, at + Math.min(1.2, dur * .2)); rain.gain.linearRampToValueAtTime(.85, end);
      const hp = filt(h, 'highpass', 2200); chain(hp, rain, h.out);
      [[0, 1], [.3, 1.13], [.6, .91]].forEach(([f, rate]) => {         // 三層切割聲，依序淡入 → 越來越密
        const t = at + .15 + dur * f, n = noise(h, SLICES, t, S, rate), g = gain(h); swellTo(g.gain, t, 1, 1.5); chain(n, g, hp);
      });
      const sand = gain(h); sand.gain.setValueAtTime(0, at); sand.gain.linearRampToValueAtTime(.2, at + 1); sand.gain.linearRampToValueAtTime(.55, end); sand.connect(h.out);
      const d = noise(h, DEBRIS, at + .2, S, 1.35); chain(d, filt(h, 'highpass', 1500), sand);
      const c = noise(h, CRACKLE, at + .2, S, .8), cg = gain(h, .8); chain(c, filt(h, 'bandpass', 2500, .8), cg, sand);
      const r = noise(h, BROWN, at, S), rg = gain(h); swellTo(rg.gain, at, .22, 1); chain(r, filt(h, 'lowpass', 180), rg, h.out);
      return { release: t => release(h, t, .25, 1.2) };
    };

    // 黑球：往內吸的反向轟（低頻往下掉、高頻被抽走）→ 低沉的重力嗡鳴＋空間撕扯的顆粒 → 結束前「咻—」塌縮接一記悶爆
    E.voidFx = (at, dur) => {
      const v = voice('sfx', .35, 0), tIn = Math.min(.8, dur * .3), hit = at + tIn;
      E.duckMus(at, .7, 1.5);
      const o = osc(v, 'sine', 140, at, hit + 1.6); glide(o.frequency, at, 140, 28, tIn);
      const og = gain(v); og.gain.setValueAtTime(1e-3, at); og.gain.exponentialRampToValueAtTime(.85, hit); og.gain.exponentialRampToValueAtTime(1e-4, hit + 1.3);
      chain(o, shaper(v, MID), og, v.out);
      const lp = filt(v, 'lowpass', 9000, 1.2); glide(lp.frequency, at, 9000, 140, tIn);       // 高頻被抽走
      const ng = gain(v); ng.gain.setValueAtTime(1e-3, at); ng.gain.exponentialRampToValueAtTime(.7, hit); ng.gain.exponentialRampToValueAtTime(1e-4, hit + .7);
      chain(lp, ng, v.out);
      noise(v, WHITE, at, hit + .8).connect(lp); const bn = noise(v, BROWN, at, hit + .8), bng = gain(v, 1.5); chain(bn, bng, lp);
      const th = osc(v, 'sine', 60, hit, hit + 1.1); glide(th.frequency, hit, 60, 30, .3); const tg = gain(v); perc(tg.gain, hit, .7, .9, .003); chain(th, shaper(v, MID), tg, v.out);
      // 持續：重力嗡鳴（次低頻＋兩個慢慢晃動音高的鋸齒）＋撕扯顆粒
      const h = voice('sfx', .3, 0, true), S = SAFE(at, dur);
      const hum = gain(h); hum.gain.setValueAtTime(0, at); hum.gain.linearRampToValueAtTime(.4, hit + .6); hum.connect(h.out);
      const hlp = filt(h, 'lowpass', 220, 3); lfo(h, 'sine', .35, 60, hlp.frequency, at, S);
      const pre = gain(h, .5); chain(pre, shaper(h, MID), hlp, hum);
      const wob = gain(h, 25); lfo(h, 'sine', .35, 1, wob.gain, at, S);
      for (const [f, d] of [[58.27, -6], [58.27, 6], [87.3, 0]]) { const s = osc(h, 'sawtooth', f, at, S, d); wob.connect(s.detune); s.connect(pre); }
      const sub = osc(h, 'sine', 29.1, at, S), subg = gain(h, .7); chain(sub, shaper(h, SOFT), subg, hum);
      const tear = gain(h); tear.gain.setValueAtTime(0, at); tear.gain.linearRampToValueAtTime(.55, hit + .8); tear.connect(h.out);
      const am = gain(h, .5); lfo(h, 'square', 9, .5, am.gain, at, S); chain(am, tear);
      const dg = noise(h, DEBRIS, at, S, .55); chain(dg, filt(h, 'bandpass', 700, 1.5), am);
      const cr = noise(h, CRACKLE, at, S, .5), crg = gain(h, .6); chain(cr, filt(h, 'lowpass', 1200), crg, tear);
      lfo(h, 'sine', .2, .3, h.pan.pan, at, S);
      E.voidCollapse(at + dur);
      return { release: t => release(h, t, .05, .4) };
    };
    // 塌縮：結束前 0.45 秒開始的反向「咻—」，在 tc 一刀切斷，接一記悶住的爆
    E.voidCollapse = tc => {
      const v = voice('sfx', .5, 0), t0 = Math.max(ctx.currentTime, tc - .45), len = Math.max(.05, tc - t0);
      const n = noise(v, WHITE, t0, tc + .05), bp = filt(v, 'bandpass', 250, 3); glide(bp.frequency, t0, 250, 7000, len);
      const g = gain(v); g.gain.setValueAtTime(1e-3, t0); g.gain.exponentialRampToValueAtTime(.6, tc); g.gain.linearRampToValueAtTime(0, tc + .02); chain(n, bp, g, v.out);
      const o = osc(v, 'sine', 70, t0, tc + .05); glide(o.frequency, t0, 70, 700, len); const og = gain(v); og.gain.setValueAtTime(1e-3, t0); og.gain.exponentialRampToValueAtTime(.15, tc); og.gain.linearRampToValueAtTime(0, tc + .02); chain(o, og, v.out);
      const b = osc(v, 'sine', 75, tc, tc + 1.6); glide(b.frequency, tc, 75, 26, .5); const bg = gain(v); perc(bg.gain, tc, .85, 1.4, .003); chain(b, shaper(v, MID), bg, v.out);
      const r = noise(v, BROWN, tc, tc + 1.4), rg = gain(v); perc(rg.gain, tc, .7, 1.2, .004); chain(r, filt(v, 'lowpass', 250), rg, v.out);
    };

    // 粉塵爆炸：吸氣 → 三段由近到遠、越來越密的連鎖引燃 → 巨大爆轟 → 翻滾的火焰轟鳴 → 長混響。
    // 每一段都交給控制器用「戰鬥時間」排程（sched(秒, fn)），段內長度再依當下 rate 拉長；
    // 每段經過一個跟著慢動作變悶的低通（E.warp 會即時更新），所以核心的 slowmo(0.35) 一來，整個爆炸一起變慢變悶。
    function dustVoice(wet, big, pan){
      const v = voice('sfx', wet, pan), w = filt(v, 'lowpass', warpCut(E.rate), .5); w.connect(v.out); v.wlp = w;
      if (big) { const b = gain(v, big); v.head.connect(b); b.connect(sfxBigIn); }
      return v;
    }
    E.dust = (p, sched) => {
      const pw = Math.max(.4, Math.min(1, p.power ?? .9)), D = p.dur || 3.2;
      sched(0, (at, r) => E.dustInhale(at, r));
      [0, 1, 2].forEach(k => sched(.15 + k * .3, (at, r) => E.dustChain(at, r, k, pw)));
      sched(1.05, (at, r) => E.dustBoom(at, r, pw));
      sched(1.15, (at, r) => E.dustRoar(at, r, pw, Math.max(2, D - .6)));
    };
    // 吸氣：0.15 秒（戰鬥時間）帶通噪音往下抽、壓力往下掉，最後一刀切成無聲
    E.dustInhale = (at, r) => {
      const v = dustVoice(.15, 0, 0), len = .15 / r;
      E.duckMus(at, .5, .3);
      const n = noise(v, WHITE, at, at + len + .05), bp = filt(v, 'bandpass', 4000, 2); glide(bp.frequency, at, 4000, 700, len);
      const g = gain(v); g.gain.setValueAtTime(1e-3, at); g.gain.exponentialRampToValueAtTime(.4, at + len); g.gain.linearRampToValueAtTime(0, at + len + .015); chain(n, bp, g, v.wlp);
      const o = osc(v, 'sine', 140, at, at + len + .05); glide(o.frequency, at, 140, 55, len);
      const og = gain(v); og.gain.setValueAtTime(1e-3, at); og.gain.exponentialRampToValueAtTime(.2, at + len); og.gain.linearRampToValueAtTime(0, at + len + .015); chain(o, og, v.wlp);
    };
    // 連鎖引燃：第 k 段（0 近 → 2 遠），每段 0.3 秒（戰鬥時間），顆數 6 → 9 → 14，段內越後面越密；越遠越寬、越小聲、混響越多
    E.dustChain = (at, r, k, pw) => {
      const len = .3 / r, n = [6, 9, 14][k], v = dustVoice(.25 + .15 * k, .15 + .15 * k);
      for (let i = 0; i < n; i++) {
        const u = Math.pow((i + Math.random() * .8) / n, .7), t = at + len * u, dist = (k + u) / 3;
        const rate = rnd(.75, 1.3) * (.55 + .45 * Math.min(1, r)), s = noise(v, PUFF, t, t + .3 / rate, rate, false);
        const g = gain(v, .55 * pw * (1 - .45 * dist) * rnd(.7, 1));
        const pan = ctx.createStereoPanner(); pan.pan.value = (Math.random() < .5 ? -1 : 1) * (.15 + .8 * dist) * rnd(.6, 1); v.nodes.push(pan);
        chain(s, g, pan, v.wlp);
      }
      const b = noise(v, BROWN, at, at + len + .2), bg = gain(v); bg.gain.setValueAtTime(.05 + .1 * k, at); bg.gain.linearRampToValueAtTime((.15 + .1 * k) * pw, at + len); bg.gain.linearRampToValueAtTime(0, at + len + .15);
      chain(b, filt(v, 'lowpass', 300), bg, v.wlp);
    };
    // 爆轟：次低頻 72→24Hz ＋ 122→42Hz 的衝擊 ＋ 左右兩道寬頻爆炸噪音（低通 10k→260Hz，重飽和）＋ 爆裂聲
    E.dustBoom = (at, r, pw) => {
      const v = dustVoice(.5, .6, 0), k = .5 + .3 * pw, st = 1 / Math.sqrt(Math.min(1, r));
      E.duckMus(at, .95, 1.4);                                  // 配樂抽掉一拍讓爆炸吃滿
      const o = osc(v, 'sine', 72, at, at + 3.2 * st); glide(o.frequency, at, 72, 24, 1.5 * st);
      const og = gain(v); perc(og.gain, at, 1 * k, 2.8 * st, .004); chain(o, shaper(v, MID), og, v.wlp);
      const q = osc(v, 'sine', 122, at, at + 1); glide(q.frequency, at, 122, 42, .25); const qg = gain(v); perc(qg.gain, at, .8 * k, .7, .002); chain(q, shaper(v, HARD), qg, v.wlp);
      for (const pp of [-.7, .7]) {
        const n = noise(v, WHITE, at, at + 2.2 * st), lp = filt(v, 'lowpass', 10000); glide(lp.frequency, at, 10000, 260, 1.3 * st);
        const g = gain(v); perc(g.gain, at, .9 * k, 1.8 * st, .003);
        const pan = ctx.createStereoPanner(); pan.pan.value = pp; v.nodes.push(pan);
        chain(n, lp, shaper(v, HARD), g, pan, v.wlp);
      }
      const c = noise(v, WHITE, at, at + .15), cg = gain(v); perc(cg.gain, at, .8 * k, .07, .0005); chain(c, filt(v, 'highpass', 1500), cg, v.wlp);
      const b = noise(v, BROWN, at, at + 2.6 * st), bg = gain(v); perc(bg.gain, at, .9 * k, 2.2 * st, .006); chain(b, filt(v, 'lowpass', 900), bg, v.wlp);
    };
    // 火焰轟鳴：左右兩道低通棕噪音，濾波器和音量各自緩慢起伏（翻滾）＋中頻火舌＋火星噼啪，長混響
    E.dustRoar = (at, r, pw, len) => {
      const v = dustVoice(.4, .7, 0), L = len / Math.sqrt(Math.min(1, r)), end = at + L + 1.2;
      const env = gain(v); env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(.6 * pw, at + .25); env.gain.linearRampToValueAtTime(.4 * pw, at + L * .6); env.gain.exponentialRampToValueAtTime(1e-4, at + L + 1); env.connect(v.wlp);
      for (const [pp, rt] of [[-.5, .6], [.5, .45]]) {
        const n = noise(v, BROWN, at, end), lp = filt(v, 'lowpass', 520, 1.2); lfo(v, 'sine', rt, 260, lp.frequency, at, end);
        const am = gain(v, .7); lfo(v, 'sine', rt * 2.3, .3, am.gain, at, end);
        const pan = ctx.createStereoPanner(); pan.pan.value = pp; v.nodes.push(pan);
        chain(n, lp, am, pan, env);
      }
      const m = noise(v, BROWN, at, end), mg = gain(v, .3); chain(m, filt(v, 'bandpass', 900, .7), mg, env);
      const c = noise(v, CRACKLE, at, end), cg = gain(v); cg.gain.setValueAtTime(0, at); cg.gain.linearRampToValueAtTime(.6 * pw, at + .3); cg.gain.exponentialRampToValueAtTime(1e-4, at + L + .6);
      chain(c, filt(v, 'highpass', 1800), cg, v.wlp);
    };

    // 領域擠壓：兩個窄帶通的摩擦聲（中心頻率被 LFO 推來推去）＋低頻顫動＋走音鋸齒的電流嗡聲＋電弧噼啪
    E.domainClash = (at, dur) => {
      const v = voice('sfx', .3, 0), S = SAFE(at, dur), end = at + dur;
      const n = noise(v, WHITE, at, S), bp = filt(v, 'bandpass', 1100, 7), bp2 = filt(v, 'bandpass', 2300, 9);
      lfo(v, 'sine', .9, 450, bp.frequency, at, S); lfo(v, 'triangle', 1.37, 700, bp2.frequency, at, S);
      const fg = gain(v); fg.gain.setValueAtTime(0, at); fg.gain.linearRampToValueAtTime(.45, at + .6); fg.gain.linearRampToValueAtTime(.8, end);
      n.connect(bp); n.connect(bp2); bp.connect(fg); bp2.connect(fg); fg.connect(v.out);
      const r = noise(v, BROWN, at, S), am = gain(v, .6); lfo(v, 'sine', 7, .4, am.gain, at, S);
      const rg = gain(v); swellTo(rg.gain, at, .45, 1); chain(r, filt(v, 'lowpass', 260), am, rg, v.out);
      const hb = filt(v, 'bandpass', 900, 2); lfo(v, 'sine', .23, 400, hb.frequency, at, S);
      const hg = gain(v); hg.gain.setValueAtTime(0, at); hg.gain.linearRampToValueAtTime(.09, at + .8); hg.gain.linearRampToValueAtTime(.16, end); chain(hb, hg, v.out);
      for (const [f, d] of [[55, 0], [110.7, 0], [165, 7]]) osc(v, 'sawtooth', f, at, S, d).connect(hb);
      const c = noise(v, CRACKLE, at, S, 1.3), cg = gain(v); cg.gain.setValueAtTime(0, at); cg.gain.linearRampToValueAtTime(.35, at + .5); cg.gain.linearRampToValueAtTime(.7, end); chain(c, filt(v, 'highpass', 2600), cg, v.out);
      lfo(v, 'sine', .31, .55, v.pan.pan, at, S);
      return { release: t => release(v, t, .08, .6) };
    };

    // 耳鳴：兩個差 37Hz 的高頻正弦＋八度下的微弱泛音（在終幕匯流排，不受抽空影響）
    E.tinnitus = at => {
      const v = voice('fin', .1);
      [[6200, .035], [6237, .025], [3100, .006]].forEach(([f, a]) => {
        const o = osc(v, 'sine', f, at, at + 3.2), g = gain(v);
        g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(a, at + .04); g.gain.setValueAtTime(a, at + 1.1); g.gain.exponentialRampToValueAtTime(1e-4, at + 3.1);
        chain(o, g, v.out);
      });
    };
    // 終幕一擊：超低頻下墜＋悶住後慢慢「聽回來」的爆炸（低通 250Hz→9kHz）＋低沉失真和弦，長混響
    E.finale = at => {
      const v = voice('fin', .7, 0);
      const lp = filt(v, 'lowpass', 250, .9); lp.frequency.setValueAtTime(250, at); lp.frequency.exponentialRampToValueAtTime(9000, at + 1.4); lp.frequency.exponentialRampToValueAtTime(900, at + 5);
      lp.connect(v.out);
      const o = osc(v, 'sine', 64, at, at + 6); glide(o.frequency, at, 64, 22, 2.6); const og = gain(v); perc(og.gain, at, 1, 5.2, .004); chain(o, shaper(v, MID), og, v.out);
      const b = noise(v, BROWN, at, at + 5.5), bg = gain(v); perc(bg.gain, at, .9, 4.5, .01); chain(b, bg, lp);
      const w = noise(v, WHITE, at, at + 1.5), wg = gain(v); perc(wg.gain, at, .6, 1.2, .002); chain(w, wg, lp);
      const cl = filt(v, 'lowpass', 140, 2); cl.frequency.setValueAtTime(140, at); cl.frequency.exponentialRampToValueAtTime(1100, at + 1.5); cl.frequency.exponentialRampToValueAtTime(220, at + 5);
      const cg = gain(v); perc(cg.gain, at, .35, 5.5, .05); const pre = gain(v, .35); chain(pre, shaper(v, MID), cl, cg, v.out);
      for (const m of [26, 33, 38]) for (const d of [-10, 10]) osc(v, 'sawtooth', mtof(m), at, at + 5.7, d).connect(pre);
    };
    // 消失：藍方化成往上飄的細碎亮點，紅方化成往下沉的餘燼
    E.vanish = (at, side) => {
      const v = voice('fin', .6, side === 'blue' ? .35 : -.35);
      if (side === 'blue') {
        for (let i = 0; i < 10; i++) {
          const t = at + i * .07 + rnd(0, .03), f = 1200 * Math.pow(1.12, i) * rnd(.98, 1.02), o = osc(v, 'sine', f, t, t + .7), g = gain(v);
          perc(g.gain, t, .1, .6, .003); chain(o, g, v.out);
        }
        const n = noise(v, WHITE, at, at + 1.4), hp = filt(v, 'highpass', 4000); glide(hp.frequency, at, 4000, 11000, 1.2); const ng = gain(v); perc(ng.gain, at, .12, 1.2, .2); chain(n, hp, ng, v.out);
      } else {
        const n = noise(v, WHITE, at, at + 1.8), bp = filt(v, 'bandpass', 2200, 2); glide(bp.frequency, at, 2200, 180, 1.4); const ng = gain(v); perc(ng.gain, at, .45, 1.6, .02); chain(n, bp, ng, v.out);
        const c = noise(v, CRACKLE, at, at + 1.5), cg = gain(v); perc(cg.gain, at, .45, 1.3, .01); chain(c, filt(v, 'lowpass', 2000), cg, v.out);
      }
    };
    // 復原：柔和的上升微光
    E.restoreFx = at => {
      const v = voice('sfx', .7, 0);
      const n = noise(v, WHITE, at, at + 2.4), bp = filt(v, 'bandpass', 3000, 3); glide(bp.frequency, at, 3000, 6000, 2.2);
      const g = gain(v); g.gain.setValueAtTime(1e-3, at); g.gain.exponentialRampToValueAtTime(.08, at + 1.2); g.gain.exponentialRampToValueAtTime(1e-4, at + 2.3); chain(n, bp, g, v.out);
      const o = osc(v, 'sine', 220, at, at + 2.5); glide(o.frequency, at, 220, 440, 1.2); const og = gain(v); og.gain.setValueAtTime(1e-3, at); og.gain.exponentialRampToValueAtTime(.06, at + 1.2); og.gain.exponentialRampToValueAtTime(1e-4, at + 2.4); chain(o, og, v.out);
    };
    return E;
  }

  /* ======================= 總譜 ======================= */
  // 追逐段的和弦（每兩小節換一次）：Dm(add9) → B♭maj7 → Gm(add9) → Asus4
  const CH = [{ b: 38, n: [50, 53, 57, 64] }, { b: 34, n: [46, 50, 53, 57] }, { b: 31, n: [43, 46, 50, 57] }, { b: 33, n: [45, 50, 52, 57] }];
  const BASS = [0, 0, 12, 0, 0, 12, 0, 0, 0, 0, 12, 0, 7, 0, 12, 7];
  const ARP = [0, 1, 2, 3, 2, 1, 3, 2];
  const BLUE = [69, 73, 75, 76, 80, 81, 83, 85];          // A 利底亞
  const REST = [74, 69, 76, 78, 81, 78, 74, 71];          // D 大調五聲

  // 拍點段落：step(e, k, at, bt, sdr)：k = 第幾個十六分音符，at = AudioContext 時間，bt = 戰鬥時間，sdr = 一格的實際秒數
  const SECTIONS = [
    { t0: 0, t1: 8, bpm: 64, step(e, k, at, bt){            // 前奏：心跳越來越重
      if (k % 4 === 0) e.heart(at, .45 + .55 * bt / 8);
    } },
    { t0: 8, t1: 18, bpm: 100, step(e, k, at){               // 試探：太鼓、低音脈衝
      const s = k % 16, bar = k >> 4;
      if (s === 0) e.taiko(at, 1, 58);
      if (s === 6) e.taiko(at, .7, 66);
      if (s === 10) e.taiko(at, .85, 58);
      if (s === 12 || s === 14) e.tom(at, .7, s === 12 ? 130 : 110);
      if (bar >= 1 && s % 4 === 2) e.hat(at, .4);
      if ([0, 3, 6, 10].includes(s)) e.bass(at, 26, .22, .6);
      if (bar >= 2 && (s === 4 || s === 12)) e.snare(at, .45, .35);
    } },
    { t0: 18, t1: 32, bpm: 140, step(e, k, at){             // 追逐：140 BPM 鼓組＋低音＋和弦
      const s = k % 16, bar = k >> 4, ch = CH[(bar >> 1) % 4];
      if (bar < 8) {
        if ([0, 6, 8, 11].includes(s)) e.kick(at, s === 0 ? 1 : .85);
        if (bar === 7 && s >= 8) e.snare(at, .35 + .07 * (s - 8));
        else if (s === 4 || s === 12) e.snare(at, 1);
        if (s % 2 === 0) e.hat(at, s % 4 === 2 ? .6 : .38);
        else if (bar >= 4) e.hat(at, .22);
        if (s === 14 && bar % 2 === 1 && bar !== 7) e.hat(at, .5, true);
        if (s === 0 && (bar === 0 || bar === 4)) e.crash(at, .8);
        e.bass(at, ch.b + BASS[s], .09, s % 4 === 0 ? 1 : .7);
        if (s === 0 && bar % 2 === 0) e.pad(at, ch.n, 60 / 140 * 8 - .1, .055);
        if (bar >= 4 && s % 2 === 0) e.pluck(at, ch.n[ARP[(s >> 1) % 8]] + 12, .9);
      } else { e.snare(at, 1); e.kick(at, .8); }              // 最後兩格：滾奏衝進第三回合
    } },
    { t0: 32, t1: 35.5, bpm: 140, step(e, k, at, bt){        // 吸引：只剩半速大鼓和越來越急的秒針
      const s = k % 16;
      if (s === 0) e.kick(at, .9);
      e.hat(at, .12 + .3 * (bt - 32) / 3.5);
    } },
    { t0: 35.5, t1: 37, bpm: 140, step(e, k, at){            // 斥力之後：鼓組回來一下
      const s = k % 16;
      if ([0, 6, 8, 11].includes(s)) e.kick(at, .9);
      if (s === 4 || s === 12) e.snare(at, .9);
      if (s % 2 === 0) e.hat(at, .4);
      e.bass(at, 26 + BASS[s], .09, .8);
    } },
    { t0: 37, t1: 40, bpm: 140, step(e, k, at, bt, sdr){     // 蓄力：小鼓滾奏一路加密（八分→十六分→三十二分）
      const p = k / 28;
      if (k % 4 === 0) e.kick(at, .7 + .3 * p);
      if (k < 8 ? k % 2 === 0 : true) e.snare(at, .25 + .6 * p, .2);
      if (k >= 18) e.snare(at + sdr / 2, .25 + .6 * p, .2);
      e.hat(at, .3);
    } },
    { t0: 40, t1: 45, bpm: 140, step(e, k, at, bt){          // 光束與餘波：慢動作時鼓聲被拉長；最後太鼓滾奏進領域
      const s = k % 16, bar = k >> 4;
      if (s === 0) { e.kick(at, 1); e.taiko(at, .9, 52); }
      if (s === 8 && bar >= 1) e.taiko(at, .7, 58);
      if (bt >= 43 && (bt >= 44.2 || k % 2 === 0)) e.tom(at, .35 + .5 * (bt - 43) / 2, 100 + (k % 4) * 15);
    } },
    { t0: 45, t1: 55, bpm: 140, step(e, k, at, bt){          // 領域：半速重拍。配樂讓出頻段給三個領域：
      const s = k % 16, bar = k >> 4, isVoid = bt >= 52.4;   // 星空在中高頻、碎域在 3–10kHz、黑球吃低頻
      if (bt >= 51.5 && bt < 51.95) return;                   // 粉塵爆轟（約 51.6）：配樂抽掉一拍讓爆炸吃滿
      if (s === 0 || s === 10) e.kick(at, isVoid ? .8 : .95);
      if (s === 8) e.snare(at, .85, .45);
      if (bar % 2 === 1 && (s === 14 || s === 15) && !isVoid) e.taiko(at, .7, 60);
      if (bt < 51.6 && s % 2 === 0) e.glint(at, BLUE[(k * 3 + (k >> 2)) % 8], .4);             // 藍方琶音只陪星空圓頂到 51.6
      if (bt >= 45.6 && s % 2 === 0) e.grind(at, s < 8 ? 26 : (bar % 2 ? 32 : 27), isVoid ? .5 : .75);
      if (bt >= 50 && bt < 53 && s % 4 === 2) e.hat(at, .3);
      if (bt >= 53.6) e.snare(at, .3 + .7 * (bt - 53.6) / 1.4, .3);                          // 收束滾奏，55.0 抽空
    } },
    { t0: 56.5, t1: 60, bpm: 72, step(e, k, at, bt){          // 復原：輕柔的鐘聲
      if (k % 2 === 0 && bt < 59.3) e.bell(at, REST[(k >> 1) % REST.length], .35 * (1 - (bt - 56.5) / 4), 2.8);
    } }
  ];
  // 一次性的總譜事件
  const EVENTS = [
    { t: 0, f: (e, at) => e.gong(at, 38, .8) },
    { t: 6.4, f: (e, at) => e.swell(at, 1.6, .22) },
    { t: 8, f: (e, at) => { e.braam(at, 26, 2.6, .38, true); e.crash(at, .5); } },
    { t: 16.3, f: (e, at) => e.riser(at, 1.7, .2) },
    { t: 18, f: (e, at) => { e.braam(at, 26, 2.2, .45); e.crash(at, .9); } },
    { t: 32, f: (e, at) => e.drop(at) },
    { t: 35.5, f: (e, at) => e.braam(at, 33, 1.5, .4) },
    { t: 37, f: (e, at) => e.riser(at, 3, .2) },
    { t: 40, f: (e, at) => { e.braam(at, 26, 3.5, .5); e.crash(at, 1); } },
    { t: 43.5, f: (e, at) => e.swell(at, 1.5, .25) },
    { t: 55, f: (e, at) => e.hush(at) },                     // 抽空：黑球塌縮的「咻—」吸到最高點時一刀切斷，只剩耳鳴
    { t: 56.4, f: (e, at) => e.unduck(at) }
  ];
  // 持續層：[t0, t1) 期間存在
  const LAYERS = [
    { id: 'drone', t0: 0, t1: 32, rel: 2 },
    { id: 'wind', t0: 0, t1: 18, rel: 2 },
    { id: 'tension', t0: 32, t1: 45, rel: 1.5 },
    { id: 'blueDom', t0: 45, t1: 51.6, rel: .8 },             // 跟著星空圓頂（6.6 秒）
    { id: 'redDom', t0: 45.6, t1: 55, rel: .05 },
    { id: 'restore', t0: 56.5, t1: 61, rel: .6 }
  ];
  const SCRIPT = { sections: SECTIONS, events: EVENTS, layers: LAYERS };

  // 自由模式：無限循環、低調的戰鬥氛圍（84 BPM，8 小節 ≈ 22.9 秒一輪），使用者在裡面一直放招，所以只當背景
  const SANDBOX = {
    sections: [{ t0: 0, t1: Infinity, bpm: 84, step(e, k, at){
      const s = k % 16, bar = (k >> 4) % 8, ch = CH[(bar >> 1) % 4];
      if (s === 0) e.kick(at, .42);
      if (s === 10 && bar % 2 === 1) e.kick(at, .3);
      if (s === 8 && bar % 4 === 3) e.snare(at, .15, .5);
      if (s % 4 === 2) e.hat(at, .12);
      if (bar % 4 === 3 && (s === 12 || s === 14)) e.tom(at, .3, s === 12 ? 120 : 100);
      if (s === 0 || s === 6) e.bass(at, ch.b - 12, .25, .3);
      if (s === 0 && bar % 2 === 0) e.pad(at, ch.n, 60 / 84 * 8 - .1, .02, 800);
      if (s === 0 && bar === 0) e.gong(at, 38, .25);
    } }],
    events: [],
    layers: [{ id: 'sbBed', t0: 0, t1: Infinity, rel: 1.5 }]
  };

  // 事件 → 音效。回傳 {release} 的是持續型，控制器會在「戰鬥時間」到 cue.t + dur 時收尾
  const FX = {
    appear: (e, at, p) => e.appear(at, p.side),
    barrier: (e, at, p) => e.barrier(at, p.dur || 4),
    aka: (e, at, p) => e.charge(at, p.dur || .7),
    fuse: (e, at, p) => e.charge(at, p.dur || 1.4),
    purple: (e, at, p) => { e.push(at, 1); return e.beam(at, p.dur || 2.6); },
    cleave: (e, at) => { for (const d of [0, .06, .13, .2]) e.slash(at + d, false); },
    blackflash: (e, at) => { e.impact(at, 1); e.clash(at + .04, 1); },
    heal: (e, at, p) => e.appear(at, p.side),
    slash: (e, at, p) => e.slash(at, !!p.blocked),
    cut: (e, at) => e.cutFx(at),
    fire: (e, at, p) => e.fire(at, p.dur || .55),
    impact: (e, at, p) => e.impact(at, p.power ?? .6),
    shockwave: (e, at, p) => p.src === 'script' && p.at >= 55 ? null : e.shockwave(at, p.power ?? .6),   // 劇本終幕的衝擊波由 finale 負責
    clash: (e, at, p) => e.clash(at, p.power ?? .7),
    pull: (e, at, p) => e.pull(at, p.dur || 3),
    push: (e, at, p) => e.push(at, p.power ?? 1),
    charge: (e, at, p) => e.charge(at, p.dur || 3),
    beam: (e, at, p) => e.beam(at, p.dur || 2.6),
    slowmo: (e, at) => e.timeDrop(at),
    domain: (e, at, p) => e.domain(at, p.side, p.kind, p.dur),
    domainClash: (e, at, p) => e.domainClash(at, p.dur || 8),
    finale: (e, at) => e.finale(at),
    vanish: (e, at, p) => e.vanish(at, p.side),
    restore: (e, at) => e.restoreFx(at),
    dustExplode: (e, at, p, t, sched) => e.dust(p, sched)
  };

  /* ======================= 即時控制器 ======================= */
  let ctx = null, E = null, timer = 0, run = 0, playing = false;
  let clk, ptr, SC = SCRIPT, bq = [], lastDust = -9, holds = [], active = new Map(), lastRate = 1, warpR = 1, lastBt = 0, lastBtAt = 0;
  const LOOK = .12;

  function tick(){
    if (!playing || !ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime, r = Math.max(.05, Math.min(1.5, BT.rate || 1));
    // 估計「此刻」的戰鬥時間：BATTLE.t 只在每格動畫更新，用音訊時鐘外推再慢慢校正，拍子才不會跟著畫格抖
    if (BT.t !== lastBt) { lastBt = BT.t; lastBtAt = now; }
    const paused = now - lastBtAt > .2;                         // 分頁在背景、動畫停了
    let est = clk.b + (now - clk.a) * clk.r;
    const err = BT.t - est;
    if (paused || Math.abs(err) > .25) est = BT.t; else est += err * .2;
    clk = { a: now, b: est, r: paused ? 0 : r };
    if (paused) { ptr = est; return; }
    if (Math.abs(r - warpR) > .01) { E.warp(r, now); warpR = r; }
    const busy = E.autoGain(now);
    if (SC === SANDBOX) E.setMusBase(busy < .8 ? .4 : .65, now);   // 自由模式：配樂本來就小聲，招式多時再退一點
    if (lastRate < .6 && r >= .6) E.snap(now);
    lastRate = r;
    if (est - ptr > .35 || est < ptr - .35) ptr = est;          // 跳段：不補播跳過的部分
    const wEnd = est + LOOK * r;
    const T = bt => Math.max(now, now + (bt - est) / r);
    // 持續層
    for (const Ly of SC.layers) {
      const on = active.get(Ly.id), want = Ly.t0 <= wEnd && wEnd < Ly.t1 && est >= Ly.t0 - .5;
      if (want && !on) active.set(Ly.id, E.layer[Ly.id](T(Ly.t0)));
      else if (!want && on) { on.release(T(Math.min(Ly.t1, Math.max(est, Ly.t0))), Ly.rel); active.delete(Ly.id); }
    }
    // 拍點：排 (ptr, wEnd] 之間的十六分音符
    for (const S of SC.sections) {
      if (S.t1 <= ptr || S.t0 > wEnd) continue;
      const sd = 60 / S.bpm / 4;
      for (let k = Math.max(0, Math.floor((ptr - S.t0) / sd) + 1); ; k++) {
        const bt = S.t0 + k * sd;
        if (bt > wEnd || bt >= S.t1) break;
        S.step(E, k, T(bt), bt, sd / r);
      }
    }
    for (const ev of SC.events) if (ev.t > ptr && ev.t <= wEnd) ev.f(E, T(ev.t));
    // 以戰鬥時間排程的音效分段（粉塵爆炸）
    if (bq.length) bq = bq.filter(q => {
      if (q.bt < est - .4) return false;                       // 跳段：過期的不播
      if (q.bt > wEnd) return true;
      E.tag = q.tag; try { q.fn(T(q.bt), r); } catch (e) { console.error('battle audio', q.tag, e); } E.tag = null;
      return false;
    });
    // 持續型音效到點收尾
    holds = holds.filter(h => { if (h.end <= wEnd) { h.h.release(T(h.end)); return false; } return true; });
    ptr = wEnd;
  }

  function onCue(name, p){
    if (!playing || !E || ctx.state !== 'running') return;
    const ct = typeof p.at === 'number' ? p.at : BT.t;           // 事件的戰鬥時間（劇本與自由模式都帶 at）
    if (BT.t - ct > .4) return;                                  // 跳段時一口氣補發的舊事件：不出聲
    const fn = FX[name]; if (!fn) return;
    E.tag = name;                                                // 同一種音效的同時發聲上限用
    if (name === 'dustExplode') {                                // 自由模式可能連續引爆：0.4 秒內的第二次減弱
      if (ct - lastDust < .4) p = { ...p, power: (p.power ?? .9) * .55 };
      lastDust = ct;
    }
    const sched = (d, f) => { if (d <= 0) f(ctx.currentTime, Math.max(.05, BT.rate || 1)); else bq.push({ bt: ct + d, fn: f, tag: name }); };
    try {
      const h = fn(E, ctx.currentTime, p, ct, sched);
      if (h && h.release && p.dur) holds.push({ end: ct + p.dur, h });
    } catch (e) { console.error('battle audio', name, e); }
    E.tag = null;
  }
  for (const name of Object.keys(FX)) BT.on(name, p => onCue(name, p));

  BT.on('start', () => {
    try {
      if (!ctx) { ctx = new AC({ latencyHint: 'interactive' }); E = Engine(ctx); }
      if (ctx.state !== 'running') ctx.resume();
    } catch (e) { console.warn('battle audio: 無法建立 AudioContext', e); ctx = null; E = null; return; }
    run++;
    E.stopAll();
    const now = ctx.currentTime;
    E.reset(now);
    E.setOut(BT.muted ? 0 : 1, now, .05);
    SC = BT.mode === 'sandbox' ? SANDBOX : SCRIPT;
    playing = true; clk = { a: now, b: BT.t, r: 1 }; ptr = BT.t - .001; holds = []; bq = []; lastDust = -9; active = new Map();
    lastRate = 1; warpR = 1; lastBt = BT.t; lastBtAt = now;
    clearInterval(timer); timer = setInterval(tick, 25); tick();
  });
  BT.on('end', () => {
    if (!ctx || !playing) return;
    playing = false; clearInterval(timer); timer = 0;
    E.setOut(0, ctx.currentTime, .6, true);                      // 0.6 秒淡出
    holds = []; bq = []; active = new Map();
    const id = ++run;
    setTimeout(() => {
      if (id !== run) return;
      E.stopAll();                                               // 停掉並斷開所有聲源（不留任何持續的振盪器）
      setTimeout(() => { if (id === run && ctx.state === 'running') ctx.suspend(); }, 150);
    }, 650);
  });
  BT.on('mute', () => { if (ctx && E && playing) E.setOut(BT.muted ? 0 : 1, ctx.currentTime, .25); });

  /* ---------- 檢查用：離線算出一段配樂＋音效的波形 ---------- */
  async function render(from = 0, to = 60, sr = 44100, opt = {}){
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const oc = new OAC(2, Math.ceil((to - from + 2) * sr), sr), e = Engine(oc, { noCap: true, ...opt });
    e.out.gain.value = 1;
    const T = bt => Math.max(0, bt - from);
    for (const Ly of LAYERS) if (Ly.t1 > from && Ly.t0 < to) { const h = e.layer[Ly.id](T(Math.max(Ly.t0, from))); if (Ly.t1 < to) h.release(T(Ly.t1), Ly.rel); }
    for (const S of SECTIONS) { const sd = 60 / S.bpm / 4; for (let k = 0; ; k++) { const bt = S.t0 + k * sd; if (bt >= S.t1 || bt >= to) break; if (bt >= from) S.step(e, k, T(bt), bt, sd); } }
    for (const ev of EVENTS) if (ev.t >= from && ev.t < to) ev.f(e, T(ev.t));
    for (const c of BT.CUES) if (c.t >= from && c.t < to && FX[c.name]) {
      const p = { at: c.t, src: 'script' }; for (const k in c.p) { try { p[k] = typeof c.p[k] === 'function' ? c.p[k]() : c.p[k]; } catch (_) { p[k] = null; } }
      const sched = (d, f) => f(T(c.t + d), 1);
      const h = FX[c.name](e, T(c.t), p, c.t, sched);
      if (h && h.release && p.dur) h.release(T(c.t + p.dur));
      if (c.name === 'impact' && p.by === 'fire' && c.t >= 45) FX.dustExplode(e, T(c.t), { at: c.t, src: 'script', power: .9, dur: 3.2 }, c.t, sched);
    }
    return oc.startRendering();
  }

  // 單一音效離線渲染：renderFx('slash', {blocked:true}) → AudioBuffer
  async function renderFx(name, p = {}, sec = 6, sr = 44100){
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const oc = new OAC(2, Math.ceil(sec * sr), sr), e = Engine(oc, { noCap: true });
    e.out.gain.value = 1;
    p = { at: 0, src: 'sandbox', ...p };
    const h = FX[name](e, .05, p, 0, (d, f) => f(.05 + d, 1));
    if (h && h.release && p.dur) h.release(.05 + p.dur);
    return oc.startRendering();
  }

  BT.audio = {
    get ctx(){ return ctx; },
    get out(){ return E && E.out; },
    stats: () => E ? { state: ctx.state, ...E.stats() } : null,
    render, renderFx
  };
})();
