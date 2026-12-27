import { validateTeamGroupNameV1 } from "@happier-dev/protocol/teams";

import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { endTeamPlanForMemberInTx, endTeamPlanForMembersInTx } from "@/app/plans/accountPlanEntitlement";
import { scheduleTeamSeatSyncInTx } from "@/app/billing/teamSeats";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { isSeatedTeamRole } from "./effectiveMembership";
import { assertTeamCanReactivateMemberInTx, hasActiveTeamPlan } from "./teamGrowth";
import { sessionHistoryAccessOf } from "./sessionHistory";
import { acquireAccountChangePublicationLocksInTx, assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication } from "@/app/changes/markAccountChanged";
import { acquireTeamMutationAccountAdmissionInTx, hasAdmittedTeamSessionAccessScopeInTx, withTeamSessionAccessEffectsInTx, type TeamMutationAdmissionScope, type TeamSessionAccessImpacts } from "./sessionAccessEffects";
import {
    TeamExternalGroupBindingMode,
    TeamMembershipStatus,
    TeamRole,
    type SessionHistoryAccess,
} from "@/storage/enums.generated";
import {
    applyTeamGroupContributionInTx,
    applyTeamGroupContributionsBatchInTx,
    type TeamGroupContributionBatchItem,
    type TeamGroupContributionOutcome,
} from "../groups/groupContributions";
import { publishTeamChangedInTx } from "../teamChanges";
import { admitTeamMemberInTx, queueTeamSeatRequestInTx, setTeamMembershipStatusInTx, type TeamMemberAdmissionResult } from "./membershipService";
import { revokeTeamCredentialExternalApiKeysForMembershipInTx, revokeTeamCredentialExternalApiKeysForMembershipsInTx } from "../credentials/externalApiKey";
import { advanceBrokerJobRevisionsForGroupsInTx } from "../credentials/brokerJobWithdrawal";
import { revokeTeamCredentialAudienceForMembershipInTx, revokeTeamCredentialAudienceForMembershipsInTx } from "../credentials/resourceAudience";
import { prepareTeamGroupNameForAutomatedWriteInTx } from "../groups/privateLabels";

/**
 * The external-fact transaction seam.
 *
 * These four adapters are the *only* way an enterprise directory changes native
 * Team authorization. They delegate to the same membership and Group-contribution
 * owners the native UI uses, which is what makes "one membership writer" a
 * property of the code rather than a convention each reconciler must remember.
 *
 * Every adapter takes the caller's existing transaction. The caller prepares
 * complete evidence outside it and applies the whole set inside one transaction,
 * so an initial import or a source revocation is never observable as partially
 * committed native access. No adapter starts its own transaction, calls an
 * external API, or returns a cursor for "the rest of the access changes".
 *
 * External state is provenance, never authorization: nothing here reads a
 * provider claim, an eligibility status, or a directory projection to decide
 * whether access is permitted. It decides only which canonical row a confirmed
 * external observation maps to.
 */

/** Which Lane 03 owner is speaking. Both kinds can own Group bindings today. */
export type ExternalFactOwner =
    | Readonly<{ kind: "directory_source"; directorySourceId: string }>
    | Readonly<{ kind: "identity_connection"; teamIdentityConnectionId: string }>;

/** Exact external owner of this one membership mutation. */
export type ExternalMemberSource =
    | Readonly<{
        kind: "directory_source";
        directorySourceId: string;
        externalUserId: string;
    }>
    | Readonly<{
        kind: "identity_connection";
        teamIdentityConnectionId: string;
    }>;

export type ExternalMembershipDesiredState = "active" | "suspended" | "absent";

export type ExternalMembershipResult =
    | Readonly<{
        status: "applied" | "unchanged";
        teamMembershipId: string | null;
        accountId: string;
    }>
    /**
     * The membership exists and is managed by native administration or by a
     * different source. This source contributes no lifetime change, and the
     * membership it names stays exactly as it is. It is deliberately not a
     * conflict: a second directory that observes the same person still has
     * valid Group evidence for that membership.
     */
    | Readonly<{ status: "managed_elsewhere"; teamMembershipId: string }>
    | Readonly<{ status: "seat_pending"; requestId: string; accountId: string }>
    /** The source's own binding is corrupt — it names somebody else's row. */
    | Readonly<{ status: "management_conflict" }>
    | Readonly<{ status: "admission_refused"; refusal: Extract<TeamMemberAdmissionResult, { ok: false }> }>
    | Readonly<{ status: "source_not_found" }>;

async function readSourceInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; directorySourceId: string }>,
): Promise<boolean> {
    const source = await tx.teamDirectorySource.findUnique({
        where: { id: input.directorySourceId },
        select: { teamId: true },
    });
    // The source's own row proves which Team it may write to. A caller-asserted
    // Team is a claim, and a source from another Team must not reach this one.
    return source?.teamId === input.teamId;
}

/**
 * Apply one confirmed external membership observation.
 *
 * Ownership is the load-bearing rule. A membership this source already owns is
 * updated; a native membership, or one owned by a different source, is reported
 * as a conflict and left exactly as it is. That is what stops a reconciler from
 * silently taking over offboarding authority for somebody an administrator
 * added by hand — the deliberate conversion has its own explicit action.
 *
 * A directory activation always admits at `member`. Provider roles never map to
 * Team owner or admin without an explicitly approved mapping, and there is none.
 */
export async function applyExternalTeamMembershipInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        accountId: string;
        source: ExternalMemberSource;
        desired: ExternalMembershipDesiredState;
        /**
         * Legacy prepared hint, intentionally ignored. The current Team default
         * is reread by this final transaction before a lifetime is minted.
         */
        historyAccess: SessionHistoryAccess;
        sessionAccessImpacts?: TeamSessionAccessImpacts;
        /** `false` lets a set-oriented caller publish once for its whole batch. */
        publishChange?: boolean;
    }>,
): Promise<ExternalMembershipResult> {
    const membershipChange = { kind: "teamMembership" as const, teamId: input.teamId };
    if (!hasAdmittedTeamSessionAccessScopeInTx(tx, input.sessionAccessImpacts, {
        teamId: input.teamId, accountIds: [input.accountId], change: membershipChange,
    })) {
        await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: input.teamId, accountIds: [input.accountId], affectedAccountIds: [input.accountId], membershipChange,
        });
    }
    if (input.source.kind === "directory_source") {
        if (!await readSourceInTx(tx, {
            teamId: input.teamId,
            directorySourceId: input.source.directorySourceId,
        })) return { status: "source_not_found" };
    } else {
        const connection = await tx.teamIdentityConnection.findUnique({
            where: { id: input.source.teamIdentityConnectionId },
            select: { teamId: true },
        });
        if (connection?.teamId !== input.teamId) return { status: "source_not_found" };
    }
    const team = await tx.team.findUnique({
        where: { id: input.teamId },
        select: { defaultSessionHistoryAccess: true, paidSeats: true, planEndsAt: true, autoApproveSeats: true },
    });
    if (!team) return { status: "source_not_found" };

    const identity = input.source.kind === "directory_source"
        ? await tx.teamProvisionedIdentity.findUnique({
            where: {
                directorySourceId_externalUserId: {
                    directorySourceId: input.source.directorySourceId,
                    externalUserId: input.source.externalUserId,
                },
            },
            select: { id: true, boundAccountId: true, teamMembershipId: true },
        })
        : null;
    if (input.source.kind === "directory_source" && !identity) return { status: "source_not_found" };
    if (identity && identity.boundAccountId !== input.accountId) return { status: "management_conflict" };

    const existing = await tx.teamMembership.findUnique({
        where: { teamId_accountId: { teamId: input.teamId, accountId: input.accountId } },
        select: {
            id: true,
            status: true,
            role: true,
            sessionAccessStartsAt: true,
            provisionedIdentity: { select: { id: true } },
            identityConnectionManagement: { select: { teamIdentityConnectionId: true } },
        },
    });

    if (existing) {
        // A manager pointer that names a different Account's membership is a
        // corrupt binding, not a second manager, and must not be written past.
        if (
            input.source.kind === "directory_source"
            && identity!.teamMembershipId !== null
            && identity!.teamMembershipId !== existing.id
        ) return { status: "management_conflict" };
        const ownsLifetime = input.source.kind === "directory_source"
            ? existing.id === identity?.teamMembershipId
                && existing.identityConnectionManagement === null
            // A sign-in never undoes a suspension: that is the Team administrator's decision.
            : existing.status === TeamMembershipStatus.active
                && existing.provisionedIdentity === null
                && existing.identityConnectionManagement?.teamIdentityConnectionId
                    === input.source.teamIdentityConnectionId;
        // Somebody else owns this lifetime. The source neither seizes it nor
        // ends it: a source cannot offboard a person it did not admit. It
        // reports the membership so the caller can still consume the source's
        // own Group evidence against it.
        if (!ownsLifetime) {
            return input.desired === "absent"
                ? { status: "unchanged", teamMembershipId: existing.id, accountId: input.accountId }
                : { status: "managed_elsewhere", teamMembershipId: existing.id };
        }
    }

    return withTeamSessionAccessEffectsInTx(tx, {
        teamId: input.teamId,
        accountIds: [input.accountId],
        sessionAccessImpacts: input.sessionAccessImpacts,
    }, async (sessionAccessImpacts) => {
        if (input.desired === "absent") {
            if (!existing) return { status: "unchanged", teamMembershipId: null, accountId: input.accountId };
            // Confirmed source removal ends the lifetime it owns. Group rows and
            // their contributions — including other sources' — cascade with it,
            // because a Group source cannot keep somebody in a Team it does not
            // manage. The removal preview discloses that consequence.
            await revokeTeamCredentialExternalApiKeysForMembershipInTx(tx, {
                teamId: input.teamId,
                membershipId: existing.id,
                actor: { kind: "system" },
            });
            await revokeTeamCredentialAudienceForMembershipInTx(tx, {
                teamId: input.teamId,
                teamMembershipId: existing.id,
                accountId: input.accountId,
                actor: { kind: "system" },
            });
            await endTeamPlanForMemberInTx(tx, input.accountId, input.teamId);
            await tx.teamMembership.delete({ where: { id: existing.id } });
            if (existing.status === "active" && isSeatedTeamRole(existing.role)) scheduleTeamSeatSyncInTx(tx, input.teamId);
            if (input.publishChange !== false) {
                await publishTeamChangedInTx(tx, {
                    teamId: input.teamId,
                    additionalAccountIds: [input.accountId],
                });
            }
            return { status: "applied", teamMembershipId: null, accountId: input.accountId };
        }

        const desiredStatus = input.desired === "suspended"
            ? TeamMembershipStatus.suspended
            : TeamMembershipStatus.active;

        if (!existing) {
            if (desiredStatus === TeamMembershipStatus.suspended) {
                // A suspended user who has never been admitted has no access to
                // revoke; creating a suspended membership would invent a lifetime.
                return { status: "unchanged", teamMembershipId: null, accountId: input.accountId };
            }
            const admitted = await admitTeamMemberInTx(tx, {
                teamId: input.teamId,
                accountId: input.accountId,
                role: TeamRole.member,
                historyAccess: team.defaultSessionHistoryAccess,
                sessionAccessImpacts,
                seatRequestContext: input.source.kind === "directory_source"
                    ? { provisionedIdentityId: identity!.id }
                    : { teamIdentityConnectionId: input.source.teamIdentityConnectionId },
                publishSeatRequestChange: input.publishChange,
            });
            if (!admitted.ok) return { status: "admission_refused", refusal: admitted };
            if (admitted.outcome === "seat_pending") {
                return { status: "seat_pending", requestId: admitted.requestId, accountId: input.accountId };
            }
            if (admitted.outcome !== "added") return { status: "management_conflict" };
            if (input.source.kind === "directory_source") {
                await tx.teamProvisionedIdentity.update({
                    where: { id: identity!.id },
                    data: {
                        teamMembershipId: admitted.membership.teamMembershipId,
                        teamMembershipTeamId: input.teamId,
                    },
                    select: { id: true },
                });
            } else {
                await tx.teamMembershipIdentityConnectionManagement.create({
                    data: {
                        teamMembershipId: admitted.membership.teamMembershipId,
                        teamId: input.teamId,
                        teamIdentityConnectionId: input.source.teamIdentityConnectionId,
                    },
                    select: { teamMembershipId: true },
                });
            }
            if (input.publishChange !== false) {
                await publishTeamChangedInTx(tx, {
                    teamId: input.teamId,
                    additionalAccountIds: [input.accountId],
                });
            }
            return {
                status: "applied",
                teamMembershipId: admitted.membership.teamMembershipId,
                accountId: input.accountId,
            };
        }

        if (existing.status === desiredStatus) {
            // A replay changes nothing — not the lifetime, not the role, and above
            // all not the retained history horizon.
            return { status: "unchanged", teamMembershipId: existing.id, accountId: input.accountId };
        }
        if (desiredStatus === TeamMembershipStatus.active) {
            const now = await readTransactionDatabaseTime(tx);
            if (isSeatedTeamRole(existing.role) && hasActiveTeamPlan(team, now)) {
                const queued = await queueTeamSeatRequestInTx(tx, {
                    teamId: input.teamId, accountId: input.accountId, requestedRole: existing.role,
                    historyAccess: sessionHistoryAccessOf(existing.sessionAccessStartsAt),
                    autoApproveSeats: team.autoApproveSeats,
                    context: input.source.kind === "directory_source"
                        ? { provisionedIdentityId: identity!.id }
                        : { teamIdentityConnectionId: input.source.teamIdentityConnectionId },
                    publishChange: input.publishChange,
                });
                return queued.ok
                    ? { status: "seat_pending", requestId: queued.requestId, accountId: input.accountId }
                    : { status: "admission_refused", refusal: queued };
            }
            const refusal = await assertTeamCanReactivateMemberInTx(tx, {
                teamId: input.teamId, now, role: existing.role, teamPlan: team,
            });
            if (refusal) return { status: "admission_refused", refusal };
        }
        await setTeamMembershipStatusInTx(tx, {
            teamId: input.teamId,
            membershipId: existing.id,
            accountId: input.accountId,
            status: desiredStatus,
            sessionAccessImpacts,
        });
        if (input.publishChange !== false) {
            await publishTeamChangedInTx(tx, {
                teamId: input.teamId,
                additionalAccountIds: [input.accountId],
            });
        }
        return { status: "applied", teamMembershipId: existing.id, accountId: input.accountId };
    });
}

