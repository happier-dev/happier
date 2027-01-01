import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { SessionQuestionContextV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
import { createActionExecutor, ActionsSettingsV1Schema } from '@happier-dev/protocol/actions';
import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { projectWork } from '@/components/sessions/work/workProjection';
import { createActionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { createActionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { registerMountedWorkReadOwner, invokeMountedWorkRead } from './mountedWorkReadAction';
import { registerMountedInboxReadOwner } from './mountedWorkReadAction';
import { ApprovalRequestV2Schema} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1} from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createInboxAttentionFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { workflowRunRowFromAutomationRun } from '@/sync/store/domains/workflowRuns';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { createAccountNoticeInvestigation } from '@/hooks/inbox/accountNoticeInvestigation';
import { createFrontDoorActionExecute as createFixtureActionExecute } from './frontDoorRuntimeActionExecutor';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { SessionReadStateSetResultV1Schema } from '@happier-dev/protocol/sessions/readState/actions';
import { SessionReadStateRouteRequestBodyV1Schema, SessionReadStateRouteSuccessResponseV1Schema } from '@happier-dev/protocol/sessions/readState/api';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

it('acknowledges an exact Inbox address from voice through the production bulk-read owner', async () => {
    installDisconnectedServerSocketBoundary();
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {} });
    const writes: unknown[] = [];
    const home = await serveSessionActionHome({
        homes: [{ key: 'session', serverUrl: 'https://session-actions.test', accountId: 'session-account', currentAccount: true }],
        route: request => {
            if (request.path === '/v1/features') return Response.json(features);
            if (request.method !== 'POST' || request.path !== '/v2/sessions/read-state') return undefined;
            writes.push({ accountId: request.accountId, body: request.body });
            return Response.json({ results: [{ sessionId: 'worker', success: true, ...SessionReadStateSetResultV1Schema.parse({
                state: 'read', lastViewedSessionSeq: 12, didChange: true,
            }) }] });
        },
    });
    const disconnect = await home.restoreActiveConnection();
    const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
    try {
        const response = await createFrontDoorActionExecute()('inbox.mark_all_read', {
            targets: [{ serverId: home.serverId, sessionId: 'worker' }],
        }, { surface: 'voice', serverId: home.serverId, runtimeAccountId: 'session-account' });
        expect(response).toEqual({ ok: true, result: {
            results: [{ serverId: home.serverId, sessionId: 'worker', status: 'succeeded' }],
        } });
        if (!response.ok) throw new Error('Expected voice Inbox acknowledgement');
        expect(AppShellActionOutputSchemas['inbox.mark_all_read'].parse(response.result)).toEqual(response.result);
        expect(writes).toEqual([{ accountId: 'session-account', body: { sessionIds: ['worker'] } }]);
    } finally { await disconnect(); await home.dispose(); }
});

it.each([5, 40, 200])('marks %i Inbox Sessions with one Home write and reports the failed Session', async total => {
    installDisconnectedServerSocketBoundary();
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {} });
    const writes: string[] = [];
    const read = { success: true, state: 'read', lastViewedSessionSeq: 12, didChange: true };
    const home = await serveSessionActionHome({
        homes: [{ key: 'session', serverUrl: 'https://inbox-read-count.test', accountId: 'reader', currentAccount: true }],
        route: request => {
            if (request.path === '/v1/features') return Response.json(features);
            if (request.method !== 'POST' || !request.path.endsWith('/read-state')) return undefined;
            writes.push(request.path);
            if (request.path === '/v2/sessions/read-state') {
                const { sessionIds } = request.body as { sessionIds: string[] };
                return Response.json({ results: sessionIds.map(sessionId => ({
                    sessionId,
                    ...(sessionId === 'unread-0' ? { error: 'Forbidden' } : read),
                })) });
            }
            return request.path.includes('/unread-0/')
                ? Response.json({ error: 'Forbidden' }, { status: 403 })
                : Response.json(read);
        },
    });
    const disconnect = await home.restoreActiveConnection();
    try {
        const targets = Array.from({ length: total }, (_, index) => ({ serverId: home.serverId, sessionId: `unread-${index}` }));
        const response = await createFixtureActionExecute()('inbox.mark_all_read', { targets },
            { surface: 'voice', serverId: home.serverId, runtimeAccountId: 'reader' });
        expect(response).toEqual({ ok: true, result: { results: targets.map((target, index) => (
            index === 0 ? { ...target, status: 'failed', reasonCode: 'forbidden' } : { ...target, status: 'succeeded' }
        )) } });
        if (!response.ok) throw new Error('Expected per-Session results');
        expect(AppShellActionOutputSchemas['inbox.mark_all_read'].parse(response.result)).toEqual(response.result);
        expect(writes).toEqual(['/v2/sessions/read-state']);
    } finally { await disconnect(); await home.dispose(); }
});

