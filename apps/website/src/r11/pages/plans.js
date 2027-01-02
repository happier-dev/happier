import { substitute } from '../../i18n/rich';
// Round 11 · /plans. The markup, with every plan name, limit and price, is written at prerender from the Happier Cloud
// catalog (pages/html/plans.ts via data/cloudPlans.ts). This script only paints and moves: plan marks, the history ribbon,
// the team sum and "Compare every limit". It reads the numbers it needs from data attributes, never from its own copy.
import { boot, $, $$, ICON, mountPlanetStage } from '../engines/support-shim.js';
import { paintBadge, paintPlanMark, prep, rand } from '../engines/badge-art.js';
import { isDark } from '../engines/lab-shim.js';
import { mountAlphaBar, wireR11Chrome, armAlphaControls } from '../engines/alpha-shim.js';
import { mountSupporterCheckout } from '../engines/supporterCheckout';

const copy = JSON.parse(document.getElementById('main').dataset.pageCopy);
const locale = document.documentElement.lang;
const number = new Intl.NumberFormat(locale);
const plurals = new Intl.PluralRules(locale);
const world = boot({ current: 'plans' });
wireR11Chrome();
mountAlphaBar();
const supporterCheckout = $('[data-supporter-checkout]');
if (supporterCheckout) mountSupporterCheckout(supporterCheckout);

/* ── The beach and the cards (scenes/plans): in the page already, these make them move. ── */
const SCENES = { beach: () => import('../scenes/plans/beach.js'), keep: () => import('../scenes/plans/keep.js') };
if ('IntersectionObserver' in window) $$('[data-plans-scene]').forEach((host) => { void SCENES[host.dataset.plansScene]().then((m) => m.mount(host)); });

/* ── Compare every limit: the extra rows open on every column at once, as in the app. Nothing opens on arrival. ── */
const sheet = $('[data-plansheet]'); const cmp = $('[data-compare]');
cmp?.addEventListener('click', () => {
  const open = cmp.getAttribute('aria-expanded') !== 'true';
  cmp.setAttribute('aria-expanded', String(open)); sheet.classList.toggle('is-all', open);
  $('[data-compare-label]').textContent = open ? copy.hideComparison : copy.compareEveryLimit;
});

/* ── The ribbon: one made-up year of sessions, the same one on all three rows. Heights are message counts on a log scale. ── */
const YEAR = 365;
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
  const c = prep(cv, W, H, { css: false }); const keep = Number(cv.dataset.keep) || YEAR; const dark = isDark();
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
    c.fillText(cv.dataset.retentionLabel, ex - 6, 1);
  }
}

/* ── Teams: the stepper counts active owners, admins and members who use seats. ── */
const seats = $('[data-seats]');
if (seats) {
  const SEATS = seats.dataset;
  const FREE_SEATS = Number(SEATS.freeMembers); const SEAT_MINOR = Number(SEATS.seatPriceMinor);
  const GUESTS_PER_SEAT = Number(SEATS.guestsPerSeat);
  const usd = (minor) => new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: SEATS.currency,
    minimumFractionDigits: minor % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(minor / 100);
  let people = FREE_SEATS + 2; let prevPeople = 0;
  function seatCanvas(i) { const c = document.createElement('canvas'); c.setAttribute('aria-hidden', 'true'); paintBadge(c, 'own', { size: 48, number: i * 11 + 2, pitch: 1.7 }); if (i >= prevPeople) c.classList.add('seat-in'); return c; }
  function renderSeats() {
    const row = $('[data-seat-row]'); row.innerHTML = '';
    const group = (from, to, label) => { const g = document.createElement('div'); g.className = 'bracket'; const p = document.createElement('div'); p.className = 'bracket__ppl'; for (let i = from; i < to; i++) p.append(seatCanvas(i)); g.append(p); const l = document.createElement('div'); l.className = 'bracket__label'; l.textContent = label; g.append(l); row.append(g); };
    const paid = people > FREE_SEATS ? people : 0;
    group(0, people, paid ? SEATS.seatLabel : 'Team Free');
    $('[data-seat-count]').textContent = substitute(plurals.select(people) === 'one' ? copy.activeOne : copy.activeOther, { count: number.format(people) });
    $('[data-seat-bill]').textContent = usd(paid * SEAT_MINOR);
    const note = $('[data-seat-note]'); note.replaceChildren();
    note.textContent = paid
      ? substitute(copy.paidSeats, {
          count: number.format(paid), price: usd(SEAT_MINOR),
          guests: number.format(paid * GUESTS_PER_SEAT),
        })
      : substitute(copy.freeSeats, { count: number.format(FREE_SEATS), price: usd(people * SEAT_MINOR) });
    $('[data-seat-less]').disabled = people <= 1; $('[data-seat-more]').disabled = people >= 12;
    prevPeople = people;
  }
  $('[data-seat-less]').innerHTML = ICON.minus; $('[data-seat-more]').innerHTML = ICON.plus;
  $('[data-seat-less]').addEventListener('click', () => { people = Math.max(1, people - 1); renderSeats(); });
  $('[data-seat-more]').addEventListener('click', () => { people = Math.min(12, people + 1); renderSeats(); });
  world.onRepaint(() => { prevPeople = people; renderSeats(); });
  renderSeats();
}

