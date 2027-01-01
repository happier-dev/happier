import * as React from 'react';
import 'fake-indexeddb/auto';
import { StyleSheet as NativeStyleSheet } from 'react-native';
import { act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, createSessionViewerFixture, renderScreen } from '@/dev/testkit';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAutomationRunFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createInboxAttentionFixture, createInboxApprovalArtifactFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { createAccountNoticeArtifactFixture, createServiceHealthNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { buildInboxItems, type InboxItem } from './inboxItems';
import { EMPTY_WORKFLOW_ATTENTION_SOURCE } from '@/hooks/inbox/useWorkflowAttentionSource';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionPresentationRecord, SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { workflowRunRowFromAutomationRun, workflowRunRowFromSummary, type WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { projectSessionContextPresentation } from '@/sync/domains/session/presentation/sessionContextPresentation';
import type { PersonalRunFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { RunFollowOccurrenceV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createHydratedPlainMachineFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { SessionPersonalAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';

import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { storage } from '@/sync/domains/state/storageStore';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { UserCard } from '@/components/ui/cards/UserCard';
import { ApprovalInboxCard } from '@/components/inbox/cards/ApprovalInboxCard';
import { InboxSessionAttentionGroupCard } from '@/components/inbox/sessionAttention/InboxSessionAttentionGroupCard';
import { InboxReadySessionRow } from './InboxReadySessionRow';
import { ActionOperationRows } from './actionOperations/ActionOperationLedger';
import { SessionListIdentity } from '@/components/sessions/shell/SessionListIdentity';
import { InboxSessionRowMenu } from './workGroups/InboxSessionRowMenu';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { UserProfileSchema } from '@happier-dev/protocol/social/friends';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { useInboxItemNavigation } from '@/hooks/inbox/useInboxItemNavigation';
import { useInboxItemResolved } from '@/hooks/inbox/useInboxItemResolved';
import type { InboxItemFocus } from './inboxItemFocus';
import type { InboxItemView } from './inboxItems';
import { InboxWorkItemRow } from './workGroups/InboxWorkItemRow';
import { Text } from '@/components/ui/text/Text';
import { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { PluginAccountAvailabilityIntentReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { InboxWorkRow } from './InboxWorkRow';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { resolveWorkStatusRowMark } from '@/components/work/status/workStatusRowMarkModel';
import { Icon } from '@/components/ui/icons/Icon';
import { resolveInboxItemPageRoute } from './inboxItemFocus';
import { readWorkflowRunTarget } from '@/sync/domains/workflows/workflowRunRoute';

const routerPush = vi.hoisted(() => vi.fn());
const viewport = vi.hoisted(() => ({ width: 1024 }));
const initialStorageState = storage.getState();

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: routerPush },
}).module);
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View',
        useWindowDimensions: () => ({ width: viewport.width, height: 768, scale: 1, fontScale: 1 }),
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// Cold external Socket transport; Account restoration and Action owners stay real.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key, options) => key === 'time.compactAge.minutes' ? `${options?.count}m` : key,
    });
});

const NOW = Date.parse('2026-09-30T12:00:00.000Z');
function PagePresentation({ children }: React.PropsWithChildren) {
    return <ListPresentationProvider value="page">{children}</ListPresentationProvider>;
}
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

function storedSession(id: string, facts: Readonly<{ lead?: string; managedSessions?: number; turn?: Session['latestTurnStatus'] }> = {}): Session {
    return createSessionFixture({
        id,
        serverId: 'server-a',
        encryptionMode: 'plain',
        encryptedContentAvailability: 'ready',
        active: false,
        presence: 'online',
        updatedAt: NOW - 3 * 60_000,
        ...(facts.lead ? { manager: { sessionId: facts.lead } } : {}),
        ...(facts.managedSessions ? { managedSessions: { total: facts.managedSessions, working: 1, needsYou: 1, stalled: 1, finished: 0, attentionPrimary: null } } : {}),
        ...(facts.turn ? { latestTurnStatus: facts.turn } : {}),
        ...(facts.turn === 'failed' ? { viewer: createSessionViewerFixture({
            latestFailureSeq: 4,
            readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
            attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' },
        }) } : {}),
    });
}

function candidate<T extends SessionPresentationRecord>(session: T, reasons: readonly SessionPersonalAttentionReasonV1[],
    serverId = 'server-a', presentationSource?: SessionListPresentationSource) {
    const presentedSession = { ...session, serverId, viewer: createSessionViewerFixture({ ...session.viewer,
        attention: { needsAttention: reasons.length > 0, reasons: [...reasons], primary: reasons[0] ?? null, presentation: 'full' },
    }) };
    const attention = buildSessionActivityAttention({ session: presentedSession, presentationSource, nowMs: NOW });
    return {
        ...attention,
        title: `Session ${session.id}`,
        subtitle: `/workspace/${session.id}`,
        context: projectSessionContextPresentation({
            address: { serverId, sessionId: session.id }, home: { name: 'Home', serverUrl: null },
            audience: null, responsibility: null, contentAvailability: attention.awareness.encryption,
            workspace: { label: session.id },
            freshness: { state: 'unknown', lastSuccessAt: null, label: null, lastUpdatedLabel: null },
        }),
        route: `/session/${session.id}`,
    };
}

const lead = storedSession('lead', { managedSessions: 3 });
const worker = storedSession('worker', { lead: 'lead' });
const stalledWorker = storedSession('stalled-worker', { lead: 'lead' });
const stopped = storedSession('stopped');
const failed = storedSession('failed', { turn: 'failed' });
const snoozed = storedSession('snoozed');
const sessions = new Map([lead, worker, stalledWorker, stopped, failed, snoozed].map((value) => [value.id, value]));

function createModel(options: Readonly<{
    serverId?: string;
    openApprovals?: ReadonlyArray<Readonly<{ id: string; header: Record<string, unknown> }>>;
    workflowStale?: boolean;
    needsYou?: boolean;
    /** Further runs with no orchestrator, after `library-run`. */
    moreRunIds?: readonly string[];
    /** A run's own state, where it is not the default held `interrupted`. */
    runStates?: Readonly<Record<string, 'cancelled' | 'failed' | 'succeeded' | 'interrupted' | 'waiting_for_review'>>;
    workflowRunOnceDeliveries?: ReadonlyMap<string, readonly PersonalRunFollowOnceOccurrenceV1[]>;
    automationRunRows?: readonly WorkflowRunRow[];
    automationServerId?: string;
    /** The step a run's summary says waits, with its lane. */
    heldCount?: number;
    heldStep?: Readonly<{ invocationId: string; attempt?: string; label: string; laneLabel?: string }>;
    /** Rows other owners contribute to the canonical item model (Discussion mentions, notices). */
    extraItems?: readonly InboxItem[];
    /** Read-ready Sessions in Updates, in order (default one, `ready`). */
    readySessionIds?: readonly string[];
}> = {}): InboxModel {
    const needsYou = options.needsYou ?? true;
    const serverId = options.serverId ?? 'server-a';
    const attention = createInboxAttentionFixture(serverId);
    const sessionEntries = needsYou ? [
        // A worker permission prompt and a stopped session's pending request (A17: "Resume").
        { candidate: candidate(worker, ['permission_required'], serverId), pendingPermissions: [{ id: 'p-worker', kind: 'permission', tool: 'Read', arguments: {}, createdAt: NOW - 120_000 }], pendingUserActions: [] },
        { candidate: candidate(stopped, ['permission_required'], serverId), pendingPermissions: [{ id: 'p-stopped', kind: 'permission', tool: 'Read', arguments: {}, createdAt: NOW - 60_000 }], pendingUserActions: [] },
        { candidate: candidate(failed, ['failed'], serverId), pendingPermissions: [], pendingUserActions: [] },
    ] : [];
    const readyIds = options.readySessionIds ?? ['ready'];
    const readyCandidates = readyIds.map(id => candidate(storedSession(id), ['unread'], serverId));
    const readyTargets = readyIds.map(id => ({
        key: buildServerScopedSessionKey(id, serverId),
        sessionId: id,
        serverId,
        readState: 'unread',
    }));
    const approvals = needsYou ? (options.openApprovals ?? [{ id: 'approval-1', header: {} }]).map(artifact =>
        createInboxApprovalArtifactFixture({ id: artifact.id, createdAt: NOW - 60_000,
            serverId: typeof artifact.header.serverId === 'string' ? artifact.header.serverId : serverId,
            ...(typeof artifact.header.serverIdentityId === 'string' ? { serverIdentityId: artifact.header.serverIdentityId } : {}),
            sourceServerId: serverId })) : [];
    const workGroups = buildInboxWorkGroups({
        sessionEntries: sessionEntries as never,
        workflowRuns: needsYou ? ['library-run', ...(options.moreRunIds ?? [])].map((id) => workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
            id,
            state: options.runStates?.[id] ?? 'interrupted',
            attentionRequired: (options.heldStep !== undefined && id === 'library-run') || options.runStates?.[id] === 'waiting_for_review',
            invocationAttentionRequired: (options.heldStep !== undefined && id === 'library-run') || options.runStates?.[id] === 'waiting_for_review',
            updatedAt: '2026-09-30T11:54:00.000Z',
            ...(options.heldStep && id === 'library-run' ? { heldStep: options.heldStep, heldCount: options.heldCount } : {}),
        }), null)) : [],
        automationRuns: options.automationRunRows ?? [],
        automationServerId: options.automationServerId ?? serverId,
        openApprovals: approvals.map(artifact => readOpenApprovalInboxEntry(artifact)!),
        stalledSessions: needsYou ? [stalledWorker] : [],
        landings: [],
        snoozed: needsYou ? [{ session: snoozed, remindAt: NOW + 3_600_000 }] : [],
        resolveSession: (id) => sessions.get(id),
        resolveOriginRunId: () => null,
    });
    const sessionPresentation = {
        sessionsNeedingAttention: sessionEntries,
        readySessions: readyCandidates,
        markAllReadTargets: readyTargets,
        pendingRequestHydrationTargets: [],
    };
    const items = [...buildInboxItems({ workGroups, sessionPresentation: sessionPresentation as never,
        workflowServerId: serverId, accountServerId: serverId, notices: [], workflowRunOnceDeliveries: options.workflowRunOnceDeliveries }), ...(options.extraItems ?? [])];
    return {
        source: { isDataReady: true, sessionsById: Object.fromEntries(sessions), sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} },
        openApprovals: approvals,
        openUsageNotices: [],
        dismissUsageNotice: vi.fn(async () => {}),
        friendRequests: [UserProfileSchema.parse({ id: 'friend-1', username: 'friend', firstName: 'Friend', lastName: null,
            avatar: null, bio: null, status: 'pending', publicKey: null })],
        sessionPresentation,
        targetBySessionAddress: new Map(readyTargets.map(target => [target.key, target])),
        actionOperationEntries: needsYou ? [{
            reason: 'failed',
            operation: { serverId: 'server-a', observation: 'available', isUnavailableProjection: false,
                snapshot: ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'op-failed', revision: 2,
                    actionId: 'session.spawn_new', state: 'failed', scope: { accountId: 'account-a', machineId: 'machine-1' },
                    title: 'Create session', createdAt: NOW - 60_000, startedAt: NOW - 50_000, settledAt: NOW - 30_000, cancellation: 'unsupported',
                    error: { errorCode: 'failed', error: 'Failed' } }),
            },
        }] : [],
        pendingReadKeys: new Set(),
        readUnavailableReasonBySessionAddress: new Map(),
        markAllReadUnavailableReason: null,
        markAllPending: false,
        isLoading: false,
        hasPrimaryAttention: true,
        showCaughtUp: false,
        markRead: vi.fn(async () => new Map()),
        resolveActionOperation: vi.fn(),
        workGroups,
        spansHomes: true,
        ...attention,
        items,
        sessionCandidates: [...sessionEntries.map(entry => entry.candidate), ...readyCandidates],
        workflowAttention: options.workflowStale
            ? { ...attention.workflowAttention, available: true, phase: 'loaded', refreshFailed: true,
                runIds: needsYou ? ['library-run'] : [], knownAt: NOW - 60_000 }
            : attention.workflowAttention,
        settle: vi.fn(async () => {}),
        setReminder: vi.fn(async () => {}),
    } as unknown as InboxModel;
}

