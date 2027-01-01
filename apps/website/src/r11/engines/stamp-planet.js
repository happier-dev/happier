// Happier's planet as the dots of a printed picture (R11AlphaWelcome's stamp): the product's own sampler, lit from the upper left, on a middle of 0, 0.
import { PLANET_SAMPLER } from './planet.mjs';

const { PLANET_PALETTES, shadePlanetDot, gradient } = PLANET_SAMPLER;

/** Every lit dot, `r` the planet's radius: [x, y, size, colour]. */
export function planetDots(r = 66, pitch = 4.6) {
  const palette = PLANET_PALETTES.dark, l = Math.hypot(-0.5, -0.62, 0.6), sample = { palette, light: [-0.5 / l, -0.62 / l, 0.6 / l], reveal: 1, breath: 0.5, spin: 1.2, glow: 0.8, reach: 7.5, gamma: 1, fleck: 0, detail: 0.4, full: 0 }, n = Math.ceil((r * 1.5) / pitch), out = [];
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
    const x = i * pitch, y = j * pitch, px = x / r, py = y / r, d = px * px + py * py; if (d > 2.1) continue;
    const dot = shadePlanetDot(px, py, i & 3, j & 3, sample); if (!dot.lit) continue;
    const c = d >= 1 ? gradient(palette.halo, Math.min(1, Math.max(0, (py + 1) / 2 - px * 0.2))) : dot.rgb;
    out.push([+x.toFixed(1), +y.toFixed(1), d >= 1 ? pitch * 0.32 : pitch * 0.42, `rgb(${c.map((v) => Math.round(v)).join()})`]);
  }
  return out;
}
