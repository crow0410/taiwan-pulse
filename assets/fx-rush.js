/* fx-rush：尖峰對決「車流 vs 壅塞」
   下班尖峰，真公車的軌跡織成一條光帶，真的塞車點長出一堆琥珀色積木，兩邊在信義區拔河 60 秒。
   誰贏由開演當下的即時資料決定（判定規則見 RULE）。

   這個檔案：核心（時間、事件、鏡頭、畫面上的按鈕與卡片）＋車流與壅塞的畫面。
   fx-rush-city.js：樓房、公車、YouBike 的反應與還原。fx-rush-audio.js：配樂與音效。

   ================= window.RUSH =================
   running, mode（'show' 60 秒演出 | 'free' 自己指揮）, t（演出秒數，含慢動作）, dt, rate, dur, reduce（減少動態效果）
   start(opt)      opt.win = 'flow' | 'jam' 可強制結局（除錯用；網址加 ?rush=flow 或 ?rush=jam 也可以）
   sandbox()       自己指揮　stop(done) 結束並還原　cast(id, [lng,lat]) 自由模式放一招（除錯用）
   on(name, fn) / emit(name, p)   事件匯流排。p.x, p.y 是以 ANCHOR 為原點的公尺座標（東、北）
   xy([lng,lat]) / ll(x, y)       座標換算
   addBricks(fn)   每格呼叫 fn(w, t, dt)，用 w.small(...) / w.big(...) 畫積木（見「畫圖」一節）
   事件：start, end, phase, block, thread, merge, light, toss, chain, rain, stack, settle, melt, brick, hop, pass,
         convoy, lane, fence, knot, restore, result, mute, style
   =============================================== */
(() => {
'use strict';
const DUR = 60;
const RULE = { avg: 15, stuck: 45 };      // 平均時速 ≥ 15 而且時速不到 5 的車 < 45% → 車流贏，否則壅塞贏
const ANCHOR = [121.5640, 25.0338];       // 信義區，公尺座標的原點
const PI = Math.PI, RAD = PI / 180;
const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = x => (x = clamp(x), x * x * (3 - 2 * x));
const easeOut = (x, p = 3) => 1 - Math.pow(1 - clamp(x), p);
const backOut = x => { x = clamp(x); const c = 1.9; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const turnTo = (from, to, k) => from + ((((to - from) % 360) + 540) % 360 - 180) * k;
const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const phone = () => innerWidth <= 720;

const COL = { amber: hex('#F2A33A'), amber2: hex('#D9772B'), jade: hex('#1FAE7F'), jade2: hex('#4CCB9F'), yolk: hex('#FFC530'),
  cream: hex('#FFF1D2'), rain: hex('#8FA9BC'), rain2: hex('#6C889E'), peach: hex('#FFB98A'), mint: hex('#A9E2C6'), sand: hex('#E9C88F'), dark: hex('#2A3640') };
const TOY = [COL.jade, COL.jade2, COL.yolk, COL.amber, COL.cream, COL.peach, COL.mint, COL.yolk];

const xy = p => [(p[0] - ANCHOR[0]) * KX, (p[1] - ANCHOR[1]) * KY];
const ll = (x, y) => [ANCHOR[0] + x / KX, ANCHOR[1] + y / KY];

/* ================= RUSH ================= */
const subs = new Map(), brickFns = [];
const RUSH = window.RUSH = {
  running: false, mode: null, t: 0, dt: 0, rate: 1, dur: DUR, reduce: false, win: null, stats: null, log: [], RULE, COL, TOY, ANCHOR, xy, ll,
  on(n, fn){ (subs.get(n) || subs.set(n, []).get(n)).push(fn); },
  emit(n, p = {}){
    if (RUSH.running && RUSH.log.length < 6000 && n !== 'pass') RUSH.log.push({ t: RUSH.t, n, p });
    for (const fn of subs.get(n) || []) { try { fn(p); } catch (e) { console.error('rush', n, e); } }
  },
  addBricks(fn){ brickFns.push(fn); }
};
const emit = RUSH.emit;
let slowRate = 1, slowLeft = 0, shakeAmp = 0, shakeLeft = 0, shakeLen = 1, flashA = 0, flashAt = -9;
const slowmo = (rate, sec) => { if (!RUSH.reduce) { slowRate = rate; slowLeft = sec; } };
const shake = (px, sec) => { if (RUSH.reduce) return; shakeAmp = Math.max(shakeAmp, px); shakeLeft = Math.max(shakeLeft, sec); shakeLen = shakeLeft; };
// 柔和的暖白亮一下；兩次至少隔 0.8 秒，不會變成快速連閃
const glowOnce = k => { const n = performance.now() / 1000; if (n - flashAt < .8) return; flashAt = n; flashA = RUSH.reduce ? k * .4 : k; };

const LIM = () => {
  const p = phone(), r = RUSH.reduce ? .5 : 1;
  return { blocks: p ? 330 : 720, confetti: Math.round((p ? 850 : 4200) * r), perPop: p ? 4 : 10, threads: p ? 22 : 46, rain: p ? 420 : 1500, strandN: p ? 56 : 96 };
};

/* ================= 畫圖：兩個 MapLibre 自訂圖層 =================
   rush-solid：積木（和樓房共用深度，會互相遮住）　rush-glow：光帶、路面燈光、雨
   積木用 instancing，一塊一份 15 個數字；圓角在 shader 裡算，所以長條和方塊的圓角一樣大。 */
const STRIDE = 15, MAX_BIG = 1500, MAX_SMALL = 17500, VS = 14, MAX_V = 26000, DS = 8, MAX_DEC = 700;
const big = { data: new Float32Array(MAX_BIG * STRIDE), n: 0, max: MAX_BIG };
const small = { data: new Float32Array(MAX_SMALL * STRIDE), n: 0, max: MAX_SMALL };
const strips = { data: new Float32Array(MAX_V * VS), n: 0 };
const decals = { data: new Float32Array(MAX_DEC * DS), n: 0 };
let rainState = null, clock = 0;

function put(b, x, y, z, sx, sy, sz, qx, qy, qz, qw, c, e, rad){
  if (b.n >= b.max) return;
  const d = b.data; let i = b.n++ * STRIDE;
  d[i++] = x; d[i++] = y; d[i++] = z; d[i++] = sx; d[i++] = sy; d[i++] = sz;
  d[i++] = qx; d[i++] = qy; d[i++] = qz; d[i++] = qw; d[i++] = c[0]; d[i++] = c[1]; d[i++] = c[2]; d[i++] = e; d[i] = rad;
}
const W = {
  // 小積木：硬邊方塊（邊緣在 shader 裡提亮）；大積木：真的圓角，rad 是圓角半徑（公尺）
  small(x, y, z, sx, sy, sz, qx, qy, qz, qw, c, e = 0){ put(small, x, y, z, sx, sy, sz, qx, qy, qz, qw, c, e, 0); },
  big(x, y, z, sx, sy, sz, qx, qy, qz, qw, c, e = 0, rad = 3){ put(big, x, y, z, sx, sy, sz, qx, qy, qz, qw, c, e, rad); },
  // 只繞垂直軸轉
  yaw(x, y, z, sx, sy, sz, a, c, e = 0, rad = 3){ put(big, x, y, z, sx, sy, sz, 0, 0, Math.sin(a / 2), Math.cos(a / 2), c, e, rad); },
  decal(x, y, r, c, a, kind = 0, z = .4){
    if (decals.n >= MAX_DEC) return;
    const d = decals.data; let i = decals.n++ * DS;
    d[i++] = x; d[i++] = y; d[i++] = z; d[i++] = r; d[i++] = c[0]; d[i++] = c[1]; d[i++] = c[2]; d[i] = a + kind * 2;
  }
};
RUSH.W = W;

/* 光帶：P 是 [x,y,z,半寬,u,alpha] 連續排好的陣列，n 個點 */
const KIND = { glow: 0, strand: 1, road: 2, thread: 3 };
function strip(P, n, c, kind, core = 0){
  if (n < 2 || strips.n + n * 2 + 2 > MAX_V) return;
  const d = strips.data;
  const vert = (k, side) => {
    const a = Math.max(0, k - 1) * 6, b = Math.min(n - 1, k + 1) * 6, o = k * 6;
    let tx = P[b] - P[a], ty = P[b + 1] - P[a + 1], tz = P[b + 2] - P[a + 2]; const L = Math.hypot(tx, ty, tz) || 1;
    let i = strips.n++ * VS;
    d[i++] = P[o]; d[i++] = P[o + 1]; d[i++] = P[o + 2]; d[i++] = tx / L; d[i++] = ty / L; d[i++] = tz / L;
    d[i++] = side; d[i++] = P[o + 3]; d[i++] = P[o + 4]; d[i++] = c[0]; d[i++] = c[1]; d[i++] = c[2]; d[i++] = P[o + 5]; d[i++] = kind + core;
  };
  vert(0, -1);                                   // 退化三角形，把每條帶子隔開
  for (let k = 0; k < n; k++) { vert(k, -1); vert(k, 1); }
  vert(n - 1, 1);
}

const VSH_SOLID = `#version 300 es
in vec3 a_core; in vec3 a_n; in vec3 i_pos; in vec3 i_size; in vec4 i_q; in vec4 i_col; in float i_rad;
uniform mat4 u_m; uniform float u_box;
out vec3 v_n; out vec3 v_w; out vec4 v_c; out vec3 v_l; out vec3 v_h; out vec3 v_fn;
vec3 rot(vec4 q, vec3 v){ return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void main(){
  vec3 h = i_size * .5; float r = min(i_rad, min(h.x, min(h.y, h.z)));
  vec3 l = u_box > .5 ? a_core * h : a_core * (h - r) + a_n * r;
  vec3 w = i_pos + rot(i_q, l);
  v_n = rot(i_q, a_n); v_w = w; v_c = i_col; v_l = l; v_h = h; v_fn = a_n;
  gl_Position = u_m * vec4(w, 1.0);
}`;
const FSH_SOLID = `#version 300 es
precision highp float;
in vec3 v_n; in vec3 v_w; in vec4 v_c; in vec3 v_l; in vec3 v_h; in vec3 v_fn;
uniform vec3 u_eye; uniform float u_box; out vec4 o;
float u_gloss(vec3 c){ return smoothstep(-.04, .10, c.r - c.b); }   // 灰藍色的雲是霧面
void main(){
  vec3 n = normalize(v_n), v = normalize(u_eye - v_w), L = normalize(vec3(-.62, -.38, .68));
  vec3 c = v_c.rgb;
  float edge = 0.;
  if (u_box > .5) {
    vec3 d = v_h - abs(v_l) + abs(v_fn) * 1e3;
    float m = min(v_h.x, min(v_h.y, v_h.z)); edge = 1. - smoothstep(0., m * .34, min(d.x, min(d.y, d.z)));
  }
  float dif = max(0., dot(n, L) * .8 + .2);
  vec3 amb = mix(vec3(.40, .36, .38), vec3(.66, .72, .82), n.z * .5 + .5);
  vec3 col = c * (amb * .80 + vec3(1.04, .90, .70) * dif * .66);
  col += c * edge * .20;
  vec3 hv = normalize(L + v);
  col += vec3(1., .95, .85) * pow(max(dot(n, hv), 0.), 42.) * .24 * u_gloss(c);
  col += c * pow(1. - max(dot(n, v), 0.), 3.) * .28;
  col *= .80 + .20 * smoothstep(0., 16., v_w.z);
  col += c * v_c.a;
  o = vec4(min(col, vec3(1.)), 1.);
}`;
const VSH_DEC = `#version 300 es
in vec2 a_q; in vec4 i_a; in vec4 i_b; uniform mat4 u_m; out vec2 v_q; out vec3 v_c; out float v_a; flat out float v_k;
void main(){ v_q = a_q; v_c = i_b.rgb; v_k = floor(i_b.a / 2.); v_a = i_b.a - v_k * 2.; gl_Position = u_m * vec4(i_a.xy + a_q * i_a.w, i_a.z, 1.); }`;
const FSH_DEC = `#version 300 es
precision highp float; in vec2 v_q; in vec3 v_c; in float v_a; flat in float v_k; out vec4 o;
void main(){ float r = length(v_q), a;
  if (v_k < .5) a = pow(max(0., 1. - r), 1.4);
  else a = smoothstep(.72, .86, r) * (1. - smoothstep(.9, 1., r)) + .18 * (1. - smoothstep(.0, 1., r));
  a *= v_a; o = vec4(v_c * a, a); }`;
const VSH_STRIP = `#version 300 es
in vec3 a_p; in vec3 a_t; in vec3 a_s; in vec4 a_c; in float a_k;
uniform mat4 u_m; uniform vec2 u_px; out float v_v; out float v_u; out vec4 v_c; flat out float v_k; out float v_w;
void main(){
  vec4 c = u_m * vec4(a_p, 1.); float k = floor(a_k + .001); v_k = a_k;
  if (k > 1.5 && k < 2.5) { vec2 n = normalize(vec2(-a_t.y, a_t.x) + 1e-6); c = u_m * vec4(a_p + vec3(n * a_s.x * a_s.y, 0.), 1.); }
  else {
    vec4 e = u_m * vec4(a_p + a_t * 2., 1.);
    vec2 d = (e.xy / e.w - c.xy / c.w) * u_px; float len = length(d); d = len > 1e-6 ? d / len : vec2(1., 0.);
    vec3 rx = vec3(u_m[0][0], u_m[1][0], u_m[2][0]);
    float sx = length(rx) * u_px.x;
    float hw = max(a_s.y * sx, (k > 2.5 ? 4.4 : 1.1) * c.w);                       // 太遠時至少留 1 個像素寬
    c.xy += vec2(-d.y, d.x) * a_s.x * hw / u_px;
  }
  v_v = a_s.x; v_u = a_s.z; v_c = a_c; v_w = a_s.y; gl_Position = c;
}`;
const FSH_STRIP = `#version 300 es
precision highp float; in float v_v; in float v_u; in vec4 v_c; flat in float v_k; in float v_w;
uniform float u_time; uniform float u_fade; out vec4 o;
void main(){
  float k = floor(v_k + .001), av = abs(v_v), a, f = 0.; vec3 c = v_c.rgb;
  if (k < .5) { a = pow(1. - av, 2.) * v_c.a; f = a * .35; }
  else if (k < 1.5) {
    float aa = fwidth(v_v) * 1.2; a = (1. - smoothstep(1. - aa, 1., av)) * v_c.a;
    float h = sqrt(max(0., 1. - av * av));
    float run = fract(v_u / 88. - u_time * .9); float dash = smoothstep(0., .1, run) * (1. - smoothstep(.16, .5, run));
    c *= .66 + .44 * h; c = mix(c, vec3(1., .97, .84), dash * .62 * h + pow(h, 10.) * .16); f = a;
  } else if (k < 2.5) {
    float edge = 1. - smoothstep(.82, 1., av);
    float ch = fract((v_u - av * v_w * .9) / 34. - u_time * .8); float arrow = smoothstep(.0, .06, ch) * (1. - smoothstep(.34, .42, ch)) * (1. - smoothstep(.55, .62, av));
    float line = smoothstep(.80, .84, av) * (1. - smoothstep(.92, .97, av));
    a = (edge * .62 + arrow * .4 + line * .5) * v_c.a; c = mix(c, vec3(1., .95, .74), clamp(arrow * .75 + line * .7, 0., 1.)); f = a * .9;
  } else {
    float g = pow(1. - av, 2.), core = 1. - smoothstep(.12, .34, av); a = (g * .5 + core) * v_c.a; a = min(a, 1.);
    c = mix(c, vec3(1., .96, .78), core * .45); f = a * .8;
  }
  o = vec4(c * a, f) * u_fade;
}`;
const VSH_RAIN = `#version 300 es
in vec2 a_q; uniform mat4 u_m; uniform vec2 u_px; uniform vec4 u_area; uniform float u_time, u_top; out float v_v; out float v_h;
float hs(float n){ return fract(sin(n * 91.345) * 47453.5453); }
void main(){
  float i = float(gl_InstanceID); float a = hs(i) * 6.28318, r = sqrt(hs(i + .37)) * u_area.z;
  float f = fract(hs(i + .71) - u_time * (1.05 + hs(i + .13) * .35)), z = f * u_top;
  vec3 p = vec3(u_area.x + cos(a) * r, u_area.y + sin(a) * r, z + a_q.y * 22.);
  vec4 c = u_m * vec4(p, 1.); float sx = length(vec3(u_m[0][0], u_m[1][0], u_m[2][0])) * u_px.x;
  c.x += a_q.x * max(.8 * sx, 1. * c.w) / u_px.x; v_v = a_q.x; v_h = a_q.y; gl_Position = c; }`;
const FSH_RAIN = `#version 300 es
precision highp float; in float v_v; in float v_h; uniform vec4 u_area; out vec4 o;
void main(){ float a = (1. - abs(v_v)) * smoothstep(1., .1, v_h) * .8 * u_area.w; o = vec4(vec3(.72, .84, .93) * a, a * .7); }`;

const GLR = (() => {
  let gl = null, P = null, ok = false, uploaded = -1;
  const buf = {}, vao = {};
  let roundN = 0, stamp = 0;
  function prog(vs, fs){
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('rush shader: ' + gl.getShaderInfoLog(sh));
      gl.attachShader(p, sh); gl.deleteShader(sh);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('rush program: ' + gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u, a: name => gl.getAttribLocation(p, name) };
  }
  // 圓角方塊：每個頂點屬於某個角（core），加上那個角的球面方向（n）
  function roundMesh(half){
    const g = [], sg = [];
    for (let i = half; i >= 0; i--) { g.push(-i / half); sg.push(-1); }
    for (let i = 0; i <= half; i++) { g.push(i / half); sg.push(1); }
    const N = g.length, V = [], I = [];
    for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) {
      const o = V.length / 6;
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const p = [0, 0, 0], c = [0, 0, 0], a1 = (ax + 1) % 3, a2 = (ax + 2) % 3;
        p[ax] = s; c[ax] = s; p[a1] = g[i]; c[a1] = sg[i]; p[a2] = g[j]; c[a2] = sg[j];
        const L = Math.hypot(...p); V.push(...c, p[0] / L, p[1] / L, p[2] / L);
      }
      for (let i = 0; i < N - 1; i++) for (let j = 0; j < N - 1; j++) { const a = o + i * N + j; I.push(a, a + N, a + 1, a + 1, a + N, a + N + 1); }
    }
    return [new Float32Array(V), new Uint16Array(I)];
  }
  function boxMesh(){
    const V = [], I = [];
    for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) {
      const o = V.length / 6;
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const c = [0, 0, 0], n = [0, 0, 0]; c[ax] = s; n[ax] = s; c[(ax + 1) % 3] = u; c[(ax + 2) % 3] = v; V.push(...c, ...n); }
      I.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
    return [new Float32Array(V), new Uint16Array(I)];
  }
  const mk = (type, data, usage) => { const b = gl.createBuffer(); gl.bindBuffer(type, b); gl.bufferData(type, data, usage); return b; };
  function solidVao(name, mesh, B){
    const v = vao[name] = gl.createVertexArray(); gl.bindVertexArray(v);
    buf[name + 'v'] = mk(gl.ARRAY_BUFFER, mesh[0], gl.STATIC_DRAW);
    const at = (n, size, stride, off, div) => { const l = P.solid.a(n); if (l < 0) return; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride * 4, off * 4); gl.vertexAttribDivisor(l, div); };
    at('a_core', 3, 6, 0, 0); at('a_n', 3, 6, 3, 0);
    buf[name] = mk(gl.ARRAY_BUFFER, B.data.byteLength, gl.DYNAMIC_DRAW);
    at('i_pos', 3, STRIDE, 0, 1); at('i_size', 3, STRIDE, 3, 1); at('i_q', 4, STRIDE, 6, 1); at('i_col', 4, STRIDE, 10, 1); at('i_rad', 1, STRIDE, 14, 1);
    buf[name + 'i'] = mk(gl.ELEMENT_ARRAY_BUFFER, mesh[1], gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return mesh[1].length;
  }
  function init(g){
    if (gl === g && ok) return;
    gl = g; ok = false;
    P = { solid: prog(VSH_SOLID, FSH_SOLID), dec: prog(VSH_DEC, FSH_DEC), strip: prog(VSH_STRIP, FSH_STRIP), rain: prog(VSH_RAIN, FSH_RAIN) };
    roundN = solidVao('big', roundMesh(phone() ? 1 : 2), big); solidVao('small', boxMesh(), small);
    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    vao.dec = gl.createVertexArray(); gl.bindVertexArray(vao.dec);
    buf.q = mk(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    let l = P.dec.a('a_q'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    buf.dec = mk(gl.ARRAY_BUFFER, decals.data.byteLength, gl.DYNAMIC_DRAW);
    l = P.dec.a('i_a'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, DS * 4, 0); gl.vertexAttribDivisor(l, 1);
    l = P.dec.a('i_b'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, DS * 4, 16); gl.vertexAttribDivisor(l, 1);
    vao.strip = gl.createVertexArray(); gl.bindVertexArray(vao.strip);
    buf.strip = mk(gl.ARRAY_BUFFER, strips.data.byteLength, gl.DYNAMIC_DRAW);
    for (const [n, s, o] of [['a_p', 3, 0], ['a_t', 3, 3], ['a_s', 3, 6], ['a_c', 4, 9], ['a_k', 1, 13]]) { l = P.strip.a(n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, s, gl.FLOAT, false, VS * 4, o * 4); }
    vao.rain = gl.createVertexArray(); gl.bindVertexArray(vao.rain);
    buf.rain = mk(gl.ARRAY_BUFFER, new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), gl.STATIC_DRAW);
    l = P.rain.a('a_q'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    ok = true; uploaded = -1;
  }
  function free(){
    if (!gl) return;
    for (const k in buf) { gl.deleteBuffer(buf[k]); delete buf[k]; }
    for (const k in vao) { gl.deleteVertexArray(vao[k]); delete vao[k]; }
    if (P) for (const k in P) gl.deleteProgram(P[k].p);
    P = null; gl = null; ok = false;
  }
  // 公尺座標 → 畫面。先用雙精度乘好再給 GPU，放到最大也不會抖
  const M = new Float32Array(16);
  function matrix(arg){
    const m = arg && arg.length ? arg : arg.defaultProjectionData.mainMatrix;
    const a = maplibregl.MercatorCoordinate.fromLngLat(ANCHOR, 0), sx = 1 / (360 * KX), sy = -1 / (360 * Math.cos(ANCHOR[1] * RAD) * KY), sz = a.meterInMercatorCoordinateUnits();
    for (let r = 0; r < 4; r++) { M[r] = m[r] * sx; M[4 + r] = m[4 + r] * sy; M[8 + r] = m[8 + r] * sz; M[12 + r] = m[r] * a.x + m[4 + r] * a.y + m[12 + r]; }
    return M;
  }
  function upload(){
    if (uploaded === stamp) return; uploaded = stamp;
    const up = (name, b, n, st) => { if (!n) return; gl.bindBuffer(gl.ARRAY_BUFFER, buf[name]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.data, 0, n * st); };
    up('big', big, big.n, STRIDE); up('small', small, small.n, STRIDE); up('dec', decals, decals.n, DS); up('strip', strips, strips.n, VS);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  function eye(){
    try { const c = map.transform.getCameraPosition(), p = xy([c.lngLat.lng, c.lngLat.lat]); return [p[0], p[1], c.altitude]; }
    catch (_) { return [0, -800, 900]; }
  }
  const px = () => { const c = map.getCanvas(); return [c.width / 2, c.height / 2]; };
  const blend = () => { gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); };
  function solid(g, arg){
    if (!ok || !RUSH.running) return;
    upload(); const m = matrix(arg);
    gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    if (decals.n) {
      blend(); gl.depthMask(false); gl.useProgram(P.dec.p); gl.uniformMatrix4fv(P.dec.u.u_m, false, m);
      gl.bindVertexArray(vao.dec); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, decals.n);
    }
    gl.disable(gl.BLEND); gl.depthMask(true); gl.useProgram(P.solid.p);
    gl.uniformMatrix4fv(P.solid.u.u_m, false, m); gl.uniform3fv(P.solid.u.u_eye, eye());
    if (big.n) { gl.uniform1f(P.solid.u.u_box, 0); gl.bindVertexArray(vao.big); gl.drawElementsInstanced(gl.TRIANGLES, roundN, gl.UNSIGNED_SHORT, 0, big.n); }
    if (small.n) { gl.uniform1f(P.solid.u.u_box, 1); gl.bindVertexArray(vao.small); gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, small.n); }
    gl.bindVertexArray(null); gl.enable(gl.BLEND);
  }
  function glow(g, arg){
    if (!ok || !RUSH.running) return;
    upload(); const m = matrix(arg);
    gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.enable(gl.DEPTH_TEST); gl.depthMask(false); blend();
    if (strips.n) {
      gl.useProgram(P.strip.p); gl.uniformMatrix4fv(P.strip.u.u_m, false, m); gl.uniform2fv(P.strip.u.u_px, px()); gl.uniform1f(P.strip.u.u_time, clock % 1000);
      gl.bindVertexArray(vao.strip);
      gl.depthFunc(gl.GREATER); gl.uniform1f(P.strip.u.u_fade, .26); gl.drawArrays(gl.TRIANGLE_STRIP, 0, strips.n);   // 被樓擋住的部分淡淡透出來
      gl.depthFunc(gl.LEQUAL); gl.uniform1f(P.strip.u.u_fade, 1); gl.drawArrays(gl.TRIANGLE_STRIP, 0, strips.n);
    }
    gl.depthFunc(gl.LEQUAL);
    if (rainState && rainState.a > .01) {
      gl.useProgram(P.rain.p); gl.uniformMatrix4fv(P.rain.u.u_m, false, m); gl.uniform2fv(P.rain.u.u_px, px());
      gl.uniform4f(P.rain.u.u_area, rainState.x, rainState.y, rainState.r, rainState.a); gl.uniform1f(P.rain.u.u_time, RUSH.reduce ? 0 : RUSH.t % 1000); gl.uniform1f(P.rain.u.u_top, 250);
      gl.bindVertexArray(vao.rain); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, LIM().rain);
    }
    gl.bindVertexArray(null); gl.depthMask(true);
  }
  const layer = (id, render) => ({ id, type: 'custom', renderingMode: '3d', onAdd(_, g){ try { init(g); } catch (e) { console.error(e); } }, render });
  return {
    add(){
      if (!styleReady()) return;
      const next = id => { const o = map.getStyle().layers.map(l => l.id), i = o.indexOf(id); return i >= 0 ? o[i + 1] : undefined; };
      try {
        if (!map.getLayer('rush-solid')) map.addLayer(layer('rush-solid', solid), next(map.getLayer('b3d') ? 'b3d' : 'st-label'));
        // 插在 st-label 後面，不夾在 deck 的圖層群中間（夾進去 deck 每格都會重排圖層）
        if (!map.getLayer('rush-glow')) map.addLayer(layer('rush-glow', glow), next('st-label'));
      } catch (e) { console.error('rush layer', e); }
    },
    remove(){ for (const id of ['rush-glow', 'rush-solid']) try { if (map.getLayer(id)) map.removeLayer(id); } catch (_) {} free(); },
    stamp(){ stamp++; }
  };
})();

