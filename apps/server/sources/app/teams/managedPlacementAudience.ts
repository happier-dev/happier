import type { ManagedSessionPlacementV1 } from "@happier-dev/protocol/teams";
import { isTeamPrincipalRoleV1 } from "@happier-dev/protocol/teams";
import type { Tx } from "@/storage/inTx";
import { AccountStatus, TeamMembershipStatus } from "@/storage/enums.generated";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { resolveEffectiveMachineAccessForMachinesInTx } from "@/app/machines/machineAccess";

export type ManagedPlacementAudienceTarget =
    | Readonly<{ kind: "home" }>
    | Readonly<{ kind: "team"; teamId: string }>
    | Readonly<{ kind: "group"; groupId: string }>
    | Readonly<{ kind: "accounts"; accountIds: readonly string[] }>;

export type ManagedPlacementAudienceCheck = Readonly<{
    audience: ManagedPlacementAudienceTarget;
    placement: ManagedSessionPlacementV1 | undefined;
}>;

/**
 * Batch-verify every changed Managed Machine placement in one set of membership
 * and Machine-access reads instead of repeating per-group queries.
 */
export async function managedPlacementsAudienceInTx(
    tx: Tx,
    checks: readonly ManagedPlacementAudienceCheck[],
): Promise<{ ok: true } | { ok: false; error: "managed_default_machine_not_member_usable" }> {
    const machineChecks = checks.filter(
        (check): check is Readonly<{
            audience: ManagedPlacementAudienceTarget;
            placement: Extract<ManagedSessionPlacementV1, { kind: "machine" }>;
        }> => check.placement?.kind === "machine",
    );
    if (machineChecks.length === 0) return { ok: true };

    let needsHome = false;
    const teamIds = new Set<string>();
    const groupIds = new Set<string>();
    for (const check of machineChecks) {
        if (check.audience.kind === "home") needsHome = true;
        else if (check.audience.kind === "team") teamIds.add(check.audience.teamId);
        else if (check.audience.kind === "group") groupIds.add(check.audience.groupId);
    }

    const homeAccountIds = needsHome
        ? (await tx.account.findMany({ where: { status: AccountStatus.active }, select: { id: true } }))
            .map(account => account.id)
        : [];

    const teamAccountsById = new Map<string, string[]>();
    if (teamIds.size > 0) {
        for (const chunk of portableQueryChunks({ values: [...teamIds], bindingsPerValue: 1, fixedBindings: 3 })) {
            const rows = await tx.teamMembership.findMany({
                where: { teamId: { in: [...chunk] }, status: TeamMembershipStatus.active, account: { status: AccountStatus.active } },
                select: { teamId: true, accountId: true, role: true },
            });
            for (const row of rows) {
                if (!isTeamPrincipalRoleV1(row.role)) continue;
                const list = teamAccountsById.get(row.teamId);
                if (list) list.push(row.accountId);
                else teamAccountsById.set(row.teamId, [row.accountId]);
            }
        }
    }

    const groupAccountsById = new Map<string, string[]>();
    if (groupIds.size > 0) {
        for (const chunk of portableQueryChunks({ values: [...groupIds], bindingsPerValue: 1, fixedBindings: 3 })) {
            const rows = await tx.teamGroupMembership.findMany({
                where: {
                    teamGroupId: { in: [...chunk] },
                    teamMembership: { status: TeamMembershipStatus.active, account: { status: AccountStatus.active } },
                },
                select: { teamGroupId: true, teamMembership: { select: { accountId: true, role: true } } },
            });
            for (const row of rows) {
                if (!isTeamPrincipalRoleV1(row.teamMembership.role)) continue;
                const list = groupAccountsById.get(row.teamGroupId);
                if (list) list.push(row.teamMembership.accountId);
                else groupAccountsById.set(row.teamGroupId, [row.teamMembership.accountId]);
            }
        }
    }

    const resolvedChecks: Array<{ machineId: string; accountIds: readonly string[] }> = [];
    const allMachineIds = new Set<string>();
    const allAccountIds = new Set<string>();
    for (const check of machineChecks) {
        const accountIds = check.audience.kind === "accounts"
            ? [...new Set(check.audience.accountIds)]
            : check.audience.kind === "home"
                ? homeAccountIds
                : check.audience.kind === "team"
                    ? (teamAccountsById.get(check.audience.teamId) ?? [])
                    : (groupAccountsById.get(check.audience.groupId) ?? []);
        if (accountIds.length === 0) continue;
        const machineId = check.placement.target.machineId;
        resolvedChecks.push({ machineId, accountIds });
        allMachineIds.add(machineId);
        for (const accountId of accountIds) allAccountIds.add(accountId);
    }

    if (resolvedChecks.length === 0) return { ok: true };
    const access = await resolveEffectiveMachineAccessForMachinesInTx(tx, {
        machineIds: [...allMachineIds],
        accountIds: [...allAccountIds],
    });
    for (const { machineId, accountIds } of resolvedChecks) {
        const machineAccess = access.get(machineId);
        if (!accountIds.every(accountId => machineAccess?.get(accountId) != null)) {
            return { ok: false, error: "managed_default_machine_not_member_usable" };
        }
    }
    return { ok: true };
}

/** Managed Machine defaults are prospective, but their target must be usable by
 * every member receiving the layer. This is the same Machine access owner used
 * by Session admission; each changed placement consumes this decision. */
export async function managedPlacementAudienceInTx(
    tx: Tx,
    audience: ManagedPlacementAudienceTarget,
    placement: ManagedSessionPlacementV1 | undefined,
): Promise<{ ok: true } | { ok: false; error: "managed_default_machine_not_member_usable" }> {
    return managedPlacementsAudienceInTx(tx, [{ audience, placement }]);
}

