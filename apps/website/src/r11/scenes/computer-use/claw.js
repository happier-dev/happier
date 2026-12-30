// A claw machine that never grabs by itself unless you say it may. The claw stops over one thing, a ring of light shows which, and your
// Allow lets it down. See only: it may shine its light and nothing else. Let it work: it goes along the row alone. Five things an agent
// does on a sign-in screen, with the answer each gets under every setting.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, press, set, timeline } from '../scene.js';

const MODES = [['see', 'See only'], ['ask', 'Ask before each click'], ['work', 'Let it work']];
const no = (why) => ['Refused: look only', 'no', why], ask = (why) => ['Asks you first', 'ask', why], yes = (why) => ['Allowed', 'ok', why];
const LOOK = yes('Takes a fresh screenshot and reads the app’s named controls, only in the window you shared.');
const STOP = ['Agent stops at once', 'you', 'Its pending input is dropped before your clicks apply. After Hand back, it looks again before its next move.'];
/** What lies in the machine: its picture, its tag, its full name, and the verdict and reason for each setting. */
export const TOYS = [
  { toy: '<svg viewBox="0 0 100 84"><path d="M4 42q46-56 92 0-46 56-92 0z" fill="#fff"/><circle cx="50" cy="42" r="21" fill="#5b87c7"/><circle cx="50" cy="42" r="10" fill="#16181d"/><circle cx="57" cy="35" r="5" fill="#fff"/></svg>', tag: 'Look', name: 'Look at the window and read its buttons', see: LOOK, ask: LOOK, work: LOOK },
  { toy: '<b class="cuc__field">Email<i></i></b>', tag: 'Type into “Email”', name: 'Type into “Email”', see: no('In See only, every keystroke is refused before it reaches your computer.'), ask: ask('Pauses with the exact field highlighted on your phone until you tap Allow.'), work: yes('Types straight into the field in the shared window.') },
  { toy: '<b class="cuc__btn">Sign in</b>', tag: 'Click “Sign in”', name: 'Click “Sign in”', see: no('In See only, clicks are refused before they reach your computer.'), ask: ask('Shows a ring around the exact button on your phone and waits for Allow.'), work: yes('Clicks the button, and if the window moved, looks again instead of clicking blind.') },
  { toy: '<svg viewBox="0 0 80 92"><rect x="6" y="10" width="68" height="80" rx="9" fill="#c98f5a"/><rect x="14" y="20" width="52" height="62" rx="4" fill="#fff"/><rect x="26" y="3" width="28" height="16" rx="6" fill="#8b93a1"/><path d="M22 36h36M22 48h36M22 60h22" stroke="#b9b3a6" stroke-width="5" stroke-linecap="round"/></svg>', tag: 'Paste', name: 'Paste from the clipboard', see: no('Clipboard writes need See and use.'), ask: ask('Waits for your approval. What’s copied is shown to you live and never kept in logs.'), work: yes('Copies text to that computer’s clipboard. The contents are never kept in logs.') },
  { toy: '<svg viewBox="0 0 96 96"><circle cx="48" cy="52" r="42" fill="#8e2f2a"/><circle cx="48" cy="46" r="42" fill="#e0574a"/><path d="M34 52V33a4 4 0 0 1 8 0v13m0-3V27a4 4 0 0 1 8 0v18m0-14a4 4 0 0 1 8 0v15m0-8a4 4 0 0 1 8 0v18c0 13-7 20-17 20-9 0-13-5-18-14l-8-12c-3-5 4-9 7-5l4 6z" fill="#fff"/></svg>', tag: 'Take control', name: 'You press Take control', see: STOP, ask: STOP, work: STOP },
];
const GRAB = 2.7;
/** The prizes at the back: every small thing a screen is made of. */
const HEAP = ['OK', 'Cancel', '<i class="is-on"></i>', 'Next', 'Send', '<i></i>', '✓', 'Search', 'Yes', 'Open', '<i class="is-on"></i>', 'Back', 'Add', '✕', 'Copy', 'Done', '<i></i>', 'Print', 'No', 'Save'];
const HUES = ['#5b87c7', '#c9604a', '#6f9f7a', '#e8b04a', '#8a7bb5', '#4d8f93', '#cf7f93'];
const why = (toy, mode) => `<b>${TOYS[toy].name}.</b> ${TOYS[toy][mode][2]}`;

