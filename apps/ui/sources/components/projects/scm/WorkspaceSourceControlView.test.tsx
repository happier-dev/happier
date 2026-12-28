import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { machineScmCommitCreate } from '@/sync/ops/scm/machineScm';
import type { machineScmChangeDiscard } from '@/sync/ops/scm/machineScm';
import type { machineScmRemoteFetch, machineScmRemotePull, machineScmRemotePush } from '@/sync/ops/scm/machineScm';
import type { ScmStashListResponse } from '@happier-dev/protocol/scm';

import { renderScreen } from '@/dev/testkit';
import { publishActiveReviewFile, readActiveReviewFile, resetActiveReviewFilesForTests } from '@/components/workspaces/scm/review/activeReviewFile';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const refreshSpy = vi.fn(async () => {});
const scrollToIndexSpy = vi.hoisted(() => vi.fn());
const modalConfirmSpy = vi.hoisted(() => vi.fn(async () => true));
const modalAlertAsyncSpy = vi.hoisted(() => vi.fn(async (...args: Parameters<import('@/modal').IModal['alertAsync']>) => {
    const buttons = args[2];
    buttons?.[1]?.onPress?.();
}));
const machineScmStashListSpy = vi.fn(async (): Promise<ScmStashListResponse> => ({
    success: true,
    stashes: [],
    totalCount: 0,
}));
type MachineScmChangeDiscard = typeof machineScmChangeDiscard;
const machineScmChangeDiscardSpy = vi.fn<MachineScmChangeDiscard>(async () => ({ success: true } as any));
type MachineScmRemoteFetch = typeof machineScmRemoteFetch;
type MachineScmRemotePull = typeof machineScmRemotePull;
type MachineScmRemotePush = typeof machineScmRemotePush;
const machineScmRemoteFetchSpy = vi.fn<MachineScmRemoteFetch>(async () => ({ success: true, stdout: '' }));
const machineScmRemotePullSpy = vi.fn<MachineScmRemotePull>(async () => ({ success: true, stdout: '' }));
const machineScmRemotePushSpy = vi.fn<MachineScmRemotePush>(async () => ({ success: true, stdout: '' }));

type MachineScmCommitCreate = typeof machineScmCommitCreate;
const machineScmCommitCreateSpy = vi.fn<MachineScmCommitCreate>(async () => ({ success: true, commitSha: 'abc' }));


vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', async () => {
    const React = await import('react');
    return {
        DropdownMenu: (props: any) => React.createElement(
            'DropdownMenu',
            props,
            typeof props.trigger === 'function'
                ? props.trigger({
                    open: false,
                    toggle: vi.fn(),
                    openMenu: vi.fn(),
                    closeMenu: vi.fn(),
                    selectedItem: props.items.find((item: any) => item.id === props.selectedId) ?? null,
                })
                : props.trigger,
        ),
    };
});

vi.mock('@/components/workspaces/scm/changes/ScmChangeOverflowMenu', async () => {
    const React = await import('react');
    return {
        ScmChangeOverflowMenu: (props: any) => React.createElement('ScmChangeOverflowMenu', props),
    };
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key, params) => key === 'files.sourceControlOperations.selection'
            ? String(params?.count)
            : key,
    });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        confirmResult: true,
        spies: {
            alertAsync: modalAlertAsyncSpy,
            confirm: modalConfirmSpy,
        },
    }).module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: (props: any) => React.createElement('View', props, props.children),
        Pressable: (props: any) => React.createElement('Pressable', props, props.children),
        ScrollView: (props: any) => React.createElement('ScrollView', props, props.children),
        FlatList: (props: any) => {
            const data = Array.isArray(props.data) ? (props.data as ReadonlyArray<unknown>) : [];
            const header = props.ListHeaderComponent ? props.ListHeaderComponent : null;
            const empty = data.length === 0 && props.ListEmptyComponent ? props.ListEmptyComponent : null;
            const items = data.map((item: unknown, index: number) => React.createElement(
                'FlatListItem',
                { key: props.keyExtractor ? props.keyExtractor(item, index) : String(index) },
                props.renderItem ? props.renderItem({ item, index }) : null,
            ));
            const children = [header, empty, ...items] as React.ReactNode[];
            return React.createElement(
                'FlatList',
                props,
                ...(children as [React.ReactNode, ...React.ReactNode[]]),
            );
        },
        Text: (props: any) => React.createElement('Text', props, props.children),
        TextInput: (props: any) => React.createElement('TextInput', props, props.children),
        ActivityIndicator: 'ActivityIndicator',
        Platform: {
            OS: 'web',
            select: (value: any) => value?.default ?? null,
        },
    });
});

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ refHandle: { scrollToIndex: scrollToIndexSpy } });
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => scmWriteEnabledMock,
}));

