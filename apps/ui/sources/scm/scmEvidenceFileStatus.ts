import { countHunkChanges, parseUnifiedDiffHunks, type Hunk } from '@happier-dev/protocol/diff/hunks';
import type { FileChangeEvidence } from '@happier-dev/protocol/sessions/changes/types';

import { deriveFileChangeDiff } from '@/sync/domains/session/changes/derivation/deriveFileChangeDiff';

import type { ScmFileStatus } from './scmStatusFiles';

function mapEvidenceChangeKindToStatus(kind: FileChangeEvidence['changeKind']): ScmFileStatus['status'] {
    if (kind === 'added') return 'added';
    if (kind === 'deleted') return 'deleted';
    if (kind === 'renamed') return 'renamed';
    if (kind === 'copied') return 'copied';
    return 'modified';
}

/**
 * One changed file from turn or Session evidence, as a changed-file row. Line counts come from the
 * evidence's own statistics, then its diff; with neither the row says its counts are unknown
 * (`isComplete: false`) instead of claiming an empty change.
 */
export function buildScmFileStatusFromChangeEvidence(
    file: FileChangeEvidence,
    diff = deriveFileChangeDiff(file),
    hunks?: readonly Hunk[],
): ScmFileStatus {
    const fullPath = file.filePath;
    const segments = fullPath.split('/');
    const fileName = segments[segments.length - 1] || fullPath;
    const filePath = segments.slice(0, -1).join('/');
    const counted = diff && (file.stats?.addedLines == null || file.stats?.removedLines == null)
        ? countHunkChanges(hunks ?? parseUnifiedDiffHunks(diff))
        : undefined;
    return {
        fileName,
        filePath,
        fullPath,
        status: mapEvidenceChangeKindToStatus(file.changeKind),
        isIncluded: false,
        linesAdded: file.stats?.addedLines ?? counted?.addedLines ?? 0,
        linesRemoved: file.stats?.removedLines ?? counted?.removedLines ?? 0,
        oldPath: file.previousFilePath ?? undefined,
        isBinary: file.binary,
        ...(diff === null && !file.stats ? { isComplete: false } : {}),
    };
}
