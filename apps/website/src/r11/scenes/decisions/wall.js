// "Which way up?" An agent holds a picture over its head with trembling arms, in the middle of a wall of pictures from edge to edge. You don't
// know either. So you ask somebody who might: press one of them. Either they tell you and you pass it on, or they may say it themselves. The
// picture goes round, and only then you see what it is.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, robot } from './parts.js';

/** Who can be asked: what they say to you, and what they say when they may answer. */
const WHO = [
  { name: 'Priya', art: person('priya', { full: true }), tells: 'That’s a boat. Turn it round!', gets: 'Priya sees the question and your line, not your chats.' },
  { name: 'A session', art: robot('codex'), tells: 'Water belongs at the bottom.', gets: 'A session reads the question. It knows its own chat.' },
  { name: 'A Bot', art: robot('opencode'), tells: 'We hung one like it in May.', gets: 'A Bot reads the question and what it can already open.' },
];
const MODES = ['I send the answer', 'They may answer it'], ASK = 'Which way up?', ANSWER = 'The other way round.', AH = 'Ah. A boat.';
const LINES = [...WHO.map((w) => `${w.gets} Nothing goes out before you send it.`), ...WHO.map((w) => `${w.name} answers for you. You see what was said, and you can still answer yourself.`)];

/** The picture as it hangs right: sea below, two sails, a low sun. The other way round it could be anything. */
const BOAT = '<svg viewBox="0 0 240 180" aria-hidden="true"><path d="M0 0h240v180H0z" fill="#7d4a2a"/><path d="M9 9h222v162H9z" fill="#fbf3e0"/><g transform="translate(16 16)"><path d="M0 0h208v148H0z" fill="#ffd9a8"/><circle cx="166" cy="42" r="21" fill="#ef6a4c"/><path d="M98 14v78H44z" fill="#fff"/><path d="M106 26v66h42z" fill="#2f73b8"/><path d="M40 98h122l-18 24H60z" fill="#c23b3b"/><path d="M0 116q13-11 26 0t26 0 26 0 26 0 26 0 26 0 26 0 26 0v32H0z" fill="#1f6f8c"/><path d="M0 132q13-9 26 0t26 0 26 0 26 0 26 0 26 0 26 0 26 0v16H0z" fill="#174f68"/></g></svg>';
/** The rest of the wall, seen from the middle: each picture's place, its frame, and what is in it. */
const ART = [
  '<path d="M0 0h100v100H0z" fill="#22405c"/><circle cx="50" cy="42" r="22" fill="#ffe7a3"/><path d="M0 76l30-24 24 18 20-12 26 22v20H0z" fill="#11263a"/>',
  '<path d="M0 0h100v100H0z" fill="#f3d3cd"/><path d="M36 46h28l7 40H29z" fill="#a34a33"/><path d="M50 46V20M50 34q-18-2-18-18 18 2 18 18zM50 28q16-2 16-18-16 2-16 18z" fill="#4c8a55" stroke="#4c8a55" stroke-width="3"/>',
  '<path d="M0 0h100v100H0z" fill="#e9e2cf"/><circle cx="40" cy="48" r="26" fill="#2f73b8"/><path d="M34 82l36-64 14 68z" fill="#ef6a4c"/><path d="M12 22h30" stroke="#1d1a18" stroke-width="7"/>',
  '<path d="M0 0h100v100H0z" fill="#c8d9b6"/><path d="M50 88q-30 0-30-30 0-26 30-34 30 8 30 34 0 30-30 30z" fill="#d8573b"/><path d="M50 26q2-12 14-16" fill="none" stroke="#4f6b33" stroke-width="6"/>',
];
const FRAMES = [[-1180, 60, 150, 0], [-990, 120, 108, 1], [-840, 46, 134, 2], [-680, 132, 112, 3], [-520, 52, 124, 1], [250, 40, 96, 3], [392, 62, 118, 0], [560, 34, 142, 2], [744, 112, 110, 1], [890, 50, 138, 3], [1070, 96, 120, 0]];
const WALL = `<svg class="wl-bg" viewBox="-1300 0 2600 500" aria-hidden="true"><path d="M-1300 396h2600v104h-2600z" fill="var(--floor)"/><path d="M-1300 366h2600v30h-2600z" fill="var(--skirt)"/>${FRAMES.map(([x, y, w, a], i) => `<g transform="translate(${x} ${y}) rotate(${i === 3 ? 4 : 0} ${w / 2} 0)"><path d="M${w * 0.3} 0l${w * 0.2}-15 ${w * 0.2} 15" fill="none" stroke="var(--wire)" stroke-width="2.500"/><rect width="${w}" height="${w}" fill="${['#5b3a26', '#d9a441', '#2c2a33', '#f7f2e6'][(i + a) % 4]}"/><svg x="8" y="8" width="${w - 16}" height="${w - 16}" viewBox="0 0 100 100">${ART[a]}</svg></g>`).join('')}</svg>`;

