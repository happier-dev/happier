// The team, across the whole screen, each on top of its own work. Press one to meet it: the floor takes its colour and says its name, what it did and what it asks.
import { STILL, clamp, hash, isDark, timeline } from '../scene.js';

const REST = 6.5, RESUME = 9; // seconds a Bot has the floor by itself, and after somebody answered it
export const CREW = [
  { id: 'cleo', name: 'Cleo', job: 'PR reviewer', floor: '#cf8bea', did: 'Read pull request #2481 twice. Once for the code, once for the tests.', ask: 'Post my one comment?', yes: ['Post it', 'Posted. It’s a kind one.'], no: ['Not yet', 'It waits for you in my session.'] },
  { id: 'pip', name: 'Pip', job: 'CI fixer', floor: '#4fcfca', did: 'CI failed on #212. It was a flaky retry, so I fixed the test.', ask: 'Push the fix to the branch?', yes: ['Push it', 'Pushed. CI is green.'], no: ['Not yet', 'It’s ready when you are.'] },
  { id: 'fern', name: 'Fern', job: 'Dependency gardener', floor: '#a2d47c', did: 'Updated three packages and trimmed two we never used. All tests pass.', ask: 'Merge the pull request?', yes: ['Merge it', 'Merged. Everything is growing nicely.'], no: ['Not yet', 'I’ll keep it green for you.'] },
  { id: 'scout', name: 'Scout', job: 'Release captain', floor: '#ff9a52', did: 'Tried rc.2 on an iPhone 15 and a Pixel 8. 9 of 9 checks pass.', ask: 'Send rc.2 to the 38 testers?', yes: ['Send it', 'Sent. I’ll tell you what they find.'], no: ['Not yet', 'Fine. It stays here until you say so.'] },
  { id: 'nova', name: 'Nova', job: 'Deploy watcher', floor: '#79dfae', did: 'Watched version 43 of the bakery’s shop go live. Healthy on every check.', ask: 'Nothing to ask. I just like looking.', yes: ['Thank you', 'Any time.'] },
  { id: 'remy', name: 'Remy', job: 'Support desk', floor: '#f0c878', did: 'Answered six customers from your help pages.', ask: 'Send this refund for a cold loaf?', yes: ['Send it', 'Sent, with an apology.'], no: ['Not yet', 'I’ll keep the draft warm.'] },
  { id: 'atlas', name: 'Atlas', job: 'Machine caretaker', floor: '#9aa4ff', did: 'Swept old builds off build-vps and installed its updates.', ask: 'Restart it tonight at 3:00?', yes: ['Restart it', 'Planned for 3:00. Nobody will notice.'], no: ['Not yet', 'It can wait.'] },
  { id: 'echo', name: 'Echo', job: 'Docs keeper', floor: '#a9d5fb', did: 'Found four pages that described last month’s app.', ask: 'Publish the corrected ones?', yes: ['Publish', 'Published. The docs tell the truth again.'], no: ['Not yet', 'They stay drafts.'] },
];
const FIRST = CREW.findIndex((b) => b.id === 'scout');

export const html = `<div class="cw" style="--f:${CREW[FIRST].floor};--n:${CREW.length}"><div class="cw__s" tabindex="-1"><div class="cw__i"><canvas aria-hidden="true"></canvas>
  <div class="cw__k" role="group" aria-label="Meet a Bot">${CREW.map((b, i) => `<button type="button" aria-pressed="${i === FIRST}"><span>${b.job}</span></button>`).join('')}</div></div></div>
  <div class="cw__f">${CREW.map((b, i) => `<article${i === FIRST ? ' data-on' : ''}><p class="cw__n">${b.name}</p><p class="cw__d">${b.did}</p><div class="cw__a"><p><span>${b.ask}</span><span>${b.yes[1]}</span>${b.no ? `<span>${b.no[1]}</span>` : ''}</p><div><button type="button" class="cw__y">${b.yes[0]}</button>${b.no ? `<button type="button">${b.no[0]}</button>` : ''}</div></div></article>`).join('')}</div></div>`;

