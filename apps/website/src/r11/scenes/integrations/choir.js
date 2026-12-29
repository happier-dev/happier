// Everything Happier works with, as one choir on wooden risers, wider than the screen: 180 voices, one song. A logo is a singer's face; who has none
// that may be drawn has two eyes. Your pointer is the baton: whoever you point at sings and says what it does here. Until then the sections
// take turns, and the last one of every section comes in late. What you type into the field below sings, too (pages/integrations.js filters).
import { STILL } from '../scene.js';

const ROWS = 4, ROBES = ['#8a3038', '#2a5fb5', '#3c6257', '#7a4aa8', '#c2672e', '#27506e', '#a8456b', '#5f7030'];
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const names = (g) => `${g.items.slice(0, 5).map((x) => x.name).join(', ')}${g.items.length > 5 ? ` and ${g.items.length - 5} more` : ''}`;

/** `logo(mark)` gives the address of a logo in a sheet, or nothing. */
export function choirHTML(groups, logo) {
  let col = 0; const seen = new Set();
  const singers = groups.map((g, n) => {
    const own = g.items.filter((x) => !seen.has(x.name) && seen.add(x.name)), wide = Math.ceil(own.length / ROWS);
    const out = own.map((x, i) => {
      const c = col + (i % wide), r = Math.floor(i / wide), url = x.mark && logo(x.mark);
      return `<li data-g="${g.id}" data-name="${esc(x.name)}" data-does="${esc(x.does)}" data-href="${x.href}" style="--c:${c};--r:${r};--robe:${ROBES[n % ROBES.length]};--d:${((i * 0.37) % 1).toFixed(2)}s"><i class="ch__h">${url ? `<svg><use href="${url}"/></svg>` : '<b></b><b></b>'}<u></u></i><i class="ch__b"></i></li>`;
    }).join('');
    col += wide + 0.45; return out;
  }).join('');
  const first = groups[0];
  return `<div class="ch" data-choir="" style="--cols:${col.toFixed(2)}"><div class="ch__all" aria-hidden="true"><div class="ch__steps">${Array.from({ length: ROWS }, (_, r) => `<i style="--r:${r}"></i>`).join('')}</div><ul>${singers}</ul></div>
    <svg class="ch__baton" viewBox="0 0 120 120" aria-hidden="true"><path d="M6 6 92 92" stroke="#fffaf0" stroke-width="5" stroke-linecap="round"/><path d="M84 84l20 20" stroke="#7d2f35" stroke-width="17" stroke-linecap="round"/></svg>
    <p class="ch__say"><a href="#${first.id}"><b>${esc(first.name)}</b> <span>${esc(names(first))}</span></a><button type="button" aria-pressed="false">With sound</button></p></div>`;
}

/** One soft voice a section, all of them from the same chord. */
const NOTES = [196, 246.94, 293.66, 329.63, 392, 440, 493.88, 587.33];
let audio = null;
function sing(freq, late = 0) {
  if (!audio) return; const t = audio.currentTime + late, gain = audio.createGain(); gain.connect(audio.destination); gain.gain.setValueAtTime(0, t); gain.gain.linearRampToValueAtTime(0.05, t + 0.18); gain.gain.exponentialRampToValueAtTime(0.0008, t + 1.5);
  for (const [k, type] of [[1, 'triangle'], [1.004, 'sine'], [2, 'sine']]) { const o = audio.createOscillator(); o.type = type; o.frequency.value = freq * k; o.connect(gain); o.start(t); o.stop(t + 1.6); }
}

