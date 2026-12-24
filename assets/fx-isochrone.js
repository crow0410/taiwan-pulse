/* fx-isochrone：從這裡出發能到哪（等時圈）
   點地圖選出發點，估算走路、YouBike、公車直達在 10／15／20 分鐘內能到的範圍。
   用格網算每格最短幾分鐘，整張格網交給顯示卡當成一張「時間地圖」，著色器在每個畫素算出它是幾分鐘，
   直接畫出三段色塊和分界線。邊界因此永遠平滑，放大也不會看到格子；資料沒變時每格幾乎沒有 JS 成本。
   - 走路：每分鐘 75 公尺，直線 × 1.25
   - YouBike：走到附近有車可借的站，騎每分鐘 200 公尺（直線 × 1.3），借還各 1 分，還到有空位的站再走路
   - 公車：走到 450 公尺內的站牌，等車用即時到站時間（趕不上算下一班，沒資料用半個班距），
     車上時間用該路線現在的平均車速（8–22 km/h），只算直達、不轉乘 */
(() => {
  if (typeof TPFX === 'undefined' || typeof deck === 'undefined') return;

  const WALK = 75, WALK_K = 1.25, BIKE = 200, BIKE_K = 1.3, NEAR = 450, BIKE_NEAR = 800;
  const MPM = WALK / WALK_K;                 // 走路每分鐘前進的直線距離（60 公尺）
  const KXm = Math.cos(25.05 * Math.PI / 180) * 111320, KYm = 110540;
  const LEVELS = { 10: [3, 7, 10], 15: [5, 10, 15], 20: [7, 14, 20] };
  const ANIM = 1500, BIG = 1e4;
  const lite = isPhone() || matchMedia('(pointer:coarse)').matches;
  const MODES = { walk: '走路', bike: 'YouBike', bus: '公車', all: '全部方式' };

  const st = { mode: 'all', limit: 15, origin: null, originName: '', picking: false, res: null,
    animAt: 0, beforeId: null, styleRef: null, ms: 0, job: 0 };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const dist = (a, b) => Math.hypot((a.lng - b.lng) * KXm, (a.lat - b.lat) * KYm);
  const ease = p => 1 - Math.pow(1 - p, 3);
  const km = m => m >= 1000 ? `${(m / 1000).toFixed(1)} 公里` : `${Math.round(m / 50) * 50} 公尺`;
  const html = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------------- 顏色：同一個湖水綠由深到淺（外圈→內圈），避開紅黃藍的車速語意 ---------------- */
  const PAL = {
    streets: { fill: [[92, 205, 200, 62], [38, 172, 170, 84], [0, 132, 138, 112]], line: [0, 104, 112, 255], edge: [255, 255, 255, 230], ride: [0, 104, 112, 170] },
    night: { fill: [[64, 176, 200, 78], [84, 214, 214, 112], [160, 248, 234, 150]], line: [190, 255, 246, 255], edge: [18, 32, 58, 190], ride: [190, 255, 246, 150] },
    photo: { fill: [[80, 205, 205, 84], [90, 226, 220, 104], [160, 250, 236, 130]], line: [230, 255, 252, 255], edge: [18, 32, 58, 190], ride: [230, 255, 252, 190] }
  };
  const pal = b => PAL[b] || PAL.night;

  /* ---------------- 靜態資料快取 ---------------- */
  let stopsArr = null, stopsN = 0;
  function allStops(){
    if (!stopsArr || stopsN !== stopById.size) { stopsArr = [...stopById.values()]; stopsN = stopById.size; }
    return stopsArr;
  }
  // 每條路線每個方向：站序 + 沿路距離（有實際道路形狀就用道路里程，否則站間直線 × 1.25）
  const seqCache = new Map();
  function routeSeq(route, dir){
    const key = route * 2 + dir, line = lineFor(route, dir), c = seqCache.get(key);
    if (c && c.line === line) return c;
    const list = routeStops.get(route)?.[dir] || [];
    const roadM = line && line.road ? new Map(line.stops.map(x => [x.id, x.m])) : null;
    const seq = [], idx = new Map();
    let m = 0, prev = null;
    for (const s of list) {
      if (prev) {
        const straight = dist(prev, s);
        const a = roadM && roadM.get(prev.id), b = roadM && roadM.get(s.id);
        const road = a != null && b != null ? b - a : NaN;
        m += road > 0 && road < straight * 3 + 300 ? road : straight * WALK_K;
      }
      idx.set(s, seq.length); seq.push({ s, m }); prev = s;
    }
    const out = { line, seq, idx, roadM };
    seqCache.set(key, out);
    return out;
  }

  /* ---------------- 班距、營運時段、車速 ---------------- */
  function headwayMin(r){
    const parse = s => { const x = /(\d+)\D+(\d+)/.exec(s || ''); const v = x ? (+x[1] + +x[2]) / 2 : 0; return v > 0 ? v : null; };
    const d = new Date(), h = d.getHours(), weekend = d.getDay() % 6 === 0;
    const peak = !weekend && ((h >= 7 && h < 9) || (h >= 17 && h < 19));
    return (peak ? parse(r.peak) ?? parse(r.off) : parse(r.off) ?? parse(r.peak)) ?? 15;
  }
  // 首班前 5 分到末班發車後 40 分（車還在路上）都算營運中；跨午夜的夜間路線也算得對
  function inService(r){
    if (!r.first || !r.last) return true;
    const toM = s => +s.slice(0, 2) * 60 + +s.slice(3, 5);
    const a = toM(r.first), b = toM(r.last);
    if (!isFinite(a) || !isFinite(b) || a === b) return true;
    const d = new Date(), t = d.getHours() * 60 + d.getMinutes();
    const len = (b - a + 1440) % 1440 + 45;
    return ((t - (a - 5)) % 1440 + 1440) % 1440 <= len;
  }
  function speeds(){
    const sum = new Map(); let all = 0, n = 0;
    for (const b of buses) { const s = sum.get(b.route) || [0, 0]; s[0] += b.speed; s[1]++; sum.set(b.route, s); all += b.speed; n++; }
    const city = n ? all / n : 15;
    return { city, of: r => { const s = sum.get(r); return clamp(s && s[1] >= 2 ? s[0] / s[1] : city, 8, 22); } };
  }

  /* ---------------- 各交通方式的「到達點」 ---------------- */
  // 每個到達點 {lng, lat, t}：在 t 分鐘到這裡，之後再走路
  function busSeeds(O, T){
    if (typeof staticReady !== 'undefined' && !staticReady) return null;
    if (!stopById.size) return null;
    const age = (Date.now() - etaAt) / 1000, sp = speeds(), best = new Map(), used = new Set(), trips = new Map();
    for (const s of allStops()) {
      const d = dist(O, s); if (d > NEAR) continue;
      const r = routes.get(s.route); if (!r) continue;
      const v = eta.get(s.id);
      if (v === -2 || v === -3 || v === -4) continue;          // 交管不停靠、末班已過、今日未營運
      if (!(v >= 0) && !inService(r)) continue;                 // 有即時到站就以即時為準
      const walk1 = d * WALK_K / WALK, H = headwayMin(r);
      let wait;
      if (v >= 0) { const left = Math.max(0, v - age) / 60; wait = left >= walk1 ? left - walk1 : ((left - walk1) % H + H) % H; }
      else wait = H / 2;
      const t0 = walk1 + wait; if (t0 >= T) continue;
      const rs = routeSeq(s.route, s.dir), i = rs.idx.get(s); if (i == null) continue;
      const mpm = sp.of(s.route) * 1000 / 60, m0 = rs.seq[i].m;
      let last = i;
      for (let j = i + 1; j < rs.seq.length; j++) {
        const t = t0 + (rs.seq[j].m - m0) / mpm; if (t > T) break;
        last = j;
        const q = rs.seq[j].s, k = q.loc || q.id, b = best.get(k);
        used.add(s.route);
        if (!b || t < b.t) best.set(k, { lng: q.lng, lat: q.lat, t, name: q.name, route: s.route, board: s.name, wait });
      }
      // 每條路線每個方向只留坐得最遠的那一段，畫成「觸手」
      const tk = s.route * 2 + s.dir, prev = trips.get(tk);
      if (last > i && (!prev || rs.seq[last].m - m0 > prev.len)) trips.set(tk, { rs, i, last, len: rs.seq[last].m - m0 });
    }
    return { seeds: [...best.values()], routes: used, paths: [...trips.values()].map(tripPath) };
  }
  function bikeSeeds(O, T){
    if (!stations.length) return null;
    const rentable = stations.filter(s => s.rent > 0).map(s => [s, dist(O, s)])
      .filter(x => x[1] <= BIKE_NEAR).sort((a, b) => a[1] - b[1]).slice(0, 3);
    const best = new Map();
    for (const [a, d] of rentable) {
      const t0 = d * WALK_K / WALK + 1;                          // 走到站 + 借車 1 分
      if (t0 + 1 >= T) continue;
      const maxR = (T - t0 - 1) * BIKE / BIKE_K;
      for (const b of stations) {
        if (b === a || b.ret <= 0) continue;
        const dd = dist(a, b); if (dd > maxR) continue;
        const t = t0 + dd * BIKE_K / BIKE + 1;                    // 騎車 + 還車 1 分
        const prev = best.get(b.id);
        if (!prev || t < prev.t) best.set(b.id, { lng: b.lng, lat: b.lat, t, name: b.name, from: a.name, d: dist(O, b) });
      }
    }
    return { seeds: [...best.values()], start: rentable[0] ? rentable[0][0] : null };
  }

  // 坐車那一段的路徑：有實際道路形狀就沿道路，否則連站牌
  function tripPath({ rs, i, last }){
    const a = rs.seq[i].s, b = rs.seq[last].s, L = rs.line;
    const m0 = rs.roadM && rs.roadM.get(a.id), m1 = rs.roadM && rs.roadM.get(b.id);
    if (L && L.road && m0 != null && m1 != null && m1 > m0) {
      const out = [[a.lng, a.lat]];
      for (let k = 0; k < L.cum.length; k++) if (L.cum[k] > m0 && L.cum[k] < m1) out.push(L.coords[k]);
      out.push([b.lng, b.lat]);
      return out;
    }
    return rs.seq.slice(i, last + 1).map(x => [x.s.lng, x.s.lat]);
  }

  /* ---------------- 格網：每個節點最短幾分鐘 ---------------- */
  function field(O, seeds, T){
    const pts = [{ x: 0, y: 0, t: 0 }];
    for (const s of seeds) if (s.t < T) pts.push({ x: (s.lng - O.lng) * KXm, y: (s.lat - O.lat) * KYm, t: s.t });
    pts.sort((a, b) => a.t - b.t);
    let R = 0;
    const box = [0, 0, 0, 0];   // 實際能到的範圍（公尺），給鏡頭對焦用
    for (const p of pts) {
      const rem = (T - p.t) * MPM;
      R = Math.max(R, Math.hypot(p.x, p.y) + rem);
      box[0] = Math.min(box[0], p.x - rem); box[1] = Math.min(box[1], p.y - rem);
      box[2] = Math.max(box[2], p.x + rem); box[3] = Math.max(box[3], p.y + rem);
    }
    const cell = clamp(Math.max(box[2] - box[0], box[3] - box[1]) / (lite ? 300 : 520), 16, 45);
    const PAD = 4;
    const x0 = (Math.floor(box[0] / cell) - PAD) * cell, y0 = (Math.floor(box[1] / cell) - PAD) * cell;
    const nx = Math.ceil((box[2] - x0) / cell) + PAD + 1, ny = Math.ceil((box[3] - y0) / cell) + PAD + 1;
    const g = new Float32Array(nx * ny).fill(BIG);
    for (const p of pts) {
      const cx = (p.x - x0) / cell, cy = (p.y - y0) / cell, ni = Math.round(cx), nj = Math.round(cy);
      // 這個點已經有更快的方式走到：它的整個走路圈都會被蓋過去，不用畫
      const near = g[nj * nx + ni];
      if (near < BIG && near + Math.hypot(cx - ni, cy - nj) * cell / MPM <= p.t) continue;
      const rc = (T - p.t) * MPM / cell + 3, rc2 = rc * rc, step = cell / MPM;
      const i0 = Math.max(0, Math.ceil(cx - rc)), i1 = Math.min(nx - 1, Math.floor(cx + rc));
      const j0 = Math.max(0, Math.ceil(cy - rc)), j1 = Math.min(ny - 1, Math.floor(cy + rc));
      for (let j = j0; j <= j1; j++) {
        const dy = j - cy, row = j * nx;
        for (let i = i0; i <= i1; i++) {
          const dx = i - cx, d2 = dx * dx + dy * dy; if (d2 > rc2) continue;
          const v = p.t + Math.sqrt(d2) * step;
          if (v < g[row + i]) g[row + i] = v;
        }
      }
    }
    // 超出範圍的格子壓到剛好比時限多一點，著色器內插時邊界才不會被極大值扯歪
    const top = T + 3 * cell / MPM;
    let inside = 0, far = 0;
    for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) {
      if (g[k] > top) { g[k] = top; continue; }
      if (g[k] > T) continue;
      inside++;
      const x = x0 + i * cell, y = y0 + j * cell; far = Math.max(far, x * x + y * y);
    }
    return { g, tex: soften(g, nx, ny, cell), nx, ny, x0, y0, cell, O, T, R, box, far: Math.sqrt(far) + cell, area: inside * cell * cell };
  }
  // 畫圖用的副本：把一個個走路圈交界的尖凹痕撫平。只往下修、最多修 SOFT 分鐘（走路約 25 公尺），數字統計仍用原始格網
  const SOFT = .4;
  function soften(g, nx, ny, cell){
    const r = Math.max(1, Math.round(34 / cell));
    let a = Float32Array.from(g), b = new Float32Array(g.length);
    for (let pass = 0; pass < 4; pass++) {            // 橫、直各兩次的方框模糊，接近高斯
      const h = pass % 2 === 0, n = h ? nx : ny, lines = h ? ny : nx, d = h ? 1 : nx, w = 2 * r + 1;
      for (let l = 0; l < lines; l++) {
        const at = h ? l * nx : l; let sum = 0;
        for (let k = -r; k <= r; k++) sum += a[at + clamp(k, 0, n - 1) * d];
        for (let i = 0; i < n; i++) { b[at + i * d] = sum / w; sum += a[at + Math.min(n - 1, i + r + 1) * d] - a[at + Math.max(0, i - r) * d]; }
      }
      const c = a; a = b; b = c;
    }
    for (let k = 0; k < g.length; k++) a[k] = Math.max(g[k] - SOFT, Math.min(g[k], a[k]));
    return a;
  }
  // 查某一點（相對出發點的公尺）幾分鐘
  function sample(F, x, y){
    const u = (x - F.x0) / F.cell, v = (y - F.y0) / F.cell, i = Math.floor(u), j = Math.floor(v);
    if (i < 0 || j < 0 || i >= F.nx - 1 || j >= F.ny - 1) return BIG;
    const a = u - i, b = v - j, k = j * F.nx + i, g = F.g;
    return (g[k] * (1 - a) + g[k + 1] * a) * (1 - b) + (g[k + F.nx] * (1 - a) + g[k + F.nx + 1] * a) * b;
  }
  // 從出發點往畫面上某個角度走，走到第 L 分鐘的位置（放分鐘標籤）
  function reach(F, L, deg){
    const r = (deg + map.getBearing()) * Math.PI / 180, sx = Math.sin(r), sy = Math.cos(r);
    let d = 0;
    while (d < F.far && sample(F, sx * d, sy * d) < L) d += F.cell / 2;
    return [F.O.lng + sx * d / KXm, F.O.lat + sy * d / KYm];
  }

  /* ---------------- 等時圈圖層：一片平面，每個畫素查時間地圖 ---------------- */
  const VS = `#version 300 es
#define SHADER_NAME iso-vs
uniform vec4 isoBox; uniform vec2 isoDeg; uniform vec2 isoSize;
out vec2 vCell; out vec2 vM;
void main(){
  vec2 k = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vM = mix(isoBox.xy, isoBox.zw, k);
  vCell = k * (isoSize - 1.);
  geometry.position = vec4(project_position(vec3(vM * isoDeg, 0.)), 1.);
  gl_Position = project_common_position_to_clipspace(geometry.position);
}`;
  const FS = `#version 300 es
#define SHADER_NAME iso-fs
precision highp float;
precision highp sampler2D;
in vec2 vCell; in vec2 vM;
uniform sampler2D isoTex; uniform vec2 isoSize; uniform vec3 isoLevel; uniform float isoFront; uniform float isoSoft;
uniform vec4 isoFill0; uniform vec4 isoFill1; uniform vec4 isoFill2; uniform vec4 isoLine; uniform vec4 isoEdge;
out vec4 fragColor;
float cellAt(ivec2 p){ return texelFetch(isoTex, clamp(p, ivec2(0), ivec2(isoSize) - 1), 0).r; }
vec4 spline(float f){ float g = 1. - f; return vec4(g * g * g, 3. * f * f * f - 6. * f * f + 4., 3. * g * g * g - 6. * g * g + 4., f * f * f) / 6.; }
float minutes(vec2 c){                       // 三次 B 樣條內插，等時線才會圓順
  ivec2 b = ivec2(floor(c)); vec2 f = c - floor(c); vec4 wx = spline(f.x), wy = spline(f.y); float s = 0.;
  for (int j = 0; j < 4; j++) { float r = 0.; for (int i = 0; i < 4; i++) r += wx[i] * cellAt(b + ivec2(i - 1, j - 1)); s += wy[j] * r; }
  return s;
}
void over(inout vec4 a, vec3 c, float k){ float o = k + a.a * (1. - k); a.rgb = o > 0. ? (c * k + a.rgb * a.a * (1. - k)) / o : c; a.a = o; }
void main(){
  float t = minutes(vCell), aa = max(fwidth(t), 1e-4), r = length(vM);
  float show = isoFront < 0. ? 1. : 1. - smoothstep(isoFront - isoSoft, isoFront, r);
  if (t > isoLevel.z + aa * 4. || show <= 0.) discard;
  vec4 fill = t < isoLevel.x ? isoFill0 : t < isoLevel.y ? isoFill1 : isoFill2;
  fill = mix(fill, isoFill1, smoothstep(isoLevel.x - aa * .5, isoLevel.x + aa * .5, t) * step(t, isoLevel.x + aa));
  vec4 c = vec4(fill.rgb, fill.a * (1. - smoothstep(isoLevel.z - aa * .5, isoLevel.z + aa * .5, t)));
  float inner = min(abs(t - isoLevel.x), abs(t - isoLevel.y)) / aa, outer = abs(t - isoLevel.z) / aa;
  over(c, isoEdge.rgb, isoEdge.a * (1. - smoothstep(2.4, 3.6, outer)));
  over(c, isoLine.rgb, isoLine.a * .62 * (1. - smoothstep(.45, 1.35, inner)));
  over(c, isoLine.rgb, isoLine.a * (1. - smoothstep(1.1, 2., outer)));
  if (isoFront >= 0. && t < isoLevel.z) {    // 揭露時最前緣一道亮邊
    float lead = 1. - clamp((isoFront - isoSoft * .55 - r) / (isoSoft * 1.1), 0., 1.);
    over(c, isoLine.rgb, .5 * lead * lead);
  }
  fragColor = vec4(c.rgb, c.a * show);
}`;
  class IsoLayer extends deck.Layer {
    initializeState(){
      this.setState({ model: new luma.Model(this.context.device, { id: 'iso-model', ...this.getShaders({ vs: VS, fs: FS, modules: [deck.project32] }),
        bufferLayout: [], topology: 'triangle-strip', vertexCount: 4, isInstanced: false }), tex: null, of: null });
    }
    finalizeState(ctx){ this.state.tex && this.state.tex.destroy(); super.finalizeState(ctx); }
    draw(){
      const { F, u } = this.props, s = this.state;
      if (s.of !== F) {
        s.tex && s.tex.destroy();
        s.tex = this.context.device.createTexture({ id: 'iso-tex', data: F.tex, width: F.nx, height: F.ny, format: 'r32float', mipmaps: false,
          sampler: { minFilter: 'nearest', magFilter: 'nearest', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' } });
        s.of = F;
      }
      s.model.setBindings({ isoTex: s.tex });
      s.model.setUniforms({ isoBox: [F.x0, F.y0, F.x0 + (F.nx - 1) * F.cell, F.y0 + (F.ny - 1) * F.cell], isoDeg: [1 / KXm, 1 / KYm], isoSize: [F.nx, F.ny], ...u });
      s.model.draw(this.context.renderPass);
    }
  }
  IsoLayer.layerName = 'FxIsoLayer';
  IsoLayer.defaultProps = { F: { type: 'object', value: null }, u: { type: 'object', value: {} } };

  /* ---------------- 計算 ---------------- */
  function compute(kind){
    if (!st.origin) return;
    const job = ++st.job;
    if (kind !== 'refresh') setStatus('計算中…');
    setTimeout(() => {
      if (job !== st.job || !st.origin) return;
      const t0 = performance.now(), O = st.origin, T = st.limit;
      const bus = busSeeds(O, T), bike = bikeSeeds(O, T);
      const seeds = [];
      if ((st.mode === 'bike' || st.mode === 'all') && bike) seeds.push(...bike.seeds);
      if ((st.mode === 'bus' || st.mode === 'all') && bus) seeds.push(...bus.seeds);
      const F = field(O, seeds, T);
      let far = null;
      if (bus) for (const s of bus.seeds) { const d = dist(O, s); if (!far || d > far.d) far = { ...s, d }; }
      let bikeFar = 0;
      if (bike) for (const s of bike.seeds) bikeFar = Math.max(bikeFar, s.d);
      // 公車路段依「離出發點多遠」揭露，和色塊同一道前緣
      const rides = bus ? bus.paths.map(path => ({ path, ts: path.map(p => dist(O, { lng: p[0], lat: p[1] })) })) : [];
      st.res = { F, T, mode: st.mode, bus, bike, far, bikeFar, rides, at: Date.now() };
      st.ms = performance.now() - t0;
      if (kind !== 'refresh') st.animAt = reduceMotion.matches ? 0 : performance.now();
      renderCard();
      columns(true);
      if (kind === 'new') fitView(F);
      marks(kind === 'new');
      animate();
      TPFX.redraw();
    }, 0);
  }

  let raf = 0;
  function animate(){
    if (raf || !st.animAt) return;
    const step = () => {
      raf = 0;
      if (!st.animAt) return;
      TPFX.redraw(); showMarks();
      if (performance.now() - st.animAt < ANIM) raf = requestAnimationFrame(step);
      else { st.animAt = 0; TPFX.redraw(); showMarks(); }
    };
    raf = requestAnimationFrame(step);
  }
  function progress(){ return st.animAt ? clamp((performance.now() - st.animAt) / ANIM, 0, 1) : 1; }

  // 揭露用：等速往外走，前後各緩一下
  function front(){ const p = progress(); return p >= 1 ? -1 : (p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2) * (st.res.F.far * 1.12); }

  /* ---------------- 地圖上的標記：出發點、分鐘、公車最遠站 ---------------- */
  const pins = [];
  function pin(cls, inner, ll, anchor, d){
    const el = document.createElement('div');
    el.className = 'iso-pin ' + cls; el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `<div class="iso-pop">${inner}</div>`;
    const m = new maplibregl.Marker({ element: el, anchor }).setLngLat(ll).addTo(map);
    pins.push({ m, el, d });
  }
  function clearMarks(){ for (const p of pins) p.m.remove(); pins.length = 0; }
  function marks(fresh){
    clearMarks();
    const r = st.res, F = r.F, O = [F.O.lng, F.O.lat], lv = LEVELS[r.T];
    const at = ll => dist(F.O, { lng: ll[0], lat: ll[1] });
    pin('iso-origin' + (fresh ? ' drop' : ''), '<svg viewBox="0 0 36 46"><path d="M18 45C10 34 3 27 3 17.5a15 15 0 0 1 30 0C33 27 26 34 18 45Z" fill="#FFC530" stroke="#17324D" stroke-width="2.6"/><circle cx="18" cy="17.5" r="5.6" fill="#fff" stroke="#17324D" stroke-width="2.6"/></svg>', O, 'bottom', 0);
    [[lv[0], -62], [lv[1], 72], [lv[2], 172]].forEach(([L, deg]) => { const ll = reach(F, L, deg); pin('iso-min', `<span>${L} 分</span>`, ll, 'center', at(ll)); });
    const far = r.far && (r.mode === 'bus' || r.mode === 'all') ? r.far : null;
    if (far) {
      const rt = routes.get(far.route);
      pin('iso-farpin', `<span>${html(far.name)}<small>${html(rt ? rt.name : '')} ${Math.round(far.t)} 分</small></span>`, [far.lng, far.lat], 'bottom', far.d);
    }
    showMarks();
  }
  function showMarks(){ const f = front(); for (const p of pins) p.el.classList.toggle('on', f < 0 || f > p.d); }   // 前緣走到才冒出來

  function fitView(F){
    const O = F.O, b = F.box;
    const phone = isPhone(), tablet = innerWidth <= 1100;
    const padding = phone ? { top: 80, bottom: 120, left: 18, right: 18 }
      : { top: 90, bottom: 60, left: tablet ? 300 : 352, right: 110 };
    try {
      const m = 400;   // 留一點邊，最遠站的名牌才不會被切掉
      const cam = map.cameraForBounds([[O.lng + (b[0] - m) / KXm, O.lat + (b[1] - m) / KYm], [O.lng + (b[2] + m) / KXm, O.lat + (b[3] + m) / KYm]],
        { padding, bearing: map.getBearing() });
      if (!cam) return;
      // 斜看時遠處會縮小，所以俯角最多 50 度；太遠的觸手寧可出畫面，也不要把整張圖縮到看不清楚
      const center = [O.lng + (b[0] + b[2]) / 2 / KXm, O.lat + (b[1] + b[3]) / 2 / KYm];
      map.easeTo({ center, zoom: clamp(cam.zoom, 12.9, 15.4), pitch: Math.min(map.getPitch(), 50),
        offset: [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2],
        duration: reduceMotion.matches ? 0 : 1200, essential: true });
    } catch (_) {}
  }

  // 顯示等時圈時把 YouBike 柱子壓低，色帶才看得清楚；清除後長回原高
  const COL_LOW = .4;
  let colRaf = 0, colOn = false;
  function columns(low){
    if (low === colOn) return;
    colOn = low;
    cancelAnimationFrame(colRaf);
    const from = ybElevK, to = low ? COL_LOW : 1, t0 = performance.now();
    if (reduceMotion.matches) { ybElevK = to; TPFX.redraw(); return; }
    const step = now => {
      const p = clamp((now - t0) / 600, 0, 1);
      ybElevK = from + (to - from) * ease(p);
      TPFX.redraw();
      if (p < 1) colRaf = requestAnimationFrame(step);
    };
    colRaf = requestAnimationFrame(step);
  }

  /* ---------------- 選點 ---------------- */
  let down = null;
  const container = () => map.getCanvasContainer();
  // deck 的點選是用 pointerdown/pointerup 判斷的；選點時把 pointerdown 擋在畫布外，
  // 點到公車或 YouBike 柱子也不會觸發選路線、飛過去（MapLibre 用 mousedown/touchstart 拖曳，不受影響）
  function onDown(e){ down = [e.clientX, e.clientY]; e.stopPropagation(); }
  function onPickClick(e){
    if (!st.picking) return;
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;   // 拖曳地圖不算選點
    e.stopPropagation(); e.preventDefault();
    const rect = map.getCanvas().getBoundingClientRect();
    const ll = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
    finishPick({ lng: ll.lng, lat: ll.lat }, null);
  }
  function startPick(){
    if (st.picking) { cancelPick(); return; }
    st.picking = true;
    try { hideInfo(); } catch (_) {}
    try { if (typeof popup !== 'undefined' && popup) popup.remove(); } catch (_) {}
    if (isPhone()) setPanel(false);
    document.getElementById('map').classList.add('iso-picking');
    const c = container();
    c.addEventListener('pointerdown', onDown, true);
    c.addEventListener('click', onPickClick, true);
    showBar('pick');
    goBtn.textContent = '取消選點';
    goBtn.setAttribute('aria-pressed', 'true');
  }
  function endPick(){
    st.picking = false; down = null;
    document.getElementById('map').classList.remove('iso-picking');
    const c = container();
    c.removeEventListener('pointerdown', onDown, true);
    c.removeEventListener('click', onPickClick, true);
    goBtn.textContent = '從這裡出發能到哪';
    goBtn.setAttribute('aria-pressed', 'false');
  }
  function cancelPick(){ endPick(); st.res && isPhone() ? showBar('result') : hideBar(); }
  function finishPick(p, name){
    endPick();
    hideBar();
    st.origin = p;
    st.originName = name || placeName(p);
    compute('new');
  }
  function locate(){
    if (!navigator.geolocation) { barMsg('這個瀏覽器不支援定位，請改點地圖'); return; }
    barMsg('定位中…');
    navigator.geolocation.getCurrentPosition(pos => {
      const p = { lng: pos.coords.longitude, lat: pos.coords.latitude };
      if (p.lng < 121.28 || p.lng > 121.85 || p.lat < 24.88 || p.lat > 25.3) { barMsg('你的位置不在台北範圍內，請改點地圖'); return; }
      finishPick(p, '你的位置');
    }, err => barMsg(err.code === 1 ? '沒有定位權限，請改點地圖' : '定位失敗，請改點地圖'),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  }
  function placeName(p){
    let best = null, bd = 260;
    for (const s of allStops()) { const d = dist(p, s); if (d < bd) { bd = d; best = s.name; } }
    if (!best) for (const s of stations) { const d = dist(p, s); if (d < bd) { bd = d; best = s.name; } }
    return best ? `${best}附近` : '地圖上選的點';
  }
  function clearAll(){
    st.origin = null; st.res = null; clearMarks(); st.animAt = 0; st.job++;
    if (st.picking) endPick();
    hideBar(); renderCard(); columns(false); TPFX.redraw();
  }

  /* ---------------- 畫面：樣式、控制項、提示列、摘要卡 ---------------- */
  const css = document.createElement('style');
  css.textContent = `
#map.iso-picking canvas{cursor:crosshair!important}
.iso{display:grid;gap:12px}
.iso .btn{width:100%}
.iso .btn[aria-pressed="true"]{background:var(--row);color:var(--ink);box-shadow:0 3px 0 var(--line)}
.iso .seg button{padding:0 2px;min-height:36px;display:grid;place-items:center}
.iso .label{margin:0 0 6px}
.iso-card{display:grid;gap:12px;padding:14px;border-radius:18px;background:var(--row);color:var(--ink);font-size:13px;line-height:1.45}
.iso-card-h{display:flex;align-items:center;justify-content:space-between;gap:8px}
.iso-card-h b{display:block;font-size:17px;line-height:1.3}
.iso-card-h small{font-size:12px;color:var(--ink-2)}
.iso-x{all:unset;box-sizing:border-box;cursor:pointer;flex:none;display:grid;place-items:center;min-height:34px;padding:0 14px;border-radius:12px;font-size:13px;font-weight:700;background:var(--panel-solid);color:var(--ink);box-shadow:0 2px 0 var(--line)}
.iso-x:focus-visible,.iso-b:focus-visible{outline:2px solid var(--bus-go);outline-offset:2px}
.iso-rows{list-style:none;margin:0;padding:0;display:grid;gap:9px}
.iso-rows li{display:grid;grid-template-columns:58px minmax(0,1fr);gap:0 8px;align-items:baseline}
.iso-rows li.off{opacity:.5}
.iso-rows span,.iso-rows small{color:var(--ink-2);font-size:12px}
.iso-rows b{font-size:14px;font-weight:700;overflow-wrap:anywhere}
.iso-rows small{grid-column:2}
.iso-leg{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;font-size:12px;font-weight:700;text-align:center}
.iso-leg span{padding:5px 2px;border-radius:9px}
.iso-note{margin:0;font-size:12px;color:var(--ink-2)}
.iso-bar{position:fixed;z-index:4;top:16px;left:0;right:0;display:flex;justify-content:center;padding:0 64px 0 348px;pointer-events:none}
.iso-bar-in{pointer-events:auto;display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;justify-content:center;max-width:100%;
  padding:10px 10px 12px 16px;border-radius:22px;background:var(--panel-solid);box-shadow:var(--shadow);color:var(--ink);font-size:15px;line-height:1.35}
.iso-bar-t{display:flex;align-items:center;gap:10px;font-weight:700;min-width:0}
.iso-bar-t svg{width:22px;height:28px;flex:none}
.iso-bar-t small{display:block;font-weight:500;font-size:12px;color:var(--ink-2)}
.iso-bar-b{display:flex;gap:8px}
.iso-b{all:unset;box-sizing:border-box;cursor:pointer;min-height:38px;padding:0 14px;border-radius:13px;font-size:14px;font-weight:700;display:inline-flex;align-items:center;white-space:nowrap;
  background:var(--row);color:var(--ink);box-shadow:0 3px 0 var(--line)}
.iso-b.pri{background:var(--yolk,#FFC530);color:var(--on-yolk,#17324D);box-shadow:0 3px 0 var(--yolk-edge,#DB9A00)}
.iso-b:active{transform:translateY(2px);box-shadow:none}
.iso-pin{pointer-events:none;z-index:20}
.iso-pin .iso-pop{opacity:0;transform:scale(.4);transition:transform .32s cubic-bezier(.3,1.6,.5,1),opacity .18s}
.iso-pin.on .iso-pop{opacity:1;transform:none}
.iso-origin{z-index:22}
.iso-origin .iso-pop{transform-origin:50% 100%}
.iso-origin svg{display:block;width:36px;height:46px;filter:drop-shadow(0 3px 3px rgb(23 50 77 / .3))}
.iso-min span{display:block;padding:3px 8px;border-radius:10px;background:#006870;color:#fff;border:2px solid #fff;font:700 12px/1.3 var(--sans);white-space:nowrap}
.iso-farpin{z-index:21}
.iso-farpin .iso-pop{transform-origin:50% 100%;padding-bottom:13px}
.iso-farpin span{display:block;padding:6px 11px;border-radius:13px;background:var(--panel-solid);color:var(--ink);box-shadow:0 3px 0 var(--line),var(--shadow);font:700 13px/1.35 var(--sans);white-space:nowrap;text-align:center}
.iso-farpin small{display:block;font-weight:500;font-size:12px;color:var(--ink-2)}
@media (min-width:721px) and (max-width:1100px){.iso-bar{padding:0 56px 0 300px}}
@media (max-width:720px),(pointer:coarse){.iso .seg button,.iso-x,.iso-b{min-height:44px}}
@media (max-width:720px){
  .iso-bar{top:calc(10px + env(safe-area-inset-top));padding:0 10px}
  .iso-bar-in{border-radius:20px;padding:10px 10px 12px 12px;justify-content:space-between;width:100%;flex-wrap:nowrap;gap:10px}
  .iso-bar-t{flex:1 1 0}
  .iso-bar-t small{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
  .iso-b{padding:0 12px}
}
@media (prefers-reduced-motion:reduce){.iso-pin .iso-pop{transition:none}}
`;
  document.head.appendChild(css);

  const TARGET = '<svg viewBox="0 0 36 46" aria-hidden="true"><path d="M18 45C10 34 3 27 3 17.5a15 15 0 0 1 30 0C33 27 26 34 18 45Z" fill="#FFC530" stroke="#17324D" stroke-width="3"/><circle cx="18" cy="17.5" r="5.6" fill="#fff" stroke="#17324D" stroke-width="3"/></svg>';

  const seg = (attr, items, cur, label) => `<div class="seg" role="group" aria-label="${label}">` +
    items.map(([v, t]) => `<button type="button" ${attr}="${v}" aria-pressed="${v === cur}">${t}</button>`).join('') + '</div>';
  let root, goBtn, card, bar;

  function legendHTML(){
    const night = TPTheme.effective === 'dark', lv = LEVELS[st.res ? st.res.T : st.limit];   // 卡片跟著介面深淺色
    const c = night ? [['#A9F2E6', '#0A2A33'], ['#4DB9BE', '#0A2A33'], ['#2C6F86', '#F1F6FF']] : [['#00757C', '#fff'], ['#5FC4C2', '#0F3340'], ['#BFE9E6', '#0F3340']];
    return `<div class="iso-leg">${lv.map((v, i) => `<span style="background:${c[i][0]};color:${c[i][1]}">${i ? lv[i - 1] : 0}–${v} 分</span>`).join('')}</div>`;
  }
  function setStatus(t){
    if (!card) return;
    if (!st.res) { card.hidden = false; card.innerHTML = `<p class="iso-note">${html(t)}</p>`; }
  }
  function summary(){
    const r = st.res, T = r.T, inc = m => r.mode === 'all' || r.mode === m;
    const rows = [];
    rows.push({ k: '走路', on: true, v: km(T * WALK), s: '' });
    if (!r.bike) rows.push({ k: 'YouBike', on: inc('bike'), v: '讀取中', s: '' });
    else if (!r.bike.start) rows.push({ k: 'YouBike', on: inc('bike'), v: '附近沒有車可借', s: '' });
    else rows.push({ k: 'YouBike', on: inc('bike'), v: r.bike.seeds.length ? `可騎到 ${r.bike.seeds.length} 站` : '時間不夠還車', s: `在「${r.bike.start.name}」借` + (r.bikeFar ? `，最遠 ${km(r.bikeFar)}` : '') });
    if (!r.bus) rows.push({ k: '公車', on: inc('bus'), v: '讀取中', s: '' });
    else if (!r.far) rows.push({ k: '公車', on: inc('bus'), v: '沒有趕得上的直達車', s: '' });
    else {
      const rt = routes.get(r.far.route);
      rows.push({ k: '公車', on: inc('bus'), v: `最遠到 ${r.far.name}`, s: `搭 ${rt ? rt.name : ''} 約 ${Math.round(r.far.t)} 分，共 ${r.bus.routes.size} 條可搭` });
    }
    return rows;
  }
  function renderCard(){
    if (!card) return;
    if (!st.res) { card.hidden = true; card.innerHTML = ''; return; }
    const r = st.res;
    card.hidden = false;
    card.innerHTML = `<div class="iso-card-h"><div><b>${r.T} 分鐘能到哪</b><small>從 ${html(st.originName)} 出發</small></div><button type="button" class="iso-x" data-iso-act="clear">清除</button></div>
      ${legendHTML()}
      <ul class="iso-rows">${summary().map(x => `<li class="${x.on ? '' : 'off'}"><span>${x.k}</span><b>${html(x.v)}</b>${x.s ? `<small>${html(x.s)}</small>` : ''}</li>`).join('')}</ul>
      <p class="iso-note">約 ${(r.F.area / 1e6).toFixed(1)} 平方公里。依現在的到站時間和車速估算，不含轉乘。</p>`;
    if (isPhone() && !st.picking) showBar('result');
  }

  function showBar(kind){
    if (!bar) return;
    bar.hidden = false;
    if (kind === 'pick') {
      bar.innerHTML = `<div class="iso-bar-in" role="status"><span class="iso-bar-t">${TARGET}<span>點地圖選出發點<small id="isoMsg">看 ${st.limit} 分鐘能到哪</small></span></span>
        <span class="iso-bar-b"><button type="button" class="iso-b pri" data-iso-act="loc">用我的位置</button><button type="button" class="iso-b" data-iso-act="cancel">取消</button></span></div>`;
    } else if (st.res) {
      const r = st.res, s = summary().filter(x => x.on && x.k !== '走路').map(x => `${x.k} ${x.v}`).join('・') || `走路 ${km(r.T * WALK)}`;
      bar.innerHTML = `<div class="iso-bar-in" role="status"><span class="iso-bar-t">${TARGET}<span>${r.T} 分鐘能到<small>${html(s)}</small></span></span>
        <span class="iso-bar-b"><button type="button" class="iso-b" data-iso-act="more">詳細</button><button type="button" class="iso-b" data-iso-act="clear">清除</button></span></div>`;
    }
  }
  function hideBar(){ if (bar) { bar.hidden = true; bar.innerHTML = ''; } }
  function barMsg(t){ const m = document.getElementById('isoMsg'); if (m) m.textContent = t; }

  function onAct(e){
    const b = e.target.closest('[data-iso-act]'); if (!b) return;
    const a = b.dataset.isoAct;
    if (a === 'cancel') cancelPick();
    else if (a === 'loc') locate();
    else if (a === 'clear') clearAll();
    else if (a === 'more') { setPanel(true); card.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' }); }
  }

  /* ---------------- deck 圖層 ---------------- */
  function beforeId(){
    if (st.styleRef !== map.style) {
      st.styleRef = map.style;
      try { st.beforeId = map.getStyle().layers.find(l => l.type === 'symbol')?.id || undefined; } catch (_) { st.beforeId = undefined; }
    }
    return st.beforeId;
  }
  const unit = c => [c[0] / 255, c[1] / 255, c[2] / 255, c[3] / 255];
  const FLAT = { depthWriteEnabled: false, cullMode: 'none' };
  function layers(ctx){
    if (!st.res || !st.origin) return null;
    const r = st.res, F = r.F, p = pal(ctx.base), bid = beforeId(), f = front(), out = [];
    out.push(new IsoLayer({
      id: 'iso-area', beforeId: bid, data: [], pickable: false, parameters: FLAT,
      coordinateSystem: deck.COORDINATE_SYSTEM.LNGLAT_OFFSETS, coordinateOrigin: [F.O.lng, F.O.lat], F,
      u: { isoLevel: LEVELS[r.T], isoFront: f, isoSoft: Math.max(60, F.far * .07),
        isoFill0: unit(p.fill[2]), isoFill1: unit(p.fill[1]), isoFill2: unit(p.fill[0]), isoLine: unit(p.line), isoEdge: unit(p.edge) }
    }));
    if (r.rides.length && (r.mode === 'bus' || r.mode === 'all')) out.push(new deck.TripsLayer({
      id: 'iso-ride', beforeId: bid, data: r.rides, getPath: d => d.path, getTimestamps: d => d.ts, currentTime: f < 0 ? 1e7 : f, fadeTrail: false,
      getColor: p.ride, getWidth: 2.2, widthUnits: 'pixels', jointRounded: true, capRounded: true, parameters: FLAT, pickable: false, updateTriggers: { getColor: ctx.base }
    }));
    const far = f < 0 && r.far && (r.mode === 'bus' || r.mode === 'all') ? r.farData || (r.farData = [r.far]) : null;
    if (far) out.push(new deck.ScatterplotLayer({
      id: 'iso-far', beforeId: bid, data: far, getPosition: d => [d.lng, d.lat], radiusUnits: 'pixels', getRadius: 8,
      billboard: true, stroked: true, lineWidthUnits: 'pixels', getLineWidth: 3,
      getFillColor: [255, 255, 255, 255], getLineColor: [0, 104, 112, 255], pickable: true
    }));
    return out;
  }

  /* ---------------- 註冊 ---------------- */
  const mod = {
    id: 'isochrone',
    init(){
      root = TPFX.control(`<div class="iso">
        <button type="button" class="btn" data-iso-act="go" aria-pressed="false">從這裡出發能到哪</button>
        <div><p class="label">交通方式</p>${seg('data-iso-mode', [['walk', '走路'], ['bike', 'YouBike'], ['bus', '公車'], ['all', '全部']], st.mode, '等時圈交通方式')}</div>
        <div><p class="label">時間</p>${seg('data-iso-t', [[10, '10 分'], [15, '15 分'], [20, '20 分']], st.limit, '等時圈時間')}</div>
        <div class="iso-card" hidden aria-live="polite"></div>
      </div>`);
      goBtn = root.querySelector('[data-iso-act="go"]');
      card = root.querySelector('.iso-card');
      goBtn.addEventListener('click', e => { e.stopPropagation(); startPick(); });
      root.addEventListener('click', e => {
        const m = e.target.closest('[data-iso-mode]'), t = e.target.closest('[data-iso-t]');
        if (m) {
          st.mode = m.dataset.isoMode;
          root.querySelectorAll('[data-iso-mode]').forEach(x => x.setAttribute('aria-pressed', x === m));
          if (st.origin) compute('change');
        } else if (t) {
          st.limit = +t.dataset.isoT;
          root.querySelectorAll('[data-iso-t]').forEach(x => x.setAttribute('aria-pressed', x === t));
          if (st.origin) compute('change');
        } else if (e.target.closest('[data-iso-act]') !== goBtn) onAct(e);
      });
      bar = document.createElement('div');
      bar.className = 'iso-bar'; bar.hidden = true;
      bar.addEventListener('click', onAct);
      document.body.appendChild(bar);
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && st.picking) cancelPick(); });
      addEventListener('resize', () => { if (!st.picking) st.res && isPhone() ? showBar('result') : hideBar(); });
    },
    under: layers,
    tooltip(object, layer){
      if (!layer || layer.id !== 'iso-far' || !object) return null;
      const rt = routes.get(object.route);
      return `<b>${html(object.name)}</b><br>在「${html(object.board)}」搭 ${html(rt ? rt.name : '')}，約 ${Math.round(object.t)} 分到<br><span style="opacity:.7">其中等車約 ${Math.round(object.wait)} 分</span>`;
    },
    onBuses(){ if (st.res && !st.picking) compute('refresh'); },
    onEta(){ if (st.res && !st.picking) compute('refresh'); },
    onStations(){ if (st.res && !st.picking) compute('refresh'); },
    onStyle(){ st.styleRef = null; if (st.res) renderCard(); },
    // 測試用
    at(lng, lat, name){ finishPick({ lng, lat }, name); },
    get state(){ return st; }, sample, field, busSeeds, bikeSeeds
  };
  TPFX.add(mod);
})();
