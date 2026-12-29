// The same portrait, every month: the same armchair, the same lamp, the same bow tie. Only the one in the chair is what he is this month, and
// that is more every time. In August the chair is empty, so the photographer asks you once. Then the picture is taken as always.
import { robot } from '../../scenes/always-on/parts.js';
import { head } from '../../scenes/markup.js';
import { STILL, ease, lerp, set, timeline } from '../../scenes/scene.js';

/** Month, how long he is, and how large that is in the picture. */
const MONTHS = [['April', '40 cm', 0.3], ['May', '90 cm', 0.52], ['June', '1.6 m', 0.82], ['July', '2.4 m', 1.04], ['August', '3.1 m', 1.34]], LAST = 4;
/** Seconds: a picture every half second, the empty chair, he comes, he sits, the flash, once more. */
const AT = { shot: 0.5, ask: 2.7, come: 5.6, sits: 6.8, flash: 7.4, end: 13 };
const CROC = `<svg class="hcr__c" viewBox="0 0 400 170" aria-hidden="true"><path d="M250 92c60-2 96 6 150-34-14 60-70 92-150 84z" fill="#4d9a57"/><g fill="#3b7d47"><path d="M176 60l12-20 13 18zM206 58l13-20 13 20zM238 62l14-18 11 22zM270 72l15-15 8 19zM302 78l15-14 5 16zM334 78l14-13 2 13z"/></g>
  <path d="M136 92c2-26 34-40 74-38 44 2 84 18 92 44 4 28-34 46-88 46-48 0-80-14-78-52z" fill="#5bb066"/><path d="M150 122c24 26 104 28 136-2-16 24-46 28-74 28-30 0-54-8-62-26z" fill="#d8e8a4"/><g class="hcr__legs" fill="#4d9a57"><path d="M160 124c-6 18-10 26-24 30-8 4-4 12 4 12h30c10-6 14-22 14-36zM252 128c0 16-4 22-14 26-8 4-4 12 4 12h30c10-6 10-24 6-40z"/></g>
  <path d="M182 74c0-26-22-42-46-40-8-12-30-12-32 4C76 44 34 60 12 74c-16 10-14 30 4 34 40 8 88 10 122 6 30-4 44-18 44-40z" fill="#5bb066"/><path d="M10 96c40 8 82 8 124-6" fill="none" stroke="#2f6a3b" stroke-width="4" stroke-linecap="round"/><path d="M24 98l5 9 6-7zM46 101l5 9 6-8zM68 102l5 9 6-9zM90 101l5 9 6-10zM112 97l5 9 6-11z" fill="#fff"/><circle cx="16" cy="78" r="3.500" fill="#2f6a3b"/><circle cx="121" cy="42" r="15" fill="#5bb066"/><circle cx="119" cy="42" r="10" fill="#fff8df"/><circle cx="116" cy="43" r="5" fill="#1d2a1c"/><ellipse cx="140" cy="84" rx="9" ry="6" fill="#f0a58d" opacity=".8"/>
  <path d="M168 104l-20-13v28zm0 0l20-13v28z" fill="#e2453c"/><circle cx="168" cy="104" r="6" fill="#a92c27"/></svg>`;
const ROOM = '<svg class="hcr__room" viewBox="0 0 250 290" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><path d="M0 0h250v290H0z" fill="var(--paper)"/><path d="M20 0v226M62 0v226M104 0v226M146 0v226M188 0v226M230 0v226" stroke="var(--stripe)" stroke-width="16"/><path d="M0 226h250v64H0z" fill="#a8704a"/><path d="M0 222h250v8H0z" fill="#fff3df"/><path d="M212 226V96" stroke="#6a4a37" stroke-width="5"/><path d="M196 228h32" stroke="#6a4a37" stroke-width="7" stroke-linecap="round"/><path d="M186 98l12-36h28l12 36z" fill="#ffe08a"/><path d="M62 254v14M170 254v14" stroke="#5d2f28" stroke-width="10" stroke-linecap="round"/><path d="M58 214v-74c0-26 20-34 58-34s58 8 58 34v74z" fill="#c9524c"/><path d="M52 196h128v60H52z" fill="#dc6a60"/><path d="M34 190c0-22 32-22 32 0v66H42q-8 0-8-8zM198 190c0-22-32-22-32 0v66h24q8 0 8-8z" fill="#b3423d"/></svg>';
const frame = ([month, long, size], i) => `<li style="--s:${size}" data-taken${i === LAST ? ' data-now' : ''}><div class="hcr__f">${ROOM}<i class="hcr__flash"></i></div>${CROC}<p><b>${month}</b><span>${long}</span></p></li>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'The same again, with this month’s&nbsp;numbers.', p: 'Run a job you liked for a new month, or let it come back by itself. It asks you once if something is&nbsp;missing.' })}
  <div class="hcr"><ul>${MONTHS.map(frame).join('')}</ul></div>
  <div class="hcr__say"><span class="hcr__by" aria-hidden="true"><i class="hcr__cam"><i></i></i>${robot('claude')}</span><p class="hcr__ask"><span>Lovely. The same again in September?</span></p><button type="button" class="act">Once more</button></div>`;

export function mount(el) {
  const stage = el.querySelector('.hcr'), frames = [...stage.querySelectorAll('li')], last = frames[LAST], croc = last.querySelector('.hcr__c'), long = last.querySelector('p span'), ask = el.querySelector('.hcr__ask'), words = ask.firstElementChild, button = el.querySelector('.hcr__say button');
  const TALK = { smile: 'Same smile as last month, please.', where: 'It’s August. Where is he?', wait: 'Hold still…', done: 'Lovely. The same again in September?' };
  let far = 0; const measure = () => { const r = last.getBoundingClientRect(); far = innerWidth - r.left + 40; }; measure(); addEventListener('resize', measure);
  const pose = (t) => {
    frames.forEach((f, i) => f.toggleAttribute('data-taken', i < LAST ? t > i * AT.shot + 0.15 : t > AT.sits));
    const u = ease((t - AT.come) / (AT.sits - AT.come)); croc.style.transform = `translateX(${(lerp(far, 0, u)).toFixed(1)}px) rotate(${(u > 0 && u < 1 ? Math.sin(t * 16) * 2.2 : 0).toFixed(2)}deg) scale(var(--s))`; croc.style.opacity = t < AT.come ? 0 : 1;
    stage.toggleAttribute('data-flash', t > AT.flash && t < AT.flash + 0.16); set(long, t > AT.flash ? MONTHS[LAST][1] : '\u2009');
    ask.dataset.is = t > AT.ask && t < AT.come ? 'where' : ''; set(words, t < AT.ask ? TALK.smile : t < AT.come ? TALK.where : t < AT.flash ? TALK.wait : TALK.done); set(button, t > AT.flash ? 'Once more' : 'Call him'); button.toggleAttribute('data-wants', t > AT.ask && t < AT.come);
  };
  const scene = timeline({ el: stage, len: AT.end, still: AT.end - 0.1, frame: pose });
  // Called before the photographer has asked, he comes at once; called when he is sitting there, the month begins again.
  button.onclick = () => { ask.setAttribute('aria-live', 'polite'); scene.t = STILL ? (scene.t < AT.come ? AT.end - 0.1 : AT.ask + 0.1) : scene.t < AT.come ? AT.come : AT.ask + 0.01; scene.redraw(); };
}
