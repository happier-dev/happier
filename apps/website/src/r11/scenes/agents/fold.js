// The plan as one long sheet of paper, folded five times. It opens where the work is: the plan, your yes, the workers, the questions,
// the report. Press a fold to open it, or let a step wait for you.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';

const TASKS = [['claude', 'Discord rate limits', 'Starts now', 1], ['codex', 'Slack thread replies', 'Starts now', 0.72], ['antigravity', 'Telegram media uploads', 'After Discord', 0.4], ['opencode', 'Docs for Channels v2', 'Last', 0.12]];
const rows = (tail) => TASKS.map(([id, name, when, done], i) => `<li style="--i:${i};--done:${done}">${mark(id)}<b>${name}</b><span>${tail(when, i)}</span></li>`).join('');
const plan = `<ol class="fld__l">${rows((when) => when)}</ol>`;
/** `wait` is what the step says while it waits for you, `drawn` what is drawn on the fold. */
const STEPS = [
  { id: 'plan', label: 'Plan', title: 'The lead proposes a plan', text: 'It reads the code and issues, then splits the work into ordered tasks, each with an agent and a worktree. Nothing starts yet.', drawn: plan },
  { id: 'approve', label: 'Approve & start', title: 'You approve and start', text: 'Approve and start, request changes or reject. Hands-off by default: the lead waits here until you decide.', gate: true, drawn: `<div class="fld__y">${plan}<i class="fld__ok" aria-hidden="true">Approved</i><div role="group" aria-label="Your answer to the plan"><button type="button" class="is-main" data-a="yes">Approve and start</button><button type="button" data-a="change">Request changes</button><button type="button" data-a="no">Reject</button></div></div>` },
  { id: 'workers', label: 'Workers', title: 'Workers build side by side', text: 'Each task runs as its own session on Claude Code, Codex or Antigravity, never above the lead’s permissions. Independent changes get their own Git worktrees, or let workers share a folder. <b>Make coordinator</b> and <b>Put under</b> organize existing sessions into one work tree. <a href="/use-cases/orchestration">See the orchestration walkthrough →</a>', drawn: `<ol class="fld__l fld__l--run">${rows((when, i) => (i === 3 ? 'Waits for the rest' : 'Own worktree'))}</ol>` },
  { id: 'questions', label: 'Needs you', title: 'The lead answers what it can', text: 'If you let it, the lead answers routine questions from its brief and passes the rest up. Lasting decisions come to you: answer on the worker’s row in Agents, in <a href="/features/decisions">Decisions</a> or on your phone.', drawn: `<div class="fld__q"><p>${mark('claude')}<span>How long do we wait when Discord says no?</span></p><p class="fld__a"><b>The lead</b>As long as Discord asks. It’s in the brief.</p><p>${mark('codex')}<span>Existing Slack bindings: keep replies in the channel, or move them to threads?</span></p><div role="group" aria-label="Your answer to Slack thread replies"><button type="button" data-q="Channel replies stay. Slack thread replies carries on.">Keep channel replies</button><button type="button" data-q="Threads it is. Slack thread replies carries on.">Move to threads</button></div></div>` },
  { id: 'report', label: 'Report', title: 'A report, then your review', text: 'Each worker hands back checks run, the PR, screenshots, a preview link and any deviation from the plan. When all are done, the lead marks the work ready for your review. <a href="/features/software-factory">Automate the loop in Software Factory →</a>', drawn: `<div class="fld__r"><p>${mark('claude')}<b>Discord rate limits</b></p><ul>${['64 tests passed', 'PR #2493, checks passed', 'Two screenshots', 'A preview link', 'One deviation from the plan'].map((x, i) => `<li style="--i:${i}">${x}</li>`).join('')}</ul></div>` },
];
const SAYS = { go: (i) => `Step ${i + 1} of 5. ${STEPS[i].label}.`, wait: 'It waits for you here. Nothing goes on before you say so.', change: 'Sent back. The lead changes the plan and asks again.', no: 'Rejected. Nothing was started.', done: 'Everything is back. Ready for your review.' };
const OPEN = 1, EVERY = 5.2;

