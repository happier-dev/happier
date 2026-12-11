import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prismaRuntime } from '@/storage/prisma';
import { buildProviderAccountUsageRecordRawSelectColumns, usageJsonTextSql } from '../providerAccountUsage/recordStorage';
import { usageSqlName as sqlName } from '../providerAccountUsage/storageSql';
import { createQualifiedConnectedAccountIdentityDigest } from './identity';

export type RawAdmittedUsageRow = Readonly<{
    accountPublicKey: string | null;
    accountEncryptionMode: string;
    accountContentPublicKey: Uint8Array | null;
    accountContentPublicKeySig: Uint8Array | null;
    accountScopedWriteV2AtMs?: number | bigint | null;
    rec_accountId: string | null;
    rec_recordId: string | null;
    rec_payloadMode: string | null;
    rec_status: string | null;
    rec_staleAfterMs: number | bigint | null;
    rec_recordKeyJson: unknown;
    rec_snapshot: unknown;
    rec_sealedPayload: unknown;
    rec_fetchedAt: number | bigint | null;
    rec_refreshRequestedAt: number | bigint | null;
    rec_metadata: unknown;
    rec_pageProjection: unknown;
    rec_providerId: string | null;
    rec_accountSubjectId: string | null;
    rec_subjectKind: string | null;
    rec_quotaScope: string | null;
    rec_quotaScopeId: string | null;
    sourceId: string | null;
    sourceAccountId: string | null;
    sourceServicePluginId: string | null;
    sourceServiceLocalId: string | null;
    sourceQualifiedServiceDigest: string | null;
    sourceConnectedAccountId: string | null;
    sourceQualifiedIdentityDigest: string | null;
    sourceCredentialId: string | null;
    sourceBindingKind: string | null;
    sourceGroupId: string | null;
    sourceGroupGeneration: number | bigint | null;
    credId: string | null;
    credAccountId: string | null;
    credServicePluginId: string | null;
    credServiceLocalId: string | null;
    credQualifiedServiceDigest: string | null;
    credConnectedAccountId: string | null;
    credQualifiedIdentityDigest: string | null;
    credMetadata: unknown;
}>;

/** Read only the requested credential identities and their usage/refusal witnesses. */
export async function readQualifiedConnectedAccountQuotaBatchRows(tx: Pick<Tx, '$queryRaw'>, params: Readonly<{
    accountId: string; refs: readonly QualifiedConnectedAccountRef[];
}>) {
    const digests = [...new Set(params.refs.map(createQualifiedConnectedAccountIdentityDigest))];
    const rows: Array<RawAdmittedUsageRow & { refusalId: string | null }> = [];
    for (const chunk of portableQueryChunks({ values: digests, bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const row of await readQuotaRowsForDigests(tx, params.accountId, chunk)) rows.push(row);
    }
    return rows;
}

function readQuotaRowsForDigests(tx: Pick<Tx, '$queryRaw'>, accountId: string, digests: readonly string[]) {
    return tx.$queryRaw<Array<RawAdmittedUsageRow & { refusalId: string | null }>>(prismaRuntime.sql`SELECT
        a.${sqlName('publicKey')} AS ${sqlName('accountPublicKey')},
        a.${sqlName('encryptionMode')} AS ${sqlName('accountEncryptionMode')},
        a.${sqlName('contentPublicKey')} AS ${sqlName('accountContentPublicKey')},
        a.${sqlName('contentPublicKeySig')} AS ${sqlName('accountContentPublicKeySig')},
        ${buildProviderAccountUsageRecordRawSelectColumns('r', { includePageProjection: false }, 'rec_')},
        r.${sqlName('providerId')} AS ${sqlName('rec_providerId')},
        r.${sqlName('accountSubjectId')} AS ${sqlName('rec_accountSubjectId')},
        r.${sqlName('subjectKind')} AS ${sqlName('rec_subjectKind')},
        r.${sqlName('quotaScope')} AS ${sqlName('rec_quotaScope')},
        r.${sqlName('quotaScopeId')} AS ${sqlName('rec_quotaScopeId')},
        s.${sqlName('id')} AS ${sqlName('sourceId')},
        s.${sqlName('accountId')} AS ${sqlName('sourceAccountId')},
        s.${sqlName('service_plugin_id')} AS ${sqlName('sourceServicePluginId')},
        s.${sqlName('service_local_id')} AS ${sqlName('sourceServiceLocalId')},
        s.${sqlName('qualified_service_digest')} AS ${sqlName('sourceQualifiedServiceDigest')},
        s.${sqlName('connected_account_id')} AS ${sqlName('sourceConnectedAccountId')},
        s.${sqlName('qualified_identity_digest')} AS ${sqlName('sourceQualifiedIdentityDigest')},
        s.${sqlName('credential_id')} AS ${sqlName('sourceCredentialId')},
        s.${sqlName('bindingKind')} AS ${sqlName('sourceBindingKind')},
        s.${sqlName('groupId')} AS ${sqlName('sourceGroupId')},
        s.${sqlName('groupGeneration')} AS ${sqlName('sourceGroupGeneration')},
        c.${sqlName('id')} AS ${sqlName('credId')},
        c.${sqlName('accountId')} AS ${sqlName('credAccountId')},
        c.${sqlName('service_plugin_id')} AS ${sqlName('credServicePluginId')},
        c.${sqlName('service_local_id')} AS ${sqlName('credServiceLocalId')},
        c.${sqlName('qualified_service_digest')} AS ${sqlName('credQualifiedServiceDigest')},
        c.${sqlName('connected_account_id')} AS ${sqlName('credConnectedAccountId')},
        c.${sqlName('qualified_identity_digest')} AS ${sqlName('credQualifiedIdentityDigest')},
        ${usageJsonTextSql(prismaRuntime.sql`c.${sqlName('metadata')}`)} AS ${sqlName('credMetadata')},
        f.${sqlName('reason')} AS ${sqlName('refusalId')}
        FROM ${sqlName('Account')} a
        JOIN ${sqlName('ServiceAccountToken')} c ON c.${sqlName('accountId')} = a.${sqlName('id')}
            AND c.${sqlName('qualified_identity_digest')} IN (${prismaRuntime.join(digests)})
        LEFT JOIN ${sqlName('ConnectedServiceUsageSource')} s ON s.${sqlName('accountId')} = a.${sqlName('id')}
            AND s.${sqlName('qualified_identity_digest')} = c.${sqlName('qualified_identity_digest')}
            AND s.${sqlName('credential_id')} = c.${sqlName('id')}
            AND s.${sqlName('bindingKind')} IN ('account', 'profile', 'group_member')
        LEFT JOIN ${sqlName('ProviderAccountUsageRecord')} r ON r.${sqlName('accountId')} = a.${sqlName('id')}
            AND r.${sqlName('recordId')} = s.${sqlName('providerAccountUsageRecordId')}
        LEFT JOIN ${sqlName('QualifiedConnectedAccountUsageRefusal')} f ON f.${sqlName('accountId')} = a.${sqlName('id')}
            AND f.${sqlName('qualifiedIdentityDigest')} = c.${sqlName('qualified_identity_digest')}
            AND f.${sqlName('credentialId')} = c.${sqlName('id')}
        WHERE a.${sqlName('id')} = ${accountId}
        ORDER BY s.${sqlName('bindingKind')} ASC, s.${sqlName('updatedAt')} DESC, s.${sqlName('id')} ASC`);
}
