import type { ScmCommitCreateRequest } from '@happier-dev/protocol/scm';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

export const SCM_COMMIT_STRATEGIES = ['atomic', 'git_staging'] as const;
export type ScmCommitStrategy = (typeof SCM_COMMIT_STRATEGIES)[number];

export function isAtomicCommitStrategy(strategy: ScmCommitStrategy): boolean {
    return strategy === 'atomic';
}

export function allowsLiveStaging(input: {
    strategy: ScmCommitStrategy;
    snapshot: ScmWorkingSnapshot | null | undefined;
}): boolean {
    if (isAtomicCommitStrategy(input.strategy)) {
        return false;
    }
    return input.snapshot?.capabilities?.writeInclude === true
        && input.snapshot?.capabilities?.writeExclude === true;
}

export function resolveCommitScopeForStrategy(
    strategy: ScmCommitStrategy,
    options?: { selectedPaths?: string[] | null; requireSelection?: boolean; hasPatches?: boolean }
): ScmCommitCreateRequest['scope'] | undefined {
    if (isAtomicCommitStrategy(strategy)) {
        if (options?.selectedPaths?.length) {
            return {
                kind: 'paths',
                include: normalizeCommitSelectionPaths(options.selectedPaths),
            };
        }
        return options?.requireSelection || options?.hasPatches ? undefined : { kind: 'all-pending' };
    }
    return undefined;
}

export function normalizeCommitSelectionPaths(paths: readonly string[]): string[] {
    const unique = new Set(paths.filter((path) => typeof path === 'string' && path.length > 0));
    return Array.from(unique).sort((a, b) => a.localeCompare(b));
}
