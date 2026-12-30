// "Select all croissants." The agent shops along nicely until the page asks whether it is a robot, and it is one. So it stops, you take
// the wheel, pick the croissants from among the things that only look like them, and hand the same page back.
import { STILL, press, set, timeline } from '../scene.js';
import { CROISSANT, ICON, agentPointer, browser, capsule, shop, yourPointer } from './parts.js';

const art = (body) => `<svg viewBox="0 0 120 84" aria-hidden="true">${body}</svg>`;
const turned = (deg, extra = '') => CROISSANT.replace('<path', `<g transform="rotate(${deg} 60 42)"><path`).replace('</svg>', `${extra}</g></svg>`);
/** Croissants, and what somebody in a hurry takes for one. */
const TILES = [
  ['The moon', '#23284d', art('<path d="M77 8a36 36 0 1 0 19 56A40 40 0 0 1 77 8z" fill="#f0c46f"/><circle cx="50" cy="38" r="5" fill="#dba94c"/><circle cx="62" cy="61" r="3.5" fill="#dba94c"/><path d="M100 18l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#fff"/>')],
  ['A croissant', '#dfe9f3', CROISSANT, true],
  ['A snail', '#cfe5c4', art('<path d="M16 72q-6-22 8-32l8 18q10 6 30 4l42 10z" fill="#e8c48c"/><path d="M22 44 12 26M28 42l-2-20" stroke="#e8c48c" stroke-width="4" stroke-linecap="round"/><circle cx="68" cy="40" r="28" fill="#c8742f"/><path d="M68 40c-3-5 5-9 10-4 7 7-2 17-13 15-15-3-17-20-5-27 14-7 33 3 32 20" fill="none" stroke="#8f4d1e" stroke-width="5" stroke-linecap="round"/><circle cx="12" cy="25" r="3" fill="#3a2314"/><circle cx="26" cy="21" r="3" fill="#3a2314"/>')],
  ['A banana', '#f7d7c4', art('<path d="M20 20c2 34 30 54 74 46 6-1 9-7 4-9C68 55 46 42 34 16c-3-6-14-4-14 4z" fill="#f2c13c"/><path d="M27 17c10 28 34 44 66 45" fill="none" stroke="#d99e1f" stroke-width="4" stroke-linecap="round"/><path d="M20 20c0-5 1-9 4-13l9 3-1 8z" fill="#7a5219"/>')],
  ['A croissant with a bite out of it', '#f6e3b8', turned(-14, '<circle cx="112" cy="30" r="17" fill="#f6e3b8"/><circle cx="98" cy="17" r="10" fill="#f6e3b8"/>'), true],
  ['A sleeping cat', '#c9d3ee', art('<path d="M12 60C8 34 32 16 62 18c30 2 48 22 46 42-1 12-14 16-46 16S14 72 12 60z" fill="#d98c45"/><path d="M46 21l4 14M60 18l1 15M75 20l-3 14" stroke="#a65a26" stroke-width="5" stroke-linecap="round"/><path d="M78 44l3-15 12 8 12-5 2 16c1 13-7 21-17 20s-15-11-12-24z" fill="#e8a45c"/><path d="M85 52q3 3 6 0M97 53q3 3 6 0" stroke="#5b2f12" stroke-width="2.5" fill="none" stroke-linecap="round"/><path d="M20 66q26 14 58 4" stroke="#a65a26" stroke-width="7" fill="none" stroke-linecap="round"/>')],
  ['A crab', '#f3e2c2', art('<ellipse cx="60" cy="50" rx="32" ry="21" fill="#d95f3a"/><path d="M34 38C18 36 12 26 18 12c4 6 8 6 14 4-1 10 4 14 8 18zM86 38c16-2 22-12 16-26-4 6-8 6-14 4 1 10-4 14-8 18z" fill="#c24c2a"/><path d="M32 58 16 66M36 66 24 78M88 58l16 8M84 66l12 12" stroke="#c24c2a" stroke-width="5" stroke-linecap="round"/><circle cx="51" cy="42" r="4" fill="#2a130b"/><circle cx="69" cy="42" r="4" fill="#2a130b"/><path d="M52 56q8 5 16 0" stroke="#2a130b" stroke-width="3" fill="none" stroke-linecap="round"/>')],
  ['A small croissant', '#e6d5ea', turned(160), true],
  ['A boomerang', '#bfe0df', art('<path d="M12 74 52 16c5-7 13-7 18 0l40 56c5 8-5 15-12 9L62 46 26 82c-8 6-19 0-14-8z" fill="#a8622d"/><path d="M29 56l12 9M92 53 81 62" stroke="#f3dcae" stroke-width="6" stroke-linecap="round"/><path d="M50 27l9 6M73 27l-9 7" stroke="#5b2f12" stroke-width="4" stroke-linecap="round"/>')],
  ['A shrimp', '#cde4f7', art('<path d="M88 18C58 4 20 22 20 48c0 20 20 30 42 28 8-1 8-12 0-13-14 0-22-6-22-15 0-13 22-20 44-14z" fill="#f08b6a"/><path d="M34 26l10 14M24 42l16 5M26 60l15-6M46 73l4-12M56 16l3 15" stroke="#c75c3d" stroke-width="4" stroke-linecap="round"/><path d="M62 76l16-9-2 14z" fill="#c75c3d"/><circle cx="82" cy="24" r="3" fill="#2a130b"/><path d="M90 20q16 6 18 26M88 26q10 8 8 24" stroke="#c75c3d" stroke-width="2.5" fill="none" stroke-linecap="round"/>')],
  ['A moustache', '#f8e6d6', art('<path d="M60 36c8-14 26-14 32 0 4 9 12 11 20 4-2 20-18 28-32 26-10-1-17-7-20-14-3 7-10 13-20 14-14 2-30-6-32-26 8 7 16 5 20-4 6-14 24-14 32 0z" fill="#6b3a1a"/><path d="M36 34c-6 1-10 6-12 11M84 34c6 1 10 6 12 11" stroke="#8f5429" stroke-width="4" fill="none" stroke-linecap="round"/>')],
  ['A croissant from the side', '#d3ddc7', turned(8), true],
];
const RIGHT = TILES.flatMap((t, i) => (t[3] ? [i] : []));
const SAY = {
  agent: ['Claude is browsing', 'It asks: are you a robot?', 'Take control'], you: ['You have control', 'Claude is paused until you hand back', 'Hand back'],
  passed: ['You have control', 'Done. The page is ready for Claude', 'Hand back'], back: ['Claude is browsing', 'Clicking “Order for tomorrow”', 'Take control'],
};
const action = `<button type="button">${ICON.hand}<span>${SAY.you[2]}</span></button>`;
const card = `<div class="rb__c" role="group" aria-label="Robot check"><p class="rb__q">Select all squares with<b>croissants</b></p><div class="rb__g">${TILES.map(([name, back, pic, yes], i) => `<button type="button" aria-label="${name}" aria-pressed="${!!yes && i < 5}" style="--bg:${back}">${pic}<i>${ICON.check}</i></button>`).join('')}</div>
  <p class="rb__v"><span>To show that you are a person</span><button type="button">Verify</button></p><p class="rb__ok" aria-hidden="true">${ICON.check}<b>A person. Welcome.</b></p></div>`;

