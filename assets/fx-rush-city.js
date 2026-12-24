/* fx-rush-city：尖峰對決裡「城市的反應」——樓房和公車拆成小積木再組回去、整排樓跟著彈一下、YouBike 柱子跳動。
   只透過 window.RUSH 的事件和 addBricks 溝通。

   樓房
   ・OpenFreeMap 在 z14 會把同一塊圖磚裡同高度的樓併成一個 feature，所以散開的大組要先「拆開」：
     每棟各給一個 id 放進自己的 GeoJSON 圖層 rush-b3d（畫法和 b3d 一樣），畫出來之後才把 b3d 那份壓平。
   ・b3d 的 paint 一場只設定一次，之後的動畫都用 feature-state：k 是高度倍率，g 是組回來時的微亮。
   ・拆成積木：樓從頂樓往下消失，同一個高度的積木同時放出來；組回去時反過來，從一樓往上長。
     每塊積木的位置都是時間的函數（不逐格累加），所以慢動作、提早復原都不會跑掉。
   公車
   ・被拆的公車設 b.gone = true（busGone 記台數），32 塊小積木用車子「現在」的位置算，組回去時車子已經往前開也接得上。
   YouBike
   ・ybElevFn 給每站一個倍率：演出時整體壓低一點免得擋畫面，光帶經過或地面震動時彈一下。 */
(() => {
'use strict';
const R = window.RUSH; if (!R) return;
const SRC = 'openmaptiles', SL = 'building', LID = 'b3d', BSRC = 'rush-bsrc', BLID = 'rush-b3d', PI = Math.PI;
const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v, lerp = (a, b, k) => a + (b - a) * k;
const smooth = x => (x = clamp(x), x * x * (3 - 2 * x)), easeOut = (x, p = 3) => 1 - Math.pow(1 - clamp(x), p);
const rnd = (a, b) => a + Math.random() * (b - a), pick = a => a[Math.floor(Math.random() * a.length)];
const phone = () => innerWidth <= 720;
const TINT = ['#A88B7A', '#A8A08D', '#7C9E92', '#8298A8', '#B09F76'];   // 玩具城市的柔和色，照樓高分
const TRGB = TINT.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255));
const LIM = () => { const p = phone(), r = R.reduce ? .4 : 1; return { bricks: Math.round((p ? 1400 : 12000) * r), hop: p ? 110 : 420, buses: p ? 12 : 40, tick: p ? 75 : 45, scan: p ? 2.5 : 4 }; };

const S = { on: false, frame: 0, lastB: 0, lastY: 0, ops: [], busOps: new Map(), hopB: new Map(), touched: new Set(), applied: new Map(), nBricks: 0, prep: null, duck: null, cost: 0, peak: 0 };

