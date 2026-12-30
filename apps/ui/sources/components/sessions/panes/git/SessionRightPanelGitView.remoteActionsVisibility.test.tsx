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
import { createDeferred, createMachineFixture, createSessionFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { storage } from '@/sync/domains/state/storageStore';
import type { GitNextActionMenuExtra } from './GitNextActionButton';
import type { SessionGitPaneAction } from './sessionGitPaneHeader';
import { installSessionDetailsPanelCommonModuleMocks } from '../sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness, prepareSessionPaneRuntimeForTests } from '../sessionPaneRuntimeTestHarness';

installSessionDetailsPanelCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

vi.mock('@/modal', async () => (
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module
));

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
const pending = createSessionPendingHttpBoundary('s1');
let rejectPending = false;
const rejectedPending = vi.fn();
let snapshot: ScmWorkingSnapshot;
let fetchProgressResponse: Promise<{ success: true }> | undefined;
let fetchUpstreamOid: string | undefined;
let incomingLogGate: Promise<void> | undefined;
let actionsSettings: ReturnType<typeof normalizeActionsSettingsV1> | undefined;
let answerUndoDescription: (() => unknown) | undefined;
const rpc = vi.fn(async (method: string, _input: unknown) => {
    if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
    if (method === RPC_METHODS.SCM_REMOTE_FETCH && fetchProgressResponse) return fetchProgressResponse;
    if (method === RPC_METHODS.SCM_BACKEND_DESCRIBE && answerUndoDescription) return answerUndoDescription();
    if (method === RPC_METHODS.SCM_REMOTE_FETCH && fetchUpstreamOid) {
        snapshot = { ...snapshot, fetchedAt: snapshot.fetchedAt + 1, branch: { ...snapshot.branch, upstreamOid: fetchUpstreamOid } };
        return { success: true };
    }
    if (method === RPC_METHODS.SCM_LOG_LIST) {
        const oid = snapshot.branch.upstreamOid;
        if ((_input as { range?: string }).range === 'incoming' && oid) {
            await incomingLogGate;
            return { success: true, rangeApplied: true, entries: [{
                sha: oid, shortSha: oid.slice(0, 7), subject: 'Incoming change', body: '',
                authorName: 'Test Author', authorEmail: '', timestamp: Date.now(),
            }] };
        }
        return { success: true, entries: [] };
    }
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
    features: () => {
        const response = createRootLayoutFeaturesResponse();
        response.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
        return response;
    },
    request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v2/account/settings' && actionsSettings) {
            return Response.json(AccountSettingsV2GetResponseSchema.parse({
                content: { t: 'plain', v: { actionsSettingsV1: actionsSettings } }, version: 1,
            }));
        }
        if (path === '/v2/sessions/s1/pending' && init?.method === 'POST' && rejectPending) {
            rejectedPending();
            return Response.json({ error: 'invalid-parameters' }, { status: 400 });
        }
        return pending.handle(url, init);
    },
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
    fetchProgressResponse = undefined;
    fetchUpstreamOid = undefined;
    incomingLogGate = undefined;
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
    it('shows a rejected conflict request and lets the person send it again', async () => {
        const { GitConflictNotice } = await import('./GitConflictNotice');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        pending.enqueued.clear();
        rejectedPending.mockClear();
        rejectPending = true;
        storage.getState().applySessions([createSessionFixture({
            id: 's1', serverId: runtime.serverId, active: true, pendingVersion: 2, pendingCount: 0,
            accessLevel: 'edit', canApprovePermissions: false, metadata: null,
        })]);
        const { sync } = await import('@/sync/sync');
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await getServerFeaturesSnapshot({ serverId: runtime.serverId, force: true });
        storage.getState().applySettingsLocal({ sessionMessageSendMode: 'server_pending' });
        expect((await sync.ensureSessionVisibleForMessageRoute('s1', {
            serverId: runtime.serverId, forceRefresh: true, hydrateMessages: false,
        })).kind).toBe('available');
        const screen = await renderScreen(<runtime.Wrapper>
            <GitConflictNotice sessionId="s1" serverId={runtime.serverId}
                operation={{ kind: 'merge', unresolvedCount: 1, canContinue: false, canAbort: true }}
                conflictPaths={['src/a.ts']} busy={false} onContinue={() => {}} onAbort={() => {}} />
        </runtime.Wrapper>);
        const press = () => screen.findByTestId('session-git-conflicts-ask-agent')!.props.onPress();
        const submit = vi.spyOn(sync, 'submitMessage');
        try {
            await act(async () => press());
            const send = submit.mock.results[0]?.value as Promise<unknown>;
            const refusal = await send.catch((error: unknown) => error);
            expect(rejectedPending, String(refusal)).toHaveBeenCalledOnce();
            expect(Modal.alert).toHaveBeenCalledOnce();
            expect(pending.enqueued.size).toBe(0);
            rejectPending = false;
            await act(async () => press());
            await vi.waitFor(() => expect(pending.enqueued.size).toBe(1));
            expect(Modal.alert).toHaveBeenCalledOnce();
        } finally {
            submit.mockRestore();
            rejectPending = false;
            await screen.unmount();
        }
    });

    it('opens the working tree review from Resolve without a Git write', async () => {
        const { SESSION_DETAILS_SCM_REVIEW_TAB_KEY } = await import('../details/sessionDetailsTabBuilders');
        const { GitNextActionButton } = await import('./GitNextActionButton');
        snapshot = {
            ...snapshot,
            hasConflicts: true,
            entries: ['src/a.ts', 'src/b.ts'].map(path => ({
                path, previousPath: null, kind: 'conflicted', includeStatus: 'U', pendingStatus: 'U',
                hasIncludedDelta: true, hasPendingDelta: true,
                stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0, isBinary: false },
            })),
        };
        const screen = await renderHeader();
        try {
            const button = screen.findByType(GitNextActionButton);
            expect(button.props.primary).toMatchObject({ key: 'resolve', disabled: false });
            rpc.mockClear();
            await act(async () => screen.findByTestId('session-git-header-action:resolve')?.props.onPress());
            expect(runtime.pane.scopeState?.details.activeTabKey).toBe(SESSION_DETAILS_SCM_REVIEW_TAB_KEY);
            // Conflicted files are pending changes; the review's own first choice can be the latest turn, without them.
            const reviewTab = runtime.pane.scopeState?.details.tabs.find(tab => tab.key === SESSION_DETAILS_SCM_REVIEW_TAB_KEY);
            expect(reviewTab?.resource).toMatchObject({ comparison: { kind: 'workingTree' }, view: 'files' });
            expect(rpc.mock.calls.every(([method]) => method === RPC_METHODS.SCM_STATUS_SNAPSHOT || method === RPC_METHODS.SCM_LOG_LIST)).toBe(true);
        } finally {
            await screen.unmount();
        }
    });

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
            expect(action?.menu.find((entry: SessionGitPaneAction) => entry.key === key)).toMatchObject({ disabled: true });
        } finally {
            vi.useRealTimers();
            await screen.unmount();
        }
    });

    it('replaces the incoming timeline commit after Fetch when the behind count stays the same', async () => {
        const oldUpstreamOid = 'a'.repeat(40);
        const newUpstreamOid = 'b'.repeat(40);
        fetchUpstreamOid = newUpstreamOid;
        snapshot = { ...snapshot, branch: {
            ...snapshot.branch, ahead: 0, behind: 1, headOid: 'c'.repeat(40), upstreamOid: oldUpstreamOid,
        } };
        const screen = await renderHeader();
        try {
            await screen.pressByTestIdAsync('session-rightpanel-git-subtab:history');
            await vi.waitFor(() => expect(screen.findHostByTestId(`scm-commit-entry-${oldUpstreamOid}`)).not.toBeNull());

            await screen.pressByTestIdAsync('session-git-header-action-menu');
            await vi.waitFor(() => expect(screen.findHostByTestId('session-git-action-menu:fetch')).not.toBeNull());
            await screen.pressByTestIdAsync('session-git-action-menu:fetch');
            await vi.waitFor(() => expect(rpc.mock.calls.some(([method]) => method === RPC_METHODS.SCM_REMOTE_FETCH)).toBe(true));
            await vi.waitFor(() => {
                expect(screen.findHostByTestId(`scm-commit-entry-${newUpstreamOid}`)).not.toBeNull();
                expect(screen.findHostByTestId(`scm-commit-entry-${oldUpstreamOid}`)).toBeNull();
            });
        } finally {
            await screen.unmount();
        }
    });

    it('clears the previous branch’s incoming commits while the new branch loads', async () => {
        const firstUpstreamOid = 'a'.repeat(40);
        const secondUpstreamOid = 'b'.repeat(40);
        snapshot = { ...snapshot, branch: {
            ...snapshot.branch, ahead: 0, behind: 1, upstreamOid: firstUpstreamOid,
        } };
        const screen = await renderHeader();
        const incomingLog = createDeferred<void>();
        try {
            await screen.pressByTestIdAsync('session-rightpanel-git-subtab:history');
            await vi.waitFor(() => expect(screen.findHostByTestId(`scm-commit-entry-${firstUpstreamOid}`)).not.toBeNull());

            incomingLogGate = incomingLog.promise;
            snapshot = { ...snapshot, fetchedAt: snapshot.fetchedAt + 1, branch: {
                ...snapshot.branch, head: 'feature', upstream: 'origin/feature', upstreamOid: secondUpstreamOid,
            } };
            await act(async () => {
                storage.getState().updateSessionProjectScmSnapshot('s1', snapshot, runtime.serverId);
            });
            expect(screen.findHostByTestId(`scm-commit-entry-${firstUpstreamOid}`)).toBeNull();

            await act(async () => { incomingLog.resolve(); });
            await vi.waitFor(() => expect(screen.findHostByTestId(`scm-commit-entry-${secondUpstreamOid}`)).not.toBeNull());
        } finally {
            incomingLog.resolve();
            await screen.unmount();
        }
    });

    it('reconciles SCM status once when Publish leaves the PR unchanged', async () => {
        snapshot = { ...snapshot, branch: { ...snapshot.branch, upstream: null, ahead: 0 } };
        const screen = await renderHeader();
        try {
            expect(screen.findHostByTestId('session-git-header-action:publish')).not.toBeNull();
            await screen.pressByTestIdAsync('session-git-header-action:publish');
            await flushHookEffects({ cycles: 3, turns: 3 });
            const published = rpc.mock.calls.findIndex(([method]) => method === RPC_METHODS.SCM_REMOTE_PUBLISH);
            expect(published).toBeGreaterThanOrEqual(0);
            expect(rpc.mock.calls.slice(published + 1).filter(([method]) => method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    });

    it('shows Fetch progress after its menu closes while the Machine has yet to reply', async () => {
        const fetch = createDeferred<{ success: true }>();
        fetchProgressResponse = fetch.promise;
        const screen = await renderHeader();
        try {
            expect(screen.findHostByTestId('session-git-header-action:push')).not.toBeNull();
            await screen.pressByTestIdAsync('session-git-header-action-menu');
            await vi.waitFor(() => expect(screen.findHostByTestId('session-git-action-menu:fetch')).not.toBeNull());
            await screen.pressByTestIdAsync('session-git-action-menu:fetch');
            await vi.waitFor(() => expect(rpc.mock.calls.some(([method]) => method === RPC_METHODS.SCM_REMOTE_FETCH)).toBe(true));
            expect(screen.findHostByTestId('session-git-action-menu:fetch')).toBeNull();
            expect(screen.getTextContent()).toContain('sessionGitPane.flow.action.fetching');
        } finally {
            await act(async () => { fetch.resolve({ success: true }); });
            await screen.unmount();
        }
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
