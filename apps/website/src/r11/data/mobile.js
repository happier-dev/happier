// Round 11 · Mobile & Tablet Companion (/features/mobile).
// Every claim on this page is checked against the shipped app (apps/ui): notification
// categories and their iOS unlock requirement, the phone vs tablet shell, terminal dock
// locations, and the Home pairing lifecycle (short-lived code, renew, cancel, reverse
// pairing). Download channels come from apps/website/src/data/downloads.ts.
// Keep source paths and code identifiers in these comments, never in page copy.

import { deviceHTML, deviceAr, tabletHTML, ANDROID_SCREEN } from '../engines/phone.js';
import { MARKS } from '../engines/marks-data.js';
import { row as auiRow, group as auiGroup } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const ARROW = '<svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const more = (href, label) => `<a class="ed-quiet" href="${href}">${label} ${ARROW}</a>`;

/* ── OS chrome for the phones on this page ───────────────────────────────────────────────────────────────────────
   The device itself is the site's one frame (engines/phone.js deviceHTML). Inside it, the Lock Screen, notifications,
   Dynamic Island and Home Screen are drawn from Apple's and Google's anatomy: a wallpaper, the date above a large clock,
   frosted notification platters with the app icon, title, subtitle, body and time, and the long-press action menu.
   Happier's content uses the shipped strings: the push body ("<Agent> asks permission to use <tool>" plus the command,
   apps/cli buildAgentRequestNotificationContent), the iOS subtitle (the tool name), and the action titles registered in
   apps/ui configureNotificationCategories (Allow and a destructive Deny that need authentication on iOS, numbered choices
   "1", "2", "3", and Reply with the "Your answer" placeholder). Other apps never appear: home-screen icons are generic. */
