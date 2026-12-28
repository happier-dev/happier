// Agent swarms (/features/agent-swarms): one lead, crews under it, work going down and results coming back up.
// Truth: .project/plans/2026-12-20-goal-directed-work (COORDINATION.md, PLAN.md) and 2026-12-11-presets-and-crews; the default
// depth is the account setting workDepthLimit. The pictures are frames of the approved labs goal-directed-work-1220 (launch,
// progress/agents, team) and presets-crews-final. The goal, the first try and competing attempts belong to Software factory,
// answering a set of questions to Decisions: this page links to them.
// The one page-owned figure is the hero's tree, drawn on the shared .aui kit; its rules live in /features/agent-swarms.css (.sw-).
import { mark as auiMark, spin as auiSpin, icon as auiIcon } from '../engines/aui.js';
import { reduced } from '../engines/runtime.ts';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const FULL = [2880, 1800];
const pic = (id, crop, alt, mcrop, size = FULL) => ({ r11: `agent-swarms/${id}`, size, crop, mcrop, alt });
/** The lead's session and its Agents pane, without the app's sidebar; phones show the pane alone. */
const beside = (id, alt, mcrop = [2024, 84, 760, 1000]) => pic(id, [640, 84, 2160, 1474], alt, mcrop);

/* ── Hero: a release lead, two crews under it, and you on top ───────────────────────────────────────────────────────── */
const AGENTS = {
  lead: { name: 'Release lead', job: 'Ship 0.4 on web and API', mark: 'claude', by: 'Claude Code', on: 'MacBook Pro', say: 'Waiting on 2 crews' },
  web: { name: 'Web lead', job: 'The pricing page', mark: 'claude', by: 'Claude Code', on: 'Mac Studio', say: 'Leading' },
  webBuild: { name: 'Builder', job: 'Builds the page', mark: 'codex', by: 'Codex', on: 'Mac Studio', say: 'Working', tone: 'work' },
  webReview: { name: 'Reviewer', job: 'Checks it on a phone', mark: 'claude', by: 'Claude Code', on: 'Mac Studio', say: 'Next' },
  api: { name: 'API lead', job: 'The billing endpoints', mark: 'codex', by: 'Codex', on: 'devbox', say: 'Passed it up' },
  apiBuild: { name: 'Builder', job: 'Moves billing to v2', mark: 'opencode', by: 'OpenCode', on: 'devbox', say: 'Asked you', tone: 'needs' },
  apiReview: { name: 'Reviewer', job: 'Reads every change', mark: 'claude', by: 'Claude Code', on: 'cloud', say: 'Next' },
};
const sayHTML = ({ say, tone = '' }) => `${tone === 'work' ? auiSpin : tone === 'needs' ? '<i class="sw-dot"></i>' : tone === 'done' ? auiIcon('check', 13) : ''}${esc(say)}`;
const card = (id) => {
  const a = AGENTS[id];
  return `<div class="sw-card" data-sw="${id}"><span class="sw-card__m">${auiMark(a.mark, 17)}</span><span class="sw-card__t"><b>${a.name}</b><span>${a.job}</span><small><span class="sw-by">${a.by} · </span>${a.on}</small></span><em class="sw-say" data-tone="${a.tone || ''}">${sayHTML(a)}</em></div>`;
};
const crew = (name, note, lead, ...kids) => `<li class="sw-crew"><p class="sw-crew__n">${name}<small>${note}</small></p>${card(lead)}<ul class="sw-kids">${kids.map((k) => `<li>${card(k)}</li>`).join('')}</ul></li>`;
const ASK = { from: 'API builder asks', q: 'Keep the old API for 30 days?', a: ['Keep it', 'Remove it now'] };
const DONE = { from: 'Release lead reports', q: '0.4 is ready. Both crews passed.' };
const heroHTML = () => `<div class="aui sw">
    <div class="sw-you" data-sw="you" data-tone="needs" tabindex="-1">
      <p><small data-sw-from>${ASK.from}</small><b data-sw-q aria-live="polite">${ASK.q}</b></p>
      <span class="sw-you__a" data-sw-ask>${ASK.a.map((t, i) => `<button type="button" class="${i ? 'sw-b' : 'sw-b sw-b--on'}" data-sw-a="${i}">${t}</button>`).join('')}</span>
      <span class="sw-you__a" data-sw-end hidden><button type="button" class="sw-b" data-sw-again>Play again</button></span>
    </div>
    ${card('lead')}
    <ul class="sw-crews">${crew('Web crew', 'Made for this release', 'web', 'webBuild', 'webReview')}${crew('API crew', 'Saved, used again', 'api', 'apiBuild', 'apiReview')}</ul>
  </div>`;

