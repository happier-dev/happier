// Happier Store: one presentation for every kind, a listing sheet, and an honest "Add to Happier".
import { COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1, HAPPIER_COMMUNITY_SOURCE_ID, communityStoreListingPageUrlV1, isWave2CommunityArtifactKindV1, readCommunityStoreListingPageSlugV1 } from '@happier-dev/protocol/registries';
import { mountNav, mountFooter, armReveals, armCopy, isDark, reduced, onTheme } from '../engines/lab-shim.js';
import { createField } from '../engines/field.js';
import { fieldOptions, skyOptions } from '../engines/calm.js';
import { createSky } from '../engines/moods.js';
import { attachDots } from '../engines/dotfield.js';
import { SCENES } from '../engines/art.js';
import { STORE_KINDS, storeKindAnchor } from '../storeKinds';
import { communityStoreItemSlug, createStoreData, isCommunityStoreItemSlug } from '../storeData.js';
import { renderCommunityListingMarkdown } from '../../../../ui/sources/components/store/catalog/communityListingMarkdown.ts';
import { ALPHA_MODE } from '../engines/alpha-shim.js';


(async () => {
mountNav('store');
mountFooter();

/* ── The living field, and the art that moves with it ───────────────────── */
const theme = () => (isDark() ? 'dark' : 'light');
const field = createField(document.querySelector('[data-field]'), { theme: theme(), ...fieldOptions(1) }); // ?calm=0 keeps this page's earlier strength (engines/calm.js)
const sky = createSky(document.querySelector('[data-sky-canvas]'), { theme: theme(), motion: !reduced(), ...skyOptions() }); // the r4 shell: the same quiet sky as the home page
const QUIET = '[data-hero-text], .finder, .sec__head, .feature__body, .jobs, .rows, .quiet, .empty, .results__count, .src, .more, .snapshot, .lp__crumb, .lp__main, .lp__body, .lp__related > h2, .lp__related > p, .site-foot';
const quietField = () => field.setQuiet(document.querySelectorAll(QUIET), { level: 0.3, feather: 44 });
const seedOf = (s) => { let h = 7; for (const c of String(s)) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0; return 1 + (h % 40); };
let featureArt = null, stageArt = null;
SCENES.listing = { planets: [{ x: 0.5, top: 0.7, r: 0.36, light: [0.1, -0.95, 0.3] }], stars: 0.9 }; // a low horizon, so the mark keeps the sky
onTheme((t) => { sky.set({ theme: t }); field.set({ theme: t }); featureArt?.set({ theme: t }); stageArt?.set({ theme: t }); });

/* ── Kinds: the product's, in the app's order (storeKinds.ts, shared with the header's Store menu) ── */
const KINDS = STORE_KINDS;
const KIND = Object.fromEntries(KINDS.map((k) => [k.id, k]));
const SHELF = 8; // rows shown per kind on Discover (two full columns of four)

/* ── Small helpers ──────────────────────────────────────────────────────── */
const $ = (s, r = document) => r.querySelector(s);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);
const seg = 'Segmenter' in Intl ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
const firstGrapheme = (s) => { const t = String(s || '?').trim(); return seg ? (seg.segment(t)[Symbol.iterator]().next().value?.segment ?? '?').toUpperCase() : t[0].toUpperCase(); };
const fmtDate = (d) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null);
const norm = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
const shortUrl = (u) => u.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '');
const fmtN = (n) => Number(n).toLocaleString('en');
const plural = (n, one, many) => `${fmtN(n)} ${n === 1 ? one : many}`;

