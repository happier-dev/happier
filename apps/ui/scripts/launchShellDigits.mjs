// The HTML shell's gathering digits: the Loading planet's own digit flights (`loadingGatheringFlight` in the brand's
// glyph scene) written as CSS keyframes, so the planet moves before any JavaScript has arrived. Compositor only:
// one element per digit moves (transform, opacity) and one inner strip scrambles its glyph (transform, steps).
//
// `node apps/ui/scripts/launchShellDigits.mjs --write` regenerates the block in `public/index.html`; a UI test
// fails when the block no longer matches the brand.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  glyphFrame,
  glyphSmallDigitHeight,
  loadingGatheringDigits,
  loadingGatheringFlight,
  loadingPlanetBreathScale,
  loadingPlanetSize,
  travellerGlyphLayer,
} from '@happier-dev/brand/glyph-scene';

/** Flights per digit before the CSS loops; the shell rarely lasts longer (dev bundles about 15 s). */
const CYCLES = 4;
/** The live painter's cell (8 × 16 CSS px) and its small-digit glyph size. */
const SMALL_DIGIT_PX = Math.round(16 * glyphSmallDigitHeight * 0.94 * 10) / 10;
/** The live digits step six times a second. */
const SCRAMBLE_S = 10 / 6;

const centre = loadingPlanetSize / 2;
const origin = { cx: centre, cy: centre, R: 88 };
// The live flight lands on the breathing radius; the shell lands at the middle of the breath.
const landingR = origin.R * (1 + loadingPlanetBreathScale / 2);

const round = (value, digits = 1) =>
  Math.round(value * 10 ** digits) / 10 ** digits;
const percent = (value) => `${round(value * 100, 2)}%`;
const hex = (r, g, b) =>
  `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')}`;

/** The sunrise ink of one tone, sampled from the live renderer at full envelope. */
function sunrise(seed, theme) {
  const particles = new Float32Array([0, 0, 0, 0, 0, 1, 0, seed]);
  const frame = glyphFrame(
    {
      view: { w: 4, h: 4 },
      dpr: 1,
      theme,
      layers: [
        travellerGlyphLayer({
          particles,
          ink: 'sunrise',
          small: true,
          alpha: 0.9,
          fade: true,
        }),
      ],
    },
    { time: 0.45 },
  );
  const rgba = frame.sprites.rgba;
  return {
    color: hex(rgba[0], rgba[1], rgba[2]),
    opacity: round(rgba[3] / 255, 2),
  };
}

function scramble(index) {
  const digits = [...'0123456789'];
  for (let i = digits.length - 1; i > 0; i--) {
    const j = (index * 7 + i * 3) % (i + 1);
    [digits[i], digits[j]] = [digits[j], digits[i]];
  }
  return digits.join('');
}

/** The generated `<style>` and markup for the shell's digits. */
export function renderLaunchShellDigits() {
  const keyframes = [];
  const spans = [];
  for (let index = 0; index < loadingGatheringDigits; index++) {
    const first = loadingGatheringFlight(index, 0, origin, landingR);
    const total = first.periodS * CYCLES;
    const light = sunrise(first.seed, 'light');
    const dark = sunrise(first.seed, 'dark');
    // The live sprite alpha is the same in both themes, so the keyframes carry one opacity.
    if (dark.opacity !== light.opacity) throw new Error('launch digits: the sunrise alpha differs by theme');
    const stops = [];
    for (let cycle = 0; cycle < CYCLES; cycle++) {
      const flight = loadingGatheringFlight(index, cycle, origin, landingR);
      const start = (flight.emitS - first.offsetS) / total;
      const span = flight.durationS / total;
      const at = (point) =>
        `translate(${round(point.x - centre)}px,${round(point.y - centre)}px)`;
      // The live envelope: in over the first quarter, out over the last 40%, both on smoothstep.
      stops.push(`${percent(start)}{transform:${at(flight.from)};opacity:0}`);
      stops.push(`${percent(start + 0.25 * span)}{opacity:${light.opacity}}`);
      stops.push(`${percent(start + 0.6 * span)}{opacity:${light.opacity}}`);
      stops.push(
        `${percent(start + span)}{transform:${at(flight.into)};opacity:0}`,
      );
    }
    keyframes.push(`@keyframes launch-digit-${index}{${stops.join('')}}`);
    spans.push(
      `<b style="animation-name:launch-digit-${index};animation-duration:${round(total, 3)}s;animation-delay:${round(first.offsetS, 3)}s;` +
        `--l:${light.color};--d:${dark.color}"><i>${scramble(index)}</i></b>`,
    );
  }
  const style = [
    '#launch-digits{display:none}',
    `html.launch-planet #launch-digits{display:block;position:fixed;inset:0;z-index:999;pointer-events:none;overflow:hidden;` +
      `font:${SMALL_DIGIT_PX}px/1 ui-monospace,"SF Mono",Menlo,Consolas,monospace}`,
    'html[data-launch-planet] #launch-digits{display:none}',
    '#launch-digits b{position:absolute;left:50%;top:50%;width:1ch;height:1em;margin:-.5em 0 0 -.5ch;overflow:hidden;' +
      'font-weight:400;color:var(--l);opacity:0;animation-timing-function:cubic-bezier(.333,0,.667,1);' +
      'animation-iteration-count:infinite;will-change:transform,opacity}',
    `#launch-digits i{display:block;width:1ch;font-style:normal;line-height:1em;word-break:break-all;` +
      `animation:launch-digit-scramble ${round(SCRAMBLE_S, 4)}s steps(10) infinite}`,
    '@keyframes launch-digit-scramble{to{transform:translateY(-10em)}}',
    '@media (prefers-color-scheme:dark){#launch-digits b{color:var(--d)}}',
    '@media (prefers-reduced-motion:reduce){html.launch-planet #launch-digits{display:none}}',
    ...keyframes,
  ].join('\n      ');
  return {
    style: `<style id="launch-digits-style">\n      ${style}\n    </style>`,
    markup: `<div id="launch-digits" aria-hidden="true">${spans.join('')}</div>`,
  };
}

const STYLE_BLOCK = /<style id="launch-digits-style">[\s\S]*?<\/style>/;
const MARKUP_BLOCK =
  /<div id="launch-digits" aria-hidden="true">[\s\S]*?<\/div>/;

/** `index.html` with the generated digits in place. */
export function withLaunchShellDigits(html) {
  const { style, markup } = renderLaunchShellDigits();
  if (!STYLE_BLOCK.test(html) || !MARKUP_BLOCK.test(html))
    throw new Error('index.html has no launch digits block');
  return html
    .replace(STYLE_BLOCK, () => style)
    .replace(MARKUP_BLOCK, () => markup);
}

if (process.argv.includes('--write')) {
  const file = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'public',
    'index.html',
  );
  writeFileSync(file, withLaunchShellDigits(readFileSync(file, 'utf8')));
}
