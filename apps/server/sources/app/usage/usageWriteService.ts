import { readStoredSessionTurnWorkflowInvocation } from '@/app/session/turns/parseSessionTurnState';
import { noteUsageWritten } from './counted/noteUsageWritten';
import { usageCountEventIdentitySelect, type UsageCountEventIdentity } from './counted/usageCountedSubject';
import type { WorkflowPaidWorkObservationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { dropNativeUsageSourceCoverage, invalidateNativeUsageSourceCoverage, nativeUsageCoverageKey, recordUsageAccountingChange, saveNativeUsageSourceCoverage } from './nativeUsageSourceCoverage';
import type { UsageNativeSourceCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { recordTeamCredentialAdmissionCountersInTx, refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { createHash, randomUUID } from "node:crypto";
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { areSameAgentRoutingIdentity, normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { isDeepStrictEqual } from "node:util";
import type { UsageEventIngestRefusalCode, UsageEventIngestRequest, UsageNativeAccountingSubject, UsageNativeHistoryDeleteRequest, UsageObservationCost, UsageObservationTokens } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageNativeAccountingSubjectSchema, readUsageAccountingMetadata } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Prisma, UsageEvent } from "@prisma/client";
import { buildUsageEphemeral, eventRouter } from "@/app/events/eventRouter";
import { publishTeamCredentialUsageChangedInTx } from "./teamCredentialUsageInvalidation";
import { PAID_AUTOMATIC_WORK_USAGE_SOURCE, TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE, TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE } from "./usageSourceClassifier";
import { usageReportWritesCounter } from "@/app/monitoring/metrics/index";
import { afterTx, inTx, isRetryableTransactionError, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { db, isPrismaUniqueConstraintError } from "@/storage/db";
import { getDbProviderFromEnv, isPrismaErrorCode, prismaRuntime } from "@/storage/prisma";
import { readPrismaDriverErrorCause } from '@/storage/prismaErrors';
import { jsonPathEquals } from "@/storage/jsonPathFilter";
import { portableQueryChunks, portableQueryMaxChunkSize } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { AsyncLock } from "@/utils/runtime/lock";
import { nativeUsageBatchReader, readRunnerUsageThreads } from "./readNativeUsageBatchRows";
import { addToNativeUsageSums, fromStoredNativeUsageSum, isInNativeUsageSums, isOlderNativeUsageObservation, isReplyInNativeUsageSums, nativeUsageSumRowFor, toNativeUsageSumRecord, toNativeUsageSumRow, type NativeUsageSum, type NativeUsageSumRecord, type NativeUsageSums } from "./nativeUsageSums";
import { usageRowRecordCount, USAGE_SUM_QUARTER_MS } from "./usageSum";
import { usageRetentionBoundaryScope } from "./usageRetentionBoundary";
import { LegacyUsageReportDataSchema, legacyUsageReportAgentId, legacyUsageReportCanonicalOrder, readLegacyUsageReportKey } from "./legacyUsageReportSchema";
import {
    normalizeLegacyUsageCost,
    normalizeLegacyUsageTokens,
    subtractUsageCost,
    subtractUsageTokens,
    usageHasAnyValue,
} from "./usageMetrics";

export type LegacyUsageReportInput = Readonly<{
    accountId: string;
    key: string;
    sessionId: string | null;
    tokens: Record<string, number> & { total: number };
    cost: Record<string, number> & { total: number };
}>;

export type RecordLegacyUsageReportResult =
    | {
        ok: true;
        changed: boolean;
        report: {
            id: string;
            createdAt: Date;
            updatedAt: Date;
        };
        usageEventId: string | null;
      }
    | {
        ok: false;
        error: 'invalid-params' | 'session-not-found';
      };

type UsageReportWriteMetric = Readonly<{
    scope: "account" | "session";
    result: "created" | "updated" | "unchanged" | "session_not_found";
}>;

type UsageWriteLockState = {
    readonly lock: AsyncLock;
    refs: number;
};

const usageWriteLocks = new Map<string, UsageWriteLockState>();

async function inUsageWriteLock<T>(key: string, run: () => Promise<T> | T): Promise<T> {
    let state = usageWriteLocks.get(key);
    if (!state) {
        state = { lock: new AsyncLock(), refs: 0 };
        usageWriteLocks.set(key, state);
    }
    state.refs += 1;
    try {
        return await state.lock.inLock(run);
    } finally {
        state.refs -= 1;
        if (state.refs === 0 && usageWriteLocks.get(key) === state) {
            usageWriteLocks.delete(key);
        }
    }
}

function inAccountLegacyUsageWriteLock<T>(
    params: Readonly<{ accountId: string; key: string }>,
    run: () => Promise<T>,
): Promise<T> {
    return inUsageWriteLock(JSON.stringify(['legacy', params.accountId, params.key]), run);
}

function nativeUsageHistoryLockKey(
    accountId: string,
    source: Pick<UsageNativeHistoryDeleteRequest, 'machineId' | 'sourceRootKey'>,
): string {
    return JSON.stringify(['native', accountId, source.machineId, source.sourceRootKey]);
}

function inNativeUsageHistoryLocks<T>(keys: readonly string[], run: () => Promise<T> | T): Promise<T> {
    // Older clients can send one batch spanning several roots. Take the locks in
    // a stable order and keep the existing single transaction and prefix result.
    const acquire = (index: number): Promise<T> => inUsageWriteLock(keys[index]!, () =>
        index === keys.length - 1 ? run() : Promise.resolve().then(() => acquire(index + 1)));
    return acquire(0);
}

export type NewLinkedUsageObservation = Readonly<{ sessionId: string; observedAt: number; turnId?: string }>;

export type RecordUsageEventResult =
    | {
        ok: true;
        newLinkedUsage?: readonly NewLinkedUsageObservation[];
        newSessionUsage?: Readonly<{ sessionId: string; turnId?: string }>;
        event: {
            id: string;
            createdAt: Date;
        };
      }
    | {
        ok: false;
        error: UsageEventIngestRefusalCode;
      };

/** Internal-only authority for Team credential usage. Public Account ingest never accepts this shape. */
export type TeamCredentialUsageWriteAuthority =
    | Readonly<{
        kind: "teamCredentialAdmission";
        requestingAccountId: string;
        resourceId: string;
        externalApiKeyId: string | null;
        sourceCredentialId: string | null;
        workerMachineId: string | null;
        brokerMachineId: string | null;
        deliveryMode: "brokered" | "direct" | "external_api";
        executionRunId: string | null;
        groupIds: readonly string[];
    }>
    | Readonly<{
        kind: "teamCredentialExternalTerminal";
        admissionUsageEventId: string;
        requestingAccountId: string;
        resourceId: string;
        brokerMachineId: string;
    }>;

type SessionUsageAttribution = Readonly<{
    resourceId: string | null;
    actorAccountId: string | null;
    deliveryMode: string | null;
    sourceCredentialId: string | null;
    brokerMachineId: string | null;
    executionRunId: string | null;
    workflowRunId?: string;
    admittedGroupIds: ReadonlySet<string>;
}>;

const noAdmittedGroupIds: ReadonlySet<string> = new Set();

const emptySessionUsageAttribution = (): SessionUsageAttribution => ({
    resourceId: null,
    actorAccountId: null,
    deliveryMode: null,
    sourceCredentialId: null,
    brokerMachineId: null,
    executionRunId: null,
    admittedGroupIds: noAdmittedGroupIds,
});

async function readAdmittedSessionUsageAttributionInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; sessionId: string; turnId: string | null }>,
): Promise<SessionUsageAttribution> {
    if (!params.turnId) return emptySessionUsageAttribution();
    const turn = await tx.sessionTurn.findUnique({
        where: { sessionId_turnId: { sessionId: params.sessionId, turnId: params.turnId } },
        select: {
            id: true,
            workflowInvocationJson: true,
            usageActorAccountId: true,
            teamCredentialResourceId: true,
            credentialDeliveryMode: true,
        },
    });
    let workflowRunId: string | undefined;
    if (turn?.workflowInvocationJson) {
        const invocation = readStoredSessionTurnWorkflowInvocation(turn.workflowInvocationJson);
        if (invocation) {
            const admitted = await tx.workflowRunInvocation.findFirst({
                where: {
                    id: invocation.invocationRecordId,
                    runId: invocation.runId,
                    run: { accountId: params.accountId, linkedAccountId: params.accountId },
                },
                select: { runId: true },
            });
            workflowRunId = admitted?.runId;
        }
    }
    const turnAttribution = turn
        ? {
            workflowRunId,
            resourceId: turn.teamCredentialResourceId,
            actorAccountId: turn.usageActorAccountId,
            deliveryMode: turn.credentialDeliveryMode,
            executionRunId: null,
        }
        : null;
    // The authoritative turn witness carries no Team attribution, and every
    // admission row is written with a resource and actor, so no admission could
    // agree with it. Reading them would only re-derive the same nulls.
    if (turnAttribution && turnAttribution.resourceId === null) {
        return { ...emptySessionUsageAttribution(), ...turnAttribution };
    }
    const admissions = await tx.usageEvent.findMany({
        where: {
            accountId: params.accountId,
            sessionId: params.sessionId,
            turnId: params.turnId,
            source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
            requestCount: { gt: 0 },
            ...(turnAttribution?.resourceId
                ? { teamCredentialResourceId: turnAttribution.resourceId }
                : {}),
        },
        select: {
            id: true,
            teamCredentialResourceId: true,
            teamCredentialActorAccountId: true,
            credentialDeliveryMode: true,
            teamCredentialSourceCredentialId: true,
            brokerMachineId: true,
            executionRunId: true,
            teamCredentialGroupAttributions: { select: { teamGroupId: true } },
        },
    });
    const first = admissions[0];
    if (!first) {
        return { ...emptySessionUsageAttribution(), ...turnAttribution };
    }
    const admittedGroupIds = new Set(admissions.flatMap(admission =>
        admission.teamCredentialGroupAttributions.map(({ teamGroupId }) => teamGroupId)));
    const admissionAttributionAgrees = admissions.every((candidate) => (
        candidate.teamCredentialResourceId === first.teamCredentialResourceId
        && candidate.teamCredentialActorAccountId === first.teamCredentialActorAccountId
        && candidate.credentialDeliveryMode === first.credentialDeliveryMode
    ));
    const sourceCredentialAgrees = admissions.every((candidate) => (
        candidate.teamCredentialSourceCredentialId === first.teamCredentialSourceCredentialId
    ));
    const brokerMachineAgrees = admissions.every((candidate) => (
        candidate.brokerMachineId === first.brokerMachineId
    ));
    const executionRunId = admissions.every((candidate) => candidate.executionRunId === first.executionRunId)
        ? first.executionRunId ?? null
        : null;
    if (!turnAttribution) {
        return admissionAttributionAgrees
            ? {
                resourceId: first.teamCredentialResourceId,
                actorAccountId: first.teamCredentialActorAccountId,
                deliveryMode: first.credentialDeliveryMode,
                sourceCredentialId: sourceCredentialAgrees ? first.teamCredentialSourceCredentialId : null,
                brokerMachineId: brokerMachineAgrees ? first.brokerMachineId : null,
                executionRunId,
                admittedGroupIds,
            }
            : emptySessionUsageAttribution();
    }
    const matchingAdmissionsAgree = admissionAttributionAgrees
        && first.teamCredentialActorAccountId === turnAttribution.actorAccountId
        && first.credentialDeliveryMode === turnAttribution.deliveryMode;
    return {
        ...turnAttribution,
        sourceCredentialId: matchingAdmissionsAgree && sourceCredentialAgrees
            ? first.teamCredentialSourceCredentialId
            : null,
        brokerMachineId: matchingAdmissionsAgree && brokerMachineAgrees ? first.brokerMachineId : null,
        executionRunId: matchingAdmissionsAgree ? executionRunId : null,
        admittedGroupIds,
    };
}

async function copyAdmissionGroupAttributionInTx(
    tx: Tx,
    params: Readonly<{ admittedGroupIds: ReadonlySet<string>; usageEventId: string }>,
): Promise<void> {
    const groupIds = [...params.admittedGroupIds];
    if (groupIds.length === 0) return;
    // Two concurrent reports carrying the same idempotency key can reach this
    // helper with the SAME `usageEventId`. A portable conflict-ignoring batch
    // insert (`INSERT ... ON CONFLICT DO NOTHING` on PostgreSQL/SQLite,
    // `INSERT IGNORE INTO` on MySQL) keeps duplicate settlement atomic in one
    // statement per chunk instead of 2N serial upserts.
    const rawTx = tx as Partial<Pick<Tx, "$executeRaw">>;
    if (typeof rawTx.$executeRaw === "function") {
        const { sql, identifier, mysql } = storageSql();
        const table = identifier("UsageEventTeamCredentialGroupAttribution");
        const usageEventIdCol = identifier("usageEventId");
        const teamGroupIdCol = identifier("teamGroupId");
        const insert = sql.raw(mysql ? "INSERT IGNORE INTO" : "INSERT INTO");
        const onConflict = sql.raw(mysql ? "" : "ON CONFLICT DO NOTHING");
        for (const chunk of portableQueryChunks({ values: groupIds, bindingsPerValue: 2, fixedBindings: 0 })) {
            const values = sql.join(
                chunk.map((teamGroupId) => sql.sql`(${params.usageEventId}, ${teamGroupId})`),
                ", ",
            );
            await rawTx.$executeRaw(sql.sql`
                ${insert} ${table} (${usageEventIdCol}, ${teamGroupIdCol})
                VALUES ${values}
                ${onConflict}
            `);
        }
        return;
    }
    for (const teamGroupId of groupIds) {
        await tx.usageEventTeamCredentialGroupAttribution.upsert({
            where: { usageEventId_teamGroupId: { usageEventId: params.usageEventId, teamGroupId } },
            create: { usageEventId: params.usageEventId, teamGroupId },
            update: {},
        });
    }
}

export function buildTeamCredentialAdmissionIdempotencyKey(params: Readonly<{
    storageAccountId: string;
    resourceId: string;
    actorAccountId: string;
    externalApiKeyId: string | null;
    requestIdentity: string;
    source: string;
}>): string {
    const rawKey = JSON.stringify([
        params.storageAccountId,
        params.resourceId,
        params.actorAccountId,
        params.externalApiKeyId,
        params.requestIdentity,
        params.source,
    ]);
    const digest = createHash("sha256").update(rawKey).digest("hex");
    return `usage_event:v2:${digest}`;
}

type TeamCredentialAdmissionUsageIdentity = Readonly<{
    accountId: string;
    sessionId: string | null;
    turnId: string | null;
    externalKey: string;
    modelId?: string | null;
    authority: Omit<Extract<TeamCredentialUsageWriteAuthority, { kind: "teamCredentialAdmission" }>, "groupIds">;
}>;

type TeamCredentialAdmissionUsageEventRow = Readonly<{
    id: string;
    accountId: string;
    sessionId: string | null;
    turnId: string | null;
    externalKey: string | null;
    source: string;
    requestCount: number;
    modelId: string | null;
    machineId: string | null;
    brokerMachineId: string | null;
    teamCredentialResourceId: string | null;
    teamCredentialActorAccountId: string | null;
    teamCredentialExternalApiKeyId: string | null;
    teamCredentialSourceCredentialId: string | null;
    credentialDeliveryMode: string | null;
    executionRunId: string | null;
}>;

function isSameTeamCredentialAdmissionUsageIdentity(
    event: TeamCredentialAdmissionUsageEventRow,
    params: TeamCredentialAdmissionUsageIdentity,
): boolean {
    return event.accountId === params.accountId
        && event.sessionId === params.sessionId
        && event.turnId === params.turnId
        && event.externalKey === params.externalKey
        && event.source === TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE
        && event.requestCount === 1
        && event.modelId === (params.modelId ?? null)
        && event.machineId === params.authority.workerMachineId
        && event.brokerMachineId === params.authority.brokerMachineId
        && event.teamCredentialResourceId === params.authority.resourceId
        && event.teamCredentialActorAccountId === params.authority.requestingAccountId
        && event.teamCredentialExternalApiKeyId === params.authority.externalApiKeyId
        && event.teamCredentialSourceCredentialId === params.authority.sourceCredentialId
        && event.credentialDeliveryMode === params.authority.deliveryMode
        && event.executionRunId === params.authority.executionRunId;
}

/**
 * Reads an already-recorded admission through the writer's exact idempotency
 * identity. Admission calls this before evaluating today's limits so a retry
 * cannot be reclassified as a new denied request after its first dispatch.
 */
export async function resolveExistingTeamCredentialAdmissionUsageEventInTx(
    tx: Tx,
    params: TeamCredentialAdmissionUsageIdentity,
    options?: Readonly<{ rejectReplayByRequestIdentity: true }>,
): Promise<Readonly<{ id: string; groupIds: readonly string[] }> | null> {
    const idempotencyKey = buildTeamCredentialAdmissionIdempotencyKey({
        storageAccountId: params.accountId,
        resourceId: params.authority.resourceId,
        actorAccountId: params.authority.requestingAccountId,
        externalApiKeyId: params.authority.externalApiKeyId,
        requestIdentity: params.externalKey,
        source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
    });
    const event = await tx.usageEvent.findUnique({
        where: { idempotencyKey },
        select: {
            id: true,
            accountId: true,
            sessionId: true,
            turnId: true,
            externalKey: true,
            source: true,
            requestCount: true,
            modelId: true,
            machineId: true,
            brokerMachineId: true,
            teamCredentialResourceId: true,
            teamCredentialActorAccountId: true,
            teamCredentialExternalApiKeyId: true,
            teamCredentialSourceCredentialId: true,
            credentialDeliveryMode: true,
            executionRunId: true,
            teamCredentialGroupAttributions: { select: { teamGroupId: true } },
        },
    });
    if (!event) return null;
    if (!options?.rejectReplayByRequestIdentity && !isSameTeamCredentialAdmissionUsageIdentity(event, params)) {
        throw new Error("conflicting team credential usage admission fact");
    }
    return {
        id: event.id,
        groupIds: event.teamCredentialGroupAttributions.map(({ teamGroupId }) => teamGroupId).sort(),
    };
}

function toUsageEventCreateInput(
    accountId: string,
    request: UsageEventIngestRequest,
    attribution: SessionUsageAttribution = emptySessionUsageAttribution(),
    idempotencyKey = buildUsageEventIdempotencyKey(accountId, request),
    overlap?: NormalizedUsageOverlap,
    parsedSubject: UsageNativeAccountingSubject | null = request.subject ?? readStoredNativeSubject(request.metadata),
    parsedRuntimeAccounting: ReturnType<typeof readUsageAccountingMetadata> = readUsageAccountingMetadata(request.metadata),
) {
    return {
        accountId,
        sessionId: request.sessionId || request.subject?.linkedSessionId || null,
        observedAt: new Date(request.observedAt),
        agentId: normalizeBundledAgentRoutingId(request.agentId),
        backendMode: request.backendMode ?? null,
        modelId: request.modelId ?? null,
        projectKey: request.projectKey ?? null,
        workspaceId: request.workspaceId ?? null,
        machineId: parsedSubject?.machineId ?? request.machineId ?? null,
        source: request.source,
        scope: request.scope,
        externalKey: request.externalKey ?? null,
        idempotencyKey,
        turnId: request.turnId ?? null,
        teamCredentialResourceId: attribution.resourceId,
        teamCredentialActorAccountId: attribution.actorAccountId,
        credentialDeliveryMode: attribution.deliveryMode,
        teamCredentialSourceCredentialId: attribution.sourceCredentialId,
        brokerMachineId: attribution.brokerMachineId,
        requestCount: 0,
        isCumulative: request.isCumulative,
        inputTokens: request.tokens.input,
        outputTokens: request.tokens.output,
        reasoningTokens: request.tokens.reasoning,
        cacheReadTokens: request.tokens.cacheRead,
        cacheWriteTokens: request.tokens.cacheWrite,
        totalTokens: request.tokens.total,
        reportedCostUsd: request.cost.reportedUsd,
        estimatedCostUsd: request.cost.estimatedUsd,
        invoiceCostUsd: request.cost.invoiceUsd ?? null,
        billingContext: request.cost.billingContext ?? null,
        costSource: request.cost.costSource ?? null,
        currency: request.cost.currency,
        costBreakdown: request.cost.breakdown ? JSON.stringify(request.cost.breakdown) : null,
        contextUsedTokens: request.context?.usedTokens ?? null,
        contextWindowTokens: request.context?.windowTokens ?? null,
        metadata: accountingMetadataForWrite(request, overlap, parsedSubject, parsedRuntimeAccounting),
    } satisfies Prisma.UsageEventUncheckedCreateInput;
}

function buildUsageEventIdempotencyKey(
    accountId: string,
    request: Readonly<{ sessionId?: string | null; subject?: UsageNativeAccountingSubject; source: string; externalKey?: string | null }>,
): string | null {
    if (!request.externalKey) {
        return null;
    }

    const rawKey = request.subject
        ? JSON.stringify([accountId, 'native', nativeSubjectKey(request.subject), request.source, request.externalKey])
        : JSON.stringify([accountId, request.sessionId, request.source, request.externalKey]);
    return hashUsageEventIdempotencyKey(rawKey);
}

function hashUsageEventIdempotencyKey(rawKey: string): string {
    const digest = createHash("sha256").update(rawKey).digest("hex");
    return `usage_event:v1:${digest}`;
}

function nativeSubjectKey(subject: UsageNativeAccountingSubject): string {
    return JSON.stringify([subject.machineId, subject.agent.pluginId, subject.agent.localId, subject.sourceRootKey, subject.nativeSessionKey]);
}

function readStoredNativeSubject(metadata: unknown): UsageNativeAccountingSubject | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
    const parsed = UsageNativeAccountingSubjectSchema.safeParse(Reflect.get(metadata, 'accountingSubject'));
    return parsed.success ? parsed.data : null;
}

