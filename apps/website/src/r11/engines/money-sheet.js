// "Where the money goes" on /open: finances.json from stats.happier.dev, whole or not at all (the 0.2 MoneySheet rules, unchanged). Its place on the page
// starts empty (`[data-money]`, `[data-money-line]`); without a readable file it stays that way. Both pages of /open use it: the English one
// (r11/data/open.js) and the one of the other languages (pages/open.js).
import { substitute } from '../../i18n/rich';
import { paintCoverMark, prep } from './badge-art.js';
import { isDark } from './lab-shim.js';
import { parseFinances } from './publicFinances.js';
import { escapeHtml as esc, fetchPublicStat } from './publicWalls.ts';
import { $, $$ } from './support-shim.js';

/** `onFigures` runs once an approved month is on the page. Returns what repaints the drawings after a theme change or a new width. */
export function mountMoneySheet({ copy, locale, onFigures }) {
  const host = $('[data-money]'), number = new Intl.NumberFormat(locale), percent = new Intl.NumberFormat(locale, { style: 'percent' });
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
  let chart = null; // { columns, scale } while figures are on the page

  /* Only an approved, whole finances.json puts figures in the section; the hero names the numbers only then. */
  function renderMoney() {
    const line = $('[data-money-line]');
    if (!finances) return;
    onFigures?.();
    const F = finances; const cur = F.currency;
    line.textContent = substitute(copy.financeScope, { date: dayLong(F.asOf), currency: currencyName(cur), scope: F.scope, lead: copy.financeLead });
    const shown = F.months.slice(-COLUMNS); const future = [];
    for (let cursor = shown[shown.length - 1].month; shown.length + future.length < COLUMNS;) { cursor = nextMonth(cursor); future.push(cursor); }
    const columns = shown.map(({ costs, costsTotal, incomeReceived }) => ({
      servers: pos(costs.servers),
      ai: pos(costs.ai),
      other: pos(costsTotal - costs.ai - costs.servers),
      incomeReceived,
    }));
    const scale = Math.max(1, ...columns.map(({ servers, ai, other, incomeReceived }) =>
      Math.max(servers + ai + other, incomeReceived))) * 1.08;
    chart = { columns, scale };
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
  /* The published page includes the money section. A missing or malformed file keeps the figures out. */
  if (host) fetchPublicStat('finances.json', parseFinances).then((file) => { if (!file) return; finances = file; renderMoney(); });

  /* Published months: costs stacked true to scale, income as a gold rule at its height. Months ahead: a dotted column with
     no height of its own, so nothing reads as a value. */
  function paintChart() {
    if (!chart) return;
    const dark = isDark(); const css = getComputedStyle(document.documentElement);
    const col = (name) => css.getPropertyValue(name).trim() || (dark ? '#888' : '#666');
    $$('[data-chart] canvas').forEach((cv, i) => {
      const W = cv.clientWidth, H = cv.clientHeight; if (!W) return; const c = prep(cv, W, H, { css: false });
      const m = chart.columns[i];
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
      const h = (v) => (v / chart.scale) * H; let y = H;
      for (const [v, name] of [[m.servers, '--azure'], [m.ai, '--fg-3'], [m.other, '--fg-4']]) {
        const bh = h(v); if (bh <= 0) continue; c.fillStyle = col(name); c.fillRect(0, y - bh, W, bh); y -= bh;
      }
      if (m.incomeReceived > 0) { c.fillStyle = col('--gold'); c.fillRect(0, H - Math.max(2, h(m.incomeReceived)), W, 2); }
    });
  }
  function paintCover() { $$('canvas[data-cover]').forEach((c) => paintCoverMark(c, +c.dataset.cover, { size: +c.dataset.size })); }
  paintCover();
  return { chart: paintChart, cover: paintCover };
}
