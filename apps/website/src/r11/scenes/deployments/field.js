// A festival field. While the band plays, two cabins are plenty. The band takes a break, everybody runs, and more of the same cabin come down
// until the queue is short; when the music goes on they leave again. Never fewer than your lower number, never more than your upper one.
// Truth: deployments.js "Adjust live copies" and OWNER-RULINGS 28 Dec 22:34: a fixed count, or a range steered by processor use, for web services without data.
import { reserveHTML } from '../../engines/reserve.js';
import { robot } from '../always-on/parts.js';
import { person, somebody } from '../teams/people.js';
import { STILL, clamp, hash, set, timeline } from '../scene.js';

const ALL = 8, CROWD = 25, POLITE = 11, LOW = 2;
/** The order in which the cabins fill the row: from the middle to both sides. */
const SLOT = Array.from({ length: ALL }, (_, i) => (i % 2 ? (i + 1) / 2 : -i / 2) - 0.5);
const num = (n) => ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'][n];
const SAYS = {
  play: (low) => `<b>${num(low)} ${low > 1 ? 'copies are' : 'copy is'} enough</b> while the band plays.`,
  rush: (_, high) => (high > 5 ? `<b>${num(high)} copies,</b> and nobody waits for long.` : `<b>${num(high)} is the most you allow.</b> The queue gets longer, and it stays at ${num(high).toLowerCase()}.`),
};
const EVERY = [...[1, 2, 3].map((n) => SAYS.play(n)), ...[4, 5, 6, 7, 8].map((n) => SAYS.rush(0, n))], SIGN = ['On stage: The Crumbs', 'Back in ten minutes'], BREAK = ['The band takes a break', 'The band plays on'];
const CABIN = '<svg viewBox="0 0 96 178" aria-hidden="true"><path d="M8 22h80v150H8z" fill="#2f78c9"/><path d="M4 12q44-18 88 0v14H4z" fill="#1f5a9e"/><path d="M8 26h80v7H8z" fill="#000" opacity=".14"/><path d="M18 40h60v128H18z" fill="#4a93e0"/><path d="M52 52a11 11 0 1 0 0 20 9 9 0 1 1 0-20z" fill="#123a66"/><path class="fd-lamp" d="M60 98h12v8H60z"/><path d="M26 124h44M26 134h44M26 144h44" stroke="#2f78c9" stroke-width="4"/><path d="M8 170h80v8H8z" fill="#173f6e"/></svg>';
const TOWER = '<svg class="fd__t" viewBox="0 0 130 250" aria-hidden="true"><path d="M10 0h8v250h-8zM112 0h8v250h-8z" fill="#5a5468"/><path d="M6 14h118v104H6zM6 126h118v104H6z" fill="#2b2634"/><g class="fd-cone"><circle cx="65" cy="66" r="38" fill="#48405a"/><circle cx="65" cy="66" r="15" fill="#1b1722"/><circle cx="65" cy="178" r="38" fill="#48405a"/><circle cx="65" cy="178" r="15" fill="#1b1722"/></g></svg>';
const crowd = Array.from({ length: CROWD }, (_, i) => `<li${i === POLITE ? ' class="fd__r"' : ''}>${i === POLITE ? `<p>I’m only being polite.</p>${robot('claude')}` : person(somebody(i + 3), { full: true, arm: i % 3 ? 'down' : 'up' })}</li>`).join('');
const step = (name, id, n) => `<span class="fd__n" role="group" aria-label="${name}">${name}<button type="button" data-step="${id}-" aria-label="${name}: one fewer">−</button><output>${n}</output><button type="button" data-step="${id}+" aria-label="${name}: one more">+</button></span>`;

