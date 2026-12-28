// One thread as a wide river. Work branches off to a helper from another maker, runs beside it, and flows back as an answer; you can
// see it in the water from then on. On a phone the river runs down the page.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run } from '../scene.js';

/** `side` and `far` say where the branch runs, `off` and `back` where it leaves and returns, all in shares of the river. */
const HELPERS = [
  { id: 'codex', name: 'Codex', does: 'Reviews the redirect', says: 'No blocking issues.', side: -1, far: 1, off: 0.2, back: 0.52, on: true },
  { id: 'antigravity', name: 'Antigravity', does: 'Looks for edge cases', says: 'A sign-in can expire halfway.', side: 1, far: 1, off: 0.29, back: 0.77, on: true },
  { id: 'opencode', name: 'OpenCode', does: 'Writes the release note', says: 'Written, in two lines.', side: -1, far: 1, off: 0.57, back: 0.86, on: false },
];
const HUES = { dark: { claude: '229,138,99', codex: '242,239,233', antigravity: '124,156,255', opencode: '90,211,140' }, light: { claude: '190,88,46', codex: '40,38,34', antigravity: '47,91,216', opencode: '23,115,63' } };
const place = (h) => `--off:${h.off};--back:${h.back};--mid:${(h.off + h.back) / 2};--y:${(h.side * h.far).toFixed(2)}`;

