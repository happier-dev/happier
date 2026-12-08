import { afterEach, expect, it, vi } from 'vitest';
// The socket and HTTP adapters are the only substituted system boundaries.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { installWorkflowActionHttpBoundary } from '@/dev/testkit/fixtures/workflowActionHttpBoundary';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { WorkflowActivityLiveFact } from '@/sync/domains/workflows/workflowActivityTypes';
import { WorkflowRunListResultV1Schema, type WorkflowRunListResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { buildDeploymentReceiptCompletionWakeV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createWorkflowActivityProjection } from './workflowActivityProjection';
import { createSocketApplyFrameScheduler } from '../sessions/socketApplyFrame';

await initializeRealAppRuntimeForTests();
let boundary: Awaited<ReturnType<typeof installWorkflowActionHttpBoundary>> | null = null;
const releases: (() => void)[] = [];
afterEach(async () => {
    for (const release of releases.splice(0)) release();
    await boundary?.dispose();
    boundary = null;
    vi.restoreAllMocks();
});

it('publishes only a fresh, paired Deployment receipt from the listening Home', async () => {
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://deployment-events-home.test' });
    let membershipReads = 0;
    boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'deployment-events-account',
        fixtureResponse: async (actionId, input) => {
            if (actionId !== 'workflow.run.list' || input.projection !== 'activity') {
                throw new Error(`Unexpected receipt Event read: ${actionId}`);
            }
            membershipReads += 1;
            return { ok: true, result: { runs: [], metadataByRunId: {}, projection: 'activity' } };
        } });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { getWorkflowActivitySource } = await import('./workflowActivitySource');
    const serverId = getActiveServerAccountScope()!.serverId;
    const source = getWorkflowActivitySource()!;
    const receipt = { projectSourceId: 'project-source', environmentId: 'environment', deploymentId: 'receipt', revision: 2 };
    const wake = buildDeploymentAccountChangeV1(receipt).entityId;
    const seen: WorkflowActivityLiveFact[] = [];
    const release = source.acquire({ onLive: batch => seen.push(...batch), onRetained() {} });
    releases.push(release);
    await vi.waitFor(() => expect(membershipReads).toBe(1));
    const occurredAt = source.listeningSince()!;
    const completion = (state: 'failed' | 'succeeded', time: number, deploymentId = receipt.deploymentId) =>
        buildDeploymentReceiptCompletionWakeV1(receipt.environmentId, deploymentId, { state, revision: receipt.revision, occurredAt: time });
    // Receipt settlement also updates its content Artifact in the same commit.
    const publish = (home: string, ...entityIds: string[]) => publishHomeAccountChangeWake(home,
        { t: 'account-change', changeKinds: ['artifact', 'account'], entityIds: ['receipt-artifact', ...entityIds] }, 'catch-up-pending');

    publish('unrelated-home', wake, completion('failed', occurredAt));
    publish(serverId, wake);
    publish(serverId, wake, completion('failed', occurredAt, 'different-receipt'));
    publish(serverId, wake, completion('failed', occurredAt - 1));
    publish(serverId, wake, completion('succeeded', occurredAt));
    expect(seen).toEqual([]);
    publish(serverId, wake, completion('failed', occurredAt));
    expect(seen).toEqual([expect.objectContaining({
        kind: 'deployment', coverage: 'live', event: 'failed', occurredAt,
        projectSourceId: receipt.projectSourceId, environmentId: receipt.environmentId,
        deploymentId: receipt.deploymentId, sourceRevision: receipt.revision,
    })]);
    release();
    publish(serverId, wake, completion('failed', occurredAt + 1));
    expect(seen).toHaveLength(1);
    expect(membershipReads).toBe(1);
});

