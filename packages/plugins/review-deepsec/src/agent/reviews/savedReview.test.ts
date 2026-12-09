import { expect, it } from 'vitest';

import { createDeepSecExecutionRunFactory } from './execution.js';

it('reads the native saved findings export through the review adapter', () => {
  const document = JSON.stringify([{
    title: 'Validate the configured port',
    description: 'Reject out-of-range values before starting the listener.',
    severity: 'MEDIUM',
    metadata: { filePath: 'src/settings.ts', lineNumbers: [4, 6], vulnSlug: 'port-range' },
  }]);

  expect(createDeepSecExecutionRunFactory().readSavedReview?.(document)).toMatchObject({
    reviewOutcome: 'partial',
    findings: [{ filePath: 'src/settings.ts', startLine: 4, endLine: 6 }],
  });
});
