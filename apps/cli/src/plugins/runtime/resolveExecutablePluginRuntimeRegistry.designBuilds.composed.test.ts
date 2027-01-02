import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-design/manifest';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import fastify from 'fastify';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod/mini';

import { executeAccountPluginAction } from '@/session/actions/executeAccountPluginAction';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { storedDocumentHeaderRow } from '@/testkit/http/artifactHome';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { designBuiltActions } from '../../../../../packages/plugins/design/src/ui/built/designBuiltSource';
import { createRetainedAccountExecutionRuntime } from './accountExecutionRuntime';
import { registerAuthoredAccountActionRelease } from './accountPluginActions.testkit';

it('opens a saved Build and both of its pictures through action.invoke, each picture from that Build\'s own list', { timeout: 120_000 }, async () => {
    const serverId = 'srv_design_build_home';
    const origin = 'https://design-build.test';
    const accountId = 'reader';
    const design = { kind: 'artifact' as const, artifactId: 'saved-design', serverId };
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: null, credentialProvenance: 'stored_session' } as const;
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-design-build-read-'));
    const app = fastify();
    onTestFinished(async () => {
        await app.close();
        await rm(happyHomeDir, { recursive: true, force: true });
    });
    const features = registerAccountHomeHttp(app, { accountId, serverId });
    app.get('/v1/features', () => features);
    app.get('/v1/features/authenticated', () => features);
    const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/design');
    const { artifacts } = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
        manifest: PLUGIN_MANIFEST, projectRoot, entryPath: join(projectRoot, 'src/manifest.ts'), manifestExport: null,
    } });
    const { row } = await storedDocumentHeaderRow({ id: design.artifactId, ownerAccountId: accountId, mode: 'plain', credentials });
    artifacts.seed(row.id, row.header, encodePlainArtifactStoredContent(null), row.dataEncryptionKey);
    const artifactPath = `/v1/artifacts/${design.artifactId}`;
    const buildPath = `${artifactPath}/design-builds/1`;
    const blobs = new Map<string, string>();
    const picture = (text: string) => {
        const bytes = Buffer.from(text);
        const blobId = randomUUID();
        blobs.set(`${artifactPath}/blobs/${blobId}`, bytes.toString('base64'));
        return { blobId, mime: 'image/png', sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'), width: 1, height: 1 };
    };
    const view = { id: 'mobile', frameId: 'frame', viewportId: 'mobile', modeId: 'light',
        reference: picture('Reference PNG bytes'), built: picture('Built PNG bytes') };
    const manifest = { v: 1, design, author: { kind: 'person', accountId },
        selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, views: [view] };
    const reads: string[] = [];
    app.get(buildPath, () => {
        reads.push(buildPath);
        return { number: 1, createdAt: 1, bytes: 42, manifest: { t: 'plain', v: manifest } };
    });
    app.get<{ Params: { blobId: string } }>(`${artifactPath}/blobs/:blobId`, (request, reply) => {
        reads.push(request.url);
        const data = blobs.get(request.url);
        if (data === undefined) return reply.code(404).send({ error: 'not_found' });
        return { blobId: request.params.blobId, content: { t: 'plain', v: data } };
    });
    await app.ready();
    onTestFinished(installAxiosFastifyAdapter({ app, origin }));
    const host = { credentials, happyHomeDir, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin };
    const accountRuntime = createRetainedAccountExecutionRuntime(() => ({
        happyHomeDir, accountExecution: { credentials, serverUrl: origin, serverId, serverIdentityId: serverId, isCurrent: () => true },
    }));
    onTestFinished(() => accountRuntime.dispose());
    const deps = createUnavailableActionTransportDeps();
    const actions = designBuiltActions(async (localId, input, { signal }) => {
        const attempt = await executeAccountPluginAction({ host, deps, accountRuntime, actionId: 'action.invoke',
            input: { action: { pluginId: DESIGN_PLUGIN_ID, localId }, input }, context: { surface: 'ui', signal } });
        if (!attempt.matched || !attempt.result.ok) throw new Error(JSON.stringify(attempt));
        return attempt.result.result;
    }, design, { mayAnswer: false, mayDelete: false });

    const { signal } = new AbortController();
    const opened = await actions.read(1, signal);
    const [openedView] = opened.views;
    expect(openedView?.id).toBe(view.id);
    const reference = z.object(ArtifactBlobReferenceV1Schema.shape);
    for (const kind of ['reference', 'built'] as const) {
        const address = reference.parse(openedView![kind]);
        await expect(actions.picture(1, view.id, kind, signal, address)).resolves.toEqual({
            data: blobs.get(`${artifactPath}/blobs/${address.blobId}`), mime: 'image/png',
        });
    }
    expect(reads).toEqual([buildPath, ...[...blobs.keys()].flatMap(blob => [buildPath, blob])]);
});