type NormalizedUsageOverlap = Readonly<{ nativeSessionKey: string; inferenceId?: string }>;

function normalizeUsageOverlap(accountId: string, request: UsageEventIngestRequest,
    subject: UsageNativeAccountingSubject | null): NormalizedUsageOverlap | undefined {
    const runtime = request.subject ? null : readUsageAccountingMetadata(request.metadata);
    const evidence = request.accounting ?? runtime;
    const machineId = subject?.machineId ?? request.machineId;
    if (!evidence?.nativeSessionKey || !machineId || (!request.subject && runtime?.path !== 'runtime')) return undefined;
    const agentId = normalizeBundledAgentRoutingId(request.agentId);
    const agent = subject?.agent ?? (isBundledAgentId(agentId)
        ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId]
        : parseQualifiedPluginContributionKey(agentId));
    if (!agent) return undefined;
    return {
        nativeSessionKey: createHash('sha256').update(JSON.stringify([
            accountId, machineId, agent.pluginId, agent.localId, evidence.nativeSessionKey,
        ])).digest('hex'),
        ...(evidence.responseKey ? { inferenceId: evidence.responseKey } : {}),
    };
}

/**
 * How far the computer had read its source when it sent a record says nothing about the record itself. The
 * source's own fact, settled in the same batch, carries that, so a resend that differs only there changes nothing.
 * A running total is the exception: reading its source to the end tells what the total includes.
 */
function isSameNativeRecordMetadata(stored: unknown, incoming: unknown, isCumulative: boolean): boolean {
    const withoutReadingState = (metadata: unknown) => {
        const { usageAccounting, ...rest } = (metadata ?? {}) as Record<string, unknown>;
        const { status, historyComplete, asOfMs: _asOfMs, ...fixed } = (usageAccounting ?? {}) as Record<string, unknown>;
        const accounting = isCumulative ? { ...fixed, historyComplete } : fixed;
        return { ...rest, usageAccounting: status === 'partial' || status === 'available' ? accounting : { ...accounting, status } };
    };
    return isDeepStrictEqual(withoutReadingState(stored), withoutReadingState(incoming));
}

function accountingMetadataForWrite(
    request: UsageEventIngestRequest,
    overlap?: NormalizedUsageOverlap,
    subject: UsageNativeAccountingSubject | null = request.subject ?? readStoredNativeSubject(request.metadata),
    runtime: ReturnType<typeof readUsageAccountingMetadata> = readUsageAccountingMetadata(request.metadata),
): Record<string, unknown> | null {
    const metadata = { ...request.metadata };
    delete metadata.usageAttribution;
    delete metadata.replayObservationId;
    if (request.attribution) metadata.usageAttribution = request.attribution;
    const { nativeSessionKey: _declaredSession, responseKey: _declaredResponse, ...runtimeEvidence } = runtime ?? {};
    if (runtime?.nativeSessionKey || runtime?.responseKey) metadata.usageAccounting = { ...runtimeEvidence, ...overlap };
    if (!subject) return Object.keys(metadata).length ? metadata : null;
    const inferenceId = request.subject ? request.accounting?.inferenceKey : runtime?.inferenceId;
    const evidence = request.subject ? (request.accounting ? {
        status: request.accounting.status,
        ...(request.accounting.historyComplete !== undefined ? { historyComplete: request.accounting.historyComplete } : {}),
        ...(request.accounting.asOfMs !== undefined ? { asOfMs: request.accounting.asOfMs } : {}),
        ...(request.accounting.counterEpoch !== undefined ? { counterEpoch: request.accounting.counterEpoch } : {}),
        ...(request.accounting.inputIncludesCache !== undefined ? { inputIncludesCache: request.accounting.inputIncludesCache } : {}),
        ...(request.accounting.outputIncludesReasoning !== undefined ? { outputIncludesReasoning: request.accounting.outputIncludesReasoning } : {}),
        ...(request.accounting.longCacheWriteTokens !== undefined ? { longCacheWriteTokens: request.accounting.longCacheWriteTokens } : {}),
    } : undefined) : runtime ? runtimeEvidence : undefined;
    return {
        ...(request.subject ? {} : metadata),
        // Persist the agent identity as a plain JSON object so a stored replay compares by value.
        accountingSubject: { ...subject, agent: { ...subject.agent } },
        captureOrigin: request.subject ? 'native' : 'runtime',
        usageAccounting: {
            ...evidence,
            path: request.subject ? 'native' : 'runtime',
            status: evidence?.status ?? 'available',
            nativeSessionId: nativeSubjectKey(subject),
            ...(inferenceId !== undefined ? { inferenceId } : {}),
            ...overlap,
        },
    };
}

