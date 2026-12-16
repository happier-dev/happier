import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { errorMessage } from './designMessages.js';

export type DesignArtifactFolderHost = Pick<PluginUiHostApi, 'selectActionInput' | 'executeAction'>;

/** A cancelled choice leaves the unsaved System in its preview. */
export async function chooseDesignArtifactFolder(host: DesignArtifactFolderHost | undefined, signal: AbortSignal, folderId?: string | null) {
    if (!host?.selectActionInput) return null;
    const selection = await host.selectActionInput({ hostAction: { action: 'artifact.folder.set', projection: 'artifactFolder' },
        ...(folderId === undefined ? {} : { folderId }) }, { signal });
    if (selection.kind === 'cancelled') return undefined;
    if (selection.kind !== 'artifactFolder') throw new Error('The folder picker could not open.');
    return selection.folderId;
}

/** Keep the successful System save visible if the separate personal folder write refuses. */
export async function fileDesignArtifact(host: DesignArtifactFolderHost | undefined, folderId: string | null,
    artifactId: string, signal: AbortSignal): Promise<string | undefined> {
    if (!host || folderId === null) return;
    const options = { signal };
    const fallback = 'The saved design system could not be moved to the selected folder.';
    try {
        const folders = await host.executeAction('artifact.folders.list', {}, options);
        if (folders.status === 'unavailable') return `${fallback} ${folders.reason}`;
        const placed = await host.executeAction('artifact.folder.set', { artifactId, folderId, expectedRevision: folders.revision }, options);
        if (isPluginActionApprovalRequestCreated(placed)) return 'Approve the request to move the saved design system.';
        if (placed.status === 'conflict') return 'The folders changed before the design system could be moved.';
        if (placed.status === 'unavailable') return `${fallback} ${placed.reason}`;
    } catch (error) {
        return errorMessage(error, fallback);
    }
}
