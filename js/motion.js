// Pohyb a zpětná vazba UI. Animace se spouští jen z uživatelských událostí (klepnutí, přepnutí,
// otevření dialogu) – nikdy z vykreslení dat, které běží po každém snímku Firestore.
// Respektuje prefers-reduced-motion (CSS zkrátí animace, JS přeskočí pohybové efekty).

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';

/** Krátká vibrace na telefonu jako hmatové potvrzení (kde ji prohlížeč podporuje). */
export function haptic(ms = 8) {
  try { navigator.vibrate?.(ms); } catch { /* nepodporováno */ }
}

/** Pulse to confirm: tlačítko se „stiskne“ a vyšle prstenec; volitelně problikne i jiný prvek. */
export function pulse(el, { flash = null } = {}) {
  haptic();
  for (const [node, cls] of [[el, 'pulse'], [flash, 'flash']]) {
    if (!node) continue;
    node.classList.remove(cls);
    void node.offsetWidth; // restart animace
    node.classList.add(cls);
    node.addEventListener('animationend', () => node.classList.remove(cls), { once: true });
  }
}

/** Gumový odpor za okrajem: čím dál, tím méně se prvek posouvá (jako iOS). */
export function rubber(distance, dimension = 300, c = 0.55) {
  const sign = Math.sign(distance);
  const d = Math.abs(distance);
  return sign * (1 - 1 / ((d * c) / dimension + 1)) * dimension;
}

/** Reveal with masks: obsah se odkryje maskou shora dolů (nebo zasune ze strany při změně měsíce). */
export function reveal(el, direction = null) {
  if (!el || reduced()) return;
  const cls = direction === 'next' ? 'slide-left' : direction === 'prev' ? 'slide-right' : 'reveal';
  el.classList.remove('reveal', 'slide-left', 'slide-right');
  void el.offsetWidth;
  el.classList.add(cls);
  el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
}

// ---------------------------------------------------------------------------
// Dialogy: stage the focus + expand the same element
// ---------------------------------------------------------------------------
let lastPress = { el: null, at: 0 };

function updateStaged() {
  document.body.classList.toggle('staged', Boolean(document.querySelector('dialog[open]')));
}

/**
 * Dialog otevřený klepnutím na řádek (data-expand-source) „vyroste“ z tohoto řádku (FLIP),
 * ostatní dialogy přijedou zdola. Pozadí aplikace při otevřeném dialogu ustoupí.
 */
export function initDialogs() {
  document.addEventListener('pointerdown', (e) => {
    lastPress = { el: e.target.closest('[data-expand-source]'), at: performance.now() };
  }, true);
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function patchedShowModal(...args) {
    const source = performance.now() - lastPress.at < 600 ? lastPress.el : null;
    lastPress = { el: null, at: 0 };
    showModal.apply(this, args);
    updateStaged();
    this.addEventListener('close', updateStaged, { once: true });
    if (source && !reduced() && source.isConnected) expandFrom(this, source);
  };
}

function expandFrom(dialog, source) {
  const from = source.getBoundingClientRect();
  const to = dialog.getBoundingClientRect();
  if (!to.width || !to.height) return;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sx = Math.max(0.2, from.width / to.width);
  const sy = Math.max(0.05, from.height / to.height);
  dialog.getAnimations().forEach((a) => a.cancel()); // nahradí výchozí CSS animaci
  dialog.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.4, borderRadius: '12px' },
    { transform: 'none', opacity: 1, borderRadius: '24px' },
  ], { duration: 340, easing: EASE_OUT });
}

/**
 * Spodní listy na mobilu jdou stáhnout dolů za úchyt (data-sheet-grip). Tah nahoru klade
 * gumový odpor; po stažení o víc než 110 px se list zavře.
 */
export function initSheetDrag() {
  document.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('[data-sheet-grip]');
    const sheet = grip?.closest('dialog.sheet');
    if (!sheet || window.innerWidth >= 768) return;
    const startY = e.clientY;
    let dy = 0;
    grip.setPointerCapture(e.pointerId);
    sheet.style.transition = 'none';
    const move = (ev) => {
      dy = ev.clientY - startY;
      sheet.style.transform = `translateY(${dy > 0 ? dy : rubber(dy, 120)}px)`;
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      sheet.style.transition = `transform 260ms ${EASE_OUT}`;
      if (dy > 110) {
        sheet.style.transform = 'translateY(100%)';
        setTimeout(() => { sheet.close(); sheet.style.transform = ''; sheet.style.transition = ''; }, 220);
      } else {
        sheet.style.transform = '';
      }
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
}

/**
 * Vodorovné přetažení (změna měsíce). Prvek jde za prstem s gumovým odporem; po tahu přes
 * práh se zavolá onSwipe('prev'|'next'), jinak pružně vrátí. Svislé posouvání stránky zůstává.
 */
export function swipeable(el, onSwipe, { threshold = 72 } = {}) {
  let start = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || e.target.closest('button, a, input, select, textarea, [data-no-swipe]')) return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId, horizontal: null };
  });
  el.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (start.horizontal === null && Math.hypot(dx, dy) > 8) {
      start.horizontal = Math.abs(dx) > Math.abs(dy) * 1.3;
      if (start.horizontal) { el.setPointerCapture(e.pointerId); el.style.transition = 'none'; }
    }
    if (start.horizontal) el.style.transform = `translateX(${rubber(dx, 160)}px)`;
  });
  const end = (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const wasHorizontal = start.horizontal;
    start = null;
    if (!wasHorizontal) return;
    el.style.transition = `transform 320ms cubic-bezier(.34, 1.56, .64, 1)`;
    el.style.transform = '';
    if (Math.abs(dx) > threshold) { haptic(6); onSwipe(dx < 0 ? 'next' : 'prev'); }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

/** Plovoucí podklad aktivní záložky ve spodní navigaci (posune se pružně pod nové tlačítko). */
export function moveIndicator(indicator, target, { instant = false } = {}) {
  if (!indicator || !target || !target.offsetParent) return;
  if (instant) indicator.style.transition = 'none';
  indicator.style.width = `${target.offsetWidth}px`;
  indicator.style.transform = `translateX(${target.offsetLeft}px)`;
  if (instant) requestAnimationFrame(() => { indicator.style.transition = ''; });
}
