import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { questionCorrectionLocalId, questionCorrectionMessageMeta } from '@/sync/ops/questionCorrection/questionCorrection';
import type { DecisionHistoryResult } from '@/activity/history/decisionHistoryTypes';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import type { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import { createServedHomeAccountToken, installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
    createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionListRenderableSessionFixture,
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
    correctionInputs?: (serverId: string, sessionId: string, cipher?: SessionEncryption) => Promise<readonly unknown[]>,
    encrypted = false,
) {
    const original = storage.getState();
    let workspaceRefs: readonly WorkspaceRefV1[] = [];
    const secret = new Uint8Array(32).fill(61);
    const encryption = encrypted ? await Encryption.create(secret) : undefined;
    if (encryption) await encryption.initializeSessions(new Map(Object.keys(recorded).map(id => [id, null])));
    const home = await serveAccountHomes({
        homes: [{ key: 'main', serverUrl: 'https://history-page.test', accountId: homeAccount,
            ...(encrypted ? {
                accountMode: 'e2ee' as const,
                credentials: { token: createServedHomeAccountToken(homeAccount), secret: encodeBase64(secret, 'base64url') },
                encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            } : { encryptionCurrentness: createPlainAccountEncryptionCurrentnessFixture }) }],
        async route(request) {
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
                return Response.json(encrypted ? { status: 'listed', rows: [], coverage: 'complete' }
                    : createPlainProjectAccountRowListFixture({ workspaceRefs }));
            }
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            if (isAway()) return new Response('', { status: 502 });
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            const results = await Promise.all(sessionIds.map(async sessionId => {
                if (sessionId === 'inaccessible') return { sessionId, detail: { status: 403, body: { error: 'forbidden' } } };
                const cipher = encryption?.getSessionEncryption(sessionId) ?? undefined;
                const completion = correctionInputs && sessionId === 'own'
                    ? { ...own, arguments: { questions: [{ question: 'Where should it go?', options: [{ label: 'Mug' }, { label: 'Cup' }] }] },
                        answers: { 'Where should it go?': ['Mug'] } } : recorded[sessionId as keyof typeof recorded];
                const state = { requests: {}, completedRequests: { [sessionId]: completion } };
                const base = createSessionFixture({ id: sessionId, agentState: state });
                const { role: _ownerRole, ...ownerAccess } = createSessionAccessFixture('owner');
                const session = cipher ? {
                    id: sessionId, createdAt: base.createdAt, updatedAt: base.updatedAt, seq: base.seq,
                    active: base.active, activeAt: base.activeAt, encryptionMode: 'e2ee', metadataLayoutVersion: 0,
                    metadata: await cipher.encryptMetadata({ ...base.metadata!, name: sessionId }),
                    share: null, effectiveAccess: { v: 1, ...ownerAccess, sources: [] },
                    metadataVersion: base.metadataVersion, agentState: await cipher.encryptAgentState(state),
                    agentStateVersion: base.agentStateVersion, dataEncryptionKey: null,
                    responsibleAccountId: null, responsibleAccount: null,
                } : createPlainSessionByIdResponseFixture(base).session;
                const corrections = correctionInputs && request.url.searchParams.get('projection') === 'decision-history'
                    ? await correctionInputs(home.homes.main!.id, sessionId, cipher) : undefined;
                return { sessionId, ...(corrections ? { questionCorrections: corrections } : {}),
                    detail: { status: 200, body: { session, observationCursor: 1 } } };
            }));
            return Response.json({ results });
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
        if (correctionInputs) expect(home.requests.filter(request => request.path.includes('/messages'))).toEqual([]);
        expect(home.requests.some(request => request.path === '/v2/sessions/read-batch')).toBe(true);
    } finally {
        standardCleanup();
        await home.dispose();
        encryption?.retireAccountMaterial();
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

it('sends a correction from a cold decision to its own Home while another Home is active', async () => {
    const actionId = (await import('@happier-dev/protocol/actions/actionIds')).SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { loadHomeViewState, saveHomeViewState } = await import('@/sync/domains/server/serverProfiles');
    const { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionResponseEnvelopeV1Schema }
        = await import('@happier-dev/protocol/actions/externalActionApi');
    const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    installDisconnectedServerSocketBoundary();
    const before = storage.getState();
    const previousView = loadHomeViewState();
    const sessionId = 'own';
    const receiverHome = { key: 'source', accountId: homeAccount, currentAccount: true,
        serverUrl: 'https://history-correction-source.test', serverIdentityId: 'srv_history_correction_source' };
    const foreground = { key: 'active', accountId: 'foreground-account', currentAccount: true, serverUrl: 'https://history-correction-active.test' };
    const machineId = 'source-machine';
    const deliveries: unknown[] = [];
    const receiver = await createExternalActionAccountHttpBoundary({
        ...receiverHome, machineId, sessionId, actionId, tokenEpoch: 0, requesterInvocation: 'none', machine: { active: true },
        execute: () => { throw new Error('The receiving Home records the Send below'); },
    });
    const makeSession = (id: string) => createPlainSessionByIdResponseFixture(createSessionFixture({
        id, active: true, activeAt: Date.now(),
        metadata: { ...createSessionFixture().metadata!, machineId, flavor: 'codex' },
        agentState: { requests: {}, completedRequests: { own: { ...own,
            arguments: { questions: [{ question: 'Where should it go?', options: [{ label: 'Here' }, { label: 'There' }] }] },
        } } },
    }));
    const release = await installRealActionExecutorModuleLoader();
    const home = await serveAccountHomes({
        homes: [receiverHome, foreground],
        async route(request) {
            if (request.path.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({}));
            if (request.home !== receiverHome.key) return undefined;
            if (request.method === 'POST' && request.path === `/v1/actions/${actionId}`) {
                const authorization = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(request.body);
                const envelope = authorization.success ? authorization.data.envelope : ExternalActionRequestEnvelopeSchema.parse(request.body);
                if (envelope.v !== 1) throw new Error('Expected the plaintext Home Send');
                const input = envelope.input;
                if (!input || typeof input !== 'object') throw new Error('Expected the correction input');
                const localId = Reflect.get(input, 'localId');
                if (typeof localId !== 'string') throw new Error('Expected the correction delivery id');
                deliveries.push({ accountId: request.accountId, input });
                return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                    v: 1, requestId: envelope.requestId, actionId, execution: { ok: true, result: { status: 'accepted', localId } },
                }));
            }
            if (request.path === '/v2/sessions/read-batch') {
                const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
                return Response.json({ results: sessionIds.map(id => ({
                    sessionId: id, detail: { status: 200, body: { ...makeSession(id), observationCursor: 1 } },
                })) });
            }
            if (request.path === `/v2/sessions/${sessionId}`) return Response.json(makeSession(sessionId));
            return (await receiver.handle(request.url, { method: request.method, headers: request.headers, signal: request.signal,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })) ?? undefined;
        },
    });
    try {
        const source = home.homes.source!;
        const active = home.homes.active!;
        const scope = { serverId: source.id, accountId: homeAccount };
        route.params = { serverId: source.id, sessionId,
            decision: pendingRequestOccurrenceKey({ ...scope, sessionId, requestId: 'own', requestCreatedAt: requestedAt }) };
        publishAppliedActiveServerSnapshot({ serverId: active.id, serverUrl: active.serverUrl, generation: 0 });
        await saveHomeViewState({ version: 1, groups: [{ id: 'history-homes', name: 'History Homes',
            serverIds: [source.id, active.id], presentation: 'grouped' }], activeTargetKind: 'group', activeTargetId: 'history-homes' });
        storage.setState({ profileScope: { serverId: active.id, accountId: foreground.accountId }, sessions: {}, socketStatus: 'connected',
            ordinarySessionListMembershipByServerId: { [source.id]: [sessionId] },
            sessionListRowsByServerId: { [source.id]: { [sessionId]: createSessionListRenderableSessionFixture({ id: sessionId }) } },
        });
        const { DecisionHistoryPage } = await import('./DecisionHistoryPage');
        const screen = await renderScreen(<DecisionHistoryPage />);
        await expect.poll(() => screen.findByTestId('decision-history.detail')).not.toBeNull();
        expect(screen.findByTestId('decision-history.correct')).not.toBeNull();
        expect(screen.getTextContent(screen.findByTestId('decision-history.detail')!)).toContain('Where should it go?');
        await screen.pressByTestIdAsync('decision-history.correct');
        await screen.pressByTestIdAsync('ask-user-question.option:0:1');
        await screen.pressByTestIdAsync('decision-history.send');
        await expect.poll(() => deliveries).toEqual([{
            accountId: homeAccount,
            input: expect.objectContaining({ sessionId, message: expect.stringContaining('There'), localId: expect.stringMatching(/^question-correction-/) }),
        }]);
        expect(home.httpRequests.filter(request => request.path === `/v1/actions/${actionId}`)
            .map(({ home: key, accountId }) => [key, accountId])).toEqual([[receiverHome.key, homeAccount]]);
    } finally {
        standardCleanup();
        await saveHomeViewState(previousView ?? { version: 1, groups: [], activeTargetKind: 'server', activeTargetId: home.homes.active!.id });
        await home.dispose();
        release();
        storage.setState({ profileScope: before.profileScope, sessions: before.sessions, socketStatus: before.socketStatus,
            ordinarySessionListMembershipByServerId: before.ordinarySessionListMembershipByServerId,
            sessionListRowsByServerId: before.sessionListRowsByServerId });
    }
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
                ...(blockKind === 'wait' ? { input: { document: { text, references: [], attachments: [] }, input: [] },
                    wait: { choices } } : {}),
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
                input: { document: { text: runId === run.id ? releaseQuestion : sessionQuestion, references: [], attachments: [] }, input: [] },
                wait: { choices: [{ id: 'yes', label: 'Approve' }] },
                result: 'yes' },
        })) };
    };
    const runList = (tooLarge = false) => Response.json({
        runs: [run, fromSession],
        displayEnvelopesByRunId: { ...releasePage.displayEnvelopesByRunId, ...sessionPage.displayEnvelopesByRunId },
        keyCensusByRunId: { ...releasePage.keyCensusByRunId, ...sessionPage.keyCensusByRunId },
        invocationProgressByRunId: { [run.id]: [finished(run.id)], [fromSession.id]: tooLarge ? null : [finished(fromSession.id)] },
    });
    const isIncomplete = () => Object.values(storage.getState().workflowRunListWindows).some(window => window?.answeredReviewsIncomplete);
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