async function reconcileRuntimeUsageReplayInTx(tx: Tx, existing: UsageEvent, request: UsageEventIngestRequest,
    attribution: SessionUsageAttribution, replaySubject?: UsageNativeAccountingSubject, overlap?: NormalizedUsageOverlap): Promise<boolean> {
    const previousAccounting = readUsageAccountingMetadata(existing.metadata);
    const declaredAccounting = readUsageAccountingMetadata(request.metadata);
    const accounting = declaredAccounting && { ...declaredAccounting, ...overlap };
    const metadata = existing.metadata;
    if (replaySubject && previousAccounting?.path === 'runtime' && metadata && typeof metadata === 'object'
        && !Array.isArray(metadata) && !readStoredNativeSubject(metadata)) {
        // Enrich only identity evidence. The admitted measurements, attribution and source position are the original fact.
        const nextMetadata = {
            ...metadata,
            accountingSubject: replaySubject,
            captureOrigin: 'runtime',
            usageAccounting: {
                ...previousAccounting,
                status: accounting?.status ?? previousAccounting.status,
                nativeSessionId: nativeSubjectKey(replaySubject),
                ...(accounting?.inferenceId ? { inferenceId: accounting.inferenceId } : {}),
                ...overlap,
            },
        };
        const changed = await tx.usageEvent.updateMany({
            where: { id: existing.id, observedAt: existing.observedAt, metadata: { equals: metadata } },
            data: { metadata: nextMetadata },
        });
        if (changed.count === 0) throw new TransactionReplayRequiredError('usage-runtime-order-changed');
        await noteUsageWritten(tx, existing.accountId, [existing, { ...existing, metadata: nextMetadata }]);
        emitUsageEventAfterTransaction(tx, existing.accountId, request, overlap);
        return true;
    }
    const previous = previousAccounting?.path === 'runtime' ? previousAccounting.runtimeEventOrder : undefined;
    const order = accounting?.path === 'runtime' ? accounting.runtimeEventOrder : undefined;
    if (!previous || !order || previous.runtimeIncarnationId !== order.runtimeIncarnationId
        || order.sequence >= previous.sequence || request.observedAt > existing.observedAt.getTime()) return false;
    if ((['nativeSessionKey', 'inferenceId', 'counterEpoch', 'inputIncludesCache', 'outputIncludesReasoning', 'longCacheWriteTokens', 'lastRequest', 'forked'] as const)
        .some(key => !isDeepStrictEqual(previousAccounting?.[key], accounting?.[key]))
        || (!overlap && previousAccounting?.nativeSessionId !== accounting?.nativeSessionId)) return false;
    const next = toUsageEventCreateInput(existing.accountId, request, attribution, existing.idempotencyKey);
    if (Object.entries(next).some(([key, value]) => key !== 'observedAt' && key !== 'metadata'
        && !isDeepStrictEqual(Reflect.get(existing, key), value))) return false;
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || !('usageAccounting' in metadata)) return false;
    const rawAccounting = metadata.usageAccounting;
    if (!rawAccounting || typeof rawAccounting !== 'object' || Array.isArray(rawAccounting)) return false;
    // Replay keeps the original fact, including its attribution. Only the
    // earliest witnessed position and its real source instant can move back.
    const changed = await tx.usageEvent.updateMany({ where: {
        id: existing.id, observedAt: existing.observedAt, metadata: { equals: metadata },
    }, data: {
        observedAt: new Date(request.observedAt),
        metadata: { ...metadata, usageAccounting: { ...rawAccounting, runtimeEventOrder: order } },
    } });
    // ReadCommitted writers can race on the same duplicate. Reuse the owning
    // transaction's replay policy rather than replace a newer minimum order.
    if (changed.count === 0) throw new TransactionReplayRequiredError('usage-runtime-order-changed');
    await noteUsageWritten(tx, existing.accountId, [existing]);
    emitUsageEventAfterTransaction(tx, existing.accountId, request, overlap);
    return true;
}

/**
 * The subject Machine is the Account's own, or the Machine its Session is bound to
 * (a Can-use member's Session hosted on another person's Machine).
 */
async function ensureNativeSubjectOwnedInTx(tx: Tx, accountId: string, subject: UsageNativeAccountingSubject,
    sessionId: string | undefined, authority?: NativeUsageBatchAuthority): Promise<boolean> {
    const ownsMachine = authority ? authority.ownedMachines.has(subject.machineId)
        : Boolean(await tx.machine.findFirst({ where: { id: subject.machineId, accountId }, select: { id: true } }));
    if (ownsMachine) return true;
    if (sessionId === undefined) return false;
    if (authority) return authority.bindings.has(nativeUsageBindingKey(subject.machineId, sessionId));
    return Boolean(await tx.accessKey.findUnique({ where: { accountId_machineId_sessionId: {
        accountId, machineId: subject.machineId, sessionId } }, select: { sessionId: true } }));
}

async function hasNativeSessionLinkWitnessInTx(tx: Tx, accountId: string, subject: UsageNativeAccountingSubject,
    externalIdentityTag?: string, authority?: NativeUsageBatchAuthority): Promise<boolean> {
    if (!subject.linkedSessionId) return true;
    const session = authority ? authority.ownedSessions.get(subject.linkedSessionId)
        : await readOwnedUsageSessionInTx(tx, { accountId, sessionId: subject.linkedSessionId }, externalIdentityTag !== undefined);
    if (!session) return false;
    if (externalIdentityTag !== undefined && session.externalIdentityTag === externalIdentityTag) return true;
    if (getDbProviderFromEnv(process.env, 'postgres') === 'sqlite') {
        return (await readSqliteNativeLinkWitnessesInTx(tx, accountId,
            JSON.stringify([nativeLinkWitnessQueryCandidate('', subject)]))).length > 0;
    }
    const candidate = await tx.usageEvent.findFirst({
        where: {
            accountId,
            sessionId: subject.linkedSessionId,
            machineId: subject.machineId,
            AND: [
                { metadata: jsonPathEquals(['captureOrigin'], 'runtime') },
                { metadata: jsonPathEquals(['accountingSubject', 'kind'], 'native') },
                { metadata: jsonPathEquals(['accountingSubject', 'machineId'], subject.machineId) },
                { metadata: jsonPathEquals(['accountingSubject', 'agent', 'pluginId'], subject.agent.pluginId) },
                { metadata: jsonPathEquals(['accountingSubject', 'agent', 'localId'], subject.agent.localId) },
                { metadata: jsonPathEquals(['accountingSubject', 'sourceRootKey'], subject.sourceRootKey) },
                { metadata: jsonPathEquals(['accountingSubject', 'nativeSessionKey'], subject.nativeSessionKey) },
            ],
        },
        select: { id: true },
    });
    return candidate !== null;
}

export async function deleteNativeUsageHistory(accountId: string, request: UsageNativeHistoryDeleteRequest): Promise<Readonly<{ ok: true; deletedEventCount: number } | { ok: false; error: 'machine-not-found' }>> {
    return inUsageWriteLock(nativeUsageHistoryLockKey(accountId, request), () => inTx(async (tx) => {
        if (!(await tx.machine.findFirst({ where: { id: request.machineId, accountId }, select: { id: true } }))) return { ok: false, error: 'machine-not-found' };
        const { startMs, endMs } = request.dateRange ?? {};
        const where: Prisma.UsageEventWhereInput = {
            accountId, machineId: request.machineId,
            observedAt: {
                ...(startMs !== undefined ? { gte: new Date(startMs) } : {}),
                ...(endMs !== undefined ? { lte: new Date(endMs) } : {}),
            },
            AND: [
                { metadata: jsonPathEquals(['captureOrigin'], 'native') },
                { metadata: jsonPathEquals(['accountingSubject', 'sourceRootKey'], request.sourceRootKey) },
            ],
        };
        // The deletion repeats the whole condition, which binds nine values besides the ids.
        const pageSize = portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 9 });
        const resourceIds = new Set<string>();
        const sessionIds = new Set<string>();
        let earliestObservedAt: Date | undefined;
        let latestObservedAt: Date | undefined;
        let deletedEventCount = 0;
        let deletedRecordCount = 0;
        let afterId: string | undefined;
        do {
            const pageWhere: Prisma.UsageEventWhereInput = afterId === undefined ? where : { ...where, id: { gt: afterId } };
            const candidates = await tx.usageEvent.findMany({
                where: pageWhere,
                orderBy: { id: 'asc' },
                take: pageSize,
                select: { ...usageCountEventIdentitySelect, observedAt: true },
            });
            const deleted: UsageCountEventIdentity[] = [];
            for (const row of candidates) {
                const subject = readStoredNativeSubject(row.metadata);
                if (subject?.machineId !== request.machineId || subject.sourceRootKey !== request.sourceRootKey) continue;
                deleted.push(row);
                const sessionId = row.sessionId ?? subject.linkedSessionId;
                deletedRecordCount += usageRowRecordCount(row);
                if (sessionId) sessionIds.add(sessionId);
                if (row.teamCredentialResourceId) resourceIds.add(row.teamCredentialResourceId);
                if (earliestObservedAt === undefined || row.observedAt < earliestObservedAt) earliestObservedAt = row.observedAt;
                if (latestObservedAt === undefined || row.observedAt > latestObservedAt) latestObservedAt = row.observedAt;
            }
            if (deleted.length > 0) {
                const result = await tx.usageEvent.deleteMany({ where: { ...where, id: { in: deleted.map(row => row.id) } } });
                // A competing delete or a row that moved out of the dates invalidated this page. Replay the entire transaction
                // so the refresh scope contains only rows this attempt deleted.
                if (result.count !== deleted.length) throw new TransactionReplayRequiredError('usage-native-delete-overlap');
                await noteUsageWritten(tx, accountId, deleted);
                deletedEventCount += result.count;
            }
            // Advance past every candidate, including rows the stored subject excluded.
            afterId = candidates.length === pageSize ? candidates.at(-1)?.id : undefined;
        } while (afterId !== undefined);
        // A dated no-op leaves the root's history intact. Lifetime deletion can
        // still retire a source whose only retained evidence is its coverage fact.
        if (deletedEventCount === 0 && (startMs !== undefined || endMs !== undefined)) return { ok: true, deletedEventCount: 0 };
        const droppedCoverage = await dropNativeUsageSourceCoverage(tx, accountId, request.machineId, request.sourceRootKey,
            startMs !== undefined || endMs !== undefined);
        if (deletedEventCount === 0 && !droppedCoverage) return { ok: true, deletedEventCount: 0 };
        await refreshTeamCredentialUsageCountersInTx(tx, {
            resourceIds: [...resourceIds],
            sessionIds: [...sessionIds],
            changedObservedAts: earliestObservedAt && latestObservedAt ? [earliestObservedAt, latestObservedAt] : [],
        });
        if (!deletedEventCount && droppedCoverage) await recordUsageAccountingChange(tx, accountId);
        afterTx(tx, () => eventRouter.emitEphemeral({
            userId: accountId,
            payload: buildUsageEphemeral(null, 'native_history_deleted', { total: 0 }, { total: 0 }, undefined, { sessionId: null }, true),
            recipientFilter: { type: 'user-scoped-only' },
        }));
        return { ok: true, deletedEventCount: deletedRecordCount };
    }));
}

function readOwnedUsageSessionInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; sessionId: string }>,
    includeExternalIdentityTag = false,
) {
    return tx.session.findFirst({
        where: {
            id: params.sessionId,
            accountId: params.accountId,
        },
        select: { id: true, externalIdentityTag: includeExternalIdentityTag },
    });
}

async function ensureSessionOwnedByAccount(tx: Tx, params: Readonly<{ accountId: string; sessionId: string }>): Promise<boolean> {
    return Boolean(await readOwnedUsageSessionInTx(tx, params));
}