/** What happens while your answer waits, then what your answer does. [agent whose words change, words, tone] after a message
 *  has travelled `path` through the tree. Only words, tones and one travelling dot change, so nothing resizes. */
const UP = { webBuild: ['webBuild', 'web'], webReview: ['webReview', 'web'], web: ['web', 'lead'], apiBuild: ['apiBuild', 'api'], apiReview: ['apiReview', 'api'], api: ['api', 'lead'] };
const BEFORE = [
  { path: ['apiBuild', 'api', 'lead', 'you'], tone: 'needs' },
  { path: UP.webBuild, set: [['webBuild', 'Page is up', 'done']] },
  { path: ['web', 'webReview'], set: [['webReview', 'Checking', 'work']] },
  { path: UP.webReview, set: [['webReview', 'Passed', 'done'], ['web', 'Reporting']], wait: 1600 },
  { path: UP.web, set: [['web', 'Done', 'done'], ['lead', 'Waiting on API']] },
];
const AFTER = [
  { path: ['you', 'lead', 'api', 'apiBuild'], set: [['api', 'Leading'], ['apiBuild', 'Working', 'work']] },
  { path: UP.apiBuild, set: [['apiBuild', 'Moved to v2', 'done']], wait: 1500 },
  { path: ['api', 'apiReview'], set: [['apiReview', 'Checking', 'work']] },
  { path: UP.apiReview, set: [['apiReview', 'Passed', 'done']], wait: 1500 },
  { path: UP.api, set: [['api', 'Done', 'done']] },
];
function mountHero(stage) {
  const root = stage.querySelector('.sw');
  if (!root) return;
  const at = (id) => root.querySelector(`[data-sw="${id}"]`);
  const ask = root.querySelector('[data-sw-ask]');
  const end = root.querySelector('[data-sw-end]');
  const from = root.querySelector('[data-sw-from]');
  const q = root.querySelector('[data-sw-q]');
  const narrow = window.matchMedia('(max-width: 720px)');
  let run = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, reduced() ? 0 : ms));
  const say = (id, words, tone = '') => {
    const el = at(id).querySelector('.sw-say');
    el.dataset.tone = tone;
    el.innerHTML = sayHTML({ say: words, tone });
  };
  const reset = () => {
    Object.entries(AGENTS).forEach(([id, a]) => say(id, a.say, a.tone));
    at('you').dataset.tone = 'needs';
    from.textContent = ASK.from;
    q.textContent = ASK.q;
    ask.hidden = false;
    end.hidden = true;
  };
  const crewOf = (id) => (at(id).closest('.sw-crew') || at(id)).getBoundingClientRect();
  /** The points between two cards, along the hairline that joins them. */
  const leg = (a, b) => {
    const o = root.getBoundingClientRect();
    const [A, B] = [at(a).getBoundingClientRect(), at(b).getBoundingClientRect()];
    const up = A.top > B.top;
    const [hi, lo] = up ? [B, A] : [A, B];
    const leadBox = a === 'lead' ? A : b === 'lead' ? B : null;
    const hx = narrow.matches ? hi.left + 19 : hi.left + hi.width / 2;
    const lx = lo.left + (narrow.matches ? 0 : lo.width / 2);
    const turn = narrow.matches ? lo.top + lo.height / 2 : (hi === leadBox ? crewOf(up ? a : b).top : lo.top) - 13;
    const pts = [[hx, hi.bottom], [hx, turn], [lx, turn], [lx, narrow.matches ? turn : lo.top]].map(([x, y]) => [x - o.left, y - o.top]);
    return up ? pts.reverse() : pts;
  };
  const travel = async (path, tone) => {
    if (reduced()) return;
    for (let i = 1; i < path.length; i += 1) {
      const pts = leg(path[i - 1], path[i]);
      const len = pts.map((p, k) => (k ? Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]) : 0));
      const total = len.reduce((n, l) => n + l, 0) || 1;
      let sum = 0;
      const dot = document.createElement('i');
      dot.className = 'sw-go';
      if (tone) dot.dataset.tone = tone;
      root.append(dot);
      const move = dot.animate(
        pts.map(([x, y], k) => ({ transform: `translate(${x}px, ${y}px)`, offset: Math.min(1, (sum += len[k]) / total) })),
        { duration: Math.max(420, total * 3.4), easing: 'ease-in-out', fill: 'both' },
      );
      await move.finished.catch(() => {});
      dot.remove();
    }
  };
  const play = async (beats, me) => {
    for (const b of beats) {
      await sleep(b.wait || 700);
      while (document.hidden && me === run) await new Promise((r) => setTimeout(r, 500));
      if (me !== run) return false;
      await travel(b.path, b.tone);
      if (me !== run) return false;
      (b.set || []).forEach((s) => say(...s));
    }
    return true;
  };
  const settle = (beats) => beats.forEach((b) => (b.set || []).forEach((s) => say(...s)));
  ask.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sw-a]');
    if (!b) return;
    const me = (run += 1);
    settle(BEFORE);
    at('you').dataset.tone = '';
    from.textContent = 'You answered';
    q.textContent = `${ASK.a[+b.dataset.swA]}. Builder carries on.`;
    ask.hidden = true;
    at('you').focus({ preventScroll: true });
    if (!(await play(AFTER, me))) return;
    await sleep(500);
    say('lead', 'Done', 'done');
    await travel(['lead', 'you']);
    if (me !== run) return;
    from.textContent = DONE.from;
    q.textContent = DONE.q;
    end.hidden = false;
  });
  root.querySelector('[data-sw-again]').addEventListener('click', () => {
    reset();
    ask.querySelector('button').focus({ preventScroll: true });
    run += 1;
    if (!reduced()) play(BEFORE, run);
  });
  if (reduced()) return;
  const io = new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      if (!run) play([{ ...BEFORE[0], wait: 1800 }, ...BEFORE.slice(1)], (run += 1));
    },
    { threshold: 0.3 },
  );
  io.observe(root);
}

