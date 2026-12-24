/* 兩個對決「跟電腦對打」的規則和電腦對手。
   這個檔案只算規則，不碰畫面，所以可以在 Node 裡讓電腦互打幾千場來調平衡（tools/balance.js）。
   招式的消耗、冷卻、傷害都在 DUEL.SKILLS 和 LANES.CARDS 兩張表，要改平衡只改表就好。

   PLAY_RULES.duel(opt)   信義區對決：即時格鬥。單位：公尺、秒，原點是場地中心
   PLAY_RULES.lanes(opt)  尖峰對決：搶路口。每個路口有 0–100 的壅塞度
   兩種都是 step(dt) 往前算，畫面從 on(事件, 內容) 收到發生了什麼事。
   電腦只看得到畫面上看得到的東西（預告圈、位置、血量），三種難度差在反應時間和判斷，血量和傷害都跟玩家一樣。 */
(root => {
'use strict';
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const hyp = Math.hypot;
// 可重播的亂數（同一個種子會打出同一場）
const rng = seed => { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
const LEVELS = {
  easy:   { name: '輕鬆', react: .62, dodge: .32, think: 1.7, noise: .55, smart: .25, slip: .55, wait: 3.4 },
  normal: { name: '普通', react: .42, dodge: .52, think: .55, noise: .28, smart: .65, slip: .28, wait: 1.7 },
  hard:   { name: '困難', react: .27, dodge: .86, think: .22, noise: .10, smart: 1, slip: 0, wait: .45 }
};

/* ================= 信義區對決 ================= */
const DUEL = {
  R: 620, HP: 380, EN: 100, REGEN: 11, SPEED: 205, TIME: 90, BODY: 26,
  REFUND: 14,   // 無下限擋下一招，拿回這麼多咒力
  DASH: { cost: 12, cd: 2.4, len: 230, dur: .24, safe: .30 },
  /* kind：blast 圓形落點｜line 直線｜field 持續的圈｜guard 擋招｜aura 跟著自己的圈｜melee 近身｜heal 回血｜domain 領域
     cast 起手（這段時間對手看得到預告）、fly 飛行、cd 冷卻、cost 咒力、range 射程、r 半徑（line 是半寬） */
  SKILLS: {
    blue: [
      { id: 'push',   name: '赫',       kind: 'blast', cost: 16, cd: 4.2, cast: .30, fly: .50, range: 620, r: 135, dmg: 18, knock: 130, tip: '打中會把對手彈開。丟進蒼的圈裡會合成茈' },
      { id: 'pull',   name: '蒼',       kind: 'field', cost: 18, cd: 9,   cast: .30, fly: .30, range: 620, r: 195, dur: 2.8, dps: 6, drag: 95, tip: '把圈裡的對手往中間拉' },
      { id: 'beam',   name: '茈',       kind: 'line',  cost: 28, cd: 12,  cast: 1.1, lock: .42, range: 760, len: 1240, r: 62, dmg: 56, still: true, tip: '蓄力後射出一整條光束，蓄力時幾乎不能動' },
      { id: 'wall',   name: '無下限',   kind: 'guard', cost: 18, cd: 9,   cast: 0, dur: 1.7, tip: '擋下招式還會拿回一些咒力，只擋不住領域' },
      { id: 'flash',  name: '黑閃',     kind: 'melee', cost: 16, cd: 7, cast: .48, range: 125, lunge: 160, dmg: 24, stun: .45, tip: '往對手衝過去再出拳，要近才打得到，打中會讓對手停頓' },
      { id: 'heal',   name: '反轉術式', kind: 'heal',  cost: 34, cd: 18,  cast: 1.3, hp: 46, tip: '回血，途中被打到就會中斷' },
      { id: 'domain', name: '無量空處', kind: 'domain', cast: .8, range: 460, r: 290, dur: 4.2, dmg: 20, dps: 7, stun: .8, slow: .5, tip: '領域。裡面的對手先停頓，之後變慢、一直扣血' }
    ],
    red: [
      { id: 'slash',  name: '解',       kind: 'line',  cost: 9, cd: 2.3, cast: .52, lock: 0, range: 620, len: 700, r: 56, dmg: 8, tip: '便宜又快的遠距離斬擊' },
      { id: 'cleave', name: '捌',       kind: 'blast', cost: 18, cd: 5.2, cast: .46, fly: 0, range: 330, r: 145, dmg: 16, tip: '中距離的網狀斬，威力比解大' },
      { id: 'fire',   name: '開',       kind: 'blast', cost: 28, cd: 12,  cast: .72, fly: .36, range: 760, r: 205, dmg: 46, tip: '火焰箭，範圍大，拉弓時走得比較慢' },
      { id: 'cage',   name: '斬擊結界', kind: 'aura',  cost: 20, cd: 9,   cast: 0, dur: 2.8, r: 175, dps: 9, cut: .45, tip: '傷害減半，靠近的對手會一直被割' },
      { id: 'flash',  name: '黑閃',     kind: 'melee', cost: 16, cd: 7, cast: .48, range: 125, lunge: 160, dmg: 24, stun: .45, tip: '往對手衝過去再出拳，要近才打得到，打中會讓對手停頓' },
      { id: 'heal',   name: '反轉術式', kind: 'heal',  cost: 34, cd: 18,  cast: 1.3, hp: 46, tip: '回血，途中被打到就會中斷' },
      { id: 'domain', name: '伏魔御廚子', kind: 'domain', cast: .8, range: 460, r: 380, dur: 5, dmg: 16, dps: 7.5, tip: '領域。範圍很大，裡面的對手一直被斬' }
    ]
  },
  MIX: { r: 235, dmg: 40, delay: .75, near: 220 }   // 蒼＋赫＝茈
};
const FOE = { blue: 'red', red: 'blue' };

function duel(opt = {}){
  const R = opt.random || rng(opt.seed ?? (Math.random() * 1e9)), on = opt.on || (() => {}), ban = opt.ban || {};
  const mk = (side, x) => ({ side, x, y: 0, vx: 0, vy: 0, tx: x, ty: 0, hp: DUEL.HP, en: 55, g: 0, cd: {}, cast: null, stun: 0, slow: 0, guard: 0, aura: 0, safe: 0, dash: null, dashCd: 0, dealt: 0, used: {}, hits: {}, by: {} });
  const S = { t: 0, over: false, win: null, blue: mk('blue', 250), red: mk('red', -250), zones: [], skills: {} };
  for (const s of ['blue', 'red']) S.skills[s] = Object.fromEntries(DUEL.SKILLS[s].map(k => [k.id, k]));
  const dist = (a, b) => hyp(a.x - b.x, a.y - b.y);
  const inArena = p => { const d = hyp(p.x, p.y); if (d > DUEL.R) { p.x *= DUEL.R / d; p.y *= DUEL.R / d; } return p; };

  function hurt(who, dmg, k, o = {}){
    const c = S[who], f = S[FOE[who]];
    if (S.over || dmg <= 0) return 0;
    if (!o.sure && (c.safe > 0)) { on('miss', { who, why: 'dash' }); return 0; }
    if (!o.sure && c.guard > 0) { if (!o.tick) { c.en = Math.min(DUEL.EN, c.en + DUEL.REFUND); on('block', { who, skill: k }); } return 0; }
    if (c.aura > 0) dmg *= S.skills[who].cage.cut;
    dmg = Math.min(c.hp, dmg);
    c.hp -= dmg; f.dealt += dmg; f.by[k] = (f.by[k] || 0) + dmg;
    f.g = Math.min(100, f.g + dmg * .5); c.g = Math.min(100, c.g + dmg * .45);
    if (!o.tick) { f.hits[k] = (f.hits[k] || 0) + 1; if (c.cast && c.cast.k.kind === 'heal') { on('stop', { who }); c.cast = null; } on('hit', { who, dmg, skill: k, x: c.x, y: c.y }); }
    if (o.stun && !(c.stunAt > S.t - 2.2)) { c.stun = o.stun; c.stunAt = S.t; if (c.cast) { on('stop', { who }); c.cast = null; } }
    if (o.knock) { const d = hyp(c.x - o.x, c.y - o.y) || 1, ux = d > 1 ? (c.x - o.x) / d : 1, uy = d > 1 ? (c.y - o.y) / d : 0; c.x += ux * o.knock; c.y += uy * o.knock; inArena(c); c.tx = c.x; c.ty = c.y; }
    return dmg;
  }
  // 自動瞄準：瞄對手「照現在的方向走下去」會到的地方，所以看到預告圈再改方向就躲得掉
  function aim(me, foe, k){
    const T = k.cast + (k.fly || 0), lead = foe.dash ? 0 : 1;
    let x = foe.x + foe.vx * T * lead, y = foe.y + foe.vy * T * lead;
    const left = hyp(foe.tx - foe.x, foe.ty - foe.y); if (left < hyp(x - foe.x, y - foe.y)) { x = foe.tx; y = foe.ty; }
    const p = inArena({ x, y }), d = hyp(p.x - me.x, p.y - me.y), lim = k.range || 1e9;
    if (d > lim) { p.x = me.x + (p.x - me.x) * lim / d; p.y = me.y + (p.y - me.y) * lim / d; }
    return p;
  }
  function why(side, id){   // 現在能不能放；能放回傳 null
    const c = S[side], k = S.skills[side][id];
    if (S.over || !k || (ban[side] && ban[side] === id)) return 'no';
    if (c.stun > 0) return 'stun';
    if (c.dash || (c.cast && k.kind !== 'guard' && k.kind !== 'aura')) return 'busy';   // 擋招隨時可以按
    if ((c.cd[id] || 0) > 0) return 'cd';
    if (k.kind === 'domain') return c.g >= 100 ? null : 'gauge';
    return c.en >= k.cost ? null : 'energy';
  }
  function cast(side, id){
    const w = why(side, id); if (w) return w;
    const c = S[side], f = S[FOE[side]], k = S.skills[side][id];
    if (k.kind === 'domain') c.g = 0; else c.en -= k.cost;
    c.cd[id] = k.cd || 0; c.used[id] = (c.used[id] || 0) + 1;
    if (k.kind === 'guard') { c.guard = k.dur; on('guard', { side, dur: k.dur }); return null; }
    if (k.kind === 'aura') { c.aura = k.dur; on('aura', { side, dur: k.dur, r: k.r }); return null; }
    const p = k.kind === 'heal' || k.kind === 'melee' ? { x: c.x, y: c.y } : aim(c, f, k);
    let mix = null;
    if (id === 'push') { mix = S.zones.find(z => z.k.id === 'pull' && z.side === side && !z.mixed && z.end > S.t + k.cast + k.fly && hyp(z.x - p.x, z.y - p.y) < DUEL.MIX.near); if (mix) { p.x = mix.x; p.y = mix.y; mix.mixed = true; mix.end = S.t + k.cast + k.fly + DUEL.MIX.delay; } }
    c.cast = { k, t0: S.t, at: S.t + k.cast, x: p.x, y: p.y, locked: !k.lock, mix };
    on('cast', { side, k, x: p.x, y: p.y, at: c.cast.at, land: c.cast.at + (k.fly || 0), mix: !!mix });
    return null;
  }
  function dash(side, x, y){
    const c = S[side], D = DUEL.DASH;
    if (S.over || c.stun > 0 || c.dash || c.dashCd > 0 || c.en < D.cost || (c.cast && c.cast.k.still)) return false;
    let ux = x - c.x, uy = y - c.y, d = hyp(ux, uy);
    if (d < 5) { ux = -c.y || 1; uy = c.x; d = hyp(ux, uy) || 1; }
    c.en -= D.cost; c.dashCd = D.cd; c.safe = D.safe; c.dash = { ux: ux / d, uy: uy / d, left: D.dur }; c.slow = 0;
    on('dash', { side }); return true;
  }
  const move = (side, x, y) => { const p = inArena({ x, y }); S[side].tx = p.x; S[side].ty = p.y; };
  // 直線：從施放者穿過瞄準點
  function lineOf(c, k, p){ const d = hyp(p.x - c.x, p.y - c.y) || 1, ux = (p.x - c.x) / d, uy = (p.y - c.y) / d, back = k.id === 'slash' ? Math.max(0, d - k.len / 2) : 0; return { x: c.x + ux * back, y: c.y + uy * back, ux, uy, len: k.len }; }
  const onLine = (l, c, r) => { const a = (c.x - l.x) * l.ux + (c.y - l.y) * l.uy, b = Math.abs((c.x - l.x) * -l.uy + (c.y - l.y) * l.ux); return a > -20 && a < l.len && b < r + DUEL.BODY; };

  function release(c){
    const q = c.cast, k = q.k, side = c.side, foe = FOE[side], f = S[foe]; c.cast = null;
    if (k.kind === 'heal') { const h = Math.min(DUEL.HP - c.hp, k.hp); c.hp += h; on('heal', { side, hp: h }); return; }
    if (k.kind === 'melee') {
      const d = dist(c, f), m = Math.min(k.lunge, Math.max(0, d - 40)); if (d > 1) { c.x += (f.x - c.x) / d * m; c.y += (f.y - c.y) / d * m; inArena(c); c.tx = c.x; c.ty = c.y; }
      on('melee', { side, x: c.x, y: c.y }); if (dist(c, f) < k.range + DUEL.BODY) hurt(foe, k.dmg, k.id, { stun: k.stun }); return; }
    if (k.kind === 'line') { const l = q.line || lineOf(c, k, q); on('line', { side, k, ...l }); if (onLine(l, f, k.r)) hurt(foe, k.dmg, k.id); return; }
    if (k.kind === 'domain') {
      // 對方的領域還開著而且疊到：兩個互相抵銷
      const o = S.zones.find(z => z.k.kind === 'domain' && z.side === foe && z.end > S.t && hyp(z.x - q.x, z.y - q.y) < z.r + k.r);
      if (o) { o.end = S.t; on('clash', { x: (o.x + q.x) / 2, y: (o.y + q.y) / 2, a: o, side }); return; }
      const z = { k, side, x: q.x, y: q.y, r: k.r, t0: S.t, end: S.t + k.dur }; S.zones.push(z); on('domain', { side, k, x: q.x, y: q.y, r: k.r, dur: k.dur, z });
      if (dist(f, z) < k.r) hurt(foe, k.dmg, k.id, { sure: true, stun: k.stun });
      return;
    }
    on('fly', { side, k, x: q.x, y: q.y, from: { x: c.x, y: c.y }, dur: k.fly || 0, mix: !!q.mix });
    S.zones.push({ k, side, x: q.x, y: q.y, r: k.r, t0: S.t, land: S.t + (k.fly || 0), end: S.t + (k.fly || 0) + (k.dur || 0), mix: q.mix, wait: true });
  }

  function step(dt){
    if (S.over) return;
    S.t += dt;
    for (const side of ['blue', 'red']) {
      const c = S[side];
      for (const k in c.cd) c.cd[k] = Math.max(0, c.cd[k] - dt);
      for (const k of ['stun', 'guard', 'aura', 'safe', 'dashCd', 'slow']) c[k] = Math.max(0, c[k] - dt);
      c.en = Math.min(DUEL.EN, c.en + DUEL.REGEN * dt); c.g = Math.min(100, c.g + .55 * dt);
      let v = 0, ux = 0, uy = 0;
      if (c.dash) { ({ ux, uy } = c.dash); v = DUEL.DASH.len / DUEL.DASH.dur; c.dash.left -= dt; if (c.dash.left <= 0) { c.dash = null; } }
      else if (c.stun <= 0) {
        const d = hyp(c.tx - c.x, c.ty - c.y);
        if (d > 3) { ux = (c.tx - c.x) / d; uy = (c.ty - c.y) / d; v = Math.min(d / dt, DUEL.SPEED * (c.cast ? (c.cast.k.still ? .15 : .8) : 1) * (c.slow > 0 ? .5 : 1)); }
      }
      c.vx = c.dash ? 0 : ux * v; c.vy = c.dash ? 0 : uy * v; c.x += ux * v * dt; c.y += uy * v * dt; inArena(c);
      if (c.dash) { c.tx = c.x + ux * 60; c.ty = c.y + uy * 60; }
      const q = c.cast;
      if (q) {
        if (!q.locked) { if (S.t - q.t0 < q.k.lock) { const p = aim(c, S[FOE[side]], { cast: q.at - S.t }); q.x = p.x; q.y = p.y; } else { q.locked = true; q.line = lineOf(c, q.k, q); on('lock', { side, k: q.k, ...q.line }); } }
        if (q.k.kind === 'melee') { q.x = c.x; q.y = c.y; }
        if (S.t >= q.at) release(c);
      }
    }
    for (const z of S.zones) {
      const foe = FOE[z.side], f = S[foe], k = z.k, inside = hyp(f.x - z.x, f.y - z.y) < z.r + (k.kind === 'domain' ? 0 : DUEL.BODY);
      if (z.wait) {
        if (S.t < z.land) continue; z.wait = false;
        if (k.kind === 'blast') {
          if (z.mix) { z.boom = S.t + DUEL.MIX.delay; z.r = DUEL.MIX.r; on('fuse', { side: z.side, x: z.x, y: z.y, r: z.r, dur: DUEL.MIX.delay }); z.end = z.boom; continue; }
          on('land', { side: z.side, k, x: z.x, y: z.y, r: z.r }); if (inside) hurt(foe, k.dmg, k.id, { knock: k.knock, x: z.x, y: z.y }); z.end = S.t; continue;
        }
        on('field', { side: z.side, k, x: z.x, y: z.y, r: z.r, dur: k.dur, z });
      }
      if (z.boom) { if (S.t >= z.boom) { on('mix', { side: z.side, x: z.x, y: z.y, r: z.r }); if (inside) hurt(foe, DUEL.MIX.dmg, 'mix'); z.boom = 0; z.end = S.t; } continue; }
      if (S.t < z.end && inside) {
        if (k.kind === 'domain') { hurt(foe, k.dps * dt, k.id, { sure: true, tick: true }); if (k.slow) f.slow = Math.max(f.slow, .1); }
        if (k.kind === 'field' && f.guard <= 0 && f.safe <= 0) { hurt(foe, k.dps * dt, k.id, { tick: true }); const d = hyp(f.x - z.x, f.y - z.y); if (d > 12 && !f.dash) { f.x -= (f.x - z.x) / d * k.drag * dt; f.y -= (f.y - z.y) / d * k.drag * dt; } }
      }
    }
    S.zones = S.zones.filter(z => z.wait || z.boom || S.t < z.end);
    for (const side of ['blue', 'red']) { const c = S[side], k = S.skills[side].cage; if (k && c.aura > 0 && dist(c, S[FOE[side]]) < k.r + DUEL.BODY) hurt(FOE[side], k.dps * dt, 'cage', { tick: true }); }
    const a = S.blue.hp, b = S.red.hp;
    if (a <= .001 || b <= .001 || S.t >= DUEL.TIME) { S.over = true; S.win = Math.abs(a - b) < .5 ? 'draw' : a > b ? 'blue' : 'red'; on('over', { win: S.win, ko: a <= .001 || b <= .001 }); }
  }

  /* ---------- 電腦對手 ---------- */
  function bot(side, level = 'normal'){
    const L = LEVELS[level], foe = FOE[side], me = S[side], f = S[foe], seen = new Map();
    let next = .5 + R() * .5, dir = R() < .5 ? 1 : -1, turn = 0, want = 330, dodgeTo = null, save = null;
    const threat = () => {   // 對手正在放、而且會打到我的招；看到之後要過反應時間才會動
      const out = [];
      const add = (key, o) => { if (!seen.has(key)) seen.set(key, { t: S.t, ok: R() < L.dodge }); const s = seen.get(key); if (s.ok && S.t - s.t >= L.react) out.push(o); };
      const q = f.cast;
      if (q && q.k.kind !== 'heal') {
        if (q.k.kind === 'line') { if (q.locked) { const l = q.line || lineOf(f, q.k, q); add(q, { line: l, r: q.k.r, land: q.at, dmg: q.k.dmg }); } }
        else if (q.k.kind === 'melee') { if (dist(me, f) < q.k.range + q.k.lunge + 40) add(q, { x: f.x, y: f.y, r: q.k.range + q.k.lunge, land: q.at, dmg: q.k.dmg }); }
        else add(q, { x: q.x, y: q.y, r: q.k.r, land: q.at + (q.k.fly || 0), dmg: q.k.dmg || 22, sure: q.k.kind === 'domain' });
      }
      for (const z of S.zones) if (z.side === foe && (z.wait || z.boom || S.t < z.end)) add(z, { x: z.x, y: z.y, r: z.r, land: z.wait ? z.land : z.boom || S.t, dmg: z.boom ? DUEL.MIX.dmg : z.k.dmg || 12, zone: z, sure: z.k.kind === 'domain' });
      if (f.aura > 0) add('aura' + Math.floor(S.t / 4), { x: f.x, y: f.y, r: S.skills[foe].cage.r, land: S.t, dmg: 6 });
      return out.sort((a, b) => a.land - b.land);
    };
    const escape = h => {   // 離開預告範圍最近的方向
      if (h.line) { const l = h.line, b = (me.x - l.x) * -l.uy + (me.y - l.y) * l.ux, s = b >= 0 ? 1 : -1, need = h.r + DUEL.BODY + 14 - Math.abs(b); return need > 0 ? { x: me.x - l.uy * s * need, y: me.y + l.ux * s * need, need } : null; }
      const dx = me.x - h.x, dy = me.y - h.y, d = hyp(dx, dy), need = h.r + DUEL.BODY + 14 - d; if (need <= 0) return null;
      let a = d > 8 ? Math.atan2(dy, dx) : R() * 6.28, b = null;
      for (const o of [0, .5, -.5, 1, -1, 1.6, -1.6]) { const x = h.x + Math.cos(a + o) * (h.r + 44), y = h.y + Math.sin(a + o) * (h.r + 44); if (hyp(x, y) < DUEL.R - 5) { const c = hyp(x - me.x, y - me.y); if (!b || c < b.need) b = { x, y, need: c }; } }
      return b || { x: 0, y: 0, need };
    };
    return function think(dt){
      if (S.over || me.stun > 0) return;
      const T = threat(); dodgeTo = null;
      for (const h of T) {
        const e = escape(h); if (!e) continue;
        const time = Math.max(0, h.land - S.t), slow = (me.cast ? .8 : 1) * (me.slow > 0 ? .5 : 1), walk = DUEL.SPEED * slow * time;
        if (walk < e.need && !h.sure && h.dmg >= 12) {   // 走不掉：擋、結界或閃身
          if (side === 'blue' && !why(side, 'wall') && time < .5) { cast(side, 'wall'); }
          else if (side === 'red' && h.dmg >= 14 && !why(side, 'cage') && time < .5) cast(side, 'cage');
          else if (time < .3 && time > 0) dash(side, e.x, e.y);
        }
        if (h.sure && h.zone && !why(side, 'domain')) { cast(side, 'domain'); }   // 領域對領域
        else if (h.sure && h.zone && e.need > 90) dash(side, e.x, e.y);
        dodgeTo = e; break;
      }
      if (dodgeTo) move(side, dodgeTo.x, dodgeTo.y);
      else {
        // 沒有危險：保持喜歡的距離，繞著對手走，偶爾換方向
        if (S.t > turn) { turn = S.t + .5 + R() * 1.1; if (R() < .5) dir = -dir; const near = !(me.cd.flash > 0) && me.en > 45; want = me.aura > .6 ? 60 : (side === 'red' ? 270 : 360) + (R() - .5) * 120; if (near && R() < .55 * (.4 + L.smart)) want = 110; if (me.hp < DUEL.HP * .3) want += 90; }
        const d = dist(me, f) || 1, ux = (me.x - f.x) / d, uy = (me.y - f.y) / d, k = clamp((want - d) / 120, -1, 1);
        let x = me.x + (ux * k + -uy * dir * (1 - Math.abs(k) * .5)) * 150, y = me.y + (uy * k + ux * dir * (1 - Math.abs(k) * .5)) * 150;
        if (hyp(x, y) > DUEL.R - 20) { dir = -dir; x *= .7; y *= .7; }
        move(side, x, y);
      }
      if (S.t < next || me.cast || me.dash) return;
      next = S.t + L.think * (.7 + R() * .6);
      // 出招：每招估一個分數，挑最高的；難度越低估得越不準
      const d = dist(me, f), open = f.cast ? (f.cast.k.still || f.cast.k.kind === 'heal' ? 1 : .5) : f.stun > 0 ? 1 : f.slow > 0 ? .6 : 0, foeGuard = f.guard > .3 || f.safe > .1;
      let best = null, bs = .34;
      for (const k of DUEL.SKILLS[side]) {
        if (why(side, k.id)) continue;
        let v = 0; const reach = (k.range || 0) + (k.r || 0) * .4;
        if (k.kind === 'blast' || k.kind === 'line') {
          if (d > reach) continue;
          v = .30 + k.dmg / 60 + open * .45 * L.smart; if (foeGuard) v -= .8 * L.smart; if (f.aura > 0) v -= .2 * L.smart;
           if (k.cost > 25) v += (open - .55) * .6 * L.smart; if (k.still && T.length) v -= .5;   // 大招留到對手有破綻再放
          if (k.id === 'push' && S.zones.some(z => z.side === side && z.k.id === 'pull' && !z.mixed && z.end > S.t + .9)) v += .8 * L.smart;
        } else if (k.kind === 'field') { if (d > reach) continue; v = .34 + (me.en > 42 ? .22 * L.smart : -.1) + open * .2; }
        else if (k.kind === 'melee') { if (d > k.range + k.lunge - 30) continue; v = .62 + open * .2 - (foeGuard ? .8 * L.smart : 0); }
        else if (k.kind === 'heal') { if (me.hp > DUEL.HP * .72) continue; v = .25 + (.72 - me.hp / DUEL.HP) * .8 + (d > 300 ? .15 : -.15) + (f.stun > 0 ? .3 : 0) - (T.length || f.cast ? .4 * L.smart : 0); }
        else if (k.kind === 'domain') { if (d > k.range + k.r * .3) continue; v = .8 + open * .3; }
        else if (k.kind === 'aura') { v = d < k.r + 60 ? .58 : 0; }
        else continue;   // 無下限只用來擋招
        if (save && k !== save && k.kind !== 'domain' && me.en - k.cost < save.cost - 16) v -= .5 * L.smart;   // 存咒力，等著放大招
        v += (R() - .5) * 2 * L.noise * .6;
        if (v > bs) { bs = v; best = k; }
      }
      if (best) { cast(side, best.id); const big = DUEL.SKILLS[side].filter(k => k.cost > 25 && !(me.cd[k.id] > 4) && (k.kind !== 'heal' || me.hp < DUEL.HP * .6)); save = big.length && R() < .25 ? big[Math.floor(R() * big.length)] : null; }
    };
  }
  return { S, step, cast, dash, move, why, bot, lineOf, dist: () => dist(S.blue, S.red) };
}

/* ================= 尖峰對決：搶路口 =================
   九個路口，每個有 0（暢通）到 100（塞死）。35 以下算車流的，65 以上算壅塞的。
   每秒看誰占的路口多，拉鋸條就往誰那邊移；拉到底直接贏，不然 90 秒到看誰占上風。 */
const LANES = {
  TIME: 90, MAX: 10, REGEN: .72, RUSH_AT: 60, RUSH_K: 1.5, LO: 35, HI: 65, FALL: 12, PULL: .78, SPREAD: .012, GAP: .5, CATCH: .35,   // CATCH：落後的一方能量回得快一點
 
  CARDS: {
    flow: [
      { id: 'convoy', name: '加開班次',   cost: 2, cd: 3, d: 34, tip: '一個路口疏通一大截' },
      { id: 'lane',   name: '公車專用道', cost: 3, cd: 6, d: 23, hold: 9, grow: 2, tip: '疏通並保護 9 秒，期間會繼續變順，壅塞的招式只剩四成' },
      { id: 'green',  name: '綠燈連線',   cost: 4, cd: 8, d: 22, n: 3, bonus: 10, tip: '連續三個路口一起疏通，塞死的路口效果更強' },
      { id: 'ribbon', name: '疏運光帶',   cost: 6, cd: 14, d: 23, n: 5, tip: '光帶掃過五個路口' }
    ],
    jam: [
      { id: 'knot',  name: '路口打結',   cost: 2, cd: 3, d: 34, tip: '一個路口塞上一大截' },
      { id: 'fence', name: '施工圍籬',   cost: 3, cd: 6, d: 26, hold: 9, grow: 2, tip: '塞住並圍起來 9 秒，期間會越來越塞，車流的招式只剩四成' },
      { id: 'rain',  name: '午後雷陣雨', cost: 4, cd: 8, d: 25, n: 3, dur: 4, tip: '三個路口下雨，4 秒內慢慢塞起來' },
      { id: 'tower', name: '大塞車高塔', cost: 6, cd: 14, base: 16, d: 34, side: 18, n: 5, wait: 2, tip: '2 秒後疊成高塔，旁邊的路口也跟著塞。蓋好前把路口疏通到 12 以下就會倒' }
    ]
  }
};
const OTHER = { flow: 'jam', jam: 'flow' };

// links[i] 是路口 i 相鄰的路口；沒給就用 3×3 棋盤
const GRID = Array.from({ length: 9 }, (_, i) => [[i - 3, i > 2], [i + 3, i < 6], [i - 1, i % 3 > 0], [i + 1, i % 3 < 2]].filter(a => a[1]).map(a => a[0]));
function lanes(opt = {}){
  const R = opt.random || rng(opt.seed ?? (Math.random() * 1e9)), on = opt.on || (() => {}), links = opt.links || GRID, N = links.length, ban = opt.ban || {};
  // 開局：有的塞有的順，但加起來剛好一半一半，兩邊一樣公平
  let start = opt.start; if (!start) { const v = []; for (let i = 0; i < (N - 1) / 2; i++) { const a = 8 + R() * 14; v.push(50 + a, 50 - a); } while (v.length < N) v.push(50); start = v.map(a => [R(), a]).sort((a, b) => a[0] - b[0]).map(a => a[1]); }
  const S = { t: 0, over: false, win: null, tug: 50, nodes: start.map((l, i) => ({ i, l, hold: null })), flow: { mana: 5, gap: 0, cd: {}, used: {} }, jam: { mana: 5, gap: 0, cd: {}, used: {} }, rains: [], towers: [] };
  const sign = side => side === 'flow' ? -1 : 1;
  const owner = l => l <= LANES.LO ? 'flow' : l >= LANES.HI ? 'jam' : null;
  const card = (side, id) => LANES.CARDS[side].find(k => k.id === id);
  function push(i, side, d){
    const n = S.nodes[i], was = owner(n.l), h = n.hold && n.hold.end > S.t && n.hold.side !== side ? .4 : 1;
    n.l = clamp(n.l + sign(side) * d * h, 0, 100); const now = owner(n.l);
    if (now !== was) on('take', { i, side: now, was });
    return h;
  }
  // 這張牌放在 i 會影響哪些路口：從 i 往外接，優先挑對自己最有用的
  function hits(side, id, i){
    const k = card(side, id), out = [i]; if (!k.n || k.n < 2) return out;
    const val = j => sign(side) * S.nodes[j].l;   // 車流先挑塞的、壅塞先挑順的
    if (id === 'tower') return [i, ...links[i].slice(0, k.n - 1)];
    while (out.length < k.n) {
      const ends = id === 'rain' ? out : [out[0], out[out.length - 1]], c = [];
      for (const e of ends) for (const j of links[e]) if (!out.includes(j)) c.push([val(j), j, e]);
      if (!c.length) break; c.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const [, j, e] = c[0]; e === out[0] && id !== 'rain' && out.length > 1 ? out.unshift(j) : out.push(j);
    }
    return out;
  }
  function why(side, id){ const p = S[side], k = card(side, id); if (S.over || !k || ban[side] === id) return 'no'; if (p.gap > 0) return 'gap'; if (p.cd[id] > 0) return 'cd'; return p.mana >= k.cost ? null : 'mana'; }
  function play(side, id, i){
    const w = why(side, id); if (w) return w;
    const p = S[side], k = card(side, id), L = hits(side, id, i); p.mana -= k.cost; p.gap = LANES.GAP; p.cd[id] = k.cd; p.used[id] = (p.used[id] || 0) + 1;
    on('play', { side, k, i, list: L });
    if (id === 'rain') { S.rains.push({ list: L, end: S.t + k.dur, r: k.d / k.dur, side }); return null; }
    if (id === 'tower') { push(i, side, k.base); S.towers.push({ i, list: L, at: S.t + k.wait, side, k }); return null; }
    L.forEach(j => push(j, side, k.d + (k.bonus && S.nodes[j].l >= 78 ? k.bonus : 0)));
    if (k.hold) S.nodes[i].hold = { side, end: S.t + k.hold, grow: k.grow };
    return null;
  }
  function count(){ let a = 0, b = 0; for (const n of S.nodes) { const o = owner(n.l); if (o === 'flow') a++; else if (o === 'jam') b++; } return { flow: a, jam: b }; }
  function step(dt){
    if (S.over) return; S.t += dt;
    const k = S.t >= LANES.RUSH_AT ? LANES.RUSH_K : 1;
    if (k > 1 && !S.hot) { S.hot = true; on('hot', {}); }
    for (const s of ['flow', 'jam']) { const p = S[s]; p.mana = Math.min(LANES.MAX, p.mana + LANES.REGEN * k * (1 + LANES.CATCH * Math.max(0, (S.tug - 50) * sign(s)) / 50) * dt); p.gap = Math.max(0, p.gap - dt); for (const c in p.cd) p.cd[c] = Math.max(0, p.cd[c] - dt); }
    for (const r of S.rains) for (const j of r.list) push(j, r.side, r.r * dt);
    S.rains = S.rains.filter(r => S.t < r.end);
    for (const n of S.nodes) if (n.hold) { if (S.t >= n.hold.end) n.hold = null; else push(n.i, n.hold.side, n.hold.grow * dt); }
    for (const w of S.towers) {
      if (S.nodes[w.i].l <= LANES.FALL) { w.dead = true; on('fall', { i: w.i }); continue; }
      if (S.t >= w.at) { w.dead = true; w.list.forEach((j, n) => push(j, w.side, n ? w.k.side : w.k.d)); on('tower', { i: w.i, list: w.list }); }
    }
    S.towers = S.towers.filter(w => !w.dead);
    // 塞車會往隔壁擴散，順暢也會
    const old = S.nodes.map(n => n.l);
    S.nodes.forEach((n, i) => { const L = links[i]; if (!L.length) return; const m = L.reduce((s, j) => s + old[j], 0) / L.length, d = (m - n.l) * LANES.SPREAD * dt * 4; push(i, d > 0 ? 'jam' : 'flow', Math.abs(d)); });
    const c = count(); S.tug = clamp(S.tug + (c.flow - c.jam) * LANES.PULL * dt, 0, 100);
    if (S.tug <= 0 || S.tug >= 100 || S.t >= LANES.TIME) { S.over = true; S.win = Math.abs(S.tug - 50) < .4 ? 'draw' : S.tug > 50 ? 'flow' : 'jam'; on('over', { win: S.win, ko: S.tug <= 0 || S.tug >= 100 }); }
  }
  function bot(side, level = 'normal'){
    const L = LEVELS[level]; let next = 1 + R();
    // 一個路口對自己的價值：跨過門檻才會得分，所以門檻附近最值錢
    const worth = l => { const x = side === 'flow' ? 100 - l : l; return 1 / (1 + Math.exp(-(x - 62) / 6)) - 1 / (1 + Math.exp((x - 38) / 6)) + (x - 50) * .004; };
    const look = 5 + L.smart * 5, LV = new Float64Array(N), H0 = S.nodes;
    // 假設放了這張牌、之後 look 秒兩邊都不動，自己會多拿多少分
    function ahead(k, i){
      for (let j = 0; j < N; j++) LV[j] = H0[j].l;
      const add = (j, who, d) => { const h = H0[j].hold; LV[j] = clamp(LV[j] + sign(who) * d * (h && h.end > S.t && h.side !== who ? .4 : 1), 0, 100); };
      const rains = S.rains.map(r => ({ ...r, left: r.end - S.t })), tw = S.towers.map(w => ({ ...w, left: w.at - S.t })); let held = -1;
      if (k) {
        const Q = hits(side, k.id, i);
        if (k.id === 'rain') rains.push({ list: Q, left: k.dur, r: k.d / k.dur, side }); else if (k.id === 'tower') { add(i, side, k.base); tw.push({ i, list: Q, left: k.wait + .4, side, k }); }
        else { Q.forEach(j => add(j, side, k.d + (k.bonus && LV[j] >= 78 ? k.bonus : 0))); if (k.hold) held = i; }
      }
      let v = 0; const dt = 1;
      for (let t = 0; t < look; t += dt) {
        for (const r of rains) if (r.left > 0) { r.left -= dt; for (const j of r.list) add(j, r.side, r.r * dt); }
        for (const w of tw) if (w.left > 0) { w.left -= dt; if (LV[w.i] <= LANES.FALL) w.left = -1; else if (w.left <= 0) w.list.forEach((j, n) => add(j, w.side, n ? w.k.side : w.k.d)); }
        for (let j = 0; j < N; j++) { const h = H0[j].hold; if (h && h.end > S.t + t) add(j, h.side, h.grow * dt); if (j === held) add(j, side, k.grow * dt); v += worth(LV[j]) * dt / look; }
      }
      for (let j = 0; j < N; j++) v += worth(LV[j]) * 1.2;
      return v + (held >= 0 ? .16 : 0);
    }
    return function think(){
      if (S.over || S.t < next) return; next = S.t + L.wait * (.7 + R() * .6);
      const me = S[side], none = ahead(null, 0), deck = LANES.CARDS[side].filter(k => ban[side] !== k.id && !(me.cd[k.id] > 0)); let best = null, bs = -1; if (!deck.length) return;
      if (R() < L.slip) best = [deck[Math.floor(R() * deck.length)], Math.floor(R() * N)];   // 失誤：隨便放
      else for (const k of deck) for (let i = 0; i < N; i++) {
        const v = (ahead(k, i) - none) / Math.pow(k.cost, me.mana > 8 ? .5 : .72) + (R() - .5) * L.noise * .3;
        if (v > bs) { bs = v; best = [k, i]; }
      }
      if (best && me.mana >= best[0].cost) play(side, best[0].id, best[1]);
    };
  }
  return { S, step, play, why, hits, bot, count, owner };
}

const API = { LEVELS, DUEL, LANES, FOE, OTHER, GRID, duel, lanes, rng };
if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.PLAY_RULES = API;
})(typeof window !== 'undefined' ? window : globalThis);