const SVG = (vb, body, cls = '') => `<svg${cls ? ` class="${cls}"` : ''} viewBox="${vb}" aria-hidden="true">${body}</svg>`;
const ICO = {
  torch: SVG('0 0 24 24', '<path d="M8 2.5h8v3.2l-2.2 3.4V21a1.5 1.5 0 0 1-1.5 1.5h-.6A1.5 1.5 0 0 1 10.2 21V9.1L8 5.7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="13" r="1.3" fill="currentColor"/>'),
  camera: SVG('0 0 24 24', '<path d="M4 7.5h3.2L8.8 5h6.4l1.6 2.5H20a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9A1.5 1.5 0 0 1 4 7.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.4" fill="none" stroke="currentColor" stroke-width="1.7"/>'),
  faceid: SVG('0 0 48 48', '<path d="M4 15V9a5 5 0 0 1 5-5h6M33 4h6a5 5 0 0 1 5 5v6M44 33v6a5 5 0 0 1-5 5h-6M15 44H9a5 5 0 0 1-5-5v-6M16 17v4M32 17v4M24 17v10h-2.5M17 33c4.5 3.6 9.5 3.6 14 0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>'),
  check: SVG('0 0 48 48', '<circle cx="24" cy="24" r="20" fill="none" stroke="currentColor" stroke-width="2.6"/><path d="M15 24.5l6.2 6.2L33.5 18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
  chev: SVG('0 0 24 24', '<path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  send: SVG('0 0 24 24', '<path d="M12 19V5M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'),
  // Happier's notification glyph (apps/ui icon-notification), for Android's monochrome small icon.
  mark: SVG('0 0 24 24', '<path d="M5.6 2.4h3.6v4.8c0 .7.5 1.2 1.2 1.2h3.2c.7 0 1.2-.5 1.2-1.2V2.4h3.6a3.2 3.2 0 0 1 3.2 3.2v12.8a3.2 3.2 0 0 1-3.2 3.2H5.6a3.2 3.2 0 0 1-3.2-3.2V5.6a3.2 3.2 0 0 1 3.2-3.2z" fill="currentColor"/><path d="M7.6 13.8a6.2 6.2 0 0 0 8.8 0" fill="none" stroke="var(--and-mark-ink, #000)" stroke-width="1.9" stroke-linecap="round"/>'),
};
const APP_ICON = '<i class="os-app" aria-hidden="true"></i>'; // Happier's own app icon (/icons/icon-192.png)
const PHONE_SC = { ar: 1179 / 2556 };
const LOCK_DATE = 'Wednesday, October 14';
const QUICK = `<div class="lk__quick" aria-hidden="true"><i>${ICO.torch}</i><i>${ICO.camera}</i></div>`;
/** iOS Lock Screen: wallpaper, the date above a large clock, then the feed, then the flashlight and camera buttons. */
const iosLock = (feed, extra = '') => `<div class="lk lk--ios"><i class="os-wall" aria-hidden="true"></i>
    <div class="lk__clock" aria-hidden="true"><span>${LOCK_DATE}</span><b>9:41</b></div>
    <div class="lk__feed">${feed}</div>${QUICK}${extra}</div>`;
/** Android (Pixel) Lock Screen: the clock and date at the top left, notifications below, shortcuts at the bottom. */
const androidLock = (feed) => `<div class="lk lk--android"><i class="os-wall" aria-hidden="true"></i>
    <div class="lk__aclock" aria-hidden="true"><b>9:41</b><span>Wed, Oct 14</span></div>
    <div class="lk__feed">${feed}</div>${QUICK}</div>`;

/* ── Glanceable surfaces: Live Activity, Dynamic Island and the Sessions widget ─────────────────────────────────
   Drawn from the native SwiftUI surfaces in their Quiet forms (apps/ui/widgets/native/HappierFocusLiveActivityView.swift,
   HappierActivityWidgets.swift, HappierActivityDesign.swift, strings in LiveActivity.xcstrings; headless iOS renders in
   LA-QF-UI-1130 and LA-WB-NATIVE-1130). The Lock Screen banner and the island keep the ink plane in both appearances;
   the Home Screen widget follows the phone's light or dark appearance. While something needs you, the question is the
   title (packages/protocol formatAgentRequestAskHeadline: "Allow running <command>?") and the work's name moves to a
   whisper line above it. Amber is only the dot on the mark and the wait timer; there is no amber state word. Deny and
   Allow once appear only at Include preview; below it the banner says "Unlock to answer" and the island "Open to answer".
   Title only keeps the agent's mark, "Permission required" and the Session's name; Status only shows the Happier mark
   and "A Session needs your permission". The widget's other rows end in their work's form: a running Workflow's
   segmented ring, a working Session's clock (docs organize/attention-surfaces.mdx, "Live Activities, Dynamic Island,
   and widgets" and "Privacy modes"). */
const glMarkSvg = (id) => { const m = MARKS[id]; return m ? `<svg viewBox="${m.viewBox}" aria-hidden="true">${m.markup}</svg>` : ''; };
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
const GL_MODES = [
  { id: 'status', label: 'Status only', note: 'Status only: your Lock Screen says that a Session needs your permission and how long it has waited, never which project, which agent or what it wants to run.' },
  { id: 'title', label: 'Title only', note: 'Title only: you see which Session needs you, but not what it asks. Unlock to answer opens the request.' },
  { id: 'preview', label: 'Include preview', note: 'Include preview: the question itself, with Deny and Allow once. iOS asks you to unlock before it sends an answer.' },
];
// What each surface may say in a mode: the ask is the title only with the preview; Status only names the kind of work.
const glView = (mode) => ({
  mode,
  mark: glMark(mode === 'status' ? GL_PLANET : glMarkSvg(GL_ASK.agent), true),
  whisper: mode === 'preview' ? GL_ASK.title : mode === 'title' ? 'Permission required' : '',
  title: mode === 'preview' ? GL_ASK.ask : mode === 'title' ? GL_ASK.title : 'A Session needs your permission',
});
const glTitle = (v) => `<span class="gl-tt">${v.whisper ? `<span class="gl-wh">${esc(v.whisper)}</span>` : ''}<b>${esc(v.title)}</b></span>`;
const glHead = (v) => `<div class="gl-hd">${v.mark}${glTitle(v)}<span class="gl-tm">${GL_ASK.wait}</span></div>`;
// One decision row: the buttons with the preview, otherwise the row that opens the request.
const glAnswer = (v, where) => (v.mode === 'preview'
  ? `<span class="gl-btns"><span>Deny</span><span class="is-primary">${GL_CHECK}Allow once</span></span>`
  : `<span class="gl-open">${where === 'island' ? 'Open to answer' : 'Unlock to answer'} ›</span>`);
// Generic home-screen glyphs (no other app's artwork): notes, camera, clock, music, files, weather, calendar, settings, then
// the dock's phone, messages, browser and mail.
const HS_STROKE = (d) => SVG('0 0 24 24', `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`);
const HS_GLYPH = [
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
function glanceSurfacesHTML(mode) {
  const v = glView(mode);
  // 1. Lock Screen: the Live Activity banner on the ink plane, then a finished-turn notification.
  const lock = iosLock(`<div class="gl-la" data-gl-surface="banner">${glHead(v)}${glAnswer(v, 'banner')}</div>
      <div class="os-note">${APP_ICON}<span class="os-note__body"><span class="os-note__top"><b>${esc(mode === 'status' ? 'Session ready' : 'Release notes for 1.8')}</b><small>2m ago</small></span>${mode === 'preview' ? '<span class="os-note__text">Draft ready for your review</span>' : ''}</span></div>`);
  // 2. Dynamic Island over an app: compact (mark and wait) or expanded (press to switch).
  const island = `<div class="gl-di" data-gl-di="expanded">
      <button type="button" class="gl-di__isl" data-gl-di-toggle aria-label="Dynamic Island: press to switch between compact and expanded">
        <span class="gl-di__compact">${v.mark}<i class="gl-di__cam"></i><span class="gl-tm">${GL_ASK.wait}</span></span>
        <span class="gl-di__exp">
          <span class="gl-di__sensor">${v.mark}<span class="gl-tm">${GL_ASK.wait}</span></span>
          ${glTitle(v)}${glAnswer(v, 'island')}
        </span>
      </button>
    </div>`;
  // 3. Home Screen: the medium Sessions widget. The Session that needs you, then the next rows, each ending in its form.
  const apps = ['Notes', 'Camera', 'Clock', 'Music', 'Files', 'Weather', 'Calendar', 'Settings'];
  const ico = (i) => `<i class="hs__ico hs__ico--${i}">${HS_GLYPH[i]}</i>`;
  const next = mode === 'status' ? { title: GL_NEXT.state, sub: '' } : { title: GL_NEXT.title, sub: `${GL_NEXT.state} · ${GL_NEXT.step}` };
  const work = mode === 'status' ? { mark: GL_PLANET, title: GL_WORK.state, sub: '' }
    : { mark: glMarkSvg(GL_WORK.agent), title: GL_WORK.title, sub: mode === 'preview' ? `${GL_WORK.state} · ${GL_WORK.context}` : GL_WORK.state };
  const row = (mark, r, end) => `<div class="gl-row">${glMark(mark, false)}<span class="gl-tt"><b>${esc(r.title)}</b>${r.sub ? `<span class="gl-st">${esc(r.sub)}</span>` : ''}</span>${end}</div>`;
  const widget = `<div class="hs"><i class="os-wall" aria-hidden="true"></i>
      <div class="hs__grid">
        <div class="gl-wg">
          ${glHead(mode === 'status' ? { ...v, title: 'A Session needs you' } : v)}
          ${row(GL_WORKFLOW, next, glRing(GL_NEXT.done, GL_NEXT.total))}
          ${row(work.mark, work, `<span class="gl-tm gl-tm--ink">${GL_WORK.time}</span>`)}
        </div>
        <span class="hs__lbl">Happier</span>
        ${apps.map((n, i) => `<span class="hs__app">${ico(i)}<small>${n}</small></span>`).join('')}
      </div>
      <div class="hs__search" aria-hidden="true">${SVG('0 0 24 24', '<circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>')}Search</div>
      <div class="hs__dock" aria-hidden="true">${[8, 9, 10, 11].map(ico).join('')}</div>
    </div>`;
  return { lock, island, widget };
}
function glanceHTML() {
  const s = glanceSurfacesHTML('preview');
  const seg = GL_MODES.map((m) => `<button type="button" aria-pressed="${m.id === 'preview'}" data-gl-mode="${m.id}">${esc(m.label)}</button>`).join('');
  // The island sits over a real phone capture (Home on a phone); the other two are system screens.
  const appBehind = '<div class="gl-app"><img class="t-dark" src="/r11/real/home.phone.screen-dark.webp" alt="" loading="lazy" decoding="async"><img class="t-light" src="/r11/real/home.phone.screen-light.webp" alt="" loading="lazy" decoding="async"></div>';
  return `<div class="gl" data-gl>
    <div class="gl__bar">
      <span class="gl__lbl">What your lock screen may show</span>
      <div class="ed-seg" role="group" aria-label="What your lock screen may show">${seg}</div>
    </div>
    <div class="gl__grid">
      <figure class="gl__fig">
        <div class="gl__phone">${deviceHTML(PHONE_SC, `<div class="os-slot" data-gl-slot="lock">${s.lock}</div>`, 'iph--lock')}</div>
        <figcaption><b>Lock Screen</b>The question is the title, with Deny and Allow once. Its Session's name sits on the small line above.</figcaption>
      </figure>
      <figure class="gl__fig">
        <div class="gl__phone">${deviceHTML(PHONE_SC, `${appBehind}<div class="os-slot" data-gl-slot="island">${s.island}</div>`)}</div>
        <figcaption><b>Dynamic Island</b>The agent's mark and how long it has waited. The amber dot means it needs you; press the island to open it.</figcaption>
      </figure>
      <figure class="gl__fig">
        <div class="gl__phone">${deviceHTML(PHONE_SC, `<div class="os-slot" data-gl-slot="widget">${s.widget}</div>`, 'iph--lock')}</div>
        <figcaption><b>Sessions widget</b>The Session that needs you, then the next ones, each ending in its work's shape. It follows your Home Screen's light or dark look.</figcaption>
      </figure>
    </div>
    <p class="gl__note" data-gl-note aria-live="polite">${esc(GL_MODES[2].note)}</p>
  </div>`;
}
function mountGlance(sec) {
  const root = sec.querySelector('[data-gl]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-gl-mode]')];
  const slot = (k) => root.querySelector(`[data-gl-slot="${k}"]`);
  const note = root.querySelector('[data-gl-note]');
  btns.forEach((b) => b.addEventListener('click', () => {
    const mode = b.dataset.glMode;
    const s = glanceSurfacesHTML(mode);
    const di = root.querySelector('[data-gl-di]')?.dataset.glDi || 'expanded';
    btns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    slot('lock').innerHTML = s.lock;
    slot('island').innerHTML = s.island;
    slot('widget').innerHTML = s.widget;
    root.querySelector('[data-gl-di]').dataset.glDi = di;
    if (note) note.textContent = GL_MODES.find((m) => m.id === mode)?.note || '';
  }));
  root.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target.closest('[data-gl-di-toggle]') : null;
    if (!t) return;
    const di = t.closest('[data-gl-di]');
    di.dataset.glDi = di.dataset.glDi === 'expanded' ? 'compact' : 'expanded';
  });
}

/* ── Widgets: the configurable gallery ───────────────────────────────────────────────────────────────────────────
   Seven kinds (apps/ui/widgets/native/HappierWidgetGallery.swift), each with its own picker (Edit Widget), drawn by the
   T1–T7 templates in HappierWidgetTemplates.swift. The widgets in these phones are the real SwiftUI renders from the
   widget extension (ImageRenderer, LA-WB-NATIVE-1130 renders/), cut out of their backdrop, in the phone's light or dark
   appearance; the Lock Screen accessories are the same renders in the system's ink. Kind names and descriptions are the
   gallery's own strings (LiveActivity.xcstrings liveActivity.widget.*.description). Metric draws a connected plugin's
   result, such as a saved PostHog Insight (plugin metric declarations, 0d2e1ed8dc0). Buttons from the medium size up,
   every one behind unlock (docs organize/attention-surfaces.mdx). The Sessions kind is the widget in the phone above. */
