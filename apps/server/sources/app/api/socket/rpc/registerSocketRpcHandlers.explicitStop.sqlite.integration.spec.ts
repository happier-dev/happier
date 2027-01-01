import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Socket } from "socket.io";

import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { RPC_ERROR_CODES, RPC_METHODS } from "@happier-dev/protocol/rpc";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import { INPUT_STOPPED_BEFORE_READ, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from "@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason";
import { SessionForkRpcResultSchema } from "@happier-dev/protocol/sessions/fork";
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilitySocketAuthV1 } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";

import { evaluateAccountStoredContentSocketCompatibility } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { eventRouter } from "@/app/events/eventRouter";
import { removeMachineAccessGrantInTx } from "@/app/machines/machineAccess";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { enqueuePendingMessage } from "@/app/session/pending/pendingMessageService";
import { applySessionTurnMutation } from "@/app/session/sessionWriteService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";

import { createFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from "../../testkit/socketHarness";
import { registerSocketRpcHandlers } from "./registerSocketRpcHandlers";
import { sessionPendingRoutes } from "../../routes/session/pendingRoutes";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";

describe("explicit machine stop RPC on SQLite", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-dev-explicit-stop-rpc-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
        });
    });
    beforeEach(() => harness.resetEnv());
    afterAll(async () => await harness.close());

    it.each(["guest with a usage-limit refusal", "owner of an idle Session", "owner with a non-limit failure"] as const)(
        "routes an undelivered turn Stop for the %s", async scenario => {
            const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" } });
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), encryptionMode: "plain", metadata: '{"t":"plain","v":{}}' },
            });
            const turnId = randomUUID();
            const isGuest = scenario === "guest with a usage-limit refusal";
            const callerAccount = isGuest
                ? await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" } })
                : owner;
            if (isGuest) {
                await db.sessionGrant.create({
                    data: { principalKind: "account", sessionId: session.id, createdByAccountId: owner.id,
                        accountId: callerAccount.id, accessLevel: "edit", canApprovePermissions: false },
                });
            }
            if (scenario !== "owner of an idle Session") {
                const turn = { v: 1, sessionId: session.id, turnId } as const;
                const mutate = async (mutation: unknown) => {
                    expect(await applySessionTurnMutation({
                        actorUserId: owner.id, authentication: createPresentUserSessionAccessAuthentication(), mutation,
                    })).toMatchObject({ ok: true, didApply: true });
                };
                await mutate({ ...turn, action: "begin", provider: "claude", mutationId: "begin", observedAt: 100 });
                await mutate({ ...turn, action: "fail", mutationId: "refusal", observedAt: 200, issue: {
                    v: 1, scope: "primary_session", status: "failed", occurredAt: 200,
                    ...(isGuest ? { code: "usage_limit", source: "usage_limit" } : { code: "test_failure", source: "unknown" }),
                } });
            }

            const pendingInput = {
                actorUserId: owner.id, authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id,
                localId: randomUUID(), content: { t: "plain", v: { role: "user", content: { type: "text", text: "My next message" } } },
            } as const;
            if (isGuest) {
                await db.session.update({ where: { id: session.id }, data: { active: true } });
                const queued = await enqueuePendingMessage({ ...pendingInput, requestedAction: { v: 1, kind: "enqueue" } });
                expect(queued, JSON.stringify(queued)).toMatchObject({ ok: true, didWrite: true });
                await db.session.update({ where: { id: session.id }, data: { active: false } });
            }
            const readTurn = () => db.session.findUniqueOrThrow({
                where: { id: session.id }, select: { latestTurnId: true, latestTurnStatus: true, lastRuntimeIssue: true },
            });
            const countReceipts = () => db.sessionTurnMutationReceipt.count({ where: { sessionId: session.id } });
            const beforeStop = await readTurn();
            const receiptsBeforeStop = await countReceipts();

            const caller = createFakeSocket({ data: {
                clientType: "user-scoped", authAuthority: "present_user", authTokenAuthenticationEvidence: [],
            } });
            registerSocketRpcHandlers({
                userId: callerAccount.id, socket: caller as unknown as Socket,
                io: createSocketRoomDiscoveryHarness(async () => []),
                sessionPublisherPresence: createSessionPublisherPresence(),
            });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
                method: `${session.id}:abort`, params: {},
                authorization: { kind: "session.write", sessionId: session.id },
            }, callback);

            expect(callback).toHaveBeenCalledOnce();
            const latest = await readTurn();
            if (isGuest) {
                expect(callback).toHaveBeenCalledWith({ ok: true, result: null });
                expect(latest).toMatchObject({ latestTurnId: turnId, latestTurnStatus: "cancelled", lastRuntimeIssue: null });
                const readPending = () => db.sessionPendingMessage.findMany({
                    where: { sessionId: session.id }, orderBy: { position: "asc" },
                    select: { localId: true, status: true, deliveryState: true, deliveryBlockedReason: true, deliveryFailure: true },
                });
                const stoppedInput = {
                    localId: pendingInput.localId, status: "queued", deliveryState: "blocked",
                    deliveryBlockedReason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
                    deliveryFailure: expect.objectContaining({ code: INPUT_STOPPED_BEFORE_READ }),
                };
                expect(await readPending()).toEqual([stoppedInput]);

                const laterLocalId = randomUUID();
                await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                    const continuationLocalId = `connected-service-continuation:${randomUUID().replaceAll("-", "")}`;
                    const postPending = (payload: Record<string, unknown>) => app.inject({
                        method: "POST",
                        url: `/v2/sessions/${session.id}/pending`,
                        headers: { "x-test-user-id": owner.id },
                        payload,
                    });
                    const continueAfterStop = () => postPending({
                        localId: continuationLocalId,
                        messageRole: "user", requestedAction: { v: 1, kind: "send_now" },
                        content: { t: "plain", v: { role: "user", content: { type: "text", text: "Continue" } } },
                    });

                    const refusal = await continueAfterStop();
                    expect(refusal.statusCode, refusal.body).toBe(400);
                    expect(refusal.json()).toMatchObject({ code: "session_input_cancelled" });

                    const queued = await postPending({
                        localId: laterLocalId, messageRole: "user", requestedAction: { v: 1, kind: "enqueue" },
                        content: pendingInput.content,
                    });
                    expect(queued.statusCode, queued.body).toBe(200);

                    const takeover = await continueAfterStop();
                    expect(takeover.statusCode, takeover.body).toBe(200);
                    expect(takeover.json()).toMatchObject({ suppressed: true });
                    const readActivation = () => db.session.findUniqueOrThrow({
                        where: { id: session.id },
                        select: { pendingActivationRequestId: true, pendingActivationStatus: true, pendingActivationRequestedAt: true },
                    });
                    const activation = await readActivation();
                    expect(activation).toMatchObject({
                        pendingActivationRequestId: pendingInput.localId, pendingActivationStatus: "waiting",
                    });

                    const replay = await continueAfterStop();
                    expect(replay.statusCode, replay.body).toBe(200);
                    expect(replay.json()).toMatchObject({ suppressed: true });
                    expect(await readActivation()).toEqual(activation);

                    const conditional = await enqueuePendingMessage({
                        ...pendingInput,
                        localId: `connected-service-continuation:${randomUUID().replaceAll("-", "")}`,
                        requestedAction: { v: 1, kind: "send_now" },
                        admissionMode: "continuation_if_no_queued_user_input",
                        content: { t: "plain", v: { role: "user", content: { type: "text", text: "Continue" } } },
                    });
                    expect(conditional).toMatchObject({ ok: true, suppressed: true, didWrite: false });
                    expect(await readActivation()).toEqual(activation);
                });
                expect(await readPending()).toEqual([pendingInput.localId, laterLocalId].map(localId => ({
                    localId, status: "queued", deliveryState: null, deliveryBlockedReason: null, deliveryFailure: null,
                })));
                expect(await db.session.findUniqueOrThrow({
                    where: { id: session.id }, select: { pendingCount: true, pendingBlockedCount: true },
                })).toEqual({ pendingCount: 2, pendingBlockedCount: 0 });
            } else {
                expect(callback).toHaveBeenCalledWith(expect.objectContaining({
                    ok: false, errorCode: "target_unavailable", effectAttempted: false,
                }));
                expect(latest).toEqual(beforeStop);
                expect(await countReceipts()).toBe(receiptsBeforeStop);
            }
        },
    );

    it.each([RPC_METHODS.SESSION_FORK, RPC_METHODS.SESSION_FORK_PROVIDER_SAFE,
        RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY, RPC_METHODS.SESSION_AGENT_TRANSITION])(
        "registers and relays Machine-owned lifecycle %s only with source Session authority", async rpcMethod => {
            const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
            const machineId = `machine-${randomUUID()}`;
            await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
            const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" } });
            const other = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
            const foreignSession = await db.session.create({ data: { accountId: other.id, tag: randomUUID(), metadata: "{}" } });
            const method = `${machineId}:${rpcMethod}`;
            const result = SessionForkRpcResultSchema.parse({ ok: true, childSessionId: "child-created" });
            const targetEffect = vi.fn(async () => result);
            const join = vi.fn(async (_room: string) => {});
            const daemon = Object.assign(createFakeSocket({ id: "lifecycle-daemon", data: { clientType: "machine-scoped", machineId },
                timeout: () => ({ emitWithAck: targetEffect }) }), { join });
            // Socket.IO is the network boundary; registration, relay admission and SQLite access stay real.
            const io = createSocketRoomDiscoveryHarness(async () => [daemon]);
            registerSocketRpcHandlers({ userId: owner.id, socket: daemon as unknown as Socket, io });
            await triggerSocketHandler(daemon, SOCKET_RPC_EVENTS.REGISTER, { method });
            expect(daemon.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REGISTERED, { method });
            expect(join).toHaveBeenCalled();

            const caller = createFakeSocket({ data: { clientType: "user-scoped", authAuthority: "present_user", authTokenAuthenticationEvidence: [] } });
            registerSocketRpcHandlers({ userId: owner.id, socket: caller as unknown as Socket, io });
            const callback = vi.fn();
            for (const authorization of [undefined, { kind: "session.write", sessionId: foreignSession.id }]) {
                await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: "opaque-lifecycle-request", authorization }, callback);
                expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
            }
            expect(targetEffect).not.toHaveBeenCalled();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: "opaque-lifecycle-request",
                authorization: { kind: "session.write", sessionId: session.id } }, callback);
            expect(callback).toHaveBeenLastCalledWith({ ok: true, result });
            expect(targetEffect).toHaveBeenCalledOnce();
        },
    );

    it.each(["available", "unavailable"] as const)("acknowledges Stop after durable close when realtime publication is %s", async publication => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}` },
            select: { id: true },
        });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `session-${randomUUID()}`,
                metadata: "{}",
                active: false,
                runtimeActivityState: "unknown",
                runtimeActivityActiveCount: 0,
                runtimeActivityRevision: 0n,
            },
            select: { id: true },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: session.id, data: "encrypted" },
        });

        const presence = createSessionPublisherPresence();
        const registered = await presence.registerPublisher({
            socket: {},
            binding: { accountId: owner.id, machineId, sessionId: session.id },
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (registered.status !== "registered") throw new Error("expected publisher registration");

        const method = `${machineId}:${RPC_METHODS.STOP_SESSION}`;
        const targetEmitWithAck = vi.fn().mockResolvedValue({
            v: 1,
            result: "opaque-encrypted-stop-result",
            acknowledgement: {
                kind: "session.stop",
                status: "stopped",
            },
        });
        const target = {
            id: "target-socket",
            data: { clientType: "machine-scoped", machineId },
            timeout: vi.fn(() => ({ emitWithAck: targetEmitWithAck })),
        };
        const io = createSocketRoomDiscoveryHarness(async () => [target]);
        const caller = createFakeSocket({
            id: "caller-socket",
            data: {
                clientType: "user-scoped",
                authAuthority: "present_user",
                authTokenAuthenticationEvidence: [],
            },
        });
        const callback = vi.fn();

        registerSocketRpcHandlers({
            userId: owner.id,
            socket: caller as unknown as Socket,
            io,
            sessionPublisherPresence: presence,
        });
        const emitActivity = vi.spyOn(eventRouter, "emitEphemeral");
        if (publication === "unavailable") emitActivity.mockImplementationOnce(() => {
            throw new Error("Realtime transport disconnected");
        });
        try {
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
                method,
                params: "opaque-encrypted-stop-request",
                authorization: {
                    kind: "session.write",
                    sessionId: session.id,
                },
            }, callback);
            expect(emitActivity).toHaveBeenCalled();
        } finally {
            emitActivity.mockRestore();
        }

        expect(targetEmitWithAck).toHaveBeenCalledOnce();
        expect(targetEmitWithAck).toHaveBeenCalledWith(
            SOCKET_RPC_EVENTS.REQUEST,
            {
                method,
                params: "opaque-encrypted-stop-request",
                callerAuthority: "present_user",
                authorization: {
                    kind: "session.write",
                    authority: "sessionOwner",
                    sessionId: session.id,
                },
                timeoutMs: 30_000,
                transportResponseEnvelopeVersion: 1,
            },
        );
        expect(callback).toHaveBeenCalledWith({
            ok: true,
            result: "opaque-encrypted-stop-result",
        });
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { active: true },
        })).resolves.toEqual({ active: false });

        const replacementPublisherSocket = {};
        const replacementRegistered = await presence.registerPublisher({
            socket: replacementPublisherSocket,
            binding: { accountId: owner.id, machineId, sessionId: session.id },
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        if (replacementRegistered.status !== "registered") {
            throw new Error("expected replacement publisher registration");
        }
        targetEmitWithAck.mockResolvedValueOnce("opaque-encrypted-incomplete-result");
        callback.mockClear();

        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
            method,
            params: "opaque-encrypted-second-stop-request",
            authorization: {
                kind: "session.write",
                sessionId: session.id,
            },
        }, callback);

        expect(callback).toHaveBeenCalledWith({
            ok: true,
            result: "opaque-encrypted-incomplete-result",
        });
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { active: true },
        })).resolves.toEqual({ active: true });

        // Resumed while the Stop still ran: the Stop is done, the new runner stays, and the person sees no error.
        targetEmitWithAck.mockImplementationOnce(async () => {
            expect((await presence.registerPublisher({
                socket: {},
                binding: { accountId: owner.id, machineId, sessionId: session.id },
                completeActivitySnapshot: { state: "active", activeCount: 1 },
            })).status).toBe("registered");
            return { v: 1, result: "opaque-encrypted-stop-result", acknowledgement: { kind: "session.stop", status: "stopped" } };
        });
        callback.mockClear();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: "opaque-encrypted-third-stop-request",
            authorization: { kind: "session.write", sessionId: session.id } }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: true, result: "opaque-encrypted-stop-result" });
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { active: true },
        })).resolves.toEqual({ active: true });
    });

    it("lets a person stop their own Session after their Machine access ended, and opens nothing else", async () => {
        const [owner, person, stranger] = await Promise.all([0, 1, 2].map(() => db.account.create({ data: { encryptionMode: "plain" } })));
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner!.id, active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
            metadata: encodePlainMachineStoredContent({ host: "shared", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/shared", happyHomeDir: "/home/shared/.happier" }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")) } });
        const grant = { actorAccountId: owner!.id, machineId: machine.id, principal: { kind: "account" as const, accountId: person!.id } };
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: "view" }))).toMatchObject({ kind: "saved" });
        const bindSession = async (accountId: string) => {
            const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" } });
            await db.accessKey.create({ data: { accountId, machineId: machine.id, sessionId: session.id, data: "session-key" } });
            return session;
        };
        const [session, ownerSession] = [await bindSession(person!.id), await bindSession(owner!.id)];
        const neverHere = await db.session.create({ data: { accountId: person!.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" } });
        const presence = createSessionPublisherPresence();
        expect(await presence.registerPublisher({ socket: {}, binding: { accountId: person!.id, machineId: machine.id, sessionId: session.id },
            completeActivitySnapshot: { state: "active", activeCount: 1 } })).toMatchObject({ status: "registered" });

        const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
            buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)).evaluation;
        // Only Socket.IO and the daemon's answer are substituted; registration, admission and storage are real.
        const daemonAnswer = vi.fn(async (_event: string, _request: unknown): Promise<unknown> => ({ v: 1, result: "running" }));
        const daemon = Object.assign(createFakeSocket({ id: "owner-daemon", data: { clientType: "machine-scoped", userId: owner!.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
            timeout: () => ({ emitWithAck: daemonAnswer }) }), { join: vi.fn(async (_room: string) => {}) });
        const io = createSocketRoomDiscoveryHarness(async () => [daemon]);
        registerSocketRpcHandlers({ userId: owner!.id, socket: daemon as unknown as Socket, io, sessionPublisherPresence: presence });
        const otherMethods = [RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.SESSION_FORK, RPC_METHODS.READ_FILE,
            RPC_METHODS.LIST_DIRECTORY, RPC_METHODS.BASH, RPC_METHODS.DAEMON_TERMINAL_ENSURE];
        for (const name of [RPC_METHODS.STOP_SESSION, ...otherMethods]) {
            await triggerSocketHandler(daemon, SOCKET_RPC_EVENTS.REGISTER, { method: `${machine.id}:${name}` });
        }
        const call = async (accountId: string, name: string, sessionId: string) => {
            const caller = createFakeSocket({ data: { clientType: "user-scoped", userId: accountId, authAuthority: "present_user",
                authTokenAuthenticationEvidence: [], accountStoredContentCompatibility } });
            registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method: `${machine.id}:${name}`, params: { sessionId },
                authorization: { kind: "session.write", sessionId } }, callback);
            return callback.mock.calls[0]?.[0];
        };
        // Control: the same route reaches the daemon while access lasts.
        expect(await call(person!.id, RPC_METHODS.STOP_SESSION, session.id)).toEqual({ ok: true, result: "running" });
        expect(daemonAnswer).toHaveBeenCalledOnce();

        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: "removed", effectiveAccess: "none" });
        daemonAnswer.mockClear();
        const forbidden = { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN };
        for (const name of otherMethods) expect(await call(person!.id, name, session.id), name).toMatchObject(forbidden);
        expect(await call(stranger!.id, RPC_METHODS.STOP_SESSION, session.id)).toMatchObject(forbidden);
        expect(await call(person!.id, RPC_METHODS.STOP_SESSION, ownerSession.id)).toMatchObject(forbidden);
        expect(await call(person!.id, RPC_METHODS.STOP_SESSION, neverHere.id)).toMatchObject(forbidden);
        expect(daemonAnswer).not.toHaveBeenCalled();

        daemonAnswer.mockResolvedValueOnce({ v: 1, result: "stopped", acknowledgement: { kind: "session.stop", status: "stopped" } });
        expect(await call(person!.id, RPC_METHODS.STOP_SESSION, session.id)).toEqual({ ok: true, result: "stopped" });
        // The daemon decides on the same person, Machine and installation the Home admitted.
        expect(daemonAnswer.mock.calls).toEqual([[SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
            machineAdmission: expect.objectContaining({ actorAccountId: person!.id, custodianAccountId: owner!.id,
                machineId: machine.id, installationId: machine.installationId, role: "use" }) })]]);
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { active: true } })).toEqual({ active: false });
    });
});
