import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { normalizePluginUiDestinationBindingV1, type PluginUiLaunchInputV1 } from '@happier-dev/protocol/plugins/ui';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID, DesignProposalCreateResultSchema } from '@happier-dev/plugins-design';

import { createRootLayoutFeaturesResponse, flushHookEffects, makeToolCall, renderScreen, createTestSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDesignMixFixture, parentMessageRef, revision, selection } from '../../../../../../../packages/plugins/design/testkit/designMixFixture';

const routes = vi.hoisted(() => ({ pushes: [] as string[] }));
// Expo is the navigation boundary; the page owner, its launch custody and delivery stay real.
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: href => { routes.pushes.push(String(href)); } } }).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => params ? `${key} ${JSON.stringify(params)}` : key,
}));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { ToolView } = await import('@/components/tools/shell/views/ToolView');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { publishMountedDiscussionChanges } = await import('@/sync/domains/discussions/discussionChangeWatch');
const { clearDiscussionRepositoryRegistryForTests } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
const { PluginPageLaunchInputScope, usePluginPageDestinationHandler, usePluginPageLaunch } = await import('@/components/plugins/pages/pluginPageNavigation');
const { resolvePluginPages } = await import('@/components/plugins/pages/pluginPages');
const { PluginSurfaceDestinationNavigationBindingProvider, usePluginSurfaceDestinationNavigationBindingForScope,
    useRegisterPluginSurfaceDestinationNavigationOwner } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
const { useActiveServerAccountScopeLifetime } = await import('@/sync/domains/state/storage');

const VIEWER = 'requester';
const TITLE = 'artifacts.browser.designProposal.title {"name":"Plan picker"}';
const WAITING = 'artifacts.browser.designProposal.meta {"count":2,"n":1}';
const CREATE = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.proposalsCreate });
const INVOKE_COMMAND = 'ui.current_context.command.invoke';

type Stored = DiscussionOpenedMessageV1;
const threads = new Map<string, Stored[]>();
const navigate = vi.fn();
const STUDIO_ROUTE = `/plugins/${DESIGN_PLUGIN_ID}/${DESIGN_STUDIO_ID}/work/destination`;
const studioBinding = normalizePluginUiDestinationBindingV1({ pluginId: DESIGN_PLUGIN_ID, destinationId: DESIGN_STUDIO_ID,
    rendererId: 'studio', container: 'appPage', target: { kind: 'app' } });
if (!studioBinding) throw new Error('Expected the Design Studio app page');
let delivered: PluginUiLaunchInputV1 | undefined;
let serverId: string;
let design: Awaited<ReturnType<typeof createDesignMixFixture>>;
let syncBridge: Readonly<{ dispose: () => void }> | null = null;

/** A Home this Account is signed in to, with Session sharing on; it becomes the active one. */
async function addSignedInHome(name: string, serverUrl: string) {
    const id = await home.addHome({ name, serverUrl, accountId: VIEWER, currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'sharing.session', true);
    home.answer(id, '/v1/features', { body: features });
    home.answer(id, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: id, snapshot: { status: 'ready', features } });
    return id;
}

/** Connects the active Home the way sign-in does, so its Account is the app's active one. */
async function connectActiveHome() {
    syncBridge ??= await loadSyncSingletonForTests();
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const active = getActiveServerSnapshot();
    const credentials = await TokenStorage.getCredentialsForServerUrl(active.serverUrl, { serverId: active.serverId });
    if (!credentials) throw new Error('The active Home holds no Account');
    await restoreConnectionToActiveServer(credentials);
}

/** What the real proposal Action returns for this design: a thread of its own, or a reply in the thread it answers. */
async function propose(options: Readonly<{ reply?: true; round?: { runId: string; round: number } }> = {}) {
    const { ref, frameId, frameRevision } = selection.destination;
    const receipt = DesignProposalCreateResultSchema.parse(await design.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
        designName: 'Plan picker',
        target: { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision },
        operations: [
            { op: 'set_text', nodeId: 'copy', text: 'Choose a plan' },
            { op: 'insert_layers', parentId: 'card', layerTree: { roots: ['badge'], nodes: { badge: { kind: 'text', text: 'New' } } } },
        ],
        localId: options.reply ? 'reply' : 'root', ...(options.reply ? { parentMessageRef } : {}),
        ...(options.round ? { round: options.round } : {}),
    }));
    const message = 'firstMessage' in receipt ? receipt.firstMessage : receipt.message;
    return { receipt, message };
}

