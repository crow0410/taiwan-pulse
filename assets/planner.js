/* 台北交通脈搏：路程規劃（plan.html 與首頁「我的通勤」共用）
   需要先載入 assets/site.js（TP 工具）。

   TPPlan.load()            載入路線、站牌（只抓一次）和即時資料，回傳 Promise
   TPPlan.refresh()         重新抓到站時間、公車速度、YouBike（約 30 秒一次）
   TPPlan.resolve(text)     站名 → 地點 {name,lng,lat}，找不到回傳 null
   TPPlan.names()           所有站名（給 datalist 用）
   TPPlan.plan(A, B)        非同步，回傳 { bus[], bike, walk, all[], bestBus, bikeWins, pick, rain }
   TPPlan.rainAt(p)         非同步，回傳 { wet, now, prob, mm, text } 或 null（天氣讀不到時）
   TPPlan.route(id)         路線資料 {name, dep, dest, ...}
   TPPlan.running(id)       這條路線現在幾輛車在跑
   TPPlan.favTrips()        收藏的路程 [{from,to}]（localStorage 'tp-fav-trips'）
   TPPlan.favRoutes()       收藏的路線 id [number]（localStorage 'tp-fav-routes'）
   TPPlan.mins(m) / clock(m) 「8 分」、「14:20」
*/
const TPPlan = (() => {
  const WALK = 75;      // 走路每分鐘 75 公尺，約時速 4.5 公里
  const BIKE = 200;     // YouBike 每分鐘 200 公尺，約時速 12 公里
  const NEAR = 450;     // 起終點附近多遠內的站牌、YouBike 站
  const RAIN_KEEP = 10 * 60000;   // 天氣預報快取 10 分鐘

  const routes = new Map(), lines = new Map(), stations = new Map(), pathToRoute = new Map();
  let allStops = [], eta = new Map(), bikes = [], speedOf = new Map(), runCount = new Map(), citySpeed = 15, etaAt = 0;
  let staticP = null;
  const rainCache = new Map();

  const dist = (a, b) => Math.hypot((a.lng - b.lng) * 101000, (a.lat - b.lat) * 110540);
  const clock = min => { const d = new Date(Date.now() + min * 60000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const mins = m => m < 1 ? '不到 1 分' : `${Math.round(m)} 分`;
  const readList = k => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch (_) { return []; } };

  // 班距 "0510" → 7.5 分（取中間）；週末用假日班距
  function headway(r){
    const h = new Date().getHours(), wk = [0, 6].includes(new Date().getDay());
    const peak = (h >= 7 && h < 9) || (h >= 17 && h < 19);
    const s = wk ? (peak ? r.hPeak : r.hOff) : (peak ? r.peak : r.off);
    return s && s.length === 4 ? (+s.slice(0, 2) + +s.slice(2)) / 2 : 15;
  }

  // 這個方向現在有沒有營運（夜間路線像 23:00–05:00 也算得對）
  function inService(r, dir){
    const h = r.hours && r.hours[dir]; if (!h) return true;
    const wk = [0, 6].includes(new Date().getDay());
    const [a, b] = wk && h[2] ? [h[2], h[3]] : [h[0], h[1]];
    if (!/^\d{4}$/.test(a || '') || !/^\d{4}$/.test(b || '')) return true;
    const now = new Date(), t = now.getHours() * 100 + now.getMinutes();
    return +a <= +b ? t >= +a && t <= +b : t >= +a || t <= +b;
  }

  function resolve(text){
    text = (text || '').trim();
    if (!text) return null;
    if (stations.has(text)) return stations.get(text);
    return [...stations.values()].filter(s => s.name.includes(text)).sort((a, b) => a.name.length - b.name.length)[0] || null;
  }

  function busOptions(A, B){
    const near = p => allStops.map(s => ({ s, d: dist(s, p) })).filter(x => x.d <= NEAR);
    const oNear = near(A), dByKey = new Map();
    for (const x of near(B)) (dByKey.get(x.s.key) || dByKey.set(x.s.key, []).get(x.s.key)).push(x);
    const best = new Map();   // 每條路線只留最快的一種上下車組合
    const age = (Date.now() - etaAt) / 1000;
    for (const o of oNear) {
      const ds = dByKey.get(o.s.key); if (!ds) continue;
      const line = lines.get(o.s.key), r = routes.get(o.s.route);
      const v = eta.get(o.s.id);
      if (!inService(r, o.s.dir) && !(v >= 0)) continue;   // 有即時到站時間就以即時為準
      if (v === -2 || v === -3 || v === -4) continue;      // 交管不停靠、末班已過、今日未營運
      for (const d of ds) {
        if (d.s.i <= o.s.i) continue;
        const walk1 = o.d * 1.2 / WALK, walk2 = d.d * 1.2 / WALK;
        const speed = Math.max(8, Math.min(22, speedOf.get(o.s.route) || citySpeed));
        const ride = (line.cum[d.s.i] - line.cum[o.s.i]) * 1.25 / (speed * 1000 / 60);
        let wait, note = '';
        if (v != null && v >= 0) {
          const left = Math.max(0, v - age) / 60;
          if (left >= walk1) wait = left - walk1;
          else { wait = Math.max(0, left + headway(r) - walk1); note = `走到站牌時這班已經開走（${mins(left)}後到），改算下一班，約每 ${Math.round(headway(r))} 分一班`; }
        } else {
          wait = headway(r) / 2;
          note = v === -1 ? '這班尚未發車，等待時間依班距估計' : '沒有即時到站資料，等待時間依班距估計';
        }
        const total = walk1 + wait + ride + walk2;
        const prev = best.get(o.s.route);
        if (!prev || total < prev.total)
          best.set(o.s.route, { kind: 'bus', route: o.s.route, r, dir: o.s.dir, o: o.s, d: d.s, walk1, wait, ride, walk2, total, stops: d.s.i - o.s.i, eta: v >= 0 ? Math.max(0, Math.round(v - age)) : v, note });   // eta 扣掉資料抓下來後經過的秒數
      }
    }
    return [...best.values()].sort((a, b) => a.total - b.total).slice(0, 6);
  }

  function bikeOption(A, B){
    const pick = (p, ok) => bikes.filter(ok).map(s => ({ s, d: dist(s, p) })).filter(x => x.d <= 600).sort((a, b) => a.d - b.d)[0];
    const a = pick(A, s => s.rent > 0), b = pick(B, s => s.ret > 0);
    if (!a || !b || a.s.id === b.s.id) return null;
    const rideM = dist(a.s, b.s) * 1.3;
    if (rideM < 300) return null;
    const walk1 = a.d * 1.2 / WALK, walk2 = b.d * 1.2 / WALK, ride = rideM / BIKE;
    return { kind: 'bike', a: a.s, b: b.s, walk1, walk2, ride, total: walk1 + 1 + ride + 1 + walk2, km: rideM / 1000 };
  }

  function walkOption(A, B){
    const m = dist(A, B) * 1.25;
    return m <= 2500 ? { kind: 'walk', total: m / WALK, km: m / 1000 } : null;
  }

  // Open-Meteo 的 15 分鐘預報：現在和接下來 30 分鐘會不會下雨
  async function rainAt(p){
    const key = `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`, hit = rainCache.get(key);
    if (hit && Date.now() - hit.at < RAIN_KEEP) return hit.v;
    let v = null;
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${p.lat.toFixed(3)}&longitude=${p.lng.toFixed(3)}&current=precipitation&minutely_15=precipitation,precipitation_probability&forecast_minutely_15=3&timezone=Asia%2FTaipei`;
      const j = await (await fetch(u)).json();
      const now = (j.current && j.current.precipitation) || 0;
      const mm = (j.minutely_15.precipitation || []).slice(0, 3).reduce((a, b) => a + (b || 0), 0);
      const prob = Math.max(0, ...(j.minutely_15.precipitation_probability || []).slice(0, 3).map(x => x || 0));
      const raining = now >= 0.1;
      const wet = raining || mm >= 0.2 || prob >= 60;
      v = { wet, now: raining, prob, mm,
        text: raining ? '現在正在下雨' : wet ? `30 分鐘內可能下雨（降雨機率 ${prob}%）` : prob >= 30 ? `30 分鐘內降雨機率 ${prob}%` : '' };
    } catch (_) { v = null; }
    rainCache.set(key, { at: Date.now(), v });
    return v;
  }

  async function plan(A, B){
    const [rain] = await Promise.all([rainAt(A)]);
    const bus = busOptions(A, B), bike = bikeOption(A, B), walk = walkOption(A, B);
    const all = [bus, bike, walk].flat().filter(Boolean).sort((a, b) => a.total - b.total);
    const bestBus = bus[0];
    const bikeFaster = !!bike && (!bestBus || bike.total + 2 <= bestBus.total);
    // 下雨或快下雨時，有公車就推薦公車；只有騎車能到時仍列出，但會提醒
    const bikeWins = bikeFaster && !(rain && rain.wet && bestBus);
    const pick = bikeWins ? bike : (bestBus || all[0] || null);
    return { bus, bike, walk, all, bestBus, bikeFaster, bikeWins, pick, rain };
  }

  async function refresh(){
    const [E, B, Y] = await Promise.all([TP.gz('GetEstimateTime'), TP.gz('GetBusData'), TP.youbike().catch(() => bikes)]);
    eta = new Map(E.map(e => [e.StopID, +e.EstimateTime])); etaAt = Date.now();
    const sum = new Map(); let all = 0, n = 0;
    for (const b of B) {
      if (b.DutyStatus !== '1' || b.RouteID === '0') continue;
      const id = pathToRoute.get(+b.RouteID); if (!id) continue;
      const v = +b.Speed, s = sum.get(id) || [0, 0]; s[0] += v; s[1]++; sum.set(id, s); all += v; n++;
    }
    runCount = new Map([...sum].map(([id, s]) => [id, s[1]]));
    speedOf = new Map([...sum].filter(([, s]) => s[1] >= 3).map(([id, s]) => [id, s[0] / s[1]]));
    citySpeed = n ? all / n : 15;
    bikes = Y;
  }

  async function loadStatic(){
    const [R, S] = await Promise.all([TP.gz('GetRoute'), TP.gz('GetStop')]);
    for (const r of R) {
      pathToRoute.set(r.pathAttributeId, r.Id);
      if (!routes.has(r.Id)) routes.set(r.Id, { id: r.Id, name: r.nameZh, dep: r.departureZh, dest: r.destinationZh,
        peak: r.peakHeadway, off: r.offPeakHeadway, hPeak: r.holidayPeakHeadway, hOff: r.holidayOffPeakHeadway,
        hours: [[r.goFirstBusTime, r.goLastBusTime, r.holidayGoFirstBusTime, r.holidayGoLastBusTime],
                [r.backFirstBusTime, r.backLastBusTime, r.holidayBackFirstBusTime, r.holidayBackLastBusTime]] });
    }
    const byKey = new Map();
    for (const s of S) {
      if (!routes.has(s.routeId)) continue;
      const dir = s.goBack === '1' ? 1 : 0, key = s.routeId * 2 + dir;
      const stop = { id: s.Id, route: s.routeId, dir, key, seq: s.seqNo, name: s.nameZh, lng: +(s.showLon || s.longitude), lat: +(s.showLat || s.latitude) };
      (byKey.get(key) || byKey.set(key, []).get(key)).push(stop);
      if (!stations.has(stop.name)) stations.set(stop.name, { name: stop.name, lng: 0, lat: 0, n: 0 });
      const st = stations.get(stop.name); st.lng += stop.lng; st.lat += stop.lat; st.n++;
    }
    for (const st of stations.values()) { st.lng /= st.n; st.lat /= st.n; }
    for (const [key, list] of byKey) {
      list.sort((a, b) => a.seq - b.seq);
      const cum = [0];
      list.forEach((s, i) => { s.i = i; if (i) cum.push(cum[i - 1] + dist(list[i - 1], s)); });
      lines.set(key, { cum });
      allStops.push(...list);
    }
  }

  function load(){
    if (!staticP) staticP = loadStatic().then(refresh).catch(e => { staticP = null; throw e; });
    return staticP;
  }

  return {
    load, refresh, resolve, plan, rainAt, mins, clock,
    names: () => [...stations.keys()].sort((a, b) => a.localeCompare(b, 'zh-Hant')),
    route: id => routes.get(id),
    running: id => runCount.get(id) || 0,
    favTrips: () => readList('tp-fav-trips'),
    favRoutes: () => readList('tp-fav-routes').map(Number).filter(Boolean),
  };
})();
