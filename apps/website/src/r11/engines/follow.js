// Follow levels — one shared interactive block (Teams #follow, Discussions #follow-levels). An event happens in a session or a
// room; every follower hears it at their own level. The routing mirrors the product's one event table,
// packages/protocol/src/sessions/follow/sessionFollowPolicyV1.ts `resolveRoute`: Everything interrupts on every event except a
// plain message (which arrives quietly), Important interrupts only when something needs a person, fails or stalls, Quiet never
// interrupts, and a plain message reaches Everything followers only. A person hears an interrupt as a push (and Inbox), a quiet
// update in Inbox; a session is woken, or reads it on its next turn. A direct @ask in a Discussion is an answer obligation, not a
// follow event (`hasDirectDiscussionAnswerObligation`), so it reaches the asked agent at any level. Level names and hints come
// from the app's sessionFollowTranslations (policy / policyEditor). Styles live in /r11/styles/editorial.css (.efl).
import { theme } from './runtime.ts';
import { paintMarks } from './marks-r11.js';
import { reserveHTML } from './reserve.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const reduced = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;
const AGAIN =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';

export const FOLLOW_LEVELS = {
  everything: {
    label: 'Everything',
    hint: 'Interrupts whenever something happens',
  },
  important: {
    label: 'Important',
    hint: 'Interrupts only when something needs attention, fails or stalls',
  },
  quiet: { label: 'Quiet', hint: 'Nothing interrupts; updates wait quietly' },
};
const URGENT = new Set(['needs_you', 'failed_or_stopped', 'stalled']);

/** The product's preset routing: 'interrupt' | 'quiet' | 'off'. */
export function followRoute(level, kind) {
  if (kind === 'message') return level === 'everything' ? 'quiet' : 'off';
  if (level === 'everything') return 'interrupt';
  return level === 'important' && URGENT.has(kind) ? 'interrupt' : 'quiet';
}
const OUTCOME = {
  person: { interrupt: 'Push + Inbox', quiet: 'Inbox', off: 'Not included' },
  session: {
    interrupt: 'Wakes it',
    quiet: 'Next turn',
    off: 'Not included',
    ask: 'Asked · answers',
  },
};

const avatar = (f) => {
  if (f.mark)
    return `<span class="efl__av efl__av--agent" aria-hidden="true"><canvas data-mark="${f.mark}" data-size="18"></canvas></span>`;
  if (f.icon)
    return `<span class="efl__av efl__av--agent" aria-hidden="true"><canvas data-dot-icon="${f.icon}" data-size="18"></canvas></span>`;
  return `<span class="efl__av" aria-hidden="true">${esc(f.av)}</span>`;
};

const list = (names) =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const verb = (names, one, many) =>
  `${list(names)} ${names.length === 1 ? one : many}`;
/** Who hears event `ev` and how: the product route, or 'ask' for a direct @ask. */
const followRouteFor = (cfg, ev, levels, i) =>
  ev.direct?.includes(cfg.followers[i].name) ? 'ask' : followRoute(levels[i], ev.kind);
/** The caption under the figure: what every follower gets for `ev` at `levels`. */
export function followSummary(cfg, ev, levels) {
  const route = (i) => followRouteFor(cfg, ev, levels, i);
  const by = { ask: [], interrupt: [], quiet: [], off: [] };
  cfg.followers.forEach((f, i) => by[route(i)].push(f));
  const names = (arr, k) =>
    arr.filter((f) => !k || f.kind === k).map((f) => f.name);
  const parts = [];
  if (by.ask.length)
    parts.push(
      verb(
        names(by.ask),
        'is asked directly and answers, whatever its level',
        'are asked directly and answer, whatever their level',
      ),
    );
  if (names(by.interrupt, 'person').length)
    parts.push(
      verb(names(by.interrupt, 'person'), 'gets a push', 'get a push'),
    );
  if (names(by.interrupt, 'session').length)
    parts.push(verb(names(by.interrupt, 'session'), 'is woken', 'are woken'));
  if (names(by.quiet, 'person').length)
    parts.push(
      verb(
        names(by.quiet, 'person'),
        'finds it in Inbox',
        'find it in Inbox',
      ),
    );
  if (names(by.quiet, 'session').length)
    parts.push(
      verb(
        names(by.quiet, 'session'),
        'reads it on its next turn',
        'read it on their next turn',
      ),
    );
  if (by.off.length)
    parts.push(verb(names(by.off), 'isn’t included', 'aren’t included'));
  return `${ev.say ? `${ev.say} ` : ''}${parts.join('; ')}.`;
}

