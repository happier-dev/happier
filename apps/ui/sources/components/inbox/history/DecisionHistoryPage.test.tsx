import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import type { DecisionHistoryResult } from '@/activity/history/decisionHistoryTypes';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
    createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { decisionHistoryRoute, type DecisionHistoryRouteScope } from './decisionHistoryRoute';
import { useEarlierDecisions } from './useEarlierDecisions';

const route = vi.hoisted(() => ({ params: {} as Record<string, string>, push: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const router = createExpoRouterMock({ pathname: '/inbox/history', params: () => route.params });
    router.spies.push.mockImplementation(route.push);
    return router.module;
});
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

afterEach(() => {
    standardCleanup();
    route.params = {};
    route.push.mockClear();
});

it('keeps loading pages with no decisions and stops when the cursor ends', async () => {
    let pages = 0;
    const hook = await renderHook(() => {
        const [hasMore, setHasMore] = React.useState(true);
        const loadMore = React.useCallback(async () => {
            pages += 1;
            if (pages === 2) setHasMore(false);
        }, []);
        const history = { rows: [], status: 'ready', hasMore, loadMore, refreshing: false } satisfies Partial<DecisionHistoryResult>;
        return useEarlierDecisions(history);
    });
    await expect.poll(() => hook.getCurrent().looking).toBe(false);
    expect(pages).toBe(2);
    await act(async () => hook.getCurrent().lookEarlier());
    expect(pages).toBe(2);
});

const homeAccount = 'history-person';
const requestedAt = 50;
const completedAt = 60;
const own = {
    tool: 'AskUserQuestion', kind: 'user_action', status: 'approved' as const, createdAt: requestedAt, completedAt,
    arguments: { questions: [{ question: 'Where should it go?', options: [{ label: 'Here' }] }] },
    answers: { 'Where should it go?': ['Here'] }, answeredBy: { kind: 'person' as const, accountId: homeAccount },
};
const recorded = {
    own,
    lead: { ...own, arguments: { questions: [{ question: 'Which approach?' }] }, answers: { 'Which approach?': ['Simple'] },
        answeredBy: { kind: 'session' as const, sessionId: 'lead-session' } },
    approval: { tool: 'Bash', status: 'approved' as const, createdAt: requestedAt, completedAt, arguments: { command: 'pwd' } },
};

async function withRenderedHistory(
    params: (key: (id: string) => string, serverId: string) => Record<string, string>,
    check: (screen: Awaited<ReturnType<typeof renderScreen>>, key: (id: string) => string) => Promise<void>,
    isAway: () => boolean = () => false,
    runList?: (request: unknown) => Response,
) {
    const original = storage.getState();
    let workspaceRefs: readonly WorkspaceRefV1[] = [];
    const home = await serveAccountHomes({
        homes: [{ key: 'main', serverUrl: 'https://history-page.test', accountId: homeAccount,
            encryptionCurrentness: createPlainAccountEncryptionCurrentnessFixture }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: { workflows: { enabled: !!runList } } }));
            }
            if (request.path === '/v3/automations/runs/workflow-storage') {
                return runList?.(request.body) ?? Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
            }
            if (runList && request.path === '/v1/user/profiles') {
                return Response.json({ users: [{
                    id: 'other-person', name: 'Ada Chen', firstName: '', lastName: null, username: '',
                    avatar: null, bio: null, status: 'none', publicKey: null,
                }] });
            }
            if (request.path === '/v1/account/project-rows/list') {
                return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs }));
            }
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            if (isAway()) return new Response('', { status: 502 });
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            return Response.json({ results: sessionIds.map(sessionId => ({
                sessionId, detail: sessionId === 'inaccessible' ? { status: 403, body: { error: 'forbidden' } }
                    : { status: 200, body: { session: createPlainSessionByIdResponseFixture(createSessionFixture({
                        id: sessionId, agentState: { requests: {}, completedRequests: { [sessionId]: recorded[sessionId as keyof typeof recorded] } },
                    })).session, observationCursor: 1 } },
            })) });
        },
    });
    try {
        const target = home.homes.main!;
        const scope = { serverId: target.id, accountId: homeAccount };
        const key = (id: string) => pendingRequestOccurrenceKey({ ...scope, sessionId: id, requestId: id, requestCreatedAt: requestedAt });
        route.params = params(key, target.id);
        publishAppliedActiveServerSnapshot({ serverId: target.id, serverUrl: target.serverUrl, generation: 0 });
        const ids = [...Object.keys(recorded), 'inaccessible'];
        workspaceRefs = [
            { id: 'release-checkout', serverId: target.id, machineId: 'machine-1', rootPath: '/repo',
                createdAtMs: 1, projectKey: 'release-project' },
            { id: 'other-checkout', serverId: target.id, machineId: 'machine-2', rootPath: '/repo',
                createdAtMs: 1, projectKey: 'other-project' },
        ];
        storage.setState({
            profileScope: scope, sessions: {}, socketStatus: isAway() ? 'disconnected' : 'connected', ordinarySessionListMembershipByServerId: { [target.id]: ids },
            sessionListRowsByServerId: { [target.id]: Object.fromEntries(ids.map(id => [id, createSessionListRenderableSessionFixture({
                id, ...(id === 'lead' && runList ? { projectKey: 'release-project' } : {}),
            })])) },
        });
        if (runList) applyProjectAccountRowsFixture(storage, { workspaceRefs });
        const { DecisionHistoryPage } = await import('./DecisionHistoryPage');
        const screen = await renderScreen(<DecisionHistoryPage />);
        await check(screen, key);
        expect(home.requests.some(request => request.path === '/v2/sessions/read-batch')).toBe(true);
    } finally {
        standardCleanup();
        await home.dispose();
        storage.setState({
            projectAccountRows: original.projectAccountRows, profileScope: original.profileScope, sessions: original.sessions, socketStatus: original.socketStatus,
            ordinarySessionListMembershipByServerId: original.ordinarySessionListMembershipByServerId,
            sessionListRowsByServerId: original.sessionListRowsByServerId,
        });
    }
}

