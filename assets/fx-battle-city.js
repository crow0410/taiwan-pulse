/* fx-battle-city：信義區對決裡「城市受到的破壞」
   只透過 BATTLE 介面（fx-battle.js）收事件，不碰招式和音效模組。

   做法摘要
   ・樓房的「破壞單位」：openmaptiles 的 building 有 OSM id，但 OpenFreeMap 在 z14 會把同一個 tile 裡
     同高度的樓併成一個 MultiPolygon（實測一個 feature 有 400 多棟），只對 feature 下手會讓整個 tile 同高度的樓一起被切。
     所以分兩種：
       - 緊湊的 feature（單棟或靠在一起的一小組）：直接用 b3d 的 feature-state 控制。
       - 散開的大組：一旦其中有一棟被波及，就把整組「拆開」，每棟各給一個 id 放進自己的 GeoJSON 圖層 bc-b3d
         （paint 跟 b3d 一模一樣，看不出差別），等它畫出來後才把 b3d 那一份壓成 0。之後每棟各自倒、各自長回來。
         光束在蓄力（37 秒）時就先拆好沿線；斬擊則是落下時才拆（約慢 0.1–0.3 秒才看到切口，
         被閃光和斬痕蓋過；拆好之前不放切口特效，避免完整的樓上面先掉下一截）。
   ・b3d 和 bc-b3d 的 paint 一場只 set 一次（開打、換底圖時）：高度/底部/顏色讀 feature-state
     （k 高度倍率、heat 發熱、char 焦黑、grow 復原微光）。data-driven paint 一改 MapLibre 就整批重切 tile，
     而且 data-driven 屬性沒有 transition，所以動畫全部靠 setFeatureState：每 50ms（手機 80ms）只送「有變」的，
     數值量化過。['within'] 對多邊形不成立、['distance'] 每次改都要重切 tile，都不適合做逐格動畫。
   ・樓的位置來自直接讀已載入 tile 的向量資料（不轉 GeoJSON，比 querySourceFeatures 快很多），
     分批處理、每格只用幾毫秒；新 tile 進來就補掃，並對還在進行中的破壞區重新判斷。
   ・切口發紅：被切的樓頂疊一片發光多邊形（bc-cap），斷掉的上半截用 deck 多邊形（bc-tops）滑開、掉下、碎掉。
     地面焦痕與光束溝槽 bc-scar / bc-scorch，碎石 bc-rubble、火星 bc-ember、煙塵 bc-dust、空中斬痕 bc-slice。
   ・公車：TPFX frame hook 在 startTrack 算完原位之後加上位移（每格從頭套用，不會累積），用簡單物理：
     吸引＝往中心的力＋切向力（繞轉）＋抬升；衝擊波／斥力／光束＝波前到達時給衝量；重力、彈跳、摩擦；
     復原時從當下位移平滑內插回 0。公車 3D 模型的 getPosition 直接用 b.pos，所以 b.pos[2] 能讓車飛起來。
   ・YouBike 柱子：ybElevFn 回傳每站倍率；衝擊波到達時倒下（→ 接近 0）、停一下、帶回彈立起；光束掃過的
     一直倒著到復原；吸引時柱子被往上拉長。
   ・領域：open（開放碎域）半徑內的樓從外圈往內、越來越快，先浮出網格狀發光切線（bc-grid），
     再整棟碎成小方塊（bc-shard，SimpleMeshLayer 立方體）往外往上噴、落地堆成碎屑（bc-debris，落地的才搬過去，
     那一層不用每格重算），樓高歸零。void（黑球）：樓被往下壓、變暗，碎片旋進球心，公車被吸過去翻滾，
     柱子由外往內倒，結束時一次往外炸。dome / cage 只有很淡的染色。
   ・時間：事件的起點一律用 payload 的 at（戰鬥時間），沒有才用 BATTLE.t；之後的動畫用 BATTLE.t（含慢動作）。
   ・自由模式：招式可能在任何地方、重複、重疊；restore 只作用在「restore 之前」就有的破壞（每個破壞區、公車、
     疊加特效各自記），restore 之後的新破壞照常發生，同一棟樓可以被破壞很多次。
   ・BATTLE.reduce 時幅度、粒子都收斂，不閃爍，但事件照演。 */