/* ================= 樓房快取：直接讀已載入的圖磚，分批處理 ================= */
const feats = new Map(), seen = new Set(), queue = [];
const latOf = Y => Math.atan(Math.sinh(PI * (1 - 2 * Y))) * 180 / PI;
function queueTiles(){
  const sc = map.style && map.style.sourceCaches && map.style.sourceCaches[SRC]; if (!sc || !sc._tiles) return;
  for (const tile of Object.values(sc._tiles)) {
    if (tile.state !== 'loaded' || !tile.latestFeatureIndex) continue;
    const c = tile.tileID.canonical; if (c.z < 14) continue;
    const key = c.z + '/' + c.x + '/' + c.y; if (seen.has(key)) continue;
    let L; try { L = tile.latestFeatureIndex.loadVTLayers()[SL]; } catch (_) { continue; }
    seen.add(key); if (!L || !L.length) continue;
    const n = 2 ** c.z, ext = L.extent || 4096, a = R.xy([c.x / n * 360 - 180, latOf(c.y / n)]), b = R.xy([(c.x + 1) / n * 360 - 180, latOf((c.y + 1) / n)]);
    queue.push({ L, i: 0, g: { x0: a[0], y0: a[1], dx: (b[0] - a[0]) / ext, dy: (b[1] - a[1]) / ext } });
  }
}
function scan(ms){
  if (S.frame % 10 === 0) queueTiles();
  const t0 = performance.now();
  while (queue.length && performance.now() - t0 < ms) {
    const j = queue[0];
    for (let k = 0; k < 24 && j.i < j.L.length; k++, j.i++) { try { ingest(j.L.feature(j.i), j.g); } catch (_) {} }
    if (j.i >= j.L.length) queue.shift();
  }
}
const area2 = r => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[i].y + r[j].y); return s; };
function ingest(vf, g){
  const id = vf.id; if (id == null || vf.type !== 3) return;
  const pr = vf.properties || {}, H = pr.render_height ?? 6; if (!(H >= 1)) return;
  const polys = []; let cur = null, ccw;
  for (const ring of vf.loadGeometry()) { const a = area2(ring); if (!a) continue; if (ccw === undefined) ccw = a < 0; if ((a < 0) === ccw) polys.push(cur = [ring]); else if (cur) cur.push(ring); }
  if (!polys.length) return;
  let F = feats.get(id);
  if (!F) feats.set(id, F = { id, H, Hb: pr.render_min_height || 0, tint: Math.floor(H * 1.7) % 5, parts: [], keys: new Set(), x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9, spread: false, split: false, hidden: false, whole: true });
  for (const poly of polys) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const q of poly[0]) { const x = g.x0 + q.x * g.dx, y = g.y0 + q.y * g.dy; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, r = Math.hypot(x1 - x0, y1 - y0) / 2, key = Math.round(cx) + ',' + Math.round(cy) + ',' + Math.round(r);
    if (F.keys.has(key)) continue; F.keys.add(key);      // 相鄰圖磚的邊緣會重複同一棟
    F.parts.push({ F, id: null, x: cx, y: cy, r, H: F.H, Hb: F.Hb, tint: F.tint, rings: poly.map(rg => { const a = new Float32Array(rg.length * 2); rg.forEach((q, i) => { a[2 * i] = g.x0 + q.x * g.dx; a[2 * i + 1] = g.y0 + q.y * g.dy; }); return a; }) });
    F.x0 = Math.min(F.x0, x0); F.x1 = Math.max(F.x1, x1); F.y0 = Math.min(F.y0, y0); F.y1 = Math.max(F.y1, y1);
  }
  F.x = (F.x0 + F.x1) / 2; F.y = (F.y0 + F.y1) / 2; F.r = Math.hypot(F.x1 - F.x0, F.y1 - F.y0) / 2;
  if (!F.split && !F.op) F.spread = F.parts.length > 1 && F.r > 45;
}

/* ================= 拆開大組 ================= */
const EX = { fc: { type: 'FeatureCollection', features: [] }, queue: [], fly: null, gid: 1 };
function split(F){ if (!F.split) { F.split = true; EX.queue.push(F); } }
function paintSpec(own){
  const H = ['coalesce', ['get', 'render_height'], 6], B = ['coalesce', ['get', 'render_min_height'], 0], k = ['coalesce', ['feature-state', 'k'], 1], g = ['coalesce', ['feature-state', 'g'], 0];
  const c = own ? ['get', 'c'] : ['%', ['floor', ['*', H, 1.7]], 5];
  return { 'fill-extrusion-color': ['interpolate', ['linear'], g, 0, ['match', c, 0, TINT[0], 1, TINT[1], 2, TINT[2], 3, TINT[3], TINT[4]], 1, '#FFE2A0'],
    'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.5, ['*', H, k]], 'fill-extrusion-base': ['min', B, ['*', H, k]],
    'fill-extrusion-opacity': 1, 'fill-extrusion-vertical-gradient': true };
}
function paint(){
  if (!map.getLayer(LID)) return;
  const sp = paintSpec(false), o = map.getPaintProperty(LID, 'fill-extrusion-opacity'); if (o !== sp['fill-extrusion-opacity']) S.opacity = o; try { for (const k in sp) if (k !== 'fill-extrusion-vertical-gradient') map.setPaintProperty(LID, k, sp[k]); } catch (e) { console.warn('rush-city paint', e); }
}
function unpaint(){
  if (!map.getLayer(LID)) return;
  try { map.setPaintProperty(LID, 'fill-extrusion-height', B_HEIGHT()); map.setPaintProperty(LID, 'fill-extrusion-base', B_BASE()); map.setPaintProperty(LID, 'fill-extrusion-color', BUILDING[base] || BUILDING.night); map.setPaintProperty(LID, 'fill-extrusion-opacity', S.opacity ?? .92); } catch (_) {}
}
function ensureLayer(){
  if (!styleReady() || !map.getLayer(LID)) return false;
  try {
    if (!map.getSource(BSRC)) map.addSource(BSRC, { type: 'geojson', data: EX.fc, buffer: 32, tolerance: .25 });
    if (!map.getLayer(BLID)) { const ls = map.getStyle().layers, i = ls.findIndex(l => l.id === LID); map.addLayer({ id: BLID, type: 'fill-extrusion', source: BSRC, minzoom: 13.5, paint: paintSpec(true) }, ls[i + 1] && ls[i + 1].id); }
  } catch (e) { console.warn('rush-city layer', e); return false; }
  return true;
}
function pumpSplit(now){
  const f = EX.fly;
  if (f) {
    if (f.content && !f.at2) f.at2 = now;
    if (((f.at2 && now - f.at2 > 40) || now - f.at > 1200) && now - f.at > 80 && map.isSourceLoaded(BSRC)) { for (const F of f.Fs) { F.hidden = true; S.touched.add(F); } EX.fly = null; }
    return;
  }
  if (!EX.queue.length || !ensureLayer()) return;
  const Fs = EX.queue.splice(0);
  for (const F of Fs) for (const p of F.parts) {
    p.id = EX.gid++;
    EX.fc.features.push({ type: 'Feature', id: p.id, properties: { render_height: p.H, render_min_height: p.Hb, c: p.tint }, geometry: { type: 'Polygon', coordinates: p.rings.map(r => { const c = []; for (let i = 0; i < r.length; i += 2) c.push(R.ll(r[i], r[i + 1])); c.push(c[0]); return c; }) } });
  }
  try { map.getSource(BSRC).setData(EX.fc); } catch (_) {}
  EX.fly = { Fs, at: now, content: false };
}
map.on('sourcedata', e => { if (EX.fly && e.sourceId === BSRC && e.sourceDataType === 'content') EX.fly.content = true; });

