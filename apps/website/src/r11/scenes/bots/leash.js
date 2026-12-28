// A Bot on a leash, and you hold the other end. Something broke at the far side of the lawn: pull request #212 sprays water because its
// checks failed. Give the Bot more leash and it goes further: tell you, look into it, fix it and ask, or fix it and push.
import { facts, mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, isDark, lerp, press, timeline } from '../scene.js';

/** The four ways to watch a pull request, from the shortest leash to the longest. */
const MODES = [
  { label: 'Notify', desc: 'You’re notified; the agent isn’t woken.', land: 'CI failed on test:e2e. You decide what happens next.' },
  { label: 'Analyse', desc: 'The agent investigates and reports in the session, read-only.', land: 'It’s a flaky retry in checkout.spec.ts, and here is a proposed fix.' },
  { label: 'Address', desc: 'The agent fixes; you approve pushes and replies.', land: 'Push the fix and reply on #212?', ask: 'Push it' },
  { label: 'Auto-fix', desc: 'The agent fixes, pushes the PR’s branch and replies. Design questions still come to you.', land: 'CI is green on #212, and a reply explains the fix.' },
];
const CHOSEN = 2, line = (m, text = m.desc) => `<b>${m.label}.</b> ${text}`;

export const html = `<div class="ls"><div class="ls__a"><canvas aria-hidden="true"></canvas><i class="ls__y"></i><i class="ls__t"><span class="ls__pr">${mark('github')}<b>#212</b></span></i><p class="ls__b"><span>${MODES[CHOSEN].land}</span><button type="button">${MODES[CHOSEN].ask}</button></p></div>
  <div class="ls__k" role="group" aria-label="How far may Scout go?">${MODES.map((m, i) => `<button type="button" aria-pressed="${i === CHOSEN}">${m.label}</button>`).join('')}</div>
  <p class="ls__s ed-reserve"><span aria-live="polite">${line(MODES[CHOSEN])}</span>${reserveHTML(MODES.map((m) => line(m)))}</p>
  ${facts([['It wakes once', 'On a CI failure, a comment or a deadline. No polling in between.'], ['Up to 3 fix attempts', 'That is the default, and you can change it.'], ['Read before you reply', 'Analyse and Address leave every word on the pull request to you.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.ls'), area = el.querySelector('.ls__a'), you = el.querySelector('.ls__y'), tap = el.querySelector('.ls__t'), bubble = el.querySelector('.ls__b'), text = bubble.querySelector('span'), yes = bubble.querySelector('button'), keys = [...el.querySelectorAll('.ls__k button')], says = el.querySelector('.ls__s > span');
  let mode = CHOSEN, since = 0, approved = -1, held = false, x = -1, at;
  import('./pixels.js').then(({ bot, hop, letters, picture, spot, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } }), c = me.c;
    const place = () => { at = { you: spot(area, me, you), tap: spot(area, me, tap) }; x = -1; };
    /** Where the leash ends in each mode: at your feet, halfway, and at the tap. */
    const reach = (i) => { const near = at.you.x + 46, far = at.tap.x - 34; return [near, lerp(near, far, 0.52), far, far][i]; };
    function lawn(t, dry) {
      const y = me.H - 20, dark = isDark(), [g1, g2, g3] = dark ? ['#2f6a42', '#25563a', '#3f8453'] : ['#8fca74', '#7ab861', '#b1df97']; me.box(0, y, me.W, 20, g1); me.box(0, y + 8, me.W, 12, g2); for (let i = 0; i < me.W / 5; i++) { const gx = hash(i, 1) * me.W, sway = Math.sin(t * 1.4 + i) > 0.3 ? 1 : 0; me.box(gx + sway, y - 2 - hash(i, 2) * 2, 1, 3, g3); me.box(gx, y + 3 + hash(i, 3) * 14, 2, 1, g3); }
      for (let i = 0; i < me.W / 34; i++) { const fx = hash(i, 7) * me.W, fy = y + 4 + hash(i, 8) * 12; me.box(fx, fy, 2, 2, ['#ffd36b', '#ffffff', '#ffb3d1'][i % 3]); }
      const a = at.tap.x, wet = 1 - dry; me.box(a - 26, y + 2, 52, 4, dark ? '#3a7fa0' : '#7cc4e6'); if (wet > 0) for (let i = 0; i < 170; i++) { const k = (t * (0.7 + hash(i, 4) * 0.4) + hash(i, 5)) % 1, dir = (hash(i, 6) - 0.5) * 70, high = 40 + hash(i, 9) * 34; c.globalAlpha = wet * (1 - k * 0.5); me.box(a + 9 + dir * k, y - 27 - 4 * k * (1 - k) * high + k * 27, 2, 2, i % 3 ? '#7cc4e6' : '#cfeaf8'); } c.globalAlpha = 1;
      me.box(a - 3, y - 30, 6, 32, '#b9824d'); me.box(a - 3, y - 30, 2, 32, '#d9a56d'); me.box(a, y - 27, 13, 5, '#aeb7c4'); me.box(a + 9, y - 22, 4, 4, '#aeb7c4'); me.box(a + 3, y - 33, 6, 3, wet ? '#e8584a' : '#52c98a'); me.box(a + 5, y - 30, 2, 3, '#8b95a5');
      return y;
    }
    /** You: a small person with a coat and one hand on the leash. */
    function person(y, pull, t) { const X = at.you.x, b = STILL ? 0 : Math.round(Math.sin(t * 1.6) * 0.5), lean = pull ? 2 : 0; picture(me, ['....hhhhhh....', '...hhhhhhhh...', '...hhhhsssh...', '...hhssssss...', '...hsssksks...', '....sssssss...', '....sssssss...', '.....sssss....'], X - 7 + lean, y - 50 + b, { h: '#4a2d1c', s: '#f1c39b', k: '#2a1712' }); me.box(X - 7 + lean, y - 42 + b, 14, 20, '#e9a13b'); me.box(X - 7 + lean, y - 42 + b, 4, 20, '#cf8526'); me.box(X + 4 + lean, y - 38 + b, 12, 4, '#cf8526'); me.box(X + 15 + lean, y - 39 + b, 4, 5, '#f1c39b'); me.box(X + 18 + lean, y - 41 + b, 7, 9, '#e8584a'); me.box(X + 20 + lean, y - 38 + b, 3, 3, '#ffffff'); me.box(X - 6, y - 22, 5, 20, '#2f4a7a'); me.box(X + 2, y - 22, 5, 20, '#2f4a7a'); me.box(X - 7, y - 2, 7, 3, '#ffffff'); me.box(X + 2, y - 2, 7, 3, '#ffffff'); return [X + 25 + lean, y - 37 + b]; }
    place(); scene = timeline({ el: area, still: 30, frame(t, dt) {
      if (!me.W || !at) return; me.clear(); const u = STILL ? 30 : t - since, goal = reach(mode), last = MODES.length - 1; if (x < 0) x = STILL ? goal : reach(0); const before = x, speed = 62 * dt; x = STILL ? goal : x < goal ? Math.min(goal, x + speed) : Math.max(goal, x - speed); const there = x === goal, moving = x !== before; if (!there) since = t - Math.min(u, 0.6);
      const work = there ? u - 0.6 : 0, mends = mode === 3 || (mode === 2 && approved >= 0), fixAt = mode === 2 ? (approved >= 0 ? t - approved - 0.5 : -1) : work - 2.4, dry = STILL ? (mends ? 1 : 0) : mends ? ease(fixAt / 0.7) : 0, says = there && (mode === 3 ? dry > 0.6 : work > (mode ? 2.2 : 0.5));
      const y = lawn(t, dry), [hx, hy] = person(y, there && mode > 0 && !dry, t), bob = moving && !STILL ? Math.abs(Math.sin(t * 13)) * 3 : 0;
      const dig = there && !says && mode > 0 && !dry; const glad = dry > 0.6 && (mode === 3 ? fixAt : fixAt) < 2.6;
      const cx = x, neck = y + 4 - 20 - bob, slack = clamp(1 - (Math.abs(x - hx)) / Math.max(30, goal - hx)) * 10 + (there && mode ? 0 : 6); for (let i = 0; i <= 420; i++) { const k = i / 420; me.box(lerp(hx, cx - 16, k), lerp(hy, neck, k) + Math.sin(k * Math.PI) * slack, 2, 1.6, '#e8584a'); }
      bot(c, 'scout', { x: cx, y: y + 6, mood: glad ? 'done' : says && !dry ? 'needsYou' : dig || moving ? 'working' : 'quiet', t: glad ? Math.max(0, fixAt - 0.4) * 1000 : t * (moving ? 2200 : 1000), yaw: moving ? (goal > before ? 0.4 : -0.4) : says ? -0.4 : mode ? 0.4 : 0.2, lift: bob, ...(there && says && !STILL ? hop(mode === 3 ? fixAt - 0.5 : work - (mode ? 2.2 : 0.5), 8) : {}) });
      if (dig && mode === 1) { const lx = cx + 22 + Math.sin(t * 3) * 4, ly = y - 14; me.box(lx - 4, ly - 4, 9, 1, '#fff'); me.box(lx - 4, ly + 4, 9, 1, '#fff'); me.box(lx - 5, ly - 3, 1, 7, '#fff'); me.box(lx + 5, ly - 3, 1, 7, '#fff'); me.box(lx - 9, ly + 4, 5, 2, '#b9824d'); }
      if (dig && mode > 1) for (let i = 0; i < 4; i++) { const k = (t * 1.6 + i / 4) % 1; c.globalAlpha = 1 - k; me.box(cx + 20 + Math.cos(i * 1.7) * 12 * k, y - 18 - 14 * k, 2, 2, '#ffd36b'); } c.globalAlpha = 1;
      if (moving && t % 1 < 0.5 && !STILL && goal > before && mode) letters(me, '!', cx - 1, y - 46, '#e8584a', 1);
      bubble.toggleAttribute('data-on', !!says && !(mode === 2 && approved >= 0 && dry < 0.6)); const bx = clamp(cx * me.cell, 150, at.tap.x * me.cell - 190); bubble.style.left = `${bx.toFixed(0)}px`; bubble.style.setProperty('--tail', `${clamp(cx * me.cell - bx, -110, 110).toFixed(0)}px`); const words = mode === 2 && approved >= 0 ? 'Pushed, because you said so. CI is green.' : MODES[mode].land; if (text.textContent !== words) text.textContent = words; yes.hidden = !(mode === 2 && approved < 0);
      if (!STILL && !held && there && work > (mode === 2 && approved < 0 ? 6 : 8)) { if (mode === 2 && approved < 0) { approved = t; since = t - 0.6; } else go((mode + 1) % (last + 1)); }
    } });
    const go = (i) => { mode = i; approved = -1; since = scene.t; press(keys, i); says.innerHTML = line(MODES[i]); if (STILL) scene.redraw(); };
    keys.forEach((k, i) => { k.onclick = () => { held = true; go(i); scene.redraw(); }; }); yes.onclick = () => { held = true; approved = scene.t; scene.redraw(); };
    if (!STILL) go(0); scene.redraw();
  });
}
