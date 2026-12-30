// Lending a computer: a pass for everybody who may use it, on pegs along the wall. Press a pass and it says something else: can use, can
// manage, or off. Yours hangs with them, and the ring with your cloud keys never leaves it.
import { STILL, set, timeline } from '../scene.js';

const ROLES = ['Can use', 'Can manage', 'Off'], OPENS = ['Sessions, scripts and terminals', 'And who it is shared with, and how agents run there', 'No new work'];
const GUESTS = [{ av: 'JC', hue: '#2f8f86', name: 'Jules Chen', role: 0 }, { av: 'AR', hue: '#3c6fc4', name: 'Alex Rivera', role: 1 }, { av: 'A', hue: '#7a5bb5', name: 'Acme', team: true, role: 0 }];
const SAYS = [(who) => `${who} it in the picker, under Shared with you, and can start sessions there.`, (who) => `${who} it in the picker, can start sessions, and can help you look after it.`, () => 'Can’t start new work. What is running finishes, and open terminals close.'];
const says = (g, role) => SAYS[role](g.team ? 'Everybody in Acme finds' : `${g.name.split(' ')[0]} finds`);
const KEYS = '<svg class="ps__y" viewBox="0 0 90 96" aria-hidden="true"><circle cx="45" cy="20" r="15" fill="none" stroke="currentColor" stroke-width="3"/><g fill="currentColor"><path transform="rotate(24 45 34)" d="M45 32a11 11 0 1 1 0 22 11 11 0 0 1 0-22zm0 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM42 53h6v32h-6zM48 68h8v5h-8zM48 77h6v5h-6z"/><path transform="rotate(-20 45 34)" opacity=".7" d="M45 32a11 11 0 1 1 0 22 11 11 0 0 1 0-22zm0 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM42 53h6v28h-6zM34 65h8v5h-8z"/></g></svg>';
const card = (g, role, opens) => `<i class="ps__v" aria-hidden="true">${g.av}</i><b>${g.name}</b>${g.team ? '<small>The whole Team, and people who join later</small>' : ''}<em>${role}</em><span>${opens}</span>`;

export const html = `<div class="ps"><p class="ps__h"><b>build-01</b> Ubuntu 24.04 · always on</p><div class="ps__w"><div class="ps__p" style="--hue:#c25574"><div class="ps__c">${card({ av: 'MP', name: 'Maya Park' }, 'Owner', 'Everything, and your cloud keys')}${KEYS}</div></div>
  ${GUESTS.map((g) => `<div class="ps__p" style="--hue:${g.hue}"${g.team ? ' data-team' : ''}><button type="button" class="ps__c" data-role="${g.role}">${card(g, ROLES[g.role], OPENS[g.role])}</button></div>`).join('')}</div>
  <p class="ps__s" role="status">Press a pass to change what it opens.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ps'), pegs = [...el.querySelectorAll('.ps__p')], say = el.querySelector('.ps__s'), swing = pegs.map((_, i) => ({ a: 0, v: 0, i }));
  pegs.slice(1).forEach((peg, i) => { const g = GUESTS[i], b = peg.querySelector('button'); b.onclick = () => { g.now = ((g.now ?? g.role) + 1) % 3; b.dataset.role = g.now; set(b.querySelector('em'), ROLES[g.now]); set(b.querySelector('span'), OPENS[g.now]); set(say, says(g, g.now)); swing[i + 1].v += i % 2 ? -1 : 1; }; });
  // A pass is a pendulum: the pointer pushes it as it comes in, then it hangs still to be pressed. There is always a little air in the room.
  pegs.forEach((peg, i) => { peg.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { swing[i].v += e.offsetX < peg.offsetWidth / 2 ? -0.35 : 0.35; swing[i].held = true; } }); peg.addEventListener('pointerleave', () => { swing[i].held = false; }); });
  if (!STILL) timeline({ el, frame(t, dt) { for (const s of swing) { s.v += (-(s.a - (s.held ? 0 : Math.sin(t * 0.7 + s.i * 1.9) * 0.018)) * 22 - s.v * (s.held ? 7 : 1.1)) * dt; s.a += s.v * dt; const turn = `rotate(${s.a.toFixed(3)}rad)`; if (s.turn !== turn) { s.turn = turn; pegs[s.i].style.transform = turn; } } } });
}