/* 範圍內的樓（一棟一個單位）；want = 要不要把散開的大組拆開 */
function unitsIn(x, y, rad, want, minH = 0){
  const out = [];
  for (const F of feats.values()) {
    if (F.H < minH || F.x0 > x + rad || F.x1 < x - rad || F.y0 > y + rad || F.y1 < y - rad) continue;
    if (!F.spread) { const d = Math.hypot(F.x - x, F.y - y); if (d < rad) out.push([F, d]); continue; }
    if (!F.split) { if (!want || !F.parts.some(p => Math.hypot(p.x - x, p.y - y) < rad)) continue; split(F); }
    for (const p of F.parts) { const d = Math.hypot(p.x - x, p.y - y); if (d < rad) out.push([p, d]); }
  }
  return out.sort((a, b) => a[1] - b[1]);
}

/* ================= 拆成小積木 ================= */
const inside = (r, x, y) => { let c = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if ((r[i + 1] > y) !== (r[j + 1] > y) && x < (r[j] - r[i]) * (y - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) c = !c; return c; };
function bricksOf(U, n, op){
  const P = U.parts || [U], out = [], H = Math.max(4, U.H), col = TRGB[U.tint];
  for (const p of P) {
    const r = p.rings[0]; let a = 0, bl = 0, per = 0, A = 0;
    for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length, dx = r[j] - r[i], dy = r[j + 1] - r[i + 1], L = Math.hypot(dx, dy); per += L; A += r[i] * r[j + 1] - r[j] * r[i + 1]; if (L > bl) { bl = L; a = Math.atan2(dy, dx); } }
    A = Math.abs(A) / 2; const m = Math.max(4, n / P.length), s = clamp(Math.sqrt((per * H + A) / m), 2.8, 9.5), cs = Math.cos(a), sn = Math.sin(a);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let i = 0; i < r.length; i += 2) { const x = r[i] - p.x, y = r[i + 1] - p.y, u = x * cs + y * sn, v = -x * sn + y * cs; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const nu = Math.max(1, Math.round((u1 - u0) / s)), nv = Math.max(1, Math.round((v1 - v0) / s)), nz = Math.max(1, Math.round(H / s)), su = (u1 - u0) / nu, sv = (v1 - v0) / nv, sz = H / nz;
    if (nu * nv > 1600) continue;
    const grid = new Uint8Array(nu * nv), pos = (i, j) => { const u = u0 + (i + .5) * su, v = v0 + (j + .5) * sv; return [p.x + u * cs - v * sn, p.y + u * sn + v * cs]; }; let any = false;
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const q = pos(i, j); if (inside(r, q[0], q[1])) { grid[i * nv + j] = 1; any = true; } }
    if (!any) grid[Math.floor(nu / 2) * nv + Math.floor(nv / 2)] = 1;
    const G = (i, j) => i >= 0 && j >= 0 && i < nu && j < nv && grid[i * nv + j];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      if (!G(i, j)) continue; const shell = !G(i - 1, j) || !G(i + 1, j) || !G(i, j - 1) || !G(i, j + 1), q = pos(i, j);
      for (let k = 0; k < nz; k++) if (shell || k === nz - 1) out.push(mkBrick(q[0], q[1], (k + .5) * sz, su * .94, sv * .94, sz * .94, a, col, (k + .5) / nz, op, U));
    }
  }
  const keep = n * 1.5 / out.length; return keep < 1 ? out.filter(() => Math.random() < keep) : out;
}
function mkBrick(x, y, z, sx, sy, sz, yaw, col, h, op, U){
  const f = rnd(.86, 1.16), ax = rnd(-1, 1), ay = rnd(-1, 1), az = rnd(-1, 1), L = Math.hypot(ax, ay, az) || 1, b = { x, y, z, sx, sy, sz, c: [Math.min(1, col[0] * f), Math.min(1, col[1] * f), Math.min(1, col[2] * f)], toy: pick(op.mode === 'burst' ? R.TOY : SOFT), h,
    qz: Math.sin(yaw / 2), qw: Math.cos(yaw / 2), ax: ax / L, ay: ay / L, az: az / L, w: rnd(.5, 1.6) * (Math.random() < .5 ? -1 : 1), ph: rnd(0, 6.3), j: Math.random() };
  const amp = R.reduce ? .2 : 1;
  if (op.mode === 'burst') {      // 被「結打開了」彈飛：往外拋，落地
    let dx = U.x - op.x, dy = U.y - op.y; const d = Math.hypot(dx, dy) || 1, sp = rnd(18, 85) * amp;
    b.vx = dx / d * sp + rnd(-32, 32) * amp; b.vy = dy / d * sp + rnd(-32, 32) * amp; b.vz = rnd(45, 150) * amp + z * .1; b.w *= 4;
    const g = 72, z1 = Math.max(sx, sz) * .4; b.tl = (b.vz + Math.sqrt(Math.max(0, b.vz * b.vz + 2 * g * Math.max(0, z - z1)))) / g; b.z1 = z1;
  } else {                        // 輕輕浮起來
    const dx = x - U.x, dy = y - U.y, d = Math.hypot(dx, dy) || 1, o = rnd(5, 30) * amp; b.ox = dx / d * o + rnd(-9, 9) * amp; b.oy = dy / d * o + rnd(-9, 9) * amp; b.oz = (12 + Math.pow(Math.random(), 1.7) * (op.lift || 140)) * amp;
  }
  return b;
}
function duck(p){
  if (R.reduce) return; S.duck = { t0: R.t, max: p.max, was: S.duck && S.duck.out == null ? S.duck.max : 1e9, out: null };
  for (const [U] of unitsIn(p.x, p.y, p.radius, false, p.max * 1.5)) { if (!U.duck) { U.duck = .05 + Math.random() * .95; U.duckT = R.t; } S.touched.add(U); }
}
const SOFT = [R.COL.mint, R.COL.cream, R.COL.peach, R.COL.jade2, R.COL.sand, R.COL.mint];   // 輕輕浮起來的用柔和色，把高塔襯出來
const POS = [0, 0, 0, 0, 0];   // x, y, z, 轉角, 變成玩具色的程度
function brickAt(b, op, a, t){
  if (op.mode === 'burst') {
    const u = Math.min(a, b.tl); POS[0] = b.x + b.vx * u; POS[1] = b.y + b.vy * u; POS[2] = Math.max(b.z1, b.z + b.vz * u - 36 * u * u); POS[3] = b.w * u * 1.4;
  } else {
    const L = easeOut(a / 2.4, 2.4), q = R.reduce ? 0 : L; POS[0] = b.x + b.ox * L + Math.sin(t * .7 + b.ph) * 4 * q; POS[1] = b.y + b.oy * L + Math.cos(t * .6 + b.ph * 2) * 4 * q; POS[2] = b.z + b.oz * L + Math.sin(t * 1.05 + b.ph) * 5 * q; POS[3] = b.w * (L * 1.6 + a * .22 * q);
  }
  POS[4] = clamp(a / .5) * (op.mode === 'burst' ? 1 : .72);
}
function drawBrick(W, b, op, t, k1, hx, hy, hz, sc){      // hx.. 是家的位置（公車會動），sc 是尺寸倍率
  const tr = op.t0 + (1 - b.h) * op.down + b.j * .08; if (t < tr) return false;
  const ta = op.tb + op.fl + b.h * op.up + b.j * .12, t1 = ta - op.fl * (.75 + b.j * .25);
  if (tr > op.tb || t >= ta) return false;
  const ox = hx - b.x, oy = hy - b.y, oz = hz - b.z; brickAt(b, op, Math.min(t, t1) - tr, Math.min(t, t1));
  let x = POS[0] + ox, y = POS[1] + oy, z = POS[2] + oz, an = POS[3], m = POS[4], e = .06;
  if (t > t1) { const u = smooth((t - t1) / (ta - t1)); x = lerp(x, hx, u); y = lerp(y, hy, u); z = lerp(z, hz, u) + Math.sin(u * PI) * (R.reduce ? 0 : 26); an *= 1 - u; m *= 1 - u; e = .06 + .3 * u * (1 - u) * 4 * .5; }
  // 旋轉 = 自轉 ×（建築朝向）
  const s = Math.sin(an / 2), c = Math.cos(an / 2), px = b.ax * s, py = b.ay * s, pz = b.az * s, qz = k1[0], qw = k1[1];
  COLR[0] = lerp(b.c[0], b.toy[0], m * .86); COLR[1] = lerp(b.c[1], b.toy[1], m * .86); COLR[2] = lerp(b.c[2], b.toy[2], m * .86);
  const g = 1 - .1 * m;
  W.small(x, y, z, b.sx * sc * g, b.sy * sc * g, b.sz * sc * g, px * qw + py * qz, py * qw - px * qz, c * qz + pz * qw, c * qw - pz * qz, COLR, e);
  return true;
}
const COLR = [0, 0, 0], KQ = [0, 1];