/** The Home's own rows: the saved proposal with the decision the server recorded on it. */
function store(message: Stored, change: Partial<Stored> = {}) {
    const rows = threads.get(message.discussionId) ?? [];
    threads.set(message.discussionId, [...rows.filter(row => row.id !== (change.id ?? message.id)), { ...message, ...change }]);
    const { discussionId } = message;
    home.answer(serverId, `GET /v1/discussions/${discussionId}`, { select: () => ({ body: { discussion: discussionRow(discussionId) } }) });
    home.answer(serverId, `GET /v1/discussions/${discussionId}/messages`, { select: () => ({ body: {
        messages: threads.get(discussionId)!.map(messageRow), hasMoreOlder: false, messageSeq: threads.get(discussionId)!.at(-1)!.seq } }) });
}

function messageRow(message: Stored) {
    const { messageRef: _ref, content, ...row } = message;
    return { ...row, content: { t: 'plain', v: content } };
}

function discussionRow(discussionId: string) {
    const rows = threads.get(discussionId)!;
    const { discussionId: _id, content: _content, mentionedAccountIds: _mentions, docEditProposalDispositionV1: _outcome, replyTarget: _target, ...latestMessage } = messageRow(rows.at(-1)!);
    return { id: discussionId, ownerAccountId: VIEWER, encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true,
        dataEncryptionKey: null, creationLocalId: null, titleContent: { t: 'plain', v: { v: 1, title: 'Plan picker' } }, latestMessage,
        messageSeq: rows.at(-1)!.seq, lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, openCommentCount: null,
        recentAuthorAccountIds: [VIEWER], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
            restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } };
}

function directCall(result: unknown, overrides: Record<string, unknown> = {}) {
    return makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed', input: { actionId: CREATE, input: {} },
        result: JSON.stringify({ ok: true, result }), ...overrides });
}

/** Design Studio as the app's page catalog lists it on the active Home. */
function studioPlacements() {
    return [{ id: `surfacePlacement:${DESIGN_PLUGIN_ID}:${DESIGN_STUDIO_ID}`, pluginId: DESIGN_PLUGIN_ID, occurrenceId: 'design-occurrence',
        contributionKind: 'surfacePlacement' as const, descriptorId: DESIGN_STUDIO_ID, binding: studioBinding!, target: studioBinding!.target,
        renderer: { kind: 'reactNative' as const, contributionId: 'studio' }, display: { developerFallback: 'Design' }, headerActions: [],
        availability: { state: 'available' as const, reason: 'available', diagnostics: [] },
        hostOrigin: { serverId, machineId: 'machine-1', phase: 'current' as const, interactionEnabled: true, executionOrigin: null } }];
}

/** The app's page owner, wired the way the app shell wires it, and the open Studio page reading what it was handed. */
function AppPages({ staging, children }: Readonly<{ staging: 'ready' | 'unavailable'; children: React.ReactNode }>) {
    const placements = React.useMemo(studioPlacements, []);
    const pages = React.useMemo(() => resolvePluginPages({ target: { kind: 'app' }, placements }), [placements]);
    // A catalog that has not admitted the page yet holds no launch custody for it.
    return <PluginPageLaunchInputScope target={{ kind: 'app' }} pages={staging === 'ready' ? pages : []} pluginUiProjection={null}>
        <AppPageOwner placements={placements} pages={pages}>{children}</AppPageOwner>
        <StudioPage />
    </PluginPageLaunchInputScope>;
}

function AppPageOwner({ placements, pages, children }: Readonly<{
    placements: ReturnType<typeof studioPlacements>; pages: ReturnType<typeof resolvePluginPages>; children: React.ReactNode;
}>) {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    const binding = usePluginSurfaceDestinationNavigationBindingForScope({ targetKind: 'app', placements, accountLifetime });
    const handler = usePluginPageDestinationHandler({ pages });
    useRegisterPluginSurfaceDestinationNavigationOwner(React.useMemo(() => ({ container: 'appPage' as const, handler }), [handler]), binding);
    return <PluginSurfaceDestinationNavigationBindingProvider binding={binding}>{children}</PluginSurfaceDestinationNavigationBindingProvider>;
}