it.each([
    { policy: { enabled: false }, reasonCode: 'action_disabled' },
    { policy: { approvalRequiredSurfaces: ['ui'] }, reasonCode: 'action_interactive_review_required' },
])('keeps the Inbox unread when the Home’s manual read policy blocks the write (%j)', async ({ policy, reasonCode }) => {
    installDisconnectedServerSocketBoundary();
    const writes: unknown[] = [];
    const home = await serveSessionActionHome({
        homes: [{ key: 'reader', serverUrl: 'https://inbox-read-policy.test', accountId: 'reader', currentAccount: true,
            settings: { actionsSettingsV1: { v: 1, actions: { 'session.read_state.set': policy } } },
        }],
        route: request => {
            if (request.path === '/v1/features') return Response.json({ features: {}, capabilities: {} });
            if (request.method !== 'POST' || !request.path.endsWith('/read-state')) return undefined;
            writes.push(request.body);
            return Response.json({ results: ['a', 'b'].map(sessionId => ({
                sessionId, success: true, state: 'read', lastViewedSessionSeq: 2, didChange: true,
            })) });
        },
    });
    const disconnect = await home.restoreActiveConnection();
    try {
        const targets = ['a', 'b'].map(sessionId => ({ serverId: home.serverId, sessionId }));
        const response = await createFixtureActionExecute()('inbox.mark_all_read', { targets },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: home.serverId });
        expect(response).toEqual({ ok: true, result: { results: targets.map(target => ({
            ...target, status: 'failed', reasonCode,
        })) } });
        expect(writes).toEqual([]);
    } finally { await disconnect(); await home.dispose(); }
});

it('marks only the calling Account’s Home for an Agent and marks both Homes from the Inbox', async () => {
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {} });
    const readByAccount: string[] = [];
    const home = await serveSessionActionHome({
        homes: [
            { key: 'other', serverUrl: 'https://other-inbox.test', accountId: 'other-account' },
            { key: 'agent', serverUrl: 'https://agent-inbox.test', accountId: 'agent-account', currentAccount: true },
        ],
        route: request => {
            if (request.path === '/v1/features') return Response.json(features);
            if (request.method !== 'POST' || request.path !== '/v2/sessions/read-state' || !request.accountId) return undefined;
            expect(request.body).toEqual({ sessionIds: ['worker'] });
            const didChange = !readByAccount.includes(request.accountId);
            readByAccount.push(request.accountId);
            return Response.json({ results: [{ sessionId: 'worker', success: true, ...SessionReadStateSetResultV1Schema.parse({
                state: 'read', lastViewedSessionSeq: 12, didChange,
            }) }] });
        },
    });
    try {
        const targets = [
            { serverId: home.homes.agent!.id, sessionId: 'worker' },
            { serverId: home.homes.other!.id, sessionId: 'worker' },
        ];
        const { createUiClientActionReverseHandler } = await import('./clientActionReverseDispatch');
        const receive = createUiClientActionReverseHandler({
            serverId: targets[0]!.serverId, accountId: 'agent-account', machineId: 'machine', sessionScoped: false,
            isCurrent: () => true,
        });
        const agentResult = await receive({
            v: 1, actionId: 'inbox.mark_all_read', input: { targets },
            context: { surface: 'agent', authority: 'account_automation',
                actionCaller: { kind: 'session', sessionId: 'worker', starterDepth: 0, turnDepth: 0 } },
        }, { signal: new AbortController().signal });
        const readAfterAgent = readByAccount.slice();

        const { useInboxSessionReadMarking } = await import('@/hooks/inbox/useInboxSessionReadMarking');
        const inboxTargets = targets.map(target => ({ ...target, key: sessionAddressKey(target), readState: 'unread' as const }));
        const inbox = await renderHook(() => useInboxSessionReadMarking(inboxTargets, {}));
        try {
            await act(async () => {
                expect(await inbox.getCurrent().markRead(inboxTargets)).toEqual(
                    new Map(inboxTargets.map(({ key }) => [key, 'succeeded'])),
                );
            });
        } finally { await inbox.unmount(); }

        expect(readByAccount.slice(readAfterAgent.length).sort()).toEqual(['agent-account', 'other-account']);
        expect(agentResult).toEqual({ v: 1, execution: { ok: true, result: { results: [
            { ...targets[0], status: 'succeeded' },
            { ...targets[1], status: 'skipped' },
        ] } } });
        expect(readAfterAgent).toEqual(['agent-account']);
    } finally { await home.dispose(); }
});

