// One sentence across the screen. Its words come apart, each becomes a step, and threads of work run through them from edge to edge
// until they reach the one step that is yours. The first phrase is when it starts, the rest is what it does.
import { mark } from '../markup.js';
import { STILL, clamp, ease, ink, lerp, press, run, set, typed } from '../scene.js';
import { sign } from './signs.js';
import { tone } from './tone.js';

/** A sentence is five phrases: when, one step, three agents at once, one step, you. Each has the words that become its title, who does it and what comes out. */
const SENTENCES = [
  { pick: 'Every Friday', yes: 'Publish them', done: 'Published. See you next Friday.', steps: [
    ['Every Friday at four,', '', 'Starts by itself', 'Friday, 16:00'],
    ['run every check,', 'command', 'A command, no agent needed', '3 things are broken'],
    ['fix what’s broken,', ['codex', 'claude', 'opencode'], 'Three agents, one fix each', 'All three fixed'],
    ['write the release notes', 'antigravity', 'Antigravity writes them', 'Version 2.4 is ready'],
    ['and wait for my yes.', 'you', 'Nothing goes out without you', 'Waiting for you']] },
  { pick: 'When a check fails', yes: 'Merge it', done: 'Merged. The check is green again.', steps: [
    ['When a check fails,', '', 'Starts on every red check', 'Checkout tests, 14:02'],
    ['find out why,', 'codex', 'Codex reads the log', 'The cart empties too early'],
    ['try three ways to fix it,', ['claude', 'antigravity', 'codex'], 'Three agents, three copies', 'Three fixes to compare'],
    ['keep the best one', 'claude', 'Claude compares all three', 'The smallest one passed'],
    ['and ask before you merge.', 'you', 'Nothing is merged without you', 'Waiting for you']] },
  { pick: 'Just this once', yes: 'Looks good', done: 'Done. One pull request, all in one place.', steps: [
    ['Just this once,', '', 'Starts when you ask', 'From your session'],
    ['list every old page,', 'antigravity', 'Antigravity goes through them', '36 pages found'],
    ['move them side by side,', ['claude', 'codex', 'claude'], 'Three agents share the pages', '36 pages moved'],
    ['test each one', 'code', 'Your own code opens each page', 'All 36 work'],
    ['and show me the result.', 'you', 'You see it before anyone else', 'Waiting for you']] },
];
const FLY = 3, B = 4.3, AUTO = B + 17; // the words take off, the work begins, somebody pressed
/** When each step starts and is done, in seconds after the work begins. */
const RUNS = [[0.5, 1], [1.8, 3.6], [4.3, 7.4], [8.3, 10.2], [10.9, Infinity]], FAN = [6, 7.4, 5.2];

const node = (who, yes) => (who === 'you' ? `<button type="button" class="go">${yes}</button>` : (who ? [who].flat() : ['clock']).map((id) => (id === 'clock' ? '<canvas data-dot-icon="clock" data-size="34" aria-hidden="true"></canvas>' : id === 'command' || id === 'code' ? sign(id) : mark(id))).join(''));
const stepsOf = (s) => s.steps.map(([words, who, doing, out], i) => `<li data-s="${i < 4 ? 'done' : 'you'}"><b>${words.replace(/[,.]$/, '')}</b><span class="sp__n${Array.isArray(who) ? ' sp__n--3' : ''}">${node(who, s.yes)}</span><p>${doing}<em>${out}</em></p></li>`).join('');

export const html = `<div class="sp"><canvas class="sp__c" aria-hidden="true"></canvas><p class="sp__q" aria-hidden="true">${SENTENCES[0].steps.map(([words]) => `<span>${words}</span> `).join('')}</p>
  <p class="sp__p"><span><b>When it starts</b></span><span><b>What it does</b></span></p>
  <ol>${stepsOf(SENTENCES[0])}</ol>
  <div class="sp__k" role="group" aria-label="Say something else">${SENTENCES.map((s, i) => `<button type="button" aria-pressed="${!i}">${s.pick}</button>`).join('')}</div></div>`;

