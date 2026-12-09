import type { ScmWorktreeIncludeSummary } from '@happier-dev/protocol/scm/worktrees';

/**
 * Format `.worktreeinclude` copy diagnostics produced by the daemon's canonical `gitWorktreeAdd`
 * owner without reparsing `.worktreeinclude` in the UI. Returns `null` when nothing was copied,
 * skipped, or refused.
 */
export function formatWorktreeIncludeSummary(
    summary: ScmWorktreeIncludeSummary | null | undefined,
): string | null {
    if (!summary) return null;
    const sections: string[] = [];
    if (summary.copiedPaths.length > 0) {
        sections.push(`Copied (${summary.copiedPaths.length}): ${summary.copiedPaths.join(', ')}`);
    }
    if (summary.skippedPaths.length > 0) {
        sections.push(`Skipped (${summary.skippedPaths.length}): ${summary.skippedPaths.join(', ')}`);
    }
    if (summary.refusedPaths.length > 0) {
        const refusedText = summary.refusedPaths
            .map((entry) => `${entry.path} (${entry.reason})`)
            .join(', ');
        sections.push(`Refused (${summary.refusedPaths.length}): ${refusedText}`);
    }
    return sections.length > 0 ? sections.join('\n') : null;
}
