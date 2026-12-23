import type { Tx } from "@/storage/inTx";
import { acquireTeamMembershipAccountAdmissionInTx } from "../memberships/membershipService";
import {
    hasAdmittedTeamSessionAccessScopeInTx,
    withTeamSessionAccessEffectsInTx,
    type TeamSessionAccessImpacts,
} from "../memberships/sessionAccessEffects";
import type { SessionHistoryAccess } from "@/storage/enums.generated";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { mintSessionAccessStartsAt } from "../memberships/sessionHistory";
import {
    advanceBrokerJobRevisionsForGroupInTx,
    advanceBrokerJobRevisionsForGroupsInTx,
} from '../credentials/brokerJobWithdrawal';
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";

/**
 * The one owner of effective Group membership.
 *
 * A Group roster is a plain set union: one optional native contribution plus any
 * number of exact directory contributions. Because it is a union there is no
 * source precedence, no deny rule, and no overwrite — which is precisely why
 * every writer, native or external, must come through this function. Two writers
 * with their own idea of "is this person still in the Group" is the split-brain
 * the contribution rows exist to prevent.
 *
 * The horizon is minted by the *first* contribution and then retained: a second
 * source arriving later, or a native contribution added on top of a directory
 * one, must never widen or reset history that has already been granted. Only the
 * disappearance of the last contribution ends the membership, and a later rejoin
 * mints a genuinely new horizon.
 */
export type TeamGroupContribution =
    | Readonly<{ kind: "native" }>
    | Readonly<{ kind: "external"; externalGroupBindingId: string }>;

/**
 * The truthful outcome of one contribution change.
 *
 * `contribution_removed` is deliberately not `removed`: when another source
 * still contributes, the person keeps Group access, and reporting a removal that
 * did not happen is exactly what the roster must never do.
 */
export type TeamGroupContributionOutcome =
    | "added"
    | "contribution_added"
    | "unchanged"
    | "contribution_removed"
    | "removed";

export type TeamGroupContributionResult = Readonly<{
    outcome: TeamGroupContributionOutcome;
    /** True while an effective membership row survives this change. */
    membershipRetained: boolean;
}>;

type ContributionState = Readonly<{
    nativeContribution: boolean;
    externalBindingIds: readonly string[];
}> | null;

async function readContributionStateInTx(
    tx: Tx,
    key: Readonly<{ teamGroupId: string; teamMembershipId: string }>,
): Promise<ContributionState> {
    const row = await tx.teamGroupMembership.findUnique({
        where: { teamGroupId_teamMembershipId: key },
        select: {
            nativeContribution: true,
            externalContributions: { select: { externalGroupBindingId: true } },
        },
    });
    if (!row) return null;
    return {
        nativeContribution: row.nativeContribution,
        externalBindingIds: row.externalContributions.map((c) => c.externalGroupBindingId),
    };
}