/* ================= 路網：把有真實道路線形的公車路線織成一張圖 ================= */
const NET = { nodes: [], cells: new Map(), from: 0 };
const CELL = 22;
function buildNet(){
  const road = [...lines.values()].filter(l => l && l.road);
  if (NET.nodes.length && NET.from === road.length) return;
  NET.nodes = []; NET.cells.clear(); NET.from = road.length;
  const node = (x, y) => {
    const k = Math.floor(x / CELL) + ',' + Math.floor(y / CELL); let n = NET.cells.get(k);
    if (!n) { n = { i: NET.nodes.length, x: 0, y: 0, c: 0, e: new Map() }; NET.nodes.push(n); NET.cells.set(k, n); }
    n.x += (x - n.x) / ++n.c; n.y += (y - n.y) / n.c; return n;
  };
  for (const l of road) {
    let prev = null;
    for (let m = 0; m <= l.length; m += 16) {
      const p = pointAt(l, m), q = xy([p.lng, p.lat]);
      if (Math.abs(q[0]) > 4200 || Math.abs(q[1]) > 4200) { prev = null; continue; }
      const n = node(q[0], q[1]);
      if (prev && prev !== n) { prev.e.set(n, 0); n.e.set(prev, 0); }
      prev = n;
    }
  }
  for (const n of NET.nodes) for (const o of n.e.keys()) n.e.set(o, Math.hypot(n.x - o.x, n.y - o.y));
}
function nearNode(x, y, max = 1e9){
  let b = null, bd = max * max;
  for (const n of NET.nodes) { const d = (n.x - x) ** 2 + (n.y - y) ** 2; if (d < bd && n.e.size) { bd = d; b = n; } }
  return b;
}
// 從 src 出發的最短路樹；cost(a, b, d) 可以讓某些路變貴（繞路用）
function tree(src, max = 1e9, cost = null){
  const D = new Map([[src, 0]]), from = new Map(), done = new Set(), H = [[0, src]];
  const up = i => { while (i) { const p = (i - 1) >> 1; if (H[p][0] <= H[i][0]) break; [H[p], H[i]] = [H[i], H[p]]; i = p; } };
  const down = i => { for (;;) { let c = 2 * i + 1; if (c >= H.length) break; if (c + 1 < H.length && H[c + 1][0] < H[c][0]) c++; if (H[i][0] <= H[c][0]) break; [H[c], H[i]] = [H[i], H[c]]; i = c; } };
  while (H.length) {
    const [d, n] = H[0], last = H.pop(); if (H.length) { H[0] = last; down(0); }
    if (done.has(n)) continue; done.add(n);
    if (d > max) break;
    for (const [o, w] of n.e) { const nd = d + (cost ? cost(n, o, w) : w); if (nd < (D.get(o) ?? 1e9)) { D.set(o, nd); from.set(o, n); H.push([nd, o]); up(H.length - 1); } }
  }
  return { D, from, src };
}
function walk(T, to){ const out = []; for (let n = to; n; n = T.from.get(n)) { out.push(n); if (n === T.src) break; } return out[out.length - 1] === T.src ? out.reverse() : null; }

