import {
    admitAccountWritePolicy,
    createAccountScopedCryptoMaterialSnapshotV1,
    AutomationRunCauseSchema,
    SESSION_SERVER_START_DAEMON_RPC_METHOD_V1,
    sealAccountScopedBlobCiphertext,
    type AutomationRunCause,
    type SessionServerStartDispatchRequestV1,
} from "@happier-dev/protocol";
import {
    SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS,
} from "@happier-dev/protocol/rpc";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import type { Server } from "socket.io";
import { describe, expect, it, vi } from "vitest";

import {
    createSessionServerStartAutomationIngress,
    createSessionServerStartDaemonDispatcher,
} from "./sessionServerStartDispatcher";
import type { RpcAckResponseEmitter, RpcForwardTargetGuard } from "./rpc/_types";

/** Both stamped facts still hold. */
const CURRENT = { target: true, runClaim: true } as const;
/** The exact target Machine moved. */
const TARGET_LOST = { target: false, runClaim: true } as const;
/** The Run was cancelled, reclaimed, retried, or lost its lease. */
const RUN_CLAIM_LOST = { target: true, runClaim: false } as const;
const parsedRunCause = AutomationRunCauseSchema.parse({
    kind: "trigger",
    triggerId: "trigger-1",
    triggerRevision: 2,
    triggerKind: "pluginEvent",
    occurrenceKey: "A".repeat(43),
    occurredAt: 1_767_225_600_000,
    evidence: {
        eventRef: { pluginId: "com.acme.events", localId: "repository-event" },
        sourceSelectorId: "bd37e041-8d5c-4f9b-985d-101f43d32a41",
    },
});
if (parsedRunCause.kind !== "trigger" || parsedRunCause.triggerKind !== "pluginEvent") {
    throw new Error("Session server-start fixture cause must be a pluginEvent trigger cause");
}
const RUN_CAUSE: Extract<
    AutomationRunCause,
    { kind: "trigger"; triggerKind: "pluginEvent" }
> = parsedRunCause;

const request: SessionServerStartDispatchRequestV1 = {
    v: 1,
    kind: "session.serverStart.dispatch",
    target: {
        accountId: "account-1",
        machineId: "machine-1",
        machineInstallationId: "installation-1",
    },
    start: {
        automationId: "automation-1",
        runId: "run-1",
        attempt: 3,
        claimedByMachineId: "machine-source",
        cause: RUN_CAUSE,
        accountCurrentness: {
            mode: "plain",
            version: 7,
            contentKeyFingerprint: null,
        },
        // The server must preserve this opaque inner payload without parsing it.
        requestEnvelope: { t: "plain", v: { opaqueToServer: true } },
    },
};

const e2eeMaterial = createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret: new Uint8Array(32).fill(31) },
});

const e2eeRequest: SessionServerStartDispatchRequestV1 = {
    ...request,
    start: {
        ...request.start,
        accountCurrentness: {
            mode: 'e2ee',
            version: 8,
            contentKeyFingerprint: 'content-key-8',
        },
        requestEnvelope: {
            t: 'encrypted',
            // Deliberately not a Session V2 payload. The server may inspect
            // only its outer mode/purpose tag before exact target forwarding.
            c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'automation_session_start_request',
                material: e2eeMaterial.material,
                payload: { opaqueToServer: true },
                randomBytes: (length) => new Uint8Array(length).fill(32),
            }),
        },
    },
};

const ingressRequest = {
    v: 1,
    kind: "session.serverStart.ingress",
    runId: "run-1",
    attempt: 3,
    requestEnvelope: { t: "plain", v: { opaqueToServer: true } },
} as const;

const crossMachineDispatch: SessionServerStartDispatchRequestV1 = {
    ...request,
    target: { ...request.target, machineId: "machine-2", machineInstallationId: "installation-2" },
    start: { ...request.start, claimedByMachineId: "machine-1" },
};

const resolveCrossMachineDispatch = async () => ({ kind: "available" as const, dispatch: crossMachineDispatch });

