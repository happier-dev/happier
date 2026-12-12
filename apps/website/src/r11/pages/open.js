import { substitute } from '../../i18n/rich';
// /open: how Happier stays free. Words from the R20 copy deck (owner 2026-12-04: free and accessible to everyone, and
// honest that building it costs money); the money rules are the 0.2 site's (components/MoneySheet.tsx in the 0.2 tree).
// The money sheet reads finances.json from stats.happier.dev with the same whole-document check; until an approved month
// is published the section is its plan-06 empty state with no figure (owner 2026-11-30: no numbers); the limit log is
// data/limitChanges.ts. The supporter planet is the shared one from /supporters (engines/supporter-planet.js).
import { boot, $, $$, q, stateBar, mountPlanetStage, avatar } from '../engines/support-shim.js';
import { paintCoverMark, prep } from '../engines/badge-art.js';
import { mountSupporterPlanet } from '../engines/supporter-planet.js';
import { segmentWords } from '../../i18n/segmentWords';
import { isDark, reduced } from '../engines/lab-shim.js';
import { escapeHtml as esc, fetchPublicStat, parseSupporters } from '../engines/publicWalls.ts';

const copy = JSON.parse(document.getElementById('main').dataset.pageCopy);
const locale = document.documentElement.lang;
const number = new Intl.NumberFormat(locale);
const percent = new Intl.NumberFormat(locale, { style: 'percent' });
const plurals = new Intl.PluralRules(locale);
const world = boot();
const purchasesLive = q.get('purchases') !== 'off';

/* The actions are in the page as they are with purchases open; before purchases (?purchases=off) the paid ones leave. */
if (!purchasesLive) $$('[data-purchase]').forEach((el) => el.remove());

/* ── The money: finances.json v1, whole or not at all (the 0.2 MoneySheet rules, unchanged) ── */
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isCount = (v) => isNum(v) && v >= 0 && Number.isInteger(v);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;
function parseMonth(raw) {
  if (!isObj(raw) || typeof raw.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw.month)) return null;
  const { costs, earnedUsd, people } = raw;
  if (!isObj(costs) || !isObj(earnedUsd)) return null;
  if (![costs.ai, costs.servers, costs.marketing, costs.software].every(isNum)) return null;
  if (!isNum(raw.costsTotal) || !isNum(raw.incomeReceived) || !isNum(earnedUsd.hosted) || !isNum(earnedUsd.supporter)) return null;
  let ppl = null;
  if (people !== null) {
    if (!isObj(people) || ![people.plus, people.teamSeats, people.supportersRecurring, people.supportersOneTime].every(isCount)) return null;
    ppl = { plus: people.plus, teamSeats: people.teamSeats, supporters: people.supportersRecurring + people.supportersOneTime };
  }
  return { month: raw.month, costs: { ai: costs.ai, servers: costs.servers }, costsTotal: raw.costsTotal, incomeReceived: raw.incomeReceived, earned: earnedUsd.hosted + earnedUsd.supporter, people: ppl };
}
function parseGoal(raw) {
  if (!isObj(raw) || !['servers', 'ai', 'everything'].includes(raw.id)) return null;
  if (!isNum(raw.coveredPercent) || raw.coveredPercent < 0 || raw.coveredPercent > 100) return null;
  if (raw.plusMembersToCover !== null && !isCount(raw.plusMembersToCover)) return null;
  return { id: raw.id, coveredPercent: raw.coveredPercent, plusMembersToCover: raw.plusMembersToCover };
}
function parseFinances(raw) {
  if (!isObj(raw) || raw.schemaVersion !== 1) return null;
  if (!isText(raw.asOf) || !/^\d{4}-\d{2}-\d{2}$/.test(raw.asOf)) return null;
  if (!isText(raw.currency) || !/^[A-Z]{3}$/.test(raw.currency) || !isText(raw.scope)) return null;
  if (!Array.isArray(raw.months) || raw.months.length === 0 || !Array.isArray(raw.goals)) return null;
  const months = raw.months.map(parseMonth); const goals = raw.goals.map(parseGoal);
  if (months.some((m) => m === null) || goals.some((g) => g === null)) return null;
  for (let i = 1; i < months.length; i += 1) if (months[i - 1].month >= months[i].month) return null;
  let fx = null;
  if (raw.fx !== null && raw.fx !== undefined) {
    if (!isObj(raw.fx) || !isText(raw.fx.source)) return null;
    fx = { source: raw.fx.source, sourceUrl: typeof raw.fx.sourceUrl === 'string' && raw.fx.sourceUrl.startsWith('https://') ? raw.fx.sourceUrl : null };
  }
  return { asOf: raw.asOf, currency: raw.currency, scope: raw.scope.trim(), fx, months, goals };
}

