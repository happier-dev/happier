/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { createWorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { SideChatContext } from '@/components/sessions/sideChat/SideChatProvider';
import { preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import { BoardScreen } from './BoardScreen';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => ({
    ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport, addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/boards/narrow-board' }).module);
installWebLayoutBridge();
// The Account fixture's real readiness graph belongs to collection, not a UI interaction deadline.
await import('@/sync/syncEngine');
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let restoreBrowserLocks: ReturnType<typeof installBrowserStorageLockBoundary>;
beforeEach(async () => {
    restoreBrowserLocks = installBrowserStorageLockBoundary();
    await prepareSessionDraftPersistenceStorage();
});
afterEach(async () => {
    try { await standardCleanup(); await disconnectActiveServerConnection(); await home?.dispose(); }
    finally { home = undefined; await setPreferredLanguageFromSettings('en'); restoreBrowserLocks(); }
});

// A tablet's Board beside the open side list is 506 px wide: its settings lay past the pane's edge, out of reach.
it('keeps every Board header control inside the pane at the width it has', async () => {
    home = await createPlainArtifactHomeFixture('https://board-narrow.test', { accountId: 'owner' });
    const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
    if (!credentials) throw new Error('Expected the Board Home credential');
    await restoreConnectionToActiveServer(credentials);
    const board = { ...createWorkBoardV1({ id: 'narrow-board', name: 'Release-Planung' }), mode: 'by_status' as const };
    home.boundary.replaceStoredRow({
        id: board.id, header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(board)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
    // Only whether a Side Chat can start decides the header's New side chat; starting one is its own flow.
    const sideChat = { openDraft: () => {} } as unknown as React.ContextType<typeof SideChatContext>;
    const render = (width: number, language: 'en' | 'de') => act(async () => {
        root.render(<InjectedAuthProvider credentials={credentials}>
            <SideChatContext.Provider value={sideChat}><AppPaneProvider>
                <View style={{ width, height: 900 }}>
                    <DestinationInstanceHost key={language} tabId="board" ref={{ kind: 'boards', params: { id: board.id } }}
                        pathname={`/boards/${board.id}`} focused visible phone={false} navigation={navigation}>
                        <BoardScreen boardId={board.id} />
                    </DestinationInstanceHost>
                </View>
            </AppPaneProvider></SideChatContext.Provider>
        </InjectedAuthProvider>);
    });
    try {
        await render(1100, 'en');
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(host.querySelector('[data-testid="board-header.ask-agent"]'), host.textContent ?? '').not.toBeNull();
        });
        // The Account's sign-in has applied its own language by now.
        await preloadTranslations('de');
        await setPreferredLanguageFromSettings('de');
        for (const [width, minimumFontSize] of [[1100, undefined], [506, undefined], [506, 17], [378, undefined], [320, undefined], [320, 17]] as const) {
            await render(width, 'de');
            expect(host.textContent).toContain('Nach Status');
            const layout = await measureWebLayout(host, { viewport: { width, height: 900 }, minimumFontSize, settle: replay => act(replay),
                ...(shots ? { screenshotPath: `${shots}/board-${width}-${minimumFontSize ?? 'normal'}.png` } : {}) });
            const controls = ['board-header.layout:canvas', 'board-header.layout:by_status', 'board-header.add', 'board-header.ask-agent', 'board-header.settings'];
            for (const id of controls) {
                const box = layout.rect(id);
                expect(box.right, `${id} at ${width}, text ${minimumFontSize ?? 'normal'}`).toBeLessThanOrEqual(width);
                expect(box.receivesPointer, `${id} at ${width}, text ${minimumFontSize ?? 'normal'}`).toBe(true);
            }
            if (width === 1100) {
                // With room, the controls keep their one line.
                expect(layout.rect('board-header.settings').top).toBeLessThan(layout.rect('board-header.layout:canvas').bottom);
            }
        }
    } finally {
        await act(async () => { root.unmount(); });
        host.remove();
    }
}, 180_000);