const WG_KINDS = [
  ['Sessions', 'See what your Sessions need from you.'],
  ['Workflow', 'Follow one workflow across its runs.'],
  ['Triage', 'Watch a queue and what is at its head.'],
  ['Reviews', 'See which reviews need your verdict.'],
  ['Usage', 'Spend, tokens and limits at a glance.'],
  ['Status', 'A check, CI or a Machine: up or down, and since when.'],
  ['Metric', 'A number and its trend from a connected plugin.'],
];
const WG = '/r11/media/widgets/';
const wgImg = (stem, alt, w, h) => `<img class="t-dark" src="${WG}${stem}-dark.webp" alt="${esc(alt)}" width="${w}" height="${h}" loading="lazy" decoding="async"><img class="t-light" src="${WG}${stem}-light.webp" alt="${esc(alt)}" width="${w}" height="${h}" loading="lazy" decoding="async">`;
function widgetsHTML() {
  const ico = (i) => `<i class="hs__ico hs__ico--${i}">${HS_GLYPH[i]}</i>`;
  const home = `<div class="hs"><i class="os-wall" aria-hidden="true"></i>
      <div class="hs__grid wg-hs">
        <span class="wg-tile wg-tile--m">${wgImg('workflow-medium', 'Workflow widget: Nightly release, Approve the production deploy? with its steps Build, Test, Stage and Approve, and the buttons Approve and Later today', 760, 355)}</span>
        <span class="hs__lbl">Happier</span>
        <span class="wg-tile wg-tile--s">${wgImg('triage-small', 'Triage widget: your Inbox asks, Can you take Checkout fails on Safari 18?', 360, 360)}</span>
        <span class="wg-tile wg-tile--s">${wgImg('reviews-small', 'Reviews widget: Approve Retry failed card charges?', 360, 360)}</span>
        <span class="hs__lbl wg-hs__half">Happier</span><span class="hs__lbl wg-hs__half">Happier</span>
        <span class="wg-tile wg-tile--m">${wgImg('metric-medium', 'Metric widget from a saved PostHog Insight: 57 sign-ups in 14 days, above usual, with a bar for each day', 760, 355)}</span>
        <span class="hs__lbl">Happier</span>
      </div>
      <div class="hs__search" aria-hidden="true">${SVG('0 0 24 24', '<circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>')}Search</div>
      <div class="hs__dock" aria-hidden="true">${[8, 9, 10, 11].map(ico).join('')}</div>
    </div>`;
  const lock = `<div class="lk lk--ios"><i class="os-wall" aria-hidden="true"></i>
      <div class="lk__clock"><span class="wg-inline"><span aria-hidden="true">Wed 14</span><img src="${WG}status-inline.webp" alt="Status widget: api.happier.dev, Healthy" width="420" height="37" loading="lazy" decoding="async"></span><b aria-hidden="true">9:41</b></div>
      <div class="wg-acc">
        <img src="${WG}metric-rect.webp" alt="Metric widget: Subscribers 12.5K, up 312, with its trend line" width="420" height="116" loading="lazy" decoding="async">
        <img src="${WG}usage-rect.webp" alt="Usage widget: Claude limit at 62% of the 5-hour window" width="420" height="151" loading="lazy" decoding="async">
      </div>
      <div class="lk__feed"></div>${QUICK}</div>`;
  const kinds = WG_KINDS.map(([n, d]) => `<li><b>${esc(n)}</b><span>${esc(d)}</span></li>`).join('');
  return `<div class="wg">
    <div class="wg__phones">
      <figure class="gl__fig">
        <div class="gl__phone">${deviceHTML(PHONE_SC, `<div class="os-slot">${home}</div>`, 'iph--lock')}</div>
        <figcaption><b>Home Screen</b>A Workflow held for your approval, your Triage queue, a Review waiting on you, and sign-ups from a saved PostHog Insight.</figcaption>
      </figure>
      <figure class="gl__fig">
        <div class="gl__phone">${deviceHTML(PHONE_SC, `<div class="os-slot">${lock}</div>`, 'iph--lock')}</div>
        <figcaption><b>Lock Screen</b>A check that is healthy, subscribers from another PostHog Insight, and your Claude limit.</figcaption>
      </figure>
    </div>
    <div class="wg__side">
      <div class="ed-sheet wg__kinds">
        <p class="wg__h">Seven kinds, in every size</p>
        <ul class="wg__list">${kinds}</ul>
      </div>
      <ul class="wg__facts">
        <li><b>Graphs from your plugins.</b> A Metric widget draws a number and its trend from a connected plugin, such as one of your saved PostHog Insights.</li>
        <li><b>Buttons behind unlock.</b> From the medium size up, a widget can offer Allow once, Approve, Retry, Mark seen or Later today. iOS asks you to unlock first.</li>
        <li><b>Private when locked.</b> Amounts of money stay hidden on a locked phone and in StandBy unless you turn on Show amounts when locked. Every widget says when its data is out of date.</li>
      </ul>
    </div>
  </div>`;
}

/* ── Quiet hours and sounds ─────────────────────────────────────────────────────────────────────────────────────
   Channel defaults are the real policy (docs organize/attention-surfaces.mdx "Quiet hours"): push and local
   notifications are suppressed; Live Activities and widgets keep updating silently; badges, webhooks and the desktop
   overlay keep delivering. Sounds: Urgent for permission and user-action requests, Soft for the rest. The schedule
   editor (time windows, weekdays, a time zone, windows that cross midnight) is a development-build setting. */
const QH_CHANNELS = [
  ['Notifications on your phone', 'Urgent tone', 'Not sent, waits in your Inbox', 'off'],
  ['Lock-screen Live Activity', 'Updates', 'Updates silently', 'quiet'],
  ['Home Screen widgets', 'Updates', 'Updates silently', 'quiet'],
  ['App badge', 'Counts', 'Keeps counting', 'on'],
  ['Desktop notch', 'Shows', 'Keeps showing', 'on'],
  ['Webhooks', 'Delivered', 'Delivered', 'on'],
];
function quietHTML() {
  const settings = `<div class="aui qh__set" aria-hidden="true"><div class="qh__body">
    ${auiGroup({
      title: 'Quiet hours',
      desc: 'Alerts stay silent in these windows. Live surfaces keep updating.',
      rows: [
        auiRow({ title: 'Weeknights', sub: 'Mon to Fri · 23:00 to 07:30', meta: 'Amsterdam', chev: true }),
        auiRow({ title: 'Weekends', sub: 'Sat and Sun · 00:30 to 09:30', meta: 'Amsterdam', chev: true }),
      ],
    })}
    ${auiGroup({
      title: 'Sounds',
      rows: [
        auiRow({ title: 'Permission requests and questions', meta: 'Urgent', chev: true }),
        auiRow({ title: 'Everything else', sub: 'Finished turns, started sessions, tasks', meta: 'Soft', chev: true }),
      ],
    })}
  </div></div>`;
  const rows = QH_CHANNELS.map(([name, day, night, tone]) => `<li data-qh-tone="${tone}"><span>${esc(name)}</span><span class="ed-chip qh__chip" data-day="${esc(day)}" data-night="${esc(night)}"><i></i><span>${esc(night)}</span></span></li>`).join('');
  return `<div class="qh" data-qh>
    ${settings}
    <div class="ed-sheet qh__out">
      <div class="qh__outhead">
        <span class="qh__clock" data-qh-clock>02:14</span>
        <div class="ed-seg" role="group" aria-label="Time of day"><button type="button" aria-pressed="false" data-qh-mode="day">Daytime</button><button type="button" aria-pressed="true" data-qh-mode="night">Quiet hours</button></div>
      </div>
      <p class="qh__lede" data-qh-lede>A Codex session asks to run a migration at 2 in the morning.</p>
      <ul class="ed-rail qh__rail" data-qh-mode-state="night">${rows}</ul>
    </div>
  </div>`;
}
function mountQuiet(sec) {
  const root = sec.querySelector('[data-qh]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-qh-mode]')];
  const rail = root.querySelector('[data-qh-mode-state]');
  const clock = root.querySelector('[data-qh-clock]');
  const lede = root.querySelector('[data-qh-lede]');
  btns.forEach((b) => b.addEventListener('click', () => {
    const night = b.dataset.qhMode === 'night';
    btns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    rail.dataset.qhModeState = night ? 'night' : 'day';
    rail.querySelectorAll('.qh__chip').forEach((c) => { c.querySelector('span').textContent = night ? c.dataset.night : c.dataset.day; });
    if (clock) clock.textContent = night ? '02:14' : '14:20';
    if (lede) lede.textContent = night ? 'A Codex session asks to run a migration at 2 in the morning.' : 'The same request in the afternoon: your phone rings with the Urgent tone.';
  }));
}

