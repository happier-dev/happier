import {
    beginTeamCredentialBrokerWithdrawalInTx,
    brokerPermissionWithdrawalRowSelect,
    readStoredTeamCredentialBrokerPermission,
    type TeamCredentialBrokerWithdrawalRow,
} from './privateBrokerRecipient';
import { deleteTeamCredentialResourceUsageCountersInTx } from './teamCredentialUsageCounters';
import type { Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { admitTeamCredentialWithdrawalInTx } from "./resourceWithdrawalAdmission";
import { AccountStatus } from "@/storage/enums.generated";
import { resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import { resolveTeamCredentialCapabilities } from "../capabilities";
import { publishTeamCredentialResourceChangedInTx } from "./resourcePublication";
import { recordTeamCredentialResourceActivityInTx, teamCredentialResourceActivityScope } from "./resourceActivity";
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";
import { prepareNativeCredentialPolicyChangesInTx, readNativeCredentialPolicyPublicationAccountIdsInTx } from './nativePolicyChanges';
import { readTeamCredentialResourceDisplayNameStored } from './privateLabels';

export type DeleteTeamCredentialResourceResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; error: 'broker_unavailable'; pendingWithdrawals: readonly TeamCredentialBrokerWithdrawalRow[] }>
    | Readonly<{ ok: false; error: "not_found_or_not_visible" | "forbidden" | "resource_changed" | "invalid_resource_input" | "resource_corrupt" | "team_authentication_required" | "team_authentication_policy_unavailable" }>;

export async function deleteTeamCredentialResourceInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; resourceId: string; expectedRevision: number; authentication: TeamOperationAuthenticationContext }>,
): Promise<DeleteTeamCredentialResourceResult> {
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) return { ok: false, error: "invalid_resource_input" };
    const resource = await admitTeamCredentialWithdrawalInTx(tx, { ...input,
        additionalPublicationAccountIds: await readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { resourceIds: [input.resourceId] }) });
    if (!resource) return { ok: false, error: "not_found_or_not_visible" };
    const isCustodian = resource.custodianAccountId === input.actorAccountId;
    const account = await tx.account.findUnique({ where: { id: input.actorAccountId }, select: { status: true } });
    if (account?.status !== AccountStatus.active) return { ok: false, error: "forbidden" };
    const actor = isCustodian || resource.teamId === null ? null : await resolveTeamActorContextInTx(tx, { teamId: resource.teamId, actorAccountId: input.actorAccountId });
    if (!isCustodian && (!actor || !resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials)) {
        return { ok: false, error: "not_found_or_not_visible" };
    }
    if (!isCustodian && actor) {
        const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
        if (!qualification.ok) return qualification;
    }
    // Stored-row state is disclosed only to the authorized, qualified actor.
    const displayName = readTeamCredentialResourceDisplayNameStored(resource.displayName);
    if (displayName === null) return { ok: false, error: 'resource_corrupt' };
    // Serialize with the FK key-share held by accepted-binding insertion.
    // A Team lifecycle lock alone cannot protect this resource's child census.
    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider !== "sqlite") await tx.$queryRawUnsafe(
        provider === "mysql"
            ? "SELECT `id` FROM `TeamCredentialResource` WHERE `id` = ? FOR UPDATE"
            : 'SELECT "id" FROM "TeamCredentialResource" WHERE "id" = $1 FOR UPDATE',
        resource.id,
    );
    if (resource.revision !== input.expectedRevision) return { ok: false, error: 'resource_changed' };
    if (resource.teamId !== null) {
        const rows = await tx.teamCredentialRecipientMaterial.findMany({
            where: { resourceId: resource.id }, select: brokerPermissionWithdrawalRowSelect,
        });
        const pendingWithdrawals: TeamCredentialBrokerWithdrawalRow[] = [];
        for (const row of rows) {
            const stored = readStoredTeamCredentialBrokerPermission(row);
            if (stored) pendingWithdrawals.push(await beginTeamCredentialBrokerWithdrawalInTx(tx, row, stored));
        }
        if (pendingWithdrawals.length > 0) {
            if (resource.enabled) {
                await tx.teamCredentialResource.update({ where: { id: resource.id }, data: { enabled: false } });
                await publishTeamCredentialResourceChangedInTx(tx, { ...resource, accountIds: [input.actorAccountId] });
            }
            return { ok: false, error: 'broker_unavailable', pendingWithdrawals };
        }
    }
    const publishNativePolicyChanges = await prepareNativeCredentialPolicyChangesInTx(tx, { resourceIds: [resource.id] });
    const accountRecipients = resource.teamId === null ? await tx.teamCredentialAccountGrant.findMany({
        where: { resourceId: resource.id }, select: { accountId: true },
    }) : [];
    const deleted = await tx.teamCredentialResource.deleteMany({ where: { id: resource.id, revision: input.expectedRevision } });
    if (deleted.count !== 1) return { ok: false, error: "resource_changed" };
    await deleteTeamCredentialResourceUsageCountersInTx(tx, resource.custodianAccountId, resource.id);
    await publishNativePolicyChanges();
    await recordTeamCredentialResourceActivityInTx(tx, {
        ...teamCredentialResourceActivityScope(resource), resourceId: resource.id, kind: "resource_deleted",
        actor: { kind: "account", accountId: input.actorAccountId }, subjectDisplayName: displayName,
    });
    await publishTeamCredentialResourceChangedInTx(tx, { ...resource,
        accountIds: [input.actorAccountId, ...accountRecipients.map(grant => grant.accountId)],
    });
    return { ok: true };
}