export default {
  docs: 'https://docs.happier.dev/sessions/orchestrator',

  hero: {
    layout: 'center',
    title: 'One lead. A whole swarm of&nbsp;agents.',
    lede: 'A swarm is a lead agent with crews working under it. Work goes down, answers and results come back up, and you can step in anywhere.',
    stage: heroHTML(),
    mount: mountHero,
    cap: 'One release, two crews, one question for you.',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'spotlights',
      id: 'start',
      label: 'Start from one job',
      items: [
        {
          id: 'swarm-command',
          flip: false,
          eyebrow: 'Start from one job',
          title: 'Type /swarm and get a plan, not a stampede',
          text: 'Describe the job in a session, or open a Task and choose Start. The lead comes back with the goal, how the result gets checked, who goes first, where they run and which accounts pay.',
          points: [
            '<span><b>Nothing runs until you press Start</b>. Change the goal, the checks or the people first, or save the tasks for tomorrow.</span>',
            '<span><b>A small job stays small</b>. One session can do it alone and bring in a crew when the work splits.</span>',
            '<span><b>Already in the middle of it?</b> <a href="/use-cases/orchestration">Make a running session the lead</a> and put your other sessions under it.</span>',
          ],
          link: { href: '/use-cases/plan-to-accepted-work', label: 'Follow one job from plan to accepted work →' },
          pic: pic('slash', [860, 960, 1720, 760], 'Typing / in a session: /goal, /swarm (this session leads, proposes a goal, a pilot and who works, and nothing runs until you start) and /crew.', [870, 1000, 1000, 720]),
        },
      ],
    },

    {
      type: 'tabs',
      id: 'crew-shape',
      eyebrow: 'Give the crew a shape',
      title: 'Crews inside crews, ready to use again',
      lede: 'Say who leads, who works for whom and what each one is for. Then start the whole tree with one press, now and for the next release.',
      railLabel: 'Shape a crew',
      items: [
        {
          id: 'nest',
          label: 'Crews inside crews',
          icon: 'subagents',
          title: 'Give a lead its own leads',
          text: 'The release lead runs a web lead and an API lead. The web lead has its own builder, writer and reviewer. The API lead brings a crew you saved earlier.',
          points: ['Every row has a job and its own agent and model.', 'Change the saved API crew once, and every crew that uses it follows.'],
          pic: pic('crew-tree', [1320, 96, 1530, 1230], 'The Release train crew: Release lead, then Web lead with UI builder, Writer and Reviewer, then API lead leading the saved API crew, and a Writer.', [1330, 280, 1060, 1080], [2880, 2240]),
        },
        {
          id: 'grow',
          label: 'Add while it runs',
          icon: 'agent',
          title: 'Bring someone in halfway through',
          text: 'Start a member that hasn’t been needed yet, or add a new session or subagent under anyone in the crew. Nobody else has to stop.',
          points: ['A session you can open and steer yourself.', 'A subagent for one task: it reports back and finishes.'],
          pic: pic('crew-running', [2014, 84, 760, 1130], 'A running release crew with the add menu open: Writer, Scout and Implementer from the crew, or a new agent conversation.', [2014, 84, 760, 1130], [2880, 2000]),
        },
        {
          id: 'save',
          label: 'Save what worked',
          icon: 'bookmark',
          title: 'Turn a good team into a crew',
          text: 'When a team you put together on the spot does well, save all of it, or just one branch, as a crew. Share it with your Team, or make it the crew behind a Bot.',
          points: ['The jobs, instructions and setup come along.', 'Next time it’s one name in the composer.'],
          pic: pic('crew-save', [1320, 96, 1530, 1230], 'Save this branch as a crew: Web lead will lead it, with UI builder, Page checker, Writer and Scout.', [2088, 760, 728, 386], [2880, 2360]),
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'choose-your-workers',
      label: 'Mix agents, models, accounts, computers and people',
      items: [
        {
          id: 'mix',
          flip: true,
          eyebrow: 'Mix them in one tree',
          title: 'The right agent, model and computer for each job',
          text: 'A Claude Code lead can hand the build to Codex and the browser checks to a third agent on another computer. Open any worker to see who it reports to, where it runs, its branch and its checks.',
          points: [
            '<span><b>Same folder or separate</b>. Let related work share a folder, or give each change its own Git worktree.</span>',
            '<span><b>Your own accounts</b>. Workers use the subscriptions and keys you connected, and you see which one pays.</span>',
          ],
          link: { href: '/features/agents', label: 'See the agents you can put to work →' },
          pic: pic('worker', [2024, 84, 760, 1180], 'Builder, a Claude session in the Checkout crew: working, its task, its two subagents, its owner and manager, its machine devbox and its branch.'),
        },
        {
          id: 'teammate',
          flip: false,
          eyebrow: 'Bring a teammate',
          title: 'Sarah joins with her own crew, or just sends the result',
          text: 'Leave a task open for your team. Sarah takes it with her own session or crew, on her computer and her account, and it shows up in your tree. Before she joins, she sees exactly who can follow and message it.',
          points: [
            '<span><b>It stays hers</b>. Only she answers its questions and approvals, and only she can stop it.</span>',
            '<span><b>Or she keeps it private</b>. Then you get the report and pull request she chose to post, nothing else.</span>',
          ],
          link: { href: '/features/teams', label: 'More on working as a team →' },
          pic: pic('team-preview', [884, 114, 1112, 1254], 'Who will see your session? Alex and the lead can follow and message it. Stopping it, answering its questions, and her keys and files stay with Sarah, and her own plan pays.'),
        },
      ],
    },

    {
      type: 'contrast',
      id: 'up-and-down',
      eyebrow: 'Down the tree, back up the tree',
      title: 'A clear brief goes down. Finished work comes back&nbsp;up.',
      lede: 'Nobody in the swarm has to guess, and you don’t get a ping from every worker.',
      left: {
        label: 'What each worker gets',
        items: ['The goal, and its own part of it', 'Where to work: the computer, the folder and the branch', 'What to check before it says it’s done', 'When to stop and ask'],
      },
      right: {
        label: 'What comes back',
        accent: true,
        items: ['What changed, with the commit or pull request', 'The checks it ran and what they showed', 'Questions it couldn’t settle on its own', 'One report from the lead instead of ten'],
      },
    },

    {
      type: 'spotlights',
      id: 'questions',
      label: 'Who answers a question',
      items: [
        {
          id: 'who-answers',
          flip: true,
          eyebrow: 'When a worker asks',
          title: 'Small questions stop at the lead. Big ones climb to&nbsp;you.',
          text: 'Let a lead answer routine questions from its brief. What it can’t settle goes to the lead above it, and then to you. Answer from your phone, and the worker that asked carries on.',
          points: [
            '<span><b>Lasting decisions are yours</b>. They come to you whatever the lead may answer.</span>',
            '<span><b>Approvals keep your rules at every level</b>. “Done” in a report never approves anything.</span>',
            '<span><b>Nobody waits for a lead that’s gone</b>. If its computer drops off, the question comes to you.</span>',
          ],
          link: { href: '/features/decisions', label: 'Answer several at once in the Decisions inbox →' },
          pic: pic('phone-list', [16, 560, 748, 960], 'Agents on a phone: the lead waits for QA and the Invoices team, and QA’s question, Should CHF refunds round the same way?, was passed up by the lead, with Answer.', [16, 560, 748, 960], [780, 1688]),
        },
      ],
    },

    {
      type: 'walk',
      id: 'follow-and-stop',
      eyebrow: 'Follow it, step in',
      title: 'See everyone. Stop one branch without stopping the&nbsp;rest.',
      lede: 'One checkout job grew into twelve agents, with an invoices crew inside it. Here is how you keep hold of it.',
      beats: [
        {
          station: 'Everyone',
          icon: 'team',
          title: 'The whole tree beside the conversation',
          text: 'Who is working, who finished and who needs you, each under its lead. Show only what needs you, and answer right on the row.',
          pic: beside('list', 'The lead’s session beside Agents: twelve agents in one tree, two that need you, QA’s question with Answer, and the Invoices team folded under its own lead.', [2024, 372, 760, 850]),
        },
        {
          station: 'Map',
          icon: 'workflow',
          title: 'The same crew as a map',
          text: 'Each agent sits under the one it reports to. What waits for you is amber, what failed is red, and finished work folds away.',
          pic: beside('map', 'The crew as a map: the lead on top, Builder, QA, which needs you, and Invoices lead with its own workers below.', [664, 84, 1214, 1180]),
        },
        {
          station: 'Messages',
          icon: 'chat',
          title: 'Who talked to whom',
          text: 'Turn on recent messages to see reports going up and questions passing between workers. Open one to read it where it was said.',
          pic: beside('messages', 'Recent messages on the map: lines between the agents, and a list with Builder reporting 212 passing cart tests to Invoices lead.', [1504, 288, 506, 850]),
        },
        {
          station: 'Steer',
          icon: 'pointer',
          title: 'Open any worker and talk to it',
          text: 'Read along in its own conversation, send a correction, or take the task over yourself.',
          pic: beside('worker', 'Builder opened from the tree, with Open session and Message, its task, its own subagents, and where it runs.'),
        },
        {
          station: 'Hold or stop',
          icon: 'lock',
          title: 'Hold what’s next, or stop one branch',
          text: 'Hold a task and nothing new starts on it until you say so. Stop one agent and what runs under it, and the rest of the crew keeps going. Its conversation and branch stay, ready to continue.',
          pic: beside('stop', 'Stop Builder? Explore stops with it, its conversation and branch stay, and the rest of the crew keeps working.'),
        },
      ],
    },

    {
      type: 'benefits',
      id: 'prove-and-widen',
      eyebrow: 'Before you go wide',
      title: 'Try one first, then let the swarm loose',
      items: [
        { icon: 'agent', href: '/features/software-factory#goal', title: 'One worker goes first', text: 'Say what the first try has to show. If it holds, the lead starts the rest of what you agreed. If it doesn’t, it stops and tells you.' },
        { icon: 'target', href: '/features/software-factory#attempts', title: 'Let attempts compete', text: 'Give three ideas a worker each, measure them the same way and keep the best one that passes.' },
        { icon: 'review', href: '/features/reviews', title: 'A different agent checks', text: 'The reviewer never wrote the code. It reads the exact change and leaves its findings beside the result.' },
      ],
    },

    {
      type: 'spotlights',
      id: 'peers',
      label: 'Ask another session',
      items: [
        {
          id: 'ask-a-peer',
          flip: false,
          eyebrow: 'No lead needed',
          title: 'Two sessions, one project? Let them ask each other',
          text: 'Not everything needs a crew. Ask the session that just changed the refunds code about an odd case, and get its answer back in your own conversation, even if you’ve moved on by then.',
          points: [
            '<span><b>Agents can do it too</b>. One asks, keeps working and picks up the reply when it lands.</span>',
            '<span><b>Asking changes nothing else</b>. The other session keeps its own work and its own boss.</span>',
          ],
          link: { href: '/features/sessions', label: 'More on sessions →' },
          pic: pic('ask-peer', [2024, 84, 760, 860], 'Ask Settings sheets on phone, a session outside the crew: Are you changing any rounding in checkout? The answer comes back here.'),
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about agent swarms',
      items: [
        ['What’s the difference between a swarm, a crew and a subagent?', 'A swarm is agents working together on one job, right now. A crew is the team behind it, saved so you can start it again: who leads, who works for whom, and how each one is set up. A subagent takes one task from a session, reports back and finishes.'],
        ['How deep can the tree go?', 'By default, there is no limit on how far agents can hand work down. Set or clear a limit in Settings, under Subagents. With a limit set, an agent that would go deeper is refused, and you see it in the tree.'],
        ['Can workers use different agents, models and accounts?', 'Yes. Each one can have its own agent, model, account and computer, so a Claude Code lead can hand the build to Codex on another machine. <a href="/features/agents">See which agents work with Happier</a>.'],
        ['Who answers when a worker has a question?', 'Its lead, for the routine questions you let it answer. Anything it can’t settle goes up to the next lead and then to you. Lasting decisions always come to you, and tool approvals follow <a href="/features/actions">your approval settings</a>.'],
        ['Can I stop one branch and keep the rest running?', 'Yes. Stop names what will stop before you confirm, and shows which agents have confirmed it. You can also hold new work and let the current work finish. A teammate’s session is theirs to stop, so there you ask.'],
        ['How is this different from my agent’s own subagents?', 'Your agent’s own subagents live inside its conversation, use its account and keep working as they always did; Happier shows them in the same tree. A Happier crew can also mix agents, accounts, computers and people, and you can open and steer each session yourself.'],
        ['How do I keep an eye on what a swarm uses?', 'The lead’s view shows what its workers have used. Set an amount at which Happier tells you, asks before the next start, or holds new work. Work that is already running can go past it. <a href="/features/usage-limits">More on usage and limits</a>.'],
      ],
    },
  ],

  close: {
    title: 'Give the next big job a lead',
    text: 'Join the 0.3 Alpha and run your first swarm on your own computers and accounts.',
  },
};
