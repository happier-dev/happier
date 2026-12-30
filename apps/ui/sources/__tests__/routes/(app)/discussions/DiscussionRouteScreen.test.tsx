import { createSessionDraftAccountStorageFixture } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import * as React from 'react';
import { Dimensions } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFailed, vi } from 'vitest';

import { createDeferred, flushHookEffects, renderScreen, withPopoverWebGlobals } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerDiscussionThreadForTests, createAccountTokenForTests, createHomeGovernanceHarness, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { installSessionPaneRuntimeTestHarness, prepareSessionPaneRuntimeForTests } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { installSessionRouteCommonModuleMocks } from '@/__tests__/routes/(app)/session/[id]/sessionRouteTestHelpers';
import { AppShellColumnContext } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerReplaceSpy = vi.fn();
const routerPushSpy = vi.fn();
const viewport = vi.hoisted(() => ({ width: 800, height: 600, scale: 1, fontScale: 1 }));
let routeFocused = true;
let routeParams: { discussionId: string; serverId?: string; messageId?: string; returnArtifactId?: string } = {
    discussionId: 'discussion-1',
};
let navigationBoundary: ReturnType<typeof import('@/dev/testkit/mocks/reactNavigation').createReactNavigationNativeMock>;

installSessionRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Dimensions: { get: () => viewport } });
    },
    unistyles: async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock({
        rt: { screen: viewport, orientation: 'landscape' },
    }),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module,
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const boundary = createExpoRouterMock({ router: { replace: routerReplaceSpy, push: routerPushSpy } });
        return { ...boundary.module, useLocalSearchParams: () => routeParams };
    },
    nativeNavigation: async () => {
        const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
        navigationBoundary = createReactNavigationNativeMock({ navigation: { isFocused: () => routeFocused } });
        return navigationBoundary;
    },
});

// The host renderer has no measured viewport; keep the real transcript shell
// and row projection while replacing only the native recycler/layout boundary.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module;
});

await prepareSessionPaneRuntimeForTests();
// Load the screen's module graph here: a cold load inside the first case can spend its whole time budget.
await import('@/components/discussions/DiscussionRouteScreen');
const homes = createHomeGovernanceHarness();
const runtime = installSessionPaneRuntimeTestHarness({ sessionId: 'session-1',
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    features: () => {
        const features = createRootLayoutFeaturesResponse();
        for (const id of ['sharing.session', 'sessions.conversations'] as const) {
            if (!tryWriteServerEnabledBitInPlace(features, id, true)) throw new Error(`Cannot enable ${id}`);
        }
        return features;
    },
    request: async (url, init) => new URL(String(url)).pathname.startsWith('/v1/discussions')
        ? homes.request(url, init) : null,
});

beforeEach(() => {
    Object.assign(viewport, { width: 800, height: 600 });
    routeParams = { discussionId: 'discussion-1', serverId: runtime.serverId };
    routeFocused = true;
    routerReplaceSpy.mockClear();
    routerPushSpy.mockClear();
});
afterEach(async () => { await homes.reset(); });

async function discussionRoute(kind: 'list' | 'discussion' | 'new' = 'discussion', columnVisible = false, presented?: boolean) {
    // The SDK context establishes a standalone screen. Its focus measurement is
    // the native boundary; Home qualification and the view are real.
    const { DiscussionRouteScreen } = await import('@/components/discussions/DiscussionRouteScreen');
    const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const route = <DiscussionRouteScreen kind={kind} />;
    return <runtime.Wrapper>
        <navigationBoundary.NavigationContext.Provider value={navigationBoundary.useNavigation()}>
            <AppShellColumnContext.Provider value={{ present: columnVisible, columnVisible }}>
                {presented === undefined ? route : <DestinationInstanceContext.Provider value={{
                    tabId: 'discussion', ref: { kind: 'discussions', params: routeParams }, pathname: '/discussions/discussion-1', stackOwned: true,
                    focused: false, visible: presented, isFocused: () => false,
                }}>
                    <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
                        {route}
                    </PluginSurfaceFocusEligibilityProvider>
                </DestinationInstanceContext.Provider>}
            </AppShellColumnContext.Provider>
        </navigationBoundary.NavigationContext.Provider>
    </runtime.Wrapper>;
}

async function renderDiscussionRoute(...route: Parameters<typeof discussionRoute>) {
    return renderScreen(await discussionRoute(...route));
}

