import type { RetainedPendingContextV1 } from '@happier-dev/protocol/sessions/pending/retainedPendingContextV1';
import { blockUnprovenPendingClaimsInTx, moveWaitingInputsToMachineInTx, readInheritedUndispatchedPendingInTx, releaseUndispatchedPendingInputsInTx, settleEndedRunnerPendingClaims } from '@/app/session/pending/retainedPendingContext';
import { readPendingQueueCountsInTx } from '@/app/session/pending/pendingQueueVisibility';
import { retirePendingNativeAnswersForPublisherInTx } from '@/app/session/pending/retainedPendingNativeAnswer';
import type { Prisma } from '@prisma/client';
import { MACHINE_DELETED_SESSION_LIFECYCLE_REASON, type HomeSessionLifecycleReason } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { SessionRuntimeActivitySnapshotSchema, SessionRuntimeScheduledWakeSchema, type SessionRuntimeActivitySnapshot } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { SessionPublisherGenerationV1Schema } from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import type { SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { type SessionMetadataPublisherPreconditionV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { type PrimaryTurnStatusV1, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { hasCurrentSessionScopedMachineAccessInTx, readCurrentSessionScopedMachineAccessFactsInTx } from "@/app/api/socket/sessionScopedBinding";
import { readCurrentSessionInputMachineTargetInTx, readRetainedCommittedSessionInputMachineTarget, readRetainedSessionMachineBinding, readSessionPlacementLifecycleReason, resolveCommittedSessionInputMachineTargetInTx, sameMachineTarget, writeSessionRuntimeMachineTargetInTx, type HomeSessionRuntimePlacement, type SessionRuntimePlacement } from "@/app/session/messages/sessionInputAdmission";
import { deleteLeftMachineSessionSecretGrantsInTx } from '@/app/session/secretGrants/sessionSecretGrants';
import { readMachineAccessKeySessionBindingsInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { resolveEffectiveMachineRoleInTx, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db, getDbProviderFromEnv } from "@/storage/db";
import { getActivePrismaRuntime } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { markSessionProjectionRecipientsChanged, type SessionRecipientCursor } from "@/app/session/changeTracking/markSessionProjectionRecipientsChanged";
import { sessionRecipientPublicationResult, type SessionRecipientPublicationResult } from "@/app/session/changeTracking/sessionRecipientPublicationResult";
import { acquireSessionAccountCursorLocksInTx, readSessionAccountCursorAudienceInTx, resolveSessionAccountAdmissionIntent } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import {
    updateSessionRuntimeActivityProjection,
    writeSessionRuntimeActivityObserverLossInTx,
    writeSessionRuntimeActivityProjectionInTx,
    type SessionRuntimeActivityProjectionUpdate,
    type SessionRuntimeActivityProjectionInTxResult,
    applyLatestSessionTurnEndInTx,
    publishSettledSessionFinishedInTx,
} from "@/app/session/sessionWriteService";
import { readExactCurrentPublisherAuthorityInTx, type HomeSessionPublisherAuthority } from "@/app/session/pending/hasExactCurrentPublisherAuthorityInTx";
import {
    SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
    SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    type SessionTranscriptPublicationRecipientProjectionRow,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import { inReadSnapshot, inTx, TransactionReplayRequiredError, transactionResult } from "@/storage/inTx";
import { assertSessionOwnerInTx, type EffectiveSessionAccess } from '@/app/session/access/sessionAccess';
import { admitSessionLifecycleAutomationRunsTx, prepareSessionLifecyclePoolSelections, type SessionLifecyclePoolSelections,
    type SessionLifecyclePoolTransport } from '@/app/automations/automationSessionLifecycleAdmission';
import { hasEnabledAutomationSessionLifecycleDemandInTx } from '@/app/automations/automationSessionLifecycleSubjects';
import { afterTx } from '@/storage/inTx';
import { eventRouter } from '@/app/events/eventRouter';
import { isProjectedSessionStalledV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { resolveActivityStalledEventIdentityV1 } from '@happier-dev/protocol/activity/eventIdentity';
import { listSessionPersonalEventRecipientsInTx } from '@/app/session/personal/eventEligibility';
import { scheduleSessionPersonalEvent } from '@/app/session/personal/publishPersonalEvent';
import { scheduleSessionActivityRemoteAlerts } from '@/app/activity/remoteAlerts/submitSessionActivityRemoteAlerts';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import type { InTxOptions, ResolvedTransactionResult, Tx } from "@/storage/inTx";
import { AsyncLock } from "@/utils/runtime/lock";
import {
    publishSessionProviderBrokerConsumersChangedInTx,
    publishSessionsProviderBrokerConsumersChangedInTx, readSessionProviderBrokerCustodianAccountIdsInTx,
    readSessionProviderBrokerCustodianAccountsBySessionInTx,
} from '@/app/providers/brokerConsumerChanges';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from '@/app/session/access/sessionRecipients';
import { storageSql } from '@/storage/storageSql';
import { recordWebLatencyPhase, timeWebLatencyPhase } from '@/utils/webLatencyTrace';
import { publishSessionAfterCommit } from '@/app/session/publishSessionAfterCommit';
import { scheduleHomePublisherRetirement, schedulePresenceDeadline } from './timeout';
import { publishPresenceDeadline } from './presenceRedisQueue';
import { publishSessionPublisherClose } from './publishSessionPublisherClose';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import {
    mapPendingActivationAuthorization,
    type PendingActivationTarget,
} from "@/app/session/pending/pendingActivationAuthorization";
import {
    readMaterializedEphemeralRunnerBindingStateInTx,
    revokeMaterializedEphemeralRunnerBindingInTx,
} from "@/app/ephemeralRunner/materializedTeardown";

export interface SessionPublisherBinding {
    readonly accountId: string;
    readonly machineId: string;
    readonly sessionId: string;
}

type InstalledMachineTerminalCustody = Readonly<{ installationId: string; required?: boolean }>;

/** Process-terminal facts follow committed placement, not the requester's current grant. */
/**
 * Session row fence for a write that publishes nothing. PostgreSQL peers may
 * write the row concurrently; MySQL takes its exclusive row lock; SQLite's
 * single writer already serializes the transaction.
 */
async function touchActiveSessionPublisherFence(params: Readonly<{
    sessionId: string;
    expectedFence: Date;
    publisherGeneration: bigint;
    committedFence: Date;
}>): Promise<number> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (dialect === "postgres") {
        const expectedUtc = params.expectedFence.toISOString();
        const nextUtc = params.committedFence.toISOString();
        return await db.$executeRaw`
            UPDATE "Session"
            SET "lastActiveAt" = CAST(${nextUtc} AS timestamp),
                "publisherGenerationLastActiveAt" = CAST(${nextUtc} AS timestamp)
            WHERE "id" = ${params.sessionId}
                AND "active" = true
                AND "archivedAt" IS NULL
                AND "lastActiveAt" = CAST(${expectedUtc} AS timestamp)
                AND "publisherGeneration" = ${params.publisherGeneration}
                AND "publisherGenerationLastActiveAt" = CAST(${expectedUtc} AS timestamp)
        `;
    }
    if (dialect === "mysql") {
        return await db.$executeRaw`
            UPDATE \`Session\`
            SET \`lastActiveAt\` = ${params.committedFence},
                \`publisherGenerationLastActiveAt\` = ${params.committedFence}
            WHERE \`id\` = ${params.sessionId}
                AND \`active\` = true
                AND \`archivedAt\` IS NULL
                AND \`lastActiveAt\` = ${params.expectedFence}
                AND \`publisherGeneration\` = ${params.publisherGeneration}
                AND \`publisherGenerationLastActiveAt\` = ${params.expectedFence}
        `;
    }
    return await db.$executeRaw`
        UPDATE "Session"
        SET "lastActiveAt" = ${params.committedFence},
            "publisherGenerationLastActiveAt" = ${params.committedFence}
        WHERE "id" = ${params.sessionId}
            AND "active" = true
            AND "archivedAt" IS NULL
            AND "lastActiveAt" = ${params.expectedFence}
            AND "publisherGeneration" = ${params.publisherGeneration}
            AND "publisherGenerationLastActiveAt" = ${params.expectedFence}
    `;
}

async function lockSessionRowInTx(tx: Tx, sessionId: string): Promise<void> {
    const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (provider === "postgres") {
        await tx.$queryRawUnsafe('SELECT "id" FROM "Session" WHERE "id" = $1 FOR NO KEY UPDATE', sessionId);
    } else if (provider === "mysql") {
        await tx.$queryRawUnsafe('SELECT `id` FROM `Session` WHERE `id` = ? FOR UPDATE', sessionId);
    }
}

async function hasInstalledMachineTerminalCustodyInTx(tx: Tx, params: Readonly<{
    binding: SessionPublisherBinding;
    installedMachineCustody: InstalledMachineTerminalCustody;
    session: Readonly<{ accountId: string; runtimeMachineTarget: unknown }>;
}>): Promise<boolean> {
    const target = readRetainedSessionMachineBinding({ ...params.session, id: params.binding.sessionId });
    if (!target || target.machineId !== params.binding.machineId
        || target.installationId !== params.installedMachineCustody.installationId
        || target.homeId !== await readCurrentServerIdentityId(process.env, tx)) return false;
    const admission = await resolveMachineAdmissionInTx(tx, {
        actorAccountId: params.binding.accountId, machineId: params.binding.machineId,
    });
    return admission.kind === 'admitted' && admission.custodianAccountId === params.binding.accountId
        && admission.installationId === params.installedMachineCustody.installationId;
}

function isMachineProcessTerminalPlacement(
    placement: SessionRuntimePlacement | null | undefined,
    machineId: string,
    installedCustody?: InstalledMachineTerminalCustody,
): boolean {
    // Older Sessions have no retained placement. Once Home records a placement,
    // a final exit can only retire the publisher on that Machine.
    return placement === undefined || (placement !== null && 'machineId' in placement
        && placement.machineId === machineId
        && (!installedCustody || placement.installationId === installedCustody.installationId));
}

export type RegisterSessionPublisherResult =
    | {
        status: "registered";
        committedFence: Date;
        publisherGeneration: bigint;
        activeAt: Date;
        activity: Extract<SessionRuntimeActivityProjectionInTxResult, { status: "applied" | "unchanged" }>;
        recipientCursors: readonly SessionRecipientCursor[];
        pendingState?: Readonly<{
            pendingCount: number;
            pendingBlockedCount: number;
            pendingVersion: number;
        }>;
      }
    | { status: "rejected"; reason: "invalid-params" | "invalid_storage" | "not_found" | "unauthorized" | "archived" | "revision_overflow" | "contention" };

export type TouchSessionPublisherResult =
    | {
        status: "touched";
        committedFence: Date;
        activeAt: Date;
        /**
         * Durable publication, only when the touch made an inactive Session active.
         * An active→active heartbeat moves only the liveness deadline and has no
         * audience: online/offline transitions are what readers observe.
         */
        recipientCursors: readonly SessionRecipientCursor[];
      }
    | { status: "unregistered" | "superseded" }
    | { status: "stale_observation" }
    | { status: "rejected"; reason: "not_found" | "unauthorized" | "archived" };

export type CloseSessionPublisherResult =
    | {
        status: "closed";
        activeAt: Date;
        recipientCursors: readonly SessionRecipientCursor[];
        lifecycleStateReason?: HomeSessionLifecycleReason;
        projection?: SessionRuntimeActivityProjectionUpdate;
        turnProjection?: Readonly<{
            latestTurnId: string | null;
            latestTurnStatus: PrimaryTurnStatusV1 | null;
            latestTurnStatusObservedAt: number | null;
            lastRuntimeIssue: SessionRuntimeIssueV1 | null;
        }>;
      }
    | { status: "closed_replay"; activeAt: Date }
    | { status: "already_inactive" | "superseded" }
    | { status: "rejected"; reason: "not_found" | "unauthorized" | "archived" };
export type ExplicitMachineStopTarget = Readonly<{
    binding: SessionPublisherBinding;
    authority:
        | Readonly<{ kind: "generation"; publisherGeneration: bigint }>
        | Readonly<{ kind: "legacy-heartbeat"; committedFence: Date }>;
}>;
export type MachineSessionTerminalTarget = ExplicitMachineStopTarget;
export type CaptureExplicitMachineStopResult =
    | Readonly<{ status: "captured"; target: ExplicitMachineStopTarget; runnerAccessCurrent?: true }>
    | Readonly<{ status: "already_inactive" }>
    | Readonly<{ status: "rejected"; reason: "not_found" | "machine_control_unavailable" | "archived" }>;

type Registration = Readonly<{
    binding: SessionPublisherBinding;
    committedFence: Date;
    publisherGeneration: bigint;
}>;

export type CurrentSessionPublisherAuthority = Readonly<{
    accountId: string;
    machineId: string;
    sessionId: string;
    committedFence: Date;
}>;

export const SESSION_PUBLISHER_AUTHORITY_SOCKET_DATA_KEY = "sessionPublisherAuthority";

export type SessionPublisherAuthorityProjectionV1 = Readonly<{
    v: 1;
    accountId: string;
    machineId: string;
    sessionId: string;
    committedFenceMs: number;
    publisherGeneration: string;
}>;

export type RunAsProjectedCurrentPublisherResult<T> =
    | Readonly<{ status: "current"; value: T }>
    | Readonly<{ status: "unavailable" }>;

function normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function parseSessionPublisherAuthorityProjection(
    value: unknown,
): SessionPublisherAuthorityProjectionV1 | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const candidate = value as Record<string, unknown>;
    const accountId = normalizeNonEmptyString(candidate.accountId);
    const machineId = normalizeNonEmptyString(candidate.machineId);
    const sessionId = normalizeNonEmptyString(candidate.sessionId);
    const committedFenceMs = candidate.committedFenceMs;
    const publisherGeneration = SessionPublisherGenerationV1Schema.safeParse(candidate.publisherGeneration);
    if (
        candidate.v !== 1
        || !accountId
        || !machineId
        || !sessionId
        || typeof committedFenceMs !== "number"
        || !Number.isSafeInteger(committedFenceMs)
        || committedFenceMs < 0
        || !publisherGeneration.success
    ) {
        return null;
    }
    return {
        v: 1,
        accountId,
        machineId,
        sessionId,
        committedFenceMs,
        publisherGeneration: publisherGeneration.data,
    };
}

export function readSessionPublisherAuthorityProjection(
    socketData: unknown,
): SessionPublisherAuthorityProjectionV1 | null {
    if (!socketData || typeof socketData !== "object" || Array.isArray(socketData)) return null;
    return parseSessionPublisherAuthorityProjection(
        (socketData as Record<string, unknown>)[SESSION_PUBLISHER_AUTHORITY_SOCKET_DATA_KEY],
    );
}

function writeSessionPublisherAuthorityProjection(
    socket: object,
    registration: Registration | null,
): void {
    const carrier = socket as { data?: unknown };
    if (!carrier.data || typeof carrier.data !== "object" || Array.isArray(carrier.data)) return;
    const data = carrier.data as Record<string, unknown>;
    if (!registration) {
        delete data[SESSION_PUBLISHER_AUTHORITY_SOCKET_DATA_KEY];
        return;
    }
    data[SESSION_PUBLISHER_AUTHORITY_SOCKET_DATA_KEY] = {
        v: 1,
        ...registration.binding,
        committedFenceMs: registration.committedFence.getTime(),
        publisherGeneration: registration.publisherGeneration.toString(),
    } satisfies SessionPublisherAuthorityProjectionV1;
}

class RegistrationContentionError extends Error {}

const MAX_PUBLISHER_GENERATION = 9_223_372_036_854_775_807n;
type PresenceInTxResult<T> = T | SessionRecipientPublicationResult<T>;

const sessionActivityBadgeSelect = {
    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    pendingCount: true,
    pendingBlockedCount: true,
    pendingVersion: true,
    pendingPermissionRequestCount: true,
    pendingUserActionRequestCount: true,
    latestTurnStatus: true,
    lastRuntimeIssue: true,
    active: true,
    archivedAt: true,
    pendingActivationRequestId: true,
    pendingActivationRequestedAt: true,
    pendingActivationStatus: true,
    pendingActivationFailureCode: true,
} as const;

export type ExpireSessionPublisherCandidate = Readonly<{
    sessionId: string;
    observedFence: Date;
}>;

export type ExpireSessionPublisherResult =
    | Readonly<{
        status: "expired";
        sessionId: string;
        activeAt: Date;
        recipientCursors: readonly SessionRecipientCursor[];
        recipientProjection?: SessionTranscriptPublicationRecipientProjectionRow;
        activationHint?: Readonly<{
            activationTarget: PendingActivationTarget;
            pendingCount: number;
            pendingBlockedCount: number;
            pendingVersion: number;
        }>;
      }>
    | Readonly<{ status: "stale"; sessionId: string }>;

// The single API process owns these committed Home publisher lifetimes,
// including an exact retirement whose persisted close has yet to commit.
const homePublisherLifetimes = new Map<string, bigint>();
const pendingHomePublisherRetirements = new Map<string, () => Promise<CloseSessionPublisherResult>>();

export async function retryHomePublisherRetirements(): Promise<void> {
    const failures: unknown[] = [];
    for (const retryRetirement of pendingHomePublisherRetirements.values()) {
        try {
            await retryRetirement();
        } catch (error) {
            failures.push(error);
        }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'Home publisher retirement failed');
}

/** Computers for Workflows on a Machine Pool that a stalled Session starts, chosen before the expiry transaction. */
async function prepareStalledSessionPoolSelections(sessionIds: readonly string[],
    transport: SessionLifecyclePoolTransport): Promise<ReadonlyMap<string, SessionLifecyclePoolSelections>> {
    const selections = new Map<string, SessionLifecyclePoolSelections>();
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        const rows = await db.session.findMany({ where: { id: { in: [...ids] }, latestTurnId: { not: null } },
            select: { id: true, latestTurnStatus: true } });
        for (const row of rows) {
            if (!isProjectedSessionStalledV1({ ...row, active: false })) continue;
            selections.set(row.id, await prepareSessionLifecyclePoolSelections({ sessionId: row.id, event: 'sessionIdle', transport }));
        }
    }
    return selections;
}

/**
 * Owns timeout's exact-fence reachability transition. Activity is deliberately not
 * selected or written: timeout only discovers and disseminates a committed close.
 */
export async function expireSessionPublisherCandidates(params: Readonly<{
    candidates: readonly ExpireSessionPublisherCandidate[];
    poolTransport?: SessionLifecyclePoolTransport;
}>): Promise<readonly ExpireSessionPublisherResult[]> {
    if (params.candidates.length === 0) return [];
    const sessionIds = [...new Set(params.candidates.map(candidate => candidate.sessionId))];
    const transport = params.poolTransport;
    let hasPlacementDemand = transport
        ? await inReadSnapshot(tx => hasEnabledAutomationSessionLifecycleDemandInTx(tx, 'sessionIdle'))
        : false;
    let stalledPoolSelections = transport && hasPlacementDemand
        ? await prepareStalledSessionPoolSelections(sessionIds, transport)
        : undefined;
    let poolSelectionsReplayed = false;
    const replayWithPoolSelections = (): never => {
        poolSelectionsReplayed = true;
        hasPlacementDemand = true;
        stalledPoolSelections = undefined;
        throw new TransactionReplayRequiredError('automation-idle-pool-placement-changed');
    };
    return await inTx(async (tx) => {
        await acquireSessionAccountCursorLocksInTx(tx, sessionIds, [], { includeLifecyclePublications: true });
        const select = withSessionContentSelect({
            id: true, ...SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT, ...sessionActivityBadgeSelect,
            lastActiveAt: true, publisherGeneration: true, latestTurnId: true, projectKey: true,
            runtimeMachineTarget: true, launchProfileDigest: true,
            account: { select: { status: true } },
        });
        const readCandidates = (ids: readonly string[]) => tx.session.findMany({
            where: { id: { in: [...ids] }, active: true, archivedAt: null },
            select,
        }).then(decodeSessionStoredContent);
        type CandidateSession = Awaited<ReturnType<typeof readCandidates>>[number];
        const sessions = new Map<string, CandidateSession>();
        for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            for (const session of await readCandidates(ids)) sessions.set(session.id, session);
        }
        const selected = new Map<number, CandidateSession>();
        params.candidates.forEach((candidate, index) => {
            const session = sessions.get(candidate.sessionId);
            if (session?.lastActiveAt.getTime() === candidate.observedFence.getTime()
                && homePublisherLifetimes.get(session.id) !== session.publisherGeneration) {
                selected.set(index, session);
                sessions.delete(candidate.sessionId);
            }
        });
        const expiredSessions = [...selected.values()];
        const expiredIds = expiredSessions.map(session => session.id);
        // The Account cursor admission above holds these Session rows, or the
        // SQLite writer. Update only liveness without bumping Prisma's updatedAt.
        const { sql, identifier } = storageSql();
        for (const ids of portableQueryChunks({ values: expiredIds, bindingsPerValue: 1, fixedBindings: 0 })) {
            await tx.$executeRaw(sql.sql`UPDATE ${identifier('Session')} SET ${identifier('active')} = FALSE
                WHERE ${identifier('id')} IN (${sql.join(ids)})`);
        }
        const brokerCustodians = await readSessionProviderBrokerCustodianAccountsBySessionInTx(tx, expiredIds);
        await publishSessionsProviderBrokerConsumersChangedInTx(tx, expiredIds, brokerCustodians);
        const recipientsBySession = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
            sessionIds: expiredIds, sessions: expiredSessions,
        });
        let sessionsFollowingEnabled: boolean | undefined;
        let sessionIdleDemand: boolean | undefined = hasPlacementDemand ? true : undefined;
        const results: PresenceInTxResult<ExpireSessionPublisherResult>[] = [];
        for (const [index, candidate] of params.candidates.entries()) {
            const session = selected.get(index);
            if (!session) {
                results.push({ status: "stale", sessionId: candidate.sessionId });
                continue;
            }

            const recipientAccountIds = recipientsBySession.get(candidate.sessionId) ?? [];
            const recipientCursors = await markSessionProjectionRecipientsChanged({
                tx, sessionId: candidate.sessionId, publication: session, recipientAccountIds,
                followReceiverAvailabilityChanged: true, usageAccountingChanged: false, memoryInputsChanged: false,
            });
            // The locked exact-fence transition is custody of the original stalled
            // transition. Never append a synthetic Message or advance a Follow cursor.
            if (session.latestTurnId && isProjectedSessionStalledV1({ ...session, active: false })) {
                afterTx(tx, () => eventRouter.announceSessionInputReplyChange({ sessionId: session.id }));
                const stalledOccurrence = { turnId: session.latestTurnId, publisherFence: candidate.observedFence.getTime() };
                sessionIdleDemand ??= await hasEnabledAutomationSessionLifecycleDemandInTx(tx, 'sessionIdle');
                if (sessionIdleDemand && transport && !hasPlacementDemand) {
                    // Demand appeared after preflight. Prepare placement before retrying the expiry writer.
                    replayWithPoolSelections();
                }
                if (sessionIdleDemand) {
                    const occurredAt = Date.now();
                    await admitSessionLifecycleAutomationRunsTx({
                        tx, accountId: session.accountId, sourceSession: session, recipientAccountIds,
                        presetPoolSelections: stalledPoolSelections?.get(session.id),
                        recipientPoolTransport: transport,
                        // One fresh preparation; a Pool it doesn't cover is refused as before.
                        onUnpreparedPool: transport && !poolSelectionsReplayed ? replayWithPoolSelections : undefined,
                        occurrence: {
                            v: 1, kind: 'sessionLifecycle', event: 'sessionIdle', sourceSessionId: session.id,
                            sourceTurnId: stalledOccurrence.turnId, signalId: String(stalledOccurrence.publisherFence),
                            occurredAt,
                            facts: { idleMinutes: Math.max(0, (occurredAt - stalledOccurrence.publisherFence) / 60_000) },
                        },
                    });
                }
                sessionsFollowingEnabled ??= await isServerFeatureEnabledForHome('sessions.following', { tx });
                if (sessionsFollowingEnabled) {
                    const personal = { sessionId: candidate.sessionId, event: 'source_unavailable' as const,
                        followEvent: { kind: 'stalled' as const } };
                    const recipients = await listSessionPersonalEventRecipientsInTx(tx, personal);
                    for (const recipient of recipients) scheduleSessionPersonalEvent(tx, recipient.accountId, {
                        type: 'session-personal-event', sessionId: candidate.sessionId,
                        eventId: resolveActivityStalledEventIdentityV1(stalledOccurrence),
                        event: 'source_unavailable', stalledOccurrence,
                    });
                    afterTx(tx, () => scheduleSessionActivityRemoteAlerts({ ...personal, stalledOccurrence }));
                }
            }
            const authorization = mapPendingActivationAuthorization(session);
            results.push(sessionRecipientPublicationResult({
                status: "expired",
                sessionId: candidate.sessionId,
                activeAt: candidate.observedFence,
                recipientCursors,
                recipientProjection: {
                    accountId: session.accountId,
                    seq: session.seq,
                    currentStorageState: session.currentStorageState,
                    acceptedThroughServerSeq: session.acceptedThroughServerSeq,
                    materializationPublicationId: session.materializationPublicationId,
                    materializedThroughSourceAt: session.materializedThroughSourceAt,
                    publishedThroughServerSeq: session.publishedThroughServerSeq,
                    latestReadyEventSeq: session.latestReadyEventSeq,
                    latestReadyEventAt: session.latestReadyEventAt,
                    createdAt: session.createdAt,
                    updatedAt: session.updatedAt,
                    meaningfulActivityAt: session.meaningfulActivityAt,
                    lastActiveAt: session.lastActiveAt,
                },
                ...(authorization?.status === "waiting"
                    ? {
                        activationHint: {
                            activationTarget: {
                                accountId: session.accountId,
                                requestId: authorization.requestId,
                            },
                            pendingCount: session.pendingCount,
                            pendingBlockedCount: session.pendingBlockedCount,
                            pendingVersion: session.pendingVersion,
                        },
                    }
                    : {}),
            }));
        }
        return transactionResult(() => results.map(result => "resolveResult" in result ? result.resolveResult() : result));
    }, transport ? {
        prepare: async () => {
            // Reprepare here if the locked writer found new demand or an unprepared Pool.
            if (hasPlacementDemand) stalledPoolSelections ??= await prepareStalledSessionPoolSelections(sessionIds, transport);
            return async () => {};
        },
    } : undefined);
}

