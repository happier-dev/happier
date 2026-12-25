// Decisions inbox (/features/decisions): come back to several working agents, see what each open question holds up, compare,
// get a second opinion, answer several at once, and see what moved. The pictures and the demo's names follow the approved
// walkthrough (.happier/design-lab/goal-directed-work-1220/decisions): one Checkout redesign crew on a Monday morning.
// The one page-owned figure is #answer (three questions, one Send, what each session did), drawn on the shared .aui kit;
// its few layout rules live in /features/decisions.css (.di-set).
import { mark as auiMark, spin as auiSpin, icon as auiIcon } from '../engines/aui.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const FULL = [2880, 1800];
/** The Inbox beside the open question, without the app's sidebar. */
const beside = (id, h, alt, mcrop) => ({ r11: `decisions/${id}`, size: FULL, crop: [644, 84, 2226, h - 34], mcrop, alt });
/** The open question alone. */
const DETAIL_W = 1354;

/* ── #answer: three sessions stopped to ask. Pick an answer for each, send once, watch each one start again. ────────── */
const ASKS = [
  {
    who: 'Builder 2', mark: 'claude', holds: 'Holds the cart migration', q: 'What happens to a saved cart when someone signs out on a shared device?',
    a: ['Clear it', 'Keep it for 7 days'], pick: 0, after: 'Finishing a step first', slow: true,
  },
  { who: 'Designer', mark: 'claude', holds: 'Holds the payment form', q: 'Stripe’s gift card field, or our own?', a: ['Stripe’s field', 'Our own'], pick: 0 },
  { who: 'QA 3', mark: 'codex', holds: 'Went ahead, 6 checks rest on it', q: 'Which currency should gift card balances show in?', a: ['The cart’s', 'The card’s own'], pick: 0 },
];
const answerHTML = () => `<div class="di-set aui aui--sheet" data-di="ask">
    <div class="di-set__qs">${ASKS.map(
      (x, i) => `<fieldset class="di-q" data-q="${i}">
        <legend><span class="di-q__who">${auiMark(x.mark, 15)}<b>${esc(x.who)}</b><small>${esc(x.holds)}</small></span><span class="di-q__q">${esc(x.q)}</span></legend>
        <div class="di-q__as">${x.a
          .map(
            (a, k) =>
              `<label><input type="radio" name="di-${i}" value="${k}"><span>${esc(a)}${k === x.pick ? '<small>Suggested</small>' : ''}</span></label>`,
          )
          .join('')}</div>
      </fieldset>`,
    ).join('')}</div>
    <div class="di-set__out">
      <p class="di-set__h"><b data-di-title>Check your answers</b><small>Each answer goes only to the session that asked.</small></p>
      <ul>${ASKS.map((x, i) => `<li data-r="${i}"><span>${auiMark(x.mark, 15)}<b>${esc(x.who)}</b></span><em data-di-a>No answer yet</em><small data-di-s>Not ready</small></li>`).join('')}</ul>
      <p class="di-set__foot"><button type="button" class="btn btn--solid" data-di-send disabled>Send answers</button><button type="button" class="di-set__again" data-di-again hidden>Start over</button><span aria-live="polite" data-di-say>0 of 3 ready</span></p>
    </div>
  </div>`;
function mountAnswer(sec) {
  const root = sec.querySelector('.di-set');
  if (!root) return;
  const send = root.querySelector('[data-di-send]');
  const again = root.querySelector('[data-di-again]');
  const say = root.querySelector('[data-di-say]');
  const title = root.querySelector('[data-di-title]');
  const inputs = [...root.querySelectorAll('input')];
  const rows = ASKS.map((_, i) => root.querySelector(`[data-r="${i}"]`));
  const picked = (i) => root.querySelector(`input[name="di-${i}"]:checked`);
  let timers = [];
  const draw = () => {
    const ready = ASKS.filter((x, i) => {
      const c = picked(i);
      rows[i].dataset.on = c ? 'ready' : '';
      rows[i].querySelector('[data-di-a]').textContent = c ? x.a[+c.value] : 'No answer yet';
      rows[i].querySelector('[data-di-s]').textContent = c ? 'Ready' : 'Not ready';
      return c;
    });
    const n = ready.length;
    send.disabled = !n;
    send.textContent = n === 0 ? 'Send answers' : n === 1 ? `Send to ${ready[0].who}` : `Send ${n} answers`;
    say.textContent = `${n} of ${ASKS.length} ready`;
  };
  const working = (i) => {
    rows[i].dataset.on = 'work';
    rows[i].querySelector('[data-di-s]').innerHTML = `${auiSpin}Working again`;
  };
  root.addEventListener('change', draw);
  send.addEventListener('click', () => {
    const on = ASKS.map((_, i) => i).filter((i) => picked(i));
    inputs.forEach((x) => (x.disabled = true));
    title.textContent = 'What your answers did';
    send.hidden = true;
    again.hidden = false;
    again.focus({ preventScroll: true });
    say.textContent = on.length === ASKS.length ? 'All three sent' : `${on.length} sent. The rest still wait in your Inbox.`;
    on.forEach((i) => {
      rows[i].dataset.on = 'sent';
      rows[i].querySelector('[data-di-s]').innerHTML = `${auiIcon('check', 13)}${ASKS[i].slow ? ASKS[i].after : 'Delivered'}`;
      timers.push(setTimeout(() => working(i), ASKS[i].slow ? 2600 : 900 + i * 300));
    });
  });
  again.addEventListener('click', () => {
    timers.forEach(clearTimeout);
    timers = [];
    inputs.forEach((x) => {
      x.disabled = false;
      x.checked = false;
    });
    title.textContent = 'Check your answers';
    send.hidden = false;
    again.hidden = true;
    draw();
    inputs[0].focus({ preventScroll: true });
  });
  draw();
}