/**
 * The projected directory people whose Group evidence may contribute a Group
 * row — the one eligibility rule for every directory contribution path
 * (reconciliation, sign-in materialization, mapping) and for this owner.
 *
 * An active person contributes. A suspended person contributes only while this
 * source also owns the person's Team lifetime (`teamMembershipId`): that
 * lifetime is suspended with them, so its Group row is retained dormant with
 * its horizon and returns on reactivation (child 05 §8, Lane 01 horizon
 * retention). When native administration or another owner keeps the lifetime
 * active, a deactivated person's contribution from THIS source is withdrawn —
 * otherwise their Group access stays effective after offboarding. Only this
 * binding's contribution goes; the parent membership and every other
 * contribution are untouched.
 */
export function directoryGroupContributorIdentityWhere() {
    return {
        boundAccountId: { not: null },
        OR: [
            { state: "active" as const },
            { state: "suspended" as const, teamMembershipId: { not: null } },
        ],
    };
}

/**
 * A management handoff can end a suspended identity's dormant-contribution
 * eligibility without a new directory observation. Reconcile that exact source
 * now, through the same contribution owner, instead of waiting for its next sync.
 * Active identities still contribute independently of who owns the Team lifetime.
 */
export async function withdrawIneligibleDirectoryGroupContributionsInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        teamMembershipId: string;
        accountId: string;
        directorySourceId: string;
        releasedIdentityState: "active" | "suspended" | "deleted";
        sessionAccessImpacts: TeamSessionAccessImpacts;
    }>,
): Promise<void> {
    // Only suspension eligibility depends on owning the Team lifetime. Active
    // people still contribute; partial roster evidence cannot revoke them here.
    if (input.releasedIdentityState !== "suspended") return;
    const projectedMembers = await tx.teamDirectoryGroupMember.findMany({
        where: {
            directorySourceId: input.directorySourceId,
            identity: { ...directoryGroupContributorIdentityWhere(), boundAccountId: input.accountId },
        },
        select: { externalGroupId: true },
    });
    const contributions = await tx.teamGroupMembershipExternalContribution.findMany({
        where: {
            teamMembershipId: input.teamMembershipId,
            binding: { teamId: input.teamId, directorySourceId: input.directorySourceId },
        },
        select: { teamGroupId: true, externalGroupBindingId: true, binding: { select: { externalGroupId: true } } },
    });
    const eligibleGroupIds = new Set(projectedMembers.map((member) => member.externalGroupId));
    const ineligible = contributions.filter(
        (contribution) => !eligibleGroupIds.has(contribution.binding.externalGroupId),
    );
    if (ineligible.length === 0) return;
    await applyTeamGroupContributionsBatchInTx(tx, {
        teamId: input.teamId,
        items: ineligible.map((contribution) => ({
            teamGroupId: contribution.teamGroupId,
            teamMembershipId: input.teamMembershipId,
            accountId: input.accountId,
            contribution: { kind: "external" as const, externalGroupBindingId: contribution.externalGroupBindingId },
            desired: "absent" as const,
        })),
        // Removal never mints a horizon; retained union members keep theirs.
        historyAccess: "from_membership",
        sessionAccessImpacts: input.sessionAccessImpacts,
    });
}

export type ExternalGroupContributionResult =
    | Readonly<{ status: "ok"; outcome: TeamGroupContributionOutcome }>
    | Readonly<{ status: "binding_not_found" }>
    | Readonly<{ status: "group_archived" }>
    | Readonly<{ status: "not_team_member" }>;

/**
 * Add or remove one exact source contribution to a Group roster.
 *
 * The binding is validated against both the Team and the Group it claims to
 * target, because an id-only check would let a valid binding for Group A
 * contribute to Group B. Beyond that this is a plain set-union write: no
 * precedence, no overwrite, and no ability to remove another source's or the
 * native contribution.
 */