function brickZone(p){
  const lim = LIM(), t = R.t, burst = p.mode === 'burst', sp = p.speed || 160;
  let L = unitsIn(p.x, p.y, p.radius, true).filter(u => !u[0].op && u[0].H > 2);
  const room = lim.bricks - S.nBricks, cap = phone() ? 70 : 420; if (L.length > cap) L = L.slice(0, cap);
  if (room > 60 && L.length) {
    const w = L.map(([U]) => clamp(Math.sqrt(U.r * Math.min(U.H, 140)) * .9, 5, 90)), k = Math.min(3, room * .92 / w.reduce((a, b) => a + b, 0));
    L.forEach(([U, d], i) => {
      const wait = U.F && !U.F.hidden ? .4 : 0, dn = burst ? .22 : clamp(.35 + U.H / 130, .4, 1.5);
      const op = { U, x: p.x, y: p.y, mode: p.mode, lift: p.lift, t0: t + wait + d / sp, down: dn, up: clamp(.3 + U.H / 150, .35, 1.3), fl: burst ? 1.25 : 1.1, n: Math.max(5, Math.round(w[i] * k)), bricks: null, fresh: t };
      op.tb = op.t0 + dn + (p.hold ?? 6) + (burst ? 1.2 : .6) + rnd(0, .5); op.end = op.tb + op.fl + op.up + .3;
      U.op = op; S.ops.push(op); S.nBricks += op.n; S.touched.add(U);
    });
  }
  // 公車
  const q = []; for (const b of busView) { const c = R.xy(b.pos), d = Math.hypot(c[0] - p.x, c[1] - p.y); if (d < p.radius && !S.busOps.has(b.id)) q.push([b, d, c]); }
  q.sort((a, b) => a[1] - b[1]);
  for (const [b, d, c] of q.slice(0, lim.buses)) {
    const op = { bus: b, x: p.x, y: p.y, mode: p.mode, lift: p.lift, t0: t + d / sp + .1, down: .25, up: .35, fl: 1, bricks: [], fresh: t }; op.tb = op.t0 + (p.hold ?? 6) + rnd(.4, 1.2); op.end = op.tb + op.fl + op.up + .25;
    const col = SPEED[speedBucket(b.speed)].map(v => v / 255), U = { x: c[0], y: c[1] }, s = [1.42, 1.18, 1.0];
    for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 3; k++) { const o = mkBrick(c[0], c[1], 3, s[0], s[1], s[2], 0, k === 1 && !(i % 4 === 3) ? [.16, .2, .24] : col, (k + .5) / 3, op, U); o.lu = (i - 3.5) * 1.5; o.lv = (j - .5) * 1.22; o.lz = .8 + k * 1.02; op.bricks.push(o); }
    S.busOps.set(b.id, op);
  }
}
/* ================= 彈一下 ================= */
function hop(p){
  const t = R.t, sp = p.speed || 520; if (!R.reduce) {
    const L = unitsIn(p.x, p.y, p.radius, false, 8), n = LIM().hop, step = Math.max(1, L.length / n);
    for (let i = 0; i < L.length; i += step) { const [U, d] = L[Math.floor(i)]; if (U.op) continue; U.hop = { t0: t + d / sp, a: .3 * p.power * (1 - .6 * d / p.radius) }; S.touched.add(U); }
    for (const b of busView) { const c = R.xy(b.pos), d = Math.hypot(c[0] - p.x, c[1] - p.y); if (d < p.radius) S.hopB.set(b.id, { t0: t + d / sp, a: 34 * p.power * (1 - .6 * d / p.radius), s: Math.random() < .5 ? 1 : -1 }); }
  }
  ybHit(p.x, p.y, p.radius, .9 * p.power, sp);
}
const hopK = (h, t) => { const u = t - h.t0; return u < 0 ? 1 : 1 - h.a * Math.sin(u * 11) * Math.exp(-u * 3.6); };

