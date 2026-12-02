// /open: how Happier stays free. The words, promises and money rules are the 0.2 site's (apps/website/src/data/open.ts
// and components/MoneySheet.tsx in the 0.2 tree, owner wording 2026-11-27/29), with 0.3's teams truth. The money sheet
// reads the same finances.json from stats.happier.dev with the same whole-document check; until an approved month is
// published the whole section stays out of the page (owner 2026-11-30: no numbers, no block).
import { boot, $, $$, q, ICON, stateBar, mountPlanetStage, avatar } from '../engines/support-shim.js';
import { paintCoverMark, prep, TINY } from '../engines/badge-art.js';
import { isDark, reduced } from '../engines/lab-shim.js';
import { escapeHtml as esc, fetchPublicStat, latestSupportersHtml, parseSupporters, supportersSummary } from '../engines/publicWalls.ts';

const world = boot();
const purchasesLive = q.get('purchases') !== 'off';

$('[data-hero-actions]').innerHTML = `${purchasesLive ? '<a class="btn btn--solid" href="/plans#any-server">Become a supporter</a>' : ''}
  <a class="btn btn--${purchasesLive ? 'ghost' : 'solid'}" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">${ICON.github}Star on GitHub <span class="count">2.1k</span></a>
  <a class="btn btn--ghost" href="/contributors">Contributors</a>
  <a class="btn btn--ghost" href="https://docs.happier.dev/deployment/self-host-runtime">Self-host Happier</a>`;

/* ── Promises (0.2 OPEN_PROMISES; teams are live in 0.3) ── */
const PROMISES = [
  ['We never sell permission to use software.', 'Every feature is MIT-licensed and works on your own machines. When you let Happier Cloud run things for you (longer history, always-on connections and monitoring, Happier Voice, or a dedicated Home), you pay only for the infrastructure Happier operates. Every one has an equal path you can run yourself.'],
  ['No “Enterprise” edition holding features back.', 'Teams, automations, end-to-end encryption and self-hosting are all in the same MIT-licensed product. There is no open-core tier where the parts companies need wait behind a sales call.'],
  ['Self-hosting is the whole product.', 'The same code, with limits you choose and no licence key. If you run it, it’s yours.'],
  ['Happier Cloud stays free.', 'End-to-end encrypted sync between your machines and your phone, at no cost.'],
  ['Your data stays yours, with no lock-in.', 'Your code stays on your machines, your agents run on your own accounts, and the encryption keys live on your devices. Export any session as Markdown or JSON, run your own server, or move off Happier Cloud whenever you like. Export is free on every plan.'],
];
const PROMISE_ICON = ['check', 'apps', 'homes', 'cloud', 'key'];
$('[data-promises]').innerHTML = PROMISES.map(([t, b], i) => `<li data-reveal style="--i:${i}"><canvas data-dot-icon="${PROMISE_ICON[i]}" data-size="36" data-accent=".7" aria-hidden="true"></canvas><h3>${t}</h3><p>${b}</p></li>`).join('');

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
    if (people.lite !== undefined && !isCount(people.lite)) return null;
    ppl = { plus: people.plus, lite: isCount(people.lite) ? people.lite : null, teamSeats: people.teamSeats, supporters: people.supportersRecurring + people.supportersOneTime };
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
const monthName = (m, month) => monthDate(m).toLocaleDateString('en-US', { month, timeZone: 'UTC' });
const dayLong = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const nextMonth = (m) => { const d = monthDate(m); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
const money = (v, cur) => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(v);
const currencyName = (cur) => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, currencyDisplay: 'name' }).formatToParts(2).find((p) => p.type === 'currency')?.value ?? cur;
const pos = (v) => Math.max(0, v);
const GOAL_NAME = { servers: 'Servers', ai: 'AI tools', everything: 'Everything' };
const LEAD = 'Costs are what it takes to build and run Happier; income is what people chose to pay.';

let finances = null;
let chart = null; // { shown, future, scale } while figures are on the page

