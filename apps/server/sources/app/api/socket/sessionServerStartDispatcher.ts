import { randomUUID } from "node:crypto";

import { SESSION_SERVER_START_DAEMON_RPC_METHOD_V1, SessionServerStartIngressRequestV1Schema, SessionServerStartDispatchRequestV1Schema, SessionServerStartDispatchResultV1Schema, type SessionServerStartDispatchRequestV1, type SessionServerStartDispatchResultV1, type SessionServerStartIngressResponseV1 } from '@happier-dev/protocol/sessions/creation/sessionServerStartV1';
import { parseAutomationRunExecutionRecipeV1, validateAutomationRunExecutionRecipeOuterV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { supportsMachineOperationProtocolCapabilityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { validateAutomationSessionStartRequestEnvelopeOuterForModeV1 } from '@happier-dev/protocol/automations/automationSessionStartRequestEnvelopeV1';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/socketRpc';
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import type { Server } from "socket.io";

import { fetchAutomationAccountCurrentnessWitnessTx } from "@/app/automations/automationAccountCurrentness";
import { automationRunCauseSelect } from "@/app/automations/automationPersistenceSelect";
import {
    decodeAutomationRunCause,
    isAutomationCauseRow,
    type AutomationCauseRow,
    type CauseRow,
} from "@/app/automations/automationRunCauseCodec";
import { retainAutomationRunProducedSession } from "@/app/automations/automationRunService";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { publishManagedSessionStartWakeInTx } from "@/app/machines/managed/managedWake";
import { workerLeaseActiveWhere } from "@/app/workers/workerLeaseContract";
import { inReadSnapshot, inTx } from "@/storage/inTx";

import { forwardRpcCall, type RpcForwardResult } from "./rpc/forwardRpcCall";
import { createExactMachineInstallationTargetGuard } from "./rpc/exactMachineTargetGuard";
import type { RpcAckResponseEmitter } from "./rpc/_types";

export type SessionServerStartForwardRpcCall = typeof forwardRpcCall;

/**
 * The two currentness facts a stamped dispatch depends on. They are read
 * together but consumed separately: every pre-submission decision needs both,
 * while post-response settlement keeps the incumbent target-only recheck so a
 * committed Session identity is still returned to its Run owner.
 */
type SessionServerStartCurrentness = Readonly<{
    /** Exact target Machine availability, capability, and Account currentness. */
    target: boolean;
    /** Canonical Run state, claim, attempt, and lease correspondence. */
    runClaim: boolean;
}>;

type ResolveCurrentTarget = (
    request: SessionServerStartDispatchRequestV1,
) => Promise<SessionServerStartCurrentness>;

/**
 * The one predicate for "this Run still holds the claim this dispatch was
 * derived from". Ingress derivation and the pre-submit guard must not drift.
 */
function currentAutomationRunClaimWhere(params: Readonly<{
    accountId: string;
    runId: string;
    claimedByMachineId: string;
    attempt: number;
    now: Date;
}>) {
    return {
        id: params.runId,
        accountId: params.accountId,
        claimedByMachineId: params.claimedByMachineId,
        attempt: params.attempt,
        state: "running",
        leaseExpiresAt: workerLeaseActiveWhere(params.now),
    } as const;
}

function unavailable(): SessionServerStartDispatchResultV1 {
    return { type: "error", code: "target_unavailable", retryable: true };
}

function cancelled(): SessionServerStartDispatchResultV1 {
    return { type: "error", code: "cancelled", retryable: true };
}

function pendingUnknown(): SessionServerStartDispatchResultV1 {
    return { type: "pending", retryWithSameCreationKey: true, outcome: "unknown" };
}

async function resolveCurrentTargetFromServer(
    request: SessionServerStartDispatchRequestV1,
): Promise<SessionServerStartCurrentness> {
    return await inReadSnapshot(async (tx) => {
        const machine = await tx.machine.findFirst({
            where: {
                accountId: request.target.accountId,
                id: request.target.machineId,
                installationId: request.target.machineInstallationId,
            },
            select: {
                revokedAt: true,
                replacedByMachineId: true,
                operationProtocolCapabilities: true,
                operationProtocolCapabilitiesRevision: true,
            },
        });
        const machineCurrent = machine !== null
            && classifyMachineAvailabilityState(machine) === "available"
            && typeof machine.operationProtocolCapabilitiesRevision === "number"
            && machine.operationProtocolCapabilitiesRevision >= 1
            && supportsMachineOperationProtocolCapabilityV1(
                machine.operationProtocolCapabilities,
                "sessionSpawn",
            );
        if (!machineCurrent) {
            return { target: false, runClaim: false };
        }
        const currentness = await fetchAutomationAccountCurrentnessWitnessTx(tx, request.target.accountId);
        if (
            currentness === null
            || !sameAutomationAccountContentIdentityV1(
                request.start.accountCurrentness,
                currentness,
            )
        ) {
            return { target: false, runClaim: false };
        }
        const now = new Date();
        const runClaim = await tx.automationRun.findFirst({
            where: currentAutomationRunClaimWhere({
                accountId: request.target.accountId,
                runId: request.start.runId,
                claimedByMachineId: request.start.claimedByMachineId,
                attempt: request.start.attempt,
                now,
            }),
            select: { id: true },
        });
        return {
            target: true,
            runClaim: runClaim !== null,
        };
    });
}

/**
 * The sole server-origin bridge for Automation Session starts. It never opens
 * the opaque V2 request: it validates only server-held target/currentness
 * facts, then uses the reserved exact-machine Socket method.
 */
export function createSessionServerStartDaemonDispatcher(params: Readonly<{
    io: Server;
    forwardRpc?: SessionServerStartForwardRpcCall;
    /** Test boundary; production reads the canonical Account and Machine owners. */
    resolveCurrentTarget?: ResolveCurrentTarget;
    /** Test boundary; production wakes parked managed targets through managedWake. */
    wakeManagedTarget?: (request: SessionServerStartDispatchRequestV1) => Promise<void>;
}>): (
    raw: unknown,
    options?: Readonly<{ signal?: AbortSignal }>,
) => Promise<SessionServerStartDispatchResultV1> {
    const forwardRpc = params.forwardRpc ?? forwardRpcCall;
    const resolveCurrentTarget = params.resolveCurrentTarget ?? resolveCurrentTargetFromServer;
    const wakeManagedTarget = params.wakeManagedTarget ?? (async (req: SessionServerStartDispatchRequestV1) => {
        try {
            await inTx((tx) => publishManagedSessionStartWakeInTx(tx, {
                accountId: req.target.accountId,
                machineId: req.target.machineId,
                runId: req.start.runId,
            }));
        } catch {
            // Wake publication is best-effort and must never mask the typed dispatch result.
        }
    });

    return async (raw, options = {}): Promise<SessionServerStartDispatchResultV1> => {
        const parsed = SessionServerStartDispatchRequestV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { type: "error", code: "invalid_input", retryable: false };
        }
        if (options.signal?.aborted) return cancelled();

        const request = parsed.data;
        const currentForSubmission = async (): Promise<boolean> => {
            try {
                const currentness = await resolveCurrentTarget(request);
                return currentness.target && currentness.runClaim;
            } catch {
                return false;
            }
        };
        const targetGuard = createExactMachineInstallationTargetGuard({
            machineId: request.target.machineId,
            installationId: request.target.machineInstallationId,
            beforeSubmit: currentForSubmission,
        });
        const requestId = options.signal ? randomUUID() : null;
        let targetSocketId: string | null = null;
        let submittedUnknown = false;
        const forwardCancellation = requestId && options.signal
            ? {
                targetRequestId: requestId,
                signal: options.signal,
                onTargetSelected: (target: RpcAckResponseEmitter) => {
                    targetSocketId = target.id;
                },
            }
            : null;
        const cancelTarget = (): void => {
            if (!targetSocketId || !requestId) return;
            try {
                params.io.to(targetSocketId).emit(SOCKET_RPC_EVENTS.CANCEL, { requestId });
            } catch {
                // Cancellation is best effort at the transport boundary; the
                // daemon still sees the local timeout/currentness fences.
            }
        };
        options.signal?.addEventListener("abort", cancelTarget, { once: true });

        let forwarded: RpcForwardResult;
        try {
            forwarded = await forwardRpc({
                io: params.io,
                targetUserId: request.target.accountId,
                method: `${request.target.machineId}:${SESSION_SERVER_START_DAEMON_RPC_METHOD_V1}`,
                callParams: request,
                authorization: {
                    kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_SERVER_START_SERVER_ORIGIN,
                },
                targetGuard,
                onSubmittedUnknown: () => {
                    submittedUnknown = true;
                },
                ...(forwardCancellation ? { cancellation: forwardCancellation } : {}),
            });
        } catch {
            if (options.signal?.aborted) return cancelled();
            await wakeManagedTarget(request);
            return { type: "error", code: "machine_offline", retryable: true };
        } finally {
            options.signal?.removeEventListener("abort", cancelTarget);
        }
        if (!forwarded.ok) {
            if (submittedUnknown) return pendingUnknown();
            if (options.signal?.aborted) return cancelled();
            await wakeManagedTarget(request);
            return unavailable();
        }

        const result = SessionServerStartDispatchResultV1Schema.safeParse(forwarded.result);
        return result.success
            ? result.data
            : { type: "error", code: "spawn_failed", retryable: true };
    };
}

/** The ingress Run read: the complete immutable cause plus its claim facts. */
type SessionServerStartIngressRun = CauseRow & Readonly<{
    automationId: string | null;
    state: string;
    claimedByMachineId: string | null;
    attempt: number;
    leaseExpiresAt: Date | null;
    executionInputEnvelope: string | null;
}>;

type SessionServerStartIngressTargetMachine = Readonly<{
    id: string;
    accountId: string;
    installationId: string | null;
    revokedAt: Date | null;
    replacedByMachineId: string | null;
    operationProtocolCapabilities: unknown | null;
    operationProtocolCapabilitiesRevision: number | null;
}>;

type SessionServerStartIngressDispatchResolution =
    | Readonly<{ kind: "available"; dispatch: SessionServerStartDispatchRequestV1 }>
    | Readonly<{ kind: "unavailable" }>
    | Readonly<{ kind: "incompatibleTarget" }>;

type RetainSessionServerStartProducedSession = (params: {
    accountId: string;
    machineId: string;
    runId: string;
    attempt: number;
    result: SessionServerStartDispatchResultV1;
}) => Promise<unknown>;

function requiresProducedSessionRetention(result: SessionServerStartDispatchResultV1): boolean {
    return result.type === "success";
}

/**
 * Reconstructs the only server-stamped daemon request from authenticated socket
 * identity plus the active durable Run. In particular, no field from the
 * inbound ingress request supplies Account, Automation, origin, target,
 * installation, or Account-currentness authority.
 */
export function deriveSessionServerStartDispatchFromIngress(params: Readonly<{
    accountId: string;
    sourceMachineId: string;
    request: unknown;
    now: Date;
    accountCurrentness: Awaited<ReturnType<typeof fetchAutomationAccountCurrentnessWitnessTx>>;
    run: SessionServerStartIngressRun | null;
    targetMachine: SessionServerStartIngressTargetMachine | null;
}>): SessionServerStartDispatchRequestV1 | null {
    const request = SessionServerStartIngressRequestV1Schema.safeParse(params.request);
    if (!request.success || params.accountCurrentness === null) return null;
    const requestEnvelope = validateAutomationSessionStartRequestEnvelopeOuterForModeV1({
        mode: params.accountCurrentness.mode,
        envelope: request.data.requestEnvelope,
    });
    if (requestEnvelope.kind !== "available") return null;
    const run = params.run;
    if (
        run === null
        || !isAutomationCauseRow(run)
        || run.state !== "running"
        || run.claimedByMachineId !== params.sourceMachineId
        || run.attempt !== request.data.attempt
        || run.leaseExpiresAt === null
        || run.leaseExpiresAt.getTime() <= params.now.getTime()
    ) return null;

    const parsedRecipe = parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
    if (parsedRecipe.kind !== "available") return null;
    const outer = validateAutomationRunExecutionRecipeOuterV1({
        recipe: parsedRecipe.recipe,
        accountCurrentness: params.accountCurrentness,
    });
    if (outer.kind !== "available" || outer.recipe.target.kind !== "newSession") return null;

    const automationCauseRow: AutomationCauseRow = run;
    const cause = decodeAutomationRunCause(automationCauseRow);
    const targetMachine = params.targetMachine;
    const installationId = targetMachine?.installationId?.trim() ?? "";
    if (
        targetMachine === null
        || targetMachine.accountId !== params.accountId
        || targetMachine.id !== outer.recipe.target.spawn.executionTarget.machineId
        || !installationId
        || classifyMachineAvailabilityState(targetMachine) !== "available"
        || typeof targetMachine.operationProtocolCapabilitiesRevision !== "number"
        || targetMachine.operationProtocolCapabilitiesRevision < 1
        || !supportsMachineOperationProtocolCapabilityV1(
            targetMachine.operationProtocolCapabilities,
            "sessionSpawn",
        )
    ) return null;

    return {
        v: 1,
        kind: "session.serverStart.dispatch",
        target: {
            accountId: params.accountId,
            machineId: targetMachine.id,
            machineInstallationId: installationId,
        },
        start: {
            automationId: run.automationId,
            runId: request.data.runId,
            attempt: run.attempt,
            claimedByMachineId: params.sourceMachineId,
            cause,
            accountCurrentness: params.accountCurrentness,
            requestEnvelope: requestEnvelope.envelope,
        },
    };
}

function isIncompatibleSessionServerStartTarget(params: Readonly<{
    accountId: string;
    expectedMachineId: string;
    targetMachine: SessionServerStartIngressTargetMachine | null;
}>): boolean {
    const targetMachine = params.targetMachine;
    const installationId = targetMachine?.installationId?.trim() ?? "";
    if (
        targetMachine === null
        || targetMachine.accountId !== params.accountId
        || targetMachine.id !== params.expectedMachineId
        || !installationId
        || classifyMachineAvailabilityState(targetMachine) !== "available"
    ) return false;
    return typeof targetMachine.operationProtocolCapabilitiesRevision !== "number"
        || targetMachine.operationProtocolCapabilitiesRevision < 1
        || !supportsMachineOperationProtocolCapabilityV1(
            targetMachine.operationProtocolCapabilities,
            "sessionSpawn",
        );
}

async function resolveSessionServerStartDispatchFromServer(params: Readonly<{
    accountId: string;
    sourceMachineId: string;
    request: unknown;
}>): Promise<SessionServerStartIngressDispatchResolution> {
    const request = SessionServerStartIngressRequestV1Schema.safeParse(params.request);
    if (!request.success) return { kind: "unavailable" };

    return await inReadSnapshot(async (tx) => {
        const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(tx, params.accountId);
        if (accountCurrentness === null) return { kind: "unavailable" };
        const requestEnvelope = validateAutomationSessionStartRequestEnvelopeOuterForModeV1({
            mode: accountCurrentness.mode,
            envelope: request.data.requestEnvelope,
        });
        if (requestEnvelope.kind !== "available") return { kind: "unavailable" };

        const now = new Date();
        const run = await tx.automationRun.findFirst({
            where: currentAutomationRunClaimWhere({
                accountId: params.accountId,
                runId: request.data.runId,
                claimedByMachineId: params.sourceMachineId,
                attempt: request.data.attempt,
                now,
            }),
            select: {
                ...automationRunCauseSelect,
                automationId: true,
                state: true,
                claimedByMachineId: true,
                attempt: true,
                leaseExpiresAt: true,
                executionInputEnvelope: true,
            },
        });
        if (run === null || !isAutomationCauseRow(run)) return { kind: "unavailable" };

        const parsedRecipe = parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
        const outer = parsedRecipe.kind === "available"
            ? validateAutomationRunExecutionRecipeOuterV1({
                recipe: parsedRecipe.recipe,
                accountCurrentness,
            })
            : { kind: "contentInvalid" as const };
        if (outer.kind !== "available" || outer.recipe.target.kind !== "newSession") {
            return { kind: "unavailable" };
        }

        const expectedMachineId = outer.recipe.target.spawn.executionTarget.machineId;
        const targetMachine = await tx.machine.findFirst({
            where: {
                accountId: params.accountId,
                id: expectedMachineId,
            },
            select: {
                id: true,
                accountId: true,
                installationId: true,
                revokedAt: true,
                replacedByMachineId: true,
                operationProtocolCapabilities: true,
                operationProtocolCapabilitiesRevision: true,
            },
        });
        const installationId = targetMachine?.installationId?.trim() ?? "";
        if (
            targetMachine !== null
            && targetMachine.accountId === params.accountId
            && targetMachine.id === expectedMachineId
            && installationId.length > 0
            && classifyMachineAvailabilityState(targetMachine) === "available"
            && typeof targetMachine.operationProtocolCapabilitiesRevision === "number"
            && targetMachine.operationProtocolCapabilitiesRevision >= 1
            && supportsMachineOperationProtocolCapabilityV1(
                targetMachine.operationProtocolCapabilities,
                "sessionSpawn",
            )
        ) {
            const automationCauseRow: AutomationCauseRow = run;
            const cause = decodeAutomationRunCause(automationCauseRow);
            return {
                kind: "available",
                dispatch: {
                    v: 1,
                    kind: "session.serverStart.dispatch",
                    target: {
                        accountId: params.accountId,
                        machineId: targetMachine.id,
                        machineInstallationId: installationId,
                    },
                    start: {
                        automationId: run.automationId,
                        runId: request.data.runId,
                        attempt: run.attempt,
                        claimedByMachineId: params.sourceMachineId,
                        cause,
                        accountCurrentness,
                        requestEnvelope: requestEnvelope.envelope,
                    },
                },
            };
        }
        return isIncompatibleSessionServerStartTarget({
            accountId: params.accountId,
            expectedMachineId,
            targetMachine,
        })
            ? { kind: "incompatibleTarget" }
            : { kind: "unavailable" };
    });
}

/**
 * The one server ingress for Automation Session starts. It receives no caller
 * authority beyond the machine-authenticated socket, derives a stamped request
 * from durable state, then uses the pre-existing exact-machine closed Socket
 * bridge for every target, including the source machine. Keeping one bridge
 * path ensures the canonical Run owner observes every committed Session
 * identity before acknowledging the start.
 */
export function createSessionServerStartAutomationIngress(params: Readonly<{
    forward?: (
        raw: unknown,
        options?: Readonly<{ signal?: AbortSignal }>,
    ) => Promise<SessionServerStartDispatchResultV1>;
    /** Test boundary; production rederives from the canonical Account/Run/Machine owners. */
    resolveDispatch?: (params: Readonly<{
        accountId: string;
        sourceMachineId: string;
        request: unknown;
    }>) => Promise<SessionServerStartIngressDispatchResolution>;
    /** Test boundary; production retains only through the canonical Automation Run owner. */
    retainProducedSession?: RetainSessionServerStartProducedSession;
}>): (params: Readonly<{
    accountId: string;
    sourceMachineId: string;
    request: unknown;
    signal?: AbortSignal;
}>) => Promise<SessionServerStartIngressResponseV1> {
    const forward = params.forward;
    const resolveDispatch = params.resolveDispatch ?? resolveSessionServerStartDispatchFromServer;
    const retainProducedSession = params.retainProducedSession ?? retainAutomationRunProducedSession;

    return async (input): Promise<SessionServerStartIngressResponseV1> => {
        const parsed = SessionServerStartIngressRequestV1Schema.safeParse(input.request);
        if (!parsed.success) {
            return { v: 1, kind: "result", result: { type: "error", code: "invalid_input", retryable: false } };
        }
        if (input.signal?.aborted) {
            return { v: 1, kind: "result", result: cancelled() };
        }
        let resolution: SessionServerStartIngressDispatchResolution;
        try {
            resolution = await resolveDispatch({
                accountId: input.accountId,
                sourceMachineId: input.sourceMachineId,
                request: parsed.data,
            });
        } catch {
            resolution = { kind: "unavailable" };
        }
        if (resolution.kind === "incompatibleTarget") {
            return {
                v: 1,
                kind: "result",
                result: { type: "error", code: "incompatible_target", retryable: false },
            };
        }
        if (resolution.kind !== "available") {
            return { v: 1, kind: "result", result: unavailable() };
        }
        const dispatch = resolution.dispatch;
        if (input.signal?.aborted) {
            return { v: 1, kind: "result", result: cancelled() };
        }
        if (!forward) {
            return { v: 1, kind: "result", result: unavailable() };
        }
        const result = await forward(dispatch, input.signal ? { signal: input.signal } : undefined);
        if (requiresProducedSessionRetention(result)) {
            const retained = await retainProducedSession({
                accountId: input.accountId,
                machineId: input.sourceMachineId,
                runId: parsed.data.runId,
                attempt: parsed.data.attempt,
                result,
            });
            // A successful target reply is not safe to acknowledge as known
            // until the sole Automation Run writer has attached its canonical
            // Session identity. Unknown remains retryable by the same key.
            if (result.type === "success" && retained === null) {
                return { v: 1, kind: "result", result: pendingUnknown() };
            }
        }
        return {
            v: 1,
            kind: "result",
            result,
        };
    };
}
