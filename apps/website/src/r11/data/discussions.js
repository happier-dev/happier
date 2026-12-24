import { FEATURE_ACTION_COUNTS } from '../generated/actions-catalog.js';
// Round 11 · Discussions. Copy: locked Neon Copy Sheet r11/copy/discussions.md VERBATIM.
// Composition: centered hero with fresh 2× room-hero + real phone frame → 12-mark 48px dotted ecosystem wall (#ecosystem)
// → 18-row full feature index (#capabilities) → the room as the app draws it (#ask-by-name: 3 scenarios, the
// Participants panel and its answer-policy menu, live) → 4 alternating spotlights (#policies, #drafts, #second-opinion,
// #item-comments; popover frames cropped to the popover) → Discussion Workflows (#workflows: Panel, Debate, Review &
// converge, round by round) → 5-stop round loop (#rounds) → outside-thread sync diagram (#sync) → 6-tab room tools (#room-tools)
// → 12-tile Everything else grid (#everything-else) → 4-row Under the hood ledger (#under-the-hood)
// → 12-question FAQ (#faq) → close (#waitlist).
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { followHTML, mountFollow } from '../engines/follow.js';
import { externalThreadsHTML, mountExternalThreads } from '../shared/externalThreads.js';
import { PARTICIPANTS_POLICY as POLICIES, POLICY_POPOVER } from '../shared/discussionCaptures.js';

/* ── Follow levels in a room (#follow-levels). Agents in a Discussion hear it at their own level; new participants start
   Quiet (protocol sessionFollow test "defaults new Discussion participants to Quiet"). A plain message reaches Everything
   followers only; a direct @ask is an answer obligation that reaches the asked agent at any level. */
const FOLLOW_ROOM = {
  id: 'room-follow',
  palette: 'daybreak',
  label: 'What happens in the room',
  source: { icon: 'chat', title: 'Retry cap during deploys', sub: 'Discussion · 3 people, 4 agents' },
  events: [
    { id: 'message', kind: 'message', seg: 'A teammate writes', say: 'Ana writes to the room without addressing anyone.',
      card: `<div class="efl__msg"><span class="efl__av" aria-hidden="true">AS</span><p><b>Ana Silva</b><span>Should the retry cap stay at 5 while the relay restarts mid-deploy?</span></p></div>` },
    { id: 'ask', kind: 'message', seg: '@Claude Code', direct: ['Claude Code'], say: 'Ana asks Claude Code by name.',
      card: `<div class="efl__msg"><span class="efl__av" aria-hidden="true">AS</span><p><b>Ana Silva</b><span><b>@Claude Code</b> is 5 attempts enough for the 8 s connection drain?</span></p></div>` },
    { id: 'failed', kind: 'failed_or_stopped', seg: 'A reply stops', say: 'Antigravity stops mid-reply.',
      card: `<div class="efl__msg"><span class="efl__av efl__av--agent" aria-hidden="true"><canvas data-mark="antigravity" data-size="18"></canvas></span><p><b>Antigravity <em>Fresh model</em></b><span>Checking the staging drain numbers…</span></p></div>
        <div class="efl__card" data-tone="ember"><p><i></i>Stopped</p><p>Antigravity couldn’t finish its reply. Ask it again or ask someone else.</p></div>` },
  ],
  followers: [
    { av: 'BO', name: 'Ben Okafor', sub: 'Person · Everything', kind: 'person', level: 'everything' },
    { av: 'MK', name: 'Mei Kato', sub: 'Person · Important', kind: 'person', level: 'important' },
    { mark: 'claude', name: 'Claude Code', sub: 'Session · joined Quiet', kind: 'session', level: 'quiet' },
    { mark: 'codex', name: 'Codex', sub: 'Session · Important', kind: 'session', level: 'important' },
    { icon: 'bot', name: 'Release Bot', sub: 'Bot · reads along at Everything', kind: 'session', level: 'everything' },
  ],
  note: 'Levels decide what someone hears, never what they may do or see: following never changes access, a mention is still only a request to reply, and mute silences an agent without removing it.',
};

const ROOM_HERO = { r11: 'discussions/room-hero', size: [2880, 1880] };
const DRAFTS = { r11: 'discussions/draft-review', size: [2880, 1880] };
const SECOND_OPINION = { r11: 'discussions/second-opinion', size: [2880, 1880] };
const DOC_COMMENTS = { r11: 'discussions/doc-task-comments', size: [2880, 1880] };

const ROUNDS_RUN = { r11: 'discussions/rounds-run', size: [2880, 1880] };
const ROUNDS_PARALLEL = { r11: 'discussions/rounds-parallel', size: [2880, 1880] };
const ROUNDS_SUMMARY = { r11: 'discussions/rounds-summary', size: [2880, 1880] };
const ROUNDS_DEBATE = { r11: 'discussions/rounds-debate', size: [2880, 1880] };
const ROUNDS_SAVE = { r11: 'discussions/rounds-save', size: [2880, 1880] };

const CHECKIN = { r11: 'discussions/checkin-banner', size: [2880, 1880] };
const BRIDGE = { r11: 'discussions/discussion-bridge', size: [2880, 2360] };
const HANDOFF = { r11: 'discussions/selection-handoff', size: [2880, 1880] };
const LIFECYCLE = { r11: 'discussions/invite-lifecycle', size: [2880, 1880] };
const STORAGE = { r11: 'discussions/storage-view', size: [2880, 1880] };
const FILTERS = { r11: 'discussions/list-filters', size: [2880, 1880] };

// Crops keep every popover, banner, and thread column whole and readable without wasting frame width on the left rail.
const FULL_ROOM = [0, 0, 2880, 1880];
// Popovers and round threads, cropped so the popover or the run fills the frame (coordinates read off the 2880×1880 exports).
const RUN_POPOVER = [1184, 428, 1200, 1144];
const SAVE_POPOVER = [1820, 265, 1020, 950];
const ROUND_THREAD = [1030, 400, 1560, 1240];
const DEBATE_THREAD = [1030, 470, 1560, 1150];

