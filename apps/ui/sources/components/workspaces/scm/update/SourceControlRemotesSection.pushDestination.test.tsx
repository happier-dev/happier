import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmRemoteSetUrlRequestSchema } from '@happier-dev/protocol/scm';

import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Modal } from '@/modal';
import { EMPTY_SCM_CAPABILITIES } from '@/scm/core/snapshotMappers';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { gitRemoteSetUrl } from '../../../../../../../packages/plugins/scm-git/src/operations/remoteManagementOperations';
import { parseGitRemoteVerbose } from '../../../../../../../packages/plugins/scm-git/src/remoteListParser';
import { runWithRealGitScmRuntime } from '../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

type RpcRequest = Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope>[0];
const rpc = vi.hoisted(() => vi.fn<(request: RpcRequest) => Promise<unknown>>());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(request => rpc(request)));

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected streaming Markdown in Git'); },
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});

afterEach(async () => {
    vi.mocked(Modal.show).mockClear();
    standardCleanup();
    rpc.mockReset();
    await home.reset();
});

const panels = ['Project', 'Session'] as const;
const modes = [
    { mode: 'inherited', explicit: false, clear: false },
    { mode: 'explicit and equal', explicit: true, clear: false },
    { mode: 'cleared', explicit: true, clear: true },
];
it.each(panels.flatMap(panel => modes.map(mode => ({ panel, ...mode }))))(
    '$panel Remotes pushes to the expected repository after a fetch URL edit ($mode)',
    async ({ panel, explicit, clear }) => {
        const folder = mkdtempSync(join(tmpdir(), 'remote-editor-'));
        const cwd = join(folder, 'work');
        const oldRemote = join(folder, 'old.git');
        const newRemote = join(folder, 'new.git');
        const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        try {
            mkdirSync(cwd);
            git(['init', '-q']);
            git(['init', '-q', '--bare', oldRemote]);
            git(['init', '-q', '--bare', newRemote]);
            git(['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial', '--allow-empty']);
            git(['remote', 'add', 'origin', oldRemote]);
            if (explicit) git(['remote', 'set-url', '--push', 'origin', oldRemote]);
            const accountId = 'account-remotes';
            const serverId = await home.addHome({ name: 'Git Home', serverUrl: 'https://remotes.test',
                accountId, serverIdentityId: 'srv_remotes', currentAccount: true });
            const accountScope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
            storage.setState({ settingsScope: accountScope, profileScope: accountScope });
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            const machineId = 'machine-remotes';
            storage.getState().applyMachines([createMachineFixture({ id: machineId, active: true })], true, { sourceServerId: serverId });
            const scope = { serverId, machineId, rootPath: cwd };
            const sessionId = 'session-remotes';
            storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, active: true,
                metadata: { path: cwd, host: 'local', homeDir: folder, machineId } })]);
            const projectKey = `${machineId}:${cwd}`;
            const detection = { isRepo: true, rootPath: cwd, mode: '.git' } as const;
            const snapshot = (): ScmWorkingSnapshot => ({
                fetchedAt: 1,
                projectKey,
                repo: { ...detection, backendId: 'git', remotes: parseGitRemoteVerbose(git(['remote', '-v'])), worktrees: [] },
                capabilities: { ...EMPTY_SCM_CAPABILITIES, readStatus: true, writeRemoteSetUrl: true },
                branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                stashCount: 0,
                hasConflicts: false,
                entries: [],
                totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
            });
            storage.getState().updateWorkspaceScmSnapshot(scope, snapshot());
            storage.getState().updateSessionProjectScmSnapshot(sessionId, snapshot(), serverId);
            rpc.mockImplementation(async ({ method, payload, signal }) => {
                if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot: snapshot() };
                if (method === RPC_METHODS.SCM_WORKSPACE_WATCH) return new Promise(resolve => {
                    signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
                });
                if (method === RPC_METHODS.SCM_REMOTE_SET_URL) {
                    const request = ScmRemoteSetUrlRequestSchema.parse(payload);
                    expect(request.cwd).toBe(cwd);
                    return runWithRealGitScmRuntime(() => gitRemoteSetUrl({ context: { cwd, projectKey, detection }, request }));
                }
                return { success: false, errorCode: 'FEATURE_UNSUPPORTED' };
            });

            let screen: Awaited<ReturnType<typeof renderScreen>>;
            if (panel === 'Project') {
                const { WorkspaceRightPanelGitView } = await import('@/components/projects/scm/WorkspaceRightPanelGitView');
                screen = await renderScreen(<WorkspaceRightPanelGitView {...scope} onOpenFile={() => {}} />);
                await screen.pressByTestIdAsync('project-git-tools');
            } else {
                const { showGitRemotesAndMergesSheet } = await import('@/components/sessions/panes/git/GitRemotesAndMergesSheet');
                showGitRemotesAndMergesSheet({ sessionId, serverId, navigation: { push: () => {} } });
                const sheet = vi.mocked(Modal.show).mock.lastCall?.[0];
                if (!sheet) throw new Error('Remotes sheet did not open');
                screen = await renderScreen(React.createElement(sheet.component, { ...sheet.props, onClose: () => {} }));
            }

            await act(async () => screen.findByTestId('scm-update-remote-edit')!.props.onPress());
            await act(async () => screen.findByTestId('scm-remote-editor-fetch-url')!.props.onChangeText(newRemote));
            if (clear) {
                await act(async () => screen.findByTestId('scm-remote-editor-push-url')!.props.onChangeText(''));
            }
            await act(async () => screen.findByTestId('scm-remote-editor-save')!.props.onPress());
            await vi.waitFor(() => expect(git(['remote', 'get-url', 'origin'])).toBe(newRemote));
            const expected = explicit && !clear ? oldRemote : newRemote;
            const other = expected === oldRemote ? newRemote : oldRemote;
            const pushUrl = git(['remote', 'get-url', '--push', 'origin']);
            const pushOverrides = git(['config', '--local', '--list']).split('\n')
                .filter(entry => entry.startsWith('remote.origin.pushurl='));
            git(['push', '-q', 'origin', 'HEAD:refs/heads/topic']);
            expect(pushUrl).toBe(expected);
            expect(pushOverrides).toEqual(explicit && !clear ? [`remote.origin.pushurl=${oldRemote}`] : []);
            expect(git(['-C', expected, 'rev-parse', 'refs/heads/topic'])).toBe(git(['rev-parse', 'HEAD']));
            expect(git(['-C', other, 'for-each-ref', 'refs/heads'])).toBe('');
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    },
);
