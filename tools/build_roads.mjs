/* 把臺北市每一條公車路線對到 OpenStreetMap 的實際道路，產生 shapes/roads.json。

   node tools/build_roads.mjs download      下載路線、站牌、道路（約 100 MB，放在暫存資料夾）
   node tools/build_roads.mjs gps 30        收 30 分鐘公車定位，讓岔路選得更準（可省略）
   node tools/build_roads.mjs build         對路並寫出 shapes/roads.json（約 1 分鐘）
   node tools/build_roads.mjs check         用收到的定位檢查每條路線，列出對不上的

   做法：每個站牌找附近的道路當候選，再找整條路線總成本最低的走法。成本是行駛距離，
   照單行道方向；OpenStreetMap 已標成同一路公車的道路、公車定位實際經過的道路比較便宜；
   站牌要在行車方向的右邊；不隨便迴轉。

   roads.json：{ built, routes: { 路線編號: [去程, 返程] } }，每個方向是
   { p: 座標（polyline 編碼，1e-6 度）, s: [站牌編號, 在第幾個座標, …] }                      */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'shapes', 'roads.json');
const CACHE = process.env.ROADS_CACHE || path.join(os.tmpdir(), 'taipei-bus-roads');
const BUS = 'https://tcgbusfs.blob.core.windows.net/blobbus/';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const BOX = '24.88,121.28,25.32,121.98';
const UA = { 'User-Agent': 'bus-shape-builder/1.0' };
const read = n => JSON.parse(fs.readFileSync(path.join(CACHE, n + '.json'), 'utf8'));
const wait = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 座標：以公尺計的平面 ---------- */
const LAT0 = 25.05, LNG0 = 121.53, KX = Math.cos(LAT0 * Math.PI / 180) * 111320, KY = 110540;
const X = lng => (lng - LNG0) * KX, Y = lat => (lat - LAT0) * KY;
const heading = (ax, ay, bx, by) => (Math.atan2(bx - ax, by - ay) * 180 / Math.PI + 360) % 360;
const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/* ---------- 下載 ---------- */
async function bus(name){
  const r = await fetch(BUS + name + '.gz', { headers: UA });
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  return (b[0] === 0x1f ? zlib.gunzipSync(b) : b).toString('utf8');
}
async function overpass(name, query){
  for (let i = 0; ; i++) {   // 公用伺服器常常很忙：換一台、隔一下再試
    try {
      const r = await fetch(OVERPASS[i % OVERPASS.length], { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent('[out:json][timeout:170];' + query) });
      if (!r.ok) throw new Error(r.status);
      const t = await r.text(), j = JSON.parse(t);
      if (j.remark) throw new Error(j.remark);
      fs.writeFileSync(path.join(CACHE, name + '.json'), t);
      console.log(`${name}：${j.elements.length} 筆`);
      return;
    } catch (e) { if (i >= 8) throw e; console.log(`${name} 第 ${i + 1} 次失敗（${e.message}），再試`); await wait(5000 * (i + 1)); }
  }
}
async function download(){
  fs.mkdirSync(CACHE, { recursive: true });
  for (const n of ['GetRoute', 'GetStop']) fs.writeFileSync(path.join(CACHE, n + '.json'), await bus(n));
  await overpass('rels', `rel["type"="route"]["route"="bus"](${BOX});out body;`);
  await overpass('roads', `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|busway|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|road)$"](${BOX});out body geom;`);
}
async function collect(minutes){
  const seen = new Set(), end = Date.now() + minutes * 60000, file = path.join(CACHE, 'gps.tsv');
  while (Date.now() < end) {
    try {
      const rows = [];
      for (const b of JSON.parse(await bus('GetBusData')).BusInfo) {
        const k = b.BusID + b.DataTime;
        if (seen.has(k) || b.DutyStatus !== '1' || b.RouteID === '0') continue;
        seen.add(k); rows.push([b.BusID, b.DataTime, b.RouteID, b.GoBack, b.Longitude, b.Latitude, b.Speed, b.Azimuth].join('\t'));
      }
      if (rows.length) fs.appendFileSync(file, rows.join('\n') + '\n');
    } catch (e) { console.log(e.message); }
    await wait(20000);
  }
  console.log(`共 ${seen.size} 筆定位`);
}

