import { randomUUID } from "node:crypto";
import { Server, type Socket } from "socket.io";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS, parseSocketRpcAuthorizationContext } from "@happier-dev/protocol/rpc";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import { callSocketRpc, createSocketTransportAdapter } from '@happier-dev/sync-client';

import { db } from "@/storage/db";
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { resolveMachineAdmission } from '@/app/machines/machineAccess';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from "../testkit/socketHarness";
import { rpcHandler } from "./rpcHandler";
import { registerSocketRoomDiscovery } from './socketRoomDiscovery';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { auth } from '@/app/auth/auth';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { registerAccountEncryptionRoutes } from '../routes/account/registerAccountEncryptionRoutes';
import { registerSessionListingRoutes } from '../routes/session/registerSessionListingRoutes';
import { registerSessionFollowSourceRoutes } from '@/app/api/routes/session/registerSessionFollowSourceRoutes';
import { withAuthenticatedTestApp } from '../testkit/sqliteFastify';
import { ApiSessionClient } from '../../../../../cli/src/api/session/sessionClient';
import { ProviderEnforcedPermissionHandler } from '../../../../../cli/src/agent/permissions/providerEnforced/handler';
import { createApiSessionSocketStub } from '../../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { createMutableApiSessionClientFixture, createPlainSessionFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';

const RELEASED_SERVER_V0_2_0_PROVENANCE = Object.freeze({
    tag: "server-v0.2.0",
    commit: "739fb368aaf4d510e0b2280cdbe2acee3fefcf12",
    linuxX64Sha256: "64083eddbb181ccd4a1113670295945670d7bdd30b86a342ecf6b9888ea0bef2",
});

function createTarget(id: string, result: unknown) {
    const emitWithAck = vi.fn().mockResolvedValue(result);
    return {
        socket: {
            id,
            timeout: vi.fn(() => ({
                emitWithAck,
            })),
        },
        emitWithAck,
    };
}

function createIo(responsesByRoom: Record<string, unknown[][]>) {
    const fetchesByRoom = new Map<string, unknown[][]>(
        Object.entries(responsesByRoom).map(([room, responses]) => [room, [...responses]]),
    );
    const socketsById = new Map<string, unknown[]>();
    for (const responses of Object.values(responsesByRoom)) {
        for (const sockets of responses) {
            for (const socket of sockets) {
                if (socket && typeof socket === "object" && "id" in socket && typeof socket.id === "string") {
                    socketsById.set(socket.id, [socket]);
                }
            }
        }
    }

    const io = createSocketRoomDiscoveryHarness(async room => {
        const queue = fetchesByRoom.get(room);
        if (!queue) {
            return socketsById.get(room) ?? [];
        }
        if (queue.length === 0) {
            return [];
        }
        if (queue.length === 1) {
            return queue[0];
        }
        return queue.shift() ?? [];
    });
    const inMock = vi.spyOn(io, 'in');

    return {
        io,
        inMock,
    };
}

