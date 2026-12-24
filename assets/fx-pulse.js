/* 地圖上的脈動：
   1. 塞車熱點：不在站牌、不在總站卻開得很慢的公車聚在一起的地方。範圍大小看車數，呼吸快慢看嚴重度，
      顏色和公車一樣（平均時速 5 以下紅、以上黃），中間的數字是卡住幾輛，放大後寫出平均時速。
      算法和 jams.html 一樣（時速 < 10、離站牌 40 公尺外、離總站 150 公尺外、250 公尺一格、至少 2 台）。
   2. YouBike 變化：每分鐘更新時，剛被借光的站跳出小圓點，剛補到車的站小圓點落回柱子。一顆點是一輛車，最多六顆。 */
(() => {
  const KEY = 'tp-pulse';
  const SLOW = 10, NEAR_STOP = 40, NEAR_END = 150, CELL = 250, MIN_BUS = 2;
  const lite = isPhone() || matchMedia('(pointer:coarse)').matches;
  const MAX_HOT = lite ? 9 : 15, MAX_FLASH = lite ? 24 : 60, MAX_DOT = lite ? 4 : 6;
  const NEAR_ZOOM = 14.3;      // 放大到這裡，標籤改成整句說明
  const LIFE = 2.4;            // 秒：一站的動畫長度
  const SPREAD = 7;            // 秒：同一批更新分散在這段時間裡，不要整張圖一起閃
  let on = (() => { try { return localStorage.getItem(KEY) !== '0'; } catch (_) { return true; } })();
  let hot = [], flashes = [], t = 0, stopGrid = null, endGrid = null, prevRent = null;

  const sec = () => performance.now() / 1000;
  const m2 = (a, b) => ((a[0] - b[0]) * KX) ** 2 + ((a[1] - b[1]) * KY) ** 2;

  // 簡單的格網索引，查「附近有沒有站牌」
  function grid(points, size){
    const g = new Map();
    for (const p of points) {
      const k = Math.floor(p[0] * KX / size) + ',' + Math.floor(p[1] * KY / size);
      (g.get(k) || g.set(k, []).get(k)).push(p);
    }
    return { g, size };
  }
  function near({ g, size }, p, r){
    const cx = Math.floor(p[0] * KX / size), cy = Math.floor(p[1] * KY / size), r2 = r * r;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const list = g.get((cx + dx) + ',' + (cy + dy));
      if (list) for (const q of list) if (m2(p, q) <= r2) return true;
    }
    return false;
  }
  function buildGrids(){
    if (stopGrid || !stopById.size) return;
    stopGrid = grid([...stopById.values()].map(s => [s.lng, s.lat]), 60);
    const ends = [];
    for (const pair of routeStops.values()) for (const list of pair) if (list.length) {
      ends.push([list[0].lng, list[0].lat], [list[list.length - 1].lng, list[list.length - 1].lat]);
    }
    endGrid = grid(ends, 200);
  }

  function computeHot(){
    buildGrids();
    if (!stopGrid) return;
    const cells = new Map();
    for (const b of buses) {
      if (!b.pos || b.speed >= SLOW) continue;
      if (near(stopGrid, b.pos, NEAR_STOP) || near(endGrid, b.pos, NEAR_END)) continue;
      const k = Math.floor(b.pos[0] * KX / CELL) + ',' + Math.floor(b.pos[1] * KY / CELL);
      const c = cells.get(k) || cells.set(k, { n: 0, lng: 0, lat: 0, v: 0, routes: new Set() }).get(k);
      c.n++; c.lng += b.pos[0]; c.lat += b.pos[1]; c.v += b.speed; c.routes.add(b.name);
    }
    const prev = new Map(hot.map(h => [h.key, h]));
    hot = [...cells].filter(([, c]) => c.n >= MIN_BUS).map(([key, c]) => {
      const sev = Math.min(1, (c.n - 1) / 5) * .6 + (1 - c.v / c.n / SLOW) * .4;   // 0–1：車越多、越慢越嚴重
      const old = prev.get(key);
      return { key, lng: c.lng / c.n, lat: c.lat / c.n, n: c.n, v: c.v / c.n, sev, routes: [...c.routes].slice(0, 4),
        phase: old ? old.phase : Math.random() };
    }).filter(h => h.n >= 3 || h.v < 4).sort((a, b) => b.sev - a.sev).slice(0, MAX_HOT);
    syncTags();
  }

  /* ---------------- 熱點中間的數字標籤 ---------------- */
  const css = document.createElement('style');
  css.textContent = `
.fxp-tag{pointer-events:none;z-index:1}
.fxp-pop{transform-origin:50% 50%;transition:transform .35s cubic-bezier(.3,1.5,.5,1),opacity .25s;opacity:1}
.fxp-pop.out{transform:scale(.3);opacity:0}
.fxp-in{position:relative;display:inline-flex;align-items:center;justify-content:center;min-width:30px;height:30px;border-radius:15px;white-space:nowrap;
  background:var(--fxp-c);color:var(--fxp-on);border:2.5px solid #fff;box-shadow:0 2px 0 rgb(23 50 77 / .28);font:700 15px/1 var(--sans);font-variant-numeric:tabular-nums}
.fxp-in b{min-width:25px;text-align:center;font-weight:700}
.fxp-in span{display:none;font-weight:500;font-size:13px}
.fxp-near .fxp-in{height:34px;border-radius:17px;padding:0 14px 0 6px;transform:translateY(-34px);background:var(--panel-solid);color:var(--ink);border-color:var(--fxp-c)}
.fxp-near .fxp-in b{min-width:24px;height:24px;line-height:24px;margin-right:7px;border-radius:12px;background:var(--fxp-c);color:var(--fxp-on)}
.fxp-near .fxp-in span{display:inline}
.fxp-near .fxp-in::after{content:"";position:absolute;left:50%;bottom:-8px;width:10px;height:10px;margin-left:-5px;transform:rotate(45deg);
  background:var(--panel-solid);border:solid var(--fxp-c);border-width:0 2.5px 2.5px 0;border-radius:0 0 3px 0}
.fxp-near .fxp-in small{font-size:12px;color:var(--ink-2);margin-left:6px}
.fxp-off .fxp-tag{visibility:hidden}`;
  document.head.appendChild(css);
  const tags = new Map();      // 熱點格子 → 標籤
  const box = map.getContainer();
  const RED = { css: '#D8433A', on: '#fff', rgb: [226, 66, 56] }, YELLOW = { css: '#F2A91E', on: '#17324D', rgb: [242, 165, 26] };
  const tone = h => h.v < 5 ? RED : YELLOW;

  function syncTags(){
    const seen = new Set();
    if (on) for (const h of hot) {
      seen.add(h.key);
      let g = tags.get(h.key);
      if (!g) {
        const el = document.createElement('div');
        el.className = 'fxp-tag'; el.setAttribute('aria-hidden', 'true');
        el.innerHTML = '<div class="fxp-pop out"><div class="fxp-in"><b></b><span>輛卡住<small></small></span></div></div>';
        g = { el, pop: el.firstChild, n: el.querySelector('b'), v: el.querySelector('small'), m: new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([h.lng, h.lat]).addTo(map) };
        tags.set(h.key, g);
        setTimeout(() => g.pop.classList.remove('out'), 30);
      }
      const c = tone(h);
      g.m.setLngLat([h.lng, h.lat]);
      g.n.textContent = h.n; g.v.textContent = `平均時速 ${h.v < 1 ? '不到 1' : Math.round(h.v)}`;
      g.el.style.setProperty('--fxp-c', c.css); g.el.style.setProperty('--fxp-on', c.on);
      g.el.style.zIndex = 1 + h.n;
    }
    for (const [k, g] of tags) if (!seen.has(k)) { tags.delete(k); g.pop.classList.add('out'); setTimeout(() => g.m.remove(), 300); }
  }
  let tagState = '';
  function tagMode(ctx, show){   // 只有狀態改變時才動 DOM
    const m = !show ? 'off' : ctx.zoom >= NEAR_ZOOM ? 'near' : 'far';
    if (m === tagState) return;
    tagState = m;
    box.classList.toggle('fxp-off', m === 'off'); box.classList.toggle('fxp-near', m === 'near');
  }

  /* ---------------- 熱點範圍：一片會呼吸的色塊、一道往外走的波紋，全在著色器裡算 ---------------- */
  class JamLayer extends deck.ScatterplotLayer {
    getShaders(){
      const s = super.getShaders();
      return { ...s, inject: {
        ...s.inject,
        'vs:#decl': 'in vec2 instanceJam; out vec2 vJam;',
        'vs:#main-end': 'vJam = instanceJam;',
        'fs:#decl': 'uniform float fxTime; uniform float fxStill; uniform float fxDark; in vec2 vJam;',
        'fs:DECKGL_FILTER_COLOR': `
          float d = length(geometry.uv), sev = vJam.x, aa = max(fwidth(d), .001);
          float turn = fxTime / (3.4 - 1.7 * sev) + vJam.y;
          float breath = fxStill > .5 ? .5 : .5 + .5 * sin(turn * 6.2832);
          float edge = .56 + .07 * breath, core = edge * .56;
          float zone = 1. - smoothstep(edge - aa, edge + aa, d), inner = 1. - smoothstep(core - aa, core + aa, d);
          float rim = 1. - smoothstep(.012, .012 + aa * 1.5, abs(d - edge));
          float p = fract(turn), r = mix(edge, 1. - aa * 2., 1. - (1. - p) * (1. - p));
          float wave = fxStill > .5 ? 0. : (1. - smoothstep(.008, .008 + aa * 1.8, abs(d - r))) * (1. - p) * smoothstep(0., .15, p);
          float a = zone * mix(.2, .24, fxDark) + inner * (.14 + .1 * breath);
          a = max(a, rim * .85); a = max(a, wave * .75);
          color.a *= a; if (color.a < .004) discard;`
      } };
    }
    initializeState(){
      super.initializeState();
      this.getAttributeManager().addInstanced({ instanceJam: { size: 2, accessor: 'getJam' } });
    }
    draw(o){ super.draw({ ...o, uniforms: { ...o.uniforms, ...this.props.u } }); }
  }
  JamLayer.layerName = 'FxJamLayer';
  JamLayer.defaultProps = { getJam: { type: 'accessor', value: [0, 0] }, u: { type: 'object', value: {} } };

  /* ---------------- YouBike 小圓點 ---------------- */
  function computeFlashes(){
    const now = sec(), cur = new Map(stations.map(s => [s.id, s.rent]));
    if (prevRent && on) {
      let view = null;
      try { view = map.getBounds(); } catch (_) {}
      const add = [];
      for (const s of stations) {
        const was = prevRent.get(s.id);
        if (was == null || (was > 0) === (s.rent > 0)) continue;
        if (view && !view.contains([s.lng, s.lat])) continue;
        add.push({ s, fill: s.rent > 0, n: Math.min(MAX_DOT, Math.abs(s.rent - was)), a0: Math.random() * 6.283 });
      }
      while (add.length > MAX_FLASH) add.splice(Math.floor(Math.random() * add.length), 1);
      for (const f of add) { f.at = now + Math.random() * SPREAD; flashes.push(f); }
    }
    prevRent = cur;
  }
  const barVal = s => mode === 'rent' ? s.rent : s.ret;   // mode 是 map.html 的「柱高代表什麼」
  const dots = [], rings = [];                 // 重複使用的物件，動畫時不再配置
  let dotN = 0, ringN = 0;
  const slot = (a, i) => a[i] || (a[i] = { p: [0, 0, 0], r: 0, c: [0, 0, 0, 0] });
  const paint = (o, c, a) => { o.c[0] = c[0]; o.c[1] = c[1]; o.c[2] = c[2]; o.c[3] = 255 * Math.max(0, Math.min(1, a)); };
  function stepDots(ctx){
    const mpp = 40075016.7 * .906 / (512 * Math.pow(2, ctx.zoom));            // 一個畫素幾公尺
    const elev = Math.max(2.5, Math.min(12, 9 * Math.pow(2, 12.5 - ctx.zoom))) * ybElevK;   // 和 map.html 的柱高算法一致
    const size = Math.max(2.6, Math.min(6, 2.6 + (ctx.zoom - 12) * .7));
    const lift = 34 * mpp, side = 13 * mpp;
    dotN = ringN = 0;
    for (const f of flashes) {
      const age = t - f.at; if (age < 0) continue;
      const s = f.s, z = s.z || 0, col = f.fill ? COLORS.ok : COLORS.empty;
      const top = z + (f.fill ? Math.max(barVal(s), .5) * elev : 0);
      if (!ctx.reduce) for (let i = 0; i < f.n; i++) {
        const u = (age - i * .13) / .95; if (u <= 0 || u >= 1) continue;
        const a = f.a0 + i * 2.4, o = slot(dots, dotN++);
        let h, r, al, k;
        if (f.fill) { h = lift * (1 - u * u); r = side * .8 * (1 - u); al = Math.min(1, u * 5); k = u > .88 ? (1 - u) / .12 : 1; }   // 落回柱子
        else { h = lift * 3.4 * u * (1 - u * .72); r = side * u; al = 1 - u * u * u; k = 1 - .45 * u; }                              // 跳出來散掉
        o.p[0] = s.lng + r * Math.cos(a) / KX; o.p[1] = s.lat + r * Math.sin(a) / KY; o.p[2] = top + h;
        o.r = size * k; paint(o, col, al);
      }
      const start = f.fill && !ctx.reduce ? .85 : 0, q = ctx.reduce ? .5 : (age - start) / 1.1;
      if (q > 0 && q < 1) {
        const o = slot(rings, ringN++);
        o.p[0] = s.lng; o.p[1] = s.lat; o.p[2] = z; o.r = size * (1.6 + 3.2 * (1 - (1 - q) * (1 - q))); paint(o, col, (1 - q) * 1.1);
      }
    }
  }

  const JAM_ON = { depthWriteEnabled: false };
  // 正在看等時圈、或特效對決進行中時，熱點先讓開，畫面只留一個重點
  const busy = () => { const iso = TPFX.mods.find(m => m.id === 'isochrone'); return !!(window.RUSH && RUSH.running) || !!(window.BATTLE && BATTLE.running) || !!(iso && iso.state && iso.state.res); };
  const clean = r => String(r).replace(/[<>&]/g, '');

  TPFX.add({
    id: 'pulse',
    init(){
      const el = TPFX.control(`<label class="check fx-ctl" for="fxPulse"><input type="checkbox" id="fxPulse" ${on ? 'checked' : ''}><span>塞車熱點、YouBike 變化<small>圈越大卡越多車；小圓點是剛借走或剛補的車</small></span></label>`);
      el.querySelector('input').addEventListener('change', e => {
        on = e.target.checked;
        try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (_) {}
        if (!on) flashes = [];
        syncTags(); TPFX.redraw();
      });
    },
    onBuses(){ computeHot(); },
    onStations(){ computeFlashes(); },
    frame(){
      t = sec();
      if (flashes.length && flashes.some(f => t - f.at > LIFE)) flashes = flashes.filter(f => t - f.at <= LIFE);
    },
    under(ctx){
      const jam = on && showBus && hot.length > 0 && !ctx.sel && ctx.zoom > 9.5 && !busy();
      tagMode(ctx, jam);
      if (!on) return null;
      const layers = [], dark = ctx.base !== 'streets';
      if (jam) {
        // 拉遠時範圍放大一點才看得到；放大到街道時大約就是車子卡住的那一段路
        const k = Math.max(.62, Math.min(6, 1.7 * Math.pow(2, 12.5 - ctx.zoom)));
        layers.push(new JamLayer({
          id: 'fx-jam-zone', beforeId: 'st-label', data: hot, pickable: false, parameters: JAM_ON,
          getPosition: h => [h.lng, h.lat], getRadius: h => 210 + 38 * Math.min(8, h.n), radiusScale: k, radiusMinPixels: 40,
          getFillColor: h => [...tone(h).rgb, 255], opacity: Math.max(0, Math.min(1, (18.2 - ctx.zoom) / 2.2)), getJam: h => [h.sev, h.phase], stroked: false,
          u: { fxTime: t % 3600, fxStill: ctx.reduce ? 1 : 0, fxDark: dark ? 1 : 0 }
        }));
        // 看不見的感應區：滑鼠移到數字上時出現提示
        layers.push(new deck.ScatterplotLayer({
          id: 'fx-jam-core', beforeId: 'st-label', data: hot, pickable: true, billboard: true, parameters: JAM_ON,
          getPosition: h => [h.lng, h.lat], radiusUnits: 'pixels', getRadius: 18, getFillColor: [255, 255, 255, 1]
        }));
      }
      if (showYb && flashes.length) {
        stepDots(ctx);
        const common = { getPosition: o => o.p, radiusUnits: 'pixels', getRadius: o => o.r, updateTriggers: { getPosition: t, getRadius: t, getFillColor: t, getLineColor: t }, parameters: JAM_ON };
        if (ringN) layers.push(new deck.ScatterplotLayer({ ...common, id: 'fx-yb-ring', data: rings.slice(0, ringN), filled: false, stroked: true, lineWidthUnits: 'pixels', getLineWidth: 2.5, getLineColor: o => o.c }));
        if (dotN) layers.push(new deck.ScatterplotLayer({ ...common, id: 'fx-yb-dots', data: dots.slice(0, dotN), billboard: true, filled: true, stroked: true, lineWidthUnits: 'pixels', getLineWidth: 1.5,
          getFillColor: o => o.c, getLineColor: o => [255, 255, 255, o.c[3]] }));
      }
      return layers;
    },
    tooltip(h, layer){
      return layer.id === 'fx-jam-core'
        ? `<b>${h.n} 輛公車卡住</b><br>平均時速 ${h.v.toFixed(1)} km<br><span style="opacity:.7">${h.routes.map(clean).join('、')}</span>` : null;
    },
    // 測試用
    test(kind, n = 12){ const c = map.getCenter(), l = stations.map(s => [Math.hypot((s.lng - c.lng) * KX, (s.lat - c.lat) * KY), s]).sort((a, b) => a[0] - b[0]).slice(0, n);
      for (const [, s] of l) flashes.push({ s, fill: kind === 'fill', n: MAX_DOT, a0: Math.random() * 6.283, at: sec() + Math.random() }); },
    get state(){ return { hot, flashes, tags }; }
  });
})();
