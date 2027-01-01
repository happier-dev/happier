import { describe, expect, it } from 'vitest';
import { resolveArtifactDataKeyPurposeV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { encodeArtifactRevisionDetailsFrameV1, readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { Encryption } from '@/sync/encryption/encryption';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import {
    createAccountArtifactStoredEnvelope,
    openAccountArtifactStoredEnvelope,
    openArtifactPrivateRevisionMetadata, openArtifactRevisionFrame,
    sealArtifactPrivateRevisionMetadata,
} from './accountArtifactEnvelope';

const header = Object.freeze({
    v: 1,
    kind: 'plugin.ui.archive',
    title: null,
    artifactGraph: Object.freeze({ contributionId: 'hosted' }),
});
const body = Object.freeze({ body: '{"v":1,"files":[]}' });

describe('Account Artifact stored envelope', () => {
    it('normalizes stored body fields while missing body stays unavailable', async () => {
        const envelope = { header: encodePlainArtifactStoredContent(header),
            body: encodePlainArtifactStoredContent({ ...body, extra: true }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
        await expect(openAccountArtifactStoredEnvelope({ mode: 'plain', envelope })).resolves.toEqual({ header, body });
        await expect(openAccountArtifactStoredEnvelope({ mode: 'plain', envelope: { ...envelope,
            body: encodePlainArtifactStoredContent({ extra: true }) } })).resolves.toBeNull();
    });
    it('refuses excess actor metadata before writing plaintext publicly shared content', async () => {
        const leaked = { body: 'Shared', provenance: { savedBy: { kind: 'person', accountId: 'private-actor' } } };
        await expect(createAccountArtifactStoredEnvelope({ mode: 'plain', header,
            body: leaked as unknown as Parameters<typeof createAccountArtifactStoredEnvelope>[0]['body'] })).resolves.toBeNull();
    });
    it.each(['plain', 'e2ee'] as const)('opens %s history details only for the named Artifact, revision and part', async mode => {
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const provenance = { savedBy: { kind: 'agent' as const, accountId: 'owner', sessionId: 'private-session' }, restoredFromBodyVersion: 1 };
        // Sharing a key in this test makes the part name the only distinction in a swap.
        const key = mode === 'e2ee' ? new Uint8Array(32).fill(17) : null;
        const target = { mode, artifactId, bodyVersion: 3, dataKey: key, contentDataKey: key };
        const stored = await sealArtifactPrivateRevisionMetadata({ ...target, provenance });
        await expect(openArtifactPrivateRevisionMetadata({ ...target, provenance: stored })).resolves.toEqual(provenance);
        await expect(openArtifactPrivateRevisionMetadata({ ...target, bodyVersion: 2, provenance: stored })).resolves.toBeUndefined();
        await expect(openArtifactPrivateRevisionMetadata({ ...target, artifactId: '22222222-2222-4222-8222-222222222222',
            provenance: stored })).resolves.toBeUndefined();
        if (mode === 'e2ee') await expect(openArtifactRevisionFrame({ ...target, dataKey: new Uint8Array(32).fill(19),
            provenance: stored })).rejects.toThrow();
        const frame = readArtifactRevisionDetailsFrameV1({ mode, provenance: stored });
        expect(frame?.managers).toBeDefined();
        expect(frame?.readers).toBeDefined();
        if (mode === 'e2ee' && frame?.managers?.t === 'encrypted' && frame.readers?.t === 'encrypted') {
            const swapped = encodeArtifactRevisionDetailsFrameV1(mode, { managers: frame.readers, readers: frame.managers });
            await expect(openArtifactPrivateRevisionMetadata({ ...target, provenance: swapped })).resolves.toBeUndefined();
        }
    });
    it('opens reader attribution with the content key when the manager key is unavailable', async () => {
        const mode = 'e2ee' as const;
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const contentDataKey = new Uint8Array(32).fill(11);
        const dataKey = new Uint8Array(32).fill(17);
        const provenance = {
            savedBy: { kind: 'agent' as const, accountId: 'owner', sessionId: 'private-session' },
            source: { machineId: 'private-machine', path: '/private/report', rootPath: '/private', sha: 'a'.repeat(64) },
        };
        const target = { mode, artifactId, bodyVersion: 3, contentDataKey };
        const stored = await sealArtifactPrivateRevisionMetadata({ ...target, provenance, dataKey });
        await expect(openArtifactPrivateRevisionMetadata({ ...target, provenance: stored, dataKey })).resolves.toEqual(provenance);
        await expect(openArtifactPrivateRevisionMetadata({ ...target, provenance: stored })).resolves.toEqual({
            savedBy: { kind: 'agent', accountId: 'owner' },
        });
    });

    it.each(['plain', 'e2ee'] as const)('treats the old-form %s provenance envelope as absent details', async mode => {
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const bodyVersion = 3;
        const oldProvenance = { savedBy: { kind: 'person' as const, accountId: 'owner' } };
        const key = new Uint8Array(32).fill(23);
        const stored = mode === 'plain'
            ? encodePlainArtifactStoredContent(oldProvenance)
            : await new ArtifactEncryption(key).encryptHeader(oldProvenance);
        await expect(openArtifactRevisionFrame({ mode, artifactId, bodyVersion,
            provenance: stored, ...(mode === 'e2ee' ? { dataKey: key, contentDataKey: key } : {}),
        })).resolves.toBeUndefined();
    });

    it('opens binary body metadata in plain and E2EE envelopes without treating it as empty text', async () => {
        const binaryBody = { body: { blobId: '00000000-0000-4000-8000-000000000001', mime: 'image/png', sizeBytes: 4, sha256: 'a'.repeat(64) } };
        for (const mode of ['plain', 'e2ee'] as const) {
            let key: Uint8Array | null = null;
            const envelope = await createAccountArtifactStoredEnvelope({ mode, header,
                body: binaryBody as unknown as Parameters<typeof createAccountArtifactStoredEnvelope>[0]['body'],
                encryptDataEncryptionKey: async dataKey => { key = dataKey; return dataKey; } });
            if (!envelope) throw new Error('Expected stored envelope');
            await expect(openAccountArtifactStoredEnvelope({ mode, envelope, decryptDataEncryptionKey: async () => key })).resolves.toEqual({ header, body: binaryBody });
        }
    });
    it('counts the Account’s own key copy as its authorship only when it was made for a plugin archive', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const seal = (purpose: ReturnType<typeof resolveArtifactDataKeyPurposeV1>, kind: string = header.kind) => createAccountArtifactStoredEnvelope({ mode: 'e2ee', header: { ...header, kind }, body,
            encryptDataEncryptionKey: dataKey => encryption.sealOwnResourceDataKey(dataKey, { custody: 'content-root', purpose }) });
        const open = async (envelope: Awaited<ReturnType<typeof seal>>) => openAccountArtifactStoredEnvelope({ mode: 'e2ee', envelope: envelope!,
            decryptDataEncryptionKey: (value, dataKeyPurpose = 'artifact') => encryption.decryptEncryptionKey(value, { serverId: 'home', accountId: 'account', dataKeyPurpose, workClass: 'interactive' }) });
        const purposeOf = resolveArtifactDataKeyPurposeV1;
        await expect(open(await seal(purposeOf(header.kind)))).resolves.toEqual({ header, body, authoredBy: 'account' });
        expect(await open(await seal(purposeOf(REVIEW_ARTIFACT_KIND_V1))) ?? {}).not.toHaveProperty('authoredBy');
        // One saved before archives had their own purpose stays readable.
        await expect(open(await seal('artifact'))).resolves.toEqual({ header, body });
        expect(await open(await seal(purposeOf(header.kind), 'workflow-definition.v1'))).not.toHaveProperty('authoredBy');
    });

    it('round-trips the incumbent plain Artifact representation without Account key material', async () => {
        const envelope = await createAccountArtifactStoredEnvelope({
            mode: 'plain',
            header,
            body,
        });
        expect(envelope).not.toBeNull();
        if (!envelope) throw new Error('Expected plain envelope');

        await expect(openAccountArtifactStoredEnvelope({
            mode: 'plain',
            envelope,
        })).resolves.toEqual({ header, body });
        await expect(openAccountArtifactStoredEnvelope({
            mode: 'e2ee',
            envelope,
            decryptDataEncryptionKey: async () => new Uint8Array(32),
        })).resolves.toBeNull();
    });

    it('round-trips the incumbent E2EE Artifact representation only through its data-key opener', async () => {
        let encryptedDataKey: Uint8Array | null = null;
        const envelope = await createAccountArtifactStoredEnvelope({
            mode: 'e2ee',
            header,
            body,
            encryptDataEncryptionKey: async (dataKey) => {
                encryptedDataKey = new Uint8Array(dataKey);
                return encryptedDataKey;
            },
        });
        expect(envelope).not.toBeNull();
        if (!envelope || !encryptedDataKey) throw new Error('Expected E2EE envelope');

        await expect(openAccountArtifactStoredEnvelope({
            mode: 'e2ee',
            envelope,
            decryptDataEncryptionKey: async () => encryptedDataKey,
        })).resolves.toEqual({ header, body });
        await expect(openAccountArtifactStoredEnvelope({
            mode: 'plain',
            envelope,
        })).resolves.toBeNull();
    });
});
