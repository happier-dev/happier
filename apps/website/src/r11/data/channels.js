// Round 11 · Channels v1. Copy: locked Neon Copy Sheet r11/copy/channels.md, refined for plain language.
// Accuracy & structure: r11/briefs/channels-complete-inventory.md §3.
// Zero Without/With contrast strip. Zero Slack "Post as this Bot". Zero "Didn't answer · Resume / Answer myself".
// Zero Gemini CLI (Antigravity everywhere). Zero QA names.
// Media: only real captures. The r11/media/channels/* placeholders (5.6 KB) and router-R1 (blank frame) are not referenced.
// Approval facts: /allow and /deny work in any linked Session thread once approvals are on for that room
// (packages/plugins/channels/src/ingress.ts); thread routers keep chat approvals off; GitHub replies post only after
// you approve the publication (packages/plugins/scm-github/src/githubChannelContribution.ts).
import { paintDotIcon, DOT_ICONS } from '../engines/doticon.js';
import { theme, reduced, onTheme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { externalThreadsHTML, mountExternalThreads } from '../shared/externalThreads.js';
import { reserveHTML } from '../engines/reserve.js';
import { stepRailHTML, armStepRail } from '../engines/step-rail.js';
import { shot } from '../editorialRenderer';
import { head as auiHead, tools as auiTools, say as auiSay, you as auiYou, group as auiGroup, row as auiRow, btn as auiBtn, state as auiState } from '../engines/aui.js';

// Happier 0.3 app chrome: a Discord conversation linked to a Session, with rules, bot health, Pause and Unlink.
const LINKED_IMG = { r11: 'discussions/discussion-bridge', size: [2880, 2360] };
const BOT_PANEL_IMG = { ...LINKED_IMG, crop: [1080, 1100, 1370, 790] };
// The hero: the app's Channels sidebar beside that conversation, down to its bot row (ends above Pause or unlink).
const HERO_IMG = { ...LINKED_IMG, crop: [100, 36, 2780, 1460] };
// The Session's External conversations tab (lab app-surface S1), cropped to the tab itself; ends above the lab's note.
const SESSION_TAB_IMG = { lab: 'channels/session-S1', size: [2880, 1880], crop: [2196, 96, 664, 380] };

/* ── #briefs: one figure per stop, drawn with the app's own surfaces (engines/aui.js). Truth: apps/docs extending/channels.mdx
   "A scheduled brief…" (cron 0 7 * * 1-5, Europe/Zurich; mirrorSession into an existing conversation, or conversation/start-v1
   to the configured `brief` audience; replies return to the Session) and email-agent-recipes.mdx (workflow_run_update
   webhook signed with x-happier-signature-256). ── */
const BRIEF_FIGS = {
  schedule: () => `<div class="aui aui--sheet ch-brief"><div class="aui-body">${auiGroup({
    title: 'Trigger',
    rows: [
      auiRow({ g: 'clock', title: 'Schedule', sub: 'Weekdays at 07:00', meta: 'Europe/Zurich' }),
      auiRow({ g: 'chat', title: 'Destination', sub: 'Release 0.3 · its linked #releases thread' }),
      auiRow({ g: 'play', title: 'Next run', meta: 'Tomorrow, 07:00' }),
    ],
  })}</div></div>`,
  writes: () => `<div class="aui ch-brief"><div class="aui-body">${auiHead({ mark: 'm:claude', title: 'Morning brief', sub: 'Release 0.3 · Workflow Run', pill: { tone: 'work', text: 'Working' } })}${auiTools(
    [
      { g: 'branch', name: 'GitHub', detail: 'Merged pull requests since the last brief' },
      { g: 'activity', name: 'Deployments', detail: 'Staging and Production history' },
      { g: 'bell', name: 'Monitoring', detail: 'Open incidents and slow checks' },
    ],
    { status: auiState({ fixed: 'done', done: 'Done' }) },
  )}${auiSay('Drafted today’s brief: 4 merges, staging deployed twice, no open incidents. One blocker: the retry cap still needs a decision.')}</div></div>`,
  'start-thread': () => `<div class="aui aui--sheet ch-brief"><div class="aui-body"><div class="aui-sheet__h"><b>Start a thread for the brief</b><small>To the brief audience set on the link · releases@acme.dev</small></div>${auiGroup({
    rows: [
      auiRow({ g: 'chat', title: 'Morning brief · Tue 07:00', sub: '4 merges · 2 staging deploys · no incidents · 1 decision waiting' }),
      auiRow({ g: 'lock', title: 'Recipients come from the link', sub: 'The agent cannot add or change an address' }),
    ],
  })}<p class="ch-brief__row">${auiBtn('Deny')}${auiBtn('Allow once', 'primary')}</p></div></div>`,
  'replies-return': () => `<div class="aui ch-brief"><div class="aui-body">${auiHead({ mark: 'm:claude', title: 'Release 0.3', sub: 'Claude Code · MacBook Pro' })}${auiYou('Can we hold the retry cap at 8 s until Thursday?', 'From Mara via email · Re: Morning brief')}${auiSay('Yes. I left the cap at 8 s and added a reminder to Thursday’s brief. Replying in the same thread.')}</div></div>`,
  'failure-webhook': () => `<div class="aui aui--sheet ch-brief"><div class="aui-body">${auiGroup({
    title: 'Run notification webhook',
    rows: [
      auiRow({ g: 'globe', title: 'https://ops.acme.dev/hooks/happier', sub: 'Topic workflow_run_update' }),
      auiRow({ g: 'key', title: 'Signed', sub: 'x-happier-signature-256 · HMAC-SHA256 of the body' }),
      auiRow({ g: 'bell', title: 'Morning brief · Failed', sub: 'Mail server unreachable, nothing was sent', meta: '07:00' }),
    ],
  })}</div></div>`,
};

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const dotMark = (id, size) =>
  `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const paintAll = (root) => {
  paintMarks(root, theme());
  root.querySelectorAll('canvas[data-dot-icon]').forEach((c) => {
    const size = +c.dataset.size;
    paintDotIcon(c, DOT_ICONS[c.dataset.dotIcon], {
      size,
      theme: theme(),
      pitch: size < 40 ? 1.8 : 2.4,
      depth: 0.9,
      accent: 0.5,
    });
  });
};
const AGAIN =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const LOCK =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.6"/><path d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9"/></svg>';
const CHECK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ARROW =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
/** The Happier wordmark: lab.css shows `.logo-light` (light ink) on dark and `.logo-dark` on light. */
const HAPPIER_LOGO = (h = 22) =>
  `<img class="logo-light" src="/r11/assets/logotype-light.png" alt="Happier" height="${h}" width="${Math.round((h * 440) / 96)}" decoding="async"><img class="logo-dark" src="/r11/assets/logotype-dark.png" alt="Happier" height="${h}" width="${Math.round((h * 440) / 96)}" decoding="async">`;

/* ── Showcase: Thread sync (#thread-sync) ────────────────────────────────────────────────────────────────
   One message, five apps: it arrives in a thread, routes into a live Session, the approval comes back to you,
   and the answer lands in the same thread. */
const CHAT_APPROVE = {
  tool: 'Run pnpm test:release on MacBook Pro',
  prompt:
    'Needs approval · Run <code>pnpm test:release</code> on MacBook Pro. Reply <code>/allow a3f9</code> or <code>/deny a3f9</code>.',
  work: [
    'Reading the release checklist',
    'Migration check finished · 0 pending',
  ],
  result: 'pnpm test:release · 42 of 42 passed',
  reply:
    'All 42 release checks passed and the migration check is clean. rc.3 is ready to tag.',
};

const TS_PROVIDERS = {
  slack: {
    name: 'Slack',
    where: '#releases',
    ctx: 'Slack · thread',
    threadWord: 'Slack thread',
    who: 'Maya Park',
    handle: 'Maya',
    meta: '10:42',
    ask: '@Happier is rc.3 ready to tag, or should we hold for the migration check?',
    session: 'Release 0.3',
    sessionSub: 'Claude Code · MacBook Pro',
    agent: 'Claude Code',
    status: true,
    approve: 'chat',
    compose: 'Reply in thread…',
    bot: 'Happier',
    ...CHAT_APPROVE,
  },
  discord: {
    name: 'Discord',
    where: '#release-0-3',
    ctx: 'Discord · thread “rc.3 go / no-go”',
    threadWord: 'Discord thread',
    who: 'Maya Park',
    handle: 'Maya',
    meta: 'Today at 10:42',
    ask: '@Happier is rc.3 ready to tag, or should we hold for the migration check?',
    session: 'Release 0.3',
    sessionSub: 'Claude Code · MacBook Pro',
    agent: 'Claude Code',
    status: false,
    approve: 'chat',
    compose: 'Message thread…',
    bot: 'Happier',
    ...CHAT_APPROVE,
  },
  telegram: {
    name: 'Telegram',
    where: 'Ops on-call',
    ctx: 'Telegram · topic “Release 0.3”',
    threadWord: 'Telegram topic',
    who: 'Maya Park',
    handle: 'Maya',
    meta: '10:42',
    ask: 'Is rc.3 ready to tag, or should we hold for the migration check?',
    session: 'Release 0.3',
    sessionSub: 'Claude Code · MacBook Pro',
    agent: 'Claude Code',
    status: false,
    approve: 'chat',
    compose: 'Message…',
    bot: 'Happier',
    ...CHAT_APPROVE,
  },
  email: {
    name: 'Email',
    where: 'Re: rc.3 go / no-go',
    ctx: 'Email · intake@acme.dev',
    threadWord: 'email thread',
    who: 'Maya Park',
    handle: 'Maya',
    meta: 'maya@acme.dev',
    verified: 'DMARC pass',
    ask: 'Hi team, is rc.3 ready to tag, or should we hold for the migration check? Thanks, Maya',
    session: 'rc.3 go / no-go',
    sessionSub: 'Claude Code · MacBook Pro · new for this thread',
    agent: 'Claude Code',
    status: false,
    approve: 'happier',
    compose: 'Reply…',
    bot: 'intake@acme.dev',
    ...CHAT_APPROVE,
  },
  github: {
    name: 'GitHub',
    where: 'acme/app · PR #218',
    ctx: 'GitHub · review thread',
    threadWord: 'review thread',
    who: 'mayapark',
    handle: 'mayapark',
    meta: 'Member',
    badge: true,
    ask: '@happier-bot CI fails on the migration check. Can you take a look?',
    session: 'PR #218 · migration order',
    sessionSub: 'Claude Code · build-vps',
    agent: 'Claude Code',
    status: false,
    approve: 'publish',
    compose: 'Leave a comment',
    bot: 'happier-bot',
    tool: 'Post a reply on PR #218',
    work: [
      'Reading the failed CI run on PR #218',
      'Drafted a reply for the review thread',
    ],
    result: 'Reply posted to the review thread',
    reply:
      'The migration check runs before the seed step, so it sees an empty table. Moving it after seeding fixes CI. Want me to push that change?',
  },
};

const TS_IDS = Object.keys(TS_PROVIDERS);

/** The caption for each moment. Every caption is reserved (engines/reserve.js), so the block never changes height. */
const tsSay = (p, phase) =>
  [
    `Pick an app to watch one message travel.`,
    `${p.handle} asks in ${p.where}.`,
    `Happier checks who sent it, then routes it into ${p.approve === 'happier' ? 'a fresh Session for this thread' : `the ${p.session} Session`} on your machine.`,
    p.approve === 'chat'
      ? 'The agent needs a yes. Reply /allow a3f9 in the thread, or tap Approve in Happier.'
      : p.approve === 'publish'
        ? 'The reply is drafted. Approve it in Happier to post it on PR #218.'
        : 'The agent needs a yes. Approve it in Happier, on your desktop or phone.',
    'Approved. The agent keeps working…',
    `Done. The answer lands in the same ${p.threadWord}, with no copy-pasting between apps.`,
  ][phase];
const TS_SAY_GHOSTS = reserveHTML(TS_IDS.flatMap((id) => [0, 1, 2, 3, 4, 5].map((n) => esc(tsSay(TS_PROVIDERS[id], n)))));

// The server HTML carries the first provider's names and composer (what render() draws first), so the windows have their
// final height before the script arrives.
const TS_FIRST = TS_PROVIDERS[TS_IDS[0]];
const threadSyncHTML = () => `<div class="cts" data-cts>
  <div class="tm__top" data-quiet>
    <div class="seg" role="radiogroup" aria-label="Where the conversation starts">
      ${TS_IDS.map((id, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-cts-p="${id}">${dotMark(id, 16)}<span>${TS_PROVIDERS[id].name}</span></button>`).join('')}
    </div>
    <button type="button" class="ed-bars__replay" data-cts-replay>${AGAIN}<span>Replay</span></button>
  </div>
  <div class="ed-plate cts__stage" data-palette="lagoon" data-disc="0.5,0.18,1.05" data-flow="idle"><canvas class="art" aria-hidden="true"></canvas>
    <div class="cts__col">
      <p class="cts__head cts__head--app"><span class="cts__appmark" data-cts-appmark aria-hidden="true">${dotMark('slack', 26)}</span><b data-cts-appname>Slack</b></p>
      <figure class="cts__win cgl" aria-label="The conversation in your chat app">
        <div class="cts__bar">
          <span class="cts__brand" data-cts-mark>${dotMark('slack', 20)}</span>
          <span class="cts__ttl"><b data-cts-where>${esc(TS_FIRST.where)}</b><small data-cts-ctx>${esc(TS_FIRST.ctx)}</small></span>
        </div>
        <div class="cts__feed" role="log" aria-label="Thread"><div class="cts__items" data-cts-thread></div></div>
        <div class="cts__compose" data-cts-compose><span class="cts__ph">${esc(TS_FIRST.compose)}</span></div>
      </figure>
    </div>
    <div class="cts__flow" role="img" aria-label="The message travels end-to-end encrypted between the bot on your machine and your Happier Session, and the reply travels back the same way.">
      <span class="cts__wire" aria-hidden="true"><i></i><i></i><i></i><span class="cts__pkt">${LOCK}</span></span>
      <span class="cts__lock cgl" aria-hidden="true"><span class="cts__locki">${LOCK}</span><b>End-to-end encrypted</b><small>Bot on your machine · no open ports</small></span>
    </div>
    <div class="cts__col">
      <p class="cts__head cts__head--happier">${HAPPIER_LOGO(22)}</p>
      <figure class="cts__win cgl" aria-label="The same conversation inside a Happier Session">
        <div class="cts__bar">
          <span class="cts__brand cts__brand--agent">${dotIcon('agent', 18)}</span>
          <span class="cts__ttl"><b data-cts-ses>${esc(TS_FIRST.session)}</b><small data-cts-ses-sub>${esc(TS_FIRST.sessionSub)}</small></span>
          <span class="cts__badge"><i></i>Live</span>
        </div>
        <div class="cts__feed" role="log" aria-label="Session transcript"><div class="cts__items" data-cts-ses-feed></div></div>
      </figure>
    </div>
  </div>
  <div class="tm__foot" data-quiet>
    <p class="tm__status ed-reserve"><span aria-live="polite" data-cts-status></span>${TS_SAY_GHOSTS}</p>
    <p class="tm__note">Linked Sessions also take <code>/deny</code>, <code>/answer</code>, <code>/stop</code>, <code>/new</code>, and <code>/resume</code> in the thread. Chat approvals stay off until you turn them on for a room.</p>
  </div>
</div>`;

function mountThreadSync(sec) {
  const root = sec.querySelector('[data-cts]');
  const q = (s) => root.querySelector(s),
    qa = (s) => [...root.querySelectorAll(s)];
  const still = reduced();
  let provider = 'slack',
    phase = 0,
    via = null,
    timers = [],
    started = false;

  const clear = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));

  // Append-only feed sync: keeps existing nodes, fades new ones in, updates changed ones in place.
  const sync = (box, items) => {
    const have = new Map([...box.children].map((el) => [el.dataset.k, el]));
    items.forEach(({ k, html }) => {
      const el = have.get(k);
      if (el) {
        if (el._h !== html) {
          el.innerHTML = html;
          el._h = html;
        }
        have.delete(k);
        return;
      }
      const n = document.createElement('div');
      n.className = still ? 'cts__it' : 'cts__it is-new';
      n.dataset.k = k;
      n._h = html;
      n.innerHTML = html;
      box.appendChild(n);
      if (!still)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => n.classList.remove('is-new')),
        );
    });
    have.forEach((el) => el.remove());
    const feed = box.parentElement;
    feed.scrollTop = feed.scrollHeight;
  };

  const person = (p, text) =>
    `<div class="cts__msg"><span class="cts__av" aria-hidden="true">${esc(p.who[0].toUpperCase())}</span><p><b>${esc(p.who)}${
      p.badge ? `<em>${esc(p.meta)}</em>` : `<small>${esc(p.meta)}</small>`
    }${p.verified ? `<em class="cts__ok">${esc(p.verified)}</em>` : ''}</b><span>${text}</span></p></div>`;
  const botMsg = (p, text, extra = '') =>
    `<div class="cts__msg cts__msg--bot"><span class="cts__av" aria-hidden="true">${dotIcon('agent', 16)}</span><p><b>${esc(p.bot)}<em>${p.approve === 'publish' ? 'bot' : 'app'}</em></b><span>${text}</span>${extra}</p></div>`;
  const line = (text, ok) =>
    `<p class="cts__line${ok ? ' cts__line--ok' : ''}"><i></i><span>${text}</span></p>`;

  const render = () => {
    const p = TS_PROVIDERS[provider];
    const approved = phase >= 4;
    q('[data-cts-where]').textContent = p.where;
    q('[data-cts-ctx]').textContent = p.ctx;
    q('[data-cts-mark]').innerHTML = dotMark(provider, 20);
    q('[data-cts-ses]').textContent = p.session;
    q('[data-cts-ses-sub]').textContent = p.sessionSub;
    const appMark = q('[data-cts-appmark]');
    if (appMark.dataset.p !== provider) {
      appMark.dataset.p = provider;
      appMark.innerHTML = dotMark(provider, 26);
    }
    q('[data-cts-appname]').textContent = p.name;
    // The encrypted wire carries the question in (phases 1–2) and the answer out (phase 5); it holds while you decide.
    q('.cts__stage').dataset.flow =
      phase === 1 || phase === 2
        ? 'in'
        : phase === 5
          ? 'out'
          : phase === 3 || phase === 4
            ? 'hold'
            : 'idle';
    qa('[data-cts-p]').forEach((b) => {
      const on = b.dataset.ctsP === provider;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });

    /* Thread side */
    const thread = [];
    if (phase >= 1) thread.push({ k: 'ask', html: person(p, esc(p.ask)) });
    if (p.status && phase >= 2) {
      const st =
        phase >= 5
          ? 'Finished'
          : phase >= 3 && !approved
            ? 'Waiting for approval'
            : 'Working';
      thread.push({
        k: 'status',
        html: `<p class="cts__status"${phase >= 5 ? ' data-done' : ''}><i></i><span>${st}</span><small>status only, never your code</small></p>`,
      });
    }
    if (p.approve === 'chat' && phase >= 3) {
      thread.push({
        k: 'prompt',
        html: botMsg(
          p,
          p.prompt,
          approved
            ? `<small class="cts__tag">✓ Approved${via === 'happier' ? ' in Happier' : ''}</small>`
            : '',
        ),
      });
      if (approved && via === 'thread')
        thread.push({
          k: 'allow',
          html: `<div class="cts__reply"><code>/allow a3f9</code></div>`,
        });
    }
    if (phase >= 5)
      thread.push({
        k: 'answer',
        html: botMsg(
          p,
          esc(p.reply),
          `<small class="cts__tag cts__tag--thread">↳ In the same ${esc(p.threadWord)}</small>`,
        ),
      });
    sync(q('[data-cts-thread]'), thread);

    const compose = q('[data-cts-compose]');
    const waitingInThread = p.approve === 'chat' && phase === 3;
    const cHTML = waitingInThread
      ? `<span>Reply in the thread</span><button type="button" class="cts__chip" data-cts-approve="thread"><code>/allow a3f9</code></button>`
      : `<span class="cts__ph">${esc(p.compose)}</span>`;
    if (compose._h !== cHTML) {
      compose.innerHTML = cHTML;
      compose._h = cHTML;
    }

    /* Session side */
    const ses = [];
    if (phase >= 2) {
      ses.push({
        k: 'in',
        html: `<div class="cts__msg"><span class="cts__av" aria-hidden="true">${esc(p.who[0].toUpperCase())}</span><p><b>${esc(p.who)}<em class="cts__via">${dotMark(provider, 12)}via ${esc(p.name)} · ${esc(p.where)}</em></b><span>${esc(p.ask)}</span></p></div>`,
      });
      ses.push({ k: 'w0', html: line(esc(p.work[0])) });
    }
    if (phase >= 3) {
      ses.push({ k: 'w1', html: line(esc(p.work[1]), true) });
      const hint =
        p.approve === 'chat'
          ? `Also posted to ${esc(p.where)} so anyone allowed can answer there.`
          : p.approve === 'publish'
            ? 'Nothing goes to GitHub until you say yes.'
            : 'Approve here or from Needs you on your phone.';
      const done =
        via === 'thread'
          ? `✓ Approved from ${esc(p.name)} by ${esc(p.handle)}`
          : '✓ Approved by you';
      ses.push({
        k: 'ask',
        html: `<div class="cts__ask"${approved ? ' data-done' : ''}><p class="cts__askh"><i></i>${approved ? done : `Needs you · ${esc(p.tool)}`}</p>${
          approved
            ? ''
            : `<p class="cts__askc">${hint}</p><div class="cts__acts"><button type="button" class="cts__btn" data-cts-approve="happier">${p.approve === 'publish' ? 'Approve & post' : 'Approve'}</button></div>`
        }</div>`,
      });
    }
    if (phase >= 4) ses.push({ k: 'res', html: line(esc(p.result), true) });
    if (phase >= 5)
      ses.push({
        k: 'out',
        html: `<div class="cts__msg cts__msg--bot"><span class="cts__av" aria-hidden="true">${dotIcon('agent', 16)}</span><p><b>${esc(p.agent)}<em>Session</em></b><span>${esc(p.reply)}</span><small class="cts__tag cts__tag--thread">Sent to ${esc(p.where)}</small></p></div>`,
      });
    sync(q('[data-cts-ses-feed]'), ses);

    q('[data-cts-status]').textContent = tsSay(p, phase);
    paintAll(root);
  };

  const play = () => {
    clear();
    via = null;
    if (still) {
      phase = 3;
      render();
      return;
    }
    phase = 0;
    sync(q('[data-cts-thread]'), []);
    sync(q('[data-cts-ses-feed]'), []);
    [1, 2, 3].forEach((n, i) =>
      later(250 + i * 1100, () => {
        phase = n;
        render();
      }),
    );
    render();
  };

  const approve = (source) => {
    if (phase !== 3) return;
    clear();
    via = source;
    phase = 4;
    render();
    if (still) {
      phase = 5;
      render();
      return;
    }
    later(1100, () => {
      phase = 5;
      render();
    });
  };

  const choose = (id) => {
    provider = id;
    started = true;
    play();
  };
  qa('[data-cts-p]').forEach((b) =>
    b.addEventListener('click', () => choose(b.dataset.ctsP)),
  );
  q('.seg').addEventListener('keydown', (e) => {
    const d =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (!d) return;
    e.preventDefault();
    const next =
      TS_IDS[(TS_IDS.indexOf(provider) + d + TS_IDS.length) % TS_IDS.length];
    choose(next);
    q(`[data-cts-p="${next}"]`).focus();
  });
  q('[data-cts-replay]').addEventListener('click', () => {
    started = true;
    play();
  });
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cts-approve]');
    if (b) approve(b.dataset.ctsApprove);
  });
  onTheme(() => paintAll(root));

  render();
  const start = () => {
    if (!started) {
      started = true;
      play();
    }
  };
  if (typeof IntersectionObserver === 'undefined') start();
  else {
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((x) => x.isIntersecting)) {
          io.disconnect();
          start();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(root);
  }
}