const ICON = {
  chev: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7 10 17l-5-5"/></svg>',
  arrow: '<svg class="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  out: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>',
  left: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>',
  right: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  done: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.2 12.2 2.6 2.6 5-5.4"/></svg>',
  need: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4.5M12 15.8v.2"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};
// "Add to Happier" hands the listing to the 0.3 app, so it waits for the alpha (ALPHA_MODE, the site's one launch switch):
// until then the same place offers the way in, Join 0.3 Alpha.
const listingRefreshFailure = 'The Store didn’t answer. Try again in a moment.';
const addAction = (slug) => ALPHA_MODE
  ? `<button class="btn btn--solid" type="button" data-open-waitlist="store-add">Join 0.3 Alpha</button>`
  : `<button class="btn btn--solid" type="button" data-add-slug="${esc(slug)}">Add to Happier ${ICON.arrow}</button>
     <span class="src" role="status"></span>`;
function engagementActions(it) {
  if (ALPHA_MODE || !it.reportItemId) return '';
  const button = (action, label) => `<button class="btn btn--ghost" type="button" data-add-slug="${esc(it.slug)}" data-engagement="${action}">${label}</button><span class="src" role="status"></span>`;
  return button('like', 'Like') + (it.publisher?.accountId ? button('follow', 'Follow creator') : '');
}
const GLYPH = {
  stGauge: '<path d="M4.5 16a8 8 0 1 1 15 0"/><path d="m12 13 3.5-4"/><circle cx="12" cy="13.5" r="1.2"/>',
  fcGlobe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5s1.2-6.1 3.8-8.5Z"/>',
  stAgent: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="m7.5 10 2.5 2-2.5 2M12.5 14.5h4"/>',
  stDb: '<ellipse cx="12" cy="6" rx="7" ry="2.6"/><path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6"/>',
  fcAlert: '<path d="M12 4 21 19.5H3Z"/><path d="M12 10v4M12 16.8v.2"/>',
  fcPlayO: '<circle cx="12" cy="12" r="8.5"/><path d="m10.2 8.8 5 3.2-5 3.2Z"/>',
};
const glyph = (g, size = 22) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GLYPH[g] || GLYPH.stAgent}</svg>`;

function markHTML(it, size = '') {
  const ic = it.icon;
  if (ic?.mono) return `<span class="mark ${size}" aria-hidden="true"><i style="--m:url('${ic.src}')"></i></span>`;
  if (ic) return `<span class="mark ${size} ${it.kind === 'skill' ? 'mark--avatar' : ''}" aria-hidden="true"><img src="${ic.src}" alt="" decoding="async" loading="lazy"></span>`;
  return `<span class="mark ${size}" aria-hidden="true"><span>${esc(firstGrapheme(it.title))}</span></span>`;
}

/* ── Data ───────────────────────────────────────────────────────────────── */
let DATA, ITEMS = [], BY_SLUG = new Map();
const MOST_USED = Symbol('most-used');
// The browse selection is all sources, one source, or Community listings ordered by use.
const state = { kind: 'all', source: null, q: '', active: -1, limit: 0, verifiedOnly: false };
const matchesVerification = (it) => !state.verifiedOnly || Boolean(verifiedLabel(it));
const storeData = createStoreData();
const pageCache = new Map(), opened = new Map(), searchResults = new Map();
const prepareRow = (it) => ({ ...it,
  _t: norm(it.title), _p: norm(it.publisher?.name), _c: norm(`${it.category} ${KIND[it.kind].one} ${KIND[it.kind].label}`),
  _d: norm(it.description), _i: norm(it.itemId) });

function applyStoreData(data) {
  const priorCommunity = DATA?.sources[HAPPIER_COMMUNITY_SOURCE_ID]?.kinds ?? {};
  const nextCommunity = data.sources[HAPPIER_COMMUNITY_SOURCE_ID]?.kinds ?? {};
  for (const kind of Object.keys({ ...priorCommunity, ...nextCommunity })) {
    for (const key of pageCache.keys()) if (key.startsWith(`${kind}/`)) pageCache.delete(key);
    for (const key of opened.keys()) if (key.startsWith(`${kind}|`)) opened.delete(key);
  }
  DATA = data;
  ITEMS = DATA.items.filter(it => KIND[it.kind]).map(prepareRow);
  if (state.source === MOST_USED ? !hasAdoption(state.kind) : state.source && !runsOf(state.kind).some(run => run.id === state.source)) state.source = null;
  BY_SLUG = new Map(ITEMS.map((it) => [it.slug, it]));
}

async function load() {
  applyStoreData(await storeData.index());
}
const previewOf = (kind) => ITEMS.filter(it => it.kind === kind);
const hasAdoption = (kind) => ITEMS.some(it => it.kind === kind && it.adoption);
const countOf = (kind) => DATA.kinds[kind]?.count ?? 0;

/* ── Sources: who lists each kind, read from the export's manifest ──────── */
// Each kind names its sources' contiguous runs ({id,start,count}); a source is paged alone by reading only its pages.
const runsOf = (kind) => DATA.kinds[kind]?.sources ?? [];
// The Protocol titles the Coolify source "Service templates"; the public page names the vendor it lists from.
const sourceName = (id) => { const s = DATA.sources[id]; return !s ? id : s.format === 'coolify-templates' ? 'Coolify templates' : s.title; };
const sourceLink = (id) => { const u = safeUrl(DATA.sources[id]?.url); return u ? `<a href="${u}" target="_blank" rel="noopener">${esc(sourceName(id))}</a>` : esc(sourceName(id)); };
// A bounded source exports a ranked slice of a catalogue too large to ship; the app searches the rest.
const boundOf = (kind) => { for (const [id, s] of Object.entries(DATA.sources)) { const b = s.kinds?.[kind]?.bound; if (b && s.kinds[kind].count) return { id, ...b, count: s.kinds[kind].count }; } return null; };
// Sources the app checks for this kind that list nothing yet (their listings appear on the next refresh), and ones whose refresh failed.
const quietSources = (kind) => Object.entries(DATA.sources).filter(([id, s]) => s.kinds?.[kind] && !s.kinds[kind].count && !runsOf(kind).some(r => r.id === id)).map(([id]) => id);
const staleSources = (kind) => runsOf(kind).filter(r => DATA.sources[r.id]?.error).map(r => r.id);

/* ── Paged lists: one page file at a time, nothing more than the person asks to see ── */
const PAGE = () => DATA.pageSize;
function viewOf(kind, source) {
  if (source === MOST_USED) {
    const ranked = previewOf(kind).filter(it => it.adoption).sort((a, b) => b.adoption.uses - a.adoption.uses);
    const key = `${kind}|most-used`, n = opened.get(key) || 1;
    const rows = ranked.slice(0, n * PAGE());
    return { key, total: ranked.length, rows, n, more: rows.length < ranked.length };
  }
  const run = source ? runsOf(kind).find(r => r.id === source) : null;
  const first = run ? Math.floor(run.start / PAGE()) + 1 : 1;
  const last = run ? Math.floor((run.start + run.count - 1) / PAGE()) + 1 : DATA.kinds[kind]?.pages ?? 0;
  const key = `${kind}|${source || ''}`;
  const n = opened.get(key) || 0;
  const rows = [];
  for (let p = first; p < first + n && p <= last; p++) {
    const page = pageCache.get(`${kind}/${p}`);
    if (!page) break;
    rows.push(...(run ? page.filter(it => it.sourceId === source) : page));
  }
  return { key, total: run ? run.count : countOf(kind), rows, first, last, n, more: first + n - 1 < last };
}
const ofKind = (kind) => { const v = viewOf(kind, state.kind === kind ? state.source : null); return v.rows.length ? v.rows : previewOf(kind); };
// Opens the next page; a source that starts late in a page reads one more so a step never shows a handful of rows.
async function loadMore(kind, source) {
  const data = DATA;
  const current = viewOf(kind, source);
  if (source === MOST_USED) {
    if (current.more) opened.set(current.key, current.n + 1);
    return;
  }
  const before = current.rows.length;
  for (let v = viewOf(kind, source); v.more; v = viewOf(kind, source)) {
    const page = v.first + v.n;
    if (!pageCache.has(`${kind}/${page}`)) {
      const { items } = await storeData.page(kind, page, data);
      if (data !== DATA) return;
      pageCache.set(`${kind}/${page}`, items);
      for (const item of items) if (!BY_SLUG.get(item.slug)?.ref) BY_SLUG.set(item.slug, item);
    }
    opened.set(v.key, v.n + 1);
    if (viewOf(kind, source).rows.length - before >= PAGE() / 2) break;
  }
}

/* ── Search indexes: per kind, on search intent. Kinds with thousands of rows are searched in their own tab,
   so a search across everything never pulls the Pets or Themes index (~800 KB and ~170 KB gzip). ── */
const OWN_TAB = 2000;
const searchedInAll = (kind) => countOf(kind) && countOf(kind) <= OWN_TAB;
const searchKinds = (kind) => kind === 'all' ? KINDS.map(k => k.id).filter(searchedInAll) : [kind];
async function loadSearch(kind, { retryStatic = false, refreshCommunity = !retryStatic } = {}) {
  await Promise.all(searchKinds(kind).map(async id => {
    const cached = searchResults.get(id);
    if (!countOf(id) || (retryStatic ? !cached?.staticUnavailable : cached)) return;
    const result = await storeData.search(id, undefined, { refreshCommunity });
    searchResults.set(id, { ...result, items: result.items.map(prepareRow) });
  }));
}

/* ── Search: every word must match; title beats publisher beats the rest ── */
function search(q, kind) {
  const toks = norm(q).split(/\s+/).filter(Boolean).map((t) => [t,
    new RegExp('(^|[^a-z0-9])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))]);
  if (!toks.length) return [];
  const out = [];
  const rows = searchKinds(kind).flatMap(id => searchResults.get(id)?.items || previewOf(id));
  for (const it of rows) {
    if (!matchesVerification(it)) continue;
    let score = 0;
    for (const [t, word] of toks) {
      const s = it._t.startsWith(t) ? 12 : word.test(it._t) ? 9 : it._t.includes(t) ? 7
        : it._p.includes(t) ? 4 : it._c.includes(t) ? 3 : it._i.includes(t) ? 2 : it._d.includes(t) ? 1 : 0;
      if (!s) { score = 0; break; }
      score += s;
    }
    if (score) out.push([score, it]);
  }
  const order = Object.fromEntries(KINDS.map((k, i) => [k.id, i]));
  return out.sort((a, b) => b[0] - a[0] || order[a[1].kind] - order[b[1].kind] || a[1].title.localeCompare(b[1].title)).map((x) => x[1]);
}
function highlight(text, q) {
  const raw = String(text ?? '');
  const toks = norm(q).split(/\s+/).filter(Boolean);
  if (!toks.length) return esc(raw);
  const low = norm(raw);
  if (low.length !== raw.length) return esc(raw); // decomposed scripts: skip highlighting rather than misalign
  const marks = new Array(raw.length).fill(false);
  for (const t of toks) { let i = low.indexOf(t); while (i !== -1) { for (let j = i; j < i + t.length; j++) marks[j] = true; i = low.indexOf(t, i + t.length); } }
  let html = '', open = false;
  for (let i = 0; i < raw.length; i++) {
    if (marks[i] && !open) { html += '<mark>'; open = true; }
    if (!marks[i] && open) { html += '</mark>'; open = false; }
    html += esc(raw[i]);
  }
  return html + (open ? '</mark>' : '');
}

/* ── Rows ──────────────────────────────────────────────────────────────── */
// A row names its kind when kinds mix (a job), and its source when its kind has several (Coolify or Dokploy, Claude or Cursor).
function rowHTML(it, { q = '', mixed = false, option = false } = {}) {
  const filtered = state.kind === it.kind && state.source === it.sourceId && !state.q.trim();
  const verified = verifiedLabel(it);
  const tag = mixed ? KIND[it.kind].one : runsOf(it.kind).length > 1 && !filtered ? sourceName(it.sourceId) : '';
  return `<li role="presentation"><a class="row spot" href="#${it.slug}" id="opt-${it.slug}" ${option ? 'role="option" aria-selected="false"' : ''}>
    ${markHTML(it)}
    <span class="row__text">
      <span class="row__name"><b>${highlight(it.title, q)}</b>${verified ? `<span class="v">${ICON.check}${esc(verified)}</span>` : ''}${tag ? `<span class="row__kind">${esc(tag)}</span>` : ''}</span>
      <span class="row__desc">${highlight(it.description, q)}</span>
      ${it.adoption ? `<span class="row__desc">${[it.publisher?.name, nOf(it.adoption.uses, 'use'), nOf(it.adoption.likes, 'like'),
        it.adoption.followers ? nOf(it.adoption.followers, 'follower') : null].filter(Boolean).map(esc).join(' · ')}</span>` : ''}
    </span>
    <span class="row__go">${ICON.chev}</span></a></li>`;
}
const rowsHTML = (list, opts) => `<ul class="rows" role="${opts?.option ? 'group' : 'list'}">${list.map((it) => rowHTML(it, opts)).join('')}</ul>`;

function secHead(title, { desc = '', all = null, id = '' } = {}) {
  return `<div class="sec__head"><div><h2 class="sec__title" ${id ? `id="${id}"` : ''}>${esc(title)}</h2>${desc ? `<p class="sec__desc">${desc}</p>` : ''}</div>
    ${all ? `<button class="sec__all" type="button" data-kind="${all.kind}"${all.keep ? ' data-keep-query' : ''}>All ${all.n != null ? fmtN(all.n) : ''} ${ICON.chev}</button>` : ''}</div>`;
}

/* ── Views ─────────────────────────────────────────────────────────────── */
// Featured is a short tour picked by the Happier team (marketplace/catalog.source.json): one stop per capability,
// each a real listing with a caption naming what Happier does with it. Choosing a capability turns the card in place.
let tourAt = 0;
const tourStops = () => DATA.featured.map((stop) => ({ ...stop, it: BY_SLUG.get(stop.slug) })).filter((stop) => stop.it);
function tourHTML(stops) {
  tourAt = Math.min(tourAt, stops.length - 1);
  return `<section class="sec" data-reveal style="--i:0" aria-labelledby="h-feat">${secHead('Featured', { id: 'h-feat', desc: 'What Happier does with what you add here, one capability at a time.' })}
    <div class="sec__body"><div class="feature card-surface">
      <div class="feature__sky" aria-hidden="true" data-feature-sky="${esc(stops[tourAt].slug)}"></div>
      <div class="feature__body">
        <div class="tour" role="tablist" aria-label="Capabilities">${stops.map((s, n) => `<button class="tour__tab" type="button" role="tab" id="tour-tab-${n}" aria-controls="tour-${n}" aria-selected="${n === tourAt}" tabindex="${n === tourAt ? 0 : -1}" data-tour-tab="${n}">${esc(s.capability)}</button>`).join('')}</div>
        <div class="tour__stage">${stops.map((s, n) => { const verified = verifiedLabel(s.it); return `<div class="tour__stop" role="tabpanel" id="tour-${n}" aria-labelledby="tour-tab-${n}"${n === tourAt ? ' data-on' : ' inert'}>
          <span class="feature__kicker">${esc(KIND[s.it.kind].one)} · ${esc(sourceName(s.it.sourceId))}</span>
          <h3 class="feature__name">${esc(s.title || s.it.title)}</h3>${verified ? `<span class="feature__kicker v">${ICON.check}${esc(verified)}</span>` : ''}
          <p class="feature__desc">${esc(s.reason)} <a class="tour__link" href="${esc(s.href)}" aria-label="How ${esc(s.capability)} works">How it works ${ICON.chev}</a></p>
          <div class="feature__actions">${addAction(s.slug)}<a class="btn btn--ghost" href="#${s.slug}">Details</a></div>
        </div>`; }).join('')}</div>
      </div></div></div></section>`;
}
function setTour(n, { focus = false } = {}) {
  const tabs = [...view.querySelectorAll('[data-tour-tab]')];
  if (!tabs.length) return;
  tourAt = (n + tabs.length) % tabs.length;
  tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === tourAt)); t.tabIndex = k === tourAt ? 0 : -1; });
  view.querySelectorAll('.tour__stop').forEach((p, k) => { p.toggleAttribute('data-on', k === tourAt); p.inert = k !== tourAt; });
  if (focus) tabs[tourAt].focus();
  const slug = DATA.featured[tourAt]?.slug;
  if (slug) featureArt?.set({ seed: seedOf(slug) });
}

const lowerLabel = (k) => k.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
// The bounded slice, said plainly where the list starts: how it was chosen, and where the rest is searched.
function boundHTML(k, { searched = false } = {}) {
  const b = boundOf(k.id);
  if (!b) return '';
  const u = safeUrl(b.searchInHappier);
  return `<p class="src">${searched ? 'Searched' : 'Showing'} the ${fmtN(b.count)} ${esc(b.shown)} ${esc(lowerLabel(k))} from ${sourceLink(b.id)}${u ? ` · <a href="${u}" target="_blank" rel="noopener">Search all in Happier ${ICON.out}</a>` : ''}</p>`;
}

function discoverHTML() {
  const stops = state.verifiedOnly ? [] : tourStops();
  const used = new Set(stops.map((s) => s.slug));
  let html = stops.length ? tourHTML(stops) : '';
  let i = 1;
  if (!state.verifiedOnly) html += `<section class="sec" data-reveal style="--i:${i++}" aria-labelledby="h-jobs">${secHead('Browse by job', { id: 'h-jobs', desc: 'Start from what you want done. Each job gathers the apps, tools and skills that do it.' })}
    <div class="sec__body jobs">${DATA.jobs.map(jobCardHTML).join('')}</div></section>`;
  for (const k of KINDS) {
    const all = previewOf(k.id).filter(matchesVerification);
    if (!all.length) continue; // a kind this snapshot does not list yet has its own page (kindHTML), not an empty shelf
    const list = all.filter((it) => !used.has(it.slug));
    const shown = list.length <= SHELF + 2 ? list : list.slice(0, SHELF);
    shown.forEach((it) => used.add(it.slug));
    html += `<section class="sec" data-reveal style="--i:${i++}" aria-labelledby="h-${k.id}">
      ${secHead(k.label, { id: `h-${k.id}`, desc: esc(k.desc), all: { kind: k.id, n: countOf(k.id) } })}
      <div class="sec__body">${boundHTML(k)}${rowsHTML(shown)}</div></section>`;
  }
  return html || '<p class="src" role="status">No verified creators in Discover. Choose a category to browse more listings.</p>';
}

function jobCardHTML(j) {
  const slugs = j.groups.flatMap((g) => g.items);
  const items = slugs.map((s) => BY_SLUG.get(s)).filter(Boolean);
  const kinds = [...new Set(items.map((it) => it.kind))].sort((a, b) => KINDS.findIndex((k) => k.id === a) - KINDS.findIndex((k) => k.id === b));
  const kindWords = kinds.map((k) => (k === 'mcpServer' ? 'MCP' : KIND[k].label.toLowerCase()));
  const words = kindWords.length ? kindWords.join(', ').replace(/^./, (c) => c.toUpperCase()) : '';
  return `<a class="job card-surface spot" href="#job-${esc(j.id)}">
    <span class="job__glyph">${glyph(j.glyph)}</span>
    <h3 class="job__title">${esc(j.title)}</h3>
    <span class="job__foot"><span class="job__marks">${items.slice(0, 4).map((it) => markHTML(it, 'mark--sm')).join('')}</span>
      <span class="job__meta">${plural(items.length, 'way', 'ways')}${words ? ` · ${esc(words)}` : ''}</span></span></a>`;
}

// A kind the product adds that this public snapshot does not list yet: say what it holds and where the app finds it.
function emptyKindHTML(k) {
  return `<section class="sec">${secHead(k.label, { desc: esc(k.desc) })}
    <div class="sec__body quiet"><span class="quiet__word">In the app</span>
    <div><p>${esc(k.inApp || k.desc)}${DATA.communityUnavailable ? '' : ' This page lists public catalogs only, so there is nothing to add here yet.'}</p>
    <p class="quiet__act"><button class="btn btn--ghost" type="button" data-open-waitlist="store-${esc(k.id)}">Join 0.3 Alpha</button></p></div></div></section>`;
}

const and = (list) => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
// Where a kind's listings come from: one source is named in a line; several become a filter that pages each one alone.
function sourcesHTML(k) {
  const runs = runsOf(k.id), out = [];
  if (runs.length === 1 && boundOf(k.id)?.id !== runs[0].id) out.push(`<p class="src">Listed from ${sourceLink(runs[0].id)}.</p>`);
  if (runs.length > 1) {
    const chip = (id, label, n) => `<button type="button" data-source="${esc(id)}" aria-pressed="${(state.source || '') === id}">${esc(label)} <span class="n">${fmtN(n)}</span></button>`;
    out.push(`<div class="srcs" role="group" aria-label="Source">${chip('', 'All', countOf(k.id))}${runs.map((r) => chip(r.id, sourceName(r.id), r.count)).join('')}</div>`);
  }
  if (hasAdoption(k.id)) {
    out.push(`<div class="srcs"><button type="button" data-most-used aria-pressed="${state.source === MOST_USED}">Most used</button></div>`);
  }
  out.push(boundHTML(k));
  // A community source the app also checks for this kind, with nothing published yet: its listings appear on the next refresh.
  const quiet = quietSources(k.id).filter((id) => !DATA.sources[id].error && !(DATA.communityUnavailable && DATA.sources[id].format === 'happier-catalog'));
  if (quiet.some((id) => DATA.sources[id].format !== 'happier-catalog')) {
    out.push(`<p class="src">${and(quiet.map(sourceLink))} ${quiet.length === 1 ? 'lists' : 'list'} no ${esc(lowerLabel(k))} yet. Theirs appear here once they publish.</p>`);
  }
  for (const id of staleSources(k.id)) {
    const d = DATA.sources[id].lastGoodAt?.slice(0, 10);
    out.push(`<p class="src">${sourceLink(id)} didn’t answer the last refresh${d ? `, so these are its listings from ${esc(fmtDate(d))}` : ''}.</p>`);
  }
  return out.join('');
}

const failed = new Set();
function kindHTML(kindId) {
  const k = KIND[kindId];
  if (!countOf(kindId)) return emptyKindHTML(k);
  const v = viewOf(kindId, state.source);
  // Until the first page arrives, the shelf rows Discover already holds stand in (the page starts with the same rows).
  const loaded = v.rows.length ? v.rows : previewOf(kindId).filter((it) => !state.source || it.sourceId === state.source);
  const rows = loaded.filter(matchesVerification);
  const count = state.verifiedOnly ? plural(rows.length, 'verified listing shown', 'verified listings shown')
    : v.more ? `Showing ${fmtN(v.rows.length)} of ${fmtN(v.total)}` : `Showing all ${fmtN(v.total)}`;
  const foot = failed.has(v.key)
    ? `<div class="more"><span class="more__n">This page didn’t load.</span><button class="btn btn--ghost" type="button" data-more>Try again</button></div>`
    : v.n ? `<div class="more"><span class="more__n" role="status">${count}</span>${v.more ? `<button class="btn btn--ghost" type="button" data-more>Show more</button>` : ''}</div>` : '';
  return `<section class="sec">${secHead(k.label, { desc: esc(k.desc) })}
    <div class="sec__body">${sourcesHTML(k)}${rows.length ? rowsHTML(rows) : v.n ? '' : '<div class="rows" aria-hidden="true"><div class="sk"></div><div class="sk"></div><div class="sk"></div><div class="sk"></div></div>'}${foot}</div></section>`;
}

const GROUP = 6; // rows per kind when a search spans every kind; the kind's own tab shows the rest
function resultsHTML(q, kind) {
  const hits = search(q, kind);
  const ownTab = kind === 'all' ? KINDS.filter((k) => countOf(k.id) > OWN_TAB) : [];
  const elsewhere = ownTab.length ? `<p class="src src--after">${and(ownTab.map((k) => esc(k.label)))} are searched in their own tabs: ${ownTab.map((k) => `<button class="linkbtn" type="button" data-kind="${k.id}">Search ${fmtN(countOf(k.id))} ${esc(lowerLabel(k))}</button>`).join(' · ')}</p>` : '';
  if (!hits.length) {
    const where = kind === 'all' ? '' : ` in ${KIND[kind].label}`;
    return `<div class="empty"><h2>Nothing matches ‘${esc(q)}’${esc(where)}</h2>
      <p>Try a shorter word, a publisher, or what you want done.</p>
      <button class="btn btn--ghost" type="button" data-clear>Clear search</button></div>${kind === 'all' ? elsewhere : boundHTML(KIND[kind], { searched: true })}`;
  }
  const groups = KINDS.map((k) => [k, hits.filter((it) => it.kind === k.id)]).filter(([, l]) => l.length);
  const limit = kind === 'all' ? GROUP : state.limit || DATA.pageSize;
  return `<p class="results__count" role="status">${plural(hits.length, 'result', 'results')}</p>` + groups.map(([k, l]) =>
    `<section class="sec" role="group" aria-label="${esc(k.label)}">${secHead(k.label, kind === 'all' && l.length > GROUP ? { all: { kind: k.id, n: l.length } } : {})}
      <div class="sec__body">${boundHTML(k, { searched: true })}${rowsHTML(l.slice(0, limit), { q, option: true })}
      ${kind !== 'all' && l.length > limit ? `<div class="more"><span class="more__n">Showing ${fmtN(limit)} of ${fmtN(l.length)}</span><button class="btn btn--ghost" type="button" data-more-results>Show more</button></div>` : ''}</div></section>`).join('') + elsewhere;
}

/* ── Render + kind filter ─────────────────────────────────────────────── */
const view = $('[data-view]');
const input = $('#q');
const searchBox = $('[data-search]');
const kindsEl = $('[data-kinds]');
kindsEl.insertAdjacentHTML('afterend',
  '<div class="srcs"><button type="button" aria-pressed="false" data-verified-only>Verified creators</button></div>');
const verifiedOnlyButton = $('[data-verified-only]');
verifiedOnlyButton.addEventListener('click', () => {
  state.verifiedOnly = !state.verifiedOnly;
  verifiedOnlyButton.setAttribute('aria-pressed', String(state.verifiedOnly));
  if (DATA) render();
});
let firstPaint = true;

// An outage keeps what was loaded; the person sees it and can ask again.
function storeOutageHTML(q) {
  const searches = q ? searchKinds(state.kind).map(id => searchResults.get(id)) : [];
  const communityUnavailable = DATA.communityUnavailable || searches.some(result => result?.communityUnavailable);
  if (!communityUnavailable && !searches.some(result => result?.staticUnavailable)) return '';
  const kept = DATA.sources[HAPPIER_COMMUNITY_SOURCE_ID] ? 'listings may be out of date' : 'listings are missing here';
  const notice = communityUnavailable ? `Happier Community can’t be reached right now, so its ${kept}. ` : 'Some listings couldn’t be loaded. ';
  return `<p class="src" role="status">${notice}<button class="linkbtn" type="button" data-retry-community${communityUnavailable ? '' : ' data-retry-static'}>Try again</button></p>`;
}

function render() {
  const q = state.q.trim();
  view.innerHTML = storeOutageHTML(q) + (q ? resultsHTML(q, state.kind) : state.kind === 'all' ? discoverHTML() : kindHTML(state.kind));
  view.setAttribute('aria-busy', 'false');
  view.setAttribute('role', q ? 'listbox' : 'region');
  view.setAttribute('aria-label', q ? 'Results' : 'Store');
  input.setAttribute('aria-expanded', q ? 'true' : 'false');
  state.active = -1; input.removeAttribute('aria-activedescendant');
  if (firstPaint) { armReveals(view); firstPaint = false; } else view.querySelectorAll('[data-reveal]').forEach((e) => e.classList.add('in'));
  featureArt?.destroy(); featureArt = null;
  const sky = view.querySelector('[data-feature-sky]');
  if (sky) featureArt = attachDots(sky, { scene: innerWidth < 760 ? 'horizon' : 'rise', seed: seedOf(sky.dataset.featureSky), theme: theme(), pitch: 4 });
  view.querySelector('[role="tablist"]')?.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); setTour(tourAt + step, { focus: true }); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); setTour(e.key === 'Home' ? 0 : -1, { focus: true }); }
  });
  quietField();
}

function paintKinds() {
  kindsEl.insertAdjacentHTML('beforeend',
    '<button class="kind" type="button" data-kind="all" aria-pressed="true">All <span class="n"></span></button>' +
    KINDS.map((k) => `<button class="kind" type="button" id="${storeKindAnchor(k.id)}" data-kind="${k.id}" aria-pressed="false">${esc(k.label)} <span class="n" hidden></span></button>`).join(''));
  updateKindCounts();
  addEventListener('resize', () => moveIndicator(false));
  document.fonts?.ready.then(() => moveIndicator(false));
}
function updateKindCounts() {
  for (const button of kindsEl.querySelectorAll('.kind')) {
    const kind = button.dataset.kind;
    const count = kind === 'all' ? DATA.total : countOf(kind);
    const label = button.querySelector('.n');
    label.textContent = fmtN(count);
    label.hidden = kind !== 'all' && !count;
  }
  moveIndicator(false);
}
function moveIndicator(animate = true) {
  const ind = $('.kinds__ind', kindsEl);
  const btn = kindsEl.querySelector(`[data-kind="${state.kind}"]`);
  if (!btn) return;
  if (!animate) ind.style.transition = 'none';
  ind.style.setProperty('--x', btn.offsetLeft + 'px');
  ind.style.setProperty('--w', btn.offsetWidth + 'px');
  if (!animate) { ind.offsetWidth; ind.style.transition = ''; }
  kindsEl.querySelectorAll('.kind').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
  const l = btn.offsetLeft, r = l + btn.offsetWidth;
  if (l < kindsEl.scrollLeft || r > kindsEl.scrollLeft + kindsEl.clientWidth) kindsEl.scrollTo({ left: l - 24, behavior: reduced() ? 'auto' : 'smooth' });
}
function transition(fn) {
  if (document.startViewTransition && !reduced()) return document.startViewTransition(fn).updateCallbackDone;
  fn(); return Promise.resolve();
}
function setKind(kind, { scroll = false } = {}) {
  if (kind === state.kind) return;
  state.kind = kind; state.source = null; state.limit = 0;
  transition(() => { moveIndicator(); render(); });
  refreshRows();
  if (scroll) {
    const top = $('.finder').getBoundingClientRect().top + scrollY - 88;
    if (scrollY > top) scrollTo({ top, behavior: reduced() ? 'auto' : 'smooth' });
  }
}

/* ── Keyboard: / focuses, arrows move, Enter opens, Esc clears ────────── */
function rowsInView() { return [...view.querySelectorAll('.row')]; }
function setActive(i) {
  const rows = rowsInView();
  rows.forEach((r) => { r.removeAttribute('data-active'); r.setAttribute('aria-selected', 'false'); });
  if (!rows.length) { state.active = -1; return; }
  state.active = Math.max(0, Math.min(rows.length - 1, i));
  const el = rows[state.active];
  el.setAttribute('data-active', ''); el.setAttribute('aria-selected', 'true');
  input.setAttribute('aria-activedescendant', el.id);
  el.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
}
function setQuery(q) {
  state.q = q;
  if (input.value !== q) input.value = q;
  searchBox.toggleAttribute('data-has-query', !!q);
  if (DATA) {
    render();
    refreshRows();
  }
}

function refreshRows(searchOptions) {
  if (!DATA) return;
  const { kind, q, source } = state;
  const request = q.trim()
    ? loadSearch(kind, searchOptions)
    : kind !== 'all' && countOf(kind) && !viewOf(kind, source).n ? showMore() : null;
  return request?.then(() => {
    if (state.kind === kind && state.q === q && state.source === source) render();
  }).catch(() => {});
}
// Opens the next page of the current list in place; keyboard focus moves to the first new row.
let moreBusy = false;
async function showMore() {
  const { kind, source } = state;
  if (moreBusy || kind === 'all') return;
  const data = DATA;
  const key = viewOf(kind, source).key, before = rowsInView().length;
  const btn = view.querySelector('[data-more]'), hadFocus = btn && document.activeElement === btn;
  moreBusy = true; btn?.setAttribute('aria-busy', 'true'); if (btn) btn.textContent = 'Loading…';
  try { await loadMore(kind, source); failed.delete(key); } catch { failed.add(key); }
  moreBusy = false;
  if (data !== DATA) { refreshRows(); return; }
  if (state.q.trim()) return;
  if (state.kind !== kind || state.source !== source) { refreshRows(); return; }
  render();
  if (hadFocus) (rowsInView()[before] || view.querySelector('[data-more]'))?.focus({ preventScroll: true });
}
input?.addEventListener('input', () => setQuery(input.value));
input?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); setActive(state.active + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(state.active - 1); }
  else if (e.key === 'Enter') {
    const rows = rowsInView(); const el = rows[state.active] || (state.q ? rows[0] : null);
    if (el) { e.preventDefault(); el.click(); }
  } else if (e.key === 'Escape') {
    if (state.q) { e.preventDefault(); setQuery(''); } else input.blur();
  }
});
addEventListener('keydown', (e) => {
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target) && !sheetOpen() && !addOpen()) {
    e.preventDefault();
    const focusSearch = () => {
      input.focus({ preventScroll: true });
      const top = $('.finder').getBoundingClientRect().top;
      if (top < 70 || top > innerHeight * 0.6) scrollTo({ top: scrollY + top - 100, behavior: reduced() ? 'auto' : 'smooth' });
    };
    if (mode === 'page') { history.pushState(null, '', location.pathname + location.search); showStore().then(focusSearch); return; }
    input.focus({ preventScroll: true });
    const top = $('.finder').getBoundingClientRect().top;
    if (top < 70 || top > innerHeight * 0.6) scrollTo({ top: scrollY + top - 100, behavior: reduced() ? 'auto' : 'smooth' });
  }
});
const isTyping = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-kind],[data-clear],[data-add-slug],[data-close],[data-add-close],[data-source],[data-most-used],[data-more],[data-more-results],[data-tour-tab]');
  if (!t) return;
  if (t.matches('[data-tour-tab]')) setTour(Number(t.dataset.tourTab));
  else if (t.matches('[data-source],[data-most-used]')) {
    const ranked = t.hasAttribute('data-most-used');
    const source = ranked ? (state.source === MOST_USED ? null : MOST_USED) : t.dataset.source || null;
    if (source === state.source) return;
    state.source = source; render();
    if (ranked) view.querySelector('[data-most-used]')?.focus({ preventScroll: true });
    refreshRows();
  }
  else if (t.matches('[data-more]')) showMore();
  else if (t.matches('[data-more-results]')) {
    const before = rowsInView().length;
    state.limit = (state.limit || DATA.pageSize) + DATA.pageSize; render();
    rowsInView()[before]?.focus({ preventScroll: true });
  }
  else if (t.matches('[data-kind]')) setKind(t.dataset.kind, { scroll: t.classList.contains('sec__all') || t.classList.contains('linkbtn') });
  else if (t.matches('[data-clear]')) { setQuery(''); input.focus(); }
  else if (t.matches('[data-add-slug]')) {
    const slug = t.dataset.addSlug;
    const hash = location.hash;
    const status = t.nextElementSibling;
    status.textContent = '';
    storeData.detail(slug).then(item => {
      if (!item || location.hash !== hash) return;
      if (item.status) showListingRefusal(item, slug, hash.startsWith('#page-'));
      else openAdd(item, t, t.dataset.engagement);
    }).catch(() => {
      if (location.hash === hash && t.isConnected) status.textContent = listingRefreshFailure;
    });
  }
  else if (t.matches('[data-close]')) closeSheetViaHistory();
  else if (t.matches('[data-add-close]')) closeAdd();
});

const reportKindLabels = { abuse: 'Abuse', malware: 'Malware', impersonation: 'Impersonation', copyright_dmca: 'Copyright' };

document.addEventListener('change', event => {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement) || !target.matches('[data-store-report] select[name="kind"]')) return;
  const consent = target.form.querySelector('[data-copyright-consent]');
  consent.hidden = target.value !== 'copyright_dmca';
  consent.querySelector('input').required = !consent.hidden;
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.matches('[data-store-report]')) return;
  event.preventDefault();
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const status = form.querySelector('[role="status"]');
  button.disabled = true;
  status.textContent = '';
  try {
    const result = await storeData.report(form.dataset.itemId, { kind: data.get('kind'), details: data.get('details') });
    if (result.ok) {
      status.dataset.sent = 'true';
      status.textContent = 'Report sent to this Store’s moderators.';
      return;
    }
    status.textContent = `Report refused (${result.cause?.error ?? result.cause?.code ?? result.status}).`;
  } catch {
    status.textContent = 'The report could not be sent. Try again.';
  }
  button.disabled = false;
});

/* Spotlight follows the pointer over rows and job cards (one listener, one frame) */
let spotRaf = 0, spotEvt = null;
document.addEventListener('pointermove', (e) => {
  spotEvt = e;
  if (spotRaf) return;
  spotRaf = requestAnimationFrame(() => {
    spotRaf = 0;
    const el = spotEvt.target.closest?.('.spot');
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${spotEvt.clientX - r.left}px`);
    el.style.setProperty('--my', `${spotEvt.clientY - r.top}px`);
  });
}, { passive: true });

