// The HTML shell's gathering digits: the Loading planet's own digit flights (`loadingGatheringFlight` in the brand's
// glyph scene) written as CSS keyframes, so the planet moves before any JavaScript has arrived. Compositor only:
// one element per digit moves (transform, opacity) and one inner strip scrambles its glyph (transform, steps).
// The body's retyping cells (`planetRetypeLevel`) play the same way: each retyping cell has one patch per density it
// takes, cut from the poster where a nearby cell already shows that density in a close colour, and shown in its
// turn (opacity, steps) over the breathing poster.
//
// `node apps/ui/scripts/launchShellDigits.mjs --write` regenerates the block in `public/index.html`; a UI test
// fails when the block no longer matches the brand.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createLoadingPlanetScene,
  glyphFrame,
  glyphRampChars,
  glyphRampFirstTile,
  glyphSmallDigitHeight,
  loadingGatheringDigits,
  loadingGatheringFlight,
  loadingPlanetBreathS,
  loadingPlanetBreathScale,
  loadingPlanetRadius,
  loadingPlanetSize,
  planetRetypeCycleS,
  planetRetypeLevel,
  travellerGlyphLayer,
} from '@happier-dev/brand/glyph-scene';

/** Flights per digit before the CSS loops; the shell rarely lasts longer (dev bundles about 15 s). */
const CYCLES = 4;
/** The live painter's cell (8 × 16 CSS px) and its small-digit glyph size. */
const SMALL_DIGIT_PX = Math.round(16 * glyphSmallDigitHeight * 0.94 * 10) / 10;
/** The live digits step six times a second. */
const SCRAMBLE_S = 10 / 6;

const centre = loadingPlanetSize / 2;
const origin = { cx: centre, cy: centre, R: loadingPlanetRadius };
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

/** The live painter's cell in CSS px. */
const CELL = [8, 16];
/** The retyping repeats every two cycles; sampled finely enough that a swap lands within a frame of the live one. */
const RETYPE_LOOP_S = planetRetypeCycleS * 2;
const RETYPE_SAMPLE_S = 0.01;
/** How far a patch's source cell may be, in cells; a source must match the cell's wash and ink this closely. */
const PATCH_REACH = [6, 2];
const PATCH_MAX_SCORE = 300;

/**
 * The Still frame's body cells (the posters' frame) well inside the disc: ramp level, glyph ink and body wash in each
 * theme, by grid cell. Cells near the limb sit on the halo and the disc's edge, so they neither retype in the shell nor
 * lend a patch.
 */
function stillCells() {
  const cells = new Map();
  for (const theme of ['light', 'dark']) {
    const frame = glyphFrame(
      { view: { w: loadingPlanetSize, h: loadingPlanetSize }, dpr: 1, theme, layers: createLoadingPlanetScene()(0) },
      { time: 0 },
    );
    const { glyph, at, rgba } = frame.sprites;
    const body = frame.body;
    for (let n = 0; n < glyph.length; n++) {
      const level = glyph[n] - glyphRampFirstTile + 1;
      if (level < 1 || level > glyphRampChars.length) continue;
      const i = Math.floor(at[n * 2] / CELL[0]), j = Math.floor(at[n * 2 + 1] / CELL[1]);
      const corner = Math.max(
        ...[0, 1].flatMap((x) => [0, 1].map((y) => Math.hypot((i + x) * CELL[0] - centre, (j + y) * CELL[1] - centre))),
      );
      if (corner > loadingPlanetRadius * 0.97) continue;
      const key = `${i}:${j}`;
      const cell = cells.get(key) ?? { i, j, level, ink: [] };
      const w = (j * body.cols + i) * 4;
      cell.ink.push(rgba[n * 4], rgba[n * 4 + 1], rgba[n * 4 + 2], ...body.rgba.subarray(w, w + 4));
      cells.set(key, cell);
    }
  }
  return [...cells.values()];
}

