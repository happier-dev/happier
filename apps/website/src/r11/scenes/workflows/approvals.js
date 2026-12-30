// One release on one sheet of paper. Two of its lines tick themselves off; on the other four there is a box for your stamp, and the stamp
// only comes down when you press. Beside the paper: what exactly waits there.
import { STILL, timeline } from '../scene.js';

/** A line of the sheet: its name, what the stamp says (empty when no person is needed), the button in the box, the words beside it, and a link. */
const LINES = [
  ['Your agent drafts the plan', 'Allowed', 'Allow once', 'It starts only when you allow it', 'Your agent drafts the release Workflow: 6 steps with Claude Code, on MacBook Pro. Nothing runs until you allow it, and adding or changing a trigger asks first too. You can also deny it.', '#in-session', 'See it in a session'],
  ['Check the build', '', '', 'Runs on its own', 'An Agent step runs the release checks and hands Passed, Failures and Version to the next steps. Nobody needs to watch it.'],
  ['Ask for the version', '0.3.0', 'Continue', 'It asks you for the version', 'A Wait for you step holds later steps that need your answer, until you continue or stop. It can offer named choices, require a reason and link to a preview or pull request. Open it from Inbox, the Run, or its Session.', '#patterns', 'Open a pull request pattern'],
  ['Write the release notes', 'Use this', 'Use this result', 'It holds the notes for your review', 'Pause for review holds the step’s result: use it, edit it or discuss it. Later steps get exactly the version you approve, and a teammate with access can answer too.', '#one-run', 'Review a held result'],
  ['Deploy to Production', 'Allowed', 'Allow once', 'The deploy is checked, then asks first', 'A check Workflow runs before the Production deploy and refuses it with the reason if it fails. Then the deploy asks first, and agents and API tokens never skip that.', '#action-checks', 'Checks before an Action'],
  ['Result in the thread', '', '', 'The result comes back to you', 'The Run posts the notes and the deploy back to the Session that started it, so the answer lands where you asked.'],
];
const TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.500l4.500 4.500L19 7.500"/></svg>'.replaceAll('.500', '.5');

export const html = `<div class="st"><div class="st__p"><p class="st__h"><b>Prepare the 0.3 release</b><span>6 steps</span></p><ol>${LINES.map(([name, says, act]) => `<li data-s="done"><b>${name}</b><span>${says ? `<button type="button">${act}</button><i aria-hidden="true">${says}</i>` : `<em>${TICK}</em>`}</span></li>`).join('')}</ol></div>
  <div class="st__w">${LINES.map(([, says, , title, text, href, go], i) => `<div${i === 0 ? ' data-on' : ''}><h3>${title}</h3><p>${text}</p>${href ? `<a class="wf-more" href="${href}">${go}<span aria-hidden="true"> →</span></a>` : ''}</div>`).join('')}</div>
  <p class="st__f">Every waiting step also lands in Inbox and on your phone. Each Action in a Run follows <a href="/features/actions">your approval rules</a>, and a Team can share <a href="/features/teams">one approval profile</a>.</p></div>`;

const ALONE = 2, AUTO = 3.6, AFTER = 0.9, REST = 5; // seconds a line works by itself, until the stamp comes down for you, after a stamp, and at the end
export function mount(host) {
  const el = host.querySelector('.st'), lines = [...el.querySelectorAll('li')], words = [...el.querySelectorAll('.st__w > div')], boxes = lines.map((li) => li.querySelector('button'));
  let at = STILL ? 2 : boxes.findIndex(Boolean), since = STILL ? 0 : AUTO - 0.4, /* the first stamp comes down as you arrive */ stamped = false;
  function render() { lines.forEach((li, i) => { const state = i < at || (i === at && stamped) ? 'done' : i > at ? 'next' : boxes[i] ? 'you' : 'run'; if (li.dataset.s !== state) li.dataset.s = state; if (boxes[i]) boxes[i].inert = state !== 'you'; }); words.forEach((w, i) => { const on = i === Math.min(at, LINES.length - 1); w.toggleAttribute('data-on', on); w.inert = !on; }); }
  const step = () => { at = (at + 1) % (LINES.length + 1); since = 0; stamped = false; render(); }, stamp = () => { stamped = true; since = 0; render(); };
  const scene = timeline({ el, still: 1, frame(_, dt) { if (STILL) return; since += dt; if (at === LINES.length) { if (since > REST) step(); } else if (stamped) { if (since > AFTER) step(); } else if (boxes[at]) { if (since > AUTO) stamp(); } else if (since > ALONE) step(); } });
  boxes.forEach((b, i) => { if (b) b.onclick = () => { stamp(); if (STILL) { at = i + 1; stamped = false; while (at < LINES.length && !boxes[at]) at += 1; if (at >= LINES.length) at = 0; render(); } }; });
  render(); return scene;
}