/* ── Sheet: listing and job detail, routed by #item-… and #job-… ──────── */
const sheet = $('[data-sheet]');
const scrim = $('[data-scrim]');
const sheetBody = $('[data-sheet-body]');
const crumb = $('[data-crumb]');
const sheetSteps = $('[data-sheet-steps]');
let sheetArt = null;
let previewDispose = null;
const clearCommunityPreview = () => { previewDispose?.(); previewDispose = null; };
function listingStage(it) {
  if (it.kind !== 'workflow' || !it.workflowPreview?.length) {
    return `<div class="lp__float">${markHTML(it, 'mark--xl').replace(' loading="lazy"', '')}</div>`;
  }
  const children = new Map();
  for (const step of it.workflowPreview) {
    const siblings = children.get(step.parentNodeId);
    if (siblings) siblings.push(step);
    else children.set(step.parentNodeId, [step]);
  }
  const steps = (parent, attributes = '') => {
    const nodes = children.get(parent);
    if (!nodes) return '';
    children.delete(parent);
    return `<ol${attributes}>${nodes.map(node =>
      `<li><span>${esc(node.label)}</span>${steps(node.nodeId)}</li>`).join('')}</ol>`;
  };
  return steps(null, ' class="workflow-poster" data-workflow-poster aria-label="Workflow steps"');
}