it('clears a manually unread Session on an unfocused Home from the mounted Inbox', async () => {
    installDisconnectedServerSocketBoundary();
    const { buildInboxSessionPresentation } = await import('@/activity/presentation/buildInboxSessionPresentation');
    const { useActivityOverview } = await import('@/activity/source/useActivityOverview');
    const { useInboxSessionReadMarking } = await import('@/hooks/inbox/useInboxSessionReadMarking');
    const { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionOwnerViewerFixture }
        = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { sessionSetManualReadStateWithServerScope } = await import('@/sync/ops/sessionReadState');
    const { sync } = await import('@/sync/syncEngine');
    const { storage } = await import('@/sync/domains/state/storage');
    const now = Date.now();
    const main = createSessionFixture({ id: 'main-session', seq: 12, latestReadyEventSeq: 12,
        latestTurnStatus: 'completed', lastViewedSessionSeq: 11, unreadSince: now });
    const other = createSessionFixture({ id: 'other-session', seq: 9, latestReadyEventSeq: 9,
        latestTurnStatus: 'completed', lastViewedSessionSeq: 9, unreadSince: null });
    const readResponses: Array<{ home: string; status: number; state: string; lastViewedSessionSeq: number; didChange: boolean }> = [];
    const sessionReads: string[] = [];
    const home = await serveSessionActionHome({
        homes: [
            { key: 'other', serverUrl: 'https://other-ready-inbox.test', accountId: 'other-account', accountMode: 'plain' },
            { key: 'main', serverUrl: 'https://main-ready-inbox.test', accountId: 'main-account', accountMode: 'plain', currentAccount: true },
        ],
        route: request => {
            if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }));
            const session = request.home === 'main' ? main : other;
            const path = `/v2/sessions/${session.id}`;
            if (request.method === 'GET' && request.path === path) {
                sessionReads.push(request.home);
                const { session: record } = createPlainSessionByIdResponseFixture(session);
                return Response.json({ session: { ...record, latestReadyEventSeq: session.latestReadyEventSeq,
                    viewer: createSessionOwnerViewerFixture(session) } });
            }
            const batch = request.path === '/v2/sessions/read-state';
            if (request.method !== 'POST' || (!batch && request.path !== `${path}/read-state`)) return undefined;
            expect(request.accountId).toBe(`${request.home}-account`);
            if (batch) expect(request.body).toEqual({ sessionIds: [session.id], shownSessionSeqs: { [session.id]: session.seq } });
            const state = batch ? 'read' : SessionReadStateRouteRequestBodyV1Schema.parse(request.body).state;
            const lastViewedSessionSeq = state === 'read' ? session.seq : session.seq - 1;
            const didChange = session.lastViewedSessionSeq !== lastViewedSessionSeq;
            session.lastViewedSessionSeq = lastViewedSessionSeq;
            session.unreadSince = state === 'unread' ? now : null;
            const result = SessionReadStateRouteSuccessResponseV1Schema.parse({
                success: true, state, lastViewedSessionSeq, didChange, viewer: createSessionOwnerViewerFixture(session),
            });
            const response = Response.json(batch ? { results: [{ sessionId: session.id, ...result }] } : result);
            readResponses.push({ home: request.home, status: response.status, state, lastViewedSessionSeq, didChange });
            return response;
        },
    });
    const disconnect = await home.restoreActiveConnection();
    try {
        const mainAddress = { serverId: home.homes.main!.id, sessionId: main.id };
        const otherAddress = { serverId: home.homes.other!.id, sessionId: other.id };
        const reload = async (address: typeof mainAddress) => {
            await sync.ensureSessionVisibleForMessageRoute(address.sessionId, {
                serverId: address.serverId, fresh: true, hydrateMessages: false,
            });
            expect(storage.getState().sessions[address.sessionId]?.serverId).toBe(address.serverId);
        };
        await reload(mainAddress);
        await reload(otherAddress);
        expect(home.serverId).toBe(mainAddress.serverId);
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        for (const address of [mainAddress, otherAddress]) {
            const state = storage.getState();
            state.applyServerScopedSessionListRows(address.serverId,
                [buildSessionListRenderableFromSession(state.sessions[address.sessionId]!)],
                { source: 'ordinary', mode: 'replace' });
        }
        storage.getState().applyReady();

        const inbox = await renderHook(() => {
            const { overview, source } = useActivityOverview();
            const { markAllReadTargets } = buildInboxSessionPresentation({ overview });
            return { targets: markAllReadTargets, ...useInboxSessionReadMarking(markAllReadTargets, source) };
        });
        try {
            const targetAddresses = () => inbox.getCurrent().targets.map(({ serverId, sessionId }) => ({ serverId, sessionId }));
            expect(targetAddresses()).toEqual([mainAddress]);
            await act(async () => {
                expect(await sessionSetManualReadStateWithServerScope(other.id, 'unread', otherAddress))
                    .toMatchObject({ success: true, readState: 'unread', lastViewedSessionSeq: 8, didChange: true });
                // A background tab has also opened this exact Session's full snapshot.
                await reload(otherAddress);
            });
            expect(targetAddresses()).toEqual(expect.arrayContaining([mainAddress, otherAddress]));

            await act(async () => {
                const { markRead, targets } = inbox.getCurrent();
                expect(await markRead(targets)).toEqual(new Map(targets.map(({ key }) => [key, 'succeeded'])));
            });
            expect(readResponses.filter(({ state }) => state === 'read')).toHaveLength(2);
            expect(readResponses).toEqual(expect.arrayContaining([
                { home: 'main', status: 200, state: 'read', lastViewedSessionSeq: 12, didChange: true },
                { home: 'other', status: 200, state: 'read', lastViewedSessionSeq: 9, didChange: true },
            ]));
            expect(targetAddresses()).toEqual([]);
            sessionReads.length = 0;
            await act(async () => reload(otherAddress));
            expect(sessionReads).toContain('other');
            expect(targetAddresses()).toEqual([]);
        } finally { await inbox.unmount(); }
    } finally { await disconnect(); await home.dispose(); }
});

