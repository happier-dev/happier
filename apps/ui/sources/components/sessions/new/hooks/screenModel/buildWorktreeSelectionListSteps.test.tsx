import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { installNewSessionScreenModelCommonModuleMocks } from '../newSessionScreenModelTestHelpers';

installNewSessionScreenModelCommonModuleMocks();

type RepoScmBranchServiceMockShape = {
    repoScmBranchService: {
        fetchBranchesForMachinePath: ReturnType<typeof vi.fn>;
        readCachedBranchesForMachinePath: ReturnType<typeof vi.fn>;
    };
};

vi.mock('@/scm/repository/repoScmBranchService', () => {
    const fetchBranchesForMachinePath = vi.fn(async () => []);
    const readCachedBranchesForMachinePath = vi.fn(() => []);
    return {
        repoScmBranchService: {
            fetchBranchesForMachinePath,
            readCachedBranchesForMachinePath,
        },
    } satisfies RepoScmBranchServiceMockShape;
});

import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { synthesizeSelectionListRenderPlan } from '@/components/ui/selectionList/SelectionListRenderPlan';
import { activateSelectionListRow } from '@/components/ui/selectionList/SelectionListRowActivation';
import type { WorktreeCreateSelection } from './buildWorktreeSelectionListSteps';
import {
    renderSelectionListAccessory,
    type SelectionListDynamicSection,
    type SelectionListOption,
    type SelectionListSection,
    type SelectionListStep,
} from '@/components/ui/selectionList';

const TEST_ROW_ICON_COLOR = '#456DEF';
const WORKTREE_NAME_SUGGESTION = 'clever-ocean';

async function readRenderedWorktreeStatusPill(accessory: React.ReactElement): Promise<React.ComponentProps<typeof StatusPill> | undefined> {
    const screen = await renderScreen(accessory);
    try {
        // React Test Renderer erases props at this external query boundary.
        return screen.findAllByType(StatusPill)
            .find(node => node.props.testID === 'worktree-row-status:/repo/.worktrees/feature')?.props as React.ComponentProps<typeof StatusPill> | undefined;
    } finally {
        await screen.unmount();
    }
}

