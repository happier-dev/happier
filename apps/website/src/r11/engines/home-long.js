// The long home (the default): the room, the feature map, six chapters with the example day and its following line, the
// Bots, the same app on every screen, everything else, and the closing argument. It is the hub of the feature pages: every
// chapter header, ledger row, card and map entry leads to its page (features-index.js names them, page-data.js says which).
// Rendered before home.js wires the parts it owns. /?short=1 shows the short home instead (home-short.js).
import { isDark, reduced, onTheme, armReveals } from './lab-shim.js';
import { paintDotIcon, DOT_ICONS } from './doticon.js';
import { CHAPTERS, STOPS, STATIONS, TOOLS, SEAL, DEPTHS, HUES, LANDED } from './page-data.js';
import { screenOf, deviceHTML, deviceAr, cropStyle } from './phone.js';
import { GROUPS, FEATURES, featureHref } from './features-index.js';
import { paintPlate, castReady } from './plate-art.js';
import { paintFigs, armRise, armLook, resetLook, getCast } from './figures.js';
import { computeTopologyHTML, mountComputeTopology } from './compute-topology.js';
import { paintMarks } from './marks-r11.js';
import { journeyFigHTML, armJourneyFigs } from './journey-figs.js';

export const LONG = document.documentElement.dataset.home !== 'short';
// The exports other modules call; in the short home they do nothing.
const hooks = {};
export function setTrailActive(v) { hooks.setTrailActive?.(v); }
export function setDepth(id, opts) { hooks.setDepth?.(id, opts); }
export function paintNear() { hooks.paintNear?.(); }
export function armPage() { hooks.armPage?.(); }
export function setTool(id) { hooks.setTool?.(id); }