(() => {
  if (!window.BATTLE || typeof map === 'undefined') return;
  const BT = window.BATTLE;
  const SRC = 'openmaptiles', SL = 'building', LID = 'b3d', BSRC = 'bc-bsrc', BLID = 'bc-b3d';
  const PI = Math.PI;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const c01 = v => clamp(v, 0, 1);
  const smooth = x => (x = c01(x), x * x * (3 - 2 * x));
  const easeOut = (x, p = 2) => 1 - Math.pow(1 - c01(x), p);
  const lerp = (a, b, k) => a + (b - a) * k;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const phone = () => typeof isPhone === 'function' && isPhone();
  // 經緯度 <-> 公尺（沿用 map.html 的 toXY 原點）
  const O = toXY(0, 0);
  const xy = p => toXY(p[0], p[1]);
  const ll = (x, y) => [(x - O[0]) / KX, (y - O[1]) / KY];
  // 用 id 算固定的亂數，同一棟樓每次判斷都一樣
  const hash = id => { let h = Math.imul((id % 2147483647) | 0, 0x9E3779B1) ^ Math.imul(Math.floor(id / 2147483647) | 0, 0x85EBCA6B);
    h = Math.imul(h ^ (h >>> 15), 0x2C1B3C6D); h ^= h >>> 13; return (h >>> 0) / 4294967296; };
  // 衝擊波波前：半徑 R 的環在 T 秒內擴到底，前段快後段慢（招式模組畫環可以對齊：BATTLE.city.front）
  const waveT = R => .3 + R / 1500;
  const frontAt = (age, R) => age <= 0 ? 0 : R * Math.pow(c01(age / waveT(R)), .75);
  const timeAt = (d, R) => waveT(R) * Math.pow(c01(d / R), 1 / .75);

  const S = {
    on: false, frame: 0, prof: { sc: 0, ex: 0, ub: 0, yb: 0, bd: 0, n: 0 }, cost: 0, peak: 0, busCost: 0, raf: 0, lastB: 0, busT: 0, lastNow: 0,
    zones: [], rest: [], pulls: [], timers: [],
    touched: new Set(), applied: new Map(),
    caps: [], tops: [], scars: [], trench: [], slices: [], grids: [], burn: [], marks: [], lastBlast: null,
    parts: [], dust: [], shards: [], debris: [], debrisV: 0, debrisB: -1, lastMig: 0, goneN: 0,
    out: { scorch: [], glow: [], caps: [], tops: [], slice: [], rubble: [], ember: [], dust: [], grid: [], shard: [], debris: [], burn: [], char: [] }
  };
  const LIM = () => {
    const p = phone(), r = BT.reduce ? .5 : 1;
    return { parts: (p ? 520 : 1700) * r, dust: (p ? 60 : 150) * r, tops: p ? 4 : 9, tick: p ? 80 : 50, scan: p ? 2.5 : 4,
      fly: (p ? 360 : 1500) * r, debris: (p ? 900 : 4200) * r, gridLv: p ? 3 : 8, gridV: p ? 4 : 12 };
  };
  // 事件的起點：payload 的 at（劇本是 cue 的時間、自由模式是放出的時間）
  const AT = p => p && typeof p.at === 'number' ? p.at : BT.t;

  /* ================= 樓房快取：直接讀 tile 的向量資料，分批處理 ================= */
  // F：b3d 的一個 feature。F.spread = 散開的大組（要拆），否則 F 自己就是一個破壞單位（src 'b'）。
  // part：大組裡的一棟（src 'p'），拆開後才有 id。
  const feats = new Map(), tileSeen = new Set(), jobs = [];
  const mlat = Y => Math.atan(Math.sinh(PI * (1 - 2 * Y))) * 180 / PI;
  function queueTiles(){
    const sc = map.style && map.style.sourceCaches && map.style.sourceCaches[SRC];
    if (!sc || !sc._tiles) return;
    for (const tile of Object.values(sc._tiles)) {
      if (tile.state !== 'loaded' || !tile.latestFeatureIndex) continue;
      const c = tile.tileID.canonical; if (c.z < 14) continue;   // 這個來源最細到 z14
      const key = c.z + '/' + c.x + '/' + c.y;
      if (tileSeen.has(key)) continue;
      let L; try { L = tile.latestFeatureIndex.loadVTLayers()[SL]; } catch (_) { continue; }
      tileSeen.add(key);
      if (!L || !L.length) continue;
      const n = 2 ** c.z, ext = L.extent || 4096, lng0 = c.x / n * 360 - 180, lat0 = mlat(c.y / n);
      // 一個 z14 tile 只有 2 公里多，緯度用線性內插就夠準
      jobs.push({ L, i: 0, g: { lng0, dl: 360 / n / ext, lat0, dt: (mlat((c.y + 1) / n) - lat0) / ext } });
    }
  }
  function scan(budget){
    if (S.frame % 8 === 0) queueTiles();
    const t0 = performance.now();
    while (jobs.length && performance.now() - t0 < budget) {
      const j = jobs[0];
      for (let k = 0; k < 24 && j.i < j.L.length; k++, j.i++) { try { ingest(j.L.feature(j.i), j.g); } catch (_) {} }
      if (j.i >= j.L.length) jobs.shift();
    }
  }
  const ringArea = r => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[i].y + r[j].y); return s; };
  const toI16 = r => { const a = new Int16Array(r.length * 2); for (let i = 0; i < r.length; i++) { a[2 * i] = clamp(r[i].x, -32000, 32000); a[2 * i + 1] = clamp(r[i].y, -32000, 32000); } return a; };
  const ringLL = (g, a) => { const out = []; for (let i = 0; i < a.length; i += 2) out.push([g.lng0 + a[i] * g.dl, g.lat0 + a[i + 1] * g.dt]); return out; };
  function ingest(vf, g){
    const id = vf.id; if (id == null || vf.type !== 3) return;
    const pr = vf.properties || {}, H = pr.render_height ?? 6;
    if (!(H >= 1)) return;
    // 依繞行方向分成多邊形：和第一圈同方向的是外框，反向的是洞
    const polys = []; let cur = null, ccw;
    for (const ring of vf.loadGeometry()) {
      const a = ringArea(ring); if (!a) continue;
      if (ccw === undefined) ccw = a < 0;
      if ((a < 0) === ccw) polys.push(cur = [ring]); else if (cur) cur.push(ring);
    }
    if (!polys.length) return;
    let F = feats.get(id); const isNew = !F;
    if (!F) {
      F = { src: 'b', id, H, Hb: pr.render_min_height || 0, rnd: hash(id), rnd2: hash(id * 7 + 3), ms: [], parts: [], keys: new Set(),
        mx0: Infinity, my0: Infinity, mx1: -Infinity, my1: -Infinity, spread: false };
      feats.set(id, F);
    }
    const fresh = [];
    for (const poly of polys) {
      const o = poly[0]; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of o) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
      const a = toXY(g.lng0 + x0 * g.dl, g.lat0 + y0 * g.dt), b = toXY(g.lng0 + x1 * g.dl, g.lat0 + y1 * g.dt);
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, r = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
      const key = Math.round(cx) + ',' + Math.round(cy) + ',' + Math.round(r);   // 相鄰 tile 的 buffer 會重複同一棟
      if (F.keys.has(key)) continue;
      F.keys.add(key);
      const n = F.parts.length + 1;
      const part = { src: 'p', F, id: null, x: cx, y: cy, r: Math.min(r, 80), H: F.H, Hb: F.Hb, g, rings: poly.map(toI16),
        rnd: hash(id + n * 1000003), rnd2: hash(id * 3 + n * 7919), ms: [] };
      F.parts.push(part); fresh.push(part);
      F.mx0 = Math.min(F.mx0, Math.min(a[0], b[0])); F.mx1 = Math.max(F.mx1, Math.max(a[0], b[0]));
      F.my0 = Math.min(F.my0, Math.min(a[1], b[1])); F.my1 = Math.max(F.my1, Math.max(a[1], b[1]));
    }
    if (!fresh.length) return;
    F.x = (F.mx0 + F.mx1) / 2; F.y = (F.my0 + F.my1) / 2;
    const R = Math.hypot(F.mx1 - F.mx0, F.my1 - F.my0) / 2; F.r = Math.min(R, 80);
    if (isNew) F.spread = F.parts.length > 1 && R > 45;
    else if (!F.spread && R > 45 && !F.ms.length && !S.touched.has(F)) F.spread = true;
    // 還在進行的破壞區：新進來的樓也要算進去
    for (const z of S.zones) {
      if (z.dead) continue;
      if (isNew) attachF(z, F);
      else if (F.spread && (F.exploding || (z.kind !== 'quake' && !z.soft))) for (const p of fresh) attach(z, p);
    }
  }
  // 單位的外框（經緯度），給切口和斷掉的上半截用
  function unitRing(U){
    if (U.src === 'p') return ringLL(U.g, U.rings[0]);
    let best = U.parts[0]; for (const p of U.parts) if (p.r > best.r) best = p;
    return best ? ringLL(best.g, best.rings[0]) : [];
  }

  /* ================= 拆開大組：放進自己的 GeoJSON 圖層 ================= */
  const EX = { fc: { type: 'FeatureCollection', features: [] }, queue: [], fly: null, gid: 1, list: [] };
  function explode(F){ if (F.exploding) return; F.exploding = true; EX.queue.push(F); }
  function paintSpec(){
    const H = ['coalesce', ['get', 'render_height'], 6], Bm = ['coalesce', ['get', 'render_min_height'], 0];
    const k = ['coalesce', ['feature-state', 'k'], 1];
    const heat = ['coalesce', ['feature-state', 'heat'], 0], char = ['coalesce', ['feature-state', 'char'], 0], grow = ['coalesce', ['feature-state', 'grow'], 0];
    const col = BUILDING[base] || BUILDING.night;
    const hot = ['interpolate', ['linear'], heat,
      0, ['interpolate', ['linear'], char, 0, col, 1, '#0B0807'],
      .3, '#5E160C', .6, '#D23E16', .85, '#FF8A34', 1, '#FFE6B8'];
    return {
      'fill-extrusion-color': ['interpolate', ['linear'], grow, 0, hot, 1, '#8FE3FF'],
      'fill-extrusion-height': flat ? 0 : ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.5, ['*', H, k]],
      'fill-extrusion-base': flat ? 0 : ['min', Bm, ['*', H, k]],
      'fill-extrusion-opacity': .92, 'fill-extrusion-vertical-gradient': true
    };
  }
  function ensureLayer(){
    if (!map.getLayer(LID)) return false;   // 空照底圖沒有 3D 樓
    try {
      if (!map.getSource(BSRC)) map.addSource(BSRC, { type: 'geojson', data: EX.fc, buffer: 32, tolerance: .25 });
      if (!map.getLayer(BLID)) {
        const ls = map.getStyle().layers, i = ls.findIndex(l => l.id === LID);
        map.addLayer({ id: BLID, type: 'fill-extrusion', source: BSRC, minzoom: 13.5, paint: paintSpec() }, ls[i + 1] && ls[i + 1].id);
      }
    } catch (e) { console.warn('battle-city layer', e); return false; }
    return true;
  }
  function dropLayer(){
    try { if (map.getLayer(BLID)) map.removeLayer(BLID); if (map.getSource(BSRC)) map.removeSource(BSRC); } catch (_) {}
  }
  function pumpExplode(now){
    const f = EX.fly;
    if (f) {
      // 新的樓畫出來之後才把 b3d 那份藏起來（先藏會閃一下空地）
      if (f.content && !f.contentAt) f.contentAt = now;
      const ok = (f.contentAt && now - f.contentAt > 40) || now - f.at > 1200;
      if (ok && now - f.at > 80 && map.isSourceLoaded(BSRC)) {
        for (const F of f.Fs) { F.hidden = true; S.touched.add(F); }
        EX.fly = null;
      }
      return;
    }
    if (!EX.queue.length || !ensureLayer()) return;
    const Fs = EX.queue.splice(0);
    for (const F of Fs) {
      EX.list.push(F);
      for (const p of F.parts) {
        p.id = EX.gid++;
        const ft = { type: 'Feature', id: p.id, properties: { render_height: p.H, render_min_height: p.Hb },
          geometry: { type: 'Polygon', coordinates: p.rings.map(r => { const c = ringLL(p.g, r); c.push(c[0]); return c; }) } };
        EX.fc.features.push(ft);
        if (p.ms.length) S.touched.add(p);
      }
    }
    // 用 setData 整包送：實測 16k 棟 updateData 在主執行緒要 150ms 以上，setData 不到 30ms
    try { map.getSource(BSRC).setData(EX.fc); } catch (_) {}
    EX.fly = { Fs, at: now, content: false };
  }
  map.on('sourcedata', e => { if (EX.fly && e.sourceId === BSRC && e.sourceDataType === 'content') EX.fly.content = true; });
  // 提早拆：a→b 這條帶子上有任何一棟的大組
  function explodeAlong(a, b, half){
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
    const bx0 = Math.min(a[0], b[0]) - half, bx1 = Math.max(a[0], b[0]) + half, by0 = Math.min(a[1], b[1]) - half, by1 = Math.max(a[1], b[1]) + half;
    for (const F of feats.values()) {
      if (!F.spread || F.exploding || F.mx1 < bx0 || F.mx0 > bx1 || F.my1 < by0 || F.my0 > by1) continue;
      for (const p of F.parts) {
        const rx = p.x - a[0], ry = p.y - a[1], s = rx * ux + ry * uy;
        if (s > -p.r && s < L + p.r && Math.abs(rx * -uy + ry * ux) < half + p.r) { explode(F); break; }
      }
    }
  }

  /* ================= 破壞區 ================= */
  function addZone(z){
    S.zones.push(z);
    for (const F of feats.values()) attachF(z, F);
  }
  function attachF(z, F){
    if (!F.spread) return attach(z, F);
    if (!F.exploding) {
      if (z.kind === 'quake') return attach(z, F);   // 沒拆的大組：只吃最後一擊的整組塌陷
      if (z.soft) return;                            // 淡淡的染色不值得為它拆一整組
    }
    for (const p of F.parts) attach(z, p);
  }
  function attach(z, U){
    const m = z.test(U);
    if (!m) return;
    m.z = z; U.ms.push(m); S.touched.add(U);
    if (U.src === 'p' && !U.F.exploding) explode(U.F);
  }
  // 點到折線的最近距離與沿線距離
  function nearest(pts, x, y){
    let best = Infinity, along = 0, acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1, l = Math.sqrt(l2);
      const u = c01(((x - ax) * dx + (y - ay) * dy) / l2), d = Math.hypot(ax + dx * u - x, ay + dy * u - y);
      if (d < best) { best = d; along = acc + u * l; }
      acc += l;
    }
    return { d: best, s: along, L: acc };
  }

  // ---- 斬擊切樓：沿 path 寬 w 的帶子，樓被斜切（越往後切得越低），上半截滑開掉下
  function cutZone(p){
    const pts = (p.path || []).map(xy); if (pts.length < 2) return;
    const w = p.width || 12, t0 = AT(p), L = nearest(pts, pts[0][0], pts[0][1]).L || 1;
    const h0 = rnd(56, 72), h1 = rnd(7, 12);
    const dir = [(pts[pts.length - 1][0] - pts[0][0]) / L, (pts[pts.length - 1][1] - pts[0][1]) / L];
    const z = { kind: 'cut', t0, pts, w, L, dir, nTops: 0,
      test(U){
        const n = nearest(pts, U.x, U.y), u = n.s / L, th = t0 + u * .16;
        if (n.d < w / 2 + U.r * .75) {
          const hc = Math.max(3, Math.min(lerp(h0, h1, u), U.H * lerp(.72, .4, u)));
          return { th, hc, cut: U.H > hc + 1.5, side: Math.sign((U.x - pts[0][0]) * -dir[1] + (U.y - pts[0][1]) * dir[0]) || 1 };
        }
        if (n.d < w / 2 + U.r + 30 && (U.src === 'b' || U.F.exploding)) return { th, scorch: 1 - c01((n.d - w / 2 - U.r * .75) / (U.r * .25 + 30)) };
        return null;
      },
      ev(U, m, t, A){
        const a = t - m.th; if (a < 0) return;
        if (m.cut) {
          A.k = Math.min(A.k, m.hc / U.H);
          A.heat = Math.max(A.heat, .46 * Math.exp(-a / 1.4));
          A.char = Math.max(A.char, .5 * smooth(a / 2.2));
          if (!m.fx && !z.dead && (U.src === 'b' || U.F.hidden)) { m.fx = 1; cutFx(z, U, m); }
        } else if (m.scorch) {
          A.heat = Math.max(A.heat, .3 * m.scorch * Math.exp(-a / 1.1));
          A.char = Math.max(A.char, .22 * m.scorch * smooth(a / 2));
        } else {   // 矮樓在刀下面：只被刀氣燙到
          A.heat = Math.max(A.heat, .3 * Math.exp(-a / 1));
        }
      }
    };
    // 地上的焦痕和空中的斬痕
    S.scars.push({ path: pts.map(q => [...ll(q[0], q[1]), 1]), w: w * 1.6, t0 });
    S.slices.push({ path: pts.map((q, i) => [...ll(q[0], q[1]), lerp(h0, h1, i / (pts.length - 1)) + 1]), t0 });
    addZone(z);
    return z;
  }
  function cutFx(z, U, m){
    const lim = LIM(), ring = unitRing(U);
    if (ring.length < 3) return;
    // 切口：樓頂那一片發光（大樓的切面大，亮度壓低一點）
    S.caps.push({ ring: ring.map(c => [c[0], c[1], m.hc + .35]), t0: m.th, k: clamp(28 / U.r, .3, .85) });
    // 碎石、火星從切口噴出
    spawn(U.x, U.y, m.hc, 5 + (U.r > 20 ? 4 : 0), 14, 10, BT.reduce ? .3 : .55);
    // 上半截：滑開、掉下、碎掉（每刀只做幾棟最顯眼的）
    if (z.nTops < lim.tops && U.H - m.hc > 6) {
      z.nTops++;
      const sd = m.side, slide = [z.dir[0] * .8 - z.dir[1] * sd * .6, z.dir[1] * .8 + z.dir[0] * sd * .6];
      const [cx, cy] = ll(U.x, U.y);
      S.tops.push({ U, t0: m.th, hc: m.hc, elev: Math.min(U.H - m.hc, 320), cx, cy,
        rel: ring.map(c => [(c[0] - cx) * KX, (c[1] - cy) * KY]), slide, spin: rnd(-24, 24), landed: false });
    }
  }

  // ---- 紫色光束：a→b 寬 w 的帶子，光束頭推進到哪、樓就在那裡塌平，留下發光溝槽
  function beamZone(p){
    const a = xy(p.a), b = xy(p.b), dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    const dir = [dx / L, dy / L], nrm = [-dir[1], dir[0]], w = p.width || 90, dur = p.dur || 2.6, t0 = AT(p), T = dur * .8;
    const head = t => L * easeOut((t - t0) / T, 1.6);
    const thAt = s => t0 + T * (1 - Math.pow(1 - c01(s / L), 1 / 1.6));
    const edge = 75;
    const z = { kind: 'beam', t0, a, b, L, dir, nrm, w, dur, head, thAt,
      test(U){
        const rx = U.x - a[0], ry = U.y - a[1], along = rx * dir[0] + ry * dir[1], lat = Math.abs(rx * nrm[0] + ry * nrm[1]);
        if (along < 25 - U.r || along > L + U.r) return null;
        const inner = w / 2 + U.r * .3;
        if (lat > inner + edge + U.r * .3) return null;
        if (U.src === 'p' && !U.F.exploding && lat > inner + 35) return null;   // 外緣只矮一點點，不值得為它拆一整組
        const sev = lat < inner ? 1 : Math.max(.12, 1 - smooth((lat - inner) / (edge + U.r * .3)));
        return { th: thAt(clamp(along, 0, L)) + (lat / (w / 2 + edge)) * .06, kT: 1 - sev * .965, sev };
      },
      ev(U, m, t, A){
        const a2 = t - m.th; if (a2 < 0) return;
        const q = c01(a2 / .34);
        A.k = Math.min(A.k, 1 - (1 - m.kT) * q * q);
        A.heat = Math.max(A.heat, m.sev * (.85 * Math.exp(-a2 / 2.4) + .12));
        A.char = Math.max(A.char, m.sev * .8 * smooth(a2 / 1.6));
        if (!m.fx && !z.dead && (U.src === 'b' || U.F.hidden)) { m.fx = 1; beamFx(z, U, m); }
      }
    };
    // 溝槽分段：每段有自己的「被燒到的時間」，才能從 a 往 b 一段段亮起、再一段段冷卻
    const n = clamp(Math.round(L / 55), 10, 80), segs = [];
    for (let i = 0; i < n; i++) {
      const s0 = 30 + (L - 30) * i / n, s1 = 30 + (L - 30) * (i + 1) / n;
      segs.push({ s0, s1, th: thAt(s0), j: Math.random() });
    }
    S.trench.push({ z, segs });
    explodeAlong(a, b, w / 2 + 35);
    addZone(z);
    return z;
  }
  function beamFx(z, U, m){
    if (m.sev < .35) return;
    const up = 14 + Math.min(30, U.H * .35);
    const sg = Math.sign((U.x - z.a[0]) * z.nrm[0] + (U.y - z.a[1]) * z.nrm[1]) || 1;   // 碎石往光束兩側噴
    spawn(U.x, U.y, Math.max(2, U.H * .25), Math.round(3 + 5 * m.sev * (U.r > 15 ? 1.4 : 1)), 18 + U.r * .4, up, .5, z.nrm[0] * sg * 10, z.nrm[1] * sg * 10);
    if (U.H > 8 && Math.random() < .7) puff(U.x, U.y, Math.min(U.H * .4, 30), clamp(U.r * 1.7 + U.H * .35, 24, 110), 2.6, [96, 82, 96]);
  }

  // ---- 衝擊波：波前經過時樓往下一震；最大的兩次（斥力、最後一擊）會讓一部分樓塌掉一截，等復原
  function quakeZone(p, t0 = AT(p)){
    if (!(p.power >= .5)) return;
    const c = xy(p.pos), R = p.radius || 400, pw = p.power;
    const heavy = pw >= .95 && R >= 700 && !BT.reduce, finale = R >= 1000;
    let puffs = 0;
    const z = { kind: 'quake', t0, c, R,
      test(U){
        const d = Math.hypot(U.x - c[0], U.y - c[1]); if (d > R + U.r) return null;
        const q = c01(1 - d / R), whole = U.spread;   // whole：沒拆的大組，只做整組塌陷、不做震動
        const A = whole ? 0 : (BT.reduce ? .04 : .15) * pw * Math.pow(q, .6);
        let perm = 0;
        if (heavy && U.H > 10 && U.rnd < (finale ? .55 : .25) * Math.pow(q, .35)) perm = (finale ? .22 + .45 * U.rnd2 : .1 + .25 * U.rnd2) * Math.pow(q, .5);
        if (A < .01 && !perm) return null;
        return { th: t0 + timeAt(d, R), A, perm };
      },
      ev(U, m, t, A){
        const a = t - m.th; if (a < 0) return;
        if (a < .5 && m.A) A.dip *= 1 - m.A * Math.sin(PI * a / .5);
        if (m.perm) {
          A.k = Math.min(A.k, 1 - m.perm * easeOut(a / .55, 2));
          A.heat = Math.max(A.heat, .18 * m.perm * Math.exp(-a / 1.2));
          A.char = Math.max(A.char, .5 * m.perm);
          if (!m.fx && !z.dead && !U.spread) { m.fx = 1; if (puffs++ < (phone() ? 14 : 40)) { puff(U.x, U.y, U.H * (1 - m.perm), clamp(U.r * 1.5 + 20, 26, 90), 2.4, [88, 84, 90]); spawn(U.x, U.y, U.H * (1 - m.perm), 3, 12, 8, .25); } }
        } else if (a >= .5) m.done = true;
      }
    };
    addZone(z);
  }

  // ---- 開放碎域：半徑內的樓從外圈往內、越來越快，先浮出網格切線，再整棟碎成小方塊，樓高歸零
  function openZone(p, t0){
    const c = xy(p.pos), R = p.radius || 520, dur = p.dur || 8;
    const lead = BT.reduce ? .4 : .6, start = t0 + .45 + lead, span = Math.max(1.6, dur * .7);
    // s：外圈 0 → 中心 1；時間對 s 是凹函數 → 越往內越快
    const thAt = (d, r) => start + span * Math.pow(1 - c01(d / R), .62) + (r - .5) * .3;
    const z = { kind: 'open', t0, c, R, dur, lead, thAt, nTops: 0,
      test(U){
        const d = Math.hypot(U.x - c[0], U.y - c[1]); if (d > R + U.r * .4) return null;
        return { th: Math.max(start, thAt(d, U.rnd)) };
      },
      ev(U, m, t, A){
        const a = t - m.th;
        if (a < -z.lead) return;
        if (a < 0) {   // 切線浮現：樓微微發熱
          A.heat = Math.max(A.heat, .3 * c01((a + z.lead) / z.lead));
          if (!m.gx && !z.dead) { m.gx = 1; gridFx(z, U, m); }
          return;
        }
        A.k = Math.min(A.k, 1 - easeOut(a / .26, 2));
        A.heat = Math.max(A.heat, .9 * Math.exp(-a / .45));
        A.char = Math.max(A.char, .65);
        if (!m.fx && !z.dead && (U.src === 'b' || U.F.hidden)) { m.fx = 1; shatterFx(z, U, m); }
      }
    };
    addZone(z);
    busWave('open', c, R, 1, { thAt, end: start + span + 1.5 }, t0);
    for (const s of stations) {   // 柱子被削短，到復原才長回來
      const q = toXY(s.lng, s.lat), d = Math.hypot(q[0] - c[0], q[1] - c[1]); if (d > R) continue;
      ybHit(s, { th: Math.max(start, thAt(d, Math.random())), floor: rnd(.16, .34), hold: 1e9 });
    }
  }
  // 蒼＋赫合成的茈：球面由中心往外長，碰到的樓、公車、柱子直接變成碎粒
  const purpleFront = (a, R) => R * easeOut(clamp(a, 0, 1.1) / 1.1, 2);
  function purpleZone(p, t0){
    const c = xy(p.pos), R = p.radius || 380, thAt = d => t0 + 1.1 * (1 - Math.sqrt(1 - c01(d / R)));
    addZone({ kind: 'purple', t0, c, R, nTops: 0,
      test(U){ const d = Math.hypot(U.x - c[0], U.y - c[1]); return d > R + U.r * .3 ? null : { th: thAt(d) }; },
      ev(U, m, t, A){
        const a = t - m.th; if (a < 0) return;
        A.k = Math.min(A.k, 1 - easeOut(a / .2, 2));
        A.char = Math.max(A.char, .8);
        if (!m.fx && !m.z.dead && (U.src === 'b' || U.F.hidden)) { m.fx = 1; shatterFx(m.z, U, m); }
      }
    });
    busWave('open', c, R, 1, { thAt, end: t0 + 2 }, t0);
    for (const s of stations) { const q = toXY(s.lng, s.lat), d = Math.hypot(q[0] - c[0], q[1] - c[1]); if (d <= R) ybHit(s, { th: thAt(d), floor: rnd(.04, .12), hold: 1e9 }); }
    const blobs = [{ x: c[0], y: c[1], r: R * .6, ti: t0 }];
    for (let i = 0; i < (phone() ? 12 : 24); i++) { const a = Math.random() * PI * 2, r = R * Math.sqrt(Math.random()) * .85; blobs.push({ x: c[0] + Math.cos(a) * r, y: c[1] + Math.sin(a) * r, r: R * rnd(.16, .32), ti: thAt(r) }); }
    S.marks.push({ c, R, t0, blobs, fires: [] });
  }
  // 網格切線：外框在幾個高度各一圈＋外框頂點的垂直線，從上往下一條條亮起
  function gridFx(z, U, m){
    const lim = LIM(), ring = unitRing(U); if (ring.length < 3) return;
    const H = Math.min(U.H, 520), nl = clamp(Math.round(H / 8), 2, lim.gridLv), lines = [];
    for (let i = nl; i >= 1; i--) { const h = H * i / nl - .4; lines.push(ring.map(c => [c[0], c[1], h])); }
    const step = Math.max(1, Math.ceil(ring.length / lim.gridV));
    for (let i = 0; i < ring.length - 1; i += step) lines.push([[ring[i][0], ring[i][1], .5], [ring[i][0], ring[i][1], H]]);
    S.grids.push({ t0: m.th - z.lead, th: m.th, lead: z.lead, lines, nl });
  }
  // 整棟碎成小方塊：從樓的體積裡隨機取點，往外（離開領域中心）往上噴，帶發熱色
  const CUBE = (() => {
    const P = [], N = [], v = [[-.5,-.5,-.5],[.5,-.5,-.5],[.5,.5,-.5],[-.5,.5,-.5],[-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5]];
    const faces = [[0,3,2,1,[0,0,-1]],[4,5,6,7,[0,0,1]],[0,1,5,4,[0,-1,0]],[2,3,7,6,[0,1,0]],[1,2,6,5,[1,0,0]],[3,0,4,7,[-1,0,0]]];
    for (const [a, b, cc, d, n] of faces) for (const i of [a, b, cc, a, cc, d]) { P.push(...v[i]); N.push(...n); }
    return { positions: { value: new Float32Array(P), size: 3 }, normals: { value: new Float32Array(N), size: 3 } };
  })();
  const hexRGB = h => { const n = parseInt(String(h).slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  function shatterFx(z, U, m){
    const lim = LIM(), H = Math.min(U.H, 260), t = BT.t;
    const room = lim.fly - S.shards.length;
    let n = Math.round(clamp(4 + Math.sqrt(U.r * U.r * Math.min(H, 120)) / 8, 5, 36) * (phone() ? .4 : 1) * (BT.reduce ? .5 : 1));
    // 空中的碎塊越多，每棟分到的越少（不會一下子用完、後面的樓沒得碎）
    n = Math.max(0, Math.min(room, Math.round(n * clamp(1.1 - S.shards.length / lim.fly, .2, 1)) || 2));
    const bc = hexRGB(base === 'streets' ? '#F6D9C6' : '#385486'), lift = bc[0] + bc[1] + bc[2] < 200 ? 1.9 : 1;   // 夜間樓色太暗，碎塊提亮一點才看得到
    let dx = U.x - z.c[0], dy = U.y - z.c[1]; const d = Math.hypot(dx, dy) || 1; dx /= d; dy /= d;
    const sz = clamp(Math.sqrt(U.r * Math.min(H, 60)) / 6, 2.6, 8);
    for (let i = 0; i < n; i++) {
      const rr = U.r * .85 * Math.sqrt(Math.random()), an = Math.random() * PI * 2, h0 = rnd(.08, 1) * H;
      const sp = rnd(10, 34) * (1 + Math.min(1, H / 90) * .6), sh = rnd(.7, 1.2) * lift;
      const q = { x: U.x + Math.cos(an) * rr, y: U.y + Math.sin(an) * rr, z: h0, t0: t, s: sz * rnd(.5, 1.25),
        vx: dx * sp + rnd(-14, 14), vy: dy * sp + rnd(-14, 14), vz: rnd(10, 36) + h0 * .06,
        o: [rnd(0, 360), rnd(0, 360), rnd(0, 360)], w: [rnd(-500, 500), rnd(-400, 400), rnd(-500, 500)],
        rgb: bc.map(v => Math.min(255, v * sh)), hot: Math.random() < .28, h0: rnd(.55, 1), landed: false, p: [0, 0, 0] };
      q.tl = (q.vz + Math.sqrt(q.vz * q.vz + 2 * G * Math.max(0, q.z - q.s * .4))) / G;
      S.shards.push(q);
    }
    // 地面那一塊燒紅，冒煙，火星
    const ring = unitRing(U);
    if (ring.length > 2) S.caps.push({ ring: ring.map(c => [c[0], c[1], .6]), t0: t, k: clamp(30 / U.r, .3, .8) });
    spawn(U.x, U.y, H * .5, 3 + (U.r > 20 ? 3 : 0), 22, 18, .85);
    if (Math.random() < (phone() ? .25 : .55)) puff(U.x, U.y, H * .3, clamp(U.r * 1.8 + H * .3, 30, 130), 3, [104, 84, 86]);
  }

  // ---- 黑球：樓被壓低變暗、碎片旋進球心、公車被吸過去，時間到一次往外炸
  function voidZone(p, t0){
    const c = xy(p.pos), R = p.radius || 260, dur = p.dur || 3.5, Rb = R * 1.35, tb = t0 + dur;
    const zc = R + 25;   // 跟招式模組的黑球一致：球半徑 R、球底離地約 25 公尺
    const z = { kind: 'void', t0, c, R, dur, tb,
      test(U){
        const d = Math.hypot(U.x - c[0], U.y - c[1]); if (d > Rb + U.r * .5) return null;
        const q = 1 - c01(d / Rb);
        return { q, th: t0 + .15 + (1 - q) * .45, deep: lerp(.22, .88, Math.pow(q, .7)) * (BT.reduce ? .6 : 1) };
      },
      ev(U, m, t, A){
        const a = t - m.th; if (a < 0) return;
        let k;
        if (t < tb) k = 1 - m.deep * smooth(a / Math.max(.6, tb - m.th));
        else {   // 炸開：彈回一點、抖一下，留下被壓扁的樣子
          const b = t - tb;
          k = 1 - m.deep * (1 - .32 * easeOut(b / .35, 2)) + (BT.reduce ? 0 : .05 * m.q * Math.exp(-b / .4) * Math.sin(b * 26));
          A.heat = Math.max(A.heat, .55 * m.q * Math.exp(-b / .7));
        }
        A.k = Math.min(A.k, k);
        A.char = Math.max(A.char, .9 * Math.pow(m.q, .5) * smooth(a / 1.1));
      }
    };
    addZone(z);
    const cand = [];
    for (const F of feats.values()) for (const U of F.spread ? F.parts : [F]) if (U.H > 6 && Math.hypot(U.x - c[0], U.y - c[1]) < Rb) cand.push(U);
    const P = { kind: 'void', c, R: Rb * 1.25, Rs: R, dur, t0, cand, zc, acc: 0 };
    S.pulls.push(P);
    for (const s of stations) {   // 柱子由外往內一根根倒向球心
      const q = toXY(s.lng, s.lat), d = Math.hypot(q[0] - c[0], q[1] - c[1]); if (d > Rb) continue;
      const th = t0 + .2 + (1 - d / Rb) * dur * .6;
      ybHit(s, { th, floor: .05, hold: Math.max(.1, tb - th - .14) });
    }
    S.timers.push({ t: tb, t0, fn: tt => {
      S.pulls = S.pulls.filter(x => x !== P);
      blastSwirl(c, tt, P);
      busWave('shock', c, R * 2.4, 1, null, tt);
      ybWave(c, R * 2.2, .9, tt);
      quakeZone({ pos: p.pos, radius: R * 2.4, power: .9 }, tt);
      spawn(c[0], c[1], zc, 46, 110, 30, .55);
      for (let i = 0; i < (phone() ? 5 : 10); i++) { const a = i / 10 * PI * 2 + Math.random(); puff(c[0] + Math.cos(a) * R * .7, c[1] + Math.sin(a) * R * .7, 6, rnd(70, 130), 2.6, [70, 62, 78]); }
    } });
  }

  // ---- 星空領域 / 斬擊結界：只有淡淡的染色（只動已經是單棟的樓，不為它拆大組）
  function softZone(p, t0){
    const c = xy(p.pos), R = p.radius || 450, dur = p.dur || 8, cage = p.kind === 'cage';
    const z = { kind: p.kind, soft: true, t0, c, R,
      test(U){
        const d = Math.hypot(U.x - c[0], U.y - c[1]);
        if (cage ? Math.abs(d - R) > 30 + U.r * .5 : d > R) return null;
        return { th: t0 + .3 + (cage ? 0 : d / R * .5) };
      },
      ev(U, m, t, A){
        const a = t - m.th; if (a < 0) return;
        const v = smooth(a / .8) * (1 - smooth((t - t0 - dur) / .8));
        if (cage) A.heat = Math.max(A.heat, .24 * v); else A.grow = Math.max(A.grow, .16 * v);
        if (t > t0 + dur + .8) m.done = true;
      }
    };
    addZone(z);
  }

  /* ================= 每一格：算每個單位目前該長怎樣，只送有變的 ================= */
  const DEF = { k: 1, heat: 0, char: 0, grow: 0 }, HID = { k: 0, heat: 0, char: 0, grow: 0 };
  const same = (a, b) => a.k === b.k && a.heat === b.heat && a.char === b.char && a.grow === b.grow;
  const A = { k: 1, dip: 1, heat: 0, char: 0, grow: 0 }, B = { k: 1, dip: 1, heat: 0, char: 0, grow: 0 };
  function updateBuildings(t){
    for (const U of S.touched) {
      if (U.src === 'p' && U.id == null) continue;   // 還沒拆出來
      A.k = 1; A.dip = 1; A.heat = 0; A.char = 0; A.grow = 0;
      let live = false, nLive = 0, kR = Infinity;
      for (let i = U.ms.length - 1; i >= 0; i--) {
        const m = U.ms[i], rs = m.z.rs;
        if (!rs) { m.z.ev(U, m, t, A); nLive++; }
        else {
          // 這個破壞區已經被 restore：狀態停在 restore 那一刻，每棟錯開一點時間長回來，
          // 長的時候帶一點青白微光，最後有一點點回衝
          const p = c01((t - rs.t0 - U.rnd * rs.dur * .35) / (rs.dur * .6));
          if (p >= 1) m.done = true;
          else {
            B.k = 1; B.dip = 1; B.heat = 0; B.char = 0; B.grow = 0;
            m.z.ev(U, m, Math.min(t, rs.t0), B);
            const k0 = B.k * B.dip, e = 1 - Math.pow(1 - p, 3) * (1 - 1.6 * p);
            if (k0 < .985) A.grow = Math.max(A.grow, Math.sin(PI * p) * .7);
            kR = Math.min(kR, lerp(k0, 1, e));
            A.heat = Math.max(A.heat, B.heat * (1 - p)); A.char = Math.max(A.char, B.char * (1 - p));
            m.done = false;
          }
        }
        if (m.done) U.ms.splice(i, 1); else live = true;
      }
      let k = A.k * A.dip; const heat = A.heat, char = A.char, grow = A.grow;
      if (kR !== Infinity) k = nLive ? Math.min(k, kR) : kR;
      const goal = U.hidden ? HID : DEF;
      const s = U.hidden ? HID : { k: Math.round(Math.min(k, 1.06) * 64) / 64, heat: Math.round(heat * 16) / 16, char: Math.round(char * 10) / 10, grow: Math.round(grow * 12) / 12 };
      const old = S.applied.get(U) || DEF;
      if (!same(old, s)) {
        try { map.setFeatureState(U.src === 'b' ? { source: SRC, sourceLayer: SL, id: U.id } : { source: BSRC, id: U.id }, s); } catch (_) {}
        S.applied.set(U, s);
      }
      if (!live && same(s, goal)) S.touched.delete(U);
    }
  }

  /* ================= b3d 的 paint：一場只 set 一次，之後只動 feature-state ================= */
  function battlePaint(){
    if (!map.getLayer(LID)) return;
    const sp = paintSpec();
    try { for (const k of ['fill-extrusion-height', 'fill-extrusion-base', 'fill-extrusion-color']) map.setPaintProperty(LID, k, sp[k]); }
    catch (e) { console.warn('battle-city paint', e); }
  }
  function normalPaint(){
    if (!map.getLayer(LID)) return;
    try {
      map.setPaintProperty(LID, 'fill-extrusion-height', B_HEIGHT());
      map.setPaintProperty(LID, 'fill-extrusion-base', B_BASE());
      map.setPaintProperty(LID, 'fill-extrusion-color', BUILDING[base] || BUILDING.night);
    } catch (_) {}
  }

  /* ================= 粒子：碎石、火星、煙塵 ================= */
  const G = 34;   // 重力（誇張一點，掉得乾脆）
  function spawn(x, y, z, n, spread, up, emberFrac, bx = 0, by = 0){
    const lim = LIM(); n = Math.round(n * (BT.reduce ? .5 : 1) * (phone() ? .6 : 1));
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * PI * 2, sp = spread * rnd(.3, 1), ember = Math.random() < emberFrac;
      S.parts.push({ type: 'b', x, y, z, vx: Math.cos(ang) * sp + bx, vy: Math.sin(ang) * sp + by, vz: up * rnd(.4, 1.15),
        t0: BT.t, life: rnd(2.2, 3.6), size: ember ? rnd(.8, 2) : rnd(1.6, 4.6), ember, sh: rnd(.75, 1.15), p: [0, 0, 0] });
    }
    if (S.parts.length > lim.parts) S.parts.splice(0, S.parts.length - lim.parts);
  }
  function puff(x, y, z, size, life, rgb){
    const lim = LIM();
    S.dust.push({ x, y, z, s0: size * .35, s1: size * (BT.reduce ? .8 : 1), t0: BT.t, life: life * rnd(.85, 1.2), rgb, p: [0, 0, 0], a: 0, s: 0 });
    if (S.dust.length > lim.dust) S.dust.splice(0, S.dust.length - lim.dust);
  }
  function partPos(q, t){
    const a = t - q.t0;
    if (q.type === 'u') {   // 蒸發：往上飄、越飄越快
      q.p[0] = q.x + q.vx * a; q.p[1] = q.y + q.vy * a; q.p[2] = q.z + q.vz * a + 2.5 * a * a;
      return;
    }
    if (q.type === 'c') {   // 復原：從四周聚合回車身
      const u = smooth(a / q.dur);
      q.p[0] = lerp(q.sx, q.x, u); q.p[1] = lerp(q.sy, q.y, u); q.p[2] = lerp(q.sz, q.z, u);
      return;
    }
    if (q.type === 's') {   // 吸引：繞著中心旋進去、往上飄
      const u = c01(a / q.dur), r = q.r0 * (1 - easeOut(u, 1.6)) + (q.re ?? 18), th = q.th0 + q.w * a;
      q.p[0] = q.cx + Math.cos(th) * r; q.p[1] = q.cy + Math.sin(th) * r; q.p[2] = lerp(q.z0, q.z1, smooth(u));
      return;
    }
    // 拋物線，落地就停（落地後慢慢沉）
    const tl = (q.vz + Math.sqrt(q.vz * q.vz + 2 * G * Math.max(0, q.z))) / G, aa = Math.min(a, tl);
    q.p[0] = q.x + q.vx * aa; q.p[1] = q.y + q.vy * aa; q.p[2] = Math.max(0, q.z + q.vz * aa - .5 * G * aa * aa);
  }

  /* ================= 每格整理 deck 要畫的東西 ================= */
  const GLOW = { blend: true, blendColorOperation: 'add', blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one',
    blendAlphaOperation: 'add', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one-minus-src-alpha', depthWriteEnabled: false };
  const SOFT = { depthWriteEnabled: false };
  // 熱度 → 顏色：白熱 → 橘 → 暗紅
  const heatRGB = h => h > .66 ? [255, lerp(150, 236, (h - .66) / .34), lerp(60, 200, (h - .66) / .34)]
    : h > .33 ? [255, lerp(60, 150, (h - .33) / .33), lerp(20, 60, (h - .33) / .33)] : [lerp(90, 255, h / .33), lerp(14, 60, h / .33), 10];
  // restore 只讓「它之前就有的」東西淡掉；淡完就整批清掉，restore 本身也丟掉
  const fadeAt = (t, t0) => { let f = 1; for (const r of S.rest) if (t0 < r.t0) f *= 1 - smooth((t - r.t0) / (r.dur * .7)); return f; };
  function pruneRest(t){
    for (let i = S.rest.length - 1; i >= 0; i--) {
      const r = S.rest[i]; if (t < r.t0 + r.dur * .7 + .05) continue;
      const keep = x => x.t0 >= r.t0;
      S.scars = S.scars.filter(keep); S.caps = S.caps.filter(keep); S.slices = S.slices.filter(keep); S.tops = S.tops.filter(keep);
      S.parts = S.parts.filter(keep); S.dust = S.dust.filter(keep); S.grids = S.grids.filter(keep); S.shards = S.shards.filter(keep);
      const nd = S.debris.length; S.debris = S.debris.filter(keep); if (S.debris.length !== nd) S.debrisV++;
      S.trench = S.trench.filter(tr => tr.z.t0 >= r.t0);
      S.burn = S.burn.filter(keep); S.marks = S.marks.filter(keep);
      S.rest.splice(i, 1);
    }
  }
  function build(t, now){
    pruneRest(t);
    const o = S.out, flick = BT.reduce ? () => 1 : j => .86 + .14 * Math.sin(t * 37 + j * 40);
    o.scorch = []; o.glow = []; o.caps = []; o.slice = []; o.rubble = []; o.ember = []; o.dust = []; o.tops = []; o.grid = []; o.shard = []; o.burn = []; o.char = [];
    // 斬擊的地面焦痕
    for (const s of S.scars) {
      const a = t - s.t0; if (a < 0) continue;
      const fr = fadeAt(t, s.t0);
      const grow = c01(a / .18);
      const path = grow >= 1 ? s.path : [s.path[0], s.path[0].map((v, i) => lerp(v, s.path[s.path.length - 1][i], grow))];
      o.scorch.push({ path, w: s.w * 1.5, col: [10, 6, 6, 170 * fr] });
      const h = .25 + .75 * Math.exp(-a / 1.3), c = heatRGB(h);
      o.glow.push({ path, w: s.w * (.45 + .3 * Math.exp(-a / .5)), col: [...c, 255 * fr * (.35 + .65 * Math.exp(-a / 2)) * flick(1)] });
    }
    // 光束溝槽：焦黑底、紫白核心、橘紅熔邊
    for (const tr of S.trench) {
      const z = tr.z, hd = z.head(t), fr = fadeAt(t, z.t0);
      for (const g of tr.segs) {
        if (hd <= g.s0) continue;
        const a = Math.max(0, t - g.th), s1 = Math.min(g.s1, hd);
        const p0 = ll(z.a[0] + z.dir[0] * g.s0, z.a[1] + z.dir[1] * g.s0), p1 = ll(z.a[0] + z.dir[0] * s1, z.a[1] + z.dir[1] * s1);
        const path = [[...p0, .3], [...p1, .3]];
        o.scorch.push({ path, w: z.w * 1.35, col: [8, 5, 8, 215 * fr] });
        const core = Math.exp(-a / .7), warm = Math.exp(-a / 3.2), fl = flick(g.j);
        o.glow.push({ path, w: z.w * .62, col: [lerp(255, 200, 1 - core), lerp(70, 120, core), lerp(30, 255, core), 255 * fr * (.3 + .7 * warm) * fl] });
        if (core > .03) o.glow.push({ path, w: z.w * .16 + 6, col: [255, 236, 255, 255 * fr * core] });
        for (const sd of [-1, 1]) {
          const off = z.w * .5 * sd, e0 = [p0[0] + z.nrm[0] * off / KX, p0[1] + z.nrm[1] * off / KY, .4], e1 = [p1[0] + z.nrm[0] * off / KX, p1[1] + z.nrm[1] * off / KY, .4];
          o.glow.push({ path: [e0, e1], w: 7, col: [255, 120, 40, 255 * fr * (.25 + .75 * Math.exp(-a / 4.5)) * fl] });
        }
      }
    }
    // 切口：樓頂那片發光（白熱 → 暗紅 → 消失）
    for (let i = S.caps.length - 1; i >= 0; i--) {
      const c = S.caps[i], a = t - c.t0; if (a < 0) continue;
      const h = Math.exp(-a / 1.1), al = Math.min(1, 1.3 * Math.exp(-a / 1.3)) * fadeAt(t, c.t0);
      if (al < .02) { S.caps.splice(i, 1); continue; }
      o.caps.push({ ring: c.ring, col: [...heatRGB(h), 255 * al * c.k] });
    }
    // 空中斬痕
    for (let i = S.slices.length - 1; i >= 0; i--) {
      const s = S.slices[i], a = t - s.t0; if (a < 0) continue;
      const al = Math.exp(-a / .45); if (al < .02) { S.slices.splice(i, 1); continue; }
      o.slice.push({ path: s.path, col: [255, lerp(90, 230, al), lerp(60, 200, al), 255 * al], w: 2 + 5 * al });
    }
    // 斷掉的上半截
    for (let i = S.tops.length - 1; i >= 0; i--) {
      const q = S.tops[i], a = t - q.t0; if (a < 0) continue;
      const slideT = .22, s = Math.min(a, slideT) / slideT;
      const fall = Math.max(0, a - slideT), zb = q.hc - .5 * G * .7 * fall * fall;
      const drift = 7 * s + 16 * fall, ang = q.spin * fall * PI / 180;
      let z = zb, elev = q.elev, alpha = 1; const fr = fadeAt(t, q.t0);
      if (zb <= 0) {
        const tl = slideT + Math.sqrt(2 * q.hc / (G * .7)), after = a - tl;
        z = 0; elev = q.elev * Math.max(0, 1 - easeOut(after / .9, 2)); alpha = c01(1 - after / .9);
        if (!q.landed) { q.landed = true; const cx = q.U.x + q.slide[0] * drift, cy = q.U.y + q.slide[1] * drift;
          puff(cx, cy, 4, clamp(q.U.r * 2.2 + 30, 40, 140), 3, [92, 86, 92]); spawn(cx, cy, 2, 8, 22, 14, .3); }
        if (alpha <= 0) { S.tops.splice(i, 1); continue; }
      }
      const cs = Math.cos(ang), sn = Math.sin(ang), ox = q.slide[0] * drift, oy = q.slide[1] * drift;
      const ring = q.rel.map(([rx, ry]) => [q.cx + (rx * cs - ry * sn + ox) / KX, q.cy + (rx * sn + ry * cs + oy) / KY, z]);
      o.tops.push({ ring, elev, col: [46, 54, 60, 255 * alpha * fr] });
      // 斷面也在發光，跟著掉下去
      if (a < 3) o.caps.push({ ring: ring.map(c => [c[0], c[1], z + .3]), col: [...heatRGB(Math.exp(-a / 1.6)), 255 * c01(1 - a / 3) * alpha * fr] });
    }
    // 碎石、火星
    let w = 0;
    for (const q of S.parts) {
      const a = t - q.t0; if (a > q.life) continue;
      S.parts[w++] = q;
      if (a < 0) continue;   // 還沒輪到（復原聚合會錯開時間）
      partPos(q, t);
      const fade = c01((q.life - a) / .6) * fadeAt(t, q.t0);
      const pos = ll(q.p[0], q.p[1]); pos.push(q.p[2]);
      if (q.ember) o.ember.push({ p: pos, r: q.size, col: q.rgb ? [...q.rgb, 255 * fade] : [255, lerp(80, 190, c01(1 - a / q.life)), 40, 255 * fade] });
      else o.rubble.push({ p: pos, r: q.size, col: q.rgb ? [q.rgb[0] * q.sh, q.rgb[1] * q.sh, q.rgb[2] * q.sh, 255 * fade] : [Math.round(118 * q.sh), Math.round(110 * q.sh), Math.round(106 * q.sh), 255 * fade] });
    }
    S.parts.length = w;
    // 煙塵
    w = 0;
    for (const d of S.dust) {
      const a = t - d.t0; if (a > d.life) continue;
      S.dust[w++] = d;
      const u = a / d.life, al = c01(a / .2) * Math.pow(1 - u, 1.4) * .55 * fadeAt(t, d.t0);
      const pos = ll(d.x, d.y); pos.push(d.z + 10 * u + d.s1 * .25 * easeOut(u));
      o.dust.push({ p: pos, s: lerp(d.s0, d.s1, easeOut(u, 2.5)), col: [...d.rgb, 255 * al] });
    }
    S.dust.length = w;
    // 碎域的網格切線：從上往下一條條亮起，越接近碎掉越白熱，碎掉的瞬間閃一下就沒了
    w = 0;
    for (const g of S.grids) {
      const a = t - g.t0, b = t - g.th; if (b > .3) continue;
      S.grids[w++] = g; if (a < 0) continue;
      const fr = fadeAt(t, g.t0), u = c01(a / g.lead), end = b > 0 ? 1 - b / .3 : 1;
      const col = heatRGB(.45 + .55 * u), n = g.lines.length;
      for (let i = 0; i < n; i++) {
        const on = i < g.nl ? c01((u - i / g.nl * .55) / .12) : c01((u - .3) / .2);
        if (on <= 0) continue;
        o.grid.push({ path: g.lines[i], col: [...col, Math.min(255, 255 * on * end * fr * (b > 0 ? 1.4 : 1) * flick(i))], w: (b > 0 ? 2.6 : 1.4 + u) * (g.wk || 1) });
      }
    }
    S.grids.length = w;
    // 碎塊：拋物線＋翻轉，落地後停在地上，每 150ms 把落地的搬到碎屑層
    const lim = LIM(), mig = now - S.lastMig > 150;
    if (mig) S.lastMig = now;
    w = 0;
    for (const q of S.shards) {
      const a = t - q.t0, aa = Math.max(0, Math.min(a, q.tl)), fr = fadeAt(t, q.t0);
      if (a >= q.tl && !q.landed) { q.landed = true; q.o[0] = rnd(-12, 12); q.o[2] = rnd(-12, 12); }
      if (q.landed && mig && fr >= 1) {
        const pos = ll(q.x + q.vx * q.tl, q.y + q.vy * q.tl); pos.push(q.s * .42);
        S.debris.push({ p: pos, mx: q.x + q.vx * q.tl, my: q.y + q.vy * q.tl, o: q.o.slice(), s: q.s, t0: q.t0, col: q.hot ? [Math.min(255, q.rgb[0] * .5 + 120), q.rgb[1] * .45 + 20, q.rgb[2] * .4 + 10] : q.rgb.map(v => v * .82) });
        S.debrisV++; continue;
      }
      S.shards[w++] = q;
      if (!q.landed) for (let i = 0; i < 3; i++) q.o[i] = (q.o[i] + q.w[i] * (t - (q.tp ?? q.t0))) % 360;
      q.tp = t;
      const x = q.x + q.vx * aa, y = q.y + q.vy * aa, z = Math.max(q.s * .42, q.z + q.vz * aa - .5 * G * aa * aa);
      const pos = ll(x, y); pos.push(z);
      const h = q.h0 * Math.exp(-a / (q.hot ? 2.6 : .8)), hk = c01(h * 1.4), hc = heatRGB(h);
      o.shard.push({ p: pos, o: q.o, s: q.s * fr, col: [lerp(q.rgb[0], hc[0], hk), lerp(q.rgb[1], hc[1], hk), lerp(q.rgb[2], hc[2], hk), 255] });
    }
    S.shards.length = w;
    if (S.debris.length > lim.debris) { S.debris.splice(0, S.debris.length - lim.debris); S.debrisV++; }
    buildBurn(t, o);
    // 碎屑層：平常只在有新的落地時重做；restore 淡出那段每格做（縮小沉下去）
    let fading = false;
    for (const r of S.rest) if (S.debris.length && S.debris[0].t0 < r.t0) fading = true;
    if (fading || S.debrisV !== S.debrisB) {
      S.debrisB = S.debrisV;
      o.debris = fading ? S.debris.map(d => { const f = fadeAt(t, d.t0); return f >= 1 ? d : { p: [d.p[0], d.p[1], d.p[2] * f], o: d.o, s: d.s * f, col: d.col }; }) : S.debris.slice();
      o.debrisKey = (o.debrisKey || 0) + 1;
    }
  }

  // 煙塵貼圖：中心濃、邊緣淡的圓
  const DUST_TEX = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.45, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return c.toDataURL();
  })();
  const DUST_MAP = { d: { x: 0, y: 0, width: 64, height: 64, mask: true } };

  BT.addLayers(ctx => {
    if (!S.on) return null;
    const o = S.out, f = S.frame, L = [];
    const before = map.getLayer(LID) ? LID : undefined;
    if (o.scorch.length) L.push(new deck.PathLayer({ id: 'bc-scorch', beforeId: before, data: o.scorch, getPath: d => d.path, getWidth: d => d.w, getColor: d => d.col,
      widthUnits: 'meters', capRounded: true, jointRounded: true, parameters: SOFT, pickable: false, updateTriggers: { getPath: f, getColor: f } }));
    if (o.char.length) L.push(new deck.ScatterplotLayer({ id: 'bc-char', beforeId: before, data: o.char, getPosition: d => d.p, getRadius: d => d.r, getFillColor: d => d.col,
      radiusUnits: 'meters', parameters: SOFT, pickable: false, updateTriggers: { getRadius: f, getFillColor: f } }));
    if (o.glow.length) L.push(new deck.PathLayer({ id: 'bc-scar', beforeId: before, data: o.glow, getPath: d => d.path, getWidth: d => d.w, getColor: d => d.col,
      widthUnits: 'meters', capRounded: true, jointRounded: true, parameters: GLOW, pickable: false, updateTriggers: { getPath: f, getWidth: f, getColor: f } }));
    return L;
  }, 'under');
  BT.addLayers(ctx => {
    if (!S.on) return null;
    const o = S.out, f = S.frame, L = [];
    if (o.tops.length) L.push(new deck.SolidPolygonLayer({ id: 'bc-tops', data: o.tops, getPolygon: d => d.ring, getElevation: d => d.elev, getFillColor: d => d.col,
      extruded: true, material: { ambient: .5, diffuse: .55, shininess: 12 }, pickable: false, _normalize: true,
      updateTriggers: { getPolygon: f, getElevation: f, getFillColor: f } }));
    if (o.caps.length) L.push(new deck.SolidPolygonLayer({ id: 'bc-cap', data: o.caps, getPolygon: d => d.ring, getFillColor: d => d.col,
      extruded: false, parameters: GLOW, pickable: false, updateTriggers: { getPolygon: f, getFillColor: f } }));
    if (o.slice.length) L.push(new deck.PathLayer({ id: 'bc-slice', data: o.slice, getPath: d => d.path, getWidth: d => d.w, getColor: d => d.col,
      widthUnits: 'meters', widthMinPixels: 1.5, billboard: true, capRounded: true, parameters: GLOW, pickable: false, updateTriggers: { getWidth: f, getColor: f } }));
    if (o.dust.length) L.push(new deck.IconLayer({ id: 'bc-dust', data: o.dust, iconAtlas: DUST_TEX, iconMapping: DUST_MAP, getIcon: () => 'd',
      getPosition: d => d.p, getSize: d => d.s, getColor: d => d.col, sizeUnits: 'meters', billboard: true, alphaCutoff: 0,
      parameters: SOFT, pickable: false, updateTriggers: { getPosition: f, getSize: f, getColor: f } }));
    if (o.rubble.length) L.push(new deck.ScatterplotLayer({ id: 'bc-rubble', data: o.rubble, getPosition: d => d.p, getRadius: d => d.r, getFillColor: d => d.col,
      radiusUnits: 'meters', radiusMinPixels: 1, billboard: true, pickable: false, updateTriggers: { getPosition: f, getFillColor: f } }));
    if (o.ember.length) L.push(new deck.ScatterplotLayer({ id: 'bc-ember', data: o.ember, getPosition: d => d.p, getRadius: d => d.r, getFillColor: d => d.col,
      radiusUnits: 'meters', radiusMinPixels: 1.2, billboard: true, parameters: GLOW, pickable: false, updateTriggers: { getPosition: f, getFillColor: f } }));
    const MAT = { ambient: .55, diffuse: .6, shininess: 24, specularColor: [255, 210, 190] };
    if (o.debris.length) L.push(new deck.SimpleMeshLayer({ id: 'bc-debris', data: o.debris, mesh: CUBE, getPosition: d => d.p, getOrientation: d => d.o,
      getScale: d => [d.s, d.s, d.s * .8], getColor: d => d.col, material: MAT, pickable: false,
      updateTriggers: { getPosition: o.debrisKey, getOrientation: o.debrisKey, getScale: o.debrisKey, getColor: o.debrisKey } }));
    if (o.shard.length) L.push(new deck.SimpleMeshLayer({ id: 'bc-shard', data: o.shard, mesh: CUBE, getPosition: d => d.p, getOrientation: d => d.o,
      getScale: d => [d.s, d.s, d.s], getColor: d => d.col, material: MAT, pickable: false,
      updateTriggers: { getPosition: f, getOrientation: f, getScale: f, getColor: f } }));
    if (o.burn.length) L.push(new deck.SimpleMeshLayer({ id: 'bc-burn', data: o.burn, mesh: CUBE, getPosition: d => d.p, getOrientation: d => d.o,
      getScale: d => [d.s, d.s, d.s], getColor: d => d.col, material: MAT, pickable: false,
      updateTriggers: { getPosition: f, getOrientation: f, getScale: f, getColor: f } }));
    if (o.grid.length) L.push(new deck.PathLayer({ id: 'bc-grid', data: o.grid, getPath: d => d.path, getWidth: d => d.w, getColor: d => d.col,
      widthUnits: 'meters', widthMinPixels: 1, billboard: true, parameters: GLOW, pickable: false, updateTriggers: { getWidth: f, getColor: f } }));
    return L;
  }, 'over');

  /* ================= YouBike 柱子 ================= */
  const yb = { hits: new Map(), val: new Map(), stretch: null };
  // 一次倒下再立起：倒 0.14 秒 → 停 hold 秒 → 帶回彈立起（會稍微超過 1 再收回）
  const ybCurve = (h, t) => {
    const a = t - h.th;
    if (a < 0) return h.rise ? h.floor : null;   // 復原用的：輪到它之前維持倒著
    let u;
    if (h.rise) u = a;
    else {
      if (a < .14) return 1 - (1 - h.floor) * easeOut(a / .14, 2);
      if (a < .14 + h.hold) return h.floor;
      u = a - .14 - h.hold;
    }
    if (u > 2.4) { h.done = true; return 1; }
    const amp = BT.reduce ? .25 : 1;
    return 1 - (1 - h.floor) * Math.exp(-u * 3.4) * (Math.cos(u * 8.5) * amp + 1 - amp);
  };
  function ybFn(s){ const v = yb.val.get(s.id); return v === undefined ? 1 : v; }
  function ybHit(s, h){ let l = yb.hits.get(s.id); if (!l) yb.hits.set(s.id, l = []); l.push(h); }
  function ybWave(c, R, pw, t0 = BT.t){
    for (const s of stations) {
      const p = toXY(s.lng, s.lat), d = Math.hypot(p[0] - c[0], p[1] - c[1]); if (d > R) continue;
      const q = 1 - d / R, f = c01(pw * Math.pow(q, .5) * 1.5);
      ybHit(s, { th: t0 + timeAt(d, R), floor: lerp(.6, .03, f), hold: .2 + .45 * f * Math.random() + .15 * f });
    }
  }
  function ybBeam(z){
    for (const s of stations) {
      const p = toXY(s.lng, s.lat), rx = p[0] - z.a[0], ry = p[1] - z.a[1];
      const along = rx * z.dir[0] + ry * z.dir[1], lat = Math.abs(rx * z.nrm[0] + ry * z.nrm[1]);
      if (along < 0 || along > z.L || lat > z.w / 2 + 70) continue;
      ybHit(s, { th: z.thAt(along), floor: lat < z.w / 2 ? .02 : .15, hold: 1e9 });
    }
  }
  function updateYb(t){
    let changed = false;
    const seen = new Set();
    for (const [id, list] of yb.hits) {
      let v = Infinity;
      for (let i = list.length - 1; i >= 0; i--) { const r = ybCurve(list[i], t); if (r != null && r < v) v = r; if (list[i].done) list.splice(i, 1); }
      if (!list.length) yb.hits.delete(id);
      if (v !== Infinity) seen.add(id), setYb(id, v) && (changed = true);
    }
    // 吸引：範圍內的柱子被往上拉長、輕輕抖
    const P = yb.stretch;
    if (P) {
      const s = smooth((t - P.t0) / (P.dur * .5)) * (1 - smooth((t - P.t0 - P.dur) / .15));
      if (t > P.t0 + P.dur + .2) yb.stretch = null;
      for (const st of P.list) {
        if (seen.has(st.id)) continue;
        seen.add(st.id);
        const v = 1 + s * st.q * (BT.reduce ? .3 : .9) * (.85 + .15 * Math.sin(t * 9 + st.ph));
        if (setYb(st.id, v)) changed = true;
      }
    }
    for (const id of [...yb.val.keys()]) if (!seen.has(id)) { yb.val.delete(id); changed = true; }
    if (changed) ybElevStamp++;
  }
  function setYb(id, v){
    v = Math.round(v * 64) / 64;
    if (yb.val.get(id) === v) return false;
    if (v === 1 && !yb.val.has(id)) return false;
    yb.val.set(id, v); return true;
  }
  function ybRestore(t0, dur){
    // 倒著的一律換成「從目前高度彈回」，錯開時間
    const now = new Map(yb.val);
    yb.hits.clear(); yb.stretch = null;
    for (const [id, v] of now) if (v < .98) yb.hits.set(id, [{ th: t0 + Math.random() * dur * .45, floor: v, hold: 0, rise: true }]);
  }

  /* ================= 公車 ================= */
  const bst = new Map(), busLast = new Map(), waves = [];
  function mkBus(){ return { ox: 0, oy: 0, oz: 0, vx: 0, vy: 0, vz: 0, ang: 0, w: 0, tilt: 0, roll: 0, wt: 0, wr: 0, hit: new Set() }; }
  const wrap = a => ((a % 360) + 540) % 360 - 180;   // 角度收到 -180..180
  // 公車的翻滾（map.html 的 bus-3d 用 b.tilt / b.roll，單位度）
  function setTumble(b, st){ if (st && (st.tilt || st.roll)) { b.tilt = wrap(st.tilt); b.roll = wrap(st.roll); } else clearTumble(b); }
  function clearTumble(b){ if ('tilt' in b) delete b.tilt; if ('roll' in b) delete b.roll; }
  function busWave(kind, c, R, pw, extra, t0 = BT.t){
    const end = extra && extra.end != null ? extra.end : kind === 'beam' ? t0 + extra.z.dur + .5 : t0 + waveT(R) + .3;
    waves.push({ kind, c, R, pw, t0, end, ...extra });
  }
  function busFrame(){
    if (!S.on || typeof buses === 'undefined') return;
    const t = BT.t, dt = clamp(t - S.busT, 0, .1); S.busT = t;
    const k = BT.reduce ? .5 : 1, pulls = S.pulls, msB = busScale();
    for (let i = waves.length - 1; i >= 0; i--) if (t > waves[i].end) waves.splice(i, 1);
    for (let i = pulls.length - 1; i >= 0; i--) {
      const P = pulls[i]; if (t > P.t0 + P.dur + .5) { pulls.splice(i, 1); continue; }
      P.s = t < P.t0 + P.dur ? smooth((t - P.t0) / (P.dur * (P.kind === 'void' ? .4 : .6))) : 0;
    }
    for (const b of buses) {
      let bx = b.pos[0], by = b.pos[1], baz = b.az;
      const lo = busLast.get(b.id);
      if (lo && lo[0] === bx && lo[1] === by) { bx = lo[2]; by = lo[3]; baz = lo[4]; }   // 這格沒被重算：用上次記下的原位
      let st = bst.get(b.id);
      const base = toXY(bx, by);
      const CB = cutBus.get(b.id);
      if (CB) { busCutFrame(b, CB, t, bx, by, baz, lo); continue; }
      if (!st || !st.rs) {
        const px = base[0] + (st ? st.ox : 0), py = base[1] + (st ? st.oy : 0);
        // 衝擊波／斥力：波前掃到時給一次衝量；斬擊／光束／碎域：切成粒子
        let cutReq = null;
        for (const wv of waves) {
          if (st && st.hit.has(wv)) continue;
          if (wv.kind === 'cut') {
            const z = wv.z, n = nearest(z.pts, px, py);
            if (n.d > z.w / 2 + 1.3 * msB + 2 || t < z.t0 + n.s / z.L * .16) continue;
            cutReq = { kind: 'cut', dir: [-z.dir[1], z.dir[0]] }; break;
          }
          if (wv.kind === 'beam') {
            const z = wv.z, rx = px - z.a[0], ry = py - z.a[1], along = rx * z.dir[0] + ry * z.dir[1], latS = rx * z.nrm[0] + ry * z.nrm[1], lat = Math.abs(latS);
            const band = z.w / 2 + 90;
            if (along < 0 || along > z.head(t) || lat > band) continue;
            if (lat < z.w / 2 + 8) { cutReq = { kind: 'beam' }; break; }   // 光束正中：蒸發
            st = st || mkBus(); bst.set(b.id, st); st.hit.add(wv);
            const q = Math.pow(1 - lat / band, .5), sg = Math.sign(latS) || 1;
            kick(st, z.nrm[0] * sg, z.nrm[1] * sg, 150 * q * k + 20, (70 + 60 * q) * k * rnd(.7, 1.1), 1 * k);
            continue;
          }
          const dx = px - wv.c[0], dy = py - wv.c[1], d = Math.hypot(dx, dy) || 1;
          if (wv.kind === 'open') {   // 碎域：輪到這一圈時被切成小方塊
            if (d > wv.R || t < wv.thAt(d, .5)) continue;
            cutReq = { kind: 'open', dir: [dx / d, dy / d] }; break;
          }
          if (d > wv.R || d > (wv.kind === 'push' ? wv.R : frontAt(t - wv.t0, wv.R))) continue;
          st = st || mkBus(); bst.set(b.id, st); st.hit.add(wv);
          const q = Math.pow(1 - d / wv.R, .6);
          kick(st, dx / d, dy / d, wv.pw * (wv.kind === 'push' ? 175 : 115) * q * k + 8, wv.pw * 70 * q * k * rnd(.6, 1), wv.pw * k);
        }
        if (cutReq) { cutStart(b, st, cutReq, px, py, baz, t, msB); busCutFrame(b, cutBus.get(b.id), t, bx, by, baz, lo); continue; }
        // 吸引／黑球：往中心拉＋切向繞轉＋浮起（黑球拉得更兇、抬到球心高度附近、翻得更厲害）
        let lifted = false;
        for (const P of pulls) {
          const pS = P.s; if (!(pS > 0)) continue;
          const dx = P.c[0] - px, dy = P.c[1] - py, d = Math.hypot(dx, dy) || 1, q = 1 - d / P.R;
          if (q <= 0) continue;
          st = st || mkBus(); bst.set(b.id, st); lifted = true;
          const V = P.kind === 'void';
          const ux = dx / d, uy = dy / d, rad = (d > (V ? 45 : 70) ? 1 : -1.6) * (V ? 250 : 150) * pS * (.35 + q) * k, tan = (V ? 95 : 120) * pS * (.3 + q) * k;
          st.vx += (ux * rad - uy * tan) * dt; st.vy += (uy * rad + ux * tan) * dt;
          const dmp = Math.exp(-dt * 1.7); st.vx *= dmp; st.vy *= dmp;
          const zt = (V ? P.zc * .6 * Math.pow(q, .7) : 60 * q) * pS * k; st.vz += ((zt - st.oz) * 6 - st.vz * 2.6) * dt;
          st.w += ((BT.reduce ? 0 : (V ? 380 : 260) * pS * q) - st.w) * Math.min(1, dt * 2);
          // 被吸起來的車慢慢側翻、前後晃
          st.wr += ((BT.reduce ? 0 : (V ? 320 : 150) * pS * q) - st.wr) * Math.min(1, dt * 2);
          st.wt += ((BT.reduce ? 0 : (V ? 160 : 70) * pS * q * Math.sin(t * 3 + b.az)) - st.wt) * Math.min(1, dt * 3);
        }
        if (st) {
          // 積分：重力、落地彈跳、地面摩擦
          if (!lifted) st.vz -= G * 1.2 * dt;
          st.ox += st.vx * dt; st.oy += st.vy * dt; st.oz += st.vz * dt; st.ang += st.w * dt;
          st.tilt += st.wt * dt; st.roll += st.wr * dt;
          if (st.oz <= 0) {
            st.oz = 0;
            if (st.vz < -10) st.vz = -st.vz * .28; else st.vz = 0;
            const fr = Math.exp(-dt * 3.2); st.vx *= fr; st.vy *= fr; st.w *= Math.exp(-dt * 4);
            // 落地：翻滾停下、車身回正
            const kr = 1 - Math.exp(-dt * 7); st.wt *= 1 - kr; st.wr *= 1 - kr;
            st.tilt = wrap(st.tilt) * (1 - kr); st.roll = wrap(st.roll) * (1 - kr);
            if (Math.abs(st.tilt) < .5) st.tilt = 0; if (Math.abs(st.roll) < .5) st.roll = 0;
          } else if (!lifted) { const dr = Math.exp(-dt * .45); st.vx *= dr; st.vy *= dr; }
          const o = Math.hypot(st.ox, st.oy); if (o > 800) { st.ox *= 800 / o; st.oy *= 800 / o; st.vx *= .5; st.vy *= .5; }
          // 被吸進黑球：車身碰到球面就碎掉、被吸進去
          let inV = null;
          if (st.oz > 3) for (const P of pulls) {
            if (P.kind !== 'void' || !(P.s > 0)) continue;
            if (Math.hypot(base[0] + st.ox - P.c[0], base[1] + st.oy - P.c[1], st.oz + 1.6 * msB - P.zc) < P.Rs) { inV = P; break; }
          }
          if (inV) { cutStart(b, st, { kind: 'void', P: inV }, base[0] + st.ox, base[1] + st.oy, baz, t, msB); busCutFrame(b, cutBus.get(b.id), t, bx, by, baz, lo); continue; }
        }
      } else {
        // 復原：從當下的位移平滑回到 0（各車錯開一點）；這段時間不吃新的波，
        // 回好之後還在場上的波記成「已經打過」，免得晚一步才被踢
        const R = st.rs;
        if (!st.snap) { st.snap = { ox: st.ox, oy: st.oy, oz: st.oz, ang: wrap(st.ang), tilt: wrap(st.tilt), roll: wrap(st.roll) }; st.dl = Math.random() * R.dur * .2; }
        const p = smooth((t - R.t0 - st.dl) / (R.dur * .7)), e = 1 - p;
        st.ox = st.snap.ox * e; st.oy = st.snap.oy * e; st.oz = st.snap.oz * e * (1 + .6 * Math.sin(PI * p)); st.ang = st.snap.ang * e;
        st.tilt = st.snap.tilt * e; st.roll = st.snap.roll * e;
        for (const wv of waves) st.hit.add(wv);
        if (p >= 1) {
          if (waves.length) { const n = mkBus(); n.hit = st.hit; bst.set(b.id, n); st = n; }
          else { bst.delete(b.id); st = null; }
        }
      }
      if (st) {
        const nx = bx + st.ox / KX, ny = by + st.oy / KY;
        b.pos[0] = nx; b.pos[1] = ny; b.pos[2] = st.oz; b.az = ((baz + st.ang) % 360 + 360) % 360;
        setTumble(b, st);
        busLast.set(b.id, [nx, ny, bx, by, baz]);
      } else {
        if (lo) { b.pos[0] = bx; b.pos[1] = by; b.az = baz; busLast.delete(b.id); }
        if (b.pos.length > 2) b.pos.length = 2;
        clearTumble(b);
      }
    }
    syncGone();
  }
  function kick(st, ux, uy, V, up, spin){
    const vo = st.vx * ux + st.vy * uy;
    if (vo < V) { st.vx += ux * (V - vo); st.vy += uy * (V - vo); }
    st.vz = Math.max(st.vz, up);
    st.w += (Math.random() < .5 ? -1 : 1) * rnd(220, 620) * spin;
    // 翻滾：側翻為主、前後翻為輔
    st.wr += (Math.random() < .5 ? -1 : 1) * rnd(260, 680) * spin;
    st.wt += (Math.random() < .5 ? -1 : 1) * rnd(120, 420) * spin;
  }
  /* ---------- 公車被切成粒子 ----------
     cutBus：車號 → 切割紀錄（buses 每 20 秒整批換新，所以用車號記，每格和 onBuses 後重新把 b.gone 套回去）。
     流程：切線亮起（lead 秒，車停在被切當下的位置和姿勢）→ b.gone 藏車、碎成粒子 → restore 時在即時位置聚合回來、解除 b.gone。 */
  const cutBus = new Map();
  // 3D 公車畫得比實際大（sizeScale = 2^(18-zoom)），切線、碎塊跟著畫面上的車身大小走
  const busScale = () => clamp(2 ** (18 - map.getZoom()), 1, 10);
  const BUS_L = 12, BUS_W = 2.5, BUS_H = 3.2;
  const busFrameOf = (x, y, z, az, m) => {
    const a = az * PI / 180, fx = [Math.sin(a), Math.cos(a)], rx = [Math.cos(a), -Math.sin(a)];
    return (u, v, h) => [x + fx[0] * u * m + rx[0] * v * m, y + fx[1] * u * m + rx[1] * v * m, z + h * m];
  };
  function cutStart(b, st, req, px, py, baz, t, m){
    const kind = req.kind;
    const CB = { id: b.id, kind, req, t0: t, gone: false, ms: m, x: px, y: py, z: st ? st.oz : 0,
      az: st ? ((baz + st.ang) % 360 + 360) % 360 : baz, tilt: st ? wrap(st.tilt) : 0, roll: st ? wrap(st.roll) : 0,
      lead: kind === 'open' ? .35 : kind === 'cut' ? .14 : kind === 'beam' ? .06 : 0,
      rgb: ((typeof SPEED !== 'undefined' && SPEED[speedBucket(b.speed)]) || [224, 72, 63]).slice() };
    cutBus.set(b.id, CB); bst.delete(b.id);
    if (CB.lead < .1) return;
    // 車身上的發光切線：幾道斜斜繞車身一圈的切口，碎域再加一圈水平的
    const P = busFrameOf(CB.x, CB.y, CB.z, CB.az, m), W = BUS_W / 2 + .08, lines = [];
    const loop = pts => { const out = pts.map(([u, v, h]) => { const q = P(u, v, h); return [...ll(q[0], q[1]), q[2]]; }); out.push(out[0]); return out; };
    const us = kind === 'open' ? [-.3, 0, .3].map(u => u * BUS_L + rnd(-1, 1)) : [rnd(-2.5, 2.5)];
    for (const u of us) { const sl = rnd(-1.6, 1.6); lines.push(loop([[u - sl, -W, .1], [u - sl, W, .1], [u + sl, W, BUS_H + .1], [u + sl, -W, BUS_H + .1]])); }
    if (kind === 'open') { const h = BUS_H * .55, L = BUS_L / 2 + .08; lines.push(loop([[-L, -W, h], [L, -W, h], [L, W, h], [-L, W, h]])); }
    S.grids.push({ t0: t, th: t + CB.lead, lead: CB.lead, lines, nl: lines.length, wk: m * .22 });
  }
  function busCutFrame(b, CB, t, bx, by, baz, lo){
    if (bst.has(b.id)) bst.delete(b.id);
    if (CB.back !== undefined && t >= CB.back) cutBus.delete(b.id);   // 聚合完成：車回來
    else {
      if (!CB.gone && t >= CB.t0 + CB.lead) busShatter(CB, t);
      if (!CB.gone) {   // 切線亮著：車停在被切當下的位置和姿勢
        const p = ll(CB.x, CB.y);
        b.pos[0] = p[0]; b.pos[1] = p[1]; b.pos[2] = CB.z; b.az = CB.az; setTumble(b, CB);
        busLast.set(b.id, [p[0], p[1], bx, by, baz]);
        return;
      }
    }
    if (lo) { b.pos[0] = bx; b.pos[1] = by; b.az = baz; busLast.delete(b.id); }
    if (b.pos.length > 2) b.pos.length = 2;
    clearTumble(b);
  }
  function busShatter(CB, t){
    CB.gone = true;
    const lim = LIM(), ph = phone(), red = BT.reduce ? .5 : 1, m = CB.ms, kind = CB.kind;
    const P = busFrameOf(CB.x, CB.y, CB.z, CB.az, m), rp = () => P(rnd(-.5, .5) * BUS_L, rnd(-.5, .5) * BUS_W, rnd(.05, 1) * BUS_H);
    const psz = Math.min(m, 5);
    if (kind === 'beam') {   // 蒸發：白紫色的發光粒子往上飄散
      const n = Math.round((ph ? 10 : 26) * red);
      for (let i = 0; i < n; i++) {
        const [x, y, z] = rp();
        S.parts.push({ type: 'u', x, y, z, vx: rnd(-5, 5), vy: rnd(-5, 5), vz: rnd(4, 16), t0: t, life: rnd(1.2, 2.4), size: rnd(.35, .8) * psz,
          ember: true, rgb: Math.random() < .5 ? [255, 236, 255] : [196, 120, 255], sh: 1, p: [0, 0, 0] });
      }
      puff(CB.x, CB.y, CB.z + BUS_H * m * .5, clamp(BUS_L * m * .5, 20, 60), 1.4, [170, 140, 200]);
    } else if (kind === 'void') {   // 被吸進黑球：碎片旋進球心
      const V = CB.req.P, n = Math.round((ph ? 8 : 20) * red);
      for (let i = 0; i < n; i++) {
        const [x, y, z] = rp(), dx = x - V.c[0], dy = y - V.c[1], dur = rnd(.6, 1.1);
        S.parts.push({ type: 's', cx: V.c[0], cy: V.c[1], r0: Math.hypot(dx, dy), th0: Math.atan2(dy, dx), w: rnd(1.5, 2.6), z0: z, z1: V.zc + rnd(-10, 10), re: rnd(0, 6),
          dur, t0: t, life: dur, size: rnd(.3, .6) * psz, ember: Math.random() < .35, rgb: CB.rgb, sh: rnd(.8, 1.1), p: [0, 0, 0] });
      }
    } else {   // 碎域：一堆小方塊往外往上噴；斬擊：碎塊大一點、少一點，往刀口兩側分開
      const big = kind === 'cut', dir = CB.req.dir || [0, 0];
      let n = Math.round((big ? (ph ? 5 : 12) : (ph ? 9 : 26)) * red);
      n = Math.max(0, Math.min(n, lim.fly - S.shards.length));
      const sz = clamp(m * (big ? 1.1 : .6), 1, big ? 7 : 4.5);
      for (let i = 0; i < n; i++) {
        const [x, y, z] = rp();
        let vx, vy, vz;
        if (big) { const sd = (x - CB.x) * dir[0] + (y - CB.y) * dir[1] >= 0 ? 1 : -1; vx = dir[0] * sd * rnd(5, 14) + rnd(-4, 4); vy = dir[1] * sd * rnd(5, 14) + rnd(-4, 4); vz = rnd(5, 15); }
        else { const sp = rnd(10, 28); vx = dir[0] * sp + rnd(-10, 10); vy = dir[1] * sp + rnd(-10, 10); vz = rnd(12, 30); }
        const sh = rnd(.75, 1.1);
        const q = { x, y, z, t0: t, s: sz * rnd(.6, 1.2), vx, vy, vz, o: [rnd(0, 360), rnd(0, 360), rnd(0, 360)], w: [rnd(-500, 500), rnd(-400, 400), rnd(-500, 500)],
          rgb: CB.rgb.map(v => Math.min(255, v * sh)), hot: Math.random() < .4, h0: rnd(.6, 1), landed: false, p: [0, 0, 0] };
        q.tl = (q.vz + Math.sqrt(q.vz * q.vz + 2 * G * Math.max(0, q.z - q.s * .42))) / G;
        S.shards.push(q);
      }
      spawn(CB.x, CB.y, CB.z + BUS_H * m * .5, big ? 4 : 6, 14, 12, .9);
    }
    if (S.parts.length > lim.parts) S.parts.splice(0, S.parts.length - lim.parts);
  }
  // restore：被切掉的車在「當下的即時位置」從四周聚合回來，聚合完才解除 b.gone
  function busReform(t0, dur){
    const byId = new Map(buses.map(b => [b.id, b])), m = busScale(), ph = phone(), red = BT.reduce ? .5 : 1;
    for (const [id, CB] of cutBus) {
      if (!CB.gone) { cutBus.delete(id); continue; }   // 還在切線階段：直接取消
      if (CB.back !== undefined) continue;
      CB.back = t0 + dur * rnd(.15, .5) + .9;
      const b = byId.get(id); if (!b) continue;
      const lo = busLast.get(id), base = toXY(lo ? lo[2] : b.pos[0], lo ? lo[3] : b.pos[1]);
      const P = busFrameOf(base[0], base[1], 0, lo ? lo[4] : b.az, m);
      const n = Math.round((ph ? 6 : 14) * red);
      for (let i = 0; i < n; i++) {
        const [x, y, z] = P(rnd(-.5, .5) * BUS_L, rnd(-.5, .5) * BUS_W, rnd(.1, 1) * BUS_H), a = Math.random() * PI * 2, r = rnd(.5, 1.3) * BUS_L * m * .6;
        S.parts.push({ type: 'c', x, y, z, sx: x + Math.cos(a) * r, sy: y + Math.sin(a) * r, sz: z + rnd(.5, 2.5) * BUS_H * m, t0: CB.back - .9, dur: .85, life: .9,
          size: rnd(.3, .6) * Math.min(m, 5), ember: true, rgb: [143, 227, 255], sh: 1, p: [0, 0, 0] });
      }
    }
  }
  // b.gone 跟 busGone：依 cutBus 重新套到目前的 buses（整批換新後也會套回去），busGone 只加減自己藏的台數
  function syncGone(){
    if (typeof buses === 'undefined' || typeof busGone === 'undefined') return;
    let n = 0;
    for (const b of buses) {
      const CB = cutBus.get(b.id);
      if (S.on && CB && CB.gone) { if (!b.gone) { b.gone = true; b._bcg = 1; } n++; }
      else if (b._bcg) { delete b.gone; delete b._bcg; }
    }
    if (n !== S.goneN) { busGone = Math.max(0, busGone + n - S.goneN); S.goneN = n; }
  }
  function busReset(){
    if (typeof buses === 'undefined') return;
    for (const b of buses) {
      const lo = busLast.get(b.id);
      if (lo && b.pos[0] === lo[0] && b.pos[1] === lo[1]) { b.pos[0] = lo[2]; b.pos[1] = lo[3]; b.az = lo[4]; }
      if (b.pos.length > 2) b.pos.length = 2;
      clearTumble(b);
      if ('gone' in b) delete b.gone;
      if ('_bcg' in b) delete b._bcg;
    }
    bst.clear(); busLast.clear(); waves.length = 0; cutBus.clear(); S.goneN = 0;
    if (typeof busGone !== 'undefined') busGone = 0;
  }

  /* ================= 吸引時的碎片漩渦 ================= */
  function swirlTick(t, dtReal){
    if (BT.reduce) return;
    for (const P of S.pulls) {
      if (t < P.t0 || t > P.t0 + P.dur || !P.cand.length) continue;
      const V = P.kind === 'void';
      // 每秒固定數量（跟畫面更新率無關）
      P.acc += (phone() ? 45 : 130) * (V ? 1.3 : 1) * c01((t - P.t0) / .8) * dtReal;
      const want = Math.floor(P.acc); P.acc -= want;
      for (let i = 0; i < want; i++) {
        const U = P.cand[(Math.random() * P.cand.length) | 0];
        const dx = U.x - P.c[0], dy = U.y - P.c[1], dur = V ? rnd(.9, 1.7) : rnd(1.4, 2.4);
        S.parts.push({ type: 's', cx: P.c[0], cy: P.c[1], r0: Math.hypot(dx, dy), th0: Math.atan2(dy, dx), w: rnd(.9, 1.6) * (V ? 1.6 : 1),
          z0: U.H * (S.applied.get(U)?.k ?? 1), z1: V ? P.zc + rnd(-12, 12) : rnd(40, 95), re: V ? rnd(0, 10) : 18, dur, t0: t, life: V ? dur + .05 : 3.6,
          size: rnd(1.4, 3.8), ember: Math.random() < (V ? .1 : .2), sh: rnd(V ? .45 : .8, V ? .8 : 1.2), pid: P, p: [0, 0, 0] });
      }
    }
    const lim = LIM(); if (S.parts.length > lim.parts) S.parts.splice(0, S.parts.length - lim.parts);
  }
  // 斥力／黑球炸開：漩渦裡的碎片往外炸（owner 有給就只炸那一個漩渦的）
  function blastSwirl(c, t = BT.t, owner){
    for (const q of S.parts) {
      if (q.type !== 's' || (owner && q.pid !== owner)) continue;
      partPos(q, t);
      const dx = q.p[0] - c[0], dy = q.p[1] - c[1], d = Math.hypot(dx, dy) || 1, sp = rnd(60, 150);
      Object.assign(q, { type: 'b', x: q.p[0], y: q.p[1], z: q.p[2], vx: dx / d * sp, vy: dy / d * sp, vz: rnd(5, 40), t0: t, life: rnd(2, 3.2) });
    }
  }

  /* ================= 粉塵爆炸：火焰箭點燃滿天碎粒 =================
     dust(pos, searchR)：統計 searchR 內「還活著」的碎粒（飛行中的碎塊、地上的碎屑、碎石、煙塵），
     數量要到一次開放碎域切出來的 1/4 左右才算（桌機 600、手機 200；斬擊幾刀的碎石不會到）。
     dustExplode：燃燒波前從 pos 往外推（約 0.9 秒到 radius），經過的碎粒白熱 → 橘 → 燒成灰黑往上飄散消失，
     範圍內的樓被壓掉一截、燒黑、泛橘光，公車被炸飛翻滾，柱子全倒，地上留下大片焦痕和殘火。 */
  const BLAST_T = .9;
  const blastFront = (age, R) => age <= 0 ? 0 : R * Math.pow(c01(age / BLAST_T), .7);
  const blastTime = (d, R) => BLAST_T * Math.pow(c01(d / R), 1 / .7);
  function dustQuery(pos, searchR = 900){
    if (!S.on || !pos) return null;
    const c = xy(pos), t = BT.t, R2 = searchR * searchR, X = [], Y = [], Wt = [];
    let n = 0, sx = 0, sy = 0;
    const add = (x, y, w) => { const dx = x - c[0], dy = y - c[1]; if (dx * dx + dy * dy > R2) return; X.push(x); Y.push(y); Wt.push(w); n += w; sx += x * w; sy += y * w; };
    for (const q of S.shards) { if (fadeAt(t, q.t0) < 1) continue; const aa = clamp(t - q.t0, 0, q.tl); add(q.x + q.vx * aa, q.y + q.vy * aa, 1); }
    for (const d of S.debris) if (d.mx != null && fadeAt(t, d.t0) >= 1) add(d.mx, d.my, 1);
    for (const q of S.parts) if (q.type === 'b' && !q.ember && t >= q.t0 && t - q.t0 < q.life && fadeAt(t, q.t0) >= 1) add(q.p[0] || q.x, q.p[1] || q.y, .5);
    for (const d of S.dust) if (t - d.t0 < d.life && fadeAt(t, d.t0) >= 1) add(d.x, d.y, 2);
    const thr = (phone() ? 200 : 600) * (BT.reduce ? .5 : 1);
    if (n < thr) return null;
    const cx = sx / n, cy = sy / n, ds = [];
    for (let i = 0; i < X.length; i += Math.max(1, Math.floor(X.length / 2000))) ds.push(Math.hypot(X[i] - cx, Y[i] - cy));
    ds.sort((a, b) => a - b);
    const radius = Math.max(60, ds[Math.floor(ds.length * .85)] || 0);
    return { n: Math.round(n), center: ll(cx, cy), radius: Math.round(radius), power: +clamp(.35 + .65 * (n - thr) / (thr * 3), .35, 1).toFixed(2) };
  }
  function dustExplode(p){
    const c = xy(p.pos), R = p.radius || 400, pw = p.power ?? .7, t0 = AT(p), red = BT.reduce ? .5 : 1, ph = phone();
    S.lastBlast = { pos: [p.pos[0], p.pos[1]], radius: R, t0 };
    const ign = (x, y) => { const d = Math.hypot(x - c[0], y - c[1]); return d > R ? null : { ti: t0 + blastTime(d, R) + rnd(0, .08), d }; };
    const toBurn = (x, y, z, s, rgb, o) => {
      const g = ign(x, y); if (!g) return false;
      const ux = (x - c[0]) / (g.d || 1), uy = (y - c[1]) / (g.d || 1), sp = rnd(10, 34) * (.5 + pw) * (1 - .5 * g.d / R);
      S.burn.push({ x, y, z, s, ti: g.ti, t0, vx: ux * sp + rnd(-6, 6), vy: uy * sp + rnd(-6, 6), vz: rnd(8, 26) * (.6 + .4 * pw), o: o || [rnd(0, 360), rnd(0, 360), rnd(0, 360)],
        w: [rnd(-300, 300), rnd(-300, 300), rnd(-300, 300)], rgb, life: rnd(1.7, 2.5), p: [0, 0, 0], col: [0, 0, 0, 255], sc: s });
      return true;
    };
    // 碎塊、碎屑、碎石：範圍內的全部改成燃燒粒子
    const t = BT.t;
    S.shards = S.shards.filter(q => { const aa = clamp(t - q.t0, 0, q.tl), x = q.x + q.vx * aa, y = q.y + q.vy * aa, z = Math.max(q.s * .42, q.z + q.vz * aa - .5 * G * aa * aa);
      return !toBurn(x, y, z, q.s, q.rgb, q.o.slice()); });
    const nd = S.debris.length;
    S.debris = S.debris.filter(d => d.mx == null || !toBurn(d.mx, d.my, d.p[2], d.s, d.col.slice(0, 3), d.o.slice()));
    if (S.debris.length !== nd) S.debrisV++;
    S.parts = S.parts.filter(q => !(q.type === 'b' && !q.ember && t >= q.t0 && q.p[0] && toBurn(q.p[0], q.p[1], q.p[2], q.size * 1.3, [118 * q.sh, 110 * q.sh, 106 * q.sh])));
    // 地面：大片焦痕（不規則的幾塊黑斑）＋殘火
    const blobs = [], fires = [];
    for (let i = 0; i < (ph ? 14 : 28); i++) { const a = Math.random() * PI * 2, r = R * Math.sqrt(Math.random()) * .85, x = c[0] + Math.cos(a) * r, y = c[1] + Math.sin(a) * r;
      blobs.push({ x, y, r: R * rnd(.16, .34), ti: t0 + blastTime(r, R) }); }
    blobs.push({ x: c[0], y: c[1], r: R * .55, ti: t0 });
    for (let i = 0; i < Math.round((ph ? 50 : 150) * red); i++) { const a = Math.random() * PI * 2, r = R * Math.sqrt(Math.random()) * .95, x = c[0] + Math.cos(a) * r, y = c[1] + Math.sin(a) * r;
      fires.push({ x, y, s: rnd(1.5, 4.5), ti: t0 + blastTime(r, R) + rnd(.1, .5), ph: Math.random() * 9, f: rnd(5, 11) }); }
    S.marks.push({ c, R, t0, blobs, fires });
    // 波前上的火球煙團
    for (let i = 0; i < (ph ? 8 : 18); i++) { const a = i / (ph ? 8 : 18) * PI * 2 + rnd(0, .3), r = R * rnd(.45, .95), x = c[0] + Math.cos(a) * r, y = c[1] + Math.sin(a) * r;
      S.dust.push({ x, y, z: rnd(5, 30), s0: R * .06, s1: R * rnd(.16, .26), t0: t0 + blastTime(r, R), life: rnd(2.2, 3.2), rgb: Math.random() < .5 ? [255, 130, 50] : [60, 46, 40], p: [0, 0, 0], a: 0, s: 0 }); }
    const lim = LIM(); if (S.dust.length > lim.dust + 20) S.dust.splice(0, S.dust.length - lim.dust - 20);
    // 樓：衝擊波壓掉一截、表面燒黑、泛橘光一陣子
    let embers = 0;
    const z = { kind: 'blast', t0, c, R,
      test(U){
        const d = Math.hypot(U.x - c[0], U.y - c[1]); if (d > R + U.r || U.H < 2) return null;
        const q = 1 - c01(d / R);
        return { th: t0 + blastTime(d, R), drop: (.14 + .34 * q) * pw * (BT.reduce ? .6 : 1), ch: .45 + .5 * q, hh: .5 + .2 * q };
      },
      ev(U, m, t, A){
        const a = t - m.th; if (a < 0) return;
        A.k = Math.min(A.k, 1 - m.drop * easeOut(a / .3, 2));
        A.char = Math.max(A.char, m.ch * smooth(a / .6));
        A.heat = Math.max(A.heat, m.hh * (.65 + .35 * Math.exp(-a / .35)) * Math.exp(-a / 3.5));
        if (!m.fx && !z.dead) { m.fx = 1; if (embers++ < (ph ? 30 : 110)) spawn(U.x, U.y, U.H * rnd(.3, .9), 2, 8, 8, 1); }
      }
    };
    addZone(z);
    busWave('shock', c, R * 1.1, clamp(pw * 1.15, .6, 1.2), { end: t0 + BLAST_T + .5 }, t0);
    for (const s of stations) {   // 柱子全部被吹倒，到復原才立起
      const q = toXY(s.lng, s.lat), d = Math.hypot(q[0] - c[0], q[1] - c[1]); if (d > R * 1.1) continue;
      ybHit(s, { th: t0 + blastTime(Math.min(d, R), R), floor: .02, hold: 1e9 });
    }
  }
  // 燃燒粒子、焦痕、殘火（build 每格呼叫）
  const ASH = [38, 32, 30];
  function buildBurn(t, o){
    let w = 0;
    for (const q of S.burn) {
      const a = t - q.ti; if (a > q.life) continue;
      S.burn[w++] = q;
      const fr = fadeAt(t, q.t0);
      if (a < 0) { const pos = ll(q.x, q.y); pos.push(q.z); o.burn.push({ p: pos, o: q.o, s: q.s * fr, col: [...q.rgb, 255] }); continue; }
      // 炸開往外、燒的時候被熱氣往上帶
      const x = q.x + q.vx * (1 - Math.exp(-a * 1.6)) / 1.6, y = q.y + q.vy * (1 - Math.exp(-a * 1.6)) / 1.6;
      const z = Math.max(q.s * .4, q.z + q.vz * (1 - Math.exp(-a * 1.3)) / 1.3 + 5 * a * a);
      for (let i = 0; i < 3; i++) q.o[i] += q.w[i] * .016;
      let col;
      if (a < .12) col = q.rgb.map((v, i) => lerp(v, [255, 236, 190][i], a / .12));
      else if (a < .75) col = heatRGB(1 - (a - .12) / .63 * .85);
      else { const u = c01((a - .75) / .5), h = heatRGB(.15); col = h.map((v, i) => lerp(v, ASH[i], u)); }
      const sh = (1 - smooth((a - 1) / (q.life - 1))) * fr * (a < .3 ? 1 + a : 1.3);
      const pos = ll(x, y); pos.push(z);
      o.burn.push({ p: pos, o: q.o, s: q.s * sh, col: [col[0], col[1], col[2], 255] });
      if (a < .6 && (!phone() || (w & 1))) o.ember.push({ p: pos, r: q.s * 1.4 * fr, col: [255, 170, 80, 200 * (1 - a / .6) * fr] });
    }
    S.burn.length = w;
    for (const M of S.marks) {
      const fr = fadeAt(t, M.t0); if (fr <= 0) continue;
      for (const b of M.blobs) { const a = t - b.ti; if (a < 0) continue; const pos = ll(b.x, b.y); pos.push(.2);
        o.char.push({ p: pos, r: b.r * easeOut(a / .5, 2), col: [14, 9, 7, 190 * fr] }); }
      for (const f of M.fires) { const a = t - f.ti; if (a < 0) continue; const pos = ll(f.x, f.y); pos.push(1.5);
        const fl = BT.reduce ? .8 : .55 + .45 * Math.sin(t * f.f + f.ph) * Math.sin(t * f.f * .37 + f.ph * 2);
        o.ember.push({ p: pos, r: f.s * (1 + .3 * fl), col: [255, lerp(90, 170, fl), 40, 255 * c01(a / .3) * (.45 + .55 * fl) * fr] }); }
    }
  }

  /* ================= 主迴圈與事件 ================= */
  function loop(now){
    if (!S.on) return;
    S.raf = requestAnimationFrame(loop);
    const c0 = performance.now();
    const lim = LIM(), t = BT.t, dtReal = Math.min(.1, (now - (S.lastNow || now)) / 1000);
    S.lastNow = now;
    scan(lim.scan);
    const T = S.prof, p0 = performance.now(); T.sc += p0 - c0;
    pumpExplode(now);
    const p1 = performance.now(); T.ex += p1 - p0;
    if (now - S.lastB >= lim.tick) { S.lastB = now; updateBuildings(t); }
    const p2 = performance.now(); T.ub += p2 - p1;
    for (let i = S.timers.length - 1; i >= 0; i--) { const tm = S.timers[i]; if (t >= tm.t) { S.timers.splice(i, 1); tm.fn(tm.t); } }
    swirlTick(t, dtReal);
    updateYb(t);
    const p3 = performance.now(); T.yb += p3 - p2;
    build(t, now);
    T.bd += performance.now() - p3; T.n++;
    S.frame++;
    const c = performance.now() - c0; S.cost = S.cost * .95 + c * .05; if (c > S.peak) S.peak = c;
  }
  function reset(){
    S.zones = []; S.rest = []; S.pulls = []; S.timers = []; S.touched.clear(); S.applied.clear();
    S.caps = []; S.tops = []; S.scars = []; S.trench = []; S.slices = []; S.parts = []; S.dust = [];
    S.grids = []; S.shards = []; S.debris = []; S.debrisV = 0; S.debrisB = -1; S.burn = []; S.marks = []; S.lastBlast = null;
    for (const F of feats.values()) { F.ms.length = 0; F.hidden = F.exploding = false; for (const q of F.parts) { q.ms.length = 0; q.id = null; } }
    EX.fc = { type: 'FeatureCollection', features: [] }; EX.queue = []; EX.fly = null; EX.list = [];
    yb.hits.clear(); yb.val.clear(); yb.stretch = null;
    for (const k in S.out) S.out[k] = [];
    S.out.debrisKey = 0;
  }

  BT.on('start', () => {
    reset(); busReset();
    S.on = true; S.busT = BT.t; S.lastB = 0; S.lastNow = 0; S.lastMig = 0;
    scan(12);   // 樓房快取跨場保留（同一份 tile 資料），這裡只補掃
    battlePaint();
    ybElevFn = ybFn; ybElevStamp++;
    cancelAnimationFrame(S.raf); S.raf = requestAnimationFrame(loop);
  });
  BT.on('style', () => {
    if (!S.on) return;
    // 底圖重建：b3d 和 bc-b3d 都是新的、feature-state 也沒了，全部重新套
    battlePaint();
    S.applied.clear();
    for (const F of feats.values()) {
      if (F.ms.length) S.touched.add(F);
      for (const q of F.parts) if (q.ms.length) S.touched.add(q);
    }
    // 已拆開的大組：等 bc-b3d 重新畫出來，再把 b3d 那份藏起來
    if (EX.list.length && ensureLayer()) {
      for (const F of EX.list) F.hidden = false;
      EX.fly = { Fs: EX.list.slice(), at: performance.now(), content: false };
    } else if (EX.fly) { EX.queue = EX.queue.concat(EX.fly.Fs); EX.fly = null; }
    S.lastB = 0;
  });
  BT.on('cut', p => { const z = cutZone(p); if (z) busWave('cut', null, 0, 1, { z, end: z.t0 + .8 }, z.t0); });
  BT.on('beam', p => {
    const z = beamZone(p);
    if (z) { busWave('beam', null, 0, 1, { z }, z.t0); ybBeam(z); }
  });
  // 劇本：蓄力時光束的方向就定了（終點是固定的地點），先把沿線的大組拆好。自由模式的終點要到放出時才知道，交給 beam 自己拆
  BT.on('charge', p => { if (p.src !== 'sandbox' && BT.mode !== 'sandbox' && p.pos && BT.P && BT.P.beamEnd) explodeAlong(xy(p.pos), xy(BT.P.beamEnd), 45 + 35); });
  BT.on('shockwave', p => {
    const c = xy(p.pos), R = p.radius || 400, pw = p.power ?? .6, t0 = AT(p);
    quakeZone(p, t0);
    busWave('shock', c, R, pw, null, t0);
    ybWave(c, R, pw, t0);
  });
  BT.on('push', p => {
    const c = xy(p.pos), R = p.radius || 400, pw = p.power ?? .8, t0 = AT(p);
    busWave('push', c, R, pw, null, t0);
    blastSwirl(c, BT.t);
    S.pulls = S.pulls.filter(P => P.kind !== 'pull');   // 黑球不受斥力影響
    spawn(c[0], c[1], 50, 26, 70, 25, .45);
  });
  BT.on('pull', p => {
    const c = xy(p.pos), R = p.radius || 600, dur = p.dur || 3, t0 = AT(p);
    const cand = [];
    for (const F of feats.values()) for (const U of F.spread ? F.parts : [F]) if (U.H > 12 && Math.hypot(U.x - c[0], U.y - c[1]) < R) cand.push(U);
    S.pulls.push({ kind: 'pull', c, R, dur, t0, cand, acc: 0 });
    const list = [];
    for (const s of stations) { const q = toXY(s.lng, s.lat), d = Math.hypot(q[0] - c[0], q[1] - c[1]); if (d < R) list.push({ id: s.id, q: 1 - d / R, ph: Math.random() * 6 }); }
    yb.stretch = { t0, dur, list };
  });
  BT.on('domain', p => {
    if (!p || !p.pos) return;
    const t0 = AT(p);
    if (p.kind === 'open') openZone(p, t0);
    else if (p.kind === 'void') voidZone(p, t0);
    else if (p.kind === 'dome' || p.kind === 'cage') softZone(p, t0);
  });
  BT.on('hold', p => { const c = xy(p.pos); for (const P of S.pulls) if (P.kind === 'pull' && Math.hypot(P.c[0] - c[0], P.c[1] - c[1]) < 5) P.dur = Math.max(P.dur, p.until - P.t0); });
  BT.on('purple', p => { if (!S.on) return; S.pulls = S.pulls.filter(P => P.kind !== 'pull'); purpleZone(p, AT(p)); });
  BT.on('dustExplode', p => { if (S.on && p && p.pos) dustExplode(p); });
  BT.on('impact', p => { const c = xy(p.pos); spawn(c[0], c[1], p.pos[2] || 40, Math.round(10 * (p.power || .5)), 40, 20, .7); });
  // 復原：只作用在 restore 之前就有的東西；之後的新破壞照常
  BT.on('restore', p => {
    const dur = p.dur || 3, t0 = AT(p);
    S.rest.push({ t0, dur });
    for (const z of S.zones) { z.dead = true; if (!z.rs) z.rs = { t0, dur }; }
    S.zones = [];   // 成員身上還留著 z，復原跑完就會清掉
    S.pulls = []; S.timers = S.timers.filter(tm => tm.t0 >= t0);
    for (const st of bst.values()) if (!st.rs) { st.rs = { t0, dur }; st.snap = null; }
    waves.length = 0;
    busReform(t0, dur);
    ybRestore(t0, dur);
  });
  BT.on('end', () => {
    S.on = false;
    cancelAnimationFrame(S.raf);
    try { map.removeFeatureState({ source: SRC, sourceLayer: SL }); } catch (_) {}
    dropLayer();
    normalPaint();
    reset();
    busReset();
    ybElevFn = null; ybElevStamp++;
    TPFX.redraw();
  });

  // 公車位移：startTrack 每格算完原位之後才套
  TPFX.add({ id: 'battle-city', onBuses(){ if (S.on) syncGone(); }, frame(){ const t0 = performance.now(); busFrame(); S.busCost = S.busCost * .9 + (performance.now() - t0) * .1; } });

  // 給其他模組／除錯用
  BT.city = {
    front: frontAt, waveTime: waveT, purpleFront,
    // 粉塵爆炸：核心在火焰箭命中時呼叫 dust()；blast(age) 給招式模組對齊燃燒波前（公尺，沒有爆炸時 0）
    dust: dustQuery,
    blast: age => S.lastBlast ? blastFront(age, S.lastBlast.radius) : 0, blastFront, blastTime: BLAST_T,
    lastBlast: () => S.lastBlast,
    stats: () => ({ feats: feats.size, exploded: EX.list.length, expParts: EX.fc.features.length, jobs: jobs.length, touched: S.touched.size, applied: S.applied.size, parts: S.parts.length, dust: S.dust.length,
      prof: Object.fromEntries(Object.entries(S.prof).map(([k, v]) => [k, k === 'n' ? v : +(v / Math.max(1, S.prof.n)).toFixed(2)])),
      buses: bst.size, ms: +S.cost.toFixed(2), peakMs: +S.peak.toFixed(1), busMs: +S.busCost.toFixed(2), yb: yb.val.size, zones: S.zones.length,
      shards: S.shards.length, debris: S.debris.length, grids: S.grids.length, pulls: S.pulls.length, rest: S.rest.length, timers: S.timers.length,
      cutBuses: cutBus.size, burn: S.burn.length, marks: S.marks.length, goneMine: S.goneN, busGone: typeof busGone !== 'undefined' ? busGone : null })
  };
})();
