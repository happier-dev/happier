import * as React from 'react';
import { StyleSheet, type PressableProps, type View as NativeView } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { presentCollectionFilterValues, readMountedCollectionFilter } from '@/dev/testkit/harness/collectionFilterDriver';

import { tryWriteServerEnabledBitInPlace} from '@happier-dev/protocol/features/serverEnabledBit';
import { type DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { DiscussionsList } from '@/components/discussions/DiscussionsList';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { normalizePluginInstalledUiDeclarations, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { clearDiscussionRepositoryRegistryForTests } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1, type DiscussionListFilterV1 } from '@happier-dev/protocol/discussions/listing/discussionListFilterV1';

import type { DiscussionActivityItem } from '@/components/discussions/discussionActivityItems';
import { SessionConversationsBody } from '@/components/sessions/conversations/SessionConversationsBody';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { createRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { readRegisteredDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';

const credentials = vi.hoisted(() => ({ serverId: '', accountId: 'conversations-account' }));
const discussionApi = vi.hoisted(() => ({ list: vi.fn(), archive: vi.fn(), restore: vi.fn() }));
const navigation = vi.hoisted(() => ({ push: vi.fn(), pathname: '/discussions', params: {} as Record<string, string> }));
const rowCounters = vi.hoisted(() => new Map<string, ReturnType<typeof createRenderCommitCounter>>());
const listViewport = vi.hoisted(() => ({ renderItemLimit: undefined as number | undefined }));
let restoreAppliedHome: (() => void) | undefined;

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: navigation.push }, pathname: () => navigation.pathname, params: () => navigation.params }).module;
});

vi.mock('react-native', async () => {
    const React = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    const native = await createReactNativeWebMock();
    // Count the real row at its native presentation boundary; no row or domain logic is mocked.
    const Pressable = React.forwardRef<NativeView, PressableProps>((props, ref) => {
        const id = props.testID ?? '';
        const counter = React.useMemo(() => {
            const existing = rowCounters.get(id);
            if (existing) return existing;
            const counter = createRenderCommitCounter();
            if (/^session-discussion-row-(?:active|archived)-\d+$/.test(id)) rowCounters.set(id, counter);
            return counter;
        }, [id]);
        useRenderCommitCounter(counter);
        return React.createElement(native.Pressable, { ...props, ref });
    });
    return createReactNativeWebMock({
        Pressable,
        useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
        ...createCapturingFlatListMock(listViewport).module,
    });
});

// HTTP is the replaced boundary. The repository, the canonical Agent activity
// owner, the pane workspace and the section projection stay real.
vi.mock('@/sync/api/discussions/discussionActions', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/api/discussions/discussionActions')>()),
    createDiscussionClient: () => ({
        list: discussionApi.list,
        get: vi.fn(),
        read: vi.fn(),
        create: vi.fn(),
        post: vi.fn(),
        rename: vi.fn(),
        archive: discussionApi.archive,
        restore: discussionApi.restore,
        readState: vi.fn(),
    }),
}));

// Device credential storage is the boundary; scope resolution stays real.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: {
            getCredentialsForServerUrl: async (_url, options) => options?.serverId === credentials.serverId ? {
                token: `header.${Buffer.from(JSON.stringify({ sub: credentials.accountId })).toString('base64')}.signature`,
                secret: 'test-secret',
            } : null,
        },
    });
});

afterEach(() => {
    standardCleanup();
    restoreAppliedHome?.();
    restoreAppliedHome = undefined;
    clearDiscussionRepositoryRegistryForTests();
    storage.setState(storage.getInitialState(), true);
    resetServerFeaturesClientForTests();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    rowCounters.clear();
    listViewport.renderItemLimit = undefined;
    navigation.pathname = '/discussions';
    navigation.params = {};
});

