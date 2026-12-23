/** @vitest-environment jsdom */
import { it, vi } from 'vitest';

// The setup files load credential storage before the browser boundary exists. Load it again as a page does,
// so the sign-in lives in the browser storage that other tabs share.
vi.resetModules();
const { expectColdHomeLaunch } = await import('./coldHomeLaunchTestHarness');

it('asks about unsaved text before a key from another tab reopens the workspace', async () => {
    await expectColdHomeLaunch('home', 'second-tab-key');
});
