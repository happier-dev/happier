// /supporters and /s/<n> share the published wall and the holder’s entry.
import { boot, $, q, ICON, mountPlanetStage, armTilt, avatar, ORBIT_ITEMS, paintOrbits } from '../engines/support-shim.js';
import { TINY, chip } from '../engines/badge-art.js';
import { OPEN_PAGE_PROMISE } from '../engines/publicFinances.js';
import { mountSupporterPlanet } from '../engines/supporter-planet.js';
import { escapeHtml as esc, fetchPublicStat, parseSupporters, supporterLineHtml, supporterRowHtml, supportersSummary } from '../engines/publicWalls.ts';
// The hero's words as prerendered from the plans catalog (pages/html/supporters.ts), read once before the hero repaints.
const SUPPORTER_INTRO = document.querySelector('[data-supporter-intro]')?.innerHTML ?? '';

const world = boot();
const purchasesLive = q.get('purchases') !== 'off';
const pathN = /\/s\/(\d+)/.exec(location.pathname)?.[1];
const entryN = q.get('n') ?? pathN ?? null;
const linked = q.get('linked');
const viaDiscord = q.get('via') === 'discord';
const retry = q.get('retry') === '1';

/* ── The hero: the holder's entry when the address names a number, otherwise the page's own words (0.2 SUPPORTERS_PAGE,
   apps/website/src/data/plans.ts in the 0.2 tree). Plans owns the Supporter purchase choices. ── */
const supportBtn = (label = 'Support Happier') => purchasesLive
  ? `<a class="btn btn--solid" href="/plans#any-server">${label}${ICON.arrow}</a>`
  : '<a class="btn btn--ghost" href="/plans#any-server">See the Supporter Pack</a>';
/* `?linked=` results, from GitHub (default) or Discord's Linked Roles (`via=discord`), worded as on 0.2. */
const LINKED = {
  sponsor: 'Your GitHub sponsorship has been verified and your Supporter Pack is ready.',
  supporter: 'Your GitHub account is linked for your supporter label.',
  contributor: 'Your GitHub contributor account is linked.',
  none: 'We couldn’t find a supporter or contributor on that account. You can check the linked account in Plans & Supporter in the app.',
  error: 'We couldn’t verify your GitHub sponsorship. Please try again from Plans & Supporter.',
};
const DISCORD_LINKED = {
  supporter: 'Your Supporter account is linked.',
  contributor: 'Your Contributor role is ready in Discord.',
  none: 'Link a verified GitHub account in Discord to check for the Contributor role, or open Plans & Supporter in Happier to link your Supporter account.',
  error: 'We couldn’t verify your Discord roles. Please start again from Discord or Happier.',
  retry: 'GitHub couldn’t verify your Contributor role right now. Please try again from Discord’s Linked Roles menu.',
};
const linkedLine = !(linked in LINKED) ? null
  : viaDiscord && linked !== 'sponsor'
    ? (retry && linked === 'none' ? DISCORD_LINKED.retry : DISCORD_LINKED[linked]) + (retry && linked === 'supporter' ? ` ${DISCORD_LINKED.retry}` : '')
    : LINKED[linked];
function heroCopy(entry) {
  /* The result's tone: a linked account is good news, an unverifiable one needs the person, "none" is only information. */
  const tone = linked === 'error' || retry ? 'attention' : linked === 'none' ? 'quiet' : 'live';
  const banner = linkedLine ? `<p class="linked" data-tone="${tone}" role="status">${esc(linkedLine)}</p>` : '';
  if (entryN && entry) {
    return `${banner}<div class="entry"><div class="tilt entry-turn" data-tilt><div class="own" data-own-pass></div></div>
      <div class="entry__text"><h1 style="font-size:clamp(34px,3.6vw,52px)">Thank you.</h1><p class="entry__line">${supporterLineHtml(entry)}</p><p class="lede">This number is yours and it stays yours. Your dot is marked on the planet beside the wall.</p><div class="actions"><a class="btn btn--ghost" href="#wall">See your ${entry.name ? 'name' : 'number'} on the wall</a></div></div></div>`;
  }
  if (entryN) return `${banner}<h1 style="font-size:clamp(34px,3.6vw,52px)">Thank you for supporting Happier.</h1><p class="lede">New names can take a day to appear.</p><div class="actions"><a class="btn btn--ghost" href="#wall">See the wall</a></div>`;
  return `${banner}<h1>The people who help fund Happier</h1><p class="lede">${SUPPORTER_INTRO}</p><p class="lede">Read ${OPEN_PAGE_PROMISE} on the <a class="ul" href="/open">Open page</a>.</p><div class="actions">${supportBtn('Become a supporter')}<a class="btn btn--ghost" href="#wall">See the wall</a></div>`;
}
function paintHero(entry) {
  $('[data-hero-copy]').innerHTML = heroCopy(entry);
  $('.shero').classList.toggle('shero--entry', Boolean(entryN && entry));
  if (entryN && entry) void paintOwnPass(entry);
}
/** The holder's own pass, drawn by the app (scripts/generate-supporter-passes.mjs). Without the file the thank-you stands alone. */
async function paintOwnPass({ number, name, since }) {
  try {
    const response = await fetch('/r11/passes/own.svg'); if (!response.ok) return;
    const short = [...(name ?? 'Supporter')], shown = esc(short.length > 17 ? `${short.slice(0, 16).join('').trimEnd()}…` : short.join(''));
    const facts = { number: String(number).padStart(4, '0'), name: shown, since: esc(String(since ?? '—')) }, svg = (await response.text()).replace(/\{(number|name|since)\}/g, (_, key) => facts[key]);
    $('[data-own-pass]').innerHTML = svg.replace('<svg ', `<svg role="img" aria-label="Happier Supporter pass, number ${number}, ${shown}" `);
  } catch { /* the words are complete without the picture */ }
}