export const html = `<div class="rvr"><canvas aria-hidden="true"></canvas>
  <p class="rvr__you">Before I merge: have Codex review the fix, and get a second opinion from Antigravity.</p>
  <p class="rvr__lead">${mark('claude')}<span><b>Claude Code leads</b>Keeps checking the logout path meanwhile</span></p>
  ${HELPERS.map((h) => `<div class="rvr__h" data-side="${h.side}"${h.on ? ' data-on' : ''} style="${place(h)}"><p class="rvr__d">${mark(h.id)}<span><b>${h.name}</b>${h.does}</span></p><p class="rvr__a">${h.says}</p></div>`).join('')}
  <p class="rvr__end"><b>One thread, every answer in it.</b>The expired sign-in is fixed. 13 tests pass.</p>
  <div class="rvr__k" role="group" aria-label="Who helps">${HELPERS.map((h) => `<button type="button" aria-pressed="${h.on}">${mark(h.id)}${h.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.rvr'), notes = [...el.querySelectorAll('.rvr__h')], keys = [...el.querySelectorAll('.rvr__k button')], on = HELPERS.map((h) => h.on), grown = HELPERS.map((h) => (h.on ? 1 : 0));
  let W, H, down, long, mid, reach, wide, drops = [];
  /** The drops of one frame by colour and by how strong they are, so each kind is painted in one go. */
  const LEVELS = 5, groups = Array.from({ length: Object.keys(HUES.dark).length * (LEVELS + 1) }, () => []);
  /** How far out of the river a branch is, `s` along it: 0 in the river, 1 beside it. */
  const outAt = (h, s, g) => ease((s - h.off) / 0.13) * (1 - ease((s - h.back + 0.13) / 0.13)) * g;
  const swellAt = (s) => 1 + 0.35 * Math.sin(s * 7 + 1), swayAt = (s, t) => Math.sin(s * 9 - t * 0.35) * wide * 0.16;
  /** Fine lines along the water: they give the river and its branches a body, and turn into the helper's colour on the way out. */
  function currents(c, t, hues) {
    [null, ...HELPERS].forEach((h, k) => {
      const g = h ? grown[k - 1] : 1, n = h ? 9 : 22; if (g < 0.02) return;
      const shade = down ? c.createLinearGradient(0, 0, 0, H) : c.createLinearGradient(0, 0, W, 0), a = isDark() ? 0.3 : 0.36;
      if (h) for (const [at, hue, v] of [[h.off, 'claude', 0], [h.off + 0.05, h.id, a], [h.back, h.id, a], [Math.min(1, h.back + 0.14), h.id, 0]]) shade.addColorStop(at, `rgba(${hues[hue]},${v * g})`);
      else { shade.addColorStop(0, `rgba(${hues.claude},${a})`); shade.addColorStop(1, `rgba(${hues.claude},${a})`); }
      c.strokeStyle = shade; const from = h ? h.off : 0, to = h ? Math.min(1, h.back + 0.14) : 1;
      // The middle and the width are the same for every line, so they are worked out once along the way.
      const steps = Array.from({ length: 41 }, (_, q) => { const s = lerp(from, to, q / 40), out = h ? outAt(h, s, g) : 0; return [s * long, mid + swayAt(s, t) * lerp(1, 0.5, out) + (h ? out * h.side * h.far * reach : 0), wide * lerp(swellAt(s), 0.46, out)]; });
      c.beginPath();
      for (let i = 0; i < n; i++) { const lane = ((i + 0.5) / n) * 1.7 - 0.85; steps.forEach(([x, middle, half], q) => { const y = middle + lane * half; if (q) c.lineTo(down ? y : x, down ? x : y); else c.moveTo(down ? y : x, down ? x : y); }); }
      c.stroke();
    });
  }
  const scene = {
    el, canvas: el.querySelector('canvas'), threshold: 0.15, still: 6,
    layout(w, h, phone) {
      W = w; H = h; down = phone; long = down ? H : W; mid = down ? W * 0.5 : H * 0.5; reach = down ? W * 0.34 : H * 0.36; wide = down ? 38 : 66;
      // Each drop keeps its lane across the river and its own pace; the middle runs faster than the banks.
      drops = Array.from({ length: down ? 1100 : 2600 }, (_, i) => { const lane = (hash(i, 1) + hash(i, 2)) - 1; return { lane, start: hash(i, 3), pace: (0.05 + 0.05 * (1 - lane * lane)) * (0.8 + 0.4 * hash(i, 4)), size: 0.9 + hash(i, 5) * 1.7, long: 2 + hash(i, 6) * (down ? 9 : 16), who: i % 10 < 4 ? -1 : (i % 10) % 3, glow: 0.3 + 0.7 * hash(i, 7) }; });
    },
    frame(c, t, dt) {
      const hues = HUES[isDark() ? 'dark' : 'light'], names = Object.keys(hues); c.lineWidth = 1; for (const group of groups) group.length = 0;
      grown.forEach((g, i) => { grown[i] = STILL ? Number(on[i]) : clamp(g + (on[i] ? dt : -dt) * 1.6); });
      currents(c, t, hues);
      for (const d of drops) {
        const s = STILL ? d.start : (d.start + t * d.pace) % 1, h = HELPERS[d.who], g = h ? grown[d.who] : 0;
        const out = h ? outAt(h, s, g) : 0, swell = swellAt(s), sway = swayAt(s, t);
        const across = d.lane * wide * lerp(swell, 0.46, out) + sway * lerp(1, 0.5, out) + (h ? out * h.side * h.far * reach : 0), along = s * long;
        const own = h && g > 0.02 && s > h.off + 0.03 * d.start, a = d.glow * (own ? 0.9 : 0.75) * clamp(Math.min(s, 1 - s) * 40);
        groups[names.indexOf(own ? h.id : 'claude') * (LEVELS + 1) + Math.ceil(a * LEVELS)].push(d, along, mid + across);
      }
      groups.forEach((list, k) => {
        if (!list.length) return; c.fillStyle = `rgba(${hues[names[Math.floor(k / (LEVELS + 1))]]},${(k % (LEVELS + 1)) / LEVELS})`;
        for (let i = 0; i < list.length; i += 3) { const { size, long: len } = list[i]; if (down) c.fillRect(list[i + 2], list[i + 1], size, len); else c.fillRect(list[i + 1], list[i + 2], len, size); }
      });
    },
  };
  keys.forEach((key, i) => { key.onclick = () => { on[i] = !on[i]; key.setAttribute('aria-pressed', String(on[i])); notes[i].toggleAttribute('data-on', on[i]); if (STILL) scene.redraw(); }; });
  return run(scene);
}