if (LONG) {
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const root = document.documentElement;
const theme = () => (isDark() ? 'dark' : 'light');
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const narrow = matchMedia('(max-width: 899px)');
const phoneW = () => innerWidth <= 720;

// A row whose capture landed takes the caption written for it.
CHAPTERS.forEach((ch) => ch.rows?.forEach((e) => { if (e.pic.landed && LANDED[e.pic.landed] && e.landedCap) e.cap = e.landedCap; }));

// ── Where each part leads: one quiet link style, named for its destination ────────────────────────────────────────────
const ARROW = '<svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const go = (href, text, cls = '') => `<a class="go ${cls}" href="${href}">${esc(text)}${ARROW}</a>`;
const PAGES = { store: ['/store', 'the Store'] };
const pageOf = (slug) => PAGES[slug] || (FEATURES[slug] ? [featureHref(slug), FEATURES[slug].label] : null);
const slugGo = (slug, cls = '') => { const p = pageOf(slug); return p ? go(p[0], `More on ${p[1]}`, cls) : ''; };
const chGo = (ch) => (ch.group ? go(`/features#${ch.group}`, `All of ${GROUPS.find((g) => g.id === ch.group).label}`, 'ch__go') : ch.page === 'why' ? go('/why', 'Why Happier', 'ch__go') : ch.page ? slugGo(ch.page, 'ch__go') : '');
// The same app on every screen: the session list and the open chat are the hero's, so the picker starts elsewhere.
const PAIR = TOOLS.filter((t) => t.id !== 'sessions' && t.id !== 'chat');

// ── Captures: real files only ───────────────────────────────────────────────────────────────────────────────────────
const REAL = '/r11/real/';
const WIN = [318 / 2880, 222 / 1800, 2244 / 2880, 1400 / 1800];
const inWin = ([x, y, w, h]) => [WIN[0] + x * WIN[2], WIN[1] + y * WIN[3], w * WIN[2], h * WIN[3]];
const cropVars = ([cx, cy, cw, ch], W = 2880, H = 1800) => ({ ar: (W * cw) / (H * ch), style: `--cx:${cx};--cy:${cy};--cw:${cw};--ch:${ch};--ar:${((W * cw) / (H * ch)).toFixed(4)}` });
const stemOf = (s, t) => (typeof s === 'string' ? s : s[t]);
const LAB = '/r11/assets/lab/';
const imgTag = (stem, alt = '') => { const per = typeof stem === 'object'; return `<img ${per ? `data-stem-dark="${stem.dark}" data-stem-light="${stem.light}"` : `data-stem="${stem}"`} src="${REAL}${stemOf(stem, theme())}-${theme()}.webp" alt="${esc(alt)}" loading="lazy" decoding="async">`; };
function shot(stem, box, alt, { phone = false } = {}) {
  // A phone is the one device of phone.js around the app's real screen; its ratio is the whole device's.
  if (phone) { const sc = screenOf(stem); return { html: deviceHTML(sc, `<div class="shot" style="${cropStyle(sc.crop, sc.ar)}">${imgTag(sc.file, alt)}</div>`), ar: deviceAr(sc) }; }
  const { style, ar } = cropVars(inWin(box || [0, 0, 1, 1]));
  return { html: `<div class="shot${phone ? ' shot--dev' : ''}" style="${style}">${imgTag(stem, alt)}</div>`, ar };
}
// The app window's width over its height (WIN), for a frame that pairs it with a phone (phone.css .dpair).
const WIN_AR = ((2880 * WIN[2]) / (1800 * WIN[3])).toFixed(4);
const win = (stem, alt, cls = '') => `<div class="win ${cls}"${/glass/.test(stem) ? ' data-bake' : ''}>${shot(stem, null, alt).html}</div>`;
const phoneEl = (stem, alt, cls = '') => `<div class="dev ${cls}">${shot(stem, null, alt, { phone: true }).html}</div>`;
const slotBox = (what) => `<div class="frag" style="--ar:1.6">${shot('session-view.hero', null, what || 'Happier workspace').html}</div>`;

// ── Figures: painted when near, from the app's own renderers (cast.js) ──────────────────────────────────────────────
const fig = (attrs) => `<span class="fig" ${attrs}></span>`;
const icon = (name, size, extra = '') => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"${extra}></canvas>`;
// The icon size of "Everything else you didn't know you needed", wherever a machine or tool stands in a row.
const EX_ICON_ATTRS = 'data-size="56" data-pitch="2.3"';
const exIcon = (name) => `<span class="fig"><canvas data-dot-icon="${name}" ${EX_ICON_ATTRS} aria-hidden="true"></canvas></span>`;

// ── The art behind every window ─────────────────────────────────────────────────────────────────────────────────────
const artCanvas = '<canvas class="art" aria-hidden="true"></canvas>';

// ── A chapter's parts ───────────────────────────────────────────────────────────────────────────────────────────────
const chHead = (ch, i, { h2, lede } = {}) => `<p class="ch__kick" data-reveal>${icon(ch.icon, 40)}</p>
  <div class="ch__top" data-quiet><h2 class="h2 ch__h" id="${ch.id}-h" data-reveal>${h2 || esc(ch.head)}</h2><div class="ch__side" data-reveal style="--i:1"><p class="lede ch__lede">${lede || esc(ch.lede)}</p>${chGo(ch)}</div></div>`;

function picLayer(e, inRow = false) {
  const p = e.pic.landed && LANDED[e.pic.landed] ? { real: LANDED[e.pic.landed], phone: true } : e.pic; // a capture that landed replaces the stand-in
  if (p.real && p.phone) { const s = shot(p.real, null, e.cap, { phone: true }); return { tall: true, html: `<div class="frag frag--dev" style="--ar:${s.ar.toFixed(4)}">${s.html}</div>` }; }
  // A capture that is not the standard app window (a dialog on its own canvas): `size` is its pixels, `crop` shares of the whole image.
  if (p.real && p.size) { const { style, ar } = cropVars(p.crop, p.size[0], p.size[1]); return { short: ar > 2, html: `<div class="frag" style="--ar:${ar.toFixed(4)}"><div class="shot" style="${style}">${imgTag(p.real, e.cap)}</div></div>` }; }
  if (p.real) {
    const s = shot(p.real, p.crop, e.cap);
    if (p.phoneReal && inRow) { const ph = shot(p.phoneStems || p.phoneReal, null, e.cap, { phone: true }); return { tall: narrow.matches, html: `<div class="frag only-wide" style="--ar:${s.ar.toFixed(4)}">${s.html}</div><div class="frag frag--dev only-narrow" style="--ar:${ph.ar.toFixed(4)}">${ph.html}</div>` }; }
    return { short: s.ar > 2, html: `<div class="frag" style="--ar:${s.ar.toFixed(4)}">${s.html}</div>` };
  }
  if (p.lab) { const { style, ar } = cropVars(p.crop, p.size[0], p.size[1]); return { short: ar > 2, html: `<div class="frag frag--lab" style="--ar:${ar.toFixed(4)}"><div class="shot" style="${style}"><img data-lab="${p.lab}" src="${LAB}${p.lab}-${theme()}.webp" alt="${esc(e.cap)}" loading="lazy" decoding="async"></div></div>` }; }
  if (p.code) return { cls: 'layer--stack', html: `<div class="codefig">${p.code.map(([c, n]) => `<code class="code">${esc(c)}</code>${n ? `<small>${esc(n)}</small>` : ''}`).join('')}</div>` };
  return { short: true, html: slotBox(p.slot, p.file) };
}
function rowHTML(ch, e, i, j) {
  const lay = picLayer(e, true);
  const notes = `<dl class="notes">${e.notes.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>${e.long ? `<p class="lg__long">${esc(e.long)}</p>` : ''}`;
  return `<li class="lg__row" id="${ch.id}-${j + 1}" data-j="${j}">
    <button class="lg__btn" type="button" data-pick="${ch.id}:${j}" aria-controls="${ch.id}-fig-${j}"><span class="lg__t">${esc(e.name)}</span><span class="lg__c">${esc(e.claim)}</span>
      <span class="lg__toggle" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span></button>
    ${e.slug ? `<p class="lg__go">${slugGo(e.slug)}</p>` : ''}<div class="lg__body">${notes}</div>
    <figure class="lg__fig" id="${ch.id}-fig-${j}"><div class="frame2"${lay.tall ? ' data-tall' : ''}${lay.short ? ' data-short' : ''}>${artCanvas}<div class="layer ${lay.cls || ''}" data-on>${lay.html}</div></div><figcaption class="cap"><span>${esc(e.cap)}</span></figcaption></figure>
  </li>`;
}
function ledgerHTML(ch, i) {
  if (!ch.rows) return '';
  return `<p class="runlist">${ch.rows.map((e, j) => `<a href="#${ch.id}-${j + 1}" data-open="${ch.id}:${j}">${esc(e.name)}</a>`).join(' &nbsp;·&nbsp; ')}</p>
  <div class="lg" data-ledger>
    <ol class="lg__rows">${ch.rows.map((e, j) => rowHTML(ch, e, i, j)).join('')}</ol>
    <div class="lg__proof"><figure class="lg__pfig"><div class="frame2">${artCanvas}${ch.rows.map((e, j) => { const l = picLayer(e); return `<div class="layer ${l.cls || ''}" data-layer="${j}"${j === 0 ? ' data-on' : ''}>${l.html}</div>`; }).join('')}</div><figcaption class="cap" aria-live="polite"><span data-proof-c>${esc(ch.rows[0].cap)}</span></figcaption></figure></div>
  </div>`;
}
function cardHTML(c, ch) {
  const body = `<div class="cd__text"><h3>${esc(c.t)}</h3><p>${esc(c.p)}</p>${c.slug ? slugGo(c.slug, 'cd__go') : ''}</div>`;
  if (c.moods) return `<article class="cd cd--face" id="card-${c.id}">${body}<div class="moods"><div class="moods__face"><canvas id="moodFace" aria-hidden="true"></canvas></div>
    <div class="moods__opts" role="group" aria-label="Show a mood"><button type="button" data-m="working">Working</button><button type="button" data-m="needsYou" aria-pressed="true">Needs you</button><button type="button" data-m="done">Done</button><button type="button" data-m="failed">Stuck</button></div></div></article>`;
  let inner = '';
  const got = c.landed && LANDED[c.landed];
  if (got) inner = /phone|popover/.test(got) ? `<div class="bleed bleed--dev">${shot(got, null, c.t, { phone: true }).html}</div>` : `<div class="bleed" style="--w:1122;--h:700">${shot(got, null, c.t).html}</div>`;
  else if (c.slot) inner = slotBox(c.slot, c.file);
  else if (c.crop) { const b = c.crop.box; const w = b[2] * 1122, h = b[3] * 700; inner = `<div class="bleed" style="--w:${Math.round(w)};--h:${Math.round(h)}">${shot(c.crop.real, b, c.t).html}</div>`; }
  else if (c.phone) inner = `<div class="bleed bleed--dev">${shot(c.phone, null, c.t, { phone: true }).html}</div>`;
  else if (c.marks) inner = `<div class="cd__marks">${c.marks.map((m) => fig(`data-mark="${m}" data-size="96" data-size-phone="72"`)).join('<i></i>')}</div>`;
  else if (c.icon) inner = `<div class="cd__marks">${icon(c.icon, 132, ' data-pitch="3.2" data-accent="0.7"')}</div>`;
  const stage = `<div class="cd__stage" data-palette="${c.palette || ch.palette}" data-disc="${(c.disc || [0.5, 0.3, 0.9]).join(',')}">${artCanvas}${inner}</div>`;
  return `<article class="cd${c.full ? ' cd--full' : ''}" id="card-${c.id}">${body}${stage}</article>`;
}
const cardsHTML = (ch) => (ch.cards?.length ? `<div class="cds" data-cards style="--n:${ch.cards.filter((c) => !c.full).length || 1}">${ch.cards.map((c) => cardHTML(c, ch)).join('')}</div>` : '');
const plate = (palette, disc, inner, cls = '') => `<figure class="pl ${cls}" data-palette="${palette}" data-disc="${disc}">${artCanvas}${inner}</figure>`;
const floor = (troupe, present, cls = '') => `<div class="floor"><div class="troupe ${cls}" aria-hidden="true">${troupe}</div><p class="present" data-quiet>${present}</p></div>`;

// ── Chapter moments: the backbone stays steady, each chapter gets a feature moment of its own ─────────────────────────
const MOMENT = {
  // Hand-off: a dot-language illustration of who is doing what, next to the real thing.
  together: (ch) => floor(`<span class="troupe__marks">${fig('data-mark="claude" data-size="36" data-size-phone="28"')}${fig('data-mark="codex" data-size="36" data-size-phone="28"')}${fig('data-mark="antigravity" data-size="36" data-size-phone="28"')}</span>${fig('data-person="you@happier" data-size="36" data-size-phone="28"')}${fig('data-bot="pip" data-mood="working" data-size="36" data-size-phone="28" data-look')}${fig('data-bot="cleo" data-mood="needsYou" data-size="36" data-size-phone="28" data-look')}`, 'Claude Code, Codex and Antigravity, with you, Pip and Cleo. <span>Pip is working.</span> <em>Cleo needs you.</em>')
    + plate(ch.palette, '0.26,0.06,0.6', `<div class="pl__in pl__in--tree">
      <div class="tree" id="tree" aria-hidden="true"><svg class="tree__lines" id="treeLines"></svg>
        <div class="tree__node tree__lead" data-n="lead">${fig('data-mark="claude" data-size="56" data-size-phone="44"')}<b>Claude Code leads</b></div>
        <div class="tree__node tree__a" data-n="a">${fig('data-mark="codex" data-size="44" data-size-phone="36"')}<b>Codex reviews</b></div>
        <div class="tree__node tree__b" data-n="b">${fig('data-mark="antigravity" data-size="44" data-size-phone="36"')}<b>Antigravity checks twice</b></div>
        <div class="tree__node tree__c" data-n="c">${fig('data-bot="fern" data-mood="done" data-size="44" data-size-phone="36" data-look')}<b>Fern writes it up</b></div>
      </div>
      ${win('delegated-work.hero.glass-strong', 'A lead agent creating a team of agents and collecting their results', 'only-wide')}
      ${phoneEl('session-handoff.hero-phone', 'One session asking another to review its work, on a phone', 'only-narrow dev--flow')}
    </div>`),
  // The pair: pick a job, the computer and the phone both change.
  everywhere: () => `<div class="pair" id="pair" data-reveal>
      <div class="pair__head" data-quiet><h3 class="m__t">The same app on every screen. <span class="soft">Every tool, one interface.</span></h3><div class="pair__opts" id="pairOpts" role="group" aria-label="What do you want to do">${PAIR.map((t, i) => `<button type="button" class="opt" data-tool="${t.id}" aria-pressed="${i === 0}">${esc(t.label)}</button>`).join('')}</div></div>
      ${plate('orchid', '0.5,0.08,0.72', `<div class="pl__in pl__in--pair dpair" id="pairStage" style="--har:${WIN_AR}"><div class="win dpair__win" id="pairWin" data-bake><div class="shot" id="pairWinShot"><img alt="" decoding="async"></div></div><div class="dev dpair__dev" id="pairPhone">${deviceHTML(screenOf(PAIR.find((t) => t.phone)?.phone || ''),'<div class="shot" id="pairPhoneShot"><img alt="" decoding="async"></div>')}</div><div class="win only-narrow" id="pairNarrowWin"><div class="shot" id="pairNarrowShot"><img alt="" decoding="async"></div></div></div>`)}
      <p class="pair__cap cap" aria-live="polite" id="pairCap"></p>
      <p class="pair__note">Every picture is a capture of the current app with demo data, never a mockup. Start coding anywhere, continue everywhere.</p>
    </div>`,
  team: (ch) => floor(`${fig('data-person="you@happier" data-size="44" data-size-phone="36"')}${fig('data-person="leo@northstar" data-size="44" data-size-phone="36"')}${fig('data-bot="cleo" data-size="48" data-size-phone="38" data-look')}${fig('data-person="jules@northstar" data-size="44" data-size-phone="36"')}${fig('data-bot="remy" data-size="48" data-size-phone="38" data-look')}`, 'You, Leo, Jules, Cleo and Remy. <span>Same thread.</span>')
    + plate(ch.palette, '0.76,0.1,0.62', `<div class="pl__in pl__in--side dpair" style="--har:${WIN_AR}">${win('team-members.glass-strong', 'A Team’s members in Settings: who is in Northstar Studio and what each person can do', 'dpair__win')}${phoneEl('machine-share.hero-phone', 'Who can use a machine, and what each person may do, on a phone', 'dev--over dpair__dev')}</div>`)
    + `<div class="wsa" data-reveal><div class="wsa__head" data-quiet><h3 class="m__t">Work starts anywhere. It all ends up here.</h3><div><p>An alert, an issue or a message becomes a session with the right agent, and the answer goes back where it came from.</p>${slugGo('channels')}</div></div>
      <ul class="wsa__list" aria-label="Where work comes from">${[['slack', 'Slack'], ['email', 'Email'], ['discord', 'Discord'], ['telegram', 'Telegram'], ['github', 'GitHub'], ['sentry', 'Sentry'], ['posthog', 'PostHog'], ['linear', 'Linear']].map(([m, n]) => `<li>${fig(`data-mark="${m}" data-size="56" data-size-phone="40"`)}<b>${n}</b></li>`).join('')}</ul></div>`,
  // Set once: the real library page, which says it in one line, and the machines standing under it.
  setup: (ch) => floor(`<span class="rig">${fig('data-bot="atlas" data-size="36" data-size-phone="30" data-look')}${exIcon('machines')}</span><span class="rig">${fig('data-bot="fern" data-size="36" data-size-phone="30" data-look')}${exIcon('terminal')}</span><span class="rig">${fig('data-bot="nova" data-size="36" data-size-phone="30" data-look')}${exIcon('cloud')}</span><span class="rig">${fig('data-person="you@happier" data-size="30" data-size-phone="26"')}${exIcon('phone')}</span>`, 'Three machines and your phone. <span>All set up already.</span>', 'troupe--rigs')
    + plate(ch.palette, '0.62,0.08,0.7', `<div class="pl__in pl__in--side dpair" style="--har:${WIN_AR}">${win('skills-library.glass-strong', 'Skills in Settings: four skills reach Claude and Codex on two machines', 'dpair__win')}${phoneEl('accounts.hero-phone', 'A Codex pool on a phone: what is left and who is active', 'dev--over dpair__dev')}</div>`),
};
// After the ledger: what a chapter adds beyond its rows.
// Bots: their own section. A Bot can have a machine of its own; Computer preview belongs to every session, a Bot's included.
const BOT_FACES = ['robot', 'cat', 'octopus', 'ufo', 'pup', 'ghost', 'crab', 'rocket'];
const botFace = (b) => `<span class="bsec__face"><img class="t-dark" src="/r11/assets/bots/${b}-dark.png" alt="" loading="lazy" decoding="async"><img class="t-light" src="/r11/assets/bots/${b}-light.png" alt="" loading="lazy" decoding="async"></span>`;
const AFTER = {
  together: () => `<section class="bsec" id="bots" aria-labelledby="bots-h">
      <div class="wsa__head" data-quiet><h3 class="m__t" id="bots-h" data-reveal>Bots with a face, a job <span class="soft">and a machine of their own.</span></h3><p data-reveal style="--i:1">Give a Bot its instructions, memory and skills, and a computer of its own to work on. Follow along, or take the controls, from your phone, desktop or browser.</p></div>
      <div class="bsec__faces" aria-hidden="true">${BOT_FACES.map(botFace).join('')}</div>
      ${plate('aurora', '0.7,0.1,0.66', `<div class="pl__in pl__in--side dpair" style="--har:${WIN_AR}">${win('bot-template.glass-strong', 'Release captain, a Bot shared as a template: what travels and what stays with you', 'dpair__win')}${phoneEl('computer.hero-phone', 'A machine’s real desktop, controlled from a phone', 'dev--over dpair__dev')}</div>`, 'bsec__pl')}
      <p class="cap bsec__cap">Release captain, a Bot shared as a template, and a machine’s real desktop on a phone.</p>
      <dl class="bsec__facts">
        <div><dt>Its own machine</dt><dd>Put a Bot on a VPS, a cloud VM or a spare desktop, set up with the tools it needs, and keep its work off your laptop.</dd></div>
        <div><dt>Computer use</dt><dd>Any session, a Bot’s included, can see the real desktop of its machine and use it. Watch it work, or take over whenever you like.</dd></div>
        <div><dt>Share it</dt><dd>Share a Bot as a template. Your memory, conversations, machines and sign-ins stay with you.</dd></div>
      </dl>
      ${slugGo('bots', 'bsec__go')}
    </section>`,
  // Where sessions run: the shared compute topology (the machines and teams pages draw the same map).
  setup: () => `<div class="wsa runany" id="run-anywhere" data-reveal><div class="wsa__head" data-quiet><h3 class="m__t">Run sessions anywhere. <span class="soft">Move them when you need to.</span></h3><div><p>Everyday work on your laptop, risky work in a local sandbox, long runs on a server you rent, a cloud sandbox for one session, or one server for your whole team. Leaving? Hand a live session to a server and close the lid.</p>${slugGo('machines')}</div></div>
      ${computeTopologyHTML({ id: 'home-ctp', initial: 'laptop' })}</div>
    <div class="shelfbox" id="toolbox"><div class="door__head" data-quiet><h3 class="m__t">Bring your whole toolbox.</h3><p>Skills, MCP servers, agents, providers and apps from every registry Happier reads, ready to add from the Store.</p></div>
      <div class="shelf" id="shelf" aria-hidden="true"></div>
      <div class="shelf__foot" data-quiet><a class="btn btn--solid" href="/store">Browse the Store <svg class="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a><p id="shelfCount"></p></div></div>`,
};

// ── The thread's stops ──────────────────────────────────────────────────────────────────────────────────────────────
const wantNote = () => '';
// A stop's side note: [icon, text, href?, link text?].
const stopNote = (s) => (s.note ? `<p class="stop__note">${icon(s.note[0], 28)}<span>${esc(s.note[1])}${s.note[2] ? ` ${go(s.note[2], s.note[3])}` : ''}</span></p>` : '');
const stopHead = (s) => `<div class="stop__head" data-quiet><p class="stamp"><i class="node" data-node></i><time>${s.time}</time></p><h3 class="stop__h">${s.face ? `<img class="face" data-face="${s.face}" src="${REAL}bots/${s.face}-${theme()}-256.png" alt="">` : ''}${esc(s.h)}</h3><p class="stop__p">${esc(s.p)}</p></div>`;
const pdisc = (s) => (s.align === 'end' ? '0.12,0.12,0.42' : s.align === 'start' ? '0.88,0.12,0.42' : '0.5,0.14,0.6');
function stopHTML(s) {
  const alt = `The Happier app: ${s.h}`;
  let body = '';
  if (s.kind === 'wide') {
    // A phone screen shows the window and, in front of its edge, the phone capture of the same moment (phone.css .dpair);
    // without one it keeps the whole window, never a chopped part of it.
    const narrowPic = s.phone ? phoneEl(s.phone, alt, 'dpair__dev') : '';
    const inset = s.inset ? `<div class="win win--inset only-wide" data-side="${s.inset.side || 'end'}">${shot(s.inset.real, s.inset.box, '').html}</div>` : '';
    body = stopHead(s) + plate(s.palette, pdisc(s), `<div class="pl__in pl__in--stop${s.phone ? ' dpair' : ''}" data-align="${s.align}"${s.phone ? ` style="--har:${WIN_AR}"` : ''}>${win(s.win, alt, s.phone ? 'dpair__win' : '')}${inset}${narrowPic}</div>`, 'pl--stop') + stopNote(s) + wantNote(s);
  }
  if (s.kind === 'duo') body = `<div class="duo">${stopHead(s)}${plate(s.palette, '0.5,0.12,0.8', `<div class="pl__in pl__in--tall">${phoneEl(s.phone, alt)}</div>`, 'pl--stop')}</div>${stopNote(s)}`;
  if (s.kind === 'alarm') body = `<div class="duo duo--alarm">${stopHead(s)}${plate(s.palette, '0.5,0.1,0.9', `<div class="pl__in pl__in--crop"><div class="win${s.phone ? ' only-wide' : ''}">${shot(s.crop.real, s.crop.box, alt).html}</div>${s.phone ? phoneEl(s.phone, alt, 'only-narrow dev--flow') : ''}</div>`, 'pl--stop')}</div>${wantNote(s)}`;
  // A step without a real capture yet: the figure journey-figs.js draws for it, framed like a window.
  if (s.kind === 'fig') body = stopHead(s) + plate(s.palette, pdisc(s), `<div class="pl__in pl__in--stop pl__in--fig" data-align="${s.align}">${journeyFigHTML(s.fig)}</div>`, 'pl--stop') + stopNote(s);
  if (s.kind === 'pair') body = stopHead(s) + plate(s.palette, '0.5,0.2,0.62', `<div class="pl__in pl__in--twin">${s.phones.map((p) => phoneEl(p, alt)).join('')}</div>`, 'pl--stop') + wantNote(s);
  return `<section class="stop${s.big ? ' stop--big' : ''}${s.needs ? ' stop--needs' : ''}${s.keep ? ' stop--keep' : ''}" id="stop-${s.id}" data-side="${s.side}" data-st="${s.st}" aria-label="${s.time}">${body}</section>`;
}
const threadHTML = () => `<div class="trail" id="trail"><div class="thread" id="thread" aria-hidden="true"></div>
    <header class="stop stop--intro" id="stop-intro" data-side="l" data-quiet><p class="stamp"><i class="node" data-node></i><span>One project, start to finish</span></p><h3 class="m__t m__t--big">Follow one checkout redesign from idea to live metrics.</h3><p class="stop__p">One fictional storefront, eight concrete handoffs. Coding stays at the center; every other step is optional.</p></header>
    ${STOPS.map(stopHTML).join('')}
    <div class="trail__end" id="trailEnd"><p data-quiet>From first conversation to post‑deploy diagnosis.</p><span class="trail__sub" data-quiet>All in one workspace, on your machines or with Happier Cloud keeping triggers awake.</span><div class="trail__gos"><a class="btn btn--solid" href="/use-cases">See concrete use cases${ARROW}</a><a class="btn btn--ghost" href="${featureHref('software-factory')}">See the software factory${ARROW}</a></div></div>
  </div>`;

// ── Yours: the seat, the proof, the table, the stack, the money ──────────────────────────────────────────────────────
const sealCol = (c) => `<div class="seal__col"><div class="seal__head">${icon(c.icon, 40)}<h3>${esc(c.title)}</h3></div><dl>${c.rows.map(([t, d]) => `<div><dt>${esc(t)}</dt><dd>${esc(d)}</dd></div>`).join('')}</dl></div>`;

// ── Render ──────────────────────────────────────────────────────────────────────────────────────────────────────────
CHAPTERS.forEach((ch, i) => {
  const page = $(`#${ch.id} [data-ch-body]`); if (!page) return;
  const sec = $(`#${ch.id}`); sec.dataset.hue = ch.hue;
  if (ch.id === 'yours') { $('#yoursKick').outerHTML = `<p class="ch__kick" data-reveal>${icon(ch.icon, 40)}</p>`; $('#sealTable').innerHTML = sealCol(SEAL.can) + sealCol(SEAL.cannot); $('#sealNote').textContent = SEAL.note; return; }
  page.innerHTML = chHead(ch, i) + (MOMENT[ch.id]?.(ch) || '') + (ch.id === 'production' ? threadHTML() : '') + ledgerHTML(ch, i) + cardsHTML(ch) + (AFTER[ch.id]?.() || '');
});
const ctpRoot = $('#run-anywhere'); if (ctpRoot) mountComputeTopology(ctpRoot);
armJourneyFigs($('#trail'));
// ── The capability map: the feature groups (features-index.js GROUPS), each with its job and its lead pages, then the two
// places Happier runs and one door to every feature. Everything is visible at once and nothing changes on arrival; phones
// show the same groups as short rows. Each chapter below keeps its own way in through the pill. ─────────────────────────
const leadHTML = (slug) => { const f = FEATURES[slug]; return `<li><a class="map__lead" href="${featureHref(slug)}">${icon(f.icon, 28)}<span><b>${esc(f.label)}</b><small>${esc(f.hint)}</small></span></a></li>`; };
const RUNS_ON = [
  { icon: 'server', title: 'On your own machines', say: 'Free and MIT licensed, on hardware you control.', href: featureHref('self-hosting') },
  { icon: 'cloud', title: 'On Happier Cloud', say: 'Happier runs the relay and your triggers, so nothing has to stay awake.', href: '/plans' },
];
$('#map').innerHTML = `<div class="map__groups">${GROUPS.map((g) => `<section class="map__col" aria-labelledby="map-${g.id}">
  <h3 class="map__t" id="map-${g.id}">${esc(g.label)}</h3><p class="map__say">${esc(g.say)}</p>
  <ul class="map__leads">${g.lead.map(leadHTML).join('')}</ul></section>`).join('')}</div>
  <div class="map__foot">${RUNS_ON.map((r) => `<a class="map__run" href="${r.href}">${icon(r.icon, 28)}<span><b>${esc(r.title)}</b><small>${esc(r.say)}</small></span></a>`).join('')}
  ${go('/features', 'Browse all features')}</div>`;

// ── The pill: which chapter, every chapter, how long you have ───────────────────────────────────────────────────────
const pill = $('#pill'), pillBtn = $('#pillBtn'), sheet = $('#pillSheet');
$('#pillList').innerHTML = CHAPTERS.map((ch) => `<a href="#${ch.id}" data-id="${ch.id}" style="--hue:var(--hue-${ch.hue})"><i class="patch"></i>${esc(ch.name)}</a>`).join('');
const pillLinks = $$('#pillList a');
const chapterById = new Map(CHAPTERS.map((c, i) => [c.id, { c, i }]));
let current = CHAPTERS[0].id;
function updatePill() { const { c } = chapterById.get(current); $('#pillLabel').textContent = c.name; pill.style.setProperty('--hue', `var(--hue-${c.hue})`); pillLinks.forEach((a) => a.toggleAttribute('data-on', a.dataset.id === current)); }
const spy = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { current = e.target.id; updatePill(); } }, { rootMargin: '-35% 0px -60% 0px' });
$$('.ch').forEach((s) => spy.observe(s));
const closeSheet = () => { sheet.hidden = true; pillBtn.setAttribute('aria-expanded', 'false'); };
pillBtn.addEventListener('click', () => { const open = sheet.hidden; sheet.hidden = !open; pillBtn.setAttribute('aria-expanded', String(open)); });
$('#pillList').addEventListener('click', closeSheet);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) { closeSheet(); pillBtn.focus(); } });
document.addEventListener('pointerdown', (e) => { if (!sheet.hidden && !pill.contains(e.target)) closeSheet(); });
let inChapters = false, inTrail = false;
const syncPill = () => { const on = inChapters && !inTrail; pill.toggleAttribute('data-show', on); if (!on) closeSheet(); guardRaf ||= requestAnimationFrame(guardPills); };
new IntersectionObserver(([e]) => { inChapters = e.isIntersecting; syncPill(); }, { rootMargin: '-40% 0px -50% 0px' }).observe($('#chapters'));
function setTrailActive(v) { inTrail = v; syncPill(); }

