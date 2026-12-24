/* 台北交通脈搏：共用腳本（導覽選單＋資料讀取） */
(() => {
  const nav = document.querySelector('.nav');
  const here = location.pathname.split('/').pop() || 'index.html';

  // browser bar colour is set by assets/theme.js (it knows about the manual light / dark choice)

  // bus pages share one section: a segmented control switches between them
  const BUS = [['routes.html', '路線'], ['stops.html', '站牌'], ['jams.html', '塞車熱點']];
  const main = document.querySelector('main .wrap');
  if (main && BUS.some(([h]) => h === here)) {
    const seg = document.createElement('nav');
    seg.className = 'seg'; seg.setAttribute('aria-label', '公車');
    seg.innerHTML = BUS.map(([h, t]) => `<a href="${h}"${h === here ? ' aria-current="page"' : ''}>${t}</a>`).join('');
    main.prepend(seg);
  }

  // phones: five-tab bar (關於 lives in the footer) built from the same links (CSS shows it only at ≤ 720px)
  if (nav && !document.querySelector('.tabbar')) {
    const s = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
    const TABS = {
      'index.html':   ['首頁',    `<path ${s} d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z"/>`],
      'map.html':     ['地圖',    `<path ${s} d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path ${s} d="M9 4v14M15 6v14"/>`],
      'youbike.html': ['YouBike', `<circle ${s} cx="6" cy="16" r="3.5"/><circle ${s} cx="18" cy="16" r="3.5"/><path ${s} d="M6 16l4-7h5l3 7M10 9l2 7"/>`],
      'routes.html':  ['公車',    `<rect ${s} x="5" y="3" width="14" height="15" rx="3"/><path ${s} d="M5 11h14M8 21v-3M16 21v-3"/>`],
      'plan.html':    ['規劃',    `<circle ${s} cx="6" cy="18" r="2.2"/><circle ${s} cx="18" cy="6" r="2.2"/><path ${s} d="M8.2 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.8"/>`]
    };
    const bar = document.createElement('nav');
    bar.className = 'tabbar';
    bar.setAttribute('aria-label', '主要頁面');
    bar.innerHTML = [...nav.querySelectorAll('a')].filter(a => TABS[a.getAttribute('href')]).map(a => {
      const href = a.getAttribute('href'), [label, icon] = TABS[href], cur = a.getAttribute('aria-current');
      return `<a href="${href}"${cur ? ` aria-current="${cur}"` : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span>${label}</span></a>`;
    }).join('');
    document.body.appendChild(bar);
  }
})();

const TP = {
  YB: 'https://tcgbusfs.blob.core.windows.net/dotapp/youbike/v2/youbike_immediate.json',
  BUS: 'https://tcgbusfs.blob.core.windows.net/blobbus/',
  fmt: n => Number(n).toLocaleString('en-US'),
  // 數字從現在顯示的值滾到新的值；第一次從 0 開始。關掉動態效果時直接換
  count(el, to, digits = 0){
    if (typeof el === 'string') el = document.getElementById(el);
    if (!el) return;
    const show = v => el.textContent = v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    const from = el._n || 0; el._n = to; cancelAnimationFrame(el._raf);
    if (from === to || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return show(to);
    const t0 = performance.now(), step = t => { const k = Math.min(1, (t - t0) / 700); show(from + (to - from) * (1 - (1 - k) ** 3)); if (k < 1) el._raf = requestAnimationFrame(step); };
    el._raf = requestAnimationFrame(step);
    setTimeout(() => { if (el._n === to) show(to); }, 900);   // 分頁在背景時 requestAnimationFrame 會停，確保數字最後是對的
  },
  esc: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),

  async youbike(){
    const r = await fetch(TP.YB, { cache: 'no-store' });
    if (!r.ok) throw new Error('YouBike ' + r.status);
    return (await r.json()).filter(d => d.act === '1').map(d => ({
      id: d.sno, name: d.sna.replace(/^YouBike2\.0_/, ''), area: d.sarea, addr: d.ar,
      lng: +d.longitude, lat: +d.latitude,
      rent: +d.available_rent_bikes, ret: +d.available_return_bikes, cap: +d.Quantity, time: d.mday
    }));
  },
  // Taipei bus files are gzip blobs served without Content-Encoding
  async gz(name){
    const r = await fetch(TP.BUS + name + '.gz', { cache: 'no-store' });
    if (!r.ok) throw new Error(name + ' ' + r.status);
    return (await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json()).BusInfo;
  },
  bikeState(s){
    if (s.rent === 0) return ['empty', '沒車'];
    if (s.ret === 0) return ['full', '沒位'];
    return s.rent / s.cap < .2 ? ['low', '車少'] : ['ok', '充足'];
  },
  // -1 not departed, -2 skipped by traffic control, -3 last bus gone, -4 no service today
  etaText(v){
    if (v == null) return '無資料';
    if (v >= 0) return v < 60 ? '即將進站' : `${Math.floor(v / 60)} 分`;
    return { '-1': '尚未發車', '-2': '交管不停靠', '-3': '末班已過', '-4': '今日未營運' }[v] || '無資料';
  },
  etaClass(v){ if (v == null || v < 0) return ''; return v < 60 ? 'soon' : v < 180 ? 'near' : 'min'; }
};
