/* 兩個對決共用的「跟電腦對打」介面：開打前的選單（陣營、難度、招式說明）、倒數、結果卡片。
   PLAY_UI.setup({ key, title, how, sides:[{ id, name, color, desc, moves:[{ name, key, tip }] }], start(side, level) })
   PLAY_UI.result({ title, color, sum, rows:[[名稱, 你, 電腦]], again, swap, menu })　PLAY_UI.count(root, done) */
(() => {
'use strict';
const css = document.createElement('style');
css.textContent = `
.pv-dlg{border:0;padding:0;margin:auto;width:min(620px,calc(100vw - 24px));max-height:calc(100dvh - 24px);border-radius:26px;background:var(--panel-solid);color:var(--ink);font:15px/1.6 var(--sans);box-shadow:0 24px 60px rgb(4 10 24 / .5);overflow:auto}
.pv-dlg::backdrop{background:rgb(6 14 28 / .55)}
.pv-in{padding:24px;display:grid;gap:18px;grid-template-columns:minmax(0,1fr)}
.pv-dlg h2{margin:0;font-size:24px;font-weight:800;line-height:1.3}
.pv-dlg h2:focus{outline:none}
.pv-dlg h3{margin:0 0 8px;font-size:15px;font-weight:800}
.pv-dlg p{margin:0;color:var(--ink-2)}
.pv-sides{display:grid;grid-template-columns:1fr 1fr;gap:10px}
:where(.pv-dlg,.pv-ui) button{all:unset;box-sizing:border-box;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.pv-dlg button:focus-visible,.pv-ui button:focus-visible{outline:3px solid #FFC530;outline-offset:2px}
.pv-side{padding:14px 16px;border-radius:18px;background:var(--row);border:3px solid transparent;display:block}
.pv-side b{display:flex;align-items:center;gap:8px;font-size:18px;font-weight:800}
.pv-side b::before{content:"";width:18px;height:18px;border-radius:50%;background:var(--c);flex:none}
.pv-side span{display:block;margin-top:4px;font-size:13.5px;line-height:1.55;color:var(--ink-2)}
.pv-side[aria-checked=true]{border-color:var(--c);background:var(--panel-solid)}
.pv-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:4px;border-radius:16px;background:var(--row)}
.pv-seg button{min-height:44px;border-radius:12px;text-align:center;font-weight:700;display:flex;align-items:center;justify-content:center}
.pv-seg button[aria-checked=true]{background:var(--panel-solid);box-shadow:0 2px 0 var(--line)}
.pv-moves{margin:0;padding:0;list-style:none;display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 12px;font-size:14px}
.pv-moves li{display:contents}
.pv-moves b{font-weight:800;white-space:nowrap}
.pv-moves span{color:var(--ink-2)}
.pv-acts{display:flex;gap:10px;flex-wrap:wrap}
.pv-acts button{flex:1 1 130px;min-height:48px;padding:0 16px;border-radius:14px;font-weight:700;display:flex;align-items:center;justify-content:center;background:var(--row)}
.pv-dlg .pv-acts .pri{background:var(--yolk);color:var(--on-yolk);box-shadow:0 3px 0 var(--yolk-edge)}
.pv-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
.pv-table th,.pv-table td{white-space:nowrap;padding:8px 4px;border-bottom:1px solid var(--line);text-align:right;font-weight:700}
.pv-table th:first-child,.pv-table td:first-child{text-align:left;font-weight:500;color:var(--ink-2)}
.pv-table thead th{font-size:13px;color:var(--ink-2)}
.pv-count{position:absolute;left:50%;top:42%;transform:translate(-50%,-50%);font-size:clamp(80px,16vw,150px);font-weight:800;line-height:1;color:#fff;text-shadow:0 6px 0 rgb(6 12 26 / .55),0 0 30px rgb(6 12 26 / .6)}
.pv-count.pop{animation:pvpop .8s cubic-bezier(.2,1.3,.4,1)}
@keyframes pvpop{from{transform:translate(-50%,-50%) scale(1.5);opacity:0}30%{opacity:1}}
.pv-two{display:grid;gap:8px}
@media (max-width:480px){.pv-table{font-size:13.5px}.pv-in{padding:18px;gap:14px}.pv-side{padding:12px}.pv-dlg h2{font-size:21px}}
@media (prefers-reduced-motion:reduce){.pv-count.pop{animation:none}}`;
document.head.appendChild(css);
const dlg = document.createElement('dialog');
dlg.className = 'pv-dlg'; document.body.appendChild(dlg);
const LV = PLAY_RULES.LEVELS, store = { get(k, d){ try { return localStorage.getItem(k) || d; } catch (_) { return d; } }, set(k, v){ try { localStorage.setItem(k, v); } catch (_) {} } };
let onClose = null;
dlg.addEventListener('close', () => { const f = onClose; onClose = null; if (f) f(); });
// 選單開著時，按鍵不要傳到地圖或遊戲
dlg.addEventListener('keydown', e => e.stopPropagation());
const open = html => { dlg.innerHTML = `<div class="pv-in">${html}</div>`; if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; const h = dlg.querySelector('h2'); h.tabIndex = -1; h.focus({ preventScroll: true }); };
const shut = () => { onClose = null; if (dlg.open) dlg.close(); };

function radios(root, pick){   // 方向鍵可以切換的單選
  root.addEventListener('click', e => { const b = e.target.closest('[role=radio]'); if (b) pick(b.dataset.v); });
  root.addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault();
    const L = [...root.querySelectorAll('[role=radio]')], b = L[(L.indexOf(document.activeElement) + d + L.length) % L.length]; b.focus(); pick(b.dataset.v);
  });
}
const mark = (root, v) => { for (const b of root.querySelectorAll('[role=radio]')) { const on = b.dataset.v === v; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; } };