/* Only an approved, whole finances.json puts the section on the page; the hero names the numbers only then. */
function renderMoney() {
  const host = $('[data-money]'); const line = $('[data-money-line]');
  if (!finances) return;
  $('#money').hidden = false;
  $('[data-hero-lede]').textContent = 'Happier is MIT-licensed and never sells permission to use software. Every feature works on your own machines, and when you want Happier Cloud to run things for you, you pay only for what Happier operates. Here is how it stays that way, how it’s funded and where the money goes. I publish the numbers early each month.';
  const F = finances; const cur = F.currency;
  line.textContent = `Up to ${dayLong(F.asOf)}, in ${currencyName(cur)}. ${F.scope}${/[.!?]$/.test(F.scope) ? '' : '.'} ${LEAD}`;
  const shown = F.months.slice(-COLUMNS); const future = [];
  for (let cursor = shown[shown.length - 1].month; shown.length + future.length < COLUMNS;) { cursor = nextMonth(cursor); future.push(cursor); }
  const scale = Math.max(1, ...shown.map((m) => Math.max(m.costsTotal, pos(m.costs.ai) + pos(m.costs.servers), m.incomeReceived))) * 1.08;
  chart = { shown, future, scale };
  const last = shown[shown.length - 1];
  const everything = F.goals.find((g) => g.id === 'everything');
  const srvN = F.goals.find((g) => g.id === 'servers')?.plusMembersToCover ?? null; const allN = everything?.plusMembersToCover ?? null;
  const note = srvN !== null && allN !== null ? `Servers are covered at ${srvN} Plus members; everything at about ${allN}.` : srvN !== null ? `Servers are covered at ${srvN} Plus members.` : '';
  const p = last.people;
  const people = p ? [`${p.supporters} Supporter Pack`, ...(p.lite !== null ? [`${p.lite} Lite`] : []), `${p.plus} Plus`, `${p.teamSeats} team seats`].join(' · ') : '';
  const fx = F.fx ? `<p class="fx">Converted to ${esc(currencyName(cur))} at ${F.fx.sourceUrl ? `<a class="ul" href="${esc(F.fx.sourceUrl)}" rel="noopener">${esc(F.fx.source)}</a>` : esc(F.fx.source)}.</p>` : '';
  const rows = shown.map((m) => `<tr><th scope="row">${monthName(m.month, 'long')}</th><td>${money(m.costs.servers, cur)}</td><td>${money(m.costs.ai, cur)}</td><td>${money(m.costsTotal, cur)}</td><td>${money(m.incomeReceived, cur)}</td></tr>`).join('');
  host.innerHTML = `<div class="msheet sheet">
    <section class="mcell mcell--gauge"><div class="wh"><b>Covered this month</b><span>income pays the servers first</span></div>
      <div class="gauge"><canvas data-cover="${(everything?.coveredPercent ?? 0) / 100}" data-size="148" aria-hidden="true"></canvas>
        <div class="lim">${F.goals.map((g) => `<div><span>${GOAL_NAME[g.id]}</span><span class="track" role="meter" aria-label="${GOAL_NAME[g.id]}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(g.coveredPercent)}"><b style="--v:${g.coveredPercent}%"></b></span><span class="pc">${Math.round(g.coveredPercent)}%</span></div>`).join('')}</div>
      </div>${note ? `<p class="lim-note">${note}</p>` : ''}</section>
    <section class="mcell mcell--paid"><div class="wh"><b>Paid this month</b><span>${monthName(last.month, 'long')}</span></div>
      <div class="big">${money(last.earned, cur)}<small>earned</small></div>
      ${people ? `<p class="lim-note">Paying people: ${people}</p>` : ''}</section>
    <section class="mcell mcell--full"><div class="wh"><b>Operating and development costs</b><span>monthly${shown.length < COLUMNS ? ' · the months ahead fill in as they happen' : ''}</span></div>
      <div class="chart" data-chart role="img" aria-label="Operating and development costs, ${shown.length} months, in ${esc(currencyName(cur))}">${[...shown, ...future].map(() => '<canvas></canvas>').join('')}</div>
      <div class="xl" aria-hidden="true">${[...shown.map((m) => m.month), ...future].map((m) => `<span>${monthName(m, 'short')}</span>`).join('')}</div>
      <div class="lg"><span><i style="--c:var(--azure)"></i>Servers</span><span><i style="--c:var(--fg-3)"></i>AI tools Happier is built with</span><span><i style="--c:var(--fg-4)"></i>Everything else</span><span><i style="--c:var(--gold)"></i>What people paid, to scale</span></div>
      ${fx}
      <div class="sr"><table><caption>Operating and development costs</caption><thead><tr><th scope="col">Month</th><th scope="col">Servers</th><th scope="col">AI tools Happier is built with</th><th scope="col">Total costs</th><th scope="col">Income</th></tr></thead><tbody>${rows}</tbody></table></div></section>
  </div>`;
  paintChart(); paintCover();
}
/* Both files come from stats.happier.dev; the page waits for neither, and a missing or malformed file keeps what is shown. */
fetchPublicStat('finances.json', parseFinances).then((file) => { if (!file) return; finances = file; renderMoney(); });

