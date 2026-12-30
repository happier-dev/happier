type SortableDirectoryEntry = Readonly<{
    name: string;
    type: 'file' | 'directory' | 'other';
}>;

function normalizeName(name: string): string {
    return name.normalize('NFKC');
}

export function sortDirectoryEntries<TEntry extends SortableDirectoryEntry>(entries: readonly TEntry[]): TEntry[] {
    const copy = entries.slice();
    copy.sort((a, b) => {
        const foldersFirst = Number(b.type === 'directory') - Number(a.type === 'directory');
        if (foldersFirst) return foldersFirst;
        return normalizeName(a.name).localeCompare(normalizeName(b.name), undefined, { sensitivity: 'base' });
    });
    return copy;
}
