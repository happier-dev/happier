// One change, read by another agent. Its note sits on the line; the fix lands under it; you say yes.
import { head, mark } from '../../scenes/markup.js';
import { STILL, ease, fadeUp, set, timeline } from '../../scenes/scene.js';

const code = (n, text, cls = '') => `<p${cls && ` class="${cls}"`}><i>${n}</i><code>${text}</code></p>`;
const note = (e, name, text) => `<div class="rv__n">${mark(e)}<p><b>${name}</b>${text}</p></div>`;

export const html = ({ id, more }) => `<div class="rv sc__two">${head({ id, more, left: true, h2: 'Checked by an agent that didn’t write it.', p: 'Codex writes, Claude reviews, or the other way round. A second pair of eyes catches what the first one can’t see.', extra: '<p class="rv__y"><button type="button" class="act">Approve</button><span>1 finding, fixed</span></p>' })}
  <div class="rv__c card"><header>${mark('codex')}averageOrder.ts<em>written by Codex</em></header><div class="rv__l">
    ${code(41, 'export function averageOrder(orders) {')}${code(42, '  const total = orders.reduce(sum, 0)')}${code(43, '  return total / orders.length', 'rv__was is-old')}
    ${note('claude', 'Claude', 'With no orders yet, this divides by zero.')}${code(43, '  return total / (orders.length || 1)', 'rv__fix')}
    ${note('codex', 'Codex', 'Good catch. Fixed, and there’s a test for it.')}${code(44, '}')}</div></div></div>`;

export function mount(el) {
  const was = el.querySelector('.rv__was'), fix = el.querySelector('.rv__fix'), [finding, reply] = el.querySelectorAll('.rv__n'), yes = el.querySelector('.rv__y button'), state = el.querySelector('.rv__y span'); let approved = 0;
  const scene = timeline({ el, still: 7, frame(t) {
    if (!STILL && t > (approved ? approved + 3.5 : 11)) { scene.t = 0; approved = 0; return; }
    const show = (n, from) => fadeUp(n, ease((t - from) / 0.5), 8); show(finding, 0.5); show(fix, 2.4); show(reply, 3.1);
    was.classList.toggle('is-old', t > 2.4); was.classList.toggle('is-hit', t > 0.5 && t < 2.4); yes.disabled = t < 3.7 || !!approved;
    set(state, approved ? 'Merged.' : t < 0.5 ? 'Claude is reading…' : t < 3.7 ? '1 finding' : '1 finding, fixed');
  } });
  yes.onclick = () => { approved = scene.t; scene.redraw(); };
}
