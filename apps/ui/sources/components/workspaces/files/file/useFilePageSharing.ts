import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactBrowserModel';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { artifactPublicationWorkspaceFromScope } from '@/sync/ops/actions/artifactWorkspaceSource';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { useOpenSaveFileAsArtifactDialog } from './SaveFileAsArtifactDialog';
import { useFilePageShareContext } from './useFilePageShareContext';
import { useWorkspaceFileShareActions, type WorkspaceFileShareActionsInput } from './useWorkspaceFileShareActions';
import type { OpenedWorkspaceFileEdition } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';

/** Built-in and plugin viewers use the same addressed share and publication composition. */
export function useFilePageSharing(input: Parameters<typeof useFilePageShareContext>[0] & Readonly<{
    machineReachable: boolean;
    unavailableReason: string;
    cachedContent?: WorkspaceFileShareActionsInput['cachedContent'];
    readOpenedEdition?: () => OpenedWorkspaceFileEdition | null;
    onOpenLatest?: () => void;
    sourceFacts: string;
}>) {
    const router = useRouter();
    const openSaveFileAsArtifactDialog = useOpenSaveFileAsArtifactDialog();
    const context = useFilePageShareContext(input);
    const publicationWorkspace = artifactPublicationWorkspaceFromScope(input.scope);
    const actions = useWorkspaceFileShareActions({
        workspaceScope: input.scope, path: input.filePath, actionScope: input.accountScope,
        linkInput: context.linkInput, composer: context.composer, homeDir: context.homeDir,
        machineReachable: input.machineReachable, unavailableReason: input.unavailableReason, cachedContent: input.cachedContent,
        readOpenedContent: input.readOpenedEdition ? () => {
            const opened = input.readOpenedEdition?.();
            if (!opened) return null;
            const fileName = input.filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? input.filePath;
            return { bytes: opened.bytes, mimeType: opened.mimeType, fileName };
        } : undefined,
        onSaveAsArtifact: input.accountScope && publicationWorkspace ? () => {
            const sourceScope = input.accountScope;
            if (!sourceScope || !areServerAccountScopesEqual(sourceScope, getActiveServerAccountScope())) return;
            const opened = input.readOpenedEdition?.();
            openSaveFileAsArtifactDialog({
                source: { scope: sourceScope, sourceSessionId: context.sourceSessionId,
                    sourceWorkspace: context.sourceSessionId && !input.fileRootPath ? null : publicationWorkspace,
                    sourceProject: context.sourceProject, filePath: input.filePath,
                    expectedSha256: opened?.sha256, mime: opened?.mimeType },
                sourceFacts: input.sourceFacts,
                onOpenLatest: input.onOpenLatest,
                onOpenArtifact: (artifactId: string) => {
                    if (areServerAccountScopesEqual(sourceScope, getActiveServerAccountScope())) router.push(artifactViewRoute(artifactId) as never);
                },
            });
        } : undefined,
    });
    return { ...actions, linkTarget: context.linkTarget };
}
