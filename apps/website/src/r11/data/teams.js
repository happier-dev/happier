// Round 11 · Teams & Sharing. Round 4 premium overhaul: top-lit glass cards (teams.css `.tg`), one showcase of everything a
// team can share (#share), a shared-session follow map with four levels (#follow), and a Team compute & cloud sandboxes
// diagram (#shared-compute). Credentials are shown both ways the product shares them: Brokered (the raw key stays on the
// custodian's Machine) and Direct encrypted share (a Saved Secret given to the recipient end to end encrypted).
// Zero Without/With contrast strip. Zero Gemini CLI (uses Antigravity). Zero SAML, SCIM, zero-knowledge or seat prices (links to /plans).
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { FOLLOW_LEVELS, followRoute } from '../engines/follow.js';
import * as A from '../engines/aui.js';
import { computeTopologyHTML, mountComputeTopology } from '../engines/compute-topology.js';
import { keyShareHTML } from '../engines/key-share.js';
import { reserveHTML } from '../engines/reserve.js';

/* ── Follow levels & Post update (#follow). Maya's shared session posts one update (the Talk sheet's Post update verb),
   then needs a decision, fails, finishes or just talks. Each teammate keeps their own level; routing comes from the shared
   follow engine's `followRoute` (the product's table). "Not following" is the state a shared session starts in. */
const FOLLOW_TEAM = {
  label: 'What happens in Maya’s session',
  source: { icon: 'sessions', title: 'Ship rc.2', sub: 'Maya’s session · shared with Northstar Studio' },
  events: [
    { id: 'update', kind: 'update_posted', seg: 'Post update', say: 'Maya posts one update.',
      card: `<div class="efl__talk"><div class="efl__verbs"><span>Send</span><span>Ask</span><span data-on>Post update</span></div>
        <p class="efl__mean">Everyone following this session hears it, at their own level.</p>
        <p class="efl__text">rc.2 is on TestFlight. Smoke tests pass on the iPhone 15 and Pixel 8; release notes are next.</p>
        <span class="efl__chip">Post update to followers</span></div>` },
    { id: 'decision', kind: 'needs_you', seg: 'Needs a decision', say: 'The agent stops for a decision.',
      card: `<div class="efl__msg"><span class="efl__av efl__av--agent" aria-hidden="true"><canvas data-mark="claude" data-size="18"></canvas></span><p><b>Claude Code</b><span>Build 412 passed every check. One choice before it goes out.</span></p></div>
        <div class="efl__card" data-tone="attention"><p><i></i>Needs a decision</p><p>Send rc.2 to the 38 external testers tonight, or keep it internal?</p></div>` },
    { id: 'failed', kind: 'failed_or_stopped', seg: 'A run fails', say: 'The smoke test fails.',
      card: `<div class="efl__card" data-tone="ember"><p><i></i>Failed</p><p>Smoke test on Pixel 8 · 2 of 9 checks failed after a fresh install.</p></div>` },
    { id: 'finished', kind: 'finished', seg: 'It finishes', say: 'The turn finishes.',
      card: `<div class="efl__card" data-tone="live"><p><i></i>Finished</p><p>rc.2 uploaded · release notes drafted for review.</p></div>` },
    { id: 'message', kind: 'message', seg: 'Just a message', say: 'An ordinary message lands.',
      card: `<div class="efl__msg"><span class="efl__av efl__av--agent" aria-hidden="true"><canvas data-mark="claude" data-size="18"></canvas></span><p><b>Claude Code</b><span>Bumped the build number to 413 and re-ran fastlane.</span></p></div>` },
  ],
  followers: [
    { av: 'JC', tone: 'live', name: 'Jules', sub: 'Responsible · Can steer', kind: 'person', level: 'important' },
    { av: 'AN', tone: 'sun', name: 'Ana', sub: 'Can steer · wants it all', kind: 'person', level: 'everything' },
    { av: 'BE', tone: 'azure', name: 'Ben', sub: 'Can view · Inbox only', kind: 'person', level: 'quiet' },
    { av: 'PR', tone: 'rose', name: 'Priya', sub: 'Can view · opens it when needed', kind: 'person', level: 'off' },
    { icon: 'subagents', name: 'Release lead', sub: 'Lead session · same Home · follows this one', kind: 'session', level: 'important' },
  ],
  note: 'Sharing never signs anyone up for notifications. Shared sessions start at Not following, each person picks a level, and following never changes who can open the session.',
};

const esc =(s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintIcons = (root) => root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
  const size = +c.dataset.size;
  const markup = DOT_ICONS[c.dataset.dotIcon];
  if (markup) paintDotIcon(c, markup, { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 });
});
const paintAll = (root) => { paintMarks(root, theme()); paintIcons(root); };
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

// 2x WebP exports in r11/media/teams/ (sanitized: zero personal names, zero hdev, zero purple 'new' pills).
const INVITES       = { r11: 'teams/invites',           size: [2880, 1880], crop: [1250, 150, 1360, 1220] };
const MEMBERS       = { r11: 'teams/members-roster',    size: [2880, 1880], crop: [712, 140, 1888, 1470] };
const TEAM_SETTINGS = { r11: 'teams/team-settings',     size: [2880, 1880], crop: [1250, 150, 1360, 1340] };
const AUTH_OIDC     = { r11: 'teams/auth-oidc',         size: [2880, 1880], crop: [1250, 720, 1360, 1030] };
const AUTH_ADMISSION = { r11: 'teams/auth-oidc',        size: [2880, 1880], crop: [1250, 150, 1360, 1290] };
const AUTH_WORKOS   = { r11: 'teams/auth-workos',       size: [2880, 1880], crop: [1250, 150, 1360, 900] };
const AUTH_DIR      = { r11: 'teams/auth-directory',    size: [2880, 1880], crop: [1250, 150, 1360, 1260] };
// Join card: the invitation panel only (right column of the capture), whole card with its buttons, nothing clipped.
const JOIN_CARD     = { r11: 'teams/join-card',         size: [2880, 1800], crop: [1600, 40, 1280, 1150] };
// Clean recapture (synthetic Team, no internal ids): the share sheet plus a little of the page around it.
const CRED_SHARE    = { r11: 'teams/cred-share',        size: [2880, 1880], crop: [840, 150, 1200, 760] };
const TEAM_SETUP    = { r11: 'teams/team-setup',        size: [2880, 3056], crop: [460, 1590, 1340, 920] };
const HOME_TILE     = { r11: 'teams/home-tile',         size: [2880, 1800], crop: [440, 120, 2000, 1480] };
const NEW_MEMBERS   = { r11: 'teams/new-members-admin', size: [2880, 2680], crop: [940, 1140, 1700, 1440] };
const TEAM_DEFAULTS = { r11: 'teams/team-defaults',     size: [2880, 1880], crop: [740, 100, 1900, 1300] };
const HOME_ADMIN    = { r11: 'teams/home-admin',        size: [2880, 1880], crop: [1290, 1110, 1240, 650] };

// Existing 2x lab/r11 visuals for reusable setups.
const BOT_TPL       = { r11: 'bots/tpl-setup',          size: [2880, 1880], crop: [540, 100, 1800, 1520] };
const WF_FLOW       = { r11: 'workflows/flow-F2-edit',  size: [2880, 1880], crop: [504, 0, 2376, 1880] };
const SHARE_SECRET  = { lab: 'secrets/share-secret',    size: [2880, 1880], crop: [540, 100, 1800, 1520] };
const SECRET_DETAIL = { lab: 'secrets/secret-detail',   size: [2880, 3000], crop: [540, 100, 1800, 1520] };

const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const listNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const verbFor = (names, one, many) => `${listNames(names)} ${names.length === 1 ? one : many}`;

/* ── Shared building blocks for the Teams demos: app avatars, level words, the Share sheet (real "Session access" copy) ─ */
const av = (ini, tone = '') => `<span class="tav"${tone ? ` data-tone="${tone}"` : ''} aria-hidden="true">${esc(ini)}</span>`;
const sw = (on, attrs = '') => `<span class="tsw" role="switch" aria-checked="${on}"${attrs ? ` ${attrs}` : ''}><i></i></span>`;

/* ── You can share almost everything (#share): every shareable kind, verified against docs accounts/session-sharing,
   team-credentials, teams and organize/artifacts. Picking a kind fills the Share sheet with its real levels. ───────── */
const P_MAYA = ['MP', 'sun', 'Maya Park', 'You'];
const SHARE_GROUPS = [
  { title: 'Live work', items: [
    { id: 'session', g: 'terminal', name: 'Sessions', levels: 'Can view · Can steer · Admin', head: 'm:claude', item: 'Fix checkout retries', sub: 'Claude Code · northstar/web',
      rows: [[...P_MAYA, 'Owner'], ['JC', 'live', 'Jules Chen', 'Responsible', 'Can steer'], ['MO', 'azure', 'Mobile', 'Group · 6 people', 'Can view'], ['NS', '', 'Northstar Studio', 'Team · 14 people', 'Can view']],
      extra: ['Jules can approve permission requests', false],
      note: 'Approving the agent’s tools is its own switch, person by person. A copied link grants nothing; public links are read-only.' },
    { id: 'discussion', g: 'hash', name: 'Discussions', levels: 'Can read · Can post', head: 'hash', item: 'Release plan for 2.4', sub: 'Discussion · 2 agents answer when asked',
      rows: [[...P_MAYA, 'Owner'], ['JC', 'live', 'Jules Chen', 'Invited', 'Can post'], ['NS', '', 'Northstar Studio', 'Team · 14 people', 'Can read']],
      note: 'A mention never grants permission. Each agent in the room keeps its own session, machine and approvals.' },
    { id: 'board', g: 'chart', name: 'Documents & boards', levels: 'Can read · Can edit · Admin', head: 'chart', item: 'Release health', sub: 'Board · 6 widgets',
      rows: [[...P_MAYA, 'Owner'], ['JC', 'live', 'Jules Chen', 'Person', 'Can edit'], ['NS', '', 'Northstar Studio', 'Team · 14 people', 'Can read']],
      note: 'Sharing a board shares its layout and widget names, never your connections or the data behind a widget.' },
  ] },
  { title: 'Compute', items: [
    { id: 'machine', g: 'monitor', name: 'Machines', levels: 'Can use · Can manage', head: 'monitor', item: 'build-box-01', sub: 'Ubuntu 24.04 · online',
      rows: [[...P_MAYA, 'Owner'], ['JC', 'live', 'Jules Chen', 'Own Linux user', 'Can use'], ['AR', 'azure', 'Alex Rivera', 'Person', 'Can manage'], ['SK', 'rose', 'Sam Kim', 'Guest · own Linux user', 'Can use']],
      note: 'For people you trust: each guest can get their own Linux user. For isolation, teammates launch a sandbox instead.' },
    { id: 'preset', g: 'layers', name: 'Sandbox presets', levels: 'Members may create', head: 'm:docker', item: 'web-ci', sub: 'Docker sandbox on the Team server',
      rows: [[...P_MAYA, 'Owner'], ['NS', '', 'Northstar Studio', 'Team · 14 people', 'May create']],
      note: 'Each sandbox belongs to the member who launched it, under the preset’s cap. The cloud token stays with Maya.' },
  ] },
  { title: 'Keys', items: [
    { id: 'account', g: 'sparkle', name: 'Model accounts', levels: 'Brokered · Direct', head: 'm:claude', item: 'Anthropic Team account', sub: 'Connected account · through Maya’s Mac',
      rows: [[...P_MAYA, 'Owner'], ['FE', 'live', 'Frontend', 'Group · 5 people', 'Can use'], ['SK', 'rose', 'Sam Kim', '100 requests a day', 'Can use']],
      note: 'Brokered: they run models with it and the key never leaves Maya’s Mac. Giving the key directly is optional, and the sheet says so.' },
    { id: 'secret', g: 'shield', name: 'Saved secrets', levels: 'Can use', head: 'shield', item: 'STAGING_STRIPE_KEY', sub: 'Saved secret · end-to-end encrypted',
      rows: [[...P_MAYA, 'Owner'], ['SK', 'rose', 'Sam Kim', 'Ready', 'Can use'], ['JC', 'live', 'Jules Chen', 'Preparing encrypted access', 'Can use']],
      note: 'This one gives them the value, encrypted end to end to their devices. Each person shows Ready before they can use it.' },
  ] },
  { title: 'How you work', items: [
    { id: 'workflow', g: 'workflow', name: 'Workflows & roles', levels: 'Can use · Can edit · Admin', head: 'workflow', item: 'Prepare a release', sub: 'Workflow · 4 steps',
      rows: [[...P_MAYA, 'Owner'], ['JC', 'live', 'Jules Chen', 'Person', 'Can edit'], ['NS', '', 'Northstar Studio', 'Team · 14 people', 'Can use']],
      note: 'Runs stay with whoever starts them. Prefer a snapshot? Send a copy instead.' },
    { id: 'profile', g: 'sliders', name: 'Launch profiles', levels: 'Can use · Can edit · Admin', head: 'sliders', item: 'web · staging', sub: 'Launch profile · 2 secret references',
      rows: [[...P_MAYA, 'Owner'], ['FE', 'live', 'Frontend', 'Group · 5 people', 'Can use']],
      note: 'A shared profile carries references to secrets, never their values. Sharing the secret itself is a separate choice.' },
    { id: 'source', g: 'folder', name: 'Project setups', levels: 'Can use', head: 'folder', item: 'northstar/web', sub: 'Project source · ports, scripts, presets',
      rows: [[...P_MAYA, 'Owner'], ['NS', '', 'Northstar Studio', 'Team · 14 people', 'Can use']],
      note: 'Teammates import the repo’s setup by link and review each update. Their own Git sign-in opens the repo.' },
    { id: 'bot', g: 'sparkle', name: 'Bot templates', levels: 'Make my own', head: 'sparkle', item: 'Visual review', sub: 'Bot template · triggers start paused',
      rows: [[...P_MAYA, 'Owner'], ['NS', '', 'Northstar Studio', 'Team · 14 people', 'Can use']],
      note: 'Teammates make their own copy and connect their own accounts: a template carries no credentials.' },
  ] },
];
const SHARE_ALL = SHARE_GROUPS.flatMap((g) => g.items);

function shareSheetHTML(k) {
  const rows = k.rows.map(([ini, tone, name, sub, level]) => `<li class="tss__row">${av(ini, tone)}<span class="tss__id"><b>${esc(name)}</b><small>${esc(sub)}</small></span><span class="tss__lv">${esc(level)}${level === 'Owner' ? '' : A.icon('chevD', 14)}</span></li>`).join('');
  const extra = k.extra ? `<div class="tss__sw"><span class="tss__id"><b>${esc(k.extra[0])}</b><small>Separate from Can steer · off</small></span>${sw(k.extra[1])}</div>` : '';
  return `<div class="tss__top"><span class="tss__mark">${k.head.startsWith('m:') ? A.mark(k.head.slice(2), 18) : A.icon(k.head, 18)}</span><span class="tss__t"><small>Share</small><b>${esc(k.item)}</b><span>${esc(k.sub)}</span></span></div>
    <p class="tss__search">${A.icon('search', 15)}<span>Search people, groups, or teams</span></p>
    <p class="tss__h">Has access</p>
    <ul class="tss__rows">${rows}</ul>
    ${extra}
    <p class="tss__note">${esc(k.note)}</p>
    <div class="tss__foot"><span>${A.icon('globe', 15)}Copy link</span><b>Done</b></div>`;
}

