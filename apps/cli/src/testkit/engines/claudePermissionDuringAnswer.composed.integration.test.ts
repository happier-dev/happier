import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse, SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol';
import { projectRequesterAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc/socket';

import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createDeferred } from '@/testkit/async/deferred';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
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

function holdOwnerMetadataPatch(matches: (ciphertext: string) => boolean = () => true) {
    const patch = vi.mocked(axios.patch).getMockImplementation();
    if (!patch) throw new Error('Expected the Home PATCH boundary');
    const arrived = createDeferred<number>();
    const release = createDeferred<void>();
    let held = false;
    const responses: { status: number; code: unknown }[] = [];
    vi.mocked(axios.patch).mockImplementation(async (url, body, ...args) => {
        const tuple = SessionMetadataOwnerPatchV1Schema.safeParse(body);
        if (held || !tuple.success || !tuple.data.sharedMetadata.ciphertext
            || !matches(tuple.data.sharedMetadata.ciphertext)) {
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

it('refuses a same-turn Claude edit after the Home publishes Read only', () => withClaudeEngine(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Revise the draft', { encrypted: true, enqueueViaAccountHttp: true,
            metadata: { path: engine.cwd, flavor: 'claude', permissionMode: 'yolo', permissionModeUpdatedAt: 1 } });
        const unsubscribe = fixture.subscribeToHomeSessionUpdates();
        try {
            const session = await openSession({ ...engine, nativePendingPresentOwner: true, prepareWorkspaceWritesPolicy: true },
                null, undefined, undefined, fixture, 'yolo');
            try {
                const { vendor } = engine;
                await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
                expect(vendor.readEffectivePermissionMode()).toBe('bypassPermissions');
                await choosePermission(fixture, await readHome(fixture), 'read-only');
                await vi.waitFor(() => expect(session.readMetadata()?.permissionMode).toBe('read-only'));

                let edited = false;
                await vendor.runWithNativePermissionMode(edit, async () => { edited = true; });
                expect(edited).toBe(false);
                expect(vendor.prompts).toHaveLength(1);
                await vendor.finishTurn();
            } finally {
                await session.dispose();
            }
        } finally {
            unsubscribe();
            await fixture.close();
        }
    } finally {
        await home.close();
    }
}), 30_000);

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
                if (!after) throw new Error('Expected the picker to commit its change at Home');
                client.on('metadata-updated', () => announcements.push(client.getMetadataSnapshot()?.permissionMode));
                deliver(fixture, after);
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

