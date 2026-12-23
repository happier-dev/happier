import { expect, it } from 'vitest';

import { load } from './loadWorkflowNormalizer.cjs';

it('loads the Workflow normalizer without a built Protocol package', () => {
  expect(typeof load()).toBe('function');
});
