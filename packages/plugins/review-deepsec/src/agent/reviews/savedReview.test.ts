import { expect, it } from 'vitest';

import { createDeepSecExecutionRunFactory } from './execution.js';

it('classifies ordinary defects separately from security findings in the native export', () => {
  const findings = ['HIGH_BUG', 'BUG', 'HIGH', 'MEDIUM', 'CRITICAL'].map(severity => ({
    title: 'Validate the configured port',
    description: 'Reject out-of-range values before starting the listener.',
    severity,
    metadata: { filePath: 'src/settings.ts', lineNumbers: [4, 6], vulnSlug: 'port-range' },
  }));

  expect(createDeepSecExecutionRunFactory().readSavedReview?.(JSON.stringify(findings))?.findings)
    .toMatchObject([
      { category: 'correctness', severity: 'high' },
      { category: 'correctness', severity: 'medium' },
      { category: 'security', severity: 'high' },
      { category: 'security', severity: 'medium' },
      { category: 'security', severity: 'blocker' },
    ]);
});

it('preserves a native revalidation verdict and reason in the saved finding', () => {
  const revalidation = '## Revalidation\n\n**Verdict:** true-positive\n\nThe port reaches the listener unchanged.';
  const document = JSON.stringify([{
    title: 'Validate the configured port',
    description: `Reject out-of-range values before starting the listener.\n\n${revalidation}`,
    severity: 'MEDIUM',
    metadata: { filePath: 'src/settings.ts', lineNumbers: [4, 6], vulnSlug: 'port-range' },
  }]);

  expect(createDeepSecExecutionRunFactory().readSavedReview?.(document)).toMatchObject({
    reviewOutcome: 'partial',
    findings: [{ filePath: 'src/settings.ts', startLine: 4, endLine: 4, summary: expect.stringContaining(revalidation) }],
  });
});