function mountLiveCommunityPreview(container, it, page) {
  clearCommunityPreview();
  if (!container || !it?.slug?.startsWith('item-community-')) return;
  if (!isWave2CommunityArtifactKindV1(it.kind) && !['workflow', 'designTemplate', 'designSystem', 'asset', 'theme'].includes(it.kind)) return;
  let cancelled = false;
  let innerDispose = null;
  previewDispose = () => { cancelled = true; innerDispose?.(); innerDispose = null; };
  import('../storeCommunityPreview.js').then(({ mountCommunityPayloadPreview }) => {
    if (cancelled) return;
    return mountCommunityPayloadPreview({
      container,
      item: it,
      readPayload: (slug, version, signal) => storeData.payload(slug, version, signal),
      onRefusal: (refusal) => { if (!cancelled) showListingRefusal(refusal, it.slug, page); },
      onFailure: () => { if (!cancelled) showPreviewFailure(container, it, page); },
    }).then((dispose) => {
      if (cancelled) dispose?.();
      else innerDispose = dispose;
    });
  }, () => { if (!cancelled) showPreviewFailure(container, it, page); });
}
// The listing's facts stay usable when its preview can't load; say so on the stage and offer one retry.
function showPreviewFailure(container, it, page) {
  container.querySelector('[data-preview-failure]')?.remove();
  const note = document.createElement('div');
  note.className = 'stage-note';
  note.setAttribute('data-preview-failure', '');
  note.setAttribute('role', 'status');
  note.innerHTML = '<span>The preview couldn’t load.</span><button class="btn btn--ghost" type="button">Try again</button>';
  note.querySelector('button').addEventListener('click', () => {
    note.remove();
    mountLiveCommunityPreview(container, it, page);
  });
  container.append(note);
}
const sheetOpen = () => sheet.hasAttribute('data-open');
// Locking scroll removes a classic scrollbar; its gutter stays so the page doesn't jump sideways.
function lockScroll(on) {
  const html = document.documentElement;
  if (on && innerWidth > html.clientWidth) html.style.scrollbarGutter = 'stable';
  html.style.overflow = on ? 'hidden' : '';
  if (!on) html.style.scrollbarGutter = '';
}
let returnFocus = null, pushedFromPage = false;