/* ── Bespoke Block 2: Guided Link & Policy Flow (#link-flow) ──────────────────────────────────────────── */
const LINK_STEPS = [
  {
    label: 'Connect your bot',
    icon: 'bot',
    text: 'Pick the bot you already connected; its token never sits in a form. Happier checks it has exactly the permissions it needs in that channel, and warns you if another app is already using it.',
  },
  {
    label: 'Pick the conversation',
    icon: 'search',
    text: 'Search channels, groups and people by name through the bot. No copying channel IDs.',
  },
  {
    label: 'Choose who can talk',
    icon: 'team',
    text: 'Add the people allowed to talk to your agent, or share a short pairing code, also as a link and QR. A shared room starts paused until you review it.',
  },
  {
    label: 'Set what it may do',
    icon: 'lock',
    text: 'Choose what it listens to, what it sends back, whether approvals happen in the chat, and how far the agent may go. Opening the room to more people lowers that limit automatically.',
  },
  {
    label: 'Send a test message',
    icon: 'chat',
    text: 'Review the link in place, then send a first message to prove it works from end to end.',
  },
];

const QR_BITS = '1110111101010111101110001000101101001001011110101';
const qrHTML = () =>
  `<div class="clf__qr" aria-label="Pairing QR code">${[...QR_BITS].map((b) => `<i${b === '0' ? ' class="o"' : ''}></i>`).join('')}</div>`;

