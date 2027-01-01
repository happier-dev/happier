import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { resolveAgentRequestKind } from '../activity/agentRequestSummary.js';
import { SessionUserActionRequiredRequestKindV1Schema } from '../sessions/userActionRequiredOccurrenceV1.js';
import type { UsageWorkPermissionFact, UsageWorkIntervalFact } from './usageWorkIntervals.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { readUsageAccountingSessionMembership, type UsageAccountingSessionMembership } from './usageAccountingMembership.js';
export { UsageAccountingSessionMembershipSchema, projectUsageAccountingSessionMembership, readUsageAccountingSessionMembership,
    type UsageAccountingSessionMembership } from './usageAccountingMembership.js';
import { projectUsagePrivateCollaborationSources, retainUsagePrivateDetailPartitions,
    type UsageHowYouWorkDetailInput } from '../usage/resolveUsageHowYouWork.js';
import { SessionPermissionAnsweringClientCategoryV1Schema } from '../sessions/permissions/respondRpcParamsV1.js';
import { SessionActionConfirmationsV1Schema } from '../sessions/metadata/sessionActionConfirmationsV1.js';
import { SessionOwnerCompatibilityViewV1Schema } from '../sessions/metadata/sessionMetadataSchemasV1.js';
import { SessionWorkspaceLocationV1Schema } from '../sessions/metadata/sessionWorkspaceLocationV1.js';
import { TranscriptRawAgentEventV1Schema, TranscriptRawAgentRecordV1Schema, type TranscriptRawAgentEventV1 } from '../sessions/messages/transcriptRawRecordV1.js';
import { UsagePromptCompositionSchema, UsageCoachModelRequestSchema, type UsagePromptComposition, type UsageCoachModelRequest } from '../usage/coach/usagePromptComposition.js';
import type { UsageCoachCompactionFact } from '../usage/coach/coachFinding.js';
import { UsageMcpBindingUsageSchema, type UsageMcpBindingUsage } from '../usage/coach/usageMcpBindingUsage.js';
import type { UsageCoachRemedySession } from './coach/buildUsageCoachRemedies.js';
import type { UsageQuery } from '../inputs/usageQuery.js';
import type { UsageAnalyticsContribution } from '../usage/usageAnalyticsContracts.js';
import { canonicalUsageModelPriceId } from '../usage/usageModelPriceSchemas.js';
import { resolveToolMutationClassification } from '../tools/toolMutationClassification.js';
import type { SessionTurnsProjectionV1 } from '../sessions/turns/sessionTurnV1.js';
import type { SessionMessageAcceptedDeliveryFactsV1 } from '../sessions/messages/sessionMessageDeliveryResolutionV1.js';
import { SessionAwarenessOriginV1Schema, type SessionAwarenessOriginV1 } from '../sessions/awareness/projectionV1.js';
import { SessionTurnLifecycleStatusV1Schema } from '../sessions/turns/sessionTurnLifecycleStatusV1.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { createSessionUsageCollaborationProjector, projectUsageCollaborationToolPayload, readUsageCollaborationMetadata, UsageCollaborationRelationSchema,
    type UsageCollaborationToolEvidence } from './usageCollaboration.js';
export { USAGE_COLLABORATION_TOOL_LEAF_KEYS, projectUsageCollaborationToolPayload } from './usageCollaboration.js';
import type { UsageSessionTimingV1, UsageTimingBoundsV1 } from './usageTimingV1.js';
export { USAGE_SESSION_WORK_FACTS_SYSTEM_RECORD_ADDRESS } from './usageTimingV1.js';
export { UsageTimingBoundsV1Schema, UsageSessionTimingV1Schema, UsageWriteTimingBoundsV1Schema,
    UsageSessionWriteTimingV1Schema, mergeUsageTimingBoundsV1,
    type UsageTimingBoundsV1, type UsageSessionTimingV1 } from './usageTimingV1.js';

const EvidenceId = lazyZodSchema(() => z.string().check(z.minLength(1)));
const EvidenceTime = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const NullableEvidenceId = lazyZodSchema(() => z.nullable(EvidenceId));

/** Content-free message evidence; ordinary transcript content never crosses this boundary. */
export const UsageSessionMessageEvidenceSchema = lazyZodSchema(() => z.strictObject({
    acceptedInputs: z.optional(z.array(z.strictObject({ inputId: EvidenceId, workId: EvidenceId, acceptedAtMs: EvidenceTime,
        deliveryKind: z.enum(['newTurn', 'followUp', 'steer']), turnId: EvidenceId }))),
    phaseEvents: z.optional(z.array(z.strictObject({ evidenceId: EvidenceId, sessionId: EvidenceId, turnId: NullableEvidenceId,
        observedAtMs: EvidenceTime, kind: z.enum(['read', 'change', 'execute', 'delegate', 'compaction', 'unknown']),
        method: z.enum(['tool_classification', 'native_event']) }))),
    collaboration: z.optional(z.array(z.strictObject({ evidenceId: EvidenceId, workId: NullableEvidenceId, sourceSessionId: NullableEvidenceId,
        targetId: EvidenceId, nativeTargetId: z.optional(EvidenceId), sourceAgentId: NullableEvidenceId, targetAgentId: NullableEvidenceId,
        observedAtMs: z.nullable(EvidenceTime), relation: UsageCollaborationRelationSchema }))),
    coach: z.optional(z.strictObject({ composition: z.optional(z.array(UsagePromptCompositionSchema)),
        compositionCoverage: z.optional(z.enum(['complete', 'partial', 'unknown'])),
        detail: z.optional(z.strictObject({ coverage: z.enum(['complete', 'partial', 'unknown']),
            compactions: z.optional(z.array(z.strictObject({ evidenceId: EvidenceId, observedAtMs: EvidenceTime, sessionId: EvidenceId, turnId: NullableEvidenceId,
                immediateRefillToLimit: z.optional(z.nullable(z.boolean())) }))),
            mcpUsage: z.optional(z.array(UsageMcpBindingUsageSchema)),
            modelRequests: z.optional(z.array(UsageCoachModelRequestSchema)),
        })),
    })),
})) satisfies z.ZodMiniType<UsageSessionMessageEvidence>;

/** Already-projected state facts; request arguments and private provider state are absent. */
export const UsageSessionStateEvidenceSchema = lazyZodSchema(() => z.strictObject({
    permissions: z.array(z.strictObject({ requestId: EvidenceId, workId: EvidenceId, requestedAtMs: z.nullable(EvidenceTime),
        decidedAtMs: z.nullable(EvidenceTime), toolId: NullableEvidenceId,
        requestKind: z.optional(SessionUserActionRequiredRequestKindV1Schema),
        answeringClientCategory: z.nullable(SessionPermissionAnsweringClientCategoryV1Schema) })),
    waits: z.array(z.strictObject({ workId: EvidenceId, evidenceId: EvidenceId, agentId: NullableEvidenceId, machineId: NullableEvidenceId,
        kind: z.enum(['permission_wait', 'user_wait']), startMs: EvidenceTime, endMs: z.nullable(EvidenceTime) })),
})) satisfies z.ZodMiniType<UsageSessionStateEvidence>;

