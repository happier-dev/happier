import { MARKDOWN_FILE_EXTENSIONS } from '@happier-dev/protocol/machines/fileLanguage';

import type { RepositoryDirectoryEntry } from '@/sync/domains/input/repositoryDirectoryEntries';

export function findProjectReadmeEntry<T extends Pick<RepositoryDirectoryEntry, 'name' | 'type'>>(entries: readonly T[]): T | undefined {
    return entries.find(entry => {
        if (entry.type !== 'file') return false;
        const [basename, extension, extra] = entry.name.toLowerCase().split('.');
        return basename === 'readme' && extra === undefined
            && (extension === undefined || extension === 'txt' || MARKDOWN_FILE_EXTENSIONS.includes(extension));
    });
}

/** Root directory entries supply the real filename, including its target-platform case. */
export function readProjectReadmePath(entries: readonly RepositoryDirectoryEntry[]): string | null {
    return findProjectReadmeEntry(entries)?.name ?? null;
}
