import * as React from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { createWorkflowRunRoute } from '@happier-dev/protocol/workflows/workflowRunRouteV1';
import { PiecePicture } from '@happier-dev/plugin-ui/presentation';
import { act, createDeferred, pressTestInstanceAsync, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { navigate } }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const dimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
    const native = await createReactNativeWebMock({ useWindowDimensions: () => dimensions });
    return { ...native, Dimensions: { ...native.Dimensions, get: () => dimensions } };
});
// Only the Home's HTTP leaves the real path.
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { disconnectActiveServerConnection, switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { useActiveServerAccountScopeLifetime } = await import('@/sync/store/hooks');
const { useClaimedTaskGroups } = await import('@/components/work/status/useClaimedTaskGroups');
const { WorkflowAssignmentToday } = await import('./WorkflowAssignmentToday');
const { resetWorkflowLibraryReadsForTests } = await import('../library/workflowLibraryReads');

const runsRoute = '/v3/automations/runs/workflow-storage';
const workflowId = '11111111-1111-4111-8111-111111111111';
const triggerIds = ['new-issue'];
const previous = storage.getState();
const applied = getAppliedActiveServerSnapshot();
const available = isAppliedActiveServerRuntimeAvailable();
let serverId: string;
const runs = (count: number, offset = 0) => ({ runs: Array.from({ length: count }, (_, index) => createWorkflowRunSummaryFixture({
    id: `run-${offset + index}`, ownerAccountId: 'account-a', state: 'running', createdAt: new Date().toISOString(),
    origin: { kind: 'automation', automationId: 'factory' } })), acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });

it('reads the exact worker to recover a stopped assignment from a cold Work view', async () => {
    const sessionId = 'stopped-worker';
    const now = Date.now();
    const session = installSessionActionFixture({ homes: home, storage, serverId,
        session: { id: sessionId, active: false, activeAt: now, updatedAt: now,
            latestTurnStatus: 'cancelled', latestTurnStatusObservedAt: now,
            metadata: writeSessionExplicitStopV1ToMetadata({ path: '/repo', host: 'tester.local', homeDir: '/Users/tester',
                machineId: 'machine-1', flavor: 'claude' }, { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: now }) } });
    const route = '/v2/sessions/read-batch';
    home.answer(serverId, '/v2/sessions', { body: { sessions: [], hasNext: false, nextCursor: null } });
    home.answer(serverId, 'POST /v2/sessions/query', { body: { sessions: [], hasNext: false, nextCursor: null } });
    home.answer(serverId, route, { select: input => {
        expect(SessionReadBatchRequestV1Schema.parse(input)).toMatchObject({ sessionIds: [sessionId], includeMessages: false });
        return { body: { results: [{ sessionId, detail: { status: 200, body: createPlainSessionByIdResponseFixture(session) },
            turns: { status: 200, body: { v: 1, sessionId, updatedAt: now, turns: [] } } }] } };
    } });
    storage.setState({ sessions: {}, sessionListRowsByServerId: {} });
    await switchConnectionToActiveServer();
    const overviewRequests = () => home.requestsFor('/v2/sessions').length + home.requestsFor('/v2/sessions/query').length;
    const initialOverviewRequests = overviewRequests();
    const claims = [{ id: 'assignment-run', sessionId }];
    const hook = await renderHook(() => useClaimedTaskGroups(serverId, claims));
    expect(hook.getCurrent().get('assignment-run')).not.toBe('working');
    await waitForHomeGovernance(() => expect(hook.getCurrent().get('assignment-run')).toBe('stopped'));
    const worker = storage.getState().sessions[sessionId];
    expect(worker && readSessionPresentationAgentId(worker)).toBe('claude');
    expect(home.requestsFor(route)).toHaveLength(1);
    expect(overviewRequests()).toBe(initialOverviewRequests);
});

function Page() {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    return accountLifetime && <WorkflowAssignmentToday accountLifetime={accountLifetime} workflowId={workflowId} triggerIds={triggerIds} />;
}

beforeEach(async () => {
    await home.reset();
    await disconnectActiveServerConnection();
    apiSocket.disconnect();
    serverId = await home.addHome({ name: 'Factory Home', serverUrl: 'https://factory.test', accountId: 'account-a' });
    const target = getActiveServerSnapshot();
    const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
    if (!credentials) throw new Error('The factory fixture requires its Home credentials');
    apiSocket.initialize({ endpoint: target.serverUrl, serverId: target.serverId, generation: target.generation, token: credentials.token, credentials }, null);
    publishAppliedActiveServerSnapshot(target);
    storage.setState({ profileScope: { serverId, accountId: 'account-a' } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    home.answer(serverId, '/v1/tasks', { body: { tasks: [] } });
    home.answer(serverId, '/v1/kv/bulk', { body: { values: [] } });
});
afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    resetWorkflowLibraryReadsForTests();
    await disconnectActiveServerConnection();
    apiSocket.disconnect();
    await home.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

it('keeps the count, timeline, and cards while a changed Run is read again', async () => {
    home.answer(serverId, runsRoute, { body: runs(2) });
    const screen = await renderScreen(<Page />);
    const line = () => screen.findByTestId('workflow-assignment-today');
    const words = () => screen.getTextContent(line()!);
    await waitForHomeGovernance(() => expect(line()).not.toBeNull());
    expect(words()).toBe('2 came in today, 0 are done');
    const marks = () => screen.findByType(PiecePicture).props.groups.flatMap((group: { marks: readonly { key: string }[] }) => group.marks);
    const card = (id: string) => screen.findByTestId(`workflow-work-board-card:${id}`);
    expect(marks().map(({ key }: { key: string }) => key).sort()).toEqual(['run-0', 'run-1']);
    expect(screen.findHostByTestId('workflow-work-board:column:working')).not.toBeNull();
    expect(card('run-0')).not.toBeNull();
    expect(card('run-1')).not.toBeNull();
    await pressTestInstanceAsync(card('run-0')!);
    expect(navigate).toHaveBeenCalledWith(createWorkflowRunRoute('run-0', serverId));

    const next = createDeferred<{ body: ReturnType<typeof runs> }>();
    const reads = home.requestsFor(runsRoute).length;
    home.answer(serverId, runsRoute, { select: () => next.promise });
    await act(async () => publishHomeAccountChange(serverId, ['workflow-run:run-2'], {}));
    await waitForHomeGovernance(() => expect(home.requestsFor(runsRoute).length).toBeGreaterThan(reads));
    expect(line()).not.toBeNull();
    expect(words()).toBe('2 came in today, 0 are done');
    expect(marks()).toHaveLength(2);
    expect(card('run-1')).not.toBeNull();
    await act(async () => next.resolve({ body: runs(1, 2) }));
    await waitForHomeGovernance(() => expect(words()).toBe('3 came in today, 0 are done'));
    expect(card('run-2')).not.toBeNull();
    await pressTestInstanceAsync(screen.findByTestId('workflow-work-period:week')!);
    await waitForHomeGovernance(() => expect(words()).toBe('3 came in this week, 0 are done'));
    expect(marks()).toHaveLength(3);
});

it('leaves a missed event without a Run out of the count, picture, and board', async () => {
    const missed = { v: 1, id: 'missed-issue', automationId: 'factory', triggerId: triggerIds[0],
        disposition: 'source_unavailable', observedAt: Date.now(), contentLocked: true, reasonCode: 'noEnabledAssignment' };
    const queries: Record<string, unknown>[] = [];
    home.answer(serverId, runsRoute, { select: input => {
        const request = (input as { request: Record<string, unknown> }).request;
        queries.push(request);
        return { body: { ...runs(1), ...(request.includeTriggerDispositions ? { triggerDispositions: [missed] } : {}) } };
    } });
    const screen = await renderScreen(<Page />);
    const line = () => screen.findByTestId('workflow-assignment-today');
    await waitForHomeGovernance(() => expect(line()).not.toBeNull());
    expect(screen.getTextContent(line()!)).toBe('1 came in today, 0 are done');
    const picture = screen.findByType(PiecePicture);
    expect(picture.props.groups.flatMap((group: { marks: readonly unknown[] }) => group.marks)).toHaveLength(1);
    expect(screen.findByTestId('workflow-work-board-card:run-0')).not.toBeNull();
    expect(screen.findByTestId('workflow-work-board-card:missed-issue')).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toHaveProperty('includeTriggerDispositions');
});

it('reads all 200 running admissions across the Home cursor without opening details or Tasks', async () => {
    const cursors: (string | undefined)[] = [];
    const operations: unknown[] = [];
    home.answer(serverId, runsRoute, { select: input => {
        const { operation, request } = input as { operation: string; request?: { cursor?: string } };
        operations.push(operation);
        const cursor = request?.cursor;
        cursors.push(cursor);
        const offset = Number(cursor ?? 0);
        return { body: { ...runs(50, offset), ...(offset < 150 ? { nextCursor: String(offset + 50) } : {}) } };
    } });
    const screen = await renderScreen(<Page />);
    const line = () => screen.findByTestId('workflow-assignment-today');
    await waitForHomeGovernance(() => expect(line()).not.toBeNull());
    expect(screen.getTextContent(line()!)).toBe('200 came in today, 0 are done');
    const marks = screen.findByType(PiecePicture).props.groups.flatMap((group: { marks: readonly { key: string }[] }) => group.marks);
    expect(new Set(marks.map(({ key }: { key: string }) => key)).size).toBe(200);
    expect(cursors).toEqual([undefined, '50', '100', '150']);
    expect(operations).toEqual(['list', 'list', 'list', 'list']);
    expect(home.requestsFor('/v1/tasks')).toHaveLength(0);
});

it('reopens 200 admissions with no list read and refreshes one pushed Run by ID', async () => {
    const queries: { cursor?: string; runIds?: string[] }[] = [];
    let pushed = false;
    home.answer(serverId, runsRoute, { select: input => {
        const { request } = input as { request: { cursor?: string; runIds?: string[] } };
        queries.push(request);
        if (request.runIds) return { body: runs(1, 200) };
        const offset = Number(request.cursor ?? 0);
        const count = pushed && offset === 150 ? 51 : 50;
        return { body: { ...runs(count, offset), ...(offset < 150 ? { nextCursor: String(offset + 50) } : {}) } };
    } });
    const first = await renderScreen(<Page />);
    const count = (screen: typeof first) => {
        const line = screen.findByTestId('workflow-assignment-today');
        return line && screen.getTextContent(line);
    };
    await waitForHomeGovernance(() => expect(count(first)).toBe('200 came in today, 0 are done'));
    expect(queries).toHaveLength(4);

    await first.unmount();
    const beforeReopen = queries.length;
    const reopened = await renderScreen(<Page />);
    await waitForHomeGovernance(() => expect(count(reopened)).toBe('200 came in today, 0 are done'));
    const reopen = queries.length - beforeReopen;

    const beforePush = queries.length;
    pushed = true;
    await act(async () => publishHomeAccountChange(serverId, ['workflow-run:run-200'], {}));
    await waitForHomeGovernance(() => expect(count(reopened)).toBe('201 came in today, 0 are done'));
    expect({ reopen, push: queries.slice(beforePush).map(query => query.runIds ?? 'unfiltered') }).toEqual({
        reopen: 0,
        push: [['run-200']],
    });
});