class Path {   // 等距取樣的路徑；Z 可有可無
  constructor(pts, step = 8, soft = 4){
    const P = pts.filter((p, i) => !i || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1], (p[2] || 0) - (pts[i - 1][2] || 0)) > .5);
    let X = [], c = 0;
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] || 0) - (a[2] || 0));
      for (; c < L; c += step) { const k = c / L; X.push([lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2] || 0, b[2] || 0, k)]); }
      c -= L;
    }
    if (P.length) X.push([...P[P.length - 1].slice(0, 2), P[P.length - 1][2] || 0]);
    for (let r = 0; r < soft; r++) X = X.map((p, i) => {
      const w = Math.min(3, i, X.length - 1 - i); if (!w) return p;
      let x = 0, y = 0, z = 0; for (let j = -w; j <= w; j++) { x += X[i + j][0]; y += X[i + j][1]; z += X[i + j][2]; } const n = 2 * w + 1; return [x / n, y / n, z / n];
    });
    this.p = X; this.step = step; this.L = Math.max(0, (X.length - 1) * step); this.o = [0, 0, 0, 1, 0];
  }
  at(s){   // → [x, y, z, tx, ty]（共用陣列，馬上用掉）
    const P = this.p, o = this.o, f = clamp(s / this.step, 0, P.length - 1.0001), i = Math.max(0, Math.floor(f)), k = f - i, a = P[i], b = P[Math.min(P.length - 1, i + 1)];
    o[0] = lerp(a[0], b[0], k); o[1] = lerp(a[1], b[1], k); o[2] = lerp(a[2], b[2], k);
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; o[3] = (b[0] - a[0]) / L; o[4] = (b[1] - a[1]) / L; return o;
  }
  near(x, y){ let b = 1e18, s = 0; for (let i = 0; i < this.p.length; i++) { const d = (this.p[i][0] - x) ** 2 + (this.p[i][1] - y) ** 2; if (d < b) { b = d; s = i; } } return { s: s * this.step, d: Math.sqrt(b) }; }
}
const nodePts = l => l.map(n => [n.x, n.y, 0]);
// 沿真實道路、穿過 (x, y) 的一段路；附近沒有路網就用東西向直線
function roadThrough(x, y, len){
  const n = nearNode(x, y, 420);
  if (n) {
    const T = tree(n, len / 2 + 60), ends = [];
    for (const [o, d] of T.D) if (d > len / 2 - 60 && d < len / 2 + 60) ends.push(o);
    let best = null, bs = -1;
    for (const a of ends) for (const b of ends) if (a.i < b.i) { const s = Math.hypot(a.x - b.x, a.y - b.y); if (s > bs) { bs = s; best = [a, b]; } }
    if (best && bs > len * .45) { const A = walk(T, best[0]).reverse(), B = walk(T, best[1]); return new Path(nodePts(A.concat(B.slice(1)))); }
  }
  return new Path([[x - len / 2, y, 0], [x + len / 2, y, 0]]);
}
// 這個路口往幾個方向有路，回傳角度
function arms(n, R = 80){
  const T = tree(n, R + 30), A = [];
  for (const [o, d] of T.D) if (d > R - 24 && d < R + 24) { const a = Math.atan2(o.y - n.y, o.x - n.x); if (!A.some(b => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < .75)) A.push(a); }
  return A;
}

/* ================= 即時資料：平均時速、停滯比例、塞車點 ================= */
function readCity(){
  const n = buses.length, avg = n ? buses.reduce((s, b) => s + b.speed, 0) / n : 0, stuck = n ? buses.filter(b => b.speed < 5).length / n * 100 : 0;
  const G = 60, grid = new Map(), key = (x, y) => Math.floor(x / G) + ',' + Math.floor(y / G);
  for (const s of stopById.values()) { const q = xy([s.lng, s.lat]), k = key(...q); (grid.get(k) || grid.set(k, []).get(k)).push(q); }
  const atStop = q => { const cx = Math.floor(q[0] / G), cy = Math.floor(q[1] / G);
    for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const s of grid.get((cx + i) + ',' + (cy + j)) || []) if ((s[0] - q[0]) ** 2 + (s[1] - q[1]) ** 2 < 1600) return true; return false; };
  const cells = new Map(), slow = [];
  for (const b of buses) {
    if (!b.pos || b.speed >= 10) continue;
    const q = xy(b.pos); if (atStop(q)) continue;
    slow.push({ x: q[0], y: q[1], n: 1 });
    const k = Math.floor(q[0] / 250) + ',' + Math.floor(q[1] / 250), c = cells.get(k) || cells.set(k, { x: 0, y: 0, n: 0 }).get(k);
    c.x += q[0]; c.y += q[1]; c.n++;
  }
  const jams = [...cells.values()].map(c => ({ x: c.x / c.n, y: c.y / c.n, n: c.n })).filter(c => c.n >= 2).sort((a, b) => b.n - a.n);
  const win = avg >= RULE.avg && stuck < RULE.stuck ? 'flow' : 'jam';
  const now = new Date();
  return { n, avg, stuck, jams, slow, win, time: String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') };
}

/* ================= 壅塞：琥珀色積木 ================= */
let blocks = [], piles = [], confetti = [], fences = [], towers = [], jobs = [];
const later = (sec, fn) => { jobs.push({ t: RUSH.t + sec, fn }); };
const BS = 16, TS = 19;   // 一塊積木 16 公尺、高塔用 19 公尺，拉遠也看得清楚
function addBlock(o){
  if (blocks.length >= LIM().blocks) { const b = blocks.find(q => q.st === 'rest' && !q.tower); if (b) b.dieAt = RUSH.t; else return null; }
  const b = { st: 'grow', x: 0, y: 0, z: 0, s: BS * rnd(.92, 1.04), yaw: 0, t0: RUSH.t, c: Math.random() < .3 ? COL.amber2 : COL.amber, ph: Math.random() * 7, q: null, ...o };
  if (Math.random() < .08) b.c = COL.sand;
  blocks.push(b); return b;
}
// 一堆：底層寬、往上收，像小朋友亂疊的積木
function pileSlots(n, yaw){
  const out = [], w = Math.max(2, Math.round(Math.sqrt(n / 1.9))); let l = 0, left = n;
  while (left > 0) {
    const k = Math.max(1, w - l), cells = [];
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) cells.push([(i - (k - 1) / 2) * BS * 1.04, (j - (k - 1) / 2) * BS * 1.04]);
    cells.sort((a, b) => Math.hypot(...a) - Math.hypot(...b) + rnd(-6, 6));
    for (const c of cells) { if (left-- <= 0) break; const cs = Math.cos(yaw), sn = Math.sin(yaw); out.push([c[0] * cs - c[1] * sn, c[0] * sn + c[1] * cs, (l + .5) * BS, l]); }
    if (k === 1) break; l++;
  }
  return out;
}
function growPile(x, y, n, spread = 2.4, yaw = null){
  const nd = nearNode(x, y, 70); if (nd) { x = nd.x; y = nd.y; }
  const a = yaw ?? (nd && nd.e.size ? Math.atan2([...nd.e.keys()][0].y - nd.y, [...nd.e.keys()][0].x - nd.x) : rnd(0, 1.5));
  const p = { x, y, n: 0, r: 0 }; piles.push(p);
  const S = pileSlots(n, a);
  S.forEach((s, i) => later(RUSH.reduce ? 0 : spread * i / S.length, () => {
    const b = addBlock({ x: x + s[0] + rnd(-.8, .8), y: y + s[1] + rnd(-.8, .8), z: s[2], yaw: a + rnd(-.09, .09), pile: p });
    if (b) { p.n++; p.r = Math.max(p.r, Math.hypot(s[0], s[1]) + BS); emit('block', { x, y, z: s[2], l: s[3] }); }
  }));
  return p;
}
function popConfetti(x, y, z, n, o = {}){
  const lim = LIM().confetti, k = o.power ?? 1, room = lim - confetti.length; n = Math.min(n, Math.max(0, room));
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 2 * PI, sp = rnd(12, 58) * k, s = rnd(2.6, 5.6) * (o.size || 1), ax = rnd(-1, 1), ay = rnd(-1, 1), az = rnd(-1, 1), L = Math.hypot(ax, ay, az) || 1;
    confetti.push({ x: x + rnd(-5, 5), y: y + rnd(-5, 5), z: z + rnd(-5, 5), vx: Math.cos(a) * sp + (o.vx || 0), vy: Math.sin(a) * sp + (o.vy || 0), vz: rnd(18, 74) * k * (o.up ?? 1),
      ax: ax / L, ay: ay / L, az: az / L, an: rnd(0, 6), w: rnd(-9, 9), s, l: s * pick([1, 1, 1.9]), h: s * pick([1, .62]), c: pick(TOY), t0: RUSH.t, life: rnd(4.2, 7.5) * (o.life || 1), g: o.g || 62, vt: o.vt || 200 });
  }
}
function popBlock(b, power = 1){
  b.st = 'dead'; if (b.pile) b.pile.n--;
  popConfetti(b.wx ?? b.x, b.wy ?? b.y, b.z, LIM().perPop, { power });
}
function tossBlock(b, dx, dy, k = 1){
  if (b.st !== 'rest' && b.st !== 'grow') return;
  if (b.pile) b.pile.n--;
  const ax = rnd(-1, 1), ay = rnd(-1, 1), L = Math.hypot(ax, ay) || 1;
  Object.assign(b, { st: 'toss', t0: RUSH.t, vx: dx * rnd(50, 95) * k + rnd(-16, 16), vy: dy * rnd(50, 95) * k + rnd(-16, 16), vz: rnd(48, 96) * k, ax: ax / L, ay: ay / L, an: 0, w: rnd(3, 8) * (Math.random() < .5 ? -1 : 1), tower: null });
}
// 「結打開了」：綠燈碰到大團積木，沿著彼此靠近的堆一路傳過去，全部彈成彩色小積木
const CHAIN_MIN = () => phone() ? 34 : 52;
function groupAt(x, y){
  const L = blocks.filter(b => (b.st === 'rest' || b.st === 'grow') && !b.popAt), cl = new Map();
  for (const b of L) { const k = b.pile || b.tower || b; (cl.get(k) || cl.set(k, { x: 0, y: 0, m: [] }).get(k)).m.push(b); }
  const C = [...cl.values()]; for (const c of C) { c.x = c.m.reduce((s, b) => s + b.x, 0) / c.m.length; c.y = c.m.reduce((s, b) => s + b.y, 0) / c.m.length; }
  let q = C.filter(c => Math.hypot(c.x - x, c.y - y) < 90), seen = new Set(q), out = [];
  while (q.length) { const c = q.pop(); out.push(...c.m); for (const o of C) if (!seen.has(o) && Math.hypot(o.x - c.x, o.y - c.y) < 330) { seen.add(o); q.push(o); } }
  return out;
}
function chain(x, y, list){
  const v = 260; let R = 0, cx = 0, cy = 0;
  for (const b of list) { const d = Math.hypot(b.x - x, b.y - y, b.z * .7); b.popAt = RUSH.t + .12 + d / v; R = Math.max(R, Math.hypot(b.x - x, b.y - y)); cx += b.x; cy += b.y; }
  cx /= list.length; cy /= list.length;
  R = Math.max(300, R + 170);
  waves.push({ x, y, t0: RUSH.t, R: R * 1.25 });
  emit('chain', { x, y, cx, cy, radius: R, n: list.length, dur: R / v });
  emit('brick', { x, y, radius: R, speed: v, mode: 'burst', hold: RUSH.mode === 'free' ? 5.5 : 2.6, power: 1 });
  emit('hop', { x, y, radius: R * 1.6, power: 1, speed: v * 1.3 });
  shake(9, 1.1); glowOnce(.34); slowmo(.5, .9);
  say('結打開了！', 2.4);
}
let waves = [];

/* 高塔 */
function buildTower(x, y, levels, side, sec, src){
  const nd = nearNode(x, y, 90); if (nd) { x = nd.x; y = nd.y; }
  const T = { x, y, side, levels, H: 0, hw: side * TS / 2 + 3, t0: RUSH.t, sq: 0, sqAt: -9, yaw: nd && nd.e.size ? Math.atan2([...nd.e.keys()][0].y - y, [...nd.e.keys()][0].x - x) : 0, built: 0 };
  towers.push(T);
  const slots = [];
  for (let l = 0; l < levels; l++) {
    const k = l > levels - 2 ? Math.max(1, side - 2) : l > levels - 4 ? side - 1 : side, tw = T.yaw + rnd(-.07, .07), jx = rnd(-1.6, 1.6), jy = rnd(-1.6, 1.6);
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
      if (i && j && i < k - 1 && j < k - 1) continue;   // 中間看不到，不放
      const u = (i - (k - 1) / 2) * TS * 1.03, v = (j - (k - 1) / 2) * TS * 1.03, cs = Math.cos(tw), sn = Math.sin(tw);
      slots.push([x + jx + u * cs - v * sn, y + jy + u * sn + v * cs, (l + .5) * TS, tw + rnd(-.04, .04), l]);
    }
  }
  T.H = levels * TS; T.n = slots.length;
  // 先用附近現成的積木飛過來，不夠的從路口底下長出來
  const have = src ? blocks.filter(b => b.st === 'rest' && !b.tower && !b.popAt).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y)) : [];
  slots.forEach((s, i) => later(RUSH.reduce ? 0 : sec * i / slots.length, () => {
    let b = have.length && i % 3 !== 2 ? have.pop() : null;
    if (b && b.st !== 'rest') b = null;
    if (!b) { const a = rnd(0, 6.28), r = rnd(150, 420); b = addBlock({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r, z: -TS }); if (!b) return; }
    else if (b.pile) { b.pile.n--; b.pile = null; }
    Object.assign(b, { st: 'fly', f: [b.x, b.y, b.z, b.yaw], to: s, t0: RUSH.t, d: RUSH.reduce ? .01 : rnd(.95, 1.25), s0: b.s, arc: 40 + s[2] * .35 + rnd(0, 50), tower: T, lv: s[4], grow: b.z < 0 });
  }));
  return T;
}
// 塔會輕輕搖，越高搖越大
const sway = (T, z, t) => RUSH.reduce ? 0 : Math.pow(z / 240, 1.7) * (T.calm ? 1.2 : 7);