/** All persisted work intervals share the state-evidence witness fields. */
const UsageWorkIntervalFactSchema = lazyZodSchema(() => z.strictObject({
    ...UsageSessionStateEvidenceSchema.shape.waits._zod.def.element.shape,
    kind: z.enum(['busy', 'permission_wait', 'user_wait', 'child_wait']),
    parentWorkId: z.optional(NullableEvidenceId),
}));
const UsageSessionWorkDetailSchema = lazyZodSchema(() => z.strictObject({
    ...UsageSessionMessageEvidenceSchema.shape,
    status: z.enum(['available', 'partial', 'unknown']),
    facts: z.optional(z.array(UsageWorkIntervalFactSchema)),
    permissions: z.optional(UsageSessionStateEvidenceSchema.shape.permissions),
    closedTurns: z.optional(z.array(z.strictObject({ workId: EvidenceId, agentId: NullableEvidenceId,
        status: SessionTurnLifecycleStatusV1Schema, startMs: EvidenceTime, endMs: z.nullable(EvidenceTime) }))),
    activityAtMs: z.optional(z.array(EvidenceTime)),
})) satisfies z.ZodMiniType<UsageHowYouWorkDetailInput>;

const UsageWorkFactOwnerMetadataProjection = lazyZodSchema(() => z.object({
    machineId: SessionOwnerCompatibilityViewV1Schema.shape.machineId,
    path: z.optional(SessionOwnerCompatibilityViewV1Schema.shape.path),
    sessionWorkspaceLocationV1: z.optional(z.object(SessionWorkspaceLocationV1Schema.shape)),
    modelSelectionIntentV1: SessionOwnerCompatibilityViewV1Schema.shape.modelSelectionIntentV1,
    modelSelectionIntentV2: SessionOwnerCompatibilityViewV1Schema.shape.modelSelectionIntentV2,
    mcpSelectionV1: SessionOwnerCompatibilityViewV1Schema.shape.mcpSelectionV1,
}));

/** Exact private context consumed by Usage and Coach; bodies and execution state are excluded. */
const UsageSessionWorkContextSchema = lazyZodSchema(() => z.strictObject({
    metadata: z.nullable(z.strictObject({
        machineId: SessionOwnerCompatibilityViewV1Schema.shape.machineId,
        forkV1: z.optional(z.pick(SessionOwnerCompatibilityViewV1Schema.shape.forkV1._zod.def.innerType,
            { parentSessionId: true, createdAtMs: true })),
        replaySeedV1: z.optional(z.pick(SessionOwnerCompatibilityViewV1Schema.shape.replaySeedV1._zod.def.innerType,
            { sourceSessionId: true, createdAtMs: true })),
        handoffV1: z.optional(z.pick(SessionOwnerCompatibilityViewV1Schema.shape.handoffV1._zod.def.innerType,
            { sourceMachineId: true, targetMachineId: true, agentId: true, completedAtMs: true })),
    })),
    origin: z.optional(SessionAwarenessOriginV1Schema),
    manager: z.optional(z.nullable(z.strictObject({ sessionId: EvidenceId }))),
    ownerMetadata: z.optional(z.nullable(z.strictObject(UsageWorkFactOwnerMetadataProjection.shape))),
    agentTarget: z.optional(z.nullable(AgentExecutionTargetV1Schema)),
}));
export type UsageSessionWorkContextV1 = z.infer<typeof UsageSessionWorkContextSchema>;

/** Closed opened payload at the encrypted system-record boundary. */
export const UsageSessionWorkFactsV1Schema: z.ZodMiniType<UsageSessionWorkFactsV1> = lazyZodSchema(() => z.strictObject({
    v: z.literal(1), kind: z.literal('work'), seq: EvidenceTime,
    metadataVersion: z.optional(EvidenceTime), agentStateVersion: z.optional(EvidenceTime),
    evidence: UsageSessionWorkDetailSchema,
    session: z.optional(UsageSessionWorkContextSchema),
}));

export const UsageSessionCoachFactsV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1), kind: z.literal('coach'), seq: EvidenceTime,
    metadataVersion: z.optional(EvidenceTime), agentStateVersion: z.optional(EvidenceTime),
    evidence: UsageSessionMessageEvidenceSchema.shape.coach,
}));
export type UsageSessionCoachFactsV1 = z.infer<typeof UsageSessionCoachFactsV1Schema>;
export const UsageSessionFactRecordV1Schema = lazyZodSchema(() => z.union([
    UsageSessionWorkFactsV1Schema, UsageSessionCoachFactsV1Schema,
]));
export type UsageSessionFactRecordV1 = UsageSessionWorkFactsV1 | UsageSessionCoachFactsV1;

export type OpenedUsageSession = Readonly<{
    id: string;
    seq?: number;
    active?: boolean;
    metadataVersion?: number;
    agentStateVersion?: number;
    usageWorkFactsV1?: UsageSessionWorkFactsV1;
    createdAt?: number;
    origin?: SessionAwarenessOriginV1;
    manager?: Readonly<{ sessionId: string }> | null;
    metadata: Readonly<{ machineId?: string | null; actionConfirmationsV1?: unknown;
        forkV1?: Readonly<{ parentSessionId: string; createdAtMs: number }>;
        replaySeedV1?: Readonly<{ sourceSessionId: string; createdAtMs: number }>;
        handoffV1?: Readonly<{ sourceMachineId: string; targetMachineId: string; agentId: string; completedAtMs: number }>;
    }> | null;
    agentState: Readonly<{
        requests?: Readonly<Record<string, Readonly<{ tool: string; kind?: string; turnId?: string; createdAt?: number | null }>>> | null;
        completedRequests?: Readonly<Record<string, Readonly<{ tool: string; kind?: string; turnId?: string; createdAt?: number | null;
            completedAt?: number | null; status: string; answeringClientCategory?: unknown }>>> | null;
    }> | null;
    stateEvidence?: UsageSessionStateEvidence;
    sessionTurns?: SessionTurnsProjectionV1 | null;
}>;
/** The encrypted projection retains only facts already derived by the Usage owner. */
export type UsageSessionWorkFactsV1 = Readonly<{
    v: 1;
    kind: 'work';
    seq: number;
    metadataVersion?: number;
    agentStateVersion?: number;
    evidence: UsageHowYouWorkDetailInput;
    session?: UsageSessionWorkContextV1;
}>;

/** Content versions belong to the Session owner; every consumer uses this one admission basis. */
export function readCurrentUsageSessionWorkFactsV1(session: Pick<OpenedUsageSession,
    'seq' | 'active' | 'metadataVersion' | 'agentStateVersion' | 'usageWorkFactsV1'>): UsageSessionWorkFactsV1 | null {
    return readCurrentUsageSessionFactRecordV1(session, session.usageWorkFactsV1);
}

export function readCurrentUsageSessionFactRecordV1<T extends Pick<UsageSessionFactRecordV1, 'seq' | 'metadataVersion' | 'agentStateVersion'>>(session: Pick<OpenedUsageSession,
    'seq' | 'active' | 'metadataVersion' | 'agentStateVersion'>, facts: T | undefined): T | null {
    return facts && session.active !== true && session.seq !== undefined && facts.seq === session.seq
        && (facts.metadataVersion === undefined || facts.metadataVersion === session.metadataVersion)
        && (facts.agentStateVersion === undefined || facts.agentStateVersion === session.agentStateVersion) ? facts : null;
}
export type OpenedUsageMessage = Readonly<{ id: string; localId?: string | null; acceptedDelivery?: SessionMessageAcceptedDeliveryFactsV1 | null;
    content?: unknown; createdAt?: number }>;
