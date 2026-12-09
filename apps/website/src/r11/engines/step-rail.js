// The site's one step rail (owner choice, 2026-11-29: the Workflows #one-run rail). A dotted line with a small node per
// stop; the current stop carries the larger amber dot, which walks between stops; each stop shows a dotted icon in the
// text colour with its label under it, and inactive labels are dim. A stop where a person decides gets an amber node and
// a small amber note under its label ("Waits for you"). On phones (fit() below) the stops share the width when every
// label's longest word fits its share; otherwise the rail scrolls sideways a whole stop at a time, showing an exact number
// of stops, so a label is never cut at the edge, and the current stop is kept in view. Styles: components/step-rail.css.
//
// Consumers: the renderer's `loop` and `walk` sections (armWalk below; use cases' #journey too), engines/ship-journey.js (Servers #server-story and #ship, Deployments
// #journey), Workflows #approvals, and any other numbered process a reader steps through.
//
//   import { stepRailHTML, armStepRail } from '../engines/step-rail.js';
//   html: stepRailHTML({ id: 'ship', label: 'From idea to live app', stops: [{ id: 'describe', label: 'Describe', icon: 'chat' }, …] })
//   const rail = armStepRail(sec.querySelector('[data-step-rail]'), { onPick: (i) => { rail.select(i); rail.walk(i); show(i); } });
//
// A stop: { id?, label, icon?, gate?, note? }. `icon` is a DOT_ICONS key (engines/doticon.js); `gate` paints the amber node
// and the note (default "Waits for you"). Each stop is a tab: pass `id` and give the panel for stop `s` the id
// `${id}-p-${s.id ?? index}` and `aria-labelledby="${id}-t-${s.id ?? index}"` (stepTabIds gives both).

export const WAITS_FOR_YOU = 'Waits for you';

const phoneQ = typeof matchMedia === 'function' ? matchMedia('(max-width: 720px)') : { matches: false };
// The narrowest share of the width a stop takes when all stops fit, and the narrowest stop when the rail scrolls.
const FIT_CELL = 60;
const SCROLL_CELL = 80;
// The server's guess at fit(): the phone width it assumes and a label character's width at the phone size (14px).
const PHONE_HINT = 360;
const CHAR_HINT = 7.8;
let measureCtx;
const getMeasureCtx = () => {
  if (measureCtx === undefined) {
    measureCtx = typeof document === 'object' ? document.createElement('canvas').getContext('2d') : null;
  }
  return measureCtx;
};
/** The widest single word across labels sharing one font, resolving computed font once instead of N times. */
const widestLabelWord = (labels) => {
  const ctx = getMeasureCtx();
  if (!ctx || !labels.length) return 0;
  // Built from the longhands: Chromium serializes the `font` shorthand as "" for these labels, and the canvas then
  // measured in its 10px default, so long words were judged to fit and overlapped their neighbours.
  const s = getComputedStyle(labels[0]);
  ctx.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
  let widest = 0;
  for (const el of labels) {
    for (const w of el.textContent.split(/\s+/)) {
      if (!w) continue;
      const width = ctx.measureText(w).width;
      if (width > widest) widest = width;
    }
  }
  return widest;
};

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** The tab and panel ids for stop `i` of the rail `id`. */
export const stepTabIds = (id, stop, i) => {
  const k = stop?.id ?? i;
  return { tab: `${id}-t-${k}`, panel: `${id}-p-${k}` };
};

/** The rail's markup. `selected` is the stop that starts current (default 0, -1 for none); `panel` names one shared panel
 *  id when every stop drives the same panel. `progress` draws a read-only rail (a run's progress the reader watches, not
 *  steps they pick): plain list items, the current one marked aria-current. */