function buildLegacyDeltaRequest(
    params: Readonly<{
        key: string;
        sessionId: string | null;
        nextUsage: PrismaJson.UsageReportData;
        previousUsage: PrismaJson.UsageReportData | null;
        observedAtMs: number;
    }>,
): UsageEventIngestRequest | null {
    const nextTokens = normalizeLegacyUsageTokens(params.nextUsage.tokens);
    const previousTokens = normalizeLegacyUsageTokens(params.previousUsage?.tokens ?? {});

    const nextCost = normalizeLegacyUsageCost(params.nextUsage.cost);
    const previousCost = normalizeLegacyUsageCost(params.previousUsage?.cost ?? {});
    const treatAsReset = (nextTokens.total !== null && previousTokens.total !== null && nextTokens.total < previousTokens.total)
        || (nextCost.reportedUsd !== null && previousCost.reportedUsd !== null && nextCost.reportedUsd < previousCost.reportedUsd);
    const deltaTokens = treatAsReset ? nextTokens : subtractUsageTokens(nextTokens, previousTokens);
    const deltaCost = treatAsReset ? nextCost : subtractUsageCost(nextCost, previousCost);

    if (!usageHasAnyValue(deltaTokens, deltaCost)) {
        return null;
    }

    return {
        sessionId: params.sessionId ?? '',
        observedAt: params.observedAtMs,
        agentId: legacyUsageReportAgentId,
        backendMode: null,
        modelId: null,
        projectKey: null,
        workspaceId: null,
        machineId: null,
        source: 'legacy_usage_report',
        scope: 'turn_delta',
        externalKey: params.sessionId ? `${params.key}:${params.observedAtMs}` : null,
        turnId: null,
        isCumulative: false,
        tokens: deltaTokens,
        cost: deltaCost,
        context: undefined,
        metadata: {
            legacyKey: params.key,
            usageAccounting: { path: 'legacy', status: 'unknown', historyComplete: false, asOfMs: params.observedAtMs },
        },
    };
}

function knownUsageMeasurements(values: Readonly<Record<string, number | null | undefined>>): Record<string, number> {
    return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
}

function toLegacyUsageEphemeralTokens(tokens: UsageObservationTokens): Record<string, number> {
    return knownUsageMeasurements(tokens);
}

function toLegacyUsageEphemeralCost(cost: UsageObservationCost): Record<string, number> {
    return knownUsageMeasurements({ total: cost.reportedUsd, reportedUsd: cost.reportedUsd,
        estimatedUsd: cost.estimatedUsd, invoiceUsd: cost.invoiceUsd });
}

// Keep the numeric event and provider wake for clients that consume them.
function emitUsageEventAfterTransaction(
    tx: Tx,
    accountId: string,
    request: UsageEventIngestRequest,
    overlap?: NormalizedUsageOverlap,
): void {
    afterTx(tx, () => {
        eventRouter.emitEphemeral({
            userId: accountId,
            payload: buildUsageEphemeral(
                request.sessionId ?? request.subject?.linkedSessionId ?? null,
                `${request.agentId}:${request.modelId ?? 'unknown'}`,
                toLegacyUsageEphemeralTokens(request.tokens),
                toLegacyUsageEphemeralCost(request.cost),
                request.attribution?.source.kind === 'provider' ? {
                    providerConnectionId: request.attribution.source.providerConnectionId,
                    ...(request.machineId ? { machineId: request.machineId } : {}),
                } : undefined,
                // Native subjects and admitted opaque streams can change
                // the fold for an unlinked capture as well as this Session.
                request.sessionId && !overlap && !request.subject && request.metadata?.accountingSubject === undefined
                    ? { sessionId: request.sessionId, observedFromMs: request.observedAt }
                    : { sessionId: null },
                true,
            ),
            recipientFilter: { type: 'user-scoped-only' },
        });
    });
}

/** A Session observation attributed to a Team credential resource is also that resource's usage. */
async function publishAttributedUsageChangedInTx(
    tx: Tx,
    attribution: Readonly<{ resourceId: string | null; actorAccountId: string | null }>,
): Promise<void> {
    if (!attribution.resourceId || !attribution.actorAccountId) return;
    await publishTeamCredentialUsageChangedInTx(tx, {
        resourceId: attribution.resourceId,
        actorAccountId: attribution.actorAccountId,
    });
}

type NativeUsageEvent = UsageEventIngestRequest & { subject: UsageNativeAccountingSubject };

type NativeUsageBatchAuthority = {
    ownedMachines: ReadonlySet<string>;
    ownedSessions: ReadonlyMap<string, { id: string; externalIdentityTag: string | null }>;
    bindings: ReadonlySet<string>;
};

type NativeUsageLinkCandidate = Readonly<{ subject: UsageNativeAccountingSubject; externalIdentityTag?: string }>;

function nativeUsageLinkCandidate(request: UsageEventIngestRequest): NativeUsageLinkCandidate | undefined {
    const { subject, nativeSessionLink } = request;
    if (subject?.linkedSessionId) return { subject };
    if (subject && nativeSessionLink?.externalIdentityTag) {
        return { subject: { ...subject, linkedSessionId: nativeSessionLink.sessionId }, externalIdentityTag: nativeSessionLink.externalIdentityTag };
    }
}

function nativeUsageLinkKey({ subject, externalIdentityTag }: NativeUsageLinkCandidate): string {
    return JSON.stringify([subject.linkedSessionId, subject.machineId, subject.agent.pluginId, subject.agent.localId,
        subject.sourceRootKey, subject.nativeSessionKey, externalIdentityTag]);
}

function nativeLinkWitnessQueryCandidate(key: string, subject: UsageNativeAccountingSubject) {
    return { k: key, sid: subject.linkedSessionId, mid: subject.machineId, pid: subject.agent.pluginId,
        lid: subject.agent.localId, root: subject.sourceRootKey, nsk: subject.nativeSessionKey };
}

function readSqliteNativeLinkWitnessesInTx(tx: Tx, accountId: string, payload: string) {
    // All witnesses have object metadata. Match the retained subject index's predicate so SQLite
    // can find the matching native key and root before reading any candidate's remaining fields.
    return tx.$queryRaw<{ key: string }[]>(prismaRuntime.sql`
        SELECT DISTINCT json_extract(c.value, '$.k') AS "key"
        FROM json_each(${payload}) AS c
        WHERE EXISTS (
            SELECT 1 FROM "UsageEvent" e
            WHERE e."accountId" = ${accountId}
              AND e."sessionId" = json_extract(c.value, '$.sid')
              AND e."machineId" = json_extract(c.value, '$.mid')
              AND CASE WHEN json_valid(e."metadata") THEN json_type(e."metadata") END = 'object'
              AND json_extract(e."metadata", '$.captureOrigin') = 'runtime'
              AND json_extract(e."metadata", '$.accountingSubject.kind') = 'native'
              AND json_extract(e."metadata", '$.accountingSubject.machineId') = json_extract(c.value, '$.mid')
              AND json_extract(e."metadata", '$.accountingSubject.agent.pluginId') = json_extract(c.value, '$.pid')
              AND json_extract(e."metadata", '$.accountingSubject.agent.localId') = json_extract(c.value, '$.lid')
              AND json_extract(e."metadata", '$.accountingSubject.sourceRootKey') = json_extract(c.value, '$.root')
              AND json_extract(e."metadata", '$.accountingSubject.nativeSessionKey') = json_extract(c.value, '$.nsk')
        )
    `);
}

async function readNativeUsageBatchLinkWitnesses(tx: Tx, accountId: string, events: readonly NativeUsageEvent[],
    authority: NativeUsageBatchAuthority, provider: ReturnType<typeof getDbProviderFromEnv>): Promise<ReadonlyMap<string, boolean>> {
    const witnesses = new Map<string, boolean>();
    const pending: Array<{ key: string; candidate: NativeUsageLinkCandidate }> = [];
    for (const event of events) {
        const candidate = nativeUsageLinkCandidate(event);
        if (!candidate) continue;
        const key = nativeUsageLinkKey(candidate);
        if (witnesses.has(key)) continue;
        const linkedSessionId = candidate.subject.linkedSessionId;
        if (!linkedSessionId) {
            witnesses.set(key, true);
            continue;
        }
        const session = authority.ownedSessions.get(linkedSessionId);
        if (!session) {
            witnesses.set(key, false);
            continue;
        }
        if (candidate.externalIdentityTag !== undefined && session.externalIdentityTag === candidate.externalIdentityTag) {
            witnesses.set(key, true);
            continue;
        }
        witnesses.set(key, false);
        pending.push({ key, candidate });
    }
    if (pending.length === 0) return witnesses;
    const payload = JSON.stringify(pending.map(({ key, candidate: { subject } }) => nativeLinkWitnessQueryCandidate(key, subject)));
    if (provider === 'postgres' || provider === 'pglite') {
        const matched = await tx.$queryRaw<{ key: string }[]>(prismaRuntime.sql`
            SELECT DISTINCT c.k AS key
            FROM jsonb_to_recordset(${payload}::jsonb)
                AS c(k text, sid text, mid text, pid text, lid text, root text, nsk text)
            WHERE EXISTS (
                SELECT 1 FROM "UsageEvent" e
                WHERE e."accountId" = ${accountId}
                  AND e."sessionId" = c.sid
                  AND e."machineId" = c.mid
                  AND e."metadata" ->> 'captureOrigin' = 'runtime'
                  AND e."metadata" -> 'accountingSubject' ->> 'kind' = 'native'
                  AND e."metadata" -> 'accountingSubject' ->> 'machineId' = c.mid
                  AND e."metadata" -> 'accountingSubject' -> 'agent' ->> 'pluginId' = c.pid
                  AND e."metadata" -> 'accountingSubject' -> 'agent' ->> 'localId' = c.lid
                  AND e."metadata" -> 'accountingSubject' ->> 'sourceRootKey' = c.root
                  AND e."metadata" -> 'accountingSubject' ->> 'nativeSessionKey' = c.nsk
            )
        `);
        for (const row of matched) witnesses.set(row.key, true);
        return witnesses;
    }
    if (provider === 'sqlite') {
        for (const row of await readSqliteNativeLinkWitnessesInTx(tx, accountId, payload)) witnesses.set(row.key, true);
        return witnesses;
    }
    if (provider === 'mysql') {
        const matched = await tx.$queryRaw<{ key: string }[]>(prismaRuntime.sql`
            SELECT DISTINCT c.k AS \`key\`
            FROM JSON_TABLE(${payload}, '$[*]' COLUMNS (
                k VARCHAR(1024) PATH '$.k',
                sid VARCHAR(191) PATH '$.sid',
                mid VARCHAR(191) PATH '$.mid',
                pid VARCHAR(191) PATH '$.pid',
                lid VARCHAR(191) PATH '$.lid',
                root VARCHAR(512) PATH '$.root',
                nsk VARCHAR(512) PATH '$.nsk'
            )) AS c
            WHERE EXISTS (
                SELECT 1 FROM \`UsageEvent\` e
                WHERE e.\`accountId\` = ${accountId}
                  AND e.\`sessionId\` = c.sid
                  AND e.\`machineId\` = c.mid
                  AND JSON_UNQUOTE(JSON_EXTRACT(e.\`metadata\`, '$.captureOrigin')) = 'runtime'
                  AND JSON_UNQUOTE(JSON_EXTRACT(e.\`metadata\`, '$.accountingSubject.kind')) = 'native'
                  AND JSON_UNQUOTE(JSON_EXTRACT(e.\`metadata\`, '$.accountingSubject.machineId')) = c.mid
                  AND JSON_UNQUOTE(JSON_EXTRACT(e.\`metadata\`, '$.accountingSubject.agent.pluginId')) = c.pid
                  AND JSON_UNQUOTE(JSON_EXTRACT(e.\`metadata\`, '$.accountingSubject.agent.localId')) = c.lid
                  AND JSON_UNQUOTE(JSON_EXTRACT(e.\`metadata\`, '$.accountingSubject.sourceRootKey')) = c.root
                  AND JSON_UNQUOTE(JSON_EXTRACT(e.\`metadata\`, '$.accountingSubject.nativeSessionKey')) = c.nsk
            )
        `);
        for (const row of matched) witnesses.set(row.key, true);
        return witnesses;
    }
    for (const { key, candidate } of pending) {
        witnesses.set(key, await hasNativeSessionLinkWitnessInTx(tx, accountId,
            candidate.subject, candidate.externalIdentityTag, authority));
    }
    return witnesses;
}

type NativeUsageBatchDeferredCounters = {
    resourceIds: Set<string>;
    sessionIds: Set<string>;
    observedAts: Date[];
};

type NativeUsageBatchRow = {
    authority: NativeUsageBatchAuthority;
    witnesses: ReadonlyMap<string, boolean>;
    idempotencyKey: string;
    existing: UsageEvent | null;
    deferredCounters: NativeUsageBatchDeferredCounters;
    write?: <T>(operation: (tx: Tx) => Promise<T>) => Promise<T>;
    settled?: UsageEvent;
    changed?: UsageEventIngestRequest;
    countRows?: UsageCountEventIdentity[];
};

type NativeUsageBatchResult = {
    acknowledgedCount: number;
    /** The row that holds the only event of the batch. */
    event?: Readonly<{ id: string; createdAt: Date }>;
    refusal?: UsageEventIngestRefusalCode;
    writeError?: { cause: unknown };
    newLinkedUsage?: readonly NewLinkedUsageObservation[];
};

function recordNativeBatchWake(
    wakes: Map<string, UsageEventIngestRequest>,
    request: UsageEventIngestRequest,
): void {
    const key = request.attribution?.source.kind === 'provider'
        ? `provider:${request.attribution.source.providerConnectionId}:${request.machineId ?? ''}`
        : 'native';
    if (!wakes.has(key)) wakes.set(key, request);
}

