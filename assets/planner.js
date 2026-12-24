/* 台北交通脈搏：路程規劃（plan.html 與首頁「我的通勤」共用）
   需要先載入 assets/site.js（TP 工具）。

   TPPlan.load()            載入路線、站牌（只抓一次）和即時資料，回傳 Promise
   TPPlan.refresh()         重新抓到站時間、公車速度、YouBike（約 30 秒一次）
   TPPlan.resolve(text)     完整站名 → 地點 {name,lng,lat}，不是完整站名就回傳 null
   TPPlan.unsure(text)      這個站名是很少車的小站、又有大很多的站也像 → true，先問一下比較好
   TPPlan.suggest(text, n)  打的字 → 最像的 n 個地點 [{name, sub, lng, lat}]，台／臺、簡體、少打幾個字都找得到
   TPPlan.plan(A, B)        非同步，回傳 { bus[], transfer[], busAll[], later[], bike, walk, all[], bestBus, bikeWins, pick, rain, mode }
                            bus 是直達，transfer 是轉一次公車；bestBus 是兩種裡最快的（看 kind 分辨）
                            busAll 是所有公車走法；later 是現在沒有公車時，有車的時候可以怎麼搭
   TPPlan.mode(v)           想怎麼去：all 都比較、bus 只搭公車、bike 只騎車；給 v 就存起來（localStorage 'tp-plan-mode'）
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
  const XFER = 250;     // 轉乘時最多走多遠換車
  const XGAIN = 3;      // 轉乘至少要比直達快幾分鐘才列出來
  const RAIN_KEEP = 10 * 60000;   // 天氣預報快取 10 分鐘

  const routes = new Map(), lines = new Map(), pathToRoute = new Map();
  let allStops = [], eta = new Map(), bikes = [], speedOf = new Map(), runCount = new Map(), citySpeed = 15, etaAt = 0;
  let staticP = null;
  let closed = false;   // true：現在沒有公車，改算「有車的時候」怎麼搭，不看即時到站和營運時間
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

  // 這個方向有沒有營運（夜間路線像 23:00–05:00 也算得對）；after 是幾分鐘後
  function inService(r, dir, after = 0){
    const h = r.hours && r.hours[dir]; if (!h) return true;
    const wk = [0, 6].includes(new Date().getDay());
    const [a, b] = wk && h[2] ? [h[2], h[3]] : [h[0], h[1]];
    if (!/^\d{4}$/.test(a || '') || !/^\d{4}$/.test(b || '')) return true;
    const now = new Date(Date.now() + after * 60000), t = now.getHours() * 100 + now.getMinutes();
    return +a <= +b ? t >= +a && t <= +b : t >= +a || t <= +b;
  }

  /* ---------- 找站名 ---------- */
  // 站名裡出現的繁體字和對應的簡體字，比對時一律換成簡體，繁簡、台臺都能通
  const T = '蘆總陽爺廟國電視學東興華車監軟體園區運匯場寧權醫龍門內樓長榮時報廣橋復壽淵聯動錦機臺網輔試莊徑財頭導創義郵懷頂羅廈觀紀館雙職環樹業兒鎮貨礦經貿灣宮師貴寶慶愛眾衛訓練雲協會濟將軍嶺舊鷺賢圓廠銘傳誠劍藝覽樂陸揮閒強麗農萬護稅漢進崙檳務錫養語蘭際營處齊綜銀號來島飾貞濱倫隊涼碼鈕釦庫線靈臨禪圍吳開鄰豐漁黃飲實溫圖書憲飯術穀鄭張戲簡啟聰剝臥鳳雛發磚饒週馬賓癆連暫腳駐適議紹賴僑敘烏滬繡瑤製璉產順靜專櫚親貓纜柵員喬購關綠戶積棲鋼勞糧踐題溝錢婦劇許媽風遠甌螢勢歷邊祿盤嗇輕軌變淨豬過陳鵝診迴達聖晉巖恆葉範獅崗無紅應勝鄉熱別絹絲遊擷燒楓瀨撫橫鐘紗闊祐歡亞滿萊歲鴨費極爐飛駝維閱跡楊設凍駕計資薈齡爾櫃雞倉覺當氣澗鶴潔態壺劉災夢麥彌獸棧魚煙鱒籟屬廳鷥遼辦願凱悅驗鯉帥縣藍間聽調棟續剛彎糶欄龜側億訊數蔣歸綏轉陰蓮聲濕說築輝籃儀選孫貫級詔輪統藥瑪戰蜆碩噴閣賽鵬壓鐵兩與檔禮鳴', S = '芦总阳爷庙国电视学东兴华车监软体园区运汇场宁权医龙门内楼长荣时报广桥复寿渊联动锦机台网辅试庄径财头导创义邮怀顶罗厦观纪馆双职环树业儿镇货矿经贸湾宫师贵宝庆爱众卫训练云协会济将军岭旧鹭贤圆厂铭传诚剑艺览乐陆挥闲强丽农万护税汉进仑槟务锡养语兰际营处齐综银号来岛饰贞滨伦队凉码钮扣库线灵临禅围吴开邻丰渔黄饮实温图书宪饭术谷郑张戏简启聪剥卧凤雏发砖饶周马宾痨连暂脚驻适议绍赖侨叙乌沪绣瑶制琏产顺静专榈亲猫缆栅员乔购关绿户积栖钢劳粮践题沟钱妇剧许妈风远瓯萤势历边禄盘啬轻轨变净猪过陈鹅诊回达圣晋岩恒叶范狮岗无红应胜乡热别绢丝游撷烧枫濑抚横钟纱阔佑欢亚满莱岁鸭费极炉飞驼维阅迹杨设冻驾计资荟龄尔柜鸡仓觉当气涧鹤洁态壶刘灾梦麦弥兽栈鱼烟鳟籁属厅鸶辽办愿凯悦验鲤帅县蓝间听调栋续刚弯粜栏龟侧亿讯数蒋归绥转阴莲声湿说筑辉篮仪选孙贯级诏轮统药玛战蚬硕喷阁赛鹏压铁两与档礼鸣';
  const simp = new Map([...T].map((c, i) => [c, [...S][i]]));
  const norm = s => [...s.normalize('NFKC').toLowerCase()].map(c => simp.get(c) || c).join('')
    .replace(/[\u3100-\u312f\u02c7\u02ca\u02cb\u02d9]/g, '').replace(/[^\p{L}\p{N}]/gu, '').replace(/火车站/g, '车站');
  const baseOf = n => n.replace(/[(（][^()（）]*[)）]\s*$/, '').trim() || n;
  const SAME = 450;      // 同名的站牌在多近以內算同一個地方

  // 把同一個地方的站牌（松山高中(基隆路)、松山高中(松隆)…）併成一筆；同名但在不同地方的分開
  let places = [], byName = new Map(), placesFor = null;
  function buildPlaces(){
    if (placesFor === bikes) return;
    placesFor = bikes;
    const groups = new Map(), add = (name, p, route) => {
      const base = baseOf(name), list = groups.get(base) || groups.set(base, []).get(base);
      let g = list.find(g => dist(g, p) <= SAME);
      if (!g) list.push(g = { lng: p.lng, lat: p.lat, n: 0, routes: new Set(), bikes: 0, names: new Map(), area: '' });
      if (route) { g.lng = (g.lng * g.n + p.lng) / (g.n + 1); g.lat = (g.lat * g.n + p.lat) / (g.n + 1); g.n++; g.routes.add(route); }
      else { g.bikes++; g.area = p.area; }
      g.names.set(name, (g.names.get(name) || 0) + 1);
    };
    for (const s of allStops) add(s.name, s, s.route);
    for (const b of bikes) add(b.name, b, 0);
    places = [];
    for (const [base, list] of groups) {
      list.sort((a, b) => b.routes.size - a.routes.size);
      list.forEach((g, i) => places.push({ base, name: base, g, split: list.length > 1, first: !i, far: !i && list.some(x => dist(x, g) > 1500), lng: g.lng, lat: g.lat, r: g.routes.size, key: norm(base), alias: [...g.names.keys()].filter(n => n !== base).map(n => [n, norm(n)]) }));
    }
    // 同名不同地方的，用附近最多車停的站來分辨
    const big = places.filter(p => p.r >= 5);
    for (const p of places) if (p.split) {
      const near = big.filter(q => q.base !== p.base && dist(p, q) < 700).sort((a, b) => b.r - a.r)[0] || places.filter(q => q.base !== p.base).reduce((a, q) => { const d = dist(p, q); return !a || d < a.d ? { d, base: q.base } : a; }, null);
      p.near = near ? near.base : '';
      if (!p.first && p.near) p.name = `${p.base}（近 ${p.near}）`;
    }
    byName = new Map();
    for (const p of places) if (!byName.has(p.name)) byName.set(p.name, p);
    // 帶括號的原始站名也認得，收藏過的路程才不會失效
    for (const p of places) for (const [n] of p.alias) if (!byName.has(n)) byName.set(n, { ...p, name: n });
  }

  const place = p => p && { name: p.name, lng: p.lng, lat: p.lat };
  function resolve(text){
    buildPlaces();
    return place(byName.get((text || '').trim())) || null;
  }

  const nearBig = p => { const q = places.filter(q => q.r >= 5 && q.base !== p.base && dist(p, q) < 700).sort((a, b) => b.r - a.r)[0]; return q ? q.base : ''; };
  // 打的字剛好是一個很少車的小站，但有大很多的站也像（打「西門」多半是要去捷運西門站）
  function unsure(text){
    const p = resolve(text) && byName.get(text.trim()); if (!p || p.r > 4) return false;
    return places.some(q => q.r >= 10 && q.r >= p.r * 5 && score(p.key, q.key) >= 60 && dist(p, q) > NEAR);
  }

  // 分數：開頭相同 > 中間出現 > 只在括號裡出現 > 字有照順序出現 > 有幾個字一樣
  function score(q, key){
    const at = key.indexOf(q);
    if (key === q) return 100;
    if (at === 0) return 80;
    if (at === 2 && key.startsWith('捷运')) return 80;
    if (at > 0) return 60;
    if (q.length < 2) return 0;
    let i = 0; for (const c of key) if (c === q[i]) i++;
    if (i === q.length) return 42;
    let hit = 0; for (let k = 0; k < q.length - 1; k++) if (key.includes(q.slice(k, k + 2))) hit++;
    const part = hit / (q.length - 1);
    if (part >= .3) return 14 + part * 22;
    if (q.length < 3) return 0;
    const same = [...new Set(q)].filter(c => key.includes(c)).length / new Set(q).size;   // 打錯一兩個字
    return same >= .6 ? 10 + same * 10 : 0;
  }
  function suggest(text, n = 8){
    buildPlaces();
    const q = norm(text || ''); if (!q) return [];
    const m = q.match(/^(?!捷运)(.+?)捷运站?$/), qs = m ? [q, '捷运' + m[1] + '站'] : [q];
    const out = [];
    for (const p of places) {
      let s = Math.max(...qs.map(q => score(q, p.key))), via = '';
      for (const [name, key] of p.alias) for (const q of qs) {
        const v = key === q ? 95 : key.includes(q) ? 50 : 0;
        if (v > s) { s = v; via = name; }
      }
      if (s) out.push({ p, s, via, rank: s + Math.log2(1 + p.r) * 3 - Math.max(0, p.key.length - q.length) * .6 });
    }
    out.sort((a, b) => b.rank - a.rank);
    const good = out.filter(x => x.s >= 42);
    return (good.length ? good : out).slice(0, n).map(({ p, via }) => ({ ...place(p),
      sub: [p.r ? `${p.r} 條公車` : '', p.g.bikes ? 'YouBike' : '', !p.r && p.g.area, (x => x ? `近 ${x}` : '')(p.far ? p.near : p.r && p.r <= 4 && p.first ? nearBig(p) : ''), via ? `站牌：${via}` : ''].filter(Boolean).join(' · ') }));
  }

  // 這個方向的首班車 "05:30"；現在是營運時間卻沒車的話回傳空字串
  function firstBus(r, dir){
    const h = r.hours && r.hours[dir], wk = [0, 6].includes(new Date().getDay()), a = h && (wk && h[2] ? h[2] : h[0]);
    return /^\d{4}$/.test(a || '') && !inService(r, dir) ? `${a.slice(0, 2)}:${a.slice(2)}` : '';
  }
  const speedNow = route => closed ? 15 : Math.max(8, Math.min(22, speedOf.get(route) || citySpeed));
  const more = d => d.length < 3 ? -20 : XGAIN;     // 直達不到三條時，慢 20 分鐘以內的轉乘也列出來當選擇
  const MODES = ['all', 'bus', 'bike'];
  function mode(v){
    if (MODES.includes(v)) { try { localStorage.setItem('tp-plan-mode', v); } catch (_) {} return v; }
    try { v = localStorage.getItem('tp-plan-mode'); } catch (_) {}
    return MODES.includes(v) ? v : 'all';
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
      const v = closed ? undefined : eta.get(o.s.id);
      if (!closed && !inService(r, o.s.dir) && !(v >= 0)) continue;   // 有即時到站時間就以即時為準
      if (v === -2 || v === -3 || v === -4) continue;      // 交管不停靠、末班已過、今日未營運
      for (const d of ds) {
        if (d.s.i <= o.s.i) continue;
        const walk1 = o.d * 1.2 / WALK, walk2 = d.d * 1.2 / WALK;
        const speed = speedNow(o.s.route);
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
    return [...best.values()].sort((a, b) => a.total - b.total);
  }

  /* ---------- 轉一次公車 ---------- */
  // 每公尺要幾分鐘（和直達用同一套車速）
  const pace = route => 1.25 / (speedNow(route) * 1000 / 60);

  // 這一站接下來幾班車各在幾秒後到（從資料抓下來那一刻起算）。
  // 官方每站只給「下一班」，所以往上游的站牌找：到站時間越往上游越小，突然變大的地方就是後面那班車。
  let arrMemo = new Map();
  function arrivals(key, i){
    const id = key * 1000 + i, hit = arrMemo.get(id); if (hit) return hit;
    const { stops, cum } = lines.get(key), sec = pace(stops[0].route) * 60, out = [];
    let prev = eta.get(stops[i].id);
    if (prev >= 0) {
      out.push(prev);
      for (let j = i - 1, T = 0; j >= 0 && out.length < 4; j--) {
        const e = eta.get(stops[j].id), step = (cum[j + 1] - cum[j]) * sec;
        if (e === -1 || e === -3 || e === -4) break;
        if (e == null || e < 0) { T += step; prev -= step; continue; }     // 這站不停靠或沒資料：用車速補
        if (e > prev + 90) { T += step; out.push(e + T); } else T += e < prev ? prev - e : step;
        prev = e;
      }
    }
    arrMemo.set(id, out);
    return out;
  }

  // t 分鐘後走到這一站，還要等多久；live 表示等的是現在已經在路上的車
  function waitAt(stop, t, age){
    const v = eta.get(stop.id), r = routes.get(stop.route);
    if (closed) return { wait: headway(r) / 2, live: false };
    if (v === -2 || v === -3 || v === -4) return null;
    const list = arrivals(stop.key, stop.i).map(s => (s - age) / 60), next = list.find(m => m >= t);
    if (next != null) return { wait: next - t, live: true };
    if (!inService(r, stop.dir, t)) return null;
    const h = headway(r); if (!(h > 0)) return null;
    if (!list.length) return { wait: h / 2, live: false };
    const last = list[list.length - 1];
    return { wait: Math.max(h / 2, last + h - t), live: false };      // 不知道確切時間，至少算半個班距，免得太樂觀
  }

  function transferOptions(A, B, direct){
    const age = (Date.now() - etaAt) / 1000, skip = new Set(direct.map(o => o.route));
    // 起點附近每條路線能上車的站、終點附近每條路線能下車的站
    const first = new Map(), last = new Map();
    for (const s of allStops) {
      const da = dist(s, A), db = dist(s, B); if (da > NEAR && db > NEAR) continue;
      const cum = lines.get(s.key).cum[s.i] * pace(s.route);
      if (da <= NEAR) {
        const walk = da * 1.2 / WALK, w = waitAt(s, walk, age);
        if (w && (closed || eta.get(s.id) >= 0 || inService(routes.get(s.route), s.dir))) {
          (first.get(s.key) || first.set(s.key, []).get(s.key)).push({ s, walk, ...w, score: walk + w.wait - cum });
        }
      }
      if (db <= NEAR && !skip.has(s.route)) {
        const walk = db * 1.2 / WALK;
        (last.get(s.key) || last.set(s.key, []).get(s.key)).push({ s, walk, score: cum + walk });
      }
    }
    // 第二段可以上車的站牌放進約 250 公尺的格子裡，找附近站牌才不用全部比一遍
    const CELL = 0.0026, grid = new Map(), cell = (x, y) => x * 100000 + y;
    const alight = new Map();   // 站牌 id → 從這裡上車的話，在哪一站下車最早到終點（至少坐 2 站）
    for (const [key, ds] of last) {
      const { stops } = lines.get(key);
      for (let j = stops.length - 3, d = null; j >= 0; j--) {
        const x = ds.find(x => x.s.i === j + 2);
        if (x && (!d || x.score < d.score)) d = x;
        if (!d) continue;
        alight.set(stops[j], d);
        const s = stops[j], k = cell(Math.floor(s.lng / CELL), Math.floor(s.lat / CELL));
        (grid.get(k) || grid.set(k, []).get(k)).push(s);
      }
    }
    const best = new Map();   // 每一對路線只留最快的換車地點
    for (const [key, os] of first) {
      const { stops, cum } = lines.get(key), p1 = pace(stops[0].route);
      for (let i = 2, o = null; i < stops.length; i++) {
        const y = os.find(y => y.s.i === i - 2);
        if (y && (!o || y.score < o.score)) o = y;                                // 到這一站為止，從哪裡上車最早到
        if (!o) continue;
        const off = stops[i], ride1 = (cum[i] - cum[o.s.i]) * p1, at = o.walk + o.wait + ride1;
        const cx = Math.floor(off.lng / CELL), cy = Math.floor(off.lat / CELL);
        for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (const on of grid.get(cell(x, y)) || []) {
          if (on.route === off.route) continue;
          const m = dist(off, on); if (m > XFER) continue;
          const d = alight.get(on), xwalk = m * 1.2 / WALK + 1;                 // 多留 1 分鐘下車、找站牌
          const ride2 = (lines.get(on.key).cum[d.s.i] - lines.get(on.key).cum[on.i]) * pace(on.route);
          const id = off.route + '|' + on.route, prev = best.get(id), least = at + xwalk + ride2 + d.walk;
          if (prev && least >= prev.total) continue;
          const w = waitAt(on, at + xwalk, age); if (!w) continue;
          const total = least + w.wait;
          if (!prev || total < prev.total) best.set(id, { o, off, on, d, ride1, ride2, xwalk, w, total });
        }
      }
    }
    const leg = (o, d, ride, w) => ({ route: o.route, r: routes.get(o.route), dir: o.dir, o, d, ride, wait: w.wait, live: w.live, stops: d.i - o.i });
    return [...best.values()].sort((a, b) => a.total - b.total).map(x => {
      const a = leg(x.o.s, x.off, x.ride1, x.o), b = leg(x.on, x.d.s, x.ride2, x.w);
      const v = eta.get(a.o.id), notes = [];
      if (!a.live || !b.live) notes.push(`${!a.live && !b.live ? '兩段' : a.live ? '第二段' : '第一段'}的等車時間依班距估計`);
      const tight = b.live && b.wait < 2 ? `換車時間很趕，沒趕上 ${b.r.name} 的話，大約要再等 ${Math.round(headway(b.r))} 分` : '';
      if (tight) notes.push(tight);
      return { kind: 'transfer', route: a.route, r: a.r, dir: a.dir, o: a.o, legs: [a, b], walk1: x.o.walk, xwalk: x.xwalk, walk2: x.d.walk, total: x.total,
        eta: a.live && v >= 0 && (v - age) / 60 >= x.o.walk ? Math.round(v - age) : null, tight, note: notes.join('；') };
    });
  }

  // 只留值得看的：要比直達快一截、比走路快，而且不要同一條路線一直重複
  function pickTransfers(list, bestDirect, walk, gain = XGAIN){
    const used = new Map(), out = [], max = bestDirect ? 2 : 4;
    for (const t of list) {
      if (out.length >= max || (bestDirect && t.total > bestDirect.total - gain)) break;
      if (walk && t.total >= walk.total) break;
      const ids = t.legs.map(l => l.route);
      if (ids.some(id => used.get(id) >= 2)) continue;
      ids.forEach(id => used.set(id, (used.get(id) || 0) + 1));
      out.push(t);
    }
    return out;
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
    const direct = busOptions(A, B), bus = direct.slice(0, 6), bike = bikeOption(A, B), walk = walkOption(A, B);
    const changes = transferOptions(A, B, direct), transfer = pickTransfers(changes, bus[0], walk);
    const byTime = (a, b) => a.total - b.total;
    const busAll = [bus, pickTransfers(changes, bus[0], null, more(bus))].flat().sort(byTime);   // 只看公車時，比走路慢的也列
    let later = [];
    if (!busAll.length) {
      closed = true;
      try {
        const d = busOptions(A, B), t = pickTransfers(transferOptions(A, B, d), d[0], null, more(d));
        later = [d.slice(0, 4), t].flat().sort(byTime).map(o => ({ ...o, later: true, note: '', tight: '', eta: null, first: (o.legs || [o]).map(l => firstBus(l.r, l.dir)).sort().pop() }));
      } finally { closed = false; }
    }
    const all = [bus, transfer, bike, walk].flat().filter(Boolean).sort((a, b) => a.total - b.total);
    const bestBus = transfer[0] || bus[0];     // 有列出來的轉乘一定比直達快
    const bikeFaster = !!bike && (!bestBus || bike.total + 2 <= bestBus.total);
    // 下雨或快下雨時，有公車就推薦公車；只有騎車能到時仍列出，但會提醒
    const want = mode();
    const bikeWins = want === 'bike' ? !!bike : want !== 'bus' && bikeFaster && !(rain && rain.wet && bestBus);
    const pick = want === 'bus' ? busAll[0] || null : bikeWins ? bike : want === 'bike' ? null : (bestBus || all[0] || null);
    return { mode: want, busAll, later, bus, transfer, bike, walk, all, bestBus, bikeFaster, bikeWins, pick, rain };
  }

  async function refresh(){
    const [E, B, Y] = await Promise.all([TP.gz('GetEstimateTime'), TP.gz('GetBusData'), TP.youbike().catch(() => bikes)]);
    eta = new Map(E.map(e => [e.StopID, +e.EstimateTime])); etaAt = Date.now(); arrMemo = new Map();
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
    }
    for (const [key, list] of byKey) {
      list.sort((a, b) => a.seq - b.seq);
      const cum = [0];
      list.forEach((s, i) => { s.i = i; if (i) cum.push(cum[i - 1] + dist(list[i - 1], s)); });
      lines.set(key, { cum, stops: list });
      allStops.push(...list);
    }
  }

  function load(){
    if (!staticP) staticP = loadStatic().then(refresh).catch(e => { staticP = null; throw e; });
    return staticP;
  }

  return {
    load, refresh, resolve, suggest, unsure, plan, mode, rainAt, mins, clock,
    route: id => routes.get(id),
    running: id => runCount.get(id) || 0,
    favTrips: () => readList('tp-fav-trips'),
    favRoutes: () => readList('tp-fav-routes').map(Number).filter(Boolean),
  };
})();
