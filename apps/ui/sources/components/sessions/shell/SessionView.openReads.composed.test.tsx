import { preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { invokeTestInstanceHandler } from '@/dev/testkit';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createHomeGovernanceHarness, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { SessionDestinationBody } from './SessionDestinationBody';
import { PaneColumnsHost } from '@/components/appShell/panes/PaneColumnsHost';
import { storage } from '@/sync/domains/state/storageStore';
import { createSessionRouteServerScope, listSessionRouteHomeServerIds } from '@/hooks/session/sessionRouteServerScope';
import { sync } from '@/sync/sync';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { hasCurrentSessionTurnsProjection } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { getSessionSurfaceVisibilitySnapshot } from '@/sync/domains/session/sessionSurfaceVisibility';
import { buildSessionTurnsProjectionV1, type SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';
import { ChatList } from '@/components/sessions/transcript/ChatList';
import { ChatListInternal } from '@/components/sessions/transcript/ChatListInternal';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { SessionCockpitChromeRegistryProvider, useSessionCockpitChromeRegister, type SessionCockpitChromeRegistration } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { ExternalSessionTranscriptPageResponseSchema, ExternalSessionTranscriptReadAfterResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Socket } from 'socket.io-client';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const legendViewport = vi.hoisted(() => ({ renderAllRows: false }));
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const original = await importOriginal<typeof import('@legendapp/list/react-native')>();
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    const fixture = createCapturingLegendListMock().module;
    return {
        ...original,
        LegendList: React.forwardRef<React.ComponentRef<typeof original.LegendList>, React.ComponentPropsWithoutRef<typeof original.LegendList>>(
          function SessionOpenLegendList(props, ref) {
            const List = legendViewport.renderAllRows ? fixture.LegendList : original.LegendList;
            return <List {...props} ref={ref} />;
          },
        ),
    };
});
// Only platform/transport boundaries are replaced; route hydration, navigation
// backfill, the composer, transcript and live-consumption admission stay real.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1400, height: 900 }),
    }));
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/session/ordinary-open' }).module);
// The cockpit uses React Navigation's direct package import.
vi.mock('@react-navigation/native', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }));
vi.mock('react-native-safe-area-context', async () => ({
    ...await (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock(),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 1400, height: 900 }),
}));

const reads: string[] = [];
const httpRequests: string[] = [];
const pendingReadPaths: string[] = [];
const cloudModelRefusals = [
    { id: 'pending-open-cloud-model-local', agentId: 'cursor', name: 'Cursor', code: 'cursor_cloud_model_unavailable', reason: 'runtime_config_blocked' },
    { id: 'pending-open-cloud-model-broker', agentId: 'cursor', name: 'Cursor', code: 'cursor_cloud_model_unavailable', reason: 'provider_rejected_before_acceptance' },
    { id: 'pending-open-cloud-kilo-model', agentId: 'kilo', name: 'Kilo', code: 'model_unavailable', reason: 'provider_rejected_before_acceptance' },
] as const;

