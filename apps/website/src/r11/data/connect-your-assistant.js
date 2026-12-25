// Connect your assistant (/features/connect-your-assistant): any app that speaks MCP can see and steer your sessions.
// Truth: .project/plans/2026-12-12-mcp-assistant-connect/PLAN.md and apps/docs/content/docs/extending/happier-as-mcp-server.mdx
// (Connect an assistant, Events, Choose what an assistant can do, Encrypted Accounts). The pictures are frames of the approved
// lab mcp-connect-1212. The assistants come from engines/works-with.js. Tools your own agents use belong to Plugins & MCP, the
// CLI and SDK to CLI, API & SDK, and one connection from start to finish to the use case: this page links to them.
// Page-owned figures (the hero's exchange and the two-directions line) are drawn on the shared .aui kit; their rules live in
// /features/connect-your-assistant.css (.ca-).
import { mark as auiMark, spin as auiSpin, icon as auiIcon, head, you, say, group, row, btn, notice, event, tools } from '../engines/aui.js';
import { reduced } from '../engines/runtime.ts';
import { ANY_ASSISTANT, ASSISTANTS } from '../engines/works-with.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
/** A capture of the app. `phone` = [its frame from the lab's phone layout, that frame's size at 3x], shown on phones at reading size. */
const cap = (id, size, crop, alt, phone) => ({
  r11: `cli-sdk/${id}`,
  size,
  crop,
  alt,
  ...(phone && { narrow: { r11: `cli-sdk/connect-phone-${phone[0]}`, size: phone[1], crop: [0, 0, ...phone[1]], mcrop: [0, 0, ...phone[1]], density: 3, alt } }),
});

/* ── Hero: the same question from any assistant, one answer, and the session that carries on ─────────────────────────── */
const WHO = [...ASSISTANTS, ANY_ASSISTANT];
const ASKED = { needs: 'Keep the old CSV format?', work: 'Adding the new format', done: '14 tests pass' };
const SESSIONS = [
  ['Import speed-up', ASKED.needs, 'needs', 'Needs you'],
  ['Checkout redesign', 'devbox', 'work', 'Working'],
  ['Release notes', 'MacBook Pro', 'work', 'Working'],
  ['Login tests', 'Cloud computer', 'done', 'Done'],
];
const stateHTML = (tone, words) => `${tone === 'work' ? auiSpin : tone === 'needs' ? '<i class="ca-dot"></i>' : auiIcon('check', 13)}${words}`;
const sessionHTML = ([title, sub, tone, words], i) =>
  `<li class="ca-s"${i ? '' : ' data-ca-row'}><span><b>${title}</b><small${i ? '' : ' data-ca-sub'}>${sub}</small></span><em data-tone="${tone}"${i ? '' : ' data-ca-state'}>${stateHTML(tone, words)}</em></li>`;
const LOGO = '<span class="ca-logo" aria-hidden="true"></span>';
const heroHTML = () => `<div class="aui ca">
    <div class="ca-who" role="group" aria-label="Ask from">${WHO.map(
      (a, i) => `<button type="button" aria-pressed="${!i}" data-ca-who="${i}" aria-label="${esc(a.name)}">${auiMark(a.mark, 20)}<span>${esc(a.name)}</span></button>`,
    ).join('')}</div>
    <div class="ca-two">
      <div class="ca-chat">
        <p class="ca-h"><span data-ca-mark>${auiMark(WHO[0].mark, 18)}</span><b data-ca-name>${WHO[0].name}</b><small>Connected to Happier</small></p>
        ${you('What is blocked?')}
        ${say('One session is waiting for you. <b>Import speed-up</b> asks: keep the old CSV format?')}
        <div class="ca-turn">
          <button type="button" class="ca-ask" data-ca-ask aria-label="Send “Keep it”"><span>Keep it</span><i>${auiIcon('arrowUp', 16)}</i></button>
          <div class="ca-after" aria-live="polite">${you('Keep it')}<p class="aui-say" data-ca-reply>Sent. It’s working again.</p></div>
        </div>
      </div>
      <div class="ca-wire" data-ca-wire aria-hidden="true"></div>
      <div class="ca-home">
        <p class="ca-h">${LOGO}<b>Happier</b><small>Your sessions</small></p>
        <ul>${SESSIONS.map(sessionHTML).join('')}</ul>
      </div>
    </div>
  </div>`;

