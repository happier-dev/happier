// Round 11 · /plans. One Happier Cloud sheet (Free, Lite, Plus; monthly only), Self-hosted and the Supporter Pack beside
// each other under it, the three-row history ribbon, the team sum, questions. Prices, limits, names and wording are the 0.2
// site's (apps/website/src/data/plans.ts in the 0.2 tree, purchases open since 2026-11-29); every number a plan change
// touches is in the tables below. Paid plans are bought in the web app's Plans & Supporter, where the account is.
import { boot, $, $$, ICON, mountPlanetStage } from '../engines/support-shim.js';
import { paintBadge, paintPlanMark, prep, rand } from '../engines/badge-art.js';
import { isDark } from '../engines/lab-shim.js';
import { ALPHA_MODE, DOWNLOAD_02_URL, mountAlphaBar, wireR11Chrome, armAlphaControls } from '../engines/alpha-shim.js';

const world = boot({ current: 'plans' });
wireR11Chrome();
mountAlphaBar();

const ext = (href) => (href.startsWith('http') ? ' target="_blank" rel="noopener"' : '');
const WEB_PLAN_URL = 'https://cloud.happier.dev/settings/plan';

/* ── Happier Cloud: the same six facts, in the same order, on every column ── */
const FACTS = ['Sessions kept after last activity', 'Pins', 'Subagent transcripts', 'Files', 'Teams', 'Supporter Pack'];
const CLOUD = [
  { plan: 'free', name: 'Free', price: '$0', per: 'every feature', blurb: 'Every feature on Happier Cloud, at no cost.',
    values: ['60 days', 'Up to 50', '7 days, pinned or not', '500 MB', '3 people free', 'From $3'],
    cta: ALPHA_MODE ? ['Use 0.2 today', DOWNLOAD_02_URL, 'solid'] : ['Install Happier', '/download', 'solid'] },
  { plan: 'lite', name: 'Lite', price: '$2.99', per: 'a month', blurb: 'More history, and the Supporter Pack with it.',
    values: ['90 days', '100', '14 days', '1 GB', '3 people free', 'Included'],
    cta: ['Get Lite', WEB_PLAN_URL, 'ghost'] },
  { plan: 'plus', name: 'Plus', price: '$6.99', per: 'a month', blurb: 'A full year of history, and room to grow.',
    values: ['A year', '500', '30 days', '5 GB', '3 people free', 'Included'],
    cta: ['Get Plus', WEB_PLAN_URL, 'ghost'] },
];
$('[data-cloud]').innerHTML = CLOUD.map((c) => `<article class="cc cc--${c.plan}" aria-labelledby="cc-${c.plan}">
  <div class="cc__head"><canvas class="cc__mark" data-plan="${c.plan}" aria-hidden="true"></canvas><h3 id="cc-${c.plan}">${c.name}</h3></div>
  <p class="cc__price">${c.price}<small>${c.per}</small></p>
  <p class="cc__blurb">${c.blurb}</p>
  <dl class="cc__facts">${FACTS.map((f, i) => `<div class="cc__row"><dt>${f}</dt><dd>${c.values[i]}</dd></div>`).join('')}</dl>
  <div class="cc__cta"><a class="btn btn--${c.cta[2]}" href="${c.cta[1]}"${ext(c.cta[1])}>${c.cta[0]}</a></div>
</article>`).join('');

