// A job interview. You wrote one sentence, and somebody small sits on the big chair. It isn't asked where it sees itself in five years: it
// gets one real question. The first answer shows what your sentence forgot, you add it, and it answers again. Only then do you keep it.
import { facts } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, isDark, press, set, timeline, typed } from '../scene.js';

/** The four starts for people who don't write code: your sentence, a real question, the answer it gives, what you add, and the answer after that. */
const JOBS = [
  { id: 'remy', key: 'Answer customers', wish: 'Answer my customers. Keep it short.', who: 'A customer asks', ask: 'Are you open on Monday?', first: 'No.', add: 'But friendly!', then: 'Not on Mondays, sorry! From Tuesday at seven the ovens are on again.' },
  { id: 'quill', key: 'Morning summary', wish: 'Tell me every morning what’s going on.', who: 'You ask', ask: 'What’s on today?', first: 'Forty-one things. Number one: …', add: 'Three at most.', then: 'Two orders to pack, and the flour comes at ten. That’s all.' },
  { id: 'kit', key: 'Keep an eye on my shop', wish: 'Keep an eye on my shop.', who: 'You ask', ask: 'Is everything all right?', first: 'The logo is two pixels too low.', add: 'Only what customers notice.', then: 'The order button hasn’t worked on phones since 8:10. The rest is fine.' },
  { id: 'olive', key: 'Tidy my notes', wish: 'Tidy my notes.', who: 'You ask', ask: 'Where’s Grandma’s bread?', first: 'All 214 notes are sorted. By length.', add: 'So that I find things.', then: 'Under Recipes. Until today it was called “untitled 7”.' },
];
const WAITING = ['cleo', 'atlas', 'fern', 'juno', 'echo', 'penny', 'otto', 'nova', 'tilde', 'basil', 'pip', 'iris', 'wren', 'dot'];
const OPEN = 'Not kept yet, and nothing was sent to anybody.', KEPT = 'It’s yours. Give it a name and a face next.', AT = { ask: 0.7, first: 1.7, pen: 3.7, then: 4.8, end: 11 };

