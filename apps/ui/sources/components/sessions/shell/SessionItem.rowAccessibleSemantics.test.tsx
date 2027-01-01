import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { en } from '@/text/translations/en';
import { retentionFeatures } from '@/dev/testkit/fixtures/retentionFeatures';
import { resolveSessionRowLayout } from '@/components/ui/lists/collection/collectionDisplaySettings';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createSessionItemRowViewModel } from './sessionItemRowViewModelTestFixture';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndex';
import { treeRowId } from './drop-resolution/treeRowId';
import { projectSessionDisplayV1 } from '@happier-dev/protocol/sessions';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const NOW_MS = 1_700_000_000_000;
const routerPush = vi.hoisted(() => vi.fn());
const rowPreferences = vi.hoisted(() => ({ backgroundWorkAttentionMode: 'keepWorking' as 'keepWorking' | 'keepWorkingUnread' | 'showUnread' }));
const platformState = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));

// The shared press owner's motion tokens build their easing curves at import.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});
vi.mock('react-native-gesture-handler', () => ({
    Swipeable: (props: Record<string, unknown>) => React.createElement('Swipeable', props),
    GestureDetector: (props: React.PropsWithChildren) => React.createElement('GestureDetector', props, props.children),
}));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));
vi.mock('@/components/ui/forms/dropdown/ContextMenu', () => ({
    ContextMenu: (props: Record<string, unknown>) => React.createElement('ContextMenu', props),
}));
vi.mock('@/components/ui/avatar/Avatar', () => ({ Avatar: 'Avatar' }));
vi.mock('@/agents/registry/AgentIcon', () => ({ AgentIcon: 'AgentIcon' }));
vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => vi.fn() }));
vi.mock('@/hooks/ui/useHappyAction', () => ({ useHappyAction: (fn: unknown) => [false, fn] }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => undefined) }));

installSessionShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ pathname: '/workflows/runs', router: { push: routerPush } }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const boundary = await createReactNativeWebMock();
        return { ...boundary, Platform: { ...boundary.Platform, get OS() { return platformState.os; } } };
    },
    // The row speaks the App's own English words.
    text: () => vi.importActual('@/text'),
    storage: async () => {
        const { createStorageModuleStub, createUseSettingMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: createUseSettingMock({ fallback: (key) => key === 'sessionListBackgroundWorkAttentionModeV1' ? rowPreferences.backgroundWorkAttentionMode : undefined }),
            useHasUnreadMessages: () => false,
            useSession: () => null,
            useLocalSetting: ((_key: string) => null) as never,
        });
    },
});

// The shell testkit must receive its boundary options before its consumers load. Keep that work
// in collection, outside the observable assertion budget.
const { SessionItem } = await import('./SessionItem');
const { SessionListSessionItem } = await import('./sessionListSessionItem');
const { LeavingSessionsProvider } = await import('@/components/sessions/keepOrLetGo/leavingSessionsView');
const { getActiveServerSnapshot, upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { resetLeavingSessionsResourceForTests } = await import('@/sync/domains/session/retention/leavingSessionsResource');
const { invalidateAccountPlan } = await import('@/sync/domains/plans/accountPlanResource');
const { resetRuntimeFetch, setRuntimeFetch } = await import('@/sync/http/client');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { buildRenderableFromRowAndCache } = await import('@/sync/engine/sessions/sessionSnapshot');
const { fetchSessionListPageCompat } = await import('@/sync/engine/sessions/sessionHttpCompat');
const { createCompactSessionListRowFixture } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
const { createPlainV2SessionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { formatLeavingRowLabel } = await import('@/components/sessions/keepOrLetGo/keepOrLetGoCopy');

type RowStateCase = Readonly<{
    label: string;
    session: Partial<Session>;
    hasUnreadMessages?: boolean;
    /** The state phrase the single outer element must speak after the Session identity. */
    spoken: string | null;
    busy?: boolean;
    attentionStanding?: boolean;
}>;

/**
 * Every state this row can present is built from real Session facts and projected by the real
 * awareness/status owners, so a case that stops producing its state fails rather than silently
 * asserting the wrong label.
 */
const ROW_STATE_CASES: readonly RowStateCase[] = [
    { label: 'working', session: { thinking: true, thinkingAt: NOW_MS }, spoken: en.status.working, busy: true },
    {
        label: 'permission required',
        session: { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: NOW_MS },
        spoken: en.status.permissionRequired,
    },
    {
        label: 'action required',
        session: { pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1, pendingRequestObservedAt: NOW_MS,
            agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action',
                arguments: {}, createdAt: NOW_MS } } } },
        spoken: 'Question',
    },
    { label: 'failed', session: { latestTurnStatus: 'failed', viewer: createSessionViewerFixture({ latestFailureSeq: 4, readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null }, attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }) }, spoken: en.status.error },
    { label: 'ready', session: { latestTurnStatus: 'completed', latestReadyEventSeq: 4, viewer: createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null }, attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' } }) }, spoken: 'Finished' },
    { label: 'queued input', session: { pendingCount: 2 }, spoken: 'Queued input' },
    { label: 'unread', session: {}, hasUnreadMessages: true, spoken: 'Unread' },
    {
        label: 'explicit standing before the first turn',
        session: { viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['manual'], primary: 'manual', presentation: 'full' } }) },
        attentionStanding: true,
        spoken: 'kept in attention',
    },
    { label: 'quiet', session: {}, spoken: en.status.online },
];

function createRowSession(overrides: Partial<Session>, id: string): Session {
    return createSessionFixture({
        id,
        // `live` runtime evidence is the precondition for every operational state below; without it
        // the canonical projection reports staleness instead and the row would say so.
        active: true,
        presence: 'online',
        activeAt: NOW_MS,
        createdAt: NOW_MS,
        updatedAt: NOW_MS,
        metadata: {
            name: 'Row name',
            path: '/Users/tester/project',
            host: 'tester.local',
            homeDir: '/Users/tester',
            machineId: 'machine-1',
        } as Session['metadata'],
        ...overrides,
    });
}