it.each([false, true])('reads canonical Inbox rows with Voice approval delegation=%s without disclosing private content', async canApproveRequests => {
    const settings = settingsParse({});
    const configuredSettings = settingsParse({ ...settings, ...normalizeVoiceSettingsLocalDelta({
        voice: { ...settings.voice, canApproveRequests },
    }, settings) });
    const home = await serveSessionActionHome({
        homes: [{ key: 'session', serverUrl: 'https://session-actions.test', accountId: 'session-account', currentAccount: true,
            settings: configuredSettings }],
        route: () => undefined,
    });
    const serverId = home.serverId;
    const run = createAutomationRunFixture({ id: 'weekly-run' });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'step' }, requestedSurface: 'agent',
        actionId: 'session.title.set', actionArgs: { sessionId: 'step', title: 'Private approval content' }, summary: 'Set title',
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId,
            caller: { kind: 'automationRun', automationId: run.automationId, runId: run.id,
                cause: { kind: 'manual', invokedAt: 1 } }, runId: run.id, sessionId: 'step',
            actionId: 'session.title.set', requestId: 'request-1' } });
    const approval: DecryptedArtifact = { id: 'approval-1', title: 'Set title',
        header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request), sessions: ['step'],
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true };
    const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [],
        automationRuns: [workflowRunRowFromAutomationRun(run)], automationServerId: serverId, openApprovals: [readOpenApprovalInboxEntry(approval)!],
        stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
    const model: InboxModel = {
        invokePluginSessionControl: async () => ({ kind: 'unavailable' }),
        source: { audienceScopes: new Map(), isDataReady: true, sessionsById: {}, sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} },
        ...createInboxAttentionFixture(serverId),
        noticeInvestigation: createAccountNoticeInvestigation({ scope: { serverId, accountId: 'session-account' },
            isCurrent: () => false, execute: createFixtureActionExecute() }),
        automationAttentionItems: [{ key: `automation-run:${run.id}`, run,
            route: `/workflows/runs/${run.id}?target=occurrence&automationId=${run.automationId}` }],
        openApprovals: [approval], openUsageNotices: [], friendRequests: [],
        sessionPresentation: { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] },
        workGroups: groups, targetBySessionAddress: new Map(), actionOperationEntries: [], pendingReadKeys: new Set(),
        readUnavailableReasonBySessionAddress: new Map(), markAllReadUnavailableReason: null,
        markAllPending: false, isLoading: false, hasPrimaryAttention: true, hasContent: true, showCaughtUp: false, spansHomes: false,
        confirmMachineSignIn: async () => { throw new Error('Unexpected Machine sign-in confirmation'); },
        dismissUsageNotice: async () => {}, markRead: async () => new Map(), resolveActionOperation: () => {},
        settle: async () => {}, setReminder: async () => {},
    };
    let current = true;
    let snapshot = model;
    const remove = registerMountedInboxReadOwner({ scope: { serverId, accountId: 'session-account' },
        isCurrent: () => current, read: () => ({ model: snapshot, liveItemsIncomplete: false }) });
    const context = { surface: 'voice' as const, serverId, runtimeAccountId: 'session-account' };
    const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
    const execute = createFrontDoorActionExecute();
    try {
        const { storage } = await import('@/sync/domains/state/storage');
        const version = (storage.getState().settingsVersion ?? 0) + 1;
        home.replaceAccountSettings('session', { settings: configuredSettings, version });
        storage.getState().applySettingsForScope({ serverId, accountId: 'session-account' }, configuredSettings, version);
        expect(storage.getState().settings.voice.canApproveRequests).toBe(canApproveRequests);
        const response = await execute('inbox.get', {}, { surface: 'voice', serverId });
        expect(await execute('inbox.get', {}, { ...context, surface: 'ui' })).toEqual(response);
        expect(await execute('inbox.get', {}, { ...context, surface: 'cli' })).toEqual(response);
        expect(response.ok).toBe(true);
        if (!response.ok) throw new Error('Expected a readable mounted Inbox');
        const result = AppShellActionOutputSchemas['inbox.get'].parse(response.result);
        expect(result).toMatchObject({ status: 'ready', approvalIds: [approval.id], automationRunIds: [run.id],
            groups: [{ key: groups[0]!.key,
                root: { kind: 'automation', serverId, automationId: run.automationId, runId: run.id },
                items: [{ kind: 'automation_run', key: `automation-run:${run.id}`, runId: run.id },
                    { kind: 'approval', key: `approval:${approval.id}`, artifactId: approval.id }] }] });
        if (result.status !== 'ready') throw new Error('Expected ready Inbox groups');
        expect(JSON.stringify(result)).not.toContain('Private approval content');
        expect(JSON.stringify(result)).not.toContain('actionArgs');
        expect(await invokeMountedWorkRead({ actionId: 'inbox.get', input: {},
            context: { ...context, runtimeAccountId: 'different-account' } })).toEqual({ status: 'unavailable' });
        snapshot = { ...model, workGroups: [{ ...groups[0]!, root: { kind: 'automation', serverId: 'home-b',
            automationId: run.automationId, runId: run.id } }] };
        expect(await execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: { status: 'ready', groups: [
            { root: { kind: 'automation', serverId: 'home-b', automationId: run.automationId, runId: run.id } },
        ] } });
        for (const source of ['automationAttention', 'workflowAttention'] as const) {
            snapshot = { ...model, [source]: { ...model[source], refreshFailed: true } };
            expect(await execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: {
                status: 'partial', refreshFailed: true, groups: result.groups,
                coverage: { sources: expect.arrayContaining([{ source: 'live_items', status: 'partial', reason: 'content_unavailable' }]) },
            } });
        }
        snapshot = model;
        current = false;
        expect(await invokeMountedWorkRead({ actionId: 'inbox.get', input: {}, context })).toEqual({ status: 'unavailable' });
        current = true;
        remove();
        expect(await execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: { status: 'unavailable' } });
    } finally { remove(); await home.dispose(); }
});