function scopedByType(tree: ReactTestRenderer, scope: ReactTestInstance, type: unknown) {
    const candidates = new Set(tree.findAllByType(type));
    return scope.findAll(node => candidates.has(node));
}

type Node = { props: Record<string, unknown>; findAll: (predicate: (node: Node) => boolean) => readonly Node[] };

function groupOrder(tree: { root: Node }): string[] {
    return Array.from(new Set(tree.root
        .findAll((node) => typeof node.props.testID === 'string' && /^inbox\.group\.[a-z:_-]+$/.test(node.props.testID))
        .map((node) => String(node.props.testID))));
}

function pressInboxKey(key: string) {
    const event = new Event('keydown', { cancelable: true });
    for (const [name, value] of Object.entries({ key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, altKey: false, ctrlKey: false,
        metaKey: false, shiftKey: false, repeat: false })) Object.defineProperty(event, name, { value });
    window.dispatchEvent(event);
}

function NavigableInbox(props: Readonly<{ model: InboxModel; view: InboxItemView; content: typeof import('./InboxContent')['InboxContent'] }>) {
    const [focus, select] = React.useState<InboxItemFocus | null>(null);
    const close = React.useCallback(() => select(null), []);
    const selectedResolved = useInboxItemResolved(focus, { sessionCandidates: props.model.sessionCandidates,
        accountNotices: props.model.accountNotices, isDataReady: props.model.source.isDataReady,
        sessionScopes: props.model.source.audienceScopes });
    useInboxItemNavigation({ items: props.model.items, view: props.view, focus, enabled: true,
        ...{ selectedResolved }, select, open: routerPush, close, markOpened: props.model.markItemOpened });
    const Content = props.content;
    return <><Content model={props.model} view={props.view} focusedItem={focus} onSelectItem={select} />
        <Text testID="inbox.selected">{JSON.stringify(focus)}</Text></>;
}

beforeEach(async () => {
    viewport.width = 1024;
    storage.setState({ settings: { ...storage.getState().settings, sessionListIdentityDisplay: 'agentLogo' } });
    routerPush.mockClear();
    connection = await restoreServerAccountForTest({ serverUrl: 'https://server-a', accountId: 'account-a',
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json({
                mode: 'plain', version: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
            });
            if (path === '/v3/automations/runs/workflow-storage') {
                const operation = JSON.parse(String(init?.body)) as { operation: string };
                if (operation.operation === 'invocations.list') return new Response('{}', { status: 503 });
            }
            return new Response('{}', { status: 404 });
        },
    });
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
});

afterEach(async () => {
    await standardCleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    await connection?.dispose();
    connection = null;
    storage.setState(initialStorageState, true);
});

