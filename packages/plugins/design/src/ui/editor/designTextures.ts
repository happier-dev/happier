import { say } from '../designText.js';

/** The Insert panel's textures: small neutral tiles, drawn here so they work offline and carry no third-party credit. */
export type DesignTexture = Readonly<{ id: string; label: string; tile: string; size: number }>;

const svg = (size: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`;
const ink = 'stroke="#808080" stroke-opacity=".28" fill="none"';

/** Seeded, so the same texture is the same bytes in every Work (the package stores it once). */
function speckles(size: number, count: number, seed: number, radius: number) {
  let state = seed;
  const next = () => (state = (state * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: count }, () => {
    const [x, y, r, light] = [next(), next(), next(), next()];
    return `<circle cx="${(x * size).toFixed(1)}" cy="${(y * size).toFixed(1)}" r="${(radius * (0.4 + r)).toFixed(2)}" fill="${light > 0.5 ? '#fff' : '#000'}" fill-opacity=".14"/>`;
  }).join('');
}

const texture = (id: string, label: string, size: number, body: string): DesignTexture => ({ id, label, size, tile: svg(size, body) });

export const DESIGN_TEXTURES: readonly DesignTexture[] = [
  texture('grain', say('plugins.design.ui.grain', 'Grain'), 120, speckles(120, 420, 7, 0.7)),
  texture('speckle', say('plugins.design.ui.speckle', 'Speckle'), 160, speckles(160, 90, 23, 1.8)),
  texture('dots', say('plugins.design.ui.dots', 'Dots'), 16, '<circle cx="8" cy="8" r="1.4" fill="#808080" fill-opacity=".36"/>'),
  texture('grid', say('plugins.design.ui.grid', 'Grid'), 24, `<path d="M24 .5H.5V24" ${ink}/>`),
  texture('lines', say('plugins.design.ui.lines', 'Lines'), 12, `<path d="M0 6h12" ${ink}/>`),
  texture('diagonal', say('plugins.design.ui.diagonal', 'Diagonal'), 12, `<path d="M-3 3 3-3M0 12 12 0M9 15l6-6" ${ink}/>`),
  texture('crosshatch', say('plugins.design.ui.crosshatch', 'Crosshatch'), 16, `<path d="M0 16 16 0M0 0l16 16" ${ink}/>`),
  texture('waves', say('plugins.design.ui.waves', 'Waves'), 40, `<path d="M0 10q10-8 20 0t20 0M0 30q10-8 20 0t20 0" ${ink}/>`),
];

/** The texture's tile as a `url()` the panel can paint (the Work never stores it: CSS there admits no remote URL). */
export const designTextureUrl = (texture: DesignTexture) => `url("data:image/svg+xml,${encodeURIComponent(texture.tile)}")`;

/** The tile repeated over one picture, which a frame layer stretches to cover its container. */
export function designTextureBytes(texture: DesignTexture, width: number, height: number): Uint8Array {
  const inner = texture.tile.replace(/^<svg[^>]*>|<\/svg>$/gu, '');
  return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<defs><pattern id="t" width="${texture.size}" height="${texture.size}" patternUnits="userSpaceOnUse">${inner}</pattern></defs>`
    + `<rect width="${width}" height="${height}" fill="url(#t)"/></svg>`);
}
