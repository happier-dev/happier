// /supporters and /s/<n>: one page. An entry at the top when a number is in the address, a planet the people light, the
// wall from supporters.json (plan 05's shape). The live file replaces the placeholder sample whenever it can be read and
// no ?wall= lab state is set; a name is plain text and never a link (links are kept for company sponsorships).
import { boot, $, q, ICON, stateBar, mountPlanetStage, passHtml, paintPasses, armTilt, avatar, ORBIT_ITEMS, paintOrbits } from '../engines/support-shim.js';
import { TINY, prep, disc, chip, rand } from '../engines/badge-art.js';
import { reduced } from '../engines/lab-shim.js';
import { PLANET_SAMPLER } from '../engines/planet.mjs';
import { escapeHtml as esc, fetchPublicStat, parseSupporters, supporterLineHtml, supporterRowHtml, supportersSummary } from '../engines/publicWalls.ts';

const { PLANET_PALETTES, gradient, BAYER } = PLANET_SAMPLER;
const world = boot();
const purchasesLive = q.get('purchases') !== 'off';
const wallLab = q.get('wall'); // sample | first | empty | many; set, it pins the sample and skips the live file
const wallState = wallLab ?? 'sample';
const pathN = /\/s\/(\d+)/.exec(location.pathname)?.[1];
const entryN = q.get('n') ?? pathN ?? null;
const linked = q.get('linked');
const viaDiscord = q.get('via') === 'discord';
const retry = q.get('retry') === '1';

/* ── supporters.json, as plan 05 shapes it, with shape-of-a-name placeholders and a few supporters who show no name ── */
const SHAPES = ['Your name', 'First name', 'First L.', 'handle.dev', 'Full Name', 'First name, Town', 'A forty-character name fits on this row', 'name', 'Full Name Longer', 'handle'];
function sampleFile() {
  const total = { sample: 128, first: 1, empty: 0, many: 2400 }[wallState] ?? 128;
  const R = rand(9); const entries = [];
  for (let n = 1; n <= total; n++) {
    const shown = n === 1 || n === 42 || R() < 0.62; if (!shown) continue;
    const anonymous = n !== 1 && n !== 42 && R() < 0.12;
    entries.push({ number: n, name: n === 42 ? 'Your name' : anonymous ? null : SHAPES[Math.floor(R() * SHAPES.length)], ...(n % 9 === 4 ? {} : { since: 2026 }) });
  }
  return { schemaVersion: 1, generatedAt: '', total, entries };
}
let FILE = parseSupporters(sampleFile());
let live = false;
let entry = null;
const adopt = (file) => { FILE = file; entry = entryN ? FILE.entries.find((e) => e.number === +entryN) ?? null : null; };
adopt(FILE);

/* ── The hero: the holder's entry when the address names a number, otherwise the page's own words (0.2 SUPPORTERS_PAGE,
   apps/website/src/data/plans.ts in the 0.2 tree). Purchases are open: the pack is bought in the web app's Plans & Supporter. ── */
const SUPPORTER_OFFER_URL = 'https://cloud.happier.dev/settings/plan?offer=supporter';
const supportBtn = (cls = 'solid', label = 'Support Happier', href = SUPPORTER_OFFER_URL) => (purchasesLive ? `<a class="btn btn--${cls}" href="${href}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${label}${ICON.arrow}</a>` : '<a class="btn btn--ghost" href="/plans#any-server">See the Supporter Pack</a>');
/* `?linked=` results, from GitHub (default) or Discord's Linked Roles (`via=discord`), worded as on 0.2. */
const LINKED = {
  sponsor: 'Your GitHub sponsorship has been verified and your Supporter Pack is ready.',
  supporter: 'Your GitHub account is linked for your supporter label.',
  contributor: 'Your GitHub contributor account is linked.',
  none: 'We couldn’t find a supporter or contributor on that account. You can check the linked account in Plans & Supporter in the app.',
  error: 'We couldn’t verify your GitHub sponsorship. Please try again from Plans & Supporter.',
};
const DISCORD_LINKED = {
  supporter: 'Your Supporter role is ready in Discord.',
  contributor: 'Your Contributor role is ready in Discord.',
  none: 'Link a verified GitHub account in Discord to check for the Contributor role, or open Plans & Supporter in Happier to link your Supporter account.',
  error: 'We couldn’t verify your Discord roles. Please start again from Discord or Happier.',
  retry: 'GitHub couldn’t verify your Contributor role right now. Please try again from Discord’s Linked Roles menu.',
};
const linkedLine = !(linked in LINKED) ? null
  : viaDiscord && linked !== 'sponsor'
    ? (retry && linked === 'none' ? DISCORD_LINKED.retry : DISCORD_LINKED[linked]) + (retry && linked === 'supporter' ? ` ${DISCORD_LINKED.retry}` : '')
    : LINKED[linked];
