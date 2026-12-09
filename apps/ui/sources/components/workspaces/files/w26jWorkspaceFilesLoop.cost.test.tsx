import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesystemWriteFileInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import {
    installWorkspaceFileDetailsCommonModuleMocks,
    installWorkspaceFileDetailsActionBoundary,
    prepareWorkspaceFileDetailsActionBoundary,
    cleanupWorkspaceFileDetailsActionBoundary,
    getWorkspaceFileDetailsActionBoundary,
} from './details/workspaceFileDetails/workspaceFileDetailsTestHelpers';

const platformState = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));
installWorkspaceFileDetailsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() { return platformState.os; },
                select: <T,>(choices: { web?: T; ios?: T; native?: T; default?: T }) =>
                    platformState.os === 'ios' ? (choices.ios ?? choices.native ?? choices.default) : (choices.web ?? choices.default),
            },
        });
    },
});
installWorkspaceFileDetailsActionBoundary();

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const transport = vi.hoisted(() => ({ diff: vi.fn(), stat: vi.fn() }));
vi.mock('@/sync/ops/scm/machineScm', () => ({ machineScmDiffFile: transport.diff }));
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime')>(),
    callDaemonWorkspaceStatFileRpc: transport.stat,
}));
vi.mock('@/config', () => ({ config: { filesPreviewMaxBytes: 1_000_000 } }));
vi.mock('@/platform/digest', async () => {
    const { createHash } = await import('node:crypto');
    return { digest: async (_algorithm: string, bytes: Uint8Array) => new Uint8Array(createHash('sha256').update(bytes).digest()) };
});

const badgeIndexBuildCount = vi.hoisted(() => ({ count: 0 }));
vi.mock('./repositoryTree/scmTreeBadges', async () => {
    const actual = await vi.importActual<typeof import('./repositoryTree/scmTreeBadges')>('./repositoryTree/scmTreeBadges');
    return {
        ...actual,
        createScmTreeBadgeIndex: (snapshot: ScmWorkingSnapshot | null | undefined) => {
            badgeIndexBuildCount.count += 1;
            return actual.createScmTreeBadgeIndex(snapshot);
        },
    };
});

const { useScmTreeBadgeIndex } = await import('./repositoryTree/useScmTreeBadgeIndex');
const { useWorkspaceFileDetailsLoading } = await import('./details/workspaceFileDetails/useWorkspaceFileDetailsLoading');
const { useWorkspaceFileEditorState } = await import('./details/workspaceFileDetails/useWorkspaceFileEditorState');
const actionBoundary = getWorkspaceFileDetailsActionBoundary();

function makeSnapshot(fetchedAt: number, added = 3): ScmWorkingSnapshot {
    return {
        projectKey: 'proj-1',
        fetchedAt,
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
        capabilities: undefined,
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        stashCount: 0,
        hasConflicts: false,
        entries: [
            {
                path: 'src/app.ts',
                previousPath: null,
                kind: 'modified',
                includeStatus: ' ',
                pendingStatus: 'M',
                hasIncludedDelta: false,
                hasPendingDelta: true,
                stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: added, pendingRemoved: 1, isBinary: false },
            },
        ],
        totals: { includedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingFiles: 1, pendingAdded: added, pendingRemoved: 1, untrackedFiles: 0 },
    };
}

