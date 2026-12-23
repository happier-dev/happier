import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

import { createRoborevExecutionRunFactory } from './execution.js';
import selectedReview from './fixtures/selected-review.json';
import { PLUGIN_MANIFEST } from '../../manifest.js';

it('preserves saved review findings and their panel provenance', () => {
  const document = readFileSync(new URL('./fixtures/selected-review.json', import.meta.url), 'utf8');

  expect(createRoborevExecutionRunFactory().readSavedReview?.(document)).toMatchObject({
    reviewOutcome: 'complete',
    findings: [{ filePath: 'index.js', extensions: { 'happier.review.roborev': { sources: [1] } } }],
  });
});

it('retains the verdict and panel members when importing a clean native review', () => {
  const record = structuredClone(selectedReview);
  const structured = { ...record.structured_output, verdict: 'pass', findings: [] };
  const panel = { ...record.panel, members: record.panel.members.map(member => ({ ...member, verdict: 'P' })) };
  const document = JSON.stringify({ ...record, job: { ...record.job, verdict: 'P' }, structured_output: structured, panel });

  expect(createRoborevExecutionRunFactory().readSavedReview?.(document)).toMatchObject({
    reviewOutcome: 'complete',
    findings: [],
    extensions: {
      [PLUGIN_MANIFEST.id]: {
        verdict: 'pass',
        members: [
          { jobId: 1, name: 'first', agent: 'codex', status: 'done', verdict: 'P' },
          { jobId: 2, name: 'second', agent: 'codex', status: 'done', verdict: 'P' },
        ],
      },
    },
  });
});
