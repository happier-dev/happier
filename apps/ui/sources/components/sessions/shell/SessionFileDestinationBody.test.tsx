import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { installSessionDetailsPanelCommonModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';

installSessionDetailsPanelCommonModuleMocks();

const runtime = installSessionPaneRuntimeTestHarness();

const { FileScreen } = await import('@/app/(app)/session/[id]/file');
const { parseSessionPaneUrlState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');

it('opens a standalone web SQLite file in the Session details viewer host', async () => {
    storage.getState().applyLocalSettings({ uiMultiPanePanelsEnabled: false }, { persist: false });
    const path = 'data/notes.sqlite';
    const replace = vi.fn();
    const screen = await renderScreen(<runtime.Wrapper>
        <DestinationInstanceHost tabId="session-file" ref={{ kind: 'session', params: { id: 's1', serverId: runtime.serverId, path } }}
            pathname="/session/s1/file" focused visible navigation={{ push: vi.fn(), replace, back: vi.fn() }}>
            <FileScreen />
        </DestinationInstanceHost>
    </runtime.Wrapper>);
    await flushHookEffects();
    expect(replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/session/[id]/details' }));
    const destination = replace.mock.calls[0]?.[0];
    expect(destination.params).toMatchObject({ id: 's1', serverId: runtime.serverId });
    expect(parseSessionPaneUrlState(destination.params)?.details).toMatchObject({ kind: 'file', path });
    await screen.unmount();
});
