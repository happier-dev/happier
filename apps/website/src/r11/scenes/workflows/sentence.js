// Three wheels under your thumb: when, where, and what then. Turn any of them and the line across the screen reads as another sentence,
// which is a whole workflow with one step. Something that has just happened turns the wheels to itself.
import { facts, logo, mark } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';
import { sign } from './signs.js';

const tok = (k, v) => `<mark>${k} · ${v}</mark>`;
/** What may start it: the words, the two places it can mean, what an agent is asked, and the command you could run instead. */
const TRIGGERS = {
  schedule: { words: 'Every weekday at 9:00', one: 'on MacBook Pro', any: 'on any machine of yours', ask: 'Summarize yesterday’s merged pull requests and the issues still open, then tell me what needs a decision.', cmd: './scripts/morning-report.sh' },
  checks: { words: 'When checks fail', one: 'on northstar/happier', any: 'on any repository you can see', ask: `Find why ${tok('Event', 'Check')} failed on ${tok('Event', 'Branch')} and propose the smallest fix.`, cmd: 'pnpm test --changed' },
  pr: { words: 'When a pull request opens', one: 'in northstar/happier', any: 'in any repository you can see', ask: `Review ${tok('Event', 'Pull request')} and list what should change before it merges.`, cmd: 'pnpm lint && pnpm test' },
  health: { words: 'When a health check fails', one: 'for api', any: 'for any health check you can see', ask: `${tok('Event', 'Check')} is failing. Read the service logs and find the cause.`, cmd: './scripts/collect-logs.sh' },
  turn: { words: 'When a turn finishes', one: 'in this session, Fix login', any: 'in any session you can see', ask: `Run the tests for the files changed in ${tok('Event', 'Turn')} and report what fails.`, cmd: 'pnpm test auth' },
  deploy: { words: 'Before a deploy', one: 'to Production', any: 'to any environment you can see', ask: `Run the release tests on ${tok('Action', 'Version')}. Pass only if every test passes; otherwise say which failed.`, cmd: 'pnpm test:release' },
};
const THEN = [['command', 'run a command'], ['start', 'start a session'], ['message', 'send a message to Fix login'], ['another', 'then add another step']];
const EVENTS = [['checks', 'github', 'Checks failed', '#1482, 2 min ago'], ['health', '', 'Health check down', 'api, 14:31'], ['turn', 'claude', 'Turn finished', 'Fix login, just now']];
const KEYS = Object.keys(TRIGGERS), START = [2, 0, 1], esc = (s) => s.replace(/&/g, '&amp;');
const wheel = (name, label, list, on) => `<div class="sn__w sn__w--${name}" role="radiogroup" aria-label="${label}"><div style="--at:${on}">${list.map((words, i) => `<button type="button" role="radio" aria-checked="${i === on}" tabindex="${i === on ? 0 : -1}">${words}</button>`).join('')}</div></div>`;
/** What the one step says, for each trigger as an agent and as a command. All of them are here; one is shown. */
const steps = KEYS.map((k) => `<p data-s="${k} start message"${k === 'pr' ? ' data-on' : ''}>${mark('claude')}<span>${TRIGGERS[k].ask}</span></p><p data-s="${k} command">${sign('command')}<code>${esc(TRIGGERS[k].cmd)}</code></p>`).join('') + `<p data-s="another">${sign('flow')}<span>An Agent step, a command, Wait for you, Run a workflow, or any Happier Action.</span></p>`;

export const html = `<div class="sn"><div class="sn__r">${wheel('when', 'When', KEYS.map((k) => TRIGGERS[k].words), START[0])}${wheel('where', 'Where', [TRIGGERS.pr.one, TRIGGERS.pr.any], START[1])}${wheel('then', 'Then', THEN.map(([, w]) => w), START[2])}</div>
  <div class="sn__s">${steps}</div>
  <div class="sn__k" role="group" aria-label="Start from something that just happened"><span>Just happened</span>${EVENTS.map(([, id, name, note]) => `<button type="button" aria-label="${name}, ${note}: add to this workflow">${id ? logo(id) : sign('pulse')}<b>${name}</b><small>${note}</small></button>`).join('')}</div>
  ${facts([['Or describe it', 'Say what you want in your own words, and an agent drafts the steps. Use Side Chat to revise the draft.'], ['Built on real events', 'A live event from your repo or your servers becomes the trigger in one press: Add to this workflow.'], ['Saved as a one-step Workflow', 'Open it in Steps or Flow any time, and add the next step there. Test-run it in place: nothing saves until you do. Its answer comes back as a reply.'], ['Safe with commands', 'The event arrives as JSON on stdin. Its values never become command text.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.sn'), wheels = [...el.querySelectorAll('.sn__w')], options = wheels.map((w) => [...w.querySelectorAll('button')]), lines = [...el.querySelectorAll('.sn__s p')], events = [...el.querySelectorAll('.sn__k button')], at = [...START];
  let held = 0, next = 0.4, beat = 0;
  function render() {
    const trigger = KEYS[at[0]], then = THEN[at[2]][0]; set(options[1][0], TRIGGERS[trigger].one); set(options[1][1], TRIGGERS[trigger].any);
    wheels.forEach((w, g) => { w.firstElementChild.style.setProperty('--at', at[g]); options[g].forEach((b, i) => { b.setAttribute('aria-checked', String(i === at[g])); b.tabIndex = i === at[g] ? 0 : -1; b.dataset.d = Math.min(3, Math.abs(i - at[g])); }); });
    lines.forEach((p) => { const of = p.dataset.s.split(' '); p.toggleAttribute('data-on', then === 'another' ? of[0] === 'another' : of[0] === trigger && of.includes(then)); });
  }
  const turn = (g, i) => { at[g] = i; render(); }, happened = (i) => { press(events, i); at[0] = KEYS.indexOf(EVENTS[i][0]); at[1] = 0; render(); };
  const SCRIPT = [() => turn(0, 1), () => turn(2, 0), () => happened(1), () => turn(2, 1), () => turn(0, 0), () => turn(2, 2), () => turn(0, 4), () => turn(1, 1), () => turn(0, 5), () => turn(2, 0), () => { START.forEach((v, g) => { at[g] = v; }); press(events, -1); render(); }];
  const scene = timeline({ el, still: 1, frame(t) { if (STILL || t < next || t < held) return; next = t + 2.3; SCRIPT[beat % SCRIPT.length](); beat += 1; } });
  const hold = () => { held = scene.t + 25; };
  options.forEach((list, g) => list.forEach((b, i) => { b.onclick = () => { hold(); press(events, -1); turn(g, i); }; b.onkeydown = (e) => { const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); hold(); turn(g, (at[g] + d + list.length) % list.length); list[at[g]].focus({ preventScroll: true }); }; }));
  events.forEach((b, i) => { b.setAttribute('aria-pressed', 'false'); b.onclick = () => { hold(); happened(i); }; });
  render();
}
