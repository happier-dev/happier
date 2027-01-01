import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactBrowserModel';
import { shareArtifactFrom } from '@/components/artifacts/useArtifactOperations';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { artifactPublicationWorkspaceFromScope } from '@/sync/ops/actions/artifactWorkspaceSource';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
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
    watchOpenedEdition?: (listener: () => void) => () => void;
    onOpenLatest?: () => void;
    sourceFacts: string;
}>) {
    const router = useRouter();
    const openSaveFileAsArtifactDialog = useOpenSaveFileAsArtifactDialog();
    const context = useFilePageShareContext(input);
    const publicationWorkspace = artifactPublicationWorkspaceFromScope(input.scope);
    /** `held`: the copy is made of the bytes on screen, never read again from the computer. */
    const copySource = (sourceScope: ServerAccountScope, opened: OpenedWorkspaceFileEdition | null | undefined, held: boolean) => ({ scope: sourceScope, sourceSessionId: context.sourceSessionId,
        sourceWorkspace: context.sourceSessionId && !input.fileRootPath ? null : publicationWorkspace,
        sourceProject: context.sourceProject, filePath: input.filePath,
        expectedSha256: opened?.sha256, mime: opened?.mimeType,
        ...(input.readOpenedEdition && input.watchOpenedEdition
            ? { deckEdition: { read: input.readOpenedEdition, watch: input.watchOpenedEdition } } : {}),
        ...(held && opened ? { openedEdition: opened } : {}) });
    const keepCopy = input.accountScope && publicationWorkspace ? (share: boolean) => {
        const sourceScope = input.accountScope;
        if (!sourceScope || !areServerAccountScopesEqual(sourceScope, getActiveServerAccountScope())) return;
        const opened = input.readOpenedEdition?.();
        if (share && !input.machineReachable && !opened) return;
        openSaveFileAsArtifactDialog({
            source: copySource(sourceScope, opened, share && !input.machineReachable),
            sourceFacts: input.sourceFacts,
            onOpenLatest: input.onOpenLatest,
            share,
            onOpenArtifact: async (artifactId: string) => {
                if (!areServerAccountScopesEqual(sourceScope, getActiveServerAccountScope())) return;
                if (share && await shareKeptCopy(sourceScope, artifactId)) return;
                router.push(artifactViewRoute(artifactId) as never);
            },
        });
    } : undefined;
    /** The version on screen, to be changed on another computer. */
    const readCopyToChange = () => {
        const opened = input.readOpenedEdition?.();
        return input.accountScope && publicationWorkspace && opened && areServerAccountScopesEqual(input.accountScope, getActiveServerAccountScope())
            ? copySource(input.accountScope, opened, true) : null;
    };
    const actions = useWorkspaceFileShareActions({
        workspaceScope: input.scope, path: input.filePath, actionScope: input.accountScope,
        linkInput: context.linkInput, composer: context.composer, homeDir: context.homeDir,
        machineReachable: input.machineReachable, unavailableReason: input.unavailableReason, cachedContent: input.cachedContent,
        readOpenedContent: input.readOpenedEdition ? () => {
            const opened = input.readOpenedEdition?.();
            if (!opened) return null;
            const fileName = input.filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? input.filePath;
            return { bytes: opened.bytes, mimeType: opened.mimeType, fileName,
                ...(opened.previousPictureMayRemain ? { previousPictureMayRemain: opened.previousPictureMayRemain } : {}) };
        } : undefined,
        onSaveAsArtifact: keepCopy ? () => keepCopy(false) : undefined,
    });
    return { ...actions, share: input.readOpenedEdition && keepCopy ? () => keepCopy(true) : undefined, readCopyToChange, linkTarget: context.linkTarget };
}

/** False when the kept copy can't be read for the share window: its own page, with its Share, opens instead. */
async function shareKeptCopy(scope: ServerAccountScope, artifactId: string): Promise<boolean> {
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope).catch(() => null);
    if (!account) return false;
    try {
        const artifact = await account.readArtifact(artifactId, { prepareRecipientKeys: false });
        if (!artifact) return false;
        shareArtifactFrom(scope, artifact);
        return true;
    } catch {
        return false;
    } finally { account.dispose(); }
}
