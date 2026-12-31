import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc/socket';

import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createDeferred } from '@/testkit/async/deferred';
import { withClaudeEngine } from './claude';
import { openSession } from './host';
import type { RegisteredSessionStateFieldMutationV1 } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';

const question = 'Where should the draft go?';
const edit = { name: 'Edit', input: { file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised' } };

type HomeSession = Awaited<ReturnType<Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>['createSession']>>;
type SessionRow = NonNullable<Awaited<ReturnType<typeof fetchSessionByIdCompat>>>;

async function readHome({ token, sessionId }: HomeSession): Promise<SessionRow> {
    const row = await fetchSessionByIdCompat({ token, sessionId, reason: 'waitForMetadataUpdate' });
    if (!row) throw new Error('Expected the Home Session');
    return row;
}

async function choosePermission(fixture: HomeSession, before: SessionRow, mode: 'yolo' | 'default' | 'read-only') {
    const { token, credentials, sessionId } = fixture;
    const picked = await updateSessionMetadataWithRetry({
        token, credentials, sessionId, rawSession: before,
        updater: metadata => ({ ...metadata, permissionMode: mode,
            permissionModeUpdatedAt: Math.max(Date.now(), (metadata.permissionModeUpdatedAt ?? 0) + 1) }),
    });
    const row = await readHome(fixture);
    expect(row.metadataVersion).toBe(picked.version);
    return row;
}

function deliver(fixture: HomeSession, row: SessionRow) {
    fixture.deliverSessionUpdate({
        id: randomUUID(), seq: row.seq ?? 0, createdAt: Date.now(), body: {
            t: 'update-session', id: fixture.sessionId, metadataLayoutVersion: 1,
            metadata: { value: row.metadata, version: row.metadataVersion },
        },
    });
}

function holdAgentStateWrite(matches: (ciphertext: string) => boolean) {
    const patch = vi.mocked(axios.patch).getMockImplementation();
    if (!patch) throw new Error('Expected the Home PATCH boundary');
    const arrived = createDeferred<number>();
    const release = createDeferred<void>();
    let held = false;
    const responses: { status: number; code: unknown }[] = [];
    vi.mocked(axios.patch).mockImplementation(async (url, body, ...args) => {
        const tuple = SessionMetadataOwnerPatchV1Schema.safeParse(body);
        if (held || !tuple.success || !tuple.data.agentState.ciphertext || !matches(tuple.data.agentState.ciphertext)) {
            return patch(url, body, ...args);
        }
        held = true;
        arrived.resolve(tuple.data.sharedMetadata.expectedVersion);
        await release.promise;
        const response = await patch(url, body, ...args);
        responses.push({ status: response.status, code: response.data.code });
        return response;
    });
    return { arrived: arrived.promise, release: () => release.resolve(), responses };
}


it.each([
    { answer: 'Start', mode: 'default' },
    { answer: 'question', mode: 'default' },
    { answer: 'question', mode: 'read-only' },
] as const)('applies $mode to the next Claude edit while saving $answer', ({ answer, mode }) => withClaudeEngine(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Revise the draft', { enqueueViaAccountHttp: true,
            metadata: { path: engine.cwd, flavor: 'claude', permissionMode: 'yolo', permissionModeUpdatedAt: 1,
                ...(answer === 'Start' ? { sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 1 } } : {}) } });
        try {
            const { client } = fixture;
            const session = await openSession({ ...engine, nativePendingPresentOwner: true,
                ...(answer === 'Start' ? { acpSessionModeId: 'plan' } : {}),
            }, null, undefined, undefined, fixture, 'yolo');
            const releaseWrite = createDeferred<void>();
            const { vendor } = engine;
            const announcements: (string | undefined)[] = [];
            try {
                await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
                expect(vendor.readEffectivePermissionMode()).toBe(answer === 'Start' ? 'plan' : 'bypassPermissions');
                const reply = answer === 'Start'
                    ? vendor.readToolApproval('ExitPlanMode', { plan: 'Revise the draft' })
                    : vendor.askQuestions([{ header: 'Target', question, multiSelect: false, options: [
                        { label: 'Preview', description: 'For review' }, { label: 'Final', description: 'For publication' },
                    ] }]);
                void reply.catch(() => undefined);
                const requestId = await vi.waitFor(() => {
                    expect(session.openAsks).toBe(1);
                    return Object.keys(session.pendingAsks)[0]!;
                });

                const patch = vi.mocked(axios.patch).getMockImplementation();
                if (!patch) throw new Error('Expected the Home PATCH boundary');
                let staleWriteVersion: number | undefined;
                const conflicts: { status: number; code: unknown }[] = [];
                vi.mocked(axios.patch).mockImplementation(async (url, body, ...args) => {
                    const tuple = SessionMetadataOwnerPatchV1Schema.safeParse(body);
                    if (staleWriteVersion !== undefined || !tuple.success || !tuple.data.agentState.ciphertext
                        || !JSON.parse(tuple.data.agentState.ciphertext).completedRequests?.[requestId]) {
                        return patch(url, body, ...args);
                    }
                    staleWriteVersion = tuple.data.sharedMetadata.expectedVersion;
                    await releaseWrite.promise;
                    const response = await patch(url, body, ...args);
                    conflicts.push({ status: response.status, code: response.data.code });
                    return response;
                });

                const planChoices = session.pendingAsks[requestId]?.nativeChoices;
                if (answer === 'Start') expect(planChoices?.choices.map(choice => choice.id)).toContain('allow');
                const answerRequest = (method: string, params: unknown) => client.rpcHandlerManager.handleRequest({
                    method: `${fixture.sessionId}:${method}`,
                    params,
                    callerAuthority: 'present_user',
                    authorization: {
                        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
                        sessionId: fixture.sessionId,
                        actor: { kind: 'accountUser', accountId: fixture.accountId, relationship: 'owner' },
                    },
                }, undefined, 'authenticated_home_socket');
                const respond = answer === 'Start'
                    ? answerRequest(RPC_METHODS.SESSION_PERMISSION_RESPOND,
                        { id: requestId, nativeChoice: { requirementId: planChoices!.requirementId, choiceId: 'allow' } })
                    : answerRequest(RPC_METHODS.SESSION_USER_ACTION_ANSWER,
                        { id: requestId, approved: true, answers: { [question]: ['Preview'] } });
                void respond.catch(() => undefined);
                await Promise.race([
                    vi.waitFor(() => expect(staleWriteVersion).toBeDefined()),
                    respond.then(result => { throw new Error(`The answer returned before its Home write was held: ${JSON.stringify(result)}`); }),
                ]);

                const readHome = () => fetchSessionByIdCompat({ token: fixture.token, sessionId: fixture.sessionId, reason: 'waitForMetadataUpdate' });
                const before = await readHome();
                if (!before) throw new Error('Expected the Home Session');
                expect(before.metadataVersion).toBe(staleWriteVersion);
                const picker = await updateSessionMetadataWithRetry({
                    token: fixture.token, credentials: fixture.credentials, sessionId: fixture.sessionId, rawSession: before,
                    updater: metadata => ({ ...metadata, permissionMode: mode, permissionModeUpdatedAt: Date.now() }),
                });
                const after = await readHome();
                expect(after?.metadataVersion).toBe(picker.version);
                expect(picker.version).toBeGreaterThan(staleWriteVersion!);
                const deliver = (row: NonNullable<typeof before>) => fixture.deliverSessionUpdate({
                    id: randomUUID(), seq: row.seq ?? 0, createdAt: Date.now(), body: {
                        t: 'update-session', id: fixture.sessionId, metadataLayoutVersion: 1,
                        metadata: { value: row.metadata, version: row.metadataVersion },
                    },
                });
                if (!after) throw new Error('Expected the picker to commit its change at Home');
                client.on('metadata-updated', () => announcements.push(client.getMetadataSnapshot()?.permissionMode));
                deliver(after);
                expect(client.getMetadataSnapshot()?.permissionMode).toBe('yolo');
                expect(announcements).toEqual([]);

                releaseWrite.resolve();
                expect(await respond).toBeUndefined();
                await reply;
                expect(conflicts).toEqual([{ status: 409, code: 'session_metadata_version_conflict' }]);
                expect(client.getMetadataSnapshot()?.permissionMode).toBe(mode);
                expect(vendor.prompts).toHaveLength(1);

                let settled = false;
                let edited = false;
                const nextEdit = vendor.runWithNativePermissionMode(edit, async () => { edited = true; })
                    .finally(() => { settled = true; });
                void nextEdit.catch(() => undefined);
                await vi.waitFor(() => expect(settled || session.openAsks > 0).toBe(true));
                expect.soft(edited).toBe(false);
                expect.soft(session.openAsks).toBe(mode === 'default' ? 1 : 0);
                if (session.openAsks) {
                    const id = Object.keys(session.pendingAsks)[0]!;
                    expect(await answerRequest(RPC_METHODS.SESSION_PERMISSION_RESPOND, { id, approved: true })).toBeUndefined();
                }
                await nextEdit;
                expect.soft(edited).toBe(mode === 'default');
                expect.soft(announcements).toContain(mode);
                expect(vendor.prompts).toHaveLength(1);
                await vendor.finishTurn();
            } finally {
                releaseWrite.resolve();
                await session.dispose();
            }
        } finally {
            await fixture.close();
        }
    } finally {
        await home.close();
    }
}), 60_000);

