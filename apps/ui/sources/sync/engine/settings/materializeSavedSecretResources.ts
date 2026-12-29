import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { SavedSecretResourceContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { SavedSecretCatalogCorruptEntryV1, SavedSecretCatalogEntryV1, SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import type { ScopedSnapshotError } from '@/sync/domains/scope/scopedSnapshotFacts';
import type { SavedSecret } from '@/sync/domains/settings/savedSecretTypes';

type HealthySavedSecretResourceMaterialV1 = Extract<
    SavedSecretResourceMaterialV1,
    Readonly<{ resourceId: string }>
>;

function isHealthySavedSecretResourceMaterialV1(
    resource: SavedSecretResourceMaterialV1,
): resource is HealthySavedSecretResourceMaterialV1 {
    return 'resourceId' in resource;
}

export async function materializeSavedSecretResources(params: Readonly<{
    resources: readonly SavedSecretResourceMaterialV1[];
    decryptDataKeyEnvelope: (encryptedDataKey: string, purpose: 'saved-secret') => Promise<Uint8Array | null>;
    labelsOnly?: boolean;
    /** Optional mounted-consumer lifetime; never an authorization decision. */
    isCurrent?: () => boolean;
}>): Promise<Readonly<{
    entries: readonly SavedSecretCatalogEntryV1[];
    corruptEntries: readonly SavedSecretCatalogCorruptEntryV1[];
    materializedSecrets: readonly SavedSecret[];
    materialErrors: Readonly<Record<string, ScopedSnapshotError>>;
    /** Operation-local opened content; never persisted in catalog display state. */
    contents: ReadonlyMap<string, SavedSecretResourceContentV1>;
}>> {
    type ResourceOutcome =
        | Readonly<{ kind: 'corrupt'; entry: SavedSecretCatalogCorruptEntryV1 }>
        | Readonly<{ kind: 'passthrough'; entry: SavedSecretCatalogEntryV1 }>
        | Readonly<{ kind: 'opened'; entry: SavedSecretCatalogEntryV1; content: SavedSecretResourceContentV1; secret: SavedSecret | null }>
        | Readonly<{ kind: 'error'; ref: string; error: ScopedSnapshotError; entry: SavedSecretCatalogEntryV1 }>;

    // Launch all recipient data-key openings in the same microtask turn so batched
    // key-opening adapters coalesce the entire catalog into one worker IPC wave.
    const outcomes: ResourceOutcome[] = await Promise.all(params.resources.map(async (resource): Promise<ResourceOutcome> => {
        // Corrupt rows expose only row-local repair metadata and deliberately
        // have no canonical Saved Secret reference. They cannot enter the
        // reference/material catalog, but must not hide independent rows.
        if (!isHealthySavedSecretResourceMaterialV1(resource)) {
            return { kind: 'corrupt', entry: resource.entry };
        }
        const unavailableEntry = resource.encryptionMode === 'e2ee' ? { ...resource.entry, name: null } : resource.entry;
        if (resource.entry.materialStatus !== 'ready') {
            return { kind: 'passthrough', entry: unavailableEntry };
        }

        try {
            if (params.isCurrent?.() === false) throw new Error('Saved Secret material read retired');
            if (!resource.storedContent) throw Object.assign(new Error('Ready Saved Secret resource omitted content'), { code: 'saved_secret_material_content_missing' });
            const content = resource.encryptionMode === 'plain'
                ? openSavedSecretResourceStoredContentV1({
                    resourceId: resource.resourceId,
                    mode: 'plain',
                    storedContent: resource.storedContent,
                })
                : await (async () => {
                    if (!resource.recipientEnvelope) throw Object.assign(new Error('Missing recipient key'), { code: 'credential_unavailable' });
                    const dataKey = await params.decryptDataKeyEnvelope(resource.recipientEnvelope.encryptedDataKey, 'saved-secret');
                    if (!dataKey) throw Object.assign(new Error('Recipient key unavailable'), { code: 'credential_unavailable' });
                    try {
                        if (params.isCurrent?.() === false) return null;
                        return openSavedSecretResourceStoredContentV1({
                            resourceId: resource.resourceId,
                            mode: 'e2ee',
                            storedContent: resource.storedContent,
                            resourceDataKey: dataKey,
                        });
                    } finally {
                        dataKey.fill(0);
                    }
                })();
            if (!content) throw Object.assign(new Error('Saved Secret resource material authentication failed'), { code: 'saved_secret_material_authentication_failed' });
            // The catalog row and the opened material must describe the same
            // secret. They are read as two snapshots, so a stale pair would
            // otherwise hand a picker a row labelled as one secret carrying the
            // value of another. For encrypted resources, the opened content owns the name.
            if ((resource.encryptionMode === 'plain' && resource.entry.name !== null && resource.entry.name !== content.name)
                || (resource.entry.kind !== null && resource.entry.kind !== content.kind)) {
                throw Object.assign(new Error('Saved Secret catalog entry contradicts its opened material'), { code: 'saved_secret_material_identity_mismatch' });
            }

            const entry = { ...resource.entry, name: content.name };
            if (params.labelsOnly) return { kind: 'passthrough', entry };
            const secret = content.v === 1 ? Object.freeze({
                id: resource.entry.ref,
                name: content.name,
                kind: content.kind,
                encryptedValue: Object.freeze({ _isSecretValue: true, value: content.value }),
                createdAt: 0,
                updatedAt: resource.entry.revision ?? 0,
            }) satisfies SavedSecret : null;
            return { kind: 'opened', entry, content, secret };
        } catch (error) {
            return {
                kind: 'error',
                ref: resource.entry.ref,
                error: Object.freeze({ kind: 'invalid', retryable: false,
                    code: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                        ? error.code : 'saved_secret_material_invalid' }),
                entry: Object.freeze({
                    ...unavailableEntry,
                    materialStatus: 'temporarily_unavailable',
                    capabilities: Object.freeze({ ...resource.entry.capabilities, use: false }),
                }),
            };
        }
    }));

    const entries: SavedSecretCatalogEntryV1[] = [];
    const corruptEntries: SavedSecretCatalogCorruptEntryV1[] = [];
    const materialized: SavedSecret[] = [];
    const materialErrors: Record<string, ScopedSnapshotError> = {};
    const contents = new Map<string, SavedSecretResourceContentV1>();
    for (const outcome of outcomes) {
        if (outcome.kind === 'corrupt') {
            corruptEntries.push(outcome.entry);
        } else if (outcome.kind === 'passthrough') {
            entries.push(outcome.entry);
        } else if (outcome.kind === 'opened') {
            entries.push(outcome.entry);
            contents.set(outcome.entry.ref, outcome.content);
            if (outcome.secret) materialized.push(outcome.secret);
        } else {
            materialErrors[outcome.ref] = outcome.error;
            entries.push(outcome.entry);
        }
    }
    return Object.freeze({
        entries: Object.freeze(entries),
        corruptEntries: Object.freeze(corruptEntries),
        materializedSecrets: Object.freeze(materialized),
        contents,
        materialErrors: Object.freeze(materialErrors),
    });
}
