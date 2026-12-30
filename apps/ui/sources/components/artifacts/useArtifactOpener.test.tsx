import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const layout = vi.hoisted(() => ({ width: 1440 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: layout.width, height: 900, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove: () => {} }) },
    useWindowDimensions: () => ({ width: layout.width, height: 900, scale: 1, fontScale: 1 }),
}));

const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { PaneRegionProvider } = await import('@/components/appShell/panes/paneRegionContext');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { useArtifactOpener } = await import('./useArtifactOpener');

afterEach(() => { standardCleanup(); layout.width = 1440; });

async function open(input: Readonly<{ width: number; region: 'main' | 'details' }>) {
    layout.width = input.width;
    const navigate = vi.fn();
    let press: () => boolean = () => false;
    let pane: ReturnType<typeof useAppPaneScope> | null = null;
    function Conversation() {
        const opener = useArtifactOpener({ sessionId: 'shop', serverId: 'home', navigate });
        press = () => opener({ artifactId: 'letter', bodyVersion: 2 }, 'Letter to the glaze supplier');
        return null;
    }
    function SessionPage() { pane = useAppPaneScope(createSessionPaneScopeId('shop', 'home')); return null; }
    await renderScreen(<AppPaneProvider><SessionPage /><PaneRegionProvider region={input.region}><Conversation /></PaneRegionProvider></AppPaneProvider>);
    // The Session's own page holds its pane.
    await act(async () => { pane!.openRight(); });
    await act(async () => { expect(press()).toBe(true); });
    return { navigate, tabs: pane!.scopeState?.details.tabs ?? [] };
}

describe('opening what an Agent gave back', () => {
    it('stands beside the conversation at the version that came back', async () => {
        const { navigate, tabs } = await open({ width: 1440, region: 'main' });
        expect(tabs.map(tab => [tab.title, tab.resource])).toEqual([['Letter to the glaze supplier', { kind: 'artifact', artifactId: 'letter', bodyVersion: 2 }]]);
        expect(navigate).not.toHaveBeenCalled();
    });

    it.each([['on a phone', { width: 390, region: 'main' as const }], ['from a conversation shown in a side pane', { width: 1440, region: 'details' as const }]])('is its own page %s', async (_where, input) => {
        const { navigate, tabs } = await open(input);
        expect(tabs).toEqual([]);
        expect(navigate).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\/artifacts\/letter\?.*bodyVersion=2/));
    });
});