function cloudModelRefusalMetadata(agentId: 'cursor' | 'kilo') {
    return { path: '/Users/tester/project', host: 'tester.local', runtimeDescriptorV1: {
        v: 1 as const, agentId, agent: { source: 'cloud' as const },
    } };
}
const otherPendingHomeUrl = 'https://other-pending-home.test';
const otherPendingHome = createHomeGovernanceHarness();
// Agents that write to each other paused: one exchange in the chat itself, two between its background Runs.
const pausedRunsId = 'pending-open-paused-runs';
const pausedRunIds = ['run-first', 'run-second'] as const;
const pausedTurns: Readonly<Record<string, number>> = { 'chat-root': 5, 'first-root': 6, 'second-root': 7 };
let heldPausedRoots: string[] = [];
let pausedRunsSession: Session | null = null;
/** A live Session whose Home answers with the same access the list row already had. */
function openPausedRunsSession(overrides: Partial<Session>) {
    pausedRunsSession = createSessionFixture({ id: pausedRunsId, serverId: runtime.serverId, active: true, activeAt: Date.now(),
        pendingVersion: 9, metadata: { path: '/Users/tester/project', host: 'tester.local' }, ...overrides });
    storage.getState().applySessions([pausedRunsSession]);
}
const pausedControls: unknown[] = [];
/** Holds the Home's answer to a control, so the notice can change while a button is being pressed. */
let pausedControlAnswer: Promise<void> = Promise.resolve();
function pausedRow(root: string, createdAt: number, runId?: string) {
    return { localId: `held-${root}`, status: 'queued', position: 0, createdAt, updatedAt: createdAt,
        ...(runId ? { recipient: { kind: 'execution_run', runId } } : {}),
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Held ${root}` } } },
        deliveryStatus: { status: 'blocked', reason: 'autonomous_check_in' },
        autonomousExchangeRoot: { sessionId: pausedRunsId, localId: root } };
}
function pausedRunsAnswer(url: URL, init?: RequestInit): Response | Promise<Response> | null {
    const exchange = new RegExp(`^/v2/sessions/${pausedRunsId}/exchanges/([^/]+)$`).exec(url.pathname)?.[1];
    if (exchange) {
        const revision = (n: number) => `session-message-row-revision:v1:${n}`;
        const state = { v: 1, observedStarts: pausedTurns[exchange], pauseAtStarts: null, stopped: false, afterTurns: 5 };
        if ((init?.method ?? 'GET') === 'GET') return Response.json({ state, observedRevision: revision(1) });
        pausedControls.push([exchange, JSON.parse(String(init?.body)).control]);
        heldPausedRoots = heldPausedRoots.filter(root => root !== exchange);
        return pausedControlAnswer.then(() => Response.json({ state: { ...state, pauseAtStarts: 50 }, observedRevision: revision(2) }));
    }
    if (url.pathname === `/v2/sessions/${pausedRunsId}` && pausedRunsSession) {
        return Response.json(createPlainSessionByIdResponseFixture(pausedRunsSession));
    }
    const runId = new RegExp(`^/v2/sessions/${pausedRunsId}/execution-runs/([^/]+)/pending$`).exec(url.pathname)?.[1];
    // The second Run's exchange was held first.
    const rows = runId === 'run-first' ? [pausedRow('first-root', 30, runId)] : runId === 'run-second' ? [pausedRow('second-root', 20, runId)]
        : url.pathname === `/v2/sessions/${pausedRunsId}/pending` ? [pausedRow('chat-root', 40)] : null;
    return rows && Response.json({ pendingVersion: 9, pending: rows.filter(row => heldPausedRoots.includes(row.autonomousExchangeRoot.localId)) });
}
let recoveringDetails: { id: string; readable: boolean } | null = null;
let sentPendingInput = false;
let pendingRecoveryPhase: 'partial' | 'unavailable' | 'ready' = 'ready';
let coldOpenId = 'cold-open-settled-turn';
let coldOpenRead = createDeferred<void>();
let serveColdTranscriptInBatch = true;
const coldOpenRequests: string[] = [];
const linkedOpenId = 'cold-linked-session';
const linkedOpenMetadata = {
    path: '/Users/tester/project',
    host: 'tester.local',
    machineId: 'machine-1',
    externalSessionV1: {
        v: 1 as const,
        agentId: 'codex',
        machineId: 'machine-1',
        remoteSessionId: 'external-open-fixture',
        source: { kind: 'codexHome' as const, home: 'user' as const },
        linkedAtMs: 1,
    },
};
const linkedOpenTranscripts: Array<string | null> = [];
// A stopped Session whose conversation only its computer keeps, opened by its address.
const stoppedLinkedId = 'cold-linked-stopped-session';
const stoppedLinkedMachineReads: string[][] = [];
let stoppedLinkedMachineKnown = true;
let stoppedLinkedMachineReadsFail = false;
// Set only while one of these cases runs: for every other Session here the computer stays unknown.
let stoppedLinkedMachineAnswer: Promise<void> | null = null;

// A cold deep link: the route's exact read and the sidebar row's lean read demand the same Session.
let racedOpenId = 'cold-open-raced-row-read';
let racedRouteRead = createDeferred<void>();
let racedRowRead = createDeferred<void>();
const racedOpenRequests: string[] = [];

const revisitId = 'turn-marker-revisit';
const jumpId = 'turn-marker-jump';
const failedId = 'turn-marker-failed';
const revisitTurnRead = createDeferred<void>();
const revisitReads: string[] = [];

function agentMessage(seq: number, content: unknown, meta?: Record<string, unknown>) {
    return {
        id: `message-${seq}`, seq, localId: null, sidechainId: null,
        content: { t: 'plain', v: { role: 'agent', content, ...(meta ? { meta } : {}) } },
        createdAt: seq, updatedAt: seq,
    };
}

function agentText(seq: number, text: string) {
    return agentMessage(seq, {
        type: 'output', data: {
            type: 'assistant', uuid: `reply-${seq}`, parentUuid: null, isSidechain: false,
            message: { role: 'assistant', content: [{ type: 'text', text }] },
        },
    });
}

function markerTurn(id: string): SessionTurnV1 {
    return { turnId: 'settled', status: id === failedId ? 'failed' : 'completed', startedAt: 1, terminalAt: 4001, updatedAt: 4001,
        transcriptAnchors: { startUserMessageSeq: 1, endSeqInclusive: 3 },
        ...(id === failedId ? { lastRuntimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
            code: 'usage_limit', occurredAt: 4001,
            failureCause: { phase: 'turn', failureReason: 'usage_limit', providerErrorCode: 'billing_error' },
        } } : {}) };
}
const machineRequests: string[] = [];
const socketRequests: string[] = [];
const physicalSockets = new Set<Socket>();
const recordSocketRequest = (event: string) => { socketRequests.push(event); };
const runtime = installSessionPaneRuntimeTestHarness({
    additionalRequestOrigins: [otherPendingHomeUrl],
    rpc: async (method, _input, targetId) => {
        machineRequests.push(method);
        if (targetId === pausedRunsId && method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) return { runs: pausedRunIds.map(runId => ({
            runId, callId: runId, sidechainId: runId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
        })) };
        if (targetId !== 'machine-1') return null;
        if (method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER) return ExternalSessionTranscriptReadAfterResponseSchema.parse({
            ok: true, items: [], nextCursor: 'tail-1', truncated: false,
        });
        if (method !== RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE) return null;
        return ExternalSessionTranscriptPageResponseSchema.parse({
            ok: true, nextCursor: null, tailCursor: 'tail-1', hasMore: false,
            items: [{ id: 'native:answer', localId: 'native:answer', createdAtMs: 2, messageRole: 'agent',
                raw: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'Kept on the computer' } } } }],
        });
    },
    onHttpRequest: (input, init) => {
        httpRequests.push(String(input));
        const url = new URL(String(input));
        const path = url.pathname;
        const method = init?.method ?? 'GET';
        if (method === 'GET' && [
            `/v1/sessions/${revisitId}/turns`, `/v2/sessions/${revisitId}`, `/v1/sessions/${revisitId}/messages`,
        ].includes(path)) revisitReads.push(path);
        if (method === 'GET' && (path === `/v1/sessions/${coldOpenId}/turns` || path === `/v2/sessions/${coldOpenId}`)) {
            coldOpenRequests.push(`GET ${path}`);
        } else if (method === 'POST' && path === '/v2/sessions/read-batch') {
            const batch = JSON.parse(String(init?.body));
            if (batch.includeSnapshot && batch.sessionIds.includes(coldOpenId)) {
                coldOpenRequests.push(`${batch.includeTurns ? 'snapshot with turns' : 'snapshot without turns'} and ${url.searchParams.get('initialTranscript') ?? 'no transcript'}`);
            }
            if (batch.includeSnapshot && batch.sessionIds.includes(linkedOpenId)) {
                linkedOpenTranscripts.push(url.searchParams.get('initialTranscript'));
            }
            if (batch.sessionIds.includes(revisitId)) revisitReads.push(`${path} ${String(batch.includeTurns)}`);
        }
    },
    configureSocket: socket => {
        socket.offAnyOutgoing(recordSocketRequest);
        socket.onAnyOutgoing(recordSocketRequest);
        physicalSockets.add(socket);
        const originalAck = vi.mocked(socket.emitWithAck).getMockImplementation();
        if (!originalAck) throw new Error('Expected the canonical Socket boundary');
        vi.mocked(socket.emitWithAck).mockImplementation(async (event, payload: unknown) => {
            recordSocketRequest(event);
            if (event === SESSION_CONSUMPTION_REPLACE_EVENT) {
                const request = SessionConsumptionReplaceV1Schema.parse(payload);
                return { v: 1, ok: true, liveSessionIds: request.liveSessionIds, durableSessionIds: request.durableSessionIds };
            }
            return originalAck.call(socket, event, payload);
        });
    },
    request: async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === otherPendingHomeUrl) return otherPendingHome.request(input, init);
        // A Home answers its Agent catalog; one that doesn't is asked again at each show of the Session.
        if (url.pathname === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(AcpCatalogRowReadResponseV1Schema.parse({
            status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } },
        }));
        if (serveColdTranscriptInBatch && url.pathname === '/v2/sessions/read-batch' && url.searchParams.get('initialTranscript') === 'main') {
            const batch = JSON.parse(String(init?.body));
            if (batch.sessionIds.length === 1 && batch.sessionIds[0] === coldOpenId) {
                await coldOpenRead.promise;
                return Response.json({ results: [{
                    sessionId: coldOpenId,
                    detail: { status: 200, body: { session: createPlainSessionWithDisplayRecordFixture({ id: coldOpenId, seq: 3 }) } },
                    turns: { status: 200, body: buildSessionTurnsProjectionV1({ sessionId: coldOpenId, updatedAt: 4001, turns: [{
                        turnId: 'settled', status: 'completed', startedAt: 1, updatedAt: 4001, terminalAt: 4001,
                        transcriptAnchors: { startUserMessageSeq: 1, finalAssistantMessageSeq: 2 },
                    }] }) },
                    messages: { status: 200, body: {
                        messages: [3, 2, 1].map(seq => ({
                            id: `message-${seq}`, seq, localId: null, sidechainId: null,
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Turn ${seq}` } } },
                            createdAt: seq, updatedAt: seq,
                        })),
                        hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
                    } },
                }] });
            }
        }
        if (url.pathname === '/v2/sessions/read-batch') {
            const batch = JSON.parse(String(init?.body));
            if (batch.sessionIds.length === 1 && batch.sessionIds[0] === racedOpenId) {
                const transcript = url.searchParams.get('initialTranscript') === 'main';
                racedOpenRequests.push(`${batch.includeTurns ? 'snapshot with turns' : 'snapshot without turns'} and ${transcript ? 'main' : 'no transcript'}`);
                await (transcript ? racedRouteRead : racedRowRead).promise;
                return Response.json({ results: [{
                    sessionId: racedOpenId,
                    detail: { status: 200, body: { session: createPlainSessionWithDisplayRecordFixture({ id: racedOpenId, seq: 3 }) } },
                    ...(batch.includeTurns ? { turns: { status: 200, body: buildSessionTurnsProjectionV1({ sessionId: racedOpenId, updatedAt: 4001, turns: [{
                        turnId: 'settled', status: 'completed', startedAt: 1, updatedAt: 4001, terminalAt: 4001,
                        transcriptAnchors: { startUserMessageSeq: 1, finalAssistantMessageSeq: 2 },
                    }] }) } } : {}),
                    ...(transcript ? { messages: { status: 200, body: {
                        messages: [3, 2, 1].map(seq => ({
                            id: `message-${seq}`, seq, localId: null, sidechainId: null,
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Turn ${seq}` } } },
                            createdAt: seq, updatedAt: seq,
                        })),
                        hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
                    } } } : {}),
                }] });
            }
        }
        if (recoveringDetails && url.pathname === `/v2/sessions/${recoveringDetails.id}`) {
            const response = createPlainSessionByIdResponseFixture(createSessionFixture({ id: recoveringDetails.id, seq: 3 }));
            const { ownerMetadata: _ownerMetadata, ...legacy } = response.session;
            return Response.json(recoveringDetails.readable ? response : {
                session: { ...legacy, metadataLayoutVersion: 0, metadata: 'null', metadataVersion: 2 },
            });
        }
        if (url.pathname === `/v2/sessions/${linkedOpenId}`) {
            return Response.json({ session: {
                ...createPlainSessionWithDisplayRecordFixture({ id: linkedOpenId, metadata: linkedOpenMetadata }),
                currentStorageState: 'machine_only',
            } });
        }
        if (url.pathname === `/v2/sessions/${stoppedLinkedId}`) {
            return Response.json({ session: {
                ...createPlainSessionWithDisplayRecordFixture({ id: stoppedLinkedId, active: false, metadata: linkedOpenMetadata }),
                currentStorageState: 'machine_only',
            } });
        }
        if (url.pathname === `/v1/sessions/${stoppedLinkedId}/turns`) {
            return Response.json(buildSessionTurnsProjectionV1({ sessionId: stoppedLinkedId, updatedAt: 1, turns: [] }));
        }
        if (stoppedLinkedMachineAnswer && url.pathname === '/v1/machines/read-batch' && String(init?.body).includes('"machine-1"')) {
            stoppedLinkedMachineReads.push(JSON.parse(String(init?.body)).machineIds);
            await stoppedLinkedMachineAnswer;
            if (stoppedLinkedMachineReadsFail) return new Response('{}', { status: 503 });
            return createMachineReadBatchResponseFixture(init?.body, id => id === 'machine-1' && stoppedLinkedMachineKnown
                ? createPlainMachineRowFixture({ id, accountId: 'account-a' }) : null);
        }
        if (url.pathname === `/v1/sessions/${linkedOpenId}/turns`) {
            return Response.json(buildSessionTurnsProjectionV1({ sessionId: linkedOpenId, updatedAt: 1, turns: [] }));
        }
        const paused = pausedRunsAnswer(url, init);
        if (paused) {
            if (url.pathname.endsWith('/pending')) pendingReadPaths.push(url.pathname);
            return paused;
        }
        const pendingSessionId = /^\/v[12]\/sessions\/(pending-open-[^/]+)/.exec(url.pathname)?.[1];
        const cloudModelRefusal = cloudModelRefusals.find(refusal => refusal.id === pendingSessionId);
        if (pendingSessionId && url.pathname === `/v2/sessions/${pendingSessionId}`) {
            const queued = ['pending-open-queued', 'pending-open-partial', 'pending-open-invalidated'].includes(pendingSessionId)
                || cloudModelRefusal !== undefined
                || (pendingSessionId === 'pending-open-send' && !sentPendingInput);
            const discarded = pendingSessionId === 'pending-open-recovery' || (pendingSessionId === 'pending-open-send' && sentPendingInput);
            return Response.json({ session: { ...createPlainSessionWithDisplayRecordFixture({ id: pendingSessionId, seq: 3,
                ...(cloudModelRefusal ? { metadata: cloudModelRefusalMetadata(cloudModelRefusal.agentId) } : {}),
            }),
                pendingCount: pendingSessionId === 'pending-open-partial' ? 2 : queued ? 1 : 0, pendingVersion: discarded ? 2 : queued ? 1 : 0,
            } });
        }
        if (pendingSessionId && url.pathname.endsWith('/turns')) {
            return Response.json(buildSessionTurnsProjectionV1({ sessionId: pendingSessionId, updatedAt: 1, turns: [] }));
        }
        if (pendingSessionId && url.pathname.endsWith('/pending')) {
            if ((init?.method ?? 'GET') === 'GET') pendingReadPaths.push(url.pathname);
            if (cloudModelRefusal) {
                return Response.json({ pendingVersion: 1, pending: [{
                    localId: 'refused-input', status: 'queued', deliveryState: 'blocked',
                    deliveryBlockedReason: cloudModelRefusal.reason, position: 0, createdAt: 1, updatedAt: 2,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep my model-refused input' } } },
                    deliveryStatus: { status: 'blocked', reason: cloudModelRefusal.reason, runtimeIssueV1: {
                        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                        code: cloudModelRefusal.code, occurredAt: 2,
                    } },
                }] });
            }
            if (pendingSessionId === 'pending-open-partial' || pendingSessionId === 'pending-open-invalidated') {
                if (pendingRecoveryPhase === 'unavailable') throw new Error('Pending read unavailable');
                const row = { localId: 'input-1', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep this input' } } },
                    status: 'queued', position: 0, createdAt: 1, updatedAt: 2 };
                const second = { ...row, localId: 'second-input', position: pendingRecoveryPhase === 'partial' ? null : 1 };
                return Response.json({ pendingVersion: 1, pending: pendingSessionId === 'pending-open-partial' ? [row, second] : [row] });
            }
            if (pendingSessionId === 'pending-open-other-home') {
                return Response.json({ pendingVersion: 1, pending: [{
                    localId: 'focused-home-input',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Waiting on the focused Home' } } },
                    status: 'queued', position: 0, createdAt: 1, updatedAt: 2,
                }] });
            }
            const send = url.pathname.includes('pending-open-send');
            const discarded = url.pathname.includes('pending-open-recovery') || (send && sentPendingInput);
            const hasRow = discarded || send || url.pathname.includes('pending-open-queued');
            return Response.json({ pendingVersion: discarded ? 2 : hasRow ? 1 : 0, pending: hasRow ? [{
                localId: send && sentPendingInput ? 'discarded-input' : 'input-1',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep this input' } } },
                position: 0,
                status: discarded ? 'discarded' : send ? 'delivering' : 'queued',
                createdAt: 1, updatedAt: 2,
                ...(discarded ? { discardedAt: 2, discardedReason: 'manual' } : {}),
            }] : [] });
        }
        const markerId = [revisitId, jumpId, failedId].find(id => url.pathname === `/v2/sessions/${id}`
            || url.pathname.startsWith(`/v1/sessions/${id}/`));
        if (markerId && url.pathname.startsWith('/v2/sessions/')) {
            return Response.json({ session: createPlainSessionWithDisplayRecordFixture({ id: markerId, seq: markerId === jumpId ? 50 : 3 }) });
        }
        if (markerId && url.pathname.endsWith('/turns')) {
            if (markerId === revisitId) await revisitTurnRead.promise;
            return Response.json(buildSessionTurnsProjectionV1({ sessionId: markerId, updatedAt: 4001, turns: [markerTurn(markerId)] }));
        }
        if (url.pathname === `/v2/sessions/${coldOpenId}` && (init?.method ?? 'GET') === 'GET') {
            await coldOpenRead.promise;
            return Response.json({ session: createPlainSessionWithDisplayRecordFixture({ id: coldOpenId, seq: 3 }) });
        }
        if (url.pathname === `/v1/sessions/${coldOpenId}/turns`) {
            await coldOpenRead.promise;
            return Response.json(buildSessionTurnsProjectionV1({ sessionId: coldOpenId, updatedAt: 4001, turns: [{
                turnId: 'settled', status: 'completed', startedAt: 1, updatedAt: 4001, terminalAt: 4001,
                transcriptAnchors: { startUserMessageSeq: 1, finalAssistantMessageSeq: 2 },
            }] }));
        }
        if (/^\/v1\/sessions\/[^/]+\/messages$/.test(url.pathname) && (init?.method ?? 'GET') === 'GET') {
            reads.push(url.pathname + url.search);
            if (markerId) {
                const prompt = {
                    id: 'message-1', seq: 1, localId: null, sidechainId: null,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Marker prompt' } } },
                    createdAt: 1, updatedAt: 1,
                };
                const reply = agentText(2, 'Marker reply');
                const end = markerId === failedId
                    ? agentMessage(3, { type: 'codex', data: { type: 'turn_failed', id: 'settled' } }, { source: 'runtime', runtimeEventKind: 'turn-failed', runtimeTurnId: 'settled' })
                    : agentText(3, 'Closing reply');
                const before = url.searchParams.get('beforeSeq');
                const after = url.searchParams.get('afterSeq');
                if (markerId === jumpId) {
                    const messages = before === '2' ? [prompt] : after === '1' ? [reply]
                        : after === '2' ? [end] : after === null ? [agentText(50, 'Tail reply')] : [];
                    return Response.json({ messages, hasMore: after === '1', nextBeforeSeq: messages[0]?.seq ?? null, nextAfterSeq: messages[0]?.seq ?? null });
                }
                return Response.json({
                    messages: after === null ? [end, reply, prompt] : [],
                    hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
                });
            }
            return Response.json({ messages: url.searchParams.has('afterSeq') ? [] : [1, 2, 3].map(seq => ({
                id: `message-${seq}`, seq, localId: null, sidechainId: null,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Turn ${seq}` } } },
                createdAt: seq, updatedAt: seq,
            })), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
        }
        if (/^\/v1\/sessions\/[^/]+\/turns$/.test(url.pathname)) {
            const sessionId = url.pathname.split('/')[3]!;
            if (sessionId === recoveringDetails?.id) {
                return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 1, turns: [] }));
            }
            // Reproduce the live ordering: the retained Session can open before
            // its bounded turn projection finishes. Finishing hydration must
            // consume that transcript rather than request another tail page.
            await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(true));
            return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 1, turns: [] }));
        }
        return null;
    },
});

