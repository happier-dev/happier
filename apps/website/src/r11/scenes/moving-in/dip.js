// The app on a rope, dipped into a tin of paint: up it comes in the colours of your editor. Four tins hold themes that are built in, the fifth is your own
// file. The cat had her tail in it, so she matches. (The colours are the app's own palettes; Harbor stands in for a theme file of yours.)
import { composer, head, mark, say, you } from '../../engines/aui.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { T, keys, line, n, put, speak, stage } from './parts.js';

const H = 600, LIP = 470;
/** [id, name, page, side, raised, chosen, line, words, quieter, accent] */
const THEMES = [
  ['tokyo', 'Tokyo Night', '#1A1B26', '#16161E', '#282B3B', '#24283B', 'rgba(122,162,247,.16)', '#C0C8EA', '#8B91B0', '#7DCFFF'],
  ['monokai', 'Monokai Pro', '#2D2A2E', '#221F22', '#403E41', '#403E41', 'rgba(252,252,250,.12)', '#FCFCFA', '#ABAAAA', '#FFD866'],
  ['latte', 'Catppuccin Latte', '#EFF1F5', '#E6E9EF', '#DCE0E8', '#CCD0DA', 'rgba(76,79,105,.16)', '#4C4F69', '#5C5F77', '#1E66F5'],
  ['github', 'GitHub Light', '#FFFFFF', '#F6F8FA', '#EAEEF2', '#DDF4FF', 'rgba(31,35,40,.14)', '#1F2328', '#59636E', '#0969DA'],
  ['harbor', 'Your own file', '#13252C', '#0F1E24', '#20363E', '#22404A', 'rgba(125,211,199,.18)', '#D5E4E1', '#92AFAC', '#4FD1C5'],
];
const vars = (th) => ['page', 'side', 'up', 'sel', 'ln', 'fg', 'fg2', 'ac'].map((k, i) => `--w-${k}:${th[i + 2]}`).join(';');
const row = (id, name, end, on) => `<span class="dp__r"${on ? ' data-on' : ''}>${mark(id, 15)}<b>${name}</b><small>${end}</small></span>`;
const SAYS = THEMES.map(([id, name]) => (id === 'harbor' ? '<b>A theme file from VS Code.</b> Import it, and every part of the app follows.' : `<b>${name}.</b> Text, controls, diffs and code, all of it.`));
const CAT = '<path class="dp-tail" d="M-34-12q-44 6-52 40" fill="none" stroke="#3a3440" stroke-width="13" stroke-linecap="round"/><path class="dp-tip" d="M-80 8q-5 9-6 20" fill="none" stroke="var(--w-ac)" stroke-width="15" stroke-linecap="round"/><path d="M-40 0c-8-54 16-78 44-78s44 28 36 78z" fill="#3a3440"/><path d="M-14-104l-6-28 24 13zM26-104l6-28-24 13z" fill="#3a3440"/><circle cx="6" cy="-94" r="33" fill="#3a3440"/><circle cx="-5" cy="-96" r="7" fill="#e6f38c"/><circle cx="18" cy="-96" r="7" fill="#e6f38c"/><path d="M-5-101v10M18-101v10" stroke="#17140f" stroke-width="3.500" stroke-linecap="round"/><path d="M6-86l-4 4h8z" fill="#d9706c"/>';

export const html = `<div class="dp" data-theme-id="tokyo" style="${vars(THEMES[0])}">${stage(H, `<path d="M-1000 ${LIP + 60}H1000V${H}H-1000z" fill="var(--floor)"/><path d="M-1000 26H1000" stroke="var(--beam)" stroke-width="22"/><path d="M-1000 40H1000" stroke="var(--beam-2)" stroke-width="7"/><g class="dp__rope"><path d="M-150-420V0M150-420V0" stroke="var(--rope)" stroke-width="7"/><path d="M-150-10v18M150-10v18" stroke="var(--beam-2)" stroke-width="16" stroke-linecap="round"/></g><ellipse cy="${LIP}" rx="352" ry="26" fill="var(--tin-2)"/><ellipse cy="${LIP + 4}" rx="334" ry="20" fill="var(--w-ac)"/>`,
  `<div class="dp__c"><div class="dp__a"><div class="dp__w aui"><div class="dp__side" aria-hidden="true"><i></i><i></i><i></i><b>My work</b>${row('claude', 'Order form', '2m', true)}${row('codex', 'Gift cards', '1h')}${row('cursor', 'Dark menu', '3h')}${row('opencode', 'Labels', '1d')}</div><div class="dp__m">${head({ mark: 'm:claude', title: 'Order form', sub: 'shop · studio-mac' })}<div class="dp__f">${you('Can we ask for the name on the cake?')}${say('Yes. One line, at most twenty letters, so it fits.')}<p class="dp__d"><span>− order.fields = basic</span><span>+ order.fields = [...basic, cakeName]</span></p></div>${composer({ chips: [{ g: 'm:claude', label: 'Claude' }] })}</div></div></div></div>`,
  `<path d="M-352 ${LIP}q0 26 352 26t352-26v104q0 26-352 26t-352-26z" fill="var(--tin)"/><path d="M-352 ${LIP + 34}q0 26 352 26t352-26v50q0 26-352 26t-352-26z" fill="#fffaf0"/><path class="dp-drips" d="M-300 ${LIP + 18}v26M-120 ${LIP + 25}v18M90 ${LIP + 25}v34M250 ${LIP + 20}v16" stroke="var(--w-ac)" stroke-width="15" stroke-linecap="round"/><text class="dp-name" x="0" y="${LIP + 96}" text-anchor="middle" font-size="25" font-weight="600" fill="#2b2622">${THEMES[0][1]}</text><g transform="translate(452 ${LIP + 92})">${CAT}</g>`)}
  ${keys('Which colours', THEMES.map((x) => x[1]))}${line(SAYS)}</div>`;

const DIP = 0.75, END = 3.6;
export function mount(host) {
  const el = host.querySelector('.dp'), app = el.querySelector('.dp__a'), rope = el.querySelector('.dp__rope'), name = el.querySelector('.dp-name'), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')];
  let at = 0, next = 0, t = 0.6, held = false;
  const wear = (i) => { at = i; el.setAttribute('style', vars(THEMES[i])); el.dataset.themeId = THEMES[i][0]; };
  const tin = (i) => { next = i; name.textContent = THEMES[i][1]; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); speak(says, SAYS[i], held); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; tin(i); if (STILL) wear(i); else t = 0; }; });
  if (STILL) return;
  timeline({ el, frame(now, dt) {
    t += dt; if (t > END && !held) { tin((next + 1) % THEMES.length); t = 0; }
    if (at !== next && t > DIP * 0.92) wear(next);
    const down = t < DIP ? ease(t / DIP) : 1 - ease((t - DIP) / 0.85), y = down * 392, sway = Math.sin(now * 1.6) * 0.7 * (1 - down) + (t > DIP ? Math.sin((t - DIP) * 9) * 1.6 * clamp(1.6 - t) : 0);
    app.style.transform = `translate(-50%, calc(${n(y)} * var(--d))) rotate(${sway.toFixed(2)}deg)`; put(rope, `translate(0 ${n(76 + y)}) rotate(${sway.toFixed(2)} 0 -400)`);
  } });
}
