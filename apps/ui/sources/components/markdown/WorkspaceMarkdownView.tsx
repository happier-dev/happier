import * as React from 'react';
import type { WorkspaceFileTarget } from '@happier-dev/protocol/actions/workspaceActionFamily';

import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveWorkspaceMarkdownLink } from '@/utils/workspaceFileReferences/resolveWorkspaceFileReference';
import { MarkdownView } from './MarkdownView';
import { useWorkspaceMarkdownImages } from './useWorkspaceMarkdownImages';

type WorkspaceMarkdownViewProps = Omit<
    React.ComponentProps<typeof MarkdownView>,
    'images' | 'imageScope' | 'onLinkPress' | 'workspaceFileLinks'
> & Readonly<{
    scope?: WorkspaceScopeBase | null;
    filePath: string;
    fileLinkTarget?: WorkspaceFileTarget | null;
}>;

/** File and README previews share a document-relative binding for images and links. */
export function WorkspaceMarkdownView({ scope, filePath, fileLinkTarget, ...props }: WorkspaceMarkdownViewProps) {
    const images = useWorkspaceMarkdownImages({ scope, filePath });
    const { open, canOpen } = useWorkspaceFileOpener();
    const rootPath = scope?.rootPath;
    const onLinkPress = React.useCallback((destination: string): boolean => {
        if (!canOpen || !rootPath || !fileLinkTarget) return false;
        const link = resolveWorkspaceMarkdownLink({ destination, sourceFilePath: filePath, workspacePath: rootPath });
        if (link.kind !== 'file' && link.kind !== 'markdown') return false;
        fireAndForget(open({ ...fileLinkTarget, path: link.path }, {
            rootPath,
            view: 'view',
            ...(link.line === undefined ? {} : {
                anchor: { kind: 'fileLine', startLine: link.line },
                anchorSource: 'file',
            }),
        }), { tag: 'WorkspaceMarkdownView.openFile' });
        return true;
    }, [canOpen, fileLinkTarget, filePath, open, rootPath]);
    const workspaceFileLinks = canOpen && Boolean(rootPath && fileLinkTarget);
    return <MarkdownView {...props} {...images} workspaceFileLinks={workspaceFileLinks} onLinkPress={onLinkPress} />;
}