async function renderRow(input: Readonly<{
    testCase: RowStateCase;
    id: string;
    density: 'default' | 'minimal';
    secondaryLineMode: 'status' | 'path';
    statusWords?: boolean;
}>) {
    const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
    const session = createRowSession({ ...input.testCase.session,
        ...(input.testCase.hasUnreadMessages && !input.testCase.session.viewer ? { viewer: createSessionViewerFixture({
            readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 1 },
            attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' },
        }) } : {}),
    }, input.id);
    const rowViewModel = createSessionItemRowViewModel({
        session,
        overrides: {
            // The canonical localized status owner, not a hand-written row status.
            sessionStatus: getSessionStatus(session, NOW_MS),
            hasUnreadMessages: input.testCase.hasUnreadMessages === true,
            attentionStanding: input.testCase.attentionStanding === true,
            secondaryLineMode: input.secondaryLineMode,
            subtitleOverride: input.secondaryLineMode === 'path' ? '~/project' : null,
        },
    });
    const screen = await renderScreen(
        <SessionItem
            session={session}
            rowViewModel={rowViewModel}
            statusWords={input.statusWords}
            compact={input.density === 'minimal'}
            compactMinimal={input.density === 'minimal'}
        />,
    );
    return { screen, session };
}

function readOuterRow(screen: Awaited<ReturnType<typeof renderRow>>['screen'], id: string) {
    const row = screen.findByTestId(`session-list-item-${id}`);
    expect(row).not.toBeNull();
    return row!;
}

const listRowProps = {
    rowHeight: 48, dragEnabled: false, onDragStart: () => {}, onDropResult: () => {},
    resolveDropResult: () => ({ result: { instruction: { kind: 'idle' as const }, visual: { kind: 'none' as const } }, geometry: { kind: 'none' as const } }),
    onTogglePinnedSessionKey: null, onSetTagsSessionKey: null, isBeingDragged: false, isDragActive: false,
    overlayShared: { overlayVisible: { value: 0 }, overlayKind: { value: 0 as const }, overlayTop: { value: 0 },
        overlayHeight: { value: 0 }, overlayLeft: { value: 0 }, overlayRight: { value: 0 }, overlayDepth: { value: 0 } },
    onRegisterTreeRowBounds: () => {}, onUnregisterTreeRowBounds: () => {}, currentUserId: null,
    allKnownTags: [], tagsEnabled: false, compact: false, compactMinimal: false, rowAttentionAnimationEnabled: false,
};

