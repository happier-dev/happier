// A pool of accounts as three opera singers and one held note. One sings, and her breath is what is left on the account: the gown empties.
// Below the line the next one takes the note over, and it never stops. The accounts, their numbers and the three moments are the app's own.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, lerp, press, run, set } from '../scene.js';
import { person } from '../teams/people.js';
import { flat, tell } from './parts.js';

const helmet = '<path d="M34 36C18 34 8 20 12 2c8 12 18 16 28 18zM86 36c16-2 26-16 22-34-8 12-18 16-28 18z" fill="#f4e6c4"/><path d="M33 42c0-38 54-38 54 0z" fill="#d9a94a"/><rect x="31" y="37" width="58" height="8" rx="4" fill="#b98630"/>';
/** `left` is what the account has at the start and at the end of its turn, in percent; `resets` is the app's note. */
const CAST = [
  { name: 'Work Max', plan: 'Work', left: [46, 9], resets: 'resets Thu 09:00', hue: '#f2b84b', who: { hair: 'long', tint: 3, skin: 0, cloth: '#f2b84b' }, hat: helmet },
  { name: 'Personal Max', plan: 'Personal', left: [71, 0], resets: 'resets Fri 14:00', hue: '#7fc4ea', who: { hair: 'swoop', tint: 1, skin: 3, cloth: '#7fc4ea', extra: 'beard' }, hat: '' },
  { name: 'Team Backup', plan: 'Team', left: [88, 80], resets: 'resets Sat 08:00', hue: '#f09bb4', who: { hair: 'bun', tint: 4, skin: 4, cloth: '#f09bb4' }, hat: '' },
];
const STEPS = [
  { name: 'Working', at: 0, says: '<b>Work Max carries the session.</b> The other accounts wait on standby.' },
  { name: 'Early switch', at: 3.4, says: '<b>Work Max drops below 15%.</b> The next request goes to Personal Max, and the turn keeps going.' },
  { name: 'Limit reached', at: 7.2, says: '<b>Personal Max reports its usage limit mid-task.</b> Team Backup takes over.' },
], END = 11.6, LINE = 15;
const badge = (i, step) => (i === step ? 'Carrying the session' : i > step ? 'Standby' : i ? 'Limit reached' : 'Below 15%, waits for reset');
const GOWN = 'M62 96C44 104 36 130 30 160 24 200 14 236 10 262H190C186 236 176 200 170 160 164 130 156 104 138 96 120 110 80 110 62 96z', TOP = 98, FOOT = 262;
const inner = (who) => person(who).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
const singer = (s, i) => { const y = FOOT - ((FOOT - TOP) * (i ? s.left[0] : s.left[1])) / 100; return `<li data-s="${i === 1 ? 'on' : i ? 'wait' : 'out'}" style="--hue:${s.hue}"><svg viewBox="0 0 200 268" aria-hidden="true"><clipPath id="op-g${i}"><path d="${GOWN}"/></clipPath>
    <g transform="translate(40 0)"><clipPath id="op-h${i}"><path d="M-20-20H140V92Q60 112-20 92z"/></clipPath><g clip-path="url(#op-h${i})">${inner(s.who)}</g><ellipse class="op__blue" cx="60" cy="58" rx="22" ry="25" fill="#5e7fd0"/><g class="op__mouth"><ellipse cx="60" cy="69" rx="7.500" ry="9" fill="#5a1620"/><path d="M55 74q5-4 10 0-1 4-5 4t-5-4z" fill="#e8717c"/></g>${s.hat}</g>
    <path d="${GOWN}" fill="#8c4353"/><g clip-path="url(#op-g${i})"><rect class="op__fill" x="0" y="${y.toFixed(1)}" width="200" height="180" fill="${s.hue}"/></g><path d="M22 ${(FOOT - ((FOOT - TOP) * LINE) / 100).toFixed(1)}H178" stroke="#fff" stroke-width="2" stroke-dasharray="5 5" opacity=".8"/></svg>
    <p><b>${s.name}</b><strong><span>${i ? s.left[0] : s.left[1]}%</span> left</strong><span class="op__s">${badge(i, 1)}</span><small>${s.plan} plan, ${s.resets}</small></p></li>`.replace('7.500', '7.5'); };

