// /integrations: paints each group's marks when it comes near the screen, and filters the directory while you type.
import { paintMarks } from '../engines/marks-r11.js';
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { onTheme, theme } from '../engines/runtime.ts';

import { mount } from '../scenes/integrations/choir.js';

const root = document.querySelector('[data-ig]');
const groups = [...root.querySelectorAll('[data-ig-group]')];

/* ── The choir above: it sings what you point at in the list of kinds, and what you type. ── */
const choir = mount(document.querySelector('[data-choir]'), Object.fromEntries(groups.map((g) => { const all = [...g.querySelectorAll('[data-ig-item] b')].map((b) => b.textContent); return [g.id, { name: g.dataset.igGroup, names: `${all.slice(0, 5).join(', ')}${all.length > 5 ? ` and ${all.length - 5} more` : ''}` }]; })));

/* ── Marks: a group is painted once when near, and again when the theme changes. ── */
const near = new Set();
const paint = (group, now = theme()) => {
  paintMarks(group, now);
  group.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    if (DOT_ICONS[c.dataset.dotIcon]) paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size: Number(c.dataset.size), theme: now });
  });
};
const io = new IntersectionObserver(
  (entries) =>
    entries.forEach(({ isIntersecting, target }) => {
      if (!isIntersecting) return;
      io.unobserve(target);
      near.add(target);
      paint(target);
    }),
  { rootMargin: '700px 0px' },
);
groups.forEach((g) => io.observe(g));
onTheme((now) => near.forEach((g) => paint(g, now)));

/* ── Filter: every word you type has to be in the name, what it does, or the name of its group. ── */
const field = root.querySelector('[data-ig-find]');
const jump = root.querySelector('[data-ig-jump]');
const none = root.querySelector('[data-ig-none]');
const status = root.querySelector('[data-ig-status]');
const plain = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const rows = groups.map((g) => ({
  group: g,
  items: [...g.querySelectorAll('[data-ig-item]')].map((el) => ({ el, text: plain(`${el.dataset.igItem} ${g.dataset.igGroup}`) })),
}));
const filter = () => {
  const words = plain(field.value).split(/\s+/).filter(Boolean);
  let found = 0;
  rows.forEach(({ group, items }) => {
    const hits = items.filter(({ el, text }) => {
      const hit = words.every((w) => text.includes(w));
      el.hidden = !hit;
      return hit;
    }).length;
    group.hidden = !hits;
    found += hits;
  });
  choir.find(words.length ? new Set(rows.flatMap(({ items }) => items.filter(({ el }) => !el.hidden).map(({ el }) => el.querySelector('b').textContent))) : null);
  jump.toggleAttribute('data-off', words.length > 0);
  root.toggleAttribute('data-filtered', words.length > 0);
  none.hidden = found > 0;
  status.textContent = words.length ? `${found} found` : '';
};
field.addEventListener('input', filter);
field.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !field.value) return;
  e.preventDefault();
  field.value = '';
  filter();
});
if (field.value) filter();

jump.querySelectorAll('a').forEach((a) => { const id = a.hash.slice(1); a.addEventListener('pointerenter', () => choir.section(id)); a.addEventListener('focus', () => choir.section(id)); a.addEventListener('pointerleave', () => choir.rest()); });