export const html = `<div class="iv" data-ready><div class="iv__a"><canvas aria-hidden="true"></canvas>
    <div class="iv__p"><small>What should it take care of?</small><p class="ed-reserve"><span data-iv="wish">${JOBS[0].wish}</span>${reserveHTML(JOBS.map((j) => j.wish))}</p><p class="iv__pen ed-reserve"><span data-iv="add">${JOBS[0].add}</span>${reserveHTML(JOBS.map((j) => j.add))}</p></div><i class="iv__c"></i>
    <div class="iv__t"><p class="iv__no"><s>Where do you see yourself in five years?</s></p><p class="iv__q" data-on><small data-iv="who">${JOBS[0].who}</small><b data-iv="ask">${JOBS[0].ask}</b></p><p class="iv__r ed-reserve" data-on><span data-iv="reply" aria-live="polite">${JOBS[0].then}</span>${reserveHTML(JOBS.flatMap((j) => [j.first, j.then]))}</p><button type="button" class="go">Keep it</button></div></div>
  <div class="iv__k" role="group" aria-label="What should it take care of?">${JOBS.map((j, i) => `<button type="button" aria-pressed="${!i}">${j.key}</button>`).join('')}</div>
  <p class="iv__s ed-reserve"><span aria-live="polite">${OPEN}</span>${reserveHTML([OPEN, KEPT])}</p>
  ${facts([['Change a word, ask again', 'It answers a real question before anything is kept. Not quite right? Change your sentence and see what it says then.'], ['Look inside first', 'What it does first, which skills it has, what it may use and which rules it knows. Whatever it would do by itself is off until you switch it on.'], ['No technical questions', 'The window asks for a sentence, not for a computer, an agent or permissions.'], ['The first message is written', 'Send it as it is or change it. What the Bot still needs, a mailbox for example, comes as a card you press.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.iv'), area = el.querySelector('.iv__a'), seat = el.querySelector('.iv__c'), part = (n) => el.querySelector(`[data-iv="${n}"]`), [wish, add, who, ask, reply] = ['wish', 'add', 'who', 'ask', 'reply'].map(part), question = el.querySelector('.iv__q'), answer = el.querySelector('.iv__r'), keep = el.querySelector('.go'), keys = [...el.querySelectorAll('.iv__k button')], says = el.querySelector('.iv__s > span');
  let now = 0, since = 0, kept = -1, held = false, at = 0;
  import('./pixels.js').then(({ bot, hop, rehearse, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } }), c = me.c;
    const place = () => { at = spot(area, me, seat).x; };
    /** The room: a warm wall, a strip of wood to keep the chairs off it, and a floor. */
    function room() {
      const dark = isDark(), y = me.H - 16; me.box(0, y, me.W, 16, dark ? '#4a3526' : '#c79a6b'); me.box(0, y, me.W, 1, dark ? '#5f4632' : '#dcb488'); for (let x = 0; x < me.W; x += 34) me.box(x + ((x / 34) % 2) * 9, y + 6, 20, 1, dark ? '#3d2b1f' : '#b58657');
      me.box(0, y - 4, me.W, 4, dark ? '#6b4f3a' : '#fff6e6'); me.box(0, y - 30, me.W, 3, dark ? '#4e3a31' : '#e2c5a0'); return y;
    }
    /** One of the plastic chairs along the wall, and whoever waits on it. Now and then somebody looks across. */
    function chair(x, y, i, t) { const hue = ['#4f9a94', '#e0793f', '#6d79d8', '#d9a13b'][i % 4]; me.box(x - 11, y - 28, 22, 16, hue); me.box(x - 13, y - 13, 26, 3, hue); me.box(x - 11, y - 10, 2, 13, '#8b95a5'); me.box(x + 9, y - 10, 2, 13, '#8b95a5'); const look = x < at ? 0.4 : -0.4; bot(c, WAITING[i % WAITING.length], { x, y: y - 11, yaw: hash(i, 4) + Math.sin(t * 0.5 + i * 1.7) * 0.6 > 0.35 ? look : 0 }); }
    /** The big one, made for somebody three times the size. */
    function throne(x, y, turn) { const d = Math.round(turn); me.box(x - 30 + d, y - 78, 60, 56, '#7a2f35'); me.box(x - 26 + d, y - 82, 52, 4, '#7a2f35'); me.box(x - 25 + d, y - 73, 50, 46, '#933c43'); for (const dx of [-13, 1, 14]) for (const dy of [-62, -46]) me.box(x + dx + d, y + dy, 2, 2, '#5f2228'); me.box(x - 35 + d, y - 40, 8, 18, '#5f2228'); me.box(x + 27 + d, y - 40, 8, 18, '#5f2228'); me.box(x - 33, y - 24, 66, 10, '#a34a50'); me.box(x - 33, y - 16, 66, 3, '#5f2228'); me.box(x - 3, y - 13, 6, 12, '#59616e'); me.box(x - 22, y - 2, 44, 3, '#59616e'); for (const dx of [-22, -3, 18]) me.box(x + dx, y + 1, 5, 4, '#2c323c'); }
    place(); scene = timeline({ el: area, still: 6, frame(t) {
      if (!me.W) return; const job = JOBS[now], s = STILL ? 20 : t - since, done = kept >= 0, glad = done ? t - kept : -1; if (!STILL && !held && s > AT.end) { choose((now + 1) % JOBS.length); return; }
      if (!STILL) { typed(add, job.add, (s - AT.pen) / 0.7); const second = s >= AT.then, said = s < AT.first ? '' : second ? job.then : s < AT.pen + 0.6 ? job.first : ''; if (said) set(reply, said); answer.toggleAttribute('data-on', !!said); question.toggleAttribute('data-on', s > AT.ask); el.toggleAttribute('data-ready', second || done); }
      me.clear(); const y = room(); for (let i = 0, x = 24; x < me.W; x += 46, i++) if (Math.abs(x - at) > 62) chair(x, y, i, t);
      const come = STILL ? 1 : clamp((s + 0.35) / 0.6), up = ease(come), jump = come < 1 ? 4 * up * (1 - up) * 26 : 0, talk = !STILL && ((s > AT.first && s < AT.first + 1) || (s > AT.then && s < AT.then + 1.8)); throne(at, y + 6, done && glad < 1 ? Math.sin(glad * 12) * 2 * (1 - glad) : 0);
      bot(c, job.id, { x: at - (1 - up) * 70, y: y + 2 - up * 19, mood: done && glad < 1.9 ? 'done' : talk ? 'working' : s < AT.first && s > AT.ask ? 'needsYou' : 'quiet', t: done && glad < 1.9 ? glad * 1000 : t * 1600, yaw: come < 1 ? 0.4 : 0.2, lift: jump, ...(done && !STILL ? hop(glad, 9) : {}) });
    } });
    const choose = (i) => { now = i; since = scene.t; kept = -1; press(keys, i); const j = JOBS[i]; set(wish, j.wish); set(who, j.who); set(ask, j.ask); set(says, OPEN); keep.textContent = 'Keep it'; if (STILL) { set(add, j.add); set(reply, j.then); } scene.redraw(); };
    keys.forEach((k, i) => { k.onclick = () => { held = true; choose(i); }; });
    keep.onclick = () => { held = true; if (kept >= 0) return; if (scene.t - since < AT.then) since = scene.t - AT.then; kept = scene.t; keep.textContent = 'Kept'; set(says, KEPT); scene.redraw(); };
    if (!STILL) rehearse(JOBS.flatMap((j) => [[j.id, 'quiet', 0.2, 0], [j.id, 'working', 0.2, 0], [j.id, 'working', 0.2, 450], [j.id, 'needsYou', 0.2, 0]])); choose(0);
  });
}
