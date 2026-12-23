/** @vitest-environment jsdom */
import { it, vi } from 'vitest';

// Load the App as a page does, so this Home's own features decide what the encryption settings show.
vi.resetModules();
const { expectColdHomeLaunch } = await import('./coldHomeLaunchTestHarness');

it('answers an interrupted encryption setup that still fails with the Finish dialog alone', async () => {
    await expectColdHomeLaunch('home', 'interrupted-first-key-unanswered');
});
