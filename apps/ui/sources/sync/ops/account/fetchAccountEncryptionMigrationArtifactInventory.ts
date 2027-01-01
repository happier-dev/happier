import { ArtifactAccountEncryptionMigrationInventoryV1Schema } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { isPlainArtifactDataKeyMarker, isPlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { accountEncryptionMigrationResponseError } from '@/sync/api/account/apiAccountEncryptionMigrate';
import type { ServerFetch } from '@/sync/http/client';
import { assertAccountEncryptionMigrationScopeCurrent, type AccountEncryptionMigrationScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { AccountEncryptionMigrationArtifactRow } from './buildAccountEncryptionMigrationStorageDirectives';

export function readPlainVersionMigrationRecipients(row: AccountEncryptionMigrationArtifactRow) {
    if (row.ownership.kind !== 'ordinary' || row.kindHint !== DEPLOYMENT_VERSION_ARTIFACT_KIND_V1) return undefined;
    if (row.migrationRecipients === undefined) throw new Error('Account Artifact migration inventory content is inconsistent');
    return row.migrationRecipients;
}

/** Complete owner inventory, including release-qualified archives excluded from ordinary APIs. */
export async function fetchAccountEncryptionMigrationArtifactInventory(params: Readonly<{
    credentials: Pick<AuthCredentials, 'token'>;
    request: ServerFetch;
    scope: AccountEncryptionMigrationScope;
    encryptionMode: 'plain' | 'e2ee';
    /** Only what 0.2 left encrypted in a Plain Account; the Home leaves out a row that isn't intact. */
    released?: true;
    /** What a Plain Account shares, for the owner's own record. */
    onShares?: (shares: ItemSharesV1) => void;
}>): Promise<readonly AccountEncryptionMigrationArtifactRow[]> {
    const rows: AccountEncryptionMigrationArtifactRow[] = [];
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let afterId: string | null = null;
    while (true) {
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        // The existing Artifact list boundary sizes a page; it never caps the census.
        const query = new URLSearchParams({ limit: '500', ...(params.released ? { released: 'true' } : {}) });
        if (afterId !== null) query.set('afterId', afterId);
        const response = await params.request(`/v1/account/encryption/artifacts?${query}`, {
            method: 'GET', headers: { Authorization: `Bearer ${params.credentials.token}` },
        });
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        if (!response.ok) {
            throw accountEncryptionMigrationResponseError(
                response.status, await response.json().catch(() => null), response.headers?.get?.('x-request-id') ?? undefined,
            );
        }
        const page = ArtifactAccountEncryptionMigrationInventoryV1Schema.parse(await response.json());
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        if (page.ownerAccountId !== params.scope.scope.accountId || page.encryptionMode !== params.encryptionMode) {
            throw new Error('Account Artifact migration inventory authority changed');
        }
        if (page.shares && afterId === null) params.onShares?.(page.shares);
        for (const row of page.items) {
            const plain = params.encryptionMode === 'plain';
            const revisionDetails = [row.provenance, ...row.revisions.map(revision => revision.provenance)]
                .filter((content): content is string => content != null);
            if (ids.has(row.id) || isPlainArtifactDataKeyMarker(row.dataEncryptionKey) !== plain
                || [row.header, row.body, ...row.revisions.map(revision => revision.body)]
                    .some(content => isPlainArtifactStoredContent(content) !== plain)
                || (plain && revisionDetails.some(content => isPlainArtifactStoredContent(content) !== plain))
                || (plain && row.provenanceDataEncryptionKey != null)
                || revisionDetails.some(provenance => {
                    const frame = readArtifactRevisionDetailsFrameV1({ mode: params.encryptionMode, provenance });
                    const partType = plain ? 'plain' : 'encrypted';
                    return frame !== undefined && ([frame.readers, frame.managers].some(part => part && part.t !== partType)
                        || (!plain && frame.managers && !row.provenanceDataEncryptionKey));
                })) {
                throw new Error('Account Artifact migration inventory content is inconsistent');
            }
            if (plain) readPlainVersionMigrationRecipients(row);
            ids.add(row.id);
            rows.push(row);
        }
        if (page.nextCursor === null) return rows;
        if (cursors.has(page.nextCursor) || (!params.released && page.items.at(-1)?.id !== page.nextCursor)) {
            throw new Error('Account Artifact migration inventory cursor did not advance');
        }
        cursors.add(page.nextCursor);
        afterId = page.nextCursor;
    }
}
