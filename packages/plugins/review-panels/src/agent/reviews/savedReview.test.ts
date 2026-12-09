import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

import { createRoborevExecutionRunFactory } from './execution.js';

it('preserves saved review findings and their panel provenance', () => {
  const document = readFileSync(new URL('./fixtures/selected-review.json', import.meta.url), 'utf8');

  expect(createRoborevExecutionRunFactory().readSavedReview?.(document)).toMatchObject({
    reviewOutcome: 'complete',
    findings: [{ filePath: 'index.js', extensions: { 'happier.review.roborev': { sources: [1] } } }],
  });
});
