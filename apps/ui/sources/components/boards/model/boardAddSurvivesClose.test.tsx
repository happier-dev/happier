import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { createWorkBoardV1, type WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Board writes keep the connection owner's admitted HTTP authority: deliver the Socket's real connected event.
installDisconnectedServerSocketBoundary(socket => {
    socket.connect = vi.fn<typeof socket.connect>(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
});
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useWorkBoard, useWorkBoardReadState, useWorkBoardSaveQueue } = await import('./useWorkBoards');
const { workBoardWidgetSurface } = await import('./workBoardEntityDrop');

/**
 * The browser tab is the boundary. Once the added widget shows, the person closes the tab before any
 * further round trip: only a Board save already leaving with keepalive reaches the Home, and every later
 * request fails. Everything above `fetch` (front door, queue, port, Artifact transport) is real.
 */
const tab: { phase: 'open' | 'shown' | 'closed'; firstAfterShow?: string } = { phase: 'open' };

beforeEach(async () => {
    await harness.reset();
    tab.phase = 'open';
    delete tab.firstAfterShow;
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(async (input, init) => {
        const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname;
        if (tab.phase === 'closed') throw new TypeError('Failed to fetch');
        if (tab.phase === 'shown' && path.startsWith('/v1/artifacts')) {
            tab.phase = 'closed';
            tab.firstAfterShow = `${init?.method ?? 'GET'} ${path} keepalive=${String(init?.keepalive === true)}`;
            if (!(path === '/v1/artifacts/fast-board' && init?.method === 'POST' && init.keepalive === true)) throw new TypeError('Failed to fetch');
        }
        return harness.request(input, init);
    });
});
afterEach(async () => {
    standardCleanup();
    const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    resetRuntimeFetch();
});

it('keeps a widget added just before the tab closes: its save leaves at once and outlives the page', async () => {
    const accountId = 'owner';
    const serverUrl = 'https://board-fast-close.example';
    const serverId = await harness.addHome({ name: 'Home', serverUrl, publicServerUrl: serverUrl, serverIdentityId: 'srv_board_fast_close', accountId });
    harness.answer(serverId, '/v1/account/encryption/currentness', { body: {
        mode: 'plain', version: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
    } });
    harness.answer(serverId, '/v1/auth/ping', { body: { success: true } });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
    const board: WorkBoardV1 = createWorkBoardV1({ id: 'fast-board', name: 'Fast close' });
    harness.artifacts(serverId).replaceStoredRow({ id: board.id, header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(board)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, ownerAccountId: accountId, access: 'owner',
        encryptionMode: 'plain', publicAudience: 'none' });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
    if (!credentials) throw new Error('Expected a signed-in Home');
    await restoreConnectionToActiveServer(credentials);
    try {
        // The Board page: its body read and the save queue its Add uses.
        const page = await renderHook(() => ({ board: useWorkBoard(board.id), read: useWorkBoardReadState(board.id), saves: useWorkBoardSaveQueue() }),
            { wrapper: ({ children }) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider> });
        await waitForHomeGovernance(() => expect(page.getCurrent().board?.id, JSON.stringify(page.getCurrent().read)).toBe(board.id));
        const saves = page.getCurrent().saves;
        // The widget shows the moment the queue projects it.
        const unsubscribe = saves.subscribe(() => {
            if (tab.phase === 'open' && saves.getState().pending.some(intent => intent.kind === 'widget_add')) tab.phase = 'shown';
        });
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'fast-close', name: 'Fast close',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
            inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Added before closing' } } } });
        const ref = { surface: workBoardWidgetSurface({ serverId, accountId }, board.id), instanceId: definition.id };
        await act(async () => { await saves.dispatch({ kind: 'widget_add', boardId: board.id, ref,
            instance: { v: 1, id: definition.id, definition: { kind: 'inline', definition }, bindings: {} } }); });
        unsubscribe();
        expect(tab.firstAfterShow).toBe('POST /v1/artifacts/fast-board keepalive=true');
        // A cold read, as another device would make: the Home's stored Board.
        const stored = JSON.parse(harness.artifacts(serverId).readPlainBody(board.id) ?? 'null') as WorkBoardV1 | null;
        expect(stored?.widgets?.map(placement => placement.instance.id)).toEqual([definition.id]);
        await page.unmount();
    } finally { disconnectActiveServerConnection(); }
});
