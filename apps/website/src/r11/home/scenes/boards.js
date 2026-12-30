// One request; the board draws itself, and the list on it really closes things.
import { head, mark } from '../../scenes/markup.js';
import { STILL, ease, fadeUp, set, timeline, typed } from '../../scenes/scene.js';

const ASK = 'Show me sign-ups, what my agents cost, and open bugs. Let me close bugs from here.', SIGN_UPS = 1284;
const BUGS = ['Total is wrong with two coupons', 'Photo upload stops at 90%', 'Dark mode flashes on start', 'Search misses accents'], COST = [['claude', 'Claude', 38], ['codex', 'Codex', 24], ['antigravity', 'Antigravity', 9]], SUM = COST.reduce((n, [, , euro]) => n + euro, 0);
const DAYS = [27, 41, 48, 45, 37, 38, 39, 50, 57, 63, 52, 55, 48, 56, 58, 65, 76, 66, 66, 69, 67, 81, 84, 91, 85, 78, 73, 86, 90, 98];
const LINE = DAYS.map((v, i) => `${((i / (DAYS.length - 1)) * 600).toFixed(1)},${(190 - (v / Math.max(...DAYS)) * 170).toFixed(1)}`).join(' ');

export const html = ({ id, more }) => `${head({ id, h2: 'Ask for a dashboard.<br>Get one that works.' })}<p class="bd__q"><span>${ASK}</span></p>
  <div class="bd"><article class="bd__a"><header>Sign-ups<b>${SIGN_UPS}</b></header><svg viewBox="0 0 600 200" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,200 ${LINE} 600,200" fill="var(--claude)" opacity=".12"/><polyline points="${LINE}" fill="none" stroke="var(--claude)" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg><footer><span>1 December</span><span>Today</span></footer></article>
    <article class="bd__b"><header>Agent cost this week<b>€${SUM}</b></header><ul>${COST.map(([e, name, euro]) => `<li>${mark(e)}<span>${name}</span><em>€${euro}</em><u><i style="background:var(--${e});transform:scaleX(${(euro / COST[0][2]).toFixed(3)})"></i></u></li>`).join('')}</ul></article>
    <article class="bd__c"><header>Open bugs<b>${BUGS.length}</b></header><ul>${BUGS.map((bug) => `<li><button type="button" aria-pressed="false" aria-label="Close: ${bug}"><i></i><span>${bug}</span></button></li>`).join('')}</ul></article></div>
  <p class="fn__f">Build it once. It stays on your board, and it’s there on your phone too.</p><p class="sc__more">${more}</p>`;

export function mount(el) {
  const ask = el.querySelector('.bd__q span'), cards = [...el.querySelectorAll('.bd article')], chart = el.querySelector('.bd__a svg'), [signUps, cost, open] = cards.map((c) => c.querySelector('header b')), bars = [...el.querySelectorAll('.bd__b li')].map((li) => [li.querySelector('u i'), li.querySelector('em')]), bugs = [...el.querySelectorAll('.bd__c button')]; let touched = false;
  const close = (b, on) => { b.setAttribute('aria-pressed', String(on)); set(open, String(bugs.filter((x) => x.getAttribute('aria-pressed') !== 'true').length)); };
  bugs.forEach((b) => { b.onclick = () => { touched = true; close(b, b.getAttribute('aria-pressed') !== 'true'); }; });
  timeline({ el, still: 12, frame(t) {
    typed(ask, ASK, (t + 0.2) / 1.5); cards.forEach((c, i) => fadeUp(c, ease((t - 0.9 - i * 0.35) / 0.5), 18));
    const drawn = ease((t - 1.2) / 1.6), paid = ease((t - 1.6) / 1.2); chart.style.clipPath = `inset(0 ${((1 - drawn) * 100).toFixed(1)}% 0 0)`; set(signUps, String(Math.round(SIGN_UPS * drawn))); set(cost, `€${Math.round(SUM * paid)}`);
    bars.forEach(([bar, euro], i) => { bar.style.transform = `scaleX(${((COST[i][2] / COST[0][2]) * paid).toFixed(3)})`; set(euro, `€${Math.round(COST[i][2] * paid)}`); });
    if (!STILL && t > 4.4 && !touched) { touched = true; close(bugs[1], true); }
  } });
}