// The Voice page's phone screen (media/voice/island-phone), in the site's one device frame. That image carries its own
// status bar, so a band in the app's header colour covers it and the frame draws the real iOS chrome.
const voicePhoneHTML = () => deviceHTML(PHONE_SC, `<div class="mb-voice"><img class="t-dark" src="/r11/media/voice/island-phone-dark.webp" alt="" loading="lazy" decoding="async" width="780" height="1688"><img class="t-light" src="/r11/media/voice/island-phone-light.webp" alt="" loading="lazy" decoding="async" width="780" height="1688"><i class="mb-voice__band" aria-hidden="true"></i></div>`);

const MOBILE_MODES = [
  {
    id: 'iphone-push',
    label: 'Lock-screen approvals',
    badge: 'Allow · Deny',
    platform: 'iPhone & Android notifications',
    note: 'Answer from the notification itself. iPhone asks for Face ID first; Android sends your answer in the background.',
  },
  {
    id: 'ipad-split',
    label: 'iPad wide layout',
    badge: 'Sessions · Chat',
    platform: 'iPad & Android tablets',
    note: 'Tablets get the wide layout: your sessions, the chat and its companion on one screen, and a terminal docked at the bottom or the side.',
  },
  {
    id: 'qr-pairing',
    label: 'Add your phone',
    badge: 'One scan',
    platform: 'Computer → phone or tablet, or the other way',
    note: 'On your signed-in computer, open Settings → Add your phone. Scan its code with Happier on your phone, or paste its pairing link, and your phone joins that Home.',
  },
];

// Notifications as Happier sends them: the session title, the tool as the iOS subtitle, the shipped body, and the
// category's action titles (apps/ui configureNotificationCategories).
const PUSH_ITEMS = [
  {
    id: 'mig',
    agent: 'Claude Code',
    title: 'Ship the invoices migration',
    subtitle: 'Bash',
    time: 'now',
    body: ['Claude Code asks permission to use Bash', 'yarn prisma migrate deploy'],
    actions: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny', destructive: true }],
    result: { allow: 'Allowed. Claude Code runs the migration.', deny: 'Denied. Claude Code hears no and carries on without it.' },
  },
  {
    id: 'choice',
    agent: 'Claude Code',
    title: 'Make webhook retries idempotent',
    subtitle: 'AskUserQuestion',
    time: '2m ago',
    body: ['How long should a delivery stay claimed?', '1. 24 hours — matches the provider’s retries', '2. 7 days', '3. Until the charge settles'],
    actions: [{ id: '1', label: '1' }, { id: '2', label: '2' }, { id: '3', label: '3' }],
    result: { 1: 'Answered 1. Claude Code claims deliveries for 24 hours.', 2: 'Answered 2. Claude Code claims deliveries for 7 days.', 3: 'Answered 3. Claude Code holds the claim until the charge settles.' },
  },
  {
    id: 'reply',
    agent: 'Claude Code',
    title: 'Release notes for 1.8',
    subtitle: 'AskUserQuestion',
    time: '6m ago',
    body: ['What should the release be called?'],
    actions: [{ id: 'reply', label: 'Reply', input: true }],
    result: { reply: 'Replied. Claude Code names the release and finishes the notes.' },
  },
];
const noteBody = (it, max) => it.body.slice(0, max).map((l) => esc(l)).join('<br>');
/** One iOS notification platter: app icon, title and time, the subtitle, the body. */
const iosNote = (it, { full = false, attrs = '' } = {}) => `<div class="os-note${full ? ' os-note--full' : ''}"${attrs}>${APP_ICON}<span class="os-note__body">
    <span class="os-note__top"><b>${esc(it.title)}</b><small>${esc(it.time)}</small></span>
    <b class="os-note__sub">${esc(it.subtitle)}</b><span class="os-note__text">${noteBody(it, 9)}</span></span></div>`;
/** One Android (Material) notification: small icon, app name · time, expand chevron, title, text, and its action buttons. */
const androidNote = (it, open) => `<article class="an-note${open ? ' is-open' : ''}">
    <div class="an-note__head"><i class="an-note__ico">${ICO.mark}</i><span>Happier</span><small>· ${esc(it.time)}</small>
      <button type="button" class="an-note__chev" data-mb-an-toggle="${esc(it.id)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} notification">${ICO.chev}</button></div>
    <b class="an-note__t">${esc(it.title)}</b><p class="an-note__text">${noteBody(it, open ? 9 : 1)}</p>
    ${open ? (it.actions[0].input
      ? `<form class="an-note__reply" data-mb-reply="${esc(it.id)}"><input type="text" placeholder="Your answer" aria-label="Your answer"><button type="submit" aria-label="Reply">${ICO.send}</button></form>`
      : `<div class="an-note__acts">${it.actions.map((a) => `<button type="button" data-mb-answer="${esc(it.id)}:${esc(a.id)}">${esc(a.label)}</button>`).join('')}</div>`) : ''}
  </article>`;

const LOCK_INITIAL = () => ({ os: 'ios', done: new Set(), stackOpen: false, menu: null, auth: null, androidOpen: new Set([PUSH_ITEMS[0].id]) });

/** The phone in "Lock-screen approvals", for one demo state (the same markup server-side and after every change). */
function lockDeviceHTML(st) {
  const left = PUSH_ITEMS.filter((it) => !st.done.has(it.id));
  if (st.os === 'android') {
    const feed = left.map((it) => androidNote(it, st.androidOpen.has(it.id))).join('');
    return deviceHTML(ANDROID_SCREEN, `<div class="os-slot">${androidLock(feed)}</div>`, 'iph--lock', { os: 'android' });
  }
  const note = (it) => iosNote(it, { attrs: ` role="button" tabindex="0" data-mb-push="${esc(it.id)}" aria-label="${esc(`${it.title}: ${it.body.join('. ')}. Press and hold for actions.`)}"` });
  let feed = '';
  if (left.length > 1 && !st.stackOpen) {
    feed = `<div class="os-stack" role="button" tabindex="0" data-mb-stack data-mb-push="${esc(left[0].id)}" aria-label="${left.length} Happier notifications. Press to show all, press and hold for actions.">
        ${iosNote(left[0])}<i class="os-stack__peek"></i>${left.length > 2 ? '<i class="os-stack__peek os-stack__peek--2"></i>' : ''}</div>`;
  } else if (left.length) {
    feed = `${left.length > 1 ? '<div class="os-stack__head"><b>Happier</b><button type="button" data-mb-stack-less>Show less</button></div>' : ''}${left.map(note).join('')}`;
  }
  const it = st.menu && PUSH_ITEMS.find((x) => x.id === st.menu);
  let overlay = '';
  if (it) {
    const acts = it.actions[0].input
      ? `<form class="os-reply" data-mb-reply="${esc(it.id)}"><input type="text" placeholder="Your answer" aria-label="Your answer"><button type="submit">Reply</button></form>`
      : `<div class="os-acts">${it.actions.map((a) => `<button type="button" class="${a.destructive ? 'is-destructive' : ''}" data-mb-answer="${esc(it.id)}:${esc(a.id)}">${esc(a.label)}</button>`).join('')}</div>`;
    overlay = `<div class="os-menu${st.auth ? ' is-auth' : ''}" data-mb-menu>
        <button type="button" class="os-menu__scrim" data-mb-menu-close aria-label="Close"></button>
        <div class="os-menu__body">${iosNote(it, { full: true })}${acts}</div>
        ${st.auth ? `<div class="os-auth" role="status">${st.auth === 'ok' ? ICO.check : ICO.faceid}<span>${st.auth === 'ok' ? 'Unlocked' : 'Face ID'}</span></div>` : ''}
      </div>`;
  }
  return deviceHTML(PHONE_SC, `<div class="os-slot">${iosLock(feed, overlay)}</div>`, 'iph--lock');
}
const LOCK_COPY = {
  ios: 'Press and hold a notification to see its buttons: Allow and Deny for a permission, numbered choices or a Reply field for a question. iPhone asks for Face ID before your answer leaves the phone.',
  android: 'The buttons sit on the notification itself. Expand one, tap Allow, Deny or a numbered choice, or type a reply, and Android sends your answer in the background.',
};

