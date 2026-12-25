import { expect, it } from 'vitest';

import { resolveVitalsScaleGutterPx, vitalsPercentScale } from './vitalsFormat';

// The scale's labels end on the chart's right edge and the plot stops at the gutter: a label wider than the gutter is crossed by the line.
it('gives a byte scale the room its labels need and keeps a percent scale at the shared least', () => {
  const percent = resolveVitalsScaleGutterPx(vitalsPercentScale.ticks);
  const bytes = resolveVitalsScaleGutterPx([{ label: '0 GiB' }, { label: '60 GiB' }, { label: '120 GiB' }]);
  expect(bytes).toBeGreaterThan(percent);
  expect(resolveVitalsScaleGutterPx([{ label: '' }, { label: '50' }])).toBe(percent);
});
