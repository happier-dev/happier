// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { DEFAULT_AGENT_ID } from '@happier-dev/agents';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import {
    createSessionFixture,
    createMachineFixture,
    pressTestInstanceAsync,
    renderScreen,
    renderHook,
    flushHookEffects,
    standardCleanup,
} from '@/dev/testkit';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { t } from '@/text';
import { storage } from '@/sync/domains/state/storage';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { buildActivityOverviewFromSource } from '@/activity/source/buildActivityOverviewFromSource';
import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import { buildInboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import { clearPendingNavigationState, registerPendingNavigationRuntime } from '@/activity/source/pendingNavigationRuntime';
import { InboxSessionAttentionGroupCard } from './InboxSessionAttentionGroupCard';
import { CollectionSessionRequestPeekBody } from '@/components/ui/lists/collection/CollectionSessionRequestPeekBody';
import { Text } from '@/components/ui/text/Text';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { createSessionViewerFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { InboxWorkItemRow } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { InboxModelProvider, useInboxModel } from '@/hooks/inbox/useInboxModel';
import { ActivityPersonalSessionMembershipProvider } from '@/activity/source/activityPersonalSessionMembership';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import type { Socket } from 'socket.io-client';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const NOW_MS = 1_000_000;
const SESSION_ID = 'global-voice-after-end';
let REQUEST_ID = 'permission-after-end';
let requestIdentity = 0;
const permissionRpc = vi.hoisted(() => vi.fn(async (_request: Readonly<{
    serverUrl: string | undefined; method: string; params: unknown;
}>) => undefined));
const routerPush = vi.hoisted(() => vi.fn());
const resumeRpc = vi.hoisted(() => vi.fn());
const initialState = storage.getState();
let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
let serverIdA: string;
let serverIdB: string;
let retrySessionHttp: ReturnType<typeof createSessionMetadataHttpBoundary> | null = null;
let retrySessionReadCount = 0;
let externalQuestionSession: Session | null = null;
let resumeMachineAvailable = false;
let resumeCatalog: { home: string; record: ReturnType<typeof AcpCatalogRecordV1Schema.parse> } | null = null;
const connectedSockets = new Map<Socket, string | undefined>();
const { socket: { emitWithAck } } = createSocketIoBoundaryStub();

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
        Text: 'Text',
        Pressable: 'Pressable',
        TouchableOpacity: 'TouchableOpacity',
        ActivityIndicator: 'ActivityIndicator',
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        router: {
            push: routerPush,
        },
    }).module;
});
// Account, crypto and Home qualification run in the real RPC wrapper. Only
// Socket.IO's external delivery and acknowledgement are synthetic.
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary((socket, serverUrl) => {
    connectedSockets.set(socket, serverUrl);
    configureConnectedServerSocketBoundary(socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return emitWithAck(event, payload);
        if (!payload || typeof payload !== 'object' || !('method' in payload)
            || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Expected Socket RPC request');
        const method = payload.method;
        if ([RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE]
            .some(allowed => method.endsWith(`:${allowed}`))) return { ok: true, result: await resumeRpc() };
        if (method.endsWith(`:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)) {
            return { ok: false, error: RPC_ERROR_CODES.METHOD_NOT_FOUND, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
        }
        if (![RPC_METHODS.SESSION_PERMISSION_RESPOND, RPC_METHODS.SESSION_USER_ACTION_ANSWER]
            .some(allowed => method.endsWith(`:${allowed}`))) throw new Error('Unexpected request in Inbox fixture');
        await permissionRpc({ serverUrl, method: payload.method, params: payload.params });
        return { ok: true, result: undefined };
    });
});

function createPendingPostEndSession(): Session {
    return createSessionFixture({
        id: SESSION_ID,
        encryptionMode: 'plain',
        serverId: serverIdA,
        seq: 4,
        lastViewedSessionSeq: 4,
        active: true,
        activeAt: NOW_MS - 100,
        updatedAt: NOW_MS - 10,
        presence: 'online',
        pendingPermissionRequestCount: 1,
        pendingRequestObservedAt: NOW_MS - 10,
        metadata: {
            name: 'Global Voice session',
            path: '/Users/tester/project',
            host: 'tester.local',
            homeDir: '/Users/tester',
            flavor: 'codex',
            systemSessionV1: {
                v: 1,
                key: 'voice_conversation',
                hidden: true,
            },
        },
        agentState: {
            controlledByUser: null,
            requests: {
                [REQUEST_ID]: {
                    tool: 'Bash',
                    kind: 'permission',
                    arguments: { command: 'git status' },
                    createdAt: NOW_MS - 10,
                },
            },
            completedRequests: {},
        },
    });
}

function createActivitySource(session: Session): ActivityAttentionSource {
    return {
        isDataReady: true,
        sessionsById: { [session.id]: session },
        sessionListRowsByServerId: {},
        ordinarySessionListMembershipByServerId: {},
        sessionListIndexByServerId: {
            // Hidden system sessions are intentionally absent from the ordinary list.
            [serverIdA]: [],
        },
        concurrentSessionListCacheByServerId: {},
        serverProfilesById: {
            [serverIdA]: {
                id: serverIdA,
                name: 'Server A',
                serverUrl: 'https://a.example.test',
                createdAt: 1,
                updatedAt: 1,
                lastUsedAt: 1,
                source: 'manual',
            },
        },
        activeServer: {
            serverId: serverIdA,
            serverUrl: 'https://a.example.test',
            generation: 1,
        },
    };
}

describe('global Voice post-End permission custody', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        clearPendingNavigationState();
        // An issued answer remains unconfirmed until its real request changes. Each journey owns a new request.
        REQUEST_ID = `permission-after-end-${++requestIdentity}`;
        retrySessionHttp = null;
        retrySessionReadCount = 0;
        externalQuestionSession = null;
        const homeAFeatures = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true } } });
        expect(tryWriteServerEnabledBitInPlace(homeAFeatures, 'sessions.filteredListing', true)).toBe(true);
        resumeMachineAvailable = false;
        resumeCatalog = null;
        connectedSockets.clear();
        const questionMachine = createPlainMachineRowFixture({ id: 'shared-machine', accountId: 'account-a' });
        const sessionHttp = createSessionMetadataHttpBoundary(() => externalQuestionSession
            ? { ...storage.getState().sessions, [externalQuestionSession.id]: externalQuestionSession } : storage.getState().sessions);
        const sessionReads = createSessionReadBatchHttpBoundary(request => {
            if (externalQuestionSession && request.path === `/v2/sessions/${externalQuestionSession.id}`) {
                // A full external snapshot carries the same current personal projection as its list header.
                return Response.json({ session: { ...createPlainSessionByIdResponseFixture(externalQuestionSession).session,
                    ownerAccountId: request.accountId, viewer: externalQuestionSession.viewer } });
            }
            if (externalQuestionSession && request.path === `/v1/sessions/${externalQuestionSession.id}/messages`) {
                return Response.json({ messages: [], hasMore: false, nextAfterSeq: null });
            }
            // Writes reach the boundary too: the Session's display maintenance PATCHes the path it just read.
            const retryResponse = retrySessionHttp?.handle(request.url, { method: request.method,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
            if (retryResponse) {
                if (request.method === 'GET' && request.path === `/v2/sessions/${SESSION_ID}`) retrySessionReadCount++;
                return retryResponse;
            }
            return sessionHttp.handle(request.url) ?? undefined;
        });
        home = await serveSessionActionHome({
            homes: [
                { key: 'b', serverUrl: 'https://b.example.test', accountId: 'account-b', currentAccount: true },
                { key: 'a', serverUrl: 'https://a.example.test', accountId: 'account-a', currentAccount: true },
            ],
            route: request => {
                if (resumeCatalog?.home === request.home && request.path === ACP_CATALOG_ROWS_ROUTE_V1) {
                    return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: resumeCatalog.record } });
                }
                if (resumeMachineAvailable || request.home === 'a') {
                    const row = request.home === 'a' ? questionMachine
                        : createPlainMachineRowFixture({ id: 'shared-machine', accountId: 'account-b' });
                    if (request.path === '/v1/machines/shared-machine') return Response.json({ machine: row });
                    if (request.path === '/v1/machines') return Response.json([row]);
                    if (request.path === '/v1/machines/read-batch') {
                        return createMachineReadBatchResponseFixture(request.body, id => id === 'shared-machine' ? row : null);
                    }
                }
                if (request.home === 'a' && ['/v1/features', '/v1/features/authenticated'].includes(request.path)) {
                    return Response.json(homeAFeatures);
                }
                if (request.home === 'a' && externalQuestionSession && request.path === '/v2/sessions/query') {
                    // The Home publishes current pending counts with the list. Only the exact read carries the Agent document.
                    const header = createSessionFixture({ ...externalQuestionSession, agentState: null });
                    return Response.json(createSessionListSourceFixture({ sessions: [{ ...createPlainSessionByIdResponseFixture(header).session,
                        ownerAccountId: 'account-a', viewer: header.viewer }], hasNext: false, nextCursor: null,
                        attentionHasNext: false, attentionNextCursor: null }));
                }
                return sessionReads.handle(request);
            },
        });
        serverIdA = home.homes.a!.id;
        serverIdB = home.homes.b!.id;
        const machineA = createMachineFixture({ id: 'shared-machine', metadata: {
            ...createMachineFixture().metadata!, displayName: 'Home A machine',
        } });
        const machineB = createMachineFixture({ ...machineA, metadata: {
            ...machineA.metadata!, displayName: 'Home B machine',
        } });
        storage.setState({
            sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
            sessionListIndexByServerId: { [serverIdA]: [] }, concurrentSessionListCacheByServerId: {},
            machines: { [machineA.id]: machineA },
            machineListByServerId: { [serverIdA]: [machineA], [serverIdB]: [machineB] },
        });
        permissionRpc.mockResolvedValue(undefined);
        resumeRpc.mockResolvedValue({ type: 'success', sessionId: SESSION_ID });
        routerPush.mockResolvedValue(undefined);
    });
    afterEach(standardCleanup);
    afterEach(async () => {
        await home.dispose();
        act(() => storage.setState(initialState));
    });

    it('retries a mounted Session hydration through the same exact Home reader without remounting', async () => {
        const session = createPendingPostEndSession();
        storage.getState().applySessions([session]);
        const fresh = createSessionFixture({ ...session, metadata: { ...session.metadata!, name: 'Refreshed request session' },
            metadataVersion: session.metadataVersion + 1 });
        const marker = {};
        const hook = await renderHook(() => {
            const stable = React.useRef(marker);
            return { stable: stable.current, hydration: useHydrateSession(session.id, 'request.peek.retry', {
                serverId: serverIdA, hydrateMessages: false,
            }) };
        });
        expect(hook.getCurrent().hydration.kind).toBe('available');
        expect(retrySessionReadCount).toBe(0);
        expect(storage.getState().sessions[session.id]?.metadata?.name).toBe('Global Voice session');
        retrySessionHttp = createSessionMetadataHttpBoundary(() => ({ [session.id]: fresh }));
        await act(async () => { hook.getCurrent().hydration.retry(); });
        await vi.waitFor(() => expect(storage.getState().sessions[session.id]?.metadata?.name).toBe('Refreshed request session'));
        expect(retrySessionReadCount).toBe(1);
        expect(home.httpRequests.filter(request => request.path === '/v2/sessions/read-batch')).toHaveLength(1);
        // The fixture's stored display is stale, so this one full read repairs it once through the owner's tuple CAS.
        await vi.waitFor(() => expect(retrySessionHttp!.writes).toEqual([session.id]));
        // A second full read finds the repaired display current: the read does not write again.
        await act(async () => { hook.getCurrent().hydration.retry(); });
        await vi.waitFor(() => expect(retrySessionReadCount).toBe(2));
        await flushHookEffects({ cycles: 20, turns: 4 });
        expect(retrySessionHttp!.writes).toEqual([session.id]);
        expect(hook.getCurrent().stable).toBe(marker);
        expect(hook.getCurrent().hydration.kind).toBe('available');
    });

    it('answers an opened collection permission with its exact turn and withdraws a replaced request', async () => {
        const base = createPendingPostEndSession();
        const turnId = '55555555-5555-4555-8555-555555555555';
        const request = { tool: 'Bash', kind: 'permission' as const, arguments: { command: 'git status' },
            createdAt: NOW_MS - 10, turnId };
        const session = createSessionFixture({ ...base, agentState: { controlledByUser: null,
            requests: { [REQUEST_ID]: request }, completedRequests: {} } });
        storage.getState().applySessions([session]);
        storage.setState({ sessionListRowsByServerId: { [serverIdA]: { [session.id]: buildSessionListRenderableFromSession(session) } } });
        const body = (open: boolean) => <CollectionSessionRequestPeekBody request={{ kind: 'permission',
            serverId: serverIdA, sessionId: SESSION_ID, requestId: REQUEST_ID, turnId }} open={open}
            renderState={state => <Text testID={`collection-request.${state.kind}`}>{state.kind}</Text>} />;
        const screen = await renderScreen(body(false));
        expect(screen.findByTestId('permission-footer.allow')).toBeNull();
        await screen.update(body(true));
        await vi.waitFor(() => expect(screen.findByTestId('permission-footer.allow')).not.toBeNull());
        expect(permissionRpc).not.toHaveBeenCalled();
        expect(storage.getState().sessions[SESSION_ID]?.lastViewedSessionSeq).toBe(4);
        await screen.pressByTestIdAsync('permission-footer.allow');
        expect(permissionRpc).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: 'https://a.example.test',
            params: expect.objectContaining({ id: REQUEST_ID, turnId, approved: true }) }));
        await act(async () => storage.getState().applySessions([createSessionFixture({ ...session, agentState: {
            controlledByUser: null, requests: { [REQUEST_ID]: { ...request, turnId: '66666666-6666-4666-8666-666666666666' } },
            completedRequests: {},
        } })]));
        expect(screen.findByTestId('collection-request.replaced')).not.toBeNull();
        expect(screen.findByTestId('permission-footer.allow')).toBeNull();
        expect(permissionRpc).toHaveBeenCalledTimes(1);
        await act(async () => storage.getState().applySessions([createSessionFixture({ ...session, access: {
            ...session.access!, capabilities: { ...session.access!.capabilities, readTranscript: false },
        } })]));
        expect(screen.findByTestId('collection-request.unavailable')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('git status');
    });

    it('answers every required field of a collection question through the existing question owner', async () => {
        // The card loads its form on demand. Compiling that module cold is the runner's time, not a wait of the card.
        await import('@/components/tools/shell/views/ToolInlineBody');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const base = createPendingPostEndSession();
        const session = createSessionFixture({ ...base, metadata: { ...base.metadata!, machineId: 'shared-machine' },
            agentState: { controlledByUser: null, requests: {
            [REQUEST_ID]: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: NOW_MS - 10,
                arguments: { questions: [
                    { question: 'Pick one', header: 'Choice', options: [{ label: 'A', description: 'First choice' }], multiSelect: false },
                    { id: 'details', question: 'Explain your choice', selection: 'text', required: true },
                ] } },
        }, completedRequests: {} }, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1 });
        storage.getState().applySessions([session]);
        storage.setState({ sessionListRowsByServerId: { [serverIdA]: { [session.id]: buildSessionListRenderableFromSession(session) } } });
        const screen = await renderScreen(<AppPaneProvider><CollectionSessionRequestPeekBody open request={{ kind: 'question',
            serverId: serverIdA, sessionId: session.id, requestId: REQUEST_ID }} renderState={() => null} /></AppPaneProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('ask-user-question.option:0:0')).not.toBeNull());
        expect(permissionRpc).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('ask-user-question.option:0:0');
        expect(screen.findHostByTestId('ask-user-question.submit')?.props.accessibilityState?.disabled).toBe(true);
        await act(async () => { screen.changeTextByTestId('ask-user-question.freeform:1', 'Ready now'); });
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await waitForHomeGovernance(() => expect(permissionRpc).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: 'https://a.example.test',
            params: expect.objectContaining({ id: REQUEST_ID, answers: { 'Pick one': ['A'], details: ['Ready now'] } }) })));
        expect(routerPush).not.toHaveBeenCalled();
    });

    it('shows and settles only the question available to the Task requester', async () => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { createPluginSurfaceSessionHandlers } = await import('@/components/plugins/surfaces/pluginSurfaceSessionState');
        const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const account = await captureLazyActionAccountContext(serverIdA);
        expect(account.accountLifetime.scope.accountId).toBe('account-a');
        const installed = await captureLazyActionAccountContext(serverIdB);
        expect(installed.accountLifetime.scope.accountId).toBe('account-b');

        const questionNow = Date.now();
        const request = { tool: 'AskUserQuestion', kind: 'user_action' as const, createdAt: questionNow - 10,
            arguments: { questions: [{ question: 'Choose a destination', options: [{ label: 'Paris' }] }] } };
        const base = createPendingPostEndSession();
        const session = createSessionFixture({ ...base,
            metadata: { name: 'Task worker', path: '/work/task', host: 'worker', machineId: 'shared-machine' },
            activeAt: questionNow - 100, updatedAt: questionNow - 10, pendingRequestObservedAt: questionNow - 10,
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1,
            agentState: { requests: { [REQUEST_ID]: request }, completedRequests: {} },
        });
        const denied = createSessionFixture({ ...session, id: 'hidden-question',
            access: createSessionAccessFixture('view', { readTranscript: false }), agentState: {
                requests: { [REQUEST_ID]: { ...request, arguments: { questions: [{ question: 'Private destination' }] } } },
                completedRequests: {},
            },
        });
        function publish(next: Session) {
            storage.getState().applySessions([next]);
        }
        publish(denied);
        externalQuestionSession = session;
        storage.setState({ sessionListRowsByServerId: {
            [serverIdA]: { [session.id]: buildSessionListRenderableFromSession(session) },
        } });
        expect(storage.getState().sessions[session.id]).toBeUndefined();
        const host = createPluginUiPrivatePresentationHost(undefined, { automations: {
            accountLifetime: account.accountLifetime, target: { kind: 'app' }, isCurrent: account.accountLifetime.isCurrent,
        } });
        type Candidate = { sessionId: string; requestId: string; detail: React.ReactNode };
        const renderQuestion = (host as typeof host & {
            renderSessionQuestion?: (input: { candidates: readonly Candidate[] }) => React.ReactNode;
        }).renderSessionQuestion;
        const deniedCandidate = { sessionId: denied.id, requestId: REQUEST_ID, detail: <Text>9 tasks wait</Text> };
        const visibleCandidate = { sessionId: session.id, requestId: REQUEST_ID, detail: <Text>2 tasks wait</Text> };
        const view = (candidates: readonly Candidate[]) =>
            <AppPaneProvider>{renderQuestion?.({ candidates })}</AppPaneProvider>;
        const screen = await renderScreen(view([deniedCandidate, visibleCandidate]));
        expect(screen.getTextContent()).toBe('');
        const linkedSession = createPluginSurfaceSessionHandlers({
            accountScope: account.accountLifetime.scope, accountLifetime: account.accountLifetime,
            isCurrent: account.accountLifetime.isCurrent, deliver() {},
        });
        try {
            await act(async () => {
                expect(await linkedSession.readSession(session.id, { includeActivity: false })).toMatchObject({
                    taskClaimFacts: { questionPending: true },
                });
            });
        } finally { linkedSession.dispose(); }
        await vi.waitFor(() => expect(screen.findByTestId('ask-user-question.option:0:0')).not.toBeNull());
        expect(screen.getTextContent()).toContain('2 tasks wait');
        expect(screen.getTextContent()).not.toContain('9 tasks wait');
        expect(screen.getTextContent()).not.toContain('Private destination');

        await act(async () => publish(createSessionFixture({ ...session, access: createSessionAccessFixture('view') })));
        expect(screen.getTextContent()).toContain('Choose a destination');
        expect(screen.findByTestId('ask-user-question.submit')).toBeNull();

        await act(async () => publish(session));
        await screen.pressByTestIdAsync('ask-user-question.option:0:0');
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await waitForHomeGovernance(() => expect(permissionRpc).toHaveBeenCalledWith(expect.objectContaining({
            serverUrl: 'https://a.example.test', method: `${session.id}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`,
            params: expect.objectContaining({ id: REQUEST_ID, answers: { 'Choose a destination': ['Paris'] } }),
        })));
        const settle = (next: Session, id: string) => createSessionFixture({ ...next,
            seq: next.seq + 1, agentStateVersion: next.agentStateVersion + 1, pendingUserActionRequestCount: 0,
            agentState: { requests: {}, completedRequests: { [id]: { ...request, status: 'approved', completedAt: Date.now() } } },
        });
        const answered = settle(session, REQUEST_ID);
        await act(async () => publish(answered));
        expect(screen.findByTestId('user-action-prompt-card')).toBeNull();
        expect(screen.getTextContent()).toBe('');

        const externalId = 'external-finish';
        const external = createSessionFixture({ ...session, seq: answered.seq + 1, agentStateVersion: answered.agentStateVersion + 1,
            agentState: { requests: { [externalId]: request }, completedRequests: {} },
        });
        await act(async () => publish(external));
        await screen.update(view([deniedCandidate, { ...visibleCandidate, requestId: externalId }]));
        await vi.waitFor(() => expect(screen.findByTestId('user-action-prompt-card')).not.toBeNull());
        await act(async () => publish(settle(external, externalId)));
        expect(screen.getTextContent()).toBe('');
        await screen.unmount();
        const reopened = await renderScreen(view([deniedCandidate, { ...visibleCandidate, requestId: externalId }]));
        expect(reopened.findByTestId('user-action-prompt-card')).toBeNull();
        expect(reopened.getTextContent()).toBe('');
    });

    async function renderTaskQuestion(sessionIds: readonly string[], detail?: (sessionId: string) => React.ReactNode) {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
        const { PluginUiPresentationHostProviderInternal } = await import('../../../../../../packages/plugin-ui/src/presentationHost/context');
        const { SessionQuestion } = await import('@happier-dev/plugin-ui/components');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { accountLifetime } = await captureLazyActionAccountContext(serverIdA);
        const host = createPluginUiPrivatePresentationHost(undefined, { automations: {
            accountLifetime, target: { kind: 'app' }, isCurrent: accountLifetime.isCurrent,
        } });
        return renderScreen(<AppPaneProvider>
            <PluginUiPresentationHostProviderInternal host={host}>
                <SessionQuestion candidates={sessionIds.map(sessionId => ({ sessionId, detail: detail?.(sessionId) }))} />
            </PluginUiPresentationHostProviderInternal>
        </AppPaneProvider>);
    }

    function createTaskQuestionSession(id: string, requestId: string): Session {
        const now = Date.now();
        return createSessionFixture({ ...createPendingPostEndSession(), id,
            metadata: { name: 'Task worker', path: '/work/task', host: 'worker', machineId: 'shared-machine' },
            activeAt: now - 100, updatedAt: now - 10, pendingRequestObservedAt: now - 10,
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1,
            agentState: { requests: { [requestId]: {
                tool: 'AskUserQuestion', kind: 'user_action', createdAt: now - 10,
                arguments: { questions: [{ question: 'Choose a destination', options: [{ label: 'Paris' }] }] },
            } }, completedRequests: {} },
        });
    }

    it('mounts one transcript provider for the pending winner among 250 linked Sessions', async () => {
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const winner = createTaskQuestionSession('winning-task-session', REQUEST_ID);
        const other = createTaskQuestionSession('later-task-session', REQUEST_ID);
        const pendingPermission = createPendingPostEndSession();
        const sessions = [
            ...Array.from({ length: 248 }, (_, index) => createSessionFixture({
                ...pendingPermission, metadata: winner.metadata, id: `task-session-${index}`,
            })),
            winner, other,
        ];
        storage.getState().applySessions(sessions);
        const screen = await renderTaskQuestion(sessions.map(session => session.id));
        await vi.waitFor(() => expect(screen.findByTestId('ask-user-question.option:0:0')).not.toBeNull());
        expect(screen.findAllByType(AppSessionTranscriptSourceProvider).map(node => node.props.sessionId))
            .toEqual([winner.id]);
    });

    it('skips an inactive Task Session with a retained question and only draws detail beside the active question', async () => {
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const inactive = createSessionFixture({ ...createTaskQuestionSession('inactive-task-session', REQUEST_ID), active: false, presence: 0 });
        const active = createTaskQuestionSession('active-task-session', REQUEST_ID);
        storage.getState().applySessions([inactive, active]);
        const detail = (sessionId: string) => <Text>{`Tasks wait on ${sessionId}`}</Text>;

        const screen = await renderTaskQuestion([inactive.id, active.id], detail);
        await vi.waitFor(() => expect(screen.findAllByType(AppSessionTranscriptSourceProvider)).toHaveLength(1));
        expect(screen.findAllByType(AppSessionTranscriptSourceProvider)[0]?.props.sessionId).toBe(active.id);
        expect(screen.findByTestId('ask-user-question.option:0:0')).not.toBeNull();
        expect(screen.getTextContent()).toContain(`Tasks wait on ${active.id}`);
        expect(screen.getTextContent()).not.toContain(`Tasks wait on ${inactive.id}`);
        await screen.unmount();

        const inactiveOnly = await renderTaskQuestion([inactive.id], detail);
        expect(inactiveOnly.getTextContent()).toBe('');
        expect(inactiveOnly.findAllByType(AppSessionTranscriptSourceProvider)).toHaveLength(0);
    });

    it('answers an attached background Run question with its Session request identity', async () => {
        const { buildRunScopedExecutionPermissionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
        const requestId = buildRunScopedExecutionPermissionRequestId({
            runId: 'attached-run', controllerOccurrenceId: 'controller-occurrence', providerRequestId: 'provider-question',
        });
        const session = createTaskQuestionSession('attached-run-task-session', requestId);
        storage.getState().applySessions([session]);
        const screen = await renderTaskQuestion([session.id]);
        await vi.waitFor(() => expect(screen.findByTestId('ask-user-question.option:0:0')).not.toBeNull());
        await screen.pressByTestIdAsync('ask-user-question.option:0:0');
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await waitForHomeGovernance(() => expect(permissionRpc).toHaveBeenCalledWith(expect.objectContaining({
            serverUrl: 'https://a.example.test', method: `${session.id}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`,
            params: expect.objectContaining({ id: requestId, requestCreatedAt: session.agentState?.requests?.[requestId]?.createdAt,
                answers: { 'Choose a destination': ['Paris'] } }),
        })));
    });

    it('hydrates and answers the original person question from a list-only row through the Inbox owner', async () => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const base = createPendingPostEndSession();
        const questionNow = Date.now();
        const request = { tool: 'AskUserQuestion', kind: 'user_action' as const, createdAt: questionNow - 10,
            questionV1: { mode: 'wait' as const, type: 'decision' as const, lasting: false }, currentHandler: { kind: 'person' as const },
            arguments: { questions: [{ question: 'Pick a region', options: [{ label: 'Europe', description: 'Primary region' }] }] } };
        const session = createSessionFixture({ ...base, metadata: { name: 'Payments worker', path: '/work/payments', host: 'worker', machineId: 'shared-machine' },
            activeAt: questionNow - 100, updatedAt: questionNow - 10, pendingRequestObservedAt: questionNow - 10,
            agentStateVersion: 16, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1,
            agentState: { requests: { [REQUEST_ID]: request }, completedRequests: {} },
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' } }) });
        externalQuestionSession = session;
        const features = await getServerFeaturesSnapshot({ serverId: serverIdA, force: true });
        const featureRequests = home.httpRequests.filter(entry => entry.path === '/v1/features' || entry.path === '/v1/features/authenticated');
        expect(features.status, JSON.stringify({ outcome: features.status === 'ready' ? features.status : features,
            requests: featureRequests.map(({ home, path }) => ({ home, path })) })).toBe('ready');
        expect(storage.getState().sessions[session.id]).toBeUndefined();
        expect(storage.getState().sessionListRowsByServerId[serverIdA]?.[session.id]).toBeUndefined();
        let needsYou = 0;
        let promptObservation: unknown = null;
        function InboxRow() {
            const model = useInboxModel();
            needsYou = model.items.filter(item => item.focus.id === session.id && item.view === 'needs_you').length;
            const items = model.workGroups.flatMap(group => group.items).filter(item => item.kind === 'session' && item.entry.candidate.sessionId === session.id);
            promptObservation = items.map(item => {
                if (item.kind !== 'session') throw new Error('Inbox fixture expected its Session item');
                const { candidate, pendingUserActions, requestDetails } = item.entry;
                return { originalHome: candidate.serverId === serverIdA, reasons: candidate.personalAttention.reasons,
                    listedActive: candidate.session.active, snapshotActive: candidate.presentationSource?.baseSession?.active,
                    requestReadable: requestDetails?.userActions.some(action => action.id === REQUEST_ID),
                    requestAnswerable: pendingUserActions.some(action => action.id === REQUEST_ID) };
            });
            return <>{items.map(item => <InboxWorkItemRow key={item.key} item={item} spansHomes={false} workflowServerId={serverIdA}
                identityDisplay="none" presentation="screen" navigate={routerPush} settle={async () => {}} setReminder={async () => {}} />)}</>;
        }
        const screen = await renderScreen(<AppPaneProvider><ActivityPersonalSessionMembershipProvider enabled>
            <InboxModelProvider><InboxRow /></InboxModelProvider></ActivityPersonalSessionMembershipProvider></AppPaneProvider>);
        await waitForHomeGovernance(() => {
            expect(home.httpRequests.some(entry => entry.home === 'a' && entry.path === '/v2/sessions/query')).toBe(true);
            expect(storage.getState().sessionListRowsByServerId[serverIdA]?.[session.id]?.hasPendingUserActionRequests).toBe(true);
            expect(needsYou).toBe(1);
        });
        const readsQuestionSnapshot = (entry: (typeof home.httpRequests)[number]) => {
            if (entry.home !== 'a' || entry.accountId !== 'account-a' || entry.path !== '/v2/sessions/read-batch') return false;
            const batch = SessionReadBatchRequestV1Schema.parse(entry.body);
            return batch.includeSnapshot && batch.sessionIds.includes(session.id);
        };
        await waitForHomeGovernance(() => {
            const listIndex = home.httpRequests.findIndex(entry => entry.home === 'a' && entry.path === '/v2/sessions/query');
            const readIndex = home.httpRequests.findIndex(readsQuestionSnapshot);
            expect(readIndex, 'The question snapshot follows the listed Session on its own Home').toBeGreaterThan(listIndex);
        });
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('ask-user-question.submit'), JSON.stringify({ projection: promptObservation,
                mountedPrompt: screen.findByTestId('user-action-prompt-card') !== null,
                mountedOption: screen.findByTestId('ask-user-question.option:0:0') !== null,
                text: screen.getTextContent(),
            })).not.toBeNull();
        });
        // The form consumes the Inbox's exact snapshot while the Session still has only a shared list row.
        expect(storage.getState().sessions[session.id]?.agentState?.requests?.[REQUEST_ID]).toBeUndefined();
        expect(permissionRpc).not.toHaveBeenCalled();
        const sessionReads = () => home.httpRequests.filter(readsQuestionSnapshot).length;
        const acquiredReads = sessionReads();
        await act(async () => {
            // Even rebuilt arrays from unrelated Account arrivals must not reacquire a held request.
            for (let index = 0; index < 100; index++) storage.setState({ friends: {} });
        });
        expect(sessionReads()).toBe(acquiredReads);
        await screen.pressByTestIdAsync('ask-user-question.option:0:0');
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await waitForHomeGovernance(() => expect(permissionRpc).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: 'https://a.example.test',
            method: `${session.id}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`,
            params: expect.objectContaining({ id: REQUEST_ID, requestCreatedAt: request.createdAt, answers: { 'Pick a region': ['Europe'] } }) })));
        const answeredAt = Date.now();
        const answered = createSessionFixture({ ...session, updatedAt: answeredAt, seq: session.seq + 1,
            agentStateVersion: session.agentStateVersion + 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: answeredAt,
            agentState: { requests: {}, completedRequests: { [REQUEST_ID]: { ...request, status: 'approved', completedAt: answeredAt } } },
            viewer: createSessionViewerFixture({ relevance: session.viewer!.relevance }) });
        externalQuestionSession = answered;
        const update = UpdateContainerSchema.parse({ id: 'original-question-answered', seq: answered.seq, createdAt: answeredAt, body: {
            t: 'update-session', id: session.id, agentState: { version: answered.agentStateVersion, value: JSON.stringify(answered.agentState) },
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0, pendingRequestObservedAt: answeredAt, viewer: answered.viewer,
        } });
        const syncSocket = [...connectedSockets].find(([socket, url]) => url === home.homes.a?.serverUrl && socket.connected
            && typeof socket.auth === 'object' && socket.auth.clientType === 'user-scoped' && socket.auth.clientPurpose === 'sync')?.[0];
        const receiveUpdate = syncSocket?.listenersAny() ?? [];
        expect(receiveUpdate.length, 'Home A must have an active Sync receive path').toBeGreaterThan(0);
        await act(async () => {
            for (const receive of receiveUpdate) receive('update', update);
        });
        await waitForHomeGovernance(() => {
            expect(storage.getState().sessionListRowsByServerId[serverIdA]?.[session.id]?.hasPendingUserActionRequests).toBe(false);
            expect(needsYou).toBe(0);
            expect(screen.findByTestId('ask-user-question.submit')).toBeNull();
        });
        expect(routerPush).not.toHaveBeenCalled();
    });

    it('shows a stopped pending-approval row with a resume action instead of an empty group', async () => {
        const session = { ...createPendingPostEndSession(), active: false, presence: 0 };
        externalQuestionSession = session;
        const screen = await renderScreen(
            <InboxSessionAttentionGroupCard
                identityDisplay="none"
                connected={false}
                session={session}
                serverId={serverIdA}
                permissionRequests={[{
                    id: REQUEST_ID,
                    tool: 'Bash',
                    kind: 'permission',
                    arguments: { command: 'git status' },
                    createdAt: NOW_MS - 10,
                }]}
                userActionRequests={[]}
            />,
        );
        expect(screen.findByTestId(`inbox.session_attention.${SESSION_ID}`)).not.toBeNull();
        expect(screen.findByTestId('inbox.session_attention.stopped')).not.toBeNull();
        expect(screen.findByTestId('inbox.session_attention.resume')).not.toBeNull();
        await screen.pressByTestIdAsync('inbox.session_attention.resume');
        expect(screen.findByTestId('inbox.session_attention.resume_error')).not.toBeNull();
    });

    it.each([true, false])('uses the Session Home catalog to resume a stopped Custom ACP Session (%s)', async (supportsLoadSession) => {
        const backendId = 'inbox-acp';
        const selection = supportsLoadSession ? { home: 'b', serverId: serverIdB, accountId: 'account-b' }
            : { home: 'a', serverId: serverIdA, accountId: 'account-a' };
        resumeCatalog = { home: selection.home, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
            id: backendId, name: backendId, title: 'Inbox ACP', createdAt: 1, updatedAt: 1,
            launch: { kind: 'command', command: 'acp-stub', args: [] }, capabilities: { supportsLoadSession },
        }] }) };
        const session = createSessionFixture({ ...createPendingPostEndSession(), active: false, presence: 0, serverId: selection.serverId,
            metadata: { ...createPendingPostEndSession().metadata!, machineId: 'shared-machine',
                acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId, title: 'Inbox ACP' } } });
        await publishMachineInventoryForTest(selection, [
            createHydratedPlainMachineFixture({ id: 'shared-machine', accountId: selection.accountId, machine: { activeAt: Date.now() } }),
        ]);
        externalQuestionSession = session;
        resumeMachineAvailable = true;
        const screen = await renderScreen(<InboxSessionAttentionGroupCard identityDisplay="none" connected={false}
            session={session} serverId={selection.serverId} permissionRequests={[{ id: REQUEST_ID, tool: 'Bash',
                kind: 'permission', arguments: {}, createdAt: NOW_MS - 10 }]} userActionRequests={[]} />);
        try {
            await screen.pressByTestIdAsync('inbox.session_attention.resume');
            if (supportsLoadSession) {
                await vi.waitFor(() => expect(resumeRpc, JSON.stringify({
                    message: screen.findByTestId('inbox.session_attention.resume_error')?.props.children,
                    http: home.httpRequests.map(({ home, path }) => [home, path]),
                })).toHaveBeenCalledOnce());
                expect(routerPush).toHaveBeenCalledWith(`/session/${SESSION_ID}?serverId=${selection.serverId}`);
            } else {
                await vi.waitFor(() => expect(screen.findByTestId('inbox.session_attention.resume_error')?.props.children)
                    .toBe(t('errors.actionTargetUnavailable')));
                expect(resumeRpc).not.toHaveBeenCalled();
                expect(routerPush).not.toHaveBeenCalled();
            }
            expect(home.httpRequests.some(request => request.home === selection.home && request.path === ACP_CATALOG_ROWS_ROUTE_V1)).toBe(true);
        } finally {
            await screen.unmount();
        }
    });

    it('shows the stopped Resume refusal through the shared failure presenter', async () => {
        const session = createSessionFixture({ ...createPendingPostEndSession(), active: false, presence: 0,
            metadata: { ...createPendingPostEndSession().metadata!, machineId: 'shared-machine',
                runtimeDescriptorV1: { v: 1, agentId: DEFAULT_AGENT_ID, agent: {} } } });
        await publishMachineInventoryForTest({ serverId: serverIdA, accountId: 'account-a' }, [
            createHydratedPlainMachineFixture({ id: 'shared-machine', accountId: 'account-a', machine: { activeAt: Date.now() } }),
        ]);
        storage.getState().applySessions([session]);
        resumeMachineAvailable = true;
        const { readMachineControlTargetForSession } = await import('@/sync/ops/sessionMachineTarget');
        expect(readMachineControlTargetForSession({ serverId: serverIdA, sessionId: session.id }))
            .toMatchObject({ machineId: 'shared-machine' });
        resumeRpc.mockResolvedValueOnce({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Plugin disabled',
            errorDetail: { kind: 'launch_error', code: 'plugin_disabled', message: 'Plugin disabled' } });
        const screen = await renderScreen(<InboxSessionAttentionGroupCard identityDisplay="none" connected={false}
            session={session} serverId={serverIdA} permissionRequests={[{ id: REQUEST_ID, tool: 'Bash',
                kind: 'permission', arguments: {}, createdAt: NOW_MS - 10 }]} userActionRequests={[]} />);
        await screen.pressByTestIdAsync('inbox.session_attention.resume');
        await vi.waitFor(() => expect(resumeRpc, JSON.stringify({
            http: home.httpRequests.map(request => request.path),
            rpc: [...connectedSockets.keys()].flatMap(socket => vi.mocked(socket.emitWithAck).mock.calls),
        })).toHaveBeenCalled());
        await vi.waitFor(() => expect(screen.findByTestId('inbox.session_attention.resume_error')?.props.children)
            .toContain(t('session.startFailure.cause.plugin_disabled')));
        expect(routerPush).not.toHaveBeenCalled();
    });

    it('draws Resume through the canonical operation control with a keyboard-only focus ring', async () => {
        const { createThemeFixture } = await import('@/dev/testkit/fixtures/themeFixtures');
        const focusColor = createThemeFixture().colors.border.focus;
        const session = { ...createPendingPostEndSession(), active: false, presence: 0 };
        const screen = await renderScreen(
            <InboxSessionAttentionGroupCard
                identityDisplay="none"
                connected={false}
                session={session}
                serverId={serverIdA}
                permissionRequests={[{
                    id: REQUEST_ID,
                    tool: 'Bash',
                    kind: 'permission',
                    arguments: { command: 'git status' },
                    createdAt: NOW_MS - 10,
                }]}
                userActionRequests={[]}
            />,
        );
        const resume = () => screen.findByTestId('inbox.session_attention.resume')!;
        const flatten = (style: unknown): Record<string, unknown> => (Array.isArray(style)
            ? style.reduce((acc: Record<string, unknown>, next) => ({ ...acc, ...flatten(next) }), {})
            : ((style as Record<string, unknown> | null | undefined) ?? {}));
        // The pill's painted ring: the shared outline, held off the pill so the page shows through.
        const pillRing = () => {
            const frames = resume().findAll((node) => String(node.type) === 'Animated.View');
            expect(frames).toHaveLength(1);
            const style = flatten(frames[0]!.props.style);
            return style.outlineStyle === 'solid' ? { color: style.outlineColor, gap: style.outlineOffset } : null;
        };
        // The browser's `:focus-visible` verdict: a click leaves focus that does not match it, Tab does.
        const focusedElement = (focusVisible: boolean) => ({
            matches: (selector: string) => selector === ':focus-visible' && focusVisible,
        });

        expect(resume().props.accessibilityLabel).toBe(t('session.pendingActivation.actions.resume'));
        expect(resume().props.accessibilityState).toMatchObject({ busy: false, disabled: false });
        expect(pillRing()).toBeNull();

        await act(async () => {
            resume().props.onFocus?.({ target: focusedElement(false) });
        });
        expect(pillRing()).toBeNull();

        await act(async () => {
            // The ring answers only to keyboard use: the document records Tab before the focus lands.
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            resume().props.onBlur?.({});
            resume().props.onFocus?.({ target: focusedElement(true) });
        });
        expect(pillRing()).toEqual({ color: focusColor, gap: 2 });
    });

    it.each([
        {
            decision: 'approve',
            actionTestId: 'permission-footer.allow',
            approved: true,
            rpcDecision: 'approved',
        },
        {
            decision: 'deny',
            actionTestId: 'permission-footer.deny',
            approved: false,
            rpcDecision: 'denied',
        },
    ] as const)(
        'keeps the post-End hidden-session permission actionable for $decision',
        async ({ actionTestId, approved, rpcDecision }) => {
            const session = createPendingPostEndSession();
            storage.getState().applySessions([session]);
            // A newer list sequence may carry an older attachment clock than the held request.
            const row = buildSessionListRenderableFromSession({ ...session, seq: session.seq + 1,
                active: false, activeAt: session.activeAt - 1, updatedAt: session.updatedAt - 1 });
            const activity = buildActivityOverviewFromSource({
                source: { ...createActivitySource(session),
                    sessionListRowsByServerId: { [serverIdA]: { [session.id]: row } } },
                nowMs: NOW_MS,
                directActionsEnabled: true,
            });
            const inbox = buildInboxSessionPresentation({ overview: activity });

            expect(activity.candidates).toEqual([
                expect.objectContaining({
                    sessionId: SESSION_ID,
                    route: `/session/${SESSION_ID}?serverId=${serverIdA}`,
                }),
            ]);
            expect(inbox.sessionsNeedingAttention).toHaveLength(1);

            const attention = inbox.sessionsNeedingAttention[0]!;
            const screen = await renderScreen(
                <InboxSessionAttentionGroupCard
                    identityDisplay="none"
                    connected={false}
                    session={attention.candidate.session}
                    presentationSource={attention.candidate.presentationSource}
                    serverId={attention.candidate.address?.serverId ?? null}
                    permissionRequests={attention.pendingPermissions}
                    userActionRequests={attention.pendingUserActions}
                />,
            );

            await pressTestInstanceAsync(
                screen.find((node) => node.props.accessibilityLabel === t('inbox.openSession', { session: 'Global Voice session' })),
                'post-End hidden Voice session open action',
            );

            expect(routerPush).toHaveBeenCalledTimes(1);
            expect(routerPush).toHaveBeenCalledWith(
                `/session/${SESSION_ID}?serverId=${serverIdA}`,
            );

            // Inbox → Needs you moves on to its next item after the answer.
            const next = vi.fn(async () => ({ status: 'opened' as const }));
            const unregister = registerPendingNavigationRuntime(next);
            try {
                await screen.pressByTestIdAsync(actionTestId);
                await vi.waitFor(() => expect(next).toHaveBeenCalledExactlyOnceWith({
                    excluding: null,
                    excludingAnsweredRequests: {
                        address: { serverId: serverIdA, sessionId: SESSION_ID },
                        occurrences: [expect.objectContaining({ serverId: serverIdA, sessionId: SESSION_ID, requestId: REQUEST_ID })],
                    },
                    afterAnswer: true,
                }));
            } finally { unregister(); }

            expect(screen.findByTestId('permission-footer.action-error')).toBeNull();
            expect(permissionRpc).toHaveBeenCalledTimes(1);
            expect(permissionRpc).toHaveBeenCalledWith(expect.objectContaining({
                serverUrl: 'https://a.example.test',
                method: `${SESSION_ID}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
                params: {
                    id: REQUEST_ID,
                    requestCreatedAt: NOW_MS - 10,
                    approved,
                    decision: rpcDecision,
                    answeringClientCategory: 'web',
                },
            }));
            expect(routerPush).toHaveBeenCalledTimes(1);
        },
    );

    it('sends a secondary Home approval with its qualified scope when the active Home has the same session id', async () => {
        const activeSession = createPendingPostEndSession();
        const secondarySession = { ...activeSession, serverId: serverIdB };
        storage.getState().applySessions([activeSession]);
        storage.setState({ sessionListRowsByServerId: {
            [serverIdA]: { [activeSession.id]: buildSessionListRenderableFromSession(activeSession) },
            [serverIdB]: { [secondarySession.id]: buildSessionListRenderableFromSession(secondarySession) },
        } });
        const activity = buildActivityOverviewFromSource({
            source: createActivitySource(secondarySession),
            nowMs: NOW_MS,
            directActionsEnabled: true,
        });
        const inbox = buildInboxSessionPresentation({ overview: activity });
        const attention = inbox.sessionsNeedingAttention[0]!;
        const screen = await renderScreen(
            <InboxSessionAttentionGroupCard
                identityDisplay="none"
                connected={false}
                session={attention.candidate.session}
                presentationSource={attention.candidate.presentationSource}
                serverId={serverIdB}
                permissionRequests={attention.pendingPermissions}
                userActionRequests={attention.pendingUserActions}
            />,
        );

        const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
        expect(screen.findAllByType(SessionTranscriptSourceProvider).map((root) => root.props.source)).toEqual([
            expect.objectContaining({ kind: 'app', sessionId: SESSION_ID, serverId: serverIdB }),
        ]);
        await screen.pressByTestIdAsync('permission-footer.allow');

        expect(permissionRpc).toHaveBeenCalledWith(expect.objectContaining({
            serverUrl: 'https://b.example.test',
            method: `${SESSION_ID}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
            params: { id: REQUEST_ID, requestCreatedAt: NOW_MS - 10, approved: true, decision: 'approved', answeringClientCategory: 'web' },
        }));
    });

    it('uses the qualified Home when resolving Inbox machine context', async () => {
        const session = createSessionFixture({
            id: 'same-session',
            encryptionMode: 'plain',
            serverId: serverIdB,
            metadata: {
                name: 'Secondary Home session',
                host: 'home-b-host',
                path: '/Users/tester/project',
                homeDir: '/Users/tester',
                machineId: 'shared-machine',
            },
        });

        const screen = await renderScreen(
            <InboxSessionAttentionGroupCard
                identityDisplay="none"
                connected={false}
                session={session}
                serverId={serverIdB}
                contextLine="Home B"
                permissionRequests={[]}
                userActionRequests={[]}
            />,
        );

        expect(screen.getTextContent()).toContain('Home B machine');
        expect(screen.getTextContent()).not.toContain('Home A machine');
    });

    it('does not invent raw path context when Activity supplies no resolved context line', async () => {
        const session = createSessionFixture({
            id: 'session-without-context',
            encryptionMode: 'plain',
            serverId: 'server-b',
            metadata: {
                name: 'Secondary Home session',
                path: '/Users/tester/private-project',
                host: 'tester.local',
                homeDir: '/Users/tester',
                machineId: 'shared-machine',
            },
        });

        const screen = await renderScreen(
            <InboxSessionAttentionGroupCard
                identityDisplay="none"
                connected={false}
                session={session}
                serverId="server-b"
                contextLine={null}
                permissionRequests={[]}
                userActionRequests={[]}
            />,
        );

        expect(screen.getTextContent()).not.toContain('private-project');
        expect(screen.getTextContent()).not.toContain('/Users/tester/private-project');
    });
});
