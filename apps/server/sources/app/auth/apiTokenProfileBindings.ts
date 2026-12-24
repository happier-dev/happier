import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { holdApiTokenGrantForProfileUpdateV1, StoredApiTokenGrantV1Schema, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import type { Prisma } from '@prisma/client';

import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { eventRouter } from '@/app/events/eventRouter';
import { afterTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';

export function readNamedApprovalProfileBinding(grant: ApiTokenGrantV1) {
    const binding = grant.approvalProfile;
    return binding && 'profileRevision' in binding ? binding : null;
}

function boundApprovalProfileGrant(profileId: string): Prisma.AccountApiTokenWhereInput {
    return { accessGrant: jsonPathEquals(['approvalProfile', 'profileId'], profileId) };
}

export function updatingApprovalProfileGrant(profileId: string): Prisma.AccountApiTokenWhereInput {
    return { AND: [boundApprovalProfileGrant(profileId), { accessGrant: jsonPathEquals(['approvalProfileUpdating'], true) }] };
}

/** Tell the person's other open key lists, inside the write that changed a key. */
export async function markApiTokensChangedInTx(tx: Tx, accountId: string): Promise<void> {
    await markAccountChanged(tx, { accountId, kind: 'account', entityId: ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1 });
}

/** Root grants differ per key. Writes each row's own grant as a set under the caller's Account fence. */
export async function writeApiTokenGrantsInTx(tx: Tx, rows: readonly Readonly<{ id: string; grant: ApiTokenGrantV1 }>[]): Promise<void> {
    const { sql, identifier, dialect } = storageSql();
    const id = identifier('id');
    const grantColumn = identifier('accessGrant');
    for (const batch of portableQueryChunks({ values: rows, bindingsPerValue: 3 })) {
        const cases = batch.map(row => {
            const json = JSON.stringify(row.grant);
            const value = dialect === 'postgres' ? sql.sql`CAST(${json} AS JSONB)`
                : dialect === 'mysql' ? sql.sql`CAST(${json} AS JSON)` : sql.sql`${json}`;
            return sql.sql`WHEN ${row.id} THEN ${value}`;
        });
        await tx.$executeRaw(sql.sql`UPDATE ${identifier('AccountApiToken')} SET ${grantColumn} =
            CASE ${id} ${sql.join(cases, ' ')} END WHERE ${id} IN (${sql.join(batch.map(row => row.id))})`);
    }
}

/** Keys cut from these roots' old rules end with them. Call it after the roots' own write, which a child mint waits for. */
export async function withdrawChildApiTokensInTx(tx: Tx, rootIds: readonly string[]): Promise<void> {
    for (const batch of portableQueryChunks({ values: rootIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        await tx.accountApiToken.deleteMany({ where: { parentTokenId: { in: [...batch] } } });
    }
}

/**
 * What happens to a profile's keys. `updating` carries what the save says about each key's rules; a key loses what the
 * save removed at once and waits for the rest. `deleted` and `shared` end the profile's use for keys and stop them.
 */
type ProfileWithdrawalCause = 'deleted' | 'shared' | Readonly<{ updating: ProfileRulesUpdate }>;
/** The new rules, that nothing was removed, or that the Home can't tell. */
export type ProfileRulesUpdate = Parameters<typeof holdApiTokenGrantForProfileUpdateV1>[1] | 'nothing_removed';

/**
 * Change the live keys bound to one or more profiles inside the write that changes the profile. They wait until their
 * owner's app applies a profile again. Their embeds are withdrawn.
 */
export async function withdrawBoundApiTokenGrantsForProfilesInTx(tx: Tx, input: Readonly<{
    accountId: string; profileIds: readonly string[]; cause: ProfileWithdrawalCause; now: Date;
}>): Promise<boolean> {
    const profileIds = [...new Set(input.profileIds)];
    if (profileIds.length === 0) return false;
    const profileIdSet = new Set(profileIds);
    const roots: Array<{ id: string; accessGrant: unknown }> = [];
    for (const batch of portableQueryChunks({ values: profileIds, bindingsPerValue: 3, fixedBindings: 3 })) {
        const accessGrantFilter = batch.length === 1
            ? boundApprovalProfileGrant(batch[0]!)
            : { OR: batch.map(boundApprovalProfileGrant) };
        roots.push(...await tx.accountApiToken.findMany({
            where: {
                accountId: input.accountId,
                parentTokenId: null,
                AND: [
                    accessGrantFilter,
                    { OR: [{ expiresAt: null }, { expiresAt: { gt: input.now } }] },
                ],
            },
            select: { id: true, accessGrant: true },
        }));
    }
    const withdrawn: { id: string; grant: ApiTokenGrantV1 }[] = [];
    let needsUpdate = false;
    for (const root of roots) {
        const parsed = StoredApiTokenGrantV1Schema.safeParse(root.accessGrant);
        const boundProfileId = parsed.success ? readNamedApprovalProfileBinding(parsed.data)?.profileId : undefined;
        if (!parsed.success || !boundProfileId || !profileIdSet.has(boundProfileId)) continue;
        if (typeof input.cause === 'object') {
            if (parsed.data.approvalProfileUnavailable) continue;
            needsUpdate = true;
            const { updating } = input.cause;
            const grant = updating === 'nothing_removed' ? { ...parsed.data, approvalProfileUpdating: true as const }
                : holdApiTokenGrantForProfileUpdateV1(parsed.data, updating);
            // A key that already waits and loses nothing more needs no write or disconnection.
            if (!sameStrictJsonValue(grant, parsed.data)) withdrawn.push({ id: root.id, grant });
            continue;
        }
        if (parsed.data.approvalProfileUnavailable === input.cause) continue;
        const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, ...grant } = parsed.data;
        withdrawn.push({ id: root.id, grant: { ...grant, approvalProfileUnavailable: input.cause } });
    }
    if (withdrawn.length === 0) return needsUpdate;

    await writeApiTokenGrantsInTx(tx, withdrawn);
    await markApiTokensChangedInTx(tx, input.accountId);
    const withdrawnIds = withdrawn.map(row => row.id);
    await withdrawChildApiTokensInTx(tx, withdrawnIds);
    // Embed sockets share their root's room.
    afterTx(tx, () => eventRouter.disconnectApiTokenSockets(withdrawnIds));
    return needsUpdate;
}

export async function withdrawBoundApiTokenGrantsInTx(tx: Tx, input: Readonly<{
    accountId: string; profileId: string; cause: ProfileWithdrawalCause; now: Date;
}>): Promise<boolean> {
    return withdrawBoundApiTokenGrantsForProfilesInTx(tx, {
        accountId: input.accountId,
        profileIds: [input.profileId],
        cause: input.cause,
        now: input.now,
    });
}
