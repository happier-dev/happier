// A kitchen with a window to the street, from the bad Monday to Thursday's breakfast. In the shop across the street a voucher doesn't work: people come
// with it and leave without bread, three days running. At 07:00 your phone lights up, at 07:12 an agent stands in the dark shop with a torch and knows
// why, and at breakfast you read it. The phone shows the entry as the Inbox has it; press the button in it and read what was found.
import { mark } from '../../engines/aui.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { robot } from '../always-on/parts.js';
import { person } from '../teams/people.js';
import { BELL, keys } from './count.js';

/** Seconds each part takes; `n` is what the board in front of the shop says that day. */
export const PARTS = [
  { key: 'Monday', is: 'day', len: 1.5, n: 18, who: 0 },
  { key: 'Tuesday', is: 'day', len: 1.5, n: 17, who: 1 },
  { key: 'Wednesday', is: 'day', len: 1.5, n: 15, who: 2 },
  { key: 'Thursday, 07:00', is: 'told', len: 1.3 },
  { key: '07:12', is: 'found', len: 2.6 },
  { key: 'Breakfast', is: 'eat', len: 8 },
];
const START = PARTS.map((_, i) =>
    PARTS.slice(0, i).reduce((a, p) => a + p.len, 0),
  ),
  LAST = PARTS.length - 1,
  LEN = START[LAST] + PARTS[LAST].len;
const TORCH =
  '<g><path d="M86 94l118-46v96z" fill="#ffe9a3" opacity=".6"/><rect x="74" y="87" width="26" height="12" rx="4" fill="#2c2f45"/></g>';
const SLIP =
  '<svg class="bf__slip" viewBox="0 0 64 36" aria-hidden="true"><path d="M3 3h58v10a5 5 0 0 0 0 10v10H3V23a5 5 0 0 0 0-10z" fill="#ffd23f"/><path d="M42 4v28" stroke="#a87410" stroke-width="2" stroke-dasharray="4 4"/><text x="22" y="24" font-size="15" font-weight="800" text-anchor="middle" fill="#5c3d00">10%</text></svg>';
const SHOP = `<svg class="bf__shop" viewBox="0 0 330 300" aria-hidden="true"><path d="M20 40h290v260H20z" fill="#c9694a"/><path d="M8 26h314v22H8z" fill="#8f4631"/><rect x="62" y="56" width="206" height="38" rx="6" fill="#fff3dc"/><text x="165" y="83" font-size="25" font-weight="700" text-anchor="middle" fill="#5a2f20">Rye &amp; Co.</text><path class="bf__hole" d="M54 124h222v104H54z"/><path d="M54 172h70M206 172h70" stroke="#8f5a34" stroke-width="5"/><path d="M62 170c0-17 28-17 28 0zM94 170c0-17 28-17 28 0zM212 170c0-17 28-17 28 0zM244 170c0-17 28-17 28 0z" fill="#d99a4e"/></svg>`;
const FRONT = `<svg class="bf__front" viewBox="0 0 330 300" aria-hidden="true"><path d="M42 224h246v18H42z" fill="#fff3dc"/><path d="M42 242h246v58H42z" fill="#8f4631"/>${Array.from({ length: 6 }, (_, i) => `<path d="M${42 + i * 41} 104h41v26a20.500 14 0 0 1-41 0z" fill="${i % 2 ? '#fff' : '#e0563f'}"/>`).join('')}</svg>`;
const LINE =
  'M4 22L24 17 44 25 64 15 84 21 104 13 124 19 144 16 164 23 184 18 204 36 224 41 244 54';
const ENTRY = `<p class="wh-e__h"><i>${BELL}</i><b>Fewer orders</b><small>07:00</small></p><p class="wh-e__s">15 yesterday. You wanted to know below 20.</p><svg viewBox="0 0 252 70" aria-hidden="true"><path d="M0 31h252v39H0z" class="st-band"/><path d="M0 31h252" class="st-limit"/><path d="${LINE}" class="st-line"/><circle cx="244" cy="54" r="6" class="st-told"/></svg><div class="bf__more"><p class="wh-back">${mark('claude', 18)}<span><b>The voucher ended on Sunday.</b><small>Two ways to put it right</small></span></p><button type="button" class="bf__see">See what it found</button></div>`;
const REPORT = `<p class="bf__back">${mark('claude', 17)}<b>The voucher ended on Sunday</b></p><dl><dt>Where they were lost</dt><dd>At the voucher, 14 of the last 16</dd><dt>What speaks for it</dt><dd>Monday’s newsletter still offers it</dd><dt>What stayed the same</dt><dd>Visitors, prices and speed</dd></dl><p class="bf__two"><button type="button" aria-pressed="false">Let it run until Sunday</button><button type="button" aria-pressed="false">Correct the newsletter</button></p><p class="bf__ok" aria-live="polite">Pick one. Nothing goes out without you.</p>`;
const READY = [
  'Ready for you to read. It goes online with your yes.',
  'The new letter is written. You send it.',
];
const BOWL =
  '<svg class="bf__bowl" viewBox="0 0 190 104" aria-hidden="true"><ellipse cx="95" cy="26" rx="84" ry="18" fill="#fff"/><g fill="none" stroke="#dc9a3f" stroke-width="7"><circle cx="58" cy="20" r="8"/><circle cx="84" cy="27" r="8"/><circle cx="108" cy="17" r="8"/><circle cx="132" cy="25" r="8"/></g><path d="M8 26h174c0 46-34 74-87 74S8 72 8 26z" fill="#4f93d2"/><path d="M20 46q75 22 150 0" fill="none" stroke="#fff" stroke-width="5"/></svg>';
