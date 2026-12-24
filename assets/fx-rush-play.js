/* 尖峰對決：跟電腦對打。
   規則和電腦對手在 fx-play-rules.js；這裡負責從真實路網挑出九個路口、把每個路口的壅塞程度
   畫成積木、把出牌換成現有的特效，還有卡片、路口按鈕和鍵盤操作。 */
(() => {
'use strict';
const R = window.RUSH, PR = window.PLAY_RULES; if (!R || !R.kit || !PR) return;
const K = R.kit, { LANES, OTHER, GRID, LEVELS } = PR, { ll, xy } = K;
const NAME = { flow: '車流', jam: '壅塞' }, NK = ['q', 'w', 'e', 'a', 's', 'd', 'z', 'x', 'c'];
const phone = () => innerWidth <= 720, clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const BEAR = -10, FULL = 24;   // FULL：路口全塞死時有幾塊積木

const css = document.createElement('style');
css.textContent = `
.pr-links{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.pr-links path{fill:none;stroke:#F1F6FF;stroke-width:4;stroke-linecap:round;stroke-linejoin:round;opacity:.35}
.pr-links path.hot{stroke:#FFC530;opacity:1;stroke-width:6}
.pv-ui .pr-n{position:absolute;left:0;top:0;display:grid;justify-items:center;gap:4px;pointer-events:auto;will-change:transform}
.pr-n .ring{position:relative;width:60px;height:60px;border-radius:50%;display:grid;place-items:center;background:conic-gradient(var(--c) calc(var(--v) * 1%),#0B1526 0);transition:transform .15s}
.pr-n .ring::after{content:"";position:absolute;inset:7px;border-radius:50%;background:#101E36}
.pr-n .ring b{position:relative;z-index:1;font-size:15px;font-weight:800;color:var(--c)}
.pr-n .nm{padding:1px 8px;border-radius:8px;background:rgb(16 30 54 / .88);font-size:12.5px;font-weight:700;line-height:1.5;white-space:nowrap}
.pr-n .nm kbd{font:inherit;color:#FFC530;margin-right:4px}
.pr-n.hit .ring{transform:scale(1.12);box-shadow:0 0 0 4px #FFC530}
.pr-n.hold .ring{box-shadow:0 0 0 4px var(--h)}
.pr-n.hold.hit .ring{box-shadow:0 0 0 4px var(--h),0 0 0 8px #FFC530}
.pr-n .warn{position:absolute;top:-24px;padding:1px 8px;border-radius:8px;background:#D8433A;color:#fff;font-size:12.5px;font-weight:800;line-height:1.5;white-space:nowrap}
.pr-dock{position:absolute;left:50%;bottom:calc(14px + env(safe-area-inset-bottom));transform:translateX(-50%);pointer-events:auto;padding:12px;border-radius:24px;background:rgb(16 30 54 / .93);width:min(620px,calc(100vw - 20px))}
.pr-en{display:flex;align-items:center;gap:10px;margin:0 2px 10px;font-size:13px;font-weight:700}
.pr-pips{flex:1;display:grid;grid-template-columns:repeat(10,1fr);gap:4px}
.pr-pips i{position:relative;height:12px;border-radius:4px;background:#0B1526;overflow:hidden}
.pr-pips i::after{content:"";position:absolute;inset:0;background:#FFC530;transform-origin:0 50%;transform:scaleX(var(--f,0))}
.pr-en output{min-width:1.6em;text-align:right;font-variant-numeric:tabular-nums}
.pr-cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.pv-ui .pr-c{position:relative;overflow:hidden;min-height:72px;padding:8px 10px;border-radius:16px;background:#28426D;display:grid;align-content:center;justify-items:center;gap:2px;text-align:center}
.pr-c b{font-size:15px;font-weight:800;line-height:1.3}
.pr-c small{font-size:12.5px;color:#C8D6EC;font-variant-numeric:tabular-nums}
.pr-c kbd{position:absolute;left:8px;top:5px;font:700 11px/1 var(--sans);color:#C8D6EC}
.pr-c i{position:absolute;inset:0;background:rgb(6 12 26 / .5);transform-origin:50% 100%;transform:scaleY(0)}
.pr-c b,.pr-c small,.pr-c kbd{z-index:1}.pr-c b,.pr-c small{position:relative}.pr-c.no b,.pr-c.no small{opacity:.72}
.pr-c[aria-pressed=true]{background:var(--c);box-shadow:0 0 0 3px #F1F6FF}
.pr-c[aria-pressed=true] b,.pr-c[aria-pressed=true] small,.pr-c[aria-pressed=true] kbd{color:#0F1D33;opacity:1}
.pr-tip{margin:10px 4px 0;font-size:13px;line-height:1.5;color:#C8D6EC;text-align:center;min-height:20px}
.pr-pop{position:absolute;left:0;top:0;padding:3px 10px;border-radius:10px;background:rgb(16 30 54 / .92);font-size:14px;font-weight:800;white-space:nowrap}
.rs-ui.play .rs-say{bottom:auto;top:calc(104px + env(safe-area-inset-top));transform:translate(-50%,-8px)}.rs-ui.play .rs-say.on{transform:translate(-50%,0)}
.rs-ui.play .rs-tug-h small{font-size:20px;font-weight:800;color:var(--ink);font-variant-numeric:tabular-nums}
@media (max-width:720px){
  .pr-n .ring{width:50px;height:50px}.pr-n .ring::after{inset:6px}.pr-n .ring b{font-size:13px}.pr-n .nm{font-size:12px;padding:1px 6px}.pr-n .nm kbd,.pr-c kbd{display:none}
  .pr-dock{bottom:calc(34px + env(safe-area-inset-bottom));padding:10px;border-radius:20px}.pr-cards{gap:6px}.pv-ui .pr-c{padding:6px 4px;min-height:62px}.pr-c b{font-size:13.5px}
  .rs-ui.play .rs-btns{flex-direction:row}.rs-ui.play .rs-say{bottom:auto;top:calc(132px + env(safe-area-inset-top))}
}
@media (prefers-reduced-motion:reduce){.pr-n .ring{transition:none}}`;
document.head.appendChild(css);
const ui = document.createElement('div'); ui.className = 'pv-ui'; document.body.appendChild(ui);
const $q = s => ui.querySelector(s), $a = s => [...ui.querySelectorAll(s)];

let G = null, me = 'flow', foe = 'jam', level = 'easy', think = null, phase = 'off', acc = 0, N = [], roads = {}, sel = null, hover = -1, saved = [], stopCount = null, endAt = 0, over = null, pops = [], uiAt = 0, busyAt = 0, towers = {}, taken = null;
const DT = 1 / 30, col = l => l <= LANES.LO ? '#4CCB9F' : l >= LANES.HI ? '#F2A33A' : '#B1C2DD', word = l => l <= LANES.LO ? '順' : l >= LANES.HI ? '塞' : '中間';

/* ---------- 從真實路網挑九個路口 ----------
   先列出信義區附近所有三岔以上的路口，再試不同的中心點，找最接近 3×3 的一組。 */
let picked = null;
function pickNodes(){
  if (picked && picked.net === K.NET.from) return picked;
  const D = 430, C = K.NET.nodes.filter(n => n.e.size > 2 && Math.hypot(n.x, n.y) < 1500 && K.arms(n).length > 2), a = -BEAR * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
  let best = null, bs = 1e18;
  for (let ox = -500; ox <= 300; ox += 100) for (let oy = -300; oy <= 500; oy += 100) {
    const L = []; let s = Math.hypot(ox, oy) * 40;
    for (let i = 0; i < 9; i++) {
      const u = (i % 3 - 1) * D, v = (1 - Math.floor(i / 3)) * D, x = ox + u * cs - v * sn, y = oy + u * sn + v * cs; let b = null, bd = 1e9;
      for (const n of C) { const d = (n.x - x) ** 2 + (n.y - y) ** 2; if (d < bd && !L.some(m => Math.hypot(m.x - n.x, m.y - n.y) < 270)) { bd = d; b = n; } }
      if (!b) { s = 1e18; break; } s += bd; L.push(b);
    }
    if (s < bs) { bs = s; best = L; }
  }
  if (!best) return null;
  const road = {};
  for (let i = 0; i < 9; i++) { const T = K.tree(best[i], 2200); for (const j of GRID[i]) if (j > i) { const w = K.walk(T, best[j]); road[i + '-' + j] = w || [best[i], best[j]]; } }
  // 用最近的公車站牌當路口的名字，不重複
  const S = new Map(); for (const s of stopById.values()) { const q = xy([s.lng, s.lat]); if (Math.hypot(...q) < 2000 && !S.has(s.name)) S.set(s.name, []); if (S.has(s.name)) S.get(s.name).push(q); }
  const used = new Set(), names = best.map((n, i) => { let nm = '路口 ' + (i + 1), bd = 320; for (const [k, L] of S) { const short = k.replace(/[（(].*$/, '').replace(/^捷運(?=.{3})/, ''); if (used.has(short) || short.length > 8) continue; for (const q of L) { const d = Math.hypot(q[0] - n.x, q[1] - n.y); if (d < bd) { bd = d; nm = short; } } } used.add(nm); return nm; });
  return picked = { net: K.NET.from, list: best.map((n, i) => ({ x: n.x, y: n.y, node: n, name: names[i] })), road };
}
// 開局：四個偏塞、四個偏順、一個剛好在中間，加起來兩邊一樣多；現在真的比較多慢車的路口先塞
function startLevels(){
  const slow = R.stats.slow, w = N.map((n, i) => [slow.filter(b => Math.hypot(b.x - n.x, b.y - n.y) < 260).length + Math.random() * .9, i]).sort((a, b) => b[0] - a[0]), v = [];
  for (let i = 0; i < 4; i++) { const a = 8 + Math.random() * 14; v.push(50 + a, 50 - a); } v.push(50); v.sort((a, b) => b - a);
  const out = []; w.forEach((q, k) => { out[q[1]] = v[k]; }); return out;
}

/* ---------- 路口上的積木：數量跟著壅塞程度走 ---------- */
const want = l => Math.round(clamp((l - 28) / 72, 0, 1) * FULL * (phone() ? .6 : 1));
function piles(){
  for (const [i, n] of N.entries()) {
    n.b = n.b.map(b => b && (b.st === 'grow' || b.st === 'rest') && b.dieAt == null ? b : null);
    const T = towers[i], need = T && T.on ? 0 : want(G.S.nodes[i].l), have = n.b.filter(Boolean).length;
    if (have < need) for (let k = 0, c = 0; k < n.slot.length && c < Math.min(3, need - have); k++) if (!n.b[k]) { const s = n.slot[k]; n.b[k] = K.addBlock({ x: n.x + s[0], y: n.y + s[1], z: s[2], yaw: n.yaw + (Math.random() - .5) * .16 }); c++; if (c === 1) R.emit('block', { x: n.x, y: n.y, z: s[2], l: s[3] }); }
    if (have > need) for (let k = n.b.length - 1, c = 0; k >= 0 && c < Math.min(4, have - need); k--) if (n.b[k]) { c === 0 ? K.popBlock(n.b[k], .7) : n.b[k].dieAt = R.t; n.b[k] = null; c++; }
  }
}
function dropTower(i, big){
  const T = towers[i]; if (!T) return; delete towers[i]; let c = 0;
  for (const b of K.blocks()) if (b.tower === T.t && b.st !== 'dead') { if (c++ % (big ? 2 : 4) === 0) K.popBlock(b, 1.1); else b.dieAt = R.t + Math.random() * .3; }
}
const chainPath = L => { const pts = []; for (let i = 1; i < L.length; i++) { const a = L[i - 1], b = L[i], r = roads[Math.min(a, b) + '-' + Math.max(a, b)]; if (!r) continue; const q = K.nodePts(a < b ? r : [...r].reverse()); pts.push(...q.slice(pts.length ? 1 : 0)); } return pts.length > 1 ? new K.Path(pts) : null; };

/* ---------- 規則事件 → 畫面 ---------- */
function on(name, p){
  if (name === 'play') {
    const n = N[p.i], id = p.k.id, path = p.list.length > 1 ? chainPath(p.list) : null;
    if (id === 'convoy') K.MOVE.convoy(n.x, n.y);
    if (id === 'lane') K.MOVE.lane(n.x, n.y);
    if (id === 'green') { K.MOVE.green(n.x, n.y, { path: path || undefined, v: 420, need: 1e9 }); R.emit('hop', { x: n.x, y: n.y, radius: 420, power: .5 }); }
    if (id === 'ribbon') K.MOVE.ribbon(n.x, n.y, { path: path || undefined });
    if (id === 'knot') R.emit('knot', { x: n.x, y: n.y });
    if (id === 'fence') { const A = K.arms(n.node); n.f = (A.length ? A : [0, Math.PI]).map(a => K.fence(n.x + Math.cos(a) * 52, n.y + Math.sin(a) * 52, a + Math.PI / 2)); R.emit('fence', { x: n.x, y: n.y }); }
    if (id === 'rain') { const x = p.list.reduce((s, j) => s + N[j].x, 0) / p.list.length, y = p.list.reduce((s, j) => s + N[j].y, 0) / p.list.length; K.startRain(x, y, 430, p.k.dur); }
    if (id === 'tower') { dropTower(p.i); towers[p.i] = { t: K.buildTower(n.x, n.y, phone() ? 6 : 8, 3, p.k.wait, false), at: G.S.t + p.k.wait }; }
    if (p.side === foe) pop(p.i, `電腦：${p.k.name}`, foe); else pop(p.i, p.k.name, me);
  }
  if (name === 'take' && p.side && R.t > .5) { R.emit('hop', { x: N[p.i].x, y: N[p.i].y, radius: 240, power: .35 }); }
  if (name === 'tower') { const T = towers[p.i], n = N[p.i]; if (T) { T.on = true; T.until = G.S.t + 9; T.t.sqAt = R.t; } R.emit('settle', { x: n.x, y: n.y }); R.emit('hop', { x: n.x, y: n.y, radius: 520, power: .8 }); K.shake(4, .5); }
  if (name === 'fall') { dropTower(p.i, true); pop(p.i, '高塔倒了', 'flow'); }
  if (name === 'hot') K.say('最後 30 秒，能量回得更快', 2.6);
  if (name === 'over') finish(p);
}
function pop(i, s, side){ const e = document.createElement('div'); e.className = 'pr-pop'; e.textContent = s; e.style.color = side === 'flow' ? '#7FE3BF' : '#FFC27A'; ui.appendChild(e); pops.push({ e, i, t0: performance.now() }); }

/* ---------- 介面 ---------- */
function build(){
  const c = me === 'flow' ? '#4CCB9F' : '#F2A33A';
  ui.innerHTML = `<svg class="pr-links" aria-hidden="true">${Object.keys(roads).map(k => `<path data-l="${k}"/>`).join('')}</svg>
${N.map((n, i) => `<button type="button" class="pr-n" data-n="${i}"><span class="ring"><b></b></span><span class="nm"><kbd>${NK[i].toUpperCase()}</kbd>${n.name}</span></button>`).join('')}
<div class="pr-dock" style="--c:${c}"><div class="pr-en"><span>能量</span><div class="pr-pips" aria-hidden="true">${'<i></i>'.repeat(LANES.MAX)}</div><output></output></div>
<div class="pr-cards" role="toolbar" aria-label="招式">${LANES.CARDS[me].map((k, i) => `<button type="button" class="pr-c" data-c="${k.id}" aria-pressed="false" title="${k.tip}"><kbd>${i + 1}</kbd><b>${k.name}</b><small></small><i></i></button>`).join('')}</div><p class="pr-tip"></p></div>`;
  for (const n of N) { n.el = $q(`[data-n="${N.indexOf(n)}"]`); n.ring = n.el.querySelector('.ring'); n.txt = n.el.querySelector('b'); n.cache = ''; }
  choose(LANES.CARDS[me][0].id); layout(); hud();
}
function choose(id){ sel = id; for (const b of $a('.pr-c')) b.setAttribute('aria-pressed', String(b.dataset.c === id)); $q('.pr-tip').textContent = LANES.CARDS[me].find(k => k.id === id).tip; mark(); }
function mark(){   // 滑過路口時，標出這一招會影響到哪幾個
  const L = hover >= 0 && sel && phase === 'on' ? G.hits(me, sel, hover) : [];
  N.forEach((n, i) => n.el.classList.toggle('hit', L.includes(i)));
  for (const p of $a('.pr-links path')) { const [a, b] = p.dataset.l.split('-').map(Number); p.classList.toggle('hot', L.length > 1 && L.includes(a) && L.includes(b)); }
}
const WHY = { mana: '能量不夠', cd: '這招還在冷卻', gap: '' };
function put(i){
  if (phase !== 'on' || !sel) return;
  const w = G.play(me, sel, i); if (w) { if (WHY[w]) K.say(WHY[w], 1); } else { hud(); mark(); }
}
function hud(){
  const S = G.S, p = S[me];
  $a('.pr-pips i').forEach((e, i) => e.style.setProperty('--f', clamp(p.mana - i, 0, 1).toFixed(2))); $q('.pr-en output').textContent = Math.floor(p.mana);
  for (const b of $a('.pr-c')) { const k = LANES.CARDS[me].find(c => c.id === b.dataset.c), cd = p.cd[k.id] || 0; b.classList.toggle('no', cd > 0 || p.mana < k.cost); b.querySelector('small').textContent = cd > .05 ? cd.toFixed(1) + ' 秒' : `能量 ${k.cost}`; b.querySelector('i').style.transform = `scaleY(${(cd / k.cd).toFixed(3)})`; }
  N.forEach((n, i) => {
    const s = S.nodes[i], v = Math.round(s.l), h = s.hold ? s.hold.side : '', w = S.towers.find(t => t.i === i), key = v + h + (w ? (w.at - S.t).toFixed(1) : '');
    if (key === n.cache) return; n.cache = key;
    n.ring.style.setProperty('--v', v); n.ring.style.setProperty('--c', col(s.l)); n.txt.textContent = word(s.l);
    n.el.classList.toggle('hold', !!h); if (h) n.ring.style.setProperty('--h', h === 'flow' ? '#4CCB9F' : '#F2A33A');
    let e = n.el.querySelector('.warn'); if (w && !e) { e = document.createElement('span'); e.className = 'warn'; n.el.appendChild(e); } if (e) w ? e.textContent = `高塔 ${Math.max(0, w.at - S.t).toFixed(1)} 秒` : e.remove();
    n.el.setAttribute('aria-label', `${n.name}，${word(s.l)}，壅塞 ${v}%`);
  });
  const c = G.count(); K.tug(S.tug / 100); K.$q('.rs-tug-h small').textContent = Math.max(0, Math.ceil(LANES.TIME - S.t));
  K.$q('.rs-tug p').textContent = `車流佔 ${c.flow} 個路口，壅塞佔 ${c.jam} 個。佔得多的一方會一直把條子推過去`;
}
function fit(){
  const H = innerHeight, W = innerWidth, top = phone() ? 170 : 150, bot = phone() ? 260 : 260,   // 上面有條子和提示，下面有卡片和路口的名字
     pitch = phone() ? 12 : 46, cs = Math.cos(pitch * Math.PI / 180);
  const a = BEAR * Math.PI / 180, X = N.map(n => n.x * Math.cos(a) - n.y * Math.sin(a)), Y = N.map(n => n.x * Math.sin(a) + n.y * Math.cos(a));
  const w = Math.max(...X) - Math.min(...X), h = Math.max(...Y) - Math.min(...Y), mpp = Math.max(w / (W - (phone() ? 96 : 260)), h * cs * 1.12 / Math.max(180, H - top - bot));
  const cx = (Math.max(...X) + Math.min(...X)) / 2, cy = (Math.max(...Y) + Math.min(...Y)) / 2 - (bot - top) / 2 * mpp / cs;
  return { center: ll(cx * Math.cos(a) + cy * Math.sin(a), -cx * Math.sin(a) + cy * Math.cos(a)), zoom: Math.log2(78271.5 * Math.cos(25.04 * Math.PI / 180) / mpp), pitch, bearing: BEAR };
}
function layout(){
  N.forEach(n => { const q = map.project(ll(n.x, n.y)); n.px = q.x; n.py = q.y; if (n.el) n.el.style.transform = `translate(${q.x.toFixed(1)}px,${q.y.toFixed(1)}px) translate(-50%,8px)`; });
  for (const p of $a('.pr-links path')) p.setAttribute('d', 'M' + roads[p.dataset.l].map(n => { const q = map.project(ll(n.x, n.y)); return q.x.toFixed(1) + ' ' + q.y.toFixed(1); }).join('L'));
}
const resize = () => { if (phase !== 'off') { map.resize(); map.jumpTo(fit()); layout(); } };

ui.addEventListener('click', e => {
  const n = e.target.closest('[data-n]'), c = e.target.closest('[data-c]');
  if (c) choose(c.dataset.c); if (n) put(+n.dataset.n);
  if (e.detail && document.activeElement && ui.contains(document.activeElement)) document.activeElement.blur();
});
const over1 = e => { const n = e.target.closest && e.target.closest('[data-n]'), i = n ? +n.dataset.n : -1; if (i !== hover) { hover = i; if (phase !== 'off') mark(); } };
ui.addEventListener('pointerover', over1); ui.addEventListener('focusin', over1);
ui.addEventListener('pointerleave', () => { hover = -1; if (phase !== 'off') mark(); });
function keydown(e){
  if (phase === 'off' || PLAY_UI.open || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const k = e.key.toLowerCase(), i = +k - 1, n = NK.indexOf(k);
  if (LANES.CARDS[me][i]) { choose(LANES.CARDS[me][i].id); e.preventDefault(); }
  if (n >= 0) { put(n); e.preventDefault(); }
}

/* ---------- 每一格 ---------- */
function tick(dt, dtReal){
  if (phase === 'on') { acc = Math.min(acc + dtReal, .15); while (acc >= DT && phase === 'on') { acc -= DT; think(); G.step(DT); } }
  const now = performance.now();
  if (now - busyAt > 70) { busyAt = now; piles();
    N.forEach((n, i) => { if (n.f && !(G.S.nodes[i].hold && G.S.nodes[i].hold.side === 'jam')) { n.f.forEach(f => { if (f.out == null) f.popAt = R.t; }); n.f = null; } });
    for (const i in towers) { const T = towers[i]; if (T.on && (G.S.t > T.until || G.S.nodes[i].l < 55)) dropTower(+i, true); } }
  if (now - uiAt > 60 && phase !== 'card') { uiAt = now; hud(); if (hover >= 0) mark(); }
  pops = pops.filter(p => { const u = (now - p.t0) / 1300; if (u >= 1) { p.e.remove(); return false; } p.e.style.transform = `translate(${N[p.i].px.toFixed(0)}px,${(N[p.i].py - 34 - 26 * u).toFixed(1)}px) translate(-50%,-50%)`; p.e.style.opacity = u > .7 ? ((1 - u) / .3).toFixed(2) : 1; return true; });
  if (phase === 'end' && now > endAt) { phase = 'card'; card(); }
}

/* ---------- 開始、結束 ---------- */
const HAND = ['dragPan', 'dragRotate', 'scrollZoom', 'touchZoomRotate', 'touchPitch', 'doubleClickZoom', 'keyboard', 'boxZoom'];
function begin(){
  const P = pickNodes();
  if (!P) { setTimeout(() => R.stop(false), 0); return; }
  roads = P.road; N = P.list.map(n => { const o = [...n.node.e.keys()][0], yaw = Math.atan2(o.y - n.y, o.x - n.x); return { ...n, yaw, slot: K.pileSlots(FULL, yaw), b: [], f: null }; });
  G = PR.lanes({ on, start: startLevels() }); think = G.bot(foe, level); over = null; phase = 'count'; acc = 0; pops = []; towers = {}; hover = -1;
  saved = HAND.filter(h => map[h] && map[h].isEnabled()); saved.forEach(h => map[h].disable());
  addEventListener('keydown', keydown); addEventListener('resize', resize); map.on('move', layout);
  build(); ui.classList.add('on');
  const v = fit(); R.reduce ? map.jumpTo(v) : map.easeTo({ ...v, duration: 1300, essential: true });
  // 高樓先蹲下，才看得到路口；換底圖後樓房是陸續載進來的，所以多叫幾次
  for (const s of [0, .8, 1.8, 3, 5, 9]) K.later(s, () => R.emit('duck', { x: N[4].x, y: N[4].y, radius: 1900, max: 30 }));
  K.say('現在慢車比較多的路口先塞起來了', 2.4);
  stopCount = PLAY_UI.count(ui, () => { if (phase === 'count') { phase = 'on'; K.say(phone() ? '先點一張牌，再點路口' : '數字鍵選牌，再點路口（或按路口上的字母）', 3.4); } });
}
function finish(p){
  over = p; phase = 'end'; endAt = performance.now() + (R.reduce ? 700 : 2400); hud();
  for (const i of Object.keys(towers)) dropTower(+i, true);
  if (p.win === 'flow') { K.glowOnce(.25); G.S.nodes.forEach(n => { n.l = Math.min(n.l, 20); }); R.emit('hop', { x: N[4].x, y: N[4].y, radius: 1200, power: 1 }); }
  if (p.win === 'jam') { G.S.nodes.forEach(n => { n.l = Math.max(n.l, 90); }); K.shake(6, .8); }
  taken = G.count(); K.say(p.win === 'draw' ? '平手' : `${NAME[p.win]}贏了`, 2.2);
}
function card(){
  const S = G.S, win = over.win, sum = s => Object.values(S[s].used).reduce((a, b) => a + b, 0), top = s => { const e = Object.entries(S[s].used).sort((a, b) => b[1] - a[1])[0]; return e ? `${LANES.CARDS[s].find(k => k.id === e[0]).name} ${e[1]} 次` : '沒有'; };
  const share = s => Math.round(s === 'flow' ? S.tug : 100 - S.tug) + '%', go = (s, l) => () => { R.stop(false); launch(s, l); };
  PLAY_UI.result({
    title: win === 'draw' ? '平手' : win === me ? '你贏了' : '電腦贏了',
    sum: `${over.ko ? `${Math.round(S.t)} 秒就把條子推到底` : '時間到，看條子偏哪一邊'}。你用${NAME[me]}，電腦用${NAME[foe]}（${LEVELS[level].name}）。`,
    rows: [['條子的比例', share(me), share(foe)], ['出牌次數', sum(me), sum(foe)], ['最常出的牌', top(me), top(foe)]],
    tip: win === me ? (level === 'hard' ? '' : `可以試試難度「${level === 'easy' ? '普通' : '困難'}」。`) : '圈圈變色才算佔到，先顧快要變色的路口最划算。能量滿了就不會再回，不要一直存著。',
    again: go(me, level), swap: go(foe, level), menu: () => { R.stop(false); menu(); }, quit: () => R.stop(false)
  });
}
function end(){
  phase = 'off'; if (stopCount) stopCount(); stopCount = null; removeEventListener('keydown', keydown); removeEventListener('resize', resize); map.off('move', layout);
  saved.forEach(h => map[h].enable()); saved = []; ui.classList.remove('on'); ui.innerHTML = ''; pops = []; K.$q('.rs-tug-h small').textContent = ''; PLAY_UI.shut();
}
function launch(side, lv){ me = side; foe = OTHER[side]; level = lv; R.enterPlay({ begin, tick, end, esc(){ R.stop(false); } }); }
function menu(){
  const mv = s => LANES.CARDS[s].map(k => ({ name: k.name, tip: `${k.tip}。能量 ${k.cost}` }));
  PLAY_UI.setup({ key: 'rush', title: '尖峰對決', how: `搶信義區的九個路口，${LANES.TIME} 秒。佔的路口比較多，上面的條子就會往你這邊推，推到底直接贏，時間到就看偏哪邊。`,
    sides: [{ id: 'flow', name: '車流', color: '#1FAE7F', desc: '把路口疏通。塞死的路口用綠燈連線最有效。', moves: mv('flow') }, { id: 'jam', name: '壅塞', color: '#F2A33A', desc: '把路口塞住。高塔很痛，但蓋好前會被對手推倒。', moves: mv('jam') }],
    start: launch });
}
R.playMenu = menu; R.playDebug = () => ({ phase, S: G && G.S, G, me, level, put, choose, N });

const first = document.getElementById('rsShow');
if (first) { const b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.id = 'rsPlay'; b.textContent = '跟電腦對打'; first.parentNode.insertBefore(b, first); first.textContent = '看 60 秒演出';
  const lab = first.closest('.rs-two').previousElementSibling; if (lab) lab.textContent = '尖峰對決：車流對壅塞（有音效）';
  b.addEventListener('click', () => { if (R.running || (window.BATTLE && BATTLE.running)) return; if (!buses.length) { const n = document.getElementById('rsNote'); n.hidden = false; setTimeout(() => { n.hidden = true; }, 4000); return; } menu(); }); }

// map.html?play=duel 或 ?play=rush：資料載好就直接打開選單
const q = new URLSearchParams(location.search).get('play');
if (q === 'duel' || q === 'rush') { const t = setInterval(() => { if (!buses.length || !styleReady() || document.querySelector('.intro:not([hidden])')) return; clearInterval(t); q === 'duel' ? BATTLE.playMenu && BATTLE.playMenu() : menu(); }, 400); }
})();
