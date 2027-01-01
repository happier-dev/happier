import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';

import { act } from '@/dev/testkit';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { PlanOutputMessageCard } from '@/components/sessions/plans/messages/PlanOutputMessageCard';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { finishLaunchCurtain, resetLaunchCurtainForTests } from '@/boot/launchCurtain';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { ModalProvider } from '@/modal/ModalProvider';
import { storage } from '@/sync/domains/state/storageStore';

import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
    configureConnectedServerSocketBoundary, deliverServerSocketUpdate, installDisconnectedServerSocketBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { hasCurrentSessionListDisplayMetadata, hasNewerObservedSessionMetadata } from '@/sync/domains/session/sessionDocumentAdmission';
import { retainVisibleSessionListSurfaces } from '@/sync/domains/session/sessionSurfaceVisibility';
import type { Socket } from 'socket.io-client';

import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { sync } from '@/sync/sync';
import { Encryption } from '@/sync/encryption/encryption';
import { createSessionDisplayCrypto } from '@/sync/encryption/sessionDisplayCrypto';
import { encodeBase64 } from '@/encryption/base64';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1, SessionDisplayProjectionV1Schema } from '@happier-dev/protocol/sessions';
import { SessionOwnerMetadataV1Schema, SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionDestinationBody } from './SessionDestinationBody';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 390, height: 844 }),
    }));
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/session/lead' }).module);
vi.mock('@react-navigation/native', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('react-native-safe-area-context', async () => ({
    ...await (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock(),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
}));
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const original = await importOriginal<typeof import('@legendapp/list/react-native')>();
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return { ...original, ...createCapturingLegendListMock({ renderItems: true }).module };
});
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));