describe("rpcHandler", () => {
    let harness: LightSqliteHarness;
    let accountId: string;
    let ownerId: string;
    let sessionId: string;
    let machineId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-dev-rpc-handler-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);
    beforeEach(async () => {
        harness.resetEnv();
        const account = await db.account.create({ data: { publicKey: `caller-${randomUUID()}` } });
        const owner = await db.account.create({ data: { publicKey: `owner-${randomUUID()}` } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: "{}" } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        accountId = account.id;
        ownerId = owner.id;
        sessionId = session.id;
        machineId = machine.id;
    });
    afterAll(async () => { if (harness) await harness.close(); });

    it("admits each selected SCM evidence Session independently in one Machine request", async () => {
        const foreignSession = await db.session.create({ data: { accountId: ownerId, tag: randomUUID(), metadata: '{}' } });
        const missingSessionId = randomUUID();
        const method = `${machineId}:${RPC_METHODS.SCM_WORK_EVIDENCE_READ}`;
        const target = createTarget('scm-evidence-daemon', { ok: true });
        const { io } = createIo({ [`rpc:${accountId}:${method}`]: [[target.socket]] });
        const caller = createAuthenticatedFakeSocket();
        rpcHandler(accountId, caller as unknown as Socket, { io });
        const callback = vi.fn();

        await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method, params: 'opaque-encrypted-evidence-request',
            authorization: { kind: 'scm.workEvidence', sessionIds: [sessionId, foreignSession.id, missingSessionId, sessionId] } }, callback);

        expect(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        expect(target.emitWithAck).toHaveBeenCalledOnce();
        const forwarded = target.emitWithAck.mock.calls[0]?.[1];
        expect(forwarded.params).toBe('opaque-encrypted-evidence-request');
        expect(forwarded.authorization).toEqual({ kind: 'scm.workEvidence.admitted', admissions: [
            { kind: 'session.write', sessionId },
            { kind: 'refused', sessionId: foreignSession.id, errorCode: RPC_ERROR_CODES.FORBIDDEN },
            { kind: 'refused', sessionId: missingSessionId, errorCode: RPC_ERROR_CODES.FORBIDDEN },
        ] });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreignSession.id, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: 'view' } });
        const sharedRead = vi.fn();
        await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method, params: 'opaque-encrypted-evidence-request',
            authorization: { kind: 'scm.workEvidence', sessionIds: [foreignSession.id] } }, sharedRead);
        expect(sharedRead).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        expect(target.emitWithAck).toHaveBeenCalledTimes(2);
        expect(target.emitWithAck.mock.calls[1]?.[1].authorization).toEqual({ kind: 'scm.workEvidence.admitted',
            admissions: [{ kind: 'session.write', sessionId: foreignSession.id }] });
    });

    it("keeps Team authentication refusals on the selected SCM evidence Session", async () => {
        const foreignSession = await db.session.create({ data: {
            accountId: ownerId, tag: randomUUID(), metadata: '{}', encryptionMode: 'e2ee', archivedAt: new Date(),
        } });
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'e2ee' } });
        const evidence = { kind: 'home_method', methodId: 'key_challenge' } as const;
        const team = await db.team.create({ data: { name: randomUUID(),
            authenticationPolicy: { v: 1, mode: 'restricted', accepted: [evidence] },
        } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId, role: 'member' } });
        await db.sessionGrant.create({ data: { principalKind: 'team', sessionId: foreignSession.id,
            teamId: team.id, accessLevel: 'view', effectiveAt: new Date(),
        } });
        const method = `${machineId}:${RPC_METHODS.SCM_WORK_EVIDENCE_READ}`;
        const target = createTarget('scm-evidence-daemon', { ok: true });
        const { io } = createIo({ [`rpc:${accountId}:${method}`]: [[target.socket]] });

        const invoke = async (hasEvidence: boolean) => {
            const caller = createAuthenticatedFakeSocket({ data: { authTokenAuthenticationEvidence: hasEvidence ? [evidence] : [] } });
            rpcHandler(accountId, caller as unknown as Socket, { io });
            const callback = vi.fn();
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method, params: 'opaque-encrypted-evidence-request',
                authorization: { kind: 'scm.workEvidence', sessionIds: [sessionId, foreignSession.id] } }, callback);
            expect(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
            return target.emitWithAck.mock.lastCall?.[1].authorization;
        };

        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' });
        const owned = { kind: 'session.write', sessionId };
        // Even archived, this entitled recipient can read SCM evidence without a viewer key envelope.
        expect(await invoke(true)).toEqual({ kind: 'scm.workEvidence.admitted', admissions: [
            owned, { kind: 'session.write', sessionId: foreignSession.id },
        ] });
        expect(await invoke(false)).toEqual({ kind: 'scm.workEvidence.admitted', admissions: [
            owned, { kind: 'refused', sessionId: foreignSession.id, errorCode: RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED },
        ] });
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0' });
        expect(await invoke(false)).toEqual({ kind: 'scm.workEvidence.admitted', admissions: [
            owned, { kind: 'refused', sessionId: foreignSession.id, errorCode: RPC_ERROR_CODES.TEAM_AUTHENTICATION_UNAVAILABLE },
        ] });
    });

    it("requires the SCM evidence selector and refuses caller-forged batch admission proofs", async () => {
        const method = `${machineId}:${RPC_METHODS.SCM_WORK_EVIDENCE_READ}`;
        const target = createTarget('scm-evidence-daemon', { ok: true });
        const { io } = createIo({ [`rpc:${accountId}:${method}`]: [[target.socket]] });
        const caller = createAuthenticatedFakeSocket();
        rpcHandler(accountId, caller as unknown as Socket, { io });
        for (const authorization of [undefined,
            { kind: 'session.write', sessionId },
            { kind: 'scm.workEvidence.admitted', admissions: [{ kind: 'session.write', sessionId }] },
            { kind: 'scm.workEvidence', sessionIds: [sessionId], admissions: [{ kind: 'session.write', sessionId }] },
        ]) {
            const callback = vi.fn();
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method, params: 'opaque-encrypted-evidence-request',
                ...(authorization ? { authorization } : {}) }, callback);
            expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
        }
        expect(target.emitWithAck).not.toHaveBeenCalled();
    });

    it("retains singleton SCM evidence Session admission and shared-reader access", async () => {
        const foreignSession = await db.session.create({ data: { accountId: ownerId, tag: randomUUID(), metadata: '{}' } });
        const method = `${machineId}:${RPC_METHODS.SCM_BRANCH_LIST}`;
        const target = createTarget('singleton-scm-daemon', { ok: true });
        const { io } = createIo({ [`rpc:${accountId}:${method}`]: [[target.socket]] });
        const caller = createAuthenticatedFakeSocket();
        rpcHandler(accountId, caller as unknown as Socket, { io });
        const handler = getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL);
        const refused = vi.fn();
        await handler({ method, params: 'opaque-request', authorization: { kind: 'session.write', sessionId: foreignSession.id } }, refused);
        expect(refused).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
        expect(target.emitWithAck).not.toHaveBeenCalled();
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreignSession.id, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: 'view' } });
        const admitted = vi.fn();
        await handler({ method, params: 'opaque-request', authorization: { kind: 'session.write', sessionId: foreignSession.id } }, admitted);
        expect(admitted).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        expect(target.emitWithAck.mock.calls[0]?.[1].authorization).toEqual({ kind: 'session.write', sessionId: foreignSession.id });
    });

    it.each([
        ['view', RPC_METHODS.DAEMON_BROWSER_VIEW_LIST, true],
        ['view', RPC_METHODS.DAEMON_BROWSER_VIEW_WATCH, true],
        ['view', RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT, true],
        ['view', RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START, true],
        ['owner', RPC_METHODS.DAEMON_BROWSER_VIEW_LIST, true],
        ['edit', RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH, true],
        ['view', RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH, false],
        [null, RPC_METHODS.DAEMON_BROWSER_VIEW_LIST, false],
    ] as const)('routes Session Browser %s access for %s without a Machine grant', async (level, operation, allowed) => {
        const installationId = randomUUID();
        const actorAccountId = level === 'owner' ? ownerId : accountId;
        await db.account.updateMany({ where: { id: { in: [accountId, ownerId] } }, data: { encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: machineId }, data: { accountId: ownerId, active: true, installationId } });
        const homeId = await getOrCreateServerIdentityId();
        const target = { homeId, accountId: ownerId, sessionId, machineId, installationId };
        await db.session.update({ where: { id: sessionId }, data: { accountId: ownerId, runtimeMachineTarget: target } });
        await db.accessKey.create({ data: { accountId: ownerId, sessionId, machineId, data: '{}' } });
        if (level && level !== 'owner') await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: level } });
        const destinationMethod = `${machineId}:${operation}`;
        const daemon = createTarget('session-browser-daemon', { status: 'ready' });
        const accountStoredContentCompatibility = evaluateAccountStoredContentCompatibility({ status: 'valid',
            declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION });
        Object.assign(daemon.socket, { data: { clientType: 'machine-scoped', machineId,
            verifiedMachineInstallationId: installationId, accountStoredContentCompatibility } });
        const { io } = createIo({ [`rpc:${ownerId}:${destinationMethod}`]: [[daemon.socket]] });
        const caller = createAuthenticatedFakeSocket({ data: { accountStoredContentCompatibility } });
        rpcHandler(actorAccountId, caller as unknown as Socket, { io });
        const callback = vi.fn();
        await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method: `${sessionId}:${operation}`,
            params: 'opaque-browser-request', authorization: { kind: 'session.read', sessionId } }, callback);
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: allowed }));
        if (allowed) {
            expect(daemon.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
                method: destinationMethod, authorization: { kind: 'session.browser', sessionId,
                    actorAccountId, custodianAccountId: ownerId, machineId, installationId,
                    effectiveAccess: expect.objectContaining({ level }) },
            }));
            expect(daemon.emitWithAck.mock.calls[0]?.[1]).not.toHaveProperty('machineAdmission');
            const forwardedAuthorization = daemon.emitWithAck.mock.calls[0]?.[1].authorization;
            daemon.emitWithAck.mockClear();
            const forged = vi.fn();
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method: destinationMethod,
                params: 'opaque-browser-request', authorization: forwardedAuthorization }, forged);
            expect(forged).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
            expect(daemon.emitWithAck).not.toHaveBeenCalled();
            const physicalSelector = vi.fn();
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method: destinationMethod,
                params: 'opaque-browser-request', authorization: { kind: 'session.read', sessionId } }, physicalSelector);
            expect(physicalSelector).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
            expect(daemon.emitWithAck).not.toHaveBeenCalled();
        } else expect(daemon.emitWithAck).not.toHaveBeenCalled();
    });

    it.each([RPC_METHODS.SESSION_CONTINUATION_INSPECT, RPC_METHODS.SESSION_CONTINUATION_INSPECT_BATCH,
        RPC_METHODS.SESSION_AGENT_TRANSITION_BRIEF_PREVIEW])('requires exact Session read access for continuation on a shared Machine: %s', async operation => {
        await db.account.updateMany({ where: { id: { in: [accountId, ownerId] } }, data: { encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: machineId }, data: { accountId: ownerId, active: true,
            installationId: 'continuation-installation', metadata: encodePlainMachineStoredContent({ host: 'test',
                platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: ownerId, machineId,
            principal: { kind: 'account', accountId }, level: 'view' }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
        expect(await resolveMachineAdmission({ actorAccountId: accountId, machineId, rpcMethod: operation }))
            .toMatchObject({ kind: 'admitted', role: 'use' });
        const foreignSession = await db.session.create({ data: { accountId: ownerId, tag: randomUUID(), metadata: '{}' } });
        const method = `${machineId}:${operation}`;
        const result = { type: 'available' };
        const target = createTarget('continuation-daemon', result);
        const accountStoredContentCompatibility = evaluateAccountStoredContentCompatibility({ status: 'valid',
            declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION });
        Object.assign(target.socket, { data: { clientType: 'machine-scoped', machineId,
            verifiedMachineInstallationId: 'continuation-installation', accountStoredContentCompatibility } });
        const { io } = createIo({ [`rpc:${ownerId}:${method}`]: [[target.socket]] });
        const caller = createAuthenticatedFakeSocket({ data: { accountStoredContentCompatibility } });
        rpcHandler(accountId, caller as unknown as Socket, { io });
        for (const authorization of [undefined, { kind: 'session.read', sessionId: foreignSession.id }]) {
            const refused = vi.fn();
            await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method, params: { opaque: 'encrypted-request' },
                ...(authorization ? { authorization } : {}) }, refused);
            expect(refused).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
            expect(target.emitWithAck).not.toHaveBeenCalled();
        }
        const callback = vi.fn();
        await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method, params: { opaque: 'encrypted-request' },
            authorization: { kind: 'session.read', sessionId } }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: true, result });
        expect(target.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
            authorization: { kind: 'session.read', sessionId },
            machineAdmission: expect.objectContaining({ actorAccountId: accountId, custodianAccountId: ownerId, role: 'use' }),
        }));
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreignSession.id, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: 'view' } });
        const readOnly = vi.fn();
        await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({ method, params: { opaque: 'encrypted-request' },
            authorization: { kind: 'session.read', sessionId: foreignSession.id } }, readOnly);
        expect(readOnly).toHaveBeenCalledWith({ ok: true, result });
    });

    it.each([false, true])('forwards all released owner continuation reads (installed: %s)', async installed => {
        const installationId = installed ? randomUUID() : null;
        await db.machine.update({ where: { id: machineId }, data: { active: true, installationId } });
        for (const operation of [RPC_METHODS.SESSION_CONTINUATION_INSPECT, RPC_METHODS.SESSION_CONTINUATION_INSPECT_BATCH,
            RPC_METHODS.SESSION_CONTINUATION_INSPECT_BACKEND_TARGETS]) {
            const method = `${machineId}:${operation}`;
            const payload = 'opaque-released-continuation-request';
            const daemon = createTarget('owner-daemon', 'opaque-continuation-result');
            Object.assign(daemon.socket, { data: { clientType: 'machine-scoped', machineId,
                ...(installationId ? { verifiedMachineInstallationId: installationId } : {}) } });
            const { io } = createIo({ [`rpc:${accountId}:${method}`]: [[daemon.socket]] });
            const owner = createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped' } });
            const visitor = createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped' } });
            rpcHandler(accountId, owner as unknown as Socket, { io });
            rpcHandler(ownerId, visitor as unknown as Socket, { io });
            const refused = vi.fn();
            await getSocketHandler(visitor, SOCKET_RPC_EVENTS.CALL)({ method, params: payload }, refused);
            expect(refused).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
            expect(daemon.emitWithAck).not.toHaveBeenCalled();

            const result = vi.fn();
            await getSocketHandler(owner, SOCKET_RPC_EVENTS.CALL)({ method, params: payload }, result);
            expect(result, operation).toHaveBeenCalledWith({ ok: true, result: 'opaque-continuation-result' });
            expect(daemon.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({ method, params: payload, ...(installationId ? { machineAdmission: expect.objectContaining({
                actorAccountId: accountId, custodianAccountId: accountId, installationId,
            }) } : {}) }));
        }
    });

    it("waits briefly for a late session-scoped room member before forwarding the RPC", async () => {
        const installationId = randomUUID();
        await db.machine.update({ where: { id: machineId }, data: { active: true, installationId } });
        const homeId = await getOrCreateServerIdentityId();
        await db.session.update({ where: { id: sessionId }, data: {
            runtimeMachineTarget: { homeId, accountId, sessionId, machineId, installationId },
        } });
        await db.accessKey.create({ data: { accountId, sessionId, machineId, data: '{}' } });
        harness.resetEnv({
            HAPPIER_RPC_METHOD_AVAILABILITY_GRACE_MS: "30",
            HAPPIER_RPC_METHOD_AVAILABILITY_POLL_MS: "10",
        });

        try {
            const target = createTarget("target-socket", { ok: true, value: 123 });
            const io = new Server();
            registerSocketRoomDiscovery(io);
            const room = `rpc:${accountId}:${sessionId}:execution.run.stream.start`;
            let registered = false;
            const inMock = vi.spyOn(io, 'in').mockImplementation(() => {
                // Room transport is the boundary; the real join event drives the waiter.
                const query = { fetchSockets: async () => {
                    if (!registered) queueMicrotask(() => { registered = true; io.sockets.adapter.emit('join-room', room, target.socket.id); });
                    return registered ? [target.socket] : [];
                }, timeout: () => query };
                return query as unknown as ReturnType<Server['in']>;
            });
            const callerSocket = createAuthenticatedFakeSocket({
                id: "caller-socket",
                emit: vi.fn(),
            });

            rpcHandler(accountId, callerSocket as unknown as Socket, { io });

            const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
            const callback = vi.fn();
            await handler({ method: `${sessionId}:execution.run.stream.start`, params: { runId: "run-1" } }, callback);

            expect(inMock).toHaveBeenCalledWith(`rpc:${accountId}:${sessionId}:execution.run.stream.start`);
            expect(target.socket.timeout).toHaveBeenCalledWith(30000, { rejectOnDisconnect: true });
            expect(target.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, {
                method: `${sessionId}:execution.run.stream.start`,
                params: { runId: "run-1" },
                callerAuthority: "present_user",
                authorization: { kind: "session.write", sessionId, authority: "sessionOwner" },
                timeoutMs: 30000,
            });
            expect(callback).toHaveBeenCalledWith({
                ok: true,
                result: { ok: true, value: 123 },
            });
        } finally {
            harness.resetEnv();
        }
    });

    it("preserves released-server opaque session RPC forwarding for Agent-realtime control without audio", async () => {
        const installationId = randomUUID();
        await db.machine.update({ where: { id: machineId }, data: { active: true, installationId } });
        const homeId = await getOrCreateServerIdentityId();
        await db.session.update({ where: { id: sessionId }, data: {
            runtimeMachineTarget: { homeId, accountId, sessionId, machineId, installationId },
        } });
        await db.accessKey.create({ data: { accountId, sessionId, machineId, data: '{}' } });
        // server-v0.2.0 rpcHandler.ts at the pinned commit forwards normalized
        // arbitrary method strings and opaque params without parsing Agent realtime.
        expect(RELEASED_SERVER_V0_2_0_PROVENANCE).toEqual({
            tag: "server-v0.2.0",
            commit: "739fb368aaf4d510e0b2280cdbe2acee3fefcf12",
            linuxX64Sha256: "64083eddbb181ccd4a1113670295945670d7bdd30b86a342ecf6b9888ea0bef2",
        });
        const inspectMethod = `${sessionId}:session.agentRealtime.inspect`;
        const startMethod = `${sessionId}:session.agentRealtime.start`;
        const provider = {
            pluginId: "happier.agent.codex",
            localId: "realtime-codex",
        };
        const inspectPayload = { v: 1, provider };
        const startPayload = {
            ...inspectPayload,
            applicationAttemptId: "voice:released-server-vector",
            transport: {
                kind: "webrtc",
                offerSdp: "v=0\r\na=released-server-vector\r\n",
            },
        };
        const inspectTarget = createTarget("daemon-inspect-socket", {
            ok: true,
            status: "available",
            transport: "webrtc",
        });
        const startTarget = createTarget("daemon-start-socket", {
            ok: true,
            status: "started",
            transport: {
                kind: "webrtc",
                answerSdp: "v=0\r\na=released-server-answer\r\n",
            },
        });
        const { io, inMock } = createIo({
            [`rpc:${accountId}:${inspectMethod}`]: [[inspectTarget.socket]],
            [`rpc:${accountId}:${startMethod}`]: [[startTarget.socket]],
        });
        const callerSocket = createAuthenticatedFakeSocket({
            id: "current-ui-socket",
            emit: vi.fn(),
        });

        rpcHandler(accountId, callerSocket as unknown as Socket, { io });
        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        const inspectCallback = vi.fn();
        const startCallback = vi.fn();

        await handler({ method: inspectMethod, params: inspectPayload }, inspectCallback);
        await handler({ method: startMethod, params: startPayload }, startCallback);

        expect(inMock).toHaveBeenCalledWith(`rpc:${accountId}:${inspectMethod}`);
        expect(inMock).toHaveBeenCalledWith(`rpc:${accountId}:${startMethod}`);
        expect(inspectTarget.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, {
            method: inspectMethod,
            params: inspectPayload,
            callerAuthority: "present_user",
            authorization: { kind: "session.write", sessionId },
            timeoutMs: 30000,
        });
        expect(startTarget.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, {
            method: startMethod,
            params: startPayload,
            callerAuthority: "present_user",
            authorization: { kind: "session.write", sessionId, authority: "sessionOwner" },
            timeoutMs: 30000,
        });
        const startRequest = startTarget.emitWithAck.mock.calls[0]?.[1];
        expect(parseSocketRpcAuthorizationContext(startRequest.authorization))
            .toEqual({ kind: "session.write", sessionId, authority: "sessionOwner" });
        expect(startPayload).not.toHaveProperty("audio");
        expect(startPayload).not.toHaveProperty("pcm");
        expect(JSON.stringify(startPayload)).not.toContain("voice_media");
        expect(inspectCallback).toHaveBeenCalledWith({
            ok: true,
            result: {
                ok: true,
                status: "available",
                transport: "webrtc",
            },
        });
        expect(startCallback).toHaveBeenCalledWith({
            ok: true,
            result: {
                ok: true,
                status: "started",
                transport: {
                    kind: "webrtc",
                    answerSdp: "v=0\r\na=released-server-answer\r\n",
                },
            },
        });
    });

    it("refuses shared-editor native Realtime Start before forwarding, including a forged owner marker", async () => {
        await db.session.update({ where: { id: sessionId }, data: { accountId: ownerId } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: "edit", canApprovePermissions: false } });
        const method = `${sessionId}:session.agentRealtime.start`;
        const target = createTarget("owner-realtime-socket", { ok: true, status: "started" });
        const { io } = createIo({ [`rpc:${ownerId}:${method}`]: [[target.socket]] });
        const callerSocket = createAuthenticatedFakeSocket({ id: "shared-editor", emit: vi.fn() });
        rpcHandler(accountId, callerSocket as unknown as Socket, { io });
        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        for (const authorization of [undefined, { kind: "session.write", sessionId, authority: "sessionOwner" }]) {
            const callback = vi.fn();
            await handler({ method, params: { v: 1, provider: { pluginId: "happier.agent.codex", localId: "realtime-codex" },
                applicationAttemptId: "shared-start", transport: { kind: "webrtc", offerSdp: "v=0\r\n" } },
                ...(authorization ? { authorization } : {}) }, callback);
            expect(callback).toHaveBeenCalledWith({ ok: false, error: "Forbidden", errorCode: RPC_ERROR_CODES.FORBIDDEN });
        }
        expect(target.emitWithAck).not.toHaveBeenCalled();
    });

    it("forwards the admitted owner proof for an owner-classified Session operation", async () => {
        const method = `${sessionId}:${SESSION_RPC_METHODS.SESSION_MESSAGE_REPLY}`;
        const target = createTarget("owner-reply-socket", { ok: true });
        const { io } = createIo({ [`rpc:${accountId}:${method}`]: [[target.socket]] });
        const callerSocket = createAuthenticatedFakeSocket({ id: "session-owner", emit: vi.fn() });
        rpcHandler(accountId, callerSocket as unknown as Socket, { io });
        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        const callback = vi.fn();
        await handler({ method, params: "opaque-owner-reply" }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        const forwarded = target.emitWithAck.mock.calls[0]?.[1];
        expect(parseSocketRpcAuthorizationContext(forwarded.authorization))
            .toEqual({ kind: "session.write", sessionId, authority: "sessionOwner" });
    });

    it.each([SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, RPC_METHODS.SESSION_USER_ACTION_ANSWER])(
        "keeps shared-editor ordinary input and question RPC available without owner proof: %s", async rpcMethod => {
        await db.session.update({ where: { id: sessionId }, data: { accountId: ownerId } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: "edit", canApprovePermissions: false } });
        const method = `${sessionId}:${rpcMethod}`;
        const target = createTarget("owner-input-socket", { ok: true });
        const { io } = createIo({ [`rpc:${ownerId}:${method}`]: [[target.socket]] });
        const callerSocket = createAuthenticatedFakeSocket({ id: "shared-editor", emit: vi.fn() });
        rpcHandler(accountId, callerSocket as unknown as Socket, { io });
        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        const callback = vi.fn();
        await handler({ method, params: "opaque-session-input",
            authorization: { kind: "session.write", sessionId, authority: "sessionOwner" } }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        expect(target.emitWithAck).toHaveBeenCalledOnce();
        const forwarded = target.emitWithAck.mock.calls[0]?.[1];
        expect(forwarded.callerAuthority).toBe("present_user");
        expect(forwarded.authorization).not.toHaveProperty("authority");
        expect(parseSocketRpcAuthorizationContext(forwarded.authorization)).toEqual(forwarded.authorization);
    });

    it('forwards a same-Account manager answer with the worker snapshot Account', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        await auth.init();
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        await db.machine.update({ where: { id: machineId }, data: { installationId, active: true,
            metadata: encodePlainMachineStoredContent({ host: 'test', platform: 'linux', happyCliVersion: '0.3.0',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        const metadata = createTestMetadata({ machineId });
        const storedMetadata = { encryptionMode: 'plain' as const, metadata: JSON.stringify(metadata) };
        const managerId = sessionId;
        await db.session.update({ where: { id: managerId }, data: storedMetadata });
        const { id: workerId } = await db.session.create({ data: { ...storedMetadata, accountId, tag: randomUUID() } });
        await db.sessionFollowEdge.create({ data: { sourceSessionId: workerId, managerSourceSessionId: workerId,
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: workerId }),
            destinationSessionId: managerId, relation: 'manager', policyJson: JSON.stringify({ preset: 'important' }) } });
        await db.accessKey.createMany({ data: [managerId, workerId].map(id => ({
            accountId, machineId, sessionId: id, data: '{}',
        })) });
        const token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const compatibility = evaluateAccountStoredContentCompatibility({ status: 'valid',
            declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION });
        const presence = createSessionPublisherPresence();
        const managerPublisher = createAuthenticatedFakeSocket({ id: 'manager-publisher', data: { clientType: 'session-scoped' } });
        const target = createTarget('worker-publisher', undefined);
        Object.assign(target.socket, { connected: true, data: {
            clientType: 'session-scoped', sessionId: workerId, accountStoredContentCompatibility: compatibility,
        } });
        for (const [id, socket] of [[managerId, managerPublisher], [workerId, target.socket]] as const) {
            const registration = await presence.registerPublisher({ socket, binding: { accountId, machineId, sessionId: id },
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            expect(registration).toMatchObject({ status: 'registered' });
        }
        const caller = createAuthenticatedFakeSocket({ id: 'manager-daemon', data: { clientType: 'machine-scoped',
            machineId, authTokenKind: 'account', verifiedMachineInstallationId: installationId,
            accountStoredContentCompatibility: compatibility } });
        const method = RPC_METHODS.SESSION_USER_ACTION_ANSWER;
        const { io } = createIo({
            [getAccountSessionSocketRoom(accountId, managerId)]: [[managerPublisher]],
            [getAccountSessionSocketRoom(accountId, workerId)]: [[target.socket]],
            [`rpc:${accountId}:${workerId}:${method}`]: [[target.socket]],
        });
        rpcHandler(accountId, caller as unknown as Socket, { io, sessionPublisherPresence: presence });
        const sourceSocket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, packet) => {
            let ack: unknown;
            await getSocketHandler(caller, event)(packet, (value: unknown) => { ack = value; });
            return ack;
        } });

        await withAuthenticatedTestApp(app => {
            registerSessionListingRoutes(app);
            registerSessionFollowSourceRoutes(app);
            registerAccountEncryptionRoutes(app);
        }, async app => {
            const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            const socket = createApiSessionSocketStub();
            const client = new ApiSessionClient(token, createPlainSessionFixture({ id: workerId, metadata }), {
                metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } },
                durableMutationDeliveryInitiallyActive: false,
                transport: { serverId: 'question-home', serverUrl,
                    createSessionSocketTransport: () => ({ socket, transport: createSocketTransportAdapter(socket) }) },
            });
            try {
                const requestId = 'worker-question';
                const worker = createMutableApiSessionClientFixture({ sessionId: workerId, agentState: { requests: {
                    [requestId]: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: 100,
                        arguments: { questions: [{ question: 'Which heading?' }] }, questionV1: { mode: 'wait', lasting: false },
                        questionKind: 'wording', currentHandler: { kind: 'session', sessionId: managerId } },
                } }, overrides: { readQuestionSessionSnapshot: client.readQuestionSessionSnapshot.bind(client) } });
                new ProviderEnforcedPermissionHandler(worker, { logPrefix: '[Home manager answer]' });
                target.emitWithAck.mockImplementation((_event, packet) =>
                    worker.rpcHandlerManager.handleRequest(packet, undefined, 'authenticated_home_socket'));
                const answer = await callSocketRpc({ socket: sourceSocket, target: { kind: 'session', id: workerId },
                    method, content: { mode: 'plain' }, params: { id: requestId, approved: true, answers: { 'Which heading?': ['Summary'] } },
                    authorization: { kind: 'session.action', sessionId: workerId, origin: { v: 1,
                        caller: { kind: 'session', sessionId: managerId, starterDepth: 0, turnDepth: 0 },
                        sourceTurnId: 'manager-turn', requestId: 'manager-answer', callerPermissionMode: 'default' } } });
                expect(target.emitWithAck).toHaveBeenCalledOnce();
                expect(target.emitWithAck.mock.calls[0]?.[1].authorization).toEqual({ kind: 'session.permission.respond',
                    sessionId: workerId, actor: { kind: 'accountUser', accountId, relationship: 'owner' } });
                await expect(client.readQuestionSessionSnapshot(workerId)).resolves.toMatchObject({ accountId, managerSessionId: managerId,
                    managerPolicy: { preset: 'important' } });
                expect(answer == null).toBe(true);
                expect(worker.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({
                    answeredBy: { kind: 'session', sessionId: managerId },
                });
            } finally {
                await client.close();
            }
        }, { authentication: 'real' });
    });

    it("routes delegated permission RPCs through the owner room", async () => {
        await db.session.update({ where: { id: sessionId }, data: { accountId: ownerId } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: "edit", canApprovePermissions: true } });
        const target = createTarget("owner-socket", { ok: true, value: "owner" });
        const { io, inMock } = createIo({
            [`rpc:${ownerId}:${sessionId}:permission`]: [[target.socket]],
        });
        const callerSocket = createAuthenticatedFakeSocket({
            id: "caller-socket",
            emit: vi.fn(),
        });
        rpcHandler(accountId, callerSocket as unknown as Socket, { io });

        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        const callback = vi.fn();
        await handler({ method: `${sessionId}:permission`, params: { requestId: "perm-1" } }, callback);

        expect(inMock).toHaveBeenCalledWith(`rpc:${ownerId}:${sessionId}:permission`);
        expect(target.socket.timeout).toHaveBeenCalledWith(30000, { rejectOnDisconnect: true });
        expect(target.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, {
            method: `${sessionId}:permission`,
            params: { requestId: "perm-1" },
            callerAuthority: "present_user",
            authorization: { kind: "session.permission.respond", sessionId,
                actor: { kind: "accountUser", accountId, relationship: "sharedApprover" } },
            timeoutMs: 30000,
        });
        expect(callback).toHaveBeenCalledWith({
            ok: true,
            result: { ok: true, value: "owner" },
        });
    });

    it("returns forbidden for delegated permission RPCs when approval is denied", async () => {
        await db.session.update({ where: { id: sessionId }, data: { accountId: ownerId } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: ownerId,
            accountId: accountId, accessLevel: "edit", canApprovePermissions: false } });
        const target = createTarget("owner-socket", { ok: true });
        const { io, inMock } = createIo({
            [`rpc:${ownerId}:${sessionId}:permission`]: [[target.socket]],
        });
        const callerSocket = createAuthenticatedFakeSocket({
            id: "caller-socket",
            emit: vi.fn(),
        });
        rpcHandler(accountId, callerSocket as unknown as Socket, { io });

        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        const callback = vi.fn();
        await handler({ method: `${sessionId}:permission`, params: { requestId: "perm-1" } }, callback);

        expect(inMock).not.toHaveBeenCalled();
        expect(target.emitWithAck).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({
            ok: false,
            errorCode: RPC_ERROR_CODES.FORBIDDEN,
        }));
    });

    it("returns METHOD_NOT_AVAILABLE when the room stays empty", async () => {
        const { io } = createIo({
            [`rpc:${accountId}:missing-method`]: [[]],
        });
        const callerSocket = createAuthenticatedFakeSocket({
            id: "caller-socket",
            emit: vi.fn(),
        });

        rpcHandler(accountId, callerSocket as unknown as Socket, { io });

        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        const callback = vi.fn();
        await handler({ method: "missing-method", params: {} }, callback);

        expect(callback).toHaveBeenCalledWith({
            ok: false,
            error: "RPC method not available",
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
    });

    it("preserves an explicit longer caller timeout for capabilities RPCs", async () => {
        const target = createTarget("target-socket", { ok: true, result: "{}" });
        const { io } = createIo({
            [`rpc:${accountId}:${machineId}:capabilities.invoke`]: [[target.socket]],
        });
        const callerSocket = createAuthenticatedFakeSocket({
            id: "caller-socket",
            emit: vi.fn(),
        });

        rpcHandler(accountId, callerSocket as unknown as Socket, { io });

        const handler = getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL);
        const callback = vi.fn();
        await handler({ method: `${machineId}:capabilities.invoke`, params: { id: "cli.gemini" }, timeoutMs: 120000 }, callback);

        expect(target.socket.timeout).toHaveBeenCalledWith(120000, { rejectOnDisconnect: true });
        expect(target.emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, {
            method: `${machineId}:capabilities.invoke`,
            params: { id: "cli.gemini" },
            callerAuthority: "present_user",
            timeoutMs: 120000,
        });
        expect(callback).toHaveBeenCalledWith({
            ok: true,
            result: { ok: true, result: "{}" },
        });
    });

    // The daemon's raw Browser and Computer control routes admit only present_user (SEC-FIX-1101 S2).
    it.each([
        ['daemon.computer.personal.actions.execute', "present_user"],
        ['daemon.computer.personal.actions.execute', "account_automation"],
        [RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH, "present_user"],
        [RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE, "present_user"],
        [RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH, "account_automation"],
        [RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE, "account_automation"],
    ] as const)("forwards %s human takeover with the caller credential's %s authority", async (rpcMethod, authAuthority) => {
        const method = `${machineId}:${rpcMethod}`;
        const target = createTarget(`takeover-${authAuthority}`, { ok: true });
        const { io } = createIo({ [`rpc:${accountId}:${method}`]: [[target.socket]] });
        const callerSocket = createAuthenticatedFakeSocket({ id: `ui-${authAuthority}`, emit: vi.fn(), data: { authAuthority } });
        rpcHandler(accountId, callerSocket as unknown as Socket, { io });
        const callback = vi.fn();
        await getSocketHandler(callerSocket, SOCKET_RPC_EVENTS.CALL)({ method, params: "opaque-control" }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        expect(target.emitWithAck.mock.calls[0]?.[1]).toMatchObject({ method, callerAuthority: authAuthority });
    });
});