// Deterministic 11x11 decorative QR pattern for the interactive pairing preview
const QR_BITS = [
  '11111010111',
  '10001001001',
  '10101011101',
  '10001000101',
  '11111010111',
  '00000011000',
  '10110101101',
  '01001000010',
  '11111011011',
  '10001001100',
  '10101010111',
];

function qrGridHTML() {
  return `<div class="mb-qr__grid" aria-hidden="true">${QR_BITS.map((row) =>
    [...row].map((b) => `<i${b === '1' ? ' class="is-on"' : ''}></i>`).join(''),
  ).join('')}</div>`;
}

// Real iPad Air 11-inch captures of the app's wide layout (lanes/r15-mobile-capture-ipad.mjs).
const IPAD_VIEWS = [
  { id: 'session', file: 'ipad.session-view.hero', label: 'Sessions and chat', cap: 'Your sessions stay beside the chat, with Needs you at the top.', alt: 'Happier on iPad: My work with Needs you, Working and Sessions beside the Make webhook retries idempotent session' },
  { id: 'companion', file: 'ipad.session-companion', label: 'Chat and companion', cap: 'Hide the list and the companion shows the plan and what changed, next to the chat.', alt: 'Happier on iPad: the session beside its companion, with the session summary, 2 changed files and the plan at 2 of 4' },
];
const ipadImgs = (v) => `<img class="t-dark" src="/r11/real/${v.file}-dark.webp" alt="" decoding="async" loading="lazy" width="2360" height="1640"><img class="t-light" src="/r11/real/${v.file}-light.webp" alt="" decoding="async" loading="lazy" width="2360" height="1640">`;

function mobileSimulatorHTML() {
  const modeBtns = MOBILE_MODES.map(
    (m, i) => `<button type="button" class="ed-tabs__tab mb-tab" role="tab" aria-selected="${i === 0}" data-mb-mode="${m.id}">
      <span>${esc(m.label)}</span>
      <span class="mb-badge">${esc(m.badge)}</span>
    </button>`,
  ).join('');

  return `<div class="mb-sim" data-mb-sim>
    <div class="mb-sim__top">
      <div class="ed-tabs__rail mb-tabs" role="tablist" aria-label="Phone and tablet flows">${modeBtns}</div>
      <button type="button" class="mb-reset" data-mb-reset hidden>Reset demo</button>
    </div>

    <div class="mb-stage" data-mb-stage data-mode="iphone-push">
      <!-- Mode 1: lock-screen approvals -->
      <div class="mb-panel" data-mb-panel="iphone-push">
        <div class="mb-lockdev" data-mb-lockdev>${lockDeviceHTML(LOCK_INITIAL())}</div>
        <aside class="mb-aside">
          <div class="ed-seg mb-os" role="group" aria-label="Phone"><button type="button" aria-pressed="true" data-mb-os="ios">iPhone</button><button type="button" aria-pressed="false" data-mb-os="android">Android</button></div>
          <h3>Answer without opening the app.</h3>
          <p data-mb-os-copy>${esc(LOCK_COPY.ios)}</p>
          <ol class="mb-log" data-mb-log aria-live="polite"></ol>
        </aside>
      </div>

      <!-- Mode 2: the tablet wide layout, real iPad captures in the shared tablet frame -->
      <div class="mb-panel" data-mb-panel="ipad-split" hidden>
        <div class="mb-ipad">
          <div class="ed-seg mb-ipad__seg" role="group" aria-label="iPad layout">${IPAD_VIEWS.map((v, i) => `<button type="button" aria-pressed="${i === 0}" data-mb-ipad="${v.id}">${esc(v.label)}</button>`).join('')}</div>
          <div class="mb-ipad__dev" role="img" aria-label="${esc(IPAD_VIEWS[0].alt)}" data-mb-ipad-dev>${tabletHTML(ipadImgs(IPAD_VIEWS[0]))}</div>
          <p class="mb-ipad__cap" data-mb-ipad-cap>${esc(IPAD_VIEWS[0].cap)}</p>
        </div>
      </div>

      <!-- Mode 3: add your phone with one QR scan -->
      <div class="mb-panel" data-mb-panel="qr-pairing" hidden>
        <div class="mb-pair-grid">
          <div class="mb-pair-desk">
            <div class="mb-pane__head">
              <span>Computer · Add your phone</span>
              <span class="mb-chip" data-mb-qr-timer>New code in 4:48</span>
            </div>
            <div class="mb-qr-box">
              ${qrGridHTML()}
              <div class="mb-qr-meta">
                <b>Studio MacBook · Home</b>
                <p>Lasts a few minutes and renews on its own while this panel is open. Cancel it any time.</p>
                <div class="mb-qr-acts" data-mb-qr-acts></div>
              </div>
            </div>
          </div>
          <div class="mb-pair-status" data-mb-pair-status aria-live="polite"></div>
        </div>
      </div>
    </div>

    <div class="mb-meta">
      <p class="mb-meta__note" data-mb-note>${esc(MOBILE_MODES[0].note)}</p>
      <p class="mb-meta__plat" data-mb-plat>${esc(MOBILE_MODES[0].platform)}</p>
    </div>
  </div>`;
}

