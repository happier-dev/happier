import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, EphemeralUpdateSchema, SessionTurnMutationV1Schema } from '@happier-dev/protocol';
import { ExecutionRunGetResponseSchema, ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { CURRENT_PENDING_INPUT_PROTOCOL_VERSION, SESSION_SYNC_PROTOCOL_VERSION_RUNTIME_ACTIVITY } from '@happier-dev/protocol/clientCompatibility/primitives';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import {
    notifyExecutionRunActivityFromUpdate, readRunningExecutionRunRosterSnapshot, subscribeRunningExecutionRunRoster,
} from '../../../../ui/sources/sync/runtime/executionRuns/executionRunActivityBus';

import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createRetainedPendingHome } from '@/agent/runtime/bridges/executionRun/testkit/retainedPendingHome';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecords } from '@/daemon/executionRunRegistry';
import {
    createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub,
    createSessionTurnMutationAppliedSocketAck, resolveApiSessionSocketDefaultAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withTempDir } from '@/testkit/fs/tempDir';
import { withCodexEngine } from './codex';
import { resolveRunEngine } from './host';

const daemon = vi.hoisted(() => ({ snapshot: vi.fn() }));

// The execution snapshot comes from a different process in a hosted Session.
vi.mock('@/agent/runtime/session/process/runnerExecutionRunSnapshot', () => ({
    createRunnerExecutionRunSnapshotResolver: () => daemon.snapshot,
}));
vi.mock('@/daemon/controlHttp', async importOriginal => {
    const actual = await importOriginal<typeof import('@/daemon/controlHttp')>();
    const { EXECUTION_RUN_ADMISSION_PATH } = await import('@/daemon/lifecycle/admissionDrain');
    return { ...actual, daemonPost: async (...args: Parameters<typeof actual.daemonPost>) =>
        args[0] === EXECUTION_RUN_ADMISSION_PATH ? { admitted: true } : actual.daemonPost(...args) };
});
// Keep the vendor client's startup lock out of the signed-in OS user's home.
vi.mock('node:os', async importOriginal => {
    const actual = await importOriginal<typeof import('node:os')>();
    return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: tmpdir() }) };
});