it.each(['plain', 'e2ee'] as const)('rebuilds the %s list from delivered inputs and ignores a newer failed correction', async mode => {
    await withRenderedHistory(() => ({}), async screen => {
        await expect.poll(() => screen.getTextContent()).toContain('Cup');
        expect(screen.getTextContent()).not.toContain('Failed correction');
        expect(route.push).not.toHaveBeenCalled();
    }, undefined, undefined, async (serverId, sessionId, cipher) => {
        if (sessionId !== 'own') return [];
        const occurrence = { serverId, accountId: homeAccount, sessionId, requestId: sessionId, requestCreatedAt: requestedAt };
        const row = { occurrence };
        const message = async (answer: string, seq: number, failed: boolean) => {
            const draft = { answers: { 'Where should it go?': [answer] } };
            const id = questionCorrectionLocalId(row, draft);
            const raw = { role: 'user' as const, content: { type: 'text' as const, text: answer },
                meta: questionCorrectionMessageMeta(row, draft) };
            return {
                id, localId: id, seq, createdAt: completedAt + seq, updatedAt: completedAt + seq,
                messageRole: 'user', turnStartWitnessId: 'witness',
                ...(failed ? { notDelivered: { reason: 'abort' } } : {}),
                content: cipher ? { t: 'encrypted', c: await cipher.encryptRawRecord(raw) } : { t: 'plain', v: raw },
            };
        };
        return Promise.all([message('Cup', 1, false), message('Failed correction', 2, true)]);
    }, mode === 'e2ee');
});