function StudioPage() {
    const input = usePluginPageLaunch({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID, subPath: 'work/destination' })?.input;
    if (input !== undefined) delivered = input;
    return null;
}

async function renderRows(tools: readonly ReturnType<typeof makeToolCall>[], source: 'app' | 'readOnly' = 'app',
    staging: 'ready' | 'unavailable' = 'ready') {
    const transcript = createTestSessionTranscriptSource({ sessionId: 'session-1', serverId, navigate: source === 'app' ? navigate : null });
    const rows = (items: typeof tools) => <AppPages staging={staging}>{wrapWithSessionTranscriptSource(<>{items.map((tool, index) => <ToolView key={index}
        tool={tool} metadata={null} messages={[]} sessionId="session-1" serverId={serverId} messageId={`message-${index}`} />)}</>,
    { ...transcript, kind: source })}</AppPages>;
    const screen = await renderScreen(rows(tools));
    // The card loads on first use.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.designProposal'));
    await flushHookEffects({ cycles: 20 });
    return { ...screen, updateTools: (next: typeof tools) => screen.update(rows(next)) };
}

beforeEach(async () => {
    threads.clear();
    navigate.mockReset();
    routes.pushes = [];
    delivered = undefined;
    await home.reset();
    // The proposal Action's receipt names this Home, the same id the app gives `https://home`.
    serverId = await addSignedInHome('Design Home', 'https://home');
    await connectActiveHome();
    design = await createDesignMixFixture({ team: true });
});
afterEach(async () => {
    if (syncBridge) {
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
    }
    syncBridge?.dispose();
    syncBridge = null;
    standardCleanup();
    clearDiscussionRepositoryRegistryForTests();
    await design.dispose();
});