function makeSnapshot(overrides?: Partial<ScmWorkingSnapshot['repo']>): ScmWorkingSnapshot {
    return {
        projectKey: 'test-project',
        fetchedAt: 1_700_000_000_000,
        repo: {
            isRepo: true,
            rootPath: '/repo',
            backendId: 'git',
            mode: '.git',
            worktrees: [
                { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            ],
            ...overrides,
        },
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
    };
}

function findStaticSection(step: SelectionListStep, sectionId: string): SelectionListSection | undefined {
    const section = step.sections.find((candidate) => candidate.id === sectionId);
    return section?.kind === 'static' ? section : undefined;
}

function requireStaticSection(step: SelectionListStep, sectionId: string): SelectionListSection {
    const section = findStaticSection(step, sectionId);
    if (!section) throw new Error(`${sectionId} must be static`);
    return section;
}

function requireOption(section: SelectionListSection, optionId: string): SelectionListOption {
    const option = section.options.find((candidate) => candidate.id === optionId);
    if (!option) throw new Error(`${optionId} option must exist`);
    return option;
}

function requireOpenStep(option: SelectionListOption): SelectionListStep {
    const openStep = option.openStep;
    if (!openStep) throw new Error(`${option.id} must open a SelectionList step`);
    return openStep;
}

/** The "name your worktree" value step pushed when a branch is chosen for a new worktree. */
function requireNameStep(option: SelectionListOption): SelectionListStep {
    const nameStep = requireOpenStep(option);
    if (nameStep.id !== 'worktree-name') throw new Error(`${option.id} must open the worktree-name step`);
    return nameStep;
}

/** The single "use suggested name" row inside the name step. */
function requireSuggestedNameRow(nameStep: SelectionListStep): SelectionListOption {
    const section = nameStep.sections.find((candidate) => candidate.id === 'worktree:name:suggested');
    if (section?.kind !== 'static') throw new Error('name step must expose a static suggested-name section');
    const row = section.options.find((candidate) => candidate.id === 'worktree-name-suggested');
    if (!row) throw new Error('suggested-name row must exist');
    return row;
}

/** The reuse-or-create choice step opened by a branch that already has a worktree. */
function requireReuseOrCreateStep(option: SelectionListOption): SelectionListStep {
    const step = requireOpenStep(option);
    if (step.id !== 'worktree-reuse-or-create') throw new Error(`${option.id} must open the reuse-or-create step`);
    return step;
}

function requireReuseOrCreateRow(option: SelectionListOption, rowId: string): SelectionListOption {
    const section = requireReuseOrCreateStep(option).sections.find((s) => s.id === 'worktree:reuse-or-create');
    if (section?.kind !== 'static') throw new Error('reuse-or-create must expose a static section');
    const row = section.options.find((o) => o.id === rowId);
    if (!row) throw new Error(`${rowId} row must exist`);
    return row;
}

/** The "use existing worktree" row inside the reuse-or-create step. */
function requireReuseExistingRow(option: SelectionListOption): SelectionListOption {
    return requireReuseOrCreateRow(option, 'worktree-reuse-existing');
}

function requireCreateWorktreeStep(rootStep: SelectionListStep): SelectionListStep {
    const quickActions = requireStaticSection(rootStep, 'worktree:quick-actions');
    return requireOpenStep(requireOption(quickActions, 'create_git_worktree'));
}

function requireDynamicSection(step: SelectionListStep, sectionId: string): SelectionListDynamicSection {
    const section = step.sections.find((candidate) => candidate.id === sectionId);
    if (section?.kind !== 'dynamic') throw new Error(`${sectionId} must be dynamic`);
    return section;
}

describe('buildWorktreeSelectionListSteps', () => {
    it('rebinds cached branch reuse and nested creation to the current picker while refreshing', async () => {
        const { buildWorktreeBranchOption, buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const snapshot = makeSnapshot({
            worktrees: [
                { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
            ],
        });
        const retiredSelections: unknown[] = [];
        const currentReuseSelections: Array<{ worktreePath: string; branch: string }> = [];
        const currentCreateSelections: WorktreeCreateSelection[] = [];
        // Produce the cached row through the real branch builder, preserving the
        // old picker's nested steps rather than recreating their shape in a fixture.
        const cachedOptions = [buildWorktreeBranchOption({
            branch: { name: 'feature', type: 'local', isCurrent: false, upstream: null },
            snapshot,
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: 'previous-name',
            onCreateWorktreeWithName: (selection) => retiredSelections.push(selection),
            onReuseExistingWorktreeForBranch: (selection) => retiredSelections.push(selection),
        })];
        const currentStep = requireCreateWorktreeStep(buildWorktreeSelectionListSteps({
            snapshot,
            currentDirPath: '/repo',
            serverId: 'server-a',
            machineId: 'machine-a',
            machinePath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: 'current-name',
            onSelectCurrentDir: () => {},
            onSelectExistingWorktree: () => {},
            onCreateWorktreeWithName: (selection) => currentCreateSelections.push(selection),
            onReuseExistingWorktreeForBranch: (selection) => currentReuseSelections.push(selection),
        }));
        const section = requireDynamicSection(currentStep, 'worktree:branches:local');
        const plan = synthesizeSelectionListRenderPlan({
            sections: currentStep.sections,
            inputValue: '',
            filterQuery: '',
            dynamicSectionStates: new Map([[section.id, {
                status: 'loading',
                options: [],
                lastSuccessOptions: cachedOptions,
                seed: '',
            }]]),
        });
        const branchSection = plan.find((entry) => entry.id === section.id);
        if (!branchSection) throw new Error('cached branch section must remain visible during refresh');
        const branchRow = requireOption(branchSection, 'branch:local:feature');
        const pushedSteps: SelectionListStep[] = [];
        const activate = (option: SelectionListOption) => activateSelectionListRow({
            option,
            onSelect: () => {},
            onPushStep: (step) => pushedSteps.push(step),
        });

        activate(branchRow);
        const choiceStep = pushedSteps[0];
        if (!choiceStep) throw new Error('cached branch must open its reuse-or-create step');
        const choices = requireStaticSection(choiceStep, 'worktree:reuse-or-create');
        activate(requireOption(choices, 'worktree-reuse-existing'));
        activate(requireOption(choices, 'worktree-create-from-branch'));
        const nameStep = pushedSteps[1];
        if (!nameStep) throw new Error('create choice must open its name step');
        activate(requireSuggestedNameRow(nameStep));

        expect(currentReuseSelections).toEqual([{ worktreePath: '/repo/.worktrees/feature', branch: 'feature' }]);
        expect(currentCreateSelections).toEqual([{ baseRef: 'feature', sourceKind: 'local', name: 'current-name', automatic: true }]);
        expect(retiredSelections).toEqual([]);
    });

    it('carries the selected server and Home into branch reads', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const repoScmBranchServiceModule = await import('@/scm/repository/repoScmBranchService');
        const fetchBranches = repoScmBranchServiceModule.repoScmBranchService
            .fetchBranchesForMachinePath as ReturnType<typeof vi.fn>;
        fetchBranches.mockResolvedValueOnce([]);

        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({ rootPath: '~/repo' }),
            currentDirPath: '~/repo',
            serverId: 'server-b',
            machineId: 'machine-a',
            machinePath: '~/repo',
            machineHomeDir: '/Users/server-b',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const createStep = requireCreateWorktreeStep(rootStep);
        const localSection = requireDynamicSection(createStep, 'worktree:branches:local');
        await localSection.resolve('', new AbortController().signal);

        expect(fetchBranches).toHaveBeenCalledWith({
            serverId: 'server-b',
            machineId: 'machine-a',
            path: '~/repo',
            homeDir: '/Users/server-b',
            includeRemotes: false,
        });
    });

    // WF-ACCEPT-1119 item 8: "No worktree" is a choice of where the work runs, not an Action, and its folder
    // reads relative to the Machine's home like every other path in the picker.
    it('lists No worktree as an unheaded choice whose folder reads from home', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const build = (currentDirPath: string) => buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(), currentDirPath, rowIconColor: TEST_ROW_ICON_COLOR, machineId: 'machine-1',
            machinePath: '/home/alice/repo', machineHomeDir: '/home/alice', onSelectCurrentDir: vi.fn(), onSelectExistingWorktree: vi.fn(),
        });
        const home = requireStaticSection(build('/home/alice'), 'worktree:quick-actions');
        expect(home.title).toBeUndefined();
        expect(requireOption(home, 'current_path').subtitle).toBe('~');
        expect(requireOption(requireStaticSection(build('/home/alice/repo'), 'worktree:quick-actions'), 'current_path').subtitle).toBe('~/repo');
    });

    it('exposes a root step with quick-actions, an existing-worktrees section, and a create-worktree drilldown', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const onSelectCurrentDir = vi.fn();
        const onSelectExistingWorktree = vi.fn();
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/release', branch: 'release', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo/packages/app',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir,
            onSelectExistingWorktree,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        expect(rootStep.id).toBe('worktree-root');
        // First section: quick actions (use-current-dir + create-new-worktree drill-down).
        const sectionIds = rootStep.sections.map((s) => s.id);
        expect(sectionIds).toContain('worktree:quick-actions');
        expect(sectionIds).toContain('worktree:existing');

        const quickActions = requireStaticSection(rootStep, 'worktree:quick-actions');
        const optionIds = quickActions.options.map((o) => o.id);
        expect(optionIds).toEqual(expect.arrayContaining(['current_path', 'create_git_worktree']));

        const currentDirOption = requireOption(quickActions, 'current_path');
        expect(currentDirOption?.onSelect).toBeTypeOf('function');
        currentDirOption?.onSelect?.();
        expect(onSelectCurrentDir).toHaveBeenCalledTimes(1);

        const createWorktreeOption = requireOption(quickActions, 'create_git_worktree');
        expect(createWorktreeOption?.openStep).toBeDefined();
        expect(createWorktreeOption?.openStep?.id).toBe('worktree-create');

        const existingWorktrees = requireStaticSection(rootStep, 'worktree:existing');
        const existingIds = existingWorktrees.options.map((o) => o.id);
        // The current-dir worktree is the main root; the OTHER worktree should be listed.
        expect(existingIds).toContain('checkout:/repo/.worktrees/release');

        const releaseOption = requireOption(existingWorktrees, 'checkout:/repo/.worktrees/release');
        releaseOption?.onSelect?.();
        expect(onSelectExistingWorktree).toHaveBeenCalledWith('/repo/.worktrees/release');
    });

    it('surfaces a selected "New worktree: <name>" row at the very top when a creation is pending', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const onSelectPendingWorktree = vi.fn();
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            pendingWorktreeName: 'clever-cloud',
            onSelectPendingWorktree,
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        // The pending row is the FIRST section so it sits at the top of the list.
        expect(rootStep.sections[0]?.id).toBe('worktree:pending');
        const pendingSection = requireStaticSection(rootStep, 'worktree:pending');
        const pendingRow = requireOption(pendingSection, 'pending_git_worktree');
        expect(pendingRow.label).toContain('clever-cloud');
        // With no base ref the subtitle is the predicted on-disk location alone,
        // derived from the shared `.dev/worktree/<name>` convention + repo root.
        expect(pendingRow.subtitle).toBe('/repo/.dev/worktree/clever-cloud');
        pendingRow.onSelect?.();
        expect(onSelectPendingWorktree).toHaveBeenCalled();
    });

    it('threads the base branch + predicted worktree path into the pending row subtitle', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            pendingWorktreeName: 'clever-cloud',
            pendingWorktreeBaseRef: 'main',
            onSelectPendingWorktree: vi.fn(),
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const pendingSection = requireStaticSection(rootStep, 'worktree:pending');
        const pendingRow = requireOption(pendingSection, 'pending_git_worktree');
        // The subtitle threads the base branch + the predicted on-disk location
        // (from the shared convention) into the localized "From <branch> · <path>"
        // template — verified through the string-shaped translation mock used by product tests.
        expect(pendingRow.subtitle).toBe(
            'newSession.checkout.pendingWorktreeSubtitle(branch=main,path=/repo/.dev/worktree/clever-cloud)',
        );
    });

    it('omits the pending row when no worktree creation is pending', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        expect(rootStep.sections.find((section) => section.id === 'worktree:pending')).toBeUndefined();
        expect(rootStep.sections[0]?.id).toBe('worktree:quick-actions');
    });

    it('routes branch selection through the reuse callback when a worktree already exists for the branch', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');

        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        const createStep = requireCreateWorktreeStep(rootStep);
        expect(createStep.sections).toBeDefined();

        // Find a dynamic section that resolves branches. We assert: when buildBranchOption (or
        // synthesised option for a branch already on a worktree) is invoked, onSelect routes to
        // the reuse callback.
        const branchesSection = createStep.sections.find((s) => s.id === 'worktree:branches:local' || s.id === 'worktree:branches');
        expect(branchesSection).toBeDefined();
        expect(branchesSection?.kind).toBe('dynamic');

        // The builder exposes a `buildBranchOption` helper that callers can use to test the
        // reuse-vs-create routing without invoking the live resolver.
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const reuseOption = buildWorktreeBranchOption({
            branch: { name: 'feature/auth', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        requireReuseExistingRow(reuseOption).onSelect?.();
        expect(onReuseExistingWorktreeForBranch).toHaveBeenCalledWith({
            worktreePath: '/repo/.worktrees/feature-auth',
            branch: 'feature/auth',
        });
        expect(onCreateWorktreeWithName).not.toHaveBeenCalled();
    });

    it('lets a branch with an existing worktree create a new worktree from that branch instead of reusing', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'feature/auth', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        const createFromBranch = requireReuseOrCreateRow(option, 'worktree-create-from-branch');
        const nameStep = requireOpenStep(createFromBranch);
        expect(nameStep.id).toBe('worktree-name');
        nameStep.onCommitInputValue?.('feature-auth-dup');
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'feature/auth',
            sourceKind: 'local',
            name: 'feature-auth-dup',
        });
        expect(onReuseExistingWorktreeForBranch).not.toHaveBeenCalled();
    });

    describe('a branch no worktree has checked out', () => {
        const buildNameStep = async (branch: { name: string; type: 'local' | 'remote' }, head = 'main') => {
            const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
            const onCreateWorktreeWithName = vi.fn();
            const option = buildWorktreeBranchOption({
                branch: { ...branch, upstream: null },
                snapshot: makeSnapshot({ worktrees: [{ path: '/repo', branch: head, isCurrent: true, isMain: true }] }),
                currentDirPath: '/repo',
                rowIconColor: TEST_ROW_ICON_COLOR,
                worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
                onCreateWorktreeWithName,
                onReuseExistingWorktreeForBranch: vi.fn(),
            });
            const nameStep = requireNameStep(option);
            const rows = nameStep.sections.flatMap((section) => (section.kind === 'static' ? section.options : []));
            return { nameStep, onCreateWorktreeWithName, useBranchRow: rows.find((row) => row.id === 'worktree-use-branch') };
        };
        // "--" is a valid branch name that the sanitizer for new names would change.
        const opensBranch = { baseRef: 'feature/my--branch', sourceKind: 'local', name: 'feature/my--branch', branchMode: 'existing' };

        it('can be opened itself, by its row or by typing its exact name', async () => {
            const { nameStep, onCreateWorktreeWithName, useBranchRow } = await buildNameStep({ name: 'feature/my--branch', type: 'local' });
            useBranchRow?.onSelect?.();
            nameStep.onCommitInputValue?.(' feature/my--branch ');
            nameStep.buildInputRow?.('feature/my--branch')?.onSelect?.();
            expect(onCreateWorktreeWithName.mock.calls).toEqual([[opensBranch], [opensBranch], [opensBranch]]);

            nameStep.onCommitInputValue?.('another');
            expect(onCreateWorktreeWithName).toHaveBeenLastCalledWith({ baseRef: 'feature/my--branch', sourceKind: 'local', name: 'another' });
        });

        it.each([
            ['the checked-out branch', { name: 'main', type: 'local' as const }],
            ['a remote branch', { name: 'origin/feature', type: 'remote' as const }],
        ])('is not offered for %s', async (_case, branch) => {
            expect((await buildNameStep(branch)).useBranchRow).toBeUndefined();
        });
    });

    it('flags a branch that has a worktree with a badge AND keeps the chevron (it navigates to reuse-or-create)', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const option = buildWorktreeBranchOption({
            branch: { name: 'feature/auth', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        // The row carries a "has worktree" badge (rightAccessory) AND navigates to
        // the reuse-or-create choice step — so the chevron MUST stay visible
        // alongside the badge (the badge alone read as a terminal "open it" action).
        expect(option.rightAccessory).toBeDefined();
        expect(option.keepChevronWithAccessory).toBe(true);
        expect(requireOpenStep(option).id).toBe('worktree-reuse-or-create');
    });

    it('makes the empty input row a prompt and the typed row a sanitized create, with input-driven default focus', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'feature/new', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [{ path: '/repo', branch: 'main', isCurrent: true, isMain: true }],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const nameStep = requireNameStep(option);
        expect(nameStep.buildInputRow).toBeTypeOf('function');
        // The input is the candidate NAME, not a search query: rows are not
        // filtered by it, and default focus follows the input — the suggested
        // row while empty, the live "create" row once the user types.
        expect(nameStep.disableInputFilter).toBe(true);
        expect(nameStep.resolveDefaultFocusedOptionId?.('')).toBe('worktree-name-suggested');
        expect(nameStep.resolveDefaultFocusedOptionId?.('   ')).toBe('worktree-name-suggested');
        expect(nameStep.resolveDefaultFocusedOptionId?.('feat')).toBe('worktree-name-create');

        // Empty input → the row is a PROMPT, not a commit: it carries
        // `requiresInputValue` (SelectionList focuses + shakes the input) and has
        // NO onSelect, so activating it must NOT silently create the suggestion.
        const emptyRow = nameStep.buildInputRow!('   ');
        expect(emptyRow).not.toBeNull();
        expect(emptyRow!.disabled).not.toBe(true);
        expect(emptyRow!.requiresInputValue).toBe(true);
        expect(emptyRow!.onSelect).toBeUndefined();
        expect(onCreateWorktreeWithName).not.toHaveBeenCalled();

        // Typing → the SAME row transforms into a sanitized "create" row whose
        // activation creates the custom-named worktree (no requiresInputValue).
        const createRow = nameStep.buildInputRow!('My Fix!!');
        expect(createRow).not.toBeNull();
        expect(createRow!.id).toBe(emptyRow!.id);
        expect(createRow!.label).not.toBe(emptyRow!.label);
        expect(createRow!.requiresInputValue).not.toBe(true);
        createRow!.onSelect?.();
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'feature/new',
            sourceKind: 'local',
            name: 'My-Fix!!',
        });

        // The suggested section holds only the suggestion (no disabled filler).
        const suggestedSection = nameStep.sections.find((s) => s.id === 'worktree:name:suggested');
        expect(suggestedSection?.kind).toBe('static');
        if (suggestedSection?.kind === 'static') {
            expect(suggestedSection.options.some((o) => o.disabled === true)).toBe(false);
        }
    });

    it('routes branch selection through the create callback when no worktree exists for the branch yet', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'feature/new', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        // Choosing a branch with no existing worktree opens the value-mode
        // "name your worktree" step rather than creating immediately.
        expect(option.onSelect).toBeUndefined();
        const nameStep = requireNameStep(option);
        expect(nameStep.inputMode).toBe('value');
        nameStep.onCommitInputValue?.('my-feature');
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'feature/new',
            sourceKind: 'local',
            name: 'my-feature',
        });
        expect(onReuseExistingWorktreeForBranch).not.toHaveBeenCalled();
    });

    it('falls back to the suggested name when the name step is committed empty', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'feature/new', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [{ path: '/repo', branch: 'main', isCurrent: true, isMain: true }],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const nameStep = requireNameStep(option);
        // Empty input commits the generated suggestion.
        nameStep.onCommitInputValue?.('   ');
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'feature/new',
            sourceKind: 'local',
            name: WORKTREE_NAME_SUGGESTION,
            automatic: true,
        });

        // The suggested-name row commits the suggestion directly (mobile/tap path).
        onCreateWorktreeWithName.mockClear();
        requireSuggestedNameRow(nameStep).onSelect?.();
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'feature/new',
            sourceKind: 'local',
            name: WORKTREE_NAME_SUGGESTION,
            automatic: true,
        });
    });

    it('sanitizes a typed worktree name into a git-safe ref before creating', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'main', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [{ path: '/repo', branch: 'main', isCurrent: true, isMain: true }],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        requireNameStep(option).onCommitInputValue?.('  My Fix!!  ');
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'main',
            sourceKind: 'local',
            name: 'My-Fix!!',
        });
    });

    it.each([
        ['HEAD', WORKTREE_NAME_SUGGESTION],
        ['feature/HEAD', 'feature/HEAD'],
        ['refs/heads/HEAD', 'refs/heads/HEAD'],
    ])('settles a worktree name of %s before starting the checkout', async (input, name) => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const option = buildWorktreeBranchOption({
            branch: { name: 'main', type: 'local', upstream: null },
            snapshot: makeSnapshot({ worktrees: [{ path: '/repo', branch: 'main', isCurrent: true, isMain: true }] }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        requireNameStep(option).onCommitInputValue?.(input);
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({ baseRef: 'main', sourceKind: 'local', name });
    });

    it('resolves worktree status variants from changeCount and lastActivityAt', async () => {
        const { resolveWorktreeStatusVariant } = await import('./worktreeExistingOptions');
        const now = 1_700_000_000_000;
        const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

        expect(resolveWorktreeStatusVariant({ changeCount: undefined, lastActivityAt: undefined, nowMs: now })).toBeNull();
        expect(resolveWorktreeStatusVariant({ changeCount: 3, lastActivityAt: now, nowMs: now })).toBe('dirty');
        expect(resolveWorktreeStatusVariant({ changeCount: 0, lastActivityAt: now - sevenDaysMs - 1, nowMs: now })).toBe('stale');
        expect(resolveWorktreeStatusVariant({ changeCount: 0, lastActivityAt: now, nowMs: now })).toBe('clean');
        expect(resolveWorktreeStatusVariant({ changeCount: 0, lastActivityAt: undefined, nowMs: now })).toBe('clean');
    });

    // ---- R10: Blocker 1 — canonical path normalization in current/reuse detection ----

    it('R10: treats trailing-slash variants of currentDirPath as the same worktree (suppresses self-row)', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    // Same path as currentDirPath but with a trailing separator — must still be elided.
                    { path: '/repo/.worktrees/feature/', branch: 'feature', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo/.worktrees/feature',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const existing = rootStep.sections.find((s) => s.id === 'worktree:existing');
        // The trailing-slash worktree IS the current dir, so the entire existing-worktrees section
        // should be omitted (the only entry would have been suppressed).
        expect(existing).toBeUndefined();
    });

    it('R10: treats backslash-separator paths as equivalent to forward-slash (Windows-style match)', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                rootPath: 'C:/Users/foo',
                worktrees: [
                    { path: 'C:/Users/foo', branch: 'main', isCurrent: true, isMain: true },
                    { path: 'C:\\Users\\foo\\.worktrees\\feature', branch: 'feature', isCurrent: false },
                ],
            }),
            currentDirPath: 'C:/Users/foo/.worktrees/feature',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: 'C:/Users/foo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        // The backslash worktree resolves to the same canonical path as currentDirPath, so the
        // existing-worktrees section must be omitted.
        const existing = rootStep.sections.find((s) => s.id === 'worktree:existing');
        expect(existing).toBeUndefined();
    });

    it('R10: expands tilde currentDirPath against machineHomeDir for self-row suppression', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/Users/leeroy/foo', branch: 'feature', isCurrent: false },
                ],
            }),
            // Tilde-form input matches the absolute worktree path once expanded.
            currentDirPath: '~/foo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineHomeDir: '/Users/leeroy',
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const existing = rootStep.sections.find((s) => s.id === 'worktree:existing');
        // /Users/leeroy/foo === ~/foo (after expansion), so this worktree should be suppressed.
        expect(existing).toBeUndefined();
    });

    it('R10: branch row routes to reuse only when the existing worktree is not the canonical current dir', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        // Existing worktree path differs from currentDirPath only by trailing slash & separator.
        // Canonically they ARE the same dir, so we must NOT route to reuse.
        const option = buildWorktreeBranchOption({
            branch: { name: 'feature/auth', type: 'local', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature/', branch: 'feature/auth', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo/.worktrees/feature',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        expect(onReuseExistingWorktreeForBranch).not.toHaveBeenCalled();
        expect(option.onSelect).toBeUndefined();
        requireNameStep(option).onCommitInputValue?.('feat');
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'feature/auth',
            sourceKind: 'local',
            name: 'feat',
        });
    });

    // ---- R10: Blocker 2 — dirty-status pill must not duplicate the count ----

    it('R10: dirty worktree row passes count alone (no count duplication via the localized label)', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    {
                        path: '/repo/.worktrees/feature',
                        branch: 'feature',
                        isCurrent: false,
                        changeCount: 3,
                        lastActivityAt: 1_700_000_000_000,
                    },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const existing = rootStep.sections.find((s) => s.id === 'worktree:existing');
        if (existing?.kind !== 'static') throw new Error('existing must be static');
        const row = existing.options.find((o) => o.id === 'checkout:/repo/.worktrees/feature');
        expect(row).toBeDefined();
        const accessory = row!.rightAccessory as React.ReactElement;
        const pillProps = await readRenderedWorktreeStatusPill(accessory);
        expect(pillProps).toBeDefined();
        // Blocker 2: count must be passed (so the pill prints it via tabular nums), and the
        // label must be a SHORT singular/plural suffix only — never the same localized string
        // that already embeds the count (otherwise the pill renders "3 3 changes").
        expect(pillProps!.count).toBe(3);
        // Assert the suffix key (not the legacy count-embedding key) and the pluralization count.
        expect(pillProps!.label).toBe('newSession.worktree.statusPill.changesSuffix(count=3)');
    });

    // ---- Per-row icon contracts ----

    function getIconProps(option: SelectionListOption): { name?: string; color?: string; size?: number } | null {
        const icon = renderSelectionListAccessory(option.icon);
        if (icon === undefined || icon === null) return null;
        if (!React.isValidElement(icon)) return null;
        return icon.props as { name?: string; color?: string; size?: number };
    }

    it('RUX-6: assigns a folder icon to the "use current directory" quick action', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const quickActions = requireStaticSection(rootStep, 'worktree:quick-actions');
        const currentDirOption = requireOption(quickActions, 'current_path');
        const iconProps = getIconProps(currentDirOption);
        expect(iconProps).not.toBeNull();
        expect(iconProps!.name).toBe('folder');
        expect(iconProps!.color).toBe(TEST_ROW_ICON_COLOR);
    });

    it('RUX-6: assigns an add icon to the "create new worktree from..." quick action', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const quickActions = requireStaticSection(rootStep, 'worktree:quick-actions');
        const createOption = requireOption(quickActions, 'create_git_worktree');
        const iconProps = getIconProps(createOption);
        expect(iconProps).not.toBeNull();
        expect(iconProps!.name).toBe('plus-circle');
        expect(iconProps!.color).toBe(TEST_ROW_ICON_COLOR);
    });

    it('RUX-6: assigns a git-network icon to each existing worktree row', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/release', branch: 'release', isCurrent: false },
                    { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const existing = requireStaticSection(rootStep, 'worktree:existing');
        for (const option of existing.options) {
            const iconProps = getIconProps(option);
            expect(iconProps).not.toBeNull();
            expect(iconProps!.name).toBe('graph');
            expect(iconProps!.color).toBe(TEST_ROW_ICON_COLOR);
        }
    });

    it('RUX-6: assigns a git-branch icon to each branch row in the create-worktree drilldown', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const option = buildWorktreeBranchOption({
            branch: { name: 'feature/new', type: 'local', upstream: null },
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const iconProps = getIconProps(option);
        expect(iconProps).not.toBeNull();
        expect(iconProps!.name).toBe('git-branch');
        expect(iconProps!.color).toBe(TEST_ROW_ICON_COLOR);
    });

    it('RUX-6: also assigns git-branch icon to remote branch rows', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const option = buildWorktreeBranchOption({
            branch: { name: 'origin/main', type: 'remote', upstream: null },
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const iconProps = getIconProps(option);
        expect(iconProps).not.toBeNull();
        expect(iconProps!.name).toBe('git-branch');
        expect(iconProps!.color).toBe(TEST_ROW_ICON_COLOR);
    });

    // ---- F5: remote branch rows reuse existing local worktree on canonical branch name ----

    it('F5: remote row "origin/feature" routes to reuse when a local worktree exists on "feature"', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'origin/feature', type: 'remote', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
                ],
                remotes: [
                    { name: 'origin', fetchUrl: 'git@example.com:repo.git' },
                ],
            }),
            currentDirPath: '/repo',
            remoteNames: ['origin'],
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        requireReuseExistingRow(option).onSelect?.();
        expect(onReuseExistingWorktreeForBranch).toHaveBeenCalledWith({
            worktreePath: '/repo/.worktrees/feature',
            branch: 'feature',
        });
        expect(onCreateWorktreeWithName).not.toHaveBeenCalled();
    });

    it('F5: remote row from a non-origin remote ("upstream/feature") routes to reuse against local "feature"', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'upstream/feature', type: 'remote', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
                ],
                remotes: [
                    { name: 'origin', fetchUrl: 'git@example.com:repo.git' },
                    { name: 'upstream', fetchUrl: 'git@example.com:upstream.git' },
                ],
            }),
            currentDirPath: '/repo',
            remoteNames: ['origin', 'upstream'],
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        requireReuseExistingRow(option).onSelect?.();
        expect(onReuseExistingWorktreeForBranch).toHaveBeenCalledWith({
            worktreePath: '/repo/.worktrees/feature',
            branch: 'feature',
        });
        expect(onCreateWorktreeWithName).not.toHaveBeenCalled();
    });

    it('F5: remote row "origin/feature/login" (slashed branch) routes to reuse against local "feature/login"', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'origin/feature/login', type: 'remote', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature-login', branch: 'feature/login', isCurrent: false },
                ],
                remotes: [
                    { name: 'origin', fetchUrl: 'git@example.com:repo.git' },
                ],
            }),
            currentDirPath: '/repo',
            remoteNames: ['origin'],
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        requireReuseExistingRow(option).onSelect?.();
        expect(onReuseExistingWorktreeForBranch).toHaveBeenCalledWith({
            worktreePath: '/repo/.worktrees/feature-login',
            branch: 'feature/login',
        });
        expect(onCreateWorktreeWithName).not.toHaveBeenCalled();
    });

    it('does not offer another branch\'s worktree to a local branch whose name starts like a remote', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'origin/fix', type: 'local', isCurrent: false, upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/fix', branch: 'fix', isCurrent: false },
                ],
                remotes: [
                    { name: 'origin', fetchUrl: 'git@example.com:repo.git' },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        expect(option.openStep).toMatchObject({ id: 'worktree-name' });
    });

    it('F5: remote row "origin/bar" with no matching local worktree routes to create (no false-positive reuse)', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'origin/bar', type: 'remote', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
                ],
                remotes: [
                    { name: 'origin', fetchUrl: 'git@example.com:repo.git' },
                ],
            }),
            currentDirPath: '/repo',
            remoteNames: ['origin'],
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        expect(onReuseExistingWorktreeForBranch).not.toHaveBeenCalled();
        expect(option.onSelect).toBeUndefined();
        requireNameStep(option).onCommitInputValue?.('bar-wt');
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'origin/bar',
            sourceKind: 'remote',
            name: 'bar-wt',
        });
    });

    // ---- RV-10 / F4: worktree branch dynamic sections must declare virtualization: 'auto' ----

    it("RV-10/F4: local + remote branch dynamic sections both declare virtualization: 'auto'", async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const quickActions = rootStep.sections.find((s) => s.id === 'worktree:quick-actions');
        if (quickActions?.kind !== 'static') throw new Error('quick-actions must be static');
        const createOption = quickActions.options.find((o) => o.id === 'create_git_worktree');
        const createStep = createOption?.openStep;
        expect(createStep).toBeDefined();
        const sections = createStep!.sections;
        const localSection = sections.find((s) => s.id === 'worktree:branches:local');
        const remoteSection = sections.find((s) => s.id === 'worktree:branches:remote');
        expect(localSection).toBeDefined();
        expect(remoteSection).toBeDefined();
        // Plan §1.12 + §0.5 require both sections to opt into 'auto' virtualization since
        // branch lists routinely exceed the 50-row threshold (large repos can have 100s of branches).
        expect((localSection as { virtualization?: string }).virtualization).toBe('auto');
        expect((remoteSection as { virtualization?: string }).virtualization).toBe('auto');
    });

    it('keeps first-load branch sections visible with skeletons so the drilldown body does not collapse', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const createStep = requireCreateWorktreeStep(rootStep);
        const localSection = requireDynamicSection(createStep, 'worktree:branches:local');
        const remoteSection = requireDynamicSection(createStep, 'worktree:branches:remote');

        expect(localSection.showSkeletonsOnFirstLoad).toBe(true);
        expect(remoteSection.showSkeletonsOnFirstLoad).toBe(true);
    });

    it('puts the main-worktree branch first, then the current branch, while preserving the remaining order', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const repoScmBranchServiceModule = await import('@/scm/repository/repoScmBranchService');
        (repoScmBranchServiceModule.repoScmBranchService.fetchBranchesForMachinePath as ReturnType<typeof vi.fn>)
            .mockResolvedValue([
                { name: 'codex/a', type: 'local', isCurrent: false, upstream: null },
                { name: 'codex/b', type: 'local', isCurrent: false, upstream: null },
                { name: 'dev', type: 'local', isCurrent: false, upstream: 'origin/dev' },
                { name: 'scratch', type: 'local', isCurrent: true, upstream: null },
                { name: 'release', type: 'local', isCurrent: false, upstream: null },
            ]);

        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'dev', isCurrent: false, isMain: true },
                    { path: '/tmp/scratch', branch: 'scratch', isCurrent: true, isMain: false },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const localSection = requireDynamicSection(
            requireCreateWorktreeStep(rootStep),
            'worktree:branches:local',
        );
        const result = await localSection.resolve('', new AbortController().signal);

        expect(result.options.map((option) => option.label)).toEqual([
            'dev',
            'scratch',
            'codex/a',
            'codex/b',
            'release',
        ]);
    });

    // ---- RV-10 / F5: origin fallback when snapshot has no remotes listed ----

    it("RV-10/F5: defaults to 'origin' when snapshot has empty remotes", async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();
        const fetchBranchesForMachinePath = vi.fn(async () => [
            { name: 'origin/feature', type: 'remote', upstream: null },
        ]);
        const repoScmBranchServiceModule = await import('@/scm/repository/repoScmBranchService');
        (repoScmBranchServiceModule.repoScmBranchService.fetchBranchesForMachinePath as ReturnType<typeof vi.fn>)
            .mockImplementation(fetchBranchesForMachinePath);

        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
                ],
                // The defining condition: snapshot has NO remotes populated yet
                // (offline boot / partial fetch / fresh clone). Without the 'origin'
                // default, `origin/feature` cannot be canonicalized to `feature`,
                // and the row would route to create instead of reuse.
                remotes: [],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        const createStep = requireCreateWorktreeStep(rootStep);
        const remoteSection = requireDynamicSection(createStep, 'worktree:branches:remote');

        const ac = new AbortController();
        const result = await remoteSection.resolve('', ac.signal);
        expect(result.options.length).toBe(1);
        expect(result.options[0]?.openStep).toBeUndefined();
        expect(result.options[0]?.onSelect).toBeUndefined();
        const projectedOptions = remoteSection.projectOptions?.(result.options) ?? result.options;
        requireReuseExistingRow(projectedOptions[0]!).onSelect?.();
        expect(onReuseExistingWorktreeForBranch).toHaveBeenCalledWith({
            worktreePath: '/repo/.worktrees/feature',
            branch: 'feature',
        });
        expect(onCreateWorktreeWithName).not.toHaveBeenCalled();
    });

    it("RV-10/F5: defaults to 'origin' when snapshot.repo.remotes is undefined (schema permits omission)", async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();
        const fetchBranchesForMachinePath = vi.fn(async () => [
            { name: 'origin/feature', type: 'remote', upstream: null },
        ]);
        const repoScmBranchServiceModule = await import('@/scm/repository/repoScmBranchService');
        (repoScmBranchServiceModule.repoScmBranchService.fetchBranchesForMachinePath as ReturnType<typeof vi.fn>)
            .mockImplementation(fetchBranchesForMachinePath);

        // Build a snapshot without the optional `remotes` key.
        const snapshot: ScmWorkingSnapshot = {
            projectKey: 'test-project',
            fetchedAt: 1_700_000_000_000,
            repo: {
                isRepo: true,
                rootPath: '/repo',
                backendId: 'git',
                mode: '.git',
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
                ],
                // remotes intentionally omitted
            },
            branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
            hasConflicts: false,
            entries: [],
            totals: {
                includedFiles: 0,
                pendingFiles: 0,
                untrackedFiles: 0,
                includedAdded: 0,
                includedRemoved: 0,
                pendingAdded: 0,
                pendingRemoved: 0,
            },
        };

        const rootStep = buildWorktreeSelectionListSteps({
            snapshot,
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        const createStep = requireCreateWorktreeStep(rootStep);
        const remoteSection = requireDynamicSection(createStep, 'worktree:branches:remote');

        const ac = new AbortController();
        const result = await remoteSection.resolve('', ac.signal);
        expect(result.options.length).toBe(1);
        const projectedOptions = remoteSection.projectOptions?.(result.options) ?? result.options;
        requireReuseExistingRow(projectedOptions[0]!).onSelect?.();
        expect(onReuseExistingWorktreeForBranch).toHaveBeenCalledWith({
            worktreePath: '/repo/.worktrees/feature',
            branch: 'feature',
        });
        expect(onCreateWorktreeWithName).not.toHaveBeenCalled();
    });

    it('F5: a remote row whose canonical name matches the current dir worktree does NOT route to reuse (avoid self-row)', async () => {
        const { buildWorktreeBranchOption } = await import('./buildWorktreeSelectionListSteps');
        const onCreateWorktreeWithName = vi.fn();
        const onReuseExistingWorktreeForBranch = vi.fn();

        const option = buildWorktreeBranchOption({
            branch: { name: 'origin/feature', type: 'remote', upstream: null },
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/feature', branch: 'feature', isCurrent: false },
                ],
                remotes: [
                    { name: 'origin', fetchUrl: 'git@example.com:repo.git' },
                ],
            }),
            // currentDirPath IS the local feature worktree → reuse must NOT fire.
            currentDirPath: '/repo/.worktrees/feature',
            remoteNames: ['origin'],
            rowIconColor: TEST_ROW_ICON_COLOR,
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName,
            onReuseExistingWorktreeForBranch,
        });

        expect(onReuseExistingWorktreeForBranch).not.toHaveBeenCalled();
        expect(option.onSelect).toBeUndefined();
        requireNameStep(option).onCommitInputValue?.('feature-wt');
        expect(onCreateWorktreeWithName).toHaveBeenCalledWith({
            baseRef: 'origin/feature',
            sourceKind: 'remote',
            name: 'feature-wt',
        });
    });

    // ---- FR3-6: branch dynamic sections must declare resolverKey scoped to (machineId + canonical machinePath) ----

    it('FR3-6: local + remote branch dynamic sections expose a resolverKey scoped to machineId + canonical machinePath', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');

        const stepForMachineA = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-a',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const createStepA = requireCreateWorktreeStep(stepForMachineA);
        const localA = requireDynamicSection(createStepA, 'worktree:branches:local');
        const remoteA = requireDynamicSection(createStepA, 'worktree:branches:remote');
        expect(typeof localA.resolverKey).toBe('string');
        expect(typeof remoteA.resolverKey).toBe('string');
        expect((localA.resolverKey ?? '').length).toBeGreaterThan(0);
        // Both sections should be scoped to the same (machine, repo) identity.
        expect(localA.resolverKey).toBe(remoteA.resolverKey);
        // The key must include the machine id so a machine swap invalidates the cache.
        expect(localA.resolverKey).toContain('machine-a');

        // Switching machine id MUST yield a different resolverKey so the
        // cross-mount cache in useSelectionListDynamicSections.ts is
        // partitioned per machine.
        const stepForMachineB = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-b',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const createStepB = requireCreateWorktreeStep(stepForMachineB);
        const localB = requireDynamicSection(createStepB, 'worktree:branches:local');
        expect(localB.resolverKey).not.toBe(localA.resolverKey);
        expect(localB.resolverKey).toContain('machine-b');
    });

    it('FR3-6: resolverKey changes when machinePath changes (different repo on same machine)', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');

        const stepForRepoA = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo-a',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo-a',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const stepForRepoB = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo-b',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo-b',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const getLocalResolverKey = (rootStep: SelectionListStep): string | undefined => {
            const createStep = requireCreateWorktreeStep(rootStep);
            return requireDynamicSection(createStep, 'worktree:branches:local').resolverKey;
        };
        const keyA = getLocalResolverKey(stepForRepoA);
        const keyB = getLocalResolverKey(stepForRepoB);
        expect(keyA).toBeDefined();
        expect(keyB).toBeDefined();
        expect(keyA).not.toBe(keyB);
    });

    it('FR3-6: resolverKey is canonicalized — trailing-slash + separator variants of machinePath produce the same key', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');

        const getLocalResolverKey = (machinePath: string): string | undefined => {
            const rootStep = buildWorktreeSelectionListSteps({
                snapshot: makeSnapshot(),
                currentDirPath: '/repo',
                rowIconColor: TEST_ROW_ICON_COLOR,
                machineId: 'machine-1',
                machinePath,
                onSelectCurrentDir: vi.fn(),
                onSelectExistingWorktree: vi.fn(),
                worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
                onReuseExistingWorktreeForBranch: vi.fn(),
            });
            const createStep = requireCreateWorktreeStep(rootStep);
            return requireDynamicSection(createStep, 'worktree:branches:local').resolverKey;
        };
        // Same logical repo under different surface representations — canonical
        // form must collapse them to a single cache key.
        const baseline = getLocalResolverKey('/repo/foo');
        const trailingSlash = getLocalResolverKey('/repo/foo/');
        expect(baseline).toBeDefined();
        expect(trailingSlash).toBe(baseline);
    });

    // ---- FR4-5: status pill must be hidden when changeCount is unknown (porcelain failed) ----

    it('FR4-5: omits the status pill entirely when changeCount is undefined, even if lastActivityAt is known', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    {
                        path: '/repo/.worktrees/feature',
                        branch: 'feature',
                        isCurrent: false,
                        // porcelain failed → changeCount undefined
                        changeCount: undefined,
                        // git log succeeded → lastActivityAt known
                        lastActivityAt: 1_700_000_000_000,
                    },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const existing = rootStep.sections.find((s) => s.id === 'worktree:existing');
        if (existing?.kind !== 'static') throw new Error('existing must be static');
        const row = existing.options.find((o) => o.id === 'checkout:/repo/.worktrees/feature');
        const accessory = row?.rightAccessory as React.ReactElement;
        // The age accessory (RelativeTimeText) MAY still render because age is independent of porcelain.
        // But the status pill MUST NOT render — clean/stale is meaningless if changeCount is unknown.
        const statusPill = await readRenderedWorktreeStatusPill(accessory);
        expect(statusPill).toBeUndefined();
    });

    it('FR4-5: status pill is hidden when BOTH changeCount and lastActivityAt are unknown (existing back-compat)', async () => {
        const { resolveWorktreeStatusVariant } = await import('./worktreeExistingOptions');
        expect(resolveWorktreeStatusVariant({ changeCount: undefined, lastActivityAt: undefined, nowMs: 0 })).toBeNull();
    });

    it('FR4-5: status pill is still rendered when changeCount is known but lastActivityAt is undefined', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    {
                        path: '/repo/.worktrees/feature',
                        branch: 'feature',
                        isCurrent: false,
                        changeCount: 0,
                        lastActivityAt: undefined,
                    },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const existing = rootStep.sections.find((s) => s.id === 'worktree:existing');
        if (existing?.kind !== 'static') throw new Error('existing must be static');
        const row = existing.options.find((o) => o.id === 'checkout:/repo/.worktrees/feature');
        const accessory = row?.rightAccessory as React.ReactElement;
        const statusPill = await readRenderedWorktreeStatusPill(accessory);
        // changeCount IS known (0 = clean) so the pill should render.
        expect(statusPill).toBeDefined();
    });

    // ---- FR4-8: branch dynamic sections must have `seedFromInput: () => ''` so resolver is stable ----

    it('FR4-8: local + remote branch dynamic sections expose seedFromInput returning a stable empty seed', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const createStep = requireCreateWorktreeStep(rootStep);
        const localSection = requireDynamicSection(createStep, 'worktree:branches:local');
        const remoteSection = requireDynamicSection(createStep, 'worktree:branches:remote');
        expect(localSection.seedFromInput).toBeTypeOf('function');
        expect(remoteSection.seedFromInput).toBeTypeOf('function');
        // Stable: every keystroke value must collapse to the same seed so the resolver fires once.
        expect(localSection.seedFromInput!('')).toBe(localSection.seedFromInput!('main'));
        expect(localSection.seedFromInput!('foo')).toBe(localSection.seedFromInput!('bar'));
        expect(remoteSection.seedFromInput!('foo')).toBe(remoteSection.seedFromInput!(''));
    });

    // ---- FR4-10: status pill must render `{count} {suffix}` (suffix has no embedded number) ----

    it('FR4-10: dirty pill passes a suffix label whose translator params do not include the count in the string', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    {
                        path: '/repo/.worktrees/feature',
                        branch: 'feature',
                        isCurrent: false,
                        changeCount: 7,
                        lastActivityAt: 1_700_000_000_000,
                    },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });

        const existing = rootStep.sections.find((s) => s.id === 'worktree:existing');
        if (existing?.kind !== 'static') throw new Error('existing must be static');
        const row = existing.options.find((o) => o.id === 'checkout:/repo/.worktrees/feature');
        const accessory = row!.rightAccessory as React.ReactElement;
        const pillProps = await readRenderedWorktreeStatusPill(accessory);
        expect(pillProps).toBeDefined();
        expect(pillProps!.count).toBe(7);

        // Resolve the actual English translation via the real `t()` to assert the suffix
        // does not embed the count. The translator mock returns `{ key, params }` only;
        // we re-evaluate the key against the canonical English entry directly.
        const { en } = await import('@/text/translations/en');
        const enFn = (en.newSession as { worktree: { statusPill: { changesSuffix: (p: { count: number }) => string } } })
            .worktree.statusPill.changesSuffix;
        const singular = enFn({ count: 1 });
        const plural = enFn({ count: 7 });
        // The suffix MUST NOT include the number itself (StatusPill renders count separately).
        expect(singular).not.toMatch(/\d/);
        expect(plural).not.toMatch(/\d/);
        expect(singular).toBe('change');
        expect(plural).toBe('changes');
    });

    it('FR3-6: resolverKey falls back to a stable "no-machine" marker when machineId is null', async () => {
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: null,
            machinePath: null,
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const createStep = requireCreateWorktreeStep(rootStep);
        const local = requireDynamicSection(createStep, 'worktree:branches:local');
        expect(local.resolverKey).toBe('no-machine');
    });
});