/* ── Supporters: the /supporters wall's own line and the latest numbers as the in-app supporter chip. With no file, or no
   one yet, the band invites instead of showing a count. ── */
const WALL_SHOWN = 12;
$('[data-wall-actions]').innerHTML = `${purchasesLive ? '<a class="btn btn--solid" href="/plans#any-server">Become a supporter</a>' : ''}<a class="btn btn--ghost" href="/supporters">See every supporter${ICON.arrow}</a>`;
function renderWall(file) {
  const summary = file && supportersSummary(file);
  if (!summary) {
    $('[data-wall-line]').textContent = file
      ? 'No supporters yet. You could be number one.'
      : 'Every supporter gets a permanent number and, only if they choose, their name on the wall.';
    $('[data-wall]').innerHTML = '';
    return;
  }
  const more = file.total - Math.min(WALL_SHOWN, file.entries.length);
  $('[data-wall-line]').textContent = summary;
  $('[data-wall]').innerHTML = `${latestSupportersHtml(file.entries, { count: WALL_SHOWN, mark: TINY.smile(16, { label: '' }) })}${more > 0 ? `<span class="owall__more">and ${more.toLocaleString('en-US')} more</span>` : ''}`;
}
fetchPublicStat('supporters.json', parseSupporters).then(renderWall);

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
      for (let j = 0; j * p < H; j++) for (let k = 0; k < nx; k++) {
        if ((k + j) & 1) continue; const f = j * p / H; const a = 0.34 * (1 - f) * (1 - f);
        c.fillStyle = dark ? `rgba(242,239,233,${a})` : `rgba(25,23,20,${a})`;
        c.beginPath(); c.arc((k + 0.5) * (W / nx), H - j * p - 5, 0.95, 0, 7); c.fill();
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

/* ── The manifesto: light moves across the words with reading position ── */
const litEls = $$('[data-lit]');
function armLit() {
  if (reduced() || q.get('lit') === 'off') return;
  const words = [];
  litEls.forEach((p) => { p.innerHTML = p.textContent.split(/( +)/).map((w) => (w.trim() ? `<span class="w">${w}</span>` : w)).join(''); words.push(...$$('.w', p)); });
  const host = $('.manifesto'); let raf = 0; const N = words.length; const prev = new Float32Array(N).fill(-1);
  const update = () => {
    raf = 0; const r = host.getBoundingClientRect(); const vh = innerHeight;
    const p = (vh * 0.82 - r.top) / (r.height + vh * 0.2); const front = p * (N + 10);
    for (let i = 0; i < N; i++) {
      const a = Math.min(1, Math.max(0, (front - i) / 10)); if (a === prev[i]) continue; prev[i] = a;
      const s = words[i].style; s.setProperty('--w', a.toFixed(3)); s.setProperty('--g', (4 * a * (1 - a)).toFixed(3));
    }
  };
  addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(update); }, { passive: true }); addEventListener('resize', update); update();
}
armLit();

/* ── World ── */
const copyEl = $('.oframe__copy');
const heroGeo = (W, H) => { const narrow = W < 700; const R = Math.max(W * (narrow ? 1.1 : 0.62), H * 0.9); const limb = Math.max(copyEl.offsetHeight + (narrow ? 56 : 84), H * 0.6); return { cx: W / 2, cy: limb + R, R }; };
mountPlanetStage($('[data-hero-stage]'), { geo: heroGeo, surface: [2.5, 2.4, 0.25], atmosphere: 0.62 });
mountPlanetStage($('[data-stage]'));
$('[data-sig]').innerHTML = avatar(44, 'LB', false, 'linear-gradient(135deg,#ffb14a,#cc4058 60%,#2856c4)');
world.onRepaint(paintChart); world.onRepaint(paintCover);
stateBar([{ key: 'purchases', options: [['on', 'Purchases live'], ['off', 'Before purchases']] }]);
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { paintChart(); world.setQuiet(); }, 150); });
