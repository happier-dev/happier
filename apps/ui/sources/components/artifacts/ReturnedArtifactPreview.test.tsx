import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewListHttpBodyV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { createReviewListResponseFixture } from '@/dev/testkit/fixtures/reviewListFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { Text } from '@/components/ui/text/Text';
import { artifactViewRoute, reviewViewRoute } from './artifactViewRoute';

const push = vi.hoisted(() => vi.fn());
// The App's navigation is the boundary.
vi.mock('@/components/appShell/workspace/destinationRoute', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>(), useRouter: () => ({ push }),
}));

vi.mock('react-native', async () => {
    const { createMeasuredImageMock } = await import('@/dev/testkit/mocks/reactNative');
    // Measuring an image is the platform's work.
    return { ...await import('@/dev/reactNativeStub'), Image: createMeasuredImageMock({ width: 12, height: 8 }) };
});

it.each([
    { result: 'picture', phase: false }, { result: 'document', phase: false },
    { result: 'empty', phase: false }, { result: 'withheld', phase: false },
    { result: 'picture', phase: true }, { result: 'document', phase: true }, { result: 'withheld', phase: true },
] as const)('shows only what the Task reader can open from the returned edition ($result, phase=$phase)', async ({ result, phase }) => {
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
    const provenance = (bodyVersion: number, name: string) => encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({
        artifactId, bodyVersion, provenance: {
            savedBy: { kind: 'person', accountId },
            checks: { by: { kind: 'person', accountId }, at: 2, items: [{ name, outcome: 'passed' }] },
        },
    }));
    homes.artifacts(serverId).replaceStoredRow({
        id: artifactId, ownerAccountId: result === 'withheld' ? 'someone-else' : accountId, access: 'owner', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: 'Private title', excerpt: laterText }),
        body: encodePlainArtifactStoredContent({ body: laterText }),
        provenance: provenance(3, 'Later check'),
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3,
    });
    if (result !== 'withheld') {
        homes.answer(serverId, `${path}/revisions/2`, {
            body: { bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: earlierBody }), createdAt: 2,
                provenance: provenance(2, 'Returned check'),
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
    const { ReturnedArtifactGallery } = await import('./ReturnedArtifactGallery');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const readFiles = vi.fn();
    function FilesFallback() {
        React.useEffect(() => { readFiles(); }, []);
        return <Text>Returned workspace files</Text>;
    }
    const shown = { results, lifetime: account.accountLifetime, fallback: <FilesFallback /> };
    const screen = await renderScreen(phase ? <ReturnedArtifactGallery {...shown} gallery={{ label: 'What came back', triedHeading: 'What was tried', openLabel: 'Open the Task',
        items: [{ title: 'Task caption', onOpen: () => undefined }], stands: <Text>Where it stands</Text>, narrow: false }} />
        : <ReturnedArtifactPreview {...shown} />);
    try {
        if (phase && result !== 'withheld') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Returned check'));
            expect(screen.getTextContent()).toContain('What was tried');
            expect(screen.getTextContent()).toContain('Where it stands');
            expect(homes.requestsFor(`${path}/revisions/2`)).toHaveLength(1);
            if (result === 'picture') {
                expect(screen.findByTestId('returned-artifact-preview')).not.toBeNull();
                expect(screen.getTextContent()).toContain('Task caption');
                expect(homes.requestsFor(blob)).toHaveLength(1);
            } else {
                expect(screen.findByTestId('returned-artifact-preview')).toBeNull();
                expect(screen.getTextContent()).toContain('Returned workspace files');
            }
        } else if (result === 'empty') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(nextResult));
            expect(homes.requestsFor(`${path}/revisions/2`)).toHaveLength(1);
            expect(readFiles).not.toHaveBeenCalled();
        } else if (result === 'withheld') {
            await vi.waitFor(() => expect(homes.requestsFor(path).length).toBeGreaterThan(0));
            expect(screen.findByTestId('returned-artifact-preview')).toBeNull();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Returned workspace files'));
            expect(readFiles).toHaveBeenCalledTimes(1);
            expect(homes.requestsFor(blob)).toHaveLength(0);
            expect(screen.getTextContent()).not.toContain('What was tried');
            expect(screen.getTextContent()).not.toContain('Task caption');
        } else {
            await vi.waitFor(() => expect(screen.findByTestId('returned-artifact-preview')).not.toBeNull());
            if (result === 'document') expect(screen.getTextContent()).toContain(earlierText);
            else expect(homes.requestsFor(blob)).toHaveLength(1);
            expect(screen.getTextContent()).not.toContain('Returned workspace files');
            expect(readFiles).not.toHaveBeenCalled();
        }
        expect(screen.getTextContent()).not.toContain(laterText);
        expect(screen.getTextContent()).not.toContain('Later check');
        expect(screen.getTextContent()).not.toContain('Private title');
    } finally {
        await screen.unmount();
    }
});

