// The GitHub release export supplies the timeline and the builds between releases.
import { mountNav, mountFooter, armReveals, scramble, isDark, reduced, onTheme } from '../engines/lab-shim.js';
import { selectPromotedRelease } from '../releasePromotion.mjs';
import { createPlanetFrame, shadePlanetDot, planetLightForProgress, createPlanetDots, PLANET_PALETTES } from '../engines/planet.mjs';
import { createField } from '../engines/field.js';
import { fieldOptions, skyOptions } from '../engines/calm.js';
import { createSky } from '../engines/moods.js';
import { attachDots } from '../engines/dotfield.js';
import { SCENES, paintArt } from '../engines/art.js';
import { armCaps } from '../engines/why-caps.js';


(async () => {
mountNav('changelog');
mountFooter();

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ITEM_LIMIT = 6;
const SECTION_LIMIT = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const LINK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>';
const ARROW = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function md(src) {
  let h = esc(src);
  const codes = [];
  h = h.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return h.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
const plain = (src) => src.replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
const fmt = (iso, year = true) => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return `${MONTHS[m - 1]} ${d}${year ? `, ${y}` : ''}`; };
const ts = (iso) => Date.parse(iso.length === 10 ? iso + 'T00:00:00Z' : iso);
const DAY = 86400000;

// ── Data ────────────────────────────────────────────────────────────────────
const DATA = await (await fetch('/r11/data/changelog.json')).json();
const COMPS = DATA.components;
const NEXT = DATA.releases.find((r) => r.kind === 'upcoming');
const showAlpha = selectPromotedRelease(DATA.latest)?.channel === 'alpha';
const REL = DATA.releases.filter((r) => r.channel === 'stable' || (showAlpha && r.channel === 'alpha'));
// The story is one day: the first release is first light, the latest is full day.
const T0 = ts(REL.at(-1).date), T1 = ts(REL[0].date);
REL.forEach((r) => {
  r.t = ts(r.date);
  r.p = 0.1 + 0.72 * ((r.t - T0) / (T1 - T0));
  r._plainSummary = plain(r.summary || '');
  for (const s of r.sections) {
    for (const b of s.items) b._plain = plain(b.md);
  }
});
// Pre-parse build timestamps once and pre-bucket into release bands (O(B * log R) instead of O(R * B) Date.parse calls).
const bandBuckets = new Map();
{
  const parsedBuilds = DATA.builds.map((b) => ({ b, t: Date.parse(b.at) }));
  const firstCut = REL[0].t + DAY;
  for (let i = -1; i < REL.length; i++) bandBuckets.set(i, []);
  for (const { b, t } of parsedBuilds) {
    if (t >= firstCut) { bandBuckets.get(-1).push(b); continue; }
    let lo = 0, hi = REL.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const cut = mid + 1 < REL.length ? REL[mid + 1].t + DAY : -Infinity;
      if (t < cut) lo = mid + 1;
      else hi = mid;
    }
    const loBound = lo + 1 < REL.length ? REL[lo + 1].t + DAY : -Infinity;
    const hiBound = REL[lo].t + DAY;
    if (t >= loBound && t < hiBound) bandBuckets.get(lo).push(b);
  }
}

const state = { q: '', open: new Set() };

// ── Planets ─────────────────────────────────────────────────────────────────
const theme = () => (isDark() ? 'dark' : 'light');
const field = createField($('[data-field]'), { theme: theme(), ...fieldOptions(1) }); // ?calm=0 keeps this page's earlier strength (engines/calm.js)
const sky = createSky(document.querySelector('[data-sky-canvas]'), { theme: theme(), motion: !reduced(), ...skyOptions() }); // the r4 shell: the same quiet sky as the home page
const quietField = () => field.setQuiet($$('[data-wn-quiet], .head, .status, .timeline, .rail__now, .rail__list, .rail__search, .rail__keys, .site-foot'), { level: 0.22, feather: 44 });
const BITS = [[1, 8], [2, 16], [4, 32], [64, 128]];
/** The rail's Braille planet, lit for a release's place in the day. */
function railPlanetHTML(columns, p) {
  const rows = Math.ceil(columns / 2.2);
  const sample = { palette: PLANET_PALETTES[theme()], light: planetLightForProgress(p), reveal: 1, breath: 0.5, spin: 1.65, glow: 0.6, reach: 6, full: 0.3 };
  const W = columns, H = rows * 2.2, radius = 0.725 * (Math.min(W, H) / 2);
  let out = '';
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      let bits = 0, n = 0; const sum = [0, 0, 0];
      for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) {
        const dx = col * 2 + x, dy = row * 4 + y;
        const s = shadePlanetDot(((dx + 0.5) * 0.5 - W / 2) / radius, ((dy + 0.5) * 0.55 - H / 2) / radius, dx, dy, sample);
        if (!s.lit) continue;
        bits |= BITS[y][x]; n++; sum[0] += s.rgb[0]; sum[1] += s.rgb[1]; sum[2] += s.rgb[2];
      }
      out += bits ? `<span style="color:rgb(${sum.map((v) => Math.round(v / n))})">${String.fromCharCode(0x2800 + bits)}</span>` : ' ';
    }
    out += '\n';
  }
  return out;
}
/** The coming release is still rising out of the eclipse: the canonical frame early in its intro. */
function risingPlanetHTML(columns) {
  return createPlanetFrame({ columns, theme: theme(), seconds: 0.95 }).map((row) =>
    row.map((c) => (c ? `<span style="color:rgb(${c.rgb})">${c.ch}</span>` : ' ')).join('')).join('\n');
}
function dotPlanetSVG(p, size = 14) {
  const dots = createPlanetDots({ size, theme: theme(), light: planetLightForProgress(p) });
  return `<svg class="dotp" viewBox="0 0 ${size} ${size}" aria-hidden="true">${dots.filter((d) => d.opacity > 0)
    .map((d) => `<circle cx="${d.x.toFixed(2)}" cy="${d.y.toFixed(2)}" r="${(d.radius * 1.25).toFixed(2)}" fill="rgb(${d.rgb})" opacity="${d.opacity.toFixed(2)}"/>`).join('')}</svg>`;
}