export async function applyExternalGroupContributionInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        groupId: string;
        accountId: string;
        externalGroupBindingId: string;
        desired: "present" | "absent";
        /**
         * Legacy prepared hint, intentionally ignored. The current Team default
         * is reread by this final transaction before the first contribution.
         */
        historyAccess: SessionHistoryAccess;
        sessionAccessImpacts?: TeamSessionAccessImpacts;
        /** `false` lets a set-oriented caller publish once for its whole batch. */
        publishChange?: boolean;
    }>,
): Promise<ExternalGroupContributionResult> {
    const groupChange = { kind: "teamGroupMembership" as const, teamId: input.teamId, teamGroupIds: [input.groupId] };
    if (!hasAdmittedTeamSessionAccessScopeInTx(tx, input.sessionAccessImpacts, {
        teamId: input.teamId, accountIds: [input.accountId], change: groupChange,
    })) {
        await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: input.teamId, accountIds: [input.accountId], affectedAccountIds: [input.accountId], membershipChange: groupChange,
        });
    }
    const binding = await tx.teamExternalGroupBinding.findUnique({
        where: { id: input.externalGroupBindingId },
        select: {
            id: true,
            teamId: true,
            teamGroupId: true,
            directorySourceId: true,
            externalGroupId: true,
            group: { select: { archivedAt: true } },
        },
    });
    if (
        !binding
        || binding.teamId !== input.teamId
        || binding.teamGroupId !== input.groupId
    ) {
        return { status: "binding_not_found" };
    }

    const membership = await tx.teamMembership.findUnique({
        where: { teamId_accountId: { teamId: input.teamId, accountId: input.accountId } },
        select: { id: true },
    });
    // Group membership hangs on the Team-membership lifetime. A directory that
    // has not yet produced the Team membership contributes nothing rather than
    // creating an orphan the composite foreign key would reject anyway.
    if (!membership) return { status: "not_team_member" };

    // Archiving retains existing grants, and reconciliation must still be able
    // to remove one while archived. It must not create a new dormant grant that
    // would become effective merely because an administrator later restores the
    // Group. Enforce that lifecycle boundary before requiring fresh directory
    // projection evidence: an archived target is the decisive reason no new
    // contribution may be admitted.
    if (binding.group.archivedAt !== null && input.desired === "present") {
        const retainedContribution = await tx.teamGroupMembershipExternalContribution.findUnique({
            where: {
                teamGroupId_teamMembershipId_externalGroupBindingId: {
                    teamGroupId: binding.teamGroupId,
                    teamMembershipId: membership.id,
                    externalGroupBindingId: binding.id,
                },
            },
            select: { externalGroupBindingId: true },
        });
        if (!retainedContribution) return { status: "group_archived" };
    }

    if (binding.directorySourceId !== null && input.desired === "present") {
        // Structural Team membership is only the target address. For a
        // directory-owned binding, the source's exact person/Group projection
        // must still bind this Account before the adapter can materialize
        // native authorization. Whether this source also manages the Team
        // lifetime is a separate question and deliberately not asked here: a
        // natively invited person, or one a second directory admitted, still
        // has exact Group evidence from this source. This consumes Lane 03
        // evidence without making it an authorization store: the resulting
        // TeamGroupMembership remains the only fact Lane 04 reads.
        const projectedMember = await tx.teamDirectoryGroupMember.findFirst({
            where: {
                directorySourceId: binding.directorySourceId,
                externalGroupId: binding.externalGroupId,
                identity: {
                    ...directoryGroupContributorIdentityWhere(),
                    boundAccountId: input.accountId,
                },
            },
            select: { externalUserId: true },
        });
        if (!projectedMember) return { status: "binding_not_found" };
    }

    // External reconciliation does not carry horizon policy authority. Reread
    // the current Team default in the final transaction that creates the first
    // effective Group contribution, so prepared/stale source input cannot mint
    // the wrong history horizon.
    const team = await tx.team.findUnique({
        where: { id: input.teamId },
        select: { defaultSessionHistoryAccess: true },
    });
    if (!team) return { status: "binding_not_found" };

    const applied = await applyTeamGroupContributionInTx(tx, {
        teamId: input.teamId,
        teamGroupId: binding.teamGroupId,
        teamMembershipId: membership.id,
        contribution: { kind: "external", externalGroupBindingId: binding.id },
        desired: input.desired,
        historyAccess: team.defaultSessionHistoryAccess,
        sessionAccessImpacts: input.sessionAccessImpacts,
    });
    if (applied.outcome !== "unchanged" && input.publishChange !== false) {
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
    }
    return { status: "ok", outcome: applied.outcome };
}

export type ExternalGroupContributionBatchItem = Readonly<{
    groupId: string;
    accountId: string;
    externalGroupBindingId: string;
    desired: "present" | "absent";
}>;

/**
 * Set-oriented batch companion to `applyExternalGroupContributionInTx`.
 * Preloads bindings, memberships, archived retention checks, directory member
 * evidence, and the Team horizon default in O(1) chunked queries, then applies
 * all valid contributions through `applyTeamGroupContributionsBatchInTx`.
 */
export async function applyExternalGroupContributionsBatchInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        items: readonly ExternalGroupContributionBatchItem[];
        historyAccess: SessionHistoryAccess;
        sessionAccessImpacts?: TeamSessionAccessImpacts;
        publishChange?: boolean;
    }>,
): Promise<ExternalGroupContributionResult[]> {
    if (input.items.length === 0) return [];
    if (input.items.length === 1) {
        const only = input.items[0]!;
        return [await applyExternalGroupContributionInTx(tx, {
            teamId: input.teamId,
            groupId: only.groupId,
            accountId: only.accountId,
            externalGroupBindingId: only.externalGroupBindingId,
            desired: only.desired,
            historyAccess: input.historyAccess,
            sessionAccessImpacts: input.sessionAccessImpacts,
            publishChange: input.publishChange,
        })];
    }

    const uniqueGroupIds = [...new Set(input.items.map((item) => item.groupId))];
    const uniqueAccountIds = [...new Set(input.items.map((item) => item.accountId))];
    const groupChange = {
        kind: "teamGroupMembership" as const,
        teamId: input.teamId,
        teamGroupIds: uniqueGroupIds,
    };
    if (!hasAdmittedTeamSessionAccessScopeInTx(tx, input.sessionAccessImpacts, {
        teamId: input.teamId,
        accountIds: uniqueAccountIds,
        change: groupChange,
    })) {
        await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: input.teamId,
            accountIds: uniqueAccountIds,
            affectedAccountIds: uniqueAccountIds,
            membershipChange: groupChange,
        });
    }

    const uniqueBindingIds = [...new Set(input.items.map((item) => item.externalGroupBindingId))];
    const bindingById = new Map<string, Readonly<{
        id: string;
        teamId: string;
        teamGroupId: string;
        directorySourceId: string | null;
        externalGroupId: string;
        group: Readonly<{ archivedAt: Date | null }>;
    }>>();
    for (const chunk of portableQueryChunks({ values: uniqueBindingIds, bindingsPerValue: 1 })) {
        const rows = await tx.teamExternalGroupBinding.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                teamId: true,
                teamGroupId: true,
                directorySourceId: true,
                externalGroupId: true,
                group: { select: { archivedAt: true } },
            },
        });
        for (const row of rows) bindingById.set(row.id, row);
    }

    const membershipIdByAccountId = new Map<string, string>();
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.teamMembership.findMany({
            where: { teamId: input.teamId, accountId: { in: [...chunk] } },
            select: { id: true, accountId: true },
        });
        for (const row of rows) membershipIdByAccountId.set(row.accountId, row.id);
    }

    // Preload archived retained contributions for archived bindings with desired === "present".
    const archivedCheckTuples: Array<{
        teamGroupId: string;
        teamMembershipId: string;
        externalGroupBindingId: string;
    }> = [];
    const archivedCheckSeen = new Set<string>();
    // Preload directory member evidence grouped by directorySourceId for directory-owned present items.
    const dirChecksBySource = new Map<string, { externalGroupIds: Set<string>; accountIds: Set<string> }>();

    for (const item of input.items) {
        if (item.desired !== "present") continue;
        const binding = bindingById.get(item.externalGroupBindingId);
        if (!binding || binding.teamId !== input.teamId || binding.teamGroupId !== item.groupId) continue;
        const membershipId = membershipIdByAccountId.get(item.accountId);
        if (!membershipId) continue;
        if (binding.group.archivedAt !== null) {
            const key = `${binding.teamGroupId}\u0000${membershipId}\u0000${binding.id}`;
            if (!archivedCheckSeen.has(key)) {
                archivedCheckSeen.add(key);
                archivedCheckTuples.push({
                    teamGroupId: binding.teamGroupId,
                    teamMembershipId: membershipId,
                    externalGroupBindingId: binding.id,
                });
            }
        }
        if (binding.directorySourceId !== null) {
            let bucket = dirChecksBySource.get(binding.directorySourceId);
            if (!bucket) {
                bucket = { externalGroupIds: new Set(), accountIds: new Set() };
                dirChecksBySource.set(binding.directorySourceId, bucket);
            }
            bucket.externalGroupIds.add(binding.externalGroupId);
            bucket.accountIds.add(item.accountId);
        }
    }

    const retainedArchivedKeys = new Set<string>();
    for (const chunk of portableQueryChunks({ values: archivedCheckTuples, bindingsPerValue: 3 })) {
        const rows = await tx.teamGroupMembershipExternalContribution.findMany({
            where: { OR: [...chunk] },
            select: { teamGroupId: true, teamMembershipId: true, externalGroupBindingId: true },
        });
        for (const row of rows) {
            retainedArchivedKeys.add(`${row.teamGroupId}\u0000${row.teamMembershipId}\u0000${row.externalGroupBindingId}`);
        }
    }

    const projectedMemberKeys = new Set<string>();
    for (const [directorySourceId, bucket] of dirChecksBySource) {
        const extGroupIds = [...bucket.externalGroupIds];
        const accIds = [...bucket.accountIds];
        // Leave half the portable bind budget for the Account filter.
        for (const extGroupChunk of portableQueryChunks({ values: extGroupIds, bindingsPerValue: 2, fixedBindings: 16 })) {
            for (const accChunk of portableQueryChunks({ values: accIds, bindingsPerValue: 1, fixedBindings: extGroupChunk.length + 16 })) {
                const rows = await tx.teamDirectoryGroupMember.findMany({
                    where: {
                        directorySourceId,
                        externalGroupId: { in: [...extGroupChunk] },
                        identity: {
                            ...directoryGroupContributorIdentityWhere(),
                            boundAccountId: { in: [...accChunk] },
                        },
                    },
                    select: {
                        externalGroupId: true,
                        identity: { select: { boundAccountId: true } },
                    },
                });
                for (const row of rows) {
                    if (row.identity.boundAccountId) {
                        projectedMemberKeys.add(`${directorySourceId}\u0000${row.externalGroupId}\u0000${row.identity.boundAccountId}`);
                    }
                }
            }
        }
    }

    const team = await tx.team.findUnique({
        where: { id: input.teamId },
        select: { defaultSessionHistoryAccess: true },
    });

    const results: Array<ExternalGroupContributionResult | undefined> = new Array(input.items.length);
    const batchItems: TeamGroupContributionBatchItem[] = [];
    const batchResultIndices: number[] = [];

    for (let i = 0; i < input.items.length; i++) {
        const item = input.items[i]!;
        const binding = bindingById.get(item.externalGroupBindingId);
        if (!binding || binding.teamId !== input.teamId || binding.teamGroupId !== item.groupId) {
            results[i] = { status: "binding_not_found" };
            continue;
        }
        const membershipId = membershipIdByAccountId.get(item.accountId);
        if (!membershipId) {
            results[i] = { status: "not_team_member" };
            continue;
        }
        if (binding.group.archivedAt !== null && item.desired === "present") {
            const key = `${binding.teamGroupId}\u0000${membershipId}\u0000${binding.id}`;
            if (!retainedArchivedKeys.has(key)) {
                results[i] = { status: "group_archived" };
                continue;
            }
        }
        if (binding.directorySourceId !== null && item.desired === "present") {
            const dirKey = `${binding.directorySourceId}\u0000${binding.externalGroupId}\u0000${item.accountId}`;
            if (!projectedMemberKeys.has(dirKey)) {
                results[i] = { status: "binding_not_found" };
                continue;
            }
        }
        if (!team) {
            results[i] = { status: "binding_not_found" };
            continue;
        }
        batchItems.push({
            teamGroupId: binding.teamGroupId,
            teamMembershipId: membershipId,
            accountId: item.accountId,
            contribution: { kind: "external", externalGroupBindingId: binding.id },
            desired: item.desired,
        });
        batchResultIndices.push(i);
    }

    let anyChanged = false;
    if (batchItems.length > 0 && team) {
        const appliedResults = await applyTeamGroupContributionsBatchInTx(tx, {
            teamId: input.teamId,
            items: batchItems,
            historyAccess: team.defaultSessionHistoryAccess,
            sessionAccessImpacts: input.sessionAccessImpacts,
        });
        for (let k = 0; k < appliedResults.length; k++) {
            const applied = appliedResults[k]!;
            if (applied.outcome !== "unchanged") anyChanged = true;
            results[batchResultIndices[k]!] = { status: "ok", outcome: applied.outcome };
        }
    }

    if (anyChanged && input.publishChange !== false) {
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
    }
    return results as ExternalGroupContributionResult[];
}

