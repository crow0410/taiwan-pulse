/* 公車光軌：每台公車後面拖一條最近兩分鐘走過的路，顏色是當時的車速，車頭端粗亮、尾端收細淡出。
   一條線同時畫兩層：寬而淡的光暈，加上細而亮的線心（淺色底圖另加白邊，壓在馬路上才乾淨）。

   效能：軌跡切成一小段一小段，放在 GPU 的環狀緩衝區。車子每走十幾公尺才寫入一段，寫過就不再動，
   所以沒有「每秒重建整條路徑」的成本；每格只更新每台車最前面還在長的兩段。粗細、淡出、顏色都在著色器裡算。 */
(() => {
  const KEY = 'tp-trails';
  const KEEP = 120;            // 秒：畫最近兩分鐘
  const JUMP = 200;            // 公尺：一次跳這麼遠是重新定位，軌跡重來
  const lite = isPhone() || matchMedia('(pointer:coarse)').matches;
  const STEP = lite ? 18 : 12;               // 走幾公尺記一段
  const TURN = 12;                           // 轉彎超過幾度就提早記，彎道才圓
  const MAX_BUS = 2400, LIVE = MAX_BUS * 2;  // 每台車保留兩段「還在長」的
  const RING = lite ? 48000 : 110000;
  const F = 14, STRIDE = F * 4;              // 每段 14 個 float：前點、起點、終點、後點、兩端時間、兩端車速、路線、亂數
  const O = [121.53, 25.05];
  const t0 = performance.now() / 1000;
  const tracks = new Map();                  // 車號 → 目前的軌跡尾巴

  let on = (() => { try { return localStorage.getItem(KEY) !== '0'; } catch (_) { return true; } })();
  let now = 0, fadeIn = 0, tick = 0, liveN = 0, written = 0;
  const live = new Float32Array(LIVE * F), ring = new Float32Array(RING * F);

  const nowSec = () => performance.now() / 1000 - t0;
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return ((h >>> 0) % 1000) / 1000; };

  function put(a, i, ax, ay, bx, by, cx, cy, dx, dy, tb, tc, sb, sc, tr){
    i *= F;
    a[i] = ax; a[i + 1] = ay; a[i + 2] = bx; a[i + 3] = by; a[i + 4] = cx; a[i + 5] = cy; a[i + 6] = dx; a[i + 7] = dy;
    a[i + 8] = tb; a[i + 9] = tc; a[i + 10] = sb; a[i + 11] = sc; a[i + 12] = tr.route; a[i + 13] = tr.rnd;
  }

  // 每格：把車子現在的位置接到軌跡上。只有數字運算，不配置物件。
  function advance(dt){
    const k = 1 - Math.exp(-dt / 2.5);
    let n = 0;
    for (const b of buses) {
      if (!b.pos) continue;
      const x = b.pos[0] - O[0], y = b.pos[1] - O[1];
      let tr = tracks.get(b.id);
      if (!tr) { tr = { n: 0, ax: 0, ay: 0, bx: 0, by: 0, cx: 0, cy: 0, tb: 0, tc: 0, sb: 0, sc: 0, s: b.speed, az: 0, route: +b.route, rnd: hash(String(b.id)), seen: 0 }; tracks.set(b.id, tr); }
      tr.seen = now; tr.route = +b.route;
      tr.s += (b.speed - tr.s) * k;          // 車速約二十秒才更新一次，慢慢接過去，顏色才會沿路漸變
      const d = tr.n ? Math.hypot((x - tr.cx) * KX, (y - tr.cy) * KY) : 0;
      if (!tr.n || d > JUMP) { tr.n = 1; tr.cx = x; tr.cy = y; tr.tc = now; tr.sc = tr.s = b.speed; tr.az = b.az; continue; }
      if (d > STEP || (d > 5 && Math.abs(((b.az - tr.az) % 360 + 540) % 360 - 180) > TURN)) {
        if (tr.n > 1) put(ring, written++ % RING, tr.ax, tr.ay, tr.bx, tr.by, tr.cx, tr.cy, x, y, tr.tb, tr.tc, tr.sb, tr.sc, tr);
        if (tr.n > 1) { tr.ax = tr.bx; tr.ay = tr.by; } else { tr.ax = tr.cx; tr.ay = tr.cy; }
        tr.bx = tr.cx; tr.by = tr.cy; tr.tb = tr.tc; tr.sb = tr.sc;
        tr.cx = x; tr.cy = y; tr.tc = now; tr.sc = tr.s; tr.az = b.az;
        if (tr.n < 3) tr.n++;
      }
      if (n + 2 > LIVE) continue;
      if (tr.n > 1) put(live, n++, tr.ax, tr.ay, tr.bx, tr.by, tr.cx, tr.cy, x, y, tr.tb, tr.tc, tr.sb, tr.sc, tr);
      put(live, n++, tr.n > 1 ? tr.bx : tr.cx, tr.n > 1 ? tr.by : tr.cy, tr.cx, tr.cy, x, y, x, y, tr.tc, now, tr.sc, tr.s, tr);
    }
    for (let i = n; i < liveN; i++) live[i * F + 9] = -1e6;   // 這格沒用到的位置標成過期
    liveN = n;
  }

  const VS = `#version 300 es
#define SHADER_NAME fx-trail-vs
in vec2 iA; in vec2 iB; in vec2 iC; in vec2 iD; in vec4 iT; in vec2 iM;
uniform float fxNow; uniform float fxKeep; uniform vec2 fxWidth; uniform float fxSel; uniform float fxShare;
out float vSide; out float vHalf; out float vLife; out float vSpeed; out float vDim;
vec2 dir2(vec2 v, vec2 other){ float l = length(v); return l > 1e-9 ? v / l : other; }
void main(){
  bool end = gl_VertexID > 1;
  float side = (gl_VertexID & 1) == 0 ? -1. : 1.;
  float share = 1. - smoothstep(fxShare, fxShare + .08, iM.y);
  float life = clamp(1. - (fxNow - (end ? iT.y : iT.x)) / fxKeep, 0., 1.);
  if (fxNow - iT.y > fxKeep || share <= 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  vec2 A = project_position(vec3(iA, 0.)).xy, B = project_position(vec3(iB, 0.)).xy;
  vec2 C = project_position(vec3(iC, 0.)).xy, D = project_position(vec3(iD, 0.)).xy;
  vec2 mid = dir2(C - B, vec2(1., 0.));
  vec2 other = end ? dir2(D - C, mid) : dir2(B - A, mid);
  vec2 tangent = dot(other, mid) > -.2 ? normalize(other + mid) : mid;      // 急轉彎不做斜接，避免尖刺
  vec2 normal = vec2(-tangent.y, tangent.x);
  float miter = 1. / max(.55, dot(normal, vec2(-mid.y, mid.x)));
  vHalf = fxWidth.x * mix(.34, 1., pow(life, .7));
  vSide = side; vLife = life; vSpeed = end ? iT.w : iT.z;
  vDim = share * (fxSel < 0. || abs(iM.x - fxSel) < .5 ? 1. : .14);
  vec2 p = (end ? C : B) + normal * side * miter * project_pixel_size(vHalf);
  geometry.position = vec4(p, 0., 1.);
  gl_Position = project_common_position_to_clipspace(geometry.position);
}`;
  // 車速 → 顏色：5 和 15 附近漸變；中間點往亮處拉，黃接藍時才不會變成髒綠
  const FS = `#version 300 es
#define SHADER_NAME fx-trail-fs
precision highp float;
in float vSide; in float vHalf; in float vLife; in float vSpeed; in float vDim;
uniform vec2 fxWidth; uniform vec3 fxStop; uniform vec3 fxSlow; uniform vec3 fxGo; uniform float fxDark; uniform float fxAlpha;
out vec4 fragColor;
vec3 blend(vec3 a, vec3 b, float k){ return mix(mix(a, b, k), vec3(1.), .5 * k * (1. - k)); }
void main(){
  float px = abs(vSide) * vHalf, aa = max(fwidth(vSide * vHalf), .001);
  float taper = vHalf / fxWidth.x, core = fxWidth.y * taper;
  vec3 col = vSpeed < 10. ? blend(fxStop, fxSlow, smoothstep(3.5, 6.5, vSpeed)) : blend(fxSlow, fxGo, smoothstep(13., 17., vSpeed));
  float head = smoothstep(.72, 1., vLife), fade = smoothstep(0., .5, vLife);
  float halo = 1. - smoothstep(core * .6, vHalf, px); halo *= halo;
  float line = 1. - smoothstep(core - aa * .6, core + aa * .6, px);
  float edge = (1. - fxDark) * (1. - smoothstep(core + taper * 1.1 - aa * .6, core + taper * 1.1 + aa * .6, px));   // 淺色底圖的白邊
  vec3 lineCol = mix(col, vec3(1.), fxDark * (.12 + .38 * head));
  float ha = halo * fade * mix(.42 + .16 * head, .26 + .2 * head, fxDark), ea = edge * fade * .85, la = line * mix(fade * .9, 1., head * .6);
  vec3 c = col * ha; float a = ha;
  c = mix(c, vec3(1.), ea); a = mix(a, 1., ea);
  c = mix(c, lineCol, la); a = mix(a, 1., la);
  a *= fxAlpha * vDim; if (a < .004) discard;
  fragColor = vec4(c / max(mix(mix(ha, 1., ea), 1., la), .001), a);
}`;

  class TrailLayer extends deck.Layer {
    initializeState(){
      const device = this.context.device;
      const buf = device.createBuffer({ id: 'fx-trails-buf', byteLength: (LIVE + RING) * STRIDE, usage: luma.Buffer.VERTEX | luma.Buffer.COPY_DST });
      const f = (attribute, format, byteOffset) => ({ attribute, format, byteOffset });
      const model = new luma.Model(device, {
        id: 'fx-trails-model', ...this.getShaders({ vs: VS, fs: FS, modules: [deck.project32] }),
        bufferLayout: [{ name: 'seg', stepMode: 'instance', byteStride: STRIDE, attributes: [
          f('iA', 'float32x2', 0), f('iB', 'float32x2', 8), f('iC', 'float32x2', 16), f('iD', 'float32x2', 24), f('iT', 'float32x4', 32), f('iM', 'float32x2', 48)] }],
        attributes: { iA: buf }, topology: 'triangle-strip', vertexCount: 4, isInstanced: true, instanceCount: 0
      });
      this.setState({ model, buf, done: Math.max(0, written - RING) });
    }
    finalizeState(ctx){ this.state.buf && this.state.buf.destroy(); super.finalizeState(ctx); }
    upload(){
      const s = this.state;
      if (liveN) s.buf.write(live.subarray(0, Math.max(liveN, s.liveN || 0) * F), 0);
      s.liveN = liveN;
      if (written - s.done > RING) s.done = written - RING;
      while (s.done < written) {               // 只傳新寫入的那幾段；繞回開頭時分兩次
        const from = s.done % RING, n = Math.min(written - s.done, RING - from);
        s.buf.write(ring.subarray(from * F, (from + n) * F), (LIVE + from) * STRIDE);
        s.done += n;
      }
    }
    draw(){
      const { model } = this.state, p = this.props;
      if (this.state.tick !== tick) { this.state.tick = tick; this.upload(); }
      model.setInstanceCount(LIVE + Math.min(written, RING));
      model.setUniforms(p.u);
      model.draw(this.context.renderPass);
    }
  }
  TrailLayer.layerName = 'FxTrailLayer';
  TrailLayer.defaultProps = { u: { type: 'object', value: {}, compare: false } };

  const rgb = c => [c[0] / 255, c[1] / 255, c[2] / 255];
  // 淺色底圖上同樣的紅黃藍要再飽和一點才站得住
  const LIGHT = { stop: [226, 58, 48], slow: [240, 158, 16], go: [28, 122, 226] };
  const lerp = (z, a, b, x, y) => x + (y - x) * Math.max(0, Math.min(1, (z - a) / (b - a)));

  if (!document.getElementById('fx-ctl-css')) {
    const css = document.createElement('style');
    css.id = 'fx-ctl-css';
    css.textContent = `.fx-item .check.fx-ctl{align-items:center;min-height:36px;margin:0;font-size:13px;color:var(--ink)}
.fx-item .check.fx-ctl input{margin:0;width:18px;height:18px}
.fx-item .check.fx-ctl small{display:block;font-size:12px;line-height:1.4;color:var(--ink-2)}
.fx-item .check.fx-ctl:has(input:disabled){opacity:.5}
@media (max-width:720px),(pointer:coarse){.fx-item .check.fx-ctl{min-height:44px}}`;
    document.head.appendChild(css);
  }

  TPFX.add({
    id: 'trails',
    init(){
      const el = TPFX.control(`<label class="check fx-ctl" for="fxTrails"><input type="checkbox" id="fxTrails" ${on ? 'checked' : ''}><span>公車光軌<small>最近兩分鐘走過的路，顏色是車速</small></span></label>`);
      const only = TPFX.control(`<label class="check fx-ctl" for="fxOnlyTrails"><input type="checkbox" id="fxOnlyTrails"><span>只看光軌，不畫公車</span></label>`).querySelector('input');
      const sync = () => { only.disabled = !on; if (!on) only.checked = false; busIconsHidden = on && only.checked; TPFX.redraw(); };
      el.querySelector('input').addEventListener('change', e => {
        on = e.target.checked;
        try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (_) {}
        fadeIn = 0; sync();
      });
      only.addEventListener('change', sync);
      sync();
    },
    frame(_, dt){
      now = nowSec();
      advance(dt || 1 / 30);
      tick++;
      if (fadeIn < 1) fadeIn = Math.min(1, fadeIn + .05);
    },
    onBuses(){ for (const [id, tr] of tracks) if (now - tr.seen > 30) tracks.delete(id); },
    under(ctx){
      if (!on || !showBus || !liveN) return null;
      const dark = ctx.base !== 'streets', z = ctx.zoom, C = dark ? SPEED : LIGHT;
      // 線心 0.8 → 3.6 px、外緣 2.4 → 12.6 px（半寬）；拉遠時線細、光暈收掉、只畫一部分車，免得整片糊在一起
      const core = z < 14 ? lerp(z, 10.5, 14, .8, 1.7) : lerp(z, 14, 18, 1.7, 3.6);
      const half = core + (z < 14 ? lerp(z, 10.5, 14, 1.6, 5) : lerp(z, 14, 18, 5, 9)) * (lite ? .75 : 1);
      const share = Math.min(lerp(z, 10, 12, .4, 1), lite ? lerp(z, 11, 13.5, .5, 1) : 1);
      return new TrailLayer({
        id: 'fx-trails', beforeId: 'st-label', data: [], pickable: false,
        coordinateSystem: deck.COORDINATE_SYSTEM.LNGLAT_OFFSETS, coordinateOrigin: O,
        parameters: { depthWriteEnabled: false, cullMode: 'none' },
        u: { fxNow: now, fxKeep: KEEP, fxWidth: [half, core], fxSel: ctx.sel ? +selRoute : -1, fxShare: ctx.sel ? 1 : share,
          fxStop: rgb(C.stop), fxSlow: rgb(C.slow), fxGo: rgb(C.go), fxDark: dark ? 1 : 0, fxAlpha: fadeIn * (dark ? .92 : 1) }
      });
    },
    // 測試用
    get stats(){ return { live: liveN, written, ring: RING, tracks: tracks.size }; }
  });
})();
