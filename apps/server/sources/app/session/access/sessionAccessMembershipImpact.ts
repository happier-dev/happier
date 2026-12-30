import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { Tx } from "@/storage/inTx";
import { resolveStructuralSessionAccessForSessionsInTx, type EffectiveSessionAccess } from "./sessionAccess";
import { acquireSessionAccessTransitionCursorLocksInTx, applySessionAccessTransitionsEffectsInTx, resolveAccessTransitionProjectionSessionIdsInTx } from "./sessionAccessTransitionEffects";
import { readSessionAccountCursorAudienceInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";

export type SessionAccessMembershipChange =
    | Readonly<{ kind: "teamMembership" | "teamRole"; teamId: string }>
    | Readonly<{ kind: "teamGroupMembership"; teamId: string; teamGroupIds: readonly string[] }>;


const captured = Symbol("Session access membership impact");
/** Transaction-local before-state; never persisted or accepted from a client. */
export interface SessionAccessMembershipImpact {
    readonly [captured]: {
        tx: Tx;
        readonly accountId: string;
        readonly sessions: ReadonlyMap<string, EffectiveSessionAccess | null>;
    };
}


/** Seek the grant indexes first; correlated OR predicates on Session scan the Home. */
export async function readSessionAccessMembershipChangeSessionIdsInTx(
    tx: Tx, changes: readonly SessionAccessMembershipChange[],
): Promise<string[]> {
    const sessionIds = new Set<string>();
    const teamGrantTeamIds = new Set<string>();
    const allGroupsTeamIds = new Set<string>();
    const explicitGroupIdsByTeam = new Map<string, Set<string>>();

    for (const change of changes) {
        if (change.kind !== "teamGroupMembership") teamGrantTeamIds.add(change.teamId);
        if (change.kind === "teamMembership") {
            allGroupsTeamIds.add(change.teamId);
        } else if (change.kind === "teamGroupMembership") {
            let groupIds = explicitGroupIdsByTeam.get(change.teamId);
            if (!groupIds) {
                groupIds = new Set<string>();
                explicitGroupIdsByTeam.set(change.teamId, groupIds);
            }
            for (const groupId of change.teamGroupIds) groupIds.add(groupId);
        }
    }

    for (const ids of portableQueryChunks({ values: [...teamGrantTeamIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const grants = await tx.sessionGrant.findMany({
            where: { principalKind: "team", teamId: { in: [...ids] } },
            select: { sessionId: true },
        });
        for (const grant of grants) sessionIds.add(grant.sessionId);
    }

    const groupIds = new Set<string>();
    for (const ids of portableQueryChunks({ values: [...allGroupsTeamIds], bindingsPerValue: 1 })) {
        const groups = await tx.teamGroup.findMany({
            where: { teamId: { in: [...ids] } },
            select: { id: true },
        });
        for (const group of groups) groupIds.add(group.id);
    }

    const remainingExplicitGroupIds = new Set<string>();
    for (const [teamId, teamGroupIds] of explicitGroupIdsByTeam) {
        if (allGroupsTeamIds.has(teamId)) continue;
        for (const groupId of teamGroupIds) remainingExplicitGroupIds.add(groupId);
    }
    for (const ids of portableQueryChunks({ values: [...remainingExplicitGroupIds], bindingsPerValue: 1 })) {
        const groups = await tx.teamGroup.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, teamId: true },
        });
        for (const group of groups) {
            if (explicitGroupIdsByTeam.get(group.teamId)?.has(group.id)) groupIds.add(group.id);
        }
    }

    for (const ids of portableQueryChunks({ values: [...groupIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const grants = await tx.sessionGrant.findMany({
            where: { principalKind: "group", teamGroupId: { in: [...ids] } },
            select: { sessionId: true },
        });
        for (const grant of grants) sessionIds.add(grant.sessionId);
    }

    return [...sessionIds];
}

async function readGroupMembershipChangesInTx(
    tx: Tx, membershipIds: readonly string[],
): Promise<SessionAccessMembershipChange[]> {
    const groupsByTeam = new Map<string, string[]>();
    for (const ids of portableQueryChunks({ values: membershipIds, bindingsPerValue: 1 })) {
        const groups = await tx.teamGroupMembership.findMany({ where: { teamMembershipId: { in: [...ids] } },
            select: { teamId: true, teamGroupId: true } });
        for (const { teamId, teamGroupId } of groups) {
            const groupIds = groupsByTeam.get(teamId) ?? [];
            groupIds.push(teamGroupId);
            groupsByTeam.set(teamId, groupIds);
        }
    }
    return [...groupsByTeam].map(([teamId, teamGroupIds]) => ({ kind: "teamGroupMembership", teamId, teamGroupIds }));
}

/** Grant-index candidates for an Account's existing Team and Group relationships. */
export async function readCollectiveSessionGrantIdsForAccountInTx(tx: Tx, accountId: string): Promise<string[]> {
    const memberships = await tx.teamMembership.findMany({ where: { accountId }, select: { id: true, teamId: true } });
    const changes: SessionAccessMembershipChange[] = memberships.map(member => ({ kind: "teamRole", teamId: member.teamId }));
    changes.push(...await readGroupMembershipChangesInTx(tx, memberships.map(member => member.id)));
    return await readSessionAccessMembershipChangeSessionIdsInTx(tx, changes);
}

export async function readGrantedSessionIdsForAccountInTx(tx: Tx, accountId: string): Promise<string[]> {
    const direct = await tx.sessionGrant.findMany({ where: { principalKind: 'account', accountId }, select: { sessionId: true } });
    const collective = await readCollectiveSessionGrantIdsForAccountInTx(tx, accountId);
    return [...new Set([...direct.map(grant => grant.sessionId), ...collective])];
}

async function readAffectedSessionIdsInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
    changes: readonly SessionAccessMembershipChange[];
}>): Promise<string[]> {
    if (input.accountIds.length === 0) return [];
    const roleTeamIds = new Set(input.changes.flatMap(change => change.kind === "teamRole" ? [change.teamId] : []));
    for (const change of input.changes) {
        if (change.kind === "teamMembership") roleTeamIds.delete(change.teamId);
    }
    const membershipIds: string[] = [];
    for (const teamIds of portableQueryChunks({ values: [...roleTeamIds], bindingsPerValue: 1, fixedBindings: 2 })) {
        for (const accountIds of portableQueryChunks({ values: [...new Set(input.accountIds)], bindingsPerValue: 1, fixedBindings: teamIds.length + 1 })) {
            const memberships = await tx.teamMembership.findMany({
                where: { teamId: { in: [...teamIds] }, accountId: { in: [...accountIds] } }, select: { id: true },
            });
            membershipIds.push(...memberships.map(member => member.id));
        }
    }
    const groupChanges = await readGroupMembershipChangesInTx(tx, membershipIds);
    return readSessionAccessMembershipChangeSessionIdsInTx(tx, [...input.changes, ...groupChanges]);
}

/** Pure admission census before a Team writer takes actor or Team resource locks. */
export async function readSessionAccessMembershipChangeAudienceInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
    changes: readonly SessionAccessMembershipChange[];
    additionalAdmissionAccountIds?: readonly string[];
}>): Promise<Readonly<{ sessionIds: readonly string[]; accountIds: readonly string[] }>> {
    const affected = await readAffectedSessionIdsInTx(tx, input);
    const projectionSessionIds = await resolveAccessTransitionProjectionSessionIdsInTx(tx, affected);
    const audience = await readSessionAccountCursorAudienceInTx(tx, projectionSessionIds,
        [...input.accountIds, ...(input.additionalAdmissionAccountIds ?? [])]);
    return { sessionIds: audience.projectionSessionIds, accountIds: audience.accountIds };
}