describe('InboxContent rows, attention sources and popover (ORC R-10, lab inbox-I1, P4)', () => {
    it('keeps pagination reachable without creating an empty Workflows section in Needs you', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel({ needsYou: false });
        const screen = await renderScreen(<InboxContent model={{ ...model,
            automationAttention: { ...model.automationAttention, hasMore: true } }} />, { wrapper: PagePresentation });
        expect(screen.findByTestId('inbox.automation_more')).toBeTruthy();
        expect(screen.findByTestId('inbox.section.automations')).toBeNull();
    });
    it.each([['a plugin', createAccountNoticeArtifactFixture, 'decision'], ["Happier's own", (overrides: Parameters<typeof createAccountNoticeArtifactFixture>[0]) => createServiceHealthNoticeArtifactFixture('server-a', overrides), 'blocked']] as const)(
        'offers the shared reminder presets on %s notice row and saves the selected instant', async (_source, createNotice, type) => {
        const { InboxContent } = await import('./InboxContent');
        const artifact = createNotice({ header: { type } });
        const entry = { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
        const items = buildInboxItems({ workGroups: [], sessionPresentation: createModel().sessionPresentation,
            workflowServerId: 'server-a', accountServerId: 'server-a', notices: [entry] });
        const setAccountNoticeReminder = vi.fn(async () => {});
        const model = { ...createModel({ needsYou: false }), items, accountNotices: [entry], openAccountNotices: [entry],
            setAccountNoticeReminder };
        const screen = await renderScreen(<InboxContent model={model} />, { wrapper: PagePresentation });
        try {
            const notice = items.find(item => item.focus.id === artifact.id)!;
            await chooseDropdownMenuItem(screen, `inbox.item.${notice.key}.dismiss`, 'attention-reminder:3600000');
            expect(setAccountNoticeReminder).toHaveBeenCalledWith(entry, NOW + 3_600_000, undefined);
            const scheduledArtifact = createNotice({ header: { type, remindAt: NOW + 3_600_000 } });
            const scheduled = { artifact: scheduledArtifact, header: AccountNoticeArtifactHeaderV1Schema.parse(scheduledArtifact.header) };
            const scheduledItems = buildInboxItems({ workGroups: [], sessionPresentation: createModel().sessionPresentation,
                workflowServerId: 'server-a', accountServerId: 'server-a', notices: [scheduled] });
            await screen.update(<InboxContent model={{ ...model, items: scheduledItems, accountNotices: [scheduled], openAccountNotices: [scheduled] }} view="updates" />);
            await chooseDropdownMenuItem(screen, `inbox.item.${notice.key}.dismiss`, 'attention-reminder:remove');
            expect(setAccountNoticeReminder).toHaveBeenLastCalledWith(scheduled, null, undefined);
        } finally { await screen.unmount(); }
    });

    it('omits Later for a resolved notice', async () => {
        const { InboxDismissRowMenu, InboxRowMenu } = await import('./InboxRowMenu');
        const artifact = createAccountNoticeArtifactFixture({ header: { type: 'update', resolved: true } });
        const entry = { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
        const screen = await renderScreen(<InboxDismissRowMenu testID="resolved-notice-menu" onDismiss={() => {}}
            reminder={{ entry, onSetReminder: async () => {} }} />);
        try {
            const readMenu = () => screen.findAllByType(InboxRowMenu)[0]!;
            await act(async () => readMenu().props.onOpenChange(true));
            expect(readMenu().props.items.map((item: { id: string }) => item.id)).toEqual(['inbox.dismiss']);
        } finally { await screen.unmount(); }
    });

    it('keeps a disabled plugin’s rows with one repair note and never calls unknown enablement disabled', async () => {
        const { InboxContent } = await import('./InboxContent');
        connection = await restoreServerAccountForTest({ serverUrl: 'https://server-a', accountId: 'account-a' });
        const scope = storage.getState().profileScope!;
        const pluginId = 'com.acme.fixture';
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
            intent: { pluginId, desiredVersion: null, enabled: false, offlineUiHosting: 'enabled', writableCollections: [], revision: 'intent-1' },
            release: null, uiArtifacts: [], packageAssets: [],
        });
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, materializations: [], snapshots: [],
            intentReads: [{ pluginId, response }] } });
        const items: InboxItem[] = ['one', 'two'].map(id => ({ key: id, producer: 'notice', type: 'update', view: 'updates',
            title: id, context: null, createdAt: NOW, read: false, pageRoute: '/inbox',
            source: { kind: 'account_notice', id, serverId: scope.serverId, pluginId, displayName: 'Fixture' },
            focus: { kind: 'notice', id, serverId: scope.serverId } }));
        const model = { ...createModel({ needsYou: false }), items, openUsageNotices: [] };
        const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        expect(screen.tree.findAllByType(InboxWorkRow).map(row => row.props.title)).toEqual(['one', 'two']);
        expect(screen.findAll(node => node.props.testID === 'inbox.plugin-disabled').length).toBeGreaterThan(0);
        expect(screen.tree.findAllByType((await import('./InboxPluginAvailability')).InboxPluginAvailability)).toHaveLength(1);
        await act(async () => clearPluginAccountAvailabilityProjection());
        expect(screen.findByTestId('inbox.plugin-disabled')).toBeNull();
        expect(screen.tree.findAllByType(InboxWorkRow)).toHaveLength(2);
        await screen.unmount();
    });

    it('rules every read-ready Session row but the last, like every other two-line Inbox row', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel({ needsYou: false, readySessionIds: ['ready-a', 'ready-b', 'ready-c'] });
        const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        const rows = screen.tree.findAllByType(InboxWorkRow).filter(row => String(row.props.testID).includes('ready-'));
        expect(rows.map(row => row.props.showDivider === true)).toEqual([true, true, false]);
        await screen.unmount();
    });

    it('explains an active backup on the same stored condition row', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { InboxWorkRow } = await import('./InboxWorkRow');
        const item: InboxItem = { key: 'backup-health', producer: 'notice', type: 'update', view: 'updates',
            title: 'Service down', context: null, createdAt: NOW, read: false, pageRoute: '/inbox',
            source: { kind: 'account_notice', id: 'backup-health', serverId: 'server-a' },
            focus: { kind: 'notice', id: 'backup-health', serverId: 'server-a' },
            expectedDuring: { kind: 'backup', operation: { serverId: 'server-a', machineId: 'machine', operationId: 'backup' } } };
        const screen = await renderScreen(<InboxContent model={createModel({ needsYou: false, extraItems: [item] })}
            view="updates" />, { wrapper: PagePresentation });
        const row = screen.tree.findAllByType(InboxWorkRow).find(row => row.props.title === 'Service down');
        expect(row?.props.facts).toContain('inbox.actionOperations.expectedDuring');
        await screen.unmount();
    });
    it('renders Machine reachability in Updates independently of operation custody', async () => {
        const { InboxContent } = await import('./InboxContent');
        const snapshot = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'reboot-reachability', revision: 1,
            actionId: 'machines.reboot', state: 'failed', scope: { accountId: 'account-a', machineId: 'build-box' },
            title: 'Reboot', createdAt: NOW, startedAt: NOW, settledAt: NOW, cancellation: 'unsupported',
            error: { errorCode: 'action_outcome_unknown', error: 'Outcome unknown' } });
        const entry: InboxModel['machineReachabilityEntries'][number] = { key: 'build-box', serverId: 'server-a', accountId: 'account-a',
            machineId: 'build-box', installationId: 'installation-a', view: 'updates', name: 'Build box',
            reachability: 'reachable', lastSeenAt: null, expectedDuring: null,
            operation: { serverId: 'server-a', snapshot, observation: 'available', isUnavailableProjection: false } };
        const model = { ...createModel({ needsYou: false }), items: [], friendRequests: [], openUsageNotices: [],
            artifactSource: { scope: null, phase: 'partial' as const, retry: () => {} }, machineReachabilityEntries: [entry] };
        const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        expect(screen.findByTestId('inbox.machine.build-box')).not.toBeNull();
        expect(screen.findByTestId('inbox.artifacts_stale')).not.toBeNull();
        expect(screen.findByTestId('inbox.artifacts_unavailable')).toBeNull();
        expect(screen.getTextContent()).toContain('Build box');
        expect(screen.getTextContent()).toContain('settingsOverview.machineOnline');
        expect(screen.findByTestId('inbox.empty')).toBeNull();
        await screen.update(<InboxContent model={{ ...model, machineReachabilityEntries: [{ ...entry,
            reachability: 'unreachable', expectedDuring: 'reboot' }] }} view="updates" />);
        expect(screen.getTextContent()).toContain('settingsOverview.machineUnreachableFromHome');
        expect(screen.getTextContent()).not.toContain('settingsOverview.machineOnline');
    });

    it.each(['screen', 'popover'] as const)('renders Automation-only attention as an Update and never as caught up in the %s', async (presentation) => {
        const { InboxContent } = await import('./InboxContent');
        const onOpenInbox = vi.fn();
        const run = createAutomationRunFixture({ id: 'pre-session', state: 'failed' });
        const route = `/workflows/runs/${run.id}?target=occurrence&automationId=${run.automationId}&serverId=home-b` as const;
        const model = { ...createModel({ needsYou: false, automationServerId: 'home-b', automationRunRows: [workflowRunRowFromAutomationRun(run)] }), friendRequests: [],
            sessionPresentation: { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] },
            automationAttention: { ...EMPTY_WORKFLOW_ATTENTION_SOURCE, available: true, phase: 'loaded' as const, runIds: [run.id], knownAt: NOW },
            automationAttentionItems: [{ key: `automation-run:${run.id}`, run, route }],
        };
        // A failed Automation run asks for nothing now: it is an Update, so the page draws its row under
        // Updates and the popover says so in its one Updates line, which opens the Inbox.
        const screen = await renderScreen(<InboxContent model={model} presentation={presentation} view="updates" onOpenInbox={onOpenInbox} />,
            presentation === 'screen' ? { wrapper: PagePresentation } : {});
        expect(screen.findByTestId('inbox.empty')).toBeNull();
        if (presentation === 'screen') {
            const row = screen.findByTestId(`inbox.automation_run.${run.id}`);
            expect(row).not.toBeNull();
            row!.props.onPress();
            expect(routerPush).toHaveBeenCalledWith(route);
        } else {
            expect(screen.findByTestId(`inbox.automation_run.${run.id}`)).toBeNull();
            screen.findByTestId('inbox.popover.updates')!.props.onPress();
            expect(onOpenInbox).toHaveBeenCalledTimes(1);
        }
    });

    it.each(['screen', 'popover'] as const)('does not claim caught up after an initial Automation failure in the %s', async (presentation) => {
        const { InboxContent } = await import('./InboxContent');
        const retry = vi.fn();
        const model = { ...createModel({ needsYou: false }), friendRequests: [],
            sessionPresentation: { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] },
            automationAttention: { ...EMPTY_WORKFLOW_ATTENTION_SOURCE, available: true, phase: 'failed' as const, retry },
        };
        const screen = await renderScreen(<InboxContent model={model} presentation={presentation} />);
        expect(screen.findByTestId('inbox.empty')).toBeNull();
        const button = screen.findByTestId('inbox.automation_retry');
        expect(button).not.toBeNull();
        button!.props.onPress();
        expect(retry).toHaveBeenCalledOnce();
    });

    it.each([
        ['profile_upgrade_required', 'workflows.problem.preExecution.profileUpgradeRequired'],
        // Its cause is sealed in the Run's detail: the row stays with what the list knows.
        ['target_unavailable', null],
    ] as const)('says in Updates why a scheduled Run never started (%s)', async (errorCode, reason) => {
        const { InboxContent } = await import('./InboxContent');
        const run = createAutomationRunFixture({ id: 'never-started', state: 'failed', errorCode });
        const model = { ...createModel({ needsYou: false, automationServerId: 'home-b', automationRunRows: [workflowRunRowFromAutomationRun(run)] }), friendRequests: [],
            automationAttention: { ...EMPTY_WORKFLOW_ATTENTION_SOURCE, available: true, phase: 'loaded' as const, runIds: [run.id], knownAt: NOW },
        };
        const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        const label = String(screen.findByTestId(`inbox.automation_run.${run.id}`)?.props.accessibilityLabel);
        if (reason) expect(label).toContain(reason);
        else expect(label).not.toContain('workflows.problem');
    });

    it('retains a stale Automation row and retries its own source, not Workflows', async () => {
        const { InboxContent } = await import('./InboxContent');
        const run = createAutomationRunFixture({ id: 'known-failure', state: 'failed' });
        const retry = vi.fn();
        const workflowRetry = vi.fn();
        const model = { ...createModel({ needsYou: false, automationRunRows: [workflowRunRowFromAutomationRun(run)] }),
            workflowAttention: { ...EMPTY_WORKFLOW_ATTENTION_SOURCE, retry: workflowRetry },
            automationAttention: { ...EMPTY_WORKFLOW_ATTENTION_SOURCE, available: true, phase: 'loaded' as const,
                refreshFailed: true, runIds: [run.id], knownAt: NOW - 60_000, retry },
            automationAttentionItems: [{ key: `automation-run:${run.id}`, run,
                route: `/workflows/runs/${run.id}?target=occurrence&automationId=${run.automationId}` as const }],
        };
        // The last-known row stays in Updates; the stale line (Needs you, where attention sources report) retries the source.
        const updates = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        expect(updates.findByTestId(`inbox.automation_run.${run.id}`)).not.toBeNull();
        await updates.unmount();
        const screen = await renderScreen(<InboxContent model={model} />);
        const stale = screen.findAllByType(SurfaceFreshnessLine).find(node => node.props.testID === 'inbox.automation_stale');
        expect(stale?.props.asOf).toBe(NOW - 60_000);
        stale!.props.action.onPress();
        expect(retry).toHaveBeenCalledOnce();
        expect(workflowRetry).not.toHaveBeenCalled();
    });

    it.each([0, 1, 2])('opens the addressed Run from Inbox with %s holds on mobile and wide layouts', async (heldCount) => {
        const { InboxContent } = await import('./InboxContent');
        const { createInboxItemRoute, readInboxItemFocus } = await import('./inboxItemFocus');
        const model = createModel(heldCount ? { heldCount, heldStep: { invocationId: 'held/step', attempt: '1', label: 'Review' } } : {});
        const hosted = { ...model, workflowAttention: { ...model.workflowAttention, serverId: 'server-a' } };
        const routes: string[] = [];
        for (const width of [390, 1440]) {
            viewport.width = width;
            const selected: InboxItemFocus[] = [];
            const screen = await renderScreen(<InboxContent model={hosted} view={heldCount ? "needs_you" : "updates"}
                {...(width > 390 ? { onSelectItem: (focus: InboxItemFocus) => selected.push(focus) } : {})} />);
            await screen.pressByTestIdAsync('inbox.run.library-run');
            await vi.waitFor(() => expect(width === 390 ? routerPush.mock.calls.length : selected.length).toBeGreaterThan(0));
            if (width > 390) {
                const { item, invocationId, invocationAttempt, review } = createInboxItemRoute(selected[0]!).params;
                expect(readInboxItemFocus(item, invocationId, undefined, invocationAttempt, review)).toEqual(selected[0]);
            }
            const route = width === 390 ? String(routerPush.mock.calls.at(-1)?.[0]) : resolveInboxItemPageRoute(selected[0]!);
            routes.push(route);
            const url = new URL(route, 'https://app.test');
            expect(url.searchParams.get('serverId')).toBe('server-a');
            expect(url.searchParams.get('invocationId')).toBe(heldCount === 1 ? 'held/step' : null);
            expect(url.searchParams.get('invocationAttempt')).toBe(heldCount === 1 ? '1' : null);
            expect(url.searchParams.get('review')).toBe(heldCount === 2 ? 'overview' : null);
            expect(readWorkflowRunTarget({ runId: decodeURIComponent(url.pathname.split('/').at(-1)!), ...Object.fromEntries(url.searchParams) }))
                .toEqual({ kind: 'managed', runId: 'library-run' });
            await screen.unmount();
        }
        expect(routes[0]).toBe(routes[1]);
    });

    it.each(['failed', 'succeeded'] as const)('acknowledges only the directly opened %s Workflow delivery', async (state) => {
        const { InboxContent } = await import('./InboxContent');
        viewport.width = 390;
        const occurrence: PersonalRunFollowOnceOccurrenceV1 = {
            original: { source: { kind: 'workflow_run', runId: 'library-run' }, revision: 1 },
            event: { kind: state === 'failed' ? 'failed_or_stopped' : 'finished' },
        };
        const model = createModel({
            moreRunIds: ['unrelated-run'],
            runStates: { 'library-run': state, 'unrelated-run': 'succeeded' },
            workflowRunOnceDeliveries: new Map([
                ['library-run', [occurrence]],
                ['unrelated-run', [{ ...occurrence, original: { ...occurrence.original, source: { kind: 'workflow_run', runId: 'unrelated-run' } } }]],
            ]),
        });
        expect(model.items.find(item => item.focus.id === 'library-run')?.source.onceDeliveries).toEqual([occurrence]);
        const acknowledged: string[] = [];
        const screen = await renderScreen(<InboxContent model={{ ...model, markItemOpened: async item => {
            acknowledged.push(item.focus.id);
        } }} view="updates" />);
        await screen.pressByTestIdAsync('inbox.run.library-run');
        await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('library-run')));
        expect(acknowledged).toEqual(['library-run']);
    });

    it('does not rebind another Home\'s Inbox Run to the active Home', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel();
        const screen = await renderScreen(<InboxContent model={{ ...model,
            workflowAttention: { ...model.workflowAttention, serverId: 'other-home' } }} view="updates" />);
        await screen.pressByTestIdAsync('inbox.run.library-run');
        expect(routerPush).not.toHaveBeenCalled();
    });


    it('updates an unchanged Automation attention row age on the shared clock and keeps its open target', async () => {
        // Relative-date deadlines use timeouts; keep that genuine clock boundary under fake time too.
        vi.useRealTimers();
        vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
        const { InboxContent } = await import('./InboxContent');
        const run = createAutomationRunFixture({ id: 'aging-run', state: 'failed', finishedAt: NOW - 60_000 });
        const route = `/workflows/runs/${run.id}?target=occurrence&automationId=${run.automationId}&serverId=server-a` as const;
        const base = createModel({ needsYou: false, automationRunRows: [workflowRunRowFromAutomationRun(run)] });
        const model = { ...base, automationAttentionItems: [{ key: `automation-run:${run.id}`, run, route }],
            automationAttention: { ...base.automationAttention, available: true, phase: 'loaded' as const, runIds: [run.id] } };
        const screen = await renderScreen(<InboxContent model={model} view="updates" />);
        expect(screen.getTextContent()).toContain('1m');
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(screen.getTextContent()).toContain('2m');
        await screen.pressByTestIdAsync(`inbox.automation_run.${run.id}`);
        expect(routerPush).toHaveBeenCalledWith(route);
        await screen.unmount();
    });

    it('puts Action operations after the type sections in Needs you, and the stalled session with its reason in Updates', async () => {
        const { InboxContent } = await import('./InboxContent');
        const needsYou = await renderScreen(<InboxContent model={createModel()} />, { wrapper: PagePresentation });
        expect(scopedByType(needsYou.tree, needsYou.tree.root.findByProps({ testID: 'inbox.section.operations' }), ActionOperationRows)).toHaveLength(1);
        expect(needsYou.tree.findAllByType(InboxReadySessionRow)).toHaveLength(0);
        await needsYou.unmount();

        const updates = await renderScreen(<InboxContent model={createModel()} view="updates" />, { wrapper: PagePresentation });
        expect(updates.tree.root.findByProps({ testID: 'inbox.stalled.stalled-worker' }).props.facts)
            .toEqual(['inbox.work.rows.stalled', 'inbox.work.rows.stalledReason']);
        // An interrupted run with no held step asks for nothing: it is reviewed from its Updates row.
        await updates.tree.pressByTestIdAsync('inbox.run.library-run.review');
        await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('library-run')));
    });

    it('opens a stopped run rather than offering to review it (DESIGN-14 D8)', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent view="updates" model={createModel({
            moreRunIds: ['stopped-run'], runStates: { 'stopped-run': 'cancelled' },
        })} />);

        expect(tree.root.findByProps({ testID: 'inbox.run.library-run.review' }).props.title).toBe('inbox.work.rows.review');
        expect(tree.root.findByProps({ testID: 'inbox.run.stopped-run.review' }).props.title).toBe('inbox.work.groups.openRun');
    });

    it('marks the one item the person came to see (Boards opens the Inbox item, INT §5.1)', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { createInboxItemRoute, readInboxItemFocus } = await import('./inboxItemFocus');
        const selectedRows = (tree: { root: Node }) => Array.from(new Set(tree.root
            .findAll((node) => typeof node.props.testID === 'string' && node.props.selected === true)
            .map((node) => String(node.props.testID))));

        const runRoute = createInboxItemRoute({ kind: 'workflow_run', serverId: 'server-a', id: 'library-run' });
        expect(runRoute.pathname).toBe('/inbox');
        const model = createModel();
        const run = await renderScreen(<InboxContent view="updates" model={{ ...model, workflowAttention: { ...model.workflowAttention, serverId: 'server-a' } }} focusedItem={readInboxItemFocus(runRoute.params.item)} />);
        expect(selectedRows(run.tree as never)).toEqual(['inbox.run.library-run']);

        const sessionRoute = createInboxItemRoute({ kind: 'session', serverId: 'server-a', id: 'stalled-worker' });
        const session = await renderScreen(<InboxContent view="updates" model={createModel()} focusedItem={readInboxItemFocus([sessionRoute.params.item])} />);
        expect(selectedRows(session.tree as never)).toEqual(['inbox.stalled.stalled-worker']);

        const none = await renderScreen(<InboxContent view="updates" model={createModel()} />);
        expect(selectedRows(none.tree as never)).toEqual([]);

        const invalid = await renderScreen(<InboxContent view="updates" model={createModel()} focusedItem={readInboxItemFocus('session: ')} />);
        expect(selectedRows(invalid.tree as never)).toEqual([]);
    });

    it('beside its detail pane, a row selects its item instead of leaving the Inbox (lab inbox-I1)', async () => {
        const { InboxContent } = await import('./InboxContent');
        const selected: unknown[] = [];
        const model = createModel({ openApprovals: [{ id: 'approval-1', header: { serverIdentityId: 'server-a' } }] });
        const hosted = { ...model, workflowAttention: { ...model.workflowAttention, serverId: 'server-a' } };
        const updates = await renderScreen(
            <InboxContent model={hosted} view="updates" onSelectItem={(focus) => selected.push(focus)} />,
        );
        updates.tree.root.findByProps({ testID: 'inbox.stalled.stalled-worker' }).props.onPress();
        await updates.tree.pressByTestIdAsync('inbox.run.library-run');
        await updates.unmount();
        const { tree } = await renderScreen(
            <InboxContent model={hosted} onSelectItem={(focus) => selected.push(focus)} />,
        );
        tree.findByType(ApprovalInboxCard).props.onPress();

        await vi.waitFor(() => expect(selected).toEqual([
            { kind: 'session', serverId: 'server-a', id: 'stalled-worker' },
            { kind: 'workflow_run', serverId: 'server-a', id: 'library-run' },
            { kind: 'approval', serverId: 'server-a', id: 'approval-1' },
        ]));
        expect(routerPush).not.toHaveBeenCalled();
    });

    it("keeps a stopped session's pending request in its row as the Resume card (stale request, A17)", async () => {
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent model={createModel()} />);

        const approvals = tree.root.findByProps({ testID: 'inbox.type.approval' });
        const stoppedCard = scopedByType(tree, approvals, InboxSessionAttentionGroupCard).find((card) => card.props.session.id === 'stopped');
        expect(stoppedCard?.props.permissionRequests.map(({ id }: { id: string }) => id)).toEqual(['p-stopped']);
        // Answer controls exist once per request: nowhere else in the Inbox.
        expect(tree.findAllByType(InboxSessionAttentionGroupCard)).toHaveLength(2);
    });

    it('draws a request-carrying session with its sheet-mates\' anatomy: the Inbox session line and its age', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent model={createModel()} />);

        const approvals = tree.root.findByProps({ testID: 'inbox.type.approval' });
        const card = scopedByType(tree, approvals, InboxSessionAttentionGroupCard).find((entry) => entry.props.session.id === 'stopped');
        const facts = card?.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.endsWith('.stopped.summary:facts'))[0];
        const textOf = (value: unknown): string => typeof value === 'string' ? value
            : Array.isArray(value) ? value.map(textOf).join('')
                : value && typeof value === 'object' && 'props' in value ? textOf((value as { props: { children?: unknown } }).props.children) : '';
        // One session line (no raw Home segment on a single-Home Inbox) and the row's age, like a plain session row.
        expect(textOf(facts?.props.children)).not.toContain('Home');
        expect(card?.findAll((node) => typeof node.props.timestamp === 'number').length).toBeGreaterThan(0);
    });

    it('takes the age from the ranked occurrence when a Session has several requests', async () => {
        const { InboxRelativeTime } = await import('./InboxRelativeTime');
        const { sortSessionPendingRequests } = await import('@/activity/presentation/rankPendingOccurrences');
        const model = createModel();
        const work = model.workGroups.flatMap(group => group.items)
            .find(item => item.kind === 'session' && item.entry.candidate.session.id === 'worker');
        if (work?.kind !== 'session') throw new Error('Missing Session in Inbox test fixture');
        const approval = { id: 'action-approval', tool: 'Host action', createdAt: NOW - 240_000,
            kind: 'user_action' as const, source: 'happier_action', arguments: {} };
        const question = { id: 'question', tool: 'AskUserQuestion', createdAt: NOW - 300_000,
            kind: 'user_action' as const, arguments: {}, questionV1: { mode: 'wait' as const, lasting: false } };
        const recentQuestion = { ...question, id: 'recent-question', createdAt: NOW - 60_000 };
        const permission = { id: 'permission', tool: 'Bash', createdAt: NOW - 120_000,
            kind: 'permission' as const, arguments: {} };
        const row = (entry: typeof work.entry) => <InboxWorkItemRow item={{ ...work, entry }} identityDisplay="auto"
            spansHomes={false} workflowServerId={null} settle={model.settle} setReminder={model.setReminder}
            presentation="screen" navigate={() => {}} />;
        const twoQuestions = await renderScreen(row({ ...work.entry, pendingPermissions: [],
            pendingUserActions: sortSessionPendingRequests([recentQuestion, question]) }), { wrapper: PagePresentation });
        expect(twoQuestions.findByType(InboxRelativeTime).props.timestamp).toBe(question.createdAt);

        const withPermission = await renderScreen(row({ ...work.entry, pendingPermissions: [permission],
            pendingUserActions: [approval, question] }), { wrapper: PagePresentation });
        expect(withPermission.findByType(InboxRelativeTime).props.timestamp).toBe(approval.createdAt);
    });

    it('lets no press reach a row’s answers while a set is being chosen', async () => {
        const { InboxRowSelectionScope } = await import('./InboxRowSelection');
        const { createHappierListMultiSelectionStore } = await import('@happier-dev/plugin-ui/presentation');
        const model = createModel();
        const work = model.workGroups.flatMap(group => group.items)
            .find(item => item.kind === 'session' && item.entry.candidate.session.id === 'worker');
        if (work?.kind !== 'session') throw new Error('Missing Session in Inbox test fixture');
        const question = { id: 'question', tool: 'AskUserQuestion', createdAt: NOW - 300_000,
            kind: 'user_action' as const, arguments: {}, questionV1: { mode: 'wait' as const, lasting: false } };
        const item = { key: 'row' };
        const store = createHappierListMultiSelectionStore({ scopeKey: 'home', visibleOrderedKeys: [item.key] });
        const screen = await renderScreen(<InboxRowSelectionScope item={item} store={store}>
            <InboxWorkItemRow item={{ ...work, entry: { ...work.entry, pendingPermissions: [], pendingUserActions: [question] } }}
                identityDisplay="auto" spansHomes={false} workflowServerId={null} settle={model.settle} setReminder={model.setReminder}
                presentation="screen" navigate={() => {}} />
        </InboxRowSelectionScope>, { wrapper: PagePresentation });
        // While choosing, one press target covers the answers: it takes the row out again instead of answering.
        expect(screen.findByTestId('inbox.row.pick')).toBeNull();
        await act(async () => { store.toggle(item.key); });
        await act(async () => { screen.findByTestId('inbox.row.pick')!.props.onPress(); });
        expect(store.getSnapshot().selectedKeys.has(item.key)).toBe(false);
        await act(async () => { store.exit(); });
        expect(screen.findByTestId('inbox.row.pick')).toBeNull();
    });

    it('shows a snoozed session quietly in Updates with its time and the row menu', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent model={createModel()} view="updates" />);

        const row = tree.root.findByProps({ testID: 'inbox.snoozed.snoozed' });
        expect(row.props.facts.join(' · ')).toContain('inbox.work.rows.snoozedUntil');
        expect(scopedByType(tree, row, InboxSessionRowMenu)).toHaveLength(1);
        // It asks for nothing now, so Needs you does not carry it.
        const needsYou = await renderScreen(<InboxContent model={createModel()} />);
        expect(needsYou.tree.root.findAllByProps({ testID: 'inbox.snoozed.snoozed' })).toHaveLength(0);
    });

    it('names the unreadable peer Home by its Home switcher label and retries that read', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { removeServerProfile, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const { joinHappierFacts } = await import('@happier-dev/plugin-ui/presentation');
        const serverUrl = 'https://unreadable-peer.example.test';
        const profile = await upsertServerProfile({ serverUrl, name: serverUrl });
        try {
            const retry = vi.fn();
            const base = createModel();
            const model = { ...base, artifactSource: { ...base.artifactSource,
                otherHomeApprovalFailures: [{ serverId: profile.id, approvals: [], failed: true, retry }],
            } };
            const { tree } = await renderScreen(<InboxContent model={model} />);
            const line = tree.findByType(SurfaceFreshnessLine);
            expect(line.props.reason).toBe(joinHappierFacts('unreadable-peer.example.test', 'inbox.work.stale.sources'));
            line.props.action.onPress();
            expect(retry).toHaveBeenCalledOnce();
        } finally { await removeServerProfile(profile.id); }
    });

    it('says once that the workflow input is stale while keeping the last-known rows', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel({ workflowStale: true, heldStep: { invocationId: 'inv-1', label: 'Write changelog' } });
        const { tree } = await renderScreen(<InboxContent model={model} />);

        const line = tree.findByType(SurfaceFreshnessLine);
        expect(line.props.asOf).toBe(NOW - 60_000);
        expect(line.props.action.onPress).toBe(model.workflowAttention.retry);
        expect(tree.root.findByProps({ testID: 'inbox.type.decision' }).findAllByProps({ testID: 'inbox.run.library-run' }).length).toBeGreaterThan(0);
    });

    it.each(['screen', 'popover'] as const)('shows unavailable with retry instead of empty on the %s', async (presentation) => {
        const { InboxContent } = await import('./InboxContent');
        const retry = vi.fn();
        const base = createModel({ needsYou: false });
        const model = { ...base, friendRequests: [],
            sessionPresentation: { ...base.sessionPresentation, readySessions: [], markAllReadTargets: [] },
            hasPrimaryAttention: false, showCaughtUp: false,
            workflowAttention: { ...EMPTY_WORKFLOW_ATTENTION_SOURCE, available: true, phase: 'failed' as const,
                refreshFailed: true, retry },
        };
        const { tree, pressByTestId } = await renderScreen(<InboxContent model={model} presentation={presentation} />);

        expect(tree.root.findAllByProps({ testID: 'inbox.empty' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'inbox.workflow_stale' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'inbox.workflow_unavailable' }).length).toBeGreaterThan(0);
        pressByTestId('inbox.workflow_retry');
        expect(retry).toHaveBeenCalledOnce();
    });

    it('keeps an empty stale workflow list truthful instead of adding a caught-up state', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel({ needsYou: false, workflowStale: true });
        const { tree } = await renderScreen(<InboxContent model={model} />);
        expect(tree.root.findAllByProps({ testID: 'inbox.empty' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'inbox.workflow_unavailable' }).length).toBeGreaterThan(0);
    });

    it('keeps finished sessions and people in Updates, with mark-all as that section action', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel();
        const { tree, pressByTestId } = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });

        expect(groupOrder(tree as never)).toEqual([]);
        expect(tree.findAllByType(InboxReadySessionRow)).toHaveLength(1);
        expect(tree.findAllByType(UserCard)).toHaveLength(1);
        pressByTestId('inbox.ready.mark_all_read');
        expect(model.markRead).toHaveBeenCalledWith(model.sessionPresentation.markAllReadTargets);
    });

    it('uses the model availability for row and bulk read controls', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { SectionActionButton } = await import('@/components/ui/lists/SectionActionButton');
        const base = createModel();
        const target = base.sessionPresentation.markAllReadTargets[0]!;
        const model = { ...base, items: base.items.map(item => item.source.kind === 'session' ? item : { ...item, read: true }),
            readUnavailableReasonBySessionAddress: new Map([[target.key, 'Home offline']]),
            markAllReadUnavailableReason: 'Home offline' };
        const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        const row = screen.tree.findByType(InboxReadySessionRow);
        expect(row.props.readUnavailableReason).toBe('Home offline');
        const bulk = screen.tree.findAllByType(SectionActionButton).find(node => node.props.testID === 'inbox.ready.mark_all_read')!;
        expect(bulk.props.disabled).toBe(true);
        expect(bulk.props.accessibilityHint).toBe('Home offline');
        await act(async () => { bulk.props.onPress(); });
        expect(model.markRead).not.toHaveBeenCalled();
    });

    it('shows the calm empty Needs you state with no action when nothing waits on the person', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent model={createModel({ needsYou: false })} />);

        // Updates still hold a finished session, so this is "Nothing needs you", not "all caught up".
        const empty = tree.findByType(EmptyState);
        expect(empty.props.title).toBe('inbox.work.empty.title');
        expect(empty.props.layout).toBe('page');
        expect(empty.props.primaryAction).toBeUndefined();
        expect(tree.root.findAllByProps({ accessibilityRole: 'header', accessibilityLabel: 'inbox.work.empty.title' }).length).toBeGreaterThan(0);
    });

    it('keeps the popover flat: Needs you types inline, Updates as one line', async () => {
        const { InboxContent } = await import('./InboxContent');
        const onOpenInbox = vi.fn();
        const { tree } = await renderScreen(
            <InboxContent model={createModel({ heldStep: { invocationId: 'inv-1', label: 'Write changelog' } })} presentation="popover" onOpenInbox={onOpenInbox} />,
        );

        expect(tree.findAllByType(ItemGroup)).toHaveLength(0);
        const typeSections = Array.from(new Set(tree.root
            .findAll((node) => typeof node.props.testID === 'string' && /^inbox\.type\.[a-z_]+$/.test(String(node.props.testID)))
            .map((node) => String(node.props.testID))));
        expect(typeSections).toEqual(['inbox.type.approval', 'inbox.type.decision']);
        expect(groupOrder(tree as never)).toEqual([]);
        // What asks for nothing now is one line to Updates, not rows.
        expect(tree.root.findAllByProps({ testID: 'inbox.stalled.stalled-worker' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'inbox.session.failed' })).toHaveLength(0);
        tree.root.findByProps({ testID: 'inbox.popover.updates' }).props.onPress();
        expect(onOpenInbox).toHaveBeenCalledTimes(1);
    });

    it('gives a popover row its title’s full width: kind and age on the line beneath and the answer inline (lab inbox-I2, phone-P4)', async () => {
        const { InboxContent } = await import('./InboxContent');
        // A run waiting for review is a decision, so the popover draws it.
        const { tree } = await renderScreen(<InboxContent model={createModel({ runStates: { 'library-run': 'waiting_for_review' } })}
            presentation="popover" onOpenInbox={vi.fn()} />);

        const runRow = tree.root.findByProps({ testID: 'inbox.run.library-run' });
        // Every row here needs the person: no state column and no state word compete with the title;
        // the line beneath says what it is and how long it has waited ("Workflow run · 8m").
        expect(runRow.findAllByProps({ testID: 'inbox.run.library-run.summary:state:label' })).toHaveLength(0);
        const facts = tree.findHostByTestId('inbox.run.library-run.summary:facts')!;
        expect(facts.props.numberOfLines).toBe(1);
        const textOf = (value: unknown): string => typeof value === 'string' ? value
            : Array.isArray(value) ? value.map(textOf).join('')
                : value && typeof value === 'object' && 'props' in value ? textOf((value as { props: { children?: unknown } }).props.children) : '';
        const line = textOf(facts.props.children);
        expect(line).toContain('inbox.work.rows.workflowRun');
        expect(line).not.toContain('workflows.runState');
        // The age rides at the end of that line, not in a trailing column, and outside the truncating
        // facts text, so a long fact is cut before the age is. (the bundler may suffix the component's name)
        const isAge = (node: { type: unknown }) => typeof node.type === 'function' && /^InboxRelativeTime\d*$/.test((node.type as { name: string }).name);
        expect(runRow.findAll(isAge).length).toBeGreaterThan(0);
        expect(facts.findAll(isAge)).toHaveLength(0);
        expect(tree.root.findByProps({ testID: 'inbox.run.library-run.review' })).toBeTruthy();
    });

    it('names the step a held run waits on and its lane under the run (lab inbox-I1, DESIGN-15 R5)', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent model={createModel({
            heldStep: { invocationId: 'inv-changelog', label: 'Write changelog', laneLabel: 'Changelog' },
        })} />);
        const facts = tree.findHostByTestId('inbox.run.library-run.summary:facts')!;
        const textOf = (value: unknown): string => typeof value === 'string' ? value
            : Array.isArray(value) ? value.map(textOf).join('')
                : value && typeof value === 'object' && 'props' in value ? textOf((value as { props: { children?: unknown } }).props.children) : '';
        const line = textOf(facts.props.children);
        expect(line).toContain('workflows.run.attentionWaitRow');
        expect(line).toContain('Changelog');
        // The line already says it waits for you; the state column does not say it again (DESIGN-16 D8).
        expect(tree.findHostByTestId('inbox.run.library-run.summary:state:label')).toBeNull();
    });

    // UI SYSTEM ORCH ruling 12-14: a raw portable identity is never a route. A Home this device does not have
    // opens through the Home the row was read from, whose page says the asking Home is unavailable.
    it('opens an approval from a Home this device does not have through the Home it was read from', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel({
            openApprovals: [{
                id: 'approval-home-b',
                header: { serverId: 'creator-local-b', serverIdentityId: 'stable-home-b' },
            }],
        });
        const { tree } = await renderScreen(<InboxContent model={model} />);

        tree.findByType(ApprovalInboxCard).props.onPress();

        expect(routerPush).toHaveBeenCalledWith('/inbox/approvals/approval-home-b?serverId=server-a');
    });

    it("states each row's word and tone through the shared work-status owner (INT §5.3), never a local rule", async () => {
        const { InboxContent } = await import('./InboxContent');
        const { resolveWorkStatusTone } = await import('@/components/work/status/resolveWorkStatusTone');
        const { readSessionWorkStatusFacts } = await import('@/components/work/status/sessionWorkStatusFacts');
        const { workStatusWordStyle } = await import('@/components/work/status/workStatusTreatment');
        const { describeWorkflowRunState } = await import('@/components/workflows/presentation/workflowLifecyclePresentation');
        const { readWorkflowRunWorkStatusFacts } = await import('@/components/work/status/workflowWorkStatusFacts');
        const model = createModel();
        const { tree } = await renderScreen(<InboxContent model={model} view="updates" />);

        // A failed session: the Session owner's word in quiet ink; red is its mark's alone (UI refinements 2026-11-21).
        const failedStatus = resolveWorkStatusTone({ kind: 'session', facts: readSessionWorkStatusFacts(failed, NOW) });
        expect(failedStatus.tone).toBe('danger');
        const failedWord = tree.findHostByTestId('inbox.session.failed.summary:state:label')!;
        expect(failedWord.props.children).toBe(failedStatus.word);
        expect(NativeStyleSheet.flatten(failedWord.props.style).color).toBe(workStatusWordStyle('neutral').color);
        expect(tree.findHostByTestId('inbox.session.failed.summary:facts')!.findAll((node) => node.props.children === failedStatus.word)).toHaveLength(0);
        // Its mark is the calm rose dot from the shared row-mark owner (owner ruling 2026-11-01), never a warning icon.
        const failedRow = tree.findHostByTestId('inbox.session.failed')!;
        expect(failedRow.findAll((node) => node.type === WorkStatusRowMark.type)
            .map((mark) => resolveWorkStatusRowMark(mark.props.status))).toEqual(['danger']);
        expect(failedRow.findAll((node) => node.type === Icon.type && node.props.name === 'warning')).toHaveLength(0);

        // Updates retains the Run owner's state and tone; C1 admission alone chooses Needs you membership.
        const run = model.workGroups.flatMap(group => group.items).find(item => item.kind === 'workflow_run');
        if (run?.kind !== 'workflow_run' || !run.row.summary) throw new Error('Expected the held Run summary');
        const runStatus = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(run.row.summary) });
        expect(runStatus.attentionType).toBeNull();
        const runRow = tree.root.findByProps({ testID: 'inbox.run.library-run' });
        expect(runRow.props.title).not.toBe(describeWorkflowRunState('interrupted').label);
        const runWord = tree.findHostByTestId('inbox.run.library-run.summary:state:label')!;
        expect(runWord.props.children).toBe(runStatus.word);
        expect(NativeStyleSheet.flatten(runWord.props.style).color).toBe(workStatusWordStyle(runStatus.tone).color);

        // A stalled worker: its Session word beside the row's own explanation.
        const stalledStatus = resolveWorkStatusTone({ kind: 'session', facts: readSessionWorkStatusFacts(stalledWorker, NOW) });
        const stalledWord = tree.findHostByTestId('inbox.stalled.stalled-worker.summary:state:label')!;
        expect(stalledWord.props.children).toBe(stalledStatus.word);
        expect(NativeStyleSheet.flatten(stalledWord.props.style).color).toBe(workStatusWordStyle(stalledStatus.tone).color);
    });

    it('states a finished session in Updates with its own word, healthy and neutral', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent model={createModel()} view="updates" />);

        const row = tree.findByType(InboxReadySessionRow);
        // The Session owner's word replaces the Inbox-local "Ready for review" status.
        expect(row.props.statusTone).toBe('neutral');
        expect(typeof row.props.statusWord).toBe('string');
        expect(String(row.props.subtitle)).not.toContain('status.readyForReview');
    });

    it('removes the leading slot when the canonical Session-list identity preference is none', async () => {
        storage.setState({ settings: { ...storage.getState().settings, sessionListIdentityDisplay: 'none' } });
        const { InboxContent } = await import('./InboxContent');
        const { tree } = await renderScreen(<InboxContent model={createModel()} view="updates" />);

        const failedRow = tree.root.findByProps({ testID: 'inbox.session.failed' });
        // A failed session keeps its failure glyph; identity marks follow the preference.
        expect(scopedByType(tree, failedRow, SessionListIdentity)).toHaveLength(0);
    });
});

