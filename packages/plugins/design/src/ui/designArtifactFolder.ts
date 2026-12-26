import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { errorMessage } from './designMessages.js';
import { say } from './designText.js';
import { designFolderTree } from './native/designHomeFolders.js';

export type DesignArtifactFolderHost = Pick<PluginUiHostApi, 'selectActionInput' | 'executeAction'>;

/** A cancelled choice leaves the unsaved System in its preview. */
export async function chooseDesignArtifactFolder(host: DesignArtifactFolderHost | undefined, signal: AbortSignal, folderId?: string | null) {
    if (!host?.selectActionInput) return null;
    const selection = await host.selectActionInput({ hostAction: { action: 'artifact.folder.set', projection: 'artifactFolder' },
        ...(folderId === undefined ? {} : { folderId }) }, { signal });
    if (selection.kind === 'cancelled') return undefined;
    if (selection.kind !== 'artifactFolder') throw new Error(say('plugins.design.ui.theFolderPickerCouldNot', 'The folder picker could not open.'));
    return selection.folderId;
}

/** The name of a folder just chosen (it may have been created in the picker); undefined when the list can't be read. */
export async function designArtifactFolderName(host: DesignArtifactFolderHost, folderId: string, signal: AbortSignal, includePath = false): Promise<string | undefined> {
    const listed = await host.executeAction('artifact.folders.list', {}, { signal }).catch(() => undefined);
    if (!listed || listed.status === 'unavailable') return;
    if (!includePath) return listed.items.find(folder => folder.id === folderId)?.name;
    const path = designFolderTree(listed.items, [], new Map()).path(folderId);
    return path.length ? path.map(folder => folder.name).join(' / ') : undefined;
}

/** Keep the successful save visible if the separate personal folder write refuses. */
export async function fileDesignArtifact(host: DesignArtifactFolderHost | undefined, folderId: string | null,
    artifactId: string, signal: AbortSignal): Promise<string | undefined> {
    if (!host || folderId === null) return;
    const options = { signal };
    const fallback = say('plugins.design.ui.itWasSavedButNot', 'It was saved, but not moved to the selected folder.');
    try {
        const folders = await host.executeAction('artifact.folders.list', {}, options);
        if (folders.status === 'unavailable') return `${fallback} ${folders.reason}`;
        const placed = await host.executeAction('artifact.folder.set', { artifactId, folderId, expectedRevision: folders.revision }, options);
        if (isPluginActionApprovalRequestCreated(placed)) return say('plugins.design.ui.itWasSavedApproveThe', 'It was saved. Approve the request to move it to the selected folder.');
        if (placed.status === 'conflict') return say('plugins.design.ui.itWasSavedButThe', 'It was saved, but the folders changed before it could be moved.');
        if (placed.status === 'unavailable') return `${fallback} ${placed.reason}`;
    } catch (error) {
        return errorMessage(error, fallback);
    }
}