function factsHTML(title, rows) {
  const r = rows.filter((x) => x && x[1]);
  if (!r.length) return '';
  return `<h3>${esc(title)}</h3><dl class="group">${r.map(([k, v, mono]) => `<div class="fact"><dt>${esc(k)}</dt><dd${mono ? ' class="mono"' : ''}>${v}</dd></div>`).join('')}</dl>`;
}
const linkTo = (u, label) => { const s = safeUrl(u); return s ? `<a href="${s}" target="_blank" rel="noopener">${esc(label ?? shortUrl(s))}</a>` : null; };
const publisherByline = (it, fallback) => {
  const label = it.publisher?.name || fallback;
  if (!it.publisher?.name) return esc(label);
  const avatar = safeUrl(it.creatorProfile?.avatarUrl);
  const url = safeUrl(it.creatorProfile?.profileUrl);
  const initials = label.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  const initialsMark = `<span class="store-byline__mark" aria-hidden="true">${esc(initials)}</span>`;
  const mark = avatar
    ? `<img data-publisher-avatar class="store-byline__mark" src="${avatar}" alt="" referrerpolicy="no-referrer"><template>${initialsMark}</template>`
    : initialsMark;
  const name = `${mark}${esc(label)}`;
  return url ? `<a class="store-byline" href="${url}" target="_blank" rel="noopener">${name}</a>`
    : `<span class="store-byline">${name}</span>`;
};

document.addEventListener('error', event => {
  const avatar = event.target;
  if (!(avatar instanceof HTMLImageElement) || !avatar.hasAttribute('data-publisher-avatar')) return;
  const fallback = avatar.nextElementSibling;
  if (!(fallback instanceof HTMLTemplateElement)) return;
  avatar.replaceWith(fallback.content);
  fallback.remove();
}, true);

// One listing, everywhere it opens: the overlay and the standalone page both render listingBody(), so no fact can live in one and not the other.
// Order follows the app's listing (DESIGN.md, A listing): identity, one sentence, the kind's one action with its consequence, then what it
// does or runs, what it needs, versions, source and licence. A fact the source does not state is simply absent or says so. No ratings, no counts.
const verifiedLabel = (it) => { const v = it.publisher?.verification; return v === 'github-account' ? 'Verified GitHub account' : v === 'domain' ? 'Verified domain' : v === 'happier-reviewed' ? 'Verified' : null; };
const nOf = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
function listingStrip(it) {
  const r = it.runs, out = [];
  if (r?.services?.length) out.push(['Runs', nOf(r.services.length, 'service')]);
  if (r?.volumes) out.push(['Keeps your data in', nOf(r.volumes, 'volume')]);
  if (r?.secrets) out.push(['Creates', nOf(r.secrets, 'secret')]);
  if (it.port) out.push(['Web port', it.port]);
  if (it.transports?.length) out.push(['Connects by', it.transports.map((t) => ({ stdio: 'Local process', 'streamable-http': 'Hosted server', sse: 'Hosted server' }[t] || t)).filter((x, i, l) => l.indexOf(x) === i).join(', ')]);
  if (it.envs?.length) { const req = it.envs.filter((e) => e.required).length; out.push([req ? 'Asks for' : 'Can take', nOf(req || it.envs.length, 'setting')]); }
  if (it.platforms?.length) out.push(['Native builds', nOf(it.platforms.length, 'platform')]);
  if (it.covers?.length) out.push(['Covers', nOf(it.covers.length, 'topic')]);
  return out.slice(0, 4);
}
function listingReport(it) {
  return it.reportItemId ? `<details data-listing-report>
          <summary>Report listing</summary>
          <form data-store-report data-item-id="${esc(it.reportItemId)}">
            <label>Reason <select name="kind" required>${COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1.map(kind =>
              `<option value="${esc(kind)}">${esc(reportKindLabels[kind] ?? kind)}</option>`).join('')}</select></label>
            <label>What is wrong? <textarea name="details" required></textarea></label>
            <label data-copyright-consent hidden><input type="checkbox" name="consent">I have a good-faith belief that this use is unauthorized by the copyright owner, its agent, or the law.</label>
            <button type="submit" class="btn btn--ghost">Send report</button>
            <p role="status" aria-live="polite"></p>
          </form>
        </details>` : '';
}

