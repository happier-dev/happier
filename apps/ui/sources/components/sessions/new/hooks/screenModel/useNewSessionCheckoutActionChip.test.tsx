import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScmPullRequestGetResponseSchema, ScmPullRequestPrepareWorktreeResponseSchema } from '@happier-dev/protocol/scm';

import type {
    AgentInputExtraActionChip,
    AgentInputExtraActionChipRenderContext,
} from '@/components/sessions/agentInput/agentInputContracts';
import type {
    SelectionListOption,
    SelectionListStep,
} from '@/components/ui/selectionList';
import { renderScreen } from '@/dev/testkit';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

import {
    findCheckoutChipOptionFromChip,
    getCheckoutChipRootStepFromChip,
    getCheckoutChipSectionOptionsFromChip,
    getCheckoutChipStaticSectionFromChip,
} from '../__tests__/checkoutChipSelectors';
import type { NewSessionCheckoutChipModel } from '../../modules/newSessionCheckoutChipModel';
import { installNewSessionScreenModelCommonModuleMocks } from '../newSessionScreenModelTestHelpers';
import type {
    useNewSessionCheckoutActionChip as useNewSessionCheckoutActionChipType,
} from './useNewSessionCheckoutActionChip';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

installNewSessionScreenModelCommonModuleMocks();

const pullRequestBoundary = vi.hoisted(() => ({ read: vi.fn(), execute: vi.fn() }));
const branchList = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/scm/machineScm', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/scm/machineScm')>(),
    machineScmPullRequestGet: pullRequestBoundary.read,
    machineScmBranchList: branchList,
}));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...original,
        createFrontDoorActionExecute: (executor?: Parameters<typeof original.createFrontDoorActionExecute>[0],
            options?: Parameters<typeof original.createFrontDoorActionExecute>[1]) =>
            original.createFrontDoorActionExecute(executor ?? { execute: pullRequestBoundary.execute }, options),
    };
});
const useCheckoutChipForReview = (await import('./useNewSessionCheckoutActionChip')).useNewSessionCheckoutActionChip;

type UseNewSessionCheckoutActionChipParams = Parameters<typeof useNewSessionCheckoutActionChipType>[0];

const DEFAULT_WORKTREES: NonNullable<ScmWorkingSnapshot['repo']['worktrees']> = [
    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
    { path: '/repo/.worktrees/release', branch: 'release', isCurrent: false },
];