// ── Covers: live Daybreak dots, the planet lit for the release's hour, one big fact ──────────
const hashId = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };
function coverGeometry(W, H, kind) {
  if (kind === 'slim') return { cx: W - H * 0.62, cy: H * 0.5, R: H * 0.34 };
  if (W / H < 1.25) return { cx: W * 0.7, cy: H * 0.36, R: Math.min(W, H) * 0.3 };
  if (kind === 'lead') return { cx: W * 0.74, cy: H * 0.54, R: H * 0.38 };
  if (W < 520) return { cx: W * 0.74, cy: H * 0.46, R: H * 0.34 };
  return { cx: W * 0.77, cy: H * 0.55, R: H * 0.4 };
}
// A cover's scene is its planet at this card's shape; a new shape (a breakpoint, a phone turning) gets a new scene.
function coverScene(fig) {
  const W = fig.clientWidth, H = fig.clientHeight, { cx, cy, R } = coverGeometry(W, H, fig.dataset.kind);
  const key = `cover-${fig.dataset.cover}-${Math.round((W / H) * 8)}`;
  SCENES[key] ||= { planets: [{ x: cx / W, top: (cy - R) / H, r: R / W, light: planetLightForProgress(+fig.dataset.p) }], stars: 1 };
  return key;
}
let coverArt = [];
function armCovers() {
  coverArt.forEach((c) => c.destroy());
  coverArt = $$('[data-cover]').map((fig) => attachDots(fig, { scene: coverScene(fig), seed: 1 + Math.floor(hashId(fig.dataset.cover) * 40), theme: theme(), pitch: fig.dataset.kind === 'slim' ? 3 : 4 }));
}
const fitCovers = () => $$('[data-cover]').forEach((fig) => fig.__dots?.set({ scene: coverScene(fig) }));

function coverHTML(r, kind) {
  const c = r.cover;
  if (!c) return '';
  return `<figure class="cover cover--${kind} card-surface" data-cover="${r.id}" data-kind="${kind}" data-p="${r.p.toFixed(3)}" aria-label="${esc(`${c.fact}: ${c.label}`)}">
    <span class="cover__ver" aria-hidden="true">Happier ${esc(r.version)}</span>
    <figcaption class="cover__text"><b class="cover__fact">${esc(c.fact)}</b><span class="cover__label">${esc(c.label)}</span></figcaption>
  </figure>`;
}