function listingBody(it, { related = '#page-', lede = null } = {}) {
  const page = related !== '#item-';
  const k = KIND[it.kind], verified = verifiedLabel(it), src = DATA?.sources[it.sourceId];
  const needs = it.kind === 'app' ? ['A Machine that can run Docker Compose; Happier can set one up'] : it.needs || [];
  const rel = relatedOf(it);
  const meta = [
    page ? ['Category', esc(it.category)] : null,
    it.authors?.length > 1 ? ['Authors', esc(it.authors.join(', '))] : null,
    it.version ? ['Version', esc(it.version.replace(/^v/, '')), true] : null,
    ['Licence', it.license ? esc(it.license) : '<span class="na">Not stated by the source</span>'],
    it.updatedAt ? ['Updated', fmtDate(it.updatedAt)] : null,
    ['Listed in', src ? linkTo(src.url, src.title) || esc(src.title) : null],
    it.publisher?.namespace ? ['Namespace', esc(it.publisher.namespace), true] : null,
    it.adoption ? ['Uses', fmtN(it.adoption.uses)] : null,
    it.adoption ? ['Likes', fmtN(it.adoption.likes)] : null,
    it.adoption ? ['Followers', fmtN(it.adoption.followers)] : null,
  ].filter(Boolean);
  const links = [['Website', safeUrl(it.links?.website)], ['Repository', safeUrl(it.links?.repository)], ['Docs', safeUrl(it.links?.docs)]].filter((l) => l[1]);
  const r = it.runs;
  const runs = r?.services?.length ? `<section><h2>What it runs</h2><ul class="checks"><li>${ICON.done}<span>${nOf(r.services.length, 'service')}: ${r.services.map(code).join(', ')}</span></li>${r.volumes ? `<li>${ICON.done}<span>Your data stays in ${nOf(r.volumes, 'volume')} on the Machine, kept across updates</span></li>` : ''}${r.secrets ? `<li>${ICON.done}<span>Happier creates ${nOf(r.secrets, 'secret')} for it when it installs</span></li>` : ''}</ul></section>` : '';
  const envs = it.envs?.length ? `<div class="ls__envs">${it.envs.map((e) => `<div class="fact"><dt class="mono">${esc(e.name)}</dt><dd>${e.description ? esc(e.description) : ''}<small>${[e.required ? 'Required' : 'Optional', e.secret ? 'Secret' : null, e.header ? 'Header' : null].filter(Boolean).join(' · ')}</small></dd></div>`).join('')}</div>` : '';
  // A fact appears once: what the lede already said is not repeated under About.
  const strip = (t, said) => (said && t && t.trim().startsWith(said.trim()) ? t.trim().slice(said.trim().length).trim() : (t || '').trim());
  const desc = strip(it.description, lede), more = it.about ? strip(strip(it.about, it.description), lede) : '';
  const isCommunity = typeof it.slug === 'string' && it.slug.startsWith('item-community-');
  const aboutHtml = isCommunity
    ? [desc ? `<p>${esc(desc)}</p>` : '', more ? renderCommunityListingMarkdown(more) : ''].filter(Boolean).join('')
    : [desc, more].filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');
  const gallery = it.galleryImageUrls?.length ? `<section><h2>Gallery</h2><ul class="ls__gallery" role="list">${
    it.galleryImageUrls.map((url, index) => `<li><img data-listing-media src="${esc(url)}" alt="Gallery image ${index + 1}" loading="lazy" decoding="async"></li>`).join('')
  }</ul></section>` : '';
  return `<div class="lp__body">
      <div class="lp__main-col">
        ${gallery}
        ${aboutHtml ? `<section><h2>About</h2>${aboutHtml}</section>` : ''}
        ${it.covers?.length ? `<section><h2>What it covers</h2><ul class="ls__tags">${it.covers.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></section>` : ''}
        ${runs}
        <section><h2>What it does</h2><ul class="checks">${doesList(it).map((l) => `<li>${ICON.done}<span>${l}</span></li>`).join('')}</ul></section>
        ${needs.length || envs ? `<section class="lp__needs"><h2>What it needs</h2>${needs.length ? `<ul class="checks">${needs.map((l) => `<li>${ICON.need}<span>${esc(l)}</span></li>`).join('')}</ul>` : ''}${envs}</section>` : ''}
        ${it.cli ? `<section><h2>From a terminal</h2><p>${it.kind === 'skill' ? 'Lists what the repository holds before you add anything.' : 'Adds it with the Happier CLI.'}</p><div class="cmd ls__cmd"><span>${esc(it.cli)}</span><button type="button" data-copy="${esc(it.cli)}" aria-label="Copy command"><span class="label">Copy</span></button></div></section>` : ''}
      </div>
      <aside class="lp__meta group" aria-label="About this listing">
        <dl>${meta.filter((m) => m[1]).map(([a, b, mono]) => `<div class="fact"><dt>${a}</dt><dd${mono ? ' class="mono"' : ''}>${b}</dd></div>`).join('')}</dl>
        ${links.length ? `<div class="lp__links">${links.map(([l, u]) => `<a href="${u}" target="_blank" rel="noopener">${l} ${ICON.out}</a>`).join('')}</div>` : ''}
      </aside>
    </div>
    ${rel.list.length ? `<section class="lp__related">
      <h2>${rel.byCategory ? `More in ${esc(it.category)}` : `More ${esc(k.label)}`}</h2>
      <p>${rel.byCategory ? `Other ${esc(k.label)} for the same job.` : `Other ${esc(k.label)} from the same registry.`}</p>
      <div class="rel">${rel.list.map((x) => { const verified = verifiedLabel(x); return `<a class="rel__card group" href="${related === '#item-' ? '#' + x.slug : pageHref(x)}">${markHTML(x)}<h3>${esc(x.title)}</h3>${verified ? `<span class="v">${ICON.check}${esc(verified)}</span>` : ''}<p>${esc(x.description)}</p><span class="rel__go">View listing ${ICON.chev}</span></a>`; }).join('')}</div>
    </section>` : ''}`;
}
function itemHTML(it) {
  const k = KIND[it.kind], verified = verifiedLabel(it);
  const headline = DATA?.discoveryCopy[it.slug] || firstSentence(it.description) || it.title;
  const meta = [
    `<span>${publisherByline(it, 'Unknown publisher')}</span>`,
    verified ? `<span class="v">${ICON.check}${esc(verified)}</span>` : '',
    it.version ? `<span class="mono">v${esc(it.version.replace(/^v/, ''))}</span>` : '',
  ].filter(Boolean).join('');
  const site = safeUrl(it.links?.website) || safeUrl(it.links?.docs) || safeUrl(it.links?.repository);
  const strip = listingStrip(it);
  const { prev, next } = stepOf(it);
  const step = (x, dir) => x ? `<a class="icon-btn" href="#${x.slug}" aria-label="${dir === 'prev' ? 'Previous' : 'Next'}: ${esc(x.title)}" title="${esc(x.title)}">${ICON[dir === 'prev' ? 'left' : 'right']}</a>` : `<span class="icon-btn" aria-disabled="true" style="opacity:.3">${ICON[dir === 'prev' ? 'left' : 'right']}</span>`;
  sheetSteps.innerHTML = step(prev, 'prev') + step(next, 'next');
  return `<div class="ls">
    <div class="ls__stage" data-sheet-stage>${listingStage(it)}</div>
    <div class="id ls__id">
      <span class="id__kicker">${esc(k.one)} · ${esc(it.category)}</span>
      <h2 class="id__name" id="sheet-title" tabindex="-1">${esc(it.title)}</h2>
      <div class="id__meta">${meta}</div>
    </div>
    <p class="ls__lede">${esc(headline)}</p>
    <div class="ls__act">
      ${addAction(it.slug)}
      ${engagementActions(it)}
      ${site ? `<a class="btn btn--ghost" href="${site}" target="_blank" rel="noopener">${esc(shortUrl(site).split('/')[0])} ${ICON.out}</a>` : ''}
    </div>
    ${strip.length ? `<dl class="ls__strip" style="--n:${strip.length}">${strip.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>` : ''}
    ${listingBody(it, { related: '#item-', lede: headline })}
    ${listingReport(it)}
  </div>`;
}

function jobHTML(j) {
  return `<div class="jobsheet">
    <span class="job__glyph">${glyph(j.glyph, 28)}</span>
    <h2 id="sheet-title" tabindex="-1">${esc(j.title)}</h2>
    <p>${esc(j.description)}</p>
    ${j.groups.map((g) => `<div class="grp"><h3>${esc(g.title)}</h3>${g.description ? `<p class="gdesc">${esc(g.description)}</p>` : ''}
      ${g.items.length ? rowsHTML(g.items.map((s) => BY_SLUG.get(s)).filter(Boolean), { mixed: true }) : '<p class="gap">Nothing in the Store does this yet.</p>'}</div>`).join('')}
  </div>`;
}

const openPage = $('[data-open-page]');
// While the sheet or the add card is open, everything else is inert. The overlays render inside <main> (the shell owns the
// page), so inerting <main> itself would freeze them too: inert every branch that holds no overlay instead.
function setBackgroundInert(on) {
  const overlays = [sheet, scrim, add].filter(Boolean);
  const walk = (node) => {
    for (const child of node.children) {
      if (overlays.includes(child)) continue;
      if (overlays.some((o) => child.contains(o))) walk(child);
      else child.inert = on;
    }
  };
  const main = $('main'); if (main) walk(main);
  const foot = $('.site-foot'); if (foot) foot.inert = on;
  $('.nav')?.toggleAttribute('inert', on);
}
function openSheet(html, crumbText, pageHref = null) {
  const wasOpen = sheetOpen();
  openPage.hidden = !pageHref; if (pageHref) openPage.href = pageHref;
  sheetBody.innerHTML = html;
  sheetBody.scrollTop = 0;
  armCopy(sheetBody);
  sheetArt?.destroy(); sheetArt = null;
  const st = sheetBody.querySelector('[data-sheet-stage]'); if (st) sheetArt = attachDots(st, { scene: 'listing', seed: seedOf(location.hash), theme: theme(), pitch: 5 });
  crumb.textContent = crumbText;
  if (!wasOpen) {
    returnFocus = document.activeElement;
    sheet.setAttribute('data-open', ''); scrim.setAttribute('data-open', '');
    lockScroll(true);
    setBackgroundInert(true);
  }
  requestAnimationFrame(() => (wasOpen ? sheetBody.querySelector('h2') : sheet)?.focus({ preventScroll: true }));
}
function closeSheet() {
  if (!sheetOpen()) return;
  sheet.removeAttribute('data-open'); scrim.removeAttribute('data-open');
  sheetArt?.destroy(); sheetArt = null;
  clearCommunityPreview();
  lockScroll(false);
  setBackgroundInert(false);
  const back = returnFocus && document.contains(returnFocus) ? returnFocus : null;
  back?.focus({ preventScroll: true });
}
function closeSheetViaHistory() {
  if (pushedFromPage) { pushedFromPage = false; history.back(); }
  else { history.replaceState(null, '', location.pathname + location.search); closeSheet(); }
}
sheetBody?.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#item-"]');
  if (a) { e.preventDefault(); history.replaceState(null, '', a.getAttribute('href')); route(); }
});
scrim?.addEventListener('click', closeSheetViaHistory);
addEventListener('click', (e) => { if (e.target.closest?.('[data-retry-listing]')) route(); });

function showListingRefusal(refusal, slug, page, signal) {
  showListingMessage(refusal.status === 'restricted'
    ? { title: 'This listing is restricted', description: refusal.reason }
    : { title: 'Listing not found', description: 'This listing is no longer available.' }, slug, page, signal);
}
// The catalog a listing that couldn't be read comes from; nothing when the index hasn't named it.
function listingSourceName(slug) {
  if (isCommunityStoreItemSlug(slug)) return 'Happier Community';
  const id = BY_SLUG.get(slug)?.sourceId;
  return DATA?.sources[id] ? sourceName(id) : '';
}
// Takes the listing's own place, on its page or in the overlay, so the link stays and Try again can read it again.
function showListingMessage({ title, description, retryable = false }, slug, page, signal) {
  const retry = retryable ? '<button class="btn btn--ghost" type="button" data-retry-listing>Try again</button>' : '';
  if (page) {
    closeSheet();
    showPage({ title, slug }, () => `<div class="empty"><h1 id="lp-title" tabindex="-1">${title}</h1>
      <p>${esc(description)}</p>${retry}<a class="btn btn--ghost" href="#store">Back to Store</a></div>`, signal);
  } else {
    showStore();
    sheetSteps.replaceChildren();
    openSheet(`<div class="empty"><h2 id="sheet-title" tabindex="-1">${title}</h2><p>${esc(description)}</p>${retry}</div>`, listingSourceName(slug));
  }
}