/** A folded part leans one way, the next one back, so the sheet stays one piece: `up` is how high the left edge of a part stands. */
const lean = (i, open) => { const far = Math.abs(i - open); if (!far) return '--up:0;--down:0'; const near = far % 2 ? 0 : 1, away = far % 2 ? 1 : 0; return i < open ? `--up:${away};--down:${near}` : `--up:${near};--down:${away}`; };

export const html = `<div class="fld" data-open="${OPEN}"><ol class="fld__s">${STEPS.map((s, i) => `<li class="fld__p" style="${lean(i, OPEN)}"${i === OPEN ? ' data-on' : ''} data-f="${s.id}"><button type="button" class="fld__t" aria-expanded="${i === OPEN}" aria-controls="fld-${s.id}"><i>${i + 1}</i><b>${s.label}</b></button>
    <div class="fld__b" id="fld-${s.id}"><div class="fld__w"><h3>${s.title}</h3><p>${s.text}</p><label><input type="checkbox"${s.gate ? ' checked' : ''}>Wait for me at this step</label></div><div class="fld__d">${s.drawn}</div></div></li>`).join('')}</ol>
  <div class="fld__g"><p class="ed-reserve"><span aria-live="polite">${SAYS.wait}</span>${reserveHTML([...STEPS.map((_, i) => SAYS.go(i)), SAYS.wait, SAYS.change, SAYS.no, SAYS.done, ...[...STEPS[3].drawn.matchAll(/data-q="([^"]+)"/g)].map((m) => m[1])])}</p><button type="button" class="go" inert>Go on</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.fld'), parts = [...el.querySelectorAll('.fld__p')], tabs = parts.map((p) => p.firstElementChild), waits = parts.map((p) => p.querySelector('input')), says = el.querySelector('.fld__g span'), next = el.querySelector('.fld__g button'), answers = [...el.querySelectorAll('[data-a]')], replies = [...el.querySelectorAll('[data-q]')];
  let open = STILL ? OPEN : 0, since = 0, held = STILL, line = '';
  const waiting = () => waits[open].checked;
  const show = () => {
    parts.forEach((p, i) => { p.toggleAttribute('data-on', i === open); p.style.cssText = lean(i, open); p.lastElementChild.inert = i !== open; tabs[i].setAttribute('aria-expanded', String(i === open)); });
    el.dataset.open = open; set(says, line || (waiting() ? SAYS.wait : open === 4 ? SAYS.done : SAYS.go(open))); next.inert = !(waiting() && open !== 1 && open !== 4);
  };
  const go = (i) => { open = i; since = 0; line = ''; if (i < 2) answers.forEach((b) => { b.removeAttribute('aria-pressed'); }); if (i < 2) delete el.dataset.answer; if (i < 3) replies.forEach((b) => b.removeAttribute('aria-pressed')); show(); };
  timeline({ el, frame(_, dt) {
    if (STILL || held) return; since += dt;
    if (line && open === 1 && el.dataset.answer !== 'no' && since > (el.dataset.answer === 'yes' ? 1.5 : 3.4)) { if (el.dataset.answer === 'yes') go(2); else { line = ''; delete el.dataset.answer; answers.forEach((b) => b.removeAttribute('aria-pressed')); show(); } }
    else if (!waiting() && open < 4 && since > EVERY) go(open + 1);
  } });
  tabs.forEach((t, i) => { t.onclick = () => { held = true; go(i); }; });
  waits.forEach((w) => { w.onchange = () => { held = STILL; since = 0; show(); }; });
  next.onclick = () => { go(open + 1); };
  answers.forEach((b) => { b.onclick = () => { held = STILL; since = 0; el.dataset.answer = b.dataset.a; answers.forEach((o) => o.setAttribute('aria-pressed', String(o === b))); line = b.dataset.a === 'yes' ? 'Approved. The work starts.' : SAYS[b.dataset.a]; if (STILL && b.dataset.a === 'yes') go(2); else show(); }; });
  replies.forEach((b) => { b.onclick = () => { since = clamp(EVERY - 2.6, 0, EVERY); held = STILL; waits[3].checked = false; replies.forEach((o) => o.setAttribute('aria-pressed', String(o === b))); line = b.dataset.q; show(); }; });
  show();
}