async function renderConversations(options: Readonly<{
    activeDifferentHome?: boolean;
    conversationsEnabled?: boolean;
    credentialAvailable?: boolean;
    requestedAccountId?: string;
    homeList?: boolean;
    column?: boolean;
    savedFilter?: DiscussionListFilterV1;
    pluginUiProjection?: PluginUiProjectionModel;
}> = {}) {
    await loadSyncSingletonForTests();
    const activeProfile = options.activeDifferentHome
        ? await upsertServerProfile({ name: 'Active Home', serverUrl: 'https://active.example.test' })
        : null;
    const profile = await upsertServerProfile({ name: 'Conversations Home', serverUrl: 'https://conversations.example.test' });
    const features = createRootLayoutFeaturesResponse();
    const enabledFeatures = options.conversationsEnabled === false
        ? ['sharing.session'] as const
        : ['sharing.session', 'sessions.conversations'] as const;
    for (const feature of enabledFeatures) {
        if (!tryWriteServerEnabledBitInPlace(features, feature, true)) throw new Error(`Unable to enable ${feature}`);
    }
    primeServerFeaturesSnapshot({ serverId: profile.id, snapshot: { status: 'ready', features } });
    credentials.serverId = options.credentialAvailable === false ? 'unbound-home' : profile.id;
    const activeServerId = activeProfile?.id ?? profile.id;
    await setActiveServerId(activeServerId, { scope: 'device' });
    const settingsScope = { serverId: activeServerId, accountId: activeProfile ? 'active-account' : credentials.accountId };
    storage.setState(() => ({ profileScope: settingsScope, settingsScope, settingsVersion: 1 }));
    if (options.savedFilter) {
        const { CollectionSpacesV1Schema } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
        const { selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
        storage.setState(current => ({ settings: { ...current.settings,
            collectionSpacesV1: CollectionSpacesV1Schema.parse({ v: 1, spaces: [{ entityKind: 'discussion', id: 'review', name: 'Review',
                icon: { kind: 'icon', name: 'list' }, filter: options.savedFilter, includeNeedsYouEverywhere: false }] }),
        } }));
        expect(await selectCollectionSpace(settingsScope, 'discussion', 'review')).toBeUndefined();
    }

    const list = options.homeList ? <DiscussionsList
            address={{ serverId: profile.id }}
            scope={{ serverId: profile.id, accountId: options.requestedAccountId ?? credentials.accountId }}
            presentation={options.column ? 'column' : 'pane'}
        /> : <SessionConversationsBody
                address={{ serverId: profile.id, sessionId: 'conversation-session' }}
                scope={{ serverId: profile.id, accountId: options.requestedAccountId ?? credentials.accountId }}
            />;
    if (!options.pluginUiProjection) return { profile, screen: await renderScreen(list) };

    const previousHome = getAppliedActiveServerSnapshot();
    const wasAvailable = isAppliedActiveServerRuntimeAvailable();
    restoreAppliedHome = () => publishAppliedActiveServerSnapshot(previousHome, wasAvailable);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    expect(accountLifetime?.scope).toEqual(settingsScope);
    expect(accountLifetime?.isCurrent()).toBe(true);
    const screen = await renderScreen(
        <AppShellPluginUiProjectionValueProvider value={{
            pluginUiProjection: options.pluginUiProjection,
            pluginBrowserProjection: null,
            phase: 'current',
            interactionEnabled: true,
            machineId: null,
            serverId: activeServerId,
            platform: 'web',
            accountLifetime,
            reloadConnectedAccountProjection() {},
            clientExecutableActivation: { status: 'ready' },
            reloadClientExecutables() {},
        }}>
            {list}
        </AppShellPluginUiProjectionValueProvider>
    );
    return { profile, screen };
}

function summary(id: string, input: Readonly<{
    title: string;
    archivedAt?: number | null;
    messageSeq?: number;
    recentAuthorAccountIds?: readonly string[];
    anchorSessionId?: string | null;
}>): DiscussionOpenedSummaryV1 {
    const messageSeq = input.messageSeq ?? 1;
    return {
        id,
        ownerAccountId: credentials.accountId,
        encryptionMode: 'plain',
        access: 'owner',
        keyReadiness: true,
        dataEncryptionKey: null,
        anchor: input.anchorSessionId === null ? null : { kind: 'session', sessionId: input.anchorSessionId ?? 'conversation-session' },
        creationLocalId: null,
        title: input.title,
        latestMessage: {
            id: `${id}-message-${messageSeq}`,
            localId: null,
            seq: messageSeq,
            authorAccountId: credentials.accountId,
            accountActor: { v: 1, accountId: credentials.accountId, profile: { name: 'Alice', firstName: 'Alice', lastName: null, username: 'alice', avatarUrl: 'https://example.test/alice.png' } },
            producerV1: null,
            createdAt: messageSeq,
        },
        messageSeq,
        lastReadSeq: messageSeq,
        unreadCount: 0,
        unreadMentionCount: 0,
        recentAuthorAccountIds: [...(input.recentAuthorAccountIds ?? [credentials.accountId])],
        archivedAt: input.archivedAt ?? null,
        capabilities: {
            postMessages: true,
            rename: true,
            archive: input.archivedAt == null,
            restore: input.archivedAt != null,
            askAgent: true,
            sendToSession: true,
            manageAccess: true,
            leave: false,
        },
    };
}

function succeededList(
    discussions: readonly DiscussionOpenedSummaryV1[],
    nextCursor: string | null,
    hasArchived?: boolean,
) {
    return Promise.resolve({
        kind: 'succeeded' as const,
        value: {
            v: 1 as const,
            serverId: credentials.serverId,
            discussions: [...discussions],
            nextCursor,
            incomplete: false,
            ...(hasArchived === undefined ? {} : { hasArchived }),
        },
    });
}

function useEmptyDiscussionApi(): void {
    discussionApi.list.mockImplementation(() => succeededList([], null));
}

/** The one scroller under the surface body, read back as the host stub renders it. */
function readListItems(screen: Awaited<ReturnType<typeof renderConversations>>['screen']): readonly (DiscussionActivityItem | Readonly<{ kind: string }>)[] {
    const list = screen.root.findByType('FlatList' as never);
    return (list.props as Readonly<{ data: readonly DiscussionActivityItem[] }>).data;
}

describe('DiscussionsList and its Session anchor consumer', () => {
    it('shares pointer and keyboard selection, selects loaded records only, and clears with Escape', async () => {
        discussionApi.list.mockImplementation(async input => succeededList(input.state === 'active'
            ? [summary('pick-a', { title: 'A' }), summary('pick-b', { title: 'B' })] : [], null));
        const { screen } = await renderConversations({ homeList: true, column: true });
        await flushHookEffects();
        const row = () => screen.findByTestId('session-discussion-row-pick-a')!;
        // The row offers its Discussion page to the workspace, and stops being a drag source while picks are made.
        const destination = () => screen.root.findAllByType(WorkspaceDestinationRow)
            .find(node => node.props.href === `/discussions/pick-a?serverId=${encodeURIComponent(credentials.serverId)}&sourceSurface=discussions`);
        expect(destination()?.props.dragSource).toBe(true);
        await act(async () => row().props.onKeyDown({ key: 'x', preventDefault() {} }));
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 1 }));
        expect(destination()?.props.dragSource).toBe(false);
        await act(async () => row().props.onKeyDown({ key: 'ArrowDown', shiftKey: true, preventDefault() {} }));
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 2 }));
        await act(async () => screen.findByTestId('session-discussion-row-pick-b')!.props.onPress({}));
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 1 }));
        await act(async () => row().props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() {} }));
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 2 }));
        await act(async () => row().props.onKeyDown({ key: 'Escape', preventDefault() {} }));
        expect(screen.findByTestId('discussion-list-selection-bar')?.props.visible).toBe(false);
    });

    it.each(['archive', 'restore'] as const)('runs selected %s through the repository and retains typed partial failures', async verb => {
        const archivedAt = verb === 'restore' ? 2 : null;
        discussionApi.list.mockImplementation(async input => succeededList(input.state === (verb === 'restore' ? 'archived' : 'active')
            ? [summary('bulk-a', { title: 'A', archivedAt }), summary('bulk-b', { title: 'B', archivedAt })] : [], null));
        discussionApi[verb].mockImplementation(async (id: string) => id === 'bulk-a'
            ? { kind: 'succeeded', value: { v: 1, serverId: credentials.serverId,
                discussion: summary(id, { title: 'A', archivedAt: verb === 'archive' ? 3 : null }) } }
            : { kind: 'failed', errorCode: 'discussion_manage_denied' });
        const { screen } = await renderConversations({ homeList: true, column: true,
            ...(verb === 'restore' ? { savedFilter: { state: 'archived', attention: 'any', unreadOnly: false, commentsOnItems: false } } : {}) });
        await flushHookEffects();
        await act(async () => screen.findByTestId('session-discussion-row-bulk-a')!.props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() {} }));
        await act(async () => screen.findByTestId(`discussion-list-selection-${verb}`)!.props.onPress());
        expect(discussionApi[verb]).toHaveBeenCalledWith('bulk-a', undefined);
        expect(discussionApi[verb]).toHaveBeenCalledWith('bulk-b', undefined);
        expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 1 }));
        expect(screen.findByTestId('discussion-list-selection-failure-bulk-a')).toBeNull();
        expect(screen.findByTestId('discussion-list-selection-failure-bulk-b')).not.toBeNull();
    });

    it.each([
        { verb: 'archive', state: 'active', change: 'pick B', succeeds: true },
        { verb: 'restore', state: 'archived', change: 'press Escape', succeeds: false },
    ] as const)('preserves a newer selection gesture when bulk $verb settles after $change', async ({ verb, state, change, succeeds }) => {
        const outcome = createDeferred<void>();
        const archivedAt = state === 'archived' ? 2 : null;
        discussionApi.list.mockImplementation(async input => succeededList(input.state === state
            ? [summary('pending-a', { title: 'A', archivedAt }), summary('pending-b', { title: 'B', archivedAt })] : [], null));
        discussionApi[verb].mockImplementation(async (id: string) => {
            await outcome.promise;
            return succeeds
                ? { kind: 'succeeded', value: { v: 1, serverId: credentials.serverId,
                    discussion: summary(id, { title: 'A', archivedAt: 3 }) } }
                : { kind: 'failed', errorCode: 'discussion_manage_denied' };
        });

        const { screen } = await renderConversations({ homeList: true, column: true,
            savedFilter: { state, attention: 'any', unreadOnly: false, commentsOnItems: false } });
        await flushHookEffects();
        const keyDown = async (id: string, key: string) => act(async () => {
            screen.findByTestId(`session-discussion-row-pending-${id}`)!.props.onKeyDown({ key, preventDefault() {} });
        });
        await keyDown('a', 'x');
        let mutation: Promise<unknown> | undefined;
        await act(async () => { mutation = screen.findByTestId(`discussion-list-selection-${verb}`)!.props.onPress(); });
        expect(discussionApi[verb]).toHaveBeenCalledExactlyOnceWith('pending-a', undefined);

        const row = (id: string) => screen.findByTestId(`session-discussion-row-pending-${id}`)!;
        const isSelected = (id: string) => row(id).props.accessibilityState?.checked === true;
        const pickedB = change === 'pick B';
        if (pickedB) {
            await act(async () => row('b').props.onPress({}));
            expect(isSelected('b')).toBe(true);
        } else {
            await keyDown('a', 'Escape');
            expect(isSelected('a')).toBe(false);
        }

        await act(async () => { outcome.resolve(); await mutation; });
        expect(isSelected(pickedB ? 'b' : 'a')).toBe(pickedB);
        expect(Boolean(screen.findByTestId('discussion-list-selection-failure-pending-a'))).toBe(!succeeds);
    });

    it('keeps eligible hidden picks when narrowed and selects only loaded filtered pages', async () => {
        discussionApi.list.mockImplementation(async input => succeededList(input.state === 'active'
            ? [{ ...summary('hidden-pick', { title: 'Read' }), unreadCount: 0 },
                { ...summary('visible-pick', { title: 'Unread' }), unreadCount: 2 }] : [], input.state === 'active' ? 'next-page' : null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        await flushHookEffects();
        await act(async () => screen.findByTestId('session-discussion-row-hidden-pick')!.props.onKeyDown({ key: 'x', preventDefault() {} }));
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        await act(async () => {
            await createDefaultActionExecutor().execute('discussion.list.view.set', {
                serverId: profile.id, accountId: credentials.accountId,
                filters: { state: 'active', attention: 'any', unreadOnly: true },
            }, { surface: 'agent', serverId: profile.id, runtimeAccountId: credentials.accountId });
        });
        expect(screen.findByTestId('session-discussion-row-hidden-pick')).toBeNull();
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 1 }));
        await act(async () => screen.findByTestId('session-discussion-row-visible-pick')!.props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() {} }));
        expect(screen.findByTestId('session-discussion-row-visible-pick')!.props.accessibilityState.checked).toBe(true);
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 1 }));
    });

    it('clears picks when changing the collection space', async () => {
        const outcome = createDeferred<{ kind: 'failed'; errorCode: string }>();
        discussionApi.archive.mockReturnValue(outcome.promise);
        discussionApi.list.mockImplementation(async input => succeededList(input.state === 'active'
            ? [summary('space-pick', { title: 'A' })] : [], null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true,
            savedFilter: { state: 'active', attention: 'any', unreadOnly: false, commentsOnItems: false } });
        await flushHookEffects();
        const space = { key: ' ', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        await act(async () => screen.findByTestId('session-discussion-row-space-pick')!.props.onKeyDown(space));
        expect(screen.getTextContent()).toContain(t('sessionsList.selectionSelectedCount', { count: 1 }));
        let mutation: Promise<unknown> | undefined;
        await act(async () => { mutation = screen.findByTestId('discussion-list-selection-archive')!.props.onPress(); });
        const { selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
        await act(async () => { await selectCollectionSpace({ serverId: profile.id, accountId: credentials.accountId }, 'discussion', 'all-discussions'); });
        await act(async () => { outcome.resolve({ kind: 'failed', errorCode: 'discussion_manage_denied' }); await mutation; });
        expect(screen.findByTestId('discussion-list-selection-bar')?.props.visible).toBe(false);
        expect(screen.findByTestId('discussion-list-selection-failure-space-pick')).toBeNull();
    });

    it('does not rerender an unrelated row when toggling another pick', async () => {
        discussionApi.list.mockImplementation(async input => succeededList(input.state === 'active'
            ? [0, 1, 2].map(index => summary(`active-${index}`, { title: `Discussion ${index}` })) : [], null));
        const { screen } = await renderConversations({ homeList: true, column: true });
        await flushHookEffects();
        await act(async () => screen.findByTestId('session-discussion-row-active-0')!.props.onLongPress());
        for (const counter of rowCounters.values()) counter.reset();
        await act(async () => screen.findByTestId('session-discussion-row-active-1')!.props.onPress({}));
        expect(screen.findByTestId('session-discussion-row-active-1')!.props.accessibilityState.checked).toBe(true);
        expect(rowCounters.get('session-discussion-row-active-2')?.read().commits).toBe(0);
    });
    it.each([
        { homeList: true, activeDifferentHome: false },
        { homeList: true, activeDifferentHome: true },
        { homeList: false, activeDifferentHome: false },
        { homeList: false, activeDifferentHome: true },
    ])('shows a declared Discussion detail only in its own Home (Home list: $homeList, different Home: $activeDifferentHome)', async ({ homeList, activeDifferentHome }) => {
        const plugin = definePlugin({
            id: 'com.acme.discussions',
            version: '1.0.0',
            ui: { listExtensions: { 'discussion-messages': {
                entity: 'discussion',
                filterFields: [{ id: 'messages', title: 'Conversation length', source: { factKey: 'messageSeq' },
                    value: { kind: 'number', unit: 'messages' } }],
                rowMark: { fieldId: 'messages', slot: 'context' },
            } } },
        });
        const manifest = PluginManifestV2Schema.parse(plugin.manifest);
        const pluginUiProjection = normalizePluginInstalledUiDeclarations(
            projectPluginPortableUiDeclarationsV1(manifest), undefined, {
                id: manifest.id, displayName: typeof manifest.displayName === 'string' ? manifest.displayName : manifest.displayName.fallback, version: manifest.version,
                enabled: true, source: { kind: 'bundled', locator: manifest.id },
            },
        );
        discussionApi.list.mockImplementation(async input => input.state === 'archived'
            ? succeededList([], null)
            : succeededList([summary('plugin-detail', { title: 'Release review', messageSeq: 17 })], null));
        const peerColumn = homeList && activeDifferentHome;
        const { profile, screen } = await renderConversations({ homeList, column: true, pluginUiProjection, activeDifferentHome,
            ...(peerColumn ? { savedFilter: { state: 'archived', attention: 'any', unreadOnly: false } } : {}),
        });
        await flushHookEffects();
        if (peerColumn) {
            const repository = readRegisteredDiscussionRepository({ serverId: profile.id, accountId: credentials.accountId }, { serverId: profile.id });
            if (!repository) throw new Error('Expected mounted canonical Discussion repository');
            await vi.waitFor(() => expect(repository.getListSnapshot().lists.active.status).toBe('ready'));
            await flushHookEffects();
        } else {
            await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-plugin-detail')).not.toBeNull());
        }
        const row = screen.findByTestId('session-discussion-row-plugin-detail');
        expect(row, 'Peer Home did not mount the admitted Active Discussion').not.toBeNull();
        expect(row?.props.accessibilityLabel).toContain('Release review');
        if (activeDifferentHome) {
            expect(screen.getTextContent()).not.toContain('Conversation length: 17 messages');
            expect(row?.props.accessibilityLabel).not.toContain('Conversation length: 17 messages');
        } else {
            expect(screen.getTextContent()).toContain('Conversation length: 17 messages');
            expect(row?.props.accessibilityLabel).toContain('Conversation length: 17 messages');
        }
    });

    it.each(['active', 'archived'] as const)('renders only the changed %s Discussion among hundreds of retained summaries', async state => {
        listViewport.renderItemLimit = 8;
        let rows = Array.from({ length: 256 }, (_, index) => summary(`${state}-${index}`, {
            title: `Review ${index}`, anchorSessionId: null, archivedAt: state === 'archived' ? 1 : null,
        }));
        discussionApi.list.mockImplementation((input: { state: string }) => succeededList(input.state === state ? rows : [], null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true,
            ...(state === 'archived' ? { savedFilter: { state: 'archived', attention: 'any', unreadOnly: false } satisfies DiscussionListFilterV1 } : {}) });
        await vi.waitFor(() => expect(rowCounters.size).toBeGreaterThan(1));
        const repository = readRegisteredDiscussionRepository({ serverId: profile.id, accountId: credentials.accountId }, { serverId: profile.id });
        if (!repository) throw new Error('Expected mounted canonical Discussion repository');
        expect(repository.getListSnapshot().lists[state].items).toHaveLength(256);
        await flushHookEffects();
        const mounted = [...rowCounters.entries()];
        expect(mounted.length).toBeLessThanOrEqual(8);
        const changedId = mounted[0]![0];
        const discussionId = changedId.slice('session-discussion-row-'.length);
        for (const [, counter] of mounted) counter.reset();
        rows = rows.map(row => row.id === discussionId ? { ...row, title: 'Updated review', messageSeq: 2,
            latestMessage: { ...row.latestMessage, id: `${row.id}-message-2`, seq: 2, createdAt: 2 } } : row);
        await act(async () => { await repository.refreshList(state); });
        const counts = Object.fromEntries(mounted.map(([id, counter]) => [id, counter.read()]));
        console.info('Discussion list changed-summary cost', { state, retained: rows.length, mounted: mounted.length, counts });
        expect(screen.findHostByTestId(`session-discussion-row-title-${discussionId}`)?.findAll(node => node.children.includes('Updated review')).length).toBeGreaterThan(0);
        expect(counts[changedId]!.renders).toBeGreaterThan(0);
        expect(mounted.filter(([id]) => id !== changedId).map(([, counter]) => counter.read()))
            .toEqual(mounted.filter(([id]) => id !== changedId).map(() => ({ renders: 0, commits: 0 })));
        await screen.pressByTestIdAsync(changedId);
        expect(navigation.push).toHaveBeenLastCalledWith(expect.stringContaining(`/discussions/${discussionId}?`));
        for (const [, counter] of mounted) counter.reset();
        // An equal refresh publishes nothing. Route selection must be driven by
        // the router's notification boundary, just as a real navigation is.
        await act(async () => {
            navigation.pathname = `/discussions/${discussionId}`;
            navigation.params = { serverId: profile.id, discussionId };
            const { router } = await import('expo-router');
            router.setParams(navigation.params);
        });
        const selectionCounts = Object.fromEntries(mounted.map(([id, counter]) => [id, counter.read()]));
        console.info('Discussion list selection cost', { state, retained: rows.length, mounted: mounted.length, counts: selectionCounts });
        expect(selectionCounts[changedId]!.renders).toBeGreaterThan(0);
        expect(mounted.filter(([id]) => id !== changedId).map(([, counter]) => counter.read()))
            .toEqual(mounted.filter(([id]) => id !== changedId).map(() => ({ renders: 0, commits: 0 })));
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
        const { buildApprovalExecutionOriginV1 } = await import('@happier-dev/protocol/actions/actionExecutor');
        const actionArgs = { discussionId, localId: 'row-cost-draft', content: { v: 1 as const,
            parts: [{ t: 'text' as const, text: 'A private answer' }] }, replyTarget: { kind: 'message' as const, messageId: `${discussionId}-message-2` } };
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'reviewer' }, requestedSurface: 'agent', actionId: 'discussion.reply',
            actionArgs, discussionDraftReview: true, summary: 'Review the answer',
            executionOriginV1: buildApprovalExecutionOriginV1({ actionId: 'discussion.reply', input: actionArgs,
                targetSessionId: null, context: { surface: 'agent', authority: 'account_automation',
                    serverId: profile.id, serverIdentityId: profile.id, runtimeAccountId: credentials.accountId,
                    actionCaller: { kind: 'host' }, defaultSessionId: 'reviewer', defaultSessionMachineId: 'machine',
                    actionRequestId: actionArgs.localId,
                    discussionReplyReturn: { serverId: profile.id, requestLocalId: 'original-input', acceptedTurnId: 'turn' } } }) });
        const approval = { id: 'row-cost-approval', title: request.summary ?? null,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request), isDecrypted: true as const,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        for (const [phase, artifact] of [
            ['unrelated', { ...approval, id: 'row-cost-note', header: { kind: 'memory_doc.v1', title: 'Unrelated note' }, body: 'Unrelated note' }],
            ['draft-arrival', approval],
            ['draft-settlement', { ...approval, headerVersion: 2, bodyVersion: 2, seq: 2, updatedAt: 2,
                header: buildApprovalRequestArtifactHeaderV1(ApprovalRequestV2Schema.parse({ ...request, status: 'rejected', updatedAtMs: 2,
                    decision: { kind: 'reject', decidedAtMs: 2 } })),
                body: JSON.stringify({ ...request, status: 'rejected', updatedAtMs: 2, decision: { kind: 'reject', decidedAtMs: 2 } }) }],
        ] as const) {
            for (const [, counter] of mounted) counter.reset();
            // An added/removed group label changes the viewport. Count retained
            // rows separately from rows that become newly visible and must mount.
            const retained = mounted.filter(([id]) => screen.findHostByTestId(id) !== null);
            await act(async () => { storage.getState().applyArtifacts([artifact]); });
            await flushHookEffects();
            const phaseCounts = Object.fromEntries(retained.map(([id, counter]) => [id, counter.read()]));
            const newlyVisible = mounted.filter(([id]) => !retained.some(([retainedId]) => retainedId === id)
                && screen.findHostByTestId(id) !== null).map(([id]) => id);
            console.info('Discussion list approval cost', { state, phase, retained: rows.length, mounted: retained.length, newlyVisible, counts: phaseCounts });
            expect(retained.filter(([id]) => phase === 'unrelated' || id !== changedId).map(([, counter]) => counter.read()))
                .toEqual(retained.filter(([id]) => phase === 'unrelated' || id !== changedId).map(() => ({ renders: 0, commits: 0 })));
            if (phase !== 'unrelated') {
                expect(phaseCounts[changedId]!.renders).toBeGreaterThan(0);
                expect(screen.findHostByTestId(`discussion-request-peek:${discussionId}`) !== null).toBe(phase === 'draft-arrival');
            }
        }
    });
    it('updates mounted column Status words from the Account scalar without hiding its spoken state', async () => {
        const discussion = { ...summary('mentioned', { title: 'Review the release' }), unreadCount: 1, unreadMentionCount: 1 };
        discussionApi.list.mockImplementation(() => succeededList([discussion], null));
        const { screen } = await renderConversations({ homeList: true, column: true });
        const wordId = 'session-discussion-row-status-word-mentioned';
        expect(screen.findHostByTestId(wordId)).toBeNull();
        await act(async () => storage.getState().applySettingsLocal({ sessionListStatusWords: true }));
        expect(screen.findHostByTestId(wordId)).not.toBeNull();
        const word = resolveWorkStatusTone({ kind: 'discussion', facts: { attentionReason: 'mentioned', attentionType: 'mention' } }).word!;
        expect(screen.findHostByTestId(wordId)!.findAll(node => node.children.includes(word)).length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('session-discussion-row-mentioned')?.props.accessibilityLabel).toContain(word);
        await act(async () => storage.getState().applySettingsLocal({ sessionListStatusWords: false }));
        expect(screen.findHostByTestId(wordId)).toBeNull();
    });
    it('names the Session that answered last by its title, as the thread does', async () => {
        const base = summary('answered', { title: 'Refund window' });
        discussionApi.list.mockImplementation(() => succeededList([{ ...base, latestMessage: { ...base.latestMessage,
            producerV1: { v: 1, kind: 'agent', sessionId: 'runbook-session' },
            content: { v: 1, parts: [{ t: 'text', text: 'Refunds run at 02:00.' }] } } } as DiscussionOpenedSummaryV1], null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        await act(async () => storage.getState().applySessions([createSessionFixture({ id: 'runbook-session', serverId: profile.id,
            metadata: { ...createSessionFixture().metadata!, name: 'Runbook questions' } })]));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Runbook questions: Refunds run at 02:00.'));
        expect(screen.getTextContent()).not.toContain(t('session.collaboration.discussion.heldParticipant'));
    });
    it('presents a waiting draft through row status while retaining the conversation subtitle', async () => {
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
        const { buildApprovalExecutionOriginV1 } = await import('@happier-dev/protocol/actions/actionExecutor');
        discussionApi.list.mockImplementation(() => succeededList([summary('draft-waits', { title: 'Release notes wording' })], null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        const rowSubtitle = () => JSON.stringify(screen.findHostByTestId('session-discussion-row-subtitle-draft-waits')?.props.children ?? null);
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-draft-waits')).not.toBeNull());
        const conversation = rowSubtitle();
        const sessionId = 'release-bot-session';
        const actionArgs = { discussionId: 'draft-waits', localId: 'draft-local',
            content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'A private answer' }] },
            replyTarget: { kind: 'message' as const, messageId: 'question' } };
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent', actionId: 'discussion.reply',
            actionArgs, discussionDraftReview: true, summary: 'Review the answer',
            executionOriginV1: buildApprovalExecutionOriginV1({ actionId: 'discussion.reply', input: actionArgs,
                targetSessionId: null, context: { surface: 'agent', authority: 'account_automation',
                    serverId: profile.id, serverIdentityId: profile.id, runtimeAccountId: credentials.accountId,
                    actionCaller: { kind: 'host' }, defaultSessionId: sessionId, defaultSessionMachineId: 'machine',
                    actionRequestId: actionArgs.localId,
                    discussionReplyReturn: { serverId: profile.id, requestLocalId: 'original-input', acceptedTurnId: 'turn' } } }) });
        await act(async () => storage.getState().applyArtifacts([{ id: 'draft-approval', title: request.summary ?? null,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request), isDecrypted: true,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } as never]));
        const generic = resolveWorkStatusTone({ kind: 'discussion', facts: { attentionReason: 'draft_waiting', attentionType: 'approval' } }).word!;
        await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-row-draft-waits')?.props.accessibilityLabel).toContain(generic));
        expect(rowSubtitle()).toBe(conversation);
        expect(rowSubtitle()).not.toContain(generic);
    });
    it('counts the held ordinary Discussion corpus on value demand without reading or inventing attention facts', async () => {
        const activeRows = [summary('read', { title: 'Read', anchorSessionId: null }),
            { ...summary('unread', { title: 'Unread', anchorSessionId: null }), unreadCount: 2 }];
        const archivedRows = [summary('old', { title: 'Archived', anchorSessionId: null, archivedAt: 1 })];
        discussionApi.list.mockImplementation((input: { state: string }) => succeededList(input.state === 'archived' ? archivedRows : activeRows, null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-read')).not.toBeNull());
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const target = { serverId: profile.id, accountId: credentials.accountId };
        const context = { surface: 'agent' as const, serverId: profile.id, runtimeAccountId: credentials.accountId };
        const set = async (state: 'active' | 'archived') => act(async () => {
            expect(await createDefaultActionExecutor().execute('discussion.list.view.set', { ...target,
                filters: { state, attention: 'any', unreadOnly: false } }, context)).toMatchObject({ ok: true });
        });
        await set('archived');
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-old')).not.toBeNull());
        await set('active');
        const reads = discussionApi.list.mock.calls.length;
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        try {
            const filterTrigger = 'discussions-column-space-filter-open';
            const filterVisible = () => {
                const trigger = screen.findHostByTestId(filterTrigger);
                if (!trigger) return false;
                for (let node: ReactTestInstance | null = trigger; node; node = node.parent) {
                    if (StyleSheet.flatten(node.props.style)?.display === 'none') return false;
                }
                return true;
            };
            // A main screen's filter button ends its search field (as Sessions' funnel does), not the title row;
            // the title row keeps the magnifier and the "+".
            expect(filterVisible()).toBe(false);
            expect(screen.findByTestId('session-discussion-new:header')).not.toBeNull();
            await screen.pressByTestIdAsync('discussions-column-search:toggle');
            expect(filterVisible()).toBe(true);
            const editor = () => readMountedCollectionFilter(screen.root, filterTrigger);
            await presentCollectionFilterValues(screen.root, filterTrigger, 'state');
            const options = () => editor().model.availableFields.find((field: { id: string }) => field.id === 'state')?.valueOptions;
            expect(options()).toEqual(expect.arrayContaining([
                expect.objectContaining({ value: 'active', count: 2 }), expect.objectContaining({ value: 'archived', count: 1 }),
            ]));
            const attention = editor().model.availableFields.find((field: { id: string }) => field.id === 'attention');
            expect(attention?.valueOptions[0]).toHaveProperty('value');
            expect(attention?.valueOptions[0]?.count).toBeUndefined();
            expect(discussionApi.list.mock.calls.length).toBe(reads);
        } finally { vi.unstubAllGlobals(); }
    });
    it('loads and pages item comments independently of the ordinary Discussions view', async () => {
        const ordinary = summary('ordinary', { title: 'Work thread', anchorSessionId: null });
        const docComment = { ...summary('doc-comment', { title: 'Doc comment' }), anchor: { kind: 'doc' as const,
            doc: { ref: { kind: 'doc' as const, artifactId: 'doc', serverId: 'home' }, revision: { headerVersion: 1, bodyVersion: 1 } } } };
        const taskComment = { ...summary('task-comment', { title: 'Task comment' }), anchor: { kind: 'task' as const,
            entry: { source: { pluginId: 'test.tasks', localId: 'source' }, kindId: 'task', collisionScope: 'project', entryId: 'task' } } };
        discussionApi.list.mockImplementation((input: { anchorKinds?: string[]; cursor?: string }) => input.anchorKinds
            ? input.cursor === 'item-page-2' ? succeededList([docComment], null) : succeededList([taskComment], 'item-page-2')
            : succeededList([ordinary], null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        const row = (key: string) => screen.findByTestId(`session-discussion-row-${key}`);
        await vi.waitFor(() => expect(row('ordinary')).not.toBeNull());
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: profile.id, runtimeAccountId: credentials.accountId };
        const set = async (commentsOnItems: boolean) => act(async () => {
            const result = await executor.execute('discussion.list.view.set', { serverId: profile.id,
                accountId: credentials.accountId,
                filters: { state: 'active', attention: 'any', unreadOnly: false, commentsOnItems } }, context);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        });
        await set(true);
        await vi.waitFor(() => expect(row('task-comment')).not.toBeNull());
        expect(row('ordinary')).toBeNull();
        await act(async () => {
            const list = screen.root.findByType('FlatList' as never);
            await (list.props as Readonly<{ onEndReached?: () => void }>).onEndReached?.();
        });
        await vi.waitFor(() => expect(row('doc-comment')).not.toBeNull());
        expect(discussionApi.list).toHaveBeenCalledWith({ state: 'active', anchorKinds: DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1, cursor: 'item-page-2' }, undefined);
        await set(false);
        await vi.waitFor(() => expect(row('ordinary')).not.toBeNull());
        expect(row('task-comment')).toBeNull();
    });

    it('binds saved Discussion selection and preserves a draft while settings reload without another read', async () => {
        const rows = [summary('read', { title: 'Read', anchorSessionId: null }),
            { ...summary('unread', { title: 'Unread', anchorSessionId: null }), unreadCount: 2 }];
        discussionApi.list.mockImplementation(() => succeededList(rows, null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true,
            savedFilter: { state: 'active', attention: 'any', unreadOnly: true } });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-unread')).not.toBeNull());
        expect(screen.findByTestId('session-discussion-row-read')).toBeNull();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const target = { serverId: profile.id, accountId: credentials.accountId };
        const context = { surface: 'agent' as const, serverId: profile.id, runtimeAccountId: credentials.accountId };
        const readCount = discussionApi.list.mock.calls.length;
        await act(async () => {
            expect(await executor.execute('discussion.list.view.set', { ...target,
                filters: { state: 'active', attention: 'any', unreadOnly: false } }, context)).toMatchObject({ ok: true });
            storage.setState({ settingsVersion: null });
        });
        expect(screen.findByTestId('session-discussion-row-read')).not.toBeNull();
        expect(await executor.execute('discussion.list.view.get', target, context)).toMatchObject({ ok: true, result: {
            filters: { unreadOnly: false }, selectedSpaceId: 'review', searchQuery: '', coverage: 'partial',
        } });
        await act(async () => storage.setState({ settingsVersion: 2 }));
        expect(await executor.execute('discussion.list.view.get', target, context)).toMatchObject({ ok: true, result: {
            filters: { unreadOnly: false }, selectedSpaceId: 'review', searchQuery: '',
        } });
        await act(async () => { expect(await executor.execute('discussion.list.view.reset', target, context)).toMatchObject({ ok: true }); });
        expect(screen.findByTestId('session-discussion-row-read')).toBeNull();
        expect(screen.findByTestId('session-discussion-row-unread')).not.toBeNull();
        expect(discussionApi.list.mock.calls.length).toBe(readCount);
    });
    it('titles the column with its saved space, says a narrowing as a token, and offers it in the title menu (R9)', async () => {
        discussionApi.list.mockImplementation(() => succeededList([
            summary('read', { title: 'Read', anchorSessionId: null }),
            { ...summary('unread', { title: 'Unread', anchorSessionId: null }), unreadCount: 2 },
        ], null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true,
            savedFilter: { state: 'active', attention: 'any', unreadOnly: false } });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-read')).not.toBeNull());
        expect(screen.findByTestId('discussions-column-space-title')).not.toBeNull();
        expect(screen.findByTestId('discussions-column-space-strip:review')).not.toBeNull();
        expect(screen.findByTestId('discussions-column-space-filter-token:unreadOnly')).toBeNull();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const target = { serverId: profile.id, accountId: credentials.accountId };
        const context = { surface: 'agent' as const, serverId: profile.id, runtimeAccountId: credentials.accountId };
        await act(async () => {
            await createDefaultActionExecutor().execute('discussion.list.view.set', { ...target,
                filters: { state: 'active', attention: 'any', unreadOnly: true } }, context);
        });
        expect(screen.findByTestId('session-discussion-row-read')).toBeNull();
        // The narrowing is said once, as a token on the line under the strip; no chip stands there at rest.
        expect(screen.findByTestId('discussions-column-space-filter-token:unreadOnly')).not.toBeNull();
        expect(screen.findByTestId('discussions-column-space-quick-filter:unreadOnly:true')).toBeNull();
        // The title menu offers it in place, checked, and one press there returns to the space.
        const menu = () => screen.find(node => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function'
            && node.props.items.some((item: { testID?: string }) => item.testID === 'discussions-column-space-menu-facet:unreadOnly:true'));
        expect(menu().props.items.find((item: { testID?: string }) => item.testID === 'discussions-column-space-menu-facet:unreadOnly:true').checked).toBe(true);
        await act(async () => { menu().props.onSelect('facet:unreadOnly:true'); });
        expect(screen.findByTestId('session-discussion-row-read')).not.toBeNull();
        expect(screen.findByTestId('discussions-column-space-filter-token:unreadOnly')).toBeNull();
    });
    it('opens this list\'s Manage spaces page from the title menu', async () => {
        discussionApi.list.mockImplementation(() => succeededList([summary('read', { title: 'Read', anchorSessionId: null })], null));
        const { screen } = await renderConversations({ homeList: true, column: true });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-read')).not.toBeNull());
        // The title's menu is the shared DropdownMenu; choose its Manage spaces entry.
        const menu = screen.find(node => Array.isArray(node.props.items) && typeof node.props.onSelect === 'function'
            && node.props.items.some((item: { testID?: string }) => item.testID === 'discussions-column-space-menu-manage'));
        await act(async () => { menu.props.onSelect('manage'); });
        expect(navigation.push).toHaveBeenCalledWith('/settings/session/spaces?entity=discussion');
    });
    it.each(['', '   '])('does no source-label projections for an empty search %j', async query => {
        const { createDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepository');
        const { address, scope, client, listResult } = await import('@/sync/ops/discussions/discussionRepository.testkit');
        const { useDiscussionListSearch } = await import('@/sync/ops/discussions/useDiscussionListSearch');
        const { renderHook } = await import('@/dev/testkit');
        const rows = Array.from({ length: 20 }, (_, index) => summary(`search-${index}`, { title: `Row ${index}` }));
        const list = vi.fn(async () => ({ kind: 'succeeded' as const, value: listResult(rows, 'older') }));
        const repository = createDiscussionRepository({ scope, address, client: client({ list }) });
        await repository.refreshList('active');
        const retained = repository.getSnapshot().lists.active.items;
        const project = vi.spyOn(retained, 'map');
        const getListSnapshot = vi.spyOn(repository, 'getListSnapshot');
        const retirement = vi.fn(() => ({ dispose() {} }));
        const state = await renderHook(() => useDiscussionListSearch({ repository, scope, query, state: 'active',
            list: repository.getSnapshot().lists.active,
            accountLifetime: { scope, isCurrent: () => true, onRetire: retirement },
        }));
        try {
            expect(state.getCurrent().items).toBe(retained);
            expect(state.getCurrent().sourceLabelsUnavailable).toBe(false);
            expect(list).toHaveBeenCalledTimes(1);
            expect(project.mock.calls.length * retained.length).toBe(0);
            const counts = { reads: getListSnapshot.mock.calls.length, retirementSubscriptions: retirement.mock.calls.length,
                requests: list.mock.calls.length - 1 };
            console.info('DISCUSSION_IDLE_SEARCH_COST', JSON.stringify(counts));
            expect(counts).toEqual({ reads: 0, retirementSubscriptions: 0, requests: 0 });
        } finally {
            project.mockRestore();
            getListSnapshot.mockRestore();
            await state.unmount();
            repository.clear();
        }
    });

    it('pages only on active search and restores the loaded list on clear', async () => {
        const first = summary('search-first', { title: 'Planning', anchorSessionId: null });
        const second = summary('search-match', { title: 'Release notes', anchorSessionId: null });
        discussionApi.list.mockImplementation(async input => input.state === 'archived' ? succeededList([], null)
            : input.cursor ? succeededList([second], null) : succeededList([first], 'search-page-2'));
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        const row = (id: string) => screen.findByTestId(`session-discussion-row-${id}`);
        await vi.waitFor(() => expect(row(first.id)).not.toBeNull());
        const pages = () => discussionApi.list.mock.calls.filter(([input]) => input.cursor === 'search-page-2').length;
        const idle = pages();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: profile.id, runtimeAccountId: credentials.accountId };
        const search = (searchQuery: string) => act(async () => {
            expect(await executor.execute('discussion.list.view.set', { serverId: profile.id, accountId: credentials.accountId,
                filters: { state: 'active', attention: 'any', unreadOnly: false }, searchQuery }, context)).toMatchObject({ ok: true });
        });
        await search('release');
        await vi.waitFor(() => expect(row(second.id)).not.toBeNull());
        expect(row(first.id)).toBeNull();
        const active = pages();
        await search('');
        await vi.waitFor(() => expect(row(first.id)).not.toBeNull());
        expect(row(second.id)).not.toBeNull();
        const cleared = pages();
        console.info('DISCUSSION_SEARCH_PAGE_COST', JSON.stringify({ idle, active, cleared }));
        expect({ idle, active, cleared }).toEqual({ idle: 0, active: 1, cleared: 1 });
    });

    it.each([true, false])('stops loading at the last page with an unreadable preview (readable match: %s)', async matches => {
        const first = summary('search-first', { title: 'Planning', anchorSessionId: null });
        const base = summary('search-last', { title: 'Release notes', anchorSessionId: null });
        const last = { ...base, latestMessage: { ...base.latestMessage, content: null } };
        const page = createDeferred<void>();
        discussionApi.list.mockImplementation(async input => {
            if (input.state === 'archived') return succeededList([], null);
            if (!input.cursor) return succeededList([first], 'final-page');
            await page.promise;
            const result = await succeededList([last], null);
            return { ...result, value: { ...result.value, incomplete: true } };
        });
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        await vi.waitFor(() => expect(screen.findByTestId(`session-discussion-row-${first.id}`)).not.toBeNull());
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: profile.id, runtimeAccountId: credentials.accountId };
        const target = { serverId: profile.id, accountId: credentials.accountId };
        const spinner = () => screen.findAllByType(ActivitySpinner).some(node =>
            node.props.accessibilityLabel === t('session.collaboration.discussion.loading'));
        try {
            await act(async () => {
                expect(await executor.execute('discussion.list.view.set', { ...target,
                    filters: { state: 'active', attention: 'any', unreadOnly: false }, searchQuery: matches ? 'release' : 'missing',
                }, context)).toMatchObject({ ok: true });
            });
            expect(spinner()).toBe(true);
        } finally {
            await act(async () => { page.resolve(); });
        }
        await vi.waitFor(() => expect(spinner()).toBe(false));
        expect(Boolean(screen.findByTestId(`session-discussion-row-${last.id}`))).toBe(matches);
        expect(Boolean(screen.findByTestId('discussions-column-search-empty'))).toBe(!matches);
        expect(await executor.execute('discussion.list.view.get', target, context)).toMatchObject({
            ok: true, result: { coverage: 'partial' },
        });
    });

    it.each([false, true])('reports and retries an Archived search failure (retained match: %s)', async retained => {
        const first = summary('archived-first', { title: 'Release notes', anchorSessionId: null, archivedAt: 1 });
        const second = summary('archived-second', { title: 'Release checklist', anchorSessionId: null, archivedAt: 2 });
        let failed = true;
        discussionApi.list.mockImplementation(async input => {
            if (input.state !== 'archived') return succeededList([], null);
            if (failed && (!retained || input.cursor)) return { kind: 'failed' as const, errorCode: 'offline' };
            return input.cursor || !retained ? succeededList([second], null) : succeededList([first], 'archive-next');
        });
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        await act(async () => {
            expect(await createDefaultActionExecutor().execute('discussion.list.view.set', {
                serverId: profile.id, accountId: credentials.accountId,
                filters: { state: 'archived', attention: 'any', unreadOnly: false }, searchQuery: 'release',
            }, { surface: 'agent', serverId: profile.id, runtimeAccountId: credentials.accountId })).toMatchObject({ ok: true });
        });
        const testId = retained ? 'session-conversations-freshness' : 'session-conversations-read-error';
        await vi.waitFor(() => expect(screen.findByTestId(testId)).not.toBeNull());
        expect(screen.findByTestId('discussions-column-search-empty')).toBeNull();
        if (retained) expect(screen.findByTestId(`session-discussion-row-${first.id}`)).not.toBeNull();
        failed = false;
        const activeReads = discussionApi.list.mock.calls.filter(([input]) => input.state !== 'archived').length;
        await screen.pressByTestIdAsync(`${testId}-action`);
        await vi.waitFor(() => expect(screen.findByTestId(`session-discussion-row-${second.id}`)).not.toBeNull());
        expect(screen.findByTestId(testId)).toBeNull();
        expect(discussionApi.list.mock.calls.filter(([input]) => input.state !== 'archived')).toHaveLength(activeReads);
    });

    it('changes real loaded membership through typed Discussion Actions without another list read', async () => {
        discussionApi.list.mockImplementation(() => succeededList([
            summary('read', { title: 'Read', anchorSessionId: null }),
            { ...summary('unread', { title: 'Unread', anchorSessionId: null }), unreadCount: 2 },
        ], null));
        const { profile, screen } = await renderConversations({ homeList: true, column: true });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-unread')).not.toBeNull());
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: profile.id, runtimeAccountId: credentials.accountId };
        const target = { serverId: profile.id, accountId: credentials.accountId };
        const filters = { state: 'active' as const, attention: 'any' as const, unreadOnly: true };
        const requests = discussionApi.list.mock.calls.length;
        await act(async () => {
            expect(await executor.execute('discussion.list.view.set', { ...target, filters }, context)).toMatchObject({ ok: true, result: { ok: true } });
        });
        expect(screen.findByTestId('session-discussion-row-read')).toBeNull();
        expect(screen.findByTestId('session-discussion-row-unread')).not.toBeNull();
        expect(discussionApi.list.mock.calls.length).toBe(requests);
        expect(await executor.execute('discussion.list.view.get', target, context)).toMatchObject({ ok: true, result: {
            ...target, filters, selectedSpaceId: 'all-discussions', coverage: 'complete',
        } });
        expect(await executor.execute('discussion.list.view.set', { ...target, accountId: 'another-account', filters: { ...filters, unreadOnly: false } }, context))
            .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        // The UI executor derives runtimeAccountId from credentials; expectedAccountId is its caller constraint.
        expect(await executor.execute('discussion.list.view.set', { ...target, filters: { ...filters, unreadOnly: false } }, { ...context, expectedAccountId: 'another-account' }))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
        expect(await invokeScopeAction('discussion.list.view.set', { ...target, filters: { ...filters, unreadOnly: false } }, { ...context, runtimeAccountId: 'another-account' }))
            .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        expect(screen.findByTestId('session-discussion-row-read')).toBeNull();
        await act(async () => { expect(await executor.execute('discussion.list.view.reset', target, context)).toMatchObject({ ok: true, result: { ok: true } }); });
        expect(screen.findByTestId('session-discussion-row-read')).not.toBeNull();
        await screen.unmount();
        expect(await executor.execute('discussion.list.view.get', target, context)).toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
    });
    it('lists standalone and anchored Discussions at Home with no source Session loaded', async () => {
        discussionApi.list.mockImplementation(() => succeededList([
            summary('standalone', { title: 'Standalone', anchorSessionId: null }),
            summary('anchored', { title: 'Anchored', anchorSessionId: 'deleted-source' }),
        ], null));
        const { screen } = await renderConversations({ homeList: true, activeDifferentHome: true });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-standalone')).not.toBeNull());
        expect(screen.findByTestId('session-discussion-row-anchored')).not.toBeNull();
        expect(Object.keys(storage.getState().sessions)).toHaveLength(0);
        await screen.pressByTestIdAsync('session-discussion-row-anchored');
        expect(navigation.push).toHaveBeenLastCalledWith(expect.stringContaining('/discussions/anchored?'));
    });

    it('explains why conversations are unavailable instead of leaving an empty pane', async () => {
        for (const [name, options, expectedReason] of [
            ['feature off', { conversationsEnabled: false }, 'session.collaboration.discussion.featureUnavailable'],
            ['credential missing', { credentialAvailable: false }, 'session.collaboration.discussion.bindingUnavailable'],
            ['different account scope', { requestedAccountId: 'other-account' }, 'session.collaboration.discussion.scopeMismatch'],
        ] as const) {
            standardCleanup();
            resetServerFeaturesClientForTests();
            const { screen } = await renderConversations(options);
            await vi.waitFor(() => expect(screen.findByTestId('session-conversations-unavailable')).not.toBeNull(), { timeout: 1000 });
            // The list says the list is unavailable, never one conversation's state.
            expect(screen.getTextContent(), name).toContain(t('session.collaboration.discussion.listUnavailable'));
            expect(screen.getTextContent(), name).not.toContain(t('session.collaboration.discussion.unavailable'));
            expect(screen.getTextContent(), name).toContain(t(expectedReason));
            expect(screen.findByTestId('session-discussion-activity-list'), name).toBeNull();
        }
    });

    it('keeps the main screen\'s title row over the unavailable list and leads a signed-out Home to sign in again', async () => {
        const { screen } = await renderConversations({ homeList: true, column: true, credentialAvailable: false });
        await vi.waitFor(() => expect(screen.findByTestId('session-conversations-unavailable')).not.toBeNull(), { timeout: 1000 });
        // The same column and title as the ready list; nothing can be created while the list cannot be read.
        expect(screen.findByTestId('discussions-column')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.title'));
        expect(screen.findByTestId('session-discussion-new:header')).toBeNull();
        await screen.pressByTestIdAsync('session-conversations-unavailable-action');
        expect(navigation.push).toHaveBeenCalled();
    });

    it('explains an encryption-mode mismatch as a pane state with a read retry, never an endless preparation', async () => {
        discussionApi.list.mockResolvedValue({ kind: 'failed', errorCode: 'discussion_encryption_mode_mismatch' });
        const { screen } = await renderConversations();
        await vi.waitFor(() => expect(screen.findByTestId('session-conversations-locked')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain(t('session.access.preparing'));
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.lockedTitle'));
        expect(screen.findByTestId('session-conversations-locked-action')).not.toBeNull();
        // Nothing readable is retained, so the whole list is the one pane state.
        expect(screen.findByTestId('session-discussion-activity-list')).toBeNull();

        discussionApi.list.mockImplementation(() => succeededList([summary('recovered', { title: 'Recovered' })], null));
        await screen.pressByTestIdAsync('session-conversations-locked-action');
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-recovered')).not.toBeNull());
        expect(screen.findByTestId('session-conversations-locked')).toBeNull();
    });

    it('keeps the section and says what failed in one line with Try again when the list cannot be read', async () => {
        discussionApi.list.mockResolvedValue({ kind: 'failed', errorCode: 'internal_error' });
        const { screen } = await renderConversations();
        await vi.waitFor(() => expect(screen.findByTestId('session-conversations-error')).not.toBeNull());
        expect(screen.findByTestId('session-human-conversations-section')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.loadError'));
        expect(screen.findByTestId('session-conversations-error-action')).not.toBeNull();
    });

    it('explains removed access instead of silently emptying the list', async () => {
        discussionApi.list.mockResolvedValue({ kind: 'failed', errorCode: 'discussion_read_denied' });
        const { screen } = await renderConversations();
        await vi.waitFor(() => expect(screen.findByTestId('session-conversations-revoked')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.revokedTitle'));
    });

    it('does not call a locked archived list empty after an encryption-mode mismatch', async () => {
        discussionApi.list.mockImplementation((input?: Readonly<{ state?: 'active' | 'archived' }>) => (
            input?.state === 'archived'
                ? Promise.resolve({ kind: 'failed', errorCode: 'discussion_encryption_mode_mismatch' })
                : Promise.resolve(succeededList([], null))
        ));
        const { screen } = await renderConversations();
        await screen.pressByTestIdAsync('session-discussion-archived-disclosure');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.modeMismatch')));
        expect(screen.getTextContent()).not.toContain(t('session.collaboration.discussion.emptyArchived'));
        expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.retry'));
    });

    it('keeps the Conversations header and its one creation action in the one list, with no Agent conversations here (A3)', async () => {
        useEmptyDiscussionApi();
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull());
        const kinds = readListItems(screen).map((item) => item.kind);
        expect(kinds).toContain('human_section');
        expect(kinds.some((kind) => kind.startsWith('agent_'))).toBe(false);
        expect(screen.root.findAllByType('FlatList' as never)).toHaveLength(1);
        expect(screen.findByTestId('session-human-conversations-section')
            ?.findAll((node) => node.props.accessibilityRole === 'header').length).toBeGreaterThan(0);
        expect(screen.findByTestId('session-discussion-new')?.props).toEqual(expect.objectContaining({
            role: 'button',
            accessibilityLabel: expect.any(String),
        }));
        // The launch "+" in the Agents tab is the one entry to a new Agent conversation.
        expect(screen.findByTestId('session-agent-conversations-section')).toBeNull();
        expect(screen.findByTestId('session-agent-conversation-new')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('session.subagents.panel.newAgentConversation'));
    });

    it('reserves the rows while the first read is pending, never a blank body', async () => {
        discussionApi.list.mockImplementation(() => new Promise(() => undefined));
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(screen.findByTestId('session-conversations-loading')).not.toBeNull());
        expect(screen.findByTestId('session-human-conversations-section')).not.toBeNull();
    });

    it('uses the viewed Session Home credential lifetime when another Home is active', async () => {
        useEmptyDiscussionApi();
        const { screen } = await renderConversations({ activeDifferentHome: true });

        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull());
        expect(discussionApi.list).toHaveBeenCalledWith({ state: 'active', anchorSessionId: 'conversation-session' }, undefined);
    });

    it('invites the first conversation once the list settled empty', async () => {
        useEmptyDiscussionApi();
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(readListItems(screen).map((item) => item.kind)).toContain('human_empty'));
        expect(screen.root.findByType('FlatList' as never).props).toEqual(expect.objectContaining({
            accessibilityRole: 'list',
            accessibilityLabel: t('session.collaboration.conversations'),
        }));
        await vi.waitFor(() => expect(screen.findByTestId('session-conversations-empty')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.inviteTitle'));
        expect(screen.findByTestId('session-conversations-empty-action')).not.toBeNull();
    });

    it('keeps Discussion creation independent of the anchor Session write permission and deletion', async () => {
        useEmptyDiscussionApi();
        const { profile, screen } = await renderConversations();

        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-new')).not.toBeNull());
        // No exact-Session access projection yet: the server stays the authority
        // and the affordance must not be taken away from a writer.
        expect(screen.findByTestId('session-discussion-new')?.props.disabled).not.toBe(true);

        await act(async () => {
            storage.setState((state) => ({
                sessions: {
                    ...state.sessions,
                    'conversation-session': {
                        ...createSessionFixture({ id: 'conversation-session', accessLevel: 'view' }),
                        serverId: profile.id,
                    },
                },
            }));
        });

        expect(screen.findByTestId('session-conversations-read-only')).toBeNull();
        expect(screen.findByTestId('session-discussion-new')).not.toBeNull();
        expect(screen.findByTestId('session-conversations-empty-action')).not.toBeNull();

        await act(async () => { storage.setState({ sessions: {} }); });
        expect(screen.findByTestId('session-discussion-new')).not.toBeNull();
    });

    it('selects only the viewed Session anchor from the Home Discussion summaries', async () => {
        discussionApi.list.mockImplementation(() => succeededList([
            summary('anchored-here', { title: 'Here', anchorSessionId: 'conversation-session' }),
            summary('anchored-elsewhere', { title: 'Elsewhere', anchorSessionId: 'another-session' }),
            summary('standalone', { title: 'Standalone', anchorSessionId: null }),
        ], null));
        const { screen } = await renderConversations();
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-anchored-here')).not.toBeNull());
        expect(screen.findByTestId('session-discussion-row-anchored-elsewhere')).toBeNull();
        expect(screen.findByTestId('session-discussion-row-standalone')).toBeNull();
    });

    it('finds a Session Discussion beyond the first Home page without claiming an anchored empty list', async () => {
        const anchored = summary('late-anchor', { title: 'About this Session' });
        discussionApi.list.mockImplementation((input?: Readonly<{ anchorSessionId?: string; state?: string; cursor?: string }>) => (
            input?.state === 'archived' ? succeededList([], null)
                : input?.anchorSessionId === 'conversation-session' || input?.cursor === 'next-home-page'
                ? succeededList([anchored], null)
                : succeededList([summary('unrelated-first-page', { title: 'Other work', anchorSessionId: null })], 'next-home-page')
        ));
        const { screen } = await renderConversations();
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-late-anchor')).not.toBeNull());
        expect(screen.findByTestId('session-conversations-empty')).toBeNull();
    });

    it('paginates active summaries through the shared repository and opens the canonical Discussion route', async () => {
        const first = summary('discussion-active-1', { title: 'Release readiness', messageSeq: 2 });
        const second = summary('discussion-active-2', { title: 'Design review', messageSeq: 1 });
        discussionApi.list.mockImplementation((input?: Readonly<{ state?: 'active' | 'archived'; cursor?: string }>) => {
            if (input?.state === 'active' && input.cursor === 'active-page-2') return succeededList([second], null);
            return succeededList([first], 'active-page-2');
        });
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-discussion-active-1')).not.toBeNull());
        expect(readListItems(screen).filter((item) => item.kind === 'human_discussion')).toHaveLength(1);

        await act(async () => {
            const list = screen.root.findByType('FlatList' as never);
            await (list.props as Readonly<{ onEndReached?: () => void }>).onEndReached?.();
        });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-discussion-active-2')).not.toBeNull());
        expect(discussionApi.list).toHaveBeenCalledWith({ state: 'active', cursor: 'active-page-2', anchorSessionId: 'conversation-session' }, undefined);

        await screen.pressByTestIdAsync('session-discussion-row-discussion-active-2');
        expect(navigation.push).toHaveBeenLastCalledWith(expect.stringContaining('/discussions/discussion-active-2?'));
        expect(navigation.push).toHaveBeenLastCalledWith(expect.stringContaining(`serverId=${encodeURIComponent(credentials.serverId)}`));
    });

    it('leads a pane row with its latest author only, so its title keeps the pane text edge', async () => {
        const discussion = summary('discussion-authors', {
            title: 'Review authors',
            recentAuthorAccountIds: [credentials.accountId, 'account-b', 'account-c'],
        });
        discussionApi.list.mockImplementation(() => succeededList([discussion], null));
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-discussion-authors')).not.toBeNull());
        // The row's one accessible name carries the facts; the avatars are decoration.
        expect(screen.findByTestId('session-discussion-row-discussion-authors')?.props.accessibilityLabel).toContain('Review authors');
        expect(screen.findByTestId(`session-discussion-row-recent-author-discussion-authors-${credentials.accountId}`)).not.toBeNull();
        expect(screen.findByTestId('session-discussion-row-recent-author-discussion-authors-account-b')).toBeNull();
        expect(screen.findByTestId('session-discussion-row-recent-author-discussion-authors-account-c')).toBeNull();
    });


    it('loads and paginates archived summaries only after the disclosure opens', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const archivedFirst = summary('discussion-archived-1', { title: 'Finished migration', archivedAt: 10, messageSeq: 3 });
        const archivedSecond = summary('discussion-archived-2', { title: 'Resolved incident', archivedAt: 11, messageSeq: 2 });
        const archivedElsewhere = summary('archived-elsewhere', { title: 'Another Session', archivedAt: 12, anchorSessionId: 'another-session' });
        const archivedStandalone = summary('archived-standalone', { title: 'No Session', archivedAt: 13, anchorSessionId: null });
        discussionApi.list.mockImplementation((input?: Readonly<{ state?: 'active' | 'archived'; cursor?: string }>) => {
            if (input?.state === 'archived' && input.cursor === 'archived-page-2') return succeededList([archivedSecond], null);
            if (input?.state === 'archived') return succeededList([archivedFirst, archivedElsewhere, archivedStandalone], 'archived-page-2');
            return succeededList([], null, true);
        });
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(readListItems(screen).map((item) => item.kind)).toContain('human_empty'));
        expect(discussionApi.list.mock.calls.filter(([input]) => input?.state === 'archived')).toHaveLength(0);

        await screen.pressByTestIdAsync('session-discussion-archived-disclosure');
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-discussion-archived-1')).not.toBeNull());
        expect(screen.findByTestId('session-discussion-row-archived-elsewhere')).toBeNull();
        expect(screen.findByTestId('session-discussion-row-archived-standalone')).toBeNull();
        expect(readListItems(screen).map((item) => item.kind)).toContain('archived_discussion');
        expect(screen.root.findAllByType('FlatList' as never)).toHaveLength(1);
        expect(screen.findByTestId('session-discussion-archived-load-more')).not.toBeNull();

        await screen.pressByTestIdAsync('session-discussion-archived-load-more');
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-row-discussion-archived-2')).not.toBeNull());
        expect(discussionApi.list).toHaveBeenCalledWith({ state: 'archived', cursor: 'archived-page-2', anchorSessionId: 'conversation-session' }, undefined);

        await screen.pressByTestIdAsync('session-discussion-row-discussion-archived-2');
        expect(navigation.push).toHaveBeenLastCalledWith(expect.stringContaining('/discussions/discussion-archived-2?'));
        expect(navigation.push).toHaveBeenLastCalledWith(expect.stringContaining(`serverId=${encodeURIComponent(credentials.serverId)}`));
        expect(consoleError.mock.calls.some((args) => args.some((value) => (
            typeof value === 'string' && value.includes('Cannot update a component')
        )))).toBe(false);
    });

    it.each([
        { home: 'a Home reporting no archived rows', hasArchived: false, offersArchive: false },
        { home: 'an older Home that omits archive existence', hasArchived: undefined, offersArchive: true },
    ])('settles the Archive disclosure with $home and no extra list read', async ({ hasArchived, offersArchive }) => {
        discussionApi.list.mockImplementation(() => succeededList([], null, hasArchived));
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(readListItems(screen).map((item) => item.kind)).toContain('human_empty'));
        expect(readListItems(screen).some(item => item.kind === 'archived_disclosure')).toBe(offersArchive);
        expect(discussionApi.list.mock.calls.filter(([input]) => input?.state === 'archived')).toHaveLength(0);
    });

    // QA-RERUN-1113 F3: an open Archived group whose list settles empty (the last one was restored) goes away.
    it('withdraws an open archived group once its list is proven empty', async () => {
        discussionApi.list.mockImplementation(() => succeededList([], null));
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(readListItems(screen).map((item) => item.kind)).toContain('archived_disclosure'));
        await screen.pressByTestIdAsync('session-discussion-archived-disclosure');
        await vi.waitFor(() => expect(discussionApi.list).toHaveBeenCalledWith(
            { state: 'archived', anchorSessionId: 'conversation-session' }, undefined,
        ));
        await vi.waitFor(() => {
            const kinds = readListItems(screen).map((item) => item.kind);
            expect(kinds).not.toContain('archived_disclosure');
            expect(kinds).not.toContain('archived_empty');
        });
    });

    it('does not own a second repository decision apart from the shared Lane 05 registry', async () => {
        useEmptyDiscussionApi();
        const { screen } = await renderConversations();

        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull());
        // The canonical body renders through the shared repository snapshot owner;
        // paging stays repository-owned (refreshList/loadMoreList) rather than
        // host-owned. This assertion guards the Lane04/Lane05 boundary: the
        // Lane 04 responsive host must not reconstruct list paging beside this body.
        expect(screen.root.findAllByType('FlatList' as never)).toHaveLength(1);
    });
});