vi.mock('@/sync/ops/scm/machineScm', () => ({
    machineScmCommitCreate: (...args: Parameters<typeof machineScmCommitCreateSpy>) => machineScmCommitCreateSpy(...args),
    machineScmStashList: (...args: Parameters<typeof machineScmStashListSpy>) => machineScmStashListSpy(...args),
    machineScmChangeDiscard: (...args: Parameters<typeof machineScmChangeDiscardSpy>) => machineScmChangeDiscardSpy(...args),
    machineScmRemoteFetch: (...args: Parameters<typeof machineScmRemoteFetchSpy>) => machineScmRemoteFetchSpy(...args),
    machineScmRemotePull: (...args: Parameters<typeof machineScmRemotePullSpy>) => machineScmRemotePullSpy(...args),
    machineScmRemotePush: (...args: Parameters<typeof machineScmRemotePushSpy>) => machineScmRemotePushSpy(...args),
}));

vi.mock('@/hooks/workspaces/scm/useWorkspaceScmSnapshotController', () => ({
    useWorkspaceScmSnapshotController: () => ({
        snapshot: workspaceSnapshotMock,
        loading: false,
        error: workspaceSnapshotErrorMock,
        refresh: refreshSpy,
    }),
}));

let commitSelectionPaths: string[] = [];
let commitSelectionPatches: Array<{ path: string; patch: string }> = [];
let scmCommitStrategySetting: string | null = 'atomic';
let scmPushRejectPolicySetting = 'manual';
let workspaceSnapshotMock: ScmWorkingSnapshot | null = null;
let workspaceSnapshotErrorMock: { message: string; errorCode: string } | null = null;
let scmWriteEnabledMock = true;

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
        useSetting: (key: any) => {
            if (key === 'scmCommitStrategy') return scmCommitStrategySetting;
            if (key === 'scmPushRejectPolicy') return scmPushRejectPolicySetting;
            return null;
        },
        useSettingMutable: () => [null, vi.fn()],
        useWorkspaceScmCommitSelectionPaths: () => commitSelectionPaths,
        useWorkspaceScmCommitSelectionPatches: () => commitSelectionPatches as any,
    });
});

function createSnapshot(): ScmWorkingSnapshot {
    return {
        projectKey: 'p',
        fetchedAt: 1,
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
        capabilities: {
            readLog: true,
            readBranches: true,
            writeInclude: true,
            writeExclude: true,
            writeDiscard: true,
            writeCommit: true,
            writeRemoteFetch: true,
            writeRemotePull: true,
            writeRemotePush: true,
            writeRemotePublish: true,
            writeBackout: true,
        } as any,
        branch: { head: 'main', upstream: 'origin/main', ahead: 0, behind: 0, detached: false },
        hasConflicts: false,
        entries: [
            {
                path: 'src/a.ts',
                previousPath: null,
                kind: 'modified',
                includeStatus: '',
                pendingStatus: '',
                hasIncludedDelta: false,
                hasPendingDelta: true,
                stats: {
                    includedAdded: 0,
                    includedRemoved: 0,
                    pendingAdded: 2,
                    pendingRemoved: 1,
                    isBinary: false,
                },
            },
        ],
        totals: {
            includedFiles: 0,
            pendingFiles: 1,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 2,
            pendingRemoved: 1,
        },
    };
}

function createMultiFileSnapshot(): ScmWorkingSnapshot {
    return {
        ...createSnapshot(),
        entries: [
            {
                path: 'src/a.ts',
                previousPath: null,
                kind: 'modified',
                includeStatus: '',
                pendingStatus: '',
                hasIncludedDelta: false,
                hasPendingDelta: true,
                stats: {
                    includedAdded: 0,
                    includedRemoved: 0,
                    pendingAdded: 2,
                    pendingRemoved: 1,
                    isBinary: false,
                },
            },
            {
                path: 'src/b.ts',
                previousPath: null,
                kind: 'modified',
                includeStatus: '',
                pendingStatus: '',
                hasIncludedDelta: false,
                hasPendingDelta: true,
                stats: {
                    includedAdded: 0,
                    includedRemoved: 0,
                    pendingAdded: 3,
                    pendingRemoved: 1,
                    isBinary: false,
                },
            },
        ],
        totals: {
            includedFiles: 0,
            pendingFiles: 2,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 5,
            pendingRemoved: 2,
        },
    };
}