const dotIcon = (name, size) => `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintAll = (root) => {
  paintMarks(root, theme());
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], { size, theme: theme(), pitch: size < 40 ? 1.8 : 2.4, depth: 0.9, accent: 0.5 });
  });
};

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const LOCK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const CHEV = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const PLAY = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.6v12.8a.9.9 0 0 0 1.37.77l10.2-6.4a.9.9 0 0 0 0-1.54L9.37 4.83A.9.9 0 0 0 8 5.6z"/></svg>';
const SEND = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
const PEOPLE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.2c2.3.1 4 1.6 4.5 4.3"/></svg>';

/* ── Agents answer only when you ask (#ask-by-name) ────────────────────────────────────────────────────────────────────
   The room as the app draws it (r11/media/discussions/participants-policy, room-hero): a header with the participant
   stack, the thread, the composer (@ and Run…), and the Participants panel with each agent's answer-policy menu. The
   four policy names and their one-line hints are the app's own strings. Changing a policy re-renders what each asked
   agent does: When addressed and Watches answer or pass, Reads only never answers, Drafts for approval lands a private
   card with Decline and Post. */
const POLICY = {
  addressed: { label: 'Answers when addressed', hint: 'A mention or a reply to it. The default.' },
  reads: { label: 'Reads only', hint: 'Reads along; never answers here' },
  drafts: { label: 'Drafts for approval', hint: 'You post its answer, or discard it' },
  watches: { label: 'Watches and speaks up', hint: 'Reads every message and may answer. Uses turns even when it stays quiet.' },
};
const PEOPLE_IN = [
  { id: 'ana', ini: 'AS', name: 'Ana Silva', sub: 'Here now', c: '#8b6cf6', on: true },
  { id: 'ben', ini: 'BO', name: 'Ben Okafor', sub: 'Here now', c: '#e0577a', on: true },
  { id: 'mei', ini: 'MK', name: 'Mei Kato', sub: 'Read up to 10:44', c: '#1fa39a' },
  { id: 'you', ini: 'LB', name: 'You', sub: 'Owner', c: 'linear-gradient(135deg,#f59e42,#e0577a)' },
];
const AGENTS_IN = {
  checkout: { name: 'Checkout UI retry states', short: 'Checkout UI', mark: 'claude', sub: 'Session · Opus 5.5', tag: 'Opus 5.5',
    answer: 'A relay restart takes at most 2.6 s here, and the client keeps trying for 12.4 s, so checkout rides through a restart.', foot: 'Answered in its own session · 1m 12s' },
  anti: { name: 'Antigravity', short: 'Antigravity', mark: 'antigravity', sub: 'Model · a session of yours', tag: 'Model', pass: 'nothing to add on retries' },
  release: { name: 'Release Bot', short: 'Release Bot', icon: 'bot', sub: 'Bot · Team Acme', tag: 'Bot',
    answer: 'Pending retries show “Retrying…” with 800 ms backoff across 5 attempts.', foot: 'Read the Discussion up to your question' },
};
const DSR_SCENES = [
  { id: 'ask', label: 'Ask two agents by name', asked: ['checkout', 'anti', 'release'] },
  { id: 'people', label: 'Talk to people only', asked: [] },
  { id: 'unselected', label: 'An @name you didn’t pick', asked: [] },
];
const avatar = (p, size = 30) => p.mark ? `<span class="dsr__av dsr__av--agent" aria-hidden="true">${dotMark(p.mark, size > 28 ? 18 : 15)}</span>`
  : p.icon ? `<span class="dsr__av dsr__av--agent" aria-hidden="true">${dotIcon(p.icon, size > 28 ? 18 : 15)}</span>`
  : `<span class="dsr__av" style="--av:${p.c}" aria-hidden="true">${p.ini}${p.on ? '<i></i>' : ''}</span>`;
const msg = (who, time, body, { tag = '', foot = '', cls = '' } = {}) => `<li class="dsr__m ${cls}">${avatar(who)}<div><p class="dsr__mh"><b>${esc(who.name)}</b>${tag ? `<span class="dsr__tag">${esc(tag)}</span>` : ''}<time>${time}</time></p><p class="dsr__mb">${body}</p>${foot ? `<p class="dsr__mf">${foot}</p>` : ''}</div></li>`;
const ANA = PEOPLE_IN[0], YOU = PEOPLE_IN[3];

function dsrThread(scene, pol, st) {
  const out = [msg(ANA, '10:31', 'Should the retry cap stay at 5 during a deploy, or back off for up to a minute?')];
  if (scene.id === 'ask') {
    out.push(msg(YOU, '10:36', `${scene.asked.map((k) => `<span class="dsr__at">@${esc(AGENTS_IN[k].name)}</span>`).join(' ')} is 5 attempts enough if the relay restarts mid-deploy?`));
    scene.asked.forEach((k, i) => {
      const a = AGENTS_IN[k], p = pol[k], t = `10:3${7 + i}`;
      const text = a.answer || 'Agrees with the 800 ms backoff; nothing new to add.';
      if (p === 'reads') { out.push(`<li class="dsr__line">${avatar(a, 22)}<span><b>${esc(a.short)}</b> reads only here, so it didn’t answer</span></li>`); return; }
      if (p === 'drafts') {
        const d = st.drafts[k];
        if (d === 'declined') { out.push(`<li class="dsr__line">${avatar(a, 22)}<span>You declined <b>${esc(a.short)}</b>’s draft · nobody else saw it</span></li>`); return; }
        if (d === 'posted') { out.push(msg(a, t, esc(text), { tag: a.tag, foot: `${CHECK}<span>Posted by you · ${esc(a.short)} stays the author</span>` })); return; }
        out.push(`<li class="dsr__draft">${avatar(a)}<div><p class="dsr__mh"><b>${esc(a.name)}</b><span class="dsr__tag dsr__tag--draft">Draft · only you see this</span></p><p class="dsr__mb">${esc(text)}</p><p class="dsr__dacts"><button type="button" class="dsr__btn" data-dsr-decline="${k}">Decline</button><button type="button" class="dsr__btn dsr__btn--pri" data-dsr-post="${k}">Post</button></p></div></li>`);
        return;
      }
      if (a.pass) { out.push(`<li class="dsr__line">${avatar(a, 22)}<span><b>${esc(a.short)}</b> passed · ${esc(a.pass)}</span></li>`); return; }
      out.push(msg(a, t, esc(text), { tag: a.tag, foot: `<span>${esc(a.foot)}</span>` }));
    });
    return out.join('');
  }
  out.push(msg(AGENTS_IN.checkout, '10:37', esc(AGENTS_IN.checkout.answer), { tag: 'Opus 5.5', foot: `<span>${AGENTS_IN.checkout.foot}</span>` }));
  if (scene.id === 'people' || st.sent) {
    const text = scene.id === 'people' ? 'Looks good. Let’s lock 800 ms backoff with jitter for Thursday’s release.' : 'Hey @antigravity can you double-check the staging drain numbers before we merge?';
    out.push(msg(YOU, '10:41', esc(text), { foot: `${CHECK}<span>Sent to Ana, Ben and Mei · no agent was asked</span>` }));
    const watching = Object.keys(AGENTS_IN).filter((k) => pol[k] === 'watches');
    out.push(`<li class="dsr__line dsr__line--quiet"><span>${watching.length
      ? `<b>${watching.map((k) => esc(AGENTS_IN[k].short)).join(' and ')}</b> watches this room and may speak up · it uses turns even when it stays quiet`
      : 'Nobody was mentioned, so every agent stays quiet · 0 turns used'}</span></li>`);
  }
  if (scene.id === 'unselected' && st.asked) {
    out.push(msg(YOU, '10:41', '<span class="dsr__at">@Antigravity</span> can you double-check the staging drain numbers before we merge?'));
    out.push(msg(AGENTS_IN.anti, '10:42', 'Staging drains in 6.8 s at p95 and 7.9 s at worst, so an 8 s drain window holds with a little room.', { tag: 'Model', foot: '<span>Read the Discussion up to your question</span>' }));
  }
  return out.join('');
}
function dsrComposer(scene, st) {
  if (scene.id === 'unselected' && !st.sent && !st.asked) {
    return `<div class="dsr__warn" role="status"><p><b>@antigravity isn’t selected.</b> Pick it from the @ menu to ask it, or send this to people only.</p><p class="dsr__dacts"><button type="button" class="dsr__btn" data-dsr-text>Send as text</button><button type="button" class="dsr__btn dsr__btn--pri" data-dsr-pick>Ask Antigravity</button></p></div>
      <div class="dsr__comp"><p class="dsr__in">Hey <span class="dsr__raw">@antigravity</span> can you double-check the staging drain numbers before we merge?</p><p class="dsr__tools"><span class="dsr__tool">@</span><span class="dsr__tool dsr__tool--run">${PLAY}Run…</span><span class="dsr__hint">Mention an agent to have it answer</span><span class="dsr__send">${SEND}</span></p></div>`;
  }
  return `<div class="dsr__comp"><p class="dsr__in dsr__in--ph">Write to everyone here…</p><p class="dsr__tools"><span class="dsr__tool">@</span><span class="dsr__tool dsr__tool--run">${PLAY}Run…</span><span class="dsr__hint">Mention an agent to have it answer</span><span class="dsr__send">${SEND}</span></p></div>`;
}
const dsrPanel = (pol) => `<p class="dsr__ph">${PEOPLE}<span><b>Participants</b><small>Retry cap during deploys · 4 people, 3 agents</small></span></p>
  <p class="dsr__pl"><span>People</span><span>4</span></p>
  <ul class="dsr__group">${PEOPLE_IN.map((p) => `<li>${avatar(p, 28)}<span><b>${esc(p.name)}</b><small>${esc(p.sub)}</small></span></li>`).join('')}</ul>
  <p class="dsr__pl"><span>Agents</span><span>Each keeps its own session, machine and approvals</span></p>
  <ul class="dsr__group">${Object.entries(AGENTS_IN).map(([k, a]) => `<li data-dsr-agent="${k}">${avatar(a, 28)}<span><b>${esc(a.name)}</b><small>${esc(a.sub)}</small></span>
    <button type="button" class="dsr__pol" data-dsr-pol="${k}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(a.name)} answers: ${esc(POLICY[pol[k]].label)}"><span>${esc(POLICY[pol[k]].label)}</span>${CHEV}</button></li>`).join('')}</ul>
  <p class="dsr__pfoot">${LOCK}<span>Only invited people can read this. A mention never grants permission.</span></p>
  <div class="dsr__menu" role="menu" data-dsr-menu hidden></div>`;

// How each agent answers when the page opens; the server HTML draws the first scene with it (what the mount paints first),
// so the room has its final height before the script arrives.
const DSR_POL = { checkout: 'addressed', anti: 'addressed', release: 'drafts' };
const DSR_ST = { drafts: {}, sent: false, asked: false };
function dsrSummary(sc, pol, st) {
  if (sc.id === 'people') return ['0 agents asked · 0 turns', 'A message with no mention reaches people only. No agent wakes, and none is billed.'];
  if (sc.id === 'unselected') return st.asked ? ['1 agent asked', 'You picked Antigravity, so it was asked and answered in the room.']
    : st.sent ? ['Sent as text · 0 turns', 'Posted to people only. Antigravity was not asked.']
    : ['Held in the composer', 'A typed @name that isn’t selected never asks an agent by accident, and never gets missed silently either.'];
  const n = (p) => sc.asked.filter((k) => pol[k] === p).length;
  const drafts = sc.asked.filter((k) => pol[k] === 'drafts' && !st.drafts[k]).length;
  return [`${sc.asked.length} asked${drafts ? ` · ${drafts} draft for you` : ''}`, `${sc.asked.length - n('reads')} of ${sc.asked.length} asked agents could answer. ${drafts ? 'A Drafts for approval answer waits privately for your Post or Decline.' : n('reads') ? 'Reads only agents follow along but never answer here.' : 'Each answers in its own session, with its own machine and approvals.'}`];
}
const askByNameHTML = () => `
  <div class="dsr" data-dsr>
    <div class="dsr__tabs" role="tablist" aria-label="What happens when you post">
      ${DSR_SCENES.map((s, i) => `<button type="button" class="dsr__tab" role="tab" id="dsr-t-${s.id}" aria-controls="dsr-panel" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-dsr-i="${i}"><i></i><span>${s.label}</span></button>`).join('')}
    </div>
    <div class="ed-plate dsr__stage" data-palette="daybreak" data-disc="0.5,0.2,1.05">
      <canvas class="art" aria-hidden="true"></canvas>
      <div class="dsc-glass dsr__win" id="dsr-panel" role="tabpanel" aria-labelledby="dsr-t-ask">
        <header class="dsr__hdr">
          <div class="dsr__ttl"><b>Retry cap during deploys</b>
            <p class="dsr__meta"><span class="dsr__stack" aria-hidden="true">${PEOPLE_IN.map((p) => `<span style="--av:${p.c}">${p.ini}</span>`).join('')}<span class="dsr__stack-a">${dotMark('claude', 12)}</span><span class="dsr__stack-a">${dotMark('antigravity', 12)}</span></span><span>4 people, 3 agents</span><span aria-hidden="true">·</span><span>PAY-212</span><span aria-hidden="true">·</span><span class="dsr__lock">${LOCK}Invited only</span></p>
          </div>
          <p class="dsr__hacts" aria-hidden="true"><span class="dsr__hbtn"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Invite</span><span class="dsr__hico dsr__hico--on">${PEOPLE}</span><span class="dsr__hico">•••</span></p>
        </header>
        <div class="dsr__body">
          <div class="dsr__main">
            <p class="dsr__day"><span>Today</span></p>
            <ol class="dsr__thread" data-dsr-thread aria-live="polite">${dsrThread(DSR_SCENES[0], DSR_POL, DSR_ST)}</ol>
            <div class="dsr__dock" data-dsr-dock>${dsrComposer(DSR_SCENES[0], DSR_ST)}</div>
          </div>
          <aside class="dsr__panel dsc-glass" aria-label="Participants" data-dsr-panel>${dsrPanel(DSR_POL)}</aside>
        </div>
      </div>
    </div>
    <p class="dsr__status" aria-live="polite" data-dsr-status>${dsrSummary(DSR_SCENES[0], DSR_POL, DSR_ST)[1]}</p>
  </div>`;

function mountAskByName(sec) {
  const root = sec.querySelector('[data-dsr]');
  if (!root) return;
  const q = (s) => root.querySelector(s);
  const tabs = [...root.querySelectorAll('[data-dsr-i]')];
  const thread = q('[data-dsr-thread]'), dock = q('[data-dsr-dock]'), panel = q('[data-dsr-panel]'), status = q('[data-dsr-status]');
  const pol = { ...DSR_POL };
  let cur = 0, st = { drafts: {}, sent: false, asked: false }, menuFor = null;

  const paintThread = () => {
    const sc = DSR_SCENES[cur];
    thread.innerHTML = dsrThread(sc, pol, st);
    dock.innerHTML = dsrComposer(sc, st);
    const [, s] = dsrSummary(sc, pol, st); status.textContent = s;
    paintAll(thread); paintAll(dock);
  };
  const paintPanel = () => { panel.innerHTML = dsrPanel(pol); paintAll(panel); };
  const closeMenu = (focus) => {
    const m = q('[data-dsr-menu]'); if (!m || m.hidden) return;
    m.hidden = true; const b = q(`[data-dsr-pol="${menuFor}"]`); b?.setAttribute('aria-expanded', 'false'); if (focus) b?.focus(); menuFor = null;
  };
  const openMenu = (k, focus) => {
    const m = q('[data-dsr-menu]'), btn = q(`[data-dsr-pol="${k}"]`), row = q(`[data-dsr-agent="${k}"]`);
    menuFor = k; btn.setAttribute('aria-expanded', 'true');
    m.innerHTML = Object.entries(POLICY).map(([id, p]) => `<button type="button" role="menuitemradio" aria-checked="${pol[k] === id}" data-dsr-set="${id}"><span><b>${esc(p.label)}</b><small>${esc(p.hint)}</small></span>${pol[k] === id ? CHECK : ''}</button>`).join('');
    m.hidden = false;
    // Open under the row, or above it when the menu would run past the bottom of the panel (the app flips the same way).
    const below = row.offsetTop + row.offsetHeight - 4;
    m.style.top = `${below + m.offsetHeight > panel.offsetTop + panel.offsetHeight + 24 ? row.offsetTop - m.offsetHeight + 4 : below}px`;
    if (focus) m.querySelector('[aria-checked="true"]')?.focus();
  };
  const select = (i, focus = false) => {
    cur = (i + DSR_SCENES.length) % DSR_SCENES.length; st = { drafts: {}, sent: false, asked: false };
    tabs.forEach((t, k) => { const on = k === cur; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus(); });
    q('#dsr-panel').setAttribute('aria-labelledby', `dsr-t-${DSR_SCENES[cur].id}`);
    paintThread();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(i));
    t.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); select(cur + d, true); });
  });
  root.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t || !root.contains(t)) { if (!e.target.closest('[data-dsr-menu]')) closeMenu(); return; }
    if (t.dataset.dsrPol) { const k = t.dataset.dsrPol; if (menuFor === k) closeMenu(); else { closeMenu(); openMenu(k, e.detail === 0); } return; }
    if (t.dataset.dsrSet) {
      const k = menuFor; pol[k] = t.dataset.dsrSet; delete st.drafts[k]; closeMenu(); paintPanel(); paintThread();
      q(`[data-dsr-pol="${k}"]`)?.focus();
      status.textContent = `${AGENTS_IN[k].name} is set to ${POLICY[pol[k]].label}: ${POLICY[pol[k]].hint.replace(/\.$/, '')}.`;
      return;
    }
    if (t.dataset.dsrPost) { st.drafts[t.dataset.dsrPost] = 'posted'; paintThread(); status.textContent = 'Posted under Release Bot’s own name, after a fresh check that it can still post here.'; return; }
    if (t.dataset.dsrDecline) { st.drafts[t.dataset.dsrDecline] = 'declined'; paintThread(); status.textContent = 'Declined privately. Nobody else in the room ever saw the draft.'; return; }
    if (t.hasAttribute('data-dsr-text')) { st.sent = true; paintThread(); return; }
    if (t.hasAttribute('data-dsr-pick')) { st.asked = true; paintThread(); return; }
    closeMenu();
  });
  root.addEventListener('keydown', (e) => {
    const m = q('[data-dsr-menu]'); if (!m || m.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); return; }
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault();
    const items = [...m.querySelectorAll('button')], at = items.indexOf(document.activeElement);
    items[(at + d + items.length) % items.length].focus();
  });
  document.addEventListener('click', (e) => { if (menuFor && !root.contains(e.target)) closeMenu(); });
  paintPanel(); select(0);
  // The Release bot's answer menu opens once, large and legible, the first time the room scrolls into view.
  let shown = false;
  new IntersectionObserver(([e]) => { if (e.isIntersecting && !shown) { shown = true; if (window.innerWidth > 1040) openMenu('release'); } }, { threshold: 0.45 }).observe(q('.dsr__win'));
}

/* ── Discussion Workflows (#workflows) ──────────────────────────────────────────────────────────────────────────────────
   The composer's five built-in Run… patterns, with the app's own one-line descriptions (rounds-run frame; protocol
   workflows/builtins/catalog.ts): Fresh opinions, Answer + review, Panel, Debate and Review & converge. A run sits in the thread as the app draws it (rounds-debate frame): a run strip with
   its round count and Pause / Stop, round dividers, "Round N" tags, passes, a digest per round, and a closing synthesis
   with Another round and Save as pattern. Each agent answers from its own session; the stance chips are labels for
   this page. */
const A = {
  checkout: { name: 'Checkout UI retry states', mark: 'claude', tag: 'Opus 5.5' },
  sol: { name: 'GPT-6 Sol', mark: 'codex', tag: 'Model' },
  anti: { name: 'Antigravity', mark: 'antigravity', tag: 'Model' },
};
const WF = {
  fresh: {
    label: 'Fresh opinions', desc: 'Each answers on its own; a synthesis can close it', q: 'Is 5 attempts enough if the relay restarts mid-deploy?',
    steps: [
      { label: 'Answers', strip: 'answering on their own', rows: [
        { a: 'checkout', tag: 'Answer 1', chip: 'Enough', tone: 'live', text: 'Yes. A restart takes at most 2.6 s here, and 5 attempts with backoff cover about 12 s.' },
        { a: 'sol', tag: 'Answer 2', chip: 'Raise it', tone: 'sun', text: 'Not on slow networks. Staging drains in up to 7.9 s, so the last attempt can land mid-drain.' },
        { a: 'anti', tag: 'Answer 3', chip: 'Use a budget', tone: 'azure', text: 'Swap the count for a 15 s budget with jitter, so slow clients keep trying a little longer.' },
      ], digest: '3 answers · one says enough, two want more room' },
      { label: 'Synthesis', synth: { head: 'Keep 5 for now, add a time budget next.', text: '5 attempts ride through a normal restart; a 15 s budget covers slow networks during a long drain.', same: 'Same: restarts are short', diff: 'Differ: slow networks' } },
    ],
  },
  answer: {
    label: 'Answer + review', desc: 'One answers; another reviews that answer', q: 'Write the banner copy for a retry that takes longer than 5 s.',
    steps: [
      { label: 'Answer', strip: 'answering', rows: [
        { a: 'checkout', tag: 'Answer', chip: 'Draft', tone: 'azure', text: '“Still trying to reach the payment service. Your card has not been charged.”' },
      ], digest: 'One answer from Checkout UI retry states' },
      { label: 'Review', strip: 'reviewing the answer', rows: [
        { a: 'sol', tag: 'Review', chip: '1 change', tone: 'sun', text: 'Say what the person can do: add “You can keep this page open.” and drop “payment service”.' },
      ], digest: 'GPT-6 Sol suggests one change' },
      { label: 'Settled', synth: { head: 'Settled after one review.', text: '“Still trying. Your card has not been charged, and you can keep this page open.”', same: 'Kept: not charged', diff: 'Changed: plainer words' } },
    ],
  },
  panel: {
    label: 'Panel', desc: 'Several plan; a synthesis settles the plan', q: 'Plan the rollout of the 15 s retry budget.',
    steps: [
      { label: 'Plans', rows: [
        { a: 'checkout', chip: 'UI first', tone: 'azure', text: 'Ship the “Still trying…” banner behind a flag, then raise the budget once the copy is live.' },
        { a: 'sol', chip: 'Server first', tone: 'azure', text: 'Raise the budget on staging, measure the p95 drain for a day, then flip the clients.' },
        { a: 'anti', chip: 'Staged', tone: 'azure', text: 'Staging, then 10% of checkout traffic, with a rollback if errors pass 0.5%.' },
      ], digest: 'Three plans · all start on staging' },
      { label: 'Synthesis', synth: { head: 'One plan in three steps.', text: 'Measure on staging first, roll to 10% with a rollback guard, and ship the banner copy behind the same flag.', same: 'Same: staging first', diff: 'Differ: when clients change' } },
    ],
  },
  debate: {
    label: 'Debate', desc: 'Rounds you choose; ends when everyone passes', q: 'Fixed 5 attempts, or a 15 s time budget?',
    steps: [
      { label: 'Round 1', rows: [
        { a: 'checkout', chip: 'For a budget', tone: 'azure', text: 'Count-based retries give up too early on slow networks. A 15 s budget adapts.' },
        { a: 'sol', chip: 'For 5 attempts', tone: 'sun', text: 'Five attempts keep server load predictable while a deploy drains connections.' },
        { a: 'anti', chip: 'For a budget', tone: 'azure', text: 'A budget adapts to slow networks, and jitter keeps the load spread out.' },
      ], digest: 'Opus and Antigravity prefer a 15 s budget; GPT-6 Sol prefers 5 attempts for predictable load.' },
      { label: 'Round 2', rows: [
        { a: 'sol', chip: 'Moves', tone: 'live', text: 'Fair point on slow networks. A 15 s budget with at most 8 attempts keeps load bounded.' },
        { a: 'checkout', chip: 'Agrees', tone: 'live', text: 'Then the banner should say “Still trying” after 5 s, not count attempts.' },
        { a: 'anti', pass: 'nothing to add' },
      ], digest: 'GPT-6 Sol moves to a bounded budget; the banner copy follows the timer.' },
      { label: 'Round 3', note: 'GPT-6 Sol and Checkout UI retry states answered last round. Antigravity passed, so it sits this one out.', rows: [
        { a: 'sol', pass: 'agrees with round 2' },
        { a: 'checkout', pass: 'nothing to add' },
      ], digest: 'Everyone passed' },
      { label: 'Synthesis', synth: { head: 'Everyone passed, so the debate ended.', text: 'A 15 s budget with at most 8 attempts and jitter on. The banner says “Still trying” after 5 s.', same: 'Same: bounded load, jitter', diff: 'Settled: budget over count' } },
    ],
  },
  review: {
    label: 'Review & converge', desc: 'Review a session’s changes until nothing is left', q: 'Review the retry-budget change in checkout-web.',
    steps: [
      { label: 'Round 1', rows: [
        { a: 'checkout', chip: '2 findings', tone: 'sun', text: '<code>retryUntil()</code> ignores the abort signal, and the banner timer leaks on unmount.' },
        { a: 'sol', chip: '1 finding', tone: 'sun', text: 'Jitter is added after the cap, so the last wait can run past 15 s.' },
        { a: 'anti', pass: 'nothing beyond the other two' },
      ], digest: '3 findings · the session fixes them' },
      { label: 'Round 2', rows: [
        { a: 'checkout', chip: 'Nothing left', tone: 'live', text: 'Abort and unmount are both handled now.' },
        { a: 'sol', chip: '1 finding', tone: 'sun', text: 'The test still asserts 5 attempts. Update it to the 8-attempt bound.' },
        { a: 'anti', chip: 'Nothing left', tone: 'live', text: 'The capped jitter looks right.' },
      ], digest: '1 finding · the session fixes it' },
      { label: 'Round 3', rows: [
        { a: 'checkout', chip: 'Nothing left', tone: 'live', text: 'Clean.' },
        { a: 'sol', chip: 'Nothing left', tone: 'live', text: 'The test matches the bound now.' },
        { a: 'anti', chip: 'Nothing left', tone: 'live', text: 'Clean.' },
      ], digest: 'Nothing left' },
      { label: 'Converged', synth: { head: 'Converged after 3 rounds.', text: '4 findings fixed in the session; every reviewer reports nothing left.', same: '3 reviewers, 3 models', diff: 'Fixed in its own session' } },
    ],
  },
};
const wfAv = (a) => `<span class="dsr__av dsr__av--agent" aria-hidden="true">${dotMark(A[a].mark, 18)}</span>`;
const wfMarks = () => `<span class="dwf__marks" aria-hidden="true">${Object.keys(A).map((k) => dotMark(A[k].mark, 13)).join('')}</span>`;
function wfBody(kind, step) {
  const W = WF[kind], S = W.steps, rounds = S.filter((s) => !s.synth).length, done = !!S[step].synth;
  const roundNo = done ? rounds : step + 1;
  const strip = `<div class="dwf__strip${done ? ' is-done' : ''}"><span class="dwf__spin" aria-hidden="true">${done ? CHECK : ''}</span><p><b>${esc(W.label)}</b><span>${done ? `${rounds} ${rounds === 1 ? 'round' : 'rounds'} · finished` : `${S[step].strip || (S[step].label === 'Plans' ? 'plans' : `round ${roundNo} of ${rounds}`)}`}</span>${wfMarks()}</p>${done ? '' : '<span class="dwf__ctl">Pause</span><span class="dwf__ctl">Stop</span>'}</div>`;
  const past = S.slice(0, step).map((s) => `<li class="dwf__past"><p class="dwf__div"><span>${esc(s.label)}</span></p><p class="dwf__digest"><b>Digest</b><span>${esc(s.digest)}</span></p></li>`).join('');
  const now = S[step];
  const curr = now.synth
    ? `<li class="dwf__synth"><p class="dwf__div"><span>${esc(now.label)}</span></p><div class="dwf__card">${wfAv('checkout')}<div><p class="dsr__mh"><b>Synthesis</b><span class="dsr__tag">Opus 5.5</span><span class="dsr__tag">${esc(W.label)}</span></p><p class="dsr__mb"><b>${esc(now.synth.head)}</b> ${esc(now.synth.text)}</p><p class="dwf__sd"><span>${CHECK}${esc(now.synth.same)}</span><span>${esc(now.synth.diff)}</span></p></div></div><p class="dwf__after"><span>${CHECK}${esc(W.label)} finished</span><span class="dwf__ctl">Another round</span><span class="dwf__ctl">Save as pattern</span></p></li>`
    : `<li class="dwf__now"><p class="dwf__div"><span>${esc(now.label)}${now.rows.filter((r) => !r.pass).length ? ` · ${now.rows.filter((r) => !r.pass).length} ${now.rows.filter((r) => !r.pass).length === 1 ? 'speaker' : 'speakers'}` : ''}</span></p>${now.note ? `<p class="dwf__note">${esc(now.note)}</p>` : ''}<ul class="dwf__rows">${now.rows.map((r, i) => r.pass
      ? `<li class="dsr__line" style="--i:${i}">${wfAv(r.a)}<span><b>${esc(A[r.a].name)}</b> passed · ${esc(r.pass)}</span></li>`
      : `<li class="dwf__row" style="--i:${i}">${wfAv(r.a)}<div><p class="dsr__mh"><b>${esc(A[r.a].name)}</b><span class="dsr__tag">${r.tag ? esc(r.tag) : S[step].label === 'Plans' ? `Plan ${i + 1}` : esc(now.label)}</span><span class="dwf__chip" data-tone="${r.tone}">${esc(r.chip)}</span></p><p class="dsr__mb">${r.text}</p></div></li>`).join('')}</ul></li>`;
  return `<p class="dwf__ask">${avatar(YOU, 26)}<span><b>You</b> ${esc(W.q)}</span><small>${PLAY}You ran <b>${esc(W.label)}</b></small></p>${strip}<ol class="dwf__log">${past}${curr}</ol>`;
}
/** The round buttons under the room; the server HTML draws the first pattern's first round (what render() draws first). */
const dwfSteps = (kind, step) => WF[kind].steps.map((s, i) => `<button type="button" aria-current="${i === step ? 'step' : 'false'}" data-dwf-step="${i}"${i < step ? ' data-done' : ''}><i aria-hidden="true">${i < step ? CHECK : i + 1}</i><span>${esc(s.label)}</span></button>`).join('');
const DWF_FIRST = Object.keys(WF)[0];
const workflowsHTML = () => `
  <div class="dwf" data-dwf>
    <div class="dwf__top" data-quiet>
      <div class="seg dwf__kinds" role="radiogroup" aria-label="Pattern">
        ${Object.entries(WF).map(([id, w], i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-dwf-kind="${id}">${esc(w.label)}</button>`).join('')}
      </div>
      <p class="dwf__desc" data-dwf-desc>${esc(WF[DWF_FIRST].desc)}</p>
    </div>
    <div class="ed-plate dwf__stage" data-palette="glacier" data-disc="0.5,0.2,1.05">
      <canvas class="art" aria-hidden="true"></canvas>
      <div class="dsc-glass dwf__win">
        <header class="dwf__hdr"><b>Retry cap during deploys</b><span>Run… in the composer · answers post here as replies</span></header>
        <div class="dwf__body" data-dwf-body aria-live="polite">${wfBody(DWF_FIRST, 0)}</div>
        <nav class="dwf__steps" aria-label="Rounds" data-dwf-steps>${dwfSteps(DWF_FIRST, 0)}</nav>
      </div>
    </div>
  </div>`;

function mountWorkflows(sec) {
  const root = sec.querySelector('[data-dwf]');
  if (!root) return;
  const body = root.querySelector('[data-dwf-body]'), steps = root.querySelector('[data-dwf-steps]'), desc = root.querySelector('[data-dwf-desc]');
  const kinds = [...root.querySelectorAll('[data-dwf-kind]')];
  let kind = Object.keys(WF)[0], step = 0, timer = 0, visible = false, touched = false;
  const render = () => {
    const W = WF[kind];
    kinds.forEach((b) => { const on = b.dataset.dwfKind === kind; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    desc.textContent = W.desc;
    steps.innerHTML = dwfSteps(kind, step);
    body.innerHTML = wfBody(kind, step);
    if (!reduced()) { body.classList.remove('is-in'); void body.offsetWidth; body.classList.add('is-in'); }
    paintAll(body);
  };
  const arm = () => {
    clearTimeout(timer);
    if (touched || !visible || reduced()) return;
    timer = setTimeout(() => {
      const ids = Object.keys(WF);
      if (step < WF[kind].steps.length - 1) step += 1; else { kind = ids[(ids.indexOf(kind) + 1) % ids.length]; step = 0; }
      render(); arm();
    }, step === WF[kind].steps.length - 1 ? 5200 : 3600);
  };
  const touch = () => { touched = true; clearTimeout(timer); };
  kinds.forEach((b) => b.addEventListener('click', () => { touch(); kind = b.dataset.dwfKind; step = 0; render(); }));
  root.querySelector('.dwf__kinds').addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); touch();
    const ids = Object.keys(WF); kind = ids[(ids.indexOf(kind) + d + ids.length) % ids.length]; step = 0; render();
    root.querySelector(`[data-dwf-kind="${kind}"]`).focus();
  });
  steps.addEventListener('click', (e) => { const b = e.target.closest('[data-dwf-step]'); if (!b) return; touch(); step = +b.dataset.dwfStep; render(); steps.querySelector(`[data-dwf-step="${step}"]`)?.focus(); });
  render();
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) arm(); else clearTimeout(timer); }, { threshold: 0.4 }).observe(root.querySelector('.dwf__win'));
}