/* ── Beta capacity: one uncached read, only on this page, of which paid plans still take new sign-ups. A plan that is
   full says so where its button stood; paid Team seats being full leaves Team Free open from the same button. When
   the read fails the page keeps every plan offered and the general note, and checkout still refuses a full plan. ── */
const cloud = $('[data-plans-availability]');
if (cloud) {
  fetch(cloud.dataset.plansAvailability, { cache: 'no-store', headers: { accept: 'application/json' } })
    .then((response) => (response.ok ? response.json() : null))
    .then(paintCapacity)
    .catch(() => {});
}
function paintCapacity(body) {
  const plans = Array.isArray(body?.plans) ? body.plans : null;
  // A plan without a capacity limit carries no `full` fact (PlanDefinitionV1 `full` is optional): only `true` is full.
  if (!plans || !plans.every((plan) => typeof plan?.id === 'string' && (plan.full === undefined || typeof plan.full === 'boolean'))) return;
  if (!plans.some((plan) => typeof plan.full === 'boolean') && typeof body.teams?.full !== 'boolean') return;
  const cta = (id) => $$('[data-plan-cta]').find((cell) => cell.dataset.planCta === id);
  for (const plan of plans) {
    if (plan.full !== true) continue;
    const cell = cta(plan.id); if (!cell) continue;
    const hadFocus = cell.contains(document.activeElement);
    const full = document.createElement('p'); full.className = 'cc__full'; full.textContent = copy.betaFull;
    cell.replaceChildren(full);
    if (hadFocus) {
      full.tabIndex = -1;
      full.focus({ preventScroll: true });
    }
  }
  const team = cta('team');
  if (body.teams?.full === true && team) {
    const ask = document.createElement('p'); ask.className = 'cc__ask'; ask.textContent = copy.teamBetaFull;
    team.prepend(ask);
  }
  $('[data-plans-capacity-note]')?.remove();
}

/* ── Paint ── */
const phone = matchMedia('(max-width: 620px)');
const paintMarks = () => {
  const cloud = phone.matches ? 48 : 56;
  $$('canvas.cc__mark').forEach((c) => paintPlanMark(c, c.dataset.plan, { size: cloud }));
  $$('canvas.mate__mark[data-plan]').forEach((c) => paintPlanMark(c, c.dataset.plan, { size: 64 }));
  $$('canvas[data-badge-mark]').forEach((c) => paintBadge(c, 'smile', { size: 64, lit: 0.2 }));
};
const paintRibbons = () => $$('canvas[data-ribbon]').forEach(paintRibbon);
world.onRepaint(paintMarks); world.onRepaint(paintRibbons);
phone.addEventListener('change', paintMarks);
armAlphaControls();
mountPlanetStage($('[data-stage]'));
document.fonts?.ready.then(paintRibbons);
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { paintRibbons(); world.setQuiet(); }, 150); });