it.each([true, false])('opens names with the Event page and reads only a genuinely off-page cause separately (off page: %s)', async offPage => {
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://workflow-activity-names.test' });
    const sourceRun = createWorkflowRunSummaryFixture({ id: 'source-workflow', ownerAccountId: 'event-names-account' });
    const evidence = [
        { v: 1, kind: 'runLifecycle', occurredAt: Date.now(), source: { kind: 'workflow_run', runId: sourceRun.id },
            condition: 'terminal', sourceRevision: 2 },
        { v: 1, kind: 'runLifecycle', occurredAt: Date.now(), source: { kind: 'execution_run', machineId: 'source-machine', runId: 'run-native' },
            condition: 'needs_attention', sourceRevision: 3 },
    ] as const;
    const children = evidence.map((fact, index) => {
        const triggerId = `source-trigger-${index}`;
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'runLifecycle', triggerId,
            triggerRevision: 1, occurredAt: fact.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: fact }),
            evidence: { source: fact.source, condition: fact.condition, sourceRevision: fact.sourceRevision } });
        return createWorkflowRunSummaryFixture({ id: `child-${index}`, ownerAccountId: 'event-names-account',
            origin: { kind: 'automation', automationId: `automation-${index}`, cause } });
    });
    const terminal = createWorkflowRunSummaryFixture({ id: 'finished-workflow', ownerAccountId: 'event-names-account',
        state: 'succeeded', finishedAt: '2026-09-08T10:01:00.000Z' });
    const unrelated = Array.from({ length: 237 }, (_, index) => createWorkflowRunSummaryFixture({
        id: `queued-${index}`, ownerAccountId: 'event-names-account', state: 'queued',
    }));
    const members = [...children, terminal, ...(offPage ? [] : [sourceRun]), ...unrelated];
    const namedRuns = [...children, terminal, sourceRun];
    const titleByRunId = new Map(namedRuns.map((run, index) => [run.id, `Accepted work ${index}`]));
    const leanReads: Record<string, unknown>[] = [];
    let membershipReads = 0;
    boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'event-names-account',
        fixtureResponse: async (actionId, input) => {
            if (actionId !== 'workflow.run.list') throw new Error(`Unexpected full-body Event read: ${actionId}`);
            if (input.projection === 'activity') {
                membershipReads += 1;
                return { ok: true, result: { runs: members, projection: 'activity',
                    metadataByRunId: Object.fromEntries(namedRuns.filter(run => members.includes(run)).map(run =>
                        [run.id, { kind: 'available', value: { title: titleByRunId.get(run.id)! } }])) } };
            }
            if (input.projection === 'membership') {
                membershipReads += 1;
                return { ok: true, result: { runs: members, metadataByRunId: {}, projection: 'membership' } };
            }
            leanReads.push(input);
            const requested = namedRuns.filter(run => (input.runIds as string[]).includes(run.id));
            return { ok: true, result: { runs: requested,
                metadataByRunId: Object.fromEntries(requested.map(run => [run.id,
                    { kind: 'available', value: { title: titleByRunId.get(run.id)! } }])) } };
        } });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
    const scope = getActiveServerAccountScope()!;
    expect(storage.getState().workflowRunsById[workflowRunStoreKey(sourceRun.id, scope)]).toBeUndefined();
    const { getWorkflowActivitySource } = await import('./workflowActivitySource');
    const source = getWorkflowActivitySource()!;
    const pages: WorkflowRunListResultV1[] = [];
    const errors: unknown[] = [];
    const release = source.acquire({ onLive() {}, onRetained: page => pages.push(page), onError: error => errors.push(error) });
    const secondRelease = source.acquire({ onLive() {}, onRetained() {}, onError: error => errors.push(error) });
    releases.push(release, secondRelease);
    await vi.waitFor(() => expect(pages).toHaveLength(1), { timeout: 10_000 });
    expect(pages[0]?.runs.map(run => run.id).sort()).toEqual(members.map(run => run.id).sort());
    await vi.waitFor(() => {
        expect(errors).toEqual([]);
        expect(namedRuns.map(run => {
            const metadata = storage.getState().workflowRunsById[workflowRunStoreKey(run.id, scope)]?.metadata;
            return metadata?.kind === 'available' ? metadata.value.title : metadata;
        })).toEqual(namedRuns.map(run => titleByRunId.get(run.id)));
    }, { timeout: 10_000 });
    expect(membershipReads).toBe(1);
    expect(leanReads.map(read => read.runIds)).toEqual(offPage ? [[sourceRun.id]] : []);
    release(); secondRelease();
    await source.retry(); await source.loadMore();
    expect(leanReads).toHaveLength(offPage ? 1 : 0);
});