/* One setup card per step, shared by the server HTML and the mount. The card keeps the height of its tallest state
   (engines/reserve.js: every state sits invisibly in the card), so stepping through it never moves the page and the
   server HTML already has that height. */
const clfHead = (title, pill, tone = '') =>
  `<div class="clf__card-h"><span class="clf__win" aria-hidden="true"><i></i><i></i><i></i></span><b>${title}</b><span class="clf__pill${tone ? ` clf__pill--${tone}` : ''}">${pill}</span></div>`;
const clfRow = (icon, title, sub, end) =>
  `<div class="clf__item"><span class="clf__ic">${icon}</span><div class="clf__it"><b>${title}</b><small>${sub}</small></div>${end}</div>`;
const clfOk = (t) => `<span class="clf__pill clf__pill--ok">${CHECK}${t}</span>`;
function clfCard(step, audience, tested) {
  const head = clfHead, row = clfRow, ok = clfOk;
  if (step === 0) {
    return `${head('Link a conversation', 'Zero tokens in forms', 'ok')}
      <p class="clf__lbl">Connected Account</p>
      <div class="clf__select"><span class="clf__ic">${dotMark('discord', 16)}</span><span><b>Discord · Happier Bot</b><small>Runs on MacBook Pro</small></span><span class="clf__caret" aria-hidden="true">▾</span></div>
      <div class="clf__list">
        ${row(dotMark('discord', 16), 'Exact permissions on #releases', 'Send Messages · Read History · Create Public Threads', ok('Verified'))}
        ${row(dotMark('telegram', 16), 'Telegram · Ops Bot', 'No other app or webhook is using this bot', ok('No conflicts'))}
      </div>`;
  } else if (step === 1) {
    return `${head('Find the conversation', 'Live lookup via your bot')}
      <div class="clf__search"><span aria-hidden="true">⌕</span><span>rel</span><i aria-hidden="true"></i></div>
      <div class="clf__list clf__list--pick" role="list">
        ${row(dotMark('slack', 16), '#releases', 'Slack · shared channel · 14 members', '<span class="clf__radio" data-on aria-label="Selected"></span>')}
        ${row(dotMark('discord', 16), '#release-0-3', 'Discord · Happier Labs', '<span class="clf__radio"></span>')}
        ${row(dotMark('telegram', 16), 'Release 0.3', 'Telegram · forum topic in Ops on-call', '<span class="clf__radio"></span>')}
      </div>`;
  } else if (step === 2) {
    return `${head('Who can talk to it', 'Shared room lands paused', 'attn')}
      <div class="clf__codebox">
        <div><small class="clf__codelbl">Pairing code · share it in the room</small><span class="clf__code">H7K2-9P4M</span><small class="clf__codelbl">Also as a link and QR</small></div>
        ${qrHTML()}
      </div>
      <p class="clf__lbl">Allowed senders</p>
      <div class="clf__people"><span class="clf__person"><i>M</i>Maya Park</span><span class="clf__person"><i>A</i>Ana Silva</span><span class="clf__person clf__person--add">+ Add</span></div>
      <p class="clf__fine">Forwarded messages stay plain text and can never run commands.</p>`;
  } else if (step === 3) {
    const shared = audience === 'shared';
    const seg = (label, opts, on) =>
      `<div class="clf__pol"><span>${label}</span><span class="clf__seg">${opts.map((o) => `<span${o === on ? ' aria-current="true"' : ''}>${o}</span>`).join('')}</span></div>`;
    return `${head('Room policy', `Ceiling: ${shared ? 'Read-only (auto-lowered)' : 'Safe edits'}`, shared ? 'attn' : 'ok')}
      <div class="clf__pol"><span>Audience</span>
        <span class="clf__opts" role="group" aria-label="Audience">
          <button type="button" class="clf__opt" data-clf-aud="owner" aria-pressed="${!shared}">Only me</button>
          <button type="button" class="clf__opt" data-clf-aud="shared" aria-pressed="${shared}">Shared team room</button>
        </span></div>
      ${seg('Listens to', ['Mentions', 'Addressed', 'All'], 'Addressed')}
      ${seg('Sends back', ['Replies', 'Mirror', 'Nothing'], 'Replies')}
      ${seg('Approvals', ['Off', 'One', 'Session'], 'One')}
      <div class="clf__pol"><span>Permission ceiling</span><span class="clf__meter" data-level="${shared ? 1 : 2}"><i></i><i></i><i></i><i></i><b>${shared ? 'Read-only' : 'Safe edits'}</b></span></div>
      <p class="clf__fine">Widening the audience lowers the ceiling automatically.</p>`;
  } else {
    return `${head('Review and test', tested ? `${CHECK}Verified` : 'Ready to test', tested ? 'ok' : '')}
      <div class="clf__summary">
        <span class="clf__sum-a">${dotMark('slack', 18)}<b>#releases</b></span>
        <span class="clf__sum-x" aria-hidden="true">${ARROW}</span>
        <span class="clf__sum-b">${dotIcon('sessions', 18)}<b>Release 0.3</b></span>
      </div>
      <ul class="clf__facts"><li>MacBook Pro</li><li>Addressed</li><li>${audience === 'shared' ? 'Read-only' : 'Safe edits'}</li><li>Replies only</li></ul>
      ${row(dotIcon('chat', 16), 'Send a first message', tested ? 'Delivered to #releases and acknowledged.' : 'Proves the link works end to end.', `<button type="button" class="clf__testbtn" data-clf-test ${tested ? 'data-done' : ''}>${tested ? `${CHECK}Delivered` : 'Send test'}</button>`)}`;
  }
}
const CLF_GHOSTS = reserveHTML([0, 1, 2, 3, 4].flatMap((i) => (i === 3 ? [clfCard(3, 'owner', false), clfCard(3, 'shared', false)] : i === 4 ? [clfCard(4, 'owner', false), clfCard(4, 'owner', true)] : [clfCard(i, 'owner', false)])), 'div');