it.each([
    { page: 'message', suffix: '/message/message-1', leaf: { messageId: 'message-1' },
        load: async () => (await import('@/app/(app)/session/[id]/message/[messageId]')).WorkspaceRouteBody },
    { page: 'run', suffix: '/runs/run-1', leaf: { runId: 'run-1' },
        load: async () => (await import('@/app/(app)/session/[id]/runs/[runId]')).WorkspaceRouteBody },
    { page: 'details', suffix: '/details', leaf: { details: 'scmReview' },
        load: async () => (await import('./SessionDetailsDestinationBody')).SessionDetailsDestinationBody },
])('recovers the $page link in place when Session details become readable', async ({ page, suffix, leaf, load }) => {
    const Body = await load();
    const id = `unreadable-link-${page}`;
    const details = { id, readable: false };
    recoveringDetails = details;
    const replace = vi.fn();
    const screen = await renderScreen(
        <DestinationInstanceHost tabId={id} ref={{ kind: page === 'details' ? 'sessionDetails' : 'session',
            params: { id, serverId: runtime.serverId, ...leaf } }}
            pathname={`/session/${id}${suffix}`} focused visible navigation={{ push() {}, replace, back() {} }}>
            <Body />
        </DestinationInstanceHost>, { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('session-details-unreadable') ?? screen.findByTestId('session-invalid-link')).toBeTruthy();
        });
        expect(screen.findByTestId('session-details-unreadable')).toBeTruthy();
        expect(storage.getState().sessions[id]).toBeUndefined();
        details.readable = true;
        await screen.pressByTestIdAsync('session-details-unreadable-action');
        await waitForHomeGovernance(() => {
            expect(storage.getState().sessions[id]?.metadata).toBeTruthy();
            expect(screen.findByTestId('session-details-unreadable')).toBeNull();
            expect(screen.findByTestId('session-invalid-link')).toBeNull();
        });
        expect(replace).not.toHaveBeenCalled();
    } finally {
        await screen.unmount();
        recoveringDetails = null;
    }
});

it.each([
    { page: 'Session', suffix: '', details: undefined, load: async () => SessionDestinationBody },
    { page: 'Details', suffix: '/details', details: 'scmReview', load: async () => (await import('./SessionDetailsDestinationBody')).SessionDetailsDestinationBody },
    { page: 'Files', suffix: '/files', details: undefined, load: async () => (await import('@/app/(app)/session/[id]/files')).WorkspaceRouteBody },
    { page: 'Terminal', suffix: '/terminal', details: undefined, load: async () => (await import('@/app/(app)/session/[id]/terminal')).WorkspaceRouteBody },
])('keeps the addressed $page page open at the signed-out Home action without a Session request', async ({ suffix, details, load }) => {
    const Body = await load();
    const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const home = await upsertServerProfile({ serverUrl: 'https://signed-out-session-home.test', name: 'Other Home', source: 'manual' });
    const id = 'signed-out-session';
    httpRequests.length = 0;
    const screen = await renderScreen(
        <DestinationInstanceHost tabId={id} ref={{ kind: details ? 'sessionDetails' : 'session', params: { id, serverId: home.id, ...(details ? { details } : {}) } }}
            pathname={`/session/${id}${suffix}`} focused visible navigation={{ push() {}, replace() {}, back() {} }}>
            <Body />
        </DestinationInstanceHost>, { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-route-signed-out')).toBeTruthy());
        expect(screen.findByTestId('session-route.back')).toBeTruthy();
        expect(httpRequests.some(request => new URL(request).pathname.includes(id))).toBe(false);
    } finally {
        await screen.unmount();
    }
});

it('leaves Automation reads to the Session Automations destination', async () => {
    const { SessionAutomationsPane } = await import('@/components/sessions/panes/SessionAutomationsPane');
    const id = 's1';
    const serverId = runtime.serverId;
    const before = httpRequests.length;
    const automationReads = () => httpRequests.slice(before).map(request => new URL(request).pathname)
        .filter(path => path === '/v3/automations' || path === '/v3/automations/query');
    const destination = (body: React.ReactNode) => <DestinationInstanceHost tabId={id}
        ref={{ kind: 'session', params: { id, serverId } }} pathname={`/session/${id}`} focused visible
        navigation={{ push() {}, replace() {}, back() {} }}>{body}</DestinationInstanceHost>;
    const screen = await renderScreen(destination(<SessionDestinationBody />), { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId(`session-view-retained-surface:${id}`)).toBeTruthy());
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(automationReads()).toEqual([]);
        await screen.update(destination(<SessionAutomationsPane sessionId={id} serverId={serverId} />));
        await waitForHomeGovernance(() => expect(automationReads()).toContain('/v3/automations/query'));
    } finally { await screen.unmount(); }
});

it.each([
    { home: 'current Home', servesBatchPage: true, expectedMessageGets: 0 },
    { home: 'older read-batch Home', servesBatchPage: false, expectedMessageGets: 1 },
])('includes settled turn markers in the first populated cold transcript commit on a $home', async ({ servesBatchPage, expectedMessageGets }) => {
    const id = servesBatchPage ? 'cold-open-settled-turn' : 'cold-open-older-home';
    coldOpenId = id;
    coldOpenRead = createDeferred<void>();
    coldOpenRequests.length = 0;
    serveColdTranscriptInBatch = servesBatchPage;
    storage.getState().applyServerScopedSessionListRows(runtime.serverId, [
        createSessionListRenderableSessionFixture({ id, serverId: runtime.serverId, seq: 3 }),
    ], { source: 'rowOnly', mode: 'append' });
    expect(storage.getState().sessions[id]).toBeUndefined();

    // All three rows fit in the test viewport. Keep Session and the row renderer real.
    legendViewport.renderAllRows = true;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    let firstPaintMarkerCount: number | undefined;
    let observeFirstPaint: (() => void) | undefined;
    try {
        const mounted = await renderScreen(<React.Profiler id="cold-open" onRender={() => observeFirstPaint?.()}>
            <DestinationInstanceHost tabId={id}
                ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }} pathname={`/session/${id}`} focused visible
                navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <SessionDestinationBody />
            </DestinationInstanceHost>
        </React.Profiler>, { wrapper: runtime.Wrapper });
        screen = mounted;
        observeFirstPaint = () => {
            if (firstPaintMarkerCount === undefined && mounted.getTextContent().includes('Turn 1')) {
                firstPaintMarkerCount = mounted.findAllHostsByTestId('transcript-turn-duration').length;
            }
        };
        await act(async () => {
            coldOpenRead.resolve();
            await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
            await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect.soft(coldOpenRequests).toEqual(['snapshot with turns and main']);
        expect.soft(reads.filter(path => path.startsWith(`/v1/sessions/${id}/messages`))).toHaveLength(expectedMessageGets);
        expect(screen.getTextContent()).toContain('Turn 1');
        expect(firstPaintMarkerCount).toBe(1);
    } finally {
        await screen?.unmount();
        legendViewport.renderAllRows = false;
    }
});

function prepareRacedColdOpen(id: string) {
    racedOpenId = id;
    racedRouteRead = createDeferred<void>();
    racedRowRead = createDeferred<void>();
    racedOpenRequests.length = 0;
    storage.getState().applyServerScopedSessionListRows(runtime.serverId, [
        createSessionListRenderableSessionFixture({ id: racedOpenId, serverId: runtime.serverId, seq: 3 }),
    ], { source: 'rowOnly', mode: 'append' });
    expect(storage.getState().sessions[racedOpenId]).toBeUndefined();
    const before = reads.length;
    return () => reads.slice(before).filter(path => path.startsWith(`/v1/sessions/${racedOpenId}/messages`));
}