export const html = `<div class="wl" data-who="0"><div class="wl__s">${WALL}<div class="wl__w">
    <div class="wl__b" aria-hidden="true"><i class="wl__r">${robot('claude')}</i><svg class="wl__arms" viewBox="0 0 240 120"><path d="M88 104Q46 96 44 34M152 104q42-8 44-70" fill="none" stroke="#e5794e" stroke-width="13" stroke-linecap="round"/></svg><i class="wl__p">${BOAT}</i><svg class="wl__hands" viewBox="0 0 240 40"><path d="M36 24v-9q8-8 16 0v9zM188 24v-9q8-8 16 0v9z" fill="#2c2f45" stroke="#2c2f45" stroke-width="6" stroke-linejoin="round"/></svg></div><p class="wl__q">${ASK}</p>
    <div class="wl__me"><i aria-hidden="true">${person('maya', { full: true })}</i><b>You</b></div><p class="wl__say" data-on>${AH}</p><p class="wl__tip" style="--at:0">${WHO[0].tells}</p>
    <div class="wl__c" role="group" aria-label="Who to ask">${WHO.map((w, i) => `<button type="button" aria-pressed="${!i}" style="--at:${i}"><i aria-hidden="true">${w.art}</i><b>${w.name}</b></button>`).join('')}</div></div></div>
  ${keys('Who sends the answer', MODES)}<p class="dc-t ed-reserve"><span aria-live="polite">${LINES[0]}</span>${reserveHTML(LINES)}</p></div>`;

/** Seconds: they tell it, you (or they) pass it on, the picture turns, everybody sees it, and the next one begins. */
const TELLS = 1, PASS = [2.5, 1], TURN = [3.3, 2], NEXT = [7.2, 5.8];
export function mount(host) {
  const el = host.querySelector('.wl'), $ = (s) => el.querySelector(s), bot = $('.wl__r'), arms = el.querySelectorAll('.wl__arms, .wl__hands'), pic = $('.wl__p'), asks = $('.wl__q'), says = $('.wl__say'), tip = $('.wl__tip'), crowd = [...el.querySelectorAll('.wl__c button')], modes = [...el.querySelectorAll('.dc-keys button')], told = $('.dc-t span');
  let who = 0, mode = 0, at = STILL ? 99 : 0, held = false;
  const show = () => { press(crowd, who); press(modes, mode); set(told, LINES[who + mode * WHO.length]); tip.style.setProperty('--at', who); el.dataset.who = who; };
  const again = () => { at = STILL ? 99 : 0; show(); };
  crowd.forEach((b, i) => { b.onclick = () => { held = true; who = i; again(); scene.redraw(); }; });
  modes.forEach((b, i) => { b.onclick = () => { held = true; mode = i; again(); scene.redraw(); }; });
  const scene = timeline({ el, frame(t, dt) {
    at += dt; if (!STILL && at > NEXT[mode] + (held ? 2.5 : 0)) { if (!held) { who = (who + 1) % WHO.length; if (!who) mode = 1 - mode; } again(); }
    const k = ease((at - TURN[mode]) / 0.75), done = at > TURN[mode] + 0.7, tired = done ? 0 : clamp(at / 2, 0.3, 1);
    const shake = STILL ? 0 : Math.sin(t * 34) * 1.5 * tired;
    pic.style.transform = `translate(${shake.toFixed(1)}px, ${(done ? 0 : -Math.sin(k * Math.PI) * 26).toFixed(1)}px) rotate(${(180 + k * 180 + (done ? Math.sin(t * 1.5) * 0.8 : shake * 0.7)).toFixed(2)}deg)`;
    arms.forEach((a) => { a.style.transform = `translateX(${shake.toFixed(1)}px)`; });
    bot.style.transform = `translateX(${(shake * 0.6).toFixed(1)}px)`;
    asks.toggleAttribute('data-on', !done);
    tip.toggleAttribute('data-on', at > TELLS && !(done && mode)); set(tip, mode && at > TELLS ? ANSWER : WHO[who].tells);
    const mine = !mode && at > PASS[0] && !done; says.toggleAttribute('data-on', mine || done); set(says, done ? AH : mine ? ANSWER : says.textContent);
    crowd.forEach((b, i) => { b.firstElementChild.style.transform = i === who && at > TELLS && at < TELLS + 0.5 ? `translateY(${(-Math.sin(((at - TELLS) / 0.5) * Math.PI) * 13).toFixed(1)}px)` : ''; });
  } });
  show();
}