it('paints the initial Events page immediately without blocking on off-page Run metadata refresh', async () => {
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://workflow-activity-nonblocking.test' });
    const sourceRun = createWorkflowRunSummaryFixture({ id: 'offpage-cause', ownerAccountId: 'event-paint-account' });
    const cause = AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerKind: 'runLifecycle', triggerId: 't-cause', triggerRevision: 1, occurredAt: 1000,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({
            triggerId: 't-cause',
            evidence: { v: 1, kind: 'runLifecycle', occurredAt: 1000, source: { kind: 'workflow_run', runId: sourceRun.id }, condition: 'terminal', sourceRevision: 2 },
        }),
        evidence: { source: { kind: 'workflow_run', runId: sourceRun.id }, condition: 'terminal', sourceRevision: 2 },
    });
    const childRun = createWorkflowRunSummaryFixture({
        id: 'child-onpage', ownerAccountId: 'event-paint-account',
        origin: { kind: 'automation', automationId: 'auto-paint', cause },
    });
    let resolveDeferred!: () => void;
    const deferredLeanRead = new Promise<void>(resolve => { resolveDeferred = resolve; });
    let settledLeanRead = false;
    boundary = await installWorkflowActionHttpBoundary({
        accountId: () => 'event-paint-account',
        fixtureResponse: async (actionId, input) => {
            if (actionId !== 'workflow.run.list') throw new Error(`Unexpected action: ${actionId}`);
            if (input.projection === 'activity') {
                return { ok: true, result: { runs: [childRun], metadataByRunId: {}, projection: 'activity' } };
            }
            await deferredLeanRead;
            settledLeanRead = true;
            return { ok: true, result: { runs: [sourceRun], metadataByRunId: {
                [sourceRun.id]: { kind: 'available', value: { title: 'Resolved cause title' } },
            } } };
        },
    });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
    const scope = getActiveServerAccountScope()!;
    const { getWorkflowActivitySource } = await import('./workflowActivitySource');
    const source = getWorkflowActivitySource()!;
    const pages: WorkflowRunListResultV1[] = [];
    const release = source.acquire({ onLive() {}, onRetained: page => pages.push(page) });
    releases.push(release);
    try {
        await vi.waitFor(() => expect(pages).toHaveLength(1), { timeout: 2000 });
        expect(settledLeanRead).toBe(false);
        expect(pages[0]?.runs.map(run => run.id)).toEqual([childRun.id]);
    } finally {
        resolveDeferred();
    }
    await vi.waitFor(() => expect(
        storage.getState().workflowRunsById[workflowRunStoreKey(sourceRun.id, scope)]?.metadata,
    ).toEqual({ kind: 'available', value: { title: 'Resolved cause title' } }));
});

