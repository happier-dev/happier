/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { Linking } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createScmCapabilities } from '@happier-dev/protocol/scm';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

// The Machine's answer is the boundary; the draft store, the operation lock and both forms stay real.
const openOrReuse = vi.hoisted(() => vi.fn());
const openComposeRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>();
    return { ...actual, machineRpcWithServerScope: (request: Parameters<typeof actual.machineRpcWithServerScope>[0]) =>
        request.method === RPC_METHODS.SCM_PULL_REQUEST_OPEN_COMPOSE ? openComposeRpc(request) : actual.machineRpcWithServerScope(request) };
});
vi.mock('@/sync/ops/sessionScm', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/sessionScm')>(),
    sessionScmPullRequestOpenOrReuse: openOrReuse,
    sessionScmBranchList: vi.fn(async (_sessionId: string, request: { includeRemotes?: boolean }) => ({
        success: true,
        branches: [
            { name: 'release', type: 'local', isCurrent: false },
            ...(request.includeRemotes ? [
                { name: 'origin/release', type: 'remote', isCurrent: false },
                { name: 'origin/release/stable', type: 'remote', isCurrent: false },
                { name: 'fork/foreign-base', type: 'remote', isCurrent: false },
            ] : []),
        ],
    })),
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { createDeferred, findTestInstanceByTypeWithProps, renderScreen, standardCleanup } = await import('@/dev/testkit');
const { storage } = await import('@/sync/domains/state/storage');
const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
const { scmStatusSync } = await import('@/scm/scmStatusSync');
const { GitPullRequestForm } = await import('./GitPullRequestForm');
const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');

const provider: NonNullable<ScmWorkingSnapshot['hostingProvider']> = { remoteName: 'origin', id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com',
    urlSafety: { allowedSchemes: ['https:'] } };
const snapshot = {
    fetchedAt: 1, projectKey: 'machine-1:/repo',
    repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git', defaultBranch: 'dev',
        remotes: [{ name: 'origin', fetchUrl: 'https://github.com/o/r.git' }] },
    capabilities: createScmCapabilities({ writeRemotePush: true, writeRemotePublish: true, writePullRequestCreate: true, writePullRequestDraftCreate: true }),
    branch: { head: 'topic', upstream: 'origin/topic', ahead: 0, behind: 0, detached: false },
    hostingProvider: provider,
    pullRequestStatus: { provider, authState: 'authenticated', openPullRequest: null },
    stashCount: 0, hasConflicts: false, entries: [],
    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
} as unknown as ScmWorkingSnapshot;

afterEach(async () => {
    scmStatusSync.stop('s1');
    projectManager.clear();
    standardCleanup();
    await homes.reset();
    openOrReuse.mockReset();
    openComposeRpc.mockReset();
});

it('reports a refused provider handoff and retries it without spending the draft', async () => {
    const serverId = await homes.addHome({ name: 'Draft Home', serverUrl: 'https://pr-late-create.example.test', accountId: 'draft-account' });
    const machine = createMachineFixture();
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId, active: true,
        metadata: { machineId: machine.id, host: 'tester.local', path: '/repo' } })]);
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
    const repositoryWebUrl = 'https://github.com/o/r';
    const composeUrl = `${repositoryWebUrl}/compare/dev...topic`;
    openComposeRpc.mockResolvedValue({
        success: true, composeUrl,
        nextAction: { kind: 'openUrl', purpose: 'compose', url: composeUrl, allowedBaseUrl: repositoryWebUrl, urlSafety: provider.urlSafety },
    });
    const opener = vi.spyOn(Linking, 'openURL')
        .mockRejectedValueOnce(new Error('System opener unavailable')).mockResolvedValue(undefined);
    vi.stubGlobal('open', undefined);
    const onCreated = vi.fn();
    const screen = await renderScreen(<GitPullRequestForm sessionId="s1" serverId={serverId}
        snapshot={{ ...snapshot,
            capabilities: createScmCapabilities({ writePullRequestCreate: false }),
            pullRequestStatus: { ...snapshot.pullRequestStatus!, provider: { ...provider, repositoryWebUrl }, composeUrl },
        }} machineReachable placement="sidebar" onClose={() => {}} onCreated={onCreated} />);
    try {
        await act(async () => { screen.changeTextByTestId('git-pull-request-form-body', 'Keep this description'); });
        await screen.pressByTestIdAsync('git-pull-request-form-create');
        await vi.waitFor(() => expect(opener).toHaveBeenCalledWith(composeUrl));
        await vi.waitFor(() => expect(screen.findByTestId('git-pull-request-form-failure')).not.toBeNull());
        expect(screen.findByTestId('git-pull-request-form-provider-page')).toBeNull();
        expect(screen.findByTestId('git-pull-request-form-body')?.props.value).toBe('Keep this description');

        await screen.pressByTestIdAsync('git-pull-request-form-create');
        await vi.waitFor(() => expect(screen.findByTestId('git-pull-request-form-provider-page')).not.toBeNull());
        expect(screen.findByTestId('git-pull-request-form-failure')).toBeNull();
        expect(openOrReuse).not.toHaveBeenCalled();
        expect(onCreated).not.toHaveBeenCalled();
    } finally {
        await screen.unmount();
        opener.mockRestore();
        vi.unstubAllGlobals();
    }
});