function updateJam(t, dt){
  const qz = (a, o) => { o[2] = Math.sin(a / 2); o[3] = Math.cos(a / 2); };
  const Q = [0, 0, 0, 1];
  let w = 0;
  for (const T of towers) T.sq = RUSH.reduce ? 0 : Math.exp(-(t - T.sqAt) * 3.2) * Math.sin((t - T.sqAt) * 13) * .10 * (t >= T.sqAt ? 1 : 0);
  for (const b of blocks) {
    if (b.st === 'dead') continue;
    if (b.popAt && t >= b.popAt) { popBlock(b, b.pw || 1); continue; }
    if (b.dieAt == null && restoreAt != null && t >= restoreAt && b.st !== 'toss') b.dieAt = restoreAt + rnd(0, restoreDur * .55);
    let k = 1;
    if (b.dieAt != null && t >= b.dieAt) { k = 1 - (t - b.dieAt) / .45; if (k <= 0) { if (b.pile) b.pile.n--; b.st = 'dead'; continue; } k = smooth(k); }
    let x = b.x, y = b.y, z = b.z, sx = b.s, sz = b.s, e = .06;
    Q[0] = Q[1] = 0;
    if (b.st === 'grow') { const u = (t - b.t0) / .6; k *= RUSH.reduce ? 1 : Math.max(.02, backOut(u)); z = lerp(b.z - b.s * .9, b.z, easeOut(u)); e = .10 + .35 * (1 - clamp(u)); if (u >= 1) b.st = 'rest'; qz(b.yaw, Q); }
    else if (b.st === 'rest') {
      const T = b.tower;
      if (T) {
        const a = sway(T, b.z, t); x += Math.sin(t * 1.5 + b.z * .006) * a; y += Math.cos(t * 1.15 + b.z * .006) * a * .7;
        z *= 1 + T.sq; sz *= 1 + T.sq; sx *= 1 - T.sq * .5; e = .10 + .1 * Math.max(0, Math.sin(t * 2.2 - b.z * .03));
      } else if (!RUSH.reduce) { const u = Math.sin(t * 2.6 + b.ph) * .022; sz *= 1 + u; sx *= 1 - u; }
      if (b.bump) { const u = t - b.bump; if (u > .5) b.bump = 0; else { const q = Math.sin(u * 13) * Math.exp(-u * 6) * .22; sz *= 1 - q; sx *= 1 + q * .5; } }
      b.wx = x; b.wy = y; qz(b.yaw, Q);
    } else if (b.st === 'fly') {
      const u = clamp((t - b.t0) / b.d), m = smooth(u), s = b.to;
      x = lerp(b.f[0], s[0], m); y = lerp(b.f[1], s[1], m); z = lerp(b.f[2], s[2], m) + Math.sin(u * PI) * b.arc; if (b.grow) k *= clamp(u * 4);
      b.s = lerp(b.s0, TS * .985, m); sx = sz = b.s; const an = (1 - m) * 3.2 * (b.ph > 3.5 ? 1 : -1); Q[0] = Math.sin(an / 2); Q[1] = 0; Q[2] = 0; Q[3] = Math.cos(an / 2); e = .16;
      if (u > .98) { qz(s[3], Q); }
      b.x = x; b.y = y; b.z = z;
      if (u >= 1) { b.st = 'rest'; [b.x, b.y, b.z, b.yaw] = s; b.bump = t; b.tower.built++; if (b.tower.built % 8 === 0) { b.tower.sqAt = t; emit('stack', { x: b.x, y: b.y, z: b.z, k: b.tower.built / b.tower.n }); } }
    } else if (b.st === 'toss') {
      b.vz -= 95 * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt; b.an += b.w * dt;
      if (b.z < b.s * .5 && b.vz < 0) { b.z = b.s * .5; b.vz *= -.5; b.vx *= .62; b.vy *= .62; b.w *= .5; if (b.vz < 9) b.vz = 0; }
      const u = t - b.t0; if (u > 2.1) k *= clamp(1 - (u - 2.1) / .5); if (u > 2.6) { b.st = 'dead'; popConfetti(b.x, b.y, 4, 2, { power: .4 }); continue; }
      x = b.x; y = b.y; z = b.z; const h = Math.sin(b.an / 2); Q[0] = b.ax * h; Q[1] = b.ay * h; Q[2] = 0; Q[3] = Math.cos(b.an / 2);
    }
    if (z < 60) W.decal(x, y, b.s * 1.15 * k, [.02, .03, .05], .42 * (1 - Math.max(0, z) / 60) * k);
    if (b.z < BS && b.st === 'rest' && !b.tower) W.decal(x, y, b.s * 2.6 * k, COL.amber, .10);
    W.big(x, y, z, sx * k, sx * k, sz * k, Q[0], Q[1], Q[2], Q[3], b.c, e, b.s * .2);
    blocks[w++] = b;
  }
  blocks.length = w;
  // 彩色小積木
  w = 0; const dg = Math.min(dt, .05);
  for (const c of confetti) {
    let u = t - c.t0;
    if (restoreAt != null && t > restoreAt && c.t0 < restoreAt) c.life = Math.min(c.life, restoreAt - c.t0 + .4 + (c.w + 9) / 18 * restoreDur * .6);
    if (u > c.life) continue;
    c.vz = Math.max(-c.vt, c.vz - c.g * dg); c.x += c.vx * dg; c.y += c.vy * dg; c.z += c.vz * dg; c.an += c.w * dg;
    if (c.z < c.h * .5) { c.z = c.h * .5; if (c.vz < -14) { c.vz *= -.36; c.vx *= .55; c.vy *= .55; c.w *= .5; } else { c.vz = 0; c.vx *= .8; c.vy *= .8; c.w *= .7; } }
    const k = clamp((c.life - u) / .6) * clamp(u / .1 + .3), h = Math.sin(c.an / 2);
    W.small(c.x, c.y, c.z, c.l * k, c.s * k, c.h * k, c.ax * h, c.ay * h, c.az * h, Math.cos(c.an / 2), c.c, .1);
    confetti[w++] = c;
  }
  confetti.length = w;
  // 施工圍籬
  fences = fences.filter(f => f.out == null || t - f.out < .5);
  for (const f of fences) {
    if (restoreAt != null && t >= restoreAt && f.out == null) f.out = t;
    if (f.popAt && t >= f.popAt && f.out == null) { f.out = t; popConfetti(f.x, f.y, 9, 14); }
    const k = (RUSH.reduce ? 1 : Math.max(.02, backOut((t - f.t0) / .5))) * (f.out != null ? 1 - (t - f.out) / .5 : 1), cs = Math.cos(f.a), sn = Math.sin(f.a), N = 6, L = 7.2;
    for (let i = 0; i < N; i++) for (const h of [9, 16.5]) { const u = (i - (N - 1) / 2) * L; W.yaw(f.x + cs * u * k, f.y + sn * u * k, h * k, L * k, 2.4 * k, 4.6 * k, f.a, (i + (h > 10 ? 1 : 0)) % 2 ? COL.cream : COL.amber2, .12, 1); }
    for (const s of [-1, 1]) { const u = s * L * 2.4; W.yaw(f.x + cs * u * k, f.y + sn * u * k, 8.5 * k, 2.4 * k, 6 * k, 17 * k, f.a, COL.dark, 0, 1);
      W.yaw(f.x + cs * u * k, f.y + sn * u * k, 22.5 * k, 5 * k, 5 * k, 5 * k, 0, COL.yolk, .25 + .75 * Math.max(0, Math.sin(t * 3 + s)), 2.5); }
    W.decal(f.x, f.y, 34 * k, COL.amber, .16);
  }
  towers = towers.filter(T => t - T.t0 < 3 || blocks.some(b => b.tower === T));
  piles = piles.filter(p => p.n > 0 || jobs.length);
}

/* ================= 天氣：積木雲和陣雨 ================= */
let clouds = null;
function startRain(x, y, r, dur){
  const puffs = [];
  for (let c = 0; c < (phone() ? 4 : 7); c++) {
    const a = c * 2.4 + rnd(0, .6), d = r * .72 * Math.sqrt((c + .4) / 7), cx = Math.cos(a) * d, cy = Math.sin(a) * d, s = rnd(.8, 1.2);
    for (const [u, v, h, q] of [[0, 0, 12, 92], [-46, 8, -4, 70], [48, -6, -3, 74], [22, 34, 6, 66], [-20, -32, 4, 64], [84, 4, -12, 50], [-82, 0, -12, 48]]) puffs.push([cx + u * s, cy + v * s, 262 + h * s, q * s, Math.random() * 6]);
  }
  clouds = { x, y, r, t0: RUSH.t, end: RUSH.t + dur, puffs }; emit('rain', { x, y, radius: r, dur });
}
function updateSky(t){
  rainState = null;
  if (!clouds) return;
  if (restoreAt != null && t >= restoreAt) clouds.end = Math.min(clouds.end, t);
  const c = clouds, a = smooth((t - c.t0) / 1.4) * (1 - smooth((t - c.end) / 1.2));
  if (t > c.end + 1.3) { clouds = null; return; }
  rainState = { x: c.x, y: c.y, r: c.r, a: a * smooth((t - c.t0 - .7) / .8) };
  for (const p of c.puffs) { const k = p[3] * (.2 + .8 * a) * (1 + .03 * Math.sin(t * 1.4 + p[4])); if (a > .02) W.yaw(c.x + p[0] - (1 - a) * 160, c.y + p[1], p[2] + Math.sin(t * .9 + p[4]) * 3, k * a, k * a, k * .78 * a, 0, p[3] > 45 ? COL.rain : COL.rain2, .06, 60); }
  if (!RUSH.reduce) for (let i = 0; i < (phone() ? 14 : 44); i++) { const f = (t * 1.6 + i * .37) % 1, h = Math.sin(i * 12.9 + Math.floor(t * 1.6 + i * .37) * 78.2) * 43758.5, u = h - Math.floor(h), g = u * 57 % 1; W.decal(c.x + Math.cos(u * 6.28) * c.r * Math.sqrt(g), c.y + Math.sin(u * 6.28) * c.r * Math.sqrt(g), 3 + 11 * f, COL.rain, (1 - f) * .75 * a, 1); }
}

/* ================= 車流：光帶、光絲、綠燈連線、專用道、小公車 ================= */
let ribbons = [], threads = [], greens = [], lanes = [], convoys = [];
const TMP = new Float32Array(130 * 6);
const STR = [[COL.jade, 0], [COL.yolk, 1.257], [COL.jade2, 2.513], [COL.jade, 3.77], [COL.yolk, 5.027]];
function drawRibbon(r, t){
  const head = r.head(t), N = LIM().strandN, len = Math.min(r.len, head + 1), a = r.a ?? 1, P = r.path;
  if (a <= .01 || head < 4) return;
  const ds = len / N, R = (r.R || 15) * (r.w || 1), hw = (r.hw || 9.5) * (r.w || 1);
  const body = (n, f) => { for (let i = 0; i < n; i++) { const s = head - i * len / (n - 1), o = P.at(s), u = i / (n - 1), tp = Math.min(1, u * 14 + .12) * Math.pow(1 - u, .55); f(i, s, o, tp, u); } };
  const n2 = 48;
  // 外光、地面反光
  body(n2, (i, s, o, tp, u) => { const j = i * 6; TMP[j] = o[0]; TMP[j + 1] = o[1]; TMP[j + 2] = o[2]; TMP[j + 3] = 64 * (r.w || 1) * tp + 4; TMP[j + 4] = s; TMP[j + 5] = .72 * a * Math.pow(1 - u, .8); });
  strip(TMP, n2, COL.jade, KIND.glow);
  body(n2, (i, s, o, tp, u) => { const j = i * 6; TMP[j + 2] = .8; TMP[j + 3] = 13 * tp * (r.w || 1); TMP[j + 5] = P.flat === false ? 0 : .34 * a * (1 - u) * clamp(1.6 - o[2] / 70); });
  if (P.flat !== false) strip(TMP, n2, COL.yolk, KIND.glow);
  for (let k = 0; k < (r.strands || 5); k++) {
    const [c, ph] = STR[k];
    body(N, (i, s, o, tp) => {
      const j = i * 6, an = s * .0195 + ph - (RUSH.reduce ? 0 : t * 1.1), q = Math.cos(an) * R * tp;
      TMP[j] = o[0] - o[4] * q; TMP[j + 1] = o[1] + o[3] * q; TMP[j + 2] = Math.max(2, o[2] + Math.sin(an) * R * .7 * tp); TMP[j + 3] = hw * tp; TMP[j + 4] = s + k * 23; TMP[j + 5] = a;
    });
    strip(TMP, N, c, KIND.strand);
  }
}
function updateFlow(t, dt){
  // 光絲
  threads = threads.filter(h => t < h.t0 + h.d + .5);
  for (const h of threads) {
    if (t < h.t0) continue;
    const u = (t - h.t0) / h.d, head = h.path.L * (u * u * .75 + u * .25), n = 22, tail = Math.min(head, h.len), fade = clamp((h.t0 + h.d + .5 - t) / .5);
    for (let i = 0; i < n; i++) { const s = clamp(head - i * tail / (n - 1), 0, h.path.L), o = h.path.at(s), j = i * 6, q = i / (n - 1);
      TMP[j] = o[0]; TMP[j + 1] = o[1]; TMP[j + 2] = 3 + 34 * smooth(s / 260); TMP[j + 3] = 21 * (1 - q * .7); TMP[j + 4] = s; TMP[j + 5] = (1 - q) * .95 * fade; }
    if (head > 2) strip(TMP, n, h.c, KIND.thread);
    const g = t - h.t0; if (g < 1.4) W.decal(h.x, h.y, 14 + 44 * easeOut(g / 1.4), COL.yolk, .8 * (1 - g / 1.4), 1);
  }
  for (const r of ribbons) {
    const hd = r.head(t); if (r.out != null) r.a = 1 - smooth((t - r.out) / .8);
    drawRibbon(r, t);
    if (t - (r.pt || 0) > .09 && hd > 0 && hd < r.path.L && (r.a ?? 1) > .3) {
      r.pt = t; const o = r.path.at(hd); emit('pass', { x: o[0], y: o[1], r: 130 });
      if (r.push) for (const b of blocks) if (b.st === 'rest' && !b.tower && Math.hypot(b.x - o[0], b.y - o[1]) < r.push) { const L = Math.hypot(b.x - o[0], b.y - o[1]) || 1; tossBlock(b, (b.x - o[0]) / L * .6 + o[3], (b.y - o[1]) / L * .6 + o[4], .8); emit('toss', { x: b.x, y: b.y }); }
    }
  }
  ribbons = ribbons.filter(r => !(r.out != null && t > r.out + .9) && !(r.end && t > r.end));
  // 綠燈連線
  for (const g of greens) {
    const hd = clamp((t - g.t0) * g.v, 0, g.path.L), out = g.end - t, a = clamp(out / .8) * .95;
    const n = Math.min(120, Math.max(2, Math.ceil(hd / 12)));
    if (hd > 4) { for (let i = 0; i < n; i++) { const s = hd * i / (n - 1), o = g.path.at(s), j = i * 6; TMP[j] = o[0]; TMP[j + 1] = o[1]; TMP[j + 2] = 1; TMP[j + 3] = 19; TMP[j + 4] = s; TMP[j + 5] = a * (.7 + .45 * smooth(1 - (hd - s) / 260)); }
      strip(TMP, n, COL.jade, KIND.road); }
    for (const l of g.lights) {
      const u = (t - g.t0) - (l.s - 120) / g.v; if (u < 0) continue;
      const on = hd >= l.s, k = (RUSH.reduce ? 1 : Math.max(.02, backOut(u / .45))) * clamp(out / .5);
      if (on && !l.on) { l.on = true; l.onAt = t; emit('light', { x: l.x, y: l.y, i: l.i }); }
      const b = l.on ? 1 + .3 * Math.exp(-(t - l.onAt) * 5) : 1;
      W.yaw(l.x, l.y, 16 * k, 4 * k, 4 * k, 32 * k, l.a, COL.dark, .1, 1.5);
      W.yaw(l.x, l.y, 52 * k, 14 * k * b, 18 * k * b, 48 * k * b, l.a, COL.yolk, .12, 6);
      for (const [h, c, i] of [[66, COL.amber2, 0], [52, COL.cream, 1], [38, COL.jade2, 2]]) { const lit = on ? i === 2 : i === 1;
        W.yaw(l.x, l.y, h * k, 17.5 * k, 17.5 * k, 13 * k, 0, lit ? c : [c[0] * .32, c[1] * .32, c[2] * .32], lit ? 1 : 0, 9); }
      if (on) W.decal(l.x, l.y, 78, COL.jade2, .7 * clamp(out));
    }
    if (hd < g.path.L && t >= g.t0) {
      const o = g.path.at(hd), px = o[0], py = o[1], tx = o[3], ty = o[4];
      if (t - (g.pt || 0) > .09) { g.pt = t; emit('pass', { x: px, y: py, r: 110 }); }
      let hit = null;
      for (const b of blocks) if ((b.st === 'rest' || b.st === 'grow') && !b.popAt && Math.hypot(b.x - px, b.y - py) < 48) { hit = b; break; }
      if (hit) {
        const L = groupAt(hit.x, hit.y);
        if (L.length >= (g.need ?? CHAIN_MIN())) { chain(hit.x, hit.y, L); for (const f of fences) f.popAt = t + .1 + Math.hypot(f.x - hit.x, f.y - hit.y) / 260; }
        else for (const b of blocks) if (b.st === 'rest' && !b.popAt && Math.hypot(b.x - px, b.y - py) < 60) { const s = (b.x - px) * -ty + (b.y - py) * tx > 0 ? 1 : -1; tossBlock(b, tx * .7 - ty * s * .8, ty * .7 + tx * s * .8, 1); emit('toss', { x: b.x, y: b.y }); }
      }
      for (const f of fences) if (!f.popAt && Math.hypot(f.x - px, f.y - py) < 45) f.popAt = t;
    }
  }
  greens = greens.filter(g => t < g.end);
  // 公車專用道：路面標線＋兩排圓柱，把積木往兩邊推開
  for (const l of lanes) {
    const u = t - l.t0, a = smooth(u / .5) * clamp((l.end - t) / .6), hd = Math.min(l.path.L, u * 700), n = Math.max(2, Math.ceil(hd / 14));
    if (hd > 8) { for (let i = 0; i < n; i++) { const s = hd * i / (n - 1), o = l.path.at(s), j = i * 6; TMP[j] = o[0]; TMP[j + 1] = o[1]; TMP[j + 2] = 1.2; TMP[j + 3] = 15; TMP[j + 4] = s; TMP[j + 5] = a; } strip(TMP, n, COL.jade, KIND.road); }
    for (const p of l.posts) { const v = u - p.s / 700; if (v < 0) continue; const k = (RUSH.reduce ? 1 : Math.max(.02, backOut(v / .45))) * clamp((l.end - t) / .4); W.yaw(p.x, p.y, 7 * k, 5 * k, 5 * k, 14 * k, 0, p.i % 2 ? COL.cream : COL.yolk, .22, 2.5); }
    if (u < 1.4) for (const b of blocks) if (b.st === 'rest' && !b.popAt) { const q = l.path.near(b.x, b.y); if (q.d < 34 && q.s < hd) { const o = l.path.at(q.s), s = (b.x - o[0]) * -o[4] + (b.y - o[1]) * o[3] > 0 ? 1 : -1; tossBlock(b, -o[4] * s, o[3] * s, .72); emit('toss', { x: b.x, y: b.y }); } }
  }
  lanes = lanes.filter(l => t < l.end);
  // 加開班次：一隊小公車
  for (const c of convoys) {
    let alive = false;
    for (let i = 0; i < c.n; i++) {
      const s = (t - c.t0) * c.v - i * 50; if (s < 0 || s > c.path.L) { if (s < 0) alive = true; continue; }
      alive = true; const o = c.path.at(s), x = o[0], y = o[1], a = Math.atan2(o[4], o[3]), k = Math.min(1, s / 40, (c.path.L - s) / 40 + .02), hop = RUSH.reduce ? 0 : Math.abs(Math.sin(t * 9 + i)) * 2.4;
      toyBus(x, y, hop, a, k, i % 2 ? COL.yolk : COL.jade);
      const fx = x + Math.cos(a) * 18, fy = y + Math.sin(a) * 18;
      for (const b of blocks) if (b.st === 'rest' && !b.popAt && Math.hypot(b.x - fx, b.y - fy) < 30) { const sd = Math.sin(b.ph * 9) > 0 ? 1 : -1; tossBlock(b, Math.cos(a) * .7 - Math.sin(a) * sd, Math.sin(a) * .7 + Math.cos(a) * sd, 1); emit('toss', { x: b.x, y: b.y }); }
      if (!i && t - (c.pt || 0) > .12) { c.pt = t; emit('pass', { x, y, r: 90 }); }
    }
    if (!alive) c.done = true;
  }
  convoys = convoys.filter(c => !c.done);
  for (const v of waves) { const u = (t - v.t0) / (v.R / 300); if (u < 1) for (const [o, c] of [[0, COL.yolk], [.1, COL.jade2]]) if (u > o) W.decal(v.x, v.y, v.R * (u - o), c, .26 * (1 - u) * (1 - u), 1, 1); }
  waves = waves.filter(v => t - v.t0 < v.R / 300);
}
function toyBus(x, y, z, a, k, c){
  const cs = Math.cos(a), sn = Math.sin(a), at = (u, v) => [x + cs * u - sn * v, y + sn * u + cs * v];
  W.yaw(x, y, z + 10.5 * k, 34 * k, 12.5 * k, 14 * k, a, c, .12, 3.4);
  W.yaw(x, y, z + 13 * k, 29 * k, 13 * k, 5 * k, a, COL.dark, .05, 1.6);
  let p = at(16.2 * k, 0); W.yaw(p[0], p[1], z + 12.6 * k, 2.4 * k, 10.4 * k, 6 * k, a, COL.dark, .08, 1);
  W.yaw(x, y, z + 18 * k, 24 * k, 8 * k, 2.4 * k, a, COL.cream, .1, 1.2);
  for (const v of [-3.6, 3.6]) { p = at(17 * k, v * k); W.yaw(p[0], p[1], z + 6.4 * k, 2 * k, 2.6 * k, 2.6 * k, a, COL.yolk, .9, 1.3); }
  for (const u of [-10, 10]) for (const v of [-6, 6]) { p = at(u * k, v * k); W.yaw(p[0], p[1], z + 3.4 * k, 6.8 * k, 2.6 * k, 6.8 * k, a, COL.dark, 0, 1.2); }
  W.decal(x, y, 30 * k, [.02, .03, .05], .4);
}