it('serves a list row that demands a cold Session from the route read already in flight', async () => {
    const id = 'cold-open-raced-row-demand';
    const serverId = runtime.serverId;
    const messageGets = prepareRacedColdOpen(id);

    const route = sync.ensureSessionVisibleForMessageRoute(id, { serverId, includeTurnsProjection: true });
    const row = sync.ensureSessionVisibleForMessageRoute(id, { serverId, hydrateMessages: false });
    await flushHookEffects({ cycles: 2, turns: 2 });
    racedRouteRead.resolve();
    // A row read of its own would settle here too; none is expected.
    racedRowRead.resolve();
    await expect(route).resolves.toMatchObject({ kind: 'available' });
    await expect(row).resolves.toMatchObject({ kind: 'available' });
    await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));

    expect(racedOpenRequests).toEqual(['snapshot with turns and main']);
    expect(messageGets()).toEqual([]);
});

it('applies the route read\'s first page once when the Session is shown before that read settles', async () => {
    const id = 'cold-open-raced-early-view';
    const serverId = runtime.serverId;
    const messageGets = prepareRacedColdOpen(id);

    // The row read started first, so the route read is its own request and carries the first page.
    const row = sync.ensureSessionVisibleForMessageRoute(id, { serverId, hydrateMessages: false });
    const route = sync.ensureSessionVisibleForMessageRoute(id, { serverId, includeTurnsProjection: true });
    await flushHookEffects({ cycles: 2, turns: 2 });
    racedRowRead.resolve();
    await expect(row).resolves.toMatchObject({ kind: 'available' });
    // The row read published the Session, so its view mounts while the route read is still in flight.
    sync.onSessionVisible(id);
    await flushHookEffects({ cycles: 3, turns: 3 });
    racedRouteRead.resolve();
    await expect(route).resolves.toMatchObject({ kind: 'available' });
    await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));

    expect(racedOpenRequests).toEqual(['snapshot without turns and no transcript', 'snapshot with turns and main']);
    expect(messageGets()).toEqual([]);
    expect(storage.getState().sessionMessages[id]?.messageIdsOldestFirst).toHaveLength(3);
});

it('opens a cold linked list row with one Session snapshot and no hosted transcript prefetch', async () => {
    const id = linkedOpenId;
    const serverId = runtime.serverId;
    linkedOpenTranscripts.length = 0;
    storage.getState().applyServerScopedSessionListRows(serverId, [
        createSessionListRenderableSessionFixture({ id, serverId, metadata: linkedOpenMetadata }),
    ], { source: 'rowOnly', mode: 'append' });
    expect(storage.getState().sessions[id]).toBeUndefined();

    await expect(sync.ensureSessionVisibleForMessageRoute(id, { serverId, includeTurnsProjection: true }))
        .resolves.toMatchObject({ kind: 'available' });

    expect(linkedOpenTranscripts).toEqual([null]);
});

function mountPendingSession(id: string, serverId = runtime.serverId) {
    return renderScreen(
        <DestinationInstanceHost tabId={id}
            ref={{ kind: 'session', params: { id, serverId } }} pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionDestinationBody />
        </DestinationInstanceHost>, { wrapper: runtime.Wrapper },
    );
}

function pendingReadCount(id: string): number {
    return pendingReadPaths.filter(path => path === `/v2/sessions/${id}/pending`).length;
}

it.each([
    { start: 'All Homes list rows', focusedShell: false },
    { start: 'a hydrated same-id Session on the focused Home', focusedShell: true },
])('loads only the qualified Home’s waiting message from $start', async ({ focusedShell }) => {
    const id = 'pending-open-other-home';
    const focusedScope = getActiveServerAccountScope();
    const previousViewport = legendViewport.renderAllRows;
    legendViewport.renderAllRows = true;
    const pendingPath = `/v2/sessions/${id}/pending`;
    const before = httpRequests.length;
    try {
        const serverId = await otherPendingHome.addHome({
            serverUrl: otherPendingHomeUrl, name: 'Other Pending Home', accountId: 'account-b', active: false,
        });
        otherPendingHome.answer(serverId, `/v2/sessions/${id}`, { body: { session: {
            ...createPlainSessionWithDisplayRecordFixture({ id, seq: 0 }),
            pendingCount: 1, pendingVersion: 1,
        } } });
        otherPendingHome.answer(serverId, `/v1/sessions/${id}/turns`, {
            body: buildSessionTurnsProjectionV1({ sessionId: id, updatedAt: 1, turns: [] }),
        });
        otherPendingHome.answer(serverId, pendingPath, { body: { pendingVersion: 1, pending: [{
            localId: 'other-home-input',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Waiting on the other Home' } } },
            status: 'queued', position: 0, createdAt: 1, updatedAt: 2,
        }] } });
        for (const homeId of [runtime.serverId, serverId]) {
            storage.getState().applyServerScopedSessionListRows(homeId, [
                createSessionListRenderableSessionFixture({
                    id, serverId: homeId, pendingCount: 1, pendingVersion: 1,
                }),
            ], { source: 'ordinary', mode: 'append' });
        }
        if (focusedShell) {
            storage.getState().applySessions([createSessionFixture({
                id, serverId: runtime.serverId, pendingCount: 1, pendingVersion: 1,
            })]);
        } else {
            expect(storage.getState().sessions[id]).toBeUndefined();
        }
        expect(storage.getState().sessionPending[id]).toBeUndefined();

        const screen = await mountPendingSession(id, serverId);
        try {
            await waitForHomeGovernance(() => expect(screen.findAllByType(ChatList)).toHaveLength(1));
            const reads = () => httpRequests.slice(before).map(value => new URL(value))
                .filter(url => url.pathname === pendingPath).map(url => url.origin);
            await waitForHomeGovernance(() => expect(reads()).toContain(otherPendingHomeUrl));
            expect(reads()).toEqual([otherPendingHomeUrl]);
            await waitForHomeGovernance(() => expect(
                screen.findAllHostsByTestId('pendingMessages.message:other-home-input').length,
            ).toBeGreaterThan(0));
            expect(screen.findAllHostsByTestId('pendingMessages.message:focused-home-input')).toHaveLength(0);
            expect(getActiveServerAccountScope()).toEqual(focusedScope);
        } finally {
            await screen.unmount();
        }
    } finally {
        legendViewport.renderAllRows = previousViewport;
        await otherPendingHome.reset();
    }
});

it.each([
    { kind: 'empty', pendingCount: 0, pendingVersion: 0, reads: 0 },
    { kind: 'queued', pendingCount: 1, pendingVersion: 1, reads: 1 },
    { kind: 'recovery', pendingCount: 0, pendingVersion: 2, reads: 1 },
])('settles pending hydration on open for $kind with $reads GETs', async ({ kind, pendingCount, pendingVersion, reads }) => {
    const id = `pending-open-${kind}`;
    const serverId = runtime.serverId;
    storage.getState().applySessions([createSessionFixture({ id, serverId, pendingCount, pendingVersion })]);
    const screen = await mountPendingSession(id);
    try {
        await waitForHomeGovernance(() => expect(screen.findAllByType(ChatList)).toHaveLength(1));
        await waitForHomeGovernance(() => expect(storage.getState().sessionPending[id]?.isLoaded).toBe(true));
        expect(pendingReadCount(id)).toBe(reads);
        const pending = storage.getState().sessionPending[id];
        expect(pending?.messages.map(row => row.text)).toEqual(kind === 'queued' ? ['Keep this input'] : []);
        expect(pending?.discarded.map(row => row.text)).toEqual(kind === 'recovery' ? ['Keep this input'] : []);

        if (kind === 'empty') {
            await act(async () => { await sync.fetchPendingMessages(id); });
            expect(pendingReadCount(id)).toBe(1);
        }
    } finally {
        await screen.unmount();
    }
    if (kind !== 'empty') {
        const before = pendingReadCount(id);
        vi.useFakeTimers();
        let reopened: Awaited<ReturnType<typeof mountPendingSession>> | undefined;
        try {
            reopened = await mountPendingSession(id);
            await flushHookEffects({ advanceTimersMs: 1 });
            expect(reopened.findAllByType(ChatList)).toHaveLength(1);
            expect(pendingReadCount(id) - before).toBe(0);
            const pending = storage.getState().sessionPending[id];
            expect(pending?.messages.map(row => row.text)).toEqual(kind === 'queued' ? ['Keep this input'] : []);
            expect(pending?.discarded.map(row => row.text)).toEqual(kind === 'recovery' ? ['Keep this input'] : []);
        } finally {
            await reopened?.unmount();
            vi.useRealTimers();
        }
    }
});

it.each(cloudModelRefusals)('renders a cloud model refusal from $id', async ({ id, agentId, name, reason, code }) => {
    const previousViewport = legendViewport.renderAllRows;
    legendViewport.renderAllRows = true;
    storage.getState().applySessions([createSessionFixture({ id, serverId: runtime.serverId, pendingCount: 1, pendingVersion: 1,
        metadata: cloudModelRefusalMetadata(agentId),
    })]);
    const screen = await mountPendingSession(id);
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Keep my model-refused input'));
        expect(storage.getState().sessionPending[id]?.messages[0]).toMatchObject({
            pendingDeliveryBlockedReason: reason,
            pendingDeliveryRuntimeIssue: { code },
        });
        expect(screen.getTextContent()).toContain(`${name} doesn't offer this model for your account. Choose another one.`);
        expect(screen.getTextContent()).not.toContain(code);
    } finally {
        await screen.unmount();
        legendViewport.renderAllRows = previousViewport;
    }
});

it.each([
    { kind: 'partial', visible: ['input-1', 'second-input'] },
    { kind: 'invalidated', visible: ['input-1'] },
] as const)('recovers a $kind Pending snapshot on warm reopen at the same revision', async ({ kind, visible }) => {
    const id = `pending-open-${kind}`;
    const localIds = () => storage.getState().sessionPending[id]?.messages.map(row => row.localId);
    pendingRecoveryPhase = kind === 'partial' ? 'partial' : 'ready';
    storage.getState().applySessions([createSessionFixture({ id, serverId: runtime.serverId,
        pendingCount: kind === 'partial' ? 2 : 1, pendingVersion: 1 })]);
    let screen: Awaited<ReturnType<typeof mountPendingSession>> | undefined;
    try {
        screen = await mountPendingSession(id);
        await waitForHomeGovernance(() => expect(localIds()).toEqual(['input-1']));
        expect(pendingReadCount(id)).toBe(1);
        if (kind === 'invalidated') {
            pendingRecoveryPhase = 'unavailable';
            await act(async () => {
                await expect(sync.fetchPendingMessages(id, undefined, undefined, { invalidateSnapshot: true })).rejects.toThrow();
            });
            expect(pendingReadCount(id)).toBe(2);
            expect(localIds()).toEqual(['input-1']);
        }
        await screen.unmount();
        screen = undefined;
        pendingRecoveryPhase = 'ready';
        const before = pendingReadCount(id);
        vi.useFakeTimers();
        screen = await mountPendingSession(id);
        await flushHookEffects({ advanceTimersMs: 1 });
        expect(screen.findAllByType(ChatList)).toHaveLength(1);
        expect(pendingReadCount(id) - before).toBe(1);
        expect(localIds()).toEqual(visible);
    } finally {
        await screen?.unmount();
        vi.useRealTimers();
        pendingRecoveryPhase = 'ready';
    }
});

