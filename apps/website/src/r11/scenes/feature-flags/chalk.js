// A shop front where everything is carved in stone, except one number: that is chalk on a small slate. The stonemason was needed once, to cut
// the place for it. Since then the shopkeeper wipes it with her sleeve and writes another, and he can go on with his sandwich.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';

const AMOUNTS = [25, 40, 60], BASKETS = [22, 28, 34, 43, 52, 67], LOOKS = [['#c9693f', '#5a3a26', '#f0c39c'], ['#5c7fb8', '#1d1a1c', '#a96f49'], ['#d8a24a', '#8d8a87', '#eebf9b'], ['#6e9e7c', '#3a2a24', '#d9a077'], ['#a9779a', '#c98b3c', '#f3cdab'], ['#4d6f86', '#231d1d', '#8a5638']];
const MASON = { before: 'New number? I can come on Tuesday.', after: 'Oh. Never mind.' };
const says = (n) => `<b>Free from €${n}.</b> ${BASKETS.filter((b) => b >= n).length} of these ${BASKETS.length} orders go out for free, from the next page they open.`;
const customer = (b, i) => { const [coat, hair, skin] = LOOKS[i]; return `<li data-b="${b}"${b >= 40 ? ' data-on' : ''}><p>€${b}</p><svg viewBox="0 0 110 170" aria-hidden="true"><path d="M46 122v38M64 122v38" stroke="#3a3430" stroke-width="10" stroke-linecap="round"/><path d="M42 163h8M62 163h8" stroke="#201b18" stroke-width="9" stroke-linecap="round"/><path d="M29 130V86c0-15 11-23 26-23s26 8 26 23v44z" fill="${coat}"/><circle cx="55" cy="42" r="19" fill="${skin}"/><path d="M35 42c-2-18 8-26 20-26s22 8 20 26c-5-8-10-12-20-12s-15 4-20 12z" fill="${hair}"/><circle cx="49" cy="43" r="2.2" fill="#2a1a14"/><circle cx="62" cy="43" r="2.2" fill="#2a1a14"/><path class="ck-m" d="M49 53h12"/>
  <g class="ck-self"><path d="M33 80 24 112M77 80l9 32" stroke="${coat}" stroke-width="11" stroke-linecap="round"/><path d="M10 114h28l-3 34H13zM72 114h28l-3 34H75z" fill="#ecd6ad"/><path d="M17 114c0-9 14-9 14 0M79 114c0-9 14-9 14 0" fill="none" stroke="#a9834a" stroke-width="2.6"/></g>
  <g class="ck-free"><path d="M33 80 14 56M77 80l19-24" stroke="${coat}" stroke-width="11" stroke-linecap="round"/><circle cx="12" cy="53" r="6" fill="${skin}"/><circle cx="98" cy="53" r="6" fill="${skin}"/></g></svg><span><i>Delivered </i>free</span></li>`; };
const MASON_SVG = `<svg viewBox="0 0 190 210" aria-hidden="true"><path d="M24 158h84v46H24z" fill="#9a8f7e"/><path d="M24 158h84v9H24z" fill="#b5a996"/><path d="M58 156h34v44M58 156h20v46" stroke="#4a5568" stroke-width="16" fill="none" stroke-linejoin="round" stroke-linecap="round"/><path d="M88 203h12M72 205h12" stroke="#2b2622" stroke-width="12" stroke-linecap="round"/><path d="M38 158v-44c0-17 11-26 25-26s25 9 25 26v44z" fill="#d9d2c4"/><path d="M46 158v-52h34v52z" fill="#8a6b47"/><circle cx="64" cy="66" r="21" fill="#e7b18a"/><path d="M42 62c2-20 14-25 22-25s20 5 22 25z" fill="#6b7f8c"/><path d="M40 62h52" stroke="#566773" stroke-width="6" stroke-linecap="round"/><path d="M50 74c4 14 24 14 30 0-8 4-22 4-30 0z" fill="#d8d2c8"/><circle cx="68" cy="67" r="2.3" fill="#2a1a14"/><circle cx="80" cy="67" r="2.3" fill="#2a1a14"/>
  <g class="ck-tool"><path d="M82 104l26 8" stroke="#d9d2c4" stroke-width="13" stroke-linecap="round"/><path d="M112 118V78" stroke="#8a5a34" stroke-width="6" stroke-linecap="round"/><path d="M98 66h30v18H98z" fill="#6f7a80"/></g><g class="ck-eat"><path d="M82 106l16-18" stroke="#d9d2c4" stroke-width="13" stroke-linecap="round"/><path d="M88 74l28-6 3 8-28 8z" fill="#e8c48d"/><path d="M90 80l28-6" stroke="#6fa052" stroke-width="4"/></g><path d="M126 186h54v18h-54zM138 186v-10h30v10" fill="none" stroke="#7a5636" stroke-width="7"/><path d="M130 190h46v12h-46z" fill="#9a6f45"/></svg>`;

export const html = `<div class="ck" data-n="0"><div class="ck__w"><p class="ck__c"><span>Rye &amp; Co.</span><b>Free delivery from</b></p><p class="ck__s"><b>€40</b><i></i></p></div>
  <div class="ck__g"><div class="ck__m">${MASON_SVG}<p><span>${MASON.before}</span></p></div><ul>${BASKETS.map(customer).join('')}</ul></div>
  <div class="ck__f"><div class="ck__k" role="group" aria-label="Free delivery from">${AMOUNTS.map((n) => `<button type="button" aria-pressed="${n === 40}">€${n}</button>`).join('')}</div><p class="ed-reserve"><span aria-live="polite">${says(40)}</span>${reserveHTML(AMOUNTS.map(says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ck'), slate = el.querySelector('.ck__s'), number = slate.querySelector('b'), folk = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.ck__k button')], line = el.querySelector('.ck__f p span'), bubble = el.querySelector('.ck__m p span'); let n = 40, held = false, step = 0, timer = 0;
  const show = () => { set(number, `€${n}`); folk.forEach((f) => f.toggleAttribute('data-on', +f.dataset.b >= n)); };
  const write = (next) => {
    if (next === n) return; n = next; press(keys, AMOUNTS.indexOf(n)); line.innerHTML = says(n); el.toggleAttribute('data-eat', true); set(bubble, MASON.after); if (STILL) { show(); return; }
    slate.dataset.wipe = ''; clearTimeout(timer); timer = setTimeout(() => { show(); slate.dataset.write = ''; }, 420); setTimeout(() => { delete slate.dataset.wipe; delete slate.dataset.write; }, 1050);
  };
  keys.forEach((b, i) => { b.onclick = () => { held = true; write(AMOUNTS[i]); }; });
  timeline({ el, len: 11.5, frame(t) { if (STILL || held) return; const i = t < 0.3 ? 0 : t < 4 ? 1 : t < 7.6 ? 2 : 3; if (i === step) return; step = i; if (i) write([0, 25, 60, 40][i]); else { el.toggleAttribute('data-eat', false); set(bubble, MASON.before); } } });
}
