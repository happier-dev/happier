import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import * as React from 'react';

import {
    mergeWorktreesEnrichmentIntoSnapshot,
    scmRepositoryService,
} from '@/scm/scmRepositoryService';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { pathBelongsToRepo } from '@/components/sessions/new/modules/worktreePathComparison';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { scheduleNewSessionAfterFirstPaint } from './newSessionPostPaint';

/**
 * Keep the published snapshot when repository facts are unchanged. The fetch stamp is a clock,
 * not a fact the composer renders.
 */
function retainSnapshot(previous: ScmWorkingSnapshot | null, next: ScmWorkingSnapshot): ScmWorkingSnapshot {
    if (!previous) return next;
    const retained = retainDeep(previous, { ...next, fetchedAt: previous.fetchedAt });
    return retained === previous ? previous : { ...retained, fetchedAt: next.fetchedAt };
}

/**
 * Fetches the SCM snapshot in TWO stages so the worktree picker chip can render
 * within sub-second latency even on repos with many active worktrees:
 *
 * 1. **Light fetch** (`fetchSnapshotForMachinePath` with NO `includeWorktreeStatus` and
 *    `detail: 'facts'`: ref queries only, no working-copy scan and no changed-file list).
 *    This returns the repo + branch + worktree-list quickly; the chip becomes
 *    visible as soon as this completes.
 * 2. **Background enrichment** (`fetchWorktreesEnrichment`). When the picker
 *    needs its accessories, we start the per-worktree `changeCount` +
 *    `lastActivityAt` fetch and merge it into the snapshot when it arrives.
 *    The merge produces a new snapshot reference so consumers re-render with
 *    the augmented data without losing the light-snapshot rows.
 *
 * Both layers have INDEPENDENT cache slots inside `scmRepositoryService` so a
 * background enrichment refresh never invalidates the light data driving the
 * chip. Stale-while-revalidate is implemented per layer (cached value returned
 * immediately, refresh happens in the background).
 */