/** Resolve one pure-insert native batch row against already-loaded authority and witnesses. */
function prepareBulkNativeInsertRow(
    accountId: string,
    incoming: NativeUsageEvent,
    idempotencyKey: string,
    authority: NativeUsageBatchAuthority,
    witnesses: ReadonlyMap<string, boolean>,
): { data: Prisma.UsageEventUncheckedCreateInput; request: NativeUsageEvent; linkedSessionId?: string } | null {
    const { nativeSessionLink: _nativeSessionLink, ...event } = incoming;
    let request: NativeUsageEvent = event;
    let subject = request.subject;
    if (!areSameAgentRoutingIdentity(request.agentId, buildQualifiedPluginContributionKey(subject.agent))) return null;
    if (request.machineId && request.machineId !== subject.machineId) return null;
    const ownsMachine = authority.ownedMachines.has(subject.machineId);
    if (!ownsMachine) {
        const linked = subject.linkedSessionId;
        if (linked === undefined || !authority.bindings.has(nativeUsageBindingKey(subject.machineId, linked))) return null;
    }
    const link = nativeUsageLinkCandidate(incoming);
    if (link) {
        const proved = witnesses.get(nativeUsageLinkKey(link)) === true;
        if (!proved && request.subject.linkedSessionId) return null;
        if (proved) {
            subject = link.subject;
            request = { ...request, subject };
        }
    }
    const overlap = normalizeUsageOverlap(accountId, request, subject);
    const data = toUsageEventCreateInput(accountId, request, emptySessionUsageAttribution(), idempotencyKey, overlap, subject, null);
    return { data, request, linkedSessionId: subject.linkedSessionId };
}

class UsageEventStorageRejectedError extends Error {}

/** Classify a rejected UsageEvent mutation while still inside its rollback scope. */
function rethrowUsageEventMutationError(error: unknown): never {
    const code = readPrismaDriverErrorCause(error)?.code;
    if (isPrismaErrorCode(error, 'P2000') || isPrismaErrorCode(error, 'P2020')
        // CHECK constraints on PostgreSQL, MySQL/MariaDB and SQLite, plus SQLite's trigger abort.
        || code === '23514' || code === '3819' || code === '4025' || code === '275' || code === '1811') {
        throw new UsageEventStorageRejectedError('UsageEvent mutation rejected', { cause: error });
    }
    throw error;
}

/** Project the verified Workflow observation into the existing Usage write and replay owner. */
export async function recordWorkflowPaidWorkUsageInTx(tx: Tx, input: Readonly<{
    accountId: string;
    workflowRunId: string;
    sessionId: string | null;
    machineId: string;
    observation: WorkflowPaidWorkObservationV1;
}>): Promise<RecordUsageEventResult> {
    return await recordUsageEventInTx(tx, input.accountId, {
        ...(input.sessionId === null ? {} : { sessionId: input.sessionId }),
        machineId: input.machineId,
        source: PAID_AUTOMATIC_WORK_USAGE_SOURCE,
        agentId: "database",
        scope: "turn_delta",
        externalKey: input.observation.id,
        observedAt: input.observation.observedAt,
        isCumulative: false,
        tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
        cost: { reportedUsd: input.observation.reportedCostUsd, estimatedUsd: null, currency: "USD" },
    }, undefined, input.workflowRunId);
}

export async function recordUsageEvent(accountId: string, incoming: UsageEventIngestRequest,
    isReaderClosed = () => false): Promise<RecordUsageEventResult> {
    if (incoming.source === PAID_AUTOMATIC_WORK_USAGE_SOURCE) return { ok: false, error: 'invalid-params' };
    if (incoming.subject && incoming.externalKey && !incoming.sessionId) {
        const { event, refusal, writeError, newLinkedUsage } = await recordNativeUsageEventBatch(accountId,
            [{ ...incoming, subject: incoming.subject }], isReaderClosed, 1);
        if (writeError) throw writeError.cause;
        return event ? { ok: true, event, ...(newLinkedUsage && { newLinkedUsage }) }
            : { ok: false, error: refusal ?? 'event-storage-rejected' };
    }
    try {
        return await inTx(tx => recordUsageEventInTx(tx, accountId, incoming));
    } catch (error) {
        if (error instanceof UsageEventStorageRejectedError) return { ok: false, error: 'event-storage-rejected' };
        throw error;
    }
}

/**
 * Rows in one INSERT. The database client builds each statement in one go on the
 * main thread, measured at about 1.3 ms a row: a full upload of 2,048 rows held the
 * Home for 2.8 s, while 64 rows hold it for less than 0.1 s.
 */
const NATIVE_USAGE_INSERT_ROWS = 64;

/** A Runner can report a reply only when its turn ends. */
const RUNNER_REPORT_MARGIN_MS = 60 * 60_000;

type PreparedNativeUsageRow = NonNullable<ReturnType<typeof prepareBulkNativeInsertRow>>;

/** Read the sums a batch can touch: each record's own quarter and its neighbours. */
async function readNativeUsageSums(reader: ReturnType<typeof nativeUsageBatchReader>, records: readonly NativeUsageSumRecord[]): Promise<NativeUsageSums> {
    const keysBySource = new Map<string, Set<string>>();
    for (const { data, quarterKeys } of records) {
        const keys = keysBySource.get(data.source) ?? new Set();
        for (const key of quarterKeys) keys.add(key);
        keysBySource.set(data.source, keys);
    }
    const sums: NativeUsageSums = new Map();
    for (const [source, keys] of keysBySource) {
        for (const chunk of portableQueryChunks({ values: [...keys], bindingsPerValue: 1, fixedBindings: 2 })) {
            for (const row of await reader.readSums(source, chunk)) {
                const sum = fromStoredNativeUsageSum(row);
                if (sum) sums.set(row.externalKey!, [...sums.get(row.externalKey!) ?? [], sum]);
            }
        }
    }
    return sums;
}

/** Write the changed sums and return them as they are stored now. */
async function writeNativeUsageSumsInTx(tx: Tx, sums: NativeUsageSums, countRows: UsageCountEventIdentity[]): Promise<NativeUsageSums> {
    const created: Prisma.UsageEventUncheckedCreateInput[] = [];
    const settled: NativeUsageSums = new Map();
    for (const [quarterKey, rows] of sums) {
        const kept: NativeUsageSum[] = [];
        for (const sum of rows) {
            if (!sum.changed) { kept.push(sum); continue; }
            const { changed: _changed, stored, ...unchanged } = sum;
            const row = toNativeUsageSumRow(sum);
            if (stored) {
                countRows.push({ ...row, metadata: stored.metadata });
                const where = { id: stored.id, observedAt: stored.observedAt, metadata: { equals: stored.metadata as Prisma.InputJsonValue } };
                const { id: _id, createdAt: _createdAt, ...data } = row;
                const { count } = sum.sum.records === 0 ? await tx.usageEvent.deleteMany({ where })
                    : await tx.usageEvent.updateMany({ where, data });
                if (count !== 1) throw new TransactionReplayRequiredError('usage-native-order-changed');
            } else if (sum.sum.records > 0) created.push(row);
            if (sum.sum.records > 0) {
                countRows.push(row);
                kept.push({ ...unchanged, stored: row });
            }
        }
        settled.set(quarterKey, kept);
    }
    for (let start = 0; start < created.length; start += NATIVE_USAGE_INSERT_ROWS) {
        await tx.usageEvent.createMany({ data: created.slice(start, start + NATIVE_USAGE_INSERT_ROWS) });
    }
    return settled;
}

