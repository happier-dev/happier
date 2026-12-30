// A road as wide as the screen, one lane for each tool, and a traffic light over every lane. On green the agents drive through, on amber
// one stops until you say yes, on red the lane is closed and nobody comes. Press a colour to change a light.
import { mark } from '../markup.js';
import { STILL, clamp, ease, hash, timeline } from '../scene.js';
import { line, speak } from './parts.js';

const TOOLS = [
  { of: 'sentry', name: 'Sentry', tool: 'search_issues', rule: 'allow' }, { of: 'github', name: 'GitHub', tool: 'list_pull_requests', rule: 'allow' }, { of: 'postgres', name: 'Postgres', tool: 'query', rule: 'allow' },
  { of: 'github', name: 'GitHub', tool: 'merge_pull_request', rule: 'ask' },
  { of: 'github', name: 'GitHub', tool: 'delete_file', rule: 'off' }, { of: 'linear', name: 'Linear', tool: 'create_issue', rule: 'allow' }, { of: 'playwright', name: 'Playwright', tool: 'browser_navigate', rule: 'ask' },
];
const RULES = [['off', 'Off'], ['ask', 'Ask'], ['allow', 'Allow']], AGENTS = ['claude', 'codex', 'antigravity', 'opencode'];
const says = (x, rule) => ({ off: `<b>${x.tool} is Off.</b> No agent sees it.`, ask: `<b>${x.tool} asks first.</b> Every agent waits for your tap before it runs.`, allow: `<b>${x.tool} is allowed.</b> It runs without asking, in every agent.` })[rule];
const FIRST = 3, STOP = 278, GONE = 66, START = 540;
/** Where the k-th agent stands while nothing moves. */
const rest = (k) => [STOP, 396, 464][k];
const words = (tool) => tool.replaceAll('_', '_<wbr>');

export const html = `<div class="tl"><ul class="tl__n">${TOOLS.map((x) => `<li data-r="${x.rule}"${x.rule === 'ask' ? ' data-ask' : ''}><p class="tl__t"><b>${x.name}</b><code>${words(x.tool)}</code></p>
    <div class="tl__l" role="radiogroup" aria-label="${x.name} ${x.tool}">${RULES.map(([id, name]) => `<button type="button" role="radio" aria-checked="${id === x.rule}" tabindex="${id === x.rule ? 0 : -1}"><span>${name}</span></button>`).join('')}</div>
    <i class="tl__s"></i><i class="tl__x"></i>${[0, 1, 2].map((k) => `<i class="tl__a" style="transform:translateY(${x.rule === 'off' ? START : rest(k)}px)">${mark(AGENTS[(TOOLS.indexOf(x) + k) % 4])}</i>`).join('')}<button type="button" class="tl__y">Let it through</button></li>`).join('')}</ul>
  ${line(TOOLS.flatMap((x) => RULES.map(([id]) => says(x, id))), FIRST * 3 + 1)}</div>`;

export function mount(host) {
  const el = host.querySelector('.tl'), say = el.querySelector('.pl-s span');
  const lanes = [...el.querySelectorAll('li')].map((li, i) => ({ li, i, x: TOOLS[i], rule: TOOLS[i].rule, next: (i + 2) % 4, bulbs: [...li.querySelectorAll('[role="radio"]')], waited: 0, yes: 0, cars: [...li.querySelectorAll('.tl__a')].map((node, k) => ({ node, y: STILL ? rest(k) : START - 150 + hash(i, 4) * 200 + k * 150, on: AGENTS[(i + k) % 4] })) }));
  let trips = 0;
  const park = (lane) => lane.cars.forEach((car, k) => { car.node.style.transform = `translateY(${lane.rule === 'off' ? START : rest(k)}px)`; });
  lanes.forEach((lane) => {
    const set = (k, focus) => {
      lane.rule = RULES[k][0]; lane.li.dataset.r = lane.rule; lane.bulbs.forEach((b, j) => { b.setAttribute('aria-checked', String(j === k)); b.tabIndex = j === k ? 0 : -1; }); if (focus) lane.bulbs[k].focus();
      lane.waited = 0; lane.li.toggleAttribute('data-ask', STILL && lane.rule === 'ask'); speak(say, says(lane.x, lane.rule), true); if (STILL) park(lane);
    };
    lane.bulbs.forEach((b, k) => { b.onclick = () => set(k); b.onkeydown = (e) => { const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: 2, ArrowLeft: 2 }[e.key]; if (d) { e.preventDefault(); set((k + d) % 3, true); } }; });
    lane.li.querySelector('.tl__y').onclick = () => { lane.yes = 1; speak(say, `<b>You said yes.</b> ${lane.x.tool} runs this once.`, true); if (STILL) lane.li.removeAttribute('data-ask'); };
  });
  timeline({ el, frame(t, dt) {
    if (STILL) return;
    for (const lane of lanes) {
      let front = -Infinity, asks = false;
      for (const car of [...lane.cars].sort((a, b) => a.y - b.y)) {
        // It keeps its distance, and stops at the line when the light says so. A closed lane sends it back.
        let goal = GONE; const past = car.y < STOP - 6;
        if (!past && lane.rule === 'ask' && !lane.yes) goal = STOP; if (!past && lane.rule === 'off') goal = START + 60;
        const min = Math.max(goal, front + (lane.rule === 'ask' ? 116 : 66)), far = min - car.y, speed = 150 + hash(lane.i, 9) * 50;
        car.y += clamp(far, -speed * dt * clamp(Math.abs(far) / 46, 0.12, 1), speed * 1.6 * dt);
        if (goal === STOP && Math.abs(car.y - STOP) < 3) asks = true;
        if (lane.yes && car.y < STOP - 8 && past && car.y > STOP - 60) lane.yes = 0;
        if (car.y <= GONE + 4) { car.y = START + 40 + hash(++trips, 5) * 300; const next = AGENTS[lane.next = (lane.next + 1) % 4]; if (next !== car.on) { car.node.innerHTML = mark(next); car.on = next; } }
        front = car.y; car.node.style.transform = `translateY(${car.y.toFixed(1)}px)`; car.node.style.opacity = ease((START + 6 - car.y) / 50) * ease((car.y - GONE - 6) / 26);
      }
      lane.waited = asks ? lane.waited + dt : 0; lane.li.toggleAttribute('data-ask', asks && lane.waited > 0.4);
      // Nobody at the page: after a while the yes comes by itself, as it would from your phone.
      if (lane.waited > 4.5 + lane.i * 0.6) { lane.yes = 1; lane.waited = 0; }
    }
  } });
}