/* ── The two companions: they work with any server, so they sit outside the Cloud sheet ── */
const PAIR = [
  { mark: 'selfhosted', k: 'Your server', id: 'self-hosted', name: 'Self-hosted', price: 'Free', per: 'your own server',
    lines: ['Set your own limits for history, files and people', 'One command to install', 'Guided Personal Home setup', 'MIT licence'],
    cta: ['Self-host guide', 'https://docs.happier.dev/self-hosting/quickstart'] },
  { badge: true, k: 'Any server', id: 'supporter', name: 'Supporter Pack', price: 'From $3', per: 'monthly or once',
    lines: ['A permanent supporter number', 'Your Supporter pass and badge in the app', 'An optional listing on the supporters wall, in Credits and in the README'],
    note: 'On Happier Cloud, <b>Lite</b> includes this pack and keeps more history, for $2.99.',
    cta: ['Support Happier', `${WEB_PLAN_URL}?offer=supporter`] },
];
$('[data-pair]').innerHTML = PAIR.map((c) => `<article class="mate sheet" aria-labelledby="mate-${c.id}">
  <div class="mate__head">
    <canvas class="mate__mark" ${c.badge ? 'data-badge-mark' : `data-plan="${c.mark}"`} aria-hidden="true"></canvas>
    <div><span class="mate__k">${c.k}</span><h3 id="mate-${c.id}">${c.name}</h3></div>
    <p class="mate__price"><b>${c.price}</b><small>${c.per}</small></p>
  </div>
  <ul>${c.lines.map((l) => `<li>${l}</li>`).join('')}</ul>
  ${c.note ? `<p class="mate__note">${c.note}</p>` : '<span aria-hidden="true"></span>'}
  <div class="mate__cta"><a class="btn btn--ghost" href="${c.cta[1]}"${ext(c.cta[1])}>${c.cta[0]}${ICON.arrow}</a></div>
</article>`).join('');

/* ── When Happier runs it for you: each thing Happier Cloud can operate, beside the way to run it yourself. Only Plus and
   Hosted Home Personal carry a price (owner 12-02); the others say how they're billed, never a number. ── */
const RUNS = [
  { name: 'Plus', price: '$6.99', per: 'a month',
    cloud: 'Longer Cloud history and storage, plus included Happier Voice minutes with zero setup.',
    self: 'Self-host your own Home with your own storage, and run voice locally or with your own keys.' },
  { name: 'Hosted Home', kind: 'Personal', href: '/features/hosted-homes', price: '$24.99', per: 'a month',
    cloud: 'A dedicated Home with your own address or custom domain, end-to-end encrypted by default, automatic updates with rollback, nightly verified backups and 1‑click export.',
    self: 'Self-host the exact same MIT-licensed Home on your own computer or VPS.' },
  { name: 'Hosted Home', kind: 'Team', href: '/features/hosted-homes', per: 'Monthly',
    cloud: 'A dedicated Home with extra CPU and memory for your team, a custom domain, end-to-end encryption by default, nightly verified backups and 1‑click export.',
    self: 'Self-host the exact same Team Home on your own infrastructure.' },
  { name: 'Always-on', href: '/features/always-on', per: 'Monthly',
    cloud: 'Webhooks, chat, email and schedules answered while your laptop sleeps, a machine or sandbox woken on your own provider account, and around-the-clock server monitoring.',
    self: 'Run your own always-on computer, home server or VPS.' },
  { name: 'Happier Voice', href: '/features/voice#pipeline', per: 'Minutes come with your plan',
    cloud: 'A voice engine run by Happier, with no keys to configure. Optional prepaid top-ups stop cleanly at zero.',
    self: 'Run a fully local Hear, Think and Speak pipeline on your device, or bring your own provider keys.' },
];
$('[data-runs]').innerHTML = RUNS.map((r) => {
  const name = `${r.name}${r.kind ? ` <span>${r.kind}</span>` : ''}`;
  return `<div class="run" role="row">
  <div class="run__id" role="rowheader">
    <h3>${r.href ? `<a href="${r.href}">${name}</a>` : name}</h3>
    <p class="run__price">${r.price ? `<b>${r.price}</b> ` : ''}${r.per}</p>
  </div>
  <div class="run__cell" role="cell"><span class="run__k">Happier Cloud runs it</span><p>${r.cloud}</p></div>
  <div class="run__cell run__cell--self" role="cell"><span class="run__k">Run it yourself</span><p>${r.self}</p></div>
</div>`;
}).join('');

