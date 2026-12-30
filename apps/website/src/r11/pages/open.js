// /open: how Happier stays free. Words from the R20 copy deck (owner 2026-12-04: free and accessible to everyone, and
// honest that building it costs money); the money rules are the 0.2 site's (components/MoneySheet.tsx in the 0.2 tree).
// The money sheet reads finances.json from stats.happier.dev with the same whole-document check; until an approved month
// is published the page has no money section at all (owner 2026-12-16); the limit log is
// data/limitChanges.ts. The supporter planet is the shared one from /supporters (engines/supporter-planet.js).
import { boot, $, $$, q, stateBar, mountPlanetStage, avatar } from '../engines/support-shim.js';
import { segmentWords } from '../../i18n/segmentWords';
import { mountMoneySheet } from '../engines/money-sheet.js';
import { mountOpenPlanet } from '../engines/open-planet.js';
import { reduced } from '../engines/lab-shim.js';
import { escapeHtml as esc } from '../engines/publicWalls.ts';

const copy = JSON.parse(document.getElementById('main').dataset.pageCopy);
const locale = document.documentElement.lang;
const world = boot();
const purchasesLive = q.get('purchases') !== 'off';

/* The actions are in the page as they are with purchases open; before purchases (?purchases=off) the paid ones leave. */
if (!purchasesLive) $$('[data-purchase]').forEach((el) => el.remove());

/* Only an approved, whole finances.json puts figures in the section; the hero names the numbers only then. */
const sheet = mountMoneySheet({ copy, locale, onFigures: () => { $('[data-hero-lede]').textContent = `${copy.everyPartOfHappierIs} ${copy.publishMonthly}`; } });

const planet = mountOpenPlanet($('#supporters [data-supporter-planet]'), { copy, locale });

/* ── The manifesto: light moves across the words with reading position ── */
const litEls = $$('[data-lit]');
function armLit() {
  if (reduced() || q.get('lit') === 'off') return;
  const words = [];
  litEls.forEach((p) => { p.innerHTML = segmentWords(p.textContent).map(({ text, joiner }) => `<span class="w">${esc(text)}</span>${joiner}`).join(''); words.push(...$$('.w', p)); });
  const host = $('.manifesto'); if (!host) return; let raf = 0, onscreen = true; const N = words.length; const prev = new Float32Array(N).fill(-1);
  const update = () => {
    raf = 0; const r = host.getBoundingClientRect(); const vh = innerHeight;
    const p = (vh * 0.82 - r.top) / (r.height + vh * 0.2); const front = p * (N + 10);
    for (let i = 0; i < N; i++) {
      const a = Math.min(1, Math.max(0, (front - i) / 10)); if (a === prev[i]) continue; prev[i] = a;
      const s = words[i].style; s.setProperty('--w', a.toFixed(3)); s.setProperty('--g', (4 * a * (1 - a)).toFixed(3));
    }
  };
  const queueUpdate = () => { if (!onscreen || raf) return; raf = requestAnimationFrame(update); };
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => {
      const was = onscreen;
      onscreen = e.isIntersecting;
      if (onscreen) queueUpdate();
      else if (was) { if (raf) { cancelAnimationFrame(raf); raf = 0; } update(); }
    }, { rootMargin: '200px 0px' }).observe(host);
  }
  addEventListener('scroll', queueUpdate, { passive: true });
  addEventListener('resize', queueUpdate, { passive: true });
  update();
}
armLit();

/* ── World ── */
const copyEl = $('.oframe__copy');
const heroGeo = (W, H) => { const narrow = W < 700; const R = Math.max(W * (narrow ? 1.1 : 0.62), H * 0.9); const limb = Math.max(copyEl.offsetHeight + (narrow ? 56 : 84), H * 0.6); return { cx: W / 2, cy: limb + R, R }; };
mountPlanetStage($('[data-hero-stage]'), { geo: heroGeo, surface: [2.5, 2.4, 0.25], atmosphere: 0.62 });
mountPlanetStage($('[data-stage]'));
$('[data-sig]').innerHTML = avatar(44, 'LB', false, 'linear-gradient(135deg,#ffb14a,#cc4058 60%,#2856c4)');
world.onRepaint(sheet.chart); world.onRepaint(sheet.cover); world.onRepaint(() => planet.repaint());
stateBar([{ key: 'purchases', options: [['on', 'Purchases live'], ['off', 'Before purchases']] }]);
world.ready();
let rt = 0; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { sheet.chart(); planet.resize(); world.setQuiet(); }, 150); });