/* 樓高：把該變的送進 feature-state */
function updateBuildings(t){
  for (const U of S.touched) {
    let k = 1, g = 0, live = false; const op = U.op;
    if (U.F && U.id == null) continue;                    // 還沒拆出來
    if (op) {
      live = true;
      const d = 1 - clamp((t - op.t0) / op.down), kb = 1 - clamp((op.tb - op.t0) / op.down);
      if (t < op.tb) k = d; else { const u = (t - op.tb - op.fl - .06) / op.up; k = Math.max(kb, clamp(u)); g = u > -.1 ? Math.max(0, 1 - Math.abs(u - .6) * 1.1) * .7 : 0; if (u > 1) k = 1 + .10 * Math.sin((u - 1) * 7) * Math.exp(-(u - 1) * 3.5); }
      if (t > op.end + .9) { U.op = null; k = 1; g = 0; }
    } else if (U.hop) { live = true; k = hopK(U.hop, t); if (t > U.hop.t0 + 1.3) { U.hop = null; k = 1; live = false; } }
    if (U.duck) {   // 高樓先蹲下來，才看得到路口的高塔
      const D = S.duck, u = smooth((t - D.t0 - U.duck * .5) / 1.1), to = m => Math.min(1, m * (1 + U.duck * .5) / U.H), up = D.out == null ? 0 : smooth((t - D.out - U.duck * .5) / 1.6);
      const v = smooth((t - U.duckT - U.duck * .5) / 1.1); k *= lerp(lerp(1, lerp(to(D.was), to(D.max), u), v), 1, up); live = live || u < 1 || v < 1 || D.out != null; if (D.out != null && t > D.out + 2.4) { U.duck = 0; live = false; } }
    if (U.hidden) k = 0;
    const s = { k: Math.round(k * 48) / 48, g: Math.round(g * 10) / 10 }, o = S.applied.get(U);
    if (!o ? s.k !== 1 || s.g : o.k !== s.k || o.g !== s.g) {
      try { map.setFeatureState(U.F ? { source: BSRC, id: U.id } : { source: SRC, sourceLayer: SL, id: U.id }, s); } catch (_) {}
      S.applied.set(U, s);
    }
    if (!live && !U.op) S.touched.delete(U);
  }
}
R.addBricks((W, t) => {
  if (!S.on) return;
  const c0 = performance.now(), now = c0; S.frame++;
  scan(LIM().scan);
  if (S.prep && S.frame % 20 === 0) { for (const F of feats.values()) if (F.spread && !F.split && F.x0 < S.prep.x + S.prep.r && F.x1 > S.prep.x - S.prep.r && F.y0 < S.prep.y + S.prep.r && F.y1 > S.prep.y - S.prep.r && F.parts.some(p => Math.hypot(p.x - S.prep.x, p.y - S.prep.y) < S.prep.r)) split(F); }
  pumpSplit(now);
  if (now - S.lastB > LIM().tick) { S.lastB = now; updateBuildings(t); }
  let w = 0, made = 0;
  for (const op of S.ops) {
    if (t > op.end) { S.nBricks -= op.n; op.bricks = null; continue; }
    S.ops[w++] = op;
    if (t < op.t0 - .15) continue;
    if (!op.bricks) { if (made > 900) continue; op.bricks = bricksOf(op.U, op.n, op); S.nBricks += op.bricks.length - op.n; op.n = op.bricks.length; made += op.n; }
    for (const b of op.bricks) { KQ[0] = b.qz; KQ[1] = b.qw; drawBrick(W, b, op, t, KQ, b.x, b.y, b.z, 1); }
  }
  S.ops.length = w;
  const ms = Math.max(1, Math.pow(2, 18 - map.getZoom()));
  for (const op of S.busOps.values()) {
    if (t < op.t0) continue; const b = op.bus, c = R.xy(b.pos), a = (90 - b.az) * PI / 180, cs = Math.cos(a), sn = Math.sin(a); KQ[0] = Math.sin(a / 2); KQ[1] = Math.cos(a / 2);
    for (const q of op.bricks) drawBrick(W, q, op, t, KQ, c[0] + (q.lu * cs - q.lv * sn) * ms, c[1] + (q.lu * sn + q.lv * cs) * ms, q.lz * ms, ms);
  }
  yb(t, now);
  const c = performance.now() - c0; S.cost = S.cost * .95 + c * .05; S.peak = Math.max(S.peak * .995, c);
});

