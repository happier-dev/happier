// /status: the monitor's latest answer as the hero, asked again about once a minute while the tab is visible.
// The prerendered card is the monitor's SVG badge (pages/html/status.ts); this script replaces it with the designed state.
import { boot, $, mountPlanetStage } from '../engines/support-shim.js';
import { CLOUD_STATUS_BADGE_URL, checkCloudStatus } from '../engines/cloudStatus.ts';

const INCIDENTS = '#incidents';
const REPORT = '#report';
const EVERY_MS = 60_000;

/* One entry per state: the hero's title, the card's label and line, and the words announced when the state changes. */
const STATES = {
  checking: { title: 'Checking Happier Cloud…', label: 'Checking', line: 'Asking the monitor for its latest report.' },
  up: { title: 'Happier Cloud is up.', label: 'Operational', line: 'The monitor reports no problem.' },
  down: {
    title: 'Happier Cloud is down.', label: 'Down',
    line: `The monitor reports a problem. Follow it in <a class="ul" href="${INCIDENTS}">past incidents</a>, or <a class="ul" href="${REPORT}">tell us what you see</a>.`,
  },
  unavailable: {
    title: 'We can’t reach the monitor.', label: 'Status unavailable',
    line: 'We couldn’t reach the status monitor, so this page can’t say whether Happier Cloud is up. It tries again every minute.',
  },
};

const world = boot();
const card = $('[data-status]');
const title = $('[data-status-title]');
const announce = $('[data-status-announce]');
const time = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' });

card.innerHTML = `<div class="stcard__state">
    <span class="orb" aria-hidden="true"><i></i></span>
    <div class="stcard__words"><b data-status-label></b><span data-status-line></span></div>
  </div>
  <div class="stcard__meta">
    <span class="stcard__when" data-status-when></span>
    <button class="stcard__check" type="button" data-status-check>Check now</button>
  </div>
  <p class="stcard__source">Reported by <img src="${CLOUD_STATUS_BADGE_URL}" alt="" height="20" decoding="async"></p>`;
/* The source line shows the monitor's own badge; it leaves when the badge cannot load either. */
$('.stcard__source img').addEventListener('error', (e) => { e.currentTarget.parentElement.hidden = true; });
const when = $('[data-status-when]');
const button = $('[data-status-check]');

let state = 'static';
let lastAsked = 0;
let asking = false;

function show(next) {
  const s = STATES[next];
  if (next !== state) {
    card.dataset.state = next;
    title.textContent = s.title;
    $('[data-status-label]').textContent = s.label;
    $('[data-status-line]').innerHTML = s.line;
    /* The answer settles in place: the title and the card's words fade up together (nothing moves under reduced motion). */
    for (const el of [title, $('.stcard__words')]) { el.classList.remove('st-in'); void el.offsetWidth; el.classList.add('st-in'); }
    /* Announce a state once, when it changes; never the first "checking". */
    if (next !== 'checking') announce.textContent = `${s.label}: ${s.title}`;
    state = next;
  }
}

async function ask() {
  if (asking) return;
  asking = true;
  card.dataset.busy = 'true';
  button.disabled = true;
  button.textContent = 'Checking…';
  if (state === 'static') show('checking');
  const result = await checkCloudStatus();
  lastAsked = Date.now();
  asking = false;
  delete card.dataset.busy;
  button.disabled = false;
  button.textContent = result === 'unavailable' ? 'Try again' : 'Check now';
  const at = new Date(lastAsked);
  when.innerHTML = `<span class="nw">${result === 'unavailable' ? 'Tried' : 'Checked'} at <time datetime="${at.toISOString()}">${time.format(at)}</time></span> <span class="nw">Updates every minute</span>`;
  show(result);
}

button.addEventListener('click', ask);
/* About once a minute, only while someone can see the page; coming back to a stale tab asks at once. */
setInterval(() => { if (document.visibilityState === 'visible') void ask(); }, EVERY_MS);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastAsked >= EVERY_MS) void ask();
});
void ask();

/* ── World: the planet rises under the card, as on /open. ── */
const copyEl = $('.stframe__copy');
const heroGeo = (W, H) => { const narrow = W < 700; const R = Math.max(W * (narrow ? 1.1 : 0.62), H * 0.9); const limb = Math.max(copyEl.offsetHeight + (narrow ? 80 : 96), H * 0.62); return { cx: W / 2, cy: limb + R, R }; };
mountPlanetStage($('[data-hero-stage]'), { geo: heroGeo, surface: [2.5, 2.4, 0.25], atmosphere: 0.62 });
world.ready();
