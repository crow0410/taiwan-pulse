/* 信義區對決：跟電腦對打。
   規則、傷害、電腦對手都在 fx-play-rules.js；這裡負責把規則發生的事換成現有的招式畫面、
   畫地上的預告圈、血條和按鈕，還有鍵盤、滑鼠、觸控。 */
(() => {
'use strict';
const BT = window.BATTLE, PR = window.PLAY_RULES; if (!BT || !PR) return;
const { DUEL, FOE, LEVELS } = PR;
const C0 = [121.5604, 25.0392];   // 場地中心：國父紀念館和市政府之間，101 剛好在背景
const BEAR = 155, RAD = Math.PI / 180, Z = 62;
const NAME = { blue: '五條悟', red: '宿儺' }, COL = { blue: [120, 195, 255], red: [255, 96, 84] };
const KEYS = ['1', '2', '3', '4', '5', '6', '7'];
const ll = (x, y) => BT.off(C0, x, y), l3 = (x, y, z = Z) => [...ll(x, y), z];
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, k) => a + (b - a) * k;
const phone = () => innerWidth <= 720;

/* ---------- 介面 ---------- */
const css = document.createElement('style');
css.textContent = `
.pv-ui{position:fixed;inset:0;z-index:41;pointer-events:none;display:none;font-family:var(--sans);color:#F1F6FF}
.pv-ui.on{display:block}
.pd-top{position:absolute;top:calc(12px + env(safe-area-inset-top));left:14px;right:14px;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:14px;align-items:start}
.pd-f{padding:10px 14px 12px;border-radius:18px;background:rgb(16 30 54 / .9)}
.pd-f h2{margin:0 0 6px;display:flex;align-items:baseline;gap:8px;font-size:16px;font-weight:800;line-height:1.3;white-space:nowrap}
.pd-f h2 small{font-size:12.5px;font-weight:700;color:#C8D6EC}
.pd-f h2 output{margin-left:auto;font-size:15px;font-variant-numeric:tabular-nums}
.pd-f.red h2{flex-direction:row-reverse}.pd-f.red h2 output{margin-left:0;margin-right:auto}
.pd-bar{position:relative;height:16px;border-radius:8px;background:#0B1526;overflow:hidden}
.pd-bar i{position:absolute;inset:0;border-radius:8px;transform-origin:0 50%}
.pd-f.red .pd-bar i{transform-origin:100% 50%}
.pd-bar .lag{background:#F1F6FF;transition:transform .5s .25s ease-out}
.pd-bar .hp{background:var(--c)}
.pd-mid{display:grid;justify-items:center;gap:6px}
.pd-time{min-width:64px;padding:6px 10px;border-radius:16px;background:rgb(16 30 54 / .9);font-size:26px;font-weight:800;line-height:1.2;text-align:center;font-variant-numeric:tabular-nums}
.pd-btns{display:flex;gap:6px;pointer-events:auto}
.pd-btns button{min-width:44px;height:44px;padding:0 12px;border-radius:14px;background:rgb(16 30 54 / .9);font-size:14px;font-weight:700;display:flex;align-items:center;justify-content:center}
.pd-dock{position:absolute;left:50%;bottom:calc(14px + env(safe-area-inset-bottom));transform:translateX(-50%);pointer-events:auto;padding:12px;border-radius:24px;background:rgb(16 30 54 / .93);max-width:calc(100vw - 20px)}
.pd-en{display:flex;align-items:center;gap:10px;margin:0 2px 10px;font-size:13px;font-weight:700}
.pd-en .pd-bar{flex:1;height:10px}.pd-en .pd-bar i{background:#FFC530}
.pd-en output{min-width:2.2em;text-align:right;font-variant-numeric:tabular-nums}
.pd-row{display:flex;gap:7px}
.pd-k{position:relative;overflow:hidden;width:84px;height:66px;border-radius:16px;background:#28426D;text-align:center;display:grid;align-content:center;gap:1px}
.pd-k b{font-size:15px;font-weight:800;line-height:1.25;white-space:nowrap}
.pd-k small{font-size:12px;color:#C8D6EC;font-variant-numeric:tabular-nums}
.pd-k kbd{position:absolute;left:7px;top:4px;font:700 11px/1 var(--sans);color:#C8D6EC}
.pd-k i{position:absolute;inset:0;background:rgb(6 12 26 / .5);transform-origin:50% 100%;transform:scaleY(0)}
.pd-k b,.pd-k small,.pd-k kbd{z-index:1}.pd-k b,.pd-k small{position:relative}.pd-k.no b,.pd-k.no small,.pd-k.no kbd{opacity:.72}
.pd-k:not(.no){box-shadow:inset 0 0 0 2px var(--c)}
.pd-k:not(.no):active{transform:translateY(1px)}
.pd-k.hot{background:#FFC530;box-shadow:none}.pd-k.hot b,.pd-k.hot small,.pd-k.hot kbd{color:#17324D}
.pd-k.bad{animation:pdbad .25s}
@keyframes pdbad{25%{transform:translateX(-4px)}75%{transform:translateX(4px)}}
.pd-say{position:absolute;left:50%;bottom:calc(150px + env(safe-area-inset-bottom));transform:translateX(-50%);width:max-content;max-width:calc(100vw - 32px);padding:8px 16px;border-radius:14px;background:rgb(16 30 54 / .9);font-size:15px;font-weight:700;text-align:center;opacity:0;transition:opacity .2s}
.pd-say.on{opacity:1}
.pd-n{position:absolute;left:0;top:0;font-size:26px;font-weight:800;line-height:1;text-shadow:0 2px 0 rgb(6 12 26 / .8),0 0 8px rgb(6 12 26 / .7);will-change:transform}
.pd-tag{position:absolute;left:0;top:0;padding:2px 8px;border-radius:8px;font-size:12.5px;font-weight:800;line-height:1.4;background:rgb(16 30 54 / .88);white-space:nowrap}
@media (max-width:720px){
  .pd-top{gap:8px;left:8px;right:8px;top:calc(8px + env(safe-area-inset-top))}
  .pd-f{padding:8px 10px 10px;border-radius:14px}.pd-f h2{font-size:14px;gap:5px;margin-bottom:4px}.pd-f h2 small{font-size:12px}.pd-f h2 small span{display:none}.pd-f h2 output{font-size:13px}.pd-bar{height:12px}
  .pd-time{font-size:20px;min-width:52px;padding:4px 8px}.pd-btns{gap:4px}.pd-btns button{padding:0 8px;font-size:13px}
  .pd-dock{left:8px;right:8px;bottom:calc(34px + env(safe-area-inset-bottom));transform:none;padding:10px;border-radius:20px;max-width:none}
  .pd-row{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}.pd-k{width:auto;height:54px}.pd-k kbd{display:none}.pd-k b{font-size:14px}
  .pd-say{bottom:calc(214px + env(safe-area-inset-bottom));font-size:14px}
}
@media (prefers-reduced-motion:reduce){.pd-k.bad{animation:none}.pd-bar .lag{transition:none}}`;
document.head.appendChild(css);
const ui = document.createElement('div'); ui.className = 'pv-ui'; document.body.appendChild(ui);
const $q = s => ui.querySelector(s);

/* ---------- 一場比賽 ---------- */
let G = null, me = 'blue', foe = 'red', level = 'easy', think = null, phase = 'off', keys = new Set(), hold = null, cam = null, acc = 0, stopCount = null, endAt = 0, nums = [], sayT = 0, saved = [], stats = null, lastMove = [0, 1], tags = {}, over = null;
const DT = 1 / 60;

const say = (s, sec = 1.4) => { const e = $q('.pd-say'); clearTimeout(sayT); e.textContent = s; e.classList.add('on'); sayT = setTimeout(() => e.classList.remove('on'), sec * 1000); };
const WHY = { cd: '還在冷卻', energy: '咒力不夠', gauge: '領域量表還沒滿', stun: '被打到停頓中', busy: '還在出招' };

function build(){
  const bar = s => `<section class="pd-f ${s}" style="--c:rgb(${COL[s]})" aria-label="${NAME[s]}"><h2>${NAME[s]}<small>${s === me ? '你' : `電腦<span>・${LEVELS[level].name}</span>`}</small><output></output></h2><div class="pd-bar"><i class="lag"></i><i class="hp"></i></div></section>`;
  ui.innerHTML = `<div class="pd-top">${bar('blue')}<div class="pd-mid"><div class="pd-time" role="timer">${DUEL.TIME}</div><div class="pd-btns"><button type="button" data-b="mute"></button><button type="button" data-b="quit">結束</button></div></div>${bar('red')}</div>
<div class="pd-say" role="status"></div>
<div class="pd-dock" style="--c:rgb(${COL[me]})"><div class="pd-en"><span>咒力</span><div class="pd-bar"><i></i></div><output></output></div>
<div class="pd-row" role="toolbar" aria-label="招式">${DUEL.SKILLS[me].map((k, i) => `<button type="button" class="pd-k" data-k="${k.id}" title="${k.tip}"><kbd>${KEYS[i]}</kbd><b>${k.name}</b><small></small><i></i></button>`).join('')}<button type="button" class="pd-k" data-k="dash" title="往移動的方向衝一段，衝的瞬間打不到"><kbd>空白</kbd><b>閃身</b><small></small><i></i></button></div></div>`;
  tags = {}; for (const s of ['blue', 'red']) { const e = document.createElement('div'); e.className = 'pd-tag'; e.textContent = s === me ? '你' : NAME[s]; e.style.color = `rgb(${COL[s]})`; ui.appendChild(e); tags[s] = e; }
  mute(); hud();
}
const mute = () => { const b = $q('[data-b=mute]'); if (b) { b.textContent = BT.muted ? '開聲音' : '靜音'; b.setAttribute('aria-pressed', String(!!BT.muted)); } };
ui.addEventListener('click', e => {
  const k = e.target.closest('[data-k]'), b = e.target.closest('[data-b]');
  if (k) act(k.dataset.k);
  if (b && b.dataset.b === 'mute') { BT.toggleMute(); mute(); }
  if (b && b.dataset.b === 'quit') BT.stop(true);
  if (e.detail && document.activeElement && ui.contains(document.activeElement)) document.activeElement.blur();   // 滑鼠按完就放開焦點，空白鍵才不會又按到同一顆
});
function hud(){
  const S = G.S;
  for (const s of ['blue', 'red']) { const c = S[s], f = $q('.pd-f.' + s), v = `scaleX(${(c.hp / DUEL.HP).toFixed(4)})`; f.querySelector('.hp').style.transform = v; f.querySelector('.lag').style.transform = v; f.querySelector('output').textContent = Math.ceil(c.hp); }
  $q('.pd-time').textContent = Math.max(0, Math.ceil(DUEL.TIME - S.t));
  const c = S[me]; $q('.pd-en i').style.transform = `scaleX(${(c.en / DUEL.EN).toFixed(3)})`; $q('.pd-en output').textContent = Math.floor(c.en);
  for (const b of ui.querySelectorAll('.pd-k')) {
    const id = b.dataset.k, k = S.skills[me][id], sm = b.querySelector('small'), cd = id === 'dash' ? c.dashCd : c.cd[id] || 0, full = id === 'dash' ? DUEL.DASH.cd : k.cd || 1;
    const dom = k && k.kind === 'domain', cost = id === 'dash' ? DUEL.DASH.cost : k.cost, ok = dom ? c.g >= 100 : cd <= 0 && c.en >= cost;
    b.classList.toggle('no', !ok); b.classList.toggle('hot', !!dom && ok);
    const mix = id === 'push' && S.zones.some(z => z.side === me && z.k.id === 'pull' && !z.mixed && z.end > S.t + .85); if (id === 'push') b.classList.toggle('hot', mix && ok);
    sm.textContent = dom ? (ok ? '可以放了' : Math.floor(c.g) + '%') : cd > .05 ? cd.toFixed(1) + ' 秒' : mix ? '合成茈' : cost;
    b.querySelector('i').style.transform = `scaleY(${dom ? (1 - c.g / 100).toFixed(3) : (cd / full).toFixed(3)})`;
  }
}

/* ---------- 規則事件 → 畫面 ---------- */
const F = (n, p) => BT.fire(n, p);
function on(name, p){
  const P = (x, y, z) => l3(x, y, z);
  if (name === 'cast') {
    const k = p.k, c = BT.chars[p.side];
    c.sbPose = k.kind === 'domain' ? 'domain' : k.kind === 'line' && k.still ? 'charge' : 'attack'; c.poseUntil = BT.t + k.cast + (k.fly || 0) + .3;
    if (k.id !== 'slash') F('call', { side: p.side, pre: { push: '術式反轉', pull: '術式順轉', beam: '虛式', cleave: '術式', fire: '竈', domain: '領域展開' }[k.id] || '', name: k.name });
    if (k.id === 'beam') F('charge', { side: 'blue', pos: () => c.pos.slice(), dur: k.cast });
    if (k.kind === 'heal') F('heal', { side: p.side, dur: k.cast });
  }
  if (name === 'guard') { F('barrier', { side: p.side, pos: () => BT.chars[p.side].pos.slice(), radius: 62, dur: p.dur }); BT.chars[p.side].sbPose = 'guard'; BT.chars[p.side].poseUntil = BT.t + p.dur; }
  if (name === 'aura') { F('call', { side: p.side, pre: '', name: '斬擊結界' }); auraAt[p.side] = BT.t; }
  if (name === 'fly') {
    if (p.k.id === 'push') F('aka', { side: 'blue', b: P(p.x, p.y), dur: p.dur });
    if (p.k.id === 'fire') F('fire', { side: 'red', dur: p.dur, a: BT.chars.red.pos.slice(), b: P(p.x, p.y, 10) });
  }
  if (name === 'land') {
    const q = P(p.x, p.y, 0);
    if (p.k.id === 'push') { F('push', { side: 'blue', pos: P(p.x, p.y, 40), radius: p.r * 1.7, power: .7 }); F('shockwave', { pos: q, radius: p.r * 1.9, power: .6 }); }
    if (p.k.id === 'fire') { F('impact', { pos: P(p.x, p.y, 10), power: .7, by: 'fire' }); F('shockwave', { pos: q, radius: p.r * 1.5, power: .7 }); }
    if (p.k.id === 'cleave') {
      F('cleave', { side: 'red', pos: P(p.x, p.y, 55), size: p.r }); const a0 = Math.random() * 3.14;
      for (const da of [0, 1.57]) for (const o of [-45, 45]) { const cx = Math.cos(a0 + da), sy = Math.sin(a0 + da), x = p.x - sy * o, y = p.y + cx * o; F('cut', { width: 11, path: [ll(x - cx * 130, y - sy * 130), ll(x + cx * 130, y + sy * 130)] }); }
    }
  }
  if (name === 'field') F('pull', { side: 'blue', pos: ll(p.x, p.y), radius: p.r * 1.5, dur: p.dur });
  if (name === 'fuse') { F('hold', { pos: ll(p.x, p.y), until: BT.t + p.dur }); F('fuse', { side: 'blue', pos: P(p.x, p.y, 60), red: P(p.x + 60, p.y + 30, 60), dur: p.dur }); F('call', { side: 'blue', pre: '虛式', name: '茈' }); }
  if (name === 'mix') { F('purple', { side: 'blue', pos: P(p.x, p.y, 70), radius: p.r, dur: 1.6 }); F('shockwave', { pos: P(p.x, p.y, 0), radius: p.r * 1.8, power: .9 }); }
  if (name === 'line') {
    const e = Math.min(p.len, 1240), a = [p.x, p.y], b = [p.x + p.ux * e, p.y + p.uy * e];
    if (p.k.id === 'beam') { F('beam', { side: 'blue', width: p.k.r * 1.5, dur: 1.3, a: BT.chars.blue.pos.slice(), b: P(b[0], b[1], 40) }); F('shockwave', { pos: P(a[0], a[1], 0), radius: 240, power: .6 }); }
    else for (const s of [-1, 1]) { const ox = -p.uy * 20 * s, oy = p.ux * 20 * s; F('slash', { side: 'red', blocked: G.S.blue.guard > 0 && s > 0, a: P(a[0] + ox, a[1] + oy, 95), b: P(b[0] + ox, b[1] + oy, 4) }); if (s > 0) F('cut', { width: 12, path: [ll(...a), ll(...b)] }); }
  }
  if (name === 'melee') { F('blackflash', { side: p.side, pos: P(p.x, p.y), power: .7 }); F('shockwave', { pos: P(p.x, p.y, 0), radius: 260, power: .6 }); }
  if (name === 'domain') { p.z.vis = ll(p.x, p.y); F('domain', { side: p.side, kind: p.side === 'blue' ? 'dome' : 'open', pos: p.z.vis, radius: p.r, dur: p.dur }); }
  if (name === 'clash') { F('domainEnd', { pos: p.a.vis || ll(p.a.x, p.a.y) }); F('domainClash', { pos: P(p.x, p.y, 0), dur: 1.1 }); F('shockwave', { pos: P(p.x, p.y, 0), radius: 420, power: .9 }); say('領域對撞，兩邊抵銷'); }
  if (name === 'hit') { pop(p.who, '-' + Math.max(1, Math.round(p.dmg)), p.who === me ? '#FF9A92' : '#FFE08A'); if (p.who === me) { BT.shake(Math.min(16, 5 + p.dmg * .3), .4); BT.flash([255, 60, 50], .4, .7); } }
  if (name === 'block') { pop(p.who, '擋下', '#A6D8FF'); if (p.who === me) stats.block++; }
  if (name === 'miss') { if (S_miss(p.who)) pop(p.who, '閃過', '#B8F5D8'); }
  if (name === 'heal') { pop(p.side, '+' + Math.round(p.hp), '#8CF0BE'); }
  if (name === 'stop' && p.who === me) say('出招被打斷');
  if (name === 'dash') F('shockwave', { pos: l3(G.S[p.side].x, G.S[p.side].y, 0), radius: 90, power: .2 });
  if (name === 'over') finish(p);
}
const auraAt = {}, missAt = {};
const S_miss = who => { if (BT.t - (missAt[who] || -9) < .5) return false; missAt[who] = BT.t; return true; };
function pop(who, s, c){ const e = document.createElement('div'); e.className = 'pd-n'; e.textContent = s; e.style.color = c; ui.appendChild(e); nums.push({ e, who, x: G.S[who].x, y: G.S[who].y, t0: performance.now(), dx: (Math.random() - .5) * 40 }); }

/* ---------- 出招和移動 ---------- */
let queued = null;   // 還在出招或差一點點冷卻時按的招，先記住，0.4 秒內能放就放
function act(id, again){
  if (phase !== 'on') return;
  const c = G.S[me]; let w = null;
  if (id === 'dash') { const d = dirNow(), t = d ? [c.x + d[0] * 200, c.y + d[1] * 200] : [c.tx, c.ty], far = Math.hypot(t[0] - c.x, t[1] - c.y) > 8 ? t : [c.x + lastMove[0] * 200, c.y + lastMove[1] * 200];
    if (!G.dash(me, ...far)) w = c.dashCd > 0 ? 'cd' : c.en < DUEL.DASH.cost ? 'energy' : 'busy'; }
  else w = G.cast(me, id);
  if (!again) queued = null;
  if (w && again) return w;
  if (w === 'busy' || w === 'stun' || w === 'cd' && (id === 'dash' ? c.dashCd : c.cd[id]) < .4) { queued = { id, until: G.S.t + .4 }; return w; }
  if (w) { const b = $q(`[data-k=${id}]`); b.classList.remove('bad'); void b.offsetWidth; b.classList.add('bad'); if (WHY[w]) say(WHY[w], .9); }
}
// 方向鍵和 WASD 都是照畫面的上下左右
function dirNow(){
  let r = 0, u = 0; if (keys.has('w') || keys.has('arrowup')) u++; if (keys.has('s') || keys.has('arrowdown')) u--; if (keys.has('d') || keys.has('arrowright')) r++; if (keys.has('a') || keys.has('arrowleft')) r--;
  if (!r && !u) return null; const L = Math.hypot(r, u), a = BEAR * RAD; r /= L; u /= L; return [Math.sin(a) * u + Math.cos(a) * r, Math.cos(a) * u - Math.sin(a) * r];
}
const MOVEK = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);
function keydown(e){
  if (phase === 'off' || PLAY_UI.open || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (MOVEK.has(k)) { keys.add(k); hold = null; e.preventDefault(); return; }
  if (e.repeat) return;
  const typing = document.activeElement && ui.contains(document.activeElement);
  if (k === ' ' && !typing) { act('dash'); e.preventDefault(); }
  const i = KEYS.indexOf(k); if (i >= 0 && DUEL.SKILLS[me][i]) { act(DUEL.SKILLS[me][i].id); e.preventDefault(); }
  if (k === 'm') { BT.toggleMute(); mute(); }
}
const keyup = e => {
  const k = e.key.toLowerCase(); if (!keys.delete(k)) return;
  if (phase === 'on' && !dirNow()) { const c = G.S[me]; G.move(me, c.x, c.y); }
};
const box = map.getCanvasContainer();
const ground = e => { const r = box.getBoundingClientRect(), p = map.unproject([e.clientX - r.left, e.clientY - r.top]); return [(p.lng - C0[0]) * KX, (p.lat - C0[1]) * KY]; };
const pdown = e => { if (!e.isPrimary || phase === 'off') return; hold = [e.clientX, e.clientY]; if (phase === 'on') G.move(me, ...ground(e)); };
const pmove = e => { if (hold && e.isPrimary) hold = [e.clientX, e.clientY]; };
const pup = () => { hold = null; };
const blur = () => { keys.clear(); hold = null; };

/* ---------- 每一格 ---------- */
function place(){
  for (const s of ['blue', 'red']) { const c = G.S[s], b = BT.chars[s]; b.goal = l3(c.x, c.y); }
}
function tick(dt, dtReal){
  if (phase === 'on') {
    const d = dirNow(), c = G.S[me];
    if (d) { lastMove = d; G.move(me, c.x + d[0] * 90, c.y + d[1] * 90); }
    else if (hold) { const t = ground({ clientX: hold[0], clientY: hold[1] }); G.move(me, ...t); const L = Math.hypot(t[0] - c.x, t[1] - c.y); if (L > 12) lastMove = [(t[0] - c.x) / L, (t[1] - c.y) / L]; }
    if (queued && (G.S.t > queued.until || !act(queued.id, true))) queued = null;
    acc = Math.min(acc + dt, .12);
    while (acc >= DT && phase === 'on') { acc -= DT; think(DT); G.step(DT); }
    if (G) hud();
  }
  place(); camera(dtReal); overlayTags();
  if (phase === 'end' && performance.now() > endAt) { phase = 'card'; card(); }
}
function camera(dtReal){
  const a = G.S[me], b = G.S[foe], d = Math.hypot(a.x - b.x, a.y - b.y), k = 1 - Math.exp(-dtReal / .28), a0 = BEAR * RAD;
  const span = Math.max(300, d), low = phone() ? 120 : 70;   // 畫面下方有按鈕，所以把兩個人往上放一點
  const tgt = { x: lerp(a.x, b.x, .46) - Math.sin(a0) * low * span / 400, y: lerp(a.y, b.y, .46) - Math.cos(a0) * low * span / 400, zoom: clamp((phone() ? 14.9 : 16.05) - Math.log2(span / 300) * .8 + Math.log2(clamp(innerHeight / 760, .7, 1.4)), 14, 16.6) };
  if (!cam) cam = { ...tgt }; else { cam.x = lerp(cam.x, tgt.x, k); cam.y = lerp(cam.y, tgt.y, k); cam.zoom = lerp(cam.zoom, tgt.zoom, k * .6); }
  BT.look({ center: ll(cam.x, cam.y), zoom: cam.zoom, pitch: 52, bearing: BEAR });
}
function overlayTags(){
  const now = performance.now(), px = Math.pow(2, map.getZoom()) / 65536 * 34;
  for (const s of ['blue', 'red']) { const q = map.project(ll(G.S[s].x, G.S[s].y)); tags[s].style.transform = `translate(${q.x.toFixed(1)}px,${(q.y + 12).toFixed(1)}px) translate(-50%,0)`; }
  nums = nums.filter(n => { const u = (now - n.t0) / 900; if (u >= 1) { n.e.remove(); return false; } const q = map.project(ll(n.x, n.y)); n.e.style.transform = `translate(${(q.x + n.dx).toFixed(1)}px,${(q.y - 50 - px - 46 * (1 - (1 - u) ** 2)).toFixed(1)}px) translate(-50%,-50%) scale(${(1 + .5 * Math.max(0, 1 - u * 5)).toFixed(2)})`; n.e.style.opacity = u > .65 ? ((1 - u) / .35).toFixed(2) : 1; return true; });
}

/* ---------- 地上的預告圈 ----------
   對手的招：紅底實心圈，裡面的圈長到跟外圈一樣大的時候就打下來。自己的招：只畫外框。 */
const FLAT = { depthCompare: 'always', depthWriteEnabled: false };
const MARK = { blue: [140, 205, 255], red: [255, 150, 90] };
BT.addLayers(c => {
  if (!BT.play || !G || phase === 'off') return null;
  const S = G.S, disc = [], ring = [], poly = [], link = [];
  const P = (x, y, z = 2) => [...ll(x, y), z];
  ring.push({ p: P(0, 0), r: DUEL.R + 24, c: [255, 255, 255, 70], w: 3 });
  const warn = (side, x, y, r, u) => {
    const bad = side !== me;
    if (bad) { disc.push({ p: P(x, y), r, c: [255, 40, 50, 60] }, { p: P(x, y), r: r * clamp(u, 0, 1), c: [255, 40, 50, 80] }); ring.push({ p: P(x, y), r, c: [255, 90, 90, 255], w: 5 }); }
    else ring.push({ p: P(x, y), r, c: [...MARK[side], 210], w: 3 }, { p: P(x, y), r: r * clamp(u, 0, 1), c: [...MARK[side], 120], w: 2 });
  };
  const lane = (side, l, r, u) => { const nx = -l.uy * r, ny = l.ux * r, e = l.len, q = (k, n) => P(l.x + l.ux * e * k + nx * n, l.y + l.uy * e * k + ny * n), bad = side !== me;
    poly.push({ g: [q(0, -1), q(1, -1), q(1, 1), q(0, 1)], c: bad ? [255, 40, 50, 80] : [...MARK[side], 30], l: bad ? [255, 90, 90, 255] : [...MARK[side], 210] });
    if (bad) poly.push({ g: [q(0, -u), q(1, -u), q(1, u), q(0, u)], c: [255, 40, 50, 80], l: [0, 0, 0, 0] }); };
  for (const s of ['blue', 'red']) {
    const o = S[s], q = o.cast;
    ring.push({ p: P(o.x, o.y), r: DUEL.BODY, c: s === me ? [255, 255, 255, 255] : [...COL[s], 255], w: s === me ? 5 : 3 });
    link.push({ a: P(o.x, o.y), b: P(o.x, o.y, Z - 10), c: [...COL[s], 150] });
    if (o.aura > 0) { const r = S.skills[s].cage.r; warn(s, o.x, o.y, r, 1); for (let i = 0; i < 7; i++) { const t = BT.t * 5 + i * 1.7, f = Math.floor(t) * 2.4 + i * 1.3, h = r * .9, a = [o.x + Math.cos(f) * h, o.y + Math.sin(f) * h], b = [o.x + Math.cos(f + 2.5) * h, o.y + Math.sin(f + 2.5) * h]; link.push({ a: P(...a, 70), b: P(...b, 10), c: [255, 225, 220, Math.round(230 * (1 - t % 1))] }); } }
    if (!q || q.k.kind === 'heal') continue;
    const land = q.at + (q.k.fly || 0), u = (S.t - q.t0) / (land - q.t0);
    if (q.k.kind === 'melee') warn(s, o.x, o.y, q.k.range + q.k.lunge, u);
    else if (q.k.kind === 'line') lane(s, q.line || G.lineOf(o, q.k, q), q.k.r, clamp(u, 0, 1));
    else warn(s, q.x, q.y, q.mix ? DUEL.MIX.r : q.k.r, u);
  }
  for (const z of S.zones) {
    if (z.wait) { const total = z.k.cast + (z.k.fly || 0); warn(z.side, z.x, z.y, z.mix ? DUEL.MIX.r : z.r, 1 - (z.land - S.t) / total); }
    else if (z.boom) warn(z.side, z.x, z.y, z.r, 1 - (z.boom - S.t) / DUEL.MIX.delay);
    else if (S.t < z.end) ring.push({ p: P(z.x, z.y), r: z.r, c: z.side === me ? [...MARK[z.side], 210] : [255, 90, 90, 255], w: 5 });
  }
  const own = S[me]; if (Math.hypot(own.tx - own.x, own.ty - own.y) > 14 && !dirNow()) ring.push({ p: P(own.tx, own.ty), r: 9, c: [255, 255, 255, 200], w: 3 });
  const base = { positionFormat: 'XYZ', pickable: false, parameters: FLAT };
  return [
    new deck.ScatterplotLayer({ id: 'bp-disc', ...base, data: disc, getPosition: d => d.p, getRadius: d => d.r, radiusUnits: 'meters', getFillColor: d => d.c, stroked: false }),
    new deck.PolygonLayer({ id: 'bp-lane', ...base, data: poly, getPolygon: d => d.g, getFillColor: d => d.c, getLineColor: d => d.l, lineWidthUnits: 'pixels', getLineWidth: 3, stroked: true, filled: true }),
    new deck.ScatterplotLayer({ id: 'bp-ring', ...base, data: ring, getPosition: d => d.p, getRadius: d => d.r, radiusUnits: 'meters', filled: false, stroked: true, getLineColor: d => d.c, getLineWidth: d => d.w, lineWidthUnits: 'pixels' }),
    new deck.LineLayer({ id: 'bp-link', ...base, data: link, getSourcePosition: d => d.a, getTargetPosition: d => d.b, getColor: d => d.c, getWidth: 2.5, widthUnits: 'pixels' })
  ];
}, 'over');

/* ---------- 開始、結束 ---------- */
const HAND = ['dragPan', 'dragRotate', 'scrollZoom', 'touchZoomRotate', 'touchPitch', 'doubleClickZoom', 'keyboard', 'boxZoom'];
function begin(){
  G = PR.duel({ on }); think = G.bot(foe, level); over = null; phase = 'count'; acc = 0; cam = null; queued = null; nums = []; keys.clear(); hold = null; stats = { block: 0 }; lastMove = [0, 1];
  // 開場左右站開：照畫面的左右，不是照東西
  const a = BEAR * RAD; for (const [s, k] of [['blue', -1], ['red', 1]]) { const c = G.S[s]; c.x = c.tx = Math.cos(a) * 210 * k; c.y = c.ty = -Math.sin(a) * 210 * k; }
  saved = HAND.filter(h => map[h] && map[h].isEnabled()); saved.forEach(h => map[h].disable()); map.stop(); box.style.touchAction = 'none';
  addEventListener('keydown', keydown); addEventListener('keyup', keyup); addEventListener('blur', blur);
  box.addEventListener('pointerdown', pdown); addEventListener('pointermove', pmove); addEventListener('pointerup', pup); addEventListener('pointercancel', pup);
  build(); ui.classList.add('on'); place();
  for (const s of ['blue', 'red']) { BT.chars[s].pos = BT.chars[s].goal.slice(); F('appear', { side: s, pos: BT.chars[s].goal }); }
  stopCount = PLAY_UI.count(ui, () => { if (phase === 'count') { phase = 'on'; say(phone() ? '點地面移動，按下面的按鈕出招' : 'WASD 或點地面移動，數字鍵出招，空白鍵閃身', 3.5); } });
}
function finish(p){
  over = p; phase = 'end'; endAt = performance.now() + (BT.reduce ? 700 : 2300); hold = null; keys.clear();
  if (p.win !== 'draw') { const lose = FOE[p.win]; BT.slowmo(.5, 1.2); F('shockwave', { pos: l3(G.S[lose].x, G.S[lose].y, 0), radius: 520, power: 1 }); F('vanish', { side: lose }); }
  say(p.win === 'draw' ? '平手' : p.win === me ? '你贏了' : '電腦贏了', 2);
}
function card(){
  const a = G.S[me], b = G.S[foe], win = over.win, names = Object.fromEntries([...DUEL.SKILLS.blue, ...DUEL.SKILLS.red].map(k => [k.id, k.name])); names.mix = '合成的茈';
  const best = s => { const e = Object.entries(s.by).sort((x, y) => y[1] - x[1])[0]; return e ? `${names[e[0]]} ${Math.round(e[1])}` : '沒有'; };
  const n = s => Object.values(s.used).reduce((x, y) => x + y, 0);
  const go = (s, l) => () => { BT.stop(true); launch(s, l); };
  PLAY_UI.result({
    title: win === 'draw' ? '平手' : win === me ? '你贏了' : '電腦贏了',
    sum: `${over.ko ? `${Math.round(G.S.t)} 秒分出勝負` : '時間到，比誰剩的血多'}。你用${NAME[me]}，電腦用${NAME[foe]}（${LEVELS[level].name}）。`,
    rows: [['剩下的血', Math.ceil(a.hp), Math.ceil(b.hp)], ['造成的傷害', Math.round(a.dealt), Math.round(b.dealt)], ['出招次數', n(a), n(b)], ['傷害最多的招', best(a), best(b)]],
    tip: win === me ? (level === 'hard' ? '' : `可以試試難度「${level === 'easy' ? '普通' : '困難'}」。`) : '看到紅色的圈就換方向走，來不及就閃身。對手蓄力或回血的時候最好打。',
    again: go(me, level), swap: go(foe, level), menu: () => { BT.stop(true); menu(); }, quit: () => BT.stop(true)
  });
}
function end(){
  phase = 'off'; if (stopCount) stopCount(); stopCount = null; clearTimeout(sayT);
  removeEventListener('keydown', keydown); removeEventListener('keyup', keyup); removeEventListener('blur', blur);
  box.removeEventListener('pointerdown', pdown); removeEventListener('pointermove', pmove); removeEventListener('pointerup', pup); removeEventListener('pointercancel', pup);
  saved.forEach(h => map[h].enable()); saved = []; box.style.touchAction = ''; ui.classList.remove('on'); ui.innerHTML = ''; nums = []; PLAY_UI.shut();
}
function launch(side, lv){ me = side; foe = FOE[side]; level = lv; BT.enterPlay({ begin, tick, end, esc(){ BT.stop(true); } }); }
function menu(){
  const mv = s => [...DUEL.SKILLS[s].map(k => ({ name: k.name, tip: k.tip + (k.cost ? `。咒力 ${k.cost}` : '。打人和挨打都會累積，滿了才能放') })), { name: '閃身', tip: `往移動的方向衝一段，衝的瞬間打不到。咒力 ${DUEL.DASH.cost}` }];
  PLAY_UI.setup({ key: 'duel', title: '信義區對決', how: `血量先歸零的輸，${DUEL.TIME} 秒到就比誰剩的血多。招式會自動瞄準；地上出現紅圈代表電腦要打那裡，趕快換方向走開。`,
    sides: [{ id: 'blue', name: NAME.blue, color: 'rgb(74 155 232)', desc: '拉開距離打。蒼把人拉住，再把赫丟進去，會合成茈。', moves: mv('blue') }, { id: 'red', name: NAME.red, color: 'rgb(226 74 64)', desc: '中距離一直壓迫。解又快又便宜，開的範圍很大。', moves: mv('red') }],
    start: launch });
}
BT.playMenu = menu; BT.playDebug = () => ({ phase, S: G && G.S, me, level, act, G });

/* 面板上的按鈕：放在這個特效的最前面 */
const first = document.getElementById('btFight');
if (first) { const b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.id = 'btPlay'; b.textContent = '跟電腦對打'; first.parentNode.insertBefore(b, first); first.textContent = '看 60 秒演出'; b.addEventListener('click', () => { if (!BT.running && !(window.RUSH && RUSH.running)) menu(); });
  const lab = first.closest('.fx-item').querySelector('.label'); if (lab) lab.textContent = '信義區對決：五條悟對宿儺（有音效）'; }
})();