$('[data-below]').innerHTML = `<span>Prices are in US dollars. Monthly subscriptions renew until you cancel. On the web, the Supporter Pack is also available as a one-time purchase. In the App Store and Google Play, it comes in fixed amounts.</span>`;

/* ── Questions ── */
const CHEV = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const FAQ = [
  ['What is free, and what do paid plans cover?', 'Happier does not sell permission to use software. Every feature is MIT-licensed and works on your own machines at no cost. Paid plans cover only what Happier Cloud operates for you: longer Cloud history and storage, always-on connections and monitoring, Happier Voice, and dedicated Hosted Homes. Every option keeps an equal path you can run yourself.'],
  ['What’s the difference between Lite and the Supporter Pack?', 'Lite is Happier Cloud history: sessions kept 90 days after their last activity, 100 pins and subagent transcripts for 14 days, with the Supporter Pack included. The Supporter Pack on its own changes no limits. It’s a thank-you anyone can buy, on any server, self-hosted included.'],
  ['What happens when a session reaches 60 days?', 'Seven days before, the app shows it in Keep or let go. Pin it or keep working in it and it stays. Otherwise it leaves Happier Cloud and stays in your list under External, where you can keep reading it from your agent’s log while that log exists and its machine is online. We can’t bring our copy back, because it’s encrypted to your devices. You can export any session as Markdown or JSON first.'],
  ['What happens if I cancel?', 'Your subscription ends after the period you paid for. You keep your paid history limits for another 90 days, then Free limits apply. Pins above 50 stay pinned.'],
  ['I self-host. Can I still get the Supporter Pack?', 'Yes. The Supporter Pack works from any server.'],
  ['Can these numbers change?', 'Yes. Nothing changes until everyone on Happier Cloud has had 30 days’ notice in the app. The Terms of Sale set out how.'],
];
$('[data-faq]').innerHTML = FAQ.map(([a, b], i) => `<details class="qa"${i === 0 ? ' open' : ''}><summary>${a}${CHEV}</summary><div class="qa__a"><p>${b}</p></div></details>`).join('');

/* ── The ribbon: one made-up year of sessions, the same one on all three rows. Heights are message counts on a log scale. ── */
const YEAR = 365;
const KEEP = { free: 60, lite: 90, plus: YEAR };
const SESSIONS = (() => {
  const R = rand(5); const out = [];
  for (let i = 0; i < 230; i++) {
    const age = Math.pow(R(), 1.5) * YEAR; const h = 2 + Math.floor(Math.pow(R(), 1.8) * 11);
    out.push({ age, h, pin: R() < 0.085 });
  }
  return out;
})();
function paintRibbon(cv) {
  const W = cv.clientWidth, H = cv.clientHeight; if (!W) return;
  const c = prep(cv, W, H, { css: false }); const keep = KEEP[cv.dataset.ribbon]; const dark = isDark();
  const on = dark ? '242,239,233' : '25,23,20'; const gold = dark ? '232,169,62' : '201,133,16';
  const pitch = W < 520 ? 2.6 : 3; const r = pitch * 0.34; const cols = Math.floor(W / (pitch * 2));
  const baseY = H - 2; const col = new Map();
  for (const s of SESSIONS) {
    const x = Math.round((1 - s.age / YEAR) * (cols - 1));
    const gone = s.age > keep && !s.pin;
    const prev = col.get(x);
    if (!prev || s.h > prev.h || (s.pin && !prev.pin)) col.set(x, { ...s, gone });
  }
  for (const [x, s] of col) {
    const px = (x + 0.5) * (W / cols);
    for (let k = 0; k < s.h; k++) {
      const y = baseY - k * pitch - r;
      if (y < 4) break;
      const a = s.gone ? (dark ? 0.15 : 0.16) : 0.92 - (s.age / YEAR) * 0.26;
      c.fillStyle = `rgba(${on},${a})`; c.beginPath(); c.arc(px, y, s.gone ? r * 0.86 : r, 0, 7); c.fill();
    }
    if (s.pin) { c.fillStyle = `rgb(${gold})`; c.beginPath(); c.arc(px, baseY - s.h * pitch - r * 1.6, r * 1.9, 0, 7); c.fill(); }
  }
  if (keep < YEAR) { // the edge, marked on the row it applies to
    const ex = (1 - keep / YEAR) * W; c.fillStyle = `rgba(${on},.4)`;
    for (let y = 2; y < H; y += 6) c.fillRect(Math.round(ex), y, 1, 3);
    c.font = '400 12.5px Inter, sans-serif'; c.fillStyle = `rgba(${on},.62)`; c.textBaseline = 'top'; c.textAlign = 'right';
    c.fillText(`${keep} days`, ex - 6, 1);
  }
}

