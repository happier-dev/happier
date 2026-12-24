import { expect, it, vi } from 'vitest';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import { ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderOptionsV1';
import { createPluginActionInputSelectionHostApiHandler } from './pluginActionInputSelectionHostApi';
import { PluginUiSelectActionInputResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import { chooseDesignArtifactFolder, type DesignArtifactFolderHost } from '../../../../../../packages/plugins/design/src/ui/designArtifactFolder';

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
        serverId, machineId: null, targetPluginId: 'test.design',
        accountLifetime: { scope: { serverId: 'home', accountId: 'person' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) },
    }, isCurrent: () => true, present });
    expect(await makeHandler('home')(request)).toEqual({ kind: 'artifactFolder', folderId: 'published' });
    const form = present.mock.lastCall?.[0].form;
    expect(form?.presentation.inputHints.fields).toEqual([
        expect.objectContaining({ path: 'folderId', optionsSourceId: ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 }),
    ]);
    // It picks a folder; whether something moves there is the caller's to say.
    expect(form?.presentation.title).toBe('Choose a folder');
    expect(await makeHandler('other-home')(request)).toMatchObject({ code: 'unavailable' });
    expect(present).toHaveBeenCalledOnce();
});

it.each(['done', 'no-folder', 'cancel'] as const)('reopens the Design folder choice through the real host form: %s', async outcome => {
    const initialFolders: unknown[] = [];
    let opening = 0;
    const present = vi.fn<NonNullable<Parameters<typeof createPluginActionInputSelectionHostApiHandler>[0]['present']>>(({ form }) => {
        initialFolders.push(form.getInput().folderId);
        if (opening++ === 0) {
            form.replaceInput({ folderId: 'published' });
            void form.submit();
        } else if (outcome === 'cancel') form.cancel();
        else {
            if (outcome === 'no-folder') form.replaceInput({ folderId: null });
            void form.submit();
        }
    });
    const handler = createPluginActionInputSelectionHostApiHandler({ host: {
        serverId: 'home', machineId: null, targetPluginId: 'test.design',
        accountLifetime: { scope: { serverId: 'home', accountId: 'person' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) },
    }, isCurrent: () => true, present });
    const host: DesignArtifactFolderHost = {
        selectActionInput: async payload =>
            PluginUiSelectActionInputResultV1Schema.parse(await handler({ ...request, payload })),
        executeAction: vi.fn(),
    };
    const signal = new AbortController().signal;
    let folderId = await chooseDesignArtifactFolder(host, signal);
    expect(folderId).toBe('published');
    const next = await chooseDesignArtifactFolder(host, signal, folderId);
    if (next !== undefined) folderId = next;
    expect(initialFolders[1]).toBe('published');
    expect(folderId).toBe(outcome === 'no-folder' ? null : 'published');
});