export async function applyTeamGroupContributionInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        teamGroupId: string;
        teamMembershipId: string;
        contribution: TeamGroupContribution;
        desired: "present" | "absent";
        /** Consumed only when the first contribution mints the horizon. */
        historyAccess: SessionHistoryAccess;
        sessionAccessImpacts?: TeamSessionAccessImpacts;
    }>,
): Promise<TeamGroupContributionResult> {
    const groupChange = { kind: "teamGroupMembership" as const, teamId: input.teamId, teamGroupIds: [input.teamGroupId] };
    let member = input.sessionAccessImpacts
        ? await tx.teamMembership.findUnique({ where: { id: input.teamMembershipId }, select: { accountId: true } })
        : null;
    if (!member || !hasAdmittedTeamSessionAccessScopeInTx(tx, input.sessionAccessImpacts, {
        teamId: input.teamId,
        accountIds: [member.accountId],
        change: groupChange,
    })) {
        await acquireTeamMembershipAccountAdmissionInTx(tx, {
            teamId: input.teamId, accountIds: [], membershipIds: [input.teamMembershipId], membershipChange: groupChange,
        });
        member = await tx.teamMembership.findUnique({ where: { id: input.teamMembershipId }, select: { accountId: true } });
    }
    const key = { teamGroupId: input.teamGroupId, teamMembershipId: input.teamMembershipId };
    const existing = await readContributionStateInTx(tx, key);
    return withTeamSessionAccessEffectsInTx(tx, {
        teamId: input.teamId,
        teamGroupId: input.teamGroupId,
        accountIds: member ? [member.accountId] : [], sessionAccessImpacts: input.sessionAccessImpacts,
    }, async () => {
        if (input.desired === "present") {
            if (!existing) {
                // The horizon comes from this transaction attempt's database clock,
                // read after the state above: a process clock on a skewed replica
                // would mint a cutoff that disagrees with the grant timestamps it is
                // later compared against.
                const activationNow = await readTransactionDatabaseTime(tx);
                await tx.teamGroupMembership.upsert({
                    where: { teamGroupId_teamMembershipId: key },
                    create: {
                        teamId: input.teamId,
                        teamGroupId: input.teamGroupId,
                        teamMembershipId: input.teamMembershipId,
                        nativeContribution: input.contribution.kind === "native",
                        sessionAccessStartsAt: mintSessionAccessStartsAt(input.historyAccess, activationNow),
                    },
                    update: input.contribution.kind === "native"
                        ? { nativeContribution: true }
                        : {},
                });
                if (input.contribution.kind === "external") {
                    await tx.teamGroupMembershipExternalContribution.upsert({
                        where: {
                            teamGroupId_teamMembershipId_externalGroupBindingId: {
                                teamGroupId: input.teamGroupId,
                                teamMembershipId: input.teamMembershipId,
                                externalGroupBindingId: input.contribution.externalGroupBindingId,
                            },
                        },
                        create: {
                            teamGroupId: input.teamGroupId,
                            teamMembershipId: input.teamMembershipId,
                            externalGroupBindingId: input.contribution.externalGroupBindingId,
                        },
                        update: {},
                    });
                }
                return { outcome: "added", membershipRetained: true };
            }

            if (input.contribution.kind === "native") {
                const current = existing ?? await readContributionStateInTx(tx, key);
                if (current?.nativeContribution) return { outcome: "unchanged", membershipRetained: true };
                await tx.teamGroupMembership.update({
                    where: { teamGroupId_teamMembershipId: key },
                    data: { nativeContribution: true },
                });
                return { outcome: "contribution_added", membershipRetained: true };
            }

            const bindingId = input.contribution.externalGroupBindingId;
            const current = existing ?? await readContributionStateInTx(tx, key);
            if (current?.externalBindingIds.includes(bindingId)) {
                return { outcome: "unchanged", membershipRetained: true };
            }
            await tx.teamGroupMembershipExternalContribution.upsert({
                where: {
                    teamGroupId_teamMembershipId_externalGroupBindingId: {
                        teamGroupId: input.teamGroupId,
                        teamMembershipId: input.teamMembershipId,
                        externalGroupBindingId: bindingId,
                    },
                },
                create: {
                    teamGroupId: input.teamGroupId,
                    teamMembershipId: input.teamMembershipId,
                    externalGroupBindingId: bindingId,
                },
                update: {},
            });
            return { outcome: "contribution_added", membershipRetained: true };
        }

        if (!existing) return { outcome: "unchanged", membershipRetained: false };

        let nativeRemains = existing.nativeContribution;
        let externalRemains = [...existing.externalBindingIds];
        let changed = false;

        if (input.contribution.kind === "native") {
            if (nativeRemains) {
                await tx.teamGroupMembership.update({
                    where: { teamGroupId_teamMembershipId: key },
                    data: { nativeContribution: false },
                });
                nativeRemains = false;
                changed = true;
            }
        } else {
            const bindingId = input.contribution.externalGroupBindingId;
            if (externalRemains.includes(bindingId)) {
                await tx.teamGroupMembershipExternalContribution.delete({
                    where: {
                        teamGroupId_teamMembershipId_externalGroupBindingId: {
                            teamGroupId: input.teamGroupId,
                            teamMembershipId: input.teamMembershipId,
                            externalGroupBindingId: bindingId,
                        },
                    },
                });
                externalRemains = externalRemains.filter((id) => id !== bindingId);
                changed = true;
            }
        }

        if (nativeRemains || externalRemains.length > 0) {
            return {
                outcome: changed ? "contribution_removed" : "unchanged",
                membershipRetained: true,
            };
        }

        // The last contribution disappeared, so the effective membership ends. An
        // empty row must never survive: a zero-contribution membership would still
        // grant Group access with nothing left justifying it.
        await tx.teamGroupMembership.delete({ where: { teamGroupId_teamMembershipId: key } });
        await advanceBrokerJobRevisionsForGroupInTx(tx, {
            teamId: input.teamId, teamGroupId: input.teamGroupId,
        });
        return { outcome: "removed", membershipRetained: false };
    });
}


