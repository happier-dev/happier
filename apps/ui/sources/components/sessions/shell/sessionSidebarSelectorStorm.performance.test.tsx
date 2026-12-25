import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import * as followEditorHostModule from '@/components/sessions/follow/useAccountSessionFollowEditorHost';
import * as sessionAppearanceSelectors from '@/sync/store/selectors/sessionAppearance';
import * as managedSessionScmScope from '@/sync/store/domains/managedSessionScmScope';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { OS: 'web' },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string) => key,
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock().module;
    },
});

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));
vi.mock('react-native-gesture-handler', () => ({
    Swipeable: 'Swipeable',
}));
vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: 'Avatar',
}));
vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: 'AgentIcon',
}));
vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: 'StatusDot',
}));
vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
    useIsTablet: () => false,
}));
vi.mock('@/hooks/ui/useHappyAction', () => ({
    useHappyAction: (_fn: unknown) => [false, vi.fn()],
}));
vi.mock('./sessionPinIcons', () => ({
    PinIcon: (props: Record<string, unknown>) => React.createElement('PinIcon', props),
    PinSlashIcon: (props: Record<string, unknown>) => React.createElement('PinSlashIcon', props),
}));

const { storage } = await import('@/sync/domains/state/storage');
const { SessionListSurfaceDataActiveProvider } = await import('./surface/sessionListSurfaceDataActive');
const { SessionListRowViewModelBoundary } = await import('./SessionListRowViewModelBoundary');
const { SessionItem } = await import('./SessionItem');
const { createModelBackedSessionItemTestComponent } = await import('./sessionItemRowViewModelTestFixture');

const SERVER_ID = 'srv_sidebar_storm';
const EMPTY_ARRAY: string[] = [];
const NOOP = () => {};
const RESOLVE_DROP = () => ({ kind: 'none' } as unknown as ReturnType<React.ComponentProps<typeof SessionListRowViewModelBoundary>['resolveDropResult']>);
const STATIC_VIEWPORT = {
    subscribe: () => NOOP,
    isSubscribed: () => true,
} as unknown as React.ComponentProps<typeof SessionListRowViewModelBoundary>['rowViewport'];
const STATIC_OVERLAY = {} as unknown as React.ComponentProps<typeof SessionListRowViewModelBoundary>['overlayShared'];

function makeRenderableSession(id: string, seq: number, updatedAt: number): SessionListRenderableSession {
    return {
        id,
        serverId: SERVER_ID,
        seq,
        createdAt: 1_000,
        updatedAt,
        active: true,
        activeAt: updatedAt,
        encryptionMode: 'plain',
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: { name: `Session ${id}`, host: 'devbox', path: `/repo/${id}` },
        agentState: null,
    } as unknown as SessionListRenderableSession;
}

function makeListItem(sessionId: string): Extract<SessionListIndexItem, { type: 'session' }> {
    return {
        id: `session:${SERVER_ID}:${sessionId}`,
        type: 'session',
        sessionId,
        serverId: SERVER_ID,
        groupKey: 'active',
        groupKind: 'status',
        pinned: false,
    } as unknown as Extract<SessionListIndexItem, { type: 'session' }>;
}