describe('buildWorktreeSelectionListSteps workflow scope (a workflow\'s workspace choices)', () => {
    type WorkflowScope = NonNullable<Parameters<typeof import('./buildWorktreeSelectionListSteps').buildWorktreeSelectionListSteps>[0]['workflowScope']>;
    function build(workflowScope: WorkflowScope) {
        return import('./buildWorktreeSelectionListSteps').then(({ buildWorktreeSelectionListSteps }) => buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot({
                worktrees: [
                    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
                    { path: '/repo/.worktrees/release', branch: 'release', isCurrent: false },
                ],
            }),
            currentDirPath: '/repo',
            rowIconColor: TEST_ROW_ICON_COLOR,
            machineId: 'machine-1',
            machinePath: '/repo',
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            workflowScope,
        }));
    }

    it('selects a per-run new worktree directly, without the branch and name steps', async () => {
        const newWorktree = vi.fn();
        const rootStep = await build({ newWorktree: { onSelect: newWorktree } });
        const quickActions = requireStaticSection(rootStep, 'worktree:quick-actions');
        expect(quickActions.options.map((option) => option.id)).toEqual(['current_path', 'create_git_worktree']);
        const row = requireOption(quickActions, 'create_git_worktree');
        expect(row.openStep).toBeUndefined();
        row.onSelect?.();
        expect(newWorktree).toHaveBeenCalledTimes(1);
        // Existing checkouts stay offered, and a workflow has no step rows.
        expect(requireStaticSection(rootStep, 'worktree:existing').options.map((option) => option.id)).toContain('checkout:/repo/.worktrees/release');
        expect(rootStep.sections.find((section) => section.id === 'worktree:step-scope')).toBeUndefined();
    });

    it('leads a step with "Same as the workflow" and "Where a step left it"', async () => {
        const sameAsWorkflow = vi.fn();
        const fromCause = vi.fn();
        const rootStep = await build({ newWorktree: { onSelect: vi.fn() }, step: {
            sameAsWorkflow: { subtitle: 'Project folder', onSelect: sameAsWorkflow },
            fromSteps: [{ blockId: 'cause', optionId: 'workspace_from_step:cause', label: 'Find the cause', onSelect: fromCause }],
        } });

        expect(rootStep.sections[0]?.id).toBe('worktree:step-scope');
        const scope = requireStaticSection(rootStep, 'worktree:step-scope');
        expect(scope.options.map((option) => option.id)).toEqual(['workspace_same_as_workflow', 'workspace_from_step:cause']);
        const same = requireOption(scope, 'workspace_same_as_workflow');
        expect(same.subtitle).toBe('Project folder');
        same.onSelect?.();
        expect(sameAsWorkflow).toHaveBeenCalledTimes(1);
        const fromStep = requireOption(scope, 'workspace_from_step:cause');
        expect(fromStep.subtitle).toBe('Find the cause');
        fromStep.onSelect?.();
        expect(fromCause).toHaveBeenCalledTimes(1);
    });

    it('lists several earlier steps one level down, each selecting its own folder', async () => {
        const fromCause = vi.fn();
        const fromFix = vi.fn();
        const rootStep = await build({ newWorktree: { onSelect: vi.fn() }, step: {
            sameAsWorkflow: { subtitle: 'New worktree', onSelect: vi.fn() },
            fromSteps: [
                { blockId: 'cause', optionId: 'workspace_from_step:cause', label: 'Find the cause', onSelect: fromCause },
                { blockId: 'fix', optionId: 'workspace_from_step:fix', label: 'Check the fix', onSelect: fromFix },
            ],
        } });
        const scope = requireStaticSection(rootStep, 'worktree:step-scope');
        const steps = requireOpenStep(requireOption(scope, 'workspace_from_step'));
        const rows = steps.sections.flatMap((section) => section.kind === 'static' ? section.options : []);
        expect(rows.map((row) => [row.id, row.label])).toEqual([
            ['workspace_from_step:cause', 'Find the cause'],
            ['workspace_from_step:fix', 'Check the fix'],
        ]);
        rows[1]?.onSelect?.();
        expect(fromFix).toHaveBeenCalledTimes(1);
        expect(fromCause).not.toHaveBeenCalled();
    });

    it('offers a step no other checkout: it works in the workflow\'s folder, a new worktree or a step\'s folder', async () => {
        const rootStep = await build({ newWorktree: { onSelect: vi.fn() }, step: {
            sameAsWorkflow: { subtitle: 'Project folder', onSelect: vi.fn() }, fromSteps: [] } });
        // A step's workspace names no path of its own, so another existing checkout is not a step choice.
        expect(rootStep.sections.find((section) => section.id === 'worktree:existing')).toBeUndefined();
        expect(requireStaticSection(rootStep, 'worktree:quick-actions').options.map((option) => option.id))
            .toEqual(['current_path', 'create_git_worktree']);
    });

    it('offers only "Same as the workflow" when no earlier step leaves a folder', async () => {
        const rootStep = await build({ newWorktree: { onSelect: vi.fn() }, step: {
            sameAsWorkflow: { subtitle: 'Project folder', onSelect: vi.fn() }, fromSteps: [] } });
        expect(requireStaticSection(rootStep, 'worktree:step-scope').options.map((option) => option.id)).toEqual(['workspace_same_as_workflow']);
    });
});