it.each([
    { order: 'person-first', target: 'default' },
    { order: 'person-first', target: 'read-only' },
    { order: 'person-first', target: 'yolo' },
    { order: 'host-first', target: 'default' },
    { order: 'host-first', target: 'read-only' },
    { order: 'host-first', target: 'yolo' },
] as const)('announces an own metadata write that meets $order $target', ({ order, target }) => withClaudeEngine(async engine => {
    const initial = target === 'yolo' ? 'default' : 'yolo';
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Revise the draft', { enqueueViaAccountHttp: true, metadata: {
            path: engine.cwd, flavor: 'claude', permissionMode: initial, permissionModeUpdatedAt: 1,
        } });
        try {
            const { client } = fixture;
            const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null,
                undefined, undefined, fixture, initial);
            const hostClient = session.readSessionClient();
            await hostClient.refreshSessionSnapshotFromServerRequired({ reason: 'waitForMetadataUpdate' });
            const announcements: unknown[] = [];
            const hold = holdOwnerMetadataPatch();
            const ownWrite = hostClient.updateMetadataAsCurrentPublisher(metadata => ({
                ...metadata, summary: { text: 'Host write', updatedAt: 2 },
            }));
            try {
                await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
                const version = await hold.arrived;
                const stale = await readHome(fixture);
                expect(stale.metadataVersion).toBe(version);
                hostClient.on('metadata-updated', () => {
                    if (hostClient.getMetadataSnapshot()?.permissionMode === target) announcements.push(target);
                });
                let picked: SessionRow;
                if (order === 'host-first') {
                    hold.release();
                    await ownWrite;
                    picked = await choosePermission(fixture, await readHome(fixture), target);
                    if (hostClient.getMetadataSnapshot()?.permissionMode !== target) {
                        deliver(fixture, picked);
                    }
                } else {
                    picked = await choosePermission(fixture, stale, target);
                    deliver(fixture, picked);
                    expect(hostClient.getMetadataSnapshot()?.permissionMode).toBe(initial);
                    hold.release();
                    await ownWrite;
                    expect(hold.responses).toEqual([{ status: 409, code: 'session_metadata_version_conflict' }]);
                }
                await vi.waitFor(() => expect(hostClient.getMetadataSnapshot()?.permissionMode).toBe(target));
                expect.soft(announcements).toHaveLength(1);
                deliver(fixture, picked);
                deliver(fixture, stale);
                expect(hostClient.getMetadataSnapshot()?.permissionMode).toBe(target);
                expect.soft(announcements).toHaveLength(1);

                let edited = false;
                let settled = false;
                const nextEdit = engine.vendor.runWithNativePermissionMode(edit, async () => { edited = true; })
                    .finally(() => { settled = true; });
                await vi.waitFor(() => expect(edited || settled || session.openAsks > 0).toBe(true));
                const asked = session.openAsks;
                expect.soft(asked).toBe(target === 'default' ? 1 : 0);
                if (asked) {
                    const id = Object.keys(session.pendingAsks)[0]!;
                    await client.rpcHandlerManager.handleRequest({
                        method: `${fixture.sessionId}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
                        params: { id, approved: true }, callerAuthority: 'present_user', authorization: {
                            kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
                            sessionId: fixture.sessionId, actor: { kind: 'accountUser', accountId: fixture.accountId, relationship: 'owner' },
                        },
                    }, undefined, 'authenticated_home_socket');
                }
                await nextEdit;
                expect(edited).toBe(target !== 'read-only');
                await engine.vendor.finishTurn();
            } finally {
                hold.release();
                await ownWrite.catch(() => undefined);
                await session.dispose();
            }
        } finally { await fixture.close(); }
    } finally { await home.close(); }
}), 60_000);


it('announces the show-plan-first helper-start write with a lower Default mode', () => withClaudeEngine(async engine => {
    const target = 'default';
    const home = await createProtectedFirstInputHomeHarness();
    const accountSettings = accountSettingsParse({});
    try {
        const fixture = await home.createSession('Delegate the draft verification', { enqueueImmediately: false,
            enqueueViaAccountHttp: true, metadata: { path: engine.cwd, flavor: 'claude', permissionMode: 'yolo', permissionModeUpdatedAt: 1 } });
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: fixture.accountId })).toString('base64url')}.signature`, encryption: null };
        const daemon = await createSessionDaemonAuthorityFixture({
            sessionId: fixture.sessionId,
            agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettings),
            execute: async operation => {
                expect(operation.actionId).toBe(SESSION_SPAWN_NEW_ACTION_ID_V1);
                return { ok: true, result: { sessionId: randomUUID() } };
            },
        });
        try {
            await fixture.enqueueOwnerInput('Delegate the draft verification', undefined,
                { workStartPreferencesV1: { v: 1, bigWork: 'show_plan_first' } });
            const session = await openSession(engine, null, undefined, undefined, fixture);
            const client = session.readSessionClient();
            const runtime = createHappierMcpServer(client, { accountSettings, credentials });
            const call = (actionId: string, input: unknown) => runtime.executeTool({
                toolName: 'action_execute', args: { actionId, input },
            });
            const announcements: unknown[] = [];
            try {
                await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
                expect(engine.vendor.readEffectivePermissionMode()).toBe('bypassPermissions');
                const hold = holdOwnerMetadataPatch();
                const spawn = call(SESSION_SPAWN_NEW_ACTION_ID_V1, { initialInput: { text: 'Verify the draft' } });
                const version = await hold.arrived;
                const stale = await readHome(fixture);
                expect(stale.metadataVersion).toBe(version);
                const picked = await choosePermission(fixture, stale, target);
                client.on('metadata-updated', () => {
                    if (client.getMetadataSnapshot()?.permissionMode === target) announcements.push(target);
                });
                deliver(fixture, picked);
                hold.release();
                await spawn;
                expect(hold.responses).toEqual([{ status: 409, code: 'session_metadata_version_conflict' }]);
                await vi.waitFor(() => expect(client.getMetadataSnapshot()?.permissionMode).toBe(target));
                expect(client.getMetadataSnapshot()?.sessionModeOverrideV1?.modeId).toBe('plan');
                expect(announcements).toHaveLength(1);

                let edited = false;
                let settled = false;
                const refused = engine.vendor.runWithNativePermissionMode(edit, async () => { edited = true; })
                    .finally(() => { settled = true; });
                await vi.waitFor(() => expect(edited || settled || session.openAsks > 0).toBe(true));
                expect(edited).toBe(false);
                expect(session.openAsks).toBe(0);
                await refused;

                const exit = engine.vendor.readToolApproval('ExitPlanMode', { plan: 'Delegate the draft verification' });
                void exit.catch(() => undefined);
                const requestId = await vi.waitFor(() => {
                    expect(session.openAsks).toBe(1);
                    return Object.keys(session.pendingAsks)[0]!;
                });
                await client.rpcHandlerManager.handleRequest({
                    method: `${fixture.sessionId}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
                    params: { id: requestId, approved: true }, callerAuthority: 'present_user', authorization: {
                        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
                        sessionId: fixture.sessionId, actor: { kind: 'accountUser', accountId: fixture.accountId, relationship: 'owner' },
                    },
                }, undefined, 'authenticated_home_socket');
                await exit;
                await vi.waitFor(() => expect(client.getMetadataSnapshot()?.sessionModeOverrideV1?.modeId).toBe(null));
                edited = false;
                settled = false;
                const next = engine.vendor.runWithNativePermissionMode(edit, async () => { edited = true; })
                    .finally(() => { settled = true; });
                await vi.waitFor(() => expect(edited || settled || session.openAsks > 0).toBe(true));
                expect(edited).toBe(false);
                expect(session.openAsks).toBe(1);
                const nextId = Object.keys(session.pendingAsks)[0]!;
                await client.rpcHandlerManager.handleRequest({
                    method: `${fixture.sessionId}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
                    params: { id: nextId, approved: true }, callerAuthority: 'present_user', authorization: {
                        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND,
                        sessionId: fixture.sessionId, actor: { kind: 'accountUser', accountId: fixture.accountId, relationship: 'owner' },
                    },
                }, undefined, 'authenticated_home_socket');
                await next;
                expect(edited).toBe(true);
                await engine.vendor.finishTurn();
            } finally {
                await runtime.mcp.close();
                await session.dispose();
            }
        } finally {
            await daemon.close();
            await fixture.close();
        }
    } finally { await home.close(); }
}), 60_000);