export function useNewSessionRepoScmSnapshot(input: Readonly<{
    serverId?: string | null;
    machineId: string | null;
    path: string;
    machineHomeDir?: string | null;
    machinePlatform?: string | null;
    /**
     * `false`: show only the cached snapshot and never ask the machine. An embedded composer
     * (Home) passes `false` until the person shows intent to use it.
     */
    enabled?: boolean;
    /** Only the open checkout picker consumes these details. */
    enrichWorktrees?: boolean;
}>): Readonly<{ snapshot: ScmWorkingSnapshot | null; repositoryRootPath: string | null; refreshSnapshot: () => void }> {
    const fetchEnabled = input.enabled !== false;
    const target = React.useMemo(() => {
        const machineId = input.machineId?.trim() ?? '';
        const path = readWorkspacePathSpellingV1(input.path);
        return machineId && path ? {
            ...(input.serverId !== undefined ? { serverId: input.serverId } : {}),
            machineId,
            path,
            ...(input.machineHomeDir !== undefined ? { homeDir: input.machineHomeDir } : {}),
        } : null;
    }, [input.machineHomeDir, input.machineId, input.path, input.serverId]);
    const [enrichmentSource, setEnrichmentSource] = React.useState<{
        target: NonNullable<typeof target>;
        snapshot: ScmWorkingSnapshot;
    } | null>(null);
    const [enriched, setEnriched] = React.useState<{
        source: ScmWorkingSnapshot;
        snapshot: ScmWorkingSnapshot;
    } | null>(null);
    type Target = NonNullable<typeof target>;
    const [published, setPublished] = React.useState<{ target: Target; snapshot: ScmWorkingSnapshot } | null>(() => {
        if (!target) return null;
        const light = scmRepositoryService.readCachedSnapshotForMachinePath({ ...target, detail: 'facts' });
        if (!light) return null;
        const enrichment = scmRepositoryService.readCachedWorktreesEnrichment(target);
        return { target, snapshot: enrichment ? mergeWorktreesEnrichmentIntoSnapshot(light, enrichment) : light };
    });
    const isSelectedMachine = React.useCallback((previous: Target | undefined) =>
        previous !== undefined && target !== null && previous.serverId === target.serverId && previous.machineId === target.machineId,
    [target]);
    const snapshot = isSelectedMachine(published?.target) ? published?.snapshot ?? null : null;

    const refreshCurrentTarget = React.useRef<(() => void) | null>(null);
    const refreshSnapshot = React.useCallback(() => {
        refreshCurrentTarget.current?.();
    }, []);

    React.useEffect(() => {
        if (!target) {
            setPublished(null);
            return;
        }

        let cancelled = false;
        const forTarget = (previous: typeof published, next: ScmWorkingSnapshot) => {
            const snapshot = retainSnapshot(previous?.target === target ? previous.snapshot : null, next);
            return previous?.target === target && previous.snapshot === snapshot ? previous : { target, snapshot };
        };
        const cachedLight = scmRepositoryService.readCachedSnapshotForMachinePath({ ...target, detail: 'facts' });
        const cachedEnrichment = scmRepositoryService.readCachedWorktreesEnrichment(target);
        const seededFromCache = cachedLight && cachedEnrichment
            ? mergeWorktreesEnrichmentIntoSnapshot(cachedLight, cachedEnrichment)
            : cachedLight;
        // Seed the snapshot for this path. When the new path has no cache of its
        // own BUT belongs to the SAME repository as the snapshot we're already
        // showing (e.g. the user just switched the checkout to a sibling
        // worktree), keep that snapshot instead of resetting to null: a repo's
        // `git worktree list` is repo-wide and identical across its worktrees, so
        // a reset would only flash the chip's worktree list empty for one
        // round-trip until the new path's light fetch lands. (Honors the UI rule
        // against flashing empty states for already-hydrated lists.)
        setPublished((previous) => {
            if (seededFromCache) return forTarget(previous, seededFromCache);
            if (previous && isSelectedMachine(previous.target) && pathBelongsToRepo({
                candidatePath: target.path,
                repoRootPath: previous.snapshot.repo.rootPath,
                worktreePaths: (previous.snapshot.repo.worktrees ?? []).map((worktree) => worktree.path),
                machineHomeDir: input.machineHomeDir ?? null,
                machinePlatform: input.machinePlatform ?? null,
            })) {
                return previous;
            }
            return null;
        });
        if (!fetchEnabled) return;

        const read = async () => {
            try {
                // Checkout facts include the current worktree list, with no changed-file scan.
                const lightSnapshot = await scmRepositoryService.fetchSnapshotForMachinePath({ ...target, detail: 'facts' });
                if (cancelled || !lightSnapshot) return;
                const currentEnrichment = scmRepositoryService.readCachedWorktreesEnrichment(target);
                const visibleSnapshot = currentEnrichment
                    ? mergeWorktreesEnrichmentIntoSnapshot(lightSnapshot, currentEnrichment)
                    : lightSnapshot;
                setPublished(previous => forTarget(previous, visibleSnapshot));
                setEnrichmentSource(previous => {
                    const retained = retainSnapshot(previous?.snapshot ?? null, visibleSnapshot);
                    return previous?.target === target && previous.snapshot === retained ? previous : { target, snapshot: retained };
                });
            } catch {
                // Keep showing the last successful snapshot when the Machine cannot answer.
            }
        };
        const cancelInitialRead = scheduleNewSessionAfterFirstPaint(() => { void read(); });
        refreshCurrentTarget.current = () => {
            // An opening can satisfy the initial read if it arrives before the first paint.
            cancelInitialRead();
            void read();
        };

        return () => {
            cancelled = true;
            cancelInitialRead();
            refreshCurrentTarget.current = null;
        };
    }, [fetchEnabled, input.machineHomeDir, input.machinePlatform, isSelectedMachine, target]);

    React.useEffect(() => {
        if (!fetchEnabled || input.enrichWorktrees === false || !enrichmentSource || enrichmentSource.target !== target) return;
        const worktreePaths = enrichmentSource.snapshot.repo.worktrees?.map(worktree => worktree.path) ?? [];
        if (worktreePaths.length === 0) return;
        let cancelled = false;
        void scmRepositoryService.fetchWorktreesEnrichment({ ...enrichmentSource.target, worktreePaths }).then(entries => {
            if (cancelled || !entries) return;
            setEnriched({
                source: enrichmentSource.snapshot,
                snapshot: mergeWorktreesEnrichmentIntoSnapshot(enrichmentSource.snapshot, entries),
            });
        });
        return () => { cancelled = true; };
    }, [enrichmentSource, fetchEnabled, input.enrichWorktrees, target]);

    return {
        snapshot: enriched?.source === snapshot ? enriched.snapshot : snapshot,
        // A retained worktree list can describe the repository without knowing the root of the newly selected checkout.
        repositoryRootPath: published?.target === target && snapshot?.repo.isRepo ? snapshot.repo.rootPath : null,
        refreshSnapshot,
    };
}