const COLUMNS = 12;
const monthDate = (m) => new Date(`${m}-01T00:00:00Z`);
const monthFmt = {
  short: new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }),
  long: new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }),
};
const dayLongFmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const moneyFmts = new Map();
const currencyNames = new Map();
const monthName = (m, month) => (monthFmt[month] ?? new Intl.DateTimeFormat(locale, { month, timeZone: 'UTC' })).format(monthDate(m));
const dayLong = (d) => dayLongFmt.format(new Date(`${d}T00:00:00Z`));
const nextMonth = (m) => { const d = monthDate(m); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
const money = (v, cur) => {
  let fmt = moneyFmts.get(cur);
  if (!fmt) { fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: cur, maximumFractionDigits: 0 }); moneyFmts.set(cur, fmt); }
  return fmt.format(v);
};
const currencyName = (cur) => {
  let name = currencyNames.get(cur);
  if (!name) {
    name = new Intl.NumberFormat(locale, { style: 'currency', currency: cur, currencyDisplay: 'name' }).formatToParts(2).find((p) => p.type === 'currency')?.value ?? cur;
    currencyNames.set(cur, name);
  }
  return name;
};
const pos = (v) => Math.max(0, v);
const GOAL_NAME = { servers: copy.servers, ai: copy.aiTools, everything: copy.everything };

let finances = null;
let chart = null; // { shown, future, scale } while figures are on the page