describe('SessionItem outer row accessible semantics', () => {
    it.each(['truncated', 'complete'] as const)('uses the %s Leaving page for row deadlines and withdraws a swept row label', async (pageKind) => {
        vi.useRealTimers();
        const now = Date.now();
        const retentionDays = 30;
        const firstDeadline = now + 3 * 86_400_000;
        const latestDeadline = now + 5 * 86_400_000;
        let homeDeadline = firstDeadline;
        const truncated = pageKind === 'truncated';
        let upgraded = false;
        const listed = createCompactSessionListRowFixture(createPlainV2SessionRecordFixture({
            id: 'leaving-tail', active: false,
        }));
        const readOrdinaryRow = async (serverId: string) => {
            const page = await fetchSessionListPageCompat({
                token: 'test-list-token', serverId, limit: 10,
                request: async path => {
                    expect(path).toBe('/v2/sessions?limit=10');
                    return Response.json({
                        hasNext: false, nextCursor: null,
                        sessions: [{ ...listed, cloudCopyLeavesAt: homeDeadline }],
                    });
                },
            });
            return buildRenderableFromRowAndCache(page.sessions[0]!, { token: 'test-list-token' }, undefined, undefined);
        };
        const requested: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/health') return Response.json({ status: 'ok' });
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                return Response.json(retentionFeatures(now - 86_400_000, retentionDays));
            }
            if (url.pathname !== '/v2/sessions/leaving') return Response.json({}, { status: 404 });
            requested.push(url.pathname + url.search);
            const sessions = Array.from({ length: truncated ? 200 : 1 }, (_, index) => ({ id: 'head-' + index, leavesAt: latestDeadline }));
            if (!truncated && !upgraded) sessions.push({ id: 'leaving-tail', leavesAt: firstDeadline });
            return Response.json({
                rule: { retentionDays: upgraded ? 365 : retentionDays, noticeDays: 7, floorAt: latestDeadline },
                count: truncated ? 201 : sessions.length,
                newestLeavesAt: latestDeadline,
                sessions,
                nextCursor: truncated ? 'tail' : null,
            });
        });
        try {
            await upsertAndActivateServer({ serverUrl: 'http://leaving-tail.example.test' });
            const { serverId } = getActiveServerSnapshot();
            await getServerFeaturesSnapshot({ serverId, force: true });
            const row = (session: Awaited<ReturnType<typeof readOrdinaryRow>>, oneLine = false) =>
                <SessionListSessionItem key={session.id} {...listRowProps} compact={oneLine} compactMinimal={oneLine}
                    rowViewModel={createSessionItemRowViewModel({ session, serverId })}
                    item={{ type: 'session', serverId, sessionId: session.id, occurrenceRole: 'base' }}
                    treeRowId={treeRowId.session(serverId, session.id, undefined, 'base')}
                    nativeContextMenuOpen={false}
                    onNativeContextMenuOpenChangeSessionKey={null}
                />
            const listElement = (session: Awaited<ReturnType<typeof readOrdinaryRow>>, oneLine = false, swept = false) =>
                <LeavingSessionsProvider enabled>
                    {row({ ...session, id: 'head-0', cloudCopyLeavesAt: undefined,
                        currentStorageState: swept ? 'machine_only' : 'hosted' })}
                    {row(session, oneLine)}
                </LeavingSessionsProvider>;
            const screen = await renderScreen(listElement(await readOrdinaryRow(serverId)));
            try {
                const firstLabel = formatLeavingRowLabel(firstDeadline, now);
                await act(async () => {});
                const rowLabel = (sessionId: string) => readOuterRow(screen,
                    buildSessionListIndexNodeId({ type: 'session', serverId, sessionId })).props.accessibilityLabel;
                const latestLabel = formatLeavingRowLabel(latestDeadline, now);
                expect(rowLabel('head-0')).toContain(latestLabel);
                expect(rowLabel('leaving-tail')).toContain(firstLabel);
                if (!truncated) {
                    upgraded = true;
                    await act(async () => { invalidateAccountPlan(serverId); });
                    expect(rowLabel('head-0')).toContain(latestLabel);
                    expect.soft(rowLabel('leaving-tail')).not.toContain(firstLabel);
                }

                homeDeadline = latestDeadline;
                const refreshed = await readOrdinaryRow(serverId);
                await screen.update(listElement(refreshed, true, true));
                expect.soft(rowLabel('head-0')).not.toContain(latestLabel);
                if (truncated) expect(rowLabel('leaving-tail')).toContain(latestLabel);
                else expect.soft(rowLabel('leaving-tail')).not.toContain(latestLabel);
                expect(requested).toEqual(Array(truncated ? 1 : 2).fill('/v2/sessions/leaving?limit=200&projection=ids'));
            } finally {
                await screen.unmount();
            }
        } finally {
            resetRuntimeFetch();
            resetLeavingSessionsResourceForTests();
        }
    });

    it('opens only the initiating native menu for two occurrences of one Session', async () => {
        platformState.os = 'ios';
        const session = createRowSession({}, 'native-mirrored');
        const rowViewModel = createSessionItemRowViewModel({ session, serverId: 'home' });
        function NativeMirrorRows() {
            const [menuKey, setMenuKey] = React.useState<string | null>(null);
            return <>{(['needsYou', 'base'] as const).map(occurrenceRole => <SessionListSessionItem
                key={occurrenceRole} {...listRowProps} rowViewModel={rowViewModel}
                item={{ type: 'session', serverId: 'home', sessionId: session.id, occurrenceRole }}
                treeRowId={treeRowId.session('home', session.id, undefined, occurrenceRole)}
                nativeContextMenuOpen={menuKey === treeRowId.session('home', session.id, undefined, occurrenceRole)}
                onNativeContextMenuOpenChangeSessionKey={(key, open) => setMenuKey(open ? key : null)}
            />)}</>;
        }
        const screen = await renderScreen(<NativeMirrorRows />);
        expect(screen.findAllByType('ContextMenu')).toHaveLength(0);
        const initiatingRow = screen.findAll(node => typeof node.type === 'string' && typeof node.props.onLongPress === 'function')[0];
        expect(initiatingRow).toBeDefined();
        await act(async () => { initiatingRow!.props.onLongPress(); });
        const menus = screen.findAllByType('ContextMenu');
        expect(menus.map(menu => menu.props.open)).toEqual([true]);
    });

    it('exposes distinct accessible hit targets for shelf and cross-Home base occurrences', async () => {
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const session = createRowSession({ thinking: true, thinkingAt: NOW_MS }, 'mirrored');
        const rowViewModel = createSessionItemRowViewModel({ session, overrides: {
            sessionStatus: getSessionStatus(session, NOW_MS),
        } });
        const occurrenceId = buildSessionListIndexNodeId({ type: 'session', serverId: 'home', sessionId: session.id, occurrenceRole: 'needsYou' });
        const baseId = buildSessionListIndexNodeId({ type: 'session', serverId: 'home', sessionId: session.id });
        const otherHomeBaseId = buildSessionListIndexNodeId({ type: 'session', serverId: 'other-home', sessionId: session.id });
        const screen = await renderScreen(<>
            <SessionItem session={session} rowViewModel={rowViewModel} />
            <SessionItem session={session} rowViewModel={rowViewModel} occurrenceId={baseId} />
            <SessionItem session={session} rowViewModel={rowViewModel} occurrenceId={otherHomeBaseId} />
            <SessionItem session={session} rowViewModel={rowViewModel} occurrenceId={occurrenceId} />
        </>);
        expect(screen.findByTestId('session-list-item-mirrored')).not.toBeNull();
        expect(screen.findAllHostsByTestId('session-list-item-mirrored')).toHaveLength(1);
        expect(screen.findByTestId(`session-list-item-${baseId}`)).not.toBeNull();
        expect(screen.findByTestId(`session-list-item-${otherHomeBaseId}`)).not.toBeNull();
        expect(screen.findByTestId(`session-list-item-${occurrenceId}`)).not.toBeNull();
        const indicatorIds = screen.root.findAll(node => typeof node.type === 'string'
            && String(node.props.testID ?? '').startsWith('session-row-attention-indicator-'))
            .map(node => String(node.props.testID));
        expect(indicatorIds.length).toBeGreaterThanOrEqual(4);
        expect(new Set(indicatorIds).size).toBe(indicatorIds.length);
    });

    beforeEach(() => {
        // Only the clock is pinned: faking timers as well would stall the async render helpers,
        // and these cases depend on runtime freshness, not on scheduled work.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(NOW_MS));
    });

    afterEach(() => {
        platformState.os = 'web';
        vi.useRealTimers();
        routerPush.mockReset();
        rowPreferences.backgroundWorkAttentionMode = 'keepWorking';
        standardCleanup();
    });

    it('announces an authored note time that stays accurate as its visual age changes', async () => {
        vi.useRealTimers();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const nowMs = Math.ceil(NOW_MS / 60_000) * 60_000;
        vi.setSystemTime(nowMs);
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const authoredAt = nowMs - 120_000;
        const baseSession = createRowSession({}, 'authored-note');
        const session: Session = { ...baseSession,
            encryptionMode: 'plain', latestTurnStatus: 'completed', latestTurnStatusObservedAt: nowMs,
            metadata: { ...baseSession.metadata!, work: { statusReason: 'Build is ready', statusReasonSetAt: authoredAt } },
        };
        const rowViewModel = createSessionItemRowViewModel({ session, overrides: {
            sessionStatus: getSessionStatus(session, nowMs),
        } });
        const screen = await renderScreen(<SessionItem session={session} rowViewModel={rowViewModel}
            rowLayout={resolveSessionRowLayout({ preset: 'detailed' })} />);

        expect(screen.getTextContent()).toContain('2m ago');
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(screen.getTextContent()).toContain('3m ago');
        const label = String(readOuterRow(screen, session.id).props.accessibilityLabel);
        expect(label).toContain('Build is ready');
        expect(label).not.toContain('2m ago');
        const noteTime = new Intl.DateTimeFormat('en', {
            year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        }).format(authoredAt);
        expect(label).toContain(`Updated ${noteTime}`);
    });

    it('counts the working Agents of a Session that was never opened, only where a layout places the count', async () => {
        const headline = (statuses: readonly string[], seenAt = NOW_MS) => ({ sessionAgentActivityHeadlineV1: { v: 1, backendId: 'claude', updatedAt: NOW_MS,
            activeEntries: statuses.map((status, index) => ({ entryId: `agent-${index}`, kind: 'workflow_agent', title: 'Reviewer', status, updatedAt: seenAt })) } });
        const calm = resolveSessionRowLayout({ preset: 'calm' });
        const placed = { ...calm, middle: ['currentWork', 'spacer', 'agents', 'progress'] as typeof calm.middle,
            hidden: calm.hidden.filter(slot => slot !== 'agents') };
        const renderListed = async (id: string, metadata: object, layout: typeof calm, overrides: Partial<Session> = {}) => {
            const base = createRowSession(overrides, id);
            const session = buildSessionListRenderableFromSession({ ...base, metadata: { ...base.metadata!, ...metadata } });
            const screen = await renderScreen(<SessionItem session={session} rowViewModel={createSessionItemRowViewModel({ session })} rowLayout={layout} />);
            return { text: screen.getTextContent(), label: String(readOuterRow(screen, id).props.accessibilityLabel),
                hosts: screen.root.findAll(node => typeof node.type === 'string').length };
        };
        const two = await renderListed('agents-two', headline(['running', 'waiting', 'completed']), placed);
        expect(two.text).toContain('2 agents');
        expect(two.label).toContain('Working agents: 2');
        const done = await renderListed('agents-done', headline(['completed']), placed);
        expect(done.text).not.toContain('agent');
        expect(done.label).not.toContain('Working agents');
        // A Session whose computer went away after the last sign of its Agent has none at work.
        const lost = await renderListed('agents-lost', headline(['running'], NOW_MS - 7_200_000), placed, { active: false, presence: NOW_MS - 3_600_000, activeAt: NOW_MS - 3_600_000 });
        expect(lost.label).not.toContain('Working agents');
        // Hidden, as in every preset, a row with Agents at work draws exactly what a row without them draws.
        const hidden = await renderListed('agents-hidden', headline(['running', 'running']), calm);
        expect(hidden.label).not.toContain('Working agents');
        expect(hidden.hosts).toBe((await renderListed('agents-none', {}, calm)).hosts);
    });

    it('counts only Agents observed after Resume in the unopened Session list', async () => {
        const cutoff = NOW_MS - 10_000;
        const base = createRowSession({ active: true, activeAt: NOW_MS }, 'agents-resumed');
        const session = buildSessionListRenderableFromSession({
            ...base,
            metadata: {
                ...base.metadata!,
                lifecycleState: 'running', previousOwnWorkEndedAtMs: cutoff,
                sessionAgentActivityHeadlineV1: {
                    v: 1, backendId: 'claude', updatedAt: NOW_MS,
                    activeEntries: [
                        { entryId: 'old', kind: 'workflow_agent', title: 'Old helper', status: 'running', updatedAt: cutoff },
                        { entryId: 'new', kind: 'workflow_agent', title: 'New helper', status: 'running', updatedAt: NOW_MS },
                    ],
                },
            },
        });
        const calm = resolveSessionRowLayout({ preset: 'calm' });
        const layout = { ...calm, middle: ['currentWork', 'spacer', 'agents', 'progress'] as typeof calm.middle,
            hidden: calm.hidden.filter(slot => slot !== 'agents') };
        const screen = await renderScreen(<SessionItem session={session} rowViewModel={createSessionItemRowViewModel({ session })} rowLayout={layout} />);

        expect(String(readOuterRow(screen, session.id).props.accessibilityLabel)).toContain('Working agents: 1');
    });

    it('clears the working indicator when the row’s only scheduled wake expires', async () => {
        vi.useRealTimers();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(NOW_MS);
        const { createSessionListRuntimeClock, useSessionListRuntimeDeadlineNowMs } =
            await import('@/hooks/session/sessionListRuntimeClock');
        const { readSessionListRowRefreshAtMs } = await import('./sessionListRowViewModels');
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const wakeDelayMs = 5_000;
        const session = buildSessionListRenderableFromSession(createRowSession({
            latestTurnStatus: 'completed',
            runtimeActivityState: 'idle',
            runtimeActivityActiveCount: 0,
            runtimeActivityObservedAt: NOW_MS,
            runtimeActivityRevision: 1,
            runtimeActivityScheduledWake: { pendingUntil: NOW_MS + wakeDelayMs },
        }, 'wake-only'));
        const clock = createSessionListRuntimeClock();
        const readDeadline = (nowMs: number) => readSessionListRowRefreshAtMs({ session, reminderAtMs: null }, nowMs);
        function WakeRow() {
            const nowMs = useSessionListRuntimeDeadlineNowMs(readDeadline, true, clock);
            const rowViewModel = createSessionItemRowViewModel({ session, overrides: { sessionStatus: getSessionStatus(session, nowMs) } });
            return <SessionItem session={session} rowViewModel={rowViewModel} />;
        }

        const screen = await renderScreen(<WakeRow />);
        const indicatorId = 'session-row-attention-indicator-spinner-wake-only-trailing';
        expect(screen.findByTestId(indicatorId)).toBeTruthy();

        await act(async () => { vi.advanceTimersByTime(wakeDelayMs); });
        expect(screen.findByTestId(indicatorId)).toBeNull();
        expect(readOuterRow(screen, session.id).props.accessibilityState.busy).not.toBe(true);
    });

    it('retires the working Agents of a disconnected row without another Session update', async () => {
        vi.useRealTimers();
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(NOW_MS);
        const { createSessionListRuntimeClock, useSessionListRuntimeDeadlineNowMs } =
            await import('@/hooks/session/sessionListRuntimeClock');
        const { readSessionListRowRefreshAtMs } = await import('./sessionListRowViewModels');
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const base = createRowSession({ active: false, presence: NOW_MS, activeAt: NOW_MS }, 'agents-disconnected');
        const session = buildSessionListRenderableFromSession({
            ...base,
            metadata: {
                ...base.metadata!,
                sessionAgentActivityHeadlineV1: {
                    v: 1, backendId: 'claude', updatedAt: NOW_MS,
                    activeEntries: ['first', 'second'].map(entryId => ({
                        entryId, kind: 'workflow_agent', title: entryId, status: 'running', updatedAt: NOW_MS,
                    })),
                },
            },
        });
        const calm = resolveSessionRowLayout({ preset: 'calm' });
        const layout = { ...calm, middle: ['currentWork', 'spacer', 'agents', 'progress'] as typeof calm.middle,
            hidden: calm.hidden.filter(slot => slot !== 'agents') };
        const clock = createSessionListRuntimeClock();
        const readDeadline = (nowMs: number) => readSessionListRowRefreshAtMs({ session, reminderAtMs: null }, nowMs);
        function DisconnectedRow() {
            const nowMs = useSessionListRuntimeDeadlineNowMs(readDeadline, true, clock);
            const rowViewModel = createSessionItemRowViewModel({ session, overrides: { sessionStatus: getSessionStatus(session, nowMs) } });
            return <SessionItem session={session} rowViewModel={rowViewModel} rowLayout={layout} />;
        }

        const screen = await renderScreen(<DisconnectedRow />);
        expect(screen.getTextContent()).toContain('2 agents');
        await act(async () => { vi.advanceTimersByTime(120_001); });
        expect(screen.getTextContent()).not.toContain('2 agents');
        expect(String(readOuterRow(screen, session.id).props.accessibilityLabel)).not.toContain('Working agents');
    });

    it.each(['default', 'minimal'] as const)('shows and announces background work plus unread across every preference in %s density', async (density) => {
        for (const mode of ['keepWorking', 'keepWorkingUnread', 'showUnread'] as const) {
            rowPreferences.backgroundWorkAttentionMode = mode;
            const id = `background-unread-${mode}-${density}`;
            const { screen } = await renderRow({
                testCase: { label: 'background unread', session: {
                    latestTurnStatus: 'completed', latestTurnStatusObservedAt: NOW_MS,
                    runtimeActivityState: 'active', runtimeActivityActiveCount: 1,
                    runtimeActivityObservedAt: NOW_MS, runtimeActivityRevision: 1,
                }, hasUnreadMessages: true, spoken: null },
                id, density, secondaryLineMode: 'status', statusWords: true,
            });
            const word = screen.findByTestId(`session-list-status-word-${id}`)?.props.children;
            if (mode === 'keepWorking') {
                expect(typeof word).toBe('string');
                expect(word).not.toBe('Unread');
            }
            else expect(word).toBe('Unread');
            const row = readOuterRow(screen, id);
            expect(String(row.props.accessibilityLabel)).toContain('Unread');
            expect(String(row.props.accessibilityLabel)).toMatch(/background/i);
            expect(String(row.props.accessibilityLabel)).not.toMatch(/ready for review/i);
            expect(row.props.accessibilityState.busy).toBe(true);
            const suffix = 'trailing';
            expect(screen.findByTestId(`session-row-attention-indicator-spinner-${id}-${suffix}`)).toBeTruthy();
            expect(screen.findByTestId(`session-row-unread-indicator-${id}-${suffix}`)).toBeNull();
            standardCleanup();
        }
    });

    it('shows Unread in Working when status words are off and the person chose unread status', async () => {
        for (const mode of ['keepWorking', 'keepWorkingUnread'] as const) {
            rowPreferences.backgroundWorkAttentionMode = mode;
            const id = `background-unread-default-${mode}`;
            const { screen } = await renderRow({
                testCase: { label: 'background unread', session: {
                    latestTurnStatus: 'completed', latestTurnStatusObservedAt: NOW_MS,
                    runtimeActivityState: 'active', runtimeActivityActiveCount: 1,
                    runtimeActivityObservedAt: NOW_MS, runtimeActivityRevision: 1,
                }, hasUnreadMessages: true, spoken: null },
                id, density: 'default', secondaryLineMode: 'status',
            });
            const word = screen.findByTestId(`session-list-status-word-${id}`);
            if (mode === 'keepWorking') expect(word).toBeNull();
            else expect(word?.props.children).toBe(en.status.unread);
            expect(readOuterRow(screen, id).props.accessibilityState.busy).toBe(true);
            standardCleanup();
        }
    });

    it.each(['keepWorking', 'keepWorkingUnread', 'showUnread'] as const)('preserves a modern viewer unseen reply cue with raw unread false in %s until read', async (mode) => {
        rowPreferences.backgroundWorkAttentionMode = mode;
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const viewer = createSessionViewerFixture({
            readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
            attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' },
        });
        const id = `modern-reply-${mode}`;
        const session = createRowSession({ viewer, latestTurnStatus: 'completed', latestTurnStatusObservedAt: NOW_MS,
            latestReadyEventSeq: 4, runtimeActivityState: 'active', runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: NOW_MS, runtimeActivityRevision: 1 }, id);
        const element = (current: Session) => <SessionItem session={current} compact compactMinimal
            rowViewModel={createSessionItemRowViewModel({ session: current, overrides: {
                sessionStatus: getSessionStatus(current, NOW_MS),
                hasUnreadMessages: false, secondaryLineMode: 'status',
            } })} />;
        const screen = await renderScreen(element(session));
        expect(readOuterRow(screen, id).props.accessibilityLabel).toContain('Unread');
        expect(readOuterRow(screen, id).props.accessibilityLabel).toMatch(/background/i);
        expect(readOuterRow(screen, id).props.accessibilityLabel).not.toMatch(/ready for review/i);
        expect(screen.findByTestId(`session-row-unread-indicator-${id}-trailing`)).toBeNull();
        expect(screen.findByTestId(`session-row-attention-indicator-spinner-${id}-trailing`)).toBeTruthy();
        const readViewer = createSessionViewerFixture({
            readState: { state: 'tracking', lastViewedSessionSeq: 4, unreadSince: null },
        });
        await screen.update(element({ ...session, seq: 4, viewer: readViewer }));
        expect(readOuterRow(screen, id).props.accessibilityLabel).not.toContain('Unread');
        expect(readOuterRow(screen, id).props.accessibilityLabel).toMatch(/background/i);
        expect(screen.findByTestId(`session-row-unread-indicator-${id}-trailing`)).toBeNull();
        expect(screen.findByTestId(`session-row-attention-indicator-spinner-${id}-trailing`)).toBeTruthy();
        expect(session.viewer).toBe(viewer);
        expect(viewer.attention.primary).toBe('ready_after_read');
    });

    it.each([1, 3] as const)('shows and announces fresh manual-only standing on Lines %i', async (rowLines) => {
        const id = `fresh-manual-${rowLines}`;
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const session = createRowSession({
            presence: undefined, latestTurnStatus: undefined, runtimeActivityState: 'unknown',
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
            viewer: createSessionViewerFixture({
                attention: { needsAttention: true, reasons: ['manual'], primary: 'manual', presentation: 'full' },
            }),
        }, id);
        const rowViewModel = createSessionItemRowViewModel({ session, overrides: {
            attentionStanding: true,
            sessionStatus: getSessionStatus(session, NOW_MS),
        } });
        const screen = await renderScreen(<SessionItem session={session} rowViewModel={rowViewModel}
            compact={rowLines === 1} compactMinimal={rowLines === 1} />);

        expect(readOuterRow(screen, id).props.accessibilityLabel).toBe('Row name. kept in attention');
        expect(screen.findByTestId(`session-list-status-word-${id}`)?.props.children).toBe('kept in attention');
    });

    it('keeps the modern viewer ready label when no background work remains', async () => {
        const { screen } = await renderRow({ id: 'modern-ready-settled', density: 'minimal', secondaryLineMode: 'status',
            testCase: { label: 'ready', spoken: null, hasUnreadMessages: false, session: {
                latestTurnStatus: 'completed', latestTurnStatusObservedAt: NOW_MS, latestReadyEventSeq: 4,
                runtimeActivityState: 'idle', runtimeActivityActiveCount: 0,
                viewer: createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
                    attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' } }),
            } },
        });
        expect(readOuterRow(screen, 'modern-ready-settled').props.accessibilityLabel).toContain('Finished');
        expect(screen.findByTestId('session-row-unread-indicator-modern-ready-settled-trailing')).toBeNull();
    });

    it('keeps reports disclosure independent of Session navigation', async () => {
        const session = createRowSession({ managedSessions: { total: 4, working: 0, needsYou: 2, stalled: 0, finished: 0, attentionPrimary: 'permission_required' } }, 'lead');
        const onSetReportsCollapsed = vi.fn();
        const screen = await renderScreen(<SessionItem session={session}
            rowViewModel={createSessionItemRowViewModel({ session })}
            reportsDisclosure="expanded" onSetReportsCollapsed={onSetReportsCollapsed} />);
        const disclosure = screen.findByTestId('session-row-reports-disclosure:lead');
        expect(disclosure).not.toBeNull();
        const ancestors: string[] = [];
        for (let node = disclosure!.parent; node; node = node.parent) {
            if (typeof node.props.testID === 'string') ancestors.push(node.props.testID);
        }
        expect(ancestors).not.toContain('session-list-item-lead');
        screen.pressByTestId('session-row-reports-disclosure:lead');
        expect(onSetReportsCollapsed).toHaveBeenCalledWith(expect.any(String), true);
        expect(screen.findByTestId('session-list-item-lead')?.props.onPress).toBeTypeOf('function');
    });

    for (const density of ['default', 'minimal'] as const) {
        it(`speaks the Session identity and every presented state on the single ${density} row element`, async () => {
            const spokenNames: string[] = [];
            for (const testCase of ROW_STATE_CASES) {
                const id = `row-${density}-${testCase.label.replace(/\s+/g, '-')}`;
                const { screen } = await renderRow({ testCase, id, density, secondaryLineMode: 'status' });
                const row = readOuterRow(screen, id);

                expect(row.props.accessibilityRole).toBe('button');
                expect(row.props.accessibilityState).toEqual({
                    selected: false,
                    busy: testCase.busy === true,
                });
                expect(row.props['aria-pressed']).toBe(false);
                expect(row.props['aria-busy']).toBe(testCase.busy === true);
                const accessibilityLabel = String(row.props.accessibilityLabel ?? '');
                expect(accessibilityLabel).toBe(
                    testCase.spoken === null ? 'Row name' : `Row name. ${testCase.spoken}`,
                );
                spokenNames.push(accessibilityLabel);

                // The marker beside the name stays decorative: it must never become a second
                // focusable element or a second way to hear the same state.
                const marker = screen.findByTestId(`session-row-attention-indicator-${id}`);
                if (marker) {
                    expect(marker.props.accessible).toBe(false);
                    expect(marker.props.accessibilityElementsHidden).toBe(true);
                    expect(marker.props.importantForAccessibility).toBe('no-hide-descendants');
                }
                standardCleanup();
            }

            // A name that repeats across states is a row a reader cannot tell apart.
            expect(new Set(spokenNames).size).toBe(spokenNames.length);
        });
    }

    it('keeps the path-variant row speaking its unread state rather than only its name', async () => {
        const unreadCase = ROW_STATE_CASES.find((entry) => entry.label === 'unread')!;
        const quietCase = ROW_STATE_CASES.find((entry) => entry.label === 'quiet')!;

        const unread = await renderRow({
            testCase: unreadCase,
            id: 'row-path-unread',
            density: 'default',
            secondaryLineMode: 'path',
        });
        expect(readOuterRow(unread.screen, 'row-path-unread').props.accessibilityLabel)
            .toBe('Row name. Unread');
        standardCleanup();

        const quiet = await renderRow({
            testCase: quietCase,
            id: 'row-path-quiet',
            density: 'default',
            secondaryLineMode: 'path',
        });
        expect(readOuterRow(quiet.screen, 'row-path-quiet').props.accessibilityLabel)
            .toBe(`Row name. ${en.status.online}`);
    });

    it('exposes exactly one actionable element for the row itself', async () => {
        const readyCase = ROW_STATE_CASES.find((entry) => entry.label === 'ready')!;
        const { screen } = await renderRow({
            testCase: readyCase,
            id: 'row-single-actionable',
            density: 'minimal',
            secondaryLineMode: 'status',
        });
        const row = readOuterRow(screen, 'row-single-actionable');
        const rowPressables = screen.tree.root.findAll((node) => (
            // A host element's node type is its tag string; components never stringify to it.
            String(node.type) === 'Pressable'
            && node.props?.testID === 'session-list-item-row-single-actionable'
        ));
        expect(rowPressables).toHaveLength(1);
        expect(rowPressables[0].props.accessibilityLabel).toBe(row.props.accessibilityLabel);
    });

    it('keeps an unknown status quiet: never a status-word headline, in either secondary-line mode', async () => {
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        for (const secondaryLineMode of ['status', 'path'] as const) {
            const id = `row-unknown-${secondaryLineMode}`;
            // An offline Bot's row before any decryption owner has settled its content key.
            const session = createRowSession({
                active: false, encryptionMode: 'e2ee', encryptedContentAvailability: undefined,
            }, id);
            const sessionStatus = getSessionStatus(session, NOW_MS);
            expect(sessionStatus.state).toBe('unknown');
            const rowViewModel = createSessionItemRowViewModel({
                session,
                overrides: {
                    sessionStatus,
                    secondaryLineMode,
                    subtitleOverride: secondaryLineMode === 'path' ? '~/project' : null,
                },
            });
            const screen = await renderScreen(<SessionItem session={session} rowViewModel={rowViewModel} />);
            const words = screen.findAll((node) => (
                typeof node.props?.testID === 'string'
                && node.props.testID.startsWith(`session-list-status-subtitle-text-${id}-`)
            ));
            expect([secondaryLineMode, words.length]).toEqual([secondaryLineMode, 0]);
            expect(readOuterRow(screen, id).props.accessibilityLabel ?? '').not.toContain('unknown');
            standardCleanup();
        }
    });

    it('marks a coordinator row from the one derived fact: shown and spoken when true, absent when false or unavailable', async () => {
        const cases: ReadonlyArray<readonly [Partial<Session>, boolean]> = [
            [{ managedSessions: { total: 2 } } as Partial<Session>, true],
            [{ receivedRuleCount: 1 }, true],
            [{ managedSessions: { total: 0 }, receivedRuleCount: 0 } as Partial<Session>, false],
            [{}, false],
        ];
        for (const [facts, expected] of cases) {
            const id = `row-coordinator-${String(expected)}`;
            const session = createRowSession(facts, id);
            const screen = await renderScreen(<SessionItem session={session} rowViewModel={createSessionItemRowViewModel({ session })} />);
            const marks = screen.findAll((node) => String(node.props?.testID ?? '').endsWith('-coordinator-mark'));
            expect([JSON.stringify(facts), marks.some(node => node.props.accessibilityLabel === en.sessionWork.list.coordinator)])
                .toEqual([JSON.stringify(facts), expected]);
            expect(String(readOuterRow(screen, id).props.accessibilityLabel ?? '').includes(en.sessionWork.list.coordinator)).toBe(expected);
            standardCleanup();
        }
    });

    it('renders the Cloud sign-in refusal while the turn is still active', async () => {
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const session = createRowSession({
            thinking: true,
            thinkingAt: NOW_MS,
            metadata: {
                path: '/Users/tester/project', host: 'tester.local', flavor: 'kilo',
                sessionTurnProgressV1: { turnId: 'turn-1', phase: 'retrying', reason: 'authentication_required' },
            } as Session['metadata'],
        }, 'row-cloud-sign-in');
        const status = getSessionStatus(session, NOW_MS);
        expect(status.state).toBe('thinking');
        const screen = await renderScreen(<SessionItem session={session} statusWords
            rowViewModel={createSessionItemRowViewModel({ session, overrides: { sessionStatus: status, secondaryLineMode: 'status' } })} />);
        expect(screen.findByTestId('session-list-status-word-row-cloud-sign-in')?.props.children).toBe('Kilo isn’t signed in');
        expect(String(readOuterRow(screen, 'row-cloud-sign-in').props.accessibilityLabel ?? '')).toContain('Kilo isn’t signed in');
    });

    it.each(['hydrated', 'display only'] as const)('renders and speaks Trying again only while a %s Session is retrying', async (source) => {
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const progress = { turnId: 'turn-1', phase: 'retrying', attempt: 2, reason: 'connection_failed' } as const;
        const display = projectSessionDisplayV1({
            sharedMetadata: { v: 1, sessionTurnProgressV1: progress },
            ownerMetadata: { v: 1, workspace: { name: 'Retry row', path: '/Users/tester/project' } },
        });
        const buildRow = (session: Session) => source === 'hydrated'
            ? session
            : buildSessionListRenderableFromSession({ ...session, metadataLayoutVersion: 1, metadata: null, agentState: null },
                undefined, undefined, undefined, display);
        const retryingSession = createRowSession({
            thinking: true,
            thinkingAt: NOW_MS,
            metadata: {
                name: 'Retry row',
                path: '/Users/tester/project',
                host: 'tester.local',
                homeDir: '/Users/tester',
                machineId: 'machine-1',
                sessionTurnProgressV1: progress,
            } as Session['metadata'],
        }, 'row-trying-again');
        const retryingRow = buildRow(retryingSession);
        const retryingStatus = getSessionStatus(retryingRow, NOW_MS);
        expect(retryingStatus.statusText).toBe('Trying again');
        const retryingScreen = await renderScreen(
            <SessionItem
                session={retryingRow}
                statusWords
                rowViewModel={createSessionItemRowViewModel({
                    session: retryingRow,
                    overrides: { sessionStatus: retryingStatus, secondaryLineMode: 'status' },
                })}
            />,
        );
        expect(retryingScreen.findByTestId('session-list-status-word-row-trying-again')?.props.children).toBe('Trying again');
        expect(String(readOuterRow(retryingScreen, 'row-trying-again').props.accessibilityLabel ?? '')).toContain('Trying again');
        standardCleanup();

        const idleSession = createRowSession({
            thinking: false,
            metadata: {
                name: 'Retry row',
                path: '/Users/tester/project',
                host: 'tester.local',
                homeDir: '/Users/tester',
                machineId: 'machine-1',
                sessionTurnProgressV1: progress,
            } as Session['metadata'],
        }, 'row-trying-again-idle');
        const idleRow = buildRow(idleSession);
        const idleStatus = getSessionStatus(idleRow, NOW_MS);
        const idleScreen = await renderScreen(
            <SessionItem
                session={idleRow}
                statusWords
                rowViewModel={createSessionItemRowViewModel({
                    session: idleRow,
                    overrides: { sessionStatus: idleStatus, secondaryLineMode: 'status' },
                })}
            />,
        );
        expect(idleScreen.findByTestId('session-list-status-word-row-trying-again-idle')?.props.children).not.toBe('Trying again');
        expect(String(readOuterRow(idleScreen, 'row-trying-again-idle').props.accessibilityLabel ?? '')).not.toContain('Trying again');
        standardCleanup();
    });

    it('reopens the OpenCode retry at its original time, counts down and returns to the ordinary status', async () => {
        const { createOpenCodeRetryProgress } = await import('../../../../../../packages/plugins/opencode/src/agent/runtime/server/retryProgress');
        const { createOpenCodeServerRuntimeState } = await import('../../../../../../packages/plugins/opencode/src/agent/runtime/server/state');
        const { createSessionTurnLifecycle } = await import('../../../../../../packages/agent-session-host/src/sessionTurnLifecycle');
        const { AgentSessionRuntimeEventSchema } = await import('@happier-dev/protocol/runtime/agentSessionV1');
        const { StoredSessionSharedMetadataV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const { observeServerTimestamp } = await import('@/sync/runtime/time');
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(NOW_MS + 300_000);
        observeServerTimestamp(NOW_MS);
        let stored = JSON.stringify({ v: 1 });
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'retry-row' },
            classifyTurnFailure: () => { throw new Error('Unexpected turn failure'); },
            onTurnProgressChanged: ({ progress }) => {
                stored = JSON.stringify(StoredSessionSharedMetadataV1Schema.parse({
                    v: 1, ...(progress ? { sessionTurnProgressV1: progress } : {}),
                }));
            },
        });
        lifecycle.beginHandedOverTurn('turn-1');
        const state = Object.assign(createOpenCodeServerRuntimeState(), {
            turnInFlight: true, activeTurnId: 'turn-1', providerSessionId: 'native-session',
        });
        let sequence = 0;
        const projector = createOpenCodeRetryProgress({
            state, scope: { kind: 'session', sessionId: 'retry-row' },
            publish: (event) => lifecycle.observeRuntimeEvent(AgentSessionRuntimeEventSchema.parse({ ...event, sequence: ++sequence })),
        });
        const open = async () => {
            const display = projectSessionDisplayV1({
                sharedMetadata: StoredSessionSharedMetadataV1Schema.parse(JSON.parse(stored)),
                ownerMetadata: { v: 1 },
            });
            const session = createRowSession({ thinking: true, thinkingAt: NOW_MS }, 'retry-row');
            const row = buildSessionListRenderableFromSession({ ...session, metadataLayoutVersion: 1, metadata: null, agentState: null },
                undefined, undefined, undefined, display);
            const screen = await renderScreen(<SessionItem session={row} statusWords rowViewModel={createSessionItemRowViewModel({
                session: row, overrides: { sessionStatus: getSessionStatus(row, NOW_MS), secondaryLineMode: 'status' },
            })} />);
            return screen;
        };
        try {
            projector.observeRetry({ type: 'retry', attempt: 1, next: NOW_MS + 45_000 });
            const screen = await open();
            // The row keeps the number and leaves the sentence to its accessible name, so the title keeps its room.
            const word = (row: typeof screen) => row.getTextContent(row.findByTestId('session-list-status-word-retry-row')!);
            expect(word(screen)).toBe('45 s');
            expect(String(readOuterRow(screen, 'retry-row').props.accessibilityLabel)).toContain('Trying again');
            await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            expect(word(screen)).toBe('44 s');
            standardCleanup();
            const reopened = await open();
            expect(word(reopened)).toBe('44 s');
            await act(async () => { await vi.advanceTimersByTimeAsync(44_000); });
            expect(word(reopened)).toBe('Trying again');
            standardCleanup();
            projector.observeRetry({ type: 'retry', attempt: 2, next: NOW_MS + 57_000 });
            const second = await open();
            expect(word(second)).toBe('12 s');
            standardCleanup();
            projector.observeRetry({ type: 'retry', attempt: 3 });
            const untimed = await open();
            expect(word(untimed)).toBe('Trying again');
        } finally {
            standardCleanup();
            lifecycle.dispose();
            observeServerTimestamp(Date.now());
            vi.useRealTimers();
        }
    });

    it('says Permission in one word on the row and keeps the sentence in the accessible name', async () => {
        const id = 'permission-word';
        const { screen } = await renderRow({
            testCase: { label: 'permission', spoken: null, hasUnreadMessages: false, session: {
                agentState: { controlledByUser: null, requests: { p1: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: NOW_MS } } },
                pendingPermissionRequestCount: 1,
            } as Partial<Session> },
            id, density: 'minimal', secondaryLineMode: 'status', statusWords: true,
        });
        expect(screen.findByTestId(`session-list-status-word-${id}`)?.props.children).toBe(en.newSession.startAs.permission);
        expect(String(readOuterRow(screen, id).props.accessibilityLabel)).toContain(en.status.permissionRequired);
    });

    it('says Needs you on the row of a blocked message and keeps the sentence in the accessible name', async () => {
        const id = 'action-word';
        const { screen } = await renderRow({
            testCase: { label: 'action required', spoken: null, hasUnreadMessages: false, session: {
                pendingCount: 1, pendingBlockedCount: 1,
            } as Partial<Session> },
            id, density: 'minimal', secondaryLineMode: 'status', statusWords: true,
        });
        expect(screen.findByTestId(`session-list-status-word-${id}`)?.props.children).toBe(en.inbox.needsYou);
        expect(String(readOuterRow(screen, id).props.accessibilityLabel)).toContain(en.status.actionRequired);
    });

    it('says when a detached Session was last seen with the row age, and Offline where the age is hidden', async () => {
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const seenAt = NOW_MS - 10 * 3_600_000;
        for (const hideAge of [false, true]) {
            const id = `last-seen-${hideAge}`;
            const session = createRowSession({ active: false, activeAt: seenAt, presence: seenAt, thinking: false }, id);
            const sessionStatus = getSessionStatus(session, NOW_MS);
            expect(sessionStatus.state).toBe('disconnected');
            const screen = await renderScreen(<SessionItem session={session} statusWords compact compactMinimal
                rowLayout={hideAge ? { ...resolveSessionRowLayout({ preset: 'calm' }), statusForm: 'hideAge' } : undefined}
                rowViewModel={createSessionItemRowViewModel({ session, overrides: { sessionStatus, activityAt: seenAt } })} />);
            const text = screen.getTextContent();
            expect(text).not.toContain('Last seen');
            if (hideAge) expect(text).toContain('Offline');
            else {
                expect(text).toContain('10h');
                expect(text).not.toContain('Offline');
            }
            expect(String(readOuterRow(screen, id).props.accessibilityLabel)).toContain('Last seen');
            standardCleanup();
        }
    });

    it('hides a settled (stale) goal on the Session row while displaying an active goal', async () => {
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const activeGoalSession = createRowSession({
            metadata: {
                name: 'Goal row',
                path: '/Users/tester/project',
                host: 'tester.local',
                homeDir: '/Users/tester',
                machineId: 'machine-1',
                sessionWorkStateV1: {
                    v: 1,
                    backendId: 'codex',
                    updatedAt: NOW_MS,
                    primaryItemId: 'goal-1',
                    items: [{ id: 'goal-1', kind: 'goal', origin: 'vendor', status: 'active', title: 'Ship active goal', updatedAt: NOW_MS }],
                },
            } as Session['metadata'],
        }, 'row-active-goal');
        const activeScreen = await renderScreen(
            <SessionItem
                session={activeGoalSession}
                rowViewModel={createSessionItemRowViewModel({
                    session: activeGoalSession,
                    overrides: { sessionStatus: getSessionStatus(activeGoalSession, NOW_MS), secondaryLineMode: 'status' },
                })}
            />,
        );
        expect(activeScreen.findByTestId('session-list-now-line-row-active-goal')).not.toBeNull();
        expect(String(readOuterRow(activeScreen, 'row-active-goal').props.accessibilityLabel ?? '')).toContain('Ship active goal');
        standardCleanup();

        const staleGoalSession = createRowSession({
            metadata: {
                name: 'Goal row',
                path: '/Users/tester/project',
                host: 'tester.local',
                homeDir: '/Users/tester',
                machineId: 'machine-1',
                sessionWorkStateV1: {
                    v: 1,
                    backendId: 'codex',
                    updatedAt: NOW_MS,
                    primaryItemId: 'goal-1',
                    items: [{ id: 'goal-1', kind: 'goal', origin: 'vendor', status: 'complete', title: 'Stale completed goal', updatedAt: NOW_MS }],
                },
            } as Session['metadata'],
        }, 'row-stale-goal');
        const staleScreen = await renderScreen(
            <SessionItem
                session={staleGoalSession}
                rowViewModel={createSessionItemRowViewModel({
                    session: staleGoalSession,
                    overrides: { sessionStatus: getSessionStatus(staleGoalSession, NOW_MS), secondaryLineMode: 'status' },
                })}
            />,
        );
        expect(staleScreen.findByTestId('session-list-now-line-row-stale-goal')).toBeNull();
        expect(String(readOuterRow(staleScreen, 'row-stale-goal').props.accessibilityLabel ?? '')).not.toContain('Stale completed goal');
        standardCleanup();
    });
});