/* 招式（演出和自由模式共用） */
const MOVE = {
  green(x, y, o = {}){
    const p = o.path || roadThrough(x, y, 1100), v = o.v || 330, g = { path: p, v, t0: RUSH.t, end: RUSH.t + p.L / v + 3.2, lights: [], need: o.need }; let i = 0;
    for (let s = 60; s < p.L - 20; s += 125) { const q = p.at(s), sd = i % 2 ? 1 : -1; g.lights.push({ s, i: i++, x: q[0] - q[4] * 21 * sd, y: q[1] + q[3] * 21 * sd, a: Math.atan2(q[4], q[3]) }); }
    greens.push(g); return g;
  },
  lane(x, y){
    const p = roadThrough(x, y, 760), l = { path: p, t0: RUSH.t, end: RUSH.t + 9, posts: [] }; let i = 0;
    for (let s = 10; s < p.L; s += 38) { const q = p.at(s); for (const d of [-1, 1]) l.posts.push({ s, i, x: q[0] - q[4] * 19 * d, y: q[1] + q[3] * 19 * d }); i++; }
    lanes.push(l); emit('lane', { x, y }); emit('hop', { x, y, radius: 260, power: .4 });
  },
  convoy(x, y, o = {}){ convoys.push({ path: o.path || roadThrough(x, y, 1400), t0: RUSH.t, v: 230, n: phone() ? 5 : 7 }); emit('convoy', { x, y }); },
  ribbon(x, y, o = {}){
    const p = o.path || roadThrough(x, y, 2000); p.p.forEach((q, i) => { q[2] = 30 + 16 * Math.sin(i * .05); });
    const t0 = RUSH.t; ribbons.push({ path: p, len: 760, push: 62, head: t => (t - t0) * 340, end: t0 + (p.L + 700) / 340 }); emit('merge', { x, y, small: true });
  },
  knot(x, y){ growPile(x, y, phone() ? 24 : 38, 1.6); emit('knot', { x, y }); },
  fence(x, y){
    const n = nearNode(x, y, 160), A = n ? arms(n) : [0, PI / 2, PI, -PI / 2], cx = n ? n.x : x, cy = n ? n.y : y;
    (A.length ? A : [0, PI]).forEach((a, i) => later(.12 * i, () => fences.push({ x: cx + Math.cos(a) * 46, y: cy + Math.sin(a) * 46, a: a + PI / 2, t0: RUSH.t })));
    later(.5, () => growPile(cx, cy, 10, .9)); emit('fence', { x, y });
  },
  rain(x, y){
    startRain(x, y, 420, 10);
    const near = NET.nodes.filter(n => Math.hypot(n.x - x, n.y - y) < 360);
    for (let i = 0; i < 4; i++) later(1.4 + i * 1.6, () => { const n = near.length ? pick(near) : { x: x + rnd(-250, 250), y: y + rnd(-250, 250) }; growPile(n.x, n.y, 11, 1.4); });
  },
  tower(x, y){ const T = buildTower(x, y, phone() ? 9 : 12, 3, 3.6, true); later(1, () => emit('brick', { x: T.x, y: T.y, radius: 170, speed: 70, mode: 'float', hold: 7 })); later(4.9, () => { T.sqAt = RUSH.t; emit('settle', { x: T.x, y: T.y }); emit('hop', { x: T.x, y: T.y, radius: 420, power: .7 }); shake(5, .6); }); },
  brick(x, y){ emit('brick', { x, y, radius: 330, speed: 190, mode: 'float', hold: 5.5, user: true }); waves.push({ x, y, t0: RUSH.t, R: 360 }); }
};

/* ================= 復原 ================= */
let restoreAt = null, restoreDur = 3;
function restore(dur){
  restoreAt = RUSH.t; restoreDur = dur;
  for (const r of ribbons) if (r.out == null && !r.keep) r.out = RUSH.t;
  for (const a of [greens, lanes]) for (const o of a) o.end = Math.min(o.end, RUSH.t + .8);
  jobs = [];
  emit('restore', { dur });
  if (RUSH.mode === 'free') later(dur * .55 + .6, () => { restoreAt = null; });   // 之後放的招不受影響
}

/* ================= 60 秒演出 ================= */
let Sc = null, cues = [], cueI = 0;
function makeScene(){
  const st = RUSH.stats, near = p => Math.hypot(p.x, p.y);
  // 高塔放在信義區裡、附近慢車最多的真實路口
  let best = null, bs = -1e9;
  for (const n of NET.nodes) {
    const d = Math.hypot(n.x, n.y); if (d > 750 || n.i % 2) continue;
    const A = arms(n); if (A.length < 3) continue;
    const s = st.slow.filter(b => Math.hypot(b.x - n.x, b.y - n.y) < 450).length * 1.2 + Math.min(4, A.length) * 1.5 - d / 260; if (s > bs) { bs = s; best = n; }
  }
  const T = best || nearNode(0, 0) || { x: 0, y: 0 };
  let name = '', nd = 1e9; for (const s of stopById.values()) { const q = xy([s.lng, s.lat]), d = Math.hypot(q[0] - T.x, q[1] - T.y); if (d < nd) { nd = d; name = s.name; } }
  // 附近的真實塞車點；不夠就補單台慢車，再不夠才用示範路口
  const far = p => Math.hypot(p.x - T.x, p.y - T.y), spots = [], add = (l, max, R) => { for (const p of l) if (spots.length < max && far(p) < R && far(p) > 75 && !spots.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 130)) spots.push(p); };
  const byNear = a => [...a].sort((p, q) => far(p) - far(q));
  add(byNear(st.jams), 6, 1700); add(byNear(st.slow), phone() ? 7 : 10, 1500);
  const real = spots.length; if (spots.length < 5) add(NET.nodes.filter(n => n.i % 7 === 0 && arms(n).length > 2).map(n => ({ x: n.x, y: n.y, n: 1 })), 6, 1000);
  Sc = { T, name, spots, real };
  // 匯流點：離高塔 1–1.6 公里、旁邊公車最多的地方
  const B = [...trackState.values()].map(s => { const q = xy(s.bus.pos); return { x: q[0], y: q[1], b: s.bus }; });
  let G = null, gs = -1; for (const n of NET.nodes) { const d = far(n); if (d < 950 || d > 1600 || n.i % 5) continue; const s = B.filter(b => Math.hypot(b.x - n.x, b.y - n.y) < 800).length; if (s > gs) { gs = s; G = n; } }
  G = G || nearNode(T.x - 1200, T.y + 500) || T; Sc.G = G;
  const TG = G.e ? tree(G, 5200) : null, th = [];
  if (TG) for (const b of B) { const n = nearNode(b.x, b.y, 160); if (!n) continue; const d = TG.D.get(n); if (d == null || d < 260 || d > 2600) continue; const w = walk(TG, n); if (w) th.push({ x: b.x, y: b.y, d, w: [[b.x, b.y, 0], ...nodePts(w.reverse())] }); }
  th.sort(() => Math.random() - .5); Sc.threads = th.slice(0, LIM().threads);
  // 光帶路線：匯流點 → 塞車點外圍 → 高塔前。走過的路變貴，才會繞著信義區跑一圈
  const used = new Map(), cost = (a, b, w) => w * (1 + 2.2 * (used.get(a.i < b.i ? a.i + '-' + b.i : b.i + '-' + a.i) || 0));
  let cur = G, pts = [], marks = [0]; const ang0 = Math.atan2(G.y - T.y, G.x - T.x);
  const way = [.9, 2.0, 3.2, 4.4, 5.4].map((a, i) => nearNode(T.x + Math.cos(ang0 + a) * (i % 2 ? 430 : 700), T.y + Math.sin(ang0 + a) * (i % 2 ? 430 : 700))).filter(Boolean);
  way.push(nearNode(T.x + Math.cos(ang0) * 130, T.y + Math.sin(ang0) * 130));
  const plen = p => p.reduce((s, q, i) => i ? s + Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) : 0, 0);
  for (const w of way) { if (!w || w === cur) { marks.push(plen(pts)); continue; } const tr = tree(cur, 1e9, cost), l = walk(tr, w); if (!l) { marks.push(plen(pts)); continue; }
    for (let i = 1; i < l.length; i++) { const k = Math.min(l[i].i, l[i - 1].i) + '-' + Math.max(l[i].i, l[i - 1].i); used.set(k, (used.get(k) || 0) + 1); }
    pts = pts.concat(nodePts(l).slice(pts.length ? 1 : 0)); marks.push(plen(pts)); cur = w; }
  if (pts.length < 2) { pts = [[T.x - 1200, T.y, 0], [T.x - 90, T.y, 0]]; marks = marks.map((_, i) => 1110 * i / 6); }
  let acc = 0; pts = pts.map((p, i) => { if (i) acc += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]); return [p[0], p[1], 40 + 17 * Math.sin(acc * .0068)]; });
  const LV = phone() ? 12 : 15; Sc.LV = LV; const H = LV * TS;
  const last = pts[pts.length - 1];
  if (RUSH.win === 'flow') {   // 繞著高塔往上爬 4 圈，從塔頂衝出去
    const a0 = Math.atan2(last[1] - T.y, last[0] - T.x), R = 98, turns = 4, hx = [];
    for (let i = 0; i <= turns * 28; i++) { const u = i / (turns * 28), a = a0 + u * turns * 2 * PI; hx.push([T.x + Math.cos(a) * R * (1 - .22 * u), T.y + Math.sin(a) * R * (1 - .22 * u), 16 + (H + 14) * u]); }
    pts = pts.concat(hx); marks.push(plen3(pts));
    const e = hx[hx.length - 1], dx = Math.cos(a0 + PI / 2), dy = Math.sin(a0 + PI / 2);
    for (let i = 1; i <= 30; i++) pts.push([e[0] + dx * i * 60, e[1] + dy * i * 60, e[2] + 60 * Math.sin(i / 30 * PI) + i * 7]);
  } else {                     // 塔不動：改走外圍，往外繞一大圈離開
    const ring = []; for (const a of [.8, 1.7, 2.6, 3.4]) { const n = nearNode(T.x + Math.cos(ang0 + a) * 640, T.y + Math.sin(ang0 + a) * 640); if (n) ring.push(n); }
    const far1 = nearNode(T.x + Math.cos(ang0 + 3.6) * 2300, T.y + Math.sin(ang0 + 3.6) * 2300); if (far1) ring.push(far1);
    let c = nearNode(last[0], last[1]); const ex = [];
    for (const n of ring) { if (n === c) continue; const l = walk(tree(c, 1e9, (a, b, w) => w * (Math.hypot(b.x - T.x, b.y - T.y) < 330 ? 3 : 1)), n); if (l) { ex.push(...nodePts(l).slice(1)); c = n; } }
    acc = 0; ex.forEach((p, i) => { if (i) acc += Math.hypot(p[0] - ex[i - 1][0], p[1] - ex[i - 1][1]); p[2] = 40 + 14 * Math.sin(acc * .0068); }); pts = pts.concat(ex); marks.push(plen3(pts));
  }
  Sc.path = new Path(pts, 8, 5); const sc = Sc.path.L / (plen3(pts) || 1); Sc.marks = marks.map(m => m * sc); Sc.H = H;
  // 分流繞路：兩條不同的路
  const p1 = nearNode(T.x + Math.cos(ang0 + 2) * 760, T.y + Math.sin(ang0 + 2) * 760), p2 = nearNode(T.x + Math.cos(ang0 + 5.2) * 760, T.y + Math.sin(ang0 + 5.2) * 760); Sc.split = [];
  if (p1 && p2 && p1 !== p2) { const u2 = new Set(); for (let k = 0; k < 3; k++) { const l = walk(tree(p1, 1e9, (a, b, w) => w * (u2.has(a.i) ? 5 : 1)), p2); if (!l) break; l.forEach(n => u2.add(n.i)); const q = nodePts(l); let s = 0; q.forEach((p, i) => { if (i) s += Math.hypot(p[0] - q[i - 1][0], p[1] - q[i - 1][1]); p[2] = 34 + 10 * Math.sin(s * .01 + k); }); Sc.split.push(new Path(q)); } }
}
const plen3 = p => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1], (p[i][2] || 0) - (p[i - 1][2] || 0)); return s; };
// 光帶頭的位置：單調的分段平滑
function headFn(K){ return t => { if (t <= K[0][0]) return K[0][1]; for (let i = 1; i < K.length; i++) if (t <= K[i][0]) { const u = (t - K[i - 1][0]) / (K[i][0] - K[i - 1][0]); return lerp(K[i - 1][1], K[i][1], lerp(u, smooth(u), .35)); } return K[K.length - 1][1]; }; }

