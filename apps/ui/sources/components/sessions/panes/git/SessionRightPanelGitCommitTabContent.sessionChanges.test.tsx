import * as React from 'react';
import { act } from 'react-test-renderer';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmDiffSummaryResultListResponseSchema, ScmDiffSummaryResultSchema, type ScmDiffSummaryResult } from '@happier-dev/protocol/scm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installSessionGitPaneCommonModuleMocks } from './sessionGitPaneTestHelpers';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { createMachineFixture, createSessionFixture, createSessionMessagesFixture, createThemeFixture, createToolCallMessageFixture, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { projectChangedFilesAsScmSnapshot, type ScmFileStatus } from '@/scm/scmStatusFiles';
import { installSessionPaneRuntimeTestHarness, prepareSessionPaneRuntimeForTests } from '../sessionPaneRuntimeTestHarness';
import type { SessionRightPanelGitCommitTabContentProps } from './SessionRightPanelGitCommitTabContent';
import type { SessionRightPanelGitCommitTabProps } from './SessionRightPanelGitCommitTab';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installSessionGitPaneCommonModuleMocks({ storage: async (original) => original() });
await prepareSessionPaneRuntimeForTests();
let savedProposal: ScmDiffSummaryResult | undefined;
const runtime = installSessionPaneRuntimeTestHarness({
    rpc: async (method) => {
        if (method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST) {
            const saved = savedProposal;
            const comparison = saved?.output.comparison;
            return ScmDiffSummaryResultListResponseSchema.parse({ success: true,
                results: saved && comparison ? [{ cwd: '/tmp/repo', sessionId: 's1', resultId: saved.resultId,
                    revision: saved.revision, comparisonId: comparison.id, source: comparison.source, bytes: 100, updatedAtMs: 1 }] : [],
                count: saved ? 1 : 0, bytes: saved ? 100 : 0 });
        }
        if (method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ) return { success: true, result: savedProposal };
        return undefined;
    },
});

beforeEach(() => {
    savedProposal = undefined;
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: runtime.serverId,
        metadata: { path: '/tmp/repo', machineId: 'machine-1', host: 'tester.local' },
    })]);
    storage.getState().applyMachines([createMachineFixture({ storageMode: 'plain', activeAt: Date.now() })],
        true, { sourceServerId: runtime.serverId });
});

function file(fullPath: string): ScmFileStatus {
    const segments = fullPath.split('/');
    return { fullPath, fileName: segments.at(-1) ?? fullPath, filePath: segments.slice(0, -1).join('/'),
        status: 'modified', isIncluded: false, linesAdded: 1, linesRemoved: 1 };
}

function snapshot(paths: readonly string[]) {
    return projectChangedFilesAsScmSnapshot(paths.map(file), { projectKey: 'test-project', rootPath: '/tmp/repo' });
}

function seedTurn(paths: readonly string[]) {
    const message = createToolCallMessageFixture({
        id: 'diff-turn-1', createdAt: 10,
        tool: {
            name: 'Diff', state: 'completed', createdAt: 10, startedAt: 10, completedAt: 11,
            description: null, result: { status: 'completed' },
            input: {
                files: paths.map((path) => ({ file_path: path, change_kind: 'modified',
                    oldText: 'before\n', newText: 'after\n',
                    unified_diff: 'diff --git a/' + path + ' b/' + path + '\n@@ -1 +1 @@\n-before\n+after\n' })),
                _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'CodexDiff',
                    canonicalToolName: 'Diff', sessionChangeScope: 'turn', turnId: 'turn_1', sessionId: 's1',
                    source: 'provider_native', confidence: 'exact', turnStatus: 'completed',
                    seqRange: { startSeqInclusive: 1, endSeqInclusive: 4 } },
            },
        },
    });
    storage.setState({ sessionMessages: { s1: createSessionMessagesFixture({
        messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message }, isLoaded: true,
    }) } });
}

function props(overrides: Partial<SessionRightPanelGitCommitTabContentProps> = {}): SessionRightPanelGitCommitTabContentProps {
    return {
        theme: createThemeFixture(), sessionId: 's1', serverId: runtime.serverId, sessionPath: '/tmp/repo',
        scmSnapshot: snapshot(['src/a.ts']),
        commitSelectionPaths: [], commitSelectionPatches: [], scmCommitStrategy: 'atomic', scmWriteEnabled: true,
        inFlightScmOperation: null, hasGlobalOperationInFlight: false, scmOperationBusy: false,
        scmOperationStatus: null, backendLabel: 'Git', commitActionLabel: 'Commit', hasConflicts: false,
        commitAllowedForComposer: true, commitBlockedMessageForComposer: null, commitWriteEnabled: true,
        commitSelectionUiEnabled: false, commitDraftMessage: '', onCommitDraftMessageChange: vi.fn(),
        onCommitFromMessage: vi.fn(), commitMessageGeneratorEnabled: false,
        onGenerateCommitMessageSuggestion: async () => ({ ok: true, message: '' }),
        onOpenFilesSidebar: vi.fn(), onOpenReviewAllChanges: vi.fn(), onOpenStashDetails: vi.fn(),
        openFileInDetails: vi.fn(), openFileInDetailsPinned: vi.fn(), ...overrides,
    };
}

