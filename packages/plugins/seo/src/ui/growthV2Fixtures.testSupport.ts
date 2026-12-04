import type { SeoCwvRead, SeoLabRun, SeoRumRow } from './speedModel.js';

export const NOW = Date.parse('2026-12-04T12:00:00Z');
export const DAY = 86_400_000;

export const LAB_RUN: SeoLabRun = {
  id: 'run-143',
  url: 'https://lumen.example/pricing',
  source: 'psi',
  strategy: 'mobile',
  deployId: 'v1.43',
  observedAt: NOW - 3_600_000,
  metrics: {
    lcp: 2400,
    tbt: 410,
    cls: 0.11,
    fcp: 1600,
    ttfb: 580,
    score: 0.71,
  },
  diff: {
    previousDeployId: 'v1.42',
    previousRunId: 'run-142',
    metrics: { lcp: 200, tbt: 180, cls: 0.02, fcp: 0, ttfb: -20, score: -0.06 },
  },
};
export const CWV: SeoCwvRead = {
  field: [
    {
      start: '2026-10-31',
      end: '2026-11-27',
      lcp: 2100,
      inp: 176,
      cls: 0.05,
      ttfb: 600,
    },
    {
      start: '2026-11-07',
      end: '2026-12-04',
      lcp: 2200,
      inp: 240,
      cls: 0.06,
      ttfb: 620,
    },
  ],
  lab: [LAB_RUN],
};
export const RUM: readonly SeoRumRow[] = [
  { at: NOW - 2 * DAY, metric: 'INP', p75: 190, samples: 1200 },
  { at: NOW - DAY, metric: 'INP', p75: 258, samples: 2212 },
];
