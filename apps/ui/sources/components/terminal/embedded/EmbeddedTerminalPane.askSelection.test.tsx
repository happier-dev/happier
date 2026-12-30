import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import type { EmbeddedTerminalPaneController } from './types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios ?? values.default },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-safe-area-context', async () => (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' }).module);
vi.mock('expo-router/build/react-navigation/native/index', () => ({
    ...createReactNavigationNativeMock(), useFocusEffect: () => {}, useIsFocused: () => true,
}));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons', Octicons: 'Octicons' }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

// Deliver the phone WebView's selection callback in the test renderer. The toolbar,
// mounted Session composer, draft editing and message admission are actual product owners.
vi.mock('@/components/terminal/xterm/webview/XtermWebViewSurface.native', () => ({
    XtermWebViewSurface: React.forwardRef<unknown, { onSelectionChange?: (text: string) => void }>(
        (props, _ref) => React.createElement('XtermSurface', { ...props, testID: 'test-terminal-webview' }),
    ),
}));
vi.mock('@/components/sessions/transcript/AgentContentView', () => ({
    AgentContentView: ({ input }: Readonly<{ input?: React.ReactNode }>) => <>{input}</>,
}));

const attempts: string[] = [];
const { installSessionPaneRuntimeTestHarness } = await import('@/components/sessions/panes/sessionPaneRuntimeTestHarness');
const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    onHttpRequest: (url, init) => {
        if (init?.method !== 'POST') return;
        const pathname = new URL(String(url)).pathname;
        if (pathname.includes('session.message.send') || pathname.endsWith('/sessions/s1/messages')) attempts.push(pathname);
    },
    rpc: async (method) => {
        if (method === SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND) attempts.push(method);
        throw new RpcError('Daemon method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
    },
});
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { SessionView } = await import('@/components/sessions/shell/SessionView');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { SessionAuthoringComposer } = await import('@/components/sessions/authoring/SessionAuthoringComposer');
const { storage } = await import('@/sync/domains/state/storageStore');
const { EmbeddedTerminalPane } = await import('./EmbeddedTerminalPane.native');

it('puts the current terminal selection in its Session composer without sending it', async () => {
    const sessionId = 's1';
    const serverId = runtime.serverId;
    storage.getState().applySessions([createSessionFixture({
        id: sessionId, serverId, active: true,
        metadata: { machineId: 'm1', flavor: 'codex', host: 'dev', path: '/repo', homeDir: '/home/dev' },
    })]);
    const controller: EmbeddedTerminalPaneController = {
        status: 'connected', error: null, detectedUrl: null,
        onInput: vi.fn(), onPaste: vi.fn(), onResize: vi.fn(), onReady: vi.fn(), onWriteComplete: vi.fn(),
        clearTerminal: vi.fn(), requestRestart: vi.fn(), retryConnect: vi.fn(), dismissDetectedUrl: vi.fn(),
    };
    const screen = await renderScreen(<>
        <SessionView id={sessionId} routeServerId={serverId} surfaceFocusedOverride surfaceVisibleOverride />
        <EmbeddedTerminalPane title="Shell" focused controller={controller} terminalRef={{ current: null }}
            askSelection={{ scopeId: createSessionPaneScopeId(sessionId, serverId), sessionId,
                workspaceScope: { serverId, machineId: 'm1', rootPath: '/repo' } }} />
    </>, { wrapper: runtime.Wrapper });
    try {
        const getInput = () => screen.tree.findAllByType(SessionAuthoringComposer)
            .find(node => node.props.testID === 'session-composer-input');
        await vi.waitFor(() => {
            expect(getInput()?.props.value).toBe('');
            expect(getInput()?.props.editable).not.toBe(false);
        });

        const select = screen.findByTestId('test-terminal-webview')?.props.onSelectionChange;
        expect(select).toBeTypeOf('function');
        await act(async () => select('old selection'));
        expect(screen.findByTestId('selection-bar-ask')).toBeTruthy();
        await act(async () => select('current line\nsecond line'));
        await screen.pressByTestIdAsync('selection-bar-ask');
        await vi.waitFor(() => {
            expect(getInput()?.props.value).toBe('```\ncurrent line\nsecond line\n```');
            expect(getInput()?.props.editable).not.toBe(false);
        });
        expect(attempts).toEqual([]);
    } finally {
        await screen.unmount();
    }
});
