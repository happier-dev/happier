/** @vitest-environment jsdom */
import { it, vi } from 'vitest';

// Load credential storage as a page does, after the browser boundary exists.
vi.resetModules();
const { expectColdHomeLaunch } = await import('./coldHomeLaunchTestHarness');

it.each(['refused-paired', 'refused-0.2', 'refused-key', 'refused-key-request', 'refused-key-login-off', 'refused-no-challenge'] as const)('withdraws an open workspace once its Home refuses the sign-in and its renewal, and keeps the key (%s)', async connection => {
    await expectColdHomeLaunch('home', connection);
});
