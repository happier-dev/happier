import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1, ReviewListHttpBodyV1Schema, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { act } from 'react-test-renderer';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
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
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { InboxWorkProjectionBoundary } from '@/hooks/inbox/useInboxWorkProjection';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createWorkflowRunDetailActions, readWorkflowRunFailureSeenInput } from '@/sync/domains/workflows/workflowRunDetailActions';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { t } from '@/text';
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
let beforeReviewRead: ((read: ReviewListRequestV1) => Promise<Response | null>) | undefined;
let allowedRows: unknown[] = [];
let workspaceRefs: NonNullable<Parameters<typeof applyProjectAccountRowsFixture>[1]>['workspaceRefs'];

await initializeRealAppRuntimeForTests();

beforeEach(async () => {
    requests.length = 0;
    activeRuns = [];
    attentionRuns = [];
    sessionRows = [];
    reviews = [];
    reviewReads.length = 0;
    beforeReviewRead = undefined;
    allowedRows = [];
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
        const { pathname, searchParams } = new URL(String(url));
        const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (pathname.endsWith('/run-now')) {
            requests.push([pathname, {}]);
            return json({ run: createAutomationRunFixture({ id: 'again', automationId: 'stock-list' }) });
        }
        if (pathname === '/v2/sessions/read-batch') {
            const body = JSON.parse(String(init?.body));
            if (body.allowedActions) {
                requests.push(['allowed-actions', body]);
                return json({ results: [], allowedActions: { rows: allowedRows, nextCursor: null } });
            }
        }
        if (pathname === '/v1/reviews/list') {
            const body = ReviewListHttpBodyV1Schema.parse(JSON.parse(String(init?.body)));
            const evidence = searchParams.get(REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1) === 'true' ? true : body.includeRoundEvidence;
            const read: ReviewListRequestV1 = evidence === undefined ? body : { ...body, includeRoundEvidence: evidence };
            reviewReads.push(read);
            const response = await beforeReviewRead?.(read);
            if (response) return response;
            const eligible = reviews.filter(({ reviewId, sourceSessionId }) => (read.reviewIds?.includes(reviewId) ?? true)
                && (read.subjectKind !== 'document' || reviews.some(review => review.reviewId === reviewId && review.rounds.at(-1)?.subject))
                && (!read.sourceSessionId || sourceSessionId === read.sourceSessionId)
                && (!read.sourceSessionIds || (sourceSessionId !== null && read.sourceSessionIds.includes(sourceSessionId))))
                .filter(row => read.scope !== 'needsYou' || row.rounds.at(-1)?.asksYou);
            const start = read.cursor === undefined ? 0 : Number(read.cursor);
            const end = start + read.limit;
            const page = createReviewListResponseFixture(eligible.slice(start, end), 'nora', end < eligible.length ? String(end) : null);
            return json(evidence ? page : { ...page, items: page.items.map(({ roundEvidence: _roundEvidence, ...row }) => row) });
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

    it('names the conversation of what was done without asking, last in the Project', async () => {
        const { serverId } = storage.getState().profileScope!;
        const workspaceRef = { id: 'checkout', serverId, machineId: 'machine-1', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 };
        workspaceRefs = [workspaceRef];
        applyProjectAccountRowsFixture(storage, { workspaceRefs });
        const conversation = createSessionFixture({
            id: 'spring-sale', serverId, ownerAccountId: 'nora', encryptionMode: 'plain', active: true, activeAt: Date.now(),
            metadata: { path: '/repo', machineId: 'machine-1', host: 'dev', homeDir: '/home/dev', name: 'Spring sale' },
            viewer: createSessionViewerFixture(),
        });
        sessionRows = [createPlainSessionByIdResponseFixture(conversation).session];
        storage.setState({
            isDataReady: true,
            sessionListRowsByServerId: { [serverId]: { [conversation.id]: buildSessionListRenderableFromSession(conversation) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [conversation.id] },
        });
        allowedRows = [{ sessionId: conversation.id, id: 'done', seq: 7, localId: 'allowed-action:done', createdAt: 1_000, updatedAt: 1_000,
            encryptionMode: 'plain', content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'done', data: {
                type: 'allowed-action', v: 1, actionId: 'session.archive', title: 'Archive a Session', settledAtMs: 1_000, outcome: 'partly',
            } } } } }];
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const body = (shown: boolean) => <PluginSurfaceFocusEligibilityProvider active={shown}>
            <ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />
        </PluginSurfaceFocusEligibilityProvider>;
        const page = await renderScreen(body(false));
        const asked = () => requests.filter(([kind]) => kind === 'allowed-actions').map(([, request]) => request.sessionIds);
        try {
            expect(asked()).toEqual([]);
            await page.update(body(true));
            await vi.waitFor(() => expect(page.findHostByTestId('since.doneWithoutAsking:done')).not.toBeNull());
            expect(asked()).toEqual([[conversation.id]]);
            expect(page.findHostByTestId('since.doneWithoutAsking:done')?.props.accessibilityLabel).toBe(joinHappierFacts('Archive a Session', 'Partly done', 'Spring sale'));
            // Something did happen, so nothing above says otherwise.
            expect(page.getTextContent()).not.toContain(t('sessionCompanion.overview.nothingHappened'));
        } finally { await page.unmount(); }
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

function seedProjectConversations(count: number, keepFirst = true) {
    const { serverId } = storage.getState().profileScope!;
    const workspaceRef = { id: 'checkout', serverId, machineId: 'machine-1', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 };
    workspaceRefs = [workspaceRef];
    applyProjectAccountRowsFixture(storage, { workspaceRefs });
    const projectSessionIds = [...(keepFirst ? ['here'] : []), ...Array.from({ length: count - 1 }, (_, index) => `here-${index}`)].sort();
    const rows = [...projectSessionIds.map(id => [id, '/repo'] as const), ['elsewhere', '/other'] as const]
        .map(([id, path]) => createSessionFixture({
            id, serverId, ownerAccountId: 'nora', encryptionMode: 'plain', metadata: { path: path!, machineId: 'machine-1', host: 'dev', homeDir: '/home/dev' },
        }));
    sessionRows = rows.map(row => createPlainSessionByIdResponseFixture(row).session);
    storage.setState({
        isDataReady: true,
        sessionListRowsByServerId: { [serverId]: Object.fromEntries(rows.map(row => [row.id, buildSessionListRenderableFromSession(row)])) },
        ordinarySessionListMembershipByServerId: { [serverId]: rows.map(row => row.id) },
    });
    return { serverId, workspaceRef, projectSessionIds };
}

describe('What came back in a Project', () => {
    it.each([1, 60])('shows waiting and finished work behind a full page from elsewhere with %i conversations', async (count) => {
        const { serverId, workspaceRef, projectSessionIds } = seedProjectConversations(count);
        reviews = [
            ...Array.from({ length: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 }, (_, index) => ({
                reviewId: `other-shop-${index}`, sourceSessionId: 'elsewhere', updatedAt: 100 - index,
                rounds: [{ state: 'completed' as const, finishedAt: 9, asksYou: true as const }],
            })),
            { reviewId: 'private', sourceSessionId: 'unreadable', updatedAt: 5, rounds: [{ state: 'completed', finishedAt: 5, asksYou: true }] },
            { reviewId: 'letter', sourceSessionId: 'here', updatedAt: 4, rounds: [
                { state: 'completed', finishedAt: 1, reviewers: ['claude', 'codex', 'opencode'] }, { state: 'completed', finishedAt: 3, reviewers: ['codex', 'gemini', 'opencode'] },
            ] },
            { reviewId: 'asked', sourceSessionId: 'here', updatedAt: 3, rounds: [{ state: 'completed', finishedAt: 4, asksYou: true }] },
        ];
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const widget = (shown: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={shown}>
                <ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />
            </PluginSurfaceFocusEligibilityProvider>
        );
        const page = await renderScreen(widget(false));
        try {
            expect(reviewReads).toEqual([]);
            await page.update(widget(true));
            await vi.waitFor(() => expect(page.findByTestId('since.needsYou.review:asked')).not.toBeNull());
            expect(page.findByTestId('since.cameBack.review:letter:2')).not.toBeNull();
            expect(page.getTextContent(page.findByTestId('since.cameBack.review:letter:1')!)).toContain('Claude, Codex, and OpenCode');
            expect(page.getTextContent(page.findByTestId('since.cameBack.review:letter:2')!)).toContain('Codex, Gemini, and OpenCode');
            // Nothing else came back; All results lists the Reviews too.
            expect(page.findByTestId('since.allResults')).not.toBeNull();
            expect(page.findByTestId('since.cameBack.review:other-shop-0:1')).toBeNull();
            expect(page.findByTestId('since.needsYou.review:other-shop-0')).toBeNull();
            expect(page.findByTestId('since.needsYou.review:private')).toBeNull();
            expect(page.findByTestId('since.cameBack.review:asked:1')).toBeNull();
            expect(page.findByTestId('since.empty')).toBeNull();
            expect(reviewReads).toEqual([
                { sourceSessionIds: projectSessionIds, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 },
                { sourceSessionIds: projectSessionIds, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, scope: 'needsYou' },
                { reviewIds: ['asked', 'letter'], limit: 2, includeRoundEvidence: true },
            ]);
        } finally { await page.unmount(); }
    });

    it('finds an older question among 300 Reviews with two list reads and one evidence batch', async () => {
        const { serverId, workspaceRef, projectSessionIds } = seedProjectConversations(1);
        reviews = [
            ...Array.from({ length: 299 }, (_, index) => ({
                reviewId: `finished-${index}`, sourceSessionId: 'here', updatedAt: 400 - index,
                rounds: [{ state: 'completed' as const, finishedAt: 400 - index }],
            })),
            { reviewId: 'asked', sourceSessionId: 'here', updatedAt: 1, rounds: [{ state: 'completed', finishedAt: 1, asksYou: true }] },
        ];
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const page = await renderScreen(<ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
        try {
            await vi.waitFor(() => expect(page.findByTestId('since.needsYou.review:asked')).not.toBeNull());
            expect(page.findByTestId('since.cameBack.review:finished-0:1')).not.toBeNull();
            expect(page.findByTestId('since.empty')).toBeNull();
            const selection = { sourceSessionIds: projectSessionIds, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 };
            expect(reviewReads).toEqual([
                selection, { ...selection, scope: 'needsYou' },
                { reviewIds: ['asked', 'finished-0', 'finished-1', 'finished-2'], limit: 4, includeRoundEvidence: true },
            ]);
        } finally { await page.unmount(); }
    });

    it('starts both lists together, suppresses reassurance on failure and caps the waiting count after retry', async () => {
        const { serverId, workspaceRef, projectSessionIds } = seedProjectConversations(1);
        reviews = [
            { reviewId: 'finished', sourceSessionId: 'here', updatedAt: 100, rounds: [{ state: 'completed', finishedAt: 100 }] },
            ...Array.from({ length: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 + 1 }, (_, index) => ({
                reviewId: `waiting-${index}`, sourceSessionId: 'here', updatedAt: 90 - index,
                rounds: [{ state: 'completed' as const, finishedAt: 90 - index, asksYou: true as const }],
            })),
        ];
        const attention = createDeferred<void>();
        beforeReviewRead = async read => {
            if (read.scope !== 'needsYou') return null;
            await attention.promise;
            return Response.json({ error: 'unavailable' }, { status: 503 });
        };

        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const page = await renderScreen(<ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
        try {
            const selection = { sourceSessionIds: projectSessionIds, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 };
            const scoped = { ...selection, scope: 'needsYou' };
            await vi.waitFor(() => expect(reviewReads).toEqual([selection, scoped]));
            expect(page.getTextContent()).not.toContain(t('sessionCompanion.overview.nothingNeedsYou'));
            expect(page.findByTestId('since.failed')).toBeNull();

            await act(async () => attention.resolve());
            await vi.waitFor(() => expect(page.findByTestId('since.failed')).not.toBeNull());
            expect(page.getTextContent()).not.toContain(t('sessionCompanion.overview.nothingNeedsYou'));

            beforeReviewRead = undefined;
            await page.pressByTestIdAsync('since.failed-action');
            await vi.waitFor(() => expect(page.findByTestId('since.cameBack.review:finished:1')).not.toBeNull());
            const inbox = page.findByTestId('since.needsYou.inbox');
            expect(inbox).not.toBeNull();
            expect(page.getTextContent(inbox!)).toContain(t('sessionCompanion.overview.waitInInbox', { count: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 }));
            expect(page.findByTestId('since.failed')).toBeNull();
            expect(page.findByTestId('since.empty')).toBeNull();
            expect(reviewReads).toEqual([
                selection, scoped,
                selection, scoped,
                { reviewIds: ['waiting-0', 'waiting-1', 'waiting-2', 'finished'], limit: 4, includeRoundEvidence: true },
            ]);
        } finally {
            attention.resolve();
            await page.unmount();
        }
    });

    it('asks the person for a returned document whose Review names no conversation, and says in its row how that Review stands', async () => {
        const { serverId, workspaceRef } = seedProjectConversations(1);
        const artifactId = '11111111-1111-4111-8111-111111111131';
        boundary!.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: artifactId, title: 'Letter', isDecrypted: true, headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 2, rawHeader: { kind: 'markdown', title: 'Letter' }, body: 'Dear all',
            provenance: { projectKey: 'anchor', returned: { v: 1, at: 2, by: { kind: 'session', id: 'here' } } } }, 'nora'));
        reviews = [{ reviewId: 'asked', sourceSessionId: null, updatedAt: 9, rounds: [
            { state: 'completed', finishedAt: 9, subject: { artifactId, bodyVersion: 1 }, reviewers: ['claude'], asksYou: true },
        ] }];
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const page = await renderScreen(<ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
        try {
            await vi.waitFor(() => expect(page.findByTestId('since.needsYou.review:asked')).not.toBeNull());
            await vi.waitFor(() => expect(page.getTextContent(page.findByTestId(`since.cameBack.${artifactId}`)!)).toContain('Claude'));
            expect(page.getTextContent()).not.toContain(t('sessionCompanion.overview.nothingNeedsYou'));
            expect(page.findByTestId('since.cameBack.review:asked:1')).toBeNull();
        } finally { await page.unmount(); }
    });

    it('keeps the empty heading during a pushed refresh of settled lists', async () => {
        const { serverId, workspaceRef } = seedProjectConversations(1);
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const page = await renderScreen(<ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
        const response = createDeferred<void>();
        const heading = t('sessionCompanion.overview.nothingNeedsYou');
        try {
            await vi.waitFor(() => expect(page.getTextContent()).toContain(heading));
            const before = reviewReads.length;
            beforeReviewRead = async () => { await response.promise; return null; };
            await act(async () => {
                publishHomeAccountChange(serverId, ['changed-review'], {
                    feedPageConsumed: true, changeKinds: ['artifact'], artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
                });
            });
            await vi.waitFor(() => expect(reviewReads.length - before).toBe(2));
            expect(page.getTextContent()).toContain(heading);
            await act(async () => response.resolve());
            expect(page.getTextContent()).toContain(heading);
        } finally {
            response.resolve();
            await page.unmount();
        }
    });

    it.each([2, 4])('keeps finished rounds and %i waiting Reviews until a new conversation selection answers', async waiting => {
        const { serverId, workspaceRef } = seedProjectConversations(1);
        reviews = [
            { reviewId: 'new-result', sourceSessionId: 'here-0', updatedAt: 12, rounds: [{ state: 'completed', finishedAt: 12 }] },
            { reviewId: 'new-question', sourceSessionId: 'here-0', updatedAt: 11, rounds: [{ state: 'completed', finishedAt: 11, asksYou: true }] },
            { reviewId: 'letter', sourceSessionId: 'here', updatedAt: 10, rounds: [{ state: 'completed', finishedAt: 10 }] },
            ...Array.from({ length: waiting }, (_, index) => ({
                reviewId: `waiting-${index}`, sourceSessionId: 'here', updatedAt: 9 - index,
                rounds: [{ state: 'completed' as const, finishedAt: 9 - index, asksYou: true as const }],
            })),
        ];
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const widget = (checkout = workspaceRef) => <ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: checkout.projectKey, checkout }} serverId={serverId} testID="since" />;
        const page = await renderScreen(widget());
        const lists = createDeferred<void>();
        const evidence = createDeferred<void>();
        const otherProject = createDeferred<void>();
        const inboxCount = (count: number) => t('sessionCompanion.overview.waitInInbox', { count });
        const letter = 'since.cameBack.review:letter:1';
        const result = 'since.cameBack.review:new-result:1';
        const oldQuestion = 'since.needsYou.review:waiting-0';
        const newQuestion = 'since.needsYou.review:new-question';
        const expectOldAnswer = () => {
            expect(page.findByTestId(letter)).not.toBeNull();
            if (waiting === 4) {
                expect(page.getTextContent()).toContain(inboxCount(waiting));
            } else {
                expect(page.findByTestId(oldQuestion)).not.toBeNull();
                expect(page.findByTestId(newQuestion)).toBeNull();
            }
        };
        try {
            await vi.waitFor(expectOldAnswer);
            beforeReviewRead = async read => {
                if (read.sourceSessionIds?.length === 2) await lists.promise;
                if (read.reviewIds?.includes('new-result')) await evidence.promise;
                return null;
            };
            await act(async () => { seedProjectConversations(2); });
            await vi.waitFor(() => expect(reviewReads.filter(read => read.sourceSessionIds?.length === 2)).toHaveLength(2));
            expectOldAnswer();
            await act(async () => lists.resolve());
            await vi.waitFor(() => expect(reviewReads.some(read => read.reviewIds?.includes('new-result'))).toBe(true));
            expectOldAnswer();
            await act(async () => evidence.resolve());
            await vi.waitFor(() => expect(page.findByTestId(result)).not.toBeNull());
            if (waiting === 4) {
                expect(page.getTextContent()).toContain(inboxCount(waiting + 1));
            } else {
                expect(page.findByTestId(newQuestion)).not.toBeNull();
            }

            await act(async () => { seedProjectConversations(2, false); });
            await vi.waitFor(() => expect(page.findByTestId(letter)).toBeNull());
            expect(page.findByTestId(oldQuestion)).toBeNull();
            expect(page.findByTestId(newQuestion)).not.toBeNull();
            expect(page.findByTestId('since.needsYou.inbox')).toBeNull();
            expect(page.findByTestId(result)).not.toBeNull();

            beforeReviewRead = async read => {
                if (read.sourceSessionIds?.includes('elsewhere')) await otherProject.promise;
                return null;
            };
            await page.update(widget({ ...workspaceRef, id: 'other-checkout', rootPath: '/other', projectKey: 'other-project' }));
            await vi.waitFor(() => expect(reviewReads.filter(read => read.sourceSessionIds?.includes('elsewhere'))).toHaveLength(2));
            expect(page.findByTestId(result)).toBeNull();
            expect(page.findByTestId(newQuestion)).toBeNull();
            await act(async () => otherProject.resolve());
            await vi.waitFor(() => expect(page.getTextContent()).toContain(t('sessionCompanion.overview.nothingNeedsYou')));
        } finally {
            lists.resolve();
            evidence.resolve();
            otherProject.resolve();
            await page.unmount();
        }
    });
});
