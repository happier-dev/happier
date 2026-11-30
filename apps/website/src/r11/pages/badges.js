// The badge showcase: four directions at every real size, generated from one art module.
import { boot, $, $$, q, avatar, qrSvg, ORBIT_ITEMS, paintOrbits } from '../engines/support-shim.js';
import { paintBadge, liveBadge, TINY, paintPlanMark, chip } from '../engines/badge-art.js';

const world = boot();

const DIRS = [
  { id: 'smile', name: 'The smile', rec: true,
    thesis: 'The sun comes from under the planet, so its lit edge is the Happier smile. One night disc, one gold smile, the same for every person and every amount. On an avatar it becomes the ring: a quiet gold edge that swells at the bottom into the same smile.',
    holds: 'Reads at 16 px because it is two tones and one shape. It is ours and nobody else’s: the smile from the logo on the planet from the hero. One object from the ring to the pass, with no state and no per-person asset.',
    weak: 'A dark disc is a heavier object than a plain ring in a dense list, so it stays beside names and off every row of a long list. On one avatar the ring alone carries it.' },
  { id: 'phases', name: 'First light', hint: 'The phases idea',
    thesis: 'A planet with its light sweeping across, from the product’s own readiness grammar. Night, first light, sunrise, daybreak. The strongest system of the four: it scales from a plan chip to a full wallpaper without new drawing.',
    holds: 'Instantly a planet. Four phases read apart down to 20 px. It is the best way to draw plans, so it stays for those in the section below.',
    weak: 'As supporter tiers it ranks people, by amount (against the rulings) or by months (a dimming badge is a streak, and perks stay once earned). As one fixed phase it is a pretty ball with no reason to be that phase.' },
  { id: 'own', name: 'Your planet',
    thesis: 'Your number draws your planet: its light, bands, rings and moons are a pure function of the number, in one palette. Every planet is different and none is worth more than another. The wall becomes a sky.',
    holds: 'The proudest wall of the four, and the best shareable card. No stored art and no new data. Nobody else has number 42’s planet.',
    weak: 'At 16 to 20 px every planet is the same smudge, so a small name badge needs a second design. Under a person’s face it competes with the public profile’s own planet fallback, and rare rings would soon read as rarity.' },
  { id: 'atmosphere', name: 'Atmosphere',
    thesis: 'You are the planet. The badge is a halo of dots around your avatar, lit from the top left and fading from gold to azure, like the atmosphere around the hero planet.',
    holds: 'The most faithful to “a quiet ring on a person’s avatar”, and beautiful at 64 px and up. It adds no object, so it never crowds a name.',
    weak: 'It needs an avatar to mean anything. Under 32 px the dots merge into a generic gradient ring that looks like a story ring, and with no face inside, it is empty on a wall, a card or a Wallet pass.' },
];

/* ── One way to draw a person, per direction ──────────────────────────────── */
const personAt = (d, s) => {
  if (d === 'smile') return avatar(s);
  if (d === 'atmosphere') return `<span class="halo-av" style="width:${s}px;height:${s}px"><canvas data-badge="atmosphere" data-size="${Math.round(s * 1.5)}" data-pitch="${Math.max(1.3, s / 28)}"></canvas>${avatar(s, 'YN', false)}</span>`;
  const b = Math.round(s * (d === 'own' ? 0.5 : 0.42));
  return `<span class="halo-av" style="width:${s}px;height:${s}px">${avatar(s, 'YN', false)}<span style="position:absolute;right:${-b * 0.14}px;bottom:${-b * 0.14}px">${TINY[d](Math.min(b, 22), { label: '' })}</span></span>`;
};
const inline = (d, dark) => `<div class="tile ${dark ? 'tile--dark' : 'tile--light'}">
  <div class="nm" style="font-size:13px"><span>Your name</span>${TINY[d](16)}<small>16</small></div>
  <div class="nm" style="font-size:14px"><span>Your name</span>${TINY[d](18)}<small>18</small></div>
  <div class="nm" style="font-size:15px"><span>Your name</span>${TINY[d](20)}<small>20</small></div>
  <div class="withav" style="font-size:14px">${personAt(d, 24)}<span>On a 24 px avatar</span></div>
</div>`;