it('shares acquisition across hosts, publishes only changed facts and releases the final demand', async () => {
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://workflow-activity-cost.test' });
    let reads = 0;
    const baselineRun = createWorkflowRunSummaryFixture({ id: 'baseline-run', ownerAccountId: 'activity-account', createdAt: '2026-01-01T00:00:00.000Z' });
    const continuationRun = createWorkflowRunSummaryFixture({ id: 'continued-run', ownerAccountId: 'activity-account', createdAt: '2025-12-01T00:00:00.000Z' });
    const middleRun = createWorkflowRunSummaryFixture({ id: 'new-middle-run', ownerAccountId: 'activity-account', createdAt: '2025-12-15T00:00:00.000Z' });
    const baselinePage = { runs: [baselineRun], metadataByRunId: {}, projection: 'activity' as const, nextCursor: 'older-runs' };
    boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'activity-account',
        fixtureResponse: async (id, input) => {
            if (id !== 'workflow.run.list') throw new Error(`Unexpected activity HTTP read: ${id}`);
            if (input.projection !== 'activity') {
                const requestedRunIds = input.runIds;
                if (!Array.isArray(requestedRunIds) || requestedRunIds.length === 0) throw new Error('Expected an exact lean name read');
                return { ok: true, result: { runs: [baselineRun, continuationRun, middleRun]
                    .filter(run => requestedRunIds.includes(run.id)), metadataByRunId: {} } };
            }
            reads += 1;
            return { ok: true, result: input.cursor === 'new-middle-runs'
                ? { runs: [middleRun], metadataByRunId: {}, projection: 'activity', nextCursor: 'older-runs' }
                : input.cursor
                ? { runs: [continuationRun], metadataByRunId: {}, projection: 'activity' }
                : baselinePage };
        } });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = getActiveServerAccountScope()!;
    const machine = createMachineFixture({ id: 'activity-machine', active: true, activeAt: Date.now() });
    await publishMachineInventoryForTest(scope, [machine]);
    storage.getState().applySessions([createSessionFixture({ id: 'baseline', createdAt: 1 })]);
    const { getWorkflowActivitySource } = await import('./workflowActivitySource');
    const source = getWorkflowActivitySource()!;
    expect(source.hasDemand()).toBe(false);
    expect(reads).toBe(0);
    expect(await source.readPage()).toEqual({ ...baselinePage, projection: 'membership' });
    reads = 0;
    let activeSubscriptions = 0;
    const track = <Args extends unknown[]>(subscribe: (...args: Args) => () => void) => (...args: Args) => {
        const dispose = subscribe(...args);
        activeSubscriptions += 1;
        let active = true;
        return () => { if (active) { active = false; activeSubscriptions -= 1; dispose(); } };
    };
    // Call-through measurement keeps the real subscription owners and their delivery logic.
    const subscribeStorage = storage.subscribe.bind(storage);
    vi.spyOn(storage, 'subscribe').mockImplementation(track(subscribeStorage));
    const machineUpdates = await import('@/sync/store/domains/machines');
    const subscribeMachines = machineUpdates.subscribeMachineUpdates;
    vi.spyOn(machineUpdates, 'subscribeMachineUpdates').mockImplementation(track(subscribeMachines));
    const accountChanges = await import('@/sync/runtime/orchestration/homeAccountChange');
    const subscribeRuns = accountChanges.subscribeHomeAccountChange;
    vi.spyOn(accountChanges, 'subscribeHomeAccountChange').mockImplementation(track(subscribeRuns));
    const column: WorkflowActivityLiveFact[] = [];
    const companion: WorkflowActivityLiveFact[] = [];
    const pages: WorkflowRunListResultV1[] = [];
    const errors: unknown[] = [];
    const columnRelease = source.acquire({ onLive: rows => column.push(...rows), onRetained: page => pages.push(page), onError: error => errors.push(error) });
    const firstHostSubscriptions = activeSubscriptions;
    const companionRelease = source.acquire({ onLive: rows => companion.push(...rows), onRetained: page => pages.push(page), onError: error => errors.push(error) });
    releases.push(columnRelease, companionRelease);
    expect(source.hasDemand()).toBe(true);
    expect(firstHostSubscriptions).toBeGreaterThan(0);
    expect(activeSubscriptions).toBe(firstHostSubscriptions);
    await vi.waitFor(() => { expect(errors).toEqual([]); expect(pages).toHaveLength(2); }, { timeout: 10_000 });
    expect(pages[0]).toBe(pages[1]);
    expect(reads).toBe(1);
    expect(column).toEqual([]);
    await source.retry();
    expect(reads).toBe(2);
    expect(pages).toHaveLength(2);
    const session = createSessionFixture({ id: 'arrived', seq: 2, createdAt: Date.now(), updatedAt: Date.now() });
    storage.getState().applySessions([session]);
    storage.getState().applySessions([session]);
    storage.getState().applySessions([{ ...session, latestTurnId: 'real-control-turn', latestTurnStatus: 'in_progress',
        latestTurnStatusObservedAt: Date.now() }]);
    storage.getState().applySessions([{ ...session, latestTurnId: 'real-control-turn', latestTurnStatus: 'completed',
        latestTurnStatusObservedAt: Date.now() }]);
    const failed = { ...session, latestTurnId: 'second-turn', latestTurnStatus: 'failed' as const,
        latestTurnStatusObservedAt: Date.now() };
    storage.getState().applySessions([failed]);
    storage.getState().applySessions([{ ...failed, seq: failed.seq + 1 }]);
    const cancelled = { ...session, latestTurnId: 'third-turn', latestTurnStatus: 'cancelled' as const,
        latestTurnStatusObservedAt: Date.now() };
    storage.getState().applySessions([cancelled]);
    const needsYou = { ...session, active: true, activeAt: Date.now(), agentStateVersion: 2,
        agentState: { requests: { confirm: { kind: 'permission' as const, tool: 'Bash',
            arguments: {}, createdAt: Date.now(), turnId: 'fourth-turn' } } } };
    const requestRow = buildSessionListRenderableFromSession(needsYou, undefined, []);
    expect(requestRow.currentRequestRef).toEqual({ requestId: 'confirm', turnId: 'fourth-turn', kind: 'permission' });
    expect(requestRow.pendingRequestObservedAt).toBe(needsYou.agentState.requests.confirm.createdAt);
    storage.getState().applyServerScopedSessionListRows(scope.serverId, [requestRow], { source: 'rowOnly', mode: 'append' });
    storage.getState().applyServerScopedSessionListRows(scope.serverId, [{ ...requestRow, seq: requestRow.seq + 1 }], {
        source: 'rowOnly', mode: 'append',
    });
    // Background Session-list updates carry the committed request summary without opening Agent-state.
    const background = createSessionFixture({ id: 'background', active: true, createdAt: 1, updatedAt: Date.now(),
        latestTurnId: 'background-turn', latestTurnStatus: 'in_progress' });
    const backgroundRow = buildSessionListRenderableFromSession(background, undefined, []);
    storage.getState().applyServerScopedSessionListRows(scope.serverId, [backgroundRow], { source: 'rowOnly', mode: 'append' });
    const observedAt = Date.now();
    const { buildUpdatedSessionListRenderablePatchFromSocketUpdate } = await import('../sessions/syncSessions');
    const patch = await buildUpdatedSessionListRenderablePatchFromSocketUpdate({
        renderable: backgroundRow, updateSeq: backgroundRow.seq + 1, updateCreatedAt: observedAt,
        updateBody: { t: 'update-session', id: background.id, pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0, pendingRequestObservedAt: observedAt },
        sessionEncryption: null, hydrateState: { agentState: false, metadata: false },
    });
    const pendingRow = { ...backgroundRow, ...patch };
    storage.getState().applyServerScopedSessionListRows(scope.serverId, [pendingRow], { source: 'rowOnly', mode: 'append' });
    storage.getState().applyServerScopedSessionListRows(scope.serverId, [{ ...pendingRow, seq: pendingRow.seq + 1 }], {
        source: 'rowOnly', mode: 'append',
    });
    expect(column.filter(row => row.kind === 'session' && row.sessionId === background.id)).toEqual([
        expect.objectContaining({ event: 'userActionRequired', occurredAt: observedAt }),
    ]);
    expect(companion.filter(row => row.kind === 'session' && row.sessionId === background.id)).toEqual(
        column.filter(row => row.kind === 'session' && row.sessionId === background.id),
    );
    const hostless = { ...backgroundRow, id: 'hostless-question-summary', active: false, archivedAt: observedAt,
        hasPendingPermissionRequests: false, hasPendingUserActionRequests: true, pendingRequestObservedAt: null };
    storage.getState().applyServerScopedSessionListRows(scope.serverId, [hostless], { source: 'rowOnly', mode: 'append' });
    storage.getState().applyServerScopedSessionListRows(scope.serverId, [{ ...hostless, archivedAt: null,
        seq: hostless.seq + 1, pendingRequestObservedAt: observedAt }], { source: 'rowOnly', mode: 'append' });
    expect(column.filter(row => row.kind === 'session' && row.sessionId === hostless.id
        && row.event === 'userActionRequired')).toEqual([]);
    const sessionFacts = column.filter(row => row.kind === 'session' && row.sessionId === session.id);
    expect(sessionFacts.map(row => row.event)).toEqual([
        'started', 'parentTurnStarted', 'parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled', 'userActionRequired',
    ]);
    expect(sessionFacts.at(-1)).toMatchObject({ turnId: 'fourth-turn', requestId: 'confirm', requestKind: 'permission' });
    const run = createWorkflowRunSummaryFixture({ id: 'arriving-attention', ownerAccountId: 'activity-account', updatedAt: new Date().toISOString(),
        // The shared row may carry opened detail; activity publishes public membership only.
        heldStep: null, where: null, startedBy: null, stepProgress: null, stepProgressCurrentness: null });
    const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run, null)], scope);
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const notify = () => publishHomeAccountChange(scope.serverId, [`workflow-run:${run.id}`], { workflowRunsMaterialized: true });
    notify();
    const parseDate = vi.spyOn(Date, 'parse');
    try {
        notify(); notify(); notify();
        // Repeated materializations of one Run must not revisit unrelated retained rows.
        expect(parseDate.mock.calls.filter(([value]) => value === baselineRun.createdAt)).toHaveLength(0);
    } finally {
        parseDate.mockRestore();
    }
    expect(pages).toHaveLength(4);
    expect(pages[2]).toBe(pages[3]);
    expect(pages[2]?.runs.map(row => row.id)).toEqual([run.id, baselineRun.id]);
    expect(pages[2]?.runs[1]).toBe(pages[0]?.runs[0]);
    expect(pages[2]?.nextCursor).toBe(baselinePage.nextCursor);
    expect(WorkflowRunListResultV1Schema.safeParse(pages[2]).success).toBe(true);
    expect(column.filter(row => row.kind === 'run')).toEqual([]);
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary({ ...run, revision: 2,
        attentionRequired: true, invocationAttentionRequired: true }, null)], scope);
    notify(); notify();
    expect(pages).toHaveLength(6);
    expect(pages[4]).toBe(pages[5]);
    expect(pages[4]?.runs[0]?.revision).toBe(2);
    expect(column.filter(row => row.kind === 'run' && row.event === 'needs_attention')).toHaveLength(1);
    const observed = column.filter(row => row.kind === 'run' && row.event === 'needs_attention');
    const evidence = { v: 1, kind: 'runLifecycle', source: { kind: 'workflow_run', runId: run.id },
        condition: 'needs_attention', sourceRevision: 2, occurredAt: Date.parse(run.updatedAt) } as const;
    const child = createWorkflowRunSummaryFixture({ id: 'attention-child', origin: { kind: 'automation', automationId: 'a1',
        cause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'runLifecycle', triggerId: 'attention-trigger',
            triggerRevision: 1, occurredAt: evidence.occurredAt,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'attention-trigger', evidence }),
            evidence: { source: evidence.source, condition: evidence.condition, sourceRevision: evidence.sourceRevision } }) } });
    // RAF is the platform boundary; flush the real shared frame owner explicitly.
    const scheduler = createSocketApplyFrameScheduler({ requestFrame: () => () => {}, isPainting: () => true });
    const projection = createWorkflowActivityProjection(scheduler);
    projection.apply(observed);
    projection.applyRetained([child]);
    scheduler.flushNow();
    expect(projection.getKeys()).toHaveLength(1);
    expect(projection.getRow(projection.getKeys()[0]!)).toEqual(observed[0]);
    projection.dispose();
    const olderRun = createWorkflowRunSummaryFixture({ id: 'outside-loaded-page', ownerAccountId: 'activity-account', createdAt: '2025-01-01T00:00:00.000Z' });
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(olderRun)], scope);
    publishHomeAccountChange(scope.serverId, [`workflow-run:${olderRun.id}`], { workflowRunsMaterialized: true });
    expect(pages).toHaveLength(6);
    await source.loadMore();
    expect(pages).toHaveLength(8);
    expect(pages[6]?.runs.map(row => row.id)).toEqual([run.id, baselineRun.id, continuationRun.id]);
    expect(pages[6]?.nextCursor).toBeUndefined();
    // Fresh query continuation must expose new rows between already loaded pages.
    baselinePage.nextCursor = 'new-middle-runs';
    const parseRetainedDates = vi.spyOn(Date, 'parse');
    try {
        await source.retry();
        // A cursor-only change must not re-sort already displayed history.
        expect(parseRetainedDates.mock.calls.filter(([value]) => value === continuationRun.createdAt)).toHaveLength(0);
    } finally {
        parseRetainedDates.mockRestore();
    }
    expect(pages).toHaveLength(10);
    expect(pages.at(-1)?.nextCursor).toBe('new-middle-runs');
    expect(reads).toBe(4);
    await source.loadMore();
    expect(pages).toHaveLength(12);
    expect(pages.at(-1)?.runs.map(row => row.id)).toEqual([run.id, baselineRun.id, middleRun.id, continuationRun.id]);
    await source.loadMore(); // The fresh cursor may revisit a loaded page without duplicating its rows.
    expect(pages).toHaveLength(14);
    expect(pages.at(-1)?.runs.map(row => row.id)).toEqual([run.id, baselineRun.id, middleRun.id, continuationRun.id]);
    await source.loadMore();
    expect(reads).toBe(6);
    storage.getState().removeWorkflowRun(continuationRun.id, scope);
    publishHomeAccountChange(scope.serverId, [`workflow-run:${continuationRun.id}`], { workflowRunsMaterialized: true });
    expect(pages).toHaveLength(16);
    expect(pages.at(-1)?.runs.map(row => row.id)).toEqual([run.id, baselineRun.id, middleRun.id]);
    const finishedAt = new Date();
    const terminal = { ...run, revision: 3, state: 'succeeded' as const,
        finishedAt: finishedAt.toISOString(), updatedAt: new Date(finishedAt.getTime() + 1).toISOString() };
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(terminal, null)], scope);
    notify();
    const parseEventDate = vi.spyOn(Date, 'parse');
    try {
        notify(); notify(); notify();
        expect(parseEventDate.mock.calls.filter(([value]) => value === terminal.finishedAt || value === terminal.updatedAt))
            .toHaveLength(0);
    } finally {
        parseEventDate.mockRestore();
    }
    expect(column.filter(row => row.kind === 'run' && row.event === 'terminal')).toEqual([
        expect.objectContaining({ runId: run.id, state: 'succeeded', sourceRevision: 3, occurredAt: finishedAt.getTime() }),
    ]);
    expect(pages).toHaveLength(18);
    storage.getState().removeWorkflowRun(run.id, scope);
    notify(); notify();
    expect(pages).toHaveLength(20);
    expect(pages[18]).toBe(pages[19]);
    expect(pages.at(-1)?.runs.map(row => row.id)).toEqual([baselineRun.id, middleRun.id]);
    await publishMachineInventoryForTest(scope, [{ ...machine, active: false, activeAt: Date.now() }]);
    expect(column.filter(row => row.kind === 'machine' && row.event === 'offline')).toHaveLength(1);
    expect(companion).toEqual(column);
    expect(companion.at(-1)).toBe(column.at(-1));
    expect(reads).toBe(6);
    columnRelease();
    expect(source.hasDemand()).toBe(true);
    companionRelease();
    expect(source.hasDemand()).toBe(false);
    expect(activeSubscriptions).toBe(0);
    const published = column.length;
    const retainedPublications = pages.length;
    storage.getState().applySessions([createSessionFixture({ id: 'closed', createdAt: Date.now() })]);
    await publishMachineInventoryForTest(scope, [machine]);
    notify();
    await source.retry();
    await source.loadMore();
    expect(column).toHaveLength(published);
    expect(companion).toHaveLength(published);
    expect(pages).toHaveLength(retainedPublications);
    expect(reads).toBe(6);
    const detailPages: WorkflowRunListResultV1[] = [];
    const detailFacts: WorkflowActivityLiveFact[] = [];
    const detailRelease = source.acquire({ onLive: rows => detailFacts.push(...rows), onRetained: page => detailPages.push(page) });
    releases.push(detailRelease);
    expect(detailPages).toEqual([pages.at(-1)]);
    expect(detailPages[0]).toBe(pages.at(-1));
    expect(detailPages[0]?.nextCursor).toBeUndefined();
    expect(activeSubscriptions).toBe(firstHostSubscriptions);
    await vi.waitFor(() => expect(reads).toBe(7));
    expect(detailFacts).toEqual([]);
    detailRelease();
    expect(activeSubscriptions).toBe(0);
});