it('relays the latest attached Run state when the link silently drops the terminal update', async () => {
    await withTempDir('happier-run-reconnect-', async directory => {
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        vi.stubEnv('HAPPIER_EXPERIMENTAL_EXECUTION_RUNS', '1');
        reloadConfiguration();
        const accountId = 'owner';
        const machineId = 'machine';
        const sessionId = 'f7a58db6-b6cd-49fc-bcbd-f4346cb5d511';
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
        const features = FeaturesResponseSchema.parse({
            features: { execution: { runs: { enabled: true } } },
            capabilities: {
                serverIdentity: { serverIdentityId: 'srv_fixture_home' },
                session: { pendingInput: { protocolVersion: CURRENT_PENDING_INPUT_PROTOCOL_VERSION },
                    runtimeActivity: { protocolVersion: SESSION_SYNC_PROTOCOL_VERSION_RUNTIME_ACTIVITY },
                    publisherAuthority: { protocolVersion: 1 } },
            },
        });
        const missingPaths = new Set<string>();
        const pending = new Map<string, ReturnType<Parameters<typeof createRetainedPendingHome>[0]['commit']>>();
        const pendingHome = createRetainedPendingHome({
            sessionId, authorAccountId: accountId,
            inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse({
                v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner',
                admittedTarget: { homeId: 'srv_fixture_home', accountId, sessionId, machineId, installationId: 'fixture-installation' },
            }),
            onEnqueued: () => {},
            commit: input => {
                const message = { ...input, id: `pending-${pending.size + 1}`, seq: pending.size + 1, createdAt: 1, updatedAt: 1 };
                pending.set(input.localId, message);
                return message;
            },
        });
        const home = createServer(async (request, response) => {
            response.setHeader('content-type', 'application/json');
            const path = request.url?.split('?')[0];
            if (path === '/v1/features' || path === '/v1/features/authenticated') return response.end(JSON.stringify(features));
            if (path === '/v2/sessions/lookup-by-tags') return response.end('{"sessions":[]}');
            if (path === '/v1/auth/ping') return response.end('{}');
            if (path === '/v2/account/settings') return response.end('{"version":1,"content":{"t":"plain","v":{}}}');
            if (path === '/v1/account/encryption/currentness') {
                return response.end(JSON.stringify(createAccountEncryptionCurrentnessFixture()));
            }
            if (path === '/v1/account/encryption') return response.end('{"mode":"plain","updatedAt":1}');
            if (path === '/v1/account/profile') return response.end(JSON.stringify({ id: accountId }));
            if (path === `/v2/sessions/${sessionId}`) {
                return response.end(JSON.stringify({ session: createSessionRecordFixture({ id: sessionId, share: null,
                    active: true, encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata({ machineId, flavor: 'codex' })),
                }) }));
            }
            const pendingRunId = path?.match(/^\/v2\/sessions\/[^/]+\/execution-runs\/([^/]+)\/pending$/)?.[1];
            if (pendingRunId) {
                if (request.method === 'POST') {
                    const chunks: Buffer[] = [];
                    for await (const chunk of request) chunks.push(Buffer.from(chunk));
                    return response.end(JSON.stringify(pendingHome.enqueue(pendingRunId, JSON.parse(Buffer.concat(chunks).toString()))));
                }
                return response.end(JSON.stringify({
                    recipient: { kind: 'execution_run', runId: pendingRunId }, pending: pendingHome.readRows(pendingRunId),
                }));
            }
            const localId = path?.match(/^\/v2\/sessions\/[^/]+\/messages\/by-local-id\/([^/]+)$/)?.[1];
            if (localId) {
                const message = pending.get(decodeURIComponent(localId));
                if (message) return response.end(JSON.stringify({ message }));
                response.statusCode = 404;
                return response.end('{"error":"Message not found"}');
            }
            if (path) missingPaths.add(path);
            response.statusCode = 404;
            response.end('{"error":"not_found"}');
        });
        await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
        try {
            const address = home.address();
            if (!address || typeof address === 'string') throw new Error('Missing fixture address');
            const serverUrl = `http://127.0.0.1:${address.port}`;
            await withCodexEngine(async engine => {
                const catalog = await resolveRunEngine(engine);
                daemon.snapshot.mockResolvedValue(catalog);
                const sockets: ReturnType<typeof createApiSessionSocketStub>[] = [];
                let link = Promise.resolve();
                let blackHole = false;
                const address = { serverId: 'fixture-home', sessionId };
                const delivered: Array<{ runId: string; status: string }> = [];
                const swallowed: Array<{ runId: string; status: string }> = [];
                const transcript = createSessionTranscriptHomeStub();
                const appTranscript: unknown[] = [];
                const answerTranscript = (event: string, payload: unknown) => {
                    const answer = transcript.answer(event, payload);
                    if (answer !== null) appTranscript.push(payload);
                    return answer;
                };
                const activity = createSessionRuntimeActivityHomeStub({ machineId });
                const client = new ApiSessionClient(credentials.token, createPlainSessionFixture({
                    id: sessionId, metadata: createTestMetadata({ path: engine.cwd, flavor: 'codex', machineId }),
                }), {
                    workingDirectory: engine.cwd,
                    localMachineId: machineId,
                    authenticatedAccountId: accountId,
                    initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
                        sessionId, agentRuntimeApplicability: 'not_applicable',
                    })],
                    metadataAuthority: { kind: 'owner', credentials },
                    machineAdmissionTransport: async request => {
                        if (request.v !== 2 || request.recipient.kind !== 'execution_run') {
                            return { status: 'rejected', code: 'session_input_target_unavailable' };
                        }
                        pendingHome.admit(request.recipient.runId, request);
                        return { status: 'accepted', localId: request.localId };
                    },
                    getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
                    transport: {
                        serverId: 'fixture-home',
                        serverUrl,
                        createSessionSocketTransport: () => {
                            const socket = createApiSessionSocketStub({
                                disconnectReason: 'transport close',
                                emit: (event, [frame]) => {
                                    if (event !== 'execution-run-updated') return;
                                    const { sid, run } = frame as { sid: string; run: unknown };
                                    const update = EphemeralUpdateSchema.parse({ type: event, sessionId: sid, run });
                                    if (update.type !== event) return;
                                    if (blackHole) {
                                        swallowed.push(update.run);
                                    } else {
                                        delivered.push(update.run);
                                        notifyExecutionRunActivityFromUpdate(address.serverId, update);
                                    }
                                },
                                emitWithAck: (event, payload) => event === 'session-turn-mutation'
                                    ? createSessionTurnMutationAppliedSocketAck(SessionTurnMutationV1Schema.parse(payload))
                                    : pendingHome.answer(event, payload) ?? answerTranscript(event, payload)
                                    ?? activity.answer(event, payload) ?? resolveApiSessionSocketDefaultAck(event, payload),
                            });
                            sockets.push(socket);
                            return {
                                socket: socket as never,
                                transport: createSocketTransportAdapter(socket, { prepareConnect: () => link }),
                            };
                        },
                    },
                });
                const permissionHandler = new ProviderEnforcedPermissionHandler(client, { logPrefix: '[Codex Run]' });
                const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
                client.setSessionRuntimeControls({
                    readAppliedChildSelection: () => ({ status: 'applied', backendTarget, modelId: engine.model, connectedServices: null }),
                    readPermissionHandler: () => permissionHandler,
                    resolveAccountSettingsSnapshot: createExecutionRunAccountSettingsSnapshotResolver({
                        machineId: '', serverHttpBaseUrl: serverUrl, readCredentials: async () => credentials,
                        isOwnerCurrent: () => true, onSettings: () => {},
                    }),
                });
                const ask = (method: string, params: Record<string, unknown>, kind: 'session.write' | 'session.read' = 'session.write') =>
                    client.rpcHandlerManager.handleRequest({
                        method: `${sessionId}:${method}`, params, callerAuthority: 'present_user',
                        authorization: { kind, sessionId, authority: 'sessionOwner' },
                    }, undefined, 'authenticated_home_socket');
                const start = async (instructions: string, runClass: 'bounded' | 'long_lived') => {
                    const result = await ask(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
                        intent: 'agent', backendTarget,
                        instructions, modelId: engine.model, permissionMode: 'read_only',
                        runClass, retentionPolicy: 'resumable',
                        ioMode: 'request_response', notifyParentOnCompletion: false,
                        capabilitySelection: { mcp: { v: 1, managedServersEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
                    });
                    const parsed = ExecutionRunStartResponseSchema.safeParse(result);
                    if (!parsed.success) throw new Error(`The Run did not start: ${JSON.stringify(result)}; unanswered fixture routes: ${Array.from(missingPaths).join(', ')}`);
                    return parsed.data.runId;
                };
                const read = async (runId: string) => ExecutionRunGetResponseSchema.parse(
                    await ask(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, 'session.read'),
                ).run;
                const waitForPrompt = (runId: string, text: string) => vi.waitFor(async () => {
                    const state = await read(runId);
                    expect({ prompt: engine.vendor.prompts.at(-1)?.text, error: state.error, status: state.status, missingPaths: [...missingPaths].filter(path => path.includes('pending')) })
                        .toEqual({ prompt: expect.stringContaining(text), error: undefined, status: 'running', missingPaths: [] });
                }, { timeout: 5_000 });
                let unsubscribeRoster: (() => void) | undefined;
                const forwardOneOffList = Promise.withResolvers<void>();
                let holdNextList = false;
                let listInFlight = false;
                const roster = () => readRunningExecutionRunRosterSnapshot(address);
                const runningIds = () => roster().runs.map(run => run.runId).sort();
                try {
                    await vi.waitFor(() => expect(client.getEphemeralStreamConnectionEpoch()).toBe(1), { timeout: 15_000 });

                    const online = await start('Answer while connected', 'bounded');
                    await waitForPrompt(online, 'Answer while connected');
                    unsubscribeRoster = subscribeRunningExecutionRunRoster(address, () => {}, async () => {
                        if (blackHole) return null;
                        listInFlight = true;
                        try {
                            if (holdNextList) {
                                holdNextList = false;
                                await forwardOneOffList.promise;
                            }
                            const result = await ask(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, 'session.read');
                            return ExecutionRunListResponseSchema.parse(result).runs;
                        } finally {
                            listInFlight = false;
                        }
                    }, () => true);
                    await vi.waitFor(() => expect(roster()).toMatchObject({
                        loading: false, failed: false,
                        runs: [expect.objectContaining({ runId: online, status: 'running' })],
                    }), { timeout: 5_000 });
                    await engine.vendor.say('Online answer');
                    await engine.vendor.finishTurn();
                    await vi.waitFor(async () => expect({
                        status: (await read(online)).status,
                        connected: sockets.at(-1)?.connected,
                        ackEvents: [...new Set(sockets.flatMap(socket => socket.emitWithAck.mock.calls.map(([event]) => event)))],
                        missingPaths: [...missingPaths],
                        frame: delivered.at(-1),
                    }).toMatchObject({ status: 'succeeded', connected: true, frame: { runId: online, status: 'succeeded' } }), { timeout: 5_000 });

                    sockets.at(-1)!.io.emit('ping');
                    sockets.at(-1)!.io.emit('ping');

                    const kept = await start('Keep this conversation', 'long_lived');
                    await waitForPrompt(kept, 'Keep this conversation');
                    await engine.vendor.say('First kept answer');
                    await engine.vendor.finishTurn();
                    await vi.waitFor(async () => expect((await read(kept)).inputTurns?.last?.state).toBe('completed'), { timeout: 5_000 });
                    expect((await read(kept)).status).toBe('running');

                    const ongoing = await start('Keep running after reconnect', 'long_lived');
                    await waitForPrompt(ongoing, 'Keep running after reconnect');

                    const runningAfterList = [kept, ongoing].sort();
                    await vi.waitFor(() => {
                        expect(runningIds()).toEqual(runningAfterList);
                        expect(listInFlight).toBe(false);
                    }, { timeout: 5_000 });

                    // Admit the refresh from the one-off Run's first frame before the break.
                    // Hold it at the transport boundary until the host has recorded that Run's end.
                    holdNextList = true;
                    const oneOff = await start('Answer while disconnected', 'bounded');
                    await waitForPrompt(oneOff, 'Answer while disconnected');
                    const activeBeforeDisconnect = [oneOff, kept, ongoing].sort();
                    await vi.waitFor(() => {
                        expect(delivered.at(-1)).toMatchObject({ runId: oneOff, status: 'running' });
                        expect(runningIds()).toEqual(activeBeforeDisconnect);
                        expect({ holdNextList, listInFlight }).toEqual({ holdNextList: false, listInFlight: true });
                    }, { timeout: 5_000 });

                    const restored = Promise.withResolvers<void>();
                    link = restored.promise;
                    blackHole = true;
                    const sentBeforeBreak = delivered.length;
                    try {
                        await engine.vendor.say('Offline answer');
                        await engine.vendor.finishTurn();
                        await vi.waitFor(async () => expect((await readRetainedExecutionRunRecords()).find(record => record.state.runId === oneOff)?.state.latestToolResult).toBe('Offline answer'), { timeout: 5_000 });
                        expect(await ask(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: oneOff })).toMatchObject({ ok: true, status: 'succeeded' });
                        expect(runningIds()).toEqual(activeBeforeDisconnect);

                        forwardOneOffList.resolve();
                        await vi.waitFor(() => expect(roster().finishedRuns)
                            .toContainEqual(expect.objectContaining({ runId: oneOff, status: 'succeeded' })), { timeout: 5_000 });

                        expect(await ask(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: kept })).toMatchObject({ ok: true, status: 'cancelled' });
                        const failed = await start('Fail while the socket still looks connected', 'bounded');
                        await waitForPrompt(failed, 'Fail while the socket still looks connected');
                        engine.vendor.failTurn('Vendor stopped the turn');
                        await vi.waitFor(async () => expect((await read(failed)).status).toBe('failed'), { timeout: 5_000 });
                        expect(sockets.at(-1)?.connected).toBe(true);
                        // Each end was sent into the dead link before the reconnect repeats it.
                        await vi.waitFor(() => expect(swallowed).toEqual(expect.arrayContaining([
                            expect.objectContaining({ runId: oneOff, status: 'succeeded' }),
                            expect.objectContaining({ runId: kept, status: 'cancelled' }),
                            expect.objectContaining({ runId: failed, status: 'failed' }),
                        ])), { timeout: 5_000 });
                        expect(delivered).toHaveLength(sentBeforeBreak);
                        // Only the admitted List carried a terminal state across the break.
                        expect(runningIds()).toEqual(runningAfterList);
                        sockets.at(-1)!.disconnect();
                    } finally {
                        blackHole = false;
                        restored.resolve();
                    }
                    await vi.waitFor(() => {
                        expect(client.getEphemeralStreamConnectionEpoch()).toBe(2);
                        // Replaying the previously unseen failed Run can trigger an asynchronous List.
                        expect(listInFlight).toBe(false);
                        expect(runningIds()).toEqual([ongoing]);
                        expect(roster().finishedRuns.map(run => run.status).sort()).toEqual(['cancelled', 'failed', 'succeeded', 'succeeded']);
                    }, { timeout: 10_000 });
                    const replayed = delivered.slice(sentBeforeBreak);
                    expect(replayed).toHaveLength(4);
                    expect(replayed).toEqual(expect.arrayContaining([
                        expect.objectContaining({ runId: oneOff, status: 'succeeded' }),
                        expect.objectContaining({ runId: kept, status: 'cancelled' }),
                        expect.objectContaining({ status: 'failed' }),
                        expect.objectContaining({ runId: ongoing, status: 'running' }),
                    ]));
                    const secondRestore = Promise.withResolvers<void>();
                    link = secondRestore.promise;
                    blackHole = true;
                    try {
                        expect(await ask(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: ongoing })).toMatchObject({ ok: true, status: 'cancelled' });
                        expect(swallowed.at(-1)).toMatchObject({ runId: ongoing, status: 'cancelled' });
                        sockets.at(-1)!.disconnect();
                    } finally {
                        blackHole = false;
                        secondRestore.resolve();
                    }
                    const afterFirstReplay = delivered.length;
                    await vi.waitFor(() => expect(client.getEphemeralStreamConnectionEpoch()).toBe(3), { timeout: 10_000 });
                    expect(delivered.slice(afterFirstReplay).filter(run => run.runId === ongoing))
                        .toEqual([expect.objectContaining({ status: 'cancelled' })]);
                    expect(roster().runs).toEqual([]);

                    sockets.at(-1)!.io.emit('ping');
                    sockets.at(-1)!.io.emit('ping');
                    const afterConfirmation = delivered.length;
                    sockets.at(-1)!.disconnect();
                    await vi.waitFor(() => expect(client.getEphemeralStreamConnectionEpoch()).toBe(4), { timeout: 10_000 });
                    expect(delivered).toHaveLength(afterConfirmation);
                    expect(JSON.stringify(delivered)).not.toContain('Offline answer');
                    await vi.waitFor(() => expect(JSON.stringify(appTranscript)).toContain('Offline answer'), { timeout: 5_000 });
                } finally {
                    unsubscribeRoster?.();
                    forwardOneOffList.resolve();
                    await client.close();
                }
            });
        } finally {
            await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
            daemon.snapshot.mockReset();
            vi.unstubAllEnvs();
            reloadConfiguration();
        }
    });
}, 30_000);