function mentionItem(id: string): InboxItem {
    const focus = { kind: 'discussion', serverId: 'server-a', id: 'disc-1', messageId: id } as const;
    return { key: `discussion:server-a:disc-1:${id}`, producer: 'live', type: 'mention', view: 'mentions',
        title: 'Retry cap during deploys', context: null, createdAt: NOW - 120_000, read: false, focus,
        pageRoute: `/discussions/disc-1`, source: { kind: 'discussion', id: 'disc-1', serverId: 'server-a' } };
}

describe('InboxContent renders the canonical item model in three views (C1 L10, lab P4)', () => {

    it('groups Needs you by type — Approvals, Decisions, Blocked — never by work root', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = createModel({ heldStep: { invocationId: 'inv-1', label: 'Write changelog' } });
        const { tree } = await renderScreen(<InboxContent model={model} />, { wrapper: PagePresentation });

        const typeSections = Array.from(new Set(tree.root
            .findAll((node) => typeof node.props.testID === 'string' && /^inbox\.type\.[a-z_]+$/.test(String(node.props.testID)))
            .map((node) => String(node.props.testID))));
        expect(typeSections).toEqual(['inbox.type.approval', 'inbox.type.decision']);
        expect(groupOrder(tree as never)).toEqual([]);
        const approvals = tree.root.findByProps({ testID: 'inbox.type.approval' });
        // The worker's and the stopped session's prompts keep their answer cards; the open approval its card.
        expect(scopedByType(tree, approvals, InboxSessionAttentionGroupCard).map((card) => card.props.session.id)).toEqual(['worker', 'stopped']);
        expect(scopedByType(tree, approvals, ApprovalInboxCard)).toHaveLength(1);
        const decisions = tree.root.findByProps({ testID: 'inbox.type.decision' });
        expect(decisions.findAllByProps({ testID: 'inbox.run.library-run' }).length).toBeGreaterThan(0);
        // What asks for nothing now (stalled, snoozed, a failed turn) is not in Needs you.
        expect(tree.root.findAllByProps({ testID: 'inbox.stalled.stalled-worker' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'inbox.snoozed.snoozed' })).toHaveLength(0);
    });

    it('says where an item comes from on its one line, unless its title already says it', async () => {
        const { InboxContent } = await import('./InboxContent');
        const named = (id: string, title: string): InboxItem => {
            const item = mentionItem(id);
            return { ...item, title, source: { ...item.source, displayName: 'Release planning' } };
        };
        const model = createModel({ extraItems: [named('m-1', 'Retry cap during deploys'), named('m-2', 'Release planning')] });
        const screen = await renderScreen(<InboxContent model={model} view="mentions" />, { wrapper: PagePresentation });
        const facts = (id: string) => screen.findByTestId(`inbox.item.discussion:server-a:disc-1:${id}`)!.props.accessibilityLabel as string;
        expect(facts('m-1')).toContain('Release planning');
        expect(facts('m-2').match(/Release planning/g)).toHaveLength(1);
    });

    it('says on which computer a Run without a Session works, so two of one name can be told apart', async () => {
        const machine = (id: string, displayName: string) => createHydratedPlainMachineFixture({ id, accountId: 'account-a',
            machine: { metadata: { ...createMachineFixture().metadata!, displayName } } });
        storage.setState({ machineListByServerId: { ...storage.getState().machineListByServerId,
            'server-a': [machine('m-studio', 'Studio computer'), machine('m-travel', 'Travel laptop')] } });
        const { InboxContent } = await import('./InboxContent');
        const failedReview = (runId: string, machineId: string) => ({ address: { serverId: 'server-a', machineId },
            run: ExecutionRunPublicStateSchema.parse({ runId, callId: 'call', sidechainId: 'sidechain', intent: 'review',
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'request_response', status: 'failed', startedAtMs: NOW - 60_000, finishedAtMs: NOW - 30_000 }),
            onceDeliveries: [RunFollowOccurrenceV1Schema.parse({ original: { source: { kind: 'execution_run', machineId, runId },
                terminalEventId: `end-${runId}` }, event: { kind: 'finished' } })] });
        const extraItems = buildInboxItems({ workGroups: [], sessionPresentation: { sessionsNeedingAttention: [], readySessions: [] } as never,
            workflowServerId: 'server-a', accountServerId: 'server-a', notices: [],
            executionRuns: [failedReview('run-1', 'm-studio'), failedReview('run-2', 'm-travel')] });
        const screen = await renderScreen(<InboxContent model={createModel({ needsYou: false, extraItems })} view="updates" />, { wrapper: PagePresentation });
        const label = (runId: string) => screen.findByTestId(`inbox.run.${runId}`)!.props.accessibilityLabel as string;
        expect(label('run-1')).toContain('Studio computer');
        expect(label('run-2')).toContain('Travel laptop');
        expect(screen.findByTestId('inbox.run.run-1.summary:live')).toBeNull();
    });

    it('shows Mentions as their own view, each opening its item, with a calm empty state when none', async () => {
        const { InboxContent } = await import('./InboxContent');
        const onSelectItem = vi.fn();
        const model = createModel({ extraItems: [mentionItem('m-1')] });
        const screen = await renderScreen(<InboxContent model={model} view="mentions" onSelectItem={onSelectItem} />, { wrapper: PagePresentation });
        const row = screen.findByTestId('inbox.item.discussion:server-a:disc-1:m-1');
        expect(row).not.toBeNull();
        row!.props.onPress();
        expect(onSelectItem).toHaveBeenCalledWith(mentionItem('m-1').focus);
        expect(screen.findByTestId('inbox.empty')).toBeNull();
        await screen.unmount();

        const empty = await renderScreen(<InboxContent model={createModel()} view="mentions" />, { wrapper: PagePresentation });
        expect(empty.tree.findByType(EmptyState).props.title).toBe('inbox.work.mentionsEmpty.title');
    });

    it('leads a mention with the face of the person who wrote it, and keeps the type glyph when no author is known (lab P4-Mp)', async () => {
        const { InboxContent } = await import('./InboxContent');
        const { Avatar } = await import('@/components/ui/avatar/Avatar');
        const authored: InboxItem = { ...mentionItem('m-1'), author: { name: 'Ben', avatar: { id: 'server-a:account-ben', imageUrl: null } } };
        const screen = await renderScreen(<InboxContent model={createModel({ extraItems: [authored, mentionItem('m-2')] })} view="mentions" />, { wrapper: PagePresentation });
        const mark = (id: string) => screen.tree.findAllByType(InboxWorkRow)
            .find((row) => row.props.testID === `inbox.item.discussion:server-a:disc-1:${id}`)!.props.mark as React.ReactElement;
        expect(screen.tree.findAllByType(Avatar).some((avatar) => avatar.props.id === 'server-a:account-ben')).toBe(true);
        expect(mark('m-2').type).toBe(Icon);
    });

    it('tells a partial source against the view it is in: an empty tab is unavailable, never "nothing here"', async () => {
        const { InboxContent } = await import('./InboxContent');
        const retry = vi.fn();
        const model = { ...createModel(), artifactSource: { scope: null, phase: 'partial' as const, retry } };

        // Mentions holds nothing retained: the state replaces it, with its own retry and no calm empty state.
        const mentions = await renderScreen(<InboxContent model={model} view="mentions" />, { wrapper: PagePresentation });
        expect(mentions.findByTestId('inbox.artifacts_unavailable')).not.toBeNull();
        expect(mentions.findByTestId('inbox.artifacts_stale')).toBeNull();
        expect(mentions.findByTestId('inbox.empty')).toBeNull();
        await mentions.unmount();

        // Needs you keeps its rows at full strength under one quiet line.
        const needsYou = await renderScreen(<InboxContent model={model} view="needs_you" />, { wrapper: PagePresentation });
        expect(needsYou.findByTestId('inbox.artifacts_stale')).not.toBeNull();
        expect(needsYou.findByTestId('inbox.artifacts_unavailable')).toBeNull();
    });

    it('keeps the normal empty Mentions state when live work sources fail', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = { ...createModel(), liveItemsIncomplete: true };
        const screen = await renderScreen(<InboxContent model={model} view="mentions" />, { wrapper: PagePresentation });

        expect(screen.findByTestId('inbox.artifacts_unavailable')).toBeNull();
        expect(screen.tree.findByType(EmptyState).props.title).toBe('inbox.work.mentionsEmpty.title');
    });

    it('says the list is not whole yet while sources still load under rows already read, and drops it once settled', async () => {
        const { InboxContent } = await import('./InboxContent');
        const loading = await renderScreen(<InboxContent model={{ ...createModel(), isLoading: true }} view="needs_you" />,
            { wrapper: PagePresentation });
        expect(loading.findByTestId('inbox.type.approval')).not.toBeNull();
        expect(loading.findByTestId('inbox.loading_rest')).not.toBeNull();
        await loading.unmount();

        const settled = await renderScreen(<InboxContent model={createModel()} view="needs_you" />, { wrapper: PagePresentation });
        expect(settled.findByTestId('inbox.loading_rest')).toBeNull();
    });

    it('does not call an Updates view caught up while a followed Run could not be read, and retries that source (BI1 round 3)', async () => {
        const { InboxContent } = await import('./InboxContent');
        const retryRuns = vi.fn();
        const retryArtifacts = vi.fn();
        const model = { ...createModel({ needsYou: false }), items: [], friendRequests: [], openUsageNotices: [],
            artifactSource: { scope: null, phase: 'current' as const, retry: retryArtifacts },
            executionRunAttention: { loading: false, failed: true, retry: retryRuns } };
        const updates = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        expect(updates.findByTestId('inbox.empty')).toBeNull();
        expect(updates.findByTestId('inbox.artifacts_unavailable')).not.toBeNull();
        // The one Retry reads again what failed: the followed Runs, not the Artifacts that are current.
        await act(async () => { updates.pressByTestId('inbox.artifacts_retry'); });
        expect(retryRuns).toHaveBeenCalledTimes(1);
        expect(retryArtifacts).not.toHaveBeenCalled();
    });

    it('shows a first read in Mentions and Updates as loading, not as a blank page', async () => {
        const { InboxContent } = await import('./InboxContent');
        const model = { ...createModel(), isLoading: true, hasPrimaryAttention: true, artifactSource: { scope: null, phase: 'loading' as const, retry: () => undefined } };
        for (const view of ['mentions', 'updates'] as const) {
            const screen = await renderScreen(<InboxContent model={{ ...model, items: [], friendRequests: [], openUsageNotices: [] }} view={view} />, { wrapper: PagePresentation });
            expect(screen.tree.findAllByType(ActivitySpinner)).toHaveLength(1);
            expect(screen.findByTestId('inbox.empty')).toBeNull();
            await screen.unmount();
        }
    });

    it('walks the mounted Needs-you order and retains an answered detail until explicit navigation', async () => {
        const { InboxContent } = await import('./InboxContent');
        connection = await restoreServerAccountForTest({ serverUrl: 'https://server-a', accountId: 'account-a' });
        const serverId = (await import('@/sync/domains/server/serverRuntime')).getActiveServerSnapshot().serverId;
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('navigator', { platform: 'Linux' });
        storage.setState({ settings: { ...storage.getState().settings, keyboardSingleKeyShortcutsEnabled: true } });
        const base = createModel({ serverId, heldStep: { invocationId: 'inv-order', label: 'Review result' } });
        const decision = base.items.find(item => item.type === 'decision')!;
        const approvals = base.items.filter(item => item.type === 'approval');
        const model = { ...base, markItemOpened: async () => {} };
        const render = (value: InboxModel) => <KeyboardShortcutProvider handlers={{}}>
            <NavigableInbox model={value} view="needs_you" content={InboxContent} />
        </KeyboardShortcutProvider>;
        const screen = await renderScreen(render(model), { wrapper: PagePresentation });
        const expected = [...approvals, decision];
        expect(screen.tree.findAllByType(InboxWorkItemRow).map(node => node.props.item.key)).toEqual(expected.map(item => item.key));
        for (const item of expected) {
            await act(async () => pressInboxKey('ArrowDown'));
            expect(screen.findByTestId('inbox.selected')?.props.children).toBe(JSON.stringify(item.focus));
        }
        for (const item of expected.slice(0, -1).reverse()) {
            await act(async () => pressInboxKey('k'));
            expect(screen.findByTestId('inbox.selected')?.props.children).toBe(JSON.stringify(item.focus));
        }
        await screen.update(render({ ...model, items: model.items.filter(item => item.key !== expected[0]!.key),
            sessionCandidates: model.sessionCandidates.map(entry => entry.sessionId === expected[0]!.focus.id
                ? candidate(entry.session, [], serverId, entry.presentationSource) : entry) }));
        expect(screen.findByTestId('inbox.selected')?.props.children).toBe(JSON.stringify(expected[0]!.focus));
        await act(async () => pressInboxKey('j'));
        expect(screen.findByTestId('inbox.selected')?.props.children).toBe(JSON.stringify(expected[1]!.focus));
    });

    it.each(['updates', 'mentions'] as const)('moves mounted %s to Earlier at local midnight', async view => {
        const { InboxContent } = await import('./InboxContent');
        const beforeMidnight = new Date(2039, 0, 15, 23, 59, 59, 900);
        vi.useRealTimers();
        vi.useFakeTimers({ now: beforeMidnight, toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
        try {
            const item: InboxItem = { ...mentionItem('midnight'), view, type: view === 'updates' ? 'update' : 'mention',
                createdAt: beforeMidnight.getTime() };
            const model = { ...createModel({ needsYou: false }), items: [item] };
            const screen = await renderScreen(<InboxContent model={model} view={view} />, { wrapper: PagePresentation });
            expect(screen.findByTestId('inbox.day.today')).not.toBeNull();
            await act(async () => { vi.advanceTimersByTime(100); });
            expect(screen.findByTestId('inbox.day.today')).toBeNull();
            expect(screen.findByTestId('inbox.day.earlier')).not.toBeNull();
            await screen.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['updates', 'mentions'] as const)('walks the mounted %s in descending arrival time', async view => {
        const { InboxContent } = await import('./InboxContent');
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('navigator', { platform: 'Linux' });
        storage.setState({ settings: { ...storage.getState().settings, keyboardSingleKeyShortcutsEnabled: true } });
        const rows = [mentionItem('newer'), mentionItem('middle'), mentionItem('older')].map((item, index) => ({
            ...item, type: view === 'updates' ? 'update' as const : 'mention' as const, view,
            createdAt: NOW - [1_000, 60_000, 90_000_000][index]!,
        }));
        const model = { ...createModel({ needsYou: false }), items: rows, markItemOpened: async () => {} };
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <NavigableInbox model={model} view={view} content={InboxContent} />
        </KeyboardShortcutProvider>, { wrapper: PagePresentation });
        expect(screen.tree.findAllByType(InboxWorkRow).map(node => node.props.testID))
            .toEqual(rows.map(item => `inbox.item.${item.key}`));
        for (const item of rows) {
            await act(async () => pressInboxKey('j'));
            expect(screen.findByTestId('inbox.selected')?.props.children).toBe(JSON.stringify(item.focus));
        }
    });

    it('dismisses any stored notice from its own row through the shared notice owner (C1 M4)', async () => {
        const { InboxContent } = await import('./InboxContent');
        const notices = (['update', 'decision'] as const).map((type) => {
            const artifact = createAccountNoticeArtifactFixture({ id: `notice-${type}`, createdAt: NOW - 60_000,
                header: { type, page: undefined, title: `Notice ${type}`, body: 'Plain words',
                    ...(type === 'decision' ? { reviewAttention: { requestedVerdict: true, subjectKind: 'comparison' } } : {}) } });
            return { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.rawHeader) };
        });
        const base = createModel({ needsYou: false });
        const sessionPresentation = { ...base.sessionPresentation, readySessions: [], markAllReadTargets: [] };
        const dismissAccountNotice = vi.fn(async () => {});
        const items = buildInboxItems({ workGroups: [], sessionPresentation: sessionPresentation as never,
            workflowServerId: 'server-a', accountServerId: 'server-a', notices,
            pluginDisplayNames: new Map([['acme.review', 'Acme Review']]) });
        const model = { ...base, sessionPresentation, friendRequests: [], items, accountNotices: notices, openAccountNotices: notices,
            dismissAccountNotice } as InboxModel;
        for (const [view, notice] of [['updates', notices[0]!], ['needs_you', notices[1]!]] as const) {
            const screen = await renderScreen(<InboxContent model={model} view={view} />, { wrapper: PagePresentation });
            const item = items.find((row) => row.source.id === notice.artifact.id)!;
            const row = screen.tree.findAllByType(InboxWorkRow).find(node => node.props.testID === `inbox.item.${item.key}`)!;
            if (notice.header.type === 'decision') {
                expect(item.sourceLabel).toBeDefined();
                expect(row.props.facts[0]).toBe(item.sourceLabel);
            } else expect(row.props.facts[0]).toBe('Acme Review');
            // The row's one trailing control is its … menu, as on every Inbox row; Dismiss is in it.
            await chooseDropdownMenuItem(screen, `inbox.item.${item.key}.dismiss`, 'inbox.dismiss');
            expect(dismissAccountNotice).toHaveBeenLastCalledWith(notice);
            await screen.unmount();
        }
        // Live owners keep their own quick actions; a session row gains no notice Dismiss.
        const plain = await renderScreen(<InboxContent model={createModel({ extraItems: [mentionItem('m-2')] })} view="mentions" />, { wrapper: PagePresentation });
        expect(plain.findByTestId('inbox.item.discussion:server-a:disc-1:m-2.dismiss')).toBeNull();
    });

    it('offers Triage only on the row of a community report', async () => {
        const { InboxContent } = await import('./InboxContent');
        const notices = (['report', 'other'] as const).map((id) => {
            const artifact = createAccountNoticeArtifactFixture({ id: `notice-${id}`, createdAt: NOW - 60_000,
                header: { type: 'update', page: undefined, title: `Notice ${id}`, body: 'Plain words',
                    ...(id === 'report' ? { source: { kind: 'host', topic: 'community_index_report' }, communityIndexReportId: 'report-spam' } : {}) } });
            return { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.rawHeader) };
        });
        const base = createModel({ needsYou: false });
        const sessionPresentation = { ...base.sessionPresentation, readySessions: [], markAllReadTargets: [] };
        const items = buildInboxItems({ workGroups: [], sessionPresentation: sessionPresentation as never,
            workflowServerId: 'server-a', accountServerId: 'server-a', notices });
        const model = { ...base, sessionPresentation, friendRequests: [], items, accountNotices: notices, openAccountNotices: notices } as InboxModel;
        const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
        const triage = (id: string) => screen.findByTestId(`inbox.item.${items.find(row => row.source.id === `notice-${id}`)!.key}.triage`);
        expect(triage('report')).not.toBeNull();
        expect(triage('other')).toBeNull();
    });

    it('lists Updates newest first: finished sessions, what stopped asking, and people', async () => {
        const { InboxContent } = await import('./InboxContent');
        const screen = await renderScreen(<InboxContent model={createModel()} view="updates" />, { wrapper: PagePresentation });
        const { tree } = screen;
        const ready = tree.findAllByType(InboxReadySessionRow);
        expect(ready).toHaveLength(1);
        expect(screen.getTextContent(ready[0]!)).toContain('3m');
        expect(tree.root.findAllByProps({ testID: 'inbox.stalled.stalled-worker' }).length).toBeGreaterThan(0);
        expect(tree.root.findAllByProps({ testID: 'inbox.snoozed.snoozed' }).length).toBeGreaterThan(0);
        expect(tree.findAllByType(UserCard)).toHaveLength(1);
    });
});


