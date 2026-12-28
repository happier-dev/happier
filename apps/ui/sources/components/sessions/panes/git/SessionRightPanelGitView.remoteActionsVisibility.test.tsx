import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The static storage graph reaches the Socket.IO transport; register its external boundary before any import.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { createScmCapabilities, type ScmWorkingSnapshot } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { createMachineFixture, createSessionFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { storage } from '@/sync/domains/state/storageStore';
import type { GitNextActionMenuExtra } from './GitNextActionButton';
import { installSessionDetailsPanelCommonModuleMocks } from '../sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness, prepareSessionPaneRuntimeForTests } from '../sessionPaneRuntimeTestHarness';

installSessionDetailsPanelCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

vi.mock('@/modal', async () => (
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module
));

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
let snapshot: ScmWorkingSnapshot;
let actionsSettings: ReturnType<typeof normalizeActionsSettingsV1> | undefined;
let answerUndoDescription: (() => unknown) | undefined;
const rpc = vi.fn(async (method: string, _input: unknown) => {
    if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
    if (method === RPC_METHODS.SCM_BACKEND_DESCRIBE && answerUndoDescription) return answerUndoDescription();
    if (method === RPC_METHODS.SCM_LOG_LIST) return { success: true, entries: [] };
    if (method === RPC_METHODS.SCM_REMOTE_PUSH || method === RPC_METHODS.SCM_REMOTE_PUBLISH) return { success: true };
    return { success: false, errorCode: 'FEATURE_UNSUPPORTED' };
});
function configureSocket(socket: import('socket.io-client').Socket) {
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    vi.spyOn(socket, 'emit').mockReturnValue(socket);
    vi.spyOn(socket, 'disconnect').mockImplementation(() => {
        socket.connected = false;
        for (const listener of socket.listeners('disconnect')) listener('io client disconnect');
        return socket;
    });
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload: unknown) => {
        if (event !== 'rpc-call' || !payload || typeof payload !== 'object' || !('method' in payload) || typeof payload.method !== 'string' || !('params' in payload)) {
            throw new Error('Unexpected Socket RPC envelope');
        }
        return { ok: true, result: await rpc(payload.method.slice(payload.method.indexOf(':') + 1), payload.params) };
    });
}
await prepareSessionPaneRuntimeForTests();
const runtime = installSessionPaneRuntimeTestHarness({
    configureSocket,
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    features: () => createRootLayoutFeaturesResponse(),
    request: async (url) => new URL(String(url)).pathname === '/v2/account/settings' && actionsSettings
        ? Response.json(AccountSettingsV2GetResponseSchema.parse({
            content: { t: 'plain', v: { actionsSettingsV1: actionsSettings } }, version: 1,
        })) : null,
});
function createSnapshot(isRepo = true): ScmWorkingSnapshot {
    return {
        fetchedAt: 1, projectKey: 'm1:/repo',
        repo: { isRepo, rootPath: '/repo', backendId: 'git', mode: '.git', remotes: [], worktrees: [] },
        capabilities: createScmCapabilities({ readStatus: true, readLog: true, readDiffFile: true, changeSetModel: 'index' }),
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        stashCount: 0, hasConflicts: false, entries: [],
        totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
    };
}
beforeEach(() => {
    storage.getState().applySessions([createSessionFixture({
        id: 's1', serverId: runtime.serverId, active: true,
        metadata: { machineId: 'm1', path: '/repo', host: 'test-machine' },
    })]);
    storage.getState().applyMachines([createMachineFixture({ id: 'm1', storageMode: 'plain', activeAt: Date.now() })], true, { sourceServerId: runtime.serverId });
    storage.getState().applySettingsLocal({ scmGitPaneLayout: 'tabs' });
});
async function render() {
    const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');
    return renderScreen(<runtime.Wrapper><SessionRightPanelGitView sessionId="s1" serverId={runtime.serverId} scopeId="session:s1" /></runtime.Wrapper>);
}

