/** @vitest-environment jsdom */
import { it, vi } from 'vitest';

// The first load compiles the whole App, which would use up a test's own time.
await import('./coldHomeLaunchTestHarness');

/**
 * The setup files load credential storage before the browser boundary exists, and each test replaces that storage.
 * Load it again as a page does, so the sign-in and the list of Homes live in the browser storage that other tabs share.
 */
async function openTab(connection: 'second-tab-key' | 'second-tab-key-revoked' | 'second-tab-home-list') {
    vi.resetModules();
    const { expectColdHomeLaunch } = await import('./coldHomeLaunchTestHarness');
    await expectColdHomeLaunch('home', connection);
}

it('asks about unsaved text before a key from another tab reopens the workspace', async () => {
    await openTab('second-tab-key');
});

it('closes a tab that kept editing without the new key once its sign-in is revoked', async () => {
    await openTab('second-tab-key-revoked');
});

it('keeps unsaved text when another tab saves newer details of the same Home', async () => {
    await openTab('second-tab-home-list');
});