it('opens a cold ?decision link with no pending question', async () => {
    await withRenderedHistory(key => ({ decision: key('own') }), async screen => {
        await expect.poll(() => screen.findByTestId('decision-history.detail') !== null).toBe(true);
        expect(screen.getTextContent(screen.findByTestId('decision-history.detail')!)).toContain('Where should it go?');
    });
});

it('shows unavailable sources alongside readable decisions', async () => {
    await withRenderedHistory(() => ({}), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('own')}`) !== null).toBe(true);
        expect(screen.findByTestId(`decision-history.row:${key('approval')}`)).not.toBeNull();
        expect(screen.findByTestId('decision-history.partial')).not.toBeNull();
        expect(screen.findByTestId('decision-history.empty')).toBeNull();
    });
});

it('renders an approval without a change line when the change was unrecorded', async () => {
    await withRenderedHistory(key => ({ decision: key('approval') }), async screen => {
        await expect.poll(() => screen.findByTestId('decision-history.answer') !== null).toBe(true);
        expect(screen.getTextContent(screen.findByTestId('decision-history.answer')!)).toBe(t('inbox.work.history.approved'));
        const changeLabel = t('inbox.work.history.alsoAllowed', { items: 'example' }).replace('example', '');
        expect(screen.getTextContent(screen.findByTestId('decision-history.detail')!)).not.toContain(changeLabel);
    });
});

it('lists only answers given for the person when ?show=forYou is set', async () => {
    await withRenderedHistory(() => ({ show: 'forYou' }), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('lead')}`) !== null).toBe(true);
        expect(screen.findByTestId(`decision-history.row:${key('own')}`)).toBeNull();
        expect(screen.findByTestId(`decision-history.row:${key('approval')}`)).toBeNull();
    });
});

