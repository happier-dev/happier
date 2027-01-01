import { expect, it } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActionExecutionOptions, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';

import { designActions } from './designActions.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';

function home(header: Record<string, unknown>, packed = false, updateError?: PluginError) {
    let revision = { headerVersion: 1, bodyVersion: 1 };
    let provenance: Record<string, unknown> | undefined;
    const asset = packed ? createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71)) : null;
    const snapshot = JSON.stringify({ v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [],
        assets: asset ? [asset.assetId] : [] });
    const pack = asset ? encodeDesignPackageV1({ snapshot, assets: [asset] }) : undefined;
    const body = pack ? { blobId: '4bf041e4-0b2f-4c8f-a821-869172e606fd', mime: DESIGN_PACKAGE_MIME_V1,
        sizeBytes: pack.length, sha256: computeSha256HexDigest(pack) } : snapshot;
    let bytesOpened = 0;
    const context = {
        signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'person' },
        // The host Action service is this plugin's boundary: it receives the same Artifact DTOs the host validates.
        services: { actions: { async execute(action: string, value: unknown, options?: ActionExecutionOptions) {
            if (action === 'artifact.get') {
                if (pack && options?.artifactBinaryTransfer?.opened) {
                    bytesOpened += 1;
                    options.artifactBinaryTransfer.opened('work', pack);
                }
                return { artifact: { artifactId: 'work', header, provenance, revision, access: 'owner', body } };
            }
            if (action === 'artifact.update') {
                if (updateError) throw updateError;
                const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
                header = update.header as Record<string, unknown>;
                if ('filing' in update && update.filing !== undefined) provenance = update.filing ?? undefined;
                revision = { headerVersion: revision.headerVersion + 1,
                    bodyVersion: revision.bodyVersion + ('body' in update || 'uploadPath' in update || 'uploadHandle' in update ? 1 : 0) };
                return { artifactId: 'work', revision };
            }
            throw new Error(`Unexpected Action: ${action}`);
        } } },
    } as unknown as PluginAccountActionContext;
    const update = (input: Record<string, unknown>) => designActions[DESIGN_ACTION_IDS.update].run({
        ref: { serverId: 'home', artifactId: 'work' }, expectedRevision: revision, ...input,
    } as never, context);
    return { update, header: () => header, provenance: () => provenance, revision: () => revision, bytesOpened: () => bytesOpened };
}

it('renames a Work and links it to a Project, then unlinks it, keeping its header free of the Project', async () => {
    const work = home({ kind: 'design_work.v1', title: 'Untitled design' });
    await work.update({ title: 'Campaign' });
    expect(work.header()).toEqual({ kind: 'design_work.v1', title: 'Campaign' });
    await work.update({ projectKey: 'web', projectSourceId: 'web-source' });
    expect(work.provenance()).toEqual({ projectKey: 'web', projectSourceId: 'web-source' });
    await work.update({ projectKey: 'docs' });
    expect(work.provenance()).toEqual({ projectKey: 'docs' });
    await work.update({ projectKey: null });
    expect(work.provenance()).toBeUndefined();
    expect(work.header()).toEqual({ kind: 'design_work.v1', title: 'Campaign' });
});

it.each([false, true])('links and unlinks while keeping the exact body revision (packed Work: %s)', async packed => {
    const work = home({ kind: 'design_work.v1', title: 'Untitled design' }, packed);
    await work.update({ projectKey: 'web', projectSourceId: 'web-source' });
    expect(work.provenance()).toEqual({ projectKey: 'web', projectSourceId: 'web-source' });
    expect(work.revision()).toEqual({ headerVersion: 2, bodyVersion: 1 });
    await work.update({ projectKey: null });
    expect(work.provenance()).toBeUndefined();
    expect(work.header()).toEqual({ kind: 'design_work.v1', title: 'Untitled design' });
    expect(work.revision()).toEqual({ headerVersion: 3, bodyVersion: 1 });
    expect(work.bytesOpened()).toBe(0);
});

it.each([false, true])('saves, replaces and removes the album question without changing the Work body (packed: %s)', async packed => {
    const header = { kind: 'design_work.v1', title: 'Untitled design' };
    const work = home(header, packed);
    await work.update({ reviewQuestion: 'Which photo would you take again?' });
    expect(work.header()).toEqual({ ...header, reviewQuestion: 'Which photo would you take again?' });
    await work.update({ reviewQuestion: 'Which photo should go first?' });
    expect(work.header()).toEqual({ ...header, reviewQuestion: 'Which photo should go first?' });
    await work.update({ reviewQuestion: '' });
    expect(work.header()).toEqual(header);
    expect(work.revision()).toEqual({ headerVersion: 4, bodyVersion: 1 });
    expect(work.bytesOpened()).toBe(0);
});

it('preserves a rejection from the Artifact Action when linking a Design to a Project', async () => {
    const rejection = new PluginError('access_denied', 'This Artifact cannot be updated.');
    const header = { kind: 'design_work.v1', title: 'Untitled design' };
    const work = home(header, false, rejection);

    await expect(work.update({ projectKey: 'web' })).rejects.toBe(rejection);
    expect(work.header()).toEqual(header);
    expect(work.revision()).toEqual({ headerVersion: 1, bodyVersion: 1 });
});
