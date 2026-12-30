// Musical chairs. While the music plays, a change is only being tried: everybody walks round, and when it stops you see who has a chair.
// Three have none, and you know their names before anything is saved. Bring three chairs, and everybody sits.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { PEOPLE, person, somebody } from '../teams/people.js';

const COUNT = 22, STEP = 92, SEAT = 250, x0 = (i) => (i - (COUNT - 1) / 2) * STEP;
/** The three who have no chair until you bring one, by place in the row, each with the app’s own reason. */
const JONAS = 8, OLA = 11, PRIYA = 14, SPECIAL = { [JONAS]: { name: 'Jonas Weber', note: 'Has the same UPN as Jona Weber' }, [OLA]: { name: 'Ola Berg', note: 'Would lose the only way to sign in' }, [PRIYA]: { name: 'Priya Nair', note: 'Signs in once with a newer certificate' } };
const CHAIRS = ['#e0604f', '#f0b13d', '#3f8fc4', '#3c9c84', '#8b6cc7'];
const chair = (i) => `<svg viewBox="0 0 84 150" aria-hidden="true"><path d="M14 8c0-6 56-6 56 0l4 66H10z" fill="${CHAIRS[i % 5]}"/><path d="M24 18v46M42 16v48M60 18v46" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".32"/><path d="M4 74h76v13H4z" fill="${CHAIRS[i % 5]}"/><path d="M4 82h76v5H4z" fill="#000" opacity=".16"/><path d="M12 87v58M72 87v58" stroke="${CHAIRS[i % 5]}" stroke-width="9" stroke-linecap="round"/></svg>`;
const OLAF = { hair: 'curls', tint: 3, skin: 0, cloth: '#4f7fae', extra: 'glasses' };
const guest = (i) => { const who = i === JONAS ? PEOPLE.jonas : i === PRIYA ? PEOPLE.priya : i === OLA ? OLAF : somebody(i * 5 + 3), s = SPECIAL[i]; return `<li data-i="${i}">${person(who, { full: true }).replace('<path d="M50 150v76M71 150v76"', '<path class="mi-legs" d="M50 150v76M71 150v76"')}${s ? `<p><b>${s.name}</b>${s.note}</p>` : ''}</li>`; };
const BAND = '<svg class="mi-chair__m" viewBox="0 0 150 190" aria-hidden="true"><path d="M20 186h110l-10-56H30z" fill="#7a4a30"/><path d="M30 130h90v10H30z" fill="#5d3622"/><ellipse cx="75" cy="128" rx="44" ry="8" fill="#17161a"/><ellipse class="mi-chair__d" cx="75" cy="127" rx="14" ry="3" fill="#e0604f"/><path d="M84 126c26-6 26-34 18-52" fill="none" stroke="#d9a441" stroke-width="7" stroke-linecap="round"/><path d="M106 82C92 40 60 24 22 26 8 28 4 44 14 56c22 20 58 30 92 26z" fill="#f0bf5a"/><path d="M22 26C8 28 4 44 14 56c8-2 14-22 8-30z" fill="#a97722"/></svg>';
const SAYS = { play: 'Recognise people by sign-in name instead of email? The music plays, and nothing is saved.', stop: '<b>41 people move by themselves.</b> Three would be left standing, so nothing is saved.', done: '<b>Everybody has a chair.</b> Now you can save it.' };

export const html = `<div class="mi mi-chair" data-s="stop"><div class="mi-chair__s"><div class="mi-chair__w"><ol class="mi-chair__c" aria-hidden="true">${Array.from({ length: COUNT }, (_, i) => `<li style="left:${x0(i)}px"${SPECIAL[i] ? ' data-new' : ''}>${chair(i)}</li>`).join('')}</ol><ol class="mi-chair__g">${Array.from({ length: COUNT }, (_, i) => guest(i)).join('')}</ol>${BAND}<i class="mi-chair__n" aria-hidden="true">♪</i><i class="mi-chair__n" aria-hidden="true">♫</i></div></div>
  <button type="button" class="mi-go"><span class="ed-reserve"><span>Bring three chairs</span>${reserveHTML(['Bring three chairs', 'Play it again'])}</span></button><p class="mi-say ed-reserve"><span aria-live="polite">${SAYS.stop}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.mi-chair'), folk = [...el.querySelectorAll('.mi-chair__g li')], notes = [...el.querySelectorAll('.mi-chair__n')], button = el.querySelector('.mi-go'), label = button.querySelector('.ed-reserve > span'), told = el.querySelector('.mi-say span'); let state = '', since = 0, now = 0, held = false;
  const go = (s) => { state = s; since = STILL ? -99 : now; el.dataset.s = s; if (told.innerHTML !== SAYS[s]) told.innerHTML = SAYS[s]; set(label, s === 'done' ? 'Play it again' : 'Bring three chairs'); };
  go(STILL ? 'stop' : 'play');
  const scene = timeline({ el, frame(t) {
    now = t; const u = t - since; if (!STILL) { if (state === 'play' && u > 2.2) go('stop'); else if (state === 'stop' && u > (held ? 12 : 4.4)) go('done'); else if (state === 'done' && u > (held ? 9 : 3.4)) go('play'); }
    const v = t - since;
    folk.forEach((li, i) => {
      const lone = !!SPECIAL[i]; let x = x0(i), y = 0, go = 0, sit = 0;
      if (state === 'play') { go = Math.min(1, v * 4) * clamp((2.2 - v) * 3); x += Math.sin(clamp(v / 2.2) * Math.PI) * 74; } else if (state === 'stop') sit = lone ? 0 : ease(v / 0.35 - (i % 4) * 0.12); else sit = lone ? ease((v - 0.5) / 0.35) : 1;
      const step = STILL ? 0 : Math.sin(t * 9 + i * 1.8); y = sit * 34 - Math.abs(step) * 9 * go; const look = lone && state === 'stop' && !STILL ? Math.sin(t * 3.4 + i) * 4 : 0;
      li.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(step * 4 * go + look * 0.4).toFixed(1)}deg)`; li.style.setProperty('--sit', sit.toFixed(2)); li.style.zIndex = sit > 0.5 ? 2 : 3;
    });
    notes.forEach((n, i) => { const q = state === 'play' && !STILL ? ((t + i * 0.6) % 1.2) / 1.2 : 0; n.style.opacity = q ? (1 - q) * clamp(q * 6) : 0; n.style.transform = `translate(${-20 - q * 70 + i * 26}px, ${-q * 90}px)`; });
  } });
  button.onclick = () => { held = true; go(state === 'done' ? 'play' : 'done'); scene.redraw(); };
}