/** Message bodies render as Markdown, so their text sits below the content host. */
function hostText(node: ReactTestInstance | string | null): string {
    if (node === null) return '';
    return typeof node === 'string' ? node : node.children.map(hostText).join('');
}

describe('DiscussionRouteScreen', () => {
    it.each([true, false])('loads the shown unfocused thread with column visibility %s and stable external snapshots', async (columnVisible) => {
        Object.assign(viewport, { width: 1440, height: 940 });
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        answerDiscussionThreadForTests(homes, serverId, { accountId: 'account-a', loseCreate: false, loseFirstRejoin: false });
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        const client = createDiscussionClient({ scope: runtime.accountScope!, availability: 'available' });
        const created = await client.create({ creationLocalId: 'snapshot-create', messageLocalId: 'snapshot-first-message',
            title: 'Loaded conversation', content: { v: 1, parts: [{ t: 'text', text: 'Committed conversation content' }] } });
        expect(created.kind).toBe('succeeded');
        routeParams = { discussionId: 'committed-thread', serverId };
        let phase = 'mounting route';
        onTestFailed(() => console.error('Discussion snapshot phase:', phase,
            'requests:', homes.requests.map(request => request.path)));
        const errors = vi.spyOn(console, 'error');
        const before = homes.requests.length;
        const screen = await renderDiscussionRoute('discussion', columnVisible, false);
        try {
            await act(async () => { await flushHookEffects(); });
            expect(homes.requests.slice(before).filter(request => request.path.startsWith('/v1/discussions/'))).toEqual([]);
            await screen.update(await discussionRoute('discussion', columnVisible, true));
            expect(screen.findByType(SurfaceStateSizeProvider).props.size).toBe('page');
            phase = 'waiting for loaded detail';
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-discussion-details')).not.toBeNull());
            expect(screen.findHostByTestId('discussion-right-sidebar-action-rail')).not.toBeNull();
            phase = 'waiting for committed message';
            await waitForHomeGovernance(() => expect(hostText(screen.findHostByTestId('session-discussion-message-content-committed-root'))).toContain('Committed conversation content'));
            expect(screen.findAllByTestId('session-discussion-details-state')).toHaveLength(0);
            const { readRegisteredDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
            const repository = readRegisteredDiscussionRepository(runtime.accountScope!, { serverId: runtime.accountScope!.serverId });
            expect(repository).not.toBeNull();
            expect(repository!.getSnapshot()).toBe(repository!.getSnapshot());
            expect(repository!.getListSnapshot()).toBe(repository!.getListSnapshot());
            expect(errors.mock.calls.filter(args => args.some(value => /getSnapshot.*cached|maximum update depth/i.test(String(value))))).toEqual([]);
        } finally {
            await screen.unmount();
            errors.mockRestore();
        }
    });

    it('asks which Discussion to open when no list beside the page reads them', async () => {
        Object.assign(viewport, { width: 1440, height: 940 });
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        homes.answer(serverId, 'GET /v1/discussions', { body: { discussions: [], nextCursor: null } });
        routeParams = { serverId } as typeof routeParams;
        // The column stands beside the page but shows another list (My work), so only the page can ask.
        const screen = await renderDiscussionRoute('list', true);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('discussions-index-invite')).not.toBeNull());
        } finally {
            await screen.unmount();
        }
    });

    it('says that the Discussions could not be read, and reads them again from there', async () => {
        Object.assign(viewport, { width: 1440, height: 940 });
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        const list = 'GET /v1/discussions';
        homes.answer(serverId, list, { status: 500, body: { error: 'internal' } });
        routeParams = { serverId } as typeof routeParams;
        const screen = await renderDiscussionRoute('list', true);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('discussions-index-error')).not.toBeNull());
            // Nothing is known to open yet, and nothing says that there is none.
            expect(screen.findByTestId('discussions-index-idle')).toBeNull();
            expect(screen.findByTestId('discussions-index-invite')).toBeNull();
            homes.answer(serverId, list, { body: { discussions: [], nextCursor: null } });
            await screen.pressByTestIdAsync('discussions-index-error-action');
            await waitForHomeGovernance(() => expect(screen.findByTestId('discussions-index-invite')).not.toBeNull());

            answerDiscussionThreadForTests(homes, serverId, { accountId: 'account-a', loseCreate: false, loseFirstRejoin: false });
            const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
            const created = await createDiscussionClient({ scope: runtime.accountScope!, availability: 'available' }).create({
                creationLocalId: 'index-create', messageLocalId: 'index-first-message',
                title: 'Known conversation', content: { v: 1, parts: [{ t: 'text', text: 'Something to open' }] } });
            expect(created.kind).toBe('succeeded');
            const { readRegisteredDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
            const repository = readRegisteredDiscussionRepository(runtime.accountScope!, { serverId: runtime.accountScope!.serverId })!;
            await act(async () => { await repository.refreshList('active'); });
            await waitForHomeGovernance(() => expect(screen.findByTestId('discussions-index-idle')).not.toBeNull());
            // A failed refresh keeps what is known: there still is one to open.
            homes.answer(serverId, list, { status: 500, body: { error: 'internal' } });
            await act(async () => { await repository.refreshList('active'); });
            expect(repository.getListSnapshot().lists.active.status).not.toBe('ready');
            expect(screen.findByTestId('discussions-index-idle')).not.toBeNull();
            expect(screen.findByTestId('discussions-index-error')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('leads to the Team\'s sign-in when only that keeps this person from the conversation', async () => {
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        const refusal = { status: 403, body: { error: 'team_authentication_required', signInTeamId: 'team-acme' } };
        homes.answer(serverId, '/v1/discussions/team-thread', refusal);
        homes.answer(serverId, '/v1/discussions/team-thread/messages', refusal);
        routeParams = { discussionId: 'team-thread', serverId };
        const { t } = await import('@/text');
        const screen = await renderDiscussionRoute();
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-discussion-team-sign-in-required')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('teams.entry.ssoRequiredTitle'));
            expect(screen.getTextContent()).not.toContain(t('sessionConversation.discussion.revokedTitle'));
            await screen.pressByTestIdAsync('session-discussion-team-sign-in-required-action');
            const { router } = await import('expo-router');
            const target = new URL(String(vi.mocked(router.push).mock.calls.at(-1)?.[0]), 'https://app.example.test');
            expect(target.pathname).toBe('/teams/team-acme/sign-in');
            expect(target.searchParams.get('serverId')).toBe(runtime.serverIdentityId);
        } finally { await screen.unmount(); }
    });

    it('says only that a Discussion is not available to somebody who never had it, and that access ended to somebody who did', async () => {
        Object.assign(viewport, { width: 1440, height: 940 });
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        answerDiscussionThreadForTests(homes, serverId, { accountId: 'account-a', loseCreate: false, loseFirstRejoin: false });
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        const created = await createDiscussionClient({ scope: runtime.accountScope!, availability: 'available' }).create({
            creationLocalId: 'held-create', messageLocalId: 'held-first-message',
            title: 'Held conversation', content: { v: 1, parts: [{ t: 'text', text: 'Content this device held' }] } });
        expect(created.kind).toBe('succeeded');
        const refuse = (discussionId: string) => {
            for (const path of ['', '/messages']) homes.answer(serverId, `/v1/discussions/${discussionId}${path}`,
                { status: 404, body: { error: 'discussion_not_found' } });
        };
        refuse('never-shared');
        const { t } = await import('@/text');
        const lost = t('sessionConversation.discussion.revokedTitle');
        const neutral = t('embed.errors.unavailable');

        routeParams = { discussionId: 'never-shared', serverId };
        const outsider = await renderDiscussionRoute();
        try {
            await waitForHomeGovernance(() => expect(outsider.getTextContent()).toContain(neutral));
            expect(outsider.getTextContent()).toContain(t('errors.sessionDeletedDescription'));
            expect(outsider.getTextContent()).not.toContain(lost);
            expect(outsider.getTextContent()).not.toContain(t('sessionConversation.discussion.revokedReason'));
        } finally { await outsider.unmount(); }

        routeParams = { discussionId: 'committed-thread', serverId };
        const reader = await renderDiscussionRoute();
        try {
            await waitForHomeGovernance(() => expect(hostText(reader.findHostByTestId('session-discussion-message-content-committed-root'))).toContain('Content this device held'));
            refuse('committed-thread');
            const { readRegisteredDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
            const repository = readRegisteredDiscussionRepository(runtime.accountScope!, { serverId: runtime.accountScope!.serverId })!;
            // A second refused read must not forget what the first one withdrew.
            for (let read = 0; read < 2; read += 1) {
                await act(async () => { await repository.refreshDiscussion('committed-thread'); });
                await waitForHomeGovernance(() => expect(reader.getTextContent()).toContain(lost));
                expect(reader.getTextContent()).not.toContain(neutral);
            }
        } finally { await reader.unmount(); }
    });

    it('opens the committed Discussion at its captured Home without waiting for remote draft acknowledgement', async () => {
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        const thread = answerDiscussionThreadForTests(homes, serverId, { accountId: 'account-a', loseCreate: false, loseFirstRejoin: false });
        const { configureSessionDraftRepository, flushSessionDraftLocally, getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { createSessionDraftCipher } = await import('@/sync/encryption/sessionDraftEncryption');
        const scope = runtime.accountScope!;
        const pendingClear = createDeferred<void>();
        let clearStarted = false;
        configureSessionDraftRepository({ scope, syncEnabled: true,
            cipher: createSessionDraftCipher({ accountStorage: createSessionDraftAccountStorageFixture('plain'), getSessionContext: () => null, randomBytes: length => new Uint8Array(length) }),
            transport: {
                read: async () => ({ status: 'absent' }),
                list: async () => ({ items: [] }),
                mutate: async ({ address, expectedRevision, content }) => {
                    // An emptied draft crosses the canonical transport as a tombstone.
                    if (thread.stored() && content === null) {
                        clearStarted = true;
                        await pendingClear.promise;
                    }
                    return { status: 'updated', record: { address, content,
                        revision: expectedRevision === 'absent' ? 0 : expectedRevision + 1, createdAt: 1, updatedAt: 2 } };
                },
            },
        });
        routeParams = { discussionId: '', serverId };
        const screen = await renderDiscussionRoute('new');
        let phase = 'waiting for creation form';
        onTestFailed(() => console.error('Discussion creation phase:', phase,
            'committed:', Boolean(thread.stored()), 'clear started:', clearStarted,
            'requests:', homes.requests.map(request => request.path)));
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-discussion-title')).not.toBeNull());
            await act(async () => {
                screen.changeTextByTestId('session-discussion-title', 'Create and open');
                screen.changeTextByTestId('new-session-composer-input', 'The first committed message');
            });
            phase = 'waiting for enabled send';
            await waitForHomeGovernance(() => expect(screen.findByTestId('new-session-composer-send')?.props.disabled).toBe(false));
            phase = 'submitting';
            await screen.pressByTestIdAsync('new-session-composer-send');
            phase = 'waiting for remote draft clear';
            await waitForHomeGovernance(() => expect(clearStarted).toBe(true));
            await flushSessionDraftLocally({ scope });
            await flushHookEffects();
            expect(routerReplaceSpy).toHaveBeenCalledWith(`/discussions/committed-thread?serverId=${encodeURIComponent(runtime.serverId)}&sourceSurface=discussions`);
            expect(getSessionDraftSnapshot(scope, { kind: 'newDiscussion' })?.localSupplement.discussionMutationAttempt).toBeUndefined();
        } finally {
            pendingClear.resolve();
            await flushHookEffects();
            await screen.unmount();
            configureSessionDraftRepository({ syncEnabled: false });
        }
    });

    it('opens a Home Discussion without a parent Session route or hydration', async () => {
        const { resolveInboxItemPageRoute } = await import('@/components/inbox/inboxItemFocus');
        const href = resolveInboxItemPageRoute({ kind: 'discussion', serverId: runtime.serverId,
            id: 'discussion-1', messageId: 'committed-root' });
        const route = new URL(href, 'https://ui.invalid');
        routeParams = { discussionId: 'discussion-1', serverId: route.searchParams.get('serverId')!,
            messageId: route.searchParams.get('messageId')! };
        const { DiscussionDetailsView } = await import('@/components/discussions/DiscussionDetailsView');
        const screen = await renderDiscussionRoute();

        expect(screen.findByType(DiscussionDetailsView).props).toMatchObject({
            active: true,
            standaloneSurface: true,
            target: {
                kind: 'discussion',
                address: { serverId: runtime.serverId },
                discussionId: 'discussion-1',
                messageId: 'committed-root',
            },
        });
        expect(screen.findByType(DiscussionDetailsView).props.target.address).not.toHaveProperty('sessionId');
        expect(screen.findAllByTestId('session-discussion-route-loading')).toHaveLength(0);
    });

    it('keeps Back when the link names no Discussion it can open, so the page is never a dead end', async () => {
        routeParams = { serverId: runtime.serverId } as typeof routeParams;
        const screen = await renderDiscussionRoute('discussion');
        try {
            expect(screen.findAllByTestId('discussion-unavailable')).not.toHaveLength(0);
            await screen.pressByTestIdAsync('unavailable-destination.back');
            // A cold link has nothing behind it, so Back leaves for this Home's Discussions.
            expect(routerReplaceSpy).toHaveBeenCalledWith(`/discussions?serverId=${encodeURIComponent(runtime.serverId)}`);
        } finally { await screen.unmount(); }
    });

    it('returns to the Doc on the Home named by a cold Discussion link', async () => {
        const otherHome = await homes.addHome({ name: 'Other Home', serverUrl: 'https://other-doc-home.test', active: false });
        const returnArtifactId = 'shared-doc-id';

        for (const serverId of [runtime.serverId, otherHome]) {
            routeParams = { discussionId: '', serverId, returnArtifactId };
            routerReplaceSpy.mockClear();
            const screen = await renderDiscussionRoute();
            try {
                await screen.pressByTestIdAsync('unavailable-destination.back');
                expect(routerReplaceSpy).toHaveBeenCalledExactlyOnceWith(
                    `/artifacts/${returnArtifactId}?serverId=${encodeURIComponent(serverId)}`,
                );
            } finally { await screen.unmount(); }
        }
    });

    it('opens this Home\'s Discussions from a cold link without a Home once the Account is admitted', async () => {
        const { publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        routeParams = {} as typeof routeParams;
        // A cold launch mounts the route before the Home's runtime is applied, so no Account scope exists yet.
        publishAppliedActiveServerRuntimeAvailability(false);
        let screen: Awaited<ReturnType<typeof renderDiscussionRoute>> | undefined;
        try {
            screen = await renderDiscussionRoute('list');
            await act(async () => { publishAppliedActiveServerRuntimeAvailability(true); });
            expect(screen.findAllByTestId('discussion-unavailable')).toHaveLength(0);
            expect(routerReplaceSpy).toHaveBeenCalledWith(`/discussions?serverId=${encodeURIComponent(runtime.serverId)}`);
        } finally {
            publishAppliedActiveServerRuntimeAvailability(true);
            await screen?.unmount();
        }
    });

    it('keeps Participants and management reachable on a Classic phone and retains the draft in Cockpit', async () => {
        Object.assign(viewport, { width: 390, height: 844 });
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        answerDiscussionThreadForTests(homes, serverId, { accountId: 'account-a', loseCreate: false, loseFirstRejoin: false });
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        const client = createDiscussionClient({ scope: runtime.accountScope!, availability: 'available' });
        const created = await client.create({ creationLocalId: 'classic-phone-create', messageLocalId: 'classic-phone-message',
            title: 'Phone discussion', content: { v: 1, parts: [{ t: 'text', text: 'First message' }] } });
        expect(created.kind).toBe('succeeded');
        routeParams = { discussionId: 'committed-thread', serverId };
        const { getStorage } = await import('@/sync/domains/state/storage');
        getStorage().getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'classic' });
        const restorePopoverWebGlobals = withPopoverWebGlobals();
        const dimensions = vi.spyOn(Dimensions, 'get').mockImplementation(() => viewport);
        const screen = await renderDiscussionRoute();
        try {
            await waitForHomeGovernance(() => expect(hostText(screen.findHostByTestId('session-discussion-message-content-committed-root'))).toContain('First message'));
            expect(screen.findByType(SurfaceStateSizeProvider).props.size).toBe('phone');
            await screen.pressByTestIdAsync('discussion-participants-toggle');
            expect(screen.findByTestId('discussion-participants-panel')).not.toBeNull();
            await screen.pressByTestIdAsync('discussion-participants-done');

            const { PageHeaderMenu } = await import('@/components/ui/layout/PageHeaderEntityParts');
            const menu = screen.findAllByType(PageHeaderMenu).find(node => node.props.triggerTestID === 'session-discussion-actions-menu');
            expect(menu?.props.actions.map((action: { id: string }) => action.id)).toEqual(expect.arrayContaining(['rename', 'storage']));
            await act(async () => menu!.props.actions.find((action: { id: string }) => action.id === 'storage').onSelect());
            expect(routerPushSpy).toHaveBeenCalledWith(expect.stringContaining('/discussions/storage?serverId='));
            await act(async () => screen.changeTextByTestId('new-session-composer-input', 'Keep this draft'));
            await act(async () => getStorage().getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'cockpit' }));
            expect(screen.findByTestId('new-session-composer-input')?.props.value).toBe('Keep this draft');
            expect(screen.findAllByTestId('discussion-participants-toggle')).toHaveLength(0);
            await act(async () => getStorage().getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'classic' }));
            const classicMenu = screen.findAllByType(PageHeaderMenu).find(node => node.props.triggerTestID === 'session-discussion-actions-menu');
            await act(async () => classicMenu!.props.actions.find((action: { id: string }) => action.id === 'rename').onSelect());
            expect(screen.findByTestId('session-discussion-rename-input')?.props.value).toBe('Phone discussion');
        } finally {
            await screen.unmount();
            dimensions.mockRestore();
            restorePopoverWebGlobals();
            getStorage().getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'classic' });
        }
    });

    it('keeps an edited decision sheet mounted across desktop and phone layouts', async () => {
        const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl: 'https://session-pane.test',
            serverIdentityId: runtime.serverIdentityId, accountId: runtime.accountScope!.accountId,
            credentials: runtime.credentials, active: false });
        answerDiscussionThreadForTests(homes, serverId, { accountId: 'account-a', loseCreate: false, loseFirstRejoin: false });
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        const client = createDiscussionClient({ scope: runtime.accountScope!, availability: 'available' });
        const created = await client.create({ creationLocalId: 'decision-resize-create', messageLocalId: 'decision-resize-message',
            title: 'Decision continuity', content: { v: 1, parts: [{ t: 'text', text: 'Keep the resize draft' }] } });
        expect(created.kind).toBe('succeeded');
        routeParams = { discussionId: 'committed-thread', serverId };
        const { getStorage } = await import('@/sync/domains/state/storage');
        getStorage().getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'cockpit' });
        const { DiscussionRouteScreen } = await import('@/components/discussions/DiscussionRouteScreen');
        const frame = (columnVisible: boolean) => <runtime.Wrapper>
            <navigationBoundary.NavigationContext.Provider value={navigationBoundary.useNavigation()}>
                <AppShellColumnContext.Provider value={{ present: columnVisible, columnVisible }}>
                    <DiscussionRouteScreen kind="discussion" />
                </AppShellColumnContext.Provider>
            </navigationBoundary.NavigationContext.Provider>
        </runtime.Wrapper>;
        const restorePopoverWebGlobals = withPopoverWebGlobals();
        const screen = await renderScreen(frame(true));
        try {
            const { DiscussionMessageMenu } = await import('@/components/discussions/DiscussionMessageMenu');
            await waitForHomeGovernance(() => expect(screen.findByType(DiscussionMessageMenu).props.saveDecision).toBe(true));
            await act(async () => screen.findByType(DiscussionMessageMenu).props.onSelect('saveDecision'));
            await act(async () => screen.changeTextByTestId('save-memory-decision.text', 'Draft survives rotation'));

            Object.assign(viewport, { width: 390, height: 844 });
            await screen.update(frame(false));
            expect(screen.findByTestId('save-memory-decision.text')?.props.value).toBe('Draft survives rotation');

            Object.assign(viewport, { width: 1440, height: 940 });
            await screen.update(frame(true));
            expect(screen.findByTestId('save-memory-decision.text')?.props.value).toBe('Draft survives rotation');
        } finally {
            await act(async () => getStorage().getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'classic' }));
            await screen.unmount();
            restorePopoverWebGlobals();
        }
    });

    it('keeps the Discussion mounted without declaring it visible when the native route loses focus', async () => {
        routeFocused = false;
        const { DiscussionDetailsView } = await import('@/components/discussions/DiscussionDetailsView');
        const screen = await renderDiscussionRoute();

        expect(screen.findByType(DiscussionDetailsView).props).toMatchObject({
            active: false,
            standaloneSurface: true,
            target: { address: { serverId: runtime.serverId } },
        });
    });

    it.each(['discussion', 'list'] as const)('leaves the page opened above a covered %s in place and names its Home once it is shown again', async (kind) => {
        // A link without a Home keeps its native scene below the Team sign-in opened from it.
        routeParams = (kind === 'list' ? {} : { discussionId: 'discussion-1' }) as typeof routeParams;
        routeFocused = false;
        const { t } = await import('@/text');
        const screen = await renderDiscussionRoute(kind);
        try {
            await act(async () => { await flushHookEffects(); });
            expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
            expect(routerReplaceSpy).not.toHaveBeenCalled();

            routeFocused = true;
            await screen.update(await discussionRoute(kind));
            const query = `serverId=${encodeURIComponent(runtime.serverId)}`;
            await waitForHomeGovernance(() => expect(routerReplaceSpy).toHaveBeenCalledWith(kind === 'list'
                ? `/discussions?${query}` : `/discussions/discussion-1?${query}&sourceSurface=discussions`));
        } finally { await screen.unmount(); }
    });
});