// The sheet keeps the height of its longest kind (engines/reserve.js), so picking another kind never resizes the demo; a
// shorter sheet keeps its Copy link and Done row at the bottom.
function shareCatalogHTML() {
  const groups = SHARE_GROUPS.map((g) => `<li class="tsc__grp"><p class="tsc__gt">${esc(g.title)}</p><ul class="tsc__items">${g.items.map((k) => `<li><button type="button" class="tsc__it" role="tab" aria-selected="${k.id === 'session'}" tabindex="${k.id === 'session' ? 0 : -1}" aria-controls="tsc-sheet" data-tsc="${k.id}">${A.icon(k.g, 17)}<span><b>${esc(k.name)}</b><small>${esc(k.levels)}</small></span></button></li>`).join('')}</ul></li>`).join('');
  return `<div class="tsc" data-tsc-root>
    <ol class="tsc__list" role="tablist" aria-label="What you can share">${groups}</ol>
    <div class="ed-plate tsc__stage" data-palette="sand" data-disc="0.62,0.22,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <div class="tss-hold ed-reserve"><div class="aui tss" id="tsc-sheet" role="tabpanel" aria-live="polite" data-tsc-sheet>${shareSheetHTML(SHARE_ALL[0])}</div>${reserveHTML(SHARE_ALL.map((k) => `<div class="aui tss">${shareSheetHTML(k)}</div>`), 'div')}</div>
    </div>
  </div>`;
}

function mountShareCatalog(sec) {
  const root = sec.querySelector('[data-tsc-root]');
  if (!root) return;
  const sheet = root.querySelector('[data-tsc-sheet]');
  const tabs = [...root.querySelectorAll('[data-tsc]')];
  const pick = (id, focus) => {
    const k = SHARE_ALL.find((x) => x.id === id) || SHARE_ALL[0];
    tabs.forEach((t) => {
      const on = t.dataset.tsc === k.id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    sheet.innerHTML = shareSheetHTML(k);
    if (!reducedMotion()) { sheet.classList.remove('is-in'); void sheet.offsetWidth; sheet.classList.add('is-in'); }
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => pick(t.dataset.tsc));
    t.addEventListener('keydown', (e) => {
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      pick(tabs[(i + d + tabs.length) % tabs.length].dataset.tsc, true);
    });
  });
}

/* ── Who can see, steer and use what (#grants): one row per thing, one column per person. Every share is its own grant
   (docs teams "Team membership, Machine access and Session sharing are separate grants"). ─────────────────────────── */
const GRANT_PEOPLE = [
  { id: 'maya', ini: 'MP', tone: 'sun', name: 'Maya', role: 'Owner · Team admin',
    say: 'Maya shared each thing on its own: the checkout session with the Team, build-box-01 with Jules and Sam, the Anthropic account through the broker. Jules’s private session stays Jules’s to share.' },
  { id: 'jules', ini: 'JC', tone: 'live', name: 'Jules', role: 'Member · Frontend',
    say: 'Jules steers Maya’s session, works on build-box-01, runs models on the Team account without ever seeing the key, holds the staging Stripe key as an encrypted share, and edits the release workflow.' },
  { id: 'ben', ini: 'BE', tone: 'azure', name: 'Ben', role: 'Member · Mobile',
    say: 'Ben follows Maya’s session through the Mobile Group and can use the Team account and the release workflow. Nothing else came along: no machine, no secrets.' },
  { id: 'sam', ini: 'SK', tone: 'rose', name: 'Sam', role: 'Guest · contractor',
    say: 'Sam, a guest, works on build-box-01 with a separate Linux user and runs models with a limit of 100 requests a day. Team sessions stay out of reach.' },
];
// cell: [word, tone] · tone: own | steer | use | view | none
const GRANT_ROWS = [
  { g: 'terminal', name: 'Fix checkout retries', kind: 'Maya’s session', cells: { maya: ['Owner', 'own'], jules: ['Can steer', 'steer'], ben: ['Can view', 'view'], sam: ['No access', 'none'] } },
  { g: 'terminal', name: 'Ship rc.2', kind: 'Jules’s private session', cells: { maya: ['No access', 'none'], jules: ['Owner', 'own'], ben: ['No access', 'none'], sam: ['No access', 'none'] } },
  { g: 'monitor', name: 'build-box-01', kind: 'Maya’s machine', cells: { maya: ['Owner', 'own'], jules: ['Can use', 'use'], ben: ['No access', 'none'], sam: ['Can use', 'use'] } },
  { g: 'sparkle', name: 'Anthropic Team account', kind: 'Model account · brokered', cells: { maya: ['Holds the key', 'own'], jules: ['Uses it · key hidden', 'use'], ben: ['Uses it · key hidden', 'use'], sam: ['100 requests a day', 'use'] } },
  { g: 'shield', name: 'STAGING_STRIPE_KEY', kind: 'Saved secret', cells: { maya: ['Owner', 'own'], jules: ['Has the value', 'steer'], ben: ['No access', 'none'], sam: ['No access', 'none'] } },
  { g: 'workflow', name: 'Prepare a release', kind: 'Workflow', cells: { maya: ['Admin', 'own'], jules: ['Can edit', 'steer'], ben: ['Can use', 'use'], sam: ['No access', 'none'] } },
];

function grantsHTML() {
  const pick = GRANT_PEOPLE.map((p, i) => `<button type="button" class="tgr__who" role="radio" aria-checked="${i === 1}" tabindex="${i === 1 ? 0 : -1}" data-tgr-p="${p.id}">${av(p.ini, p.tone)}<span><b>${esc(p.name)}</b><small>${esc(p.role)}</small></span></button>`).join('');
  const headCells = GRANT_PEOPLE.map((p) => `<span class="tgr__ch" data-col="${p.id}">${av(p.ini, p.tone)}<b>${esc(p.name)}</b></span>`).join('');
  const rows = GRANT_ROWS.map((r) => `<li class="tgr__row"><span class="tgr__thing">${A.icon(r.g, 16)}<span><b>${esc(r.name)}</b><small>${esc(r.kind)}</small></span></span>${GRANT_PEOPLE.map((p) => { const [w, t] = r.cells[p.id]; return `<span class="tgr__cell" data-col="${p.id}" data-t="${t}"><i aria-hidden="true"></i><span>${esc(w)}</span></span>`; }).join('')}</li>`).join('');
  return `<div class="tgr" data-tgr data-on="jules">
    <div class="tgr__pick" role="radiogroup" aria-label="Show what each person can do">${pick}</div>
    <div class="aui tgr__grid">
      <div class="tgr__hrow"><span class="tgr__ch tgr__ch--thing">What is shared</span>${headCells}</div>
      <ul class="tgr__rows">${rows}</ul>
    </div>
    <p class="tgr__say ed-reserve"><span aria-live="polite" data-tgr-say>${esc(GRANT_PEOPLE[1].say)}</span>${reserveHTML(GRANT_PEOPLE.map((p) => esc(p.say)))}</p>
  </div>`;
}

function mountGrants(sec) {
  const root = sec.querySelector('[data-tgr]');
  if (!root) return;
  const btns = [...root.querySelectorAll('[data-tgr-p]')];
  const say = root.querySelector('[data-tgr-say]');
  const pick = (id, focus) => {
    const p = GRANT_PEOPLE.find((x) => x.id === id) || GRANT_PEOPLE[1];
    root.dataset.on = p.id;
    btns.forEach((b) => {
      const on = b.dataset.tgrP === p.id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    say.textContent = p.say;
  };
  btns.forEach((b, i) => {
    b.addEventListener('click', () => pick(b.dataset.tgrP));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      pick(btns[(i + d + btns.length) % btns.length].dataset.tgrP, true);
    });
  });
  root.querySelectorAll('.tgr__ch[data-col], .tgr__cell').forEach((c) => c.addEventListener('click', () => pick(c.dataset.col)));
}

/* ── Run agents together, approvals stay yours (#together): one shared session seen as each person. Levels and the
   separate approval switch follow docs accounts/session-sharing ("Can view", "Can steer", "Admin", permission-approval
   delegation); a Can view collaborator who tries to send is asked to request Can steer. ─────────────────────────── */
const TOG_PEOPLE = [
  { id: 'maya', ini: 'MP', tone: 'sun', name: 'Maya Park', short: 'Maya', level: 'Owner', via: 'Started this session' },
  { id: 'jules', ini: 'JC', tone: 'live', name: 'Jules Chen', short: 'Jules', level: 'Can steer', via: 'Responsible' },
  { id: 'ben', ini: 'BE', tone: 'azure', name: 'Ben Okafor', short: 'Ben', level: 'Can view', via: 'Through the Mobile Group' },
];

// The approval card's actions and the composer change with the seat. Each keeps the height of its tallest variant
// (engines/reserve.js), so switching seats never resizes the demo on any width.
function togAskBody(viewer, delegated) {
  const can = viewer === 'maya' || (viewer === 'jules' && delegated);
  const who = delegated ? 'Maya or Jules' : 'Maya';
  return can
    ? `<div class="ttg__btns"><span class="ttg__b ttg__b--go">Allow once</span><span class="ttg__b">Always allow</span><span class="ttg__b">Deny</span></div>`
    : `<p class="ttg__wait">${A.icon('shield', 14)}<span>Waiting for ${who} to approve. You can keep reading and ${viewer === 'jules' ? 'queue a follow-up' : 'follow along'}.</span></p>`;
}

function togComposerBody(viewer) {
  if (viewer === 'ben') return `<div class="ttg__locked"><span>${A.icon('eye', 15)}You can view this session</span><span class="ttg__b">Request Can steer</span></div>`;
  return A.composer({ placeholder: viewer === 'jules' ? 'Queue a follow-up for Claude Code…' : 'Reply to Claude Code…', chips: [{ g: 'm:claude', label: 'Claude Sonnet' }, { g: 'shield', label: 'Ask first' }] });
}

const TOG_SEATS = ['maya', 'jules', 'ben'];

function togAsk(viewer, delegated) {
  const can = viewer === 'maya' || (viewer === 'jules' && delegated);
  const every = TOG_SEATS.flatMap((v) => [false, true].map((d) => togAskBody(v, d)));
  return `<div class="ttg__ask" data-can="${can}">
    <p class="ttg__ah">${A.icon('terminal', 15)}<b>Run a command</b><span>Claude Code is waiting</span></p>
    <code>pnpm test checkout --retries=3</code>
    <div class="ed-reserve">${togAskBody(viewer, delegated)}${reserveHTML(every, 'div')}</div>
  </div>`;
}

function togComposer(viewer) {
  return `<div class="ed-reserve ttg__comp">${togComposerBody(viewer)}${reserveHTML(TOG_SEATS.map(togComposerBody), 'div')}</div>`;
}

function togWindowHTML(viewer, delegated) {
  const face = `<span class="ttg__face" title="Viewing now">${TOG_PEOPLE.map((p) => av(p.ini, p.tone)).join('')}<small>3 here</small></span>`;
  return `${A.head({ mark: 'm:claude', title: 'Fix checkout retries', sub: 'northstar/web · build-box-01', pill: { tone: 'needs', text: 'Needs approval' }, extra: face })}
    <div class="aui-feed"><div class="aui-feed__in">
      ${A.you('Make checkout retry with backoff, three tries at most.', 'Maya Park')}
      ${A.say('Added exponential backoff to <code>retryCheckout</code> and capped it at three attempts.')}
      ${A.you('Also cover the 502 the payments proxy sends.', 'Jules Chen')}
      ${A.say('Good catch. The 502 now retries too. Running the checkout tests.')}
      ${togAsk(viewer, delegated)}
    </div></div>
    ${togComposer(viewer)}`;
}