it('reads pending rows once when a committed send and its Pending receipt reach the mounted Session', async () => {
    const id = 'pending-open-send';
    const serverId = runtime.serverId;
    sentPendingInput = false;
    storage.getState().applySessions([createSessionFixture({ id, serverId, seq: 3, pendingCount: 1, pendingVersion: 1 })]);
    const screen = await mountPendingSession(id);
    try {
        await waitForHomeGovernance(() => expect(screen.findAllByType(ChatList)).toHaveLength(1));
        await waitForHomeGovernance(() => expect(storage.getState().sessionPending[id]?.messages.map(row => row.localId)).toEqual(['input-1']));
        await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
        const before = pendingReadCount(id);
        expect(before).toBe(1);
        const socket = [...physicalSockets].find(candidate => candidate.connected
            && typeof candidate.auth === 'object' && candidate.auth.clientPurpose === 'sync');
        if (!socket) throw new Error('Expected the active Home socket');
        const deliver = (seq: number, body: unknown) => {
            const update = UpdateContainerSchema.parse({ id: `pending-send-${seq}`, seq, createdAt: 4, body });
            for (const listener of socket.listeners('update')) listener(update);
            for (const listener of socket.listenersAny()) listener('update', update);
        };
        // The Home publishes the committed twin first and its Pending receipt second.
        sentPendingInput = true;
        await act(async () => {
            deliver(1, { t: 'new-message', sid: id, delivery: 'full', message: {
                id: 'committed-input', seq: 4, localId: 'input-1', sidechainId: null,
                createdAt: 4, updatedAt: 4,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep this input' } } },
            } });
            await waitForHomeGovernance(() => {
                const transcript = storage.getState().sessionMessages[id];
                const visibleRows = transcript?.messageIdsOldestFirst.map(rowId => transcript.messagesById[rowId]);
                expect(visibleRows).toContainEqual(expect.objectContaining({
                    kind: 'user-text', realID: 'committed-input', seq: 4, localId: 'input-1',
                }));
            });
        });
        await flushHookEffects();
        await act(async () => { deliver(2, { t: 'pending-changed', sid: id, pendingCount: 0, pendingVersion: 2 }); });
        await waitForHomeGovernance(() => expect(storage.getState().sessionPending[id]?.discarded.map(row => row.localId)).toEqual(['discarded-input']));
        expect(storage.getState().sessionPending[id]?.messages).toEqual([]);
        // Let the web Session effect's deferred callback run after React commits.
        await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); });
        await flushHookEffects();
        expect(pendingReadCount(id) - before).toBe(1);
    } finally {
        sentPendingInput = false;
        await screen.unmount();
    }
});

function deliverPausedRunsUpdate(seq: number, runId?: string) {
    const socket = [...physicalSockets].find(candidate => candidate.connected
        && typeof candidate.auth === 'object' && candidate.auth.clientPurpose === 'sync');
    if (!socket) throw new Error('Expected the active Home socket');
    const update = UpdateContainerSchema.parse({ id: `paused-runs-${seq}`, seq, createdAt: 50, body: {
        t: 'pending-changed', sid: pausedRunsId, pendingCount: heldPausedRoots.includes('chat-root') ? 1 : 0, pendingVersion: 9 + seq,
        ...(runId ? { recipient: { kind: 'execution_run', runId } } : {}),
    } });
    for (const listener of socket.listeners('update')) listener(update);
    for (const listener of socket.listenersAny()) listener('update', update);
}

function pausedRunsNotice(screen: Awaited<ReturnType<typeof mountPendingSession>>) {
    const notices = () => screen.findAllHostsByTestId('session.exchange-check-in');
    return {
        notices,
        shows: (turns: number) => waitForHomeGovernance(() => {
            expect(notices()).toHaveLength(1);
            expect(screen.getTextContent()).toContain(t('settingsCoordination.checkInBanner.title', { count: turns }));
        }),
        answer: async (control: 'continue' | 'continue_more' | 'stop') => {
            await act(async () => { invokeTestInstanceHandler(screen.findByTestId(`session.exchange-check-in.${control}`), 'onPress'); });
        },
    };
}

it('asks about each paused exchange in turn at the composer of a chat opened after its Runs paused', async () => {
    heldPausedRoots = ['first-root', 'second-root', 'chat-root'];
    pausedControls.length = 0;
    openPausedRunsSession({ pendingCount: 1 });
    const screen = await mountPendingSession(pausedRunsId);
    const { notices, shows, answer } = pausedRunsNotice(screen);
    try {
        await shows(5);
        await waitForHomeGovernance(() => expect(pendingReadPaths.filter(path => path.startsWith(`/v2/sessions/${pausedRunsId}/`)).sort()).toEqual([
            ...pausedRunIds.map(runId => `/v2/sessions/${pausedRunsId}/execution-runs/${runId}/pending`), `/v2/sessions/${pausedRunsId}/pending`,
        ]));
        await shows(5);
        await answer('continue');
        await waitForHomeGovernance(() => expect(pausedControls).toHaveLength(1));
        await act(async () => { deliverPausedRunsUpdate(1); });
        // The Run whose exchange was held first comes first, whichever queue was read first.
        await shows(7);
        await answer('continue_more');
        await waitForHomeGovernance(() => expect(pausedControls).toHaveLength(2));
        await act(async () => { deliverPausedRunsUpdate(2, 'run-second'); });
        await shows(6);
        await answer('stop');
        await waitForHomeGovernance(() => expect(pausedControls).toHaveLength(3));
        await act(async () => { deliverPausedRunsUpdate(3, 'run-first'); });
        await waitForHomeGovernance(() => expect(storage.getState().sessionPending[pausedRunsId]?.messages).toEqual([]));
        expect(notices()).toHaveLength(0);
        expect(pausedControls).toEqual([['chat-root', 'continue'], ['second-root', 'continue_more_10'], ['first-root', 'stop']]);
    } finally {
        await screen.unmount();
    }
});

/** What a reload leaves: nothing of this Session in the store until the Home's rows are read again. */
function forgetPausedRuns() {
    storage.setState(state => {
        const { [pausedRunsId]: _pending, ...sessionPending } = state.sessionPending;
        const { [pausedRunsId]: _session, ...sessions } = state.sessions;
        return { ...state, sessionPending, sessions };
    });
}

it.each(['at once', 'after a reload'] as const)('continues the exchange that is still paused when the other one was stopped, %s', async when => {
    heldPausedRoots = ['first-root', 'second-root'];
    pausedControls.length = 0;
    forgetPausedRuns();
    openPausedRunsSession({ pendingCount: 0 });
    let screen = await mountPendingSession(pausedRunsId);
    try {
        await pausedRunsNotice(screen).shows(7);
        await pausedRunsNotice(screen).answer('stop');
        await waitForHomeGovernance(() => expect(pausedControls).toEqual([['second-root', 'stop']]));
        if (when === 'after a reload') {
            await screen.unmount();
            forgetPausedRuns();
            openPausedRunsSession({ pendingCount: 0 });
            screen = await mountPendingSession(pausedRunsId);
        } else await act(async () => { deliverPausedRunsUpdate(4, 'run-second'); });
        await pausedRunsNotice(screen).shows(6);
        await pausedRunsNotice(screen).answer('continue');
        await waitForHomeGovernance(() => expect(pausedControls).toEqual([['second-root', 'stop'], ['first-root', 'continue']]));
    } finally {
        await screen.unmount();
    }
});

it('keeps a pressed button with the exchange it was pressed for when the next notice takes its place', async () => {
    heldPausedRoots = ['first-root', 'second-root'];
    pausedControls.length = 0;
    forgetPausedRuns();
    openPausedRunsSession({ pendingCount: 0 });
    let answerControl = () => {};
    pausedControlAnswer = new Promise(resolve => { answerControl = resolve; });
    const screen = await mountPendingSession(pausedRunsId);
    const { shows, answer } = pausedRunsNotice(screen);
    try {
        await shows(7);
        await answer('stop');
        await waitForHomeGovernance(() => expect(pausedControls).toEqual([['second-root', 'stop']]));
        // The stopped row leaves before the Home has answered the press.
        await act(async () => { deliverPausedRunsUpdate(5, 'run-second'); });
        await shows(6);
        await act(async () => { answerControl(); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('session.exchange-check-in.continue')?.props.disabled).not.toBe(true));
        // The late answer belongs to the stopped exchange: this one is still asked about.
        await shows(6);
        await answer('continue');
        await waitForHomeGovernance(() => expect(pausedControls).toEqual([['second-root', 'stop'], ['first-root', 'continue']]));
    } finally {
        answerControl();
        pausedControlAnswer = Promise.resolve();
        await screen.unmount();
    }
});

it('offers a person who may only look no check-in of a Run', async () => {
    heldPausedRoots = ['first-root'];
    const { access, accessLevel } = createSessionFixture({ accessLevel: 'view', canApprovePermissions: false });
    openPausedRunsSession({ access, accessLevel });
    const before = pendingReadPaths.length;
    const screen = await mountPendingSession(pausedRunsId);
    try {
        await act(async () => { await sync.fetchPendingMessages(pausedRunsId, undefined, { kind: 'execution_run', runId: 'run-first' }); });
        expect(storage.getState().sessionPending[pausedRunsId]?.messages.map(row => row.localId)).toContain('held-first-root');
        await flushHookEffects();
        expect(screen.findAllHostsByTestId('session.exchange-check-in')).toHaveLength(0);
        // Only the read asked for above: nobody else looks for what this person can't answer.
        expect(pendingReadPaths.slice(before).filter(path => path.includes('/execution-runs/'))).toHaveLength(1);
    } finally {
        await screen.unmount();
    }
});

it('keeps late markers out of held rows, then includes them on a retained revisit with zero reads', async () => {
    const id = revisitId;
    const serverId = runtime.serverId;
    storage.getState().applySessions([createSessionFixture({ id, serverId, seq: 3, encryptionMode: 'plain' })]);
    await expect(sync.ensureSessionVisibleForMessageRoute(id, {
        serverId, forceRefresh: true, includeTurnsProjection: false, awaitMessageHydration: true,
    }))
        .resolves.toMatchObject({ kind: 'available' });
    expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true);
    expect(storage.getState().sessions[id]?.sessionTurns).toBeUndefined();
    const body = <SessionDestinationBody />;
    const navigation = { push: () => {}, replace: () => {}, back: () => {} };
    const ref = { kind: 'session' as const, params: { id, serverId } };
    let observeCommit: (() => void) | undefined;
    const tab = (shown: boolean) => <React.Profiler id={id} onRender={() => observeCommit?.()}>
        <DestinationInstanceHost tabId={id} ref={ref}
            pathname={`/session/${id}`} focused={shown} visible={shown} navigation={navigation}>
            {body}
        </DestinationInstanceHost>
    </React.Profiler>;
    legendViewport.renderAllRows = true;
    const screen = await renderScreen(tab(true), { wrapper: runtime.Wrapper });
    try {
        expect(screen.getTextContent()).toContain('Marker prompt');
        expect(screen.findAllHostsByTestId('transcript-turn-duration')).toHaveLength(0);
        await act(async () => {
            revisitTurnRead.resolve();
            await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(screen.findAllHostsByTestId('transcript-turn-duration')).toHaveLength(0);
        await screen.update(tab(false));
        expect(getSessionSurfaceVisibilitySnapshot().visibleSessionIds).not.toContain(id);
        expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true);
        expect(storage.getState().sessions[id]?.sessionTurns?.turns).toHaveLength(1);
        const readsBeforeRevisit = revisitReads.length;
        let firstRevisitMarkerCount: number | undefined;
        const revealCommits: Array<{ visible: boolean; rows: boolean; markers: number }> = [];
        const readCommit = () => ({
            visible: screen.findHostByTestId(`session-view-retained-surface:${id}`)?.props.pointerEvents === 'auto',
            rows: screen.getTextContent().includes('Marker prompt'),
            markers: screen.findAllHostsByTestId('transcript-turn-duration').length,
        });
        const hiddenCommit = readCommit();
        observeCommit = () => {
            const commit = readCommit();
            revealCommits.push(commit);
            if (firstRevisitMarkerCount === undefined && commit.visible && commit.rows) {
                firstRevisitMarkerCount = commit.markers;
            }
        };
        await screen.update(tab(true));
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(revisitReads.slice(readsBeforeRevisit)).toEqual([]);
        expect.soft(firstRevisitMarkerCount, JSON.stringify({ hiddenCommit, revealCommits })).toBe(1);
        expect(screen.findAllHostsByTestId('transcript-turn-duration')).toHaveLength(1);
    } finally {
        await screen.unmount();
        legendViewport.renderAllRows = false;
    }
});

