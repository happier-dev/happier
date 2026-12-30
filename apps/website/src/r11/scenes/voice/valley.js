// A valley at sunrise and one composer in it. Dictate, and your words fly across, come back as an echo and land in your draft, word for
// word. Start a Voice conversation, and somebody on the other side answers. Mute and hang up work as in the app.
import { head as auiHead, icon, mark as auiMark } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, run, set } from '../scene.js';
import { END, MIC, keys, paintVoice, person, voice } from './parts.js';

const WORDS = 'The settings modal still flickers on the narrow layout. Check the resize test at 390 pixels before you commit.'.split(' ');
const EMPTY = 'Message this session…', SESSION = 'Fix settings modal remount';
/** The conversation: who says it, for how many seconds, and what the call shows meanwhile. */
const TALK = [
  { by: 'you', for: 2.6, state: 'Listening', text: 'Did the resize test pass on the narrow layout?' }, { by: 'work', for: 1.7, state: 'Working', text: `Asked ${SESSION} for its status` },
  { by: 'voice', for: 4.4, state: 'Speaking', text: 'It passes at 390 and 1440 pixels. The modal is keyed by route now, so resizing keeps its state. Want a pull request?' }, { by: 'you', for: 2.2, state: 'Listening', text: 'Yes, once the full suite passes.' },
  { by: 'voice', for: 3.4, state: 'Speaking', text: 'Done. It opens a pull request when the full suite passes.' },
];
const NOTE = {
  dictate: 'Tap the microphone in the composer and speak. Your words appear in the draft as you talk.', dictated: 'The text is in your draft. Fix a word, add a file, then press Send when you are ready. Nothing was sent.',
  listening: 'Voice is listening. The dot moves only when your microphone hears you.', asking: 'Voice asks the session for its status instead of guessing.', speaking: 'The answer is spoken aloud. Start talking any time to interrupt it.',
  unmuted: 'Listening again.', kept: 'Spoken turns stay in the session or Voice History. Mute pauses your microphone; End finishes the call.', muted: 'Muted. Voice keeps the call open but stops listening until you unmute.', ended: 'Call ended. Work Voice already started keeps running, and the transcript stays in the session.',
};
const TURN_NOTE = ['listening', 'asking', 'speaking', 'listening', 'kept'];
const TALKED = TALK.reduce((n, x) => n + x.for, 0);
/** Seconds: between two words, across the valley, and back. */
const GAP = 0.21, OVER = 1.15, HOME = 1.25, SPOKEN = WORDS.length * GAP + OVER + HOME;

