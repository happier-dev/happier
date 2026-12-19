import { readApiTokenGrantAvailabilityV1, StoredApiTokenGrantV1Schema, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { eventRouter } from '@/app/events/eventRouter';
import { afterTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';

export function readNamedApprovalProfileBinding(grant: ApiTokenGrantV1) {
    const binding = grant.approvalProfile;
    return binding && 'profileRevision' in binding ? binding : null;
}

/**
 * Stop the live keys bound to one profile inside the write that changes its rules (`updating`) or ends its use for
 * keys (`deleted`, `shared`). A key stays stopped until its owner applies a profile again, and its embeds are withdrawn.
 */
export async function withdrawBoundApiTokenGrantsInTx(tx: Tx, input: Readonly<{
    accountId: string; profileId: string; cause: 'updating' | 'deleted' | 'shared'; now: Date;
}>): Promise<boolean> {
    const roots = await tx.accountApiToken.findMany({
        where: { accountId: input.accountId, parentTokenId: null,
            accessGrant: jsonPathEquals(['approvalProfile', 'profileId'], input.profileId),
            OR: [{ expiresAt: null }, { expiresAt: { gt: input.now } }] },
        select: { id: true, accessGrant: true },
    });
    const withdrawn: { id: string; grant: ApiTokenGrantV1 }[] = [];
    let needsUpdate = false;
    for (const root of roots) {
        const parsed = StoredApiTokenGrantV1Schema.safeParse(root.accessGrant);
        if (!parsed.success || readNamedApprovalProfileBinding(parsed.data)?.profileId !== input.profileId) continue;
        // Already-paused keys still need the latest rules, without another write or disconnection.
        const availability = readApiTokenGrantAvailabilityV1(parsed.data);
        if (input.cause === 'updating' && availability) {
            needsUpdate ||= availability === 'credential_grant_updating';
            continue;
        }
        if (parsed.data.approvalProfileUnavailable === input.cause) continue;
        const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, ...grant } = parsed.data;
        withdrawn.push({ id: root.id, grant: {
            ...grant,
            ...(input.cause === 'updating' ? { approvalProfileUpdating: true } : { approvalProfileUnavailable: input.cause }),
        } });
    }
    if (withdrawn.length === 0) return needsUpdate;

    // Root grants differ per key. Write each admitted row's projection as a set under the existing Account fence.
    const { sql, identifier, dialect } = storageSql();
    const id = identifier('id');
    const grantColumn = identifier('accessGrant');
    for (const batch of portableQueryChunks({ values: withdrawn, bindingsPerValue: 3 })) {
        const cases = batch.map(row => {
            const json = JSON.stringify(row.grant);
            const value = dialect === 'postgres' ? sql.sql`CAST(${json} AS JSONB)`
                : dialect === 'mysql' ? sql.sql`CAST(${json} AS JSON)` : sql.sql`${json}`;
            return sql.sql`WHEN ${row.id} THEN ${value}`;
        });
        await tx.$executeRaw(sql.sql`UPDATE ${identifier('AccountApiToken')} SET ${grantColumn} =
            CASE ${id} ${sql.join(cases, ' ')} END WHERE ${id} IN (${sql.join(batch.map(row => row.id))})`);
    }
    const withdrawnIds = withdrawn.map(row => row.id);
    await tx.accountApiToken.deleteMany({ where: { parentTokenId: { in: withdrawnIds } } });
    // Embed sockets share their root's room.
    afterTx(tx, () => eventRouter.disconnectApiTokenSockets(withdrawnIds));
    return input.cause === 'updating';
}