export function togetherHTML() {
  const seg = TOG_PEOPLE.map((p, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-ttg-v="${p.id}">${esc(p.short)} · ${esc(p.level)}</button>`).join('');
  const rows = TOG_PEOPLE.map((p) => `<li class="ttg__row" data-ttg-row="${p.id}"${p.id === 'maya' ? ' data-me' : ''}>${av(p.ini, p.tone)}<span class="tss__id"><b>${esc(p.name)}</b><small>${esc(p.via)}</small></span><span class="tss__lv">${esc(p.level)}</span>${p.id === 'jules' ? `<div class="ttg__del"><span class="tss__id"><b>Can approve permission requests</b><small>A separate switch for each person</small></span><button type="button" class="tsw" role="switch" aria-checked="false" aria-label="Jules can approve permission requests" data-ttg-del><i></i></button></div>` : ''}</li>`).join('');
  return `<div class="ttg" data-ttg>
    <div class="ttg__top" data-quiet><span class="ttg__as">See it as</span><div class="seg" role="radiogroup" aria-label="See the session as">${seg}</div></div>
    <div class="ed-plate ttg__stage" data-palette="sand" data-disc="0.38,0.24,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <div class="ttg__map">
        <div class="aui ttg__win" data-ttg-win>${togWindowHTML('maya', false)}</div>
        <aside class="aui ttg__acc" aria-label="Session access">
          <p class="ttg__acch"><b>Session access</b><small>Viewing now: Maya, Jules and Ben</small></p>
          <ul class="ttg__rows">${rows}</ul>
          <dl class="ttg__key">
            <div><dt>Can view</dt><dd>Reads along live, nothing more</dd></div>
            <div><dt>Can steer</dt><dd>Sends prompts and queues follow-ups</dd></div>
            <div><dt>Admin</dt><dd>Also manages who has access</dd></div>
          </dl>
        </aside>
      </div>
    </div>
    <p class="ttg__status ed-reserve"><span aria-live="polite" data-ttg-status>${esc(TOG_SAY.maya(false))}</span>${reserveHTML(TOG_PEOPLE.flatMap((p) => [false, true].map((d) => esc(TOG_SAY[p.id](d)))))}</p>
  </div>`;
}

const TOG_SAY = {
  maya: (d) => `Maya started the session, so the approval comes to Maya${d ? ', and to Jules once Jules’s switch is on' : ''}. Everyone else keeps working while it waits.`,
  jules: (d) => (d ? 'Jules’s approval switch is on, so Jules can allow the command directly.' : 'Jules can steer: sending prompts and queueing follow-ups, while the approval waits for Maya. Turn on Jules’s switch to hand it over.'),
  ben: () => 'Ben can view: every turn arrives live, read only. To write, Ben asks Maya for Can steer.',
};

export function mountTogether(sec) {
  const root = sec.querySelector('[data-ttg]');
  if (!root) return;
  const win = root.querySelector('[data-ttg-win]');
  const status = root.querySelector('[data-ttg-status]');
  const del = root.querySelector('[data-ttg-del]');
  const segs = [...root.querySelectorAll('[data-ttg-v]')];
  let viewer = 'maya';
  let delegated = false;
  const paint = () => {
    win.innerHTML = togWindowHTML(viewer, delegated);
    root.querySelectorAll('[data-ttg-row]').forEach((r) => r.toggleAttribute('data-me', r.dataset.ttgRow === viewer));
    del.setAttribute('aria-checked', String(delegated));
    status.textContent = TOG_SAY[viewer](delegated);
  };
  const pick = (id, focus) => {
    viewer = id;
    segs.forEach((b) => {
      const on = b.dataset.ttgV === id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    paint();
  };
  segs.forEach((b, i) => {
    b.addEventListener('click', () => pick(b.dataset.ttgV));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      pick(segs[(i + d + segs.length) % segs.length].dataset.ttgV, true);
    });
  });
  del.addEventListener('click', () => { delegated = !delegated; paint(); });
  paint();
}

/* ── Team visibility (#team-sessions): the Team Sessions route lists shared work the viewer may open, with who is
   responsible and each person's level (apps/ui app/(app)/teams/[teamId]/sessions.tsx). Opening the first row shows its
   Session Discussion's decision. Both views share one grid cell, so opening one never resizes the card. ─────────── */
const TTS_ROWS = [
  { g: 'm:claude', title: 'Fix checkout retries', sub: 'Responsible: Jules Chen · Can steer', meta: 'Running', open: true },
  { g: 'm:codex', title: 'Audit Stripe webhooks', sub: 'Responsible: Priya Nair · Can view', meta: 'Running' },
  { g: 'm:claude', title: 'Release 2.4 notes', sub: 'Responsible: Maya Park · Can view', meta: 'Idle' },
];
function teamSessionsHTML() {
  const rows = TTS_ROWS.map((r) => (r.open
    ? `<li class="aui-row tts__row"><button type="button" class="tts__hit" data-tts-open aria-expanded="false" aria-controls="tts-disc" aria-label="Open the Discussion beside ${esc(r.title)}"></button><span class="aui-row__g">${A.mark(r.g.slice(2), 18)}</span><span class="aui-row__t"><b>${esc(r.title)}</b><small>${esc(r.sub)}</small></span><span class="aui-row__meta">${esc(r.meta)}</span><span class="tts__disc">${A.icon('chat', 14)}Discussion</span><span class="aui-row__chev">${A.icon('chevR', 14)}</span></li>`
    : A.row({ g: r.g, title: esc(r.title), sub: esc(r.sub), meta: esc(r.meta) }))).join('');
  const list = A.sheet('Team sessions', 'Northstar Studio · shared work you can open', A.group({ title: 'Active now', rows: [rows] }));
  const disc = A.sheet('Fix checkout retries', 'Session Discussion · Jules, Priya and Claude Code', `
    ${A.group({ title: 'Decided here', rows: [
      A.row({ g: 'check', title: 'Keep retry backoff at 30s', sub: 'Agreed by Jules Chen and Priya Nair' }),
      A.row({ g: 'm:claude', title: 'Claude Code', sub: 'The backoff test passes at 30s on staging.', meta: '10:42' }),
    ] })}
    <div class="aui-acts"><button type="button" class="aui-btn aui-btn--text" data-tts-back>Back to Team sessions</button></div>`);
  return `<div class="tts" data-tts>
    <div class="ed-plate tts__stage" data-palette="sand" data-disc="0.42,0.22,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <div class="tts__cell"><div class="tts__view" data-tts-list>${list}</div><div class="tts__view" id="tts-disc" data-tts-disc inert>${disc}</div></div>
    </div>
    <p class="tts__more"><span>Shared work only: private sessions never appear here.</span><a class="ed-quiet" href="/features/discussions">See Discussions <span class="arrow" aria-hidden="true">→</span></a></p>
  </div>`;
}
function mountTeamSessions(sec) {
  const root = sec.querySelector('[data-tts]');
  if (!root) return;
  const open = root.querySelector('[data-tts-open]');
  const back = root.querySelector('[data-tts-back]');
  const list = root.querySelector('[data-tts-list]');
  const disc = root.querySelector('[data-tts-disc]');
  const show = (on) => {
    root.toggleAttribute('data-open', on);
    open.setAttribute('aria-expanded', String(on));
    disc.inert = !on;
    list.inert = on;
    (on ? back : open).focus({ preventScroll: true });
  };
  open.addEventListener('click', () => show(true));
  back.addEventListener('click', () => show(false));
}

/* ── Share keys if you want to (#keys): brokered (the raw key stays on the custodian's Machine; the default for new
   credentials) or a direct share of a Saved Secret, encrypted end to end (docs team-credentials). ───────────────────── */
function keysHTML() {
  return keyShareHTML({
    modes: [
      { id: 'brokered', label: 'Brokered', tag: 'Brokered · the default', title: 'They use it, they never see it', sub: 'For model accounts and API keys',
        flow: [
          { fig: A.icon('monitor', 18), title: 'Maya’s Mac', sub: 'Anthropic Team account · the key lives here', val: 'Stays here', valHTML: A.icon('shield', 12) },
          { link: 'requests in · answers out' },
          { fig: A.icon('sliders', 18), title: 'Happier broker', sub: 'Allowed models · reasoning effort · per-person limits', hub: true },
          { link: 'model replies only' },
          { fig: av('JC', 'live'), title: 'Jules’s session', sub: 'Runs Claude Sonnet on the Team account', val: 'sk-ant-•••• never shown', valKind: 'hidden' },
        ],
        facts: ['The key never leaves the machine that holds it', 'Models, effort and limits are checked on every request', 'Remove someone and their next request stops'] },
      { id: 'direct', label: 'Direct encrypted share', tag: 'Direct encrypted share', title: 'Give them the value', sub: 'For a key someone must paste or run themselves',
        flow: [
          { fig: A.icon('shield', 18), title: 'Saved secret', sub: 'STAGING_STRIPE_KEY · encrypted on your device', val: 'E2EE' },
          { link: 'sealed for each person' },
          { fig: A.icon('globe', 18), title: 'Your Home', sub: 'Keeps the sealed copy · cannot open it', hub: true },
          { link: 'opened on their devices' },
          { fig: av('SK', 'rose'), title: 'Sam’s laptop', sub: 'Ready · can use and copy it', val: 'sk_test_••••4242', valKind: 'shown' },
        ],
        facts: ['You choose it per share; nothing turns direct on its own', 'Stored end to end encrypted: the Home never reads it', 'A copy someone already made can’t be recalled, so the sheet says so'] },
    ],
    rule: `${A.icon('globe', 14)}<span>Prefer not to share a key at all? Teammates can sign in with their own accounts; every sharing choice is optional. <a class="tsh__more" href="/features/secrets#boundaries">Compare every way to share a key</a></span>`,
  });
}

/* ── Hero: one shared session (approvals stay with its owner) beside everything else the Team shares, each at its level ─ */
const heroRow = (fig, title, sub, tag) => `<li class="aui thx__row"><span class="thx__fig">${fig}</span><span class="tss__id"><b>${esc(title)}</b><small>${esc(sub)}</small></span><span class="thx__tag">${esc(tag)}</span></li>`;
function heroStageHTML() {
  const rows = [['MP', 'sun', 'Maya Park', 'You', 'Owner'], ['JC', 'live', 'Jules Chen', 'Responsible', 'Can steer'], ['MO', 'azure', 'Mobile', 'Group · 6 people', 'Can view']]
    .map(([ini, tone, name, sub, level]) => `<li class="tss__row">${av(ini, tone)}<span class="tss__id"><b>${esc(name)}</b><small>${esc(sub)}</small></span><span class="tss__lv">${esc(level)}</span></li>`).join('');
  return `<div class="thx">
    <div class="aui thx__win">
      ${A.head({ mark: 'm:claude', title: 'Fix checkout retries', sub: 'northstar/web · build-box-01', pill: { tone: 'needs', text: 'Needs approval' }, extra: `<span class="ttg__face">${av('MP', 'sun')}${av('JC', 'live')}${av('BE', 'azure')}<small>3 here</small></span>` })}
      <div class="aui-feed"><div class="aui-feed__in">
        ${A.you('Make checkout retry with backoff, three tries at most.', 'Maya Park')}
        ${A.say('Added exponential backoff to <code>retryCheckout</code>, capped at three attempts.')}
        ${A.you('Also cover the 502 the payments proxy sends.', 'Jules Chen')}
        ${togAsk('maya', false)}
      </div></div>
    </div>
    <div class="thx__side">
      <div class="aui thx__sheet"><p class="thx__sh"><small>Share</small><b>Fix checkout retries</b></p><ul class="tss__rows">${rows}</ul>
        <div class="tss__sw"><span class="tss__id"><b>Jules can approve permission requests</b><small>A separate switch per person</small></span>${sw(false)}</div></div>
      <ul class="thx__rows">
        ${heroRow(A.icon('monitor', 17), 'build-box-01', 'Machine · Jules and Sam work on it', 'Can use')}
        ${heroRow(A.mark('claude', 17), 'Anthropic Team account', 'The key stays on Maya’s Mac', 'Brokered')}
        ${heroRow(A.icon('shield', 17), 'STAGING_STRIPE_KEY', 'Sent to Sam, encrypted end to end', 'Direct share')}
        ${heroRow(A.icon('workflow', 17), 'Prepare a release', 'Workflow · the whole Team', 'Can use')}
      </ul>
    </div>
  </div>`;
}

/* ── Shared session + followers (#follow): a diagram of one shared session and everyone who can open it. Wires show who
   hears what; people who can open it but don't follow sit apart, joined only by a faint access line ("Sharing never
   signs anyone up": docs session-sharing "Team and Group access", organize/following-sessions levels). ──────────── */
const FOLLOW_LV = { ...FOLLOW_LEVELS, off: { label: 'Not following', hint: 'Nothing reaches you; you can still open the session' } };
const FOLLOW_OUT = {
  person: { interrupt: 'Push + Inbox', quiet: 'Inbox', off: 'Not included' },
  session: { interrupt: 'Wakes it', quiet: 'Next turn', off: 'Not included' },
};
const routeFor = (level, kind) => (level === 'off' ? 'off' : followRoute(level, kind));

// What a row shows once settled for an event (paintRow), shared by the server HTML and the mount.
const tflOut = (f, level, kind) => (level === 'off' ? 'Can open it' : FOLLOW_OUT[f.kind][routeFor(level, kind)]);
// The server HTML is the settled first state the mount starts in (settle()), so the diagram has its final height before
// the script arrives; the walkthrough then plays from it when it scrolls into view.
const tflNode = (f, i, ev0) => `<li class="tfl__node" data-tfl-row="${i}" data-out="${routeFor(f.level, ev0.kind)}" data-lv="${f.level}">
    ${f.icon ? `<span class="tav tav--bot" aria-hidden="true">${A.icon('sparkle', 14)}</span>` : av(f.av, f.tone)}
    <span class="tfl__id"><b>${esc(f.name)}</b><small>${esc(f.sub)}</small></span>
    <span class="tfl__out" data-tfl-out><i aria-hidden="true"></i><span>${esc(tflOut(f, f.level, ev0.kind))}</span></span>
    <span class="tfl__lvw">
      <button type="button" class="tfl__lvbtn" aria-haspopup="menu" aria-expanded="false" aria-label="How much ${esc(f.name)} hears" data-tfl-lvbtn><span data-tfl-lvlabel>${esc(FOLLOW_LV[f.level].label)}</span>${A.icon('chevD', 13)}</button>
      <span class="aui-pop tfl__menu" role="menu" hidden data-tfl-menu>${Object.entries(FOLLOW_LV).map(([id, l]) => `<button type="button" class="aui-pop__it" role="menuitemradio" aria-checked="${id === f.level}" data-tfl-lv="${id}"><span>${esc(l.label)}</span><small>${esc(l.hint)}</small>${A.icon('check', 14)}</button>`).join('')}</span>
    </span>
  </li>`;

// The line under the diagram: who hears the event, and how, at these levels.
function followSummary(cfg, ev, levels) {
  const route = (i) => routeFor(levels[i], ev.kind);
  const pick = (fn) => cfg.followers.filter((f, i) => fn(f, i)).map((f) => f.name);
  const parts = [];
  const push = pick((f, i) => f.kind === 'person' && route(i) === 'interrupt');
  const woken = pick((f, i) => f.kind === 'session' && route(i) === 'interrupt');
  const inbox = pick((f, i) => f.kind === 'person' && route(i) === 'quiet');
  const later = pick((f, i) => f.kind === 'session' && route(i) === 'quiet');
  const skipped = pick((f, i) => levels[i] !== 'off' && route(i) === 'off');
  const notFollowing = pick((f, i) => levels[i] === 'off');
  if (push.length) parts.push(verbFor(push, 'gets a push', 'get a push'));
  if (woken.length) parts.push(verbFor(woken, 'is woken', 'are woken'));
  if (inbox.length) parts.push(verbFor(inbox, 'finds it in Inbox', 'find it in Inbox'));
  if (later.length) parts.push(verbFor(later, 'reads it on its next turn', 'read it on their next turn'));
  if (skipped.length) parts.push(verbFor(skipped, 'isn’t included', 'aren’t included'));
  if (notFollowing.length) parts.push(verbFor(notFollowing, 'hears nothing and can still open the session', 'hear nothing and can still open the session'));
  return `${ev.say ? `${ev.say} ` : ''}${parts.join('; ')}.`;
}

const tflCount = (levels) => `Shared with ${levels.length} · ${levels.filter((l) => l !== 'off').length} following`;
function followTeamHTML(cfg) {
  const events = cfg.events.map((e, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-tfl-ev="${e.id}">${esc(e.seg)}</button>`).join('');
  const levels0 = cfg.followers.map((f) => f.level);
  // The two groups at some levels; `live` keeps the mount's hooks. Moving a row between the groups never resizes the
  // demo: the fan keeps the height of its tallest arrangement (engines/reserve.js), every row following, none, or one off.
  const fan = (levels, live) => {
    const nodes = (on) => cfg.followers.map((f, i) => ((levels[i] !== 'off') === on ? tflNode({ ...f, level: levels[i] }, i, cfg.events[0]) : '')).join('');
    const html = `<section class="tfl__grp" aria-label="Following"><p class="tfl__h"><b>Following</b><small>Each hears it at their own level</small></p><ul class="tfl__nodes" data-tfl-grp="on">${nodes(true)}</ul></section>
          <section class="tfl__grp tfl__grp--off"${levels.every((l) => l !== 'off') ? ' data-empty' : ''} aria-label="Can open it, not following"><p class="tfl__h"><b>Can open it, not following</b><small>Shared without a single notification</small></p><ul class="tfl__nodes" data-tfl-grp="off">${nodes(false)}</ul></section>`;
    return `<div class="tfl__fan-in">${live ? html : html.replace(/ data-tfl-[a-z]+(="[^"]*")?/g, '')}</div>`;
  };
  const arrangements = [levels0.map(() => 'important'), levels0.map(() => 'off'), ...levels0.map((_, j) => levels0.map((l, i) => (i === j ? 'off' : l === 'off' ? 'important' : l)))];
  return `<div class="tfl" data-tfl>
    <div class="tfl__top" data-quiet>
      <div class="seg tfl__events" role="radiogroup" aria-label="${esc(cfg.label)}">${events}</div>
      <button type="button" class="ed-bars__replay" data-tfl-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="ed-plate tfl__stage" data-palette="sand" data-disc="0.3,0.3,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <div class="tfl__map" data-tfl-map>
        <svg class="tfl__wires" aria-hidden="true" data-tfl-wires></svg>
        <figure class="aui tfl__src" aria-label="Shared session ${esc(cfg.source.title)}" data-tfl-src>
          ${A.head({ mark: 'm:claude', title: cfg.source.title, sub: cfg.source.sub, pill: { tone: 'ok', text: 'Live' }, more: false })}
          <div class="efl__event tfl__event" data-tfl-card>${cfg.events[0].card}</div>
          <p class="tfl__shared" data-tfl-count>${tflCount(levels0)}</p>
        </figure>
        <div class="tfl__fan ed-reserve">${fan(levels0, true)}${reserveHTML(arrangements.map((l) => fan(l, false)), 'div')}</div>
      </div>
    </div>
    <div class="tfl__foot" data-quiet><p class="tfl__status ed-reserve"><span aria-live="polite" data-tfl-status>${esc(followSummary(cfg, cfg.events[0], levels0))}</span>${reserveHTML(cfg.events.map((e) => esc(followSummary(cfg, e, cfg.followers.map((f) => f.level)))))}</p><p class="tfl__note">${esc(cfg.note)}</p></div>
  </div>`;
}

function mountFollowTeam(sec, cfg) {
  const root = sec.querySelector('[data-tfl]');
  if (!root) return;
  const map = root.querySelector('[data-tfl-map]');
  const svg = root.querySelector('[data-tfl-wires]');
  const src = root.querySelector('[data-tfl-src]');
  const grpOn = root.querySelector('[data-tfl-grp="on"]');
  const grpOff = root.querySelector('[data-tfl-grp="off"]');
  const rows = cfg.followers.map((_, i) => root.querySelector(`[data-tfl-row="${i}"]`));
  const card = root.querySelector('[data-tfl-card]');
  const status = root.querySelector('[data-tfl-status]');
  const count = root.querySelector('[data-tfl-count]');
  const evButtons = [...root.querySelectorAll('[data-tfl-ev]')];
  const levels = cfg.followers.map((f) => f.level);
  let ev = cfg.events[0];
  let timers = [];
  let started = false;
  const stop = () => { timers.forEach(clearTimeout); timers = []; };
  const route = (i) => routeFor(levels[i], ev.kind);

  const wires = () => {
    const box = map.getBoundingClientRect();
    if (!box.width || getComputedStyle(svg).display === 'none') { svg.innerHTML = ''; return; }
    const s = src.getBoundingClientRect();
    const x0 = s.right - box.left;
    const y0 = s.top - box.top + s.height / 2;
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    svg.innerHTML = rows.map((r) => {
      const b = r.getBoundingClientRect();
      const x1 = b.left - box.left;
      const y1 = b.top - box.top + b.height / 2;
      const mx = x0 + (x1 - x0) * 0.55;
      return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} C${mx.toFixed(1)} ${y0.toFixed(1)} ${mx.toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}" data-out="${r.dataset.out}" data-lv="${r.dataset.lv}"/>`;
    }).join('');
  };
  const paintRow = (i) => {
    const f = cfg.followers[i];
    const r = route(i);
    const row = rows[i];
    row.dataset.out = r;
    row.dataset.lv = levels[i];
    row.querySelector('[data-tfl-out] span').textContent = tflOut(f, levels[i], ev.kind);
    row.querySelector('[data-tfl-lvlabel]').textContent = FOLLOW_LV[levels[i]].label;
    row.querySelectorAll('[data-tfl-lv]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.tflLv === levels[i])));
    const want = levels[i] === 'off' ? grpOff : grpOn;
    if (row.parentElement !== want) {
      const sibs = [...want.children].filter((n) => +n.dataset.tflRow > i);
      want.insertBefore(row, sibs[0] || null);
    }
  };
  const paintCount = () => {
    const following = levels.filter((l) => l !== 'off').length;
    count.textContent = tflCount(levels);
    grpOff.closest('.tfl__grp').toggleAttribute('data-empty', following === levels.length);
  };
  const summary = () => followSummary(cfg, ev, levels);
  const settle = () => { rows.forEach((_, i) => paintRow(i)); paintCount(); wires(); status.textContent = summary(); };
  const play = (anim = true) => {
    stop();
    started = true;
    card.innerHTML = ev.card;
    paintAll(card);
    status.textContent = '';
    if (!anim || reducedMotion()) { settle(); return; }
    rows.forEach((r) => { r.dataset.out = 'idle'; });
    wires();
    card.classList.add('is-new');
    requestAnimationFrame(() => requestAnimationFrame(() => card.classList.remove('is-new')));
    rows.forEach((_, i) => timers.push(setTimeout(() => { paintRow(i); wires(); }, 520 + i * 220)));
    timers.push(setTimeout(() => { paintCount(); status.textContent = summary(); }, 520 + rows.length * 220));
  };
  const pickEvent = (id, focus = false) => {
    ev = cfg.events.find((e) => e.id === id) || cfg.events[0];
    evButtons.forEach((b) => {
      const on = b.dataset.tflEv === ev.id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    play();
  };
  evButtons.forEach((b) => b.addEventListener('click', () => pickEvent(b.dataset.tflEv)));
  root.querySelector('.tfl__events').addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const i = cfg.events.indexOf(ev);
    pickEvent(cfg.events[(i + d + cfg.events.length) % cfg.events.length].id, true);
  });

  // Level menus: the app's follow picker as an anchored menu (one open at a time; Escape or a click outside closes it).
  let open = null;
  const close = (focusBtn) => {
    if (!open) return;
    open.menu.hidden = true;
    open.btn.setAttribute('aria-expanded', 'false');
    open.row.removeAttribute('data-open');
    if (focusBtn) open.btn.focus();
    open = null;
  };
  rows.forEach((row, i) => {
    const btn = row.querySelector('[data-tfl-lvbtn]');
    const menu = row.querySelector('[data-tfl-menu]');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const was = open?.row === row;
      close(false);
      if (was) return;
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      row.setAttribute('data-open', '');
      open = { row, btn, menu };
      (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus();
    });
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tfl-lv]');
      if (!b) return;
      e.stopPropagation();
      stop();
      levels[i] = b.dataset.tflLv;
      close(true);
      settle();
    });
    menu.addEventListener('keydown', (e) => {
      const items = [...menu.querySelectorAll('button')];
      const k = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(k + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
    });
  });
  document.addEventListener('click', (e) => { if (open && !open.row.contains(e.target)) close(false); });
  root.querySelector('[data-tfl-replay]').addEventListener('click', () => play());
  paintAll(root);
  paintCount();
  if ('ResizeObserver' in window) new ResizeObserver(() => wires()).observe(map);
  if (reducedMotion() || !('IntersectionObserver' in window)) play(false);
  else {
    settle();
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !started) { play(); io.disconnect(); }
    }, { threshold: 0.35 });
    io.observe(root.querySelector('.tfl__stage'));
  }
}

