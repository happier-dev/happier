import type {
    PrimaryTurnStatusV1,
    SessionRuntimeActivityProjection,
    SessionRuntimeActivitySnapshot,
    SessionRuntimeIssueV1,
} from "@happier-dev/protocol";

import { readAccountChangeCursors } from "@/app/changes/readAccountChangeCursors";
import type { SessionParticipantCursor } from "@/app/session/changeTracking/markSessionParticipantsChanged";
import { markSessionParticipantsChanged } from "@/app/session/changeTracking/markSessionParticipantsChanged";
import { authorizeSessionScopedMachineBinding } from "@/app/api/socket/sessionRelayAuthCache";
import { hasCurrentSessionScopedMachineAccessInTx } from "@/app/api/socket/sessionScopedBinding";
import {
    parseSessionRuntimeActivitySnapshot,
    readStoredSessionRuntimeActivityProjectionResult,
    type StoredSessionRuntimeActivityProjectionResult,
} from "@/app/session/runtimeActivity/projection";
import { writeAuthorizedSessionRuntimeActivityProjection } from "@/app/session/runtimeActivity/writeAuthorizedProjection";
import type { ActivityInTxResult } from "@/app/session/runtimeActivity/writeProjection";
import {
    writeSessionRuntimeActivityObserverLossInTx,
    writeSessionRuntimeActivityProjectionInTx,
} from "@/app/session/runtimeActivity/writeProjection";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { inSessionWriteTx } from "@/app/session/inSessionWriteTx";
import { blockInheritedProviderDeliveryClaims } from "@/app/session/pending/providerDeliveryClaimStaleness";
import { applyLatestSessionTurnEndInTx, selectSessionActivityBadgeInputs } from "@/app/session/sessionWriteService";
import { didSessionActivityBadgeContributionChange } from "@/app/activity/accountActivityBadge";
import { readCurrentPublisherGeneration } from "./readCurrentPublisherGeneration";
import { AsyncLock } from "@/utils/runtime/lock";
import type { Tx } from "@/storage/inTx";

export interface PublisherBinding {
    readonly accountId: string;
    readonly machineId: string;
    readonly sessionId: string;
}

export type RegisterPublisherResult =
    | { status: "registered"; committedFence: Date; publisherGeneration: bigint; activeAt: Date; activity: Extract<ActivityInTxResult, { status: "applied" | "unchanged" }>; participantCursors: readonly SessionParticipantCursor[] }
    | { status: "rejected"; reason: "not_found" | "unauthorized" | "archived" | "revision_overflow" | "contention" };
export type TouchPublisherResult =
    | { status: "touched"; committedFence: Date; activeAt: Date; participantCursors: readonly SessionParticipantCursor[] }
    | { status: "unregistered" }
    | { status: "stale_observation" }
    | { status: "superseded" }
    | { status: "rejected"; reason: "not_found" | "unauthorized" | "archived" };
export type ClosePublisherResult =
    | {
        status: "closed";
        activeAt: Date;
        participantCursors: readonly SessionParticipantCursor[];
        projection?: SessionRuntimeActivityProjection;
        badgeAttentionChanged: boolean;
        turnProjection?: Readonly<{
            latestTurnId: string | null;
            latestTurnStatus: PrimaryTurnStatusV1 | null;
            latestTurnStatusObservedAt: number | null;
            lastRuntimeIssue: SessionRuntimeIssueV1 | null;
        }>;
      }
    | { status: "already_inactive" }
    | { status: "superseded" }
    | { status: "rejected"; reason: "not_found" | "unauthorized" | "archived" };
export interface ExplicitMachineStopTarget {
    readonly binding: PublisherBinding;
    readonly authority:
        | Readonly<{ kind: "generation"; publisherGeneration: bigint }>
        | Readonly<{ kind: "legacy-heartbeat"; committedFence: Date }>;
}
export type CaptureExplicitMachineStopResult =
    | { status: "captured"; target: ExplicitMachineStopTarget }
    | { status: "already_inactive" }
    | { status: "rejected"; reason: "not_found" | "machine_control_unavailable" | "archived" };
export type CurrentPublisherResult =
    | {
        status: "current";
        runtimeActivityProjectionRead: StoredSessionRuntimeActivityProjectionResult;
        committedFence: Date;
        publisherGeneration: bigint;
        sessionUpdatedAt: Date;
      }
    | { status: "unregistered" }
    | { status: "superseded" }
    | { status: "rejected"; reason: "not_found" | "unauthorized" | "archived" };