export function mount(el, groups) {
  const all = el.querySelector('.ch__all'), people = [...all.querySelectorAll('li')], baton = el.querySelector('.ch__baton'), link = el.querySelector('.ch__say a'), sound = el.querySelector('.ch__say button'), ids = [...new Set(people.map((p) => p.dataset.g))];
  let x = 0, hands = false, seen = false, timer = 0, turn = 0, wave = 0;
  const say = (name, does, href) => { link.href = href; link.querySelector('b').textContent = name; link.querySelector('span').textContent = does; };
  /** Puts what sings in the middle, as far as there are singers on both sides. */
  function pan(list) { const mid = list.reduce((s, p) => s + p.offsetLeft + p.offsetWidth / 2, 0) / list.length, max = Math.max(0, (all.offsetWidth - el.clientWidth) / 2); x = Math.max(-max, Math.min(max, all.offsetWidth / 2 - mid)); all.style.transform = `translateX(${x.toFixed(0)}px)`; }
  const only = (list) => people.forEach((p) => p.toggleAttribute('data-on', list.includes(p)));
  function section(id) {
    const list = people.filter((p) => p.dataset.g === id), g = groups[id]; if (!list.length) return; clearTimeout(wave); only(list.slice(0, -1)); wave = setTimeout(() => { list.at(-1).setAttribute('data-on', ''); sing(NOTES[(ids.indexOf(id) + 1) % NOTES.length]); }, STILL ? 0 : 900);
    pan(list); say(g.name, g.names, `#${id}`); sing(NOTES[ids.indexOf(id) % NOTES.length]);
    const mid = list[Math.floor(list.length / 2)]; baton.style.transform = `translate(${(mid.offsetLeft + x - (all.offsetWidth - el.clientWidth) / 2 + 60).toFixed(0)}px, ${(mid.offsetTop + 70).toFixed(0)}px)`; baton.setAttribute('data-in', '');
  }
  function solo(p) { clearTimeout(wave); only([p]); say(p.dataset.name, p.dataset.does, p.dataset.href); sing(NOTES[ids.indexOf(p.dataset.g) % NOTES.length] * (1 + (people.indexOf(p) % 3) * 0.25)); }
  const next = () => { clearTimeout(timer); if (!seen || hands || STILL) return; section(ids[turn++ % ids.length]); timer = setTimeout(next, 3400); };
  const take = () => { hands = true; clearTimeout(timer); };
  el.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') return; const r = el.getBoundingClientRect(); if (e.target.closest('.ch__say')) return; el.setAttribute('data-hand', ''); baton.setAttribute('data-in', ''); baton.style.transform = `translate(${(e.clientX - r.left).toFixed(0)}px, ${(e.clientY - r.top).toFixed(0)}px)`; const p = e.target.closest('li'); if (p && !(p.hasAttribute('data-on') && link.querySelector('b').textContent === p.dataset.name)) { take(); solo(p); } });
  el.addEventListener('pointerleave', () => { el.removeAttribute('data-hand'); if (hands) { hands = false; timer = setTimeout(next, 2600); } });
  all.addEventListener('click', (e) => { const p = e.target.closest('li'); if (p) { take(); solo(p); } });
  sound.addEventListener('click', () => { audio = audio ? (audio.close(), null) : new AudioContext(); sound.setAttribute('aria-pressed', String(!!audio)); sing(NOTES[0]); sing(NOTES[2], 0.12); sing(NOTES[4], 0.24); });
  new IntersectionObserver(([e]) => { const was = seen; seen = e.isIntersecting; if (seen && !was) timer = setTimeout(next, turn ? 1200 : 500); }, { threshold: 0.2 }).observe(el); if (STILL) section(ids[0]);
  return {
    section(id) { take(); section(id); }, rest() { hands = false; timer = setTimeout(next, 1600); },
    /** Who fits what is typed sings; an empty field gives the baton back. */
    find(list) { if (!list) { this.rest(); return; } take(); clearTimeout(wave); const hit = people.filter((p) => list.has(p.dataset.name)); only(hit); baton.toggleAttribute('data-in', false); 
      if (!hit.length) { say('Nobody here by that name', 'It may still work: see below', '#main'); return; }
      const most = ids.map((id) => hit.filter((p) => p.dataset.g === id)).sort((a, b) => b.length - a.length)[0], [one] = hit; pan(most);
      if (hit.length === 1) say(one.dataset.name, one.dataset.does, one.dataset.href); else say(`${hit.length} sing along`, `${[...most, ...hit.filter((p) => !most.includes(p))].slice(0, 5).map((p) => p.dataset.name).join(', ')}${hit.length > 5 ? ' …' : ''}`, `#${most[0].dataset.g}`);
    },
  };
}