/* ── Team compute (#shared-compute): the machines lane's compute topology (engines/compute-topology.js, one owner for that
   diagram), framed for a Team: members' sessions in their own sandboxes on a shared server, cloud sandboxes members start
   from Team presets, and the custodian keeping every provider token (docs teams "Team pools and presets", apps/daemon). ── */
const COMPUTE_DETAIL = {
  team: {
    title: 'A shared team server, one sandbox per session',
    text: 'A Team admin connects one Hetzner server and publishes a preset. Members start sessions from New Session, each session runs in its own Docker sandbox enrolled to that member, and the server’s keys stay with the admin.',
    facts: ['Members start sandboxes from presets the Team approved', 'Each preset sets how many sandboxes run at once and how long they live', 'Remove someone and their next launch is refused'],
    link: { href: '/features/machines#topology', label: 'See every place a session can run' },
  },
  cloud: {
    title: 'Cloud sandboxes members start on demand',
    text: 'A Team preset can create a Vercel, Daytona or E2B sandbox for one session when a member presses Send. The provider token stays on the custodian’s machine; members only ever see their own sandbox.',
    facts: ['Created on Send; the preset decides when it is removed', 'Enrolled to the member who started it', 'Starts with the credential broker off'],
    link: { href: '/features/machines#lazy-start', label: 'See how a cloud sandbox starts' },
  },
  server: {
    title: 'Or lend a whole server you trust people on',
    text: 'Share a machine at Can use or Can manage, with a separate Linux user for each guest. A shared machine is for people you trust; for isolation, members launch their own sandbox.',
    facts: ['Can use runs sessions, Can manage administers', 'The owner sees a work summary and can stop any job', 'Remove access and the next start is refused'],
    link: { href: '#share', label: 'What else you can share' },
  },
};
const computeFacts = () => `<ul class="tcp__facts">
    <li class="tg">${A.icon('shield', 18)}<span class="tss__id"><b>Keys stay with the custodian</b><small>Hetzner, Vercel and Daytona tokens never leave the custodian’s machine. Members launch; nobody copies a token.</small></span></li>
    <li class="tg">${A.icon('layers', 18)}<span class="tss__id"><b>Every sandbox is theirs</b><small>Each box enrolls to the member who started it, and they can delete what they created.</small></span></li>
    <li class="tg">${A.icon('activity', 18)}<span class="tss__id"><b>Offboarding stops new spend</b><small>Remove someone and their next launch is refused; work already running finishes.</small></span></li>
  </ul>`;

/* ── Bespoke Interactive Block: Team setup & auto-onboarding (#team-setup) ───────────────────────────────────────────── */
// Grounded in docs accounts/teams.mdx ("Set up for a Team", "What new members get", managed defaults) and the Team setup
// program: one page lists Machine / Repos / Agents / Keys, one Set up, reviewed rows become live progress, sudo and GitHub
// device codes surface as "Waiting for you", the suggested first task opens editable. Recipes are real machine-recipes
// entries. MCP servers and Skills live in each person's Account and follow them; the Team does not push them.
const SETUP_KINDS = [
  { id: 'recipes', label: 'Recipes', icon: 'cube' },
  { id: 'creds', label: 'Credentials', icon: 'key' },
  { id: 'profile', label: 'Role & Launch Profile', icon: 'plan' },
  { id: 'tools', label: 'Agents, MCP & Skills', icon: 'agent' },
  { id: 'compute', label: 'Machine & sandbox presets', icon: 'server' },
  { id: 'guard', label: 'Guardrails', icon: 'lock' },
];

const SETUP_ROLES = [
  {
    id: 'frontend',
    label: 'Frontend engineer',
    tag: 'Member · Frontend Group',
    icon: 'browser',
    machine: 'Your MacBook',
    repos: ['northstar/web', 'northstar/design-system'],
    kinds: {
      recipes: { from: 'Team preset “web-dev”', items: [
        { t: 'Google Chrome', s: 'For previews and browser checks' },
        { t: 'Fonts', s: 'Screenshots and rendered pages read properly' },
        { t: 'Sign this Machine in to GitHub', s: 'Native gh sign-in on your laptop', wait: 'Waiting for you · enter the one-time code in your browser' },
      ] },
      creds: { from: 'Shared with the Frontend Group', items: [
        { t: 'Anthropic Team Account', s: 'Through Happier’s broker · raw key stays with the custodian' },
        { t: 'STAGING_STRIPE_KEY', s: 'Saved Secret, referenced by the Launch Profile' },
        { t: 'MAPBOX_TOKEN', s: '1Password reference · resolved from your own vault' },
      ] },
      profile: { from: 'Team & Group defaults', items: [
        { t: 'Member · Frontend Group', s: 'Team role plus a flat Group' },
        { t: 'Launch Profile “web · staging”', s: 'Shared with you · secrets travel as references' },
        { t: 'Claude Code with the Team account', s: 'Group default, preselected in New Session' },
      ] },
      tools: { from: 'Preset Agents · your Account', items: [
        { t: 'Claude Code and Codex', s: 'Installed from the Agent catalog' },
        { t: 'Your MCP servers and Skills', s: 'Follow your Account to this Machine' },
        { t: 'Bot template “Visual review”', s: 'Make my own · triggers start paused' },
      ] },
      compute: { from: 'Team Machine Pool', items: [
        { t: 'Team preset “web-ci”', s: 'Members may create · creation cap and retention apply' },
        { t: 'Your own sandboxes', s: 'Spin one up from New Session · delete what you created' },
      ] },
      guard: { from: 'Team policy', items: [
        { t: 'Permission mode: Ask first', s: 'Team default for new Sessions' },
        { t: 'Shared approval profile', s: 'Can only tighten what you allow' },
        { t: 'New Sessions start Shared', s: 'Visible to the Team · you can still make one private' },
      ] },
    },
    task: { repo: 'northstar/web', text: 'Fix the flaky checkout test' },
    aside: 'Frontend teammates get a browser-ready laptop, the Team’s model account and staging keys as references, and Session defaults their Group already chose.',
    checks: [
      'No .env file passed around: keys arrive as broker access or references',
      'Your own 1Password vault resolves your own tokens',
      'Every default shows where it came from, and you can change it',
    ],
  },
  {
    id: 'backend',
    label: 'Backend & infra',
    tag: 'Member · Infra Group',
    icon: 'server',
    machine: 'Your Linux workstation',
    repos: ['northstar/api', 'northstar/infra'],
    kinds: {
      recipes: { from: 'Team preset “api-dev”', items: [
        { t: 'Docker Engine', s: 'Runs the local Postgres and services', wait: 'Waiting for you · sudo password, answered privately' },
        { t: 'Tailscale', s: 'Reach the Team’s private network' },
        { t: 'SSH hardening', s: 'Security recipe from the preset' },
      ] },
      creds: { from: 'Shared with the Infra Group', items: [
        { t: 'OpenAI Team Account', s: 'Through Happier’s broker · Codex models only' },
        { t: 'Anthropic Team Account', s: 'Through Happier’s broker · Group token limit' },
        { t: 'DATABASE_URL', s: 'Required by northstar/api · you add your own value' },
      ] },
      profile: { from: 'Team & Group defaults', items: [
        { t: 'Member · Infra Group', s: 'Team role plus a flat Group' },
        { t: 'Launch Profile “api · local”', s: 'Shared with you · no raw values allowed' },
        { t: 'Codex with the Team account', s: 'Group default, preselected in New Session' },
      ] },
      tools: { from: 'Preset Agents · your Account', items: [
        { t: 'Codex, Claude Code and OpenCode', s: 'Installed from the Agent catalog' },
        { t: 'Your MCP servers and Skills', s: 'Project rules turn them on for northstar/api' },
        { t: 'Workflow “Prepare a release”', s: 'Can use · Team-visible Runs' },
      ] },
      compute: { from: 'Team Machine Pool', items: [
        { t: 'Team preset “infra-sandbox”', s: 'Hetzner VMs · Members may create' },
        { t: 'Sandboxes start broker-off', s: 'Turn the credential broker on deliberately' },
      ] },
      guard: { from: 'Team & Group policy', items: [
        { t: 'Infra approval profile', s: 'Group default · only tightens' },
        { t: 'Credentials stay in Team Sessions', s: 'Usable only in Sessions this Team can see' },
        { t: 'Weekly Group token limit', s: 'Checked on every brokered request' },
      ] },
    },
    task: { repo: 'northstar/api', text: 'Add a health check to the payments service' },
    aside: 'Infra teammates get Docker, the private network and both Team model accounts, plus a sandbox preset that starts with the broker off.',
    checks: [
      'Sudo prompts surface in place and are answered privately',
      'Missing keys name the repo that needs them, nothing is guessed',
      'Sandboxes enroll to your Account, under the preset’s cap',
    ],
  },
  {
    id: 'contractor',
    label: 'Contractor',
    tag: 'Guest · Contractors Group',
    icon: 'lock',
    machine: 'Shared Machine build-box-01',
    repos: ['northstar/web'],
    kinds: {
      recipes: { from: 'Already on build-box-01', items: [
        { t: 'Nothing installs on your laptop', s: 'You work on a Machine the Team already set up' },
        { t: 'Your own Linux user', s: 'Separate home folder and your own Git identity' },
      ] },
      creds: { from: 'Shared with you by name', items: [
        { t: 'Anthropic Team Account', s: 'Through Happier’s broker · you never see the key' },
        { t: '100 requests a day for you', s: 'Per-person limit set by an admin' },
      ] },
      profile: { from: 'Explicit shares only', items: [
        { t: 'Guest · Contractors Group', s: 'Sees only what is shared with them or their Group' },
        { t: 'Launch Profile “web · review”', s: 'Shared with the Contractors Group' },
      ] },
      tools: { from: 'build-box-01 · your Account', items: [
        { t: 'Claude Code on build-box-01', s: 'Already installed by the custodian' },
        { t: 'Your MCP servers and Skills', s: 'Only what you add to your own Account' },
      ] },
      compute: { from: 'Machine access', items: [
        { t: 'build-box-01 · Can use', s: 'For people you trust · a shared Machine is not a sandbox' },
      ] },
      guard: { from: 'Team policy', items: [
        { t: 'External sharing: Nobody', s: 'Team Sessions stay inside the Team' },
        { t: 'Contractor approval profile', s: 'Only tightens · Ask first stays on' },
        { t: 'The custodian sees all work', s: 'And can stop any job on the Machine' },
      ] },
    },
    task: { repo: 'northstar/web', text: 'Review the onboarding copy changes' },
    aside: 'Contractors get exactly what was shared with them by name: one repo, one brokered model account with a personal limit, and a Can use seat on a Team Machine.',
    checks: [
      'Model access without ever holding a raw key',
      'Remove them and their next request stops',
      'Nothing on their own laptop changes',
    ],
  },
];