it('offers a target repository remote-only base once, under its branch name', async () => {
    const serverId = await homes.addHome({ name: 'Draft Home', serverUrl: 'https://pr-remote-base.example.test', accountId: 'draft-account' });
    const machine = createMachineFixture();
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId, active: true,
        metadata: { machineId: machine.id, host: 'tester.local', path: '/repo' } })]);
    const screen = await renderScreen(<GitPullRequestForm sessionId="s1" serverId={serverId}
        snapshot={snapshot} machineReachable placement="sidebar" onClose={() => {}} onCreated={() => {}} />);
    try {
        const base = () => findTestInstanceByTypeWithProps(screen, ValueFieldSelect, { testID: 'git-pull-request-form-base' })?.props;
        await vi.waitFor(() => expect(base()?.items.map(({ id }: { id: string }) => id)).toEqual(['dev', 'release', 'release/stable']));
        await act(async () => { base()?.onSelect('release/stable'); });
        expect(base()?.selectedId).toBe('release/stable');
    } finally {
        await screen.unmount();
    }
});

it('omits the same-repository head even when it is the default base', async () => {
    const serverId = await homes.addHome({ name: 'Draft Home', serverUrl: 'https://pr-head-base.example.test', accountId: 'draft-account' });
    const machine = createMachineFixture();
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId, active: true,
        metadata: { machineId: machine.id, host: 'tester.local', path: '/repo' } })]);
    const screen = await renderScreen(<GitPullRequestForm sessionId="s1" serverId={serverId}
        snapshot={{ ...snapshot, repo: { ...snapshot.repo, defaultBranch: 'topic' },
            pullRequestStatus: { ...snapshot.pullRequestStatus!, baseBranch: 'topic' } }}
        machineReachable placement="sidebar" onClose={() => {}} onCreated={() => {}} />);
    try {
        const base = () => findTestInstanceByTypeWithProps(screen, ValueFieldSelect, { testID: 'git-pull-request-form-base' })?.props;
        await vi.waitFor(() => expect(base()?.items.map(({ id }: { id: string }) => id)).toEqual(['release', 'release/stable']));
    } finally {
        await screen.unmount();
    }
});

describe('a pull request that is created while its form is open somewhere else', () => {
    it.each([
        ['keeps the text written since', 'body', 'Written while it was being created'],
        ['keeps the Draft choice made since', 'draft', true],
        ['keeps the target branch chosen since', 'base', 'release'],
        ['spends the text that was sent', null, null],
    ] as const)('%s', async (_name, changed, later) => {
        const serverId = await homes.addHome({ name: 'Draft Home', serverUrl: 'https://pr-late-create.example.test', accountId: 'draft-account' });
        const machine = createMachineFixture();
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId, active: true,
            metadata: { machineId: machine.id, host: 'tester.local', path: '/repo' } })]);
        const answer = createDeferred<unknown>();
        openOrReuse.mockReturnValue(answer.promise);
        const onCreated = vi.fn();
        const form = (placement: 'sidebar' | 'details') => <GitPullRequestForm key={placement} sessionId="s1" serverId={serverId}
            snapshot={snapshot} machineReachable placement={placement} onClose={() => {}} onCreated={onCreated} />;
        const screen = await renderScreen(form('sidebar'));
        await act(async () => { screen.changeTextByTestId('git-pull-request-form-title', 'Title sent'); });
        await act(async () => { screen.changeTextByTestId('git-pull-request-form-body', 'Body sent'); });
        await screen.pressByTestIdAsync('git-pull-request-form-create');
        expect(openOrReuse).toHaveBeenCalledWith('s1', expect.objectContaining({ title: 'Title sent', body: 'Body sent' }), serverId);

        await screen.update(form('details'));
        const base = () => findTestInstanceByTypeWithProps(screen, ValueFieldSelect, { testID: 'git-pull-request-form-base' })?.props;
        const body = () => screen.findByTestId('git-pull-request-form-body')?.props.value;
        expect(body()).toBe('Body sent');
        await act(async () => {
            if (changed === 'body') screen.changeTextByTestId('git-pull-request-form-body', later);
            if (changed === 'draft') screen.findByTestId('git-pull-request-form-draft')?.props.onValueChange(later);
            if (changed === 'base') base()?.onSelect?.(later);
        });
        await act(async () => {
            answer.resolve({ success: true, reused: false, nextAction: { kind: 'none' }, pullRequest: { provider, number: 7,
                title: 'Title sent', url: 'https://github.com/o/r/pull/7', baseBranch: 'dev', headBranch: 'topic', state: 'open' } });
            await vi.waitFor(() => expect(projectManager.getSessionProjectScmInFlightOperation('s1')).toBeNull());
        });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        expect(body()).toBe(changed === null ? '' : changed === 'body' ? later : 'Body sent');
        if (changed === 'draft') expect(screen.findByTestId('git-pull-request-form-draft')?.props.value).toBe(later);
        if (changed === 'base') expect(base()?.selectedId).toBe(later);
    });
});
