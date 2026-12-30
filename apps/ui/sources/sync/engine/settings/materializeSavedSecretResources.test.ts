import { describe, expect, it, vi } from 'vitest';
import {
    makeOwnedSavedSecretIdV1,
    sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import {
    type SavedSecretCatalogEntryV1,
    type SavedSecretResourceMaterialV1,
} from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import { AccountEncryptionMaterialUnavailableError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import { materializeSavedSecretResources } from './materializeSavedSecretResources';

const entry = {
    ref: 'happier:shared-secret:v1:resource-a',
    source: 'shared_resource',
    relationship: 'recipient',
    name: 'Team key',
    kind: 'apiKey',
    encryptionMode: 'plain',
    owner: {
        kind: 'account',
        accountId: 'owner-a',
        name: 'Ada',
        firstName: 'Ada',
        lastName: null,
        username: null,
        avatarUrl: null,
    },
    accessSources: [{ kind: 'account' }],
    audience: null,
    ownerAccountId: 'owner-a',
    revision: 2,
    materialStatus: 'ready',
    capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
} as const satisfies SavedSecretCatalogEntryV1;

describe('materializeSavedSecretResources', () => {
    it.each(['plain', 'e2ee'] as const)('opens a %s passkey at the resource owner without making it a scalar secret', async mode => {
        const dataKey = new Uint8Array(32).fill(7);
        const content = { v: 2 as const, name: 'Example passkey', kind: 'other' as const,
            source: { kind: 'passkey' as const, rpId: 'example.com', credentialId: 'AQID', userHandle: 'BAUG',
                privateKey: 'BwgJ', algorithm: -7 as const, signCount: 0, backupEligibility: true, backupState: true } };
        const passkeyEntry = { ...entry, name: content.name, kind: content.kind, encryptionMode: mode };
        const decryptDataKeyEnvelope = vi.fn(async () => dataKey.slice());
        const result = await materializeSavedSecretResources({ resources: [{ resourceId: 'resource-a', encryptionMode: mode,
            entry: passkeyEntry, recipientEnvelope: mode === 'e2ee' ? { encryptedDataKey: 'key-envelope', recipientContentPublicKeyFingerprint: 'fingerprint' } : null,
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode, content,
                resourceDataKey: dataKey, randomBytes: length => new Uint8Array(length).fill(3) }) }], decryptDataKeyEnvelope });
        expect(result.entries).toEqual([passkeyEntry]);
        expect(result.materializedSecrets).toEqual([]);
        expect(result.contents.get(entry.ref)).toEqual(content);
        expect(decryptDataKeyEnvelope).toHaveBeenCalledTimes(mode === 'e2ee' ? 1 : 0);
    });
    it('projects the opened name for a colleague and keeps the owner when opening is unavailable', async () => {
        const dataKey = new Uint8Array(32).fill(7);
        const listed = { ...entry, name: null, encryptionMode: 'e2ee' as const };
        const material: SavedSecretResourceMaterialV1 = { resourceId: 'resource-a', entry: listed, encryptionMode: 'e2ee',
            recipientEnvelope: { encryptedDataKey: 'key-envelope', recipientContentPublicKeyFingerprint: 'fingerprint' },
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'e2ee', resourceDataKey: dataKey,
                content: { v: 1, name: 'Renamed token', kind: 'apiKey', value: 'fixture-value' },
                randomBytes: length => new Uint8Array(length).fill(3) }) };
        const opened = await materializeSavedSecretResources({ resources: [material], decryptDataKeyEnvelope: async () => dataKey.slice() });
        expect(opened.entries).toEqual([{ ...listed, name: 'Renamed token' }]);
        const unavailable = await materializeSavedSecretResources({ resources: [material], decryptDataKeyEnvelope: async () => null });
        expect(unavailable.entries[0]).toMatchObject({ name: null, owner: entry.owner });
    });

    it('keeps the current-key row usable while the historical row waits', async () => {
        const current = new Uint8Array(32).fill(17);
        const previous = new Uint8Array(32).fill(18);
        const row = (key: Uint8Array, value: string) => {
            const resourceId = makeOwnedSavedSecretIdV1(key, length => new Uint8Array(length).fill(3));
            return { resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                entry: { ...entry, ref: `happier:shared-secret:v1:${resourceId}` },
                storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', ownerKeys: [key],
                    content: { v: 1, name: entry.name, kind: entry.kind, value } }),
            } satisfies SavedSecretResourceMaterialV1;
        };
        const currentRow = row(current, 'current');
        const previousRow = row(previous, 'historical');
        const readOwnerKeys = vi.fn(async (includeHistory = true) => {
            if (includeHistory) throw new AccountEncryptionMaterialUnavailableError('history offline');
            return [current.slice()];
        });
        const read = (resources: SavedSecretResourceMaterialV1[]) => materializeSavedSecretResources({
            resources, readOwnerKeys, decryptDataKeyEnvelope: async () => null,
        });
        expect((await read([currentRow])).contents.get(currentRow.entry.ref)).toMatchObject({ value: 'current' });
        expect(readOwnerKeys).toHaveBeenCalledExactlyOnceWith(false);
        const opened = await read([previousRow, currentRow]);
        expect(opened.materializedSecrets.map(secret => secret.encryptedValue.value)).toEqual(['current']);
        expect(opened.materialErrors[previousRow.entry.ref]).toMatchObject({
            code: 'encryption-material-unavailable', retryable: true,
        });
        expect(readOwnerKeys.mock.calls).toEqual([[false], [false], [true]]);
    });

    it('opens an ordinary unencrypted row when this device no longer holds the current Account key', async () => {
        const resourceId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
        const content = { v: 1 as const, name: 'Team key', kind: 'apiKey' as const, value: 'fixture-value' };
        const result = await materializeSavedSecretResources({
            resources: [{ resourceId, encryptionMode: 'plain', entry, recipientEnvelope: null,
                storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }) }],
            readOwnerKeys: async () => { throw new AccountEncryptionMaterialUnavailableError(); },
            decryptDataKeyEnvelope: async () => null,
        });
        expect(result.materialErrors).toEqual({});
        expect(result.contents.get(entry.ref)).toEqual(content);
    });
    it('keeps external resource metadata without manufacturing an inline secret value', async () => {
        const result = await materializeSavedSecretResources({ resources: [{ resourceId: 'resource-a', encryptionMode: 'plain',
            entry, recipientEnvelope: null, storedContent: { t: 'plain', v: { v: 2, name: 'Team key', kind: 'apiKey',
                source: { kind: 'external', contribution: { pluginId: 'acme.vault', localId: 'vault' },
                    account: 'my-account', reference: 'op://vault/item/token' } } } }],
            decryptDataKeyEnvelope: async () => null });
        expect(result.entries).toEqual([entry]);
        expect(result.materializedSecrets).toEqual([]);
    });
    it('does not open E2EE content when its caller retires during the key boundary', async () => {
        const dataKey = new Uint8Array(32).fill(7);
        const sealed = sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'e2ee', resourceDataKey: dataKey,
            content: { v: 1, name: 'Team key', kind: 'apiKey', value: 'must-not-open-after-retirement' },
            randomBytes: length => new Uint8Array(length).fill(3) });
        if (sealed.t !== 'encrypted') throw new Error('Expected encrypted fixture');
        const ciphertext = sealed.c;
        let bodyCipherReads = 0;
        const encrypted = {
            resourceId: 'resource-a', encryptionMode: 'e2ee', entry: { ...entry, encryptionMode: 'e2ee' },
            storedContent: { t: 'encrypted', get c() { bodyCipherReads++; return ciphertext; } },
            recipientEnvelope: { encryptedDataKey: 'opaque-envelope', recipientContentPublicKeyFingerprint: 'fingerprint' },
        } satisfies SavedSecretResourceMaterialV1;
        let current = true;
        const result = await materializeSavedSecretResources({ resources: [encrypted], isCurrent: () => current,
            // The key adapter is the boundary; authenticated body opening remains real.
            decryptDataKeyEnvelope: async () => { current = false; return dataKey; } });
        expect(result.materializedSecrets).toEqual([]);
        expect(bodyCipherReads).toBe(0);
        expect(JSON.stringify(result)).not.toContain('must-not-open-after-retirement');
        expect(dataKey.every(byte => byte === 0)).toBe(true);
    });

    it('keeps healthy rows usable while excluding row-local corrupt records from the reference catalog', async () => {
        const healthy = {
            resourceId: 'resource-a',
            encryptionMode: 'plain',
            entry,
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'resource-a',
                mode: 'plain',
                content: { v: 1, name: 'Team key', kind: 'apiKey', value: 'plain-value' },
            }),
            recipientEnvelope: null,
        } satisfies SavedSecretResourceMaterialV1;
        const corruptOwner = {
            entry: {
                materialStatus: 'resource_corrupt',
                relationship: 'owner',
                repair: {
                    kind: 'delete_resource',
                    resourceId: 'retained-corrupt-row',
                    expectedRevision: 3,
                },
            },
        } satisfies SavedSecretResourceMaterialV1;
        const corruptRecipient = {
            entry: {
                materialStatus: 'resource_corrupt',
                relationship: 'recipient',
                repair: null,
            },
        } satisfies SavedSecretResourceMaterialV1;

        const result = await materializeSavedSecretResources({
            resources: [corruptOwner, healthy, corruptRecipient],
            decryptDataKeyEnvelope: async () => null,
        });

        expect(result.entries).toEqual([entry]);
        expect(result.corruptEntries).toEqual([corruptOwner.entry, corruptRecipient.entry]);
        expect(result.materializedSecrets.map((secret) => secret.id)).toEqual([entry.ref]);
    });

    it('opens authorized plain and E2EE resources into ephemeral Saved Secret rows', async () => {
        const dataKey = new Uint8Array(32).fill(7);
        const plain = {
            resourceId: 'resource-a', encryptionMode: 'plain', entry,
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'resource-a', mode: 'plain',
                content: { v: 1, name: 'Team key', kind: 'apiKey', value: 'plain-value' },
            }),
            recipientEnvelope: null,
        } satisfies SavedSecretResourceMaterialV1;
        const encrypted = {
            resourceId: 'resource-b', encryptionMode: 'e2ee',
            entry: {
                ...entry,
                ref: 'happier:shared-secret:v1:resource-b',
                name: 'Encrypted key',
                kind: 'token',
                encryptionMode: 'e2ee',
            },
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'resource-b', mode: 'e2ee', resourceDataKey: dataKey,
                content: { v: 1, name: 'Encrypted key', kind: 'token', value: 'encrypted-value' },
                randomBytes: (length) => new Uint8Array(length).fill(3),
            }),
            recipientEnvelope: { encryptedDataKey: 'opaque-envelope', recipientContentPublicKeyFingerprint: 'fingerprint' },
        } satisfies SavedSecretResourceMaterialV1;
        const decryptDataKeyEnvelope = vi.fn(async () => dataKey);

        const result = await materializeSavedSecretResources({ resources: [plain, encrypted], decryptDataKeyEnvelope });

        expect(result.materializedSecrets.map((secret) => ({ id: secret.id, value: secret.encryptedValue.value }))).toEqual([
            { id: entry.ref, value: 'plain-value' },
            { id: encrypted.entry.ref, value: 'encrypted-value' },
        ]);
        expect(decryptDataKeyEnvelope).toHaveBeenCalledExactlyOnceWith('opaque-envelope', 'saved-secret');
    });

    it('fails one corrupt row closed without hiding independently usable resources', async () => {
        const plain = {
            resourceId: 'resource-b', encryptionMode: 'plain',
            entry: { ...entry, ref: 'happier:shared-secret:v1:resource-b', name: 'Usable key' },
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'resource-b', mode: 'plain',
                content: { v: 1, name: 'Usable key', kind: 'apiKey', value: 'usable-value' },
            }),
            recipientEnvelope: null,
        } satisfies SavedSecretResourceMaterialV1;
        const resource = {
            resourceId: 'resource-a', encryptionMode: 'e2ee',
            entry: { ...entry, encryptionMode: 'e2ee' },
            storedContent: { t: 'encrypted', c: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' },
            recipientEnvelope: { encryptedDataKey: 'opaque-envelope', recipientContentPublicKeyFingerprint: 'fingerprint' },
        } satisfies SavedSecretResourceMaterialV1;

        const result = await materializeSavedSecretResources({
            resources: [plain, resource],
            decryptDataKeyEnvelope: async () => null,
        });

        expect(result.materializedSecrets.map((secret) => secret.id)).toEqual([plain.entry.ref]);
        expect(result.materialErrors?.[entry.ref]?.code).toBe('credential_unavailable');
        const { applySavedSecretCatalogPage, resolveSavedSecretReference, resetSavedSecretCatalogSnapshotsForTests } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        const scope = { serverId: 'material-error-home', accountId: 'material-error-account' };
        applySavedSecretCatalogPage({ scope, ...result, observedAt: 1 });
        expect(resolveSavedSecretReference(scope, [], entry.ref).errorCause?.code).toBe('credential_unavailable');
        resetSavedSecretCatalogSnapshotsForTests();
        expect(result.entries.find((candidate) => candidate.ref === entry.ref)?.materialStatus)
            .toBe('temporarily_unavailable');
    });

    it('refuses material whose opened identity contradicts the catalog entry', async () => {
        // The content is authenticated, so this is not forgery: it is a catalog
        // row and a material snapshot that no longer describe the same secret.
        // Handing the picker that pair would let a Session be bound to a secret
        // the person did not choose, so the row fails closed like any other
        // unusable material instead of silently renaming itself.
        const mismatchedName = {
            resourceId: 'resource-a', encryptionMode: 'plain', entry,
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'resource-a', mode: 'plain',
                content: { v: 1, name: 'Other key', kind: 'apiKey', value: 'plain-value' },
            }),
            recipientEnvelope: null,
        } satisfies SavedSecretResourceMaterialV1;
        const mismatchedKind = {
            resourceId: 'resource-b', encryptionMode: 'plain',
            entry: { ...entry, ref: 'happier:shared-secret:v1:resource-b' },
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'resource-b', mode: 'plain',
                content: { v: 1, name: 'Team key', kind: 'token', value: 'plain-value' },
            }),
            recipientEnvelope: null,
        } satisfies SavedSecretResourceMaterialV1;
        const agreeing = {
            resourceId: 'resource-c', encryptionMode: 'plain',
            entry: { ...entry, ref: 'happier:shared-secret:v1:resource-c' },
            storedContent: sealSavedSecretResourceStoredContentV1({
                resourceId: 'resource-c', mode: 'plain',
                content: { v: 1, name: 'Team key', kind: 'apiKey', value: 'plain-value' },
            }),
            recipientEnvelope: null,
        } satisfies SavedSecretResourceMaterialV1;

        const result = await materializeSavedSecretResources({
            resources: [mismatchedName, mismatchedKind, agreeing],
            decryptDataKeyEnvelope: async () => null,
        });

        expect(result.materializedSecrets.map((secret) => secret.id)).toEqual([agreeing.entry.ref]);
        expect(result.entries.find((candidate) => candidate.ref === entry.ref)?.materialStatus)
            .toBe('temporarily_unavailable');
        expect(result.entries.find((candidate) => candidate.ref === mismatchedKind.entry.ref)?.capabilities.use)
            .toBe(false);
    });
});