/** Already-admitted message witnesses; native bodies are opened only at their trust boundary. */
export type UsageSessionMessageProjection = Readonly<{
    id: string; localId?: string | null; createdAt?: number; acceptedDelivery?: SessionMessageAcceptedDeliveryFactsV1 | null;
    nativeAgentId: string | null;
    sidechainIds: readonly string[];
    tools: readonly Readonly<{ kind: 'call' | 'result'; id: string; name: string; input?: unknown; result?: unknown }>[];
    event?: TranscriptRawAgentEventV1;
    eventId?: string;
}>;
/** Content-free facts retained after opened transcript bodies have been released. */
export type UsageSessionMessageEvidence = Pick<UsageHowYouWorkDetailInput, 'acceptedInputs' | 'phaseEvents' | 'coach' | 'collaboration'>;
const storedEventSchema = lazyZodSchema(() => createStoredReadSchema(TranscriptRawAgentEventV1Schema));
const confirmationReadSchema = lazyZodSchema(() => createStoredReadSchema(SessionActionConfirmationsV1Schema));
const timingMetadataReadSchema = lazyZodSchema(() => createStoredReadSchema(z.strictObject({
    forkV1: SessionOwnerCompatibilityViewV1Schema.shape.forkV1,
    replaySeedV1: SessionOwnerCompatibilityViewV1Schema.shape.replaySeedV1,
    handoffV1: SessionOwnerCompatibilityViewV1Schema.shape.handoffV1,
    actionConfirmationsV1: SessionOwnerCompatibilityViewV1Schema.shape.actionConfirmationsV1,
})));

export type UsageSessionStateEvidence = Readonly<{
    permissions: readonly UsageWorkPermissionFact[];
    waits: readonly UsageWorkIntervalFact[];
}>;
const StateTime = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
export const UsageSessionPermissionRequestProjectionSchema = lazyZodSchema(() => z.strictObject({
    tool: z.string(), kind: z.optional(z.string()), turnId: z.optional(z.string()),
    createdAt: z.optional(z.nullable(StateTime)),
}));
export type UsageSessionPermissionRequestProjection = z.infer<typeof UsageSessionPermissionRequestProjectionSchema>;
export type UsageSessionPermissionCompletedProjection = UsageSessionPermissionRequestProjection & Readonly<{
    completedAt?: number | null; status: string; answeringClientCategory?: unknown;
}>;
export const UsageSessionPermissionCompletedProjectionSchema = lazyZodSchema(() => z.safeExtend(UsageSessionPermissionRequestProjectionSchema, {
    completedAt: z.optional(z.nullable(StateTime)), status: z.string(),
    answeringClientCategory: z.optional(z.catch(z.nullable(SessionPermissionAnsweringClientCategoryV1Schema), null)),
})) satisfies z.ZodMiniType<UsageSessionPermissionCompletedProjection>;
const timingStateReadSchema = lazyZodSchema(() => createStoredReadSchema(z.strictObject({
    requests: z.optional(z.nullable(z.record(z.string(), UsageSessionPermissionRequestProjectionSchema))),
    completedRequests: z.optional(z.nullable(z.record(z.string(), UsageSessionPermissionCompletedProjectionSchema))),
})));

function* readUsagePermissionEntries(
    requests: Readonly<Record<string, UsageSessionPermissionRequestProjection>>,
    completedRequests: Readonly<Record<string, UsageSessionPermissionCompletedProjection>>,
) {
    for (const [requestId, entry] of Object.entries({ ...requests, ...completedRequests })) {
        const completion = completedRequests[requestId];
        const category = SessionPermissionAnsweringClientCategoryV1Schema.safeParse(completion?.answeringClientCategory);
        yield { requestId, entry, completion,
            turnId: typeof entry.turnId === 'string' && entry.turnId.trim() ? entry.turnId : null,
            requestedAtMs: timestamp(entry.createdAt), completedAtMs: completion ? timestamp(completion.completedAt) : null,
            answeringClientCategory: category.success ? category.data : null };
    }
}

/** Fold admitted request leaves; private arguments and provider state are not inputs. */
export function projectUsageSessionStateEvidenceFromRequests(input: Readonly<{
    sessionId: string; machineId: string | null;
    turns: readonly Pick<SessionTurnsProjectionV1['turns'][number], 'turnId' | 'agentId'>[];
    requests: Readonly<Record<string, UsageSessionPermissionRequestProjection>>;
    completedRequests: Readonly<Record<string, UsageSessionPermissionCompletedProjection>>;
}>): UsageSessionStateEvidence {
    const permissions: UsageWorkPermissionFact[] = [];
    const waits: UsageWorkIntervalFact[] = [];
    let agentByTurnId: Map<string, string | null> | undefined;
    for (const { requestId, entry, completion, turnId, requestedAtMs, completedAtMs, answeringClientCategory }
        of readUsagePermissionEntries(input.requests, input.completedRequests)) {
        const workId = JSON.stringify([input.sessionId, turnId]);
        const requestKind = resolveAgentRequestKind({ toolName: entry.tool, requestKind: entry.kind });
        permissions.push({ requestId, workId, requestedAtMs, requestKind,
            decidedAtMs: completion && completion.status !== 'canceled' ? completedAtMs : null,
            toolId: entry.tool || null, answeringClientCategory });
        if (turnId && requestedAtMs !== null) {
            if (!agentByTurnId) {
                agentByTurnId = new Map();
                for (let index = 0; index < input.turns.length; index++) {
                    const turn = input.turns[index]!;
                    if (!agentByTurnId.has(turn.turnId)) agentByTurnId.set(turn.turnId, turn.agentId ?? null);
                }
            }
            waits.push({ workId, evidenceId: requestId,
                agentId: agentByTurnId.get(turnId) ?? null, machineId: input.machineId,
                kind: requestKind === 'user_action' ? 'user_wait' : 'permission_wait', startMs: requestedAtMs, endMs: completedAtMs });
        }
    }
    return { permissions, waits };
}

function readUsageSessionStateEvidence(session: OpenedUsageSession) {
    const confirmations = confirmationReadSchema.safeParse(session.metadata?.actionConfirmationsV1);
    return { known: session.agentState?.requests != null || session.agentState?.completedRequests != null || confirmations.success,
        evidence: projectUsageSessionStateEvidenceFromRequests({ sessionId: session.id, machineId: session.metadata?.machineId ?? null,
            turns: session.sessionTurns?.sessionId === session.id ? session.sessionTurns.turns : [],
            requests: { ...(confirmations.success ? confirmations.data.requests : {}), ...session.agentState?.requests },
            completedRequests: { ...(confirmations.success ? confirmations.data.completedRequests : {}), ...session.agentState?.completedRequests },
        }) };
}

/** Existing opened full-state adapter; the typed SQL path uses the same fold above. */
export function projectUsageSessionStateEvidence(session: OpenedUsageSession): UsageSessionStateEvidence {
    return readUsageSessionStateEvidence(session).evidence;
}

/** Retain consumed facts after the owning reader admits and opens a Session. */
export function projectUsageSessionInput(session: OpenedUsageSession): OpenedUsageSession {
    const state = session.stateEvidence === undefined ? readUsageSessionStateEvidence(session) : null;
    const stateEvidence = session.stateEvidence ?? (state?.known ? state.evidence : undefined);
    const metadata = session.metadata;
    return {
        id: session.id,
        ...(session.seq === undefined ? {} : { seq: session.seq }),
        ...(session.active === undefined ? {} : { active: session.active }),
        ...(session.metadataVersion === undefined ? {} : { metadataVersion: session.metadataVersion }),
        ...(session.agentStateVersion === undefined ? {} : { agentStateVersion: session.agentStateVersion }),
        ...(session.usageWorkFactsV1 === undefined ? {} : { usageWorkFactsV1: session.usageWorkFactsV1 }),
        ...(session.createdAt === undefined ? {} : { createdAt: session.createdAt }),
        ...(session.origin === undefined ? {} : { origin: session.origin }),
        ...(session.manager === undefined ? {} : { manager: session.manager ? { sessionId: session.manager.sessionId } : null }),
        metadata: metadata ? {
            ...(metadata.machineId === undefined ? {} : { machineId: metadata.machineId }),
            ...(metadata.forkV1 ? { forkV1: { parentSessionId: metadata.forkV1.parentSessionId,
                createdAtMs: metadata.forkV1.createdAtMs } } : {}),
            ...(metadata.replaySeedV1 ? { replaySeedV1: { sourceSessionId: metadata.replaySeedV1.sourceSessionId,
                createdAtMs: metadata.replaySeedV1.createdAtMs } } : {}),
            ...(metadata.handoffV1 ? { handoffV1: { sourceMachineId: metadata.handoffV1.sourceMachineId,
                targetMachineId: metadata.handoffV1.targetMachineId, agentId: metadata.handoffV1.agentId,
                completedAtMs: metadata.handoffV1.completedAtMs } } : {}),
        } : null,
        agentState: null,
        ...(stateEvidence === undefined ? {} : { stateEvidence }),
        ...(session.sessionTurns === undefined ? {} : { sessionTurns: session.sessionTurns }),
    };
}

