// The two sides of one public link, both working: what its owner sets, as the app's Share sheet has it, and the page a guest sees.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';

const URL = 'happier.dev/a/7f3kq2', WHO = ['Anyone with the link', 'Signed-in viewers'], LASTS = ['7 days', '30 days', 'Never'], OPENS = ['Unlimited', '10', '50'];
const pick = (id, label, list, on) => `<div class="lk__r"><span>${label}</span><div class="lk__g" role="group" aria-label="${label}" data-pick="${id}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div></div>`;
const flip = (id, label) => `<div class="lk__r"><span>${label}</span><button type="button" class="lk__w" role="switch" aria-checked="true" aria-label="${label}" data-flip="${id}"><i></i></button></div>`;
/** The one sentence the choices add up to. */
const sums = (who, lasts, opens, consent, net) => `${who ? 'People signed in to your Home' : 'Anyone with the link'} can read it${consent ? ' after they agree' : ''}, ${lasts === 2 ? 'until you turn it off' : `for ${LASTS[lasts]}`}${opens ? `, ${OPENS[opens]} times at most` : ''}${net ? ', with network access off' : ''}.`;
const OFF = 'The link is off. You can make a new one any time.', SENT = 'Sent. Replies appear on this link.', WAIT = 'Comments go to the owner in Happier.';

const OWNER = `<div class="aui lk"><p class="lk__h">${icon('globe', 18)}<span><b>Public link</b><small>Opening party, read-only</small></span><button type="button" class="lk__w" role="switch" aria-checked="true" aria-label="Public link" data-flip="on"><i></i></button></p>
  <p class="lk__u"><code>${URL}</code><span class="lk__c">${icon('copy', 14)}Copy</span><span class="lk__c">QR code</span></p>
  <div class="lk__o">${pick('who', 'Who can open it', WHO, 0)}${pick('lasts', 'Expires', LASTS, 0)}${pick('opens', 'Opens', OPENS, 1)}${flip('comments', 'Allow comments')}${flip('consent', 'Require consent')}${flip('net', 'Disable network access')}</div>
  <p class="lk__s ed-reserve"><span aria-live="polite" data-sum>${sums(0, 0, 1, true, true)}</span>${reserveHTML([sums(1, 1, 1, true, true), OFF])}</p>
  <p class="lk__v">${icon('eye', 15)}<b>Opened 3 of 10 times</b><small>Last opened 2 hours ago</small></p></div>`;
const GUEST = `<div class="aui lk"><p class="lk__u lk__u--g">${icon('globe', 15)}<code>${URL}</code><small>No account needed</small></p>
  <div class="lk__d"><b>Opening party</b><p>We are opening our new shop at 4 Mill Street, next to the bridge, on Saturday, from 10 to 4.</p><p>There will be bread, nine pizzas and lemonade. <mark>Bring anyone you like.</mark> Dogs too, if they like bread.</p></div>
  <form class="lk__q"><p><i class="pf lk__f">S</i><b>Sam</b><small>Guest</small></p><div class="ed-reserve"><p data-said>Can I bring my dog? He loves bread.</p></div><div class="lk__e"><span class="ed-reserve"><span aria-live="polite" data-done>${WAIT}</span>${reserveHTML([SENT, WAIT])}</span><button type="submit" class="aui-btn aui-btn--primary">Comment</button></div></form></div>`;

export const html = `<div class="lks"><div class="ed-seg" role="group" aria-label="Whose view"><button type="button" aria-pressed="true">Owner view</button><button type="button" aria-pressed="false">Client view</button></div><div class="lks__p"><div data-on>${OWNER}</div><div inert>${GUEST}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.lks'), views = [...el.querySelectorAll('.ed-seg button')], sides = [...el.querySelectorAll('.lks__p > div')], sum = el.querySelector('[data-sum]'), form = el.querySelector('form'), card = el.querySelector('.lk');
  const picked = { who: 0, lasts: 0, opens: 1 }, flips = { on: true, comments: true, consent: true, net: true };
  const tell = () => { set(sum, flips.on ? sums(picked.who, picked.lasts, picked.opens, flips.consent, flips.net) : OFF); card.toggleAttribute('data-off', !flips.on); el.querySelector('.lk__o').inert = !flips.on; };
  views.forEach((b, i) => { b.onclick = () => { press(views, i); sides.forEach((s, k) => { s.inert = k !== i; s.toggleAttribute('data-on', k === i); }); }; });
  const groups = Object.fromEntries([...el.querySelectorAll('[data-pick]')].map((g) => [g.dataset.pick, [...g.children]])), choose = (id, i) => { picked[id] = i; press(groups[id], i); tell(); };
  Object.entries(groups).forEach(([id, all]) => all.forEach((b, i) => { b.onclick = () => choose(id, i); }));
  el.querySelectorAll('[data-flip]').forEach((b) => { b.onclick = () => { const id = b.dataset.flip; flips[id] = !flips[id]; b.setAttribute('aria-checked', String(flips[id])); tell(); }; });
  // Until somebody touches it, the owner tries the choices, and the sentence follows.
  const PLAY = [['lasts', 1], ['who', 1], ['opens', 0], ['lasts', 0], ['who', 0], ['opens', 1]]; let used = STILL, step = 0, due = 0.4; if (!STILL) sum.setAttribute('aria-live', 'off');
  ['pointerdown', 'focusin'].forEach((name) => el.addEventListener(name, () => { used = true; sum.setAttribute('aria-live', 'polite'); }));
  timeline({ el, frame(t) { if (used || t < due) return; choose(...PLAY[step++ % PLAY.length]); due = t + 2.4; } });
  form.onsubmit = (e) => { e.preventDefault(); set(form.querySelector('[data-done]'), SENT); form.querySelector('button').disabled = true; };
}