function makeCues(){
  const T = Sc.T, m = Sc.marks, flow = RUSH.win === 'flow', C = cues = []; cueI = 0;
  const cue = (t, fn) => C.push({ t, fn });
  cue(0, () => { emit('phase', { name: 'open' }); say(`下班尖峰，${Sc.real ? '積木從現在真的在塞的地方冒出來' : '現在路上沒有塞車點，先用示範路口'}`, 5); tug(.5); });
  Sc.spots.forEach((s, i) => cue(1 + i * .6, () => growPile(s.x, s.y, Math.min(34, 13 + s.n * 6), 2.6)));
  cue(2.4, () => emit('duck', { x: T.x, y: T.y, radius: 1500, max: 95 }));   // 超高的樓先矮一截，才看得到路口
  cue(5, () => tug(.36));
  cue(8, () => { emit('phase', { name: 'wake' }); say('車流醒了：每條光絲都是一台正在路上的公車', 5); });
  Sc.threads.forEach((h, i) => cue(8.2 + 3.4 * i / Sc.threads.length, () => { const p = new Path(h.w), d = clamp(16.2 - RUSH.t, 3, 7.5) * rnd(.86, 1); threads.push({ path: p, x: h.x, y: h.y, t0: RUSH.t, d, len: 420, c: i % 3 ? COL.jade : COL.yolk }); emit('thread', { x: h.x, y: h.y, i }); }));
  const K = [[13.4, 0], [16, Math.min(700, m[1] * .6)], [19.4, m[1]], [23, m[2]], [27.5, m[3]], [31.5, m[4]], [36, m[5]], [47.4, m[6]]];
  if (flow) K.push([53.4, m[7]], [56.6, Sc.path.L]); else K.push([50.2, lerp(m[6], Sc.path.L, .16)], [57.5, Sc.path.L]);
  for (let i = 1; i < K.length; i++) K[i][1] = Math.max(K[i][1], K[i - 1][1] + 1);
  cue(13.4, () => { Sc.rib = { path: Sc.path, len: 950, head: headFn(K), keep: true, a: 1 }; ribbons.push(Sc.rib); emit('merge', { x: Sc.G.x, y: Sc.G.y }); glowOnce(.16); tug(.55); });
  cue(20, () => { emit('phase', { name: 'pull' }); say('積木擋路，還下起陣雨', 4); const s = Sc.spots.slice(0, 5); s.forEach((p, i) => later(i * .25, () => growPile(p.x + rnd(-60, 60), p.y + rnd(-60, 60), 20, 2.2))); const a = Sc.spots[0] || T; growPile(lerp(T.x, a.x, .5), lerp(T.y, a.y, .5), 26, 2); tug(.4); });
  cue(21, () => { startRain(T.x, T.y, 560, 10.5); });
  cue(24.4, () => { say('光帶分成三路繞過去', 3.4); const t0 = RUSH.t; Sc.split.forEach((p, i) => ribbons.push({ path: p, len: 520, w: .62, strands: 3, head: t => clamp((t - t0) / 5) * (p.L + 480), end: t0 + 5.1 })); tug(.52); });
  cue(29.4, () => {
    say('綠燈一路亮過去', 2.6);
    const L = blocks.filter(b => b.st === 'rest'), c = L.length ? L.reduce((a, b) => { const n = L.filter(o => Math.hypot(o.x - b.x, o.y - b.y) < 260).length; return n > a.n ? { n, x: b.x, y: b.y } : a; }, { n: -1 }) : { x: T.x, y: T.y };
    const p = roadThrough(c.x, c.y, 1300); Sc.green = MOVE.green(c.x, c.y, { path: p, v: 330, need: 1 }); Sc.burst = c; tug(.68);
  });
  cue(34.6, () => emit('duck', { x: T.x, y: T.y, radius: 1100, max: 42 }));
  cue(35, () => { emit('phase', { name: 'tower' }); say(`大打結：積木在「${Sc.name}」旁的路口越疊越高`, 5); Sc.tower = buildTower(T.x, T.y, Sc.LV, 4, 9.2, true); tug(.45); });
  cue(38.4, () => emit('brick', { x: T.x, y: T.y, radius: phone() ? 250 : 360, speed: 60, mode: 'float', lift: 58, hold: 99 }));
  cue(41, () => { say('附近的樓房和公車也變成積木，飄了起來', 4.2); tug(.26); });
  cue(45.6, () => { if (Sc.tower) Sc.tower.sqAt = RUSH.t; emit('settle', { x: T.x, y: T.y }); emit('hop', { x: T.x, y: T.y, radius: 700, power: .8 }); shake(6, .7); });
  if (flow) {
    cue(48, () => { emit('phase', { name: 'flow' }); say('光帶纏上高塔，一層一層解開', 4.6); Sc.rib.len = 1500; tug(.6); });
    for (let l = 0; l < Sc.LV; l++) cue(48.9 + 4.4 * l / Sc.LV, () => {
      const z = (l + .5) * BS; let n = 0;
      for (const b of blocks) if (b.tower === Sc.tower && b.lv === l && b.st !== 'dead') { b.st = 'dead'; n++; popConfetti(b.wx ?? b.x, b.wy ?? b.y, b.z, Math.round(LIM().perPop * 1.2), { power: 1.25, up: .6, g: 20, vt: 26, life: 1.5, size: .85 }); }
      if (n) emit('melt', { x: T.x, y: T.y, z, k: l / Sc.LV });
    });
    cue(53.3, () => { glowOnce(.3); shake(5, .8); emit('hop', { x: T.x, y: T.y, radius: 900, power: 1, speed: 420 }); waves.push({ x: T.x, y: T.y, t0: RUSH.t, R: 900 }); tug(.92); say('打結解開，車流贏了', 3); });
  } else {
    cue(48, () => { emit('phase', { name: 'jam' }); say('光帶推了推高塔，塔不動', 3.4); if (Sc.tower) Sc.tower.sqAt = RUSH.t + .4; });
    cue(49.6, () => { if (Sc.tower) { Sc.tower.sqAt = RUSH.t; Sc.tower.calm = true; } emit('settle', { x: T.x, y: T.y, big: true }); emit('hop', { x: T.x, y: T.y, radius: 800, power: 1 }); shake(8, .9); tug(.1); });
    cue(52, () => say('壅塞撐住了，車流改走外圍', 3.4));
  }
  cue(56, () => { emit('phase', { name: 'home' }); restore(3.2); });
  cue(56.6, () => { showCard(); emit('result', { win: RUSH.win }); });
  C.sort((a, b) => a.t - b.t);
}

/* ---------- 鏡頭：每一段給一個目標，實際鏡頭平滑追過去 ---------- */
let cam = null, shotI = -1, owning = false;
const along = (r, back) => { const o = r.path.at(Math.max(0, r.head(RUSH.t) - back)); return { x: o[0], y: o[1], a: Math.atan2(o[3], o[4]) / RAD }; };
function shots(){
  const T = Sc.T, G = Sc.G, s0 = Sc.spots[0] || T, mid = { x: (T.x + G.x) / 2, y: (T.y + G.y) / 2 }, b0 = Math.atan2(T.x - G.x, T.y - G.y) / RAD;
  // 看高塔時鏡頭中心往後退一點，塔才會在畫面正中
  const at = (p, zoom, pitch, bearing, back = 0) => ({ x: p.x + Math.sin(bearing * RAD) * back, y: p.y + Math.cos(bearing * RAD) * back, zoom, pitch, bearing });
  return [
    { t: 0, f: t => at(T, 14.55 + t * .05, 52, b0 - 30 + t * 3) },
    { t: 3.4, f: t => at(s0, 16.5, 64, b0 + 20 + (t - 3.4) * 6), k: 1.0 },
    { t: 8, f: t => at(mid, 15.05, 52, b0 - 12 + (t - 8) * 2.4), k: 1.1 },
    { t: 13.8, f: t => { const h = along(Sc.rib || { path: Sc.path, head: () => 0 }, 170); return at(h, 15.9, 66, h.a); }, k: .7 },
    { t: 20, f: t => at(T, 15.7, 62, b0 + 40 + (t - 20) * 5), k: .9 },
    { t: 24.4, f: t => at(T, 15.05, 50, b0 + 62 + (t - 24.4) * 4), k: .9 },
    { t: 29.4, f: t => { const g = Sc.green, o = g ? g.path.at(clamp((t - g.t0) * g.v, 0, g.path.L * .52)) : null; return at(o ? { x: o[0], y: o[1] } : T, 16.6, 66, o ? Math.atan2(o[3], o[4]) / RAD + 24 : b0); }, k: .6 },
    { t: 31.7, f: t => at(Sc.burst || T, 15.35 - (t - 31.7) * .06, 57, b0 + 110 + (t - 31.7) * 7), k: .55 },
    { t: 35.2, f: t => at(T, 16.3 - (t - 35.2) * .035, 68, b0 + 150 + (t - 35.2) * 8, 40 + (t - 35.2) * 5), k: 1 },
    { t: 47.6, f: t => at(T, 16.1, 66, b0 + 250 + (t - 47.6) * 13, 95), k: .8 },
    { t: 53.2, f: t => at(T, 15.35, 60, b0 + 322 + (t - 53.2) * 5, 40), k: .8 }
  ];
}
function director(dt){
  const S = Sc.shots; let i = 0; for (let j = 0; j < S.length; j++) if (RUSH.t >= S[j].t) i = j;
  const g = S[i].f(RUSH.t), dz = phone() ? -.55 : 0; g.zoom += dz;
  if (i !== shotI) { shotI = i; if (cam) cam.k = 1.9; }
  if (!cam) cam = { ...g, k: 1 };
  else {
    const base = S[i].k || .8; cam.k = lerp(cam.k, 1, 1 - Math.exp(-dt / .7));
    const k = 1 - Math.exp(-dt / (base * .62 * cam.k)), kb = 1 - Math.exp(-dt / (base * .85 * cam.k));
    for (const q of ['x', 'y', 'zoom', 'pitch']) cam[q] = lerp(cam[q], g[q], k);
    cam.bearing = turnTo(cam.bearing, g.bearing, kb);
  }
  owning = true; map.jumpTo({ center: ll(cam.x, cam.y), zoom: cam.zoom, pitch: Math.min(76, cam.pitch), bearing: cam.bearing }); owning = false;
}

