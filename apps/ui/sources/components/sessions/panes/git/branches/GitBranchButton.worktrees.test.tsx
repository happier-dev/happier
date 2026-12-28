import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createScmCapabilities, type ScmWorkingSnapshot } from '@happier-dev/protocol/scm';
import { SCM_WORKTREE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scmActionIdsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN,
    ScmWorktreeCreateRequestSchema,
    ScmWorktreeRemoveRequestSchema,
} from '@happier-dev/protocol/scm/worktrees';
import { createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { storage } from '@/sync/domains/state/storageStore';
import { installSessionDetailsPanelCommonModuleMocks } from '../../sessionDetailsPanelTestHelpers';
import { readPresentationNotices } from '@/components/sessions/presentation/presentationNotices';
import { installSessionPaneRuntimeTestHarness } from '../../sessionPaneRuntimeTestHarness';

const push = vi.fn<(route: unknown) => void>();
const confirm = vi.hoisted(() => vi.fn(async () => true));
const alert = vi.hoisted(() => vi.fn());
installSessionDetailsPanelCommonModuleMocks({
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module,
});
vi.mock('@/modal', async () => (
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true, spies: { confirm, alert } }).module
));
vi.mock('@/components/ui/popover', async importOriginal => (
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal)
));
vi.mock('socket.io-client', async importOriginal => (
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal)
));

const calls: Array<{ method: string; input: unknown; targetId: string }> = [];
let removalHome: Awaited<ReturnType<typeof import('@/dev/testkit/harness/scmActionTransport').createScmRunActionHttpBoundary>> | undefined;
let sourceRootPath: string | undefined;
let worktreeInclude:
    | {
        copiedPaths: string[];
        skippedPaths: string[];
        refusedPaths: Array<{ path: string; reason: 'path_traversal' | 'symlink' | 'copy_failed' }>;
    }
    | undefined;
const branches = [
    { name: 'main', type: 'local' as const, isCurrent: true, upstream: null },
    { name: 'feature/auth', type: 'local' as const, isCurrent: false, upstream: null },
];
const runtime = installSessionPaneRuntimeTestHarness({
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    request: async (url, init) => removalHome?.handle(new URL(String(url)), init) ?? null,
    rpc: async (method, input, targetId) => {
        calls.push({ method, input, targetId });
        if (method === RPC_METHODS.SCM_BRANCH_LIST) return { success: true, branches };
        if (method === RPC_METHODS.SCM_WORKTREES_ENRICHMENT) return { success: true, worktrees: [
            { path: '/repo/.worktrees/squashed', mergeStatus: 'merged_patch_id' },
        ] };
        if (method === RPC_METHODS.SCM_WORKTREE_CREATE) return {
            success: true, reused: false, worktreePath: '/repo/.dev/worktree/feature-auth', branchName: 'feature-auth',
            ...(sourceRootPath ? { sourceRootPath } : {}),
            ...(worktreeInclude ? { worktreeInclude } : {}),
        };
        if (method === RPC_METHODS.SCM_WORKTREE_PRUNE) return { success: true };
        if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot: snapshot() };
        if (method === RPC_METHODS.SCM_LOG_LIST) return { success: true, entries: [] };
        return { success: false, errorCode: 'FEATURE_UNSUPPORTED' };
    },
});

function snapshot(worktrees: ScmWorkingSnapshot['repo']['worktrees'] = [
    { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
]): ScmWorkingSnapshot {
    return {
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git', remotes: [], worktrees },
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        capabilities: createScmCapabilities({ readBranches: true, writeBranchCheckout: true, worktreeCreate: true }),
        totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
        fetchedAt: Date.now(), projectKey: 'p1', hasConflicts: false, entries: [], stashCount: 0,
    };
}

function publishSession(path = '/repo') {
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: runtime.serverId, active: true,
        metadata: { path, host: 'test-machine', machineId: 'machine-1' },
    })]);
    storage.getState().applyMachines([createMachineFixture({ storageMode: 'plain', activeAt: Date.now() })],
        true, { sourceServerId: runtime.serverId });
}

beforeEach(() => {
    calls.length = 0;
    removalHome = undefined;
    sourceRootPath = undefined;
    worktreeInclude = undefined;
    push.mockClear();
    confirm.mockClear();
    alert.mockClear();
    publishSession();
    storage.getState().applySettingsLocal({ scmUncommittedChangesStrategy: 'always_bring',
        featureToggles: { ...storage.getState().settings.featureToggles, 'scm.writeOperations': true } });
});

async function openMenu(value = snapshot(), sessionId = 's1') {
    const { GitBranchButton } = await import('./GitBranchButton');
    const screen = await renderScreen(<runtime.Wrapper>
        <GitBranchButton sessionId={sessionId} serverId={runtime.serverId} snapshot={value} />
    </runtime.Wrapper>);
    await screen.pressByTestIdAsync('scm-branch-menu-trigger');
    expect(screen.findHostByTestId('workspace-scm-branch-popover-search')).not.toBeNull();
    return screen;
}

