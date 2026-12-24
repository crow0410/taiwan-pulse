/* 讓電腦自己互打，看兩邊的勝率和每一招的用處。
   用法：node tools/balance.js [場數，預設 1000] [duel 或 lanes，不寫就兩個都跑] */
const { duel, lanes, DUEL, LANES } = require('../assets/fx-play-rules.js');
const N = +process.argv[2] || 1000, only = process.argv[3];
const pct = v => (v * 100).toFixed(1).padStart(5) + '%';

function run(make, sides, la, lb, n, ban, seed0 = 1){
  const DT = make === lanes ? .1 : 1 / 30;   // 即時格鬥要算細一點，出牌的 0.1 秒一步就夠
  const r = { [sides[0]]: 0, [sides[1]]: 0, draw: 0, ko: 0, time: 0, used: {}, by: {}, hits: {}, left: 0 };
  for (let i = 0; i < n; i++) {
    const g = make({ seed: seed0 + i * 7919, ban, on: (e, p) => { if (e === 'over' && p.ko) r.ko++; } }), a = g.bot(sides[0], la), b = g.bot(sides[1], lb);
    while (!g.S.over) { if (i % 2) { a(DT); b(DT); } else { b(DT); a(DT); } g.step(DT); }
    r[g.S.win]++; r.time += g.S.t / n;
    for (const s of sides) for (const [k, src] of [['used', g.S[s].used], ['by', g.S[s].by || {}], ['hits', g.S[s].hits || {}]]) for (const id in src) r[k][s + '.' + id] = (r[k][s + '.' + id] || 0) + src[id] / n;
  }
  r.rate = (r[sides[0]] + r.draw / 2) / n; return r;
}
function report(title, make, sides, names, list){
  console.log('\n【' + title + '】每組 ' + N + ' 場');
  for (const l of ['easy', 'normal', 'hard']) { const r = run(make, sides, l, l, N); console.log(`  ${l.padEnd(6)} 同難度：${names[0]} ${pct(r.rate)}　平局 ${pct(r.draw / N)}　提早分出勝負 ${pct(r.ko / N)}　平均 ${r.time.toFixed(0)} 秒`); }
  const up = run(make, sides, 'hard', 'normal', N / 2), dn = run(make, sides, 'normal', 'hard', N / 2), e1 = run(make, sides, 'normal', 'easy', N / 2), e2 = run(make, sides, 'easy', 'normal', N / 2);
  console.log(`  困難打普通 ${pct((up.rate + 1 - dn.rate) / 2)}　普通打輕鬆 ${pct((e1.rate + 1 - e2.rate) / 2)}`);
  const b = run(make, sides, 'normal', 'normal', N);
  console.log('  每一招（普通）：拿掉它會少多少勝率');
  for (const s of sides) for (const k of list[s]) {
    const r = run(make, sides, 'normal', 'normal', N, { [s]: k.id }), d = s === sides[0] ? b.rate - r.rate : r.rate - b.rate, id = s + '.' + k.id;
    const hit = b.hits[id] ? `命中 ${pct(b.hits[id] / b.used[id])}` : '', dm = b.by[id] ? `每場傷害 ${b.by[id].toFixed(1)}` : '';
    console.log(`    ${(s + ' ' + k.name).padEnd(14, '　')} 用 ${(b.used[id] || 0).toFixed(1)} 次　${pct(d)}　${hit}　${dm}`);
  }
  if (b.by['blue.mix']) console.log('    蒼＋赫合成茈 每場傷害 ' + b.by['blue.mix'].toFixed(1));
}
if (only !== 'lanes') report('信義區對決', duel, ['blue', 'red'], ['五條悟', '宿儺'], DUEL.SKILLS);
if (only !== 'duel') report('尖峰對決', lanes, ['flow', 'jam'], ['車流', '壅塞'], LANES.CARDS);
