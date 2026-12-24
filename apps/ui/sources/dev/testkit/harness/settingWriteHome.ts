import { expect, onTestFinished } from 'vitest';
import { storage } from '@/sync/domains/state/storageStore';

import { createEmptyAccountBootstrapHttpResponse } from '../fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '../fixtures/featureFixtures';
import { serveActionHomes } from './actionHomesHttpHarness';
import { waitForHomeGovernance } from './homeGovernanceHarness';

/**
 * A signed-in Home for a case whose control saves a setting: every setting, a device's own included, is written through
 * the person's Action. Call it before rendering; the Home closes with the case.
 */
export async function serveSettingWriteHomeForTests(): Promise<void> {
    const home = await serveActionHomes({
        homes: [{ key: 'settings', serverUrl: 'https://settings-home.test', accountId: 'settings-account', currentAccount: true }],
        route: ({ path, method }) => path === '/v1/features' || path === '/v1/features/authenticated'
            ? Response.json(createRootLayoutFeaturesResponse())
            : createEmptyAccountBootstrapHttpResponse(path, { method }) ?? undefined,
    });
    onTestFinished(() => home.dispose());
    await waitForHomeGovernance(() => {
        expect(storage.getState().settingsScope?.accountId).toBe('settings-account');
        expect(storage.getState().settingsVersion).toBeTypeOf('number');
    });
}