/* ================= 公車：每格在 map.html 算完原位之後套上去 ================= */
function busFrame(){
  if (!S.on) return;
  const t = R.t; let n = 0;
  const by = S.busOps.size || S.hopB.size ? new Map(buses.map(b => [b.id, b])) : null;
  for (const [id, op] of S.busOps) {
    const b = by.get(id); if (b) op.bus = b;
    const done = t > op.end || !b; if (done) { if (op.bus.gone) delete op.bus.gone; S.busOps.delete(id); if (b) S.hopB.set(id, { t0: t, a: 12, s: 1 }); continue; }
    if (t >= op.t0) b.gone = true;
  }
  for (const b of buses) if (b.gone) { if (S.busOps.has(b.id)) n++; else delete b.gone; }
  busGone = n;
  for (const [id, h] of S.hopB) {
    const b = by && by.get(id), u = t - h.t0; if (!b || u > 1.5) { if (b) calm(b); S.hopB.delete(id); continue; } if (u < 0) continue;
    const z = u < .75 ? Math.sin(u / .75 * PI) * h.a : Math.sin((u - .75) / .5 * PI) * h.a * .28 * (u < 1.25 ? 1 : 0);
    b.pos[2] = Math.max(0, z); b.tilt = Math.sin(u * 8) * 11 * h.s * Math.exp(-u * 2); b.roll = Math.cos(u * 7) * 7 * h.s * Math.exp(-u * 2);
  }
}
function calm(b){ if (b.pos.length > 2) b.pos.length = 2; delete b.tilt; delete b.roll; }

