// Navigation au clavier (flèches + Entrée), comme avec une télécommande, en plus de la souris.
'use strict';
const Nav = (() => {
  const SEL = 'button:not([disabled]), input:not([type=range]), [data-nav]';

  function visible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
      // hors de l'écran : garder seulement ceux d'une liste qui défile (ils seront amenés à l'écran)
      return el.closest('.main, .home, .shelf-row, .cats, .st-main, .st-cats, .overlay, .chlist') !== null;
    }
    return getComputedStyle(el).visibility !== 'hidden';
  }

  function root() {
    for (const id of ['dialog', 'menu', 'settings', 'detail']) {
      const el = document.getElementById(id);
      if (el && !el.hidden) return el;
    }
    return document.getElementById('app');
  }

  function candidates(scope) { return [...scope.querySelectorAll(SEL)].filter(visible); }

  function best(cur, list, dir) {
    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let win = null, score = Infinity;
    for (const el of list) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let main, side, overlap;
      if (dir === 'ArrowRight') { if (b.left < a.right - 6) continue; main = b.left - a.right; side = Math.abs(by - ay); overlap = b.top < a.bottom && b.bottom > a.top; }
      else if (dir === 'ArrowLeft') { if (b.right > a.left + 6) continue; main = a.left - b.right; side = Math.abs(by - ay); overlap = b.top < a.bottom && b.bottom > a.top; }
      else if (dir === 'ArrowDown') { if (b.top < a.bottom - 6) continue; main = b.top - a.bottom; side = Math.abs(bx - ax); overlap = b.left < a.right && b.right > a.left; }
      else { if (b.bottom > a.top + 6) continue; main = a.top - b.bottom; side = Math.abs(bx - ax); overlap = b.left < a.right && b.right > a.left; }
      const s = Math.max(0, main) + side * (overlap ? 0.3 : 2.2) + (overlap ? 0 : 60);
      if (s < score) { score = s; win = el; }
    }
    return win;
  }

  function focus(el) {
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }

  function move(dir) {
    const scope = root();
    const list = candidates(scope);
    let cur = document.activeElement;
    if (!cur || cur === document.body || !scope.contains(cur) || !visible(cur)) {
      const first = scope.querySelector('.cat.on, .tab.on, .ch.on') || list[0];
      focus(first);
      return;
    }
    focus(best(cur, list, dir));
  }

  // renvoie vrai si la touche a été utilisée
  function handle(e) {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return false;
    const a = document.activeElement;
    if (a && a.tagName === 'INPUT' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const atStart = a.selectionStart === 0 && a.selectionEnd === 0;
      const atEnd = a.selectionStart === a.value.length;
      if (!(e.key === 'ArrowLeft' && atStart) && !(e.key === 'ArrowRight' && atEnd)) return false;
    }
    document.body.classList.add('kb');
    move(e.key);
    return true;
  }

  // la souris reprend la main : plus de cadre de sélection clavier
  let lx = -1, ly = -1;
  addEventListener('mousemove', (e) => {
    if (Math.abs(e.clientX - lx) + Math.abs(e.clientY - ly) > 3) document.body.classList.remove('kb');
    lx = e.clientX; ly = e.clientY;
  }, { passive: true });
  addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key === 'Enter') document.body.classList.add('kb'); });

  return { handle, focus, root, candidates };
})();
