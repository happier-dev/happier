import type { ScmWorktreeIncludeSummary } from '@happier-dev/protocol/scm/worktrees';
import { t } from '@/text';

/** Present file results from the Git worktree copy owner using the active locale. */
export function formatWorktreeIncludeSummary(
    summary: ScmWorktreeIncludeSummary | null | undefined,
): string | null {
    if (!summary) return null;
    const sections: string[] = [];
    if (summary.copiedPaths.length > 0) {
        sections.push(`${t('sessionGitBranches.worktreeInclude.copied', { count: summary.copiedPaths.length })}: ${summary.copiedPaths.join(', ')}`);
    }
    if (summary.skippedPaths.length > 0) {
        sections.push(`${t('sessionGitBranches.worktreeInclude.skipped', { count: summary.skippedPaths.length })}: ${summary.skippedPaths.join(', ')}`);
    }
    if (summary.refusedPaths.length > 0) {
        const refusedText = summary.refusedPaths
            .map((entry) => `${entry.path} (${t(`sessionGitBranches.worktreeInclude.reasons.${entry.reason}`)})`)
            .join(', ');
        sections.push(`${t('sessionGitBranches.worktreeInclude.refused', { count: summary.refusedPaths.length })}: ${refusedText}`);
    }
    return sections.length > 0 ? sections.join('\n') : null;
}