// ── The floating pills never sit on reading text or on a phone's screen. Positions are read once per layout, into page coordinates
// sorted by top; a scroll only searches that list, so it reads no layout. Desktop pictures may pass underneath; a phone is the proof
// at its own scale (its composer and tab bar are what the pills would cover), so a pill hides while words or a phone screen would. ──
const TEXT = 'main h2, main h3, main p, main dt, main dd, main b, main small, main pre, main figcaption, main .lg__t, main .lg__c, main .ex, main .ed-stop, main .opt, main .moods__opts button, main .own__list li, main .seat i, main code, main span, main .shell, main .cmd, main .btn';
const NOT_TEXT = '#hero, .lg__proof, .pl, .frame2, .cd__stage, .shelf, .pane, .labpanel, .tree, .fig';
let textBands = [], tallest = 0, textRead = 0;
function readText() {
  const y = scrollY; textBands = []; tallest = 0;
  for (const e of $$(TEXT)) { if (e.closest(NOT_TEXT)) continue; const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue; textBands.push([r.top + y, r.bottom + y, r.left, r.right]); if (r.height > tallest) tallest = r.height; }
  // Phone screens, except the ledger's sticky proof (it moves with the scroll and stays above the pills' band).
  for (const e of $$('main .iph__screen')) { if (e.closest('.lg__proof')) continue; const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue; textBands.push([r.top + y, r.bottom + y, r.left, r.right]); if (r.height > tallest) tallest = r.height; }
  textBands.sort((a, b) => a[0] - b[0]); guardPills();
}
const queueRead = () => { clearTimeout(textRead); textRead = setTimeout(readText, 240); };
const guarded = [pill, $('#horizon')].filter(Boolean); let guardRaf = 0;
const guardedRects = new WeakMap();
const invalidateGuardRects = () => { for (const el of guarded) guardedRects.delete(el); };
const readGuardRect = (el) => {
  let r = guardedRects.get(el);
  if (!r) { r = el.getBoundingClientRect(); if (r.width) guardedRects.set(el, r); }
  return r;
};
const hitsTextRect = (r) => {
  if (!r.width) return false;
  const top = r.top + scrollY - 8, bottom = r.bottom + scrollY + 8;
  let lo = 0, hi = textBands.length; while (lo < hi) { const m = (lo + hi) >> 1; if (textBands[m][0] < bottom) lo = m + 1; else hi = m; } // first band starting below the pill
  for (let k = lo - 1; k >= 0 && textBands[k][0] > top - tallest; k--) { const b = textBands[k]; if (b[1] > top && b[2] < r.right + 8 && b[3] > r.left - 8) return true; }
  return false;
};
const anyGuardedActive = () => guarded.some((el) => el.hasAttribute('data-show') && !(el === pill && !sheet.hidden));
function guardPills() {
  guardRaf = 0;
  const checks = [];
  for (const el of guarded) {
    if (!el.hasAttribute('data-show') || (el === pill && !sheet.hidden)) { checks.push([el, false]); continue; }
    checks.push([el, hitsTextRect(readGuardRect(el))]);
  }
  for (const [el, over] of checks) {
    if (over) el.setAttribute('data-over-text', '');
    else el.removeAttribute('data-over-text');
  }
}
addEventListener('scroll', () => { if (!guardRaf && anyGuardedActive()) guardRaf = requestAnimationFrame(guardPills); }, { passive: true });
addEventListener('resize', invalidateGuardRects, { passive: true });
new ResizeObserver(() => { invalidateGuardRects(); queueRead(); }).observe($('#chapters')); document.fonts?.ready.then(() => { invalidateGuardRects(); queueRead(); });