const SETUP_MARK = {
  idle: '<i class="tsu__mk tsu__mk--idle" aria-hidden="true"></i>',
  run: '<i class="tsu__mk tsu__mk--run" aria-hidden="true"></i>',
  wait: '<i class="tsu__mk tsu__mk--wait" aria-hidden="true"></i>',
  done: `<i class="tsu__mk tsu__mk--done" aria-hidden="true">${CHECK}</i>`,
};

/** A role's setup panel as render() draws it; the server HTML is the first role before anything runs, so the panel has its
 *  final height before the script arrives. `prevTitles` marks what changed since the previous role. */
function tsuPanelHTML(r, prevTitles) {
  const changed = (t) => prevTitles && !prevTitles.has(t);
  const kinds = SETUP_KINDS.map((k) => {
    const g = r.kinds[k.id];
    const items = g.items.map((it) => `<li class="tsu__item${changed(it.t) ? ' is-new' : ''}" data-tsu-item>${SETUP_MARK.idle}<span class="tsu__itxt"><b>${esc(it.t)}</b><small class="ed-reserve"><span data-tsu-sub>${esc(it.s)}</span>${it.wait ? reserveHTML([esc(it.s), esc(it.wait)]) : ''}</small></span></li>`).join('');
    return `<li class="tsu__kind">
      <div class="tsu__khead">${dotIcon(k.icon, 16)}<b>${esc(k.label)}</b><span class="tsu__from">${esc(g.from)}</span></div>
      <ul class="tsu__items">${items}</ul>
    </li>`;
  }).join('');
  return `
    <div class="tsu__win tg">
      <div class="tsu__head">
        <div class="tsu__htxt"><b>Set up for Northstar Studio</b><small>${esc(r.tag)} · applies to your Account and ${esc(r.machine)}</small></div>
        <span class="tsu__badge" data-tsu-badge>One click</span>
      </div>
      <div class="tsu__repos"><span class="tsu__repos-label">Repos</span>${r.repos.map((x) => `<span class="tsu__repo">${dotIcon('branch', 14)}${esc(x)}</span>`).join('')}<span class="tsu__clones">Find existing clones keeps your local changes</span></div>
      <ol class="tsu__kinds">${kinds}</ol>
      <div class="tsu__task" data-tsu-task hidden>${dotIcon('chat', 16)}<span><small>Suggested first task · ${esc(r.task.repo)} · editable before you send</small><b>${esc(r.task.text)}</b></span></div>
      <div class="tsu__foot">
        <span class="tsu__status" data-tsu-status aria-live="polite">Everything the Team shares with you, in one view. One click sets it all up.</span>
        <span class="tsu__actions"><button type="button" class="tsu__answer" data-tsu-answer hidden>I entered it</button><button type="button" class="tsu__go" data-tsu-go>Set up</button></span>
      </div>
    </div>
    <aside class="tsu__aside tg">
      <h3>${esc(r.label)}</h3>
      <p>${esc(r.aside)}</p>
      <ul class="tsu__checks">${r.checks.map((c) => `<li>${CHECK}<span>${esc(c)}</span></li>`).join('')}</ul>
      <p class="tsu__note">${prevTitles ? 'Highlighted rows are what changed for this role.' : 'Switch roles to see what changes.'} Admins set all of it once under <b>What new members get</b> and can <b>Preview as a member</b>.</p>
    </aside>`;
}

// The panel keeps the height of its tallest role, finished run and suggested task included (engines/reserve.js), so neither
// switching roles nor Set up resizes the demo. The ghosts mark every row as changed, the role's tallest wording.
function teamSetupHTML() {
  const tabs = SETUP_ROLES.map((r, i) => `<li role="presentation"><button type="button" class="tsu__tab" role="tab" id="tsu-t-${r.id}" aria-controls="tsu-panel" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-tsu-tab="${r.id}">${dotIcon(r.icon, 18)}<span class="tsu__tabtxt"><b>${esc(r.label)}</b><small>${esc(r.tag)}</small></span></button></li>`).join('');
  return `<div class="tsu" data-tsu>
    <ol class="tsu__rail" role="tablist" aria-label="New teammate">${tabs}</ol>
    <div class="ed-plate tsu__stage" data-palette="moss" data-disc="0.45,0.18,1.1"><canvas class="art" aria-hidden="true"></canvas>
      <div class="tsu__hold ed-reserve"><div class="tsu__grid" data-tsu-panel role="tabpanel" id="tsu-panel" aria-labelledby="tsu-t-${SETUP_ROLES[0].id}">${tsuPanelHTML(SETUP_ROLES[0], null)}</div>${reserveHTML(SETUP_ROLES.map((r) => `<div class="tsu__grid">${tsuPanelHTML(r, new Set()).replace(' data-tsu-task hidden', '').replace(' data-tsu-answer hidden', '').replace(/ data-tsu-[a-z]+/g, '')}</div>`), 'div')}</div>
    </div>
  </div>`;
}

function mountTeamSetup(sec) {
  const root = sec.querySelector('[data-tsu]');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-tsu-tab]')];
  const panel = root.querySelector('[data-tsu-panel]');
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let cur = SETUP_ROLES[0];
  let prevTitles = null;
  let runToken = 0;
  let state = 'ready'; // ready · running · done

  const allItems = (r) => SETUP_KINDS.flatMap((k) => r.kinds[k.id].items.map((it) => ({ ...it, kind: k.id })));

  const render = () => {
    panel.setAttribute('aria-labelledby', `tsu-t-${cur.id}`);
    panel.innerHTML = tsuPanelHTML(cur, prevTitles);
    paintAll(panel);
    panel.querySelector('[data-tsu-go]').addEventListener('click', () => (state === 'running' ? null : run()));
  };

  const wait = (ms) => new Promise((res) => setTimeout(res, reduce ? Math.min(ms, 60) : ms));

  async function run() {
    const token = ++runToken;
    state = 'running';
    const rows = [...panel.querySelectorAll('[data-tsu-item]')];
    const items = allItems(cur);
    const go = panel.querySelector('[data-tsu-go]');
    const status = panel.querySelector('[data-tsu-status]');
    const badge = panel.querySelector('[data-tsu-badge]');
    const answer = panel.querySelector('[data-tsu-answer]');
    const task = panel.querySelector('[data-tsu-task]');
    task.hidden = true;
    go.disabled = true;
    go.textContent = 'Setting up…';
    badge.textContent = 'Running';
    rows.forEach((row) => { row.querySelector('.tsu__mk').outerHTML = SETUP_MARK.idle; row.classList.remove('is-new', 'is-done', 'is-wait'); });
    for (let i = 0; i < rows.length; i += 1) {
      if (token !== runToken) return;
      const row = rows[i];
      const it = items[i];
      const sub = row.querySelector('[data-tsu-sub]');
      row.querySelector('.tsu__mk').outerHTML = SETUP_MARK.run;
      status.textContent = `${it.t} · ${i + 1} of ${rows.length}`;
      await wait(it.kind === 'recipes' || it.kind === 'tools' ? 620 : 300);
      if (token !== runToken) return;
      if (it.wait) {
        row.classList.add('is-wait');
        row.querySelector('.tsu__mk').outerHTML = SETUP_MARK.wait;
        sub.textContent = it.wait;
        status.textContent = 'Waiting for you';
        answer.hidden = false;
        await new Promise((res) => {
          const t = setTimeout(res, reduce ? 400 : 2600);
          answer.onclick = () => { clearTimeout(t); res(); };
        });
        answer.hidden = true;
        answer.onclick = null;
        if (token !== runToken) return;
        row.classList.remove('is-wait');
        sub.textContent = it.s;
      }
      row.classList.add('is-done');
      row.querySelector('.tsu__mk').outerHTML = SETUP_MARK.done;
    }
    state = 'done';
    badge.textContent = 'Ready';
    status.textContent = `Ready. ${rows.length} items set up, nothing copied by hand.`;
    task.hidden = false;
    go.disabled = false;
    go.textContent = 'Run again';
  }

  const pick = (id, focus = false) => {
    const next = SETUP_ROLES.find((r) => r.id === id) || SETUP_ROLES[0];
    if (next === cur && panel.childElementCount) return;
    prevTitles = new Set(allItems(cur).map((it) => it.t));
    cur = next;
    runToken += 1;
    state = 'ready';
    tabs.forEach((t) => {
      const on = t.dataset.tsuTab === id;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    render();
  };

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => pick(t.dataset.tsuTab));
    t.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      pick(tabs[(i + d + tabs.length) % tabs.length].dataset.tsuTab, true);
    });
  });
  paintIcons(root.querySelector('.tsu__rail'));
  render();

  // Play the setup once when the section first comes into view, so the page shows it alive.
  if (!reduce && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      if (state === 'ready') run();
    }, { threshold: 0.4 });
    io.observe(panel);
  }
}

/* ── App sheets for public links, outside-tool keys, managed policy and shared setups; code panels for the ledger ─────────────────────────────────────────── */
/* App recreations built from the real components where a code panel stood in before (copy follows the app's own
   strings: teamsTranslations externalApi, sessionSharing public link, OrganizationPolicy, share sheet). */
const { sheet } = A;

const EXTERNAL_API_SHEET = sheet('Anthropic Team account', 'Shared credential · Northstar Studio', `
  ${A.group({ title: 'External API access', desc: 'Use this provider from compatible tools outside Happier.', rows: [
    A.row({ g: 'm:claude', title: 'Happier sessions', sub: 'Private through Happier' }),
  ] })}
  ${A.group({ title: 'API keys', rows: [
    A.row({ g: 'key', title: 'Release scripts', sub: 'Assigned to Jules · expires 12 Feb 2027', meta: 'Last used 3 h ago' }),
    A.row({ g: 'key', title: 'Ben’s editor', sub: 'Needs Ben’s Team sign-in first', right: A.btn('Authorize key') }),
    A.row({ g: 'key', title: 'Nightly CI', sub: 'Assigned to Release captain · no expiry', meta: 'Never used' }),
  ] })}
  <div class="aui-key"><b>Save this key now</b><small>It will not be shown again.</small><span class="aui-chip">${A.masked(22)}</span></div>
  <p class="aui-note">Requests from outside tools pass through your Home, so they are not end-to-end encrypted. Happier records how many requests each key makes.</p>
  <div class="aui-acts">${A.btn('Revoke every key', 'danger')}${A.btn('Create key', 'primary')}</div>`);

const POLICY_SHEET = sheet('Settings', 'Happier desktop on a managed Mac', `
  ${A.group({ title: 'Home', rows: [
    A.row({ g: 'globe', title: 'Happier Home', sub: 'Where your account and sessions live', right: A.locked('home.northstar.example', 'Northstar Studio') }),
  ] })}
  ${A.group({ title: 'Sharing', rows: [
    A.row({ title: 'Sharing outside the Team', right: A.locked('Team admins only', 'Northstar Studio') }),
  ] })}
  ${A.group({ title: 'New sessions', desc: 'Default from Northstar Studio. You can still change it.', rows: [
    A.row({ title: 'Permission mode', right: A.seg(['Ask first', 'Auto', 'Plan'], 0) }),
  ] })}
  <p class="aui-note">A locked choice is set by your organization. Contact your administrator to change it.</p>
  <div class="aui-acts">${A.btn('Contact support')}</div>`);

