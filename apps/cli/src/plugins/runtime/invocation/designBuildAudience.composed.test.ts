import { expect, it } from 'vitest';
import { formatQualifiedPluginActionId, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';

import { designBuildActions } from '../../../../../../packages/plugins/design/src/actions/designBuildActions';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { projectContributedActionFailure } from './actions/contributedActionFailure';
import { readDesignBuildMediaPreparation } from './designBuildAudience';
import { createUnavailablePluginServices } from './services/unavailable';

const picture = {
    mediaId: 'image', mediaKind: 'image', width: 1, height: 1, sizeBytes: 16,
    file: { sessionId: 'session', storage: 'session', path: 'image.png', sha256: 'a'.repeat(64), mimeType: 'image/png' },
};
const selection = {
    kind: 'repo', ref: { kind: 'repo', workspaceId: 'checkout', machineId: 'machine-b', path: '.happier/designs/pricing/work.json' },
    revision: { manifestHash: 'a'.repeat(64), files: {} }, frameRevisions: { page: 1 },
};
const view = { id: 'desktop', frameId: 'page', viewportId: 'desktop', modeId: 'light', built: picture,
    missing: { reference: 'The Browser only captured the implementation.' } };
const input = {
    designArtifactRef: { serverId: 'home', artifactId: 'design' }, sessionId: 'session',
    requestId: '1ab8c598-7d82-4c36-ab89-38a553a9053f', selection, views: [view],
};
const unavailableServices = createUnavailablePluginServices();
const context = {
    plugin: { id: DESIGN_PLUGIN_ID, version: '1.0.0' },
    contribution: { id: DESIGN_ACTION_IDS.builtSave,
        qualifiedId: formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.builtSave }) },
    surface: 'agent', invokedAtMs: 0,
    services: {
        ...unavailableServices,
        storage: {
            ...unavailableServices.storage,
            get account(): never { throw new Error('The handoff must finish without reading Account storage'); },
        },
    },
    signal: new AbortController().signal,
} satisfies PluginAccountActionContext;

it('leaves a schema-valid repository handoff to the Design Action without reading or preparing upload media', async () => {
    expect(readDesignBuildMediaPreparation(input, context)).toBeUndefined();
    const failure = await Promise.resolve()
        .then(() => designBuildActions[DESIGN_ACTION_IDS.builtSave].run(input, context))
        .then(() => { throw new Error('Expected the Build handoff'); }, readPluginActionError);
    expect(failure).toMatchObject({
        code: 'artifact_design_build_save_requires_person', data: { effectAttempted: false }, retryable: false,
    });
    if (!failure) throw new Error('Expected a typed Action refusal');
    const tool = formatHappierMcpToolFailure(projectContributedActionFailure({
        errorCode: failure.code, error: failure.message, data: failure.data, retryable: failure.retryable,
    }));
    expect(tool).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.any(String) }] });
    const text = tool.content[0];
    if (text?.type !== 'text') throw new Error('Expected an agent-readable refusal');
    expect(JSON.parse(text.text)).toMatchObject({ errorCode: failure.code, effectAttempted: false,
        error: 'A person must press Save in the Session. Do not retry this Action.' });
});

it('names the rejected Build field without including the submitted value or record keys', async () => {
    const invalidBuild = { code: 'artifact_design_build_input_invalid', data: { effectAttempted: false } };
    await expect(Promise.resolve().then(() => readDesignBuildMediaPreparation({
        ...input, views: [{ ...view, built: { ...picture, width: 'private-value' } }],
    }, context))).rejects.toMatchObject({ ...invalidBuild, message: 'views[0].built.width: Expected number' });
    await expect(Promise.resolve().then(() => readDesignBuildMediaPreparation({
        ...input, selection: { ...selection, frameRevisions: { 'private-key': 'private-value' } },
    }, context))).rejects.toMatchObject({ ...invalidBuild, message: 'selection.frameRevisions: Expected number' });
    await expect(Promise.resolve().then(() => readDesignBuildMediaPreparation({
        ...input, selection: { ...selection, ref: { ...selection.ref, path: 'private-value.json' } },
    }, context))).rejects.toMatchObject({ ...invalidBuild, message: 'selection.ref.path: Must be .happier/designs/<id>/work.json' });
    await expect(Promise.resolve().then(() => readDesignBuildMediaPreparation({
        ...input, selection: { ...selection, revision: { ...selection.revision, systemFiles: { '../private-key': null } } },
    }, context))).rejects.toMatchObject({ ...invalidBuild, message: 'selection.revision.systemFiles: Keys must be portable relative checkout paths' });
    await expect(Promise.resolve().then(() => readDesignBuildMediaPreparation({
        ...input, selection: { ...selection, revision: { ...selection.revision, assetFiles: { logo: 'frames/private-value' } } },
    }, context))).rejects.toMatchObject({ ...invalidBuild, message: 'selection.revision.assetFiles: Must be under assets/' });
});
