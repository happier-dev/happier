// Every profile picture on this page is the real public page, card or badge, drawn by the server's own renderer
// (apps/server/sources/app/account/profile/render) from a made-up developer, in both themes. Producer:
// .happier/design-lab/website-lab/r4/tools/{render-public-profile,capture-public-profile,build-profile-assets}.mjs.
const M = '/r11/media/profiles/';
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const DIM = {
  'blk-crew-phone': [716, 440], 'blk-crew-wide': [900, 440], 'blk-days-phone': [716, 716], 'blk-days-wide': [1824, 764], 'blk-hours-phone': [716, 596],
  'blk-hours-wide': [1824, 814], 'blk-orbit-m-wide': [900, 744], 'blk-orbit-phone': [716, 624], 'blk-orbit-wide': [1824, 744], 'blk-parallel-phone':
  [716, 244], 'blk-parallel-wide': [900, 218], 'blk-planet-phone': [716, 808], 'blk-planet-wide': [900, 492], 'blk-shipped-phone': [716, 384],
  'blk-shipped-wide': [900, 384], 'blk-tide-phone': [716, 568], 'blk-tide-wide': [900, 570], 'blk-totals-np-phone': [716, 632], 'blk-totals-np-wide':
  [1824, 392], 'blk-totals-phone': [716, 632], 'blk-totals-wide': [1824, 392], 'foot-phone': [780, 338], 'foot-wide': [1888, 250], 'head-phone': [780,
  532], 'head-wide': [1888, 560], hero: [2080, 1740], 'hero-phone': [780, 1580], 'g-atmosphere-phone': [716, 704], 'g-atmosphere-wide': [900, 756],
  'g-constellation-phone': [716, 904], 'g-constellation-wide': [900, 876], 'g-galaxy-phone': [716, 592], 'g-galaxy-wide': [900, 592], 'g-hours-phone':
  [716, 596], 'g-hours-wide': [1824, 814], 'g-machines-phone': [716, 544], 'g-machines-wide': [900, 624], 'g-moons-phone': [716, 1044], 'g-moons-wide':
  [900, 732], 'g-ninety-phone': [716, 654], 'g-ninety-wide': [900, 712], 'g-orbit-phone': [716, 624], 'g-orbit-wide': [900, 744], 'g-planet-phone':
  [716, 808], 'g-planet-wide': [900, 492], 'g-records-phone': [716, 812], 'g-records-wide': [900, 672], 'g-rings-phone': [716, 600], 'g-rings-wide':
  [900, 700], 'g-river-phone': [716, 524], 'g-river-wide': [900, 496], 'g-runLength-phone': [716, 640], 'g-runLength-wide': [900, 612],
  'g-skyline-phone': [716, 440], 'g-skyline-wide': [900, 482], 'g-surface-phone': [716, 500], 'g-surface-wide': [900, 712], 'g-tide-phone': [716, 568],
  'g-tide-wide': [900, 568], 'g-totals-phone': [716, 632], 'g-totals-wide': [900, 512],
};

/** A themed pair of real captures; the page CSS shows the edition that matches the site theme. */
export const pic = (name, alt = '', eager = false) => {
  const [w, h] = DIM[name];
  const img = (t) =>
    `<img class="pp-t-${t}" src="${M}${name}-${t}.webp" alt="${t === 'dark' ? esc(alt) : ''}"${t === 'light' && alt ? ' aria-hidden="true"' : ''} width="${w}" height="${h}" decoding="async"${eager ? '' : ' loading="lazy"'}>`;
  return `<span class="pp-pic" style="--ar:${(w / h).toFixed(4)}">${img('dark')}${img('light')}</span>`;
};
export const svgPair = (name, w, h, alt) =>
  `<img class="pp-t-dark" src="${M}${name}-dark.svg" alt="${esc(alt)}" width="${w}" height="${h}" decoding="async" loading="lazy"><img class="pp-t-light" src="${M}${name}-light.svg" alt="" aria-hidden="true" width="${w}" height="${h}" decoding="async" loading="lazy">`;

export const browserBar = (url) =>
  `<div class="pp-bar" aria-hidden="true"><span class="pp-bar__dots"><i></i><i></i><i></i></span><span class="pp-bar__url">${esc(url)}</span></div>`;