function coldMarkerTab(id: string, seq: number) {
    const serverId = runtime.serverId;
    storage.getState().applyServerScopedSessionListRows(serverId, [
        createSessionListRenderableSessionFixture({ id, serverId, seq }),
    ], { source: 'rowOnly', mode: 'append' });
    return <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId } }}
        pathname={`/session/${id}`} focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
        <SessionDestinationBody />
    </DestinationInstanceHost>;
}

it('shows a duration in a jumped historical window only when its closing anchor pages in', async () => {
    const id = jumpId;
    legendViewport.renderAllRows = true;
    const screen = await renderScreen(coldMarkerTab(id, 50), { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Tail reply'));
        const target = { kind: 'seq', seq: 1 } as const;
        await act(async () => {
            await expect(sync.loadTargetWindowMessages(id, target, { limit: 1 }))
                .resolves.toMatchObject({ status: 'loaded', targetPresent: true, hasMoreNewer: true });
        });
        expect(screen.getTextContent()).toContain('Marker prompt');
        expect(screen.getTextContent()).not.toContain('Closing reply');
        expect(screen.findAllHostsByTestId('transcript-turn-duration')).toHaveLength(0);
        await act(async () => {
            await expect(sync.loadTargetWindowMessages(id, target, { limit: 1, direction: 'newer' }))
                .resolves.toMatchObject({ status: 'loaded', rawSeqs: [3] });
        });
        expect(screen.getTextContent()).toContain('Closing reply');
        expect(screen.findAllHostsByTestId('transcript-turn-duration')).toHaveLength(1);
    } finally {
        await screen.unmount();
        legendViewport.renderAllRows = false;
    }
});

it.each([
    { language: 'en', expected: 'Worked for 4s' },
    { language: 'de', expected: 'Gearbeitet: 4 s' },
])('shows a usage-limited turn’s failure duration in $language when the terminal row was absorbed by the reducer', async ({ language, expected }) => {
    await preloadTranslationsForSettings(language);
    setPreferredLanguageFromSettings(language);
    legendViewport.renderAllRows = true;
    const screen = await renderScreen(coldMarkerTab(failedId, 3), { wrapper: runtime.Wrapper });
    try {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Marker reply'));
        expect(storage.getState().sessionMessages[failedId]?.latestNonRenderableMessageSeq).toBe(3);
        expect(screen.getTextContent()).toContain(expected);
        expect(screen.getTextContent()).not.toContain('Stopped after');
    } finally {
        await screen.unmount();
        legendViewport.renderAllRows = false;
        setPreferredLanguageFromSettings('en');
    }
});

it('muse.experience.pc14 keeps a settled Session idle for 60 seconds without timers or requests', async () => {
    installShippedNativeFrameScheduler();
    const id = 'idle-session';
    storage.getState().applySessions([createSessionFixture({ id, serverId: runtime.serverId, seq: 4, encryptionMode: 'plain' })]);
    await sync.ensureSessionVisibleForMessageRoute(id, { serverId: runtime.serverId, hydrateMessages: false });
    vi.useFakeTimers();
    const census = installTimerCensus(stack => stack);
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    try {
        screen = await renderScreen(<DestinationInstanceHost tabId={id}
            ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }} pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionDestinationBody />
        </DestinationInstanceHost>, { wrapper: runtime.Wrapper });
        await act(async () => {
            await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
            await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
        });
        // Initial mount owns finite retention/viewed/persistence/prefetch/socket-release
        // callbacks. Drain that existing cohort once; no timers are excluded from idle counts.
        await flushHookEffects({ cycles: 3, turns: 3, advanceTimersMs: 20 });
        const physicalSocket = [...physicalSockets].find(socket => socket.connected);
        expect(physicalSocket).toBeDefined();
        const beforeSocketControl = socketRequests.length;
        physicalSocket!.emit('muse.experience.pc14.counter-control');
        expect(socketRequests.slice(beforeSocketControl)).toEqual(['muse.experience.pc14.counter-control']);
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(census.read()).toEqual([]);
        expect(storage.getState().sessionMessages[id]!.messageIdsOldestFirst).toHaveLength(3);
        expect(screen.findAllByType(ChatList)).toHaveLength(1);
        expect(screen.getTextContent()).toContain('Turn 1');
        const fires = census.readFires();
        const pendingAtIdle = census.read();
        const requests = { http: httpRequests.length, machine: machineRequests.length, socket: socketRequests.length };
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(census.readFires(), JSON.stringify({ pendingAtIdle, pendingAfterIdle: census.read(), requests: {
            http: httpRequests.slice(requests.http), machine: machineRequests.slice(requests.machine), socket: socketRequests.slice(requests.socket),
        } })).toEqual(fires);
        expect({ http: httpRequests.length, machine: machineRequests.length, socket: socketRequests.length }).toEqual(requests);
    } finally {
        await screen?.unmount();
        census.stop();
        vi.useRealTimers();
    }
});

it('reads one page per ordinary or Voice Session open and preserves a warm reopen probe', async () => {
    reads.length = 0;
    installShippedNativeFrameScheduler();
    for (const [id, expectedReads] of [['ordinary-open', 1], ['voice-open', 1], ['ordinary-open', 2]] as const) {
        // The live report's shell hint was ahead of its main transcript frontier.
        // An admission-triggered re-open must not manufacture another tail read.
        const session = createSessionFixture({ id, serverId: runtime.serverId, seq: 4, encryptionMode: 'plain' });
        if (id === 'voice-open') session.metadata = { ...session.metadata, ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }) };
        storage.getState().applySessions([session]);
        await expect(sync.ensureSessionVisibleForMessageRoute(id, {
            serverId: runtime.serverId, hydrateMessages: false,
        })).resolves.toMatchObject({ kind: 'available' });
        const screen = await renderScreen(<DestinationInstanceHost tabId={id}
            ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionDestinationBody />
        </DestinationInstanceHost>, { wrapper: runtime.Wrapper });
        try {
            await act(async () => {
                await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
                await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
            });
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(reads.filter(path => path.startsWith(`/v1/sessions/${id}/messages`))).toHaveLength(expectedReads);
        } finally { await screen.unmount(); }
    }
    expect(reads).toHaveLength(3);
});