export const html = `<div class="op"><canvas aria-hidden="true"></canvas><i class="op__c"></i><i class="op__c op__c--r"></i><p class="op__p">${flat('claude')}Claude pool</p>
  <ol>${CAST.map(singer).join('')}</ol>
  <div class="sx-f op__f"><div class="sx-k op__k" role="group" aria-label="Play the failover">${STEPS.map((s, i) => `<button type="button" aria-pressed="${i === 1}">${s.name}</button>`).join('')}</div><p class="ed-reserve"><span aria-live="polite">${STEPS[1].says}</span>${reserveHTML(STEPS.map((s) => s.says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.op'), canvas = el.querySelector('canvas'), cast = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.op__k button')], says = el.querySelector('.op__f p span');
  const parts = cast.map((li) => ({ fill: li.querySelector('.op__fill'), blue: li.querySelector('.op__blue'), mouth: li.querySelector('.op__mouth'), pct: li.querySelector('strong span'), word: li.querySelector('.op__s') }));
  let start = 0, now = 0, W = 0, mouths = [], step = -1, from = 1, since = -9, y0 = 0;
  const scene = {
    el, canvas, still: STEPS[1].at + 0.9, threshold: 0.25,
    layout(w) { W = w; const box = canvas.getBoundingClientRect(); mouths = cast.map((li) => { const r = li.querySelector('svg').getBoundingClientRect(); return [r.left - box.left + r.width / 2, r.top - box.top + r.height * 0.257, r.width / 200]; }); y0 = Math.max(24, mouths[0][1] - 128 * mouths[0][2]); },
    frame(c, t) {
      now = t; let u = t - start; if (u > END) { start = t; u = 0; }
      const at = STEPS.findLastIndex((s) => u >= s.at); if (at !== step) { from = step < 0 ? at : step; since = t; step = at; press(keys, at); tell(says, STEPS[at].says); el.style.setProperty('--x', `${mouths[at][0]}px`); cast.forEach((li, i) => { li.dataset.s = i === at ? 'on' : i < at ? 'out' : 'wait'; set(parts[i].word, badge(i, at)); }); }
      // Breath: the one who sings empties, the ones before her have what they had left.
      CAST.forEach((s, i) => { const ends = STEPS[i + 1]?.at ?? END, k = i < at ? 1 : i === at ? clamp((u - STEPS[i].at) / (ends - STEPS[i].at)) : 0, left = lerp(s.left[0], s.left[1], k); parts[i].fill.setAttribute('y', (FOOT - ((FOOT - TOP) * left) / 100).toFixed(1)); set(parts[i].pct, `${Math.round(left)}%`); parts[i].blue.style.opacity = i === at ? ease((k - 0.62) / 0.36) * (i < 2 ? 0.55 : 0) : i < at ? 0.2 : 0; const open = i === at ? 1 + Math.sin(t * 17) * 0.09 : 0; parts[i].mouth.style.transform = `scale(${open.toFixed(3)})`; });
      // The note: one ribbon from edge to edge. The colour of who sings runs outward from where she joins it.
      const [mx, my, z] = mouths[at], s = STILL ? 9 : t - since, reach = s * W * 0.9, wave = (x) => y0 + Math.sin(x * 0.0075 - t * 2.1) * 9 * z + Math.sin(x * 0.031 - t * 6) * 3.2 * z;
      const trace = (a, b) => { c.beginPath(); for (let x = a; x <= b; x += 8) c.lineTo(x, wave(x)); c.stroke(); };
      c.lineCap = 'round'; c.lineJoin = 'round';
      for (const [wide, alpha] of [[34 * z, 0.13], [11 * z, 1]]) {
        c.lineWidth = wide; c.globalAlpha = alpha; c.strokeStyle = CAST[from].hue; trace(-20, W + 20); c.strokeStyle = CAST[at].hue; trace(Math.max(-20, mx - reach), Math.min(W + 20, mx + reach));
        c.beginPath(); c.moveTo(mx + 9 * z, my); c.bezierCurveTo(mx + 74 * z, my - 6 * z, mx + 62 * z, wave(mx + 90 * z) + 34 * z, mx + 118 * z, wave(mx + 118 * z)); c.stroke();
      }
      c.globalAlpha = 1; c.fillStyle = '#fff'; for (let i = 0; i < 5; i++) { const k = STILL ? i / 5 : (t * 0.22 + i / 5) % 1, x = mx + 130 * z + k * (W - mx), y = wave(x) - 26 * z - Math.sin(k * TAU * 2) * 8, r = 6 * z; if (x > W) continue; c.globalAlpha = 0.8 * (1 - k) * clamp(k * 8); c.beginPath(); c.ellipse(x, y, r, r * 0.74, -0.4, 0, TAU); c.fill(); c.fillRect(x + r * 0.72, y - 24 * z, 2 * z, 23 * z); }
      c.globalAlpha = 1;
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { if (STILL) { start = -STEPS[i].at - 0.9 + scene.still; scene.redraw(); } else start = now - STEPS[i].at - 0.001; }; });
  return run(scene);
}
