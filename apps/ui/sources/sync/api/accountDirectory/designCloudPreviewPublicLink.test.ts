import { expect, it, vi } from 'vitest';
import { CloudDesignPreviewPublicationV1Schema, type CloudDesignPreviewPublicationUpdateV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { readPublishedDesignPreviewOnCloud, updateFrozenDesignOnCloud } from './designCloudPreviewPublicLink';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

it.each([false, true])('does zero Cloud writes for an unchanged frozen snapshot with binary %s and refuses a switched share', async binary => {
    const dataKey = new Uint8Array(32).fill(11);
    const encryption = new ArtifactEncryption(dataKey);
    const header = { kind: 'design_preview.v1', title: 'Private Cloud photo album', unsplashPhotoDelivery: 'embedded',
        reviewQuestion: 'Which Cloud photo would you frame?', sharerName: 'Nora Cloud Photographer' };
    const bytes = Uint8Array.of(1, 2, 3);
    const body = binary ? { blobId: crypto.randomUUID(), mime: 'application/zip', sizeBytes: bytes.length,
        sha256: hashArtifactBinaryContent(bytes) } : 'frozen design';
    const destinationBody = typeof body === 'string' ? body : { ...body, blobId: crypto.randomUUID() };
    const current = { ...CloudDesignPreviewPublicationV1Schema.parse({
        publicShare: { id: 'selected-share', subject: { kind: 'artifact', id: 'preview' }, keyDerivation: 'fragment_v1',
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1 },
        viewerOrigin: 'https://cloud.example.test', headerVersion: 1, bodyVersion: 1,
        header: await encryption.encryptHeader(header),
        dataEncryptionKey: 'YQ==', sealedDiscussionKey: null, discussionDataEncryptionKey: null,
    }), body: await encryption.encryptBody({ body: destinationBody }) };
    const refreshed = { ...header, reviewQuestion: 'Which Cloud photo would you print?' };
    let stored = current;
    let writes = 0;
    // This adapter is the Directory HTTP and key-custody boundary; encryption and comparison remain real.
    const client = {
        read: async () => stored,
        openDataKey: async () => new Uint8Array(dataKey),
        update: async (_target: unknown, update: CloudDesignPreviewPublicationUpdateV1) => {
            writes += 1;
            if (!update.header) throw new Error('Cloud refresh sent no header');
            expect(update.header.expectedVersion).toBe(current.headerVersion);
            const request = JSON.stringify(update);
            for (const fact of ['reviewQuestion', 'sharerName', header.title, refreshed.reviewQuestion, header.sharerName]) {
                expect(request).not.toContain(fact);
            }
            stored = { ...current, header: update.header.content, headerVersion: current.headerVersion + 1,
                ...(update.body ? { body: update.body.content, bodyVersion: current.bodyVersion + 1 } : {}) };
            const { header: _header, body: _body, ...result } = stored;
            return result;
        },
    };
    const input = { client, artifactId: 'preview', shareId: 'selected-share', source: { header, body,
        storageMode: 'plain' as const, ...(binary ? { binary: bytes } : {}) } };
    await expect(updateFrozenDesignOnCloud(input)).resolves.toEqual(current);
    expect(writes).toBe(0);
    await expect(updateFrozenDesignOnCloud({ ...input, shareId: 'replaced-share' }))
        .rejects.toMatchObject({ errorCode: 'public_share_subject_mismatch' });
    expect(writes).toBe(0);
    const result = await updateFrozenDesignOnCloud({ ...input, source: { ...input.source, header: refreshed } });
    expect(result.headerVersion).toBe(current.headerVersion + 1);
    if (!stored.header) throw new Error('Cloud refresh stored no header');
    await expect(encryption.decryptHeaderRaw(stored.header)).resolves.toEqual(refreshed);
    if (!binary) {
        await expect(readPublishedDesignPreviewOnCloud({
            client: { ...client, isCurrent: () => true },
            artifactId: input.artifactId, shareId: input.shareId, bodyVersion: result.bodyVersion,
        })).resolves.toMatchObject({ artifact: { title: refreshed.title, rawHeader: refreshed, body } });
    }
    expect(writes).toBe(1);
});
