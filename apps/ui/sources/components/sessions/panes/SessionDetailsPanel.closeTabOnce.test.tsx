import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';

installSessionDetailsPanelCommonModuleMocks();
const runtime = installSessionPaneRuntimeTestHarness();
const { SessionDetailsPanel } = await import('./SessionDetailsPanel');

it('closes only the tab whose close button is pressed', async () => {
    const screen = await renderScreen(<runtime.Wrapper>
        <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
    </runtime.Wrapper>);
    for (const path of ['a', 'b', 'c']) {
        await act(async () => runtime.pane.openDetailsTab({ key: `file:${path}`, kind: 'file', title: path,
            resource: { kind: 'file', path } }, { intent: 'pinned' }));
    }
    const openKeys = () => runtime.pane.scopeState?.details.tabs.map(tab => tab.key);
    expect(openKeys()).toEqual(['file:a', 'file:b', 'file:c']);
    await screen.pressByTestIdAsync('session-details-tab-close-file_b');
    expect(openKeys()).toEqual(['file:a', 'file:c']);
});
