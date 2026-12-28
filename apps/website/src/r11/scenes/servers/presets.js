// Every recipe Happier has, by name. Press a preset and its recipes light up; press a name and it becomes a preset of your own.
import { STILL, press, set, timeline } from '../scene.js';

/** What each bundled preset installs (packages/plugins/machine-recipes). */
const RECIPES = [['updates', 'Automatic security updates'], ['ssh', 'SSH hardening'], ['caddy', 'Caddy'], ['chrome', 'Chrome'], ['firewall', 'Firewall'], ['coolify', 'Coolify'], ['ban', 'fail2ban'], ['tailscale', 'Tailscale'], ['ffmpeg', 'ffmpeg'], ['docker', 'Docker Engine'], ['audit', 'Audit logging'], ['receiver', 'Backup receiver'], ['fonts', 'Fonts'], ['journal', 'Bounded journal'], ['coder', 'Coder'], ['qemu', 'Multi-arch builds'], ['dokploy', 'Dokploy'], ['display', 'Virtual display'], ['reader', 'Journal reader'], ['any', 'Any package']];
const WEB = ['updates', 'ssh', 'ban', 'audit', 'journal', 'docker', 'caddy', 'firewall'];
const PRESETS = [
  { name: 'Secure web host', has: WEB, says: 'Closed to everything but SSH and the web, with Docker and Caddy ready.' }, { name: 'Production web server', has: WEB, says: 'A secure web host for your live apps. Add Uptime Kuma from the app catalog to watch them yourself.' },
  { name: 'Private box', has: ['updates', 'ssh', 'journal', 'tailscale', 'firewall'], says: 'On your Tailscale network, with a firewall open only for SSH.' }, { name: 'Browser bot', has: ['chrome', 'fonts'], says: 'Chrome and fonts, so a Bot can browse and take screenshots.' },
];
const OWN = 'Your own. Save it, and the next server starts here.', EVERY = 5;

export const html = `<div class="ps"><div class="ps__k" role="group" aria-label="Presets">${PRESETS.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}</div>
  <ul>${RECIPES.map(([id, name], i) => `<li><button type="button" aria-pressed="${WEB.includes(id)}" style="--i:${i}">${name}</button></li>`).join('')}</ul><p aria-live="polite">${PRESETS[0].says}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ps'), keys = [...el.querySelectorAll('.ps__k button')], names = [...el.querySelectorAll('li button')], says = el.querySelector('p'); let held = false, at = 0, on = new Set(WEB);
  const show = () => { press(keys, at); names.forEach((n, i) => n.setAttribute('aria-pressed', String(on.has(RECIPES[i][0])))); set(says, at < 0 ? OWN : PRESETS[at].says); };
  const pick = (i) => { at = i; on = new Set(PRESETS[i].has); show(); };
  keys.forEach((key, i) => { key.onclick = () => { held = true; pick(i); }; });
  names.forEach((name, i) => { name.onclick = () => { held = true; at = -1; if (!on.delete(RECIPES[i][0])) on.add(RECIPES[i][0]); show(); }; });
  timeline({ el, len: EVERY * PRESETS.length, frame(t) { const i = Math.floor(t / EVERY); if (!held && !STILL && i !== at) pick(i); } });
}