async function mount(overrides: Partial<SessionRightPanelGitCommitTabContentProps> = {}) {
    const { SessionRightPanelGitCommitTabContent } = await import('./SessionRightPanelGitCommitTabContent');
    const { SessionRightPanelGitCommitTab } = await import('./SessionRightPanelGitCommitTab');
    const input = props(overrides);
    const screen = await renderScreen(<SessionRightPanelGitCommitTabContent {...input} />, { wrapper: runtime.Wrapper });
    const tab = () => screen.findByType(SessionRightPanelGitCommitTab).props as SessionRightPanelGitCommitTabProps;
    const scope = async (mode: 'repository' | 'turn' | 'selected') => {
        await act(async () => { tab().onChangedFilesViewMode?.(mode); });
    };
    return { screen, tab, scope, input, SessionRightPanelGitCommitTabContent };
}

describe('SessionRightPanelGitCommitTabContent', () => {
    it('opens on All changes with this Home’s canonical latest-turn evidence', async () => {
        seedTurn(['src/a.ts']);
        const { screen, tab } = await mount();
        expect(tab().changedFilesViewMode).toBe('repository');
        expect(tab().showTurnViewToggle).toBe(true);
        expect(tab().turnAttributedFiles?.map((entry) => entry.file.fullPath)).toEqual(['src/a.ts']);
        expect(screen.getTextContent()).toContain('a.ts');
    });

    it('opens Review on the scope the button stands beside', async () => {
        seedTurn(['src/a.ts']);
        const { screen, scope, input } = await mount();
        await screen.pressByTestIdAsync('session-rightpanel-git-open-review');
        expect(input.onOpenReviewAllChanges).toHaveBeenLastCalledWith({ kind: 'workingTree' });
        await scope('turn');
        await screen.pressByTestIdAsync('session-rightpanel-git-open-review');
        expect(input.onOpenReviewAllChanges).toHaveBeenLastCalledWith({ kind: 'turnCheckpoint', turnId: 'turn_1' });
    });

    it('opens Review with the selected paths and patch instead of the working tree', async () => {
        const pickedPatch = {
            path: 'src/part.ts',
            patch: 'diff --git a/src/part.ts b/src/part.ts\n--- a/src/part.ts\n+++ b/src/part.ts\n@@ -1 +1 @@\n-before\n+selected\n',
        };
        const changes = snapshot(['src/whole.ts', 'src/part.ts', 'src/new-name.ts', 'src/unselected.ts']);
        const { screen, scope, input } = await mount({
            scmSnapshot: { ...changes, entries: changes.entries.map(entry => entry.path === 'src/new-name.ts'
                ? { ...entry, kind: 'renamed', previousPath: 'src/old-name.ts' } : entry) },
            commitSelectionUiEnabled: true,
            commitSelectionPaths: ['src/whole.ts', 'src/new-name.ts'],
            commitSelectionPatches: [pickedPatch],
        });
        await scope('selected');
        await screen.pressByTestIdAsync('session-rightpanel-git-open-review');
        expect(input.onOpenReviewAllChanges).toHaveBeenLastCalledWith({
            kind: 'workingTree',
            area: 'included',
            commitSelection: { paths: ['src/new-name.ts', 'src/old-name.ts', 'src/whole.ts'], patches: [pickedPatch] },
        });
    });

    it('selects only the Git index when the commit strategy uses staging', async () => {
        const changes = snapshot(['src/staged.ts', 'src/unstaged.ts']);
        const { screen, scope, input } = await mount({
            scmSnapshot: { ...changes, entries: changes.entries.map(entry => entry.path === 'src/staged.ts'
                ? { ...entry, hasIncludedDelta: true, hasPendingDelta: false }
                : entry) },
            scmCommitStrategy: 'git_staging',
            commitSelectionUiEnabled: true,
        });
        await scope('selected');
        await screen.pressByTestIdAsync('session-rightpanel-git-open-review');
        expect(input.onOpenReviewAllChanges).toHaveBeenLastCalledWith({ kind: 'workingTree', area: 'included' });
    });

    it('falls back to repository view when no provider changes can be displayed in a scoped view', async () => {
        seedTurn([]);
        const { tab, scope } = await mount();
        await scope('turn');
        expect(tab().showTurnViewToggle).toBe(false);
        expect(tab().changedFilesViewMode).toBe('repository');
    });

    it('does not attribute another Home’s retained transcript to this pane', async () => {
        seedTurn(['src/a.ts']);
        storage.setState({ sessions: { s1: createSessionFixture({ id: 's1', serverId: 'another-home' }) } });
        const { tab } = await mount();
        expect(tab().showTurnViewToggle).toBe(false);
        expect(tab().turnAttributedFiles).toEqual([]);
        expect(tab().changedFilesViewMode).toBe('repository');
    });

    it('stays on All changes when turn evidence arrives after the first render, and honours a chosen scope', async () => {
        const { tab, scope } = await mount({ scmSnapshot: snapshot(['src/late.ts']) });
        expect(tab().changedFilesViewMode).toBe('repository');
        await act(async () => { seedTurn(['src/late.ts']); });
        expect(tab().changedFilesViewMode).toBe('repository');
        expect(tab().showTurnViewToggle).toBe(true);
        await scope('turn');
        expect(tab().changedFilesViewMode).toBe('turn');
    });

    it('keeps repository view selected after the user explicitly switches away from a scoped view', async () => {
        seedTurn(['src/a.ts']);
        const { tab, scope } = await mount();
        await scope('turn');
        expect(tab().changedFilesViewMode).toBe('turn');
        await scope('repository');
        expect(tab().changedFilesViewMode).toBe('repository');
    });

    it('restores ordinary commit controls after a selected proposal completes with a file left out', async () => {
        const { SPECIMEN_COMPARISON } = await import('@/components/dev/changes/walkthroughSpecimenFixture');
        const { handleEphemeralSocketUpdate } = await import('@/sync/engine/socket/socket');
        const files = [SPECIMEN_COMPARISON.inventory.files[0]!, SPECIMEN_COMPARISON.inventory.files.at(-1)!];
        const comparisonId = 'c'.repeat(64);
        const head = 'a'.repeat(40);
        const changeRefs = files[0]!.occurrences.map(change => change.id);
        const leftOutChangeRefs = files[1]!.occurrences.map(change => change.id);
        const plan = { groups: [{ id: 'g1', message: 'One commit', rationale: '', changeRefs }], leftOutChangeRefs };
        const proposalAt = (revision: number, complete: boolean) => ScmDiffSummaryResultSchema.parse({
            resultId: 'proposal-result', revision, canUndo: false,
            application: { acceptedRevision: 1,
                acceptance: { comparisonId, repositoryRootPath: '/tmp/repo', expectedHeadOid: head, expectedRef: 'refs/heads/main', ...plan },
                status: complete ? 'complete' : 'applying',
                steps: complete ? [{ groupId: 'g1', state: 'published', commitSha: 'b'.repeat(40) }] : [{ groupId: 'g1', state: 'writing' }],
                nextGroupIndex: complete ? 1 : 0, stopAfterCurrent: false },
            output: { success: true, resultId: 'proposal-result', revision, sourceKey: comparisonId,
                metadata: { sourceKey: comparisonId, source: { kind: 'workingTree' } }, requestedOutputs: ['commitPlan'],
                comparison: { id: comparisonId, source: { kind: 'workingTree' }, repository: { rootPath: '/tmp/repo' },
                    endpoints: { before: head }, commitTarget: { headOid: head, ref: 'refs/heads/main' },
                    inventory: { state: 'complete', files, reasons: [] } },
                outputs: { commitPlan: { state: 'complete', value: plan } },
                analysis: { suppliedChangeRefs: [...changeRefs, ...leftOutChangeRefs],
                    analysedChangeRefs: [...changeRefs, ...leftOutChangeRefs], remainingChangeRefs: [] } },
        });
        savedProposal = proposalAt(1, false);
        const onCommitFromMessage = vi.fn(async () => ({ ok: false }));
        const { screen, input, SessionRightPanelGitCommitTabContent } = await mount({
            scmSnapshot: snapshot(files.map(file => file.path)), commitDraftMessage: 'Commit remaining change',
            commitSelectionUiEnabled: true, onOpenCommitPlan: vi.fn(), onCommitFromMessage,
        });
        await vi.waitFor(() => expect(screen.findByTestId('git-proposed-commit:g1')).toBeTruthy());
        await screen.pressByTestIdAsync('git-proposed-commit:g1');
        expect(screen.findByTestId('git-proposed-commit-open')).toBeTruthy();
        expect(screen.findByTestId('scm-commit-submit')).toBeNull();

        savedProposal = proposalAt(2, true);
        await screen.update(<SessionRightPanelGitCommitTabContent {...input} scmSnapshot={snapshot([files[1]!.path])} />);
        await act(async () => handleEphemeralSocketUpdate({ sourceServerId: runtime.serverId,
            update: { type: 'scm-diff-summary-result-updated', machineId: 'machine-1', resultId: 'proposal-result', revision: 2 },
            addActivityUpdate: () => {}, addMachineActivityUpdate: () => {},
            getSessionEncryption: () => null, getSession: () => undefined, applyMessages: () => {},
        }));
        await vi.waitFor(() => expect(screen.findByTestId('git-proposed-commits')).toBeNull());
        expect(screen.findHostByTestId('scm-commit-selection-toggle-yarn.lock')).toBeTruthy();
        await screen.pressByTestIdAsync('scm-commit-submit');
        expect(onCommitFromMessage).toHaveBeenCalledWith('Commit remaining change');
    });

    it('shows every row its commit checkbox as soon as commit selection is available', async () => {
        const { screen, tab } = await mount({ commitSelectionUiEnabled: true });
        expect(tab().selectionModeActive).toBe(true);
        expect(screen.findHostByTestId('scm-commit-selection-toggle-src_a.ts')).toBeTruthy();
    });

    it('exposes selected commit files as a selectable changed-files scope', async () => {
        const { tab, scope } = await mount({ scmSnapshot: snapshot(['src/selected.ts', 'src/unselected.ts']),
            commitSelectionPaths: ['src/selected.ts'], commitSelectionUiEnabled: true });
        expect(tab().showSelectedViewToggle).toBe(true);
        expect(tab().selectedRepositoryChangedFiles?.map((entry) => entry.fullPath)).toEqual(['src/selected.ts']);
        await scope('selected');
        expect(tab().changedFilesViewMode).toBe('selected');
    });

    it('counts and selects only visible repository files, excluding collapsed directory entries', async () => {
        const { tab } = await mount({ scmSnapshot: snapshot(['src/visible.ts', 'src/generated/']),
            commitSelectionPaths: ['src/visible.ts', 'src/generated/'], commitSelectionUiEnabled: true });
        expect(tab().allRepositoryChangedFiles.map((entry) => entry.fullPath)).toEqual(['src/visible.ts']);
        expect(tab().repositorySelectedCount).toBe(1);
        expect(tab().selectedRepositoryChangedFiles?.map((entry) => entry.fullPath)).toEqual(['src/visible.ts']);
    });

    it('selects all files from the current scoped view, excluding historical evidence and directories', async () => {
        seedTurn(['src/turn.ts', 'src/historical.ts', 'src/generated/']);
        const { tab, scope } = await mount({ scmSnapshot: snapshot(['src/turn.ts', 'src/repository.ts', 'src/generated/']),
            commitSelectionUiEnabled: true });
        await scope('turn');
        expect(tab().changedFilesViewMode).toBe('turn');
        await act(async () => { tab().onSelectAll?.(); });
        expect(storage.getState().getSessionProjectScmCommitSelectionPaths('s1', runtime.serverId)).toEqual(['src/turn.ts']);
    });

    it('hides leading changed-file action buttons when write operations are disabled', async () => {
        const { screen, tab } = await mount({ scmWriteEnabled: false, commitSelectionUiEnabled: true });
        expect(tab().renderFileActions?.(file('src/a.ts'))).toBeNull();
        expect(screen.findHostByTestId('scm-commit-selection-toggle-src_a.ts')).toBeNull();
    });

    it('keeps file-open callbacks stable and usable when the mounted commit tab becomes inactive', async () => {
        const openFileInDetails = vi.fn();
        const openFileInDetailsPinned = vi.fn();
        const { screen, tab, input, SessionRightPanelGitCommitTabContent } = await mount({ active: true, openFileInDetails, openFileInDetailsPinned });
        const first = tab();
        await screen.update(<SessionRightPanelGitCommitTabContent {...input} active={false} />);
        const next = tab();
        expect(next.onFilePress).toBe(first.onFilePress);
        expect(next.onFilePressPinned).toBe(first.onFilePressPinned);
        next.onFilePress(file('src/a.ts'));
        next.onFilePressPinned?.(file('src/a.ts'));
        expect(openFileInDetails).toHaveBeenCalledWith('src/a.ts', { kind: 'workingTree' });
        expect(openFileInDetailsPinned).toHaveBeenCalledWith('src/a.ts', { kind: 'workingTree' });
    });
});