// ── Which entry's proof is showing. Nothing moves but the picture. ──────────────────────────────────────────────────
const picked = new Map();
function pick(id, j, { toggle = false } = {}) {
  const sec = $(`#${id}`); const { c } = chapterById.get(id);
  const was = picked.get(id); const next = toggle && narrow.matches && was === j ? -1 : j; picked.set(id, next);
  $$('.lg__row', sec).forEach((r) => r.toggleAttribute('data-on', +r.dataset.j === next));
  $$('.lg__btn', sec).forEach((b) => b.setAttribute('aria-pressed', String(b.closest('.lg__row').dataset.j == next)));
  swapPicture(id, sec, c, next);
  paintNear();
}
// The row answers the press at once; the picture changes at most every SWAP_GAP ms and always lands on the latest pick. Measured on the Mac:
// without this, six presses a second flipped a light window against the art at 4 flashes a second.
const SWAP_GAP = 420; const swapAt = new Map(), swapTimer = new Map();
function swapPicture(id, sec, c, next) {
  clearTimeout(swapTimer.get(id));
  const show = () => { swapAt.set(id, performance.now()); $$('[data-layer]', sec).forEach((l) => l.toggleAttribute('data-on', +l.dataset.layer === next)); if (next >= 0) $('[data-proof-c]', sec).textContent = c.rows[next].cap; };
  const wait = SWAP_GAP - (performance.now() - (swapAt.get(id) ?? -1e9));
  if (wait <= 0) show(); else swapTimer.set(id, setTimeout(show, wait));
}
CHAPTERS.forEach((c) => { if (c.rows) pick(c.id, 0); });
document.addEventListener('pointerdown', (ev) => { const b = ev.target.closest?.('[data-pick]'); if (b && ev.button === 0 && !narrow.matches) { const [id, j] = b.dataset.pick.split(':'); pick(id, +j); } });
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-pick]');
  if (b) {
    const [id, j] = b.dataset.pick.split(':'); if (root.dataset.depth === 'study') return;
    const row = narrow.matches ? $(`#${id}-${+j + 1}`) : null; const y = row?.getBoundingClientRect().top;
    pick(id, +j, { toggle: true });
    if (row && picked.get(id) >= 0 && y != null) { const d = row.getBoundingClientRect().top - y; if (d) scrollBy({ top: d, behavior: 'instant' }); }
    return;
  }
  const o = ev.target.closest('[data-open]');
  if (o) {
    ev.preventDefault(); const [id, j] = o.dataset.open.split(':');
    if (root.dataset.depth === 'skim') setDepth('read', { anchor: false });
    pick(id, +j);
    const target = narrow.matches || root.dataset.depth === 'study' ? $(`#${id}-${+j + 1}`) : $(`#${id} [data-ledger]`);
    target.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }); closeSheet();
  }
});