export const html = `<div class="fd" data-break><div class="fd__s">${TOWER}${TOWER}<p class="fd__b ed-reserve"><span>${SIGN[1]}</span>${reserveHTML(SIGN)}</p>
    <ul class="fd__c" aria-hidden="true">${SLOT.map((s) => `<li data-on style="--s:${s}">${CABIN}</li>`).join('')}</ul><ul class="fd__p" aria-hidden="true">${crowd}</ul></div>
  <div class="fd__k"><button type="button" class="go ed-reserve"><span>${BREAK[1]}</span>${reserveHTML(BREAK)}</button>${step('At least', 'low', LOW)}${step('At most', 'high', ALL)}</div>
  <p class="fd__l ed-reserve"><span aria-live="polite">${SAYS.rush(LOW, ALL)}</span>${reserveHTML(EVERY)}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.fd'), stage = el.querySelector('.fd__s'), sign = el.querySelector('.fd__b span'), line = el.querySelector('.fd__l span'), go = el.querySelector('.fd__k .go'), goText = go.firstElementChild, [lowOut, highOut] = el.querySelectorAll('output'), cabins = [...el.querySelectorAll('.fd__c li')].map((n) => ({ n, on: true, since: -9, busy: null }));
  const folks = [...el.querySelectorAll('.fd__p li')].map((n, i) => ({ n, i, x: 0, y: 0, state: 'home', to: 0, at: 0 }));
  let folk = folks, low = LOW, high = ALL, rush = false, since = 0, held = false, copies = LOW, next = 0, W = 0, H = 0, cw = 96, size = 1, said = ''; el.dataset.live = '';
  const tell = () => { const s = rush ? SAYS.rush(low, high) : SAYS.play(low); if (s !== said) { said = s; line.innerHTML = s; } set(sign, SIGN[+rush]); set(goText, BREAK[+rush]); el.toggleAttribute('data-break', rush); };
  const measure = () => { W = stage.offsetWidth; H = stage.offsetHeight; const phone = W < 820; size = phone ? 0.29 : 0.5; cw = phone ? 46 : 108; folk = phone ? folks.slice(0, 15) : folks; folks.forEach((p) => { p.n.hidden = !folk.includes(p); p.y = 0; }); };
  const home = (p) => { const side = p.i % 2, k = hash(p.i, 1), room = W < 820 ? 0.42 : 0.29; return [W * (side ? 1 - 0.015 - k * room : 0.015 + k * room), H - 8 - hash(p.i, 2) * (W < 820 ? 40 : 62)]; };
  const door = (j) => W / 2 + SLOT[j] * cw;
  const show = (n, t) => cabins.forEach((c, j) => { const on = j < n; if (c.on !== on) { c.on = on; c.since = t; c.n.toggleAttribute('data-on', on); } });
  const start = (v, t) => { rush = v; since = t; next = t; if (v) folk.forEach((p, i) => { p.to = i % high; p.state = 'go'; }); else folk.forEach((p) => { if (p.state !== 'in') p.state = 'home'; }); tell(); };
  const draw = (p, t, walks) => { p.n.style.transform = `translate(${(p.x - 60).toFixed(1)}px, ${(p.y - 240 - (walks ? Math.abs(Math.sin(t * 13 + p.i)) * 7 : rush ? 0 : Math.abs(Math.sin(t * 5.2 + p.i * 0.9)) * 6)).toFixed(1)}px) scale(${size})`; p.n.style.zIndex = Math.round(p.y) + (rush && p.i === POLITE ? 40 : 0); };
  const scene = timeline({ el, frame(t, dt) {
    if (!W) measure(); if (!held && !STILL && t - since > (rush ? 99 : 3.2)) start(true, t);
    const want = rush ? high : low; if (STILL) copies = want; else if (copies !== want && t > next) { copies += Math.sign(want - copies); next = t + (rush ? 0.2 : 0.4); } show(copies, t);
    const ahead = cabins.map(() => 0), front = H - (W < 820 ? 66 : 84);
    folk.forEach((p) => {
      let goal; if (p.state === 'go') { const r = ahead[p.to]++; goal = [door(p.to) + (r % 2 ? 7 : -5), front + r * (W < 820 ? 11 : 15)]; } else if (p.state === 'in') { ahead[p.to]++; goal = [door(p.to), front]; if (t - p.at > 0.8) { p.state = 'home'; cabins[p.to].busy = null; } } else goal = home(p);
      if (STILL || !p.y) { [p.x, p.y] = goal; } const dx = goal[0] - p.x, dy = goal[1] - p.y, d = Math.hypot(dx, dy), s = Math.min(d, (p.state === 'go' ? 640 : 360) * (0.85 + hash(p.i, 4) * 0.4) * dt); if (d > 0.5) { p.x += (dx / d) * s; p.y += (dy / d) * s; }
      const c = cabins[p.to]; if (!STILL && p.state === 'go' && d < 9 && !c.busy && c.on && t - c.since > 0.5 && goal[1] === front) { p.state = 'in'; p.at = t; c.busy = p; }
      p.n.style.opacity = p.state === 'in' && t - p.at > 0.12 && t - p.at < 0.7 ? 0 : 1; draw(p, t, d > 3);
    });
    cabins.forEach((c) => c.n.toggleAttribute('data-busy', !!c.busy)); if (rush && !STILL && t - since > 1.5 && folk.every((p) => p.state === 'home')) { if (!held || t - since > 4) start(false, t); }
  } });
  const press = () => { lowOut.textContent = low; highOut.textContent = high; said = ''; tell(); };
  go.onclick = () => { held = true; start(!rush, scene.t); scene.redraw(); };
  el.querySelectorAll('[data-step]').forEach((b) => { b.onclick = () => { held = true; const d = b.dataset.step.endsWith('+') ? 1 : -1; if (b.dataset.step.startsWith('low')) low = clamp(low + d, 1, 3); else high = clamp(high + d, 4, ALL); press(); if (b.dataset.step.startsWith('high')) start(true, scene.t); scene.redraw(); }; });
  addEventListener('resize', () => { W = 0; scene.redraw(); }); if (!STILL) show(low, -9); start(STILL, 0); since = -1.8; press(); scene.redraw();
}