it.each(['picture', 'words'] as const)('keeps one frame from before the read until a returned picture stands in it, and lets words have their own height (%s)', async result => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'result-reader';
    const serverId = await homes.addHome({ name: 'Results', serverUrl: 'https://returned-wait.test', accountId, currentAccount: true });
    homes.artifacts(serverId).replaceStoredRow({
        id: 'notes', ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: 'notes' }), body: encodePlainArtifactStoredContent({ body: 'What the later notes say.' }),
        headerVersion: 3, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1,
    });
    const answered = createDeferred<void>();
    const words = 'What the notes say.';
    const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><path d="M0 0h12v8H0z"/></svg>');
    const image = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', mime: 'image/svg+xml', sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) };
    homes.answer(serverId, '/v1/artifacts/notes/revisions/2', { respondAfter: answered.promise,
        body: { bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: result === 'picture' ? image : words }), createdAt: 2,
            sizeBytes: result === 'picture' ? bytes.length : words.length } });
    homes.answer(serverId, `/v1/artifacts/notes/blobs/${image.blobId}`, { body: { blobId: image.blobId, content: { t: 'plain', v: encodeBase64(bytes) } } });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { ReturnedArtifactPreview } = await import('./ArtifactCardPreview');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const screen = await renderScreen(<ReturnedArtifactPreview lifetime={account.accountLifetime} results={[{ artifactId: 'notes', bodyVersion: 2 }]} />);
    try {
        await vi.waitFor(() => expect(homes.requestsFor('/v1/artifacts/notes/revisions/2')).toHaveLength(1));
        const held = screen.findByTestId('returned-artifact-frame')?.props.style;
        expect(held).toBeDefined();
        await act(async () => { answered.resolve(undefined); });
        await vi.waitFor(() => expect(screen.findByTestId('returned-artifact-preview')).not.toBeNull());
        if (result === 'picture') expect(screen.findByTestId('returned-artifact-frame')?.props.style).toEqual(held);
        else {
            expect(screen.getTextContent()).toContain(words);
            expect(screen.findByTestId('returned-artifact-frame')).toBeNull();
        }
    } finally {
        answered.resolve(undefined);
        await screen.unmount();
    }
});

it('lists the Review a Task brought back beside its picture, and opens either with the Task', async () => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'result-reader';
    const serverId = await homes.addHome({ name: 'Results', serverUrl: 'https://returned-review.test', accountId, currentAccount: true });
    const plain = (id: string, header: Record<string, unknown>, body: string) => homes.artifacts(serverId).replaceStoredRow({
        id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    });
    plain('notes', { title: 'notes' }, 'What the notes say.');
    const rounds = { v: 1, rounds: [{ ordinal: 1, startedAt: 1, state: 'completed', finishedAt: 5, reviewerIds: ['one'], runs: [] }] };
    plain('checkout-review', { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'checkout-review', title: 'Look at checkout-review' }, JSON.stringify(rounds));
    // The Home knows which of the returned entries are Reviews.
    homes.answer(serverId, 'POST /v1/reviews/list', { select: input => ({ body: createReviewListResponseFixture(
        ReviewListHttpBodyV1Schema.parse(input).reviewIds?.includes('checkout-review')
            ? [{ reviewId: 'checkout-review', sourceSessionId: null, rounds: [{ state: 'completed', finishedAt: 5, toDecide: 2 }] }] : [], accountId) }) });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { ReturnedArtifactPreview } = await import('./ArtifactCardPreview');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const task = { ownerAccountId: 'mira', taskId: 'job' };
    const screen = await renderScreen(<ReturnedArtifactPreview lifetime={account.accountLifetime} task={task}
        results={[{ artifactId: 'notes', bodyVersion: 1 }, { artifactId: 'checkout-review', bodyVersion: 1 }]} />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('What the notes say.'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Look at checkout-review'));
        // By name, once: what the Review is saved as is never drawn as a document.
        expect(screen.getTextContent()).not.toContain('reviewerIds');
        await screen.pressByTestIdAsync('returned-review:checkout-review');
        expect(push).toHaveBeenCalledExactlyOnceWith(reviewViewRoute('checkout-review', { serverId, task }));
        // A Review started from the picture finds the Task its result came back to.
        await screen.pressByTestIdAsync('returned-artifact-preview');
        expect(push).toHaveBeenLastCalledWith(artifactViewRoute('notes', { serverId, bodyVersion: 1, owningTask: task }));
    } finally {
        await screen.unmount();
    }
});

it('leads with the first picture of a phase and shows what a person chooses beside it', async () => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'result-reader';
    const serverId = await homes.addHome({ name: 'Results', serverUrl: 'https://returned-gallery.test', accountId, currentAccount: true });
    const imageBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"/>');
    const image = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', mime: 'image/svg+xml', sizeBytes: imageBytes.length, sha256: hashArtifactBinaryContent(imageBytes) };
    const bodies = { notes: 'What the notes say.', screenshot: image };
    for (const [id, body] of Object.entries(bodies)) {
        homes.artifacts(serverId).replaceStoredRow({
            id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ title: id }), body: encodePlainArtifactStoredContent({ body }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
    }
    homes.answer(serverId, `/v1/artifacts/screenshot/blobs/${image.blobId}`, { body: { blobId: image.blobId, content: { t: 'plain', v: encodeBase64(imageBytes) } } });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { ReturnedArtifactGallery } = await import('./ReturnedArtifactGallery');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const screen = await renderScreen(<ReturnedArtifactGallery lifetime={account.accountLifetime} fallback={<Text>Every finished Task</Text>}
        results={[{ artifactId: 'notes', bodyVersion: 1 }, { artifactId: 'screenshot', bodyVersion: 1 }]}
        gallery={{ label: 'What came back', triedHeading: 'What was tried', openLabel: 'Open the Task', narrow: false,
            items: [{ title: 'Notes', say: 'We wrote it down.', onOpen: () => undefined }, { title: 'Basket', say: 'The basket opens.', onOpen: () => undefined }] }} />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('The basket opens.'));
        expect(screen.getTextContent()).not.toContain('Every finished Task');
        expect(screen.getTextContent()).not.toContain('We wrote it down.');
        const tabs = screen.findAll(node => node.props.accessibilityRole === 'tab' && typeof node.props.onPress === 'function');
        await act(async () => { tabs.find(tab => tab.props.accessibilityLabel === 'Notes')!.props.onPress(); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('We wrote it down.'));
        expect(screen.getTextContent()).not.toContain('The basket opens.');
    } finally {
        await screen.unmount();
    }
});
