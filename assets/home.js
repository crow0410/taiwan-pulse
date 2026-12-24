/* 首頁：街景、即時看板、迷你台北
   街上的公車從「正在營運」的車裡隨機抽，路線、方向、時速都是真的；開走一台就換下一台。
   畫面上的快慢照時速換算，塞住的車也會慢慢往前，不然後面會排成一長串。 */
(() => {
  const $ = id => document.getElementById(id);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const routes = new Map();
  let running = [], bikes = [], cabs = [], held = null, raf = 0;

  $('streetBg').innerHTML = TPArt.street();
  $('aPlan').innerHTML = TPArt.page('plan.html'); $('aBike').innerHTML = TPArt.page('youbike.html');
  $('aStop').innerHTML = TPArt.page('stops.html'); $('aJam').innerHTML = TPArt.page('jams.html');
  const night = () => $('hero').classList.toggle('night', TPTheme.effective === 'dark');
  night(); TPTheme.onChange(() => { night(); drawMini(); });

  /* ---------- 街上的公車 ---------- */
  const width = () => $('scene').clientWidth;
  const pace = v => 30 + Math.min(v, 45) * 3.4;          // 時速 → 每秒幾像素
  function pickBus(){
    for (let i = 0; i < 40; i++) {
      const b = running[Math.floor(Math.random() * running.length)];
      if (b && b.r && !cabs.some(c => c.b && c.b.id === b.id)) return b;
    }
    return null;
  }
  function dress(c){
    const b = c.b = pickBus();
    if (!b) return;
    const m = TPArt.mood(b.v);
    c.pace = pace(b.v);
    c.el.innerHTML = TPArt.bus({ name: b.r.name, mood: m, flip: c.dir < 0, run: !still });
    c.el.firstChild.style.setProperty('--spin', `${(75 / c.pace).toFixed(2)}s`);
    c.el.setAttribute('aria-label', `${b.r.name}，往 ${b.to}，時速 ${b.v} 公里`);
  }
  function setup(){
    cabs.forEach(c => c.el.remove()); cabs = []; hide();
    const W = width();
    for (const [lane, dir] of [['far', -1], ['near', 1]]) {
      const w = lane === 'far' ? (W < 721 ? 108 : 124) : (W < 721 ? 128 : 148), n = Math.max(2, Math.round(W / 380));
      for (let i = 0; i < n; i++) {
        const el = document.createElement('button');
        el.type = 'button'; el.className = 'cab';
        const c = { el, dir, w, lane, x: (i + (dir > 0 ? .1 : .5) + Math.random() * .3) * W / n };
        cabs.push(c); dress(c); $(lane).appendChild(el); place(c);
        el.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') hold(c); });
        el.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') later(); });
        el.addEventListener('focus', () => hold(c));
        el.addEventListener('blur', later);
        el.addEventListener('click', () => hold(c));
      }
    }
  }
  const place = c => { c.el.style.transform = `translate3d(${c.x.toFixed(1)}px,0,0)`; };
  let last = 0;
  function tick(now){
    const dt = Math.min(.05, (now - last) / 1000 || 0), W = width(); last = now;
    for (const c of cabs) {
      if (!c.b) continue;
      // 前車擋住就跟著放慢，不會疊在一起
      let v = c === held ? 0 : c.pace, front = Infinity;
      for (const o of cabs) if (o !== c && o.lane === c.lane) { const d = (o.x - c.x) * c.dir; if (d > 0 && d < front) front = d; }
      if (front < c.w + 14) v = 0; else if (front < c.w + 60) v *= (front - c.w - 14) / 46;
      c.v = (c.v ?? v) + (v - (c.v ?? v)) * Math.min(1, dt * 5);
      c.x += c.v * c.dir * dt;
      if (c.dir > 0 ? c.x > W + 10 : c.x < -c.w - 10) {
        const mates = cabs.filter(o => o !== c && o.lane === c.lane).map(o => o.x);
        c.x = c.dir > 0 ? Math.min(-c.w - 10, ...mates.map(x => x - c.w - 30)) : Math.max(W + 10, ...mates.map(x => x + c.w + 30));
        dress(c);
      }
      place(c);
    }
    raf = requestAnimationFrame(tick);
  }
  let hideT = 0;
  function hold(c){
    clearTimeout(hideT);
    if (!c.b) return;
    held = c;
    const b = c.b, W = width(), mid = Math.max(20, Math.min(W - 20, c.x + c.w / 2)), left = Math.max(10, Math.min(W - 206, mid - 98)), m = TPArt.mood(b.v);
    const bub = $('bubble');
    bub.innerHTML = `<b>${TP.esc(b.r.name)}</b>往 ${TP.esc(b.to)}<br>時速 ${b.v} 公里，${{ go: '開得很順', slow: '有點慢', stop: '停著或塞住' }[m]}<br><a href="map.html?route=${encodeURIComponent(b.r.name)}">在地圖上看這條路線</a>`;
    bub.style.left = left + 'px'; bub.style.setProperty('--tip', `${Math.max(16, Math.min(180, mid - left))}px`);
    bub.hidden = false;
  }
  function hide(){ held = null; $('bubble').hidden = true; }
  const later = () => { clearTimeout(hideT); hideT = setTimeout(() => { if (!$('bubble').matches(':hover') && !$('bubble').contains(document.activeElement)) hide(); }, 350); };
  $('bubble').addEventListener('pointerleave', later);
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.cab,.bubble')) hide(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
  // 街景捲出畫面就停，省電
  new IntersectionObserver(([e]) => { cancelAnimationFrame(raf); if (e.isIntersecting && !still) { last = performance.now(); raf = requestAnimationFrame(tick); } }).observe($('scene'));
  let rw = innerWidth;
  addEventListener('resize', () => { if (Math.abs(innerWidth - rw) > 40) { rw = innerWidth; if (running.length) setup(); } drawMini(); });

  /* ---------- 101 旁邊的 YouBike 站 ---------- */
  function drawDock(){
    const s = bikes.find(b => b.name.startsWith('信義廣場')) || bikes.find(b => b.name.includes('台北101')) || bikes.find(b => b.area === '信義區');
    if (!s) return;
    const n = innerWidth < 721 ? 3 : 6, full = s.rent ? Math.max(1, Math.round(s.rent / s.cap * n)) : 0;
    $('dock').innerHTML = `<span class="rack">${Array.from({ length: n }, (_, i) => TPArt.bike().replace('<svg ', `<svg class="${i < full ? '' : 'gone'}" `)).join('')}</span><span class="tagline"><b>${TP.esc(s.name)}</b>${s.rent} 輛可借，${s.ret} 個空位</span>`;
    $('dock').href = `map.html?at=${s.lng},${s.lat}`; $('dock').hidden = false;
  }

  /* ---------- 迷你台北：每個點都是真的位置 ---------- */
  function drawMini(){
    const cv = $('mini'), w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!w || !bikes.length) return;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'), css = getComputedStyle(document.documentElement);
    g.scale(dpr, dpr);
    const kx = .906, cx = 121.548, cy = 25.072, k = Math.max(w / (.17 * kx), h / .2), X = l => w * .56 + (l - cx) * kx * k, Y = l => h * .56 - (l - cy) * k;
    g.fillStyle = css.getPropertyValue('--bike').trim(); 
    for (const s of bikes) { g.globalAlpha = s.rent ? .28 + .5 * Math.min(1, s.rent / 30) : .15; g.beginPath(); g.arc(X(s.lng), Y(s.lat), 1.4 + Math.min(2.6, s.rent / 14), 0, 7); g.fill(); }
    g.globalAlpha = 1;
    const col = { go: '#2F86E6', slow: '#F2A91E', stop: '#E5564A' };
    for (const b of running) { g.fillStyle = col[TPArt.mood(b.v)]; g.beginPath(); g.arc(X(b.lng), Y(b.lat), 2.5, 0, 7); g.fill(); }
    // 左上角是標題，讓點淡掉，字才清楚
    const f = g.createLinearGradient(0, 0, w * .5, h * .42); f.addColorStop(0, '#000'); f.addColorStop(.5, 'rgba(0,0,0,.9)'); f.addColorStop(1, 'transparent');
    g.globalCompositeOperation = 'destination-out'; g.fillStyle = f; g.fillRect(0, 0, w, h);
    const f2 = g.createLinearGradient(0, h - 90, 0, h - 30); f2.addColorStop(0, 'transparent'); f2.addColorStop(1, 'rgba(0,0,0,.9)'); g.fillStyle = f2; g.fillRect(0, h - 90, w, 90);
    g.globalCompositeOperation = 'source-over';
  }

  /* ---------- 資料 ---------- */
  async function load(){
    const [Y, B] = await Promise.all([TP.youbike(), TP.gz('GetBusData')]);
    bikes = Y;
    running = B.filter(b => b.DutyStatus === '1' && b.RouteID !== '0').map(b => {
      const r = routes.get(+b.RouteID);
      return { id: b.BusID, v: Math.round(+b.Speed), lng: +b.Longitude, lat: +b.Latitude, r, to: r ? (b.GoBack === '1' ? r.dep : r.dest) : '' };
    });
    const slow = running.filter(b => b.v < 5).length, empty = bikes.filter(s => !s.rent).length;
    TP.count('sBus', running.length); TP.count('sStop', slow); TP.count('sEmpty', empty);
    TP.count('sBike', bikes.reduce((n, s) => n + s.rent, 0));
    $('h1').innerHTML = `現在有 <b>${TP.fmt(running.length)}</b> 輛公車在台北跑`;
    const t = bikes.reduce((a, s) => s.time > a ? s.time : a, '').slice(11, 16);
    $('sTime').textContent = `共 ${TP.fmt(bikes.length)} 個 YouBike 站`; $('bClock').textContent = t;
    $('iBike').textContent = `${TP.fmt(empty)} 站現在沒車`;
    $('iJam').textContent = `${TP.fmt(slow)} 輛時速不到 5 公里`;
    drawMini(); drawDock();
  }
  (async () => {
    let n = 0; try { n = (JSON.parse(localStorage.getItem('tp-fav-trips')) || []).length; } catch (_) {}
    $('iPlan').textContent = n ? `已收藏 ${n} 段路程` : '';
    try {
      const R = TP.gz('GetRoute').then(R => { for (const r of R) routes.set(r.pathAttributeId, { name: r.nameZh, dep: r.departureZh, dest: r.destinationZh }); });
      await R; await load(); setup();
      setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 30000);
    } catch (e) {
      $('sTime').innerHTML = `<span style="color:#FFA9A2">讀取失敗，請稍後重新整理</span>`;
    }
    // 台北真的在下雨時，街景也下雨
    TPPlan.rainAt({ lat: 25.034, lng: 121.5645 }).then(r => { if (r && r.now) { const d = document.createElement('div'); d.className = 'rainfall'; $('scene').appendChild(d); } });
  })();
})();
