import { expect, it } from 'vitest';

import { resolveVitalsScaleGutterPx, vitalsPercentScale } from './vitalsFormat';

// The scale's labels end on the chart's right edge and the plot stops at the gutter: a label wider than the gutter is crossed by the line.
it('gives a byte scale the room its labels need and keeps a percent scale at the shared least', () => {
  const percent = resolveVitalsScaleGutterPx(vitalsPercentScale.ticks);
  const bytes = resolveVitalsScaleGutterPx([{ value: 0, label: '0 GiB' }, { value: 60, label: '60 GiB' }, { value: 120, label: '120 GiB' }]);
  expect(bytes).toBeGreaterThan(percent);
  expect(resolveVitalsScaleGutterPx([{ value: 0, label: '' }, { value: 50, label: '50' }])).toBe(percent);
});