// ── How long you have. Changing depth keeps what you are reading exactly where it is on screen. ─────────────────────
const rendered = (el) => el.getClientRects().length > 0;
function anchorEl() {
  const line = innerHeight * 0.33; let best = null, bestD = Infinity;
  for (const el of $$('.lg__row, .ch h2, .ch .pl, .stop, .runlist, .cd')) { if (!rendered(el)) continue; const r = el.getBoundingClientRect(); if (r.bottom < 80 || r.top > innerHeight) continue; const d = r.top <= line && r.bottom >= line ? 0 : Math.min(Math.abs(r.top - line), Math.abs(r.bottom - line)); if (d < bestD) { best = el; bestD = d; } }
  return best;
}
function setDepth(id, { anchor = true } = {}) {
  const el = anchor ? anchorEl() : null; const y = el?.getBoundingClientRect().top;
  root.dataset.depth = id; try { localStorage.setItem('happier-lab-r6-depth', id); } catch {}
  $$('[data-depth-seg] input').forEach((r) => { r.checked = r.value === id; });
  $$('[data-depth-says]').forEach((p) => { p.textContent = DEPTHS.find((d) => d.id === id).says; });
  paintNear();
  if (!el) return;
  const sec = el.closest('.ch'); let target = el;
  if (!rendered(target)) target = el.classList.contains('lg__row') ? $('.runlist', sec) : $('.ch__top', sec);
  if (target && rendered(target)) { const d = target.getBoundingClientRect().top - y; if (Math.abs(d) > 1) scrollBy({ top: d, behavior: 'instant' }); }
}
let segN = 0;
$$('[data-depth-seg]').forEach((seg) => {
  const name = `depth-${segN++}`; seg.setAttribute('role', 'radiogroup');
  seg.innerHTML = DEPTHS.map((d) => `<label><input type="radio" name="${name}" value="${d.id}" aria-label="${esc(d.name)}"><span>${esc(d.label)}</span></label>`).join('');
  seg.addEventListener('change', (ev) => setDepth(ev.target.value));
});

