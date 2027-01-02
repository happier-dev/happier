import 'fake-indexeddb/auto';
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DiscussionPostActionInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import * as React from 'react';
import type { View as NativeView, ViewProps } from 'react-native';
import type { Socket } from 'socket.io-client';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createDeferred, createSessionFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { RegistryAssetPackPayloadV1Schema } from '@happier-dev/protocol/registries';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { createRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { answerDiscussionThreadForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { DISCUSSION_AUDIENCE_ACCEPT_V1, DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1, DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionErrorResponseV1Schema, DiscussionExactMessagesRequestV1Schema, DiscussionReadResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionSettingsResponseV1Schema, DiscussionSettingsSetRequestV1Schema } from '@happier-dev/protocol/discussions/settings';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SessionMessageAccountActorV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildReturnedTaskEditionPart, DiscussionProducerV1Schema, DiscussionTextMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';

const counters = vi.hoisted(() => new Map<string, ReturnType<typeof createRenderCommitCounter>>());
const transcriptList = vi.hoisted(() => ({ state: null as null | Readonly<{ props: unknown;
    refHandle: Readonly<{ scrollToIndex: ReturnType<typeof vi.fn> }> }> }));
vi.mock('react-native', async () => {
    const React = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    const native = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock();
    // Observe real rows at the native presentation boundary; all Discussion, Markdown,
    // repository, Action and store logic remains real.
    const View = React.forwardRef<NativeView, ViewProps>((props, ref) => {
        const id = props.testID ?? '';
        const counter = React.useMemo(() => {
            const counter = createRenderCommitCounter();
            if (id === 'session-discussion-details' || id.startsWith('session-discussion-message-group-')) counters.set(id, counter);
            return counter;
        }, [id]);
        useRenderCommitCounter(counter);
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// Observe settled disclosures; the default native animation boundary leaves timing callbacks pending.
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated'))
    .createReanimatedModuleMock({ settleTimingCallbacks: true }));
const approvalRouterPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: approvalRouterPush } }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    // The host renderer has no measured viewport. Use the canonical native-list
    // presentation boundary (eight visible rows), retaining the real screen,
    // Markdown and data owners. No Discussion logic or row is mocked.
    const mock = createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(),
        renderItemLimit: 8, memoizeItems: true });
    transcriptList.state = mock.state;
    return mock.module;
});
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DiscussionDetailsView } = await import('./DiscussionDetailsView');
const { useDiscussionTitles } = await import('./useDiscussionTitles');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
const { getDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
const { AgentInput } = await import('@/components/sessions/agentInput');
const { publishMountedDiscussionChanges } = await import('@/sync/domains/discussions/discussionChangeWatch');
const { useWorkflowEditorAccountMemory } = await import('@/components/workflows/screens/useWorkflowEditorAccountMemory');
const { writeDiscussionSessionDraft, getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { flushSessionDraft, flushSessionDraftLocally } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { DiscussionComposer } = await import('./DiscussionComposer');
const { buildDiscussionContent, projectDiscussionEntryParts } = await import('./discussionComposerDocument');
const { buildExpressionAttachment } = await import('@/components/expressions/expressionChoice');
const { DiscussionRouteScreen } = await import('./DiscussionRouteScreen');
const { DiscussionPhoneSurfaceHost } = await import('./DiscussionRightSidebar');
const { PresentedDetailNavigationProvider, usePresentedDetailNavigationChrome } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { TranscriptListShell } = await import('@/components/sessions/transcript/viewport/shell/TranscriptListShell');
const { Modal } = await import('@/modal');

async function preparePagedItemDiscussion() {
    const { DISCUSSION_DEFAULT_PAGE_SIZE_V1: pageSize } = await import('@happier-dev/protocol/discussions/api');
    const { serverId, serverUrl, client, fixture } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const discussionId = 'committed-thread';
    const anchor = { kind: 'task' as const, entry: { source: { pluginId: 'happier.triage', localId: 'internal' },
        kindId: 'task', collisionScope: 'personal', entryId: 'paged-task' } };
    expect((await client.create({ creationLocalId: 'paged-item', messageLocalId: 'root', title: 'Paged Task',
        content: { v: 1, parts: [{ t: 'text', text: 'Root comment' }] } })).kind).toBe('succeeded');
    const count = 300;
    const root = fixture.messages[0]!;
    fixture.messages.push(...Array.from({ length: count - 1 }, (_, index) => {
        const seq = index + 2;
        return { ...root, id: `comment-${seq}`, seq, localId: `local-${seq}`,
            content: { t: 'plain' as const, v: { v: 1 as const, parts: [{ t: 'text' as const, text: `Comment ${seq}` }] } } };
    }));
    const discussion = fixture.stored()!.discussion;
    const latest = fixture.messages.at(-1)!;
    Object.assign(discussion, { anchor, messageSeq: count, unreadCount: count, latestMessage: {
        ...discussion.latestMessage, id: latest.id, seq: count, localId: latest.localId,
    } });
    const path = `/v1/discussions/${discussionId}/messages`;
    const pages: { beforeSeq: number | null; messageId: string | null }[] = [];
    homes.answer(serverId, `GET ${path}`, { select: (_input, request) => {
        const query = new URL(request.url, serverUrl).searchParams;
        const messageId = query.get('messageId');
        const beforeSeq = query.has('beforeSeq') ? Number(query.get('beforeSeq')) : null;
        const afterSeq = query.has('afterSeq') ? Number(query.get('afterSeq')) : null;
        pages.push({ beforeSeq, messageId });
        const messages = messageId !== null ? fixture.messages.filter(row => row.id === messageId)
            : afterSeq !== null ? fixture.messages.filter(row => row.seq > afterSeq).slice(0, pageSize)
                : fixture.messages.filter(row => beforeSeq === null || row.seq < beforeSeq).slice(-pageSize);
        return { body: { messages, hasMoreOlder: (messages[0]?.seq ?? 1) > 1, messageSeq: count } };
    } });
    return { serverId, discussionId, anchor, count, pageSize, pages };
}

it('puts a head on each Item comment and keeps the ordinary Discussion grouped', async () => {
    const { ItemDiscussionThread } = await import('./ItemDiscussionThread');
    const { anchor, serverId, discussionId, count, pageSize } = await preparePagedItemDiscussion();
    const first = `comment-${count - pageSize + 1}`;
    const second = `comment-${count - pageSize + 2}`;
    const hasHead = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => {
        expect(screen.findHostByTestId(`session-discussion-message-group-start-${id}`)).not.toBeNull();
        expect(screen.findHostByTestId(`session-discussion-message-face-person-${id}`)).not.toBeNull();
        expect(screen.findHostByTestId(`session-discussion-message-actor-${id}`)).not.toBeNull();
        expect(screen.findHostByTestId(`session-discussion-message-timestamp-${id}`)).not.toBeNull();
    };
    const screen = await renderScreen(<AppPaneProvider><ItemDiscussionThread serverId={serverId} anchor={anchor.entry} /></AppPaneProvider>);
    await vi.waitFor(() => hasHead(screen, first));
    hasHead(screen, second);
    await screen.unmount();
    const ordinary = await renderScreen(<AppPaneProvider>
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active />
    </AppPaneProvider>);
    await vi.waitFor(() => hasHead(ordinary, first));
    expect(ordinary.findHostByTestId(`session-discussion-message-group-continuation-${second}`)).not.toBeNull();
    expect(ordinary.findHostByTestId(`session-discussion-message-actor-${second}`)).toBeNull();
    await ordinary.unmount();
});

it('lays the Item comments and composer out in the page and loads one older page per press', async () => {
    const { StyleSheet } = await import('react-native');
    const { LegendList } = await import('@legendapp/list/react-native');
    const { ItemDiscussionThread } = await import('./ItemDiscussionThread');
    const { anchor, serverId, count, pageSize, pages } = await preparePagedItemDiscussion();
    const screen = await renderScreen(<AppPaneProvider><ItemDiscussionThread serverId={serverId} anchor={anchor.entry} /></AppPaneProvider>);
    const first = count - pageSize + 1;
    const older = 'transcript.olderLoad.continue.action';
    await vi.waitFor(() => expect(screen.findByTestId(older)).not.toBeNull());
    expect(StyleSheet.flatten(screen.findHostByTestId('item-discussion-thread.timeline')?.props.style)?.height).toBeUndefined();
    expect(screen.findHostByTestId('agent-content-layer')).toBeNull();
    expect(screen.findAllByType(LegendList)).toHaveLength(0);
    expect(screen.findByType(DiscussionComposer)).not.toBeNull();
    for (let seq = first; seq <= count; seq++) {
        expect(screen.findHostByTestId(`session-discussion-message-group-start-comment-${seq}`)).not.toBeNull();
    }
    expect(pages).toEqual([{ beforeSeq: null, messageId: null }]);
    await screen.pressByTestIdAsync(older);
    await vi.waitFor(() => expect(screen.findHostByTestId(`session-discussion-message-group-start-comment-${first - pageSize}`)).not.toBeNull());
    await flushHookEffects();
    expect(pages).toEqual([{ beforeSeq: null, messageId: null }, { beforeSeq: first, messageId: null }]);
    await screen.unmount();
});

it('fetches an older linked Item comment directly and reveals it in the page', async () => {
    const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
    const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
    const pageTop = 800;
    const tracker = {
        ...createNearViewportTracker({ initialViewportHeight: 0, quantum: 40 }),
        measureSpan: async () => ({ top: pageTop }),
        scrollToOffset: vi.fn(),
    };
    const { serverId, discussionId, pages } = await preparePagedItemDiscussion();
    const messageId = 'comment-22';
    const itemPresentation = { itemThread: true };
    const screen = await renderScreen(<AppPaneProvider><PluginUiScrollActivityProvider tracker={tracker}>
        <DiscussionDetailsView {...itemPresentation} active
            target={{ kind: 'discussion', address: { serverId }, discussionId, messageId }} />
    </PluginUiScrollActivityProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(tracker.scrollToOffset).toHaveBeenCalledExactlyOnceWith(pageTop));
    expect(screen.findHostByTestId(`session-discussion-message-group-start-${messageId}`)).not.toBeNull();
    expect(pages).toEqual([{ beforeSeq: null, messageId: null }, { beforeSeq: null, messageId }]);
    await screen.unmount();
});

it('brings the composer to the person who presses Reply on an Item comment', async () => {
    const { serverId, discussionId } = await preparePagedItemDiscussion();
    const { registerLocalDraftComposerFocus } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const { discussionDraftFocusKey } = await import('./useDiscussionDraft');
    const screen = await renderScreen(<AppPaneProvider>
        <DiscussionDetailsView itemThread active target={{ kind: 'discussion', address: { serverId }, discussionId }} />
    </AppPaneProvider>);
    await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-message-group-start-comment-299')).not.toBeNull());
    const { scope, draftAddress } = screen.findByType(DiscussionComposer).props;
    const focusComposer = vi.fn(() => true);
    const release = registerLocalDraftComposerFocus(discussionDraftFocusKey(scope, draftAddress), { isCurrent: () => true, focusComposer });
    try {
        const row = screen.root.findAll(node => node.props.message?.id === 'comment-299' && typeof node.props.onReply === 'function')[0]!;
        await act(async () => { row.props.onReply('comment-299'); });
        await vi.waitFor(() => expect(focusComposer).toHaveBeenCalledOnce());
    } finally {
        release();
        await screen.unmount();
    }
});

it.each(['gallery', 'failed preview'] as const)('saves the committed Item PNG from the %s', async surface => {
    const { serverId, client, fixture } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { decodeBase64, encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { hashBinaryContent } = await import('@/sync/encryption/binaryContent');
    const { ItemDiscussionThread } = await import('./ItemDiscussionThread');
    const { t } = await import('@/text');
    const bytes = decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lSgAAAAASUVORK5CYII=');
    const file = { blobId: '5bdba3b7-8150-44b7-91a6-c0f17fe355df', mime: 'image/png',
        sizeBytes: bytes.length, sha256: hashBinaryContent(bytes) };
    const anchor = { kind: 'task' as const, entry: { source: { pluginId: 'happier.triage', localId: 'internal' },
        kindId: 'task', collisionScope: 'personal', entryId: 'receipt-task' } };
    expect((await client.create({ creationLocalId: 'item-image', messageLocalId: 'root', title: 'Review receipt',
        content: { v: 1, parts: [{ t: 'text', text: 'Receipt' }] } })).kind).toBe('succeeded');
    fixture.stored()!.discussion.anchor = anchor;
    const message = fixture.messages[0]!;
    message.content = { t: 'plain', v: { v: 1, parts: [{ t: 'attachment',
        attachment: { kind: 'file', id: file.blobId, name: 'receipt.png', file } }] } };
    const route = `/v1/discussions/${message.discussionId}/messages/${message.id}/attachments/${file.blobId}`;
    let unavailable = surface === 'failed preview';
    homes.answer(serverId, `GET ${route}`, { select: () => unavailable
        ? { status: 409, body: { error: 'binary_content_unavailable' } }
        : { body: { blobId: file.blobId, content: { t: 'plain', v: encodeBase64(bytes) } } } });
    const save = vi.spyOn(await import('@/sync/runtime/files/saveFileBytes'), 'saveFileBytes').mockResolvedValue('saved');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('item-image-gallery');
    const screen = await renderScreen(<AppPaneProvider><ItemDiscussionThread serverId={serverId} anchor={anchor.entry} /></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('item-discussion-thread.timeline')).not.toBeNull());
        const tile = `message-attachments-inline-image:${file.blobId}`;
        if (surface === 'gallery') {
            await vi.waitFor(() => expect(screen.findByTestId(`message-attachments-inline-image-preview:${file.blobId}`)).not.toBeNull());
            await screen.pressByTestIdAsync(tile);
            const gallery = show.mock.lastCall?.[0]?.props?.items;
            expect(gallery).toHaveLength(1);
            await act(async () => gallery[0].openFile());
        } else {
            await vi.waitFor(() => expect(screen.findByTestId(tile)?.props.accessibilityHint)
                .toBe(t('files.sessionMedia.previewUnavailableA11y')));
            unavailable = false;
            await screen.pressByTestIdAsync(tile);
        }
        await vi.waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fileName: 'receipt.png', bytes })));
        expect(show).toHaveBeenCalledTimes(surface === 'gallery' ? 1 : 0);
    } finally {
        await screen.unmount();
        save.mockRestore();
        show.mockRestore();
    }
});

it('keeps the mounted thread out of unrelated pane, Session visibility and Discussion list updates', async () => {
    const { serverId, scope, client, accountLifetime } = await prepareLongDiscussion();
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { markSessionSurfaceVisible, markSessionSurfaceHidden } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    let openBottom: () => void;
    function PaneControls() {
        openBottom = useAppPaneScope('discussion:committed-thread').openBottom;
        return null;
    }
    const screen = await renderScreen(<AppPaneProvider><PaneControls /><DiscussionDetailsView active standaloneSurface
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('session-discussion-details')).not.toBeNull());
    const counter = counters.get('session-discussion-details')!;
    const idle = { renders: 0, commits: 0 };
    // Opening settles in several steps; measure from the first quiet moment.
    await vi.waitFor(async () => {
        counter.reset();
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
        expect(counter.read()).toEqual(idle);
    }, { timeout: 10_000 });
    const before = homes.requestsFor('/v1/discussions/committed-thread').length;
    counter.reset();
    await act(async () => openBottom());
    const pane = counter.read();
    counter.reset();
    await act(async () => markSessionSurfaceVisible('unrelated-session', serverId));
    const visibility = counter.read();
    await act(async () => markSessionSurfaceHidden('unrelated-session', serverId));
    counter.reset();
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime });
    await act(async () => { await repository.refreshList('archived'); });
    const list = counter.read();
    const requests = homes.requestsFor('/v1/discussions/committed-thread').length - before;
    console.info('DISCUSSION_UNRELATED_SCOPE_COST', JSON.stringify({ pane, visibility, list, requests }));
    expect({ pane, visibility, list, requests }).toEqual({ pane: idle, visibility: idle, list: idle, requests: 0 });
    await screen.unmount();
});
function discussionSuggestions(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const props: React.ComponentProps<typeof AgentInput> = screen.root.findByType(AgentInput).props;
    const source = props.autocompleteSuggestions;
    if (typeof source !== 'function') throw new Error('Expected the Discussion autocomplete handler');
    return (query: string, signal: AbortSignal) => source(query, signal, () => {});
}
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let homeSequence = 0;
afterEach(async () => {
    await standardCleanup();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    counters.clear();
    vi.useRealTimers();
});

async function prepareDiscussionHome(configureSocket?: (socket: Socket) => void, options?: Readonly<{
    losePost?: boolean | 'before-commit';
    signedInActions?: true;
    syncDrafts?: true;
    projectRows?: Parameters<typeof createPlainProjectAccountRowListFixture>[0];
    recentMachinePaths?: Array<{ machineId: string; path: string }>;
    e2ee?: Readonly<{ secret: Uint8Array; discussionId: string }>;
}>) {
    // Each fixture is a cold Home. Reusing an identity also reuses retained
    // Account projections, turning later cold-read cases into warm refreshes.
    const sequence = ++homeSequence;
    const serverUrl = `https://discussion-cost-${sequence}.test`;
    const serverIdentityId = `srv_discussion_cost_${sequence}`;
    const e2ee = options?.e2ee;
    const credentials = e2ee || options?.signedInActions ? await (async () => {
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const token = createAccountTokenForTests('alice', { currentAccount: true });
        if (!e2ee) return { token };
        const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        return { token, secret: encodeBase64(e2ee.secret, 'base64url') };
    })() : undefined;
    const localServerId = await homes.addHome({ name: 'Discussion costs', serverUrl, serverIdentityId, accountId: 'alice', currentAccount: true,
        ...(e2ee ? { accountEncryptionMode: 'e2ee' as const } : {}), ...(credentials ? { credentials } : {}) });
    const serverId = resolveServerProfileScopeIdForIdentifier(localServerId);
    if (e2ee) {
        const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret: e2ee.secret, homeId: serverIdentityId, accountId: 'alice',
        }) });
    }
    if (options?.projectRows) homes.answer(serverId, 'POST /v1/account/project-rows/list', {
        body: createPlainProjectAccountRowListFixture(options.projectRows),
    });
    if (options?.recentMachinePaths) homes.answer(serverId, `GET ${AUTHORING_MEMORY_ROUTE_V1}`, {
        body: AuthoringMemoryListResponseV1Schema.parse({
            rows: [{ key: 'recentMachinePaths', revision: 1, content: { t: 'plain', v: options.recentMachinePaths } }],
        }),
    });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true },
        ...(options?.syncDrafts ? { drafts: { enabled: true } } : {}) } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    // A settled empty Account, not a missing materialization endpoint whose
    // canonical retry lifecycle would contaminate an idle-read measurement.
    for (const path of ['/v1/plugins/availability/materializations/read', '/v1/plugins/availability/intents/list']) {
        const response = createEmptyAccountBootstrapHttpResponse(path, { method: 'POST' });
        if (!response) throw new Error(`Missing canonical Account bootstrap fixture: ${path}`);
        homes.answer(serverId, `POST ${path}`, { body: await response.json() });
    }
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });
    homes.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
    homes.answer(serverId, '/v2/sessions/active', { body: { sessions: [], nextCursor: null, hasNext: false } });
    homes.answer(serverId, '/v2/sessions/metadata-upgrades', { body: { sessionIds: [] } });
    homes.answer(serverId, '/v2/session-organization', { body: SessionOrganizationSnapshotResponseSchema.parse({ snapshot: {
        schemaVersion: 1, version: 0, pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
    } }) });
    const fixture = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false, losePost: options?.losePost,
        ...(e2ee ? { mode: 'e2ee' as const, discussionId: e2ee.discussionId } : {}) });
    const discussionId = e2ee?.discussionId ?? 'committed-thread';
    let roster = DiscussionParticipantsListResponseV1Schema.parse({
        discussionId, ownerAccountId: 'alice', access: 'owner', participants: [],
        grants: Array.from({ length: 4 }, (_, index) => ({ principal: { kind: 'account', accountId: `person-${index}` },
            accessLevel: 'edit', createdByAccountId: 'alice', createdAt: 1, display: { name: `Person ${index}`, username: null } })),
        accountActors: ['alice', ...Array.from({ length: 4 }, (_, index) => `person-${index}`)].map(accountId => ({
            v: 1 as const, accountId, accessibility: 'current' as const, profile: {
                name: accountId === 'alice' ? 'Alice' : `Person ${accountId.at(-1)}`,
                firstName: accountId === 'alice' ? 'Alice' : `Person ${accountId.at(-1)}`,
                lastName: null, username: accountId, avatarUrl: null,
            },
        })),
    });
    homes.answer(serverId, `/v1/discussions/${discussionId}/participants`, { select: () => ({ body: roster }) });
    for (const id of ['alice', ...Array.from({ length: 4 }, (_, index) => `person-${index}`)]) {
        homes.answer(serverId, `/v1/user/${id}`, { body: { user: { id, firstName: id === 'alice' ? 'Alice' : `Person ${id.at(-1)}`,
            lastName: null, username: id, avatar: null, bio: null, status: 'none', publicKey: null } } });
    }
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'alice', configureSocket,
        request: createSessionReadBatchFetchBoundary(homes.request), ...(credentials ? { credentials } : {}) });
    await prepareSessionDraftPersistenceStorage();
    const scope = { serverId, accountId: 'alice' };
    const client = createDiscussionClient({ scope, availability: 'available' });
    return { serverId, serverUrl, serverIdentityId, scope, fixture, client, roster, credentials,
        setRoster: (value: typeof roster) => { roster = value; } };
}

async function prepareLongDiscussion(configureSocket?: (socket: Socket) => void, options?: Parameters<typeof prepareDiscussionHome>[1]) {
    const home = await prepareDiscussionHome(configureSocket, options);
    const { serverId, serverUrl, scope, fixture, client, roster } = home;
    const created = await client.create({ creationLocalId: 'cost-thread', messageLocalId: 'cost-root', title: 'Long discussion',
        content: { v: 1, parts: [{ t: 'text', text: '**Root** question' }] } });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    const root = fixture.messages[0]!;
    let archived = false;
    let participantAccounts = roster.accountActors ?? [];
    let participantSessionIds: readonly string[] | undefined;
    const newMessage = (seq: number): typeof root => ({ ...root, id: `message-${seq}`, localId: `local-${seq}`, seq,
        authorAccountId: `person-${seq % 4}`, accountActor: { v: 1, accountId: `person-${seq % 4}`,
            profile: { name: `Person ${seq % 4}`, firstName: null, lastName: null, username: null, avatarUrl: null } },
        producerV1: seq % 100 === 0 ? { v: 1, kind: 'workflow', runId: `run-${seq / 100}`,
            invocationRecordId: `invocation-${seq}`, invocationAttempt: '0',
            execution: { kind: 'action', actionId: 'review.verdict' }, outcome: 'answer' } : null,
        content: { t: 'plain', v: { v: 1, parts: [
            { t: 'text', text: `**Answer ${seq}** with code \`value\` for ` },
            { t: 'mention', participant: { kind: 'account', accountId: 'person-0' } },
        ] } }, mentionedAccountIds: ['person-0'], createdAt: seq });
    fixture.messages.push(...Array.from({ length: 299 }, (_, index) => newMessage(index + 2)));
    // Protected Workflow replies require their exact Run summaries before the
    // timeline can commit its bands. Answer the storage boundary with real
    // accepted-snapshot/key producers, retaining the real Action and reader.
    const workflowRows = await createWorkflowRunListStorageFixture({
        definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Review the answer', references: [], attachments: [] }, result: { kind: 'text' } }] }),
        runs: [1, 2, 3].map(index => createWorkflowRunSummaryFixture({
            id: `run-${index}`, ownerAccountId: 'alice', state: 'succeeded', workflowCustodyState: 'settled',
            origin: { kind: 'direct', discussion: { discussion: { serverId, discussionId: 'committed-thread' },
                messageId: root.id, throughSeq: 1 } },
        })),
    });
    homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: body => {
        expect(body).toMatchObject({ operation: 'list' });
        return { body: workflowRows };
    } });
    // The current server's summary query already projects the admitted roster's
    // complete profiles, independently of the paged authored messages.
    homes.answer(serverId, 'GET /v1/discussions/committed-thread', { select: () => {
        const latest = fixture.messages.at(-1)!;
        const discussion = fixture.stored()!.discussion;
        return { body: { discussion: { ...discussion, participantAccounts, ...(participantSessionIds ? { participantSessionIds } : {}), messageSeq: fixture.messages.length,
            archivedAt: archived ? 1 : null,
            capabilities: { ...discussion.capabilities, postMessages: !archived, archive: !archived, restore: archived },
            unreadCount: fixture.messages.length, latestMessage: { ...discussion.latestMessage,
                id: latest.id, localId: latest.localId, seq: latest.seq, authorAccountId: latest.authorAccountId,
                accountActor: latest.accountActor, producerV1: latest.producerV1, createdAt: latest.createdAt } } } };
    } });
    homes.answer(serverId, 'GET /v1/discussions/committed-thread/messages', { select: (_input, request) => {
        const after = Number(new URL(request.url).searchParams.get('afterSeq') ?? 0);
        return { body: { messages: fixture.messages.filter(row => row.seq > after), hasMoreOlder: false, messageSeq: fixture.messages.length } };
    } });
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime: binding.getCurrent().get(serverId)! });
    return { ...home, repository, accountLifetime: binding.getCurrent().get(serverId)!, newMessage, workflowRows,
        setParticipantAccounts: (value: typeof participantAccounts) => { participantAccounts = value; },
        setParticipantSessionIds: (value: readonly string[]) => { participantSessionIds = value; },
        setArchived: (value: boolean) => { archived = value; } };
}

it('loads the recipient roster when sending a restored Doc margin draft without opening Send to', async () => {
    const { ArtifactPassageThreadReply } = await import('@/components/artifacts/ArtifactPassageThreadReply');
    const { serverId, scope, client, fixture } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const discussionId = 'committed-thread';
    const route = `/v1/discussions/${discussionId}/participants`;
    const content = (text: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text }] });
    expect((await client.create({ creationLocalId: 'margin-recipient', messageLocalId: 'root', title: 'Review',
        content: content('Initial comment') })).kind).toBe('succeeded');
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime: binding.getCurrent().get(serverId)! });
    await act(async () => { await repository.refreshSummary(discussionId); });
    writeDiscussionSessionDraft({ scope, address: { kind: 'discussion', discussionId },
        patch: { text: 'Please review', recipients: [{ kind: 'account', accountId: 'person-0' }] } });
    const screen = await renderScreen(<AppPaneProvider><ArtifactPassageThreadReply serverId={serverId}
        discussionId={discussionId} resolveAccountLabel={() => null} resolveSessionLabel={() => null} onOpen={() => {}} /></AppPaneProvider>);

    await vi.waitFor(() => expect(screen.root.findByType(DiscussionComposer).props.disabled).toBe(false));
    expect(homes.requestsFor(route)).toHaveLength(0);
    await screen.pressByTestIdAsync('new-session-composer-send');
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(2));
    expect(fixture.messages[1]?.content).toMatchObject({ t: 'plain', v: { parts: expect.arrayContaining([
        { t: 'mention', participant: { kind: 'account', accountId: 'person-0' } },
    ]) } });
    expect(homes.requestsFor(route)).toHaveLength(1);
});

it.each(['on the current page', 'above the current page'])('shows a reply’s channel destination when its ancestor is %s', async (location) => {
    const { serverId, scope, client, fixture } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const discussionId = 'committed-thread';
    const route = `/v1/discussions/${discussionId}/messages`;
    const content = (text: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text }] });
    expect((await client.create({ creationLocalId: 'channel-reply', messageLocalId: 'root', title: 'Review',
        content: content('Thread root') })).kind).toBe('succeeded');
    const source = { ...fixture.messages[0]!, id: 'inbound-email', localId: 'inbound-email', seq: 2,
        content: { t: 'plain' as const, v: { ...content('An invoice question'), externalSource: { kind: 'channel' as const,
            providerPluginId: 'happier.channel.email', conversationDisplayName: 'billing@example.test' } } } };
    const reply = { ...fixture.messages[0]!, id: 'intermediate-reply', localId: 'intermediate-reply', seq: 3,
        content: { t: 'plain' as const, v: content('I am checking') },
        replyTarget: { kind: 'message' as const, messageId: source.id } };
    fixture.messages.push(source, reply);
    homes.answer(serverId, `GET ${route}`, { select: (_input, request) => {
        const requested = new URL(request.url).searchParams.get('messageId');
        const messages = requested ? fixture.messages.filter(row => row.id === requested)
            : location === 'above the current page' ? [reply] : fixture.messages;
        return { body: { messages, hasMoreOlder: !requested && location === 'above the current page', messageSeq: 3 } };
    } });
    writeDiscussionSessionDraft({ scope, address: { kind: 'discussion', discussionId },
        patch: { text: 'Here is the answer', replyTarget: { kind: 'message', messageId: reply.id } } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId }} active /></AppPaneProvider>);

    await vi.waitFor(() => {
        expect(screen.findHostByTestId('session-discussion-reply-outward')).not.toBeNull();
        expect(screen.getTextContent()).toContain('billing@example.test');
    });
    expect(homes.requestsFor(`${route}?messageId=${source.id}`)).toHaveLength(location === 'above the current page' ? 1 : 0);
    await screen.pressByTestIdAsync('new-session-composer-send');
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(4));
    expect(fixture.messages[3]?.replyTarget).toEqual({ kind: 'message', messageId: reply.id });
    expect(homes.requestsFor(route).filter(request => request.method === 'POST')).toHaveLength(1);
});

it.each(['gallery', 'failed preview'] as const)('opens the exact Discussion PNG from the %s and keeps folders expandable', async (surface) => {
    const { serverId, scope, client, fixture } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { decodeBase64, encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { hashBinaryContent } = await import('@/sync/encryption/binaryContent');
    const { DiscussionMessageAttachments } = await import('./DiscussionMessageAttachments');
    const save = vi.spyOn(await import('@/sync/runtime/files/saveFileBytes'), 'saveFileBytes').mockResolvedValue('saved');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('attachment-gallery');
    const discussionId = 'committed-thread';
    const messageId = 'committed-root';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lSgAAAAASUVORK5CYII=';
    const bytes = decodeBase64(png);
    const file = { blobId: 'e8eb80ae-7e18-4bbe-8c0e-c9d762787a86', mime: 'image/png',
        sizeBytes: bytes.length, sha256: hashBinaryContent(bytes) };
    const attachments = [
        { kind: 'file' as const, id: file.blobId, name: 'invoice.png', file },
        { kind: 'folder' as const, id: 'b307695c-61ce-4d3e-80d6-2a551abc1375', name: 'notes', directories: [],
            entries: [{ relativePath: 'details.txt', file: { ...file, mime: 'text/plain', blobId: '538d1bb3-b24e-481d-8fe1-8418225f6b7b' } }] },
    ];
    expect((await client.create({ creationLocalId: 'image-read', messageLocalId: 'root', title: 'Invoice',
        content: { v: 1, parts: [{ t: 'text', text: 'Invoice' }] } })).kind).toBe('succeeded');
    fixture.messages[0]!.content = { t: 'plain', v: { v: 1, parts: attachments.map(attachment => ({ t: 'attachment', attachment })) } };
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime: binding.getCurrent().get(serverId)! });
    await repository.refreshDiscussion(discussionId);
    const route = `/v1/discussions/${discussionId}/messages/${messageId}/attachments/${file.blobId}`;
    let unavailable = surface === 'failed preview';
    homes.answer(serverId, `GET ${route}`, { select: () => unavailable
        ? { status: 409, body: { error: 'binary_content_unavailable' } }
        : { body: { blobId: file.blobId, content: { t: 'plain', v: encodeBase64(bytes) } } } });
    const screen = await renderScreen(<DiscussionMessageAttachments messageId={messageId} attachments={attachments}
        reader={{ client, repository, discussionId }} />);
    try {
        const path = `message-attachments-inline-image:${file.blobId}`;
        if (surface === 'gallery') {
            await vi.waitFor(() => expect(screen.findByTestId(`message-attachments-inline-image-preview:${file.blobId}`)).not.toBeNull());
            await screen.pressByTestIdAsync(path);
            const gallery = show.mock.lastCall?.[0]?.props?.items;
            expect(gallery).toHaveLength(1);
            await act(async () => gallery[0].openFile());
        } else {
            const { t } = await import('@/text');
            await vi.waitFor(() => expect(screen.findByTestId(path)?.props.accessibilityHint)
                .toBe(t('files.sessionMedia.previewUnavailableA11y')));
            unavailable = false;
            await screen.pressByTestIdAsync(path);
        }
        await vi.waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'invoice.png', bytes })));
        expect(show).toHaveBeenCalledTimes(surface === 'gallery' ? 1 : 0);
        expect(screen.getTextContent()).toContain('notes');
        expect(screen.getTextContent()).not.toContain('notes/details.txt');
        const folder = screen.root.findAll(node => typeof node.props.onPress === 'function')
            .find(node => node.findAll(child => child.props.children === 'notes').length > 0);
        expect(folder).toBeDefined();
        await act(async () => folder!.props.onPress());
        expect(screen.getTextContent()).toContain('notes/details.txt');
    } finally {
        save.mockRestore();
        show.mockRestore();
    }
});

it('reads check-in settings once when the Discussion menu opens and zero times while closed', async () => {
    const { serverId, client } = await prepareDiscussionHome();
    const created = await client.create({ creationLocalId: 'check-in-thread', messageLocalId: 'check-in-root', title: 'Human discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Root question' }] } });
    expect(created.kind).toBe('succeeded');
    const route = '/v1/discussions/committed-thread/settings';
    homes.answer(serverId, `GET ${route}`, { body: { discussionId: 'committed-thread', settings: { coordination: { autonomousCheckIn: { afterTurns: null } } } } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Root question'));
    await flushHookEffects();
    expect(homes.requestsFor(route)).toHaveLength(0);
    await screen.pressByTestIdAsync('session-discussion-actions-menu');
    await vi.waitFor(() => expect(screen.findByTestId('session-discussion-dont-pause')?.props.accessibilityState?.checked).toBe(true));
    expect(homes.requestsFor(route)).toHaveLength(1);
});

it('asks who answers by default once, when the person begins to write before the participants are known', async () => {
    const { serverId, client } = await prepareDiscussionHome();
    const created = await client.create({ creationLocalId: 'writing-thread', messageLocalId: 'writing-root', title: 'Human discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Root question' }] } });
    expect(created.kind).toBe('succeeded');
    const route = '/v1/discussions/committed-thread/settings';
    homes.answer(serverId, `GET ${route}`, { body: { discussionId: 'committed-thread', settings: { coordination: {} } } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Root question'));
    await flushHookEffects();
    expect(homes.requestsFor(route)).toHaveLength(0);
    const input = (): React.ComponentProps<typeof AgentInput> => screen.root.findByType(AgentInput).props;
    for (const text of ['D', 'Dr', '', 'D']) await act(async () => { input().onChangeText?.(text); });
    await flushHookEffects();
    expect(homes.requestsFor(route)).toHaveLength(1);
    await screen.unmount();
});

it('asks who answers by default once, when Invite opens in a Discussion that names no agent', async () => {
    const { serverId, client } = await prepareDiscussionHome();
    const created = await client.create({ creationLocalId: 'invite-thread', messageLocalId: 'invite-root', title: 'Human discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Root question' }] } });
    expect(created.kind).toBe('succeeded');
    const route = '/v1/discussions/committed-thread/settings';
    homes.answer(serverId, `GET ${route}`, { body: { discussionId: 'committed-thread', settings: { coordination: {} } } });
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane"><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Root question'));
    await flushHookEffects();
    expect(homes.requestsFor(route)).toHaveLength(0);
    await screen.pressByTestIdAsync('session-discussion-invite');
    await vi.waitFor(() => expect(homes.requestsFor(route)).toHaveLength(1));
    await flushHookEffects();
    expect(homes.requestsFor(route)).toHaveLength(1);
    await screen.unmount();
});

/** Mounts a composer other than the Discussion's own, with the real document owner behind it. */
async function prepareOtherComposer(scope: Readonly<{ serverId: string; accountId: string }>, ref: Readonly<{ kind: 'session'; sessionId: string } | { kind: 'newSession'; instanceId: string }>, editable = true) {
    const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
    const { createNewSessionComposerDocumentOwner } = await import('@/components/sessions/composer/newSessionComposerDocumentOwner');
    const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
    const { registerComposerPresentationTarget, registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const { ComposerEntityDropTarget } = await import('@/components/sessions/composer/ComposerEntityDropTarget');
    const { SESSION_COMPOSER_SUGGESTION_KINDS } = await import('@/components/autocomplete/composerSuggestionKinds');
    const document = ref.kind === 'session' ? createExistingSessionComposerDocumentOwner({ scope, ref }) : createNewSessionComposerDocumentOwner({ scope, ref });
    const target: Parameters<typeof registerComposerPresentationTarget>[1] = {
        readRevision: () => document.read().revision,
        readScope: () => scope,
        readSnapshot: () => projectComposerDocumentSnapshot({ owner: document, attachmentCatalog: { entriesById: null },
            presentation: { layout: 'wrap', focused: false, editable: true, submittable: true, submitting: false, running: false } }),
        replace: (text, revision) => revision === document.read().revision
            ? document.replaceDocument({ ...document.read().document, text }) : document.read().revision,
        commitDocument: ({ expectedRevision, mutation }) => document.apply(expectedRevision, mutation),
    };
    let unregister = () => {};
    await act(async () => {
        unregister = ref.kind === 'session'
            ? registerSessionComposerPresentationTarget({ serverId: scope.serverId, sessionId: ref.sessionId }, target)
            : registerComposerPresentationTarget(ref, target);
    });
    const id = ref.kind === 'session' ? ref.sessionId : ref.instanceId;
    return { unregister, mentions: () => document.read().document.structuredInputMentions,
        element: <ComposerEntityDropTarget key={id} id={`other-composer:${id}`} scope={scope} refValue={ref} bounds={() => null}
            inputRef={{ current: null }} presented editable={editable} kinds={SESSION_COMPOSER_SUGGESTION_KINDS} /> };
}

/** The chooser's rows as they read: every option's name, and whether it can be taken. */
function readChooserRows(chooser: Awaited<ReturnType<typeof renderScreen>>, SelectionList: React.ComponentType<never>) {
    return chooser.root.findByType(SelectionList as React.ElementType).props.rootStep.sections
        .flatMap((section: { options: Array<{ id: string; label: string; disabled?: boolean; icon?: unknown }> }) => section.options)
        .map((option: { label: string; disabled?: boolean; icon?: unknown }) => ({ label: option.label, disabled: option.disabled === true, marked: option.icon != null }));
}

const openDiscussionMention = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
    await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
    vi.mocked(Modal.show).mockClear();
    await screen.pressByTestIdAsync('session-discussion-actions-menu');
    await vi.waitFor(() => expect(screen.findByTestId('discussion-mention-in-composer')).not.toBeNull());
    await screen.pressByTestIdAsync('discussion-mention-in-composer');
};

it('names every composer the open Discussion can go into, and leaves out its own', async () => {
    const { serverId, scope } = await prepareLongDiscussion();
    const { SessionListMoveSheet } = await import('@/components/sessions/shell/move-sheet/SessionListMoveSheet');
    const { SelectionList } = await import('@/components/ui/selectionList');
    const { useEntityComposerMention } = await import('@/components/ui/treeDragDrop/useEntityComposerMention');
    const { storage } = await import('@/sync/domains/state/storage');
    const { t } = await import('@/text');
    await act(async () => { storage.getState().applySessions([['release-work', 'Release work'], ['view-only', 'View only']]
        .map(([id, name]) => createSessionFixture({ id: id!, serverId, active: false,
            metadata: { path: '/repo', host: 'computer', homeDir: '/home/alice', name } }))); });
    const session = await prepareOtherComposer(scope, { kind: 'session', sessionId: 'release-work' });
    const fresh = await prepareOtherComposer(scope, { kind: 'newSession', instanceId: 'fresh-draft' });
    const locked = await prepareOtherComposer(scope, { kind: 'session', sessionId: 'view-only' }, false);
    let mentionSession: () => Promise<unknown> = async () => null;
    function SessionMention() {
        const mention = useEntityComposerMention();
        mentionSession = () => mention({ kind: 'session', scope, address: { serverId, sessionId: 'release-work' } }, 'Release work');
        return null;
    }
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
        {session.element}{fresh.element}{locked.element}<SessionMention /></AppPaneProvider>);
    const openedChooser = async () => {
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
        return renderScreen(<SessionListMoveSheet {...vi.mocked(Modal.show).mock.lastCall![0].props as unknown as React.ComponentProps<typeof SessionListMoveSheet>} />);
    };
    const newSession = t('transcript.selection.sendTo.newSession');
    try {
        await openDiscussionMention(screen);
        const chooser = await openedChooser();
        try {
            const rows = readChooserRows(chooser, SelectionList as React.ComponentType<never>);
            expect(rows).toEqual([
                { label: 'Release work', disabled: false, marked: true },
                { label: newSession, disabled: false, marked: true },
            ]);
            await chooser.pressByTestIdAsync('session-list-move-sheet:root:option:' + rows.findIndex((row: { label: string }) => row.label === newSession));
            await vi.waitFor(() => expect(fresh.mentions()).toEqual([expect.objectContaining({ kind: 'happier.discussion', ref: 'discussion:committed-thread', label: 'Long discussion' })]));
            expect(session.mentions()).toEqual([]);
        } finally { await chooser.unmount(); }

        // The same names serve every other thing: a Session from its row's menu isn't offered its own composer.
        vi.mocked(Modal.show).mockClear();
        await act(async () => { void mentionSession(); });
        const sessionChooser = await openedChooser();
        try {
            expect(readChooserRows(sessionChooser, SelectionList as React.ComponentType<never>).map((row: { label: string }) => row.label).sort())
                .toEqual(['Long discussion', newSession].sort());
        } finally { await sessionChooser.unmount(); }
    } finally {
        await screen.unmount();
        session.unregister(); fresh.unregister(); locked.unregister();
    }
});

it('says once that no other composer is open, without offering the Discussion to itself', async () => {
    const { serverId } = await prepareLongDiscussion();
    const { SessionListMoveSheet } = await import('@/components/sessions/shell/move-sheet/SessionListMoveSheet');
    const { SelectionList } = await import('@/components/ui/selectionList');
    const { t } = await import('@/text');
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    try {
        await openDiscussionMention(screen);
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
        const chooser = await renderScreen(<SessionListMoveSheet {...vi.mocked(Modal.show).mock.lastCall![0].props as unknown as React.ComponentProps<typeof SessionListMoveSheet>} />);
        try {
            expect(readChooserRows(chooser, SelectionList as React.ComponentType<never>))
                .toEqual([{ label: t('entityDragDrop.composer.mentionInComposer'), disabled: true, marked: false }]);
        } finally { await chooser.unmount(); }
    } finally { await screen.unmount(); }
});

it('puts the open Discussion straight into the one other composer from its own menu', async () => {
    const { serverId, scope } = await prepareLongDiscussion();
    const session = await prepareOtherComposer(scope, { kind: 'session', sessionId: 'release-work' });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />{session.element}</AppPaneProvider>);
    try {
        await openDiscussionMention(screen);
        await vi.waitFor(() => expect(session.mentions()).toEqual([
            expect.objectContaining({ kind: 'happier.discussion', ref: 'discussion:committed-thread', label: 'Long discussion' })]));
        expect(Modal.show).not.toHaveBeenCalled();
    } finally {
        await screen.unmount();
        session.unregister();
    }
});

it('offers an archived Discussion for a composer, and none whose Account is not the active one', async () => {
    const { serverId, repository, setArchived } = await prepareLongDiscussion();
    setArchived(true);
    await repository.refreshSummary('committed-thread');
    const { storage } = await import('@/sync/domains/state/storage');
    const activeScope = storage.getState().profileScope;
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    const actionIds = (): string[] => screen.find(node => node.props.triggerTestID === 'session-discussion-actions-menu'
        && Array.isArray(node.props.actions)).props.actions.map((action: { id: string }) => action.id);
    try {
        await vi.waitFor(() => expect(actionIds()).toEqual(expect.arrayContaining(['mentionInComposer', 'restore'])));
        await act(async () => { storage.setState({ profileScope: { serverId: 'another-home', accountId: 'alice' } }); });
        expect(actionIds()).not.toContain('mentionInComposer');
    } finally {
        await act(async () => { storage.setState({ profileScope: activeScope }); });
        await screen.unmount();
    }
});

it('names the agents of a freshly opened Discussion, each Session read once', async () => {
    const { serverId, fixture, client } = await prepareDiscussionHome();
    const created = await client.create({ creationLocalId: 'named-agents', messageLocalId: 'named-agents-root', title: 'Named agents',
        content: { v: 1, parts: [{ t: 'text', text: 'Should it add?' }] } });
    expect(created.kind).toBe('succeeded');
    // Nothing on this device has listed or opened the Session that answered.
    const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const sessionPath = '/v2/sessions/answering-session';
    let sessionReads = 0;
    const body = { session: createPlainSessionCurrentProjectionRecordFixture({
        id: 'answering-session', active: false, metadata: { path: '/repo', host: 'host', homeDir: '/home/alice', name: 'Harbor reader' },
    }) };
    homes.answer(serverId, `GET ${sessionPath}`, { select: () => { sessionReads += 1; return { body }; } });
    for (const seq of [2, 3]) fixture.messages.push({ ...fixture.messages[0]!, id: `answer-${seq}`, localId: `answer-${seq}`, seq,
        content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'It should add.' }] } },
        producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: 'answering-session' }) });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active standaloneSurface /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Harbor reader'), { timeout: 10_000 });
    await flushHookEffects();
    expect(sessionReads).toBe(1);
});

it.each(['plain', 'e2ee'] as const)('names shared model Agents before their roster opens (%s)', async mode => {
    const creationLocalId = 'viewer-agent-names';
    const discussionId = mode === 'plain' ? 'committed-thread'
        : deriveDiscussionIdV1({ createdByAccountId: 'alice', creationLocalId })!;
    const { serverId, fixture, client, roster, setRoster } = await prepareDiscussionHome(undefined,
        mode === 'plain' ? undefined : { e2ee: { secret: new Uint8Array(32).fill(25), discussionId } });
    const text = (value: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text: value }] });
    expect((await client.create({ creationLocalId, messageLocalId: 'model-root', title: 'Model discussion',
        content: text('Which approach should we use?') })).kind).toBe('succeeded');
    // The encrypted case gives both the same name: their Agent then tells them apart.
    const shared = mode === 'e2ee' ? 'shared-model' : null;
    const agents = [['pi', 'Pi'], ['opencode', 'OpenCode']]
        .map(([agentId, agent]) => [agentId!, shared ? `${shared} · ${agent}` : agent!] as const);
    for (const [agentId, name] of agents) {
        expect((await client.post({ discussionId, localId: `answer-${agentId}`, content: text(`Answer from ${name}`),
            ...(agentId === 'opencode' ? { replyTarget: { kind: 'message' as const, messageId: 'committed-2' } } : {}),
        })).kind).toBe('succeeded');
        fixture.messages.at(-1)!.producerV1 = DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: `private-${agentId}` });
    }
    fixture.messages[0]!.participantDeliveryV1 = [{
        participantSessionId: 'private-opencode', disposition: 'held', code: 'session_input_target_unavailable',
    }];
    const discussion = fixture.stored()!.discussion;
    const threadRoute = `/v1/discussions/${discussionId}`;
    homes.answer(serverId, `GET ${threadRoute}`, { body: { discussion: {
        ...discussion, ownerAccountId: 'colleague', access: 'edit', capabilities: { ...discussion.capabilities, manageAccess: false },
        participantSessionIds: agents.map(([agentId]) => `private-${agentId}`),
    } } });
    setRoster(DiscussionParticipantsListResponseV1Schema.parse({
        ...roster, ownerAccountId: 'colleague', access: 'edit',
        participants: agents.map(([agentId]) => ({
            participant: { kind: 'model', participantSlotId: `slot-${agentId}` },
            display: { agentIdentity: { pluginId: `happier.agent.${agentId}`, localId: agentId }, ...(shared ? { modelId: shared } : {}) },
            sessionId: `private-${agentId}`, answerPolicy: 'when_addressed', createdAt: 1,
        })),
    }));
    for (const [agentId] of agents) homes.answer(serverId, `GET /v2/sessions/private-${agentId}`, {
        status: 404, body: { error: 'Session not found' },
    });

    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null} authenticatedDisplay>
        <AppPaneProvider><DiscussionDetailsView
            target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface /></AppPaneProvider>
    </InjectedAuthProvider>);
    const rosterReads = () => homes.requestsFor(`${threadRoute}/participants`).filter(({ method }) => method === 'GET').length;
    try {
        await vi.waitFor(() => {
            agents.forEach(([agentId, name], index) => {
                const messageId = `committed-${index + 2}`;
                expect(screen.findHostByTestId(`session-discussion-message-actor-${messageId}`)?.props.children).toBe(name);
                const face = screen.findByTestId(`session-discussion-message-face-agent-${messageId}`);
                expect(face?.findAllByProps({ agentId, serverId, machineId: null }).length).toBeGreaterThan(0);
            });
            const composer: React.ComponentProps<typeof DiscussionComposer> = screen.root.findByType(DiscussionComposer).props;
            for (const [agentId, name] of agents) {
                expect(composer.recipients?.targets.find(target => target.id === `session:private-${agentId}`))
                    .toMatchObject({ label: name, icon: expect.anything() });
            }
            const quotedPi = screen.findByTestId('discussion-reply-quote-committed-3')?.findAllByProps({ children: agents[0]![1] });
            expect(quotedPi?.length).toBeGreaterThan(0);
            expect(screen.findHostByTestId('session-discussion-participant-held-committed-root-private-opencode')?.props.children)
                .toContain('OpenCode');
        });
        expect(rosterReads()).toBe(1);
        await screen.pressByTestIdAsync('discussion-participants-toggle');
        await vi.waitFor(() => {
            const panel = screen.findByTestId('discussion-participants-panel');
            expect(panel?.findAll(node => typeof node.props.children === 'string' && node.props.children.split(' · ').includes('Pi')).length).toBeGreaterThan(0);
            expect(panel?.findAll(node => typeof node.props.children === 'string' && node.props.children.split(' · ').includes('OpenCode')).length).toBeGreaterThan(0);
        });
        expect(rosterReads()).toBe(1);
    } finally {
        await screen.unmount();
    }
});

it('offers an Agent invited by its model as the default responder', async () => {
    const { serverId, fixture, client, roster, setRoster } = await prepareDiscussionHome();
    expect((await client.create({ creationLocalId: 'by-model', messageLocalId: 'root', title: 'By model',
        content: { v: 1, parts: [{ t: 'text', text: 'Root question' }] } })).kind).toBe('succeeded');
    homes.answer(serverId, 'GET /v1/discussions/committed-thread', { body: { discussion: { ...fixture.stored()!.discussion, participantSessionIds: ['started'] } } });
    homes.answer(serverId, 'GET /v1/discussions/committed-thread/settings', { body: { discussionId: 'committed-thread',
        settings: { defaultResponder: { kind: 'model', participantSlotId: 'waiting' } } } });
    homes.answer(serverId, 'GET /v2/sessions/started', { status: 404, body: { error: 'Session not found' } });
    setRoster(DiscussionParticipantsListResponseV1Schema.parse({ ...roster, participants: [['running', 'started'], ['waiting', null]].map(([id, sessionId]) => ({
        participant: { kind: 'model', participantSlotId: id }, sessionId, answerPolicy: 'when_addressed', createdAt: 1,
        launch: { executionTarget: { serverId, machineId: 'machine' }, directory: { kind: 'path', path: '/repo' }, title: `Agent ${id}`,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } },
    })) }));
    const { createDiscussionRightSidebarPanelsStore, DiscussionRightSidebarPanelsContext } = await import('./discussionRightSidebarPanels');
    const store = createDiscussionRightSidebarPanelsStore();
    const choices = () => {
        const panel = store.read()?.discussionDetails;
        return React.isValidElement<{ defaultResponder?: { choices: readonly { title: string }[] } }>(panel)
            ? panel.props.defaultResponder?.choices.map(choice => choice.title) : undefined;
    };
    const screen = await renderScreen(<AppPaneProvider><DiscussionRightSidebarPanelsContext.Provider value={store}><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active standaloneSurface />
    </DiscussionRightSidebarPanelsContext.Provider></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(choices()).toEqual(['Agent running', 'Agent waiting']));
    } finally { await screen.unmount(); }
});

it('stops saying that an agent could not be started once the next message is sent', async () => {
    const { serverId, roster, setRoster, fixture } = await prepareLongDiscussion();
    const { DiscussionModelParticipantV1Schema } = await import('@happier-dev/protocol/discussions/participants');
    const { buildDiscussionModelSlotMentionPayload } = await import('./discussionComposerDocument');
    setRoster({ ...roster, participants: [DiscussionModelParticipantV1Schema.parse({
        participant: { kind: 'model', participantSlotId: 'reviewer-slot' }, sessionId: null,
        launch: { executionTarget: { serverId, machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agents', localId: 'reviewer' } } },
        answerPolicy: 'when_addressed', createdAt: 1,
    })] });
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { dispatchThenFail: true });
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    const composer = (): React.ComponentProps<typeof DiscussionComposer> => screen.root.findByType(DiscussionComposer).props;
    try {
        await vi.waitFor(() => expect(composer().disabled).toBe(false));
        await act(async () => { await composer().prepareParticipantMentions!({ text: '@Reviewer hello', mentions: [{
            ...buildDiscussionModelSlotMentionPayload('reviewer-slot', 'Reviewer'), tokenText: '@Reviewer', start: 0, end: 9 }] }, () => true); });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-notice')).not.toBeNull());
        const before = fixture.messages.length;
        await act(async () => composer().onSend({ v: 1, parts: [{ t: 'text', text: 'Go on' }] }));
        await vi.waitFor(() => expect(fixture.messages.length).toBe(before + 1));
        expect(screen.findByTestId('session-discussion-notice')).toBeNull();
    } finally { await screen.unmount(); }
});

it.each(['a colleague', 'its inviter'] as const)('says to %s that the Crew member asked is not running and who can start it', async reader => {
    const { t } = await import('@/text');
    const { serverId, fixture, client, roster, setRoster } = await prepareDiscussionHome();
    const route = '/v1/discussions/committed-thread';
    expect((await client.create({ creationLocalId: 'stopped', messageLocalId: 'root', title: 'Launch',
        content: { v: 1, parts: [{ t: 'text', text: 'Write one line' }] } })).kind).toBe('succeeded');
    fixture.messages[0]!.participantDeliveryV1 = [{ participantSessionId: 'member-session', disposition: 'held', code: 'session_input_target_unavailable' }];
    const discussion = fixture.stored()!.discussion;
    homes.answer(serverId, `GET ${route}`, { body: { discussion: { ...discussion, participantSessionIds: ['member-session'] } } });
    const inviter = reader === 'its inviter';
    const display = { name: 'Copywriter', agentIdentity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } };
    setRoster(DiscussionParticipantsListResponseV1Schema.parse({ ...roster, accountActors: [...(roster.accountActors ?? []), {
        v: 1, accountId: 'colleague', accessibility: 'current',
        profile: { name: 'Inviter Ines', firstName: null, lastName: null, username: 'ines', avatarUrl: null },
    }], participants: [{
        participant: { kind: 'model', participantSlotId: 'copy' }, sessionId: 'member-session', answerPolicy: 'when_addressed', createdAt: 1,
        crewInvitation: true, invitedByAccountId: inviter ? 'alice' : 'colleague',
        ...(inviter ? { launch: { kind: 'crew_member', crewId: 'crew', crewRowId: 'copy', display } } : { display }),
    }] }));
    homes.answer(serverId, 'GET /v2/sessions/member-session', { status: 404, body: { error: 'Session not found' } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active standaloneSurface /></AppPaneProvider>);
    try {
        const id = fixture.messages[0]!.id;
        const stopped = t('session.collaboration.discussion.controls.crewNotRunning', { name: 'Copywriter' });
        await vi.waitFor(() => {
            const said = screen.findHostByTestId(`session-discussion-participant-held-${id}-member-session`)?.props.children;
            if (inviter) expect(said).toBe(stopped);
            else {
                expect(said).toContain(stopped);
                expect(said).toContain(t('session.collaboration.discussion.controls.crewInviterCanStart', { inviter: 'Inviter Ines' }));
            }
            expect(screen.findAllByTestId(`session-discussion-delivery-retry-${id}`).length > 0).toBe(inviter);
        });
    } finally { await screen.unmount(); }
});

it('gives two Agents of the same kind and model the same distinct names in the thread, To and the Agents panel', async () => {
    const { serverId, fixture, client, roster, setRoster } = await prepareDiscussionHome();
    const route = '/v1/discussions/committed-thread';
    const text = (value: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text: value }] });
    expect((await client.create({ creationLocalId: 'twins', messageLocalId: 'root', title: 'Twins', content: text('Which one?') })).kind).toBe('succeeded');
    // The Home lists places by id; the Agent that joined first keeps the plain name.
    const twins = [['later', 2, 'shared-model 2'], ['sooner', 1, 'shared-model']] as const;
    for (const [id] of twins) {
        expect((await client.post({ discussionId: 'committed-thread', localId: id, content: text(id) })).kind).toBe('succeeded');
        fixture.messages.at(-1)!.producerV1 = DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: `twin-${id}` });
        homes.answer(serverId, `GET /v2/sessions/twin-${id}`, { status: 404, body: { error: 'Session not found' } });
    }
    homes.answer(serverId, `GET ${route}`, { body: { discussion: {
        ...fixture.stored()!.discussion, participantSessionIds: twins.map(([id]) => `twin-${id}`),
    } } });
    setRoster(DiscussionParticipantsListResponseV1Schema.parse({ ...roster, participants: twins.map(([id, createdAt]) => ({
        participant: { kind: 'model', participantSlotId: `slot-${id}` },
        display: { agentIdentity: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, modelId: 'shared-model' },
        sessionId: `twin-${id}`, answerPolicy: 'when_addressed', createdAt,
    })) }));
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null} authenticatedDisplay>
        <AppPaneProvider><DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }}
            active standaloneSurface /></AppPaneProvider>
    </InjectedAuthProvider>);
    try {
        await vi.waitFor(() => twins.forEach(([id, , name], index) => {
            expect(screen.findHostByTestId(`session-discussion-message-actor-committed-${index + 2}`)?.props.children).toBe(name);
            expect(screen.root.findByType(DiscussionComposer).props.recipients?.targets
                .find((target: { id: string }) => target.id === `session:twin-${id}`)).toMatchObject({ label: name });
        }));
        await screen.pressByTestIdAsync('discussion-participants-toggle');
        await vi.waitFor(() => {
            const panel = screen.findByTestId('discussion-participants-panel');
            for (const [, , name] of twins) expect(panel?.findAllByProps({ children: name }).length).toBeGreaterThan(0);
        });
    } finally {
        await screen.unmount();
    }
});

it('settles the roster after reopening a Discussion with its Agents panel through a membership change', async () => {
    const { serverId, scope, fixture, client, roster } = await prepareDiscussionHome();
    const discussionId = 'committed-thread';
    const route = `/v1/discussions/${discussionId}`;
    const sessionId = 'private-reviewer';
    const content = (text: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text }] });
    expect((await client.create({ creationLocalId: 'roster-reopen', messageLocalId: 'root', title: 'Review',
        content: content('Initial question') })).kind).toBe('succeeded');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const paneRef: { current?: ReturnType<typeof useAppPaneScope> } = {};
    function PaneControls() { paneRef.current = useAppPaneScope(`discussion:${discussionId}`); return null; }
    const frame = (surface: 'inbox' | 'discussion', active = true) => <InjectedAuthProvider credentials={null} authenticatedDisplay>
        <AppPaneProvider><PaneControls />{surface === 'inbox' ? null : <DiscussionPaneHost discussionId={discussionId} scope={scope}
            main={<DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }}
                active={active} standaloneSurface />} />}</AppPaneProvider>
    </InjectedAuthProvider>;
    const screen = await renderScreen(frame('discussion'));
    const held = createDeferred<void>();
    try {
        await vi.waitFor(() => expect(screen.root.findByType(DiscussionComposer).props.disabled).toBe(false));
        await act(async () => screen.root.findByType(DiscussionComposer).props.onSend(content('Please review this')));
        await vi.waitFor(() => expect(fixture.messages).toHaveLength(2));
        await screen.update(frame('inbox'));
        await act(async () => paneRef.current!.openRight({ tabId: 'discussionAgents' }));

        expect((await client.post({ discussionId, localId: 'review-answer', content: content('Here is my review') })).kind).toBe('succeeded');
        const agentReply = fixture.messages.at(-1)!;
        agentReply.producerV1 = DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId });
        homes.answer(serverId, `GET ${route}`, { body: { discussion: {
            ...fixture.stored()!.discussion, messageSeq: agentReply.seq, participantSessionIds: [sessionId],
        } } });
        homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { status: 404, body: { error: 'Session not found' } });
        const updatedRoster = DiscussionParticipantsListResponseV1Schema.parse({ ...roster, participants: [{
            participant: { kind: 'model', participantSlotId: 'reviewer' },
            display: { agentIdentity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
            sessionId, answerPolicy: 'when_addressed', createdAt: 1,
        }] });
        let reads = 0;
        homes.answer(serverId, `GET ${route}/participants`, { select: () => ++reads <= 2
            ? { body: roster, respondAfter: held.promise } : { body: updatedRoster } });

        await screen.update(frame('discussion'));
        const byline = () => screen.findHostByTestId(`session-discussion-message-actor-${agentReply.id}`)?.props.children;
        await vi.waitFor(() => {
            expect(reads).toBe(1);
            expect(byline()).toBe('Session participant');
            expect(screen.findHostByTestId('discussion-agents-tab')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Checking who’s here…');
        });
        await act(async () => publishMountedDiscussionChanges({ serverId, accountId: 'alice', changes: [
            { cursor: 9, kind: 'discussion', entityId: discussionId, changedAt: 9, hint: null },
        ] }));
        await vi.waitFor(() => expect(reads).toBe(2));

        await screen.update(frame('discussion', false));
        // The panel remains open, while its Discussion stops reading.
        expect(screen.findHostByTestId('discussion-agents-tab')).not.toBeNull();
        await act(async () => { held.resolve(); await held.promise; });
        await flushHookEffects();
        expect(reads).toBe(2);

        await screen.update(frame('discussion'));
        await vi.waitFor(() => {
            expect(byline()).toBe('OpenCode');
            const panel = screen.findByTestId('discussion-agents-tab');
            expect(panel?.findAll(node => typeof node.props.children === 'string'
                && node.props.children.split(' · ').includes('OpenCode')).length).toBeGreaterThan(0);
        });
        expect(reads).toBe(3);
    } finally {
        held.resolve();
        await screen.unmount();
    }
});

it.each(['header menu', 'Details switch'] as const)('reports a refused check-in save and keeps the previous value from the %s', async surface => {
    const { serverId, client } = await prepareDiscussionHome();
    const discussionId = 'committed-thread';
    const created = await client.create({ creationLocalId: 'check-in-thread', messageLocalId: 'check-in-root', title: 'Human discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Root question' }] } });
    expect(created.kind).toBe('succeeded');
    let settings = DiscussionSettingsResponseV1Schema.parse({ discussionId, settings: {} });
    const route = `/v1/discussions/${discussionId}/settings`;
    const refusalResponse = createDeferred<void>();
    let refuse = false;
    homes.answer(serverId, `GET ${route}`, { select: () => ({ body: settings }) });
    homes.answer(serverId, `PUT ${route}`, { select: input => {
        const request = DiscussionSettingsSetRequestV1Schema.parse(input);
        if (refuse) return { status: 403, body: DiscussionErrorResponseV1Schema.parse({ error: 'discussion_manage_denied' }),
            respondAfter: refusalResponse.promise };
        settings = DiscussionSettingsResponseV1Schema.parse({ discussionId, settings: request.settings });
        return { body: settings };
    } });
    const alerts = vi.mocked(Modal.alert);
    alerts.mockClear();
    const { t } = await import('@/text');
    const isMenu = surface === 'header menu';
    const controlId = isMenu ? 'session-discussion-dont-pause' : 'session-discussion-dont-pause-row';
    const thread = <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />;
    const screen = await renderScreen(<AppPaneProvider>{isMenu ? thread : (
        <DiscussionPhoneSurfaceHost surface="details" onBackToThread={() => {}} main={thread} />
    )}</AppPaneProvider>);
    const expectChecked = async (value: boolean) => {
        await vi.waitFor(() => expect(screen.findHostByTestId(controlId)?.props.accessibilityState?.checked).toBe(value));
    };
    const writes = () => homes.requestsFor(route).filter(request => request.method === 'PUT').map(request => request.input);
    try {
        if (isMenu) {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Root question'));
            await screen.pressByTestIdAsync('session-discussion-actions-menu');
        }
        await expectChecked(false);
        await screen.pressByTestIdAsync(controlId);
        await vi.waitFor(() => expect(writes()).toEqual([{ settings: { coordination: { autonomousCheckIn: { afterTurns: null } } } }]));
        if (isMenu) await screen.pressByTestIdAsync('session-discussion-actions-menu');
        await expectChecked(true);
        expect(alerts).not.toHaveBeenCalled();

        refuse = true;
        await act(async () => { screen.pressByTestId(controlId); });
        await vi.waitFor(() => expect(writes()).toHaveLength(2));
        if (isMenu) expect(screen.findByTestId(controlId)).toBeNull();
        expect(alerts).not.toHaveBeenCalled();
        await act(async () => refusalResponse.resolve());
        await vi.waitFor(() => expect(alerts).toHaveBeenCalledWith(
            t('common.error'), t('errors.permissionDenied'), expect.any(Array),
        ));
        const technicalDetails = alerts.mock.calls[0]?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
        expect(technicalDetails?.onPress).toBeDefined();
        await act(async () => technicalDetails?.onPress?.());
        expect(alerts).toHaveBeenLastCalledWith(t('approvals.technicalDetails'), expect.stringContaining('discussion_manage_denied'));
        expect(alerts.mock.lastCall?.[1]).toContain('403');
        expect(alerts.mock.lastCall?.[1]).toMatch(/Request ID: [a-f0-9-]{36}/i);
        if (isMenu) await screen.pressByTestIdAsync('session-discussion-actions-menu');
        await expectChecked(true);
        expect(writes().at(-1)).toEqual({ settings: {} });
    } finally {
        refusalResponse.resolve();
        await screen.unmount();
    }
});

it('keeps the focused composer mounted when the first draft message becomes a thread', async () => {
    const { serverId, serverUrl } = await prepareDiscussionHome();
    const pendingCreate = createDeferred<void>();
    const answer = homes.findByServerUrl(serverUrl)!.answers.get('POST /v1/discussions')!;
    homes.answer(serverId, 'POST /v1/discussions', { select: async (input, request) => ({
        ...await answer.select!(input, request), respondAfter: pendingCreate.promise,
    }) });
    const { readComposerPresentationSnapshot } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
    const scope = { serverId, accountId: 'alice' };
    const pane: { current: ReturnType<typeof useAppPaneContext> | null } = { current: null };
    function ActivePane() { pane.current = useAppPaneContext(); return null; }
    function DraftConversation() {
        const [target, setTarget] = React.useState<React.ComponentProps<typeof DiscussionDetailsView>['target']>({
            kind: 'new', address: { serverId }, draftId: '00000000-0000-4000-8000-000000001111',
        });
        return <DiscussionPaneHost scope={scope} {...(target.kind === 'discussion'
            ? { discussionId: target.discussionId } : { draftId: target.draftId })}
            main={<DiscussionDetailsView target={target} active standaloneSurface onCreated={discussion => setTarget({
                kind: 'discussion', address: { serverId }, discussionId: discussion.id,
            })} />} />;
    }
    const screen = await renderScreen(<AppPaneProvider><ActivePane /><DraftConversation /></AppPaneProvider>);
    await act(async () => { pane.current!.dispatch({ type: 'openRight', scopeId: pane.current!.state.activeScopeId!, tabId: 'discussionParticipants' }); });
    await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
    await vi.waitFor(() => expect(screen.root.findByType(AgentInput).props.disabled).toBe(false));
    const composer = screen.root.findByType(AgentInput);
    await act(async () => {
        screen.changeTextByTestId('session-discussion-title', 'First message continuity');
        composer.props.onChangeText!('The first message stays here');
        composer.props.onComposerFocusChange!(true);
    });
    await act(async () => { await screen.root.findByType(AgentInput).props.onSend!(); });
    await vi.waitFor(() => expect(screen.findByTestId('session-discussion-new-empty')).toBeNull());
    try {
        expect(screen.root.findByType(AgentInput) === composer, 'the optimistic opener must retain the editor instance').toBe(true);
        expect(composer.props.disabled, 'sending must keep the focused editor editable').toBe(false);
        await act(async () => { composer.props.onChangeText!('The next question'); });
    } finally {
        pendingCreate.resolve();
    }
    await vi.waitFor(() => expect(screen.findByTestId('session-discussion-details'), screen.getTextContent()).not.toBeNull());
    expect(screen.getTextContent()).toContain('The first message stays here');
    expect(screen.root.findAllByType(AgentInput)).toHaveLength(1);
    expect(screen.root.findByType(AgentInput) === composer, 'the first Send must retain the editor instance').toBe(true);
    expect(pane.current!.state.scopes[pane.current!.state.activeScopeId!]?.right, 'a pane opened beside the draft stays open')
        .toMatchObject({ isOpen: true, activeTabId: 'discussionParticipants' });
    expect(composer.props.value, 'confirmation must preserve edits made while the first Send was pending').toBe('The next question');
    expect(readComposerPresentationSnapshot({ kind: 'discussion', discussionId: 'committed-thread' },
        { serverId, accountId: 'alice' })?.state.focused).toBe(true);
    await screen.unmount();
});

it('opens another Discussion without the pane tabs of the one before and gives them back on return', async () => {
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
    const pane: { current: ReturnType<typeof useAppPaneContext> | null } = { current: null };
    function ActivePane() { pane.current = useAppPaneContext(); return null; }
    const show = (discussionId: string) => <AppPaneProvider><ActivePane /><DiscussionPaneHost discussionId={discussionId} main={null} /></AppPaneProvider>;
    const activeTabs = () => Object.keys(pane.current!.state.scopes[pane.current!.state.activeScopeId!]?.details.tabsByKey ?? {});
    const screen = await renderScreen(show('refund-window'));
    await act(async () => { pane.current!.dispatch({ type: 'openDetailsTab', scopeId: pane.current!.state.activeScopeId!, tab: { key: 'debate', kind: 'unknown-run', title: 'Debate', resource: {} }, openAs: 'pinned' }); });
    expect(activeTabs()).toEqual(['debate']);
    await screen.update(show('document-comments'));
    expect(activeTabs()).toEqual([]);
    await screen.update(show('refund-window'));
    expect(activeTabs()).toEqual(['debate']);
    await screen.unmount();
});

it('names a busy Discussion read and retries the same conversation', async () => {
    const { serverId, fixture, repository } = await prepareLongDiscussion();
    let busy = true;
    homes.answer(serverId, 'GET /v1/discussions/committed-thread/messages', { select: () => busy
        ? { status: 503, body: { error: 'database_transaction_timeout' } }
        : { body: { messages: fixture.messages, hasMoreOlder: false, messageSeq: fixture.messages.length } } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Server busy'));
    expect(screen.findByTestId('session-discussion-thread-state')).not.toBeNull();
    busy = false;
    await screen.pressByTestIdAsync('session-discussion-thread-state-action');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Root'));
    expect(screen.findByTestId('session-discussion-thread-state')).toBeNull();
    busy = true;
    await act(async () => { await repository.refreshDiscussion('committed-thread'); });
    await vi.waitFor(() => expect(screen.findByTestId('session-discussion-freshness')).not.toBeNull());
    expect(screen.getTextContent()).toContain('Server busy');
    expect(screen.getTextContent()).toContain('Root');
    busy = false;
    await screen.pressByTestIdAsync('session-discussion-freshness-action');
    await vi.waitFor(() => expect(screen.findByTestId('session-discussion-freshness')).toBeNull());
    await screen.unmount();
});

it('retains a busy post cause through the real Action and retries the same message', async () => {
    const { DiscussionPostRequestV1Schema } = await import('@happier-dev/protocol/discussions/api');
    const { serverId, fixture, repository } = await prepareLongDiscussion();
    fixture.messages.splice(1);
    let busy = true;
    const bodies: unknown[] = [];
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/messages', { select: input => {
        bodies.push(input);
        if (busy) return { status: 503, body: { error: 'database_transaction_timeout' } };
        const request = DiscussionPostRequestV1Schema.parse(input);
        const message = { ...fixture.messages[0]!, id: 'retried-message', localId: request.localId, seq: 2, content: request.content };
        return { body: { message, messageSeq: 2 } };
    } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.root.findAllByType(DiscussionComposer)).toHaveLength(1));
    await act(async () => screen.root.findByType(DiscussionComposer).props.onSend({ v: 1, parts: [{ t: 'text', text: 'Keep this question' }] }));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Server busy'));
    expect(Object.values(repository.getSnapshot().mutations)).toEqual([expect.objectContaining({
        failureCause: expect.objectContaining({ errorCode: 'database_transaction_timeout' }),
    })]);
    busy = false;
    await screen.pressByTestIdAsync('session-discussion-mutation-retry');
    await vi.waitFor(() => expect(Object.values(repository.getSnapshot().mutations).every(mutation => mutation.status === 'observed_success')).toBe(true));
    expect(bodies.at(-1)).toEqual(bodies[0]);
    await screen.unmount();
});

it('requires a title for a standalone Discussion with only a file', async () => {
    const { serverId } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'new', address: { serverId } }} active standaloneSurface /></AppPaneProvider>);
    const composer = () => screen.root.findByType(AgentInput).props;
    try {
        await vi.waitFor(() => expect(composer().onAttachmentsAdded).toBeTypeOf('function'));
        await act(async () => { composer().onAttachmentsAdded!([], { sources: [
            { kind: 'memory', name: 'notes.txt', bytes: new TextEncoder().encode('notes') },
        ] }); });
        expect(composer().attachmentRowItems).toEqual([expect.objectContaining({ label: 'notes.txt' })]);
        await act(async () => composer().onSend!());
        expect(screen.findByTestId('session-discussion-title-required')).not.toBeNull();
        expect(homes.requestsFor('/v1/discussions/upload')).toHaveLength(0);
        expect(homes.requestsFor('/v1/discussions').filter(request => request.method === 'POST')).toHaveLength(0);
    } finally {
        await screen.unmount();
    }
});

it('settles only the uploaded files when an unconfirmed Discussion send is retried after reopening', async () => {
    const { readBinaryUploadFrameV1, decodeDiscussionUploadMetadataV1 } = await import('@happier-dev/transfers');
    const { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } = await import('@happier-dev/protocol/server/http/requestBodyBoundsV1');
    const { serverId, scope, fixture, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const discussionId = 'committed-thread';
    expect((await client.create({ creationLocalId: 'attachment-retry', messageLocalId: 'root', title: 'Review',
        content: { v: 1, parts: [{ t: 'text', text: 'Root' }] } })).kind).toBe('succeeded');
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime: binding.getCurrent().get(serverId)! });
    const attempts: unknown[] = [];
    homes.answer(serverId, 'POST /v1/discussions/upload', { select: async (_input, { init }) => {
        const bytes = new Uint8Array(await new Response(init?.body).arrayBuffer());
        const metadata = await readBinaryUploadFrameV1((async function* () { yield bytes; })(), {
            metadataMaxBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
            decodeMetadata: decodeDiscussionUploadMetadataV1,
            onMetadata: async value => value.attachments,
            onSegment: async (_index, chunks) => { for await (const _chunk of chunks) { /* consume the wire segment */ } },
        });
        if (metadata.operation !== 'post') throw new Error('Expected an existing Discussion post');
        const request = metadata.input;
        attempts.push(request);
        if (attempts.length === 1) return { dispatchThenFail: true };
        const message = { ...fixture.messages[0]!, id: 'uploaded-message', localId: request.localId,
            seq: fixture.messages.length + 1, content: request.content };
        fixture.messages.push(message);
        return { body: { message, messageSeq: message.seq } };
    } });
    const view = <AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId }} active /></AppPaneProvider>;
    const first = await renderScreen(view);
    const addFile = async (screen: typeof first, name: string) => {
        const composer = screen.root.findByType(AgentInput);
        await act(async () => { composer.props.onAttachmentsAdded!([], { sources: [{ kind: 'memory', name, bytes: new TextEncoder().encode(name) }] }); });
    };
    const attachments = (screen: typeof first) => screen.root.findByType(AgentInput).props.attachmentRowItems;
    await vi.waitFor(() => expect(first.root.findByType(AgentInput).props.onAttachmentsAdded).toBeTypeOf('function'));
    await addFile(first, 'submitted.txt');
    await act(async () => first.root.findByType(AgentInput).props.onSend!());
    expect(attachments(first)).toEqual([expect.objectContaining({ label: 'submitted.txt' })]);
    await vi.waitFor(() => expect(attempts).toHaveLength(1));
    const mutation = () => Object.values(repository.getSnapshot().mutations)[0];
    await vi.waitFor(() => expect(mutation()).toMatchObject({ status: 'outcome_unknown' }));
    await first.unmount();
    const { useDiscussionAttachmentDrafts } = await import('./useDiscussionAttachmentDrafts');
    const tray = await renderHook(() => useDiscussionAttachmentDrafts({
        scope, address: { kind: 'discussion', discussionId }, enabled: true, maxFileBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
    }));
    await act(async () => {
        await tray.getCurrent().addWebFiles([], { sources: [{ kind: 'memory', name: 'next-draft.txt', bytes: new TextEncoder().encode('next draft') }] });
    });
    const reopened = await renderScreen(view);
    try {
        await vi.waitFor(() => expect(attachments(reopened)).toHaveLength(2));
        const localId = mutation()!.localId;
        await act(async () => { await repository.retry(localId); });
        expect(repository.readOwnPost(discussionId, localId)?.id).toBe('uploaded-message');
        expect(mutation()).toBeUndefined();
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
        expect(attachments(reopened)).toEqual([expect.objectContaining({ label: 'next-draft.txt' })]);
    } finally {
        await reopened.unmount();
    }
});

it.each(['linked message', 'summary round', 'open details', 'open phone details'] as const)('loads Workflow Runs only on demand and one Session Run list (%s)', async demand => {
    const sessionId = 'run-source-session';
    const attachedRunRead = vi.fn();
    const { socketRpcCodec } = await import('@happier-dev/sync-client');
    const { serverId, client, fixture } = await prepareDiscussionHome(socket => {
        configureConnectedServerSocketBoundary(socket);
        socket.emitWithAck = vi.fn(async (event: string, payload: unknown) => {
            if (event === SOCKET_RPC_EVENTS.CALL && payload && typeof payload === 'object'
                && 'method' in payload && payload.method === `${sessionId}:execution.run.list` && 'params' in payload) {
                attachedRunRead();
                const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
                return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { runs: [] }, request.callId) };
            }
            return { ok: false, errorCode: 'target_unavailable', error: 'Session host is unavailable' };
        });
    });
    const created = await client.create({ creationLocalId: 'run-demand', messageLocalId: 'run-demand-root', title: 'Run demand',
        content: { v: 1, parts: [{ t: 'text', text: 'A human question' }] } });
    expect(created.kind).toBe('succeeded');
    const root = fixture.messages[0]!;
    fixture.stored()!.discussion.anchor = { kind: 'session', sessionId };
    const { storage } = await import('@/sync/domains/state/storage');
    const session = createSessionFixture({ id: sessionId, serverId, active: false, metadata: {
        machineId: 'run-source-machine', path: '/repo', host: 'run-source', homeDir: '/home/alice',
    } });
    await act(async () => { storage.getState().applySessions([session]); });
    const { createPlainV2SessionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session: createPlainV2SessionRecordFixture({
        id: sessionId, active: false, metadata: session.metadata,
    }) } });
    if (demand === 'linked message') {
        fixture.messages.push({ ...root, id: 'run-reply', localId: 'run-reply', seq: 2,
            producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'workflow', runId: 'run-1',
                invocationRecordId: 'invocation-1', invocationAttempt: '0',
                execution: { kind: 'action', actionId: 'review.verdict' }, outcome: 'answer' }) });
    }
    if (demand === 'summary round') {
        fixture.stored()!.discussion.roundOutcomeV1 = { runId: 'run-1', pattern: 'fresh_opinions',
            answerCount: 0, synthesized: false, settled: false };
    }
    const workflowRows = await createWorkflowRunListStorageFixture({
        definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'answer',
            document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } }] }),
        runs: [createWorkflowRunSummaryFixture({ id: 'run-1', ownerAccountId: 'alice',
            origin: { kind: 'direct', discussion: { discussion: { serverId, discussionId: 'committed-thread' },
                messageId: root.id, throughSeq: 1 } } })],
    });
    const workflowPath = '/v3/automations/runs/workflow-storage';
    const executionPath = '/v1/actions/execution.run.list';
    const settingsPath = '/v1/discussions/committed-thread/settings';
    homes.answer(serverId, `GET ${settingsPath}`, { body: { discussionId: 'committed-thread', settings: {} } });
    homes.answer(serverId, `POST ${workflowPath}`, { select: input => {
        if (input && typeof input === 'object' && 'operation' in input && input.operation === 'invocations.list') {
            return { body: { invocations: [], parentRevision: 1, keyCensus: workflowRows.keyCensusByRunId['run-1'],
                progressEnvelopesByInvocationId: {} } };
        }
        return { body: workflowRows };
    } });
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const paneRef: { current?: ReturnType<typeof useAppPaneScope> } = {};
    function PaneControls() { paneRef.current = useAppPaneScope('discussion:committed-thread'); return null; }
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    let openPhoneDetails: () => void;
    function MountedDiscussion() {
        const [surface, setSurface] = React.useState<'chat' | 'details'>('chat');
        openPhoneDetails = () => setSurface('details');
        return <DiscussionPaneHost discussionId="committed-thread" scope={{ serverId, accountId: 'alice' }}
            phoneSurface={demand === 'open phone details' ? surface : null} main={<DiscussionDetailsView
                target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active standaloneSurface />} />;
    }
    const screen = await renderScreen(<AppPaneProvider><PaneControls /><MountedDiscussion /></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('A human question'));
        await flushHookEffects();
        if (demand === 'open details' || demand === 'open phone details') {
            expect([homes.requestsFor(workflowPath).length, homes.requestsFor(executionPath).length]).toEqual([0, 0]);
            expect(homes.requestsFor(settingsPath)).toHaveLength(0);
            // The Session's own Run list is the only record of a conversation started from a message.
            await vi.waitFor(() => expect(attachedRunRead).toHaveBeenCalledTimes(1));
            expect(homes.requestsFor(workflowPath)).toHaveLength(0);
            await act(async () => {
                if (demand === 'open phone details') openPhoneDetails();
                else paneRef.current!.openRight({ tabId: 'discussionDetails' });
            });
            await vi.waitFor(() => expect(homes.requestsFor(settingsPath)).toHaveLength(1));
        }
        await vi.waitFor(() => expect(homes.requestsFor(workflowPath)
            .filter(request => (request.input as { operation?: string } | undefined)?.operation === 'list')).toHaveLength(1));
        await vi.waitFor(() => expect(attachedRunRead).toHaveBeenCalledTimes(1));
        expect(homes.requestsFor(executionPath)).toHaveLength(0);
        const visibleSurface = demand === 'open phone details' ? 'discussion-phone-surface-details' : 'discussion-workflow-run:run-1';
        await vi.waitFor(() => expect(screen.findByTestId(visibleSurface)).not.toBeNull());
    } finally { await screen.unmount(); }
});

it.each(['standalone', 'embedded', 'phone'] as const)('opens a finished conversation from its message in the visible %s Discussion details', async surface => {
    const { socketRpcCodec } = await import('@happier-dev/sync-client');
    const { ExecutionRunPublicStateSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
    const { createPlainV2SessionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { DetailsSurfaceHost } = await import('@/components/appShell/panes/details/surfaces/DetailsSurfaceHost');
    const { SessionDetailsPanel } = await import('@/components/sessions/panes/SessionDetailsPanel');
    const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
    const { createSessionDiscussionDetailsTab } = await import('@/components/sessions/panes/details/sessionDetailsTabBuilders');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { storage } = await import('@/sync/domains/state/storage');
    const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');
    const { Dimensions } = await import('react-native');
    let command: ReturnType<typeof useKeyboardCommand>;
    let detailsOpen: boolean | undefined;
    function PhoneControls() {
        command = useKeyboardCommand();
        detailsOpen = useAppPaneScope('discussion:committed-thread').scopeState?.details.isOpen;
        return null;
    }
    const sessionId = `linked-run-source-${surface}`;
    const discussionId = 'committed-thread';
    const runId = 'linked-run';
    const answer = 'The linked Run checked the final receipt.';
    let run: ReturnType<typeof ExecutionRunPublicStateSchema.parse>;
    const { serverId, scope, client, fixture } = await prepareDiscussionHome(socket => {
        configureConnectedServerSocketBoundary(socket);
        socket.emitWithAck = vi.fn(async (event: string, payload: unknown) => {
            if (event === SOCKET_RPC_EVENTS.CALL && payload && typeof payload === 'object'
                && 'method' in payload && 'params' in payload && (payload.method === `${sessionId}:execution.run.list`
                    || payload.method === `${sessionId}:execution.run.get`)) {
                const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
                const reply = payload.method === `${sessionId}:execution.run.get` ? { run, latestToolResult: answer } : { runs: [run] };
                return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, reply, request.callId) };
            }
            return { ok: false, errorCode: 'target_unavailable', error: 'Session host is unavailable' };
        });
    });
    expect((await client.create({ creationLocalId: 'linked-run', messageLocalId: 'linked-root', title: 'Review receipt',
        content: { v: 1, parts: [{ t: 'text', text: 'Is the receipt accurate?' }] } })).kind).toBe('succeeded');
    fixture.stored()!.discussion.anchor = { kind: 'session', sessionId };
    run = ExecutionRunPublicStateSchema.parse({
        runId, callId: 'linked-call', sidechainId: 'linked-call', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming', status: 'succeeded',
        startedAtMs: 1, finishedAtMs: 2, display: { title: 'Receipt check' },
        launchOrigin: { kind: 'discussion', serverId, discussionId, messageIds: [fixture.messages[0]!.id] },
    });
    const session = createSessionFixture({ id: sessionId, serverId, active: false, metadata: {
        machineId: 'run-source-machine', path: '/repo', host: 'run-source', homeDir: '/home/alice',
    } });
    await act(async () => { storage.getState().applySessions([session]); });
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session: createPlainV2SessionRecordFixture({
        id: sessionId, active: false, metadata: session.metadata,
    }) } });
    const target = { kind: 'discussion' as const, address: { serverId }, discussionId };
    const scopeId = createSessionPaneScopeId(sessionId, serverId);
    function EmbeddedDiscussion() {
        const { openDetailsTab } = useAppPaneScope(scopeId);
        React.useEffect(() => {
            openDetailsTab(createSessionDiscussionDetailsTab({ ...target, address: { serverId, sessionId } }), { intent: 'pinned' });
        }, [openDetailsTab]);
        return <SessionDetailsPanel sessionId={sessionId} routeServerId={serverId} scopeId={scopeId} />;
    }
    const page = <DiscussionPaneHost discussionId={discussionId} scope={scope} phoneSurface={surface === 'phone' ? 'chat' : null}
        paneEnabled={surface !== 'phone'} main={<DiscussionDetailsView target={target} active standaloneSurface />} />;
    const dimensions = surface === 'phone'
        ? vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 }) : null;
    if (surface === 'phone') vi.stubGlobal('window', new EventTarget());
    const screen = await renderScreen(<AppPaneProvider>{surface === 'embedded' ? <EmbeddedDiscussion /> : surface === 'phone'
        ? <KeyboardShortcutProvider handlers={{}}><PresentedDetailNavigationProvider><PhoneControls />
            <SurfaceStateSizeProvider size="phone">{page}</SurfaceStateSizeProvider>
        </PresentedDetailNavigationProvider></KeyboardShortcutProvider> : page}</AppPaneProvider>);
    try {
        const activity = `session-discussion-agent-activity:${runId}`;
        await vi.waitFor(() => expect(screen.findByTestId(activity)).not.toBeNull());
        expect(screen.getTextContent()).not.toContain(answer);
        const open = async () => {
            await screen.pressByTestIdAsync(activity);
            await vi.waitFor(() => {
                const runTab = screen.findAllByType(DetailsSurfaceHost).find(node => node.props.tab.key === `execution-run:${runId}`);
                expect(runTab?.props).toMatchObject({ active: true, tab: { resource: { runId, sessionId } } });
                expect(screen.getTextContent()).toContain(answer);
            });
        };
        await open();
        if (surface === 'phone') {
            // The conversation covers the page: Back leads to the message it was started from, and so does Chat.
            // The covering page stays mounted for its exit motion, which this renderer never finishes; the pane says it closed.
            expect(detailsOpen).toBe(true);
            const returned = () => vi.waitFor(() => {
                expect(detailsOpen).toBe(false);
                expect(screen.findByTestId(activity)).not.toBeNull();
            });
            await vi.waitFor(() => expect(screen.findByTestId('discussion-details-header.title')?.props.children).toBe('Review receipt'));
            await screen.pressByTestIdAsync('discussion-details-back');
            await returned();
            await open();
            await act(async () => { expect(command('session.panel.chat.open')).toBe(true); });
            await returned();
            // The way back a covering page draws itself (a Task's "From …") opens the Discussion it covers.
            await open();
            const { createPluginSurfaceLocalHostHandlers } = await import('@/components/plugins/surfaces/pluginSurfaceLocalHostHandlers');
            const taskPage = { pluginId: 'happier.triage', contributionId: 'tasks', surfaceId: 'task', placement: 'appSurface' as const,
                platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
            await act(async () => {
                expect(await createPluginSurfaceLocalHostHandlers({ surfaceContext: taskPage }).openResource!({ version: 1, requestId: 'back',
                    surface: taskPage, method: 'openResource', payload: { kind: 'discussion', serverId, discussionId } })).toBeNull();
            });
            await returned();
        } else if (surface === 'standalone') {
            // Beside the thread the conversation closes from its own header, without opening a menu.
            await screen.pressByTestIdAsync('discussion-details-close');
            await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(answer));
            await open();
        }
    } finally {
        await screen.unmount();
        dimensions?.mockRestore();
        vi.unstubAllGlobals();
    }
});

it.each([
    ['ended, its computer away', 'ended', false],
    ['waiting for the next message, its computer away', 'waiting', false],
    ['working', 'waiting', true],
] as const)('keeps a conversation at the message it was started from: %s', async (_name, end, working) => {
    const { t } = await import('@/text');
    const { SessionSubagentRow } = await import('@/components/sessions/agents/list/SessionSubagentRow');
    const { useSessionAgentActivity } = await import('@/hooks/session/useSessionAgentActivity');
    const { socketRpcCodec } = await import('@happier-dev/sync-client');
    const { ExecutionRunPublicStateSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
    const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { storage } = await import('@/sync/domains/state/storage');
    const sessionId = `away-run-source-${end}-${working}`;
    const discussionId = 'committed-thread';
    let start: Record<string, unknown> = {};
    const { serverId, client, fixture } = await prepareDiscussionHome(socket => {
        configureConnectedServerSocketBoundary(socket);
        socket.emitWithAck = vi.fn(async (event: string, payload: unknown) => {
            if (working && event === SOCKET_RPC_EVENTS.CALL && payload && typeof payload === 'object'
                && 'method' in payload && 'params' in payload && payload.method === `${sessionId}:execution.run.list`) {
                const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
                const run = ExecutionRunPublicStateSchema.parse({ ...start, callId: 'away-call', sidechainId: 'away-call',
                    status: 'running', turnInFlight: true, startedAtMs: 1 });
                return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { runs: [run] }, request.callId) };
            }
            return { ok: false, errorCode: 'target_unavailable', error: 'Session host is unavailable' };
        });
    });
    expect((await client.create({ creationLocalId: 'away-run', messageLocalId: 'away-root', title: 'Review receipt',
        content: { v: 1, parts: [{ t: 'text', text: 'Is the receipt accurate?' }] } })).kind).toBe('succeeded');
    fixture.stored()!.discussion.anchor = { kind: 'session', sessionId };
    const session = createSessionFixture({ id: sessionId, serverId, active: false, metadata: {
        machineId: 'run-source-machine', path: '/repo', host: 'run-source', homeDir: '/home/alice',
    } });
    await act(async () => { storage.getState().applySessions([session]); });
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
    start = { runId: 'away-run', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'streaming', display: { title: 'Receipt check' },
        launchOrigin: { kind: 'discussion', serverId, discussionId, messageIds: [fixture.messages[0]!.id] } };
    // What the Session's computer had stored at the Home when it ran the conversation.
    const stored = [
        { type: 'tool-call', callId: 'away-call', id: 'away-start', name: 'SubAgentRun', input: start },
        ...(end === 'ended' ? [{ type: 'tool-result', callId: 'away-call', id: 'away-end',
            output: { runId: 'away-run', status: 'succeeded', summary: 'Checked.' } }] : []),
    ].map((data, index) => ({ id: `stored-${index + 1}`, seq: index + 1, localId: null, createdAt: index + 1, updatedAt: index + 1,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data } } } }));
    homes.answer(serverId, `/v1/sessions/${sessionId}/messages`, { select: (_input, request) => {
        const after = Number(new URL(request.url).searchParams.get('afterSeq') ?? 0);
        return { body: { messages: stored.filter(row => row.seq > after), hasMore: false } };
    } });
    // The Session's own Agent list beside the thread: its hook and its row.
    function SessionAgentList() {
        const activity = useSessionAgentActivity({ sessionId, serverId });
        return <>{activity.entries.map(entry => <SessionSubagentRow key={entry.id} sessionId={sessionId} serverId={serverId}
            row={{ entry, subagent: activity.readSubagentForEntry(entry.id)! }} onPress={() => {}} onOpenFull={null} />)}</>;
    }
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface /><SessionAgentList /></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Is the receipt accurate?'));
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-agent-activity:away-run')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Receipt check');
        for (const summary of ['session-discussion-agent-activity-summary:away-run', 'session-subagent-summary:execution_run:away-run']) {
            await vi.waitFor(() => {
                // Only work somebody confirmed gets a running clock.
                expect(screen.findByTestId(`${summary}:elapsed`) !== null).toBe(working);
                expect(screen.findByTestId(`${summary}:state:label`)?.props.children ?? null).toBe(working ? null
                    : t(end === 'ended' ? 'sessionAgentActivity.status.succeeded' : 'diagnosis.machineRuns.idle'));
            });
        }
    } finally { await screen.unmount(); }
});

it.each(['ordinary open', 'linked reply'] as const)('loads Debate facts for a cold Discussion on %s', async entry => {
    const { serverId, fixture, newMessage, workflowRows } = await prepareLongDiscussion();
    const root = fixture.messages[0]!;
    // REPLAY4-1108: native Session leaves publish Agent returns, with their exact
    // Workflow invocation under replyReturn.workflow rather than producer kind workflow.
    const rows = [
        { id: 'f4a83613-647f-43ca-bdf5-9fb61e17b3fd', round: 0, blockId: 'reply', sessionId: 'speaker', text: 'Tea offers a gentler caffeine lift.' },
        { id: 'f9872160-6c15-493a-be44-28414a9ebd41', round: 0, blockId: 'default-digest', sessionId: 'summarizer', text: 'The first round summary.' },
        { id: 'f4a83613-647f-43ca-bdf5-9fb61e17b3fe', round: 1, blockId: 'reply', sessionId: 'speaker', text: 'Coffee works with breakfast.' },
        { id: 'f9872160-6c15-493a-be44-28414a9ebd42', round: 1, blockId: 'default-digest', sessionId: 'summarizer', text: 'The second round summary.' },
    ].map((leaf, index) => {
        const invocation = createWorkflowInvocationIndexFixture({ id: leaf.id, runId: 'run-1', sequence: String(index + 1), lifecycle: 'completed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            logicalInvocationRecordId: leaf.id, invocationPath: { blockId: leaf.blockId,
                scope: [{ kind: 'iteration', blockId: 'rounds', index: leaf.round },
                    ...(leaf.blockId === 'reply' ? [{ kind: 'iteration', blockId: 'speakers', index: 0 }] : [])] },
            blockKind: 'step', attempt: '0', result: leaf.text,
            execution: { kind: 'session', sessionId: leaf.sessionId, localInputId: `input-${leaf.id}` } });
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'invocation_progress', accountId: 'alice', runId: 'run-1', recordId: leaf.id,
                sequence: invocation.sequence, parentRecordId: invocation.parentRecordId, memberOrdinal: invocation.memberOrdinal, attempt: '0' }, progress }));
        const message = { ...newMessage(index + 2), id: `answer-${leaf.blockId}-${leaf.round}`, replyTarget: { kind: 'message' as const, messageId: root.id },
            producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: leaf.sessionId, runId: 'run-1',
                replyReturn: { serverId, requestLocalId: `input-${leaf.id}`, outcome: 'answer',
                    workflow: { runId: 'run-1', invocationRecordId: leaf.id, invocationAttempt: '0' } } }),
            content: { t: 'plain' as const, v: { v: 1 as const, parts: [{ t: 'text' as const, text: leaf.text }] } } };
        return { invocation, contentEnvelope, message };
    });
    fixture.messages.splice(1, fixture.messages.length - 1, ...rows.map(row => row.message));
    const route = '/v3/automations/runs/workflow-storage';
    homes.answer(serverId, `POST ${route}`, { select: input => {
        if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected storage operation');
        if (input.operation === 'list') return { body: workflowRows };
        if (input.operation === 'invocations.list') return { body: { invocations: rows.map(row => row.invocation), parentRevision: 1,
            keyCensus: workflowRows.keyCensusByRunId['run-1'],
            progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.invocation.id, row.contentEnvelope])) } };
        throw new Error(`Unexpected storage operation:${input.operation}`);
    } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread',
            ...(entry === 'linked reply' ? { messageId: rows[0]!.message.id } : {}) }} active /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('discussion-workflow-round:run-1:0')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('discussion-workflow-round:run-1:1')).not.toBeNull());
    expect(screen.getTextContent()).toContain('The first round summary.');
    expect(screen.getTextContent()).toContain('The second round summary.');
    expect(screen.getTextContent()).not.toContain('Coffee works with breakfast.');
    if (entry === 'linked reply') {
        expect(screen.getTextContent()).toContain('Tea offers a gentler caffeine lift.');
        // The messages arrive before their rounds: the list ends on the round that holds the reply.
        const { data } = transcriptList.state!.props as { data: readonly { kind: string; rows?: readonly { message: { id: string } }[] }[] };
        const revealed = data[transcriptList.state!.refHandle.scrollToIndex.mock.lastCall![0].index];
        expect(revealed?.rows?.map(row => row.message.id)).toContain(rows[0]!.message.id);
    } else {
        expect(screen.getTextContent()).not.toContain('Tea offers a gentler caffeine lift.');
        await screen.pressByTestIdAsync('workflow-run-fold-toggle:run-1:round:0');
        expect(screen.getTextContent()).toContain('Tea offers a gentler caffeine lift.');
    }
    const reads = () => homes.requestsFor(route).map(request => request.input)
        .filter(input => input && typeof input === 'object' && 'operation' in input && input.operation === 'invocations.list');
    expect(reads()).toEqual([expect.objectContaining({ runId: 'run-1', progressEnvelopes: true })]);
    await screen.pressByTestIdAsync('workflow-run-fold-toggle:run-1:round:0');
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Tea offers a gentler caffeine lift.'));
    expect(reads()).toHaveLength(1);
});

it('resolves no pattern speakers for the retained messages outside the viewport until the panel opens', async () => {
    const { serverId, fixture, newMessage, repository } = await prepareLongDiscussion();
    const root = fixture.messages[0]!;
    fixture.messages.splice(1, fixture.messages.length - 1, ...Array.from({ length: 20 }, (_, i) => newMessage(i + 2)),
        { ...newMessage(22), replyTarget: { kind: 'message' as const, messageId: root.id },
            producerV1: { v: 1, kind: 'workflow', runId: 'run-1', invocationRecordId: 'invocation-22', invocationAttempt: '0',
                execution: { kind: 'action', actionId: 'review.verdict' }, outcome: 'answer' } });
    const projection = await import('./discussionTimelineProjection');
    const resolveSpeaker = vi.spyOn(projection, 'resolveDiscussionMessageSpeakerLabel');
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(22));
        const hiddenRows = fixture.messages.slice(10, 20);
        for (const row of hiddenRows) expect(screen.findByTestId(`session-discussion-message-actor-${row.id}`)).toBeNull();
        const patternCalls = () => resolveSpeaker.mock.calls.filter(([row]) => hiddenRows.some(hidden => hidden.createdAt === row.createdAt));
        expect(patternCalls()).toHaveLength(0);
        const menu = screen.find(node => node.props.triggerTestID === 'session-discussion-actions-menu'
            && Array.isArray(node.props.actions));
        const save = menu.props.actions.find((action: { id: string }) => action.id === 'save-as-pattern');
        expect(save).toBeDefined();
        vi.stubGlobal('window', new EventTarget());
        await act(async () => save.onSelect());
        expect(new Set(patternCalls().map(([row]) => row.createdAt))).toEqual(new Set(hiddenRows.map(row => row.createdAt)));
    } finally {
        resolveSpeaker.mockRestore();
        await screen.unmount();
    }
});

it('names every kind of message in Save as pattern on its first line', async () => {
    const { t } = await import('@/text');
    const { serverId, fixture, newMessage, repository } = await prepareLongDiscussion();
    const entry = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('counted', 'person-1') };
    const agent = { v: 1 as const, kind: 'agent' as const, sessionId: 'counting-session' };
    const text = (value: string) => ({ t: 'text' as const, text: value });
    const returned = (words: string) => ({ producerV1: agent,
        content: { t: 'plain' as const, v: { v: 1 as const, parts: [{ t: 'triage_entry' as const, entry }, text('Count the orders'), text(`\n\n${words}`)] } } });
    const before = 'Old passage';
    const kinds = [
        // A Task's result, by the headline its card leads with.
        { row: returned('The delivery price is the reason. Orders over 10 kg fell by 31%.\n\nSee the table.'), line: 'The delivery price is the reason.' },
        { row: returned('- Leeds\n- York'), line: 'Leeds York' },
        // A posted version without words.
        { row: { content: { t: 'plain' as const, v: { v: 1 as const, parts: [buildReturnedTaskEditionPart('762847e4-14cb-45c2-9e3a-06db902a417a', 'Sales report')] } } }, line: 'Sales report' },
        { row: { content: { t: 'plain' as const, v: { v: 1 as const, parts: [text('## Prices\n\nWe raised **delivery** in March.')] } } },
            line: 'Prices We raised delivery in March.' },
        { row: { content: { t: 'plain' as const, v: { kind: 'doc_edit_proposal' as const, proposal: {
            target: { ref: { kind: 'doc' as const, artifactId: 'doc', serverId }, revision: { headerVersion: 1, bodyVersion: 1 },
                range: { start: 0, end: before.length }, quote: before },
            baseRevision: { headerVersion: 1, bodyVersion: 1 }, before, after: 'New passage', reason: 'Clearer' } } } },
            line: `${t('artifacts.browser.proposal.title')} · Clearer` },
    ];
    fixture.messages.splice(1, fixture.messages.length - 1, ...kinds.map(({ row }, index) => ({ ...newMessage(index + 2), mentionedAccountIds: [], ...row })));
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(kinds.length + 1));
        const menu = screen.find(node => node.props.triggerTestID === 'session-discussion-actions-menu' && Array.isArray(node.props.actions));
        vi.stubGlobal('window', new EventTarget());
        await act(async () => menu.props.actions.find((action: { id: string }) => action.id === 'save-as-pattern').onSelect());
        const { DiscussionPatternCapturePanel } = await import('./DiscussionPatternCapturePanel');
        // The page hands the sheet its lines; the sheet draws them as they are.
        const { messages } = screen.find(node => node.type === DiscussionPatternCapturePanel).props as React.ComponentProps<typeof DiscussionPatternCapturePanel>;
        const lines = messages?.slice(1).map(message => message.text);
        expect(lines).toEqual(kinds.map(({ line }) => line));
    } finally {
        await screen.unmount();
    }
});

it('offers no Run again or Another round once the Discussion is archived, keeping Save as pattern', async () => {
    const { serverId, fixture, newMessage, repository, setArchived } = await prepareLongDiscussion();
    const root = fixture.messages[0]!;
    // One answer the Run published here, so its end row carries the Run's operations.
    fixture.messages.splice(1, fixture.messages.length - 1, { ...newMessage(2), replyTarget: { kind: 'message' as const, messageId: root.id },
        producerV1: { v: 1, kind: 'workflow', runId: 'run-1', invocationRecordId: 'invocation-2', invocationAttempt: '0',
            execution: { kind: 'action', actionId: 'review.verdict' }, outcome: 'answer' } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('discussion-workflow-run-again:run-1')).not.toBeNull());
        await act(async () => { setArchived(true); await repository.refreshSummary('committed-thread'); });
        await flushHookEffects();
        await vi.waitFor(() => expect(screen.findByTestId('discussion-workflow-run-again:run-1')).toBeNull());
        expect(screen.findByTestId('discussion-workflow-run-another-round:run-1')).toBeNull();
        expect(screen.findByTestId('discussion-workflow-run-save-pattern:run-1')).not.toBeNull();
    } finally {
        await screen.unmount();
    }
});

it.each(['pending', 'failed'] as const)('shows readable cold-thread messages when the optional Run read is %s', async phase => {
    const { serverId, workflowRows } = await prepareLongDiscussion();
    const requested = createDeferred<void>();
    const release = createDeferred<void>();
    homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: async () => {
        requested.resolve();
        if (phase === 'pending') await release.promise;
        return { status: 503, body: { error: 'unavailable' } };
    } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    try {
        await requested.promise;
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Root'));
        expect(screen.findByTestId('session-discussion-thread-state')).toBeNull();
        if (phase === 'failed') {
            await vi.waitFor(() => expect(screen.findByTestId('session-discussion-workflow-runs-state')).not.toBeNull());
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const card = screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'session-discussion-workflow-runs-state');
            expect(card?.props.kind).toBe('unavailable');
            homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { body: workflowRows });
            const retry = card?.props.action;
            if (!retry) throw new Error('Expected the workflow runs retry action');
            await act(async () => { await retry.onPress(); });
            await vi.waitFor(() => expect(screen.findByTestId('session-discussion-workflow-runs-state')).toBeNull());
            expect(screen.getTextContent()).toContain('Root');
            expect(screen.findByTestId('discussion-workflow-run:run-1')).not.toBeNull();
        }
    } finally {
        release.resolve();
        await screen.unmount();
    }
});

it.each(['inventory-page', 'catch-up', 'fallback'] as const)('mounts a cold private Post from %s before historical approval paging settles', async arrival => {
    const sockets: Socket[] = [];
    const { serverId, serverIdentityId, repository, fixture, newMessage, roster, setRoster, setParticipantSessionIds } = await prepareLongDiscussion(value => {
        sockets.push(value);
        configureConnectedServerSocketBoundary(value);
    });
    const sessionId = 'draft-participant';
    if (arrival === 'inventory-page') {
        const sessionIds = ['first-reviewer', sessionId];
        setParticipantSessionIds(sessionIds);
        setRoster(DiscussionParticipantsListResponseV1Schema.parse({ ...roster, participants: sessionIds.map((id, index) => ({
            participant: { kind: 'model', participantSlotId: `reviewer-${index}` },
            display: { agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' }, modelId: 'guestbed/fixture' },
            sessionId: id, answerPolicy: 'drafts_for_approval', createdAt: index + 1,
        })) }));
    }
    const question = { ...newMessage(301), content: { t: 'plain' as const, v: { v: 1 as const, parts: [
        { t: 'mention' as const, participant: { kind: 'session' as const, sessionId } },
        { t: 'text' as const, text: 'Answer the root question privately.' },
    ] } } };
    fixture.messages.push(question);
    const actionArgs = { discussionId: 'committed-thread', localId: 'original-return',
        content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'A private answer' }] },
        replyTarget: { kind: 'message' as const, messageId: question.id } };
    const openApproval = { v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent', actionId: 'discussion.reply',
        actionArgs, discussionDraftReview: true, summary: 'Review the answer',
        executionOriginV1: buildApprovalExecutionOriginV1({ actionId: 'discussion.reply', input: actionArgs,
            targetSessionId: null, context: { surface: 'agent', authority: 'account_automation',
                serverId: 'daemon-local-profile', serverIdentityId, runtimeAccountId: 'alice',
                actionCaller: { kind: 'host' }, defaultSessionId: sessionId, defaultSessionMachineId: 'machine',
                actionRequestId: actionArgs.localId,
                discussionReplyReturn: { serverId: serverIdentityId, requestLocalId: 'original-input', acceptedTurnId: 'turn' } } }),
    };
    // A retained legacy request needs its full page; the same attention row must not expose an inline decision.
    const { ApprovalRequestV1Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    const approval = arrival === 'fallback' ? ApprovalRequestV1Schema.parse({ ...openApproval, v: 1 }) : ApprovalRequestV2Schema.parse(openApproval);
    const artifactId = '11111111-1111-4111-8111-111111112919';
    const artifact = createPlainArtifactHttpFixture({ id: artifactId, header: buildApprovalRequestArtifactHeaderV1(approval),
        title: approval.summary, body: JSON.stringify(approval), isDecrypted: true,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'alice');
    const inventoryRequested = createDeferred<void>();
    const releaseInventory = createDeferred<void>();
    const bodyReads: string[][] = [];
    let changed = false;
    // The Inbox reads open requests. Fill that actual selected inventory so the
    // current private draft cannot wait for its trailing pages to complete.
    const oldRequest = ApprovalRequestV2Schema.parse({ ...openApproval, updatedAtMs: 2,
        executionOriginV1: { ...openApproval.executionOriginV1, sessionId: 'unrelated-history' } });
    const oldArtifact = createPlainArtifactHttpFixture({ id: '11111111-1111-4111-8111-111111112918',
        header: buildApprovalRequestArtifactHeaderV1(oldRequest), title: oldRequest.summary,
        body: JSON.stringify(oldRequest), isDecrypted: true, headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1 }, 'alice');
    const historical = Array.from({ length: 500 }, (_, index) => ({ ...oldArtifact,
        id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
        updatedAt: index + 2, seq: index + 2 }));
    const newest = { ...artifact, updatedAt: 1000, seq: 1000 };
    homes.answer(serverId, 'GET /v1/artifacts', { select: async (_body, request) => {
        const url = new URL(request.url);
        if (url.searchParams.has('cursor')) {
            inventoryRequested.resolve();
            await releaseInventory.promise;
        }
        return { body: await createArtifactListHttpResponse(url, arrival !== 'catch-up'
            ? [newest, ...historical] : historical).json() };
    } });
    homes.answer(serverId, 'POST /v1/artifacts/read', { select: async body => {
        const read = ArtifactReadBatchHttpInputV1Schema.parse(body);
        if (!('projection' in read)) bodyReads.push(read.artifactIds);
        return { body: await createArtifactReadBatchHttpResponse(body, id => id === artifactId
            ? { artifactId: id, ok: true, recipientCensus: null, artifact: newest }
            : { artifactId: id, ok: false, error: 'artifact_not_found', retryable: false, status: 404 }).json() };
    } });
    homes.answer(serverId, 'GET /v2/cursor', { select: () => ({ body: { cursor: changed ? 1 : 0, changesFloor: 0 } }) });
    homes.answer(serverId, 'GET /v2/changes', { select: (_body, request) => ({ body: { changes: changed
        && Number(new URL(request.url).searchParams.get('after') ?? 0) < 1 ? [{
        cursor: 1, kind: 'artifact', entityId: artifactId, changedAt: 1000, hint: null,
    }] : [], nextCursor: changed ? 1 : 0 } }) });
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
    const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    function Publication() {
        const commands = useCurrentUiContextComposedCommands();
        usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
        return null;
    }
    const screen = await renderMountedCurrentUiContext(<CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}><Publication /><AppPaneProvider>
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }}
            active standaloneSurface />
    </AppPaneProvider></CurrentUiContextCommandsProvider>);
    try {
        await inventoryRequested.promise;
        await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(301));
        if (arrival === 'catch-up') {
            const { storage } = await import('@/sync/domains/state/storage');
            expect(storage.getState().artifacts[artifactId]).toBeUndefined();
            changed = true;
            const receivers = sockets.filter(value => value.listeners('update').length > 0 || value.listenersAny().length > 0);
            expect(receivers.length).toBeGreaterThan(0);
            const wake = UpdateContainerSchema.parse({ id: 'approval-arrival', seq: 1,
                createdAt: 1000, body: { t: 'account-change', entityIds: [artifactId], changeKinds: ['artifact'] } });
            await act(async () => {
                for (const socket of receivers) {
                    for (const listener of socket.listenersAny()) listener('update', wake);
                    for (const listener of socket.listeners('update')) listener(wake);
                }
            });
        }
        const { storage } = await import('@/sync/domains/state/storage');
        await vi.waitFor(() => expect(storage.getState().artifacts[artifactId]?.body).toBe(JSON.stringify(approval)));
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
        const executor = createDefaultActionExecutor();
        const readCommands = async () => {
            const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
            if (!read.ok) throw new Error('Expected Discussion approval context');
            return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
        };
        const { t } = await import('@/text');
        if (arrival === 'fallback') {
            await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-waiting-approval-review')).not.toBeNull());
            const inventory = await readCommands();
            expect(inventory.map(command => command.title).sort()).toEqual([t('approvals.review'), t('workflows.start.runPatternTitle')].sort());
            const reviewCommand = inventory.find(command => command.title === t('approvals.review'))!;
            approvalRouterPush.mockClear();
            await act(async () => { expect(await executor.execute('ui.current_context.command.invoke',
                { commandId: reviewCommand.id }, { surface: 'agent' })).toMatchObject({ ok: true }); });
            const commandRoute = approvalRouterPush.mock.calls.at(-1)?.[0];
            expect(commandRoute).toMatch(/^\/inbox\/approvals\/[^?]+\?/);
            expect(commandRoute).toContain(`serverId=${encodeURIComponent(serverId)}`);
            await screen.pressByTestIdAsync('session-discussion-waiting-approval-review');
            expect(approvalRouterPush.mock.calls.at(-1)?.[0]).toBe(commandRoute);
            await screen.unmount();
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: reviewCommand.id }, { surface: 'agent' }))
                .toMatchObject({ ok: false });
            return;
        }
        await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-waiting-approval-approve')).not.toBeNull());
        expect((await readCommands()).map(command => command.title)).toEqual([t('workflows.start.runPatternTitle')]);
        expect(screen.findHostByTestId('session-discussion-waiting-approval-decline')).not.toBeNull();
        // A rich approval must scroll with the conversation. In the composer band
        // it can consume the entire host and give the real list a zero-height viewport.
        const approvalOwners: string[] = [];
        for (let node = screen.findHostByTestId('session-discussion-waiting-approval-approve')?.parent; node; node = node.parent) {
            if (typeof node.props.testID === 'string') approvalOwners.push(node.props.testID);
        }
        expect(approvalOwners).toContain('agent-content-layer');
        expect(approvalOwners).not.toContain('agent-content-input-footer');
        // The private draft reads as the answer it is, not as the Action's operands.
        expect(screen.findHostByTestId('session-discussion-waiting-approval-draft')).not.toBeNull();
        expect(screen.getTextContent()).toContain('A private answer');
        // Who is waiting leads the card once the draft's Session is known; until then the generic line stands.
        await act(async () => { storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId,
            metadata: { path: '/repo', host: 'box', machineId: 'machine', flavor: 'codex', homeDir: '/home/a',
                summary: { text: 'Release bot', updatedAt: 1 } } })]); });
        const reviewerName = arrival === 'inventory-page' ? 'guestbed/fixture 2' : 'Release bot';
        await vi.waitFor(() => {
            const card = screen.findHostByTestId('session-discussion-waiting-approval')!;
            expect(screen.getTextContent(card)).toContain(t('session.collaboration.discussion.home.draftWaitingNamed', { name: reviewerName }));
        });
        expect(storage.getState().artifactInventoryKindsLoaded).not.toContain('approval_request.v1');
        expect(bodyReads.filter(ids => ids.includes(artifactId))).toEqual([[artifactId]]);
    } finally { releaseInventory.resolve(); await screen.unmount(); }
});

it('publishes the default unavailable-request review only while its waiting card is displayed', async () => {
    const { serverId } = await prepareDiscussionHome();
    const { DiscussionWaitingApprovalCard } = await import('./DiscussionWaitingApprovalCard');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
    const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
    const { t } = await import('@/text');
    function Publication() {
        const commands = useCurrentUiContextComposedCommands();
        usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
        return null;
    }
    function Surface({ visible = true }) {
        return <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}><Publication />
            {visible ? <DiscussionWaitingApprovalCard approvalId="unavailable-approval" serverId={serverId} /> : null}
        </CurrentUiContextCommandsProvider>;
    }
    const show = vi.spyOn(Modal, 'show').mockReturnValue('waiting-review');
    const screen = await renderMountedCurrentUiContext(<Surface />);
    const executor = createDefaultActionExecutor();
    const readCommands = async () => {
        const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
        if (!read.ok) throw new Error('Expected Discussion waiting-card context');
        return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
    };
    const inventory = await readCommands();
    expect(inventory.map(command => command.title)).toEqual([t('approvals.review')]);
    await act(async () => { expect(await executor.execute('ui.current_context.command.invoke',
        { commandId: inventory[0]!.id }, { surface: 'agent' })).toMatchObject({ ok: true }); });
    expect(show.mock.calls.at(-1)?.[0].props).toMatchObject({ artifactId: 'unavailable-approval', serverId });
    const modal = show.mock.calls.at(-1)?.[0];
    await act(async () => { modal?.onRequestClose?.(); });
    await screen.pressByTestIdAsync('session-discussion-waiting-approval-review');
    expect(show.mock.calls.at(-1)?.[0].props).toMatchObject({ artifactId: 'unavailable-approval', serverId });
    await screen.update(<Surface visible={false} />);
    expect(await readCommands()).toEqual([]);
    expect(await executor.execute('ui.current_context.command.invoke', { commandId: inventory[0]!.id }, { surface: 'agent' }))
        .toMatchObject({ ok: false });
    await screen.unmount();
});

it('keeps phone-covered and unfocused messages unread while the active Discussion stays live', async () => {
    const { serverId, repository, fixture, newMessage } = await prepareLongDiscussion();
    const reads: number[] = [];
    homes.answer(serverId, 'PUT /v1/discussions/committed-thread/read', { select: body => {
        if (!body || typeof body !== 'object' || !('lastReadSeq' in body) || typeof body.lastReadSeq !== 'number') {
            throw new Error('Expected canonical private read cursor');
        }
        reads.push(body.lastReadSeq);
        return { body: DiscussionReadResponseV1Schema.parse({ discussionId: 'committed-thread', lastReadSeq: body.lastReadSeq, didChange: true }) };
    } });
    const frame = (surface: 'chat' | 'participants' | 'agents' | 'details', active = true) => <AppPaneProvider>
        <DiscussionPhoneSurfaceHost surface={surface} onBackToThread={() => {}}
            main={<DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }}
                active={active} standaloneSurface />} />
    </AppPaneProvider>;
    const screen = await renderScreen(frame('chat'));
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    const observe = async (seq: number) => {
        // Message acquisition precedes the exact Run reads and their composed
        // timeline commit. Observe the rendered viewport, not the storage edge.
        await vi.waitFor(() => expect(screen.root.findByType(TranscriptListShell).props.data.some(row =>
            row !== null && typeof row === 'object' && 'kind' in row && row.kind === 'human_message'
            && 'message' in row && row.message !== null && typeof row.message === 'object'
            && 'seq' in row.message && row.message.seq === seq)).toBe(true));
        const props = screen.root.findByType(TranscriptListShell).props;
        const index = props.data.findIndex(row => row !== null && typeof row === 'object' && 'kind' in row
            && row.kind === 'human_message' && 'message' in row && row.message !== null && typeof row.message === 'object'
            && 'seq' in row.message && row.message.seq === seq);
        const item = props.data[index];
        const onViewableItemsChanged = props.onViewableItemsChanged;
        if (item === undefined || !onViewableItemsChanged) throw new Error('Expected mounted Discussion viewport row');
        // Native viewport is the only substituted boundary. Delayed/cached list
        // observations must not turn a retained, covered thread into seen content.
        const tokens = [{ item, index, key: props.keyExtractor(item, index), isViewable: true }];
        await act(async () => onViewableItemsChanged({ viewableItems: tokens, changed: tokens }));
        await flushHookEffects();
    };
    await observe(300);
    await vi.waitFor(() => expect(reads).toEqual([300]));
    for (const [index, surface] of (['participants', 'agents', 'details'] as const).entries()) {
        await act(async () => screen.update(frame(surface)));
        const seq = 301 + index;
        fixture.messages.push(newMessage(seq));
        await act(async () => { await repository.refreshDiscussion('committed-thread'); });
        expect(repository.getSnapshot().threads['committed-thread']?.messages.at(-1)?.seq).toBe(seq);
        await observe(seq);
        expect(reads).toEqual([300]);
    }
    await act(async () => screen.update(frame('chat', false)));
    await observe(303);
    expect(reads).toEqual([300]);
    await act(async () => screen.update(frame('chat')));
    await vi.waitFor(() => expect(reads).toEqual([300, 303]));
});

it('does not borrow a Home-list source refusal or write a persisted draft when New mounts', async () => {
    const { serverId, repository } = await prepareLongDiscussion();
    const scope = { serverId, accountId: 'alice' };
    const address = { kind: 'newDiscussion' as const, draftId: '00000000-0000-5000-8000-000000000007' };
    const passage = { ref: { kind: 'doc' as const, artifactId: 'private-notes', serverId },
        revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 6 }, quote: 'source' };
    writeDiscussionSessionDraft({ scope, address, patch: { text: 'Retained question', passage } });
    const before = getSessionDraftSnapshot(scope, address)?.document;
    homes.answer(serverId, 'GET /v1/discussions', { status: 403, body: { error: 'discussion_access_forbidden' } });
    await repository.refreshList('active');
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'new', address: { serverId }, draftId: address.draftId }} active /></AppPaneProvider>);
    await flushHookEffects();
    expect(getSessionDraftSnapshot(scope, address)?.document).toEqual(before);
    expect(screen.getTextContent()).not.toContain('unavailable Document passage');
});

it('accepts a first message on the New Discussion page after saving its title goes offline', async () => {
    const { serverId, scope, fixture } = await prepareDiscussionHome(undefined, { syncDrafts: true });
    const address = { kind: 'newDiscussion' as const, draftId: '00000000-0000-5000-8000-000000000010' };
    const { SESSION_DRAFT_V2_ROUTE_MUTATE, SESSION_DRAFT_V2_ROUTE_READ } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
    homes.answer(serverId, `POST ${SESSION_DRAFT_V2_ROUTE_READ}`, { body: { status: 'absent' } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'new', address: { serverId }, draftId: address.draftId }} active standaloneSurface /></AppPaneProvider>);
    const composer = () => screen.root.findByType(AgentInput).props as React.ComponentProps<typeof AgentInput>;
    const firstMessage = 'First message written without a connection';
    try {
        await vi.waitFor(() => expect(composer().disabled).toBe(false));
        homes.answer(serverId, `POST ${SESSION_DRAFT_V2_ROUTE_MUTATE}`, { dispatchThenFail: true });
        homes.answer(serverId, 'POST /v1/discussions', { dispatchThenFail: true });

        await act(async () => {
            screen.changeTextByTestId('session-discussion-title', 'Title written offline');
            await flushSessionDraft({ scope, address });
        });
        expect(getSessionDraftSnapshot(scope, address)?.status).toBe('offline');
        expect(composer().disabled, 'the first-message editor stays usable after the draft write fails').toBe(false);
        await act(async () => composer().onChangeText!(firstMessage));
        await act(async () => { await composer().onSend!(); });

        expect(fixture.stored()).toBeNull();
        expect(screen.getTextContent()).toContain(firstMessage);
        await vi.waitFor(() => expect(getSessionDraftSnapshot(scope, address)?.localSupplement.discussionMutationAttempt)
            .toMatchObject({ kind: 'create', retryOnReconnect: true }));
    } finally {
        await screen.unmount();
    }
});

it('gives a bare New route a fresh document while preserving the abandoned singleton', async () => {
    const { serverId } = await prepareLongDiscussion();
    const scope = { serverId, accountId: 'alice' };
    writeDiscussionSessionDraft({ scope, address: { kind: 'newDiscussion' }, patch: { text: 'An older abandoned draft' } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionRouteScreen kind="new" /></AppPaneProvider>);
    await flushHookEffects();
    expect(screen.root.findByType(DiscussionDetailsView).props.target).toMatchObject({ kind: 'new',
        draftId: expect.stringMatching(/^[0-9a-f-]{36}$/i) });
    expect(screen.root.findByType(DiscussionComposer).props.value.text).toBe('');
    expect(getSessionDraftSnapshot(scope, { kind: 'newDiscussion' })?.document).toMatchObject({ composer: { text: { value: 'An older abandoned draft' } } });
});

it('tells a person with Home-managed storage why an encrypted Discussion stays closed', async () => {
    const { serverId, client, fixture } = await prepareDiscussionHome();
    expect((await client.create({ creationLocalId: 'team-e2ee', messageLocalId: 'root', title: 'Team talk',
        content: { v: 1, parts: [{ t: 'text', text: 'Question' }] } })).kind).toBe('succeeded');
    const stored = fixture.stored()!.discussion;
    const encrypted = { t: 'encrypted' as const, c: 'unavailable' };
    homes.answer(serverId, 'GET /v1/discussions/committed-thread', { body: { discussion: {
        ...stored, encryptionMode: 'e2ee', keyReadiness: false, titleContent: encrypted, ownerAccountId: 'colleague', access: 'view',
        capabilities: { ...stored.capabilities, postMessages: false, manageAccess: false },
        latestMessage: { ...stored.latestMessage, content: encrypted },
    } } });
    fixture.messages[0] = { ...fixture.messages[0]!, content: encrypted };
    const { t } = await import('@/text');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={connection!.credentials} authenticatedDisplay>
        <AppPaneProvider><DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }}
            active standaloneSurface /></AppPaneProvider>
    </InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('artifacts.browser.locked.plainBody')));
        for (const words of ['session.access.preparing', 'session.collaboration.discussion.locked', 'common.retry'] as const) {
            expect(screen.getTextContent()).not.toContain(t(words));
        }
        expect(screen.findHostByTestId('session-discussion-freshness')).toBeNull();
    } finally {
        await screen.unmount();
    }
});

it('creates a plain Discussion while an older encrypted Discussion is locked', async () => {
    const { serverId, scope, client, fixture: old } = await prepareDiscussionHome();
    expect((await client.create({ creationLocalId: 'old-readable', messageLocalId: 'old-root', title: 'Still readable',
        content: { v: 1, parts: [{ t: 'text', text: 'Previous question' }] } })).kind).toBe('succeeded');
    const prior = old.stored()!;
    const readable = { ...prior.discussion, id: 'old-readable', latestMessage: {
        ...prior.discussion.latestMessage, content: prior.firstMessage.content,
    } };
    const locked = { ...readable, id: 'old-encrypted', encryptionMode: 'e2ee', keyReadiness: false,
        titleContent: { t: 'encrypted', c: 'unavailable' }, latestMessage: {
            ...readable.latestMessage, content: { t: 'encrypted', c: 'unavailable' },
        } };
    const fixture = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, 'GET /v1/discussions', { select: (_input, request) => ({ body: {
        discussions: new URL(request.url).searchParams.get('state') === 'archived' ? [] : [locked, readable], nextCursor: null,
    } }) });
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime: binding.getCurrent().get(serverId)! });
    await repository.refreshList('active');
    expect(repository.getListSnapshot().lists.active).toMatchObject({
        status: 'ready', errorCode: null, incomplete: true,
        items: expect.arrayContaining([expect.objectContaining({ id: 'old-encrypted', title: null }),
            expect.objectContaining({ id: 'old-readable', title: 'Still readable' })]),
    });
    const address = { kind: 'newDiscussion' as const, draftId: '00000000-0000-5000-8000-000000000009' };
    writeDiscussionSessionDraft({ scope, address, patch: { title: 'New plain thread', text: 'A new question' } });
    await flushSessionDraftLocally({ scope });
    const onCreated = vi.fn();
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'new', address: { serverId }, draftId: address.draftId }} active onCreated={onCreated} /></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(screen.root.findByType(DiscussionComposer).props.disabled).toBe(false));
        await act(async () => screen.root.findByType(DiscussionComposer).props.onSend({ v: 1, parts: [{ t: 'text', text: 'A new question' }] }));
        await vi.waitFor(() => expect(onCreated.mock.calls[0]?.[0]).toMatchObject({ encryptionMode: 'plain', title: 'New plain thread' }));
        expect(fixture.stored()?.firstMessage.content.t).toBe('plain');
    } finally {
        await screen.unmount();
    }
});

it('keeps an encrypted new Discussion retryable while its listed thread still needs recipient preparation', async () => {
    const secret = new Uint8Array(32).fill(17);
    const { serverId, serverIdentityId, scope, client } = await prepareDiscussionHome(undefined, {
        e2ee: { secret, discussionId: 'unused-thread' },
    });
    const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
    const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    homes.answer(serverId, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: serverIdentityId, accountId: 'alice' }),
    });
    const { serveItemShareRecord } = await import('@/dev/testkit/harness/itemShareRecordHome');
    serveItemShareRecord(homes, serverId, 'discussion');
    let prepared = false;
    const fixture = answerDiscussionThreadForTests(homes, serverId, { mode: 'e2ee', loseCreate: false, loseFirstRejoin: false,
        encryptedRecipients: ({ discussion }) => prepared ? { body: {
            discussionId: discussion.id, ownerAccountId: 'alice', access: 'owner', encryptionMode: 'e2ee',
            dataEncryptionKey: discussion.dataEncryptionKey, callerDataEncryptionKey: discussion.dataEncryptionKey,
            recipients: [{ recipientAccountId: 'person-0', contentKey: { status: 'unavailable', reason: 'plain_account' },
                contentPublicKeyFingerprint: null, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
        } } : { status: 409, body: { error: 'discussion_access_keys_pending' } },
    });
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime: binding.getCurrent().get(serverId)! });
    const address = { kind: 'newDiscussion' as const, draftId: '00000000-0000-5000-8000-000000000027' };
    writeDiscussionSessionDraft({ scope, address, patch: { title: 'Private review', text: 'Can you review?',
        participants: [{ kind: 'account', accountId: 'person-0' }] } });
    await flushSessionDraftLocally({ scope });
    const onCreated = vi.fn();
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={connection!.credentials} authenticatedDisplay>
        <AppPaneProvider><DiscussionDetailsView
            target={{ kind: 'new', address: { serverId }, draftId: address.draftId }} active onCreated={onCreated} /></AppPaneProvider>
    </InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.root.findByType(DiscussionComposer).props.disabled).toBe(false));
        const firstRequest = homes.requests.length;
        await act(async () => screen.root.findByType(DiscussionComposer).props.onSend({ v: 1, parts: [{ t: 'text', text: 'Can you review?' }] }));
        const outcomes = () => Object.values(repository.getSnapshot().mutations).map(({ status, errorCode }) => ({ status, errorCode }));
        await vi.waitFor(() => expect(fixture.stored(), JSON.stringify({
            outcomes: outcomes(), routes: homes.requests.slice(firstRequest).map(({ method, path }) => [method, path.split('?')[0]]),
        })).not.toBeNull());
        await act(async () => { await repository.refreshList('active'); });
        expect(repository.getSnapshot().lists.active.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: fixture.stored()!.discussion.id })]));
        expect(onCreated).not.toHaveBeenCalled();
        expect(getSessionDraftSnapshot(scope, address)?.document).toMatchObject({ composer: { text: { value: 'Can you review?' } } });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-create-retry')).not.toBeNull());
        prepared = true;
        await screen.pressByTestIdAsync('session-discussion-create-retry');
        await vi.waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    } finally {
        await screen.unmount();
        await binding.unmount();
    }
});

it.each([false, true])('opens the confirmed thread once and reports a device persistence failure (%s)', async failClear => {
    const { serverId } = await prepareDiscussionHome();
    const fixture = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const scope = { serverId, accountId: 'alice' };
    const address = { kind: 'newDiscussion' as const, draftId: '00000000-0000-5000-8000-000000000008' };
    writeDiscussionSessionDraft({ scope, address, patch: { title: 'Creation review', text: 'A first question' } });
    await flushSessionDraftLocally({ scope });
    const onCreated = vi.fn();
    vi.mocked(Modal.alert).mockClear();
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'new', address: { serverId }, draftId: address.draftId }} active onCreated={onCreated} /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.root.findByType(DiscussionComposer).props.disabled).toBe(false));
    expect(getSessionDraftSnapshot(scope, address)?.document).toMatchObject({ composer: { text: { value: 'A first question' } } });
    const originalPut = IDBObjectStore.prototype.put;
    const originalDelete = IDBObjectStore.prototype.delete;
    let refused = false;
    // Fail writes of the cleared draft and deletion of that draft at the IndexedDB boundary.
    const refuseClear = (key: unknown) => {
        if (failClear && fixture.stored() && typeof key === 'string'
            && key.startsWith('session-drafts-repository-v1:') && key.includes(address.draftId)) {
            refused = true;
            throw new DOMException('Device storage is unavailable', 'UnknownError');
        }
    };
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function(this: IDBObjectStore, value, key) {
        if (typeof value === 'string' && !value.includes('discussionMutationAttempt')) refuseClear(key);
        return originalPut.call(this, value, key);
    });
    const remove = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function(this: IDBObjectStore, key) {
        refuseClear(key);
        return originalDelete.call(this, key);
    });
    try {
        await act(async () => screen.root.findByType(DiscussionComposer).props.onSend({ v: 1, parts: [{ t: 'text', text: 'A first question' }] }));
        await vi.waitFor(() => expect(fixture.stored()).not.toBeNull());
        await vi.waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
        // The confirmed thread starts with an empty composer: the sent message is never the next one's text.
        expect(screen.root.findByType(DiscussionComposer).props.draftAddress).toEqual({ kind: 'discussion', discussionId: onCreated.mock.calls[0]![0].id });
        expect(screen.root.findByType(DiscussionComposer).props.value.text).toBe('');
        if (failClear) {
            await vi.waitFor(() => expect(refused).toBe(true));
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalled());
            expect(onCreated).toHaveBeenCalledOnce();
            expect(screen.findByTestId('session-discussion-details')).not.toBeNull();
        } else {
            await vi.waitFor(() => expect(getSessionDraftSnapshot(scope, address)).toBeNull());
            await screen.unmount();
            const reopened = await renderScreen(<AppPaneProvider><DiscussionDetailsView
                target={{ kind: 'discussion', address: { serverId }, discussionId: onCreated.mock.calls[0]![0].id }} active /></AppPaneProvider>);
            await vi.waitFor(() => expect(reopened.root.findByType(DiscussionComposer).props.disabled).toBe(false));
            expect(reopened.root.findByType(DiscussionComposer).props.value.text).toBe('');
            await reopened.unmount();
        }
    } finally {
        put.mockRestore();
        remove.mockRestore();
        await flushSessionDraftLocally({ scope });
    }
});

it('reads three cold Discussion titles with one summary request and no message reads', async () => {
    const { serverId, repository, fixture } = await prepareLongDiscussion();
    const discussion = fixture.stored()!.discussion;
    const entries = [['committed-thread', 'Long discussion'], ['second-thread', 'Second'], ['third-thread', 'Third']] as const;
    const discussions = entries.map(([id, title]) => ({ ...discussion, id, titleContent: { t: 'plain', v: { v: 1, title } } }));
    for (const summary of discussions.slice(1)) {
        homes.answer(serverId, `GET /v1/discussions/${summary.id}`, { body: { discussion: summary } });
    }
    homes.answer(serverId, 'POST /v1/discussions/read-batch', { select: input => {
        expect(input).toEqual({ discussionIds: entries.map(([id]) => id) });
        return { body: { discussions } };
    } });
    const start = homes.requests.length;
    const address = { serverId };
    const discussionIds = [...entries.map(([id]) => id), 'second-thread'];
    const titles = await renderHook(() => useDiscussionTitles({ address, discussionIds }));
    await vi.waitFor(() => expect(titles.getCurrent()).toEqual(new Map(entries)));
    await flushHookEffects();
    const reads = () => homes.requests.slice(start).filter(request => request.path.includes('/v1/discussions/'))
        .map(request => request.path);
    expect(reads()).toEqual(['/v1/discussions/read-batch']);
    expect(repository.getSnapshot().threads['committed-thread']?.messages ?? []).toHaveLength(0);

    const warm = await renderHook(() => useDiscussionTitles({ address, discussionIds }));
    expect(warm.getCurrent()).toEqual(new Map(entries));
    await flushHookEffects();
    expect(reads()).toEqual(['/v1/discussions/read-batch']);
});

it('keeps unaffected mounted message rows quiet when one message arrives in a 300-message Discussion', async () => {
    const { serverId, serverUrl, fixture, newMessage, repository, setArchived } = await prepareLongDiscussion();
    const frame = <AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>;
    const starts = homes.requests.length;
    const screen = await renderScreen(frame);
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    await flushHookEffects();
    await vi.waitFor(() => expect(counters.size).toBeGreaterThan(0));
    const routesSince = (start: number) => homes.requests.slice(start).reduce<Record<string, number>>((counts, request) => {
        const route = new URL(request.path, serverUrl).pathname;
        counts[route] = (counts[route] ?? 0) + 1;
        return counts;
    }, {});
    const cold = routesSince(starts);
    const mounted = [...counters.entries()].filter(([id]) => id.startsWith('session-discussion-message-group-'));
    expect(mounted.length).toBeGreaterThan(0);
    for (const [, counter] of mounted) counter.reset();
    fixture.messages.push(newMessage(301));
    await act(async () => { await repository.refreshMessages('committed-thread'); });
    await flushHookEffects();
    expect(repository.getSnapshot().threads['committed-thread']?.messages.at(-1)?.seq).toBe(301);
    const counts = mounted.reduce((sum, [, counter]) => ({ renders: sum.renders + counter.read().renders,
        commits: sum.commits + counter.read().commits }), { renders: 0, commits: 0 });
    const changedRows = mounted.filter(([, counter]) => counter.read().renders > 0).map(([id]) => id);
    console.info('Discussion arrival cost', { history: 300, mounted: mounted.length, ...counts });
    expect(screen.getTextContent()).toContain('Long discussion');
    // Empty message reads now preserve identity. Real metadata changes must still
    // reach mounted/recycled rows through the list's non-item input owner.
    expect(screen.findHostByTestId('session-discussion-reply-committed-root')).not.toBeNull();
    await act(async () => { setArchived(true); await repository.refreshSummary('committed-thread'); });
    await flushHookEffects();
    expect(screen.findHostByTestId('session-discussion-reply-committed-root') === null).toBe(true);
    await act(async () => { setArchived(false); await repository.refreshSummary('committed-thread'); });
    await flushHookEffects();
    expect(screen.findHostByTestId('session-discussion-reply-committed-root')).not.toBeNull();
    await screen.unmount();
    const warmStart = homes.requests.length;
    await renderScreen(frame);
    await flushHookEffects();
    const warm = routesSince(warmStart);
    console.info('Discussion screen open reads', { cold, warm });
    expect(cold['/v1/account/project-rows/list'] ?? 0).toBe(0);
    expect(warm['/v1/account/project-rows/list'] ?? 0).toBe(0);
    expect(counts, changedRows.join(', '))
        .toEqual({ renders: 0, commits: 0 });
});

it('updates retained former rows from the current summary and exposes that author to the demanded composer roster', async () => {
    const { serverId, fixture, newMessage, repository, roster, setRoster, setParticipantAccounts } = await prepareLongDiscussion();
    const bobActor = SessionMessageAccountActorV1Schema.parse({
        v: 1,
        accountId: 'bob',
        accessibility: 'current',
        profile: { name: 'QA N3 Bob', firstName: null, lastName: null, username: 'qa-n3b', avatarUrl: null },
    });
    const root = fixture.messages[0]!;
    const unrelated = {
        ...newMessage(2),
        id: 'unrelated-message',
        localId: 'unrelated-local',
        authorAccountId: 'carol',
        accountActor: SessionMessageAccountActorV1Schema.parse({
            v: 1,
            accountId: 'carol',
            accessibility: 'current',
            profile: { name: 'Carol', firstName: null, lastName: null, username: 'carol', avatarUrl: null },
        }),
        producerV1: null,
    };
    const historicalFormerBob = SessionMessageAccountActorV1Schema.parse({ ...bobActor, accessibility: 'former' });
    const bobStart = {
        ...newMessage(3),
        id: 'bob-group-start',
        localId: 'bob-group-start-local',
        authorAccountId: 'bob',
        accountActor: historicalFormerBob,
        producerV1: null,
    };
    const bobOlder = {
        ...newMessage(4),
        id: 'bob-group-older',
        localId: 'bob-group-older-local',
        authorAccountId: 'bob',
        accountActor: historicalFormerBob,
        producerV1: null,
    };
    const carolLatest = {
        ...newMessage(5),
        id: 'carol-latest',
        localId: 'carol-latest-local',
        authorAccountId: 'carol',
        accountActor: unrelated.accountActor,
        producerV1: null,
    };
    fixture.messages.splice(0, fixture.messages.length, root, unrelated, bobStart, bobOlder, carolLatest);
    homes.answer(serverId, `POST ${DISCUSSION_HTTP_PATHS_V1.exactMessages}`, { select: input => {
        const { messages } = DiscussionExactMessagesRequestV1Schema.parse(input);
        const { id: discussionId, titleContent, keyReadiness, encryptionMode, dataEncryptionKey, taskKey } = fixture.stored()!.discussion;
        const requestedIds = new Set(messages.filter(row => row.discussionId === discussionId).map(row => row.messageId));
        return { body: { discussions: [{ discussionId, titleContent,
            keyContext: { keyReadiness, encryptionMode, dataEncryptionKey, taskKey },
            messages: fixture.messages.filter(row => requestedIds.has(row.id)),
        }] } };
    } });
    setParticipantAccounts([...(roster.accountActors ?? []), bobActor]);
    setRoster({ ...roster, accountActors: [...(roster.accountActors ?? []), bobActor] });
    await repository.refreshDiscussion('committed-thread');
    expect(repository.getSnapshot().threads['committed-thread']?.messages.slice(2, 4)
        .map(message => message.accountActor?.accessibility)).toEqual(['former', 'former']);

    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(5));
    await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-message-actor-bob-group-start')?.props.children)
        .toBe('QA N3 Bob'));
    expect(screen.findHostByTestId('session-discussion-reply-bob-group-older')?.props.accessibilityLabel).toContain('QA N3 Bob');
    expect(screen.findHostByTestId('session-discussion-message-actor-carol-latest')?.props.children).toBe('Carol');
    expect((await discussionSuggestions(screen)('@', new AbortController().signal))
        .find(row => row.key === 'bob')).toMatchObject({ label: 'QA N3 Bob' });
    await flushHookEffects();

    const unrelatedCounters = [
        counters.get(`session-discussion-message-group-start-${root.id}`),
        counters.get('session-discussion-message-group-start-unrelated-message'),
        counters.get('session-discussion-message-group-start-carol-latest'),
    ];
    const bobCounters = [
        counters.get('session-discussion-message-group-start-bob-group-start'),
        counters.get('session-discussion-message-group-continuation-bob-group-older'),
    ];
    expect([...unrelatedCounters, ...bobCounters].every(Boolean)).toBe(true);
    for (const counter of [...unrelatedCounters, ...bobCounters]) counter?.reset();

    setParticipantAccounts([...(roster.accountActors ?? []), historicalFormerBob]);
    setRoster({ ...roster, accountActors: [...(roster.accountActors ?? []), historicalFormerBob] });
    await act(async () => { publishMountedDiscussionChanges({ serverId, accountId: 'alice', changes: [
        { kind: 'discussion', entityId: 'committed-thread', cursor: 1, changedAt: 2, hint: null },
    ] }); });
    await flushHookEffects();

    expect(repository.getSnapshot().threads['committed-thread']?.messages[2]?.accountActor?.accessibility).toBe('former');
    expect(repository.getSnapshot().threads['committed-thread']?.messages[3]?.accountActor?.accessibility).toBe('former');
    expect(repository.getSnapshot().threads['committed-thread']?.messages[4]?.authorAccountId).toBe('carol');
    expect(screen.findHostByTestId('session-discussion-message-actor-bob-group-start')?.props.children).toBe('Former member');
    expect(screen.findHostByTestId('session-discussion-reply-bob-group-older')?.props.accessibilityLabel).toContain('Former member');
    expect(screen.findHostByTestId('session-discussion-message-actor-carol-latest')?.props.children).toBe('Carol');
    expect((await discussionSuggestions(screen)('@', new AbortController().signal))
        .find(row => row.key === 'bob')).toMatchObject({ label: 'Former member' });
    expect(bobCounters.map(counter => counter?.read().renders ?? 0).every(renders => renders > 0)).toBe(true);
    expect(unrelatedCounters.map(counter => counter?.read())).toEqual([
        { renders: 0, commits: 0 },
        { renders: 0, commits: 0 },
        { renders: 0, commits: 0 },
    ]);

    for (const counter of [...unrelatedCounters, ...bobCounters]) counter?.reset();
    setParticipantAccounts([...(roster.accountActors ?? []), bobActor]);
    setRoster({ ...roster, accountActors: [...(roster.accountActors ?? []), bobActor] });
    await act(async () => { publishMountedDiscussionChanges({ serverId, accountId: 'alice', changes: [
        { kind: 'discussion', entityId: 'committed-thread', cursor: 2, changedAt: 3, hint: null },
    ] }); });
    await flushHookEffects();
    expect(screen.findHostByTestId('session-discussion-message-actor-bob-group-start')?.props.children).toBe('QA N3 Bob');
    expect(screen.findHostByTestId('session-discussion-reply-bob-group-older')?.props.accessibilityLabel).toContain('QA N3 Bob');
    expect(screen.findHostByTestId('session-discussion-message-actor-carol-latest')?.props.children).toBe('Carol');
    expect((await discussionSuggestions(screen)('@', new AbortController().signal))
        .find(row => row.key === 'bob')).toMatchObject({ label: 'QA N3 Bob' });
    expect(bobCounters.map(counter => counter?.read().renders ?? 0).every(renders => renders > 0)).toBe(true);
    expect(unrelatedCounters.map(counter => counter?.read())).toEqual([
        { renders: 0, commits: 0 },
        { renders: 0, commits: 0 },
        { renders: 0, commits: 0 },
    ]);
});

it('catches up replies when a retained Discussion is reopened without a reload', async () => {
    const { serverId, serverUrl, fixture, newMessage, repository } = await prepareLongDiscussion();
    const frame = (active: boolean) => <AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active={active} />
    </SurfaceStateSizeProvider></AppPaneProvider>;
    const screen = await renderScreen(frame(true));
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    await flushHookEffects();
    const mounted = [...counters.values()];
    for (const counter of mounted) counter.reset();
    const { getStorage } = await import('@/sync/domains/state/storage');
    await act(async () => { getStorage().setState({ lastSyncAt: Date.now() }); });
    expect(mounted.reduce((sum, counter) => sum + counter.read().renders, 0)).toBe(0);
    await act(async () => screen.update(frame(false)));
    await flushHookEffects();
    fixture.messages.push(newMessage(301));
    await act(async () => {
        publishMountedDiscussionChanges({ serverId, accountId: 'alice', changes: [
            { cursor: 301, kind: 'discussion', entityId: 'committed-thread', changedAt: 301, hint: null },
        ] });
        await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.summary?.messageSeq).toBe(301));
    });
    await flushHookEffects();
    // Hidden surfaces refresh summary facts only; their history remains retained.
    expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300);
    const start = homes.requests.length;
    await act(async () => screen.update(frame(true)));
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages.at(-1)?.seq).toBe(301));
    expect(homes.requests.slice(start).some(request => new URL(request.path, serverUrl).pathname
        === '/v1/discussions/committed-thread/messages')).toBe(true);
    await vi.waitFor(() => expect(screen.root.findByType(TranscriptListShell).props.data.some(row => row !== null && typeof row === 'object' && 'kind' in row
        && row.kind === 'human_message' && 'message' in row && row.message !== null
        && typeof row.message === 'object' && 'id' in row.message && row.message.id === 'message-301')).toBe(true));
});

it('reuses observed authoring memory when a Workflow editor addresses the focused Account', async () => {
    const workspace = { id: 'editor-checkout', serverId: 'workspace-home', machineId: 'editor-machine',
        rootPath: '/projects/editor', label: 'Editor checkout', createdAtMs: 1 } satisfies WorkspaceRefV1;
    const focusedPath = { machineId: 'editor-machine', path: '/projects/editor' };
    const { serverId } = await prepareDiscussionHome(undefined, {
        projectRows: { workspaceRefs: [workspace] }, recentMachinePaths: [focusedPath],
    });
    const focusedMemory = await renderHook(() => useWorkflowEditorAccountMemory());
    await vi.waitFor(() => expect(focusedMemory.getCurrent().recentMachinePaths).toEqual([focusedPath]));
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    await vi.waitFor(() => expect(binding.getCurrent().get(serverId)?.scope.accountId).toBe('alice'));
    const accountLifetime = binding.getCurrent().get(serverId)!;
    await flushHookEffects();
    const before = homes.requestsFor(AUTHORING_MEMORY_ROUTE_V1).length;
    const memory = await renderHook(() => useWorkflowEditorAccountMemory(accountLifetime));
    await vi.waitFor(() => {
        expect(memory.getCurrent().recentMachinePaths).toEqual([focusedPath]);
        expect(memory.getCurrent().workspaceRefs).toEqual([workspace]);
    });
    await flushHookEffects();
    expect(homes.requestsFor(AUTHORING_MEMORY_ROUTE_V1).slice(before).map(request => request.serverId)).toEqual([]);
});

it.each([['post', 'focused'], ['reply', 'focused'], ['post', 'secondary'], ['reply', 'secondary']] as const)
    ('commits an opened Discussion %s once and consumes its append echo without reads (%s Home)', async (kind, home) => {
    const { serverId, serverUrl, repository, fixture, newMessage, accountLifetime } = await prepareLongDiscussion();
    const id = 'committed-thread';
    const { useDiscussionDraft } = await import('./useDiscussionDraft');
    const draft = await renderHook(() => useDiscussionDraft({ scope: accountLifetime.scope, address: { kind: 'discussion', discussionId: id } }));
    const detailPath = `/v1/discussions/${id}`;
    const count = (start: number) => homes.requests.slice(start).flatMap(request => {
        const path = request.path.split('?')[0];
        return path === detailPath || path === `${detailPath}/messages` ? [`${request.method} ${path}`] : [];
    });
    const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const publish = (seq: number) => {
        const update = UpdateContainerSchema.parse({ id: `append-${seq}`, seq, createdAt: seq,
            body: { t: 'account-change', changeKinds: ['discussion'], entityIds: [id] },
            discussionAppend: { discussionId: id, seq } });
        if (update.body.t !== 'account-change') throw new Error('Expected the Account wake');
        publishHomeAccountChangeWake(serverId, update.body, home === 'secondary' ? 'socket' : 'catch-up-pending', undefined, update);
        if (home === 'focused') publishMountedDiscussionChanges({ serverId, accountId: 'alice', afterCursor: seq - 1, changes: [
            { kind: 'discussion', entityId: id, cursor: seq, changedAt: seq,
                hint: { v: 1, discussions: true, changes: { resource: true },
                    messageChanges: { latestSeq: seq, append: true, previousResourceCursor: seq - 1, previous: [] } } },
        ] });
    };
    const unmount = repository.mount({ discussionId: id });
    const releaseResponse = createDeferred<void>();
    try {
        await repository.refreshDiscussion(id);
        const start = homes.requests.length;
        const earlyEcho = kind === 'reply';
        if (earlyEcho) {
            const route = `POST ${detailPath}/messages`;
            const append = homes.findByServerUrl(serverUrl)!.answers.get(route)!;
            homes.answer(serverId, route, { select: async (input, request) => ({
                ...await append.select!(input, request), respondAfter: releaseResponse.promise,
            }) });
        }
        const pending = repository.post({ discussionId: id, localId: 'cost-post',
            content: { v: 1, parts: [{ t: 'text', text: 'My new message' }] },
            draftSubmission: draft.getCurrent().captureSubmittedCurrentness(),
            ...(kind === 'reply' ? { replyTarget: { kind: 'message' as const, messageId: fixture.messages[0]!.id } } : {}) });
        if (earlyEcho) {
            await vi.waitFor(() => expect(fixture.messages.at(-1)?.seq).toBe(301));
            publish(301);
            await flushHookEffects();
            releaseResponse.resolve();
        }
        const result = await pending;
        expect(result).toMatchObject({ kind: 'succeeded', value: { message: { seq: 301 } } });
        if (!earlyEcho) publish(301);
        await flushHookEffects();
        const ownRequests = count(start);

        fixture.messages.push(newMessage(302));
        const remoteStart = homes.requests.length;
        publish(302);
        await vi.waitFor(() => expect(repository.getSnapshot().threads[id]?.messages.at(-1)?.seq).toBe(302));
        expect({ ownRequests, remoteRequests: count(remoteStart) }).toEqual({
            ownRequests: [`POST ${detailPath}/messages`],
            remoteRequests: [`GET ${detailPath}`, `GET ${detailPath}/messages`, `GET ${detailPath}`],
        });
    } finally { releaseResponse.resolve(); unmount(); await draft.unmount(); }
});

it.each([
    ['two people', 1], ['two people and a failed read', 1], ['one person', 0], ['two people and an agent that is named already', 1],
] as const)('reads the participants of a Discussion with %s %i time(s) on opening and never again while the person writes', async (who, reads) => {
    const { t } = await import('@/text');
    const { serverId, repository, roster, setRoster, setParticipantAccounts, setParticipantSessionIds, fixture, newMessage } = await prepareLongDiscussion();
    const path = '/v1/discussions/committed-thread/participants';
    const actors = roster.accountActors ?? [];
    setParticipantAccounts(actors.slice(0, who === 'one person' ? 1 : 2));
    if (who === 'two people and an agent that is named already') setParticipantSessionIds(['started-session']);
    setRoster(DiscussionParticipantsListResponseV1Schema.parse({ ...roster, participants: [{
        participant: { kind: 'model', participantSlotId: 'designer' }, invitedByAccountId: 'person-0', sessionId: null,
        display: { name: 'Designer', agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        answerPolicy: 'when_addressed', createdAt: 300, crewInvitation: true,
    }] }));
    if (who === 'two people and a failed read') homes.answer(serverId, path, { status: 503, body: { error: 'offline' } });
    const page = () => <AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>;
    const screen = await renderScreen(page());
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    await flushHookEffects();
    expect(homes.requestsFor(path)).toHaveLength(reads);
    const readableBy = t('session.collaboration.discussion.participants.invitedOnly');
    if (reads === 1 && who !== 'two people and a failed read') expect(screen.getTextContent()).toContain(readableBy);
    else expect(screen.getTextContent()).not.toContain(readableBy);
    const input = (): React.ComponentProps<typeof AgentInput> => screen.root.findByType(AgentInput).props;
    for (const text of ['D', 'Dr', 'Dra']) await act(async () => { input().onChangeText?.(text); });
    await screen.update(page());
    await flushHookEffects();
    expect(homes.requestsFor(path)).toHaveLength(reads);
    expect(input().value).toBe('Dra');

    // What arrives after the messages never moves them: the thread takes its new line in with its next message.
    const invitationLines = () => screen.root.findByType(TranscriptListShell).props.data.filter(row =>
        row !== null && typeof row === 'object' && 'kind' in row && row.kind === 'crew_invitation').length;
    expect(invitationLines()).toBe(0);
    fixture.messages.push(newMessage(301));
    await act(async () => { await repository.refreshMessages('committed-thread'); });
    await flushHookEffects();
    expect(homes.requestsFor(path)).toHaveLength(reads);
    expect(invitationLines()).toBe(who === 'two people' || who === 'two people and an agent that is named already' ? 1 : 0);
    await screen.unmount();
});

it('names the invited Crew in the thread when its name arrives after the line', async () => {
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { buildCrewArtifactHeaderV1 } = await import('@happier-dev/protocol/sessions/crews/crewArtifactV1');
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { serverId, repository, roster, setRoster, fixture, newMessage } = await prepareLongDiscussion(undefined, { signedInActions: true });
    const crew = { name: 'Shop crew', lead: { rowId: 'lead', as: 'session' as const, label: 'Lead', job: 'Run it' }, members: [] };
    const store = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
    store.replaceStoredRow({ id: 'shop', ownerAccountId: 'alice', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    const crewsRead = createDeferred<void>();
    homes.answer(serverId, 'GET /v1/artifacts', { select: async (_input, request) => {
        await crewsRead.promise;
        const { pathname, search } = new URL(request.url);
        const response = await store.handle(pathname + search, { method: 'GET' });
        return { status: response!.status, body: await response!.json() };
    } });
    setRoster(DiscussionParticipantsListResponseV1Schema.parse({ ...roster, participants: [{
        participant: { kind: 'model', participantSlotId: 'lead' }, invitedByAccountId: 'alice', sessionId: null,
        launch: { kind: 'crew_member', crewId: 'shop', crewRowId: 'lead',
            display: { name: 'Lead', agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        answerPolicy: 'when_addressed', createdAt: 3, crewInvitation: true,
    }] }));
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
        await flushHookEffects();
        fixture.messages.push(newMessage(301));
        await act(async () => { await repository.refreshMessages('committed-thread'); });
        const line = () => screen.getTextContent(screen.findByTestId('session-discussion-crew-invited-lead')!);
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-crew-invited-lead')).not.toBeNull());
        expect(line()).not.toContain('Shop crew');
        crewsRead.resolve();
        await vi.waitFor(() => expect(line()).toContain('Shop crew'));
    } finally { crewsRead.resolve(); await screen.unmount(); }
});

it('says on a phone how many take part and who can read it', async () => {
    const { t } = await import('@/text');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { serverId, accountLifetime, roster, setParticipantAccounts } = await prepareLongDiscussion();
    setParticipantAccounts((roster.accountActors ?? []).slice(0, 2));
    const screen = await renderScreen(<PresentedDetailNavigationProvider><AppPaneProvider><SurfaceStateSizeProvider size="phone">
        <DiscussionPaneHost discussionId="committed-thread" scope={accountLifetime.scope} phoneSurface="chat" onSurfaceChange={() => {}}
            main={<DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active standaloneSurface />} />
    </SurfaceStateSizeProvider></AppPaneProvider></PresentedDetailNavigationProvider>);
    await vi.waitFor(() => {
        const header = screen.findByTestId('session-discussion-header');
        const words = header ? screen.getTextContent(header) : '';
        expect(words).toContain(t('session.collaboration.discussion.participants.people', { count: 5 }));
        expect(words).toContain(t('session.collaboration.discussion.participants.invitedOnly'));
        expect(screen.findByTestId('session-discussion-roster-faces')).not.toBeNull();
    });
    await screen.unmount();
});

it('loads the participant roster of a Discussion nobody else is in only when Invite or mention suggestions are requested', async () => {
    const { serverId, repository, roster, setParticipantAccounts } = await prepareLongDiscussion();
    setParticipantAccounts((roster.accountActors ?? []).slice(0, 1));
    const path = '/v1/discussions/committed-thread/participants';
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    await flushHookEffects();
    const openReads = homes.requestsFor(path).length;
    await act(async () => { publishMountedDiscussionChanges({ serverId, accountId: 'alice', changes: [
        { kind: 'discussion', entityId: 'committed-thread', cursor: 1, changedAt: 2, hint: null },
    ] }); });
    await flushHookEffects();
    const closedReads = homes.requestsFor(path).length - openReads;
    const beforeMention = homes.requestsFor(path).length;
    await act(async () => {
        const rows = await discussionSuggestions(screen)('@person', new AbortController().signal);
        expect(rows.some(row => row.label === 'Person 0')).toBe(true);
    });
    const mentionReads = homes.requestsFor(path).length - beforeMention;
    const beforeInvite = homes.requestsFor(path).length;
    await act(async () => screen.pressByTestId('session-discussion-invite'));
    await flushHookEffects();
    const inviteReads = homes.requestsFor(path).length - beforeInvite;
    expect({ openReads, closedReads, mentionReads, inviteReads }).toEqual({ openReads: 0, closedReads: 0, mentionReads: 1, inviteReads: 1 });
});

it.each(['cold', 'warm', 'failed', 'standalone'] as const)('uses one grant projection for a %s Discussion Invite', async (entry) => {
    const { serverId, scope, client, roster } = await prepareDiscussionHome();
    const discussionId = 'committed-thread';
    const participantsPath = `/v1/discussions/${discussionId}/participants`;
    const grantsPath = `/v1/discussions/${discussionId}/access/grants`;
    let fail = entry === 'failed';
    homes.answer(serverId, `GET ${participantsPath}`, { select: () => fail
        ? { status: 503, body: { error: 'offline' } } : { body: roster } });
    const { participants: _participants, ...grants } = roster;
    homes.answer(serverId, `GET ${grantsPath}`, entry === 'standalone'
        ? { body: grants } : { status: 503, body: { error: 'offline' } });
    expect((await client.create({ creationLocalId: 'managed-invite', messageLocalId: 'root', title: 'Review',
        content: { v: 1, parts: [{ t: 'text', text: 'Ready to invite' }] } })).kind).toBe('succeeded');

    const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
    const { DiscussionInviteButton } = await import('./DiscussionInviteSheet');
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        {entry === 'standalone' ? <DiscussionInviteButton scope={scope} discussionId={discussionId} discussionTitle="Review" />
            : <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active />}
    </SurfaceStateSizeProvider></AppPaneProvider>);
    const invite = 'session-discussion-invite';
    const sheet = () => screen.root.findByType(ShareSheet).props as React.ComponentProps<typeof ShareSheet>;
    // In a Discussion the window lists who can still join; who has access is its next step.
    const openAccess = async () => {
        await screen.pressByTestIdAsync(invite);
        if (entry !== 'standalone') await screen.pressByTestIdAsync('discussion-invite-access');
    };
    const expectRoster = () => expect(sheet().model.grants.map(row => row.principal.displayName)).toContain('Person 0');
    const rosterReads = () => homes.requestsFor(participantsPath).filter(request => request.method === 'GET').length;
    const grantReads = () => homes.requestsFor(grantsPath).filter(request => request.method === 'GET').length;
    await vi.waitFor(() => expect(screen.findByTestId(invite)).not.toBeNull());

    if (entry === 'warm') {
        await openAccess();
        await vi.waitFor(expectRoster);
        await screen.pressByTestIdAsync(invite);
    }
    const beforeOpen = rosterReads();
    await openAccess();
    if (entry === 'standalone') {
        await vi.waitFor(expectRoster);
        expect(rosterReads()).toBe(0);
        expect(grantReads()).toBe(1);
        return;
    }
    await vi.waitFor(() => expect(rosterReads()).toBe(beforeOpen + 1));
    if (entry === 'failed') {
        const retry = () => {
            const status = sheet().adapter.sections?.({ idPrefix: '', editable: false, onExpand: () => {} })?.trailing
                ?.find(section => section.id === 'status');
            if (status?.kind === 'static') return status.options.find(option => option.id === 'issue')?.onSelect;
        };
        await vi.waitFor(() => expect(retry()).toBeTypeOf('function'));
        fail = false;
        await act(async () => { retry()?.(); });
    }
    await vi.waitFor(expectRoster);
    expect(rosterReads()).toBe(beforeOpen + (entry === 'failed' ? 2 : 1));
    expect(grantReads()).toBe(0);
});

it('shares the mounted roster across queries, refreshes one invalidation, and still denies Send at the server', async () => {
    const { serverId, repository, fixture, roster, setRoster, setParticipantAccounts } = await prepareLongDiscussion();
    // With nobody else in it, opening the Discussion reads no participants, so the queries' own reads count here.
    setParticipantAccounts((roster.accountActors ?? []).slice(0, 1));
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    const input = (): React.ComponentProps<typeof AgentInput> => screen.root.findByType(AgentInput).props;
    const path = '/v1/discussions/committed-thread/participants';
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    await flushHookEffects();
    const start = homes.requestsFor(path).length;
    for (const query of ['@p', '@pe', '@per', '@person']) {
        const rows = await discussionSuggestions(screen)(query, new AbortController().signal);
        expect(rows.some(row => row.label === 'Person 0')).toBe(true);
    }
    const queryReads = homes.requestsFor(path).length - start;
    setRoster({ ...roster, grants: [...roster.grants, { principal: { kind: 'account', accountId: 'new-person' },
        accessLevel: 'edit', createdByAccountId: 'alice', createdAt: 2, display: { name: 'New person', username: null } }],
        accountActors: [...(roster.accountActors ?? []), { v: 1, accountId: 'new-person', accessibility: 'current',
            profile: { name: 'New person', firstName: 'New', lastName: 'person', username: 'new-person', avatarUrl: null } }] });
    const membershipStart = homes.requestsFor(path).length;
    await act(async () => { publishMountedDiscussionChanges({ serverId, accountId: 'alice', changes: [
        { kind: 'discussion', entityId: 'committed-thread', cursor: 1, changedAt: 2, hint: null },
    ] }); });
    await flushHookEffects();
    const membershipReads = homes.requestsFor(path).length - membershipStart;
    const afterChange = await discussionSuggestions(screen)('@new', new AbortController().signal);
    const hasNewMember = afterChange.some(row => row.label === 'New person');
    let deniedSends = 0;
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/messages', { select: () => {
        deniedSends += 1;
        return { status: 403, body: { error: 'discussion_read_denied' } };
    } });
    const changeText = input().onChangeText;
    if (!changeText) throw new Error('Expected the writable Discussion input');
    await act(async () => { changeText('A stale displayed roster is not Send authority'); });
    const retainedSuggestions = discussionSuggestions(screen);
    await act(async () => { await input().onSend?.(); });
    await vi.waitFor(() => expect(deniedSends).toBe(1));
    await flushHookEffects();
    expect(repository.getSnapshot().threads['committed-thread']?.status).toBe('revoked');
    expect(repository.getSnapshot().threads['committed-thread']?.messages).toEqual([]);
    expect(fixture.messages).toHaveLength(300);
    console.info('Discussion roster cost', { queries: 4, queryReads, membershipReads, deniedSends });
    expect(await retainedSuggestions('@person', new AbortController().signal)).toEqual([]);
    expect({ queryReads, membershipReads, hasNewMember }).toEqual({ queryReads: 1, membershipReads: 0, hasNewMember: true });
});

it('explains why the Discussion did not add an ineligible Session', async () => {
    const { serverId, repository, accountLifetime } = await prepareLongDiscussion();
    const { DiscussionParticipantOperationLine } = await import('./DiscussionInviteSheet');
    const { useDiscussionParticipantManagement } = await import('./useDiscussionParticipantManagement');
    const discussionId = 'committed-thread';
    const invitePath = `/v1/discussions/${discussionId}/participants/invite`;
    homes.answer(serverId, `POST ${invitePath}`, { status: 400, body: { error: 'discussion_subject_ineligible' } });
    const management = await renderHook(() => useDiscussionParticipantManagement({
        accountLifetime, discussionId, repository, enabled: true, summary: null,
    }));
    try {
        await act(async () => {
            await management.getCurrent().inviteExecutable({ kind: 'session', session: { serverId, sessionId: 'old-session' } });
        });
        expect(homes.requestsFor(invitePath)).toHaveLength(1);
        expect(management.getCurrent().operation).toMatchObject({ kind: 'failed', errorCode: 'discussion_subject_ineligible' });
        const screen = await renderScreen(<DiscussionParticipantOperationLine management={management.getCurrent()} serverId={serverId} />);
        try {
            expect(screen.getTextContent()).toContain('This Session or Agent can’t join the Discussion. Choose another one.');
            expect(screen.findByTestId('discussion-participants-retry')).toBeNull();
        } finally { await screen.unmount(); }
    } finally { await management.unmount(); }
});

it('presents a refused Session invitation during Send without an unknown delivery or Retry', async () => {
    const { serverId, repository, fixture } = await prepareLongDiscussion();
    fixture.messages.splice(1);
    const invitePath = '/v1/discussions/committed-thread/participants/invite';
    homes.answer(serverId, `POST ${invitePath}`, { status: 403, body: { error: 'discussion_access_forbidden' } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </AppPaneProvider>);
    await vi.waitFor(() => expect(screen.root.findAllByType(DiscussionComposer)).toHaveLength(1));
    const postsBefore = homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST').length;
    await act(async () => screen.root.findByType(DiscussionComposer).props.onSend({ v: 1, parts: [
        { t: 'mention', participant: { kind: 'session', sessionId: 'uninvitable-session' } },
        { t: 'text', text: ' Please review this passage' },
    ] }));
    await vi.waitFor(() => expect(homes.requestsFor(invitePath)).toHaveLength(1));
    await flushHookEffects();
    expect(Object.values(repository.getSnapshot().mutations)).toEqual([expect.objectContaining({
        status: 'failed', errorCode: 'discussion_access_forbidden', recovery: 'dismiss',
    })]);
    expect(screen.getTextContent()).toContain('Permission denied');
    expect(screen.getTextContent()).not.toContain('Delivery unknown');
    expect(screen.findByTestId('session-discussion-mutation-retry')).toBeNull();
    expect(screen.findByTestId('session-discussion-mutation-dismiss')).not.toBeNull();
    expect(repository.getSnapshot().threads['committed-thread']?.summary).not.toBeNull();
    expect(screen.getTextContent()).toContain('Root');
    expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST')).toHaveLength(postsBefore);
    expect(fixture.messages).toHaveLength(1);
    await screen.unmount();
});

it.each([
    ['the sent text, though its emoji was removed while the recipients loaded', 'message', ''],
    ['nothing when a sticker is sent beside the text being written', 'sticker', 'Still writing this'],
] as const)('clears %s', async (_case, sent, kept) => {
    const { serverId, fixture, repository, roster } = await prepareLongDiscussion();
    fixture.messages.splice(1);
    const address = { kind: 'discussion' as const, discussionId: 'committed-thread' };
    const expression = buildExpressionAttachment({ kind: 'pack_asset', packId: 'waves', assetId: 'wave', version: '1.0.0', label: 'wave' }, 'Emoji');
    const scope = { serverId, accountId: 'alice' };
    writeDiscussionSessionDraft({ scope, address, patch: { text: 'Still writing this', mentions: [],
        recipients: [{ kind: 'account', accountId: 'alice' }], ...(sent === 'message' ? { attachments: [expression] } : {}) } });
    const release = createDeferred<void>();
    const path = '/v1/discussions/committed-thread/participants';
    homes.answer(serverId, `GET ${path}`, { select: async () => { await release.promise; return { body: roster }; } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.root.findAllByType(DiscussionComposer)).toHaveLength(1));
    const submittedText = sent === 'message' ? 'Still writing this' : '';
    const entries = projectDiscussionEntryParts([expression], scope.accountId);
    if (!entries) throw new Error('Expected the expression to be a valid Discussion entry');
    const content = buildDiscussionContent(submittedText, [], undefined, [], entries);
    await act(async () => screen.root.findByType(DiscussionComposer).props.onSend(content));
    await vi.waitFor(() => expect(homes.requestsFor(path).length).toBeGreaterThan(0));
    if (sent === 'message') await act(async () => { writeDiscussionSessionDraft({ scope, address, patch: { attachments: [] } }); });
    await act(async () => { release.resolve(); });
    await vi.waitFor(() => expect(fixture.messages).toHaveLength(2));
    await vi.waitFor(() => expect(Object.values(repository.getSnapshot().mutations).filter(mutation => mutation.kind === 'post')).toEqual([]));
    expect(screen.root.findByType(DiscussionComposer).props.value.text).toBe(kept);
    await screen.unmount();
});

it('posts a clicked inline pack sticker through Discussion and reopens its pinned first revision after the pack changes', async () => {
    const { serverId, fixture, repository, accountLifetime } = await prepareLongDiscussion();
    const artifactId = '742f9f16-9385-4207-b913-b6ebf7e25ff3';
    const originalImageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAYAAACNiR0NAAAAT0lEQVR4nGNgGDKgMPTyf0rw4DQQBKhmIAxQxUBkQLGB2AwjaCC6YkKGEWUguiZ8hhFtIEwzIcOICkNsgOJ0SKxhJMUyMYZRLaeMGjhEAAD2CcYDwIRsBgAAAABJRU5ErkJggg==';
    const v1 = RegistryAssetPackPayloadV1Schema.parse({
        kind: 'asset', version: '1', itemType: 'sticker', items: [{
            id: 'item-1', label: 'Violet Discussion QA 1218', mediaType: 'image/png', contentBase64: originalImageBase64,
        }],
    });
    const v2 = RegistryAssetPackPayloadV1Schema.parse({
        kind: 'asset', version: '2', itemType: 'sticker', items: [{
            id: 'item-1', label: 'Green Discussion QA 1218', mediaType: 'image/png', contentBase64: 'AA==',
        }],
    });
    const v1Body = JSON.stringify(v1);
    const v2Body = JSON.stringify(v2);
    const revisionPath = `/v1/artifacts/${artifactId}/revisions/1`;
    // The base artifact HTTP fixture predates retained revision responses. Keep
    // the actual captured v1 wire envelope at the real Home HTTP boundary.
    const v1Stored = encodePlainArtifactStoredContent({ body: v1Body });
    homes.answer(serverId, revisionPath, { body: {
        bodyVersion: 1, body: v1Stored, createdAt: 1,
        sizeBytes: new TextEncoder().encode(v1Stored).byteLength, provenance: null,
    } });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    const context = { surface: 'ui' as const, serverId };
    const artifacts = homes.artifacts(serverId);
    const created = await executor.execute('artifact.create', {
        artifactId, header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'QA Team 4 Discussion Violet Pack 1218' }, body: v1Body,
    }, context);
    if (!created.ok) throw new Error(`Expected private inline pack creation: ${created.errorCode}`);
    expect(ArtifactActionOutputSchemasV1['artifact.create'].parse(created.result)).toMatchObject({
        artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
    });
    expect(artifacts.read(artifactId)).toMatchObject({ headerVersion: 1, bodyVersion: 1 });
    expect(artifacts.readPlainBody(artifactId)).toBe(v1Body);
    const read = await executor.execute('artifact.get', { artifactId }, context);
    if (!read.ok) throw new Error(`Expected private inline pack read: ${read.errorCode}`);
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(read.result)).toMatchObject({
        artifact: { artifactId, body: v1Body, revision: { headerVersion: 1, bodyVersion: 1 } },
    });

    const messagesBefore = fixture.messages.length;
    const producerScreen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </AppPaneProvider>);
    let producerMounted = true;
    let consumerScreen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    try {
        await waitForHomeGovernance(() => expect(producerScreen.root.findAllByType(DiscussionComposer)).toHaveLength(1));
        await producerScreen.pressByTestIdAsync('agent-input-expression');
        await producerScreen.pressByTestIdAsync('expression-picker-tab:stickers');
        await waitForHomeGovernance(() => expect(producerScreen.findByTestId('expression-sticker-item-1')).not.toBeNull());
        const discussionPostPath = '/v1/discussions/committed-thread/messages';
        const postsBefore = homes.requestsFor(discussionPostPath).filter(request => request.method === 'POST').length;
        await producerScreen.pressByTestIdAsync('expression-sticker-item-1');
        await waitForHomeGovernance(() => expect(
            homes.requestsFor(discussionPostPath).filter(request => request.method === 'POST'),
        ).toHaveLength(postsBefore + 1));
        expect(fixture.messages).toHaveLength(messagesBefore + 1);
        const posted = fixture.messages.at(-1);
        if (!posted) throw new Error('Expected the real Discussion post to persist a message');
        expect(posted.content).toMatchObject({ t: 'plain', v: { parts: [{ t: 'expression', attachment: {
            value: { kind: 'pack_asset', packId: artifactId, assetId: 'item-1', version: '1', label: 'Violet Discussion QA 1218' },
        } }] } });

        await producerScreen.unmount();
        producerMounted = false;
        const updated = await executor.execute('artifact.update', {
            artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'QA Team 4 Discussion Green Pack 1218' }, body: v2Body,
        }, context);
        if (!updated.ok) throw new Error(`Expected inline pack v2 update: ${updated.errorCode}`);
        expect(ArtifactActionOutputSchemasV1['artifact.update'].parse(updated.result)).toEqual({
            artifactId, revision: { headerVersion: 2, bodyVersion: 2 },
        });
        expect(artifacts.read(artifactId)).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
        expect(artifacts.readPlainBody(artifactId)).toBe(v2Body);

        const reopened = await repository.openMessage(createDiscussionMessageRefV1({ serverId, discussionId: 'committed-thread' }, posted));
        if (!reopened) throw new Error('Expected the persisted Discussion message to reopen');
        expect(homes.requests.some(request => request.path === `/v1/discussions/committed-thread/messages?messageId=${encodeURIComponent(posted.id)}`)).toBe(true);
        const { DiscussionMessageContent } = await import('./DiscussionMessageContent');
        const { PostedExpressionList } = await import('@/components/expressions/PostedExpressionList');
        const { MediaPicture } = await import('@/components/ui/media/MediaPicture');
        const retainedReadsBefore = homes.requestsFor(revisionPath).length;
        const screen = consumerScreen = await renderScreen(<DiscussionMessageContent message={reopened} serverId={serverId}
            accountLifetime={accountLifetime} profile="transcript" />);
        await waitForHomeGovernance(() => expect(homes.requestsFor(revisionPath)).toHaveLength(retainedReadsBefore + 1));
        await waitForHomeGovernance(() => {
            expect(screen.root.findAllByType(PostedExpressionList)).toHaveLength(1);
            const pictures = screen.root.findAllByType(MediaPicture);
            expect(pictures).toHaveLength(1);
            expect(pictures[0]!.props).toMatchObject({
                uri: `data:image/png;base64,${originalImageBase64}`,
                accessibilityLabel: 'Violet Discussion QA 1218',
            });
        });
        expect(homes.requestsFor(revisionPath)).toHaveLength(retainedReadsBefore + 1);
    } finally {
        await consumerScreen?.unmount();
        if (producerMounted) await producerScreen.unmount();
    }
});

it.each([
    { title: '', text: '', delivery: 'draft' },
    { title: '', text: 'Release notes', delivery: 'draft' },
    { title: 'Release review', text: 'Still writing this', delivery: 'send' },
])('keeps the first sticker recoverable in a New Discussion ($title, $text)', async ({ title, text, delivery }) => {
    const { serverId, scope, fixture } = await prepareDiscussionHome();
    const draftId = '00000000-0000-5000-8000-000000000033';
    const artifactId = '742f9f16-9385-4207-b913-b6ebf7e25ff3';
    const item = { id: 'wave', label: 'Wave', mediaType: 'image/png', contentBase64: 'iVBORw0KGgo=' };
    const pack = RegistryAssetPackPayloadV1Schema.parse({ kind: 'asset', version: '1', itemType: 'sticker', items: [item] });
    const sticker = { kind: 'pack_asset', packId: artifactId, assetId: item.id, version: pack.version, label: item.label };
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const created = await createDefaultActionExecutor().execute('artifact.create', {
        artifactId, header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Waves' }, body: JSON.stringify(pack),
    }, { surface: 'ui', serverId });
    if (!created.ok) throw new Error(`Expected the installed sticker pack: ${created.errorCode}`);

    const onCreated = vi.fn();
    const mount = () => renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'new', address: { serverId }, draftId }} active onCreated={onCreated} />
    </AppPaneProvider>);
    const createRequests = () => homes.requestsFor('/v1/discussions').filter(request => request.method === 'POST');
    let screen = await mount();
    const composer = () => screen.root.findByType(AgentInput).props as React.ComponentProps<typeof AgentInput>;
    try {
        await waitForHomeGovernance(() => expect(composer().disabled).toBe(false));
        await act(async () => {
            if (title) screen.changeTextByTestId('session-discussion-title', title);
            if (text) composer().onChangeText!(text);
        });

        await screen.pressByTestIdAsync('agent-input-expression');
        await screen.pressByTestIdAsync('expression-picker-tab:stickers');
        await waitForHomeGovernance(() => expect(screen.findByTestId('expression-sticker-wave')).not.toBeNull());
        await screen.pressByTestIdAsync('expression-sticker-wave');

        if (delivery === 'draft') {
            expect(createRequests()).toHaveLength(0);
            expect(screen.root.findByType(DiscussionComposer).props.value).toMatchObject({ text, attachments: [{ value: sticker }] });
            await screen.unmount();
            screen = await mount();
            await waitForHomeGovernance(() => expect(screen.root.findByType(DiscussionComposer).props.value)
                .toMatchObject({ text, attachments: [{ value: sticker }] }));
            if (!text) {
                await act(async () => composer().onSend!());
                expect(screen.findByTestId('session-discussion-title-required')).not.toBeNull();
                expect(createRequests()).toHaveLength(0);
                await act(async () => screen.changeTextByTestId('session-discussion-title', 'Release review'));
                expect(screen.findByTestId('session-discussion-title-required')).toBeNull();
            }
            await act(async () => composer().onSend!());
        }

        await waitForHomeGovernance(() => expect(onCreated).toHaveBeenCalledOnce());
        expect(createRequests()).toHaveLength(1);
        const stored = fixture.stored();
        if (!stored || stored.firstMessage.content.t !== 'plain') throw new Error('Expected the committed plain first message');
        expect(stored.discussion.titleContent).toEqual({ t: 'plain', v: { v: 1, title: title || text || 'Release review' } });
        const content = DiscussionTextMessageContentV1Schema.parse(stored.firstMessage.content.v);
        expect(content.parts.map(part => part.t === 'text' ? { ...part, text: part.text.trim() } : part)).toMatchObject([
            ...(delivery === 'draft' && text ? [{ t: 'text', text }] : []),
            { t: 'expression', attachment: { value: sticker } },
        ]);
        if (delivery === 'send') {
            const nextDraft = getSessionDraftSnapshot(scope, { kind: 'discussion', discussionId: stored.discussion.id });
            expect(nextDraft?.document).toMatchObject({ composer: { text: { value: text } } });
        }
    } finally {
        await screen.unmount();
    }
});

it('uses the installed sticker during a catalog outage and honors a confirmed withdrawal', async () => {
    const discussionId = deriveDiscussionIdV1({ createdByAccountId: 'alice', creationLocalId: 'store-thread' })!;
    const { serverId, scope, fixture, client, credentials } = await prepareDiscussionHome(undefined, {
        e2ee: { secret: new Uint8Array(32).fill(25), discussionId },
    });
    if (!credentials) throw new Error('Expected E2EE credentials for the Store copy');
    const requestsBeforeCreate = homes.requests.length;
    const created = await client.create({ creationLocalId: 'store-thread', messageLocalId: 'store-root', title: 'Store discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Store pack review' }] } });
    if (created.kind !== 'succeeded') {
        const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
        const routes = homes.requests.slice(requestsBeforeCreate).map(({ method, path }) => ({ method,
            path: path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 ? ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 : path.split('?')[0],
        }));
        const refusal = 'errorCode' in created ? created.errorCode : created.kind;
        expect(created.kind, `Discussion create settled ${refusal}; routes=${JSON.stringify(routes)}`).toBe('succeeded');
    }
    const binding = await renderHook(() => useServerCredentialAccountScopeBindings([serverId]));
    const accountLifetime = binding.getCurrent().get(serverId)!;
    const repository = getDiscussionRepository({ scope, address: { serverId }, client, accountLifetime });
    const source = { sourceId: 'test:row25-store-adoption', itemId: 'test-blue-dot-sticker-pack', version: '1.0.0' };
    const catalogUrl = 'https://store-test.fixture.test/row25/adoption-catalog.json';
    const originalImageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR42mMQCbhDFcQwatCoQaMGjRo0atCoQQNvEACVGtAfTJq5MgAAAC50RVh0cQBxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcXFxcbcsVqkAAAAASUVORK5CYII=';
    const pack = RegistryAssetPackPayloadV1Schema.parse({
        kind: 'asset', version: source.version, itemType: 'sticker', items: [{
            id: 'test-blue-dot', label: 'Test blue dot', mediaType: 'image/png', contentBase64: originalImageBase64,
        }],
    });
    const { makeRegistryPublishedAssetPackIdV1, projectRegistryAssetPackListingV1 } = await import('@happier-dev/protocol/registries');
    const publishedPackId = makeRegistryPublishedAssetPackIdV1(source);
    const summary = { ...source, kind: 'asset' as const, title: 'Test blue dot sticker pack',
        assetPackMetadata: projectRegistryAssetPackListingV1(pack) };
    const configuredSource = { id: source.sourceId, title: 'Test Store catalog', format: 'happier-catalog' as const,
        kinds: ['asset' as const], url: catalogUrl, enabled: true, addedAt: 1 };
    const [{ PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowReadResponseV1Schema,
        PromptLibraryRowsListResponseV1Schema, sealPromptLibraryContentV1 },
        { resolveAccountScopedCryptoMaterialFromCredentials },
        { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE }] = await Promise.all([
        import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1'),
        import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials'),
        import('@/dev/testkit/fixtures/accountEncryptionCurrentness'),
    ]);
    const sealedRegistrySources = sealPromptLibraryContentV1({
        writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode: 'e2ee',
        material: resolveAccountScopedCryptoMaterialFromCredentials(credentials),
        record: { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [configuredSource] } },
    });
    homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: PromptLibraryRowsListResponseV1Schema.parse({
        status: 'listed', rows: [{ key: 'registry-sources', revision: 1, content: sealedRegistrySources }],
    }) });
    homes.answer(serverId, `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/registry-sources`, { body: PromptLibraryRowReadResponseV1Schema.parse({
        status: 'present', revision: 1, content: sealedRegistrySources,
    }) });
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const catalogReads: string[] = [];
    let publicationStatus = 200;
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.href === catalogUrl) {
            expect(init?.credentials).toBe('omit');
            catalogReads.push(url.href);
            if (publicationStatus !== 200) return new Response(null, { status: publicationStatus });
            return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary, payload: pack }] });
        }
        return homes.request(input, init);
    });
    const { adoptStoreAssetPack } = await import('@/components/store/community/adoptStoreItem');
    const beforeAdoption = homes.requests.length;
    const artifactId = await adoptStoreAssetPack(source, accountLifetime).catch(async (error: unknown) => {
        const { getPromptLibraryCatalogValue } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        const row = getPromptLibraryCatalogValue(scope, 'registry-sources');
        const routes = homes.requests.slice(beforeAdoption).filter(({ path }) => path.startsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)
            || path.startsWith('/v1/account/encryption') || path === '/v2/account/settings')
            .map(({ method, path }) => ({ method, path: path.split('?')[0] }));
        const stage = { status: row.status, revision: row.revision, reason: row.reason, stale: row.stale,
            sourcePresent: row.value?.sources.some(item => item.id === source.sourceId) ?? false,
            catalogReadCount: catalogReads.length, routes };
        throw new Error(`Store adoption did not settle: ${JSON.stringify(stage)}`, { cause: error });
    });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    const context = { surface: 'ui' as const, serverId };
    const artifacts = homes.artifacts(serverId);
    expect(artifacts.read(artifactId)).toMatchObject({ id: artifactId, ownerAccountId: 'alice', encryptionMode: 'e2ee',
        headerVersion: 1, bodyVersion: 1 });
    const copied = await executor.execute('artifact.get', { artifactId }, context);
    if (!copied.ok) throw new Error(`Expected the Store Artifact copy: ${copied.errorCode}`);
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(copied.result)).toMatchObject({
        artifact: { artifactId, body: JSON.stringify(pack), revision: { headerVersion: 1, bodyVersion: 1 } },
    });
    expect(catalogReads).toEqual([catalogUrl]);

    const { MediaPicture } = await import('@/components/ui/media/MediaPicture');
    const postedSticker = {
        uri: `data:image/png;base64,${originalImageBase64}`,
        accessibilityLabel: 'Test blue dot',
    };
    const messagesBefore = fixture.messages.length;
    const producerScreen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId }} active />
    </AppPaneProvider>);
    let producerMounted = true;
    let consumerScreen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    try {
        await waitForHomeGovernance(() => expect(producerScreen.root.findAllByType(DiscussionComposer)).toHaveLength(1));
        await producerScreen.pressByTestIdAsync('agent-input-expression');
        await producerScreen.pressByTestIdAsync('expression-picker-tab:stickers');
        await waitForHomeGovernance(() => expect(producerScreen.findByTestId('expression-sticker-test-blue-dot')).not.toBeNull());
        const discussionPostPath = `/v1/discussions/${discussionId}/messages`;
        const postsBefore = homes.requestsFor(discussionPostPath).filter(request => request.method === 'POST').length;
        expect(catalogReads, 'the picker shows the copied pack without asking the Store').toEqual([catalogUrl]);
        await producerScreen.pressByTestIdAsync('expression-sticker-test-blue-dot');
        await waitForHomeGovernance(() => expect(
            homes.requestsFor(discussionPostPath).filter(request => request.method === 'POST'),
        ).toHaveLength(postsBefore + 1));
        expect(fixture.messages).toHaveLength(messagesBefore + 1);
        const posted = fixture.messages.at(-1);
        if (!posted) throw new Error('Expected the mounted Discussion composer to persist the sticker');
        expect(posted.content).toMatchObject({ t: 'encrypted' });
        await waitForHomeGovernance(() => expect(producerScreen.root.findAllByType(MediaPicture)
            .map(({ props }) => props)).toContainEqual(expect.objectContaining(postedSticker)));
        expect(catalogReads, 'the posted sticker checks the publication once').toHaveLength(2);
        const requestsBeforeReopen = homes.requests.length;

        await producerScreen.unmount();
        producerMounted = false;
        const reopened = await repository.openMessage(createDiscussionMessageRefV1({ serverId, discussionId }, posted));
        if (!reopened) throw new Error('Expected the persisted Store sticker message to reopen');
        expect(homes.requests.some(request => request.path === `/v1/discussions/${discussionId}/messages?messageId=${encodeURIComponent(posted.id)}`)).toBe(true);
        expect(reopened.content).toMatchObject({ v: 1, parts: [{ t: 'expression', attachment: { value: {
            kind: 'pack_asset', packId: publishedPackId, assetId: pack.items[0]!.id,
            version: source.version, label: pack.items[0]!.label,
        } } }] });
        expect(catalogReads).toHaveLength(2);
        const { DiscussionMessageContent } = await import('./DiscussionMessageContent');
        const { PostedExpressionList } = await import('@/components/expressions/PostedExpressionList');
        const screen = consumerScreen = await renderScreen(<DiscussionMessageContent message={reopened} serverId={serverId}
            accountLifetime={accountLifetime} profile="transcript" />);
        await waitForHomeGovernance(() => {
            expect(screen.root.findAllByType(PostedExpressionList)).toHaveLength(1);
            const pictures = screen.root.findAllByType(MediaPicture);
            expect(pictures).toHaveLength(1);
            expect(pictures[0]!.props).toMatchObject(postedSticker);
        });
        expect(catalogReads, 'the reopened sticker checks the publication again').toHaveLength(3);
        await screen.unmount();
        consumerScreen = null;

        publicationStatus = 503;
        const duringOutage = consumerScreen = await renderScreen(<DiscussionMessageContent message={reopened} serverId={serverId}
            accountLifetime={accountLifetime} profile="transcript" />);
        await waitForHomeGovernance(() => {
            expect(catalogReads).toHaveLength(4);
            expect(duringOutage.root.findAllByType(MediaPicture).map(({ props }) => props))
                .toContainEqual(expect.objectContaining(postedSticker));
        });
        await duringOutage.unmount();
        consumerScreen = null;

        publicationStatus = 404;
        const withdrawn = consumerScreen = await renderScreen(<DiscussionMessageContent message={reopened} serverId={serverId}
            accountLifetime={accountLifetime} profile="transcript" />);
        await waitForHomeGovernance(() => expect(catalogReads).toHaveLength(5));
        await flushHookEffects();
        expect(withdrawn.getTextContent()).toContain(`:${pack.items[0]!.label}:`);
        expect(withdrawn.root.findAllByType(MediaPicture)).toHaveLength(0);
        expect(homes.requests.slice(requestsBeforeReopen).filter(({ method, path }) =>
            method !== 'GET' && (path.startsWith('/v1/artifacts') || path.startsWith('/v1/discussions')),
        )).toEqual([]);
    } finally {
        await consumerScreen?.unmount();
        if (producerMounted) await producerScreen.unmount();
    }
});

it('keeps the transcript and its page out of a redraw while the person types a message', async () => {
    const { serverId } = await prepareLongDiscussion();
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(counters.size).toBeGreaterThan(0));
    await flushHookEffects();
    const input = (): React.ComponentProps<typeof AgentInput> => screen.root.findByType(AgentInput).props;
    const listProps = transcriptList.state?.props;
    expect(listProps).toBeTruthy();
    for (const text of ['D', 'Dr', 'Dra', 'Draft']) await act(async () => { input().onChangeText?.(text); });
    await flushHookEffects();
    expect(input().value).toBe('Draft');
    // Each keystroke belongs to the composer; the transcript list receives no new props.
    expect(transcriptList.state?.props).toBe(listProps);
    await screen.unmount();
});

it('retries an unavailable roster through the mounted acquisition owner, not through another query', async () => {
    const { serverId, roster } = await prepareLongDiscussion();
    const path = '/v1/discussions/committed-thread/participants';
    let unavailable = true;
    homes.answer(serverId, `GET ${path}`, { select: () => unavailable
        ? { status: 503, body: { error: 'unavailable' } } : { body: roster } });
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    await flushHookEffects();
    const starts = homes.requestsFor(path).length;
    const rows = await discussionSuggestions(screen)('@person', new AbortController().signal);
    const retry = rows.find(row => row.listStatus?.kind === 'retry')?.listStatus;
    expect(retry?.kind).toBe('retry');
    expect(homes.requestsFor(path)).toHaveLength(starts + 1);
    unavailable = false;
    await act(async () => { if (retry?.kind === 'retry') retry.retry(); });
    await flushHookEffects();
    const refreshed = await discussionSuggestions(screen)('@person', new AbortController().signal);
    expect(refreshed.some(row => row.label === 'Person 0')).toBe(true);
    expect(homes.requestsFor(path)).toHaveLength(starts + 2);
});

it('advances a visible message age without rerendering its message body', async () => {
    const { serverId, fixture } = await prepareLongDiscussion();
    // The shared age clock aligns minute labels to wall-clock boundaries.
    const now = Math.ceil(Date.now() / 60_000) * 60_000;
    fixture.messages[0] = { ...fixture.messages[0]!, createdAt: now - 61_000 };
    vi.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const screen = await renderScreen(<AppPaneProvider><SurfaceStateSizeProvider size="pane">
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active />
    </SurfaceStateSizeProvider></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.findHostByTestId('session-discussion-message-timestamp-committed-root')?.props.children).toBe('1m'));
    await flushHookEffects();
    const body = counters.get('session-discussion-message-group-start-committed-root');
    expect(body).toBeDefined();
    body?.reset();
    const clockFires = vi.fn();
    const unsubscribe = sessionListRuntimeClock.subscribe(clockFires);
    const idleStart = homes.requests.length;
    try {
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        const idleRequests = homes.requests.slice(idleStart).map(request => request.path);
        console.info('Discussion visible age boundary cost', { clockFires: clockFires.mock.calls.length, body: body?.read(), idleRequests });
        expect(screen.findHostByTestId('session-discussion-message-timestamp-committed-root')?.props.children).toBe('2m');
        expect(body?.read()).toEqual({ renders: 0, commits: 0 });
        expect(clockFires).toHaveBeenCalledTimes(1);
        expect(idleRequests.filter(path => path.startsWith('/v1/discussions'))).toHaveLength(0);
        await screen.unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(clockFires).toHaveBeenCalledTimes(1);
    } finally { unsubscribe(); }
});

it.each([
    { kind: 'blank composer', edit: null },
    { kind: 'edited question', edit: 'A different question' },
])('retries a refused Discussion Start with a $kind', async ({ edit }) => {
    const { DiscussionWorkflowStartDetails } = await import('./DiscussionWorkflowStartDetails');
    const { WorkflowStartDetailsBody, createWorkflowStartDetailsTab } = await import('@/components/workflows/run/WorkflowStartDetails');
    const { useWorkflowComposerStart } = await import('@/components/workflows/run/useWorkflowComposerStart');
    const { serverId, fixture, accountLifetime, repository } = await prepareLongDiscussion();
    const discussion = { serverId, discussionId: 'committed-thread' };
    const address = { kind: 'discussion' as const, discussionId: discussion.discussionId };
    writeDiscussionSessionDraft({ scope: accountLifetime.scope, address, patch: { text: '' } });
    const tab = { ...createWorkflowStartDetailsTab({ kind: 'catalog', workflow: 'builtin:plan-with-a-panel' }, 'Panel',
        { kind: 'discussion', discussion }), isPinned: true, isPreview: false };
    const scope = { kind: 'global' as const };
    const screen = await renderScreen(<DiscussionWorkflowStartDetails input={{ tab, active: true, scope, region: 'details', callbacks: {},
        descriptor: { surfaceId: 'discussion-workflow-start', resourceKey: tab.key, scope, region: 'details', status: 'available' } }} />);
    await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStartDetailsBody)).toHaveLength(1));
    const body: React.ComponentProps<typeof WorkflowStartDetailsBody> = screen.root.findByType(WorkflowStartDetailsBody).props;
    expect(body.retainedDraft).toBe('');
    const start = await renderHook(() => useWorkflowComposerStart({ accountLifetime, intentKey: tab.key, project: { machineId: 'machine-1', directory: '/repo' },
        prepareOrigin: body.prepareOrigin, onStarted: () => undefined }));
    const definition = createWorkflowDefinitionFixture({ inputs: [], blocks: [{ kind: 'wait', id: 'wait',
        document: { text: 'Continue when ready', references: [], attachments: [] } }] });
    await act(async () => { start.getCurrent().start({ id: 'wait-pattern', name: 'Pause for thought', description: '', definition,
        source: { kind: 'saved', definitionId: 'wait-pattern', revision: { headerVersion: 1, bodyVersion: 1 } } }, { retainedDraft: '' }); });
    await act(async () => { writeDiscussionSessionDraft({ scope: accountLifetime.scope, address, patch: { text: 'A fresh question' } }); });
    // The Discussion's own composer stays mounted beside the review: it settles the observed question and clears its draft.
    const { useDiscussionDraft } = await import('./useDiscussionDraft');
    const { useDiscussionPost } = await import('./useDiscussionPost');
    const { useDiscussionRepositorySnapshot } = await import('@/sync/ops/discussions/useDiscussionRepositorySnapshot');
    const composer = await renderHook(() => {
        const draft = useDiscussionDraft({ scope: accountLifetime.scope, address });
        const { mutations, threads } = useDiscussionRepositorySnapshot(repository);
        useDiscussionPost({ scope: accountLifetime.scope, discussionId: discussion.discussionId, repository, mutations,
            messages: threads[discussion.discussionId]?.messages ?? [], draft, draftAddress: address, canPost: true,
            recipientSelection: { prepareContent: content => content } });
        return draft;
    });
    const postsBefore = homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST').length;
    await act(async () => { start.getCurrent().composerProps!.onRun(undefined); });
    await vi.waitFor(() => expect(fixture.messages.some(message => message.localId?.startsWith('workflow-run:')
        && JSON.stringify(message.content).includes('A fresh question'))).toBe(true));
    expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST')).toHaveLength(postsBefore + 1);
    await vi.waitFor(() => expect(repository.getSnapshot().mutations).toEqual({}));
    expect(composer.getCurrent().text).toBe('');
    await vi.waitFor(() => expect(start.getCurrent().composerProps?.startProblem).toBeTruthy());
    const refusal = start.getCurrent().composerProps?.startProblem;

    if (edit !== null) {
        await act(async () => { writeDiscussionSessionDraft({ scope: accountLifetime.scope, address, patch: { text: edit } }); });
    }
    await act(async () => { start.getCurrent().composerProps!.onRun(undefined); });
    await flushHookEffects();
    await vi.waitFor(() => expect(start.getCurrent().composerProps?.startProblem).toBeTruthy());
    const expectedQuestions = edit === null ? ['A fresh question'] : ['A fresh question', edit];
    expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST'))
        .toHaveLength(postsBefore + expectedQuestions.length);
    expect(fixture.messages.filter(message => message.localId?.startsWith('workflow-run:')).map(message => message.content))
        .toEqual(expectedQuestions.map(text => ({ t: 'plain', v: { v: 1, parts: [{ t: 'text', text }] } })));
    expect(start.getCurrent().composerProps?.startProblem?.message).toBe(refusal?.message);
    expect(refusal?.message).toContain('Question posted. Start failed.');
    await composer.unmount();
    await start.unmount();
    await screen.unmount();
});

it.each([false, true])('starts one Run with its committed question after an uncertain first press (edited=%s)', async changed => {
    const { DiscussionWorkflowStartDetails } = await import('./DiscussionWorkflowStartDetails');
    const { WorkflowStartDetailsBody, createWorkflowStartDetailsTab } = await import('@/components/workflows/run/WorkflowStartDetails');
    const { useWorkflowComposerStart } = await import('@/components/workflows/run/useWorkflowComposerStart');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { WORKFLOW_RUN_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { WorkflowRunStartRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { storage } = await import('@/sync/domains/state/storage');
    const { serverId, fixture, accountLifetime } = await prepareLongDiscussion(undefined, {
        losePost: changed ? true : 'before-commit',
        signedInActions: true,
    });
    const discussion = { serverId, discussionId: 'committed-thread' };
    const path = '/v1/discussions/committed-thread/messages';
    let revealQuestions = false;
    const questions = () => fixture.messages.filter(message => message.localId?.startsWith('workflow-run:'));
    homes.answer(serverId, `GET ${path}`, { select: () => ({ body: {
        messages: revealQuestions ? fixture.messages : fixture.messages.filter(message => !message.localId?.startsWith('workflow-run:')),
        hasMoreOlder: false, messageSeq: fixture.messages.length,
    } }) });
    const admitted = vi.fn();
    const runs: Array<ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>> = [];
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        actionId: WORKFLOW_RUN_START_ACTION_ID_V1, machineId: 'machine-1', tokenEpoch: 0,
        execute(input) {
            const run = WorkflowRunStartRequestV1Schema.parse(input);
            runs.push(run);
            return { admission: 'created', run: createWorkflowRunSummaryFixture({
                id: run.runId, ownerAccountId: 'alice', origin: { kind: 'direct' },
            }) };
        },
    });
    const { machines, machineListByServerId, settings } = storage.getState();
    const machine = createMachineFixture({ id: boundary.machine.id, activeAt: Date.now(), access: boundary.machine.access });
    storage.setState({
        machines: { ...machines, [machine.id]: machine },
        machineListByServerId: { ...machineListByServerId, [serverId]: [machine] },
        settings: { ...settings, experiments: true, featureToggles: { ...settings.featureToggles, automations: true } },
    });
    const tab = { ...createWorkflowStartDetailsTab({ kind: 'catalog', workflow: 'builtin:plan-with-a-panel' }, 'Panel',
        { kind: 'discussion', discussion }), isPinned: true, isPreview: false };
    const scope = { kind: 'global' as const };
    const screen = await renderScreen(<DiscussionWorkflowStartDetails input={{ tab, active: true, scope, region: 'details', callbacks: {},
        descriptor: { surfaceId: 'discussion-workflow-start', resourceKey: tab.key, scope, region: 'details', status: 'available' } }} />);
    await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStartDetailsBody)).toHaveLength(1));
    const body: React.ComponentProps<typeof WorkflowStartDetailsBody> = screen.root.findByType(WorkflowStartDetailsBody).props;
    const start = await renderHook(() => useWorkflowComposerStart({ accountLifetime, intentKey: tab.key, project: { machineId: 'machine-1', directory: '/repo' },
        prepareOrigin: body.prepareOrigin, onStarted: admitted }));
    const definition = createWorkflowDefinitionFixture({
        inputs: [{ name: 'question', valueType: 'string', required: true }],
        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Wait', references: [], attachments: [] } }],
    });
    const first = 'What should we ship?';
    const second = changed ? 'What should we fix?' : first;
    try {
        await act(async () => { start.getCurrent().start({ id: 'wait-pattern', name: 'Pause for thought', description: '', definition,
            source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' } }, { retainedDraft: first }); });
        await act(async () => { start.getCurrent().composerProps!.onRun({ question: first }); });
        await vi.waitFor(() => expect(start.getCurrent().composerProps?.startProblem).toBeTruthy());
        const posts = () => homes.requestsFor(path).filter(request => request.method === 'POST').map(request => request.input);
        expect(posts()).toHaveLength(1);
        expect(questions()).toHaveLength(changed ? 1 : 0);
        expect(runs).toEqual([]);

        revealQuestions = true;
        await act(async () => { start.getCurrent().composerProps!.onRun({ question: second }); });
        await vi.waitFor(() => expect(posts()).toHaveLength(2));
        await vi.waitFor(() => expect(admitted, JSON.stringify({
            problem: start.getCurrent().composerProps?.startProblem,
            requests: homes.requests.filter(entry => entry.serverId === serverId && (entry.path.includes('/actions/') || entry.path.includes('/machines')))
                .map(entry => [entry.method, entry.path]),
        })).toHaveBeenCalledTimes(1));
        expect(questions()).toHaveLength(changed ? 2 : 1);
        if (!changed) expect(posts()[1]).toEqual(posts()[0]);
        const question = questions().at(-1)!;
        expect(question.content).toEqual({ t: 'plain', v: { v: 1, parts: [{ t: 'text', text: second }] } });
        expect(runs).toHaveLength(1);
        expect(question.localId).toBe(`workflow-run:${runs[0].runId}`);
        expect(runs[0]).toMatchObject({ inputs: { question: second },
            origin: { kind: 'discussion', discussion, addressingMessageId: question.id } });
    } finally {
        await start.unmount();
        await screen.unmount();
        storage.setState({ machines, machineListByServerId, settings });
    }
});

it('keeps accepted Workflow invitations when another Session is refused and retries the same question', async () => {
    const { DiscussionWorkflowStartDetails } = await import('./DiscussionWorkflowStartDetails');
    const { WorkflowStartDetailsBody, createWorkflowStartDetailsTab } = await import('@/components/workflows/run/WorkflowStartDetails');
    const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
    const { t } = await import('@/text');
    const { storage } = await import('@/sync/domains/state/storage');
    const { serverId, roster, setRoster, client } = await prepareLongDiscussion();
    const invitePath = '/v1/discussions/committed-thread/participants/invite';
    const messagesPath = '/v1/discussions/committed-thread/messages';
    await act(async () => { storage.getState().applySessions(['one', 'two'].map(sessionId => createSessionFixture({ id: sessionId, serverId,
        metadata: { path: '/repo', host: 'box', machineId: 'machine', flavor: 'codex', homeDir: '/home/a',
            summary: { text: sessionId === 'one' ? 'First reviewer' : 'Second reviewer', updatedAt: 1 } } }))); });
    const participants = [...roster.participants];
    const invited: unknown[] = [];
    let secondAllowed = false;
    homes.answer(serverId, `POST ${invitePath}`, { select: body => {
        invited.push(body);
        const participant = (body as { participant: { kind: 'session'; sessionId: string } }).participant;
        if (participant.sessionId === 'two' && !secondAllowed) return { status: 403, body: { error: 'discussion_access_forbidden' } };
        const changed = !participants.some(entry => entry.participant.kind === 'session' && entry.participant.sessionId === participant.sessionId);
        if (changed) {
            participants.push({ participant, answerPolicy: 'when_addressed', createdAt: 1 });
            setRoster({ ...roster, participants: [...participants] });
        }
        return { body: { discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed } };
    } });
    const tab = { ...createWorkflowStartDetailsTab({ kind: 'catalog', workflow: 'builtin:fresh-opinions' }, 'Fresh opinions',
        { kind: 'discussion', discussion: { serverId, discussionId: 'committed-thread' } }), isPinned: true, isPreview: false };
    const scope = { kind: 'global' as const };
    const screen = await renderScreen(<DiscussionWorkflowStartDetails input={{ tab, active: true, scope, region: 'details', callbacks: {},
        descriptor: { surfaceId: 'discussion-workflow-start', resourceKey: tab.key, scope, region: 'details', status: 'available' } }} />);
    await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStartDetailsBody)).toHaveLength(1));
    const { prepareOrigin }: React.ComponentProps<typeof WorkflowStartDetailsBody> = screen.root.findByType(WorkflowStartDetailsBody).props;
    const posts = () => homes.requestsFor(messagesPath).filter(request => request.method === 'POST');
    const postsBefore = posts().length;
    const session = (sessionId: string) => ({ kind: 'session', session: { serverId, sessionId } });
    const request = { runId: 'chosen-sessions', retainedDraft: '', submittedDraft: 'Which one?',
        inputs: { question: 'Which one?', participants: [session('one'), session('two')], synthesizer: session('one'), synthesis: true } };
    let failure: unknown;
    await act(async () => { await prepareOrigin!(request).catch(error => { failure = error; }); });
    const selection = [
        { participant: { kind: 'session', sessionId: 'one' } }, { participant: { kind: 'session', sessionId: 'two' } }];
    expect(invited).toEqual(selection);
    expect(posts()).toHaveLength(postsBefore);
    await expect(client.participants('committed-thread')).resolves.toMatchObject({
        kind: 'succeeded', value: { participants: [{ participant: selection[0]!.participant }] },
    });
    secondAllowed = true;
    await act(async () => { await expect(prepareOrigin!(request)).resolves.toMatchObject({ kind: 'discussion' }); });
    expect(invited).toEqual([...selection, ...selection]);
    expect(posts()).toHaveLength(postsBefore + 1);
    expect(participants.map(entry => entry.participant)).toEqual(selection.map(entry => entry.participant));
    expect(failure).toMatchObject({ rawCode: 'discussion_access_forbidden' });
    expect(resolveWorkflowProblemPresentation(failure)).toMatchObject({
        message: t('session.collaboration.discussion.invite.sessionRefused', { name: 'Second reviewer' }), repair: 'none',
    });
    await screen.unmount();
});

it.each([false, true])('reveals the original Session composer after a Discussion selection handoff (standalone=%s)', async standaloneSurface => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { router } = await import('expo-router');
    const { TranscriptSelectionToolbar } = await import('@/components/sessions/transcript/messageSelection/TranscriptSelectionToolbar');
    const { getSessionComposerDraftSnapshot, readSessionDiscussionSelectionSourceFromDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { buildScopedSessionRouteHref } = await import('@/hooks/session/sessionRouteServerScope');
    const { serverId, fixture, repository, accountLifetime } = await prepareLongDiscussion();
    const stored = fixture.stored();
    if (!stored) throw new Error('Expected the created Discussion boundary record');
    stored.discussion.anchor = { kind: 'session', sessionId: 'origin-session' };
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }}
        active standaloneSurface={standaloneSurface} hostSessionAddress={standaloneSurface ? undefined : { serverId, sessionId: 'origin-session' }} /></AppPaneProvider>);
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    await act(async () => { storage.getState().applySessions([createSessionFixture({ id: 'origin-session', serverId })]); });
    const toolbar = () => screen.root.findByType(TranscriptSelectionToolbar);
    await vi.waitFor(() => expect(toolbar().props.sendToSessionEnabled).toBe(true));
    const { selectableMessagesInOrder, onSendToSession } = toolbar().props;
    if (!onSendToSession) throw new Error('Expected the selection handoff');
    const selected = selectableMessagesInOrder.slice(0, 1);
    await act(async () => { await onSendToSession(selected); });
    const target = { kind: 'session' as const, sessionId: 'origin-session' };
    expect(getSessionComposerDraftSnapshot(accountLifetime.scope, target)?.composer?.text.value).toContain('Root');
    expect(readSessionDiscussionSelectionSourceFromDraft(getSessionDraftSnapshot(accountLifetime.scope, target)?.document)).toMatchObject({
        serverId, discussionId: 'committed-thread', messageIds: ['committed-root'],
    });
    if (standaloneSurface) expect(router.replace).toHaveBeenCalledWith(buildScopedSessionRouteHref({ serverId, sessionId: 'origin-session' }));
    else expect(router.replace).not.toHaveBeenCalled();
    await screen.unmount();
});

it('opens a Discussion selection conversation in its original Session and Home', async () => {
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { SessionInteractiveExecutionRunDraftView } = await import('@/components/sessions/runs/launcher/SessionInteractiveExecutionRunDraftView');
    const { createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab } = await import('@/components/sessions/runs/launcher/executionRunLauncherModel');
    const { serverId, accountLifetime } = await prepareLongDiscussion();
    const source = { kind: 'discussion' as const, serverId, discussionId: 'committed-thread',
        messageIds: ['selected-message'], draftCorrelationId: 'selection-draft' };
    const tab = createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab({
        source, sessionId: 'origin-session', initialText: 'Investigate selected evidence',
    });
    const paneRef: { current: ReturnType<typeof useAppPaneScope> | null } = { current: null };
    function ObservePane() {
        paneRef.current = useAppPaneScope('discussion:committed-thread');
        return null;
    }
    const screen = await renderScreen(<AppPaneProvider><DiscussionPaneHost discussionId="committed-thread" scope={accountLifetime.scope} main={<ObservePane />} /></AppPaneProvider>);
    await act(async () => paneRef.current!.openDetailsTab(tab, { intent: 'preview', start: true }));
    await vi.waitFor(() => expect(screen.root.findAllByType(Reflect.get(SessionInteractiveExecutionRunDraftView, 'type'))).toHaveLength(1));
    expect(screen.root.findByType(Reflect.get(SessionInteractiveExecutionRunDraftView, 'type')).props).toMatchObject({
        sessionId: 'origin-session', serverId, initialText: 'Investigate selected evidence', launchOrigin: source,
    });
    await screen.unmount();
});

it.each([
    { losePost: false, removeMention: false, askedByPattern: false },
    { losePost: true, removeMention: true, askedByPattern: false },
    { losePost: true, removeMention: true, askedByPattern: false, delayObservation: true },
    { losePost: false, removeMention: false, askedByPattern: true },
    { losePost: false, removeMention: false, askedByPattern: true, edited: true },
])('lets mounted Workflow Start commit its reviewed question (lost response=$losePost, delayed observation=$delayObservation, mention removed=$removeMention, asked by the pattern=$askedByPattern, edited=$edited)', async ({ losePost, removeMention, askedByPattern, edited, delayObservation }) => {
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { WorkflowStartDetailsBody, createWorkflowStartDetailsTab } = await import('@/components/workflows/run/WorkflowStartDetails');
    const { discussionWorkflowRunListFilterId, workflowRunListWindowStoreKey } = await import('@/sync/store/domains/workflowRuns');
    const { serverId, repository, fixture, accountLifetime, roster, setRoster } = await prepareLongDiscussion(undefined, { losePost });
    setRoster({ ...roster, participants: [{ participant: { kind: 'session', sessionId: 'reviewer-session' },
        answerPolicy: 'when_addressed', createdAt: 1 }] });
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', {
        body: { discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed: false } });
    const discussion = { serverId, discussionId: 'committed-thread' };
    const address = { kind: 'discussion' as const, discussionId: discussion.discussionId };
    const inputs = askedByPattern
        ? { participants: [{ kind: 'session', session: { serverId, sessionId: 'reviewer-session' } }] } : undefined;
    const addressed = !removeMention && !askedByPattern;
    const mention = { kind: 'happier.session', ref: 'session:reviewer-session',
        label: 'Reviewer', tokenText: '@Reviewer', start: 0, end: 9 };
    const person = { kind: 'happier.account', ref: 'account:alice',
        label: 'Alice', tokenText: '[Alice](happier-ref:account:alice)', start: 10, end: 44 };
    const retainedDraft = askedByPattern ? `@Reviewer ${person.tokenText} What should we ship?` : '@Reviewer What should we ship?';
    const submittedDraft = removeMention ? 'What should we ship?'
        : edited ? `Please, ${retainedDraft} Today?` : retainedDraft;
    writeDiscussionSessionDraft({ scope: accountLifetime.scope, address,
        patch: { text: retainedDraft, mentions: askedByPattern ? [mention, person] : [mention] } });
    const tab = { ...createWorkflowStartDetailsTab({ kind: 'catalog', workflow: 'builtin:plan-with-a-panel' }, 'Panel',
        { kind: 'discussion', discussion }), isPinned: true, isPreview: false };
    const paneRef: { current: ReturnType<typeof useAppPaneScope> | null } = { current: null };
    function ObservePane() {
        paneRef.current = useAppPaneScope('discussion:committed-thread');
        return null;
    }
    const screen = await renderScreen(<AppPaneProvider><DiscussionPaneHost discussionId="committed-thread" main={<ObservePane />} /></AppPaneProvider>);
    await act(async () => paneRef.current!.openDetailsTab(tab, { intent: 'pinned', start: true }));
    await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStartDetailsBody)).toHaveLength(1));
    const body: React.ComponentProps<typeof WorkflowStartDetailsBody> = screen.root.findByType(WorkflowStartDetailsBody).props;
    expect(body.retainedDraft).toBe(retainedDraft);
    // The thread remains editable while Start reviews its retained question.
    await act(async () => { writeDiscussionSessionDraft({ scope: accountLifetime.scope, address,
        patch: { text: 'Next unsent question', mentions: [] } }); });
    expect(fixture.messages.filter(message => message.localId === 'workflow-run:workflow-question')).toHaveLength(0);
    const before = homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST').length;
    let origin: Awaited<ReturnType<NonNullable<typeof body.prepareOrigin>>> | undefined;
    const start = () => body.prepareOrigin!({ runId: 'workflow-question', inputs, retainedDraft, submittedDraft });
    if (delayObservation) {
        let visible = false;
        const questionId = 'workflow-run:workflow-question';
        homes.answer(serverId, 'GET /v1/discussions/committed-thread/messages', { select: () => ({ body: {
            messages: fixture.messages.filter(message => visible || message.localId !== questionId),
            hasMoreOlder: false, messageSeq: fixture.messages.length,
        } }) });
        let failure: unknown;
        void start().catch(error => { failure = error; });
        try {
            await vi.waitFor(() => expect(failure).toMatchObject({ rawCode: 'outcome_unknown' }));
            expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST')).toHaveLength(before + 1);
            visible = true;
        } catch (error) {
            await screen.unmount();
            throw error;
        }
    }
    await act(async () => {
        origin = await start();
    });
    const committed = fixture.messages.find(message => message.localId === 'workflow-run:workflow-question');
    expect(committed?.content).toEqual({ t: 'plain', v: { v: 1, parts: askedByPattern
        ? [{ t: 'text', text: edited ? 'Please, @Reviewer ' : '@Reviewer ' }, { t: 'mention', participant: { kind: 'account', accountId: 'alice' } },
            { t: 'text', text: edited ? ' What should we ship? Today?' : ' What should we ship?' }]
        : !addressed ? [{ t: 'text', text: submittedDraft }]
        : [{ t: 'mention', participant: { kind: 'session', sessionId: 'reviewer-session' } },
            { t: 'text', text: ' What should we ship?' }] } });
    const posted = homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST').at(-1)?.input;
    if (addressed) expect(posted).toMatchObject({ mentionedSessionIds: ['reviewer-session'] });
    else expect(posted).toMatchObject({ mentionedSessionIds: [] });
    expect(origin).toEqual({ kind: 'discussion', discussion, addressingMessageId: committed!.id });
    expect(repository.getSnapshot().mutations['workflow-run:workflow-question']?.draftSubmission).toMatchObject({ scope: accountLifetime.scope, address });
    const { useDiscussionDraft } = await import('./useDiscussionDraft');
    const { useDiscussionPost } = await import('./useDiscussionPost');
    const { useDiscussionRepositorySnapshot } = await import('@/sync/ops/discussions/useDiscussionRepositorySnapshot');
    const draft = await renderHook(() => {
        const draft = useDiscussionDraft({ scope: accountLifetime.scope, address });
        const { mutations, threads } = useDiscussionRepositorySnapshot(repository);
        useDiscussionPost({ scope: accountLifetime.scope, discussionId: discussion.discussionId, repository, mutations,
            messages: threads[discussion.discussionId]?.messages ?? [], draft, draftAddress: address, canPost: true,
            recipientSelection: { prepareContent: content => content } });
        return draft;
    });
    await vi.waitFor(() => expect(repository.getSnapshot().mutations).toEqual({}));
    expect(draft.getCurrent().text).toBe('Next unsent question');
    expect(draft.getCurrent().submitted).toBeNull();
    if (!removeMention) {
        await act(async () => {
            await expect(body.prepareOrigin!({ runId: 'retry-workflow-question', inputs,
                retainedDraft, submittedDraft, previousOrigin: origin })).resolves.toEqual(origin);
        });
    }
    expect(fixture.messages.filter(message => message.localId === 'workflow-run:workflow-question')).toHaveLength(1);
    expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST'))
        .toHaveLength(before + (delayObservation ? 2 : 1));
    await draft.unmount();
    const run = createWorkflowRunSummaryFixture({ id: 'workflow-question', ownerAccountId: 'alice', origin: {
        kind: 'direct', discussion: { discussion, messageId: committed!.id, throughSeq: committed!.seq },
    } });
    await act(async () => body.onStarted({ admission: 'created', run }, serverId, createWorkflowDefinitionFixture()));
    expect(paneRef.current!.scopeState?.details.tabs).toEqual([expect.objectContaining({
        resource: { kind: 'workflowRunPeek', serverId, runId: run.id } })]);
    const windowId = workflowRunListWindowStoreKey(discussionWorkflowRunListFilterId(discussion.discussionId), accountLifetime.scope);
    const { getStorage } = await import('@/sync/domains/state/storage');
    expect(getStorage().getState().workflowRunListWindows[windowId]?.runIds).toContain(run.id);
    await screen.unmount();
    // The committed composer question and acknowledged Run outlive this process's
    // projection. Reopen without any retained id and before its first reply.
    expect(committed!.producerV1).toBeNull();
    getStorage().setState({ workflowRunsById: {}, workflowRunListWindows: {}, workflowRunInvocationsByRunId: {} });
    const coldRows = await createWorkflowRunListStorageFixture({ definition: createWorkflowDefinitionFixture({ blocks: [{
        kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' },
    }] }), runs: [run] });
    homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: body => {
        expect(body).toMatchObject({ operation: 'list' });
        return { body: coldRows };
    } });
    const { useDiscussionManagedWorkflowRuns } = await import('./useDiscussionManagedWorkflowRuns');
    const reloaded = await renderHook(() => useDiscussionManagedWorkflowRuns({ discussion, accountLifetime }));
    await flushHookEffects({ cycles: 40 });
    expect(reloaded.getCurrent().runs.map(value => value.id)).toEqual([run.id]);
    await reloaded.unmount();
});

it.each([
    { text: '', refusal: null, code: 'discussion_invalid_content' },
    { text: 'A question', refusal: 'discussion_invalid_mention', code: 'discussion_invalid_mention' },
    { text: '@Reviewer Can you check this?', refusal: null, code: 'outcome_unknown' },
])('preserves the Discussion cause before Workflow admission ($code)', async ({ text, refusal, code }) => {
    const { DiscussionWorkflowStartDetails } = await import('./DiscussionWorkflowStartDetails');
    const { WorkflowStartDetailsBody, createWorkflowStartDetailsTab } = await import('@/components/workflows/run/WorkflowStartDetails');
    const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
    const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
    const { discussionFailureLabel } = await import('./discussionFailureLabel');
    const { serverId, roster, setRoster, accountLifetime } = await prepareLongDiscussion();
    if (code === 'outcome_unknown') {
        const { buildDiscussionModelSlotMentionPayload } = await import('./discussionComposerDocument');
        const { DiscussionModelParticipantV1Schema } = await import('@happier-dev/protocol/discussions/participants');
        setRoster({ ...roster, participants: [DiscussionModelParticipantV1Schema.parse({
            participant: { kind: 'model', participantSlotId: 'reviewer-slot' }, sessionId: null,
            launch: { executionTarget: { serverId, machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agents', localId: 'reviewer' } } },
            answerPolicy: 'when_addressed', createdAt: 1,
        })] });
        writeDiscussionSessionDraft({ scope: accountLifetime.scope, address: { kind: 'discussion', discussionId: 'committed-thread' },
            patch: { text, mentions: [{ ...buildDiscussionModelSlotMentionPayload('reviewer-slot', 'Reviewer'),
                tokenText: '@Reviewer', start: 0, end: 9 }] } });
        homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { dispatchThenFail: true });
    }
    if (refusal) homes.answer(serverId, 'POST /v1/discussions/committed-thread/messages', {
        select: () => ({ status: 400, body: { error: refusal } }),
    });
    const tab = { ...createWorkflowStartDetailsTab({ kind: 'catalog', workflow: 'builtin:plan-with-a-panel' }, 'Panel',
        { kind: 'discussion', discussion: { serverId, discussionId: 'committed-thread' } }), isPinned: true, isPreview: false };
    const scope = { kind: 'global' as const };
    const screen = await renderScreen(<DiscussionWorkflowStartDetails input={{ tab, active: true, scope, region: 'details', callbacks: {},
        descriptor: { surfaceId: 'discussion-workflow-start', resourceKey: tab.key, scope, region: 'details', status: 'available' } }} />);
    await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStartDetailsBody)).toHaveLength(1));
    const body: React.ComponentProps<typeof WorkflowStartDetailsBody> = screen.root.findByType(WorkflowStartDetailsBody).props;
    let failure: unknown;
    await act(async () => {
        try { await body.prepareOrigin!({ runId: 'workflow-refused-question', inputs: undefined, retainedDraft: text, submittedDraft: text }); }
        catch (error) { failure = error; }
    });
    expect(failure).toBeInstanceOf(WorkflowActionError);
    expect(failure).toMatchObject({ rawCode: code });
    expect(resolveWorkflowProblemPresentation(failure)).toMatchObject({ message: discussionFailureLabel(code), repair: 'none' });
    if (!refusal) expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST')).toHaveLength(0);
    await screen.unmount();
});

it('keeps the current Discussion post attempt in custody while Workflow Start is open', async () => {
    const { DiscussionWorkflowStartDetails } = await import('./DiscussionWorkflowStartDetails');
    const { WorkflowStartDetailsBody, createWorkflowStartDetailsTab } = await import('@/components/workflows/run/WorkflowStartDetails');
    const { useDiscussionDraft } = await import('./useDiscussionDraft');
    const { serverId, repository, fixture, accountLifetime } = await prepareLongDiscussion();
    const discussion = { serverId, discussionId: 'committed-thread' };
    const address = { kind: 'discussion' as const, discussionId: discussion.discussionId };
    const tab = { ...createWorkflowStartDetailsTab({ kind: 'catalog', workflow: 'builtin:plan-with-a-panel' }, 'Panel',
        { kind: 'discussion', discussion }), isPinned: true, isPreview: false };
    const scope = { kind: 'global' as const };
    const screen = await renderScreen(<DiscussionWorkflowStartDetails input={{ tab, active: true, scope, region: 'details', callbacks: {},
        descriptor: { surfaceId: 'discussion-workflow-start', resourceKey: tab.key, scope, region: 'details', status: 'available' } }} />);
    await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStartDetailsBody)).toHaveLength(1));
    const draft = await renderHook(() => useDiscussionDraft({ scope: accountLifetime.scope, address }));
    const requested = createDeferred<void>();
    const release = createDeferred<void>();
    const { DiscussionPostRequestV1Schema } = await import('@happier-dev/protocol/discussions/api');
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/messages', { select: async input => {
        const request = DiscussionPostRequestV1Schema.parse(input);
        if (request.localId === 'ordinary-post') { requested.resolve(); await release.promise; }
        const message = { ...fixture.messages[0]!, id: `committed-${request.localId}`, localId: request.localId,
            seq: fixture.messages.length + 1, content: request.content };
        return { body: { message, messageSeq: message.seq } };
    } });
    let ordinaryPost: ReturnType<typeof repository.post>;
    await act(async () => {
        ordinaryPost = repository.post({ discussionId: discussion.discussionId, localId: 'ordinary-post',
            content: { v: 1, parts: [{ t: 'text', text: 'Ordinary question' }] }, draftSubmission: draft.getCurrent().captureSubmittedCurrentness() });
        await requested.promise;
    });
    const before = homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST').length;
    const body: React.ComponentProps<typeof WorkflowStartDetailsBody> = screen.root.findByType(WorkflowStartDetailsBody).props;
    try {
        await act(async () => {
            await expect(body.prepareOrigin!({ runId: 'competing-workflow', inputs: undefined, retainedDraft: '', submittedDraft: 'Workflow question' })).rejects.toThrow('discussion_post_unavailable');
        });
        expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(request => request.method === 'POST')).toHaveLength(before);
        expect(repository.getSnapshot().mutations['ordinary-post']).toBeDefined();
        expect(repository.getSnapshot().mutations['workflow-run:competing-workflow']).toBeUndefined();
    } finally { await act(async () => { release.resolve(); await ordinaryPost!; }); }
    await draft.unmount();
    await screen.unmount();
});

it('replaces a dismissable refused Discussion post with the reviewed Workflow question', async () => {
    const { DiscussionWorkflowStartDetails } = await import('./DiscussionWorkflowStartDetails');
    const { WorkflowStartDetailsBody, createWorkflowStartDetailsTab } = await import('@/components/workflows/run/WorkflowStartDetails');
    const { useDiscussionDraft } = await import('./useDiscussionDraft');
    const { DiscussionPostRequestV1Schema } = await import('@happier-dev/protocol/discussions/api');
    const { serverId, repository, fixture, accountLifetime } = await prepareLongDiscussion();
    const discussion = { serverId, discussionId: 'committed-thread' };
    const address = { kind: 'discussion' as const, discussionId: discussion.discussionId };
    writeDiscussionSessionDraft({ scope: accountLifetime.scope, address, patch: { text: 'Retained question' } });
    const draft = await renderHook(() => useDiscussionDraft({ scope: accountLifetime.scope, address }));
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/messages', { select: input => {
        const request = DiscussionPostRequestV1Schema.parse(input);
        if (request.localId === 'refused-question') return { status: 400, body: { error: 'discussion_invalid_mention' } };
        const message = { ...fixture.messages[0]!, id: `committed-${request.localId}`, localId: request.localId,
            seq: fixture.messages.length + 1, content: request.content };
        return { body: { message, messageSeq: message.seq } };
    } });
    const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Refused question' }] };
    await act(async () => {
        const draftSubmission = draft.getCurrent().captureSubmittedCurrentness({ kind: 'post', discussionId: discussion.discussionId,
            localId: 'refused-question' }, { content });
        await repository.post({ discussionId: discussion.discussionId, localId: 'refused-question', content, draftSubmission });
    });
    expect(repository.getSnapshot().mutations['refused-question']).toMatchObject({ status: 'failed', recovery: 'dismiss' });
    const tab = { ...createWorkflowStartDetailsTab({ kind: 'catalog', workflow: 'builtin:plan-with-a-panel' }, 'Panel',
        { kind: 'discussion', discussion }), isPinned: true, isPreview: false };
    const scope = { kind: 'global' as const };
    const screen = await renderScreen(<DiscussionWorkflowStartDetails input={{ tab, active: true, scope, region: 'details', callbacks: {},
        descriptor: { surfaceId: 'discussion-workflow-start', resourceKey: tab.key, scope, region: 'details', status: 'available' } }} />);
    await vi.waitFor(() => expect(screen.root.findAllByType(WorkflowStartDetailsBody)).toHaveLength(1));
    const body: React.ComponentProps<typeof WorkflowStartDetailsBody> = screen.root.findByType(WorkflowStartDetailsBody).props;
    await act(async () => {
        await body.prepareOrigin!({ runId: 'fresh-workflow-question', inputs: undefined, retainedDraft: 'Retained question', submittedDraft: 'Reviewed workflow question' });
    });
    expect(repository.getSnapshot().mutations['refused-question']).toBeUndefined();
    expect(repository.getSnapshot().mutations['workflow-run:fresh-workflow-question']).toMatchObject({
        status: 'observed_success',
        content: { v: 1, parts: [{ t: 'text', text: 'Reviewed workflow question' }] },
    });
    expect(draft.getCurrent().pendingMutationAttempt).toBeNull();
    expect(draft.getCurrent().submitted).toBeNull();
    await draft.unmount();
    await screen.unmount();
});

it('detail-navigation.T2 demands the real Discussion companion only while open and publishes no unrelated Discussion chrome commits', async () => {
    const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');
    const command: { current: ReturnType<typeof useKeyboardCommand> | null } = { current: null };
    function Commands() { command.current = useKeyboardCommand(); return null; }
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
    const { serverId, accountLifetime, repository, roster, setParticipantAccounts } = await prepareLongDiscussion();
    setParticipantAccounts((roster.accountActors ?? []).slice(0, 1));
    vi.stubGlobal('window', new EventTarget());
    const publication: { current: ReturnType<typeof usePresentedDetailNavigationChrome> } = { current: null };
    let commits = 0;
    function Chrome() {
        publication.current = usePresentedDetailNavigationChrome();
        React.useLayoutEffect(() => { commits += 1; });
        return null;
    }
    const selected: string[] = [];
    const main = <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active standaloneSurface />;
    function MountedDiscussion() {
        const [surface, setSurface] = React.useState<import('@/components/workspaceCockpit/discussion/discussionCockpitState').DiscussionMobileSurface>('chat');
        return <DiscussionPaneHost discussionId="committed-thread" scope={accountLifetime.scope} phoneSurface={surface}
            onSurfaceChange={next => { selected.push(next); setSurface(next); }} main={main} />;
    }
    const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}><PresentedDetailNavigationProvider><AppPaneProvider>
        <Commands /><MountedDiscussion /><Chrome />
    </AppPaneProvider></PresentedDetailNavigationProvider></KeyboardShortcutProvider>);
    await vi.waitFor(() => expect(publication.current?.identity).toBe('committed-thread'));
    await vi.waitFor(() => expect(repository.getSnapshot().threads['committed-thread']?.messages).toHaveLength(300));
    await flushHookEffects();
    expect(publication.current!.items.map(item => item.id)).toEqual(['chat', 'discussionParticipants', 'discussionAgents', 'discussionDetails']);
    expect(screen.findHostByTestId('discussion-participants-tab')).toBeNull();
    expect(screen.findHostByTestId('discussion-agents-tab')).toBeNull();
    const input = screen.root.findByType(AgentInput);
    const rosterReads = homes.requestsFor('/v1/discussions/committed-thread/participants').length;
    expect(rosterReads).toBe(0);
    const before = homes.requests.length;
    const read = (column: 'main' | 'side') => ({ kind: 'shell.column' as const, column, read: () => publication.current!.readColumn(column) });
    expect(publication.current!.readColumn('main').openNavigationCustomizer).toBeTypeOf('function');
    expect(await invokeScopeAction('shell.column.get', { column: 'main' }, undefined, read('main')))
        .toMatchObject({ tabs: ['chat'], activeTab: 'chat' });
    const invoke = command.current;
    if (!invoke) throw new Error('Expected mounted keyboard commands');
    await act(async () => { expect(invoke('session.panel.discussionParticipants.open')).toBe(true); });
    await vi.waitFor(() => expect(selected).toEqual(['participants']));
    expect(invoke('session.panel.git.open')).toBe(false);
    expect(selected).toEqual(['participants']);
    expect(screen.findHostByTestId('discussion-participants-tab')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-agents-tab')).toBeNull();
    expect(screen.root.findByType(AgentInput)).toBe(input);
    await act(async () => { expect(invoke('session.panel.chat.open')).toBe(true); });
    await vi.waitFor(() => expect(selected).toEqual(['participants', 'chat']));
    expect(screen.findHostByTestId('discussion-participants-tab')).toBeNull();
    expect(screen.root.findByType(AgentInput)).toBe(input);
    expect(homes.requestsFor('/v1/discussions/committed-thread/participants')).toHaveLength(rosterReads + 1);
    const companionRequests = homes.requests.slice(before).map(request => request.path);
    console.info('detail-navigation.T2 additional Home paths', companionRequests);
    expect(companionRequests.filter(path => path.startsWith('/v1/discussions/'))).toEqual(['/v1/discussions/committed-thread/participants?inviters=1']);
    const settled = commits;
    await act(async () => publishMountedDiscussionChanges({ serverId, accountId: accountLifetime.scope.accountId,
        changes: [{ kind: 'discussion', entityId: 'another-discussion', cursor: 2, changedAt: 2, hint: null }] }));
    expect(commits).toBe(settled);
    console.info('detail-navigation.T2 Discussion', { selected, rosterReads, addedCompanionReads: companionRequests.filter(path => path.startsWith('/v1/discussions/')).length, additionalHomePaths: companionRequests,
        unrelatedChromeCommits: commits - settled });
    await screen.unmount();
});

it('edits Discussion desktop placement once without seeding or changing Project App or phone choices', async () => {
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { DiscussionNavigationContext } = await import('@/components/workspaceCockpit/discussion/discussionNavigation');
    const { useNavigationSurfacePlacementActionWriter } = await import('@/components/ui/navigation/useNavigationSurfacePlacement');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { accountLifetime } = await prepareLongDiscussion();
    const workspaceRail = { orderedIds: ['git'], placements: { git: 'hidden' as const, discussionParticipants: 'hidden' as const } };
    const phoneItems = { orderedIds: [], placements: { discussionAgents: 'overflow' as const } };
    storage.setState({ localSettings: { ...storage.getState().localSettings,
        navigationSurfacePlacementsV1: { workspaceRail, detailPages: { discussion: { phone: { items: phoneItems } } } } } });
    const observed: { navigation: React.ContextType<typeof DiscussionNavigationContext>;
        write?: ReturnType<typeof useNavigationSurfacePlacementActionWriter> } = { navigation: null };
    function Probe() {
        observed.navigation = React.useContext(DiscussionNavigationContext);
        observed.write = useNavigationSurfacePlacementActionWriter({ pageKind: 'discussion', device: 'desktop', section: 'companions' });
        return null;
    }
    const screen = await renderScreen(<AppPaneProvider><DiscussionPaneHost discussionId="committed-thread"
        scope={accountLifetime.scope} paneEnabled={false} main={<Probe />} /></AppPaneProvider>);
    const participantPlacement = () => observed.navigation?.readColumn('side').items?.find(item => item.id === 'discussionParticipants')?.placement;
    expect(participantPlacement()).toBe('pinned');
    expect(storage.getState().localSettings.navigationSurfacePlacementsV1.detailPages?.discussion?.desktop).toBeUndefined();
    let commits = 0;
    const unsubscribe = storage.subscribe((state, previous) => {
        if (state.localSettings.navigationSurfacePlacementsV1 !== previous.localSettings.navigationSurfacePlacementsV1) commits += 1;
    });
    const reads = homes.requests.length;
    try {
        await act(async () => { expect(await observed.write!({ orderedIds: [], placements: { discussionParticipants: 'hidden' } })).toBe(true); });
        expect(participantPlacement()).toBe('hidden');
        expect(commits).toBe(1);
        const saved = storage.getState().localSettings.navigationSurfacePlacementsV1;
        expect(saved.workspaceRail).toBe(workspaceRail);
        expect(saved.detailPages?.discussion?.phone?.items).toBe(phoneItems);
        expect(homes.requests).toHaveLength(reads);
        await act(async () => { expect(await observed.write!({ orderedIds: [], placements: { discussionParticipants: 'hidden' } })).toBe(true); });
        expect(commits).toBe(1);
    } finally { unsubscribe(); await screen.unmount(); }
});

it('detail-navigation.T4 commits one addressed Discussion phone edit and opens More Customize without body reads', async () => {
    await prepareLongDiscussion();
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const restorePopoverGlobals = withPopoverWebGlobals();
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { resolveDetailNavigationItems } = await import('@/components/appShell/rightSidebar/detailNavigationItems');
    const { DiscussionCockpitTabBar } = await import('@/components/navigation/mobile/chrome/bars/DiscussionCockpitTabBar');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { DetailNavigationCustomizer } = await import('@/components/ui/navigation/NavigationPlacementCustomizer');
    const { resolveDiscussionNavigationCustomizer } = await import('@/components/workspaceCockpit/discussion/discussionNavigationCustomizer');
    const workspaceRail = { orderedIds: ['git'], placements: { git: 'hidden' as const } };
    const desktop = { companions: { orderedIds: [], placements: { discussionParticipants: 'hidden' as const } } };
    storage.setState({ localSettings: { ...storage.getState().localSettings,
        navigationSurfacePlacementsV1: { workspaceRail, detailPages: { discussion: { desktop } } } } });
    const items = resolveDetailNavigationItems({ scope: 'discussion' });
    const screen = await renderScreen(<DiscussionCockpitTabBar discussionId="committed-thread" items={items}
        activeSurface="chat" onSurfacePress={() => { throw new Error('Customize must not select a body'); }} />);
    await flushHookEffects();
    let commits = 0;
    const unsubscribe = storage.subscribe((state, previous) => {
        if (state.localSettings.navigationSurfacePlacementsV1 !== previous.localSettings.navigationSurfacePlacementsV1) commits += 1;
    });
    const reads = homes.requests.length;
    try {
        await act(async () => screen.pressByTestId('discussion-cockpit-tab-more'));
        expect(commits).toBe(0);
        await act(async () => screen.root.findByType(DropdownMenu).props.onSelect('customize'));
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({ component: DetailNavigationCustomizer,
            props: expect.objectContaining({ pageKind: 'discussion', device: 'phone' }) })));
        const editor = await renderScreen(<DetailNavigationCustomizer {...resolveDiscussionNavigationCustomizer({ items, device: 'phone' })}
            onClose={() => {}} />);
        expect(homes.requests).toHaveLength(reads);
        expect(commits).toBe(0);
        await act(async () => editor.pressByTestId('discussion-navigation-customizer.items.placement:discussionAgents:overflow'));
        await vi.waitFor(() => expect(commits).toBe(1));
        const saved = storage.getState().localSettings.navigationSurfacePlacementsV1;
        expect(saved.detailPages?.discussion?.phone?.items?.placements.discussionAgents).toBe('overflow');
        expect(saved.detailPages?.discussion?.desktop).toBe(desktop);
        expect(saved.workspaceRail).toBe(workspaceRail);
        expect(homes.requests).toHaveLength(reads);
        await act(async () => editor.pressByTestId('discussion-navigation-customizer.items.placement:discussionAgents:overflow'));
        expect(commits).toBe(1);
        console.info('detail-navigation.T4 Discussion', { completedEditCommits: commits, moreCustomizeBodyReads: homes.requests.length - reads });
        await editor.unmount();
    } finally { unsubscribe(); await screen.unmount(); restorePopoverGlobals(); }
});

it('session composer @: offers this Home\'s Discussions after Sessions from one list read and inserts the chosen one', async () => {
    const { serverId, client, fixture } = await prepareDiscussionHome();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { SESSION_COMPOSER_SUGGESTION_KINDS } = await import('@/components/autocomplete/composerSuggestionKinds');
    const { useSessionComposerSuggestions } = await import('@/components/sessions/agentInput/useSessionComposerSuggestions');
    const { storage } = await import('@/sync/domains/state/storage');
    expect((await client.create({ creationLocalId: 'at-source', messageLocalId: 'at-root', title: 'Release talk',
        content: { v: 1, parts: [{ t: 'text', text: 'Ship on Friday?' }] } })).kind).toBe('succeeded');
    const created = structuredClone(fixture.stored()!.discussion);
    const first = { ...created, latestMessage: { ...created.latestMessage, content: fixture.messages[0]!.content } };
    const other = { v: 1 as const, accountId: 'person-1',
        profile: { name: 'Person 1', firstName: null, lastName: null, username: null, avatarUrl: null } };
    const rows = [
        first,
        // The same name: the second line says who wrote last.
        { ...first, id: 'talk-two', creationLocalId: 'at-two', latestMessage: { ...first.latestMessage, id: 'two-root', authorAccountId: 'person-1', accountActor: other } },
        // Its title can't be opened on this device.
        { ...first, id: 'talk-locked', creationLocalId: 'at-locked', encryptionMode: 'e2ee' as const, titleContent: { t: 'encrypted' as const, c: 'AAAA' } },
        { ...first, id: 'talk-elsewhere', creationLocalId: 'at-elsewhere', titleContent: { t: 'plain' as const, v: 'Lunch plans' } },
    ];
    const states: (string | null)[] = [];
    homes.answer(serverId, 'GET /v1/discussions', { select: (_input, request) => {
        states.push(new URL(request.url).searchParams.get('state'));
        return { body: { discussions: rows, nextCursor: null } };
    } });
    const session = (id: string, name: string) => createSessionFixture({ id, serverId, active: false,
        metadata: { path: '/repo', host: 'computer', homeDir: '/home/alice', name } });
    await act(async () => { storage.getState().applySessions([session('composing', 'Composing'), session('release-work', 'Release work')]); });
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const noActions = { listSlashCommands: () => [] };
    type Mentions = NonNullable<React.ComponentProps<typeof AgentInput>['structuredInputMentions']>;
    let draft: { text: string; mentions: Mentions } = { text: '', mentions: [] };
    function SessionComposer() {
        const [text, setText] = React.useState(draft.text);
        const [mentions, setMentions] = React.useState<Mentions>(draft.mentions);
        draft = { text, mentions };
        return <AgentInput sessionId="composing" value={text} placeholder="Message" onChangeText={setText} onSend={() => {}}
            structuredInputMentions={mentions} onStructuredInputMentionsChange={setMentions}
            autocompleteKinds={SESSION_COMPOSER_SUGGESTION_KINDS}
            autocompleteSuggestions={useSessionComposerSuggestions({ sessionId: 'composing', accountLifetime,
                kinds: SESSION_COMPOSER_SUGGESTION_KINDS, composerReferenceHost: null, actionController: noActions, skillSource: null })} />;
    }
    const prefix = 'agent-input-command-menu:list:command-menu-root:option:';
    const mount = async () => {
        const screen = await renderScreen(<AppPaneProvider><SessionComposer /></AppPaneProvider>);
        const offered = () => [...new Set(screen.root.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith(prefix))
            .map(node => String(node.props.testID).slice(prefix.length)).filter(id => /^(session|discussion):[^:]+$/.test(id)))];
        const type = async (text: string) => {
            const editor = screen.root.findAll(node => typeof node.props.onStateChange === 'function' && typeof node.props.onChangeText === 'function')[0];
            if (!editor) throw new Error('Expected the Session composer editor');
            await act(async () => {
                editor.props.onFocus?.();
                editor.props.onChangeText(text);
                editor.props.onStateChange({ text, selection: { start: text.length, end: text.length } });
            });
            await flushHookEffects();
        };
        return { screen, offered, type };
    };
    const { screen, offered, type } = await mount();
    const reads = () => states.length;
    const before = reads();
    try {
        await type('See @');
        await vi.waitFor(() => expect(offered()).toContain('session:session-release-work'));
        expect(reads()).toBe(before);
        for (const text of ['See @r', 'See @re', 'See @release']) await type(text);
        await vi.waitFor(() => expect(offered()).toEqual(['session:session-release-work', 'discussion:committed-thread', 'discussion:talk-two']), { timeout: 5000 });
        await type('See @release t');
        await type('See @release');
        await vi.waitFor(() => expect(offered()).toHaveLength(3));
        expect(states.slice(before)).toEqual(['active']);
        expect(screen.getTextContent()).toContain('Person 1: Ship on Friday?');
        await type('See @nothingnamedso');
        await vi.waitFor(() => expect(offered()).toEqual([]));
        await type('See @release');
        await vi.waitFor(() => expect(offered()).toContain('discussion:talk-two'));
        await screen.pressByTestIdAsync(`${prefix}discussion:talk-two`);
        await flushHookEffects();
        expect(draft.mentions).toEqual([expect.objectContaining({ kind: 'happier.discussion', ref: 'discussion:talk-two', label: 'Release talk' })]);
        expect(draft.text.startsWith('See ')).toBe(true);
        expect(draft.text.slice(draft.mentions[0]!.start, draft.mentions[0]!.end)).toContain('Release talk');
        expect(states.slice(before)).toEqual(['active']);
    } finally { await screen.unmount(); }
});

it('session composer @: keeps offering Sessions while the Home does not answer for Discussions', async () => {
    const { serverId } = await prepareDiscussionHome();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { getSuggestions } = await import('@/components/autocomplete/suggestions');
    const { SESSION_COMPOSER_SUGGESTION_KINDS } = await import('@/components/autocomplete/composerSuggestionKinds');
    const { storage } = await import('@/sync/domains/state/storage');
    homes.answer(serverId, 'GET /v1/discussions', { status: 503, body: { error: 'unavailable' } });
    await act(async () => { storage.getState().applySessions([['composing', 'Composing'], ['release-work', 'Release work']]
        .map(([id, name]) => createSessionFixture({ id: id!, serverId, active: false,
            metadata: { path: '/repo', host: 'computer', homeDir: '/home/alice', name } }))); });
    const rows = await getSuggestions('composing', '@release', { kinds: SESSION_COMPOSER_SUGGESTION_KINDS,
        accountLifetime: captureActiveServerAccountScopeLifetime() });
    expect(rows.map(row => [row.kind, row.label])).toEqual([['session', 'Release work']]);
});

const taskResultTitle = 'Check the release receipt';
const taskResultWords = 'The receipt matches the released build.';

function taskReturnContent(taskId: string, ownerAccountId: string, title = taskResultTitle) {
    return DiscussionTextMessageContentV1Schema.parse({ v: 1, parts: [
        { t: 'triage_entry', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId) } },
        { t: 'text', text: title },
        { t: 'text', text: '\n\n' + taskResultWords },
    ] });
}

it('says what a person wants changed about a Task as one line, and the next message names its speaker again', async () => {
    const { serverId, fixture, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { t } = await import('@/text');
    const discussionId = 'committed-thread';
    const text = (words: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text: words }] });
    expect((await client.create({ creationLocalId: 'asked', messageLocalId: 'asked-root', title: 'Emails', content: text('First look') })).kind).toBe('succeeded');
    expect((await client.post({ discussionId, localId: 'mine', content: { ...text('Say the date as well.\n\n[Version 1](/artifacts/mail?bodyVersion=1)'), taskChangeRequest: true } })).kind).toBe('succeeded');
    expect((await client.post({ discussionId, localId: 'after', content: text('Thanks') })).kind).toBe('succeeded');
    expect((await client.post({ discussionId, localId: 'theirs', content: { ...text('Shorter, please.'), taskChangeRequest: true } })).kind).toBe('succeeded');
    Object.assign(fixture.messages.at(-1)!, { authorAccountId: 'person-0', accountActor: { v: 1, accountId: 'person-0', profile: null } });
    const [, mine, after, theirs] = fixture.messages.map(message => message.id);
    const screen = await renderScreen(<AppPaneProvider>
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
    </AppPaneProvider>);
    try {
        const line = (id: string | undefined) => screen.findByTestId(`session-discussion-message-change-request-${id}`);
        await vi.waitFor(() => { expect(line(mine)).not.toBeNull(); expect(line(theirs)).not.toBeNull(); });
        expect(screen.getTextContent(line(mine)!)).toBe(t('session.collaboration.discussion.work.youAskedForChange', { words: 'Say the date as well. Version 1' }));
        expect(screen.getTextContent(line(theirs)!)).toContain('Shorter, please.');
        expect(screen.getTextContent(line(theirs)!)).not.toBe(t('session.collaboration.discussion.work.youAskedForChange', { words: 'Shorter, please.' }));
        expect(screen.findByTestId(`session-discussion-message-actor-${mine}`)).toBeNull();
        expect(screen.findByTestId(`session-discussion-message-actor-${after}`)).not.toBeNull();
    } finally { await screen.unmount(); }
});

it('keeps only the latest declined Task return on its creator’s Discussion timeline', async () => {
    const { serverId, serverUrl, serverIdentityId, fixture, client, credentials } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { deriveDiscussionTaskReturnLocalIdV1 } = await import('@happier-dev/protocol/discussions/content');
    const { deriveApprovalRequestArtifactId } = await import('@happier-dev/protocol/approvals/creation');
    const { getStorage } = await import('@/sync/domains/state/storage');
    if (!credentials) throw new Error('Expected the signed-in Discussion Account');
    const discussionId = 'committed-thread';
    const taskId = 'receipt';
    const sessionId = 'release-agent';
    const machineId = 'review-machine';
    const content = taskReturnContent(taskId, 'alice');
    const localId = (expectedVersion: number) => deriveDiscussionTaskReturnLocalIdV1({
        ownerAccountId: 'alice', taskId, expectedVersion,
    });
    const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId },
        requestedSurface: 'agent', discussionDraftReview: true, actionId: 'discussion.post', summary: 'Review the result',
        actionArgs: { discussionId, localId: localId(3), content },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
            caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            serverId, serverIdentityId, accountId: 'alice', sessionId, machineId, target: { kind: 'machine', machineId },
            actionId: 'discussion.post', requestId: localId(3) },
    });
    const artifactId = deriveApprovalRequestArtifactId(request);
    const store = homes.artifacts(serverId);
    const writeRequest = (value: typeof request, version: number) => store.replaceStoredRow(createPlainArtifactHttpFixture({
        id: artifactId, header: buildApprovalRequestArtifactHeaderV1(value), title: value.summary,
        body: JSON.stringify(value), isDecrypted: true, headerVersion: version, bodyVersion: version,
        seq: version, createdAt: 1, updatedAt: version,
    }, 'alice'));
    writeRequest(request, 1);
    expect((await client.create({ creationLocalId: 'kept-review', messageLocalId: 'kept-root', title: 'Release discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'What did the checks find?' }] } })).kind).toBe('succeeded');

    let taskVersion = 4;
    homes.answer(serverId, 'GET /v1/tasks', { select: () => ({ body: { tasks: [{
        taskId, ownerAccountId: 'alice', access: 'view', encryptionMode: 'plain', encryptedDataKey: null, version: taskVersion,
        content: { t: 'plain', v: { id: taskId, title: taskResultTitle, done: true, createdAt: 1, updatedAt: 2,
            createdBy: 'alice', discussion: { serverId, discussionId },
            settledClaim: { attempt: { sessionId }, expectedVersion: taskVersion - 1 },
        } },
    }] } }) });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    const open = () => renderScreen(<AppPaneProvider>
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
    </AppPaneProvider>);
    const kept = `session-discussion-made-task-${taskId}-result-kept`;
    const decline = 'session-discussion-waiting-approval-decline';
    let screen = await open();
    try {
        await vi.waitFor(() => {
            expect(screen.findByTestId(`session-discussion-made-task-${taskId}`)).not.toBeNull();
            expect(screen.findHostByTestId(decline)).not.toBeNull();
        });
        expect(screen.findByTestId(kept)).toBeNull();
        await screen.pressByTestIdAsync(decline);
        await vi.waitFor(() => {
            expect(JSON.parse(store.readPlainBody(artifactId) ?? '{}')).toMatchObject({ status: 'rejected' });
            expect(screen.findByTestId(decline)).toBeNull();
            expect(screen.findByTestId(kept)).not.toBeNull();
        });

        await screen.unmount();
        await connection?.dispose();
        expect(getStorage().getState().artifacts[artifactId]).toBeUndefined();
        const ownerReads = homes.requests.length;
        connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId: 'alice', credentials,
            request: createSessionReadBatchFetchBoundary(homes.request) });
        screen = await open();
        await vi.waitFor(() => {
            expect(screen.findByTestId(kept)).not.toBeNull();
            expect(getStorage().getState().artifacts[artifactId]?.header?.approvalStatus).toBe('rejected');
            expect(getStorage().getState().artifacts[artifactId]?.body).toBeUndefined();
        });
        expect(homes.requests.slice(ownerReads).some(({ path, method }) => {
            const url = new URL(path, serverUrl);
            return method === 'GET' && url.pathname === '/v1/artifacts'
                && url.searchParams.get('approvalSessionIds') === JSON.stringify([sessionId]);
        })).toBe(true);

        await screen.unmount();
        await homes.switchAccount(serverId, 'person-0', { currentAccount: true });
        const viewerReads = homes.requests.length;
        screen = await open();
        await vi.waitFor(() => {
            expect(getStorage().getState().profileScope?.accountId).toBe('person-0');
            expect(homes.requests.slice(viewerReads).some(({ path }) => new URL(path, serverUrl).pathname === '/v1/tasks')).toBe(true);
            expect(screen.getTextContent()).toContain('What did the checks find?');
        });
        expect(getStorage().getState().artifacts[artifactId]).toBeUndefined();
        expect(screen.findByTestId(kept)).toBeNull();
        await screen.unmount();

        await homes.switchAccount(serverId, 'alice', { currentAccount: true });
        taskVersion += 1;
        expect((await client.post({ discussionId, localId: localId(4),
            content: { v: 1, parts: [...content.parts, { t: 'text', text: 'A later result was posted.' }] },
        })).kind).toBe('succeeded');
        fixture.messages.at(-1)!.producerV1 = DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId });
        screen = await open();
        await vi.waitFor(() => {
            expect(screen.findByTestId(`session-discussion-made-task-${taskId}`)).not.toBeNull();
            expect(screen.getTextContent()).toContain('A later result was posted.');
        });
        expect(screen.findByTestId(kept)).toBeNull();
    } finally {
        await screen.unmount();
    }
});

it.each(['waiting card', 'request page', 'Session card'] as const)('reviews the new readers before retrying Post from the %s', async surface => {
    const { serverId, serverIdentityId, fixture, client, roster } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { ApprovalDetailScreen } = await import('@/components/approvals/ApprovalDetailScreen');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { t } = await import('@/text');
    const discussionId = 'committed-thread';
    const discussionTitle = 'Release readiness';
    const sessionId = 'release-agent';
    const artifactId = '11111111-1111-4111-8111-111111112920';
    const localId = 'task-return-release-receipt';
    const content = taskReturnContent('receipt', 'alice');
    expect((await client.create({ creationLocalId: 'release-review', messageLocalId: 'release-root', title: discussionTitle,
        content: { v: 1, parts: [{ t: 'text', text: 'What did the release check find?' }] } })).kind).toBe('succeeded');
    const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId },
        requestedSurface: 'agent', discussionDraftReview: true, actionId: 'discussion.post', summary: 'Review the result',
        actionArgs: { discussionId, localId, content },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
            caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            serverId, serverIdentityId, accountId: 'alice', sessionId, machineId: 'review-machine',
            actionId: 'discussion.post', requestId: localId },
    });
    const header = buildApprovalRequestArtifactHeaderV1(request);
    const artifact = createPlainArtifactHttpFixture({ id: artifactId, header,
        title: request.summary, body: JSON.stringify(request), isDecrypted: true,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'alice');
    homes.artifacts(serverId).replaceStoredRow(artifact);

    const audiences = [
        { release: createDeferred<void>(), reviewedAudience: 'receipt-before', name: 'Person 0', accountId: 'person-0' },
        { release: createDeferred<void>(), reviewedAudience: 'receipt-after', name: 'Person 1', accountId: 'person-1' },
    ];
    let audienceReads = 0;
    homes.answer(serverId, `GET /v1/discussions/${discussionId}/participants`, { select: async (_body, incoming) => {
        if (new Headers(incoming.init?.headers).get('accept') !== DISCUSSION_AUDIENCE_ACCEPT_V1) return { body: roster };
        const { release, reviewedAudience, name, accountId } = audiences[audienceReads++]!;
        await release.promise;
        return { body: DiscussionParticipantsListResponseV1Schema.parse({ ...roster, audiencePreview: {
            reviewedAudience, namedReaders: [{ accountId, name }], homeReadable: false,
            hasUnnamedReaders: false, includesFutureTeamMembers: false,
        } }) };
    } });
    const refusal = { errorCode: 'discussion_audience_changed', error: 'discussion_audience_changed' };
    const decisions: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'approval.request.decide', machineId: 'review-machine', tokenEpoch: 0, requesterInvocation: 'none',
        failure: result => result === refusal ? refusal : null,
        execute: input => {
            decisions.push(input);
            if (decisions.length === 1) return refusal;
            fixture.messages.push({ ...fixture.messages[0]!, id: 'release-result', localId, seq: 2,
                producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId }),
                content: { t: 'plain', v: content } });
            return { status: 'approved' };
        },
    });
    const card = surface === 'waiting card';
    const inSession = surface === 'Session card';
    // Nothing on this device has listed or opened the Session whose draft waits.
    const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session: createPlainSessionCurrentProjectionRecordFixture({
        id: sessionId, active: false, metadata: { path: '/repo', host: 'host', homeDir: '/home/alice', flavor: 'claude' } }) } });
    const { ApprovalPromptCard } = await import('@/components/tools/shell/approvals/ApprovalPromptCard');
    const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
    const { createTestSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
    const post = card ? 'session-discussion-waiting-approval-approve' : inSession ? 'approval-prompt-approve' : 'approvals.approve';
    const draft = card ? 'session-discussion-waiting-approval-draft' : inSession ? 'approval-prompt-discussion-draft' : 'approvals.discussion-draft';
    // Discussion Details discovers the stored request before the inline card can ask for its body.
    const screen = await renderScreen(<AppPaneProvider>{card
        ? <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
        : inSession ? <SessionTranscriptSourceProvider source={createTestSessionTranscriptSource({ sessionId, serverId,
            interaction: { canSendMessages: true, canApprovePermissions: true },
            actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} } })}>
            <ApprovalPromptCard artifact={{ id: artifactId, header, sourceServerId: serverId }} approval={request} sessionId={sessionId}
                canApprovePermissions chrome="inline" />
        </SessionTranscriptSourceProvider>
        : <ApprovalDetailScreen artifactId={artifactId} serverId={serverId} />}</AppPaneProvider>);
    const postControl = () => screen.findHostByTestId(post);
    const unavailable = () => {
        const props = postControl()?.props;
        return !props || props.disabled === true || props.accessibilityState?.disabled === true || props['aria-disabled'] === true;
    };
    const fact = (suffix: string) => {
        const node = screen.findByTestId(`${draft}-${suffix}`);
        return node ? screen.getTextContent(node) : '';
    };
    try {
        await vi.waitFor(() => {
            expect(unavailable()).toBe(true);
            expect(fact('task')).toContain(taskResultTitle);
            // The thread's own header says where this is; only a surface outside it names the place.
            if (!card) expect(fact('destination')).toContain(discussionTitle);
            expect(screen.getTextContent()).toContain(taskResultWords);
            expect(audienceReads).toBe(1);
        });
        if (card) await vi.waitFor(() => expect(screen.getTextContent()).toContain('Claude'));
        expect(decisions).toEqual([]);
        // Every result is read before it is posted, so no surface offers to post the next one unread.
        expect(screen.findByTestId('approvals.session-consent')).toBeNull();

        for (const [index, audience] of audiences.entries()) {
            await act(async () => { audience.release.resolve(); });
            await vi.waitFor(() => {
                // In the thread the draft has one line under it until the Home refused because the readers changed.
                if (card && index === 0) {
                    expect(fact('private')).toContain(t('session.collaboration.discussion.draftReview.onlyYou'));
                    expect(fact('destination') + fact('readers')).toBe('');
                } else expect(fact('readers')).toContain(t('session.collaboration.discussion.reviewedAudience.visibleTo', { who: audience.name }));
                expect(postControl()).not.toBeNull();
                expect(unavailable()).toBe(false);
            });
            await screen.pressByTestIdAsync(post);
            await vi.waitFor(() => expect(decisions[index]).toMatchObject({
                artifactId, decision: 'approve', narrowedInput: { reviewedAudience: audience.reviewedAudience },
            }));
            if (index === 0) {
                await vi.waitFor(() => {
                    expect(audienceReads).toBe(2);
                    expect(unavailable()).toBe(true);
                    expect(screen.getTextContent()).toContain(taskResultWords);
                });
                expect(fixture.messages.map(message => message.id)).toEqual(['committed-root']);
                expect(homes.artifacts(serverId).readPlainBody(artifactId)).toBe(JSON.stringify(request));
            }
        }
        expect(decisions).toHaveLength(2);
        expect(fixture.messages.at(-1)?.id).toBe('release-result');
    } finally {
        for (const audience of audiences) audience.release.resolve();
        await screen.unmount();
    }
});

it('leaves a failed Post with its own draft when the next one takes its place', async () => {
    const { serverId, serverIdentityId } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { DiscussionWaitingApprovalCard } = await import('./DiscussionWaitingApprovalCard');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const drafts = [
        { id: '11111111-1111-4111-8111-111111112940', text: 'The first answer.' },
        { id: '11111111-1111-4111-8111-111111112941', text: 'The second answer.' },
    ] as const;
    const sessionId = 'delivery-agent';
    for (const { id, text } of drafts) {
        const request = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId },
            requestedSurface: 'agent', discussionDraftReview: true, actionId: 'discussion.post', summary: 'Review the answer',
            actionArgs: { discussionId: 'committed-thread', localId: id, content: { v: 1, parts: [{ t: 'text', text }] } },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                serverId, serverIdentityId, accountId: 'alice', sessionId, machineId: 'review-machine',
                actionId: 'discussion.post', requestId: id },
        });
        homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({ id, header: buildApprovalRequestArtifactHeaderV1(request),
            title: request.summary, body: JSON.stringify(request), isDecrypted: true,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'alice'));
    }
    const refusal = { errorCode: 'server_unreachable', error: 'server_unreachable', effectAttempted: true };
    await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'approval.request.decide', machineId: 'review-machine', tokenEpoch: 0, requesterInvocation: 'none',
        failure: result => result === refusal ? refusal : null, execute: () => refusal,
    });
    const { sync } = await import('@/sync/sync');
    await sync.hydrateSessionApprovalArtifacts(serverId, drafts.map(draft => draft.id));
    const prefix = 'session-discussion-waiting-approval';
    const show = (approvalId: string) => <AppPaneProvider>
        <DiscussionWaitingApprovalCard approvalId={approvalId} serverId={serverId} />
    </AppPaneProvider>;
    const screen = await renderScreen(show(drafts[0].id));
    try {
        await vi.waitFor(() => {
            const post = screen.findHostByTestId(`${prefix}-approve`);
            expect(post).not.toBeNull();
            expect(post?.props.accessibilityState?.disabled).not.toBe(true);
        });
        await screen.pressByTestIdAsync(`${prefix}-approve`);
        await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-failure`)).not.toBeNull());
        await screen.update(show(drafts[1].id));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(drafts[1].text));
        expect(screen.findByTestId(`${prefix}-failure`)).toBeNull();
    } finally {
        await screen.unmount();
    }
});

it.each(['post', 'reader holds no key', 'omit on older Home', 'copy refused', 'audience changed', 'reader removed', 'first Team message', 'lost reply', 'missing source preview',
    'post refused', 'post refused in the Session', 'post refused for good'] as const)(
    'reviews the Task’s named edition before deciding (%s)', async scenario => {
        const { serverId, serverIdentityId, fixture, client, roster } = await prepareDiscussionHome(undefined, { signedInActions: true });
        const { DiscussionWaitingApprovalCard } = await import('./DiscussionWaitingApprovalCard');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const discussionId = 'committed-thread';
        const sessionId = 'delivery-agent';
        const artifactId = '11111111-1111-4111-8111-111111112930';
        const sourceId = '11111111-1111-4111-8111-111111112931';
        const copyId = '11111111-1111-4111-8111-111111112932';
        const refusedSourceId = '11111111-1111-4111-8111-111111112933';
        const refusedCopyId = '11111111-1111-4111-8111-111111112934';
        const refusedTitle = 'Supplier terms';
        const localId = 'task-return-delivery';
        const title = 'Delivery prices';
        const content = taskReturnContent('delivery', 'alice');
        const reference = { t: 'reference' as const, reference: { kind: 'happier.artifactEdition',
            ref: `artifact-edition:${copyId}/1`, token: title, label: title } };
        const editions = [{ artifactId: sourceId, bodyVersion: 1, copyId, kind: 'text' }];
        const parts = [...content.parts, reference];
        if (scenario === 'copy refused') {
            editions.push({ artifactId: refusedSourceId, bodyVersion: 1, copyId: refusedCopyId, kind: 'text' });
            parts.push({ t: 'reference', reference: { kind: 'happier.artifactEdition',
                ref: `artifact-edition:${refusedCopyId}/1`, token: refusedTitle, label: refusedTitle } });
            homes.answer(serverId, `GET /v1/artifacts/${refusedSourceId}`, {
                status: 403, body: { error: 'artifact_access_forbidden' },
            });
        }
        expect((await client.create({ creationLocalId: 'delivery-review', messageLocalId: 'delivery-root', title: 'Deliveries',
            content: { v: 1, parts: [{ t: 'text', text: 'What did you find?' }] } })).kind).toBe('succeeded');
        const request = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId },
            requestedSurface: 'agent', discussionDraftReview: true, actionId: 'discussion.post', summary: 'Review the result',
            ...(scenario === 'missing source preview' ? {} : { preview: { taskReturnEditions: editions } }),
            actionArgs: { discussionId, localId, content: { ...content, parts } },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
                caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                serverId, serverIdentityId, accountId: 'alice', sessionId, machineId: 'review-machine',
                actionId: 'discussion.post', requestId: localId },
        });
        const store = homes.artifacts(serverId);
        store.replaceStoredRow(createPlainArtifactHttpFixture({ id: artifactId, header: buildApprovalRequestArtifactHeaderV1(request),
            title: request.summary, body: JSON.stringify(request), isDecrypted: true,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'alice'));
        {
            const source = createPlainArtifactHttpFixture({
                id: sourceId, title, rawHeader: { title, kind: 'text' }, body: 'The exact edition.', isDecrypted: true,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'alice');
            store.replaceStoredRow(source);
            homes.answer(serverId, `GET /v1/artifacts/${sourceId}/revisions/1`, {
                body: { bodyVersion: 1, body: source.body, createdAt: 1, sizeBytes: 18 },
            });
        }
        const originalGrant = scenario === 'first Team message'
            ? { ...roster.grants[0]!, principal: { kind: 'team' as const, teamId: 'delivery-team' } }
            : roster.grants[0]!;
        const laterGrant = { ...originalGrant, principal: { kind: 'account' as const, accountId: 'later' } };
        let changed = false;
        let comparedAudience = false;
        homes.answer(serverId, `GET /v1/discussions/${discussionId}/participants`, { select: (_body, incoming) => {
            const headers = new Headers(incoming.init?.headers);
            if (headers.get('accept') !== DISCUSSION_AUDIENCE_ACCEPT_V1) return { body: roster };
            const reviewed = headers.get(DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1);
            if (reviewed) comparedAudience = true;
            if (reviewed && scenario === 'audience changed') changed = true;
            const firstTeamMessage = Boolean(reviewed && scenario === 'first Team message');
            const removed = Boolean(reviewed && scenario === 'reader removed');
            const receipt = changed ? 'changed' : firstTeamMessage || removed ? 'current' : 'shown';
            const grant = changed ? laterGrant : originalGrant;
            return { body: DiscussionParticipantsListResponseV1Schema.parse({ ...roster, grants: scenario === 'reader removed' && !removed
                ? [grant, roster.grants[1]!] : [grant], audiencePreview: {
                reviewedAudience: receipt, ...(reviewed && scenario !== 'omit on older Home' ? { matchesReviewedAudience: !changed || reviewed === receipt } : {}),
                namedReaders: [{ accountId: changed ? 'later' : 'person-0', name: changed ? 'Helena' : 'Pasqual' },
                    { accountId: 'inherited', name: 'Inherited reader' },
                    ...(firstTeamMessage ? [{ accountId: 'team-member', name: 'Team member' }] : [])],
                homeReadable: true, hasUnnamedReaders: false, includesFutureTeamMembers: scenario === 'first Team message',
            } }) };
        } });
        const decisions: unknown[] = [];
        // The Home refuses the post once the copy is open: somebody joined meanwhile, or the Discussion was archived.
        const postRefusal = !scenario.startsWith('post refused') ? null : scenario === 'post refused for good'
            ? { errorCode: 'discussion_archived', error: 'discussion_archived', effectAttempted: false }
            : { errorCode: 'discussion_audience_changed', error: 'discussion_audience_changed', effectAttempted: false };
        // A failure without words of its own.
        const lost = { errorCode: 'draft_answer_lost', error: 'draft_answer_lost', effectAttempted: true };
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId: 'approval.request.decide', machineId: 'review-machine', tokenEpoch: 0, requesterInvocation: 'none',
            failure: result => result === lost ? lost : result === postRefusal ? postRefusal : null,
            execute: input => {
                decisions.push(input);
                if (scenario === 'post refused for good') {
                    const execution = { ok: false as const, ...postRefusal!, executedAtMs: 3 };
                    const settled = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(ApprovalRequestV2Schema.parse({ ...request,
                        status: 'executing', updatedAtMs: 2, decision: { kind: 'approve', decidedAtMs: 2 } }), execution), status: 'failed', updatedAtMs: 3, execution });
                    store.replaceStoredRow(createPlainArtifactHttpFixture({ id: artifactId, header: buildApprovalRequestArtifactHeaderV1(settled),
                        title: settled.summary, body: JSON.stringify(settled), isDecrypted: true,
                        headerVersion: 2, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 3 }, 'alice'));
                    return postRefusal;
                }
                if (postRefusal && decisions.length === 1) {
                    changed = true;
                    return postRefusal;
                }
                const narrowed = getActionSpec('discussion.post').approvalNarrowing!.narrow(
                    request.actionArgs, (input as { narrowedInput?: unknown }).narrowedInput);
                const post = DiscussionPostActionInputV1Schema.parse(narrowed);
                if (!fixture.messages.some(message => message.localId === localId)) fixture.messages.push({
                    ...fixture.messages[0]!, id: 'delivery-result', localId, seq: 2,
                    content: { t: 'plain', v: post.content },
                });
                return scenario === 'lost reply' && decisions.length === 1 ? lost : { status: 'approved' };
            },
        });
        const { sync } = await import('@/sync/sync');
        await sync.hydrateSessionApprovalArtifacts(serverId, [artifactId]);
        if (scenario === 'reader holds no key') {
            const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
            homes.answer(serverId, '/v1/account/encryption/currentness', { body: await createSealingLegacyAccountEncryptionCurrentnessFixture({
                secret: new Uint8Array(32).fill(25), homeId: serverIdentityId, accountId: 'alice' }) });
            homes.answer(serverId, '/v1/user/person-0', { body: { user: { id: 'person-0', firstName: 'Pasqual', lastName: null, username: 'person-0', avatar: null, bio: null,
                status: 'none', publicKey: null, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } } } });
            const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
            invalidateAccountEncryptionModeCache({ serverId });
        }
        const { settleApprovalRequestReplayInputs } = await import('@happier-dev/protocol/approvals/approvalRequestTransition');
        const { ApprovalDetailScreen } = await import('@/components/approvals/ApprovalDetailScreen');
        const { ApprovalPromptCard } = await import('@/components/tools/shell/approvals/ApprovalPromptCard');
        const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
        const { createTestSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
        const onPage = scenario === 'post refused for good';
        const inSession = scenario === 'post refused in the Session';
        const prefix = onPage ? 'approvals' : inSession ? 'approval-prompt' : 'session-discussion-waiting-approval';
        const approve = onPage ? 'approvals.approve' : `${prefix}-approve`;
        const draft = onPage ? 'approvals.discussion-draft' : inSession ? 'approval-prompt-discussion-draft' : `${prefix}-draft`;
        const screen = await renderScreen(<AppPaneProvider>{onPage ? <ApprovalDetailScreen artifactId={artifactId} serverId={serverId} />
            : inSession ? <SessionTranscriptSourceProvider source={createTestSessionTranscriptSource({ sessionId, serverId,
                interaction: { canSendMessages: true, canApprovePermissions: true },
                actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} } })}>
                <ApprovalPromptCard artifact={{ id: artifactId, header: buildApprovalRequestArtifactHeaderV1(request), sourceServerId: serverId }} approval={request}
                    sessionId={sessionId} canApprovePermissions chrome="inline" />
            </SessionTranscriptSourceProvider>
            : <DiscussionWaitingApprovalCard approvalId={artifactId} serverId={serverId} />}</AppPaneProvider>);
        const copiesOpen = () => {
            const line = screen.findByTestId(`${draft}-copies-open`);
            return line ? screen.getTextContent(line) : null;
        };
        try {
            if (scenario === 'missing source preview') {
                const { t } = await import('@/text');
                await vi.waitFor(() => {
                    expect(screen.getTextContent()).toContain(taskResultWords);
                    expect(screen.findHostByTestId(`${prefix}-approve`)?.props.accessibilityState?.disabled).toBe(true);
                    expect(screen.getTextContent()).toContain(t('approvals.cannotRun'));
                });
                expect(fixture.messages).toHaveLength(1);
                expect(store.read(copyId)).toBeNull();
                return;
            }
            await vi.waitFor(() => {
                expect(screen.findByTestId(`${draft}-edition-${copyId}`)).not.toBeNull();
                expect(screen.getTextContent()).toContain(title);
                expect(screen.getTextContent()).toContain(taskResultWords);
                expect(screen.findHostByTestId(approve)?.props.accessibilityState?.disabled).not.toBe(true);
            });
            expect(copiesOpen()).toBeNull();
            if (scenario === 'reader holds no key') {
                // The encrypted Account's copy stays closed to Pasqual until he finishes the setup: said before the answer, and no reason to stop it.
                const { t } = await import('@/text');
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-draft-closed-to`)).not.toBeNull());
                const said = screen.getTextContent(screen.findByTestId(`${prefix}-draft-closed-to`)!);
                expect(said).toContain('Pasqual');
                expect(said).toContain(t('shareSheet.tasks.readiness.setupRequired'));
                const asked = homes.requestsFor('/v1/user/person-0').length;
                await screen.pressByTestIdAsync(`${prefix}-approve`);
                // This Home holds no encrypted documents, so the copy itself is shown in artifactEditionShare.modes.test.ts.
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-failure`)).not.toBeNull());
                expect(screen.getTextContent(screen.findByTestId(`${prefix}-failure`)!)).not.toContain('Pasqual');
                expect(homes.requestsFor('/v1/user/person-0')).toHaveLength(asked);
                return;
            }
            const { t } = await import('@/text');
            const lostPost = t('session.collaboration.discussion.draftReview.notArrived');
            const failureText = () => screen.getTextContent(screen.findByTestId(`${prefix}-failure`)!);
            if (scenario === 'lost reply') {
                // The App writes a Decline into the request itself. Nothing was on its way, so it never says it didn't arrive.
                homes.answer(serverId, `POST /v1/artifacts/${artifactId}`, { status: 500, body: { error: 'draft_answer_lost' } });
                await screen.pressByTestIdAsync(`${prefix}-decline`);
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-failure`)).not.toBeNull());
                expect(failureText()).not.toContain(lostPost);
                expect(decisions).toEqual([]);
            }
            if (scenario === 'omit on older Home') await screen.pressByTestIdAsync(`${prefix}-draft-edition-${copyId}-omit`);
            await screen.pressByTestIdAsync(approve);
            const alreadyOpen = t('session.collaboration.discussion.reviewedAudience.documentOpenAlready', { title });
            if (postRefusal) {
                await vi.waitFor(() => expect(copiesOpen()).toBe(alreadyOpen));
                expect(fixture.messages).toHaveLength(1);
                // Who joined meanwhile hasn't been shown yet and gets nothing.
                expect(store.readGrants(copyId).map(row => row.principal)).toEqual([originalGrant.principal]);
                if (scenario === 'post refused for good') {
                    await vi.waitFor(() => expect(screen.findByTestId(`${draft}-edition-${copyId}`)).toBeNull());
                    expect(copiesOpen()).toBe(alreadyOpen);
                    return;
                }
                expect(store.readPlainBody(artifactId)).toBe(JSON.stringify(request));
                await vi.waitFor(() => {
                    expect(screen.getTextContent()).toContain('Helena');
                    expect(screen.getTextContent()).toContain(taskResultWords);
                    expect(screen.findHostByTestId(approve)?.props.accessibilityState?.disabled).not.toBe(true);
                });
                expect(copiesOpen()).toBe(alreadyOpen);
                await screen.pressByTestIdAsync(approve);
                await vi.waitFor(() => {
                    expect(fixture.messages.filter(message => message.localId === localId)).toHaveLength(1);
                    expect(copiesOpen()).toBeNull();
                });
                expect(decisions).toHaveLength(2);
                expect(store.readGrants(copyId).map(row => row.principal)).toEqual(expect.arrayContaining([originalGrant.principal, laterGrant.principal]));
                expect(homes.requestsFor('/v1/artifacts').filter(request => request.method === 'POST'
                    && (request.input as { id?: string } | null)?.id === copyId)).toHaveLength(1);
                return;
            }
            if (scenario === 'copy refused' || scenario === 'audience changed') {
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-failure`)).not.toBeNull());
                expect(screen.getTextContent()).toContain(taskResultWords);
                expect(store.readPlainBody(artifactId)).toBe(JSON.stringify(request));
                expect(decisions).toEqual([]);
                expect(fixture.messages).toHaveLength(1);
                if (scenario === 'copy refused') {
                    const failure = screen.findByTestId(`${prefix}-failure`)!;
                    expect(screen.getTextContent(failure)).toContain(refusedTitle);
                    expect(screen.getTextContent(failure)).not.toContain('artifact_access_forbidden');
                    expect(screen.findByTestId(`${prefix}-failure-details-toggle`)).toBeNull();
                    expect(store.read(refusedCopyId)).toBeNull();
                    expect(copiesOpen()).toBe(alreadyOpen);
                } else {
                    expect(store.read(copyId)).toBeNull();
                    expect(copiesOpen()).toBeNull();
                }
                if (scenario === 'audience changed') {
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Helena'));
                    await screen.pressByTestIdAsync(`${prefix}-approve`);
                    await vi.waitFor(() => expect(decisions).toHaveLength(1));
                    expect(decisions[0]).toMatchObject({ narrowedInput: { reviewedAudience: 'changed' } });
                }
            } else {
                await vi.waitFor(() => expect(decisions).toHaveLength(1));
                expect(decisions[0]).toMatchObject({ narrowedInput: { reviewedAudience: 'shown' } });
                if (scenario === 'lost reply') {
                    await vi.waitFor(() => expect(failureText()).toContain(lostPost));
                    expect(screen.findByTestId(`${prefix}-failure-details-toggle`)).toBeNull();
                    await screen.pressByTestIdAsync(`${prefix}-approve`);
                    await vi.waitFor(() => expect(decisions).toHaveLength(2));
                }
                expect(fixture.messages.filter(message => message.localId === localId)).toHaveLength(1);
                const posted = JSON.stringify(fixture.messages.at(-1)?.content);
                expect(posted).toContain(taskResultWords);
                expect(posted).not.toContain(sourceId);
                expect(posted.includes(copyId)).toBe(scenario !== 'omit on older Home');
                if (scenario === 'omit on older Home') {
                    expect(comparedAudience).toBe(false);
                }
            }
            if (scenario !== 'omit on older Home') {
                expect(store.readPlainBody(copyId)).toBe('The exact edition.');
                expect(store.readGrants(copyId).map(row => row.principal)).toEqual([(changed ? laterGrant : originalGrant).principal]);
                expect(homes.requestsFor('/v1/artifacts').filter(request => request.method === 'POST'
                    && (request.input as { id?: string } | null)?.id === copyId)).toHaveLength(1);
            } else expect(store.read(copyId)).toBeNull();
        } finally {
            await screen.unmount();
        }
    },
);

/** The App with its Tasks plugin in place. A `resolve` stands for the plugin's own reader of picked Tasks. */
async function tasksAppForTests(serverId: string, serverIdentityId: string,
    resolve?: import('@happier-dev/plugin-sdk').PluginWorkItemsRuntime['resolve']) {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createExternalWorkItemsPluginFixture } = await import('@/dev/testkit/fixtures/workItemsPlugin');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
    const { PluginContributesV2Schema } = await import('@happier-dev/protocol/plugins/contributions/v2');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the signed-in Discussion Account');
    const { pluginId } = INTERNAL_TASK_SOURCE_V1;
    const installed = createExternalWorkItemsPluginFixture({});
    const { version: pluginVersion } = installed.plugin.manifest;
    const contributes = PluginContributesV2Schema.parse(installed.plugin.manifest.contributes);
    const executionOrigin = { serverIdentityId,
        materializationRef: { pluginId, machineId: 'machine', materializationId: 'current' } };
    const source = { id: `${pluginId}/work-items`, pluginId, pluginVersion, occurrenceId: 'current',
        definition: contributes.workItems[0]!, executionOrigin };
    const composition = getInstalledPluginUiClientExecutableComposition();
    if (resolve) {
        const cache = createPluginReactNativeBundleCache();
        const target = { ...installed.client, platform: 'web' as const };
        const identity = { pluginId, contributionId: 'work-items', platform: target.platform, artifactId: target.artifactId,
            artifactDigest: `sha256:${'a'.repeat(64)}` as const };
        cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new Uint8Array([0]) });
        const activate: typeof installed.activateClient = api => api.workItems.register('work-items', { ...installed.runtime, resolve });
        expect(await composition.reconcile([{ pluginId, pluginVersion, contributes, target, executionOrigin, occurrenceId: source.occurrenceId,
            hostUiApiRange: '^1.0.0', authority: { serverId, machineId: 'machine' }, cache, identity,
            moduleReference: { exportName: target.exportName }, accountLifetime, isCurrent: accountLifetime.isCurrent,
            backend: { backendId: 'commonJs', available: true, async loadInstalledBundle() { return activate; } },
        }])).toMatchObject([{ result: { ok: true } }]);
    }
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, workItemsById: { [source.id]: source } };
    return {
        wrap: (children: React.ReactNode) => <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection, accountLifetime,
            interactionEnabled: true, pluginBrowserProjection: null, phase: 'current', machineId: 'machine', serverId,
            platform: 'web', clientExecutableActivation: { status: 'ready' },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
        }}>{children}</AppShellPluginUiProjectionValueProvider>,
        unload: () => composition.reconcile([]),
    };
}

it.each([2, 20])('acquires %i cold Task workers while Discussion Details is open', async count => {
    const { serverId, serverUrl, scope, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const { createTodoItemV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
    const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { storage } = await import('@/sync/domains/state/storage');
    const { readSessionListRowForServerId } = await import('@/sync/domains/session/listing/sessionListRowStateLookup');
    const { getVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { t } = await import('@/text');
    const discussionId = 'committed-thread';
    expect((await client.create({ creationLocalId: 'parcel', messageLocalId: 'parcel-root', title: 'Parcel',
        content: { v: 1, parts: [{ t: 'text', text: 'Where is the parcel?' }] } })).kind).toBe('succeeded');
    const ids = Array.from({ length: count }, (_, index) => `parcel-worker-${index}`);
    for (const id of ids) {
        homes.answer(serverId, `GET /v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(createSessionFixture({
            id, serverId, metadata: { path: '/repo', host: 'box', machineId: 'machine', summary: { text: id, updatedAt: 1 } },
        })) });
    }
    const task = { ...createTodoItemV1({ id: 'parcel', title: 'Check the parcel', state: 'completed', discussion: { serverId, discussionId } }, 2),
        notes: '> **Alice**\n> Where is the parcel?',
        linkedSessions: Object.fromEntries(ids.map(sessionId => [sessionId,
            { title: '', linkedAt: 2, session: { ...scope, sessionId } }])),
    };
    homes.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: [{
        taskId: task.id, ownerAccountId: scope.accountId, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
        version: 1, content: { t: 'plain', v: task },
    }] }) });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
    function PaneControls() { pane.current = useAppPaneScope(`discussion:${discussionId}`); return null; }
    const screen = await renderScreen(<AppPaneProvider><PaneControls /><DiscussionPaneHost discussionId={discussionId} scope={scope} main={
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
    } /></AppPaneProvider>);
    const reads = () => ids.map(id => homes.requests.filter(request =>
        new URL(request.serverUrl).origin === new URL(serverUrl).origin
        && request.method === 'GET' && request.path.split('?')[0] === `/v2/sessions/${id}`).length);
    const retained = () => getVisibleSessionListSurfaces().filter(address => address.serverId === serverId && ids.includes(address.sessionId))
        .map(address => address.sessionId).sort();
    const lineId = `session-discussion-made-task-${internalTaskLocalRefV1(task.id).entryId}`;
    try {
        await vi.waitFor(() => expect(screen.findByTestId(lineId)).not.toBeNull());
        await flushHookEffects();
        expect(screen.getTextContent(screen.findByTestId(lineId)!)).toContain(task.title);
        expect(screen.getTextContent(screen.findByTestId(lineId)!)).toContain(t('session.collaboration.discussion.work.youMadeFrom', { count: 1 }));
        expect(screen.findByTestId(`${lineId}-done`)).not.toBeNull();
        expect.soft(retained()).toEqual([]);
        expect.soft(reads().reduce((sum, readsForWorker) => sum + readsForWorker, 0)).toBe(0);

        await act(async () => { pane.current!.openRight({ tabId: 'discussionDetails' }); });
        await vi.waitFor(() => expect(screen.findByTestId('discussion-details-tab')).not.toBeNull());
        await vi.waitFor(() => expect(reads()).toEqual(ids.map(() => 1)));
        await vi.waitFor(() => {
            const rows = storage.getState().sessionListRowsByServerId;
            expect(ids.every(id => readSessionListRowForServerId(rows, serverId, id))).toBe(true);
        });
        expect(retained()).toEqual([...ids].sort());

        await act(async () => { pane.current!.closeRight(); });
        await vi.waitFor(() => expect(screen.findByTestId('discussion-details-tab')).toBeNull());
        await flushHookEffects();
        expect.soft(retained()).toEqual([]);
        expect(reads()).toEqual(ids.map(() => 1));
    } finally {
        await screen.unmount();
    }
});

it('makes a linked worker’s question available in Inbox with Discussion Details closed', async () => {
    const { serverId, scope, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { InboxModelBoundary, useInboxModel } = await import('@/hooks/inbox/useInboxModel');
    const { useInboxQuestions } = await import('@/components/inbox/questions/inboxQuestions');
    const { SessionQuestionContextV1Schema } = await import('@happier-dev/protocol/sessions/permissions/v1');
    const { TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const { createTodoItemV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
    const { createPlainSessionByIdResponseFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { storage } = await import('@/sync/domains/state/storage');
    const discussionId = 'committed-thread';
    const sessionId = 'parcel-worker';
    const requestId = 'parcel-question';
    const questionText = 'Which address should I use?';
    const now = Date.now();
    const session = createSessionFixture({ id: sessionId, serverId, active: true, activeAt: now, updatedAt: now,
        viewer: createSessionViewerFixture({ attention: { needsAttention: true,
            reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' } }),
        metadata: { path: '/repo', host: 'box', machineId: 'machine', summary: { text: 'Parcel worker', updatedAt: now } },
        pendingUserActionRequestCount: 1, pendingRequestObservedAt: now,
        agentState: { requests: { [requestId]: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: now,
            arguments: { questions: [{ question: questionText }] },
            questionV1: SessionQuestionContextV1Schema.parse({ mode: 'wait', lasting: false, type: 'decision' }),
        } } },
    });
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
    expect((await client.create({ creationLocalId: 'parcel', messageLocalId: 'parcel-root', title: 'Parcel',
        content: { v: 1, parts: [{ t: 'text', text: 'Send the parcel.' }] } })).kind).toBe('succeeded');
    const tasks = ['Check the address', 'Pack the parcel'].map((title, index) => ({
        ...createTodoItemV1({ id: `parcel-${index}`, title, discussion: { serverId, discussionId } }, index + 2),
        notes: '> **Alice**\n> Send the parcel.',
        linkedSessions: { [sessionId]: { title: '', linkedAt: index + 2, session: { ...scope, sessionId } } },
    }));
    homes.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: tasks.map(task => ({
        taskId: task.id, ownerAccountId: scope.accountId, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
        version: 1, content: { t: 'plain', v: task },
    })) }) });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    // The independently visible Session list already has this worker's pending cue.
    await act(async () => { storage.setState(state => ({
        sessions: { ...state.sessions, [sessionId]: session },
        ordinarySessionListMembershipByServerId: { ...state.ordinarySessionListMembershipByServerId, [serverId]: [sessionId] },
        sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
            [serverId]: { [sessionId]: createSessionListRenderableSessionFixture({ ...session, hasPendingUserActionRequests: true }) } },
    })); });
    const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
    function PaneControls() { pane.current = useAppPaneScope(`discussion:${discussionId}`); return null; }
    const inbox = { questions: [] as ReturnType<typeof useInboxQuestions> };
    function InboxQuestions() {
        const model = useInboxModel();
        inbox.questions = useInboxQuestions(model.items, model);
        return null;
    }
    const screen = await renderScreen(<AppPaneProvider><PaneControls /><DiscussionPaneHost discussionId={discussionId} scope={scope} main={
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
    } /><InboxModelBoundary><InboxQuestions /></InboxModelBoundary></AppPaneProvider>);
    const detailsQuestionId = `discussion-details-question-${requestId}`;
    const expectInboxQuestion = () => expect(inbox.questions.map(({ member }) => ({ id: member.request.id, address: member.address })))
        .toContainEqual({ id: requestId, address: { serverId, sessionId } });
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Check the address'));
        await vi.waitFor(expectInboxQuestion);
        expect(screen.findByTestId(detailsQuestionId)).toBeNull();

        await act(async () => { pane.current!.openRight({ tabId: 'discussionDetails' }); });
        await vi.waitFor(() => expect(screen.findByTestId(detailsQuestionId)).not.toBeNull());
        expect(screen.getTextContent().split(questionText)).toHaveLength(2);
        expectInboxQuestion();

        await act(async () => { pane.current!.closeRight(); });
        await vi.waitFor(() => expect(screen.findByTestId(detailsQuestionId)).toBeNull());
        expectInboxQuestion();
    } finally {
        await screen.unmount();
    }
});

it('shares Task reads across open and reopened Discussions with Details closed', async () => {
    const { serverId, serverIdentityId, scope, fixture, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { buildTaskResourceChangeEntityIdV1, TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const { TaskResourceSelectionV1Schema } = await import('@happier-dev/protocol/todos/taskResourceV1');
    const { publishActivePluginCollectionChanges } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { INTERNAL_TASK_LIST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/internalTaskActionIdsV1');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const { t } = await import('@/text');
    const first = 'committed-thread';
    const second = 'second-thread';
    const create = (id: string) => client.create({ creationLocalId: id, messageLocalId: `${id}-root`, title: id,
        content: { v: 1, parts: [{ t: 'text', text: 'Can we check the receipt?' }] } });
    expect((await create(first)).kind).toBe('succeeded');
    answerDiscussionThreadForTests(homes, serverId, { discussionId: second, loseCreate: false, loseFirstRejoin: false });
    expect((await create(second)).kind).toBe('succeeded');

    const makeTask = (taskId: string, title: string, version: number, discussionId = first, done = version > 1) => {
        const createdAt = fixture.messages[0]!.createdAt + 1;
        return { ownerAccountId: 'alice', taskId, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version,
            content: { t: 'plain', v: { id: taskId, title, notes: '> **Alice**\n> Can we check the receipt?',
                done, createdAt, updatedAt: createdAt + version, discussion: { serverId, discussionId } } } };
    };
    const tasks = [makeTask('receipt', 'Check the receipt', 1), makeTask('invoice', 'Check the invoice', 1, second),
        makeTask('stamps', 'Buy stamps', 1), makeTask('letter', 'Write the letter', 1)];
    const reads: Array<unknown> = [];
    homes.answer(serverId, 'GET /v1/tasks', { select: (_input, { url }) => {
        const query = new URL(url).searchParams.get('selection');
        const selection = query ? TaskResourceSelectionV1Schema.parse(JSON.parse(query)) : null;
        reads.push(selection);
        return { body: TaskResourcesListResponseV1Schema.parse(selection
            ? { selectionApplied: true, tasks: tasks.filter(task => selection.tasks.some(address =>
                address.taskId === task.taskId && address.ownerAccountId === task.ownerAccountId)) }
            : { tasks }) };
    } });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    // The Tasks plugin answers for picked Tasks from a whole list of its own.
    const { wrap, unload } = await tasksAppForTests(serverId, serverIdentityId, async ({ itemIds }) => {
        await scopedHomeActionExecutor(scope)(INTERNAL_TASK_LIST_ACTION_ID_V1, {}, { surface: 'ui', authority: 'present_user' });
        return Object.fromEntries(itemIds.map(id => [id, { title: 'A Task', category: 'started' as const, linkedSessions: [],
            page: { pageId: 'tasks', subPath: id } }]));
    });
    const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
    function PaneControls() { pane.current = useAppPaneScope(`discussion:${first}`); return null; }
    const show = (...ids: string[]) => wrap(<>{ids.map(id => <AppPaneProvider key={id}>
        {id === first && <PaneControls />}
        <DiscussionPaneHost discussionId={id} scope={scope} main={
            <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: id }} active standaloneSurface />
        } />
    </AppPaneProvider>)}</>);
    const screen = await renderScreen(show(first));
    const row = (taskId: string) => screen.findByTestId(`session-discussion-made-task-${internalTaskLocalRefV1(taskId).entryId}`);
    const changed = (taskId: string, cursor: number) => publishActivePluginCollectionChanges([{
        cursor, kind: 'kv', changedAt: cursor, entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: 'alice', taskId }),
    }], undefined, scope);
    const selected = (taskId: string) => ({ kind: 'ids', tasks: [{ ownerAccountId: 'alice', taskId }] });
    try {
        await vi.waitFor(() => {
            expect(row('receipt')).not.toBeNull();
            expect(screen.getTextContent(row('receipt')!)).toContain('Check the receipt');
            expect(screen.getTextContent(row('receipt')!)).toContain(t('session.collaboration.discussion.work.youMadeFrom', { count: 1 }));
        });
        approvalRouterPush.mockClear();
        await vi.waitFor(async () => {
            await screen.pressByTestIdAsync(`session-discussion-made-task-${internalTaskLocalRefV1('receipt').entryId}-open`);
            expect(JSON.stringify(approvalRouterPush.mock.lastCall)).toContain(internalTaskLocalRefV1('receipt').entryId);
        });
        const receiptDone = `session-discussion-made-task-${internalTaskLocalRefV1('receipt').entryId}-done`;
        expect(screen.findByTestId(receiptDone)).toBeNull();
        expect(reads).toEqual([null]);
        expect(row('invoice')).toBeNull();
        expect(screen.findByTestId('discussion-details-tab')).toBeNull();

        await screen.update(show(first));
        await act(async () => screen.root.findByType(AgentInput).props.onChangeText?.('Draft'));
        expect(screen.root.findByType(AgentInput).props.value).toBe('Draft');
        await act(async () => { pane.current!.openRight({ tabId: 'discussionDetails' }); });
        await vi.waitFor(() => expect(screen.findByTestId('discussion-details-tab')).not.toBeNull());
        await act(async () => { pane.current!.closeRight(); });
        await vi.waitFor(() => expect(screen.findByTestId('discussion-details-tab')).toBeNull());
        expect(reads).toEqual([null]);

        await screen.update(show(first, second));
        await vi.waitFor(() => expect(row('invoice')).not.toBeNull());
        expect(reads).toEqual([null]);

        await act(async () => {
            tasks[0] = makeTask('receipt', 'Receipt checked', 2);
            changed('receipt', 10);
        });
        await vi.waitFor(() => expect(screen.getTextContent(row('receipt')!)).toContain('Receipt checked'));
        expect(screen.findByTestId(receiptDone)).not.toBeNull();
        expect(screen.getTextContent(row('receipt')!)).toContain(t('workStatus.pieces.done'));
        expect(reads).toEqual([null, selected('receipt')]);

        await act(async () => {
            tasks[0] = makeTask('receipt', 'Receipt opened again', 3, first, false);
            changed('receipt', 11);
        });
        await vi.waitFor(() => expect(screen.getTextContent(row('receipt')!)).toContain('Receipt opened again'));
        expect(screen.findByTestId(receiptDone)).toBeNull();
        expect(reads).toEqual([null, selected('receipt'), selected('receipt')]);

        await act(async () => {
            tasks.push(makeTask('follow-up', 'File the receipt', 1));
            changed('follow-up', 12);
        });
        await vi.waitFor(() => expect(row('follow-up')).not.toBeNull());
        expect(reads).toEqual([null, selected('receipt'), selected('receipt'), selected('follow-up')]);

        await screen.update(show());
        await screen.update(show(second));
        await vi.waitFor(() => expect(row('invoice')).not.toBeNull());
        expect(reads).toEqual([null, selected('receipt'), selected('receipt'), selected('follow-up')]);
        expect(row('receipt')).toBeNull();
    } finally {
        await screen.unmount();
        await unload();
    }
});

it('shows a made Task with Details closed once the Home answers again after a failed first read', async () => {
    const { serverId, serverIdentityId, scope, fixture, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const discussionId = 'committed-thread';
    expect((await client.create({ creationLocalId: discussionId, messageLocalId: 'root', title: 'Receipts',
        content: { v: 1, parts: [{ t: 'text', text: 'Can we check the receipt?' }] } })).kind).toBe('succeeded');
    const createdAt = fixture.messages[0]!.createdAt + 1;
    let answering = false;
    let failed = 0;
    homes.answer(serverId, 'GET /v1/tasks', { select: () => {
        if (!answering) { failed += 1; return { status: 503, body: { error: 'unavailable' } }; }
        return { body: TaskResourcesListResponseV1Schema.parse({ tasks: [{ ownerAccountId: 'alice', taskId: 'receipt', access: 'owner',
            encryptionMode: 'plain', encryptedDataKey: null, version: 1, content: { t: 'plain', v: { id: 'receipt',
                title: 'Check the receipt', notes: '> **Alice**\n> Can we check the receipt?', done: false, createdAt,
                updatedAt: createdAt, discussion: { serverId, discussionId } } } }] }) };
    } });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    const { wrap } = await tasksAppForTests(serverId, serverIdentityId);
    const screen = await renderScreen(wrap(<AppPaneProvider><DiscussionPaneHost discussionId={discussionId} scope={scope} main={
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
    } /></AppPaneProvider>));
    const row = () => screen.findByTestId(`session-discussion-made-task-${internalTaskLocalRefV1('receipt').entryId}`);
    try {
        await vi.waitFor(() => expect(failed).toBeGreaterThan(0));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Can we check the receipt?'));
        expect(row()).toBeNull();
        answering = true;
        await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }));
        await vi.waitFor(() => expect(screen.getTextContent(row()!)).toContain('Check the receipt'));
        expect(screen.findByTestId('discussion-details-tab')).toBeNull();
    } finally {
        await screen.unmount();
    }
});

it.each(['empty', 'returned Tasks'] as const)('shows only populated work groups in Discussion Details (%s)', async contents => {
    const { serverId, serverIdentityId, scope, fixture, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { t } = await import('@/text');
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const discussionId = 'committed-thread';
    const privateTitle = 'Review the cross-account report';
    const postedEditionId = '11111111-1111-4111-8111-111111112940';
    const postedEditionTitle = 'Delivery prices';
    const populated = contents === 'returned Tasks';
    expect((await client.create({ creationLocalId: 'results', messageLocalId: 'results-root', title: 'Release discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'What did the checks find?' }] } })).kind).toBe('succeeded');
    const entryFor = (id: string, owner: string) => ({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, owner) });
    const linked = entryFor('carriers', 'bob');
    const linkedTitle = 'Compare the carriers';
    if (populated) {
        fixture.messages.push(
            { ...fixture.messages[0]!, id: 'my-result', seq: 2, localId: 'task-return-receipt',
                producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: 'release-agent' }),
                content: { t: 'plain', v: taskReturnContent('receipt', 'alice') } },
            { ...fixture.messages[0]!, id: 'other-result', seq: 3, localId: null, authorAccountId: 'bob',
                accountActor: { v: 1, accountId: 'bob', profile: null },
                producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: 'report-agent' }),
                content: { t: 'plain', v: { v: 1, parts: [
                    ...taskReturnContent('report', 'bob', privateTitle).parts,
                    buildReturnedTaskEditionPart(postedEditionId, postedEditionTitle),
                ] } } },
            { ...fixture.messages[0]!, id: 'result-reply', seq: 4, localId: null, replyTarget: { kind: 'message', messageId: 'other-result' },
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'I can ask the haulier.' }] } } },
        );
    }
    homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { body: await createWorkflowRunListStorageFixture({
        definition: createWorkflowDefinitionFixture(), runs: [],
    }) });
    homes.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: populated ? [{
        taskId: 'receipt', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
        content: { t: 'plain', v: { id: 'receipt', title: taskResultTitle, done: true, createdAt: 1, updatedAt: 2 } },
    }, {
        taskId: 'carriers', ownerAccountId: 'bob', access: 'view', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
        content: { t: 'plain', v: { id: 'carriers', title: linkedTitle, done: true, createdAt: 1, updatedAt: 2,
            createdBy: 'bob', discussion: { serverId, discussionId } } },
    }] : [] }) });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    const { wrap } = await tasksAppForTests(serverId, serverIdentityId);
    const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
    function PaneControls() { pane.current = useAppPaneScope(`discussion:${discussionId}`); return null; }
    const { PluginDetailsActionNavigationContext } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
    // The pane beside the conversation takes the first open and refuses the second.
    const besides: unknown[] = [];
    const beside = { targetKind: 'app' as const, openSurface: (request: unknown) => {
        besides.push(request);
        return besides.length === 1 ? { ok: true as const } : { ok: false as const, code: 'unavailable' as const, reason: 'no_pane' };
    } };
    const screen = await renderScreen(wrap(<AppPaneProvider><PaneControls /><DiscussionPaneHost discussionId={discussionId} scope={scope} main={
        <PluginDetailsActionNavigationContext.Provider value={beside}>
            <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
        </PluginDetailsActionNavigationContext.Provider>
    } /></AppPaneProvider>));
    try {
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('What did the checks find?');
            expect(homes.requestsFor('/v1/tasks').length).toBeGreaterThan(0);
        });
        if (populated) {
            const ownCard = 'session-discussion-task-result-my-result';
            const otherCard = 'session-discussion-task-result-other-result';
            await vi.waitFor(() => expect(screen.findHostByTestId(`${ownCard}-open`)).not.toBeNull());
            approvalRouterPush.mockClear();
            await screen.pressByTestIdAsync(`${ownCard}-open`);
            expect(besides).toMatchObject([{ instanceKey: expect.stringContaining('receipt') }]);
            expect(approvalRouterPush).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync(`${ownCard}-open`);
            expect(JSON.stringify(approvalRouterPush.mock.lastCall)).toContain(internalTaskLocalRefV1('receipt', 'alice').entryId);
            expect(screen.getTextContent(screen.findByTestId(ownCard)!)).toContain(taskResultTitle);
            expect(screen.getTextContent(screen.findByTestId(ownCard)!)).toContain(taskResultWords);
            expect(screen.findByTestId(otherCard)).not.toBeNull();
            expect(screen.getTextContent(screen.findByTestId(otherCard)!)).toContain(privateTitle);
            expect(screen.getTextContent(screen.findByTestId(otherCard)!)).toContain(taskResultWords);
            expect(screen.findByTestId(`${otherCard}-open`)).toBeNull();
            const quote = screen.getTextContent(screen.findByTestId('discussion-reply-quote-result-reply')!);
            expect(quote).toContain(taskResultWords);
            expect(quote).not.toContain(privateTitle);
            expect(quote).not.toContain('[');
            const edition = 'session-discussion-message-content-other-result-returned';
            expect(screen.getTextContent(screen.findByTestId(edition)!)).toContain(postedEditionTitle);
            await screen.pressByTestIdAsync(edition);
            expect(JSON.stringify(approvalRouterPush.mock.lastCall)).toContain(postedEditionId);
        }
        await act(async () => { pane.current!.openRight({ tabId: 'discussionDetails' }); });
        await vi.waitFor(() => expect(screen.findByTestId('discussion-details-tab')).not.toBeNull());
        const resultsLabel = t('session.collaboration.discussion.work.results');
        const linkedLabel = t('session.collaboration.discussion.work.linked');
        if (populated) {
            const row = `discussion-details-task-${linked.entryId}`;
            await vi.waitFor(() => expect(screen.findHostByTestId(row)).not.toBeNull());
            expect(screen.getTextContent()).toContain(resultsLabel);
            expect(screen.getTextContent()).toContain(linkedLabel);
            expect(screen.findByTestId('discussion-details-result-other-result')).not.toBeNull();
            expect(screen.getTextContent(screen.findHostByTestId(row)!)).toContain(linkedTitle);
            expect(screen.getTextContent()).not.toContain('workStatus.');
            await screen.pressByTestIdAsync(row);
            expect(JSON.stringify(approvalRouterPush.mock.lastCall)).toContain(linked.entryId);
        } else {
            expect(screen.getTextContent()).not.toContain(resultsLabel);
            expect(screen.getTextContent()).not.toContain(linkedLabel);
        }
    } finally {
        await screen.unmount();
    }
});

it('names a Task’s comments after the Task, leads to it and claims no readers of its own', async () => {
    const { serverId, scope, client, fixture } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('@happier-dev/protocol/tasks/entryRefV1');
    const { defaultDiscussionTaskTitleV1 } = await import('@happier-dev/protocol/actions/discussionActionFamily');
    const { TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const { DiscussionRosterFaces, formatDiscussionRosterLine } = await import('./DiscussionParticipantsPopover');
    const { t } = await import('@/text');
    const entry = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('fence') };
    expect((await client.create({ creationLocalId: 'fence', messageLocalId: 'fence-root', title: defaultDiscussionTaskTitleV1(entry),
        content: { v: 1, parts: [{ t: 'text', text: 'Sticks of two metres' }] } })).kind).toBe('succeeded');
    fixture.stored()!.discussion.anchor = { kind: 'task', entry };
    homes.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: [{
        taskId: 'fence', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
        content: { t: 'plain', v: { id: 'fence', title: 'Order the fence', done: false, createdAt: 1, updatedAt: 1 } } }] }) });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const shell = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current' as const,
        interactionEnabled: true, machineId: null, serverId, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime(),
        reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {} };
    const grants = homes.requestsFor('/v1/tasks/alice/fence/grants').length;
    homes.answer(serverId, 'GET /v1/tasks/alice/fence/grants', { body: { taskId: 'fence', ownerAccountId: 'alice', access: 'owner', grants: [] } });
    const show = vi.spyOn(Modal, 'show').mockReturnValue('task-readers');
    const discussion = <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId: 'committed-thread' }} active standaloneSurface />;
    const screen = await renderScreen(<AppPaneProvider><AppShellPluginUiProjectionValueProvider value={shell}>{discussion}</AppShellPluginUiProjectionValueProvider></AppPaneProvider>);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Order the fence'));
        expect(screen.getTextContent()).not.toContain(defaultDiscussionTaskTitleV1(entry));
        expect(screen.getTextContent(screen.findHostByTestId('session-discussion-anchor')!)).toContain(t('sessionWork.cameBack.toTask.openTask'));
        // The roster names only this person: who reads a Task's comments is in the Task's own sharing window.
        await screen.pressByTestIdAsync('discussion-participants-toggle');
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
            taskId: 'fence', ownerAccountId: 'alice', scope }) }));
        expect(screen.findHostByTestId('discussion-participants-done')).toBeNull();
        const header = screen.getTextContent(screen.findHostByTestId('session-discussion-header')!);
        expect(header).not.toContain(formatDiscussionRosterLine({ peopleCount: 1, agentCount: 0, inherited: false, viewerIsOwner: true }));
        expect(header).not.toContain(t('session.collaboration.discussion.participants.invitedOnly'));
        expect(screen.findAllByType(DiscussionRosterFaces)).toHaveLength(0);
        // The general title never reaches the tab: the name this page gives it does.
        const { readDiscussionTitle } = await import('@/sync/ops/discussions/useDiscussionRepositorySnapshot');
        expect(readDiscussionTitle({ serverId, discussionId: 'committed-thread' })).toBeNull();
    } finally {
        show.mockRestore();
        await screen.unmount();
    }

    // Beside its page the People tab is that same window.
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
    function PaneControls() { pane.current = useAppPaneScope('discussion:committed-thread'); return null; }
    const page = await renderScreen(<AppPaneProvider><AppShellPluginUiProjectionValueProvider value={shell}><PaneControls />
        <DiscussionPaneHost discussionId="committed-thread" scope={scope} main={discussion} /></AppShellPluginUiProjectionValueProvider></AppPaneProvider>);
    try {
        await act(async () => { pane.current!.openRight({ tabId: 'discussionParticipants' }); });
        await vi.waitFor(() => expect(homes.requestsFor('/v1/tasks/alice/fence/grants').length).toBeGreaterThan(grants));
        expect(page.findByTestId('discussion-participants-tab')).not.toBeNull();
        expect(page.getTextContent()).not.toContain(t('session.collaboration.discussion.participants.privateNote'));
    } finally {
        await page.unmount();
    }
});

it.each(['copy', 'send', 'ask', 'task'] as const)('handles %s when a chosen Discussion message is missing after reconnect', async verb => {
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability/v1');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui/declarationProjection');
    const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-triage/manifest');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { installBrowserClipboardBoundary } = await import('@/dev/testkit/harness/browserClipboardBoundary');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { storage } = await import('@/sync/domains/state/storage');
    const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { getSessionDraftSnapshot, writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { t } = await import('@/text');
    const { Modal } = await import('@/modal');
    const discussionId = 'committed-thread';
    const sessionId = 'selection-source';
    const sockets: Socket[] = [];
    const { serverId, scope, client, fixture } = await prepareDiscussionHome(socket => {
        configureConnectedServerSocketBoundary(socket);
        sockets.push(socket);
    }, { signedInActions: true });
    const created = await client.create({ creationLocalId: 'selection', messageLocalId: 'selection-root', title: 'Book delivery',
        content: { v: 1, parts: [{ t: 'text', text: 'Bring the blue book' }] } });
    expect(created.kind).toBe('succeeded');
    const discussion = fixture.stored()!.discussion;
    discussion.anchor = { kind: 'session', sessionId };
    discussion.publicReviewLinkV1 = { artifactId: 'book', shareId: 'review', everyoneSeesComments: false };
    discussion.messageSeq = 4;
    const root = fixture.messages[0]!;
    const extraMessage = (id: string, seq: number, value: string) => ({ ...root, id, seq, localId: id,
        content: { t: 'plain' as const, v: { v: 1 as const, parts: [{ t: 'text' as const, text: value }] } } });
    const intervening = extraMessage('selection-middle', 2, 'The shelf is open');
    const chosen = extraMessage('selection-chosen', 3, 'Leave it by the door');
    const last = extraMessage('selection-last', 4, 'Thank you');
    fixture.messages.push(intervening, chosen, last);
    let disconnected = false;
    homes.answer(serverId, `GET /v1/discussions/${discussionId}/messages`, { select: (_input, request) => {
        if (disconnected) return { dispatchThenFail: true };
        const messageId = new URL(request.url).searchParams.get('messageId');
        const after = Number(new URL(request.url).searchParams.get('afterSeq') ?? 0);
        return { body: { messages: fixture.messages.filter(row => row.seq > after && (messageId === null || row.id === messageId)),
            hasMoreOlder: false, messageSeq: discussion.messageSeq } };
    } });
    homes.answer(serverId, 'POST /v1/discussions/messages/read', { select: input => {
        const requested = DiscussionExactMessagesRequestV1Schema.parse(input);
        const ids = new Set(requested.messages.map(row => row.messageId));
        const { titleContent, keyReadiness, encryptionMode, dataEncryptionKey, taskKey } = discussion;
        return { body: { discussions: [{ discussionId, titleContent, keyContext: { keyReadiness, encryptionMode, dataEncryptionKey, taskKey },
            messages: fixture.messages.filter(row => ids.has(row.id)) }] } };
    } });
    const baseFeatures = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    const features = { ...baseFeatures, features: { ...baseFeatures.features, execution: { runs: { enabled: true } } } };
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const source = createSessionFixture({ id: sessionId, serverId, active: true, accessLevel: 'edit' });
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(source) });
    await act(async () => { storage.getState().applySessions([source]); });
    await act(async () => { writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Existing delivery notes' } }); });
    const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(
        PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST)), 'web');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const clipboard = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    installBrowserClipboardBoundary(clipboard);
    const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
    function PaneControls() { pane.current = useAppPaneScope(`discussion:${discussionId}`); return null; }
    const show = (messageId?: string) => <AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
        machineId: null, serverId, platform: 'web', accountLifetime,
        reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {},
    }}><AppPaneProvider><PaneControls /><DiscussionDetailsView
        target={{ kind: 'discussion', address: { serverId }, discussionId, messageId }} active standaloneSurface />
    </AppPaneProvider></AppShellPluginUiProjectionValueProvider>;
    const screen = await renderScreen(show());
    const bar = (): React.ComponentProps<typeof SelectionActionBar> => screen.root.findAllByType(SelectionActionBar)
        .find(node => node.props.testID === 'transcript-selection-toolbar')!.props;
    const action = () => bar().actions.find(item => item.testID === ({
        copy: 'transcript-selection-copy', send: 'transcript-selection-send',
        ask: 'session-discussion-selection-ask-agent', task: 'session-discussion-selection-make-task',
    })[verb])!;
    const select = async (id: string) => {
        const menu = screen.root.findAllByType(DropdownMenu).find(node => node.props.testID === `session-discussion-message-menu-${id}`);
        if (menu) await act(async () => { menu.props.onSelect('select'); });
        else await screen.pressByTestIdAsync(`session-discussion-select-${id}`);
    };
    const reconcileSnapshot = () => act(async () => publishHomeAccountChange(serverId, undefined, { source: 'snapshot' }));
    const restoreChosenMessage = async () => {
        fixture.messages.splice(2, 0, chosen);
        await screen.update(show(chosen.id));
        await vi.waitFor(() => expect(action().disabled).toBe(false));
        await screen.update(show());
    };
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Leave it by the door'));
        await select(root.id);
        await select(chosen.id);
        await vi.waitFor(() => expect(action()?.disabled).toBe(false));
        expect(bar().count).toBe(2);

        const connected = sockets.filter(socket => socket.connected);
        expect(connected.length).toBeGreaterThan(0);
        await act(async () => {
            disconnected = true;
            for (const socket of connected) socket.disconnect();
            fixture.messages.splice(2, 1);
        });
        await act(async () => {
            disconnected = false;
            for (const socket of connected) socket.connect();
        });
        await reconcileSnapshot();
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Leave it by the door'));

        const draft = getSessionDraftSnapshot(scope, { kind: 'session', sessionId });
        expect(draft).not.toBeNull();
        const tabs = pane.current!.scopeState?.details.tabs;
        const showError = vi.spyOn(Modal, 'alert');
        try {
            await act(async () => { await action().onPress(); });
            expect.soft(showError.mock.calls).not.toContainEqual([t('common.error'), t('session.collaboration.discussion.selection.makeTaskError')]);
        } finally {
            showError.mockRestore();
        }
        expect.soft(bar().count).toBe(2);
        expect.soft(bar().status).toBe(t('session.collaboration.discussion.contentUnavailable'));
        expect.soft(action()?.disabled).toBe(true);
        expect.soft(clipboard).not.toHaveBeenCalled();
        expect.soft(getSessionDraftSnapshot(scope, { kind: 'session', sessionId })).toEqual(draft);
        expect.soft(pane.current!.scopeState?.details.tabs).toEqual(tabs);

        if (verb === 'ask') {
            await restoreChosenMessage();
            await act(async () => { await action().onPress(); });
            const opened = pane.current!.scopeState?.details.tabs.find(tab => tab.kind === 'executionRunLauncher');
            expect(opened?.resource).toMatchObject({
                initialInstructions: expect.stringMatching(/Bring the blue book[\s\S]*Leave it by the door/u),
                source: { messageIds: [root.id, chosen.id] },
            });
            fixture.messages.splice(2, 1);
            await reconcileSnapshot();
            await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Leave it by the door'));
            expect(pane.current!.scopeState?.details.tabs.find(tab => tab.key === opened?.key)).toEqual(opened);
        }

        if (verb === 'copy') {
            await select(intervening.id);
            expect(bar().count).toBe(3);
            await select(intervening.id);
            expect(bar().count).toBe(2);
            await restoreChosenMessage();
            await act(async () => { await action().onPress(); });
            expect(clipboard).toHaveBeenLastCalledWith(expect.stringMatching(/Bring the blue book[\s\S]*Leave it by the door/u));

            fixture.messages.splice(2, 1);
            await reconcileSnapshot();
            await vi.waitFor(() => expect(bar().status).toBe(t('session.collaboration.discussion.contentUnavailable')));
            await screen.pressByTestIdAsync('transcript-selection-cancel');
            await select(root.id);
            expect(bar().count).toBe(1);
            await act(async () => { await action().onPress(); });
            expect(clipboard.mock.lastCall?.[0]).toContain('Bring the blue book');
            expect(clipboard.mock.lastCall?.[0]).not.toContain('Leave it by the door');
        }
    } finally {
        await screen.unmount();
    }
});

it.each(['own', 'shared'])('uses the current worker’s agent mark in Discussion Details after handover of %s Task', async whose => {
    const { serverId, scope, client } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
    const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
    const { ParticipantAgentMark } = await import('./DiscussionParticipantsPopover');
    const { buildTaskResourceChangeEntityIdV1, TaskResourcesListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const { bindTodoClaimV1, createTodoItemV1, transitionTodoClaimV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
    const { publishActivePluginCollectionChanges } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
    const { storage } = await import('@/sync/domains/state/storage');
    const discussionId = 'committed-thread';
    expect((await client.create({ creationLocalId: 'handover', messageLocalId: 'handover-root', title: 'Release discussion',
        content: { v: 1, parts: [{ t: 'text', text: 'Who is reviewing this?' }] } })).kind).toBe('succeeded');
    const first = { sessionId: 'first-worker' };
    const next = { sessionId: 'next-worker' };
    storage.getState().applySessions([
        createSessionFixture({ id: first.sessionId, serverId, metadata: { path: '/repo', host: 'box', machineId: 'machine',
            flavor: 'codex', homeDir: '/home/alice', summary: { text: 'First review', updatedAt: 1 } } }),
        createSessionFixture({ id: next.sessionId, serverId, metadata: { path: '/repo', host: 'box', machineId: 'machine',
            flavor: 'claude', homeDir: '/home/alice', summary: { text: 'Second review', updatedAt: 1 } } }),
    ]);
    const created = createTodoItemV1({ id: 'review', title: 'Review release', discussion: { serverId, discussionId } }, 1);
    // Somebody else's Task names this Account's Sessions by their full address.
    const shared = whose === 'shared';
    const started = bindTodoClaimV1(shared ? { ...created, linkedSessions: Object.fromEntries([first, next].map(({ sessionId }) =>
        [sessionId, { title: '', linkedAt: 1, session: { serverId, accountId: scope.accountId, sessionId } }])) } : created, first, 2);
    const ownerAccountId = shared ? 'somebody-else' : scope.accountId;
    let task = started;
    let version = 1;
    homes.answer(serverId, 'GET /v1/tasks', { select: () => ({ body: TaskResourcesListResponseV1Schema.parse({ tasks: [{
        taskId: task.id, ownerAccountId, access: shared ? 'edit' : 'owner', encryptionMode: 'plain', encryptedDataKey: null,
        version, content: { t: 'plain', v: task },
    }] }) }) });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
    function PaneControls() { pane.current = useAppPaneScope(`discussion:${discussionId}`); return null; }
    const screen = await renderScreen(<AppPaneProvider><PaneControls /><DiscussionPaneHost discussionId={discussionId} scope={scope} main={
        <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />
    } /></AppPaneProvider>);
    try {
        await act(async () => { pane.current!.openRight({ tabId: 'discussionDetails' }); });
        const row = `discussion-details-task-${internalTaskLocalRefV1(task.id, shared ? ownerAccountId : undefined).entryId}`;
        const agent = () => screen.findByTestId(row)?.findAllByType(ParticipantAgentMark)[0]?.props.agentId;
        await vi.waitFor(() => expect(agent()).toBe('codex'));

        const handover = transitionTodoClaimV1(started, 'started', { kind: 'take', replaceAttempt: first }, next,
            { ready: false, reason: 'task_claimed' }, 3, serverId);
        if (!handover.ok) throw new Error(handover.reason);
        expect(handover.todo.linkedSessions).toHaveProperty(first.sessionId);
        task = handover.todo;
        version = 2;
        await act(async () => {
            publishActivePluginCollectionChanges([{ kind: 'kv', cursor: 1, changedAt: 3,
                entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId, taskId: task.id }) }], undefined, scope);
        });
        await vi.waitFor(() => expect(agent()).toBe('claude'));
    } finally {
        await screen.unmount();
    }
});

it.each(['owner', 'Discussion-only invitee', 'inline item reader', 'deleted item', 'source link', 'public review'] as const)(
    'shows the right People surface for %s', async viewer => {
        const { serverId, scope, client, fixture, roster, setRoster } = await prepareDiscussionHome(undefined, { signedInActions: true });
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { DiscussionPaneHost } = await import('./DiscussionRightSidebar');
        const { t } = await import('@/text');
        const discussionId = 'committed-thread';
        const path = `/v1/discussions/${discussionId}`;
        const artifactId = '11111111-1111-4111-8111-111111112981';
        const doc = { ref: { kind: 'doc' as const, artifactId, serverId }, revision: { headerVersion: 1, bodyVersion: 1 } };
        expect((await client.create({ creationLocalId: 'doc-readers', messageLocalId: 'root', title: 'Read the report',
            content: { v: 1, parts: [{ t: 'text', text: 'Check the totals' }] } })).kind).toBe('succeeded');
        const discussion = fixture.stored()!.discussion;
        const inline = viewer === 'inline item reader';
        const itemComment = viewer === 'owner' || viewer === 'Discussion-only invitee' || inline;
        const viewerOwnsDiscussion = viewer === 'owner' || viewer === 'deleted item' || viewer === 'source link';
        const canOpenItem = viewer === 'owner' || inline;
        const ownerAccountId = viewerOwnsDiscussion ? 'alice' : 'person-0';
        const grantAccountId = viewerOwnsDiscussion ? 'person-0' : 'alice';
        const access = viewerOwnsDiscussion ? 'owner' : 'edit';
        const grants = inline ? [] : [{
            ...roster.grants[0]!, principal: { kind: 'account' as const, accountId: grantAccountId },
            createdByAccountId: ownerAccountId,
        }];
        homes.answer(serverId, `GET ${path}`, { body: { discussion: {
            ...discussion, ownerAccountId, access, anchor: viewer === 'public review' ? null : { kind: 'doc', doc },
            capabilities: { ...discussion.capabilities, manageAccess: viewerOwnsDiscussion },
            commentedArtifactId: itemComment ? artifactId : null, publicReviewHasGuestReaders: viewer === 'public review',
        } } });
        setRoster({ ...roster, ownerAccountId, access, grants });
        const grantsPath = `${path}/access/grants`;
        if (viewer === 'owner') {
            homes.answer(serverId, `GET ${grantsPath}`, { body: { discussionId, ownerAccountId, access, grants } });
            homes.answer(serverId, `DELETE ${grantsPath}`, { select: input => {
                expect(input).toEqual({ principal: grants[0]!.principal });
                setRoster({ ...roster, ownerAccountId, access, grants: [] });
                homes.answer(serverId, `GET ${grantsPath}`, { body: { discussionId, ownerAccountId, access, grants: [] } });
                return { body: { discussionId, ownerAccountId, access, grants: [], changed: true } };
            } });
        }
        if (canOpenItem) {
            const artifacts = homes.artifacts(serverId);
            artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
                id: artifactId, rawHeader: { kind: 'text', title: 'The report' }, title: 'The report',
                body: 'Totals', access: viewerOwnsDiscussion ? 'owner' : 'view', isDecrypted: true,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            }, ownerAccountId));
            if (inline) artifacts.seedAccountGrant(artifactId, scope.accountId, 'view');
        }
        const share = vi.spyOn(Modal, 'show').mockReturnValue('artifact-readers');
        const view = <DiscussionDetailsView target={{ kind: 'discussion', address: { serverId }, discussionId }} active standaloneSurface />;
        const pane = { current: null as ReturnType<typeof useAppPaneScope> | null };
        function PaneControls() { pane.current = useAppPaneScope(`discussion:${discussionId}`); return null; }
        const screen = await renderScreen(<AppPaneProvider>{inline ? <><PaneControls />
            <DiscussionPaneHost discussionId={discussionId} scope={scope} main={view} /></> : view}</AppPaneProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Check the totals'));
            if (inline) await act(async () => { pane.current!.openRight({ tabId: 'discussionParticipants' }); });
            else await screen.pressByTestIdAsync('discussion-participants-toggle');
            const panel = () => screen.findByTestId(inline ? 'discussion-participants-tab' : 'discussion-participants-panel')!;
            const note = itemComment ? t('shareSheet.documents.summary.commentReaders')
                : viewer === 'public review' ? t('shareSheet.documents.summary.reviewReaders')
                : t('session.collaboration.discussion.participants.privateNote');
            await vi.waitFor(() => expect(screen.getTextContent(panel())).toContain(note));
            if (grants.length > 0) {
                expect(panel().findAllByProps({ testID: `discussion-participants-share:discussion-participants-grant-account:${grantAccountId}` }).length)
                    .toBeGreaterThan(0);
            }
            if (canOpenItem) {
                await vi.waitFor(() => expect(screen.findByTestId('discussion-item-sharing')).not.toBeNull());
                await screen.pressByTestIdAsync('discussion-item-sharing');
                expect(share).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ artifactId }) }));
            } else {
                expect(screen.findByTestId('discussion-item-sharing')).toBeNull();
                expect(homes.requestsFor(`/v1/artifacts/${artifactId}/access/grants`)).toHaveLength(0);
            }
            if (itemComment || viewer === 'public review') {
                expect(screen.getTextContent(screen.findByTestId('session-discussion-header')!))
                    .not.toContain(t('session.collaboration.discussion.participants.invitedOnly'));
            }
            if (viewer === 'owner') {
                const controls = 'discussion-participants-share:discussion-participants';
                await screen.pressByTestIdAsync(`${controls}-level:account:person-0`);
                await screen.pressByTestIdAsync(`${controls}-remove:account:person-0`);
                await vi.waitFor(() => expect(screen.getTextContent(panel())).not.toContain('Person 0'));
                await screen.pressByTestIdAsync('discussion-participants-toggle');
                await screen.pressByTestIdAsync('session-discussion-invite');
                await screen.pressByTestIdAsync('discussion-invite-access');
                expect(screen.getTextContent()).toContain('Who has access');
                expect(screen.getTextContent()).not.toContain('Person 0');
            }
        } finally {
            share.mockRestore();
            await screen.unmount();
        }
    });

it('keeps the Discussion page idle on a saved Doc body version while People is closed', async () => {
    const { serverId, client, fixture } = await prepareDiscussionHome(undefined, { signedInActions: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { sync } = await import('@/sync/sync');
    const discussionId = 'committed-thread';
    const artifactId = '11111111-1111-4111-8111-111111112982';
    const title = 'The report';
    const save = (body: string, version: number) => homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
        id: artifactId, rawHeader: { kind: 'text', title }, title, body, isDecrypted: true,
        headerVersion: 1, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version,
    }, 'alice'));
    save('Totals', 1);
    expect((await client.create({ creationLocalId: 'doc-body-save', messageLocalId: 'root', title: 'Read the report',
        content: { v: 1, parts: [{ t: 'text', text: 'Check the totals' }] } })).kind).toBe('succeeded');
    const doc = { ref: { kind: 'doc' as const, artifactId, serverId }, revision: { headerVersion: 1, bodyVersion: 1 } };
    homes.answer(serverId, `GET /v1/discussions/${discussionId}`, { body: { discussion: {
        ...fixture.stored()!.discussion, anchor: { kind: 'doc', doc }, commentedArtifactId: artifactId, publicReviewHasGuestReaders: false,
    } } });
    const screen = await renderScreen(<AppPaneProvider><DiscussionDetailsView active standaloneSurface
        target={{ kind: 'discussion', address: { serverId }, discussionId }} /></AppPaneProvider>);
    try {
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('Check the totals');
            expect(storage.getState().artifacts[artifactId]?.bodyVersion).toBe(1);
        });
        expect(screen.findByTestId('discussion-participants-panel')).toBeNull();
        const counter = counters.get('session-discussion-details')!;
        const idle = { renders: 0, commits: 0 };
        await vi.waitFor(async () => {
            counter.reset();
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
            expect(counter.read()).toEqual(idle);
        }, { timeout: 10_000 });
        const list = screen.root.findByType(TranscriptListShell).props;
        expect(list.onStartReached).toBeUndefined();
        expect(list.onEndReached).toBeUndefined();
        await act(async () => { list.onContentSizeChange?.(400, 180); });
        counter.reset();
        await act(async () => { list.onContentSizeChange?.(400, 220); });
        await act(async () => { list.onContentSizeChange?.(400, 280); });
        expect(counter.read()).toEqual(idle);
        save('Updated totals', 2);
        await act(async () => { await sync.refreshArtifactsByIds([artifactId]); });
        expect(storage.getState().artifacts[artifactId]?.bodyVersion).toBe(2);
        expect(counter.read()).toEqual(idle);
    } finally {
        await screen.unmount();
    }
});