function mountMobileSimulator(sec) {
  const root = sec.querySelector('[data-mb-sim]');
  if (!root) return;

  const stage = root.querySelector('[data-mb-stage]');
  const noteEl = root.querySelector('[data-mb-note]');
  const platEl = root.querySelector('[data-mb-plat]');
  const resetBtn = root.querySelector('[data-mb-reset]');
  const modeBtns = [...root.querySelectorAll('[data-mb-mode]')];
  const panels = [...root.querySelectorAll('[data-mb-panel]')];
  const lockEl = root.querySelector('[data-mb-lockdev]');
  const osBtns = [...root.querySelectorAll('[data-mb-os]')];
  const osCopy = root.querySelector('[data-mb-os-copy]');
  const logEl = root.querySelector('[data-mb-log]');
  const ipadBtns = [...root.querySelectorAll('[data-mb-ipad]')];
  const ipadDev = root.querySelector('[data-mb-ipad-dev]');
  const ipadCap = root.querySelector('[data-mb-ipad-cap]');
  const qrActsEl = root.querySelector('[data-mb-qr-acts]');
  const pairStatusEl = root.querySelector('[data-mb-pair-status]');
  const qrTimerEl = root.querySelector('[data-mb-qr-timer]');

  let curMode = MOBILE_MODES[0];
  let lock = LOCK_INITIAL();
  let log = []; // newest first: { text, how }
  let authTimer = 0;
  let pairStep = 'ready'; // 'ready' | 'adding' | 'joined' | 'cancelled'
  let pairTimer = 0;

  const hasChanges = () => lock.done.size > 0 || pairStep !== 'ready';
  const setPairStep = (step) => {
    clearTimeout(pairTimer);
    pairStep = step;
    if (step === 'adding') {
      pairTimer = setTimeout(() => setPairStep('joined'), 1100);
    }
    render();
  };

  const renderLock = () => {
    if (!lockEl) return;
    const focusId = document.activeElement && lockEl.contains(document.activeElement) ? document.activeElement.getAttribute('data-mb-push') : null;
    lockEl.innerHTML = lockDeviceHTML(lock);
    osBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mbOs === lock.os)));
    if (osCopy) osCopy.textContent = LOCK_COPY[lock.os];
    if (logEl) logEl.innerHTML = log.map((l) => `<li><span>${esc(l.text)}</span><small>${esc(l.how)}</small></li>`).join('');
    const reply = lockEl.querySelector('[data-mb-reply] input');
    if (reply) reply.focus({ preventScroll: true });
    else if (focusId) lockEl.querySelector(`[data-mb-push="${focusId}"]`)?.focus({ preventScroll: true });
  };
  // An answer: on iPhone the system asks for Face ID first, then the notification goes; Android answers in the background.
  const answer = (id, actionId) => {
    const it = PUSH_ITEMS.find((x) => x.id === id);
    if (!it || lock.done.has(id)) return;
    const commit = () => {
      lock.done.add(id);
      lock.menu = null;
      lock.auth = null;
      if (PUSH_ITEMS.filter((x) => !lock.done.has(x.id)).length < 2) lock.stackOpen = false;
      log = [{ text: it.result[actionId], how: lock.os === 'ios' ? 'iPhone · after Face ID' : 'Android · sent in the background' }, ...log];
      render();
    };
    if (lock.os === 'android') { commit(); return; }
    clearTimeout(authTimer);
    lock.auth = 'scan';
    renderLock();
    authTimer = setTimeout(() => { lock.auth = 'ok'; renderLock(); authTimer = setTimeout(commit, 420); }, 650);
  };
  const openMenu = (id) => { if (lock.auth) return; lock.menu = id; renderLock(); };

  const renderPairing = () => {
    if (qrTimerEl) {
      qrTimerEl.textContent =
        pairStep === 'joined'
          ? 'Added · code closed'
          : pairStep === 'cancelled'
            ? 'Code cancelled'
            : pairStep === 'adding'
              ? 'Adding…'
              : 'New code in 4:48';
    }
    if (qrActsEl) {
      if (pairStep === 'ready') {
        qrActsEl.innerHTML = `<button type="button" class="mb-act mb-act--ok" data-mb-qr-scan>Scan with iPhone</button>
          <button type="button" class="mb-act" data-mb-qr-cancel>Cancel code</button>`;
      } else if (pairStep === 'adding') {
        qrActsEl.innerHTML = '<span class="mb-qr-wait">Adding iPhone 16 Pro…</span>';
      } else {
        qrActsEl.innerHTML = '<button type="button" class="mb-act" data-mb-qr-again>Make a new code</button>';
      }
    }
    if (pairStatusEl) {
      const steps = [
        {
          k: '01',
          t: 'Your computer shows a code',
          d: 'One QR code for this Home. It lasts a few minutes and renews while the panel is open.',
          on: true,
        },
        {
          k: '02',
          t: 'Your phone scans it',
          d:
            pairStep === 'adding'
              ? 'iPhone 16 Pro scanned the code and is joining Studio MacBook.'
              : 'Point the camera at the code. Or start on the phone and pair the other way.',
          on: pairStep === 'adding' || pairStep === 'joined',
        },
        {
          k: '03',
          t: pairStep === 'cancelled' ? 'Code cancelled' : 'Your phone joins your Home',
          d:
            pairStep === 'joined'
              ? 'iPhone 16 Pro is on Studio MacBook’s Home. Your sessions are already there.'
              : pairStep === 'cancelled'
                ? 'The code stopped working the moment you cancelled it.'
                : 'No password, no key, nothing to type.',
          on: pairStep === 'joined' || pairStep === 'cancelled',
        },
      ];
      pairStatusEl.innerHTML = `<ol class="mb-pair-steps">${steps
        .map(
          (st) => `<li class="mb-pair-step${st.on ? ' is-on' : ''}${pairStep === 'cancelled' && st.k === '03' ? ' is-deny' : ''}">
          <span class="tnum">${st.k}</span>
          <div><b>${esc(st.t)}</b><p>${esc(st.d)}</p></div>
        </li>`,
        )
        .join('')}</ol>`;
    }
  };

  function render() {
    stage.dataset.mode = curMode.id;
    if (noteEl) noteEl.textContent = curMode.note;
    if (platEl) platEl.textContent = curMode.platform;
    if (resetBtn) resetBtn.hidden = !hasChanges();
    panels.forEach((p) => {
      p.hidden = p.dataset.mbPanel !== curMode.id;
    });
    renderLock();
    renderPairing();
  }

  modeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const m = MOBILE_MODES.find((x) => x.id === b.dataset.mbMode);
      if (!m) return;
      curMode = m;
      modeBtns.forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      render();
    });
  });

  osBtns.forEach((b) => b.addEventListener('click', () => {
    clearTimeout(authTimer);
    lock = { ...lock, os: b.dataset.mbOs === 'android' ? 'android' : 'ios', menu: null, auth: null };
    renderLock();
  }));

  ipadBtns.forEach((b) => b.addEventListener('click', () => {
    const v = IPAD_VIEWS.find((x) => x.id === b.dataset.mbIpad);
    if (!v || !ipadDev) return;
    ipadBtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    ipadDev.innerHTML = tabletHTML(ipadImgs(v));
    ipadDev.setAttribute('aria-label', v.alt);
    if (ipadCap) ipadCap.textContent = v.cap;
  }));

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      clearTimeout(authTimer);
      lock = { ...LOCK_INITIAL(), os: lock.os };
      log = [];
      setPairStep('ready');
    });
  }

  // Press and hold a notification (or its stack) for its actions, as on iOS; a short press spreads a stack out.
  let holdTimer = 0;
  let held = false;
  if (lockEl) {
    lockEl.addEventListener('pointerdown', (e) => {
      const n = e.target instanceof Element ? e.target.closest('[data-mb-push]') : null;
      held = false;
      if (!n) return;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { held = true; openMenu(n.getAttribute('data-mb-push')); }, 380);
    });
    const cancelHold = () => clearTimeout(holdTimer);
    lockEl.addEventListener('pointerup', cancelHold);
    lockEl.addEventListener('pointerleave', cancelHold);
    lockEl.addEventListener('pointercancel', cancelHold);
    lockEl.addEventListener('contextmenu', (e) => { if (e.target instanceof Element && e.target.closest('[data-mb-push]')) e.preventDefault(); });
    lockEl.addEventListener('keydown', (e) => {
      const n = e.target instanceof Element ? e.target.closest('[data-mb-push]') : null;
      if (e.key === 'Escape' && lock.menu && !lock.auth) { lock.menu = null; renderLock(); return; }
      if (!n || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      openMenu(n.getAttribute('data-mb-push'));
    });
    lockEl.addEventListener('submit', (e) => {
      const f = e.target instanceof Element ? e.target.closest('[data-mb-reply]') : null;
      if (!f) return;
      e.preventDefault();
      answer(f.getAttribute('data-mb-reply'), 'reply');
    });
  }

  root.addEventListener('click', (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (held) { held = false; return; }
    const ans = t.closest('[data-mb-answer]');
    if (ans) {
      const [id, actionId] = ans.getAttribute('data-mb-answer').split(':');
      answer(id, actionId);
      return;
    }
    if (t.closest('[data-mb-menu-close]')) {
      if (!lock.auth) { lock.menu = null; renderLock(); }
      return;
    }
    if (t.closest('[data-mb-stack-less]')) { lock.stackOpen = false; renderLock(); return; }
    const tog = t.closest('[data-mb-an-toggle]');
    if (tog) {
      const id = tog.getAttribute('data-mb-an-toggle');
      if (lock.androidOpen.has(id)) lock.androidOpen.delete(id); else lock.androidOpen.add(id);
      renderLock();
      return;
    }
    if (t.closest('[data-mb-stack]')) { lock.stackOpen = true; renderLock(); return; }
    const note = t.closest('[data-mb-push]');
    if (note) { openMenu(note.getAttribute('data-mb-push')); return; }
    if (t.closest('[data-mb-qr-scan]')) {
      setPairStep('adding');
      return;
    }
    if (t.closest('[data-mb-qr-cancel]')) {
      setPairStep('cancelled');
      return;
    }
    if (t.closest('[data-mb-qr-again]')) {
      setPairStep('ready');
    }
  });

  render();
}

