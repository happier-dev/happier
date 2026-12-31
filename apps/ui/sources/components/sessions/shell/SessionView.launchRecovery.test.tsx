import 'fake-indexeddb/auto';

import * as React from 'react';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { SessionLookupByTagsResponseV2Schema } from '@happier-dev/protocol/sessions/control/contract';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { act } from 'react-test-renderer';
import type { Socket } from 'socket.io-client';
import { expect, it, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, deliverServerSocketUpdate } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import type { SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';
import { getActiveServerSnapshot, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { buildManualSessionCreationKey } from '@/sync/ops/actions/sessionSpawnNewAction';
import { getSessionDraftDocumentFieldValue } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { captureSessionDraftLaunchCurrentness, getSessionDraftSnapshot, writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const backgroundUrl = 'https://background.example';
const botSessionId = 'waiting-bot';
const botAttemptId = 'first-turn-attempt';
const creationTag = deriveSessionCreationTagV1({
    callerCreationNamespace: 'user', creationKey: buildManualSessionCreationKey(botAttemptId),
});
const firstInputId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: creationTag });
const alert = vi.hoisted(() => vi.fn());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert } }).module);

let withdrawalOutcome: 'delivery_unknown' | 'failed' | 'removed' | null;
let withdrawalAttempted = false;
let encryptionChanged = false;
const homeSockets = new Map<string | undefined, Socket>();
const withdrawPending = vi.fn();
const readPreparedFirst = vi.fn();
const runtime = installSessionPaneRuntimeTestHarness({
    additionalRequestOrigins: [backgroundUrl],
    configureSocket(socket, serverUrl) {
        configureConnectedServerSocketBoundary(socket);
        if (typeof socket.auth === 'object' && socket.auth.clientPurpose === 'sync') homeSockets.set(serverUrl, socket);
    },
    accountCurrentness: () => {
        const version = encryptionChanged ? 2 : 1;
        return createPlainAccountEncryptionCurrentnessFixture({ version, updatedAt: version });
    },
    async request(url, init) {
        const { pathname, searchParams } = new URL(String(url));
        if (pathname === '/v2/sessions/lookup-by-tags' && withdrawalOutcome) {
            expect(JSON.parse(String(init?.body))).toEqual({ tags: [creationTag] });
            const session = storage.getState().sessions[botSessionId];
            if (!session) throw new Error('Expected the prepared Bot Session');
            return Response.json(SessionLookupByTagsResponseV2Schema.parse({
                sessions: [createPlainSessionByIdResponseFixture(session).session],
            }));
        }
        if (pathname === `/v2/sessions/${botSessionId}/pending` && searchParams.has('activationRequestId')) {
            readPreparedFirst(searchParams.get('activationRequestId'));
            if (encryptionChanged && !withdrawalAttempted) {
                return Response.json({ preparedFirstInput: true, preparedFirstResendRequired: 'account_encryption_changed' });
            }
            return Response.json({ preparedFirstInput: true,
                ...(!withdrawalAttempted || withdrawalOutcome === 'failed' ? { waiting: { machineId: 'offline-studio' } } : {}) });
        }
        if (pathname === `/v2/sessions/${botSessionId}/pending/${encodeURIComponent(firstInputId)}/withdraw` && withdrawalOutcome) {
            withdrawPending(init?.method);
            withdrawalAttempted = true;
            return withdrawalOutcome === 'failed' ? Response.json({ error: 'unavailable' }, { status: 503 })
                : Response.json({ ok: true, outcome: withdrawalOutcome });
        }
        return null;
    },
});
const { SessionView } = await import('./SessionView');