const linkFlowHTML = () => `<div class="clf" data-clf>
  ${stepRailHTML({ id: 'clf', label: 'Guided link setup steps', panel: 'clf-panel', stops: LINK_STEPS })}
  <div class="ed-plate clf__stage" data-palette="lagoon" data-disc="0.48,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="clf__copy cgl" id="clf-panel" role="tabpanel">
      <h3 data-clf-title>${LINK_STEPS[0].label}</h3>
      <p data-clf-text>${LINK_STEPS[0].text}</p>
      <div class="clf__nav">
        <button type="button" data-clf-prev disabled>← Previous</button>
        <button type="button" data-clf-next>Next step →</button>
      </div>
    </div>
    <div class="clf__card cgl" data-clf-card aria-live="polite"><div class="clf__deck ed-reserve">${CLF_GHOSTS}<div data-clf-face>${clfCard(0, 'owner', false)}</div></div></div>
  </div>
</div>`;

function mountLinkFlow(sec) {
  const root = sec.querySelector('[data-clf]');
  const q = (s) => root.querySelector(s),
    qa = (s) => [...root.querySelectorAll(s)];
  let step = 0;
  let audience = 'owner'; // 'owner' -> Safe edits, 'shared' -> Read-only automatically
  let tested = false;

  const face = q('[data-clf-face]');
  const renderCard = () => {
    face.innerHTML = clfCard(step, audience, tested);
    face.querySelectorAll('[data-clf-aud]').forEach((b) =>
      b.addEventListener('click', () => {
        audience = b.dataset.clfAud;
        renderCard();
      }),
    );
    face.querySelector('[data-clf-test]')?.addEventListener('click', () => {
      tested = true;
      renderCard();
    });
    paintAll(face);
  };

  const last = LINK_STEPS.length - 1;
  const rail = armStepRail(q('[data-step-rail]'), { onPick: (i) => go(i) });
  const prev = q('[data-clf-prev]'), next = q('[data-clf-next]');
  // Steps run 1 → 5 without wrapping: Previous rests on the first step, and the last step offers Start over.
  const go = (i, focus = false) => {
    step = Math.max(0, Math.min(last, i));
    q('[data-clf-title]').textContent = LINK_STEPS[step].label;
    q('[data-clf-text]').textContent = LINK_STEPS[step].text;
    rail.select(step, { focus });
    rail.walk(step);
    prev.disabled = step === 0;
    next.textContent = step === last ? 'Start over ↺' : 'Next step →';
    renderCard();
  };

  prev.addEventListener('click', () => go(step - 1));
  next.addEventListener('click', () => go(step === last ? 0 : step + 1));
  go(0);
}