it.each(['stopped', 'running'] as const)('shows a %s Bot in a cold Session picker without a sidebar', async state => {
    const running = state === 'running';
    const serverUrl = `https://cold-plan-bot-${state}.test`;
    const serverId = `srv_cold_plan_bot_${state}`;
    const sessionId = 'lead';
    const botId = 'shop-bot';
    const accountId = 'owner';
    const browser = await installBrowserRuntimeForTests({ url: serverUrl + '/session/lead' });
    resetLaunchCurtainForTests();
    browser.document.documentElement.classList.add('launch-planet');
    onTestFinished(() => { finishLaunchCurtain(); browser.restore(); resetLaunchCurtainForTests(); });
    await prepareSessionDraftPersistenceStorage();

    const secret = new Uint8Array(32).fill(91);
    const key = new Uint8Array(32).fill(92);
    const credentials = { token: createServedHomeAccountToken(accountId, true), secret: encodeBase64(secret) };
    const encoder = await Encryption.create(secret);
    await encoder.initializeSessions(new Map([[botId, key]]), { serverId });
    const cipher = encoder.getSessionEncryption(botId)!;
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, bot: { kind: 'bot' } });
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: 'Shop Bot', path: '/shop', host: 'fixture' } });
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
    const accountOwnerContent = createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials);
    if (!accountOwnerContent.material) throw new Error('Expected Account owner encryption material');
    const crypto = createSessionDisplayCrypto({
        sessionMode: 'e2ee', accountMode: 'e2ee', credentials, sessionEncryption: cipher,
        accountOwnerContent,
    });
    const botRecord = {
        ...createPlainSessionCurrentProjectionRecordFixture({ id: botId, active: running, metadataVersion: 4 }),
        viewer: createSessionOwnerViewerFixture(createSessionFixture({ id: botId })),
        encryptionMode: 'e2ee' as const,
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            ...accountOwnerContent,
            material: accountOwnerContent.material,
            ownerMetadata,
            randomBytes: size => new Uint8Array(size).fill(93),
        }),
        dataEncryptionKey: encodeBase64(await encoder.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
        metadata: await cipher.encryptRaw(sharedMetadata),
        displayProjectionV1: SessionDisplayProjectionV1Schema.parse({
            v: 1, sourceMetadataVersion: 4, metadataLayoutVersion: 1,
            shared: await crypto.encodeSharedDisplay(display.shared), owner: crypto.encodeOwnerDisplay(display.owner!),
        }),
    };
    const previousSharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1 });
    const previousDisplay = projectSessionDisplayV1({ sharedMetadata: previousSharedMetadata, ownerMetadata });
    const previousRecord = { ...botRecord,
        metadataVersion: 3, metadata: await cipher.encryptRaw(previousSharedMetadata),
        displayProjectionV1: SessionDisplayProjectionV1Schema.parse({ ...botRecord.displayProjectionV1,
            sourceMetadataVersion: 3, shared: await crypto.encodeSharedDisplay(previousDisplay.shared) }),
    };
    let currentRecord = running ? previousRecord : botRecord;
    const bot = createCompactSessionListRowFixture(currentRecord);
    const page = { sessions: [bot], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false };
    const features = createRootLayoutFeaturesResponse({ features: {
        sessions: { enabled: true, filteredListing: { enabled: true, membershipSelectorVersion: 1, ordinaryPageVersion: 1 } },
        encryption: { plaintextStorage: { enabled: true } },
    } });
    const listReads: string[] = [];
    const botDisplayBatches: string[][] = [];
    let botDetailReads = 0;
    let accountSocket: Socket | undefined;
    if (running) {
        const boundary = installDisconnectedServerSocketBoundary(socket => {
            configureConnectedServerSocketBoundary(socket);
            if (typeof socket.auth === 'object' && socket.auth.clientType === 'user-scoped'
                && socket.auth.clientPurpose === 'sync') accountSocket = socket;
        }, { serverUrl, token: credentials.token });
        onTestFinished(boundary.dispose);
    }
    const served = await serveAccountHomes({
        homes: [{ key: 'home', accountId, serverUrl, serverIdentityId: serverId, credentials, accountMode: 'e2ee', currentAccount: true }],
        async route({ path, method, body }) {
            if (path === '/v1/account/encryption/currentness') return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/v2/sessions/query') {
                const ordinary = typeof body === 'object' && body !== null && 'ordinaryPage' in body;
                listReads.push(ordinary ? 'query+ordinary' : 'query');
                return Response.json(ordinary ? { ...page, ordinary: { ...page, sessionIds: [botId], sessions: [] } } : page);
            }
            if (path === '/v2/sessions' && method === 'GET') {
                listReads.push('ordinary GET');
                return Response.json(page);
            }
            if (path === '/v2/sessions/active') return Response.json({ ...page, sessions: [] });
            if (path === '/v2/sessions/lead') return Response.json(createPlainSessionByIdResponseFixture(
                createSessionFixture({ id: sessionId, active: true }),
            ));
            if (path === '/v1/sessions/lead/messages') return Response.json({
                messages: [],
                hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            });
            if (path === '/v2/sessions/read-batch') {
                const demand = SessionReadBatchRequestV1Schema.parse(body);
                if (demand.sessionIds.includes(botId)) botDisplayBatches.push(demand.sessionIds);
                return Response.json({ results: demand.sessionIds.map(id => ({
                    sessionId: id,
                    detail: id === botId
                        ? { status: 200, body: { session: currentRecord } }
                        : { status: 200, body: createPlainSessionByIdResponseFixture(createSessionFixture({ id, active: true })) },
                })) });
            }
            if (path === '/v2/sessions/shop-bot') botDetailReads++;
            return createEmptyAccountBootstrapHttpResponse(path) ?? new Response('{}', { status: 404 });
        },
    });
    onTestFinished(served.dispose);
    await getServerFeaturesSnapshot({ serverId, force: true });
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><AppPaneProvider><ModalProvider>
        <DestinationInstanceHost tabId={sessionId} ref={{ kind: 'session', params: { id: sessionId, serverId } }}
            pathname="/session/lead" focused visible navigation={{ push() {}, replace() {}, back() {} }}>
            <SessionDestinationBody />
            <PlanOutputMessageCard sessionId={sessionId} serverId={serverId} canSendMessages payload={{
                runRef: { runId: 'plan-run', callId: 'plan-call', backendId: 'plan-agent' },
                generatedAtMs: 1, summary: 'Open the shop', sections: [], tasks: [{ id: 'build', title: 'Build the shop page' }],
            }} />
        </DestinationInstanceHost>
    </ModalProvider></AppPaneProvider></InjectedAuthProvider>);
    const releaseInventory = sync.acquireAccountInventories(['sessions']);
    try {
        await waitForHomeGovernance(() => {
            expect(storage.getState().ordinarySessionListMembershipByServerId[serverId] ?? []).toContain(botId);
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[botId]?.metadata?.name).toBe('Shop Bot');
        });
        expect(listReads).toEqual(['query+ordinary']);
        expect(storage.getState().sessionListBotRowsByServerId[serverId]?.[botId]).toBeUndefined();
        expect(botDisplayBatches).toEqual([]);
        if (running) {
            // A previous display revision can be readable while a running Session's latest shared
            // revision is still unopened. Advance it through the real Account socket projection.
            const address = { serverId, sessionId: botId };
            const releaseDisplay = retainVisibleSessionListSurfaces([address], 'list-display');
            try {
                await act(async () => { await sync.hydrateSessionListRows([address], { contentDemand: 'list-display' }); });
            } finally { releaseDisplay(); }
            const readRow = () => storage.getState().sessionListRowsByServerId[serverId]?.[botId];
            await waitForHomeGovernance(() => expect(hasCurrentSessionListDisplayMetadata(readRow()!)).toBe(true));
            expect(readRow()).toMatchObject({ active: true, encryptedContentAvailability: 'ready' });
            expect(botDisplayBatches).toEqual([[botId]]);
            botDisplayBatches.length = 0;
            currentRecord = botRecord;
            await waitForHomeGovernance(() => {
                expect(accountSocket?.connected).toBe(true);
                expect(accountSocket?.listenersAny().length).toBeGreaterThan(0);
            });
            await act(async () => deliverServerSocketUpdate(accountSocket!, {
                id: 'bot-shared-metadata-committed', seq: 10, createdAt: Date.now(),
                body: { t: 'update-session', id: botId, active: true, metadataLayoutVersion: 1,
                    metadataDocument: 'omitted', metadataVersion: 4 },
            }));
            await waitForHomeGovernance(() => {
                const row = readRow()!;
                expect(hasNewerObservedSessionMetadata(row)).toBe(true);
                expect(row).toMatchObject({ active: true, encryptedContentAvailability: 'ready', metadata: { name: 'Shop Bot' } });
            });
            expect(storage.getState().sessionListBotRowsByServerId[serverId]?.[botId]).toBeUndefined();
            expect(botDisplayBatches).toEqual([]);
        }
        const picker = 'plan-step-agent:build';
        const botOption = 'plan-step-agent-option:bot:shop-bot';
        await waitForHomeGovernance(() => expect(screen.findByTestId(picker)).toBeTruthy());
        await screen.pressByTestIdAsync(picker);
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId(botOption)).toBeTruthy();
            expect(screen.getTextContent()).toContain('Shop Bot');
        });
        expect(storage.getState().sessionListBotRowsByServerId[serverId]?.[botId]?.id).toBe(botId);
        expect(storage.getState().sessions[botId]).toBeUndefined();
        expect(botDisplayBatches).toEqual([[botId]]);
        await screen.pressByTestIdAsync(botOption);
        await waitForHomeGovernance(() => expect(screen.findByTestId(botOption)).toBeNull());
        await screen.pressByTestIdAsync(picker);
        await waitForHomeGovernance(() => expect(screen.findByTestId(botOption)).toBeTruthy());
        expect(botDisplayBatches).toEqual([[botId]]);
        expect(listReads).toEqual(['query+ordinary']);
        expect(botDetailReads).toBe(0);
    } finally {
        releaseInventory();
        await screen.unmount();
    }
});