/* ================= YouBike 柱子 ================= */
const Y = { val: new Map(), hits: new Map(), pts: null, from: null, base: 1, goal: 1, dirty: false, wet: null };
const ybFn = s => Y.val.get(s.id) ?? Y.base;
function ybPts(){ if (Y.from !== stations) { Y.from = stations; Y.pts = stations.map(s => { const c = R.xy([s.lng, s.lat]); return { id: s.id, x: c[0], y: c[1] }; }); } return Y.pts; }
function ybHit(x, y, r, a, sp){ if (R.reduce) return; for (const s of ybPts()) { const d = Math.hypot(s.x - x, s.y - y); if (d < r) Y.hits.set(s.id, { t0: R.t + (sp ? d / sp : 0), a: a * (1 - .5 * d / r) }); } }
function yb(t, now){
  if (now - S.lastY < (phone() ? 110 : 66)) return; const dt = Math.min(.3, (now - S.lastY) / 1000); S.lastY = now;
  const b0 = Y.base; Y.base = R.reduce ? Y.goal : lerp(Y.base, Y.goal, 1 - Math.exp(-dt / .5)); if (Math.abs(Y.base - Y.goal) < .004) Y.base = Y.goal;
  if (b0 === Y.base && !Y.hits.size && !Y.val.size) return;
  Y.val.clear();
  for (const [id, h] of Y.hits) { const u = t - h.t0; if (u > 1.7) { Y.hits.delete(id); continue; } if (u > 0) Y.val.set(id, Math.max(.05, Y.base * (1 + h.a * Math.sin(u * 8.5) * Math.exp(-u * 2.2)))); }
  ybElevStamp++;
}

