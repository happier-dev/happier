import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useSessionScreenIsFocused } from './useSessionScreenIsFocused';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };

vi.mock('@/auth/context/AuthContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/auth/context/AuthContext')>()),
    useAuth: () => ({ isAuthenticated: true }),
}));

function SessionFocusProbe() {
    return React.createElement('SessionFocusProbe', { focused: useSessionScreenIsFocused() });
}

await loadSyncSingletonForTests();
// A Session page loads its scope on demand; loaded beforehand, the page stands in the first render.
await import('@/components/sessions/viewer/SessionViewerDestinationScope');

describe('session destination focus', () => {
    it('uses the individual session tab focus when two session views share one route', async () => {
        const { serverId } = getActiveServerSnapshot();
        const screen = await renderScreen(<>
            <DestinationInstanceHost tabId="a" ref={{ kind: 'session', params: { id: 'A', serverId } }} pathname="/session/A" navigation={navigation} focused visible>
                <SessionFocusProbe />
            </DestinationInstanceHost>
            <DestinationInstanceHost tabId="b" ref={{ kind: 'session', params: { id: 'B', serverId } }} pathname="/session/B" navigation={navigation} focused={false} visible>
                <SessionFocusProbe />
            </DestinationInstanceHost>
        </>);
        expect(screen.root.findAllByType('SessionFocusProbe').map((node) => node.props.focused)).toEqual([true, false]);
    });
});