// ── The pair: one line of jobs, the picture swaps ───────────────────────────────────────────────────────────────────
const pairEls = { win: $('#pairWinShot'), phoneBox: $('#pairPhone'), phone: $('#pairPhoneShot'), nar: $('#pairNarrowShot'), stage: $('#pairStage'), cap: $('#pairCap') };
const setShot = (el, stem, box, phone, alt) => {
  let style;
  if (phone) { const sc = screenOf(stem); stem = sc.file; style = cropStyle(sc.crop, sc.ar); el.closest('.iph').style.setProperty('--dev-ar', deviceAr(sc).toFixed(4)); }
  else style = cropVars(inWin(box || [0, 0, 1, 1])).style;
  el.setAttribute('style', style); const img = el.querySelector('img'); img.alt = alt; img.dataset.stem = stem; const src = `${REAL}${stem}-${theme()}.webp`; if (img.getAttribute('src') !== src) img.src = src; return img;
};
let tool = PAIR[0], pairToken = 0;
function applyTool(t) {
  const alt = `${t.label}, in the Happier app`;
  setShot(pairEls.win, t.win, null, false, alt);
  pairEls.phoneBox.hidden = !t.phone; if (t.phone) setShot(pairEls.phone, t.phone, null, true, `${alt}, on a phone`);
  // A phone screen shows the phone capture where one exists, otherwise the window itself.
  pairEls.stage.toggleAttribute('data-has-phone', !!t.phone);
  if (!t.phone) setShot(pairEls.nar, t.win, null, false, alt);
  pairEls.cap.innerHTML = `<i>${esc(t.label)}</i><span>${esc(t.p)}</span>`;
  queueRead(); // the pair's phone comes and goes with the job, so the pills' bands are read again
}
// The press answers at once; the picture changes the moment its files are decoded, with no fade. A fade through the art let quick presses flash the whole plate (measured: 5 per second at 4 presses per second).
function setTool(id) {
  tool = PAIR.find((t) => t.id === id) || PAIR[0]; $$('#pairOpts [data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool.id)));
  const t = tool, tk = ++pairToken, want = [t.win, t.phone && screenOf(t.phone).file].filter(Boolean).map((s) => { const i = new Image(); i.src = `${REAL}${s}-${theme()}.webp`; return i.decode().catch(() => {}); });
  Promise.all(want).then(() => { if (tk === pairToken) applyTool(t); });
}
$('#pairOpts').addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (b && b.getAttribute('aria-pressed') !== 'true') setTool(b.dataset.tool); });
applyTool(tool);