it('opens retained Machine history without per-Machine requests and publishes a changed revision once', async () => {
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://workflow-activity-presence.test' });
    boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'presence-account',
        fixtureResponse: async (actionId, input) => {
            if (actionId !== 'workflow.run.list' || input.projection !== 'activity') {
                throw new Error(`Unexpected activity HTTP read: ${actionId}`);
            }
            return { ok: true, result: { runs: [], metadataByRunId: {}, projection: 'activity' } };
        } });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = getActiveServerAccountScope()!;
    const transitions = { v: 1 as const, revision: 4, offline: { revision: 3, occurredAt: 10 }, online: { revision: 4, occurredAt: 20 } };
    const machine = { ...createMachineFixture({ id: 'presence-machine', active: true, activeAt: 20 }), presenceTransitions: transitions };
    const fleet = Array.from({ length: 31 }, (_, i) => ({
        ...createMachineFixture({ id: `presence-machine-${i}`, active: true, activeAt: 20 }), presenceTransitions: null,
    }));
    const request = boundary.request;
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const historyRequests: string[] = [];
    setRuntimeFetch((url, init) => {
        const path = new URL(String(url)).pathname;
        if (!/^\/v1\/machines\/[^/]+\/presence$/.test(path)) return request(url, init);
        historyRequests.push(path);
        return Promise.resolve(Response.json({ kind: 'present', machineId: path.split('/')[3],
            transitions: path === `/v1/machines/${machine.id}/presence` ? transitions : null, occurrences: [] }));
    });
    const { getWorkflowActivitySource } = await import('./workflowActivitySource');
    const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
    const persistence = getPersistenceStorage();
    const listeningKey = `workflow-events-listening-since-v1:${encodeURIComponent(scope.serverId)}:${encodeURIComponent(scope.accountId)}`;
    persistence.set(listeningKey, '1');
    const writes = vi.spyOn(persistence, 'set');
    const source = getWorkflowActivitySource()!;
    const first: WorkflowActivityLiveFact[] = [];
    const release = source.acquire({ onLive: rows => first.push(...rows), onRetained() {} });
    releases.push(release);
    // Direct navigation can open Events before the Account inventory arrives.
    expect(historyRequests).toHaveLength(0);
    await publishMachineInventoryForTest(scope, [machine, ...fleet]);
    await vi.waitFor(() => expect(first.filter(row => row.kind === 'machine')).toHaveLength(2));
    expect(historyRequests).toHaveLength(0);
    const listeningSince = source.listeningSince();
    expect(listeningSince).toBeGreaterThan(1);
    const offline = { ...machine, active: false, presenceTransitions: { ...transitions, revision: 5,
        offline: { revision: 5, occurredAt: listeningSince! + 1 } } };
    await publishMachineInventoryForTest(scope, [offline, ...fleet]);
    await publishMachineInventoryForTest(scope, [{ ...offline, activeAt: 21 }, ...fleet]);
    expect(first.filter(row => row.kind === 'machine').map(row => [row.sourceRevision, row.coverage]))
        .toEqual([[3, 'retained'], [4, 'retained'], [5, 'live']]);
    expect(writes.mock.calls.filter(([key]) => key === listeningKey)).toHaveLength(0);
    const overlappingHost = source.acquire({ onLive() {}, onRetained() {} });
    releases.push(overlappingHost);
    release();
    expect(source.listeningSince()).toBe(listeningSince);
    overlappingHost();
    expect(source.listeningSince()).toBeNull();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(listeningSince! + 1000);
    const second: WorkflowActivityLiveFact[] = [];
    const remountRelease = source.acquire({ onLive: rows => second.push(...rows), onRetained() {} });
    releases.push(remountRelease);
    clock.mockRestore();
    await vi.waitFor(() => expect(second.filter(row => row.kind === 'machine')).toHaveLength(2));
    expect(source.listeningSince()).toBe(listeningSince! + 1000);
    expect(historyRequests).toHaveLength(0);
    expect(writes.mock.calls.filter(([key]) => key === listeningKey)).toHaveLength(0);
});