function createLargeChangedFilesSnapshot(count = 30): ScmWorkingSnapshot {
    const base = createSnapshot();
    return {
        ...base,
        entries: Array.from({ length: count }, (_, index) => ({
            path: `src/file-${index}.ts`,
            previousPath: null,
            kind: 'modified',
            includeStatus: '',
            pendingStatus: '',
            hasIncludedDelta: false,
            hasPendingDelta: true,
            stats: {
                includedAdded: 0,
                includedRemoved: 0,
                pendingAdded: 1,
                pendingRemoved: 0,
                isBinary: false,
            },
        })),
        totals: {
            includedFiles: 0,
            pendingFiles: count,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: count,
            pendingRemoved: 0,
        },
    };
}

const { WorkspaceSourceControlView } = await import('./WorkspaceSourceControlView');
const { storage } = await import('@/sync/domains/state/storage');
const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
// Observe the real mutations without replacing the canonical operation/selection owner.
const markWorkspaceScmCommitSelectionPathsSpy = vi.spyOn(storage.getState(), 'markWorkspaceScmCommitSelectionPaths');
const unmarkWorkspaceScmCommitSelectionPathsSpy = vi.spyOn(storage.getState(), 'unmarkWorkspaceScmCommitSelectionPaths');
const clearWorkspaceScmCommitSelectionPathsSpy = vi.spyOn(storage.getState(), 'clearWorkspaceScmCommitSelectionPaths');
const clearWorkspaceScmCommitSelectionPatchesSpy = vi.spyOn(storage.getState(), 'clearWorkspaceScmCommitSelectionPatches');

