/** @vitest-environment jsdom */
import { afterAll, it, vi } from 'vitest';

import { expectPrepaintedSessionLaunchShowsHomeCard } from './prepaintedSessionLaunchTestHarness';

afterAll(() => vi.unstubAllGlobals());

it('lets the launch curtain go when the retained Session address resolves to its Details path', async () => {
    // The workspace waits for `/session/<id>/details` here while the route's own path stays `/session/<id>`.
    await expectPrepaintedSessionLaunchShowsHomeCard(undefined, '?mobileSurface=tabs&details=file&path=src%2Fa.ts');
});