const readyRow = (id: string) => `inbox.ready_session.server-a.${id}`;
it('selects a ready Session by keyboard and press in the wide Inbox', async () => {
    const { InboxContent } = await import('./InboxContent');
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { platform: 'Linux' });
    storage.setState({ settings: { ...storage.getState().settings, keyboardSingleKeyShortcutsEnabled: true } });
    const base = createModel({ needsYou: false, readySessionIds: ['ready-a'] });
    const item = base.items.find(item => item.focus.id === 'ready-a')!;
    const model = { ...base, items: [item] };
    const inbox = <KeyboardShortcutProvider handlers={{}}>
        <NavigableInbox model={model} view="updates" content={InboxContent} />
    </KeyboardShortcutProvider>;
    const keyboard = await renderScreen(inbox, { wrapper: PagePresentation });
    await act(async () => pressInboxKey('j'));
    expect(keyboard.findByTestId('inbox.selected')?.props.children).toBe(JSON.stringify(item.focus));
    const keyboardSelected = keyboard.findAllByType(InboxWorkRow).find(row => row.props.testID === readyRow('ready-a'))?.props.selected;
    await keyboard.unmount();

    const pointer = await renderScreen(inbox, { wrapper: PagePresentation });
    await pointer.pressByTestIdAsync(readyRow('ready-a'));
    expect({
        focused: pointer.findByTestId('inbox.selected')?.props.children,
        navigations: routerPush.mock.calls,
        keyboardSelected,
        pointerSelected: pointer.findAllByType(InboxWorkRow).find(row => row.props.testID === readyRow('ready-a'))?.props.selected,
    }).toEqual({ focused: JSON.stringify(item.focus), navigations: [], keyboardSelected: true, pointerSelected: true });
});

