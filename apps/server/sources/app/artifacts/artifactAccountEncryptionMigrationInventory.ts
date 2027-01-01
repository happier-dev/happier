import { decodeArtifactKindV1, PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1, resolveArtifactDataKeyPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ArtifactAccountEncryptionMigrationInventoryV1, ArtifactAccountEncryptionMigrationOwnershipV1 } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { Tx } from '@/storage/inTx';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { qualifyPluginArtifactAccountEncryptionMigrationInTx } from '@/app/plugins/availability/operations';
import { artifactClassificationFromRelations, artifactVisibleWhere } from './artifactClassification';
import { readArtifactSharesInTx } from './artifactSharedFolderService';
import { readProjectSourcesCustodyInTx } from '@/app/projects/sources/projectSourceService';
import { readAccountOwnedProjectSourceIdsInTx } from '@/app/projects/sources/projectSourceQuery';
import { projectSourceShareIdV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { emptyItemSharesV1, itemShareAudienceOfV1, setItemShareAudiencesV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { projectArtifactAccountEncryptionMigrationAudience, readArtifactAccountEncryptionMigrationRowsInTx,
    type ArtifactAccountEncryptionMigrationRow } from './artifactWriteService';
import { isReleasedEncryptedAccountJsonKv } from '@/app/kv/migrateAccountJsonKvEncryptionInTx';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    openArtifactStoredContentPair, openArtifactStoredContentBytes, openArtifactProvenanceBytes, readArtifactStoredContentBytes,
    artifactStoredProvenanceMatchesAccountMode, openArtifactDesignBuildManifest, openArtifactDesignBuildDecisions,
} from './artifactStoredContent';
import * as privacyKit from 'privacy-kit';
import { readVersionAccountEncryptionMigrationRecipientsInTx } from './artifactAccessService';
import { addArtifactDesignBuildBlobIds } from './artifactDesignBuildReferences';

const releasedEncryptedArtifactWhere = {
    ...artifactVisibleWhere, dataEncryptionKey: { not: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) },
};

const releasedEncryptedDisplay = { some: { displayDbValue: { startsWith: '{"t":"encrypted"' } } };

/**
 * What 0.2 left under the Account key of a Plain Account: Artifacts, the To-dos written with their index,
 * and the folder, tag, label and Session display values written before the person turned encryption off.
 */
export async function hasReleasedEncryptedContentInTx(tx: Tx, accountId: string): Promise<boolean> {
    const index = await tx.userKVStore.findUnique({ where: { accountId_key: { accountId, key: 'todo.index' } }, select: { key: true, value: true } });
    return isReleasedEncryptedAccountJsonKv(index)
        || await tx.artifact.findFirst({ where: { accountId, ...releasedEncryptedArtifactWhere }, select: { id: true } }) !== null
        || await tx.account.findFirst({ where: { id: accountId, OR: [
            { SessionOrganizationFolder: releasedEncryptedDisplay }, { SessionOrganizationTag: releasedEncryptedDisplay },
            { SessionOrganizationLabel: releasedEncryptedDisplay }, { SessionAppearance: releasedEncryptedDisplay },
        ] }, select: { id: true } }) !== null;
}

/** Whom the owner of a Plain Account shares each Project with, beside what they share directly: that audience reads its setup and deployments. */
async function withProjectSharesInTx(tx: Tx, accountId: string, shares: ItemSharesV1 | null): Promise<ItemSharesV1 | null> {
    const owned = await readAccountOwnedProjectSourceIdsInTx(tx, accountId);
    const projects = owned.length ? await readProjectSourcesCustodyInTx(tx, owned.map(project => project.id)) : undefined;
    const record = setItemShareAudiencesV1(shares ?? emptyItemSharesV1('artifact'), [...projects?.values() ?? []].map(({ source }) =>
        ({ id: projectSourceShareIdV1(source.id), audience: itemShareAudienceOfV1(source.audience.map(grant => grant.principal)) })));
    return record.items.length || record.folders?.length ? record : null;
}

/** The transition census also owns pagination; ordinary Artifact readers remain unchanged. */
export async function readArtifactAccountEncryptionMigrationInventoryInTx(params: Readonly<{
    tx: Tx; accountId: string; afterId?: string; limit: number;
    /** Only what 0.2 left encrypted in a Plain Account. A row that isn't intact is left out. */
    released?: true;
}>): Promise<ArtifactAccountEncryptionMigrationInventoryV1 | null> {
    const account = await params.tx.account.findUnique({ where: { id: params.accountId }, select: { encryptionMode: true } });
    const mode = account && resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (!mode || mode.status !== 'ready') return null;
    if (params.released && mode.mode !== 'plain') return { ownerAccountId: params.accountId, encryptionMode: 'e2ee', items: [], nextCursor: null };
    const contentMode = params.released ? 'e2ee' : mode.mode;
    const census = await readArtifactAccountEncryptionMigrationRowsInTx(params.tx, params.accountId,
        { afterId: params.afterId, take: params.limit + 1 }, params.released ? releasedEncryptedArtifactWhere : undefined,
        params.released ? 'e2ee' : mode.mode === 'e2ee' ? 'plain' : 'e2ee');
    const page = census.slice(0, params.limit);
    const versionRecipients = contentMode === 'plain'
        ? await readVersionAccountEncryptionMigrationRecipientsInTx(params.tx, params.accountId,
            page.filter(row => row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1).map(row => row.id))
        : undefined;
    const items: ArtifactAccountEncryptionMigrationInventoryV1['items'] = [];
    for (const row of page) {
        const item = await projectArtifactAccountEncryptionMigrationRowInTx(params.tx, params.accountId, contentMode, row);
        if (!item) {
            if (!params.released) return null;
            continue;
        }
        if (versionRecipients && item.ownership.kind === 'ordinary' && row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) {
            const migrationRecipients = versionRecipients.get(row.id);
            if (!migrationRecipients) return null;
            items.push({ ...item, kindHint: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, migrationRecipients });
        } else items.push(item);
    }
    const shares = contentMode === 'plain' && !params.afterId
        ? await withProjectSharesInTx(params.tx, params.accountId, await readArtifactSharesInTx(params.tx, params.accountId)) : null;
    return { ownerAccountId: params.accountId, encryptionMode: contentMode, ...(shares ? { shares } : {}), items,
        nextCursor: census.length > params.limit ? page.at(-1)!.id : null };
}