describe("createSessionServerStartDaemonDispatcher", () => {
    it("forwards one opaque plain request only to the exact current machine daemon", async () => {
        const forwardRpc = vi.fn(async (_params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => ({
            ok: true as const,
            result: {
                type: "success" as const,
                disposition: "created" as const,
                sessionId: "session-1",
                executionTarget: { serverId: "server-1", machineId: "machine-1" },
                organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: "notRequested" as const },
            },
        }));
        const resolveCurrentTarget = vi.fn(async () => CURRENT);
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget,
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "success",
            disposition: "created",
            sessionId: "session-1",
            executionTarget: { serverId: "server-1", machineId: "machine-1" },
            organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: "notRequested" },
        });
        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            targetUserId: "account-1",
            method: `machine-1:${SESSION_SERVER_START_DAEMON_RPC_METHOD_V1}`,
            callParams: request,
            authorization: {
                kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_SERVER_START_SERVER_ORIGIN,
            },
        }));
        expect(forwardRpc.mock.calls[0]?.[0].targetGuard).toBeDefined();
        expect(forwardRpc.mock.calls[0]?.[0].targetGuard).not.toBeUndefined();
    });

    it("forwards the byte-21 E2EE outer request without Session V2 parsing or server key material", async () => {
        const forwardRpc = vi.fn(async () => ({
            ok: true as const,
            result: {
                type: 'success' as const,
                disposition: 'created' as const,
                sessionId: 'session-e2ee',
                executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
                organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: 'notRequested' as const },
            },
        }));
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget: async () => CURRENT,
        });

        await expect(dispatcher(e2eeRequest)).resolves.toEqual(expect.objectContaining({
            type: 'success',
            sessionId: 'session-e2ee',
        }));
        expect(forwardRpc).toHaveBeenCalledWith(expect.objectContaining({
            callParams: e2eeRequest,
        }));
    });

    it("fails closed before submitting when the server can no longer prove the frozen target/currentness", async () => {
        const target: RpcAckResponseEmitter = {
            id: "socket-1",
            data: {
                clientType: "machine-scoped",
                machineId: "machine-1",
                verifiedMachineInstallationId: "installation-1",
            },
            timeout: () => ({ emitWithAck: async () => ({}) }),
        };
        const operation = vi.fn(async () => ({ emitted: true }));
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("expected exact target guard");
            await expect(targetGuard.filterTargets([target])).resolves.toEqual([target]);
            await expect(targetGuard.runOperation({
                target,
                operation,
                readLatestTarget: async () => target,
            })).resolves.toEqual({ status: "unavailable" });
            return { ok: false as const, error: "target unavailable" };
        });
        const resolveCurrentTarget = vi.fn(async () => TARGET_LOST);
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget,
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(operation).not.toHaveBeenCalled();
        expect(resolveCurrentTarget).toHaveBeenCalledTimes(1);
    });

    it("never submits when the derived Run claim stops being current before the target operation", async () => {
        const target: RpcAckResponseEmitter = {
            id: "socket-1",
            data: {
                clientType: "machine-scoped",
                machineId: "machine-1",
                verifiedMachineInstallationId: "installation-1",
            },
            timeout: () => ({ emitWithAck: async () => ({}) }),
        };
        const operation = vi.fn(async () => ({ emitted: true }));
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("expected exact target guard");
            await expect(targetGuard.filterTargets([target])).resolves.toEqual([target]);
            await expect(targetGuard.runOperation({
                target,
                operation,
                readLatestTarget: async () => target,
            })).resolves.toEqual({ status: "unavailable" });
            return { ok: false as const, error: "target unavailable" };
        });
        const resolveCurrentTarget = vi.fn(async () => RUN_CLAIM_LOST);
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget,
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(operation).not.toHaveBeenCalled();
        expect(resolveCurrentTarget).toHaveBeenCalledTimes(1);
    });

    it("checks currentness once before submission and keeps a committed Session identity without post-response re-reads", async () => {
        const target: RpcAckResponseEmitter = {
            id: "socket-1",
            data: {
                clientType: "machine-scoped",
                machineId: "machine-1",
                verifiedMachineInstallationId: "installation-1",
            },
            timeout: () => ({ emitWithAck: async () => ({}) }),
        };
        const committed = {
            type: "success" as const,
            disposition: "created" as const,
            sessionId: "session-committed",
            executionTarget: { serverId: "server-1", machineId: "machine-1" },
            organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: "notRequested" as const },
        };
        const operation = vi.fn(async () => committed);
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("expected exact target guard");
            await expect(targetGuard.filterTargets([target])).resolves.toEqual([target]);
            const guarded = await targetGuard.runOperation({
                target,
                operation,
                readLatestTarget: async () => target,
            });
            if (guarded.status !== "current") throw new Error("expected a current guarded operation");
            return { ok: true as const, result: guarded.value };
        });
        // One pre-submit check sees current; any hypothetical second read would
        // see TARGET_LOST/RUN_CLAIM_LOST, proving no post-response revocation runs.
        const resolveCurrentTarget = vi.fn()
            .mockResolvedValueOnce(CURRENT)
            .mockResolvedValue(TARGET_LOST);
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget,
        });

        await expect(dispatcher(request)).resolves.toEqual(committed);
        expect(operation).toHaveBeenCalledTimes(1);
        expect(resolveCurrentTarget).toHaveBeenCalledTimes(1);
    });

    it("revalidates currentness at the selected Socket target before it can emit", async () => {
        const target: RpcAckResponseEmitter = {
            id: "socket-1",
            data: {
                clientType: "machine-scoped",
                machineId: "machine-1",
                verifiedMachineInstallationId: "installation-1",
            },
            timeout: () => ({ emitWithAck: async () => ({}) }),
        };
        const operation = vi.fn(async () => ({ emitted: true }));
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("expected exact target guard");
            await expect(targetGuard.filterTargets([target])).resolves.toEqual([target]);
            await expect(targetGuard.runOperation({
                target,
                operation,
                readLatestTarget: async () => target,
            })).resolves.toEqual({ status: "unavailable" });
            return { ok: false as const, error: "target unavailable" };
        });
        const resolveCurrentTarget = vi.fn(async () => TARGET_LOST);
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget,
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(operation).not.toHaveBeenCalled();
        expect(resolveCurrentTarget).toHaveBeenCalledTimes(1);
    });

    it.each([
        {
            name: "an absent installation attestation",
            data: { clientType: "machine-scoped", machineId: "machine-1" },
        },
        {
            name: "a substitute installation attestation",
            data: {
                clientType: "machine-scoped",
                machineId: "machine-1",
                verifiedMachineInstallationId: "installation-substitute",
            },
        },
    ])("refuses a same-machine Socket with $name", async ({ data }) => {
        const target: RpcAckResponseEmitter = {
            id: "substitute-socket",
            data,
            timeout: () => ({ emitWithAck: async () => ({}) }),
        };
        const operation = vi.fn(async () => ({ emitted: true }));
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("expected exact target guard");
            await expect(targetGuard.filterTargets([target])).resolves.toEqual([]);
            await expect(targetGuard.runOperation({
                target,
                operation,
                readLatestTarget: async () => target,
            })).resolves.toEqual({ status: "unavailable" });
            return { ok: false as const, error: "target unavailable" };
        });
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget: async () => CURRENT,
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(operation).not.toHaveBeenCalled();
    });

    it("rejects a replaced installation before submission without discarding an already-committed response", async () => {
        const selectedTarget: RpcAckResponseEmitter = {
            id: "socket-1",
            data: {
                clientType: "machine-scoped",
                machineId: "machine-1",
                verifiedMachineInstallationId: "installation-1",
            },
            timeout: () => ({ emitWithAck: async () => ({}) }),
        };
        const replacementTarget: RpcAckResponseEmitter = {
            ...selectedTarget,
            data: {
                clientType: "machine-scoped",
                machineId: "machine-1",
                verifiedMachineInstallationId: "installation-replaced",
            },
        };
        const operation = vi.fn(async () => ({ emitted: true }));
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("expected exact target guard");
            await expect(targetGuard.runOperation({
                target: selectedTarget,
                operation,
                readLatestTarget: async () => replacementTarget,
            })).resolves.toEqual({ status: "unavailable" });
            return { ok: false as const, error: "target unavailable" };
        });
        const resolveCurrentTarget = vi.fn(async () => CURRENT);
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget,
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(operation).not.toHaveBeenCalled();
        expect(resolveCurrentTarget).not.toHaveBeenCalled();
    });

    it("rejects malformed outer dispatch bytes without treating them as a target failure", async () => {
        const forwardRpc = vi.fn();
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget: async () => CURRENT,
        });

        await expect(dispatcher({ ...request, start: { ...request.start, requestEnvelope: { t: "encrypted", c: "x" } } }))
            .resolves.toEqual({
                type: "error",
                code: "invalid_input",
                retryable: false,
            });
        expect(forwardRpc).not.toHaveBeenCalled();
    });

    it("preserves a returned canonical success when cancellation arrives after the daemon response", async () => {
        const controller = new AbortController();
        const emit = vi.fn();
        const to = vi.fn(() => ({ emit }));
        const forwardRpc = vi.fn(async (params: Readonly<{
            cancellation?: Readonly<{
                onTargetSelected: (target: Readonly<{ id: string }>) => void;
            }>;
        }>) => {
            params.cancellation?.onTargetSelected({ id: "socket-1" });
            controller.abort(new Error("Automation run cancelled"));
            return {
                ok: true as const,
                result: {
                    type: "success" as const,
                    disposition: "created" as const,
                    sessionId: "session-1",
                    executionTarget: { serverId: "server-1", machineId: "machine-1" },
                    organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: "notRequested" as const },
                },
            };
        });
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: { to } as unknown as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget: async () => CURRENT,
        });

        await expect(dispatcher(request, { signal: controller.signal })).resolves.toEqual({
            type: "success",
            disposition: "created",
            sessionId: "session-1",
            executionTarget: { serverId: "server-1", machineId: "machine-1" },
            organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: "notRequested" },
        });
        expect(to).toHaveBeenCalledWith("socket-1");
        expect(emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CANCEL, {
            requestId: expect.any(String),
        });
    });

    it("returns canonical pending unknown after a post-emission abort or lost acknowledgement", async () => {
        const controller = new AbortController();
        const forwardRpc = vi.fn(async (params: Readonly<{
            onSubmittedUnknown?: () => void;
        }>) => {
            controller.abort(new Error("caller stopped waiting after dispatch"));
            params.onSubmittedUnknown?.();
            return {
                ok: false as const,
                error: "operation has timed out",
            };
        });
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget: async () => CURRENT,
        });

        await expect(dispatcher(request, { signal: controller.signal })).resolves.toEqual({
            type: "pending",
            retryWithSameCreationKey: true,
            outcome: "unknown",
        });
    });

    it("keeps a pre-selection cancellation cancelled", async () => {
        const controller = new AbortController();
        controller.abort(new Error("caller cancelled before target selection"));
        const forwardRpc = vi.fn();
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
            resolveCurrentTarget: async () => CURRENT,
        });

        await expect(dispatcher(request, { signal: controller.signal })).resolves.toEqual({
            type: "error",
            code: "cancelled",
            retryable: true,
        });
        expect(forwardRpc).not.toHaveBeenCalled();
    });
});