const wall = (d) => {
  if (d === 'own') return `<div class="sky-grid">${[1, 2, 3, 5, 7, 8, 11, 12, 14, 16, 19, 21, 23, 27, 31, 42].map((n) => `<canvas data-badge="own" data-size="96" data-pitch="2.1" data-number="${n}"></canvas>`).join('')}</div><p class="note">Sixteen sample numbers. Every planet is a function of its number.</p>`;
  const lead = (n) => (d === 'atmosphere' ? `<span class="halo-av" style="width:26px;height:26px"><canvas data-badge="atmosphere" data-size="40" data-pitch="1.5"></canvas><span class="av" style="width:26px;height:26px;background:transparent;color:inherit;font-size:11px;font-variant-numeric:tabular-nums">${n}</span></span>` : `<span class="no">${n}</span>`);
  const glyph = d === 'phases' ? TINY.phases(16, { label: '' }) : '';
  return `<div class="wallrows">${[[1, 'Your name'], [42, 'First name, Town'], [128, 'A forty-character name fits on this row']].map(([n, w]) => `<div class="wallrow">${lead(n)}<span class="nm"><span>${w}</span>${glyph}</span><small>since 2026</small></div>`).join('')}</div>
  <p class="note">${d === 'smile' ? 'Everyone here is a supporter, so the row carries no badge. Your own entry and the top of the page do.' : d === 'phases' ? 'A repeated badge on every row adds nothing to a page where everyone has it.' : 'The number sits inside its own small halo.'} Placeholder names.</p>`;
};

const card = (d) => {
  const art = d === 'atmosphere' ? `<canvas data-badge="atmosphere" data-size="420" data-pitch="4"></canvas>` : `<canvas data-badge="${d}" data-size="420" data-pitch="${d === 'own' ? 3.4 : 3.6}" data-number="42" data-lit=".2"></canvas>`;
  return `<div class="card">${art}<div class="card__t"><img src="/r11/assets/logotype-light.png" alt="happier" width="80" height="20"><b>No. 42</b><em>Your name</em><small>Supporter since 2026 · happier.dev/s/42</small></div></div>`;
};
const wallet = (d, paper) => `<div class="wallet ${paper ? 'wallet--paper' : 'wallet--night'}"><div class="wallet__top"><img src="/r11/assets/${paper ? 'logotype-dark' : 'logotype-light'}.png" alt="happier" width="52" height="13"><span>Supporter</span></div>
  <div class="wallet__main"><div><small>Number</small><b>42</b></div><canvas data-badge="${d}" data-size="58" data-pitch="1.5" data-number="42" data-lit=".2"></canvas></div>
  <div class="wallet__fields"><div><small>Name</small><b>Your name</b></div><div style="text-align:right"><small>Since</small><b>Nov 2026</b></div></div>
  <div class="wallet__qr">${qrSvg(42)}</div></div>`;

const chips = (d) => {
  const sup = chip(TINY[d](18, { label: '' }), 'Supporter');
  if (d === 'smile') return `<div class="chips">${sup}${chip(TINY.day(18), 'Plus')}${chip('', 'Free', 'b-chip--word')}</div><p class="note">Supporter is the only public word. The Plus chip is the same planet with more of its day lit, and only you see it. Free has no mark to earn.</p>`;
  if (d === 'phases') return `<div class="chips">${sup}${chip(`<canvas data-phase=".72" data-size="18" data-pitch="1.1"></canvas>`, 'Plus')}${chip(`<canvas data-phase=".36" data-size="18" data-pitch="1.1"></canvas>`, 'Free')}</div><p class="note">The light separates the plans clearly, and that is why it can’t be public: it says who pays more.</p>`;
  if (d === 'own') return `<div class="chips">${sup}${chip('', 'Plus', 'b-chip--word')}${chip('', 'Free', 'b-chip--word')}</div><p class="note">Plans fall back to plain words, since the planet belongs to the number. A person who has never paid has no planet.</p>`;
  return `<div class="chips">${sup}${chip('', 'Plus', 'b-chip--word')}${chip('', 'Free', 'b-chip--word')}</div><p class="note">As a chip the ring has no face inside, so it has to invent a centre dot. It reads as a radio button or a target.</p>`;
};