/** Read the batch's authority and replay rows in the same transaction that settles its prefix. */
export async function recordNativeUsageEventBatch(accountId: string, events: readonly NativeUsageEvent[],
    isReaderClosed: () => boolean, submittedCount: number, sourceCoverage?: UsageNativeSourceCoverage): Promise<NativeUsageBatchResult> {
    if ((!events.length && !sourceCoverage) || isReaderClosed()) return { acknowledgedCount: 0 };
    const keyed = events.map(event => ({ event, key: buildUsageEventIdempotencyKey(accountId, event)! }));
    const keyCounts = new Map<string, number>();
    for (const { key } of keyed) keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    const duplicatedInBatch = new Set<string>();
    for (const [key, count] of keyCounts) if (count > 1) duplicatedInBatch.add(key);
    const keys = [...keyCounts.keys()];

    const settle = () => inTx<NativeUsageBatchResult>(async tx => {
        const provider = getDbProviderFromEnv(process.env, 'postgres');
        const reader = nativeUsageBatchReader(tx, provider, accountId);
        const authority = await readNativeUsageBatchAuthority(reader, events, sourceCoverage);
        if (sourceCoverage && !authority.ownedMachines.has(sourceCoverage.machineId)) {
            return { acknowledgedCount: 0, refusal: 'machine-not-found' };
        }
        // Link witnesses come from runtime producers. Native events cannot add
        // a witness while this admitted batch settles its observed prefix.
        const witnesses = await readNativeUsageBatchLinkWitnesses(tx, accountId, events, authority, provider);
        const existing = new Map<string, UsageEvent>();
        for (const inKeys of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 2 })) {
            const rows = await reader.readReplays(inKeys);
            for (const row of rows) if (row.idempotencyKey !== null) existing.set(row.idempotencyKey, row);
        }

        let acknowledgedCount = 0;
        const deferredCounters: NativeUsageBatchDeferredCounters = {
            resourceIds: new Set(), sessionIds: new Set(), observedAts: [],
        };
        const coalescedWakes = new Map<string, UsageEventIngestRequest>();
        const countRows: UsageCountEventIdentity[] = [];
        const legacySources = new Map<string, UsageNativeAccountingSubject>();
        let newLinkedUsage: Map<string, NewLinkedUsageObservation> | undefined;
        const rememberChange = (request: UsageEventIngestRequest, inserted: boolean) => {
            recordNativeBatchWake(coalescedWakes, request);
            const sessionId = request.sessionId ?? request.subject?.linkedSessionId;
            if (inserted && sessionId) {
                const previous = newLinkedUsage?.get(sessionId);
                if (!previous || request.observedAt > previous.observedAt) {
                    (newLinkedUsage ??= new Map()).set(sessionId, {
                        sessionId, observedAt: request.observedAt, turnId: request.turnId,
                    });
                }
            }
            if (!sourceCoverage && request.subject) {
                legacySources.set(nativeUsageCoverageKey(accountId, request.subject), request.subject);
            }
        };
        let outcome: NativeUsageBatchResult = { acknowledgedCount: 0 };
        let bulkFallbackUntil = 0;
        let sumFallbackUntil = 0;
        let settledEvent: NativeUsageBatchResult['event'];

        const prepared = keyed.map(({ event, key }) => event.sessionId || existing.has(key) ? null
            : prepareBulkNativeInsertRow(accountId, event, key, authority, witnesses));
        const sumRecords = prepared.map(row => row && toNativeUsageSumRecord(row.data));
        let sums = await readNativeUsageSums(reader, sumRecords.filter(record => record !== null));
        // A linked conversation stays single, and so does one that its own Runner reported to this Home at the same time.
        // Only a reply that a sum already lists goes back into it.
        const summed = new Set(sumRecords.filter(record => record && isReplyInNativeUsageSums(sums, record)));
        const summable = sumRecords.map((record, index) => record && (summed.has(record) || !nativeUsageLinkCandidate(keyed[index]!.event))
            && !isInNativeUsageSums(sums, record) ? record : null);
        let fromMs = Infinity;
        let toMs = -Infinity;
        const threads = new Set<string>();
        for (const record of summable) {
            if (!record) continue;
            threads.add(record.thread);
            fromMs = Math.min(fromMs, record.atMs);
            toMs = Math.max(toMs, record.atMs);
        }
        // Every batch of a quarter looks back equally far, or a later one could sum again after a total that stayed single.
        const runnerThreads = await readRunnerUsageThreads(tx, accountId, threads,
            Math.floor(fromMs / USAGE_SUM_QUARTER_MS) * USAGE_SUM_QUARTER_MS - RUNNER_REPORT_MARGIN_MS, toMs + RUNNER_REPORT_MARGIN_MS);
        const joinsSum = (index: number) => {
            const record = index < sumFallbackUntil ? null : summable[index];
            return record && (summed.has(record) || !runnerThreads.has(record.thread)) ? record : null;
        };
        /** Settle many rows in one savepoint. False means an SQL error: the caller then settles them one by one. */
        const settleTogether = async (write: (writeTx: Tx) => Promise<void>): Promise<boolean> => {
            try {
                await tx.$transaction(write);
                return true;
            } catch (cause) {
                if (isPrismaUniqueConstraintError(cause)) {
                    throw new TransactionReplayRequiredError('usage-native-order-changed');
                }
                if (cause instanceof TransactionReplayRequiredError
                    || isRetryableTransactionError({ provider, err: cause })) throw cause;
                return false;
            }
        };

        for (let index = 0; index < keyed.length;) {
            if (isReaderClosed()) break;
            const known = sumRecords[index];
            if (known && isInNativeUsageSums(sums, known)) {
                settledEvent = nativeUsageSumRowFor(sums, known);
                acknowledgedCount++;
                index++;
                continue;
            }
            if (joinsSum(index)) {
                const draft: NativeUsageSums = new Map(sums);
                let cursor = index;
                for (let record = joinsSum(cursor); record; record = joinsSum(++cursor)) {
                    if (isInNativeUsageSums(draft, record)) continue;
                    addToNativeUsageSums(draft, record);
                }
                const changedRows: UsageCountEventIdentity[] = [];
                if (await settleTogether(async writeTx => { sums = await writeNativeUsageSumsInTx(writeTx, draft, changedRows); })) {
                    for (const row of changedRows) countRows.push(row);
                    for (const row of prepared.slice(index, cursor)) rememberChange(row!.request, false);
                    settledEvent = nativeUsageSumRowFor(sums, sumRecords[cursor - 1]!);
                    acknowledgedCount += cursor - index;
                    index = cursor;
                    continue;
                }
                sumFallbackUntil = cursor;
            }
            // Contiguous brand-new HTTP native rows share one savepoint and a few
            // bulk INSERTs, falling back to per-row savepoints only on SQL error.
            if (index >= bulkFallbackUntil && keyed.length > 1) {
                const bulkRows: PreparedNativeUsageRow[] = [];
                let cursor = index;
                while (cursor < keyed.length) {
                    const { key } = keyed[cursor]!;
                    const row = prepared[cursor];
                    const record = sumRecords[cursor];
                    if (!row || existing.has(key) || duplicatedInBatch.has(key) || joinsSum(cursor)
                        || record && isInNativeUsageSums(sums, record)) break;
                    bulkRows.push(row);
                    cursor++;
                }
                if (bulkRows.length > 0) {
                    if (await settleTogether(async writeTx => {
                        for (let start = 0; start < bulkRows.length; start += NATIVE_USAGE_INSERT_ROWS) {
                            await writeTx.usageEvent.createMany({
                                data: bulkRows.slice(start, start + NATIVE_USAGE_INSERT_ROWS).map(row => row.data),
                            });
                        }
                    })) {
                        for (const row of bulkRows) {
                            if (row.linkedSessionId) {
                                deferredCounters.sessionIds.add(row.linkedSessionId);
                                deferredCounters.observedAts.push(new Date(row.request.observedAt));
                            }
                            countRows.push({ ...row.data, id: row.data.idempotencyKey! });
                            rememberChange(row.request, true);
                        }
                        acknowledgedCount += bulkRows.length;
                        index = cursor;
                        continue;
                    }
                    // Bulk savepoint rolled back; replay this slice row-by-row to commit its exact prefix.
                    bulkFallbackUntil = cursor;
                }
            }

            const { event, key } = keyed[index]!;
            const batch: NativeUsageBatchRow = {
                authority, witnesses, idempotencyKey: key, existing: existing.get(key) ?? null, deferredCounters,
            };
            let result: RecordUsageEventResult;
            try {
                const record = (rowTx: Tx) => recordUsageEventInTx(rowTx, accountId, event, batch);
                if (event.sessionId) {
                    // Internal direct calls may still read Session/Turn attribution
                    // inside the per-row scope that preserves the settled prefix.
                    result = await tx.$transaction(record);
                } else {
                    // Native HTTP rows use the batch's authority and replay reads. Open a
                    // savepoint only once a mutation is due, so SQL failure preserves the prefix.
                    batch.write = write => tx.$transaction(write);
                    result = await record(tx);
                }
            } catch (cause) {
                if (cause instanceof TransactionReplayRequiredError
                    || isRetryableTransactionError({ provider, err: cause })) throw cause;
                outcome = cause instanceof UsageEventStorageRejectedError
                    ? { acknowledgedCount, refusal: 'event-storage-rejected' }
                    : { acknowledgedCount, writeError: { cause } };
                break;
            }
            if (!result.ok) {
                outcome = { acknowledgedCount, refusal: result.error };
                break;
            }
            settledEvent = result.event;
            if (batch.settled) existing.set(key, batch.settled);
            if (batch.changed) rememberChange(batch.changed, batch.existing === null);
            if (batch.countRows) for (const row of batch.countRows) countRows.push(row);
            acknowledgedCount++;
            index++;
        }

        if (deferredCounters.resourceIds.size > 0 || deferredCounters.sessionIds.size > 0) {
            await refreshTeamCredentialUsageCountersInTx(tx, {
                resourceIds: [...deferredCounters.resourceIds],
                sessionIds: [...deferredCounters.sessionIds],
                changedObservedAts: deferredCounters.observedAts,
            });
        }
        // Only a fully accepted terminal batch can settle the source.
        const coverageChanged = sourceCoverage ? await saveNativeUsageSourceCoverage(tx, accountId,
            sourceCoverage.status === 'complete' && acknowledgedCount !== submittedCount
                ? { ...sourceCoverage, status: 'partial' } : sourceCoverage) : false;
        if (!sourceCoverage) await invalidateNativeUsageSourceCoverage(tx, accountId, legacySources.values());
        const countWillPublish = await noteUsageWritten(tx, accountId, countRows);
        if (coalescedWakes.size > 0 || coverageChanged) {
            if (coverageChanged && !countWillPublish) await recordUsageAccountingChange(tx, accountId);
            if (coverageChanged && !coalescedWakes.size) {
                afterTx(tx, () => eventRouter.emitEphemeral({
                    userId: accountId,
                    payload: buildUsageEphemeral(null, 'native_coverage', { total: 0 }, { total: 0 }, undefined, { sessionId: null }, true),
                    recipientFilter: { type: 'user-scoped-only' },
                }));
            }
            for (const wakeRequest of coalescedWakes.values()) {
                emitUsageEventAfterTransaction(tx, accountId, wakeRequest);
            }
        }
        const linked = newLinkedUsage && { newLinkedUsage: [...newLinkedUsage.values()] };
        return outcome.refusal || outcome.writeError ? { ...outcome, ...linked }
            : { acknowledgedCount, ...linked,
                ...(keyed.length === 1 && settledEvent ? { event: { id: settledEvent.id, createdAt: settledEvent.createdAt } } : {}) };
    });

    const lockKeys = sourceCoverage ? [nativeUsageHistoryLockKey(accountId, sourceCoverage)]
        : [...new Set(events.map(({ subject }) => nativeUsageHistoryLockKey(accountId, subject)))].sort();
    return inNativeUsageHistoryLocks(lockKeys, () => isReaderClosed() ? { acknowledgedCount: 0 } : settle());
}

async function readNativeUsageBatchAuthority(
    reader: ReturnType<typeof nativeUsageBatchReader>, events: readonly NativeUsageEvent[], sourceCoverage?: UsageNativeSourceCoverage,
): Promise<NativeUsageBatchAuthority> {
    const sessionIds = new Set<string>();
    for (const { sessionId, subject, nativeSessionLink } of events) {
        const linkedSessionId = sessionId ?? subject.linkedSessionId;
        if (linkedSessionId) sessionIds.add(linkedSessionId);
        if (nativeSessionLink?.externalIdentityTag) sessionIds.add(nativeSessionLink.sessionId);
    }
    // Session teardown locks the Session before touching its Runner or bindings.
    const ownedSessions = new Map<string, { id: string; externalIdentityTag: string | null }>();
    for (const ids of portableQueryChunks({ values: [...sessionIds], bindingsPerValue: 1, fixedBindings: 3 })) {
        for (const row of await reader.readSessions(ids)) ownedSessions.set(row.id, row);
    }

    const machines = sourceCoverage ? [sourceCoverage.machineId] : [...new Set(events.map(event => event.subject.machineId))];
    const ownedMachines = new Set<string>();
    for (const ids of portableQueryChunks({ values: machines, bindingsPerValue: 1, fixedBindings: 3 })) {
        for (const { id } of await reader.readMachines(ids)) ownedMachines.add(id);
    }

    const candidates = new Map<string, { machineId: string; sessionId: string }>();
    for (const { sessionId, subject } of events) {
        const linkedSessionId = sessionId ?? subject.linkedSessionId;
        if (linkedSessionId && !ownedMachines.has(subject.machineId)) {
            candidates.set(nativeUsageBindingKey(subject.machineId, linkedSessionId),
                { machineId: subject.machineId, sessionId: linkedSessionId });
        }
    }
    const bindings = new Set<string>();
    for (const chunk of portableQueryChunks({ values: [...candidates.values()], bindingsPerValue: 2, fixedBindings: 3 })) {
        for (const row of await reader.readBindings(chunk)) bindings.add(nativeUsageBindingKey(row.machineId, row.sessionId));
    }
    return { ownedMachines, ownedSessions, bindings };
}

function nativeUsageBindingKey(machineId: string, sessionId: string): string {
    return JSON.stringify([machineId, sessionId]);
}

