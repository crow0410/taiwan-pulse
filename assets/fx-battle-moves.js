/* fx-battle-moves：信義區對決的「角色光球」與「招式」視覺。
   只畫能量、光、粒子、角色；樓房、公車、YouBike 由 fx-battle-city.js 處理，音效由 fx-battle-audio.js 處理。

   做法重點
   - 時間一律用 BATTLE.t（含慢動作），慢動作自動生效；事件的開始時間取 payload.at（劇本＝表定時間、自由模式＝放招當下），
     所以在主控台把 BATTLE.t 跳到後面時，已經過期的招式會直接略過，不會全部疊在同一格；自由模式的招式不在 CUES 裡也照樣演。
   - 領域四種：dome 藍方星空圓頂、cage 紅方紅黑斬擊圓頂、void 吞光的黑球、open 沒有牆的開放式碎域（地面紋路圈＋斬痕雨）。
     黑球是不透光的實心網格；空中發光圖層沒有深度測試，所以球後面的粒子、光帶、光球用「鏡頭到該點的線段有沒有穿過球」自己藏起來。
   - 位置一律換成「以 O 為原點的公尺」(x 東、y 北、z 上) 計算，輸出時轉成 LNGLAT_OFFSETS 的度數差，
     float32 也不會抖；換算用跟核心 BATTLE.off 一樣的 KX / KY，跟城市模組的座標完全對得上。
   - 粒子放在固定大小的 typed array（環狀覆寫），每格把活著的粒子壓到輸出陣列，
     用 deck.gl 的 binary attributes 直接餵給 IconLayer / LineLayer，不為粒子建立物件。
   - 柔光、光環、漩渦、星芒、泡泡等貼圖都在 canvas 上逐像素算出來（IconLayer mask），
     角色光球的表面（藍：星雲漩渦；紅：黑色能量紋＋熔紅裂紋）也是 canvas 畫的，用一般混色才看得到黑紋。
   - 發光特效（含貼地的環、漩渦）都不做深度測試：實測貼地 1–2 公尺的東西在 interleaved 模式下常被整片吃掉，
     而且能量波蓋過屋頂反而好看；只有領域圓頂（SimpleMeshLayer）保留深度測試，會跟大樓正確交錯。
   - 衝擊波的環用城市模組的 BATTLE.city.front(age, R)（存在才用），跟被炸飛的公車、柱子同步。
   - 圖層數固定（約 10 個），整場都存在，只換資料，避免圖層反覆建立。 */
