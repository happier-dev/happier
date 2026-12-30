// Every home has one: a switch on the wall that does nothing, and nobody dares to take it out. Here is a whole wall of them. Try some. Then
// ask an agent what they were for: it hangs a note on the ones it could trace, some can go, two are kept on purpose, and the wall is closed up.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';

const NOTHING = 'Nothing happens.', HEAR = { 3: '…', 7: 'Oh, thank you!', 11: 'Click. In the cellar', 16: 'Woof?', 20: 'Oh', 25: 'Ding-dong' };
const ODD = { 3: 'Somewhere in the house, a fan stops.', 7: 'The neighbour says thank you.', 11: 'That was the cellar. It’s been on since March.', 16: 'A dog barks. It may be a coincidence.', 20: 'The room light. So that’s where it was.', 25: 'The doorbell of number 12.' }, LAMP = 20;
/** What the agent found out about a switch: the old name in the code, and why it can leave or stays. */
const NOTES = { 2: ['new-basket', 'Everybody has it since May'], 5: ['christmas', 'Kept for December', true], 9: ['checkout-2', 'Everybody has it since March'], 12: ['test-jonas', 'Nobody has it, nobody asks'], 18: ['big-photos', 'Everybody has it since June'], 22: ['second-bank', 'Kept, in case the first fails', true], 26: ['old-menu', 'Off for a year'] };
const OUT = Object.keys(NOTES).filter((i) => !NOTES[i][2]).length, KEEP = Object.keys(NOTES).length - OUT;
const PHASES = [
  { key: 'Ask Claude about them', says: '<b>A whole wall of them.</b> Nobody remembers what they’re for. Try a few.' },
  { key: `Take out these ${OUT === 5 ? 'five' : OUT}`, says: `<b>${OUT} can go, ${KEEP} stay on purpose.</b> Nothing leaves before you’ve looked.` },
  { key: 'Put them back', says: '<b>Gone, in one change.</b> The new look stays, only the switch is out of the code.' },
];

const PLATES = ['#f6f0e4', '#ffffff', '#d9cbb2', '#c9a15a', '#efe7d8', '#e7ded0'];
const KINDS = [
  () => '<rect x="37" y="30" width="26" height="40" rx="4" fill="#00000018"/><g class="ws-k"><rect x="39" y="32" width="22" height="36" rx="3" fill="#fff"/><path d="M39 50h22v15a3 3 0 0 1-3 3H42a3 3 0 0 1-3-3z" fill="#0000001f"/></g>',
  () => '<circle cx="50" cy="50" r="17" fill="#00000018"/><g class="ws-l"><path d="M46 50 47 26a3 3 0 0 1 6 0l1 24z" fill="#8c7a5e"/><circle cx="50" cy="26" r="5" fill="#a8946f"/></g><circle cx="50" cy="50" r="7" fill="#7b6a50"/>',
  () => '<circle cx="50" cy="50" r="22" fill="#2f2a26"/><g class="ws-r"><rect x="45" y="29" width="10" height="42" rx="5" fill="#57504a"/><circle cx="50" cy="35" r="2.4" fill="#fff"/></g>',
  () => '<rect x="26" y="32" width="21" height="36" rx="3" fill="#fff"/><path d="M26 50h21v15a3 3 0 0 1-3 3H29a3 3 0 0 1-3-3z" fill="#0000001c"/><g class="ws-k"><rect x="53" y="32" width="21" height="36" rx="3" fill="#fff"/><path d="M53 50h21v15a3 3 0 0 1-3 3H56a3 3 0 0 1-3-3z" fill="#0000001c"/></g>',
];
const plate = (i) => `<svg viewBox="0 0 100 100" aria-hidden="true"><rect x="14" y="17" width="72" height="72" rx="9" fill="#00000026"/><rect x="14" y="13" width="72" height="72" rx="9" fill="${PLATES[(i * 5) % 6]}"/><circle cx="50" cy="21" r="2" fill="#00000030"/><circle cx="50" cy="78" r="2" fill="#00000030"/>${KINDS[(i * 7 + (i >> 2)) % 4]()}</svg>`;
const item = (_, i) => { const n = NOTES[i]; return `<li${n ? ` data-note="${n[2] ? 'keep' : 'out'}"` : ''} style="--tilt:${((i * 37) % 7) - 3}deg"><button type="button" aria-label="Switch ${i + 1}">${plate(i)}</button>${n ? `<p><b>${n[0]}</b><span>${n[1]}</span></p>` : ''}</li>`; };

export const html = `<div class="ws" data-p="1"><ul>${Array.from({ length: 28 }, item).join('')}</ul><div class="ws__f"><p class="ed-reserve"><span aria-live="polite">${PHASES[1].says}</span>${reserveHTML([...PHASES.map((p) => p.says), ...Object.values(ODD)])}</p><button type="button" class="ws__go">${PHASES[1].key}</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ws'), items = [...el.querySelectorAll('li')], says = el.querySelector('.ws__f p span'), key = el.querySelector('.ws__go'); let phase = STILL ? 1 : 0, held = false, idle = 0.9, n = 0, turn = 0;
  const show = () => { el.dataset.p = phase; says.innerHTML = PHASES[phase].says; set(key, PHASES[phase].key); items.forEach((li) => { li.querySelector('button').disabled = phase === 2 && li.dataset.note === 'out'; }); };
  const flick = (i) => { const li = items[i]; li.toggleAttribute('data-up'); if (i === LAMP) el.toggleAttribute('data-dark', li.hasAttribute('data-up')); set(says, ODD[i] || NOTHING);
    el.querySelector('.ws__a')?.remove(); if (STILL) return; const a = document.createElement('span'); a.className = 'ws__a'; a.setAttribute('aria-hidden', 'true'); a.textContent = HEAR[i] || 'Nothing'; a.onanimationend = () => a.remove(); li.append(a);
    // Near the right edge of a phone it moves in far enough to be read whole.
    const over = li.getBoundingClientRect().left + a.offsetLeft + a.offsetWidth - document.documentElement.clientWidth + 12; if (over > 0) a.style.marginLeft = `${-over}px`; };
  items.forEach((li, i) => { li.querySelector('button').onclick = () => { held = true; idle = 0; flick(i); }; });
  key.onclick = () => { held = true; idle = 0; phase = (phase + 1) % 3; show(); }; show();
  // By itself somebody tries a switch now and then, until the visitor does.
  const TRY = [6, 21, 16, 10, 7, 25];
  timeline({ el, frame(t, dt) { if (STILL || held) return; idle += dt; if (phase === 0 && idle > 1.25) { idle = 0; if (n < 3) flick(TRY[(turn + n++) % TRY.length]); else { phase = 1; show(); } } else if (phase === 1 && idle > 6) { idle = 0; phase = 2; show(); } else if (phase === 2 && idle > 6.5) { idle = 0; n = 0; turn += 3; phase = 0; show(); } } });
}
