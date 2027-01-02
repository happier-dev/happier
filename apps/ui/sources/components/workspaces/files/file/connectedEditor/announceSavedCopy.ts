import { router } from 'expo-router';
import type { OfficeEditorOpenInput } from '@happier-dev/plugins-office-editor';

import { executeWorkspaceUiAction } from '@/components/appShell/workspace/workspaceActionRuntime';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { resolveWorkspaceFileResource } from '@/utils/url/openResource';
import { artifactResourceRoute } from '@/utils/url/resourceRoute';

/** A Project's copy stands beside its file, or in the top folder where the file's own one can't be written. */
function destination(source: OfficeEditorOpenInput['source'], copy: SavedCopy, requester: ServerAccountScopeLifetime) {
    if (source.kind === 'artifact') {
        return copy.artifactId ? { href: artifactResourceRoute({ kind: 'artifact', artifactId: copy.artifactId }, requester.scope.serverId) } : null;
    }
    const { machineId, path, workspaceId } = source;
    const folder = copy.topFolder ? '' : path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
    const resource = { kind: 'workspace_file' as const, workspaceId, machineId, path: folder + copy.name };
    return resolveWorkspaceFileResource(resource, requester.scope) ? { resource } : null;
}

type SavedCopy = Readonly<{ name: string; topFolder?: true; artifactId?: string }>;

/** Says where a copy went. The page that asked for it may be closed by then, so the App says it. */
export function announceSavedCopy(source: OfficeEditorOpenInput['source'], copy: SavedCopy, requester: ServerAccountScopeLifetime): void {
    const input = destination(source, copy, requester);
    publishPresentationNotice({
        key: 'connected-editor-copy', severity: 'info',
        message: t('files.pane.page.connectedEditorCopySaved', { name: copy.name }), emphasis: copy.name,
        ...(input ? { action: { label: t('common.open'), run: () => {
            void executeWorkspaceUiAction({ actionId: 'workspace.tabs.open', input }, href => router.push(href), copy.name, requester);
        } } } : {}),
    });
}