async function assertDraft(expected: Readonly<{ selectedPath: string; selectedMachineId: string | null; worktree?: 'new' }>) {
    await waitForHomeGovernance(() => expect(push).toHaveBeenCalledTimes(1));
    const route = push.mock.calls[0]?.[0];
    if (!route || typeof route !== 'object' || !('params' in route) || !route.params || typeof route.params !== 'object'
        || !('draftId' in route.params) || typeof route.params.draftId !== 'string') throw new Error('Expected the New Session draft route');
    const draftId = route.params.draftId;
    expect(route).toEqual({ pathname: '/new', params: { draftId,
        ...(expected.worktree ? { worktree: expected.worktree } : {}),
        ...(expected.selectedMachineId ? {} : { spawnServerId: runtime.serverId }),
    } });
    const scope = runtime.accountScope;
    if (!scope) throw new Error('Expected the active draft Account');
    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
        selectedPath: expected.selectedPath, selectedMachineId: expected.selectedMachineId, entryIntent: 'session',
        ...(expected.selectedMachineId ? { targetServerId: runtime.serverId,
            executionTarget: { kind: 'machine', target: { serverId: runtime.serverId, machineId: expected.selectedMachineId } } } : {}),
    });
}

function requests(method: string) {
    return calls.filter(call => call.method === method);
}

