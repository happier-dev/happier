// Enterprise: what a company can set up and share. Copy follows r8/lanes/enterprise-audit.md section A's website-claim column.
// Every picture of the app is a real capture through why-caps.js; the policy file and the sandbox flow are the site's dots, not app UI.
import { boot, $, $$, theme, mountPlanetStage } from '../engines/support-shim.js';
import { armCaps } from '../engines/why-caps.js';
import { reduced } from '../engines/lab-shim.js';
import { paintArt } from '../engines/art.js';

const world = boot({ current: 'enterprise' });
armCaps();

/* ── Plate art: painted once when near, again on theme or size. ── */
const arts = $$('canvas[data-art]');
const near = new WeakSet();
const paintOne = (c) => paintArt(c, { scene: c.dataset.art, theme: theme(), seed: +c.dataset.seed, pitch: innerWidth < 760 ? 4 : 5 });
const artIO = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach((e) => {
  if (e.isIntersecting && !near.has(e.target)) { near.add(e.target); paintOne(e.target); artIO.unobserve(e.target); }
}), { rootMargin: '600px 0px' }) : null;
arts.forEach((c) => (artIO ? artIO.observe(c) : paintOne(c)));
const repaintArts = () => arts.forEach((c) => { if (near.has(c)) paintOne(c); });
world.onRepaint(repaintArts);

/* ── Wires: a packet runs along each wire once, staggered, when something is sent. Nothing loops. ── */
function send(wires, { step = 140 } = {}) {
  if (reduced() || !wires.length) return;
  wires.forEach((w, i) => { w.classList.remove('send'); w.style.setProperty('--d', `${i * step}ms`); });
  void wires[0].offsetWidth;
  wires.forEach((w) => w.classList.add('send'));
}
function sendOnArrival(host, wires) {
  if (!('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { send(wires); io.disconnect(); } }, { threshold: 0.5 });
  io.observe(host);
}

/* ── The policy file. Pressing "locked" changes the file, sends it, and each machine answers as its packet lands. ── */
const policy = $('[data-policy]');
const tog = $('[data-lock]', policy);
const wires = $$('.mrow > .wire', policy);
const states = $$('[data-state]', policy);
let locked = true;
let timers = [];
tog.addEventListener('click', () => {
  locked = !locked;
  tog.textContent = String(locked); tog.setAttribute('aria-pressed', String(locked));
  tog.setAttribute('aria-label', locked ? 'Lock the Home for everyone' : 'Make the Home a default people can change');
  timers.forEach(clearTimeout); timers = [];
  if (reduced()) { states.forEach((s) => { s.closest('.mrow').dataset.v = String(locked); }); return; }
  send(wires);
  // Each machine reads the new file when its packet arrives (the packet takes 0.9 s; machines are 140 ms apart).
  states.forEach((s, i) => timers.push(setTimeout(() => {
    s.closest('.mrow').dataset.v = String(locked);
    s.classList.remove('just'); void s.offsetWidth; s.classList.add('just');
  }, 760 + i * 140)));
});
sendOnArrival(policy, wires);
const flow = $('[data-flow]');
sendOnArrival(flow, $$('.wire', flow));

/* ── FAQ: the live page's questions that are still true, plus what a company asks about 0.3. ── */
const CHEV = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const faq = $('[data-faq]');
const FAQ = [
  ['Do we have to buy an enterprise tier?', `No. There isn’t one. All Happier software is free and MIT-licensed, including everything on this page, and free to run on your own infrastructure. Paid Happier Cloud plans cover only services Happier runs for you. ${faq.dataset.planSummary} On your own server, there is nothing to count.`],
  ['Happier Cloud or self-hosted?', 'Your choice. Happier Cloud runs the Home and relay for you, so there is nothing to operate. Or run both on infrastructure you control: the server is one Docker image with SQLite or Postgres behind it. Conversations are end-to-end encrypted by default either way. Your model providers, identity provider and connected services keep their own data boundaries.'],
  ['Do we need a cloud account to use Happier?', 'No. Agents run on machines you already have: your people’s computers and the machines you share with your Team. Connecting your company’s cloud for sandboxes is an option on top, and that vendor bills you directly. Happier doesn’t sell compute; Happier Cloud charges for keeping more history.'],
  ['Which identity providers work?', 'Company sign-in works with OIDC, which covers providers such as Okta, Entra ID, Auth0 and Keycloak, and with WorkOS SSO, including SAML through WorkOS. People and Groups can sync through WorkOS Directory Sync. A self-hosted server can also restrict GitHub sign-in to your organisations and accept mTLS client certificates forwarded by your reverse proxy.'],
  ['Can admins read our conversations?', 'Conversations are end-to-end encrypted by default, and a Team or Home admin role opens no one’s private conversations. Someone who runs the machine a session works on is trusted with what is sent to that machine. A self-hosted server can choose plaintext storage instead, if you want server-side indexing; that choice is explicit and stated in the server’s policy.'],
  ['How does the policy file reach our machines?', 'With the tools you already use to manage computers. Place one file at the standard path on each macOS, Windows or Linux install. Happier reads it when the desktop app, CLI or daemon starts, so restart them after you change it. The file holds no secrets.'],
  ['Can people use company credentials without seeing them?', 'Yes. A shared credential is brokered by default: teammates use it through Happier while the source key stays with its custodian. Handing the key itself to someone is a separate choice you make explicitly.'],
  ['Can we turn features off?', 'Yes. A self-hosted server can switch features off for everyone, and clients hide what the server says is unavailable. The policy file can also turn off selected features on managed installs.'],
  ['Our organisation has zero data retention requirements.', 'Then run your own Home. Transcripts stay on infrastructure you control, encrypted, and you set how long the Home keeps them.'],
  ['What is the fastest way to evaluate it?', 'Start a team on Happier Cloud, invite one colleague, and share one machine and one conversation with them. Evaluating a self-hosted Home? Stand it up on a spare host, point one developer at it, and read <span class="token">GET /v1/features</span> to see exactly what that server tells its clients.'],
];
faq.innerHTML = FAQ.map(([a, b], i) => `<details class="qa"${i === 0 ? ' open' : ''}><summary>${a}${CHEV}</summary><div class="qa__a"><p>${b}</p></div></details>`).join('');

mountPlanetStage($('[data-stage]'));
world.ready();
let rt = 0, lastW = innerWidth; addEventListener('resize', () => { if (innerWidth === lastW) return; lastW = innerWidth; clearTimeout(rt); rt = setTimeout(() => { repaintArts(); world.setQuiet(); }, 150); }, { passive: true });