export default {
  docs: 'https://docs.happier.dev',

  hero: {
    layout: 'center',
    title: 'See what’s blocking your agents',
    lede: 'Come back to twenty working agents and see who stopped, what each question holds up and what the agent suggests. Answer one, or all of them in one go.',
    desk: beside(
      'went-ahead',
      1060,
      'The Inbox on a Monday morning: two sessions waiting for an answer and one that went ahead. The open question shows the suggested answer, what rests on it, and Keep it.',
      [644, 84, 872, 760],
    ),
    cap: 'Who stopped to ask, who went ahead on a suggestion, and the question itself beside them.',
    disc: '0.5,0.12,1.1',
  },

  sections: [
    {
      type: 'walk',
      id: 'how-it-works',
      eyebrow: 'Monday morning, twenty agents',
      title: 'From “what happened?” to everyone working again',
      lede: 'One crew rebuilt a checkout over the weekend. This is the first quarter of an hour of your week.',
      beats: [
        {
          station: 'See what waits',
          icon: 'inbox',
          title: 'Start with the answer that frees the most work',
          text: 'Questions, approvals and stuck work share one list, sorted by what they hold up. When one computer drops off, that is one row with six agents behind it, not six alarms.',
          pic: beside('devbox', 1310, 'Needs you: devbox is offline and holds six agents, two sessions wait for an answer and one went ahead. The open row lists which agents were working and which were not affected.', [1516, 84, 1354, 1060]),
        },
        {
          station: 'Check what went ahead',
          icon: 'check',
          title: 'An agent that didn’t stop still tells you',
          text: 'Some questions don’t have to block. The agent takes its suggested answer, keeps working and says what rests on it. Keep it and nothing reruns, or change it and the affected checks run again.',
          pic: beside('went-ahead', 1060, 'QA 3 went ahead with the cart’s currency at 08:20 and kept working; six checks rest on it. Keep it, or choose another answer.', [1516, 100, 1354, 960]),
        },
        {
          station: 'Get advice',
          icon: 'chat',
          title: 'Not sure? Ask for a second opinion',
          text: 'Help me decide gives your question and the evidence you choose to a reviewer you pick. It comes back with a few directions and what each one costs. Your half-written answer stays where it was, and nothing is sent.',
          pic: beside('advice', 1185, 'Help me decide beside the question: your draft is kept, and two directions show the answer each would give to all three questions.', [1950, 90, 900, 720]),
        },
        {
          station: 'Answer',
          icon: 'pointer',
          title: 'One direction, three answers you can still change',
          text: 'Pick a direction, or type or say your own, and each answer is filled in for you. Every one is marked with where it came from and stays editable. Your earlier draft is one press away.',
          pic: { r11: 'decisions/direction', size: FULL, crop: [1516, 490, DETAIL_W, 1230], mcrop: [1530, 490, 1100, 860], alt: 'Three answers filled in from “Let the shopper choose”, each marked with its origin, 3 of 3 answered, and Submit answer.' },
        },
        {
          station: 'See what moved',
          icon: 'pulse',
          title: 'Delivered is not the same as working again',
          text: 'For each session you see when your answer arrived and when it picked the work up. If one is still finishing a step, or never started again, the row says so.',
          pic: beside('updates-end', 930, 'What your answers did: six sessions with your answer, when it was delivered and when each one was working again.', [1516, 84, 1354, 900]),
        },
      ],
    },

    {
      type: 'custom',
      id: 'answer',
      eyebrow: 'Answer a set',
      title: 'Clear the list in one sitting',
      lede: 'Go through the questions in order, skip and come back, then send everything that is ready at once. Try it: pick an answer for each.',
      html: answerHTML(),
      mount: mountAnswer,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Retry, delegate, look back',
      items: [
        {
          id: 'retry',
          flip: false,
          eyebrow: 'Nothing sent twice',
          title: 'If one answer doesn’t arrive, retry just that one',
          text: 'Each answer goes only to the session that asked, and each one reports back. When a computer doesn’t respond, your answer is kept and the rest have already gone.',
          points: [
            '<span><b>Sent or not sent, per session</b>. Try again resends the one that failed.</span>',
            '<span><b>Changed questions don’t eat your draft</b>. If the agent rewrites its question while you type, your words are held and one press brings them back.</span>',
          ],
          pic: { r11: 'decisions/set-retry', size: FULL, crop: [1516, 84, 1354, 690], alt: '1 sent, 1 not sent: Builder 2 has its three answers. Designer’s computer didn’t answer, so its answer is kept with Try again and Edit answer.' },
        },
        {
          id: 'delegate',
          flip: true,
          eyebrow: 'Let someone else answer',
          title: 'Hand over the routine questions, keep the rest',
          text: 'Choose who may answer which kind of question: the lead session or a Workflow. You see every answer given for you, the rule it rested on and the work built on it since.',
          points: [
            '<span><b>It can say no</b>. A question outside the rules, or one it can’t settle, comes to you.</span>',
            '<span><b>Correct it later</b>. Send the right answer, see which commits it affects, and narrow what may be answered next time.</span>',
            '<span><b>Approvals stay separate</b>. Answering questions never grants permission to run a tool.</span>',
          ],
          link: { href: '/features/agent-swarms#questions', label: 'How questions climb through a swarm →' },
          pic: { r11: 'decisions/auto-correct', size: FULL, crop: [1516, 84, DETAIL_W, 1000], alt: 'Round refunds half-even? The lead’s answer beside your correction, Half-up for refunds, and a note that two commits rest on the old answer. Send correction.' },
        },
        {
          id: 'history',
          flip: false,
          eyebrow: 'Decision history',
          title: 'What did we decide, and who decided it?',
          text: 'Open History on any device to find the answers your sessions kept: the question, the answer, who gave it and what happened next. Turn one worth keeping into an instruction your agents remember.',
          points: [
            '<span><b>Answered by you, by the lead, or corrected</b>. Each row says which.</span>',
            '<span><b>One press to the original</b>. Open the question where it was asked, with the work around it.</span>',
          ],
          pic: { r11: 'decisions/history', size: FULL, crop: [1516, 84, DETAIL_W, 660], mcrop: [1530, 84, 1330, 650], alt: 'Decision history: three questions answered by you and one corrected by you, each with its session and time.' },
        },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      eyebrow: 'Wherever you are',
      title: 'The same questions on every screen',
      items: [
        { icon: 'phone', href: '/features/mobile', title: 'From your phone', text: 'Open a question from the notification, answer it and move to the next.' },
        { icon: 'voice', href: '/features/voice', title: 'By voice', text: 'Ask what needs you, say your direction, and hear who gets which answer before it is sent.' },
        { icon: 'apps', href: '/features/desktop', title: 'From the notch or tray', text: 'Answer without leaving the app you are in.' },
        { icon: 'chat', href: '/features/channels', title: 'In a private brief', text: 'Choose the sessions you follow and get one summary that links back to each question.' },
        { icon: 'clock', href: '/features/sessions', title: 'Snooze and interruptions', text: 'Bring a question back later, and choose what may interrupt you.' },
        { icon: 'team', href: '/features/discussions', title: 'Decide together', text: 'Take several related questions into a Discussion, record who decided, and reply to each one separately.' },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      title: 'Questions about the Decisions inbox',
      items: [
        ['Which questions show up here?', 'Everything that waits for you in the sessions you can open: questions from agents, permission and Action approvals, reviews, and work that is stuck because a computer or an account is unavailable. It is the same Inbox on desktop, web and phone.'],
        ['Does an agent always stop when it asks?', 'No. An agent can stop, or carry on with the answer it suggests and tell you what depends on it. The list keeps the two apart, so you can start with the ones that hold up work.'],
        ['Can I answer several questions with one sentence?', 'Yes. Select them and type or say a direction. Happier proposes an answer for each question, marks where it came from, and leaves out what doesn’t fit. You edit any of them before you send.'],
        ['What does a second opinion get to read?', 'Only what you include. You see the context and who will answer before it starts, and the advice comes back as a draft that you use, change or throw away.'],
        ['Can agents approve things for me here?', 'Answering a question and approving a tool are separate. You can let a lead or a Workflow answer some kinds of question; approvals follow <a href="/features/actions">your approval settings</a>.'],
        ['What happens if I answer on my phone and my laptop?', 'The first answer counts. The other device shows that the question was already answered, and by whom.'],
      ],
    },
  ],

  close: {
    title: 'Fifteen minutes, and everyone is working again',
    text: 'Join the 0.3 Alpha and answer your agents from one list.',
  },
};