it('renders only its focus readers when its retained Session tab is hidden and shown again', async () => {
    installShippedNativeFrameScheduler();
    const id = 'retained-switch';
    storage.getState().applySessions([createSessionFixture({ id, serverId: runtime.serverId, seq: 4, encryptionMode: 'plain' })]);
    await sync.ensureSessionVisibleForMessageRoute(id, { serverId: runtime.serverId, hydrateMessages: false });
    const counts = createCommittedFiberRenderCounter();
    let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
    const navigation = { push: () => {}, replace: () => {}, back: () => {} };
    const ref = { kind: 'session' as const, params: { id, serverId: runtime.serverId } };
    // The workspace's retained tab host keeps its body element: a tab switch flips only these two facts.
    const body = <SessionDestinationBody />;
    const tab = (shown: boolean) => <React.Profiler id="session-tab" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
        <DestinationInstanceHost tabId={id} ref={ref} pathname={`/session/${id}`} focused={shown} visible={shown} navigation={navigation}>
            {body}
        </DestinationInstanceHost>
    </React.Profiler>;
    const screen = await renderScreen(tab(true), { wrapper: runtime.Wrapper });
    try {
        await act(async () => {
            await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
            await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(screen.getTextContent()).toContain('Turn 1');
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        await screen.update(tab(false));
        await flushHookEffects({ cycles: 2, turns: 2 });
        // Hidden: the Session's demand withdraws (no visible or focused surface claims it).
        expect(getSessionSurfaceVisibilitySnapshot()).toMatchObject({ focusedSessionId: null, visibleSessionIds: [] });
        await screen.update(tab(true));
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(getSessionSurfaceVisibilitySnapshot()).toMatchObject({ focusedSessionId: id, visibleSessionIds: [id] });
        counts.stop();
        expect(screen.getTextContent()).toContain('Turn 1');
        const renders = counts.read().renders;
        const total = [...renders.values()].reduce((sum, count) => sum + count, 0);
        const summary = JSON.stringify(Object.fromEntries([...renders].sort((a, b) => b[1] - a[1])));
        // Focus reaches the Session view's readers, not the view: its loaded frame, the cockpit
        // around it and the side rail draw nothing from a hide or show (a tab switch).
        expect(renders.get('ManagedWorkspaceStartScope') ?? 0, summary).toBe(0);
        expect(renders.get('SessionViewLoaded') ?? 0, summary).toBe(0);
        expect(renders.get('RightSidebarActionRailView') ?? 0, summary).toBe(0);
        expect(renders.get('SessionCockpitPanePresentationBoundary') ?? 0, summary).toBe(0);
        // The transcript list draws nothing from focus: only its focus-reading leaves (Find, Next landing, row
        // content demand) render, never the list or its renderer.
        expect(counts.read().commitsFor(ChatListInternal), summary).toBe(0);
        expect(renders.get('ChatListContent') ?? 0, summary).toBe(0);
        expect(renders.get('LegendListTranscriptRendererInner') ?? 0, summary).toBe(0);
        // Presence reaches the composer, the Session body, its header and the pane hosts by subscription:
        // none of them draws anything from a hide or show.
        expect(renders.get('SessionHeaderSlot') ?? 0, summary).toBe(0);
        expect(counts.read().commitsFor(SessionDestinationBody), summary).toBe(0);
        expect(counts.read().commitsFor(PaneColumnsHost), summary).toBe(0);
        // Find follows eligibility by subscription; the header carries its test IDs at their own nodes; the
        // destination chrome and Session scope keep their elements; a Session's atmosphere glass draws nothing
        // from visibility.
        for (const name of ['TranscriptFindSurface', 'TranscriptFindProvider', 'ChatFindSeedHost', 'SessionPaneHeaderBand',
            'DetailsTabHeader2', 'DestinationNavigationChrome', 'SessionViewerDestinationScope', 'SessionBoardControllerProvider', 'GlassSurface2']) {
            expect(renders.get(name) ?? 0, `${name} ${summary}`).toBe(0);
        }
        // HEAD before W5: ~564 (A/B arm); W5: 434; transcript list: 393; composer, body and pane hosts: 159;
        // Find, header, destination chain, atmosphere glass: 90. What remains draws from focus or visibility
        // (test IDs, display/inert, the atmosphere stage), is a null leaf that runs focus-gated effects, or is
        // this harness's wrapper; see P03-UI-RESIDUALS.
        // Since then, measured 105: focus readers that did not exist yet, each drawn once per hide and per show (the
        // review suggestion, header Task links and their provider, the header menu's demand, the pending pill, the
        // composer corner, route hydration, the presented list and the Inbox summary).
        // Measured 113: the Work list's selection and stop providers below its sources, once each per hide and show;
        // nothing that reads them draws.
        // 8ecc2f1f873 added WorkTasksPressProvider. It draws twice with SessionWorkSourcesProvider.
        // SessionSurfacePaneUrlSync (ba4193031e5) also reads presence before its parent draws.
        expect(total, summary).toBeLessThan(118);
    } finally {
        await screen.unmount();
    }
});

const NO_COCKPIT_CATALOG: SessionCockpitChromeRegistration['catalog'] = [];
const closedCockpitColumn = () => ({ present: false, visible: false, available: false, setVisible: () => {} });
/** The phone's shown Session registers the bottom cockpit chrome; another Session's show replaces it. */
function CockpitChromeRegistrar(props: Readonly<{ initialSessionId: string; serverId: string; show: { current: (sessionId: string) => void } }>) {
    const register = useSessionCockpitChromeRegister();
    const [sessionId, setSessionId] = React.useState(props.initialSessionId);
    props.show.current = setSessionId;
    // A Session screen offers its Terminal tab unless told otherwise (SessionCockpitSurfaceScreen), so the shown
    // Session's registration differs from this view's own on each switch.
    React.useLayoutEffect(() => register({ sessionId, serverId: props.serverId, activeSurface: 'chat',
        terminalTabAvailable: true, openDetailsTabCount: 0, catalog: NO_COCKPIT_CATALOG, readColumn: closedCockpitColumn,
        switchSurface: () => {} }), [props.serverId, sessionId, register]);
    return null;
}

it('renders nothing of a retained Session view when the phone shows another Session and then this one again', async () => {
    installShippedNativeFrameScheduler();
    const id = 'cockpit-switch';
    storage.getState().applySessions([createSessionFixture({ id, serverId: runtime.serverId, seq: 4, encryptionMode: 'plain' })]);
    await sync.ensureSessionVisibleForMessageRoute(id, { serverId: runtime.serverId, hydrateMessages: false });
    const counts = createCommittedFiberRenderCounter();
    let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
    const view = <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }}
        pathname={`/session/${id}`} focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
        <SessionDestinationBody />
    </DestinationInstanceHost>;
    const show = { current: (_sessionId: string) => {} };
    const screen = await renderScreen(<React.Profiler id="session-tab" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
        <SessionCockpitChromeRegistryProvider>
            <CockpitChromeRegistrar initialSessionId={id} serverId={runtime.serverId} show={show} />
            {view}
        </SessionCockpitChromeRegistryProvider>
    </React.Profiler>, { wrapper: runtime.Wrapper });
    try {
        await act(async () => {
            await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
            await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(screen.getTextContent()).toContain('Turn 1');
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        // A rail switch: the other Session's screen takes the cockpit chrome, then this one takes it back.
        await act(async () => { show.current('other-session'); });
        await flushHookEffects({ cycles: 2, turns: 2 });
        await act(async () => { show.current(id); });
        await flushHookEffects({ cycles: 2, turns: 2 });
        counts.stop();
        const renders = counts.read().renders;
        const summary = JSON.stringify(Object.fromEntries([...renders].sort((a, b) => b[1] - a[1])));
        // The chrome names the shown Session. This view reads only whether it is its own (and acts through it on a
        // tap), so its frame and everything under it draw nothing. HEAD before: the frame, its body and pane
        // drivers re-rendered on both registrations (~1.1-1.6k renders per Android switch-back).
        expect([...renders].filter(([name]) => /^SessionViewLoadedFrame\d*$/.test(name)), summary).toEqual([]);
        const viewRenders = [...renders].filter(([name]) => name !== 'CockpitChromeRegistrar');
        expect(viewRenders.reduce((sum, [, count]) => sum + count, 0), summary).toBe(0);
    } finally {
        await screen.unmount();
    }
});

it('a turn\'s thinking and status writes draw only the leaves that show them, not the Session view', async () => {
    installShippedNativeFrameScheduler();
    const id = 'turn-status-writes';
    storage.getState().applySessions([createSessionFixture({ id, serverId: runtime.serverId, seq: 4, encryptionMode: 'plain' })]);
    await sync.ensureSessionVisibleForMessageRoute(id, { serverId: runtime.serverId, hydrateMessages: false });
    const counts = createCommittedFiberRenderCounter();
    let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
    const screen = await renderScreen(<React.Profiler id="session-tab" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }} pathname={`/session/${id}`}
            focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionDestinationBody />
        </DestinationInstanceHost>
    </React.Profiler>, { wrapper: runtime.Wrapper });
    try {
        await act(async () => {
            await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
            await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        readRoot = readTestRendererRoot(screen.tree.root);
        const now = Date.now();
        // One turn's Session-row writes: thinking on, turn started, thinking off, turn completed.
        const writes: Record<string, unknown>[] = [
            { thinking: true, thinkingAt: now },
            { latestTurnStatus: 'started', latestTurnStatusObservedAt: now + 1 },
            { thinking: false, thinkingAt: now + 2 },
            { latestTurnStatus: 'completed', latestTurnStatusObservedAt: now + 3 },
        ];
        counts.start();
        for (const patch of writes) {
            await act(async () => {
                const current = storage.getState().sessions[id]!;
                storage.getState().applySessions([{ ...current, ...patch } as typeof current]);
            });
            await flushHookEffects({ cycles: 2, turns: 2 });
        }
        counts.stop();
        const renders = counts.read().renders;
        const total = [...renders.values()].reduce((sum, count) => sum + count, 0);
        const summary = JSON.stringify(Object.fromEntries([...renders].sort((a, b) => b[1] - a[1]).slice(0, 20)));
        // HEAD before: 179–215 renders per write, ~790 for these four (the Session view, the Board owner, the cockpit
        // pane and their subtrees). Now each write reaches only its readers: the header status leaf, the composer's
        // runtime source, the transcript's thinking row and the viewed-read leaf (measured 155 for the four).
        expect(renders.get('SessionBoardControllerRuntimeOwner') ?? 0, summary).toBe(0);
        expect(renders.get('SessionBoardControllerOwner') ?? 0, summary).toBe(0);
        expect(renders.get('SessionPageTabs') ?? 0, summary).toBe(0);
        expect(total, summary).toBeLessThanOrEqual(200);
    } finally {
        await screen.unmount();
    }
});

it('renders nothing of the Session view when a turn reports its usage', async () => {
    installShippedNativeFrameScheduler();
    const id = 'usage-write';
    storage.getState().applySessions([createSessionFixture({ id, serverId: runtime.serverId, seq: 4, encryptionMode: 'plain' })]);
    await sync.ensureSessionVisibleForMessageRoute(id, { serverId: runtime.serverId, hydrateMessages: false });
    const counts = createCommittedFiberRenderCounter();
    let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
    const screen = await renderScreen(<React.Profiler id="session-tab" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }} pathname={`/session/${id}`}
            focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionDestinationBody />
        </DestinationInstanceHost>
    </React.Profiler>, { wrapper: runtime.Wrapper });
    try {
        await act(async () => {
            await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
            await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        // Each usage report of a streamed turn rewrites the Session row's latestUsage. Its readers follow the
        // usage owner (useSessionUsage); the Session view body and everything under it draw nothing from it.
        for (const contextSize of [15, 30, 45]) {
            await act(async () => {
                const current = storage.getState().sessions[id]!;
                storage.getState().applySessions([{ ...current, latestUsage: { inputTokens: contextSize, outputTokens: 5,
                    cacheCreation: 0, cacheRead: 0, contextSize } }]);
            });
            await flushHookEffects({ cycles: 2, turns: 2 });
        }
        counts.stop();
        const renders = counts.read().renders;
        const summary = JSON.stringify(Object.fromEntries([...renders].sort((a, b) => b[1] - a[1]).slice(0, 15)));
        // HEAD before: ~185 renders per write (the Session body and its whole subtree).
        expect([...renders.values()].reduce((sum, count) => sum + count, 0), summary).toBe(0);
    } finally {
        await screen.unmount();
    }
});

it('a Session switch inside one workspace tab mounts the new Session view once, under the chrome it keeps', async () => {
    installShippedNativeFrameScheduler();
    const [first, second] = ['switch-first', 'switch-second'];
    storage.getState().applySessions([first, second].map(id => createSessionFixture({ id, serverId: runtime.serverId, seq: 4, encryptionMode: 'plain' })));
    for (const id of [first, second]) await sync.ensureSessionVisibleForMessageRoute(id, { serverId: runtime.serverId, hydrateMessages: false });
    const counts = createCommittedFiberRenderCounter();
    let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
    const navigation = { push: () => {}, replace: () => {}, back: () => {} };
    // A tab-local navigation retargets the Session address while preserving its outer scope.
    const body = <SessionDestinationBody />;
    const tab = (id: string) => <React.Profiler id="session-tab" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
        <DestinationInstanceHost tabId="preview-tab" ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }}
            pathname={`/session/${id}`} focused visible navigation={navigation}>
            {body}
        </DestinationInstanceHost>
    </React.Profiler>;
    const loaded = async (id: string) => act(async () => {
        await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[id]?.isLoaded).toBe(true));
        await waitForHomeGovernance(() => expect(hasCurrentSessionTurnsProjection(storage.getState().sessions[id] ?? {})).toBe(true));
    });
    const screen = await renderScreen(tab(first), { wrapper: runtime.Wrapper });
    try {
        await loaded(first);
        await flushHookEffects({ cycles: 3, turns: 3 });
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        await screen.update(tab(second));
        await loaded(second);
        await flushHookEffects({ cycles: 3, turns: 3 });
        counts.stop();
        expect(screen.getTextContent()).toContain('Turn 1');
        const { mounts } = counts.read();
        const summary = JSON.stringify(Object.fromEntries([...mounts].sort((a, b) => b[1] - a[1]).slice(0, 40)));
        // The Board, composer and transcript reset once for a new Session. The Home binding and tab chrome survive.
        for (const name of ['SessionDestinationBody', 'SessionViewLoaded', 'ChatListContent']) {
            expect(mounts.get(name) ?? 0, `${name} ${summary}`).toBe(1);
        }
        for (const name of ['SessionViewerDestinationScope', 'DestinationInstanceHost', 'DestinationNavigationChrome', 'HeaderActionsScope']) {
            expect(mounts.get(name) ?? 0, `${name} ${summary}`).toBe(0);
        }
    } finally {
        await screen.unmount();
    }
});