it('shows the addressed Home’s access denial while the focused Home needs sign-in', async () => {
    const background = await upsertServerProfile({ serverUrl: backgroundUrl, name: 'Background Home', source: 'manual' });
    const focused = getActiveServerSnapshot().serverId;
    expect(background.id).not.toBe(focused);
    const id = 'denied-session';
    const credentials = await TokenStorage.setCredentialsForServerUrlWithRollback(backgroundUrl, { serverId: background.id }, {
        token: createAccountTokenForTests('background-account'),
    });
    if (!credentials) throw new Error('Background Home credentials were refused');
    storage.getState().applySessions([createSessionFixture({ id, serverId: background.id, active: true })]);
    storage.setState({ isDataReady: true, endpointStatus: 'auth_failed' });
    const tree = (serverId: string, cause?: 'forbidden' | 'unauthorized') => <runtime.Wrapper>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionView id={id} routeServerId={serverId}
                routeHydrationState={cause ? { kind: 'missing', sessionId: id, serverId, cause }
                    : { kind: 'available', sessionId: id, serverId }} />
        </DestinationInstanceHost>
    </runtime.Wrapper>;
    const screen = await renderScreen(tree(background.id, 'forbidden'));
    try {
        expect(screen.findByTestId('session-access-denied')).not.toBeNull();
        expect(screen.findByTestId('session-composer-input')).toBeNull();
        expect(screen.findByTestId('session-auth-required-fallback')).toBeNull();

        await screen.update(tree(background.id));
        expect(screen.findByTestId('session-composer-input')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(t('session.accountSignedOut.status'));
        expect(screen.findByTestId('session-auth-required-fallback')).toBeNull();

        await screen.update(tree(background.id, 'unauthorized'));
        expect(screen.findByTestId('session-auth-required-fallback')).not.toBeNull();

        await screen.update(tree(focused, 'forbidden'));
        expect(screen.findByTestId('session-auth-required-fallback')).not.toBeNull();
        expect(getActiveServerSnapshot().serverId).toBe(focused);
    } finally {
        await screen.unmount();
        await credentials.rollback();
    }
});

it.each([
    ['forbidden', 'session.access.removedTitle'],
    ['team_authentication_required', 'teams.entry.ssoRequiredTitle'],
] as const)('keeps only the refusal in the header once the Home answers %s', async (cause, refusal) => {
    const id = `withheld-${cause}`;
    const { serverId } = runtime;
    const place = buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'account', creationKey: id },
        recipe: {
            execution: { machineId: 'guest', directory: { kind: 'managed' } },
            organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'fixture.agent', localId: 'coder' } },
            managedCreation: { homeId: 'home', managedId: 'node-22', controller: { machineId: 'devbox', installationId: 'devbox-installation' } },
            managedCreationOrigin: 'machine_policy',
        },
    });
    storage.getState().applySessions([createSessionFixture({ id, serverId, active: true, manager: { sessionId: 'lead' }, metadata: {
        machineId: 'guest', path: '/repo', host: 'guest', homeDir: '/home/agent', name: 'Quarterly numbers',
        sessionCreationCorrespondenceV1: place,
    } as never }), createSessionFixture({ id: 'lead', serverId, manager: null, metadata: { path: '/repo', host: 'guest', name: 'Board meeting' } })]);
    storage.setState({ isDataReady: true });
    const tree = (state: SessionRouteHydrationState) => <runtime.Wrapper>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionView id={id} routeServerId={serverId} routeHydrationState={state}
                headerAccessory={React.createElement('View', { testID: 'session-page-tabs' })} />
        </DestinationInstanceHost>
    </runtime.Wrapper>;
    const screen = await renderScreen(tree({ kind: 'available', sessionId: id, serverId }));
    const renameHint = () => screen.findByTestId('session-header-title')?.props.accessibilityHint;
    try {
        expect(screen.getTextContent()).toContain('Board meeting');
        expect(screen.findByTestId('session-header-sandbox-chip')).not.toBeNull();
        expect(renameHint()).toBe(t('sessionInfo.renameSession'));
        expect(screen.findByTestId('session-page-tabs')).not.toBeNull();

        await screen.update(tree({ kind: 'missing', sessionId: id, serverId, cause }));
        expect(screen.getTextContent()).toContain(t(refusal));
        expect(screen.getTextContent()).not.toContain('Quarterly numbers');
        expect(screen.getTextContent()).not.toContain('Board meeting');
        expect(screen.findByTestId('session-header-sandbox-chip')).toBeNull();
        expect(renameHint()).toBeUndefined();
        expect(screen.findByTestId('session-page-tabs')).toBeNull();
    } finally {
        await screen.unmount();
    }
});