// The technical ledger (#under-the-hood) keeps the raw routes and the policy file for builders and IT.
const EXTERNAL_API_CODE = {
  title: 'External broker API · /api/provider-broker/v1',
  copy: 'curl https://home.example.com/api/provider-broker/v1/chat/completions -H "Authorization: Bearer $HAPPIER_TEAM_KEY" -H "Content-Type: application/json" -d \'{"model":"claude-sonnet-4-6","messages":[{"role":"user","content":"Summarize this diff"}]}\'',
  html: `<span class="c-dim"># OpenAI- &amp; Anthropic-compatible endpoints via Bearer or x-api-key</span>
<span class="c-sun">$</span> curl https://home.example.com/api/provider-broker/v1/chat/completions \\
    -H <span class="c-sun">"Authorization: Bearer $HAPPIER_TEAM_KEY"</span> \\
    -H "Content-Type: application/json" \\
    -d '{"model":"claude-sonnet-4-6","messages":[{"role":"user","content":"Review diff"}]}'

<span class="c-dim"># Supported routes</span>
POST /api/provider-broker/v1/responses
POST /api/provider-broker/v1/chat/completions
POST /api/provider-broker/v1/messages
POST /api/provider-broker/v1/messages/count_tokens
GET  /api/provider-broker/v1/models

<span class="c-dim"># Honest scope: Not end-to-end encrypted. Request counts only.</span>`,
};

const POLICY_JSON_CODE = {
  title: '/etc/happier/policy.json · Desktop & CLI/daemon only',
  copy: '{"schemaVersion":2,"organization":{"name":"Northstar Studio","supportUrl":"https://it.northstar.example"},"locks":{"homeUrl":"https://home.northstar.example","externalSharing":"team_admins_only"},"defaults":{"permissionMode":"ask_first"}}',
  html: `<span class="c-dim">// /etc/happier/policy.json · /Library/Application Support/Happier/policy.json</span>
<span class="c-dim">// ProgramFiles\\Happier\\policy.json · restart to apply</span>
{
  <span class="c-sun">"schemaVersion"</span>: 2,
  <span class="c-sun">"organization"</span>: {
    "name": "Northstar Studio",
    "supportUrl": "https://it.northstar.example"
  },
  <span class="c-sun">"locks"</span>: {
    "homeUrl": "https://home.northstar.example",
    "externalSharing": "team_admins_only"
  },
  <span class="c-sun">"defaults"</span>: {
    "permissionMode": "ask_first"
  }
}`,
};

const LEDGER_CLI_CODE = {
  title: 'Happier CLI · Teams, Credentials & Governance',
  copy: 'happier teams list --json',
  html: `<span class="c-sun">$</span> happier teams members list --team northstar --json
<span class="c-sun">$</span> happier session access grant set --session fix-checkout-retries --user jules --level steer
<span class="c-sun">$</span> happier session public-link create --session fix-checkout-retries --expires 7d --max-uses 50
<span class="c-sun">$</span> happier credentials limits set --credential anthropic-team --scope member --daily-requests 250
<span class="c-sun">$</span> happier secrets shared list --team northstar --json
<span class="c-sun">$</span> happier machines presets list --team northstar --json
<span class="c-sun">$</span> happier home audit list --limit 25 --json`,
};

const LEDGER_E2EE_CODE = {
  title: 'End-to-end encrypted Teams · Key envelopes',
  html: `<span class="c-sun">key_envelopes</span>   per-recipient wrapped keys; never a plaintext fallback
<span class="c-sun">readiness</span>       Ready · Needs preparing · Setup required
<span class="c-sun">re_wrap</span>         Prepare encrypted access &amp; Re-prepare from any online keyholder
<span class="c-sun">labels</span>          Groups, shared credentials, API keys, and Machine Pools encrypted
<span class="c-sun">saved_secrets</span>   explicit switch between Home-managed and E2EE storage`,
};

const PUBLIC_LINK_SHEET = sheet('Share Fix checkout retries', 'Claude Code · northstar/web', `
  ${A.group({ title: 'Public link', desc: 'Anyone with this link can view anonymously. Delete or regenerate it to revoke access for everyone.', rows: [
    A.row({ g: 'globe', title: 'Public link is active', sub: 'Read-only · active', right: A.btn('Copy link') }),
    A.row({ title: 'Expires in', right: A.seg(['7 days', '30 days', 'Never'], 0) }),
    A.row({ title: 'Maximum uses', right: A.seg(['10 uses', '50 uses', 'Unlimited'], 1) }),
    A.row({ title: 'Usage count', meta: '12/50 uses' }),
    A.row({ title: 'Require consent', sub: 'Ask viewers to consent before their access is logged.', right: A.toggle(true) }),
  ] })}
  <p class="aui-note">Public links are read-only. Permission approvals are not available.</p>
  <div class="aui-acts">${A.btn('Delete public link', 'danger')}${A.btn('Regenerate public link')}</div>`);

const LAUNCH_PROFILE_SHEET = sheet('web · staging', 'Launch profile · shared with you by Maya', `
  ${A.group({ title: 'Environment', desc: 'Secrets travel as references. Publishing refuses a pasted secret value.', rows: [
    A.row({ g: 'sliders', title: 'NODE_ENV', sub: 'development' }),
    A.row({ g: 'shield', title: 'STRIPE_KEY', sub: 'Saved secret · Staging Stripe key', meta: 'Reference' }),
    A.row({ g: 'lock', title: 'MAPBOX_TOKEN', sub: '1Password · each member’s own vault', meta: 'Reference' }),
    A.row({ g: 'key', title: 'DATABASE_URL', sub: 'Pasted value', right: '<span class="aui-pill aui-pill--needs"><i></i>Refused</span>' }),
  ] })}
  <div class="aui-acts">${A.btn('Start a session with it', 'primary')}</div>`);

const GITHUB_ORG_SHEET = sheet('GitHub', 'Team sign-in · Northstar Studio', `
  ${A.group({ title: 'Who can sign in', rows: [
    A.row({ title: 'Members of', right: A.seg(['Any listed org', 'All listed orgs'], 0) }),
    A.row({ g: 'm:github', title: 'northstar', sub: 'GitHub organization', meta: 'Allowed' }),
    A.row({ g: 'm:github', title: 'northstar-labs', sub: 'GitHub organization', meta: 'Allowed' }),
  ] })}
  ${A.group({ title: 'GitHub Apps', desc: 'Org identity without personal access tokens.', rows: [
    A.row({ g: 'm:github', title: 'Home GitHub App', sub: 'Managed by this Home' }),
    A.row({ g: 'm:github', title: 'Team GitHub App', sub: 'Bound to Northstar Studio' }),
  ] })}
  ${A.group({ title: 'Directory Sync', desc: 'GitHub org teams become Team Groups.', rows: [
    A.row({ title: 'Check for changes', right: A.seg(['5 min', '30 min', 'Daily'], 1) }),
  ] })}`);

const SOURCE_UPDATE_SHEET = sheet('northstar/web', 'Project source · Can use · Northstar Studio', `
  ${A.group({ title: 'Update from the Team', desc: 'Review what changes before it applies to your checkout.', rows: [
    A.row({ g: 'plus', title: 'Port 5174', sub: 'Storybook', meta: 'Added' }),
    A.row({ g: 'pencil', title: 'test:e2e', sub: 'Now runs against the shared Postgres', meta: 'Changed' }),
    A.row({ g: 'monitor', title: 'Machine preset web-ci', sub: 'Team preset', meta: 'Added' }),
  ] })}
  ${A.group({ title: 'Your worktrees', desc: 'Each worktree gets its own ports, so the same service runs twice without a clash.', rows: [
    A.row({ g: 'branch', title: 'main', sub: 'Storybook on port 5174', meta: 'Running' }),
    A.row({ g: 'branch', title: 'fix-checkout', sub: 'Storybook on port 5184', meta: 'Running' }),
  ] })}
  <div class="aui-acts">${A.btn('Not now', 'text')}${A.btn('Apply update', 'primary')}</div>`);

