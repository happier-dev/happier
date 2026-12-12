/** @vitest-environment jsdom */
import { it } from 'vitest';

import { expectColdHomeLaunch } from './coldHomeLaunchTestHarness';

it.each(['dual-carrier-other-home', 'dual-carrier-unreadable'] as const)(
    'never sends the saved sign-in to an address that does not prove it is the Home (%s)',
    async (answer) => {
        await expectColdHomeLaunch('home', answer);
    },
);