/** What each Bot stands on, drawn from its middle `x` up from the floor `y`. Returns the row the Bot stands on. */
const WORK = {
  cleo(me, x, y, t, tone) { // a pull request, scrolling by
    const h = 27, top = y - h; me.box(x - 15, top, 30, h, tone.paper);
    for (let j = 0; j < 11; j++) { const n = Math.floor(t * 1.4) + j, k = hash(n, 2), row = top + 3 + j * 3 - Math.floor(((t * 1.4) % 1) * 3); if (row < top + 2 || row > y - 3) continue; me.box(x - 12, row, 1, 1, tone.line); me.box(x - 9 + (k > 0.6 ? 3 : 0), row, 7 + k * 13, 1, k < 0.24 ? tone.bad : k < 0.62 ? tone.good : tone.line); }
    return top;
  },
  pip(me, x, y, t, tone) { // a wall of checks: one turns red, and it goes over to fix it
    const h = 21, top = y - h, step = Math.floor(t / 2.2), red = Math.floor(hash(step, 5) * 15), fixed = (t / 2.2) % 1 > 0.62; me.box(x - 15, top, 30, h, tone.body);
    for (let i = 0; i < 15; i++) me.box(x - 12 + (i % 5) * 5, top + 3 + Math.floor(i / 5) * 6, 4, 4, i === red && !fixed ? tone.bad : tone.good);
    return top;
  },
  fern(me, x, y, t, tone) { // a garden
    me.box(x - 16, y - 7, 32, 7, tone.pot); me.box(x - 17, y - 9, 34, 2, tone.potEdge);
    for (let i = 0; i < 6; i++) { const px = [-15, -11, -7, 6, 10, 14][i], full = [15, 8, 5, 6, 11, 17][i], h = Math.round(full * clamp(0.45 + ((t / 9 + hash(i, 3)) % 1) * 0.75)), sway = Math.round(Math.sin(t * 1.1 + i)); for (let j = 0; j < h; j++) { const sx = x + px + (j > h * 0.6 ? sway : 0); me.box(sx, y - 10 - j, 1, 1, tone.stem); if (j % 4 === 2) { me.box(sx - 2, y - 11 - j, 2, 1, tone.leaf); me.box(sx + 1, y - 10 - j, 2, 1, tone.leaf); } } if (h > 6) me.box(x + px + sway - 1, y - 12 - h, 3, 3, i % 2 ? tone.flower : tone.flower2); }
    return y - 9;
  },
  scout(me, x, y, t, tone, letters) { // builds, stacked, with a flag on top
    me.box(x - 16, y - 11, 32, 11, tone.crate); me.box(x - 16, y - 11, 32, 1, tone.crateEdge); me.box(x - 1, y - 11, 2, 11, tone.crateEdge); letters(me, '411', x - 14, y - 8, tone.mark); letters(me, '410', x + 3, y - 8, tone.mark);
    me.box(x - 11, y - 22, 22, 11, tone.crate); me.box(x - 11, y - 22, 22, 1, tone.crateEdge); letters(me, '412', x - 5, y - 19, tone.mark);
    me.box(x + 13, y - 63, 1, 52, tone.line); for (let i = 0; i < 9; i++) me.box(x + 14 + i, y - 63 + Math.round(Math.sin(t * 4 - i * 0.7) * 0.8), 1, 6, i % 4 < 2 ? tone.flag : tone.flag2);
    return y - 22;
  },
  nova(me, x, y, t, tone) { // the bakery's shop, in its light
    const c = me.c; for (let j = 0; j < 22; j++) { const w = 5 + j * 0.95; c.globalAlpha = 0.2 + 0.07 * Math.sin(t * 2 - j * 0.5); me.box(x - w, y - 36 + j, w * 2, 1, tone.beam); } c.globalAlpha = 1;
    me.box(x - 12, y - 11, 24, 11, tone.shop); for (let i = 0; i < 7; i++) me.box(x - 14 + i * 4, y - 15, 4, 4, i % 2 ? tone.paper : tone.flag); me.box(x - 9, y - 8, 9, 6, tone.glass); me.box(x + 4, y - 8, 5, 8, tone.door); me.box(x - 7, y - 4, 4, 2, tone.loaf);
    return y - 33 + Math.round(Math.sin(t * 1.5));
  },
  remy(me, x, y, t, tone) { // letters that arrive, answered one by one
    for (let i = 0; i < 4; i++) { const w = 30 - i * 3, by = y - 7 - i * 7, off = i % 2 ? 2 : -1, done = Math.floor(t / 1.6) % 4 >= i; me.box(x - w / 2 + off, by, w, 6, i % 2 ? tone.body : tone.paper); for (let k = 0; k < 3; k++) me.box(x - w / 2 + off + 3 + k * 5, by + 2, 3, 2, done ? tone.good : i % 2 ? tone.line : tone.soft); }
    return y - 28;
  },
  atlas(me, x, y, t, tone) { // its machine
    const h = 25, top = y - h; me.box(x - 14, top, 28, h, tone.body);
    for (let j = 0; j < 4; j++) { me.box(x - 12, top + 2 + j * 6, 24, 4, tone.slot); for (let i = 0; i < 8; i++) me.box(x - 10 + i * 2, top + 3 + j * 6, 1, 2, tone.line); for (let i = 0; i < 2; i++) me.box(x + 7 + i * 2, top + 3 + j * 6, 1, 1, Math.sin(t * (1.4 + hash(i, j) * 4) + j) > -0.2 ? tone.good : tone.slot); }
    return top;
  },
  echo(me, x, y, t, tone) { // books
    const books = [[30, 5, tone.flag], [26, 4, tone.paper], [28, 6, tone.stem], [22, 4, tone.flower2]]; let top = y;
    books.forEach(([w, h, fill], i) => { top -= h; const off = [0, 2, -1, 1][i]; me.box(x - w / 2 + off, top, w, h, fill); me.box(x - w / 2 + off + 2, top + 1, 1, h - 2, 'rgba(0,0,0,.28)'); me.box(x + w / 2 + off - 4, top + 1, 4, h - 2, tone.page); });
    return top - 4 + Math.round(Math.sin(t * 1.3) * 1.4);
  },
};
const tones = () => ({ good: '#52c98a', bad: '#ef6f6f', flag: '#ff8a5c', flag2: '#ffd9a8', stem: '#4e9a5d', leaf: '#8fd17a', flower: '#ffb3d1', flower2: '#ffd36b', crate: '#b9824d', crateEdge: '#8f5f35', mark: '#4a2d14', shop: '#e8b77a', glass: '#ffe9ad', door: '#8a5230', loaf: '#c9772f', pot: '#a35f3d', potEdge: '#c17a52', page: '#fbf6ea', soft: '#c9c0b0', ...(isDark() ? { paper: '#efe8da', body: '#35312d', slot: '#1b1917', line: '#8b837a', beam: '#b9ffdc' } : { paper: '#e8e0cf', body: '#57504a', slot: '#36312d', line: '#a49b90', beam: '#3fbf8b' }) });