// ── Search ──────────────────────────────────────────────────────────────────
function queryRe() {
  const q = state.q.trim();
  return q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
}
function hi(html, re) {
  if (!re) return html;
  return html.replace(/(<[^>]+>)|([^<]+)/g, (_, tag, escaped) => {
    if (tag) return tag;
    const text = escaped.replace(/&(amp|lt|gt|quot);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"' }[name]));
    re.lastIndex = 0;
    let offset = 0, highlighted = '';
    for (const match of text.matchAll(re)) {
      highlighted += esc(text.slice(offset, match.index)) + `<mark>${esc(match[0])}</mark>`;
      offset = match.index + match[0].length;
    }
    return highlighted + esc(text.slice(offset));
  });
}
function matchesQuery(r, re) {
  const hit = (s) => { re.lastIndex = 0; return re.test(s); };
  return hit(r.title) || hit(r.version) || hit(r._plainSummary) || r.sections.some((s) => hit(s.title) || s.items.some((b) => hit(b._plain)));
}

// ── Release text ─────────────────────────────────────────────────────────────
function itemsHTML(sec, items, re) {
  let out = '', area = null;
  let areaCounts = null;
  if (sec.grouped) {
    areaCounts = new Map();
    for (const x of sec.items) areaCounts.set(x.area, (areaCounts.get(x.area) || 0) + 1);
  }
  items.forEach((b, i) => {
    if (sec.grouped && b.area !== area) {
      area = b.area;
      out += `<li class="area">${esc(area)} <span>${areaCounts.get(area) || 0}</span></li>`;
    }
    out += `<li class="${b.t === 'p' ? 'p' : b.sub ? 'sub' : ''}" style="--d:${i}">${hi(md(b.md), re)}</li>`;
  });
  return out;
}
const KIND_NOUN = { fixed: 'fixes' };
function sectionHTML(r, sec, si, re) {
  const items = re ? sec.items.filter((b) => { re.lastIndex = 0; return re.test(b._plain); }) : sec.items;
  if (re) { re.lastIndex = 0; if (!items.length && !re.test(sec.title)) return ''; }
  const li = sec.items.filter((b) => b.t === 'li').length;
  const key = `${r.id}:${si}`;
  const cap = !re && items.length > ITEM_LIMIT + 2;
  const open = state.open.has(key);
  const shown = cap ? items.slice(0, ITEM_LIMIT) : items;
  const hidden = cap ? items.slice(ITEM_LIMIT) : [];
  const label = KIND_NOUN[sec.kind] ? `Show all ${li} ${KIND_NOUN[sec.kind]}` : `Show ${hidden.length} more`;
  return `<section class="sec" aria-labelledby="${key}">
    ${r.sections.length > 1 ? `<h3 id="${key}">${hi(esc(sec.title), re)}${li > 1 ? `<span class="n">${li}</span>` : ''}</h3>` : `<h3 id="${key}" class="sr">${esc(sec.title)}</h3>`}
    <ul class="items">${itemsHTML(sec, shown, re)}</ul>
    ${cap ? `<div class="more" id="m-${key}" ${open ? '' : 'hidden'}><ul class="items">${itemsHTML(sec, hidden, re).replace(/<li class="area">[^]*?<\/li>/, (m) => (shown.at(-1)?.area === hidden[0]?.area ? '' : m))}</ul></div>
      <button type="button" class="show" aria-expanded="${open}" aria-controls="m-${key}" data-more="${key}" data-label="${esc(label)}">${CHEV}<span>${open ? 'Show less' : esc(label)}</span></button>` : ''}
  </section>`;
}
// Release media came from round 3's older screenshots, which show real session titles and paths. They are gone from
// round 4; a release shows an image again once it has one captured from the demo world.
const assetSrc = (src) => (src.startsWith('assets/') ? null : src);
const mediaHTML = (r, eager) => (r.media && assetSrc(r.media.src) ? `<figure class="e-media${r.media.h > r.media.w ? ' is-tall' : ''}"><img src="${assetSrc(r.media.src)}" alt="${esc(r.media.alt)}" loading="${eager ? 'eager' : 'lazy'}" decoding="async"></figure>` : '');
function sectionsHTML(r, re, { mediaAfterFirst = false } = {}) {
  const list = r.sections.map((s, si) => [s, si]);
  const capSecs = !re && list.length > SECTION_LIMIT + 1;
  const head = capSecs ? list.slice(0, SECTION_LIMIT) : list;
  const tail = capSecs ? list.slice(SECTION_LIMIT) : [];
  let out = head.map(([s, si], k) => sectionHTML(r, s, si, re) + (mediaAfterFirst && k === 0 && !re ? mediaHTML(r) : '')).join('');
  if (tail.length) {
    const key = `${r.id}:rest`, open = state.open.has(key);
    const names = tail.slice(0, 4).map(([s]) => esc(s.title));
    out += `<div class="rest">
      <button type="button" class="show" aria-expanded="${open}" aria-controls="m-${key}" data-more="${key}" data-label="Show ${tail.length} more sections">${CHEV}<span>${open ? 'Show less' : `Show ${tail.length} more sections`}</span></button>
      <p class="rest__peek" ${open ? 'hidden' : ''}>${names.join(', ')}${tail.length > 4 ? `, and ${tail.length - 4} more` : ''}</p>
      <div class="more" id="m-${key}" ${open ? '' : 'hidden'}>${tail.map(([s, si]) => sectionHTML(r, s, si, re)).join('')}</div>
    </div>`;
  }
  return out;
}
function metaHTML(r, lead) {
  const pill = lead ? '<span class="pill pill--latest">Latest</span>' : r.kind === 'patch' ? '<span class="pill pill--patch">Patch</span>' : '';
  const count = r.kind !== 'patch' && r.count > 1 ? `<span class="sep" aria-hidden="true">·</span><span>${r.count} changes</span>` : '';
  return `<div class="e-meta">
    <a class="e-ver" href="#${r.id}">${esc(r.version)}</a>${pill}<span class="sep" aria-hidden="true">·</span><time datetime="${r.date}">${fmt(r.date)}</time>${count}
    <button type="button" class="e-link" data-link="${r.id}" aria-label="Copy link to ${esc(r.version)}">${LINK}<span class="label">Copy link</span></button>
  </div>`;
}
const shipsHTML = (r) => (r.components.length ? `<div class="e-ships"><span>Shipped as</span>${r.components.map((c) =>
  `<a href="https://github.com/happier-dev/happier/releases/tag/${c.tag}" target="_blank" rel="noopener">${COMPS[c.c]} <i>${c.v}</i></a>`).join('')}</div>` : '');
const sourceHTML = (r) => (r.source ? `<p class="e-source"><a href="${r.source.href}" target="_blank" rel="noopener">${esc(r.source.label)} ${ARROW}</a></p>` : '');

function leadHTML(r, re) {
  if (re && !matchesQuery(r, re)) return foldedHTML(r, 0, re);
  const key = `${r.id}:all`, open = !r.count || re || state.open.has(key);
  const highlights = r.highlights && !re ? `<ul class="hl" aria-label="Highlights">${r.highlights.map((h, i) =>
    `<li style="--i:${i}" data-reveal><b>${esc(h.title)}</b><span>${md(h.md)}</span></li>`).join('')}</ul>` : '';
  return `<article class="entry entry--lead" id="${r.id}" tabindex="-1" aria-labelledby="t-${r.id}" data-i="0">
    ${coverHTML(r, 'lead')}
    ${metaHTML(r, true)}
    <h2 class="e-title" id="t-${r.id}">${hi(esc(r.title), re)}</h2>
    ${r.summary ? `<p class="e-sum">${hi(md(r.summary), re)}</p>` : ''}
    ${highlights}
    ${re ? '' : mediaHTML(r, true)}
    <div class="all">
      ${re || !r.count ? '' : `<button type="button" class="show show--all" aria-expanded="${!!open}" aria-controls="m-${key}" data-more="${key}" data-label="Read all ${r.count} changes">${CHEV}<span>${open ? 'Show less' : `Read all ${r.count} changes`}</span></button>`}
      <div class="more" id="m-${key}" ${open ? '' : 'hidden'}>
        ${shipsHTML(r)}
        <div class="e-body">${sectionsHTML(r, re)}</div>
        ${sourceHTML(r)}
      </div>
    </div>
  </article>`;
}
function foldedHTML(r, i) {
  return `<article class="entry is-folded" id="${r.id}" tabindex="-1" aria-labelledby="t-${r.id}" data-i="${i}">
    ${metaHTML(r, i === 0)}<h2 class="e-title" id="t-${r.id}">${esc(r.title)}</h2></article>`;
}
function entryHTML(r, i, re) {
  if (re && !matchesQuery(r, re)) return foldedHTML(r, i);
  const patch = r.kind === 'patch';
  return `<article class="entry${patch ? ' entry--patch' : ''}" id="${r.id}" tabindex="-1" aria-labelledby="t-${r.id}" data-i="${i}" data-reveal>
    ${re ? '' : coverHTML(r, patch ? 'slim' : 'story')}
    ${metaHTML(r, false)}
    <h2 class="e-title" id="t-${r.id}">${hi(esc(r.title), re)}</h2>
    ${r.summary ? `<p class="e-sum">${hi(md(r.summary), re)}</p>` : ''}
    ${shipsHTML(r)}
    <div class="e-body">${sectionsHTML(r, re, { mediaAfterFirst: true })}</div>
    ${sourceHTML(r)}
  </article>`;
}
function nextHTML() {
  if (!NEXT) return '';
  return `<aside class="next card-surface" aria-labelledby="next-t">
    <pre class="next__planet" aria-hidden="true" data-rising>${risingPlanetHTML(12)}</pre>
    <div class="next__text">
      <p class="next__eyebrow">Coming next <span class="mono">${esc(NEXT.version)}</span></p>
      <h2 id="next-t">${esc(NEXT.title)}</h2>
      <p>Agents, model providers, voice and source control become plugins. It reaches Preview before it ships to Stable.</p>
    </div>
    <a class="next__link" href="${NEXT.source.href}" target="_blank" rel="noopener">Upgrade notes ${ARROW}</a>
  </aside>`;
}

// ── Builds strip: the daily dev and preview builds between stable releases ────────
// After release i: builds newer than release i+1's day, up to release i's day. Before the latest: up to now.
function bandRange(i) {
  const hi2 = i < 0 ? Infinity : REL[i].t + DAY;
  const lo = i + 1 < REL.length ? REL[i + 1].t + DAY : -Infinity;
  return i < 0 ? [REL[0].t + DAY, Infinity] : [lo, hi2];
}
function bandBuilds(i) { return bandBuckets.get(i) || []; }
function bandHTML(i) {
  const list = bandBuilds(i);
  if (!list.length) return '';
  const key = `band:${i}`, open = state.open.has(key);
  const days = new Map();
  for (const b of list) { const k = b.at.slice(0, 10); if (!days.has(k)) days.set(k, []); days.get(k).push(b); }
  const first = ts(list.at(-1).at.slice(0, 10)), last = ts(list[0].at.slice(0, 10));
  const per = (last - first) / DAY + 1 > 84 ? 7 : 1;
  const cols = [];
  for (let t = first; t <= last; t += DAY * per) {
    const bucket = [];
    for (let k = 0; k < per; k++) { const d = new Date(t + k * DAY).toISOString().slice(0, 10); if (days.has(d)) bucket.push(...days.get(d)); }
    cols.push(bucket);
  }
  const spark = cols.slice(-64).map((c) => (c.length
    ? `<i>${c.slice(0, 6).map((b) => `<b class="${b.ch === 'stable' ? 's' : b.ch === 'preview' ? 'p' : ''}"></b>`).join('')}</i>`
    : '<i class="z"></i>')).join('');
  const ref = i < 0 ? `since ${REL[0].version}` : `before ${REL[i].version}`;
  const range = list[0].at.slice(0, 10) === list.at(-1).at.slice(0, 10) ? fmt(list[0].at, false) : `${fmt(list.at(-1).at, false)} to ${fmt(list[0].at, false)}`;
  return `<div class="band">
    <button type="button" class="band__head" aria-expanded="${open}" aria-controls="b-${i}" data-more="${key}">
      <span class="spark" aria-hidden="true">${spark}</span>
      <span class="band__text"><b>${list.length} build${list.length > 1 ? 's' : ''}</b> ${ref} <span class="r">${range}</span></span>
      <span class="band__chev">${CHEV}</span>
    </button>
    <div class="band__body" id="b-${i}" ${open ? '' : 'hidden'}>${open ? dayRows(i) : ''}</div>
  </div>`;
}
function dayRows(i) {
  const days = new Map();
  for (const b of bandBuilds(i)) { const k = b.at.slice(0, 10); if (!days.has(k)) days.set(k, []); days.get(k).push(b); }
  let out = '<p class="band__legend"><span class="lg lg--dev">Dev</span><span class="lg lg--preview">Preview</span><span class="lg lg--stable">Stable</span></p>', lastMonth = '';
  for (const [k, bs] of days) {
    if (k.slice(0, 7) !== lastMonth && days.size > 14) { out += `<div class="week">${MONTHS[+k.slice(5, 7) - 1]} ${k.slice(0, 4)}</div>`; lastMonth = k.slice(0, 7); }
    out += `<div class="day"><time datetime="${k}">${fmt(k, false)}</time><div class="chips">${bs.map((b) =>
      `<a class="chip" data-ch="${b.ch}" href="https://github.com/happier-dev/happier/releases/tag/${b.c}-v${b.v}" target="_blank" rel="noopener">${COMPS[b.c]} <i>${b.v}</i></a>`).join('')}</div></div>`;
  }
  return out;
}

// ── Render ──────────────────────────────────────────────────────────────────
function renderRail() {
  const items = REL.map((r) => `<li class="rail__item"><a href="#${r.id}" data-go="${r.id}">${dotPlanetSVG(r.p)}<span class="v">${esc(r.version)}</span><time>${fmt(r.date, false)}</time></a></li>`).join('');
  $('[data-rail]').innerHTML = items;
  $('[data-scrub]').innerHTML = REL.map((r) => `<li><a href="#${r.id}" data-go="${r.id}">${dotPlanetSVG(r.p)}${esc(r.version)}</a></li>`).join('');
}
function render() {
  const re = queryRe();
  let matchedRels = 0;
  const matchLead = !re || matchesQuery(REL[0], re);
  if (re && matchLead) matchedRels += 1;
  let html = matchLead ? leadHTML(REL[0], re) : foldedHTML(REL[0], 0);
  if (!re) html += nextHTML() + bandHTML(-1) + '<h2 class="earlier">Earlier releases</h2>' + bandHTML(0);
  REL.slice(1).forEach((r, k) => {
    const matched = !re || matchesQuery(r, re);
    if (re && matched) matchedRels += 1;
    html += matched ? entryHTML(r, k + 1, re) : foldedHTML(r, k + 1);
    if (!re) html += bandHTML(k + 1);
  });
  $('[data-timeline]').innerHTML = html;
  const status = $('[data-status]');
  if (re) {
    status.textContent = matchedRels ? `${matchedRels} matching release${matchedRels === 1 ? '' : 's'}` : `Nothing matches “${state.q.trim()}”. Try a feature, an Agent or a command.`;
  } else status.textContent = '';
  armReveals($('[data-timeline]'));
  armCovers();
  quietField();
  measureEntries();
  onScroll(true);
}

// ── Disclosure with a real height animation ──────────────────────────────────
function animateOpen(region, open, done) {
  if (reduced()) { region.hidden = !open; done?.(); return; }
  if (open) {
    region.hidden = false;
    const h = region.scrollHeight;
    $$(':scope > .items > li, :scope > .sec, :scope > .day', region).forEach((li, i) => { li.classList.add('in-new'); li.style.setProperty('--d', Math.min(i, 14)); });
    region.animate([{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }], { duration: Math.min(720, 280 + h * 0.25), easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }).onfinish = () => done?.();
  } else {
    const h = region.scrollHeight;
    region.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: Math.min(480, 220 + h * 0.12), easing: 'cubic-bezier(0.65, 0, 0.35, 1)' }).onfinish = () => { region.hidden = true; done?.(); };
  }
}
document.addEventListener('click', (e) => {
  const more = e.target.closest('[data-more]');
  if (more) {
    const key = more.dataset.more, open = !state.open.has(key);
    open ? state.open.add(key) : state.open.delete(key);
    const region = document.getElementById(more.getAttribute('aria-controls'));
    if (key.startsWith('band:') && open) region.innerHTML = dayRows(+key.slice(5));
    more.setAttribute('aria-expanded', open);
    if (more.classList.contains('show')) more.querySelector('span').textContent = open ? 'Show less' : more.dataset.label;
    const peek = more.parentElement.querySelector('.rest__peek');
    if (peek) peek.hidden = open;
    if (!open && more.getBoundingClientRect().top < 80) more.closest('.sec, .rest, .band, .all')?.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
    animateOpen(region, open, measureEntries);
    return;
  }
  const go = e.target.closest('[data-go]');
  if (go) { e.preventDefault(); goTo(go.dataset.go); return; }
  const link = e.target.closest('[data-link]');
  if (link) { copyLink(link); return; }
  const ver = e.target.closest('.e-ver');
  if (ver) { e.preventDefault(); goTo(ver.getAttribute('href').slice(1)); }
});
async function copyLink(btn) {
  const url = `${location.href.split('#')[0]}#${btn.dataset.link}`;
  try { await navigator.clipboard.writeText(url); } catch { /* clipboard blocked: the hash still updates below */ }
  history.replaceState(null, '', `#${btn.dataset.link}`);
  const label = btn.querySelector('.label');
  btn.setAttribute('data-done', ''); label.textContent = 'Copied';
  setTimeout(() => { btn.removeAttribute('data-done'); label.textContent = 'Copy link'; }, 1600);
}
function goTo(id, push = true) {
  const el = document.getElementById(id);
  if (!el) return;
  if (push) history.replaceState(null, '', `#${id}`);
  el.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// ── Search (rail field on wide screens, the scrubber's button on narrow ones), subscribe ──
const search = $('[data-search]');
const wide = matchMedia('(min-width: 1080px)');
let qt;
search.addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { state.q = search.value; render(); showResults(); }, 120); });
// Results start at the top of the timeline; keep the status line in view while typing.
function showResults() {
  const y = $('[data-status]').getBoundingClientRect().top + scrollY - (wide.matches ? 120 : 140);
  if (scrollY > y) scrollTo({ top: y });
}
search.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSearch(); });
function openSearch() {
  if (!wide.matches) document.body.classList.add('finding');
  search.focus();
}
function closeSearch() {
  search.value = ''; state.q = ''; render(); search.blur(); document.body.classList.remove('finding');
}
search.addEventListener('blur', () => { if (!search.value) document.body.classList.remove('finding'); });
$('[data-find]').addEventListener('click', openSearch);
const subBtn = $('[data-sub]'), subMenu = $('#sub-menu');
const setSub = (o) => { subMenu.hidden = !o; subBtn.setAttribute('aria-expanded', o); };
subBtn.addEventListener('click', () => setSub(subMenu.hidden));
document.addEventListener('click', (e) => { if (!subMenu.hidden && !e.target.closest('.sub')) setSub(false); });