it('releases a settled Session route even while the Account data fallback is still showing', async () => {
    const id = 'missing-curtain-session';
    storage.setState({ isDataReady: false });
    const tree = (state: SessionRouteHydrationState) => <runtime.Wrapper>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionView id={id} routeServerId={runtime.serverId} routeHydrationState={state} />
        </DestinationInstanceHost>
        <CurtainProbe />
    </runtime.Wrapper>;
    const launch = startTestLaunchCurtain();
    const address = { sessionId: id, serverId: runtime.serverId };
    const screen = await renderScreen(tree({ ...address, kind: 'loading', reason: 'cold' }));
    const curtain = () => screen.root.findByType('CurtainProbe').props.state;
    try {
        expect(screen.findByTestId('session-route-loading')).not.toBeNull();
        launch.releaseShell();
        await launch.paint();
        expect(curtain()).toBe('up');

        await screen.update(tree({ ...address, kind: 'missing', cause: 'not_found' }));
        expect(screen.findByTestId('session-route-loading')).not.toBeNull();
        await launch.paint();
        expect(curtain()).toBe('leaving');
        await act(async () => { launch.finish(); });
        expect(curtain()).toBe('gone');
        await act(async () => { storage.setState({ isDataReady: true }); });
        expect(screen.findByTestId('session-root-unavailable')).not.toBeNull();
    } finally {
        await screen.unmount();
        launch.dispose();
    }
});

it('keeps the retained Goose composer available until the Home confirms the Registry Agent is missing', async () => {
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { applyAcknowledgedAcpCatalog, beginAcpCatalogLoad } = await import('@/sync/store/settings/acpCatalogSnapshot');
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Expected the mounted Account');
    beginAcpCatalogLoad(scope);
    const id = 'released-goose-session';
    const { serverId } = scope;
    storage.getState().applySessions([createSessionFixture({
        id, serverId, active: false, metadata: {
            name: 'Retained Goose conversation', machineId: 'goose-machine', host: 'devbox', path: '/repo', homeDir: '/home/user',
            flavor: 'goose', acpTransportV1: { v: 1, provider: 'goose' }, gooseSessionId: '20261229_7',
        } as never,
    })]);
    storage.setState({ isDataReady: true });
    const screen = await renderScreen(<runtime.Wrapper>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionView id={id} routeServerId={serverId}
                routeHydrationState={{ kind: 'available', sessionId: id, serverId }} />
        </DestinationInstanceHost>
    </runtime.Wrapper>);
    try {
        expect(screen.findByTestId('session-composer-input')).not.toBeNull();
        await act(async () => applyAcknowledgedAcpCatalog(scope, { v: 1, definitions: [] }, 1, true));
        expect(screen.getTextContent()).toContain('Retained Goose conversation');
        expect(screen.findByTestId('session-composer-input')).toBeNull();
        expect(screen.findByTestId('missing-registry-agent')).not.toBeNull();
        expect(screen.findByTestId('missing-registry-agent-add')).not.toBeNull();
    } finally {
        await screen.unmount();
    }
});


