import { isDeepStrictEqual } from 'node:util';
import type { FollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { deriveSessionFollowInputLocalIdV1, deriveSessionFollowOriginalOccurrenceKeyV1, resolveExecutionRunFollowOccurrenceV1, type RunFollowOriginalV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { FollowSourceRelationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import { isPendingDeliveryRetainedResolutionV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import type { Fastify } from '@/app/api/types';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { hasCanonicalFollowProviderInputAcceptanceInTx } from './providerInputAcceptance';
import { isExecutionRunFollowFrontierWitnessCurrentInTx, readCurrentExecutionRunFollowSource, type ExecutionRunFollowFrontierWitness } from './executionRunFollowSource';
import { sourceForSessionFollowEdgeV1, sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import { readStoredPolicy } from './storedSessionFollowPolicy';

export interface SessionFollowProjectionEdge {
    readonly sourceKey: string;
    readonly destinationSessionId: string;
    readonly policyJson: string;
    readonly deliveredTranscriptSeq: number;
    readonly deliveredWorkflowRunRevision: number | null;
    readonly deliveredExecutionRunTerminalEventId: string | null;
    readonly sourceSessionId: string | null;
    readonly sourceDiscussionId: string | null;
    readonly sourceExecutionRunSessionId: string | null;
    readonly sourceExecutionRunMachineId?: string | null;
    readonly sourceExecutionRunId: string | null;
    readonly sourceWorkflowRunId: string | null;
}

/** Same original/progress decision for route delivery and the public pending fact. */
export async function hasPendingRunFollowOccurrenceInTx(tx: Tx, edge: Pick<SessionFollowProjectionEdge,
    'destinationSessionId' | 'deliveredExecutionRunTerminalEventId' | 'deliveredWorkflowRunRevision'>,
    original: RunFollowOriginalV1): Promise<boolean> {
    if ('terminalEventId' in original) return edge.deliveredExecutionRunTerminalEventId !== original.terminalEventId;
    if ('revision' in original) return (edge.deliveredWorkflowRunRevision ?? 0) < original.revision;
    if ('permissionRequests' in original) {
        // Permission originals have no terminal cursor. The same retained mute
        // decision ends their demand without claiming provider acceptance.
        const pending = await tx.sessionPendingMessage.findUnique({ where: { sessionId_localId: {
            sessionId: edge.destinationSessionId,
            localId: deriveSessionFollowInputLocalIdV1({ destinationSessionId: edge.destinationSessionId, original }),
        } }, select: { status: true, discardedReason: true } });
        if (pending?.status === 'discarded' && pending.discardedReason === 'session_input_muted'
            || isPendingDeliveryRetainedResolutionV1(pending)) return false;
        const acceptedFollowOriginalKey = deriveSessionFollowOriginalOccurrenceKeyV1(original);
        const accepted = await tx.sessionMessage.findFirst({ where: { sessionId: edge.destinationSessionId,
            acceptedFollowOriginalKey }, select: { localId: true, seq: true } });
        return !(accepted?.localId && await hasCanonicalFollowProviderInputAcceptanceInTx(tx, {
            destinationSessionId: edge.destinationSessionId, localInputId: accepted.localId,
            userMessageSeq: accepted.seq, requireProviderAccepted: true,
        }));
    }
    return false; // Ready outputs have personal one-shot custody, never a Session edge.
}

/** No network IO under a database snapshot. Probe only already-authorized, selected rows, once per exact Run. */
export async function readExecutionRunFollowProjectionFrontiers(input: Readonly<{
    app?: Pick<Fastify, 'forwardRpcForUser'>;
    accountId: string;
    authentication: SessionAccessAuthentication;
    sources: readonly FollowSourceRelationV1[];
}>): Promise<Map<string, ExecutionRunFollowFrontierWitness>> {
    const frontiers = new Map<string, ExecutionRunFollowFrontierWitness>();
    const app = input.app;
    if (!app) return frontiers;
    const sources = new Map(input.sources.flatMap(row => 'source' in row && row.source.kind === 'execution_run'
        && row.deliveryState !== 'paused_archived' ? [[sourceKeyForSessionFollowSourceV1(row.source), row.source] as const] : []));
    await Promise.all([...sources].map(async ([key, source]) => {
        const result = await readCurrentExecutionRunFollowSource({ app, accountId: input.accountId,
            authentication: input.authentication, ...source });
        if (result.ok) frontiers.set(key, result.value);
    }));
    return frontiers;
}

/** Finite reads carry their admitted RPC witness; receipt lookups settle only the exact original. */
export async function readAdmittedExecutionRunFollowProjectionInTx(tx: Tx, edge: SessionFollowProjectionEdge,
    frontier: ExecutionRunFollowFrontierWitness | undefined): Promise<Readonly<{
        sourceAvailability: 'available' | 'unavailable'; hasPendingUpdates: boolean | null;
    }>> {
    const source = sourceForSessionFollowEdgeV1(edge);
    if (!frontier || source?.kind !== 'execution_run' || !isDeepStrictEqual(frontier.source, source))
        return { sourceAvailability: 'unavailable', hasPendingUpdates: null };
    const occurrence = resolveExecutionRunFollowOccurrenceV1({ ...frontier, ...source });
    const pending = occurrence ? await hasPendingRunFollowOccurrenceInTx(tx, edge, occurrence.original)
        : frontier.status === 'running' && frontier.attention === undefined ? false : null;
    return { sourceAvailability: 'available', hasPendingUpdates: pending };
}

export type PreloadedOtherFollowSourceState = Readonly<{
    discussionsById?: ReadonlyMap<string, Readonly<{ archivedAt: Date | null; messageSeq: number }>>;
    workflowRunsById?: ReadonlyMap<string, Readonly<{ workflowCustodyState: string | null; revision: number }>>;
}>;

/** Batch-load non-Session projection metadata once via portable chunks (serial inside tx). */
export async function loadOtherFollowSourceProjectionStateInTx(
    tx: Tx,
    sources: readonly Exclude<FollowSourceRefV1, { kind: 'rule' | 'session' }>[],
): Promise<PreloadedOtherFollowSourceState> {
    const discussionIds = new Set<string>();
    const workflowRunIds = new Set<string>();
    for (const source of sources) {
        if (source.kind === 'discussion') discussionIds.add(source.discussionId);
        else if (source.kind === 'workflow_run') workflowRunIds.add(source.runId);
    }
    const discussionsById = new Map<string, Readonly<{ archivedAt: Date | null; messageSeq: number }>>();
    if (discussionIds.size > 0) {
        for (const ids of portableQueryChunks({ values: [...discussionIds], bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.discussion.findMany({
                where: { id: { in: [...ids] } },
                select: { id: true, archivedAt: true, messageSeq: true },
            });
            for (const row of rows) {
                discussionsById.set(row.id, { archivedAt: row.archivedAt, messageSeq: row.messageSeq });
            }
        }
    }
    const workflowRunsById = new Map<string, Readonly<{ workflowCustodyState: string | null; revision: number }>>();
    if (workflowRunIds.size > 0) {
        for (const ids of portableQueryChunks({ values: [...workflowRunIds], bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.automationRun.findMany({
                where: { id: { in: [...ids] } },
                select: { id: true, workflowCustodyState: true, revision: true },
            });
            for (const row of rows) {
                workflowRunsById.set(row.id, { workflowCustodyState: row.workflowCustodyState, revision: row.revision });
            }
        }
    }
    return { discussionsById, workflowRunsById };
}

/** One content-free projection for public set/get/list and reverse inspection. */
export async function projectOtherFollowSourceInTx(
    tx: Tx,
    edge: SessionFollowProjectionEdge,
    destinationArchived: boolean,
    executionRunFrontier?: ExecutionRunFollowFrontierWitness,
    preloaded?: PreloadedOtherFollowSourceState,
): Promise<FollowSourceRelationV1 | null> {
    const source = sourceForSessionFollowEdgeV1(edge);
    if (!source || source.kind === 'session') return null;
    const policy = readStoredPolicy(edge.policyJson);
    if (!policy) return null;
    let available = false;
    let pending: boolean | null = null;
    let archived = false;
    if (source.kind === 'discussion') {
        const row = preloaded?.discussionsById !== undefined
            ? (preloaded.discussionsById.get(source.discussionId) ?? null)
            : await tx.discussion.findUnique({ where: { id: source.discussionId },
                select: { archivedAt: true, messageSeq: true } });
        available = row !== null;
        archived = row?.archivedAt != null;
        pending = row ? row.messageSeq > edge.deliveredTranscriptSeq : null;
    } else if (source.kind === 'workflow_run') {
        const row = preloaded?.workflowRunsById !== undefined
            ? (preloaded.workflowRunsById.get(source.runId) ?? null)
            : await tx.automationRun.findUnique({ where: { id: source.runId },
                select: { workflowCustodyState: true, revision: true } });
        available = row?.workflowCustodyState !== null && row !== null;
        pending = available && row && edge.deliveredWorkflowRunRevision !== null
            ? row.revision > edge.deliveredWorkflowRunRevision : null;
    } else if (executionRunFrontier && isDeepStrictEqual(executionRunFrontier.source, source)
        && await isExecutionRunFollowFrontierWitnessCurrentInTx(tx, executionRunFrontier)) {
        const projection = await readAdmittedExecutionRunFollowProjectionInTx(tx, edge, executionRunFrontier);
        available = projection.sourceAvailability === 'available';
        pending = projection.hasPendingUpdates;
    }
    return { source, destinationSessionId: edge.destinationSessionId, policy,
        relation: 'follower', deliveryState: destinationArchived || archived ? 'paused_archived' : 'eligible',
        sourceAvailability: available ? 'available' : 'unavailable', hasPendingUpdates: pending };
}
