import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { createDeferred, createSessionFixture, createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveSessionListHomeKey } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

installSessionSubagentCommonModuleMocks({
    // The Work owner and all subordinate stores/selectors stay real beneath transport/platform mocks.
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
const getSessionWorkContextPartsSpy = vi.fn();
vi.mock('@/utils/sessions/sessionUtils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/sessions/sessionUtils')>();
    return {
        ...actual,
        getSessionWorkContextParts: (...args: Parameters<typeof actual.getSessionWorkContextParts>) => {
            getSessionWorkContextPartsSpy(...args);
            return actual.getSessionWorkContextParts(...args);
        },
    };
});
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { t } = await import('@/text');
// Load the real Work graph at collection so the test budget measures the journey.
const { SessionWorkSourcesProvider, useSessionWorkSourcesOwner, toWorkReportSessionSource } = await import('./sessionWorkSources');
const { useSessionOverviewGroups } = await import('@/components/sessions/companion/overview/overviewWorkGroups');
const { useSessionLineage } = await import('./sessionLineage');
const { resolveSessionInstructionsPolicy, useSessionInstructionsDetail } = await import('./useSessionInstructionsSource');
const { useSessionAgentActivity } = await import('@/hooks/session/useSessionAgentActivity');
const { createAppShellAction } = await import('@/sync/ops/actions/appShellAction');
const { subscribeMountedWorkReadOwners } = await import('@/sync/ops/actions/mountedWorkReadAction');
afterEach(() => { standardCleanup(); actionOperationStore.reset(); });

