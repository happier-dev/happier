import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Href } from 'expo-router';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

// Dialog presentation is the external boundary; the real Action decision remains in-process.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { executeWorkspaceUiAction, registerMountedWorkspaceAction, resolveWorkspaceUiActionOutcome } = await import('./workspaceActionRuntime');
const { workspaceActionFailure } = await import('./workspaceActions');
const { runUniversalSearchActivation } = await import('../search/runUniversalSearchActivation');
const { createWorkspaceState, reduceWorkspaceState } = await import('./workspaceState');
const { createWorkspaceNavigationAdapter } = await import('./workspaceNavigationAdapter');
const { createWorkspaceActionAdapter } = await import('./workspaceActions');
const { resolveCompactAppDestinations } = await import('../destinations/compactAppDestinationCatalog');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { readRecentPlaces } = await import('./recentPlacesProjection');
const { storage } = await import('@/sync/domains/state/storage');
const { buildServerScopedSessionKey } = await import('@/sync/domains/session/navigation/sessionNavigationOrder');
const { rememberSessionVisit, sessionMruState } = await import('@/sync/domains/session/navigation/recentSessions');
let unregister: (() => void) | undefined;
const connections: Awaited<ReturnType<typeof restoreServerAccountForTest>>[] = [];

async function activateApprovalHome(name: string, accountId: string, additionalRequestOrigins?: readonly string[]) {
    const serverId = await homes.addHome({ name, accountId, serverUrl: `https://${name}.test`, currentAccount: true });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials = await TokenStorage.getCredentialsForServerUrl(`https://${name}.test`, { serverId });
    if (!credentials) throw new Error('Expected the saved Home credentials');
    connections.push(await restoreServerAccountForTest({ serverUrl: `https://${name}.test`, accountId,
        credentials, request: homes.request, additionalRequestOrigins }));
    await homes.requireUiApproval(serverId, 'workspace.tabs.close_all');
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Expected the fixture Home to have an applied Account runtime');
    return { serverId, scope };
}

function mountWorkspace(serverId: string) {
    let state = createWorkspaceState({ id: 'keep', target: { kind: 'session', params: { id: 'session-keep', serverId } }, pinned: true, preview: false });
    state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: {
        id: 'close', target: { kind: 'session', params: { id: 'session-close', serverId } }, pinned: false, preview: false,
    } });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
    const hrefs: string[] = [];
    let nextId = 0;
    const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog,
        dispatch: action => { state = reduceWorkspaceState(state, action); }, createId: () => `new:${++nextId}`,
        onChange: () => {}, transport: { commit: href => { hrefs.push(href); } } });
    const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, readCanvas: () => null, createId: () => `new:${++nextId}` });
    unregister = registerMountedWorkspaceAction(async request => execute(request.actionId, request.input));
    return { state: () => state, hrefs, openApproval: (href: Href) => { navigation.openHref(href as string, { mode: 'newTab' }); } };
}