function setup(o){
  const kS = 'tp-play-' + o.key, kL = kS + '-lv';
  let side = store.get(kS, o.sides[0].id), lv = store.get(kL, 'easy');
  if (!o.sides.some(s => s.id === side)) side = o.sides[0].id; if (!LV[lv]) lv = 'easy';
  open(`<div><h2>${o.title}</h2><p>${o.how}</p></div>
<div><h3 id="pvS">選陣營</h3><div class="pv-sides" role="radiogroup" aria-labelledby="pvS">${o.sides.map(s => `<button type="button" class="pv-side" role="radio" data-v="${s.id}" style="--c:${s.color}"><b>${s.name}</b><span>${s.desc}</span></button>`).join('')}</div></div>
<div><h3 id="pvL">電腦的難度</h3><div class="pv-seg" role="radiogroup" aria-labelledby="pvL">${Object.entries(LV).map(([k, v]) => `<button type="button" role="radio" data-v="${k}">${v.name}</button>`).join('')}</div></div>
<div class="pv-acts"><button type="button" class="pri" data-go>開始</button><button type="button" data-no>取消</button></div>
<div><h3>招式</h3><ul class="pv-moves"></ul></div>`);
  const S = dlg.querySelector('.pv-sides'), L = dlg.querySelector('.pv-seg'), M = dlg.querySelector('.pv-moves');
  const pickS = v => { side = v; mark(S, v); M.innerHTML = o.sides.find(s => s.id === v).moves.map(m => `<li><b>${m.name}</b><span>${m.tip}</span></li>`).join(''); };
  const pickL = v => { lv = v; mark(L, v); };
  radios(S, pickS); radios(L, pickL); pickS(side); pickL(lv);
  dlg.querySelector('[data-go]').addEventListener('click', () => { store.set(kS, side); store.set(kL, lv); shut(); o.start(side, lv); });
  dlg.querySelector('[data-no]').addEventListener('click', () => dlg.close());
}
function result(o){
  open(`<div><h2 style="color:var(--ink)">${o.title}</h2><p>${o.sum}</p></div>
<table class="pv-table"><thead><tr><th scope="col"><span hidden>項目</span></th><th scope="col">你</th><th scope="col">電腦</th></tr></thead><tbody>${o.rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody></table>
${o.tip ? `<p>${o.tip}</p>` : ''}
<div class="pv-acts"><button type="button" class="pri" data-r="again">再打一場</button><button type="button" data-r="swap">換邊打</button><button type="button" data-r="menu">改難度</button><button type="button" data-r="quit">結束</button></div>`);
  onClose = o.quit;
  dlg.querySelector('.pv-acts').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (!b) return; shut(); o[b.dataset.r](); });
}
function count(root, done){
  const el = document.createElement('div'); el.className = 'pv-count'; el.setAttribute('role', 'status'); root.appendChild(el);
  let n = 3, timer = 0; const tick = () => { if (n < 0) { el.remove(); return; } el.textContent = n || '開打'; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); if (!n) done(); n--; timer = setTimeout(tick, 750); }; tick();
  return () => { clearTimeout(timer); el.remove(); };
}
window.PLAY_UI = { setup, result, count, shut, get open(){ return dlg.open; } };
})();