type PublisherCloseAuthority =
    | Readonly<{ kind: "heartbeat"; committedFence: Date; publisherGeneration: bigint }>
    | Readonly<{ kind: "legacy-heartbeat"; committedFence: Date }>
    | Readonly<{ kind: "generation"; publisherGeneration: bigint }>;

type MachinePublisherClose = Readonly<{
    host?: "machine";
    binding: SessionPublisherBinding;
    authority: PublisherCloseAuthority;
    requireCurrentRunner?: true;
    machineProcessExit?: true;
    settleLatestTurn?: boolean;
    /** A person's Stop also ends the answers kept for this Session; a runner that is only gone leaves them waiting. */
    personStopped?: true;
    deletedPlacement?: SessionInputMachineTargetV1;
    installedMachineCustody?: InstalledMachineTerminalCustody;
}>;

type HomePublisherClose = Readonly<{
    host: "home";
    binding: HomeSessionPublisherAuthority;
    authority: Extract<PublisherCloseAuthority, { kind: "generation" }>;
    settleLatestTurn: boolean;
    requireCurrentRunner?: never;
    machineProcessExit?: never;
    personStopped?: never;
    deletedPlacement?: never;
    installedMachineCustody?: never;
}>;

type CloseSessionPublisherParams = (MachinePublisherClose | HomePublisherClose) & Readonly<{
    mutationId: string;
    publisherDisconnected?: true;
    preserveAcceptedCloudTurn?: true;
    presetPoolSelections?: SessionLifecyclePoolSelections;
    admittedAccess?: EffectiveSessionAccess;
}>;