it('shows only the decisions of the Session it was opened for', async () => {
    await withRenderedHistory((_key, serverId) => ({ sessionId: 'approval', serverId }), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('approval')}`) !== null).toBe(true);
        expect(screen.findByTestId(`decision-history.row:${key('own')}`)).toBeNull();
    });
});

it('says only what is missing while its Home is away, and shows the decisions when the Home is back', async () => {
    let away = true;
    await withRenderedHistory(() => ({}), async (screen, key) => {
        await expect.poll(() => screen.findByTestId('decision-history.missing') !== null).toBe(true);
        expect(screen.getTextContent(screen.findByTestId('decision-history.missing')!)).toContain(t('inbox.work.history.sessionsMissing', { count: 4 }));
        expect(screen.findByTestId('decision-history.retry')).not.toBeNull();
        expect(screen.findByTestId('decision-history.partial')).toBeNull();
        expect(screen.findByTestId('decision-history.empty')).toBeNull();
        away = false;
        await act(async () => { storage.setState({ socketStatus: 'connected' }); });
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('own')}`) !== null).toBe(true);
        expect(screen.findByTestId('decision-history.missing')).toBeNull();
    }, () => away);
});

it('combines Session answers with Workflow reviews and opens their exact attempt', async () => {
    const run = createWorkflowRunSummaryFixture({
        id: 'release-run', ownerAccountId: homeAccount, state: 'succeeded', workflowCustodyState: 'settled',
        finishedAt: '2026-09-08T10:01:00.000Z',
    });
    const text = 'May we publish the test announcement?';
    const choices = [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Do not publish' }];
    const page = await createWorkflowRunListStorageFixture({
        runs: [run], metadata: { title: 'Release announcement' },
        definition: createWorkflowDefinitionFixture({
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
            blocks: [
                { kind: 'wait', id: 'publish', document: { text, references: [], attachments: [] }, choices },
                { kind: 'step', id: 'session-work', document: { text: 'Which approach?', references: [], attachments: [] },
                    input: [], result: { kind: 'text' }, pauseForReview: true },
            ],
        }),
    });
    const index = createWorkflowInvocationIndexFixture({
        runId: run.id, id: 'publish-review', sequence: '2', memberOrdinal: '1', attempt: '2', lifecycle: 'completed',
    });
    function settled(index: ReturnType<typeof createWorkflowInvocationIndexFixture>, blockKind: 'wait' | 'step', blockId: string) {
        return { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: homeAccount,
                runId: run.id, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            progress: { kind: 'happier.workflow-progress.v1', blockKind,
                invocationPath: { blockId, scope: [] }, attempt: index.attempt, logicalInvocationRecordId: index.id,
                previousAttemptRecordId: `${index.id}-previous`,
                timing: { startedAt: index.createdAt, finishedAt: '2026-09-08T10:01:00.000Z' },
                review: { resultSource: { kind: 'human', accountId: 'other-person' },
                    decision: { kind: 'use_result', requestedFromContentRevision: '0' } },
                result: blockKind === 'wait' ? 'yes' : 'Simple' },
        })) };
    }
    const operations: unknown[] = [];
    await withRenderedHistory(() => ({ show: 'forYou' }), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('lead')}`) !== null).toBe(true);
        await expect.poll(() => screen.getTextContent().split(text).length - 1).toBe(1);
        expect(screen.getTextContent().split('Which approach?').length - 1).toBe(1);
        expect(screen.getTextContent()).toContain('Approve');
        await expect.poll(() => screen.getTextContent()).toContain(t('workflows.run.answeredBy', { name: 'Ada Chen' }));
        expect(screen.findByTestId(`decision-history.row:${key('own')}`)).toBeNull();
        const row = screen.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('decision-history.row:')).find(node => screen.getTextContent(node).includes(text));
        expect(row?.props.accessibilityLabel).toContain('Release announcement');
        expect(screen.getTextContent().indexOf(text)).toBeLessThan(screen.getTextContent().indexOf('Which approach?'));
        await screen.pressByTestIdAsync(row!.props.testID);
        expect(route.push).toHaveBeenCalledWith(
            `/workflows/runs/release-run?invocationId=publish-review&invocationAttempt=2&serverId=${encodeURIComponent(storage.getState().profileScope!.serverId)}`,
        );
        expect(operations).toEqual(['list']);
    }, () => false, body => {
        const request = body as { operation?: string; request?: { includeAnsweredReviews?: true } };
        operations.push(request.operation);
        if (!request.request?.includeAnsweredReviews) return Response.json({ ...page, runs: [] });
        return Response.json({ ...page,
            invocationProgressByRunId: { [run.id]: [
                settled(index, 'wait', 'publish'),
                // A retained invocation of Session work can also carry a review stamp.
                // Its Session completion already belongs to History.
                settled({ ...index, id: 'lead', sequence: '3', memberOrdinal: '2' }, 'step', 'session-work'),
            ] },
        });
    });
});

it('keeps Workflow reviews to their Project and out of the History of one Session', async () => {
    const run = createWorkflowRunSummaryFixture({
        id: 'release-run', ownerAccountId: homeAccount, state: 'succeeded', workflowCustodyState: 'settled',
        finishedAt: '2026-09-08T10:01:00.000Z',
        where: { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'release-checkout' },
    });
    const fromSession = createWorkflowRunSummaryFixture({
        id: 'session-run', ownerAccountId: homeAccount, state: 'succeeded', workflowCustodyState: 'settled',
        finishedAt: run.finishedAt, machineId: 'machine-2', origin: { kind: 'direct', originSessionId: 'own' },
        where: { machineId: 'machine-2', directory: '/repo', workspaceRefId: 'other-checkout' },
    });
    const definition = (text: string) => createWorkflowDefinitionFixture({ blocks: [
        { kind: 'wait', id: 'question', document: { text, references: [], attachments: [] }, choices: [{ id: 'yes', label: 'Approve' }] },
    ] });
    const releaseQuestion = 'Publish the release notes?';
    const sessionQuestion = 'Send the Session draft?';
    const releasePage = await createWorkflowRunListStorageFixture({ runs: [run], definition: definition(releaseQuestion) });
    const sessionPage = await createWorkflowRunListStorageFixture({ runs: [fromSession], definition: definition(sessionQuestion) });
    const finished = (runId: string) => {
        const index = createWorkflowInvocationIndexFixture({ runId, id: 'question-' + runId, lifecycle: 'completed' });
        return { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: homeAccount,
                runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', invocationPath: { blockId: 'question', scope: [] },
                attempt: index.attempt, logicalInvocationRecordId: index.id,
                timing: { startedAt: index.createdAt, finishedAt: '2026-09-08T10:01:00.000Z' },
                review: { resultSource: { kind: 'human', accountId: 'other-person' },
                    decision: { kind: 'use_result', requestedFromContentRevision: '0' } },
                result: 'yes' },
        })) };
    };
    const runList = (tooLarge = false) => Response.json({
        runs: [run, fromSession],
        acceptedEnvelopesByRunId: { ...releasePage.acceptedEnvelopesByRunId, ...sessionPage.acceptedEnvelopesByRunId },
        keyCensusByRunId: { ...releasePage.keyCensusByRunId, ...sessionPage.keyCensusByRunId },
        invocationProgressByRunId: { [run.id]: [finished(run.id)], [fromSession.id]: tooLarge ? null : [finished(fromSession.id)] },
    });
    const isIncomplete = () => Object.values(storage.getState().workflowRunListWindows).some(window => window.answeredReviewsIncomplete);
    const routeParams = (scope: DecisionHistoryRouteScope) =>
        Object.fromEntries(new URL(decisionHistoryRoute(scope), 'https://history-page.test').searchParams);
    await withRenderedHistory((_key, serverId) => routeParams({ serverId, workspaceRefId: 'release-checkout' }), async screen => {
        await expect.poll(() => screen.getTextContent()).toContain(releaseQuestion);
        expect(screen.getTextContent()).not.toContain(sessionQuestion);
        expect(isIncomplete()).toBe(false);
    }, () => false, () => runList());
    await withRenderedHistory((_key, serverId) => routeParams({ serverId, sessionId: 'own' }), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('own')}`) !== null).toBe(true);
        expect(screen.getTextContent()).not.toContain(sessionQuestion);
        expect(screen.getTextContent()).not.toContain(releaseQuestion);
    }, () => false, () => runList());
    // One Run's reviews didn't fit the Home's response: the others stand, and the page says that something is missing.
    await withRenderedHistory((_key, serverId) => routeParams({ serverId, workspaceRefId: 'release-checkout' }), async screen => {
        await expect.poll(() => screen.getTextContent()).toContain(releaseQuestion);
        expect(isIncomplete()).toBe(true);
        expect(screen.findByTestId('decision-history.partial')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(sessionQuestion);
    }, () => false, () => runList(true));
});