const intro = 'The Supporter Pack is a thank-you you can buy from any server, monthly or once, from $3. Every amount gets the same pack: a permanent supporter number, a pass and badge in the app, and, only if you choose, your name on this page, in the app’s credits and in the README. Nothing about Happier itself changes when you buy it; every feature is already free.';
function heroCopy() {
  const banner = linkedLine ? `<p class="linked">${esc(linkedLine)}</p>` : '';
  if (entryN && entry) {
    return `${banner}<div class="entry"><div class="tilt entry-turn" data-tilt>${passHtml({ edition: 'supporter', number: entry.number, name: entry.name ? esc(entry.name) : 'Supporter', since: entry.since ? String(entry.since) : '—', w: Math.min(300, innerWidth - 56) })}</div>
      <div class="entry__text"><h1 style="font-size:clamp(34px,3.6vw,52px)">Thank you.</h1><p class="entry__line">${supporterLineHtml(entry)}</p><p class="lede">This number is yours and it stays yours. Your dot on the planet is the one marked here.</p><div class="actions"><a class="btn btn--ghost" href="#wall">See your ${entry.name ? 'name' : 'number'} on the wall</a></div></div></div>`;
  }
  if (entryN) return `${banner}<h1 style="font-size:clamp(34px,3.6vw,52px)">Thank you for supporting Happier.</h1><p class="lede">New names can take a day to appear.</p><div class="actions"><a class="btn btn--ghost" href="#wall">See the wall</a></div>`;
  return `${banner}<h1>The people who help fund Happier</h1><p class="lede">${intro}</p><p class="lede">Read what we charge for and where the money goes on the <a class="ul" href="/open">Open page</a>.</p><div class="actions">${supportBtn('solid', 'Become a supporter', '/plans#any-server')}<a class="btn btn--ghost" href="#wall">See the wall</a></div>`;
}
function paintHero() {
  $('[data-hero-copy]').innerHTML = heroCopy();
  $('.shero').classList.toggle('shero--entry', Boolean(entryN && entry));
}

/* ── The wall planet. Each number lights one dot, in the order the smile grows: the first at the lower limb. Static art
   that any supporters.json can draw; the only state is the file. ── */