const ridge = (cls, d) => `<svg class="vva__h vva__h--${cls}" viewBox="0 0 1600 400" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg>`;
export const html = `<div class="vva" data-mode="dictate"><div class="vva__s"><i class="vva__sun"></i>
    ${ridge('far', 'M0 190L150 110 260 170 400 60 540 180 660 120 790 200 930 90 1060 180 1190 70 1330 170 1460 100 1600 180V400H0z')}${ridge('mid', 'M0 210Q160 150 330 230T700 300Q860 330 1000 260T1330 190Q1480 160 1600 220V400H0z')}
    ${ridge('left', 'M0 60L250 70Q330 74 348 120L372 190Q400 262 520 312T800 400H0z')}${ridge('right', 'M1600 70L1330 74Q1262 78 1244 128L1222 200Q1190 276 1080 322T800 400H1600z')}
    <canvas aria-hidden="true"></canvas><div class="vva__me">${person('#e9573f')}</div><div class="vva__it">${voice(84)}<b>Voice</b></div>
    <p class="vva__y"></p><p class="vva__a"></p></div>
  <div class="vva__c"><figure class="aui" aria-label="A Happier session with its composer and live Voice controls">${auiHead({ mark: 'm:claude', title: SESSION, sub: 'happier · MacBook Pro', pill: { tone: 'work', text: 'Working' } })}
      <div class="vva__i" inert>${voice(30)}<span><b><span data-state>Listening</span> <small data-time>0:04</small></b><small data-line></small></span><button type="button" data-mute aria-pressed="false" aria-label="Mute">${MIC}</button><button type="button" data-end aria-label="End">${END}</button></div>
      <div class="vva__d"><p class="ed-reserve"><span data-draft>${WORDS.join(' ')}</span>${reserveHTML([WORDS.join(' ')])}</p><p><span>${icon('laptop', 14)}MacBook Pro</span><span>${auiMark('claude', 14)}Opus 5.5</span><i class="vva__send">${icon('arrowUp', 15)}</i></p></div></figure>
    ${keys('Two ways to talk', [`${MIC}Dictation`, `${voice(18)}Voice conversation`])}<p class="vva__n ed-reserve"><span aria-live="polite">${NOTE.dictated}</span>${reserveHTML(Object.values(NOTE))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.vva'), q = (s) => el.querySelector(s), canvas = q('canvas'), [mic, call] = el.querySelectorAll('.v-keys button'), draft = q('[data-draft]'), island = q('.vva__i'), note = q('.vva__n span'), mine = q('.vva__y'), theirs = q('.vva__a'), mute = q('[data-mute]'), end = q('[data-end]');
  let mode = 'dictate', start = 0, now = 0, landed = -1, turn = -1, muted = false, over = false, held = false, at = null, font = '';
  paintVoice(el);
  const say = (key) => set(note, NOTE[key]);
  const go = (next) => { mode = next; start = now; landed = turn = -1; muted = over = false; el.dataset.mode = next; press([mic, call], next === 'dictate' ? 0 : 1); island.inert = next !== 'talk'; mute.setAttribute('aria-pressed', 'false'); mine.textContent = theirs.textContent = ''; el.removeAttribute('data-over'); set(draft, EMPTY); draft.removeAttribute('data-full'); };
  /** Your words across the valley: over to the far side, and back again into the draft. */
  function echo(c, t) {
    const n = STILL ? WORDS.length : clamp(Math.floor((t + 0.1 - OVER - HOME) / GAP) + 1, 0, WORDS.length); if (n !== landed) { landed = n; set(draft, n ? WORDS.slice(0, n).join(' ') : EMPTY); draft.toggleAttribute('data-full', n > 0); } say(t > SPOKEN + 0.6 || STILL ? 'dictated' : 'dictate');
    c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle'; if (STILL) return;
    WORDS.forEach((word, i) => {
      const u = t + 0.1 - i * GAP; if (u < 0 || u > OVER + HOME) return; const back = u > OVER, k = back ? (u - OVER) / HOME : u / OVER, [a, b] = back ? [at.it, at.draft] : [at.me, at.it];
      const x = lerp(a[0], b[0], k), y = lerp(a[1], b[1], back ? k * k : k) - Math.sin(k * Math.PI) * (back ? 24 : at.up) + Math.sin(i * 2.4) * 16 * Math.sin(k * Math.PI);
      c.globalAlpha = back ? 0.62 * (1 - ease((k - 0.86) / 0.14)) : ease(k * 5) * (1 - 0.35 * k); c.fillStyle = back ? '#ffd9c2' : '#fff'; c.fillText(word, x, y);
    }); c.globalAlpha = 1;
  }
  /** Somebody answers: what you say goes over, what Voice says comes back. */
  function talk(c, t) {
    if (over) return; let i = 0, from = 0.4; while (i < TALK.length - 1 && t > from + TALK[i].for) { from += TALK[i].for; i += 1; } if (STILL) i = TALK.length - 1;
    const x = TALK[i], u = t - from; set(q('[data-time]'), `0:${String(Math.min(59, 4 + Math.floor(STILL ? 14 : t))).padStart(2, '0')}`);
    if (i !== turn) { turn = i; if (x.by === 'you') { mine.textContent = `“${x.text}”`; theirs.textContent = ''; } else if (x.by === 'voice') theirs.textContent = `“${x.text}”`; if (STILL) mine.textContent = `“${TALK[i - 1].text}”`; el.dataset.by = x.by; set(q('[data-line]'), x.by === 'work' ? x.text : `“${x.text}”`); set(q('[data-state]'), muted ? 'Muted' : x.state); if (!muted) say(TURN_NOTE[i]); }
    if (x.by === 'work' || u > x.for - 0.3 || STILL || (muted && x.by === 'you')) return;
    const out = x.by === 'you', a = out ? at.me : at.it, b = out ? at.it : at.me, far = Math.hypot(b[0] - a[0], b[1] - a[1]), angle = Math.atan2(b[1] - a[1], b[0] - a[0]); c.lineWidth = 2.4; c.lineCap = 'round'; c.strokeStyle = out ? '#fff' : '#ffc27a';
    for (let r = 0; r < 7; r++) { const v = u * 0.6 - r / 7, k = v % 1; if (v < 0) continue; c.globalAlpha = 0.6 * Math.sin(k * Math.PI); c.beginPath(); c.arc(a[0], a[1], 34 + far * k * 0.86, angle - 0.13, angle + 0.13); c.stroke(); } c.globalAlpha = 1;
  }
  const scene = {
    el, canvas, still: 40, threshold: 0.25,
    layout(w, h, phone) { const box = canvas.getBoundingClientRect(), mid = (n, kx, ky) => { const r = n.getBoundingClientRect(); return [r.left - box.left + r.width * kx, r.top - box.top + r.height * ky]; }; at = { me: mid(q('.vva__me svg'), 1, 0.2), it: mid(q('.vva__it canvas'), -0.2, 0.5), draft: [w / 2, h + 20], up: phone ? 30 : 74 }; font = `500 ${phone ? 15 : 20}px ${getComputedStyle(el).fontFamily}`; },
    frame(c, time) { now = time; const t = time - start; if (!STILL && !held && t > (mode === 'dictate' ? SPOKEN + 4 : TALKED + 5)) { go(mode === 'dictate' ? 'talk' : 'dictate'); return; } (mode === 'dictate' ? echo : talk)(c, t); },
  };
  const choose = (next) => { held = true; go(next); scene.redraw(); };
  mic.onclick = () => choose('dictate'); call.onclick = () => choose('talk');
  mute.onclick = () => { held = true; muted = !muted; mute.setAttribute('aria-pressed', String(muted)); mute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute'); set(q('[data-state]'), muted ? 'Muted' : TALK[Math.max(0, turn)].state); say(muted ? 'muted' : 'unmuted'); el.toggleAttribute('data-muted', muted); };
  end.onclick = () => { held = true; over = true; island.inert = true; mine.textContent = theirs.textContent = ''; el.toggleAttribute('data-over', true); say('ended'); };
  if (!STILL) go('dictate');
  return run(scene);
}