/* Only an approved, whole finances.json puts figures in the section; the hero names the numbers only then. */
function renderMoney() {
  const host = $('[data-money]'); const line = $('[data-money-line]');
  if (!finances) return;
  $('[data-hero-lede]').textContent = `${copy.everyPartOfHappierIs} ${copy.publishMonthly}`;
  const F = finances; const cur = F.currency;
  line.textContent = substitute(copy.financeScope, { date: dayLong(F.asOf), currency: currencyName(cur), scope: F.scope, lead: copy.financeLead });
  const shown = F.months.slice(-COLUMNS); const future = [];
  for (let cursor = shown[shown.length - 1].month; shown.length + future.length < COLUMNS;) { cursor = nextMonth(cursor); future.push(cursor); }
  const scale = Math.max(1, ...shown.map((m) => Math.max(m.costsTotal, pos(m.costs.ai) + pos(m.costs.servers), m.incomeReceived))) * 1.08;
  chart = { shown, future, scale };
  const last = shown[shown.length - 1];
  const everything = F.goals.find((g) => g.id === 'everything');
  const srvN = F.goals.find((g) => g.id === 'servers')?.plusMembersToCover ?? null; const allN = everything?.plusMembersToCover ?? null;
  const note = srvN !== null && allN !== null ? substitute(copy.covered, { servers: number.format(srvN), all: number.format(allN) }) : srvN !== null ? substitute(copy.serversCovered, { servers: number.format(srvN) }) : '';
  const p = last.people;
  const people = p ? [substitute(copy.contributions, { count: number.format(p.supporters) }), `${number.format(p.plus)} Plus`, substitute(copy.teamSeats, { count: number.format(p.teamSeats) })].join(' · ') : '';
  const fxSource = F.fx?.sourceUrl
    ? `<a class="ul" href="${esc(F.fx.sourceUrl)}" rel="noopener">${esc(F.fx.source)}</a>`
    : esc(F.fx?.source ?? '');
  const fx = F.fx ? `<p class="fx">${substitute(esc(copy.currencyConversion), { currency: esc(currencyName(cur)), source: fxSource })}</p>` : '';
  const rows = shown.map((m) => `<tr><th scope="row">${monthName(m.month, 'long')}</th><td>${money(m.costs.servers, cur)}</td><td>${money(m.costs.ai, cur)}</td><td>${money(m.costsTotal, cur)}</td><td>${money(m.incomeReceived, cur)}</td></tr>`).join('');
  host.innerHTML = `<div class="msheet sheet">
    <section class="mcell mcell--gauge"><div class="wh"><b>${esc(copy.estimatedCoverage)}</b><span>${esc(copy.incomePaysServers)}</span></div>
      <div class="gauge"><canvas data-cover="${(everything?.coveredPercent ?? 0) / 100}" data-size="148" aria-hidden="true"></canvas>
        <div class="lim">${F.goals.map((g) => `<div><span>${esc(GOAL_NAME[g.id])}</span><span class="track" role="meter" aria-label="${esc(GOAL_NAME[g.id])}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(g.coveredPercent)}"><b style="--v:${g.coveredPercent}%"></b></span><span class="pc">${percent.format(g.coveredPercent / 100)}</span></div>`).join('')}</div>
      </div>${note ? `<p class="lim-note">${esc(note)}</p>` : ''}</section>
    <section class="mcell mcell--paid"><div class="wh"><b>${esc(copy.providerEarnings)}</b><span>${monthName(last.month, 'long')}</span></div>
      <div class="big">${money(last.earned, cur)}<small>${esc(copy.estimated)}</small></div>
      ${people ? `<p class="lim-note">${esc(people)}</p>` : ''}</section>
    <section class="mcell mcell--full"><div class="wh"><b>${esc(copy.operatingCosts)}</b><span>${esc(copy.monthly)}${shown.length < COLUMNS ? ' · ' + esc(copy.monthsAhead) : ''}</span></div>
      <div class="chart" data-chart role="img" aria-label="${esc(substitute(copy.chartLabel, { months: number.format(shown.length), currency: currencyName(cur) }))}">${[...shown, ...future].map(() => '<canvas></canvas>').join('')}</div>
      <div class="xl" aria-hidden="true">${[...shown.map((m) => m.month), ...future].map((m) => `<span>${monthName(m, 'short')}</span>`).join('')}</div>
      <div class="lg"><span><i style="--c:var(--azure)"></i>${esc(copy.servers)}</span><span><i style="--c:var(--fg-3)"></i>${esc(copy.aiToolsBuild)}</span><span><i style="--c:var(--fg-4)"></i>${esc(copy.everythingElse)}</span><span><i style="--c:var(--gold)"></i>${esc(copy.paidToScale)}</span></div>
      ${fx}
      <div class="sr"><table><caption>${esc(copy.operatingCosts)}</caption><thead><tr><th scope="col">${esc(copy.month)}</th><th scope="col">${esc(copy.servers)}</th><th scope="col">${esc(copy.aiToolsBuild)}</th><th scope="col">${esc(copy.totalCosts)}</th><th scope="col">${esc(copy.income)}</th></tr></thead><tbody>${rows}</tbody></table></div></section>
  </div>`;
  paintChart(); paintCover();
}
/* stats.happier.dev has no finances.json until the first month is approved, and asking for a missing file puts a failed
   request in every visitor's console. So the page asks only once a month is published: set FINANCES_PUBLISHED with that
   first publication. The file is still checked whole; a missing or malformed one keeps the section out. */
const FINANCES_PUBLISHED = false;
if (FINANCES_PUBLISHED) fetchPublicStat('finances.json', parseFinances).then((file) => { if (!file) return; finances = file; renderMoney(); });

/* ── Supporters: the /supporters planet, one dot per supporter number. The caption carries the live count; with no
   readable file the planet stays unlit and the caption says what a supporter gets. ── */
const canHover = matchMedia('(hover: hover)').matches;
const planetCaption = (file) => {
  if (!file.read) return copy.planetUnknown;
  if (file.total === 0) return copy.planetEmpty;
  return [
    substitute(plurals.select(file.total) === 'one' ? copy.planetOne : copy.planetOther, { count: number.format(file.total) }),
    canHover ? copy.planetHover : '',
  ].filter(Boolean).join(' ');
};
const planet = mountSupporterPlanet($('#supporters [data-supporter-planet]'), { caption: planetCaption, supporterLabel: (value) => substitute(copy.supporterNumber, { number: number.format(value) }) });
fetchPublicStat('supporters.json', parseSupporters).then((file) => planet.show(file ? { ...file, read: true } : { total: 0, entries: [], read: false }));

/* Published months: costs stacked true to scale, income as a gold rule at its height. Months ahead: a dotted column with
   no height of its own, so nothing reads as a value. */