/** The caller supplies the admitted Session projection and the owner's one transcript derivation. */
export function createUsageSessionWorkFactsV1(
    session: OpenedUsageSession & Readonly<{ seq: number }>
        & Partial<Pick<UsageCoachRemedySession, 'ownerMetadata' | 'agentTarget'>>,
    evidence: UsageHowYouWorkDetailInput,
): UsageSessionWorkFactsV1 {
    const projected = projectUsageSessionInput(session);
    const { coach, ...workEvidence } = evidence;
    return { v: 1, kind: 'work', seq: session.seq,
        ...(session.metadataVersion === undefined ? {} : { metadataVersion: session.metadataVersion }),
        ...(session.agentStateVersion === undefined ? {} : { agentStateVersion: session.agentStateVersion }),
        evidence: { ...workEvidence, ...(coach?.detail === undefined ? {} : {
            coach: { detail: { coverage: coach.detail.coverage,
                ...(coach.detail.compactions === undefined ? {} : { compactions: coach.detail.compactions }) } },
        }) },
        session: { metadata: projected.metadata,
            ...(projected.origin === undefined ? {} : { origin: projected.origin }),
            ...(projected.manager === undefined ? {} : { manager: projected.manager }),
            ...(session.ownerMetadata === undefined ? {} : {
                ownerMetadata: session.ownerMetadata === null ? null : UsageWorkFactOwnerMetadataProjection.parse(session.ownerMetadata),
            }),
            ...(session.agentTarget === undefined ? {} : { agentTarget: session.agentTarget }),
        } };
}

/** Both records come from the same admitted derivation and Session content versions. */
export function createUsageSessionFactRecordsV1(
    session: Parameters<typeof createUsageSessionWorkFactsV1>[0], evidence: UsageHowYouWorkDetailInput,
): readonly UsageSessionFactRecordV1[] {
    const work = createUsageSessionWorkFactsV1(session, evidence);
    const coach: UsageSessionCoachFactsV1 = { v: 1, kind: 'coach', seq: work.seq,
        ...(work.metadataVersion === undefined ? {} : { metadataVersion: work.metadataVersion }),
        ...(work.agentStateVersion === undefined ? {} : { agentStateVersion: work.agentStateVersion }),
        // The schema infers mutable arrays; this record retains the admitted read-only evidence without mutation.
        ...(evidence.coach === undefined ? {} : { evidence: evidence.coach as UsageSessionCoachFactsV1['evidence'] }) };
    return [work, coach];
}

function usageTimingBounds(points: readonly (number | null)[], open = false): UsageTimingBoundsV1 | null {
    let minMs: number | null = null;
    let maxMs: number | null = null;
    for (const point of points) {
        const instant = timestamp(point);
        if (instant === null) return null;
        minMs = minMs === null ? instant : Math.min(minMs, instant);
        maxMs = maxMs === null ? instant : Math.max(maxMs, instant);
    }
    return minMs === null ? { v: 1, minMs: null, maxMs: null } : { v: 1, minMs, maxMs: open ? null : maxMs };
}

function permissionTiming(
    requests: Readonly<Record<string, UsageSessionPermissionRequestProjection>>,
    completedRequests: Readonly<Record<string, UsageSessionPermissionCompletedProjection>>,
): UsageTimingBoundsV1 | null {
    const points: number[] = [];
    let open = false;
    for (const entry of readUsagePermissionEntries(requests, completedRequests)) {
        if (entry.requestedAtMs !== null) points.push(entry.requestedAtMs);
        if (entry.completedAtMs !== null) points.push(entry.completedAtMs);
        if (entry.turnId && entry.requestedAtMs !== null && entry.completedAtMs === null) open = true;
    }
    return usageTimingBounds(points, open);
}

/** Publish complete authored snapshots only. Null/undefined is unavailable; {} is known empty. */
export function projectUsageSessionTimingV1(input: Readonly<{ metadata?: unknown; agentState?: unknown }>): UsageSessionTimingV1 {
    let metadata: UsageTimingBoundsV1 | null = null;
    const parsedMetadata = timingMetadataReadSchema.safeParse(input.metadata);
    if (parsedMetadata.success) {
        const relations = readUsageCollaborationMetadata(parsedMetadata.data);
        const points: (number | null)[] = [];
        if (relations.source) points.push(relations.replayAt);
        if (relations.handoff) points.push(timestamp(relations.handoff.completedAtMs));
        const confirmations = confirmationReadSchema.safeParse(parsedMetadata.data.actionConfirmationsV1);
        const permissions = confirmations.success
            ? permissionTiming(confirmations.data.requests, confirmations.data.completedRequests) : usageTimingBounds([]);
        if (permissions !== null && permissions.minMs !== null) {
            points.push(permissions.minMs);
            if (permissions.maxMs !== null) points.push(permissions.maxMs);
        }
        metadata = permissions === null ? null : usageTimingBounds(points, permissions.minMs !== null && permissions.maxMs === null);
    }
    const parsedState = timingStateReadSchema.safeParse(input.agentState);
    return { v: 1, metadata, agentState: parsedState.success
        ? permissionTiming(parsedState.data.requests ?? {}, parsedState.data.completedRequests ?? {}) : null };
}

/** One opened message certifies only its own hidden times, never retained transcript coverage. */
export function projectUsageSessionMessageTimingV1(input: Readonly<{
    sessionId: string; message: OpenedUsageMessage;
}>): UsageTimingBoundsV1 | null {
    const projection = projectUsageSessionMessageProjection(input.message);
    if (projection.tools.length > 0 && timestamp(projection.createdAt) === null) return null;
    const evidence = projectSessionUsageWorkEvidence({ id: input.sessionId, metadata: null, agentState: null }, undefined,
        { messageProjections: [projection] });
    const points: (number | null)[] = [
        ...(evidence.acceptedInputs ?? []).map(row => row.acceptedAtMs),
        ...(evidence.phaseEvents ?? []).map(row => row.observedAtMs),
        ...(evidence.collaboration ?? []).map(row => row.observedAtMs),
        ...(evidence.coach?.composition ?? []).map(row => row.observedAtMs),
        ...(evidence.coach?.detail?.compactions ?? []).map(row => row.observedAtMs),
        ...(evidence.coach?.detail?.mcpUsage ?? []).flatMap(row => [row.window.startMs, row.observedAtMs]),
    ];
    // A result can precede its paired call in a retained page. Include both authored
    // structured timestamps; the collaboration owner still decides precedence.
    for (const tool of projection.tools) {
        if (projection.createdAt !== undefined) points.push(timestamp(projection.createdAt));
        for (const payload of [tool.input, tool.result]) {
            const structured = projectUsageCollaborationToolPayload(payload);
            if (typeof structured?.runId === 'string' && timestamp(structured.startedAtMs) !== null) {
                points.push(timestamp(structured.startedAtMs));
            }
        }
    }
    return usageTimingBounds(points);
}

