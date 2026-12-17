/** @vitest-environment jsdom */
import { it } from 'vitest';

import { expectPhoneSessionsLaunchWaits } from './phoneSessionsLaunchTestHarness';

it('hands the Loading mark over to Retry when the Home stops answering before the phone Sessions tab can decide', async () => {
    await expectPhoneSessionsLaunchWaits('home-unreachable');
}, 60_000);