// ── Keyboard: j/k between releases, / to search ─────────────────────────────────
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && !subMenu.hidden) { setSub(false); subBtn.focus(); return; }
  if (e.target.closest('input, textarea, [contenteditable]')) return;
  if (e.key === '/') { e.preventDefault(); openSearch(); return; }
  if (e.key === 'j' || e.key === 'k') goTo(REL[Math.max(0, Math.min(REL.length - 1, active + (e.key === 'j' ? 1 : -1)))].id);
});

// ── Scroll-linked rail and planet ─────────────────────────────────────────────
let tops = [], active = -1, ticking = false, shownP = -1, targetP = 1, raf = 0;
let railRect = null, railRectDirty = true, lastPlanetKey = '';
const railPlanet = $('[data-planet]');
// The field gathers around the rail's planet, in its colours, and stays out of its disc.
function syncFieldPlanet(forceRect = false) {
  if (!railPlanet.offsetParent) {
    if (lastPlanetKey !== 'none') { lastPlanetKey = 'none'; field.setPlanet(null); }
    return;
  }
  if (forceRect || railRectDirty || !railRect) {
    railRect = railPlanet.getBoundingClientRect();
    railRectDirty = false;
  }
  const r = railRect;
  const key = `${r.left.toFixed(1)},${r.top.toFixed(1)},${r.width.toFixed(1)},${targetP.toFixed(4)}`;
  if (key === lastPlanetKey) return;
  lastPlanetKey = key;
  field.setPlanet({ x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width * 0.36, light: planetLightForProgress(targetP) });
}
function paintRail(p) { if (railPlanet.offsetParent) railPlanet.innerHTML = railPlanetHTML(24, p); }
function towards(p) {
  targetP = p;
  if (reduced() || shownP < 0 || document.hidden) {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    shownP = p; paintRail(p);
    return;
  }
  if (raf) return;
  const step = () => {
    if (document.hidden) { raf = 0; shownP = targetP; paintRail(shownP); return; }
    const d = targetP - shownP;
    shownP = Math.abs(d) < 0.004 ? targetP : shownP + d * 0.14;
    paintRail(shownP);
    raf = shownP === targetP ? 0 : requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && raf) {
    cancelAnimationFrame(raf);
    raf = 0;
    shownP = targetP;
    paintRail(shownP);
  }
});
function measureEntries() { tops = $$('.entry').map((el) => el.getBoundingClientRect().top + scrollY); }
function onScroll(force) {
  if (ticking && !force) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    syncFieldPlanet();
    const line = scrollY + innerHeight * 0.32;
    let i = 0;
    for (let k = 0; k < tops.length; k++) if (tops[k] <= line) i = k;
    if (i !== active || force === true) setActive(i, active === -1);
  });
}
function setActive(i, first) {
  const changed = i !== active;
  active = i;
  const r = REL[i];
  $$('[data-go]').forEach((a) => a.setAttribute('aria-current', a.dataset.go === r.id));
  const railA = $(`[data-rail] [data-go="${r.id}"]`), list = $('.rail__list');
  if (railA && list.offsetParent) {
    $('.rail__marker').style.setProperty('--y', `${railA.offsetTop + 6}px`);
    if (railA.offsetTop < list.scrollTop + 20 || railA.offsetTop > list.scrollTop + list.clientHeight - 40) list.scrollTo({ top: railA.offsetTop - list.clientHeight / 2, behavior: 'smooth' });
  }
  const scrubA = $(`[data-scrub] [data-go="${r.id}"]`);
  if (scrubA && changed) { const ol = scrubA.closest('ol'); ol.scrollTo({ left: scrubA.offsetLeft - ol.clientWidth / 2 + scrubA.offsetWidth / 2, behavior: first ? 'auto' : 'smooth' }); }
  if (changed) {
    const verEl = $('[data-now-ver]');
    if (first) verEl.textContent = r.version; else scramble(verEl, r.version, { duration: 520 });
    $('[data-now-date]').textContent = fmt(r.date);
    towards(r.p);
  }
}
addEventListener('scroll', () => onScroll(), { passive: true });
let rz, rzRaf = 0;
addEventListener('resize', () => {
  railRectDirty = true;
  if (!rzRaf) rzRaf = requestAnimationFrame(() => { rzRaf = 0; measureEntries(); onScroll(true); });
  clearTimeout(rz);
  rz = setTimeout(() => { fitCovers(); paintRail(shownP); syncFieldPlanet(true); }, 120);
}, { passive: true });
onTheme((t) => { sky.set({ theme: t });
  field.set({ theme: t }); $$('[data-cover]').forEach((fig) => fig.__dots?.set({ theme: t }));
  paintRail(shownP); renderRail(); setActive(active, true);
  const rising = $('[data-rising]'); if (rising) rising.innerHTML = risingPlanetHTML(12);
});
new ResizeObserver(() => measureEntries()).observe($('[data-timeline]'));

