// Keep or let go, as the app shows it: the conversations that leave Happier Cloud soon, as a stack of cards. Right to keep, left to let go; with the
// finger, with the two buttons or with the arrow keys. The words on the cards and buttons are the app's own.
import { icon, mark } from '../../engines/aui.js';
import { STILL } from '../scene.js';

const CARDS = [['claude', 'Seating plan for the wedding', 'Leaves 3 December'], ['codex', 'Why is the cellar light on?', 'Leaves 3 December'], ['antigravity', 'Names for the boat', 'Leaves 4 December'], ['claude', 'Tax letter, fourth try', 'Leaves 6 December'], ['opencode', 'Recipe scaler for 40 people', 'Leaves 6 December']];
const PIN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6l-1 7 4 4H6l4-4zM12 14v7"/></svg>';
export const html = `<div class="kp"><div class="kp__w"><h3>You decide, card by card.</h3><p>Before older sessions leave Happier Cloud, the app shows them to you. Keep pins one so it stays. Let go changes nothing until its date, and then it stays in your list.</p></div>
  <div class="kp__a" role="group" aria-label="Keep or let go: an example" tabindex="0"><div class="kp__d" aria-hidden="true">${CARDS.map(([a, t, m], i) => `<article data-i="${i}"><p>${mark(a, 16)}<b>${t}</b></p><small>${m}</small><i></i><i></i></article>`).join('')}<p class="kp__end">${icon('circleCheck', 20)}<b>All set.</b><span></span></p></div>
    <div class="kp__k"><button type="button" data-do="go">Let go<kbd aria-hidden="true">←</kbd></button><button type="button" data-do="keep">${PIN}Keep<kbd aria-hidden="true">→</kbd></button></div><p class="kp__h" aria-live="polite">Swipe right to keep, left to let go.</p></div></div>`;

export function mount(host) {
  const box = host.querySelector('.kp__a'), cards = [...box.querySelectorAll('article')], end = box.querySelector('.kp__end span'), hint = box.querySelector('.kp__h'); let top = 0, kept = 0, x0 = null;
  const lay = () => { cards.forEach((c, i) => { c.dataset.p = i < top ? 'gone' : Math.min(i - top, 3); }); box.toggleAttribute('data-done', top === cards.length); };
  const decide = (keep) => {
    if (top === cards.length) { top = 0; kept = 0; cards.forEach((c) => { delete c.dataset.out; c.style.transform = ''; }); lay(); hint.textContent = 'Swipe right to keep, left to let go.'; return; }
    cards[top].style.transform = ''; cards[top].dataset.out = keep ? 'keep' : 'go'; if (keep) kept++; top++; lay();
    hint.textContent = keep ? 'Pinned. It stays on Happier Cloud.' : 'Nothing changes yet. On its date it leaves Happier Cloud and stays in your list.';
    if (top === cards.length) { end.textContent = `${kept} kept in Cloud, ${cards.length - kept} stay in your list under External.`; hint.textContent = 'Press once more to begin again.'; }
  };
  box.querySelectorAll('[data-do]').forEach((b) => { b.onclick = () => decide(b.dataset.do === 'keep'); });
  box.addEventListener('keydown', (e) => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); decide(e.key === 'ArrowRight'); });
  const deck = box.querySelector('.kp__d');
  deck.onpointerdown = (e) => { if (top === cards.length) return; x0 = e.clientX; deck.setPointerCapture(e.pointerId); cards[top].dataset.drag = ''; };
  deck.onpointermove = (e) => { if (x0 === null) return; const d = e.clientX - x0; cards[top].style.transform = `translateX(${d}px) rotate(${(STILL ? 0 : d * 0.03).toFixed(1)}deg)`; };
  deck.onpointerup = deck.onpointercancel = (e) => { if (x0 === null) return; const d = e.clientX - x0; x0 = null; delete cards[top].dataset.drag; if (e.type === 'pointerup' && Math.abs(d) > 70) decide(d > 0); else cards[top].style.transform = ''; };
  lay();
}