export default {

  hero: {
    layout: 'center',
    title: 'Share sessions, machines, credentials and setups, securely and on your terms',
    lede: 'Bring your team into one Home. Steer the same live session together, lend machines and sandboxes, and share workflows and setups. Sharing a key is up to you: broker it so it never leaves its machine, or send it as an encrypted share.',
    stage: heroStageHTML(),
    cap: 'One shared session where approvals stay with its owner, and everything else the Team shares beside it, each at its own level.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Signs in with your identity provider · shares your agents, models, and compute',
      items: [
        { icon: 'lock', label: 'OIDC' },
        { mark: 'azure', label: 'Microsoft Entra' },
        { icon: 'key', label: 'WorkOS SSO' },
        { mark: 'github', label: 'GitHub' },
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { mark: 'anthropic', label: 'Anthropic' },
        { mark: 'openai', label: 'OpenAI' },
        { mark: 'hetzner', label: 'Hetzner' },
        { mark: 'digitalocean', label: 'DigitalOcean' },
        { mark: 'docker', label: 'Docker' },
        { mark: 'tailscale', label: 'Tailscale' },
        { mark: 'onepassword', label: '1Password' },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything for Teams',
      title: 'One Home for live collaboration, brokered keys, shared compute, and enterprise identity',
      items: [
        { icon: 'team', title: 'Share almost everything', text: 'Sessions, discussions, boards, machines, sandbox presets, model accounts, secrets, workflows and repo setups.', href: '#share' },
        { icon: 'check', title: 'Clear grants per person', text: 'See who can view, steer or use each thing; sharing one never shares another.', href: '#grants' },
        { icon: 'key', title: 'Brokered or direct encrypted share', text: 'Let teammates use a key without seeing it, or give them the value end to end encrypted when they need it.', href: '#keys' },
        { icon: 'sessions', title: 'Everyone at their own level', text: 'Can view, Can steer or Admin in one live session, with tool approvals kept separate, person by person.', href: '#together' },
        { icon: 'bell', title: 'Follow levels & Post update', text: 'Share a session without forcing notifications: each teammate picks Everything, Important, Quiet or Not following.', href: '#follow' },
        { icon: 'browser', title: 'Public links with real controls', text: 'Set expiry, max uses, consent logging, QR codes, and a no-network view for visuals.', href: '#public-links' },
        { icon: 'plan', title: 'Team session policy', text: 'Default new Sessions to Private, Shared, or Always shared, with history and external-sharing rules.', href: '#session-policy' },
        { icon: 'rocket', title: 'From invite to first commit in minutes', text: 'Invite link, Machine, preset, existing clones and a suggested first task, then everything shared applies in one click.', href: '#day-one' },
        { icon: 'lock', title: 'End-to-end encrypted Teams', text: 'Home admins manage membership and policies without ever reading your encrypted Sessions.', href: '#encryption' },
        { icon: 'check', title: 'Team & Group managed defaults', text: 'Preselect models, machines, permissions, and tightening approval profiles, always explaining why.', href: '#defaults' },
        { icon: 'machines', title: 'Shared Machines & separate users', text: 'Lend a box at Can use or Can manage with separate Linux users and full custodian visibility.', href: '#shared-compute' },
        { icon: 'server', title: 'Team server & cloud sandboxes', text: 'Teammates launch isolated Docker, Vercel or Daytona sandboxes from Team presets without ever seeing a cloud token.', href: '#shared-compute' },
        { icon: 'key', title: 'Brokered model credentials', text: 'Everyone uses the Team’s model accounts while the raw key stays on the custodian’s Machine.', href: '#credentials' },
        { icon: 'cube', title: 'Request policy & where to use', text: 'Restrict formats, models, reasoning effort, and whether a key works only in Team-visible Sessions.', href: '#credentials' },
        { icon: 'gauge', title: 'Per-person & Group limits', text: 'Cap brokered requests, tokens, or reported cost per day, week, or month, with clear coverage.', href: '#limits' },
        { icon: 'pulse', title: 'Usage, CSV export & Activity log', text: 'Inspect spend by person, model, or key, export formula-safe CSV, and audit admin key changes.', href: '#usage-activity' },
        { icon: 'terminal', title: 'API keys for outside tools', text: 'Use Team models from scripts, editors and CI that speak the OpenAI or Anthropic formats.', href: '#external-api' },
        { icon: 'folder', title: 'Templates, profiles, accounts & secrets', text: 'Share templates and Launch Profiles, connected accounts, saved secrets and 1Password references.', href: '#reusable' },
        { icon: 'homes', title: 'OIDC, WorkOS SSO & Directory Sync', text: 'Test sign-in safely, sync WorkOS or GitHub org groups, and never lock people out during IdP outages.', href: '#company-sign-in' },
        { icon: 'file', title: 'Organization policy', text: 'Lock your company Home, turn features off and set defaults on every managed desktop and CLI.', href: '#governance' },
        { icon: 'homes', title: 'Home administration & audit', text: 'Control who can join, who creates Teams, Sign out everywhere, Disable account, and Activity logs.', href: '#governance' },
      ],
    },

    {
      type: 'custom',
      id: 'share',
      eyebrow: 'What you can share',
      title: 'You can share almost everything',
      lede: 'Share sessions, discussions, boards, machines, sandbox presets, model accounts, secrets, workflows and project setups with a person, a Group, the whole Team or a friend at the level you pick. Choose any kind below to see how.',
      html: shareCatalogHTML(),
      mount: mountShareCatalog,
    },

    {
      type: 'custom',
      id: 'grants',
      eyebrow: 'Who gets what',
      title: 'See exactly who can see, steer and use each thing',
      lede: 'Every share stands on its own: sharing a session never shares the machine it runs on, and lending a machine never shares your keys. Pick a person to see what they can do.',
      html: grantsHTML(),
      mount: mountGrants,
    },

    {
      type: 'custom',
      id: 'together',
      eyebrow: 'Live session collaboration',
      title: 'Run agents together, keep approvals yours',
      lede: 'Everyone in a shared session works at their own level: some read along, some steer the agent, and approving its tools stays with you unless you hand that over, person by person.',
      html: togetherHTML(),
      mount: mountTogether,
    },

    {
      type: 'custom',
      id: 'team-sessions',
      eyebrow: 'Team visibility',
      title: 'See what your team is working on before you duplicate it',
      lede: 'Open Team Sessions to scan active shared work, see who is responsible, open a linked Discussion or step in when a teammate hands the session over.',
      html: teamSessionsHTML(),
      mount: mountTeamSessions,
    },

    {
      type: 'custom',
      id: 'keys',
      eyebrow: 'Credentials',
      title: 'Share a key only if you want to, and pick how',
      lede: 'Broker a model account and teammates run models with it while the key stays on your machine. When someone truly needs the value, give it as a direct share, encrypted end to end to their devices.',
      html: keysHTML(),
    },

    {
      type: 'spotlights',
      id: 'collaboration',
      label: 'Public links and Team defaults',
      items: [
        {
          id: 'public-links',
          eyebrow: 'External sharing',
          title: 'Show a session to a client with a read-only link that expires',
          text: 'Need to show a transcript to a client or an outside reviewer? Create a public link from the Share sheet: anyone with it can read along, nobody can steer or approve, and you decide how long it lives and how many times it opens. Embedded visuals load without reaching the network.',
          points: [
            '<b>Bounded exposure.</b> Choose 7 days, 30 days, or never; cap opens at 10, 50, or unlimited; regenerate or delete at any time.',
            '<b>Consent &amp; access log.</b> Enable consent to record viewer IP and user agent for 90 days (with consent off, nothing is logged).',
            '<b>Team policy holds.</b> Your Team’s external-sharing rule gates creating or widening links, and public viewers never borrow your credentials.',
          ],
          pic: { html: PUBLIC_LINK_SHEET, ar: 0.98, w: 500, alt: 'Share sheet for Fix checkout retries: an active public link with Copy link, Expires in 7 days, Maximum uses 50 with 12 used, Require consent on, and Delete or Regenerate.' },
          cap: 'The public link lives in the Share sheet, next to everyone who has access.',
        },
        {
          id: 'session-policy',
          flip: true,
          eyebrow: 'Team defaults & Groups',
          title: 'Decide what new Sessions do on day one',
          text: 'Set Team-wide defaults so new Sessions start Private, Shared, or Always shared at Can steer, choose whether newcomers see history From joining or Earlier too, and organize people into flat Groups like "On-call" or "Mobile" synced straight from your directory.<span id="defaults"></span>',
          points: [
            '<b>Team &amp; Group managed defaults.</b> Preselect model, Machine placement, connected service, permission mode, and approval profile, always showing where each choice came from.',
            '<b>Defaults guide, never trap.</b> Managed defaults preselect without locking, while shared approval profiles only tighten.',
            '<b>External sharing rules.</b> Set external sharing to Allowed, Team admins only, or Disabled, with a preview whenever a Session’s Primary Team changes.',
            '<b>Groups &amp; history horizon.</b> Put a newcomer in the Release Group with history set to From joining so they see new Team shares without retroactive access to older grants.',
          ],
          pic: { ...TEAM_SETTINGS, alt: 'Team Settings with New sessions set to Private, Shared, or Always shared, Sharing outside the Team, and New members see From joining or Earlier too.' },
          cap: 'New-session sharing, external sharing, and history for newcomers, set once per Team.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'follow',
      eyebrow: 'Follow levels & updates',
      title: 'Share a session without forcing notifications on anyone',
      lede: 'One live session, shared with the Team. Each teammate chooses Everything, Important, Quiet or Not following, and a lead session in the same Home can follow another session to receive its updates on the next turn without inheriting extra access or keys. Pick what happens, then change anyone’s level. <a href="/features/agents#orchestrate">See orchestrator sessions →</a>',
      html: followTeamHTML(FOLLOW_TEAM),
      mount: (sec) => mountFollowTeam(sec, FOLLOW_TEAM),
    },

    {
      type: 'walk',
      id: 'day-one',
      eyebrow: 'Guided onboarding',
      title: 'From invite link to a reviewed project setup',
      lede: 'Admins define "What new members get" and preview the exact flow before sending a single invite. An agent can even request the same setup batch for your approval.',
      beats: [
        {
          time: 'Step 1',
          station: 'Invite',
          title: 'Invite by link, email, or QR',
          text: 'Send a transferable link, a mailbox-bound email invite, or a QR code with role and history access set upfront. Links expire after 7 days and show only to the approving person.',
          pic: { ...INVITES, alt: 'Team invitations screen with link, email, and QR options and 7-day expiry.' },
        },
        {
          time: 'Step 2',
          station: 'Join card',
          title: 'Clear invitation card',
          text: 'The invite card names who invited you, the Team, its Home, the role and when it expires. On a mailbox mismatch, switch Accounts or verify the mailbox. Accounts are never silently merged.',
          pic: { ...JOIN_CARD, alt: 'Invitation card naming the Team, its Home, and Member role.' },
        },
        {
          time: 'Step 3',
          station: 'Team setup',
          title: 'Set up for your Team',
          text: 'Pick a Machine, review the Team preset and repositories, and keep the checkout you already have: uncommitted changes and your branch stay exactly as they are.',
          pic: { ...TEAM_SETUP, alt: 'Team setup repositories: keep the checkout already on this Machine or make a fresh clone, per repository.' },
        },
        {
          time: 'Step 4',
          station: 'First task',
          title: 'Per-repo status & first task',
          text: 'Start working in a ready repository immediately while another finishes cloning, with the Team’s suggested first task loaded editable in the composer.',
          pic: { ...NEW_MEMBERS, alt: 'What new members get: shared repositories, required keys, and the suggested first task.' },
        },
        {
          time: 'Step 5',
          station: 'Home tile',
          title: 'Team tile on Home',
          text: 'Your Team stays pinned on Home with Needs your attention and Shared with this Team counts across Machines, Credentials, and Documents.',
          pic: { ...HOME_TILE, alt: 'Team tile pinned on Home with Needs your attention and Shared with this Team counts.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'team-setup',
      eyebrow: 'Team project setup',
      title: 'Review and apply your team’s project setup',
      lede: 'They see everything shared with them, what applies to their account, and what still needs setting up on their machine. One click handles it all with no .env files or setup wiki, pausing in place only when a sudo password or GitHub code needs them. If a step fails, Retry picks up from that step, and the finished setup becomes their defaults in New Session.',
      html: teamSetupHTML(),
      mount: mountTeamSetup,
    },

    {
      type: 'seat',
      id: 'encryption',
      eyebrow: 'End-to-end encrypted Teams',
      title: 'The Home runs the Team. It cannot read the Team’s work.',
      lede: 'Home admins govern membership, identity, and policies without ever holding decryption keys for your Sessions.',
      people: [
        { kind: 'person', id: 'you@happier', label: 'You', sub: 'Keyholder' },
        { kind: 'person', id: 'maya@northstar', label: 'Maya', sub: 'Team Owner' },
        { kind: 'person', id: 'jules@northstar', label: 'Jules', sub: 'Member · Ready' },
        { kind: 'empty', id: 'home', label: 'Happier Home', sub: 'no Session keys' },
      ],
      vows: [
        {
          title: 'Prepare encrypted access',
          text: 'An authorized online keyholder prepares encrypted Team access after the invite is accepted, showing Ready, Needs preparing, or Setup required.',
        },
        {
          title: 'Encrypted labels too',
          text: 'Group names, shared credentials, API keys, and Machine Pools stay encrypted and re-key automatically when members join.',
        },
        {
          title: 'Never falls back to plaintext',
          text: 'Encrypted Session sharing stays locked until recipient envelopes are ready, never silently downgrading to plaintext.',
        },
        {
          title: 'Post-quantum by default',
          text: 'End-to-end encryption uses a hybrid post-quantum key exchange (X25519 with ML-KEM-768) and post-quantum signatures (ML-DSA-65), while Home admins still hold no session keys.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'shared-compute',
      eyebrow: 'Team compute & cloud sandboxes',
      title: 'Compute on demand without handing out cloud tokens',
      lede: 'Publish a few presets once so members can launch their own sandboxes on a shared team server or in the cloud straight from New Session, while the tokens stay on the custodian’s machine. Pick a computer to see what runs there.',
      html: `${computeTopologyHTML({ id: 'teams-ctp', nodes: ['team', 'cloud', 'server'], initial: 'team', label: 'Where your Team’s sessions run', detail: COMPUTE_DETAIL })}${computeFacts()}`,
      mount: (sec) => mountComputeTopology(sec),
    },

    {
      type: 'spotlights',
      id: 'brokered-credentials',
      label: 'Brokered model credentials and External broker API',
      items: [
        {
          id: 'credentials',
          eyebrow: 'Brokered model credentials',
          title: 'Everyone uses the Team’s models, while one person holds the key',
          text: 'Share a connected account, a pool of accounts or a model source with the Team. The key stays on the machine that holds it, and you decide which models, how much reasoning effort and which sessions can use it. The usage view shows who used how much, by day.',
          points: [
            '<b>Pick what it serves.</b> Choose the allowed models and reasoning effort; models Happier has not checked yet are labeled as such.',
            '<b>Pick where it works.</b> Any session you allow, only sessions in this Team, or sessions this Team can see.',
            '<b>Test it first, keep it up.</b> Test a shared credential before members rely on it, and run the broker on one machine or across a pool.',
          ],
          pic: { real: 'team.credential-usage', crop: [756, 270, 1368, 1260], alt: 'Shared credential usage and broker policy controls.' },
          cap: 'Brokered credentials keep raw keys on the custodian’s Machine while enforcing policy.',
        },
        {
          id: 'external-api',
          flip: true,
          eyebrow: 'Outside tools',
          title: 'Use your Team’s models from scripts, editors and CI',
          text: 'Give a script, an editor or a CI job its own API key for a Team model account. External API traffic passes through your Home (not end-to-end encrypted) and enforces request-count limits only. Each key is shown once, can expire after 30 days, 90 days or a year, and changes apply at the next request or admission. When your Team requires company sign-in, the person a key is assigned to authorizes it first.<span id="usage-activity"></span>',
          points: [
            '<b>Works with what you use.</b> OpenAI Responses and Chat Completions, Anthropic Messages, token counting and the model list.',
            '<b>Clear about encryption.</b> Outside tools are not end-to-end encrypted: their requests pass through your Home, and limits count requests.',
            '<b>Usage, CSV &amp; Activity audit.</b> Track brokered usage by person, key, model, Session, and Machine; export formula-safe CSV; and audit every admin change in Activity without logging prompts or secrets.',
          ],
          pic: { html: EXTERNAL_API_SHEET, ar: 0.9, w: 500, alt: 'External API access for the Anthropic Team account: Happier sessions stay private, three API keys (one waiting for its member to authorize), a new key shown once, and Revoke every key.' },
          cap: 'Each outside tool gets its own key, and the model account’s key never leaves Maya’s machine.',
        },
      ],
    },

    {
      type: 'bars',
      id: 'limits',
      eyebrow: 'Spend & request limits',
      title: 'Set limits per credential, per member, per Group, or per person',
      lede: 'Checked on every brokered request. Changes apply at the next request or admission while in-flight calls finish.',
      status: 'Checked on every brokered request.',
      items: [
        { name: 'Whole credential · reported cost · monthly', pct: 72, state: 'active' },
        { name: 'Each member · requests · daily', pct: 48 },
        { name: 'Mobile Group · tokens · weekly', pct: 61 },
      ],
      note: 'Limits cover brokered and external-API use only. Direct delivery bypasses limits; a cost limit requires a price for every allowed model, and unknown spend is marked incomplete, never $0.',
    },

    {
      type: 'tabs',
      id: 'reusable',
      eyebrow: 'Reusable setups',
      title: 'Share all of it: templates, profiles, workflows, accounts and secrets',
      lede: 'Bot templates, Launch Profiles, Workflows and Roles, connected accounts, saved secrets, 1Password references and repo setups can all be shared. Profiles and templates travel without raw values, and anything that gives someone a key says so.',
      railLabel: 'Reusable setups and secrets',
      items: [
        {
          id: 'connected-accounts',
          label: 'Connected accounts',
          icon: 'key',
          title: 'Connected accounts',
          text: 'Share a model account with a Team, then pick which machine its use runs through and who in the Team gets it. Members’ agents use it through your machine: they never see the sign-in, and you can remove access any time.',
          pic: { ...CRED_SHARE, alt: 'Share ChatGPT Pro: choose a Team, the Platform Engineering Team has access, and members’ agents use it through your machine without seeing it.' },
          cap: 'Connected accounts are used through your Machine, never handed over.',
        },
        {
          id: 'bot-templates',
          label: 'Bot templates',
          icon: 'bot',
          title: 'Bot templates',
          text: 'A template has no field for credentials and starts with triggers paused. Teammates click Make my own to copy the setup and connect their own accounts.',
          pic: { ...BOT_TPL, alt: 'Bot template Make my own setup without carried credentials.' },
          cap: 'Templates carry instructions and skills, never raw credentials.',
        },
        {
          id: 'launch-profiles',
          label: 'Launch Profiles',
          icon: 'plan',
          title: 'Launch Profiles',
          text: 'Publish Launch Profiles under Shared with you. Happier refuses raw secret values, so Saved Secrets travel strictly as references.',
          pic: { html: LAUNCH_PROFILE_SHEET, ar: 1.05, w: 500, alt: 'A shared launch profile: NODE_ENV, a Stripe key and a Mapbox token as references, and a pasted database URL refused.' },
          cap: 'Launch Profiles reject raw environment values and reference Saved Secrets instead.',
        },
        {
          id: 'workflows-roles',
          label: 'Workflows & Roles',
          icon: 'workflow',
          title: 'Workflows & Roles',
          text: 'Share Workflows at Can use, Can edit, or Admin with Team-visible Runs and trigger History, share Roles, or Send a copy instead as JSON.',
          pic: { ...WF_FLOW, alt: 'Shared Workflow graph and Role assignments.' },
          cap: 'Share live Workflows with Team-visible Runs, or Send a copy instead as JSON.',
        },
        {
          id: 'saved-secrets',
          label: 'Saved Secrets',
          icon: 'lock',
          title: 'Saved Secrets',
          text: 'Share a Saved Secret with people, a Group, or the Team ("Give them the value"). Recipients can see and copy it, with per-recipient readiness, reveal history, and a switch between Home-managed and end-to-end encrypted storage. For keys nobody should see, share a Connected account through the broker instead.',
          pic: { ...SHARE_SECRET, alt: 'Saved Secret sharing sheet with Give them the value disclosure.' },
          cap: 'Saved Secrets state clearly when you are giving someone the value.',
        },
        {
          id: 'onepassword',
          label: '1Password references',
          icon: 'key',
          title: '1Password references',
          text: 'Share 1Password secret references with your Team so every member resolves values from their own vault, or Move to 1Password from Settings.',
          pic: { ...SECRET_DETAIL, alt: 'Secret detail showing 1Password reference and vault resolution.' },
          cap: 'Each member resolves 1Password references from their own vault.',
        },
        {
          id: 'project-sources',
          label: 'Project setups',
          icon: 'folder',
          title: 'Share how a repo runs, and keep your own choices',
          text: 'Share a project’s setup (scripts, services, ports and machine presets) at Can use, even when you do not own the repository. A teammate imports it by link onto the clone they already have. Their own choices stay on top, every update from the Team is shown before it applies, and each worktree gets its own ports so two copies of a service never collide. A personal setup can move to the Team when it becomes shared.',
          pic: { html: SOURCE_UPDATE_SHEET, ar: 1.0, w: 500, alt: 'An update from the Team for northstar/web: a new Storybook port, a changed test script and a new machine preset, and two worktrees running Storybook on different ports.' },
          cap: 'Team updates are reviewed before they apply; each worktree runs on its own ports.',
        },
      ],
    },

    {
      type: 'tabs',
      id: 'company-sign-in',
      eyebrow: 'Company sign-in & Directory Sync',
      title: 'Bring your identity provider without risking a lockout',
      lede: 'Your identity provider proves who someone is. Only a Team owner makes someone an owner or admin.',
      railLabel: 'Company sign-in and Directory Sync',
      items: [
        {
          id: 'oidc',
          label: 'OIDC & Microsoft Entra',
          icon: 'lock',
          title: 'OIDC & Microsoft Entra',
          text: 'Configure Home- or Team-level OIDC with Test sign-in (creates nothing), Retest required after edits, domain/group allowlists, and blocker checks before removal.',
          pic: { ...AUTH_OIDC, alt: 'Team Authentication with accepted sign-in connections and an Okta OIDC connection that refreshes Group membership at each sign-in.' },
          cap: 'Test sign-in verifies your IdP before anything changes for members.',
        },
        {
          id: 'workos',
          label: 'WorkOS SSO',
          icon: 'key',
          title: 'WorkOS SSO',
          text: 'Generate a one-time Admin Portal link (never stored), let your IT admin connect your IdP, test sign-in, and bind to your Team or verified Home domain.',
          pic: { ...AUTH_WORKOS, alt: 'WorkOS SSO guided four-step connection flow.' },
          cap: 'One-time Admin Portal link lets IT connect your IdP cleanly.',
        },
        {
          id: 'directory-sync',
          label: 'Directory Sync',
          icon: 'team',
          title: 'Directory Sync',
          text: 'Pull members and Groups from WorkOS or a GitHub org (5 min / 30 min / daily repair) with Sync now, pause, and resume. Incomplete evidence never removes access, and IdP outages never lock people out.',
          pic: { ...AUTH_DIR, alt: 'Directory Sync settings with schedule, Sync now, and Group mapping.' },
          cap: 'Pull-based Directory Sync with no inbound endpoint and lockout-safe reconciliation.',
        },
        {
          id: 'team-signin',
          label: 'Team sign-in & admission',
          icon: 'check',
          title: 'Team sign-in & admission',
          text: 'Require a qualifying sign-in method before starting, moving, or sharing a Team Session, and choose Invitation only, Directory provisioned, or Just in time admission.',
          pic: { ...AUTH_ADMISSION, alt: 'Team Authentication with New members By invitation, From the directory, or At first sign-in, and Accepted sign-in set to Only these.' },
          cap: 'Control admission rules without ever letting an IdP mint Owners or Admins.',
        },
        {
          id: 'github-org',
          label: 'GitHub org rules & Apps',
          icon: 'branch',
          title: 'GitHub org rules & Apps',
          text: 'Restrict sign-in by GitHub orgs (any or all match) or bind managed Home and Team GitHub Apps for org identity without personal access tokens.',
          pic: { html: GITHUB_ORG_SHEET, ar: 0.9, w: 500, alt: 'GitHub Team sign-in: members of any listed org, two allowed orgs, the Home and Team GitHub Apps, and Directory Sync every 30 minutes.' },
          cap: 'Bind managed GitHub Apps for org identity without personal access tokens.',
        },
      ],
    },

    {
      type: 'tabs',
      id: 'governance',
      eyebrow: 'Fleet policy & Home administration',
      title: 'Lock managed desktops and govern your self-hosted Home',
      lede: 'Strict machine policy files for desktop and CLI, plus a full Home control panel for owners and admins.',
      railLabel: 'Fleet policy and Home administration',
      items: [
        {
          id: 'policy-file',
          label: 'Organization policy',
          icon: 'file',
          title: 'Lock settings on every managed machine',
          text: 'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup. It locks the company Home, turns features off and sets defaults; every locked setting says Managed by your organization and links to your support page.',
          pic: { html: POLICY_SHEET, ar: 0.95, w: 500, alt: 'Desktop Settings on a managed Mac: the Happier Home and Sharing outside the Team locked with Managed by Northstar Studio, and the permission mode preset to Ask first but still changeable.' },
          cap: 'Locked settings say who manages them; defaults stay changeable.',
        },
        {
          id: 'precedence',
          label: 'Clear default precedence',
          icon: 'plan',
          title: 'Clear default precedence',
          text: 'Locked policy always wins. Otherwise: your explicit choice → personal project → project → member → Group (skipped if Groups disagree) → Team → Home → unlocked policy.',
          pic: { ...TEAM_DEFAULTS, alt: 'Session defaults for the Acme team showing Machine, Agent, permission mode, model, and the credential each runs through.' },
          cap: 'Every default shows where the choice came from.',
        },
        {
          id: 'lifecycle',
          label: 'Member lifecycle & invitations',
          icon: 'team',
          title: 'Member lifecycle & invitations',
          text: 'Suspend and reactivate members without losing Group assignments, remove cleanly while preserving authorship, transfer Managed by to a directory, or archive and restore Teams.',
          pic: { ...MEMBERS, alt: 'Member lifecycle roster with Suspend, Remove, and directory ownership.' },
          cap: 'Suspend, reactivate, remove, or archive cleanly while preserving authorship.',
        },
        {
          id: 'home-admin',
          label: 'Home administration & audit',
          icon: 'homes',
          title: 'Home administration & audit',
          text: 'Claim Home ownership with a 15-minute code, set Who can join (Self-service / Invitation only / Closed) and Team creation (Anyone / Admins / Nobody), Sign out everywhere, Disable accounts, and inspect Home Activity.',
          pic: { ...HOME_ADMIN, alt: 'Home Policies showing who can create an account (Anyone, Invitation only, Nobody) and the encryption storage policy.' },
          cap: 'Full Home governance for self-hosted operators and organization admins.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Teams & Sharing',
      title: 'Every detail for growing teams and self-hosted Homes',
      items: [
        { icon: 'team', title: 'Friends & @username sharing', text: 'Share directly with accepted friends outside your Teams via @username search.' },
        { icon: 'browser', title: 'Share deep links', text: 'Paste a link in chat to jump teammates straight to the right Session and sheet.' },
        { icon: 'target', title: 'Assigned-to-me follows', text: 'Sessions where you are Responsible automatically follow at Important.' },
        { icon: 'chat', title: 'Encrypted Discussions', text: 'Bring teammates and agents into shared rooms with their own audience.', href: '/features/discussions' },
        { icon: 'bot', title: 'Shared Bot attribution', text: 'See asked by, answered by, and using, with requester confirmation on outward writes.', href: '/features/bots' },
        { icon: 'review', title: 'Share Reviews, Tasks & Artifacts', text: 'Share Reviews, Artifacts (Can read / Can use / Can edit / Admin), Project Context documents (with separate document access), Tasks, and collections.', href: '/features/reviews' },
        { icon: 'homes', title: 'Teams across multiple Homes', text: 'Work across company and personal Homes; unreachable Homes show last known data.' },
        { icon: 'server', title: 'Per-worktree ports & services', text: 'Run parallel checkouts per project without port collisions across teammates.', href: '/features/servers' },
        { mark: 'muse', title: 'Muse is brokered-only', text: 'Share Muse accounts with your Team through the broker with zero key exposure.' },
        { icon: 'gauge', title: 'Effort mismatch guidance', text: 'If an agent cannot use an allowed reasoning effort, Happier shows both sets clearly.' },
        { icon: 'lock', title: 'Sandboxes start broker-off', text: 'Sandbox guests launch with the credential broker off by default to prevent leaks.', href: '/features/servers' },
        { mark: 'hetzner', title: 'Hetzner, DigitalOcean, Fly & Docker', text: 'Back Team Machine presets with your own cloud accounts or Docker hosts.', href: '/features/servers' },
        { icon: 'key', title: 'mTLS sign-in', text: 'Authenticate zero-trust networks via client certificates (SAN email or UPN).' },
        { icon: 'workflow', title: 'Unattended Team CI tokens', text: 'Renew Team API tokens cleanly for CI pipelines without manual rotation.', href: '/features/workflows' },
        { icon: 'clock', title: 'Usage & access-log retention', text: '90 days of detailed usage history and public-link access logs, then daily rollups.' },
        { icon: 'check', title: 'Simple Team pricing', text: 'Check Plans for free self-hosted Teams and Cloud Team seat details.', href: '/plans' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'Full CLI parity, end-to-end encryption, brokered APIs, and strict policy',
      rows: [
        {
          title: 'Typed Actions & CLI',
          claim: 'App, CLI, and MCP parity',
          body: 'Every Team, member, Group, credential, secret, Machine preset, and Home governance operation is a typed Action across app, CLI, and MCP.',
          specs: [
            ['CLI', 'happier teams · credentials · secrets · session access · machines presets · home audit'],
            ['Bearer custody', 'Invite links show only on the approving person’s screen, never to agents'],
            ['Approval', 'Destructive and membership mutations require human confirmation'],
            ['Machine summary', 'Shows all active jobs on a shared Machine to its custodian'],
          ],
          code: LEDGER_CLI_CODE,
          cap: 'Typed Actions across app, CLI, and MCP with human confirmation on mutations.',
        },
        {
          title: 'End-to-end encrypted Teams',
          claim: 'Wrapped keys, no plaintext fallback',
          body: 'Home admins manage membership and policies, never your Session keys. Sharing stays locked until recipient envelopes are ready.',
          specs: [
            ['Key envelopes', 'Per-recipient wrapped keys; never a plaintext fallback'],
            ['Readiness', 'Prepare encrypted access & Re-prepare from any online keyholder'],
            ['Encrypted labels', 'Groups, shared credentials, API keys, and Machine Pools'],
            ['Direct secrets', 'Saved Secrets switch between Home-managed and E2EE'],
          ],
          code: LEDGER_E2EE_CODE,
          cap: 'Per-recipient wrapped key envelopes prepared on keyholding devices.',
        },
        {
          title: 'Credential broker & external API',
          claim: 'Brokered by default, honest limits',
          body: 'Raw keys stay on the custodian’s Machine by default, with optional disclosed direct delivery and OpenAI/Anthropic-compatible external endpoints.',
          specs: [
            ['Delivery', 'Brokered (default) · Direct (disclosed)'],
            ['External API', '/api/provider-broker/v1 (/responses, /chat/completions, /messages, /models)'],
            ['Limits', 'Enforced on next brokered request; external API tracks request counts only'],
            ['Exports', 'Formula-safe CSV generated on the keyholding client'],
          ],
          code: EXTERNAL_API_CODE,
          cap: 'Brokered delivery keeps raw keys local; external API tracks request counts only.',
        },
        {
          title: 'Identity, directory & policy precedence',
          claim: 'Fail-closed policy, lockout-safe sync',
          body: 'Identity providers never grant Owner or Admin roles, Directory Sync pulls safely with no inbound endpoint, and policy files fail closed per field.',
          specs: [
            ['Precedence', 'Locked policy > choice > personal project > project > member > Group > Team > Home'],
            ['Directory Sync', 'WorkOS & GitHub org pull (5m / 30m / daily); additive Groups'],
            ['Policy reach', 'Desktop, CLI and daemon read policy.json at startup'],
            ['Feature switches', 'Teams, credentials, external API, sharing, pools, and friends'],
          ],
          code: POLICY_JSON_CODE,
          cap: 'Strict machine policy files fail closed per field on desktop and CLI/daemon.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Common questions about Teams & Sharing',
      items: [
        [
          'Can a Home admin or Team owner read our encrypted Sessions?',
          'No. On end-to-end encrypted accounts, Home admins govern membership, identity, and policies, not your Session keys. Recipient key envelopes are prepared directly on keyholding members’ devices.',
        ],
        [
          'How do credential limits work, and what do they cover?',
          'Limits can cap requests, tokens, or reported cost per whole credential, per member, per Group, or per person on a daily, weekly, or monthly window. They cover brokered and external-API requests (external API tracks request counts only); direct delivery bypasses limits, and cost limits require a price for every allowed model.',
        ],
        [
          'If I give a teammate Can steer on my Session, can they approve bash commands on my laptop?',
          'No. Runtime permission approval is a separate per-person switch ("Can approve runtime permission requests"). Without it, teammates can send prompts and queue follow-ups, while every tool approval still comes to you.',
        ],
        [
          'What is the difference between sharing a Connected account and sharing a Saved Secret?',
          'Sharing a Connected account through Happier’s broker lets teammates use the model while the raw key stays on your Machine. Sharing a Saved Secret ("Give them the value") gives recipients the actual value so they can see and copy it.',
        ],
        [
          'Can I share a Session with someone outside my Team?',
          'Yes, if your Team’s external-sharing policy allows it. You can share directly with accepted Friends (@username) or create a read-only public link with expiry, max uses, consent logging, and a no-network view.',
        ],
        [
          'What does a new Team member see from before they joined?',
          'Your Team’s history policy decides whether new members see Sessions From joining or Earlier too. An authorized online keyholder prepares encrypted Team access after the invite is accepted.',
        ],
        [
          'What happens when someone leaves our company or is suspended?',
          'Suspending a member stops future access while keeping their Group assignments intact if you reactivate them. Changes apply at the next request or admission. Removing a member cascades Group memberships and membership-lifetime grants, blocks new Machine preset creations, and preserves prior authorship.',
        ],
        [
          'Does Directory Sync remove people if our IdP goes down?',
          'No. Directory Sync pulls from WorkOS or your GitHub org on a 5-minute, 30-minute, or daily repair schedule, and incomplete evidence never removes access.',
        ],
        [
          'Can our developers use Team model credentials from other editors or scripts?',
          'Yes. Create an External API key to call /api/provider-broker/v1 (OpenAI Responses, Chat Completions, and Anthropic Messages). Note that External API traffic is not end-to-end encrypted, enforces request-count limits only, and does not record cost.',
        ],
        [
          'Is a shared Machine a security sandbox?',
          'No. Shared Machines are for people you trust. Happier offers separate Linux users per guest and gives the custodian a full work summary with stop controls, while Can manage never lets an admin attach to another person’s terminal.',
        ],
        [
          'Does policy.json apply to phones and browsers?',
          'No. Organization Policy (policy.json) applies to desktop and CLI/daemon installs only and takes effect after a restart. Browser and mobile clients do not read local machine policy files.',
        ],
        [
          'Can I turn Teams off on my self-hosted Home?',
          'Yes. Teams, shared credentials, external API, session sharing, public links, Machine Pools, and Friends each have explicit server feature switches.',
        ],
        [
          'How are Team seats priced?',
          'Self-hosted Teams are free for any size. Visit our Plans page for Happier Cloud Team details.',
        ],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/accounts/teams',
    title: 'Bring your team into one Home',
    text: 'Start a Team on Happier Cloud or self-host your own Home. Share live Sessions, Machines and brokered model credentials on your terms.',
    gaTitle: 'Bring your team into one Home',
    gaText: 'Install Happier and share live Sessions, Machines, and brokered model credentials with your team.',
  },
};