async function closeSessionPublisherBindingInTx(
    tx: Tx,
    params: CloseSessionPublisherParams,
    now: () => Date,
): Promise<SessionRecipientPublicationResult<CloseSessionPublisherResult>> {
    const session = await tx.session.findUnique({
        where: { id: params.binding.sessionId },
        select: withSessionContentSelect({
            ...sessionActivityBadgeSelect,
            lastActiveAt: true,
            publisherGeneration: true,
            publisherGenerationLastActiveAt: true,
            runtimeMachineTarget: true,
            runtimeActivityScheduledWake: true,
        }),
    }).then(decodeSessionStoredContent);
    if (!session) return { status: "rejected", reason: params.installedMachineCustody?.required ? "unauthorized" : "not_found" };
    const placement = readRetainedCommittedSessionInputMachineTarget({ ...session, id: params.binding.sessionId });
    const retainedHome = placement && "kind" in placement ? placement : null;
    if (params.host === "home" ? retainedHome?.homeId !== params.binding.homeId : retainedHome !== null) {
        return { status: "superseded" };
    }
    if (params.requireCurrentRunner && placement && "machineId" in placement
        && placement.machineId !== params.binding.machineId) {
        return { status: "superseded" };
    }
    const hasInstalledCustody = params.host !== "home" && params.installedMachineCustody !== undefined
        && await hasInstalledMachineTerminalCustodyInTx(tx, {
            binding: params.binding, installedMachineCustody: params.installedMachineCustody, session,
        });
    if (!hasInstalledCustody && (params.installedMachineCustody?.required || session.accountId !== params.binding.accountId)) {
        return { status: "rejected", reason: "unauthorized" };
    }
    if (params.host !== "home" && params.machineProcessExit
        && !isMachineProcessTerminalPlacement(placement, params.binding.machineId, params.installedMachineCustody)) {
        return { status: "superseded" };
    }
    // Registration or stop capture already admitted this exact publisher.
    // Closing its lifetime must still work after Archive or Machine grant loss.
    const machineBinding = params.host !== "home" ? params.binding : null;
    const runnerBindingState = machineBinding ? await readMaterializedEphemeralRunnerBindingStateInTx(tx, machineBinding) : null;
    if (params.requireCurrentRunner && runnerBindingState !== "current") return { status: "superseded" };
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
            && session.publisherGenerationLastActiveAt.getTime() !== session.lastActiveAt.getTime()
        )
        || (
            params.authority.kind !== "generation"
            && session.lastActiveAt.getTime() !== params.authority.committedFence.getTime()
        )
    ) {
        return { status: "superseded" };
    }
    const retiredPlacement = params.deletedPlacement && {
        ...params.deletedPlacement,
        lifecycleStateReason: MACHINE_DELETED_SESSION_LIFECYCLE_REASON,
    };
    if (retiredPlacement) {
        const target = readRetainedSessionMachineBinding({ ...session, id: params.binding.sessionId });
        if (target?.machineId !== retiredPlacement.machineId || target.homeId !== retiredPlacement.homeId
            || target.installationId !== retiredPlacement.installationId) return { status: "superseded" };
        if (!session.active && readSessionPlacementLifecycleReason({ ...session, id: params.binding.sessionId })
            === MACHINE_DELETED_SESSION_LIFECYCLE_REASON) {
            return { status: "already_inactive" };
        }
    }
    const closesInactiveWake = params.authority.kind !== 'legacy-heartbeat'
        && session.publisherGenerationLastActiveAt !== null && session.runtimeActivityScheduledWake !== null;
    if (!session.active && !retiredPlacement && !closesInactiveWake) {
        let recipientCursors: Awaited<ReturnType<typeof markSessionProjectionRecipientsChanged>> | undefined;
        if (
            params.authority.kind !== "legacy-heartbeat"
            && session.publisherGenerationLastActiveAt !== null
        ) {
            const terminalized = await tx.session.updateMany({
                where: {
                    id: params.binding.sessionId,
                    active: false,
                    archivedAt: session.archivedAt,
                    lastActiveAt: session.lastActiveAt,
                    publisherGeneration: params.authority.publisherGeneration,
                    publisherGenerationLastActiveAt: session.lastActiveAt,
                },
                data: { publisherGenerationLastActiveAt: null },
            });
            if (terminalized.count !== 1) return { status: "superseded" };
            recipientCursors = await markSessionProjectionRecipientsChanged({
                tx, sessionId: params.binding.sessionId, usageAccountingChanged: false, memoryInputsChanged: false,
            });
        }
        if (params.personStopped) {
            await retirePendingNativeAnswersForPublisherInTx(tx, { sessionId: params.binding.sessionId, accountId: session.accountId });
        }
        if (machineBinding && runnerBindingState === "current") {
            await revokeMaterializedEphemeralRunnerBindingInTx(tx, machineBinding);
        }
        return recipientCursors
            ? sessionRecipientPublicationResult({ status: "closed", activeAt: session.lastActiveAt, recipientCursors })
            : { status: "already_inactive" };
    }
    // A guest's runner may hold no owner sign-in to say why it ended, so the Home records the lost access itself.
    const withdrawnPlacement = !retiredPlacement && placement && "machineId" in placement
        && await resolveCommittedSessionInputMachineTargetInTx(tx, { ...session, id: params.binding.sessionId },
            { discloseToSessionOwner: true }) === "access_removed"
        ? { ...placement, lifecycleStateReason: 'machine_access_withdrawn' as const }
        : undefined;
    const endedPlacement = retiredPlacement ?? withdrawnPlacement;
    const updated = await tx.session.updateMany({
        where: {
            id: params.binding.sessionId,
            active: session.active,
            archivedAt: session.archivedAt,
            lastActiveAt: params.authority.kind === "generation"
                ? session.lastActiveAt
                : params.authority.committedFence,
            ...(params.authority.kind !== "legacy-heartbeat"
                ? {
                    publisherGeneration: params.authority.publisherGeneration,
                    publisherGenerationLastActiveAt: retiredPlacement ? session.publisherGenerationLastActiveAt : session.lastActiveAt,
                }
                : {}),
        },
        data: {
            active: false,
            ...(endedPlacement ? { runtimeMachineTarget: endedPlacement } : {}),
            ...(params.authority.kind !== "legacy-heartbeat"
                ? { publisherGenerationLastActiveAt: null }
                : {}),
        },
    });
    if (updated.count !== 1) return { status: "superseded" };
    if (params.personStopped) {
        await retirePendingNativeAnswersForPublisherInTx(tx, { sessionId: params.binding.sessionId, accountId: session.accountId });
    }
    await publishSessionProviderBrokerConsumersChangedInTx(tx, params.binding.sessionId);
    if (machineBinding && runnerBindingState === "current") {
        await revokeMaterializedEphemeralRunnerBindingInTx(tx, machineBinding);
    }
    const turnResult = params.settleLatestTurn === false
        ? null
        : await applyLatestSessionTurnEndInTx({
            tx,
            actorUserId: params.binding.accountId,
            sessionId: params.binding.sessionId,
            mutationId: params.mutationId,
            observedAt: now().getTime(),
            ...(retiredPlacement ? { machineDeleted: true } : {}),
            publisherDisconnected: params.publisherDisconnected,
            preserveAcceptedCloudTurn: params.preserveAcceptedCloudTurn,
            presetPoolSelections: params.presetPoolSelections,
            admittedAccess: params.admittedAccess,
        });
    // A computer that is gone stays gone when its person's Account is suspended or being erased: only that turn stays open.
    if (turnResult && !turnResult.ok && !(retiredPlacement && turnResult.error === "forbidden")) {
        throw new Error(`Failed to settle publisher-close turn: ${turnResult.error}`);
    }
    const activity = await writeSessionRuntimeActivityObserverLossInTx({
        tx,
        sessionId: params.binding.sessionId,
        stopScheduledWake: true,
    });
    if (activity.status === "rejected") {
        throw new Error(`Failed to record Runtime Activity observer loss: ${activity.reason}`);
    }
    if (activity.status === 'applied' || !(turnResult?.ok && turnResult.didApply)) {
        // The closed publisher cannot finish, but its manager can settle after the Activity tuple is cleared.
        await publishSettledSessionFinishedInTx({ tx, sessionId: params.binding.sessionId });
    }
    const recipientCursors = await markSessionProjectionRecipientsChanged({
        tx,
        sessionId: params.binding.sessionId,
        usageAccountingChanged: false,
        followReceiverAvailabilityChanged: true,
    });
    return sessionRecipientPublicationResult({
        status: "closed",
        activeAt: session.lastActiveAt,
        recipientCursors,
        ...(endedPlacement ? { lifecycleStateReason: endedPlacement.lifecycleStateReason } : {}),
        ...(activity.status === "applied" ? { projection: activity.projection } : {}),
        ...(turnResult?.ok && turnResult.didApply
            ? {
                turnProjection: {
                    latestTurnId: turnResult.latestTurnId,
                    latestTurnStatus: turnResult.latestTurnStatus,
                    latestTurnStatusObservedAt: turnResult.latestTurnStatusObservedAt,
                    lastRuntimeIssue: turnResult.lastRuntimeIssue,
                },
            }
            : {}),
    });
}