describe('a Design proposal in the chat that made it', () => {
    it.each([
        ['its own thread', {}, (receipt: unknown) => directCall(receipt)],
        ['a reply', { reply: true as const }, (receipt: unknown) => directCall(receipt)],
        ['action.invoke', {}, (receipt: unknown) => directCall(receipt, {
            input: { actionId: 'action.invoke', input: { action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.proposalsCreate }, input: {} } },
        })],
        ['the open design’s command', { round: { runId: 'improvement-run', round: 2 } }, (receipt: unknown) => makeToolCall({ name: 'mcp__happier__action_execute', state: 'completed',
            input: { actionId: INVOKE_COMMAND, input: { commandId: 'propose' } },
            result: JSON.stringify({ ok: true, result: { commandTitle: 'Propose a change', value: receipt } }) })],
    ] as const)('offers Review on the proposal saved as %s', async (_place, options, call) => {
        const { receipt, message } = await propose(options);
        store(message);
        const screen = await renderRows([call(receipt)]);
        expect(screen.getTextContent()).toContain(TITLE);
        expect(screen.getTextContent()).toContain(WAITING);
        expect(screen.getTextContent()).toContain('approvals.review');
        await act(async () => { screen.pressByTestId('transcript-design-proposal'); });
        // The owner's open settles within a few turns; a short bound makes a missing open fail on its assertion.
        await vi.waitFor(() => expect(routes.pushes).toEqual([STUDIO_ROUTE]), { timeout: 5_000 });
        // Studio receives exactly the proposal the Action saved.
        expect(delivered).toEqual({ proposal: message.messageRef, ...('round' in options ? { round: options.round } : {}) });
        expect(screen.getTextContent()).not.toContain('pluginSurfaces.openRefusal');
    });

    it('says why the design did not open when the page owner refuses, and goes nowhere', async () => {
        const { receipt, message } = await propose();
        store(message);
        const screen = await renderRows([directCall(receipt)], 'app', 'unavailable');
        await act(async () => { screen.pressByTestId('transcript-design-proposal'); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(
            'pluginSurfaces.openRefusal.plugin_surface_open_origin_unavailable'), { timeout: 5_000 });
        expect(routes.pushes).toEqual([]);
        expect(navigate).not.toHaveBeenCalled();
        expect(delivered).toBeUndefined();
    });

    it('shows no proposal for a create that is waiting for approval, refused or still running', async () => {
        const { receipt, message } = await propose();
        store(message);
        const screen = await renderRows([
            directCall(receipt),
            directCall({ kind: 'approval_request_created', artifactId: 'approval', actionId: CREATE }),
            directCall(null, { result: JSON.stringify({ ok: false, errorCode: 'forbidden', error: 'No access' }) }),
            directCall(receipt, { state: 'running', result: null }),
        ]);
        expect(screen.getTextContent().split(TITLE)).toHaveLength(2);
    });

    it('does not reopen the saved proposal when its transcript result is reparsed', async () => {
        const { receipt, message } = await propose();
        store(message, { docEditProposalDispositionV1: {
            state: 'declined', decidedBy: { accountId: VIEWER, atMs: 5 },
        } });
        const screen = await renderRows([directCall(receipt)]);
        const decided = 'artifacts.browser.designProposal.declinedByYou';
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(decided));
        const count = () => home.requests.filter(request => request.method === 'GET'
            && request.path.startsWith(`/v1/discussions/${message.discussionId}`)).length;
        const initial = count();
        expect(initial).toBeGreaterThan(0);
        await screen.updateTools([directCall(receipt)]);
        await flushHookEffects({ cycles: 20 });
        expect(count() - initial).toBe(0);
        expect(screen.getTextContent()).toContain(decided);
    });

    it('turns into what became of it when the design’s review is decided', async () => {
        const { receipt, message } = await propose();
        store(message);
        const screen = await renderRows([directCall(receipt)]);
        expect(screen.getTextContent()).toContain(WAITING);
        store(message, { docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: { headerVersion: 1, bodyVersion: 2 },
            decidedBy: { accountId: VIEWER, atMs: 5 } } });
        await act(async () => publishMountedDiscussionChanges({ serverId, accountId: VIEWER, changes: [
            { kind: 'discussion', entityId: message.discussionId, cursor: 2, changedAt: 5, hint: null }] }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(
            'artifacts.browser.designProposal.acceptedByYou {"count":2,"n":2,"name":"Plan picker"}'));
        expect(screen.getTextContent()).not.toContain('approvals.review');
    });

    it.each([
        ['accepted', 'teammate', 'artifacts.browser.designProposal.accepted {"count":2,"n":2,"name":"Plan picker"}'],
        ['declined', VIEWER, 'artifacts.browser.designProposal.declinedByYou {"name":"Plan picker"}'],
        ['declined', 'teammate', 'artifacts.browser.designProposal.declined {"name":"Plan picker"}'],
    ] as const)('says a proposal was %s by %s when the chat is reopened', async (state, accountId, text) => {
        const { receipt, message } = await propose();
        const decidedBy = { accountId, atMs: 5 };
        store(message, { docEditProposalDispositionV1: state === 'accepted'
            ? { state, acceptedRevision: { headerVersion: 1, bodyVersion: 2 }, decidedBy } : { state, decidedBy } });
        const screen = await renderRows([directCall(receipt)]);
        expect(screen.getTextContent()).toContain(text);
        expect(screen.getTextContent()).not.toContain('approvals.review');
    });

    it('keeps a proposal from a Session on another Home readable without Review, and opens nothing on the active Home', async () => {
        const { receipt, message } = await propose();
        store(message);
        // The proposal and its Session are on this Home; another Home is now the active one.
        const other = await addSignedInHome('Other Home', 'https://other-home');
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await switchConnectionToActiveServer();
        const active = captureActiveServerAccountScopeLifetime();
        expect(active && areServerProfileIdentifiersEquivalent(active.scope.serverId, other)).toBe(true);
        const screen = await renderRows([directCall(receipt)]);
        expect(screen.getTextContent()).toContain(TITLE);
        expect(screen.getTextContent()).toContain(WAITING);
        expect(screen.getTextContent()).not.toContain('approvals.review');
        expect(navigate).not.toHaveBeenCalled();
        expect(routes.pushes).toEqual([]);
    });

    it('keeps the row without Review, and reads nothing, in a transcript that cannot open the design', async () => {
        const { receipt, message } = await propose();
        store(message);
        const screen = await renderRows([directCall(receipt)], 'readOnly');
        expect(screen.getTextContent()).toContain(TITLE);
        expect(screen.getTextContent()).not.toContain('approvals.review');
        expect(home.requestsFor(`/v1/discussions/${message.discussionId}`)).toEqual([]);
    });
});