it('opens a ready Session at 390 points while Mark read is pending', async () => {
    const { InboxContent } = await import('./InboxContent');
    const base = createModel({ needsYou: false, readySessionIds: ['ready-a'] });
    viewport.width = 390;
    const model = { ...base, pendingReadKeys: new Set([base.sessionPresentation.markAllReadTargets[0]!.key]),
        items: base.items.map((item): InboxItem => item.focus.kind === 'session' && item.focus.id === 'ready-a'
            ? { ...item, focus: { ...item.focus, jumpSeq: 13 }, pageRoute: '/session/ready-a?serverId=server-a&jumpSeq=13' }
            : item) };
    const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
    await screen.pressByTestIdAsync(readyRow('ready-a'));
    expect(routerPush).toHaveBeenCalledWith('/session/ready-a?serverId=server-a&jumpSeq=13');
    expect(model.markRead).not.toHaveBeenCalled();
});

/** Starts a selection the way a finger does (long press); a desktop modifier click reaches the same owner. */
async function startSelection(screen: Awaited<ReturnType<typeof renderScreen>>, rowTestID: string) {
    await act(async () => { screen.findByTestId(rowTestID)!.props.onLongPress(); });
}
const isChecked = (screen: Awaited<ReturnType<typeof renderScreen>>, rowTestID: string) =>
    screen.findHostByTestId(rowTestID)?.props['aria-checked'];