export default {
  hero: {
    layout: 'center',
    title: 'Run, review, and ship code from your phone.',
    lede: 'Approve a command from your lock screen, read the diff and answer the agent with one thumb. On iPad, the chat, the review and a terminal share one screen.',
    desk: { real: 'session-view.hero', alt: 'Happier on a computer with the Dashboard auth skeleton session open beside the My work list' },
    phone: { phone: 'session-view.phone', alt: 'The same Dashboard auth skeleton session on a phone' },
    cap: 'The same live session on your computer and on your phone.',
  },

  sections: [
    {
      type: 'ecosystem',
      label: 'Every agent you run, in your pocket',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'antigravity', label: 'Antigravity' },
        { icon: 'phone', label: 'iPhone & Android' },
        { icon: 'devices', label: 'iPad & tablets' },
      ],
    },
    {
      type: 'custom',
      id: 'mobile-live',
      eyebrow: 'Try it',
      title: 'Approve from your lock screen, work on iPad or add your phone',
      lede: 'Answer the requests waiting on a lock screen, look at the wide iPad layout, then add a phone to your Home or <a class="ed-inline-link" href="/features/self-hosting#linked-homes">find a Home you already linked</a>.',
      html: mobileSimulatorHTML(),
      mount: mountMobileSimulator,
    },
    {
      type: 'custom',
      id: 'mobile-glance',
      eyebrow: 'Before you unlock',
      title: 'Know what needs you before you open the app.',
      lede: 'On iPhone, the question waiting on you stays on the Lock Screen and in the Dynamic Island, and the Sessions widget keeps it on your Home Screen with what runs next. You choose how much each one shows.',
      html: glanceHTML(),
      mount: mountGlance,
    },
    {
      type: 'custom',
      id: 'mobile-widgets',
      eyebrow: 'Widgets',
      title: 'Put the work you follow on your Home Screen.',
      lede: 'Pick from seven kinds of widget: Sessions, Workflow, Triage, Reviews, Usage, Status and Metric. Touch and hold one and choose Edit Widget to pick what it shows, from a list that starts with what needs you now.',
      html: widgetsHTML(),
    },
    {
      type: 'tabs',
      id: 'mobile-everywhere',
      eyebrow: 'The whole app, not a remote',
      title: 'Everything you run from your desk, in your pocket.',
      lede: 'The phone app is the same Happier: the same sessions, the same Workflows, Browser, Computer, deployments and teammates, laid out for one hand.',
      railLabel: 'What you can do from a phone',
      items: [
        {
          id: 'home',
          label: 'Home',
          title: 'Start your day with what needs you.',
          text: 'Home greets you with how many sessions are working and what is waiting in your Inbox. Sign in a Codex machine or review a plugin change with one tap, then ask the next session straight from the composer.',
          points: ['<strong>Needs your attention.</strong> Sign-ins, reviews and approvals first.', '<strong>New for you.</strong> Pull requests and issues that changed since you last looked.'],
          pic: { phone: 'home.phone', alt: 'Happier Home on a phone: 2 sessions working, 1 waiting in your Inbox, a Codex sign-in and a plugin review under Needs your attention' },
          cap: 'Home on a phone.',
        },
        {
          id: 'workflows',
          label: 'Workflows',
          title: 'Follow a Workflow run step by step.',
          text: 'Watch each step of a run: which agent took it, what it was asked, and whether it finished. Open any step’s conversation to read it or steer it.',
          points: ['<strong>Every step, every agent.</strong> Claude and Codex steps in one run.', `<strong>${more('/features/workflows', 'More on Workflows')}</strong>`],
          pic: { phone: 'workflow-run.hero-phone', alt: 'A Workflow run on a phone: Prepare changes and Review changes completed, Deploy preview running' },
          cap: 'A Workflow run on a phone.',
        },
        {
          id: 'triage',
          label: 'Issues and PRs',
          title: 'Triage pull requests and issues from the couch.',
          text: 'See what is assigned to you and what is waiting on a review, across GitHub, Linear and your error tracker, and hand any of them to an agent.',
          points: ['<strong>Needs you first.</strong> Review requests and assignments at the top.', `<strong>${more('/features/issues', 'More on issues')}</strong>`],
          pic: { phone: 'triage.hero-phone', alt: 'Triage on a phone: four items under Needs you with Review requested and Assigned to you labels' },
          cap: 'Pull requests and issues on a phone.',
        },
        {
          id: 'discussions',
          label: 'Discussions',
          title: 'Talk to your team and its agents in one room.',
          text: 'Read a discussion where people and agents work together, and approve a Bot’s draft before anyone else sees it.',
          points: ['<strong>Drafts wait for you.</strong> Post or decline what a Bot wrote.', `<strong>${more('/features/discussions', 'More on discussions')}</strong>`],
          pic: { phone: 'discussion.hero-phone', alt: 'A discussion on a phone: two people and two agents, with a Bot draft waiting for approval' },
          cap: 'A discussion on a phone.',
        },
        {
          id: 'browser',
          label: 'Browser',
          title: 'Check the page your agent is building.',
          text: 'Open the live preview from the session and look at it on a real phone screen. Attach the page to your next message so you and the agent talk about the same thing.',
          points: ['<strong>The page as context.</strong> One tap attaches it to your message.', `<strong>${more('/features/browser', 'More on the Browser')}</strong>`],
          pic: { phone: 'browser.session-phone', alt: 'A Checkout polish session on a phone with the storefront checkout page attached to the composer' },
          cap: 'A session with its preview page attached.',
        },
        {
          id: 'computer',
          label: 'Computer',
          title: 'Watch an agent use a desktop app, and take over.',
          text: 'The live screen of your computer fits your phone. Tap or use the trackpad, send arrows and shortcuts, and take control whenever the agent needs a hand.',
          points: ['<strong>Direct touch or trackpad.</strong> Plus a full keyboard and clipboard.', `<strong>${more('/features/computer-use', 'More on computer use')}</strong>`],
          pic: { phone: 'computer.hero-phone', alt: 'Computer on a phone: a checkout page on a MacBook Pro, touch controls and Take control' },
          cap: 'Computer use on a phone.',
        },
        {
          id: 'deployments',
          label: 'Deployments',
          title: 'See what is live and what is deploying.',
          text: 'Every environment across your projects on one screen: production, staging and previews, which machine they run on and when they last changed.',
          points: ['<strong>Production asks first.</strong> Approve a deploy from your phone.', `<strong>${more('/features/deployments', 'More on deployments')}</strong>`],
          pic: { phone: 'deployments.hero-phone', alt: 'All deployments on a phone: storefront production deploying, staging, payments-api and docs-site' },
          cap: 'Deployments on a phone.',
        },
        {
          id: 'teams',
          label: 'Teams',
          title: 'Manage who can use what, wherever you are.',
          text: 'See your team’s members and what each person can do, and change who can steer a session or use a machine without going back to your desk.',
          points: ['<strong>People and permissions.</strong> Owners, admins, members and guests.', `<strong>${more('/features/teams', 'More on teams')}</strong>`],
          pic: { phone: 'team.hero-phone', alt: 'Team members on a phone: Maya Park, Alex Rivera, Jules Chen and Sam Taylor with their roles' },
          cap: 'Team members on a phone.',
        },
      ],
    },
    {
      type: 'spotlights',
      id: 'mobile-away',
      label: 'Away from your desk',
      items: [
        {
          id: 'mobile-review',
          title: 'Read the diff and leave line comments from the train.',
          text: 'Open a session’s changed files on your phone, read each hunk, edit with reload-safe local drafts (compare and apply safely if an agent edits the same file), send a file to another online device, and leave draft comments on the lines that matter for Claude Code, Codex, Antigravity or OpenCode.',
          fact: '<a class="ed-quiet" href="/features/reviews">More on reviews <svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a> · <a class="ed-quiet" href="/features/files#conflict-safe">Local drafts &amp; transfers <svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>',
          pic: { phone: 'review.detail-phone', alt: 'Happier review on a phone: one changed file with two draft line comments' },
        },
        {
          id: 'mobile-voice',
          title: 'Talk the agent through a change while you walk.',
          text: 'Start Voice in any session and steer it out loud. The Voice Island sits above the tab bar, so you can read along and hang up with one tap. It can also <a href="/features/voice-control#phone">work on your computer at home</a> while you watch.',
          fact: '<a class="ed-quiet" href="/features/voice">More on voice <svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>',
          pic: { html: `<div role="img" aria-label="Happier Voice on a phone: the Voice Island shows Speaking 2:14 above the tab bar while Claude edits SettingsModal.tsx">${voicePhoneHTML()}</div>`, ar: deviceAr(PHONE_SC), w: 300 },
          cap: 'Voice on a phone.',
        },
      ],
    },
    {
      type: 'custom',
      id: 'mobile-quiet',
      eyebrow: 'Quiet hours and sounds',
      title: 'Sleep through the night. Wake up to the full picture.',
      lede: 'Set the hours you do not want to be buzzed. Notifications stay silent, while your Live Activity, widgets and badge keep counting, so the morning starts with the full picture.',
      html: quietHTML(),
      mount: mountQuiet,
    },
    {
      type: 'ledger',
      eyebrow: 'Under the hood',
      title: 'How Happier works on iPhone, iPad and Android.',
      lede: 'Everything on this page is in the Happier app for iOS, iPadOS and Android.',
      rows: [
        {
          title: 'Lock-screen answers',
          claim: 'Allow, Deny, choices and replies without opening the app',
          body: 'Verify delivery with a connection and push test in notification settings. Permission requests carry Allow and Deny, with Deny in red. Agent questions carry numbered choices and a Reply field. On iPhone, the system asks you to unlock before an answer is sent. On Android, Happier sends it in the background. Anything you have not answered waits under Needs you.',
          specs: [
            ['iPhone', 'Unlock required before an answer is sent'],
            ['Android', 'Answers sent in the background'],
            ['Verification', 'Connection and push test in notification settings'],
            ['Machine Guard', 'Keep running or Stop, right from the alert'],
          ],
          cap: 'My work on a phone: one session waiting under Needs you, three working.',
          pic: { phone: 'sessions-list.hero-phone', alt: 'Happier My work list on a phone with one session under Needs you and three working' },
        },
        {
          title: 'Phone and tablet layouts',
          claim: 'One screen at a time on phone, the wide layout on tablet',
          body: 'Phones show one focused screen at a time, built for one hand. Inside a session, the bottom bar holds the agent, Files, Git, Tabs and the Terminal: choose what sits on it and what waits in More, hold a tab to move it, or swipe the bar sideways to switch sessions. iPad and Android tablets get the wide layout: your sessions beside the chat, plus details, diffs and a terminal docked at the bottom or the side.',
          specs: [
            ['Phone', 'One screen at a time, tab bar within thumb reach'],
            ['Session bar', 'Agent, Files, Git, Tabs and Terminal, arranged your way'],
            ['Tablet', 'Sessions, chat and details side by side'],
            ['Terminal', 'Docked at the bottom or the side'],
          ],
          cap: 'A live session on a phone, one view in focus.',
          pic: { phone: 'control-room.phone', alt: 'A live Claude Code session on a phone with two tool calls and the composer' },
        },
        {
          title: 'Add your phone',
          claim: 'One short-lived code, nothing to type',
          body: 'On your computer, open Settings → Add your phone and choose a Home. Scan its code with Happier on your phone, or paste its pairing link. The code works once, expires after a few minutes, and you can cancel it. Setting up a new phone? It can show its own code instead: scan it from a device you already use and approve it there. Once connected, customize your Home widgets and start a Session from your preferred composer.',
          specs: [
            ['Code', 'One Home, works once, expires in minutes'],
            ['Other way round', 'The new phone shows a code, a signed-in device approves it'],
            ['Get the app', 'iPhone and iPad on the App Store, Android on Google Play or as a direct APK'],
          ],
          cap: 'Your Home on a phone once it has joined.',
          pic: { phone: 'home.phone', alt: 'Happier Home on a phone: 2 sessions working and 1 waiting in the Inbox' },
        },
      ],
    },
    {
      type: 'faq',
      eyebrow: 'Questions',
      title: 'Phone and tablet FAQ.',
      items: [
        [
          'Where do I get Happier for iPhone, iPad and Android?',
          'Happier for iPhone and iPad is one download on the App Store. On Android, get it from Google Play, or download the APK from GitHub Releases with no Google account needed. Running happier auth login in a terminal also prints both store links.',
        ],
        [
          'Do Allow and Deny work without opening the app?',
          'Yes. Permission requests come with Allow and Deny buttons, and questions come with numbered choices or a Reply field. On iPhone, the system asks you to unlock before the answer is sent. On Android, the answer is sent in the background. Anything you have not answered stays under Needs you in the app.',
        ],
        [
          'Can I tell a permission request from a finished session without looking?',
          'Yes. Permission requests and agent questions use the Urgent tone, and everything else uses Soft. You can pick other Happier tones, use the system sound or turn sound off, and on Android each tone gets its own notification channel you can tune.',
        ],
        [
          'Can I keep project names and commands off my lock screen?',
          'Yes. Live Activities, widgets and notifications each show Status only, Title only or the full preview, with one default you can override per surface. When a surface is set to show less, tapping it opens the session instead of acting on it.',
        ],
        [
          'Which widgets can I add to my iPhone?',
          'Seven kinds: Sessions, Workflow, Triage, Reviews, Usage, Status and Metric, on iOS 17 and later. Each comes in small, medium and large and in the three Lock Screen sizes. Touch and hold one and choose Edit Widget to pick the Session, Workflow, queue, check or saved PostHog Insight it follows.',
        ],
        [
          'Will Happier wake me up at night?',
          'Not during your quiet hours. Notifications stay silent while your Live Activity, widgets and badge keep updating, and anything that needs you waits in your Inbox. You can set several windows per week in your own time zone, and they can cross midnight.',
        ],
        [
          'Is the phone app a remote control or the full app?',
          'The full app. Sessions, reviews, Workflows, the Browser, Computer, deployments, discussions and team settings all work on a phone, laid out for one hand, and on iPad in the wide layout.',
        ],
        [
          'Do I have to type anything to add my phone?',
          'No. On your computer, open Settings → Add your phone, then scan its code with Happier on your phone or paste its pairing link. Your phone joins that Home, signed in as you. The code works once and expires after a few minutes.',
        ],
        [
          'How do I restore my account on a new phone?',
          'Choose Restore account. Scan the code from Settings → Add your phone on a device you already use, or let the new phone show a code and approve it from that device. You can also sign in with your recovery key.',
        ],
        [
          'How do I share diagnostics when reporting an issue?',
          'Choose which diagnostics to include and review them before you send. Nothing is uploaded without your review.',
        ],
      ],
    },
  ],

  close: {
    title: 'Keep every agent within reach.',
    text: 'Happier for iPhone and iPad on the App Store, and for Android on Google Play or as a direct APK.',
  },
};