const CUP =
  '<svg class="bf__cup" viewBox="0 0 110 130" aria-hidden="true"><path class="bf__steam" d="M36 38q-9-11 0-20t0-16M60 38q-9-11 0-20t0-16" fill="none" stroke="#b9b2a8" stroke-width="5" stroke-linecap="round" opacity=".7"/><path d="M78 62c26-4 26 36 0 34" fill="none" stroke="#e0563f" stroke-width="10"/><path d="M12 48h70v58q0 18-18 18H30q-18 0-18-18z" fill="#e0563f"/><ellipse cx="47" cy="48" rx="35" ry="8" fill="#5b3524"/></svg>';

export const html = `<div class="bf" data-is="eat"><div class="bf__room"><div class="bf__win" aria-hidden="true"><i class="bf__sun"></i><i class="bf__roofs"></i><i class="bf__road"></i>
      <div class="bf__stand">${SHOP}<span class="bf__ana">${person('ana')}</span><span class="bf__bot">${robot('claude', { arm: TORCH })}</span>${FRONT}</div>${['jonas', 'priya', 'ben'].map((p) => `<span class="bf__guest">${person(p, { full: true, arm: 'hold' })}${SLIP}</span>`).join('')}
      <p class="bf__no">Not valid</p><p class="bf__why">It ended on Sunday!</p><p class="bf__board"><small>Orders</small><b>15</b></p><i class="bf__frame"></i></div>
    <span class="bf__you" aria-hidden="true">${person('maya')}</span><i class="bf__table" aria-hidden="true"></i>
    <div class="bf__phone"><div class="aui bf__scr"><div class="bf__lock"><b>Mon</b><span>All quiet</span></div><div class="bf__entry">${ENTRY}</div><div class="bf__report">${REPORT}</div></div></div>${CUP}${BOWL}</div>
  ${keys(
    'From Monday to breakfast',
    PARTS.map((p) => p.key),
    LAST,
  )}</div>`;

export function mount(host) {
  const el = host.querySelector('.bf'),
    q = (s) => el.querySelector(s),
    buttons = [...el.querySelectorAll('.tw-keys button')],
    guests = [...el.querySelectorAll('.bf__guest')],
    no = q('.bf__no'),
    board = q('.bf__board b'),
    day = q('.bf__lock b'),
    win = q('.bf__win'),
    stand = q('.bf__stand'),
    ok = q('.bf__ok'),
    two = [...el.querySelectorAll('.bf__two button')];
  let part = STILL ? LAST : -1,
    held = false,
    from = 0;
  const read = (v) => el.toggleAttribute('data-read', v);
  const show = (i) => {
    const p = PARTS[i];
    part = i;
    el.dataset.is = p.is;
    press(buttons, i);
    set(board, String(p.n ?? 15));
    if (p.n) set(day, p.key.slice(0, 3));
    if (p.is !== 'eat') read(false);
  };
  const scene = timeline({
    el,
    frame(t) {
      let u = STILL ? START[part] + 0.7 : t - from;
      if (held && !STILL) u = Math.min(START[part] + PARTS[part].len - 0.02, u);
      else if (u >= LEN) {
        from = t;
        u = 0;
      }
      const i = START.findLastIndex((s) => u >= s);
      if (i !== part) show(i);
      const p = PARTS[i],
        k = u - START[i],
        wide = guests[0].offsetWidth,
        at =
          stand.getBoundingClientRect().left -
          win.getBoundingClientRect().left -
          wide * 0.72,
        away = -wide - 10;
      // Somebody comes with the voucher, hears that it isn't valid, and goes home without bread.
      guests.forEach((g, n) => {
        const here = p.who === n,
          back = here && !STILL && k > 0.85,
          x = STILL
            ? at
            : back
              ? lerp(at, away, ease((k - 0.85) / 0.6))
              : lerp(away * 0.4, at, ease(k / 0.42)),
          hop =
            !STILL && (back || k < 0.42) ? Math.abs(Math.sin(k * 16)) * 7 : 0;
        g.style.opacity = here ? 1 : 0;
        g.style.transform = `translate(${x.toFixed(1)}px, ${(-hop).toFixed(1)}px)`;
        g.toggleAttribute('data-back', back);
      });
      no.toggleAttribute(
        'data-on',
        p.is === 'day' && (STILL || (k > 0.36 && k < 1.15)),
      );
      if (p.is === 'eat' && !held && !STILL && k > 3) read(true);
      win.style.setProperty(
        '--sun',
        (
          {
            told: 0,
            found: clamp(k - 1.6) * 0.4,
            eat: STILL ? 1 : 0.4 + 0.6 * ease(k / 1.2),
          }[p.is] ?? 1
        ).toFixed(3),
      );
    },
  });
  buttons.forEach((b, i) => {
    b.onclick = () => {
      held = true;
      from = scene.t - START[i];
      show(i);
      scene.redraw();
    };
  });
  q('.bf__see').onclick = () => {
    held = true;
    read(true);
    two[0].focus({ preventScroll: true });
  };
  two.forEach((b, i) => {
    b.onclick = () => {
      held = true;
      press(two, i);
      set(ok, READY[i]);
    };
  });
}