// ── Art: plate-art.js paints it (quiet, and toward the paper in light); each glass window bakes its own blurred slice ──
function paintArtHost(host) {
  const wide = host.classList.contains('pl'); const disc = (host.dataset.disc || '0.82,0.3,0.8').split(',').map(Number);
  if (innerWidth <= 720 && wide) { disc[0] = 0.5; disc[2] = Math.max(disc[2] * 1.6, 1.15); }
  const palette = host.dataset.palette || host.closest('[data-palette-for]')?.dataset.paletteFor || 'daybreak';
  paintPlate(host, { palette, disc, pitch: wide ? 5 : 4, calm: true, done: (c) => bake(host, c) });
}
let bakeScratchA = null, bakeScratchB = null;
function bake(host, art) {
  const sr = host.getBoundingClientRect(), k = art.width / sr.width;
  $$('.win[data-bake]', host).forEach((w) => {
    if (!w.getClientRects().length) return;
    let b = $(':scope > .win__bake', w); if (!b) { b = document.createElement('canvas'); b.className = 'win__bake'; b.setAttribute('aria-hidden', 'true'); const v = document.createElement('div'); v.className = 'win__veil'; w.prepend(b, v); }
    const r = w.getBoundingClientRect(); if (!r.width) return; const ins = 36, sx = (r.left - sr.left - ins) * k, sy = (r.top - sr.top - ins) * k, sw = (r.width + ins * 2) * k, sh = (r.height + ins * 2) * k;
    let from = art, fx = sx, fy = sy, fw = sw, fh = sh, w2 = Math.round(sw), h2 = Math.round(sh), flip = false;
    while (w2 > 48) {
      let t = flip ? (bakeScratchB ||= document.createElement('canvas')) : (bakeScratchA ||= document.createElement('canvas'));
      flip = !flip;
      w2 = Math.max(32, w2 >> 1); h2 = Math.max(20, h2 >> 1);
      if (t.width !== w2 || t.height !== h2) { t.width = w2; t.height = h2; }
      t.getContext('2d').drawImage(from, fx, fy, fw, fh, 0, 0, w2, h2);
      from = t; fx = 0; fy = 0; fw = w2; fh = h2;
    }
    if (b.width !== w2 || b.height !== h2) { b.width = w2; b.height = h2; }
    b.getContext('2d').drawImage(from, 0, 0);
  });
}
function artHosts() { return $$('.pl, .cd__stage, .frame2'); }
$$('.frame2').forEach((f) => { const ch = f.closest('.ch'); const c = CHAPTERS.find((x) => x.id === ch?.id); if (c) { f.dataset.palette = c.palette; f.dataset.disc = '0.82,0.3,0.8'; } });
const artIO = new IntersectionObserver((es) => { if (!getCast()) return; for (const e of es) if (e.isIntersecting) paintArtHost(e.target); }, { rootMargin: '140% 0px' });
const armArt = () => artHosts().forEach((h) => { artIO.unobserve(h); artIO.observe(h); });
function paintNear() { if (!getCast()) return; artHosts().forEach((h) => { const r = h.getBoundingClientRect(); if (r.width && r.bottom > -innerHeight * 1.4 && r.top < innerHeight * 2.4) paintArtHost(h); }); }