/* ---------- 讀檔 ---------- */
function city(){
  const byPath = new Map(), routes = new Map(), stops = new Map();   // stops 的鍵：路線編號 * 2 + 方向
  for (const r of read('GetRoute').BusInfo) { byPath.set(r.pathAttributeId, r.Id); if (!routes.has(r.Id)) routes.set(r.Id, r.nameZh); }
  for (const s of read('GetStop').BusInfo) {
    if (!routes.has(s.routeId)) continue;
    const k = s.routeId * 2 + (s.goBack === '1' ? 1 : 0);
    if (!stops.has(k)) stops.set(k, []);
    stops.get(k).push({ id: s.Id, seq: s.seqNo, name: s.nameZh, x: X(+(s.showLon || s.longitude)), y: Y(+(s.showLat || s.latitude)) });
  }
  for (const l of stops.values()) l.sort((a, b) => a.seq - b.seq);
  return { byPath, routes, stops };
}
function fixes(byPath, routes){
  const out = new Map(), f = path.join(CACHE, 'gps.tsv');
  if (!fs.existsSync(f)) return out;
  for (const line of fs.readFileSync(f, 'utf8').trim().split('\n')) {
    const [id, , pathId, back, lng, lat, speed, az] = line.split('\t'), r = byPath.get(+pathId);
    if (!routes.has(r)) continue;
    const k = r * 2 + (back === '1' ? 1 : 0);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push({ id, x: X(+lng), y: Y(+lat), speed: +speed, az: +az });
  }
  return out;
}

/* ---------- 路網：每段路兩條有向邊，e 和 e ^ 1 互為反向 ---------- */
const CLASS = { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1, unclassified: 1.15, residential: 1.25, living_street: 1.6, service: 1.7, busway: .9, road: 1.3 };
const WRONG_WAY = 6, CELL = 100;
function network(){
  const index = new Map(), nx = [], ny = [], from = [], to = [], way = [], cost = [], out = [];
  for (const w of read('roads').elements) {
    const t = w.tags, kind = t.highway.replace('_link', '');
    let c = CLASS[kind] || 1.3;
    if (/^(no|private)$/.test(t.access || '') && !/yes|designated/.test((t.bus || '') + (t.psv || ''))) c *= 2.2;
    if (t.bus === 'no') c *= 3;
    if (/parking_aisle|driveway|drive-through/.test(t.service || '')) c *= 1.8;
    const contra = t['oneway:bus'] === 'no' || t['oneway:psv'] === 'no' || /opposite/.test((t.busway || '') + (t['busway:left'] || ''));
    const one = !contra && (/^(yes|1|true)$/.test(t.oneway || '') || t.junction === 'roundabout' || (t.highway === 'motorway' && t.oneway !== 'no'));
    const rev = !contra && t.oneway === '-1';
    const n = w.nodes.map((id, i) => {
      let v = index.get(id);
      if (v === undefined) { v = nx.length; index.set(id, v); nx.push(X(w.geometry[i].lon)); ny.push(Y(w.geometry[i].lat)); out.push([]); }
      return v;
    });
    const add = (a, b, k) => { out[a].push(from.length); from.push(a); to.push(b); way.push(w.id); cost.push(k); };
    for (let i = 1; i < n.length; i++) if (n[i - 1] !== n[i]) { add(n[i - 1], n[i], rev ? c * WRONG_WAY : c); add(n[i], n[i - 1], one ? c * WRONG_WAY : c); }
  }
  const len = from.map((a, e) => Math.hypot(nx[to[e]] - nx[a], ny[to[e]] - ny[a])), grid = new Map();
  const cell = (i, j) => (i + 2000) * 5000 + j + 2000, at = v => Math.floor(v / CELL);
  for (let e = 0; e < from.length; e += 2) {
    const a = from[e], b = to[e];
    for (let i = at(Math.min(nx[a], nx[b])); i <= at(Math.max(nx[a], nx[b])); i++)
      for (let j = at(Math.min(ny[a], ny[b])); j <= at(Math.max(ny[a], ny[b])); j++) {
        const k = cell(i, j); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(e);
      }
  }
  // (x, y) 附近 r 公尺內的路段：{ e, d 距離, t 在路段上的比例, side 右側為正 }
  const near = (x, y, r) => {
    const seen = new Set(), res = [], n = Math.ceil(r / CELL);
    for (let i = at(x) - n; i <= at(x) + n; i++) for (let j = at(y) - n; j <= at(y) + n; j++) for (const e of grid.get(cell(i, j)) || []) {
      if (seen.has(e)) continue; seen.add(e);
      const ax = nx[from[e]], ay = ny[from[e]], dx = nx[to[e]] - ax, dy = ny[to[e]] - ay, l = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)), d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d <= r) res.push({ e, d, t, side: (x - ax) * dy - (y - ay) * dx });
    }
    return res.sort((a, b) => a.d - b.d);
  };
  return { nx, ny, from, to, way, cost, len, out, near };
}

