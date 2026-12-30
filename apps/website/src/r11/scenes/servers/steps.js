// Words that belong to steps: one step's words at a time, all of them in the page, each keeping the room of the longest.
import { STILL, press } from '../scene.js';

const list = (points) => (points?.length ? `<ul class="ed-spot__pts">${points.map((p) => `<li>${p}</li>`).join('')}</ul>` : '');
export const wordsHTML = (steps, on = 0) => `<div class="sw__w">${steps.map((s, i) => `<article${i === on ? ' data-on' : ''}><div><h3>${s.title}</h3><p>${s.text}</p></div>${list(s.points)}</article>`).join('')}</div>`;
export const keysHTML = (steps, label, face = (s) => `<span>${s.label}</span>`, on = 0) => `<div class="sw__k" role="group" aria-label="${label}">${steps.map((s, i) => `<button type="button" aria-label="${s.label}" aria-pressed="${i === on}" style="--i:${i}">${face(s, i)}</button>`).join('')}</div>`;

/** Steps that walk by themselves until somebody presses one. `every` is seconds a step; `show(i)` draws a step; `waits(i)` holds the walk; `still` is the
 *  step shown when nothing may move; `first`, how long the first step waits. */
export function steps({ el, every, show, waits = () => false, still = 0, first = every }) {
  const keys = [...el.querySelectorAll('.sw__k button')], words = [...el.querySelectorAll('.sw__w article')]; let at = 0, since = every - first, held = false;
  const go = (i) => { at = i; since = 0; press(keys, i); words.forEach((w, k) => w.toggleAttribute('data-on', k === i)); show(i); };
  keys.forEach((key, i) => { key.onclick = () => { held = true; go(i); }; });
  go(STILL ? still : 0); since = every - first;
  return { go, get at() { return at; }, get since() { return since; }, tick(dt) { since += dt; if (!held && !waits(at) && since > every) go((at + 1) % keys.length); } };
}
