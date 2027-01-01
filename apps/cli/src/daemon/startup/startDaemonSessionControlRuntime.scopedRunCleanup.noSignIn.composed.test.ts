import { it } from 'vitest';

import { assertScopedLentRunCleanup } from '@/daemon/testkit/scopedRunCleanupFixture';

it("removes a scoped guest Run's lent-account files before clearing its receipt after the scoped Session exits without saved sign-in", async () => {
  await assertScopedLentRunCleanup('noSignIn');
});
