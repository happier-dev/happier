// What the page's phones are made of: iPhone and Android notifications, the Live Activity, the Dynamic Island, the Sessions widget and
// the generic icons of a Home Screen, drawn from Apple's and Google's anatomy at any size (mobile.css, in cqw of `.os`). Happier's part uses
// the app's own words: the push body and its action titles, the question as the title while something needs you, amber only on the dot and
// the wait, Deny and Allow once only with the full preview. No other app's artwork appears.
import { MARKS } from '../../engines/marks-data.js';

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** One capture in the page's theme. `stem` is a path under /r11/ without its theme. */
export const themed = (stem, w, h, alt = '') => ['dark', 'light'].map((t) => `<img class="t-${t}" src="/r11/${stem}-${t}.webp" alt="${esc(alt)}" width="${w}" height="${h}" loading="lazy" decoding="async">`).join('');

const SVG = (vb, body, cls = '') => `<svg${cls ? ` class="${cls}"` : ''} viewBox="${vb}" aria-hidden="true">${body}</svg>`;
export const ICO = {
  torch: SVG('0 0 24 24', '<path d="M8 2.5h8v3.2l-2.2 3.4V21a1.5 1.5 0 0 1-1.5 1.5h-.6A1.5 1.5 0 0 1 10.2 21V9.1L8 5.7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="13" r="1.3" fill="currentColor"/>'),
  camera: SVG('0 0 24 24', '<path d="M4 7.5h3.2L8.8 5h6.4l1.6 2.5H20a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9A1.5 1.5 0 0 1 4 7.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.4" fill="none" stroke="currentColor" stroke-width="1.7"/>'),
  faceid: SVG('0 0 48 48', '<path d="M4 15V9a5 5 0 0 1 5-5h6M33 4h6a5 5 0 0 1 5 5v6M44 33v6a5 5 0 0 1-5 5h-6M15 44H9a5 5 0 0 1-5-5v-6M16 17v4M32 17v4M24 17v10h-2.5M17 33c4.5 3.6 9.5 3.6 14 0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>'),
  check: SVG('0 0 48 48', '<circle cx="24" cy="24" r="20" fill="none" stroke="currentColor" stroke-width="2.6"/><path d="M15 24.5l6.2 6.2L33.5 18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
  chev: SVG('0 0 24 24', '<path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  send: SVG('0 0 24 24', '<path d="M12 19V5M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'),
  // Happier's notification glyph (apps/ui icon-notification), for Android's monochrome small icon.
  mark: SVG('0 0 24 24', '<path d="M5.6 2.4h3.6v4.8c0 .7.5 1.2 1.2 1.2h3.2c.7 0 1.2-.5 1.2-1.2V2.4h3.6a3.2 3.2 0 0 1 3.2 3.2v12.8a3.2 3.2 0 0 1-3.2 3.2H5.6a3.2 3.2 0 0 1-3.2-3.2V5.6a3.2 3.2 0 0 1 3.2-3.2z" fill="currentColor"/><path d="M7.6 13.8a6.2 6.2 0 0 0 8.8 0" fill="none" stroke="var(--and-mark-ink, #000)" stroke-width="1.9" stroke-linecap="round"/>'),
};
const APP_ICON = '<i class="os-app" aria-hidden="true"></i>';

const markOf = (id) => { const m = MARKS[id]; return m ? `<svg viewBox="${m.viewBox}" aria-hidden="true">${m.markup}</svg>` : ''; };
// The Happier planet stands in for the agent where status only hides who is working.
const GL_PLANET = '<i class="gl-planet" aria-hidden="true"></i>';
// A Workflow Run's glyph (the Workflows tab's connected-points symbol).
const GL_WORKFLOW = '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="5" r="2.3"/><circle cx="5.5" cy="18" r="2.3"/><circle cx="18.5" cy="18" r="2.3"/><path d="M11 7.1 6.6 15.8M13 7.1l4.4 8.7M8 18h8" stroke-dasharray="1.6 2.2"/></g></svg>';
const GL_CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.4 6.4 11.5 12.8 4.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const glMark = (inner, dot) => `<span class="gl-mk">${inner}${dot ? '<i class="gl-dot"></i>' : ''}</span>`;
// A Workflow's segmented ring (ActivityMeasureView): one arc per step, done and running in ink, the steps ahead faint.
const glRing = (done, total) => {
  const r = 9; const c = 2 * Math.PI * r; const gap = 2.4; const seg = c / total - gap;
  const arcs = Array.from({ length: total }, (_, i) => `<circle cx="12" cy="12" r="${r}" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="${seg.toFixed(2)} ${(c - seg).toFixed(2)}" stroke-dashoffset="${(-(c / total) * i - gap / 2).toFixed(2)}"${i > done ? ' opacity=".28"' : ''}/>`).join('');
  return `<svg class="gl-ring" viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(-90 12 12)">${arcs}</g></svg>`;
};
const GL_ASK = { agent: 'claude', title: 'Ship billing retries', ask: 'Allow running pnpm prisma migrate deploy?', wait: '1:20' };
const GL_NEXT = { title: 'Docs site rebuild', state: 'Running', step: 'Step 3 of 5', done: 2, total: 5 };
const GL_WORK = { agent: 'codex', title: 'Review invoice exports', state: 'Working', context: 'billing · MacBook Pro', time: '6:19' };
export const GL_MODES = [
  { id: 'status', label: 'Status only', note: 'Status only: your Lock Screen says that a Session needs your permission and how long it has waited, never which project, which agent or what it wants to run.' },
  { id: 'title', label: 'Title only', note: 'Title only: you see which Session needs you, but not what it asks. Unlock to answer opens the request.' },
  { id: 'preview', label: 'Include preview', note: 'Include preview: the question itself, with Deny and Allow once. iOS asks you to unlock before it sends an answer.' },
];
// What each surface may say in a mode: the ask is the title only with the preview; Status only names the kind of work.
const glView = (mode) => ({
  mode,
  mark: glMark(mode === 'status' ? GL_PLANET : markOf(GL_ASK.agent), true),
  whisper: mode === 'preview' ? GL_ASK.title : mode === 'title' ? 'Permission required' : '',
  title: mode === 'preview' ? GL_ASK.ask : mode === 'title' ? GL_ASK.title : 'A Session needs your permission',
});
const glTitle = (v) => `<span class="gl-tt">${v.whisper ? `<span class="gl-wh">${esc(v.whisper)}</span>` : ''}<b>${esc(v.title)}</b></span>`;
const glHead = (v) => `<div class="gl-hd">${v.mark}${glTitle(v)}<span class="gl-tm">${GL_ASK.wait}</span></div>`;
// One decision row: the buttons with the preview, otherwise the row that opens the request.
const glAnswer = (v, where) => (v.mode === 'preview'
  ? `<span class="gl-btns"><button type="button" data-do="no">Deny</button><button type="button" class="is-primary" data-do="yes">${GL_CHECK}Allow once</button></span>`
  : `<span class="gl-open">${where === 'island' ? 'Open to answer' : 'Unlock to answer'} ›</span>`);
// Generic home-screen glyphs (no other app's artwork): notes, camera, clock, music, files, weather, calendar, settings, then
// the dock's phone, messages, browser and mail.
const HS_STROKE = (d) => SVG('0 0 24 24', `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`);
export const HS_GLYPH = [
  HS_STROKE('M6.5 8h11M6.5 12h11M6.5 16h7'),
  HS_STROKE('M4 7.5h3.2L8.8 5h6.4l1.6 2.5H20a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9A1.5 1.5 0 0 1 4 7.5zM12 9.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z'),
  HS_STROKE('M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2'),
  HS_STROKE('M9.5 17.5V6l9-2v11.5M9.5 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM18.5 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z'),
  HS_STROKE('M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2H19a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17z'),
  HS_STROKE('M8.5 8.5a3 3 0 1 1 4.6 2.5M7 18.5h9.5a3 3 0 0 0 0-6 4.5 4.5 0 0 0-8.6.9A2.6 2.6 0 0 0 7 18.5zM8.5 3v1.2M3.8 8.5H5M4.9 4.9l.9.9'),
  SVG('0 0 24 24', '<text x="12" y="8.4" text-anchor="middle" font-size="5.4" font-weight="600" fill="currentColor" font-family="-apple-system, sans-serif">WED</text><text x="12" y="19.6" text-anchor="middle" font-size="11.5" font-weight="400" fill="#111" font-family="-apple-system, sans-serif">14</text>'),
  HS_STROKE('M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7'),
  SVG('0 0 24 24', '<path d="M7.2 3.8l2.4 4.1-1.8 1.6a10.6 10.6 0 0 0 6.7 6.7l1.6-1.8 4.1 2.4-.9 2.9c-.3.8-1.1 1.3-1.9 1.2A16 16 0 0 1 3.1 6.6c-.1-.8.4-1.6 1.2-1.9z" fill="currentColor"/>'),
  SVG('0 0 24 24', '<path d="M12 4.5c-5 0-9 3.2-9 7.2 0 2.2 1.2 4.2 3.2 5.5-.2 1.2-.8 2.3-1.6 3 1.9 0 3.6-.7 4.8-1.8.8.2 1.7.3 2.6.3 5 0 9-3.2 9-7.1s-4-7.1-9-7.1z" fill="currentColor"/>'),
  HS_STROKE('M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM15.5 8.5l-2 5-5 2 2-5z'),
  HS_STROKE('M4 6.5h16v11H4zM4.5 7l7.5 6 7.5-6'),
];

/** Every surface before you unlock, in one of the three privacy modes. */
export function glanceHTML(mode) {
  const v = glView(mode);
  const next = mode === 'status' ? { title: GL_NEXT.state, sub: '' } : { title: GL_NEXT.title, sub: `${GL_NEXT.state} · ${GL_NEXT.step}` };
  const work = mode === 'status' ? { mark: GL_PLANET, title: GL_WORK.state, sub: '' } : { mark: markOf(GL_WORK.agent), title: GL_WORK.title, sub: mode === 'preview' ? `${GL_WORK.state} · ${GL_WORK.context}` : GL_WORK.state };
  const row = (m, r, end) => `<div class="gl-row">${glMark(m, false)}<span class="gl-tt"><b>${esc(r.title)}</b>${r.sub ? `<span class="gl-st">${esc(r.sub)}</span>` : ''}</span>${end}</div>`;
  return {
    banner: `<div class="gl-la">${glHead(v)}${glAnswer(v, 'banner')}</div>
      <div class="os-note">${APP_ICON}<span class="os-note__body"><span class="os-note__top"><b>${mode === 'status' ? 'Session ready' : 'Release notes for 1.8'}</b><small>2m ago</small></span>${mode === 'preview' ? '<span class="os-note__text">Draft ready for your review</span>' : ''}</span></div>`,
    compact: `${v.mark}<i></i><span class="gl-tm">${GL_ASK.wait}</span>`,
    island: `<span class="gl-di__sensor">${v.mark}<span class="gl-tm">${GL_ASK.wait}</span></span>${glTitle(v)}${glAnswer(v, 'island')}`,
    widget: `<div class="gl-wg">${glHead(mode === 'status' ? { ...v, title: 'A Session needs you' } : v)}${row(GL_WORKFLOW, next, glRing(GL_NEXT.done, GL_NEXT.total))}${row(work.mark, work, `<span class="gl-tm gl-tm--ink">${GL_WORK.time}</span>`)}</div>`,
  };
}

/** One iOS notification: app icon, title and time, the subtitle, the body. */
export const iosNote = (it, attrs = '') => `<div class="os-note"${attrs}>${APP_ICON}<span class="os-note__body"><span class="os-note__top"><b>${esc(it.title)}</b><small>${esc(it.time)}</small></span>
    <b class="os-note__sub">${esc(it.subtitle)}</b><span class="os-note__text">${it.body.map(esc).join('<br>')}</span></span></div>`;
/** One Android notification: small icon, app name and time, its title and text, and its buttons on the notification itself. */
export const androidNote = (it, open) => `<article class="an-note${open ? ' is-open' : ''}"><div class="an-note__head"><i class="an-note__ico">${ICO.mark}</i><span>Happier</span><small>· ${esc(it.time)}</small>
      <button type="button" class="an-note__chev" data-toggle="${it.id}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(it.title)}">${ICO.chev}</button></div>
    <b class="an-note__t">${esc(it.title)}</b><p class="an-note__text">${(open ? it.body : it.body.slice(0, 1)).map(esc).join('<br>')}</p>
    ${!open ? '' : it.actions[0].input ? `<form class="an-note__reply" data-reply="${it.id}"><input type="text" placeholder="Your answer" aria-label="Your answer"><button type="submit" aria-label="Reply">${ICO.send}</button></form>`
    : `<div class="an-note__acts">${it.actions.map((a) => `<button type="button" data-answer="${it.id}:${a.id}">${esc(a.label)}</button>`).join('')}</div>`}</article>`;