type AdmittedUsageTurn = Pick<UsageAccountingSessionMembership['turns'][number], 'sessionId' | 'turnId'>;
type AccountingSessionMembership = ReturnType<typeof readUsageAccountingSessionMembership>;
export type NormalizeUsageAgentRoutingId = (id: string) => string;

function needsAccountingSessionMembership(query: UsageQuery): boolean {
    // Session metadata cannot prove public-population or historical model/source/project membership.
    return query.population === 'public_eligible_personal' || query.execution !== undefined
        || query.projects.length > 0 || query.sources.length > 0 || query.modelIds.length > 0
        || query.workspaceIds.length > 0 || query.backendModes.length > 0;
}

/** An empty historical population is covered only after accounting supplied its selection. */
export function hasUsageActivitySessionPopulation(query: UsageQuery, contributions?: readonly UsageAnalyticsContribution[],
    sessionMembership?: AccountingSessionMembership): boolean {
    return !needsAccountingSessionMembership(query) || contributions !== undefined || sessionMembership !== undefined;
}

function resolveAccountingWorkMembership(query: UsageQuery, contributions: readonly UsageAnalyticsContribution[] = [],
    admittedTurns?: readonly AdmittedUsageTurn[], sessionMembership?: AccountingSessionMembership,
    demand: 'all' | 'detail' = 'all', normalizeAgentRoutingId?: NormalizeUsageAgentRoutingId) {
    const agentIds = query.agents.length ? new Set(query.agents.map(id => normalizeAgentRoutingId?.(id) ?? id)) : null;
    const matchesAgent = (id: string | null) => agentIds === null || id !== null && agentIds.has(normalizeAgentRoutingId?.(id) ?? id);
    const selected = query.session === null ? null : new Set(typeof query.session === 'string' ? [query.session] : query.session);
    const needsAccountingMembership = needsAccountingSessionMembership(query);
    const requiresWorkMembership = needsAccountingMembership || query.agents.length > 0 || query.machines.length > 0;
    // Broad detail consumes its already-selected Sessions, while Session discovery
    // still needs accounting subjects even without historical dimension filters.
    if (demand === 'detail' && !requiresWorkMembership) return { selected, needsAccountingMembership, requiresWorkMembership,
        accountingWork: new Set<string>(), accountingSessions: new Set<string>(), matching: [], matchesAgent };
    const matching = contributions.filter(row => row.sessionId !== null
        && (!selected || selected.has(row.sessionId))
        && matchesAgent(row.agentId)
        && (!query.machines.length || row.machineId !== null && query.machines.includes(row.machineId))
        && (!query.projects.length || row.projectKey !== null && query.projects.includes(row.projectKey))
        && (!query.sources.length || row.source !== null && query.sources.includes(row.source))
        && (query.execution === undefined || (row.sourceContext?.execution ?? 'unknown') === query.execution)
        && (!query.modelIds.length || query.modelIds.some(id =>
            (canonicalUsageModelPriceId(id) ?? 'unknown') === (canonicalUsageModelPriceId(row.modelId) ?? 'unknown')))
        && (!query.workspaceIds.length || row.workspaceId !== null && query.workspaceIds.includes(row.workspaceId))
        && (!query.backendModes.length || row.backendMode != null && query.backendModes.includes(row.backendMode)));
    // Compact accounting already applied the requested historical population
    // and dimensions. Its admitted turns have exactly the same authority as rows.
    const turns = (sessionMembership?.turns ?? admittedTurns)?.filter(turn => !selected || selected.has(turn.sessionId))
        ?? matching.flatMap(row => row.sessionId !== null && row.turnId !== null ? [{ sessionId: row.sessionId, turnId: row.turnId }] : []);
    const accountingWork = new Set(turns.map(turn => JSON.stringify([turn.sessionId, turn.turnId])));
    const accountingSessions = new Set([
        ...(sessionMembership?.sessionIds ?? []),
        ...matching.flatMap(row => row.sessionId === null ? [] : [row.sessionId]),
        ...turns.map(turn => turn.sessionId),
    ].filter(sessionId => !selected || selected.has(sessionId)));
    return { selected, needsAccountingMembership, requiresWorkMembership, accountingWork, accountingSessions, matching, matchesAgent };
}

/** Read demand and disclosed facts share the same historical membership owner. */
export function usageQueryNeedsSessionCandidates(query: UsageQuery): boolean {
    const membership = resolveAccountingWorkMembership(query);
    return membership.selected === null && !membership.needsAccountingMembership;
}

/** Retained detail is reusable only for the same proved historical Session and turn population. */
export function hasSameUsageQueryWorkEvidenceMembership(input: Readonly<{
    query: UsageQuery;
    contributions?: readonly UsageAnalyticsContribution[];
    previousContributions?: readonly UsageAnalyticsContribution[];
    admittedTurns?: readonly AdmittedUsageTurn[];
    previousAdmittedTurns?: readonly AdmittedUsageTurn[];
    sessionMembership?: AccountingSessionMembership;
    previousSessionMembership?: AccountingSessionMembership;
    normalizeAgentRoutingId?: NormalizeUsageAgentRoutingId;
}>): boolean {
    if (input.contributions === undefined && input.admittedTurns === undefined && input.sessionMembership === undefined
        || input.previousContributions === undefined && input.previousAdmittedTurns === undefined && input.previousSessionMembership === undefined) return false;
    if (input.contributions === input.previousContributions
        && input.admittedTurns === input.previousAdmittedTurns
        && input.sessionMembership === input.previousSessionMembership) return true;
    const current = resolveAccountingWorkMembership(input.query, input.contributions, input.admittedTurns, input.sessionMembership, 'all', input.normalizeAgentRoutingId);
    const previous = resolveAccountingWorkMembership(input.query, input.previousContributions, input.previousAdmittedTurns, input.previousSessionMembership, 'all', input.normalizeAgentRoutingId);
    return current.accountingWork.size === previous.accountingWork.size
        && [...current.accountingWork].every(workId => previous.accountingWork.has(workId))
        && current.accountingSessions.size === previous.accountingSessions.size
        && [...current.accountingSessions].every(sessionId => previous.accountingSessions.has(sessionId));
}

export function selectUsageQueryWorkEvidenceSessionIds(input: Readonly<{
    query: UsageQuery; sessions: readonly (Pick<OpenedUsageSession, 'id'> & Partial<OpenedUsageSession>)[];
    contributions?: readonly UsageAnalyticsContribution[];
    admittedTurns?: readonly AdmittedUsageTurn[];
    sessionMembership?: AccountingSessionMembership;
    normalizeAgentRoutingId?: NormalizeUsageAgentRoutingId;
    /** Finalize an already-discovered population using its opened lifecycle facts. */
    selectedSessionIds?: readonly string[];
}>): readonly string[] {
    // Discovery is provisional until opened lifecycle facts prove whether work
    // ever started. Archive state does not decide Usage membership.
    const unstarted = input.sessions.filter(session => {
        if (session.seq !== 0) return false;
        // Compact records retain the owner's derived lifecycle evidence instead
        // of the original turn list. Both representations decide the same fact.
        const saved = session.sessionTurns === undefined ? readCurrentUsageSessionWorkFactsV1(session)?.evidence : undefined;
        const noTurns = session.sessionTurns?.turns.length === 0
            || saved?.closedTurns?.length === 0 && !saved.facts?.length && !saved.permissions?.length;
        return noTurns && !session.stateEvidence?.permissions.length && !session.stateEvidence?.waits.length
            && !Object.keys(session.agentState?.requests ?? {}).length
            && !Object.keys(session.agentState?.completedRequests ?? {}).length;
    });
    if (input.selectedSessionIds && !unstarted.length) return input.selectedSessionIds;
    const membership = resolveAccountingWorkMembership(input.query, input.contributions, input.admittedTurns, input.sessionMembership,
        'all', input.normalizeAgentRoutingId);
    const empty = new Set(unstarted.filter(session => !membership.accountingSessions.has(session.id)).map(session => session.id));
    if (input.selectedSessionIds) return input.selectedSessionIds.filter(id => !empty.has(id));
    if (membership.needsAccountingMembership) return [...membership.accountingSessions];
    if (membership.selected) return [...membership.selected].filter(id => !empty.has(id));
    return [...new Set([...input.sessions.filter(session => !empty.has(session.id)).map(session => session.id),
        ...membership.matching.flatMap(row => row.sessionId === null ? [] : [row.sessionId]), ...membership.accountingSessions])];
}

