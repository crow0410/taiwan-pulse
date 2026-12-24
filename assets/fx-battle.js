/* 信義區對決：五條悟（藍色光球）對宿儺（紅色光球），在真實的台北街區打 60 秒。
   致敬《咒術迴戰》（芥見下々）的學校作業，非官方、非營利；角色只用光球表示，畫面、配樂與音效都是程式自己產生的。
   這個檔案是核心：時間軸、角色走位、鏡頭、慢動作、震動、閃光、字幕、略過與靜音。
   招式畫面（fx-battle-moves.js）、城市破壞（fx-battle-city.js）、音效（fx-battle-audio.js）
   都只透過下面的 BATTLE 介面溝通，彼此不直接呼叫。

   ================= BATTLE 介面 =================
   BATTLE.running        正在播放（true / false）
   BATTLE.t              戰鬥時間（秒，0–60，已含慢動作）
   BATTLE.rate           目前時間倍率（1 = 正常，慢動作時 < 1）
   BATTLE.dt             這一格前進的戰鬥時間（秒）
   BATTLE.dur            總長 60
   BATTLE.reduce         使用者開了「減少動態效果」：不震動、不強閃，招式照演但收斂
   BATTLE.chars.blue / .red   角色狀態，每格更新：
       { pos:[lng,lat,z公尺], vel:[東m/s,北m/s,上m/s], speed, facing(度,北=0順時針),
         visible, alpha(0–1), pose:'idle'|'dash'|'attack'|'guard'|'charge'|'hurt'|'domain', name, color:[r,g,b] }
   BATTLE.on(name, fn)   訂閱事件；fn(payload)。所有事件見下方 CUES 表
   BATTLE.emit(name, p)  發事件（核心用；子模組也可以發自己的次級事件，名稱加前綴，例如 'city:collapse'）
   BATTLE.addLayers(fn, where)  where = 'under'（在公車下方）或 'over'（最上層）。
                         fn(ctx) 回傳 deck.gl layer、layer 陣列或 null。ctx 是 TPFX 的 ctx 再加 { t, dt, running }。
                         layer id 請用模組前綴：'bm-…'（招式）、'bc-…'（城市）
   BATTLE.shake(px, sec) 畫面震動　BATTLE.flash([r,g,b], sec, 強度0–1) 全畫面閃光　BATTLE.slowmo(rate, sec)
   BATTLE.off(p, east, north)  經緯度 p 往東、往北偏移幾公尺，回傳新 [lng,lat]
   BATTLE.dist(a, b)     兩點距離（公尺）
   BATTLE.CUES           完整時間表（唯讀），方便子模組預先準備

   事件（payload 欄位）：
     start {}                          按下「開打」的那一刻（在 click 裡同步發出，音效可以在這裡建立 AudioContext）
     phase {name, title}               進入新段落：intro / probe / chase / ultimate / domain / finale
     appear {side, pos}                角色現身
     barrier {side, pos, radius, dur}  藍方的球形屏障
     slash {side, a, b, blocked}       紅方斬擊，a→b 是刀痕兩端 [lng,lat,z]；blocked = 被屏障擋下
     cut {path:[[lng,lat]…], width}    斬擊落在城市：沿 path 切開樓房，寬 width 公尺
     fire {side, a, b, dur}            紅方火焰箭，dur 秒後在 b 命中
     impact {pos, power, by}           命中點（power 0–1）；by = 'fire' 表示火焰箭命中
     dustExplode {pos, radius, power, dur}  粉塵爆炸：火焰箭打中一大片懸浮／堆積的碎粒（開放碎域切出來的房屋、公車碎塊），
                                       整片碎粒被點燃連鎖爆開。核心在 impact(by:'fire') 時呼叫
                                       BATTLE.city.dust(pos, 900)：城市模組回傳 null（碎粒不夠）或
                                       {n 碎粒數, center:[lng,lat] 碎粒重心, radius 碎粒分布半徑m, power 0–1}，
                                       有回傳就發這個事件（radius 會再放大成爆炸範圍）
     shockwave {pos, radius, power}    衝擊波：往外擴的環；城市模組讓公車被推、柱子倒
     clash {pos, power}                兩人近身互擊
     pull {side, pos, radius, dur}     藍方吸引：周圍東西往 pos 吸
     push {side, pos, radius, power}   藍方斥力：一次爆開
     charge {side, pos, dur}           蓄力（紫色光束前）
     aka {side, b, dur}                赫：紅色能量凝聚後彈射到 b，接著由 push 引爆
     cleave {side, pos, size}          捌：網狀斬
     blackflash {pos, power}           黑閃
     heal {side, dur}                  反轉術式
     call {side, pre, name}            出招時的大字（只有核心用）
     hold {pos, until}                 蒼：讓場上的蒼撐到赫飛到
     fuse {pos, red, dur}              蒼和赫撞在一起，繞著彼此旋進、合成茈
     purple {pos, radius, dur}         合成的茈在原地炸開，範圍內全部抹掉
     beam {side, a, b, width, dur}     紫色光束 a→b；城市模組把沿線 width 寬的樓壓平
     slowmo {rate, dur}                慢動作開始
     domain {side, kind, pos, radius, dur}   領域展開。kind：
                                       'dome' 藍方星空圓頂、'cage' 紅方紅黑斬擊圓頂、
                                       'void' 黑色圓球（吞光的黑球，邊緣有吸積光環）、
                                       'open' 開放式碎域（沒有牆，半徑內的房屋被切成細小顆粒）
     domainClash {pos, dur}            兩個領域交界持續擠壓
     finale {pos}                      最後一擊與白光
     vanish {side}                     角色消失
     restore {dur}                     城市開始復原（樓房長回、公車回位、柱子立起）
     end {skipped}                     播完或被略過；每個模組都要在這裡清掉自己的狀態
   每個事件的 payload 都另外帶：at（事件的戰鬥時間，秒）、src（'script' 劇本 / 'sandbox' 自由模式）。
   自由模式（BATTLE.mode === 'sandbox'）：沒有時間表、鏡頭由使用者控制，使用者選招式後點地圖放；
   事件不在 CUES 裡，請一律以 payload.at 為準，不要因為對不到 CUES 就丟掉。同一招可能重複、重疊、在任何地點出現；
   restore 之後還可能繼續被破壞。
   =================================================== */