export const html = `<div class="cuc" data-mode="ask"><div class="cuc__m"><p class="cuc__top" aria-hidden="true">${'<i></i>'.repeat(64)}</p>
    <div class="cuc__glass"><div class="cuc__heap" aria-hidden="true">${Array.from({ length: 108 }, (_, i) => `<span style="--hue:${HUES[(i * 5) % 7]};--r:${((i * 47) % 50) - 25}deg;--y:${(i * 31) % 34}px">${HEAP[(i * 7) % 20]}</span>`).join('')}</div>
      <i class="cuc__rail" aria-hidden="true"></i><div class="cuc__claw" aria-hidden="true"><i class="cuc__rope"></i><svg viewBox="0 0 120 96"><path d="M42 0h36v26H42z" fill="#d7dbe2"/><path d="M34 22h52l-8 18H42z" fill="#aeb5c0"/><g fill="none" stroke="#d7dbe2" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"><path class="is-l" d="M44 38L20 58l12 32"/><path class="is-r" d="M76 38l24 20-12 32"/></g><circle cx="60" cy="38" r="7" fill="#fff2b8"/></svg><i class="cuc__cone"></i></div>
      <ul class="cuc__toys" aria-label="Five things an agent does on a sign-in screen">${TOYS.map((t, i) => `<li${i === 2 ? ' data-at' : ''}><button type="button" aria-label="${t.name.replaceAll('"', '')}"><span class="cuc__toy" aria-hidden="true">${t.toy}</span></button><p><b>${t.tag}</b><span data-tone="${t.ask[1]}">${t.ask[0]}</span></p></li>`).join('')}</ul></div>
    <div class="cuc__front"><div class="cu-keys" role="group" aria-label="What the agent may do in the window you shared">${MODES.map(([, name], i) => `<button type="button" aria-pressed="${i === 1}">${name}</button>`).join('')}</div><button type="button" class="cuc__yes">Allow</button></div></div>
  <p class="cuc__why ed-reserve"><span aria-live="polite">${why(2, 'ask')}</span>${reserveHTML(TOYS.flatMap((_, i) => MODES.map(([m]) => why(i, m))))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cuc'), glass = el.querySelector('.cuc__glass'), claw = el.querySelector('.cuc__claw'), items = [...el.querySelectorAll('.cuc__toys li')], modes = [...el.querySelectorAll('.cu-keys button')], allow = el.querySelector('.cuc__yes'), line = el.querySelector('.cuc__why span');
  let at = 2, u = STILL ? 1.5 : 2.6, /* it stands over the first thing when you arrive, and grabs it at once */ granted = 0, from = 2, mode = 'ask', held = false, shown = '';
  const verdict = () => TOYS[at][mode], centre = (i) => items[i].offsetLeft + items[i].offsetWidth / 2 + (glass.offsetWidth - items[i].parentNode.offsetWidth) / 2;
  const go = (i) => { from = at; at = i; u = STILL ? 1.5 : 0; granted = 0; };
  const step = (dt) => {
    u += dt; const [, tone] = verdict(), waits = tone === 'ask' && !granted;
    // Nobody pressed: after a moment the example says yes, so the whole idea can be seen without a hand on it.
    if (waits && u > (held ? 1e9 : 3.2)) granted = u;
    if (tone === 'ok' && !granted && u > 0.8) granted = 0.8;
    const s = granted ? u - granted : 0, look = at === 0, stop = tone === 'you', down = granted && !look ? ease(s / 0.45) - ease((s - 0.75) / 0.5) + ease((s - 1.7) / 0.4) - ease((s - 2.2) / 0.4) : 0;
    const dip = tone === 'no' && u > 0.8 ? 0.16 * Math.sin(clamp((u - 0.8) / 0.7) * Math.PI) : 0, no = tone === 'no' ? Math.sin(u * 26) * 9 * clamp(1 - Math.abs(u - 1.5) / 0.45) : 0;
    const x = centre(from) + (centre(at) - centre(from)) * ease(u / 0.65), reach = glass.offsetHeight - 252;
    claw.style.transform = `translateX(${(x + no).toFixed(1)}px)`; claw.style.setProperty('--h', `${(34 + (down + dip) * reach).toFixed(1)}px`);
    claw.toggleAttribute('data-shut', !!(granted && !look && s > 0.5 && s < 2.1)); claw.toggleAttribute('data-off', stop && u > 0.7);
    items.forEach((li, i) => { li.toggleAttribute('data-at', i === at && u > 0.55); li.toggleAttribute('data-done', i === at && !!granted && s > 1); li.firstChild.firstChild.style.transform = i === at && granted && !look && s > 0.55 ? `translateY(${(-reach * clamp(1 - down) * (s < 2.1 ? 1 : 0)).toFixed(1)}px) rotate(${(Math.sin(s * 7) * 4 * (1 - down)).toFixed(1)}deg)` : i === at && stop && u > 0.7 ? `translateY(${(-26 * Math.sin(clamp((u - 0.7) / 0.5) * Math.PI)).toFixed(1)}px)` : ''; });
    allow.toggleAttribute('data-lit', waits && u > 0.7); allow.toggleAttribute('data-down', tone === 'ask' && granted > 0 && s < 0.3);
    const text = why(at, mode); if (text !== shown) { shown = text; line.innerHTML = text; }
    if (granted ? s > GRAB + (look ? -0.4 : 0.6) : tone !== 'ask' && u > 3.4) go((at + 1) % TOYS.length);
  };
  const tags = () => { items.forEach((li, i) => { const b = li.querySelector('p span'); set(b, TOYS[i][mode][0]); b.dataset.tone = TOYS[i][mode][1]; }); el.dataset.mode = mode; };
  const api = timeline({ el, still: 0, frame: (_, dt) => step(dt) });
  modes.forEach((b, i) => { b.onclick = () => { mode = MODES[i][0]; press(modes, i); tags(); u = STILL ? 1.5 : 0.6; from = at; granted = 0; step(0); }; });
  items.forEach((li, i) => { li.firstChild.onclick = () => { held = true; go(i); step(0); }; });
  allow.onclick = () => { if (verdict()[1] !== 'ask' || granted) return; held = true; granted = u; if (STILL) { u += 1.2; } step(0); };
  return api;
}