export function stepRailHTML({ id, stops, label, selected = 0, panel, progress = false }) {
  const items = stops
    .map((s, i) => {
      const ids = stepTabIds(id, s, i);
      const note = s.gate ? s.note || WAITS_FOR_YOU : s.note || '';
      if (progress)
        return `<li><span class="ed-stop" data-stop="${i}"${i === selected ? ' aria-current="step"' : ''}${s.gate ? ' data-gate' : ''}>${
          s.icon ? `<canvas data-dot-icon="${esc(s.icon)}" data-size="36" aria-hidden="true"></canvas>` : ''
        }<b>${esc(s.label)}</b><em>${esc(note)}</em></span></li>`;
      return `<li role="presentation"><button type="button" role="tab" class="ed-stop" id="${ids.tab}" aria-controls="${panel || ids.panel}" aria-selected="${i === selected}" tabindex="${i === selected ? 0 : -1}" data-stop="${i}"${s.gate ? ' data-gate' : ''}>${
        s.icon
          ? `<canvas data-dot-icon="${esc(s.icon)}" data-size="36" aria-hidden="true"></canvas>`
          : ''
      }<b>${esc(s.label)}</b><em>${esc(note)}</em></button></li>`;
    })
    .join('');
  // Phones: armStepRail's fit() decides on the client whether every stop shares the width or the rail scrolls by whole
  // stops. The server HTML starts in the decision it will most likely reach on a 360 px phone (each label's longest word
  // against its share), so the rail does not change height when the script arrives; fit() still makes the exact call.
  // Wider layouts ignore both attributes (step-rail.css styles them only on phones).
  const word = Math.max(0, ...stops.flatMap((s) => String(s.label ?? '').split(/\s+/).map((w) => w.length)));
  const fitHint = (PHONE_HINT - 40) / Math.max(1, stops.length) >= Math.max(FIT_CELL, word * CHAR_HINT + 8);
  return `<div class="ed-loop__rail" data-step-rail data-quiet${fitHint ? ' data-fit' : ' data-scroll'} style="--n:${stops.length}"><ol class="ed-loop__stops"${progress ? '' : ' role="tablist"'} aria-label="${esc(label)}">${items}</ol><span class="ed-loop__agent" aria-hidden="true"></span></div>`;
}

/**
 * Arms a rail made by stepRailHTML. `onPick(i, how)` runs when the reader clicks a stop or moves with the arrow keys
 * (how: 'click' | 'key'); without it a pick selects the stop and walks the dot there. Returns:
 *   select(i, { focus })  marks stop i current (aria-selected, roving tabindex; aria-current on a progress rail) and keeps
 *                         it in view
 *   walk(i, { jump })     moves the amber dot to stop i (jump: without the walk; -1 hides it)
 *   gate(i, on, note?)    turns stop i's "waits for you" node and note on or off
 *   destroy()
 */