/* ── Code Panels (from channels-complete-inventory.md §3) ─────────────────────────────────────────────── */
const CLI_ACTIONS_CODE = {
  title: 'Channels from the command line',
  copy: 'happier actions search channels',
  html: `<span class="c-dim"># Find every Channels Action: connect, link, pause, recover</span>
<span class="c-sun">$</span> happier actions search channels

<span class="c-dim"># The same Actions run from the app, the CLI, your agents and MCP.</span>
<span class="c-dim"># Each edit carries a revision check, so two edits never collide.</span>`,
};

const PROVIDERS_CODE = {
  title: 'Bundled channel providers',
  html: `<span class="c-dim"># Shipped with Happier 0.3, each one connects outward</span>
<span class="c-sun">channel-slack</span>      Slack channels, DMs, and threads
<span class="c-sun">channel-discord</span>    Discord channels and threads
<span class="c-sun">channel-telegram</span>   Telegram chats and forum topics
<span class="c-sun">channel-email</span>      IMAP/SMTP and Microsoft 365 mailboxes
<span class="c-sun">scm-github</span>         Pull request comments and CI

<span class="c-dim"># Add Matrix, Teams, or a Gmail API transport</span>
<span class="c-dim"># through the public provider contract.</span>`,
};

/* ── Spotlights with built visuals (#thread-router, #verified-email, #delivery-honesty) ─────────────────────────────
   Same anatomy as the editorial `spotlights` renderer (ed-spot / ed-plate / ed-spot__pic), but the figure is a glass card
   drawn from the product's own facts instead of raw JSON or a composed list frame:
   - router: a thread router's ordered routes (forwarded → Codex · No tools, sales → Claude Code · intake tools,
     questions → Antigravity), every route read-only; each new thread becomes its own Session that admits only its sender.
   - email: an email connection's fields as the setup reads them (Microsoft 365 app-only, IMAP/SMTP hosts, trust from
     mx.acme.dev Authentication-Results, allowed domain acme.dev, quoted history and signatures stripped).
   - delivery: captures of recovery in connection settings and Pause in the linked conversation. */
const spotHTML = ({ id, flip, eyebrow, title, text, points, cap, visual, disc = '0.5,0.2,1' }) => `<article class="ed-spot${flip ? ' ed-spot--flip' : ''}" id="${id}">
  <div class="ed-spot__text" data-quiet><p class="ed-eyebrow">${esc(eyebrow)}</p><h3>${title}</h3><p>${text}</p><ul class="ed-spot__pts">${points.map((t) => `<li>${t}</li>`).join('')}</ul></div>
  <figure class="ed-spot__fig">
    <div class="ed-plate ed-spot__stage" data-palette="lagoon" data-disc="${disc}"><canvas class="art" aria-hidden="true"></canvas><div class="ed-spot__pic">${visual}</div></div>
    <figcaption class="ed-cap"><span>${esc(cap)}</span></figcaption>
  </figure>
</article>`;

const ROUTES = [
  { n: 1, who: 'Forwarded mail', agent: 'codex', agentName: 'Codex', tools: 'No tools' },
  { n: 2, who: 'Sales · sales@acme.dev', agent: 'claude', agentName: 'Claude Code', tools: 'Intake tools only' },
  { n: 3, who: 'Questions · lead@acme.dev', agent: 'antigravity', agentName: 'Antigravity', tools: 'Read-only' },
];
const THREADS = [
  { subj: 'Fwd: Invoice #2231', from: 'ana@acme.dev · forwarded', route: 1, age: 'New · 10:42' },
  { subj: 'Pricing for 40 seats', from: 'sales@acme.dev', route: 2, age: '10:31' },
  { subj: 'Does SSO work with Okta?', from: 'lead@acme.dev', route: 3, age: '09:58' },
];
const routerVisual = () => `<div class="chs cgl chr" aria-label="An email thread router: three ordered routes, and three incoming threads that each got their own read-only Session.">
  <div class="chs__h"><span class="chs__ic">${dotMark('email', 18)}</span><span class="chs__t"><b>intake@acme.dev</b><small>Thread router · a new Session for every thread</small></span><span class="chs__pill chs__pill--ok"><i></i>4 active threads</span></div>
  <ol class="chr__routes" aria-label="Routes, first match wins">
    ${ROUTES.map((r) => `<li><span class="chr__n">${r.n}</span><span class="chr__who">${esc(r.who)}</span><span class="chr__to">${ARROW}${dotMark(r.agent, 14)}<b>${esc(r.agentName)}</b><em>${esc(r.tools)}</em></span></li>`).join('')}
  </ol>
  <p class="chr__label">Incoming threads</p>
  <ul class="chr__threads">
    ${THREADS.map((t, i) => {
      const r = ROUTES[t.route - 1];
      return `<li class="chr__row${i === 0 ? ' is-new' : ''}">
      <span class="chr__mail"><b>${esc(t.subj)}</b><small>${esc(t.from)} · ${esc(t.age)}</small></span>
      <span class="chr__arrow" aria-hidden="true">${ARROW}</span>
      <span class="chr__ses"><span class="chr__sesh">${dotMark(r.agent, 14)}<b>${esc(r.agentName)}</b><span class="chr__lock">${LOCK}Read-only</span></span><small>Own Session · route ${r.n} · answers ${esc(t.from.split(' ')[0])} only</small></span>
    </li>`;
    }).join('')}
  </ul>
  <p class="chs__foot"><span>First match wins</span><span>Archived thread Sessions come back when new mail arrives</span></p>
</div>`;

const emailVisual = () => `<div class="chs cgl che" aria-label="Email checks: a message from maya@acme.dev is signed by acme.dev and goes to a new session; a look-alike domain is stopped before any agent sees it. The mailbox accepts only acme.dev and cleans each message first.">
  <div class="chs__h"><span class="chs__ic">${dotMark('email', 18)}</span><span class="chs__t"><b>intake@acme.dev</b><small>Microsoft 365 · connected without a user password</small></span><span class="chs__pill chs__pill--ok"><i></i>Connected</span></div>
  <p class="chr__label">Latest messages</p>
  <ul class="che__log">
    <li data-ok><span class="che__st">${CHECK}</span><span><b>maya@acme.dev</b><small>Signed by acme.dev · went to a new session</small></span></li>
    <li data-no><span class="che__st">✕</span><span><b>billing@acme-dev.co</b><small>Look-alike domain · stopped before any agent saw it</small></span></li>
  </ul>
  <p class="chr__label">What it accepts</p>
  <dl class="che__rows">
    <div><dt>Senders from</dt><dd><span class="che__chip">acme.dev</span></dd></div>
    <div><dt>Proof of sender</dt><dd>Your mail server’s signature check</dd></div>
    <div><dt>Before the agent reads</dt><dd class="che__sws"><span class="che__sw" data-on><i></i>Quoted history removed</span><span class="che__sw" data-on><i></i>Signatures removed</span><span class="che__sw" data-on><i></i>Tracking pixels dropped</span></dd></div>
  </dl>
</div>`;

/* Channels settings show uncertain deliveries and saved inputs. The linked conversation page owns Pause. */
const deliveryCaptures = [
  { real: 'channels-delivery-recovery', size: [908, 428], alt: 'An uncertain delivery in Channels settings, with Accept as sent and Discard delivery.' },
  { real: 'channels-retry-input', size: [1040, 368], alt: 'A saved incoming message offers Retry saved input after three attempts.' },
  { real: 'channels-pause', size: [1040, 466], alt: 'The linked conversation offers Pause to stop taking messages in and sending replies.' },
];
const deliveryCaptureHTML = () => `<div class="ed-channel-recovery">${deliveryCaptures.map((capture) =>
  shot({ ...capture, crop: [0, 0, ...capture.size] }).html).join('')}</div>`;

