import { expect, it, vi } from 'vitest';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import { ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderOptionsV1';
import { createPluginActionInputSelectionHostApiHandler } from './pluginActionInputSelectionHostApi';

const request: PluginUiHostApiRequestEnvelopeV1 = { version: 1, requestId: 'artifact-folder', surface: {
    pluginId: 'test.design', contributionId: 'page', surfaceId: 'page', placement: 'appSurface',
    platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
}, method: 'selectActionInput', payload: {
    hostAction: { action: 'artifact.folder.set', projection: 'artifactFolder' },
} };

it('returns a choice from the Artifact folder form only for the mounted Account', async () => {
    const present = vi.fn<NonNullable<Parameters<typeof createPluginActionInputSelectionHostApiHandler>[0]['present']>>(
        ({ form }) => { form.replaceInput({ folderId: 'published' }); void form.submit(); });
    const makeHandler = (serverId: string) => createPluginActionInputSelectionHostApiHandler({ host: {
        serverId, targetPluginId: 'test.design',
        accountLifetime: { scope: { serverId: 'home', accountId: 'person' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) },
    }, isCurrent: () => true, present });
    expect(await makeHandler('home')(request)).toEqual({ kind: 'artifactFolder', folderId: 'published' });
    const form = present.mock.lastCall?.[0].form;
    expect(form?.presentation.inputHints.fields).toEqual([
        expect.objectContaining({ path: 'folderId', optionsSourceId: ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 }),
    ]);
    expect(await makeHandler('other-home')(request)).toMatchObject({ code: 'unavailable' });
    expect(present).toHaveBeenCalledOnce();
});