(() => {
  const BT = window.BATTLE;
  if (!BT || !window.deck) return;

  /* ================= 基本工具 ================= */
  const O = [121.552, 25.037];                       // 本模組的座標原點（信義區與忠孝東路中間）
  const IKX = 1 / KX, IKY = 1 / KY;
  const COORD = { coordinateSystem: deck.COORDINATE_SYSTEM.LNGLAT_OFFSETS, coordinateOrigin: [O[0], O[1], 0] };
  const toM = p => [(p[0] - O[0]) * KX, (p[1] - O[1]) * KY, p[2] || 0];
  const L = p => [p[0] * IKX, p[1] * IKY, p[2]];
  const TAU = Math.PI * 2, DEG = Math.PI / 180;
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const lerp = (a, b, k) => a + (b - a) * k;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = arr => arr[(Math.random() * arr.length) | 0];
  const easeOut = k => 1 - Math.pow(1 - clamp01(k), 3);
  const easeOutBack = k => { k = clamp01(k) - 1; return 1 + 2.7 * k * k * k + 1.7 * k * k; };
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const subv = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const vlen = a => Math.hypot(a[0], a[1], a[2]);
  const norm = a => { const l = vlen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const mix3 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
  const randDir = () => { const z = rnd(-1, 1), t = rnd(0, TAU), r = Math.sqrt(1 - z * z); return [r * Math.cos(t), r * Math.sin(t), z]; };
  // 兩個跟 a 垂直的單位向量（畫垂直於某軸的圓環用）
  const basis = a => { const d = norm(a); let e1 = cross(d, [0, 0, 1]); if (vlen(e1) < 1e-3) e1 = [1, 0, 0]; e1 = norm(e1); return [e1, norm(cross(d, e1))]; };

  const C = {
    blue: [120, 195, 255], blueHot: [215, 240, 255], red: [255, 60, 40], redHot: [255, 170, 90],
    purple: [175, 95, 255], violet: [215, 160, 255], white: [255, 255, 255], ember: [255, 130, 40], dust: [125, 118, 110]
  };

  // 混色：加法（發光）與一般（暗色的煙、紅方黑紋）；_Z 版本有深度測試（只給領域圓頂用）
  const ADD = { blend: true, blendColorOperation: 'add', blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one',
    blendAlphaOperation: 'add', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one-minus-src-alpha', depthWriteEnabled: false, depthCompare: 'always' };
  const ADD_Z = { ...ADD, depthCompare: 'less-equal' };
  const NORM = { ...ADD, blendColorDstFactor: 'one-minus-src-alpha' };
  const NORM_Z = { ...NORM, depthCompare: 'less-equal' };

  /* ================= 貼圖（canvas 逐像素算） ================= */
  const FXN = ['soft', 'core', 'ring', 'bubble', 'swirl', 'star', 'smoke', 'shock'];
  const FXI = Object.fromEntries(FXN.map((n, i) => [n, i]));
  const SHAPE = {
    soft: r => (Math.exp(-4.2 * r * r) - Math.exp(-4.2)) / (1 - Math.exp(-4.2)),
    core: r => (r < .16 ? 1 : Math.exp(-Math.pow((r - .16) / .2, 2))) * (1 - Math.pow(r, 6)),
    ring: r => Math.exp(-Math.pow((r - .86) / .045, 2)) + .16 * Math.exp(-Math.pow((r - .7) / .18, 2)),
    shock: r => Math.exp(-Math.pow((r - .82) / .09, 2)) + (r < .82 ? .14 * Math.pow(r / .82, 4) : 0),
    bubble: (r, x, y) => {
      // 球形屏障：中間淡、邊緣亮（像菲涅耳反光），上面一層淡淡的三角格網，左上一道高光
      let lat = 0;
      for (const th of [0, Math.PI / 3, Math.PI * 2 / 3]) {
        const u = (x * Math.cos(th) + y * Math.sin(th)) * 4.5, f = Math.abs(u - Math.round(u));
        lat = Math.max(lat, Math.exp(-Math.pow(f / .05, 2)));
      }
      const rim = Math.exp(-Math.pow((r - .93) / .045, 2));
      const body = .1 + .55 * Math.pow(Math.min(r, .95) / .95, 7);
      const hl = Math.exp(-Math.pow((r - .74) / .09, 2)) * Math.pow(Math.max(0, (-x - y) / 1.42), 2) * .7;
      return Math.min(1, (body + lat * .16 * (1 - r * r) + hl) * (r < .97 ? 1 : 0) + rim);
    },
    swirl: (r, x, y) => {
      const th = Math.atan2(y, x), arm = Math.pow(.5 + .5 * Math.cos(3 * (th + 5.2 * r)), 3);
      return arm * Math.pow(1 - r, 1.1) * clamp01(r / .12) * .9 + Math.exp(-r * r * 60) * .8;
    },
    star: (r, x, y) => {
      const ax = Math.abs(x), ay = Math.abs(y), u = Math.abs(x + y) / 1.414, v = Math.abs(x - y) / 1.414;
      const s = Math.max(Math.exp(-ay * 30 - x * x * 2.4), Math.exp(-ax * 30 - y * y * 2.4),
        .45 * Math.exp(-v * 45 - u * u * 9), .45 * Math.exp(-u * 45 - v * v * 9));
      return Math.min(1, s * (1 - r * r) + Math.exp(-r * r * 26));
    },
    smoke: (r, x, y) => {
      let a = 0;
      for (const [bx, by, br] of [[-.25, -.1, .45], [.2, -.2, .4], [.05, .25, .42], [-.3, .3, .3], [.35, .2, .3], [0, 0, .5]])
        a += Math.exp(-((x - bx) * (x - bx) + (y - by) * (y - by)) / (br * br)) * .42;
      return Math.min(1, a) * Math.pow(1 - r * r, 2);
    }
  };
  const ORBN = ['orb-blue', 'orb-red'];
  let FX_ATLAS = null, FX_MAP = null, ORB_ATLAS = null, ORB_MAP = null;
  function buildAtlases(){
    if (FX_ATLAS) return;
    const S = 128, cv = document.createElement('canvas');
    cv.width = S * 4; cv.height = S * 2;
    const g = cv.getContext('2d'), img = g.createImageData(cv.width, cv.height);
    FX_MAP = {};
    FXN.forEach((nm, i) => {
      const ox = (i % 4) * S, oy = (i >> 2) * S;
      FX_MAP[nm] = { x: ox, y: oy, width: S, height: S, mask: true };
      for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
        const x = (px + .5 - S / 2) / (S / 2 - 2), y = (py + .5 - S / 2) / (S / 2 - 2), r = Math.hypot(x, y);
        const a = r >= 1 ? 0 : clamp01(SHAPE[nm](r, x, y));
        const o = ((oy + py) * cv.width + ox + px) * 4;
        img.data[o] = img.data[o + 1] = img.data[o + 2] = 255; img.data[o + 3] = Math.round(a * 255);
      }
    });
    g.putImageData(img, 0, 0);
    FX_ATLAS = cv;

    // 角色光球表面：256×256 兩張。藍＝藍白星雲漩渦；紅＝暗紅底、黑色能量紋、熔紅裂紋
    const R = 256, oc = document.createElement('canvas');
    oc.width = R * 2; oc.height = R;
    const og = oc.getContext('2d'), oi = og.createImageData(oc.width, oc.height);
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const waves = Array.from({ length: 6 }, () => [rand() * 6 + 3, rand() * TAU, rand() * 2 - 1, rand() * 2 - 1]);
    const noise = (x, y) => { let s = 0; for (const [f, ph, dx, dy] of waves) s += Math.sin((x * dx + y * dy) * f + ph); return s / waves.length; };
    for (let side = 0; side < 2; side++) for (let py = 0; py < R; py++) for (let px = 0; px < R; px++) {
      const x = (px + .5 - R / 2) / (R / 2 - 3), y = (py + .5 - R / 2) / (R / 2 - 3), r = Math.hypot(x, y);
      const o = (py * oc.width + side * R + px) * 4;
      if (r >= 1) { oi.data[o + 3] = 0; continue; }
      const sph = Math.sqrt(1 - r * r);                         // 球面「高度」，越中間越亮
      const th = Math.atan2(y, x);
      const edge = Math.pow(1 - r, .35);                         // 邊緣柔化
      let cr, cg, cb, a;
      if (side === 0) {
        // 藍：深藍底上流動的亮藍星雲帶，中心偏白
        const sw = Math.pow(.5 + .5 * Math.sin(2 * th + 8 * r + noise(x, y) * 3), 2);
        const k = Math.pow(sph, 2.2);
        cr = lerp(25, 150, sw) + k * 120; cg = lerp(60, 205, sw) + k * 70; cb = lerp(170, 255, sw);
        a = clamp01(.35 + .65 * sph) * edge;
      } else {
        // 黑紋：扭曲的條紋；熔紅裂紋：條紋邊界
        const n = noise(x * 1.6 + 3, y * 1.6) + .3 * Math.sin(3 * th + 10 * r);
        const band = Math.sin(n * 7 + r * 6);
        const black = clamp01((band - .35) * 2.4);
        const crack = Math.exp(-Math.pow((band - .2) / .08, 2));
        const k = Math.pow(sph, 1.4);
        cr = lerp(150, 255, k); cg = lerp(15, 120, k * k); cb = lerp(10, 60, k * k * k);
        cr = lerp(cr, 18, black * .9); cg = lerp(cg, 0, black * .9); cb = lerp(cb, 4, black * .9);
        cr = Math.max(cr, 255 * crack); cg = Math.max(cg, 150 * crack); cb = Math.max(cb, 60 * crack);
        a = clamp01(.55 + .45 * sph) * edge;
      }
      oi.data[o] = Math.min(255, cr); oi.data[o + 1] = Math.min(255, cg); oi.data[o + 2] = Math.min(255, cb); oi.data[o + 3] = Math.round(a * 255);
    }
    og.putImageData(oi, 0, 0);
    ORB_ATLAS = oc;
    ORB_MAP = { 'orb-blue': { x: 0, y: 0, width: R, height: R, mask: false }, 'orb-red': { x: R, y: 0, width: R, height: R, mask: false } };
  }

  /* ================= 領域圓頂的網格（單位半球） ================= */
  const DOME = (() => {
    const P = [], N = [], Cc = [], LAT = 12, LON = 40;
    const v = (i, j) => { const ph = i / LAT * Math.PI / 2, th = j / LON * TAU; return [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)]; };
    const shade = p => { const b = .14 + .86 * Math.pow(1 - p[2], 2.4); return [b, b, b]; };   // 貼地處最亮、往上變淡
    for (let i = 0; i < LAT; i++) for (let j = 0; j < LON; j++) {
      const a = v(i, j), b = v(i, j + 1), c = v(i + 1, j + 1), d = v(i + 1, j);
      for (const p of [a, b, c, a, c, d]) { P.push(...p); N.push(...p); Cc.push(...shade(p)); }
    }
    return { positions: { value: new Float32Array(P), size: 3 }, normals: { value: new Float32Array(N), size: 3 }, colors: { value: new Float32Array(Cc), size: 3 } };
  })();
  // 單位球（黑球領域）：法向量朝外，顏色全白（由 getColor 決定）
  const SPHERE = (() => {
    const P = [], N = [], Cc = [], LAT = 18, LON = 36;
    const v = (i, j) => { const ph = -Math.PI / 2 + i / LAT * Math.PI, th = j / LON * TAU; return [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)]; };
    for (let i = 0; i < LAT; i++) for (let j = 0; j < LON; j++) {
      const a = v(i, j), b = v(i, j + 1), c = v(i + 1, j + 1), d = v(i + 1, j);
      for (const p of [a, b, c, a, c, d]) { P.push(...p); N.push(...p); Cc.push(1, 1, 1); }
    }
    return { positions: { value: new Float32Array(P), size: 3 }, normals: { value: new Float32Array(N), size: 3 }, colors: { value: new Float32Array(Cc), size: 3 } };
  })();
  // 單位開口圓柱（高 1）：底部最亮、往上淡到 0，加法混色時就是一圈往上消散的光幕
  const CYL = (() => {
    const P = [], N = [], Cc = [], SEG = 56;
    for (let j = 0; j < SEG; j++) {
      const t0 = j / SEG * TAU, t1 = (j + 1) / SEG * TAU;
      const a = [Math.cos(t0), Math.sin(t0), 0], b = [Math.cos(t1), Math.sin(t1), 0], c = [b[0], b[1], 1], d = [a[0], a[1], 1];
      for (const p of [a, b, c, a, c, d]) { P.push(...p); N.push(p[0], p[1], 0); const k = Math.pow(1 - p[2], 1); Cc.push(k, k, k); }
    }
    return { positions: { value: new Float32Array(P), size: 3 }, normals: { value: new Float32Array(N), size: 3 }, colors: { value: new Float32Array(Cc), size: 3 } };
  })();
  // 伏魔御廚子的神龕（自己設計的造型）：石階、四根柱子、兩層翹角屋頂。單位高約 1，顏色寫在頂點上
  const SHRINE = (() => {
    const P = [], N = [], Cc = [];
    const tri = (a, b, c, ca, cb, cc) => { const n = norm(cross(subv(b, a), subv(c, a))); P.push(...a, ...b, ...c); N.push(...n, ...n, ...n); Cc.push(...ca, ...cb, ...cc); };
    const quad = (a, b, c, d, k, k2 = k) => { tri(a, b, c, k, k, k2); tri(a, c, d, k, k2, k2); };
    const box = (x, y, z0, z1, hx, hy, k, k2 = k) => {
      const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [x + i * hx, y + j * hy]);
      for (let i = 0; i < 4; i++) { const u = q[i], v = q[(i + 1) % 4]; quad([...u, z0], [...v, z0], [...v, z1], [...u, z1], k, k2); }
      quad([...q[0], z1], [...q[1], z1], [...q[2], z1], [...q[3], z1], k2);
    };
    const stone = [.2, .07, .07], wood = [.42, .06, .04], lit = [1, .34, .16], tile = [.13, .03, .04], gold = [1, .62, .25];
    [[.62, .05], [.54, .1], [.46, .15]].forEach(([h, z], i) => box(0, 0, i * .05, z, h, h, stone, [.32, .1, .09]));
    box(0, 0, .15, .5, .2, .2, lit, [.5, .07, .04]);                                         // 裡面透出來的紅光
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) box(x * .34, y * .34, .15, .52, .035, .035, wood);
    const roof = (z, H, top, eave, lift) => {
      const NU = 10, NV = 6;
      for (let s = 0; s < 4; s++) {
        const ca = Math.round(Math.cos(s * Math.PI / 2)), sa = Math.round(Math.sin(s * Math.PI / 2));
        const pt = (u, v) => { const h = top + (eave - top) * v, x = u * h, y = -h; return [x * ca - y * sa, x * sa + y * ca, z + H * Math.pow(1 - v, 1.7) + lift * Math.pow(Math.abs(u), 3) * v * v]; };
        const col = v => v > .9 ? gold : mix3(tile, [.4, .05, .04], v);
        for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
          const u0 = i / NU * 2 - 1, u1 = (i + 1) / NU * 2 - 1, v0 = j / NV, v1 = (j + 1) / NV;
          quad(pt(u0, v1), pt(u1, v1), pt(u1, v0), pt(u0, v0), col(v1), col(v0));
        }
      }
    };
    roof(.5, .16, .24, .62, .1); box(0, 0, .6, .74, .2, .2, wood, lit); roof(.72, .2, .03, .42, .09); box(0, 0, .9, 1, .02, .02, gold);
    return { positions: { value: new Float32Array(P), size: 3 }, normals: { value: new Float32Array(N), size: 3 }, colors: { value: new Float32Array(Cc), size: 3 } };
  })();
  const UNIT_CIRCLE = Array.from({ length: 49 }, (_, i) => [Math.cos(i / 48 * TAU), Math.sin(i / 48 * TAU)]);

  /* ================= 粒子池 ================= */
  // mode 0：一般拋物（速度、阻力、重力）；1：繞中心旋轉吸入（漩渦）；2：被吸向 ATT（蓄力時往能量球聚集）
  // mode 3：被黑球吸入：a1–a3 是球心、a4 是球半徑、grav 是吸力；越靠近加速越快，碰到球面就被吞掉
  function mkPool(cap){
    const f = () => new Float32Array(cap);
    return { cap, cur: 0, x: f(), y: f(), z: f(), px: f(), py: f(), pz: f(), vx: f(), vy: f(), vz: f(), age: f(), life: f(),
      s0: f(), s1: f(), drag: f(), grav: f(), a1: f(), a2: f(), a3: f(), a4: f(), mode: new Uint8Array(cap), icon: new Uint8Array(cap), col: new Uint8Array(cap * 4) };
  }
  let G, S, D, Q = 1;          // G：發光點、S：火花線、D：煙塵（一般混色）
  const ATT = [0, 0, 0];
  function spawn(P, x, y, z, vx, vy, vz, life, s0, s1, c, a, drag = 0, grav = 0, mode = 0, icon = 0){
    const i = P.cur; P.cur = (P.cur + 1) % P.cap;
    P.x[i] = P.px[i] = x; P.y[i] = P.py[i] = y; P.z[i] = P.pz[i] = z;
    P.vx[i] = vx; P.vy[i] = vy; P.vz[i] = vz; P.age[i] = 0; P.life[i] = life;
    P.s0[i] = s0; P.s1[i] = s1; P.drag[i] = drag; P.grav[i] = grav; P.mode[i] = mode; P.icon[i] = icon;
    P.col[i * 4] = c[0]; P.col[i * 4 + 1] = c[1]; P.col[i * 4 + 2] = c[2]; P.col[i * 4 + 3] = a;
    return i;
  }
  function stepPool(P, dt){
    if (!(dt > 0)) return;
    for (let i = 0; i < P.cap; i++) {
      if (P.life[i] <= 0) continue;
      const ag = (P.age[i] += dt);
      if (ag >= P.life[i]) { P.life[i] = 0; continue; }
      P.px[i] = P.x[i]; P.py[i] = P.y[i]; P.pz[i] = P.z[i];
      const m = P.mode[i];
      if (m === 0) {
        const dr = Math.exp(-P.drag[i] * dt);
        P.vx[i] *= dr; P.vy[i] *= dr; P.vz[i] = P.vz[i] * dr + P.grav[i] * dt;
        P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
        if (P.z[i] < 0) { P.z[i] = 0; P.vz[i] *= -.3; P.vx[i] *= .6; P.vy[i] *= .6; }
      } else if (m === 1) {
        const k = ag / P.life[i], r = P.a3[i] * Math.pow(1 - k, 1.3), th = P.a4[i] + P.vx[i] * ag * (1 + 2.5 * k);
        P.x[i] = P.a1[i] + r * Math.cos(th); P.y[i] = P.a2[i] + r * Math.sin(th); P.z[i] = Math.max(0, P.z[i] + P.vz[i] * dt);
      } else if (m === 3) {
        const dx = P.a1[i] - P.x[i], dy = P.a2[i] - P.y[i], dz = P.a3[i] - P.z[i], d = Math.hypot(dx, dy, dz) || 1, R = P.a4[i];
        if (d < R * .98) { P.life[i] = 0; continue; }
        const acc = P.grav[i] * Math.min(6, (R / d) * (R / d)) * dt / d, dr = Math.exp(-P.drag[i] * dt);
        P.vx[i] = P.vx[i] * dr + dx * acc; P.vy[i] = P.vy[i] * dr + dy * acc; P.vz[i] = P.vz[i] * dr + dz * acc;
        P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
      } else {
        const k = ag / P.life[i], e = k * k * k;
        P.x[i] = lerp(P.a1[i], ATT[0], e); P.y[i] = lerp(P.a2[i], ATT[1], e); P.z[i] = lerp(P.a3[i], ATT[2], e);
      }
    }
  }

  /* ================= 每格的輸出批次 ================= */
  function mkBatch(cap){ return { cap, n: 0, pos: new Float32Array(cap * 3), col: new Uint8Array(cap * 4), size: new Float32Array(cap), ang: new Float32Array(cap), icon: new Uint8Array(cap) }; }
  function put(B, x, y, z, size, c, a, icon = 0, ang = 0){
    if (B.n >= B.cap || a < 1 || size <= 0) return;
    const i = B.n++, j = i * 3, k = i * 4;
    B.pos[j] = x * IKX; B.pos[j + 1] = y * IKY; B.pos[j + 2] = z;
    B.col[k] = c[0]; B.col[k + 1] = c[1]; B.col[k + 2] = c[2]; B.col[k + 3] = a > 255 ? 255 : a;
    B.size[i] = size; B.ang[i] = ang; B.icon[i] = icon;
  }
  const putP = (B, p, size, c, a, icon, ang) => put(B, p[0], p[1], p[2], size, c, a, icon, ang);
  const bdata = B => ({ length: B.n, attributes: {
    getPosition: { value: B.pos.subarray(0, B.n * 3), size: 3 },
    getColor: { value: B.col.subarray(0, B.n * 4), size: 4, normalized: true },
    getSize: { value: B.size.subarray(0, B.n), size: 1 },
    getAngle: { value: B.ang.subarray(0, B.n), size: 1 } } });
  function mkLines(cap){ return { cap, n: 0, src: new Float32Array(cap * 3), dst: new Float32Array(cap * 3), col: new Uint8Array(cap * 4), w: new Float32Array(cap) }; }
  function line(Lb, a, b, w, c, al){
    if (Lb.n >= Lb.cap || al < 1) return;
    const i = Lb.n++, j = i * 3, k = i * 4;
    Lb.src[j] = a[0] * IKX; Lb.src[j + 1] = a[1] * IKY; Lb.src[j + 2] = a[2];
    Lb.dst[j] = b[0] * IKX; Lb.dst[j + 1] = b[1] * IKY; Lb.dst[j + 2] = b[2];
    Lb.col[k] = c[0]; Lb.col[k + 1] = c[1]; Lb.col[k + 2] = c[2]; Lb.col[k + 3] = al > 255 ? 255 : al; Lb.w[i] = w;
  }
  const ldata = Lb => ({ length: Lb.n, attributes: {
    getSourcePosition: { value: Lb.src.subarray(0, Lb.n * 3), size: 3 },
    getTargetPosition: { value: Lb.dst.subarray(0, Lb.n * 3), size: 3 },
    getColor: { value: Lb.col.subarray(0, Lb.n * 4), size: 4, normalized: true },
    getWidth: { value: Lb.w.subarray(0, Lb.n), size: 1 } } });

  let SB, SG, SD, SA, LS;             // SB 空中發光貼圖、SG 貼地發光貼圖、SD 煙塵、SA 角色光暈（有最小像素）、LS 火花線
  let PB = [], PG = [], ORBS = [], DOMES = [], VP = [], VOIDM = [], VSHELL = [], CYLS = [], PK = [], SHR = [];   // PK：一般混色的黑色線（黑閃）　SHR：神龕　VP：黑球的光帶（不加圓頭，避免接縫亮點）
  // 相鄰太近（< 0.4 m）的點要丟掉：PathLayer 遇到長度 0 的線段，轉角計算會爆成一大片白
  const path = (arr, pts, w, c, a) => {
    if (!(a >= 1 && w > 0) || pts.length < 2) return;
    const out = [L(pts[0])];
    let last = pts[0];
    for (let i = 1; i < pts.length; i++) {
      const q = pts[i];
      if (Math.abs(q[0] - last[0]) + Math.abs(q[1] - last[1]) + Math.abs(q[2] - last[2]) < .4) continue;
      out.push(L(q)); last = q;
    }
    if (out.length > 1) arr.push({ path: out, w, c: [c[0], c[1], c[2], a > 255 ? 255 : a] });
  };
  // 漸細的光帶（新月形刀痕、火焰拖尾、衝刺光尾）：同一條路徑分幾層疊，
  // 每層只畫「寬度比例 ≥ 門檻」的那一段，越中間疊越多層、越寬越亮。
  // 不用一小段一小段畫，才不會在接縫的圓頭處出現一顆顆的珠子。prof(i) 回傳第 i 點的寬度比例 0–1
  function taper(arr, pts, prof, wMax, c, a, levels = 4){
    const al = a / levels * 1.7;
    if (al < 1) return;
    for (let k = 1; k <= levels; k++) {
      const th = (k - .6) / levels, w = wMax * k / levels;
      let run = [];
      for (let i = 0; i < pts.length; i++) {
        if (prof(i) >= th) run.push(pts[i]);
        else { if (run.length > 1) path(arr, run, w, c, al); run = []; }
      }
      if (run.length > 1) path(arr, run, w, c, al);
    }
  }

  /* ================= 狀態 ================= */
  let T = 0, DT = 0, frameT = -1, fx = [], reduce = false, phone = false, frameData = null;
  const acc = {};
  const rate = (key, perSec) => { const v = (acc[key] || 0) + perSec * DT * Q; const n = Math.floor(v); acc[key] = v - n; return n; };
  const ORB = { blue: null, red: null };
  const mkOrb = () => ({ appearT: -1, vanishT: -1, hist: [], lastHist: -9, jx: 0, jy: 0, jz: 0, lastHurt: -9 });
  const cuePtr = {};
  // 事件的開始時間：核心在 payload.at 帶了事件的戰鬥時間（劇本＝表定時間、自由模式＝放招當下），有就用它；
  // 舊版核心沒有 at 時，才退回從 CUES 表依序對時間（同名事件一定照順序，每個名稱各記一個指標）
  function cueTime(name, p){
    if (p && typeof p.at === 'number' && isFinite(p.at)) return p.at;
    const L = BT.CUES || [];
    for (let i = cuePtr[name] || 0; i < L.length; i++) if (L[i].name === name) { cuePtr[name] = i + 1; return L[i].t; }
    return BT.t;
  }
  const charM = side => toM(BT.chars[side].pos);
  // 黑球是不透光的實心球，但空中的發光圖層沒有深度測試，所以球後面的粒子、光帶、光球要自己判斷藏起來：
  // 從鏡頭到該點的線段如果先穿過球，就不畫
  let CAM = null, VOIDS = [];
  function camM(){
    try {
      if (typeof map === 'undefined') return null;
      // MapLibre 4 的 transform.getCameraPosition() 回傳 { lngLat, altitude(公尺) }
      const tr = map.transform, cp = tr && tr.getCameraPosition ? tr.getCameraPosition() : null;
      if (!cp) return null;
      return [(cp.lngLat.lng - O[0]) * KX, (cp.lngLat.lat - O[1]) * KY, cp.altitude];
    } catch (e) { return null; }
  }
  function occ(x, y, z){
    if (!CAM || !VOIDS.length) return false;
    for (const v of VOIDS) {
      const dx = x - CAM[0], dy = y - CAM[1], dz = z - CAM[2], Lp = Math.hypot(dx, dy, dz) || 1;
      const ox = v.c[0] - CAM[0], oy = v.c[1] - CAM[1], oz = v.c[2] - CAM[2];
      const tca = (ox * dx + oy * dy + oz * dz) / Lp;
      if (tca < 0) continue;
      const d2 = ox * ox + oy * oy + oz * oz - tca * tca, r2 = v.r * v.r;
      if (d2 > r2) continue;
      if (tca - Math.sqrt(r2 - d2) < Lp - 3) return true;   // 留 3 公尺：剛好貼在球面前側的東西（交界光弧）算看得到
    }
    return false;
  }
  // 把一條線切成「沒被擋住」的幾段分別畫
  function pathVis(arr, pts, w, c, a){
    if (!CAM || !VOIDS.length) { path(arr, pts, w, c, a); return; }
    let run = [];
    for (const q of pts) { if (occ(q[0], q[1], q[2])) { if (run.length > 1) path(arr, run, w, c, a); run = []; } else run.push(q); }
    if (run.length > 1) path(arr, run, w, c, a);
  }
  const fwd = side => { const f = BT.chars[side].facing * DEG; return [Math.sin(f), Math.cos(f), 0]; };
  const findFx = k => { for (const f of fx) if (f.k === k) return f; return null; };
  // 衝擊波的波前半徑：城市模組（fx-battle-city.js）公開了 front(age, R)／waveTime(R)，
  // 公車和柱子就是照這個時間被打到的，有的話就用它，環才會跟被炸飛的東西對齊
  const city = () => BT.city && typeof BT.city.front === 'function' && typeof BT.city.waveTime === 'function' ? BT.city : null;
  const waveFront = (age, R, dur) => { const cm = city(); return cm ? cm.front(age, R) : R * easeOut(age / dur); };
  const waveDur = (R, fallback) => { const cm = city(); return cm ? cm.waveTime(R) : fallback; };

  function reset(){
    phone = typeof isPhone === 'function' && isPhone();
    reduce = !!BT.reduce;
    Q = (phone ? .42 : 1) * (reduce ? .5 : 1);
    const capG = phone ? 1150 : 3000, capS = phone ? 600 : 1500, capD = phone ? 260 : 700;
    if (!G || G.cap !== capG) { G = mkPool(capG); S = mkPool(capS); D = mkPool(capD); }
    else for (const P of [G, S, D]) { P.life.fill(0); P.cur = 0; }
    SB = mkBatch(capG + (phone ? 260 : 520)); SG = mkBatch(320); SD = mkBatch(capD); SA = mkBatch(64); LS = mkLines(capS);
    fx = []; frameT = -1; frameData = null;
    for (const k in acc) delete acc[k];
    for (const k in cuePtr) delete cuePtr[k];
    ORB.blue = mkOrb(); ORB.red = mkOrb();
  }

  /* ================= 共用的爆發 ================= */
  function burstGlow(p, n, sp0, sp1, life, s0, s1, cols, a = 220, drag = 2.4, grav = 0, up = 0){
    n = Math.round(n * Q);
    for (let i = 0; i < n; i++) {
      const d = randDir(), s = rnd(sp0, sp1);
      spawn(G, p[0], p[1], p[2], d[0] * s, d[1] * s, d[2] * s + up, rnd(life * .6, life), s0, s1, pick(cols), a, drag, grav, 0, Math.random() < .5 ? 1 : 0);
    }
  }
  function burstSpark(p, n, sp0, sp1, life, cols, w = 2.2, drag = 2.2, grav = -160, up = 0, dir = null, spread = 1){
    n = Math.round(n * Q);
    for (let i = 0; i < n; i++) {
      let d = randDir();
      if (dir) d = norm(add(dir, mul(d, spread)));
      const s = rnd(sp0, sp1);
      spawn(S, p[0], p[1], p[2], d[0] * s, d[1] * s, d[2] * s + up, rnd(life * .5, life), w, w * .4, pick(cols), 255, drag, grav);
    }
  }
  function burstDust(p, n, R, life, c = C.dust, a = 80, s0 = 30, s1 = 110){
    n = Math.round(n * Q);
    for (let i = 0; i < n; i++) {
      const t = rnd(0, TAU), v = rnd(.4, 1) * R * 2.6;
      spawn(D, p[0] + Math.cos(t) * 10, p[1] + Math.sin(t) * 10, rnd(2, 12), Math.cos(t) * v, Math.sin(t) * v, rnd(8, 35), rnd(life * .6, life), s0, s1, c, a, 2.8, 0);
    }
  }
  function bolt(p0, dir, len, col, dur = .2, segs = 7){
    const [e1, e2] = basis(dir), pts = [p0];
    for (let i = 1; i <= segs; i++) {
      const j = i === segs ? .3 : 1, base = add(p0, mul(dir, len * i / segs));
      pts.push(add(base, add(mul(e1, rnd(-1, 1) * len * .13 * j), mul(e2, rnd(-1, 1) * len * .13 * j))));
    }
    fx.push({ k: 'bolt', t0: BT.t, dur, pts, col });
    if (Math.random() < .6) {   // 分岔
      const s = 2 + ((Math.random() * (segs - 3)) | 0), d2 = norm(add(dir, mul(randDir(), .9))), q = [pts[s]];
      for (let i = 1; i <= 4; i++) q.push(add(pts[s], add(mul(d2, len * .4 * i / 4), mul(randDir(), len * .05))));
      fx.push({ k: 'bolt', t0: BT.t, dur: dur * .8, pts: q, col, thin: true });
    }
  }
  function arcPts(a, b, bulge, side, n){
    const d = subv(b, a), len = vlen(d) || 1;
    let h = cross(d, [0, 0, 1]); h = vlen(h) < 1e-3 ? [1, 0, 0] : norm(h);
    const v = norm(subv([0, 0, 1], mul(d, d[2] / (len * len))));
    const nr = norm(add(mul(h, side), mul(v, .7)));
    const pts = [];
    for (let i = 0; i <= n; i++) { const u = i / n, s = Math.sin(Math.PI * u) * bulge * len; pts.push([a[0] + d[0] * u + nr[0] * s, a[1] + d[1] * u + nr[1] * s, a[2] + d[2] * u + nr[2] * s]); }
    return pts;
  }

  /* ================= 事件 → 特效 ================= */
  const late = t0 => BT.t - t0;
  const ON = {
    start(){ buildAtlases(); reset(); },
    end(){ fx = []; for (const P of [G, S, D]) if (P) P.life.fill(0); for (const B of [SB, SG, SD, SA]) if (B) B.n = 0; PB.length = PG.length = 0; VOIDS = []; VP = []; VOIDM = []; VSHELL = []; CYLS = []; PK = []; SHR = []; frameData = null; frameT = -1; },
    appear(p){
      const t0 = cueTime('appear', p), o = ORB[p.side];
      o.appearT = t0;
      if (late(t0) > 1.5) return;
      const c = charM(p.side), g = [c[0], c[1], 0];
      fx.push({ k: 'appear', t0, dur: 1.8, side: p.side, g });
      const red = p.side === 'red', cols = red ? [C.red, C.ember, C.redHot] : [C.blue, C.blueHot, C.white];
      // 地面往上噴的光柱粒子：像是從地底把能量抽上去聚成球
      const n = Math.round(260 * Q);
      for (let i = 0; i < n; i++) {
        const t = rnd(0, TAU), r = rnd(0, 60);
        spawn(G, g[0] + Math.cos(t) * r, g[1] + Math.sin(t) * r, rnd(0, 20), Math.cos(t) * rnd(-30, 60), Math.sin(t) * rnd(-30, 60), rnd(140, 420),
          rnd(.9, 1.8), rnd(8, 16), 2, pick(cols), 230, .9, -180, 0, 1);
      }
      burstSpark(g, 140, 150, 520, 1, cols, 2.4, 1.5, -240, 200);
      burstDust(g, 40, 160, 2.4, red ? [40, 18, 16] : C.dust, red ? 130 : 80);
      if (red) burstDust(add(g, [0, 0, 30]), 20, 50, 2.6, [25, 4, 4], 150, 40, 140);
    },
    vanish(p){
      const t0 = cueTime('vanish', p), o = ORB[p.side];
      o.vanishT = t0;
      if (late(t0) > 1.5) return;
      const c = charM(p.side), red = p.side === 'red';
      fx.push({ k: 'flashAt', t0, dur: .7, p: c, size: 360, col: red ? C.redHot : C.blueHot });
      const cols = red ? [C.red, C.ember, C.redHot, [90, 10, 8]] : [C.blue, C.blueHot, C.white, C.violet];
      burstGlow(c, 380, 40, 320, 2.4, 14, 2, cols, 240, 1.1, -10, 30);
      burstSpark(c, 120, 100, 400, 1.2, cols, 2, 1.4, -60);
    },
    barrier(p){
      const t0 = cueTime('barrier', p);
      fx.push({ k: 'barrier', t0, dur: p.dur, R: p.radius, hitT: -9, side: p.side });
    },
    slash(p){
      const t0 = cueTime('slash', p);
      if (late(t0) > 1) return;
      let a = toM(p.a);
      const b = toM(p.b), side = Math.random() < .5 ? -1 : 1, bar = findFx('barrier');
      // 被擋下的斬擊：起點往外多拉一段，刀痕才看得出是從遠處劈過來、撞在球面上
      if (p.blocked) a = add(a, mul(norm(subv(a, charM('blue'))), 160));
      let pts = arcPts(a, b, .17, side, 18), hit = null;
      if (p.blocked) {
        // 被屏障擋下：刀痕在球面上停住
        const cc = add(charM('blue'), [0, 0, 0]), R = bar ? bar.R : 70;
        for (let i = 1; i < pts.length; i++) {
          if (vlen(subv(pts[i], cc)) < R) {
            const d0 = vlen(subv(pts[i - 1], cc)), d1 = vlen(subv(pts[i], cc)), k = clamp01((d0 - R) / Math.max(1e-3, d0 - d1));
            const hp = mix3(pts[i - 1], pts[i], k);
            pts = pts.slice(0, i); pts.push(hp);
            hit = { p: hp, rel: subv(hp, cc), n: norm(subv(hp, cc)) };
            break;
          }
        }
      }
      const total = 18;
      fx.push({ k: 'slash', t0, dur: 1.1, pts, total, big: true });
      const mid = pts[Math.floor(pts.length / 2)];
      if (late(t0) < .3) {
        // 沿著刀痕噴火花
        const n = Math.round(30 * Q);
        for (let i = 0; i < n; i++) {
          const j = Math.min(pts.length - 2, (Math.random() * (pts.length - 1)) | 0), tg = norm(subv(pts[j + 1], pts[j])), s = rnd(80, 300);
          const d = norm(add(tg, mul(randDir(), .6)));
          spawn(S, pts[j][0], pts[j][1], pts[j][2], d[0] * s, d[1] * s, d[2] * s, rnd(.25, .5), 2, .6, pick([C.white, C.redHot, C.red]), 255, 2.5, -120);
        }
      }
      if (hit) {
        if (bar) bar.hitT = t0;
        // 裂紋：從擊中點往四周沿球面延伸
        const cracks = [], [e1, e2] = basis(hit.n);
        for (let i = 0; i < 6; i++) {
          const ang = i / 6 * TAU + rnd(-.3, .3), dir = add(mul(e1, Math.cos(ang)), mul(e2, Math.sin(ang)));
          const q = [hit.rel];
          let cur = hit.rel;
          for (let s = 0; s < 4; s++) { cur = add(cur, add(mul(dir, rnd(9, 17)), mul(randDir(), 5))); q.push(cur); }
          cracks.push(q);
        }
        fx.push({ k: 'ripple', t0, dur: .7, rel: hit.rel, R: bar ? bar.R : 70, cracks });
        burstSpark(hit.p, 50, 150, 420, .5, [C.white, C.blueHot, C.redHot], 2.4, 2.6, -150, 0, hit.n, .9);
      } else if (late(t0) < .3) {
        fx.push({ k: 'flashAt', t0, dur: .22, p: mid, size: vlen(subv(b, a)) * .5, col: [255, 225, 220] });
      }
    },
    fire(p){
      const t0 = cueTime('fire', p);
      fx.push({ k: 'fire', t0, dur: p.dur, a: toM(p.a), b: toM(p.b), done: false });
    },
    impact(p){
      const t0 = cueTime('impact', p);
      if (late(t0) > .8) return;
      const c = toM(p.pos);
      fx.push({ k: 'boom', t0, dur: .9, p: c, pw: p.power, col: C.ember });
      burstSpark(c, 110 * p.power, 150, 600, .7, [C.white, C.redHot, C.ember]);
      burstGlow(c, 70 * p.power, 60, 260, 1, 14, 3, [C.ember, C.redHot, C.red], 220, 2, 40);
    },
    dustExplode(p){
      const t0 = cueTime('dustExplode', p), c = toM(p.pos), R = p.radius || 500, pw = clamp01(p.power == null ? 1 : p.power) * .6 + .4;
      const burn = Math.max(2.2, p.dur || 3.2);
      if (late(t0) > burn + 3) return;
      const nt = phone ? 16 : 30, np = phone ? 34 : 72;
      const f = { k: 'dust', t0, dur: burn + 3.4, burn, c: [c[0], c[1], 0], R, pw, burst: false, seed: rnd(0, TAU), blobs: phone ? 36 : 64,
        tongues: Array.from({ length: nt }, (_, i) => ({ th: i / nt * TAU + rnd(-.12, .12), k: rnd(.78, 1.15), w: rnd(.7, 1.3), h: rnd(20, 90), ph: rnd(0, TAU) })),
        puffs: Array.from({ length: np }, () => {
          const r = Math.sqrt(Math.random()) * R * .85;
          return { th: rnd(0, TAU), r, z0: rnd(10, 60), dz: rnd(-R * .25, R * .3), t0: .25 + Math.pow(Math.random(), 1.4) * .9 + (r / R) * .25,
            life: rnd(1.8, 3), s: rnd(.16, .3), roll: rnd(.6, 1.6) * (Math.random() < .5 ? -1 : 1), rot: rnd(0, 360), spin: rnd(-25, 25) };
        }) };
      fx.push(f);
    },
    shockwave(p){
      const t0 = cueTime('shockwave', p);
      if (late(t0) > 2) return;
      const c = toM(p.pos), reach = waveDur(p.radius, .8 + .4 * p.power);
      // reach：波前擴到底的時間；之後再留一段讓環淡掉
      fx.push({ k: 'shock', t0, dur: reach + .5 + .3 * p.power, reach, p: c, R: p.radius, pw: p.power });
      if (late(t0) < .3) burstDust([c[0], c[1], 0], 12 * p.power + 4, p.radius, 1.6);   // 灰塵主要由城市模組畫
    },
    clash(p){
      const t0 = cueTime('clash', p);
      if (late(t0) > .8) return;
      const c = toM(p.pos), pw = p.power;
      fx.push({ k: 'clash', t0, dur: .8, p: c, pw });
      burstSpark(c, 170 * pw, 200, 750, .8, [C.white, C.blueHot, C.blue, C.redHot, C.red], 2.6, 2.4, -200);
      burstGlow(c, 90 * pw, 80, 380, .9, 10, 2, [C.blue, C.red, C.violet], 220, 2.6);
      for (let i = 0; i < 4; i++) bolt(c, randDir(), rnd(80, 170) * (.6 + pw * .4), i % 2 ? [255, 170, 160] : [180, 220, 255], .25);
    },
    pull(p){
      const t0 = cueTime('pull', p), c = toM(p.pos);
      fx.push({ k: 'pull', t0, dur: p.dur, c: [c[0], c[1], 0], R: p.radius });
    },
    hold(p){ const c = toM(p.pos); for (const f of fx) if (f.k === 'pull' && Math.hypot(f.c[0] - c[0], f.c[1] - c[1]) < 5) f.dur = Math.max(f.dur, p.until - f.t0); },
    // 蒼＋赫：兩顆球繞著彼此越轉越快，撞在一起變成一顆茈
    fuse(p){
      const t0 = cueTime('fuse', p), c = toM(p.pos), r = toM(p.red);
      for (const f of fx) if (f.k === 'pull' && Math.hypot(f.c[0] - c[0], f.c[1] - c[1]) < 5) f.taken = true;   // 蒼的球心交給 fuse 畫
      fx.push({ k: 'fuse', t0, dur: p.dur, c, az: Math.atan2(r[1] - c[1], r[0] - c[0]), r0: Math.hypot(r[0] - c[0], r[1] - c[1]) || 90, nextBolt: 0 });
    },
    // 合成的茈在原地膨脹，碰到的東西全部抹掉
    purple(p){
      const t0 = cueTime('purple', p), c = toM(p.pos), R = p.radius;
      if (late(t0) > 1) return;
      fx = fx.filter(f => f.k !== 'pull' || Math.hypot(f.c[0] - c[0], f.c[1] - c[1]) > R);
      fx.push({ k: 'purple', t0, dur: p.dur, c, R, nextBolt: 0 });
      burstSpark(c, 260, 400, 1300, .9, [C.white, C.violet, [190, 90, 255]], 2.8, 2.4, -60);
      burstGlow(c, 180, 300, 900, 1.3, 14, 3, [C.violet, [150, 60, 255], C.blueHot, C.redHot], 230, 2.4, 10);
    },
    push(p){
      const t0 = cueTime('push', p);
      if (late(t0) > 1) return;
      const c = toM(p.pos);
      c[2] = Math.max(c[2], 45);
      fx.push({ k: 'push', t0, dur: 1, p: c, R: p.radius, pw: p.power });
      burstGlow(c, 260 * p.power, 350, 950, 1.2, 14, 3, [C.white, C.redHot, C.red, [255, 60, 90]], 240, 2.8, -20);
      burstSpark(c, 170 * p.power, 400, 1100, .8, [C.white, C.redHot, C.red], 2.6, 2.6, -120);
    },
    // 赫：紅色能量先在指尖凝成一點，再彈射到目標（到了之後由 push 引爆）
    aka(p){
      fx.push({ k: 'aka', t0: cueTime('aka', p), dur: p.dur, b: toM(p.b), side: p.side });
    },
    // 捌：依目標調整的一刀，畫成同時落下的兩組交叉刀痕，把目標切成網格
    cleave(p){
      const t0 = cueTime('cleave', p), c = toM(p.pos), S0 = p.size || 170;
      if (late(t0) > 1) return;
      const az = rnd(0, TAU), ex = [Math.cos(az), Math.sin(az), 0], z0 = Math.max(c[2], 55), o = [c[0], c[1], z0];
      for (let g = 0; g < 2; g++) for (let i = -2; i <= 2; i++) {
        const s = g ? 1 : -1, d = [ex[0] * .72, ex[1] * .72, s * .62], n = [ex[0] * .62, ex[1] * .62, -s * .72];
        const m0 = add(o, add(mul(n, i * S0 * .3), mul(randDir(), 5))), A = add(m0, mul(d, -S0)), B = add(m0, mul(d, S0));
        A[2] = Math.max(2, A[2]); B[2] = Math.max(2, B[2]);
        fx.push({ k: 'slash', t0: t0 + (g * 5 + i + 2) * .022, dur: .95, pts: arcPts(A, B, .05, s, 14), total: 14, big: false });
      }
      fx.push({ k: 'cleaveNet', t0, dur: 1.5, c: [c[0], c[1], 0], S: S0, az });
      burstSpark(o, 130, 160, 620, .7, [C.white, C.redHot, C.red], 2.4, 2.4, -200);
    },
    // 黑閃：黑色閃電加紅邊，先往內縮一瞬間再炸開
    blackflash(p){
      const t0 = cueTime('blackflash', p), c = toM(p.pos), pw = p.power || 1;
      if (late(t0) > 1) return;
      const mk = (len, w) => { const d = randDir(); d[2] = Math.abs(d[2]) * .7 + .05; const [e1, e2] = basis(d), n = 9, pts = [c];
        for (let i = 1; i <= n; i++) pts.push(add(c, add(mul(d, len * i / n), add(mul(e1, rnd(-1, 1) * len * .1), mul(e2, rnd(-1, 1) * len * .1)))));
        return { pts, w, d: rnd(0, .12) }; };
      const arms = Array.from({ length: phone ? 9 : 16 }, (_, i) => mk(rnd(150, 420) * pw, i < 5 ? 15 : 8));
      fx.push({ k: 'kokusen', t0, dur: 1.1, p: c, pw, arms });
      burstSpark(c, 260 * pw, 260, 1100, .8, [C.white, [255, 40, 40], [200, 0, 20]], 2.8, 2.4, -160);
      burstDust(c, 26, 90, 1.6, [6, 0, 2], 220, 30, 120);
    },
    // 反轉術式：柔和的白光由下往上包住自己
    heal(p){
      fx.push({ k: 'heal', t0: cueTime('heal', p), dur: p.dur || 2, side: p.side });
    },
    charge(p){
      const t0 = cueTime('charge', p);
      fx.push({ k: 'charge', t0, dur: p.dur, nextBolt: 0 });
    },
    beam(p){
      const t0 = cueTime('beam', p);
      const b = toM(p.b);
      fx.push({ k: 'beam', t0, dur: p.dur, b, W: p.width });
      fx.push({ k: 'scorch', t0, dur: p.dur + 2.5, b, W: p.width, a0: null });
      if (late(t0) < .4) {
        const a = add(charM('blue'), mul(fwd('blue'), 30));
        burstGlow(a, 200, 150, 600, 1, 16, 3, [C.white, C.violet, C.purple], 240, 2.4);
        burstSpark(a, 140, 250, 800, .7, [C.white, C.violet, C.purple], 2.6);
      }
    },
    domain(p){
      const t0 = cueTime('domain', p), c = toM(p.pos), R = p.radius;
      // kind：dome 藍方星空圓頂、cage 紅方紅黑斬擊圓頂、void 黑球、open 開放式碎域；舊核心沒有 kind 就照 side
      const kind = p.kind || (p.side === 'blue' ? 'dome' : 'cage');
      const f = { k: 'domain', kind, side: p.side || (kind === 'dome' || kind === 'void' ? 'blue' : 'red'), t0, dur: p.dur, end: p.dur,
        c: [c[0], c[1], 0], R, curR: 0, nextSlash: t0 + .4, seed: Math.random() * TAU };
      if (kind === 'dome') {
        const n = phone ? 130 : (reduce ? 200 : 360);
        f.stars = Array.from({ length: n }, () => {
          // 半球內均勻分布（越靠外越多），稍微偏上
          const d = randDir(); d[2] = Math.abs(d[2]) * .9 + .05;
          const r = Math.cbrt(Math.random()) * .93;
          return { d: mul(norm(d), r), ph: rnd(0, TAU), w: rnd(1.5, 5), s: rnd(12, 32), c: pick([C.white, C.white, C.blueHot, [190, 170, 255], [255, 200, 240]]) };
        });
        f.neb = Array.from({ length: 7 }, () => { const d = randDir(); d[2] = Math.abs(d[2]) * .7 + .1; return { d: mul(norm(d), rnd(.25, .7)), s: rnd(.35, .6), c: pick([C.purple, [80, 120, 255], [200, 90, 220]]) }; });
      } else if (kind === 'cage') {
        // 紅方地面上的發光裂縫網
        f.cracks = [];
        for (let i = 0; i < 16; i++) {
          const ang = rnd(0, TAU), q = [[0, 0, 0]];
          let r = rnd(.02, .2), th = ang;
          while (r < .98) { r += rnd(.08, .16); th += rnd(-.25, .25); q.push([Math.cos(th) * Math.min(r, .98), Math.sin(th) * Math.min(r, .98), 0]); }
          f.cracks.push(q);
        }
      } else if (kind === 'void') {
        // 黑球浮在半空（球底離地約 25 公尺）；結束時先塌縮成一點，再閃一下，所以特效多留 0.6 秒
        f.c = [c[0], c[1], R + 25];
        f.dur = p.dur + .6;
        f.tilt = rnd(14, 24) * DEG; f.prec = rnd(0, TAU);
        f.burst = false; f.pop = false;
      } else {
        f.burst = false;
      }
      fx.push(f);
    },
    // 領域被抵銷：提早收掉（跟電腦對打用）
    domainEnd(p){ const c = toM(p.pos); for (const f of fx) if (f.k === 'domain' && Math.hypot(f.c[0] - c[0], f.c[1] - c[1]) < 5) { const u = BT.t - f.t0 + .35; if (u < f.dur) { f.dur = u + (f.kind === 'void' ? .6 : 0); f.end = u; } } },
    domainClash(p){
      const t0 = cueTime('domainClash', p);
      fx.push({ k: 'dclash', t0, dur: p.dur, p: toM(p.pos), nextBolt: 0 });
    },
    finale(p){
      const t0 = cueTime('finale', p);
      const c = toM(p.pos);
      const rays = Array.from({ length: phone ? 16 : 28 }, () => { const d = randDir(); d[2] = d[2] * .55 + .15; return { d: norm(d), len: rnd(600, 1500), w: rnd(14, 46), sp: rnd(-.08, .08) }; });
      fx.push({ k: 'finale', t0, dur: 2.8, p: c, rays });
      if (late(t0) > .6) return;
      burstGlow(c, 520, 200, 1300, 1.8, 18, 4, [C.white, C.white, C.blueHot, C.redHot, C.violet], 240, 1.6, -40);
      burstSpark(c, 600, 300, 1500, 1.2, [C.white, C.blueHot, C.redHot, C.violet], 2.8, 1.8, -120);
    }
  };
  for (const name in ON) BT.on(name, ON[name]);

  /* ================= 每種特效的畫法 ================= */
  const DRAW = {
    dust(f, age){ drawDust(f, age); },
    bolt(f, age){
      const k = age / f.dur, fl = reduce ? 1 : (.6 + .4 * Math.sin(T * 90 + f.t0 * 7));
      pathVis(PB, f.pts, f.thin ? 5 : 10, f.col, 110 * (1 - k) * fl);
      pathVis(PB, f.pts, f.thin ? 1.2 : 2.4, C.white, 255 * (1 - k) * fl);
    },
    flashAt(f, age){
      const k = age / f.dur;
      putP(SB, f.p, f.size * (.7 + .6 * k), f.col, 220 * Math.pow(1 - k, 2), FXI.soft);
      putP(SB, f.p, f.size * .35, C.white, 255 * Math.pow(1 - k, 3), FXI.core);
    },
    appear(f, age){
      const k = age / f.dur, red = f.side === 'red', col = red ? C.red : C.blue, hot = red ? C.redHot : C.blueHot;
      const top = Math.max(60, charM(f.side)[2] + 60), g = f.g;
      // 從地面竄上去的光柱
      const pk = clamp01(age / .5), pw = Math.pow(clamp01(1 - age / 1.1), 1.5);
      const pts = [[g[0], g[1], 0], [g[0], g[1], top * pk]];
      path(PB, pts, 70 * pw, col, 120 * pw);
      path(PB, pts, 22 * pw, hot, 220 * pw);
      path(PB, pts, 7 * pw, C.white, 255 * pw);
      put(SG, g[0], g[1], 1.5, 560 * easeOut(k), col, 230 * Math.pow(1 - k, 2), FXI.shock);
      put(SG, g[0], g[1], 1.5, 340 * (1 - k * .5), hot, 200 * Math.pow(1 - k, 2), FXI.soft);
      put(SB, g[0], g[1], 8, 220 * pw, C.white, 220 * pw, FXI.star, T * 40);
    },
    barrier(f, age){
      const bp = charM('blue'), open = easeOutBack(age / .35), close = clamp01((f.dur - age) / .3);
      const R = f.R * open * (.4 + .6 * close), hk = clamp01(1 - (T - f.hitT) / .25);
      const a = close * (reduce ? .8 : 1);
      putP(SB, bp, R * 2, [90, 170, 255], (60 + 170 * hk) * a, FXI.bubble, 0);
      putP(SB, bp, R * 2.3, [60, 120, 255], (12 + 90 * hk) * a, FXI.soft);
      if (age < .5) putP(SB, bp, R * 2 * (1 + age * 1.6), C.blueHot, 200 * (1 - age / .5), FXI.ring);
      // 三圈大圓慢慢轉，讓球看起來是立體的
      for (let i = 0; i < 3; i++) {
        const tilt = (25 + i * 55) * DEG, spin = T * (.6 + i * .25) + i * 2.1, pts = [];
        for (const [cx, cy] of UNIT_CIRCLE) {
          let x = cx * R, y = cy * R * Math.cos(tilt), z = cy * R * Math.sin(tilt);
          const xr = x * Math.cos(spin) - y * Math.sin(spin), yr = x * Math.sin(spin) + y * Math.cos(spin);
          pts.push([bp[0] + xr, bp[1] + yr, bp[2] + z]);
        }
        path(PB, pts, 1.4, [120, 190, 255], (45 + 150 * hk) * a);
      }
    },
    ripple(f, age){
      const k = age / f.dur, bp = charM('blue'), p = add(bp, f.rel);
      putP(SB, p, 14 + 150 * easeOut(k), C.blueHot, 255 * Math.pow(1 - k, 2), FXI.ring);
      putP(SB, p, 40 + 60 * k, C.white, 255 * Math.pow(1 - k, 3), FXI.star, f.t0 * 50);
      putP(SB, p, 120, [150, 210, 255], 160 * Math.pow(1 - k, 2), FXI.soft);
      const ca = 255 * Math.pow(1 - k, 1.5) * (reduce ? 1 : .7 + .3 * Math.sin(T * 70));
      for (const q of f.cracks) { const pts = q.map(r => add(bp, r)); path(PB, pts, 4, C.blue, ca * .5); path(PB, pts, 1.2, C.white, ca); }
    },
    slash(f, age){
      const n = f.pts.length - 1, reveal = clamp01(age / .085) * n, nf = Math.floor(reveal), frac = reveal - nf;
      const vis = f.pts.slice(0, nf + 1);
      if (nf < n) vis.push(mix3(f.pts[nf], f.pts[nf + 1], frac));
      const hid = VOIDS.length ? vis.map(q => occ(q[0], q[1], q[2])) : null;   // 黑球後面的那段不畫
      const prof = i => hid && hid[i] ? -1 : Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(i, reveal) / f.total)), .6);
      const flash = age < .1 ? 1 : Math.exp(-(age - .1) * (reduce ? 9 : 6));
      const fade = Math.pow(clamp01(1 - age / f.dur), 1.3);
      const sc = f.big ? 1 : .7;
      // 外層紅光（殘光留比較久）、中層粉白、白色核心（只在劃過的瞬間很亮）
      const glowCol = mix3(C.red, [140, 10, 20], clamp01(age / f.dur));
      taper(PB, vis, prof, 30 * sc, glowCol, 150 * fade);
      taper(PB, vis, prof, 12 * sc * (1 + flash * .4), [255, 150, 140], 230 * Math.max(flash, fade * .35));
      taper(PB, vis, prof, 5 * sc * (1 + flash * .6), C.white, 255 * flash, 3);
      if (nf < n) { const hp = mix3(f.pts[nf], f.pts[Math.min(n, nf + 1)], frac); putP(SB, hp, 60 * sc, C.white, 255, FXI.core); }
    },
    fire(f, age){
      const u = clamp01(age / f.dur), d = subv(f.b, f.a), len = vlen(d);
      const P = s => add(add(f.a, mul(d, s)), [0, 0, Math.sin(Math.PI * s) * .12 * len]);
      if (u < 1) {
        const head = P(u), pts = [];
        for (let i = 0; i <= 10; i++) pts.push(P(Math.max(0, u - .45 + .045 * i)));
        // 拖尾：越靠頭越粗越白
        taper(PB, pts, i => i / 10, 64, [255, 60, 20], 150);
        taper(PB, pts, i => i / 10, 24, [255, 200, 110], 255);
        taper(PB, pts, i => Math.max(0, i / 10 - .3), 7, C.white, 255, 2);
        const fl = 1 + .15 * Math.sin(T * 55);
        putP(SB, head, 34 * fl, C.white, 255, FXI.core);
        putP(SB, head, 100 * fl, [255, 190, 90], 240, FXI.soft);
        putP(SB, head, 230 * fl, C.ember, 150, FXI.soft);
        putP(SB, head, 170, [255, 230, 200], 190, FXI.star, T * 200);
        const n = rate('fire', 420);
        for (let i = 0; i < n; i++) {
          const q = P(Math.max(0, u - Math.random() * .25)), r = randDir();
          spawn(G, q[0], q[1], q[2], r[0] * 40, r[1] * 40, r[2] * 40 + 30, rnd(.3, .7), rnd(8, 14), 2, pick([C.ember, C.redHot, C.red]), 220, 1.5, 60, 0, 1);
        }
      } else if (!f.done) {
        f.done = true;
        fx.push({ k: 'boom', t0: f.t0 + f.dur, dur: 1, p: f.b, pw: .8, col: C.ember });
        burstGlow(f.b, 160, 80, 360, 1.1, 18, 3, [C.ember, C.redHot, C.red, C.white], 230, 2, 50);
        burstSpark(f.b, 120, 200, 650, .8, [C.white, C.redHot, C.ember]);
      }
      return u < 1 || !f.done;
    },
    boom(f, age){
      const k = age / f.dur, pw = f.pw;
      putP(SB, f.p, (50 + 150 * k) * pw, C.white, 255 * Math.pow(1 - k, 3), FXI.core);
      putP(SB, f.p, (160 + 260 * k) * pw, f.col, 210 * Math.pow(1 - k, 2), FXI.soft);
      putP(SB, f.p, 380 * pw, C.white, 255 * clamp01(1 - k * 3), FXI.star, f.t0 * 40);
      putP(SB, f.p, (60 + 380 * easeOut(k)) * pw, f.col, 160 * Math.pow(1 - k, 2), FXI.ring);
    },
    shock(f, age){
      // 貼地的環：半徑跟城市模組的波前一致（'shock' 貼圖的亮環在 0.82 倍半徑處、'ring' 在 0.86 倍）
      const k = age / f.dur, r = waveFront(age, f.R, f.reach), pw = f.pw, fade = Math.pow(1 - k, 1.4);
      put(SG, f.p[0], f.p[1], 1.5, r * 2 / .82, [200, 225, 255], 240 * pw * fade, FXI.shock);
      if (age > .08) put(SG, f.p[0], f.p[1], 1.5, waveFront(age - .08, f.R, f.reach) * 2 / .86, [255, 170, 120], 140 * pw * fade, FXI.ring);
      put(SG, f.p[0], f.p[1], 1.5, f.R * .9, [180, 200, 255], 150 * pw * clamp01(1 - k * 3), FXI.soft);
      if (f.p[2] > 20) putP(SB, f.p, r * .9, [210, 230, 255], 120 * pw * fade, FXI.ring);
    },
    clash(f, age){
      const k = age / f.dur, pw = f.pw, bp = charM('blue'), rp = charM('red');
      const db = norm(subv(bp, f.p)), dr = norm(subv(rp, f.p));
      putP(SB, f.p, 420 * pw * (1 - k * .5), C.white, 230 * clamp01(1 - k * 3), FXI.star, f.t0 * 30 + k * 20);
      putP(SB, f.p, 60 * pw, C.white, 255 * Math.pow(1 - k, 4), FXI.core);
      putP(SB, add(f.p, mul(db, 55)), 260 * pw, [60, 140, 255], 230 * Math.pow(1 - k, 2), FXI.soft);
      putP(SB, add(f.p, mul(dr, 55)), 260 * pw, [255, 40, 20], 230 * Math.pow(1 - k, 2), FXI.soft);
      putP(SB, f.p, (80 + 560 * easeOut(k)) * pw, [200, 160, 255], 220 * Math.pow(1 - k, 2), FXI.ring);
    },
    pull(f, age){
      const k = age / f.dur, env = clamp01(age / .35) * clamp01((f.dur - age) / .3), c = f.c, R = f.R;
      put(SG, c[0], c[1], 2, R * 2 * (.95 + .05 * Math.sin(T * 6)), [110, 160, 255], 200 * env, FXI.swirl, T * 160);
      put(SG, c[0], c[1], 2.5, R * 1.25, [190, 120, 255], 170 * env, FXI.swirl, -T * 95 + 40);
      put(SG, c[0], c[1], 2, R * .6, C.white, 120 * env, FXI.soft);
      // 往中心收縮的波紋
      for (let i = 0; i < 3; i++) { const s = 1 - ((age * 1.4 + i / 3) % 1); put(SG, c[0], c[1], 2, R * 2 * s, C.blueHot, 170 * env * (1 - s) * s * 4, FXI.ring); }
      const core = [c[0], c[1], 45 + 10 * Math.sin(T * 9)];
      if (!f.taken) {
      VSHELL.push({ c: core, R: (36 + 4 * Math.sin(T * 7)) * env, col: [16, 74, 235, 235] });
      putP(SB, core, 130 + 14 * Math.sin(T * 7), [40, 120, 255], 200 * env, FXI.ring);
      putP(SB, core, 330, [30, 90, 255], 150 * env, FXI.soft);
      putP(SB, core, 24 + 6 * Math.sin(T * 23), C.white, 230 * env, FXI.core);
      putP(SB, core, 220, [120, 150, 255], 170 * env, FXI.soft);
      putP(SB, core, 160 * (1 - (age * 2 % 1)), C.blueHot, 200 * env * (age * 2 % 1), FXI.ring);
      }
      if (env > .2) {
        const sp = (P, n, cols, s0, s1, al) => { for (let i = 0; i < n; i++) {
          const j = spawn(P, 0, 0, rnd(0, 220), rnd(1.2, 2.2), 0, 0, rnd(1.1, 2), s0, s1, pick(cols), al, 0, 0, 1, P === G ? 1 : 0);
          P.a1[j] = c[0]; P.a2[j] = c[1]; P.a3[j] = R * rnd(.35, 1); P.a4[j] = rnd(0, TAU); P.vz[j] = (40 - P.z[j]) / P.life[j];
          const th = P.a4[j]; P.x[j] = P.px[j] = c[0] + P.a3[j] * Math.cos(th); P.y[j] = P.py[j] = c[1] + P.a3[j] * Math.sin(th);
        } };
        sp(G, rate('pullG', 420), [[150, 200, 255], C.blueHot, [200, 160, 255], C.white], 12, 3, 230);
        sp(S, rate('pullS', 220), [C.blueHot, C.white, C.violet], 2.2, 1, 230);
        sp(D, rate('pullD', 30), [[90, 92, 105]], 40, 15, 90);
      }
      if (!reduce && Math.random() < DT * 12) bolt(core, norm(add(randDir(), [0, 0, -.3])), rnd(60, 140), [180, 200, 255], .15, 6);
    },
    fuse(f, age){
      const k = clamp01(age / f.dur), c = [f.c[0], f.c[1], f.c[2] + 30 * k], merge = clamp01((k - .72) / .28);
      const pos = (sgn, s) => { const q = clamp01(s / f.dur), th = f.az + (sgn < 0 ? 0 : Math.PI) + TAU * (s * .35 + s * s * 1.05), r = f.r0 * Math.pow(1 - q, .85) * (sgn > 0 ? Math.min(1, s / .3) : 1);
        return [c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, c[2] + sgn * Math.sin(th * .5) * r * .25]; };
      for (const [sgn, solid, col] of [[1, [20, 84, 240], C.blue], [-1, [228, 18, 24], C.red]]) {
        const p = pos(sgn, age), a = 1 - merge;
        if (a > .02) {
          VSHELL.push({ c: p, R: 34, col: [...solid, 250 * a] });
          putP(SB, p, 150, col, 170 * a, FXI.soft); putP(SB, p, 92, col, 200 * a, FXI.ring); putP(SB, p, 20, C.white, 200 * a, FXI.core);
        }
        const tr = []; for (let i = 0; i <= 14; i++) tr.push(pos(sgn, Math.max(0, age - .32 + i * .32 / 14)));
        taper(PB, tr, i => i / 14, 34, col, 220 * a, 4);
      }
      if (k > .3) {
        const g = clamp01((k - .3) / .7);
        putP(SB, c, 120 + 260 * g, [150, 60, 255], 200 * g, FXI.soft);
        putP(SB, c, 420 * (1 - (age * 2.4 % 1)), C.violet, 200 * g * (age * 2.4 % 1), FXI.ring);
      }
      if (merge > 0) { VSHELL.push({ c, R: 20 + 40 * merge, col: [104, 16, 214, 252 * merge] }); putP(SB, c, 170, C.violet, 220 * merge, FXI.ring); putP(SB, c, 360 * merge, C.white, 170 * merge, FXI.star, T * 40); }
      put(SG, c[0], c[1], 2, 620, C.purple, 190 * k, FXI.swirl, T * 200);
      for (let i = 0, n = rate('fuseIn', 340 * k + 60); i < n; i++) {
        const d = randDir(), r = rnd(180, 380), j = spawn(G, c[0] + d[0] * r, c[1] + d[1] * r, Math.max(3, c[2] + d[2] * r), 0, 0, 0, rnd(.35, .6), rnd(6, 12), 3, pick([C.violet, C.blueHot, C.redHot, C.white]), 230, 0, 0, 2, 1);
        G.a1[j] = G.x[j]; G.a2[j] = G.y[j]; G.a3[j] = G.z[j];
      }
      ATT[0] = c[0]; ATT[1] = c[1]; ATT[2] = c[2];
      if (T >= f.nextBolt) { f.nextBolt = T + (reduce ? .25 : .05); bolt(c, randDir(), rnd(80, 130 + 120 * k), pick([[200, 160, 255], [150, 190, 255], [255, 140, 130]]), .14, 7); }
    },
    purple(f, age){
      const k = age / f.dur, cm = city(), grow = cm && cm.purpleFront ? cm.purpleFront(age, f.R) : f.R * easeOut(age / 1.1), out = clamp01((f.dur - age) / .8), c = f.c, R = grow * (out < 1 ? .55 + .45 * out : 1);
      VSHELL.push({ c, R: R * .52, col: [70, 6, 160, 225 * out] }, { c, R: R * .8, col: [110, 30, 225, 120 * out] }, { c, R, col: [150, 80, 255, 70 * out] });
      putP(SB, c, R * 2 / .86, C.violet, 230 * out, FXI.ring);
      putP(SB, c, R * 1.1 / .86, [255, 210, 255], 170 * out, FXI.ring);
      putP(SB, c, R * 3, [120, 40, 255], 120 * out, FXI.soft);
      putP(SB, c, R * 2.6 * (1 - k * .4), C.white, 230 * clamp01(1 - age * 2.2), FXI.star, 30);
      put(SG, c[0], c[1], 2, R * 2 / .86, C.violet, 230 * out, FXI.ring);
      put(SG, c[0], c[1], 2, R * 2.3, C.purple, 190 * out, FXI.swirl, -T * 130);
      for (let q = 0; q < 3; q++) {   // 球面上紅藍交纏的光帶
        const ax = norm([Math.cos(q * 2.1 + 1), Math.sin(q * 2.1 + 1), .7]), [b1, b2] = basis(ax), hd = T * (3 + q * .8) + q * 2, pts = [];
        for (let i = 0; i <= 20; i++) { const th = hd - i / 20 * 2.6; pts.push(add(c, mul(add(mul(b1, Math.cos(th)), mul(b2, Math.sin(th))), R * .9))); }
        taper(PB, pts, i => Math.min(1, i / 4) * (1 - i / 20) * 1.4, 13, [C.blue, C.red, C.violet][q], 230 * out, 4);
      }
      for (let i = 0, n = rate('purpleUp', 260 * out); i < n; i++) { const th = rnd(0, TAU), r = R * Math.sqrt(Math.random());
        spawn(G, c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(2, 40), 0, 0, rnd(80, 260), rnd(.8, 1.6), rnd(6, 13), 2, pick([C.violet, [160, 80, 255], C.white]), 230, .5, 0, 0, 1); }
      if (out > .3 && T >= f.nextBolt) { f.nextBolt = T + (reduce ? .3 : .06); const d = randDir(); bolt(add(c, mul(d, R * .55)), d, rnd(60, 170), [210, 170, 255], .14, 7); }
    },
    push(f, age){
      const k = age / f.dur, pw = f.pw;
      putP(SB, f.p, f.R * 1.5 * (1 - Math.pow(1 - clamp01(k * 1.6), 4)), [255, 70, 60], 235 * Math.pow(1 - k, 2), FXI.bubble);
      putP(SB, f.p, f.R * (.4 + .8 * k), C.white, 255 * Math.pow(1 - k, 4), FXI.soft);
      putP(SB, f.p, f.R * 1.2, C.white, 255 * clamp01(1 - k * 3), FXI.star, 45);
      putP(SB, f.p, waveFront(age, f.R, .6) * 2 / .86, [255, 120, 95], 200 * Math.pow(1 - k, 2) * pw, FXI.ring);
    },
    aka(f, age){
      const k = clamp01(age / f.dur), g = clamp01(k / .62), fly = clamp01((k - .62) / .38), hand = add(add(charM(f.side), mul(norm(subv(f.b, charM(f.side))), 95)), [0, 0, 14]);
      const p = mix3(hand, f.b, fly * fly), s = 20 + 34 * g;
      putP(SB, p, s * 5, [255, 30, 30], 190 * g, FXI.soft);
      VSHELL.push({ c: p, R: s * .62, col: [225, 14, 22, 245] });
      putP(SB, p, s * 2.2, [255, 50, 40], 230 * g, FXI.ring);
      putP(SB, p, s * .5, C.white, 220 * g, FXI.core);
      putP(SB, p, s * 5 * (1 - (age * 3.2 % 1)), [255, 110, 90], 200 * g * (1 - fly), FXI.ring);
      putP(SB, p, s * 4, C.redHot, 170 * g, FXI.star, T * 60);
      if (fly > 0) taper(PB, [hand, mix3(hand, p, .5), p], i => i / 2, 26, C.red, 220, 3);
      ATT[0] = p[0]; ATT[1] = p[1]; ATT[2] = p[2];
      if (!fly) for (let i = 0, n = rate('aka', 260); i < n; i++) {
        const d = randDir(), r = rnd(70, 190), j = spawn(G, p[0] + d[0] * r, p[1] + d[1] * r, p[2] + d[2] * r, 0, 0, 0, rnd(.25, .45), rnd(6, 10), 2, pick([C.red, C.redHot, C.white]), 240, 0, 0, 2, 1);
        G.a1[j] = G.x[j]; G.a2[j] = G.y[j]; G.a3[j] = G.z[j];
      }
    },
    cleaveNet(f, age){
      const k = age / f.dur, al = 230 * Math.pow(1 - k, 1.6), S0 = f.S, ca = Math.cos(f.az + .78), sa = Math.sin(f.az + .78);
      const at = (u, v) => [f.c[0] + (u * ca - v * sa) * S0, f.c[1] + (u * sa + v * ca) * S0, 1.4], ext = easeOut(age / .16);
      for (let i = -3; i <= 3; i++) { const q = i / 3.2, h = Math.sqrt(Math.max(.05, 1 - q * q)) * ext;
        for (const pts of [[at(-h, q), at(h, q)], [at(q, -h), at(q, h)]]) { path(PG, pts, 9, [230, 25, 20], al * .5); path(PG, pts, 2.4, [255, 190, 170], al); } }
      put(SG, f.c[0], f.c[1], 2, S0 * 2.6, [255, 40, 30], 150 * (1 - k), FXI.soft);
    },
    kokusen(f, age){
      const pre = .07, k = clamp01((age - pre) / (f.dur - pre)), pw = f.pw;
      if (age < pre) { putP(SB, f.p, 300 * (1 - age / pre) + 30, [255, 30, 40], 255, FXI.ring); VSHELL.push({ c: f.p, R: 26, col: [4, 0, 2, 235] }); return; }
      const R = (34 + 46 * easeOut(k * 2)) * pw, fade = Math.pow(1 - k, 1.4);
      VSHELL.push({ c: f.p, R, col: [4, 0, 2, 235 * fade] });
      putP(SB, f.p, R * 5.4, [255, 20, 30], 235 * fade, FXI.ring);
      putP(SB, f.p, R * 9, [220, 0, 20], 170 * fade, FXI.soft);
      putP(SB, f.p, R * 11 * (1 - k * .5), C.white, 230 * clamp01(1 - k * 4), FXI.star, 20);
      for (const b of f.arms) {
        const q = clamp01((age - pre - b.d) / .09); if (q <= 0) continue;
        const n = Math.max(1, Math.ceil((b.pts.length - 1) * q)), pts = b.pts.slice(0, n + 1);
        const fl = reduce ? 1 : (.75 + .25 * Math.sin(T * 60 + b.d * 90));
        const tip = i => 1 - i / b.pts.length;   // 往末端變細
        taper(PB, pts, tip, b.w * 3, [255, 15, 30], 230 * fade * fl, 4);
        taper(PB, pts, tip, b.w * 1.7, [255, 120, 110], 200 * fade * fl, 4);
        taper(PK, pts, tip, b.w * 1.1, [3, 0, 2], 420 * Math.min(1, fade * 1.6), 4);
      }
    },
    heal(f, age){
      const k = age / f.dur, env = clamp01(age / .25) * clamp01((f.dur - age) / .5), p = charM(f.side), col = [225, 255, 236], warm = [255, 244, 205];
      for (let i = 0; i < 3; i++) {
        const u = (age * .9 + i / 3) % 1, r = 62 + 8 * Math.sin(u * 6), z = p[2] - 60 + 120 * u;
        path(PB, UNIT_CIRCLE.map(([x, y]) => [p[0] + x * r, p[1] + y * r, z]), 4, i % 2 ? warm : col, 230 * env * Math.sin(u * Math.PI));
      }
      putP(SB, p, 240, col, 130 * env, FXI.soft); putP(SB, p, 150, warm, 170 * env * (1 - k), FXI.star, T * 20);
      put(SG, p[0], p[1], 2, 260, col, 110 * env, FXI.ring);
      for (let i = 0, n = rate('heal', 150 * env); i < n; i++) { const th = rnd(0, TAU), r = rnd(20, 70);
        spawn(G, p[0] + Math.cos(th) * r, p[1] + Math.sin(th) * r, p[2] - 60, 0, 0, rnd(70, 150), rnd(.6, 1.1), rnd(5, 10), 2, pick([col, warm, C.white]), 230, .4, 0, 0, 1); }
    },
    charge(f, age){
      const k = clamp01(age / f.dur), bp = charM('blue'), fw = fwd('blue');
      const c = add(add(bp, mul(fw, 130)), [0, 0, 16]);
      ATT[0] = c[0]; ATT[1] = c[1]; ATT[2] = c[2];
      const merge = clamp01((k - .8) / .2);
      const orbit = (sgn, col, hot) => {
        const th = sgn * TAU * (age * .7 + age * age * .32), r = 120 * Math.pow(1 - k, 1.1) + 6;
        const at = s => { const t2 = sgn * TAU * (s * .7 + s * s * .32), r2 = 120 * Math.pow(1 - clamp01(s / f.dur), 1.1) + 6;
          return [c[0] + Math.cos(t2) * r2, c[1] + Math.sin(t2) * r2, c[2] + Math.sin(t2 * 1.3) * r2 * .45]; };
        const p = at(age), a = 1 - merge * .8;
        VSHELL.push({ c: p, R: 17 + 7 * k, col: sgn > 0 ? [20, 84, 240, 250 * a] : [228, 18, 24, 250 * a] });
        putP(SB, p, 14, C.white, 160 * a, FXI.core);
        putP(SB, p, 46, col, 230 * a, FXI.soft);
        putP(SB, p, 110, col, 90 * a, FXI.soft);
        const pts = []; for (let i = 0; i <= 12; i++) pts.push(at(Math.max(0, age - .4 + i * .4 / 12)));
        taper(PB, pts, i => i / 12, 14, col, 200 * a, 3);
        return th;
      };
      orbit(1, C.blue, C.blueHot); orbit(-1, C.red, C.redHot);
      const pulse = 1 + .12 * Math.sin(T * (20 + 30 * k));
      const ps = (20 + 90 * merge + 20 * k) * pulse;
      if (merge > 0) VSHELL.push({ c, R: 16 + 34 * merge, col: [112, 24, 224, 250 * merge] });
      putP(SB, c, ps * .3, C.white, 200 * (.3 + .7 * k), FXI.core);
      putP(SB, c, ps * 1.6, [160, 70, 255], 210 * (.3 + .7 * k), FXI.soft);
      putP(SB, c, ps * 3.4, [110, 40, 240], 110 * k, FXI.soft);
      putP(SB, c, ps * 4, [225, 180, 255], 150 * merge, FXI.star, T * 30);
      put(SG, bp[0], bp[1], 2, 500, C.purple, 180 * k, FXI.swirl, T * 120);
      const n = rate('chargeIn', 260 * k + 40);
      for (let i = 0; i < n; i++) {
        const d = randDir(), r = rnd(160, 340), j = spawn(G, c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r, 0, 0, 0, rnd(.5, .9), rnd(6, 12), 4,
          pick([C.violet, C.blueHot, C.redHot, C.white]), 230, 0, 0, 2, 1);
        G.a1[j] = G.x[j]; G.a2[j] = G.y[j]; G.a3[j] = G.z[j];
      }
      const ns = rate('chargeInS', 120 * k);
      for (let i = 0; i < ns; i++) {
        const d = randDir(), r = rnd(140, 300), j = spawn(S, c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r, 0, 0, 0, rnd(.35, .6), 2, 1, pick([C.violet, C.white]), 230, 0, 0, 2);
        S.a1[j] = S.x[j]; S.a2[j] = S.y[j]; S.a3[j] = S.z[j];
      }
      if (T >= f.nextBolt) { f.nextBolt = T + (reduce ? .25 : .07); bolt(c, randDir(), rnd(40, 70 + 90 * k), pick([[200, 160, 255], [180, 210, 255], [255, 170, 160]]), .14, 6); }
    },
    beam(f, age){
      const k = age / f.dur, tail = .6;
      if (age > f.dur + tail) return false;
      const a = add(charM('blue'), mul(norm(subv(f.b, charM('blue'))), 30));
      const d = subv(f.b, a), len = vlen(d), dir = norm(d);
      const ext = easeOut(age / .22), head = add(a, mul(d, ext));
      const env = age < f.dur ? (.35 + .65 * easeOut(age / .15)) : Math.pow(1 - (age - f.dur) / tail, 2);
      const slow = BT.rate < .7 ? 1.12 : 1;
      const W = f.W * env * slow * (1 + (reduce ? 0 : .07 * Math.sin(T * 47) + .05 * Math.sin(T * 13)));
      const pts = [a, head];
      path(PB, pts, W * 2.4, [120, 30, 255], 70);
      path(PB, pts, W * 1.25, [140, 40, 255], 170);
      path(PB, pts, W * .5, [170, 90, 255], 200);
      path(PB, pts, W * .13, C.white, 235);
      VSHELL.push({ c: head, R: W * .62, col: [104, 16, 214, 250 * Math.min(1, env * 1.5)] });   // 前端的紫色球
      // 繞著光束轉的兩股能量
      const [e1, e2] = basis(dir), segs = Math.max(20, Math.min(220, Math.round(len * ext / 18)));
      for (let s = 0; s < 2; s++) {
        const hp = [];
        for (let i = 0; i <= segs; i++) {
          const u = i / segs, dd = len * ext * u, th = dd / 70 - T * 9 + s * Math.PI, rr = W * .62;
          hp.push(add(add(a, mul(dir, dd)), add(mul(e1, Math.cos(th) * rr), mul(e2, Math.sin(th) * rr))));
        }
        path(PB, hp, 5, s ? C.violet : C.blueHot, 200 * env);
      }
      // 沿光束往前跑的環
      for (let i = 0; i < 5; i++) {
        const s = (age * .55 + i / 5) % 1; if (s > ext) continue;
        const ctr = add(a, mul(d, s)), rr = W * (.6 + .5 * Math.sin(s * Math.PI)), ring = [];
        for (const [cx, cy] of UNIT_CIRCLE) ring.push(add(ctr, add(mul(e1, cx * rr), mul(e2, cy * rr))));
        path(PB, ring, 5, [220, 180, 255], 200 * env * (1 - s));
      }
      // 槍口與終點
      putP(SB, a, W * 2.2, C.violet, 220 * env, FXI.star, T * 25);
      putP(SB, a, W * 4.4, C.purple, 200 * env, FXI.soft);
      putP(SB, a, W * 2.2 * (1 + (age * 3 % 1)), C.violet, 200 * env * (1 - age * 3 % 1), FXI.ring);
      if (ext > .98) {
        putP(SB, head, W * 6 * (1 + .1 * Math.sin(T * 31)), [255, 130, 90], 220 * env, FXI.soft);
        putP(SB, head, W * 1.1, C.white, 200 * env, FXI.core);
        putP(SB, head, W * 5, C.violet, 200 * env, FXI.star, -T * 20);
        put(SG, head[0], head[1], 2, W * 9, [255, 120, 70], 200 * env, FXI.soft);
        if (age < f.dur) {
          burstSpark(head, rate('beamEnd', 260) / Q, 200, 700, .8, [C.white, C.ember, C.violet], 2.6, 2, -200, 100);
          burstDust(head, rate('beamDust', 8) / Q, 160, 2, C.dust, 70);
        }
      }
      if (age < f.dur) {
        const n = rate('beamS', 650);
        for (let i = 0; i < n; i++) {
          const p = add(a, mul(d, Math.random() * ext)), r = randDir(), s = rnd(120, 380);
          spawn(S, p[0] + r[0] * W * .4, p[1] + r[1] * W * .4, p[2] + r[2] * W * .4, r[0] * s + dir[0] * 200, r[1] * s + dir[1] * 200, r[2] * s, rnd(.25, .5), 2.4, .8, pick([C.white, C.violet, [200, 150, 255]]), 255, 2, -80);
        }
        const ng = rate('beamG', 220);
        for (let i = 0; i < ng; i++) {
          const p = add(a, mul(d, Math.random() * ext)), r = randDir();
          spawn(G, p[0] + r[0] * W * .7, p[1] + r[1] * W * .7, p[2] + r[2] * W * .7, r[0] * 60, r[1] * 60, r[2] * 60, rnd(.4, .8), rnd(10, 22), 3, pick([C.violet, C.purple, C.white]), 220, 1.5, 0, 0, 0);
        }
        if (!reduce && Math.random() < DT * 25) bolt(add(a, mul(d, Math.random() * ext)), norm(add(randDir(), mul(dir, .3))), rnd(80, 200), [210, 170, 255], .12, 6);
      }
    },
    scorch(f, age){
      // 光束正下方地面的熾光（紫→橘，幾秒內淡掉）。真正的焦痕與溝槽由城市模組畫（bc-scorch、bc-scar），這裡不重複
      if (!f.a0) { const a = charM('blue'); f.a0 = [a[0], a[1], 0]; }
      const ext = easeOut(age / .22), g1 = [lerp(f.a0[0], f.b[0], ext), lerp(f.a0[1], f.b[1], ext), 0];
      const pts = [[f.a0[0], f.a0[1], .6], [g1[0], g1[1], .6]];
      const fade = Math.pow(clamp01((f.dur - age) / f.dur), .7);
      const col = mix3([210, 150, 255], [255, 120, 40], clamp01(age / 2.5));
      path(PG, pts, f.W * 1.5, col, 45 * fade);
      path(PG, pts, f.W * .35, col, 140 * fade);
      if (age < 3) {
        const n = rate('scorch', 50 * (1 - age / 3));
        for (let i = 0; i < n; i++) {
          const u = Math.random(), p = [lerp(f.a0[0], g1[0], u) + rnd(-1, 1) * f.W * .3, lerp(f.a0[1], g1[1], u) + rnd(-1, 1) * f.W * .3, 2];
          spawn(G, p[0], p[1], p[2], rnd(-8, 8), rnd(-8, 8), rnd(20, 60), rnd(.8, 1.6), rnd(6, 10), 2, pick([C.ember, C.redHot]), 200, .5, 0, 0, 1);
        }
      }
    },
    domain(f, age){
      if (f.kind === 'void') return drawVoid(f, age);
      if (f.kind === 'open') return drawOpen(f, age);
      const k = age / f.dur, open = easeOutBack(age / 1), close = clamp01((f.dur - age) / .5);
      const R = f.R * open, a = close, c = f.c, blue = f.kind === 'dome';
      f.curR = R;
      DOMES.push({ c, R, col: blue ? [70, 140, 255, 95 * a] : [255, 35, 20, 55 * a], dark: false });
      if (!blue) DOMES.push({ c, R: R * .995, col: [22, 0, 2, 165 * a], dark: true });
      const rim = blue ? C.blueHot : [255, 90, 60];
      put(SG, c[0], c[1], 2, R * 2.04, rim, 255 * a, FXI.ring);
      put(SG, c[0], c[1], 2, R * 2.1, blue ? C.blue : C.red, 120 * a, FXI.soft);
      if (age < .9) put(SG, c[0], c[1], 2, R * 2 * (1 + age), C.white, 220 * (1 - age / .9), FXI.shock);
      // 圓頂上的緯線、經線，讓形狀讀得出來
      const spin = T * .06 * (blue ? 1 : -1);
      for (const h of [.18, .45, .7, .88]) {
        const rr = Math.sqrt(1 - h * h) * R, pts = UNIT_CIRCLE.map(([x, y]) => [c[0] + x * rr, c[1] + y * rr, h * R]);
        path(PB, pts, 2.4, rim, 70 * a);
      }
      for (let m = 0; m < 10; m++) {
        const th = m / 10 * TAU + spin, pts = [];
        for (let i = 0; i <= 12; i++) { const ph = i / 12 * Math.PI / 2; pts.push([c[0] + Math.cos(th) * Math.cos(ph) * R, c[1] + Math.sin(th) * Math.cos(ph) * R, Math.sin(ph) * R]); }
        path(PB, pts, 2, rim, 45 * a);
      }
      if (blue) {
        put(SG, c[0], c[1], 2.5, R * 1.9, [120, 90, 255], 130 * a, FXI.swirl, T * 8);
        put(SG, c[0], c[1], 2.5, R * 1.1, [160, 200, 255], 110 * a, FXI.swirl, -T * 14);
        const cs = Math.cos(T * .1), sn = Math.sin(T * .1);
        for (const s of f.stars) {
          const x = s.d[0] * cs - s.d[1] * sn, y = s.d[0] * sn + s.d[1] * cs;
          const tw = reduce ? .8 : .45 + .55 * Math.max(0, Math.sin(T * s.w + s.ph));
          put(SB, c[0] + x * R, c[1] + y * R, s.d[2] * R, s.s, s.c, 255 * tw * a, FXI.core);
        }
        for (const nb of f.neb) put(SB, c[0] + nb.d[0] * R, c[1] + nb.d[1] * R, nb.d[2] * R, R * nb.s, nb.c, 85 * a, FXI.soft);
        // 偶爾劃過的流星
        if (Math.random() < DT * (reduce ? 1.5 : 5)) {
          const d = randDir(), p = add([c[0], c[1], 0], mul([d[0], d[1], Math.abs(d[2]) * .6 + .3], R * .7)), v = mul(norm([rnd(-1, 1), rnd(-1, 1), -.4]), 700);
          spawn(S, p[0], p[1], p[2], v[0], v[1], v[2], .5, 2.6, 1, C.white, 255, 0, 0);
        }
      } else {
        // 紅方：地面裂縫網＋圓頂內不停閃現的斬痕＋火星和黑煙
        const pulse = .6 + .4 * Math.sin(T * 5);
        for (const q of f.cracks) {
          const pts = q.map(p => [c[0] + p[0] * R, c[1] + p[1] * R, 1]);
          path(PG, pts, 10, C.red, 130 * a * pulse);
          path(PG, pts, 3, C.redHot, 220 * a * pulse);
        }
        if (T >= f.nextSlash && close > .5) {
          f.nextSlash = T + (reduce ? .3 : rnd(.07, .16));
          const d = randDir(), p = [c[0] + d[0] * R * .6, c[1] + d[1] * R * .6, Math.abs(d[2]) * R * .55 + 30];
          const dir = randDir(), len = rnd(90, 260), A = add(p, mul(dir, -len / 2)), B = add(p, mul(dir, len / 2));
          A[2] = Math.max(5, A[2]); B[2] = Math.max(5, B[2]);
          fx.push({ k: 'slash', t0: T, dur: .5, pts: arcPts(A, B, .2, Math.random() < .5 ? -1 : 1, 12), total: 12, big: false });
        }
        const ne = rate('redDomE', 110 * a);
        for (let i = 0; i < ne; i++) {
          const r = Math.sqrt(Math.random()) * R * .95, th = rnd(0, TAU);
          spawn(G, c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(0, 30), rnd(-10, 10), rnd(-10, 10), rnd(40, 110), rnd(1.2, 2.5), rnd(6, 11), 2, pick([C.ember, C.red, C.redHot]), 220, .4, 0, 0, 1);
        }
        const nd = rate('redDomD', 14 * a);
        for (let i = 0; i < nd; i++) {
          const r = Math.sqrt(Math.random()) * R * .85, th = rnd(0, TAU);
          spawn(D, c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(10, 60), rnd(-6, 6), rnd(-6, 6), rnd(10, 30), rnd(2.5, 4), 60, 200, [22, 2, 2], 150, .3, 0);
        }
      }
    },
    // 開放式碎域裡的細小斬痕：出現得極快（前 35% 時間刀痕從頭劃到尾），然後淡掉
    mslash(f, age){
      const k = age / f.dur, n = f.pts.length - 1;
      const head = Math.min(n, Math.ceil(n * clamp01(k / .35)));
      if (head < 1) return;
      const pts = f.pts.slice(0, head + 1), fade = k < .35 ? 1 : 1 - (k - .35) / .65;
      const hid = VOIDS.length ? pts.map(q => occ(q[0], q[1], q[2])) : null;   // 被黑球擋住的那一段不畫
      taper(PB, pts, i => hid && hid[i] ? -1 : Math.sin(Math.PI * (i + .5) / (n + 1)), f.w, f.col || C.white, 255 * fade, 2);
      pathVis(PB, pts, f.w * 3, [255, 45, 35], 40 * fade);
    },
    dclash(f, age){
      const env = clamp01(age / .4) * clamp01((f.dur - age) / .4);
      // 找出正在作用的藍方、紅方領域（各取最新的一個；自由模式可能同時有好幾個）
      let db = null, dr = null;
      for (const g of fx) if (g.k === 'domain' && g.curR > 10 && T - g.t0 <= g.end) { if (g.side === 'blue') db = g; else dr = g; }
      if (!db || !dr) return;
      const cb = db.c, rb = db.curR, isVoid = db.kind === 'void', fl = reduce ? 1 : .75 + .25 * Math.sin(T * 43);
      let u0 = [dr.c[0] - cb[0], dr.c[1] - cb[1], 0];
      u0 = vlen(u0) < 1 ? [1, 0, 0] : norm(u0);
      const curves = [];
      const pushRun = run => { if (run.length > 1) curves.push(run); };
      if (dr.kind === 'open') {
        // 碎域沒有牆：交界是「紅色範圍的圓柱面」切過藍方球面的那條線，斬痕雨就打在範圍內的那一片球面上
        const rr = dr.curR;
        for (const sgn of [1, -1]) {
          let run = [];
          for (let i = 0; i <= 72; i++) {
            const ph = i / 72 * TAU, qx = dr.c[0] + Math.cos(ph) * rr, qy = dr.c[1] + Math.sin(ph) * rr, hd = Math.hypot(qx - cb[0], qy - cb[1]);
            const z = hd < rb ? cb[2] + sgn * Math.sqrt(rb * rb - hd * hd) : -1;
            if (z >= 0) run.push([qx, qy, z]); else { pushRun(run); run = []; }
          }
          pushRun(run);
          if (cb[2] < 1) break;   // 貼地的圓頂只有上半
        }
        const n = rate('dcRain', (isVoid ? 26 : 38) * env);
        for (let i = 0; i < n; i++) {
          let p = null, d = null;
          for (let tr = 0; tr < 10 && !p; tr++) {
            d = randDir();
            if (cb[2] < 1) d[2] = Math.abs(d[2]);
            const q = add(cb, mul(d, rb));
            if (q[2] > 3 && Math.hypot(q[0] - dr.c[0], q[1] - dr.c[1]) < rr) p = q;
          }
          if (!p) break;
          const from = add(add(p, mul(d, rnd(70, 190))), mul(randDir(), 50));
          fx.push({ k: 'mslash', t0: T, dur: rnd(.14, .24), pts: arcPts(from, p, .1, Math.random() < .5 ? -1 : 1, 6), w: rnd(4, 7) });
          if (isVoid) {
            // 打在黑球上的斬擊被吞掉：火花不反彈，直接被吸進球裡
            for (let j = 0; j < 5; j++) {
              const r = randDir(), jx = spawn(S, p[0] + d[0] * 8, p[1] + d[1] * 8, p[2] + d[2] * 8, r[0] * 80 + d[0] * 60, r[1] * 80 + d[1] * 60, r[2] * 80 + d[2] * 60, .9, 2.2, .8, pick([C.redHot, C.white, C.red]), 255, .4, 1600, 3);
              S.a1[jx] = cb[0]; S.a2[jx] = cb[1]; S.a3[jx] = cb[2]; S.a4[jx] = rb;
            }
          } else {
            fx.push({ k: 'flashAt', t0: T, dur: .22, p, size: rnd(50, 110), col: [225, 185, 255] });
            for (let j = 0; j < 7; j++) {
              const r = randDir(), dd = norm(add(d, mul(r, .9))), sp = rnd(150, 420);
              spawn(S, p[0], p[1], p[2], dd[0] * sp, dd[1] * sp, dd[2] * sp, rnd(.25, .5), 2.2, .7, pick([C.white, C.blueHot, C.redHot, C.red]), 255, 2.2, -200);
            }
          }
        }
      } else {
        // 兩個球面（圓頂或黑球）：3D 的交線圓，只畫地面以上
        const cr = dr.c, rr = dr.curR, dv = subv(cr, cb), dd = vlen(dv);
        if (dd < rb + rr && dd > Math.abs(rb - rr)) {
          const u = mul(dv, 1 / dd), aa = (dd * dd + rb * rb - rr * rr) / (2 * dd), h = Math.sqrt(Math.max(0, rb * rb - aa * aa)), M = add(cb, mul(u, aa)), [e1, e2] = basis(u);
          let run = [];
          for (let i = 0; i <= 72; i++) {
            const th = i / 72 * TAU, q = add(M, add(mul(e1, Math.cos(th) * h), mul(e2, Math.sin(th) * h)));
            if (q[2] >= 0) run.push(q); else { pushRun(run); run = []; }
          }
          pushRun(run);
        }
      }
      if (isVoid) {
        // 黑球：交界不畫光弧（會蓋住黑色的球面），改成光子環外多一圈紅紫色的閃爍，表示紅色領域正在被吞
        const RS = rb * 2 / .86, fl2 = reduce ? 1 : .6 + .4 * Math.sin(T * 37);
        putP(SB, cb, RS * 1.09, [255, 70, 130], 170 * env * fl2, FXI.ring);
        putP(SB, cb, RS * 1.22, [200, 40, 90], 90 * env, FXI.ring);
        if (curves.length) return;
      }
      if (!curves.length) {
        // 兩個領域沒碰到：黑球把紅色領域靠近它那一側的紅光一路扯過來；其他組合在兩邊外緣之間打電弧
        const gap = Math.hypot(dr.c[0] - cb[0], dr.c[1] - cb[1]) - rb - dr.curR;
        if (gap <= 0) return;
        const pR = [dr.c[0] - u0[0] * dr.curR, dr.c[1] - u0[1] * dr.curR, 0];
        if (isVoid) {
          const K = 1100, nS = rate('dcPull', 150 * env), nG = rate('dcPullG', 70 * env);
          for (let i = 0; i < nS + nG; i++) {
            const g = i >= nS, P = g ? G : S, th = rnd(-.5, .5), q = [pR[0] + (-u0[1] * th * 300) + rnd(-40, 40), pR[1] + (u0[0] * th * 300) + rnd(-40, 40), rnd(10, 200)];
            const j = g ? spawn(G, q[0], q[1], q[2], rnd(-40, 40), rnd(-40, 40), rnd(0, 60), 4, rnd(6, 11), 3, pick([C.red, C.redHot, C.ember]), 230, .2, K, 3, 1)
                        : spawn(S, q[0], q[1], q[2], rnd(-40, 40), rnd(-40, 40), rnd(0, 60), 4, 2.2, .8, pick([C.redHot, C.white, C.red]), 255, .2, K * 1.3, 3);
            P.a1[j] = cb[0]; P.a2[j] = cb[1]; P.a3[j] = cb[2]; P.a4[j] = rb;
          }
        } else if (T >= f.nextBolt) {
          f.nextBolt = T + (reduce ? .4 : .12);
          const pB = [cb[0] + u0[0] * rb, cb[1] + u0[1] * rb, rnd(20, 120)];
          bolt(pB, norm(subv([pR[0], pR[1], pB[2]], pB)), gap + 40, Math.random() < .5 ? [170, 210, 255] : [255, 160, 150], .18, 9);
        }
        return;
      }
      // 交界：一道會抖動的光弧
      for (const cv of curves) {
        const pts = cv.map((q, i) => { const j = reduce ? 0 : Math.sin(i * 1.7 + T * 31) * 6 + Math.sin(i * .6 - T * 17) * 9; return add(q, mul(u0, j)); });
        pathVis(PB, pts, 70, dr.kind === 'open' ? [220, 60, 150] : C.purple, 90 * env * fl);
        pathVis(PB, pts, 22, [235, 200, 255], 190 * env * fl);
        pathVis(PB, pts, 6, C.white, 255 * env);
      }
      const rpt = () => { const cv = pick(curves); return cv[(Math.random() * cv.length) | 0]; };
      for (let i = 0; i < (phone ? 3 : 6); i++) {
        const p = rpt(), blue = i % 2 === 0;
        if (occ(p[0], p[1], p[2])) continue;
        putP(SB, p, rnd(60, 200), blue ? C.blueHot : C.redHot, 220 * env, FXI.star, rnd(0, 90));
        putP(SB, p, rnd(80, 180), blue ? C.blue : C.red, 120 * env, FXI.soft);
      }
      const n = rate('dclash', 520 * env);
      for (let i = 0; i < n; i++) {
        const p = rpt(), blue = Math.random() < .5, sgn = blue ? -1 : 1, r = randDir(), s = rnd(120, 420);
        spawn(S, p[0], p[1], p[2], u0[0] * sgn * s + r[0] * 120, u0[1] * sgn * s + r[1] * 120, r[2] * 160 + 60, rnd(.35, .7), 2.4, .8,
          blue ? pick([C.blueHot, C.white, C.blue]) : pick([C.redHot, C.white, C.red]), 255, 1.8, -200);
      }
      if (T >= f.nextBolt) {
        f.nextBolt = T + (reduce ? .3 : .06);
        for (let i = 0; i < 2; i++) {
          const p = rpt(), blue = Math.random() < .5;
          bolt(p, norm(add(mul(u0, blue ? -1 : 1), mul(randDir(), .8))), rnd(80, 220), blue ? [170, 210, 255] : [255, 160, 150], .16, 7);
        }
      }
    },
    finale(f, age){
      const k = age / f.dur, p = f.p, cap = reduce ? .55 : 1;
      putP(SB, p, 120 + 900 * easeOut(age / .35), C.white, 255 * cap * Math.pow(1 - k, 1.2), FXI.core);
      putP(SB, p, 3000 * easeOut(age / 1.4), [235, 240, 255], 230 * cap * Math.pow(1 - k, 1.6), FXI.soft);
      putP(SB, p, 2400 * easeOut(age / 1.2), C.white, 170 * cap * Math.pow(1 - k, 2), FXI.bubble);
      putP(SB, p, 1800, C.white, 255 * cap * clamp01(1 - k * 1.8), FXI.star, age * 6);
      put(SG, p[0], p[1], 2, 3400 * easeOut(age / 1.5), [230, 235, 255], 200 * cap * (1 - k), FXI.soft);
      put(SG, p[0], p[1], 2, 2800 * easeOut(age / 1.8), C.white, 220 * cap * Math.pow(1 - k, 1.5), FXI.shock);
      // 往四面八方射出的光芒
      const grow = easeOut(age / .6), ra = 230 * cap * Math.pow(1 - k, 1.4);
      for (const r of f.rays) {
        const th = r.sp * age, d = [r.d[0] * Math.cos(th) - r.d[1] * Math.sin(th), r.d[0] * Math.sin(th) + r.d[1] * Math.cos(th), r.d[2]];
        const q = [add(p, mul(d, 60)), add(p, mul(d, 60 + r.len * grow))];
        path(PB, q, r.w * 2.2, [210, 200, 255], ra * .35);
        path(PB, q, r.w * .5, C.white, ra);
      }
    }
  };

  /* ================= 粉塵爆炸（dustExplode） ================= */
  // 火焰箭點燃碎域切出來的滿天碎粒：
  //  0–0.9 秒：不規則的燃燒波前（一團團往外竄的火舌，不是正圓環）擴到 radius，沿途點亮無數小火點；
  //  同時一道貼地強衝擊環擴到 radius×1.5、空中一圈熱浪亮環、高速往外的火花線、天空打亮；
  //  0.4–3.5 秒：整片範圍升起翻滾的火焰雲（白熱 → 橘 → 暗紅），往上捲成一團，之後變黑煙慢慢散。
  //  黑球出現時，剩下的火和煙會被扯向球心、縮小、被球擋住。全部由 BATTLE.t 算出來（可以快轉、慢動作）。
  const HEAT = [[0, [90, 15, 5]], [.25, [170, 35, 10]], [.5, [255, 120, 35]], [.75, [255, 200, 100]], [1, [255, 250, 230]]];
  function heatCol(h){
    h = clamp01(h);
    for (let i = 1; i < HEAT.length; i++) if (h <= HEAT[i][0]) { const a = HEAT[i - 1], b = HEAT[i]; return mix3(a[1], b[1], (h - a[0]) / (b[0] - a[0])); }
    return HEAT[HEAT.length - 1][1];
  }
  // 燃燒波前：城市模組若有提供點燃波前（igniteFront / dustFront），就跟它對齊
  function igniteFront(age, R){
    const cm = BT.city;
    if (cm && typeof cm.igniteFront === 'function') return cm.igniteFront(age, R);
    if (cm && typeof cm.dustFront === 'function') return cm.dustFront(age, R);
    return age <= 0 ? 0 : R * Math.pow(clamp01(age / .9), .6);
  }
  function findVoid(){ let v = null; for (const g of fx) if (g.k === 'domain' && g.kind === 'void' && g.curR > 2) v = g; return v; }
  function drawDust(f, age){
    const R = f.R, c = f.c, pw = f.pw, E = f.burn;
    const rf = igniteFront(age, R), ign = clamp01(age / .9);
    const fadeFront = age < .9 ? 1 : clamp01(1 - (age - .9) / .45);
    // ---- 燃燒波前：火舌＋一團團的火 ----
    if (fadeFront > 0) {
      for (const tg of f.tongues) {
        const head = Math.min(R * 1.12, rf * tg.k), th = tg.th + Math.sin(age * 3 + tg.ph) * .05;
        if (head < 10) continue;
        const tail = Math.max(0, head - R * (.22 + .1 * tg.k)), pts = [];
        for (let i = 0; i <= 8; i++) {
          const u = i / 8, r = lerp(tail, head, u), wob = Math.sin(u * 5 + age * 9 + tg.ph) * R * .015;
          pts.push([c[0] + Math.cos(th) * r - Math.sin(th) * wob, c[1] + Math.sin(th) * r + Math.cos(th) * wob, 8 + tg.h * Math.sin(Math.PI * u * .9)]);
        }
        const prof = i => Math.pow(i / 8, .8);
        taper(PB, pts, prof, R * .07 * tg.w, [255, 110, 30], 150 * fadeFront, 2);
        taper(PB, pts, prof, R * .025 * tg.w, [255, 225, 160], 230 * fadeFront, 2);
        const hp = pts[8];
        if (!occ(hp[0], hp[1], hp[2])) putP(SB, hp, R * .14 * tg.w, heatCol(.85 - .3 * ign), 210 * fadeFront, FXI.soft);
      }
      const nb = f.blobs;
      for (let i = 0; i < nb; i++) {
        const th = i / nb * TAU + f.seed, n = 1 + .13 * Math.sin(5 * th + f.seed * 3 + age * 4) + .07 * Math.sin(11 * th - age * 7);
        const r = Math.min(R * 1.1, rf * n), q = [c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, 14 + 10 * Math.sin(th * 7 + age * 11)];
        if (r < 8 || occ(q[0], q[1], q[2])) continue;
        putP(SB, q, R * (.07 + .05 * (n - .8)), heatCol(.7 - .3 * ign), 190 * fadeFront, FXI.soft);
      }
      // 地面被照亮的燃燒圈
      put(SG, c[0], c[1], 2, rf * 2.15, [255, 120, 40], 120 * fadeFront, FXI.soft);
      // 沿途點亮的小火點
      const n = rate('dustSpark', 1100 * pw * fadeFront * (age < 1.1 ? 1 : 0));
      for (let i = 0; i < n; i++) {
        const r = Math.sqrt(Math.random()) * rf, th = rnd(0, TAU);
        spawn(G, c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(3, 150), rnd(-15, 15), rnd(-15, 15), rnd(10, 60), rnd(.5, 1.2), rnd(7, 15), 2,
          pick([C.white, [255, 220, 140], C.ember, C.redHot]), 240, .8, 10, 0, 1);
      }
    }
    // ---- 一開始：天空打亮、往外的火花線、熱浪 ----
    if (!f.burst) {
      f.burst = true;
      if (age < .4) {
        const ns = Math.round((phone ? 160 : 360) * pw * (reduce ? .5 : 1));
        for (let i = 0; i < ns; i++) {
          const th = rnd(0, TAU), sp = rnd(700, 2000), up = rnd(-.05, .35);
          spawn(S, c[0], c[1], rnd(10, 60), Math.cos(th) * sp, Math.sin(th) * sp, up * sp, rnd(.35, .75), rnd(2.2, 3.2), .8, pick([C.white, [255, 220, 150], C.ember]), 255, 1.6, -120);
        }
      }
    }
    const sky = clamp01(1 - age / .9);
    if (sky > 0) {
      putP(SB, [c[0], c[1], R * .45], R * 6 * pw, [255, 150, 70], 130 * sky * sky, FXI.soft);
      putP(SB, [c[0], c[1], 60], R * (.6 + 1.4 * ign), C.white, 230 * Math.pow(sky, 1.5), FXI.core);
    }
    // ---- 衝擊：貼地強環（跟城市模組的波前對齊）＋空中熱浪亮環 ----
    const R2 = R * 1.5, reach = waveDur(R2, 1.1), sk = clamp01(age / (reach + .5));
    if (sk < 1) {
      const fr = waveFront(age, R2, reach), fd = Math.pow(1 - sk, 1.3);
      put(SG, c[0], c[1], 2, fr * 2 / .82, [255, 220, 180], 250 * fd * pw, FXI.shock);
      put(SG, c[0], c[1], 2, waveFront(age - .1, R2, reach) * 2 / .86, [255, 120, 50], 170 * fd * pw, FXI.ring);
      putP(SB, [c[0], c[1], R * .18], fr * 2 / .86, [255, 235, 210], 70 * fd, FXI.ring);
      putP(SB, [c[0], c[1], R * .18], fr * 2.08 / .86, [255, 170, 110], 45 * fd, FXI.ring);
    }
    // ---- 火焰雲與黑煙 ----
    const vd = findVoid();
    let vs = 0, vc = null;
    if (vd) { vc = vd.c; vs = Math.pow(clamp01((T - vd.t0 - .18) / 1.6), 1.4); }
    const H = R * .85, top = [c[0], c[1], H];
    const place = (pf, k) => {
      // 從地面的起點捲向上方的雲頂，同時繞中心軸翻滾
      const e = 1 - Math.pow(1 - clamp01(k), 2), ang = pf.th + e * pf.roll;
      const rr = lerp(pf.r, pf.r * .45 + R * .08, e), z = lerp(pf.z0, H + pf.dz, e);
      let q = [c[0] + Math.cos(ang) * rr, c[1] + Math.sin(ang) * rr, z];
      if (vs > 0) q = mix3(q, vc, vs * .9);
      return q;
    };
    for (const pf of f.puffs) {
      const a0 = age - pf.t0;
      if (a0 <= 0) continue;
      const k = a0 / pf.life;
      // 煙：火熄滅前就開始冒，之後慢慢散
      const sm = clamp01((k - .35) / .4) * clamp01((E + 3.2 - age) / 2.2);
      if (sm > 0) {
        const q = place(pf, Math.min(1.25, k * .9 + .1));
        if (!occ(q[0], q[1], q[2])) put(SD, q[0], q[1], q[2] + 30, pf.s * R * (1 + .5 * clamp01(k)) * (1 - .7 * vs), [34, 24, 20], 215 * sm * (1 - vs), FXI.smoke, pf.rot + age * pf.spin);
      }
      if (k >= 1) continue;
      const q = place(pf, k);
      if (occ(q[0], q[1], q[2])) continue;
      const h = 1 - Math.pow(k, .75), sz = pf.s * R * (.45 + .8 * Math.sqrt(k)) * (1 - .75 * vs);
      putP(SB, q, sz, heatCol(h), (60 + 150 * h) * clamp01(a0 / .15) * (1 - vs * .6), FXI.soft);
      if (h > .6) putP(SB, q, sz * .35, heatCol(1), 180 * (h - .6) / .4, FXI.core);
    }
    // 火焰雲內部的大片亮光
    const glow = clamp01((age - .3) / .4) * clamp01(1 - (age - .6) / 2.6) * (1 - vs);
    if (glow > 0) {
      putP(SB, add(top, [0, 0, -R * .25]), R * 2.2, [255, 120, 40], 120 * glow, FXI.soft);
      put(SG, c[0], c[1], 2, R * 2.6, [255, 100, 30], 140 * glow, FXI.soft);
    }
    // 之後持續落下、飄起的火星
    if (age > .8 && age < E) {
      const ne = rate('dustEmber', 160 * clamp01(1 - (age - .8) / (E - .8)) * (1 - vs));
      for (let i = 0; i < ne; i++) {
        const r = Math.sqrt(Math.random()) * R * .9, th = rnd(0, TAU);
        spawn(G, c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(40, H * 1.1), rnd(-30, 30), rnd(-30, 30), rnd(-20, 50), rnd(1, 2.2), rnd(5, 9), 1.5, pick([C.ember, C.redHot, [255, 90, 30]]), 220, .6, -15, 0, 1);
      }
    }
    // 黑球把剩下的火吸進去：橘紅色的光點被扯向球心
    if (vs > 0 && age < E + 2.5) {
      const np = rate('dustPull', 200 * (1 - vs * .5));
      for (let i = 0; i < np; i++) {
        const r = Math.sqrt(Math.random()) * R * .8, th = rnd(0, TAU), q = [c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(30, H)];
        const j = spawn(G, q[0], q[1], q[2], rnd(-50, 50), rnd(-50, 50), rnd(-20, 40), 3.5, rnd(8, 15), 3, pick([C.ember, C.redHot, [255, 210, 120], [120, 40, 20]]), 230, .2, 1300, 3, 1);
        G.a1[j] = vc[0]; G.a2[j] = vc[1]; G.a3[j] = vc[2]; G.a4[j] = vd.curR;
      }
    }
  }

  /* ================= 黑球領域（void） ================= */
  // 一顆吞光的純黑實心球浮在半空：輪廓一圈極細的藍白光子環、傾斜的吸積盤一圈圈轉、
  // 四周的光點／火花／碎屑被往球心吸、碰到球面就消失；地面有往內收的環。
  // 展開：先是一個極亮的點，0.18 秒後爆成球；結束：塌縮回一點，再閃一下。
  function drawVoid(f, age){
    const E = f.end, c = f.c, R = f.R;
    let rs;
    if (age < .18) rs = 0;
    else if (age < E - .6) rs = R * easeOutBack((age - .18) / .57);
    else rs = R * Math.pow(clamp01((E - .12 - age) / .48), 1.6);
    const life = clamp01((age - .18) / .5) * (age < E - .6 ? 1 : rs / R);
    f.curR = rs;
    for (let i = VOIDS.length - 1; i >= 0; i--) if (VOIDS[i].pre && VOIDS[i].c === c) VOIDS.splice(i, 1);
    if (rs > 2) VOIDS.push({ c, r: rs });
    // 開場：一個極亮的點
    if (age < .3) { const k = age / .3; putP(SB, c, 40 + 260 * k, C.white, 255, FXI.core); putP(SB, c, 600 * k, C.blueHot, 220 * (1 - k), FXI.star, age * 90); }
    if (!f.burst && age >= .18) {
      f.burst = true;
      if (age < .6) {
        fx.push({ k: 'flashAt', t0: f.t0 + .18, dur: .5, p: c, size: R * 3.2, col: C.blueHot });
        fx.push({ k: 'shock', t0: f.t0 + .18, dur: 1.3, reach: .9, p: [c[0], c[1], 0], R: R * 3, pw: .8 });
        burstSpark(c, 260, 400, 1300, .7, [C.white, C.blueHot, C.violet], 2.6, 2.2, 0);
        burstGlow(c, 160, 250, 800, .8, 14, 3, [C.white, C.blueHot, C.blue], 230, 2.6);
      }
    }
    // 結束：塌縮成點之後閃一下
    if (!f.pop && age >= E - .12) {
      f.pop = true;
      if (age < E + .3) {
        fx.push({ k: 'flashAt', t0: f.t0 + E - .12, dur: .45, p: c, size: R * 2.6, col: C.white });
        burstSpark(c, 200, 300, 1100, .6, [C.white, C.blueHot, C.violet], 2.4, 2, 0);
        burstGlow(c, 120, 150, 600, .7, 12, 2, [C.white, C.blueHot, C.violet], 230, 2.4);
      }
    }
    if (rs < 1) return;
    // 實心黑球＋兩層半透明黑殼（輪廓外也暗一圈，像光被吃掉）
    VOIDM.push({ c, R: rs, col: [0, 0, 0, 255] });
    VSHELL.push({ c, R: rs * 1.1, col: [0, 0, 6, 120 * life] }, { c, R: rs * 1.3, col: [0, 0, 10, 55 * life] });
    // 光子環：貼著輪廓的一圈很細、很亮的藍白光（ring 貼圖的亮環在 0.86 倍半徑）
    const fl = reduce ? 1 : .9 + .1 * Math.sin(T * 23), RS = rs * 2 / .86;
    putP(SB, c, RS * 1.01, C.white, 255 * life * fl, FXI.ring);
    putP(SB, c, RS * 1.05, C.blueHot, 210 * life, FXI.ring);
    putP(SB, c, RS * 1.15, [110, 160, 255], 130 * life, FXI.ring);
    putP(SB, c, RS * 1.35, [90, 100, 255], 70 * life, FXI.ring);
    // 吸積盤：傾斜的平面，慢慢進動；靠近的那一側（朝鏡頭轉過來）比較亮
    const pr = f.prec + T * .15, ti = f.tilt;
    const n = [Math.sin(ti) * Math.sin(pr), -Math.sin(ti) * Math.cos(pr), Math.cos(ti)], e1 = [Math.cos(pr), Math.sin(pr), 0], e2 = cross(n, e1);
    const onDisk = (rho, th) => [c[0] + (e1[0] * Math.cos(th) + e2[0] * Math.sin(th)) * rho, c[1] + (e1[1] * Math.cos(th) + e2[1] * Math.sin(th)) * rho, c[2] + (e1[2] * Math.cos(th) + e2[2] * Math.sin(th)) * rho];
    const bands = phone ? 3 : 5, ARC = phone ? 24 : 36, SEG = 2;   // 一圈切細一點，亮度才會連續變化，不會看到斷面
    for (let b = 0; b < bands; b++) {
      const rho = rs * (1.2 + b * .26), om = 1.9 / (1 + b * .55), hot = 1 - b / bands;
      const colG = mix3([80, 130, 255], [150, 80, 255], b / bands), colC = mix3([235, 245, 255], [130, 170, 255], b / bands);
      for (let a = 0; a < ARC; a++) {
        const th0 = a / ARC * TAU, pts = [];
        for (let i = 0; i <= SEG; i++) pts.push(onDisk(rho, th0 + i / SEG * TAU / ARC));
        const tm = th0 + TAU / ARC / 2, v = add(mul(e1, -Math.sin(tm)), mul(e2, Math.cos(tm)));
        const mid = onDisk(rho, tm), toC = CAM ? norm(subv(CAM, mid)) : [0, 0, 1];
        const dop = 1 + .75 * (v[0] * toC[0] + v[1] * toC[1] + v[2] * toC[2]);
        const streak = .15 + .85 * Math.pow(.5 + .5 * Math.sin(3 * tm + b * 1.7 - om * T * 3), 1.5);
        const al = life * dop * streak;
        pathVis(VP, pts, rho * .13, colG, 60 * al);
        pathVis(VP, pts, rho * (.01 + .012 * hot), colC, (90 + 90 * hot) * al);
      }
    }
    // 貼著球面高速繞的光帶（三條不同傾角的短弧，像被扯長的光）
    for (let i = 0; i < 3; i++) {
      const ax = norm([Math.cos(f.seed + i * 2.1), Math.sin(f.seed + i * 2.1), .5 + i * .4]), [b1, b2] = basis(ax), head = T * (2.6 + i * .7) + i * 2, pts = [], NS = 16;
      for (let s = 0; s <= NS; s++) { const th = head - s / NS * 1.9; pts.push(add(c, mul(add(mul(b1, Math.cos(th)), mul(b2, Math.sin(th))), rs * 1.06))); }
      const vis = pts.map(q => !occ(q[0], q[1], q[2]));
      taper(VP, pts, s => vis[s] ? Math.min(1, s / 5) * (1 - s / NS) * 1.5 : -1, rs * .035, i === 1 ? C.violet : C.blueHot, 230 * life, 5);
    }
    // 地面：往內收的環＋往內轉的漩渦
    for (let j = 0; j < 3; j++) {
      const ph = (age * .85 + j / 3) % 1, rad = lerp(R * 3.4, R * .9, ph * ph);
      put(SG, c[0], c[1], 2, rad * 2 / .86, [130, 170, 255], 190 * Math.sin(Math.PI * ph) * life, FXI.ring);
    }
    put(SG, c[0], c[1], 2, R * 4.2, [70, 90, 230], 55 * life, FXI.swirl, -T * 45);
    put(SG, c[0], c[1], 2, R * 2.2, [140, 120, 255], 60 * life, FXI.swirl, -T * 80);
    // 被吸進去的東西：盤面上的光點（螺旋落入）、四周的火花線、地上被拔起的碎屑
    const K = 1100;
    const ng = rate('voidG', 240 * life);
    for (let i = 0; i < ng; i++) {
      const rho = rs * rnd(2, 3.6), th = rnd(0, TAU), p = onDisk(rho, th), vt = add(mul(e1, -Math.sin(th)), mul(e2, Math.cos(th)));
      const sp = Math.sqrt(K * rs * rs / rho) * rnd(.6, .85), j = spawn(G, p[0], p[1], p[2] + rnd(-12, 12), vt[0] * sp, vt[1] * sp, vt[2] * sp, 4, rnd(7, 13), 4,
        pick([C.white, C.blueHot, C.blueHot, C.violet, [120, 150, 255]]), 230, .25, K, 3, 1);
      G.a1[j] = c[0]; G.a2[j] = c[1]; G.a3[j] = c[2]; G.a4[j] = rs;
    }
    const ns = rate('voidS', 90 * life);
    for (let i = 0; i < ns; i++) {
      const d = randDir(), p = add(c, mul(d, rs * rnd(2.6, 4.5))), t = norm(cross(d, [0, 0, 1])), sp = rnd(40, 140);
      const j = spawn(S, p[0], p[1], Math.max(4, p[2]), t[0] * sp, t[1] * sp, t[2] * sp, 3, 2.4, 1, pick([C.white, C.blueHot, C.violet]), 255, .2, K * 1.4, 3);
      S.a1[j] = c[0]; S.a2[j] = c[1]; S.a3[j] = c[2]; S.a4[j] = rs;
    }
    const nd = rate('voidD', 22 * life);
    for (let i = 0; i < nd; i++) {
      const th = rnd(0, TAU), r = R * rnd(1.2, 3), sp = rnd(30, 80);
      const j = spawn(D, c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(2, 25), -Math.sin(th) * sp, Math.cos(th) * sp, rnd(30, 90), 4, rnd(14, 26), 6, [18, 16, 24], 210, .2, K * .7, 3);
      D.a1[j] = c[0]; D.a2[j] = c[1]; D.a3[j] = c[2]; D.a4[j] = rs;
    }
  }

  /* ================= 開放式碎域（open） ================= */
  // 沒有圓頂牆：地上一個半徑 R 的紅黑幾何紋路圈（原創：外雙環＋刻度、{7/3} 七角星、內環、七道風車狀切線、中心三角），
  // 範圍內空中不停冒出大量細小白色斬痕，外圈有一道往上消散的紅色光幕，紅光碎粒往外噴。
  function drawOpen(f, age){
    const R0 = f.R, c = f.c, E = f.end;
    const rev = easeOut(age / .9), a = clamp01((E - age) / .6) * clamp01(age / .12), R = R0 * rev;
    f.curR = R;
    const pulse = reduce ? .9 : .78 + .22 * Math.sin(T * 6);
    if (age < 1) put(SG, c[0], c[1], 2, R0 * 2 * (.2 + easeOut(age / .55) * .9) / .86, [255, 210, 200], 240 * (1 - age), FXI.ring);
    if (!f.burst) {
      f.burst = true;
      if (age < .4) {
        burstSpark([c[0], c[1], 15], 220, 300, 950, .8, [C.white, C.redHot, C.red], 2.4, 2.2, -120, 80);
        fx.push({ k: 'flashAt', t0: f.t0, dur: .5, p: [c[0], c[1], 40], size: R0 * 1.4, col: [255, 90, 70] });
      }
    }
    if (a <= 0) return;
    // 暗底（壓暗地面，紅紋才是紅黑色）、外圈往上消散的紅色光幕
    DOMES.push({ c: [c[0], c[1], 1.5], R, sz: 1, col: [14, 0, 2, 150 * a], dark: true });
    CYLS.push({ c: [c[0], c[1], 0], R, H: 80 + 25 * Math.sin(T * 3.1), col: [255, 40, 25, 150 * a * pulse] });
    // 中央的神龕：從地面升起，領域結束時沉回去
    { const H = R0 * .3, up = easeOut((age - .25) / 1.1) * clamp01((E - age) / .7);
      if (up > .01) { SHR.push({ c: [c[0], c[1], -H * (1 - up)], s: H, a: f.seed });
        put(SG, c[0], c[1], 3, H * 2.6, [255, 60, 25], 200 * a * pulse, FXI.soft);
        putP(SB, [c[0], c[1], H * .34 * up], H * 1.1, [255, 70, 30], 150 * a * pulse, FXI.soft); } }
    // 地面光：氣場、外圈界線光、慢轉的紅色漩渦
    put(SG, c[0], c[1], 2, R * 2.35, [255, 30, 20], 75 * a, FXI.soft);
    put(SG, c[0], c[1], 2, R * 2 / .86, [255, 130, 100], 240 * a * pulse, FXI.ring);
    put(SG, c[0], c[1], 2, R * 2.06 / .86, [255, 40, 30], 150 * a, FXI.ring);
    put(SG, c[0], c[1], 2, R * 1.8, [200, 20, 10], 70 * a, FXI.swirl, T * 22);
    // 紋路
    const z = 1, r1 = T * .12 + f.seed, r2 = -T * .2 + f.seed, gw = R0 / 40;
    const glow = (pts, w, al) => path(PG, pts, w, [220, 20, 15], al * a);
    const core = (pts, w, al) => path(PG, pts, w, [255, 120, 90], al * a * pulse);
    const circ = (rr, ph = 0) => UNIT_CIRCLE.map(([x, y]) => [c[0] + (x * Math.cos(ph) - y * Math.sin(ph)) * rr, c[1] + (x * Math.sin(ph) + y * Math.cos(ph)) * rr, z]);
    const P = (rr, th) => [c[0] + Math.cos(th) * rr, c[1] + Math.sin(th) * rr, z];
    for (const [rr, w, al] of [[1, 1, 230], [.94, .6, 170], [.4, .7, 200], [.11, .6, 200]]) { const pts = circ(R * rr); glow(pts, gw * 3.2 * w, 90); core(pts, gw * .7 * w, al); }
    const nt = phone ? 24 : 40;
    for (let i = 0; i < nt; i++) { const th = r1 + i / nt * TAU, long = i % 4 === 0; core([P(R * .935, th), P(R * (long ? .83 : .88), th)], gw * (long ? .6 : .4), long ? 220 : 150); }
    const hep = [];
    for (let i = 0; i <= 7; i++) hep.push(P(R * .86, r2 + i * 3 * TAU / 7));
    glow(hep, gw * 2.6, 80); core(hep, gw * .6, 220);
    for (let i = 0; i < 7; i++) { const th = r1 * 1.5 + i * TAU / 7, q = [P(R * .4, th), P(R * .63, th + .45), P(R * .86, th + .7)]; glow(q, gw * 2, 60); core(q, gw * .45, 190); }
    const tri = [0, 1, 2, 3].map(i => P(R * .22, -r2 * 2 + i * TAU / 3));
    core(tri, gw * .5, 210);
    if (age < .5) return;
    // 斬痕雨：很密、很快的細小白色刀痕
    const fade = clamp01((E - age) / .8);
    const nsl = rate('openSlash', (phone ? 110 : 150) * fade);
    for (let i = 0; i < nsl; i++) {
      const rr = Math.sqrt(Math.random()) * R * .95, th = rnd(0, TAU), m = [c[0] + Math.cos(th) * rr, c[1] + Math.sin(th) * rr, 6 + Math.pow(Math.random(), 1.6) * 210];
      const d = norm([rnd(-1, 1), rnd(-1, 1), rnd(-.8, .8)]), len = rnd(22, 85), A = add(m, mul(d, -len / 2)), B = add(m, mul(d, len / 2));
      A[2] = Math.max(2, A[2]); B[2] = Math.max(2, B[2]);
      fx.push({ k: 'mslash', t0: T, dur: rnd(.14, .26), pts: arcPts(A, B, .12, Math.random() < .5 ? -1 : 1, 6), w: rnd(3.5, 7) });
    }
    if (Math.random() < DT * 4 * fade) {   // 偶爾一道比較長的
      const rr = Math.sqrt(Math.random()) * R * .8, th = rnd(0, TAU), m = [c[0] + Math.cos(th) * rr, c[1] + Math.sin(th) * rr, rnd(20, 160)];
      const d = norm([rnd(-1, 1), rnd(-1, 1), rnd(-.5, .5)]), len = rnd(160, 320), A = add(m, mul(d, -len / 2)), B = add(m, mul(d, len / 2));
      A[2] = Math.max(3, A[2]); B[2] = Math.max(3, B[2]);
      fx.push({ k: 'mslash', t0: T, dur: .32, pts: arcPts(A, B, .15, Math.random() < .5 ? -1 : 1, 10), w: 9 });
    }
    // 往外噴的細碎紅光
    const ng = rate('openOut', 190 * fade);
    for (let i = 0; i < ng; i++) {
      const th = rnd(0, TAU), rr = R * rnd(.15, 1), sp = rnd(90, 280);
      spawn(G, c[0] + Math.cos(th) * rr, c[1] + Math.sin(th) * rr, rnd(2, 40), Math.cos(th) * sp, Math.sin(th) * sp, rnd(20, 90), rnd(.7, 1.4), rnd(5, 9), 1, pick([C.red, C.redHot, [255, 40, 30], C.ember]), 230, .8, -30, 0, 1);
    }
    const ns = rate('openEdge', 70 * fade);
    for (let i = 0; i < ns; i++) {
      const th = rnd(0, TAU), rr = R * rnd(.9, 1.02), sp = rnd(280, 700);
      spawn(S, c[0] + Math.cos(th) * rr, c[1] + Math.sin(th) * rr, rnd(2, 30), Math.cos(th) * sp, Math.sin(th) * sp, rnd(50, 220), rnd(.3, .6), 2.2, .7, pick([C.red, C.redHot, C.white]), 255, 2, -250);
    }
    const nd = rate('openD', 10 * fade);
    for (let i = 0; i < nd; i++) {
      const r = Math.sqrt(Math.random()) * R * .9, th = rnd(0, TAU);
      spawn(D, c[0] + Math.cos(th) * r, c[1] + Math.sin(th) * r, rnd(5, 40), rnd(-6, 6), rnd(-6, 6), rnd(10, 30), rnd(2.5, 4), 60, 200, [26, 2, 3], 130, .3, 0);
    }
  }

  /* ================= 角色光球 ================= */
  function drawOrb(side){
    const c = BT.chars[side], o = ORB[side];
    if (!o || (c.alpha <= .005 && !c.visible)) { if (o) o.hist.length = 0; return; }
    const red = side === 'red', col = red ? C.red : C.blue, hot = red ? C.redHot : C.blueHot;
    let p = toM(c.pos);
    const pose = c.pose, al = c.alpha;
    if (VOIDS.length && occ(p[0], p[1], p[2])) return;   // 躲在黑球後面
    // 現身：前 0.7 秒從地面爆出、由小變大聚成球；消失：膨脹後碎掉（粒子在 vanish 事件裡噴）
    const ap = o.appearT >= 0 ? clamp01((T - o.appearT) / .7) : 1;
    let scale = .25 + .75 * easeOutBack(ap);
    if (!c.visible && o.vanishT >= 0) scale *= 1 + (1 - al) * .6;
    // 能量強度
    let e = 1;
    if (pose === 'charge') e = 1.3 + .12 * Math.sin(T * 17);
    else if (pose === 'domain') e = 1.25 + .08 * Math.sin(T * 4);
    else if (pose === 'attack') e = 1.25;
    else if (pose === 'dash') e = 1.12;
    const hurt = pose === 'hurt';
    let fl = 1;
    if (hurt) {
      if (!reduce) { o.jx = rnd(-6, 6); o.jy = rnd(-6, 6); o.jz = rnd(-6, 6); fl = Math.sin(T * 70) > 0 ? 1 : .35; p = add(p, [o.jx, o.jy, o.jz]); }
      else fl = .75;
    }
    const DI = (red ? 66 : 62) * scale * (pose === 'charge' ? 1.15 + .08 * Math.sin(T * 17) : 1) * (pose === 'domain' ? 1.12 : 1);
    const A = al * fl;
    // 殘影與光尾（依最近的位置紀錄）
    if (T - o.lastHist >= .03) { o.hist.unshift([p[0], p[1], p[2], T]); o.lastHist = T; if (o.hist.length > 14) o.hist.length = 14; }
    while (o.hist.length && T - o.hist[o.hist.length - 1][3] > .5) o.hist.pop();
    if (o.hist.length && o.hist[0][3] > T) o.hist.length = 0;   // 時間被往回跳
    const fast = pose === 'dash' || c.speed > 55;
    if (fast && o.hist.length > 2) {
      const tr = [p, ...o.hist.map(h => [h[0], h[1], h[2]])];
      const prof = i => 1 - i / (tr.length - 1);
      taper(PB, tr, prof, DI * .6, col, 55 * A, 2);
      taper(PB, tr, prof, DI * .16, hot, 110 * A, 2);
      for (let i = 2; i < o.hist.length; i += 3) {
        const h = o.hist[i], q = 1 - (T - h[3]) / .5;
        ORBS.push({ p: L(h), icon: red ? 'orb-red' : 'orb-blue', s: DI * (.9 - .3 * (1 - q)), a: 90 * q * A, ang: T * 40 });
      }
      const n = rate('dash' + side, 160);
      for (let i = 0; i < n; i++) {
        const r = randDir();
        spawn(S, p[0] + r[0] * DI * .5, p[1] + r[1] * DI * .5, p[2] + r[2] * DI * .5, -c.vel[0] * .4 + r[0] * 40, -c.vel[1] * .4 + r[1] * 40, -c.vel[2] * .4 + r[2] * 40, rnd(.2, .4), 2, .6, pick([hot, col, C.white]), 230, 1, 0);
      }
    }
    // 多層光暈
    put(SA, p[0], p[1], p[2], DI * 8 * e, col, 120 * A, FXI.soft);
    put(SA, p[0], p[1], p[2], DI * 3.8 * e, col, 140 * A, FXI.soft);
    put(SA, p[0], p[1], p[2], DI * 2.1 * e, hot, 95 * A, FXI.soft);
    put(SA, p[0], p[1], p[2], DI * 3.2 * e, C.white, (pose === 'charge' ? 110 : 70) * A, FXI.star, red ? 45 + T * 8 : T * 5);
    if (hurt && !reduce) put(SA, p[0], p[1], p[2], DI * 4, C.white, 200 * (fl > .5 ? 1 : 0) * al, FXI.soft);
    // 球體本身（一般混色，紅方的黑紋才看得到），表面慢慢轉
    ORBS.push({ p: L(p), icon: red ? 'orb-red' : 'orb-blue', s: DI, a: 255 * A, ang: T * (red ? -70 : 35) });
    put(SB, p[0], p[1], p[2], DI * .3 * e, C.white, (red ? 170 : 210) * A, FXI.core);
    put(SB, p[0], p[1], p[2], DI * 1.05, hot, 60 * A, FXI.ring);
    // 地面映光
    put(SG, p[0], p[1], 1.5, (380 + 120 * e) * scale, col, 120 * A * clamp01(1 - p[2] / 400), FXI.soft);
    if (pose === 'domain') put(SG, p[0], p[1], 2, 900, col, 120 * A, FXI.swirl, T * (red ? -30 : 30));
    // 繞球的光環／能量帶
    if (!red) {
      // 藍：三條傾斜的軌道環，各有一顆小光點在跑（「空間」的意象）
      for (let i = 0; i < 3; i++) {
        const tilt = (58 + i * 38) * DEG, spin = T * (.7 + i * .35) + i * 2.1, R = DI * (.8 + i * .17) * (pose === 'domain' ? 1.5 : 1), pts = [];
        const rot = (cx, cy) => { const x = cx * R, y = cy * R * Math.cos(tilt), z = cy * R * Math.sin(tilt);
          return [p[0] + x * Math.cos(spin) - y * Math.sin(spin), p[1] + x * Math.sin(spin) + y * Math.cos(spin), p[2] + z]; };
        for (const [cx, cy] of UNIT_CIRCLE) pts.push(rot(cx, cy));
        path(PB, pts, 9 * scale, C.blue, 55 * A);
        path(PB, pts, 2.6 * scale, [170, 220, 255], 210 * A);
        const ph = T * (2.2 + i * .7) + i, sat = rot(Math.cos(ph), Math.sin(ph));
        put(SB, sat[0], sat[1], sat[2], 16 * scale, C.white, 255 * A, FXI.core);
        put(SB, sat[0], sat[1], sat[2], 34 * scale, C.blueHot, 120 * A, FXI.soft);
      }
      const n = rate('blueMote', 60);
      for (let i = 0; i < n; i++) {
        const th = rnd(0, TAU), r = DI * rnd(.6, 1.3), j = spawn(G, 0, 0, p[2] + rnd(-DI * .4, DI * .4), rnd(1.5, 3), 0, 0, rnd(1, 1.8), rnd(6, 10), 2, pick([C.blueHot, C.white, C.blue]), 220, 0, 0, 1, 1);
        G.a1[j] = p[0]; G.a2[j] = p[1]; G.a3[j] = r; G.a4[j] = th; G.vz[j] = rnd(10, 40);
        G.x[j] = G.px[j] = p[0] + Math.cos(th) * r; G.y[j] = G.py[j] = p[1] + Math.sin(th) * r;
      }
    } else {
      // 紅：繞球高速旋轉的刃狀能量帶（短弧），外圍噴火星、冒黑煙
      for (let i = 0; i < 5; i++) {
        const R = DI * (.85 + (i % 2) * .25) * (pose === 'domain' ? 1.4 : 1), tilt = (i * 37 % 90 - 45) * DEG, base = T * (5 + i * .9) * (i % 2 ? -1 : 1) + i * 1.3, pts = [];
        for (let s = 0; s <= 6; s++) {
          const th = base + s * .1, x = Math.cos(th) * R, y = Math.sin(th) * R;
          pts.push([p[0] + x, p[1] + y * Math.cos(tilt), p[2] + y * Math.sin(tilt)]);
        }
        for (let s = 0; s < 6; s++) PB.push({ path: [L(pts[s]), L(pts[s + 1])], w: (1 + s * 1.1) * scale, c: [255, 120 + s * 20, 70 + s * 20, (90 + s * 25) * A] });
      }
      const n = rate('redEmber', 90);
      for (let i = 0; i < n; i++) {
        const r = randDir();
        spawn(G, p[0] + r[0] * DI * .5, p[1] + r[1] * DI * .5, p[2] + r[2] * DI * .5, r[0] * 30, r[1] * 30, rnd(30, 80), rnd(.6, 1.3), rnd(5, 10), 1.5, pick([C.ember, C.redHot, C.red]), 230, .8, 20, 0, 1);
      }
      const nd = rate('redSmoke', 12);
      for (let i = 0; i < nd; i++) spawn(D, p[0] + rnd(-15, 15), p[1] + rnd(-15, 15), p[2] + rnd(-10, 10), rnd(-8, 8), rnd(-8, 8), rnd(15, 35), rnd(1.4, 2.2), DI * .7, DI * 2, [24, 3, 3], 140, .6, 0);
    }
    if (pose === 'charge') {
      ATT[0] = p[0]; ATT[1] = p[1]; ATT[2] = p[2];
      if (!findFx('charge')) {
        const n = rate('selfCharge', 120);
        for (let i = 0; i < n; i++) {
          const d = randDir(), r = rnd(120, 260), j = spawn(G, p[0] + d[0] * r, p[1] + d[1] * r, p[2] + d[2] * r, 0, 0, 0, rnd(.5, .8), rnd(6, 10), 3, pick([hot, C.white, C.violet]), 230, 0, 0, 2, 1);
          G.a1[j] = G.x[j]; G.a2[j] = G.y[j]; G.a3[j] = G.z[j];
        }
      }
    }
  }

  /* ================= 每格更新 ================= */
  let dtLast = .016;
  function update(){
    if (!BT.running || !G) { frameData = null; return; }
    if (BT.t === frameT && frameData) return;
    let dt = BT.t - frameT;
    if (frameT < 0 || !(dt > 0) || dt > .25) dt = Math.max(0, Math.min(.05, BT.dt || 0));
    frameT = BT.t; T = BT.t; DT = dt; if (dt > 0) dtLast = dt;
    SB.n = SG.n = SD.n = SA.n = LS.n = 0; PB = []; PG = []; ORBS = []; DOMES = []; VP = []; VOIDM = []; VSHELL = []; CYLS = []; VOIDS = []; PK = []; SHR = [];
    CAM = camM();
    // 先用上一格的黑球大小建遮擋清單：排在黑球前面畫的特效（例如粉塵爆炸的火和煙）也會被球擋住
    for (const g of fx) if (g.k === 'domain' && g.kind === 'void' && g.curR > 2) VOIDS.push({ c: g.c, r: g.curR, pre: true });
    stepPool(G, dt); stepPool(S, dt); stepPool(D, dt);
    // 繪製途中新增的特效（閃電、領域裡的斬痕、火焰箭的爆炸）會加在 fx 尾端，用索引走訪，同一格就會畫到
    const keep = [];
    for (let i = 0; i < fx.length; i++) {
      const f = fx[i], age = T - f.t0;
      if (age < 0) { keep.push(f); continue; }
      if (age > f.dur && f.k !== 'beam' && f.k !== 'fire') continue;
      if (DRAW[f.k] && DRAW[f.k](f, age) !== false) keep.push(f);
    }
    fx = keep;
    drawOrb('blue'); drawOrb('red');
    emitPools();
    frameData = {
      sb: bdata(SB), sg: bdata(SG), sd: bdata(SD), sa: bdata(SA), ls: ldata(LS),
      pb: PB, pg: PG, orbs: ORBS, domesAdd: DOMES.filter(d => !d.dark), domesDark: DOMES.filter(d => d.dark),
      vp: VP, voids: VOIDM, vshell: VSHELL, cyls: CYLS, pk: PK, shr: SHR
    };
  }
  function emitPools(){
    const vo = VOIDS.length > 0 && CAM;   // 有黑球時，被球擋住的粒子不畫
    // 發光點
    for (let i = 0; i < G.cap; i++) {
      if (G.life[i] <= 0) continue;
      if (vo && occ(G.x[i], G.y[i], G.z[i])) continue;
      const k = G.age[i] / G.life[i], f = (k < .1 ? k / .1 : 1) * (1 - k), j = i * 4;
      put(SB, G.x[i], G.y[i], G.z[i], lerp(G.s0[i], G.s1[i], k), [G.col[j], G.col[j + 1], G.col[j + 2]], G.col[j + 3] * f, G.icon[i]);
    }
    // 火花：用速度（或上一格位置）拉成短線
    const tau = .045;
    for (let i = 0; i < S.cap; i++) {
      if (S.life[i] <= 0) continue;
      if (vo && occ(S.x[i], S.y[i], S.z[i])) continue;
      const k = S.age[i] / S.life[i], j = i * 4, a = [S.x[i], S.y[i], S.z[i]];
      let b;
      if (S.mode[i] === 0) b = [a[0] - S.vx[i] * tau, a[1] - S.vy[i] * tau, a[2] - S.vz[i] * tau];
      else { const m = Math.min(4, tau / dtLast); b = [a[0] + (S.px[i] - a[0]) * m, a[1] + (S.py[i] - a[1]) * m, a[2] + (S.pz[i] - a[2]) * m]; }
      line(LS, a, b, lerp(S.s0[i], S.s1[i], k), [S.col[j], S.col[j + 1], S.col[j + 2]], S.col[j + 3] * (1 - k * k));
    }
    // 煙塵
    for (let i = 0; i < D.cap; i++) {
      if (D.life[i] <= 0) continue;
      if (vo && occ(D.x[i], D.y[i], D.z[i])) continue;
      const k = D.age[i] / D.life[i], f = Math.sin(Math.PI * Math.min(1, k * 1.4 + .05)) * (1 - k), j = i * 4;
      put(SD, D.x[i], D.y[i], D.z[i], lerp(D.s0[i], D.s1[i], k), [D.col[j], D.col[j + 1], D.col[j + 2]], D.col[j + 3] * f, FXI.smoke, i * 37 % 360);
    }
  }

  /* ================= deck.gl 圖層 ================= */
  const fxIcon = B => (_, o) => FXN[B().icon[o.index]];
  const iconSB = fxIcon(() => SB), iconSG = fxIcon(() => SG), iconSA = fxIcon(() => SA), iconSD = () => 'smoke';
  const pathProps = { widthUnits: 'meters', widthMinPixels: 1, capRounded: true, jointRounded: true,
    getPath: d => d.path, getWidth: d => d.w, getColor: d => d.c };
  const iconProps = { iconAtlas: null, iconMapping: null, sizeUnits: 'meters', alphaCutoff: 0, billboard: true };

  BT.addLayers(ctx => {
    update();
    const fd = frameData;
    if (!fd) return null;
    return [
      // 暗色的底（紅方圓頂內壁、碎域的暗地面）要先畫，紅色紋路和光才疊在上面
      new deck.SimpleMeshLayer({ id: 'bm-dome-dark', ...COORD, beforeId: 'st-label', data: fd.domesDark, mesh: DOME, visible: fd.domesDark.length > 0,
        getPosition: d => L(d.c), getScale: d => [d.R, d.R, d.sz || d.R], getColor: d => d.col,
        material: { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] }, parameters: NORM_Z }),
      new deck.PathLayer({ id: 'bm-gpath', ...COORD, ...pathProps, beforeId: 'st-label', data: fd.pg, billboard: false, parameters: ADD }),
      new deck.IconLayer({ id: 'bm-gsprite', ...COORD, ...iconProps, beforeId: 'st-label', iconAtlas: FX_ATLAS, iconMapping: FX_MAP, billboard: false,
        data: fd.sg, getIcon: iconSG, parameters: ADD }),
      new deck.SimpleMeshLayer({ id: 'bm-dome', ...COORD, beforeId: 'st-label', data: fd.domesAdd, mesh: DOME, visible: fd.domesAdd.length > 0,
        getPosition: d => L(d.c), getScale: d => [d.R, d.R, d.R], getColor: d => d.col,
        material: { ambient: .85, diffuse: .35, shininess: 8, specularColor: [60, 60, 80] }, parameters: ADD_Z }),
      // 碎域外圈往上消散的光幕
      new deck.SimpleMeshLayer({ id: 'bm-curtain', ...COORD, beforeId: 'st-label', data: fd.cyls, mesh: CYL, visible: fd.cyls.length > 0,
        getPosition: d => L(d.c), getScale: d => [d.R, d.R, d.H], getColor: d => d.col,
        material: { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] }, parameters: ADD_Z }),
      new deck.SimpleMeshLayer({ id: 'bm-shrine', ...COORD, beforeId: 'st-label', data: fd.shr, mesh: SHRINE, visible: fd.shr.length > 0,
        getPosition: d => L(d.c), getScale: d => [d.s, d.s, d.s], getOrientation: d => [0, d.a / DEG, 0], getColor: [255, 255, 255, 255],
        material: { ambient: .9, diffuse: .35, shininess: 20, specularColor: [90, 30, 20] }, parameters: { ...NORM_Z, depthWriteEnabled: true } }),
      // 黑球：實心、不透光、寫入深度（後面的公車、樓房碎片會被擋住），外面兩層半透明黑殼
      new deck.SimpleMeshLayer({ id: 'bm-void', ...COORD, beforeId: 'st-label', data: fd.voids, mesh: SPHERE, visible: fd.voids.length > 0,
        getPosition: d => L(d.c), getScale: d => [d.R, d.R, d.R], getColor: d => d.col,
        material: { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] }, parameters: { ...NORM_Z, blend: false, depthWriteEnabled: true } }),
      new deck.SimpleMeshLayer({ id: 'bm-void-shell', ...COORD, beforeId: 'st-label', data: fd.vshell, mesh: SPHERE, visible: fd.vshell.length > 0,
        getPosition: d => L(d.c), getScale: d => [d.R, d.R, d.R], getColor: d => d.col,
        material: { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] }, parameters: NORM_Z })
    ];
  }, 'under');

  BT.addLayers(ctx => {
    const fd = frameData;
    if (!fd) return null;
    const minPx = phone ? 3 : 4;
    return [
      new deck.IconLayer({ id: 'bm-dust', ...COORD, ...iconProps, iconAtlas: FX_ATLAS, iconMapping: FX_MAP, data: fd.sd, getIcon: iconSD, parameters: NORM }),
      new deck.IconLayer({ id: 'bm-aura', ...COORD, ...iconProps, iconAtlas: FX_ATLAS, iconMapping: FX_MAP, data: fd.sa, getIcon: iconSA,
        sizeMinPixels: phone ? 10 : 14, parameters: ADD }),
      new deck.IconLayer({ id: 'bm-orb', ...COORD, ...iconProps, iconAtlas: ORB_ATLAS, iconMapping: ORB_MAP, data: fd.orbs,
        getPosition: d => d.p, getIcon: d => d.icon, getSize: d => d.s, getColor: d => [255, 255, 255, d.a], getAngle: d => d.ang,
        sizeMinPixels: phone ? 20 : 26, parameters: NORM }),
      new deck.PathLayer({ id: 'bm-path', ...COORD, ...pathProps, data: fd.pb, billboard: true, parameters: ADD }),
      new deck.PathLayer({ id: 'bm-ink', ...COORD, ...pathProps, data: fd.pk, visible: fd.pk.length > 0, billboard: true, parameters: NORM }),
      new deck.PathLayer({ id: 'bm-vpath', ...COORD, ...pathProps, capRounded: false, data: fd.vp, billboard: true, parameters: ADD }),
      new deck.IconLayer({ id: 'bm-glow', ...COORD, ...iconProps, iconAtlas: FX_ATLAS, iconMapping: FX_MAP, data: fd.sb, getIcon: iconSB,
        sizeMinPixels: .5, parameters: ADD }),
      new deck.LineLayer({ id: 'bm-spark', ...COORD, data: fd.ls, widthUnits: 'pixels', widthMinPixels: 1, parameters: ADD })
    ];
  }, 'over');

  // 給主控台檢查用
  BT.moves = { stats: () => ({ glow: G ? G.life.reduce((n, l) => n + (l > 0), 0) : 0, spark: S ? S.life.reduce((n, l) => n + (l > 0), 0) : 0,
    dust: D ? D.life.reduce((n, l) => n + (l > 0), 0) : 0, sprites: SB ? SB.n + SG.n + SA.n : 0, paths: PB.length + PG.length, fx: fx.length, voids: VOIDS.length, phone, Q }),
    list: () => fx.map(f => f.k + (f.kind ? "/" + f.kind : "") + "@" + (BT.t - f.t0).toFixed(2) + "/" + (+f.dur).toFixed(1) + (f.k === "domain" ? " c=" + f.c.map(v => v | 0) + " r=" + (f.curR | 0) : "")) };
})();