it('updates, removes, and inserts retained Run membership without re-sorting unrelated retained rows', async () => {
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://workflow-activity-membership-cost.test' });
    const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
    const retainedCount = 240;
    const retained = Array.from({ length: retainedCount }, (_, index) => {
        const createdAt = new Date(baseMs + (retainedCount - index) * 1000).toISOString();
        return createWorkflowRunSummaryFixture({
            id: `retained-${String(index).padStart(3, '0')}`,
            ownerAccountId: 'membership-cost-account',
            createdAt,
            updatedAt: createdAt,
        });
    });
    boundary = await installWorkflowActionHttpBoundary({
        accountId: () => 'membership-cost-account',
        fixtureResponse: async (actionId, input) => {
            if (actionId !== 'workflow.run.list' || input.projection !== 'activity') {
                throw new Error(`Unexpected activity read: ${actionId}`);
            }
            return { ok: true, result: { runs: retained, metadataByRunId: {}, projection: 'activity', nextCursor: 'older' } };
        },
    });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { getWorkflowActivitySource } = await import('./workflowActivitySource');
    const scope = getActiveServerAccountScope()!;
    const source = getWorkflowActivitySource()!;
    const pages: WorkflowRunListResultV1[] = [];
    const release = source.acquire({ onLive() {}, onRetained: page => pages.push(page) });
    releases.push(release);
    await vi.waitFor(() => expect(pages).toHaveLength(1), { timeout: 10_000 });
    expect(pages[0]?.runs).toHaveLength(retainedCount);

    const unrelatedTimestamps = new Set(retained.map(run => run.createdAt));

    // 1. Update 1 retained row without changing createdAt -> zero Date.parse calls across all 240 retained rows.
    const updatedTarget = { ...retained[100]!, revision: 2, state: 'running' as const };
    storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(updatedTarget, null)], scope);
    let parseDate = vi.spyOn(Date, 'parse');
    try {
        publishHomeAccountChange(scope.serverId, [`workflow-run:${updatedTarget.id}`], { workflowRunsMaterialized: true });
        const unrelatedUpdateParses = parseDate.mock.calls.filter(([value]) => unrelatedTimestamps.has(String(value)));
        expect(unrelatedUpdateParses).toHaveLength(0);
    } finally {
        parseDate.mockRestore();
    }
    expect(pages).toHaveLength(2);
    expect(pages[1]?.runs[100]?.revision).toBe(2);
    expect(pages[1]?.runs[0]).toBe(pages[0]?.runs[0]);
    expect(pages[1]?.runs[239]).toBe(pages[0]?.runs[239]);

    // 2. Remove 1 retained row -> zero Date.parse calls across all remaining retained rows.
    const removedTarget = retained[50]!;
    storage.getState().removeWorkflowRun(removedTarget.id, scope);
    parseDate = vi.spyOn(Date, 'parse');
    try {
        publishHomeAccountChange(scope.serverId, [`workflow-run:${removedTarget.id}`], { workflowRunsMaterialized: true });
        const unrelatedRemoveParses = parseDate.mock.calls.filter(([value]) => unrelatedTimestamps.has(String(value)));
        expect(unrelatedRemoveParses).toHaveLength(0);
    } finally {
        parseDate.mockRestore();
    }
    expect(pages).toHaveLength(3);
    expect(pages[2]?.runs).toHaveLength(retainedCount - 1);
    expect(pages[2]?.runs.some(run => run.id === removedTarget.id)).toBe(false);
    expect(pages[2]?.runs[0]).toBe(pages[0]?.runs[0]);

    // 3. Insert 1 new Run within the retained span and 1 tie-break Run -> O(log N) comparisons, exact order preserved.
    const middleCreatedAt = new Date(baseMs + 120 * 1000 + 500).toISOString();
    const insertedMiddle = createWorkflowRunSummaryFixture({
        id: 'arrived-middle',
        ownerAccountId: 'membership-cost-account',
        createdAt: middleCreatedAt,
        updatedAt: middleCreatedAt,
    });
    const tiedAnchor = retained[10]!;
    const insertedTie = createWorkflowRunSummaryFixture({
        id: `${tiedAnchor.id}-z`,
        ownerAccountId: 'membership-cost-account',
        createdAt: tiedAnchor.createdAt,
        updatedAt: tiedAnchor.createdAt,
    });
    storage.getState().upsertWorkflowRuns([
        workflowRunRowFromSummary(insertedMiddle, null),
        workflowRunRowFromSummary(insertedTie, null),
    ], scope);
    parseDate = vi.spyOn(Date, 'parse');
    try {
        publishHomeAccountChange(
            scope.serverId,
            [`workflow-run:${insertedMiddle.id}`, `workflow-run:${insertedTie.id}`],
            { workflowRunsMaterialized: true },
        );
        const unrelatedInsertParses = parseDate.mock.calls.filter(([value]) => unrelatedTimestamps.has(String(value)));
        // Binary search on 239 items visits at most ~8 pivots per insert instead of ~3000+ O(N log N) full-sort parses.
        expect(unrelatedInsertParses.length).toBeLessThanOrEqual(32);
    } finally {
        parseDate.mockRestore();
    }
    expect(pages).toHaveLength(4);
    const finalIds = pages[3]!.runs.map(run => run.id);
    expect(finalIds).toHaveLength(retainedCount + 1);
    expect(finalIds.indexOf(insertedTie.id)).toBe(finalIds.indexOf(tiedAnchor.id) - 1);
    expect(finalIds.indexOf(insertedMiddle.id)).toBe(finalIds.indexOf('retained-120') - 1);
});