/* ── Ledger code proof panels ────────────────────────────────────────────────────────────────────────────────────────── */
const CLI_CODE = {
  title: 'Terminal · happier discussions',
  copy: 'happier discussions create --title "Retry cap during deploys" --json',
  html: `<span class="c-dim"># Create a room, invite an agent with an answer policy, and post</span>
<span class="c-sun">$</span> happier discussions create --title "Retry cap during deploys" --json
<span class="c-sun">$</span> happier discussions invite disc_01J9 \\
    --participant codex:api-repo --answer-policy when_addressed
<span class="c-sun">$</span> happier discussions post disc_01J9 \\
    --idempotency-key msg_842 --body "@codex check the drain window"

<span class="c-dim"># Preview what a reviewer can read before asking</span>
<span class="c-sun">$</span> happier discussions second-opinion start \\
    --answer-id ans_41 --intent preview --json

<span class="c-dim"># Drive the open app’s Discussions list view from terminal</span>
<span class="c-sun">$</span> happier discussion list view set --filter needs_you`,
};

const E2EE_CODE = {
  title: 'Encryption & metadata boundary',
  html: `<span class="c-dim"># End-to-end encrypted under the Discussion’s own data key</span>
<span class="c-sun">encrypted</span>   titles, message bodies, attachments (≤ 512 MiB),
            and Task comments (wrapped per recipient)

<span class="c-dim"># Wire access grants</span>
<span class="c-sun">grants</span>      view | edit | admin + owner · Team &amp; Group grants

<span class="c-dim"># What the server can still see (routing &amp; sync metadata)</span>
<span class="c-sun">metadata</span>    room &amp; message IDs, ordering, timestamps,
            author &amp; mentioned Account IDs, archive state,
            read cursors, ciphertext size, check-in overrides`,
};

