import { isApiTokenDeploymentGrantV1, readApiTokenGrantAvailabilityV1, StoredApiTokenGrantV1Schema, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { AccountApiTokenApprovalProfileUpdateV1 } from '@happier-dev/protocol/auth/accountApiTokens';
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

/** The profile's rules replace the key's own, end whatever stopped it, and keep its other restrictions. */
export function applyProfileUpdateToGrant(stored: ApiTokenGrantV1, update: AccountApiTokenApprovalProfileUpdateV1): ApiTokenGrantV1 {
    const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, actionPolicy: _oldPolicy, deployApproval, ...base } = stored;
    const grant = {
        ...base, approvalProfile: update.binding, actions: update.actions,
        ...(update.actionPolicy === undefined ? {} : { actionPolicy: update.actionPolicy }),
    };
    // Deploying without asking belongs only to a key that can do nothing else.
    return deployApproval === undefined || !isApiTokenDeploymentGrantV1(grant) ? grant : { ...grant, deployApproval };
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

/**
 * Stop the live keys bound to one or more profiles inside the write that changes rules (`updating`) or ends use for
 * keys (`deleted`, `shared`). A key stays stopped until its owner applies a profile again, and its embeds are withdrawn.
 */
export async function withdrawBoundApiTokenGrantsForProfilesInTx(tx: Tx, input: Readonly<{
    accountId: string; profileIds: readonly string[]; cause: 'updating' | 'deleted' | 'shared'; now: Date;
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

    await writeApiTokenGrantsInTx(tx, withdrawn);
    await markApiTokensChangedInTx(tx, input.accountId);
    const withdrawnIds = withdrawn.map(row => row.id);
    for (const batch of portableQueryChunks({ values: withdrawnIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        await tx.accountApiToken.deleteMany({ where: { parentTokenId: { in: [...batch] } } });
    }
    // Embed sockets share their root's room.
    afterTx(tx, () => eventRouter.disconnectApiTokenSockets(withdrawnIds));
    return input.cause === 'updating';
}

export async function withdrawBoundApiTokenGrantsInTx(tx: Tx, input: Readonly<{
    accountId: string; profileId: string; cause: 'updating' | 'deleted' | 'shared'; now: Date;
}>): Promise<boolean> {
    return withdrawBoundApiTokenGrantsForProfilesInTx(tx, {
        accountId: input.accountId,
        profileIds: [input.profileId],
        cause: input.cause,
        now: input.now,
    });
}
