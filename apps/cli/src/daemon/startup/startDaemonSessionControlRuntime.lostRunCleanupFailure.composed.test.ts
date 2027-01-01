import { it } from 'vitest';

import { assertScopedLentRunCleanup } from '@/daemon/testkit/scopedRunCleanupFixture';

it('keeps the host-loss result and cleanup receipt when removing the Run files fails', async () => {
  await assertScopedLentRunCleanup('ordinary', { refuseRemoval: true });
});