export type InstalledMachinePublisherScope = Readonly<{ homeId: string; machineId: string; deleted?: true;
    /** With `deleted`: only Sessions with an active publisher, an unclosed publisher fence, or an unfinished turn. */
    unfinishedOnly?: true;
}>;
export type InstalledMachinePublisher = Readonly<{
    binding: SessionInputMachineTargetV1;
    publisherGeneration: bigint;
}>;

async function readInstalledMachinePublishersInTx(
    tx: Tx,
    scope: InstalledMachinePublisherScope,
): Promise<readonly InstalledMachinePublisher[]> {
    const machine = await tx.machine.findUnique({ where: { id: scope.machineId },
        select: { accountId: true, installationId: true, revokedAt: true, replacedByMachineId: true } });
    if (!machine?.installationId || (!scope.deleted && (machine.revokedAt || machine.replacedByMachineId))) return [];
    const select = { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true, publisherGeneration: true } as const;
    const publishers: InstalledMachinePublisher[] = [];
    const collect = (sessions: Awaited<ReturnType<typeof read>>): void => {
        for (const session of sessions) {
            const target = readRetainedSessionMachineBinding(session);
            if (target?.homeId === scope.homeId && target.machineId === scope.machineId
                && target.installationId === machine.installationId) {
                publishers.push({ binding: target, publisherGeneration: session.publisherGeneration });
            }
        }
    };
    const read = (where: Prisma.SessionWhereInput) => tx.session.findMany({ where, select });
    if (scope.deleted) {
        collect(await read({ runtimeMachineTarget: jsonPathEquals(['machineId'], scope.machineId),
            // Presence expiry leaves the publisher fence intact. Removal ends that publisher even between turns.
            ...(scope.unfinishedOnly ? { OR: [
                { active: true },
                { publisherGenerationLastActiveAt: { not: null } },
                { latestTurnStatus: { in: ['in_progress', 'waiting'] } },
            ],
                currentStorageState: { in: ['hosted', 'machine_only'] } } : {}) }));
    } else {
        // Drive Stop discovery from AccessKey_machineId_idx and read only those Session primary keys.
        const bindings = await readMachineAccessKeySessionBindingsInTx(tx, { accountId: machine.accountId,
            machineId: scope.machineId });
        for (const ids of portableQueryChunks({ values: [...new Set(bindings.map(binding => binding.sessionId))],
            bindingsPerValue: 1, fixedBindings: 2 })) {
            const sessions = await tx.session.findMany({
                where: {
                    id: { in: [...ids] },
                    OR: [
                        { active: true, archivedAt: null },
                        { publisherGenerationLastActiveAt: { not: null },
                            runtimeActivityScheduledWake: { not: getActivePrismaRuntime().DbNull } },
                    ],
                },
                select: { ...select, active: true, runtimeActivityScheduledWake: true },
            });
            collect(sessions.filter(session => {
                if (session.active && session.archivedAt === null) return true;
                const wake = SessionRuntimeScheduledWakeSchema.safeParse(session.runtimeActivityScheduledWake);
                return wake.success && wake.data.outcome === undefined;
            }));
        }
    }
    return publishers;
}

