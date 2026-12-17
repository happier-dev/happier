/** @vitest-environment jsdom */
import { it } from 'vitest';

import { expectPhoneSessionsLaunchWaits } from './phoneSessionsLaunchTestHarness';

it('keeps the Loading mark on a phone without Sessions until its Machines say what the tab shows', async () => {
    await expectPhoneSessionsLaunchWaits('machines-answer');
}, 60_000);