interface Registration {
    binding: PublisherBinding;
    committedFence: Date;
    publisherGeneration: bigint;
}

interface RegistrationAttempt {
    readonly intentKey: string;
    readonly promise: Promise<RegisterPublisherResult>;
}

function publisherIntentKey(binding: PublisherBinding, snapshot: SessionRuntimeActivitySnapshot): string {
    return JSON.stringify({
        accountId: binding.accountId,
        machineId: binding.machineId,
        sessionId: binding.sessionId,
        state: snapshot.state,
        activeCount: snapshot.activeCount,
    });
}

class RegistrationContentionError extends Error {}

const MAX_PUBLISHER_GENERATION = 9_223_372_036_854_775_807n;

export function createSessionPublisherPresence(options: Readonly<{ now?: () => Date }> = {}) {
    const now = options.now ?? (() => new Date());
    const registrations = new WeakMap<object, Registration>();
    const registrationAttempts = new WeakMap<object, RegistrationAttempt>();
    const closeResults = new WeakMap<object, Promise<ClosePublisherResult>>();
    const operationLocks = new WeakMap<object, AsyncLock>();

    const serialize = async <T>(
        socket: object,
        operation: () => Promise<T>,
        options: Readonly<{ deadlineAtMs?: number }> = {},
    ): Promise<T> => {
        let lock = operationLocks.get(socket);
        if (!lock) {
            lock = new AsyncLock();
            operationLocks.set(socket, lock);
        }
        return await lock.inLock(operation, options);
    };

    const registerOnce = async (binding: PublisherBinding, completeSnapshot: SessionRuntimeActivitySnapshot, observedAt?: Date): Promise<RegisterPublisherResult> => {
        return await inSessionWriteTx(binding.sessionId, async (tx): Promise<RegisterPublisherResult> => {
            const session = await tx.session.findUnique({
                where: { id: binding.sessionId },
                select: { archivedAt: true, lastActiveAt: true, publisherGeneration: true },
            });
            if (!session) return { status: "rejected", reason: "not_found" };
            if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, ...binding })) {
                return { status: "rejected", reason: "unauthorized" };
            }
            if (session.archivedAt !== null) return { status: "rejected", reason: "archived" };
            if (session.publisherGeneration >= MAX_PUBLISHER_GENERATION) {
                return { status: "rejected", reason: "revision_overflow" };
            }

            await blockInheritedProviderDeliveryClaims({ tx, sessionId: binding.sessionId });

            const activity = await writeSessionRuntimeActivityProjectionInTx({
                tx,
                sessionId: binding.sessionId,
                completeSnapshot,
            });
            if (activity.status === "rejected") return activity;

            const committedFence = new Date(Math.max((observedAt ?? now()).getTime(), session.lastActiveAt.getTime() + 1));
            const publisherGeneration = session.publisherGeneration + 1n;
            const updated = await tx.session.updateMany({
                where: {
                    id: binding.sessionId,
                    archivedAt: null,
                    lastActiveAt: session.lastActiveAt,
                    publisherGeneration: session.publisherGeneration,
                },
                data: {
                    active: true,
                    lastActiveAt: committedFence,
                    publisherGeneration,
                    publisherGenerationLastActiveAt: committedFence,
                },
            });
            if (updated.count === 0) throw new RegistrationContentionError();
            const participantCursors = await markSessionParticipantsChanged({ tx, sessionId: binding.sessionId });
            return { status: "registered", committedFence, publisherGeneration, activeAt: committedFence, activity, participantCursors };
        }, { postgresIsolationLevel: "ReadCommitted", publisherMachine: binding });
    };

    const registerWithRetry = async (binding: PublisherBinding, completeSnapshot: SessionRuntimeActivitySnapshot, observedAt?: Date): Promise<RegisterPublisherResult> => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                return await registerOnce(binding, completeSnapshot, observedAt);
            } catch (error) {
                if (!(error instanceof RegistrationContentionError)) throw error;
            }
        }
        return { status: "rejected", reason: "contention" };
    };

    const registerAndRememberPublisher = async (params: Readonly<{
        socket: object;
        binding: PublisherBinding;
        completeSnapshot: SessionRuntimeActivitySnapshot;
        observedAt?: Date;
    }>): Promise<RegisterPublisherResult> => {
        const result = await registerWithRetry(params.binding, params.completeSnapshot, params.observedAt);
        if (result.status === "registered") {
            registrations.set(params.socket, {
                binding: { ...params.binding },
                committedFence: new Date(result.committedFence.getTime()),
                publisherGeneration: result.publisherGeneration,
            });
        }
        return result;
    };

    const registerPublisher = async (params: Readonly<{ socket: object; binding: PublisherBinding; completeActivitySnapshot: SessionRuntimeActivitySnapshot | unknown; observedAt?: Date }>): Promise<RegisterPublisherResult> => {
        const completeSnapshot = parseSessionRuntimeActivitySnapshot(params.completeActivitySnapshot);
        const intentKey = publisherIntentKey(params.binding, completeSnapshot);
        const existing = registrationAttempts.get(params.socket);
        if (existing?.intentKey === intentKey) return await existing.promise;
        const attempt = serialize(params.socket, async (): Promise<RegisterPublisherResult> => {
            const registration = registrations.get(params.socket);
            // A snapshot may have registered this socket after the heartbeat's unregistered touch.
            if (params.observedAt && registration && params.observedAt.getTime() <= registration.committedFence.getTime()) {
                return { status: "rejected", reason: "contention" };
            }
            return await registerAndRememberPublisher({
                socket: params.socket,
                binding: params.binding,
                completeSnapshot,
                observedAt: params.observedAt,
            });
        });
        const registrationAttempt = { intentKey, promise: attempt } satisfies RegistrationAttempt;
        registrationAttempts.set(params.socket, registrationAttempt);
        try {
            const result = await attempt;
            if (result.status === "rejected" && registrationAttempts.get(params.socket) === registrationAttempt) {
                registrationAttempts.delete(params.socket);
            }
            return result;
        } catch (error) {
            if (registrationAttempts.get(params.socket) === registrationAttempt) {
                registrationAttempts.delete(params.socket);
            }
            throw error;
        }
    };

    type PublisherCloseAuthority =
        | Readonly<{ kind: "heartbeat"; committedFence: Date; publisherGeneration: bigint }>
        | Readonly<{ kind: "legacy-heartbeat"; committedFence: Date }>
        | Readonly<{ kind: "generation"; publisherGeneration: bigint }>;

    const closeBinding = async (params: Readonly<{
        binding: PublisherBinding;
        authority: PublisherCloseAuthority;
        mutationId: string;
    }>): Promise<ClosePublisherResult> => await inSessionWriteTx(params.binding.sessionId, async (tx): Promise<ClosePublisherResult> => {
        const session = await tx.session.findUnique({
            where: { id: params.binding.sessionId },
            select: {
                ...selectSessionActivityBadgeInputs(),
                lastActiveAt: true,
                publisherGeneration: true,
                publisherGenerationLastActiveAt: true,
            },
        });
        if (!session) return { status: "rejected", reason: "not_found" };
        if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, ...params.binding })) {
            return { status: "rejected", reason: "unauthorized" };
        }
        if (session.archivedAt !== null) return { status: "rejected", reason: "archived" };
        if (
            params.authority.kind !== "legacy-heartbeat"
            && session.publisherGeneration !== params.authority.publisherGeneration
        ) {
            return { status: "superseded" };
        }
        if (
            (
                params.authority.kind !== "legacy-heartbeat"
                && session.publisherGenerationLastActiveAt !== null
                && readCurrentPublisherGeneration(session) === null
            )
            || (
                params.authority.kind !== "generation"
                && session.lastActiveAt.getTime() !== params.authority.committedFence.getTime()
            )
        ) {
            return { status: "superseded" };
        }
        if (!session.active) {
            if (
                params.authority.kind !== "legacy-heartbeat"
                && session.publisherGenerationLastActiveAt !== null
            ) {
                const terminalized = await tx.session.updateMany({
                    where: {
                        id: params.binding.sessionId,
                        active: false,
                        archivedAt: null,
                        lastActiveAt: session.lastActiveAt,
                        publisherGeneration: params.authority.publisherGeneration,
                        publisherGenerationLastActiveAt: session.lastActiveAt,
                    },
                    data: { publisherGenerationLastActiveAt: null },
                });
                if (terminalized.count === 0) return { status: "superseded" };
            }
            return { status: "already_inactive" };
        }
        const updated = await tx.session.updateMany({
            where: {
                id: params.binding.sessionId,
                active: true,
                archivedAt: null,
                lastActiveAt: params.authority.kind === "generation"
                    ? session.lastActiveAt
                    : params.authority.committedFence,
                ...(params.authority.kind !== "legacy-heartbeat"
                    ? {
                        publisherGeneration: params.authority.publisherGeneration,
                        publisherGenerationLastActiveAt: session.lastActiveAt,
                    }
                    : {}),
            },
            data: { active: false, publisherGenerationLastActiveAt: null },
        });
        if (updated.count === 0) return { status: "superseded" };
        const turnResult = await applyLatestSessionTurnEndInTx({
            tx,
            sessionId: params.binding.sessionId,
            mutationId: params.mutationId,
            observedAt: now().getTime(),
        });
        const activity = await writeSessionRuntimeActivityObserverLossInTx({
            tx,
            sessionId: params.binding.sessionId,
        });
        if (activity.status === "rejected") {
            throw new Error(`Failed to record Runtime Activity observer loss: ${activity.reason}`);
        }
        const participantCursors = await markSessionParticipantsChanged({
            tx,
            sessionId: params.binding.sessionId,
        });
        return {
            status: "closed",
            activeAt: session.lastActiveAt,
            participantCursors,
            badgeAttentionChanged: didSessionActivityBadgeContributionChange(session, {
                ...session,
                active: false,
            }),
            ...(activity.status === "applied" ? { projection: activity.projection } : {}),
            ...(turnResult?.didApply
                ? {
                    turnProjection: {
                        latestTurnId: turnResult.latestTurnId,
                        latestTurnStatus: turnResult.latestTurnStatus,
                        latestTurnStatusObservedAt: turnResult.latestTurnStatusObservedAt,
                        lastRuntimeIssue: turnResult.lastRuntimeIssue,
                    },
                }
                : {}),
        };
    }, { postgresIsolationLevel: "ReadCommitted", publisherMachine: params.binding });

    const captureExplicitMachineStop = async (params: Readonly<{
        binding: PublisherBinding;
    }>): Promise<CaptureExplicitMachineStopResult> => await inTx(async (tx): Promise<CaptureExplicitMachineStopResult> => {
        const session = await tx.session.findUnique({
            where: { id: params.binding.sessionId },
            select: {
                active: true,
                archivedAt: true,
                lastActiveAt: true,
                publisherGeneration: true,
                publisherGenerationLastActiveAt: true,
            },
        });
        if (!session) return { status: "rejected", reason: "not_found" };
        if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, ...params.binding })) {
            return { status: "rejected", reason: "machine_control_unavailable" };
        }
        if (session.archivedAt !== null) return { status: "rejected", reason: "archived" };
        if (!session.active) return { status: "already_inactive" };
        const publisherGeneration = readCurrentPublisherGeneration(session);
        const authority = publisherGeneration !== null && publisherGeneration > 0n
            ? {
                kind: "generation" as const,
                publisherGeneration,
            }
            : {
                kind: "legacy-heartbeat" as const,
                committedFence: new Date(session.lastActiveAt.getTime()),
            };
        return {
            status: "captured",
            target: {
                binding: { ...params.binding },
                authority,
            },
        };
    });

    const finalizeExplicitMachineStop = async (params: Readonly<{
        target: ExplicitMachineStopTarget;
    }>): Promise<ClosePublisherResult> => await closeBinding({
        binding: params.target.binding,
        authority: params.target.authority,
        mutationId: params.target.authority.kind === "generation"
            ? `explicit-machine-stop:generation:${params.target.authority.publisherGeneration}`
            : `explicit-machine-stop:legacy-heartbeat:${params.target.authority.committedFence.getTime()}`,
    });

    const closePublisher = (params: Readonly<{ socket: object }>): Promise<ClosePublisherResult> => {
        const existing = closeResults.get(params.socket);
        if (existing) return existing;
        const result = serialize(params.socket, async (): Promise<ClosePublisherResult> => {
            const registration = registrations.get(params.socket);
            if (!registration) return { status: "superseded" };
            return await closeBinding({
                binding: registration.binding,
                authority: {
                    kind: "heartbeat",
                    committedFence: registration.committedFence,
                    publisherGeneration: registration.publisherGeneration,
                },
                mutationId: `publisher-close:${registration.committedFence.getTime()}`,
            });
        });
        closeResults.set(params.socket, result);
        void result.then((settled) => {
            if (settled.status !== "closed" && closeResults.get(params.socket) === result) {
                closeResults.delete(params.socket);
            }
        }, () => {
            if (closeResults.get(params.socket) === result) closeResults.delete(params.socket);
        });
        return result;
    };

    /**
     * Extend the liveness of a still-current publisher with one conditional `UPDATE`, outside any
     * transaction, or report that the steady state no longer holds so the caller falls back to the
     * authoritative transactional path.
     *
     * The CAS `where` *is* the proof: only the socket holding this registration knows the exact
     * `publisherGeneration` + fence pair, and requiring `active: true` restricts the fast path to a
     * session that is already reachable — so nothing observable changes and no participant needs a
     * durable change cursor. Everything else (reactivation, archive, supersession, deletion) is a
     * real transition and is resolved by the transactional path below.
     */
    const extendLivePublisherFence = async (
        registration: Registration,
        committedFence: Date,
    ): Promise<boolean> => {
        const { count } = await db.session.updateMany({
            where: {
                id: registration.binding.sessionId,
                active: true,
                archivedAt: null,
                lastActiveAt: registration.committedFence,
                publisherGeneration: registration.publisherGeneration,
                publisherGenerationLastActiveAt: registration.committedFence,
            },
            data: {
                lastActiveAt: committedFence,
                publisherGenerationLastActiveAt: committedFence,
            },
        });
        return count > 0;
    };

    const touchPublisher = async (params: Readonly<{ socket: object; observedAt?: Date }>): Promise<TouchPublisherResult> => {
        return await serialize(params.socket, async (): Promise<TouchPublisherResult> => {
            if (closeResults.has(params.socket)) return { status: "superseded" };
            const registration = registrations.get(params.socket);
            if (!registration) return { status: "unregistered" };
            if (params.observedAt && params.observedAt.getTime() <= registration.committedFence.getTime()) {
                return { status: "stale_observation" };
            }

            const participantUserIds = await authorizeSessionScopedMachineBinding(registration.binding);
            if (participantUserIds === null) return { status: "rejected", reason: "unauthorized" };
            const fastFence = new Date(Math.max((params.observedAt ?? now()).getTime(), registration.committedFence.getTime() + 1));
            if (await extendLivePublisherFence(registration, fastFence)) {
                const cursors = await readAccountChangeCursors({ accountIds: participantUserIds });
                registrations.set(params.socket, {
                    binding: registration.binding,
                    committedFence: new Date(fastFence.getTime()),
                    publisherGeneration: registration.publisherGeneration,
                });
                return {
                    status: "touched",
                    committedFence: fastFence,
                    activeAt: fastFence,
                    participantCursors: participantUserIds.flatMap((accountId) => {
                        const cursor = cursors.get(accountId);
                        return typeof cursor === "number" ? [{ accountId, cursor }] : [];
                    }),
                };
            }

            const result = await inSessionWriteTx(registration.binding.sessionId, async (tx): Promise<TouchPublisherResult> => {
                const session = await tx.session.findUnique({
                    where: { id: registration.binding.sessionId },
                    select: {
                        active: true,
                        archivedAt: true,
                        lastActiveAt: true,
                        publisherGeneration: true,
                        publisherGenerationLastActiveAt: true,
                    },
                });
                if (!session) return { status: "rejected", reason: "not_found" };
                if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, ...registration.binding })) {
                    return { status: "rejected", reason: "unauthorized" };
                }
                if (session.archivedAt !== null) return { status: "rejected", reason: "archived" };
                if (
                    readCurrentPublisherGeneration(session) !== registration.publisherGeneration
                    || session.lastActiveAt.getTime() !== registration.committedFence.getTime()
                ) {
                    return { status: "superseded" };
                }

                const committedFence = new Date(Math.max((params.observedAt ?? now()).getTime(), session.lastActiveAt.getTime() + 1));
                const updated = await tx.session.updateMany({
                    where: {
                        id: registration.binding.sessionId,
                        active: session.active,
                        archivedAt: null,
                        lastActiveAt: registration.committedFence,
                        publisherGeneration: registration.publisherGeneration,
                        publisherGenerationLastActiveAt: registration.committedFence,
                    },
                    data: {
                        active: true,
                        lastActiveAt: committedFence,
                        publisherGenerationLastActiveAt: committedFence,
                    },
                });
                if (updated.count === 0) return { status: "superseded" };
                const participantCursors = await markSessionParticipantsChanged({
                    tx,
                    sessionId: registration.binding.sessionId,
                });
                return {
                    status: "touched",
                    committedFence,
                    activeAt: committedFence,
                    participantCursors,
                };
            }, { postgresIsolationLevel: "ReadCommitted", publisherMachine: registration.binding });
            if (result.status === "touched") {
                registrations.set(params.socket, {
                    binding: registration.binding,
                    committedFence: new Date(result.committedFence.getTime()),
                    publisherGeneration: registration.publisherGeneration,
                });
            }
            return result;
        });
    };

    const resolveCurrentPublisherInTx = async (params: Readonly<{
        socket: object;
        binding: PublisherBinding;
        tx: Tx;
    }>): Promise<CurrentPublisherResult> => {
        const registration = registrations.get(params.socket);
        if (!registration) return { status: "unregistered" };
        if (
            registration.binding.accountId !== params.binding.accountId
            || registration.binding.machineId !== params.binding.machineId
            || registration.binding.sessionId !== params.binding.sessionId
        ) {
            return { status: "superseded" };
        }
        const session = await params.tx.session.findUnique({
                where: { id: registration.binding.sessionId },
                select: {
                    active: true,
                    archivedAt: true,
                    lastActiveAt: true,
                    publisherGeneration: true,
                    publisherGenerationLastActiveAt: true,
                    runtimeActivityState: true,
                    runtimeActivityActiveCount: true,
                    runtimeActivityObservedAt: true,
                    runtimeActivityRevision: true,
                    updatedAt: true,
                },
            });
            if (!session) return { status: "rejected", reason: "not_found" };
            if (!await hasCurrentSessionScopedMachineAccessInTx({ tx: params.tx, ...registration.binding })) {
                return { status: "rejected", reason: "unauthorized" };
            }
            if (session.archivedAt !== null) return { status: "rejected", reason: "archived" };
            if (
                !session.active
                || readCurrentPublisherGeneration(session) !== registration.publisherGeneration
                || session.lastActiveAt.getTime() !== registration.committedFence.getTime()
            ) {
                return { status: "superseded" };
            }
        return {
                status: "current",
                runtimeActivityProjectionRead: readStoredSessionRuntimeActivityProjectionResult(session),
                committedFence: new Date(registration.committedFence.getTime()),
                publisherGeneration: registration.publisherGeneration,
                sessionUpdatedAt: session.updatedAt,
            };
    };

    const resolveCurrentPublisherOnce = async (params: Readonly<{
        socket: object;
        binding: PublisherBinding;
    }>): Promise<CurrentPublisherResult> => {
        return await inTx(async (tx) => await resolveCurrentPublisherInTx({ ...params, tx }));
    };

    const resolveCurrentPublisher = async (params: Readonly<{
        socket: object;
        binding: PublisherBinding;
    }>): Promise<CurrentPublisherResult> => await serialize(
        params.socket,
        async () => await resolveCurrentPublisherOnce(params),
    );

    const runAsCurrentPublisher = async <T>(params: Readonly<{
        socket: object;
        binding: PublisherBinding;
        action: (publisher: Extract<CurrentPublisherResult, { status: "current" }>) => Promise<T>;
    }>): Promise<Exclude<CurrentPublisherResult, { status: "current" }> | { status: "current"; value: T }> => {
        return await serialize(params.socket, async () => {
            const publisher = await resolveCurrentPublisherOnce(params);
            if (publisher.status !== "current") return publisher;
            return { status: "current", value: await params.action(publisher) };
        });
    };

    const runAsCurrentPublisherInTx = async <T>(params: Readonly<{
        socket: object;
        binding: PublisherBinding;
        deadlineAtMs: number;
        action: (
            publisher: Extract<CurrentPublisherResult, { status: "current" }>,
            tx: Tx,
        ) => Promise<T>;
    }>): Promise<Exclude<CurrentPublisherResult, { status: "current" }> | { status: "current"; value: T }> => {
        return await serialize(params.socket, async () => await inSessionWriteTx(params.binding.sessionId, async (tx) => {
            const publisher = await resolveCurrentPublisherInTx({
                socket: params.socket,
                binding: params.binding,
                tx,
            });
            if (publisher.status !== "current") return publisher;
            return { status: "current" as const, value: await params.action(publisher, tx) };
        }, {
            deadlineAtMs: params.deadlineAtMs,
            postgresIsolationLevel: "ReadCommitted",
            publisherMachine: params.binding,
        }), { deadlineAtMs: params.deadlineAtMs });
    };

    const publishSnapshotOnce = async (params: Readonly<{
        socket: object;
        binding: PublisherBinding;
        completeSnapshot: SessionRuntimeActivitySnapshot;
    }>) => await serialize(params.socket, async () => {
        const registration = registrations.get(params.socket);
        if (registration) {
            if (registration.binding.sessionId !== params.binding.sessionId) {
                return { status: "rejected", reason: "superseded" } as const;
            }
            return await writeAuthorizedSessionRuntimeActivityProjection({
                ...registration.binding,
                boundCommittedFence: registration.committedFence,
                completeSnapshot: params.completeSnapshot,
            });
        }

        const result = await registerAndRememberPublisher(params);
        if (result.status === "rejected") return result;
        return {
            ...result.activity,
            activeAt: result.activeAt,
            participantCursors: result.participantCursors,
        };
    });
    type SnapshotPublicationResult = Awaited<ReturnType<typeof publishSnapshotOnce>>;
    const snapshotPublicationAttempts = new WeakMap<object, Readonly<{
        intentKey: string;
        promise: Promise<SnapshotPublicationResult>;
    }>>();

    const publishSnapshot = async (params: Readonly<{
        socket: object;
        binding: PublisherBinding;
        completeSnapshot: SessionRuntimeActivitySnapshot | unknown;
    }>): Promise<SnapshotPublicationResult> => {
        const completeSnapshot = parseSessionRuntimeActivitySnapshot(params.completeSnapshot);
        const intentKey = publisherIntentKey(params.binding, completeSnapshot);
        const existing = snapshotPublicationAttempts.get(params.socket);
        if (existing?.intentKey === intentKey) return await existing.promise;

        const promise = publishSnapshotOnce({ ...params, completeSnapshot });
        const attempt = { intentKey, promise } as const;
        snapshotPublicationAttempts.set(params.socket, attempt);
        try {
            return await promise;
        } finally {
            if (snapshotPublicationAttempts.get(params.socket) === attempt) {
                snapshotPublicationAttempts.delete(params.socket);
            }
        }
    };

    return {
        registerPublisher,
        touchPublisher,
        closePublisher,
        captureExplicitMachineStop,
        finalizeExplicitMachineStop,
        resolveCurrentPublisher,
        runAsCurrentPublisher,
        runAsCurrentPublisherInTx,
        publishSnapshot,
        forgetDisconnectedPublisher: async (params: Readonly<{ socket: object }>) => await serialize(params.socket, async () => {
            try {
                const registration = registrations.get(params.socket);
                if (!registration) return { status: "unregistered" } as const;
                if (closeResults.has(params.socket)) return { status: "closed" } as const;
                return await inSessionWriteTx(registration.binding.sessionId, async (tx) => {
                    const session = await tx.session.findUnique({
                        where: { id: registration.binding.sessionId },
                        select: {
                            active: true,
                            archivedAt: true,
                            lastActiveAt: true,
                            publisherGeneration: true,
                            publisherGenerationLastActiveAt: true,
                        },
                    });
                    if (!session) return { status: "rejected", reason: "not_found" } as const;
                    if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, ...registration.binding })) {
                        return { status: "rejected", reason: "unauthorized" } as const;
                    }
                    if (session.archivedAt !== null) return { status: "rejected", reason: "archived" } as const;
                    if (
                        readCurrentPublisherGeneration(session) !== registration.publisherGeneration
                        || session.lastActiveAt.getTime() !== registration.committedFence.getTime()
                    ) {
                        return { status: "rejected", reason: "superseded" } as const;
                    }
                    const activity = await writeSessionRuntimeActivityProjectionInTx({
                        tx,
                        sessionId: registration.binding.sessionId,
                        completeSnapshot: { state: "unknown", activeCount: 0 },
                    });
                    if (activity.status === "rejected") return activity;
                    const participantCursors = activity.status === "applied"
                        ? await markSessionParticipantsChanged({ tx, sessionId: registration.binding.sessionId })
                        : [];
                    return { ...activity, participantCursors };
                }, { postgresIsolationLevel: "ReadCommitted", publisherMachine: registration.binding });
            } finally {
                registrations.delete(params.socket);
                registrationAttempts.delete(params.socket);
                closeResults.delete(params.socket);
            }
        }),
    };
}
