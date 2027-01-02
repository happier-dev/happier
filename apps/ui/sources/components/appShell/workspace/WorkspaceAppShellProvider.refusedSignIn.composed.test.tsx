/** @vitest-environment jsdom */
import { it, vi } from 'vitest';

// Load credential storage as a page does, after the browser boundary exists.
vi.resetModules();
const { expectColdHomeLaunch } = await import('./coldHomeLaunchTestHarness');

it.each(['refused-paired', 'refused-0.2', 'refused-key', 'refused-key-request', 'refused-key-login-off', 'refused-no-challenge'] as const)('withdraws an open workspace once its Home refuses the sign-in and its renewal, and keeps the key (%s)', async connection => {
    await expectColdHomeLaunch('home', connection);
});

it.each(['cold-recovery-key', 'cold-refresh-credential', 'cold-renewal-refused', 'cold-renewal-policy-refused', 'cold-renewal-offline', 'cold-token-only'] as const)(
    'settles a cold launch after its Home refuses the saved sign-in (%s)', async connection => {
        await expectColdHomeLaunch('home', connection);
    },
);

it.each(['cold-refresh-credential', 'cold-renewal-policy-refused'] as const)(
    'settles a cold native Iroh launch after its Home refuses the saved sign-in (%s)', async connection => {
        await expectColdHomeLaunch('home', connection, 'native-iroh');
    },
);

it.each([
    ['refused-paired', 429],
    ['refused-key', 429],
    ['refused-paired', 503],
    ['refused-key', 'network'],
    ['refused-paired', 'gateway'],
] as const)('keeps an open workspace live after a refused bearer and unanswered renewal (%s %s)', async (connection, unavailable) => {
    await expectColdHomeLaunch('home', connection, undefined, unavailable);
});
