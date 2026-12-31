import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { Text } from '@/components/ui/text/Text';

vi.mock('react-native', async () => {
    const { createMeasuredImageMock } = await import('@/dev/testkit/mocks/reactNative');
    // Measuring an image is the platform's work.
    return { ...await import('@/dev/reactNativeStub'), Image: createMeasuredImageMock({ width: 12, height: 8 }) };
});

it.each(['picture', 'document', 'empty', 'withheld'] as const)('shows only what the Task reader can open from the returned edition (%s)', async (result) => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'result-reader';
    const serverId = await homes.addHome({ name: 'Results', serverUrl: 'https://returned-preview.test', accountId, currentAccount: true });
    const artifactId = 'returned-artifact';
    const path = `/v1/artifacts/${artifactId}`;
    const earlierText = 'The returned edition begins here.';
    const laterText = 'This later edition is unrelated to the Task return.';
    const imageBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><path d="M0 0h12v8H0z"/></svg>');
    const image = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', mime: 'image/svg+xml', sizeBytes: imageBytes.length,
        sha256: hashArtifactBinaryContent(imageBytes) };
    const blob = `${path}/blobs/${image.blobId}`;
    const earlierBody = result === 'empty' ? '' : result === 'document' ? earlierText : image;
    homes.artifacts(serverId).replaceStoredRow({
        id: artifactId, ownerAccountId: result === 'withheld' ? 'someone-else' : accountId, access: 'owner', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: 'Private title', excerpt: laterText }),
        body: encodePlainArtifactStoredContent({ body: laterText }),
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3,
    });
    if (result !== 'withheld') {
        homes.answer(serverId, `${path}/revisions/2`, {
            body: { bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: earlierBody }), createdAt: 2,
                sizeBytes: typeof earlierBody === 'string' ? earlierBody.length : earlierBody.sizeBytes },
        });
        homes.answer(serverId, blob, { body: { blobId: image.blobId, content: { t: 'plain', v: encodeBase64(imageBytes) } } });
    }
    const nextResult = 'The next returned document begins here.';
    if (result === 'empty') {
        homes.artifacts(serverId).replaceStoredRow({
            id: 'next-returned-artifact', ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ title: 'The other result' }),
            body: encodePlainArtifactStoredContent({ body: nextResult }),
            headerVersion: 1, bodyVersion: 1, seq: 4, createdAt: 1, updatedAt: 1,
        });
    }
    const results = [{ artifactId, bodyVersion: 2 },
        ...(result === 'empty' ? [{ artifactId: 'next-returned-artifact', bodyVersion: 1 }] : [])];
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { ReturnedArtifactPreview } = await import('./ArtifactCardPreview');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const readFiles = vi.fn();
    function FilesFallback() {
        React.useEffect(() => { readFiles(); }, []);
        return <Text>Returned workspace files</Text>;
    }
    const screen = await renderScreen(<ReturnedArtifactPreview results={results} lifetime={account.accountLifetime}
        fallback={<FilesFallback />} />);
    try {
        if (result === 'empty') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(nextResult));
            expect(homes.requestsFor(`${path}/revisions/2`)).toHaveLength(1);
            expect(readFiles).not.toHaveBeenCalled();
        } else if (result === 'withheld') {
            await vi.waitFor(() => expect(homes.requestsFor(path).length).toBeGreaterThan(0));
            expect(screen.findByTestId('returned-artifact-preview')).toBeNull();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Returned workspace files'));
            expect(readFiles).toHaveBeenCalledTimes(1);
            expect(homes.requestsFor(blob)).toHaveLength(0);
        } else {
            await vi.waitFor(() => expect(screen.findByTestId('returned-artifact-preview')).not.toBeNull());
            if (result === 'document') expect(screen.getTextContent()).toContain(earlierText);
            else expect(homes.requestsFor(blob)).toHaveLength(1);
            expect(screen.getTextContent()).not.toContain('Returned workspace files');
            expect(readFiles).not.toHaveBeenCalled();
        }
        expect(screen.getTextContent()).not.toContain(laterText);
        expect(screen.getTextContent()).not.toContain('Private title');
    } finally {
        await screen.unmount();
    }
});