function makeSnapshot(
    worktrees: NonNullable<ScmWorkingSnapshot['repo']['worktrees']> = DEFAULT_WORKTREES,
    overrides: Partial<ScmWorkingSnapshot['repo']> = {},
): ScmWorkingSnapshot {
    return {
        projectKey: 'project:/repo',
        fetchedAt: 1_700_000_000_000,
        repo: {
            isRepo: true,
            rootPath: '/repo',
            backendId: 'git',
            mode: '.git',
            worktrees,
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

function makeCheckoutChipModel(
    options: NewSessionCheckoutChipModel['options'] = [
        { id: 'current_path', kind: 'current_path', path: '/repo/packages/app' },
        { id: 'create_git_worktree', kind: 'create_git_worktree' },
        {
            id: 'checkout:/repo/.worktrees/release',
            kind: 'linked_checkout',
            path: '/repo/.worktrees/release',
            displayName: 'release',
            gitBranch: 'release',
            checkoutKind: 'git_worktree',
        },
    ],
    selectedOptionId: NewSessionCheckoutChipModel['selectedOptionId'] = 'current_path',
): NewSessionCheckoutChipModel {
    return { selectedOptionId, options };
}

function createStateSetter<T>(): React.Dispatch<React.SetStateAction<T>> {
    const setter: React.Dispatch<React.SetStateAction<T>> = vi.fn();
    return setter;
}

function makeDefaultParams(
    overrides: Partial<UseNewSessionCheckoutActionChipParams> = {},
): UseNewSessionCheckoutActionChipParams {
    return {
        repoScmSnapshot: makeSnapshot(),
        checkoutChipModel: makeCheckoutChipModel(),
        checkoutPickerOpen: true,
        setCheckoutPickerOpen: createStateSetter<boolean>(),
        checkoutCreationDraft: null,
        selectedMachineId: 'machine-1',
        selectedPath: '/repo/packages/app',
        setSelectedPath: createStateSetter<string>(),
        setCheckoutCreationDraft: createStateSetter(),
        pendingGitWorktreeBaseRefRef: { current: null },
        pendingGitWorktreeSourceKindRef: { current: 'current' },
        router: { push: vi.fn() },
        ...overrides,
    };
}

async function renderCheckoutChip(
    overrides: Partial<UseNewSessionCheckoutActionChipParams> = {},
    warmedHook?: typeof useNewSessionCheckoutActionChipType,
): Promise<AgentInputExtraActionChip | null> {
    const useCheckoutChip = warmedHook ?? (await import('./useNewSessionCheckoutActionChip')).useNewSessionCheckoutActionChip;

    let chip: AgentInputExtraActionChip | null = null;
    function Probe() {
        chip = useCheckoutChip(makeDefaultParams(overrides));
        return null;
    }

    await renderScreen(<Probe />);
    return chip;
}

async function verifyPullRequestReview() {
    const reference = { url: 'https://github.com/acme/payments/pull/42' };
    const target = { scope: { serverId: 'home', accountId: 'account' }, machineId: 'payments-machine',
        path: '/saved/payments', reference, label: '#42' };
    const select = vi.fn();
    pullRequestBoundary.read.mockResolvedValue(ScmPullRequestGetResponseSchema.parse({
        success: true,
        pullRequest: {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            number: 42, title: 'Handle retries', url: reference.url, baseBranch: 'main', headBranch: 'fix-retries', state: 'open',
        },
    }));
    pullRequestBoundary.execute.mockResolvedValue({ ok: true, result: ScmPullRequestPrepareWorktreeResponseSchema.parse({
        success: true, targetPath: '/saved/payments-review',
    }) });
    const chip = await renderCheckoutChip({ repoScmSnapshot: null, pullRequestReview: target, onPullRequestCheckout: select }, useCheckoutChipForReview);
    expect(pullRequestBoundary.read).not.toHaveBeenCalled();
    expect(chip).not.toBeNull();
    const section = getCheckoutChipRootStepFromChip(chip)?.sections.find(section => section.kind === 'dynamic');
    expect(section?.kind).toBe('dynamic');
    if (section?.kind !== 'dynamic') throw new Error('Missing pull request detail step');
    const resolved = await section.resolve('', new AbortController().signal);
    expect(pullRequestBoundary.read).toHaveBeenCalledWith(target.machineId, { cwd: target.path, prReference: reference },
        expect.objectContaining({ serverId: 'home', accountId: 'account' }));
    expect(pullRequestBoundary.execute).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    const [option] = resolved.options;
    expect(option?.label).toContain('Handle retries');
    await option?.onSelect?.();
    expect(pullRequestBoundary.execute).toHaveBeenCalledExactlyOnceWith('scm.pullRequest.prepareWorktree',
        { cwd: target.path, sourcePath: target.path, prReference: reference, mode: 'worktree' },
        expect.objectContaining({ serverId: 'home', expectedAccountId: 'account',
            externalActionTarget: { kind: 'machine', machineId: target.machineId } }));
    expect(select).toHaveBeenCalledExactlyOnceWith(target.machineId, '/saved/payments-review');
}

function makeChipRenderContext(): AgentInputExtraActionChipRenderContext {
    return {
        chipStyle: () => ({}),
        showLabel: true,
        iconColor: '#000000',
        textStyle: {},
        countTextStyle: {},
        chipAnchorRef: React.createRef<unknown>(),
        popoverAnchorRef: React.createRef<unknown>(),
    };
}

function expectDrillDownOption(option: SelectionListOption | undefined): SelectionListStep {
    expect(option).toBeDefined();
    if (!option || !('openStep' in option) || option.openStep === undefined) {
        throw new Error('Expected a drill-down SelectionList option');
    }
    return option.openStep;
}

function getOptionIconColor(option: SelectionListOption | undefined): unknown {
    if (!option || !React.isValidElement<{ color?: string }>(option.icon)) {
        return undefined;
    }
    return option.icon.props.color;
}

describe('useNewSessionCheckoutActionChip', () => {
    beforeEach(() => {
        installNewSessionScreenModelCommonModuleMocks();
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('reviews the exact pull request in the checkout chooser and prepares it only on confirmation', verifyPullRequestReview);

    it('uses the checkout draft owner for the same-folder one-tap worktree action', async () => {
        const quickCreateWorktreeRef: React.MutableRefObject<(() => void) | null> = { current: null };
        const setCheckoutCreationDraft = vi.fn();
        await renderCheckoutChip({ quickCreateWorktreeRef, setCheckoutCreationDraft, selectedPath: '/repo' });
        expect(quickCreateWorktreeRef.current).toBeTypeOf('function');
        await act(async () => quickCreateWorktreeRef.current?.());
        expect(setCheckoutCreationDraft).toHaveBeenCalledOnce();
        const update = setCheckoutCreationDraft.mock.calls[0]?.[0] as (current: null) => unknown;
        expect(update(null)).toMatchObject({ kind: 'git_worktree', baseRef: null, branchMode: 'new', automatic: true });
    });

    it('emits a SelectionList collapsedOptionsPopover routing the worktree picker through presentation: list', async () => {
        const setSelectedPath = vi.fn();
        const setCheckoutCreationDraft = vi.fn();
        const setCheckoutPickerOpen = vi.fn();

        const chip = await renderCheckoutChip({
            setSelectedPath,
            setCheckoutCreationDraft,
            setCheckoutPickerOpen,
        });

        expect(chip).not.toBeNull();
        expect(chip?.collapsedOptionsPopover?.presentation).toBe('list');
        expect(chip?.collapsedOptionsPopover?.heightBehavior).toBe('stabilizedContentHeight');
        const rootStep = getCheckoutChipRootStepFromChip(chip);
        expect(rootStep?.id).toBe('worktree-root');

        const quickActionsSection = getCheckoutChipStaticSectionFromChip(chip, 'worktree:quick-actions');
        expect(quickActionsSection).toBeDefined();
        const currentPathOption = findCheckoutChipOptionFromChip(chip, 'worktree:quick-actions', 'current_path');
        expect(currentPathOption).toBeDefined();

        const existingIds = getCheckoutChipSectionOptionsFromChip(chip, 'worktree:existing')
            .map((option) => option.id);
        expect(existingIds).toContain('checkout:/repo/.worktrees/release');

        await act(async () => {
            currentPathOption?.onSelect?.();
        });

        expect(setCheckoutCreationDraft).toHaveBeenCalledWith(null, { machineId: 'machine-1', path: '/repo/packages/app' });
        expect(setSelectedPath).toHaveBeenCalledWith('/repo/packages/app');
        expect(setCheckoutPickerOpen).toHaveBeenCalledWith(false);
    });

    it('keeps the worktree action for the canonical qualified first-party Git backend identity', async () => {
        const chip = await renderCheckoutChip({
            repoScmSnapshot: makeSnapshot(DEFAULT_WORKTREES, {
                backendId: 'happier.scm.backend.git/git',
            }),
        });

        expect(chip).not.toBeNull();
    });

    it('keeps worktree popover height intent platform-agnostic so the shared popover wrapper owns native sizing', async () => {
        vi.doMock('@/components/ui/selectionList', async (importOriginal) => {
            const actual = await importOriginal<typeof import('@/components/ui/selectionList')>();
            return {
                ...actual,
                resolvePopoverSelectionListHeightBehavior: () => 'measuredToMaxHeight',
            };
        });
        vi.resetModules();

        try {
            const chip = await renderCheckoutChip();

            expect(chip?.collapsedOptionsPopover?.heightBehavior).toBe('stabilizedContentHeight');
        } finally {
            vi.doUnmock('@/components/ui/selectionList');
        }
    });

    it('routes an existing-worktree selection back through setSelectedPath and closes the popover', async () => {
        const setSelectedPath = vi.fn();
        const setCheckoutCreationDraft = vi.fn();
        const setCheckoutPickerOpen = vi.fn();

        const chip = await renderCheckoutChip({
            repoScmSnapshot: makeSnapshot(DEFAULT_WORKTREES),
            checkoutChipModel: makeCheckoutChipModel([
                { id: 'current_path', kind: 'current_path', path: '/repo' },
                { id: 'create_git_worktree', kind: 'create_git_worktree' },
                {
                    id: 'checkout:/repo/.worktrees/release',
                    kind: 'linked_checkout',
                    path: '/repo/.worktrees/release',
                    displayName: 'release',
                    gitBranch: 'release',
                    checkoutKind: 'git_worktree',
                },
            ]),
            selectedPath: '/repo',
            setSelectedPath,
            setCheckoutCreationDraft,
            setCheckoutPickerOpen,
        });

        const releaseOption = findCheckoutChipOptionFromChip(chip, 'worktree:existing', 'checkout:/repo/.worktrees/release');

        await act(async () => {
            releaseOption?.onSelect?.();
        });

        expect(setSelectedPath).toHaveBeenCalledWith('/repo/.worktrees/release');
        expect(setCheckoutCreationDraft).toHaveBeenCalledWith(null, { machineId: 'machine-1', path: '/repo/.worktrees/release' });
        expect(setCheckoutPickerOpen).toHaveBeenCalledWith(false);
    });

    it('sends the branch chosen from New Worktree with the suggested name', async () => {
        branchList.mockResolvedValueOnce({ success: true, branches: [{ name: 'walk', type: 'local', upstream: null }] });
        const setCheckoutCreationDraft = vi.fn();
        const chip = await renderCheckoutChip({
            setCheckoutCreationDraft,
            repoScmSnapshot: makeSnapshot([
                { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            ]),
            checkoutChipModel: makeCheckoutChipModel([
                { id: 'current_path', kind: 'current_path', path: '/repo' },
                { id: 'create_git_worktree', kind: 'create_git_worktree' },
            ]),
            selectedPath: '/repo',
        });

        const createStep = expectDrillDownOption(
            findCheckoutChipOptionFromChip(chip, 'worktree:quick-actions', 'create_git_worktree'),
        );
        expect(createStep.id).toBe('worktree-create');
        const sectionIds = createStep.sections.map((section) => section.id);
        expect(sectionIds).toContain('worktree:branches:local');
        expect(sectionIds).toContain('worktree:branches:remote');

        const local = createStep.sections.find(section => section.id === 'worktree:branches:local');
        if (local?.kind !== 'dynamic') throw new Error('Missing local branches');
        const { options } = await local.resolve('', new AbortController().signal);
        const nameStep = expectDrillDownOption(local.projectOptions?.(options).find(option => option.label === 'walk'));
        const suggested = nameStep.sections.flatMap(section => section.kind === 'static' ? section.options : [])
            .find(option => option.id === 'worktree-name-suggested');
        await act(async () => suggested?.onSelect?.());

        expect(setCheckoutCreationDraft).toHaveBeenCalledOnce();
        const checkoutCreation = setCheckoutCreationDraft.mock.calls[0]?.[0](null);
        const { prepareComposerTaskStartV1 } = await import('../../prepareComposerTaskStart');
        const execute = vi.fn(async () => ({ ok: true as const, result: { status: 'unavailable' } }));
        await prepareComposerTaskStartV1({
            entryRef: { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task',
                collisionScope: 'account:owner', entryId: 'task-1' },
            accountId: 'owner', checkoutCreation, execute,
        });
        expect(execute).toHaveBeenCalledWith('tasks.internal.read', expect.objectContaining({
            start: { base: { kind: 'branch', ref: 'walk' } },
        }));
    });

    it('themes worktree picker row icons from the effective Unistyles theme', async () => {
        // This suite's shared hoisted mock is already instantiated by earlier tests; use the
        // canonical factory directly for this one isolated effective-theme override.
        vi.doMock('react-native-unistyles', async () => {
            const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
            return createUnistylesMock({
                theme: { colors: { text: { tertiary: '#123ABC' } } },
            });
        });
        vi.resetModules();

        const chip = await renderCheckoutChip({
            repoScmSnapshot: makeSnapshot(DEFAULT_WORKTREES),
            checkoutChipModel: makeCheckoutChipModel([
                { id: 'current_path', kind: 'current_path', path: '/repo' },
                { id: 'create_git_worktree', kind: 'create_git_worktree' },
            ]),
            selectedPath: '/repo',
        });

        const currentPathOption = findCheckoutChipOptionFromChip(chip, 'worktree:quick-actions', 'current_path');
        const releaseOption = findCheckoutChipOptionFromChip(chip, 'worktree:existing', 'checkout:/repo/.worktrees/release');

        expect(getOptionIconColor(currentPathOption)).toBe('#123ABC');
        expect(getOptionIconColor(releaseOption)).toBe('#123ABC');
    });

    it('keeps a closed checkout model stable across retained and presented time', async () => {
        const { useNewSessionCheckoutActionChip } = await import('./useNewSessionCheckoutActionChip');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-12T00:00:00.000Z'));
        const params = makeDefaultParams({ checkoutPickerOpen: false });
        const roots: (SelectionListStep | undefined)[] = [];
        function Probe() {
            roots.push(getCheckoutChipRootStepFromChip(useNewSessionCheckoutActionChip(params)));
            return null;
        }
        const tree = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}><Probe /></PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(tree(false));
        try {
            const before = roots.length;
            const held = roots.at(-1);
            await act(async () => { vi.advanceTimersByTime(180_000); });
            expect(roots.length - before).toBe(0);
            expect(roots.at(-1)).toBe(held);
            await act(async () => screen.update(tree(true)));
            expect(roots.at(-1)).toBe(held);
            const visible = roots.length;
            await act(async () => { vi.advanceTimersByTime(60_000); });
            expect(roots.length - visible).toBe(0);
            expect(roots.at(-1)?.id).toBe(held?.id);
        } finally { await act(async () => screen.unmount()); vi.useRealTimers(); }
    });

    it('threads machineHomeDir through to buildWorktreeSelectionListSteps so tilde worktree paths match the absolute current dir', async () => {
        // Two worktrees: the "current" worktree is recorded with a tilde path (~/repo) by SCM
        // while the new-session screen tracks the canonicalized absolute path. Without
        // machineHomeDir threading, the builder cannot canonicalize ~/repo and would render the
        // current worktree as a row in the existing-worktree section. With machineHomeDir, it
        // suppresses the row.
        const chip = await renderCheckoutChip({
            repoScmSnapshot: makeSnapshot([
                { path: '~/repo', branch: 'main', isCurrent: false, isMain: false },
                { path: '/Users/leeroy/repo/.worktrees/release', branch: 'release', isCurrent: false },
            ], { rootPath: '/Users/leeroy/repo' }),
            checkoutChipModel: makeCheckoutChipModel([
                { id: 'current_path', kind: 'current_path', path: '/Users/leeroy/repo' },
                { id: 'create_git_worktree', kind: 'create_git_worktree' },
            ]),
            checkoutPickerOpen: false,
            selectedPath: '/Users/leeroy/repo',
            machineHomeDir: '/Users/leeroy',
        });

        const ids = getCheckoutChipSectionOptionsFromChip(chip, 'worktree:existing')
            .map((option) => option.id);
        // ~/repo (the canonical current dir under tilde) must be suppressed; only the release row remains.
        expect(ids).not.toContain('checkout:~/repo');
        expect(ids).toContain('checkout:/Users/leeroy/repo/.worktrees/release');
    });

    it('selects a "New worktree: <name>" pending row at the top when a creation draft is set', async () => {
        const chip = await renderCheckoutChip({
            repoScmSnapshot: makeSnapshot([
                { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            ]),
            checkoutChipModel: makeCheckoutChipModel([
                { id: 'current_path', kind: 'current_path', path: '/repo' },
                { id: 'create_git_worktree', kind: 'create_git_worktree' },
            ], 'create_git_worktree'),
            selectedPath: '/repo',
            checkoutCreationDraft: { kind: 'git_worktree', displayName: 'clever-cloud', baseRef: 'main', branchMode: 'new' },
        });

        expect(chip?.collapsedOptionsPopover?.selectedOptionId).toBe('pending_git_worktree');
        expect(chip?.collapsedOptionsPopover?.label).toContain('clever-cloud');
        const pendingRow = findCheckoutChipOptionFromChip(chip, 'worktree:pending', 'pending_git_worktree');
        expect(pendingRow?.label).toContain('clever-cloud');
    });

    it('returns null when the SCM snapshot does not indicate a git repository', async () => {
        const chip = await renderCheckoutChip({
            repoScmSnapshot: null,
            checkoutChipModel: makeCheckoutChipModel([
                { id: 'current_path', kind: 'current_path', path: '/repo' },
            ]),
            checkoutPickerOpen: false,
            selectedMachineId: null,
            selectedPath: '/repo',
        });

        expect(chip).toBeNull();
    });

    /**
     * The chip descriptor is rebuilt whenever any of its inputs move — including the once-a-minute
     * tick that keeps the picker's relative times fresh. If the rendered chip component were minted
     * inside that rebuild, its type would change with it and React would unmount and remount the
     * chip on a timer, discarding its press state and re-firing its popover-bridging effect. The
     * component type must survive a rebuild; only the descriptor may be new.
     */
    it('renders the same chip component type across descriptor rebuilds', async () => {
        const { useNewSessionCheckoutActionChip } = await import('./useNewSessionCheckoutActionChip');

        const chipRef: { current: AgentInputExtraActionChip | null } = { current: null };
        let selectAnotherPath: (() => void) | null = null;
        function Probe() {
            const [selectedPath, setSelectedPath] = React.useState('/repo/packages/app');
            selectAnotherPath = () => setSelectedPath('/repo/packages/other');
            chipRef.current = useNewSessionCheckoutActionChip(makeDefaultParams({ selectedPath }));
            return null;
        }

        await renderScreen(<Probe />);
        const before = chipRef.current?.render(makeChipRenderContext());
        const beforeDescriptor = chipRef.current;

        await act(async () => {
            selectAnotherPath?.();
        });

        const after = chipRef.current?.render(makeChipRenderContext());
        expect(chipRef.current).not.toBe(beforeDescriptor);
        if (!React.isValidElement(before) || !React.isValidElement(after)) {
            throw new Error('Expected the checkout chip to render a React element');
        }
        expect(after.type).toBe(before.type);
    });

    /**
     * The bridge used to ride on the remount the previous test now prevents, so it has to fire from
     * a state change instead. Opening the picker must still hand the chip to the shared overlay
     * controller and clear the legacy flag.
     */
    it('bridges the auto-open picker state into the shared popover controller when it opens', async () => {
        const { useNewSessionCheckoutActionChip } = await import('./useNewSessionCheckoutActionChip');

        const toggleCollapsedPopover = vi.fn();
        const setCheckoutPickerOpen = vi.fn();
        let openPicker: (() => void) | null = null;

        function Probe() {
            const [checkoutPickerOpen, setOpen] = React.useState(false);
            openPicker = () => setOpen(true);
            // Identity-stable, exactly as the screen model's own `useState` setter is: a fresh
            // setter each render would re-run the bridge effect on its own and hide a missing
            // `checkoutPickerOpen` dependency.
            const stableSetCheckoutPickerOpen = React.useCallback((next: React.SetStateAction<boolean>) => {
                setCheckoutPickerOpen(next);
                setOpen(false);
            }, []);
            const chip = useNewSessionCheckoutActionChip(makeDefaultParams({
                checkoutPickerOpen,
                setCheckoutPickerOpen: stableSetCheckoutPickerOpen,
            }));
            return <>{chip?.render({ ...makeChipRenderContext(), toggleCollapsedPopover })}</>;
        }

        await renderScreen(<Probe />);
        expect(toggleCollapsedPopover).not.toHaveBeenCalled();

        await act(async () => {
            openPicker?.();
        });

        expect(toggleCollapsedPopover).toHaveBeenCalledWith('new-session-checkout');
        expect(setCheckoutPickerOpen).toHaveBeenCalledWith(false);
    });
});