/* ── Teams: the sum is the only thing that moves. ── */
let people = 5; let prevPeople = 0;
const FREE_SEATS = 3; const SEAT = 10;
function seatCanvas(i) { const c = document.createElement('canvas'); c.setAttribute('aria-hidden', 'true'); paintBadge(c, 'own', { size: 48, number: i * 11 + 2, pitch: 1.7 }); if (i >= prevPeople) c.classList.add('seat-in'); return c; }
function renderSeats() {
  const row = $('[data-seat-row]'); row.innerHTML = '';
  const group = (from, to, label) => { const g = document.createElement('div'); g.className = 'bracket'; const p = document.createElement('div'); p.className = 'bracket__ppl'; for (let i = from; i < to; i++) p.append(seatCanvas(i)); g.append(p); const l = document.createElement('div'); l.className = 'bracket__label'; l.textContent = label; g.append(l); row.append(g); };
  group(0, Math.min(people, FREE_SEATS), 'Free');
  if (people > FREE_SEATS) group(FREE_SEATS, people, '$10 each');
  const paid = Math.max(0, people - FREE_SEATS);
  $('[data-seat-count]').textContent = `${people} ${people === 1 ? 'person' : 'people'}`;
  $('[data-seat-bill]').textContent = `$${paid * SEAT}`;
  $('[data-seat-note]').textContent = paid ? `a month for ${paid} paid ${paid === 1 ? 'seat' : 'seats'}` : 'a month, every feature included';
  $('[data-seat-less]').disabled = people <= 1; $('[data-seat-more]').disabled = people >= 12;
  prevPeople = people;
}
$('[data-seat-less]').innerHTML = ICON.minus; $('[data-seat-more]').innerHTML = ICON.plus;
$('[data-seat-less]').addEventListener('click', () => { people = Math.max(1, people - 1); renderSeats(); });
$('[data-seat-more]').addEventListener('click', () => { people = Math.min(12, people + 1); renderSeats(); });

/* ── Paint ── */
const phone = matchMedia('(max-width: 620px)');
const paintMarks = () => {
  const cloud = phone.matches ? 56 : 72;
  $$('canvas.cc__mark').forEach((c) => paintPlanMark(c, c.dataset.plan, { size: cloud }));
  $$('canvas.mate__mark[data-plan]').forEach((c) => paintPlanMark(c, c.dataset.plan, { size: 64 }));
  $$('canvas[data-badge-mark]').forEach((c) => paintBadge(c, 'smile', { size: 64, lit: 0.2 }));
};
const paintRibbons = () => $$('canvas[data-ribbon]').forEach(paintRibbon);
world.onRepaint(paintMarks); world.onRepaint(paintRibbons); world.onRepaint(() => { prevPeople = people; renderSeats(); });
phone.addEventListener('change', paintMarks);
renderSeats();
armAlphaControls();
mountPlanetStage($('[data-stage]'));
document.fonts?.ready.then(paintRibbons);
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { paintRibbons(); world.setQuiet(); }, 150); });
