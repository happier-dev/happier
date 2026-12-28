import type { ScmComparisonFile } from './comparison.js';
import { isMetadataOccurrence } from './comparisonOccurrences.js';
import type { ScmWorkingEntry } from './workingSnapshot.js';

export type ScmComparisonDiscardReason = 'staged' | 'renamed_or_copied' | 'untracked' | 'added_file';
export type ScmComparisonDiscardRestriction = Readonly<{ reason: ScmComparisonDiscardReason; error: string }>;

const staged: ScmComparisonDiscardRestriction = { reason: 'staged', error: 'Unstage these changes first' };
const addedFile: ScmComparisonDiscardRestriction = { reason: 'added_file', error: 'Discard an added file as a whole file' };

/** Classify the captured evidence once, preserving the displayed hunk order. */
export function classifyScmCapturedDiscard(file: ScmComparisonFile): Readonly<{
  forFile: ScmComparisonDiscardRestriction | null;
  forHunk: (index?: number) => ScmComparisonDiscardRestriction | null;
}> {
  const added = file.changeKind === 'added' && !file.beforeBlobId ? addedFile : null;
  const fileRestriction = (reason: ScmComparisonDiscardRestriction) => ({
    forFile: reason, forHunk: () => added ?? reason,
  });
  if (file.changeKind === 'renamed' || file.changeKind === 'copied') {
    return fileRestriction({ reason: 'renamed_or_copied', error: 'Use turn rollback for renamed or copied files' });
  }
  let hasStaged = false;
  let index = 0;
  const stagedHunks = new Set<number>();
  for (const occurrence of file.occurrences) {
    const layer = occurrence.layer;
    if (layer === 'untracked') return fileRestriction({ reason: 'untracked', error: 'Use Git discard for untracked files' });
    if (layer === 'staged') hasStaged = true;
    if (isMetadataOccurrence(occurrence)) continue;
    if (layer === 'staged') stagedHunks.add(index);
    index++;
  }
  return { forFile: hasStaged ? staged : null, forHunk: index => added ?? (index !== undefined && stagedHunks.has(index) ? staged : null) };
}

/**
 * Structural restrictions of the comparison arm of scm.change.discard. Presentation uses its
 * displayed evidence; the executor repeats this decision on authoritative evidence before writing.
 * Hash, encoding and zero-fuzz checks still belong to the effect-time executor.
 */
export function getScmComparisonDiscardRestriction(input:
  | Readonly<{ kind: 'captured'; file: ScmComparisonFile; hunkIndexes?: readonly number[] }>
  | Readonly<{ kind: 'live'; entry?: Pick<ScmWorkingEntry, 'kind' | 'hasIncludedDelta'>; hunks: boolean }>,
): ScmComparisonDiscardRestriction | null {
  if (input.kind === 'live') {
    const entry = input.entry;
    if (input.hunks && entry?.kind === 'added') return { reason: 'added_file', error: 'Discard an added file as a whole file' };
    if (entry?.hasIncludedDelta) return { reason: 'staged', error: 'Unstage these changes first' };
    if (entry?.kind === 'renamed' || entry?.kind === 'copied') return { reason: 'renamed_or_copied', error: 'Use Git discard for this file kind' };
    if (entry?.kind === 'untracked') return { reason: 'untracked', error: 'Use Git discard for this file kind' };
    return null;
  }
  const { file, hunkIndexes } = input;
  const restrictions = classifyScmCapturedDiscard(file);
  if (!hunkIndexes) return restrictions.forFile;
  for (const index of hunkIndexes) {
    const restriction = restrictions.forHunk(index);
    if (restriction) return restriction;
  }
  return restrictions.forHunk();
}