/* ================= 畫面上的東西 ================= */
const css = document.createElement('style');
css.textContent = `
.rs-ui{position:fixed;inset:0;z-index:40;pointer-events:none;font-family:var(--sans);color:var(--ink);visibility:hidden}
.rs-ui.on,.rs-ui.done{visibility:visible}
body.rush .panel,body.rush .route,body.rush .info,body.rush .maplibregl-ctrl-top-right,body.rush .fxc-bar,body.rush .fxc-skip{opacity:0!important;pointer-events:none!important;visibility:hidden}
.rs-light{position:absolute;inset:0;opacity:0;background:radial-gradient(circle at 50% 55%,#FFF4D8 0,#FFE3A0 45%,transparent 85%)}
.rs-box{background:var(--panel-solid);border:1px solid var(--line);box-shadow:0 10px 26px -12px rgb(0 0 0 / .45)}
.rs-ui button{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 14px;border-radius:14px;
  background:var(--panel-solid);border:1px solid var(--line);color:var(--ink);font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;transition:transform .12s,background .15s,border-color .15s;-webkit-tap-highlight-color:transparent}
.rs-ui button:hover{background:var(--row)}
.rs-ui button:active{transform:translateY(1px) scale(.98)}
.rs-ui button:focus-visible{outline:3px solid #1FAE7F;outline-offset:2px}
.rs-ui button svg{width:18px;height:18px;flex:none}
.rs-top{position:absolute;top:calc(14px + env(safe-area-inset-top));left:14px;right:14px;display:none;align-items:flex-start;gap:10px}
.rs-ui.on .rs-top{display:flex}
.rs-tug{margin:0 auto;width:min(480px,100%);min-width:0;padding:10px 14px 9px;border-radius:18px}
.rs-tug-h{display:flex;justify-content:space-between;align-items:baseline;font-size:15px;font-weight:700}
.rs-tug-h small{font-weight:500;font-size:12px;color:var(--ink-2)}
.rs-bar{position:relative;height:14px;margin:7px 0 6px;border-radius:7px;overflow:hidden;background:#F2A33A}
.rs-bar i{position:absolute;inset:0;background:#1FAE7F;transform-origin:0 50%;transform:scaleX(.5);transition:transform 1s cubic-bezier(.3,1.5,.5,1)}
.rs-bar b{position:absolute;top:0;bottom:0;left:50%;width:6px;margin-left:-3px;background:#FFF1D2;transition:left 1s cubic-bezier(.3,1.5,.5,1)}
.rs-tug p{margin:0;font-size:12px;line-height:1.5;color:var(--ink-2)}
.rs-btns{display:flex;gap:8px;pointer-events:auto;flex:none}
.rs-pad{flex:none;visibility:hidden}
.rs-say{position:absolute;left:50%;bottom:calc(30px + env(safe-area-inset-bottom));transform:translate(-50%,12px);width:max-content;max-width:min(620px,calc(100vw - 32px));padding:11px 20px;border-radius:18px;font-size:clamp(15px,1.6vw,18px);font-weight:600;line-height:1.5;text-align:center;opacity:0;transition:opacity .35s,transform .35s cubic-bezier(.3,1.5,.5,1)}
.rs-say.on{opacity:1;transform:translate(-50%,0)}
.rs-dock{position:absolute;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%);display:none;pointer-events:auto;padding:12px;border-radius:22px;max-width:calc(100vw - 24px)}
.rs-ui.on.free .rs-dock{display:block}
.rs-hint{margin:0 4px 10px;font-size:13px;line-height:1.5;color:var(--ink-2);min-height:20px;text-align:center}
.rs-rows{display:flex;gap:14px;align-items:flex-end}
.rs-g{display:grid;gap:6px}
.rs-g > span{font-size:12px;font-weight:700;color:var(--ink-2);padding-left:4px;display:flex;align-items:center;gap:6px}
.rs-g > span::before{content:"";width:10px;height:10px;border-radius:3px;background:var(--g)}
.rs-g > div{display:flex;gap:6px}
.rs-dock button{padding:0 12px;border-radius:12px;background:var(--row)}
.rs-dock button:hover{border-color:var(--g,var(--ink-2))}
.rs-dock button[aria-pressed=true]{background:var(--g);border-color:var(--g);color:#1B1405}
.rs-dock button svg{color:var(--g)}.rs-dock button[aria-pressed=true] svg{color:inherit}
.rs-ui.free .rs-say{bottom:calc(150px + env(safe-area-inset-bottom))}
.rs-aim{position:absolute;left:50%;top:50%;width:46px;height:46px;margin:-23px;border-radius:14px;border:3px solid #FFC530;opacity:0;transition:opacity .2s}
.rs-aim.on{opacity:1}
.rs-card{position:absolute;left:50%;top:50%;width:min(420px,calc(100vw - 28px));max-height:calc(100dvh - 28px);overflow:auto;transform:translate(-50%,-46%) scale(.96);opacity:0;pointer-events:none;visibility:hidden;padding:22px;border-radius:26px;transition:opacity .3s,transform .4s cubic-bezier(.3,1.5,.5,1),visibility 0s .3s}
.rs-ui.done .rs-card{opacity:1;transform:translate(-50%,-50%);pointer-events:auto;visibility:visible;transition-delay:0s}
.rs-card:focus{outline:none}
.rs-card h2{margin:0;font-size:26px;line-height:1.3;font-weight:700}
.rs-card h2::before{content:"";display:block;width:56px;height:14px;border-radius:7px;background:var(--g);margin-bottom:12px}
.rs-card .sum{margin:4px 0 14px;font-size:14px;color:var(--ink-2)}
.rs-nums{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.rs-nums div{padding:12px 14px;border-radius:16px;background:var(--row)}
.rs-nums b{display:block;font:500 28px/1.15 var(--mono);font-variant-numeric:tabular-nums}
.rs-nums small{display:block;margin-top:2px;font-size:12.5px;line-height:1.5;color:var(--ink-2)}
.rs-card .rule{margin:14px 0 18px;font-size:13px;line-height:1.7;color:var(--ink-2)}
.rs-acts{display:flex;gap:8px;flex-wrap:wrap}
.rs-acts button{flex:1 1 auto;min-height:44px}
.rs-ui .rs-acts .pri{background:#1FAE7F;border-color:#1FAE7F;color:#04130F}
.rs-ui .rs-acts .pri:hover{background:#35BD8F}
.rs-two{display:grid;gap:8px}.rs-two .btn{width:100%;justify-content:center}
.rs-two .btn + .btn{background:var(--row);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}
@media (max-width:1180px){.rs-rows{flex-wrap:wrap;justify-content:center;gap:10px 14px}.rs-pad{display:none}.rs-tug{margin:0 auto 0 0}.rs-ui.free .rs-say{bottom:calc(230px + env(safe-area-inset-bottom))}}
@media (max-width:720px){
  .rs-ui button{min-height:44px}
  .rs-top{top:calc(10px + env(safe-area-inset-top));left:10px;right:10px;gap:8px}
  .rs-tug{padding:8px 12px}.rs-tug p{font-size:11.5px}
  .rs-btns{flex-direction:column}.rs-btns button{padding:0 12px}
  .rs-ui.free .rs-tug{display:none}.rs-ui.free .rs-btns{margin-left:auto}
  .rs-dock{left:10px;right:10px;bottom:calc(10px + env(safe-area-inset-bottom));transform:none;padding:10px;border-radius:20px}
  .rs-hint{margin-bottom:6px;font-size:12.5px}
  .rs-rows{display:grid;gap:8px}.rs-g{gap:4px}
  .rs-g > div{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}.rs-g:last-child > div{grid-template-columns:repeat(3,minmax(0,1fr))}
  .rs-dock button{padding:0 2px;font-size:12.5px;white-space:normal;text-align:center}.rs-dock button svg{display:none}
  .rs-say{bottom:calc(64px + env(safe-area-inset-bottom))}
  .rs-ui.free .rs-say{bottom:calc(292px + env(safe-area-inset-bottom))}
}
.rs-ui.play .rs-dock,.rs-ui.play .rs-aim{display:none!important}.rs-ui.play .rs-tug{display:block!important}.rs-ui.play .rs-bar i,.rs-ui.play .rs-bar b{transition-duration:.4s;transition-timing-function:linear}
@media (prefers-reduced-motion:reduce){.rs-ui *{transition:none!important}}`;
document.head.appendChild(css);

const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MOVES = [
  { id: 'green', g: 'flow', name: '綠燈連線', tip: '綠燈一路亮過去，碰到一大團積木會連鎖彈開', d: '<rect x="8" y="2.5" width="8" height="19" rx="4"/><circle cx="12" cy="7.5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="16.5" r="1.6" fill="currentColor"/>' },
  { id: 'lane', g: 'flow', name: '公車專用道', tip: '鋪一條專用道，把積木推到兩邊', d: '<path d="M7 21 9.5 3M17 21 14.5 3M12 5v3M12 11v3M12 17v3"/>' },
  { id: 'convoy', g: 'flow', name: '加開班次', tip: '一隊小公車沿路衝過去', d: '<rect x="3" y="6" width="18" height="11" rx="3"/><path d="M3 12h18M8 6v6M14 6v6"/><circle cx="7.5" cy="18" r="1.6"/><circle cx="16.5" cy="18" r="1.6"/>' },
  { id: 'ribbon', g: 'flow', name: '疏運光帶', tip: '光帶沿著真實道路掃過去', d: '<path d="M3 8c4-5 7 5 11 1s5-3 7-2M3 16c4-5 7 5 11 1s5-3 7-2"/>' },
  { id: 'knot', g: 'jam', name: '路口打結', tip: '在路口長出一大堆積木', d: '<rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/><rect x="8" y="3" width="8" height="8" rx="2"/>' },
  { id: 'fence', g: 'jam', name: '施工圍籬', tip: '把路口四邊圍起來', d: '<rect x="3" y="7" width="18" height="6" rx="1.5"/><path d="M8 7l-3 6M14 7l-3 6M20 7l-3 6M6 13v7M18 13v7"/>' },
  { id: 'rain', g: 'jam', name: '午後雷陣雨', tip: '下一場雨，附近會慢慢塞起來', d: '<path d="M7 14a4 4 0 0 1 .4-8 5.5 5.5 0 0 1 10.4 1.6A3.3 3.3 0 0 1 17.500 14zM8 17.500l-1 3M12.500 17.500l-1 3M17 17.500l-1 3"/>' },
  { id: 'tower', g: 'jam', name: '大塞車高塔', tip: '積木疊成高塔，旁邊的樓也會變積木', d: '<rect x="7" y="15" width="10" height="6" rx="1.5"/><rect x="8" y="9" width="8" height="6" rx="1.5"/><rect x="9.500" y="3" width="5" height="6" rx="1.5"/>' },
  { id: 'brick', g: 'city', name: '積木化', tip: '範圍裡的樓房和公車拆成小積木，再自己組回去', d: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="5" width="6" height="6" rx="1.5"/><rect x="5" y="14" width="6" height="6" rx="1.5"/><rect x="15" y="15" width="5" height="5" rx="1.5"/>' }
];
const GC = { flow: '#4CCB9F', jam: '#F2A33A', city: '#FFC530' };
const ui = document.createElement('div');
ui.className = 'rs-ui';
const btnsOf = g => MOVES.filter(m => m.g === g).map(m => `<button type="button" data-k="${m.id}" aria-pressed="false">${svg(m.d)}${m.name}</button>`).join('');
ui.innerHTML = `<div class="rs-light"></div>
<div class="rs-top"><div class="rs-pad" aria-hidden="true"></div>
  <div class="rs-tug rs-box"><div class="rs-tug-h"><span>車流</span><small></small><span>壅塞</span></div><div class="rs-bar" aria-hidden="true"><i></i><b></b></div><p></p></div>
  <div class="rs-btns"><button type="button" data-b="mute"></button><button type="button" data-b="skip">結束</button></div></div>
<div class="rs-say rs-box" role="status" aria-live="polite"></div><div class="rs-aim" aria-hidden="true"></div>
<div class="rs-dock rs-box" role="toolbar" aria-label="指揮交通"><p class="rs-hint" aria-live="polite"></p><div class="rs-rows">
  <div class="rs-g" style="--g:${GC.flow}"><span>車流</span><div>${btnsOf('flow')}</div></div>
  <div class="rs-g" style="--g:${GC.jam}"><span>壅塞</span><div>${btnsOf('jam')}</div></div>
  <div class="rs-g" style="--g:${GC.city}"><span>城市</span><div>${btnsOf('city')}<button type="button" data-a="restore">城市復原</button><button type="button" data-a="exit">結束</button></div></div></div></div>
<div class="rs-card rs-box" role="dialog" aria-labelledby="rsWin" tabindex="-1"></div>`;
document.body.appendChild(ui);
const $q = s => ui.querySelector(s), sayEl = $q('.rs-say'), muteBtn = $q('[data-b=mute]'), cardEl = $q('.rs-card'), hintEl = $q('.rs-hint'), aimEl = $q('.rs-aim'), lightEl = $q('.rs-light');
let sayT = 0;
function say(s, sec = 3){ clearTimeout(sayT); sayEl.textContent = s; sayEl.classList.add('on'); sayT = setTimeout(() => sayEl.classList.remove('on'), sec * 1000); }
function tug(p){ $q('.rs-bar i').style.transform = `scaleX(${p})`; $q('.rs-bar b').style.left = p * 100 + '%'; }
RUSH.muted = (() => { try { return localStorage.getItem('tp-rush-mute') === '1'; } catch (_) { return false; } })();
function syncMute(){
  muteBtn.innerHTML = svg('<path d="M11 5 6 9H3v6h3l5 4z"/>' + (RUSH.muted ? '<path d="m16 9.500 5 5M21 9.500l-5 5"/>' : '<path d="M15.500 8.500a5 5 0 0 1 0 7M18.500 5.500a9 9 0 0 1 0 13"/>'));
  muteBtn.setAttribute('aria-label', RUSH.muted ? '開啟聲音' : '關掉聲音'); muteBtn.setAttribute('aria-pressed', String(RUSH.muted));
}
syncMute();
muteBtn.addEventListener('click', () => { RUSH.muted = !RUSH.muted; try { localStorage.setItem('tp-rush-mute', RUSH.muted ? '1' : '0'); } catch (_) {} syncMute(); emit('mute', {}); });
$q('[data-b=skip]').addEventListener('click', () => stop(false));

function showCard(){
  const s = RUSH.stats, flow = RUSH.win === 'flow', forced = RUSH.win !== s.win;
  cardEl.style.setProperty('--g', flow ? '#1FAE7F' : '#F2A33A');
  cardEl.innerHTML = `<h2 id="rsWin">${flow ? '車流贏了' : '壅塞贏了'}</h2>
<p class="sum">${s.time} 開演時，路上有 ${s.n.toLocaleString('en-US')} 台公車、${s.jams.length} 個塞車點。</p>
<div class="rs-nums"><div><b>${s.avg.toFixed(1)}</b><small>平均時速（公里）</small></div><div><b>${s.stuck.toFixed(0)}%</b><small>時速不到 5 公里的車</small></div></div>
<p class="rule">判定方式：平均時速 ${RULE.avg} 公里以上，而且時速不到 5 公里的車少於 ${RULE.stuck}%，算車流贏；其他情況算壅塞贏。${forced ? '<br>這場是指定結局的測試，沒有照上面的數字判定。' : ''}</p>
<div class="rs-acts"><button type="button" class="pri" data-c="again">再看一次</button><button type="button" data-c="free">自己指揮</button><button type="button" data-c="close">關閉</button></div>`;
  sayEl.classList.remove('on');
  ui.classList.add('done'); setTimeout(() => cardEl.focus({ preventScroll: true }), 60);
}
function hideCard(){ ui.classList.remove('done'); }
cardEl.addEventListener('click', e => {
  const b = e.target.closest('[data-c]'); if (!b) return;
  const go = b.dataset.c; if (RUSH.running) stop(false); hideCard();
  if (go === 'again') start(); if (go === 'free') sandbox();
});

/* ---------- 自由模式的操作 ---------- */
let chosen = null, downAt = null;
function choose(id){
  chosen = id;
  for (const b of ui.querySelectorAll('[data-k]')) b.setAttribute('aria-pressed', String(b.dataset.k === id));
  const m = MOVES.find(k => k.id === id);
  hintEl.textContent = m ? `${m.tip}。點地圖就會放。` : '先選一招，再點地圖。';
  map.getCanvas().style.cursor = m ? 'crosshair' : '';
}
$q('.rs-dock').addEventListener('click', e => {
  const k = e.target.closest('[data-k]'), a = e.target.closest('[data-a]');
  if (k) {
    const byKey = e.detail === 0;   // 鍵盤：第一次 Enter 選招，再按一次放在畫面中央
    if (byKey && chosen === k.dataset.k) { const c = map.getCenter(); RUSH.cast(chosen, [c.lng, c.lat]); }
    else { choose(k.dataset.k); if (byKey) hintEl.textContent += '再按一次 Enter 會放在畫面中央的方框。'; }
    aimEl.classList.toggle('on', byKey);
  }
  if (a && a.dataset.a === 'restore') { restore(2.6); say('積木都飛回去了', 2.2); }
  if (a && a.dataset.a === 'exit') stop(false);
});
const box = map.getCanvasContainer();
box.addEventListener('pointerdown', e => { downAt = RUSH.running && RUSH.mode === 'free' && e.isPrimary ? [e.clientX, e.clientY] : null; }, true);
box.addEventListener('pointerup', e => {   // 只有沒拖動的一下才算出招，拖曳照常移動地圖
  if (!downAt || !chosen || !RUSH.running) return;
  const d = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]); downAt = null; if (d > 7) return;
  const r = box.getBoundingClientRect(), p = map.unproject([e.clientX - r.left, e.clientY - r.top]); aimEl.classList.remove('on');
  RUSH.cast(chosen, [p.lng, p.lat]);
}, true);
RUSH.cast = (id, p) => { if (!RUSH.running || RUSH.mode !== 'free' || !MOVE[id]) return; const q = xy(p); if (id === 'tower' || id === 'knot' || id === 'fence') emit('duck', { x: q[0], y: q[1], radius: 650, max: 80 });   // 高樓先蹲下，才看得到路口
  MOVE[id](q[0], q[1]); };