/* ================= 事件 ================= */
function reset(){
  for (const F of feats.values()) { F.split = F.hidden = false; F.op = F.hop = null; F.duck = 0; F.spread = F.parts.length > 1 && F.r > 45; for (const p of F.parts) { p.id = null; p.op = p.hop = null; p.duck = 0; } }
  EX.fc = { type: 'FeatureCollection', features: [] }; EX.queue = []; EX.fly = null;
  S.ops = []; S.nBricks = 0; S.duck = null; S.touched.clear(); S.applied.clear(); Y.val.clear(); Y.hits.clear();
}
function busReset(){ for (const b of buses) { delete b.gone; calm(b); } S.busOps.clear(); S.hopB.clear(); busGone = 0; }
R.on('start', p => {
  reset(); busReset(); S.on = true; S.prep = null; S.lastB = S.lastY = 0; S.peak = 0;
  Y.base = 1; Y.goal = p.mode === 'show' ? .4 : .55; ybElevFn = ybFn; ybElevStamp++;
  paint();
});
R.on('style', () => { if (!S.on) return; reset(); paint(); });
R.on('prep', p => { S.prep = { x: p.x, y: p.y, r: p.radius }; });
R.on('duck', p => { if (S.on) duck(p); });
R.on('brick', p => { if (S.on) brickZone(p); });
R.on('hop', p => { if (S.on) hop(p); });
R.on('pass', p => {
  if (!S.on || R.reduce) return; ybHit(p.x, p.y, p.r, .8, 0);
  for (const b of busView) { if (S.hopB.has(b.id) || S.busOps.has(b.id)) continue; const c = R.xy(b.pos); if (Math.hypot(c[0] - p.x, c[1] - p.y) < p.r * .5) S.hopB.set(b.id, { t0: R.t, a: 15, s: Math.random() < .5 ? 1 : -1 }); }
});
R.on('restore', p => {
  if (!S.on) return; const t = R.t, d = p.dur;
  S.ops = S.ops.filter(op => { if (op.t0 > t) { op.U.op = null; S.nBricks -= op.n; return false; } return true; });
  for (const op of S.ops) if (op.tb > t) { const j = Math.random(); op.tb = t + j * d * .22; op.fl = d * .3; op.up = d * .26; op.end = op.tb + op.fl + op.up + .2; }
  for (const [id, op] of S.busOps) { if (op.t0 > t) S.busOps.delete(id); else if (op.tb > t) { op.tb = t + Math.random() * d * .2; op.fl = d * .3; op.up = d * .15; op.end = op.tb + op.fl + op.up + .15; } }
  if (R.mode === 'show') Y.goal = 1;
  if (S.duck && S.duck.out == null) { S.duck.out = t; for (const F of feats.values()) { if (F.duck) S.touched.add(F); for (const q of F.parts) if (q.duck) S.touched.add(q); } }
});
R.on('end', () => {
  S.on = false; S.prep = null;
  try { map.removeFeatureState({ source: SRC, sourceLayer: SL }); } catch (_) {}
  try { if (map.getLayer(BLID)) map.removeLayer(BLID); if (map.getSource(BSRC)) map.removeSource(BSRC); } catch (_) {}
  unpaint(); reset(); busReset(); ybElevFn = null; ybElevStamp++; TPFX.redraw();
});
TPFX.add({ id: 'rush-city', frame: busFrame, onBuses: () => { if (S.on) busFrame(); } });
R.city = { stats: () => ({ feats: feats.size, parts: EX.fc.features.length, ops: S.ops.length, bricks: S.nBricks, buses: S.busOps.size, hopB: S.hopB.size, touched: S.touched.size, queue: queue.length, busGone, ms: +S.cost.toFixed(2), peak: +S.peak.toFixed(1), ybBase: +Y.base.toFixed(2) }) };
})();