/* ---------- OpenStreetMap 裡同一路公車走的道路 ---------- */
function relations(){
  const list = read('rels').elements.map(r => ({ ref: (r.tags.ref || '').replace(/\s/g, ''), name: (r.tags.name || '').replace(/\s/g, ''),
    ways: r.members.filter(m => m.type === 'way' && !/platform|stop/.test(m.role)).map(m => m.ref) }));
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return name => {
    const q = name.replace(/\s/g, ''), re = new RegExp(`(^|[^0-9A-Za-z紅藍綠棕小])${esc(q)}($|[^0-9A-Za-z區副預快直夜])`);
    let hit = list.filter(r => r.ref === q), k = .6;
    if (!hit.length) hit = list.filter(r => re.test(r.name));
    if (!hit.length) {   // 262區 → 262：大部分路段相同，但不要太相信
      const base = q.replace(/(區|副|預|快|直|夜|通勤|\(.*\)|經.*|新台五|重慶)+$/, '');
      if (base && base !== q) { hit = list.filter(r => r.ref === base); k = .8; }
    }
    return { ways: new Set(hit.flatMap(r => r.ways)), k };
  };
}

/* ---------- 對路 ---------- */
const U_TURN = 400;
function matcher(G, relFor, gps){
  const { nx, ny, from, to, way, cost, len, out, near } = G, N = nx.length;
  const D = new Float64Array(N), par = new Int32Array(N), seen = new Int32Array(N), done = new Int32Array(N);
  let stamp = 0, hk = [], hv = [];
  const push = (k, v) => { let i = hk.length; hk.push(k); hv.push(v); while (i) { const p = (i - 1) >> 1; if (hk[p] <= k) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; } hk[i] = k; hv[i] = v; };
  const pop = () => {
    const top = hv[0], k = hk.pop(), v = hv.pop(), n = hk.length;
    if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && hk[c + 1] < hk[c]) c++; if (hk[c] >= k) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; } hk[i] = k; hv[i] = v; }
    return top;
  };
  return (key, name, stops) => {
    const rel = relFor(name), driven = new Set();
    for (const p of gps.get(key) || []) if (p.speed >= 5) for (const { e } of near(p.x, p.y, 14)) for (const f of [e, e ^ 1])
      if (turn(heading(nx[from[f]], ny[from[f]], nx[to[f]], ny[to[f]]), p.az) < 40) driven.add(f);
    const w = e => len[e] * cost[e] * (rel.ways.has(way[e]) ? rel.k : 1) * (driven.has(e) ? .55 : 1);
    const S = [], cand = [];
    for (const s of stops) {
      let c = []; for (let r = 60; !c.length && r <= 480; r *= 2) c = near(s.x, s.y, r);
      const o = [];
      for (const { e, d, t, side } of c.slice(0, 14)) for (const f of [e, e ^ 1]) {
        if (cost[f] >= WRONG_WAY * .9) continue;
        const right = f === e ? side : -side;
        o.push({ e: f, t: f === e ? t : 1 - t, d, c: d * d / 10 + (right < 0 && d > 4 ? 60 : 0) + Math.max(0, cost[f] - 1.3) * 25 });
      }
      if (o.length) { S.push(s); cand.push(o.sort((a, b) => a.c - b.c).slice(0, 12)); }
    }
    if (S.length < 2) return null;

    let total = cand[0].map(c => c.c); const back = []; let breaks = 0;
    for (let q = 1; q < S.length; q++) {
      const P = cand[q - 1], Q = cand[q], limit = Math.hypot(S[q].x - S[q - 1].x, S[q].y - S[q - 1].y) * 3.5 + 3000;
      const best = Q.map(() => Infinity), via = Q.map(() => null), want = new Map(), floor = Math.min(...total);
      Q.forEach((c, j) => { const v = from[c.e]; if (!want.has(v)) want.set(v, []); want.get(v).push(j); });
      P.forEach((p, i) => {
        if (total[i] > floor + 1500) return;
        Q.forEach((c, j) => { if (c.e === p.e && c.t >= p.t - 1e-6) { const v = total[i] + (c.t - p.t) * w(p.e) + c.c; if (v < best[j]) { best[j] = v; via[j] = { i, edges: null }; } } });
        stamp++; hk = []; hv = []; let left = want.size;
        const s0 = to[p.e]; D[s0] = (1 - p.t) * w(p.e); par[s0] = -1; seen[s0] = stamp; push(D[s0], s0);
        while (hk.length) {
          const d = hk[0], u = pop(); if (done[u] === stamp) continue; done[u] = stamp; if (d > limit) break;
          const last = par[u] < 0 ? p.e : par[u];
          if (want.has(u)) {
            for (const j of want.get(u)) {
              const c = Q[j], v = total[i] + d + c.t * w(c.e) + (last === (c.e ^ 1) ? U_TURN : 0) + c.c;
              if (v < best[j]) { const edges = []; for (let n = u; par[n] >= 0; n = from[par[n]]) edges.push(par[n]); best[j] = v; via[j] = { i, edges: edges.reverse() }; }
            }
            if (!--left) break;
          }
          for (const e of out[u]) { const v = to[e], nd = d + w(e) + (e === (last ^ 1) ? U_TURN : 0); if (seen[v] !== stamp || nd < D[v]) { seen[v] = stamp; D[v] = nd; par[v] = e; push(nd, v); } }
        }
      });
      if (best.every(v => v === Infinity)) { const i = total.indexOf(floor); breaks++; Q.forEach((c, j) => { best[j] = floor + 5000 + c.c; via[j] = { i, edges: null }; }); }
      back.push(via); total = best;
    }
    const pick = [total.indexOf(Math.min(...total))];
    for (let q = back.length - 1; q >= 0; q--) pick.unshift(back[q][pick[0]].i);

    const at = c => [nx[from[c.e]] + (nx[to[c.e]] - nx[from[c.e]]) * c.t, ny[from[c.e]] + (ny[to[c.e]] - ny[from[c.e]]) * c.t];
    const pts = [at(cand[0][pick[0]])], marks = [[S[0].id, 0]]; let wrong = 0;
    const add = p => { const l = pts[pts.length - 1]; if (Math.hypot(p[0] - l[0], p[1] - l[1]) > .05) pts.push(p); };
    for (let q = 1; q < S.length; q++) {
      const c = cand[q][pick[q]], b = back[q - 1][pick[q]], p = cand[q - 1][pick[q - 1]];
      if (b.edges) { add([nx[to[p.e]], ny[to[p.e]]]); for (const e of b.edges) { add([nx[to[e]], ny[to[e]]]); if (cost[e] >= WRONG_WAY * .9) wrong += len[e]; } }
      add(at(c)); marks.push([S[q].id, pts.length - 1]);
    }
    return { key, name, breaks, wrong: Math.round(wrong), ...simplify(pts, marks, 1.2) };
  };
}
// 拿掉幾乎在直線上的點（誤差 tol 公尺以內），站牌的點一定留著
function simplify(pts, marks, tol){
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1; for (const m of marks) keep[m[1]] = 1;
  const cut = (a, b) => {
    const [ax, ay] = pts[a], dx = pts[b][0] - ax, dy = pts[b][1] - ay, l = dx * dx + dy * dy || 1e-9; let far = 0, k = -1;
    for (let i = a + 1; i < b; i++) { const t = Math.max(0, Math.min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / l)), d = Math.hypot(pts[i][0] - ax - t * dx, pts[i][1] - ay - t * dy); if (d > far) { far = d; k = i; } }
    if (far > tol) { keep[k] = 1; cut(a, k); cut(k, b); }
  };
  let prev = 0; for (let i = 1; i < pts.length; i++) if (keep[i]) { cut(prev, i); prev = i; }
  const at = []; let n = 0; for (let i = 0; i < pts.length; i++) at.push(keep[i] ? n++ : -1);
  return { pts: pts.filter((_, i) => keep[i]), marks: marks.map(m => [m[0], at[m[1]]]) };
}
function encode(pts){
  let out = '', a = 0, b = 0;
  const put = v => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>>= 5; } out += String.fromCharCode(v + 63); };
  for (const [x, y] of pts) { const p = Math.round((LNG0 + x / KX) * 1e6), q = Math.round((LAT0 + y / KY) * 1e6); put(p - a); put(q - b); a = p; b = q; }
  return out;
}

