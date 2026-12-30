// Claude Code as a kangaroo, and every other coding agent as a young one, side by side from edge to edge. One of them hops into the
// pouch, does its one job in there, and comes up with the answer. Press a young one to send it in.
import { NAMED_AGENTS } from '../../agentRoster';
import { mark } from '../markup.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';

const FUR = ['#d8a02c', '#c5413b', '#2c9d92', '#8f66cf', '#d98a4f', '#4f93db', '#c2568a', '#7ba53f'], OWN = { codex: '#e6ddcd', antigravity: '#5b7cf2', opencode: '#35a06a' };
/** What each one is asked, and what it brings back. */
const JOBS = [['Review the redirect.', 'No blocking issues.'], ['Look for edge cases.', 'A sign-in can expire halfway.'], ['Write the release note.', 'Written, in two lines.'], ['Check the sign-out path.', 'That works too.'], ['Read the whole change once.', 'One name is misleading.'], ['Find the slow test.', 'It waits for a timer.']];
const GUESTS = NAMED_AGENTS.filter((a) => a.id !== 'claude').map((a, i) => ({ id: a.id, mark: a.mark, name: a.name.replace('GitHub ', '').replace('Factory ', '').replace(' CLI', '').replace('Buddy Code', 'Buddy'), hue: OWN[a.id] || FUR[i % FUR.length], job: JOBS[i % JOBS.length] }));
const HALF = Math.ceil(GUESTS.length / 2), svg = (w, h, inside) => `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">${inside}</svg>`;
const young = (g) => `<i class="kng__y" style="--c:${g.hue}">${svg(100, 112, '<path d="M72 98Q96 104 93 82" fill="none" stroke="var(--c)" stroke-width="9" stroke-linecap="round"/><g fill="var(--c)"><ellipse cx="33" cy="17" rx="8" ry="17" transform="rotate(-16 33 17)"/><ellipse cx="67" cy="17" rx="8" ry="17" transform="rotate(16 67 17)"/><ellipse cx="50" cy="41" rx="24" ry="21"/><ellipse cx="50" cy="83" rx="27" ry="26"/><ellipse cx="34" cy="107" rx="14" ry="5.500"/><ellipse cx="66" cy="107" rx="14" ry="5.500"/></g><g fill="#fff" opacity=".38"><ellipse cx="33" cy="19" rx="3.600" ry="10" transform="rotate(-16 33 19)"/><ellipse cx="67" cy="19" rx="3.600" ry="10" transform="rotate(16 67 19)"/></g><ellipse cx="50" cy="50" rx="13" ry="10" fill="#fff4e2"/><ellipse cx="50" cy="46" rx="4.600" ry="3.200" fill="#2b1a14"/><g fill="#2b1a14"><circle cx="39" cy="37" r="3"/><circle cx="61" cy="37" r="3"/></g><circle cx="50" cy="83" r="19" fill="#fff4e2"/>')}${mark(g.mark)}</i>`;
const row = (list, from) => `<ul>${list.map((g, i) => `<li><button type="button" data-i="${from + i}" data-e="${g.id}" aria-pressed="${!(from + i)}">${young(g)}<span>${g.name}</span></button></li>`).join('')}</ul>`;
/** The kangaroo in two layers: she stands behind the young one, the front of her pouch and her paws are before it. */
const BACK = svg(200, 262, '<path d="M138 226C186 246 208 214 188 178" fill="none" stroke="#b34d25" stroke-width="19" stroke-linecap="round"/><g fill="#c9592e"><ellipse cx="60" cy="204" rx="33" ry="44"/><ellipse cx="140" cy="204" rx="33" ry="44"/></g><g fill="#b34d25"><ellipse cx="58" cy="252" rx="33" ry="10"/><ellipse cx="142" cy="252" rx="33" ry="10"/></g><path d="M100 78C128 78 140 108 148 148C159 200 150 246 100 246C50 246 41 200 52 148C60 108 72 78 100 78Z" fill="#dc6a3b"/><path d="M100 96C120 96 128 122 132 152L68 152C72 122 80 96 100 96Z" fill="#f6cfa6"/><g class="kng__ear"><ellipse cx="72" cy="22" rx="12" ry="27" transform="rotate(-18 72 22)" fill="#dc6a3b"/><ellipse cx="72" cy="25" rx="5.500" ry="17" transform="rotate(-18 72 25)" fill="#f6cfa6"/></g><ellipse cx="128" cy="22" rx="12" ry="27" transform="rotate(18 128 22)" fill="#dc6a3b"/><ellipse cx="128" cy="25" rx="5.500" ry="17" transform="rotate(18 128 25)" fill="#f6cfa6"/><ellipse cx="100" cy="58" rx="33" ry="30" fill="#dc6a3b"/><ellipse cx="100" cy="73" rx="19" ry="15" fill="#f6cfa6"/><ellipse cx="100" cy="66" rx="7" ry="5" fill="#2b1a14"/><path d="M92 77Q100 84 108 77" fill="none" stroke="#2b1a14" stroke-width="2.400" stroke-linecap="round"/><g fill="#2b1a14"><circle cx="84" cy="52" r="4"/><circle cx="116" cy="52" r="4"/></g><g fill="#fff"><circle cx="85.500" cy="50.500" r="1.300"/><circle cx="117.500" cy="50.500" r="1.300"/></g><ellipse cx="100" cy="170" rx="47" ry="11" fill="#5c2412"/>');
const FRONT = svg(200, 262, '<path d="M53 168Q100 190 147 168C154 214 136 242 100 242C64 242 46 214 53 168Z" fill="#ea8354"/><path d="M53 168Q100 190 147 168" fill="none" stroke="#c9592e" stroke-width="5" stroke-linecap="round"/><circle cx="100" cy="211" r="21" fill="#fff4e2"/><g fill="none" stroke="#c9592e" stroke-width="15" stroke-linecap="round"><path d="M64 112C46 130 40 150 51 166"/><path d="M136 112C154 130 160 150 149 166"/></g>');

