

export type DetailsFileTranslations = Readonly<{
    areaUnstaged: string;
    areaStaged: string;
    areaBoth: string;
    areaLabel: string;
    notShownUnstaged: (params: Readonly<{ count: number }>) => string;
    notShownStaged: (params: Readonly<{ count: number }>) => string;
    notShownPending: (params: Readonly<{ count: number }>) => string;
    notShownIncluded: (params: Readonly<{ count: number }>) => string;
    showAllAreas: string;
    preview: string;
    viewLabel: string;
    compare: string;
    stage: string;
    unstage: string;
    addToCommit: string;
    removeFromCommit: string;
    editing: string;
    editingUnsaved: string;
    statusModified: string;
    statusAdded: string;
    statusDeleted: string;
    statusRenamed: string;
    statusCopied: string;
    statusUntracked: string;
    statusConflicted: string;
    noChanges: string;
    lines: (params: Readonly<{ count: number }>) => string;
}>;


export const detailsFileTranslationsEnglish = { en: {
        areaUnstaged: 'Unstaged',
        areaStaged: 'Staged',
        areaBoth: 'Both',
        areaLabel: 'Changes',
        notShownUnstaged: ({ count }) => (count === 1 ? 'Unstaged changes in 1 file not shown' : `Unstaged changes in ${count} files not shown`),
        notShownStaged: ({ count }) => (count === 1 ? 'Staged changes in 1 file not shown' : `Staged changes in ${count} files not shown`),
        notShownPending: ({ count }) => (count === 1 ? 'Pending changes in 1 file not shown' : `Pending changes in ${count} files not shown`),
        notShownIncluded: ({ count }) => (count === 1 ? 'Included changes in 1 file not shown' : `Included changes in ${count} files not shown`),
        showAllAreas: 'Show all',
        preview: 'Preview',
        viewLabel: 'View',
        compare: 'Compare',
        stage: 'Stage',
        unstage: 'Unstage',
        addToCommit: 'Add to commit',
        removeFromCommit: 'Remove from commit',
        editing: 'Editing',
        editingUnsaved: 'Editing · unsaved changes',
        statusModified: 'Modified',
        statusAdded: 'Added',
        statusDeleted: 'Deleted',
        statusRenamed: 'Renamed',
        statusCopied: 'Copied',
        statusUntracked: 'New, not tracked yet',
        statusConflicted: 'Has conflicts',
        noChanges: 'No changes',
        lines: ({ count }) => (count === 1 ? '1 line' : `${count} lines`),
    } } satisfies Pick<Record<string, DetailsFileTranslations>, "en">;