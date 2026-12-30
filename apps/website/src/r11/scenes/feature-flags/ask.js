// The moment in the app: one sentence, an agent that puts the new checkout behind a switch, and beside the conversation the switch itself. It
// says who has it, what sends it back and to what. Its two buttons work.
import { head, icon, mark, say, tools, you } from '../../engines/aui.js';
import { STILL, set, timeline } from '../scene.js';

const STEPS = [['You', 1], ['10 in 100', 10], ['50 in 100', 50], ['Everybody', 100]];
const NEXT = ['Turn it on for you', 'Give it to 10 in 100', 'Give it to 50 in 100', 'Give it to everybody', 'Everybody has it'];
const WHO = ['Nobody, everybody gets the old one', 'You', '10 in 100 visitors', '50 in 100 visitors', 'Everybody'];

export const html = `<div class="ak" data-n="1"><div class="aui aui--split"><div class="aui__main">${head({ mark: 'm:claude', title: 'New checkout', sub: 'shop · MacBook Pro' })}
    <div class="aui-feed"><div class="aui-feed__in">${you('Put the new checkout behind a flag. First me, then 10 in 100, then everybody. If payments fail, go back.')}${tools([{ g: 'pencil', name: 'Edited', detail: 'checkout.tsx' }, { g: 'eye', name: 'Opened both versions', detail: 'desktop and phone' }], { status: icon('circleCheck', 15) })}${say('Both are in the app, and it’s switched off. When it’s live, only you see the new one, and the rest wait for your yes.')}</div></div>
    <div class="ak__c">${mark('claude', 14)}<span>What’s next?</span></div></div>
  <div class="aui__side ak__s"><p class="ak__h"><b>New checkout</b><span>Production</span></p><p class="ak__d">One page instead of three.</p>
    <dl><div><dt>Who has it</dt><dd data-who>${WHO[1]}</dd></div></dl><div class="ak__b" aria-hidden="true"><i></i></div><ol>${STEPS.map(([name]) => `<li>${name}</li>`).join('')}</ol>
    <dl><div><dt>Goes back when</dt><dd>1 in 100 payments fails</dd></div><div><dt>Goes back to</dt><dd>The old checkout</dd></div></dl>
    <p class="ak__k"><button type="button" class="go">${NEXT[1]}</button><button type="button">Turn off</button></p></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ak'), who = el.querySelector('[data-who]'), [next, off] = el.querySelectorAll('.ak__k button'); let n = 1, held = false, at = 0;
  const go = (v) => { n = v; el.dataset.n = n; set(who, WHO[n]); set(next, NEXT[n]); next.disabled = n === 4; off.disabled = n === 0; };
  next.onclick = () => { held = true; go(n + 1); }; off.onclick = () => { held = true; go(0); };
  timeline({ el, len: 9.5, frame(t) { if (STILL || held) return; const i = t < 0.4 ? 1 : t < 2.8 ? 2 : t < 5.2 ? 3 : 4; if (i !== at) { at = i; go(i); } } });
}