export const html = `<div class="rb" data-s="you">${browser({ tab: 'Rye &amp; Co. · Order', host: 'staging.rye.example.com', path: '/order', body: `<div class="rb__p">${shop()}</div>${card}`, foot: capsule(SAY.you[0], SAY.you[1], action) })}${agentPointer}${yourPointer}</div>`;

export function mount(host) {
  const el = host.querySelector('.rb'), tiles = [...el.querySelectorAll('.rb__g button')], verify = el.querySelector('.rb__v button'), hint = el.querySelector('.rb__v span'), cap = el.querySelector('.cz'), act = cap.querySelector('button'), agent = el.querySelector('.az'), you = el.querySelector('.yz'), order = el.querySelector('.rb__p .sh__b');
  let state = '', since = 0, held = false, beat = 0;
  const goTo = (pointer, node, fx = 0.55, fy = 0.6) => { const a = el.getBoundingClientRect(), b = node.getBoundingClientRect(); pointer.style.translate = `${Math.round(b.left - a.left + b.width * fx)}px ${Math.round(b.top - a.top + b.height * fy)}px`; pointer.dataset.on = ''; };
  const tap = (pointer) => { pointer.dataset.press = ''; setTimeout(() => { delete pointer.dataset.press; }, 380); };
  function go(next) {
    state = next; since = 0; beat = 0; el.dataset.s = next; const [title, sub, label] = SAY[next]; set(cap.querySelector('b'), title); set(cap.querySelector('small'), sub); set(act.querySelector('span'), label);
    if (next === 'agent') { press(tiles, -1); set(hint, 'To show that you are a person'); order.textContent = 'Order for tomorrow'; }
    if (next !== 'agent' && next !== 'back') delete agent.dataset.on; if (next === 'back' || next === 'agent') delete you.dataset.on;
  }
  const chosen = () => tiles.flatMap((t, i) => (t.getAttribute('aria-pressed') === 'true' ? [i] : [])), toggle = (i) => tiles[i].setAttribute('aria-pressed', String(tiles[i].getAttribute('aria-pressed') !== 'true'));
  function check() {
    const got = chosen(); if (got.join() === RIGHT.join()) { go('passed'); return; }
    const wrong = got.find((i) => !TILES[i][3]); set(hint, wrong === undefined ? 'There are more of them' : `Look again: ${TILES[wrong][0].toLowerCase()}?`); const c = el.querySelector('.rb__c'); c.dataset.no = ''; setTimeout(() => { delete c.dataset.no; }, 420);
  }
  const mine = () => { held = true; delete you.dataset.on; };
  tiles.forEach((t, i) => { t.onclick = () => { mine(); if (state !== 'you') go('you'); toggle(i); }; });
  verify.onclick = () => { mine(); if (state === 'agent') go('you'); check(); };
  act.onclick = () => { mine(); go(state === 'agent' || state === 'back' ? 'you' : state === 'passed' ? 'back' : 'agent'); if (state === 'you') { press(tiles, -1); set(hint, 'To show that you are a person'); } };
  /** One round by itself: Claude comes close, thinks better of it, and somebody else picks the croissants. */
  const STEPS = {
    agent: [[0.1, () => goTo(agent, tiles[2])], [0.5, () => goTo(agent, tiles[1], 0.4, 0.4)], [0.9, () => goTo(agent, tiles[5], 0.8, -0.3)], [1.2, () => goTo(you, act)], [1.7, () => { tap(you); go('you'); }]],
    you: [...RIGHT.flatMap((i, k) => [[0.35 + k * 0.62, () => goTo(you, tiles[i])], [0.85 + k * 0.62, () => { tap(you); toggle(i); }]]), [3, () => goTo(you, verify)], [3.7, () => { tap(you); check(); }]],
    passed: [[0.5, () => goTo(you, act)], [1.4, () => { tap(you); go('back'); }]],
    back: [[0.4, () => goTo(agent, order, 0.7, 0.6)], [1.3, () => { tap(agent); order.textContent = 'Ordered ✓'; }]],
  };
  if (STILL) { press(tiles, -1); for (const i of RIGHT.slice(0, 2)) toggle(i); state = 'you'; } else go('agent');
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt; const list = STEPS[state];
    // Somebody else has the page: only what the agent does goes on by itself.
    if (held && (state === 'you' || state === 'passed' || (state === 'agent' && beat > 2))) return;
    while (state && list === STEPS[state] && beat < list.length && since > list[beat][0]) { const now = beat; beat += 1; list[now][1](); }
    if (state === 'back' && since > 4) go('agent');
  } });
}
