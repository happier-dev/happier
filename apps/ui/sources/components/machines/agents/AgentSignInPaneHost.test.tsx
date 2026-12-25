import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';

import { AgentSignInPaneHost } from './AgentSignInPaneHost';
import { useAgentSignInTerminalHost, type AgentSignInTerminalHost } from './signInTerminalHost';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/', router: { push: () => {} },
}).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(), useDeviceType: () => 'desktop', getDeviceType: () => 'desktop',
}));

afterEach(() => standardCleanup());

it('closes the terminal of the sign-in that was cancelled, and is closed after leaving the page and coming back', async () => {
    const scopeId = 'machine:sign-in-pane';
    const codex = { serverId: 'home', machineId: 'devbox', machineName: 'Devbox', agentId: 'codex', agentTitle: 'Codex' };
    let host: AgentSignInTerminalHost | null = null;
    let open: boolean | undefined;
    function Main() { host = useAgentSignInTerminalHost(); return null; }
    function Pane() { open = useAppPaneScope(scopeId).scopeState?.bottom.isOpen; return null; }
    const page = (shown: boolean) => <AppPaneProvider><Pane />{shown ? <AgentSignInPaneHost scopeId={scopeId} main={<Main />} /> : null}</AppPaneProvider>;
    const screen = await renderScreen(page(true));

    await act(async () => { host!.open(codex); });
    expect(open).toBe(true);
    await act(async () => { host!.close({ ...codex, agentId: 'claude' }); });
    expect(open).toBe(true);
    await act(async () => { host!.close(codex); });
    expect(open).toBe(false);

    await act(async () => { host!.open(codex); });
    await act(async () => { screen.tree.update(page(false)); });
    await act(async () => { screen.tree.update(page(true)); });
    expect(open).toBe(false);
});