export function projectUsageQueryWorkEvidence(input: Readonly<{
    query: UsageQuery; sessions: readonly OpenedUsageSession[];
    openedMessages?: ReadonlyMap<string, readonly OpenedUsageMessage[]>;
    sessionEvidence?: ReadonlyMap<string, UsageHowYouWorkDetailInput>;
    completeMessageSessionIds?: ReadonlySet<string>;
    contributions?: readonly UsageAnalyticsContribution[];
    admittedTurns?: readonly AdmittedUsageTurn[];
    sessionMembership?: AccountingSessionMembership;
    normalizeAgentRoutingId?: NormalizeUsageAgentRoutingId;
}>): UsageHowYouWorkDetailInput {
    const unknown = { status: 'unknown' as const };
    const { query } = input;
    const { selected, needsAccountingMembership, requiresWorkMembership, accountingWork, accountingSessions, matchesAgent } = resolveAccountingWorkMembership(
        query, input.contributions, input.admittedTurns, input.sessionMembership, 'detail', input.normalizeAgentRoutingId);
    if (needsAccountingMembership && accountingWork.size === 0) return unknown;
    const sessions = input.sessions.filter(session => (!selected || selected.has(session.id))
        && (!needsAccountingMembership || accountingSessions.has(session.id)));
    const sessionsById = new Map(sessions.map(session => [session.id, session]));
    if (!sessions.length) return unknown;
    const opened = sessions.map(session => input.sessionEvidence?.get(session.id) ?? projectSessionUsageWorkEvidence(session, input.openedMessages?.get(session.id),
        { messagesComplete: input.completeMessageSessionIds?.has(session.id) === true }));
    // Broad personal history admits every opened fact. Do not build an unused
    // work-id index or re-filter the entire corpus when one Session changes.
    const selectAdmittedWork = <T>(rows: T[], keep: (row: T) => boolean) => requiresWorkMembership ? rows.filter(keep) : rows;
    const facts = selectAdmittedWork(opened.flatMap(detail => detail.facts ?? []), fact => accountingWork.has(fact.workId)
        || !needsAccountingMembership && matchesAgent(fact.agentId)
        && (!query.machines.length || (fact.machineId !== null && query.machines.includes(fact.machineId))));
    const knownWork = new Set(requiresWorkMembership ? [...accountingWork, ...facts.map(fact => fact.workId)] : []);
    const permissions = selectAdmittedWork(opened.flatMap(detail => detail.permissions ?? []), fact => knownWork.has(fact.workId));
    const closedTurns = selectAdmittedWork(opened.flatMap(detail => detail.closedTurns ?? []), fact => knownWork.has(fact.workId));
    const collaborationSources = new Map<NonNullable<UsageHowYouWorkDetailInput['collaboration']>[number],
        NonNullable<UsageHowYouWorkDetailInput['collaboration']>[number]>();
    const collaboration = selectAdmittedWork(opened.flatMap(detail => {
        const resolved = projectUsagePrivateCollaborationSources(detail, sessionsById, needsAccountingMembership ? accountingWork : undefined);
        return (detail.collaboration ?? []).map((fact, index) => {
            collaborationSources.set(fact, resolved[index]!);
            return resolved[index]!;
        });
    }), fact => fact.workId !== null && knownWork.has(fact.workId));
    const acceptedInputs = selectAdmittedWork(opened.flatMap(detail => detail.acceptedInputs ?? []), fact => knownWork.has(fact.workId));
    const composition = selectAdmittedWork(opened.flatMap(detail => detail.coach?.composition ?? []), record =>
        record.turnId !== null && knownWork.has(JSON.stringify([record.sessionId, record.turnId])));
    const compactions = selectAdmittedWork(opened.flatMap(detail => detail.coach?.detail?.compactions ?? []), record =>
        record.turnId !== null && knownWork.has(JSON.stringify([record.sessionId, record.turnId])));
    const modelRequests = selectAdmittedWork(opened.flatMap(detail => detail.coach?.detail?.modelRequests ?? []), record =>
        knownWork.has(JSON.stringify([record.sessionId, record.turnId])));
    const mcpUsage = selectAdmittedWork(opened.flatMap(detail => detail.coach?.detail?.mcpUsage ?? []), record =>
        knownWork.has(JSON.stringify([record.sessionId, record.turnId])));
    const phaseEvents = selectAdmittedWork(opened.flatMap(detail => detail.phaseEvents ?? []), record =>
        record.turnId !== null && knownWork.has(JSON.stringify([record.sessionId, record.turnId])));
    if (opened.every(detail => detail.status === 'unknown')) return unknown;
    return retainUsagePrivateDetailPartitions({ status: 'partial',
        ...(opened.some(detail => detail.facts !== undefined) ? { facts } : {}),
        ...(opened.some(detail => detail.permissions !== undefined) ? { permissions } : {}),
        ...(opened.some(detail => detail.closedTurns !== undefined) ? { closedTurns } : {}),
        ...(opened.some(detail => detail.collaboration !== undefined) ? { collaboration } : {}),
        ...(opened.some(detail => detail.acceptedInputs !== undefined) ? { acceptedInputs } : {}),
        ...(opened.some(detail => detail.phaseEvents !== undefined) ? { phaseEvents } : {}),
        ...(opened.some(detail => detail.coach !== undefined) ? { coach: { composition, compositionCoverage: 'partial' as const, detail: { coverage: 'partial' as const, compactions, mcpUsage, modelRequests } } } : {}),
        activityAtMs: [...facts.filter(fact => fact.kind === 'busy').map(fact => fact.startMs), ...acceptedInputs.map(fact => fact.acceptedAtMs)] },
    opened, collaborationSources);
}