it('announces current picker changes once through conflict and normal push, and ignores an older Full access push', async () => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Revise the draft', {
            enqueueImmediately: false, metadata: { permissionMode: 'default', permissionModeUpdatedAt: 1 },
        });
        try {
            const { client } = fixture;
            const refresh = () => client.refreshSessionSnapshotFromServerBestEffort({ reason: 'waitForMetadataUpdate' });
            await refresh();
            await client.updateAgentState(state => ({ ...state, controlledByUser: true }));
            const announcements: (string | undefined)[] = [];
            client.on('metadata-updated', () => announcements.push(client.getMetadataSnapshot()?.permissionMode));

            const metadata = client.getMetadataSnapshot();
            const before = await readHome(fixture);
            await client.updateAgentState(state => ({ ...state, controlledByUser: false }));
            const after = await readHome(fixture);
            expect(after.agentStateVersion).toBeGreaterThan(before.agentStateVersion!);
            expect(client.getMetadataSnapshot()).toEqual(metadata);
            expect(announcements).toEqual([]);

            const hold = holdAgentStateWrite(() => true);
            const write = client.updateAgentState(state => ({ ...state, controlledByUser: true }));
            try {
                expect(await Promise.race([
                    hold.arrived,
                    write.then(() => { throw new Error('The Agent-state write returned before it was held'); }),
                ])).toBe(after.metadataVersion);
                const picked = await choosePermission(fixture, after, 'yolo');
                deliver(fixture, picked);
                expect(announcements).toEqual([]);
                hold.release();
                await write;
                expect(hold.responses).toEqual([{ status: 409, code: 'session_metadata_version_conflict' }]);
                expect(announcements).toEqual(['yolo']);
                deliver(fixture, picked);
                await refresh();
                expect(announcements).toEqual(['yolo']);
            } finally {
                hold.release();
                await write.catch(() => undefined);
            }

            const raised = await readHome(fixture);

            const lowered = await choosePermission(fixture, raised, 'default');
            deliver(fixture, lowered);
            await vi.waitFor(() => expect(client.getMetadataSnapshot()?.permissionMode).toBe('default'));
            deliver(fixture, raised);
            expect(client.getMetadataSnapshot()?.permissionMode).toBe('default');
            await refresh();
            expect(client.getMetadataSnapshot()?.permissionMode).toBe('default');
            expect(announcements).toEqual(['yolo', 'default']);
        } finally {
            await fixture.close();
        }
    } finally {
        await home.close();
    }
}, 60_000);