/* ── The wallet with the pass (scenes/supporters/wallet.js) ── */
document.querySelectorAll('[data-wallet]').forEach((host) => { void import('../scenes/supporters/wallet.js').then((m) => m.mount(host)); });

/* ── The wall planet: the shared supporter planet (engines/supporter-planet.js); on /s/<n> the holder's dot is marked. ── */
const planet = mountSupporterPlanet($('[data-supporter-planet]'));

/* ── The wall ── */
function renderWall(file, entry) {
  const host = $('[data-wall]'); const line = $('[data-wall-line]'); const tools = $('[data-wall-tools]');
  if (!file) {
    line.textContent = '';
    tools.innerHTML = '';
    host.innerHTML = '<div class="sheet w-empty"><p>The supporter wall is temporarily unavailable.</p></div>';
    return;
  }
  if (file.total === 0) {
    line.textContent = 'Names appear here when a supporter chooses to add one. It takes a day to show.';
    tools.innerHTML = ''; host.innerHTML = `<div class="sheet w-empty"><p>No names yet. You could be number one.</p>${supportBtn()}</div>`; return;
  }
  line.textContent = supportersSummary(file);
  tools.innerHTML = `<label class="find"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg><span class="sr">Find a name or number</span><input type="search" placeholder="Find a name or number" data-find autocomplete="off" spellcheck="false"></label>`;
  host.innerHTML = '<div class="sheet"><div class="wallgrid" data-rows></div><div data-more></div></div>';
  const LIMIT = innerWidth < 620 ? 18 : 60; let open = false, term = '';
  const paint = () => {
    const no = term.replace(/^(?:no\.?\s*|#)/, '').replace(/^0+(?=\d)/, '');
    const list = term ? file.entries.filter((e) => (e.name ?? '').toLowerCase().includes(term) || String(e.number) === no) : file.entries;
    const rows = (open || term) ? list : list.slice(0, LIMIT);
    const me = entry?.number;
    $('[data-rows]').innerHTML = rows.map((e) => supporterRowHtml(e, { me: e.number === me, mark: TINY.smile(16) })).join('');
    $('[data-more]').innerHTML = !rows.length ? `<p class="w-none">${term ? 'No name or number matches that.' : 'No supporter has added a name yet.'}</p>` : (!term && !open && list.length > LIMIT) ? `<div class="w-more"><button class="btn btn--ghost" type="button" data-show-all>Show all ${list.length.toLocaleString('en-US')}</button></div>` : '';
    $('[data-show-all]')?.addEventListener('click', () => { open = true; paint(); });
  };
  $('[data-find]').addEventListener('input', (e) => { term = e.target.value.trim().toLowerCase(); paint(); });
  paint();
}

/* ── Perks: the Supporter Pack's three perks, word for word from 0.2 (SUPPORTER_PACK.perks). ── */
$('[data-perks]').innerHTML = [
  ['A permanent supporter number', 'Yours for good, never given to anyone else. Your name can sit under it on this page.', `<span class="perk-no">No. 42</span>`],
  ['Your Supporter pass and badge in the app', 'A gold smile beside your name and a ring on your avatar. Turn it off with one switch.', `${avatar(40)}${chip(TINY.smile(18, { label: '' }), 'Supporter')}`],
  ['An optional listing on the supporters wall, in Credits and in the README', 'If you want it. In the app’s credits, on this wall and in the project’s README.', `<span class="perk-readme">happier-dev/happier · README</span>`],
].map(([t, d, a]) => `<li><h3>${t}</h3><p>${d}</p><div class="perk-art">${a}</div></li>`).join('');
$('[data-thanks-actions]').innerHTML = supportBtn();
$('[data-close-actions]').innerHTML = `${supportBtn()}<a class="btn btn--ghost" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">${ICON.github}Star on GitHub</a>`;
$('[data-orbit-list]').innerHTML = ORBIT_ITEMS;
$('[data-center]').innerHTML = avatar(64);

world.onRepaint(() => planet.repaint());
// A linking result needs nothing from the wall, unless the address also names a supporter.
if (linkedLine && !entryN) paintHero(null);
fetchPublicStat('supporters.json', parseSupporters).then((file) => {
  const entry = entryN ? file?.entries.find((row) => row.number === Number(entryN)) ?? null : null;
  if (!linkedLine || entryN) paintHero(entry);
  renderWall(file, entry);
  planet.show(file, { entry });
});
world.onRepaint(() => paintOrbits($('[data-orbits] canvas')));
mountPlanetStage($('[data-stage]'));
armTilt();
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { planet.resize(); paintOrbits($('[data-orbits] canvas')); world.setQuiet(); }, 150); });