const timestamp = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Validate the real native record before extracting witnesses; never synthesize a reduced raw record. */
export function projectUsageSessionMessageProjection(message: OpenedUsageMessage): UsageSessionMessageProjection {
    const tools: UsageSessionMessageProjection['tools'][number][] = [];
    const sidechainIds: string[] = [];
    let nativeAgentId: string | null = null;
    let event: TranscriptRawAgentEventV1 | undefined;
    let eventId: string | undefined;
    const content = message.content;
    if (content && typeof content === 'object' && !Array.isArray(content) && 'role' in content
        && content.role === 'agent' && 'content' in content) {
        const record = TranscriptRawAgentRecordV1Schema.safeParse(content.content);
        if (record.success) {
            const raw = record.data;
            nativeAgentId = raw.type === 'output' ? 'claude' : raw.type === 'codex' ? 'codex' : raw.type === 'acp' ? raw.agentId : null;
            if ('sidechainId' in raw.data && typeof raw.data.sidechainId === 'string') sidechainIds.push(raw.data.sidechainId);
            if (raw.type === 'output' && 'parent_tool_use_id' in raw.data && typeof raw.data.parent_tool_use_id === 'string') {
                sidechainIds.push(raw.data.parent_tool_use_id);
            }
            if ((raw.type === 'codex' || raw.type === 'acp') && raw.data.type === 'tool-call'
                && typeof raw.data.callId === 'string' && typeof raw.data.name === 'string') {
                // A permission row repeats the id of the call it belongs to; only the call is a use of the tool.
                if (!('permission' in raw.data && raw.data.permission)) {
                    tools.push({ kind: 'call', id: raw.data.callId, name: raw.data.name, input: raw.data.input });
                }
            } else if ((raw.type === 'codex' || raw.type === 'acp') && (raw.data.type === 'tool-result' || raw.data.type === 'tool-call-result')
                && typeof raw.data.callId === 'string') {
                tools.push({ kind: 'result', id: raw.data.callId, name: '', result: raw.data.output });
            } else if (raw.type === 'output' && (raw.data.type === 'assistant' || raw.data.type === 'user')) {
                const assistant = 'message' in raw.data ? raw.data.message : null;
                const blocks = assistant && typeof assistant === 'object' && !Array.isArray(assistant)
                    && 'content' in assistant && Array.isArray(assistant.content) ? assistant.content : [];
                for (const block of blocks) {
                    if (block && typeof block === 'object' && block.type === 'tool_use' && 'id' in block && typeof block.id === 'string'
                        && 'name' in block && typeof block.name === 'string') {
                        tools.push({ kind: 'call', id: block.id, name: block.name, input: 'input' in block ? block.input : undefined });
                    } else if (block && typeof block === 'object' && block.type === 'tool_result' && 'tool_use_id' in block
                        && typeof block.tool_use_id === 'string') {
                        tools.push({ kind: 'result', id: block.tool_use_id, name: '', result: 'content' in block ? block.content : undefined });
                    }
                }
            }
            if (raw.type === 'event') {
                event = raw.data;
                eventId = raw.id;
            } else if (raw.type === 'acp' && raw.data.type === 'event') {
                const parsed = storedEventSchema.safeParse(raw.data.data);
                if (parsed.success) event = parsed.data;
            }
        }
    }
    return { id: message.id, ...(message.localId === undefined ? {} : { localId: message.localId }),
        ...(message.createdAt === undefined ? {} : { createdAt: message.createdAt }),
        ...(message.acceptedDelivery === undefined ? {} : { acceptedDelivery: message.acceptedDelivery }),
        nativeAgentId, sidechainIds, tools, ...(event === undefined ? {} : { event }), ...(eventId === undefined ? {} : { eventId }) };
}

function indexUnambiguousWitnesses<T, Key>(witnesses: Iterable<T>, readKey: (witness: T) => Key): ReadonlyMap<Key, T | null> {
    const index = new Map<Key, T | null>();
    for (const witness of witnesses) {
        const key = readKey(witness);
        index.set(key, index.has(key) ? null : witness);
    }
    return index;
}

