import * as React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

const clipboard = vi.hoisted(() => vi.fn(async () => true));
vi.mock('expo-clipboard', () => ({ setStringAsync: clipboard, getStringAsync: async () => '' }));
installSettingsViewCommonModuleMocks({
    storage: 'real',
    // Native, so Copy goes through the clipboard Action's admission on a Home (web copies in the gesture).
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'ios' } }),
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
afterAll(restoreActionExecutorLoader);
const { DocumentSignedInLinkDetails } = await import('./DocumentSignedInLinkSection');

const LINK = 'https://studio-home.example/share/artifact/signed-in-token';
const NO_OPERATION = { pending: false, failure: null, perform: async (operation: () => void | Promise<void>) => { await operation(); } };

let documentHome: string;
let activeHome: string;

beforeEach(async () => {
    clipboard.mockClear();
    await homes.reset();
    documentHome = await homes.addHome({ name: 'Studio', serverUrl: 'https://studio-home.example', accountId: 'studio-owner', active: false });
    activeHome = await homes.addHome({ name: 'Personal', serverUrl: 'https://personal-home.example', accountId: 'personal-owner' });
    await homes.selectHomes([activeHome, documentHome]);
});
afterEach(async () => { await standardCleanup(); });

describe('signed-in link Copy', () => {
    it('copies through the document\'s Home, not the active one', async () => {
        // The active Home refuses clipboard writes; the document's Home allows them. A copy that borrowed the active
        // Home's Account would be refused here.
        await homes.setActionPolicy(activeHome, 'clipboard.write', 'ui', 'off');
        const screen = await renderScreen(<DocumentSignedInLinkDetails value shareUrl={LINK} idPrefix=""
            scope={{ serverId: documentHome, accountId: 'studio-owner' }} operation={NO_OPERATION} />);
        await React.act(async () => { screen.pressByTestId('document-share-signed-in-link-copy'); });
        // The clipboard call is the outcome; a copy through the wrong Home fails here with its call count, not a timeout.
        await waitForHomeGovernance(() => expect(clipboard).toHaveBeenCalledWith(LINK));
    });
});
