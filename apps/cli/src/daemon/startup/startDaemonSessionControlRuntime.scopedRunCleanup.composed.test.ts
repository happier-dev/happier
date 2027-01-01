import { it } from 'vitest';

import { assertScopedLentRunCleanup } from '@/daemon/testkit/scopedRunCleanupFixture';

it("removes a scoped guest Run's lent-account files before clearing its receipt with the scoped Session still tracked", async () => {
  await assertScopedLentRunCleanup('tracked');
});