function machineTerminalPublicationAudience(sessionIds: readonly string[], deleted?: true) {
    return deleted
        ? { includeLifecyclePublications: true }
        : { readAdditionalAccountIdsInTx: (tx: Tx) => readSessionProviderBrokerCustodianAccountIdsInTx(tx, sessionIds) };
}

/** Resolve both the exact installed publishers and their containing publication audience in one read. */
export async function readInstalledMachinePublisherAudienceInTx(
    tx: Tx,
    scope: InstalledMachinePublisherScope,
): Promise<Readonly<{ publishers: readonly InstalledMachinePublisher[]; accountIds: readonly string[];
    accountFenceIntent?: 'exclusive' }>> {
    const publishers = await readInstalledMachinePublishersInTx(tx, scope);
    const sessionIds = publishers.map(({ binding }) => binding.sessionId);
    if (sessionIds.length === 0) return { publishers, accountIds: [] };
    const audience = await readSessionAccountCursorAudienceInTx(tx, sessionIds, [],
        machineTerminalPublicationAudience(sessionIds, scope.deleted));
    const intent = resolveSessionAccountAdmissionIntent(undefined, audience);
    return { publishers, accountIds: audience.accountIds, ...(intent === 'exclusive' ? { accountFenceIntent: intent } : {}) };
}

/** Read the same exact installed-publisher identities before native terminal reporting enters its write transaction. */
export async function readInstalledMachinePublisherSessionIdsInTx(tx: Tx, scope: InstalledMachinePublisherScope): Promise<readonly string[]> {
    return (await readInstalledMachinePublishersInTx(tx, scope)).map(({ binding }) => binding.sessionId);
}

/** Native power confirmation retires the exact installed publishers in the same commit. */
export async function closeInstalledMachinePublishersInTx(tx: Tx, scope: InstalledMachinePublisherScope & Readonly<{
    requestId: string;
    presetPoolSelectionsBySession?: ReadonlyMap<string, SessionLifecyclePoolSelections>;
    publishers?: readonly InstalledMachinePublisher[];
}>): Promise<void> {
    const publishers = scope.publishers ?? await readInstalledMachinePublishersInTx(tx, scope);
    if (publishers.length === 0) return;
    const sessionIds = publishers.map(({ binding }) => binding.sessionId);
    await acquireSessionAccountCursorLocksInTx(tx, sessionIds, [], machineTerminalPublicationAudience(sessionIds, scope.deleted));
    for (const { binding, publisherGeneration } of publishers) {
        const result = await closeSessionPublisherBindingInTx(tx, { binding,
            authority: { kind: 'generation', publisherGeneration }, mutationId: scope.requestId,
            ...(scope.deleted ? { deletedPlacement: binding } : { settleLatestTurn: false }),
            presetPoolSelections: scope.presetPoolSelectionsBySession?.get(binding.sessionId),
        }, () => new Date());
        if (result.status === 'closed') afterTx(tx, () => {
            void publishSessionPublisherClose({ sessionId: binding.sessionId, publisherAccountId: binding.accountId,
                closed: result.resolveResult() });
        });
    }
}

/**
 * A Session that had already stopped when its person lost the computer never closes again, so nothing would say why it
 * can't go on. The Home records the withdrawal beside its place, as it does when a running Session ends.
 */
export async function recordMachineAccessWithdrawalOnStoppedSessions(input: Readonly<{ accountId: string; machineId: string }>): Promise<void> {
    await inTx(async tx => {
        if (await resolveEffectiveMachineRoleInTx(tx, { actorAccountId: input.accountId, machineId: input.machineId }) !== null) return;
        const stopped = { accountId: input.accountId, active: false, archivedAt: null,
            runtimeMachineTarget: jsonPathEquals(['machineId'], input.machineId) } satisfies Prisma.SessionWhereInput;
        const read = () => tx.session.findMany({ where: stopped,
            select: { id: true, accountId: true, lastActiveAt: true, publisherGeneration: true, runtimeMachineTarget: true } });
        await acquireSessionAccountCursorLocksInTx(tx, (await read()).map(session => session.id));
        for (const session of await read()) {
            const placement = readRetainedSessionMachineBinding(session);
            if (!placement || readSessionPlacementLifecycleReason(session)) continue;
            const lifecycleStateReason = 'machine_access_withdrawn' as const;
            const recorded = await tx.session.updateMany({
                where: { id: session.id, active: false, publisherGeneration: session.publisherGeneration },
                data: { runtimeMachineTarget: { ...placement, lifecycleStateReason } },
            });
            if (recorded.count !== 1) continue;
            const closed = sessionRecipientPublicationResult({ status: 'closed', activeAt: session.lastActiveAt,
                lifecycleStateReason,
                recipientCursors: await markSessionProjectionRecipientsChanged({ tx, sessionId: session.id,
                    usageAccountingChanged: false, memoryInputsChanged: false }) });
            afterTx(tx, () => {
                void publishSessionPublisherClose({ sessionId: session.id, publisherAccountId: session.accountId,
                    closed: closed.resolveResult() });
            });
        }
    });
}

