// A picnic, and it is going to rain at three. The new plan lies beside the old one before anybody moves: what is new is only an outline, what falls
// away is crossed out, and the pie, which somebody is eating already, simply goes on. Say yes, and the rain can come.
import { STILL, timeline } from '../scene.js';
import { go, say, tell, whole } from './parts.js';

/** What lies on the blanket: its name, what the new plan does with it (done, on, off, new) and its drawing, 100 by 84. */
const THINGS = [
  ['Sandwiches', 'done', '<ellipse cx="50" cy="66" rx="42" ry="13" fill="#8fb2c9"/><ellipse cx="50" cy="63" rx="31" ry="8" fill="#b9d2e2"/><path d="M36 61l5-2M54 64l6-1M46 60l3 3M62 60l4 2" stroke="#8a5a34" stroke-width="3.4" stroke-linecap="round"/>'],
  ['Apple pie', 'on', '<ellipse cx="50" cy="66" rx="44" ry="14" fill="#cfd9e0"/><path d="M10 60c0-14 18-22 40-22 14 0 25 3 32 8L52 62l30 9c-8 4-19 6-32 6-22 0-40-6-40-17z" fill="#e0a04e"/><path d="M52 62l30-16v6L52 69z" fill="#f6d9a0"/><path d="M18 58q8-9 18-6M34 47q10-5 20 0M22 68q10 4 18 0" stroke="#b06f27" stroke-width="4" fill="none" stroke-linecap="round"/>'],
  ['Kite', 'off', '<path d="M52 8l28 28-34 40L18 34z" fill="#e2503f"/><path d="M52 8L46 76M18 34l62 2" stroke="#fff" stroke-width="3"/><path d="M52 8l28 28-31 1z" fill="#ffd76a"/><path d="M46 76c-16 2-18 10-34 4" stroke="#f4eee0" stroke-width="3" fill="none"/>'],
  ['Sun cream', 'off', '<path d="M34 26h32l4 46c0 5-3 7-8 7H38c-5 0-8-2-8-7z" fill="#ffb23e"/><rect x="40" y="10" width="20" height="17" rx="3" fill="#f4eee0"/><circle cx="50" cy="52" r="10" fill="#fff"/><path d="M50 36v3M50 65v3M34 52h3M63 52h3M39 41l2 2M59 61l2 2M61 41l-2 2M41 61l-2 2" stroke="#fff" stroke-width="3" stroke-linecap="round"/>'],
  ['Badminton', 'off', '<g transform="rotate(-24 50 44)"><ellipse cx="50" cy="26" rx="20" ry="24" fill="none" stroke="#f4eee0" stroke-width="5"/><path d="M38 10v32M50 4v44M62 10v32M31 18h38M31 32h38" stroke="#f4eee0" stroke-width="1.6"/><path d="M50 50v34" stroke="#4aa3e0" stroke-width="7" stroke-linecap="round"/></g><path d="M78 62l12 14M84 58l11 11" stroke="#fff" stroke-width="4"/><circle cx="76" cy="60" r="6" fill="#e2503f"/>'],
  ['Umbrella', 'new', '<path d="M50 14c26 0 42 18 44 36-8-7-16-7-22 0-6-7-16-7-22 0-6-7-16-7-22 0-6-7-14-7-22 0 2-18 18-36 44-36z" fill="#ffcf4a"/><path d="M50 8v64c0 10 14 10 14 0" fill="none" stroke="#7a4a26" stroke-width="5" stroke-linecap="round"/>'],
  ['Hot soup', 'new', '<path d="M30 26h40v50c0 4-3 6-6 6H36c-3 0-6-2-6-6z" fill="#4f7fae"/><path d="M34 10h32v17H34z" fill="#cfd9e0"/><path d="M30 40h40M30 48h40" stroke="#fff" stroke-width="4"/><path d="M76 60h16v12a8 8 0 0 1-16 0z" fill="#f2944a"/>'],
  ['Board game', 'new', '<path d="M10 62l40-24 42 20-42 24z" fill="#f4eee0"/><path d="M10 62l40-24 42 20-42 24zM30 50l42 20M60 43L20 68M71 48L31 72M82 53L41 77M20 56l42 20" fill="none" stroke="#3f8f5f" stroke-width="2.4"/><circle cx="44" cy="54" r="6" fill="#e2503f"/><circle cx="60" cy="60" r="6" fill="#4a7fd6"/><path d="M74 38h14v14H74z" fill="#fff"/><circle cx="81" cy="45" r="2.4" fill="#2a2620"/>'],
];
const WORDS = { done: 'Done', on: 'Goes on', off: 'Falls away', new: 'New' };
const MARK = { done: '<path d="M6 10.5l3 3 6-7"/>', on: '', off: '<path d="M5 15L15 5"/>', new: '<path d="M10 5v10M5 10h10"/>' };
const LINES = ['<b>A sunny plan.</b> The sandwiches are gone, and the pie has been cut.', '<b>Rain at three. Three are new, three fall away.</b> Nothing has changed yet.', '<b>It rains, and nobody minds.</b> The pie never stopped.'], DO = ['Use the new plan', 'Let the sun out'];
export const html = `<div class="pn" data-at="1"><div class="pn__sky" aria-hidden="true"><svg class="pn__sun" viewBox="0 0 120 120"><circle cx="60" cy="60" r="34" fill="#ffd45c"/><path d="M60 8v10M60 102v10M8 60h10M102 60h10M23 23l7 7M90 90l7 7M97 23l-7 7M30 90l-7 7" stroke="#ffd45c" stroke-width="6" stroke-linecap="round"/></svg><svg class="pn__cloud" viewBox="0 0 300 130"><path d="M62 118c-40 0-56-22-50-44 5-19 24-28 42-24C62 20 92 4 122 10c22 4 36 18 42 34 14-10 36-8 48 4 9 9 12 18 11 26 34-6 60 8 62 26 1 12-8 18-22 18z" fill="#dfe6ee"/><path d="M62 118c-24 0-40-8-47-20 50 12 200 10 268 2 1 12-6 18-20 18z" fill="#b9c5d3"/></svg></div><i class="pn__rain" aria-hidden="true"></i>
  <div class="pn__s"><svg class="pn__big" viewBox="0 0 760 300" aria-hidden="true"><path d="M380 14C590 14 742 120 752 232c-40-34-92-34-126 0-32-34-88-34-122 0-34-34-90-34-124 0-34-34-90-34-124 0-34-34-90-34-122 0-34-34-86-34-126 0C18 120 170 14 380 14z" fill="#ffcf4a"/><path d="M380 14c-60 40-120 130-124 218M380 14c60 40 120 130 124 218M380 14v218" stroke="#e9ac22" stroke-width="5" fill="none"/><path d="M380 2v16" stroke="#7a4a26" stroke-width="9" stroke-linecap="round"/></svg>
    <div class="pn__us" aria-hidden="true">${['ben', 'codex', 'priya', 'claude', 'maya'].map((id) => `<svg viewBox="0 0 120 150">${whole(id)}</svg>`).join('')}</div>
    <ul>${THINGS.map(([name, is, art]) => `<li data-is="${is}"><svg class="pn__i" viewBox="0 0 100 84" aria-hidden="true">${art}</svg><b>${name}</b><span><svg viewBox="0 0 20 20" aria-hidden="true">${MARK[is]}</svg>${WORDS[is]}</span></li>`).join('')}</ul></div>
  <div class="tk-f">${go(DO[0], DO)}${say(LINES[1], LINES)}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.pn'), button = el.querySelector('.tk-go'), label = button.querySelector('.ed-reserve > span'), says = el.querySelector('.tk-say span'); let at = STILL ? 1 : 0, held = false;
  const show = (n) => { at = n; el.dataset.at = n; tell(says, LINES[n]); tell(label, DO[n === 2 ? 1 : 0]); }; show(at);
  button.onclick = () => { held = true; show(at === 2 ? 1 : 2); };
  timeline({ el, len: 11.5, frame(t) { if (STILL || held) return; const n = t < 0.4 ? 0 : t < 4.6 ? 1 : 2; if (n !== at) show(n); } });
}