describe("Session server-start Automation ingress", () => {
    it("routes source-machine starts through the closed Socket bridge before Run retention", async () => {
        const forward = vi.fn(async () => ({
            type: "error" as const,
            code: "target_unavailable" as const,
            retryable: true,
        }));
        const retainProducedSession = vi.fn(async () => ({ retained: true }));
        const ingress = createSessionServerStartAutomationIngress({
            forward,
            resolveDispatch: resolveCrossMachineDispatch,
            retainProducedSession,
        });

        await expect(ingress({
            accountId: "account-1",
            sourceMachineId: "machine-1",
            request: ingressRequest,
        })).resolves.toEqual({
            v: 1,
            kind: "result",
            result: { type: "error", code: "target_unavailable", retryable: true },
        });
        expect(forward).toHaveBeenCalledOnce();
        expect(retainProducedSession).not.toHaveBeenCalled();

        const localResolve = async () => ({
            kind: "available" as const,
            dispatch: { ...crossMachineDispatch, target: request.target },
        });
        const localForward = vi.fn(async () => ({
            type: "success" as const,
            disposition: "created" as const,
            sessionId: "session-local-retained",
            executionTarget: { serverId: "server-1", machineId: "machine-1" },
            organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: "notRequested" as const },
        }));
        const localIngress = createSessionServerStartAutomationIngress({
            forward: localForward,
            resolveDispatch: localResolve,
            retainProducedSession,
        });
        await expect(localIngress({
            accountId: "account-1",
            sourceMachineId: "machine-1",
            request: ingressRequest,
        })).resolves.toEqual(expect.objectContaining({
            v: 1,
            kind: "result",
            result: expect.objectContaining({ type: "success", sessionId: "session-local-retained" }),
        }));
        expect(localForward).toHaveBeenCalledOnce();
        expect(retainProducedSession).toHaveBeenCalledWith(expect.objectContaining({
            accountId: "account-1",
            machineId: "machine-1",
            runId: "run-1",
            attempt: 3,
            result: expect.objectContaining({ type: "success", sessionId: "session-local-retained" }),
        }));
    });

    it("awaits Run-produced Session retention before acknowledging a cross-machine success", async () => {
        let resolveRetention!: () => void;
        const retainProducedSession = vi.fn(async () => await new Promise<unknown>((resolve) => {
            resolveRetention = () => resolve({ retained: true });
        }));
        const forward = vi.fn(async () => ({
            type: "success" as const,
            disposition: "created" as const,
            sessionId: "session-retained-before-ack",
            executionTarget: { serverId: "server-1", machineId: "machine-2" },
            organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: "notRequested" as const },
        }));
        const ingress = createSessionServerStartAutomationIngress({
            forward,
            resolveDispatch: resolveCrossMachineDispatch,
            retainProducedSession,
        });

        const response = ingress({
            accountId: "account-1",
            sourceMachineId: "machine-1",
            request: ingressRequest,
        });
        await vi.waitFor(() => expect(retainProducedSession).toHaveBeenCalledOnce());
        expect(retainProducedSession).toHaveBeenCalledWith({
            accountId: "account-1",
            machineId: "machine-1",
            runId: "run-1",
            attempt: 3,
            result: expect.objectContaining({
                type: "success",
                sessionId: "session-retained-before-ack",
            }),
        });
        let acknowledged = false;
        void response.then(() => {
            acknowledged = true;
        });
        await Promise.resolve();
        expect(acknowledged).toBe(false);

        resolveRetention();
        await expect(response).resolves.toEqual({
            v: 1,
            kind: "result",
            result: expect.objectContaining({
                type: "success",
                sessionId: "session-retained-before-ack",
            }),
        });
    });

    it("downgrades a cross-machine success when canonical Run retention cannot be established", async () => {
        const retainProducedSession = vi.fn(async () => null);
        const ingress = createSessionServerStartAutomationIngress({
            forward: async () => ({
                type: "success" as const,
                disposition: "created" as const,
                sessionId: "session-not-retained",
                executionTarget: { serverId: "server-1", machineId: "machine-2" },
                organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: "notRequested" as const },
            }),
            resolveDispatch: resolveCrossMachineDispatch,
            retainProducedSession,
        });

        await expect(ingress({
            accountId: "account-1",
            sourceMachineId: "machine-1",
            request: ingressRequest,
        })).resolves.toEqual({
            v: 1,
            kind: "result",
            result: { type: "pending", retryWithSameCreationKey: true, outcome: "unknown" },
        });
        expect(retainProducedSession).toHaveBeenCalledOnce();
    });

    it("returns one observable cross-machine pending outcome without attempting Session retention", async () => {
        const retainProducedSession = vi.fn(async () => ({ retained: true }));
        const forward = vi.fn(async () => ({
            type: "pending" as const,
            retryWithSameCreationKey: true as const,
            outcome: "unknown" as const,
        }));
        const ingress = createSessionServerStartAutomationIngress({
            forward,
            resolveDispatch: resolveCrossMachineDispatch,
            retainProducedSession,
        });

        await expect(ingress({
            accountId: "account-1",
            sourceMachineId: "machine-1",
            request: ingressRequest,
        })).resolves.toEqual({
            v: 1,
            kind: "result",
            result: { type: "pending", retryWithSameCreationKey: true, outcome: "unknown" },
        });
        expect(retainProducedSession).not.toHaveBeenCalled();
    });

    it('returns incompatible_target before any target effect when the current exact target lacks sessionSpawn', async () => {
        const forward = vi.fn();
        const ingress = createSessionServerStartAutomationIngress({
            forward,
            resolveDispatch: async () => ({ kind: 'incompatibleTarget' }),
        });

        await expect(ingress({
            accountId: 'account-1',
            sourceMachineId: 'machine-1',
            request: ingressRequest,
        })).resolves.toEqual({
            v: 1,
            kind: 'result',
            result: { type: 'error', code: 'incompatible_target', retryable: false },
        });
        expect(forward).not.toHaveBeenCalled();
    });

    it('wakes a parked managed target when session start hits machine_offline or target_unavailable, without waking on abort or submittedUnknown', async () => {
        const wakeManagedTarget = vi.fn(async () => {});
        const offlineDispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            resolveCurrentTarget: async () => CURRENT,
            wakeManagedTarget,
            forwardRpc: async () => {
                throw new Error("socket disconnected");
            },
        });
        await expect(offlineDispatcher(request)).resolves.toEqual({
            type: "error",
            code: "machine_offline",
            retryable: true,
        });
        expect(wakeManagedTarget).toHaveBeenCalledTimes(1);
        expect(wakeManagedTarget).toHaveBeenCalledWith(request);

        wakeManagedTarget.mockClear();
        const unavailableDispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            resolveCurrentTarget: async () => CURRENT,
            wakeManagedTarget,
            forwardRpc: async () => ({ ok: false, error: "RPC method not available" }),
        });
        await expect(unavailableDispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(wakeManagedTarget).toHaveBeenCalledTimes(1);

        wakeManagedTarget.mockClear();
        const unknownDispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            resolveCurrentTarget: async () => CURRENT,
            wakeManagedTarget,
            forwardRpc: async ({ onSubmittedUnknown }) => {
                onSubmittedUnknown?.();
                return { ok: false, error: "ack timeout" };
            },
        });
        await expect(unknownDispatcher(request)).resolves.toEqual({
            type: "pending",
            retryWithSameCreationKey: true,
            outcome: "unknown",
        });
        expect(wakeManagedTarget).not.toHaveBeenCalled();
    });
});
