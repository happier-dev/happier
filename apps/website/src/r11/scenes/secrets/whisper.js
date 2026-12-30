// The agent needs a password. You give it to your phone, in the app's own masked field, and the phone whispers it to the server that needs it.
// The agent holds its ears shut until it is over, and only hears that it worked. The two ways to answer are real buttons in the phone.
import { btn, composer, head, icon, masked, ok, row, say, toggle } from '../../engines/aui.js';
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { attr, pose, robot, tell } from './parts.js';

const DOTS = 14, SAY = { ask: 'Deploying to staging needs the Stripe secret key.', busy: 'La la la la la', done: 'It worked. The deploy goes on.' };
/** Seconds: hands over the ears, the typing, Approve, the whisper on its way, and it is done. */
const T = { ears: 0.5, type: 0.5, typed: 1.5, press: 1.8, told: 2.9, done: 3.3, end: 7.2 };
const screen = `<div class="wh__app aui">${head({ mark: 'm:claude', title: 'Ship the billing fix', sub: 'happier · main', pill: { tone: 'needs', text: 'Needs you' } })}
  <div class="wh__feed">${say('Deploying to staging. The deploy needs the Stripe secret key, so I have asked you for it.')}<div class="wh__ok">${say(`${ok('Credential entered')} Deploy continues on staging.`)}</div></div>
  <div class="wh__comp">${composer({ placeholder: 'Message Claude', chips: [{ g: 'm:claude', label: 'Claude' }] })}</div><div class="wh__sheet"><p><b>Credential</b></p><p>Type it for this exact field, or use a Saved Secret. The model never has to read or store this credential.</p>
    <ul class="aui-group__sheet">${row({ title: 'Target', sub: 'Staging deploy · Stripe secret key' })}${row({ title: 'Value', right: masked(DOTS) })}<li class="wh__li"><button type="button" class="aui-row wh__use">${icon('key', 18)}<span class="aui-row__t"><b>Use a Saved Secret</b><small>Stripe test key</small></span>${icon('chevR', 14)}</button></li>${row({ title: 'Save for next time', right: toggle(false) })}</ul>
    <div class="aui-acts">${btn('Cancel', 'text')}<button type="button" class="aui-btn aui-btn--primary wh__go">Approve and enter</button></div></div></div>`;
const EAR = '<path d="M44 74C30 44 2 52 6 84c3 24 14 28 16 44 2 14 20 14 24 0z" fill="#e6a982"/><path d="M36 82c-8-16-20-8-17 6 2 10 9 12 10 22" fill="none" stroke="#b97650" stroke-width="5" stroke-linecap="round"/>';
const SERVER = `<svg viewBox="0 0 180 200" aria-hidden="true">${EAR}<rect x="40" y="10" width="124" height="176" rx="18" fill="#5b6c88"/>${[0, 1, 2].map((i) => `<rect x="52" y="${92 + i * 28}" width="100" height="20" rx="6" fill="#2b3547"/><circle class="wh__led" cx="66" cy="${102 + i * 28}" r="4"/><path d="M82 ${102 + i * 28}h56" stroke="#5b6c88" stroke-width="4" stroke-linecap="round"/>`).join('')}<g fill="#fff6e2"><ellipse cx="82" cy="50" rx="6" ry="8"/><ellipse cx="122" cy="50" rx="6" ry="8"/></g><path d="M92 70q10 8 20 0" fill="none" stroke="#fff6e2" stroke-width="4" stroke-linecap="round"/><path d="M58 186v8M146 186v8" stroke="#2b3547" stroke-width="12" stroke-linecap="round"/></svg>`;

export const html = `<div class="wh" data-s="quiet"><div class="wh__a"><p class="wh__b"><span>${SAY.busy}</span></p>${robot('claude', { arms: ['ears', 'down'], eyes: 'shut' })}</div>
  <div class="wh__p">${deviceHTML(screenOf('session-view-phone'), screen)}</div>
  <div class="wh__s">${SERVER}<p><b>Staging deploy</b><span>Needs the Stripe secret key</span></p></div><p class="wh__d" aria-hidden="true">${'<i></i>'.repeat(7)}</p></div>
  <div class="sx-f"><p>The value stays out of the conversation. <b>The agent only hears that it worked.</b></p></div>`;

export function mount(host) {
  const el = host.querySelector('.wh'), bot = el.querySelector('.rb'), said = el.querySelector('.wh__b span'), field = el.querySelector('.aui-masked'), go = el.querySelector('.wh__go'), use = el.querySelector('.wh__use'), phone = el.querySelector('.wh__p'), server = el.querySelector('.wh__s svg'), need = el.querySelector('.wh__s > p span'), hush = [...el.querySelectorAll('.wh__d i')], pill = el.querySelector('.aui-pill');
  let start = 0, now = 0;
  if (STILL) { [go, use].forEach((b) => { b.onclick = () => { attr(el, 'data-s', 'done'); pose(bot, 'down', 'glad'); tell(said, SAY.done); set(need, 'Running'); }; }); return; }
  /** Answered by hand: the typing is over at once. */
  go.onclick = () => { if (now - start < T.press || now - start > T.done) start = now - T.press; }; use.onclick = () => { if (now - start < T.typed || now - start > T.done) start = now - T.typed + 0.1; };
  timeline({ el, frame(t) {
    now = t; let u = t - start; if (u > T.end) { start = t; u = 0; }
    const state = u < T.ears ? 'ask' : u < T.press ? 'quiet' : u < T.done ? 'tell' : 'done', calm = state === 'ask' || state === 'done'; attr(el, 'data-s', state);
    pose(bot, calm ? 'down' : 'ears', state === 'ask' ? 'open' : state === 'done' ? 'glad' : 'shut'); tell(said, calm ? SAY[state] : SAY.busy);
    bot.style.transform = calm ? `translateY(${state === 'done' ? (-Math.abs(Math.sin((u - T.done) * 6)) * 12 * clamp(1 - (u - T.done) / 1.1)).toFixed(1) : 0}px)` : `rotate(${(Math.sin(t * 7) * 3).toFixed(2)}deg)`;
    set(field, '•'.repeat(Math.round(DOTS * clamp((u - T.type) / (T.typed - T.type)))) || 'Type it here'); field.toggleAttribute('data-empty', u < T.type + 0.05);
    set(need, u < T.told ? 'Needs the Stripe secret key' : 'Running'); const word = pill.lastChild, text = u < T.done ? 'Needs you' : 'Working'; if (word.data !== text) word.data = text;
    // The whisper: seven dots from the phone into the ear.
    if (u > T.press && u < T.done) {
      const box = el.getBoundingClientRect(), p = phone.getBoundingClientRect(), s = server.getBoundingClientRect(), above = s.bottom < p.top + 9, x0 = above ? p.left - box.left + p.width * 0.6 : p.right - box.left - 16, y0 = above ? p.top - box.top - 4 : s.top - box.top + s.height * 0.3, x1 = s.left - box.left + s.width * 0.13, y1 = s.top - box.top + s.height * 0.44;
      hush.forEach((dot, i) => { const k = clamp((u - T.press - 0.1 - i * 0.07) / 0.55); dot.style.opacity = k > 0 && k < 1 ? 1 : 0; dot.style.transform = `translate(${lerp(x0, x1, ease(k)).toFixed(1)}px, ${(lerp(y0, y1, ease(k)) - Math.sin(k * Math.PI) * 34).toFixed(1)}px)`; });
    }
    server.style.transform = u > T.told && u < T.told + 0.52 ? `translateY(${(Math.sin((u - T.told) * 12) * 5).toFixed(1)}px)` : '';
  } });
}