/** Answering sends one dot across to Happier, the session moves on, and its result comes back. Before anyone touches it, the
 *  chat goes once through every assistant: the name changes, the conversation doesn't. Every state keeps its size. */
function mountHero(stage) {
  const root = stage.querySelector('.ca');
  if (!root) return;
  const at = (k) => root.querySelector(`[data-ca-${k}]`);
  const chips = [...root.querySelectorAll('[data-ca-who]')];
  let run = 0;
  let tour = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, reduced() ? 0 : ms));
  const session = (tone, words, sub) => {
    at('state').dataset.tone = tone;
    at('state').innerHTML = stateHTML(tone, words);
    at('sub').textContent = sub;
  };
  const pick = (i) => {
    chips.forEach((c, k) => c.setAttribute('aria-pressed', String(k === i)));
    at('mark').innerHTML = auiMark(WHO[i].mark, 18);
    at('name').textContent = WHO[i].name;
  };
  const reset = () => {
    run += 1;
    root.removeAttribute('data-sent');
    session('needs', 'Needs you', ASKED.needs);
  };
  const cross = async (back) => {
    const wire = at('wire');
    if (reduced() || !wire.offsetWidth) return;
    const dot = document.createElement('i');
    wire.append(dot);
    const ends = [{ transform: 'translateX(0)' }, { transform: `translateX(${wire.offsetWidth - 8}px)` }];
    await dot.animate(back ? ends.reverse() : ends, { duration: 520, easing: 'ease-in-out', fill: 'both' }).finished.catch(() => {});
    dot.remove();
  };
  const endTour = () => {
    clearInterval(tour);
    tour = -1;
  };
  root.querySelector('.ca-who').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ca-who]');
    if (!b) return;
    endTour();
    reset();
    pick(+b.dataset.caWho);
  });
  at('ask').addEventListener('click', async () => {
    endTour();
    const me = (run += 1);
    at('reply').textContent = 'Sent. It’s working again.';
    root.dataset.sent = '';
    await cross();
    if (me !== run) return;
    session('work', 'Working', ASKED.work);
    await sleep(2600);
    if (me !== run) return;
    session('done', 'Done', ASKED.done);
    await cross(true);
    if (me !== run) return;
    at('reply').textContent = 'Import speed-up is done. 14 tests pass.';
  });
  ['pointerenter', 'focusin'].forEach((t) => root.addEventListener(t, endTour, { once: true }));
  if (reduced()) return;
  const io = new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      if (tour) return;
      let i = 0;
      tour = setInterval(() => {
        i += 1;
        pick(i % WHO.length);
        if (i === WHO.length) endTour();
      }, 1900);
    },
    { threshold: 0.4 },
  );
  io.observe(root);
}

/* ── Chats in the assistants, each a different one ───────────────────────────────────────────────────────────────────── */
const chat = (alt, inner, w = 480) => ({ w, ar: 1.2, html: `<div class="aui ca-pic" role="img" aria-label="${esc(alt)}"><div class="aui-body">${inner}</div></div>` });

const SEE = chat(
  'A Claude chat: asked what the sessions are working on, it lists two that are working and one that needs a decision.',
  `${head({ mark: 'm:claude', title: 'Claude', sub: 'Connected to Happier', more: false })}
  ${you('What are my Happier sessions working on?')}
  ${say('Two are working and one needs you.')}
  ${group({
    rows: [
      row({ title: 'Checkout redesign', sub: 'devbox', meta: 'Working' }),
      row({ title: 'Release notes', sub: 'MacBook Pro', meta: 'Working' }),
      row({ title: 'Import speed-up', sub: 'Asks: keep the old CSV format?', meta: 'Needs you' }),
    ],
  })}`,
);
const START = chat(
  'A Grok Bot chat: asked to have Codex fix a flaky login test on devbox, it starts the session and says it will report back.',
  `${head({ mark: 'm:grok', title: 'Grok Bot', sub: 'Connected to Happier', more: false })}
  ${you('Have Codex fix the flaky login test on devbox. Open a pull request when it passes.')}
  ${say('Started. I’ll tell you when the pull request is up.')}
  ${group({ rows: [row({ g: 'm:codex', title: 'Fix the flaky login test', sub: 'Codex · devbox · new branch', meta: 'Working' })] })}`,
);
const FOLLOW = chat(
  'A ChatGPT chat: asked how the nightly run went, it answers with the result and offers the next step.',
  `${head({ mark: 'm:openai', title: 'ChatGPT', sub: 'Connected to Happier', more: false })}
  ${you('How did last night’s dependency run go?')}
  ${say('It updated 9 packages and all 412 tests pass. One upgrade needs a code change, so it left that one out.')}
  ${you('Start a session for that one.')}
  ${say('Done. It’s working on your Mac Studio.')}`,
);
const REACH = chat(
  'A Cursor chat: while working on the web app, its agent asks the session that owns the API which field to use, and gets the answer.',
  `${head({ mark: 'm:cursor', title: 'Cursor', sub: 'web app · connected to Happier', more: false })}
  ${you('Use whatever the API session named the new price field.')}
  ${tools([{ g: 'chat', name: 'Asked Billing API', detail: 'Which field holds the price?' }], { status: '' })}
  ${say('It’s <code>unit_price</code>, in cents. I’ve updated the checkout page to match.')}`,
);

