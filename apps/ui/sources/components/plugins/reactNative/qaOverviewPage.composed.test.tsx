import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { BundledPluginSurfaceMount, createBundledPluginFixtureHostApi } = await import('@/components/dev/pluginUi/bundledPluginSurfaceFixture');
const { renderSurface } = await import('../../../../../../packages/plugins/qa/src/QaPage');
const { answerQaRead, LEDGER_AND_STORE } = await import('../../../../../../packages/plugins/qa/src/qaFixtures.testSupport');

afterEach(standardCleanup);

/** The App's own presentation host draws the plugin's page; only the answers of the host Actions are fixtures. */
it('draws the tests of every Project and opens the page of one', async () => {
    const context = createPluginSurfaceContextFixture({ mount: { kind: 'destination', destination: { pluginId: 'happier.qa', localId: 'qa' }, container: 'appPage' },
        target: { kind: 'app' }, accountScope: { serverId: 'home', accountId: 'alice' } });
    const opened: unknown[] = [];
    const hostApi: PluginUiHostApi = { ...createBundledPluginFixtureHostApi(context, {}, 'QA'),
        executeAction: (async (action: unknown, input: unknown, options?: { externalActionTarget?: { project?: { directory?: string } } }) => {
            if (action === 'workspace.tabs.open') { opened.push(input); return {}; }
            return answerQaRead(LEDGER_AND_STORE, action, input, options?.externalActionTarget?.project?.directory);
        }) as PluginUiHostApi['executeAction'] };
    const screen = await renderScreen(<BundledPluginSurfaceMount module={{ renderSurface } as never} pluginId="happier.qa" displayName="QA"
        context={context} hostApi={hostApi} />);
    const row = 'qa.test.project:storefront:repo:.happier/workflows/add-to-cart.yaml';
    await vi.waitFor(() => expect(screen.findByTestId(row)).not.toBeNull());
    expect(screen.findByTestId('qa.test.saved:signin')).not.toBeNull();
    await screen.pressByTestIdAsync('qa.test.saved:signin');
    expect(opened).toEqual([{ href: '/workflows/signin?serverId=home' }]);
});