describe('mounted canonical Work reads', () => {
    it('serves UI, CLI and voice reads through the production App shell binding and withdraws them on unmount', async () => {
        const home = await serveSessionActionHome();
        const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const scope = { serverId: home.serverId, accountId: 'session-account' };
        const projection = projectWork({ sessionId: 'lead', reportSessions: [], agentEntries: [],
            workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: () => '', describeProgress: () => '' });
        let reads = 0;
        const remove = registerMountedWorkReadOwner({ scope, sessionId: 'lead', isCurrent: () => true,
            read: () => { reads += 1; return { projection, transcriptLoaded: true,
                managedRuns: { phase: 'loaded', refreshFailed: false } }; } });
        try {
            for (const surface of ['ui', 'cli', 'voice'] as const) {
                const response = await execute('session.work.get', { sessionId: 'lead' },
                    { surface, serverId: scope.serverId, runtimeAccountId: scope.accountId });
                expect(response).toMatchObject({ ok: true, result: { status: 'ready', items: [], summary: projection.summary } });
                if (!response.ok) throw new Error('Expected production App shell Work binding');
                expect(AppShellActionOutputSchemas['session.work.get'].parse(response.result)).toEqual(response.result);
            }
            const settings = ActionsSettingsV1Schema.parse({ v: 1,
                actions: { 'session.work.get': { approvalRequiredSurfaces: ['voice'] } } });
            const approved = createActionExecutor(createActionExecutorBoundaryFixture({
                appShellAction: invokeMountedWorkRead, readActionsSettings: () => settings,
            }));
            const beforeApproval = reads;
            const voiceContext = { surface: 'voice' as const, authority: 'account_automation' as const,
                serverId: scope.serverId, runtimeAccountId: scope.accountId };
            expect(await approved.execute('session.work.get', { sessionId: 'lead' }, voiceContext))
                .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(reads).toBe(beforeApproval);
            expect(await approved.execute('session.work.get', { sessionId: 'lead' }, { ...voiceContext, bypassApprovals: true }))
                .toMatchObject({ ok: true, result: { status: 'ready', summary: projection.summary } });
            remove();
            expect(await execute('session.work.get', { sessionId: 'lead' },
                { surface: 'voice', serverId: scope.serverId, runtimeAccountId: scope.accountId }))
                .toMatchObject({ ok: true, result: { status: 'unavailable' } });
        } finally { remove(); await home.dispose(); }
    });

    it('reads the canonical projection through the Action boundary and fences retirement, exact scope and unmount', async () => {
        let current = true;
        const operations = createActionOperationStore();
        operations.mergeSnapshots({ serverId: 'home-a', snapshots: [{
            version: 1, operationId: 'command', revision: 1, actionId: 'projects.script.run',
            state: 'accepted', scope: { accountId: 'account-a', machineId: 'machine', sessionId: 'lead' },
            title: 'Build', createdAt: 1, cancellation: 'supported',
            domainRef: { kind: 'projectCommand', purpose: 'script', serverId: 'target-home',
                machineId: 'private-target-machine', workspaceRefId: 'workspace', cwd: '/repo' },
        }] });
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], agentEntries: [], workflowHeadlineRuns: [],
            serverId: 'home-a', accountId: 'account-a',
            actionOperations: createActionOperationSelectors().selectForSession(operations.getSnapshot(),
                { serverId: 'home-a', accountId: 'account-a', sessionId: 'lead' }),
            describeOperationStatus: () => 'Running',
            managedRuns: [{ run: { id: 'run-a', state: 'running', workflowCustodyState: null,
                attentionRequired: true, invocationAttentionRequired: true, failureUnseen: false },
                title: 'Review', word: 'Running' }],
            ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '',
        });
        const remove = registerMountedWorkReadOwner({
            scope: { serverId: 'home-a', accountId: 'account-a' }, sessionId: 'lead',
            isCurrent: () => current,
            read: () => ({ projection, transcriptLoaded: true, managedRuns: { phase: 'loaded', refreshFailed: false } }),
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            appShellAction: invokeMountedWorkRead,
        }));
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: 'home-a', runtimeAccountId: 'account-a' };
        try {
            const result = await executor.execute('session.work.get', { sessionId: 'lead' }, context);
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error('Expected a readable mounted Work projection');
            expect(AppShellActionOutputSchemas['session.work.get'].parse(result.result)).toEqual(result.result);
            expect(result).toMatchObject({ ok: true, result: { status: 'ready',
                summary: { outstanding: 2, needsYou: 1, stalled: 0, sessions: 0, runs: 2 },
                items: expect.arrayContaining([expect.objectContaining({ key: 'run:run-a', title: 'Review', status: {
                    bucket: projection.workflows[0]!.status.bucket, tone: projection.workflows[0]!.status.tone,
                    word: projection.workflows[0]!.status.word,
                } }),
                    expect.objectContaining({ key: projection.projectCommands[0]!.key,
                        open: projection.projectCommands[0]!.open })]) } });
            const serialized = JSON.stringify(result);
            expect(serialized).not.toContain('domainRef');
            expect(serialized).not.toContain('private-target-machine');
            expect(serialized).not.toContain('retry');
            for (const mismatch of [{ serverId: 'home-b' }, { runtimeAccountId: 'account-b' }]) {
                await expect(executor.execute('session.work.get', { sessionId: 'lead' }, { ...context, ...mismatch }))
                    .resolves.toMatchObject({ ok: true, result: { status: 'unavailable' } });
            }
            await expect(executor.execute('session.work.get', { sessionId: 'other' }, context))
                .resolves.toMatchObject({ ok: true, result: { status: 'unavailable' } });
            current = false;
            await expect(executor.execute('session.work.get', { sessionId: 'lead' }, context))
                .resolves.toMatchObject({ ok: true, result: { status: 'unavailable' } });
        } finally { remove(); }
        await expect(executor.execute('session.work.get', { sessionId: 'lead' }, context))
            .resolves.toMatchObject({ ok: true, result: { status: 'unavailable' } });
    });

    it('never describes absent sources or a first read as an empty ready projection', async () => {
        const projection = projectWork({ sessionId: 'lead', reportSessions: [], agentEntries: [],
            workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: () => '', describeProgress: () => '' });
        const remove = registerMountedWorkReadOwner({ scope: { serverId: 'home', accountId: 'account' },
            sessionId: 'lead', isCurrent: () => true,
            read: () => ({ projection, transcriptLoaded: false, managedRuns: { phase: 'loading', refreshFailed: false } }) });
        try {
            expect(await invokeMountedWorkRead({ actionId: 'session.work.get', input: { sessionId: 'lead' },
                context: { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' } }))
                .toMatchObject({ status: 'loading' });
        } finally { remove(); }
    });

    it('does not disclose a snapshot when its captured owner retires while reading', async () => {
        let current = true;
        const projection = projectWork({ sessionId: 'lead', reportSessions: [], agentEntries: [],
            workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: () => '', describeProgress: () => '' });
        const remove = registerMountedWorkReadOwner({ scope: { serverId: 'home', accountId: 'account' },
            sessionId: 'lead', isCurrent: () => current,
            read: () => { current = false; return { projection, transcriptLoaded: true, managedRuns: { phase: 'loaded', refreshFailed: false } }; } });
        try {
            expect(await invokeMountedWorkRead({ actionId: 'session.work.get', input: { sessionId: 'lead' },
                context: { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' } }))
                .toEqual({ status: 'unavailable' });
        } finally { remove(); }
    });

    it('shares an exact producer address across equivalent mounts and accepts proven empty work', async () => {
        const projection = projectWork({ sessionId: 'lead', reportSessions: [], agentEntries: [],
            workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: () => '', describeProgress: () => '' });
        const owner = { scope: { serverId: 'home', accountId: 'account' }, sessionId: 'lead', isCurrent: () => true,
            read: () => ({ projection, transcriptLoaded: true, managedRuns: { phase: 'loaded' as const, refreshFailed: false } }) };
        const first = registerMountedWorkReadOwner(owner);
        const second = registerMountedWorkReadOwner({ ...owner });
        const read = () => invokeMountedWorkRead({ actionId: 'session.work.get', input: { sessionId: 'lead' },
            context: { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' } });
        try {
            expect(await read()).toMatchObject({ status: 'ready', items: [], summary: projection.summary });
            first();
            expect(await read()).toMatchObject({ status: 'ready', items: [], summary: projection.summary });
            second();
            expect(await read()).toEqual({ status: 'unavailable' });
        } finally { first(); second(); }
    });
});

it('shares the pending occurrence order across Inbox, Next, Voice and inbox.get, then ranks the remaining sibling', async () => {
    const { installSessionActionRpcBoundary } = await import('@/dev/testkit/harness/sessionActionRpcBoundary');
    const { createSessionReadBatchHttpBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
    const { storage } = await import('@/sync/domains/state/storage');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { createAnsweredMachineFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { projectInboxQuestions } = await import('@/components/inbox/questions/inboxQuestions');
    const { questionSet } = await import('@/components/tools/renderers/workflow/questionSet');
    const { retainQuestionForm } = await import('@/components/tools/renderers/workflow/useQuestionForm');
    const { readSessionPresentationSnapshotsBySessionId } = await import('@/sync/ops/sessionPendingNavigationDetails');
    const { buildInboxSessionPresentation } = await import('@/activity/presentation/buildInboxSessionPresentation');
    const { buildSessionActivityAttention } = await import('@/activity/attention/buildSessionActivityAttention');
    const { buildActivityOverviewFromCandidates } = await import('@/activity/attention/buildActivityOverviewSnapshot');
    const { nextPendingRequest } = await import('@/activity/source/nextPendingRequest');
    const { buildInboxItems, selectInboxItemsForView } = await import('@/components/inbox/inboxItems');
    const { inboxNeedsYouSections } = await import('@/components/inbox/inboxItemSelection');
    const { buildVoiceBrief } = await import('@/voice/context/buildVoiceBrief');
    const { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionOwnerViewerFixture }
        = await import('@/dev/testkit/fixtures/sessionFixtures');
    const sessions = new Map<string, ReturnType<typeof createSessionFixture>>();
    const rpc = installSessionActionRpcBoundary(({ method, params }) => {
        if (method !== `A:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`
            || typeof params !== 'object' || !params || Reflect.get(params, 'id') !== 'continuing') {
            throw new Error(`Unexpected answer: ${method}`);
        }
        const session = sessions.get('A')!;
        const { continuing, ...requests } = session.agentState!.requests!;
        sessions.set('A', { ...session, pendingUserActionRequestCount: 1, agentStateVersion: session.agentStateVersion + 1,
            agentState: { requests, completedRequests: { continuing: { ...continuing!, status: 'approved', completedAt: Date.now() } } } });
        return { ok: true };
    });
    const home = await serveSessionActionHome({
        homes: [{ key: 'main', serverUrl: 'https://rank-inbox.test', accountId: 'rank-reader', accountMode: 'plain', currentAccount: true, settings: { inboxShowFirst: 'oldest' } }],
        route: createSessionReadBatchHttpBoundary(request => {
            if (request.path === '/v1/features') return Response.json({ features: {}, capabilities: {} });
            if (request.path === '/v1/machines') return Response.json([createPlainMachineRowFixture({ id: 'machine-1',
                accountId: 'rank-reader', machine: createAnsweredMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now() }) })]);
            const session = sessions.get(request.path.split('/').at(-1) ?? '');
            if (request.method !== 'GET' || !session) return undefined;
            const { session: record } = createPlainSessionByIdResponseFixture(session);
            return Response.json({ session: { ...record, viewer: createSessionOwnerViewerFixture(session) }, observationCursor: session.agentStateVersion });
        }).handle,
    });
    let disconnect = await home.restoreActiveConnection();
    const scope = { serverId: home.serverId, accountId: 'rank-reader' };
    const now = Date.now();
    const ask = (mode: 'wait' | 'continue', createdAt: number) => ({
        tool: 'AskUserQuestion', arguments: { questions: [{ question: mode, options: [{ id: 'blue', label: 'Use blue' }] }] }, kind: 'user_action' as const,
        createdAt, questionV1: mode === 'wait' ? { mode, lasting: false } : { mode, lasting: false, assumption: 'Blue' },
    });
    const make = (id: string, requests: NonNullable<ReturnType<typeof createSessionFixture>['agentState']>['requests']) => {
        const session = createSessionFixture({ id, serverId: scope.serverId, active: true, activeAt: now,
            updatedAt: id === 'A' ? now : now - 1, metadata: { ...createSessionFixture().metadata!, summary: { text: id, updatedAt: now } },
            agentState: { requests }, encryptionMode: 'plain',
            pendingPermissionRequestCount: id === 'approval' ? 1 : 0,
            pendingUserActionRequestCount: Object.values(requests ?? {}).filter(request => request.kind === 'user_action').length });
        sessions.set(id, session);
        return session;
    };
    make('A', { continuing: ask('continue', 1000), waiting: ask('wait', 1030) });
    make('B', { waiting: { ...ask('wait', 1020),
        arguments: { questions: [{ question: 'Choose a route',
            picture: { artifactId: 'diagram', bodyVersion: 1, description: 'Both routes with distances' },
            page: { artifactId: 'map', bodyVersion: 1, description: 'Interactive comparison of both routes' },
            options: [{ id: 'short', label: 'Short', picture: { artifactId: 'city', bodyVersion: 1, description: 'Route through the city' } }],
        }] },
    } });
    // The question arm from v0.3 at 4d2161e468a4c62a4e6b7521b4f5507ee7b46e8b.
    // The rest of the ready reply has the same wire shape.
    const oldTarget = z.strictObject({ serverId: z.string().check(z.minLength(1)), sessionId: z.string().check(z.minLength(1)) });
    const oldQuestion = z.optional(z.safeExtend(SessionQuestionContextV1Schema, { requestId: z.string(),
        currentHandler: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('person') }),
            z.strictObject({ kind: z.literal('session'), address: oldTarget })]) }));
    const ready = AppShellActionOutputSchemas['inbox.get']._zod.def.options[2];
    const oldReady = z.safeExtend(ready, { items: z.array(z.safeExtend(ready.shape.items._zod.def.element, { question: oldQuestion })) });
    make('approval', { approve: { kind: 'permission', tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1100 } });
    const source = { isDataReady: true, activeServerId: scope.serverId, sessionsById: Object.fromEntries(sessions),
        audienceScopes: new Map([[scope.serverId, scope]]), sessionListRowsByServerId: {},
        personalSessionListMembershipByServerId: { [scope.serverId]: [...sessions.keys()] },
        ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} };
    const context = { surface: 'ui' as const, serverId: scope.serverId, runtimeAccountId: scope.accountId };
    const verify = async (order: InboxModel['order'], expected: string[], firstA: 'waiting' | 'continuing',
        snapshots = [...sessions.values()]) => {
        const sessionCandidates = snapshots.map(session => buildSessionActivityAttention({ session, nowMs: now }));
        const overview = buildActivityOverviewFromCandidates(sessionCandidates);
        const sessionPresentation = buildInboxSessionPresentation({ overview, order });
        const workGroups = buildInboxWorkGroups({ order, sessionEntries: sessionPresentation.sessionsNeedingAttention,
            workflowRuns: [], automationRuns: [], automationServerId: null, openApprovals: [],
            stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const items = buildInboxItems({ order, workGroups, sessionPresentation, accountServerId: scope.serverId,
            workflowServerId: null, notices: [] });
        const model: InboxModel = { ...createInboxAttentionFixture(scope.serverId), order, source: { ...source, sessionsById: Object.fromEntries(snapshots.map(session => [session.id, session])) }, items,
            ungroupedItems: items, sessionPresentation, sessionCandidates,
            workGroups, hasContent: true, hasPrimaryAttention: true, showCaughtUp: false, spansHomes: false, isLoading: false,
            openApprovals: [], openUsageNotices: [], friendRequests: [], actionOperationEntries: [], pendingReadKeys: new Set(),
            targetBySessionAddress: new Map(), readUnavailableReasonBySessionAddress: new Map(), markAllReadUnavailableReason: null,
            markAllPending: false, markRead: async () => new Map(), resolveActionOperation: () => {},
            invokePluginSessionControl: async () => ({ kind: 'unavailable' }), dismissUsageNotice: async () => {},
            confirmMachineSignIn: async () => { throw new Error('Unexpected sign-in'); }, settle: async () => {}, setReminder: async () => {} };
        const remove = registerMountedInboxReadOwner({ scope, isCurrent: () => true,
            read: () => ({ model, liveItemsIncomplete: false }) });
        try {
            const queue = selectInboxItemsForView(items, 'needs_you');
            expect(queue.map(item => item.source.id)).toEqual(expected);
            expect(inboxNeedsYouSections(items, order).map(section => ({
                key: section.key, ids: section.items.map(item => item.source.id),
            }))).toEqual([
                { key: 'approval', ids: ['approval'] },
                { key: order === 'oldest' ? 'oldest' : 'decision', ids: expected.slice(1) },
            ]);
            expect(buildVoiceBrief({ inbox: model, settings: {} }).items.map(item =>
                item.destination.kind === 'session' ? item.destination.address.sessionId : null)).toEqual(expected);
            const reply = await invokeMountedWorkRead({ actionId: 'inbox.get', input: {}, context });
            const read = oldReady.parse(reply);
            const routeQuestion = read.items.find(item => item.source.id === 'B');
            expect(routeQuestion?.question).toMatchObject({ requestId: 'waiting' });
            expect(routeQuestion?.context?.split('\n')).toEqual(expect.arrayContaining([
                'Both routes with distances', 'Interactive comparison of both routes', 'Short: Route through the city',
            ]));
            expect(read).toMatchObject({ status: 'ready',
                // Somebody reading the list without the App learns how long each request has waited.
                items: expected.map(id => ({ source: { id }, createdAt: { approval: 1100, B: 1020, A: firstA === 'waiting' ? 1030 : 1000 }[id] })),
                groups: [{ items: expected.map(sessionId => ({ sessionId })) }] });
            for (const [index, id] of expected.entries()) {
                expect(await nextPendingRequest({ source: model.source, inbox: { ...model, items: queue.slice(index) }, nowMs: now }))
                    .toMatchObject({ kind: 'target', address: { sessionId: id }, requestId: id === 'A' ? firstA : id === 'B' ? 'waiting' : 'approve' });
            }
            return projectInboxQuestions(items, model).map(({ member }) => member);
    } finally { remove(); }
    };
    const occurrenceIds = (members: ReturnType<typeof projectInboxQuestions>[number]['member'][]) =>
        members.map(({ address, request }) => [address.sessionId, request.id]);
    const captureScope = async () => {
        const resolution = await resolveServerCredentialAccountScope(scope.serverId);
        if (resolution.kind !== 'bound') throw new Error('The Home did not bind the signed-in Account');
        expect(captureServerCredentialAccountScopeLifetime(resolution).scope).toEqual(scope);
    };
    const release = await installRealActionExecutorModuleLoader();
    try {
        await captureScope();
        await verify('holding_up_work', ['approval', 'B', 'A'], 'waiting');
        await vi.waitFor(() => expect(storage.getState().settings.inboxShowFirst).toBe('oldest'));
        const original = await verify(storage.getState().settings.inboxShowFirst, ['approval', 'A', 'B'], 'continuing');
        expect(occurrenceIds(original)).toEqual([['A', 'continuing'], ['B', 'waiting'], ['A', 'waiting']]);
        const first = original[0]!;
        questionSet.start(original, first.key);
        const form = retainQuestionForm(scope, first.address.sessionId, first.request);
        try {
            form.update(state => ({ ...state, selections: new Map([[0, new Set([0])]]) }));
            await questionSet.send([first.key]);
            expect(questionSet.readState().entries[0]?.outcome).toBe('sent');
        } finally { form.dispose(); }
        await disconnect();
        disconnect = await home.restoreActiveConnection();
        await captureScope();
        const refreshed = await readSessionPresentationSnapshotsBySessionId(scope, [...sessions.keys()]);
        const snapshots = [...refreshed.values()].map(result => {
            if (result.kind !== 'available') throw new Error(`Could not reload a Session: ${result.reason}`);
            return result.session;
        });
        await vi.waitFor(() => expect(storage.getState().settings.inboxShowFirst).toBe('oldest'));
        const remaining = await verify(storage.getState().settings.inboxShowFirst, ['approval', 'B', 'A'], 'waiting', snapshots);
        expect(occurrenceIds(remaining)).toEqual([['B', 'waiting'], ['A', 'waiting']]);
        expect(rpc.filter(({ method }) => method.endsWith(`:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`))).toHaveLength(1);
    } finally { questionSet.close(); await disconnect(); await home.dispose(); release(); }
});
