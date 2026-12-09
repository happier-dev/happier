import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { SessionChangeSet, TurnChangeSet } from '@happier-dev/protocol/sessions/changes/types';

const spyCounts = vi.hoisted(() => ({
    projectAttributionCalls: 0,
    deriveProjectionCalls: 0,
}));

vi.mock('@happier-dev/protocol/sessions/changes/mergeTurnChangeSets', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/protocol/sessions/changes/mergeTurnChangeSets')>();
    return {
        ...actual,
        projectChangedFilesAttribution: (...args: Parameters<typeof actual.projectChangedFilesAttribution>) => {
            spyCounts.projectAttributionCalls += 1;
            return actual.projectChangedFilesAttribution(...args);
        },
    };
});

vi.mock('@/sync/domains/session/changes/derivation/deriveSessionWorkingTreeProjection', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/session/changes/derivation/deriveSessionWorkingTreeProjection')>();
    return {
        ...actual,
        deriveSessionWorkingTreeProjection: (...args: Parameters<typeof actual.deriveSessionWorkingTreeProjection>) => {
            spyCounts.deriveProjectionCalls += 1;
            return actual.deriveSessionWorkingTreeProjection(...args);
        },
    };
});

const { useChangedFilesData } = await import('./useChangedFilesData');

function makeSnapshot(fileCount: number): ScmWorkingSnapshot {
    return {
        projectKey: 'proj-1',
        fetchedAt: 1,
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
        capabilities: { readStatus: true, readDiffFile: true, readDiffCommit: true, readLog: true, writeInclude: true, writeExclude: true, writeCommit: true, writeCommitPathSelection: false, writeCommitLineSelection: false, writeBackout: false, writeRemoteFetch: false, writeRemotePull: false, writeRemotePush: false, worktreeCreate: false, changeSetModel: 'index', supportedDiffAreas: ['included', 'pending', 'both'] },
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        stashCount: 0,
        hasConflicts: false,
        entries: Array.from({ length: fileCount }, (_, i) => ({
            path: `src/file-${i}.ts`,
            previousPath: null,
            kind: 'modified' as const,
            includeStatus: ' ' as const,
            pendingStatus: 'M' as const,
            hasIncludedDelta: false,
            hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 3, pendingRemoved: 1, isBinary: false },
        })),
        totals: { includedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingFiles: fileCount, pendingAdded: fileCount * 3, pendingRemoved: fileCount, untrackedFiles: 0 },
    } as unknown as ScmWorkingSnapshot;
}

describe('W60-UI-P4 useChangedFilesData cost contracts', () => {
    afterEach(() => {
        standardCleanup();
        spyCounts.projectAttributionCalls = 0;
        spyCounts.deriveProjectionCalls = 0;
    });

    it('skips all attribution and working-tree projection passes when computeAttribution is false', async () => {
        const snapshot = makeSnapshot(300);
        const turnEvidence = {
            turnId: 't-1',
            sessionId: 's-1',
            files: [{ filePath: 'src/file-0.ts', changeKind: 'modified', source: 'tool', confidence: 'high' }],
        } as unknown as TurnChangeSet;
        const sessionChangeSet = {
            sessionId: 's-1',
            files: [],
            confidenceSummary: { attribution: 'none', checkpointOverlap: 'none' },
        } as unknown as SessionChangeSet;

        const hook = await renderHook(() => useChangedFilesData({
            sessionId: 's-1',
            scmSnapshot: snapshot,
            searchQuery: '',
            showAllRepositoryFiles: false,
            latestTurnId: 't-1',
            latestTurnEvidence: turnEvidence,
            sessionChangeSet,
            computeAttribution: false,
        }));

        expect(hook.getCurrent().allRepositoryChangedFiles.length).toBe(300);
        expect(hook.getCurrent().showTurnViewToggle).toBe(false);
        expect(hook.getCurrent().showSessionViewToggle).toBe(false);
        expect(spyCounts.deriveProjectionCalls).toBe(0);
        expect(spyCounts.projectAttributionCalls).toBe(0);
        await hook.unmount();
    });
});