async function recordUsageEventInTx(tx: Tx, accountId: string, incoming: UsageEventIngestRequest,
    batch?: NativeUsageBatchRow, admittedWorkflowRunId?: string): Promise<RecordUsageEventResult> {
    const { nativeSessionLink: _nativeSessionLink, ...event } = incoming;
    let request = event;
    if (request.sessionId && !(batch ? batch.authority.ownedSessions.has(request.sessionId)
        : await ensureSessionOwnedByAccount(tx, { accountId, sessionId: request.sessionId }))) {
        return { ok: false, error: 'session-not-found' };
    }
    let subject = request.subject ?? readStoredNativeSubject(request.metadata);
    if (request.metadata?.accountingSubject !== undefined && !subject) return { ok: false, error: 'invalid-params' };
    if (subject) {
        if (!areSameAgentRoutingIdentity(request.agentId, buildQualifiedPluginContributionKey(subject.agent))) return { ok: false, error: 'invalid-params' };
        if (request.machineId && request.machineId !== subject.machineId) return { ok: false, error: 'invalid-params' };
        if (!(await ensureNativeSubjectOwnedInTx(tx, accountId, subject, request.sessionId ?? subject.linkedSessionId, batch?.authority))) return { ok: false, error: 'machine-not-found' };
        const link = nativeUsageLinkCandidate(incoming);
        if (link) {
            const proved = batch ? batch.witnesses.get(nativeUsageLinkKey(link)) === true
                : await hasNativeSessionLinkWitnessInTx(tx, accountId, link.subject, link.externalIdentityTag);
            if (!proved && request.subject?.linkedSessionId) return { ok: false, error: 'native-link-not-found' };
            if (proved) {
                subject = link.subject;
                request = { ...request, subject };
            }
        }
        if (request.sessionId && subject.linkedSessionId && subject.linkedSessionId !== request.sessionId) return { ok: false, error: 'invalid-params' };
    }
    const attribution = request.sessionId ? await readAdmittedSessionUsageAttributionInTx(tx, {
        accountId,
        sessionId: request.sessionId,
        turnId: request.turnId ?? null,
    }) : emptySessionUsageAttribution();
    const workflowRunId = admittedWorkflowRunId ?? attribution.workflowRunId;

    const write = <T>(operation: (writeTx: Tx) => Promise<T>) => (
        batch?.write ? batch.write(operation) : operation(tx)
    );
    const refreshCounters = async (writeTx: Tx, previous?: Pick<UsageEvent, 'sessionId' | 'teamCredentialResourceId' | 'observedAt'>) => {
        const resourceIds = [attribution.resourceId, previous?.teamCredentialResourceId]
            .filter((id): id is string => Boolean(id));
        // Only cumulative/native observations or Team-attributed events can alter
        // another observation's Team credential counter in the same Session.
        const affectsSessionCounters = request.isCumulative || Boolean(request.subject) || resourceIds.length > 0;
        const sessionIds = affectsSessionCounters
            ? [request.sessionId, subject?.linkedSessionId, previous?.sessionId].filter((id): id is string => Boolean(id))
            : [];
        if (resourceIds.length === 0 && sessionIds.length === 0) return;
        const changedObservedAts = [new Date(request.observedAt), ...(previous ? [previous.observedAt] : [])];
        if (batch) {
            for (const id of resourceIds) batch.deferredCounters.resourceIds.add(id);
            for (const id of sessionIds) batch.deferredCounters.sessionIds.add(id);
            for (const at of changedObservedAts) batch.deferredCounters.observedAts.push(at);
            return;
        }
        await refreshTeamCredentialUsageCountersInTx(writeTx, { changedObservedAts, resourceIds, sessionIds });
    };
    const note = async (writeTx: Tx, rows: UsageCountEventIdentity[]) => {
        if (batch) batch.countRows = rows;
        else await noteUsageWritten(writeTx, accountId, rows);
    };
    const parsedRuntimeAccounting = request.subject ? null : readUsageAccountingMetadata(request.metadata);
    const overlap = normalizeUsageOverlap(accountId, request, subject);
    const publishAfterSettlement = async (settledRequest = request) => {
        if (batch) batch.changed = settledRequest;
        else {
            if (settledRequest.subject) await invalidateNativeUsageSourceCoverage(tx, accountId, [settledRequest.subject]);
            emitUsageEventAfterTransaction(tx, accountId, settledRequest, overlap);
        }
    };
    const newSessionUsage = !batch && request.sessionId
        ? { newSessionUsage: { sessionId: request.sessionId, turnId: request.turnId ?? undefined } }
        : {};

    if (request.externalKey) {
        const machineId = subject?.machineId ?? request.machineId;
        const runtimeAccounting = !request.subject && request.metadata?.replayObservationId === request.externalKey
            ? parsedRuntimeAccounting : null;
        const replay = request.sessionId && machineId && runtimeAccounting?.path === 'runtime'
            && runtimeAccounting.nativeSessionId ? runtimeAccounting : null;
        const runtimeOverlap = request.sessionId && !replay ? overlap : undefined;
        const idempotencyKey = batch?.idempotencyKey ?? (runtimeOverlap
            ? hashUsageEventIdempotencyKey(JSON.stringify([accountId, 'runtime-overlap', machineId,
                request.sessionId, runtimeOverlap.nativeSessionKey, request.source,
                runtimeOverlap.inferenceId ?? request.externalKey]))
            : replay
                ? hashUsageEventIdempotencyKey(JSON.stringify([accountId, 'runtime', machineId, request.agentId,
                    request.sessionId, replay.nativeSessionId, request.source, request.externalKey]))
                : buildUsageEventIdempotencyKey(accountId, request));
        const existing = batch ? batch.existing
            : idempotencyKey ? await tx.usageEvent.findUnique({ where: { idempotencyKey } }) : null;
        const retainedBoundary = existing?.scope === usageRetentionBoundaryScope ? existing : null;
        if (retainedBoundary && request.observedAt <= retainedBoundary.observedAt.getTime()) {
            if (batch) batch.settled = retainedBoundary;
            return { ok: true, event: { id: retainedBoundary.id, createdAt: retainedBoundary.createdAt } };
        }
        if (existing && !retainedBoundary) {
            if (batch) batch.settled = existing;
            // A native reader can observe late settlement of the same inference.
            // Its stable subject/key identifies one fact, not an append-only delta.
            if (request.subject) {
                const previousAt = existing.observedAt.getTime();
                const previousAsOf = readUsageAccountingMetadata(existing.metadata)?.asOfMs;
                if (isOlderNativeUsageObservation(request.observedAt, previousAt, request.accounting?.asOfMs, previousAsOf)) {
                    return { ok: true, event: { id: existing.id, createdAt: existing.createdAt } };
                }
                // A copy without a Browse claim can settle the same inference. Carry
                // its admitted link only while the stored Session relation still exists.
                const retainedLink = request.observedAt === previousAt && !request.sessionId && !request.subject.linkedSessionId
                    && existing.sessionId && readStoredNativeSubject(existing.metadata)?.linkedSessionId === existing.sessionId
                    ? existing.sessionId : undefined;
                const settledRequest = retainedLink
                    ? { ...request, subject: { ...request.subject, linkedSessionId: retainedLink } } : request;
                const next = toUsageEventCreateInput(accountId, settledRequest, attribution, idempotencyKey, overlap,
                    settledRequest.subject ?? null, parsedRuntimeAccounting);
                if (Object.entries(next).some(([key, value]) => !isDeepStrictEqual(Reflect.get(existing, key), value)
                    && !(key === 'metadata' && isSameNativeRecordMetadata(existing.metadata, value, settledRequest.isCumulative === true)))) {
                    await write(async writeTx => {
                        const updated = await writeTx.usageEvent.update({
                            where: { id: existing.id, observedAt: existing.observedAt,
                                ...(retainedLink ? { sessionId: retainedLink } : {}),
                                metadata: { equals: existing.metadata ?? prismaRuntime.DbNull } },
                            data: next,
                        }).catch(error => {
                            if (isPrismaErrorCode(error, 'P2025')) throw new TransactionReplayRequiredError('usage-native-order-changed');
                            return rethrowUsageEventMutationError(error);
                        });
                        if (batch) batch.settled = updated;
                        await note(writeTx, [existing, updated]);
                        await refreshCounters(writeTx, existing);
                    });
                    await publishAfterSettlement(settledRequest);
                }
            } else {
                if (await reconcileRuntimeUsageReplayInTx(tx, existing, request, attribution,
                    replay || runtimeOverlap ? subject ?? undefined : undefined, request.sessionId ? overlap : undefined)) {
                    await refreshCounters(tx, existing);
                }
                if (workflowRunId !== undefined && existing.workflowRunId === null
                    && existing.turnId === (request.turnId ?? null)) {
                    await write(writeTx => writeTx.usageEvent.updateMany({
                        where: { id: existing.id, workflowRunId: null },
                        data: { workflowRunId },
                    }));
                }
                if (attribution.executionRunId !== null && existing.executionRunId !== attribution.executionRunId) {
                    if (existing.executionRunId !== null) throw new Error("usage event execution run attribution changed during write");
                    const updated = await tx.usageEvent.updateMany({
                        where: { id: existing.id, executionRunId: null },
                        data: { executionRunId: attribution.executionRunId },
                    });
                    if (updated.count !== 1) {
                        const current = await tx.usageEvent.findUnique({
                            where: { id: existing.id },
                            select: { executionRunId: true },
                        });
                        if (current?.executionRunId !== attribution.executionRunId) {
                            throw new Error("usage event execution run attribution changed during write");
                        }
                    }
                }
            }
            return { ok: true, event: { id: existing.id, createdAt: existing.createdAt } };
        }

        const next = toUsageEventCreateInput(accountId, request, attribution, idempotencyKey, overlap, subject, parsedRuntimeAccounting);
        const create = { ...next, executionRunId: attribution.executionRunId, workflowRunId };
        const settled = await write(async writeTx => {
            if (retainedBoundary) {
                // A newer reading owns the replay key. Keep the aged counters as its baseline.
                const released = await writeTx.usageEvent.updateMany({
                    where: { id: retainedBoundary.id, scope: usageRetentionBoundaryScope, idempotencyKey },
                    data: { idempotencyKey: null },
                });
                if (released.count !== 1) throw new TransactionReplayRequiredError('usage-native-order-changed');
            }
            const created = await writeTx.usageEvent.create({ data: create }).catch(error => {
                // A concurrent first insert must go through the same settlement decision.
                if (isPrismaUniqueConstraintError(error)) {
                    throw new TransactionReplayRequiredError(
                        request.subject ? 'usage-native-order-changed' : 'usage-event-order-changed',
                    );
                }
                return rethrowUsageEventMutationError(error);
            });
            if (batch) batch.settled = created;
            await note(writeTx, retainedBoundary ? [retainedBoundary, created] : [created]);
            if (attribution.resourceId && attribution.actorAccountId && request.turnId && request.sessionId) await copyAdmissionGroupAttributionInTx(writeTx, {
                admittedGroupIds: attribution.admittedGroupIds, usageEventId: created.id,
            });
            await refreshCounters(writeTx);
            await publishAttributedUsageChangedInTx(writeTx, attribution);
            return { id: created.id, createdAt: created.createdAt };
        });
        await publishAfterSettlement();
        return { ok: true, event: settled, ...newSessionUsage };
    }

    const created = await tx.usageEvent.create({
        data: {
            ...toUsageEventCreateInput(accountId, request, attribution, undefined, overlap, subject, parsedRuntimeAccounting),
            executionRunId: attribution.executionRunId,
            workflowRunId,
        },
        select: { ...usageCountEventIdentitySelect, createdAt: true },
    }).catch(rethrowUsageEventMutationError);
    if (attribution.resourceId && attribution.actorAccountId && request.turnId && request.sessionId) await copyAdmissionGroupAttributionInTx(tx, {
        admittedGroupIds: attribution.admittedGroupIds, usageEventId: created.id,
    });
    await note(tx, [created]);
    emitUsageEventAfterTransaction(tx, accountId, request, overlap);
    await refreshCounters(tx);
    await publishAttributedUsageChangedInTx(tx, attribution);

    return { ok: true, event: { id: created.id, createdAt: created.createdAt }, ...newSessionUsage };
}

/**
 * Writes the immutable request-count fact used by Team credential admission.
 * Entitlement, Session ownership and limit evaluation remain in the admission owner; this helper
 * deliberately has no public route and accepts only a server-created authority.
 */
export async function recordTeamCredentialAdmissionUsageEventInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        sessionId: string | null;
        turnId: string | null;
        observedAt: Date;
        externalKey: string;
        modelId?: string | null;
        authority: Extract<TeamCredentialUsageWriteAuthority, { kind: "teamCredentialAdmission" }>;
    }>,
): Promise<Readonly<{ id: string; created: boolean }>> {
    const source = TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE;
    const idempotencyKey = buildTeamCredentialAdmissionIdempotencyKey({
        storageAccountId: params.accountId,
        resourceId: params.authority.resourceId,
        actorAccountId: params.authority.requestingAccountId,
        externalApiKeyId: params.authority.externalApiKeyId,
        requestIdentity: params.externalKey,
        source,
    });
    const candidateId = randomUUID();
    const event = await tx.usageEvent.upsert({
        where: { idempotencyKey },
        update: {},
        create: {
            id: candidateId,
            accountId: params.accountId,
            sessionId: params.sessionId,
            observedAt: params.observedAt,
            agentId: "team_credential_broker",
            backendMode: null,
            modelId: params.modelId ?? null,
            projectKey: null,
            workspaceId: null,
            machineId: params.authority.workerMachineId,
            source,
            scope: "turn_delta",
            externalKey: params.externalKey,
            idempotencyKey,
            turnId: params.turnId,
            teamCredentialResourceId: params.authority.resourceId,
            teamCredentialActorAccountId: params.authority.requestingAccountId,
            teamCredentialExternalApiKeyId: params.authority.externalApiKeyId,
            teamCredentialSourceCredentialId: params.authority.sourceCredentialId,
            brokerMachineId: params.authority.brokerMachineId,
            executionRunId: params.authority.executionRunId,
            credentialDeliveryMode: params.authority.deliveryMode,
            requestCount: 1,
            isCumulative: false,
            inputTokens: null,
            outputTokens: null,
            reasoningTokens: null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            totalTokens: null,
            reportedCostUsd: null,
            estimatedCostUsd: null,
            invoiceCostUsd: null,
            billingContext: null,
            costSource: null,
            currency: "USD",
            costBreakdown: null,
            contextUsedTokens: null,
            contextWindowTokens: null,
            metadata: null,
        },
        select: {
            id: true,
            accountId: true,
            sessionId: true,
            turnId: true,
            externalKey: true,
            source: true,
            requestCount: true,
            modelId: true,
            machineId: true,
            brokerMachineId: true,
            executionRunId: true,
            teamCredentialResourceId: true,
            teamCredentialActorAccountId: true,
            teamCredentialExternalApiKeyId: true,
            teamCredentialSourceCredentialId: true,
            credentialDeliveryMode: true,
        },
    });
    const created = event.id === candidateId;
    if (!created) {
        if (!isSameTeamCredentialAdmissionUsageIdentity(event, params)) {
            throw new Error("conflicting team credential usage admission fact");
        }
        return { id: event.id, created: false };
    }
    const groupIds = Array.from(new Set(params.authority.groupIds.filter((id) => id.trim().length > 0)));
    if (groupIds.length > 0) {
        await tx.usageEventTeamCredentialGroupAttribution.createMany({
            data: groupIds.map((teamGroupId) => ({ usageEventId: event.id, teamGroupId })),
        });
    }
    if (params.authority.externalApiKeyId !== null) {
        const updatedKey = await tx.teamCredentialExternalApiKey.updateMany({
            where: {
                id: params.authority.externalApiKeyId,
                resourceId: params.authority.resourceId,
                membership: { accountId: params.authority.requestingAccountId },
            },
            data: { lastUsedAt: params.observedAt },
        });
        if (updatedKey.count !== 1) {
            throw new Error("team credential external key changed during usage admission");
        }
    }
    await recordTeamCredentialAdmissionCountersInTx(tx, {
        usageEventId: event.id, resourceId: params.authority.resourceId,
        actorAccountId: params.authority.requestingAccountId, sessionId: params.sessionId,
        turnId: params.turnId, observedAt: params.observedAt,
        deliveryMode: params.authority.deliveryMode, groupIds,
    });
    await publishTeamCredentialUsageChangedInTx(tx, {
        resourceId: params.authority.resourceId,
        actorAccountId: params.authority.requestingAccountId,
    });
    return { id: event.id, created: true };
}

export class TeamCredentialExternalTerminalUsageMismatchError extends Error {}

/**
 * Records the optional public-external terminal measurement. Normal Sessions
 * never call this owner: their Agent observation remains the sole terminal
 * token/cost fact. Correlation is re-derived from the immutable admission row.
 */