it.each(['delivery_unknown', 'failed', 'removed', 'account_encryption_changed'] as const)('recovers the prepared Bot’s first message from its own chat (%s)', async outcome => {
    const scope = runtime.accountScope;
    if (!scope) throw new Error('Expected the mounted Account');
    const { serverId, accountId } = scope;
    const draftId = '2f34fec9-9031-4a81-ac40-4f20bc67ee12';
    const address = { kind: 'newSession' as const, draftId };
    const text = 'Find the open review comments.\nPreserve the second line.';
    const otherId = 'different-chat';
    const replace = vi.fn();
    const removes = outcome === 'removed' || outcome === 'account_encryption_changed';
    withdrawalOutcome = outcome === 'account_encryption_changed' ? 'removed' : outcome;
    withdrawalAttempted = false;
    alert.mockClear();
    readPreparedFirst.mockClear();
    withdrawPending.mockClear();
    writeNewSessionDraft({ scope, draftId, patch: { text }, materializationIntent: 'userEdit' });
    captureSessionDraftLaunchCurrentness({ scope, address, userAttemptId: botAttemptId });
    storage.getState().applySessions([
        createSessionFixture({ id: botSessionId, serverId, active: false }),
        createSessionFixture({ id: otherId, serverId, active: false }),
    ]);
    const tree = (id: string) => <runtime.Wrapper>
        <DestinationInstanceHost key={id} tabId={id}
            ref={{ kind: 'session', params: { id, serverId, preparedBotDraftId: draftId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace, back: () => {} }}>
            <SessionView id={id} routeServerId={serverId}
                routeHydrationState={{ kind: 'available', sessionId: id, serverId }} />
        </DestinationInstanceHost>
    </runtime.Wrapper>;
    const screen = await renderScreen(tree(botSessionId));
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('bot-draft-start')).not.toBeNull());
        expect(readPreparedFirst).toHaveBeenCalledWith(firstInputId);

        await screen.update(tree(otherId));
        expect(screen.findByTestId('bot-draft-start')).toBeNull();
        await screen.update(tree(botSessionId));
        await waitForHomeGovernance(() => expect(screen.findByTestId('bot-draft-start')).not.toBeNull());

        if (outcome === 'account_encryption_changed') {
            const socket = homeSockets.get(getActiveServerSnapshot().serverUrl);
            if (!socket) throw new Error('Expected the addressed Home socket');
            await act(async () => deliverServerSocketUpdate(socket, {
                id: 'initial-account-currentness', seq: 10, createdAt: 1,
                body: { t: 'update-account', id: accountId, encryptionCurrentness: createPlainAccountEncryptionCurrentnessFixture() },
            }));
            encryptionChanged = true;
            await act(async () => deliverServerSocketUpdate(socket, {
                id: 'migrated-account-currentness', seq: 11, createdAt: 1,
                body: { t: 'update-account', id: accountId,
                    encryptionCurrentness: createPlainAccountEncryptionCurrentnessFixture({ version: 2, updatedAt: 2 }) },
            }));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
                t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted')));
            expect(replace).not.toHaveBeenCalled();
        }

        await screen.pressByTestIdAsync('bot-draft-start-withdraw');
        await waitForHomeGovernance(() => expect(withdrawPending).toHaveBeenCalledWith('POST'));
        if (removes) {
            await waitForHomeGovernance(() => expect(replace).toHaveBeenCalledWith({
                pathname: '/new', params: { draftId, draftServerId: serverId, draftAccountId: accountId },
            }));
        } else {
            await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledWith(
                t('common.error'), t('session.pendingMessages.errors.updateFailed')));
            if (outcome === 'delivery_unknown') {
                await waitForHomeGovernance(() => expect(screen.findByTestId('bot-draft-start')).toBeNull());
            } else {
                expect(screen.findByTestId('bot-draft-start')).not.toBeNull();
            }
            expect(replace).not.toHaveBeenCalled();
        }
        const retained = getSessionDraftSnapshot(scope, address);
        expect(retained?.localSupplement.launchUserAttemptId).toBe(removes ? undefined : botAttemptId);
        expect(retained && getSessionDraftDocumentFieldValue(retained.document, { kind: 'composer', field: 'text' }))
            .toBe(text);
    } finally {
        await screen.unmount();
        withdrawalOutcome = null;
        encryptionChanged = false;
    }
});