function reconcileListingIndex(surface, stageSelector, renderListing) {
  const stage = surface.querySelector(stageSelector);
  if (!stage) return;
  const active = document.activeElement;
  const focused = surface.contains(active);
  const template = document.createElement('template');
  template.innerHTML = renderListing();
  const replacementStage = template.content.querySelector(stageSelector);
  const isReport = node => node instanceof HTMLElement && node.hasAttribute('data-listing-report');
  const report = [...stage.parentNode.children].find(isReport);
  const children = [...replacementStage.parentNode.childNodes].filter(child => !report || !isReport(child));
  const stageIndex = children.indexOf(replacementStage);
  // Keep the live viewer and the visitor's report connected while listing facts change.
  for (const child of [...stage.parentNode.childNodes]) {
    if (child !== stage && child !== report) child.remove();
  }
  stage.before(...children.slice(0, stageIndex));
  stage.after(...children.slice(stageIndex + 1));
  armCopy(surface);
  if (focused && !active.isConnected) surface.querySelector('h1, h2')?.focus({ preventScroll: true });
  quietField();
}

let detailNavigation, reconcileColdListing;
async function route() {
  detailNavigation?.abort();
  reconcileColdListing = undefined;
  const hash = location.hash;
  const h = hash.slice(1);
  const kind = KINDS.find((item) => storeKindAnchor(item.id) === h);
  if (kind) {
    closeSheet();
    showStore();
    if (DATA) setKind(kind.id, { scroll: true });
    return;
  }
  const page = h.startsWith('page-');
  if (page || h.startsWith('item-')) {
    const communityItemId = readCommunityStoreListingPageSlugV1(hash);
    if (communityItemId === null) { closeSheet(); showStore(); return; }
    const slug = communityItemId === undefined ? (page ? 'item-' + h.slice(5) : h) : communityStoreItemSlug(communityItemId);
    const navigation = new AbortController();
    detailNavigation = navigation;
    let it;
    try {
      it = await storeData.detail(slug, navigation.signal);
    } catch {
      if (navigation.signal.aborted || location.hash !== hash) return;
      showListingMessage({ title: 'This listing couldn’t load', description: listingRefreshFailure, retryable: true },
        slug, page, navigation.signal);
      return;
    }
    if (navigation.signal.aborted || location.hash !== hash) return;
    if (it?.status) { showListingRefusal(it, slug, page, navigation.signal); return; }
    if (!it || !KIND[it.kind]) { closeSheet(); showStore(); return; }
    BY_SLUG.set(it.slug, it);
    const renderListing = () => page ? pageHTML(it) : itemHTML(it);
    if (!DATA) reconcileColdListing = () => {
      if (navigation.signal.aborted || location.hash !== hash) return;
      BY_SLUG.set(it.slug, it);
      reconcileListingIndex(page ? pageEl : sheetBody, page ? '[data-stage]' : '[data-sheet-stage]', renderListing);
    };
    if (page) {
      closeSheet();
      showPage(it, renderListing, navigation.signal);
      return;
    }
    showStore(); openSheet(renderListing(), KIND[it.kind].label, pageHref(it));
    mountLiveCommunityPreview(sheetBody.querySelector('[data-sheet-stage]'), it, false);
  } else if (h.startsWith('job-')) {
    if (!DATA) return;
    const j = DATA.jobs.find((x) => 'job-' + x.id === h);
    showStore(); if (j) openSheet(jobHTML(j), 'Browse by job'); else closeSheet();
  } else { closeSheet(); showStore(); }
}

function isBrowseRoute(hash) {
  const route = hash.slice(1);
  return !route || route === 'store' || KINDS.some((kind) => storeKindAnchor(kind.id) === route);
}

async function refreshCommunityBrowse(hash, { retryStatic = false } = {}) {
  const data = await storeData.index();
  if (location.hash !== hash) return;
  if (DATA && data.communityUnavailable) DATA = { ...DATA, communityUnavailable: true };
  else {
    applyStoreData(data);
    searchResults.clear();
    updateKindCounts();
  }
  input.placeholder = innerWidth < 560 ? `Search ${fmtN(DATA.total)} listings` : `Search ${fmtN(DATA.total)} apps, MCP servers, skills, agents…`;
  render();
  await refreshRows({ retryStatic: retryStatic && data.communityUnavailable, refreshCommunity: false });
}

view.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-retry-community]');
  if (!button || button.getAttribute('aria-busy')) return;
  button.setAttribute('aria-busy', 'true'); button.textContent = 'Trying…';
  if (button.hasAttribute('data-retry-static')) await refreshRows({ retryStatic: true });
  else await refreshCommunityBrowse(location.hash, { retryStatic: true }).catch(render);
  (view.querySelector('[data-retry-community]') ?? kindsEl.querySelector('[aria-pressed="true"]'))?.focus({ preventScroll: true });
});