describe('WorkspaceSourceControlView', () => {
    beforeEach(() => {
        projectManager.clear();
        resetActiveReviewFilesForTests();
        scrollToIndexSpy.mockClear();
        markWorkspaceScmCommitSelectionPathsSpy.mockClear();
        unmarkWorkspaceScmCommitSelectionPathsSpy.mockClear();
        clearWorkspaceScmCommitSelectionPathsSpy.mockClear();
        clearWorkspaceScmCommitSelectionPatchesSpy.mockClear();
        refreshSpy.mockClear();
        machineScmStashListSpy.mockClear();
        machineScmChangeDiscardSpy.mockClear();
        machineScmCommitCreateSpy.mockClear();
        machineScmRemoteFetchSpy.mockClear();
        machineScmRemotePullSpy.mockClear();
        machineScmRemotePushSpy.mockClear();
        modalConfirmSpy.mockClear();
        modalAlertAsyncSpy.mockClear();
        scmPushRejectPolicySetting = 'manual';
        workspaceSnapshotErrorMock = null;
        scmWriteEnabledMock = true;
    });

    it('reveals Review’s active workspace file and routes a list tap to Review only while shown', async () => {
        const { ScmChangeRow } = await import('@/components/workspaces/scm/changes/ScmChangeRow');
        workspaceSnapshotMock = createMultiFileSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        const key = 'workspace:server:m1:/repo';
        const onOpenFile = vi.fn();
        publishActiveReviewFile(key, { presented: true, activePath: 'src/b.ts' });
        const screen = await renderScreen(<WorkspaceSourceControlView
            serverId="server" machineId="m1" rootPath="/repo" onOpenFile={onOpenFile}
        />);
        expect(scrollToIndexSpy).toHaveBeenLastCalledWith({ index: 1, animated: true, viewPosition: 0.5 });
        const row = screen.tree.findAllByType(ScmChangeRow).find((item) => item.props.file.fullPath === 'src/a.ts')!;
        await act(async () => row.props.onPress());
        expect(readActiveReviewFile(key).focusRequest?.path).toBe('src/a.ts');
        expect(onOpenFile).not.toHaveBeenCalled();
        await act(async () => publishActiveReviewFile(key, { presented: false, activePath: null }));
        await act(async () => row.props.onPress());
        expect(onOpenFile).toHaveBeenCalledWith('src/a.ts');
    });

    it('renders local changed-file affordances without remote update actions', async () => {
        workspaceSnapshotMock = createSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
                onOpenReviewAllChanges={() => {}}
            />
        )).tree;

        expect(tree.findByProps({ testID: 'scm-branch-menu-trigger' })).toBeTruthy();
        expect(tree.findByProps({ testID: 'workspace-scm-open-review' })).toBeTruthy();
        expect(tree.findAllByProps({ accessibilityLabel: 'files.sourceControlOperations.actions.fetch' })).toHaveLength(0);
        expect(tree.findAllByProps({ accessibilityLabel: 'files.sourceControlOperations.actions.pull' })).toHaveLength(0);
        expect(tree.findAllByProps({ accessibilityLabel: 'files.sourceControlOperations.actions.push' })).toHaveLength(0);
    });

    it('keeps changed-file list initial rendering bounded on large repositories', async () => {
        workspaceSnapshotMock = createLargeChangedFilesSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
                onOpenReviewAllChanges={() => {}}
            />
        )).tree;

        const { VirtualizedList } = await import('@/components/ui/lists/virtualized/VirtualizedList');
        const changedFilesList = tree.findByType(VirtualizedList);

        expect(changedFilesList.props.initialNumToRender).toBe(12);
        expect(changedFilesList.props.maxToRenderPerBatch).toBe(12);
        expect(changedFilesList.props.windowSize).toBe(5);
    });

    it('opens the workspace review surface from the shared toolbar action', async () => {
        workspaceSnapshotMock = createSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        const onOpenReviewAllChanges = vi.fn();

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
                onOpenReviewAllChanges={onOpenReviewAllChanges}
            />
        )).tree;

        const reviewButton = tree.findByProps({ testID: 'workspace-scm-open-review' });
        act(() => {
            reviewButton.props.onPress();
        });

        expect(onOpenReviewAllChanges).toHaveBeenCalledTimes(1);
    });

    it('uses the live total stash count instead of the raw snapshot stash count', async () => {
        workspaceSnapshotMock = {
            ...createSnapshot(),
            capabilities: {
                ...createSnapshot().capabilities,
                readStash: true,
            } as any,
            stashCount: 17,
        };
        machineScmStashListSpy.mockResolvedValueOnce({
            success: true,
            stashes: [
                { stashRef: 'stash@{0}', kind: 'branch', branch: 'main', createdAt: 1 },
                { stashRef: 'stash@{1}', kind: 'unmanaged', message: 'WIP on main: unmanaged', createdAt: 2 },
            ],
            totalCount: 2,
        });

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
                onOpenStashDetails={() => {}}
            />
        )).tree;

        await act(async () => {
            await Promise.resolve();
        });

        expect(machineScmStashListSpy).toHaveBeenCalledWith('m1', { cwd: '/repo' }, { serverId: 'server' });

        const stashRow = tree.findByProps({ testID: 'workspace-scm-open-stash' });
        const stashRowChildren = React.Children.toArray(stashRow.props.children);
        const trailingSummary = stashRowChildren[1];
        if (!React.isValidElement<{ children?: React.ReactNode }>(trailingSummary)) {
            throw new Error('Unable to find workspace stash summary count container');
        }
        const trailingSummaryChildren = React.Children.toArray(trailingSummary.props.children);
        const trailingCount = trailingSummaryChildren[0];
        if (!React.isValidElement<{ children?: React.ReactNode }>(trailingCount)) {
            throw new Error('Unable to find workspace stash count text');
        }
        expect(trailingCount.props.children).toBe('2');
    });

    it('reveals stage toggles after entering selection mode when write operations are enabled', async () => {
        workspaceSnapshotMock = createSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        scmWriteEnabledMock = true;

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
            />
        )).tree;

        expect(tree.findByProps({ testID: 'scm-commit-message' })).toBeTruthy();
        expect(tree.findByProps({ testID: 'scm-commit-submit' })).toBeTruthy();
        // Stage toggles are opt-in: hidden until the user enters selection mode.
        expect(tree.findAllByProps({ testID: 'scm-commit-selection-toggle-src_a.ts' })).toHaveLength(0);

        const enterSelection = tree.findByProps({ testID: 'scm-commit-enter-selection' });
        act(() => {
            enterSelection.props.onPress();
        });

        expect(tree.findByProps({ testID: 'scm-commit-selection-toggle-src_a.ts' })).toBeTruthy();
    });

    it('renders a commit-adjacent push shortcut when the workspace branch is safely ahead', async () => {
        workspaceSnapshotMock = {
            ...createSnapshot(),
            repo: {
                isRepo: true,
                rootPath: '/repo',
                backendId: 'git',
                mode: '.git',
                remotes: [{ name: 'origin', fetchUrl: 'git@example.com:repo.git', pushUrl: 'git@example.com:repo.git' }],
            },
            branch: { head: 'main', upstream: 'origin/main', ahead: 2, behind: 0, detached: false },
        };
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        scmWriteEnabledMock = true;

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
            />
        )).tree;

        const pushShortcut = tree.findByProps({ testID: 'scm-commit-adjacent-push' });
        expect(pushShortcut.props.disabled).toBe(false);
        expect(pushShortcut.props.onPress).toEqual(expect.any(Function));

        await act(async () => {
            pushShortcut.props.onPress();
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        // The push Action owns the one confirmation; the shortcut adds no dialog of its own.
        expect(modalAlertAsyncSpy).not.toHaveBeenCalled();
        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(machineScmRemotePushSpy).toHaveBeenCalledWith('m1', {
            cwd: '/repo',
            remote: 'origin',
            branch: 'main',
        }, { serverId: 'server', confirmedByPerson: false, onDispatched: expect.any(Function) });
        expect(refreshSpy).toHaveBeenCalled();
    });

    it('filters workspace changes to selected-for-commit files and select-all uses the current view', async () => {
        workspaceSnapshotMock = createMultiFileSnapshot();
        commitSelectionPaths = ['src/b.ts'];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        scmWriteEnabledMock = true;

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
            />
        )).tree;

        const viewModeMenu = tree.findByType('DropdownMenu' as any);
        expect(viewModeMenu.props.selectedId).toBe('repository');
        expect(viewModeMenu.props.items.map((item: { id: string }) => item.id)).toEqual([
            'repository',
            'selected',
        ]);

        act(() => {
            viewModeMenu.props.onSelect('selected');
        });

        const changedFilesList = tree.findByType('LegendList' as any);
        expect(changedFilesList.props.data.map((file: { fullPath: string }) => file.fullPath)).toEqual(['src/b.ts']);

        const currentViewCount = tree.findAll((node) => node.props?.children === '1');
        expect(currentViewCount.length).toBeGreaterThan(0);

        const selectAllButton = tree.findByProps({ accessibilityLabel: 'common.all' });
        act(() => {
            selectAllButton.props.onPress();
        });

        expect(markWorkspaceScmCommitSelectionPathsSpy).toHaveBeenCalledWith(
            expect.objectContaining({ serverId: 'server', machineId: 'm1', rootPath: '/repo' }),
            ['src/b.ts'],
        );
    });

    it('keeps the staged commit count and index scope while searching changed files', async () => {
        const { CompactSearchField } = await import('@/components/ui/forms/CompactSearchField');
        const snapshot = createMultiFileSnapshot();
        workspaceSnapshotMock = {
            ...snapshot,
            entries: snapshot.entries.map(entry => ({
                ...entry,
                includeStatus: 'M',
                hasIncludedDelta: true,
                hasPendingDelta: false,
            })),
            totals: { ...snapshot.totals, includedFiles: 2, pendingFiles: 0 },
        };
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'git_staging';

        const screen = await renderScreen(
            <WorkspaceSourceControlView serverId="server" machineId="m1" rootPath="/repo" onOpenFile={() => {}} />,
        );
        const stagedCount = () => screen.findByTestId('scm-commit-selection-summary')?.props.children;
        expect(stagedCount()).toBe('2');
        for (const [query, visiblePaths] of [['a.ts', ['src/a.ts']], ['missing', []]] as const) {
            await act(async () => screen.tree.findByType(CompactSearchField).props.onChangeText(query));
            expect(screen.tree.findByType('LegendList' as any).props.data.map((file: { fullPath: string }) => file.fullPath))
                .toEqual(visiblePaths);
            expect(stagedCount()).toBe('2');
        }
        await act(async () => screen.changeTextByTestId('scm-commit-message', 'Save staged files'));
        await act(async () => screen.tree.findByProps({ testID: 'scm-commit-submit' }).props.onPress());
        expect(machineScmCommitCreateSpy).toHaveBeenCalledTimes(1);
        expect(machineScmCommitCreateSpy.mock.calls[0]?.[1].scope).toBeUndefined();
    });

    it('hides write controls when source control writes are disabled', async () => {
        workspaceSnapshotMock = createSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        scmWriteEnabledMock = false;

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
            />
        )).tree;

        expect(tree.findAllByProps({ accessibilityLabel: 'files.sourceControlOperations.actions.fetch' })).toHaveLength(0);
        expect(tree.findAllByProps({ accessibilityLabel: 'files.sourceControlOperations.actions.pull' })).toHaveLength(0);
        expect(tree.findAllByProps({ accessibilityLabel: 'files.sourceControlOperations.actions.push' })).toHaveLength(0);
        expect(tree.findAllByProps({ testID: 'scm-commit-message' })).toHaveLength(0);
        expect(tree.findAllByProps({ testID: 'scm-commit-submit' })).toHaveLength(0);
        expect(tree.findAllByProps({ testID: 'scm-commit-selection-toggle-src_a.ts' })).toHaveLength(0);
        expect(tree.findAll((node) => typeof node.props?.children === 'string' && String(node.props.children).includes('Enable experimental source control write operations in Settings.'))).toHaveLength(0);
    });

    it('stages a file by updating workspace commit selection (atomic)', async () => {
        workspaceSnapshotMock = createSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        scmWriteEnabledMock = true;

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
            />
        )).tree;

        const row = tree.findByProps({ testID: 'scm-change-row-src_a.ts' });
        await act(async () => {
            row.props.onKeyDown({ key: ' ', preventDefault: vi.fn(), stopPropagation: vi.fn() });
            await Promise.resolve();
        });

        expect(markWorkspaceScmCommitSelectionPathsSpy).toHaveBeenCalledTimes(1);
        const [scopeArg, pathsArg] = markWorkspaceScmCommitSelectionPathsSpy.mock.calls[0]!;
        expect(scopeArg).toMatchObject({ serverId: 'server', machineId: 'm1', rootPath: '/repo' });
        expect(pathsArg).toEqual(['src/a.ts']);
    });

    it.each(['clean', 'unreadable', 'changed'] as const)('keeps a %s folder commit scoped while other changes are pending', async (state) => {
        const base = createMultiFileSnapshot();
        const inside = { ...base.entries[0]!, path: 'designs/pricing/work.json' };
        workspaceSnapshotMock = state === 'changed' ? { ...base, entries: [...base.entries, inside] } : base;
        workspaceSnapshotErrorMock = state === 'unreadable' ? { message: 'Checkout cannot be read', errorCode: 'COMMAND_FAILED' } : null;
        scmCommitStrategySetting = 'git_staging';
        commitSelectionPaths = state === 'changed' ? ['src/a.ts', inside.path] : ['src/a.ts'];
        commitSelectionPatches = [];
        const props = { serverId: 'server', machineId: 'm1', rootPath: '/repo', onOpenFile: () => {} };
        const screen = await renderScreen(<WorkspaceSourceControlView {...props} commitFolder="designs/pricing" />);
        expect(screen.getTextContent()).toContain('designs/pricing');
        if (state === 'unreadable') {
            expect(screen.findByTestId('source-control-unavailable')).toBeTruthy();
            expect(screen.findByTestId('scm-commit-submit')).toBeNull();
        } else {
            if (state === 'clean') expect(screen.getTextContent()).toContain('files.noChanges');
            await act(async () => screen.changeTextByTestId('scm-commit-message', 'Save the Design'));
            const submit = screen.tree.findByProps({ testID: 'scm-commit-submit' });
            expect(submit.props.disabled).toBe(state === 'clean');
            await act(async () => submit.props.onPress());
            if (state === 'changed') {
                expect(machineScmCommitCreateSpy).toHaveBeenCalledWith('m1', expect.objectContaining({
                    scope: { kind: 'paths', include: [inside.path] },
                }), expect.anything());
            }
        }
        expect(machineScmCommitCreateSpy).toHaveBeenCalledTimes(state === 'changed' ? 1 : 0);
    });

    it('clears the folder selection when the person asks for all repository files', async () => {
        const base = createMultiFileSnapshot();
        const inside = { ...base.entries[0]!, path: 'designs/pricing/work.json' };
        workspaceSnapshotMock = { ...base, entries: [...base.entries, inside] };
        commitSelectionPaths = [inside.path];
        const onShowAllChanges = vi.fn();
        const screen = await renderScreen(<WorkspaceSourceControlView serverId="server" machineId="m1"
            rootPath="/repo" onOpenFile={() => {}} commitFolder="designs/pricing" onShowAllChanges={onShowAllChanges} />);
        const allFiles = screen.tree.findAllByProps({ accessibilityLabel: 'files.toolbar.allRepositoryFiles' })
            .find(node => typeof node.props.onPress === 'function');
        expect(allFiles).toBeDefined();
        await act(async () => allFiles?.props.onPress());
        expect(onShowAllChanges).toHaveBeenCalledOnce();
        expect(clearWorkspaceScmCommitSelectionPathsSpy).toHaveBeenCalledOnce();
        expect(clearWorkspaceScmCommitSelectionPatchesSpy).toHaveBeenCalledOnce();
        expect(machineScmCommitCreateSpy).not.toHaveBeenCalled();
    });

    it.each([
        { selectedPaths: [], patches: [] },
        { selectedPaths: [], patches: [{ path: 'src/a.ts', patch: 'selected lines' }] },
        { selectedPaths: ['src/b.ts'], patches: [{ path: 'src/a.ts', patch: 'selected lines' }] },
    ])('submits the atomic commit selection and clears it after success (%j)', async ({ selectedPaths, patches }) => {
        workspaceSnapshotMock = createMultiFileSnapshot();
        commitSelectionPaths = selectedPaths;
        commitSelectionPatches = patches;
        scmCommitStrategySetting = 'atomic';

        const renderResult = await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
            />
        );
        const tree = renderResult.tree;

        const message = tree.findByProps({ testID: 'scm-commit-message' });
        act(() => {
            message.props.onChangeText('Test commit');
        });

        const submit = tree.findByProps({ testID: 'scm-commit-submit' });
        await act(async () => {
            submit.props.onPress();
            await Promise.resolve();
        });

        expect(machineScmCommitCreateSpy).toHaveBeenCalledTimes(1);
        const [machineId, request] = machineScmCommitCreateSpy.mock.calls[0]!;
        expect(machineId).toBe('m1');
        expect(request).toMatchObject({ cwd: '/repo', message: 'Test commit' });
        expect(request.scope).toEqual(selectedPaths.length > 0
            ? { kind: 'paths', include: selectedPaths }
            : patches.length > 0 ? undefined : { kind: 'all-pending' });
        expect(request.patches).toEqual(patches.length > 0 ? patches : undefined);
        expect(refreshSpy).toHaveBeenCalled();
        expect(clearWorkspaceScmCommitSelectionPathsSpy).toHaveBeenCalled();
        expect(clearWorkspaceScmCommitSelectionPatchesSpy).toHaveBeenCalled();
    });

    it('discards a changed file via machine RPC through the overflow menu', async () => {
        workspaceSnapshotMock = createSnapshot();
        commitSelectionPaths = [];
        commitSelectionPatches = [];
        scmCommitStrategySetting = 'atomic';
        scmWriteEnabledMock = true;
        machineScmChangeDiscardSpy.mockClear();

        const tree = (await renderScreen(
            <WorkspaceSourceControlView
                serverId="server"
                machineId="m1"
                rootPath="/repo"
                onOpenFile={() => {}}
            />
        )).tree;

        // Revert now lives in the overflow menu (no inline discard button on the row).
        const overflowMenu = tree
            .findAllByType('ScmChangeOverflowMenu' as never)
            .find((node) => node.props.filePath === 'src/a.ts');
        expect(typeof overflowMenu?.props.onDiscard).toBe('function');

        await act(async () => {
            overflowMenu!.props.onDiscard();
            for (let i = 0; i < 8; i++) {
                await Promise.resolve();
            }
        });

        expect(machineScmChangeDiscardSpy).toHaveBeenCalledTimes(1);
        const firstCall = machineScmChangeDiscardSpy.mock.calls[0];
        expect(firstCall?.[0]).toBe('m1');
        expect(firstCall?.[1]).toMatchObject({
            cwd: '/repo',
            entries: [{ path: 'src/a.ts', kind: 'modified' }],
        });
        expect(refreshSpy).toHaveBeenCalled();
    });
});