(() => {
  const DUR = 60;
  const P = {   // 信義區的地點
    b101:   [121.5645, 25.0340],
    blue0:  [121.5676, 25.0333],   // 101 東側，松智路一帶
    red0:   [121.5611, 25.0349],   // 101 西側，信義廣場一帶
    cityHall: [121.5650, 25.0411], // 市政府站，忠孝東路
    sunYat: [121.5575, 25.0414],   // 國父紀念館站
    dunhua: [121.5490, 25.0415],   // 忠孝敦化站
    beamEnd: [121.5260, 25.0420]   // 光束往西一路掃到忠孝新生附近
  };
  const KXm = () => KX, KYm = () => KY;
  const off = (p, e, n) => [p[0] + e / KXm(), p[1] + n / KYm()];
  const dist = (a, b) => Math.hypot((a[0] - b[0]) * KXm(), (a[1] - b[1]) * KYm());
  const at = (p, z) => [p[0], p[1], z];

  /* ---------- 角色走位關鍵格：[秒, lng, lat, 高度m] ---------- */
  const ch = (t, p, z) => [t, p[0], p[1], z];
  const KEYS = {
    blue: [
      ch(0, P.blue0, 0), ch(1.2, P.blue0, 90), ch(8, off(P.blue0, -40, 10), 95), ch(12, off(P.blue0, -60, 0), 100),
      ch(14, off(P.blue0, -160, 30), 85), ch(17.5, off(P.blue0, -120, 220), 80),
      ch(19, off(P.cityHall, 120, 20), 70), ch(21, off(P.cityHall, -260, 0), 60), ch(24, off(P.sunYat, 300, -25), 65),
      ch(27, off(P.sunYat, -60, 30), 70), ch(30, off(P.dunhua, 380, -20), 60), ch(32, off(P.dunhua, 520, 10), 80),
      ch(36, off(P.dunhua, 470, 10), 120), ch(40, off(P.dunhua, 460, 10), 130), ch(44, off(P.dunhua, 400, 160), 140),
      ch(46, off(P.dunhua, 380, 250), 150), ch(55, off(P.dunhua, 330, 220), 150), ch(57, off(P.dunhua, 200, 120), 120), ch(60, off(P.dunhua, 200, 120), 120)
    ],
    red: [
      ch(0, P.red0, 0), ch(2.4, P.red0, 80), ch(8, off(P.red0, 20, -10), 85), ch(12, off(P.red0, 120, 0), 90),
      ch(14, off(P.red0, 80, 10), 85), ch(16, off(P.red0, -40, 40), 95), ch(18, off(P.cityHall, -60, -10), 75),
      ch(21, off(P.cityHall, -380, 15), 65), ch(24, off(P.sunYat, 140, 20), 60), ch(27, off(P.sunYat, -260, -20), 70),
      ch(30, off(P.dunhua, 180, 15), 65), ch(32, off(P.dunhua, 0, 0), 80), ch(35, off(P.dunhua, 160, 0), 85),
      ch(36, off(P.dunhua, -120, 0), 110), ch(39.6, off(P.dunhua, -60, 0), 100), ch(40.4, off(P.dunhua, -60, -60), 260),
      ch(44, off(P.dunhua, -260, -180), 150), ch(46, off(P.dunhua, -300, -230), 150), ch(55, off(P.dunhua, -250, -200), 150),
      ch(57, off(P.dunhua, -100, -60), 120), ch(60, off(P.dunhua, -100, -60), 120)
    ]
  };
  const POSE = {
    blue: [[0, 'idle'], [8, 'guard'], [12.4, 'idle'], [14, 'attack'], [15, 'idle'], [18, 'dash'], [32, 'charge'], [35.5, 'attack'], [37, 'charge'], [40, 'attack'], [42, 'idle'], [45, 'domain'], [55, 'attack'], [56, 'hurt']],
    red:  [[0, 'idle'], [8, 'attack'], [12.6, 'idle'], [14.2, 'hurt'], [15.5, 'idle'], [18, 'dash'], [32, 'hurt'], [36, 'idle'], [40, 'dash'], [42, 'idle'], [45, 'domain'], [55, 'attack'], [56, 'hurt']]
  };
  const NAMES = { blue: '五條悟', red: '宿儺' };
  const COLOR = { blue: [120, 190, 255], red: [255, 70, 60] };

  /* ---------- 時間表 ---------- */
  const B = () => BATTLE.chars.blue.pos, R = () => BATTLE.chars.red.pos;
  const CUES = [];
  const cue = (t, name, p) => CUES.push({ t, name, p });
  cue(0, 'phase', { name: 'intro', title: '信義區・101 兩側' });
  cue(1.0, 'appear', { side: 'blue', pos: () => B() });
  cue(2.2, 'appear', { side: 'red', pos: () => R() });
  const call = (t, side, pre, name) => cue(t, 'call', { side, pre, name });
  cue(8, 'phase', { name: 'probe', title: '第一回合　無下限' });
  call(8, 'blue', '術式', '無下限'); call(9.6, 'red', '術式', '解'); call(12.1, 'red', '竈', '開'); call(13.2, 'blue', '術式反轉', '赫');
  cue(13.3, 'aka', { side: 'blue', dur: .7, b: () => [...off(R(), 30, 0), R()[2]] });
  cue(8, 'barrier', { side: 'blue', pos: () => B(), radius: 70, dur: 4.6 });
  [8.2, 8.8, 9.3, 9.7, 10.4, 11.2].forEach((t, i) => {
    const miss = i === 2 || i === 4;
    cue(t, 'slash', { side: 'red', blocked: !miss, a: () => { const b = B(); const s = i % 2 ? 1 : -1; return [...off(b, -60, s * 70), b[2] + 50]; },
      b: () => { const b = B(); const s = i % 2 ? -1 : 1; return [...off(b, miss ? 260 : 20, s * (miss ? 200 : 60)), b[2] - 60]; } });
    if (miss) cue(t + .08, 'cut', { width: 14, path: () => { const b = B(); const s = i % 2 ? -1 : 1; return [off(b, 0, s * 20), off(b, 420, s * 320)]; } });
  });
  cue(12.2, 'fire', { side: 'red', dur: .55, a: () => R(), b: () => [...off(B(), -20, 0), B()[2]] });
  cue(12.75, 'impact', { pos: () => B(), power: .6, by: 'fire' });
  cue(12.75, 'shockwave', { pos: () => B(), radius: 320, power: .5 });
  cue(14, 'push', { side: 'blue', pos: () => [...off(R(), 30, 0), R()[2]], radius: 380, power: .8 });
  cue(14.05, 'shockwave', { pos: () => off(R(), 30, 0), radius: 520, power: .8 });
  cue(18, 'phase', { name: 'chase', title: '第二回合　忠孝東路' });
  [[21, .6], [24, .7], [27, .8], [30, 1]].forEach(([t, pw]) => {
    cue(t, 'clash', { pos: () => mid(), power: pw });
    cue(t + .02, 'shockwave', { pos: () => mid(), radius: 220 + pw * 200, power: pw });
  });
  call(25.5, 'red', '術式', '捌'); cue(25.6, 'cleave', { side: 'red', size: 170, pos: () => off(R(), 210, -40) });
  call(29.9, 'red', '', '黑閃'); cue(30, 'blackflash', { pos: () => mid(), power: 1 });
  [22.5, 28.4].forEach(t => cue(t, 'slash', { side: 'red', blocked: false,
    a: () => [...off(R(), 30, 90), R()[2] + 30], b: () => [...off(R(), 260, -140), 0] }));
  [22.6, 25.7, 28.5].forEach(t => cue(t, 'cut', { width: 12, path: () => [off(R(), 60, 60), off(R(), 300, -160)] }));
  cue(32, 'phase', { name: 'ultimate', title: '第三回合　蒼、赫、茈' });
  call(32, 'blue', '術式順轉', '蒼'); call(34.6, 'blue', '術式反轉', '赫'); call(39.2, 'blue', '虛式', '茈');
  cue(34.7, 'aka', { side: 'blue', dur: .8, b: () => [...off(R(), 40, 0), 60] });
  call(42.6, 'red', '', '反轉術式'); cue(42.6, 'heal', { side: 'red', dur: 2.2 });
  cue(32, 'pull', { side: 'blue', pos: () => off(R(), 40, 0), radius: 650, dur: 3.4 });
  cue(35.5, 'push', { side: 'blue', pos: () => off(R(), 40, 0), radius: 700, power: 1 });
  cue(35.52, 'shockwave', { pos: () => off(R(), 40, 0), radius: 800, power: 1 });
  cue(37, 'charge', { side: 'blue', pos: () => B(), dur: 3 });
  cue(40, 'slowmo', { rate: .3, dur: 2.2 });
  cue(40, 'beam', { side: 'blue', width: 90, dur: 2.6, a: () => B(), b: () => [...P.beamEnd, 60] });
  cue(40, 'shockwave', { pos: () => B(), radius: 400, power: .9 });
  cue(45, 'phase', { name: 'domain', title: '第四回合　領域展開' });
  call(45, 'blue', '領域展開', '無量空處'); call(46.7, 'red', '領域展開', '伏魔御廚子'); call(49.8, 'red', '竈', '開');
  call(54, 'red', '', '黑閃'); cue(54.1, 'blackflash', { pos: () => mid(), power: 1.2 });
  cue(45, 'domain', { side: 'blue', kind: 'dome', pos: () => off(B(), 0, -20), radius: 520, dur: 6.6 });
  cue(45.6, 'domain', { side: 'red', kind: 'open', pos: () => off(R(), 0, 20), radius: 560, dur: 9.4 });
  // 碎域切出滿天碎粒後，紅方補一支火焰箭：粉塵爆炸（核心偵測碎粒後自動發 dustExplode）
  cue(50.0, 'fire', { side: 'red', dur: .55, a: () => R(), b: () => [...off(openC(), 70, -50), 25] });
  cue(50.55, 'impact', { pos: () => [...off(openC(), 70, -50), 25], power: .8, by: 'fire' });
  cue(52.4, 'domain', { side: 'blue', kind: 'void', pos: () => off(mid(), 0, 0), radius: 240, dur: 2.6 });
  cue(46.4, 'domainClash', { pos: () => mid(), dur: 8.6 });
  [47.5, 49, 50.2, 51.4, 52.3, 53, 53.6].forEach((t, i) => cue(t, 'slash', { side: 'red', blocked: i % 3 === 0,
    a: () => [...off(mid(), -200 + i * 40, 160 - i * 30), 220], b: () => [...off(mid(), 180 - i * 25, -180 + i * 35), 0] }));
  [49.05, 51.45, 53.05].forEach((t, i) => cue(t, 'cut', { width: 12, path: () => [off(mid(), -200 + i * 80, 150), off(mid(), 190 - i * 50, -170)] }));
  cue(55, 'phase', { name: 'finale', title: '' });
  cue(55.2, 'finale', { pos: () => mid() });
  cue(55.2, 'shockwave', { pos: () => mid(), radius: 1400, power: 1 });
  cue(55.9, 'vanish', { side: 'blue' });
  cue(55.9, 'vanish', { side: 'red' });
  cue(56.5, 'restore', { dur: 3.2 });
  let openAt = null;   // 劇本裡紅方開放碎域的中心
  const openC = () => openAt || R();
  const mid = () => { const b = B(), r = R(); return [(b[0] + r[0]) / 2, (b[1] + r[1]) / 2, (b[2] + r[2]) / 2]; };
  CUES.sort((a, b) => a.t - b.t);

  // 核心自己對事件的反應：震動、閃光、慢動作
  const REACT = {
    impact: p => { BATTLE.shake(9, .35); BATTLE.flash([255, 170, 120], .25, .35); },
    dustExplode: p => { BATTLE.shake(30 * (.5 + p.power / 2), 2.2); BATTLE.flash([255, 150, 60], 1, .9); BATTLE.slowmo(.35, 1.5); },
    clash: p => { BATTLE.shake(6 + 10 * p.power, .4); BATTLE.flash([255, 255, 255], .18, .25 * p.power); },
    push: p => { BATTLE.shake(14 * p.power, .6); BATTLE.flash([255, 120, 100], .3, .35 * p.power); },
    cleave: () => BATTLE.shake(8, .35),
    blackflash: p => { BATTLE.shake(20 * p.power, .7); BATTLE.flash([255, 40, 50], .35, .4); BATTLE.slowmo(.25, .55); ink(); },
    beam: () => { BATTLE.shake(18, 2.6); BATTLE.flash([220, 160, 255], .5, .8); },
    purple: () => { BATTLE.shake(30, 2.2); BATTLE.flash([200, 130, 255], .7, .85); BATTLE.slowmo(.35, 1.3); },
    slowmo: p => BATTLE.slowmo(p.rate, p.dur),
    domain: () => BATTLE.shake(6, .8),
    finale: () => { BATTLE.shake(24, 1.4); BATTLE.flash([255, 255, 255], 1.6, 1); }
  };

  /* ---------- 小工具 ---------- */
  const lerp = (a, b, k) => a + (b - a) * k;
  const crKey = (keys, t) => {   // Catmull-Rom 插值，走位比較圓滑
    let i = keys.findIndex(k => k[0] > t);
    if (i < 0) return keys[keys.length - 1].slice(1);
    if (i === 0) return keys[0].slice(1);
    const p1 = keys[i - 1], p2 = keys[i], p0 = keys[Math.max(0, i - 2)], p3 = keys[Math.min(keys.length - 1, i + 1)];
    const u = (t - p1[0]) / (p2[0] - p1[0]), u2 = u * u, u3 = u2 * u;
    const f = j => .5 * ((2 * p1[j]) + (-p0[j] + p2[j]) * u + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * u2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * u3);
    return [f(1), f(2), Math.max(0, f(3))];
  };
  const poseAt = (list, t) => { let p = list[0][1]; for (const [s, v] of list) if (t >= s) p = v; return p; };
  const angTo = (a, b) => (Math.atan2((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) * 180 / Math.PI + 360) % 360;
  const turn = (from, to, k) => from + ((((to - from) % 360) + 540) % 360 - 180) * k;
  const smooth = x => x * x * (3 - 2 * x);

  /* ---------- BATTLE 物件 ---------- */
  const subs = new Map(), layerFns = { under: [], over: [] };
  const mkChar = side => ({ side, name: NAMES[side], color: COLOR[side], pos: [...KEYS[side][0].slice(1)], vel: [0, 0, 0], speed: 0, facing: 0, visible: false, alpha: 0, pose: 'idle' });
  const BATTLE = window.BATTLE = {
    running: false, t: 0, dt: 0, rate: 1, dur: DUR, reduce: false,
    chars: { blue: mkChar('blue'), red: mkChar('red') },
    CUES, P, off, dist,
    on(name, fn){ (subs.get(name) || subs.set(name, []).get(name)).push(fn); },
    emit(name, p = {}){ for (const fn of subs.get(name) || []) { try { fn(p); } catch (e) { console.error('battle', name, e); } } },
    addLayers(fn, where = 'over'){ layerFns[where === 'under' ? 'under' : 'over'].push(fn); },
    shake(px, sec){ if (BATTLE.reduce) return; if (BATTLE.play) { px *= .4; sec *= .6; } shakeAmp = Math.max(shakeAmp, px); shakeLeft = Math.max(shakeLeft, sec); shakeLen = Math.max(shakeLeft, .01); },
    flash(rgb, sec, k = 1){ if (BATTLE.play) { sec *= .6; k *= .4; } flashes.push({ rgb, sec: BATTLE.reduce ? sec * .6 : sec, k: BATTLE.reduce ? Math.min(k, .25) : k, age: 0 }); },
    slowmo(rate, sec){ if (BATTLE.play) { rate = Math.max(.5, rate); sec = Math.min(.45, sec * .35); } slowRate = rate; slowLeft = sec; }
  };
  // 黑閃的瞬間：畫面變黑白一下（一次 0.14 秒；開了「減少動態效果」就不做）
  function ink(){ if (BATTLE.reduce || BATTLE.play) return; const cv = map.getCanvas(); cv.style.filter = 'grayscale(1) contrast(1.7)'; setTimeout(() => { cv.style.filter = ''; }, 140); }
  let shakeAmp = 0, shakeLeft = 0, shakeLen = 1, flashes = [], slowRate = 1, slowLeft = 0;

  /* ---------- 鏡頭導演 ---------- */
  // 每個鏡位回傳目標 {center, zoom, pitch, bearing}；實際鏡頭用指數平滑追過去（cut:true 則直接切）
  const SHOTS = [
    { t: 0, f: t => ({ center: P.b101, zoom: 15.2, pitch: 62, bearing: -30 + t * 7 }), cut: true },
    { t: 8, f: t => { const m = mid(); return { center: off(m, 120, 0), zoom: 16.3, pitch: 66, bearing: 95 + (t - 8) * 2 }; }, cut: true },
    { t: 14, f: t => { const b = B(); return { center: off(b, -60, -40), zoom: 15.6, pitch: 60, bearing: 40 }; } },
    { t: 18, f: t => { const m = mid(); return { center: off(m, -120, 0), zoom: 16.1, pitch: 70, bearing: 270 + Math.sin(t * .6) * 14 }; } },
    { t: 32, f: t => { const r = R(); return { center: off(r, 150, -60), zoom: 15.4, pitch: 58, bearing: 300 - (t - 32) * 3 }; }, cut: true },
    { t: 37, f: t => { const b = B(); return { center: off(b, -60, 30), zoom: 16.4, pitch: 72, bearing: 268 }; }, cut: true },
    { t: 40.3, f: t => ({ center: off(P.dunhua, -700, 0), zoom: 14.6, pitch: 64, bearing: 262 + (t - 40.3) * 4 }) },
    { t: 45, f: t => { const m = mid(); return { center: m, zoom: 14.9, pitch: 60, bearing: 200 + (t - 45) * 6 }; }, cut: true },
    // 開放碎域：拉近到看得出房屋碎成小方塊
    { t: 47.6, f: t => { const r = R(); return { center: off(r, 120, 140), zoom: 15.9, pitch: 66, bearing: 150 + (t - 47.6) * 7 }; }, cut: true },
    // 黑球出現：退回中景看兩個領域和黑球
    // 火焰箭射進碎粒：拉遠看整片粉塵爆炸
    { t: 50.0, f: t => { const c = openC(); return { center: off(c, 0, -80), zoom: 14.7, pitch: 58, bearing: 170 + (t - 50) * 5 }; }, cut: true },
    { t: 52.3, f: t => { const m = mid(); return { center: m, zoom: 15.1, pitch: 62, bearing: 230 + (t - 52.3) * 6 }; } },
    { t: 55, f: t => { const m = mid(); return { center: m, zoom: 15.4 - (t - 55) * .25, pitch: 62 - (t - 55) * 2, bearing: 260 + (t - 55) * 5 }; } }
  ];
  let cam = null, lastShot = -1;
  function director(dtReal){
    let i = 0; for (let j = 0; j < SHOTS.length; j++) if (BATTLE.t >= SHOTS[j].t) i = j;
    const s = SHOTS[i], tgt = s.f(BATTLE.t);
    if (!cam || (i !== lastShot && s.cut && !BATTLE.reduce)) cam = { ...tgt, center: [...tgt.center] };
    else {
      const k = 1 - Math.exp(-dtReal / (i !== lastShot ? .9 : .45)), kb = 1 - Math.exp(-dtReal / .7);
      cam.center[0] = lerp(cam.center[0], tgt.center[0], k); cam.center[1] = lerp(cam.center[1], tgt.center[1], k);
      cam.zoom = lerp(cam.zoom, tgt.zoom, k); cam.pitch = lerp(cam.pitch, tgt.pitch, k); cam.bearing = turn(cam.bearing, tgt.bearing, kb);
    }
    if (i !== lastShot && !s.cut) lastShot = i; else lastShot = i;
    owning = true;
    map.jumpTo({ center: cam.center, zoom: cam.zoom, pitch: Math.min(78, cam.pitch), bearing: cam.bearing });
    owning = false;
  }
  let owning = false;
  BATTLE.look = v => map.jumpTo(v);

  /* ---------- 角色更新 ---------- */
  function updateChars(dt){
    for (const side of ['blue', 'red']) {
      const c = BATTLE.chars[side], prev = c.pos.slice();
      let p;
      if (BATTLE.play) p = c.goal || c.pos;   // 跟電腦對打：位置由規則算好
      else if (BATTLE.mode === 'sandbox') {
        const g = c.goal || c.pos, k = 1 - Math.exp(-dt / .45);
        p = [lerp(c.pos[0], g[0], k), lerp(c.pos[1], g[1], k), lerp(c.pos[2] - (c.pos[2] > 5 ? Math.sin((BATTLE.t - dt) * 2.1 + (side === 'red' ? 1.7 : 0)) * 3 : 0), g[2], k)];
      } else p = crKey(KEYS[side], BATTLE.t);
      // 漂浮與待機的微小起伏
      const bob = Math.sin(BATTLE.t * 2.1 + (side === 'red' ? 1.7 : 0)) * 3;
      c.pos = [p[0], p[1], p[2] + (p[2] > 5 ? bob : 0)];
      if (dt > 0) {
        c.vel = [(c.pos[0] - prev[0]) * KX / dt, (c.pos[1] - prev[1]) * KY / dt, (c.pos[2] - prev[2]) / dt];
        c.speed = Math.hypot(c.vel[0], c.vel[1], c.vel[2]);
      }
      const other = BATTLE.chars[side === 'blue' ? 'red' : 'blue'];
      c.facing = turn(c.facing, angTo(c.pos, other.pos), Math.min(1, dt * 6));
      c.pose = BATTLE.mode === 'sandbox' ? (c.poseUntil > BATTLE.t ? c.sbPose : (c.speed > 60 ? 'dash' : 'idle')) : poseAt(POSE[side], BATTLE.t);
      if (c.visible) c.alpha = Math.min(1, c.alpha + dt * 2.5);
      else c.alpha = Math.max(0, c.alpha - dt * 1.5);
    }
  }

  /* ---------- 畫面上的 UI ---------- */
  const css = document.createElement('style');
  css.textContent = `
.bt-ui{position:fixed;inset:0;pointer-events:none;z-index:40}
body.battle .panel,body.battle .maplibregl-ctrl-top-right,body.battle .info,body.battle .hint{opacity:0!important;pointer-events:none!important;transition:opacity .4s}
.bt-bar{position:absolute;left:0;right:0;height:0;background:#000;transition:height .7s cubic-bezier(.2,.7,.2,1)}
.bt-ui.on .bt-bar{height:clamp(28px,7vh,72px)}
.bt-bar.top{top:0}.bt-bar.bot{bottom:0}
.bt-flash{position:absolute;inset:0;opacity:0;mix-blend-mode:screen}
.bt-title{position:absolute;left:50%;bottom:calc(clamp(28px,7vh,72px) + 22px);transform:translateX(-50%);color:#fff;font-size:clamp(15px,2.2vw,22px);
  letter-spacing:.08em;text-shadow:0 2px 12px rgb(0 0 0 / .8);opacity:0;transition:opacity .5s;white-space:nowrap}
.bt-title.on{opacity:1}
.bt-ctl{position:absolute;right:16px;bottom:calc(clamp(28px,7vh,72px) + 14px);display:flex;gap:8px;pointer-events:auto;opacity:0;transition:opacity .4s}
.bt-ui.on .bt-ctl{opacity:1}
.bt-ctl button{all:unset;box-sizing:border-box;min-width:44px;height:44px;padding:0 14px;border-radius:22px;background:rgb(10 14 18 / .62);color:#fff;
  font-size:14px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);border:1px solid rgb(255 255 255 / .18)}
.bt-ctl button:focus-visible{outline:2px solid #8cc8ff;outline-offset:2px}
.bt-prog{position:absolute;left:0;bottom:0;height:3px;background:#FFC530;transform-origin:0 50%;transform:scaleX(0)}
.bt-ui.on .bt-bar.bot .bt-prog{display:block}
@media (max-width:640px){.bt-ctl{right:10px}.bt-title{font-size:15px;bottom:calc(clamp(28px,7vh,72px) + 70px)}}
.bt-ui.sandbox .bt-bar{height:0!important}
.bt-ui.sandbox .bt-ctl [data-b=skip]{display:none}
.bt-sb{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);display:none;flex-direction:column;align-items:stretch;gap:8px;pointer-events:auto;
  max-width:calc(100vw - 24px);padding:14px 16px;border-radius:26px;background:rgb(24 41 71 / .95);color:#F1F6FF;box-shadow:0 14px 32px rgb(4 10 24 / .5)}
.bt-ui.sandbox.on .bt-sb{display:flex}
.bt-ui.sandbox .bt-ctl{bottom:auto;top:16px}
.bt-ui.play .bt-sb,.bt-ui.play .bt-ctl,.bt-ui.play .bt-title{display:none!important}
.bt-ui.play .bt-call{top:27%}.bt-ui.play .bt-call b{font-size:clamp(26px,4.4vw,54px)}.bt-ui.play .bt-call small{font-size:14px}
.bt-sb-hint{margin:0;color:#B1C2DD;font-size:14px;text-align:center}
.bt-sb-row{display:flex;gap:8px;align-items:center;overflow-x:auto;max-width:100%;scrollbar-width:none;padding:2px 2px 5px}
.bt-sb-row::-webkit-scrollbar{display:none}
.bt-sb-row.end{justify-content:center}
.bt-sb-who{flex:none;width:64px;font-size:15px;font-weight:800}
.bt-sb-who.red{color:#FF9A92}.bt-sb-who.blue{color:#A6D2FF}
.bt-sb button{all:unset;box-sizing:border-box;flex:none;height:44px;padding:0 14px;border-radius:14px;font-size:15px;font-weight:700;color:#F1F6FF;cursor:pointer;
  background:#28426D;box-shadow:0 3px 0 #1A2F52;white-space:nowrap;transition:transform .08s ease-out,box-shadow .08s ease-out}
.bt-sb button:active{transform:translateY(2px);box-shadow:0 1px 0 #1A2F52}
.bt-sb button.red[aria-pressed=true]{background:#D8433A;box-shadow:0 3px 0 #96241D}
.bt-sb button.blue[aria-pressed=true]{background:#1F74DB;box-shadow:0 3px 0 #124A92}
.bt-sb button.mix{outline:3px solid #C79BFF;outline-offset:-3px}
.bt-sb button:focus-visible{outline:3px solid #FFC530;outline-offset:2px}
.bt-call{position:absolute;top:50%;color:#fff;opacity:0;pointer-events:none;line-height:1.05;text-shadow:0 3px 0 rgb(6 12 26 / .75),0 0 18px rgb(6 12 26 / .8);transition:opacity .35s,transform .35s cubic-bezier(.2,.8,.2,1)}
.bt-call small{display:block;font-size:clamp(16px,2.2vw,26px);font-weight:700}
.bt-call b{display:block;font-size:clamp(44px,9vw,120px);font-weight:900}
.bt-call.blue{left:6vw;transform:translate(-40px,-50%)}.bt-call b{color:var(--call)}
.bt-call.red{right:6vw;text-align:right;transform:translate(40px,-50%)}
.bt-call.on{opacity:1;transform:translate(0,-50%)}
.bt-two{display:grid;gap:8px}.bt-two .btn{width:100%}
.bt-two .btn + .btn{background:var(--row);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}
.bt-note{margin:8px 0 0;font-size:12px;color:var(--ink-2)}
@media (max-width:640px){.bt-sb{bottom:10px;left:12px;right:12px;transform:none;padding:12px}.bt-sb-who{width:52px;font-size:14px}.bt-call{top:34%}.bt-ui.sandbox .bt-ctl{top:10px}}
@media (prefers-reduced-transparency:reduce){.bt-ctl button{background:#0a0e12;-webkit-backdrop-filter:none;backdrop-filter:none}}`;
  document.head.appendChild(css);
  const ui = document.createElement('div');
  ui.className = 'bt-ui';
  ui.innerHTML = `<div class="bt-flash"></div><div class="bt-bar top"></div><div class="bt-bar bot"><div class="bt-prog"></div></div>
<div class="bt-title" aria-live="polite"></div><div class="bt-call" aria-hidden="true"></div>
<div class="bt-ctl"><button type="button" data-b="mute" aria-label="靜音" aria-pressed="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"/><path class="w" d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg></button><button type="button" data-b="skip">略過</button></div>`;
  document.body.appendChild(ui);
  const flashEl = ui.querySelector('.bt-flash'), titleEl = ui.querySelector('.bt-title'), callEl = ui.querySelector('.bt-call'), progEl = ui.querySelector('.bt-prog');
  const muteBtn = ui.querySelector('[data-b=mute]');
  BATTLE.muted = (() => { try { return localStorage.getItem('tp-battle-mute') === '1'; } catch (_) { return false; } })();
  const syncMute = () => { muteBtn.setAttribute('aria-pressed', String(BATTLE.muted)); muteBtn.setAttribute('aria-label', BATTLE.muted ? '開啟音效' : '靜音'); muteBtn.querySelector('.w').style.display = BATTLE.muted ? 'none' : ''; };
  syncMute();
  muteBtn.addEventListener('click', () => { BATTLE.muted = !BATTLE.muted; try { localStorage.setItem('tp-battle-mute', BATTLE.muted ? '1' : '0'); } catch (_) {} syncMute(); BATTLE.emit('mute', { muted: BATTLE.muted }); });
  ui.querySelector('[data-b=skip]').addEventListener('click', () => stop(true));

  /* ---------- 播放控制 ---------- */
  let raf = 0, lastNow = 0, cueI = 0, saved = null, titleTimer = 0;
  function start(){ enter('script'); }
  // play：fx-battle-play.js 的對打控制器 {begin, tick(dt, dtReal), end, esc}
  function enter(mode, play){
    if (BATTLE.running || (window.RUSH && RUSH.running)) return;
    BATTLE.mode = mode; BATTLE.play = play && play.tick ? play : null;
    openAt = null;
    BATTLE.reduce = reduceMotion.matches;
    // 記下原本的狀態，結束時還原
    saved = { base, flat, relief, panel: !document.querySelector('.panel')?.classList.contains('collapsed'),
      view: { center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() }, selRoute };
    hideInfo();
    if (selRoute && typeof clearRoute === 'function') clearRoute();
    if (flat) document.querySelector('.flat-btn')?.click();
    if (base !== 'night') document.querySelector('[data-base=night]')?.click();
    setPanel(false);
    document.body.classList.add('battle'); busNamesHidden = true; labels(false);
    BATTLE.running = true; BATTLE.t = 0; BATTLE.rate = 1; cueI = 0; cam = null; lastShot = -1; slowLeft = 0; slowRate = 1;
    for (const s of ['blue', 'red']) Object.assign(BATTLE.chars[s], mkChar(s));
    ui.classList.add('on');
    ui.classList.toggle('sandbox', mode === 'sandbox'); ui.classList.toggle('play', !!BATTLE.play);
    BATTLE.emit('start', { mode });
    if (BATTLE.play) BATTLE.play.begin(); else if (mode === 'sandbox') sbEnter();
    lastNow = performance.now();
    raf = requestAnimationFrame(loop);
    addEventListener('keydown', onKey);
  }
  function stop(skipped){
    if (!BATTLE.running) return;
    BATTLE.running = false;
    cancelAnimationFrame(raf);
    removeEventListener('keydown', onKey);
    document.body.classList.remove('battle'); busNamesHidden = false; labels(true);
    ui.classList.remove('on'); titleEl.classList.remove('on'); callEl.classList.remove('on'); map.getCanvas().style.filter = ''; flashEl.style.opacity = 0; map.getContainer().style.transform = '';
    flashes = []; shakeLeft = 0; sbExit(); const pl = BATTLE.play; BATTLE.play = null; ui.classList.remove('play'); if (pl) pl.end();
    for (const s of ['blue', 'red']) { BATTLE.chars[s].visible = false; BATTLE.chars[s].alpha = 0; }
    BATTLE.emit('end', { skipped: !!skipped });
    if (saved) {
      if (base !== saved.base) document.querySelector(`[data-base=${saved.base}]`)?.click();
      if (saved.flat) document.querySelector('.flat-btn')?.click();
      map.easeTo({ ...saved.view, duration: BATTLE.reduce ? 0 : 1600 });
      if (saved.panel) setPanel(true);
      saved = null;
    }
    TPFX.redraw();
  }
  BATTLE.start = start; BATTLE.stop = stop; BATTLE.sandbox = () => enter('sandbox'); BATTLE.enterPlay = play => enter('sandbox', play); BATTLE.fire = (name, p) => fire({ name, p }, 'sandbox'); BATTLE.toggleMute = () => muteBtn.click();
  // 播放時把地圖上的文字（地名、站名、站牌）全部藏起來，畫面才乾淨
  const hiddenByUs = new Set();
  function labels(show){
    if (!map.getStyle()) return;
    if (show) { for (const id of hiddenByUs) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); hiddenByUs.clear(); return; }
    for (const l of map.getStyle().layers) if ((l.type === 'symbol' || l.id === 'bus-stops') && (l.layout?.visibility ?? 'visible') !== 'none') {
      map.setLayoutProperty(l.id, 'visibility', 'none'); hiddenByUs.add(l.id);
    }
  }
  const onKey = e => { if (e.key === 'Escape') { if (BATTLE.play) BATTLE.play.esc(); else stop(true); } };

  function loop(now){
    const dtReal = Math.min(.1, (now - lastNow) / 1000); lastNow = now;
    if (slowLeft > 0) { slowLeft -= dtReal; BATTLE.rate = lerp(BATTLE.rate, slowLeft > .3 ? slowRate : 1, 1 - Math.exp(-dtReal / .12)); }
    else BATTLE.rate = lerp(BATTLE.rate, 1, 1 - Math.exp(-dtReal / .2));
    const dt = dtReal * BATTLE.rate;
    BATTLE.t += dt; BATTLE.dt = dt;
    if (BATTLE.mode !== 'sandbox') while (cueI < CUES.length && CUES[cueI].t <= BATTLE.t) fire(CUES[cueI++]);
    updateChars(dt);
    if (BATTLE.play) BATTLE.play.tick(dt, dtReal); else if (BATTLE.mode === 'sandbox') sbTick(); else director(dtReal);
    if (!BATTLE.running) return;
    // 震動
    if (shakeLeft > 0) {
      shakeLeft -= dtReal; const a = shakeAmp * Math.max(0, shakeLeft / shakeLen);
      map.getContainer().style.transform = `translate(${(Math.random() * 2 - 1) * a}px,${(Math.random() * 2 - 1) * a}px)`;
      if (shakeLeft <= 0) { shakeAmp = 0; map.getContainer().style.transform = ''; }
    }
    // 閃光
    let fa = 0, fc = [255, 255, 255];
    flashes = flashes.filter(f => (f.age += dtReal) < f.sec);
    for (const f of flashes) { const a = f.k * Math.pow(1 - f.age / f.sec, 2); if (a > fa) { fa = a; fc = f.rgb; } }
    flashEl.style.opacity = fa.toFixed(3); flashEl.style.background = `rgb(${fc.join(' ')})`;
    progEl.style.transform = BATTLE.mode === 'sandbox' ? 'scaleX(0)' : `scaleX(${Math.min(1, BATTLE.t / DUR)})`;
    TPFX.redraw();
    if (BATTLE.mode !== 'sandbox' && BATTLE.t >= DUR) { stop(false); return; }
    raf = requestAnimationFrame(loop);
  }
  // 招式名大字：藍方在左、紅方在右
  let callTimer = 0;
  function sayCall(p){
    callEl.className = 'bt-call ' + p.side; callEl.innerHTML = (p.pre ? `<small>${p.pre}</small>` : '') + `<b>${p.name}</b>`;
    void callEl.offsetWidth; callEl.classList.add('on'); callEl.style.setProperty('--call', { 赫: '#FF6A5C', 茈: '#C79BFF', 反轉術式: '#D9FFE9', 黑閃: '#FF4A55' }[p.name] || (p.side === 'red' ? '#FF7A6E' : '#A6D8FF'));
    clearTimeout(callTimer); callTimer = setTimeout(() => callEl.classList.remove('on'), 1500);
  }
  function fire(c, src = 'script'){
    const p = { at: src === 'script' && c.t != null ? c.t : BATTLE.t, src };
    for (const k in c.p) p[k] = typeof c.p[k] === 'function' ? c.p[k]() : c.p[k];
    if (p.skip) return;
    if (c.name === 'appear') BATTLE.chars[p.side].visible = true;
    if (c.name === 'vanish') BATTLE.chars[p.side].visible = false;
    if (c.name === 'phase') {
      clearTimeout(titleTimer);
      if (p.title) { titleEl.textContent = p.title; titleEl.classList.add('on'); titleTimer = setTimeout(() => titleEl.classList.remove('on'), 2600); }
      else titleEl.classList.remove('on');
    }
    if (c.name === 'call') { sayCall(p); return; }
    if (c.name === 'domain' && p.kind === 'open' && src === 'script') openAt = p.pos.slice(0, 2);
    if (REACT[c.name]) REACT[c.name](p);
    BATTLE.emit(c.name, p);
    // 火焰箭命中：附近碎粒夠多就引爆
    if (c.name === 'impact' && p.by === 'fire' && BATTLE.city && typeof BATTLE.city.dust === 'function') {
      let d = null; try { d = BATTLE.city.dust(p.pos, 900); } catch (e) { console.error('battle dust', e); }
      if (d && d.n > 0) fire({ t: BATTLE.t, name: 'dustExplode', p: { pos: [d.center[0], d.center[1], 20], radius: Math.max(350, d.radius * 1.4), power: d.power, dur: 3.2 } }, src);
    }
  }



  /* ---------- 自由模式：選一招，點地圖放 ---------- */
  let hinted = '';
  const SKILLS = [
    { id: 'slash',   side: 'red',  name: '解', pre: '術式', reach: 260 },
    { id: 'cleave',  side: 'red',  name: '捌', pre: '術式', reach: 200 },
    { id: 'fire',    side: 'red',  name: '開', pre: '竈', reach: 420 },
    { id: 'open',    side: 'red',  name: '伏魔御廚子', pre: '領域展開', domain: true, radius: 520, dur: 8 },
    { id: 'cage',    side: 'red',  name: '斬擊結界', domain: true, radius: 450, dur: 9 },
    { id: 'flashR',  side: 'red',  name: '黑閃', reach: 90 },
    { id: 'healR',   side: 'red',  name: '反轉術式', reach: 0 },
    { id: 'barrier', side: 'blue', name: '無下限', pre: '術式', reach: 0 },
    { id: 'pull',    side: 'blue', name: '蒼', pre: '術式順轉', reach: 320 },
    { id: 'push',    side: 'blue', name: '赫', pre: '術式反轉', reach: 300 },
    { id: 'beam',    side: 'blue', name: '茈', pre: '虛式', reach: 700 },
    { id: 'dome',    side: 'blue', name: '無量空處', label: '無量空處・星空', pre: '領域展開', domain: true, radius: 450, dur: 9 },
    { id: 'void',    side: 'blue', name: '無量空處', label: '無量空處・黑球', pre: '領域展開', domain: true, radius: 260, dur: 7 },
    { id: 'flashB',  side: 'blue', name: '黑閃', reach: 90 },
    { id: 'healB',   side: 'blue', name: '反轉術式', reach: 0 }
  ];
  const sb = document.createElement('div');
  sb.className = 'bt-sb';
  sb.innerHTML = `<p class="bt-sb-hint" aria-live="polite">選一招，再點地圖上要放的位置</p>
${['blue', 'red'].map(s => `<div class="bt-sb-row" role="toolbar" aria-label="${NAMES[s]}的招式"><span class="bt-sb-who ${s}">${NAMES[s]}</span>${SKILLS.filter(k => k.side === s).map(k => `<button type="button" data-k="${k.id}" class="${s}" aria-pressed="false">${k.label || k.name}</button>`).join('')}</div>`).join('')}
<div class="bt-sb-row end"><button type="button" data-a="restore">城市復原</button><button type="button" data-a="exit">結束</button></div>`;
  ui.appendChild(sb);
  const hintEl = sb.querySelector('.bt-sb-hint');
  let pick = null, queue = [], downAt = null;
  const choose = (id, keep) => {   // keep：只更新提示文字，不切換選取
    if (!keep) pick = pick === id ? null : id;
    for (const b of sb.querySelectorAll('[data-k]')) b.setAttribute('aria-pressed', String(b.dataset.k === pick));
    hintEl.textContent = hinted === 'push' ? '蒼還在場上：把赫丟到它上面，會合成茈' : hinted === 'pull' ? '赫還在飛：把蒼丟到同一個地方，會合成茈' : pick ? `點地圖放「${(k => k.label || k.name)(SKILLS.find(k => k.id === pick))}」，可以連續放；再按一次招式取消` : '選一招，再點地圖上要放的位置';
    map.getCanvas().style.cursor = pick ? 'crosshair' : '';
  };
  sb.addEventListener('click', e => {
    const k = e.target.closest('[data-k]'), a = e.target.closest('[data-a]');
    if (k) choose(k.dataset.k);
    if (a && a.dataset.a === 'restore') { blueBall = redBall = null; fire({ p: { dur: 3 }, name: 'restore' }, 'sandbox'); }
    if (a && a.dataset.a === 'exit') stop(true);
  });
  // 點地圖：只把「沒拖動的一下」當成放招，拖曳照常移動地圖
  const canvasBox = map.getCanvasContainer();
  canvasBox.addEventListener('pointerdown', e => { if (BATTLE.mode === 'sandbox' && BATTLE.running) downAt = [e.clientX, e.clientY]; }, true);
  canvasBox.addEventListener('pointerup', e => {
    if (BATTLE.mode !== 'sandbox' || !BATTLE.running || !downAt || !pick) return;
    const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]); downAt = null;
    if (moved > 6) return;
    const r = canvasBox.getBoundingClientRect(), ll = map.unproject([e.clientX - r.left, e.clientY - r.top]);
    cast(SKILLS.find(k => k.id === pick), [ll.lng, ll.lat]);
  }, true);

  // 放招：施放者先飛到位置，到了再出招
  // 蒼和赫丟在一起：記住場上的蒼、還在飛的赫，另一招落在附近就合成茈
  const MERGE = 320;   // 兩個落點差多少公尺以內算「丟到一起」
  let blueBall = null, redBall = null, castId = 0;
  function fuse(pos, u, t){
    const ev = (dt, name, p) => queue.push({ t: t + dt, name, p }), P = z => [pos[0], pos[1], z];
    ev(-.2, 'call', { side: 'blue', pre: '虛式', name: '茈' });
    ev(0, 'fuse', { side: 'blue', pos: P(60), red: [...off(pos, u[0] * 90, u[1] * 90), 60], dur: 1.4 });
    ev(1.4, 'purple', { side: 'blue', pos: P(90), radius: 380, dur: 2.6 });
    ev(1.42, 'shockwave', { pos: P(0), radius: 850, power: .9 });
    blueBall = redBall = null;
  }
  function cast(k, tgt){
    const me = BATTLE.chars[k.side], t0 = BATTLE.t, id = ++castId;
    // 赫丟向場上的蒼：瞄準蒼的球心，五條悟退遠一點
    const join = k.id === 'push' && blueBall && t0 < blueBall.end && dist(blueBall.pos, tgt) < MERGE;
    // 蒼丟向還在飛的赫：赫到達時直接相撞
    const meet = k.id === 'pull' && redBall && t0 < redBall.hit - .1 && dist(redBall.pos, tgt) < MERGE;
    if (join) { tgt = blueBall.pos; k = { ...k, reach: 480 }; }
    if (meet) {
      const r = redBall;
      queue = queue.filter(q => q.by !== r.id);
      fire({ name: 'pull', p: { side: 'blue', pos: r.pos, radius: 600, dur: r.hit - t0 + 1.4 } }, 'sandbox');
      fuse(r.pos, r.u, r.hit);
      queue.sort((a, b) => a.t - b.t);
      return;
    }
    let goal;
    if (k.domain) goal = [tgt[0], tgt[1], k.id === 'void' ? 60 : 140];
    else {
      const d = dist(me.pos, tgt) || 1, ux = (me.pos[0] - tgt[0]) * KX / d, uy = (me.pos[1] - tgt[1]) * KY / d;
      goal = [...off(tgt, ux * k.reach, uy * k.reach), 110];
    }
    me.goal = goal;
    const travel = Math.min(1.4, .35 + dist(me.pos, goal) / 900);
    const T = tgt3 => [tgt[0], tgt[1], tgt3];
    const at = (dt, name, p) => queue.push({ t: t0 + travel + dt, name, p });
    const pose = (sec, ps) => { me.sbPose = ps; me.poseUntil = t0 + travel + sec; };
    queue.push({ t: t0 + Math.max(0, travel - .25), name: 'call', p: { side: k.side, pre: k.pre || '', name: k.name } });
    // 無下限開著、而且打在五條悟身邊：斬擊會停在屏障上
    const shielded = () => BATTLE.t < barrierEnd && dist(BATTLE.chars.blue.pos, tgt) < 110;
    if (k.id === 'barrier') { pose(5, 'guard'); barrierEnd = t0 + travel + 5; at(0, 'barrier', { side: 'blue', pos: () => me.pos.slice(), radius: 70, dur: 5 }); }
    if (k.id === 'healR' || k.id === 'healB') { pose(2, 'idle'); at(0, 'heal', { side: k.side, dur: 2 }); }
    if (k.id === 'cleave') {
      pose(1, 'attack');
      at(0, 'cleave', { side: 'red', pos: T(60), size: 170 });
      const a0 = Math.random() * 3.14;
      [0, 1.57].forEach((da, i) => [-55, 55].forEach((o, j) => { const cx = Math.cos(a0 + da), sy = Math.sin(a0 + da), c0 = off(tgt, -sy * o, cx * o);
        at(.05 + (i * 2 + j) * .05, 'cut', { width: 11, path: [off(c0, -cx * 165, -sy * 165), off(c0, cx * 165, sy * 165)] }); }));
    }
    if (k.id === 'flashR' || k.id === 'flashB') {
      pose(1, 'attack');
      at(0, 'blackflash', { side: k.side, pos: T(60), power: 1 });
      at(.08, 'shockwave', { pos: T(0), radius: 430, power: .9 });
    }
    if (k.id === 'slash') {
      pose(1.4, 'attack');
      [0, .22, .4, .62].forEach((d, i) => {
        const s1 = i % 2 ? 1 : -1;
        at(d, 'slash', { side: 'red', blocked: shielded, a: () => [...off(tgt, -120 * s1, 140), 90], b: () => [...off(tgt, 140 * s1, -150), 0] });
        at(d + .06, 'cut', { width: 12, skip: shielded, path: [off(tgt, -100 * s1, 120), off(tgt, 120 * s1, -130)] });
      });
    }
    if (k.id === 'fire') {
      pose(1, 'attack');
      at(0, 'fire', { side: 'red', dur: .5, a: () => me.pos.slice(), b: T(10) });
      at(.5, 'impact', { pos: T(10), power: .7, by: 'fire' });
      at(.5, 'shockwave', { pos: T(0), radius: 380, power: .7 });
    }
    if (k.id === 'pull') {   // 自由模式的蒼留久一點，才來得及把赫丟過去
      pose(3, 'charge'); at(0, 'pull', { side: 'blue', pos: tgt, radius: 600, dur: 7 });
      blueBall = { pos: tgt, end: t0 + travel + 7 };
    }
    if (k.id === 'push') {
      pose(.8, 'attack');
      const d = dist(goal, tgt) || 1, u = [(goal[0] - tgt[0]) * KX / d, (goal[1] - tgt[1]) * KY / d], hit = t0 + travel + .75;
      if (join) {
        fire({ name: 'hold', p: { pos: tgt, until: hit + 1.4 } }, 'sandbox');
        at(0, 'aka', { side: 'blue', b: [...off(tgt, u[0] * 90, u[1] * 90), 60], dur: .75 });
        fuse(tgt, u, hit);
      } else {
        at(0, 'aka', { side: 'blue', b: [...off(tgt, u[0] * 90, u[1] * 90), 60], dur: .75 });
        at(.75, 'push', { side: 'blue', pos: tgt, radius: 600, power: 1 }); queue[queue.length - 1].by = id;
        at(.77, 'shockwave', { pos: T(0), radius: 700, power: 1 }); queue[queue.length - 1].by = id;
        redBall = { id, pos: tgt, u, hit };
      }
    }
    if (k.id === 'beam') {
      pose(3.6, 'charge');
      at(0, 'charge', { side: 'blue', pos: () => me.pos.slice(), dur: 1.6 });
      at(1.6, 'slowmo', { rate: .35, dur: 1.4 });
      at(1.6, 'beam', { side: 'blue', width: 80, dur: 2.2, a: () => me.pos.slice(), b: () => { const d = dist(me.pos, tgt) || 1; return [...off(tgt, (tgt[0] - me.pos[0]) * KX / d * 600, (tgt[1] - me.pos[1]) * KY / d * 600), 30]; } });
      at(1.6, 'shockwave', { pos: () => me.pos.slice(), radius: 350, power: .8 });
    }
    if (k.domain) {
      pose(k.dur, 'domain');
      at(0, 'domain', { side: k.side, kind: k.id, pos: tgt, radius: k.radius, dur: k.dur });
      at(0, 'shockwave', { pos: T(0), radius: k.radius * 1.3, power: .7 });
      // 對方的領域還在、而且兩邊重疊：交界擠壓
      const other = activeDomains.find(d => d.side !== k.side && BATTLE.t < d.end && dist(d.pos, tgt) < d.radius + k.radius);
      if (other) at(.4, 'domainClash', { pos: [(other.pos[0] + tgt[0]) / 2, (other.pos[1] + tgt[1]) / 2, 0], dur: Math.min(k.dur, other.end - BATTLE.t) });
      activeDomains.push({ side: k.side, pos: tgt, radius: k.radius, end: t0 + travel + k.dur });
    }
    queue.sort((a, b) => a.t - b.t);
  }
  let activeDomains = [], barrierEnd = 0;
  BATTLE.SKILLS = SKILLS;
  BATTLE.cast = (id, lngLat) => { if (BATTLE.mode === 'sandbox' && BATTLE.running) cast(SKILLS.find(k => k.id === id), lngLat); };
  function sbEnter(){
    const c = map.getCenter().toArray();
    Object.assign(BATTLE.chars.blue, { pos: [...off(c, 260, 0), 0], goal: [...off(c, 260, 0), 100] });
    Object.assign(BATTLE.chars.red, { pos: [...off(c, -260, 0), 0], goal: [...off(c, -260, 0), 100] });
    fire({ name: 'appear', p: { side: 'blue', pos: () => BATTLE.chars.blue.goal } }, 'sandbox');
    fire({ name: 'appear', p: { side: 'red', pos: () => BATTLE.chars.red.goal } }, 'sandbox');
    queue = []; activeDomains = []; barrierEnd = 0; blueBall = redBall = null; choose(null); choose('slash');
    if (map.getZoom() < 14.6 || map.getPitch() < 40) map.easeTo({ zoom: Math.max(14.8, map.getZoom()), pitch: 60, duration: BATTLE.reduce ? 0 : 1200 });
  }
  function sbExit(){ queue = []; activeDomains = []; pick = null; map.getCanvas().style.cursor = ''; for (const s of ['blue', 'red']) { delete BATTLE.chars[s].goal; BATTLE.chars[s].poseUntil = 0; } }
  function sbTick(){
    while (queue.length && queue[0].t <= BATTLE.t) { const q = queue.shift(); fire(q, 'sandbox'); }
    activeDomains = activeDomains.filter(d => BATTLE.t < d.end);
    if (blueBall && BATTLE.t > blueBall.end) blueBall = null;
    // 蒼還在場上（或赫還在飛）：把另一顆的按鈕框起來，提示可以合成茈
    const want = blueBall ? 'push' : redBall && BATTLE.t < redBall.hit - .1 ? 'pull' : '';
    if (want !== hinted) { hinted = want; sb.querySelectorAll('button[data-k]').forEach(b => b.classList.toggle('mix', b.dataset.k === want)); choose(pick, true); }
  }

  /* ---------- 接上 TPFX ---------- */
  TPFX.add({
    id: 'battle',
    init(){
      const el = TPFX.control(`<p class="label">信義區對決（60 秒，有音效）</p><div class="bt-two"><button class="btn" type="button" id="btFight">開打：五條悟對宿儺</button><button class="btn alt" type="button" id="btSandbox">自己放招</button></div><p class="bt-note">致敬《咒術迴戰》的學校作業，非官方、非營利</p>`);
      el.querySelector('#btFight').addEventListener('click', start);
      el.querySelector('#btSandbox').addEventListener('click', () => enter('sandbox'));
    },
    under(ctx){ return collect('under', ctx); },
    over(ctx){ return collect('over', ctx); },
    onStyle(){ if (BATTLE.running) labels(false); BATTLE.emit('style', {}); }
  });
  function collect(where, ctx){
    if (!layerFns[where].length) return null;
    const c = { ...ctx, t: BATTLE.t, dt: BATTLE.dt, running: BATTLE.running }, out = [];
    for (const fn of layerFns[where]) { try { const r = fn(c); if (r) Array.isArray(r) ? out.push(...r.filter(Boolean)) : out.push(r); } catch (e) { console.error('battle layer', e); } }
    return out.length ? out : null;
  }
})();