export type ExternalManagedGroupResult =
    | Readonly<{ status: "applied" | "unchanged"; teamGroupId: string }>
    | Readonly<{ status: "binding_not_found" }>
    | Readonly<{ status: "not_metadata_owner" }>;

/**
 * The metadata lifecycle of a Group a directory created.
 *
 * Only a `directory_created` binding may drive this, and at most one such
 * binding may target a Group, so there is one metadata owner and no precedence
 * question. `retired` archives the Group: rows and horizons are retained, and
 * restoring it re-enables exactly the grants that are still valid. Nothing here
 * deletes a roster.
 *
 * A directory rename uses the label's stored privacy arm rather than a current
 * or synthetic author. It reseals the transient source name to today's Team
 * audience and never retains a plaintext comparison or name-derived key.
 */
export async function applyExternalManagedGroupInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        externalGroupBindingId: string;
        desired: "active" | "retired";
        sourceDisplayName?: string;
        sessionAccessImpacts?: TeamSessionAccessImpacts;
        /** `false` lets a set-oriented caller publish once for its whole batch. */
        publishChange?: boolean;
    }>,
): Promise<ExternalManagedGroupResult> {
    const binding = await tx.teamExternalGroupBinding.findUnique({
        where: { id: input.externalGroupBindingId },
        select: { id: true, teamId: true, teamGroupId: true, bindingMode: true },
    });
    if (!binding || binding.teamId !== input.teamId) return { status: "binding_not_found" };
    if (binding.bindingMode !== TeamExternalGroupBindingMode.directory_created) {
        // A native-target Group keeps native metadata authority even while this
        // source contributes members to it.
        return { status: "not_metadata_owner" };
    }

    const group = await tx.teamGroup.findUnique({
        where: { id: binding.teamGroupId },
        select: { id: true, name: true, archivedAt: true },
    });
    if (!group) return { status: "binding_not_found" };

    const shouldArchive = input.desired === "retired";
    const archivedAt = shouldArchive ? (group.archivedAt ?? new Date()) : null;
    const archiveChanged = (group.archivedAt !== null) !== shouldArchive;

    let renamed = false;
    let name = group.name;
    if (input.sourceDisplayName !== undefined) {
        const candidate = validateTeamGroupNameV1(input.sourceDisplayName);
        if (candidate.status === "ok") {
            const sealed = await prepareTeamGroupNameForAutomatedWriteInTx({
                tx,
                teamId: input.teamId,
                groupId: group.id,
                currentSerialized: group.name,
                nextValue: candidate.name,
            });
            if (sealed.kind === "ready") {
                name = sealed.serialized;
                renamed = true;
            }
        }
    }

    if (!archiveChanged && !renamed) return { status: "unchanged", teamGroupId: group.id };

    return withTeamSessionAccessEffectsInTx(tx, {
        teamId: input.teamId, teamGroupId: group.id, sessionAccessImpacts: input.sessionAccessImpacts,
    }, async () => {
        await tx.teamGroup.update({
            where: { id: group.id },
            data: { archivedAt, name },
            select: { id: true },
        });
        if (input.publishChange !== false) {
            await publishTeamChangedInTx(tx, { teamId: input.teamId });
        }
        return { status: "applied", teamGroupId: group.id };
    });
}

export type ExternalSourceRevocationResult = Readonly<{
    /** Effective Group memberships that lost this source's contribution. */
    contributionsRemoved: number;
    /** Membership lifetimes this source owned and therefore ended. */
    membershipsRemoved: number;
    affectedAccountIds: readonly string[];
}>;

export type ExternalGroupBindingRemovalResult =
    | Readonly<{ status: "already_absent"; contributionsRemoved: 0; affectedAccountIds: readonly [] }>
    | Readonly<{ status: "removed"; contributionsRemoved: number; affectedAccountIds: readonly string[] }>;

