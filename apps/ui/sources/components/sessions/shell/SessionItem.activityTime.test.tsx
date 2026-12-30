// Registers the shell mocks, so it loads before every import that reads the text or theme owner.
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { projectSessionDisplayV1 } from '@happier-dev/protocol/sessions';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { Typography } from '@/constants/Typography';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    TREE_DROP_OVERLAY_KIND_NONE,
    type TreeDropOverlaySharedValues,
} from '@/components/ui/treeDragDrop/ui/treeDropOverlayTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionStatus } from '@/utils/sessions/sessionUtils';
import { buildSessionListRowViewModel } from './sessionListRowViewModels';
import { SessionRowActivityTime } from './row/SessionRowActivityTime';
import { SESSION_LIST_ROW_IDENTITY_METRICS } from './resolveSessionListDensityViewState';
import {
    createModelBackedSessionItemTestComponent,
    createSessionItemRowViewModel,
} from './sessionItemRowViewModelTestFixture';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let hasUnreadMessagesValue = false;
let platformOs: 'ios' | 'android' | 'web' = 'web';
let windowDimensions = { width: 1024, height: 768, scale: 1, fontScale: 1 };
let sessionListIdentityDisplay: 'avatar' | 'agentLogo' | 'none' = 'avatar';
let sessionListActiveColorMode: 'activityAndAttention' | 'attentionOnly' | 'allActive' = 'activityAndAttention';

vi.mock('react-native-reanimated', async () => (
    await import('@/dev/testkit/mocks/reanimated')
).createReanimatedModuleMock());

vi.mock('react-native-gesture-handler', () => ({
    GestureDetector: (props: any) => React.createElement('GestureDetector', props, props.children),
    Swipeable: 'Swipeable',
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));


installSessionShellCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: vi.fn(),
                prompt: vi.fn(),
            },
        }).module;
    },
    storage: async (importOriginal) => importOriginal(),
});

vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');

// Install SDK boundaries before loading provider/store consumers. The broad
// testkit barrel can otherwise resolve the shell's default web mock first.
// Configure the shared SDK object itself: imports elsewhere may already hold
// its default web boundary before this suite installs shell options.
const nativeBoundary = await import('react-native');
Object.defineProperty(nativeBoundary.Platform, 'OS', { configurable: true, get: () => platformOs });
vi.spyOn(nativeBoundary, 'useWindowDimensions').mockImplementation(() => windowDimensions);
vi.spyOn(nativeBoundary.Dimensions, 'get').mockImplementation(() => windowDimensions);
const { lightTheme } = await import('@/theme');
const { renderScreen: renderCanonicalScreen } = await import('@/dev/testkit/render/renderScreen');
const storageModule = await import('@/sync/domains/state/storage');
const { Avatar } = await import('@/components/ui/avatar/Avatar');
const { AgentIcon } = await import('@/agents/registry/AgentIcon');
const { SessionAgentCatalogIdentityIcon } = await import('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon');
const { StatusDot } = await import('@/components/ui/status/StatusDot');
const { SessionItem: ArchiveProgressSessionItem } = await import('./SessionItem');
const { t } = await import('@/text');
// The age leaf renders the real formatter through this suite's text boundary.
const minutesLabel = (count: number) => t('time.compactAge.minutes', { count });
const hoursLabel = (count: number) => t('time.compactAge.hours', { count });
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
function renderScreen(...args: Parameters<typeof renderCanonicalScreen>) {
    return renderCanonicalScreen(<InjectedAuthProvider credentials={null}>{args[0]}</InjectedAuthProvider>, args[1]);
}
const useProfileSpy = vi.spyOn(storageModule, 'useProfile');
const useSessionSpy = vi.spyOn(storageModule, 'useSession');
const useSessionListRenderableWithServerScopeSpy = vi.spyOn(storageModule, 'useSessionListRenderableWithServerScope');
let previousStorageState: ReturnType<typeof storageModule.storage.getState>;









type MockSessionStatus = SessionStatus;
let projectStatus: typeof import('@/utils/sessions/sessionUtils').getSessionStatus;

/** Display fields a test chooses; awareness and its work-status bucket/tone come from the real owner. */
type StatusFixtureDisplay = Omit<SessionStatus, 'awareness' | 'bucket' | 'tone'>;

function createStatusFixture(display: StatusFixtureDisplay): SessionStatus {
    const nowMs = Date.now();
    const session = createSessionFixture({
        id: 'status-fixture',
        encryptionMode: 'plain',
        active: display.isConnected,
        activeAt: nowMs,
        presence: display.isConnected ? 'online' : 0,
        thinking: display.state === 'thinking',
        thinkingAt: nowMs,
        agentState: display.state === 'permission_required' ? {
            controlledByUser: null,
            requests: { permission: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: nowMs } },
        } : null,
    });
    const projected = projectStatus(session, nowMs);
    return { ...display, bucket: projected.bucket, tone: projected.tone, awareness: projected.awareness };
}


const defaultSessionStatus: StatusFixtureDisplay = {
    state: 'thinking',
    isConnected: true,
    statusText: 'Working on it',
    shouldShowStatus: true,
    statusColor: '#07f',
    statusDotColor: '#0f0',
    isPulsing: false,
};

let mockSessionStatus: MockSessionStatus;

/** Status words are spoken in the row's accessible name; Lines 2 and 3 draw the now line instead (lab ideas-1118-shell scene 7). */
function spokenText(screen: Awaited<ReturnType<typeof renderScreen>>): string {
    return screen.findAll((node) => typeof node.props?.accessibilityLabel === 'string')
        .map((node) => node.props.accessibilityLabel as string).join(' | ');
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return style.reduce<Record<string, unknown>>((acc, entry) => ({
            ...acc,
            ...flattenStyle(entry),
        }), {});
    }
    if (!style || typeof style !== 'object') {
        return {};
    }
    return style as Record<string, unknown>;
}

function createSession(
    id: string,
    metadata: ReturnType<typeof createSessionFixture>['metadata'] = { name: 'Session', path: '/workspace/repo', host: 'host' },
) {
    return createSessionFixture({
        id,
        active: true,
        activeAt: Date.now(),
        encryptionMode: 'plain',
        createdAt: 1,
        updatedAt: 1,
        metadata: metadata ? { ...metadata, name: metadata.name ?? 'Session' } : null,
        presence: 'online',
    });
}


function findSessionTitleText(screen: Awaited<ReturnType<typeof renderScreen>>, title: string) {
    return screen.findAllByType('Text').find((node) => node.props.children === title);
}

function createTreeDropOverlaySharedValues(): TreeDropOverlaySharedValues {
    return {
        overlayVisible: { value: 0 },
        overlayKind: { value: TREE_DROP_OVERLAY_KIND_NONE },
        overlayTop: { value: 0 },
        overlayHeight: { value: 0 },
        overlayLeft: { value: 0 },
        overlayRight: { value: 0 },
        overlayDepth: { value: 0 },
    };
}