function paintChart() {
  if (!chart) return;
  const dark = isDark(); const css = getComputedStyle(document.documentElement);
  const col = (name) => css.getPropertyValue(name).trim() || (dark ? '#888' : '#666');
  $$('[data-chart] canvas').forEach((cv, i) => {
    const W = cv.clientWidth, H = cv.clientHeight; if (!W) return; const c = prep(cv, W, H, { css: false });
    const m = chart.shown[i];
    if (!m) {
      const p = W < 40 ? 3.5 : 4.5; const nx = Math.floor(W / p);
      const stepX = W / nx;
      for (let j = 0; j * p < H; j++) {
        const f = j * p / H; const a = 0.34 * (1 - f) * (1 - f);
        const cy = H - j * p - 5;
        let hasDot = false;
        c.beginPath();
        for (let k = (j & 1); k < nx; k += 2) {
          const cx = (k + 0.5) * stepX;
          c.moveTo(cx + 0.95, cy);
          c.arc(cx, cy, 0.95, 0, 7);
          hasDot = true;
        }
        if (hasDot) {
          c.fillStyle = dark ? `rgba(242,239,233,${a})` : `rgba(25,23,20,${a})`;
          c.fill();
        }
      }
      return;
    }
    const h = (v) => (pos(v) / chart.scale) * H; let y = H;
    for (const [v, name] of [[m.costs.servers, '--azure'], [m.costs.ai, '--fg-3'], [m.costsTotal - pos(m.costs.ai) - pos(m.costs.servers), '--fg-4']]) {
      const bh = h(v); if (bh <= 0) continue; c.fillStyle = col(name); c.fillRect(0, y - bh, W, bh); y -= bh;
    }
    if (m.incomeReceived > 0) { c.fillStyle = col('--gold'); c.fillRect(0, H - Math.max(2, h(m.incomeReceived)), W, 2); }
  });
}
function paintCover() { $$('canvas[data-cover]').forEach((c) => paintCoverMark(c, +c.dataset.cover, { size: +c.dataset.size })); }
paintCover();

/* ── The manifesto: light moves across the words with reading position ── */
const litEls = $$('[data-lit]');
function armLit() {
  if (reduced() || q.get('lit') === 'off') return;
  const words = [];
  litEls.forEach((p) => { p.innerHTML = segmentWords(p.textContent).map(({ text, joiner }) => `<span class="w">${esc(text)}</span>${joiner}`).join(''); words.push(...$$('.w', p)); });
  const host = $('.manifesto'); if (!host) return; let raf = 0, onscreen = true; const N = words.length; const prev = new Float32Array(N).fill(-1);
  const update = () => {
    raf = 0; const r = host.getBoundingClientRect(); const vh = innerHeight;
    const p = (vh * 0.82 - r.top) / (r.height + vh * 0.2); const front = p * (N + 10);
    for (let i = 0; i < N; i++) {
      const a = Math.min(1, Math.max(0, (front - i) / 10)); if (a === prev[i]) continue; prev[i] = a;
      const s = words[i].style; s.setProperty('--w', a.toFixed(3)); s.setProperty('--g', (4 * a * (1 - a)).toFixed(3));
    }
  };
  const queueUpdate = () => { if (!onscreen || raf) return; raf = requestAnimationFrame(update); };
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => {
      const was = onscreen;
      onscreen = e.isIntersecting;
      if (onscreen) queueUpdate();
      else if (was) { if (raf) { cancelAnimationFrame(raf); raf = 0; } update(); }
    }, { rootMargin: '200px 0px' }).observe(host);
  }
  addEventListener('scroll', queueUpdate, { passive: true });
  addEventListener('resize', queueUpdate, { passive: true });
  update();
}
armLit();

/* ── World ── */
const copyEl = $('.oframe__copy');
const heroGeo = (W, H) => { const narrow = W < 700; const R = Math.max(W * (narrow ? 1.1 : 0.62), H * 0.9); const limb = Math.max(copyEl.offsetHeight + (narrow ? 56 : 84), H * 0.6); return { cx: W / 2, cy: limb + R, R }; };
mountPlanetStage($('[data-hero-stage]'), { geo: heroGeo, surface: [2.5, 2.4, 0.25], atmosphere: 0.62 });
mountPlanetStage($('[data-stage]'));
$('[data-sig]').innerHTML = avatar(44, 'LB', false, 'linear-gradient(135deg,#ffb14a,#cc4058 60%,#2856c4)');
world.onRepaint(paintChart); world.onRepaint(paintCover); world.onRepaint(() => planet.repaint());
stateBar([{ key: 'purchases', options: [['on', 'Purchases live'], ['off', 'Before purchases']] }]);
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { paintChart(); planet.resize(); world.setQuiet(); }, 150); });