// D6-5 (UISYS-MACH-D6-1214): the picker's chosen row (`current_path`) belongs to its root step. The branch step opened from
// it lists no such row, so its own first row must be active, or Enter does nothing there.
describe('New worktree opened from the checkout picker', () => {
    it.each(['arrow keys', 'typing', 'click'])('starts on the first branch when opened by %s, and Enter goes on to the name step', async (how) => {
        const { act } = await import('react-test-renderer');
        const { repoScmBranchService } = await import('@/scm/repository/repoScmBranchService');
        (repoScmBranchService.fetchBranchesForMachinePath as ReturnType<typeof vi.fn>).mockResolvedValue([
            { name: 'main', type: 'local', upstream: null, isCurrent: true },
            { name: 'feature', type: 'local', upstream: null },
        ]);
        const { buildWorktreeSelectionListSteps } = await import('./buildWorktreeSelectionListSteps');
        const { SelectionList } = await import('@/components/ui/selectionList/SelectionList');
        const rootStep = buildWorktreeSelectionListSteps({
            snapshot: makeSnapshot(),
            currentDirPath: '/repo',
            machineId: `machine-opened-by-${how}`,
            machinePath: '/repo',
            machineHomeDir: null,
            machinePlatform: null,
            rowIconColor: TEST_ROW_ICON_COLOR,
            onSelectCurrentDir: vi.fn(),
            onSelectExistingWorktree: vi.fn(),
            worktreeNameSuggestion: WORKTREE_NAME_SUGGESTION,
            pendingWorktreeName: null,
            pendingWorktreeBaseRef: null,
            onSelectPendingWorktree: vi.fn(),
            onCreateWorktreeWithName: vi.fn(),
            onReuseExistingWorktreeForBranch: vi.fn(),
        });
        const screen = await renderScreen(
            <SelectionList
                rootStep={rootStep}
                selectedOptionId="current_path"
                onSelect={vi.fn()}
                onRequestClose={vi.fn()}
                keyboardHintsEnabled={false}
                disableTransitions
                testID="sl"
            />,
        );
        const nodeWith = (testID: string, handler: string) => (
            screen.findAllByTestId(testID).find((node) => typeof node.props?.[handler] === 'function')!
        );
        const activeRow = () => screen.findAllByTestId('sl:header')
            .map((node) => node.props?.activeDescendantId).find((value) => typeof value === 'string');
        const press = (key: string) => act(async () => {
            nodeWith('sl:header', 'onKeyPress').props.onKeyPress({
                key, nativeEvent: { key }, preventDefault: () => {}, stopPropagation: () => {},
            });
        });

        if (how === 'arrow keys') {
            await press('ArrowDown');
            await press('Enter');
        } else if (how === 'typing') {
            const label = rootStep.sections.flatMap((section) => (section.kind === 'static' ? section.options : []))
                .find((option) => option.id === 'create_git_worktree')!.label;
            await act(async () => { nodeWith('sl:header', 'onChangeText').props.onChangeText(label); });
            await press('Enter');
        } else {
            await act(async () => { nodeWith('sl:worktree-root:option:create_git_worktree', 'onPress').props.onPress(); });
        }
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findAllByTestId('sl:worktree-create:option:branch:local:main').length).toBeGreaterThan(0);
        });

        expect(activeRow()).toBe('sl:worktree-create:option:branch:local:main');
        await press('Enter');
        expect(activeRow()).toContain('worktree-name');
    });
});