const spotsHTML = () => `<div class="ed-spots">${[
  spotHTML({
    id: 'thread-router',
    eyebrow: 'Thread routers',
    title: 'Each new thread gets its own Session, with only the tools you allow',
    text: 'Turn on a thread router and every new email thread, Slack or Discord child thread, or Telegram forum topic gets its own clean Session. Order your routes once, and each one runs the exact agent, permission mode and tools you chose, like Codex with no tools for forwarded mail.',
    points: [
      '<b>Ordered routes, first match wins</b>. Send forwarded mail, sales leads, or support questions to different agents (Claude Code, Codex, Antigravity) with exact tool allowlists.',
      '<b>Every thread stays isolated</b>. Each spawned Session admits only its original sender, and archived thread Sessions automatically restore when new mail arrives.',
      '<b>Router pairing</b>. Set up a Telegram forum or Discord router with a pairing code, saved paused until you review it.',
    ],
    cap: 'Three ordered routes; each incoming thread became its own read-only Session.',
    visual: routerVisual(),
  }),
  spotHTML({
    id: 'verified-email',
    flip: true,
    eyebrow: 'Verified email',
    title: 'Email that is verified before your agent reads a word',
    text: 'Connect your team mailbox, from Microsoft 365 without a user password to your own mail server. Before any agent sees a message, Happier checks that your mail server confirmed who sent it and that the domain is one you allow. Look-alike senders never reach the agent, and signatures, quoted history and tracking pixels are removed first.',
    points: [
      '<b>Checked senders</b>. Only mail your server authenticated (DMARC and DKIM, or Exchange internal mail) from the domains you allow gets through.',
      '<b>Clean input for the model</b>. Strip quoted history, email signatures, scripts, hidden HTML, and tracking pixels while preserving attachments and forward provenance.',
      '<b>Human-grade replies</b>. Replies thread properly, go strictly to the verified sender, and suppress auto-responders.',
    ],
    cap: 'One mailbox, verified senders only, and input cleaned before the agent reads it.',
    visual: emailVisual(),
  }),
  spotHTML({
    id: 'delivery-honesty',
    eyebrow: 'Honest delivery & Pause',
    title: 'Recover a message when its delivery status is unknown',
    text: 'If a network hiccup leaves a reply uncertain, Happier never guesses and never posts it again on its own. In the connection’s Channels settings, open Resolve delivery outcome to Accept as sent or Discard delivery. You can retry saved input from those settings, or pause a linked conversation from its own page.',
    points: [
      '<b>One clear next step</b>. Retry the connection, retry a saved incoming message, or send again once you unarchive a thread.',
      '<b>Automatic catch-up</b>. Backoff grows gently and honors each provider’s rate limits, and held replies go out on their own once the Session recovers.',
      '<b>Instant reversible Pause</b>. Pause stops messages in both directions without deleting links; pausing a router pauses every child thread.',
    ],
    cap: 'Channels settings show delivery and input recovery. The linked conversation has its own Pause control.',
    visual: deliveryCaptureHTML(),
  }),
].join('')}</div>`;