async function projectArtifactAccountEncryptionMigrationRowInTx(tx: Tx, accountId: string, mode: 'plain' | 'e2ee',
    row: ArtifactAccountEncryptionMigrationRow): Promise<ArtifactAccountEncryptionMigrationInventoryV1['items'][number] | null> {
    const classification = artifactClassificationFromRelations(row, accountId);
    if (classification.kind === 'invalid') return null;
    const content = { accountId, artifactId: row.id, mode, dataEncryptionKey: row.dataEncryptionKey };
    const opened = openArtifactStoredContentPair({ ...content, header: row.header, body: row.body });
    if (!opened) return null;
    // Unreadable details count as absent, except when only the Home's storage key is missing: the switch would lose them.
    const detailsKeyUnavailable = (details: Uint8Array) =>
        readArtifactStoredContentBytes({ ...content, field: 'provenance', content: details }) === 'storage_key_unavailable';
    const provenance = row.provenance ? openArtifactProvenanceBytes({ ...content, bodyVersion: row.bodyVersion,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, content: row.provenance }) : null;
    if (row.provenance && !provenance && detailsKeyUnavailable(row.provenance)) return null;
    if (!artifactStoredProvenanceMatchesAccountMode({ mode, artifactId: row.id, bodyVersion: row.bodyVersion,
        provenance, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey })) return null;
    const revisions: ArtifactAccountEncryptionMigrationInventoryV1['items'][number]['revisions'] = [];
    const envelopes = [{ ...opened, dataEncryptionKey: row.dataEncryptionKey }];
    for (const revision of row.revisions) {
        const body = openArtifactStoredContentBytes({ ...content, field: 'body', content: revision.body });
        if (!body) return null;
        const privateMetadata = revision.provenance ? openArtifactProvenanceBytes({ ...content, bodyVersion: revision.bodyVersion,
            provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, content: revision.provenance }) : null;
        if (revision.provenance && !privateMetadata && detailsKeyUnavailable(revision.provenance)) return null;
        revisions.push({ bodyVersion: revision.bodyVersion, body: Buffer.from(body).toString('base64'),
            provenance: privateMetadata ? privacyKit.encodeBase64(privateMetadata) : null });
        envelopes.push({ header: opened.header, body, dataEncryptionKey: row.dataEncryptionKey });
    }
    const designBuilds: NonNullable<ArtifactAccountEncryptionMigrationInventoryV1['items'][number]['designBuilds']> = [];
    for (const build of row.designBuilds) {
        const scope = { accountId, artifactId: row.id, number: build.number, mode };
        const manifest = openArtifactDesignBuildManifest({ ...scope, content: build.manifest });
        const decisions = build.decisions ? openArtifactDesignBuildDecisions({ ...scope, content: build.decisions }) : undefined;
        const blobIds = [...addArtifactDesignBuildBlobIds(new Set(), [build])];
        if (!manifest || decisions === null || !Array.isArray(build.blobIds) || blobIds.length !== build.blobIds.length) return null;
        designBuilds.push({ number: build.number, manifest, blobIds, ...(decisions ? { decisions } : {}) });
    }
    const ownership: ArtifactAccountEncryptionMigrationOwnershipV1 | null = classification.kind === 'ordinary'
        ? { kind: 'ordinary' }
        : await qualifyPluginArtifactAccountEncryptionMigrationInTx({ tx, accountId,
            artifactId: row.id, uiRelease: row.pluginUiArtifact?.release ?? null, packageRelease: row.packageAssetRelease, envelopes });
    if (!ownership) return null;
    return { id: row.id, ownership, publicAudience: projectArtifactAccountEncryptionMigrationAudience(row),
        // A plugin's stored files carry no kind hint; their release names them, and both archive kinds share one purpose.
        dataKeyPurpose: resolveArtifactDataKeyPurposeV1(ownership.kind === 'ordinary' ? decodeArtifactKindV1(row.kind).kindHint : PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1),
        header: Buffer.from(opened.header).toString('base64'), headerVersion: row.headerVersion,
        body: Buffer.from(opened.body).toString('base64'), bodyVersion: row.bodyVersion,
        dataEncryptionKey: Buffer.from(row.dataEncryptionKey).toString('base64'), revisions,
        provenance: provenance ? privacyKit.encodeBase64(provenance) : null,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey ? privacyKit.encodeBase64(new Uint8Array(row.provenanceDataEncryptionKey)) : null,
        ...(designBuilds.length ? { designBuilds } : {}),
        ...(row.reviewGraph ? { reviewGraph: row.reviewGraph } : {}),
        ...(row.actionTriggerDefinitions ? { actionTriggerDefinitions: row.actionTriggerDefinitions } : {}) };
}
