/* fx-camera：跟車鏡頭與開場飛入
   跟車：每格（frame hook）用 map.jumpTo 把鏡頭放在車後方低角度，車子在畫面下方三分之一。
         位置和方位角都用臨界阻尼（不會衝過頭），方位角另外限制最高轉速，並先看前面幾十公尺的路，
         所以路口是「提早慢慢轉」，不會到了才甩過去。
         不用 padding（padding 是偏軸投影，解除時地平線會跳），而是把鏡頭中心往車頭方向推一段距離，
         距離依目前的 pitch / zoom 算出來，讓車剛好落在畫面 2/3 高的地方。
   開場：從台灣上空一鏡到底滑進台北，縮放、俯角、方位角各自平滑收尾，YouBike 柱子在接近台北時長出來。
         等資料加飛行合計 6 秒內。 */
(() => {
'use strict';
const RAD = Math.PI / 180;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const ease = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;   // easeInOutCubic
const easeOut = x => 1 - Math.pow(1 - x, 3);
const smoother = x => x * x * x * (x * (x * 6 - 15) + 10);                       // 起步和停下的加速度都是 0
const easeOutBack = x => { const c1 = 1.25, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const angDiff = (a, b) => ((((b - a) % 360) + 540) % 360 - 180);
const reduced = () => reduceMotion.matches;

/* ---------- 樣式 ---------- */
const css = document.createElement('style');
css.textContent = `
.fxc-bar{position:fixed;z-index:3;left:50%;top:calc(var(--fxc-top,16px) + env(safe-area-inset-top));transform:translate(-50%,-14px) scale(.97);opacity:0;pointer-events:none;
  display:flex;align-items:center;gap:14px;padding:10px 12px 12px;border-radius:24px;max-width:calc(100vw - 24px);
  background:var(--panel-solid);color:var(--ink);box-shadow:var(--shadow),inset 0 0 0 1.5px var(--line);font:14px/1.4 var(--sans);
  transition:opacity .22s ease,transform .32s cubic-bezier(.3,1.4,.5,1)}
.fxc-bar.on{opacity:1;transform:translate(-50%,0);pointer-events:auto}
.fxc-bar.bottom{top:auto;bottom:var(--fxc-bottom,44px)}
.fxc-bar.msg{padding:12px 18px}
.fxc-bar.msg > :not(.fxc-msg),.fxc-bar:not(.msg) > .fxc-msg{display:none}
.fxc-msg{font-weight:700}
.fxc-speed{position:relative;flex:none;width:62px;height:62px;display:grid;place-content:center;text-align:center;color:var(--ink)}
.fxc-speed svg{position:absolute;inset:0;width:100%;height:100%;transform:rotate(135deg)}
.fxc-speed circle{fill:none;stroke-width:6;stroke-linecap:round;stroke:var(--row)}
.fxc-speed .v{stroke:var(--c,var(--bus-go));transition:stroke-dasharray .5s ease,stroke .3s}
.fxc-speed b{font-size:22px;line-height:1;font-weight:700;font-variant-numeric:tabular-nums}
.fxc-speed small{font-size:11px;line-height:1.2;color:var(--ink-2)}
.fxc-txt{min-width:0;width:270px;display:grid;gap:5px}
.fxc-l1,.fxc-l2{display:flex;align-items:baseline;gap:8px;min-width:0;white-space:nowrap}
.fxc-l1 b{flex:none;font-size:18px;line-height:1.2;font-weight:700}
.fxc-l1 span,.fxc-stopname{min-width:0;overflow:hidden;text-overflow:ellipsis}
.fxc-l1 span,.fxc-l2 .k{color:var(--ink-2)}
.fxc-l2 .k{flex:none;font-size:13px}
.fxc-stopname{font-weight:700}
.fxc-eta{flex:none;margin-left:auto;font-size:13px;font-weight:700;color:var(--ok);font-variant-numeric:tabular-nums}
.fxc-way{height:6px;border-radius:3px;background:var(--row);overflow:hidden}
.fxc-way i{display:block;height:100%;border-radius:3px;background:var(--ok);transform-origin:0 50%;transform:scaleX(var(--w,0));transition:transform .4s linear}
.fxc-way.none{visibility:hidden}
.fxc-stop,.fxc-skip{all:unset;box-sizing:border-box;cursor:pointer;flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 15px;border-radius:14px;
  background:var(--row);color:var(--ink);box-shadow:0 3px 0 var(--line);font:700 14px/1 var(--sans);white-space:nowrap}
.fxc-stop{gap:0}
.fxc-stop:active{transform:translateY(2px);box-shadow:0 1px 0 var(--line)}
.fxc-stop:focus-visible,.fxc-skip:focus-visible,.fxc-follow:focus-visible{outline:2px solid var(--bus-go);outline-offset:2px}
.btn.fxc-follow,.fxc-ctl .alt{background:var(--row);color:var(--ink);box-shadow:0 3px 0 var(--line)}
.fxc-ctl{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.fxc-ctl .btn{width:100%;padding:0 8px;font-size:14px}
.fxc-skip{position:fixed;z-index:3;right:16px;bottom:56px;overflow:hidden;min-height:44px;padding:0 18px;
  background:var(--panel-solid);box-shadow:var(--shadow),inset 0 0 0 1.5px var(--line);opacity:0;transition:opacity .3s}
.fxc-skip.on{opacity:1}
.fxc-skip svg{width:15px;height:15px}
.fxc-skip::after{content:"";position:absolute;left:0;bottom:0;height:4px;width:100%;background:var(--yolk,#FFC530);transform-origin:0 50%;transform:scaleX(var(--p,0))}
@media (max-width:720px){
  .fxc-bar{gap:10px;padding:8px 10px 10px 8px;border-radius:20px}
  .fxc-speed{width:54px;height:54px}
  .fxc-speed b{font-size:19px}
  .fxc-txt{width:auto;flex:1 1 0}
  .fxc-stop{min-height:44px}
  .fxc-long{display:none}
  .fxc-skip{right:auto;left:12px;bottom:auto;top:calc(12px + env(safe-area-inset-top))}
}
}`;
document.head.appendChild(css);

/* ---------- 共用：分辨自己產生的鏡頭移動 ---------- */
let selfMove = false;
function selfJump(o){ selfMove = true; try { map.jumpTo(o); } finally { selfMove = false; } }

// 要讓「看的那一點」出現在畫面中心往下 offPx 的位置時，鏡頭中心得往前推幾公尺（平地近似）
function aheadMeters(pitch, zoom, lat, offPx){
  const tr = map.transform, H = tr.height || innerHeight;
  const fov = tr._fov || tr.fov * RAD || 0.6435;
  const D = tr.cameraToCenterDistance || 0.5 / Math.tan(fov / 2) * H;
  const p = pitch * RAD, a = Math.atan(offPx / D);
  const s = D * (Math.sin(p) - Math.cos(p) * Math.tan(p - a));
  return s * 40075016.686 * Math.cos(lat * RAD) / (512 * Math.pow(2, zoom));
}
function offsetLL(ll, meters, bearing){
  const kx = Math.cos(ll[1] * RAD) * 111320, ky = 110540, r = bearing * RAD;
  return [ll[0] + meters * Math.sin(r) / kx, ll[1] + meters * Math.cos(r) / ky];
}
function distM(a, b){
  const kx = Math.cos(a[1] * RAD) * 111320;
  return Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110540);
}

// 臨界阻尼彈簧：追上目標但不會衝過頭；maxSpeed 限制每秒最多動多少。s = { x, v }
function damp(s, target, time, dt, maxSpeed = Infinity){
  if (dt <= 0) return s.x;
  const w = 2 / time, q = w * dt, k = 1 / (1 + q + .48 * q * q + .235 * q * q * q);
  const d = clamp(s.x - target, -maxSpeed * time, maxSpeed * time), tmp = (s.v + w * d) * dt;
  s.v = (s.v - w * tmp) * k;
  s.x = (s.x - d) + (d + tmp) * k;
  return s.x;
}

/* ================= 跟車 ================= */
const sx = { x: 0, v: 0 }, sy = { x: 0, v: 0 }, sb = { x: 0, v: 0 };   // 看的那一點（公尺，相對 F.org）和方位角
const sz = { x: 0, v: 0 };   // 跟車時使用者自己縮放了多少（zoom 級數，相對 followZoom）
const F = { on: false, id: null, t0: 0, dur: 0, from: null, dip: 0, look: null, org: null, last: 0, barAt: 0, zoomBy: 0 };
const followZoom = () => isPhone() ? 17.4 : 17.8;
const FOLLOW_PITCH = 68, FOLLOW_ELEV = .3, FOLLOW_ZMIN = 13;
function zoomFollow(d){ F.zoomBy = clamp(F.zoomBy + d, FOLLOW_ZMIN - followZoom(), map.getMaxZoom() - followZoom()); }
const followPitch = z => 45 + (FOLLOW_PITCH - 45) * clamp((z - FOLLOW_ZMIN) / 3);   // 拉遠時鏡頭抬高一點，才看得到周圍
let elevRaf = 0;
function restoreElev(){   // 跟車結束：柱子慢慢長回原本高度
  cancelAnimationFrame(elevRaf);
  if (reduced()) { setElev(1); return; }
  const k0 = ybElevK, t0 = performance.now();
  const f = now => {
    if (F.on || I.state !== 'idle') return;
    const x = clamp((now - t0) / 900);
    setElev(k0 + (1 - k0) * easeOut(x));
    if (x < 1) elevRaf = requestAnimationFrame(f);
  };
  elevRaf = requestAnimationFrame(f);
}

const bar = document.createElement('div');
bar.className = 'fxc-bar';
bar.setAttribute('role', 'region');
bar.setAttribute('aria-label', '跟車資訊');
const ARC = 2 * Math.PI * 27 * .75;   // 四分之三圈的時速表
bar.innerHTML = `<div class="fxc-speed"><svg viewBox="0 0 62 62" aria-hidden="true"><circle cx="31" cy="31" r="27" stroke-dasharray="${ARC} 999"/><circle class="v" cx="31" cy="31" r="27" stroke-dasharray="0 999"/></svg><b></b><small>km/h</small></div>
  <div class="fxc-txt"><div class="fxc-l1"><b></b><span></span></div><div class="fxc-l2"><span class="k">下一站</span><span class="fxc-stopname"></span><span class="fxc-eta"></span></div><div class="fxc-way" aria-hidden="true"><i></i></div></div>
  <button class="fxc-stop" type="button" aria-label="停止跟車">停止<span class="fxc-long">跟車</span></button><span class="fxc-msg" role="status"></span>`;
document.body.appendChild(bar);
const q = c => bar.querySelector(c), barStop = q('.fxc-stop');
const hud = { arc: q('.fxc-speed .v'), kmh: q('.fxc-speed b'), route: q('.fxc-l1 b'), dest: q('.fxc-l1 span'), l2: q('.fxc-l2'), stop: q('.fxc-stopname'), eta: q('.fxc-eta'), way: q('.fxc-way'), msg: q('.fxc-msg') };
const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
barStop.addEventListener('click', () => stopFollow('button'));
let barHideT = 0;

let placedAt = 0;
function placeBar(){
  placedAt = performance.now();
  const W = innerWidth, H = innerHeight, pr = $('panel').getBoundingClientRect(), rp = $('routePanel');
  let L = 12, R = W - 12, top = 16, bottom = -1;
  if (isPhone()) {
    bottom = H - pr.top + 10;                    // 手機：貼在下方面板上緣，左右滿版
    if (bottom > H * .5) { bottom = -1; top = rp.hidden ? 12 : rp.getBoundingClientRect().bottom + 8; if (rp.hidden) R = W - 66; }   // 面板打開時改到上面
  } else {
    L = pr.right + 12; R = W - 60;               // 右上角留給縮放、平面地圖按鈕
    if (!rp.hidden) R = Math.min(R, rp.getBoundingClientRect().left - 12);
    if (R - L < 440) { L = 12; top = pr.bottom + 10; if (top > H * .45) { L = pr.right + 12; bottom = 44; R = rp.hidden ? W - 12 : R; } }   // 左右夾太窄：放到面板下面或畫面底部
  }
  bar.classList.toggle('bottom', bottom >= 0);
  bar.style.left = ((L + R) / 2) + 'px';
  bar.style.maxWidth = (R - L) + 'px';
  bar.style.width = isPhone() && !bar.classList.contains('msg') ? (R - L) + 'px' : '';
  bar.style.setProperty(bottom >= 0 ? '--fxc-bottom' : '--fxc-top', (bottom >= 0 ? bottom : top) + 'px');
}
function showBar(){ clearTimeout(barHideT); bar.classList.remove('msg'); placeBar(); bar.classList.add('on'); }
function hideBar(msg){
  clearTimeout(barHideT);
  if (msg) {
    setText(hud.msg, msg);
    bar.classList.add('msg', 'on'); placeBar();
    barHideT = setTimeout(() => bar.classList.remove('on'), 2800);
  } else bar.classList.remove('on');
}

function nextStopOf(st){
  const b = st.bus;
  if (!st.free && st.line) {
    const n = st.line.stops.find(s => s.m > st.m + 10);
    return n ? stopById.get(n.id) : null;
  }
  // 不在線上的車：沿著車頭方向最近的一站
  const list = routeStops.get(b.route)?.[b.dir] || [];
  const r = b.az * RAD, kx = Math.cos(b.pos[1] * RAD) * 111320;
  let best = null, bd = Infinity;
  for (const s of list) {
    const dx = (s.lng - b.pos[0]) * kx, dy = (s.lat - b.pos[1]) * 110540;
    if (dx * Math.sin(r) + dy * Math.cos(r) <= 5) continue;
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}
const TONE = { stop: 'var(--bus-stop)', slow: 'var(--bus-slow)', go: 'var(--bus-go)' };
function updateBar(st){
  const b = st.bus, r = routes.get(b.route), ns = nextStopOf(st);
  setText(hud.kmh, String(Math.round(b.speed)));
  hud.arc.style.strokeDasharray = `${ARC * clamp(b.speed / 60, .012)} 999`;       // 滿格是時速 60
  bar.style.setProperty('--c', TONE[speedBucket(b.speed)]);
  setText(hud.route, b.name); setText(hud.dest, `往 ${dirName(r, st.free ? b.dir : st.dir)}`);
  hud.l2.style.visibility = ns ? '' : 'hidden';
  let w = -1;
  if (ns) {
    let v = eta.get(ns.id);
    if (v != null && v >= 0) v = Math.max(0, v - (Date.now() - etaAt) / 1000);
    setText(hud.stop, ns.name); setText(hud.eta, v != null && v >= 0 ? etaText(v) : '');
    if (!st.free && st.line) {   // 上一站到下一站走了多少
      let a = 0, z = 0;
      for (const s of st.line.stops) { if (s.m > st.m + 10) { z = s.m; break; } a = s.m; }
      if (z > a) w = clamp((st.m - a) / (z - a));
    }
  }
  hud.way.classList.toggle('none', w < 0);
  if (w >= 0) hud.way.style.setProperty('--w', w.toFixed(3));
  if (performance.now() - placedAt > 1000) placeBar();   // 面板可能被收合或打開
}

// 鏡頭要朝哪：看車子後面一點到前面幾十公尺的路，路口前就開始慢慢轉；沒有路線的車就用車頭方向
function aimOf(st){
  const b = st.bus;
  if (st.free || !st.line) return b.az;
  const p = pointAt(st.line, st.m - 12), n = pointAt(st.line, st.m + 25 + Math.min(45, b.speed));
  const dx = (n.lng - p.lng) * KX, dy = (n.lat - p.lat) * KY;
  return dx * dx + dy * dy > 100 ? Math.atan2(dx, dy) / RAD : b.az;
}

function startFollow(id){
  const st = trackState.get(id);
  if (!st) { hideBar('這台車暫時沒有定位資料'); return; }
  if (I.state !== 'idle') finishIntro(true);
  hideInfo();
  if (typeof popup !== 'undefined' && popup) popup.remove();
  if (isPhone()) setPanel(false);
  map.stop();
  const c = map.getCenter(), b = st.bus;
  F.from = { look: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
  F.look = [...b.pos]; F.org = [...b.pos];
  sx.x = sx.v = sy.x = sy.v = sb.v = 0; sb.x = aimOf(st);
  sz.x = sz.v = F.zoomBy = 0;
  // 車離畫面很遠時先拉高一點再過去，像 flyTo 一樣
  const dPx = distM(F.from.look, F.look) / (40075016.686 * Math.cos(c.lat * RAD) / (512 * Math.pow(2, F.from.zoom)));
  const room = .45 * Math.min(innerWidth, innerHeight);
  F.dip = dPx > room ? Math.min(3, Math.log2(dPx / room) + .3) : 0;
  F.dur = reduced() ? 0 : 1600 + Math.min(1600, F.dip * 450 + Math.max(0, followZoom() - F.from.zoom) * 60);
  F.on = true; F.id = id; F.t0 = performance.now(); F.last = F.t0; F.barAt = 0;
  showBar(); updateBar(st);
  tick(F.t0);
  TPFX.redraw();
}

function stopFollow(why){
  if (!F.on) return;
  F.on = false;
  restoreElev();
  TPFX.redraw();
  if (why === 'gone') hideBar('這台車已收班或暫時沒有定位，已停止跟車');
  else hideBar();
  if (why === 'user' || why === 'other') return;    // 使用者或頁面自己在動鏡頭，不去搶
  const z = map.getZoom();
  map.easeTo({ center: F.look, zoom: Math.min(z, Math.max(z - 1.5, 15.5)), pitch: 55, bearing: map.getBearing(),
    duration: reduced() ? 0 : 1500, easing: easeOut });
}

function tick(now){
  const st = trackState.get(F.id);
  if (!st || !showBus) { stopFollow('gone'); return; }
  const b = st.bus;
  const dt = clamp((now - F.last) / 1000, 0, .25); F.last = Math.max(F.last, now);
  const tx = (b.pos[0] - F.org[0]) * KX, ty = (b.pos[1] - F.org[1]) * KY;
  if (Math.hypot(tx - sx.x, ty - sy.x) > 250) { sx.x = tx; sy.x = ty; sx.v = sy.v = 0; }   // 跳太遠（重新定位）就直接跟上
  else { damp(sx, tx, .32, dt); damp(sy, ty, .32, dt); }
  F.look[0] = F.org[0] + sx.x / KX; F.look[1] = F.org[1] + sy.x / KY;
  // 方位角：差不到 1.5 度不理它，轉彎每秒最多 28 度
  const diff = angDiff(sb.x, aimOf(st));
  damp(sb, sb.x + (Math.abs(diff) < 1.5 ? 0 : diff), 1.3, dt, 28);
  // 街道高度時 YouBike 柱子會整根擋在鏡頭前，跟車時壓低（render 在 frame 之後就會畫）
  ybElevK = reduced() ? FOLLOW_ELEV : ybElevK + (FOLLOW_ELEV - ybElevK) * (1 - Math.exp(-dt / .45));

  const u = F.dur ? clamp((now - F.t0) / F.dur) : 1, e = smoother(u), fr = F.from;
  if (reduced()) sz.x = F.zoomBy; else damp(sz, F.zoomBy, .16, dt);
  const Z = followZoom() + sz.x, P = followPitch(Z);
  let look, zoom, pitch, bearing, off;
  if (u >= 1) { look = F.look; zoom = Z; pitch = P; bearing = sb.x; off = 1 / 6; }
  else {
    zoom = fr.zoom + (Z - fr.zoom) * e - F.dip * Math.sin(Math.PI * Math.min(1, u * 1.1));
    // 往裡推的時候用「盯著目標放大」的路徑，目標在畫面上不會亂飄；要先拉高時中心提早走
    let pc;
    if (!F.dip && Z - fr.zoom > .6) pc = (1 - Math.pow(2, -(zoom - fr.zoom))) / (1 - Math.pow(2, -(Z - fr.zoom)));
    else pc = ease(clamp(u / .8));
    pc = clamp(pc);
    look = [fr.look[0] + (F.look[0] - fr.look[0]) * pc, fr.look[1] + (F.look[1] - fr.look[1]) * pc];
    const ep = smoother(clamp((u - .12) / .88));
    pitch = fr.pitch + (P - fr.pitch) * ep;
    bearing = fr.bearing + angDiff(fr.bearing, sb.x) * ep;
    off = ep / 6;
  }
  const H = map.transform.height || innerHeight;
  const center = offsetLL(look, aheadMeters(pitch, zoom, look[1], off * H), bearing);
  selfJump({ center, zoom, pitch, bearing });
  if (now - F.barAt > 250) { F.barAt = now; updateBar(st); }
}

/* 被跟的車：地面上一圈柔和的光和慢慢擴散的光圈 */
function haloLayers(ctx){
  if (!F.on) return null;
  const st = trackState.get(F.id); if (!st) return null;
  const b = st.bus, col = SPEED[speedBucket(b.speed)], p = [b.pos[0], b.pos[1]];
  const ph = ctx.reduce ? .35 : (performance.now() / 1900) % 1;
  const common = { data: [p], getPosition: d => d, radiusUnits: 'meters', pickable: false, parameters: { depthWriteEnabled: false } };
  return [
    new deck.ScatterplotLayer({ ...common, id: 'fxc-glow', getRadius: 15, radiusMinPixels: 16, filled: true, stroked: false,
      getFillColor: [...col, ctx.dark ? 70 : 55] }),
    new deck.ScatterplotLayer({ ...common, id: 'fxc-wave', getRadius: 9 + 22 * easeOut(ph), radiusMinPixels: 10 + 16 * ph, filled: false, stroked: true,
      lineWidthUnits: 'pixels', getLineWidth: 2, getLineColor: [...col, Math.round(220 * (1 - ph))],
      updateTriggers: { getRadius: ph, getLineColor: ph } }),
    new deck.ScatterplotLayer({ ...common, id: 'fxc-rim', getRadius: 10, radiusMinPixels: 11, filled: false, stroked: true,
      lineWidthUnits: 'pixels', getLineWidth: 3, getLineColor: [255, 197, 48, 255] })
  ];
}

function pickRandom(){
  const pool = [], loose = [];
  for (const st of trackState.values()) {
    const b = st.bus;
    if (st.free || !st.line || !st.line.road) continue;
    if (b.speed > 10 && st.line.length - st.m > 1200) pool.push(b.id);
    else if (b.speed > 3) loose.push(b.id);
  }
  const list = pool.length ? pool : loose;
  return list.length ? list[Math.floor(Math.random() * list.length)] : null;
}

/* ================= 開場飛入 ================= */
const I = { state: 'idle', raf: 0, t0: 0, growAt: 0, skip: null, waitT: 0 };
const INTRO_KEY = 'tp-intro-played';
const START = { center: [120.97, 23.7], zoom: 7, pitch: 0, bearing: 0 };
const HOME = (() => { const c = map.getCenter(); return { center: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() }; })();
const LEN = 4700, WAIT = 1200;          // 毫秒：飛行、最多等資料多久，合計不到 6 秒
const FINAL = { ...HOME, bearing: HOME.bearing - 25 };
let ready = { load: false, yb: false };
map.once('load', () => { ready.load = true; maybeGo(); });

function shouldPlay(){
  if (reduced()) return false;
  if (urlParams.has('at') || urlParams.has('route')) return false;
  try { if (sessionStorage.getItem(INTRO_KEY) || sessionStorage.getItem('tp-intro')) return false; } catch (_) {}
  return true;
}
function setElev(k){ ybElevK = k; TPFX.redraw(); }

const onInput = e => {
  if (I.state === 'idle') return;
  if (e.type === 'keydown' && (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta')) return;
  finishIntro(true);
};
const INPUTS = ['pointerdown', 'wheel', 'keydown', 'touchstart'];

function prepareIntro(){
  try { sessionStorage.setItem(INTRO_KEY, '1'); } catch (_) {}
  cancelAnimationFrame(I.raf);
  map.stop();
  selfJump(START);
  setElev(0);
  I.state = 'wait'; I.growAt = 0;
  if (!I.skip) {
    I.skip = document.createElement('button');
    I.skip.type = 'button'; I.skip.className = 'fxc-skip';
    I.skip.setAttribute('aria-label', '略過開場動畫');
    I.skip.innerHTML = '略過<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5l7 7-7 7M13 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    document.body.appendChild(I.skip);
  }
  I.skip.style.setProperty('--p', 0);
  requestAnimationFrame(() => I.skip && I.skip.classList.add('on'));
  for (const t of INPUTS) addEventListener(t, onInput, { capture: true, passive: true });
  clearTimeout(I.waitT);
  I.waitT = setTimeout(() => { if (I.state === 'wait') fly(); }, WAIT);
  maybeGo();
}
function maybeGo(){ if (I.state === 'wait' && ready.load && (ready.yb || stations.length > 0)) fly(); }
function fly(){
  clearTimeout(I.waitT);
  I.state = 'fly'; I.t0 = performance.now();
  I.raf = requestAnimationFrame(introFrame);
}
// 一鏡到底：每個量各有自己的平滑曲線，收尾時間略微錯開，不會同時煞停
function introFrame(now){
  const t = Math.max(0, now - I.t0);   // rAF 的時間戳可能比 fly() 裡的 performance.now() 早一點
  const u = clamp(t / LEN), dz = FINAL.zoom - START.zoom;
  const z = clamp(u / .9), zoom = START.zoom + dz * (.35 * (1 - Math.cos(Math.PI * z)) / 2 + .65 * smoother(z));
  const pc = (1 - Math.pow(2, -(zoom - START.zoom))) / (1 - Math.pow(2, -dz));     // 盯著台北放大，目標不會在畫面上亂飄
  const center = [START.center[0] + (FINAL.center[0] - START.center[0]) * pc, START.center[1] + (FINAL.center[1] - START.center[1]) * pc];
  const pitch = START.pitch + (FINAL.pitch - START.pitch) * smoother(clamp((u - .22) / .74));
  const bearing = START.bearing + (FINAL.bearing - START.bearing) * smoother(clamp((u - .1) / .9));
  selfJump({ center, zoom, pitch, bearing });
  // 接近台北時柱子從地面長出來
  if (!I.growAt && zoom >= 10.4 && stations.length) I.growAt = now;
  if (I.growAt) setElev(easeOutBack(clamp((now - I.growAt) / 1300)));
  if (I.skip) I.skip.style.setProperty('--p', u.toFixed(3));
  if (u >= 1) { finishIntro(false); return; }
  I.raf = requestAnimationFrame(introFrame);
}
function finishIntro(jump){
  if (I.state === 'idle') return;
  cancelAnimationFrame(I.raf); clearTimeout(I.waitT);
  const wasIntro = I.state;
  I.state = 'idle';
  for (const t of INPUTS) removeEventListener(t, onInput, { capture: true });
  const s = I.skip; I.skip = null;
  if (s) { s.classList.remove('on'); setTimeout(() => s.remove(), 400); }
  // 略過：很快地滑到定點，不要硬切；使用者要拖地圖的話，MapLibre 會自己中斷這段滑動
  if (jump && wasIntro !== 'other') { selfMove = true; try { map.easeTo({ ...FINAL, duration: reduced() ? 0 : 650, easing: easeOut }); } finally { selfMove = false; } }
  restoreElev();
}

/* ================= 事件 ================= */
map.on('movestart', e => {
  if (selfMove) return;
  if (F.on) stopFollow(e.originalEvent ? 'user' : 'other');
  if (I.state !== 'idle') { I.state = 'other'; finishIntro(false); }   // 別的程式在動鏡頭：讓它動，柱子補回來
});
// 每格的 jumpTo 會呼叫 map.stop()，把 MapLibre 進行中的拖曳手勢重置，拖曳可能永遠起不了頭；
// 所以手指或滑鼠一碰到地圖就把鏡頭交還給使用者（不做動畫，畫面停在原地，接著的拖曳照常運作）
const canvasBox = map.getCanvasContainer();
const grab = e => { if (F.on && (e.type !== 'pointerdown' || e.isPrimary)) stopFollow('user'); };
canvasBox.addEventListener('pointerdown', grab, { capture: true, passive: true });
canvasBox.addEventListener('touchstart', grab, { capture: true, passive: true });
// 滾輪和右上角的 + - 只改跟車的遠近，不取消跟隨；事件不往下傳，免得 MapLibre 自己縮放時把鏡頭搶走
canvasBox.addEventListener('wheel', e => {
  if (!F.on) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const px = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * innerHeight : e.deltaY;
  zoomFollow(clamp(-px / (e.ctrlKey ? 60 : 450), -1, 1));
}, { capture: true, passive: false });
addEventListener('click', e => {
  const b = F.on && e.target.closest && e.target.closest('.maplibregl-ctrl-zoom-in,.maplibregl-ctrl-zoom-out');
  if (!b) return;
  e.stopImmediatePropagation();
  zoomFollow(b.classList.contains('maplibregl-ctrl-zoom-in') ? 1 : -1);
}, { capture: true });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && F.on) stopFollow('esc'); });
addEventListener('resize', () => { if (bar.classList.contains('on')) placeBar(); });


let ctl = null;
TPFX.add({
  id: 'camera',
  init(){
    ctl = TPFX.control('<div class="fxc-ctl"><button class="btn" type="button" data-c="random" disabled>跟一台車</button><button class="btn alt" type="button" data-c="intro">重播開場</button></div>');
    ctl.addEventListener('click', e => {
      const b = e.target.closest('[data-c]'); if (!b || b.disabled) return;
      if (b.dataset.c === 'random') {
        const id = pickRandom();
        if (id) startFollow(id); else hideBar('現在沒有在路上跑的車可以跟');
      } else {
        if (F.on) { F.on = false; hideBar(); }
        hideInfo();
        prepareIntro();
      }
    });
    if (shouldPlay()) prepareIntro();
  },
  onBuses(){ const b = ctl && ctl.querySelector('[data-c="random"]'); if (b) b.disabled = !buses.length; },
  onStations(){ ready.yb = true; maybeGo(); },
  frame(now){ if (F.on) tick(now); },
  over: haloLayers,
  infoActions(kind){ return kind === 'bus' ? '<button class="btn fxc-follow" type="button" data-fx="camera:follow">跟著這台車</button>' : ''; },
  onInfo(action, kind, o){ if (action === 'follow' && kind === 'bus') startFollow(o.id); }
});
})();