// ── What's new in 0.3: real captures over the page's dot art. Set a stem here on one line when a capture lands. ──
const WN_SLOTS = { triage: null /* 'triage.hero' */, computer: null /* 'computer.hero' */ };
const WN_SLOT_COPY = { triage: ['Triage', 'Capture to come: issues from every source in one list.'], computer: ['Computer preview', 'Capture to come: a machine’s real desktop.'] };
$$('[data-wn-slot]').forEach((el) => {
  const name = el.dataset.wnSlot, stem = WN_SLOTS[name], [t, say] = WN_SLOT_COPY[name];
  el.innerHTML = stem ? `<div class="cap wn__win" data-cap="${stem}" data-alt="${t}"></div>` : `<div class="wn__slot"><b>${t}</b><span>${say}</span></div>`;
});
armCaps($('.wn'));
const wnArts = $$('[data-wn-art]'); const wnNear = new WeakSet();
const paintWn = (c) => paintArt(c, { scene: c.dataset.wnArt, theme: theme(), seed: +c.dataset.seed, pitch: innerWidth < 760 ? 4 : 5 });
const wnIO = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { wnNear.add(e.target); paintWn(e.target); wnIO.unobserve(e.target); } }), { rootMargin: '600px 0px' });
wnArts.forEach((c) => wnIO.observe(c));
const repaintWn = () => wnArts.forEach((c) => { if (wnNear.has(c)) paintWn(c); });
onTheme(repaintWn);
let wnW = innerWidth, wnRz = 0; addEventListener('resize', () => { if (innerWidth === wnW) return; wnW = innerWidth; clearTimeout(wnRz); wnRz = setTimeout(repaintWn, 160); });

// ── Boot ────────────────────────────────────────────────────────────────────
renderRail();
render();
const target = location.hash.slice(1);
if (target && /^[a-z0-9-]+$/i.test(target) && document.getElementById(target)) requestAnimationFrame(() => { measureEntries(); goTo(target, false); });

})();