describe('GitBranchButton worktrees', () => {
    it('shows the admitted merge classification after opening a menu with a lightweight snapshot', async () => {
        const { GitBranchButton } = await import('./GitBranchButton');
        const lightweight = snapshot([
            { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            { path: '/repo/.worktrees/squashed', branch: 'squashed', isCurrent: false },
        ]);
        const screen = await renderScreen(<runtime.Wrapper>
            <GitBranchButton sessionId="s1" serverId={runtime.serverId} snapshot={lightweight} />
        </runtime.Wrapper>);
        expect(requests(RPC_METHODS.SCM_WORKTREES_ENRICHMENT)).toHaveLength(0);
        await screen.pressByTestIdAsync('scm-branch-menu-trigger');
        await waitForHomeGovernance(() => expect(
            screen.findHostByTestId('workspace-worktree-merged-patch-id:/repo/.worktrees/squashed'),
        ).not.toBeNull());
        expect(requests(RPC_METHODS.SCM_WORKTREES_ENRICHMENT)).toMatchObject([
            { targetId: 'machine-1', input: { cwd: '/repo', worktreePaths: ['/repo/.worktrees/squashed'] } },
        ]);
    });

    it('surfaces sibling worktrees and stages a directory when the Session has no known Machine', async () => {
        const sessionId = 'unbound-session';
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: runtime.serverId, active: true,
            metadata: { path: '/repo', host: 'unknown-machine' },
        })]);
        const screen = await openMenu(snapshot([
            { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false, mergeStatus: 'merged_patch_id' },
        ]), sessionId);
        expect(screen.findHostByTestId('workspace-worktree-merged-patch-id:/repo/.worktrees/feature-auth')).not.toBeNull();
        expect(screen.findHostByTestId('workspace-worktree-merged-patch-id:/repo')).toBeNull();
        await screen.pressByTestIdAsync('dropdown-option-worktree_open__repo__worktrees_feature-auth');
        await assertDraft({ selectedPath: '/repo/.worktrees/feature-auth', selectedMachineId: null });
    });

    it.each([
        { option: 'open__repo__worktrees_feature-auth', selectedPath: '/repo/.worktrees/feature-auth' },
        { option: 'create-from-another-branch', selectedPath: '/repo', worktree: 'new' as const },
    ])('keeps the original Machine when staging a worktree draft offline ($option)', async ({ option, selectedPath, worktree }) => {
        const original = createMachineFixture({ id: 'machine-1', storageMode: 'plain', presenceProtocolVersion: 1, active: false, activeAt: 1 });
        const recent = createMachineFixture({ id: 'machine-2', storageMode: 'plain', presenceProtocolVersion: 1, active: true, activeAt: Date.now() });
        const scope = runtime.accountScope;
        if (!scope) throw new Error('Expected the active draft Account');
        await publishMachineInventoryForTest(scope, [original, recent]);
        storage.getState().applyMachineActivityUpdates([{ id: original.id, active: false, activeAt: Date.now() + 1 }], {
            sourceServerId: scope.serverId, sourceAccountId: scope.accountId,
        });
        const screen = await openMenu(snapshot([
            { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
        ]));
        expect(screen.findHostByTestId('dropdown-option-worktree_create-current-branch')?.props.accessibilityState?.disabled).toBe(true);
        await screen.pressByTestIdAsync(`dropdown-option-worktree_${option}`);
        await assertDraft({ selectedPath, selectedMachineId: original.id, worktree });
        expect(requests(RPC_METHODS.SCM_WORKTREE_CREATE)).toHaveLength(0);
    });

    it('creates a worktree session from the current branch through the shared repo worktree service', async () => {
        const screen = await openMenu();
        await screen.pressByTestIdAsync('dropdown-option-worktree_create-current-branch');
        await assertDraft({ selectedPath: '/repo/.dev/worktree/feature-auth', selectedMachineId: 'machine-1' });
        const [request] = requests(RPC_METHODS.SCM_WORKTREE_CREATE);
        expect(requests(RPC_METHODS.SCM_WORKTREE_CREATE)).toHaveLength(1);
        expect(request?.targetId).toBe('machine-1');
        expect(ScmWorktreeCreateRequestSchema.parse(request?.input)).toMatchObject({ cwd: '/repo', displayName: expect.any(String), branchMode: 'new' });
        expect(ScmWorktreeCreateRequestSchema.parse(request?.input).baseRef).toBeUndefined();
    });

    it('preserves the current nested session path when creating a worktree from the current branch', async () => {
        publishSession('/repo/packages/app');
        sourceRootPath = '/repo';
        const screen = await openMenu();
        await screen.pressByTestIdAsync('dropdown-option-worktree_create-current-branch');
        await assertDraft({ selectedPath: '/repo/.dev/worktree/feature-auth/packages/app', selectedMachineId: 'machine-1' });
    });

    it('prunes worktrees through the shared repo worktree service', async () => {
        const screen = await openMenu();
        await screen.pressByTestIdAsync('dropdown-option-worktree_prune');
        await waitForHomeGovernance(() => expect(requests(RPC_METHODS.SCM_WORKTREE_PRUNE)).toHaveLength(1));
        expect(requests(RPC_METHODS.SCM_WORKTREE_PRUNE)[0]).toMatchObject({ targetId: 'machine-1', input: { cwd: '/repo' } });
    });

    it('routes create-from-another-branch into the new-session worktree picker flow', async () => {
        const screen = await openMenu();
        await screen.pressByTestIdAsync('dropdown-option-worktree_create-from-another-branch');
        await assertDraft({ selectedPath: '/repo', selectedMachineId: 'machine-1', worktree: 'new' });
    });

    it('lists branches and then worktrees in one branch popover', async () => {
        const screen = await openMenu(snapshot([
            { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
        ]));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('dropdown-option-branch_feature_auth')).not.toBeNull());
        const { SelectableMenuResults } = await import('@/components/ui/forms/dropdown/SelectableMenuResults');
        const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
        expect(screen.findAllByType(SegmentedTabBar)).toHaveLength(0);
        const ids = screen.findByType(SelectableMenuResults)?.props.categories
            .flatMap((category: { items: readonly { id: string }[] }) => category.items.map(item => item.id));
        expect(ids.indexOf('branch:feature/auth')).toBeGreaterThanOrEqual(0);
        expect(ids.indexOf('worktree:open:/repo/.worktrees/feature-auth')).toBeGreaterThan(ids.indexOf('branch:feature/auth'));
    });

    it('removes a sibling worktree through the shared repo worktree service without a second caller dialog', async () => {
        const { createScmRunActionHttpBoundary } = await import('@/dev/testkit/harness/scmActionTransport');
        const removalRequests: Array<ReturnType<typeof ScmWorktreeRemoveRequestSchema.parse>> = [];
        removalHome = await createScmRunActionHttpBoundary({
            serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId,
            accountId: 'account-a',
            machineId: 'machine-1',
            actionIds: [SCM_WORKTREE_REMOVE_ACTION_ID_V1],
            execute: (_actionId, input) => {
                removalRequests.push(ScmWorktreeRemoveRequestSchema.parse(input));
                return { success: true };
            },
        });
        const screen = await openMenu(snapshot([
            { path: '/repo', branch: 'main', isCurrent: true, isMain: true },
            { path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
        ]));
        expect(screen.findHostByTestId('dropdown-option-worktree_remove__repo__worktrees_feature-auth')).not.toBeNull();
        await screen.pressByTestIdAsync('dropdown-option-worktree_remove__repo__worktrees_feature-auth');
        await waitForHomeGovernance(() => expect(removalRequests).toHaveLength(1));
        expect(requests(RPC_METHODS.SCM_WORKTREE_REMOVE)).toHaveLength(0);
        expect(removalRequests[0]).toMatchObject({ cwd: '/repo',
            worktreePath: '/repo/.worktrees/feature-auth', confirmed: true, authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN });
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('says without a dialog which .worktreeinclude entries were copied, skipped and refused', async () => {
        worktreeInclude = {
            copiedPaths: ['.env.local'],
            skippedPaths: ['.env.example'],
            refusedPaths: [{ path: '../secret', reason: 'path_traversal' }],
        };
        const screen = await openMenu();
        await screen.pressByTestIdAsync('dropdown-option-worktree_create-current-branch');
        await waitForHomeGovernance(() => expect(readPresentationNotices()).toHaveLength(1));
        expect(alert).not.toHaveBeenCalled();
        const [notice] = readPresentationNotices();
        expect(notice?.severity).toBe('warning');
        const summaryMessage = notice?.message ?? '';
        expect(summaryMessage).toContain('.env.local');
        expect(summaryMessage).toContain('.env.example');
        expect(summaryMessage).toContain('../secret');
    });
});
