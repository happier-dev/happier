import type { ScmCommitSelectionPatch } from '@/sync/domains/state/storageTypes';
import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import { isAtomicCommitStrategy, normalizeCommitSelectionPaths, type ScmCommitStrategy } from '@/scm/settings/commitStrategy';

export function buildCommitSelectionPathHints(input: Readonly<{
    commitSelectionPaths: readonly string[];
    commitSelectionPatches: readonly ScmCommitSelectionPatch[];
}>): string[] {
    return normalizeCommitSelectionPaths([
        ...input.commitSelectionPaths,
        ...input.commitSelectionPatches.map((patch) => patch.path),
    ]);
}

export function countCommitSelectionItems(input: Readonly<{
    commitSelectionPaths: readonly string[];
    commitSelectionPatches: readonly ScmCommitSelectionPatch[];
}>): number {
    return buildCommitSelectionPathHints(input).length;
}

export function isFileSelectedForCommit(input: Readonly<{
    commitStrategy: ScmCommitStrategy;
    file: ScmFileStatus;
    atomicSelectionPaths: ReadonlySet<string>;
}>): boolean {
    return isAtomicCommitStrategy(input.commitStrategy)
        ? input.atomicSelectionPaths.has(input.file.fullPath)
        : (input.file.hasIncludedDelta ?? input.file.isIncluded) === true;
}
