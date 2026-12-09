import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { isFollowDeliveryMutedV1, readPersistedFollowDeliveryMutesV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { compareSessionFollowFrontierProgressV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import type { SessionFollowPendingReceiversResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import type { SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveEffectiveSessionAccessForSessionsInTx } from '@/app/session/access/sessionAccess';
import { evaluateCurrentSessionContextPairsInTx } from '@/app/session/access/sessionContextInjection';
import { readStoredCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import { readCurrentSourceSessionFollowFrontier, readStoredSessionFollowFrontier,
    SESSION_FOLLOW_SOURCE_FRONTIER_SELECT } from '@/app/session/relations/sessionEdgeFrontier';
import { observeDiscussionFollowSourcesInTx } from './discussionFollowSource';
import type { DeliveryMuteCandidate } from './sessionDeliveryMuteService';
import type { observePendingSessionFollowForInactiveDestinationInTx } from './sessionFollowEdgeService';
import { sourceForSessionFollowEdgeV1 } from './sessionFollowSourceIdentity';
import { readPendingStalledSessionFollowSourcesByDestinationInTx } from './sessionFollowStalledRule';
import { readStoredPolicy } from './storedSessionFollowPolicy';

type ReceiverScope = Omit<Parameters<typeof observePendingSessionFollowForInactiveDestinationInTx>[1], 'destinationSessionId'>;

/**
 * Existing frontiers narrow discovery; machine custody, AccessKey bindings,
 * Session capabilities, pairwise disclosure, and stalled rules are batch-admitted
 * once across all placed destinations for this `(accountId, machineId, installationId)`.
 */
export async function readPendingFollowReceiversInTx(tx: Tx, input: ReceiverScope): Promise<SessionFollowPendingReceiversResponseV1> {
    const account = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
    if (!account || !isActiveHomeAccountStatus(account.status)) return { ok: true, v: 1, sessionIds: [] };
    const [edges, stalledByDestination] = await Promise.all([
        tx.sessionFollowEdge.findMany({
            where: { destinationSession: { accountId: input.accountId, archivedAt: null } },
            select: {
                sourceKey: true, sourceSessionId: true, sourceDiscussionId: true,
                sourceExecutionRunSessionId: true, sourceExecutionRunMachineId: true,
                sourceExecutionRunId: true, sourceWorkflowRunId: true,
                relation: true, policyJson: true,
                destinationSessionId: true, deliveredTranscriptSeq: true, deliveredReadyEventSeq: true,
                deliveredAgentStateVersion: true, deliveredTurnId: true, deliveredTurnStatus: true,
                destinationSession: {
                    select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true, deliveryMutes: true },
                },
                sourceSession: { select: { id: true, ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT, archivedAt: true } },
                sourceDiscussion: { select: { messageSeq: true, archivedAt: true } },
            },
        }),
        readPendingStalledSessionFollowSourcesByDestinationInTx(tx, { accountId: input.accountId }),
    ]);

    const candidates = new Set<string>(stalledByDestination.keys());
    const knownDestinations = new Map<string, Readonly<{
        id: string; accountId: string; archivedAt: Date | null; runtimeMachineTarget: unknown; deliveryMutes: string | null;
    }>>();
    const aheadSessionEdgesByDestination = new Map<string, Array<(typeof edges)[number] & { sourceSessionId: string; sourceSession: NonNullable<(typeof edges)[number]['sourceSession']> }>>();
    const hasAheadDiscussionByDestination = new Set<string>();

    for (const edge of edges) {
        if (edge.sourceSession?.archivedAt === null && compareSessionFollowFrontierProgressV1(
            readStoredSessionFollowFrontier(edge), readCurrentSourceSessionFollowFrontier(edge.sourceSession),
        ) === 'ahead') {
            candidates.add(edge.destinationSessionId);
            knownDestinations.set(edge.destinationSessionId, edge.destinationSession);
            if (edge.sourceSessionId !== null
                && (edge.relation === 'follower' || edge.relation === 'manager')
                && readStoredPolicy(edge.policyJson) !== null) {
                const source = sourceForSessionFollowEdgeV1(edge);
                if (source?.kind === 'session' && source.sessionId === edge.sourceSessionId) {
                    const list = aheadSessionEdgesByDestination.get(edge.destinationSessionId);
                    const typedEdge = edge as (typeof edges)[number] & {
                        sourceSessionId: string;
                        sourceSession: NonNullable<(typeof edges)[number]['sourceSession']>;
                    };
                    if (list) list.push(typedEdge);
                    else aheadSessionEdgesByDestination.set(edge.destinationSessionId, [typedEdge]);
                }
            }
        } else if (edge.sourceDiscussion?.archivedAt === null
            && edge.sourceDiscussion.messageSeq > edge.deliveredTranscriptSeq) {
            candidates.add(edge.destinationSessionId);
            knownDestinations.set(edge.destinationSessionId, edge.destinationSession);
            hasAheadDiscussionByDestination.add(edge.destinationSessionId);
        }
    }
    if (candidates.size === 0) return { ok: true, v: 1, sessionIds: [] };

    const unknownCandidates = [...candidates].filter(id => !knownDestinations.has(id));
    for (const ids of portableQueryChunks({ values: unknownCandidates, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.session.findMany({
            where: { id: { in: [...ids] }, accountId: input.accountId, archivedAt: null },
            select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true, deliveryMutes: true },
        });
        for (const row of rows) knownDestinations.set(row.id, row);
    }

    const placedCandidates: string[] = [];
    const storedTargetByDestination = new Map<string, SessionInputMachineTargetV1>();
    for (const destinationSessionId of candidates) {
        const row = knownDestinations.get(destinationSessionId);
        if (!row) continue;
        const target = readStoredCommittedSessionInputMachineTarget(row);
        if (target?.accountId === input.accountId
            && target.machineId === input.machineId
            && target.installationId === input.installationId) {
            placedCandidates.push(destinationSessionId);
            storedTargetByDestination.set(destinationSessionId, target);
        }
    }
    if (placedCandidates.length === 0) return { ok: true, v: 1, sessionIds: [] };

    // Admit the single (accountId, machineId, installationId) custody tuple and
    // current Home identity once across the entire reconnect cohort.
    const [machineAdmission, homeId] = await Promise.all([
        resolveMachineAdmissionInTx(tx, { actorAccountId: input.accountId, machineId: input.machineId }),
        readCurrentServerIdentityId(process.env, tx),
    ]);
    if (machineAdmission.kind !== 'admitted' || machineAdmission.installationId !== input.installationId || !homeId) {
        return { ok: true, v: 1, sessionIds: [] };
    }
    const homeMatchedCandidates = placedCandidates.filter(
        id => storedTargetByDestination.get(id)?.homeId === homeId,
    );
    if (homeMatchedCandidates.length === 0) return { ok: true, v: 1, sessionIds: [] };

    // Batch-verify AccessKey bindings and destination input capability once.
    const boundSessionIds = new Set<string>();
    for (const ids of portableQueryChunks({ values: homeMatchedCandidates, bindingsPerValue: 1, fixedBindings: 3 })) {
        const keys = await tx.accessKey.findMany({
            where: { accountId: input.accountId, machineId: input.machineId, sessionId: { in: [...ids] } },
            select: { sessionId: true },
        });
        for (const key of keys) boundSessionIds.add(key.sessionId);
    }
    const keyMatchedCandidates = homeMatchedCandidates.filter(id => boundSessionIds.has(id));
    if (keyMatchedCandidates.length === 0) return { ok: true, v: 1, sessionIds: [] };

    // Pre-collect candidate source session ids across key-matched destinations so
    // destination submitAgentInput and source readTranscript resolve in one access batch.
    const candidateSourceIdsForAccess = new Set<string>();
    for (const destinationSessionId of keyMatchedCandidates) {
        for (const edge of aheadSessionEdgesByDestination.get(destinationSessionId) ?? []) {
            candidateSourceIdsForAccess.add(edge.sourceSessionId);
        }
        for (const stalled of stalledByDestination.get(destinationSessionId) ?? []) {
            candidateSourceIdsForAccess.add(stalled.sourceSessionId);
        }
    }
    const sessionAccess = await resolveEffectiveSessionAccessForSessionsInTx(tx, {
        accountId: input.accountId,
        sessionIds: [...new Set([...keyMatchedCandidates, ...candidateSourceIdsForAccess])],
        authentication: input.authentication,
    });
    const admittedDestinations = keyMatchedCandidates.filter(
        id => sessionAccess.get(id)?.capabilities.submitAgentInput === true,
    );
    if (admittedDestinations.length === 0) return { ok: true, v: 1, sessionIds: [] };

    // Collect all unmuted ahead Session-edge and stalled-rule pairs across all
    // admitted destinations, then batch-verify pairwise context disclosure once.
    const pairKeySeen = new Set<string>();
    const candidatePairs: Array<Readonly<{ sourceSessionId: string; destinationSessionId: string }>> = [];
    const addCandidatePair = (sourceSessionId: string, destinationSessionId: string) => {
        if (sessionAccess.get(sourceSessionId)?.capabilities.readTranscript !== true) return;
        const key = `${sourceSessionId}\0${destinationSessionId}`;
        if (pairKeySeen.has(key)) return;
        pairKeySeen.add(key);
        candidatePairs.push({ sourceSessionId, destinationSessionId });
    };

    const parsedMuteScopesByDestination = new Map<string, ReturnType<typeof readPersistedFollowDeliveryMutesV1>>();
    for (const destinationSessionId of admittedDestinations) {
        const row = knownDestinations.get(destinationSessionId)!;
        const muteScopes = readPersistedFollowDeliveryMutesV1(row.deliveryMutes);
        parsedMuteScopesByDestination.set(destinationSessionId, muteScopes);
        if (muteScopes === null) continue;

        for (const edge of aheadSessionEdgesByDestination.get(destinationSessionId) ?? []) {
            const muted = isFollowDeliveryMutedV1(muteScopes, {
                senderSessionId: edge.sourceSessionId,
                source: { kind: 'session', sessionId: edge.sourceSessionId },
            });
            const delivered = readStoredSessionFollowFrontier(edge);
            const current = readCurrentSourceSessionFollowFrontier(edge.sourceSession);
            // Muted turn-only context has no Pending to settle and must not wake a host.
            const observed = muted && (current.turn?.status === 'stalled' || current.turn?.status === 'waiting')
                ? { ...current, turn: delivered.turn } : current;
            if (compareSessionFollowFrontierProgressV1(delivered, observed) === 'ahead') {
                addCandidatePair(edge.sourceSessionId, destinationSessionId);
            }
        }

        for (const stalled of stalledByDestination.get(destinationSessionId) ?? []) {
            if (isFollowDeliveryMutedV1(muteScopes, {
                senderSessionId: stalled.sourceSessionId,
                source: { kind: 'session', sessionId: stalled.sourceSessionId },
            }) || isFollowDeliveryMutedV1(muteScopes, {
                senderSessionId: stalled.sourceSessionId,
                source: { kind: 'rule', ruleId: stalled.ruleId },
            })) {
                continue;
            }
            addCandidatePair(stalled.sourceSessionId, destinationSessionId);
        }
    }

    const confirmedReceivers = new Set<string>();
    if (candidatePairs.length > 0) {
        const pairDecisions = await evaluateCurrentSessionContextPairsInTx(tx, candidatePairs);
        for (let i = 0; i < candidatePairs.length; i++) {
            if (pairDecisions[i]?.ok === true) {
                confirmedReceivers.add(candidatePairs[i]!.destinationSessionId);
            }
        }
    }

    // Only destinations not yet confirmed by Session or stalled-rule work that
    // actually have an ahead Discussion edge need Discussion observation.
    for (const destinationSessionId of admittedDestinations) {
        if (confirmedReceivers.has(destinationSessionId) || !hasAheadDiscussionByDestination.has(destinationSessionId)) {
            continue;
        }
        const muteScopes = parsedMuteScopesByDestination.get(destinationSessionId) ?? null;
        const readMuted = async (candidate: DeliveryMuteCandidate): Promise<boolean | null> =>
            muteScopes === null ? null : isFollowDeliveryMutedV1(muteScopes, candidate);
        const observations = await observeDiscussionFollowSourcesInTx(tx, {
            destinationSessionId,
            destinationRuntimeAccountId: input.accountId,
        }, readMuted);
        if (observations.length > 0) confirmedReceivers.add(destinationSessionId);
    }

    return { ok: true, v: 1, sessionIds: [...confirmedReceivers].sort() };
}

/** Reconnect is the natural recovery boundary; no new stored work marker is needed. */
export async function readPendingFollowReceivers(input: ReceiverScope): Promise<SessionFollowPendingReceiversResponseV1> {
    return inReadSnapshot(tx => readPendingFollowReceiversInTx(tx, input));
}
