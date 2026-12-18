import test from 'node:test';
import assert from 'node:assert/strict';
import { createDotIconDots, createDotMarkDots, DOT_ICON_NAMES, fitDotIcon } from './dot-icons.mjs';
import { markSdfField, markTraceSize } from './glyph-mark.mjs';

test('Every dot of a fitted icon and of the 52 px mark starts on a whole device pixel at 1x, 2x and 3x', () => {
  for (const ratio of [1, 2, 3]) {
    for (const want of [48, 52]) {
      const fit = fitDotIcon(want, ratio);
      assert.ok(Math.abs(fit.pitch * ratio - Math.round(fit.pitch * ratio)) < 1e-9, `pitch ${fit.pitch} at ${ratio}x`);
      assert.ok(Math.abs(fit.size - want) <= fit.pitch, `${want} px fits within one dot at ${ratio}x`);
    }
  }
  // The mark stays a tad bigger than its neighbours on every density.
  for (const ratio of [1, 2, 3]) assert.ok(fitDotIcon(52, ratio).size > fitDotIcon(48, ratio).size);
});

test('The mark is sampled from its own trace: its dots cover the trace and leave its outside empty', () => {
  const columns = 21, size = 52.5, dots = createDotMarkDots(size, columns);
  assert.ok(dots.length > columns * columns * 0.4 && dots.length < columns * columns * 0.95, `${dots.length} dots`);
  // The trace's handle notch: the top centre of the mark is outside the shape, so no dot stands there.
  const field = markSdfField(), n = markTraceSize;
  assert.ok(field[Math.round(n * 0.18) * n + Math.round(n / 2)] <= 0, 'trace notch at the top centre');
  assert.ok(!dots.some((dot) => Math.abs(dot.x - size / 2) < size / columns && dot.y < size * 0.12));
});

test('Each line icon draws inside its square at every sampled size', () => {
  for (const name of DOT_ICON_NAMES) {
    for (const columns of [16, 18, 19, 20]) {
      const size = columns * 2.5, dots = createDotIconDots(name, size, columns);
      assert.ok(dots.length > 20, `${name} ${columns}`);
      assert.ok(dots.every((dot) => dot.x > 0 && dot.x < size && dot.y > 0 && dot.y < size && dot.strength > 0 && dot.strength <= 1));
    }
  }
});
