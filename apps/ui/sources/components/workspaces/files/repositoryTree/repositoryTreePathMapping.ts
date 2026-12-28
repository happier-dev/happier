import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';

const identityPath = (path: string) => path;

export type RepositoryTreePathMapping = Readonly<{
    toWorkspacePath: (repositoryPath: string) => string | null;
    toRepositoryPath: (workspacePath: string) => string | null;
    toWorkspaceActionPath: (repositoryPath: string) => string | null;
    toRepositoryAbsolutePath: (repositoryPath: string) => string;
}>;

/** Directory listings and filesystem actions are workspace-relative. SCM status is repository-relative. */
export function createRepositoryTreePathMapping(workspaceRoot: string, repositoryRoot: string | null): RepositoryTreePathMapping {
    const toRepositoryAbsolutePath = (path: string) => resolveMachineAbsolutePath({
        rootPath: repositoryRoot ?? workspaceRoot, requestPath: path, pathKind: 'workspace_entry',
    });
    const workspaceInRepository = repositoryRoot && resolvePathRelativeToRoot({ path: workspaceRoot, root: repositoryRoot });
    if (!repositoryRoot || workspaceInRepository === '.') {
        return { toWorkspacePath: identityPath, toRepositoryPath: identityPath, toWorkspaceActionPath: identityPath, toRepositoryAbsolutePath };
    }

    const relativeTo = (path: string, from: string, to: string) => {
        const absolute = resolveMachineAbsolutePath({ rootPath: from, requestPath: path, pathKind: 'workspace_entry' });
        const relative = resolvePathRelativeToRoot({ path: absolute, root: to, preservePathSpelling: true });
        return relative === '.' ? '' : relative;
    };

    const repositoryInWorkspace = resolvePathRelativeToRoot({ path: repositoryRoot, root: workspaceRoot });
    const toWorkspacePath = (path: string) => relativeTo(path, repositoryRoot, workspaceRoot);
    // Git may report a real path while the Session retains a symlink. Let the Machine
    // resolve and authorize the absolute address under the original Session root.
    return {
        toWorkspacePath,
        toRepositoryPath: path => relativeTo(path, workspaceRoot, repositoryRoot),
        toWorkspaceActionPath: workspaceInRepository === null && repositoryInWorkspace === null
            ? toRepositoryAbsolutePath : toWorkspacePath,
        toRepositoryAbsolutePath,
    };
}