async function saveOtherHome() {
    const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    return upsertServerProfile({ serverUrl: 'https://other-session-home.test', name: 'Second Home', source: 'manual' });
}

async function signInTo(home: Awaited<ReturnType<typeof saveOtherHome>>) {
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const write = await TokenStorage.setCredentialsForServerUrlWithRollback(home.serverUrl, { serverId: home.id }, runtime.credentials);
    if (!write) throw new Error('The second Home could not be signed in');
    return write;
}

function listSessionOnHomes(id: string, serverIds: readonly string[]) {
    storage.setState(state => ({ ordinarySessionListMembershipByServerId: {
        ...state.ordinarySessionListMembershipByServerId,
        ...Object.fromEntries(serverIds.map(serverId => [serverId, [...state.ordinarySessionListMembershipByServerId[serverId] ?? [], id]])),
    } }));
}

it.each([
    { route: 'main', known: 'two Homes' },
    { route: 'main', known: 'no Home' },
    { route: 'details', known: 'two Homes' },
    { route: 'details', known: 'no Home' },
] as const)('asks which Home on the $route route of a bare address $known may hold, and reads nothing before the choice', async ({ route, known }) => {
    installShippedNativeFrameScheduler();
    const { SessionDetailsDestinationBody } = await import('./SessionDetailsDestinationBody');
    const other = await saveOtherHome();
    const otherSignIn = await signInTo(other);
    const id = `unclear-home-${route}-${known === 'no Home' ? 'none' : 'two'}`;
    coldOpenId = id;
    coldOpenRequests.length = 0;
    coldOpenRead = createDeferred<void>();
    coldOpenRead.resolve();
    serveColdTranscriptInBatch = true;
    if (known === 'two Homes') listSessionOnHomes(id, [runtime.serverId, other.id]);
    const sessionReads = () => [...coldOpenRequests, ...httpRequests.filter(request => new URL(request).pathname.includes(id))];
    const navigation = { push: () => {}, replace: vi.fn(), back: () => {} };
    const body = route === 'main' ? <SessionDestinationBody /> : <SessionDetailsDestinationBody />;
    const tab = (serverId?: string) => <DestinationInstanceHost tabId={`${id}-tab`}
        ref={{ kind: route === 'main' ? 'session' : 'sessionDetails', params: { id, ...(serverId ? { serverId } : {}) } }}
        pathname={route === 'main' ? `/session/${id}` : `/session/${id}/details`} focused visible navigation={navigation}>
        {body}
    </DestinationInstanceHost>;
    const screen = await renderScreen(tab(), { wrapper: runtime.Wrapper });
    try {
        const chooser = () => screen.findByTestId('session-home-chooser');
        await act(async () => { await waitForHomeGovernance(() => expect(chooser() !== null || sessionReads().length > 0).toBe(true)); });
        await flushHookEffects({ cycles: 5, turns: 5 });
        expect.soft(chooser()).not.toBeNull();
        expect(sessionReads()).toEqual([]);
        expect(navigation.replace).not.toHaveBeenCalled();
        // The choice names the Home in the tab's address; only then is the Session read.
        await screen.update(tab(runtime.serverId));
        await act(async () => { await waitForHomeGovernance(() => expect(sessionReads()).not.toEqual([])); });
        expect(chooser()).toBeNull();
    } finally {
        await screen.unmount();
        await otherSignIn.rollback();
    }
});

it.each(['no Home', 'the signed-out Home'] as const)('opens a bare address on the Home the person signed in to without a question, unless a list says otherwise (%s)', async (known) => {
    installShippedNativeFrameScheduler();
    // The Home a build saves by itself: never signed in to.
    const builtIn = await saveOtherHome();
    const id = `one-sign-in-${known === 'no Home' ? 'none' : 'listed'}`;
    coldOpenId = id;
    coldOpenRequests.length = 0;
    coldOpenRead = createDeferred<void>();
    coldOpenRead.resolve();
    serveColdTranscriptInBatch = true;
    if (known === 'the signed-out Home') listSessionOnHomes(id, [builtIn.id]);
    const sessionReads = () => [...coldOpenRequests, ...httpRequests.filter(request => new URL(request).pathname.includes(id))];
    const seen = { questions: 0, readsBeforeHome: 0 };
    const replace = vi.fn((_href: unknown) => { seen.readsBeforeHome = sessionReads().length; });
    const navigation = { push: () => {}, replace, back: () => {}, isFocused: () => true };
    const body = <SessionDestinationBody />;
    const tab = (serverId?: string) => <DestinationInstanceHost tabId={`${id}-tab`} ref={{ kind: 'session', params: { id, ...(serverId ? { serverId } : {}) } }}
        pathname={`/session/${id}`} focused visible navigation={navigation}>
        {body}
    </DestinationInstanceHost>;
    const screen = await renderScreen(tab(), { wrapper: runtime.Wrapper });
    const ask = () => { if (screen.findByTestId('session-home-chooser')) seen.questions += 1; };
    try {
        ask();
        await act(async () => { await waitForHomeGovernance(() => { ask(); expect(replace).toHaveBeenCalled(); }); });
        const home = known === 'no Home' ? runtime.serverId : builtIn.id;
        expect(replace.mock.calls).toEqual([[`/session/${id}?serverId=${home}`]]);
        if (known === 'the signed-out Home') return;
        await screen.update(tab(home));
        await act(async () => { await waitForHomeGovernance(() => { ask(); expect(screen.getTextContent()).toContain('Turn 1'); }); });
        expect(seen).toEqual({ questions: 0, readsBeforeHome: 0 });
        expect(httpRequests.filter(request => request.startsWith(builtIn.serverUrl) && request.includes(id))).toEqual([]);
    } finally {
        await screen.unmount();
    }
});

it('keeps one drawn Session page after committing the Home of a bare address', async () => {
    installShippedNativeFrameScheduler();
    const id = 'late-home';
    coldOpenId = id;
    coldOpenRequests.length = 0;
    coldOpenRead = createDeferred<void>();
    coldOpenRead.resolve();
    serveColdTranscriptInBatch = true;
    // Several Homes are saved, and a Session list says which one holds the bare address.
    await saveOtherHome();
    listSessionOnHomes(id, [runtime.serverId]);
    expect(createSessionRouteServerScope({ id }, storage.getState(), { homeServerIds: listSessionRouteHomeServerIds() }).serverId).toBe(runtime.serverId);
    const counts = createCommittedFiberRenderCounter();
    let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
    const navigation = { push: () => {}, replace: vi.fn(), back: () => {}, isFocused: () => true };
    const body = <SessionDestinationBody />;
    const tab = (serverId?: string, focused = true) => <React.Profiler id="session-tab" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
        <DestinationInstanceHost tabId="late-home-tab" ref={{ kind: 'session', params: { id, ...(serverId ? { serverId } : {}) } }}
            pathname={`/session/${id}`} focused={focused} visible={focused} navigation={navigation}>
            {body}
        </DestinationInstanceHost>
    </React.Profiler>;
    const screen = await renderScreen(tab(), { wrapper: runtime.Wrapper });
    try {
        expect(screen.findByTestId('session-home-chooser')).toBeNull();
        await act(async () => {
            await waitForHomeGovernance(() => expect(navigation.replace.mock.calls).toEqual([[`/session/${id}?serverId=${runtime.serverId}`]]));
        });
        expect([...coldOpenRequests, ...httpRequests.filter(request => new URL(request).pathname.includes(id))]).toEqual([]);
        expect(screen.findAllByType(SessionDestinationBody)).toHaveLength(0);
        await screen.update(tab(runtime.serverId));
        await act(async () => { await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Turn 1')); });
        expect(screen.findAllByType(SessionDestinationBody)).toHaveLength(1);
        await flushHookEffects({ cycles: 3, turns: 3 });
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        await screen.update(tab(runtime.serverId, false));
        await screen.update(tab(runtime.serverId));
        await flushHookEffects({ cycles: 5, turns: 5 });
        counts.stop();
        expect(screen.getTextContent()).toContain('Turn 1');
        const { mounts } = counts.read();
        const summary = JSON.stringify(Object.fromEntries([...mounts].sort((a, b) => b[1] - a[1]).slice(0, 40)));
        for (const name of ['SessionViewerDestinationScope', 'SessionDestinationBody', 'SessionViewLoaded', 'ChatListContent']) {
            expect(mounts.get(name) ?? 0, `${name} ${summary}`).toBe(0);
        }
    } finally {
        await screen.unmount();
    }
});

it.each([
    { computer: 'is there', known: true, shown: 'Kept on the computer' },
    { computer: 'is no longer open to this person', known: false, shown: 'This conversation is on a computer you can’t use' },
])('opens a stopped Session by its address from a computer that $computer', async ({ known, shown }) => {
    stoppedLinkedMachineKnown = known;
    stoppedLinkedMachineReads.length = 0;
    const answer = createDeferred<void>();
    stoppedLinkedMachineAnswer = answer.promise;
    // A reloaded page holds no Session, no list row and no computer.
    expect(storage.getState().sessions[stoppedLinkedId]).toBeUndefined();
    expect(Object.values(storage.getState().sessionListRowsByServerId).some(rows => rows && stoppedLinkedId in rows)).toBe(false);
    expect(storage.getState().machines['machine-1']).toBeUndefined();

    legendViewport.renderAllRows = true;
    const screen = await mountPendingSession(stoppedLinkedId);
    try {
        // The computer's row arrives late: everything the page reads without it has settled by then.
        await waitForHomeGovernance(() => expect(stoppedLinkedMachineReads).toContainEqual(['machine-1']));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
        answer.resolve();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(shown));
        expect(storage.getState().getSessionTranscriptLoadIssue(stoppedLinkedId)).toEqual(known ? null
            : { kind: 'authority_unavailable', reason: 'session_asleep' });
    } finally {
        answer.resolve();
        stoppedLinkedMachineAnswer = null;
        legendViewport.renderAllRows = false;
        await screen.unmount();
    }
});

it('shows a stopped Session opened by its address once the Home answers for its computer again', async () => {
    stoppedLinkedMachineKnown = true;
    stoppedLinkedMachineReadsFail = true;
    stoppedLinkedMachineAnswer = Promise.resolve();
    legendViewport.renderAllRows = true;
    const screen = await mountPendingSession(stoppedLinkedId);
    try {
        await waitForHomeGovernance(() => expect(storage.getState().getSessionTranscriptLoadIssue(stoppedLinkedId))
            .toMatchObject({ kind: 'read_failed' }));
        stoppedLinkedMachineReadsFail = false;
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Kept on the computer'));
        expect(storage.getState().getSessionTranscriptLoadIssue(stoppedLinkedId)).toBeNull();
    } finally {
        stoppedLinkedMachineReadsFail = false;
        stoppedLinkedMachineAnswer = null;
        legendViewport.renderAllRows = false;
        await screen.unmount();
    }
});