it.each([
    { order: 'person-first', target: 'read-only' },
    { order: 'host-first', target: 'default' },
] as const)('applies $order $target to asked Codex commands and the next message', ({ order, target }) => withCodexEngine(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Revise the draft', { enqueueViaAccountHttp: true, metadata: {
            path: engine.cwd, flavor: 'codex', permissionMode: 'yolo', permissionModeUpdatedAt: 1,
        } });
        try {
            const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null,
                undefined, undefined, fixture, 'yolo');
            const client = session.readSessionClient();
            const { vendor } = engine;
            try {
                await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
                expect(vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
                    approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' },
                });
                const hold = holdOwnerMetadataPatch();
                const write = client.updateMetadataAsCurrentPublisher(metadata => ({
                    ...metadata, summary: { text: 'Host write', updatedAt: 2 },
                }));
                try {
                    const staleVersion = await hold.arrived;
                    let picked: SessionRow;
                    if (order === 'person-first') {
                        const before = await readHome(fixture);
                        expect(before.metadataVersion).toBe(staleVersion);
                        picked = await choosePermission(fixture, before, target);
                        deliver(fixture, picked);
                        hold.release();
                        await write;
                        expect(hold.responses).toEqual([{ status: 409, code: 'session_metadata_version_conflict' }]);
                    } else {
                        hold.release();
                        await write;
                        picked = await choosePermission(fixture, await readHome(fixture), target);
                        deliver(fixture, picked);
                    }
                    await vi.waitFor(() => expect(client.getMetadataSnapshot()?.permissionMode).toBe(target));
                    const text = 'echo draft > draft.txt';
                    const command = vendor.requestCommandApproval({
                        threadId: '$conversation', turnId: '$turn', itemId: 'draft-command',
                        command: `/bin/bash -lc '${text}'`, cwd: engine.cwd,
                        commandActions: [{ type: 'unknown', command: text }],
                        availableDecisions: ['accept', 'decline', 'cancel'],
                    });
                    let settled = false;
                    void command.finally(() => { settled = true; }).catch(() => undefined);
                    await vi.waitFor(() => expect(settled || session.openAsks > 0).toBe(true));
                    const asked = session.openAsks;
                    if (asked) await session.answer('denied');
                    expect.soft(await command).toBe('decline');
                    expect.soft(asked).toBe(target === 'default' ? 1 : 0);
                    expect(vendor.prompts).toHaveLength(1);
                    await vendor.finishTurn();
                    await vi.waitFor(async () => {
                        expect((await client.readSessionTurnsProjection())?.turns)
                            .toEqual([expect.objectContaining({ status: 'completed' })]);
                    });
                    await fixture.enqueueOwnerInput('Continue revising');
                    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
                    expect(vendor.permissionRequests('turn/start').at(-1)).toMatchObject(target === 'read-only'
                        ? { approvalPolicy: 'never', permissions: ':read-only' }
                        : { approvalPolicy: 'on-request', approvalsReviewer: 'user' });
                    await vendor.finishTurn();
                } finally {
                    hold.release();
                    await write.catch(() => undefined);
                }
            } finally { await session.dispose(); }
        } finally { await fixture.close(); }
    } finally { await home.close(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }), 60_000);

it('does not announce an own metadata write', async () => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('Own metadata write', {
            enqueueImmediately: false, metadata: { permissionMode: 'default', permissionModeUpdatedAt: 1 },
        });
        try {
            const announcements: unknown[] = [];
            await fixture.client.refreshSessionSnapshotFromServerRequired({ reason: 'waitForMetadataUpdate' });
            await new Promise<void>(resolve => setImmediate(resolve));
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
            await fixture.client.refreshSessionSnapshotFromServerRequired({ reason: 'waitForMetadataUpdate' });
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