beforeEach(() => {
    answerUndoDescription = undefined;
    actionsSettings = undefined;
    snapshot = createSnapshot();
    snapshot = { ...snapshot,
        repo: { ...snapshot.repo, remotes: [{ name: 'origin', fetchUrl: 'git@example.com:repo.git', pushUrl: 'git@example.com:repo.git' }] },
        capabilities: createScmCapabilities({ ...snapshot.capabilities, writeCommit: true, writeCommitPathSelection: true, writeRemotePush: true, writeRemotePull: true, writeRemoteFetch: true, writeRemotePublish: true }),
        branch: { head: 'v0.3', upstream: 'origin/v0.3', ahead: 2, behind: 0, detached: false },
    };
    storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'scm.writeOperations': true }, scmRemoteConfirmPolicy: 'never' });
    rpc.mockClear();
});
async function renderHeader() {
    const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');
    const { PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent } = await import('@/components/appShell/panes/paneHeaderSlot');
    function HeaderReader() {
        const published = usePublishedPaneHeaderContent('git');
        return <>{published?.line?.leading}{published?.action}</>;
    }
    storage.getState().updateSessionProjectScmSnapshot('s1', snapshot, runtime.serverId);
    return renderScreen(<runtime.Wrapper><PaneHeaderSlotProvider><HeaderReader /><PaneHeaderSlotScope slotKey="git">
        <SessionRightPanelGitView sessionId="s1" serverId={runtime.serverId} scopeId="session:s1" />
    </PaneHeaderSlotScope></PaneHeaderSlotProvider></runtime.Wrapper>);
}
describe('SessionRightPanelGitView (remote action visibility)', () => {
    it.each([
        { reason: 'timeout', expected: 'COMMAND_TIMEOUT', answer: () => { throw Object.assign(new Error('Machine RPC timed out'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE }); } },
        { reason: 'refusal', expected: 'BACKEND_UNAVAILABLE', answer: () => ({ success: false, errorCode: 'BACKEND_UNAVAILABLE', error: 'Checkout cannot be reached' }) },
        { reason: 'unsupported', expected: 'FEATURE_UNSUPPORTED', answer: () => ({ success: true, capabilities: createScmCapabilities() }) },
    ])('keeps the Undo $reason and writes nothing', async ({ answer, expected }) => {
        snapshot = { ...snapshot, capabilities: { ...snapshot.capabilities, writeCommitUndoLast: true },
            branch: { ...snapshot.branch, headOid: 'a'.repeat(40) } };
        const screen = await renderHeader();
        try {
            rpc.mockClear();
            actionsSettings = normalizeActionsSettingsV1({
                v: 1, actions: { [RPC_METHODS.SCM_COMMIT_UNDO_LAST]: { approvalRequiredSurfaces: ['ui'] } },
            });
            storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: actionsSettings } });
            answerUndoDescription = () => ({ success: true, isRepo: true, backendId: 'git', repoMode: '.git', capabilities: snapshot.capabilities });
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.confirm).mockReset();
            vi.mocked(Modal.confirm).mockImplementationOnce(async () => {
                answerUndoDescription = answer;
                return true;
            });
            const { GitNextActionButton } = await import('./GitNextActionButton');
            const undo = screen.findByType(GitNextActionButton)?.props.extras?.find((item: GitNextActionMenuExtra) => item.id === 'undo-last-commit');
            expect(undo?.disabled).toBe(false);
            await act(async () => undo?.onPress());
            await vi.waitFor(() => {
                const log = storage.getState().getSessionProjectScmOperationLog('s1', runtime.serverId);
                expect(log).toContainEqual(expect.objectContaining({ operation: 'commit_undo', status: 'failed', errorCode: expected }));
            });
            expect(Modal.confirm).toHaveBeenCalledOnce();
            expect(rpc.mock.calls.some(([method]) => method === RPC_METHODS.SCM_BACKEND_DESCRIBE)).toBe(true);
            expect(rpc.mock.calls.some(([method]) => method === RPC_METHODS.SCM_COMMIT_UNDO_LAST)).toBe(false);
        } finally {
            await screen.unmount();
        }
    });

    it('publishes the readable branch and Push count in the header and pushes through SCM', async () => {
        const { GitNextActionButton } = await import('./GitNextActionButton');
        const screen = await renderHeader();
        expect(screen.findHostByTestId('scm-branch-menu-trigger')).not.toBeNull();
        expect(screen.getTextContent()).toContain('v0.3');
        expect(screen.findByType(GitNextActionButton)?.props.primary).toMatchObject({ key: 'push', count: 2 });
        expect(screen.findHostByTestId('session-rightpanel-git-subtab:update')).toBeNull();
        rpc.mockClear();
        await screen.pressByTestIdAsync('session-git-header-action:push');
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(rpc.mock.calls.some(([method]) => method === RPC_METHODS.SCM_REMOTE_PUSH)).toBe(true);
    });

    it.each([
        { key: 'push', ahead: 2, behind: 0, count: 2 },
        { key: 'pull', ahead: 0, behind: 3, count: 3 },
    ])('keeps the last $key count beside the offline notice without offering a write', async ({ key, ahead, behind, count }) => {
        const { GitNextActionButton } = await import('./GitNextActionButton');
        snapshot = { ...snapshot, branch: { ...snapshot.branch, ahead, behind } };
        const screen = await renderHeader();
        try {
            expect(screen.findByType(GitNextActionButton)?.props.primary).toMatchObject({ key, count, disabled: false });
            const lastHeartbeat = Date.now();
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(lastHeartbeat + 24 * 60 * 60 * 1000);
            await act(async () => {
                storage.getState().applySessions([{ ...storage.getState().sessions.s1!, active: false }]);
                storage.getState().applyMachines([createMachineFixture({
                    id: 'm1', storageMode: 'plain', active: false, activeAt: lastHeartbeat, seq: 2, updatedAt: Date.now(),
                })], true, { sourceServerId: runtime.serverId });
            });
            expect(screen.findHostByTestId('session-rightpanel-git-paused')).not.toBeNull();
            const action = screen.findByType(GitNextActionButton)?.props;
            expect(action?.primary).toMatchObject({ key, count, disabled: true });
            expect(action?.menu.find((entry) => entry.key === key)).toMatchObject({ disabled: true });
        } finally {
            vi.useRealTimers();
            await screen.unmount();
        }
    });

    it('offers Publish when the repository has a remote but no tracking branch', async () => {
        snapshot = { ...snapshot, branch: { ...snapshot.branch, upstream: null, ahead: 0 } };
        const screen = await renderHeader();
        expect(screen.findHostByTestId('session-git-header-action:publish')).not.toBeNull();
        await screen.pressByTestIdAsync('session-git-header-action:publish');
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(rpc.mock.calls.some(([method]) => method === RPC_METHODS.SCM_REMOTE_PUBLISH)).toBe(true);
    });

    it('keeps Push secondary when a selected change and persisted message make commit ready', async () => {
        const { GitNextActionButton } = await import('./GitNextActionButton');
        const { SessionRightPanelGitCommitTabContent } = await import('./SessionRightPanelGitCommitTabContent');
        const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        writeExistingSessionDraft({ scope: { serverId: runtime.serverId, accountId: 'account-a' }, sessionId: 's1', patch: { scmCommitMessageV1: 'Keep the change' } });
        snapshot = { ...snapshot, entries: [{
            path: 'src/a.ts', previousPath: null, kind: 'modified', includeStatus: ' ', pendingStatus: 'M',
            hasIncludedDelta: false, hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false },
        }] };
        storage.getState().markSessionProjectScmCommitSelectionPaths('s1', ['src/a.ts'], runtime.serverId);
        const screen = await renderHeader();
        expect(screen.findByType(SessionRightPanelGitCommitTabContent)?.props.commitDraftMessage).toBe('Keep the change');
        expect(screen.findByType(GitNextActionButton)?.props.primary).toMatchObject({ key: 'push', count: 2, emphasis: 'secondary' });
    });

    it('keeps the branch readable while policy denies writes, forms and selection', async () => {
        storage.getState().applySettingsLocal({ featureToggles: { 'scm.writeOperations': false } });
        const { SessionRightPanelGitCommitTabContent } = await import('./SessionRightPanelGitCommitTabContent');
        const screen = await renderHeader();
        expect(screen.findHostByTestId('scm-branch-menu-trigger')).not.toBeNull();
        expect(screen.findHostByTestId('session-git-writes-off')).not.toBeNull();
        expect(screen.root.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('session-git-header-action'))).toHaveLength(0);
        expect(screen.findByType(SessionRightPanelGitCommitTabContent)?.props).toMatchObject({ commitWriteEnabled: false, commitSelectionUiEnabled: false });
    });
});
