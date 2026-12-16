/** @vitest-environment jsdom */
import { afterAll, it, vi } from 'vitest';

import { expectPrepaintedSessionLaunchShowsHomeCard } from './prepaintedSessionLaunchTestHarness';

afterAll(() => vi.unstubAllGlobals());

it('lets the launch curtain go when a retained Session tab reloads with its Home unreachable', async () => {
    await expectPrepaintedSessionLaunchShowsHomeCard();
});