it('selects as Collection rows do: no checkbox at rest, then the row itself is the checkbox with the selected fill', async () => {
    const { InboxContent } = await import('./InboxContent');
    // Owner decision KBD-SELBAR S1/T1 (3f02d57d85b): list selection uses the shared ink mark.
    const { ListSelectionMark } = await import('@/components/ui/selection/SelectionCheckGlyph');
    const model = createModel({ needsYou: false, readySessionIds: ['ready-a', 'ready-b'] });
    const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
    expect(screen.findAllByType(ListSelectionMark)).toHaveLength(0);
    expect(isChecked(screen, readyRow('ready-a'))).toBeUndefined();
    await startSelection(screen, readyRow('ready-a'));
    expect(screen.findAllByType(ListSelectionMark).map(mark => mark.props.selected)).toEqual([true, false]);
    expect(isChecked(screen, readyRow('ready-a'))).toBe(true);
    // In a selection a plain press chooses rather than opens.
    await screen.pressByTestIdAsync(readyRow('ready-b'));
    expect(isChecked(screen, readyRow('ready-b'))).toBe(true);
    expect(model.markRead).not.toHaveBeenCalled();
});

it('removes Sessions marked read from selection and keeps the skipped Session selected', async () => {
    const { InboxContent } = await import('./InboxContent');
    const initial = createModel({ needsYou: false, readySessionIds: ['ready-a', 'ready-b', 'ready-c'] });
    const markRead = vi.fn(async () => new Map(initial.sessionPresentation.markAllReadTargets.map(target => [
        target.key, target.sessionId === 'ready-c' ? 'skipped' : 'succeeded',
    ] as const)));
    const model = { ...initial, markRead };
    const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
    await startSelection(screen, readyRow('ready-a'));
    await screen.pressByTestIdAsync(readyRow('ready-b'));
    await screen.pressByTestIdAsync(readyRow('ready-c'));
    await screen.pressByTestIdAsync('inbox.selection.read');
    expect(model.markRead).toHaveBeenCalledTimes(1);
    expect(isChecked(screen, readyRow('ready-a'))).toBe(false);
    expect(isChecked(screen, readyRow('ready-b'))).toBe(false);
    expect(isChecked(screen, readyRow('ready-c'))).toBe(true);
    expect(model.markRead).toHaveBeenCalledWith(model.sessionPresentation.markAllReadTargets);
    await screen.update(<InboxContent model={model} view="needs_you" />);
    const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
    expect(screen.findByType(SelectionActionBar).props.visible).toBe(true);
});