// ── The mood card: the same bot, four real faces. Press only: a face that changes under a passing pointer could flash. ──
let mood = 'needsYou';
const paintMood = () => { const c = $('#moodFace'), cast = getCast(); if (c && cast) cast.paintBot(c, 'cleo', { size: phoneW() ? 132 : 160, theme: theme(), mood }); };
$$('.moods__opts button').forEach((b) => b.addEventListener('click', () => { mood = b.dataset.m; $$('.moods__opts button').forEach((o) => o.setAttribute('aria-pressed', String(o === b))); paintMood(); }));

// ── Threads between the agents ──────────────────────────────────────────────────────────────────────────────────────
function drawTree() {
  const tree = $('#tree'), svg = $('#treeLines'); if (!tree) return; const b = tree.getBoundingClientRect(); if (!b.width) return; svg.setAttribute('viewBox', `0 0 ${b.width} ${b.height}`);
  const at = (n) => { const f = $(`[data-n="${n}"] .fig`, tree).getBoundingClientRect(); return { x: f.left + f.width / 2 - b.left, top: f.top - b.top, bottom: f.bottom - b.top }; };
  const L = at('lead'); let out = '';
  [['a', 0], ['b', 1.4], ['c', 2.8]].forEach(([n, d]) => { const p = at(n); const y0 = L.bottom + 28, y1 = p.top - 6, m = (y0 + y1) / 2; const dd = `M${L.x} ${y0} C${L.x} ${m} ${p.x} ${m} ${p.x} ${y1}`; out += `<path d="${dd}"/><path class="pulse" style="--d:${d}s" d="${dd}"/>`; });
  svg.innerHTML = out;
}
new IntersectionObserver((es) => { for (const e of es) root.style.setProperty('--tree-play', e.isIntersecting && !reduced() ? 'running' : 'paused'); }).observe($('#tree'));

// ── Hues and icons ──────────────────────────────────────────────────────────────────────────────────────────────────
function setHues() { const t = theme(); for (const [k, h] of Object.entries(HUES)) { root.style.setProperty(`--hue-${k}`, h[t]); root.style.setProperty(`--ink-${k}`, h.ink[t]); } }
function repaintTheme() {
  const t = theme(); setHues();
  $$('img[data-stem]').forEach((im) => { const s = `${REAL}${im.dataset.stem}-${t}.webp`; if (im.getAttribute('src') !== s) im.src = s; });
  $$('img[data-stem-dark]').forEach((im) => { im.src = `${REAL}${im.dataset[t === 'dark' ? 'stemDark' : 'stemLight']}-${t}.webp`; });
  $$('img[data-face]').forEach((im) => { im.src = `${REAL}bots/${im.dataset.face}-${t}-256.png`; });
  $$('img[data-lab]').forEach((im) => { im.src = `${LAB}${im.dataset.lab}-${t}.webp`; });
  paintFigs(); paintMood(); resetLook(); paintNear();
  const ctp = $('#run-anywhere [data-ctp]'); if (ctp) paintMarks(ctp, t);
}
setHues(); onTheme(repaintTheme);
let rz = 0, lastW = innerWidth; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (innerWidth === lastW) return; lastW = innerWidth; paintFigs(); paintMood(); drawTree(); paintNear(); }, 160); });

// ── Depth at start. A shared link can name it. ──────────────────────────────────────────────────────────────────────
const params = new URLSearchParams(location.search);
let startDepth = params.get('depth'); if (!DEPTHS.some((d) => d.id === startDepth)) { try { startDepth = localStorage.getItem('happier-lab-r6-depth'); } catch {} }
setDepth(DEPTHS.some((d) => d.id === startDepth) ? startDepth : 'read', { anchor: false });
updatePill();

function armPageLong() {
  armRise('.troupe, #lineup, .lineup--us, .perch'); armLook();
  castReady.then(() => { paintFigs(); paintMood(); armArt(); paintNear(); drawTree(); document.fonts?.ready.then(() => { drawTree(); paintNear(); }); });
}
// The long home shows every FAQ answer: the short home's "All 26 questions" disclosure stands open here.
$('.faq__more')?.setAttribute('open', '');
Object.assign(hooks, { setTrailActive, setDepth, paintNear, armPage: armPageLong, setTool });
import('./thread.js'); // the day's following line and its horizon dock; it reads the stops rendered above
}