RUSH.restoreCity = d => restore(d || 2.6);

/* ================= 進場、退場、每一格 ================= */
let raf = 0, lastNow = 0, saved = null, waitT = 0, painted = [];
const DUSK = { background: ['background-color', '#37454D'], water: ['fill-color', '#2A6275'], waterway: ['line-color', '#2A6275'], landuse_residential: ['fill-color', '#3B4A52'], landuse_park: ['fill-color', '#2F5A4C'], landcover_wood: ['fill-color', '#2F5A4C'],
  highway_path: ['line-color', '#4C5B63'], highway_minor: ['line-color', '#56656E'], highway_major_casing: ['line-color', '#6B7A82'], highway_major_inner: ['line-color', '#62717A'], highway_major_subtle: ['line-color', '#62717A'], highway_motorway_casing: ['line-color', '#6B7A82'], highway_motorway_inner: ['line-color', '#62717A'], highway_motorway_subtle: ['line-color', '#62717A'] };
let sky0 = null;
const NIGHT_SKY = { 'sky-color': '#05090B', 'horizon-color': '#1A2A30', 'fog-color': '#0B1114', 'sky-horizon-blend': .6, 'horizon-fog-blend': .6, 'fog-ground-blend': .4 };
function dress(){   // 傍晚的顏色、藏起地圖文字
  if (!styleReady()) return;
  painted = [];
  for (const l of map.getStyle().layers) {
    if ((l.type === 'symbol' || l.id === 'bus-stops') && (l.layout?.visibility ?? 'visible') !== 'none') { map.setLayoutProperty(l.id, 'visibility', 'none'); painted.push([l.id, 'visibility', 'visible', 1]); }
    const d = base === 'night' && DUSK[l.id]; if (d) { painted.push([l.id, d[0], map.getPaintProperty(l.id, d[0])]); try { map.setPaintProperty(l.id, d[0], d[1]); } catch (_) {} }
  }
  if (base === 'night') try { const s = map.getSky && map.getSky(); if (s && s['sky-color'] !== '#5B8098') sky0 = s; map.setSky({ 'sky-color': '#5B8098', 'horizon-color': '#F3B273', 'fog-color': '#6E7F86', 'sky-horizon-blend': .75, 'horizon-fog-blend': .55, 'fog-ground-blend': .78 }); } catch (_) {}
  GLR.add();
}
function undress(){
  GLR.remove();
  if (styleReady()) for (const [id, k, v, lay] of painted) if (map.getLayer(id)) try { lay ? map.setLayoutProperty(id, k, v) : map.setPaintProperty(id, k, v); } catch (_) {}
  painted = [];
  if (base === 'night') try { map.setSky(sky0 || NIGHT_SKY); } catch (_) {}
}
// 演出時公車也分兩邊：順暢是翡翠、慢和停是琥珀（平常的紅藍配色結束後還原）
let busCol = null;
function busColors(on){
  if (on && !busCol) { busCol = {}; for (const [k, c] of [['go', COL.jade2], ['slow', COL.yolk], ['stop', COL.amber2]]) { busCol[k] = [...SPEED[k]]; SPEED[k].splice(0, 3, ...c.map(v => Math.round(v * 255))); } }
  else if (!on && busCol) { for (const k in busCol) SPEED[k].splice(0, SPEED[k].length, ...busCol[k]); busCol = null; }
  busView = busView.slice();   // 換一個新陣列，deck 才會重算顏色
}
function clearAll(){
  blocks = []; piles = []; confetti = []; fences = []; towers = []; jobs = []; waves = []; ribbons = []; threads = []; greens = []; lanes = []; convoys = []; clouds = null; rainState = null; restoreAt = null;
  big.n = small.n = strips.n = decals.n = 0; slowLeft = 0; shakeLeft = 0; shakeAmp = 0; flashA = 0; cam = null; shotI = -1; Sc = null; cues = []; cueI = 0;
}
function start(opt = {}){ enter('show', opt); }
function sandbox(){ enter('free', {}); }
function enter(mode, opt){
  if (window.BATTLE && BATTLE.running) return;   // 另一場對決還在演，先不開
  if (RUSH.running) stop(false);
  if (!buses.length || !styleReady()) { hintBusy(); return; }
  hideCard(); clearAll(); buildNet(); RUSH.play = opt && opt.play || null;
  RUSH.reduce = reduceMotion.matches; RUSH.mode = mode; RUSH.stats = readCity(); RUSH.log = [];
  const q = new URLSearchParams(location.search).get('rush'), force = opt && opt.win || q;
  RUSH.win = force === 'flow' || force === 'jam' ? force : RUSH.stats.win;
  saved = { base, flat, relief, panel: !$('panel').classList.contains('collapsed'), focus: document.activeElement,
    view: { center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() } };
  hideInfo(); if (selRoute) clearRoute(); if (popup) popup.remove();
  map.stop(); setPanel(false);
  if (relief) { $('relief').checked = false; setRelief(false); }
  if (flat) setFlat(false);
  document.body.classList.add('rush'); busNamesHidden = true; busColors(true);
  RUSH.running = true; RUSH.t = 0; RUSH.dt = 0; RUSH.rate = 1;
  ui.classList.add('on'); ui.classList.toggle('free', mode === 'free'); ui.classList.toggle('play', !!RUSH.play);
  meterT = -9; meterN = -1;
  const s = RUSH.stats; $q('.rs-tug p').textContent = `此刻全市公車平均時速 ${s.avg.toFixed(1)} 公里，${s.stuck.toFixed(0)}% 的車時速不到 5 公里`; tug(.5);
  if (base !== 'night') setBase('night'); else dress();
  emit('start', { mode });
  if (mode === 'show') { makeScene(); Sc.shots = shots(); makeCues(); emit('prep', { x: Sc.T.x, y: Sc.T.y, radius: 520 }); if (RUSH.reduce) still(); }
  else if (RUSH.play) RUSH.play.begin();
  else { choose('brick'); if (map.getZoom() < 14.8 || map.getPitch() < 40) map.easeTo({ zoom: Math.max(15.2, map.getZoom()), pitch: 60, duration: RUSH.reduce ? 0 : 1100 }); }
  if (!RUSH.play) $q('[data-b=skip]').focus({ preventScroll: true });
  waitT = performance.now(); lastNow = waitT; cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
}
function hintBusy(){ const el = document.getElementById('rsNote'); if (el) { el.hidden = false; setTimeout(() => { el.hidden = true; }, 4000); } }
// 減少動態效果：不演 60 秒，直接給一個安靜的畫面和結果
function still(){
  const T = Sc.T; Sc.still = true; cues = [];
  map.jumpTo({ center: ll(T.x, T.y), zoom: phone() ? 14.9 : 15.4, pitch: 58, bearing: -20 });
  Sc.spots.forEach(s => growPile(s.x, s.y, 14, 0));
  if (RUSH.win === 'jam') buildTower(T.x, T.y, Sc.LV, 4, 0, false);
  const L = Sc.marks[6]; ribbons.push({ path: Sc.path, len: RUSH.win === 'jam' ? 900 : 1300, head: () => L, keep: true });
  tug(RUSH.win === 'flow' ? .88 : .12); showCard(); emit('result', { win: RUSH.win, still: true });
}
function stop(done){
  if (!RUSH.running) return;
  RUSH.running = false; cancelAnimationFrame(raf);
  document.body.classList.remove('rush'); busNamesHidden = false; busColors(false); map.getCanvas().style.cursor = ''; map.getContainer().style.transform = ''; lightEl.style.opacity = 0;
  const pl = RUSH.play; RUSH.play = null; if (pl) pl.end();
  ui.classList.remove('on', 'free', 'play'); sayEl.classList.remove('on'); aimEl.classList.remove('on'); clearTimeout(sayT); chosen = null;
  if (!done) hideCard();
  emit('end', { done: !!done });
  undress(); clearAll();
  const s = saved; saved = null;
  if (s) {
    if (base !== s.base) setBase(s.base);
    if (s.flat) setFlat(true);
    if (s.relief) { $('relief').checked = true; setRelief(true); }
    map.stop(); map.easeTo({ ...s.view, duration: RUSH.reduce ? 0 : 1500, essential: true });
    if (s.panel) setPanel(true);
    if (!done && s.focus && s.focus.focus) s.focus.focus({ preventScroll: true });
  }
  TPFX.redraw();
}
Object.assign(RUSH, { start, stop, sandbox });
// 給 fx-rush-play.js（跟電腦對打）用的零件
RUSH.enterPlay = play => enter('free', { play });
RUSH.kit = { xy, ll, MOVE, NET, BS, later, nearNode, roadThrough, arms, tree, walk, Path, nodePts, pileSlots, addBlock, popBlock, startRain, buildTower, say, tug, shake, glowOnce, blocks: () => blocks, fences: () => fences, buildNet, $q,
  fence(x, y, a){ const f = { x, y, a, t0: RUSH.t }; fences.push(f); return f; } };
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (RUSH.running) { e.stopPropagation(); if (RUSH.play) RUSH.play.esc(); else stop(false); } else if (ui.classList.contains('done')) { hideCard(); }
}, true);

const cost = { avg: 0, max: 0 }; RUSH.cost = cost;
let meterT = -9, meterN = -1;
function frame(dtReal){
  if (slowLeft > 0) { slowLeft -= dtReal; RUSH.rate = lerp(RUSH.rate, slowLeft > .2 ? slowRate : 1, 1 - Math.exp(-dtReal / .1)); } else RUSH.rate = lerp(RUSH.rate, 1, 1 - Math.exp(-dtReal / .2));
  const dt = RUSH.dt = dtReal * RUSH.rate; RUSH.t += dt; clock += dt; const t = RUSH.t;
  if (RUSH.mode === 'show') while (cueI < cues.length && cues[cueI].t <= t) { const c = cues[cueI++]; try { c.fn(); } catch (e) { console.error('rush cue', c.t, e); } if (!RUSH.running) return; }
  for (let i = 0; i < jobs.length; i++) if (jobs[i].t <= t) { const j = jobs.splice(i--, 1)[0]; j.fn(); }
  if (RUSH.play) { RUSH.play.tick(dt, dtReal); if (!RUSH.running) return; }
  big.n = small.n = strips.n = decals.n = 0;
  updateJam(t, dt); updateSky(t); updateFlow(t, dt);
  for (const fn of brickFns) { try { fn(W, t, dt); } catch (e) { console.error('rush bricks', e); } }
  GLR.stamp();
  if (RUSH.mode === 'show' && Sc && !Sc.still) director(dtReal);
  if (shakeLeft > 0) { shakeLeft -= dtReal; const a = shakeAmp * Math.max(0, shakeLeft / shakeLen), w = performance.now() / 1000; map.getContainer().style.transform = shakeLeft > 0 ? `scale(${(1 + 2.4 * a / innerWidth).toFixed(4)}) translate(${(Math.sin(w * 41) * a).toFixed(1)}px,${(Math.cos(w * 33) * a).toFixed(1)}px)` : ''; if (shakeLeft <= 0) shakeAmp = 0; }
  if (RUSH.mode === 'free' && !RUSH.play && t - meterT > .3) {   // 自由模式的拉鋸條：看路上還有幾塊積木
    meterT = t; const n = blocks.filter(b => b.st === 'rest' || b.st === 'grow').length, go = greens.length + lanes.length + convoys.length + ribbons.length;
    tug(clamp(.62 + go * .06 - n / 260, .1, .9)); if (n !== meterN) { meterN = n; $q('.rs-tug p').textContent = n ? `現在路上有 ${n} 塊積木${n >= CHAIN_MIN() ? '，用綠燈連線試試' : ''}` : '路上沒有積木，車流順暢'; }
  }
  if (flashA > 0) { flashA = Math.max(0, flashA - dtReal * .9); lightEl.style.opacity = flashA.toFixed(3); }
}
function loop(now){
  if (!RUSH.running) return;
  raf = requestAnimationFrame(loop);
  const dtReal = clamp((now - lastNow) / 1000, 0, .1); lastNow = now;
  if (RUSH.mode === 'show' && RUSH.t === 0) {   // 等底圖和樓房載好再開演，最多等 4 秒
    if (Sc && !Sc.still) director(dtReal);
    if (now - waitT < 4000 && !(now - waitT > 500 && styleReady() && map.getLayer('rush-solid') && map.areTilesLoaded())) { if (!(Sc && Sc.still) && !sayEl.classList.contains('on')) say('準備開演…', 4); return; }
  }
  const c0 = performance.now();
  frame(dtReal);
  map.triggerRepaint();
  const c = performance.now() - c0; cost.avg = cost.avg * .96 + c * .04; cost.max = Math.max(cost.max * .995, c);
  if (RUSH.running && RUSH.mode === 'show' && Sc && !Sc.still && RUSH.t >= DUR) stop(true);
}
RUSH.debug = () => ({ t: +RUSH.t.toFixed(2), rate: +RUSH.rate.toFixed(2), blocks: blocks.length, piles: piles.length, confetti: confetti.length, big: big.n, small: small.n, strips: strips.n, decals: decals.n, ribbons: ribbons.length, nodes: NET.nodes.length, ms: +cost.avg.toFixed(2), maxMs: +cost.max.toFixed(1), scene: Sc && { name: Sc.name, T: [Math.round(Sc.T.x), Math.round(Sc.T.y)], G: Sc.G && [Math.round(Sc.G.x), Math.round(Sc.G.y)], spots: Sc.spots.length, real: Sc.real, threads: Sc.threads.length, L: Math.round(Sc.path.L), marks: Sc.marks.map(Math.round), split: Sc.split.length } });

TPFX.add({
  id: 'rush',
  init(){
    const el = TPFX.control(`<p class="label">尖峰對決（60 秒，有音效）</p><div class="rs-two"><button class="btn" type="button" id="rsShow">開打：車流對壅塞</button><button class="btn" type="button" id="rsFree">自己指揮</button></div><p class="hint" id="rsNote" hidden>公車資料還在讀取，等一下再按。</p>`);
    el.querySelector('#rsShow').addEventListener('click', () => start());
    el.querySelector('#rsFree').addEventListener('click', () => sandbox());
  },
  onStyle(){ if (RUSH.running) { dress(); emit('style', {}); } }
});
})();
