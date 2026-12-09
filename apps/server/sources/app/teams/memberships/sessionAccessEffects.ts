import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { afterTx, getTransactionContext, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { acquireAccountChangePublicationLocksInTx, markSessionAccountsChanged } from "@/app/changes/markAccountChanged";
import type { AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { readTeamChangePublicationAudienceInTx } from "../teamChanges";
import { notifyHumanPresenceAccessChanged } from "@/app/session/humanPresence/sessionHumanPresenceAccessChanges";
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from "@/app/session/access/sessionRecipients";
import { readSessionAccountCursorAudienceInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import {
    captureMachineAccessImpactsInTx,
    applyMachineAccessImpactsInTx,
    readMachineAccessImpactPublicationAudienceInTx,
    type MachineAccessImpact,
} from "@/app/machines/machineAccessEffects";
import {
    readSessionAccessMembershipChangeSessionIdsInTx,
    captureSessionAccessMembershipImpactsInTx,
    readSessionAccessMembershipChangeAudienceInTx,
    applySessionAccessMembershipImpactsInTx,
    type SessionAccessMembershipChange,
    type SessionAccessMembershipImpact,
} from "@/app/session/access/sessionAccessMembershipImpact";

/** Before-state captured by an enclosing atomic mutation of this Team. */
export type TeamSessionAccessImpacts = ReadonlyMap<string, Readonly<{
    session: SessionAccessMembershipImpact;
    machine: MachineAccessImpact;
}>>;

type AdmittedTeamSessionAccessScope = Readonly<{
    tx: Tx;
    teamId: string;
    change: SessionAccessMembershipChange;
}>;

const admittedTeamSessionAccessScopes = new WeakMap<TeamSessionAccessImpacts, AdmittedTeamSessionAccessScope>();

const admissionIntentStrength: Readonly<Record<AccountAdmissionIntent, number>> = {
    content: 0,
    serializing: 1,
    exclusive: 2,
};

type AdmittedTeamMutationScope = Readonly<{
    teamId: string;
    discussions: 'unchanged' | undefined;
    intentStrength: number;
    admittedAccountIds: ReadonlySet<string>;
    membershipChange: SessionAccessMembershipChange | undefined;
    allTeamMembersCovered: boolean;
    affectedAccountIds: ReadonlySet<string>;
    recheck: () => Promise<void>;
}>;

const admittedTeamMutationScopes = new WeakMap<object, AdmittedTeamMutationScope[]>();
const noopRecheck = async (): Promise<void> => {};

function teamMutationAdmissionScopeCovers(
    enclosing: AdmittedTeamMutationScope,
    nested: TeamMutationAdmissionScope,
): boolean {
    if (enclosing.teamId !== nested.teamId) return false;
    if (enclosing.discussions === 'unchanged' && nested.discussions !== 'unchanged') return false;
    const requestedStrength = admissionIntentStrength[nested.intent ?? "content"];
    if (enclosing.intentStrength < requestedStrength) return false;
    if (!nested.accountIds.every(accountId => enclosing.admittedAccountIds.has(accountId))) return false;
    if (!nested.membershipChange) return true;
    if (!enclosing.membershipChange) return false;
    if (!sessionAccessChangeCovers(enclosing.membershipChange, nested.membershipChange)) return false;
    if (enclosing.allTeamMembersCovered) return true;
    return nested.affectedAccountIds !== undefined
        && nested.affectedAccountIds.every(accountId => enclosing.affectedAccountIds.has(accountId));
}

function sessionAccessChangeCovers(
    enclosing: SessionAccessMembershipChange,
    nested: SessionAccessMembershipChange,
): boolean {
    if (enclosing.teamId !== nested.teamId) return false;
    if (enclosing.kind === "teamMembership") return true;
    if (enclosing.kind === "teamRole") return nested.kind === "teamRole";
    if (enclosing.kind !== "teamGroupMembership" || nested.kind !== "teamGroupMembership") return false;
    const coveredGroupIds = new Set(enclosing.teamGroupIds);
    return nested.teamGroupIds.every(groupId => coveredGroupIds.has(groupId));
}

/**
 * True only when an enclosing `withTeamSessionAccessEffectsInTx` on this exact
 * transaction has already admitted every Account and a covering change scope.
 */
export function hasAdmittedTeamSessionAccessScopeInTx(
    tx: Tx,
    impacts: TeamSessionAccessImpacts | undefined,
    input: Readonly<{
        teamId: string;
        accountIds: readonly string[];
        change: SessionAccessMembershipChange;
    }>,
): boolean {
    if (!impacts) return false;
    const scope = admittedTeamSessionAccessScopes.get(impacts);
    if (!scope || scope.tx !== tx || scope.teamId !== input.teamId) return false;
    if (!sessionAccessChangeCovers(scope.change, input.change)) return false;
    return input.accountIds.every(accountId => impacts.has(accountId));
}

export type TeamMutationAdmissionScope = Readonly<{
    teamId: string;
    accountIds: readonly string[];
    membershipChange?: SessionAccessMembershipChange;
    discussions?: 'unchanged';
    affectedAccountIds?: readonly string[];
    intent?: AccountAdmissionIntent;
}>;

async function readTeamMembershipEffectMachinesInTx(
    tx: Tx,
    change: SessionAccessMembershipChange,
    accountIds: readonly string[],
): Promise<Readonly<{ machines: readonly Readonly<{ id: string }>[]; groupIds: readonly string[] }>> {
    if (accountIds.length === 0) return { machines: [], groupIds: [] };
    if (change.kind === "teamGroupMembership" && change.teamGroupIds.length === 0) {
        return { machines: [], groupIds: [] };
    }
    const machineIds = new Set<string>();
    const [teamGrants, groups] = await Promise.all([
        change.kind !== "teamGroupMembership"
            ? tx.machineGrant.findMany({ where: { principalKind: 'team', teamId: change.teamId }, select: { machineId: true } })
            : Promise.resolve([]),
        change.kind === "teamGroupMembership"
            ? (async () => {
                const rows: Array<{ id: string }> = [];
                for (const chunk of portableQueryChunks({ values: [...new Set(change.teamGroupIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
                    rows.push(...await tx.teamGroup.findMany({
                        where: { teamId: change.teamId, id: { in: [...chunk] } },
                        select: { id: true },
                    }));
                }
                return rows;
            })()
            : tx.teamGroup.findMany({
                where: { teamId: change.teamId },
                select: { id: true },
            }),
    ]);
    for (const grant of teamGrants) machineIds.add(grant.machineId);
    const groupIds = groups.map(group => group.id);
    if (groupIds.length > 0) {
        for (const ids of portableQueryChunks({ values: groupIds, bindingsPerValue: 1 })) {
            const grants = await tx.machineGrant.findMany({ where: { principalKind: 'group', teamGroupId: { in: [...ids] } }, select: { machineId: true } });
            for (const grant of grants) machineIds.add(grant.machineId);
        }
    }
    return { machines: [...machineIds].map(id => ({ id })), groupIds };
}

export async function readTeamMutationAdmissionAccountIdsInTx(tx: Tx, input: TeamMutationAdmissionScope): Promise<readonly string[]> {
    const change = input.membershipChange;
    if (!change) {
        const teamPublicationAccountIds = await readTeamChangePublicationAudienceInTx(tx, {
            teamIds: [input.teamId], discussions: input.discussions,
        });
        return [...new Set([...input.accountIds, ...teamPublicationAccountIds])].sort();
    }
    const [teamPublicationAccountIds, affectedAccountIds] = await Promise.all([
        readTeamChangePublicationAudienceInTx(tx, {
            teamIds: [input.teamId], discussions: input.discussions,
        }),
        input.affectedAccountIds !== undefined
            ? Promise.resolve(input.affectedAccountIds)
            : change.kind === "teamGroupMembership"
                ? (async () => {
                    const memberAccountIds = new Set<string>();
                    for (const chunk of portableQueryChunks({ values: [...new Set(change.teamGroupIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
                        const members = await tx.teamMembership.findMany({
                            where: { teamId: input.teamId, groupMemberships: { some: { teamGroupId: { in: [...chunk] } } } },
                            select: { accountId: true },
                        });
                        for (const member of members) memberAccountIds.add(member.accountId);
                    }
                    return [...memberAccountIds];
                })()
                : tx.teamMembership.findMany({
                    where: { teamId: input.teamId },
                    select: { accountId: true },
                }).then(members => members.map(member => member.accountId)),
    ]);
    if (affectedAccountIds.length === 0) {
        return [...new Set([...input.accountIds, ...teamPublicationAccountIds])].sort();
    }
    const [sessionAudience, { machines }] = await Promise.all([
        readSessionAccessMembershipChangeAudienceInTx(tx, {
            accountIds: affectedAccountIds, changes: [change], additionalAdmissionAccountIds: input.accountIds,
        }),
        readTeamMembershipEffectMachinesInTx(tx, change, affectedAccountIds),
    ]);
    const machineAccountIds = machines.length > 0
        ? await readMachineAccessImpactPublicationAudienceInTx(tx, {
            machineIds: machines.map(machine => machine.id), accountIds: affectedAccountIds,
        })
        : [];
    return [...new Set([...input.accountIds, ...affectedAccountIds, ...sessionAudience.accountIds,
        ...machineAccountIds, ...teamPublicationAccountIds])].sort();
}

/** Admit the complete resource-effect scope before authority reads or resource
 * locks. Call the returned recheck after a later Team lock, before effects. */
export async function acquireTeamMutationAccountAdmissionInTx(
    tx: Tx, input: TeamMutationAdmissionScope,
): Promise<() => Promise<void>> {
    const txContext = getTransactionContext(tx, { optional: true });
    if (txContext && !txContext.readOnly) {
        const existingScopes = admittedTeamMutationScopes.get(txContext);
        const covering = existingScopes?.find(scope => teamMutationAdmissionScopeCovers(scope, input));
        if (covering) return covering.recheck;
    }
    const accountIds = await readTeamMutationAdmissionAccountIdsInTx(tx, input);
    const intent = input.intent ?? "content";
    await acquireAccountChangePublicationLocksInTx(tx, accountIds, { includeSingleAccount: true, intent });
    const admitted = new Set(accountIds);
    const isSqlite = getDbProviderFromEnv(process.env, "postgres") === "sqlite";
    // SQLite's single writer is already reserved by Account admission and
    // `acquireTeamMutationLockInTx` is a no-op, so re-reading the same audience
    // tree cannot observe a concurrent writer change.
    const recheck = isSqlite && accountIds.length > 0
        ? noopRecheck
        : async () => {
            const current = await readTeamMutationAdmissionAccountIdsInTx(tx, input);
            if (current.some(accountId => !admitted.has(accountId))) {
                throw new TransactionReplayRequiredError("transaction-account-audience-changed");
            }
        };
    if (recheck !== noopRecheck) {
        await recheck();
    }
    if (txContext && !txContext.readOnly) {
        const scopes = admittedTeamMutationScopes.get(txContext) ?? [];
        scopes.push({
            teamId: input.teamId,
            discussions: input.discussions,
            intentStrength: admissionIntentStrength[intent],
            admittedAccountIds: admitted,
            membershipChange: input.membershipChange,
            allTeamMembersCovered: input.membershipChange !== undefined && input.affectedAccountIds === undefined,
            affectedAccountIds: new Set(input.affectedAccountIds ?? []),
            recheck,
        });
        admittedTeamMutationScopes.set(txContext, scopes);
    }
    return recheck;
}

/**
 * Publish a credential-context transition for Sessions whose collective access
 * depends on one of the affected Teams.
 *
 * Authentication policy and provider/connection currentness do not change
 * structural membership, grants, or collaborator-owned personal state. They
 * only invalidate the ordinary Session projection and ask the existing
 * presence owner to re-evaluate each exact socket credential after commit.
 */
async function readTeamAuthenticationContextSessionIdsInTx(tx: Tx, teamIds: readonly string[]): Promise<readonly string[]> {
    return readSessionAccessMembershipChangeSessionIdsInTx(tx,
        teamIds.map(teamId => ({ kind: "teamMembership", teamId })));
}

/** Pure recipient census for provider/policy changes before their first admission lock. */
export async function readTeamSessionAuthenticationContextChangeAudienceInTx(
    tx: Tx, input: Readonly<{ teamIds: readonly string[] }>,
): Promise<readonly string[]> {
    const sessionIds = await readTeamAuthenticationContextSessionIdsInTx(tx, [...new Set(input.teamIds.filter(Boolean))]);
    return (await readSessionAccountCursorAudienceInTx(tx, sessionIds, [])).accountIds;
}

export async function applyTeamSessionAuthenticationContextEffectsInTx(
    tx: Tx,
    input: Readonly<{ teamIds: readonly string[] }>,
): Promise<void> {
    const sessionIds = await readTeamAuthenticationContextSessionIdsInTx(tx, [...new Set(input.teamIds.filter(Boolean))]);
    const recipients = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds });
    await markSessionAccountsChanged(tx, recipients);
    for (const sessionId of sessionIds) {
        afterTx(tx, () => notifyHumanPresenceAccessChanged({ sessionId }));
    }
}

/**
 * Compose native facts with the Session and Machine owners' before/after effects. Bulk
 * directory changes capture their complete Account set first and pass it to
 * nested mutations, so an intermediate access loss cannot clear personal state.
 * This helper neither evaluates access nor writes personal Session state.
 */
export async function withTeamSessionAccessEffectsInTx<T>(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        accountIds?: readonly string[];
        teamGroupId?: string;
        change?: SessionAccessMembershipChange;
        sessionAccessImpacts?: TeamSessionAccessImpacts;
    }>,
    mutate: (impacts: TeamSessionAccessImpacts) => Promise<T>,
): Promise<T> {
    const accountIds = input.accountIds ?? (await tx.teamMembership.findMany({
        where: {
            teamId: input.teamId,
            ...(input.teamGroupId ? { groupMemberships: { some: { teamGroupId: input.teamGroupId } } } : {}),
        },
        select: { accountId: true },
    })).map(member => member.accountId);
    const uniqueAccountIds = [...new Set(accountIds)];
    const change = input.change ?? (input.teamGroupId
        ? { kind: "teamGroupMembership" as const, teamId: input.teamId, teamGroupIds: [input.teamGroupId] }
        : { kind: "teamMembership" as const, teamId: input.teamId });
    if (hasAdmittedTeamSessionAccessScopeInTx(tx, input.sessionAccessImpacts, {
        teamId: input.teamId,
        accountIds: uniqueAccountIds,
        change,
    })) {
        return mutate(input.sessionAccessImpacts!);
    }
    const impacts = new Map(input.sessionAccessImpacts);
    const ownedAccountIds = uniqueAccountIds.filter(accountId => !impacts.has(accountId));
    await acquireTeamMutationAccountAdmissionInTx(tx, {
        teamId: input.teamId,
        accountIds: uniqueAccountIds,
        membershipChange: change,
        affectedAccountIds: uniqueAccountIds,
    });
    const [captured, { machines, groupIds: loadedTeamGroupIds }] = await Promise.all([
        captureSessionAccessMembershipImpactsInTx(tx, {
            accountIds: ownedAccountIds,
            changes: [change],
        }),
        readTeamMembershipEffectMachinesInTx(tx, change, ownedAccountIds),
    ]);
    const machineImpacts = await captureMachineAccessImpactsInTx(tx, {
        accountIds: ownedAccountIds,
        machineIds: machines.map(machine => machine.id),
    });
    const owned: SessionAccessMembershipImpact[] = [];
    for (const [accountId, impact] of captured) {
        const machine = machineImpacts.get(accountId);
        if (!machine) throw new Error("Machine membership before-state must be captured with Session before-state");
        impacts.set(accountId, { session: impact, machine });
        owned.push(impact);
    }
    admittedTeamSessionAccessScopes.set(impacts, { tx, teamId: input.teamId, change });
    const result = await mutate(impacts);
    await applySessionAccessMembershipImpactsInTx(tx, { impacts: owned });
    await applyMachineAccessImpactsInTx(tx, { impacts: machineImpacts.values() });
    if (uniqueAccountIds.length > 0) {
        const artifactIds = new Set<string>();
        const groupIds = change.kind === 'teamRole'
            ? []
            : change.kind === 'teamGroupMembership'
                ? change.teamGroupIds
                : ownedAccountIds.length > 0
                    ? loadedTeamGroupIds
                    : (await tx.teamGroup.findMany({ where: { teamId: change.teamId }, select: { id: true } })).map(group => group.id);
        const [teamArtifactGrants, groupArtifactGrants] = await Promise.all([
            change.kind !== 'teamGroupMembership'
                ? tx.artifactGrant.findMany({ where: { teamId: change.teamId }, select: { artifactId: true } })
                : Promise.resolve([]),
            (async () => {
                const rows: { artifactId: string }[] = [];
                for (const ids of portableQueryChunks({ values: groupIds, bindingsPerValue: 1 })) {
                    rows.push(...await tx.artifactGrant.findMany({ where: { teamGroupId: { in: [...ids] } }, select: { artifactId: true } }));
                }
                return rows;
            })(),
        ]);
        for (const grant of teamArtifactGrants) artifactIds.add(grant.artifactId);
        for (const grant of groupArtifactGrants) artifactIds.add(grant.artifactId);
        afterTx(tx, () => {
            for (const artifactId of artifactIds) notifyHumanPresenceAccessChanged({ artifactId });
        });
    }
    return result;
}