/** The nearby Still cell that already shows `level` in the closest ink: its pixels in the poster are the patch. */
function patchSource(cells, cell, level) {
  let best = null, bestScore = Infinity;
  for (const other of cells) {
    const di = Math.abs(other.i - cell.i), dj = Math.abs(other.j - cell.j);
    // The dot lattice under the glyphs repeats every two cells across: a source on the same beat carries the same dots.
    if (other.level !== level || di % 2 !== 0 || di > PATCH_REACH[0] || dj > PATCH_REACH[1]) continue;
    let score = 0;
    for (let c = 0; c < cell.ink.length; c++) score += Math.abs(other.ink[c] - cell.ink[c]);
    score += 6 * (di + dj);
    if (score < bestScore) { best = other; bestScore = score; }
  }
  return bestScore <= PATCH_MAX_SCORE ? best : null;
}

/** The body's retyping cells: one patch per density a cell takes, with the times it shows over the loop. */
function renderRetypeCells() {
  const cells = stillCells();
  const keyframes = [];
  const patches = [];
  const steps = Math.round(RETYPE_LOOP_S / RETYPE_SAMPLE_S);
  for (const cell of cells) {
    const levels = [];
    for (let k = 0; k <= steps; k++) levels.push(planetRetypeLevel(cell.i, cell.j, cell.level, k * RETYPE_SAMPLE_S));
    if (levels.every((level) => level === cell.level)) continue;
    if (levels[0] !== cell.level || levels[steps] !== levels[0])
      throw new Error('launch retype: the brand retyping no longer rests at 0 or repeats on its loop');
    const targets = [...new Set(levels.filter((level) => level !== cell.level))];
    // A density no nearby cell shows in a close colour stays at rest in the shell; the live planet plays it.
    const sources = targets.map((level) => patchSource(cells, cell, level));
    targets.forEach((target, t) => {
      if (!sources[t]) return;
      const name = `launch-retype-${patches.length}`;
      const stops = ['0%{opacity:0}'];
      for (let k = 1; k <= steps; k++) {
        const on = levels[k] === target, was = levels[k - 1] === target;
        if (on !== was) stops.push(`${percent(k / steps)}{opacity:${on ? 1 : 0}}`);
      }
      keyframes.push(`@keyframes ${name}{${stops.join('')}100%{opacity:0}}`);
      const source = sources[t];
      patches.push(
        `<span style="left:${cell.i * CELL[0] - centre}px;top:${cell.j * CELL[1] - centre}px;` +
          `background-position:${-source.i * CELL[0]}px ${-source.j * CELL[1]}px;animation-name:${name}"></span>`,
      );
    });
  }
  return { keyframes, patches };
}

/** The generated `<style>` and markup for the shell's digits and retyping cells. */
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
  const retype = renderRetypeCells();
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
    // The retyping cells breathe with the poster (the same keyframes and clock) and stay with the shell's own poster;
    // the launch curtain's Still frame shows the planet at rest until its live planet retypes.
    `#launch-retype{position:absolute;inset:0;margin:0;animation:launch-planet-breath ${loadingPlanetBreathS}s cubic-bezier(0.37,0,0.63,1) infinite}`,
    '#root:not(:empty)~#launch-digits #launch-retype{display:none}',
    `#launch-retype span{position:absolute;margin:50vh 0 0 50vw;width:${CELL[0]}px;height:${CELL[1]}px;opacity:0;` +
      `background:url(/launch-planet-light.png) no-repeat var(--launch-canvas);background-size:${loadingPlanetSize}px;` +
      `animation-duration:${RETYPE_LOOP_S}s;animation-timing-function:step-end;animation-iteration-count:infinite}`,
    '@media (prefers-color-scheme:dark){#launch-retype span{background-image:url(/launch-planet-dark.png)}}',
    ...retype.keyframes,
    ...keyframes,
  ].join('\n      ');
  return {
    style: `<style id="launch-digits-style">\n      ${style}\n    </style>`,
    markup: `<div id="launch-digits" aria-hidden="true"><p id="launch-retype">${retype.patches.join('')}</p>${spans.join('')}</div>`,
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
