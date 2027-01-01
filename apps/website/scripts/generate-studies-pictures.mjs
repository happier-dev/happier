// Photographs the scenes of /studies for its question cards and the picture that goes with a shared link: public/r11/studies/<question>-<theme>.webp (640 x 320) and
// public/images/og-studies.png. Usage: node scripts/generate-studies-pictures.mjs <address of a running site, e.g. http://127.0.0.1:5173> [question …]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

/** Question: [what to photograph, which way it is done, after how many seconds]. */
const AT = {
  split: ['.wy', 0, 2.7], 'how-many': ['.wy', 0, 2.2], 'hand-out': ['.wy', 1, 1.1], talk: ['.wy', 0, 2.8], cost: ['.wy', 1, 1.4], review: ['.wy', 1, 2.6], nod: ['.wy', 0, 2.4], attempts: ['.wy', 0, 2.4], faster: ['.wy', 0, 1.9], ask: ['.wy', 1, 2.6],
  yes: ['.wy', 0, 4.4], 'at-once': ['.wy', 1, 2], 'take-over': ['.wy', 0, 4.3], rules: ['.wy', 1, 2.1], skills: ['.wy', 1, 2], 'agents-md': ['.wy', 2, 2.4], 'at-the-start': ['.wy', 1, 3.9], tricked: ['.wy', 0, 1.5], 'how-long': ['.wy', 1, 1.8],
};
/** How much of the scene is in the picture: its width, as a share of its height. */
const WIDE = { split: 2, 'hand-out': 2, faster: 2, cost: 2, talk: 2 };
const [site, ...only] = process.argv.slice(2), root = new URL('../public/', import.meta.url).pathname, b = await chromium.launch();
mkdirSync(`${root}r11/studies`, { recursive: true });
for (const theme of ['light', 'dark']) {
  const p = await b.newPage({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: 1.5 }); await p.addInitScript((t) => localStorage.setItem('happier:theme', t), theme); await p.goto(`${site}/studies`, { waitUntil: 'load', timeout: 120000 }); await p.waitForTimeout(1500);
  await p.addStyleTag({ content: '.wy-v, .wy-g, .nav, header { visibility: hidden !important; }' });
  for (const [id, [what, way, s]] of Object.entries(AT)) {
    if (only.length && !only.includes(id)) continue; const box = p.locator(`#${id} ${what === '.wy' ? '.wy-s' : what}`), keys = p.locator(`#${id} .wy .ac-k button`);
    await box.evaluate((e) => { const r = e.getBoundingClientRect(); scrollTo({ top: r.top + scrollY - 90, behavior: 'instant' }); }); await p.waitForTimeout(300); if (what === '.wy') await keys.nth(way).click(); await p.waitForTimeout(s * 1000);
    const r = await box.boundingBox(), wide = what === '.wy', w = wide ? Math.min(1300, r.height * (WIDE[id] ?? 1.72)) : r.width + 80, h = w / 2, x = wide ? (1300 - w) / 2 : r.x - 40, y = wide ? r.y + (id === 'ask' ? 0 : r.height - h) : r.y + r.height / 2 - h / 2;
    await sharp(await p.screenshot({ clip: { x, y, width: w, height: h } })).resize(640, 320).webp({ quality: 82 }).toFile(`${root}r11/studies/${id}-${theme}.webp`); console.log(theme, id);
  }
  await p.close();
}
// The picture that goes with a shared link: three scenes, and what the page is.
if (!only.length || only.includes('og')) {
  const pic = (id) => `<img src="${site}/r11/studies/${id}-light.webp">`, p = await b.newPage({ viewport: { width: 1200, height: 630 } });
  await p.goto(`${site}/studies`, { waitUntil: 'load', timeout: 120000 }); // for the site's own typeface
  await p.evaluate(({ html, css }) => { document.body.innerHTML = html; document.head.insertAdjacentHTML('beforeend', `<style>${css}</style>`); }, {
    html: `<main class="og"><section><h1>What works with AI agents.<br>And what doesn’t.</h1><p>${process.env.STUDIES ?? 'All the'} studies, played again in pictures. happier.dev/studies</p></section><div>${['review', 'yes', 'at-once'].map(pic).join('')}</div></main>`,
    css: '.og{position:fixed;inset:0;z-index:99999;box-sizing:border-box;width:1200px;height:630px;padding:60px 52px 56px;background:#fffdf8;color:#1c1a18;display:flex;flex-direction:column;justify-content:space-between}.og h1{margin:0;font-size:82px;font-weight:600;line-height:1.03;letter-spacing:-.052em;color:#1c1a18}.og p{margin:22px 0 0;font-size:29px;letter-spacing:-.02em;color:#5a554f;max-width:none}.og div{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}.og img{display:block;width:100%;aspect-ratio:1.62;object-fit:cover;border-radius:24px}',
  });
  await p.waitForLoadState('networkidle'); await p.waitForTimeout(600);
  await sharp(await p.screenshot()).png({ palette: true, quality: 90 }).toFile(`${root}images/og-studies.png`); console.log('og');
}
await b.close();