const TRUST_CODE = {
  title: 'Privilege & approval rules',
  html: `<span class="c-dim"># Attribution</span>
<span class="c-sun">author</span>      Via Agent markers, never impersonates the human

<span class="c-dim"># Present-user operations (API tokens blocked)</span>
<span class="c-sun">human only</span>  create, rename, archive, leave,
            owner transfer, file removal

<span class="c-dim"># Agent writes</span>
<span class="c-sun">approval</span>    human approval on create, post, reply, invite

<span class="c-dim"># Authority</span>
<span class="c-sun">fail closed</span> re-checked on every Action;
            source Session links grant nothing`,
};

const ACTIONS_CODE = {
  title: `${FEATURE_ACTION_COUNTS.discussions} typed discussion.* Host Actions`,
  html: `<span class="c-dim"># ${FEATURE_ACTION_COUNTS.discussions} Actions in the Discussion catalog</span>
<span class="c-sun">rooms</span>       discussion.create · list · show · read · archive · restore
<span class="c-sun">messages</span>    discussion.post · reply · pass · decision.save
<span class="c-sun">members</span>     discussion.invite · participants.policy.set · remove · leave
<span class="c-sun">opinions</span>    discussion.second_opinion.start (preview | ask)
<span class="c-sun">rounds</span>      workflow.discussion.run · pause · resume · stop
<span class="c-sun">storage</span>     discussion.attachment.upload · list · remove

<span class="c-dim"># Read cursors stay private per account; API reads never mark read.</span>`,
};

