import { expect, it } from 'vitest';
import type { ActionsService, ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { manifest, activate, activateAccount } from '../manifest.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';

const accountScope = { serverId: 'home', accountId: 'requester' };
const ref = { serverId: accountScope.serverId, artifactId: 'draft' };
const expectedRevision = { headerVersion: 2, bodyVersion: 4 };
const previewRevision = { headerVersion: 1, bodyVersion: 1 };
const sourceHeader = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Checkout', projectKey: 'private-project', projectSourceId: 'private-source' };
const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));

async function setup({ packaged = false, denied = false, access = 'owner' } = {}) {
    const snapshot = JSON.stringify(DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [],
        assets: packaged ? [image.assetId] : [],
    }), null, 2);
    const bytes = packaged ? encodeDesignPackageV1({ snapshot, assets: [image] }) : undefined;
    const created = new Map<string, { header: Record<string, unknown>; body: string | Uint8Array }>();
    // Artifact persistence and binary transfer are the system boundary. The manifest and account Action are real.
    const actions = {
        async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
            if (id === 'artifact.get') {
                const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
                if (artifactId !== ref.artifactId || denied) throw new PluginError({ code: 'artifact_not_found' });
                if (bytes) options?.artifactBinaryTransfer?.opened?.(artifactId, bytes);
                return { artifact: { artifactId, access, header: sourceHeader, revision: expectedRevision,
                    body: bytes ? { mime: DESIGN_PACKAGE_MIME_V1 } : snapshot } };
            }
            if (id === 'artifact.create') {
                const input = ArtifactActionInputSchemasV1[id].parse(value);
                const artifactId = input.artifactId ?? 'preview';
                const transfer = 'uploadHandle' in input
                    ? options?.artifactBinaryTransfer?.consume?.({ artifactId, uploadHandle: input.uploadHandle })
                    : undefined;
                const body = 'body' in input ? input.body : transfer?.bytes;
                if (body === undefined || (transfer && transfer.mime !== DESIGN_PACKAGE_MIME_V1)) throw new Error('Artifact content unavailable');
                created.set(artifactId, { header: input.header, body });
                return { artifactId, revision: previewRevision };
            }
            throw new Error(`Unexpected Artifact Action ${id}`);
        },
    } as ActionsService;
    const kit = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services: { actions } });
    return { kit, created, body: bytes ?? snapshot };
}

it.each([false, true])('publishes the selected Work as a distinct Preview with packaged media %s', async packaged => {
    const { kit, created, body } = await setup({ packaged });
    try {
        const result = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, { accountScope, surface: 'ui' });
        expect(result).toEqual({ ref: { serverId: ref.serverId, artifactId: expect.any(String) }, revision: previewRevision });
        const [[previewId, opened]] = [...created.entries()];
        expect(previewId).not.toBe(ref.artifactId);
        expect(result).toMatchObject({ ref: { artifactId: previewId } });
        expect(opened).toEqual({ header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: sourceHeader.title }, body });
    } finally { await kit.dispose(); }
});

it.each([{ headerVersion: 1, bodyVersion: 4 }, { headerVersion: 2, bodyVersion: 3 }])(
    'refuses a stale Work revision before creating a Preview', async stale => {
        const { kit, created } = await setup();
        try {
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision: stale }, { accountScope, surface: 'ui' }))
                .rejects.toMatchObject({ code: 'version_mismatch' });
            expect(created.size).toBe(0);
        } finally { await kit.dispose(); }
    },
);

it('preserves the Artifact authority refusal for a requester without access to the Work', async () => {
    const { kit, created } = await setup({ denied: true });
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, { accountScope, surface: 'ui' }))
            .rejects.toMatchObject({ code: 'artifact_not_found' });
        expect(created.size).toBe(0);
    } finally { await kit.dispose(); }
});

it('refuses to publish a public-ready copy using a Team grant', async () => {
    const { kit, created } = await setup({ access: 'admin' });
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, { accountScope, surface: 'ui' }))
            .rejects.toMatchObject({ code: 'forbidden' });
        expect(created.size).toBe(0);
    } finally { await kit.dispose(); }
});