const EVENTS = chat(
  'A Grok Bot chat gets three messages from Happier: a session needs you, a session finished, and a workflow run finished.',
  `${head({ mark: 'm:grok', title: 'Grok Bot', sub: 'Connected to Happier', more: false })}
  <div class="ca-ev">
    ${event({ g: 'bell', text: 'Import speed-up needs you', detail: 'Keep the old CSV format? · 09:12' })}
    ${event({ text: 'Fix the flaky login test finished', detail: 'Pull request #318 is ready · 09:40' })}
    ${event({ g: 'workflow', text: 'Nightly dependency run finished', detail: '9 updated, 412 tests pass · 10:05' })}
  </div>
  ${you('Keep it, and merge #318.')}
  ${notice({ tone: 'needs', title: 'Merging asks you first', text: 'It’s waiting in Happier.', acts: `${btn('Deny')}${btn('Allow once', 'primary')}` })}`,
);

/* ── Two directions, one line ────────────────────────────────────────────────────────────────────────────────────────── */
const TOOLS = [['github', 'GitHub'], ['linear', 'Linear'], ['sentry', 'Sentry'], ['posthog', 'PostHog'], ['mcp', 'Any MCP server']];
const marksHTML = (list) => `<ul>${list.map(([m, name]) => `<li>${auiMark(m, 20)}<span>${esc(name)}</span></li>`).join('')}</ul>`;
const DIRECTIONS = `<div class="ca-dir" data-quiet>
    <div class="ca-dir__side"><h3>Assistants come in</h3><p>They ask about your sessions, start work and send answers.</p>${marksHTML(WHO.map((a) => [a.mark, a.name]))}</div>
    <i class="ca-dir__go" aria-hidden="true">${auiIcon('chevR', 18)}</i>
    <div class="ca-dir__mid">${LOGO}<b>Happier</b><span>Your sessions, on your computers</span></div>
    <i class="ca-dir__go" aria-hidden="true">${auiIcon('chevR', 18)}</i>
    <div class="ca-dir__side"><h3>Your agents reach out</h3><p>They use the tools you add once and share with every session.</p>${marksHTML(TOOLS)}<a class="ed-quiet" href="/features/plugins">Add tools for your agents →</a></div>
  </div>`;

