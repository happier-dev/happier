import { Modal } from '@/modal';
import { t } from '@/text';
import { isSafeWorkspaceRelativePath } from '@/utils/path/isSafeWorkspaceRelativePath';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';

export function isSafeRepositoryTreePromptPath(path: string, absoluteRoot?: string): boolean {
    if (isSafeWorkspaceRelativePath(path)) return true;
    const relative = absoluteRoot ? resolvePathRelativeToRoot({ path, root: absoluteRoot, preservePathSpelling: true }) : null;
    return relative !== null && isSafeWorkspaceRelativePath(relative);
}

export async function renamePathPrompt(params: Readonly<{
    currentPath: string;
    absoluteRoot?: string;
}>): Promise<string | null> {
    const currentPath = String(params.currentPath ?? '');
    if (!currentPath) return null;

    const raw = await Modal.prompt(
        t('files.repositoryTree.rename.title'),
        t('files.repositoryTree.rename.body'),
        {
            placeholder: currentPath,
            defaultValue: currentPath,
        }
    );
    if (typeof raw !== 'string') return null;
    if (raw === currentPath) return null;
    const nextPath = raw.trim().replace(/\/+$/g, '');
    if (!nextPath) return null;
    if (nextPath === currentPath) return null;
    if (!isSafeRepositoryTreePromptPath(nextPath, params.absoluteRoot)) {
        Modal.alert(t('common.error'), t('files.repositoryTree.rename.invalidPath'));
        return null;
    }

    return nextPath;
}