/**
 * cfg: { id, palette, disc, label, source: { icon, title, sub }, events: [{ id, kind, seg, card, say?, direct?: [name] }],
 *        followers: [{ name, sub, kind: 'person'|'session', level, av? | icon? | mark? }], note }
 * Pure string: renders at build time with no DOM.
 */
export function followHTML(cfg) {
  const ev0 = cfg.events[0];
  const levels0 = cfg.followers.map((f) => f.level);
  // The caption keeps the height of the longest event's summary at the starting levels (engines/reserve.js), and each
  // row already holds its outcome (invisible until the walkthrough reaches it), so nothing grows when the script arrives.
  const sayGhosts = reserveHTML(cfg.events.map((e) => esc(followSummary(cfg, e, levels0))));
  return `<div class="efl" data-fl="${esc(cfg.id)}">
    <div class="efl__top" data-quiet>
      <div class="seg efl__events" role="radiogroup" aria-label="${esc(cfg.label)}">
        ${cfg.events.map((e, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-fl-ev="${e.id}">${esc(e.seg)}</button>`).join('')}
      </div>
      <button type="button" class="ed-bars__replay" data-fl-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="ed-plate efl__stage" data-palette="${esc(cfg.palette || 'daybreak')}" data-disc="${esc(cfg.disc || '0.5,0.2,1.05')}"><canvas class="art" aria-hidden="true"></canvas>
      <figure class="efl__src" aria-label="${esc(cfg.source.title)}">
        <div class="efl__bar"><canvas data-dot-icon="${cfg.source.icon}" data-size="20" aria-hidden="true"></canvas><span><b>${esc(cfg.source.title)}</b><small>${esc(cfg.source.sub)}</small></span></div>
        <div class="efl__event" data-fl-card>${ev0.card}</div>
      </figure>
      <section class="efl__who" aria-label="Who hears it">
        <p class="efl__h"><span>Who hears it</span><small>each at their own level</small></p>
        <ul class="efl__rows">
          ${cfg.followers
            .map(
              (
                f,
                i,
              ) => `<li class="efl__row" data-fl-row="${i}" data-out="idle">
            ${avatar(f)}
            <span class="efl__id"><b>${esc(f.name)}</b><small>${esc(f.sub)}</small></span>
            <span class="efl__lv" role="radiogroup" aria-label="How much ${esc(f.name)} hears">${Object.entries(
              FOLLOW_LEVELS,
            )
              .map(
                ([id, l]) =>
                  `<button type="button" role="radio" aria-checked="${id === f.level}" tabindex="${id === f.level ? 0 : -1}" title="${esc(l.hint)}" data-fl-lv="${id}">${l.label}</button>`,
              )
              .join('')}</span>
            <span class="efl__out" data-fl-out><i aria-hidden="true"></i><span>${esc(OUTCOME[f.kind][followRouteFor(cfg, ev0, levels0, i)])}</span></span>
          </li>`,
            )
            .join('')}
        </ul>
      </section>
    </div>
    <div class="efl__foot" data-quiet><p class="efl__status ed-reserve" data-fl-say><span aria-live="polite" data-fl-status></span>${sayGhosts}</p><p class="efl__note">${cfg.note}</p></div>
  </div>`;
}


export function mountFollow(sec, cfg) {
  const root = sec.querySelector(`[data-fl="${cfg.id}"]`);
  if (!root) return;
  const q = (s) => root.querySelector(s),
    qa = (s) => [...root.querySelectorAll(s)];
  const rows = qa('[data-fl-row]'),
    status = q('[data-fl-status]'),
    card = q('[data-fl-card]');
  const levels = cfg.followers.map((f) => f.level);
  let ev = cfg.events[0],
    timers = [],
    started = false;
  const stop = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };

  const paint = (el) => {
    paintMarks(el, theme());
    import('./doticon.js').then(({ paintDotIcon, DOT_ICONS }) =>
      el
        .querySelectorAll('canvas[data-dot-icon]')
        .forEach((c) =>
          paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], {
            size: +c.dataset.size,
            theme: theme(),
            pitch: 1.8,
            depth: 0.9,
            accent: 0.5,
          }),
        ),
    );
  };
  const route = (i) => followRouteFor(cfg, ev, levels, i);
  const summary = () => followSummary(cfg, ev, levels);
  const paintRow = (i) => {
    const r = route(i),
      f = cfg.followers[i];
    rows[i].dataset.out = r === 'ask' ? 'interrupt' : r;
    rows[i].querySelector('[data-fl-out] span').textContent =
      OUTCOME[f.kind][r];
    rows[i].querySelectorAll('[data-fl-lv]').forEach((b) => {
      const on = b.dataset.flLv === levels[i];
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
  };
  const play = (anim = true) => {
    stop();
    started = true;
    card.innerHTML = ev.card;
    paint(card);
    status.textContent = '';
    if (!anim || reduced()) {
      rows.forEach((_, i) => paintRow(i));
      status.textContent = summary();
      return;
    }
    rows.forEach((r) => {
      r.dataset.out = 'idle';
    });
    card.classList.add('is-new');
    requestAnimationFrame(() =>
      requestAnimationFrame(() => card.classList.remove('is-new')),
    );
    rows.forEach((_, i) =>
      timers.push(setTimeout(() => paintRow(i), 520 + i * 260)),
    );
    timers.push(
      setTimeout(
        () => {
          status.textContent = summary();
        },
        520 + rows.length * 260,
      ),
    );
  };
  const pick = (id, focus = false) => {
    ev = cfg.events.find((e) => e.id === id) || cfg.events[0];
    qa('[data-fl-ev]').forEach((b) => {
      const on = b.dataset.flEv === ev.id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    play();
  };
  qa('[data-fl-ev]').forEach((b) =>
    b.addEventListener('click', () => pick(b.dataset.flEv)),
  );
  q('.efl__events').addEventListener('keydown', (e) => {
    const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!k) return;
    e.preventDefault();
    const i = cfg.events.indexOf(ev);
    pick(cfg.events[(i + k + cfg.events.length) % cfg.events.length].id, true);
  });
  rows.forEach((row, i) => {
    const set = (lv, focus) => {
      stop();
      levels[i] = lv;
      rows.forEach((_, k) => paintRow(k));
      status.textContent = summary();
      if (focus) row.querySelector(`[data-fl-lv="${lv}"]`).focus();
    };
    row
      .querySelectorAll('[data-fl-lv]')
      .forEach((b) =>
        b.addEventListener('click', () => set(b.dataset.flLv, false)),
      );
    row.querySelector('.efl__lv').addEventListener('keydown', (e) => {
      const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!k) return;
      e.preventDefault();
      const ids = Object.keys(FOLLOW_LEVELS);
      set(ids[(ids.indexOf(levels[i]) + k + ids.length) % ids.length], true);
    });
  });
  q('[data-fl-replay]').addEventListener('click', () => play());
  paint(root);
  // Shown whole under reduced motion; otherwise it plays once when it scrolls into view.
  if (reduced()) play(false);
  else
    new IntersectionObserver(
      ([e], io) => {
        if (e.isIntersecting && !started) {
          play();
          io.disconnect();
        }
      },
      { threshold: 0.35 },
    ).observe(q('.efl__stage'));
}
