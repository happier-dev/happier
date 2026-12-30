import { formatHunk, parseUnifiedDiffHunks, type Hunk } from '@happier-dev/protocol/diff/hunks';

type HunkLine = Hunk['lines'][number];

type PatchSelectionMode = 'stage' | 'unstage';

type SelectedDiffLineKey = `${'additions' | 'deletions'}:${number}`;

export function buildSelectedDiffLineKey(side: 'additions' | 'deletions', lineNumber: number): SelectedDiffLineKey | null {
    if (!Number.isFinite(lineNumber) || lineNumber <= 0) return null;
    return `${side}:${Math.floor(lineNumber)}` as SelectedDiffLineKey;
}

function* selectionLines(hunk: Hunk) {
    let oldRef = hunk.oldStart;
    let newRef = hunk.newStart;
    for (const line of hunk.lines) {
        const key = line.kind === 'add' ? buildSelectedDiffLineKey('additions', newRef)
            : line.kind === 'remove' ? buildSelectedDiffLineKey('deletions', oldRef) : null;
        yield { line, key, oldRef, newRef };
        if (line.kind !== 'add') oldRef += 1;
        if (line.kind !== 'remove') newRef += 1;
    }
}

export function extractSelectedDiffLineKeysFromPatch(unifiedDiff: string): Set<string> {
    const selectedLineKeys = new Set<string>();
    for (const hunk of parseUnifiedDiffHunks(unifiedDiff)) {
        for (const { key } of selectionLines(hunk)) {
            if (key) selectedLineKeys.add(key);
        }
    }
    return selectedLineKeys;
}

function projectHunk(hunk: Hunk, selectedLineKeys: Set<string>, mode: PatchSelectionMode): Hunk | null {
    const lines: HunkLine[] = [];
    let oldStart = hunk.oldStart;
    let newStart = hunk.newStart;
    let oldLines = 0;
    let newLines = 0;
    let firstChange = -1;
    let lastChange = -1;

    for (const { line, key, oldRef, newRef } of selectionLines(hunk)) {
        const selected = key !== null && selectedLineKeys.has(key);
        if (!selected && line.kind === (mode === 'stage' ? 'add' : 'remove')) continue;

        if (lines.length === 0) {
            oldStart = oldRef;
            newStart = newRef;
        }
        // Keep the source side intact, including the line's EOF marker, when it becomes context.
        const kind = selected ? line.kind : 'context';
        if (selected) {
            if (firstChange < 0) firstChange = lines.length;
            lastChange = lines.length;
        }
        lines.push({ ...line, kind });
        if (kind !== 'add') oldLines += 1;
        if (kind !== 'remove') newLines += 1;
    }

    return firstChange < 0 ? null : {
        ...hunk, lines, firstChange, lastChange, oldLines, newLines,
        oldStart: oldLines > 0 ? Math.max(1, oldStart) : oldStart,
        newStart: newLines > 0 ? Math.max(1, newStart) : newStart,
    };
}

export function buildPatchFromSelectedDiffLines(
    unifiedDiff: string,
    selectedLineKeys: Set<string>,
    options: { mode?: PatchSelectionMode } = {}
): string | null {
    if (!unifiedDiff || selectedLineKeys.size === 0) return null;

    const lines = unifiedDiff.split('\n');
    const firstHunkIndex = lines.findIndex((line) => line.trimStart().startsWith('@@ '));
    if (firstHunkIndex < 0) return null;

    const headerLines = lines.slice(0, firstHunkIndex);
    const oldHeader = headerLines.find((line) => line.startsWith('--- '));
    const newHeader = headerLines.find((line) => line.startsWith('+++ '));
    if (!oldHeader || !newHeader) return null;

    const hunks = parseUnifiedDiffHunks(unifiedDiff)
        .map((hunk) => projectHunk(hunk, selectedLineKeys, options.mode ?? 'stage'))
        .filter((hunk) => hunk !== null);
    if (hunks.length === 0) return null;

    const oldPath = oldHeader.slice(4);
    const newPath = newHeader.slice(4);
    const oldWasAbsent = oldPath.trim() === '/dev/null';
    const newWasAbsent = newPath.trim() === '/dev/null';
    const oldStillAbsent = oldWasAbsent && hunks.every((hunk) => hunk.oldLines === 0);
    const newStillAbsent = newWasAbsent && hunks.every((hunk) => hunk.newLines === 0);

    const normalizedHeaderLines = headerLines.flatMap((line) => {
        if (line.startsWith('index ') || line.startsWith('old mode ') || line.startsWith('new mode ')) return [];
        if (line.startsWith('new file mode ') && !oldStillAbsent) return [];
        if (line.startsWith('deleted file mode ') && !newStillAbsent) return [];
        if (line === oldHeader && oldWasAbsent && !oldStillAbsent) return `--- ${newPath.replace(/^("?)b\//, '$1a/')}`;
        if (line === newHeader && newWasAbsent && !newStillAbsent) return `+++ ${oldPath.replace(/^("?)a\//, '$1b/')}`;
        return line;
    });
    if (!normalizedHeaderLines.some((line) => line.startsWith('diff --git '))) {
        const oldName = oldWasAbsent ? newPath.trim().replace(/^b\//, '') : oldPath.trim().replace(/^a\//, '');
        const newName = newWasAbsent ? oldName : newPath.trim().replace(/^b\//, '');
        normalizedHeaderLines.unshift(`diff --git a/${oldName} b/${newName}`);
    }

    return normalizedHeaderLines.join('\n') + '\n' + hunks.map(formatHunk).join('');
}
