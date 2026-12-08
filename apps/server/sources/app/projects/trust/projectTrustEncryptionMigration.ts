import type { AccountEncryptionMigrateProjectTrustDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import { ProjectTrustInventoryRowV1Schema, type ProjectTrustRowContentV1, type ProjectTrustInventoryRowV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { PROJECT_TRUST_ACCOUNT_KV_PREFIX, buildProjectTrustPhysicalKey, parseProjectTrustPhysicalKey } from '@/app/kv/accountScopedKv';
import {
    migrateReservedAccountScopedKvRowsForAccountModeInTx, matchReservedAccountScopedKvRowsAccountMigrationPostStateInTx,
    type ReservedAccountScopedKvRowMigrationItem,
} from '@/app/kv/reservedAccountScopedKvRow';
import type { Tx } from '@/storage/inTx';
import { isProjectTrustContentBoundToProject, listProjectTrustInTx, markProjectTrustChangedInTx, projectTrustDomain } from './projectTrustRowService';

type Params = Readonly<{ accountId: string; toMode: 'plain' | 'e2ee'; directive?: AccountEncryptionMigrateProjectTrustDirective }>;
function migrationParams(params: Params) {
    return { accountId: params.accountId, toMode: params.toMode, physicalPrefix: PROJECT_TRUST_ACCOUNT_KV_PREFIX,
        domain: projectTrustDomain, isPhysicalKey: (key: string) => parseProjectTrustPhysicalKey(key) !== null,
        items: (params.directive?.items ?? []).map(item => ({ physicalKey: buildProjectTrustPhysicalKey(item), revision: item.expectedRevision, envelope: item.content })),
    };
}
function rows(items: readonly ReservedAccountScopedKvRowMigrationItem<ProjectTrustRowContentV1>[]): ProjectTrustInventoryRowV1[] {
    return items.map(item => {
        const scope = parseProjectTrustPhysicalKey(item.physicalKey);
        if (!scope) throw new Error('Invalid Project Trust migration physical key');
        return ProjectTrustInventoryRowV1Schema.parse({ ...scope, revision: item.revision, content: item.envelope });
    });
}
function candidateBindingsMatch(params: Params): boolean {
    return (params.directive?.items ?? []).every(item => isProjectTrustContentBoundToProject(item.content, item));
}

/** Existing Account transition fence, CAS/tombstones and complete-inventory owner remain authoritative. */
export async function migrateProjectTrustForAccountModeInTx(tx: Tx, params: Params): Promise<
    Readonly<{ status: 'applied'; rows: readonly ProjectTrustInventoryRowV1[] }> | Readonly<{ status: 'migration_incomplete' | 'invalid_content' }>
> {
    const source = await listProjectTrustInTx(tx, { accountId: params.accountId, includeWorkflows: true });
    if (source.status !== 'listed' || !candidateBindingsMatch(params)) return { status: 'invalid_content' };
    const result = await migrateReservedAccountScopedKvRowsForAccountModeInTx(tx, { ...migrationParams(params),
        markChanged: ({ tx: changeTx, physicalKey, revision }) => {
            const scope = parseProjectTrustPhysicalKey(physicalKey);
            if (!scope) throw new Error('Invalid Project Trust migration physical key');
            return markProjectTrustChangedInTx(changeTx, { accountId: params.accountId, ...scope, revision });
        },
    });
    return result.status === 'applied' ? { status: 'applied', rows: rows(result.rows) } : result;
}

export async function matchProjectTrustAccountMigrationPostStateInTx(tx: Tx, params: Params): Promise<
    Readonly<{ status: 'matched'; rows: readonly ProjectTrustInventoryRowV1[] }> | Readonly<{ status: 'mismatch' }>
> {
    const state = await listProjectTrustInTx(tx, { accountId: params.accountId, includeWorkflows: true });
    if (state.status !== 'listed' || !candidateBindingsMatch(params)) return { status: 'mismatch' };
    const result = await matchReservedAccountScopedKvRowsAccountMigrationPostStateInTx(tx, migrationParams(params));
    return result.status === 'matched' ? { status: 'matched', rows: rows(result.rows) } : result;
}