export const html = `<div class="kng">${row(GUESTS.slice(0, HALF), 0)}
  <div class="kng__m"><p class="kng__s" aria-live="polite">${GUESTS[0].job[1]}</p>
    <div class="kng__h"><i>${BACK}</i><div class="kng__g" data-in>${young(GUESTS[0])}</div><i class="kng__f">${FRONT}${mark('claude')}</i></div><b class="kng__n">Claude Code</b></div>
  ${row(GUESTS.slice(HALF), HALF)}</div>`;

/** One visit, in seconds: it hops over and lands in the pouch, only its ears look out while it works, then it is up with the answer and goes home. */
const T = { hop: 0.15, land: 1, down: 1.15, up: 3.2, home: 6.8 }, LEN = 8;

export function mount(host) {
  const el = host.querySelector('.kng'), keys = [...el.querySelectorAll('button')], body = el.querySelector('.kng__h'), guest = el.querySelector('.kng__g'), front = el.querySelector('.kng__f'), says = el.querySelector('.kng__s');
  let who = 0, held = false, from = [0, 0], put = false, over = false;
  const enter = (i) => {
    who = i; put = true; over = false; keys.forEach((k, n) => { k.setAttribute('aria-pressed', String(n === i)); k.removeAttribute('data-out'); }); guest.innerHTML = young(GUESTS[i]);
    const a = keys[i].firstElementChild.getBoundingClientRect(), b = body.getBoundingClientRect(); from = [a.left + a.width / 2 - b.left - b.width / 2, a.top - b.top]; guest.style.width = `${a.width}px`;
  };
  const scene = timeline({ el, len: LEN, still: 5.4, frame(t, dt) {
    if (!put || (!dt && !STILL)) enter(who); else if (t < 0.1 && dt && over) enter(held ? who : (who + 1) % GUESTS.length);
    if (t > 1) over = true;
    const tall = body.clientHeight, size = guest.clientWidth, rim = tall * 0.672, home = t > T.home, fly = home ? 1 - clamp((t - T.home) / 0.85) : clamp((t - T.hop) / (T.land - T.hop)), arc = Math.sin(fly * Math.PI);
    // How deep it sits: up to its chin as it lands, only the ears while it works, all of its belly when it has the answer.
    const chin = rim - size * 0.62, ears = rim - size * 0.3, proud = rim - size * 1.02, up = ease((t - T.up) / 0.32), sit = lerp(lerp(chin, ears, ease((t - T.down) / 0.3)), proud, up), works = t > T.down + 0.3 && t < T.up, bob = works && !STILL ? Math.abs(Math.sin(t * 6)) * size * 0.07 : 0;
    const x = from[0] * (1 - fly), y = lerp(from[1], sit, fly) - arc * tall * 0.62 - bob;
    guest.style.transform = `translate(calc(-50% + ${x.toFixed(1)}px), ${y.toFixed(1)}px) rotate(${(arc * (from[0] < 0 ? 15 : -15)).toFixed(1)}deg)`;
    guest.style.opacity = fly <= 0.001 ? 0 : 1; guest.toggleAttribute('data-in', fly > 0.9); keys[who].toggleAttribute('data-out', fly > 0.001);
    // She feels it land, and the pouch moves while somebody is at work in it.
    const felt = t - T.land, dip = !STILL && felt > 0 && felt < 0.5 && !home ? Math.sin((felt / 0.5) * Math.PI) * 0.035 : 0; body.style.transform = dip ? `scale(${(1 + dip * 0.6).toFixed(3)}, ${(1 - dip).toFixed(3)})` : ''; front.style.transform = works && !STILL ? `rotate(${(Math.sin(t * 12) * 0.8).toFixed(2)}deg)` : ''; body.toggleAttribute('data-works', works);
    const line = home || t < T.down ? 0 : t < T.up ? 1 : up > 0.6 ? 2 : 0; if (line) set(says, GUESTS[who].job[line - 1]); says.dataset.s = line;
  } });
  keys.forEach((k, i) => { k.onclick = () => { held = true; enter(i); scene.t = STILL ? 5.4 : T.hop - 0.1; scene.redraw(); }; });
  return scene;
}
