import { ReviewListHttpBodyV1Schema, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAutomationRunFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installWorkflowActionHttpBoundary } from '@/dev/testkit/fixtures/workflowActionHttpBoundary';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storageStore';
import { workflowRunRowFromAutomationRun, workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createReviewListResponseFixture } from '@/dev/testkit/fixtures/reviewListFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { InboxWorkProjectionBoundary } from '@/hooks/inbox/useInboxWorkProjection';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createWorkflowRunDetailActions, readWorkflowRunFailureSeenInput } from '@/sync/domains/workflows/workflowRunDetailActions';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { useProjectSinceYouWereHere, type ProjectSinceYouWereHereRow } from './useProjectSinceYouWereHere';
import { useFailureRepeats } from './useFailureRepeats';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

const FAILED_AT = '2026-03-22T18:00:00.000Z';
let boundary: Awaited<ReturnType<typeof installWorkflowActionHttpBoundary>> | undefined;
let previousState = storage.getState();
let previousApplied = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();
const requests: [string, Record<string, unknown>][] = [];
let activeRuns: ReturnType<typeof createWorkflowRunSummaryFixture>[] = [];
let attentionRuns: typeof activeRuns = [];
let sessionRows: V2SessionRecord[] = [];
let reviews: Parameters<typeof createReviewListResponseFixture>[0] = [];
const reviewReads: ReviewListRequestV1[] = [];
let workspaceRefs: NonNullable<Parameters<typeof applyProjectAccountRowsFixture>[1]>['workspaceRefs'];

await initializeRealAppRuntimeForTests();