export default {
  styles: ['external-threads'],

  hero: {
    layout: 'center',
    title: 'Decide together with your team and your agents',
    lede: 'Bring teammates, Bots, and agents like Claude Code, Codex, and Antigravity into one end-to-end encrypted room. Ask agents by name, review private drafts before they post, get a second opinion with an exact access preview, and run a round of fresh opinions in one click.',
    desk: {
      ...ROOM_HERO,
      crop: FULL_ROOM,
      alt: 'A Happier Discussion room with teammates, Claude Code, Codex, Antigravity, and a waiting Release Bot draft with Post and Decline controls.',
    },
    phone: {
      phone: 'discussion.hero-phone',
      alt: 'The same encrypted Discussion on a phone, with participants, agent replies, and one-tap draft approval.',
    },
    cap: 'One encrypted room with teammates, live Sessions, Bots, and fresh models, each keeping its own machine and approvals.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Invite your agents, Bots, and outside threads into one room',
      items: [
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { mark: 'opencode', label: 'OpenCode' },
        { icon: 'bot', label: 'Bots' },
        { mark: 'slack', label: 'Slack' },
        { mark: 'discord', label: 'Discord' },
        { mark: 'telegram', label: 'Telegram' },
        { mark: 'email', label: 'Email' },
        { mark: 'github', label: 'GitHub' },
        { mark: 'linear', label: 'Linear' },
        { icon: 'workflow', label: 'Workflows' },
      ],
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything inside a Discussion',
      title: 'Encrypted rooms built for people and agents working side by side',
      lede: 'Click any capability to jump straight to how it works.',
      items: [
        { icon: 'lock', href: '#room-tools', title: 'Independent encrypted rooms', text: 'Each Discussion has its own owner, access grants, and encryption key, so it outlives any Session.' },
        { icon: 'team', href: '#room-tools-t-lifecycle', title: 'Invite people, Sessions, Bots & models', text: 'Mix teammates, repo-aware Sessions, persistent Bots, and fresh models in one thread.' },
        { icon: 'chat', href: '#ask-by-name', title: 'Ask by @mention or Send to', text: 'Agents stay quiet unless addressed; set default Send to recipients for rapid back-and-forth.' },
        { icon: 'check', href: '#ask-by-name', title: 'Honest per-agent outcomes', text: 'See clearly when an agent answered, Passed, couldn’t answer, or stopped mid-reply.' },
        { icon: 'gauge', href: '#policies', title: 'Four answer policies per agent', text: 'Choose When addressed, Reads only, Drafts for approval, or Watches and speaks up.' },
        { icon: 'review', href: '#drafts', title: 'Private drafts before posting', text: 'Review your agent’s or Bot’s reply privately, then tap Post or Decline from desktop or phone.' },
        { icon: 'subagents', href: '#second-opinion', title: 'Second opinion with access preview', text: 'Check any answer with another Session, Bot, or model, and choose full Session access or quote only.' },
        { icon: 'agent', href: '#second-opinion', title: 'Fresh opinions from multiple models', text: 'Pick two or more reviewers in the Second opinion sheet to run independent views in parallel.' },
        { icon: 'workflow', href: '#workflows', title: 'Multi-agent rounds from the composer', text: 'Launch Fresh opinions, Answer + review, Panel, Debate, or Review &amp; converge right from the composer.' },
        { icon: 'bookmark', href: '#rounds', title: 'Save a good exchange as a pattern', text: 'Turn a multi-agent round into a reusable Workflow in the editor.' },
        { icon: 'markdown', href: '#item-comments', title: 'Doc comments & proposed edits', text: 'Highlight a Doc passage, discuss it with agents, and accept or decline their proposed edits.' },
        { icon: 'issue', href: '#item-comments', title: 'Task & Internal issue comments', text: 'Discuss Tasks in encrypted threads, or flip Internal on GitHub and Linear items so agent replies stay private.' },
        { icon: 'clock', href: '#room-tools', title: 'Keep agents going, or pause', text: 'Set a turn check-in ("Pauses here after N turns") with Continue, +10, or Stop when it pauses.' },
        { icon: 'sessions', href: '#room-tools', title: 'Turn messages into work', text: 'Select messages to Send to Session draft, Ask Agent, or Save as decision.' },
        { icon: 'channels', href: '#sync', title: 'Bridge Slack, Discord, Email & GitHub', text: 'Import outside threads into your Discussion and reply back with optional publication approval.' },
        { icon: 'bell', href: '#follow-levels', title: 'Follow levels & Mute', text: 'People and agents each hear the room at Everything, Important or Quiet; mute a chatty agent anytime.' },
        { icon: 'file', href: '#room-tools', title: 'Encrypted files & Storage view', text: 'Attach files up to 512 MiB, see the largest files first, and download or remove a file from Storage.' },
        { icon: 'terminal', href: '#under-the-hood', title: `CLI & ${FEATURE_ACTION_COUNTS.discussions} typed Actions`, text: 'Script invites, policies, grants, second opinions, and live list views from terminal, MCP, or Voice.' },
      ],
    },

    {
      type: 'custom',
      id: 'ask-by-name',
      eyebrow: 'Predictable by default',
      title: 'Ask agents by name, and they answer right in the room',
      lede: 'Mention an agent and it answers from its own session. Write to people and no agent wakes up. Set how each agent takes part in Participants, and watch the room follow.',
      html: askByNameHTML(),
      mount: mountAskByName,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Core Discussion capabilities',
      items: [
        {
          id: 'policies',
          eyebrow: 'Answer policies',
          title: 'Decide how each agent participates in the room',
          text: 'Every invited agent keeps its own Session, machine, sign-in, and approvals, and follows one of four room policies that managers can change at any time. A mention never grants permission to touch a machine or run a tool.',
          points: [
            '<b>When addressed (default) or Reads only</b>. Stay quiet until mentioned or replied to, or read along for context without ever answering.',
            '<b>Watches and speaks up</b>. Reads every message and chimes in when helpful, with a clear note that it uses turns even when it stays quiet.',
            '<b>Follow levels &amp; Mute</b>. New participants start Quiet, so plain messages don’t wake them. Raise an agent to Important or Everything, or mute it without removing it from the room.',
          ],
          pic: {
            ...POLICIES,
            crop: POLICY_POPOVER,
            alt: 'Participants popover in a Discussion showing people, invited agents, and the four answer policies menu with Drafts for approval selected.',
          },
        },
        {
          id: 'drafts',
          flip: true,
          eyebrow: 'Private draft review',
          title: 'Review your agent\'s reply before anyone else sees it',
          text: 'Set one of your own agents or Bots to Drafts for approval. When asked, its answer lands as a private approval card visible only to you, in the room, in your Inbox, and on your phone. Tap Post to publish it under the agent’s own name, or Decline to discard it.',
          points: [
            '<b>Private until you press Post</b>. Other people in the room never see the draft text until you explicitly approve it.',
            '<b>Never impersonates you</b>. Approved replies keep the agent as author, recheck current access, and stay gated even if you turn off ordinary Action confirmations.',
            '<b>One-tap from your phone</b>. Unblock your release Bot or coding agent on the go with the same Post / Decline / Review footer.',
          ],
          pic: {
            ...DRAFTS,
            crop: [1040, 960, 1540, 860],
            alt: 'A waiting private draft from Release Bot inside a Discussion, visible only to the owner, with Decline, Review, and Post buttons.',
          },
        },
        {
          id: 'second-opinion',
          eyebrow: 'Second opinion & Fresh opinions',
          title: 'Check any answer with a second model, and see what it can read',
          text: 'Click Second opinion on any committed agent answer to pick another Session, Bot, or fresh model like Antigravity or Codex. Before anything is sent, Happier shows exactly what the reviewer can read, letting you grant Session read access or ask with the quote only.',
          points: [
            '<b>Explicit access preview</b>. Choose "Share and ask" (grants Session read access until you revoke it) or "Ask with the quote only", never a silent fallback.',
            '<b>Pick two or more for Fresh opinions</b>. Select multiple reviewers and the button switches to Ask N · Fresh opinions to compare independent takes side by side.',
            '<b>Safe retries &amp; send back</b>. Send the verdict back to your original Session as a draft, ask another reviewer, or retry without creating duplicate rooms.',
          ],
          pic: {
            ...SECOND_OPINION,
            crop: [1860, 80, 920, 1110],
            alt: 'Get a second opinion details pane beside a Session answer with GPT-6 Sol and Antigravity selected, showing What they can read and Ask 2 · Fresh opinions.',
          },
        },
        {
          id: 'item-comments',
          flip: true,
          eyebrow: 'Comments on Docs, Tasks & issues',
          title: 'Discuss the work right where it lives, kept private even on public repos',
          text: 'Highlight any passage in a Doc to start a thread where agents can read and propose edits that only a person can accept. Every Task gets its own encrypted comment thread, and external GitHub or Linear items include an Internal switch so @agent replies stay strictly private.',
          points: [
            '<b>Agent-proposed Doc edits</b>. Agents propose changes inside the passage thread; you click Review and accept or decline with a revision check.',
            '<b>Encrypted Task threads</b>. Task comments inherit the Task’s own encryption key and grants, asking "Share first?" before mentioning a non-member.',
            '<b>Internal switch on public issues</b>. When Internal is on for a GitHub or Linear item, posting comments back to GitHub or Linear is blocked for that turn so nothing goes public.',
          ],
          pic: {
            ...DOC_COMMENTS,
            crop: [440, 440, 2100, 1240],
            mcrop: [1860, 960, 680, 700],
            alt: 'A Doc passage comment thread showing an agent-proposed edit diff with Accept and Decline controls.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'workflows',
      eyebrow: 'Discussion Workflows',
      title: 'Ask a panel of agents, get fresh opinions, or run a review, right in the Discussion',
      lede: 'Pick a pattern from Run… in the composer. Each agent answers from its own session, on its own model, and a synthesis pulls the answers together. Go another round, or save it as your own pattern.',
      html: workflowsHTML(),
      mount: mountWorkflows,
    },

    {
      type: 'loop',
      id: 'rounds',
      eyebrow: 'Multi-agent rounds',
      title: 'Run a structured round right inside the composer',
      lede: 'Type Run… in any Discussion to orchestrate several models at once, then keep going, pause, or save the pattern as a Workflow.',
      gateLabel: 'Pause between rounds',
      stops: [
        {
          id: 'pick-pattern',
          label: 'Pick a collaboration pattern',
          icon: 'workflow',
          title: 'Pick a collaboration pattern',
          text: 'Choose Fresh opinions, Answer + review, Panel, Debate or Review &amp; converge, or a pattern you saved. <a class="disc-link" href="/features/workflows">Workflows →</a>',
          pic: {
            ...ROUNDS_RUN,
            crop: RUN_POPOVER,
            // Phones: the five built-in patterns and their one-line descriptions, at reading size.
            mcrop: [1212, 575, 462, 650],
            alt: 'Run… pattern picker open in a Discussion composer with Fresh opinions, Answer + review, Panel, Debate, and Review & converge.',
          },
        },
        {
          id: 'models-parallel',
          label: 'Models answer in parallel',
          icon: 'subagents',
          marks: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
          ],
          title: 'Models answer in parallel',
          text: 'Each selected Session or fresh model reads the thread up to the question and responds independently.',
          pic: {
            ...ROUNDS_PARALLEL,
            crop: ROUND_THREAD,
            alt: 'Fresh opinions running in parallel with Claude Code, Codex, and Antigravity answering independently in the thread.',
          },
        },
        {
          id: 'round-summary',
          label: 'Round summary lands in thread',
          icon: 'check',
          title: 'Round summary lands in thread',
          text: 'See who spoke and who passed at a glance, like "Fresh opinions · 3 answers and a synthesis" or "Everyone passed, so the debate ended."',
          pic: {
            ...ROUNDS_SUMMARY,
            crop: ROUND_THREAD,
            alt: 'Completed Fresh opinions round showing 3 answers and a synthesis inline in the Discussion.',
          },
        },
        {
          id: 'another-round',
          label: 'Another round, pause, or stop',
          icon: 'clock',
          gateDefault: true,
          title: 'Another round, pause, or stop',
          text: 'Steer the group with Another round, pause at the boundary, resume, or stop cleanly.',
          pic: {
            ...ROUNDS_DEBATE,
            crop: DEBATE_THREAD,
            alt: 'Debate round paused cleanly at the round boundary with Pause, Stop, and Everyone passed summary.',
          },
        },
        {
          id: 'save-pattern',
          label: 'Save as pattern',
          icon: 'bookmark',
          title: 'Save as pattern',
          text: 'Liked how that round worked? Save it straight into the Workflow editor to reuse on future rooms. <a class="disc-link" href="/features/workflows">Workflows →</a>',
          pic: {
            ...ROUNDS_SAVE,
            crop: SAVE_POPOVER,
            alt: 'Save as pattern sheet turning a multi-agent Discussion round into a reusable Workflow.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'sync',
      eyebrow: 'Outside threads, one room',
      title: 'Bring Slack, GitHub, Discord, Telegram and email conversations into one Discussion',
      lede: 'Link an outside conversation to a Discussion. Happier checks who sent each message, adds it to the room, notifies the people who opted in, and wakes the agents that should answer. Replies go back to the same thread.',
      html: externalThreadsHTML({ framing: 'discussion' }),
      mount: mountExternalThreads,
    },

    {
      type: 'tabs',
      id: 'room-tools',
      eyebrow: 'Running rooms every day',
      title: 'Pause agents, bridge channels and hand off ownership',
      lede: 'Everything from turn check-ins and Channels bridges to Storage quotas and ownership handoff.',
      railLabel: 'Daily room tools',
      items: [
        {
          id: 'checkin',
          label: 'Keep agents going, or pause',
          icon: 'clock',
          title: 'Keep agents going, or pause',
          text: 'Set a per-room check-in ("Pauses here after N turns") so agents never burn turns unattended. When paused, a banner lets you tap Continue, +10, or Stop.',
          pic: {
            ...CHECKIN,
            crop: [780, 840, 2050, 980],
            mcrop: [1580, 1170, 1250, 680],
            alt: 'Discussion check-in banner paused after 10 turns with Continue, +10, and Stop controls above the composer.',
          },
        },
        {
          id: 'bridge',
          label: 'Bridge outside channels',
          icon: 'channels',
          title: 'Bridge outside channels',
          text: 'Point Slack, Discord, Telegram, Email, or GitHub at a Discussion. Each outside thread becomes a root message; reply to an imported message to send text back (with optional publication approval). Files arrive from chat and email; GitHub is text only, and files are never sent back out.',
          pic: {
            ...BRIDGE,
            crop: [1070, 130, 1400, 1760],
            alt: 'A linked Discord channel, #happier-dev: who can talk to it, what it sends back, approvals one request at a time, the bot that carries it, and Pause or Unlink.',
          },
        },
        {
          id: 'handoff',
          label: 'Turn talk into work',
          icon: 'sessions',
          title: 'Turn talk into work',
          text: 'Select any set of messages to Copy, Ask Agent, or Send to Session (added to the Session’s draft, never auto-sent), or Save as decision to record what the team agreed on.',
          pic: {
            ...HANDOFF,
            crop: [780, 380, 2050, 1240],
            alt: 'Two selected messages in a Discussion with the action bar showing Copy, Ask Agent, Send to Session draft, and Save as decision.',
          },
        },
        {
          id: 'lifecycle',
          label: 'Invite & hand off',
          icon: 'team',
          title: 'Invite people, Sessions, Bots and models from one search',
          text: 'One search finds teammates, your live Sessions, Team Bots and fresh models. Each agent joins with its answer policy, and nothing runs until someone mentions it. Remove an agent later and its Session keeps running; when an owner leaves, Happier asks them to hand the room to someone else or archive it.',
          pic: {
            ...LIFECYCLE,
            crop: [1710, 280, 970, 1370],
            alt: 'Invite to Retry cap during deploys: one search over people in Acme, your Sessions, Team Bots and models, with Antigravity chosen to answer when addressed, and Invite 1.',
          },
        },
        {
          id: 'storage',
          label: 'Encrypted files & Storage',
          icon: 'file',
          title: 'Encrypted files & Storage',
          text: 'Attach files and folders up to 512 MiB under the room’s encryption key. Open Details › Storage to sort largest first, jump to the message, download, or remove a file while keeping the message history.',
          pic: {
            ...STORAGE,
            crop: [1880, 260, 940, 760],
            alt: 'Details › Storage popover sorting encrypted room attachments largest first with Jump, Download, and Remove actions.',
          },
        },
        {
          id: 'filters',
          label: 'Search, filters & Spaces',
          icon: 'search',
          title: 'Search, filters & Spaces',
          text: 'Filter by Needs you (draft waiting, then approval pending, then mentioned), Unread, Comments on items, or Archived. Search by title, participant, or source label, and organize rooms into Spaces.',
          pic: {
            ...FILTERS,
            crop: [110, 220, 1240, 1110],
            alt: 'Discussions list with search bar, Needs you / Unread / Comments on items / Archived filters, and Spaces grouping.',
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'follow-levels',
      eyebrow: 'Follow levels',
      title: 'Everyone hears the room at their own level, people and agents alike',
      lede: 'A busy room shouldn’t buzz every phone or wake every agent. People pick Everything, Important or Quiet for pushes and Inbox; agents join Quiet, and a mention still reaches the one you ask. Raise or lower anyone’s level without changing who can read the room.',
      html: followHTML(FOLLOW_ROOM),
      mount: (sec) => mountFollow(sec, FOLLOW_ROOM),
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Discussions',
      title: 'Small details that make shared rooms dependable',
      items: [
        { icon: 'chat', href: '/features/agents', title: 'Start from any Session answer', text: 'Click Discuss on any committed answer; the Discussion outlives the source Session.' },
        { icon: 'file', title: 'Files-only messages up to 512 MiB', text: 'Drop a log bundle or screenshot without writing a word; encrypted under the room key.' },
        { icon: 'chat', title: 'Emoji, stickers and reactions', text: 'Use shortcodes or the expression picker to post emoji and stickers. React to a message with an emoji.' },
        { icon: 'workflow', href: '/features/workflows', title: 'From Discussion to Workflow', text: 'Invite a Crew or ask a specialist, agree on a brief, launch the chosen Workflow, and return the decision and permitted evidence to the Discussion.' },
        { icon: 'image', title: 'Agents attach files they created', text: 'Agents can attach generated reports, diffs, or diagrams directly to their replies.' },
        { icon: 'issue', href: '/features/issues', title: 'Attach Tasks from Triage', text: 'Reference exact GitHub, Linear, or Happier Task entries right inside the composer.' },
        { icon: 'machines', title: 'Sleeping machines stay asleep', text: 'Opening a room never wakes a sleeping machine or resumes a stopped Session by surprise.' },
        { icon: 'sessions', href: '/features/agents', title: 'Post to a Discussion from any Session', text: 'Post directly into a linked Discussion without leaving your active coding Session.' },
        { icon: 'phone', title: 'Clean phone navigation', text: 'Switch cleanly between Chat, Participants, Agents, and Details on a phone screen.' },
        { icon: 'key', title: 'Clear billing ownership', text: 'Any fresh model you invite runs on your own credentials and billing, never a teammate’s.' },
        { icon: 'folder', title: 'Archive & restore cleanly', text: 'Archiving stops new posts and withdraws pending answers while keeping full readable history.' },
        { icon: 'team', href: '/features/teams', title: 'Team shared Discussions list', text: 'Find every Discussion shared with a Team or Group right inside Team settings.' },
        { icon: 'voice', href: '/features/voice', title: 'Voice control for rooms', text: 'Ask Voice to read a waiting draft, summarize a thread, or post an approved reply.' },
        { icon: 'cube', href: '/features/channels', title: 'Plugin comment threads', text: 'Plugins embed anchored Discussion threads and composer tools through public APIs.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: `Independent keys, honest privacy boundaries, and ${FEATURE_ACTION_COUNTS.discussions} typed Actions`,
      rows: [
        {
          title: 'Full CLI parity',
          claim: 'Create, read, post, reply with idempotency IDs, invite participants, set policies, preview second opinions, and drive the open app list from your terminal.',
          body: 'Create, read, post, reply with idempotency IDs, invite participants, set policies, preview second opinions, and drive the open app list from your terminal.',
          specs: [
            ['Rooms', '<code>happier discussions list | show | read | create | post | reply</code>'],
            ['Participants', '<code>invite --answer-policy</code> · <code>participants policy set | remove</code>'],
            ['Opinions', '<code>second-opinion start --intent preview | ask</code> · <code>pass</code>'],
            ['App control', '<code>happier discussion list view get | set | reset</code>'],
          ],
          code: CLI_CODE,
          cap: 'Drive every Discussion operation from your terminal or CI with full parity.',
        },
        {
          title: 'Independent E2EE data keys',
          claim: 'Every Discussion has its own data key wrapped per recipient, never reusing a Session key. Missing or changed keys fail closed.',
          body: 'Every Discussion has its own data key wrapped per recipient, never reusing a Session key. Missing or changed keys fail closed.',
          specs: [
            ['Access grants', 'Access levels <code>view / edit / admin</code> + owner; Team &amp; Group grants'],
            ['Attachments', 'Size-bounded encrypted uploads up to 512 MiB'],
            ['What the server sees', 'IDs, timestamps, authors, mentioned IDs, read cursors, ciphertext size'],
            ['Encrypted', 'Titles, message bodies, attachments, and Task comments'],
          ],
          code: E2EE_CODE,
          cap: 'Clear cryptographic separation between encrypted content and structural delivery metadata.',
        },
        {
          title: 'Zero privilege mixing',
          claim: 'Inviting an agent never grants Session, machine, or approval rights. Sensitive room changes require you live (blocking API tokens). Agent writes follow your approval settings.',
          body: 'Inviting an agent never grants Session, machine, or approval rights. Sensitive room changes require you live (blocking API tokens). Agent writes follow your approval settings.',
          specs: [
            ['Attribution', 'Via Agent markers, agents never post as the person who asked'],
            ['Human-only ops', 'Create, rename, archive, leave, owner transfer, file removal'],
            ['Agent writes', 'Approval follows your settings. Completed answers to directly addressed questions from people post automatically by default.'],
            ['Authority', 'Re-checked on every Action; source links grant nothing'],
          ],
          code: TRUST_CODE,
          cap: 'Each agent keeps its own machine, credentials, and approval boundary.',
        },
        {
          title: `${FEATURE_ACTION_COUNTS.discussions} typed Discussion Actions`,
          claim: `UI, CLI, Voice, agents, MCP, and Workflows draw from the same Discussion Action catalog.`,
          body: `UI, CLI, Voice, agents, MCP, and Workflows draw from the same <code>discussion.*</code> Host Action catalog.`,
          specs: [
            ['Count', `${FEATURE_ACTION_COUNTS.discussions} typed <code>discussion.*</code> Actions + <code>workflow.discussion.*</code>`],
            ['Read state', 'Private per-account cursor; API reads never mark read'],
            ['Lifecycle', 'Archive &amp; restore (no silent message editing or deletion)'],
            ['Storage', 'Counted against Discussion owner; visible in Account Storage'],
          ],
          code: ACTIONS_CODE,
          cap: 'One typed Host Action contract across desktop, phone, CLI, Voice, MCP, and Workflows.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Discussions',
      items: [
        ['What happens if I archive or delete the Session a Discussion started from?', 'The Discussion stays completely intact. Every room is an independent resource with its own owner, grants, and encryption key, and access to a Discussion never grants access to its source Session.'],
        ['If I invite someone\'s agent into a Discussion, can others run tools on their machine?', 'No. Each agent keeps its own Session, machine, sign-in, and approval rules. A mention only asks it to reply in the thread; any tool approval still goes straight to the agent’s owner.'],
        ['Can several agents answer at once?', 'Yes. Pick two or more reviewers in the Second opinion sheet for Fresh opinions, or type Run… in the composer to launch Fresh opinions, Answer + review, Panel, Debate or Review &amp; converge.'],
        ['How does Drafts for approval work?', 'When you set one of your own agents or Bots to Drafts for approval, its reply lands as a private card that only you can see until you tap Post or Decline. Even if you turn off ordinary Action confirmations, draft review stays active.'],
        ['If I choose "Share and ask" on a Second opinion, how long can the reviewer read my Session?', 'Granting Session read access stays active until you revoke it. If you want to ask across trust boundaries without sharing the whole Session, choose "Ask with the quote only" instead.'],
        ['Will agents keep spending turns in a room nobody is watching?', 'No. By default, agents only answer when addressed. For active rooms, use "Keep agents going here" to pause automatically after N turns, and for "Watches and speaks up", Happier clearly notes that it uses turns even when it stays quiet.'],
        ['Can we comment on Docs and Tasks inside Happier?', 'Yes. Highlight any passage in a Doc to start a thread where agents can propose edits that only a person can accept. Every Task also gets its own encrypted comment thread scoped to the Task’s grants.'],
        ['Can I ask an agent about a public GitHub or Linear issue without posting there?', 'Yes. Flip the Internal switch on an external item’s comment thread. Agent replies stay private to your account, and posting comments back to GitHub or Linear is blocked for that turn so nothing goes public.'],
        ['Can a Discussion connect to Slack, Discord, Telegram, Email, or GitHub?', 'Yes. Point any Channels binding at a Discussion. Outside threads become root messages, replies can go back out with optional publication approval, and inbound files arrive from Slack, Discord, Telegram, and Email (GitHub is text only, and files are never sent back out).'],
        ['What can the server still see when a Discussion is end-to-end encrypted?', 'Titles, message bodies, attachments, and Task comments are end-to-end encrypted. The server still sees structural metadata needed to deliver messages: room and message IDs, ordering, author and mentioned Account IDs, timestamps, archive state, read cursors, encrypted message size, and pause-after-N-turns settings.'],
        ['Can messages or Discussions be edited or deleted?', 'Discussions use archive and restore rather than silent message edits or room deletion, so team decisions remain auditable. Individual attachments can be removed by the author or room owner, and a Task’s own comment thread is deleted only if the Task itself is deleted.'],
        ['When are Discussions available?', 'Join the 0.3 Alpha for Discussions and an invite to #0-3-alpha on Discord.'],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/organize/discussions',
    title: 'Bring your teammates and agents into one room',
    text: 'Join the 0.3 alpha to start an encrypted Discussion, invite a teammate and Antigravity, and ask your next question by name.',
    gaTitle: 'Bring your teammates and agents into one room',
    gaText: 'Join the 0.3 alpha to start an encrypted Discussion, invite a teammate and Antigravity, and ask your next question by name.',
  },
};
