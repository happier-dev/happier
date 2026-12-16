/** @vitest-environment jsdom */
import { afterAll, it, vi } from 'vitest';

import { expectPrepaintedSessionLaunchShowsHomeCard } from './prepaintedSessionLaunchTestHarness';

afterAll(() => vi.unstubAllGlobals());

it('lets the launch curtain go when a retained Session tab reloads and its Home refuses the Account', async () => {
    // The Home answers, but this Account's encryption is not ready there: a refusal card with no Retry.
    await expectPrepaintedSessionLaunchShowsHomeCard({ name: 'refused', respond: () => Response.json({ error: 'migration-required',
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }, { status: 400 }) });
});