export function mount(host, paintIcons) {
  const el = host.querySelector('.sp'), canvas = el.querySelector('.sp__c'), quote = el.querySelector('.sp__q'), words = [...quote.children], list = el.querySelector('ol'), labels = el.querySelector('.sp__p'), picks = [...el.querySelectorAll('.sp__k button')];
  let now = 0, said = 0, items = [], ends = [], W = 0, H = 0, down = false, at = [], mid = 0, fan = [];

  /** Where the threads run: along the page through the middle of each step, or down it on a phone. */
  function measure() {
    const box = canvas.getBoundingClientRect(), centre = (n) => { const r = n.getBoundingClientRect(), x = r.x + r.width / 2 - box.x, y = r.y + r.height / 2 - box.y; return down ? [y, x] : [x, y]; };
    const nodes = items.map((n) => n.querySelector('.sp__n')), marks = [...nodes[2].children].map(centre); at = nodes.map((n) => centre(n)[0]); mid = marks[1][1]; fan = marks.map((m) => m[1] - mid);
    words.forEach((w) => { w.style.transform = 'none'; });
    ends = words.map((w, i) => { const from = w.getBoundingClientRect(), to = items[i].querySelector('b'), r = to.getBoundingClientRect(), k = parseFloat(getComputedStyle(to).fontSize) / parseFloat(getComputedStyle(w).fontSize); return [r.x - from.x, r.y - from.y, k, from.y]; });
    // Who is nearest to where it goes leaves first, line by line, so no phrase flies through another.
    const rows = [...new Set(ends.map((e) => e[3]))], turn = ([x, y, , top], i) => (y > 0 ? -1 : 1) * rows.indexOf(top) * 20 + (x < 0 ? i : 10 - i);
    const order = ends.map((e, i) => i).sort((a, b) => turn(ends[a], a) - turn(ends[b], b)); let wait = 0;
    order.forEach((i, n) => { if (n) wait += ends[order[n - 1]][3] === ends[i][3] ? 0.07 : down ? 0.18 : 0.32; ends[i][4] = wait; });
  }
  function say(i) {
    now = i; said = 0; press(picks, i); const s = SENTENCES[i];
    words.forEach((w, k) => { w.typedAt = -1; w.textContent = s.steps[k][0]; }); list.innerHTML = stepsOf(s); paintIcons(list); items = [...list.children];
    items[4].querySelector('button').onclick = () => { said = Math.max(shownAt, B + 10.9); scene.redraw(); };
    if (W) measure();
  }

  /** How far the work has come in one of the three lanes, in pixels along the threads. */
  const front = (lane, t) => {
    const end = (down ? H : W) + 30, go = [[0, -30], [0.5, at[0]], [1, at[0]], [1.8, at[1]], [3.6, at[1]], [4.3, at[2]], [FAN[lane], at[2]], [FAN[lane] + 0.8, at[3]], [10.2, at[3]], [10.9, at[4]]];
    if (said) go.push([said - B, at[4]], [said - B + 0.9, end]);
    let i = 0; while (i < go.length - 1 && t > go[i + 1][0]) i++; if (i === go.length - 1) return go[i][1];
    return lerp(go[i][1], go[i + 1][1], ease((t - go[i][0]) / (go[i + 1][0] - go[i][0])));
  };
  let shownAt = 0;
  const scene = {
    el, canvas, threshold: 0.12, still: B + 12,
    async layout(w, h, phone) { W = w; H = h; down = phone; measure(); },
    frame(c, t) {
      shownAt = t; const s = SENTENCES[now];
      if (!STILL && !said && t > AUTO) said = t;
      if (!STILL && said && t > said + 5) { scene.restart(); say((now + 1) % SENTENCES.length); return; }
      const out = said && !STILL ? 1 - ease((t - said - 4.4) / 0.5) : 1, work = t - B;
      let length = 0; const all = s.steps.reduce((n, [x]) => n + x.length, 0), n = clamp((t - 0.2) / 2.1) * all;
      words.forEach((w, i) => {
        const text = s.steps[i][0], [x, y, size, , wait] = ends[i], k = ease((t - FLY - wait) / 0.7); typed(w, text, (n - length) / text.length); length += text.length;
        w.style.transform = `translate(${(x * k).toFixed(1)}px,${(y * (down ? k : k ** 4)).toFixed(1)}px) scale(${lerp(1, size, k).toFixed(4)})`; w.style.opacity = k < 1 ? out : 0;
        items[i].firstElementChild.style.opacity = k < 1 ? 0 : out;
      });
      items.forEach((item, i) => {
        const [from, to] = RUNS[i], seen = ease((t - FLY - 0.7 - i * 0.09) / 0.5) * out, state = i === 4 ? (said ? 'done' : work > from ? 'you' : '') : work > to ? 'done' : work > from ? 'run' : '';
        if (item.dataset.s !== state) item.dataset.s = state; item.children[1].style.opacity = seen; item.children[2].style.opacity = seen;
        if (i === 2) [...item.children[1].children].forEach((m, k) => m.toggleAttribute('data-done', work > FAN[k]));
        if (i === 4) { item.querySelector('button').inert = state !== 'you'; set(item.querySelector('em'), said ? s.done : 'Waiting for you'); }
      });
      labels.style.opacity = ease((t - FLY - 1) / 0.6) * out;
      if (out <= 0 || t < FLY) return;
      const long = down ? H : W, shown = ease((t - FLY - 0.4) / 1.1), line = down ? (c2, a, b) => c2.lineTo(b, a) : (c2, a, b) => c2.lineTo(a, b), wide = down ? 2.4 : 5;
      const pinch = (x) => ease(Math.min(...at.map((n2) => Math.abs(x - n2))) / (down ? 60 : 120)), open = (x) => (x < at[2] ? ease((x - at[1]) / (at[2] - at[1])) : ease((at[3] - x) / (at[3] - at[2])));
      for (let i = 0; i < 9; i++) {
        const lane = Math.floor(i / 3), tip = front(lane, work), lit = i % 3 === 1 ? s.steps[2][1][lane] : '', y = (x) => mid + fan[lane] * open(x) + ((i - 4) * wide * (1 - open(x)) + (i % 3 - 1) * wide * open(x)) * (0.12 + 0.88 * pinch(x)) + Math.sin(x * 0.011 + i * 1.7 + (STILL ? 0 : t * 0.9)) * (down ? 1.5 : 6) * pinch(x);
        const draw = (to) => { c.beginPath(); for (let x = -10; x < to + 7; x += 7) line(c, Math.min(x, to), y(Math.min(x, to))); c.stroke(); };
        c.globalAlpha = shown * out; c.lineWidth = 1; c.strokeStyle = ink(0.16); draw(long * shown + 10);
        if (tip > 0) {
          c.globalAlpha = out * (lit ? 0.95 : 0.55); c.lineWidth = 1.5; c.strokeStyle = said ? tone('live') : lit ? tone(lit) : tone('sun'); draw(tip);
          // Work on its way: a short bright piece runs along each thread that has been reached.
          for (let p = 0; p < 3; p++) { const x = STILL ? 0 : ((t * 190 + i * 97 + p * long * 0.36) % (long * 1.1)); if (x > tip - 16 || x < 14) continue; c.globalAlpha = out; c.lineWidth = 3; c.lineCap = 'round'; c.beginPath(); line(c, x, y(x)); line(c, x + 9, y(x + 9)); c.stroke(); }
        }
      }
      c.globalAlpha = 1;
    },
  };
  picks.forEach((b, i) => { b.onclick = () => { if (!STILL) scene.restart(); say(i); scene.redraw(); }; });
  say(0);
  return run(scene);
}
