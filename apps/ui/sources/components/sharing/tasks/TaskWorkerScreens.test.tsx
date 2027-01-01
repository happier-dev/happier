import * as React from 'react';
import { View } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The Session's own view is a whole screen with its own tests. Like its transcript, this one reports to the head it stands under.
vi.mock('@/components/sessions/panes/SessionInPane', async () => {
    const { usePaneHeaderScrollSink } = await import('@/components/appShell/panes/paneHeaderScroll');
    return { SessionInPane: () => <View testID={usePaneHeaderScrollSink() === null ? 'session-content' : 'session-content-moves-the-page-head'} /> };
});

const homes = createHomeGovernanceHarness();
const boundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(boundary);
installDisconnectedServerSocketBoundary();

const { getStorage } = await import('@/sync/domains/state/storage');
const initialStorage = getStorage().getState();
let runtime: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

beforeEach(async () => {
    await homes.reset();
    installHomeGovernanceBoundaries(boundary);
});

afterEach(async () => {
    await standardCleanup();
    await runtime?.dispose();
    runtime = undefined;
    getStorage().setState(initialStorage, true);
});

const WORKERS = [
    { key: 'texts', title: 'Agree on the texts', sessionId: 'worker-open', onOpen: vi.fn() },
    { key: 'cart', title: 'Build the cart', sessionId: 'worker-closed', onOpen: vi.fn() },
];

it('shows the Session of every agent the reader may open, and only a lock for the others', async () => {
    const serverUrl = 'https://task-worker-screens.test';
    const serverId = await homes.addHome({ name: 'Home', accountId: 'sam', serverUrl, currentAccount: true });
    const credentials = { token: createAccountTokenForTests('sam', { currentAccount: true }) };
    runtime = await restoreServerAccountForTest({ serverUrl, accountId: 'sam', credentials, request: boundary.request });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const { session } = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: 'worker-open', serverId, access: createSessionAccessFixture('view'), metadata: { path: '/shop', host: 'studio.local', flavor: 'claude' },
    }));
    homes.answer(serverId, '/v2/sessions/worker-open', { body: { session: { ...session, ownerAccountId: 'nora' } } });
    homes.answer(serverId, '/v2/sessions/worker-closed', { status: 404, body: { error: 'Session not found' } });
    const { TaskWorkerScreens } = await import('./TaskWorkerScreens');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { PaneHeaderScrollScope } = await import('@/components/appShell/panes/paneHeaderScroll');
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><PaneHeaderScrollScope>
        <TaskWorkerScreens workers={WORKERS} scope={{ serverId, accountId: 'sam' }} /></PaneHeaderScrollScope></InjectedAuthProvider>);
    await act(async () => screen.findByTestId('task-worker-screens')!.props.onLayout({ nativeEvent: { layout: { width: 1064 } } }));
    await vi.waitFor(() => expect(screen.findAllByTestId('session-content')).toHaveLength(1));
    // Nothing in the small picture takes a press or the keyboard: the whole window opens the Task.
    let around = screen.findByTestId('session-content')!.parent;
    while (around !== null && around.props.inert !== true) around = around.parent;
    expect(around).not.toBeNull();
    expect(screen.getTextContent()).toContain('Agree on the texts');
    expect(screen.getTextContent()).toContain('Build the cart');

    await screen.pressByTestIdAsync('task-worker-screen:worker-closed');
    expect(WORKERS[1]!.onOpen).toHaveBeenCalledOnce();
});