function work({ part, parts }){
  const { byPath, routes, stops } = city(), match = matcher(network(), relations(), fixes(byPath, routes));
  return [...stops.keys()].filter((_, i) => i % parts === part).map(k => match(k, routes.get(k >> 1), stops.get(k))).filter(Boolean);
}
async function build(){
  const parts = Math.min(6, Math.max(1, os.cpus().length >> 1));
  const all = (await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((ok, no) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { part, parts }, resourceLimits: { maxOldGenerationSizeMb: 4000 } });
    w.on('message', ok); w.on('error', no);
  })))).flat().sort((a, b) => a.key - b.key);
  const out = {};
  for (const r of all) (out[r.key >> 1] ??= [null, null])[r.key & 1] = { p: encode(r.pts), s: r.marks.flat() };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ source: 'OpenStreetMap', built: new Date().toISOString().slice(0, 10), routes: out }));
  console.log(`${Object.keys(out).length} 條路線、${all.length} 個方向，${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB`);
  const odd = all.filter(r => r.breaks || r.wrong > 150);
  if (odd.length) console.log('請看一下：' + odd.map(r => `${r.name}（${r.key & 1 ? '返' : '去'}）${r.breaks ? ` 斷 ${r.breaks} 處` : ''}${r.wrong > 150 ? ` 逆向 ${r.wrong} 公尺` : ''}`).join('、'));
}

