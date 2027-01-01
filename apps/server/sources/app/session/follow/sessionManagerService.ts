import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { SessionManagerSetResultV1, SessionManagerOptionsV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { narrowWorkflowStepFollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/followPolicyEditorV1';
import { FollowPolicyV1Schema, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { resolveEffectiveSessionAccessForSessionsInTx, type EffectiveSessionAccess } from '@/app/session/access/sessionAccess';
import { mayInjectSessionContextInTx, mayInjectSessionContextForDestinationsInTx } from '@/app/session/access/sessionContextInjection';
import { acquireSessionManagerHomeFenceInTx } from './sessionManagerFence';
import { publishPendingManagerNoticesInTx } from './sessionManagerNotice';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { invalidateSessionRelationProjectionsInTx } from '../relations/sessionRelationChanges';
import { readCurrentSourceSessionFollowFrontier, SESSION_FOLLOW_SOURCE_FRONTIER_SELECT,
    writeSessionFollowFrontierColumns } from '../relations/sessionEdgeFrontier';
import { hasSessionFollowSessionSource, sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import { readUnsafeSessionFollowAccessEdgesInTx, type SessionFollowAccessEdge } from './sessionFollowAccessEdges';
import { readAccountFollowCreationPreferencesInTx } from './accountFollowCreationPreferences';

/** Reads the single current manager relation; membership grants no authority. */
export async function readSessionManagerInTx(tx: Tx, sessionId: string) {
    return tx.sessionFollowEdge.findUnique({ where: { managerSourceSessionId: sessionId, relation: 'manager' } });
}

/** Whether another person chose any lead on the way a question goes up from a worker to the lead that receives it. */
export async function isSessionManagerPathSetByAnotherPersonInTx(tx: Tx, workerSessionId: string, leadSessionId: string): Promise<boolean> {
    for (let sessionId = workerSessionId; sessionId !== leadSessionId;) {
        const edge = await readSessionManagerInTx(tx, sessionId);
        // A lead that changed since the question went up proves nothing, so the wake isn't the owner's.
        if (!edge || edge.setByAnotherPerson) return true;
        sessionId = edge.destinationSessionId;
    }
    return false;
}

async function readFinishedSessionManagerInTx(tx: Tx, sessionId: string) {
    const edge = await tx.sessionFollowEdge.findUnique({
        where: { managerSourceSessionId: sessionId, relation: 'manager' },
        select: { destinationSession: { select: { id: true, active: true, archivedAt: true } } },
    });
    const manager = edge?.destinationSession;
    if (!manager) return undefined;
    const state = manager.active && manager.archivedAt === null ? 'assigned' : 'offline';
    return { id: manager.id, state } as const;
}

/** Uses the committed Session presence verdict for the current reports-to receiver. */
export async function readSessionManagerFinishedReceiverInTx(tx: Tx, sessionId: string) {
    return (await readFinishedSessionManagerInTx(tx, sessionId))?.state;
}

/**
 * Whether the running lead answers to its person for a finished member. On another person's computer
 * a lead may run without that person's sign-in and then can't read the member. The lead's own record
 * doesn't say which, so its person is told as if it were offline.
 */
export async function readSessionManagerFinishedPersonRouteInTx(tx: Tx, sessionId: string) {
    const receiver = await readFinishedSessionManagerInTx(tx, sessionId);
    if (receiver?.state !== 'assigned') return receiver?.state;
    const manager = await tx.session.findUnique({
        where: { id: receiver.id },
        select: { id: true, accountId: true, runtimeMachineTarget: true },
    });
    const placement = manager && readRetainedSessionMachineBinding(manager);
    if (!placement) return receiver.state;
    const machine = await tx.machine.findUnique({ where: { id: placement.machineId }, select: { accountId: true } });
    return machine?.accountId === manager.accountId ? receiver.state : 'offline';
}

export interface SessionManagerSetInput {
    accountId: string;
    sessionId: string;
    managerSessionId: string | null;
    expectedManagerSessionId: string | null;
    /** The daemon acted as this Account for another person. */
    setByAnotherPerson?: boolean;
    /** How much the lead hears. Without it the Account's level for leads applies. */
    policy?: FollowPolicyV1;
    authentication: SessionAccessAuthentication;
}
export type SessionManagerSetResult = SessionManagerSetResultV1;

const SOURCE_SELECT = {
    ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT, id: true, updatedAt: true, archivedAt: true,
    originKind: true, originSessionId: true,
} as const;

function seedCurrentState(source: Parameters<typeof readCurrentSourceSessionFollowFrontier>[0]) {
    const current = readCurrentSourceSessionFollowFrontier(source);
    // No historical transcript. Leave the current state/terminal fact pending once.
    return writeSessionFollowFrontierColumns({
        ...current, readyEventSeq: Math.max(0, current.readyEventSeq - 1),
        agentStateVersion: Math.max(0, current.agentStateVersion - 1), turn: null,
    });
}

const forbidden = (reason: 'read' | 'input' | 'pairwise'): SessionManagerSetResult =>
    ({ ok: false, error: 'manager_forbidden', reason });

type ManagerAdmission = Readonly<{ ok: true }> | Extract<SessionManagerSetResult, { ok: false }>;

function evaluateManagerEndpointAdmission(accountActive: boolean, access: readonly (EffectiveSessionAccess | null | undefined)[],
    sessionId: string, managerSessionId: string | null): ManagerAdmission {
    if (!accountActive || access.some(value => value?.capabilities.readTranscript !== true)) return forbidden('read');
    // The worker is the first endpoint. Detach only needs read access to the observed lead.
    if (access.some((value, endpoint) => (endpoint === 0 || managerSessionId !== null)
        && value?.capabilities.submitAgentInput !== true)) return forbidden('input');
    if (managerSessionId === sessionId) return { ok: false, error: 'manager_cycle' };
    return { ok: true };
}

/** The same endpoint and pairwise owner serves read-only options and final mutation. */
async function readManagerAdmissionInTx(tx: Tx, input: Omit<SessionManagerSetInput, 'expectedManagerSessionId'>,
    existingManagerSessionId: string | null): Promise<ManagerAdmission> {
    const account = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
    if (account?.status !== 'active') return forbidden('read');
    const endpointIds = [...new Set([input.sessionId, ...(input.managerSessionId ? [input.managerSessionId]
        : existingManagerSessionId ? [existingManagerSessionId] : [])])];
    const accessBySessionId = await resolveEffectiveSessionAccessForSessionsInTx(tx, {
        accountId: input.accountId, sessionIds: endpointIds, authentication: input.authentication,
    });
    const access = endpointIds.map((sessionId) => accessBySessionId.get(sessionId));
    const endpoints = evaluateManagerEndpointAdmission(true, access, input.sessionId, input.managerSessionId);
    if (!endpoints.ok) return endpoints;
    if (input.managerSessionId !== null) {
        const pair = await mayInjectSessionContextInTx(tx, {
            configuringAccountId: input.accountId, sourceSessionId: input.sessionId,
            destinationSessionId: input.managerSessionId, authentication: input.authentication,
        });
        if (!pair.ok) return forbidden('pairwise');
    }
    return { ok: true };
}

async function managerWouldCycleInTx(tx: Tx, sessionId: string, managerSessionId: string): Promise<boolean> {
    return (await readManagerCyclesInTx(tx, sessionId, [managerSessionId])).has(managerSessionId);
}

/** Walk only candidate ancestry, sharing already-read ancestors across the page. */
async function readManagerCyclesInTx(tx: Tx, sessionId: string, managerSessionIds: readonly string[]): Promise<ReadonlySet<string>> {
    const parents = new Map<string, string | null>();
    let frontier = [...new Set(managerSessionIds)].filter(id => id !== sessionId);
    while (frontier.length > 0) {
        const edges: Array<{ sourceSessionId: string | null; destinationSessionId: string }> = [];
        for (const chunk of portableQueryChunks({ values: frontier, bindingsPerValue: 1, fixedBindings: 2 })) {
            edges.push(...await tx.sessionFollowEdge.findMany({
                where: { relation: 'manager', sourceSessionId: { in: [...chunk] } },
                select: { sourceSessionId: true, destinationSessionId: true },
            }));
        }
        for (const id of frontier) parents.set(id, null);
        for (const edge of edges.filter(hasSessionFollowSessionSource)) parents.set(edge.sourceSessionId, edge.destinationSessionId);
        frontier = [...new Set(edges.map(edge => edge.destinationSessionId))].filter(id => id !== sessionId && !parents.has(id));
    }
    const cycles = new Set<string>();
    for (const managerSessionId of managerSessionIds) {
        const visited = new Set([sessionId]);
        let ancestor: string | null = managerSessionId;
        while (ancestor !== null) {
            if (visited.has(ancestor)) { cycles.add(managerSessionId); break; }
            visited.add(ancestor);
            ancestor = parents.get(ancestor) ?? null;
        }
    }
    return cycles;
}

/** Reads only requested candidates; no grants, keys, runtime state or relation edges are written. */
export async function getSessionManagerOptions(input: Readonly<{
    accountId: string; sessionId: string; candidateSessionIds: readonly string[]; authentication: SessionAccessAuthentication;
}>): Promise<SessionManagerOptionsV1> {
    return captureReadSnapshot<SessionManagerOptionsV1>(async (tx) => {
        const candidateIds = [...new Set(input.candidateSessionIds)];
        const account = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
        const existing = await readSessionManagerInTx(tx, input.sessionId);
        const accountActive = account?.status === 'active';
        const accessSessionIds = [...new Set([
            input.sessionId,
            ...(existing ? [existing.destinationSessionId] : []),
            ...candidateIds,
        ])];
        const access = accountActive
            ? await resolveEffectiveSessionAccessForSessionsInTx(tx, {
                accountId: input.accountId,
                sessionIds: accessSessionIds,
                authentication: input.authentication,
            })
            : new Map<string, EffectiveSessionAccess>();
        const sourceAccess = access.get(input.sessionId);
        const lead = existing && sourceAccess?.capabilities.readTranscript === true
            ? access.get(existing.destinationSessionId) : null;
        const currentManagerSessionId = existing && lead?.capabilities.readTranscript === true ? existing.destinationSessionId : null;
        const admissions = new Map<string, ManagerAdmission>();
        const pairCandidates: string[] = [];
        for (const id of candidateIds) {
            const admission = evaluateManagerEndpointAdmission(accountActive, [sourceAccess, access.get(id)], input.sessionId, id);
            admissions.set(id, admission);
            if (admission.ok) pairCandidates.push(id);
        }
        if (pairCandidates.length > 0) {
            const pairs = await mayInjectSessionContextForDestinationsInTx(tx, {
                configuringAccountId: input.accountId, sourceSessionId: input.sessionId,
                destinationSessionIds: pairCandidates, authentication: input.authentication,
            });
            for (const id of pairCandidates) if (!pairs.get(id)?.ok) admissions.set(id, forbidden('pairwise'));
        }
        const okCandidateIds = [...admissions].filter(([, admission]) => admission.ok).map(([id]) => id);
        const cycles = okCandidateIds.length > 0
            ? await readManagerCyclesInTx(tx, input.sessionId, okCandidateIds)
            : new Set<string>();
        const candidates: SessionManagerOptionsV1['candidates'] = [];
        for (const sessionId of candidateIds) {
            const admission = admissions.get(sessionId)!;
            if (!admission.ok) {
                candidates.push({ sessionId, allowed: false,
                    reason: admission.error === 'manager_forbidden' ? admission.reason : 'cycle' });
            } else if (cycles.has(sessionId)) {
                candidates.push({ sessionId, allowed: false, reason: 'cycle' });
            } else {
                candidates.push({ sessionId, allowed: true });
            }
        }
        return { sessionId: input.sessionId, currentManagerSessionId, candidates };
    });
}

async function lockManagerEndpointsInTx(tx: Tx, input: SessionManagerSetInput) {
    await acquireSessionAccountCursorLocksInTx(tx, [input.sessionId,
        ...(input.expectedManagerSessionId ? [input.expectedManagerSessionId] : []),
        ...(input.managerSessionId ? [input.managerSessionId] : [])]);
}

async function mutateSessionManagerInTx(
    tx: Tx, input: SessionManagerSetInput, birth?: Readonly<{ requestedManagerSessionId: string | null }>,
): Promise<SessionManagerSetResult> {
    const child = await tx.session.findUnique({ where: { id: input.sessionId }, select: withSessionContentSelect(SOURCE_SELECT) }).then(decodeSessionStoredContent);
    if (!child) return forbidden('read');
    const existing = await readSessionManagerInTx(tx, input.sessionId);
    const admission = await readManagerAdmissionInTx(tx, input, existing?.destinationSessionId ?? null);
    if (!admission.ok) return admission;
    if ((existing?.destinationSessionId ?? null) !== input.expectedManagerSessionId) return { ok: false, error: 'manager_cas_conflict' };
    if ((existing?.destinationSessionId ?? null) === input.managerSessionId) {
        return existing
            ? { ok: true, sessionId: input.sessionId, managerSessionId: existing.destinationSessionId, attachedAt: existing.attachedAt.getTime() }
            : { ok: true, sessionId: input.sessionId, managerSessionId: null, attachedAt: null };
    }
    if (!birth && input.managerSessionId !== null && await managerWouldCycleInTx(tx, input.sessionId, input.managerSessionId)) return { ok: false, error: 'manager_cycle' };
    // The Session's existing projection timestamp also separates detach/reattach
    // in one clock tick; no relation incarnation or historical tombstone is added.
    const changedAt = new Date(Math.max(Date.now(), child.updatedAt.getTime() + 1, (existing?.attachedAt.getTime() ?? -1) + 1));
    // Fresh creation publishes the row returned by its constructor. It has no
    // previous attachment to separate and must not make that publication stale.
    if (!birth) await tx.session.update({ where: { id: input.sessionId }, data: { updatedAt: changedAt }, select: { id: true } });
    if (input.managerSessionId === null) {
        await tx.sessionFollowEdge.deleteMany({ where: { relation: 'manager', sourceSessionId: input.sessionId } });
    } else {
        const selectedPolicy = input.policy ?? (await readAccountFollowCreationPreferencesInTx(tx, input.accountId)).managerPolicy;
        const policy = birth && child.originKind === 'run_step' && child.originSessionId === birth.requestedManagerSessionId
            ? narrowWorkflowStepFollowPolicyV1(selectedPolicy)
            : selectedPolicy;
        const policyJson = JSON.stringify(FollowPolicyV1Schema.parse(policy));
        const lead = await tx.session.findUniqueOrThrow({ where: { id: input.managerSessionId }, select: { accountId: true } });
        const setByAnotherPerson = input.setByAnotherPerson === true || input.accountId !== lead.accountId;
        await tx.sessionFollowEdge.upsert({
            where: { managerSourceSessionId: input.sessionId },
            create: { relation: 'manager', sourceSessionId: input.sessionId, managerSourceSessionId: input.sessionId,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: input.sessionId }),
                policyJson, setByAnotherPerson,
                destinationSessionId: input.managerSessionId, attachedAt: changedAt, ...seedCurrentState(child) },
            update: { destinationSessionId: input.managerSessionId, attachedAt: changedAt, policyJson, setByAnotherPerson, ...seedCurrentState(child) },
            select: { sourceKey: true },
        });
    }
    await publishPendingManagerNoticesInTx(tx, [input.sessionId]);
    await invalidateSessionRelationProjectionsInTx(tx, [input.sessionId,
        ...(existing ? [existing.destinationSessionId] : []), ...(input.managerSessionId ? [input.managerSessionId] : [])]);
    return input.managerSessionId === null
        ? { ok: true, sessionId: input.sessionId, managerSessionId: null, attachedAt: null }
        : { ok: true, sessionId: input.sessionId, managerSessionId: input.managerSessionId, attachedAt: changedAt.getTime() };
}

export async function setSessionManagerInTx(tx: Tx, input: SessionManagerSetInput): Promise<SessionManagerSetResult> {
    // Every existing-child mutation takes the Home fence before *any* read.
    await acquireSessionManagerHomeFenceInTx(tx);
    await lockManagerEndpointsInTx(tx, input);
    return mutateSessionManagerInTx(tx, input);
}
export async function setSessionManager(input: SessionManagerSetInput): Promise<SessionManagerSetResult> {
    // The Home graph fence and ordered Account audience fence precede admission;
    // a queued Account publisher must not invalidate a Serializable snapshot.
    return inTx((tx) => setSessionManagerInTx(tx, input));
}
export async function attachCreatedSessionManagerInTx(
    tx: Tx, input: Omit<SessionManagerSetInput, 'expectedManagerSessionId'>, workflowManagerSessionId?: string,
): Promise<SessionManagerSetResult> {
    const attachment = { ...input, managerSessionId: workflowManagerSessionId ?? input.managerSessionId, expectedManagerSessionId: null };
    await lockManagerEndpointsInTx(tx, attachment);
    return mutateSessionManagerInTx(tx, attachment, { requestedManagerSessionId: input.managerSessionId });
}

/** Capture the existing step edges and their publication audience under the existing manager mutation fence. */
export async function prepareWorkflowStepManagerHandoverInTx(tx: Tx, input: Readonly<{
    accountId: string; runId: string; expectedRecipientSessionId: string; recipientSessionId: string;
    authentication: SessionAccessAuthentication;
}>) {
    const { accountId, runId, expectedRecipientSessionId, recipientSessionId, authentication } = input;
    await acquireSessionManagerHomeFenceInTx(tx);
    const edges = expectedRecipientSessionId === recipientSessionId ? [] : await tx.sessionFollowEdge.findMany({
        where: { relation: 'manager', destinationSessionId: expectedRecipientSessionId,
            sourceSession: { accountId, originKind: 'run_step', originRunId: runId } },
        select: { sourceSessionId: true, policyJson: true, setByAnotherPerson: true },
        orderBy: { sourceSessionId: 'asc' },
    });
    const steps = edges.filter(hasSessionFollowSessionSource);
    await acquireSessionAccountCursorLocksInTx(tx, [
        expectedRecipientSessionId, recipientSessionId, ...steps.map(step => step.sourceSessionId),
    ], [accountId]);

    return async () => {
        for (const step of steps) {
            const result = await mutateSessionManagerInTx(tx, {
                accountId, sessionId: step.sourceSessionId, managerSessionId: recipientSessionId,
                expectedManagerSessionId: expectedRecipientSessionId, authentication,
                policy: FollowPolicyV1Schema.parse(JSON.parse(step.policyJson)),
                setByAnotherPerson: step.setByAnotherPerson,
            });
            if (!result.ok) return result;
        }
        return null;
    };
}
export async function removeUnsafeSessionManagerEdgesForAccessChangeInTx(tx: Tx, input: Readonly<{ sessionId: string }>): Promise<number> {
    const { managers } = await readUnsafeSessionFollowAccessEdgesInTx(tx, [input.sessionId], 'manager');
    return removeUnsafeSessionManagerEdgesInTx(tx, managers);
}

export async function removeUnsafeSessionManagerEdgesInTx(tx: Tx, unsafeEdges: readonly SessionFollowAccessEdge[]): Promise<number> {
    if (unsafeEdges.length === 0) return 0;
    let removed = 0;
    for (const chunk of portableQueryChunks({ values: unsafeEdges, bindingsPerValue: 2, fixedBindings: 1 })) {
        const deleted = await tx.sessionFollowEdge.deleteMany({
            where: {
                relation: 'manager',
                OR: chunk.map(edge => ({
                    sourceSessionId: edge.sourceSessionId,
                    destinationSessionId: edge.destinationSessionId,
                })),
            },
        });
        removed += deleted.count;
    }
    if (removed === 0) return 0;
    const detachedChildren = unsafeEdges.map(edge => edge.sourceSessionId);
    const affected = new Set<string>();
    for (const edge of unsafeEdges) {
        affected.add(edge.sourceSessionId);
        affected.add(edge.destinationSessionId);
    }
    await publishPendingManagerNoticesInTx(tx, detachedChildren);
    await invalidateSessionRelationProjectionsInTx(tx, affected);
    return removed;
}

export async function applySessionArchiveTransitionToManagerInTx(tx: Tx, input: Readonly<{ sessionId: string; wasArchived: boolean; isArchived: boolean }>): Promise<void> {
    if (input.wasArchived === input.isArchived) return;
    const edges = await tx.sessionFollowEdge.findMany({ where: { relation: 'manager', OR: [{ sourceSessionId: input.sessionId }, { destinationSessionId: input.sessionId }] },
        select: { sourceSessionId: true, destinationSessionId: true, attachedAt: true } });
    const sessionEdges = edges.filter(hasSessionFollowSessionSource);
    if (!input.isArchived && sessionEdges.length > 0) {
        const endpointIds = [...new Set(sessionEdges.flatMap(edge => [edge.sourceSessionId, edge.destinationSessionId]))];
        const sessionsById = new Map<string, Parameters<typeof readCurrentSourceSessionFollowFrontier>[0] & { id: string; archivedAt: Date | null }>();
        for (const ids of portableQueryChunks({ values: endpointIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.session.findMany({
                where: { id: { in: [...ids] } },
                select: withSessionContentSelect(SOURCE_SELECT),
            }).then(decodeSessionStoredContent);
            for (const row of rows) sessionsById.set(row.id, row);
        }
        const groupedUpdates = new Map<string, {
            data: ReturnType<typeof seedCurrentState>;
            edges: Array<{ sourceSessionId: string; destinationSessionId: string; attachedAt: Date }>;
        }>();
        for (const edge of sessionEdges) {
            const child = sessionsById.get(edge.sourceSessionId);
            const lead = sessionsById.get(edge.destinationSessionId);
            if (!child || !lead || child.archivedAt !== null || lead.archivedAt !== null) continue;
            const data = seedCurrentState(child);
            const key = JSON.stringify([
                data.deliveredTranscriptSeq,
                data.deliveredReadyEventSeq,
                data.deliveredAgentStateVersion,
                data.deliveredTurnId,
                data.deliveredTurnStatus,
            ]);
            const group = groupedUpdates.get(key);
            if (group) group.edges.push(edge);
            else groupedUpdates.set(key, { data, edges: [edge] });
        }
        for (const { data, edges: groupEdges } of groupedUpdates.values()) {
            for (const chunk of portableQueryChunks({ values: groupEdges, bindingsPerValue: 3, fixedBindings: 6 })) {
                await tx.sessionFollowEdge.updateMany({
                    where: chunk.length === 1
                        ? {
                            relation: 'manager',
                            sourceSessionId: chunk[0]!.sourceSessionId,
                            destinationSessionId: chunk[0]!.destinationSessionId,
                            attachedAt: chunk[0]!.attachedAt,
                        }
                        : {
                            relation: 'manager',
                            OR: chunk.map(edge => ({
                                sourceSessionId: edge.sourceSessionId,
                                destinationSessionId: edge.destinationSessionId,
                                attachedAt: edge.attachedAt,
                            })),
                        },
                    data,
                });
            }
        }
    }
    await invalidateSessionRelationProjectionsInTx(tx, sessionEdges.flatMap((edge) => [edge.sourceSessionId, edge.destinationSessionId]));
}

export async function invalidateSessionManagerForSessionDeleteInTx(
    tx: Tx,
    input: Readonly<{
        sessionId: string;
        prefetchedEdges?: readonly Readonly<{ sourceSessionId: string | null; destinationSessionId: string }>[];
    }>,
): Promise<void> {
    const edges = input.prefetchedEdges ?? await tx.sessionFollowEdge.findMany({ where: { relation: 'manager', OR: [{ sourceSessionId: input.sessionId }, { destinationSessionId: input.sessionId }] },
        select: { sourceSessionId: true, destinationSessionId: true } });
    if (edges.length === 0) return;
    await publishPendingManagerNoticesInTx(tx, edges.filter(hasSessionFollowSessionSource)
        .filter(edge => edge.destinationSessionId === input.sessionId && edge.sourceSessionId !== input.sessionId)
        .map(edge => edge.sourceSessionId));
    await invalidateSessionRelationProjectionsInTx(tx, edges.filter(hasSessionFollowSessionSource).flatMap((edge) => [edge.sourceSessionId, edge.destinationSessionId]).filter((id) => id !== input.sessionId));
}