const dirHtml = (d, i) => `<section class="s dir" id="${d.id}" data-sky="${['ember', 'rose', 'blue', 'dawn'][i]}" aria-labelledby="d-${d.id}"><div class="page">
  <div class="dir__top">
    <canvas data-${d.rec ? 'live' : 'badge'}="${d.id}" data-size="200" data-number="42" data-lit=".2" ${d.id === 'atmosphere' ? 'data-pitch="3.4"' : ''}></canvas>
    <div data-quiet>${d.rec ? '<span class="tag tag--plain dir__tag dir__rec">Recommended</span>' : `<span class="tag tag--plain dir__tag">Direction ${'ABCD'[i]}${d.hint ? ' · ' + d.hint : ''}</span>`}
      <h2 class="h2" id="d-${d.id}">${d.name}</h2><p>${d.thesis}</p></div>
  </div>
  <div class="sizes sheet" data-reveal>
    <div class="cell c-inline"><h3>Next to a name <span>16, 18, 20 px · both themes</span></h3><div class="tiles">${inline(d.id, true)}${inline(d.id, false)}</div></div>
    <div class="cell c-profile"><h3>Profile <span>72 px</span></h3>
      <div class="profile">${personAt(d.id, 72)}<div><b>Your name</b><span class="l">${TINY[d.id](16, { label: '' })}Supporter</span><small>Supporting for 7 months</small></div></div>
      <p class="note">“Supporting for 7 months” is plan 03’s example line, after launch. Plans show the word Supporter here, never Plus.</p></div>
    <div class="cell c-wall"><h3>Supporter wall</h3>${wall(d.id)}</div>
    <div class="cell c-chip"><h3>Plan chip <span>your own page only</span></h3>${chips(d.id)}</div>
    <div class="cell c-card"><h3>Shareable card <span>deferred in plan 06</span></h3>${card(d.id)}</div>
    <div class="cell c-wallet"><h3>Wallet pass <span>after launch</span></h3>${wallet(d.id, d.id === 'smile')}<p class="note">Fixed template: one colour, a thumbnail, a QR. Never promised in what is sold.</p></div>
  </div>
  <div class="verdict"><div><h3>What holds</h3><p>${d.holds}</p></div><div><h3>What doesn’t</h3><p>${d.weak}</p></div></div>
</div></section>`;
$('[data-dirs]').innerHTML = DIRS.map(dirHtml).join('');

$('[data-phases]').innerHTML = [
  ['night', 'Night', 'Before you join', 'The blank pass: no number and no fake QR.'],
  ['free', 'First light', 'Free', 'Sessions kept 60 days after their last activity.'],
  ['lite', 'Sunrise', 'Lite', '90 days. Arrives about a month after launch.'],
  ['plus', 'Daybreak', 'Plus', 'A year after their last activity.'],
  ['selfhosted', 'Full day', 'Self-hosted', 'No limits. Only your own rules.'],
].map(([k, a, p, t]) => `<div class="phase"><canvas data-plan="${k}" data-size="104"></canvas><b>${p}</b><em>${a}</em><p>${t}</p></div>`).join('');

/* ── Paint ─────────────────────────────────────────────────────────────── */
const live = [];
const opt = (c) => ({ size: +c.dataset.size, number: c.dataset.number ? +c.dataset.number : undefined, lit: c.dataset.lit ? +c.dataset.lit : undefined, pitch: c.dataset.pitch ? +c.dataset.pitch : undefined });
function paintAll() {
  $$('canvas[data-badge]').forEach((c) => paintBadge(c, c.dataset.badge, opt(c)));
  $$('canvas[data-plan]').forEach((c) => paintPlanMark(c, c.dataset.plan, { size: +c.dataset.size, pitch: c.dataset.pitch ? +c.dataset.pitch : undefined }));
  $$('canvas[data-phase]').forEach((c) => paintBadge(c, 'phases', { size: +c.dataset.size, progress: +c.dataset.phase, pitch: +c.dataset.pitch }));
  while (live.length) live.pop().stop();
  $$('canvas[data-live]').forEach((c) => live.push(liveBadge(c, c.dataset.live, opt(c))));
}

/* The loupe: each mark rasterized at its true size, enlarged without smoothing. */
function buildLoupes() {
  const host = $('[data-loupes]');
  host.innerHTML = DIRS.map((d) => `<div class="loupe"><h3>${d.name}</h3><div class="loupe__pair">
    <div class="loupe__view" style="background:#15130f;color:#f2efe9"><canvas data-l="${d.id}" data-scale="1"></canvas><canvas data-l="${d.id}" data-scale="2"></canvas><span class="true">${TINY[d.id](16, { label: '' })} Name</span></div>
    <div class="loupe__view" style="background:#fbfaf8;color:#191714"><canvas data-l="${d.id}" data-scale="1" data-bg="#fbfaf8"></canvas><canvas data-l="${d.id}" data-scale="2" data-bg="#fbfaf8"></canvas><span class="true">${TINY[d.id](16, { label: '' })} Name</span></div>
  </div></div>`).join('');
  $$('canvas[data-l]', host).forEach((c) => {
    const k = +c.dataset.scale; const px = 16 * k; c.width = px; c.height = px;
    const markup = TINY[c.dataset.l](16, { label: '' }).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace(/width="16" height="16"/, `width="${px}" height="${px}"`);
    const img = new Image(); img.onload = () => { const x = c.getContext('2d'); x.fillStyle = c.dataset.bg || '#15130f'; x.fillRect(0, 0, px, px); x.drawImage(img, 0, 0, px, px); };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
  });
}

$('[data-orbit-list]').innerHTML = ORBIT_ITEMS;
$('[data-center]').innerHTML = avatar(64);
const orbits = () => paintOrbits($('[data-orbits] canvas'));

world.onRepaint(paintAll);
world.onRepaint(orbits);
buildLoupes();
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { orbits(); world.setQuiet(); }, 200); });
