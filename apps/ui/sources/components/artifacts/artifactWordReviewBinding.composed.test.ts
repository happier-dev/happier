import { expect, it, onTestFinished } from 'vitest';
import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    PluginUiArtifactsManifestEntryV2Schema,
    PluginUiHostApiRequestEnvelopeV1Schema,
} from '@happier-dev/protocol/plugins/ui';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';

it('serves the verified before edition through the mounted Word refs on the retained Artifact Home', async () => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'viewer-account';
    const serverId = await homes.addHome({ name: 'Viewer Home', serverUrl: 'https://word-editions.test', accountId, currentAccount: true });
    const artifactId = 'retained-letter';
    const name = 'Letter.docx';
    const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const beforeBytes = new Uint8Array([0x50, 0x4b, 3, 4, 2]);
    const afterBytes = new Uint8Array([0x50, 0x4b, 3, 4, 3]);
    const before = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', mime, sizeBytes: beforeBytes.length, sha256: hashArtifactBinaryContent(beforeBytes) };
    const after = { blobId: 'b6f2914d-6d3e-4128-aee1-4f842ed1efae', mime, sizeBytes: afterBytes.length, sha256: hashArtifactBinaryContent(afterBytes) };
    const review = {
        source: { kind: 'artifact', artifactId, revision: '2' },
        before: { revision: '2', sha256: before.sha256 }, after: { sha256: after.sha256 },
        changeId: 'a1b2c3d4-1234-4321-8765-123456789abc', changes: [], consequences: [], notices: [],
    };
    homes.artifacts(serverId).replaceStoredRow({
        id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ title: name, officeWordReview: review }),
        body: encodePlainArtifactStoredContent({ body: after }),
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3,
    });
    const base = `/v1/artifacts/${artifactId}`;
    const earlierRoute = `${base}/revisions/2`;
    const earlierRow = { bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: before }), createdAt: 2, sizeBytes: before.sizeBytes };
    homes.answer(serverId, earlierRoute, { body: earlierRow });
    for (const [reference, bytes] of [[before, beforeBytes], [after, afterBytes]] as const) {
        homes.answer(serverId, `${base}/blobs/${reference.blobId}`, {
            body: { blobId: reference.blobId, content: { t: 'plain', v: encodeBase64(bytes) } },
        });
    }

    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { readArtifactBinaryForAccount } = await import('@/sync/ops/actions/actionAccountContext');
    const { createArtifactOpenableContentBinding, createPluginSurfaceOpenableContentHandlers } =
        await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    const { readArtifactWordReviewMarker, resolveArtifactWordReviewBinding } = await import('./artifactWordReviewBinding');
    const { resolveArtifactFileViewer } = await import('./artifactFileViewer');
    const { manifest: sourceManifest } = await import('@happier-dev/plugins-document-previews/manifest');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(sourceManifest);
    // The test app supplies a hosted graph at the package inventory boundary.
    const entry = 'hosted-web/office-docx/index.html';
    const html = new TextEncoder().encode('<!doctype html><main>Office</main>');
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
        artifactId: 'office-docx', tier: 'hostedWeb', entry,
        files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(html), byteSize: html.byteLength }],
        digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes: html }]),
        builtWith: { staging: 'staticDirectory' }, hostUiApiRange: '^1.0.0',
    });
    const availability = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [{
        pluginId: manifest.id, pluginVersion: manifest.version, packageName: '@happier-dev/plugins-document-previews',
        displayName: 'Document previews', normalizedManifest: manifest, artifactGraphs: [graph],
        entriesById: projectPluginPortableUiDeclarationsV1(manifest, [graph]),
    }] });
    const scope = { serverId, accountId };
    const signal = new AbortController().signal;
    const opened = await readArtifactViewThroughAction(artifactId, scope, signal);
    const input = {
        artifactId, bodyVersion: 3, reference: after, name, signal, initialBytes: opened?.binaryBytes,
        readBytes: (id: string, blob: typeof after, requestSignal?: AbortSignal) =>
            readArtifactBinaryForAccount(scope, id, blob, requestSignal),
    };
    const marker = readArtifactWordReviewMarker(opened?.artifact.rawHeader?.officeWordReview, input);
    expect(marker).not.toBeNull();
    expect(readArtifactWordReviewMarker(opened?.artifact.rawHeader?.officeWordReview, { ...input, bodyVersion: 4 })).toBeNull();
    expect(readArtifactWordReviewMarker({ ...review, source: { ...review.source, artifactId: 'other-letter' } }, input)).toBeNull();
    expect(readArtifactWordReviewMarker({ ...review, after: { sha256: before.sha256 } }, input)).toBeNull();
    availability.replace({ scope, snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [], inventoryComplete: true } });
    const projection = availability.bind(scope).readAccountUiProjection();
    expect(projection).not.toBeNull();
    const selected = resolveArtifactFileViewer({ ...input, mime, scope, platform: 'web', formFactor: 'tablet',
        projection: projection!, officeWordReview: opened?.artifact.rawHeader?.officeWordReview,
        writableRevision: { bodyVersion: 3, headerVersion: 3 },
    });
    expect(selected?.placement).toMatchObject({ descriptorId: 'docx-app-file', renderer: { kind: 'hostedWeb', contributionId: 'office-kept-word' } });
    const current = selected?.bind(signal) ?? createArtifactOpenableContentBinding(input);
    await homes.addHome({ name: 'Other Home', serverUrl: 'https://other-word-editions.test',
        accountId: 'other-account', currentAccount: true });

    const mount = (selected = marker!) => resolveArtifactWordReviewBinding({ artifactId, name, scope, signal, marker: selected, writable: true }, current);
    expect(selected?.prepare).toBeDefined();
    const mounted = await selected!.prepare!(current, signal);
    const handlers = createPluginSurfaceOpenableContentHandlers({ binding: mounted.binding });
    const call = (method: 'readOpenableContent' | 'statOpenableContent', payload: object) => handlers[method]!(
        PluginUiHostApiRequestEnvelopeV1Schema.parse({ version: 1, requestId: method, method, payload, surface: {
            pluginId: 'happier.document-previews', contributionId: 'docx-app-file', surfaceId: 'viewer', placement: 'sessionPane',
            platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
        } }),
    );
    expect(mounted.launch.beforeRef).toMatchObject({ kind: 'artifact', handle: expect.stringMatching(/^artifact_/) });
    expect(mounted.launch.beforeRef).not.toEqual(current.ref);
    for (const [ref, version, reference, bytes] of [
        [mounted.launch.beforeRef, 2, before, beforeBytes],
        [current.ref, 3, after, afterBytes],
    ] as const) {
        const revision = `artifact:${version}:${reference.sha256}`;
        await expect(call('readOpenableContent', { ref, expectedRevision: revision, maxBytes: reference.sizeBytes }))
            .resolves.toEqual({ status: 'ready', revision, content: { kind: 'base64', base64: encodeBase64(bytes) } });
    }
    await expect(call('statOpenableContent', { ref: { kind: 'artifact', handle: 'other-artifact' } }))
        .resolves.toEqual({ status: 'unsupported' });
    await expect(mount({ ...marker!, beforeSha256: after.sha256 }))
        .resolves.toMatchObject({ launch: { beforeFailure: 'version_mismatch' } });

    homes.answer(serverId, earlierRoute, { status: 404 });
    const gone = await mount();
    expect(gone.launch).toMatchObject({ beforeFailure: 'earlier_version_gone' });
    expect(gone.launch).not.toHaveProperty('beforeRef');
    homes.answer(serverId, earlierRoute, { status: 503 });
    const unavailable = await mount();
    expect(unavailable.launch).toHaveProperty('beforeFailure');
    expect(unavailable.launch.beforeFailure).not.toBe('earlier_version_gone');
    expect(unavailable.launch).not.toHaveProperty('beforeRef');

    homes.answer(serverId, base, { status: 404, body: { error: 'Artifact not found' } });
    const withdrawn = await mount();
    expect(withdrawn.launch).toMatchObject({ beforeFailure: 'not_found' });
    expect(withdrawn.launch).not.toHaveProperty('beforeRef');
});
