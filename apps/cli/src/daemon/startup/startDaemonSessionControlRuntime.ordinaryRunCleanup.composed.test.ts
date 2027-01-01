import { it } from 'vitest';

import { assertScopedLentRunCleanup } from '@/daemon/testkit/scopedRunCleanupFixture';

it("removes a Run's own-account files before clearing its receipt when the runner died while the daemon was down", async () => {
  await assertScopedLentRunCleanup('ordinary');
});