/* ---------- 用公車定位檢查 ---------- */
export function decode(str){
  const out = []; let i = 0, a = 0, b = 0;
  const next = () => { let r = 0, s = 0, c; do { c = str.charCodeAt(i++) - 63; r |= (c & 31) << s; s += 5; } while (c >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { a += next(); b += next(); out.push([a / 1e6, b / 1e6]); }
  return out;
}
function check(){
  const { byPath, routes } = city(), gps = fixes(byPath, routes), R = JSON.parse(fs.readFileSync(OUT, 'utf8')).routes, all = [], bad = [];
  const off = (l, p) => { let m = 1e9; for (let i = 1; i < l.length; i++) { const [ax, ay] = l[i - 1], dx = l[i][0] - ax, dy = l[i][1] - ay, t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / (dx * dx + dy * dy || 1e-9))); m = Math.min(m, Math.hypot(p.x - ax - t * dx, p.y - ay - t * dy)); } return m; };
  for (const [k, list] of gps) {
    const l = (R[k >> 1] || []).map(d => d && decode(d.p).map(c => [X(c[0]), Y(c[1])])); if (!l.some(Boolean)) continue;
    const d = list.map(p => Math.min(...l.filter(Boolean).map(x => off(x, p)))); all.push(...d);
    const cars = new Set(list.filter((_, i) => d[i] > 40 && d[i] < 1500).map(p => p.id)), n = d.filter(v => v > 40 && v < 1500).length;
    if (n >= 4 && n / d.length > .08) bad.push([n / d.length, `${routes.get(k >> 1)}（${k & 1 ? '返' : '去'}） ${n}/${d.length} 筆、${cars.size} 輛車超過 40 公尺`]);
  }
  all.sort((a, b) => a - b); const pc = t => (100 * all.filter(v => v > t).length / all.length).toFixed(1) + '%';
  console.log(`${all.length} 筆定位，離路線中位 ${all[all.length >> 1].toFixed(1)} 公尺；超過 20 公尺 ${pc(20)}、40 公尺 ${pc(40)}、100 公尺 ${pc(100)}`);
  console.log(bad.sort((a, b) => b[0] - a[0]).map(b => '  ' + b[1]).join('\n') || '沒有明顯對不上的路線');
}

if (!isMainThread) parentPort.postMessage(work(workerData));
else {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'download') await download();
  else if (cmd === 'gps') await collect(+arg || 30);
  else if (cmd === 'build') await build();
  else if (cmd === 'check') check();
  else console.log('用法：node tools/build_roads.mjs download | gps [分鐘] | build | check');
}