beforeEach(async () => {
    requests.length = 0;
    activeRuns = [];
    attentionRuns = [];
    sessionRows = [];
    reviews = [];
    reviewReads.length = 0;
    workspaceRefs = [];
    previousState = storage.getState();
    previousApplied = getAppliedActiveServerSnapshot();
    previousAvailable = isAppliedActiveServerRuntimeAvailable();
    await (await import('@/sync/domains/server/serverRuntime')).upsertAndActivateServer({ serverUrl: 'http://repeat.test', name: 'Shop' });
    boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'nora', sessionRows: () => sessionRows,
        projectAccountRows: () => ({ workspaceRefs }),
        automationRuns: async () => Response.json({ runs: [], nextCursor: null }), fixtureResponse: async (actionId, input) => {
        if (actionId === 'workflow.run.list' && Array.isArray(input.states)) return { ok: true, result: { runs: activeRuns, metadataByRunId: {} } };
        if (actionId === 'workflow.run.list' && input.attention === 'required') return { ok: true, result: {
            runs: attentionRuns, metadataByRunId: {},
            ...(input.projection === 'membership' ? { projection: 'membership' } : {}),
        } };
        throw new Error(`Unexpected request: ${actionId}`);
    } });
    const home = boundary.request;
    setRuntimeFetch(async (url, init) => {
        const { pathname } = new URL(String(url));
        const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (pathname.endsWith('/run-now')) {
            requests.push([pathname, {}]);
            return json({ run: createAutomationRunFixture({ id: 'again', automationId: 'stock-list' }) });
        }
        if (pathname === '/v1/reviews/list') {
            const read = ReviewListHttpBodyV1Schema.parse(JSON.parse(String(init?.body)));
            reviewReads.push(read);
            return json(createReviewListResponseFixture(reviews.filter(({ reviewId }) => read.reviewIds?.includes(reviewId) ?? true), 'nora'));
        }
        const operation = pathname.endsWith('/workflow-storage') ? JSON.parse(String(init?.body)) : null;
        if (operation?.operation !== 'read_state.set') return home(url, init);
        requests.push([operation.operation, operation]);
        attentionRuns = attentionRuns.filter(run => run.id !== operation.runId);
        return json({ runId: operation.runId, attentionSeenFailureAt: operation.failedAt });
    });
    await (await import('@/sync/runtime/orchestration/connectionManager')).restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
});
afterEach(async () => {
    await standardCleanup();
    (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime();
    await boundary?.dispose();
    boundary = undefined;
    storage.setState(previousState);
    publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
});

const failure = (id: string, overrides: Parameters<typeof createWorkflowRunSummaryFixture>[0]) => ({
    kind: 'workflow_run', key: `workflow_run:${id}`, runId: id,
    row: { id, updatedAt: 1, summary: createWorkflowRunSummaryFixture({
        id, ownerAccountId: 'nora', state: 'failed', failureUnseen: true, attentionRequired: true, finishedAt: FAILED_AT, ...overrides,
    }) },
} as unknown as ProjectSinceYouWereHereRow);
const stockList = failure('stock-failed', { origin: { kind: 'automation', automationId: 'stock-list' } });

describe('Do it now on what didn’t work', () => {
    it('runs a trigger again in place of its failure, which then counts as seen', async () => {
        const yesterday = failure('stock-failed-before', { origin: { kind: 'automation', automationId: 'stock-list' } });
        const hook = await renderHook(() => useFailureRepeats([stockList, yesterday], () => {}, true));
        await act(async () => { hook.getCurrent().repeatOf(stockList)?.onPress?.(); });
        await vi.waitFor(() => expect(hook.getCurrent().repeatOf(stockList)).toEqual({ running: true }));
        // The new try is one thing, so it stands once, however often its trigger failed before.
        expect(hook.getCurrent().rows).toEqual([stockList]);
        await vi.waitFor(() => expect(requests).toEqual([
            ['/v3/automations/stock-list/run-now', {}],
            ['read_state.set', expect.objectContaining({ runId: 'stock-failed', failedAt: FAILED_AT })],
        ]));

        // The new try ends: what it made or what went wrong now has its own row.
        const scope = storage.getState().profileScope;
        await act(async () => { storage.getState().upsertWorkflowRuns([workflowRunRowFromAutomationRun(
            createAutomationRunFixture({ id: 'again', automationId: 'stock-list', state: 'succeeded', revision: 2, updatedAt: 2, finishedAt: 2 }))], scope); });
        expect(hook.getCurrent().rows).toEqual([yesterday]);
        await hook.unmount();
    });

    it.each(['opened', 'repeated'] as const)('does not resurface the step failure after its Automation Run is %s', async (action) => {
        const { serverId } = storage.getState().profileScope!;
        const workspaceRef = { id: 'checkout', serverId, machineId: 'machine-1', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 };
        workspaceRefs = [workspaceRef];
        applyProjectAccountRowsFixture(storage, { workspaceRefs });
        const failedAt = Date.now();
        const summary = createWorkflowRunSummaryFixture({
            id: 'stock-failed', ownerAccountId: 'nora', state: 'failed', attentionRequired: true, failureUnseen: true,
            finishedAt: new Date(failedAt).toISOString(),
            origin: { kind: 'automation', automationId: 'stock-list', originSessionId: 'failed-step' },
        });
        const step = createSessionFixture({
            id: 'failed-step', serverId, ownerAccountId: 'nora', encryptionMode: 'plain', active: true, activeAt: Date.now(),
            metadata: { path: '/repo', machineId: 'machine-1', host: 'dev', homeDir: '/home/dev' },
            origin: { kind: 'run_step', runId: summary.id }, latestTurnId: 'failed-turn', latestTurnStatus: 'failed',
            createdAt: failedAt - 2, updatedAt: failedAt - 1, latestTurnStatusObservedAt: failedAt - 1,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'session_host_lost',
                occurredAt: failedAt - 1, source: 'stream_error' },
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
        });
        sessionRows = [{ ...createPlainSessionByIdResponseFixture(step).session, origin: step.origin }];
        storage.setState({
            isDataReady: true,
            sessionListRowsByServerId: { [serverId]: { [step.id]: buildSessionListRenderableFromSession(step) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [step.id] },
        });
        const hook = await renderHook(() => {
            const project = useProjectSinceYouWereHere({ workspaceRef, enabled: true });
            return { project, repeat: useFailureRepeats(project.didntWork, () => {}, true) };
        }, { wrapper: ({ children }) => <InboxWorkProjectionBoundary>{children}</InboxWorkProjectionBoundary> });
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const page = await renderScreen(<ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
        try {
            await vi.waitFor(() => expect(hook.getCurrent().project.didntWork).toMatchObject([
                { kind: 'session', entry: { candidate: { sessionId: step.id } } },
            ]));
            attentionRuns = [summary];
            await act(async () => { publishHomeAccountChange(serverId, [`workflow-run:${summary.id}`]); });
            await vi.waitFor(() => expect(hook.getCurrent().project.didntWork).toMatchObject([
                { kind: 'workflow_run', runId: summary.id },
            ]));
            // The failure is the first thing said: nothing above it reassures, and earlier answers stay reachable.
            await vi.waitFor(() => expect(page.findByTestId('since.didntWork')?.findAll(node => node.props.testID === 'since.history').length).toBeGreaterThan(0));
            expect(page.findByTestId('since.empty')).toBeNull();
            if (action === 'opened') {
                const accountLifetime = captureActiveServerAccountScopeLifetime()!;
                const request = readWorkflowRunFailureSeenInput(summary, accountLifetime.scope.accountId)!;
                await act(async () => {
                    const receipt = await createWorkflowRunDetailActions({ accountLifetime }).markFailureSeen(request);
                    storage.getState().applyWorkflowRunFailureSeenReceipt(accountLifetime.scope, request, receipt);
                });
            } else {
                const original = hook.getCurrent().project.didntWork[0]!;
                await act(async () => { hook.getCurrent().repeat.repeatOf(original)?.onPress?.(); });
                await vi.waitFor(() => expect(hook.getCurrent().repeat.repeatOf(original)).toEqual({ running: true }));
            }
            await vi.waitFor(() => expect(hook.getCurrent().project.didntWork.filter(row => 'kind' in row && row.kind === 'workflow_run')).toEqual([]));
            expect(hook.getCurrent().project.didntWork).toEqual([]);
        } finally {
            await page.unmount();
            await hook.unmount();
        }
    });

    it('shows a repeat that still runs after the page was left, and offers no second one for the same trigger', async () => {
        activeRuns = [createWorkflowRunSummaryFixture({ id: 'again', ownerAccountId: 'nora', state: 'running',
            origin: { kind: 'automation', automationId: 'stock-list' } })];
        const other = failure('letters-failed', { origin: { kind: 'automation', automationId: 'letters' } });
        const yesterday = failure('stock-failed-before', { origin: { kind: 'automation', automationId: 'stock-list' } });
        const hook = await renderHook(() => useFailureRepeats([stockList, other, yesterday], () => {}, true));
        await vi.waitFor(() => expect(hook.getCurrent().repeatOf(stockList)).toEqual({ running: true }));
        expect(hook.getCurrent().rows).toEqual([stockList, other]);
        expect(hook.getCurrent().repeatOf(other)?.onPress).toBeTypeOf('function');
        await hook.unmount();
    });

    it('says which computer a repeat waits for instead of that it runs', async () => {
        activeRuns = [createWorkflowRunSummaryFixture({ id: 'again', ownerAccountId: 'nora', state: 'queued', machineId: 'shop',
            createdAt: new Date().toISOString(), origin: { kind: 'automation', automationId: 'stock-list' } })];
        const shop = (on: boolean) => createMachineFixture({ id: 'shop', active: on, activeAt: on ? Date.now() : Date.now() - 86_400_000,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Shop computer' } });
        const scope = storage.getState().profileScope!;
        const hook = await renderHook(() => useFailureRepeats([stockList], () => {}, true));
        await vi.waitFor(() => expect(hook.getCurrent().repeatOf(stockList)?.running).toBe(true));
        await act(async () => { await publishMachineInventoryForTest(scope, [shop(false)]); });
        await vi.waitFor(() => expect(hook.getCurrent().repeatOf(stockList)).toEqual({ running: true, waiting: {
            since: expect.stringContaining('Waiting since'), detail: expect.stringContaining('For Shop computer') } }));
        expect(hook.getCurrent().repeatOf(stockList)?.onPress).toBeUndefined();
        await act(async () => { await publishMachineInventoryForTest(scope, [shop(true)]); });
        await vi.waitFor(() => expect(hook.getCurrent().repeatOf(stockList)).toEqual({ running: true }));
        await hook.unmount();
    });

    it('offers it again once the repeat failed too, though its Run stays open for a retry', async () => {
        const again = failure('again', { origin: { kind: 'automation', automationId: 'stock-list' }, state: 'interrupted', finishedAt: null, interruptedFailureAt: FAILED_AT });
        const run = 'kind' in again && again.kind === 'workflow_run' ? again.row.summary! : null;
        const hook = await renderHook(({ rows }: { rows: ProjectSinceYouWereHereRow[] }) => useFailureRepeats(rows, () => {}, true), { initialProps: { rows: [stockList] } });
        await act(async () => { hook.getCurrent().repeatOf(stockList)?.onPress?.(); });
        await vi.waitFor(() => expect(hook.getCurrent().repeatOf(stockList)).toEqual({ running: true }));
        activeRuns = [run!];
        await act(async () => { storage.getState().upsertWorkflowRuns([{ ...workflowRunRowFromSummary(run!), updatedAt: 3 }], storage.getState().profileScope); });
        await hook.rerender({ rows: [again] });
        expect(hook.getCurrent().rows).toEqual([again]);
        expect(hook.getCurrent().repeatOf(again)?.onPress).toBeTypeOf('function');
        await hook.unmount();
    });

    it('opens the review of a Workflow somebody started by hand, and offers nothing for another person’s', async () => {
        const mine = failure('letters', { origin: { kind: 'direct', originSessionId: 'letters-session' } });
        const theirs = failure('theirs', { ownerAccountId: 'sam' });
        const opened: string[] = [];
        const hook = await renderHook(() => useFailureRepeats([mine, theirs], route => { opened.push(route); }, true));
        await act(async () => { hook.getCurrent().repeatOf(mine)?.onPress?.(); });
        expect(opened).toEqual([expect.stringMatching(/letters.*runAgain=1/)]);
        expect(hook.getCurrent().repeatOf(theirs)).toBeUndefined();
        expect(requests).toEqual([]);
        await hook.unmount();
    });
});

describe('What came back in a Project', () => {
    it('shows the finished Reviews of its own conversations and opens only those', async () => {
        const { serverId } = storage.getState().profileScope!;
        const workspaceRef = { id: 'checkout', serverId, machineId: 'machine-1', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 };
        workspaceRefs = [workspaceRef];
        applyProjectAccountRowsFixture(storage, { workspaceRefs });
        const rows = [['here', '/repo'], ['elsewhere', '/other']].map(([id, path]) => createSessionFixture({
            id, serverId, ownerAccountId: 'nora', encryptionMode: 'plain', metadata: { path: path!, machineId: 'machine-1', host: 'dev', homeDir: '/home/dev' },
        }));
        sessionRows = rows.map(row => createPlainSessionByIdResponseFixture(row).session);
        storage.setState({
            isDataReady: true,
            sessionListRowsByServerId: { [serverId]: Object.fromEntries(rows.map(row => [row.id, buildSessionListRenderableFromSession(row)])) },
            ordinarySessionListMembershipByServerId: { [serverId]: rows.map(row => row.id) },
        });
        reviews = [
            { reviewId: 'other-shop', sourceSessionId: 'elsewhere', rounds: [{ state: 'completed', finishedAt: 9 }] },
            { reviewId: 'letter', sourceSessionId: 'here', rounds: [{ state: 'completed', finishedAt: 1 }, { state: 'completed', finishedAt: 3 }] },
            { reviewId: 'asked', sourceSessionId: 'here', rounds: [{ state: 'completed', finishedAt: 4, asksYou: true }] },
            { reviewId: 'asked-elsewhere', sourceSessionId: 'elsewhere', rounds: [{ state: 'completed', finishedAt: 4, asksYou: true }] },
        ];
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const page = await renderScreen(<ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
        try {
            await vi.waitFor(() => expect(page.findByTestId('since.cameBack.review:letter:2')).not.toBeNull());
            expect(page.findByTestId('since.cameBack.review:letter:1')).not.toBeNull();
            // Nothing else came back; All results lists the Reviews too.
            expect(page.findByTestId('since.allResults')).not.toBeNull();
            expect(page.findByTestId('since.cameBack.review:other-shop:1')).toBeNull();
            expect(page.findByTestId('since.needsYou.review:asked')).not.toBeNull();
            expect(page.findByTestId('since.needsYou.review:asked-elsewhere')).toBeNull();
            expect(page.findByTestId('since.cameBack.review:asked:1')).toBeNull();
            expect(page.findByTestId('since.empty')).toBeNull();
            // Only the Reviews that are shown are opened.
            expect(reviewReads.filter(read => read.includeRoundEvidence !== undefined || read.reviewIds).map(read => read.reviewIds)).toEqual([['asked', 'letter']]);
        } finally { await page.unmount(); }
    });
});
