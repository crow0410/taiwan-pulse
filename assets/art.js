/* 台北交通脈搏：插圖（全部是程式畫的 SVG）
   TPArt.mood(speed)               時速 → 'stop' | 'slow' | 'go'，門檻和地圖的顏色一致（5、15）
   TPArt.bus({name, mood, flip})   小公車。順的時候笑、慢的時候抿嘴、塞住就冒汗；車身顏色＝速度顏色
   TPArt.bike(color)               YouBike
   TPArt.nap(text)                 沒有資料、還沒選東西時的畫面
   TPArt.street()                  首頁街景的背景（山、101、街屋、馬路），顏色由 site.css 的 --s-* 決定，日夜自動換
   每一頁標題旁的小圖也在這裡，依檔名自動放上去 */
const TPArt = (() => {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BODY = { go: ['#3E93F0', '#2670C6'], slow: ['#FFB938', '#D98F0B'], stop: ['#F2695D', '#C9443A'] };
  const mood = v => v < 5 ? 'stop' : v < 15 ? 'slow' : 'go';
  const INK = '#17324D';

  const FACE = {
    go: `<circle cx="121" cy="53" r="3.6"/><circle cx="143" cy="53" r="3.6"/><path d="M126 58q6 7 12 0" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`,
    slow: `<circle cx="121" cy="53" r="3.6"/><circle cx="143" cy="53" r="3.6"/><path d="M127 61h10" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`,
    stop: `<path d="M116 51q5 5 10 0M138 51q5 5 10 0" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/><path d="M126 63q3-4 6 0t6 0" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`
  };
  const wheel = x => `<g class="wheel"><circle cx="${x}" cy="74" r="12" fill="#22364C"/><circle cx="${x}" cy="74" r="5.5" fill="#DCE6EE"/><path d="M${x} 65v3M${x} 80v3M${x - 9} 74h3M${x + 6} 74h3" stroke="#6E8398" stroke-width="2" stroke-linecap="round"/></g>`;

  function bus({ name = '', mood: m = 'go', flip = false, run = false, cls = '' } = {}){
    const [c, d] = BODY[m], t = esc(name), wide = [...String(name)].length > 4;
    // 車頭朝右；flip 時整台翻面，路線牌另外放，字才不會反過來
    return `<svg class="tbus ${run ? 'run' : ''} ${cls}" viewBox="0 0 168 92" aria-hidden="true">
      <ellipse cx="84" cy="86" rx="72" ry="5" fill="#0B1730" opacity=".18"/>
      <g class="shell"><g ${flip ? 'transform="matrix(-1 0 0 1 168 0)"' : ''}>
        <rect x="42" y="3" width="50" height="14" rx="6" fill="${d}"/>
        <path d="M24 9H132C148 9 158 20 160 36L162 60Q162 74 148 74H20Q6 74 6 60V27Q6 9 24 9Z" fill="${c}"/>
        <path d="M6 58H162V60Q162 74 148 74H20Q6 74 6 60Z" fill="${d}"/>
        <rect x="15" y="18" width="24" height="22" rx="7" fill="#E9F6FF"/><rect x="44" y="18" width="24" height="22" rx="7" fill="#E9F6FF"/>
        <rect x="75" y="18" width="25" height="50" rx="7" fill="#E9F6FF"/><path d="M87.500 20v46" stroke="${d}" stroke-width="2.500"/>
        <path d="M108 25Q108 18 115 18H133Q146 18 149 31L151 42H115Q108 42 108 35Z" fill="#E9F6FF"/>
        <path d="M117 23l-5 11M125 23l-5 11" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/>
        <g fill="${INK}">${FACE[m]}</g>
        <circle cx="114" cy="60" r="4" fill="#FF9C94" opacity=".75"/><circle cx="150" cy="60" r="4" fill="#FF9C94" opacity=".75"/>
        <rect x="155" y="63" width="8" height="7" rx="3.500" fill="#FFF3C4"/>
        ${m === 'stop' ? '<path d="M157 8q7 9 0 13q-7-4 0-13z" fill="#8FD3F7" stroke="#fff" stroke-width="1.500"/>' : ''}
      </g>
      ${t ? `<g transform="translate(${flip ? 97 : 11} 45)"><rect width="60" height="19" rx="6" fill="#16222E"/><text x="30" y="14" text-anchor="middle" font-family="DotGothic16,sans-serif" font-size="${wide ? 11 : 14}" fill="#FFC24A" ${wide ? 'textLength="52" lengthAdjust="spacingAndGlyphs"' : ''}>${t}</text></g>` : ''}
      </g>${wheel(38)}${wheel(128)}</svg>`;
  }

  const bikeG = (x, y, s = 1, c = '#FFB31A') => `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="14" cy="38" r="12" stroke="var(--tire)" stroke-width="4"/><circle cx="60" cy="38" r="12" stroke="var(--tire)" stroke-width="4"/>
    <path d="M14 38a16 16 0 0 1 16-12M46 26a15 15 0 0 1 27 7" stroke="#fff" stroke-width="5"/>
    <path d="M14 38L27 18L46 30L60 38L51 11M27 18L34 38H14" stroke="${c}" stroke-width="5.500"/>
    <path d="M20 14h13M51 11l-7-3M51 11h8" stroke="var(--tire)" stroke-width="5"/>
    <path d="M55 15h15v10H58z" fill="#fff" stroke="var(--tire)" stroke-width="2.500"/></g>`;
  const bike = c => `<svg viewBox="0 0 76 54" aria-hidden="true">${bikeG(0, 0, 1, c)}</svg>`;

  const nested = (svg, x, y, w) => svg.replace('<svg ', `<svg x="${x}" y="${y}" width="${w}" height="${(w * 92 / 168).toFixed(1)}" `);
  const pole = (x, y, label = '公車') => `<g transform="translate(${x} ${y})"><rect x="25" y="26" width="6" height="72" rx="3" fill="#7F93A6"/><rect x="2" y="0" width="52" height="42" rx="12" fill="#1766C9"/><rect x="2" y="30" width="52" height="34" rx="8" fill="#fff"/><path d="M11 40h34M11 48h34M11 56h22" stroke="#A9BCCB" stroke-width="4" stroke-linecap="round"/><text x="28" y="22" text-anchor="middle" font-size="16" font-weight="800" fill="#fff">${label}</text></g>`;
  const ground = w => `<rect x="0" y="128" width="${w}" height="10" rx="5" fill="var(--ground,var(--card2))"/>`;
  const wrap = (w, inner) => `<svg viewBox="0 0 ${w} 140" aria-hidden="true">${ground(w)}${inner}</svg>`;

  const PAGE = {
    'youbike.html': () => wrap(300, `<rect x="16" y="92" width="268" height="10" rx="5" fill="#22364C"/>${[30, 108, 186].map((x, i) => `<rect x="${x + 28}" y="78" width="12" height="52" rx="5" fill="#5F7488"/><circle cx="${x + 34}" cy="88" r="3" fill="${i === 2 ? '#F2695D' : '#6FE0B5'}"/>`).join('')}${bikeG(28, 80, .95)}${bikeG(106, 80, .95)}`),
    'routes.html': () => wrap(300, `${nested(bus({ name: '307', mood: 'go' }), 66, 32, 186)}`),
    'stops.html': () => wrap(300, `${pole(24, 32, '站牌')}${nested(bus({ name: '262', mood: 'go' }), 106, 32, 186)}`),
    'jams.html': () => wrap(320, `${nested(bus({ name: '299', mood: 'stop' }), 0, 70, 112)}${nested(bus({ name: '紅25', mood: 'stop' }), 104, 70, 112)}${nested(bus({ name: '20', mood: 'slow' }), 208, 70, 112)}`),
    'plan.html': () => wrap(300, `<path d="M40 122C120 122 90 60 160 60S200 104 256 92" fill="none" stroke="#fff" stroke-width="16" stroke-linecap="round"/><path d="M40 122C120 122 90 60 160 60S200 104 256 92" fill="none" stroke="#1766C9" stroke-width="7" stroke-linecap="round" stroke-dasharray="1 15"/><circle cx="40" cy="120" r="12" fill="#55C79C" stroke="#fff" stroke-width="5"/><path d="M256 96c-22-26-19-54 0-54s22 28 0 54z" fill="#F2695D" stroke="#fff" stroke-width="5"/><circle cx="256" cy="64" r="7" fill="#fff"/>${nested(bus({ mood: 'go' }), 108, 12, 92)}`),
    'about.html': () => wrap(300, `${nested(bus({ name: '台北', mood: 'go' }), 0, 48, 150)}${bikeG(180, 76, 1)}`)
  };

  /* ---------- 首頁街景 ---------- */
  const rnd = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function house(x, w, h, c, sign, r){
    const y = 300 - h, cols = Math.max(2, Math.floor((w - 16) / 34)), gap = (w - cols * 22) / (cols + 1), rows = Math.floor((h - 66) / 34);
    let s = `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${c}"/>`;
    // 屋頂：水塔或鐵皮加蓋
    if (r() < .55) s += `<rect x="${x + w * .58}" y="${y - 26}" width="22" height="22" rx="6" fill="#C9D6DF"/><path d="M${x + w * .58 + 3} ${y - 4}v5M${x + w * .58 + 19} ${y - 4}v5" stroke="#8398A8" stroke-width="3"/><path d="M${x + w * .58} ${y - 17}h22" stroke="#9FB2C0" stroke-width="2"/>`;
    else s += `<path d="M${x + 12} ${y}v-14l${w * .22} -8l${w * .22} 8v14z" fill="#D98475"/>`;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const wx = x + gap + i * (22 + gap), wy = y + 14 + j * 34, lit = r() < .72;
      s += `<rect x="${wx}" y="${wy}" width="22" height="20" rx="5" fill="var(${lit ? '--s-win' : '--s-far'})"/>`;
      if (r() < .4) s += `<path d="M${wx - 1} ${wy + 14}h24M${wx + 5} ${wy + 10}v11M${wx + 11} ${wy + 10}v11M${wx + 17} ${wy + 10}v11" stroke="#fff" stroke-width="2" opacity=".8"/>`;
      else if (r() < .3) s += `<path d="M${wx + 2} ${wy + 21}h18" stroke="var(--s-tree)" stroke-width="7" stroke-linecap="round"/>`;
    }
    // 一樓店面：遮雨棚
    const ay = 300 - 48, n = Math.round(w / 14), sw = w / n;
    s += `<rect x="${x + 8}" y="${ay + 14}" width="${w - 16}" height="34" rx="4" fill="var(--s-win)"/>`;
    for (let i = 0; i < n; i++) s += `<path d="M${x + i * sw} ${ay}h${sw}v12a${sw / 2} ${sw / 2} 0 0 1 ${-sw} 0z" fill="${i % 2 ? '#FFFFFF' : sign[1]}"/>`;
    // 直式招牌
    const ch = [...sign[0]], sh = ch.length * 20 + 12;
    s += `<rect x="${x + w - 12}" y="${ay - sh - 8}" width="26" height="${sh}" rx="7" fill="${sign[1]}"/>` + ch.map((k, i) => `<text x="${x + w + 1}" y="${ay - sh + 12 + i * 20}" text-anchor="middle" font-size="16" font-weight="800" fill="#fff">${k}</text>`).join('');
    return s + '</g>';
  }
  const tree = (x, s = 1) => `<g transform="translate(${x} 300) scale(${s})"><rect x="-4" y="-34" width="8" height="36" rx="3" fill="#8A6A4F"/><circle cx="0" cy="-52" r="24" fill="var(--s-tree)"/><circle cx="-15" cy="-42" r="15" fill="var(--s-tree2)"/><circle cx="16" cy="-42" r="14" fill="var(--s-tree)"/></g>`;
  function street(){
    const r = rnd(20261), C = ['#F7D9B8', '#F3C4B4', '#CFE3D0', '#F6E3A1', '#C9D9EE', '#EFD3DC', '#DDE5EA'];
    const S = [['早餐', '#D8433A'], ['豆漿', '#0B7D5A'], ['書局', '#1766C9'], ['水果', '#D9772B'], ['藥局', '#0B7D5A'], ['麵', '#D8433A'], ['眼鏡', '#1766C9'], ['剪髮', '#B4487E'], ['文具', '#D9772B'], ['咖啡', '#7A5638']];
    let far = '', houses = '', x = -10, i = 0;
    while (x < 1600) { const w = 40 + r() * 46, h = 120 + r() * 80; far += `<rect x="${x}" y="${300 - h}" width="${w}" height="${h}" rx="6"/>`; x += w + 4; }
    x = -30;
    while (x < 1610) { const w = 96 + Math.round(r() * 44), h = 108 + Math.round(r() * 60); houses += house(x, w, h, C[i % C.length], S[i % S.length], r); x += w + 22; i++; }
    // 101：八節往外張的塔身
    let tower = '<g transform="translate(800 0)"><path d="M-54 300L-44 196H44L54 300z" fill="var(--s-tower)"/>';
    for (let k = 0; k < 7; k++) { const y = 196 - (k + 1) * 20; tower += `<path d="M-26 ${y + 20}L-33 ${y}H33L26 ${y + 20}z" fill="var(${k % 2 ? '--s-tower' : '--s-tower2'})"/><path d="M-20 ${y + 10}H20" stroke="var(--s-win)" stroke-width="3" stroke-linecap="round" opacity=".85"/>`; }
    tower += '<path d="M-18 56h36l-6-14h-24z" fill="var(--s-tower)"/><path d="M-3 42h6l-3-34z" fill="var(--s-tower2)"/></g>';
    const lanes = Array.from({ length: 21 }, (_, k) => `<rect x="${k * 80 + 6}" y="351" width="44" height="6" rx="3"/>`).join('');
    return `<svg class="street" viewBox="0 0 1600 460" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <path d="M0 300V214C120 150 210 176 320 206S520 130 660 176S900 220 1040 168S1300 96 1420 150S1560 190 1600 178V300z" fill="var(--s-hill1)"/>
      <path d="M0 300V250C140 210 260 236 380 246S640 206 780 236S1080 246 1200 214S1480 190 1600 232V300z" fill="var(--s-hill2)"/>
      <g fill="var(--s-far)">${far}</g>${tower}<g style="filter:brightness(var(--s-dim))">${houses}</g>
      ${[84, 372, 640, 975, 1248, 1510].map((t, k) => tree(t, .9 + (k % 3) * .12)).join('')}
      <rect y="298" width="1600" height="12" fill="var(--s-walk)"/><rect y="308" width="1600" height="5" fill="var(--s-kerb)"/>
      <rect y="312" width="1600" height="94" fill="var(--s-road)"/><g fill="var(--s-lane)">${lanes}</g>
      <rect y="404" width="1600" height="7" fill="var(--s-kerb)"/><rect y="410" width="1600" height="50" fill="var(--s-walk)"/>
    </svg>`;
  }

  const nap = (text, m = 'slow') => `<div class="nap">${bus({ mood: m })}<p>${text}</p></div>`;

  // 底圖換成跟網站同一套顏色；規則由上往下比對圖層名稱，第一個符合的生效
  const TOY = {
    streets: [[/background/, '#F1F6F4'], [/water/, '#A5DAF5'], [/park|grass|wood|pitch|track|cemetery/, '#BFE6C6'], [/sand/, '#F7EBC4'], [/residential/, 'rgba(232,240,240,.7)'],
      [/school|hospital/, '#F3EFD9'], [/motorway.*casing|trunk.*casing|secondary.*casing|link_casing/, '#E8BE6E'], [/casing/, '#CBD8DF'], [/motorway/, '#FFD071'], [/trunk|primary|secondary|link/, '#FFE7A6'], [/rail/, '#B3C3CE'], [/road|bridge|tunnel/, '#FFFFFF']],
    night: [[/background/, '#14233F'], [/water/, '#21497D'], [/park|wood|grass/, '#1C4550'], [/residential/, '#172845'], [/casing/, '#1A2C4C'], [/motorway/, '#6B6A66'], [/major/, '#435B86'], [/rail/, '#3D5277'], [/highway|road/, '#2C426B'], [/aeroway/, '#1B2D4D']]
  };
  function paintMap(map, night){
    for (const l of map.getStyle().layers) {
      if (l.type === 'symbol') {
        // 夜間的文字原本是黑色描邊，在深藍底上像髒塊
        if (!night || !l.layout?.['text-field'] || l.source !== 'openmaptiles') continue;
        map.setPaintProperty(l.id, 'text-color', /place/.test(l.id) ? '#E3EDFF' : '#A9BFE2');
        map.setPaintProperty(l.id, 'text-halo-color', '#14233F');
        continue;
      }
      if (l.source && l.source !== 'openmaptiles' || !/^(fill|line|background)$/.test(l.type) || /pattern|hatching|dashline|boundary/.test(l.id)) continue;
      const hit = TOY[night ? 'night' : 'streets'].find(([re]) => re.test(l.id));
      if (hit) map.setPaintProperty(l.id, l.type + '-color', hit[1]);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const f = PAGE[location.pathname.split('/').pop()], h = document.querySelector('main .section-h');
    if (f && h) { const d = document.createElement('div'); d.className = 'page-art'; d.innerHTML = f(); h.appendChild(d); }
    document.querySelectorAll('[data-nap]').forEach(e => { e.className = ''; e.innerHTML = nap(e.innerHTML, e.dataset.nap || 'go'); });
  });
  return { mood, bus, bike, bikeG, nap, street, paintMap, page: name => PAGE[name]() };
})();