describe('W26-J UI Workspace File Browser & Editor cost contracts', () => {
    let activeServerId = 'srv1';
    beforeEach(async () => {
        badgeIndexBuildCount.count = 0;
        platformState.os = 'web';
        transport.diff.mockReset().mockResolvedValue({ success: true, diff: '' });
        transport.stat.mockReset().mockResolvedValue({ success: true, exists: true, sizeBytes: 8 });
        activeServerId = await prepareWorkspaceFileDetailsActionBoundary();
    });

    afterEach(() => {
        standardCleanup();
        cleanupWorkspaceFileDetailsActionBoundary();
        vi.restoreAllMocks();
    });

    it('builds SCM tree badge index once on web and 0 times across N equal-signature snapshot ticks', async () => {
        let currentSnapshot = makeSnapshot(1000, 3);
        const hook = await renderHook(() => useScmTreeBadgeIndex(currentSnapshot));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });

        // Old code built createScmTreeBadgeIndex synchronously in nativeIndex AND again in web setTimeout (2 builds).
        expect(badgeIndexBuildCount.count).toBe(1);
        const firstIndex = hook.getCurrent();
        expect(firstIndex?.getFileBadge('src/app.ts')?.added).toBe(3);

        // 5 new ScmWorkingSnapshot object identities with identical file entries (e.g. fetchedAt ticks).
        for (let i = 1; i <= 5; i += 1) {
            currentSnapshot = makeSnapshot(1000 + i * 5000, 3);
            await hook.rerender();
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 10));
            });
        }

        // Old code rebuilt 2x per tick = 10 extra builds and replaced the index identity every time.
        expect(badgeIndexBuildCount.count).toBe(1);
        expect(hook.getCurrent()).toBe(firstIndex);

        // Real change in file entries must rebuild and update the badge.
        currentSnapshot = makeSnapshot(99_000, 7);
        await hook.rerender();
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
        expect(badgeIndexBuildCount.count).toBe(2);
        expect(hook.getCurrent()?.getFileBadge('src/app.ts')?.added).toBe(7);

        await hook.unmount();
    });

    it('avoids redundant file stat/read RPCs after saving a workspace file when includeDiff is false', async () => {
        const scope = { serverId: activeServerId, machineId: 'm1', rootPath: '/repo' };
        let readCalls = 0;
        let writeCalls = 0;
        actionBoundary.read.mockImplementation(async (req: { payload?: unknown }) => {
            if (FilesystemWriteFileInputSchema.safeParse(req.payload).success) {
                writeCalls += 1;
                return { success: true, hash: 'saved-hash-2' };
            }
            readCalls += 1;
            return {
                success: true,
                content: Buffer.from('initial\n', 'utf8').toString('base64'),
            };
        });

        const mountedRef = { current: true };
        const hook = await renderHook(() => {
            const loading = useWorkspaceFileDetailsLoading({
                scope,
                accountId: 'account-a',
                filePath: 'src/index.ts',
                diffMode: 'pending',
                includeDiff: false,
                includeFile: true,
                isActive: true,
                refreshFingerprint: 'fp-1',
            });
            const editor = useWorkspaceFileEditorState({
                scope,
                accountId: 'account-a',
                filePath: 'src/index.ts',
                displayMode: 'file',
                fileText: loading.fileContent?.content ?? null,
                fileHash: loading.fileContent?.contentHash ?? null,
                encoding: loading.fileContent?.encoding,
                fileWriteSupported: loading.fileWriteSupported,
                setFileWriteSupported: loading.setFileWriteSupported,
                fileEditorFeatureEnabled: true,
                filesEditorWebMonacoEnabled: true,
                filesEditorNativeCodeMirrorEnabled: true,
                filesEditorAutoSave: false,
                filesEditorChangeDebounceMs: 50,
                mountedRef,
                refreshAll: loading.refreshAll,
                readFileForSave: loading.readFileForSave,
                publishSavedFile: loading.publishSavedFile,
            });
            return { loading, editor };
        });

        await waitForHomeGovernance(() => expect(hook.getCurrent().loading.fileContent?.content).toBe('initial\n'));

        const readsBeforeSave = readCalls;
        expect(readsBeforeSave).toBe(1);

        await act(async () => {
            hook.getCurrent().editor.startEditingFile();
        });
        await act(async () => {
            hook.getCurrent().editor.onEditorChange('updated\n');
        });
        await act(async () => {
            const saved = await hook.getCurrent().editor.saveFileEdits();
            expect(saved).toBe(true);
        });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
        });

        expect(writeCalls).toBe(1);
        expect(hook.getCurrent().loading.fileContent?.content).toBe('updated\n');
        expect(hook.getCurrent().loading.fileContent?.contentHash).toBe('saved-hash-2');
        // Old code fired 2 redundant post-save workspaceReadFile RPCs (one from write ack, one from saveEdits refreshAll).
        // Optimized code reuses the published saved file and fires 0 post-save read RPCs when includeDiff is false.
        expect(readCalls).toBe(readsBeforeSave);

        await hook.unmount();
    });
});