export async function recordTeamCredentialExternalTerminalUsageEventInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        requestId: string;
        completedAt: Date;
        outcome: "succeeded" | "failed" | "cancelled";
        measurement: "reported" | "unavailable";
        modelId: string | null;
        tokens: UsageObservationTokens | null;
        cost: UsageObservationCost | null;
        authority: Extract<TeamCredentialUsageWriteAuthority, { kind: "teamCredentialExternalTerminal" }>;
    }>,
): Promise<Readonly<{ id: string; created: boolean }>> {
    const admission = await tx.usageEvent.findFirst({
        where: {
            id: params.authority.admissionUsageEventId,
            accountId: params.accountId,
            teamCredentialResourceId: params.authority.resourceId,
            teamCredentialActorAccountId: params.authority.requestingAccountId,
            brokerMachineId: params.authority.brokerMachineId,
            externalKey: params.requestId,
            source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
            requestCount: 1,
            teamCredentialExternalApiKeyId: { not: null },
        },
        select: {
            id: true,
            teamCredentialExternalApiKeyId: true,
            teamCredentialSourceCredentialId: true,
            machineId: true,
            credentialDeliveryMode: true,
            teamCredentialGroupAttributions: { select: { teamGroupId: true } },
        },
    });
    if (!admission) throw new Error("team credential terminal usage admission mismatch");
    if (params.measurement === "reported" && params.tokens === null) {
        throw new Error("team credential reported terminal usage requires tokens");
    }
    const tokens = params.tokens ?? {
        input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null,
    };
    const tokenValues = [tokens.input, tokens.output, tokens.reasoning, tokens.cacheRead, tokens.cacheWrite, tokens.total];
    if (tokenValues.some((value) => value !== null && (!Number.isSafeInteger(value) || value < 0))) {
        throw new Error("invalid team credential terminal token usage");
    }
    const cost = params.cost;
    const costValues = cost ? [cost.reportedUsd, cost.estimatedUsd, cost.invoiceUsd] : [];
    if (costValues.some((value) => value != null && (!Number.isFinite(value) || value < 0))) {
        throw new Error("invalid team credential terminal cost usage");
    }
    const source = TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE;
    const idempotencyKey = buildTeamCredentialAdmissionIdempotencyKey({
        storageAccountId: params.accountId,
        resourceId: params.authority.resourceId,
        actorAccountId: params.authority.requestingAccountId,
        externalApiKeyId: admission.teamCredentialExternalApiKeyId,
        requestIdentity: params.requestId,
        source,
    });
    const existing = await tx.usageEvent.findUnique({ where: { idempotencyKey } });
    const expected = {
        accountId: params.accountId,
        observedAt: params.completedAt,
        modelId: params.modelId,
        machineId: admission.machineId,
        externalKey: params.requestId,
        teamCredentialResourceId: params.authority.resourceId,
        teamCredentialActorAccountId: params.authority.requestingAccountId,
        teamCredentialExternalApiKeyId: admission.teamCredentialExternalApiKeyId,
        teamCredentialSourceCredentialId: admission.teamCredentialSourceCredentialId,
        brokerMachineId: params.authority.brokerMachineId,
        credentialDeliveryMode: admission.credentialDeliveryMode,
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        reasoningTokens: tokens.reasoning,
        cacheReadTokens: tokens.cacheRead,
        cacheWriteTokens: tokens.cacheWrite,
        totalTokens: tokens.total,
        reportedCostUsd: cost?.reportedUsd ?? null,
        estimatedCostUsd: cost?.estimatedUsd ?? null,
        invoiceCostUsd: cost?.invoiceUsd ?? null,
        billingContext: cost?.billingContext ?? null,
        costSource: cost?.costSource ?? null,
        currency: cost?.currency ?? "USD",
        costBreakdown: cost?.breakdown ? JSON.stringify(cost.breakdown) : null,
        metadata: { v: 1, admissionUsageEventId: admission.id, outcome: params.outcome, measurement: params.measurement },
    };
    if (existing) {
        const comparable = {
            accountId: existing.accountId,
            observedAt: existing.observedAt,
            modelId: existing.modelId,
            machineId: existing.machineId,
            externalKey: existing.externalKey,
            teamCredentialResourceId: existing.teamCredentialResourceId,
            teamCredentialActorAccountId: existing.teamCredentialActorAccountId,
            teamCredentialExternalApiKeyId: existing.teamCredentialExternalApiKeyId,
            teamCredentialSourceCredentialId: existing.teamCredentialSourceCredentialId,
            brokerMachineId: existing.brokerMachineId,
            credentialDeliveryMode: existing.credentialDeliveryMode,
            inputTokens: existing.inputTokens,
            outputTokens: existing.outputTokens,
            reasoningTokens: existing.reasoningTokens,
            cacheReadTokens: existing.cacheReadTokens,
            cacheWriteTokens: existing.cacheWriteTokens,
            totalTokens: existing.totalTokens,
            reportedCostUsd: existing.reportedCostUsd,
            estimatedCostUsd: existing.estimatedCostUsd,
            invoiceCostUsd: existing.invoiceCostUsd,
            billingContext: existing.billingContext,
            costSource: existing.costSource,
            currency: existing.currency,
            costBreakdown: existing.costBreakdown,
            metadata: existing.metadata,
        };
        if (!isDeepStrictEqual(comparable, expected)) {
            throw new TeamCredentialExternalTerminalUsageMismatchError("conflicting team credential terminal usage fact");
        }
        return { id: existing.id, created: false };
    }
    const created = await tx.usageEvent.create({
        data: {
            ...expected,
            sessionId: null,
            agentId: "team_credential_broker",
            backendMode: null,
            projectKey: null,
            workspaceId: null,
            source,
            scope: "turn_delta",
            idempotencyKey,
            turnId: null,
            requestCount: 0,
            isCumulative: false,
            contextUsedTokens: null,
            contextWindowTokens: null,
        },
        select: { id: true },
    });
    // This branch owns a freshly created event, so its attribution rows cannot
    // collide with a concurrent writer the way the shared-`usageEventId`
    // admission upsert above deliberately tolerates. One statement writes them.
    if (admission.teamCredentialGroupAttributions.length > 0) {
        await tx.usageEventTeamCredentialGroupAttribution.createMany({
            data: admission.teamCredentialGroupAttributions.map(({ teamGroupId }) => ({
                usageEventId: created.id,
                teamGroupId,
            })),
        });
    }
    await refreshTeamCredentialUsageCountersInTx(tx, { resourceIds: [params.authority.resourceId],
        changedObservedAts: [params.completedAt],
    });
    await publishTeamCredentialUsageChangedInTx(tx, {
        resourceId: params.authority.resourceId,
        actorAccountId: params.authority.requestingAccountId,
    });
    return { id: created.id, created: true };
}

export async function recordLegacyUsageReport(
    params: LegacyUsageReportInput,
): Promise<RecordLegacyUsageReportResult> {
    const accountId = params.accountId.trim();
    const key = params.key.trim();
    const sessionId = typeof params.sessionId === 'string' && params.sessionId.trim() ? params.sessionId : null;
    const scope = sessionId ? "session" : "account";
    let writeMetric: UsageReportWriteMetric | null = null;

    if (!accountId || !key || typeof params.tokens.total !== 'number' || typeof params.cost.total !== 'number') {
        return { ok: false, error: 'invalid-params' };
    }

    const write = async (): Promise<RecordLegacyUsageReportResult> => await inTx<RecordLegacyUsageReportResult>(async (tx) => {
        if (sessionId && !(await ensureSessionOwnedByAccount(tx, { accountId, sessionId }))) {
            writeMetric = { scope: "session", result: "session_not_found" };
            return { ok: false, error: 'session-not-found' };
        }

        let previous: {
            id: string;
            createdAt: Date;
            updatedAt: Date;
            data: Prisma.JsonValue;
        } | null = null;
        let removedDuplicateAccountReports = false;
        let duplicateAccountReportIds: string[] = [];

        if (sessionId) {
            previous = await tx.usageReport.findUnique({
                where: {
                    accountId_sessionId_key: {
                        accountId,
                        sessionId,
                        key,
                    },
                },
                select: { id: true, createdAt: true, updatedAt: true, data: true },
            });
        } else {
            const existingReports = await tx.usageReport.findMany({
                where: {
                    accountId,
                    sessionId: null,
                    key,
                },
                orderBy: legacyUsageReportCanonicalOrder,
                select: { id: true, createdAt: true, updatedAt: true, data: true },
            });
            const [survivor, ...duplicates] = existingReports;
            previous = survivor ?? null;
            duplicateAccountReportIds = duplicates.map(report => report.id);
        }

        if (duplicateAccountReportIds.length > 0) {
            await tx.usageReport.deleteMany({ where: { accountId, sessionId: null, key,
                id: { in: duplicateAccountReportIds } } });
            removedDuplicateAccountReports = true;
        }

        const usageData: PrismaJson.UsageReportData = {
            tokens: params.tokens,
            cost: params.cost,
        };

        if (previous && isDeepStrictEqual(previous.data, usageData)) {
            if (removedDuplicateAccountReports) await noteUsageWritten(tx, accountId, [], [{ sessionId: null, key }]);
            writeMetric = { scope, result: removedDuplicateAccountReports ? "updated" : "unchanged" };
            return {
                ok: true,
                changed: removedDuplicateAccountReports,
                report: {
                    id: previous.id,
                    createdAt: previous.createdAt,
                    updatedAt: previous.updatedAt,
                },
                usageEventId: null,
            };
        }

        const now = new Date();
        const report = sessionId
            ? await tx.usageReport.upsert({
                where: {
                    accountId_sessionId_key: {
                        accountId,
                        sessionId,
                        key,
                    },
                },
                update: {
                    data: usageData,
                    updatedAt: now,
                },
                create: {
                    accountId,
                    sessionId,
                    key,
                    data: usageData,
                },
                select: {
                    id: true,
                    createdAt: true,
                    updatedAt: true,
                },
            })
            : await (async () => {
                if (previous) {
                    return await tx.usageReport.update({
                        where: { id: previous.id },
                        data: {
                            data: usageData,
                            updatedAt: now,
                        },
                        select: {
                            id: true,
                            createdAt: true,
                            updatedAt: true,
                        },
                    });
                }
                return await tx.usageReport.create({
                    data: {
                        accountId,
                        sessionId: null,
                        key,
                        data: usageData,
                    },
                    select: {
                        id: true,
                        createdAt: true,
                        updatedAt: true,
                    },
                });
            })();

        const previousData = LegacyUsageReportDataSchema.safeParse(previous?.data);
        if (previous && previousData.success) {
            const scope = { accountId, sessionId, source: 'legacy_usage_report' } as const;
            const bridge = await tx.usageEvent.findFirst({
                where: { ...scope, metadata: jsonPathEquals(['legacyKey'], key) }, select: { id: true },
            });
            // Early bridge rows could contain a JSON string instead of a JSON object.
            const stringBridges = bridge ? [] : await tx.usageEvent.findMany({
                where: { ...scope, metadata: { string_contains: '' } }, select: { metadata: true },
            });
            if (!bridge && !stringBridges.some(row => readLegacyUsageReportKey(row.metadata) === key)) {
                // A retained predecessor counter predates the append-only bridge.
                // Preserve it before writing the next delta; queries then retire
                // the raw-format read adapter for this key rather than add both.
                const baseline = buildLegacyDeltaRequest({ key, sessionId,
                    nextUsage: previousData.data, previousUsage: null,
                    observedAtMs: previous.updatedAt.getTime(),
                });
                if (baseline) {
                    await tx.usageEvent.create({ data: toUsageEventCreateInput(accountId, baseline) });
                }
            }
        }
        const deltaRequest = buildLegacyDeltaRequest({
            key,
            sessionId,
            nextUsage: usageData,
            previousUsage: previousData.success ? previousData.data : null,
            observedAtMs: report.updatedAt.getTime(),
        });

        let usageEventId: string | null = null;
        if (deltaRequest) {
            const created = await tx.usageEvent.create({
                data: toUsageEventCreateInput(accountId, deltaRequest),
                select: { id: true },
            });
            usageEventId = created.id;
        }

        await noteUsageWritten(tx, accountId, [], [{ sessionId, key }]);
        if (sessionId) {
            await refreshTeamCredentialUsageCountersInTx(tx, { sessionIds: [sessionId], changedObservedAts: [] });
            afterTx(tx, () => {
                const usageEvent = buildUsageEphemeral(
                    sessionId,
                    key,
                    params.tokens,
                    params.cost,
                    undefined,
                    // Bridging a retained legacy report can also add its older baseline.
                    { sessionId },
                    true,
                );
                eventRouter.emitEphemeral({
                    userId: accountId,
                    payload: usageEvent,
                    recipientFilter: { type: 'user-scoped-only' },
                });
            });
        }

        writeMetric = { scope, result: previous ? "updated" : "created" };
        return {
            ok: true,
            changed: true,
            report,
            usageEventId,
        };
    }, {
        // Sessionless reports read absence before inserting distinct report/delta rows.
        // The nullable sessionId unique key permits both inserts; the process-local
        // lock does not cover another server. SSI protects that absent-baseline predicate.
        isolationLevel: "Serializable",
    });
    const result = sessionId
        ? await write()
        : await inAccountLegacyUsageWriteLock({ accountId, key }, write);

    if (writeMetric) {
        usageReportWritesCounter.inc(writeMetric);
    }

    return result;
}