it('does not announce an own metadata write', async () => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Own metadata write', {
            enqueueImmediately: false, metadata: { permissionMode: 'default', permissionModeUpdatedAt: 1 },
        });
        try {
            const announcements: unknown[] = [];
            fixture.client.on('metadata-updated', () => announcements.push(fixture.client.getMetadataSnapshot()));
            await fixture.client.updateMetadata(metadata => ({ ...metadata, permissionMode: 'yolo', permissionModeUpdatedAt: 2 }));
            expect(fixture.client.getMetadataSnapshot()?.permissionMode).toBe('yolo');
            expect(announcements).toEqual([]);
        } finally {
            await fixture.close();
        }
    } finally {
        await home.close();
    }
}, 60_000);

it('announces one outbox owner change', async () => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Outbox metadata write', { enqueueImmediately: false, enqueueViaAccountHttp: true });
        try {
            let announcements = 0;
            fixture.client.on('metadata-updated', () => { announcements += 1; });
            const mutation = {
                v: 1,
                sessionId: fixture.sessionId,
                mutationId: 'mode-announce-outbox-work-state',
                fieldId: 'runtime.workState',
                deliveryClass: 'durable_required',
                op: { kind: 'set', value: { v: 1, backendId: 'codex-app-server', updatedAt: 200, items: [] } },
                source: 'runtime',
                observedAt: 200,
            } satisfies RegisteredSessionStateFieldMutationV1;
            await fixture.client.enqueueRegisteredSessionStateFieldMutation(mutation);
            await vi.waitFor(() => expect(announcements).toBe(1));
        } finally {
            await fixture.close();
        }
    } finally {
        await home.close();
    }
}, 60_000);