/**
 * Capture before the native membership mutation destroys its old access facts.
 *
 * One Session query and one batched Account×Session access resolution serve the
 * whole affected set: a bulk Team or directory change must not degrade into a
 * per-Account, per-Session authorization loop inside the mutation transaction.
 */
export async function captureSessionAccessMembershipImpactsInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
    changes: readonly SessionAccessMembershipChange[];
}>): Promise<ReadonlyMap<string, SessionAccessMembershipImpact>> {
    const accountIds = [...new Set(input.accountIds)];
    const sessionIds = await readAffectedSessionIdsInTx(tx, { ...input, accountIds });
    // Native Team/Group mutations may publish their Team projection inside
    // mutate, so acquire Session owners and readers before that first write.
    await acquireSessionAccessTransitionCursorLocksInTx(tx, sessionIds, accountIds);
    const access = await resolveStructuralSessionAccessForSessionsInTx(tx, { sessionIds, accountIds });
    return new Map(accountIds.map(accountId => [accountId, {
        [captured]: {
            tx,
            accountId,
            sessions: new Map(sessionIds.map(sessionId => [sessionId, access.get(sessionId)?.get(accountId) ?? null])),
        },
    }]));
}

/**
 * Apply only actual effective changes, without changing the explicit grant roster.
 *
 * Every captured Account is reconciled together in one batched after-resolution
 * and one transition-effects pass. Relationship
 * default rules evaluate later occurrences without enrolling personal follows.
 */
export async function applySessionAccessMembershipImpactsInTx(tx: Tx, input: Readonly<{
    impacts: Iterable<SessionAccessMembershipImpact>;
}>): Promise<void> {
    const beforeBySession = new Map<string, Map<string, EffectiveSessionAccess | null>>();
    const accountIds = new Set<string>();
    for (const wrapper of input.impacts) {
        const impact = wrapper[captured];
        if (impact.tx !== tx) throw new Error("Membership impact must be applied in its capture transaction");
        accountIds.add(impact.accountId);
        for (const [sessionId, beforeAccess] of impact.sessions) {
            const before = beforeBySession.get(sessionId) ?? new Map<string, EffectiveSessionAccess | null>();
            before.set(impact.accountId, beforeAccess);
            beforeBySession.set(sessionId, before);
        }
    }
    if (beforeBySession.size === 0) return;

    const sessionIds = [...beforeBySession.keys()];
    const afterAccess = await resolveStructuralSessionAccessForSessionsInTx(tx, {
        sessionIds,
        accountIds: [...accountIds],
    });
    await applySessionAccessTransitionsEffectsInTx(tx, sessionIds.map(sessionId => {
        const before = beforeBySession.get(sessionId)!;
        const resolved = afterAccess.get(sessionId);
        const after = new Map([...before.keys()].map(accountId => [accountId, resolved?.get(accountId) ?? null]));
        return { sessionId, before, after };
    }));
}