async function importSessionItem() {
    const { SessionItem } = await import('./SessionItem');
    return createModelBackedSessionItemTestComponent(SessionItem, {
        resolveRowViewModelOverrides: (props) => ({
            sessionStatus: props.session.latestTurnStatus != null || ('hasPendingPermissionRequests' in props.session && props.session.hasPendingPermissionRequests === true)
                ? projectStatus(props.session, Date.now())
                : mockSessionStatus,
            hasUnreadMessages: hasUnreadMessagesValue,
            activityAt: Date.now() - 60_000,
            identityDisplay: sessionListIdentityDisplay,
            activeColorMode: sessionListActiveColorMode,
        }),
    });
}

function findRowGeometryStyle(screen: Awaited<ReturnType<typeof renderScreen>>, sessionId: string) {
    let node = screen.findByTestId(`session-list-item-${sessionId}`)?.parent;
    while (node) {
        const style = flattenStyle(node.props.style);
        if (typeof style.height === 'number') return style;
        node = node.parent;
    }
    throw new Error(`expected row geometry for ${sessionId}`);
}

describe('SessionItem activity time', () => {
    beforeEach(async () => {
        previousStorageState = storageModule.storage.getState();
        projectStatus = (await import('@/utils/sessions/sessionUtils')).getSessionStatus;
        hasUnreadMessagesValue = false;
        sessionListIdentityDisplay = 'avatar';
        sessionListActiveColorMode = 'activityAndAttention';
        platformOs = 'web';
        windowDimensions = { width: 1024, height: 768, scale: 1, fontScale: 1 };
        mockSessionStatus = createStatusFixture({
            ...defaultSessionStatus,
        });
        useProfileSpy.mockClear();
        useSessionSpy.mockClear();
        useSessionListRenderableWithServerScopeSpy.mockClear();
    });

    afterEach(async () => {
        await standardCleanup();
        storageModule.storage.setState(previousStorageState, true);
    });

    it.each([
        ['the runner', { metadata: { path: '/repo', host: 'host', machineId: 'lost-machine', lifecycleState: 'stopped', lifecycleStateReason: 'machine_access_withdrawn' } }],
        ['the Home', { metadata: { path: '/repo', host: 'host', machineId: 'lost-machine' }, lifecycleStateReason: 'machine_access_withdrawn' }],
    ] as const)('shows the access-withdrawal cause %s recorded on an ended Session row', async (_recorder, recorded) => {
        storageModule.storage.getState().applyMachines([], true, { sourceServerId: 'server_a' });
        storageModule.storage.getState().markMachineListSettled('server_a');
        const session = createSessionFixture({ id: 'withdrawn-row', active: false, ...recorded });
        const rowViewModel = createSessionItemRowViewModel({ session, serverId: 'server_a' });
        const screen = await renderScreen(<ArchiveProgressSessionItem session={session} rowViewModel={rowViewModel}
            serverId="server_a" pinned={false} selected={false} compact={false} />);
        expect(screen.getTextContent()).toContain(t('session.accessWithdrawn'));
    });

    it('stops saying access was withdrawn once the computer is in the list again', async () => {
        const { act } = await import('react-test-renderer');
        const session = createSessionFixture({ id: 'returned-row', active: false, lifecycleStateReason: 'machine_access_withdrawn',
            metadata: { path: '/repo', host: 'host', machineId: 'returned-machine' } });
        const rowViewModel = createSessionItemRowViewModel({ session, serverId: 'server_a' });
        const applyList = (machines: Parameters<ReturnType<typeof storageModule.storage.getState>['applyMachines']>[0]) => {
            storageModule.storage.getState().applyMachines(machines, true, { sourceServerId: 'server_a' });
            storageModule.storage.getState().markMachineListSettled('server_a');
        };
        await act(async () => { applyList([]); });
        const screen = await renderScreen(<ArchiveProgressSessionItem session={session} rowViewModel={rowViewModel}
            serverId="server_a" pinned={false} selected={false} compact={false} />);
        expect(screen.getTextContent()).toContain(t('session.accessWithdrawn'));
        await act(async () => { applyList([createMachineFixture({ id: 'returned-machine', storageMode: 'plain' })]); });
        expect(screen.getTextContent()).not.toContain(t('session.accessWithdrawn'));
    });

    it('says a paused Bot starts nothing new, and only on a Bot', async () => {
        const pausedBot = createSessionFixture({ id: 'paused-bot-row', active: false, botPausedAt: 1,
            metadata: { path: '/repo', host: 'host', bot: { kind: 'bot' } } as Session['metadata'] });
        const bot = await renderScreen(<ArchiveProgressSessionItem session={pausedBot}
            rowViewModel={createSessionItemRowViewModel({ session: pausedBot, serverId: 'server_a' })}
            serverId="server_a" pinned={false} selected={false} compact={false} />);
        expect(bot.getTextContent()).toContain(t('sessionWork.list.botPaused'));

        const plain = createSessionFixture({ id: 'paused-plain-row', active: false, botPausedAt: 1,
            metadata: { path: '/repo', host: 'host' } });
        const session = await renderScreen(<ArchiveProgressSessionItem session={plain}
            rowViewModel={createSessionItemRowViewModel({ session: plain, serverId: 'server_a' })}
            serverId="server_a" pinned={false} selected={false} compact={false} />);
        expect(session.getTextContent()).not.toContain(t('sessionWork.list.botPaused'));
    });

    it('says a Bot whose computer put it to sleep is asleep, not stopped', async () => {
        const rowText = async (bot: boolean) => {
            const session = createSessionFixture({ id: bot ? 'asleep-bot-row' : 'asleep-plain-row', active: false,
                metadata: { path: '/repo', host: 'host', ...(bot ? { bot: { kind: 'bot' } } : {}) } as Session['metadata'] });
            const screen = await renderScreen(<ArchiveProgressSessionItem session={session}
                rowViewModel={{ ...createSessionItemRowViewModel({ session, serverId: 'server_a' }),
                    guardState: { kind: 'stopped', at: 1, rule: 'idle_sessions' } }}
                serverId="server_a" pinned={false} selected={false} compact={false} />);
            return screen.findByTestId('session-row-guard-stopped') ? screen.getTextContent() : null;
        };
        expect(await rowText(true)).toContain(t('machineGuard.session.asleep'));
        expect(await rowText(false)).toContain(t('machineGuard.session.stopped'));
    });

    it('shows the current question topic on a Lead row', async () => {
        const session = createSession('lead-question');
        const row = {
            ...buildSessionListRenderableFromSession({ ...session, agentState: { requests: {
                ask: { kind: 'user_action', tool: 'AskUserQuestion', createdAt: Date.now(),
                    arguments: { questions: [{ question: 'Who gets rc.2 on TestFlight?' }] } },
            } } }, undefined, []),
            receivedRuleCount: 1,
        };
        const screen = await renderScreen(<ArchiveProgressSessionItem session={row}
            rowViewModel={createSessionItemRowViewModel({ session: row, serverId: 'server_a' })}
            serverId="server_a" pinned={false} selected={false} compact={false} />);
        expect(screen.getTextContent()).toContain(t('sessionWork.list.asksTopic', { topic: 'Who gets rc.2 on TestFlight?' }));
    });

    it('does not present inventory absence as withdrawn access on a live Session row', async () => {
        // Machine inventory membership cannot replace the access owner's typed Session stop reason.
        mockSessionStatus = createStatusFixture({ ...defaultSessionStatus, state: 'waiting', statusText: 'online', shouldShowStatus: false });
        storageModule.storage.setState({ machineListByServerId: { server_a: [] }, machineListStatusByServerId: { server_a: 'idle' } });
        const session = createSessionFixture({ id: 'access-lost-row', active: true,
            metadata: { path: '/repo', host: 'host', machineId: 'machine-withdrawn' } });
        const rowViewModel = createSessionItemRowViewModel({ session, serverId: 'server_a' });
        const screen = await renderScreen(<ArchiveProgressSessionItem session={session} rowViewModel={rowViewModel}
            serverId="server_a" pinned={false} selected={false} compact={false} />);
        expect(screen.getTextContent()).not.toContain(t('session.accessWithdrawn'));
        expect(screen.findByTestId('session-list-item-access-lost-row')?.props.accessibilityLabel).not.toContain(t('session.accessWithdrawn'));
    });

    it('shows shared archive progress on an already mounted row and clears it when the operation settles', async () => {
        const { act } = await import('react-test-renderer');
        const session = createSession('archiving-row');
        const rowViewModel = createSessionItemRowViewModel({ session, serverId: 'server_a',
            overrides: { sessionStatus: projectStatus(session, Date.now()) } });
        const screen = await renderScreen(<ArchiveProgressSessionItem session={session} rowViewModel={rowViewModel}
            serverId="server_a" pinned={false} selected={false}
            compact={false} />);
        const textBefore = screen.getTextContent();
        let operation: ReturnType<typeof storageModule.storage.getState>['sessionArchiveOperations'][string][string] | null = null;
        await act(async () => { operation = storageModule.storage.getState().beginSessionArchive({ sessionId: 'archiving-row', serverId: 'server_a' }); });
        expect(screen.findByTestId('session-list-item-archiving-row')?.props.accessibilityLabel).toContain('status.archiving');
        await act(async () => { storageModule.storage.getState().finishSessionArchive(operation!); });
        expect(screen.getTextContent()).toBe(textBefore);
    });

    it('renders the meaningful activity timestamp instead of the raw session updatedAt', async () => {
        // A calm row: its age takes the status slot (a working row shows its mark there instead).
        mockSessionStatus = createStatusFixture({ ...defaultSessionStatus, state: 'waiting', statusText: 'online', shouldShowStatus: false });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_1')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByTestId('session-list-item-sess_1')).toBeTruthy();
        expect(screen.getTextContent()).toContain(minutesLabel(1));
    });

    it('sets the activity time in the shared right-aligned tabular meta column', async () => {
        // A calm row: its age takes the status slot (a working row shows its mark there instead).
        mockSessionStatus = createStatusFixture({ ...defaultSessionStatus, state: 'waiting', statusText: 'online', shouldShowStatus: false });
        const SessionItem = await importSessionItem();
        const { HAPPIER_META_COLUMN_V1 } = await import('@happier-dev/plugin-ui/presentation');

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_1')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        const time = screen.root.findAll((node) => String(node.type) === 'Text' && node.props.children === minutesLabel(1))[0];
        expect(time).toBeTruthy();
        const style = flattenStyle(time!.props.style);
        expect(style.fontVariant).toEqual(expect.arrayContaining(['tabular-nums']));
        expect(style.textAlign).toBe('right');
        expect(style.minWidth).toBe(HAPPIER_META_COLUMN_V1.minWidthPx);
    });

    it('renders the row view model activity timestamp for date-grouped lists', async () => {
        // A calm row: its age takes the status slot (a working row shows its mark there instead).
        mockSessionStatus = createStatusFixture({ ...defaultSessionStatus, state: 'waiting', statusText: 'online', shouldShowStatus: false });
        const updatedAt = 1_700_000_000_000 - 3 * 60 * 60 * 1000;
        const meaningfulActivityAt = 1_700_000_000_000 - 5 * 60 * 60 * 1000;
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{
                    ...createSession('sess_updated_at'),
                    createdAt: 1_700_000_000_000 - 5 * 60 * 60 * 1000,
                    updatedAt,
                    meaningfulActivityAt,
                } as SessionListRenderableSession}
                rowViewModelOverrides={{
                    activityAt: Date.now() - 5 * 60 * 60 * 1000,
                }}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.getTextContent()).toContain(hoursLabel(5));
        expect(screen.getTextContent()).not.toContain(minutesLabel(1));
    });

    it('keeps unread state out of the avatar because row attention owns the indicator', async () => {
        hasUnreadMessagesValue = true;

        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_unread')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByType(Avatar)?.props).toMatchObject({
            hasUnreadMessages: false,
        });
        expect(screen.findByType(Avatar)?.props.unreadBadgeTestID).toBeUndefined();
    });

    // Owner 2026-12-10: an unread row says so by its semibold title alone; dots are only for needs-you and attention.
    it('marks an unread minimal row without a news dot or an avatar badge', async () => {
        hasUnreadMessagesValue = true;
        mockSessionStatus = createStatusFixture({
            ...defaultSessionStatus,
            state: 'waiting',
            statusText: 'online',
            shouldShowStatus: false,
            isPulsing: false,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{ ...createSession('sess_unread_minimal'), seq: 2, viewer: createSessionViewerFixture({
                    readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
                    attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' },
                }) }}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        const title = findSessionTitleText(screen, 'Session');
        expect(title).toBeDefined();
        expect(flattenStyle(title?.props.style)).toMatchObject(Typography.default('semiBold'));
        expect(spokenText(screen)).toContain(t('status.unread'));
        expect(screen.findByTestId('session-list-attention-indicator-sess_unread_minimal-trailing-unread')).toBeNull();
        expect(screen.findByType(Avatar)?.props.hasUnreadMessages).toBe(false);
    });

    it('emphasizes completed unread turns in their row title', async () => {
        hasUnreadMessagesValue = true;
        mockSessionStatus = createStatusFixture({
            ...defaultSessionStatus,
            state: 'waiting',
            statusText: 'online',
            shouldShowStatus: false,
            isPulsing: false,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{
                    ...createSession('sess_ready_for_review'),
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 1_000,
                    meaningfulActivityAt: 1_000,
                    latestReadyEventSeq: 10,
                    lastViewedSessionSeq: 9,
                    seq: 10,
                    viewer: createSessionViewerFixture({
                        readState: { state: 'tracking', lastViewedSessionSeq: 9, unreadSince: null },
                        attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' },
                    }),
                } as SessionListRenderableSession}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        const title = findSessionTitleText(screen, 'Session');
        expect(title).toBeDefined();
        expect(flattenStyle(title?.props.style)).toMatchObject(Typography.default('semiBold'));
        expect(spokenText(screen)).toContain(t('status.unread'));
        expect(screen.findByTestId('session-list-attention-indicator-sess_ready_for_review-trailing-finished_unseen')).toBeNull();
    });

    it('shows failed status text before stale working text when the primary turn failed', async () => {
        hasUnreadMessagesValue = true;
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{
                    ...createSession('sess_failed_primary_turn'),
                    thinking: true,
                    thinkingAt: 1_000,
                    latestTurnStatus: 'failed',
                    latestTurnStatusObservedAt: 1_100,
                    seq: 11,
                    viewer: createSessionViewerFixture({
                        latestFailureSeq: 11,
                        readState: { state: 'tracking', lastViewedSessionSeq: 10, unreadSince: null },
                        attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' },
                    }),
                } as SessionListRenderableSession}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.getTextContent()).not.toContain('Working on it');
        expect(screen.findByTestId('session-list-attention-indicator-sess_failed_primary_turn-trailing-failed')).toBeTruthy();
        expect(screen.findByTestId('session-list-attention-indicator-sess_failed_primary_turn-trailing-working')).toBeNull();
    });

    it.each([
        ['web', 'working', true, true, 'status.workingExternally', 'working'],
        ['ios', 'working', true, false, 'status.workingExternally', 'working'],
        ['web', 'waiting', true, true, 'status.needsInputExternally', 'waiting'],
        ['web', 'retrying', true, true, 'status.retryingExternally', 'retrying'],
        ['web', 'idle', true, true, 'status.ready', null],
        ['web', 'recentlyActive', true, true, 'status.recentlyActive', null],
        ['web', 'unknown', true, false, null, null],
        ['web', 'working', false, false, null, null],
    ] as const)('renders %s linked Session status (%s, current %s, words %s)', async (platform, status, current, statusWords, labelKey, markState) => {
        platformOs = platform;
        const nowMs = Date.now();
        const id = 'sess_external_status';
        const serverId = 'server_a';
        const qualifiedLinkIdentity = {
            v: 1,
            agent: { pluginId: 'happier.codex', localId: 'codex' },
            source: { kind: 'codex.home', contractVersion: 1 },
        } as const;
        const metadata = {
            name: 'External Session',
            path: '/workspace/repo',
            host: 'MacBook Pro',
            flavor: 'codex',
            machineId: 'machine-a',
            externalSessionV1: {
                v: 1,
                agentId: 'codex',
                machineId: 'machine-a',
                remoteSessionId: 'native-session-1',
                source: { kind: qualifiedLinkIdentity.source.kind, home: 'user' },
                qualifiedIdentity: qualifiedLinkIdentity,
            },
            externalAgentObservationV1: {
                v: 1,
                qualifiedLinkIdentity,
                linkGeneration: 'link-generation-1',
                status,
                ...(status === 'unknown' ? {} : { observedAtMs: nowMs - 1_000, expiresAtMs: nowMs + (current ? 1_000 : -1) }),
            },
        };
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error(`Invalid owner metadata fixture: ${owner.unsupportedFields.join(', ')}`);
        const display = projectSessionDisplayV1({
            sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
            ownerMetadata: owner.ownerMetadata,
        });
        const session = buildSessionListRenderableFromSession({
            ...createSessionFixture({ id, active: false, activeAt: nowMs - 60_000, presence: 0,
                metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null, metadataVersion: 1 }),
            metadataUndecided: true,
        }, undefined, undefined, undefined, display);
        const rowViewModel = buildSessionListRowViewModel({
            item: { type: 'session', sessionId: id, serverId },
            rowRenderableByKey: new Map([[sessionAddressKey({ serverId, sessionId: id }), session]]),
            relativeNowMs: nowMs,
            runtimeNowMs: nowMs,
            unscopedSelectionIsUnique: true,
            identityDisplay: 'avatar',
            pinnedSessionKeys: new Set(),
            sessionTags: {},
            selectedSessionId: null,
            showServerBadge: false,
            showPinnedServerBadge: false,
        });
        const screen = await renderScreen(
            <ArchiveProgressSessionItem
                session={session}
                rowViewModel={rowViewModel}
                serverId={serverId}
                pinned={false}
                selected={false}
                compact={false}
                statusWords={statusWords}
            />,
        );

        expect(rowViewModel.externalSessionRuntime?.externalAgent.state).toBe(current ? status : 'unknown');
        expect(rowViewModel.sessionStatus?.isConnected).toBe(false);
        expect(screen.findByType(Avatar)?.props.monochrome).toBe(true);
        expect(screen.findByTestId(`session-row-request-peek-${id}`)).toBeNull();
        const translate = t;
        if (labelKey) {
            const label = translate(labelKey);
            expect(spokenText(screen)).toContain(label);
            const word = screen.findByTestId(`session-list-status-word-${id}`);
            if (statusWords) expect(word?.props.children).toBe(label);
            else expect(word).toBeNull();
        } else {
            expect(spokenText(screen)).toContain(rowViewModel.sessionStatus!.statusText);
            expect(spokenText(screen)).not.toContain(translate('status.externalStatusUnknown'));
            expect(spokenText(screen)).not.toContain(translate('status.workingExternally'));
        }
        if (markState) expect(screen.findByTestId(`session-list-attention-indicator-${id}-trailing-${markState}`)).toBeTruthy();
        else expect(screen.findByTestId(`session-row-attention-indicator-${id}-trailing`)).toBeNull();
    });

    it('keeps retained working placement from replacing a quiet canonical status', async () => {
        const session = createSession('sess_retained_quiet');
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={createSessionItemRowViewModel({
                    session,
                    overrides: {
                        sessionStatus: projectStatus(session, Date.now()),
                        secondaryLineMode: 'status',
                        workingPlacementRetained: true,
                    },
                })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByTestId(
            'session-list-attention-indicator-sess_retained_quiet-trailing-working',
        )).toBeNull();
        expect(screen.getTextContent()).not.toContain('status.workingRetained');
    });

    it('keeps canonical failed status authoritative over external-session presentation', async () => {
        const now = Date.now();
        const session = {
            ...createSession('sess_external_failed'),
            latestTurnStatus: 'failed' as const,
            latestTurnStatusObservedAt: now,
            viewer: createSessionViewerFixture({
                latestFailureSeq: 1,
                readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
                attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' },
            }),
        };
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModelOverrides={{
                    externalSessionRuntime: {
                        controlConnectivity: 'online',
                        detachedActivity: 'active',
                        externalAgent: {
                            state: 'working',
                            labelKey: 'status.workingExternally',
                            tone: 'live',
                            indicator: 'working',
                            nextExpiryAtMs: null,
                        },
                    } as any,
                }}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByTestId(
            'session-list-attention-indicator-sess_external_failed-trailing-failed',
        )).toBeTruthy();
        expect(screen.findByTestId(
            'session-list-attention-indicator-sess_external_failed-trailing-working',
        )).toBeNull();
    });

    it('renders inactive sessions with a monochrome avatar even when the daemon still reports connected', async () => {
        mockSessionStatus = createStatusFixture({
            ...defaultSessionStatus,
            isConnected: true,
        });

        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSessionFixture({
                    id: 'sess_inactive_connected',
                    active: false,
                    activeAt: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    metadata: null,
                    presence: 'online',
                })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByType(Avatar)?.props.monochrome).toBe(true);
    });

    it('uses a tighter fixed row height and readable title metrics in very compact web rows', async () => {
        platformOs = 'web';
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_compact_title')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        const rowStyle = findRowGeometryStyle(screen, 'sess_compact_title');
        // The sidebar's own compact row: a 30 px pitch (owner, 2026-12-10), its title on the navigation rows' body step.
        expect(rowStyle.height).toBe(30);

        const title = screen.findAllByType('Text').find((node) => node.props.children === 'Session');
        const titleStyle = flattenStyle(title?.props.style);
        expect(titleStyle.fontSize).toBe(13);
        expect(titleStyle.lineHeight).toBe(18);
    });

    it('renders the shared compact identity slot in very compact web rows', async () => {
        platformOs = 'web';
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_compact_avatar_web')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        expect(screen.findByType(Avatar)?.props).toMatchObject({
            id: 'sess_compact_avatar_web',
            size: SESSION_LIST_ROW_IDENTITY_METRICS.minimal.slotSize,
        });
    });

    // Lab first-open-1118 (12 December): a row that needs the person shows its dot and its age, in the shelf too.
    it.each([1024, 390] as const)('shows the amber needs-you mark and the age on a pinned unread Lines 2 row with a count, in the shelf too, at %i px', async (width) => {
        // Acceptance SESSION-ROWS-ACCEPT-1119 r2: at 390 a pinned, unread Needs-you row with 12/12 lost its mark.
        windowDimensions = { width, height: 844, scale: 1, fontScale: 1 };
        hasUnreadMessagesValue = true;
        const now = Date.now();
        const sessionId = `sess_pinned_unread_${width}`;
        const session = createSessionFixture({
            ...createSession(sessionId, { name: 'QA-1113A Team Claude', path: '/workspace/example', host: 'tester.local' }),
            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: now,
        });
        const status = projectStatus(session, now);
        mockSessionStatus = { ...status, awareness: { ...status.awareness, progress: { done: 12, total: 12, dim: true, complete: true } } };
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(
            <SessionItem session={session} serverId="server_a" pinned selected={false} compact compactMinimal={false} />,
        );
        expect(screen.findByTestId(`session-row-attention-indicator-dot-${sessionId}-trailing`)).toBeTruthy();
        expect(screen.findByTestId(`session-row-progress-chip:${sessionId}`)).toBeTruthy();
        expect(screen.findAllByType(SessionRowActivityTime)).toHaveLength(1);
        await screen.unmount();

        const shelf = await renderScreen(
            <SessionItem session={session} serverId="server_a" pinned selected={false} compact compactMinimal={false} inAttentionShelf />,
        );
        expect(shelf.findByTestId(`session-row-attention-indicator-dot-${sessionId}-trailing`)).toBeTruthy();
        expect(shelf.findAllByType(SessionRowActivityTime)).toHaveLength(1);
        expect(shelf.findByTestId(`session-row-progress-chip:${sessionId}`)).toBeTruthy();
    });

    it('preserves session identity and an accessible touch area in compact native phone rows', async () => {
        platformOs = 'ios';
        windowDimensions = { width: 390, height: 844, scale: 3, fontScale: 1 };
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_compact_avatar_phone')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        expect(screen.findByType(Avatar)?.props.id).toBe('sess_compact_avatar_phone');
        const rowStyle = findRowGeometryStyle(screen, 'sess_compact_avatar_phone');
        // The full-width row is its own hit area: it keeps the readable phone height (DESIGN.md → touch
        // targets are hit areas, not drawn sizes), never the 44 pt finger target.
        const { HAPPIER_COLLECTION_ROW_METRICS } = await import('@happier-dev/plugin-ui/presentation');
        expect(rowStyle.height).toBe(HAPPIER_COLLECTION_ROW_METRICS.height.touchCompact);
        expect(rowStyle.height).toBeLessThan(44);
    });

    it('renders the selected agent logo in the same narrow identity slot', async () => {
        sessionListIdentityDisplay = 'agentLogo';
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_agent_logo_narrow', { flavor: 'claude' } as any)}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        expect(screen.findAllByType(Avatar)).toHaveLength(0);
        expect(screen.findByType(SessionAgentCatalogIdentityIcon)?.props).toMatchObject({
            agentId: 'claude',
            size: SESSION_LIST_ROW_IDENTITY_METRICS.minimal.agentLogoSize,
            serverId: 'server_a',
            testID: 'session-list-agent-logo-sess_agent_logo_narrow',
        });
    });

    it('keeps an external Agent identity and its exact Session scope in agent-logo mode', async () => {
        sessionListIdentityDisplay = 'agentLogo';
        const SessionItem = await importSessionItem();
        const session = {
            ...createSession('sess_external_agent_logo'),
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                agentPresentation: { agentId: 'acme.plugin/ultracode' },
            },
            ownerMetadataView: { machineId: 'machine_external' },
        } as any;

        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_external"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        expect(screen.findAllByType(AgentIcon)).toHaveLength(0);
        expect(screen.findByType(SessionAgentCatalogIdentityIcon)?.props).toMatchObject({
            agentId: 'acme.plugin/ultracode',
            machineId: 'machine_external',
            serverId: 'server_external',
            size: SESSION_LIST_ROW_IDENTITY_METRICS.minimal.agentLogoSize,
            testID: 'session-list-agent-logo-sess_external_agent_logo',
        });
    });

    it('passes the resolved title color to agent logos for active rows without attention', async () => {
        sessionListIdentityDisplay = 'agentLogo';
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_agent_logo_idle', { flavor: 'claude' } as any)}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        const titleStyle = flattenStyle(findSessionTitleText(screen, 'Session')?.props.style);
        expect(titleStyle.color).toBe(lightTheme.colors.text.secondary);
        expect(screen.findByType(SessionAgentCatalogIdentityIcon)?.props.color).toBe(titleStyle.color);
    });

    it('can use the active title color for all active connected session rows', async () => {
        sessionListIdentityDisplay = 'agentLogo';
        sessionListActiveColorMode = 'allActive';
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_agent_logo_all_active', { flavor: 'claude' } as any)}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        const titleStyle = flattenStyle(findSessionTitleText(screen, 'Session')?.props.style);
        expect(titleStyle.color).toBe(lightTheme.colors.text.primary);
        expect(screen.findByType(SessionAgentCatalogIdentityIcon)?.props.color).toBe(titleStyle.color);
    });

    it('can keep working rows secondary when only attention rows use active color', async () => {
        sessionListIdentityDisplay = 'agentLogo';
        sessionListActiveColorMode = 'attentionOnly';
        mockSessionStatus = createStatusFixture({
            state: 'thinking',
            isConnected: true,
            statusText: 'Working on it',
            shouldShowStatus: true,
            statusColor: '#07f',
            statusDotColor: '#0f0',
            isPulsing: true,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_agent_logo_attention_only', { flavor: 'claude' } as any)}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        const titleStyle = flattenStyle(findSessionTitleText(screen, 'Session')?.props.style);
        expect(titleStyle.color).toBe(lightTheme.colors.text.secondary);
        expect(screen.findByType(SessionAgentCatalogIdentityIcon)?.props.color).toBe(titleStyle.color);
    });

    it('hides the session list identity slot across row densities when identity display is none', async () => {
        sessionListIdentityDisplay = 'none';
        const SessionItem = await importSessionItem();

        const detailed = await renderScreen(
            <SessionItem
                session={createSession('sess_identity_none_detailed')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );
        expect(detailed.findAllByType(Avatar)).toHaveLength(0);
        expect(detailed.findAllByType(AgentIcon)).toHaveLength(0);
        expect(detailed.findAllByType(SessionAgentCatalogIdentityIcon)).toHaveLength(0);

        standardCleanup();

        const narrow = await renderScreen(
            <SessionItem
                session={createSession('sess_identity_none_narrow')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );
        expect(narrow.findAllByType(Avatar)).toHaveLength(0);
        expect(narrow.findAllByType(AgentIcon)).toHaveLength(0);
        expect(narrow.findAllByType(SessionAgentCatalogIdentityIcon)).toHaveLength(0);
    });

    it('replaces trailing time with a spinner in very compact mode when the session is working', async () => {
        mockSessionStatus = createStatusFixture({
            state: 'thinking',
            isConnected: true,
            statusText: 'Working on it',
            shouldShowStatus: true,
            statusColor: '#07f',
            statusDotColor: '#0f0',
            isPulsing: true,
        });

        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{ ...createSession('sess_compact_active'), thinking: true, thinkingAt: Date.now() }}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
                rowAttentionAnimationEnabled={false}
            />,
        );

        const spinner = screen.findByTestId('session-row-attention-indicator-spinner-sess_compact_active-trailing');
        expect(spinner).toBeTruthy();
        const spinnerStyle = flattenStyle(spinner?.props.style);
        expect(spinnerStyle.animationName).toBeUndefined();
        expect(screen.findAllByType(StatusDot)).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('Working on it');
        expect(screen.getTextContent()).not.toContain(minutesLabel(1));
    });

    it('renders session status with the configured spinner and text', async () => {
        mockSessionStatus = createStatusFixture({
            state: 'thinking',
            isConnected: true,
            statusText: 'Working on it',
            shouldShowStatus: true,
            statusColor: '#07f',
            statusDotColor: '#0f0',
            isPulsing: true,
        });

        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{ ...createSession('sess_status_plain'), thinking: true, thinkingAt: Date.now() }}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );
        expect(screen.findByTestId('session-list-status-pill-sess_status_plain')).toBeNull();
        const spinner = screen.findByTestId('session-row-attention-indicator-spinner-sess_status_plain-trailing');
        expect(spinner).toBeTruthy();
        expect(screen.findAllByType(StatusDot)).toHaveLength(0);
        expect(spokenText(screen)).toContain('Working on it');
    });

    it('keeps the shared working arc still when row attention animation is disabled', async () => {
        mockSessionStatus = createStatusFixture({
            state: 'thinking',
            isConnected: true,
            statusText: 'Working on it',
            shouldShowStatus: true,
            statusColor: '#07f',
            statusDotColor: '#0f0',
            isPulsing: true,
        });

        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{ ...createSession('sess_status_plain_dot'), thinking: true, thinkingAt: Date.now() }}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
                rowAttentionAnimationEnabled={false}
            />,
        );

        expect(screen.findAllByType(StatusDot)).toHaveLength(0);
        // Imported here, not at the top: an eager import would load the row's platform-dependent
        // modules before each test picks its platform.
        const { ActivitySpinner } = await import('@/components/ui/feedback/ActivitySpinner');
        const spinners = screen.findAllByType(ActivitySpinner);
        expect(spinners).toHaveLength(1);
        expect(spinners[0]?.props).toMatchObject({
            testID: 'session-row-attention-indicator-spinner-sess_status_plain_dot-trailing',
            animationEnabled: false,
        });
    });

    it.each([
        ['thinking', { thinking: true }, true],
        ['permission_required', { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0 }, false],
        ['action_required', { pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1 }, false],
        ['error', { latestTurnStatus: 'failed' as const, viewer: createSessionViewerFixture({
            latestFailureSeq: 1,
            readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
            attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' },
        }) }, false],
    ] as const)('exposes the %s state on the single actionable row in minimal path mode', async (state, sourceFacts, busy) => {
        const now = Date.now();
        const sessionId = `sess_accessible_${state}`;
        const session = createSessionFixture({
            ...createSession(sessionId, {
                name: `Accessible ${state}`,
                path: '/workspace/example',
                host: 'tester.local',
            }),
            ...sourceFacts,
            thinkingAt: state === 'thinking' ? now : 0,
            pendingRequestObservedAt: state === 'permission_required' || state === 'action_required' ? now : null,
            latestTurnStatusObservedAt: state === 'error' ? now : undefined,
        });
        mockSessionStatus = projectStatus(session, now);
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(
            <SessionItem
                session={session}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact
                compactMinimal
                rowAttentionAnimationEnabled={false}
            />,
        );

        const row = screen.findByTestId(`session-list-item-${sessionId}`);
        expect(row?.props.accessibilityRole).toBe('button');
        expect(row?.props.accessibilityLabel).toContain(`Accessible ${state}`);
        const expectedStatusWord = state === 'permission_required' ? 'status.permissionRequired'
            : state === 'action_required' ? 'workStatus.words.question' : mockSessionStatus.statusText;
        expect(row?.props.accessibilityLabel).toContain(expectedStatusWord);
        expect(row?.props.accessibilityState).toMatchObject({ selected: false, busy });
        expect(screen.tree.root.findAll((node) => (
            // A host element's node type is its tag string; components never stringify to it.
            String(node.type) === 'Pressable'
            && node.props?.testID === `session-list-item-${sessionId}`
        ))).toHaveLength(1);
        const indicator = screen.findByTestId(`session-row-attention-indicator-${sessionId}-trailing`)
            ?? screen.findByTestId(`session-row-attention-indicator-${sessionId}-trailing`);
        expect(indicator?.props).toMatchObject({
            accessible: false,
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants',
        });
        await screen.unmount();
    });

    it('does not render a subtitle in very compact mode for quiet online sessions', async () => {
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });

        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_compact_quiet')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={true}
                compactMinimal={true}
            />,
        );

        expect(screen.getTextContent()).not.toContain('online');
        expect(screen.findAllByType(StatusDot)).toHaveLength(0);
        expect(screen.getTextContent()).toContain(minutesLabel(1));
    });

    it('keeps the selected row background when a session is selected', async () => {
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });

        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={createSession('sess_selected')}
                serverId="server_a"
                pinned={false}
                selected={true}
                compact={false}
            />,
        );

        expect(screen.findByTestId('session-list-item-sess_selected')?.props.accessibilityState).toMatchObject({
            selected: true,
        });
    });

    it('uses the row view model and currentUserId prop without subscribing to profile or full session state', async () => {
        const SessionItem = await importSessionItem();

        await renderScreen(
            <SessionItem
                session={createSession('sess_row_state')}
                currentUserId="u1"
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(useSessionListRenderableWithServerScopeSpy).not.toHaveBeenCalled();
        expect(useSessionSpy).not.toHaveBeenCalled();
        expect(useProfileSpy).not.toHaveBeenCalled();
    });

    it('renders from a row view model without subscribing to row renderables', async () => {
        const SessionItem = await importSessionItem();
        const rowSession = createSession('sess_model_backed');

        const screen = await renderScreen(
            <SessionItem
                session={createSession('stale_prop_session')}
                rowViewModel={{
                    appearanceColor: null,
                    groupKey: 'group:model',
                    rowContext: null,
                    guardState: null,
                    sessionKey: 'server_a:sess_model_backed',
                    session: rowSession,
                    sessionStatus: {
                        awareness: projectStatus(rowSession, Date.now()).awareness,
                        state: 'waiting',
                        bucket: 'idle',
                        tone: 'neutral',
                        isConnected: true,
                        statusText: 'online',
                        shouldShowStatus: false,
                        statusColor: '#34C759',
                        statusDotColor: '#34C759',
                        isPulsing: false,
                    },
                    externalSessionRuntime: null,
                    externalSessionIdentity: null,
                    reminder: null,
                    isIdentityLoading: false,
                    nextRuntimeFreshnessAtMs: null,
                    hasUnreadMessages: true,
                    activityAt: Date.now() - 7 * 60_000,
                    identityDisplay: 'avatar',
                    activeColorMode: 'attentionOnly',
                    hideInactiveSessions: true,
                    subtitleOverride: 'Model subtitle',
                    subtitleEllipsizeMode: 'head',
                    pinned: false,
                    showServerBadge: true,
                    selected: true,
                    tags: [],
                    secondaryLineMode: 'path',
                    workingPlacementRetained: false,
                    attentionStanding: false,
                    isAttentionStanding: false,
                    attentionStandingEnabled: false,
                    draft: null,
                }}
                serverId="server_a"
                serverName="Server A"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(useSessionListRenderableWithServerScopeSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('session-list-item-sess_model_backed')?.props.accessibilityState).toMatchObject({
            selected: true,
        });
        expect(screen.findByType(Avatar)?.props.hasUnreadMessages).toBe(false);
        expect(screen.findByType(Avatar)?.props.unreadBadgeTestID).toBeUndefined();
        expect(screen.getTextContent()).toContain(minutesLabel(7));
    });

    it('uses list-row pending approval flags when the scoped store renderable is stale', async () => {
        // A list row carries pending flags and no Agent State ledger; a held ledger would own the answer instead.
        const { agentState: _agentState, ...listSession } = createSession('sess_overlay_permission');
        storageModule.storage.getState().applyServerScopedSessionListRows('server_a', [{
            ...listSession,
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: false,
        }], { source: 'rowOnly', mode: 'append' });
        mockSessionStatus = createStatusFixture({
            state: 'permission_required',
            isConnected: true,
            statusText: 'status.permissionRequired',
            shouldShowStatus: true,
            statusColor: '#f90',
            statusDotColor: '#f90',
            isPulsing: true,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={{
                    ...listSession,
                    hasPendingPermissionRequests: true,
                    hasPendingUserActionRequests: false,
                    pendingRequestObservedAt: Date.now(),
                }}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(spokenText(screen)).toContain('status.permissionRequired');
    });

    it('uses overlaid permission state when the row view model session is stale', async () => {
        const staleSession = {
            ...createSession('sess_row_model_overlay_permission'),
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: false,
        };
        const overlaidSession = {
            ...staleSession,
            hasPendingPermissionRequests: true,
            pendingRequestObservedAt: Date.now(),
        };
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'Online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={overlaidSession}
                rowViewModel={createSessionItemRowViewModel({
                    session: staleSession,
                    overrides: {
                        sessionStatus: mockSessionStatus,
                        secondaryLineMode: 'status',
                        workingPlacementRetained: false,
                        attentionStanding: false,
                    },
                })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(spokenText(screen)).toContain('status.permissionRequired');
    });

    it.each(['failed', 'stale', 'offline', 'locked'] as const)('projects richer %s facts before rendering attention and motion', async (scenario) => {
        const now = Date.now();
        const rowSession = {
            ...createSession('sess_projection'),
            encryptionMode: 'plain' as const,
            activeAt: now,
            thinking: true,
            thinkingAt: now,
            latestTurnStatus: 'in_progress' as const,
            latestTurnStatusObservedAt: now - 1,
        };
        const providedSession = {
            ...rowSession,
            updatedAt: now,
            hasPendingPermissionRequests: true,
            pendingRequestObservedAt: now,
            ...(scenario === 'failed' ? {
                latestTurnStatus: 'failed' as const,
                latestTurnStatusObservedAt: now,
                viewer: createSessionViewerFixture({
                    latestFailureSeq: 1,
                    readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
                    attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' },
                }),
            } : scenario === 'stale' ? { activeAt: 1 }
                : scenario === 'locked' ? {
                    encryptionMode: 'e2ee' as const,
                    encryptedContentAvailability: 'encrypted_access_pending' as const,
                    metadata: null,
                }
                    : { presence: now - 200_000 }),
        };
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem
            session={providedSession}
            rowViewModel={createSessionItemRowViewModel({
                session: rowSession,
                overrides: { sessionStatus: getSessionStatus(rowSession, now), secondaryLineMode: 'status' },
            })}
            serverId="server_a" pinned={false} selected={false}
            compact={false}
        />);
        if (scenario !== 'failed') {
            const expectedStatusWord = scenario === 'stale' ? 'status.permissionRequired'
                : getSessionStatus(providedSession, now).statusText;
            expect(spokenText(screen)).toContain(expectedStatusWord);
        }
        if (scenario === 'failed') {
            expect(screen.findByTestId('session-list-attention-indicator-sess_projection-trailing-failed')).toBeTruthy();
            expect(screen.findByTestId('session-list-attention-indicator-sess_projection-trailing-permission_required')).toBeNull();
        }
        expect(screen.findAllByType(StatusDot).every((dot) => dot.props.animationEnabled === false)).toBe(true);
        const spinner = screen.findByTestId('session-row-attention-indicator-spinner-sess_projection-trailing');
        if (spinner) expect(flattenStyle(spinner.props.style).animationName).toBeUndefined();
    });

    it.each([undefined, 'encrypted_access_pending'] as const)('keeps the safe cached title but hides the private path with content availability %s', async (encryptedContentAvailability) => {
        const session = { ...createSession('sess_private'), encryptionMode: 'e2ee' as const,
            encryptedContentAvailability,
            metadata: { name: 'Private retained title', path: '/private/retained/path' } };
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem session={session}
            rowViewModel={createSessionItemRowViewModel({ session, overrides: {
                sessionStatus: getSessionStatus(session, Date.now()), subtitleOverride: '/private/retained/path', secondaryLineMode: 'path',
            } })}
            serverId="server_a" pinned={false} selected={false} compact={false}
        />);
        // A legitimately retained title names the same Session as its detail header;
        // unreadable content still cannot disclose the private path.
        expect(screen.getTextContent()).toContain('Private retained title');
        expect(screen.getTextContent()).not.toContain('/private/retained/path');
    });

    it.each([
        ['encrypted_access_pending', 'session.access.pending'],
        ['recipient_encryption_setup_required', 'session.access.setup'],
        ['encrypted_content_unavailable', 'session.access.unavailable'],
    ] as const)('explains %s instead of reporting an outcome the viewer cannot read', async (
        encryptedContentAvailability,
        expectedStatusKey,
    ) => {
        const now = Date.now();
        const session = {
            ...createSession('sess_access_state'),
            encryptionMode: 'e2ee' as const,
            encryptedContentAvailability,
            metadata: null,
            latestTurnStatus: 'completed' as const,
            latestTurnStatusObservedAt: now,
            latestReadyEventSeq: 4,
            activeAt: now,
        };
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const SessionItem = await importSessionItem();
        const screen = await renderScreen(<SessionItem session={session}
            rowViewModel={createSessionItemRowViewModel({ session, overrides: {
                sessionStatus: getSessionStatus(session, now), secondaryLineMode: 'path',
            } })}
            serverId="server_a" pinned={false} selected={false}
            compact={false}
        />);
        expect(spokenText(screen)).toContain(expectedStatusKey);
        expect(screen.getTextContent()).not.toContain('status.readyForReview');
    });

    it('uses row-model blocked pending count when the provided session omits it', async () => {
        const rowSession = {
            ...createSession('sess_row_model_overlay_blocked_pending'),
            pendingCount: 1,
            pendingBlockedCount: 1,
        };
        const providedSession = {
            ...createSession('sess_row_model_overlay_blocked_pending'),
            pendingCount: 1,
        };
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'Online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        mockSessionStatus = getSessionStatus(rowSession, Date.now());
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={providedSession}
                rowViewModel={createSessionItemRowViewModel({
                    session: rowSession,
                    overrides: {
                        sessionStatus: mockSessionStatus,
                        secondaryLineMode: 'status',
                        workingPlacementRetained: false,
                        attentionStanding: false,
                    },
                })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(spokenText(screen)).toContain('status.actionRequired');
        expect(screen.findByTestId(
            'session-list-attention-indicator-sess_row_model_overlay_blocked_pending-trailing-action_required',
        )).toBeTruthy();
    });

    it('uses explicit provided-session zero blocked pending count over stale row-model state', async () => {
        const rowSession = {
            ...createSession('sess_row_model_overlay_blocked_pending_zero'),
            pendingCount: 1,
            pendingBlockedCount: 1,
        };
        const providedSession = {
            ...createSession('sess_row_model_overlay_blocked_pending_zero'),
            pendingCount: 0,
            pendingBlockedCount: 0,
        };
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'Online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });
        const SessionItem = await importSessionItem();

        const screen = await renderScreen(
            <SessionItem
                session={providedSession}
                rowViewModel={createSessionItemRowViewModel({
                    session: rowSession,
                    overrides: {
                        sessionStatus: mockSessionStatus,
                        secondaryLineMode: 'status',
                        workingPlacementRetained: false,
                        attentionStanding: false,
                    },
                })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findAllByTestId(
            'session-list-attention-indicator-sess_row_model_overlay_blocked_pending_zero-trailing-action_required',
        )).toHaveLength(0);
    });

    it('does not reconstruct pending requests from a stale list placement reason', async () => {
        const { SessionListSessionItem } = await import('./sessionListSessionItem');
        const { agentState: _agentState, ...listSession } = createSession('sess_action_overlay');
        const staleSession = {
            ...listSession,
            pendingRequestObservedAt: Date.now(),
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: false,
        };
        mockSessionStatus = createStatusFixture({
            state: 'waiting',
            isConnected: true,
            statusText: 'Online',
            shouldShowStatus: false,
            statusColor: '#34C759',
            statusDotColor: '#34C759',
            isPulsing: false,
        });

        const screen = await renderScreen(
            <SessionListSessionItem
                item={{
                    type: 'session',
                    sessionId: 'sess_action_overlay',
                    serverId: 'server_a',
                    groupKey: 'attention-promotion-v1',
                    groupKind: 'attention',
                    attentionPlacementReason: 'action_required',
                    variant: 'default',
                }}
                rowViewModel={createSessionItemRowViewModel({
                    session: staleSession,
                    overrides: {
                        sessionStatus: mockSessionStatus,
                        secondaryLineMode: 'status',
                        workingPlacementRetained: false,
                        attentionStanding: false,
                    },
                })}
                rowHeight={42}
                dragEnabled={false}
                treeRowId="session:sess_action_overlay"
                onDragStart={vi.fn()}
                resolveDropResult={() => ({
                    result: { instruction: { kind: 'idle' }, visual: { kind: 'none' } },
                    geometry: { kind: 'none' },
                })}
                onDropResult={vi.fn()}
                onTogglePinnedSessionKey={null}
                onSetTagsSessionKey={null}
                onNativeContextMenuOpenChangeSessionKey={null}
                isBeingDragged={false}
                isDragActive={false}
                nativeContextMenuOpen={false}
                overlayShared={createTreeDropOverlaySharedValues()}
                onRegisterTreeRowBounds={vi.fn()}
                onUnregisterTreeRowBounds={vi.fn()}
                currentUserId="u1"
                allKnownTags={[]}
                tagsEnabled={false}
                compact={false}
                compactMinimal={false}
                rowAttentionAnimationEnabled={true}
            />,
        );

        expect(screen.getTextContent()).not.toContain('status.actionRequired');
        expect(screen.findByTestId(
            'session-list-attention-indicator-sess_action_overlay-trailing-action_required',
        )).toBeNull();
    });

    it('shows the working indicator instead of only path and time in date-grouped rows', async () => {
        mockSessionStatus = createStatusFixture({
            ...defaultSessionStatus,
        });
        const SessionItem = await importSessionItem();
        const sessionPath = '~/Documents/Development/happier/dev';
        const session = { ...createSession('sess_date_working', { path: sessionPath, host: 'host' }),
            thinking: true, thinkingAt: Date.now() };

        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={createSessionItemRowViewModel({ session, overrides: {
                    sessionStatus: mockSessionStatus, subtitleOverride: sessionPath, secondaryLineMode: 'path',
                } })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByTestId('session-row-attention-indicator-spinner-sess_date_working-trailing')).toBeTruthy();
        expect(spokenText(screen)).toContain('Working on it');
        expect(screen.getTextContent()).not.toContain(sessionPath);
    });

    it.each([false, true])('keeps the request slot mounted and available on hover (in Needs you shelf: %s)', async (inAttentionShelf) => {
        // A hovered row listens on the document for the pointer leaving it.
        vi.stubGlobal('document', new EventTarget());
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const { act } = await import('react-test-renderer');
        const SessionItem = await importSessionItem();
        const nowMs = Date.now();
        const screen = await renderScreen(
            <SessionItem
                session={{
                    ...createSession('sess_needs_permission'),
                    hasPendingPermissionRequests: true,
                    agentState: {
                        controlledByUser: null,
                        requests: { 'approval-1': { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: nowMs } },
                    },
                    viewer: createSessionViewerFixture({
                        attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' },
                    }),
                } as unknown as SessionListRenderableSession}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact
                compactMinimal
                inAttentionShelf={inAttentionShelf}
                onTogglePinned={vi.fn()}
            />,
        );
        const findSlot = () => screen.root.findAll((node) => typeof node.type === 'string'
            && String(node.props.testID ?? '').startsWith('session-row-request-peek-'))[0];
        const slot = findSlot();
        expect(slot).toBeTruthy();
        // The row and the slot share one pointer entry: entering the slot from the pane also hovers the row.
        const row = screen.root.findAll((node) => typeof node.type === 'string' && typeof node.props.onPointerEnter === 'function'
            && node.findAll((child) => child === slot).length > 0)[0];
        expect(screen.findHostByTestId('session-item-pin-action')).toBeNull();
        await act(async () => { row.props.onPointerEnter(); });
        expect(screen.findHostByTestId('session-item-pin-action')).toBeTruthy();
        expect(screen.findHostByTestId('session-item-right-area:rest')!.props['aria-hidden']).toBeUndefined();
        expect(findSlot() === slot, 'entering the row kept the slot instance').toBe(true);
        await act(async () => { row.props.onPointerLeave(); });
        expect(findSlot() === slot, 'leaving the row kept the slot instance').toBe(true);
    });
});