describe('the Session Work operation source', () => {
    it('shows a stopped Session holding a saved piece outside the job in its own name and state', async () => {
        const { bindTodoClaimV1, readTodoClaimedSessionIdV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
        const { buildSessionStopHoldV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1');
        const { groupWorkForBoard } = await import('./workBoardEntries');
        const { projectWork } = await import('./workProjection');
        const { projectSessionWorkTaskPiece } = await import('./sessionWorkTaskItems');

        const now = 100;
        const worker = createSessionFixture({ id: 'outside', metadata: { name: 'Voucher desk', path: '/work', host: 'runner' },
            active: true, activeAt: now, latestTurnStatus: 'in_progress' });
        const saved = bindTodoClaimV1({ id: 'old-vouchers', title: 'Bring the old vouchers', done: false, createdAt: 1, updatedAt: 1 },
            { sessionId: worker.id }, now);
        const sessionId = readTodoClaimedSessionIdV1(saved);
        if (!sessionId) throw new Error('Taking the Task must name its worker');
        const piece = projectSessionWorkTaskPiece({ address: { ownerAccountId: 'account', taskId: saved.id },
            title: saved.title, state: saved.state, claim: { sessionId } }, 'lead', 'account');
        const helper = createSessionFixture({ id: 'helper', manager: { sessionId: 'lead' },
            active: true, activeAt: now, latestTurnStatus: 'in_progress' });
        const input = {
            sessionId: 'lead', reportSessions: [toWorkReportSessionSource(helper, now)],
            pieceSessions: [toWorkReportSessionSource(worker, now)],
            pieceSources: [piece], agentEntries: [], managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set<string>(),
            describeAgentStatus: () => '', describeProgress: () => '',
        };
        const before = projectWork(input);
        expect(before.pieces[0]?.group).toBe('working');

        const hold = buildSessionStopHoldV1({ rawSession: { id: worker.id }, executionAuthority: 'present_user',
            stopIntent: 'explicit_stop', requestId: 'stop-outside', requestedAtMs: now + 1 });
        if (hold.kind !== 'hold') throw new Error('Stopping the worker must publish its hold');
        const stopped = { ...worker, active: false, latestTurnStatus: 'cancelled' as const,
            metadata: { ...worker.metadata!, sessionExplicitStopV1: hold.stop } };
        const after = projectWork({ ...input,
            pieceSessions: [toWorkReportSessionSource(stopped, now + 1)] }, before);

        const entry = groupWorkForBoard(after).find(entry => entry.piece);
        if (!entry?.piece) throw new Error('Expected the work piece on the board');
        expect.soft(entry.workers).toMatchObject([
            { title: 'Voucher desk', status: { state: 'stopped' } },
        ]);
        expect.soft(after.pieces[0]).toMatchObject({ group: 'stopped', workerKeys: ['session:outside'] });
        expect.soft(after.sessions.map(item => item.key)).toEqual(['session:helper']);
    });

    it('does not offer a Run-started Session as a handover helper', async () => {
        const { buildSessionSpawnNewArgs } = await import('@happier-dev/protocol/actions/executor/sessionSpawn');
        const { SessionAwarenessOriginV1Schema } = await import('@happier-dev/protocol/sessions/awareness/projectionV1');
        const { deriveSessionCreationTagV1 } = await import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1');
        const { readHandOverHelpers } = await import('@/components/sessions/stayInCharge/handOverFacts');
        const { projectWork } = await import('./workProjection');

        const sessionId = 'lead';
        const now = Date.now();
        const report = (id: string, runId?: string) => {
            const start = buildSessionSpawnNewArgs({ creationKey: id, manager: { sessionId } }, {
                surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account',
                actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                defaultSessionId: sessionId, agentStartWorkDepth: 1,
                ...(runId ? { runtimeRunId: runId, sessionStartRunNamespace: deriveSessionCreationTagV1({
                    callerCreationNamespace: 'execution-run', creationKey: runId,
                }) } : {}),
            });
            if (!start.ok) throw new Error('Session start was refused');
            // The Home publishes the stamped origin and manager of the new Session.
            const origin = SessionAwarenessOriginV1Schema.parse({ kind: start.args.originKind });
            return toWorkReportSessionSource(createSessionFixture({
                id, active: true, activeAt: now, manager: start.args.manager, origin,
            }), now);
        };
        const projection = projectWork({
            sessionId, reportSessions: [report('ordinary-helper'), report('run-child', 'parent-run')],
            agentEntries: [], managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: ({ status }) => status, describeProgress: () => '',
        });

        expect(projection.sessions.map(({ key }) => key)).toEqual(['session:ordinary-helper', 'session:run-child']);
        expect(readHandOverHelpers(projection).map(({ key }) => key)).toEqual(['ordinary-helper']);
    });

    it('refreshes same-ref Instructions from an Allow-mode Agent write without an approval and ignores unrelated Artifact wakes', async () => {
        const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { withUiPromptLibraryArtifactStore } = await import('@/sync/ops/promptLibrary/promptLibraryArtifactStore');
        const { createPromptDocInLibrary } = await import('@happier-dev/protocol/prompts/library/promptLibraryActionOperations');
        const { executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const sessionHttp = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
        let bodyReads = 0;
        const f = await createPlainArtifactHomeFixture('https://instructions-allowed.test', {
            handleRequest: async (path, init) => {
                if (path.startsWith('/v1/artifacts/') && (!init?.method || init.method === 'GET')) bodyReads++;
                if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {
                    actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'prompt_doc.update': ['agent'] } },
                } } });
                return sessionHttp.handle(`https://instructions-allowed.test${path}`, init);
            },
        });
        try {
            await f.hydrateAccountSettings();
            await withUiPromptLibraryArtifactStore(async (store, account) => {
                const created = await createPromptDocInLibrary({ store, request: { title: 'Instructions', markdown: 'Previous' } });
                const metadata = { work: { promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', artifactId: created.artifactId },
                    enabled: true, placement: 'system_append' }] } };
                storage.setState({ isDataReady: true, sessions: { ...storage.getState().sessions,
                    'allowed-author': createSessionFixture({ id: 'allowed-author', serverId: f.home.id,
                        metadata: { ...createSessionFixture().metadata!, ...metadata } }) } });
                sessionHttp.replaceSession('allowed-author');
                const hook = await renderHook(() => useSessionInstructionsDetail({ sessionId: 'allowed-author', serverId: f.home.id,
                    ownerMetadata: metadata, access: 'readable' }));
                try {
                    await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', document: { markdown: 'Previous' } }));
                    const before = bodyReads;
                    await act(async () => {
                        publishHomeAccountChange(f.home.id, ['another-document'], { changeKinds: ['artifact'] });
                        publishHomeAccountChange(f.home.id, [created.artifactId], { changeKinds: ['session'] });
                        // Focused Home pre-feed socket push must wait for the classified feed page.
                        publishHomeAccountChange(f.home.id, [created.artifactId], { source: 'socket', changesCatchUp: true, changeKinds: ['artifact'] });
                    });
                    expect(bodyReads).toBe(before);
                    await act(async () => {
                        expect(await executeDefaultActionInCapturedAccount(account, 'prompt_doc.update', {
                            artifactId: created.artifactId, title: 'Instructions', markdown: 'Allowed edit',
                        }, { surface: 'agent', serverId: f.home.id, runtimeAccountId: account.accountId,
                            defaultSessionId: 'allowed-author', actionRequestId: 'allowed-instructions' })).toMatchObject({ ok: true, result: { ok: true } });
                    });
                    const beforeWake = bodyReads;
                    await act(async () => {
                        // Deliver both the pre-feed focused socket push and the classified feed page:
                        // the edit must trigger exactly 1 body read, not 2x.
                        publishHomeAccountChange(f.home.id, [created.artifactId], { source: 'socket', changesCatchUp: true, changeKinds: ['artifact'] });
                        publishHomeAccountChange(f.home.id, [created.artifactId], { feedPageConsumed: true, changeKinds: ['artifact'] });
                    });
                    await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', document: { markdown: 'Allowed edit' } }));
                    expect(bodyReads).toBe(beforeWake + 1);
                    expect(f.boundary.list().filter(row => row.id !== created.artifactId)).toHaveLength(0);
                } finally { await hook.unmount(); }
            }, { serverId: f.home.id });
        } finally { await f.dispose(); }
    });
    it('observes actual Agent approval settlements in the Instructions read model and refreshes successive accepted revisions', async () => {
        const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { withUiPromptLibraryArtifactStore } = await import('@/sync/ops/promptLibrary/promptLibraryArtifactStore');
        const { createPromptDocInLibrary } = await import('@happier-dev/protocol/prompts/library/promptLibraryActionOperations');
        const { executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const sessionHttp = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
        const f = await createPlainArtifactHomeFixture('https://instructions-settlement.test', {
            handleRequest: async (path, init) => sessionHttp.handle(`https://instructions-settlement.test${path}`, init),
        });
        const initial = storage.getState();
        const sessionId = 'instructions-author';
        try {
            await withUiPromptLibraryArtifactStore(async (store, account) => {
                const created = await createPromptDocInLibrary({ store, request: { title: 'Instructions', markdown: 'Previous' } });
                const metadata = { ...createSessionFixture().metadata!, work: { promptStack: [{ id: 'session.instructions',
                    ref: { kind: 'doc', artifactId: created.artifactId }, enabled: true, placement: 'system_append' }] } };
                storage.setState({ isDataReady: true, sessions: { ...storage.getState().sessions,
                    [sessionId]: createSessionFixture({ id: sessionId, serverId: f.home.id, metadata }) } });
                sessionHttp.replaceSession(sessionId);
                const hook = await renderHook(() => useSessionInstructionsDetail({ sessionId, serverId: f.home.id,
                    ownerMetadata: metadata, access: 'readable' }));
                const propose = async (requestId: string, markdown: string) => {
                    let result: Awaited<ReturnType<typeof executeDefaultActionInCapturedAccount>> | undefined;
                    await act(async () => { result = await executeDefaultActionInCapturedAccount(account, 'prompt_doc.update',
                        { artifactId: created.artifactId, title: 'Instructions', markdown }, { surface: 'agent',
                            serverId: f.home.id, runtimeAccountId: account.accountId, defaultSessionId: sessionId, actionRequestId: requestId }); });
                    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                    if (!result?.ok || !result.result || typeof result.result !== 'object' || !('artifactId' in result.result)
                        || typeof result.result.artifactId !== 'string') throw new Error('Expected actual approval receipt');
                    return result.result.artifactId;
                };
                const decide = async (artifactId: string, decision: 'approve' | 'reject') => {
                    await act(async () => {
                        expect(await executeDefaultActionInCapturedAccount(account, 'approval.request.decide', { artifactId, decision },
                            { surface: 'ui', authority: 'present_user', serverId: f.home.id, runtimeAccountId: account.accountId }))
                            .toMatchObject({ ok: true });
                    });
                };
                try {
                    await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', document: { markdown: 'Previous' } }));
                    const denied = await propose('denied-instructions', 'Denied change');
                    await decide(denied, 'reject');
                    await vi.waitFor(() => expect(hook.getCurrent().writeFacts).toMatchObject({ agentWriteResult: { status: 'denied' } }));
                    expect(hook.getCurrent().document?.markdown).toBe('Previous');
                    for (const markdown of ['First accepted', 'Second accepted']) {
                        const id = await propose(markdown, markdown);
                        await decide(id, 'approve');
                        // Approval settlement is attribution; the disconnected transport fixture
                        // must separately deliver the real document's committed Artifact wake.
                        await act(async () => { publishHomeAccountChange(f.home.id, [created.artifactId], { changeKinds: ['artifact'] }); });
                        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', document: { markdown },
                            writeFacts: { provenance: { changedBy: { kind: 'agent', sessionId },
                                approvedBy: { kind: 'person', accountId: account.accountId } }, agentWriteResult: { status: 'updated' } } }));
                    }
                } finally { await hook.unmount(); }
            }, { serverId: f.home.id });
        } finally { storage.setState(initial, true); await f.dispose(); }
    });
    it('projects the lead status from its addressed Home and updates when its own Session changes', async () => {
        const { createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://crew-lead-status.test', serverIdentityId: 'srv_crew_lead_status', accountId: 'account',
            request: async url => new URL(String(url)).pathname === '/v1/account/encryption/currentness'
                ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : new Response(null, { status: 404 }),
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const now = Date.now();
        const lead = createSessionFixture({ id: 'lead', serverId, active: true, activeAt: now });
        const working = { ...lead, thinking: true, thinkingAt: now };
        const waiting = { ...lead, viewer: createSessionViewerFixture({
            attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' },
        }), agentState: { requests: { r1: { kind: 'permission' as const, tool: 'Bash', arguments: {},
            createdAt: now, turnId: 't1' } } } };
        storage.setState({ sessions: { lead: { ...working, serverId: 'other-home' } } });
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'lead', serverId, ownerMetadata: null,
                agentActivity: useSessionAgentActivity({ sessionId: 'lead', serverId }) }));
            try {
                expect(hook.getCurrent().leadStatus).toBeNull();
                await act(async () => { storage.setState({ sessions: { lead: working } }); });
                expect(hook.getCurrent().leadStatus).toMatchObject({ bucket: 'working' });
                await act(async () => { storage.setState({ sessions: { lead: waiting } }); });
                expect(hook.getCurrent().leadStatus).toMatchObject({ bucket: 'needs_you', attentionType: 'approval' });
            } finally { await hook.unmount(); }
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });

    it('doesn’t call a report kept for the lead’s next turn queued input, but does a person’s message', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://crew-quiet-report.test', serverIdentityId: 'srv_crew_quiet_report', accountId: 'account',
            request: async url => new URL(String(url)).pathname === '/v1/account/encryption/currentness'
                ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : new Response(null, { status: 404 }),
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const now = Date.now();
        const waiting = (id: string) => ({ id, localId: id, createdAt: now, updatedAt: now, text: id, rawRecord: { role: 'user' as const, content: { type: 'text' as const, text: id } } });
        const report = { ...waiting('report'), pendingHostFollowInput: SessionFollowInputV1Schema.parse({ v: 1, delivery: 'next_turn',
            original: { sourceSessionId: 'builder', sourceTurn: { id: 'turn', status: 'completed' } }, event: { kind: 'finished' } }) };
        const queue = (messages: readonly object[]) => ({
            sessions: { lead: createSessionFixture({ id: 'lead', serverId, active: true, activeAt: now, pendingCount: messages.length }) },
            sessionPending: { lead: { messages, discarded: [], isLoaded: true } },
        }) as unknown as Partial<ReturnType<typeof storage.getState>>;
        storage.setState(queue([report]));
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'lead', serverId, ownerMetadata: null,
                agentActivity: useSessionAgentActivity({ sessionId: 'lead', serverId }) }));
            try {
                expect(hook.getCurrent().leadStatus?.state).not.toBe('pending_input');
                await act(async () => { storage.setState(queue([report, waiting('from a person')])); });
                expect(hook.getCurrent().leadStatus?.state).toBe('pending_input');
            } finally { await hook.unmount(); }
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });

    it('says that a member waits for the person’s approval while the Inbox lists one that it asked for', async () => {
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { createSessionOwnerViewerFixture } = await import('@/dev/testkit');
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://crew-approval.test', serverIdentityId: 'srv_crew_approval', accountId: 'account',
            request: async url => new URL(String(url)).pathname === '/v1/account/encryption/currentness'
                ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : new Response(null, { status: 404 }),
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const row = (id: string, manager?: string) => {
            const session = createSessionFixture({ id, serverId, active: true, activeAt: Date.now(), thinking: true, thinkingAt: Date.now(),
                encryptionMode: 'plain', ...(manager ? { manager: { sessionId: manager } } : {}) });
            return buildSessionListRenderableFromSession({ ...session, viewer: createSessionOwnerViewerFixture(session) });
        };
        const source = { serverId, serverIdentityId: null, sessionId: 'builder' };
        const header = { sessionId: 'builder' };
        const listed = { approval: { artifact: { id: 'approval', createdAt: 5, sourceServerId: serverId, header },
            header, admitted: null, source, discussionAttention: null } } as unknown as ReturnType<typeof storage.getState>['artifactListedOpenApprovals'];
        storage.setState({ sessionListRowsByServerId: { [serverId]: { lead: row('lead'), builder: row('builder', 'lead') } } });
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'lead', serverId, ownerMetadata: null,
                agentActivity: useSessionAgentActivity({ sessionId: 'lead', serverId }) }));
            const builder = () => hook.getCurrent().projection.sessions.find(item => item.key === 'session:builder')?.status;
            try {
                expect(builder()).toMatchObject({ bucket: 'working' });
                await act(async () => { storage.setState({ artifactListedOpenApprovals: listed }); });
                expect(builder()).toMatchObject({ bucket: 'needs_you', attentionType: 'approval' });
                await act(async () => { storage.setState({ artifactListedOpenApprovals: {} }); });
                expect(builder()).toMatchObject({ bucket: 'working' });
            } finally { await hook.unmount(); }
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });

    it('asks once for the names of the Sessions it leads and the Session that leads it, before any panel opens', async () => {
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const batches: string[][] = [];
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://crew-names.test', serverIdentityId: 'srv_crew_names', accountId: 'account',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v2/sessions/read-batch') batches.push(JSON.parse(String(init?.body)).sessionIds);
                return path === '/v1/account/encryption/currentness'
                    ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : new Response(null, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const listed = (id: string, managerId?: string) => ({ ...buildSessionListRenderableFromSession(createSessionFixture({
            id, serverId, encryptionMode: 'plain', ...(managerId ? { manager: { sessionId: managerId } } : {}),
        })), metadata: null });
        storage.setState({ sessionListRowsByServerId: { [serverId]: {
            lead: listed('lead'), member: listed('member', 'lead'), helper: listed('helper', 'member'), stranger: listed('stranger'),
        } } });
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'member', serverId, ownerMetadata: null,
                agentActivity: useSessionAgentActivity({ sessionId: 'member', serverId }) }));
            try {
                await vi.waitFor(() => expect(batches.flat().sort()).toEqual(['helper', 'lead']));
            } finally { await hook.unmount(); }
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });

    it('projects stopped helpers from compact displays without opening them when the lead stops', async () => {
        const { createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { buildSessionStopHoldV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1');
        const { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const { projectSessionDisplayV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1');
        const read: string[] = [];
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://crew-stopped.test', serverIdentityId: 'srv_crew_stopped', accountId: 'account',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v2/sessions/read-batch') read.push(...JSON.parse(String(init?.body)).sessionIds);
                else if (path.startsWith('/v2/sessions/')) read.push(path.split('/')[3]!);
                return path === '/v1/account/encryption/currentness'
                    ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : new Response(null, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const session = (id: string, facts: Partial<Parameters<typeof createSessionFixture>[0]>) => createSessionFixture({ id, serverId, encryptionMode: 'plain',
            active: false, lastViewedSessionSeq: 1, viewer: createSessionViewerFixture({ attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' } }), metadata: { path: '/work', host: 'runner', lifecycleState: 'stopped' }, ...(id === 'lead' ? {} : { manager: { sessionId: 'lead' } }), ...facts });
        const lead = session('lead', { latestTurnId: 'turn-lead', latestTurnStatus: 'cancelled' });
        const page = session('page', { latestTurnId: 'turn-page', latestTurnStatus: 'completed' });
        const codes = session('codes', { latestTurnId: 'turn-codes', latestTurnStatus: 'completed' });
        const stop = buildSessionStopHoldV1({ rawSession: { id: page.id }, executionAuthority: 'present_user',
            stopIntent: 'explicit_stop', requestId: 'stop', requestedAtMs: 42 });
        if (stop.kind !== 'hold') throw new Error('Expected the person’s Stop to hold');
        const owner = createSessionOwnerMetadataV1({ metadata: { ...page.metadata!, sessionExplicitStopV1: stop.stop } });
        if (!owner.ok) throw new Error('Expected valid owner metadata');
        const shared = projectSessionSharedMetadataV1({ metadata: page.metadata });
        const stoppedPage = buildSessionListRenderableFromSession({ ...page, metadata: { ...page.metadata!, ...shared }, metadataLayoutVersion: 1 },
            undefined, undefined, undefined, projectSessionDisplayV1({ sharedMetadata: shared, ownerMetadata: owner.ownerMetadata }));
        const rows = [buildSessionListRenderableFromSession(lead), stoppedPage, buildSessionListRenderableFromSession(codes)];
        const working = { ...lead, active: true, activeAt: Date.now(), latestTurnStatus: 'in_progress' as const };
        storage.setState({ sessions: { lead: working }, sessionListRowsByServerId: { [serverId]: Object.fromEntries(rows.map(row => [row.id, row])) } });
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'lead', serverId, ownerMetadata: null,
                agentActivity: useSessionAgentActivity({ sessionId: 'lead', serverId }) }));
            try {
                await act(async () => { await Promise.resolve(); });
                expect(read).toEqual([]);
                await act(async () => { storage.setState({ sessions: { lead } }); });
                expect(hook.getCurrent().leadStatus?.state).toBe('stopped');
                expect(hook.getCurrent().projection.sessions).toEqual(expect.arrayContaining([
                    expect.objectContaining({ key: 'session:page', personExplicitStopAtMs: 42, status: expect.objectContaining({ state: 'stopped' }) }),
                    expect.objectContaining({ key: 'session:codes', personExplicitStopAtMs: undefined, status: expect.objectContaining({ state: 'ready' }) }),
                ]));
                expect(read).toEqual([]);

                // It had just finished its turn, so only the person's Stop kept in its record tells that it stands still.
                const ready = { ...lead, latestTurnStatus: 'completed' as const, latestTurnStatusObservedAt: Date.now(), meaningfulActivityAt: lead.createdAt };
                await act(async () => { storage.setState({ sessions: { lead: ready } }); });
                expect(hook.getCurrent().leadStatus).toMatchObject({ state: 'ready' });
                const held = { ...ready, metadata: { ...lead.metadata!, sessionExplicitStopV1: stop.stop } };
                await act(async () => { storage.setState({ sessions: { lead: held } }); });
                expect(hook.getCurrent().leadStatus).toMatchObject({ state: 'stopped', tone: 'neutral' });
                // What was sent to it meanwhile and couldn't be delivered goes out once it goes on, so it asks nothing.
                const blocked = { ...held, pendingCount: 2, pendingBlockedCount: 2, viewer: createSessionViewerFixture({
                    attention: { needsAttention: true, reasons: ['pending_blocked'], primary: 'pending_blocked', presentation: 'full' } }) };
                await act(async () => { storage.setState({ sessions: { lead: blocked }, sessionListRowsByServerId: { [serverId]: { lead: buildSessionListRenderableFromSession(blocked) } } }); });
                expect(hook.getCurrent().leadStatus).toMatchObject({ state: 'stopped', tone: 'neutral', attentionType: null });
                const running = { ...held, active: true, activeAt: Date.now() };
                await act(async () => { storage.setState({ sessions: { lead: running }, sessionListRowsByServerId: { [serverId]: { lead: buildSessionListRenderableFromSession(running) } } }); });
                expect(hook.getCurrent().leadStatus?.state).not.toBe('stopped');
            } finally { await hook.unmount(); }
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });

    it('says what a report waiting for permission wants, from the request when it is held and from its kind otherwise', async () => {
        const { createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { resolveSessionListHomeKey } = await import('@/sync/domains/session/listing/sessionListRowStateLookup');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const now = Date.now();
        const waiting = createSessionFixture({ id: 'perm', active: true, activeAt: now,
            viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' } }),
            agentState: { requests: { r1: { kind: 'permission', tool: 'Bash', arguments: { command: 'yarn test' }, createdAt: now, turnId: 't1' } } } });
        expect(toWorkReportSessionSource(waiting, now).activity).toBe('sessionWork.row.needsApproval');
        const row = buildSessionListRenderableFromSession(waiting, undefined, []);
        expect(toWorkReportSessionSource({ record: row, serverId: waiting.serverId }, now).activity).toBe('sessionWork.row.asksPermission');
        expect(toWorkReportSessionSource({ record: row, baseSession: waiting, serverId: waiting.serverId }, now).activity)
            .toBe('sessionWork.row.needsApproval');
    });
    it('groups failures of the same Team credential and retains a different credential and a superseded issue as separate pieces', async () => {
        const { projectWork } = await import('./workProjection');
        const { groupPiecesByCause } = await import('./workPieces');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const now = Date.now();
        const reports = ['first', 'second', 'different', 'stale'].map((id, index) => createSessionFixture({
            id, manager: { sessionId: 'lead' }, active: true, activeAt: now, latestTurnStatus: 'failed',
            latestTurnStatusObservedAt: now, latestTurnId: id,
            viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
            lastRuntimeIssue: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential', occurredAt: now,
                agentTurnId: 'native-' + id, code: 'team_credential',
                teamCredential: { v: 1, reasonCode: 'source_unavailable', resourceId: index === 2 ? 'other-key' : 'shared-key' },
            },
        }));
        const sources = reports.map((report, index) => {
            if (index % 2 === 0) return toWorkReportSessionSource(report, now);
            const record = buildSessionListRenderableFromSession(report, undefined, []);
            const baseSession = report.id === 'stale' ? {
                ...report, latestTurnId: 'newer-home-turn', latestTurnStatusObservedAt: now + 1, lastRuntimeIssue: null,
            } : undefined;
            return toWorkReportSessionSource({ record, baseSession, serverId: report.serverId }, now + 1);
        });
        const projection = projectWork({
            sessionId: 'lead', reportSessions: sources,
            agentEntries: [], managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
            pieceSources: reports.map(({ id }) => ({
                ref: { kind: 'task', ownerAccountId: 'owner', taskId: id }, title: id,
                classification: { state: 'started' }, workerKeys: [`session:${id}`],
            })),
        });
        expect(projection.pieces[2]?.cause?.key).toBeTruthy();
        expect(projection.pieces[3]?.cause).toBeUndefined();
        expect(groupPiecesByCause(projection).map(({ pieces }) => pieces)).toEqual([projection.pieces.slice(0, 2)]);
    });

    it('uses the admitted failed-turn reason once for matching reports and keeps other failures separate', async () => {
        const { runtimeFailureDiagnosticLocalId } = await import('@happier-dev/protocol/sessions/control/runtimeIssueV1');
        const { buildSessionMessageByLocalIdPath } = await import('@/sync/api/session/readSessionMessageByLocalId');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const sessionHttp = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
        const reason = 'The test delivery service didn’t answer.';
        const otherReason = 'The inventory service did not answer.';
        const now = Date.now();
        const reports = ['cart', 'delivery', 'inventory', 'inaccessible', 'mismatched', 'recovered'];
        const rowReads: string[] = [];
        let openReads = 0;
        let mostOpenReads = 0;
        const issues = new Map(reports.map(id => [id, {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
            occurredAt: now, agentTurnId: id === 'delivery' ? 'codex-provider-turn' : id, code: 'acp_turn_failed',
            failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: -32000 },
        } as const]));
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-failure-cause.test', serverIdentityId: 'srv_work_failure_cause', accountId: 'reader',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                for (const [id, issue] of issues) {
                    const localId = runtimeFailureDiagnosticLocalId(id);
                    if (path !== buildSessionMessageByLocalIdPath(id, localId)) continue;
                    rowReads.push(id);
                    mostOpenReads = Math.max(mostOpenReads, ++openReads);
                    await new Promise(resolve => setTimeout(resolve, 5));
                    openReads -= 1;
                    if (id === 'inaccessible') return new Response(null, { status: 404 });
                    return Response.json({ message: { id: `row-${id}`, localId, seq: 1, createdAt: now,
                        content: { t: 'plain', v: { role: 'agent', content: {
                            type: 'event', id: localId, data: { type: 'message', message: 'A transcript fallback' },
                        },
                            meta: { source: 'runtime', runtimeIssueHasNativeReason: true,
                                runtimeIssueV1: { ...issue, occurredAt: id === 'mismatched' ? now - 1 : now, failureCause: {
                                ...issue.failureCause, providerErrorMessage: id === 'inventory' ? otherReason : reason,
                            } } } } },
                    } });
                }
                return sessionHttp.handle(url, init);
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const lead = createSessionFixture({ id: 'lead', serverId, encryptionMode: 'plain' });
        const children = reports.map(id => createSessionFixture({
            id, serverId, encryptionMode: 'plain', manager: { sessionId: 'lead' },
            active: true, activeAt: now, latestTurnId: id, latestTurnStatus: id === 'recovered' ? 'completed' : 'failed',
            latestTurnStatusObservedAt: now, lastRuntimeIssue: issues.get(id),
            viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
        }));
        storage.setState({
            sessions: Object.fromEntries([lead, ...children].map(session => [session.id, session])),
            sessionListRowsByServerId: { [serverId]: Object.fromEntries([lead, ...children].map(session =>
                [session.id, buildSessionListRenderableFromSession(session)])) },
        });
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'lead', serverId, ownerMetadata: null,
                agentActivity: useSessionAgentActivity({ sessionId: 'lead', serverId }) }));
            try {
                const cause = (id: string) => hook.getCurrent().projection.sessions.find(({ key }) => key === `session:${id}`)?.cause;
                await vi.waitFor(() => expect([...rowReads].sort()).toEqual(['cart', 'delivery', 'inaccessible', 'inventory', 'mismatched']));
                await vi.waitFor(() => {
                    expect(cause('cart')?.summary).toBe(reason);
                    expect(cause('delivery')).toEqual(cause('cart'));
                    expect(cause('inventory')?.summary).toBe(otherReason);
                });
                expect(cause('inventory')?.key).not.toBe(cause('cart')?.key);
                expect(cause('inaccessible')?.summary).toBe(t('errors.agentStoppedWithError'));
                expect(cause('mismatched')?.summary).toBe(t('errors.agentStoppedWithError'));
                expect(cause('recovered')).toBeUndefined();
                expect(mostOpenReads).toBe(1);
                await hook.rerender();
                expect(rowReads.sort()).toEqual(['cart', 'delivery', 'inaccessible', 'inventory', 'mismatched']);
            } finally { await hook.unmount(); }
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });

    it('says what a finished helper said instead of its state a second time', () => {
        const now = Date.now();
        const report = createSessionFixture({ id: 'report', manager: { sessionId: 'lead' }, active: false, activeAt: now });
        const update = { workerKind: 'session', workerId: report.id, ownerState: 'settled', wake: 'finished',
            messageId: 'finished', createdAt: now } as const;
        const activity = (headline: string) => toWorkReportSessionSource(report, now, {
            workerUpdate: { ...update, headline }, lastWord: 'The page is ready.',
        }).activity;
        expect(activity('Finished its turn')).toBe('The page is ready.');
        expect(activity('Two of three drafts fit')).toBe('Two of three drafts fit');
    });
    it('keeps a failed helper at the time it failed when something reaches its chat later', async () => {
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const now = Date.now();
        const failedAt = now - 3_000_000;
        const failed = createSessionFixture({ id: 'report', manager: { sessionId: 'lead' }, active: false, activeAt: now,
            createdAt: failedAt - 1_000, meaningfulActivityAt: now, latestTurnId: 'turn', latestTurnStatus: 'failed', latestTurnStatusObservedAt: failedAt,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: failedAt, code: 'acp_turn_failed' } });
        expect(toWorkReportSessionSource(failed, now).atMs).toBe(failedAt);
        expect(toWorkReportSessionSource(buildSessionListRenderableFromSession(failed), now).atMs).toBe(failedAt);
        // Once it works again its time is its own activity.
        expect(toWorkReportSessionSource({ ...failed, active: true, latestTurnId: 'next', latestTurnStatus: 'in_progress' }, now).atMs).toBe(now);
    });
    it('says since when a helper at work gave no word, until something comes from it again', async () => {
        const { projectWork } = await import('./workProjection');
        const now = Date.now();
        const read = (activityAt: number, turn: 'in_progress' | 'completed' = 'in_progress') => {
            const report = createSessionFixture({ id: 'report', manager: { sessionId: 'lead' }, active: true, activeAt: now,
                createdAt: now - 3_600_000, meaningfulActivityAt: activityAt, latestTurnStatus: turn, latestTurnStatusObservedAt: now });
            return projectWork({
                sessionId: 'lead', agentEntries: [], managedRuns: [], workflowHeadlineRuns: [],
                reportSessions: [toWorkReportSessionSource(report, now, { lastWord: 'I copy the prices over.', workerUpdate: {
                    workerKind: 'session', workerId: report.id, ownerState: 'running', wake: 'quiet', headline: 'Helper is quiet',
                    messageId: 'quiet', createdAt: now - 300_000, quietV1: { elapsedMs: 600_000 },
                } })],
                ownTriggerRunIds: new Set(), describeAgentStatus: entry => entry.status, describeProgress: () => '',
            }).sessions[0]!;
        };
        expect(read(now - 900_000).quietSinceMs).toBe(now - 900_000);
        const back = read(now - 60_000);
        expect(back.quietSinceMs).toBeUndefined();
        expect(back.doing).toBe('I copy the prices over.');
        expect(read(now - 900_000, 'completed').quietSinceMs).toBeUndefined();
    });

    it('keeps a managed Session failure reported to its lead on the Work item', async () => {
        const { projectWork } = await import('./workProjection');
        const { isWorkStatusFailure } = await import('@/components/work/status/resolveWorkStatusTone');
        const now = Date.now();
        const report = createSessionFixture({ id: 'report', manager: { sessionId: 'lead' },
            active: true, activeAt: now, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now });
        const source = toWorkReportSessionSource(report, now, {
            workerUpdate: { workerKind: 'session', workerId: report.id, ownerState: 'failed',
                wake: 'finished', headline: 'The requested work failed', messageId: 'failure', createdAt: now - 1 },
        });
        const { sessions: [item] } = projectWork({
            sessionId: 'lead', reportSessions: [source], agentEntries: [], managedRuns: [], workflowHeadlineRuns: [],
            ownTriggerRunIds: new Set(), describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        expect(item).toMatchObject({ key: 'session:report', status: { failedOutcome: true } });
        expect(isWorkStatusFailure(item!.status)).toBe(true);
    });

    it('uses the shared Agent and machine identity for Work map reports', () => {
        const session = createSessionFixture({ metadata: { ...createSessionFixture().metadata!,
            flavor: 'claude', host: 'MacBook Pro' } });
        expect(toWorkReportSessionSource(session, Date.now()).facts.join(' · ')).toContain('MacBook Pro');
    });
    it('names a report whose encrypted content is still undecided like the sidebar does, then preserves its held list name and Agent', async () => {
        // A cold archived row: listed, but nothing has decided its content or title yet.
        const undecided = { ...createSessionFixture({ id: 'child', metadata: null }), encryptionMode: 'e2ee' as const, encryptedContentAvailability: null };
        expect(toWorkReportSessionSource(undecided, Date.now()).title).toBe(t('message.provenanceSession'));
        const settled = { ...createSessionFixture({ id: 'child', metadata: { ...createSessionFixture().metadata!, summaryText: 'Fix flaky retries' } }),
            encryptionMode: 'e2ee' as const, encryptedContentAvailability: 'ready' as const };
        expect(toWorkReportSessionSource(settled, Date.now()).title).toBe('Fix flaky retries');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { selectSessionReportSubtree } = await import('./reportSubtree');
        const declared = createSessionFixture({ id: 'child', manager: { sessionId: 'lead' }, metadataLayoutVersion: 1,
            metadata: { path: '', host: '', v: 1, agentPresentation: { agentId: 'acme.reviewer' } },
            ownerMetadataView: { name: 'Review release', host: 'work', path: '/repo' } });
        const row = buildSessionListRenderableFromSession(declared);
        const reports = selectSessionReportSubtree({}, 'lead', 'home', { home: { child: row } });
        expect(toWorkReportSessionSource(reports[0]!, Date.now())).toMatchObject({ title: 'Review release', agentId: 'acme.reviewer' });
    });
    it('observes only independently admitted guest report facts from this Home', async () => {
        const { createSessionAccessFixture, createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const readOwners = await import('@/sync/ops/actions/mountedWorkReadAction');
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-guest-reports.test', serverIdentityId: 'srv_work_guest_reports', accountId: 'viewer',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return new Response(null, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'viewer' };
        const now = Date.now();
        const lead = createSessionFixture({ id: 'guest-lead', serverId, ownerAccountId: 'installed-owner', accessLevel: 'view' });
        const manager = { sessionId: lead.id };
        const ownerOnly = createSessionFixture({ id: 'hydrated-only', serverId, manager });
        const report = createSessionListRenderableSessionFixture({ id: 'guest-report', serverId, manager,
            ownerAccountId: 'installed-owner', accessLevel: 'view', active: true, activeAt: now, thinking: true, thinkingAt: now,
            meaningfulActivityAt: now - 10, metadata: { name: 'Viewer-visible report', path: '/private-folder', host: 'report-host' } });
        const archived = createSessionListRenderableSessionFixture({ id: 'guest-archive', serverId, manager,
            accessLevel: 'view', archivedAt: now, metadata: { path: '/private-workspace', host: 'report-host' } });
        const denied = createSessionListRenderableSessionFixture({ id: 'denied-report', serverId, manager,
            access: createSessionAccessFixture('view', { readTranscript: false }), active: true, activeAt: now,
            thinking: true, thinkingAt: now, metadata: { name: 'Denied name', path: '', host: '' } });
        const heldReport = createSessionFixture({ id: report.id, serverId, manager, active: false, archivedAt: now,
            metadata: { name: 'Held owner title', path: '', host: '' } });
        const rows = { [report.id]: report, [archived.id]: archived, [denied.id]: denied };
        storage.setState({
            sessions: { [lead.id]: lead, [ownerOnly.id]: ownerOnly, [heldReport.id]: heldReport },
            sessionListRowsByServerId: {
                [serverId]: rows,
                'different-home': { [denied.id]: { ...denied, serverId: 'different-home', access: createSessionAccessFixture('view') } },
            },
        });
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: lead.id, serverId, ownerMetadata: null,
                agentActivity: useSessionAgentActivity({ sessionId: lead.id, serverId }) }));
            try {
                expect(hook.getCurrent().projection.sessions.map(item => item.key)).toContain('session:hydrated-only');
                expect(hook.getCurrent().projection.sessions.map(item => item.key)).toContain('session:denied-report');
                const owner = readOwners.findMountedWorkReadOwner?.(scope, lead.id);
                expect(owner?.readGuest?.().projection).toMatchObject({
                    sessions: [{ title: 'Viewer-visible report', status: { bucket: 'working' }, atMs: now - 10 }],
                    archivedSessions: [{ title: t('message.provenanceSession'), status: { state: 'archived' } }],
                    summary: { sessions: 1, outstanding: 1, needsYou: 0, stalled: 0, runs: 0 },
                });
                const { createSessionCallerHostedHtmlRequestController } = await import(
                    '@/components/ui/surfaces/hostedHtml/sessionCallerHostedHtmlRequestController');
                const events: unknown[] = [];
                const openWorkRow = vi.fn();
                let homeCurrent = true;
                const controller = createSessionCallerHostedHtmlRequestController({
                    ...scope, serverIdentityId: 'srv_work_guest_reports', sessionId: lead.id,
                    sessionWork: true, isSessionOwned: () => false, isSessionCurrent: () => true,
                    isAccountCurrent: () => homeCurrent, openWorkRow,
                    readActionsSettings: async () => normalizeActionsSettingsV1({ v: 1, actions: {}, callerSurfacePolicies: {
                        foreign_session_html: { 'session.work.get': 'allowed' },
                    } }),
                    executeHostAction: async () => ({ ok: true, result: null }),
                    pluginTarget: null, publishResourceEvent: event => events.push(event), notify: () => {},
                });
                const resource = { hostRead: 'session.work.get', input: {} };
                const read = { method: 'readResource' as const, requestId: 'read', payload: { resource } };
                const readValue = async () => {
                    const result = await controller.handleRequest(read);
                    expect(result).toMatchObject({ contentType: 'application/json' });
                    const bytes = Buffer.from((result as { bytesBase64: string }).bytesBase64, 'base64').toString();
                    expect(bytes).not.toMatch(/Held owner title|hydrated-only|Denied name|private-folder|private-workspace|guest-report/);
                    return JSON.parse(bytes);
                };
                try {
                    await expect(controller.handleRequest({ method: 'watchResource', requestId: 'watch',
                        payload: { resource, subscriptionId: 'mounted-guest' },
                    })).resolves.toMatchObject({ subscriptionId: 'mounted-guest' });
                    const initialValue = await readValue();
                    expect(initialValue).toMatchObject({
                        summary: { sessions: 1, outstanding: 1, runs: 0 },
                        rows: [{ title: 'Viewer-visible report', status: { bucket: 'working' } }, { title: t('message.provenanceSession') }],
                    });
                    const key = initialValue.rows[0].key;
                    const open = { method: 'openResource' as const, requestId: 'open', payload: { kind: 'sessionWorkRow', key } };
                    await expect(controller.handleRequest(open, { consumeHostTransientActivation: () => true })).resolves.toBeNull();
                    expect(openWorkRow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ open: { kind: 'session', sessionId: report.id } }));
                    const updated = { ...report, metadata: { ...report.metadata!, name: 'Updated viewer report' } };
                    await act(async () => { storage.setState({ sessionListRowsByServerId: { [serverId]: {
                        ...rows, [report.id]: updated,
                    } } }); });
                    expect(events).toContainEqual(expect.objectContaining({ kind: 'invalidated', subscriptionId: 'mounted-guest' }));
                    expect((await readValue()).rows).toMatchObject([{ key, title: 'Updated viewer report' }, { title: t('message.provenanceSession') }]);
                    await act(async () => { storage.setState({ sessionListRowsByServerId: { [serverId]: {
                        ...rows, [report.id]: { ...updated, access: denied.access },
                    } } }); });
                    expect(await readValue()).toMatchObject({ summary: { sessions: 0, outstanding: 0, runs: 0 },
                        rows: [{ title: t('message.provenanceSession') }] });
                    await expect(controller.handleRequest(open, { consumeHostTransientActivation: () => true })).resolves.toMatchObject({ code: 'denied' });
                    const pendingRead = controller.handleRequest(read);
                    homeCurrent = false;
                    controller.retireWork?.('stale_surface');
                    await expect(pendingRead).resolves.toMatchObject({ code: 'stale_surface' });
                    expect(events.at(-1)).toMatchObject({ kind: 'error', code: 'stale_surface', subscriptionId: 'mounted-guest' });
                } finally { controller.dispose(); }
            } finally { await hook.unmount(); }
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });
    it('avoids report inventory traversal on unrelated publications while updating admitted rows, relations and hydrated bases', async () => {
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-identity.test', serverIdentityId: 'srv_work_identity', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const lead = createSessionFixture({ id: 'lead', serverId, seq: 0,
            metadata: { ...createSessionFixture().metadata!, name: 'Current lead' } });
        const session = createSessionFixture({ id: 'report', serverId, manager: { sessionId: 'lead' },
            metadata: { ...createSessionFixture().metadata!, machineId: 'work-mac', host: 'mac.local' } });
        const machine = createMachineFixture({ id: 'work-mac',
            metadata: { ...createMachineFixture().metadata!, displayName: 'Studio Mac' } });
        // Count real inventory enumeration, not selector calls or only suppressed React renders.
        // The 1k unrelated admitted Sessions must never be walked for a message/settings publication.
        let relationEnumerations = 0;
        const admittedRows = {
            ...Object.fromEntries(Array.from({ length: 1_000 }, (_, index) => {
                const unrelated = createSessionFixture({ id: `unrelated-${index}`, serverId });
                return [unrelated.id, buildSessionListRenderableFromSession(unrelated)];
            })),
            lead: buildSessionListRenderableFromSession(lead),
            [session.id]: buildSessionListRenderableFromSession(session),
        };
        const rows = new Proxy(admittedRows, { ownKeys(target) {
            relationEnumerations += 1;
            return Reflect.ownKeys(target);
        } });
        storage.setState({ sessions: { lead, [session.id]: session }, sessionListRowsByServerId: { [serverId]: rows },
            machineListByServerId: { [serverId]: [machine] } });
        try {
            const hook = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
                ownerMetadata: null, agentActivity: useSessionAgentActivity({ sessionId: 'lead', serverId }) }));
            const before = hook.getCurrent().projection;
            expect(before.sessions[0]?.facts.join(' · ')).toContain('Studio Mac');
            // Real Action admission resolves the saved Home profile alias before the exact-scope mounted read.
            const action = createAppShellAction();
            const read = (runtimeAccountId = 'account') => action({ actionId: 'session.work.get', input: { sessionId: 'lead' },
                context: { surface: 'ui', serverId, runtimeAccountId } });
            expect(await read()).toMatchObject({ status: 'ready', summary: before.summary,
                items: [{ key: before.sessions[0]!.key, facts: before.sessions[0]!.facts }] });
            expect(await read('other-account')).toEqual({ status: 'unavailable' });
            const lineage = await renderHook(() => useSessionLineage(session.id, serverId));
            expect(lineage.getCurrent()).toEqual([{ sessionId: 'lead', title: 'Current lead' }]);
            expect(await read()).toMatchObject({ status: 'ready', summary: before.summary });
            relationEnumerations = 0;
            const relationHome = resolveSessionListHomeKey(storage.getState().sessionRelationsByServerId, serverId)!;
            const relationshipInputs = storage.getState().sessionRelationsByServerId[relationHome];
            for (let index = 0; index < 3; index++) {
                await act(async () => { storage.setState({ settings: { ...storage.getState().settings, analyticsOptOut: index % 2 === 0 } }); });
                await act(async () => { storage.getState().applyMessages('lead', [{
                    id: `ordinary-${index}`, seq: index + 1, localId: null, createdAt: index + 1,
                    role: 'user', isSidechain: false, content: { type: 'text', text: 'Continue' },
                }]); });
                await act(async () => { storage.setState({ sessionListRowsByServerId: {
                    ...storage.getState().sessionListRowsByServerId,
                    'another-home': { [session.id]: { ...admittedRows[session.id]!, manager: null } },
                } }); });
            }
            expect(relationEnumerations).toBe(0);
            expect(storage.getState().sessions.lead?.seq).toBe(3);
            expect(storage.getState().sessionRelationsByServerId[relationHome]).toBe(relationshipInputs);
            expect(storage.getState().sessionMessages.lead?.messageIdsOldestFirst).toHaveLength(3);
            expect(storage.getState().sessionListRowsByServerId[serverId]).toBe(rows);
            expect(hook.getCurrent().projection).toBe(before);
            let addressPublications = 0;
            const stopAddresses = subscribeMountedWorkReadOwners(() => { addressPublications += 1; });
            try {
                await act(async () => { storage.setState({ machineListByServerId: { [serverId]: [{ ...machine,
                    metadata: { ...machine.metadata!, displayName: 'Travel Mac' } }] } }); });
                expect(hook.getCurrent().projection.sessions[0]?.facts.join(' · ')).toContain('Travel Mac');
                expect(await read()).toMatchObject({ status: 'ready',
                    items: [{ facts: hook.getCurrent().projection.sessions[0]!.facts }] });
                expect(addressPublications).toBe(0);
            } finally { stopAddresses(); }
            // A retained route and an opened pane can mount the same scoped Session producer.
            const equivalent = await renderHook(() => useSessionWorkSourcesOwner({ sessionId: 'lead', serverId,
                ownerMetadata: null, agentActivity: useSessionAgentActivity({ sessionId: 'lead', serverId }) }));
            const currentRows = storage.getState().sessionListRowsByServerId;
            const renamed = createSessionFixture({ ...session,
                metadata: { ...session.metadata!, name: 'Review release' } });
            let relationshipPublications = 0;
            const stop = storage.subscribe((next, previous) => {
                if (next.sessionRelationsByServerId[relationHome] !== previous.sessionRelationsByServerId[relationHome]) relationshipPublications += 1;
            });
            try {
                await act(async () => { storage.setState({ sessionListRowsByServerId: {
                    ...currentRows, [serverId]: { ...admittedRows,
                        [session.id]: buildSessionListRenderableFromSession({ ...renamed, manager: null }) },
                } }); });
                expect(relationshipPublications).toBe(1);
            } finally { stop(); }
            expect(hook.getCurrent().projection.sessions).toEqual([]);
            expect(hook.getCurrent().projection.summary.sessions).toBe(0);
            expect(lineage.getCurrent()).toEqual([]);
            const now = Date.now();
            const waiting = createSessionFixture({ ...renamed, active: true, activeAt: now,
                viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['permission_required'],
                    primary: 'permission_required', presentation: 'full' } }),
                agentState: { requests: { r1: { kind: 'permission', tool: 'Bash', arguments: { command: 'git status' }, createdAt: now } } },
            });
            await act(async () => { storage.setState({ sessionListRowsByServerId: {
                ...currentRows, [serverId]: { ...admittedRows,
                    [session.id]: buildSessionListRenderableFromSession(waiting) },
            } }); });
            expect(hook.getCurrent().projection.sessions[0]?.title).toBe('Review release');
            expect(hook.getCurrent().projection.summary.sessions).toBe(1);
            expect(hook.getCurrent().projection.sessions[0]?.facts).toContain('sessionWork.row.asksPermission');
            expect(lineage.getCurrent()).toEqual([{ sessionId: 'lead', title: 'Current lead' }]);
            await act(async () => { storage.setState({ sessionListRowsByServerId: {
                ...storage.getState().sessionListRowsByServerId, [serverId]: {
                    ...storage.getState().sessionListRowsByServerId[serverId],
                    lead: buildSessionListRenderableFromSession(createSessionFixture({ id: 'lead', serverId,
                        metadata: { ...createSessionFixture().metadata!, name: 'Release lead' } })),
                },
            } }); });
            expect(lineage.getCurrent()).toEqual([{ sessionId: 'lead', title: 'Release lead' }]);
            await act(async () => { storage.setState({ sessions: { ...storage.getState().sessions, [session.id]: waiting } }); });
            expect(hook.getCurrent().projection.sessions[0]?.facts).toContain('sessionWork.row.needsApproval');
            // Use real Session/list ingress for fallback membership, list override and removal.
            const fallback = createSessionFixture({ id: 'fallback', serverId, seq: 1,
                manager: { sessionId: 'lead' }, metadata: { ...session.metadata!, name: 'Hydrated fallback' } });
            await act(async () => { storage.getState().applySessions([fallback]); });
            expect(hook.getCurrent().projection.sessions.map(item => item.title)).toContain('Hydrated fallback');
            const overview = await renderHook((home: string) => useSessionOverviewGroups({ serverId: home, sessionId: 'lead' }), {
                initialProps: serverId,
                wrapper: ({ children }) => <SessionWorkSourcesProvider value={hook.getCurrent()}>{children}</SessionWorkSourcesProvider>,
            });
            const initialGroups = overview.getCurrent();
            expect(initialGroups.needsYou.map(item => item.key)).toEqual(['session:report']);
            const deliverUpdate = async (seq: number, ownerState: 'failed' | 'settled') => {
                await act(async () => { storage.getState().applyMessages('lead', [{
                    id: `worker-update-${seq}`, seq, localId: null, createdAt: now + seq, role: 'event', isSidechain: false,
                    content: { type: 'worker-update', update: { v: 1, workerKind: 'session', workerId: fallback.id,
                        ownerState, wake: ownerState === 'failed' ? 'needs_you' : 'finished',
                        headline: '24 of 24 checked, 2 failed', canInspect: true,
                    } },
                }]); });
                return overview.rerender();
            };
            const delivered = await deliverUpdate(4, 'failed');
            // Its lead reading the notice later doesn't move when it failed.
            expect(delivered.didntWork.map(item => [item.key, item.outcomeAtMs ?? item.atMs])).toEqual([['session:fallback', fallback.createdAt]]);
            expect(delivered.needsYou).toBe(initialGroups.needsYou);
            expect(delivered.ongoing).toBe(initialGroups.ongoing);
            expect(await overview.rerender()).toBe(delivered);
            const otherHome = await overview.rerender('other-home');
            expect(otherHome).toEqual({ needsYou: [], didntWork: [], ongoing: [] });
            await overview.rerender(serverId);
            expect((await deliverUpdate(5, 'settled')).didntWork).toEqual([]);
            await overview.unmount();
            const row = buildSessionListRenderableFromSession(fallback);
            await act(async () => { storage.getState().applyServerScopedSessionListRows(serverId,
                [{ ...row, manager: null }], { source: 'rowOnly', mode: 'append' }); });
            expect(hook.getCurrent().projection.sessions.map(item => item.title)).not.toContain('Hydrated fallback');
            await act(async () => { storage.getState().applyServerScopedSessionListRows(serverId,
                [row], { source: 'rowOnly', mode: 'append' }); });
            expect(hook.getCurrent().projection.sessions.map(item => item.title)).toContain('Hydrated fallback');
            // Missing and null normalize equally at row ingress. Start this omission from an
            // attached row so the admitted replacement actually exercises hydrated fallback.
            await act(async () => { storage.getState().applyServerScopedSessionListRows(serverId,
                [{ ...row, manager: undefined }], { source: 'rowOnly', mode: 'append' }); });
            expect(hook.getCurrent().projection.sessions.map(item => item.title)).toContain('Hydrated fallback');
            await act(async () => { storage.getState().deleteSession(fallback.id, serverId); });
            expect(hook.getCurrent().projection.sessions.map(item => item.title)).not.toContain('Hydrated fallback');
            expect(storage.getState().sessionRelationsByServerId[relationHome]?.[fallback.id]).toBeUndefined();
            await act(async () => { storage.setState({ sessions: {}, sessionListRowsByServerId: {} }); });
            expect(hook.getCurrent().projection.sessions).toEqual([]);
            expect(lineage.getCurrent()).toEqual([]);
            await hook.unmount();
            // The equivalent owner remains mounted, but reset retired its source records.
            expect(await read()).toMatchObject({ status: 'loading' });
            await equivalent.unmount();
            await lineage.unmount();
            expect(await read()).toEqual({ status: 'unavailable' });
        } finally { storage.setState(initial, true); await connection.dispose(); }
    });
    it('projects Agent edits from its Account Action surface, not a neighboring surface waiver', () => {
        const settings = normalizeActionsSettingsV1({ v: 1, actions: {}, approvalWaivedSurfaces: { 'prompt_doc.update': ['cli'] } });
        const policy = resolveSessionInstructionsPolicy({ settings, targetId: 'agent' });
        expect(policy).toMatchObject({
            actionId: 'prompt_doc.update', targetId: 'agent', scope: 'account_action_surface',
            controlState: { kind: 'approval', approvalSurface: 'agent', approvalRequiredByPolicy: true },
        });
        expect(resolveSessionInstructionsPolicy({ targetId: 'agent', settings: normalizeActionsSettingsV1({
            ...settings, approvalWaivedSurfaces: { 'prompt_doc.update': ['agent', 'cli'] },
        }) }).controlState).toMatchObject({ value: 'allowed', approvalRequiredByPolicy: false });
    });

    it('demands current Instructions only in Work, distinguishes empty and stale content, and clears private disclosure', async () => {
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account', encryptionMode: 'plain' });
        await artifacts.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            id: 'instructions', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Instructions' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: '', createdAtMs: 1, updatedAtMs: 1 }) }),
        }) });
        let unavailable = false;
        let denied = false;
        let instructionReads = 0;
        let heldRead: ReturnType<typeof createDeferred<void>> | null = null;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-instructions.test', serverIdentityId: 'srv_work_instructions', accountId: 'account',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v1/artifacts/instructions') {
                    instructionReads++;
                    await heldRead?.promise;
                    if (denied) return Response.json({}, { status: 403 });
                    if (unavailable) return Response.json({}, { status: 503 });
                }
                return (await artifacts.handle(path, init)) ?? Response.json({}, { status: 404 });
            },
        });
        try {
            const address = { sessionId: 'lead', serverId: connection.home.id };
            const metadata = { work: { promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', artifactId: 'instructions' }, enabled: true, required: true, placement: 'system_append' }] } };
            // The Work host owner never reads document content; only the open Instructions detail does.
            const owner = await renderHook(() => useSessionWorkSourcesOwner({ ...address, ownerMetadata: metadata,
                agentActivity: useSessionAgentActivity(address) }));
            expect(instructionReads).toBe(0);
            await owner.unmount();
            const hook = await renderHook((props: { access: 'readable' | 'owner_private' | 'locked' }) =>
                useSessionInstructionsDetail({ ...address, ownerMetadata: metadata, access: props.access }),
                { initialProps: { access: 'readable' } });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', document: { markdown: '', revision: { headerVersion: 1, bodyVersion: 1 } } }));
            await hook.rerender({ access: 'locked' });
            heldRead = createDeferred<void>();
            await hook.rerender({ access: 'readable' });
            expect(hook.getCurrent()).toMatchObject({ status: 'loading', document: null, stale: false });
            heldRead.resolve();
            heldRead = null;
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', document: { markdown: '' } }));
            unavailable = true;
            await act(async () => { await hook.getCurrent().retry(); });
            expect(hook.getCurrent()).toMatchObject({ status: 'unavailable', stale: true, document: { markdown: '' } });
            denied = true;
            await act(async () => { await hook.getCurrent().retry(); });
            expect(hook.getCurrent()).toMatchObject({ status: 'locked', stale: false, document: null });
            denied = false;
            await hook.rerender({ access: 'owner_private' });
            expect(hook.getCurrent()).toMatchObject({ status: 'owner_private', document: null });
            const readsBeforeLock = instructionReads;
            await hook.rerender({ access: 'locked' });
            expect(hook.getCurrent()).toMatchObject({ status: 'locked', document: null });
            expect(instructionReads).toBe(readsBeforeLock);
            unavailable = false;
            await artifacts.handle('/v1/artifacts/instructions', { method: 'POST', body: JSON.stringify({
                header: encodePlainArtifactStoredContent({ v: 1, kind: 'role.v1', title: 'Different kind' }), expectedHeaderVersion: 1,
            }) });
            await hook.rerender({ access: 'readable' });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'wrong_kind', document: null, stale: false }));
            await artifacts.handle('/v1/artifacts/instructions', { method: 'DELETE' });
            await act(async () => { await hook.getCurrent().retry(); });
            expect(hook.getCurrent()).toMatchObject({ status: 'not_found', document: null, stale: false });
            await hook.unmount();
        } finally { heldRead?.resolve(); await connection.dispose(); }
    });

    it('subscribes to qualified admitted commands, preserves unrelated-update identity, and retires on Home or Account changes', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-source.test', serverIdentityId: 'srv_work_source', accountId: 'account',
            request: async (url) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        try {
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            const serverId = getActiveServerAccountScope()?.serverId;
            expect(serverId).toBe('srv_work_source');
            if (!serverId) throw new Error('The test Account has no admitted Home');
            const snapshot: ActionOperationSnapshotV1 = {
                version: 1, operationId: 'command', revision: 1, actionId: 'projects.script.run', state: 'accepted',
                scope: { accountId: 'account', machineId: 'machine', sessionId: 'lead' }, title: 'Build',
                createdAt: 1, cancellation: 'supported', domainRef: { kind: 'projectCommand', purpose: 'script',
                    serverId, machineId: 'machine', workspaceRefId: 'workspace', cwd: '/repo' },
            };
            actionOperationStore.mergeSnapshots({ serverId, snapshots: [snapshot] });
            const address = { serverId: connection.home.id, sessionId: 'lead' };
            const hook = await renderHook((scope: typeof address) => {
                const agentActivity = useSessionAgentActivity(scope);
                return useSessionWorkSourcesOwner({ ...scope, ownerMetadata: null, agentActivity });
            }, { initialProps: address });
            await vi.waitFor(() => expect(hook.getCurrent().projection.projectCommands).toHaveLength(1));
            const current = hook.getCurrent();
            expect(current.projection.projectCommands.map((item) => item.title)).toEqual(['Build']);
            expect(current.projection.summary.outstanding).toBe(1);
            await act(async () => actionOperationStore.mergeSnapshots({ serverId: 'other-home', snapshots: [snapshot] }));
            expect(hook.getCurrent()).toBe(current);
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const nextCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'next-account' })).toString('base64url')}.signature` };
            // Publish the replacement through credential custody, so subscribers
            // retire and resolve the Account from the real stored credentials.
            await act(async () => {
                expect(await TokenStorage.setCredentialsForServerUrl(connection.home.serverUrl, { serverId: connection.home.id }, nextCredentials)).toBe(true);
            });
            await vi.waitFor(() => expect(hook.getCurrent().projection.projectCommands).toEqual([]));
            await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [{
                ...snapshot, operationId: 'next-command', title: 'Test', scope: { ...snapshot.scope, accountId: 'next-account' },
            }] }));
            await vi.waitFor(() => expect(hook.getCurrent().projection.projectCommands.map((item) => item.title)).toEqual(['Test']));
            expect(hook.getCurrent().projection.summary.outstanding).toBe(1);
            await hook.rerender({ ...address, serverId: 'other-home' });
            expect(hook.getCurrent().projection.projectCommands).toEqual([]);
            await hook.unmount();
        } finally {
            await connection.dispose();
        }
    });
});

describe('the Session Work source owner: own trigger runs (ORC R-09, INT §6 I4)', () => {
    it("leaves the Session's own trigger runs to Triggers, by their Automation's scope, in Work and in the header count", async () => {
        const { readOwnTriggerRunIds } = await import('./workflowRunTriggerScope');
        const { projectWork } = await import('./workProjection');
        const triggerCause = AutomationRunCauseSchema.parse({
            kind: 'trigger', triggerId: 'retired-trigger', triggerRevision: 1,
            triggerKind: 'sessionLifecycle', occurrenceKey: 'A'.repeat(43), occurredAt: 10,
            evidence: { event: 'parentTurnCompleted', sourceSessionId: 'lead', sourceTurnId: 'turn-1', policy: { kind: 'everyMatch' } },
        });
        const runs = [
            // Started directly from this Session (an agent's on-the-fly workflow): Work.
            createWorkflowRunSummaryFixture({ id: 'ordinary', origin: { kind: 'direct', originSessionId: 'lead' } }),
            // Started by an Automation scoped to this Session — one of its triggers: Triggers.
            createWorkflowRunSummaryFixture({ id: 'own-trigger', automationScopeSessionId: 'lead', origin: { kind: 'automation', automationId: 'deleted-trigger', originSessionId: 'lead', cause: triggerCause } }),
            createWorkflowRunSummaryFixture({ id: 'own-conversation-trigger', automationScopeSessionId: 'lead', origin: { kind: 'automation', automationId: 'unloaded-trigger', cause: AutomationRunCauseSchema.parse({ kind: 'conversation', triggerId: 'conversation-trigger', occurrenceKey: 'A'.repeat(43), occurredAt: 10 }) } }),
            // Same scoped Automation, but no trigger caused these Runs. Do not guess from scope.
            createWorkflowRunSummaryFixture({ id: 'manual', automationScopeSessionId: 'lead', origin: { kind: 'automation', automationId: 'lead-trigger', originSessionId: 'lead', cause: { kind: 'manual', invokedAt: 10 } } }),
            createWorkflowRunSummaryFixture({ id: 'unknown-cause', automationScopeSessionId: 'lead', origin: { kind: 'automation', automationId: 'lead-trigger', originSessionId: 'lead' } }),
            createWorkflowRunSummaryFixture({ id: 'conversation', automationScopeSessionId: 'lead', origin: { kind: 'automation', automationId: 'lead-trigger', originSessionId: 'lead', cause: AutomationRunCauseSchema.parse({ kind: 'conversation', occurrenceKey: 'B'.repeat(42) + 'A', occurredAt: 10 }) } }),
            // An Automation scoped to another Session, or to the Account, that names this Session: Work.
            createWorkflowRunSummaryFixture({ id: 'other-trigger', automationScopeSessionId: 'elsewhere', origin: { kind: 'automation', automationId: 'other-trigger', originSessionId: 'lead', cause: triggerCause } }),
            createWorkflowRunSummaryFixture({ id: 'account-automation', origin: { kind: 'automation', automationId: 'account-automation', originSessionId: 'lead', cause: triggerCause } }),
        ];
        const ownTriggerRunIds = readOwnTriggerRunIds({
            sessionId: 'lead',
            runs,
        });
        expect([...ownTriggerRunIds]).toEqual(['own-trigger', 'own-conversation-trigger']);

        const projection = projectWork({
            sessionId: 'lead',
            reportSessions: [],
            agentEntries: [],
            workflowHeadlineRuns: [],
            managedRuns: runs.map((run) => ({ run, title: run.id, word: 'Running' })),
            ownTriggerRunIds,
            describeAgentStatus: () => 'Working',
            describeProgress: ({ completed, total }) => `${completed} of ${total}`,
        });
        expect(projection.workflows.map((item) => item.key).sort()).toEqual(['run:account-automation', 'run:conversation', 'run:manual', 'run:ordinary', 'run:other-trigger', 'run:unknown-cause']);
        expect(projection.summary.runs).toBe(6);
    });

    it('skips report context recomputation on unrelated store mutations while still propagating machine label updates', async () => {
        const initial = storage.getState();
        const serverId = 'srv_work_context_cost';
        const lead = createSessionFixture({ id: 'lead-cost', serverId, seq: 0,
            metadata: { ...createSessionFixture().metadata!, name: 'Lead session' } });
        const report = createSessionFixture({ id: 'report-cost', serverId, manager: { sessionId: 'lead-cost' },
            metadata: { ...createSessionFixture().metadata!, machineId: 'work-mac', host: 'mac.local' } });
        const machine = createMachineFixture({ id: 'work-mac',
            metadata: { ...createMachineFixture().metadata!, displayName: 'Studio Mac' } });

        const idleAgentActivity = { entries: [], subagents: [] } as unknown as Parameters<typeof useSessionWorkSourcesOwner>[0]['agentActivity'];
        const isReportContextCall = ([session]: readonly unknown[]) => {
            const candidate = session as { id?: string; metadata?: { machineId?: string } } | undefined;
            return candidate?.id === report.id || candidate?.metadata?.machineId === 'work-mac';
        };
        try {
            // 1. With no report sessions (and when disabled), unrelated store mutations do 0 report context work.
            storage.setState({ sessions: {}, sessionListRowsByServerId: {}, machineListByServerId: { [serverId]: [machine] } });
            storage.getState().applySessions([lead]);
            const emptyHook = await renderHook(() => useSessionWorkSourcesOwner({
                sessionId: lead.id, serverId, ownerMetadata: null,
                agentActivity: idleAgentActivity,
            }));
            const disabledHook = await renderHook(() => useSessionWorkSourcesOwner({
                sessionId: lead.id, serverId, ownerMetadata: null, enabled: false,
                agentActivity: idleAgentActivity,
            }));
            getSessionWorkContextPartsSpy.mockClear();
            for (let i = 0; i < 3; i++) {
                await act(async () => {
                    storage.setState({ settings: { ...storage.getState().settings, analyticsOptOut: i % 2 === 0 } });
                });
            }
            expect(getSessionWorkContextPartsSpy.mock.calls.filter(isReportContextCall)).toHaveLength(0);
            await emptyHook.unmount();
            await disabledHook.unmount();

            // 2. With an active report session, unrelated store mutations do 0 report context work,
            // while a real machine displayName update still propagates into the Work projection.
            // Start the sample with the report's list name already loaded.
            const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
            storage.getState().applySessions([lead, report]);
            storage.setState({ sessionListRowsByServerId: {
                [serverId]: { [report.id]: buildSessionListRenderableFromSession(report) },
            } });
            const hook = await renderHook(() => useSessionWorkSourcesOwner({
                sessionId: lead.id, serverId, ownerMetadata: null,
                agentActivity: idleAgentActivity,
            }));
            expect(hook.getCurrent().projection.sessions[0]?.facts.join(' · ')).toContain('Studio Mac');

            getSessionWorkContextPartsSpy.mockClear();
            for (let i = 0; i < 5; i++) {
                await act(async () => {
                    storage.setState({ settings: { ...storage.getState().settings, analyticsOptOut: i % 2 === 0 } });
                });
            }
            expect(getSessionWorkContextPartsSpy.mock.calls.filter(isReportContextCall)).toHaveLength(0);

            await act(async () => {
                storage.setState({
                    machineListByServerId: {
                        [serverId]: [{ ...machine, metadata: { ...machine.metadata!, displayName: 'Travel Mac' } }],
                    },
                });
            });
            expect(hook.getCurrent().projection.sessions[0]?.facts.join(' · ')).toContain('Travel Mac');
            await hook.unmount();
        } finally {
            storage.setState(initial, true);
        }
    });
});
