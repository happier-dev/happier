import type { ScmStatusSnapshotResponse } from '@happier-dev/protocol';

import { defaultScmBackendRegistry } from '@/scm/defaultRegistry';
import { resolveScmSelection } from '@/scm/resolveScmSelection';

export type CompletionWorkingTreeStats = Readonly<{
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
}>;

function readChangedFiles(totals: NonNullable<ScmStatusSnapshotResponse['snapshot']>['totals']): number {
  return totals.changedFiles
    ?? totals.includedFiles + totals.pendingFiles + totals.untrackedFiles;
}

/**
 * Completion notifications need only three aggregate facts. Reuse the SCM
 * backend owner so Git and Sapling resolve identically, and treat a missing or
 * failed snapshot as "unavailable" rather than guessing from the filesystem.
 */
export async function readCompletionWorkingTreeStats(
  workingDirectory: string,
): Promise<CompletionWorkingTreeStats | null> {
  const normalized = typeof workingDirectory === 'string' ? workingDirectory.trim() : '';
  if (!normalized) return null;
  try {
    const resolved = await resolveScmSelection({
      workingDirectory: normalized,
      cwd: normalized,
      registry: defaultScmBackendRegistry,
    });
    if (!resolved) return null;
    const response = await resolved.selection.backend.statusSnapshot({
      context: resolved.context,
      request: { cwd: normalized },
    });
    if (response.success !== true || !response.snapshot) return null;
    const totals = response.snapshot.totals;
    return {
      filesChanged: readChangedFiles(totals),
      linesAdded: totals.includedAdded + totals.pendingAdded,
      linesRemoved: totals.includedRemoved + totals.pendingRemoved,
    };
  } catch {
    return null;
  }
}