/** Remove one binding through the canonical contribution-union owner. */
export async function removeExternalGroupBindingInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; bindingId: string; publishChange?: boolean; sessionAccessImpacts?: TeamSessionAccessImpacts }>,
): Promise<ExternalGroupBindingRemovalResult> {
    const binding = await tx.teamExternalGroupBinding.findFirst({
        where: { id: input.bindingId, teamId: input.teamId },
        select: {
            id: true,
            contributions: {
                select: {
                    teamGroupId: true,
                    teamMembershipId: true,
                    membership: { select: { teamMembership: { select: { accountId: true } } } },
                },
            },
        },
    });
    if (!binding) {
        return { status: "already_absent", contributionsRemoved: 0, affectedAccountIds: [] };
    }

    const affectedAccountIds = new Set<string>(
        binding.contributions.map(row => row.membership.teamMembership.accountId),
    );
    const admissionAccountIds = [...affectedAccountIds];
    const groupIds = [...new Set(binding.contributions.map(row => row.teamGroupId))];
    const groupChange = { kind: "teamGroupMembership" as const, teamId: input.teamId, teamGroupIds: groupIds };
    const scopeAlreadyAdmitted = hasAdmittedTeamSessionAccessScopeInTx(tx, input.sessionAccessImpacts, {
        teamId: input.teamId,
        accountIds: admissionAccountIds,
        change: groupChange,
    });
    if (!scopeAlreadyAdmitted) {
        await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: input.teamId,
            accountIds: admissionAccountIds,
            affectedAccountIds: admissionAccountIds,
            membershipChange: groupChange,
        });
    }
    if (binding.contributions.length > 0) {
        await withTeamSessionAccessEffectsInTx(tx, {
            teamId: input.teamId,
            accountIds: admissionAccountIds,
            change: groupChange,
            sessionAccessImpacts: input.sessionAccessImpacts,
        }, async () => {
            await tx.teamGroupMembershipExternalContribution.deleteMany({
                where: { externalGroupBindingId: binding.id },
            });
            const candidatePairs = [...new Map(
                binding.contributions.map((contribution) => [
                    `${contribution.teamGroupId}\u0000${contribution.teamMembershipId}`,
                    { teamGroupId: contribution.teamGroupId, teamMembershipId: contribution.teamMembershipId },
                ]),
            ).values()];
            const emptyMemberships: { teamGroupId: string; teamMembershipId: string }[] = [];
            for (const chunk of portableQueryChunks({ values: candidatePairs, bindingsPerValue: 2, fixedBindings: 2 })) {
                const rows = await tx.teamGroupMembership.findMany({
                    where: {
                        OR: chunk.map(({ teamGroupId, teamMembershipId }) => ({ teamGroupId, teamMembershipId })),
                        nativeContribution: false,
                        externalContributions: { none: {} },
                    },
                    select: { teamGroupId: true, teamMembershipId: true },
                });
                emptyMemberships.push(...rows);
            }
            if (emptyMemberships.length > 0) {
                for (const chunk of portableQueryChunks({ values: emptyMemberships, bindingsPerValue: 2, fixedBindings: 1 })) {
                    await tx.teamGroupMembership.deleteMany({
                        where: {
                            OR: chunk.map(({ teamGroupId, teamMembershipId }) => ({ teamGroupId, teamMembershipId })),
                        },
                    });
                }
                await advanceBrokerJobRevisionsForGroupsInTx(tx, {
                    teamId: input.teamId,
                    teamGroupIds: [...new Set(emptyMemberships.map((row) => row.teamGroupId))],
                });
            }
        });
    }
    await tx.teamExternalGroupBinding.delete({ where: { id: binding.id } });
    if (input.publishChange !== false) {
        await publishTeamChangedInTx(tx, {
            teamId: input.teamId,
            additionalAccountIds: [...affectedAccountIds],
        });
    }
    return {
        status: "removed",
        contributionsRemoved: binding.contributions.length,
        affectedAccountIds: [...affectedAccountIds],
    };
}

export async function readExternalSourceAccountIdsInTx(
    tx: Tx,
    input: Readonly<{ owner: ExternalFactOwner }>,
): Promise<readonly string[]> {
    const ownerWhere = input.owner.kind === "directory_source"
        ? { directorySourceId: input.owner.directorySourceId }
        : { teamIdentityConnectionId: input.owner.teamIdentityConnectionId };
    const bindings = await tx.teamExternalGroupBinding.findMany({
        where: ownerWhere,
        select: { contributions: { select: { membership: { select: { teamMembership: { select: { accountId: true } } } } } } },
    });
    const identities = input.owner.kind === "directory_source" ? await tx.teamProvisionedIdentity.findMany({
        where: { directorySourceId: input.owner.directorySourceId, boundAccountId: { not: null } },
        select: { boundAccountId: true },
    }) : [];
    const memberships = input.owner.kind === "identity_connection" ? await tx.teamMembershipIdentityConnectionManagement.findMany({
        where: { teamIdentityConnectionId: input.owner.teamIdentityConnectionId },
        select: { membership: { select: { accountId: true } } },
    }) : [];
    return [
        ...identities.flatMap(identity => identity.boundAccountId ?? []),
        ...memberships.map(row => row.membership.accountId),
        ...bindings.flatMap(binding => binding.contributions.map(row => row.membership.teamMembership.accountId)),
    ];
}

/** Admit retained lifecycle targets with the actor before source/resource writes. */
export async function acquireExternalSourceAccountAdmissionInTx(
    tx: Tx,
    input: Readonly<{
        owner: ExternalFactOwner;
        actorAccountIds?: readonly string[];
        /** Exact native targets of an incremental observation. Omitted for source lifecycle changes. */
        scope?: Readonly<{
            accountIds: readonly string[];
            membershipChange?: TeamMutationAdmissionScope["membershipChange"];
        }>;
    }>,
): Promise<Readonly<{ teamId: string; recheck: () => Promise<void> }> | null> {
    const affectedAccountIds = input.scope?.accountIds ?? await readExternalSourceAccountIdsInTx(tx, input);
    const accountIds = [...(input.actorAccountIds ?? []), ...affectedAccountIds];
    const source = input.owner.kind === "directory_source"
        ? await tx.teamDirectorySource.findUnique({ where: { id: input.owner.directorySourceId }, select: { teamId: true } })
        : await tx.teamIdentityConnection.findUnique({ where: { id: input.owner.teamIdentityConnectionId }, select: { teamId: true } });
    let admission: Readonly<{ teamId: string; recheck: () => Promise<void> }> | null = null;
    if (source?.teamId) {
        // Directory administration subsequently invokes the canonical identity
        // authorizer, whose admission covers every Team-membership effect.
        // Enter that same complete scope before an outer Team guard is taken.
        const recheck = await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: source.teamId,
            accountIds,
            ...(input.scope
                ? { affectedAccountIds, membershipChange: input.scope.membershipChange }
                : { membershipChange: { kind: "teamMembership", teamId: source.teamId } }),
        });
        admission = { teamId: source.teamId, recheck };
    } else {
        await acquireAccountChangePublicationLocksInTx(tx, accountIds, { includeSingleAccount: true });
    }
    // Source-wide lifecycle changes still verify the complete retained
    // roster. An incremental caller revalidates the exact targets under the
    // Team lock before mutating them.
    if (!input.scope) {
        beforeAccountChangePublication(tx, accountIds, async () => {
            assertAccountChangePublicationAudienceInTx(tx, await readExternalSourceAccountIdsInTx(tx, input));
        });
    }
    return admission;
}

/**
 * Remove every native fact one external source owns atomically, retaining Group
 * metadata, native contributions, and their existing membership horizons.
 */
export async function revokeExternalSourceFactsInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; owner: ExternalFactOwner }>,
): Promise<ExternalSourceRevocationResult> {
    await acquireExternalSourceAccountAdmissionInTx(tx, input);
    const ownerWhere = input.owner.kind === "directory_source"
        ? { directorySourceId: input.owner.directorySourceId }
        : { teamIdentityConnectionId: input.owner.teamIdentityConnectionId };

    const bindings = await tx.teamExternalGroupBinding.findMany({
        where: { teamId: input.teamId, ...ownerWhere },
        select: {
            id: true,
            contributions: {
                select: {
                    teamGroupId: true,
                    teamMembershipId: true,
                    membership: { select: { teamMembership: { select: { accountId: true } } } },
                },
            },
        },
    });

    const identities = input.owner.kind === "directory_source" ? await tx.teamProvisionedIdentity.findMany({
        where: { directorySourceId: input.owner.directorySourceId, teamMembershipId: { not: null } },
        select: {
            boundAccountId: true,
            teamMembership: { select: { id: true, teamId: true, accountId: true, status: true, role: true } },
        },
    }) : [];
    for (const identity of identities) {
        if (identity.teamMembership && identity.boundAccountId !== identity.teamMembership.accountId) {
            throw new Error("External membership ownership binding is inconsistent");
        }
    }
    const connectionManagedMemberships = input.owner.kind === "identity_connection"
        ? await tx.teamMembershipIdentityConnectionManagement.findMany({
            where: {
                teamId: input.teamId,
                teamIdentityConnectionId: input.owner.teamIdentityConnectionId,
            },
            select: {
                membership: { select: { id: true, teamId: true, accountId: true, status: true, role: true } },
            },
        })
        : [];
    const memberships = [
        ...identities.flatMap(identity => identity.teamMembership?.teamId === input.teamId
            ? [identity.teamMembership]
            : []),
        ...connectionManagedMemberships.map(({ membership }) => membership),
    ];
    const accountIds = [
        ...memberships.map(member => member.accountId),
        ...bindings.flatMap(binding => binding.contributions.map(contribution => contribution.membership.teamMembership.accountId)),
    ];
    return withTeamSessionAccessEffectsInTx(tx, { teamId: input.teamId, accountIds }, async () => {
        const affected = new Set<string>();
        let contributionsRemoved = 0;

        if (bindings.length > 0) {
            const bindingIds = bindings.map((binding) => binding.id);
            const candidatePairMap = new Map<string, Readonly<{ teamGroupId: string; teamMembershipId: string }>>();
            for (const binding of bindings) {
                contributionsRemoved += binding.contributions.length;
                for (const contribution of binding.contributions) {
                    affected.add(contribution.membership.teamMembership.accountId);
                    candidatePairMap.set(
                        `${contribution.teamGroupId}\u0000${contribution.teamMembershipId}`,
                        { teamGroupId: contribution.teamGroupId, teamMembershipId: contribution.teamMembershipId },
                    );
                }
            }
            if (contributionsRemoved > 0) {
                for (const ids of portableQueryChunks({ values: bindingIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    await tx.teamGroupMembershipExternalContribution.deleteMany({
                        where: { externalGroupBindingId: { in: [...ids] } },
                    });
                }
                const candidatePairs = [...candidatePairMap.values()];
                const emptyMemberships: { teamGroupId: string; teamMembershipId: string }[] = [];
                for (const chunk of portableQueryChunks({ values: candidatePairs, bindingsPerValue: 2, fixedBindings: 2 })) {
                    const rows = await tx.teamGroupMembership.findMany({
                        where: {
                            OR: chunk.map(({ teamGroupId, teamMembershipId }) => ({ teamGroupId, teamMembershipId })),
                            nativeContribution: false,
                            externalContributions: { none: {} },
                        },
                        select: { teamGroupId: true, teamMembershipId: true },
                    });
                    emptyMemberships.push(...rows);
                }
                if (emptyMemberships.length > 0) {
                    for (const chunk of portableQueryChunks({ values: emptyMemberships, bindingsPerValue: 2, fixedBindings: 1 })) {
                        await tx.teamGroupMembership.deleteMany({
                            where: {
                                OR: chunk.map(({ teamGroupId, teamMembershipId }) => ({ teamGroupId, teamMembershipId })),
                            },
                        });
                    }
                    await advanceBrokerJobRevisionsForGroupsInTx(tx, {
                        teamId: input.teamId,
                        teamGroupIds: [...new Set(emptyMemberships.map((row) => row.teamGroupId))],
                    });
                }
            }
            for (const ids of portableQueryChunks({ values: bindingIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                await tx.teamExternalGroupBinding.deleteMany({
                    where: { teamId: input.teamId, id: { in: [...ids] } },
                });
            }
        }

        let membershipsRemoved = 0;
        if (memberships.length > 0) {
            const membershipIds = memberships.map((membership) => membership.id);
            const membershipAccountIds = memberships.map((membership) => membership.accountId);
            await revokeTeamCredentialExternalApiKeysForMembershipsInTx(tx, {
                teamId: input.teamId,
                membershipIds,
                actor: { kind: "system" },
            });
            await revokeTeamCredentialAudienceForMembershipsInTx(tx, {
                teamId: input.teamId,
                memberships: memberships.map((membership) => ({
                    teamMembershipId: membership.id,
                    accountId: membership.accountId,
                })),
                actor: { kind: "system" },
            });
            await endTeamPlanForMembersInTx(tx, membershipAccountIds, input.teamId);
            for (const ids of portableQueryChunks({ values: membershipIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                await tx.teamMembership.deleteMany({
                    where: { teamId: input.teamId, id: { in: [...ids] } },
                });
            }
            membershipsRemoved = memberships.length;
            for (const accountId of membershipAccountIds) affected.add(accountId);
        }
        if (memberships.some(member => member.status === "active" && isSeatedTeamRole(member.role))) {
            scheduleTeamSeatSyncInTx(tx, input.teamId);
        }

        if (contributionsRemoved > 0 || membershipsRemoved > 0 || bindings.length > 0) {
            await publishTeamChangedInTx(tx, {
                teamId: input.teamId,
                additionalAccountIds: [...affected],
            });
        }

        return {
            contributionsRemoved,
            membershipsRemoved,
            affectedAccountIds: [...affected],
        };
    });
}