export function armStepRail(rail, { onPick } = {}) {
  const btns = [...rail.querySelectorAll('.ed-stop')];
  const agent = rail.querySelector('.ed-loop__agent');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Start on the stop the markup marked current (none on a progress rail that has not started).
  let at = btns.findIndex((b) => b.getAttribute('aria-selected') === 'true' || b.getAttribute('aria-current') === 'step');
  let placed = false;

  // Offsets inside the rail's scrolled content: on phones the rail is the scroll container, so its scroll offset counts.
  const offset = (b) => {
    const r = rail.getBoundingClientRect();
    const o = b.getBoundingClientRect();
    return { left: o.left - r.left + rail.scrollLeft, top: o.top - r.top + rail.scrollTop, width: o.width };
  };
  const place = (measured) => {
    const b = btns[at];
    if (!b || !agent) return;
    const o = measured || offset(b);
    agent.style.setProperty('--x', `${o.left + o.width / 2}px`);
    agent.style.setProperty('--y', `${o.top + 4}px`);
  };
  // Phones: fit every stop in the width when each label's longest word fits its share; otherwise show `shown` whole stops
  // (--cell wide, at least SCROLL_CELL) and scroll by whole stops. Wider layouts keep the stylesheet's even grid.
  let shown = 0;
  const labels = [...rail.querySelectorAll('.ed-stop b')];
  const fit = () => {
    // Measure from the stylesheet's own layout (its padding), not the previous decision's.
    if (rail.hasAttribute('data-fit')) rail.removeAttribute('data-fit');
    if (rail.hasAttribute('data-scroll')) rail.removeAttribute('data-scroll');
    shown = 0;
    const w = rail.clientWidth;
    if (!phoneQ.matches || !w) return;
    const words = widestLabelWord(labels);
    const pad = parseFloat(getComputedStyle(rail).paddingLeft) || 0;
    const fits = (w - 2 * pad) / btns.length >= Math.max(FIT_CELL, words + 8);
    rail.toggleAttribute('data-fit', fits);
    rail.toggleAttribute('data-scroll', !fits);
    shown = fits ? btns.length : Math.max(1, Math.floor(w / SCROLL_CELL));
    if (!fits) rail.style.setProperty('--cell', `${w / shown}px`);
  };
  const reveal = (i) => {
    if (!btns[i] || !shown || shown >= btns.length) return;
    const first = Math.min(Math.max(0, i - Math.floor((shown - 1) / 2)), btns.length - shown);
    rail.scrollTo({ left: first * (rail.clientWidth / shown), behavior: reduce ? 'auto' : 'smooth' });
  };
  const select = (i, { focus = false } = {}) => {
    btns.forEach((b, k) => {
      if (b.tagName !== 'BUTTON') {
        if (k === i) b.setAttribute('aria-current', 'step');
        else b.removeAttribute('aria-current');
        return;
      }
      b.setAttribute('aria-selected', String(k === i));
      b.tabIndex = k === i ? 0 : -1;
    });
    if (focus) btns[i]?.focus({ preventScroll: true });
    reveal(i);
  };
  const walk = (i, { jump = false } = {}) => {
    if (!agent) return;
    if (i < 0) {
      // No current stop (a progress rail before it starts): the dot steps aside until a stop is current.
      agent.style.opacity = '0';
      return;
    }
    const b = btns[i];
    // Read layout geometry BEFORE mutating styles/attributes to avoid write-then-read reflow.
    const measured = b ? offset(b) : null;
    agent.style.opacity = '';
    at = i;
    const instant = jump || reduce || !placed;
    agent.toggleAttribute('data-jump', instant);
    if (measured) place(measured);
    if (instant) {
      agent.getBoundingClientRect();
      requestAnimationFrame(() => agent.toggleAttribute('data-jump', false));
    }
    placed = true;
  };
  const gate = (i, on, note) => {
    const b = btns[i];
    if (!b) return;
    b.toggleAttribute('data-gate', on);
    const em = b.querySelector('em');
    if (em) em.textContent = on ? note || WAITS_FOR_YOU : '';
  };
  const pick =
    onPick ||
    ((i) => {
      select(i);
      walk(i);
    });

  const ac = new AbortController();
  btns.forEach((b, i) => {
    if (b.tagName !== 'BUTTON') return;
    b.addEventListener('click', () => pick(i, 'click'), { signal: ac.signal });
    b.addEventListener(
      'keydown',
      (e) => {
        const to = {
          ArrowRight: i + 1,
          ArrowLeft: i - 1,
          Home: 0,
          End: btns.length - 1,
        }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        const k = (to + btns.length) % btns.length;
        pick(k, 'key');
        btns[k].focus({ preventScroll: true });
      },
      { signal: ac.signal },
    );
  });
  let lastW = -1;
  const relayout = (placeDot = true) => {
    if (rail.clientWidth !== lastW) {
      lastW = rail.clientWidth;
      fit();
      reveal(Math.max(0, at));
    }
    if (placeDot) place();
  };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => relayout(true)) : null;
  ro?.observe(rail);
  const refit = () => ((lastW = -1), relayout(true));
  phoneQ.addEventListener?.('change', refit, { signal: ac.signal });
  document.fonts?.ready.then(() => !ac.signal.aborted && refit()); // word widths change when the web font arrives
  requestAnimationFrame(() => {
    relayout(false);
    walk(at, { jump: true });
  });

  return {
    select,
    walk,
    gate,
    destroy: () => (ac.abort(), ro?.disconnect()),
    get count() {
      return btns.length;
    },
  };
}

/**
 * Arms a walkthrough (editorialRenderer walkHTML: the renderer's `walk` sections and every use case's #journey): its
 * rail picks the stop, and the screen layers [data-wl], the captions [data-wc] and the previous/next buttons
 * [data-wstep="-1|1"] all follow that one current stop. Returns destroy().
 */
export function armWalk(el) {
  const railEl = el.querySelector('[data-step-rail]');
  const layers = [...el.querySelectorAll('[data-wl]')];
  const caps = [...el.querySelectorAll('[data-wc]')];
  if (!railEl || !layers.length) return () => {};
  let cur = 0;
  const go = (i) => {
    cur = (i + layers.length) % layers.length;
    rail.select(cur);
    rail.walk(cur);
    layers.forEach((l, k) => l.toggleAttribute('data-on', k === cur));
    caps.forEach((c, k) => c.toggleAttribute('data-on', k === cur));
  };
  const rail = armStepRail(railEl, { onPick: go });
  const ac = new AbortController();
  el.querySelectorAll('[data-wstep]').forEach((b) =>
    b.addEventListener('click', () => go(cur + Number(b.dataset.wstep || 0)), { signal: ac.signal }),
  );
  return () => (ac.abort(), rail.destroy());
}