addEventListener('hashchange', (e) => {
  const to = new URL(e.newURL).hash;
  if (to !== location.hash) return;
  const from = new URL(e.oldURL).hash;
  if (!/^#(item|job)-/.test(from) && /^#(item|job)-/.test(to)) pushedFromPage = true;
  route();
  if (isBrowseRoute(to)) {
    void refreshCommunityBrowse(to).catch(() => {});
  }
});

function trap(container, e) {
  const f = [...container.querySelectorAll('a[href],button:not([disabled]),input,[tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null || x === document.activeElement);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}
addEventListener('keydown', (e) => {
  if (addOpen()) { if (e.key === 'Escape') { e.preventDefault(); closeAdd(); } else if (e.key === 'Tab') trap(addCard, e); return; }
  if (sheetOpen()) { if (e.key === 'Escape') { e.preventDefault(); closeSheetViaHistory(); } else if (e.key === 'Tab') trap(sheet, e); }
});

/* ── Listing page: a standalone view per listing, routed by #page-… ────── */
const pageEl = $('[data-page]');
const storeEl = $('.store');
const pageHref = (it) => it.sourceId === HAPPIER_COMMUNITY_SOURCE_ID
  ? communityStoreListingPageUrlV1(it.itemId).hash
  : '#page-' + it.slug.replace(/^item-/, '');
let mode = 'store', storeScroll = 0;
const baseTitle = document.title;

function showStore() {
  if (mode === 'store') return Promise.resolve();
  clearCommunityPreview();
  mode = 'store';
  const swap = () => { storeEl.removeAttribute('data-mode'); pageEl.hidden = true; pageEl.innerHTML = ''; document.title = baseTitle; scrollTo(0, storeScroll); stageArt?.destroy(); stageArt = null; quietField(); };
  return transition(swap);
}
function showPage(item, renderListing, signal) {
  const { title, slug } = item;
  if (mode === 'store') storeScroll = scrollY;
  mode = 'page';
  const swap = () => {
    if (signal?.aborted) return;
    storeEl.setAttribute('data-mode', 'page');
    pageEl.hidden = false;
    pageEl.innerHTML = renderListing();
    document.title = `${title} · Happier Store`;
    scrollTo(0, 0);
    stageArt?.destroy();
    const stage = pageEl.querySelector('[data-stage]');
    stageArt = stage ? attachDots(stage, { scene: 'listing', seed: seedOf(slug), theme: theme(), pitch: 5 }) : null;
    mountLiveCommunityPreview(stage, item, true);
    quietField();
    pageEl.querySelector('#lp-title')?.focus({ preventScroll: true });
  };
  transition(swap);
}

const firstSentence = (t) => { const m = String(t || '').match(/^(.+?[.!?])(\s|$)/); return (m ? m[1] : String(t || '')).trim(); };
const code = (v) => `<code>${esc(v)}</code>`;
function doesList(it) {
  const out = [];
  if (it.kind === 'app') {
    out.push(`Deploys the ${code(it.itemId)} template with Docker Compose on a Machine you choose`);
    if (it.port) out.push(`Serves its web interface on port ${code(it.port)}`);
    if (it.tags?.length) out.push(`Covers ${esc(it.tags.slice(0, 4).join(', '))}`);
  }
  for (const r of it.reaches || []) {
    const v = r.value;
    const line = {
      'Hosted server': () => `Connects your Agents to the hosted server at ${code(shortUrl(v))}`,
      'npm package': () => `Runs from the npm package ${code(v)}`,
      'PyPI package': () => `Runs from the PyPI package ${code(v)}`,
      'Container image': () => `Runs from the container image ${code(v)}`,
      'NuGet package': () => `Runs from the NuGet package ${code(v)}`,
      'MCP bundle': () => `Runs from the MCP bundle ${code(v)}`,
      'Binary for': () => `Ships native builds for ${esc(v)}`,
      'Skill folder': () => `Adds the ${code(v)} skill folder to the Sessions you choose`,
      'Source': () => `Comes from ${code(v)} on GitHub`,
      'Contribution': () => `Registers the Provider ${code(v)} for compatible Agents`,
      'Recipe': () => `Installs with the Happier recipe ${code(v)}`,
      'Toolchain': () => `Installs with ${code(v)}`,
    }[r.label];
    out.push(line ? line() : `${esc(r.label)}: ${code(v)}`);
  }
  if (it.cli) out.push(`Can also be added from a terminal with the Happier CLI`);
  out.push('Asks you in the app before anything is installed');
  return out;
}

// Steps follow the list the listing was opened from; its position counts against that list's full size.
function stepOf(it) {
  if (!DATA) return { prev: null, next: null, i: 0, n: null };
  const v = viewOf(it.kind, state.kind === it.kind ? state.source : null);
  const list = v.rows.length ? v.rows : previewOf(it.kind); const i = list.findIndex(item => item.slug === it.slug);
  if (i < 0) return { prev: null, next: null, i: 0, n: null };
  return { prev: list[i - 1] || null, next: list[i + 1] || null, i, n: v.rows.length ? v.total : null };
}
function relatedOf(it) {
  const neighbors = DATA ? ofKind(it.kind).filter(x => x.slug !== it.slug) : [];
  const same = neighbors.filter(x => x.category === it.category);
  const kin = neighbors.filter(x => x.category !== it.category);
  return { list: [...same, ...kin].slice(0, 3), byCategory: same.length > 0 };
}

function pageHTML(it) {
  const k = KIND[it.kind];
  const verified = verifiedLabel(it);
  const headline = DATA?.discoveryCopy[it.slug] || firstSentence(it.description) || it.title;
  const { prev, next, i, n } = stepOf(it);
  const src = DATA?.sources[it.sourceId];
  const needs = it.kind === 'app' ? ['A Machine that can run Docker Compose; Happier can set one up'] : it.needs || [];
  const rel = relatedOf(it);
  const site = safeUrl(it.links?.website) || safeUrl(it.links?.docs) || safeUrl(it.links?.repository);
  const step = (x, dir) => x
    ? `<a class="lp__step lp__step--${dir} card-surface" href="${pageHref(x)}" aria-label="${dir === 'prev' ? 'Previous' : 'Next'}: ${esc(x.title)}" title="${esc(x.title)}">${ICON[dir === 'prev' ? 'left' : 'right']}</a>`
    : `<span class="lp__step lp__step--${dir} card-surface" aria-disabled="true">${ICON[dir === 'prev' ? 'left' : 'right']}</span>`;
  const links = [['Website', safeUrl(it.links?.website)], ['Repository', safeUrl(it.links?.repository)], ['Docs', safeUrl(it.links?.docs)]].filter((l) => l[1]);
  return `<nav class="lp__crumb" aria-label="Breadcrumb"><a href="#store">Store</a><span aria-hidden="true">/</span><a href="#${storeKindAnchor(it.kind)}">${esc(k.label)}</a><span aria-hidden="true">/</span><span aria-current="page">${esc(it.title)}</span></nav>
    <header class="lp__hero">
      ${step(prev, 'prev')}
      <div class="lp__main">
        <span class="lp__chip card-surface">${markHTML(it, 'mark--sm')}${esc(it.title)}</span>
        <h1 class="lp__title${headline.length > 72 ? ' lp__title--long' : ''}" id="lp-title" tabindex="-1">${esc(headline)}</h1>
        <p class="lp__sub"><span>${esc(k.one)} by ${publisherByline(it, 'an unstated publisher')}</span>${verified ? `<span class="v">${ICON.check}${esc(verified)}</span>` : ''}${n ? `<span class="mono tnum">${fmtN(i + 1)} of ${fmtN(n)}</span>` : ''}</p>
        <div class="lp__actions">
          ${addAction(it.slug)}
          ${engagementActions(it)}
          ${site ? `<a class="btn btn--ghost" href="${site}" target="_blank" rel="noopener">${esc(shortUrl(site).split('/')[0])} ${ICON.out}</a>` : ''}
        </div>
      </div>
      ${step(next, 'next')}
    </header>
    <div class="lp__stage card-surface" data-stage>${listingStage(it)}</div>
    ${listingBody(it, { lede: headline })}
    ${listingReport(it)}`;
}

addEventListener('keydown', (e) => {
  if (mode !== 'page' || sheetOpen() || addOpen() || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
  const dir = e.key === 'ArrowLeft' ? 'prev' : e.key === 'ArrowRight' ? 'next' : null;
  const a = dir && pageEl.querySelector(`a.lp__step--${dir}`);
  if (a) { e.preventDefault(); location.hash = a.getAttribute('href'); }
});

/* ── Add to Happier: links that open the app, which asks before installing ── */
const add = $('[data-add]');
const addCard = $('[data-add-card]');
const addOpen = () => add.hasAttribute('data-open');
const RINGS = [['happier', 'Stable'], ['happier-preview', 'Preview'], ['happier-dev', 'Dev']];
let addReturn = null, ring = 'happier';
const selection = (it) => encodeURIComponent(JSON.stringify(it.ref));
const addPath = (it) => it.ref?.type === 'botTemplate' ? 'plugins/bots' : `plugins/listing?selection=${selection(it)}`;
const universal = (it) => `https://cloud.happier.dev/${addPath(it)}`;
const custom = (it) => `${ring}://${addPath(it)}`;

// Phones open the app through its https link (iOS universal links and Android app links on cloud.happier.dev open the
// installed app; without it the same link shows the listing in the web app). Desktop browsers have no such link, so the
// desktop opens the app's own scheme directly and, when nothing takes over the window, says so and offers the download.
const onPhone = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
function addHTML(it, engagement) {
  const phone = onPhone();
  const heading = {
    like: `Like ${esc(it.title)} in Happier`,
    follow: 'Follow the creator in Happier',
  }[engagement] || `Add ${esc(it.title)} to Happier`;
  const lede = engagement
    ? `Open ${esc(it.title)} in Happier to ${engagement === 'like' ? 'like this listing' : 'follow its creator'} with your Account.`
    : `This opens Happier with ${esc(it.title)} ready to review. Nothing is installed until you confirm it in the app.`;
  return `<button class="icon-btn add__close" type="button" aria-label="Close" data-add-close>${ICON.close}</button>
    <div class="add__body"><div class="add__head">${markHTML(it)}<h2 id="add-title">${heading}</h2></div>
    <p class="add__lede">${lede}</p>
    ${phone
      ? `<a class="btn btn--solid add__primary" href="${universal(it)}">Open in Happier ${ICON.out}</a>
    <p class="add__hint">Opens the Happier app if it is installed on this phone; otherwise the listing opens in the web app. <button class="linkbtn" type="button" data-copy="${esc(universal(it))}"><span class="label">Copy link</span></button></p>`
      : `<a class="btn btn--solid add__primary" href="${custom(it)}" data-custom>Open in Happier ${ICON.out}</a>
    <div class="add__ring"><span>Release</span><span class="seg" role="group" aria-label="Release">${RINGS.map(([id, l]) => `<button type="button" data-ring="${id}" aria-pressed="${id === ring}">${l}</button>`).join('')}</span></div>
    <p class="add__hint" data-custom-note hidden role="status">Happier did not open on this computer. <a href="/download">Download Happier</a>, or <a href="${universal(it)}" target="_blank" rel="noopener">review it in the web app</a>.</p>
    <div class="add__part phone">
      <div class="qr" data-qr aria-hidden="true"></div>
      <div><h3>Continue on your phone</h3><p>Scan with the camera. The link opens Happier on your phone if it is installed.</p></div>
    </div>`}
    ${!engagement && it.cli ? `<div class="add__part"><h3>From a terminal</h3>
      <p>${it.kind === 'skill' ? 'Lists what the repository holds before you add anything.' : 'Adds the server with the Happier CLI.'}</p>
      <div class="cmd"><span>${esc(it.cli)}</span><button type="button" data-copy="${esc(it.cli)}" aria-label="Copy command"><span class="label">Copy</span></button></div></div>` : ''}
    </div>`;
}
function openAdd(it, from, engagement) {
  if (!it) return;
  addReturn = from || document.activeElement;
  addCard.innerHTML = addHTML(it, engagement);
  addCard.dataset.slug = it.slug;
  add.setAttribute('data-open', '');
  armCopy(addCard);
  // The OS takes the window (blur or hidden) when the app or its "Open Happier?" prompt answers the scheme; if neither
  // happens, the app is not installed for this release.
  addCard.querySelector('[data-custom]')?.addEventListener('click', () => {
    let left = false; const away = () => { left = true; };
    addEventListener('blur', away, { once: true }); document.addEventListener('visibilitychange', away, { once: true });
    setTimeout(() => { removeEventListener('blur', away); document.removeEventListener('visibilitychange', away); const n = addCard.querySelector('[data-custom-note]'); if (n) n.hidden = left; }, 1500);
  });
  addCard.querySelectorAll('[data-ring]').forEach((b) => b?.addEventListener('click', () => {
    ring = b.dataset.ring;
    addCard.querySelectorAll('[data-ring]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    const c = addCard.querySelector('[data-custom]'); if (c) c.href = custom(it);
  }));
  const qr = addCard.querySelector('[data-qr]'); if (qr) paintQR(qr, universal(it));
  requestAnimationFrame(() => addCard.querySelector('.add__primary').focus({ preventScroll: true }));
  if (!sheetOpen()) { lockScroll(true); setBackgroundInert(true); }
}
function closeAdd() {
  add.removeAttribute('data-open');
  if (!sheetOpen()) { lockScroll(false); setBackgroundInert(false); }
  addReturn?.focus?.({ preventScroll: true });
}

let qrLib = null;
function loadQR() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  return (qrLib ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    // Vendored from https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js
    // sha512-ZDSPMa/JM1D+7kdg2x3BsruQ6T/JpJo3jWDWkCZsP+5yVyp1KfESqLI+7RqB5k24F7p2cV7i2YHh/890y6P6Sw==
    s.src = '/r11/vendor/qrcode-generator-1.4.4.min.js';
    s.onload = () => (window.qrcode ? res(window.qrcode) : rej(new Error('qr'))); s.onerror = rej;
    document.head.append(s);
  }));
}
function paintQR(el, text) {
  loadQR().then((qrcode) => {
    const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
    const n = qr.getModuleCount(); let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    el.innerHTML = `<svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path fill="currentColor" d="${d}"/></svg>`;
  }).catch(() => { el.setAttribute('data-failed', ''); el.parentElement.style.gridTemplateColumns = '1fr'; });
}

let artTimer = 0;
addEventListener('resize', () => { clearTimeout(artTimer); artTimer = setTimeout(() => { featureArt?.set({ scene: innerWidth < 760 ? 'horizon' : 'rise' }); quietField(); }, 120); });

/* ── Boot ──────────────────────────────────────────────────────────────── */
route();
load().then(() => {
  paintKinds();
  input.placeholder = innerWidth < 560 ? `Search ${fmtN(DATA.total)} listings` : `Search ${fmtN(DATA.total)} apps, MCP servers, skills, agents…`;
  render();
  refreshRows();
  const d = fmtDate(DATA.snapshotAt);
  $('[data-snapshot]').textContent = `Listings from the public catalogue${d ? `, captured ${d}` : ''}.`;
  if (isBrowseRoute(location.hash) || location.hash.startsWith('#job-')) route();
  else reconcileColdListing?.();
  reconcileColdListing = undefined;
}).catch(() => {
  view.setAttribute('aria-busy', 'false');
  view.innerHTML = `<div class="empty"><h2>The Store couldn’t load</h2><p>The listing snapshot didn’t arrive. Reload to try again.</p><button class="btn btn--ghost" type="button" onclick="location.reload()">Reload</button></div>`;
});

})();
