/* 台北交通脈搏：淺色／深色切換
   預設跟著系統；按下切換鈕後記住選擇。選回跟系統相同的那一邊時，就恢復「跟著系統」。
   放在 <head> 裡同步載入，頁面畫出來之前就套好顏色，不會先閃一下另一種。 */
(() => {
  const KEY = 'tp-theme', root = document.documentElement, mq = matchMedia('(prefers-color-scheme: dark)');
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch (_) {}
  if (saved !== 'light' && saved !== 'dark') saved = null;
  const listeners = [];
  const system = () => mq.matches ? 'dark' : 'light';
  const effective = () => saved || system();

  const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  function paint(btn){
    const dark = effective() === 'dark', label = dark ? '切換成淺色模式' : '切換成深色模式';
    btn.innerHTML = dark ? SUN : MOON;
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
  function apply(){
    if (saved) root.dataset.theme = saved; else delete root.dataset.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', effective() === 'dark' ? '#12203A' : '#EAF4FB');
    document.querySelectorAll('[data-theme-toggle]').forEach(paint);
  }
  function changed(){ apply(); const t = effective(); listeners.forEach(f => f(t)); }

  window.TPTheme = {
    get effective(){ return effective(); },
    toggle(){
      const next = effective() === 'dark' ? 'light' : 'dark';
      saved = next === system() ? null : next;
      try { saved ? localStorage.setItem(KEY, saved) : localStorage.removeItem(KEY); } catch (_) {}
      changed();
    },
    onChange(fn){ listeners.push(fn); }
  };
  mq.addEventListener('change', () => { if (!saved) changed(); });
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-theme-toggle]').forEach(b => { paint(b); b.addEventListener('click', () => TPTheme.toggle()); });
  });
})();
