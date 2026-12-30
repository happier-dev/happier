// One sentence, one question back. Your answer decides which of the three checked setups fits.
import { STILL, set, timeline } from '../scene.js';

const ANSWERS = [['By email', 'No database to maintain, then.'], ['In a dashboard', 'Then it needs a database, and somebody to run it.'], ['Only on my own server', 'Then the site and its data stay on one computer.']];
/** The real setups for this sentence (deploy-suggested-setups, the capture in the journey above). */
const SETUPS = [['Simple preorder site', 'Static website', 'Vercel', 'No database'], ['Managed ordering app', 'Next.js', 'Railway', 'Postgres'], ['Self-hosted ordering app', 'Node.js', 'Your own server', 'SQLite']];

export const html = `<div class="dq card"><p class="dq__s">A website for my bakery, with a seasonal menu and a preorder form.</p>
  <div class="dq__q"><p><b>Where should the orders arrive?</b><span aria-live="polite">${ANSWERS[1][1]}</span></p><div role="group" aria-label="Where should the orders arrive?">${ANSWERS.map(([name], i) => `<button type="button" aria-pressed="${i === 1}">${name}</button>`).join('')}</div></div>
  <ul>${SETUPS.map(([name, from, runs, keeps], i) => `<li${i === 1 ? ' data-on' : ''}><b>${name}</b><em>Fits best</em><span>${from}</span><span>${runs}</span><span>${keeps}</span></li>`).join('')}</ul><p class="dq__f">Each one checked, with real plan facts and their dates.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.dq'), buttons = [...el.querySelectorAll('button')], setups = [...el.querySelectorAll('li')], why = el.querySelector('.dq__q span'); let picked = 1, held = false;
  const show = (i) => { picked = i; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); setups.forEach((li, k) => li.toggleAttribute('data-on', k === i)); set(why, i < 0 ? 'One question, so nothing has to be guessed.' : ANSWERS[i][1]); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; show(i); }; });
  timeline({ el, len: 11.5, frame(t) { if (STILL || held) return; const next = t < 0.5 ? -1 : Math.min(2, Math.floor((t - 0.5) / 3.4)); if (next !== picked) show(next); } });
}