export function mount(host) {
  const el = host.querySelector('.cw'), strip = el.querySelector('.cw__s'), keys = [...el.querySelectorAll('.cw__k button')], cards = [...el.querySelectorAll('article')];
  const said = CREW.map(() => ''), since = CREW.map(() => -9), looks = CREW.map(() => 0); let on = FIRST, held = false, start = 0, pointer = null, still = false;
  import('./pixels.js').then(({ bot, drawing, hop, letters, stage }) => {
    let scene; const small = () => innerWidth < 1000, me = stage(el.querySelector('canvas'), (w) => { const col = w / CREW.length; return Math.max(2, Math.floor(col / 35 * 2) / 2); }, () => scene?.redraw());
    const show = (i, t) => {
      on = i; start = t; since[i] = t; el.style.setProperty('--f', CREW[i].floor); keys.forEach((k, n) => k.setAttribute('aria-pressed', String(n === i))); cards.forEach((card, n) => { card.toggleAttribute('data-on', n === i); card.inert = n !== i; });
      if (small()) { const key = keys[i]; still = true; strip.scrollTo({ left: key.offsetLeft + key.offsetWidth / 2 - strip.clientWidth / 2, behavior: STILL ? 'auto' : 'smooth' }); setTimeout(() => { still = false; }, 700); }
    };
    const answer = (i, how) => { said[i] = how; since[i] = scene.t; start = scene.t; held = true; cards[i].dataset.said = how; scene.redraw(); };
    const forget = (i) => { said[i] = ''; delete cards[i].dataset.said; };
    scene = timeline({ el, still: 3, frame(t, dt) {
      if (!STILL && t - start > (held ? RESUME : REST)) { const next = (on + 1) % CREW.length; held = false; forget(next); show(next, t); }
      if (!me.W) return; me.clear(); const tone = tones(), y = me.H, col = me.W / CREW.length;
      CREW.forEach((b, i) => {
        const x = Math.round(col * (i + 0.5)), top = WORK[b.id](me, x, y, t + i * 3, tone, letters), age = t - since[i], picked = i === on, glad = picked && said[i] === 'yes' && age < 1.9;
        // Every head turns to the pointer; without one, to whoever has the floor.
        const want = picked ? (pointer ? clamp((pointer - x) / 90, -0.4, 0.4) : 0) : pointer !== null ? clamp((pointer - x) / 70, -0.4, 0.4) : age < 0 ? 0 : clamp((on - i) * 0.3, -0.4, 0.4) * (Math.sin(t * 0.7 + i * 2) > 0.1 ? 1 : 0.2); looks[i] += (want - looks[i]) * (STILL ? 1 : clamp(dt * 6));
        const mood = glad ? 'done' : picked ? (said[i] ? 'quiet' : b.no ? 'needsYou' : 'quiet') : 'working', { lift, squash } = STILL ? hop(-1) : picked ? hop(age, glad ? 10 : 6) : hop(-1), bob = mood === 'working' && Math.sin(t * 5 + i * 1.7) > 0.4 ? 1 : 0;
        bot(me.c, b.id, { x, y: top, mood, yaw: looks[i], t: glad ? age * 1000 : (t + i * 0.37) * 1000, lift: lift + bob, squash });
      });
    } });
    keys.forEach((key, i) => { key.onclick = () => { held = true; if (i === on) since[i] = scene.t; forget(i); show(i, scene.t); scene.redraw(); }; });
    cards.forEach((card, i) => { const [yes, no] = card.querySelectorAll('button'); yes.onclick = () => answer(i, 'yes'); if (no) no.onclick = () => answer(i, 'no'); });
    strip.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') pointer = (e.clientX - me.c.canvas.getBoundingClientRect().left) / me.cell; }); strip.addEventListener('pointerleave', () => { pointer = null; });
    // On a phone the team is a strip: whoever you swipe to the middle has the floor.
    let settle = 0; strip.addEventListener('scroll', () => { clearTimeout(settle); if (still) return; settle = setTimeout(() => { const mid = strip.scrollLeft + strip.clientWidth / 2, near = keys.reduce((best, k, i) => (Math.abs(k.offsetLeft + k.offsetWidth / 2 - mid) < Math.abs(keys[best].offsetLeft + keys[best].offsetWidth / 2 - mid) ? i : best), 0); if (near !== on) { held = true; forget(near); show(near, scene.t); scene.redraw(); } }, 140); }, { passive: true });
    if (small()) strip.scrollLeft = keys[on].offsetLeft + keys[on].offsetWidth / 2 - strip.clientWidth / 2;
    cards.forEach((card, n) => { card.inert = n !== on; }); scene.redraw(); if (!STILL) setTimeout(() => CREW.forEach((b) => ['quiet', 'needsYou'].forEach((m) => drawing(b.id, m))), 600);
  });
}