function createSessionUsageWorkEvidenceFold(session: OpenedUsageSession, retained?: UsageSessionMessageEvidence) {
    const workId = (turnId: string | null) => JSON.stringify([session.id, turnId]);
    const acceptedInputs = [...(retained?.acceptedInputs ?? [])];
    const composition = new Map<string, UsagePromptComposition>(retained?.coach?.composition?.map(row => [row.evidenceId, row]));
    const compactions = new Map<string, UsageCoachCompactionFact>(retained?.coach?.detail?.compactions?.map(row => [row.evidenceId, row]));
    const mcpUsage = new Map<string, UsageMcpBindingUsage>(retained?.coach?.detail?.mcpUsage?.map(row => [row.evidenceId, row]));
    const phaseEvents = new Map<string, NonNullable<UsageHowYouWorkDetailInput['phaseEvents']>[number]>(retained?.phaseEvents?.map(row => [row.evidenceId, row]));
    let hasMessages = retained !== undefined;
    let hasAcceptedInputs = retained?.acceptedInputs !== undefined;
    let collaborationProjector: ReturnType<typeof createSessionUsageCollaborationProjector> | undefined;
    const getCollaboration = () => (collaborationProjector ??= createSessionUsageCollaborationProjector(session, retained?.collaboration));

    function appendProjections(messageProjections: readonly UsageSessionMessageProjection[]) {
        hasMessages = true;
        const seenInputs = new Set<string>();
        const collaborationTools: UsageCollaborationToolEvidence[] = [];
        const observedSidechainIds = new Set<string>();
        for (const message of messageProjections) {
            for (const sidechainId of message.sidechainIds) observedSidechainIds.add(sidechainId);
            const observedAtMs = timestamp(message.createdAt);
            for (const tool of message.tools) {
                collaborationTools.push({ id: tool.id, name: tool.name, input: tool.input, result: tool.result,
                    observedAtMs, nativeAgentId: message.nativeAgentId });
                if (tool.kind !== 'call' || observedAtMs === null) continue;
                const classification = resolveToolMutationClassification(tool.name, tool.input);
                const kind = classification === 'read_only' ? 'read' : classification === 'opaque_executor' ? 'execute'
                    : classification === 'container' ? 'delegate' : classification === null || classification === 'mutating_unknown'
                        ? 'unknown' : 'change';
                phaseEvents.set(tool.id, { evidenceId: tool.id, sessionId: session.id, turnId: null, observedAtMs,
                    kind, method: 'tool_classification' });
            }
            const event = message.event;
            if (event?.type === 'mcp-binding-usage' && event.usage.sessionId === session.id) {
                const usage = event.usage;
                mcpUsage.set(usage.evidenceId, usage);
            }
            if (event?.type === 'prompt-composition' && event.composition.sessionId === session.id) {
                const evidence = event.composition;
                composition.set(evidence.evidenceId, evidence);
            }
            if (event?.type === 'context-compaction') {
                const compaction = event;
                if (compaction.phase === 'completed' && observedAtMs !== null
                    && compaction.source !== undefined && compaction.source !== 'transcript-inference' && compaction.source !== 'user-command') {
                    const evidenceId = JSON.stringify([session.id, compaction.lifecycleId ?? compaction.agentEventId
                        ?? message.eventId ?? message.localId ?? message.id]);
                    compactions.set(evidenceId, { evidenceId, observedAtMs, sessionId: session.id,
                        turnId: compaction.turnId ?? null });
                }
            }
            const accepted = message.acceptedDelivery;
            if (!accepted || !message.localId || seenInputs.has(message.localId)) continue;
            seenInputs.add(message.localId);
            acceptedInputs.push({ inputId: message.localId, workId: workId(accepted.delivery.turnId),
                turnId: accepted.delivery.turnId, acceptedAtMs: accepted.acceptedAtMs, deliveryKind: accepted.delivery.kind });
        }
        hasAcceptedInputs ||= messageProjections.length === 0 || acceptedInputs.length > 0;
        getCollaboration().appendPage({ tools: collaborationTools, observedSidechainIds });
    }

    function joinTurnUsageWaits(
        turns: SessionTurnsProjectionV1['turns'],
        facts: UsageWorkIntervalFact[],
        permissions: UsageWorkPermissionFact[],
        machineId: string | null,
    ): boolean {
        let permissionIndex: Map<string, number> | undefined;
        let waitIndex: Map<string, number> | undefined;
        const key = (work: string, request: string) => JSON.stringify([work, request]);
        let witnessed = false;
        for (const turn of turns) {
            if (turn.usageWaits === undefined) continue;
            witnessed = true;
            const id = workId(turn.turnId);
            for (const wait of turn.usageWaits) {
                permissionIndex ??= new Map(permissions.map((row, index) => [key(row.workId, row.requestId), index]));
                const request = key(id, wait.requestId);
                const index = permissionIndex.get(request);
                if (index === undefined) {
                    permissionIndex.set(request, permissions.length);
                    permissions.push({ workId: id, requestId: wait.requestId, requestKind: wait.kind,
                        requestedAtMs: wait.requestedAt, decidedAtMs: wait.decidedAt, toolId: null, answeringClientCategory: null });
                } else {
                    const current = permissions[index]!;
                    permissions[index] = { ...current, requestedAtMs: current.requestedAtMs ?? wait.requestedAt,
                        decidedAtMs: current.decidedAtMs ?? wait.decidedAt };
                }

                waitIndex ??= new Map(facts.flatMap((row, position) => row.kind === 'permission_wait' || row.kind === 'user_wait'
                    ? [[key(row.workId, row.evidenceId), position] as const] : []));
                const position = waitIndex.get(request);
                if (position !== undefined) {
                    const current = facts[position]!;
                    if (current.endMs === null && wait.decidedAt !== null) facts[position] = { ...current, endMs: wait.decidedAt };
                } else if (wait.decidedAt !== null || turn.status === 'waiting') {
                    waitIndex.set(request, facts.length);
                    facts.push({ workId: id, evidenceId: wait.requestId, agentId: turn.agentId ?? null, machineId,
                        kind: wait.kind === 'user_action' ? 'user_wait' : 'permission_wait',
                        startMs: wait.requestedAt, endMs: wait.decidedAt });
                }
            }
        }
        return witnessed;
    }

    function finish(messagesComplete?: boolean): UsageHowYouWorkDetailInput {
        const turns = session.sessionTurns?.sessionId === session.id ? session.sessionTurns.turns : [];
        // A failed host carrier with neither a native turn ID nor elapsed time does not witness a run.
        const closedTurns = turns.filter(turn => turn.status !== 'failed' || turn.agentTurnId !== undefined
            || (turn.terminalAt !== undefined && turn.terminalAt > turn.startedAt))
            .map(turn => ({ workId: workId(turn.turnId), agentId: turn.agentId ?? null,
                startMs: turn.startedAt, endMs: timestamp(turn.terminalAt), status: turn.status }));
        const machineId = session.metadata?.machineId ?? null;
        if (!hasMessages) {
            const saved = readCurrentUsageSessionWorkFactsV1(session);
            // Older saved facts lack native turn provenance; use the current turn reader
            // for this population while retaining the other derived private evidence.
            if (saved) {
                if (session.sessionTurns?.sessionId !== session.id) return saved.evidence;
                const facts = [...(saved.evidence.facts ?? [])];
                const permissions = [...(saved.evidence.permissions ?? [])];
                return { ...saved.evidence, closedTurns,
                    ...(joinTurnUsageWaits(turns, facts, permissions, machineId) ? { facts, permissions } : {}) };
            }
        }
        const facts: NonNullable<UsageHowYouWorkDetailInput['facts']>[number][] = [];
        const permissions: UsageWorkPermissionFact[] = [];
        for (const turn of turns) {
            facts.push({ workId: workId(turn.turnId), evidenceId: turn.turnId, agentId: turn.agentId ?? null,
                machineId, kind: 'busy', startMs: turn.startedAt, endMs: timestamp(turn.terminalAt) });
        }
        const state = session.stateEvidence === undefined ? readUsageSessionStateEvidence(session)
            : { known: true, evidence: session.stateEvidence };
        permissions.push(...state.evidence.permissions);
        facts.push(...state.evidence.waits.map(fact => ({ ...fact, machineId })));
        const hasTurnWaits = joinTurnUsageWaits(turns, facts, permissions, machineId);
        const modelRequests: UsageCoachModelRequest[] = [];
        // A complete opened user/event page is necessary to exclude changed workloads.
        // Terminal completion measures response completion, not quality or native context equivalence.
        if (messagesComplete === true) {
            const acceptedByTurn = indexUnambiguousWitnesses(acceptedInputs, row => row.turnId);
            const compositionByInput = indexUnambiguousWitnesses(composition.values(), row => row.inputId);
            for (const turn of turns) {
                const terminalAt = timestamp(turn.terminalAt);
                if (turn.status !== 'completed' || terminalAt === null) continue;
                const accepted = acceptedByTurn.get(turn.turnId);
                if (accepted?.deliveryKind !== 'newTurn') continue;
                const record = compositionByInput.get(accepted.inputId);
                if (!record?.requestIdentity || record.boundary !== 'host_pre_dispatch' || record.deliveryKind !== 'newTurn'
                    || record.turnId !== null && record.turnId !== turn.turnId || record.observedAtMs > terminalAt) continue;
                const projected = UsageCoachModelRequestSchema.safeParse({ evidenceId: record.evidenceId,
                    observedAtMs: terminalAt, startedAtMs: turn.startedAt, sessionId: session.id,
                    turnId: turn.turnId, requestIdentity: record.requestIdentity });
                if (projected.success) modelRequests.push(projected.data);
            }
        }
        // The current retained snapshot/page is not proof of complete historical coverage.
        const hasFacts = session.sessionTurns?.sessionId === session.id || facts.length > 0;
        const hasPermissions = state.known || hasTurnWaits;
        const collaboration = getCollaboration().finish();
        return { status: hasFacts || hasPermissions || hasMessages || collaboration.length > 0 ? 'partial' : 'unknown',
            ...(hasFacts ? { facts } : {}), ...(hasPermissions ? { permissions } : {}),
            ...(hasFacts ? { closedTurns } : {}),
            ...(hasMessages || collaboration.length > 0 ? { collaboration } : {}),
            ...(hasAcceptedInputs ? { acceptedInputs: acceptedInputs.slice() } : {}),
            ...(hasMessages ? { phaseEvents: [...phaseEvents.values()] } : {}),
            ...(hasMessages ? { coach: { composition: [...composition.values()], compositionCoverage: 'partial' as const,
                detail: { coverage: 'partial' as const, compactions: [...compactions.values()], mcpUsage: [...mcpUsage.values()], modelRequests } } } : {}),
            activityAtMs: [...turns.map(turn => turn.startedAt), ...acceptedInputs.map(input => input.acceptedAtMs)] };
    }

    return { appendProjections, finish };
}

/** Fold opened transcript pages into content-free evidence, with page-local witness pairing. */
export function createSessionUsageWorkEvidenceProjector(session: OpenedUsageSession): Readonly<{
    appendPage: (messages: readonly OpenedUsageMessage[]) => void;
    finish: (messagesComplete: boolean) => UsageHowYouWorkDetailInput;
}> {
    const fold = createSessionUsageWorkEvidenceFold(session);
    return {
        appendPage: messages => fold.appendProjections(messages.map(projectUsageSessionMessageProjection)),
        finish: fold.finish,
    };
}

/** A bounded projection of opened canonical facts, never a Session lifecycle owner. */
export function projectSessionUsageWorkEvidence(
    session: OpenedUsageSession,
    messages?: readonly OpenedUsageMessage[],
    coverage: Readonly<{ messagesComplete?: boolean; messageEvidence?: UsageSessionMessageEvidence;
        messageProjections?: readonly UsageSessionMessageProjection[] }> = {},
): UsageHowYouWorkDetailInput {
    const fold = createSessionUsageWorkEvidenceFold(session, coverage.messageEvidence);
    const projections = coverage.messageProjections ?? messages?.map(projectUsageSessionMessageProjection);
    if (projections !== undefined) fold.appendProjections(projections);
    return fold.finish(coverage.messagesComplete);
}