function parseCompleteSnapshot(value: unknown): SessionRuntimeActivitySnapshot | null {
    const parsed = SessionRuntimeActivitySnapshotSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function sameBinding(a: SessionPublisherBinding, b: SessionPublisherBinding): boolean {
    return a.accountId === b.accountId && a.machineId === b.machineId && a.sessionId === b.sessionId;
}

type HomePublisherRegistrationTarget = HomeSessionRuntimePlacement & Readonly<{
    expectedPublisherGeneration: bigint;
    /** Why a message the previous publisher left in flight is uncertain, when Home knows more than that. */
    uncertainInputIssueV1?: SessionRuntimeIssueV1;
}>;

type PublisherRegistrationTarget = SessionPublisherBinding | HomePublisherRegistrationTarget;

/** Owns registration, the monotonic reachability fence, touch, close, and Activity publication. */
export function createSessionPublisherPresence(options: Readonly<{
    now?: () => Date;
    poolTransport?: () => SessionLifecyclePoolTransport;
}> = {}) {
    const now = options.now ?? (() => new Date());
    const registrations = new WeakMap<object, Registration>();
    const closeResults = new WeakMap<object, Promise<CloseSessionPublisherResult>>();
    const operationLocks = new WeakMap<object, AsyncLock>();

    const rememberRegistration = (socket: object, registration: Registration): void => {
        registrations.set(socket, registration);
        writeSessionPublisherAuthorityProjection(socket, registration);
    };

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
        if (process.env.HAPPIER_WEB_LATENCY_TRACE !== '1') return await lock.inLock(operation, options);
        const queuedAt = performance.now();
        return await lock.inLock(async () => {
            recordWebLatencyPhase('session.publisher.queue', performance.now() - queuedAt);
            return await timeWebLatencyPhase('session.publisher.operation', operation);
        }, options);
    };

    const registerOnce = async (
        binding: PublisherRegistrationTarget,
        snapshot: SessionRuntimeActivitySnapshot,
        observedAt?: Date,
        retainedContext?: RetainedPendingContextV1,
    ): Promise<RegisterSessionPublisherResult> => await inTx(async (tx): Promise<PresenceInTxResult<RegisterSessionPublisherResult>> => {
        await acquireSessionAccountCursorLocksInTx(tx, [binding.sessionId]);
        const session = await tx.session.findUnique({
            where: { id: binding.sessionId },
            select: withSessionContentSelect({
                ...sessionActivityBadgeSelect,
                encryptionMode: true,
                lastActiveAt: true,
                publisherGeneration: true,
                runtimeMachineTarget: true,
            }),
        }).then(decodeSessionStoredContent);
        if (!session) return { status: "rejected", reason: "not_found" };
        if (!("kind" in binding) && !await hasCurrentSessionScopedMachineAccessInTx({ tx, ...binding })) {
            return { status: "rejected", reason: "unauthorized" };
        }
        if (session.archivedAt !== null) return { status: "rejected", reason: "archived" };
        const retainedPlacement = readRetainedCommittedSessionInputMachineTarget({ ...session, id: binding.sessionId });
        let homePlacement: HomeSessionRuntimePlacement | undefined;
        if ("kind" in binding) {
            if (!retainedPlacement || !("kind" in retainedPlacement)
                || retainedPlacement.homeId !== binding.homeId || session.accountId !== binding.accountId
                || session.encryptionMode !== "plain") {
                return { status: "rejected", reason: "unauthorized" };
            }
            if (session.active || session.publisherGeneration !== binding.expectedPublisherGeneration) {
                return { status: "rejected", reason: "contention" };
            }
            homePlacement = retainedPlacement;
        } else if (retainedPlacement === null || (retainedPlacement && "kind" in retainedPlacement)) {
            return { status: "rejected", reason: "unauthorized" };
        }
        if (session.publisherGeneration >= MAX_PUBLISHER_GENERATION) {
            return { status: "rejected", reason: "revision_overflow" };
        }

        // A surviving publisher can still hold inputs it never handed to its Agent: quiet
        // context, or a message it still prepares. Keep that custody in place. Without the host's exact local evidence,
        // a claim may already have been represented in a provider invocation.
        const retainedLocalIds = await readInheritedUndispatchedPendingInTx(tx, binding.sessionId, retainedContext?.localIds ?? []);
        const inheritedCount = await blockUnprovenPendingClaimsInTx(tx, binding.sessionId, retainedLocalIds,
            "kind" in binding && binding.uncertainInputIssueV1 ? projectSessionRuntimeIssueMetadataV1(binding.uncertainInputIssueV1) : undefined);
        const runtimeMachineTarget: SessionRuntimePlacement | undefined = "kind" in binding
            ? homePlacement
            // Registration was admitted above. Record where the Session runs; who may write to it is asked at each message.
            : await readCurrentSessionInputMachineTargetInTx(tx, binding, { admittedWork: true });
        const machineTarget = runtimeMachineTarget && "machineId" in runtimeMachineTarget ? runtimeMachineTarget : undefined;
        const movesWaitingInputs = retainedPlacement && "machineId" in retainedPlacement && machineTarget
            && retainedPlacement.machineId !== machineTarget.machineId;
        // A signed move can publish placement before the successor registers.
        // In that case only the inputs being released still need readdressing.
        const undispatchedCount = await releaseUndispatchedPendingInputsInTx(tx, binding.sessionId,
            movesWaitingInputs ? undefined : machineTarget);
        let pendingState: Readonly<{
            pendingCount: number;
            pendingBlockedCount: number;
            pendingVersion: number;
        }> | undefined;
        if (inheritedCount > 0 || undispatchedCount > 0) {
            const { pendingCount, pendingBlockedCount } = await readPendingQueueCountsInTx(tx, {
                sessionId: binding.sessionId, targetExecutionRunId: null,
            });
            pendingState = await tx.session.update({
                where: { id: binding.sessionId },
                data: { pendingCount, pendingBlockedCount, pendingVersion: { increment: 1 } },
                select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
            });
        }

        const activity = await writeSessionRuntimeActivityProjectionInTx({
            tx,
            sessionId: binding.sessionId,
            ...snapshot,
        });
        if (activity.status === "rejected") return activity;

        const committedFence = new Date(Math.max((observedAt ?? now()).getTime(), session.lastActiveAt.getTime() + 1));
        const publisherGeneration = session.publisherGeneration + 1n;
        const updated = await writeSessionRuntimeMachineTargetInTx(tx, {
            id: binding.sessionId,
            lastActiveAt: session.lastActiveAt,
            publisherGeneration: session.publisherGeneration,
        }, runtimeMachineTarget, {
            active: true,
            lastActiveAt: committedFence,
            publisherGeneration,
            publisherGenerationLastActiveAt: committedFence,
        });
        if (!updated) throw new RegistrationContentionError();
        if (retainedPlacement && !("kind" in retainedPlacement)
            && runtimeMachineTarget && ("kind" in runtimeMachineTarget || !sameMachineTarget(retainedPlacement, runtimeMachineTarget))) {
            await retirePendingNativeAnswersForPublisherInTx(tx, { sessionId: binding.sessionId, accountId: session.accountId });
        }
        if (movesWaitingInputs) {
            await moveWaitingInputsToMachineInTx(tx, machineTarget);
            await deleteLeftMachineSessionSecretGrantsInTx(tx, machineTarget);
        }
        afterTx(tx, () => {
            if (homePlacement) {
                homePublisherLifetimes.set(binding.sessionId, publisherGeneration);
                pendingHomePublisherRetirements.delete(binding.sessionId);
                return;
            }
            const observation = { kind: 'session' as const, accountId: binding.accountId,
                id: binding.sessionId, activeAt: committedFence.getTime() };
            schedulePresenceDeadline(observation);
            void publishPresenceDeadline(observation);
        });
        const recipientCursors = await markSessionProjectionRecipientsChanged({
            tx, sessionId: binding.sessionId, followReceiverAvailabilityChanged: true, usageAccountingChanged: false, memoryInputsChanged: false,
        });
        return sessionRecipientPublicationResult({
            status: "registered",
            committedFence,
            publisherGeneration,
            activeAt: committedFence,
            activity,
            recipientCursors,
            ...(pendingState ? { pendingState } : {}),
        });
    });

    const registerWithContentionRetry = async (
        binding: PublisherRegistrationTarget,
        snapshot: SessionRuntimeActivitySnapshot,
        observedAt?: Date,
        retainedContext?: RetainedPendingContextV1,
    ): Promise<RegisterSessionPublisherResult> => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                return await registerOnce(binding, snapshot, observedAt, retainedContext);
            } catch (error) {
                if (!(error instanceof RegistrationContentionError)) throw error;
            }
        }
        return { status: "rejected", reason: "contention" };
    };

    const registerPublisher = async (params: Readonly<{
        socket: object;
        binding: SessionPublisherBinding;
        completeActivitySnapshot: unknown;
        observedAt?: Date;
        retainedContext?: RetainedPendingContextV1;
    }>): Promise<RegisterSessionPublisherResult> => await serialize(params.socket, async () => {
        const snapshot = parseCompleteSnapshot(params.completeActivitySnapshot);
        if (!snapshot) return { status: "rejected", reason: "invalid-params" };
        const registration = registrations.get(params.socket);
        // A snapshot may have registered this socket after the heartbeat's unregistered touch.
        if (params.observedAt && registration && params.observedAt.getTime() <= registration.committedFence.getTime()) {
            return { status: "rejected", reason: "contention" };
        }
        const result = await registerWithContentionRetry(params.binding, snapshot, params.observedAt, params.retainedContext);
        if (result.status === "registered") {
            rememberRegistration(params.socket, {
                binding: { ...params.binding },
                committedFence: new Date(result.committedFence.getTime()),
                publisherGeneration: result.publisherGeneration,
            });
        }
        return result;
    });

    /** Bind an already admitted Open to the retained Home placement in the presence writer. */
    const registerHomePublisher = (
        binding: HomePublisherRegistrationTarget,
        snapshot: SessionRuntimeActivitySnapshot,
    ): Promise<RegisterSessionPublisherResult> => registerWithContentionRetry(binding, snapshot);

    /**
     * Extends the liveness of a registered publisher that is still active, with one guarded write. Null when
     * that no longer holds: the caller then takes the transaction of `touchPublisher`. Call only inside `serialize`.
     */
    const extendActivePublisher = async (socket: object, observedAt?: Date): Promise<Extract<TouchSessionPublisherResult, { status: "touched" }> | null> => {
        const registration = registrations.get(socket);
        if (closeResults.has(socket) || !registration || typeof db.$executeRaw !== "function"
            || observedAt && observedAt.getTime() <= registration.committedFence.getTime()) return null;
        const committedFence = new Date(Math.max((observedAt ?? now()).getTime(), registration.committedFence.getTime() + 1));
        const updated = await touchActiveSessionPublisherFence({
            sessionId: registration.binding.sessionId,
            expectedFence: registration.committedFence,
            publisherGeneration: registration.publisherGeneration,
            committedFence,
        });
        if (updated !== 1) return null;
        schedulePresenceDeadline({
            kind: "session",
            accountId: registration.binding.accountId,
            id: registration.binding.sessionId,
            activeAt: committedFence.getTime(),
        });
        rememberRegistration(socket, {
            binding: registration.binding,
            committedFence,
            publisherGeneration: registration.publisherGeneration,
        });
        return sessionRecipientPublicationResult({
            status: "touched",
            committedFence,
            activeAt: committedFence,
            recipientCursors: [],
        });
    };

    /**
     * The ordinary heartbeat. It needs no transaction, so it never waits for another Session's. A socket that
     * hasn't registered is answered at once, so that its registration keeps its place before a later close.
     */
    const extendPublisher = (params: Readonly<{ socket: object; observedAt: Date }>) => registrations.has(params.socket)
        ? serialize(params.socket, async () => await extendActivePublisher(params.socket, params.observedAt)) : null;

    const touchPublisher = async (params: Readonly<{ socket: object; observedAt?: Date }>): Promise<TouchSessionPublisherResult> => await serialize(
        params.socket,
        async (): Promise<TouchSessionPublisherResult> => {
            if (closeResults.has(params.socket)) return { status: "superseded" };
            const registration = registrations.get(params.socket);
            if (!registration) return { status: "unregistered" };
            if (params.observedAt && params.observedAt.getTime() <= registration.committedFence.getTime()) {
                return { status: "stale_observation" };
            }
            const extended = await extendActivePublisher(params.socket, params.observedAt);
            if (extended) return extended;
            const observationTime = (params.observedAt ?? now()).getTime();
            const result = await inTx(async (tx): Promise<PresenceInTxResult<TouchSessionPublisherResult>> => {
                // The Session row lock precedes the read: the guarded write below
                // retains the read content clock, so it must be the committed one.
                // Only an inactive → active touch publishes, so only it takes the
                // Account cursor fence (Accounts before the Session row); an active
                // heartbeat locks just its Session row and declares no publication.
                const heartbeat = (await tx.session.findUnique({
                    where: { id: registration.binding.sessionId }, select: { active: true },
                }))?.active === true;
                if (heartbeat) await lockSessionRowInTx(tx, registration.binding.sessionId);
                else await acquireSessionAccountCursorLocksInTx(tx, [registration.binding.sessionId]);
                // An already-active heartbeat only extends the liveness fence and never
                // flips active or badge inputs, so skip wide stored-content columns.
                const session = heartbeat
                    ? await tx.session.findUnique({
                        where: { id: registration.binding.sessionId },
                        select: {
                            active: true,
                            archivedAt: true,
                            lastActiveAt: true,
                            publisherGeneration: true,
                            publisherGenerationLastActiveAt: true,
                            updatedAt: true,
                        },
                    })
                    : await tx.session.findUnique({
                        where: { id: registration.binding.sessionId },
                        select: withSessionContentSelect({
                            ...sessionActivityBadgeSelect,
                            lastActiveAt: true,
                            publisherGeneration: true,
                            publisherGenerationLastActiveAt: true,
                            updatedAt: true,
                        }),
                    }).then(decodeSessionStoredContent);
                if (!session) return { status: "rejected", reason: "not_found" };
                if (session.archivedAt !== null) return { status: "rejected", reason: "archived" };
                if (
                    session.active !== heartbeat
                    || session.publisherGeneration !== registration.publisherGeneration
                    || session.lastActiveAt.getTime() !== registration.committedFence.getTime()
                    || session.publisherGenerationLastActiveAt?.getTime() !== registration.committedFence.getTime()
                ) {
                    return { status: "superseded" };
                }
                const committedFence = new Date(Math.max(observationTime, session.lastActiveAt.getTime() + 1));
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
                        updatedAt: session.updatedAt,
                    },
                });
                if (updated.count !== 1) return { status: "superseded" };
                afterTx(tx, () => {
                    const observation = { kind: 'session' as const, accountId: registration.binding.accountId,
                        id: registration.binding.sessionId, activeAt: committedFence.getTime() };
                    schedulePresenceDeadline(observation);
                    if (!session.active) void publishPresenceDeadline(observation);
                });
                // Inactive → active is a transition every reader must observe.
                // A heartbeat of an already-active publisher only extends the
                // liveness fence: no durable row fact changed for catch-up.
                const recipientCursors = session.active ? [] : await markSessionProjectionRecipientsChanged({
                    tx,
                    sessionId: registration.binding.sessionId,
                    usageAccountingChanged: false,
                    memoryInputsChanged: false,
                    followSourceChanged: true,
                    followReceiverAvailabilityChanged: true,
                });
                return sessionRecipientPublicationResult({
                    status: "touched",
                    committedFence,
                    activeAt: committedFence,
                    recipientCursors,
                });
            });
            if (result.status === "touched") {
                rememberRegistration(params.socket, {
                    binding: registration.binding,
                    committedFence: result.committedFence,
                    publisherGeneration: registration.publisherGeneration,
                });
            }
            return result;
        },
    );

    const closeBinding = async (params: CloseSessionPublisherParams): Promise<CloseSessionPublisherResult> => {
        const admission = options.poolTransport && params.settleLatestTurn !== false
            ? await inReadSnapshot(tx => assertSessionOwnerInTx({ tx,
                accountId: params.binding.accountId, sessionId: params.binding.sessionId })) : null;
        const admittedAccess = admission?.ok ? admission.access : undefined;
        const presetPoolSelections = options.poolTransport && admittedAccess
            ? await prepareSessionLifecyclePoolSelections({ sessionId: params.binding.sessionId,
                event: 'parentTurnCancelled', transport: options.poolTransport() }) : undefined;
        return await inTx(async (tx): Promise<PresenceInTxResult<CloseSessionPublisherResult>> => {
            const sessionIds = [params.binding.sessionId];
            await acquireSessionAccountCursorLocksInTx(tx, sessionIds, [], params.settleLatestTurn === false
                ? machineTerminalPublicationAudience(sessionIds) : { includeLifecyclePublications: true });
            return closeSessionPublisherBindingInTx(tx, { ...params, presetPoolSelections, admittedAccess }, now);
        });
    };

    /** Retire the exact admitted Home generation, settling its Turn if cancellation could not be confirmed. */
    const closeHomePublisher = async (
        publisher: HomeSessionPublisherAuthority, mutationId: string, publisherDisconnected?: true,
    ): Promise<CloseSessionPublisherResult> => {
        const { sessionId, accountId: publisherAccountId, publisherGeneration } = publisher;
        const retire = async () => {
            const result = await closeBinding({
                host: 'home',
                binding: publisher,
                authority: { kind: 'generation', publisherGeneration },
                mutationId,
                settleLatestTurn: publisherDisconnected === true,
                publisherDisconnected,
            });
            if (homePublisherLifetimes.get(sessionId) === publisherGeneration) {
                homePublisherLifetimes.delete(sessionId);
                pendingHomePublisherRetirements.delete(sessionId);
            }
            if (result.status === 'closed') {
                void publishSessionAfterCommit(sessionId, 'Runtime closed', () => publishSessionPublisherClose({
                    sessionId, publisherAccountId, closed: result,
                }));
            }
            return result;
        };
        try {
            return await retire();
        } catch (error) {
            if (homePublisherLifetimes.get(sessionId) === publisherGeneration) {
                pendingHomePublisherRetirements.set(sessionId, retire);
                scheduleHomePublisherRetirement();
            }
            throw error;
        }
    };

    type MachineProcessTerminalCapture = Readonly<{
        binding: SessionPublisherBinding;
        installedMachineCustody?: InstalledMachineTerminalCustody;
    }>;
    type ExplicitMachineStopCapture = Readonly<{
        binding: SessionPublisherBinding;
        /** Home admitted the Session owner's Stop on this exact binding after their Machine access ended. */
        ownedStopBound?: boolean;
    }>;
    const captureMachineStop = async (params:
        | (MachineProcessTerminalCapture & { kind: "process-exit" })
        | (ExplicitMachineStopCapture & { kind: "explicit-stop" }),
    ): Promise<CaptureExplicitMachineStopResult> => await inReadSnapshot(async (tx): Promise<CaptureExplicitMachineStopResult> => {
        const session = await tx.session.findUnique({
            where: { id: params.binding.sessionId },
            select: {
                active: true,
                lastActiveAt: true,
                publisherGeneration: true,
                publisherGenerationLastActiveAt: true,
                accountId: true,
                runtimeMachineTarget: true,
            },
        });
        const installedMachineCustody = params.kind === "process-exit" ? params.installedMachineCustody : undefined;
        if (!session) return { status: "rejected", reason: installedMachineCustody?.required ? "machine_control_unavailable" : "not_found" };
        const hasInstalledCustody = installedMachineCustody !== undefined
            && await hasInstalledMachineTerminalCustodyInTx(tx, {
                binding: params.binding, installedMachineCustody, session,
            });
        let mayBeTemporary = true;
        if (!hasInstalledCustody && !(params.kind === "explicit-stop" && params.ownedStopBound)) {
            if (installedMachineCustody?.required) {
                return { status: "rejected", reason: "machine_control_unavailable" };
            }
            const currentFacts = await readCurrentSessionScopedMachineAccessFactsInTx({ tx, ...params.binding });
            if (!currentFacts || !await hasCurrentSessionScopedMachineAccessInTx({ tx, ...params.binding, currentFacts })) {
                return { status: "rejected", reason: "machine_control_unavailable" };
            }
            mayBeTemporary = currentFacts.machine.kind === "ephemeral_session_runner";
        }
        const placement = readRetainedCommittedSessionInputMachineTarget({ ...session, id: params.binding.sessionId });
        if (params.kind === "process-exit" && !isMachineProcessTerminalPlacement(placement, params.binding.machineId, installedMachineCustody)) {
            return { status: "already_inactive" };
        }
        const runnerAccessCurrent = mayBeTemporary && (!session.active || params.kind === "explicit-stop")
            && await readMaterializedEphemeralRunnerBindingStateInTx(tx, params.binding) === "current";
        const authority = session.publisherGeneration > 0n
            && session.publisherGenerationLastActiveAt?.getTime() === session.lastActiveAt.getTime()
            ? {
                kind: "generation" as const,
                publisherGeneration: session.publisherGeneration,
            }
            : {
                kind: "legacy-heartbeat" as const,
                committedFence: new Date(session.lastActiveAt.getTime()),
            };
        if (!session.active && !runnerAccessCurrent) {
            // Presence expiry does not end a publisher. A terminal report or confirmed
            // Stop can still retire the exact retained publisher on its committed Machine.
            if (authority.kind !== "generation" || !placement || !("machineId" in placement) || placement.machineId !== params.binding.machineId) {
                return { status: "already_inactive" };
            }
        }
        return {
            status: "captured",
            ...(runnerAccessCurrent ? { runnerAccessCurrent: true } : {}),
            target: {
                binding: { ...params.binding },
                authority,
            },
        };
    });

    const captureExplicitMachineStop = (params: ExplicitMachineStopCapture) =>
        captureMachineStop({ ...params, kind: "explicit-stop" });
    /** The computer asks only after the runner's process ended. */
    const captureMachineSessionTerminal = async (params: MachineProcessTerminalCapture): Promise<CaptureExplicitMachineStopResult> => {
        const captured = await captureMachineStop({ ...params, kind: "process-exit" });
        if (captured.status === "already_inactive") await settleEndedRunnerPendingClaims(params.binding);
        return captured;
    };

    const finalizeExplicitMachineStop = async (params: Readonly<{
        target: ExplicitMachineStopTarget;
        delivery?: "not_delivered";
    }>): Promise<CloseSessionPublisherResult> => await closeBinding({
        binding: params.target.binding,
        authority: params.target.authority,
        personStopped: true,
        ...(params.delivery === "not_delivered" ? { requireCurrentRunner: true, publisherDisconnected: true } : {}),
        mutationId: params.target.authority.kind === "generation"
            ? `explicit-machine-stop:generation:${params.target.authority.publisherGeneration}`
            : `explicit-machine-stop:legacy-heartbeat:${params.target.authority.committedFence.getTime()}`,
    });

    const finalizeMachineSessionTerminal = async (params: Readonly<{
        target: MachineSessionTerminalTarget;
        installedMachineCustody?: InstalledMachineTerminalCustody;
    }>): Promise<CloseSessionPublisherResult> => {
        const closed = await closeBinding({
            binding: params.target.binding,
            authority: params.target.authority,
            machineProcessExit: true,
            mutationId: params.target.authority.kind === "generation"
                ? `machine-session-terminal:generation:${params.target.authority.publisherGeneration}`
                : `machine-session-terminal:legacy-heartbeat:${params.target.authority.committedFence.getTime()}`,
            settleLatestTurn: false,
            installedMachineCustody: params.installedMachineCustody,
        });
        if (closed.status === "closed" || closed.status === "already_inactive") await settleEndedRunnerPendingClaims(params.target.binding);
        return closed;
    };

    const closePublisher = (params: Readonly<{ socket: object }>): Promise<CloseSessionPublisherResult> => {
        const existing = closeResults.get(params.socket);
        if (existing) {
            return existing.then((settled): CloseSessionPublisherResult => settled.status === "closed"
                ? { status: "closed_replay", activeAt: new Date(settled.activeAt.getTime()) }
                : settled);
        }
        const result = serialize(params.socket, async (): Promise<CloseSessionPublisherResult> => {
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
                publisherDisconnected: true,
                preserveAcceptedCloudTurn: true,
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

    const publishSnapshot = async (params: Readonly<{
        socket: object;
        binding: SessionPublisherBinding;
        completeSnapshot: unknown;
        retainedContext?: RetainedPendingContextV1;
    }>) => await serialize(params.socket, async () => {
        const snapshot = parseCompleteSnapshot(params.completeSnapshot);
        if (!snapshot) return { status: "rejected", reason: "invalid-params" } as const;
        const registration = registrations.get(params.socket);
        if (!registration) {
            const result = await registerOnce(params.binding, snapshot, undefined, params.retainedContext);
            if (result.status !== "registered") return result;
            rememberRegistration(params.socket, {
                binding: { ...params.binding },
                committedFence: new Date(result.committedFence.getTime()),
                publisherGeneration: result.publisherGeneration,
            });
            return {
                ...result.activity,
                activeAt: result.activeAt,
                recipientCursors: result.recipientCursors,
            };
        }
        if (!sameBinding(registration.binding, params.binding)) {
            return { status: "rejected", reason: "superseded" } as const;
        }
        return await updateSessionRuntimeActivityProjection({
            ...registration.binding,
            boundCommittedFence: registration.committedFence,
            ...snapshot,
        });
    });

    const runAsCurrentPublisher = async <T>(params: Readonly<{
        socket: object;
        operation: (authority: CurrentSessionPublisherAuthority) => Promise<T>;
    }>): Promise<T | null> => await serialize(params.socket, async () => {
        const registration = registrations.get(params.socket);
        if (!registration) return null;
        return await params.operation({
            ...registration.binding,
            committedFence: new Date(registration.committedFence.getTime()),
        });
    });

    const runAsCurrentPublisherInTx = async <T>(params: Readonly<{
        socket: object;
        deadlineAtMs?: number;
        prepare?: InTxOptions['prepare'];
        /**
         * `verified` (snapshot mode only): this transaction already proved the registration's exact
         * current authority and generation; consumers need not read the publisher Session again.
         */
        operation: (authority: CurrentSessionPublisherAuthority, tx: Tx,
            verified: Readonly<{ publisherGeneration: bigint }> | null) => Promise<T>;
    }> & (
        | Readonly<{ authorityMode?: "serialized"; isolationLevel?: InTxOptions["isolationLevel"] }>
        /** Progress writes recheck publisher authority in this Serializable snapshot,
         * without joining heartbeat/publication writers on the socket lock. */
        | Readonly<{ authorityMode: "snapshot"; isolationLevel: "Serializable" }>
    )): Promise<ResolvedTransactionResult<T> | null> => {
        const operation = async () => {
            const registration = registrations.get(params.socket);
            if (!registration) return null;
            return await inTx(async (tx) => {
                // Snapshot operations do not hold the socket lock. A heartbeat
                // may commit while database admission waits; resolve this
                // registration's current fence inside the transaction rather
                // than treating that same-publisher heartbeat as replacement.
                const currentAuthority = params.authorityMode === 'snapshot'
                    ? await readExactCurrentPublisherAuthorityInTx(tx, {
                        ...registration.binding,
                        publisherGeneration: registration.publisherGeneration,
                    }, registration.binding.accountId, registration.binding.sessionId, undefined, { admittedWork: true })
                    : null;
                // An unavailable registration keeps its captured precondition:
                // the consuming guard must retain its own typed refusal.
                return await params.operation(currentAuthority ?? {
                    ...registration.binding,
                    committedFence: new Date(registration.committedFence.getTime()),
                }, tx, currentAuthority ? { publisherGeneration: registration.publisherGeneration } : null);
            }, {
                deadlineAtMs: params.deadlineAtMs,
                ...(params.prepare ? { prepare: params.prepare } : {}),
                ...(params.isolationLevel === undefined ? {} : { isolationLevel: params.isolationLevel }),
            });
        };
        return params.authorityMode === "snapshot"
            ? await operation()
            : await serialize(params.socket, operation, { deadlineAtMs: params.deadlineAtMs });
    };

    const readCurrentPublisherPrecondition = async (params: Readonly<{
        socket: object;
    }>): Promise<SessionMetadataPublisherPreconditionV1 | null> =>
      await serialize(params.socket, async () => {
        const registration = registrations.get(params.socket);
        if (!registration) return null;
        // This observation confers no new admission. Read the exact publisher
        // lifetime from one snapshot; each consuming mutation
        // independently fences its commit. Joining Account cursor writers here
        // needlessly serializes model publication and first-input readiness.
        const current = await inReadSnapshot(async (tx) =>
            await readExactCurrentPublisherAuthorityInTx(
                tx,
                {
                    ...registration.binding,
                    committedFence: new Date(
                        registration.committedFence.getTime(),
                    ),
                },
                registration.binding.accountId,
                registration.binding.sessionId,
                undefined,
                { admittedWork: true },
            ));
        return current
          ? {
              machineId: registration.binding.machineId,
              committedFenceMs: registration.committedFence.getTime(),
              publisherGeneration: registration.publisherGeneration.toString(),
            }
          : null;
    });

    const checkCurrentPublisher = async (params: Readonly<{
        socket: object;
    }>): Promise<boolean> =>
      (await readCurrentPublisherPrecondition(params)) !== null;

    const resolveProjectedCurrentPublisher = async (params: Readonly<{
        expectedAccountId: string;
        expectedSessionId: string;
        projection: unknown;
    }>): Promise<CurrentSessionPublisherAuthority | null> => {
        const projection = parseSessionPublisherAuthorityProjection(params.projection);
        if (
            !projection
            || projection.accountId !== params.expectedAccountId
            || projection.sessionId !== params.expectedSessionId
        ) {
            return null;
        }
        return await inReadSnapshot(async (tx) => await readExactCurrentPublisherAuthorityInTx(tx, {
            accountId: projection.accountId,
            machineId: projection.machineId,
            sessionId: projection.sessionId,
            publisherGeneration: BigInt(projection.publisherGeneration),
        }, params.expectedAccountId, params.expectedSessionId));
    };

    const isCurrentPublisherProjection = async (params: Readonly<{
        expectedAccountId: string;
        expectedSessionId: string;
        projection: unknown;
    }>): Promise<boolean> => (
        await resolveProjectedCurrentPublisher(params)
    ) !== null;

    const runAsProjectedCurrentPublisher = async <T>(params: Readonly<{
        expectedAccountId: string;
        expectedSessionId: string;
        initialProjection: unknown;
        operation: (authority: CurrentSessionPublisherAuthority) => Promise<T>;
    }>): Promise<RunAsProjectedCurrentPublisherResult<T>> => {
        const initialAuthority = await resolveProjectedCurrentPublisher({
            expectedAccountId: params.expectedAccountId,
            expectedSessionId: params.expectedSessionId,
            projection: params.initialProjection,
        });
        if (!initialAuthority) return { status: "unavailable" };

        const value = await params.operation(initialAuthority);
        return { status: "current", value };
    };

    const forgetDisconnectedPublisher = async (params: Readonly<{ socket: object }>) => await serialize(
        params.socket,
        async () => {
            try {
                const registration = registrations.get(params.socket);
                if (!registration) return { status: "unregistered" } as const;
                if (closeResults.has(params.socket)) return { status: "closed" } as const;
                return await inTx(async (tx) => {
                    await acquireSessionAccountCursorLocksInTx(tx, [registration.binding.sessionId]);
                    const session = await tx.session.findUnique({
                        where: { id: registration.binding.sessionId },
                        select: {
                            archivedAt: true,
                            lastActiveAt: true,
                            publisherGeneration: true,
                            publisherGenerationLastActiveAt: true,
                        },
                    });
                    if (!session) return { status: "rejected", reason: "not_found" } as const;
                    if (session.archivedAt !== null) return { status: "rejected", reason: "archived" } as const;
                    if (
                        session.publisherGeneration !== registration.publisherGeneration
                        || session.lastActiveAt.getTime() !== registration.committedFence.getTime()
                        || session.publisherGenerationLastActiveAt?.getTime() !== registration.committedFence.getTime()
                    ) {
                        return { status: "rejected", reason: "superseded" } as const;
                    }
                    const activity = await writeSessionRuntimeActivityProjectionInTx({
                        tx,
                        sessionId: registration.binding.sessionId,
                        state: "unknown",
                        activeCount: 0,
                        preserveWake: true,
                    });
                    if (activity.status === "rejected") return activity;
                    const recipientCursors = activity.status === "applied"
                        ? await markSessionProjectionRecipientsChanged({ tx, sessionId: registration.binding.sessionId, usageAccountingChanged: false, memoryInputsChanged: false })
                        : [];
                    return sessionRecipientPublicationResult({ ...activity, recipientCursors });
                });
            } finally {
                registrations.delete(params.socket);
                closeResults.delete(params.socket);
                writeSessionPublisherAuthorityProjection(params.socket, null);
            }
        },
    );

    return {
        registerPublisher,
        registerHomePublisher,
        extendPublisher,
        touchPublisher,
        closePublisher,
        closeHomePublisher,
        captureExplicitMachineStop,
        finalizeExplicitMachineStop,
        captureMachineSessionTerminal,
        finalizeMachineSessionTerminal,
        publishSnapshot,
        runAsCurrentPublisher,
        runAsCurrentPublisherInTx,
        readCurrentPublisherPrecondition,
        checkCurrentPublisher,
        resolveProjectedCurrentPublisher,
        isCurrentPublisherProjection,
        runAsProjectedCurrentPublisher,
        forgetDisconnectedPublisher,
    };
}