it('offers only the verbs that apply to the selection, as plain words', async () => {
    const { InboxContent } = await import('./InboxContent');
    const model = createModel({ needsYou: false, readySessionIds: ['ready-a'] });
    const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
    await startSelection(screen, readyRow('ready-a'));
    const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
    expect(screen.findByType(SelectionActionBar).props.actions.map((action: { id: string; label: string }) => [action.id, action.label]))
        .toEqual([['later', 'sessionsList.reminders.later'], ['read', 'inbox.bulk.read']]);
});

it('keeps Mark read visible with a disabled reason when selected Updates are already read', async () => {
    const { InboxContent } = await import('./InboxContent');
    const initial = createModel({ needsYou: false, readySessionIds: ['ready-a'] });
    const model = { ...initial, items: initial.items.map(item => ({ ...item, read: true })), targetBySessionAddress: new Map(),
        sessionPresentation: { ...initial.sessionPresentation, readySessions: [], markAllReadTargets: [] } };
    const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
    await startSelection(screen, `inbox.item.${model.items[0]!.key}`);
    const action = screen.findHostByTestId('inbox.selection.read');
    expect(action).not.toBeNull();
    expect(action!.props).toMatchObject({ disabled: true, accessibilityLabel: 'inbox.bulk.readUnavailable' });
    expect(screen.findHostByTestId('inbox.selection.reason')).not.toBeNull();
    expect(model.markRead).not.toHaveBeenCalled();
});

it('marks every unread update read, notices too, and keeps no room for recovery choices a notice lacks', async () => {
    const { InboxContent } = await import('./InboxContent');
    const artifact = createAccountNoticeArtifactFixture();
    const entry = { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
    const row = (key: string, read: boolean): InboxItem => ({ key, producer: 'notice', type: 'update', view: 'updates',
        title: 'New sign-in', context: null, createdAt: NOW, read,
        focus: { kind: 'notice', id: artifact.id, serverId: 'server-a' }, pageRoute: '/inbox',
        source: { kind: 'account_notice', id: artifact.id, serverId: 'server-a' } });
    const opened: string[] = [];
    const model = createModel({ needsYou: false, readySessionIds: ['ready-a'], extraItems: [row('notice:new', false), row('notice:seen', true)] });
    const shared = { ...model, accountNotices: [entry], markItemOpened: async (item: InboxItem) => { opened.push(item.key); },
        noticeInvestigation: { readRecoveryChoices: () => [] } as unknown as InboxModel['noticeInvestigation'] };
    const screen = await renderScreen(<InboxContent model={shared} view="updates" />, { wrapper: PagePresentation });
    expect(screen.findHostByTestId('inbox.item.notice:new')).toBeTruthy();
    expect(screen.findHostByTestId('inbox.item.notice:new:below')).toBeFalsy();
    await screen.pressByTestIdAsync('inbox.ready.mark_all_read');
    expect(model.markRead).toHaveBeenCalledWith(model.sessionPresentation.markAllReadTargets);
    expect(opened).toEqual(['notice:new']);

    // In-flight Sessions must leave the other Updates actionable.
    const pending = await renderScreen(<InboxContent model={{ ...shared, markAllPending: true }} view="updates" />, { wrapper: PagePresentation });
    await pending.pressByTestIdAsync('inbox.ready.mark_all_read');
    expect(opened).toEqual(['notice:new', 'notice:new']);

    // Notices alone still offer it.
    const only = { ...shared, sessionPresentation: { ...model.sessionPresentation, readySessions: [], markAllReadTargets: [] } };
    const notices = await renderScreen(<InboxContent model={only} view="updates" />, { wrapper: PagePresentation });
    await notices.pressByTestIdAsync('inbox.ready.mark_all_read');
    expect(opened).toEqual(['notice:new', 'notice:new', 'notice:new']);

    // Every finished Session is at a Home that does not answer: the notice is marked and the reason said.
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    try {
        const blocked = await renderScreen(<InboxContent model={{ ...shared, markAllReadUnavailableReason: 'Home offline' }} view="updates" />, { wrapper: PagePresentation });
        await blocked.pressByTestIdAsync('inbox.ready.mark_all_read');
        expect(opened).toHaveLength(4);
        expect(alert).toHaveBeenCalledWith('inbox.markAllRead', 'Home offline');
    } finally { alert.mockRestore(); }
});

it('dismisses the selected notices at once and leaves approval requests selected and unanswered', async () => {
    const { InboxContent } = await import('./InboxContent');
    const { Modal } = await import('@/modal');
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    const artifact = createAccountNoticeArtifactFixture();
    const entry = { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
    const notice: InboxItem = { key: 'notice:selected', producer: 'notice', type: 'blocked', view: 'needs_you',
        title: 'Service needs attention', context: null, createdAt: NOW, read: false,
        focus: { kind: 'notice', id: entry.artifact.id, serverId: 'server-a' }, pageRoute: '/inbox',
        source: { kind: 'account_notice', id: entry.artifact.id, serverId: 'server-a' } };
    const model = createModel({ extraItems: [notice] });
    const dismiss = vi.fn(async () => {});
    const screen = await renderScreen(<InboxContent model={{ ...model, accountNotices: [entry], dismissAccountNotice: dismiss }} />, { wrapper: PagePresentation });
    await startSelection(screen, 'inbox.item.notice:selected');
    await screen.pressByTestIdAsync('inbox.approval.approval-1');
    expect(isChecked(screen, 'inbox.approval.approval-1')).toBe(true);
    await screen.pressByTestIdAsync('inbox.selection.dismiss');
    expect(confirm).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(entry);
    expect(isChecked(screen, 'inbox.approval.approval-1')).toBe(true);
    confirm.mockRestore();
});

it('shares pointer and keyboard selection across a narrowed inventory and across views', async () => {
    const { InboxContent } = await import('./InboxContent');
    const model = createModel({ needsYou: false, readySessionIds: ['ready-a', 'ready-b'] });
    const screen = await renderScreen(<InboxContent model={model} view="updates" />, { wrapper: PagePresentation });
    const key = async (row: string, value: string, modifiers = {}) => {
        await act(async () => screen.findHostByTestId(readyRow(row))!.props.onKeyDown({
            key: value, preventDefault() {}, stopPropagation() {}, ...modifiers,
        }));
    };
    await key('ready-a', 'x');
    await key('ready-a', 'ArrowDown', { shiftKey: true });
    expect(isChecked(screen, readyRow('ready-b'))).toBe(true);
    await screen.update(<InboxContent model={{ ...model, items: model.items.filter(item => item.focus.id === 'ready-b') }} view="updates" />);
    await key('ready-b', 'Escape');
    expect(isChecked(screen, readyRow('ready-b'))).toBeUndefined();
    await key('ready-b', 'a', { ctrlKey: true });
    expect(isChecked(screen, readyRow('ready-b'))).toBe(true);
    await screen.update(<InboxContent model={model} view="needs_you" />);
    const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
    expect(screen.findByType(SelectionActionBar).props.visible).toBe(true);
});

it('keeps an explicit mixed choice across Inbox views', async () => {
    const { useInboxSelection } = await import('./InboxSelection');
    const items = createModel({ needsYou: false, readySessionIds: ['ready-a', 'ready-b'] }).items;
    let selection: ReturnType<typeof useInboxSelection> | null = null;
    function Probe({ visible }: { visible: readonly InboxItem[] }) {
        selection = useInboxSelection(items, visible);
        return null;
    }
    const screen = await renderScreen(<Probe visible={items} />);
    const store = selection!;
    await act(async () => { store.selectAllVisible(); });
    await screen.update(<Probe visible={items.slice(1)} />);
    expect(store.getSnapshot().selectedKeys).toEqual(new Set(items.map(item => item.key)));
    await act(async () => { store.setSelectedKeys([items[0]!.key]); });
    await screen.update(<Probe visible={items.slice(1)} />);
    await act(async () => { store.toggle(items[1]!.key); });
    expect(store.getSnapshot().selectedKeys).toEqual(new Set(items.map(item => item.key)));
});


it('keeps refused notices selected, removes successes, and presents the typed refusal', async () => {
    const { InboxContent } = await import('./InboxContent');
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const notices = ['success', 'refused'].map(id => {
        const artifact = createAccountNoticeArtifactFixture({ id });
        return { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
    });
    const items: InboxItem[] = notices.map(({ artifact }) => ({
        key: `notice:${artifact.id}`, producer: 'notice', type: 'blocked', view: 'needs_you',
        title: artifact.title ?? artifact.id, context: null, createdAt: NOW, read: false,
        focus: { kind: 'notice', id: artifact.id, serverId: 'server-a' }, pageRoute: '/inbox',
        source: { kind: 'account_notice', id: artifact.id, serverId: 'server-a' },
    }));
    const refusal = { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
    const dismiss = vi.fn<NonNullable<InboxModel['dismissAccountNotice']>>(async entry => { if (entry.artifact.id === 'refused') throw refusal; });
    const screen = await renderScreen(<InboxContent model={{ ...createModel({ extraItems: items }), accountNotices: notices,
        dismissAccountNotice: dismiss }} />, { wrapper: PagePresentation });
    await startSelection(screen, 'inbox.item.notice:success');
    await screen.pressByTestIdAsync('inbox.item.notice:refused');
    await screen.pressByTestIdAsync('inbox.selection.dismiss');
    expect(isChecked(screen, 'inbox.item.notice:success')).toBe(false);
    expect(isChecked(screen, 'inbox.item.notice:refused')).toBe(true);
    const detailButton = alert.mock.calls[0]?.[2]?.find(button => button.text === 'approvals.technicalDetails');
    expect(detailButton).toBeDefined();
    detailButton!.onPress?.();
    expect(alert.mock.calls.at(-1)?.[1]).toContain('permission_denied');
    alert.mockRestore();
});