describe('workspace UI Actions', () => {
    beforeEach(async () => { await homes.reset(); });

    it.each(['client_required', 'action_failed'])('presents the workspace refusal %s with its existing copy', async code => {
        await activateApprovalHome(`workspace-failure-${code}`, 'alice');
        unregister = registerMountedWorkspaceAction(async () => workspaceActionFailure(code));
        const result = await executeWorkspaceUiAction({ actionId: 'workspace.tabs.open', input: { href: '/inbox' } }, () => {});
        expect(result).toMatchObject({ ok: false, errorCode: code });
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        expect(Modal.alertAsync).toHaveBeenCalledWith(t('common.error'),
            t(code === 'client_required' ? 'errors.clientRequired' : 'common.unavailable'));
    });
    afterEach(async () => {
        unregister?.(); unregister = undefined;
        sessionMruState.set('order', []);
        standardCleanup();
        for (const connection of connections.reverse()) await connection.dispose();
        connections.length = 0;
        publishAppliedActiveServerRuntimeAvailability(false);
    });

    it.each([
        { foreground: 'work', foregroundAccount: 'alice', chosen: 'private', chosenAccount: 'bob' },
        { foreground: 'private', foregroundAccount: 'bob', chosen: 'work', chosenAccount: 'alice' },
    ])('opens the destination Account’s recent Session from $foreground to $chosen', async ({
        foreground, foregroundAccount, chosen, chosenAccount,
    }) => {
        const chosenUrl = `https://${chosen}.test`;
        const { serverId: foregroundId } = await activateApprovalHome(foreground, foregroundAccount, [chosenUrl]);
        const chosenId = await homes.addHome({ name: chosen, serverUrl: chosenUrl, accountId: chosenAccount, active: false });
        const sessionId = 'recent-session';
        const session = createSessionListRenderableSessionFixture({ id: sessionId });
        storage.setState({
            ordinarySessionListMembershipByServerId: { [foregroundId]: [sessionId], [chosenId]: [sessionId] },
            sessionListRowsByServerId: { [foregroundId]: { [sessionId]: session }, [chosenId]: { [sessionId]: session } },
        });
        const chosenKey = buildServerScopedSessionKey(sessionId, chosenId);
        rememberSessionVisit(chosenKey);
        const workspace = mountWorkspace(foregroundId);
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const place = readRecentPlaces(workspace.state(), catalog).find(row => row.id === `session:${chosenKey}`);
        if (!place) throw new Error('Expected the addressed Recent place');

        const result = await executeWorkspaceUiAction(place.request, workspace.openApproval);
        if (!result.ok) throw new Error(`Session did not open: ${result.errorCode}`);
        expect(result).toMatchObject({
            ok: true, result: { status: 'opened', address: { sessionId, serverId: chosenId } },
        });
        const { router } = await import('expo-router');
        expect(router.navigate).toHaveBeenCalledWith(
            expect.stringContaining(`/session/${sessionId}?serverId=${chosenId}`), expect.anything(),
        );
    });

    it('names the refused file when a listed filename contains a literal backslash', async () => {
        const { serverId } = await activateApprovalHome('workspace-literal-file', 'alice');
        const workspace = mountWorkspace(serverId);
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const open = (path: string) => executeWorkspaceUiAction({ actionId: 'workspace.tabs.open', input: {
            file: { target: { kind: 'session', sessionId: 'session-close', serverId }, path },
            mode: 'preview',
        } }, workspace.openApproval, path);

        expect(await open('marker-north.txt')).toMatchObject({ ok: true });
        vi.mocked(Modal.alertAsync).mockClear();

        const path = 'marker\\north.txt';
        expect(await open(path)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(Modal.alertAsync).toHaveBeenCalledWith(
            t('common.error'), t('pluginSurfaces.state.namedUnavailable', { name: path }),
        );
    });

    it('refuses an addressed Session open when the chosen Home is signed out', async () => {
        const { serverId: foregroundId } = await activateApprovalHome('work', 'alice');
        const chosenId = await homes.addHome({ name: 'Private', serverUrl: 'https://private.test', accountId: null, active: false });
        const workspace = mountWorkspace(foregroundId);
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');

        expect(await executeWorkspaceUiAction({ actionId: 'session.open',
            input: { sessionId: 'recent-session', serverId: chosenId } }, workspace.openApproval))
            .toMatchObject({ ok: false, errorCode: 'not_authenticated' });
        expect(workspace.hrefs).toEqual([]);
        expect(Modal.alertAsync).toHaveBeenCalledWith(
            t('server.homes.signInAgainTitle', { name: 'Private' }),
            t('server.homes.signInAgainDescription'),
        );
    });

    it.each(['workspace_navigation_cancelled', 'action_cancelled', 'workspace_destination_unavailable'] as const)(
        'preserves %s through the UI result projection and Search error custody', async errorCode => {
            const failures: string[] = [];
            const result = workspaceActionFailure(errorCode);
            await runUniversalSearchActivation({ dismiss: () => {},
                activate: async () => resolveWorkspaceUiActionOutcome(result),
                presentFailure: () => { failures.push('search'); } });
            expect(failures).toEqual(errorCode === 'workspace_destination_unavailable' ? ['search'] : []);
        },
    );

    it('confirms a person\'s own close-all in place, retaining every tab until the answer, and creates no Inbox approval', async () => {
        const { serverId } = await activateApprovalHome('workspace-approval', 'alice');
        const workspace = mountWorkspace(serverId);
        const confirmation = holdNativeConfirmation();
        const closing = executeWorkspaceUiAction({ actionId: 'workspace.tabs.close_all', input: { groupId: 'group:1' } }, workspace.openApproval);
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        expect(workspace.state().tabs.keep).toBeDefined();
        expect(workspace.state().tabs.close).toBeDefined();
        confirmation.settle(true);
        expect(await closing).toMatchObject({ ok: true });
        expect(workspace.state().tabs.close).toBeUndefined();
        expect(workspace.state().tabs.keep).toBeDefined();
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
    });

    it.each(['disabled', 'require', 'waive'] as const)('admits an explicit pinned close through the %s UI policy', async policy => {
        const { serverId, scope } = await activateApprovalHome(`workspace-close-${policy}`, 'alice');
        const { storage } = await import('@/sync/domains/state/storage');
        const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
        const settings = { ...storage.getState().settings, actionsSettingsV1: normalizeActionsSettingsV1({
            v: 1, actions: { 'workspace.tabs.close': policy === 'disabled' ? { enabled: false }
                : policy === 'require' ? { approvalRequiredSurfaces: ['ui'] } : {} },
            ...(policy === 'waive' ? { approvalWaivedSurfaces: { 'workspace.tabs.close': ['ui'] } } : {}),
        }) };
        storage.getState().applySettingsForScope(scope, settings, 2);
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 2 } });
        const workspace = mountWorkspace(serverId);
        // A person's own close under an Ask policy confirms in place through the native review; it creates no Inbox Artifact.
        const confirmation = policy === 'require' ? holdNativeConfirmation() : null;
        const closing = executeWorkspaceUiAction({ actionId: 'workspace.tabs.close', input: { tabId: 'keep' } }, workspace.openApproval);
        if (confirmation) {
            await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
            expect(workspace.state().tabs.keep).toBeDefined();
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
            confirmation.settle(true);
        }
        const result = await closing;
        if (policy === 'disabled') {
            expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            expect(workspace.state().tabs.keep).toBeDefined();
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
        } else if (policy === 'require') {
            expect(result).toMatchObject({ ok: true });
            expect(workspace.state().tabs.keep).toBeUndefined();
            expect(workspace.state().tabs.close).toBeDefined();
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
        } else {
            expect(result).toMatchObject({ ok: true });
            expect(workspace.state().tabs.keep).toBeUndefined();
            expect(workspace.state().tabs.close).toBeDefined();
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
        }
    });

    it('finishes a confirmed own close-all when the active Account changes while the confirmation is open', async () => {
        const { serverId } = await activateApprovalHome('workspace-original', 'alice');
        const workspace = mountWorkspace(serverId);
        const confirmation = holdNativeConfirmation();
        const closing = executeWorkspaceUiAction({ actionId: 'workspace.tabs.close_all', input: { groupId: 'group:1' } }, workspace.openApproval);
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        await activateApprovalHome('workspace-current', 'bob');
        confirmation.settle(true);
        // The person confirmed their own close of their own workspace: the answer is not an Account-bound approval.
        expect(await closing).toMatchObject({ ok: true });
        expect(workspace.state().tabs.close).toBeUndefined();
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
    });
});