export type TeamGroupContributionBatchItem = Readonly<{
    teamGroupId: string;
    teamMembershipId: string;
    accountId?: string;
    contribution: TeamGroupContribution;
    desired: "present" | "absent";
}>;

/**
 * Set-oriented batch companion to `applyTeamGroupContributionInTx`, enforcing
 * the identical set-union, horizon-minting, and zero-contribution cleanup
 * invariants in O(1) chunked queries across a batch of Group contributions.
 */
export async function applyTeamGroupContributionsBatchInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        items: readonly TeamGroupContributionBatchItem[];
        historyAccess: SessionHistoryAccess;
        sessionAccessImpacts?: TeamSessionAccessImpacts;
    }>,
): Promise<TeamGroupContributionResult[]> {
    if (input.items.length === 0) return [];
    if (input.items.length === 1) {
        const only = input.items[0]!;
        return [await applyTeamGroupContributionInTx(tx, {
            teamId: input.teamId,
            teamGroupId: only.teamGroupId,
            teamMembershipId: only.teamMembershipId,
            contribution: only.contribution,
            desired: only.desired,
            historyAccess: input.historyAccess,
            sessionAccessImpacts: input.sessionAccessImpacts,
        })];
    }

    const uniqueGroupIds = [...new Set(input.items.map((item) => item.teamGroupId))];
    const uniqueMembershipIds = [...new Set(input.items.map((item) => item.teamMembershipId))];
    const accountIdByMembershipId = new Map<string, string>();
    const missingMembershipIds: string[] = [];
    for (const item of input.items) {
        if (item.accountId !== undefined) {
            accountIdByMembershipId.set(item.teamMembershipId, item.accountId);
        }
    }
    for (const membershipId of uniqueMembershipIds) {
        if (!accountIdByMembershipId.has(membershipId)) {
            missingMembershipIds.push(membershipId);
        }
    }
    if (missingMembershipIds.length > 0) {
        for (const chunk of portableQueryChunks({ values: missingMembershipIds, bindingsPerValue: 1 })) {
            const rows = await tx.teamMembership.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, accountId: true },
            });
            for (const row of rows) accountIdByMembershipId.set(row.id, row.accountId);
        }
    }

    const resolvedAccountIds = [...new Set(
        uniqueMembershipIds
            .map((id) => accountIdByMembershipId.get(id))
            .filter((id): id is string => typeof id === "string"),
    )];
    const groupChange = {
        kind: "teamGroupMembership" as const,
        teamId: input.teamId,
        teamGroupIds: uniqueGroupIds,
    };
    const allResolved = resolvedAccountIds.length > 0
        && uniqueMembershipIds.every((id) => accountIdByMembershipId.has(id));
    if (!allResolved || !hasAdmittedTeamSessionAccessScopeInTx(tx, input.sessionAccessImpacts, {
        teamId: input.teamId,
        accountIds: resolvedAccountIds,
        change: groupChange,
    })) {
        await acquireTeamMembershipAccountAdmissionInTx(tx, {
            teamId: input.teamId,
            accountIds: [],
            membershipIds: uniqueMembershipIds,
            membershipChange: groupChange,
        });
        accountIdByMembershipId.clear();
        for (const chunk of portableQueryChunks({ values: uniqueMembershipIds, bindingsPerValue: 1 })) {
            const rows = await tx.teamMembership.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, accountId: true },
            });
            for (const row of rows) accountIdByMembershipId.set(row.id, row.accountId);
        }
    }

    const admittedAccountIds = [...new Set(
        uniqueMembershipIds
            .map((id) => accountIdByMembershipId.get(id))
            .filter((id): id is string => typeof id === "string"),
    )];

    return withTeamSessionAccessEffectsInTx(tx, {
        teamId: input.teamId,
        accountIds: admittedAccountIds,
        change: groupChange,
        sessionAccessImpacts: input.sessionAccessImpacts,
    }, async () => {
        const pairKey = (teamGroupId: string, teamMembershipId: string) =>
            `${teamGroupId}\u0000${teamMembershipId}`;
        const uniquePairs = new Map<string, Readonly<{ teamGroupId: string; teamMembershipId: string }>>();
        for (const item of input.items) {
            uniquePairs.set(pairKey(item.teamGroupId, item.teamMembershipId), {
                teamGroupId: item.teamGroupId,
                teamMembershipId: item.teamMembershipId,
            });
        }

        type MutableState = {
            existedInDb: boolean;
            present: boolean;
            initialNative: boolean;
            nativeContribution: boolean;
            initialExternal: Set<string>;
            externalBindingIds: Set<string>;
            newlyMinted: boolean;
        };
        const stateByPair = new Map<string, MutableState>();
        const pairList = [...uniquePairs.values()];
        for (const chunk of portableQueryChunks({ values: pairList, bindingsPerValue: 2, fixedBindings: 1 })) {
            const rows = await tx.teamGroupMembership.findMany({
                where: {
                    teamId: input.teamId,
                    OR: chunk.map((pair) => ({
                        teamGroupId: pair.teamGroupId,
                        teamMembershipId: pair.teamMembershipId,
                    })),
                },
                select: {
                    teamGroupId: true,
                    teamMembershipId: true,
                    nativeContribution: true,
                    externalContributions: { select: { externalGroupBindingId: true } },
                },
            });
            for (const row of rows) {
                const ext = new Set(row.externalContributions.map((c) => c.externalGroupBindingId));
                stateByPair.set(pairKey(row.teamGroupId, row.teamMembershipId), {
                    existedInDb: true,
                    present: true,
                    initialNative: row.nativeContribution,
                    nativeContribution: row.nativeContribution,
                    initialExternal: new Set(ext),
                    externalBindingIds: ext,
                    newlyMinted: false,
                });
            }
        }

        const results: TeamGroupContributionResult[] = [];
        const removedGroupIds = new Set<string>();
        let needsActivationTime = false;

        for (const item of input.items) {
            const key = pairKey(item.teamGroupId, item.teamMembershipId);
            const state = stateByPair.get(key);
            if (item.desired === "present") {
                if (!state || !state.present) {
                    needsActivationTime = true;
                    const nextState: MutableState = state
                        ? {
                            ...state,
                            present: true,
                            nativeContribution: item.contribution.kind === "native",
                            externalBindingIds: item.contribution.kind === "external"
                                ? new Set([item.contribution.externalGroupBindingId])
                                : new Set<string>(),
                            newlyMinted: true,
                        }
                        : {
                            existedInDb: false,
                            present: true,
                            initialNative: false,
                            nativeContribution: item.contribution.kind === "native",
                            initialExternal: new Set<string>(),
                            externalBindingIds: item.contribution.kind === "external"
                                ? new Set([item.contribution.externalGroupBindingId])
                                : new Set<string>(),
                            newlyMinted: true,
                        };
                    stateByPair.set(key, nextState);
                    results.push({ outcome: "added", membershipRetained: true });
                    continue;
                }
                if (item.contribution.kind === "native") {
                    if (state.nativeContribution) {
                        results.push({ outcome: "unchanged", membershipRetained: true });
                    } else {
                        state.nativeContribution = true;
                        results.push({ outcome: "contribution_added", membershipRetained: true });
                    }
                    continue;
                }
                const bindingId = item.contribution.externalGroupBindingId;
                if (state.externalBindingIds.has(bindingId)) {
                    results.push({ outcome: "unchanged", membershipRetained: true });
                } else {
                    state.externalBindingIds.add(bindingId);
                    results.push({ outcome: "contribution_added", membershipRetained: true });
                }
                continue;
            }

            // desired === "absent"
            if (!state || !state.present) {
                results.push({ outcome: "unchanged", membershipRetained: false });
                continue;
            }
            let changed = false;
            if (item.contribution.kind === "native") {
                if (state.nativeContribution) {
                    state.nativeContribution = false;
                    changed = true;
                }
            } else {
                const bindingId = item.contribution.externalGroupBindingId;
                if (state.externalBindingIds.has(bindingId)) {
                    state.externalBindingIds.delete(bindingId);
                    changed = true;
                }
            }
            if (state.nativeContribution || state.externalBindingIds.size > 0) {
                results.push({
                    outcome: changed ? "contribution_removed" : "unchanged",
                    membershipRetained: true,
                });
            } else {
                state.present = false;
                removedGroupIds.add(item.teamGroupId);
                results.push({ outcome: "removed", membershipRetained: false });
            }
        }

        const activationNow = needsActivationTime ? await readTransactionDatabaseTime(tx) : null;
        const mintedHorizon = activationNow ? mintSessionAccessStartsAt(input.historyAccess, activationNow) : null;

        const membershipsToDelete: Array<{ teamGroupId: string; teamMembershipId: string }> = [];
        const membershipsToRecreate: Array<{
            teamId: string;
            teamGroupId: string;
            teamMembershipId: string;
            nativeContribution: boolean;
            sessionAccessStartsAt: Date | null;
        }> = [];
        const membershipsToCreate: Array<{
            teamId: string;
            teamGroupId: string;
            teamMembershipId: string;
            nativeContribution: boolean;
            sessionAccessStartsAt: Date | null;
        }> = [];
        const nativeTrueUpdates: Array<{ teamGroupId: string; teamMembershipId: string }> = [];
        const nativeFalseUpdates: Array<{ teamGroupId: string; teamMembershipId: string }> = [];
        const externalToDelete: Array<{
            teamGroupId: string;
            teamMembershipId: string;
            externalGroupBindingId: string;
        }> = [];
        const externalToCreate: Array<{
            teamGroupId: string;
            teamMembershipId: string;
            externalGroupBindingId: string;
        }> = [];

        for (const [key, state] of stateByPair) {
            const pair = uniquePairs.get(key)!;
            if (!state.existedInDb && !state.present) continue;
            if (state.existedInDb && !state.present) {
                // Deleting TeamGroupMembership cascades or we delete external contributions first.
                for (const bindingId of state.initialExternal) {
                    externalToDelete.push({
                        teamGroupId: pair.teamGroupId,
                        teamMembershipId: pair.teamMembershipId,
                        externalGroupBindingId: bindingId,
                    });
                }
                membershipsToDelete.push(pair);
                continue;
            }
            if (!state.existedInDb && state.present) {
                membershipsToCreate.push({
                    teamId: input.teamId,
                    teamGroupId: pair.teamGroupId,
                    teamMembershipId: pair.teamMembershipId,
                    nativeContribution: state.nativeContribution,
                    sessionAccessStartsAt: mintedHorizon,
                });
                for (const bindingId of state.externalBindingIds) {
                    externalToCreate.push({
                        teamGroupId: pair.teamGroupId,
                        teamMembershipId: pair.teamMembershipId,
                        externalGroupBindingId: bindingId,
                    });
                }
                continue;
            }
            // existedInDb && present
            if (state.newlyMinted) {
                // Removed and re-added within the same batch: mint fresh horizon by deleting then recreating.
                for (const bindingId of state.initialExternal) {
                    externalToDelete.push({
                        teamGroupId: pair.teamGroupId,
                        teamMembershipId: pair.teamMembershipId,
                        externalGroupBindingId: bindingId,
                    });
                }
                membershipsToDelete.push(pair);
                membershipsToRecreate.push({
                    teamId: input.teamId,
                    teamGroupId: pair.teamGroupId,
                    teamMembershipId: pair.teamMembershipId,
                    nativeContribution: state.nativeContribution,
                    sessionAccessStartsAt: mintedHorizon,
                });
                for (const bindingId of state.externalBindingIds) {
                    externalToCreate.push({
                        teamGroupId: pair.teamGroupId,
                        teamMembershipId: pair.teamMembershipId,
                        externalGroupBindingId: bindingId,
                    });
                }
                continue;
            }
            if (state.nativeContribution !== state.initialNative) {
                if (state.nativeContribution) nativeTrueUpdates.push(pair);
                else nativeFalseUpdates.push(pair);
            }
            for (const bindingId of state.initialExternal) {
                if (!state.externalBindingIds.has(bindingId)) {
                    externalToDelete.push({
                        teamGroupId: pair.teamGroupId,
                        teamMembershipId: pair.teamMembershipId,
                        externalGroupBindingId: bindingId,
                    });
                }
            }
            for (const bindingId of state.externalBindingIds) {
                if (!state.initialExternal.has(bindingId)) {
                    externalToCreate.push({
                        teamGroupId: pair.teamGroupId,
                        teamMembershipId: pair.teamMembershipId,
                        externalGroupBindingId: bindingId,
                    });
                }
            }
        }

        for (const chunk of portableQueryChunks({ values: externalToDelete, bindingsPerValue: 3 })) {
            await tx.teamGroupMembershipExternalContribution.deleteMany({
                where: { OR: [...chunk] },
            });
        }
        for (const chunk of portableQueryChunks({ values: membershipsToDelete, bindingsPerValue: 2 })) {
            await tx.teamGroupMembership.deleteMany({
                where: { OR: [...chunk] },
            });
        }
        const allCreates = [...membershipsToCreate, ...membershipsToRecreate];
        for (const chunk of portableQueryChunks({ values: allCreates, bindingsPerValue: 5 })) {
            await tx.teamGroupMembership.createMany({ data: [...chunk] });
        }
        for (const chunk of portableQueryChunks({ values: nativeTrueUpdates, bindingsPerValue: 2, fixedBindings: 1 })) {
            await tx.teamGroupMembership.updateMany({
                where: { OR: [...chunk] },
                data: { nativeContribution: true },
            });
        }
        for (const chunk of portableQueryChunks({ values: nativeFalseUpdates, bindingsPerValue: 2, fixedBindings: 1 })) {
            await tx.teamGroupMembership.updateMany({
                where: { OR: [...chunk] },
                data: { nativeContribution: false },
            });
        }
        if (externalToCreate.length > 0) {
            const rawTx = tx as Partial<Pick<Tx, "$executeRaw">>;
            if (typeof rawTx.$executeRaw === "function") {
                const { sql, identifier, mysql } = storageSql();
                const table = identifier("TeamGroupMembershipExternalContribution");
                const groupCol = identifier("teamGroupId");
                const memCol = identifier("teamMembershipId");
                const bindingCol = identifier("externalGroupBindingId");
                const insert = sql.raw(mysql ? "INSERT IGNORE INTO" : "INSERT INTO");
                const onConflict = sql.raw(mysql ? "" : "ON CONFLICT DO NOTHING");
                for (const chunk of portableQueryChunks({ values: externalToCreate, bindingsPerValue: 3 })) {
                    const values = sql.join(
                        chunk.map((row) => sql.sql`(${row.teamGroupId}, ${row.teamMembershipId}, ${row.externalGroupBindingId})`),
                        ", ",
                    );
                    await rawTx.$executeRaw(sql.sql`
                        ${insert} ${table} (${groupCol}, ${memCol}, ${bindingCol})
                        VALUES ${values}
                        ${onConflict}
                    `);
                }
            } else {
                for (const chunk of portableQueryChunks({ values: externalToCreate, bindingsPerValue: 3 })) {
                    await tx.teamGroupMembershipExternalContribution.createMany({ data: [...chunk] });
                }
            }
        }
        if (removedGroupIds.size > 0) {
            await advanceBrokerJobRevisionsForGroupsInTx(tx, {
                teamId: input.teamId,
                teamGroupIds: [...removedGroupIds],
            });
        }

        return results;
    });
}
