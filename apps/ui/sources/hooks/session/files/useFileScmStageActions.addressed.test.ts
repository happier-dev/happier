import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { renderHook } from '@/dev/testkit';
import { installScmHookActionHome } from '@/dev/testkit/harness/scmHookActionHome';
import { createGitSessionRpcHarness, git, initRepo } from '@/sync/ops/__tests__/gitRepoHarness';
import { normalizeWorkingSnapshotForUi } from '@/scm/scmRepositoryService';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const actionHome = await installScmHookActionHome();
const { useFileScmStageActions } = await import('./useFileScmStageActions');
const { sessionScmStatusSnapshot } = await import('@/sync/ops');
const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
const { storage } = await import('@/sync/domains/state/storage');
const initialStorageState = storage.getInitialState();

beforeEach(async () => {
    storage.setState(initialStorageState, true);
    projectManager.clear();
    await actionHome.start({ dualHome: true });
    storage.getState().applySettingsLocal({ scmGitRepoPreferredBackend: 'git' });
});
afterEach(() => actionHome.stop());
afterAll(() => actionHome.dispose());

it.each([
    { presence: 'shared', selection: 'file' },
    { presence: 'remote-only', selection: 'file' },
    { presence: 'shared', selection: 'lines' },
] as const)('stages $selection on the opened Home ($presence Session ID)', async ({ presence, selection }) => {
    const activeWorkspace = mkdtempSync(join(tmpdir(), 'happier-ui-active-stage-'));
    const openedWorkspace = mkdtempSync(join(tmpdir(), 'happier-ui-opened-stage-'));
    const filePath = 'a.txt';
    const sessionId = `session-file-stage-${presence}`;
    try {
        for (const workspace of [activeWorkspace, openedWorkspace]) {
            initRepo(workspace);
            writeFileSync(join(workspace, filePath), 'base\n');
            git(workspace, ['add', filePath]);
            git(workspace, ['commit', '-m', 'base']);
            writeFileSync(join(workspace, filePath), 'base\nnext\n');
        }
        const activeSessionId = presence === 'shared' ? sessionId : 'another-session';
        const activeServerId = actionHome.publishCheckout(activeSessionId, activeWorkspace);
        const openedServerId = actionHome.publishCheckout(sessionId, openedWorkspace, 'other');
        actionHome.rpc.mockImplementation(createGitSessionRpcHarness(activeWorkspace));
        const openedRpc = createGitSessionRpcHarness(openedWorkspace);
        actionHome.otherRpc.mockImplementation(openedRpc);
        const snapshotResponse = await sessionScmStatusSnapshot(sessionId, {}, openedServerId);
        if (!snapshotResponse.success || !snapshotResponse.snapshot) {
            throw new Error(`The opened Home’s Git snapshot was unavailable: ${JSON.stringify(snapshotResponse)}`);
        }
        actionHome.otherRpc.mockImplementation(async (...request) => {
            const method = request[1];
            if (method === RPC_METHODS.SCM_CHANGE_INCLUDE || method === RPC_METHODS.SCM_CHANGE_EXCLUDE) {
                const state = storage.getState();
                expect(state.getSessionProjectScmInFlightOperation(sessionId, openedServerId)?.operation)
                    .toMatch(/^(stage|unstage)$/);
                expect(state.getSessionProjectScmInFlightOperation(sessionId, activeServerId)).toBeNull();
            }
            return await openedRpc(...request);
        });
        const diffContent = git(openedWorkspace, ['diff', '--', filePath]);
        const initialProps = {
            sessionId,
            serverId: activeServerId,
            sessionPath: openedWorkspace,
            filePath,
            scmSnapshot: normalizeWorkingSnapshotForUi(snapshotResponse.snapshot, `local:${openedWorkspace}`),
            scmWriteEnabled: true,
            scmCommitStrategy: 'git_staging' as const,
            includeExcludeEnabled: true,
            diffMode: 'pending' as const,
            diffContent,
            lineSelectionEnabled: selection === 'lines',
            selectedLineKeys: new Set(selection === 'lines' ? ['additions:2'] : []),
            refreshAll: vi.fn(async () => {}),
            setSelectedLineKeys: vi.fn(),
        };
        const hook = await renderHook(useFileScmStageActions, { initialProps });
        try {
            await hook.rerender({ ...initialProps, serverId: openedServerId });
            await act(async () => {
                if (selection === 'lines') await hook.getCurrent().applySelectedLines();
                else await hook.getCurrent().handleStage(true);
            });
            expect(git(activeWorkspace, ['diff', '--cached', '--name-only'])).toBe('');
            expect(git(openedWorkspace, ['diff', '--cached', '--name-only'])).toBe(filePath);

            if (selection === 'file') {
                await act(async () => { await hook.getCurrent().handleStage(false); });
                expect(git(activeWorkspace, ['diff', '--cached', '--name-only'])).toBe('');
                expect(git(openedWorkspace, ['diff', '--cached', '--name-only'])).toBe('');
                expect(git(openedWorkspace, ['diff', '--name-only'])).toBe(filePath);
            }
        } finally {
            await hook.unmount();
        }
    } finally {
        rmSync(activeWorkspace, { recursive: true, force: true });
        rmSync(openedWorkspace, { recursive: true, force: true });
    }
});
