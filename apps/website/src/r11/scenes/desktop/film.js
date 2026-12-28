// A strip of film, longer than the screen. On it a beetle, the bug, walks up to the order button and pushes it off the page. Light runs
// from frame to frame so you see it happen; two frames are pinned with a note. Press any frame to put a pin in it, or take it out.
import { STILL, timeline } from '../scene.js';

/** Eleven moments of one recording: its time, where the beetle is and which way it looks, where the button is, and what you'd note. */
const FRAMES = [
  ['0:02', [14, 100, 90], [80, 78, 0], 'All fine here.'], ['0:05', [40, 100, 90], [80, 78, 0], 'It comes in from the left.'], ['0:08', [66, 97, 60], [80, 78, 0], 'It has seen the button.'],
  ['0:11', [68, 80, 80], [84, 78, 0], 'Here it starts to push.'], ['0:14', [82, 79, 90], [98, 79, 4], 'The button moves.'], ['0:16', [98, 79, 90], [116, 82, 16], 'Almost at the edge.'],
  ['0:18', [106, 78, 90], [138, 100, 48], 'There it goes.'], ['0:21', [106, 78, 90], [150, 124, 96], 'Off the page.'], ['0:25', [98, 78, 30], null, 'Nothing to press.'], ['0:29', [88, 78, 0], null, 'It stays there.'], ['0:34', [88, 78, 0], null, 'No way to order.'],
];
const PINNED = [3, 6];
const legs = [-5, 0, 5].map((y) => `<path d="M-4 ${y}L-10 ${y - 3}M4 ${y}L10 ${y - 3}"/>`).join('');
const picture = ([, bug, button]) => `<svg viewBox="0 0 176 124" aria-hidden="true"><rect width="176" height="124" fill="#f6ead6"/><path d="M52 42c0-14 14-21 36-21s36 7 36 21c0 7-6 10-12 10H64c-6 0-12-3-12-10Z" fill="#c97b35"/><path d="m72 27 6 11m9-14 5 12m10-10 5 10" stroke="#f3d9ab" stroke-width="3" stroke-linecap="round"/><path d="M50 62h76" stroke="#d9c6a6" stroke-width="4" stroke-linecap="round"/><path d="M0 109h176" stroke="#e6d6bb" stroke-width="2"/>
  ${button ? `<g transform="translate(${button[0]} ${button[1] + 8}) rotate(${button[2]})"><rect x="-6" y="-10" width="56" height="20" rx="6" fill="#4a2c18"/><path d="M4 0h36" stroke="#f6ead6" stroke-width="3" stroke-linecap="round"/></g>` : ''}<g transform="translate(${bug[0]} ${bug[1]}) rotate(${bug[2]})" stroke="#1c1a17" stroke-width="1.6" stroke-linecap="round" fill="#1c1a17">${legs}<ellipse rx="6" ry="8.5" fill="#c63a2b"/><path d="M0-8V8"/><circle cy="-10" r="3.6"/><path d="m-2-13-2-4m6 4 2-4"/></g></svg>`;
const says = (n) => (n ? `<b>${n} ${n === 1 ? 'frame' : 'frames'} pinned.</b> Your agent gets ${n === 1 ? 'it' : 'them'} with the time and your note. People in the session get the video.` : '<b>No frame pinned.</b> People in the session get the video.');

export const html = `<div class="fm"><ol>${FRAMES.map((f, i) => `<li><button type="button" aria-pressed="${PINNED.includes(i)}" aria-label="Pin the frame at ${f[0]}">${picture(f)}<time>${f[0]}</time></button><p><i></i>${f[3]}</p></li>`).join('')}</ol><p class="fm__s"><span aria-live="polite">${says(PINNED.length)}</span></p></div>`;

export function mount(host) {
  const el = host.querySelector('.fm'), frames = [...el.querySelectorAll('li')], keys = frames.map((f) => f.querySelector('button')), line = el.querySelector('.fm__s span'); let lit = -1;
  const strip = el.querySelector('ol'); strip.scrollLeft = frames[PINNED[0]].offsetLeft - 60; // a phone starts at the first pin
  keys.forEach((key) => { key.onclick = () => { key.setAttribute('aria-pressed', String(key.getAttribute('aria-pressed') !== 'true')); line.innerHTML = says(keys.filter((k) => k.getAttribute('aria-pressed') === 'true').length); }; });
  if (STILL) return;
  // The light stays longest on what is pinned.
  timeline({ el, frame(_, dt) {
    el.clock = (el.clock ?? 0) - dt; if (el.clock > 0) return;
    lit = (lit + 1) % frames.length; el.clock = lit === frames.length - 1 ? 1.6 : keys[lit].getAttribute('aria-pressed') === 'true' ? 1.5 : 0.42;
    frames.forEach((f, i) => f.toggleAttribute('data-lit', i === lit));
  } });
}