export default {
  docs: 'https://docs.happier.dev/extending/happier-as-mcp-server',

  hero: {
    layout: 'center',
    title: 'Your assistant, now running your&nbsp;agents.',
    lede: 'ChatGPT, Claude, Grok Bot, Cursor or anything else that speaks MCP can see your sessions, start work and pass on your answers. You choose how much.',
    stage: heroHTML(),
    mount: mountHero,
    cap: 'One question, any assistant, the same sessions.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'tabs',
      id: 'ask',
      eyebrow: 'Ask from where you already are',
      title: 'Talk to your agents without switching&nbsp;apps',
      lede: 'You’re already chatting with an assistant all day. Now it knows what your coding agents are doing, on every computer.',
      railLabel: 'What to ask',
      items: [
        {
          id: 'see',
          label: 'See what’s going on',
          icon: 'inbox',
          title: 'Ask what needs you',
          text: 'It looks through your sessions and tells you which are working, which are done and which one is stuck on a question.',
          points: ['Answer right there, and the session carries on.', 'Or open the link and pick it up in Happier.'],
          pic: SEE,
        },
        {
          id: 'start',
          label: 'Start work',
          icon: 'rocket',
          title: 'Hand a job to the right agent',
          text: 'Say what you want done, which agent should do it and on which computer. The session shows up in Happier like any other.',
          points: ['Any coding agent you use with Happier.', 'It keeps running after you close the chat.'],
          pic: START,
        },
        {
          id: 'follow',
          label: 'Follow up',
          icon: 'chat',
          title: 'Get the result, then keep going',
          text: 'Ask how last night’s run went, what changed in a branch or why a check failed. The next step is one more sentence.',
          points: ['It reads the answer, not just the status.', 'Workflows and Bots work the same way.'],
          pic: FOLLOW,
        },
        {
          id: 'reach',
          label: 'Ask another session',
          icon: 'subagents',
          title: 'Let your editor’s agent ask around',
          text: 'The agent in your editor can put a question to a session on another computer, wait for the reply and use it.',
          points: ['No copy and paste between windows.', 'The other session keeps its own work.'],
          pic: REACH,
        },
      ],
    },

    {
      type: 'walk',
      id: 'connect',
      eyebrow: 'Connect in three steps',
      title: 'An address, a sign-in, a choice',
      lede: 'This is Claude. Every other app that adds an MCP server follows the same three steps.',
      beats: [
        {
          station: 'Address',
          icon: 'homes',
          title: 'Give your assistant the address',
          text: 'Open API tokens in Happier and choose Connect an assistant. Copy the address, or follow the steps written for Claude, ChatGPT, Grok Bot, Cursor, Codex CLI or Claude Code.',
          pic: cap('connect-c-claude', [2880, 1800], [1400, 110, 1430, 1044], 'Connect an assistant in Happier: the address to copy, and Claude’s steps: open Claude, add and connect, then try it.', ['address', [972, 990]]),
        },
        {
          station: 'Sign in',
          icon: 'lock',
          title: 'Sign in and check who’s asking',
          text: 'Your browser opens Happier. You see your account, your Home and the app that wants in. There’s no key to copy or store.',
          pic: cap('connect-a-read', [2880, 2080], [880, 168, 1120, 570], 'Connect Claude? Mira Kovač, Happier Cloud and Claude side by side, with where the app returns to. Approve only if you just started this in Claude.', ['sign-in', [996, 912]]),
        },
        {
          station: 'Access',
          icon: 'check',
          title: 'Choose what it may do',
          text: 'Read only is selected when the sheet opens. Pick more if you want more, then connect. You can change it any time.',
          pic: cap('connect-a-read', [2880, 2080], [880, 744, 1120, 590], 'The access choices: Read only, selected, Full access and Limited, and Approve permission requests, off.', ['access', [990, 804]]),
          link: { href: '/use-cases/connect-your-assistant', label: 'Follow one connection from start to finish' },
        },
      ],
    },

    {
      type: 'contrast',
      id: 'access',
      eyebrow: 'You choose what it may do',
      title: 'Look, do a few things, or do it&nbsp;all',
      lede: 'Whatever you pick, an action you set to ask first still asks you, and one you turned off stays off.',
      columns: [
        { label: 'Read only', items: ['Looks up sessions, runs and results', 'Changes nothing', 'Never gets your files, clipboard, downloads or screen', 'You answer permission requests'] },
        { label: 'Limited', items: ['Only the actions you pick', 'Only the sessions and computers you pick', 'Only the models you pick', 'You answer permission requests, unless you allow it to'] },
        { label: 'Full access', items: ['Starts, steers and stops work as you can', 'Works across all your sessions', 'Stays within your account’s own rules', 'Can answer permission requests, unless you turn that off'] },
      ],
    },

    {
      type: 'spotlights',
      id: 'keep-control',
      label: 'It tells you, and you decide',
      items: [
        {
          id: 'events',
          flip: false,
          eyebrow: 'It tells you when something needs you',
          title: 'Three moments worth a message',
          text: 'Your assistant can hear from Happier instead of checking every few minutes. Each message says what happened and links to the right place.',
          points: [
            '<span><b>A session needs you</b>, with its question or the approval it wants.</span>',
            '<span><b>A session finished</b>, failed or was stopped, with the agent’s last message.</span>',
            '<span><b>A workflow run finished</b>, with its result.</span>',
          ],
          link: { href: '/features/decisions', label: 'Answer them all in the Decisions inbox →' },
          pic: EVENTS,
        },
        {
          id: 'own-agents',
          flip: true,
          eyebrow: 'Your own agents and scripts too',
          title: 'It doesn’t have to be a chat app',
          text: 'Another coding agent, a bot you wrote or a nightly automation connects to the same address and gets the same choice of access.',
          points: [
            '<span><b>In a terminal</b>, two commands add Happier to Codex CLI or Claude Code.</span>',
            '<span><b>In a script</b>, use a token with its own access and end date.</span>',
            '<span><b>On the same computer</b>, <code>happier mcp serve</code> needs no address at all.</span>',
          ],
          link: { href: '/features/cli-sdk', label: 'See the CLI, API and SDK →' },
          pic: {
            code: {
              title: 'Terminal',
              copy: 'codex mcp add happier --url https://home.example.com/mcp\ncodex mcp login happier',
              html: `<span class="c-dim"># Codex CLI</span>
codex mcp add happier \\
  --url https://home.example.com/mcp
codex mcp login happier

<span class="c-dim"># Claude Code</span>
claude mcp add --transport http happier \\
  https://home.example.com/mcp
claude mcp login happier

<span class="c-dim"># Your own script, with a token</span>
Authorization: Bearer <span class="c-sun">$HAPPIER_TOKEN</span>`,
            },
          },
        },
      ],
    },

    {
      type: 'custom',
      id: 'two-directions',
      eyebrow: 'Two directions',
      title: 'Into Happier, and out from it',
      lede: 'MCP works both ways here. This page is about the assistants that come in. The tools your agents use go out the other side.',
      html: DIRECTIONS,
    },

    {
      type: 'spotlights',
      id: 'manage',
      label: 'See and remove access',
      items: [
        {
          id: 'connections',
          flip: false,
          eyebrow: 'See and remove access',
          title: 'Every connection has a page, and an off switch',
          text: 'See what each assistant can do, when it was last used and who signed it in. Change its access without connecting again, or remove it.',
          points: [
            '<span><b>Removed means removed</b>. Its very next request is refused.</span>',
            '<span><b>Unused connections end</b> by themselves after 30 days.</span>',
            '<span><b>Encrypted content stays locked</b> until you turn it on for that one assistant.</span>',
          ],
          link: { href: '/security', label: 'How your content is protected →' },
          pic: cap('connect-m-encrypted', [2880, 2198], [1380, 120, 1430, 950], 'Claude’s page in Happier: read-only actions on every session, you answer permission requests, and Allow encrypted content.', ['manage', [972, 942]]),
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about connecting an assistant',
      items: [
        ['Which assistants work?', 'Any app or agent that can add an MCP server by its address. Happier has written steps for ChatGPT, Claude, Grok Bot, Cursor, Codex CLI and Claude Code. For everything else, paste the address and sign in, or use a token. <a href="/integrations#assistants">See everything Happier works with</a>.'],
        ['Does my Home need a public address?', 'Only for assistants that run in the cloud. ChatGPT, Claude and Grok Bot call your Home from their own servers, so they need a public HTTPS address. Happier Cloud has one. Codex CLI, Claude Code and other apps on your computer only need to reach your Home from there.'],
        ['What can it read on an encrypted account?', 'Nothing encrypted until you turn on Allow encrypted content for it. Then one of your own computers has to be online to open the content, and requests and answers pass through your Home in readable form on their way to the assistant. Happier doesn’t store or log them there. Files and command output are covered by the access you choose, not by this switch.'],
        ['Can it approve things for me?', 'With Full access it can answer permission requests in your sessions, unless you turn that off when you connect. With Read only and Limited they wait for you until you allow it. What the assistant itself asks to do still follows <a href="/features/actions">your approval settings</a>.'],
        ['Do I have to teach it how Happier works?', 'No. Your Home gives it a short Skill that explains how to find the right session, send a message, wait for the result and tell you when something needs you. Apps that don’t use Skills work with the tools directly.'],
        ['Will every assistant message me when something happens?', 'Happier offers the messages to all of them. Whether one shows them depends on the app, since it has to support MCP events. Notifications from Happier itself always work.'],
        ['How do I remove an assistant?', 'Open API tokens in Happier, choose the connection and revoke it. It’s refused from its next request. Connecting again starts fresh.'],
        ['Do I need a paid plan?', 'No. It works on the free plan and on a Home you host yourself. Your assistant may need its own plan to add an MCP server. <a href="/plans">Compare plans</a>.'],
      ],
    },
  ],

  close: {
    title: 'Give your assistant the keys you choose',
    text: 'Join the 0.3 Alpha, connect the assistant you already use and ask it what’s blocked.',
  },
};