const SMILE = [0, 0.6, -0.8];
let wp = null;
function buildPlanet() {
  const cv = $('[data-wp-canvas]'); const S = cv.parentElement.clientWidth; if (!S) return;
  const r = S * 0.46; const pitch = Math.max(5, S / 92); const n = Math.ceil(r / pitch); const lat = [];
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
    const x = i * pitch, y = j * pitch; const px = x / r, py = y / r, d2 = px * px + py * py; if (d2 >= 1) continue;
    const lambert = px * SMILE[0] + py * SMILE[1] + Math.sqrt(1 - d2) * SMILE[2];
    lat.push({ x, y, order: lambert + BAYER[(j & 3) * 4 + (i & 3)] * 0.05, py });
  }
  lat.sort((a, b) => b.order - a.order);
  const names = new Map(FILE.entries.filter((e) => e.name).map((e) => [e.number, e]));
  lat.forEach((d, k) => { d.number = k + 1; d.entry = names.get(d.number) || null; const pos = clamp01(k / lat.length) * 0.96; d.rgb = gradient(PLANET_PALETTES.dark.body, pos).map((v) => v | 0); });
  wp = { cv, S, r, pitch, lat, cx: S / 2, cy: S / 2 };
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
function drawPlanet(progress = 1, hover = null, ringPhase = 0) {
  if (!wp) return; const { cv, S, r, pitch, lat, cx, cy } = wp; const c = prep(cv, S, S, { css: false });
  disc(c, cx, cy, r + pitch * 0.5, 'night');
  // night dots: everyone who could still come
  c.fillStyle = 'rgba(92,106,186,.26)'; c.beginPath();
  for (let k = FILE.total; k < lat.length; k++) { const d = lat[k]; c.moveTo(cx + d.x + pitch * 0.2, cy + d.y); c.arc(cx + d.x, cy + d.y, pitch * 0.2, 0, 7); }
  c.fill();
  const lit = Math.min(FILE.total, lat.length); const upto = Math.floor(lit * progress);
  for (let k = 0; k < upto; k++) { const d = lat[k]; c.fillStyle = `rgb(${d.rgb})`; c.beginPath(); c.arc(cx + d.x, cy + d.y, pitch * (d.entry ? 0.42 : 0.3), 0, 7); c.fill(); }
  const mark = (d, col, w) => { c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.arc(cx + d.x, cy + d.y, pitch * 1.05 + ringPhase, 0, 7); c.stroke(); };
  if (entry && progress >= 1) { const d = lat[entry.number - 1]; if (d) mark(d, 'rgba(255,233,160,.95)', 1.5); }
  if (hover) mark(hover, 'rgba(255,255,255,.9)', 1.25);
  // No one yet: the first dot waits at the limb
  if (FILE.total === 0) { const d = lat[0]; c.strokeStyle = 'rgba(255,196,84,.9)'; c.lineWidth = 1.25; c.beginPath(); c.arc(cx + d.x, cy + d.y, pitch * 0.62, 0, 7); c.stroke(); }
}
let riseDone = false;
function rise() {
  if (riseDone || reduced() || !FILE.total) { riseDone = true; drawPlanet(1); return; }
  riseDone = true; const t0 = performance.now(); const D = 1400;
  const tick = (now) => { const p = Math.min(1, (now - t0) / D); drawPlanet(1 - Math.pow(1 - p, 3)); if (p < 1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}
function armHover() {
  const cv = $('[data-wp-canvas]'); const tip = $('[data-tip]');
  const at = (e) => { const b = cv.getBoundingClientRect(); const x = e.clientX - b.left - wp.cx, y = e.clientY - b.top - wp.cy; let best = null, bd = wp.pitch * 0.9; for (let k = 0; k < Math.min(FILE.total, wp.lat.length); k++) { const d = wp.lat[k]; const q2 = Math.hypot(d.x - x, d.y - y); if (q2 < bd) { bd = q2; best = d; } } return best; };
  let cur = null;
  cv.addEventListener('pointermove', (e) => { if (!wp) return; const d = at(e); if (d === cur) return; cur = d; drawPlanet(1, d); if (d) { tip.hidden = false; tip.innerHTML = `<b>No. ${d.number}</b>${d.entry?.name ? esc(d.entry.name) : 'Name not shown'}`; const pad = 90; tip.style.left = `${Math.max(pad, Math.min(wp.S - pad, wp.cx + d.x))}px`; tip.style.top = `${wp.cy + d.y - wp.pitch * 1.4}px`; } else tip.hidden = true; });
  cv.addEventListener('pointerleave', () => { cur = null; tip.hidden = true; drawPlanet(1); });
}
const capText = () => {
  if (FILE.total === 0) return 'Every supporter lights one dot, and the first waits at the edge.';
  return `<span>Every supporter lights one dot. The lit edge widens with each person.</span>`;
};

/* ── The wall ── */
const wallTag = wallState === 'empty' ? '' : `<span class="tag"><i></i>Sample wall, placeholder names${wallState === 'many' ? ' and count' : ''}</span>`;
function renderWall() {
  const host = $('[data-wall]'); const line = $('[data-wall-line]'); const tools = $('[data-wall-tools]');
  if (FILE.total === 0) {
    line.textContent = 'Names appear here when a supporter chooses to add one. It takes a day to show.';
    tools.innerHTML = ''; host.innerHTML = `<div class="sheet w-empty"><p>No names yet. You could be number one.</p>${supportBtn()}</div>`; return;
  }
  line.textContent = supportersSummary(FILE);
  tools.innerHTML = `${live ? '' : wallTag}<label class="find"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg><span class="sr">Find a name or number</span><input type="search" placeholder="Find a name or number" data-find autocomplete="off" spellcheck="false"></label>`;
  host.innerHTML = '<div class="sheet"><div class="wallgrid" data-rows></div><div data-more></div></div>';
  const LIMIT = innerWidth < 620 ? 18 : 60; let open = false, term = '';
  const paint = () => {
    const no = term.replace(/^(?:no\.?\s*|#)/, '').replace(/^0+(?=\d)/, '');
    const list = term ? FILE.entries.filter((e) => (e.name ?? '').toLowerCase().includes(term) || String(e.number) === no) : FILE.entries;
    const rows = (open || term) ? list : list.slice(0, LIMIT);
    const me = entry?.number;
    $('[data-rows]').innerHTML = rows.map((e) => supporterRowHtml(e, { me: e.number === me, mark: TINY.smile(16) })).join('');
    $('[data-more]').innerHTML = !rows.length ? `<p class="w-none">No name or number matches that.</p>` : (!term && !open && list.length > LIMIT) ? `<div class="w-more"><button class="btn btn--ghost" type="button" data-show-all>Show all ${list.length.toLocaleString('en-US')}</button></div>` : '';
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
const PW = Math.min(270, innerWidth - 110);
$('[data-passes]').innerHTML = `<div class="tilt">${passHtml({ edition: 'supporter', number: 42, name: 'Your name', since: 'Nov 2026', w: PW })}</div><div class="tilt">${passHtml({ edition: 'plus', number: 128, name: 'Your name', since: 'Nov 2026', w: PW })}</div>`;
$('[data-close-actions]').innerHTML = `${supportBtn()}<a class="btn btn--ghost" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">${ICON.github}Star on GitHub <span class="count">2.1k</span></a>`;
$('[data-orbit-list]').innerHTML = ORBIT_ITEMS;
$('[data-center]').innerHTML = avatar(64);

/* ── Paint. The hero, the wall and the planet wait for the live file (or its failure) so a real wall never flashes the
   placeholder sample first; a lab ?wall= state paints the sample at once. ── */
function paintWall() {
  paintHero();
  renderWall();
  $('[data-wp-cap]').innerHTML = capText();
  buildPlanet(); rise();
}
armHover();
world.onRepaint(() => { if (!wp) return; riseDone ? drawPlanet(1) : rise(); });
(wallLab ? Promise.resolve(null) : fetchPublicStat('supporters.json', parseSupporters)).then((file) => {
  if (file) { live = true; adopt(file); }
  paintWall();
});
world.onRepaint(() => paintPasses());
world.onRepaint(() => paintOrbits($('[data-orbits] canvas')));
mountPlanetStage($('[data-stage]'));
armTilt();
stateBar([{ key: 'wall', hash: '', options: [['sample', 'Sample wall'], ['first', 'One supporter'], ['empty', 'Empty'], ['many', 'A fuller wall']] }, { key: 'n', options: [['', 'No entry'], ['42', '/s/42'], ['9999', '/s/9999']] }]);
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { buildPlanet(); drawPlanet(1); paintPasses(); paintOrbits($('[data-orbits] canvas')); world.setQuiet(); }, 150); });
