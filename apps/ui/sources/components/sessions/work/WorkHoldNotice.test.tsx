import * as React from 'react';
import { Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { INTERNAL_TASK_EDIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { TaskResourceMutateRequestV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema, type SessionReadBatchDetailV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { V2SessionByIdNotFoundSchema } from '@happier-dev/protocol/sessions/control/contract';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { KvItem } from '@/sync/api/account/apiKv';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

import type { SessionWorkSources } from './sessionWorkSources';
import type { PresentedSessionTaskItems } from './sessionWorkTaskItems';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
installSessionSubagentCommonModuleMocks({
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
const { noteActions, noteResults } = vi.hoisted(() => ({ noteActions: vi.fn(), noteResults: vi.fn() }));
// Vitest loads the real Action executor in place of Metro's lazy module loader.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    const createExecute = createFrontDoorActionExecuteForVitest(original);
    return { ...original, createFrontDoorActionExecute: (...args: Parameters<typeof createExecute>) => {
        const execute = createExecute(...args);
        return Object.assign(async (...call: Parameters<typeof execute>) => {
            if (call[0] !== 'session.message.send') return execute(...call);
            noteActions(call[1]);
            const result = await execute(...call);
            noteResults(result);
            return result;
        }, execute);
    } };
});
const { useWorkHold, WorkPauseLine } = await import('./WorkPauseLine');
const { useWorkJobPause } = await import('./useWorkJobPause');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { SESSION_MESSAGE_SEND_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { projectWork } = await import('./workProjection');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { storage } = await import('@/sync/domains/state/storage');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');

const serverUrl = 'https://work-hold-notice.test';
const accountId = 'nora';
const leadId = 'lead';
const successorId = 'successor';
const pendingPath = '/v2/sessions/lead/pending';
const messagesPath = '/v2/sessions/lead/messages';
const conflict = 'errors.operationFailed';
const retryId = 'session-work-notify-lead:job-0';
const hold = { at: 1, by: { kind: 'person', accountId } } as const;

beforeEach(async () => {
    noteActions.mockClear();
    noteResults.mockClear();
    await homes.reset();
    await loadSyncSingletonForTests();
});
afterEach(async () => { await standardCleanup(); await homes.reset(); });

async function open({
    count = 1, refused = 0, alreadyFree = false, pause = false, leadState = 'present', failNotice = false, handover = false, taskResponse,
}: {
    count?: number; refused?: number; alreadyFree?: boolean; pause?: boolean;
    leadState?: 'present' | 'gone' | 'none'; failNotice?: boolean; handover?: boolean; taskResponse?: Promise<void>;
} = {}) {
    const serverId = await homes.addHome({ name: 'Work Hold Home', serverUrl, accountId,
        ...(handover ? { serverIdentityId: 'srv_work_hold_notice' } : {}), currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Expected test credentials');
    await restoreConnectionToActiveServer(credentials);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected a mounted Account');
    const { scope } = lifetime;
    const lead = createSessionFixture({ id: leadId, serverId, accessLevel: 'edit' });
    const successor = createSessionFixture({ id: successorId, serverId, accessLevel: 'owner' });
    const successorDetail: SessionReadBatchDetailV1 = { status: 200, body: createPlainSessionByIdResponseFixture(successor) };
    storage.setState({ sessions: { ...(leadState === 'present' ? { [leadId]: lead } : {}), [successorId]: successor } });
    homes.answer(serverId, 'GET /v2/sessions/successor', successorDetail);
    const missing: SessionReadBatchDetailV1 = { status: 404, body: V2SessionByIdNotFoundSchema.parse({ error: 'Session not found' }) };
    const detail: SessionReadBatchDetailV1 = leadState === 'present'
        ? { status: 200, body: createPlainSessionByIdResponseFixture(lead) }
        : missing;
    homes.answer(serverId, 'GET /v2/sessions/lead', detail);
    homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: input => {
        const demand = SessionReadBatchRequestV1Schema.parse(input);
        return { body: SessionReadBatchResponseV1Schema.parse({ results: demand.sessionIds.map(sessionId => ({
            sessionId,
            ...(demand.includeSnapshot ? { detail: sessionId === leadId ? detail : sessionId === successorId ? successorDetail : missing } : {}),
            ...(demand.includeSnapshot && demand.includeTurns && (sessionId === successorId || (sessionId === leadId && detail.status === 200))
                ? { turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } } } : {}),
        })) }) };
    } });
    let mayWriteToLead = !failNotice;
    homes.answer(serverId, `POST ${pendingPath}`, { select: input => {
        if (!mayWriteToLead) return { status: 403, body: { error: 'forbidden', code: 'session_access_forbidden' } };
        const { localId, requestedAction } = input as { localId: string; requestedAction: unknown };
        return { body: { requestedAction, pending: { localId }, didWrite: true } };
    } });
    const successorMessages: unknown[] = [];
    homes.answer(serverId, `POST ${messagesPath}`, { select: input => {
        const { localId } = input as { localId: string };
        return { body: { didWrite: true, message: { id: 'notice', localId, seq: 1, createdAt: 1 } } };
    } });
    const refs = Array.from({ length: count }, (_, index) => ({
        kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId, id: `job-${index}` },
    } as const));
    const rows = new Map<string, KvItem>();
    const refusedKeys = new Set<string>();
    const kv = createAccountKvHttpFixture({ rows });
    const answerKv = async (_input: unknown, { url, init }: { url: string; init?: RequestInit }) => {
        const response = await kv.handleFetch(url, init);
        if (!response) throw new Error('Expected KV route');
        return { status: response.status, body: await response.json() };
    };
    homes.answer(serverId, 'POST /v1/kv/bulk', { select: answerKv });
    homes.answer(serverId, 'GET /v1/kv', { select: answerKv });
    homes.answer(serverId, 'POST /v1/kv', { select: async (input, request) => {
        const key = (input as { mutations: { key: string }[] }).mutations[0]!.key;
        if (refusedKeys.has(key)) return { status: 409, body: { success: false,
            errors: [{ ...rows.get(key), error: 'version-mismatch' }] }, respondAfter: taskResponse };
        return { ...await answerKv(input, request), respondAfter: taskResponse };
    } });
    const items = new Map(refs.map((ref, index) => {
        const taskId = ref.qualifiedId.id;
        const path = `/v1/tasks/${accountId}/${taskId}`;
        const title = `Job ${index}`;
        const row = TaskResourceV1Schema.parse({ ownerAccountId: accountId, taskId, access: 'owner', encryptionMode: 'plain',
            encryptedDataKey: null, version: 1, content: { t: 'plain', v: {
                id: taskId, title, done: false, group: true, createdAt: 1, updatedAt: 1, ...(alreadyFree || pause ? {} : { hold }),
                ...(leadState === 'none' ? {} : { createdBy: accountId, assignee: { kind: 'session', sessionId: leadId },
                    planOrigin: { sessionId: leadId, source: { kind: 'message', id: 'plan' }, digest: 'saved-plan' } }),
            } } });
        const key = `todo.${taskId}`;
        const readTask = () => {
            const saved = rows.get(key);
            if (!saved?.value) throw new Error('Expected the saved Task');
            return TaskResourceV1Schema.parse({ ...row, version: saved.version,
                content: JSON.parse(Buffer.from(saved.value, 'base64').toString('utf8')) });
        };
        homes.answer(serverId, `GET ${path}`, { select: () => ({ body: readTask() }) });
        homes.answer(serverId, `PUT ${path}`, { select: input => {
            const mutation = TaskResourceMutateRequestV1Schema.parse(input);
            const current = readTask();
            if (mutation.expectedVersion !== current.version) return { status: 409, body: { error: 'version_conflict' } };
            rows.set(key, { key, version: current.version + 1, value: Buffer.from(JSON.stringify(mutation.content)).toString('base64') });
            return { body: readTask() };
        } });
        rows.set(key, { key, version: 1, value: Buffer.from(JSON.stringify(row.content)).toString('base64') });
        homes.answer(serverId, `GET /v1/kv/${key}`, { select: answerKv });
        if (index >= count - refused) refusedKeys.add(key);
        return [buildWorkBoardItemKeyV1(ref), { title, task: { address: { ownerAccountId: accountId, taskId }, group: true,
            savedTaskHandover: { leadSessionId: leadId, expectedVersion: 1 }, readiness: pause ? { ready: false, reason: 'task_group', taskId } : { ready: false, reason: 'on_hold', taskId, hold } } }];
    }));
    const taskItems = { scope, sessionId: leadId, links: [], items: { scope, items, linkedRefs: refs, complete: true } } as unknown as PresentedSessionTaskItems;
    const projection = projectWork({ sessionId: leadId, reportSessions: [], agentEntries: [], managedRuns: [], workflowHeadlineRuns: [],
        ownTriggerRunIds: new Set(), describeAgentStatus: entry => entry.status, describeProgress: () => '' });
    let sources = { sessionId: leadId, serverId, operationBinding: lifetime, projection, taskItems } as SessionWorkSources;
    function Work() {
        const { action, line } = useWorkJobPause(sources);
        return <><Pressable testID="pause" onPress={action?.onPress} />{line}</>;
    }
    function WorkWithoutLead() {
        const { hold: change, busy, error, retry } = useWorkHold(lifetime, undefined);
        return <WorkPauseLine id="job-0" paused reason="" busy={busy} error={error} retry={retry}
            onAllow={() => change([{ address: { ownerAccountId: accountId, taskId: 'job-0' }, named: { name: 'Job 0' } }], null)} />;
    }
    const screen = await renderScreen(leadState === 'none' ? <WorkWithoutLead /> : <Work />);
    return {
        screen, scope,
        allow: () => screen.pressByTestIdAsync('session-work-allow:job-0'),
        writes: () => homes.requestsFor('/v1/kv').filter(({ method }) => method === 'POST'),
        pause: () => screen.pressByTestIdAsync('pause'),
        permitNotice: () => { mayWriteToLead = true; },
        handOver: async () => {
            const { machine } = await answerExternalActionAccountForHome(homes, serverId, {
                machineId: 'machine-1', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, tokenEpoch: 0,
                sessionId: successorId,
                execute(input) {
                    const { localId } = input as { localId: string };
                    successorMessages.push(input);
                    return mayWriteToLead ? { status: 'accepted', localId }
                        : { status: 'rejected', code: 'session_input_unauthorized' };
                },
            });
            homes.answer(serverId, '/v1/machines', { body: [machine] });
            return createFrontDoorActionExecute()(INTERNAL_TASK_EDIT_ACTION_ID_V1, {
                ownerAccountId: accountId, taskId: 'job-0', expectedVersion: 1, expectedLeadSessionId: leadId,
                fields: { assignee: { kind: 'session', sessionId: successorId } },
            }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId });
        },
        savedHold: () => {
            const row = rows.get('todo.job-0');
            if (!row?.value) throw new Error('Expected the saved Task');
            return (JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')) as { v: { hold?: unknown } }).v.hold;
        },
        pending: () => homes.requestsFor(pendingPath).filter(({ method }) => method === 'POST').map(({ input }) => input),
        successorMessages: () => successorMessages,
        notices: () => homes.requestsFor(messagesPath).filter(({ method }) => method === 'POST').map(({ input }) => input),
        reflectAllowed: async () => {
            sources = { ...sources, taskItems: { ...taskItems, items: { ...taskItems.items,
                items: new Map([...taskItems.items.items].map(([key, item]) => [
                    key, item?.task ? { ...item, task: { ...item.task, readiness: { ready: false, reason: 'task_group' } } } : item,
                ])) } } };
            await screen.update(<Work />);
        },
    };
}

function noteDeliveryDiagnostic() {
    return JSON.stringify({
        results: noteResults.mock.calls,
        sessionRequests: homes.requests.filter(({ path }) => /^\/v[12]\/sessions(\/|\?|$)/.test(path))
            .map(({ method, path }) => [method, path]),
    });
}

async function settleNote(count = 1) {
    await act(async () => {
        await vi.waitFor(() => expect(noteResults, noteDeliveryDiagnostic()).toHaveBeenCalledTimes(count));
    });
}

it('sends one ordinary input to the lead for the 18 cleared jobs and keeps the Task refusal visible', async () => {
    const work = await open({ count: 20, refused: 2 });
    await work.allow();
    await settleNote();
    expect(work.writes()).toHaveLength(20);
    expect(work.screen.getTextContent()).toContain(conflict);
    expect(noteActions.mock.calls).toEqual([[{
        sessionId: leadId, localId: expect.any(String), reply: 'none',
        message: 'stayInCharge.allowNotice(names=Job 0, Job 1, and capabilities.where.more(count=16))',
    }]]);
    const [note] = noteActions.mock.calls[0]!;
    expect(work.pending(), noteDeliveryDiagnostic()).toEqual([expect.objectContaining({ localId: note.localId, content: {
        t: 'plain', v: expect.objectContaining({ role: 'user', content: { type: 'text', text: note.message } }),
    } })]);
    expect(work.notices()).toEqual([]);
});

it('keeps the Task allowed on a chat refusal and retries only the same addressed input', async () => {
    const work = await open({ failNotice: true, handover: true });
    expect(await work.handOver()).toMatchObject({ ok: true, result: { status: 'applied', todo: { savedLeadSessionId: successorId } } });
    await work.allow();
    await settleNote();
    const [note] = noteActions.mock.calls[0] ?? [];
    expect(note).toMatchObject({ sessionId: successorId });
    expect(work.savedHold()).toBeUndefined();
    expect(work.successorMessages(), noteDeliveryDiagnostic()).toEqual([expect.objectContaining({ localId: note.localId })]);
    await work.reflectAllowed();
    expect(work.screen.getTextContent()).toContain('stayInCharge.allowNoticeFailed');
    expect(work.screen.getTextContent()).toContain('session.pendingMessages.admissionRejected.unauthorized');
    work.permitNotice();
    await work.screen.pressByTestIdAsync(retryId);
    await settleNote(2);
    expect(noteActions.mock.calls).toEqual([[note], [note]]);
    expect(work.successorMessages(), noteDeliveryDiagnostic()).toEqual([expect.objectContaining({ localId: note.localId }), expect.objectContaining({ localId: note.localId })]);
    expect(work.pending()).toEqual([]);
    expect(work.writes()).toHaveLength(1);
    expect(work.screen.findByTestId(retryId)).toBeNull();
});

it.each(['gone', 'none'] as const)('leaves the Task allowed without a notice or error when the lead is %s', async leadState => {
    const work = await open({ leadState });
    await work.allow();
    if (leadState === 'gone') await settleNote();
    expect(work.writes()).toHaveLength(1);
    expect(work.pending()).toEqual([]);
    expect(work.notices()).toEqual([]);
    expect(work.screen.getTextContent(), noteDeliveryDiagnostic()).not.toContain('stayInCharge.allowNoticeFailed');
    expect(work.screen.findByTestId(retryId)).toBeNull();
});

it('writes one paused event naming the two applied Tasks when the third is refused', async () => {
    const work = await open({ count: 3, refused: 1, pause: true });
    await work.pause();
    expect(work.writes()).toHaveLength(3);
    expect(work.screen.getTextContent()).toContain(conflict);
    expect(work.notices()).toEqual([expect.objectContaining({ messageRole: 'event', content: { t: 'plain', v: expect.objectContaining({
        content: expect.objectContaining({ data: expect.objectContaining({ sessionWorkEventV1: {
            v: 1, accountId, kind: 'paused', helpers: [{ name: 'Job 0' }, { name: 'Job 1' }],
        } }) }),
    }) } })]);
    expect(noteActions).not.toHaveBeenCalled();
});

it('does not announce an allow when the Home had already cleared the hold', async () => {
    const work = await open({ alreadyFree: true });
    await work.allow();
    expect(work.writes()).toHaveLength(1);
    expect(work.notices()).toEqual([]);
    expect(noteActions).not.toHaveBeenCalled();
    expect(work.screen.getTextContent()).not.toContain(conflict);
});

it('does not publish a notice or refusal after the Account changes during the edits', async () => {
    let finish!: () => void;
    const taskResponse = new Promise<void>(resolve => { finish = resolve; });
    const work = await open({ count: 2, refused: 1, taskResponse });
    await work.allow();
    try {
        await vi.waitFor(() => expect(work.writes()).toHaveLength(2));
        await act(async () => { storage.setState({ profileScope: { ...work.scope, accountId: 'somebody-else' } }); });
    } finally {
        await act(async () => { finish(); });
    }
    expect(work.notices()).toEqual([]);
    expect(noteActions).not.toHaveBeenCalled();
    expect(work.screen.getTextContent()).not.toContain(conflict);
    expect(work.screen.findByTestId(retryId)).toBeNull();
});

it('tells the saved lead once after allowing work from the previous lead’s page', async () => {
    const work = await open({ handover: true });
    expect(await work.handOver()).toMatchObject({ ok: true, result: { status: 'applied', todo: { savedLeadSessionId: successorId } } });
    expect(work.savedHold()).toBeDefined();

    await work.allow();
    await settleNote();
    expect(work.savedHold()).toBeUndefined();
    expect(noteActions.mock.calls, noteDeliveryDiagnostic()).toEqual([[expect.objectContaining({ sessionId: successorId })]]);
    expect(work.successorMessages(), noteDeliveryDiagnostic()).toEqual([expect.objectContaining({ sessionId: successorId, message: 'stayInCharge.allowNotice(names=Job 0)' })]);
    expect(work.pending()).toEqual([]);
});