describe('Session sidebar selector isolation cost contract', () => {
    afterEach(() => {
        standardCleanup();
        storage.setState((state) => ({
            ...state,
            sessions: {},
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [SERVER_ID]: {},
            },
            sessionOrganizationPinsBySessionKey: {},
            sessionOrganizationAppearancesBySessionKey: {},
        }));
        vi.restoreAllMocks();
    });

    it('keeps sibling SessionItem renders, appearance selectors, and closed follow-editor hosts at 0 on unrelated session updates', async () => {
        const followHostSpy = vi.spyOn(followEditorHostModule, 'useAccountSessionFollowEditorHost');
        const appearanceSelectorSpy = vi.spyOn(sessionAppearanceSelectors, 'selectEffectiveSessionAppearanceColor');
        const scmScopeSpy = vi.spyOn(managedSessionScmScope, 'resolveSessionScmScopeFromState');

        const ids = ['s1', 's2', 's3', 's4'];
        const items = ids.map(makeListItem);
        const byId: Record<string, SessionListRenderableSession> = {};
        const sessionsRecord: Record<string, ReturnType<typeof createSessionFixture>> = {};
        for (const id of ids) {
            byId[id] = makeRenderableSession(id, 1, 10_000);
            sessionsRecord[id] = createSessionFixture({ id, active: true, presence: 'online' });
        }
        storage.setState((state) => ({
            ...state,
            sessions: sessionsRecord,
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [SERVER_ID]: byId,
            },
        }));

        const boundaryRenders = new Map<string, number>();
        const TrackedBoundary = React.memo(function TrackedBoundary(
            props: Readonly<{ item: Extract<SessionListIndexItem, { type: 'session' }> }>,
        ) {
            return (
                <React.Profiler
                    id={props.item.sessionId}
                    onRender={(id) => {
                        boundaryRenders.set(id, (boundaryRenders.get(id) ?? 0) + 1);
                    }}
                >
                    <SessionListRowViewModelBoundary
                        item={props.item}
                        agentSwitchingEnabled={false}
                        allKnownTags={EMPTY_ARRAY}
                        attentionStandingEnabled={false}
                        defaultStanding={false}
                        standingOverride={undefined}
                        compact={false}
                        compactMinimal={false}
                        currentUserId={null}
                        dragEnabled={false}
                        isBeingDragged={false}
                        isDragActive={false}
                        draftScope={null}
                        unscopedSelectionIsUnique={true}
                        nativeContextMenuOpen={false}
                        onDragStart={NOOP}
                        onDropResult={NOOP}
                        onNativeContextMenuOpenChangeSessionKey={null}
                        onRegisterTreeRowBounds={NOOP}
                        onSetTagsSessionKey={null}
                        onTogglePinnedSessionKey={null}
                        onUnregisterTreeRowBounds={NOOP}
                        overlayShared={STATIC_OVERLAY}
                        pinnedByKey={false}
                        reachableSessionDisplay={undefined}
                        resolveDropResult={RESOLVE_DROP}
                        rowHeight={64}
                        rowViewport={STATIC_VIEWPORT}
                        selectedSessionId={null}
                        rowTags={EMPTY_ARRAY}
                        showPinnedServerBadge={false}
                        showServerBadge={false}
                        tagsEnabled={false}
                        treeRowId={`session:${SERVER_ID}:${props.item.sessionId}`}
                        rowContextEnabled={false}
                        rowContextIdentityDisplay="none"
                        rowContextGroupServerId={null}
                        rowContextGroupProjectKey={null}
                        rowContextGroupFallbackKey={null}
                        rowContextBaseline={null}
                        rowContextProjectTitle={null}
                        rowContextProjectFaviconServerId={null}
                        rowContextProjectFaviconMachineId={null}
                        rowContextProjectFaviconWorkspacePath={null}
                        rowContextStatusWords={false}
                        rowDetailCurrentWork={false}
                        rowDetailProgress={false}
                        rowDetailLatestMessage={false}
                        rowDetailProject={false}
                        rowDetailBranch={false}
                        rowDetailMachine={false}
                        rowDetailPullRequest={false}
                        rowDetailChanges={true}
                    />
                </React.Profiler>
            );
        });

        await renderScreen(
            <SessionListSurfaceDataActiveProvider dataActive={true}>
                {items.map((item) => <TrackedBoundary key={item.sessionId} item={item} />)}
            </SessionListSurfaceDataActiveProvider>,
        );

        const initialFollowHostCalls = followHostSpy.mock.calls.length;
        boundaryRenders.clear();
        appearanceSelectorSpy.mockClear();
        scmScopeSpy.mockClear();

        // Mutate unrelated session s1 across live session state, row renderable, and rail-pin maps.
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    s1: createSessionFixture({ id: 's1', active: true, presence: 'online', thinking: true }),
                },
                sessionListRowsByServerId: {
                    ...state.sessionListRowsByServerId,
                    [SERVER_ID]: {
                        ...state.sessionListRowsByServerId[SERVER_ID],
                        s1: makeRenderableSession('s1', 2, 20_000),
                    },
                },
                sessionOrganizationPinsBySessionKey: {
                    ...state.sessionOrganizationPinsBySessionKey,
                    [buildSessionOrganizationSessionKey(SERVER_ID, 's1')]: {
                        serverId: SERVER_ID,
                        sessionId: 's1',
                        listPinned: false,
                        railPinned: true,
                        sortKey: 'a',
                    } as any,
                },
            }));
        });

        const siblingScmScopeCalls = scmScopeSpy.mock.calls.filter(([, sid]) => sid !== 's1').length;
        const siblingAppearanceSelectorCalls = appearanceSelectorSpy.mock.calls.filter(
            ([, params]) => params.sessionId !== 's1',
        ).length;

        // Sibling rows s2, s3, s4 must experience 0 re-renders, 0 appearance selector runs, 0 sibling SCM scope runs, and 0 closed follow-editor hosts.
        expect({
            initialFollowHostCalls,
            siblingRenders: {
                s2: boundaryRenders.get('s2') ?? 0,
                s3: boundaryRenders.get('s3') ?? 0,
                s4: boundaryRenders.get('s4') ?? 0,
            },
            siblingAppearanceSelectorCalls,
            siblingScmScopeCalls,
        }).toEqual({
            initialFollowHostCalls: 0,
            siblingRenders: { s2: 0, s3: 0, s4: 0 },
            siblingAppearanceSelectorCalls: 0,
            siblingScmScopeCalls: 0,
        });
    });

    it('isolates SessionItem isRailPinned subscription to its own session key', async () => {
        const ModelBackedSessionItem = createModelBackedSessionItemTestComponent(SessionItem);
        const s1PinKey = buildSessionOrganizationSessionKey(SERVER_ID, 's1');
        const s2PinKey = buildSessionOrganizationSessionKey(SERVER_ID, 's2');
        const s1Session = createSessionFixture({ id: 's1', presence: 'online' });
        const s2Session = createSessionFixture({ id: 's2', presence: 'online' });

        let s1Renders = 0;
        let s2Renders = 0;

        await renderScreen(
            <>
                <React.Profiler id="item-s1" onRender={() => { s1Renders += 1; }}>
                    <ModelBackedSessionItem session={s1Session} serverId={SERVER_ID} selected={false} compact={false} />
                </React.Profiler>
                <React.Profiler id="item-s2" onRender={() => { s2Renders += 1; }}>
                    <ModelBackedSessionItem session={s2Session} serverId={SERVER_ID} selected={false} compact={false} />
                </React.Profiler>
            </>,
        );

        s1Renders = 0;
        s2Renders = 0;

        // Toggling s1's rail pin must re-render s1 only, never sibling s2.
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessionOrganizationPinsBySessionKey: {
                    ...state.sessionOrganizationPinsBySessionKey,
                    [s1PinKey]: {
                        serverId: SERVER_ID,
                        sessionId: 's1',
                        listPinned: false,
                        railPinned: true,
                        sortKey: 'a',
                    } as any,
                },
            }));
        });

        expect(s1Renders).toBeGreaterThanOrEqual(1);
        expect(s2Renders).toBe(0);

        // Toggling s2's rail pin must re-render s2 only, never s1.
        s1Renders = 0;
        s2Renders = 0;
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessionOrganizationPinsBySessionKey: {
                    ...state.sessionOrganizationPinsBySessionKey,
                    [s2PinKey]: {
                        serverId: SERVER_ID,
                        sessionId: 's2',
                        listPinned: false,
                        railPinned: true,
                        sortKey: 'b',
                    } as any,
                },
            }));
        });

        expect(s1Renders).toBe(0);
        expect(s2Renders).toBeGreaterThanOrEqual(1);
    });
});
