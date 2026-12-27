import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import type { MachineAdminAccessObservationV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2,
    ActionOperationGetV1ResponseSchema, type ActionOperationRevisionEphemeralV1 } from '@happier-dev/protocol/actions/operations/v1';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { inspect } from 'node:util';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { authorizeMachineRpcRequest } from '../../../../../cli/src/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '../../../../../cli/src/api/rpc/RpcHandlerManager';
import { createActionOperationSnapshotPublisher, emitActionOperationSnapshotV1 } from '../../../../../cli/src/api/machine/actionOperationSnapshotPublisher';
import { createHostActionOperationRuntime, registerActionOperationRpcHandlers } from '../../../../../cli/src/daemon/actionOperations';
import { registerDaemonMachineAdminAccessRpcHandlers } from '../../../../../cli/src/rpc/handlers/daemonMachineAdminAccess';
import { createMachineAdminAccessObserver } from '../../../../../cli/src/machines/adminAccess/observeMachineAdminAccess';
import { runElevatedAdminAccessTransition } from '../../../../../cli/src/machines/adminAccess/runElevatedEffect';
import { registerSocketRpcHandlers } from '../../../../../server/sources/app/api/socket/rpc/registerSocketRpcHandlers';
import { evaluateAccountStoredContentSocketCompatibility } from '../../../../../server/sources/app/clientCompatibility/accountStoredContentCompatibility';
import { createFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from '../../../../../server/sources/app/api/testkit/socketHarness';
import { eventRouter } from '../../../../../server/sources/app/events/eventRouter';
import { logger } from '../../../../../cli/src/ui/logger';

const database = vi.hoisted(() => ({ readMachine: vi.fn() }));
vi.mock('../../../../../server/sources/storage/db', async () => {
    const { inTxPostgresControlStatementMock } = await import('../../../../../server/sources/app/api/testkit/dbMocks');
    const { prismaRuntime } = await import('../../../../../server/sources/storage/prisma');
    const databaseBoundary = {
        ...inTxPostgresControlStatementMock,
        machine: { findFirst: database.readMachine, findUnique: database.readMachine, findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
            const rows = await Promise.all(where.id.in.map(id => database.readMachine({ where: { id } })));
            return rows.filter(Boolean);
        } },
        account: { findUnique: async () => ({ status: 'active', tokenEpoch: 1, encryptionMode: 'plain' }) },
        $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
            if (/^SELECT "id" FROM "Account" WHERE "id" = \$1 FOR KEY SHARE/u.test(sql)) return [{ id: args[0] }];
            if (!sql.includes('LEFT JOIN audience r ON')) throw new Error('Unexpected raw fixture query');
            const machine = await database.readMachine({ where: { id: args[0] } });
            return machine?.grants.map((grant: { accountId: string; accessLevel: string; account: { status: string } }) => ({
                machineId: machine.id, custodianAccountId: machine.accountId, id: grant.accountId, status: grant.account.status,
                source: 'account', accessLevel: grant.accessLevel, inherited: 0, membershipStatus: null,
                teamArchivedAt: null, groupArchivedAt: null,
            })) ?? [];
        },
        managedMachine: { findUnique: async () => null, findMany: async () => [] },
    };
    return {
        db: { ...databaseBoundary, $transaction: async (run: (tx: typeof databaseBoundary) => Promise<unknown>) => run(databaseBoundary) },
        getDbProviderFromEnv: () => 'postgres',
        getActivePrismaRuntime: () => prismaRuntime,
    };
});
vi.mock('../../../../../cli/src/api/client/credentialAxios', () => ({
    default: { get: async () => ({ status: 200, data: { mode: 'plain', updatedAt: 1 } }) },
}));

import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});

installMachinesSettingsCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        renderCustomModals: true,
    }).module,
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
beforeEach(() => vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres'));
afterEach(() => vi.unstubAllEnvs());

it.each(['owner answers withdrawal', 'colleague cancels withdrawal', 'owner checks saved Ask'] as const)('presents the sudo question only to its requester when the %s', async decision => {
    const machineId = 'admin-access-ask';
    const installationId = 'admin-access-installation';
    const accountId = 'admin-access-ask-owner';
    const colleagueId = 'admin-access-colleague';
    const checking = decision === 'owner checks saved Ask';
    const shared = decision === 'colleague cancels withdrawal';
    const answers = !shared;
    const requesterId = shared ? colleagueId : accountId;
    const otherAccountId = shared ? accountId : colleagueId;
    const serverUrl = 'https://admin-access-ask.test';
    const homeId = 'srv_admin_access_ask';
    const saved = { version: 1, mode: 'ask', administratorUsername: 'ops.admin' } as const;
    const policy = checking ? saved : { version: 1, mode: 'none' } as const;
    const observation = { version: 1, observedAt: 1, daemonUid: 998, daemonUsername: 'happier',
        daemonPrimaryGroup: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], groupMembership: { state: 'current' },
        passwordlessSudoToRoot: 'denied', managedDropIn: 'valid',
        tailscaledOperator: { authorization: 'unknown' } } satisfies MachineAdminAccessObservationV1;
    const home = await homes.addHome({ name: 'Ask', serverUrl, accountId: requesterId, serverIdentityId: homeId, currentAccount: true });
    homes.answer(home, 'POST /v1/machines/read-batch', { body: { results: [{ machineId, status: 'found',
        machine: createPlainMachineRowFixture({ id: machineId, accountId: requesterId }) }] } });
    homes.answer(home, '/v2/account/settings', { body: { content: { t: 'plain', v: {
        actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'action.operations.cancel': ['ui'] } },
    } }, version: 1 } });
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), encryption: null };
    const connection = await restoreServerAccountForTest({ serverUrl, accountId: requesterId, request: homes.request,
        credentials: { token: createAccountTokenForTests(requesterId, { currentAccount: true }) } });
    const { serverId } = connection;
    const { Modal, ModalProvider } = await import('@/modal');
    const { MachineAdminPowerSection } = await import('./MachineAdminPowerSection');
    const { actionOperationPresentationCoordinator } = await import('@/components/inbox/actionOperations/actionOperationPresentationRuntime');
    const { createActionOperationPresentationCoordinator } = await import('@/components/inbox/actionOperations/actionOperationPresentationCoordinator');
    await import('@/components/inbox/actionOperations/ActionOperationDetailModal');
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { consumeActionOperationSnapshotPush } = await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
    const { readActionOperationSudoPrompt } = await import('@/sync/domains/actionOperations/actionOperationSelectors');
    const show = vi.mocked(Modal.show);
    show.mockClear();
    let metadata = { ...createMachineFixture().metadata!, adminAccess: saved } as Record<string, unknown>;
    let metadataVersion = 1;
    const port: MachineMetadataFieldPortV1 = {
        read: async () => ({ status: 'ready', metadata, metadataVersion }),
        compareAndSwap: async input => {
            if (input.expectedMetadataVersion !== metadataVersion) return { status: 'conflict', metadata, metadataVersion };
            metadata = input.metadata;
            return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
        },
    };
    database.readMachine.mockImplementation(async ({ where }) => where.id !== machineId ? null : ({
        id: machineId, accountId, installationId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
        metadata: encodePlainMachineStoredContent(metadata), metadataVersion, daemonState: null, daemonStateVersion: 0,
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        account: { id: accountId, status: 'active', encryptionMode: 'plain' },
        grants: [{ id: 'colleague-grant', principalKind: 'account', accountId: colleagueId, accessLevel: 'admin',
            accessClass: 'full', accountSelfRestricted: false, memberRestrictions: [], teamId: null, teamGroupId: null,
            team: null, teamGroup: null, account: { id: colleagueId, status: 'active' } }],
    }));
    const rooms = new Map<string, Set<ReturnType<typeof createFakeSocket>>>();
    const io = createSocketRoomDiscoveryHarness(async room => [...(rooms.get(room) ?? [])]);
    io.to = ((room: string) => ({ emit: (event: string, raw: unknown) => {
        for (const socket of rooms.get(room) ?? []) socket.emit(event, raw);
    } })) as typeof io.to;
    const handshake = evaluateAccountStoredContentSocketCompatibility({
        accountStoredContentCompatibility: { v: 1, protocolVersion: 2 },
    }).evaluation;
    const connect = (userId: string, id: string, data: Record<string, unknown>, overrides?: Parameters<typeof createFakeSocket>[0]) => {
        const socket = createFakeSocket({ id, data: { userId, authTokenKind: 'account', tokenEpoch: 1, authAuthority: 'present_user',
            authTokenAuthenticationEvidence: [], accountStoredContentCompatibility: handshake, ...data }, ...overrides });
        const join = async (room: string) => {
            const members = rooms.get(room) ?? new Set();
            members.add(socket);
            rooms.set(room, members);
        };
        void join(id);
        Object.assign(socket, { join, leave: async (room: string) => { rooms.get(room)?.delete(socket); } });
        registerSocketRpcHandlers({ io, userId, socket: socket as unknown as Parameters<typeof registerSocketRpcHandlers>[0]['socket'] });
        return socket;
    };
    const caller = connect(accountId, 'ask-app', { clientType: 'user-scoped' });
    const colleague = connect(colleagueId, 'ask-colleague-app', { clientType: 'user-scoped' });
    const requester = shared ? colleague : caller;
    const otherAppSocket = shared ? caller : colleague;
    const relay = async (socket: typeof caller, method: string, params: unknown, requestId?: string) => {
        const ack = vi.fn<(response: { ok: true; result: unknown } | { ok: false; errorCode: string }) => void>();
        await triggerSocketHandler(socket, SOCKET_RPC_EVENTS.CALL, { method: `${machineId}:${method}`, params, requestId,
            operationPresentationRequestId: 'caller-supplied-relay-stamp' }, ack);
        return ack.mock.calls[0]?.[0];
    };
    const host = new RpcHandlerManager({ scopePrefix: machineId, scopeKind: 'machine', localMachineId: machineId, encryptionMode: 'plain',
        authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
            machineId, resolveCustodianAccountId: async () => accountId, resolveInstallationId: () => installationId,
        }, source),
    });
    const transportIds: string[] = [];
    const daemon = connect(accountId, 'ask-daemon', { clientType: 'machine-scoped', machineId,
        verifiedMachineInstallationId: installationId }, {
        timeout: () => ({ emitWithAck: (_event: string, packet: SocketRpcRequestPayload) => {
            if (packet.method.endsWith(`:${MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1}`) && packet.requestId) transportIds.push(packet.requestId);
            return host.handleRequest(packet, undefined, 'authenticated_home_socket');
        } }),
        emit: vi.fn((event, packet) => {
            if (event === SOCKET_RPC_EVENTS.CANCEL) host.cancelTransportRequest(packet.requestId);
        }),
    });
    const { machineUpdateHandler } = await import('../../../../../server/sources/app/api/socket/machineUpdateHandler');
    machineUpdateHandler(accountId, daemon as unknown as Parameters<typeof machineUpdateHandler>[1], {
        operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
    });
    let deliveries = Promise.resolve();
    let receivedQuestion: QualifiedActionOperation | undefined;
    const openOtherAppDetail = vi.fn();
    const otherApp = createActionOperationPresentationCoordinator({
        openDetail: openOtherAppDetail, openDestination: vi.fn(), markPresented: vi.fn(),
    });
    const { createActionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const otherStore = createActionOperationStore();
    const fanout = vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(({ userId, payload }) => {
        if (payload.type !== 'action-operation-updated') return;
        const isRequester = userId === requesterId;
        deliveries = deliveries.then(async () => {
            await act(async () => {
                await consumeActionOperationSnapshotPush({
                    update: payload, accountEncryptionMode: 'plain', accountId: userId, sourceServerId: serverId,
                    store: isRequester ? actionOperationStore : otherStore,
                    readSnapshot: async operationId => {
                        const reply = await relay(isRequester ? requester : otherAppSocket, ACTION_OPERATION_RPC_METHODS_V2.get, { operationId });
                        if (!reply?.ok) throw new Error(`Operation read failed: ${JSON.stringify(reply)}`);
                        return ActionOperationGetV1ResponseSchema.parse(reply.result);
                    },
                    onSnapshot: operation => {
                        if (isRequester && readActionOperationSudoPrompt(operation.snapshot)) receivedQuestion = operation;
                        (isRequester ? actionOperationPresentationCoordinator : otherApp).observe(operation);
                    },
                });
            });
        });
        void deliveries.catch(() => undefined);
    });
    const publisher = createActionOperationSnapshotPublisher({ resolveAccountId: async () => accountId, serverBaseUrl: serverUrl,
        readCredentials: async () => credentials, publishContent: content => emitActionOperationSnapshotV1({
            socket: { emit: (event, packet: ActionOperationRevisionEphemeralV1) => {
                void triggerSocketHandler(daemon, event, packet);
                return true;
            } }, machineId, content,
        }),
    });
    const runtime = createHostActionOperationRuntime({ serverId, machineId, resolveAccountId: async () => accountId,
        custodyBinding: { serverId, installationId }, publishSnapshot: publisher });
    const privilegedProcess = createDeferred<{ code: number | null; signal: string | null }>();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stopNativeProcess = () => {
        stdout.end();
        stderr.end();
        privilegedProcess.resolve({ code: null, signal: 'SIGTERM' });
    };
    const logSpies = (['debug', 'info', 'infoFile', 'warn', 'error', 'warnLocalFile'] as const).map(method => vi.spyOn(logger, method));
    const password = 'fixture-only-value';
    let passwordAccepted = false;
    const runNative = vi.fn(() => {
        stderr.write('[happier-sudo-password:ops.admin]\n');
        if (answers) {
            void (async () => {
                const lines = createInterface({ input: stdin, crlfDelay: Infinity });
                try {
                    const read = lines[Symbol.asyncIterator]();
                    passwordAccepted = (await read.next()).value === password;
                    if (!passwordAccepted) throw new Error('Fake sudo refused authentication');
                    stdout.write(JSON.stringify({ type: 'ready' }) + '\n');
                    const frame = JSON.parse((await read.next()).value);
                    stdout.end(JSON.stringify({ type: 'progress', planIndex: 0, stepId: frame.intent.steps[0].id,
                        phase: 'verify', status: 'satisfied' }) + '\n');
                    stderr.end();
                    privilegedProcess.resolve({ code: 0, signal: null });
                } catch {
                    stopNativeProcess();
                } finally {
                    lines.close();
                }
            })();
        }
        return { stdin, stdout, stderr, settled: privilegedProcess.promise, terminate: async () => stopNativeProcess() };
    });
    const target = { serverId, machineId, installationId, custodianAccountId: accountId };
    registerDaemonMachineAdminAccessRpcHandlers(host, {
        target: () => target, homeIdentity: () => serverId, captureMetadataPort: () => port, runActionOperation: runtime.runActionOperation,
        observer: createMachineAdminAccessObserver({ platform: 'win32', onChanged: async () => undefined }),
        reconcile: request => runElevatedAdminAccessTransition(request, {
            installationId, installedCli: '/fixture/happier', readPolicy: async () => saved,
            observe: async () => passwordAccepted && !checking ? { ...observation, managedDropIn: 'absent' } : observation, prompt: request.prompt, emit: request.emit,
            spawn: runNative,
        }),
    });
    registerActionOperationRpcHandlers(host, runtime.handlers);
    const { registerCapabilitiesHandlers } = await import('../../../../../cli/src/rpc/handlers/capabilities');
    const { createFilesystemEffectAdmission } = await import('../../../../../cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission');
    registerCapabilitiesHandlers(host, { filesystemEffectAdmission: createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => serverId, resolveHostIdentity: async () => target,
    }) });
    for (const method of [MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1, ACTION_OPERATION_RPC_METHODS_V2.get,
        ACTION_OPERATION_RPC_METHODS_V2.list, ACTION_OPERATION_RPC_METHODS_V1.cancel, RPC_METHODS.CAPABILITIES_INVOKE]) {
        await triggerSocketHandler(daemon, SOCKET_RPC_EVENTS.REGISTER, { method: `${machineId}:${method}` });
    }
    const submit = createDeferred<{ requestId: string; payload: unknown }>();
    let settled: unknown;
    let earlyReply: unknown;
    let answerOutcome: string | undefined;
    rpc.machine.mockReset().mockImplementation(async ({ method, requestId, payload }) => {
        if (method === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1) {
            expect(payload).toMatchObject({ adminAccess: policy, expectedAdminAccess: saved, expectedMetadataVersion: 1 });
            expect(requestId).toEqual(expect.any(String));
            submit.resolve({ requestId, payload });
        }
        const reply = await relay(requester, method, payload, requestId);
        if (method === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1) {
            earlyReply = reply;
            settled = reply?.ok ? reply.result : reply;
        }
        if (method === RPC_METHODS.CAPABILITIES_INVOKE) {
            if (!reply?.ok) answerOutcome = reply?.errorCode ?? 'missing_reply';
            else {
                const result = reply.result as { ok?: boolean; error?: { code?: string }; errorCode?: string } | undefined;
                answerOutcome = result?.ok === true ? 'accepted' : result?.error?.code ?? result?.errorCode ?? 'invalid_reply';
            }
        }
        if (!reply?.ok) throw new Error(`Unexpected Home refusal: ${reply?.errorCode ?? 'missing_reply'}`);
        return reply.result;
    });
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await publishMachineInventoryForTest({ serverId, accountId: requesterId }, [createMachineFixture({
            id: machineId, activeAt: Date.now(), storageMode: 'plain', isShared: shared,
            metadata: { ...createMachineFixture().metadata!, adminAccess: saved },
            daemonState: { status: 'running', adminAccess: observation },
            access: { role: 'manage', custodian: { accountId, displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        })]);
        const page = await renderScreen(<ModalProvider><MachineAdminPowerSection serverId={serverId} machineId={machineId}
            machineName="QA Machine" online={true} metadataVersion={1} metadataReadable={true} canManage={true}
            shared={shared} onOpenApproval={vi.fn()} /></ModalProvider>);
        screen = page;
        if (checking) {
            await page.pressByTestIdAsync('machine-security-admin-ask-check');
            await vi.waitFor(() => expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({
                method: MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1,
                payload: expect.objectContaining({ adminAccess: saved, expectedAdminAccess: saved }),
            })));
        } else {
            await page.pressByTestIdAsync('machine-security-admin-access:none');
            expect(page.findHostByTestId('machine-security-admin-save')?.props.disabled).toBe(false);
            await page.pressByTestIdAsync('machine-security-admin-save');
        }
        const { requestId: callerId, payload: savePayload } = await submit.promise;
        otherApp.register({ serverId, accountId: otherAccountId, requestId: callerId, onStart: 'sudoPrompt' });
        const question = await vi.waitFor(async () => {
            await deliveries;
            expect(earlyReply, 'Save settled before the published question').toBeUndefined();
            expect(receivedQuestion?.snapshot).toMatchObject({ state: 'running', scope: { accountId: requesterId, machineId } });
            return receivedQuestion!;
        });
        const held = question.snapshot;
        expect(transportIds).toEqual([expect.stringMatching(/^rpc_/u)]);
        expect(transportIds[0]).not.toBe(callerId);
        expect(held.requestId).toBe(callerId);
        await vi.waitFor(() => expect(page.findHostByTestId('action-operation-sudo-password')?.props.secureTextEntry).toBe(true));
        if (checking) {
            expect.soft(Boolean(page.findHostByTestId('machine-security-admin-save-row')), 'Save row while checking').toBe(false);
        }
        expect(show).toHaveBeenCalledOnce();
        expect(fanout.mock.calls.map(([event]) => event.userId)).toContain(requesterId);
        expect(fanout.mock.calls.map(([event]) => event.userId)).not.toContain(otherAccountId);
        if (shared) expect(fanout.mock.calls.some(([event]) => event.payload.type === 'action-operation-updated'
            && event.payload.content.t === 'waiting_changed')).toBe(true);
        expect(openOtherAppDetail).not.toHaveBeenCalled();
        expect(await relay(otherAppSocket, ACTION_OPERATION_RPC_METHODS_V2.get, { operationId: held.operationId }))
            .toEqual({ ok: true, result: { kind: 'not_found' } });
        expect(runtime.store.findByRequestIdentity(held.scope, held.actionId, callerId)).toMatchObject({ operationId: held.operationId });
        expect(runtime.store.findByRequestIdentity(held.scope, held.actionId, transportIds[0]!)).toBeNull();
        expect(await relay(requester, ACTION_OPERATION_RPC_METHODS_V2.list, {
            requestIdentity: { actionId: held.actionId, requestId: callerId },
        })).toMatchObject({ ok: true, result: { items: [{ operationId: held.operationId, requestId: callerId }] } });
        const terminal = relay(requester, ACTION_OPERATION_RPC_METHODS_V2.get, { operationId: held.operationId, waitForTerminal: true });
        if (answers) {
            await act(async () => page.changeTextByTestId('action-operation-sudo-password', password));
            await page.pressByTestIdAsync('action-operation-sudo-send');
            await vi.waitFor(() => expect(answerOutcome).toBe('accepted'));
            expect(passwordAccepted).toBe(true);
            await vi.waitFor(() => expect(settled).toMatchObject({
                status: checking ? 'unchanged' : 'applied', policy, effect: { outcome: 'applied' },
            }));
            if (checking) {
                await vi.waitFor(() => expect(page.findHostByTestId('machine-security-admin-ask-check')).not.toBeNull());
                expect.soft(page.getTextContent(), 'Check again success').not.toContain('machineDetailPage.security.admin.saved');
                expect(metadataVersion).toBe(1);
            } else {
                await vi.waitFor(() => expect(page.getTextContent()).toContain('machineDetailPage.security.admin.saved'));
            }
        } else {
            await triggerSocketHandler(otherAppSocket, SOCKET_RPC_EVENTS.CANCEL, { requestId: callerId });
            expect(daemon.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CANCEL, expect.anything());
            await triggerSocketHandler(requester, SOCKET_RPC_EVENTS.CANCEL, { requestId: callerId });
            expect(daemon.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CANCEL, { requestId: transportIds[0] });
            await vi.waitFor(() => expect(settled).toMatchObject({
                status: 'applied', policy, effect: { outcome: 'not_applied', reasonCode: 'cancelled' },
            }));
        }
        const terminalReply = await terminal;
        expect(terminalReply).toMatchObject({ ok: true, result: {
            kind: 'found', operation: { operationId: held.operationId, requestId: callerId,
                state: answers ? 'succeeded' : expect.stringMatching(/^(succeeded|cancelled)$/u) },
        } });
        await vi.waitFor(() => expect(page.findHostByTestId('action-operation-sudo-password')).toBeNull());
        expect(show).toHaveBeenCalledOnce();
        expect(openOtherAppDetail).not.toHaveBeenCalled();
        expect(inspect(terminalReply, { depth: null }).includes(password)).toBe(false);
        const retained = runtime.store.get(held.scope, held.operationId);
        expect(retained?.requestId).toBe(callerId);
        expect(inspect(retained, { depth: null }).includes(password)).toBe(false);
        expect(inspect(logSpies.flatMap(spy => spy.mock.calls), { depth: null }).includes(password)).toBe(false);
        if (answers) {
            const replay = await relay(requester, MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1,
                savePayload, callerId);
            expect(replay).toEqual({ ok: true, result: settled });
            expect(runNative).toHaveBeenCalledOnce();
        }
    } finally {
        host.cancelTransportRequests();
        stopNativeProcess();
        await deliveries;
        await act(async () => Modal.hideAll());
        await screen?.unmount();
        actionOperationStore.reset();
        actionOperationPresentationCoordinator.reset();
        rpc.machine.mockReset();
        database.readMachine.mockReset();
        fanout.mockRestore();
        for (const spy of logSpies) spy.mockRestore();
        await connection.dispose();
        await homes.reset();
    }
});