export default {
  styles: ['external-threads'],

  hero: {
    layout: 'center',
    title:
      'Talk to your agents from Slack, Discord, Telegram, Email, and GitHub',
    lede: 'Message a coding agent from the thread your team already uses. Happier routes it into a live Session on your own machine, asks you before anything risky, and answers in the very same thread.',
    desk: {
      ...HERO_IMG,
      alt: 'Happier Channels: Telegram, Discord and GitHub conversations in the sidebar, and the Discord #happier-dev room linked to the Review #2481 Session on MacBook Pro, with who can talk to it, what it sends back, approvals, and its working bot.',
    },
    phone: {
      phone: 'channels.hero-phone',
      alt: 'Channels on a phone showing linked Discord, Email, Slack, and Telegram conversations.',
    },
    cap: 'A Discord room linked to a live Session: who can talk to it, what goes back, approvals, and bot health in one place.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label:
        'Slack, Discord, Telegram, Email, and GitHub, wired to the agents you already run',
      items: [
        { mark: 'slack', label: 'Slack' },
        { mark: 'discord', label: 'Discord' },
        { mark: 'telegram', label: 'Telegram' },
        { mark: 'email', label: 'Email' },
        { mark: 'github', label: 'GitHub' },
        { mark: 'claude', label: 'Claude Code' },
        { mark: 'codex', label: 'Codex' },
        { mark: 'antigravity', label: 'Antigravity' },
        { icon: 'chat', label: 'Discussions' },
        { icon: 'workflow', label: 'Workflows' },
        { icon: 'bell', label: 'Notifications' },
      ],
    },

    {
      type: 'custom',
      id: 'thread-sync',
      eyebrow: 'Thread sync',
      title:
        'Ask in the thread. Approve in a tap. The answer lands right there.',
      lede: 'Pick an app and watch one message route into a live Session, ask you for a yes, and reply in the same thread.',
      html: threadSyncHTML(),
      mount: mountThreadSync,
    },

    {
      type: 'gets',
      id: 'capabilities',
      eyebrow: 'Everything in Channels',
      title:
        `${TS_IDS.length} providers, thread routers, verified email, and replies that land exactly once`,
      items: [
        {
          icon: 'channels',
          href: '#thread-sync',
          title: `${TS_IDS.length} providers, zero open ports`,
          text: 'Default Channels connections reach their providers from your machine. GitHub Channels can use checkpointed polling.',
        },
        {
          icon: 'check',
          href: '#link-flow',
          title: 'Guided setup & missing-scope checks',
          text: 'Walk through provider setup, check exact Discord permissions, and catch a Telegram bot another app is already using.',
        },
        {
          icon: 'machines',
          href: '#under-the-hood',
          title: 'Pick the bot’s machine & move it',
          text: 'Run each bot on the machine you choose, transfer it with review, or stop channel intake on a machine instantly.',
        },
        {
          icon: 'workflow',
          href: '#everywhere',
          title: 'Link to Sessions, Discussions & Workflows',
          text: 'Point any channel at an active Session, a team Discussion, or a Workflow trigger.',
        },
        {
          icon: 'branch',
          href: '#thread-router',
          title: 'A fresh Session for every thread',
          text: 'Route each new email thread, Slack/Discord thread, or Telegram topic to its own clean Session.',
        },
        {
          icon: 'team',
          href: '#thread-router',
          title: 'Sender rules & ordered routes',
          text: 'Match senders and forwarded mail to locked-down agent routes like "Codex · No tools".',
        },
        {
          icon: 'key',
          href: '#link-flow',
          title: 'Allowed senders & pairing codes',
          text: 'Prove identity with an 8-character code and QR; shared rooms always land paused for review.',
        },
        {
          icon: 'lock',
          href: '#verified-email',
          title: 'Verified email (DMARC, DKIM, Exchange)',
          text: 'Verify sender headers before an agent reads a word; strip signatures, pixels, and quoted noise.',
        },
        {
          icon: 'gauge',
          href: '#link-flow',
          title: 'Per-room permission ceiling',
          text: 'Cap any chat from Read-only to Auto; widening the audience lowers the ceiling automatically.',
        },
        {
          icon: 'terminal',
          href: '#thread-sync',
          title: 'Six chat commands right in the thread',
          text: 'Use /stop, /allow, /deny, /answer, /new, and /resume without leaving Slack, Discord, or Telegram.',
        },
        {
          icon: 'pulse',
          href: '#thread-sync',
          title: 'Live Slack status updates',
          text: 'Slack shows received, working, waiting for approval, and finished, never your code.',
        },
        {
          icon: 'review',
          href: '#delivery-honesty',
          title: 'Recover messages with unknown delivery status',
          text: 'When a delivery status is unknown, you choose Accept as sent or Discard. Happier never guesses or posts twice.',
        },
        {
          icon: 'clock',
          href: '#delivery-honesty',
          title: 'One-tap Pause without unlinking',
          text: 'Pause messages in both directions without deleting anything; pausing a router pauses every thread.',
        },
        {
          icon: 'sessions',
          href: '#session-side',
          title: 'External conversations in your Session',
          text: 'See who can talk, what goes back, approvals, and last reply status right inside your coding Session.',
        },
        {
          icon: 'apps',
          href: '#session-side',
          title: 'Composer chips, Board & Home widgets',
          text: 'Spot failed replies where you type and keep an eye on linked chats from your dashboard.',
        },
        {
          icon: 'bell',
          href: '#everywhere',
          title: 'Alerts to Slack, Discord, Telegram & email',
          text: 'Route health-check and deployment alerts through your existing bots, zero agent setup required.',
        },
        {
          icon: 'issue',
          href: '#everywhere',
          title: 'Chat triggers & GitHub PR Watch',
          text: 'Trigger Workflows from Slack, Discord, or Telegram messages, and watch PR comments and CI.',
        },
        {
          icon: 'rocket',
          href: '#briefs',
          title: 'Scheduled briefs & new outreach',
          text: 'Post daily digests into existing chats or start new email, Discord, or Telegram threads.',
        },
        {
          icon: 'cube',
          href: '#everywhere',
          title: 'Verified sender identity for your MCP servers',
          text: 'Your MCP backend learns who really asked, vouched for by Happier and impossible for a caller to forge.',
        },
        {
          icon: 'file',
          href: '#under-the-hood',
          title: 'CLI Actions & custom channel plugins',
          text: 'Script every connection and link, or add Matrix, Teams, or Gmail API through the public provider contract.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'how-a-message-travels',
      eyebrow: 'Under every reply',
      title: 'What happens between the message and the answer',
      lede: 'Inside Happier, every message is checked against who may talk to the agent, then routed to the Session, Discussion, or fresh Session it belongs to. The agent works on your machine, asks you before anything risky, and the reply goes back to the same thread once.',
      html: externalThreadsHTML({ framing: 'channels' }),
      mount: mountExternalThreads,
    },

    {
      type: 'custom',
      id: 'spotlights',
      label: 'Thread routers, verified email, and honest delivery',
      html: spotsHTML(),
    },

    {
      type: 'spotlights',
      id: 'spotlights-session',
      label: 'Linked conversations inside Happier',
      items: [
        {
          id: 'session-side',
          flip: true,
          eyebrow: 'Inside Happier',
          title: 'See and steer every linked conversation',
          text: 'Each conversation shows which Session it talks to, who may talk to it, what it sends back, how approvals work, and whether its bot is healthy, with Pause and Unlink one tap away.',
          points: [
            '<b>External conversations tab</b>. Beside the transcript, every linked chat with its last reply status, like "Sending · 10:42" or "Not delivered". Open one for Pause, Resume, Open in Channels or Unlink.',
            '<b>Composer chips</b>. A failed reply shows up right where you type, so it never goes unnoticed.',
            '<b>Inbox, Needs you & widgets</b>. Approvals name the exact conversation and person, and the Channels widget fits on any Work Board or your Home screen.',
          ],
          pic: {
            ...SESSION_TAB_IMG,
            alt: 'The External conversations tab of the Review #2481 Session: the Discord #happier-dev room (shared conversation, replies only) and Maya on Telegram, whose messages aren’t arriving, with Link a conversation below.',
          },
          cap: 'The External conversations tab beside a Session: every linked chat and what needs a look.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'link-flow',
      eyebrow: 'Guided setup',
      title:
        'Link a conversation, prove who can talk, and test the first message',
      lede: 'Click through the exact setup flow that keeps shared channels safe by default.',
      html: linkFlowHTML(),
      mount: mountLinkFlow,
    },

    {
      type: 'extras',
      id: 'everywhere',
      eyebrow: 'Beyond chat replies',
      title: 'Alerts, team Discussions, chat-triggered Workflows, and PR Watch',
      items: [
        {
          icon: 'bell',
          title: 'Alerts to chat & push tools',
          text: 'Send health-check and deployment alerts to Slack, Discord, Telegram, or email through your existing bot, or push to ntfy, Teams Workflows, Mattermost, Gotify, and Pushover.',
        },
        {
          icon: 'chat',
          href: '/features/discussions',
          title: 'Discussions bridge',
          text: 'Point a channel at a Discussion so outside threads become root messages; each reply going back out waits for your approval.',
        },
        {
          icon: 'workflow',
          href: '/features/workflows',
          title: 'Chat-triggered Workflows',
          text: 'Watch a Slack conversation, Discord channel, or Telegram chat to start a Workflow; only the final encrypted result (or nothing) goes back.',
        },
        {
          icon: 'issue',
          title: 'GitHub PR comments & PR Watch',
          text: 'Wake a Session on PR comments from repository writers or on CI failures. PR Watch (0.3 preview) offers Off, Notify, Analyse, Address, and Auto-fix.',
        },
        {
          icon: 'bot',
          href: '/features/bots',
          title: 'Persistent Bots in your chat',
          text: 'Link a persistent Bot with its own instructions and memory to handle recurring questions in Slack, Discord, or Email.',
        },
        {
          icon: 'lock',
          title: 'Verified identity to your MCP',
          text: 'Your MCP backend learns who asked, from which message and Session, vouched for by Happier and impossible for a caller to forge.',
        },
      ],
    },

    {
      type: 'loop',
      id: 'briefs',
      eyebrow: 'Outbound briefs',
      title:
        'Send morning digests and start new threads, with replies routed back',
      lede: 'Post scheduled summaries into an existing chat, or start a brand-new email thread, Discord public thread, or Telegram forum topic.',
      gateLabel: 'Configured audience only',
      stops: [
        {
          id: 'schedule',
          html: BRIEF_FIGS['schedule'](),
          label: 'Schedule fires',
          icon: 'clock',
          title: 'Schedule fires',
          text: 'A schedule in your time zone (like 07:00 weekdays, Europe/Zurich) starts the brief Workflow. <a href="/features/workflows" style="color:var(--sun-ink);font-weight:500;">Workflows →</a>',
        },
        {
          id: 'writes',
          html: BRIEF_FIGS['writes'](),
          label: 'Agent writes the brief',
          icon: 'agent',
          marks: [
            { mark: 'claude', label: 'Claude Code' },
            { mark: 'codex', label: 'Codex' },
            { mark: 'antigravity', label: 'Antigravity' },
          ],
          title: 'Agent writes the brief',
          text: 'Your Session gathers repo, deploy, or incident updates and formats clean text and HTML.',
        },
        {
          id: 'start-thread',
          html: BRIEF_FIGS['start-thread'](),
          label: 'Post or start a thread',
          icon: 'rocket',
          gateDefault: true,
          title: 'Post or start a thread',
          text: 'Mirror into an existing chat, or start a new email thread, Telegram topic, or Discord thread. Recipients come from the link; agents can never invent an address.',
        },
        {
          id: 'replies-return',
          html: BRIEF_FIGS['replies-return'](),
          label: 'Replies return',
          icon: 'chat',
          title: 'Replies return to the Session',
          text: 'Anyone who replies to the brief lands directly back in the owning Session for follow-up.',
        },
        {
          id: 'failure-webhook',
          html: BRIEF_FIGS['failure-webhook'](),
          label: 'Signed failure webhook',
          icon: 'bell',
          title: 'Signed failure webhook',
          text: 'If a brief fails or its outcome is uncertain, Happier can send a signed webhook to your own systems.',
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'More built into Channels',
      title: 'Practical safeguards for real-world chat and email',
      items: [
        {
          icon: 'bell',
          title: 'Telegram conflict detection',
          text: 'Spots another app using the same bot and removes an old webhook only with your confirmation.',
        },
        {
          icon: 'check',
          title: 'Discord exact-channel permissions',
          text: 'Checks permissions at the target channel and builds an invite with only missing scopes.',
        },
        {
          icon: 'key',
          title: 'Microsoft 365 app-only mail',
          text: 'Connect shared Exchange mailboxes with zero user passwords.',
        },
        {
          icon: 'lock',
          title: 'Custom TLS CA for mail',
          text: 'Supply a custom certificate authority for self-hosted IMAP and SMTP servers.',
        },
        {
          icon: 'server',
          href: '/features/servers',
          title: 'Stop channel intake per machine',
          text: 'Turn off channel intake on one machine to halt all incoming chat traffic there instantly.',
        },
        {
          icon: 'pulse',
          title: 'Survives CLI & plugin updates',
          text: 'Connections stay intact across updates, dev reloads, and same-identity reinstalls.',
        },
        {
          icon: 'branch',
          title: 'Exact thread links win',
          text: 'A link on a specific thread always overrides the parent channel link, even when paused.',
        },
        {
          icon: 'check',
          title: 'Pause, resume or unlink many at once',
          text: 'Select several conversations in Channels or a Session, then pause, resume or unlink them together. Each keeps its own result.',
        },
        {
          icon: 'bot',
          href: '/features/bots',
          title: 'Held while a Bot is paused',
          text: 'Messages wait while a Bot is paused, each sender gets one note, and the queue arrives oldest first on resume.',
        },
        {
          icon: 'sessions',
          title: 'Rotate target Session',
          text: 'Point the same Slack or Discord channel at a new Session without reconfiguring the bot.',
        },
        {
          icon: 'cloud',
          title: 'Visible while offline',
          text: 'Channel names and pause states remain visible from your account even when a machine is offline.',
        },
        {
          icon: 'clock',
          title: 'Message grouping delay',
          text: 'Combine three quick messages into one clean agent turn, and toggle link previews.',
        },
        {
          icon: 'file',
          title: 'Inbound files across providers',
          text: 'Receive Slack, Discord, Telegram, and email files; PDF and text reach Sessions on other machines inline.',
        },
        {
          icon: 'chat',
          title: 'Smart splitting & mention safety',
          text: 'Long replies split cleanly at real provider limits, and @mentions are neutralized so nobody gets pinged by accident.',
        },
        {
          icon: 'bookmark',
          title: 'Not a message archive',
          text: 'Message bodies are dropped once handed off; delivery records clear after 30 days.',
        },
        {
          icon: 'search',
          title: 'Content-free diagnostics',
          text: 'Delivery logs record IDs, counts, and reason codes, never message text or addresses.',
        },
        {
          icon: 'workflow',
          href: '/features/workflows',
          title: 'Scoped brief triggers',
          text: 'Trigger a scheduled brief from your own backend using an automation-scoped API token.',
        },
        {
          icon: 'palette',
          title: '12 languages included',
          text: 'The Channels interface ships localized across 12 languages out of the box.',
        },
      ],
    },

    {
      type: 'ledger',
      id: 'under-the-hood',
      eyebrow: 'Under the hood',
      title: 'How Channels connects, delivers and stays private',
      rows: [
        {
          title: 'The same Actions everywhere',
          claim: 'The same controls in the app, the CLI, MCP and your agents.',
          body: 'Every connection, link, pause, transfer, recovery step and new thread is the same Action wherever you start it, with the same approvals.',
          specs: [
            ['List', 'Every linked conversation, its target and its state'],
            ['Pause', 'Stops a link both ways; nothing is deleted'],
            [
              'Start a thread',
              'Email, Discord thread, or Telegram topic, recipients come from the link',
            ],
            [
              'Recover',
              'Retry the connection, retry saved input, or settle an uncertain reply',
            ],
          ],
          code: CLI_ACTIONS_CODE,
          cap: 'Every Channels control is an Action you can find and script.',
        },
        {
          title: 'No open ports for bundled providers',
          claim: 'Your machine dials out, so there is no webhook to expose.',
          body: `All ${TS_IDS.length} bundled providers connect outward. Credentials stay inside Connected Accounts and are never typed into link forms.`,
          specs: [
            [
              'Providers',
              'Slack, Discord, Telegram, Email (IMAP/SMTP), and GitHub',
            ],
            [
              'Inbound',
              'Your machine dials out; nothing listens on a public port',
            ],
            [
              'Machine control',
              'Transfer with review; per-machine Work intake switch',
            ],
            [
              'Confirmation',
              'The CLI stops with a clear message when a step needs you live',
            ],
          ],
          pic: {
            ...BOT_PANEL_IMG,
            alt: 'Bot panel showing Happier bot working on MacBook Pro, Manage bot for credential, machine, transfer and delete, and Pause or Unlink controls.',
          },
          cap: 'Each bot runs on a machine you pick; its credential lives in Settings, not in the link.',
        },
        {
          title: 'Honest delivery & history',
          claim: 'No old backlog on connect, clean backoff, and no double posts.',
          body: 'Connecting never floods your agent with old backlog, outages back off cleanly, and uncertain replies are never retried on their own.',
          specs: [
            ['Backoff', 'Grows from a second to a minute, and follows each provider’s own rate limits'],
            ['Outcome unknown', 'You choose Accept as sent or Discard delivery; never sent twice'],
            [
              'History gap',
              'Dismissible "History may be incomplete" note; new messages keep flowing',
            ],
            [
              'Retention',
              'Message bodies dropped at handoff; delivery records kept 30 days',
            ],
          ],
          pic: {
            ...SESSION_TAB_IMG,
            alt: 'External conversations tab: Maya on Telegram is flagged because her messages aren’t arriving, so the problem is visible in the Session.',
          },
          cap: 'A conversation that stops working is flagged in the Session, never hidden.',
        },
        {
          title: 'End-to-end encrypted & extensible',
          claim: 'Encrypted state, and an open door for new providers.',
          body: 'Channel state and delivery records sync end-to-end encrypted, and any plugin can register a new chat provider or email transport.',
          specs: [
            [
              'Encrypted state',
              'Links, pause states, and delivery records sync end-to-end encrypted',
            ],
            ['Workflow results', 'Sent back encrypted, never as plain text'],
            [
              'Provider contract',
              'Public plugin contract for new chat providers',
            ],
            [
              'Email transport',
              'Public contract for Gmail API, JMAP, or your own transport',
            ],
          ],
          code: PROVIDERS_CODE,
          cap: `${TS_IDS.length} bundled providers, and an open contract for the next one.`,
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about Channels',
      items: [
        [
          'Which chat and email platforms are built in?',
          'Slack, Discord, Telegram, Email (IMAP/SMTP and Microsoft 365 app-only), and GitHub issues and pull requests are built in. You can also add custom providers or email transports through public plugin contracts.',
        ],
        [
          'Can Happier send server or deployment alerts to Slack, Discord, or Telegram?',
          'Yes. Pick any Slack channel or person, Discord channel, Telegram chat, or email address through your existing Channels bot, with zero agent setup. Happier also bundles ntfy, Teams Workflows, Mattermost, Gotify, and Pushover.',
        ],
        [
          'Do I need to expose a public webhook URL or open firewall ports?',
          `The default setup uses outbound connections from your machine. GitHub's optional App webhook needs a reachable Home endpoint. To keep a channel answering while your machine sleeps, use <a href="/features/always-on">Always-On</a> on your own always-on computer or with Happier Cloud.`,
        ],
        [
          'How do I control who is allowed to talk to my agent?',
          'Every conversation has an explicit allowed-senders list, optional 8-character pairing codes (with QR), and per-room permission ceilings. Shared destinations always land paused until you review them, and email verifies DMARC, DKIM, or Exchange headers before routing.',
        ],
        [
          'Can linked conversations use different Approval Profiles?',
          'Choose a Home Approval Profile for a linked Session or thread router. Conversations use your approval settings by default. For a pull request from a fork you choose once whether work started by visitors’ text runs by itself or asks you first, and it asks until you choose. An explicit Session choice, including Your approval settings or Trust thread, takes precedence. Otherwise, a linked conversation’s choice applies to the turn started by that delivery. The Session transcript labels authenticated Channel messages <b>External input</b>. When External / Restricted holds a send for review, the approval card shows the profile.',
        ],
        [
          'Which commands can I send right inside a chat thread?',
          'On linked Sessions, you can send <code>/stop</code>, <code>/allow &lt;id&gt;</code>, <code>/deny &lt;id&gt;</code>, <code>/answer &lt;id&gt;</code>, <code>/new [prompt]</code>, and <code>/resume</code>. A room can allow one request at a time or the whole Session. Approvals from chat stay off until you turn them on for a room, while questions stay answerable. People prove who they are with <code>/pair</code> and the pairing code. Discussion and Workflow targets refuse Session commands, and forwarded messages stay plain text.',
        ],
        [
          'Can I approve agent actions from GitHub or email?',
          'Yes, from Happier. A GitHub reply drafted by the agent posts only after you approve it, and email threads handled by a thread router send their approvals to Needs you on your desktop or phone.',
        ],
        [
          'Can a Slack, Discord, or Telegram message start a Workflow?',
          'Yes. Link a conversation to a Workflow target, or watch a Slack, Discord, or Telegram channel as an event trigger. Only the final encrypted result (or nothing) is sent back.',
        ],
        [
          'Can a coding Session watch a GitHub pull request?',
          'Yes. PR comments from repository writers and CI failures can wake a Session, and PR Watch (0.3 preview) lets you choose Off, Notify, Analyse, Address, or Auto-fix.',
        ],
        [
          'Can people send files and screenshots?',
          'Yes. Slack, Discord, Telegram and email files reach a linked Session or Discussion. Workflow targets take text only, and a message with files is refused with a note back to the sender instead of running without them. Replies go back as text.',
        ],
        [
          'What happens to messages while a Bot is paused?',
          'Messages from allowed people are held, and each sender gets one note that the Bot is paused. When the Bot resumes, the held messages arrive oldest first.',
        ],
        [
          'Does Happier keep a copy of our chat messages?',
          'No. Channels is not a message archive; message bodies are dropped once handed off to the Session or Discussion. Only duplicate-detection metadata stays, and delivery records are kept for 30 days.',
        ],
        [
          'What happens if a reply fails or the network drops mid-send?',
          'A failed agent turn posts nothing. If a network error leaves a send uncertain, Happier marks it Outcome unknown so you can Accept as sent or Discard, never guessing and posting duplicates. You can also Retry saved input or send <code>/resume</code> in the thread.',
        ],
        [
          'Where does the bot run, and how do I stop it on one machine?',
          'You choose which machine runs each bot and can transfer it to another machine with review. To stop all channel intake on one machine immediately without restarting the daemon, turn off channel intake for that machine.',
        ],
        [
          'When are Channels available?',
          'Channels are part of Happier 0.3, currently in alpha preview. Join the 0.3 alpha waitlist to get early access and join #0-3-alpha on Discord.',
        ],
      ],
    },
  ],

  close: {
    guide: 'https://docs.happier.dev/extending/channels',
    title: 'Meet your agents in the chats your team already uses',
    text: 'Join the 0.3 alpha for early access to Channels, thread routers, chat alerts, and #0-3-alpha on Discord.',
    gaTitle: 'Meet your agents in the chats your team already uses',
    gaText:
      'Connect Slack, Discord, Telegram, Email, and GitHub to coding agents on your own machines.',
  },
};
