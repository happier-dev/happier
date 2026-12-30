import * as React from 'react';
import { layoutHitArea } from '@/dev/testkit/harness/hitFrameReach';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { MetadataSchema } from '@happier-dev/session-core/state';

import { renderScreen as renderRealScreen } from '@/dev/testkit/render/renderScreen';
import { createMachineFixture, createSessionFixture, createSessionViewerFixture, flushHookEffects, standardCleanup } from '@/dev/testkit';
import type { ScmStatus } from '@/sync/domains/state/storageTypes';
import { getUiListsModalMockRef, installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import type { NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import { parseDecryptedSessionMetadata } from '@/sync/engine/sessions/parsePlainSessionPayload';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// A pin is written through the declared Settings Action; its admission (writer) is the boundary.
const settingWrites = vi.hoisted(() => ({ calls: [] as Array<{ address: unknown; value: unknown }> }));
vi.mock('@/components/settings/catalog/useSettingActionWriter', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/settings/catalog/useSettingActionWriter')>(),
    useSettingActionWriter: () => Object.assign(async (address: unknown, value: unknown) => {
        settingWrites.calls.push({ address, value });
        return { ok: true, result: {} };
    }, { isCurrent: () => true, isAccountCurrent: () => true }),
}));

let translationPrefix = 'en';
let fixtureSessionServerId: string | undefined;
const sessionMetadataState = vi.hoisted(() => ({
    metadata: { flavor: 'codex' } as Record<string, unknown> | null,
    metadataLayoutVersion: 0,
    ownerMetadataView: undefined as Record<string, unknown> | null | undefined,
    accessLevel: null as 'view' | 'edit' | 'admin' | null,
}));
const collaborationAdmissionState = vi.hoisted(() => ({ state: 'unavailable' as 'loading' | 'available' | 'unavailable' }));
const scmState = vi.hoisted(() => ({
    status: null as Pick<ScmStatus, 'isDirty' | 'changedFileCount' | 'linesAdded' | 'linesRemoved'> | null,
}));
const badgeSettingsState = vi.hoisted(() => ({
    gitBadgeMode: 'changedFiles' as 'changedFiles' | 'diffLines' | 'off',
    openTabs: true,
}));
const cockpitPinsState = vi.hoisted(() => ({
    value: null as string[] | null,
}));
// The canonical stored shape the fixture seeds into local settings.
const surfacePlacementsState: { value: NonNullable<LocalSettings['navigationSurfacePlacementsV1']> } = vi.hoisted(() => ({ value: {} }));
// The bar's width decides what fits; 800 is wide enough for everything, 390 is an iPhone.
const windowState = vi.hoisted(() => ({ width: 800 }));
const swipeSettingsState = vi.hoisted(() => ({ always: false, swipe: true }));
const labelSettingsState = vi.hoisted(() => ({ show: true }));
const reachableMachineState = vi.hoisted(() => ({
    target: null as { machineId: string; basePath: string } | null,
}));
installUiListsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Animated: {
                Value: class {
                    _value: number;
                    constructor(value: number) {
                        this._value = value;
                    }
                    setValue(value: number) {
                        this._value = value;
                    }
                    interpolate(config: Record<string, unknown>) {
                        return { __type: 'interpolate', value: this._value, config };
                    }
                },
                timing: vi.fn(() => ({
                    start: (cb?: (result: { finished: boolean }) => void) => cb?.({ finished: true }),
                })),
                View: ({ children, ...props }: any) => React.createElement('AnimatedView', props, children),
            },
            View: ({ children, ...props }: any) => React.createElement('View', props, children),
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
            useWindowDimensions: () => ({ width: windowState.width, height: 844, scale: 3, fontScale: 1 }),
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string) => `${translationPrefix}:${key}`,
            translateLoose: (key: string) => `${translationPrefix}:${key}`,
            getPreferredLanguage: () => translationPrefix,
        });
    },
});

function readSessionRoute(node: React.ReactNode): { sessionId: string; serverId?: string } | null {
    if (!React.isValidElement<Record<string, unknown>>(node)) return null;
    if (typeof node.props.sessionId === 'string') return {
        sessionId: node.props.sessionId,
        ...(typeof node.props.serverId === 'string' ? { serverId: node.props.serverId } : {}),
    };
    for (const child of React.Children.toArray(node.props.children as React.ReactNode)) {
        const route = readSessionRoute(child);
        if (route) return route;
    }
    return null;
}

async function seedCockpitState(element: React.ReactNode) {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const route = readSessionRoute(element);
    storage.setState({ settings: { ...storage.getState().settings,
        tabBarGitBadgeMode: badgeSettingsState.gitBadgeMode, tabBarOpenTabsBadgeEnabled: badgeSettingsState.openTabs,
        tabBarShowLabels: labelSettingsState.show, tabBarSize: 'regular',
        sessionCockpitSwipeAlwaysSessionsEnabled: swipeSettingsState.always,
        sessionCockpitSwipeNavigationEnabled: swipeSettingsState.swipe,
    }, isDataReady: true });
    storage.setState({ localSettings: { ...storage.getState().localSettings,
        navigationSurfacePlacementsV1: { ...(cockpitPinsState.value === null ? {} : { sessionTabBar: {
            orderedIds: cockpitPinsState.value, placements: Object.fromEntries([...new Set(['browse', 'git', 'companion', 'terminal', ...cockpitPinsState.value])]
                .map(id => [id, cockpitPinsState.value!.includes(id) ? 'pinned' as const : 'overflow' as const])) }, }), ...surfacePlacementsState.value } } });
    if (route) {
        // These are producer fixture payloads; the presentation owner and store readers remain real.
        const target = reachableMachineState.target ?? { machineId: 'machine-1', basePath: '/repo' };
        const serverId = fixtureSessionServerId ?? route.serverId;
        const metadata = sessionMetadataState.metadataLayoutVersion === 1
            ? parseDecryptedSessionMetadata(sessionMetadataState.metadata, 1)
            : sessionMetadataState.metadata === null ? null : MetadataSchema.parse({
            ...createSessionFixture().metadata,
            machineId: target.machineId, path: target.basePath,
            ...sessionMetadataState.metadata,
        });
        const ownerMetadataView = sessionMetadataState.ownerMetadataView === null ? null
            : sessionMetadataState.metadataLayoutVersion === 1 || sessionMetadataState.ownerMetadataView !== undefined
                ? MetadataSchema.parse({
                    ...createSessionFixture().metadata, machineId: target.machineId, path: target.basePath,
                    ...sessionMetadataState.ownerMetadataView,
                })
                : undefined;
        // A running Session: the bar reads its computer's state only while a Session is inactive.
        const session = createSessionFixture({ id: route.sessionId, serverId, active: true,
            metadata, metadataLayoutVersion: sessionMetadataState.metadataLayoutVersion, ownerMetadataView,
            ...(sessionMetadataState.accessLevel ? { accessLevel: sessionMetadataState.accessLevel } : {}),
        });
        const machine = createMachineFixture({ id: target.machineId, active: true, activeAt: Date.now() });
        storage.setState({ sessions: { [session.id]: session }, machines: { [machine.id]: machine },
            machineListByServerId: serverId ? { [serverId]: [machine] } : {},
        });
        const status = scmState.status ? { branch: 'main', includedCount: 0, lastUpdatedAt: 1,
            includedLinesAdded: 0, includedLinesRemoved: 0,
            pendingLinesAdded: scmState.status.linesAdded, pendingLinesRemoved: scmState.status.linesRemoved,
            linesChanged: scmState.status.linesAdded + scmState.status.linesRemoved, ...scmState.status } : null;
        storage.getState().updateSessionProjectScmStatus(route.sessionId, status, serverId);
    }
}

async function renderScreen(element: React.ReactElement) {
    await seedCockpitState(element);
    const screen = await renderRealScreen(element);
    return { ...screen, update: async (next: React.ReactElement) => {
        await act(async () => { await seedCockpitState(next); });
        return screen.update(next);
    } };
}

async function projectPages() {
    const { resolveProjectPageCatalog } = await import('@/components/projects/detail/projectPageCatalog');
    return resolveProjectPageCatalog({ target: { kind: 'project', workspaceRefId: 'workspace-a', serverId: 'home' } });
}

vi.mock('expo-blur', () => ({
    BlurView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('BlurView', props, children),
}));

vi.mock('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon', () => ({
    SessionAgentCatalogIdentityIcon: (props: Record<string, unknown>) =>
        React.createElement('SessionAgentCatalogIdentityIcon', props),
}));

vi.mock('@/hooks/session/useSessionCollaborationAvailability', () => ({
    useSessionCollaborationDestinationAvailabilityState: () => collaborationAdmissionState.state,
    useSessionCollaborationDestinationEntryAdmitted: () => collaborationAdmissionState.state === 'available',
}));

// Prepare the module after the canonical boundary options are installed. Module transformation
// belongs to suite setup, so a saturated host does not count it against a behavior assertion.
const { SessionCockpitTabBar: SessionBarSubject, SessionPhonePageStrip } = await import('./SessionCockpitTabBar');
const { resolveSessionCockpitMobileCatalog } = await import('@/components/workspaceCockpit/session/sessionCockpitMobileCatalog');
function MountedSessionCockpitTabBar(props: Omit<React.ComponentProps<typeof SessionBarSubject>, 'catalog'>) {
    const catalog = React.useMemo(() => resolveSessionCockpitMobileCatalog({
        terminalTabAvailable: props.terminalTabAvailable, pluginPlacements: props.pluginPlacements,
        sessionSharingAvailable: collaborationAdmissionState.state === 'available',
        // The Browser feature decision is the catalog's producer input (`useAppRightSidebarTabInputs`); admitted here.
        browserFeatureEnabled: true,
    }), [props.terminalTabAvailable, props.pluginPlacements, collaborationAdmissionState.state]);
    return <SessionBarSubject {...props} catalog={catalog} />;
}
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

/** Press the bar's More: its rows exist only while it is open. */
async function openMore(screen: Awaited<ReturnType<typeof renderScreen>>, pageKind: 'session' | 'project' | 'discussion') {
    await act(async () => { screen.pressByTestId(`${pageKind}-cockpit-tab-more`); });
    // The menu opens after the press that asked for it has settled.
    await vi.waitFor(() => expect(screen.tree.findByType(DropdownMenu).props.open).toBe(true));
    return screen.tree.findByType(DropdownMenu);
}

describe('cockpit tab bars', () => {
    let initialStorageState: ReturnType<typeof import('@/sync/domains/state/storageStore').storage.getState>;
    beforeEach(async () => { initialStorageState = (await import('@/sync/domains/state/storageStore')).storage.getState(); });
    afterEach(async () => {
        standardCleanup();
        (await import('@/sync/domains/state/storageStore')).storage.setState(initialStorageState, true);
        translationPrefix = 'en';
        sessionMetadataState.metadata = { flavor: 'codex' };
        sessionMetadataState.metadataLayoutVersion = 0;
        sessionMetadataState.ownerMetadataView = undefined;
        sessionMetadataState.accessLevel = null;
        scmState.status = null;
        badgeSettingsState.gitBadgeMode = 'changedFiles';
        badgeSettingsState.openTabs = true;
        cockpitPinsState.value = null;
        surfacePlacementsState.value = {};
        windowState.width = 800;
        swipeSettingsState.always = false;
        swipeSettingsState.swipe = true;
        labelSettingsState.show = true;
        reachableMachineState.target = null;
        fixtureSessionServerId = undefined;
        collaborationAdmissionState.state = 'unavailable';
    });

    it('keeps tab semantics on its root, icon and label during pointer and focus feedback', async () => {
        const { CockpitTabBarView } = await import('./CockpitTabBar');
        const { resolveTabBarMetrics } = await import('@/components/ui/navigation/tabBarMetrics');
        const props = { activeSurface: 'chat', bottomInset: 0, metrics: resolveTabBarMetrics('regular', true),
            barTestId: 'surface-bar', tabTestIdPrefix: 'surface:', onSurfacePress: () => {},
        };
        const tabs = [{ id: 'chat', label: 'Chat', icon: 'terminal' as const }];
        const screen = await renderRealScreen(<CockpitTabBarView {...props} tabs={tabs} />);
        const tab = () => screen.findHostByTestId('surface:chat')!;
        const expectState = (expected: string) => {
            for (const part of ['tab', 'icon', 'label']) {
                const nodes = tab().findAll(node => node.props.dataSet?.surface === 'tab-bar' && node.props.dataSet?.part === part);
                expect(nodes.length).toBeGreaterThan(0);
                expect(nodes.every(node => node.props.dataSet.state === expected)).toBe(true);
            }
        };
        expectState('selected');
        await act(async () => tab().props.onHoverIn({}));
        expectState('selected');
        await act(async () => tab().props.onFocus({ target: { matches: () => true } }));
        expectState('selected');
        await act(async () => tab().props.onPressIn({}));
        expectState('selected');
        await screen.update(<CockpitTabBarView {...props} tabs={[{ ...tabs[0], disabled: true }]} />);
        expectState('disabled');
        await screen.unmount();
    });

    it('keeps the bottom-mode page strip idle on Session updates and mounts top pages when requested', async () => {
        const props = { sessionId: 'sess_1', serverId: 'srv_1', activeSurface: 'chat' as const,
            openDetailsTabCount: 1, onSurfacePress: vi.fn(),
            catalog: resolveSessionCockpitMobileCatalog({ terminalTabAvailable: true }),
        };
        await seedCockpitState(<SessionPhonePageStrip {...props} />);
        const { storage } = await import('@/sync/domains/state/storageStore');
        const commits = vi.fn();
        const screen = await renderRealScreen(<React.Profiler id="page-strip" onRender={commits}>
            <SessionPhonePageStrip {...props} />
        </React.Profiler>);
        commits.mockClear();
        await act(async () => {
            const session = storage.getState().sessions.sess_1!;
            storage.getState().applySessions([{ ...session, updatedAt: session.updatedAt + 1,
                metadata: session.metadata ? { ...session.metadata, name: 'Changed session' } : null }]);
        });
        expect(commits).not.toHaveBeenCalled();
        await act(async () => storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: {
            pageTabs: { session: 'top' }, sessionTabBar: { orderedIds: [], placements: { tabs: 'pinned' } },
        } }));
        expect(commits).toHaveBeenCalled();
        expect(screen.tree.toJSON()).not.toBeNull();
    });

    it('uses the shared Session projection for native top mode with one bottom More', async () => {
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { SystemMobileBottomChrome } = await import('../SystemMobileBottomChrome');
        const { SystemTabBar } = await import('../SystemTabBar');
        const onSurfacePress = vi.fn();
        const props = { sessionId: 'sess_1', serverId: 'srv_1', activeSurface: 'chat' as const,
            terminalTabAvailable: true, openDetailsTabCount: 0, onSurfacePress,
            catalog: resolveSessionCockpitMobileCatalog({ terminalTabAvailable: true }),
        };
        await seedCockpitState(<SessionBarSubject {...props} />);
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState(state => ({ localSettings: { ...state.localSettings,
            // Open files kept on the bar is a page, so Top draws a strip (Chat alone keeps its bottom slot).
            navigationSurfacePlacementsV1: { pageTabs: { session: 'top' }, sessionTabBar: { orderedIds: [], placements: { tabs: 'pinned' } } },
        } }));
        const content = (activeSurface: 'chat' | 'browse') => <InjectedAuthProvider credentials={null}>
            <SessionPhonePageStrip {...props} activeSurface={activeSurface} />
            <SystemMobileBottomChrome model={{ kind: 'sessionCockpit', props: { ...props, activeSurface } }} hidden={false} />
        </InjectedAuthProvider>;
        const screen = await renderRealScreen(content('chat'));
        const native = screen.findByType(SystemTabBar);
        expect(native.props.items.map((item: { id: string }) => item.id)).toEqual(['companion', 'browse', 'git', 'more']);
        expect(native.props.selectedId).toBe('more');
        const chatSelected = () => screen.findHostByTestId('session-phone-page-strip:chat')?.props.accessibilityState?.selected;
        expect(chatSelected()).toBe(true);
        await act(async () => native.props.onPress('more'));
        expect(screen.findByType(DropdownMenu).props.open).toBe(true);
        // Open files is on the top strip, so the one bottom More does not repeat it.
        expect(screen.findByType(DropdownMenu).props.items.map((item: { id: string }) => item.id)).not.toContain('tabs');
        expect(screen.findByType(DropdownMenu).props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'customize' })]));
        await act(async () => native.props.onPress('browse'));
        expect(onSurfacePress).toHaveBeenCalledWith('browse');
        await screen.update(content('browse'));
        expect(screen.findByType(SystemTabBar).props.selectedId).toBe('browse');
        expect(chatSelected()).toBe(false);
        await screen.update(content('chat'));
        expect(screen.findByType(SystemTabBar).props.selectedId).toBe('more');
        expect(chatSelected()).toBe(true);
    });

    it('publishes no Session chrome commit for an unrelated Session arrival', async () => {
        let commits = 0;
        const screen = await renderScreen(<React.Profiler id="session-navigation" onRender={() => { commits++; }}>
            <MountedSessionCockpitTabBar sessionId="sess_1" serverId="srv_1" activeSurface="chat"
                terminalTabAvailable openDetailsTabCount={0} onSurfacePress={() => {}} />
        </React.Profiler>);
        const before = commits;
        const { storage } = await import('@/sync/domains/state/storageStore');
        await act(async () => storage.setState(state => ({ sessions: { ...state.sessions,
            unrelated: createSessionFixture({ id: 'unrelated', serverId: 'srv_1' }),
        } })));
        expect(commits - before).toBe(0);
        expect(screen.findHostByTestId('session-cockpit-tab-chat')).not.toBeNull();
    });

    it('publishes no Session chrome commit for messages arriving in its own Session', async () => {
        let commits = 0;
        await renderScreen(<React.Profiler id="session-navigation" onRender={() => { commits++; }}>
            <MountedSessionCockpitTabBar sessionId="sess_1" serverId="srv_1" activeSurface="chat"
                terminalTabAvailable openDetailsTabCount={0} onSurfacePress={() => {}} />
        </React.Profiler>);
        const before = commits;
        const { storage } = await import('@/sync/domains/state/storageStore');
        // Each arriving message advances the Session's seq, updatedAt and activity time; the bar shows none of them.
        for (let index = 1; index <= 3; index += 1) {
            await act(async () => {
                const session = storage.getState().sessions.sess_1!;
                storage.getState().applySessions([{ ...session, seq: (session.seq ?? 0) + 1,
                    updatedAt: session.updatedAt + 1, meaningfulActivityAt: session.updatedAt + 1 }]);
            });
        }
        expect(commits - before).toBe(0);
    });

    it('never publishes Collaboration in the Cockpit catalog while admission is loading or refused', async () => {
        collaborationAdmissionState.state = 'loading';
        const bar = () => <MountedSessionCockpitTabBar sessionId="sess_1" serverId="srv_1" activeSurface="chat"
            terminalTabAvailable={false} openDetailsTabCount={0} onSurfacePress={() => {}} />;
        const screen = await renderScreen(bar());
        const catalogIds = () => screen.tree.findByType(DropdownMenu).props.items.map((item: { id: string }) => item.id);
        expect(catalogIds()).not.toContain('collaboration');

        collaborationAdmissionState.state = 'unavailable';
        await screen.update(bar());
        expect(catalogIds()).not.toContain('collaboration');
    });

    it('previews current phone-bar placements through inert controls without mounting session detail or writing preferences', async () => {
        const { SessionAgentCatalogIdentityIcon } = await import('@/components/sessions/presentation/SessionAgentCatalogIdentityIcon');
        const onSurfacePress = vi.fn();
        const screen = await renderScreen(<MountedSessionCockpitTabBar sessionId="preview-session" activeSurface="chat"
            terminalTabAvailable openDetailsTabCount={0} onSurfacePress={onSurfacePress} />);
        const modal = getUiListsModalMockRef().current;
        modal.spies.show.mockClear();
        settingWrites.calls = [];
        await act(async () => { screen.tree.findByType(DropdownMenu).props.onSelect('customize'); });
        await vi.waitFor(() => expect(modal.spies.show).toHaveBeenCalled());
        const config = modal.spies.show.mock.calls.at(-1)?.[0];
        // The one Session Customize carries the bar preview on its phone list.
        const renderPreview = config.props.phone?.[0]?.renderPreview as ((preferences: NavigationPlacementPreferences) => React.ReactElement) | undefined;
        expect(renderPreview).toBeTypeOf('function');
        if (!renderPreview) throw new Error('Expected the phone-bar placement preview');
        const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
        try {
            const preview = await renderRealScreen(renderPreview({ orderedIds: [], placements: {} }));
            expect(preview.findHostByTestId('session-cockpit-preview-tab-git')).not.toBeNull();
            await preview.update(renderPreview({ orderedIds: ['terminal', 'browse'], placements: { terminal: 'pinned', git: 'hidden', tabs: 'overflow' } }));
            expect(preview.findHostByTestId('session-cockpit-preview-tab-git')).toBeNull();
            expect(preview.findHostByTestId('session-cockpit-preview-tab-terminal')).not.toBeNull();
            expect(preview.findHostByTestId('session-cockpit-preview-tab-tabs')).toBeNull();
            expect(preview.findHostByTestId('session-cockpit-preview-more')).not.toBeNull();
            expect(preview.findAllByType(SessionAgentCatalogIdentityIcon)).toHaveLength(0);
            expect(preview.findAll(node => node.type === DropdownMenu)).toHaveLength(0);
            await act(async () => { preview.pressByTestId('session-cockpit-preview-tab-terminal'); preview.pressByTestId('session-cockpit-preview-more'); });
            expect(onSurfacePress).not.toHaveBeenCalled();
            expect(settingWrites.calls).toEqual([]);
            expect(fetch).not.toHaveBeenCalled();
        } finally { fetch.mockRestore(); }
    });

    it('forwards the route Home to every session-scoped cockpit read', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        fixtureSessionServerId = 'home-a';
        scmState.status = { isDirty: true, changedFileCount: 3, linesAdded: 42, linesRemoved: 8 };
        const bar = () => (
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                serverId="home-b"
                activeSurface="chat"
                terminalTabAvailable={true}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />
        );
        const screen = await renderScreen(bar());
        // A same-id live carrier from another Home cannot supply this route's identity or SCM.
        expect(screen.findHostByTestId('session-cockpit-tab-chat-agent-icon')?.props.agentId).toBe('');
        expect(screen.findHostByTestId('session-cockpit-tab-chat-agent-icon')?.props.machineId).toBeNull();
        expect(screen.findHostByTestId('session-cockpit-tab-git-badge')).toBeNull();

        fixtureSessionServerId = 'home-b';
        await screen.update(bar());
        expect(screen.findHostByTestId('session-cockpit-tab-chat-agent-icon')?.props).toMatchObject({
            agentId: 'codex', machineId: 'machine-1', serverId: 'home-b',
        });
        expect(screen.findHostByTestId('session-cockpit-tab-git-badge')).not.toBeNull();
        expect(screen.getTextContent()).toContain('3');
    });

    it('puts the Project pages on the bar in order, the rest behind More with their selected state (D44)', async () => {
        const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');
        const { resolveDetailNavigationItems } = await import('@/components/appShell/rightSidebar/detailNavigationItems');
        const catalogPages = await projectPages();
        const items = resolveDetailNavigationItems({ scope: 'project', presentation: 'mobile',
            projectPages: catalogPages, terminalTabAvailable: true, browserFeatureEnabled: true });
        const navigate = vi.fn();
        const screen = await renderScreen(<ProjectCockpitTabBar
            pages={catalogPages} items={items}
            workspaceRefId="workspace-a" activeSurface="context" terminalTabAvailable={true} onSurfacePress={navigate}
        />);
        const tablists = screen.findAll((node) => typeof node.type === 'string' && node.props.accessibilityRole === 'tablist');
        expect(tablists).toHaveLength(1);
        // The tablist owns only tabs (C77): More, a menu button, stands beside it.
        expect(screen.findHostByTestId('project-cockpit-tab-more')).not.toBeNull();
        expect(tablists[0]!.findAll((node) => node.props.testID === 'project-cockpit-tab-more')).toHaveLength(0);
        const pages = ['overview', 'code', 'changes', 'scripts', 'services', 'context'];
        const onBar = pages.filter((page) => screen.findHostByTestId(`project-cockpit-tab-${page}`) !== null);
        // The bar holds a prefix of the pages; whatever does not fit is reachable from More.
        expect(onBar).toEqual(pages.slice(0, onBar.length));
        const menu = await openMore(screen, 'project');
        // What is behind More; the bar's own pages come back last, under Pinned.
        const behindMore = menu.props.items.filter((item: { category?: string }) => item.category !== 'pinned').map((item: { id: string }) => item.id);
        expect([...onBar, ...behindMore.filter((id: string) => pages.includes(id))]).toEqual(pages);
        expect(behindMore).toEqual(expect.arrayContaining(['browser', 'terminal', 'tabs']));
        expect(behindMore).not.toContain('browse');
        // Context is open: wherever it is placed it shows on the bar, and More stays More.
        expect(screen.findHostByTestId('project-cockpit-tab-context')?.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
        expect(screen.findHostByTestId('project-cockpit-tab-more')?.props.accessibilityState?.selected ?? false).toBe(false);
        await act(async () => { menu.props.onSelect('code'); });
        expect(navigate).toHaveBeenCalledWith('code');
        await act(async () => { screen.findHostByTestId('project-cockpit-tab-overview')?.props.onPress(); });
        await flushHookEffects({ frames: 2 }); // the press reaches its owner after the pressed tab has painted
        expect(navigate).toHaveBeenCalledWith('overview');
    });

    it('offers the switcher as accessibility actions on every cockpit tab', async () => {
        // The band's own container is `pointerEvents="box-none"` and is not an accessibility
        // element, so actions placed there never reach the VoiceOver rotor or the TalkBack
        // context menu. A tab is the only focusable thing in the band, so the actions ride
        // the tabs — the same shape `SessionItem` uses for its row actions.
        const controls = { dock: vi.fn(), step: vi.fn(() => true) };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const { SessionSwitcherBandContext } = await import('../lateralSwipe/SessionSwitcherBand');
        const screen = await renderScreen(
            <SessionSwitcherBandContext.Provider value={controls}>
                <MountedSessionCockpitTabBar
                    sessionId="sess_1"
                    activeSurface="chat"
                    terminalTabAvailable={true}
                    openDetailsTabCount={0}
                    onSurfacePress={() => {}}
                />
            </SessionSwitcherBandContext.Provider>,
        );

        const tabs = screen.tree.root.findAll((node) => (
            typeof node.props?.testID === 'string'
            && node.props.testID.startsWith('session-cockpit-tab-')
            && Array.isArray(node.props?.accessibilityActions)
        ));
        expect(tabs.length).toBeGreaterThan(0);
        for (const tab of tabs) {
            expect((tab.props.accessibilityActions as Array<{ name: string }>).map((action) => action.name))
                .toEqual(['switchSession', 'previousSession', 'nextSession']);
            // An action is only operable if the element carrying it is also named.
            expect(typeof tab.props.accessibilityLabel).toBe('string');
        }

        act(() => {
            tabs[0]!.props.onAccessibilityAction({ nativeEvent: { actionName: 'nextSession' } });
        });
        expect(controls.step).toHaveBeenCalledWith('next');
        act(() => {
            tabs[0]!.props.onAccessibilityAction({ nativeEvent: { actionName: 'switchSession' } });
        });
        expect(controls.dock).toHaveBeenCalledTimes(1);
    });

    it('offers no band action where no switcher wraps the bar', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={true}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        const tabsWithActions = screen.tree.root.findAll((node) => (
            typeof node.props?.testID === 'string'
            && node.props.testID.startsWith('session-cockpit-tab-')
            && node.props?.accessibilityActions !== undefined
        ));
        expect(tabsWithActions).toHaveLength(0);
    });

    function createMobilePluginPlacement() {
        const binding = normalizePluginUiDestinationBindingV1({
            pluginId: 'acme.review',
            destinationId: 'review-panel',
            rendererId: 'review-renderer',
            container: 'rightSidebarTab',
            target: { kind: 'session', sessionIdPath: '/session/id' },
        });
        if (!binding) throw new Error('fixture must use an admitted mobile Session binding');
        return {
            id: 'surfacePlacement:acme.review:review-panel',
            pluginId: 'acme.review',
            occurrenceId: 'acme-review-occurrence',
            contributionKind: 'surfacePlacement' as const,
            descriptorId: 'review-panel',
            binding,
            target: binding.target,
            renderer: { kind: 'host' as const, rendererId: 'review-renderer' },
            display: { developerFallback: 'Review' },
            availability: { state: 'available' as const, reason: 'available', diagnostics: [] },
            headerActions: [],
        };
    }

    function flattenStyle(style: unknown): Record<string, unknown> {
        if (typeof style === 'function') return flattenStyle(style({ pressed: false, hovered: false, focused: false, selected: false, busy: false, disabled: false }));
        if (Array.isArray(style)) {
            return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
        }
        if (style && typeof style === 'object') {
            return style as Record<string, unknown>;
        }
        return {};
    }

    it('uses the session agent name and icon for the chat tab', async () => {
        // Agent identity remains Session-readable while its private machine target is unavailable.
        sessionMetadataState.ownerMetadataView = null;
        sessionMetadataState.metadata = { flavor: 'codex' };
        translationPrefix = 'en';
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={true}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.getTextContent()).toContain('Codex');
        const icon = screen.findHostByTestId('session-cockpit-tab-chat-agent-icon');
        expect(icon?.type).toBe('SessionAgentCatalogIdentityIcon');
        expect(icon?.props).toMatchObject({
            agentId: 'codex',
            machineId: null,
            serverId: null,
        });
    });

    it('uses strict shared Agent presentation for a layout1 owner', async () => {
        sessionMetadataState.metadataLayoutVersion = 1;
        sessionMetadataState.metadata = {
            v: 1,
            agentPresentation: { agentId: 'opencode' },
        };
        sessionMetadataState.ownerMetadataView = {
            flavor: 'claude',
        };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-chat-agent-icon')?.props.agentId).toBe('opencode');
    });

    it('uses only strict shared Agent presentation for a layout1 participant', async () => {
        sessionMetadataState.metadataLayoutVersion = 1;
        sessionMetadataState.accessLevel = 'view';
        sessionMetadataState.metadata = {
            v: 1,
            agentPresentation: { agentId: 'claude' },
        };
        sessionMetadataState.ownerMetadataView = null;
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-chat-agent-icon')?.props.agentId).toBe('claude');
    });

    it('names no Agent on the chat tab when the session Agent is unreadable', async () => {
        // A shared owner that publishes no Agent presentation leaves the chrome
        // with no Agent to name. Falling back to the product default would put
        // Claude's name and mark on another Agent's session.
        sessionMetadataState.metadataLayoutVersion = 1;
        sessionMetadataState.metadata = { v: 1 };
        translationPrefix = 'en';
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.getTextContent()).not.toContain('en:agentInput.agent.claude');
        expect(screen.findHostByTestId('session-cockpit-tab-chat-agent-icon')?.props.agentId).not.toBe('claude');
        // With no Agent to name, the tab names its pane instead of a raw placeholder.
        expect(screen.getTextContent()).toContain('en:phoneNav.rail.chatPane');
        expect(screen.getTextContent()).not.toContain('Unknown Backend');
    });

    it('renders an external Agent through the machine-scoped catalog identity owner', async () => {
        sessionMetadataState.metadataLayoutVersion = 1;
        sessionMetadataState.metadata = {
            v: 1,
            agentPresentation: { agentId: 'acme.plugin/ultracode' },
        };
        reachableMachineState.target = { machineId: 'machine_external', basePath: '/repo' };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                serverId="server_external"
                activeSurface="chat"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findAllByType('AgentIcon' as never)).toHaveLength(0);
        expect(screen.findHostByTestId('session-cockpit-tab-chat-agent-icon')?.props).toMatchObject({
            agentId: 'acme.plugin/ultracode',
            machineId: 'machine_external',
            serverId: 'server_external',
        });
    });

    it('shows a changed-files count badge by default when the session is dirty', async () => {
        scmState.status = { isDirty: true, changedFileCount: 3, linesAdded: 42, linesRemoved: 8 };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="git"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-git-badge')).not.toBeNull();
        const content = screen.getTextContent();
        expect(content).toContain('3');
        expect(content).not.toContain('+42');
    });

    it('shows the added/removed line chip when git badge mode is diffLines', async () => {
        badgeSettingsState.gitBadgeMode = 'diffLines';
        scmState.status = { isDirty: true, changedFileCount: 3, linesAdded: 42, linesRemoved: 8 };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="git"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        const content = screen.getTextContent();
        expect(content).toContain('+42');
        expect(content).toContain('8');
    });

    it('hides the git badge when git badge mode is off', async () => {
        badgeSettingsState.gitBadgeMode = 'off';
        scmState.status = { isDirty: true, changedFileCount: 3, linesAdded: 42, linesRemoved: 8 };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="git"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-git-badge')).toBeNull();
    });

    it('omits the git badge for a clean working tree', async () => {
        scmState.status = { isDirty: false, changedFileCount: 0, linesAdded: 0, linesRemoved: 0 };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="git"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-git-badge')).toBeNull();
    });

    it('hides the open-tab count badge when disabled in settings', async () => {
        badgeSettingsState.openTabs = false;
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="tabs"
                terminalTabAvailable={false}
                openDetailsTabCount={4}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-tabs-badge')).toBeNull();
    });

    it('shows an open-tab count badge on the tabs surface', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        cockpitPinsState.value = ['browse', 'git', 'tabs'];

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="tabs"
                terminalTabAvailable={false}
                openDetailsTabCount={4}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-tabs-badge')).not.toBeNull();
        expect(screen.getTextContent()).toContain('4');
    });

    it('marks Collaboration in More with the rail\'s mention dot, and only for an unread mention', async () => {
        collaborationAdmissionState.state = 'available';
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const store = getStorage();
        const publish = (reasons: string[]) => store.setState((state) => ({
            ...state,
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                srv_1: {
                    sess_1: {
                        viewer: { readState: { state: 'tracking' }, attention: { needsAttention: reasons.length > 0, reasons } },
                    } as never,
                },
            },
        }));
        try {
            publish(['mentioned']);
            const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
            const screen = await renderScreen(
                <MountedSessionCockpitTabBar
                    sessionId="sess_1"
                    serverId="srv_1"
                    activeSurface="chat"
                    terminalTabAvailable={false}
                    openDetailsTabCount={0}
                    onSurfacePress={() => {}}
                />,
            );
            expect((await openMore(screen, 'session')).props.items).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: 'collaboration' }),
            ]));
            expect(screen.findHostByTestId('session-cockpit-more-fact:collaboration')).not.toBeNull();

            // Plain unread discussion stays quiet here, as on the desktop rail.
            await act(async () => { publish(['unread_discussion']); });
            expect(screen.findHostByTestId('session-cockpit-more-fact:collaboration')).toBeNull();
        } finally {
            collaborationAdmissionState.state = 'unavailable';
        }
    });

    it('renders Browser and Services as first-class session cockpit tabs', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const pressed: string[] = [];
        cockpitPinsState.value = ['browse', 'browser'];

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="browser"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={(surface) => pressed.push(surface)}
            />,
        );

        const browserTab = screen.findHostByTestId('session-cockpit-tab-browser');
        const servicesTab = screen.findHostByTestId('session-cockpit-tab-services');
        expect(browserTab?.props.role).toBe('tab');
        expect(browserTab?.props.accessibilityLabel).toBe('en:browserSurface.title');
        expect(browserTab?.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
        expect(servicesTab).toBeNull();
        const menu = await openMore(screen, 'session');
        expect(menu.props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'services', title: 'en:localServices.inventory.title' }),
        ]));

        await act(async () => {
            menu.props.onSelect('services');
        });

        expect(pressed).toEqual(['services']);
    });

    it('lists the page\'s ⋯ actions after its navigation in More, the list the desktop header reads (ruling b, 11-14)', async () => {
        const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');
        const { resolveDetailNavigationItems } = await import('@/components/appShell/rightSidebar/detailNavigationItems');
        const { usePublishDetailPageMenuActions } = await import('../pageMenuActions');
        const availableOn = vi.fn();
        const actions = [
            { id: 'availableOn', title: 'Available on', testID: 'project-shell-header.availableOn', onSelect: availableOn },
            // Terminal is also a navigation item on the phone bar: More lists it once, as that item.
            { id: 'terminal', title: 'en:settings.terminal', onSelect: vi.fn() },
        ];
        function PageActions(props: Readonly<{ on: boolean }>) {
            usePublishDetailPageMenuActions('project', props.on ? actions : null);
            return null;
        }
        const catalogPages = await projectPages();
        const items = resolveDetailNavigationItems({ scope: 'project', presentation: 'mobile',
            projectPages: catalogPages, terminalTabAvailable: true, browserFeatureEnabled: true });
        const bar = (on: boolean) => <>
            <PageActions on={on} />
            <ProjectCockpitTabBar pages={catalogPages} items={items} workspaceRefId="workspace-a" activeSurface="overview"
                terminalTabAvailable={true} onSurfacePress={() => {}} />
        </>;
        const screen = await renderScreen(bar(true));
        await openMore(screen, 'project');
        const ids = () => screen.root.findByType(DropdownMenu).props.items.map(item => item.id);
        expect(ids().filter(id => id.endsWith('availableOn'))).toHaveLength(1);
        expect(ids().filter(id => id === 'terminal' || id.endsWith(':terminal'))).toEqual(['terminal']);
        // Navigation first, then the page's actions, then Customize.
        const actionAt = ids().findIndex(id => id.endsWith('availableOn'));
        expect(ids().slice(actionAt + 1)).toEqual(['customize']);
        await act(async () => { screen.root.findByType(DropdownMenu).props.onSelect(ids()[actionAt]); });
        expect(availableOn).toHaveBeenCalledTimes(1);
        // A page that stops offering its actions takes them out of More.
        await screen.update(bar(false));
        await openMore(screen, 'project');
        expect(ids()).toContain('customize');
        expect(ids().some(id => id.endsWith('availableOn'))).toBe(false);
    });

    it('opens Browser from More when it is not kept on the bar (native More → Browser)', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const pressed: string[] = [];
        cockpitPinsState.value = ['browse'];

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={(surface) => pressed.push(surface)}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-browser')).toBeNull();
        const menu = await openMore(screen, 'session');
        expect(menu.props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'browser', title: 'en:browserSurface.title' }),
        ]));
        await act(async () => {
            menu.props.onSelect('browser');
        });
        expect(pressed).toEqual(['browser']);
    });

    it('updates the companion request badge live and on reopen from the Home count', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { resolveSessionViewerProjectionUpdate } = await import('@/sync/domains/session/readState/sessionViewer');
        const element = <MountedSessionCockpitTabBar sessionId="sess_1" serverId="srv_1" activeSurface="chat"
            terminalTabAvailable={false} openDetailsTabCount={0} onSurfacePress={() => {}} />;
        await seedCockpitState(element);
        async function publishCount(userAction: number, version: number) {
            const session = storage.getState().sessions.sess_1!;
            const viewer = resolveSessionViewerProjectionUpdate({
                ...createSessionViewerFixture(),
                remainingNativeRequestCountsV1: { permission: 0, userAction, sharedActionConfirmation: 0,
                    agentStateVersion: 1, pendingVersion: version },
            }, session.viewer);
            await act(async () => storage.getState().applySessions([{ ...session, viewer, pendingVersion: version }]));
        }
        await publishCount(2, 1);
        let screen = await renderRealScreen(element);
        const label = () => screen.findHostByTestId('session-cockpit-tab-companion')?.props.accessibilityLabel;
        expect.soft(label()).toContain('sessionCompanion.needsYouA11y');
        await publishCount(1, 2);
        expect.soft(label()).toContain('sessionCompanion.needsYouA11y');
        await publishCount(0, 3);
        expect(label()).not.toContain('sessionCompanion.needsYouA11y');
        await screen.unmount();
        screen = await renderRealScreen(element);
        expect(label()).not.toContain('sessionCompanion.needsYouA11y');
        await publishCount(1, 4);
        expect(label()).toContain('sessionCompanion.needsYouA11y');
    });

    it('puts Chat and the default tools on the bar and lists the rest, pinnable, in the shared More', async () => {
        // Icon bar: with names on, only the measured names say what fits (phoneBarLabels.webLayout.real).
        labelSettingsState.show = false;
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        windowState.width = 390;

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={true}
                openDetailsTabCount={2}
                onSurfacePress={() => {}}
            />,
        );

        for (const id of ['chat', 'companion', 'browse', 'git']) {
            expect(screen.findHostByTestId(`session-cockpit-tab-${id}`)).toBeTruthy();
        }
        expect(screen.findHostByTestId('session-cockpit-tab-tabs')).toBeNull();
        expect(screen.tree.findAllByType('GestureHandlerScrollView' as never)).toHaveLength(0);
        const items = (await openMore(screen, 'session')).props.items as readonly Record<string, unknown>[];
        // One More presentation for every detail kind (orchestrator ruling 11-04): what is behind More,
        // pages before companions, never a second copy of the bar, then Customize.
        expect(items.map((item) => item.id)).toEqual(expect.arrayContaining(['tabs', 'terminal', 'navigation', 'browser', 'services', 'customize']));
        const behind = items.filter((item) => item.category !== 'pinned').map((item) => item.id);
        expect(behind).not.toContain('git');
        expect(behind).not.toContain('browse');
        expect(items.find((item) => item.id === 'tabs')?.category).toBe('pages');
        expect(items.find((item) => item.id === 'navigation')?.category).toBe('companions');
        expect(screen.tree.findByType(DropdownMenu).props.popoverPhonePresentation).toBeUndefined();
        // Every tool behind More can be pinned, not only plugins.
        expect(screen.findHostByTestId('session-cockpit-pin:navigation')?.props.accessibilityState?.checked).toBe(false);
    });

    it('renders shared placement ordering and omits hidden tools from the bar and More', async () => {
        surfacePlacementsState.value = { sessionTabBar: {
            orderedIds: ['terminal', 'browse', 'git'],
            placements: { terminal: 'pinned', git: 'hidden', companion: 'overflow', tabs: 'hidden' },
        } };
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const screen = await renderScreen(<MountedSessionCockpitTabBar sessionId="sess_1" activeSurface="chat"
            terminalTabAvailable={true} openDetailsTabCount={0} onSurfacePress={() => {}} />);
        expect(screen.findHostByTestId('session-cockpit-tab-terminal')).toBeTruthy();
        expect(screen.findHostByTestId('session-cockpit-tab-git')).toBeNull();
        expect(screen.findHostByTestId('session-cockpit-tab-companion')).toBeNull();
        const tabs = screen.findAll((node) => typeof node.type === 'string' && /^session-cockpit-tab-(chat|terminal|browse)$/.test(node.props.testID ?? ''))
            .map((node) => node.props.testID as string);
        expect([...new Set(tabs)]).toEqual(['session-cockpit-tab-chat', 'session-cockpit-tab-terminal', 'session-cockpit-tab-browse']);
        const items = (await openMore(screen, 'session')).props.items as readonly Record<string, unknown>[];
        expect(items.map((item) => item.id)).not.toContain('git');
        expect(items.map((item) => item.id)).not.toContain('tabs');
        expect(items.map((item) => item.id)).toContain('customize');
    });

    it('scrolls a bar of more tools than fit, and hands the horizontal axis to it', async () => {
        // Icon bar: with names on, only the measured names say what fits (phoneBarLabels.webLayout.real).
        labelSettingsState.show = false;
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const { useCockpitBarScrolls } = await import('./cockpitBarScrollState');
        const observed: boolean[] = [];
        const Probe = () => { observed.push(useCockpitBarScrolls()); return null; };
        windowState.width = 390;
        cockpitPinsState.value = ['browse', 'git', 'companion', 'terminal', 'tabs', 'navigation', 'browser'];
        const bar = () => (
            <>
                <MountedSessionCockpitTabBar sessionId="sess_1" activeSurface="chat" terminalTabAvailable={true}
                    openDetailsTabCount={0} onSurfacePress={() => {}} />
                <Probe />
            </>
        );

        const screen = await renderScreen(bar());
        expect(screen.tree.findAllByType('GestureHandlerScrollView' as never)).toHaveLength(1);
        expect(screen.findHostByTestId('session-cockpit-tab-browser')).toBeTruthy();
        // More stands outside the scrolling track (owner 11-10), so no scroll position hides it.
        const track = screen.tree.findByType('GestureHandlerScrollView' as never);
        expect(track.findAll((node) => node.props?.testID === 'session-cockpit-tab-more')).toHaveLength(0);
        expect(screen.findHostByTestId('session-cockpit-tab-more')).toBeTruthy();
        expect(observed.at(-1)).toBe(true);

        // "Always swipe between sessions": the bar keeps what fits; the rest wait in More, labelled.
        swipeSettingsState.always = true;
        await screen.update(bar());
        expect(screen.tree.findAllByType('GestureHandlerScrollView' as never)).toHaveLength(0);
        expect(screen.findHostByTestId('session-cockpit-tab-tabs')).toBeTruthy();
        expect(screen.findHostByTestId('session-cockpit-tab-navigation')).toBeNull();
        const items = (await openMore(screen, 'session')).props.items as readonly Record<string, unknown>[];
        expect(items.find((item) => item.id === 'navigation')).toEqual(expect.objectContaining({
            category: 'companions',
            subtitle: 'en:phoneNav.bar.heldInMore',
        }));
        expect(observed.at(-1)).toBe(false);
    });

    // Owner 11-10: More is never replaced; the tool opened from it rides the bar just before More while open.
    it('makes room for the waiting pill: a bar the pill would overfill scrolls while it shows, and rests again after', async () => {
        // Icon bar: with names on, only the measured names say what fits (phoneBarLabels.webLayout.real).
        labelSettingsState.show = false;
        windowState.width = 390;
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        // Chat, five tools and More fill a 390 px bar exactly.
        cockpitPinsState.value = ['browse', 'git', 'companion', 'terminal', 'tabs'];
        const { storage } = await import('@/sync/domains/state/storageStore');
        const screen = await renderScreen(<MountedSessionCockpitTabBar sessionId="session-a" serverId="server-a" activeSurface="chat"
            openDetailsTabCount={0} terminalTabAvailable onSurfacePress={() => {}} />);
        const scrolls = () => screen.findByTestId('session-cockpit-tabbar-session-a:track-end') !== null;
        const setWaiting = async (count: number) => act(async () => {
            const now = Date.now();
            const waiting = Object.fromEntries(Array.from({ length: count }, (_, index) => {
                const session = createSessionFixture({ id: `waiting-${index}`, serverId: 'server-a', active: true, activeAt: now, updatedAt: now,
                    agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: now } } } });
                return [session.id, buildSessionListRenderableFromSession(session)];
            }));
            storage.setState({ artifactsLoaded: true, sessionListRowsByServerId: { 'server-a': waiting },
                ordinarySessionListMembershipByServerId: { 'server-a': Object.keys(waiting) } });
        });
        expect(screen.findByTestId('pending-navigation-phone')).toBeNull();
        expect(scrolls()).toBe(false);
        await setWaiting(5);
        expect(screen.findByTestId('pending-navigation-phone-count')?.props.children).toBe('5');
        expect(scrolls()).toBe(true);
        await setWaiting(0);
        expect(screen.findByTestId('pending-navigation-phone')).toBeNull();
        expect(scrolls()).toBe(false);
    });

    it('shows a tool opened from More as a tab just before More, which stays More', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        windowState.width = 390;
        const screen = await renderScreen(
            <MountedSessionCockpitTabBar sessionId="sess_1" activeSurface="services" terminalTabAvailable={true}
                openDetailsTabCount={0} onSurfacePress={() => {}} />,
        );
        const more = screen.findHostByTestId('session-cockpit-tab-more');
        expect(more?.props.accessibilityLabel).toBe('en:common.more');
        expect(more?.props.accessibilityState?.selected ?? false).toBe(false);
        expect(screen.findHostByTestId('session-cockpit-tab-services')?.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
        const tabs = screen.findAll((node) => typeof node.type === 'string' && /^session-cockpit-tab-[a-z]+$/.test(node.props.testID ?? ''))
            .map((node) => node.props.testID as string).filter((id) => id !== 'session-cockpit-tab-more');
        expect([...new Set(tabs)].at(-1)).toBe('session-cockpit-tab-services');
    });

    it('lists what is on the bar under Pinned in More, after what is behind it, with its pin to take it off', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        windowState.width = 390;
        const screen = await renderScreen(
            <MountedSessionCockpitTabBar sessionId="sess_1" activeSurface="chat" terminalTabAvailable={true}
                openDetailsTabCount={0} onSurfacePress={() => {}} />,
        );
        const menu = await openMore(screen, 'session');
        const items = menu.props.items as readonly Record<string, unknown>[];
        const pinnedRows = items.filter((item) => item.category === 'pinned').map((item) => item.id);
        expect(pinnedRows).toEqual(['companion', 'browse', 'git']);
        expect(menu.props.categoryTitles).toEqual({ pinned: 'en:phoneNav.bar.pinnedSection' });
        const ids = items.map((item) => item.id);
        expect(ids.indexOf('git')).toBeGreaterThan(ids.indexOf('services'));
        expect(ids.at(-1)).toBe('customize');
        expect(screen.findHostByTestId('session-cockpit-pin:git')?.props.accessibilityState?.checked).toBe(true);
    });

    it('discovers admitted plugin tabs in More and puts a pinned one on the bar', async () => {
        const placement = createMobilePluginPlacement();
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const renderBar = () => (
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                pluginPlacements={[placement]}
                onSurfacePress={() => {}}
            />
        );
        const screen = await renderScreen(renderBar());

        const menu = await openMore(screen, 'session');
        expect(menu.props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'plugin:acme.review:review-panel', title: 'Review' }),
        ]));
        expect(screen.findHostByTestId('session-cockpit-tab-plugin:acme.review:review-panel')).toBeNull();

        cockpitPinsState.value = ['browse', 'plugin:acme.review:review-panel'];
        await screen.update(renderBar());

        expect(screen.findHostByTestId('session-cockpit-tab-plugin:acme.review:review-panel')).toBeTruthy();
    });

    it('renders plugin pinning as a focusable Android-minimum effective target with explicit toggle state', async () => {
        const { Platform } = await import('react-native');
        settingWrites.calls = [];
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });

        try {
            const placement = createMobilePluginPlacement();
            const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
            const onSurfacePress = vi.fn();
            const renderBar = () => (
                <MountedSessionCockpitTabBar
                    sessionId="sess_1"
                    activeSurface="chat"
                    terminalTabAvailable={false}
                    openDetailsTabCount={0}
                    pluginPlacements={[placement]}
                    onSurfacePress={onSurfacePress}
                />
            );
            const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
            const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'android', colorScheme: 'light' }}>{renderBar()}</HappierUiPlatformProvider>);
            await act(async () => { screen.tree.findByType(DropdownMenu).props.onOpenChange(true); });
            const pinTestID = 'session-cockpit-pin:plugin:acme.review:review-panel';
            const pin = screen.findHostByTestId(pinTestID);
            const minimumTargetSize = 48;
            expect(pin?.props).toEqual(expect.objectContaining({
                accessibilityRole: 'checkbox',
                accessibilityLabel: 'en:phoneNav.bar.keepOnBar',
                accessibilityState: expect.objectContaining({ checked: false }),
            }));
            // Drawn at the IconButton's design square; the 48dp Android target is its hit area.
            const targetFrame = flattenStyle(pin?.props.style);
            const area = await layoutHitArea(() => screen.findHostByTestId(pinTestID), { width: Number(targetFrame.width), height: Number(targetFrame.height) });
            expect(area.height).toBeGreaterThanOrEqual(minimumTargetSize);
            expect(area.width).toBeGreaterThanOrEqual(24);

            const stopPropagation = vi.fn();
            await act(async () => {
                pin?.props.onPress?.({ stopPropagation });
            });
            expect(stopPropagation).toHaveBeenCalledTimes(1);
            // The pin asks the declared Settings Action to store the placement, starting from the host defaults.
            await vi.waitFor(() => expect(settingWrites.calls).toEqual([{
                address: { anchor: 'appearance.navigationPlacements' },
                value: expect.objectContaining({
                    sessionTabBar: expect.objectContaining({
                        placements: expect.objectContaining({ 'plugin:acme.review:review-panel': 'pinned' }),
                    }),
                }),
            }]));
            expect(onSurfacePress).not.toHaveBeenCalled();

            await act(async () => {
                screen.findHostByTestId(pinTestID)?.props.onFocus?.();
            });
            expect(screen.findHostByTestId(`${pinTestID}-tooltip`)).not.toBeNull();
            await act(async () => { screen.findHostByTestId(pinTestID)?.props.onBlur?.(); });
            expect(screen.findHostByTestId(`${pinTestID}-tooltip`)).toBeNull();

            cockpitPinsState.value = ['plugin:acme.review:review-panel'];
            await screen.update(renderBar());
            // Pinned, it moves to the bar and leaves More (the shared More lists only what is behind it).
            expect(screen.findHostByTestId('session-cockpit-tab-plugin:acme.review:review-panel')).toBeTruthy();
            expect(screen.findHostByTestId(pinTestID)).toBeNull();
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });

    it('offers the transcript navigation surface as a session cockpit tab', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');
        const pressed: string[] = [];
        cockpitPinsState.value = ['navigation'];

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="navigation"
                terminalTabAvailable={false}
                openDetailsTabCount={0}
                onSurfacePress={(surface) => pressed.push(surface)}
            />,
        );

        const navigationTab = screen.findHostByTestId('session-cockpit-tab-navigation');
        expect(navigationTab?.props.role).toBe('tab');
        expect(navigationTab?.props.accessibilityLabel).toBe('en:session.transcriptNavigation.title');
        expect(navigationTab?.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));

        await act(async () => {
            navigationTab?.props.onPress();
        });
        await flushHookEffects({ frames: 2 }); // the press reaches its owner after the pressed tab has painted

        expect(pressed).toEqual(['navigation']);
    });

    it('never offers the desktop-only agents tab as a session cockpit surface', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={true}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-agents')).toBeNull();
    });

    it('does not render a session cockpit active pill overlay', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="git"
                terminalTabAvailable={true}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-active-pill')).toBeNull();
    });

    it('does not render a project cockpit active pill overlay', async () => {
        const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');

        const screen = await renderScreen(
            <ProjectCockpitTabBar
                pages={await projectPages()}
                workspaceRefId="wr_1"
                activeSurface="terminal"
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('project-cockpit-active-pill')).toBeNull();
    });

    it('refreshes session tab labels when the language changes and the bar rerenders', async () => {
        translationPrefix = 'en';
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="chat"
                terminalTabAvailable={true}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.getTextContent()).toContain('en:common.files');

        translationPrefix = 'fr';
        await act(async () => {
            await screen.update(
                <MountedSessionCockpitTabBar
                    sessionId="sess_1"
                    activeSurface="chat"
                    terminalTabAvailable={true}
                    openDetailsTabCount={0}
                    onSurfacePress={() => {}}
                />,
            );
        });

        expect(screen.getTextContent()).toContain('fr:common.files');
        expect(screen.getTextContent()).toContain('fr:sessionBoard.companion.title');
        expect(screen.getTextContent()).toContain('fr:session.rightPanel.tabs.git');
        expect(screen.getTextContent()).not.toContain('fr:common.details');
    });

    it('refreshes project page labels when the language changes and the bar rerenders', async () => {
        translationPrefix = 'en';
        const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');

        const screen = await renderScreen(
            <ProjectCockpitTabBar
                pages={await projectPages()}
                workspaceRefId="wr_1"
                activeSurface="overview"
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.getTextContent()).toContain('en:projects.pages.overview');

        translationPrefix = 'fr';
        await act(async () => {
            await screen.update(
                <ProjectCockpitTabBar
                    pages={await projectPages()}
                    workspaceRefId="wr_1"
                    activeSurface="overview"
                    onSurfacePress={() => {}}
                />,
            );
        });

        expect(screen.getTextContent()).toContain('fr:projects.pages.overview');
        expect(screen.getTextContent()).not.toContain('en:projects.pages.overview');
    });

    it('exposes the selected state on the active cockpit tab', async () => {
        const { SessionCockpitTabBar } = await import('./SessionCockpitTabBar');

        const screen = await renderScreen(
            <MountedSessionCockpitTabBar
                sessionId="sess_1"
                activeSurface="git"
                terminalTabAvailable={true}
                openDetailsTabCount={0}
                onSurfacePress={() => {}}
            />,
        );

        expect(screen.findHostByTestId('session-cockpit-tab-git')?.props.role).toBe('tab');
        expect(screen.findHostByTestId('session-cockpit-tab-git')?.props.accessibilityLabel).toBe('en:session.rightPanel.tabs.git');
        expect(screen.findHostByTestId('session-cockpit-tab-browse')?.props.accessibilityLabel).toBe('en:common.files');
        expect(screen.findHostByTestId('session-cockpit-tab-git')?.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
        expect(screen.findHostByTestId('session-cockpit-tab-browse')?.props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));
    }, 120_000);
it('projects addressed Discussion phone choices without reading shared desktop companion choices', async () => {
    const { DiscussionCockpitTabBar } = await import('./DiscussionCockpitTabBar');
    surfacePlacementsState.value = { workspaceRail: { orderedIds: [], placements: { discussionParticipants: 'hidden' } },
        detailPages: { discussion: { phone: { items: { orderedIds: [], placements: { discussionAgents: 'hidden', discussionDetails: 'overflow' } } } } } };
    const selected: string[] = [];
    const screen = await renderScreen(<DiscussionCockpitTabBar discussionId="thread" activeSurface="chat"
        onSurfacePress={surface => selected.push(surface)} />);
    expect(screen.findHostByTestId('discussion-cockpit-tab-chat')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-cockpit-tab-participants')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-cockpit-tab-agents')).toBeNull();
    expect(screen.findHostByTestId('discussion-cockpit-tab-details')).toBeNull();
    expect((await openMore(screen, 'discussion')).props.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'discussionDetails' }),
    ]));
    await act(async () => { screen.tree.findByType(DropdownMenu).props.onSelect('discussionDetails'); });
    expect(selected).toEqual(['details']);
    expect(surfacePlacementsState.value.workspaceRail?.placements).toEqual({ discussionParticipants: 'hidden' });
    await screen.unmount();
});
// One bar rule (owner 11-06): Bar items that do not fit scroll; nothing moves to More on its own, and
// items placed in More stay there. Every detail bar takes it from the shared presentation.
it('scrolls a Project bar whose pinned pages do not fit, and keeps More to what was placed there', async () => {
    // Icon bar: with names on, only the measured names say what fits (phoneBarLabels.webLayout.real).
    labelSettingsState.show = false;
    const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');
    const { useCockpitBarScrolls } = await import('./cockpitBarScrollState');
    const observed: boolean[] = [];
    const Probe = () => { observed.push(useCockpitBarScrolls()); return null; };
    const pages = ['overview', 'code', 'changes', 'scripts', 'services', 'context'];
    const bar = async () => <>
        <ProjectCockpitTabBar pages={await projectPages()} workspaceRefId="workspace-a" activeSurface="overview"
            terminalTabAvailable={true} onSurfacePress={() => {}} />
        <Probe />
    </>;
    windowState.width = 300;
    const narrow = await renderScreen(await bar());
    expect(pages.filter(page => narrow.findHostByTestId(`project-cockpit-tab-${page}`) === null)).toEqual([]);
    expect(narrow.tree.findAllByType('GestureHandlerScrollView' as never)).toHaveLength(1);
    const behindMore = (await openMore(narrow, 'project')).props.items.filter((item: { category?: string }) => item.category !== 'pinned').map((item: { id: string }) => item.id);
    expect(behindMore.filter((id: string) => pages.includes(id))).toEqual([]);
    expect(observed.at(-1)).toBe(true);
    await narrow.unmount();

    windowState.width = 800;
    const wide = await renderScreen(await bar());
    expect(wide.tree.findAllByType('GestureHandlerScrollView' as never)).toHaveLength(0);
    expect(pages.filter(page => wide.findHostByTestId(`project-cockpit-tab-${page}`) === null)).toEqual([]);
    expect(observed.at(-1)).toBe(false);
    await wide.unmount();
});
// TL-E / UI refinements 11-07: long-pressing a tab opens the one placement menu, for every bar.
it('opens the placement menu from a long-pressed Project tab and writes the choice', async () => {
    const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');
    const screen = await renderScreen(<ProjectCockpitTabBar pages={await projectPages()} workspaceRefId="workspace-a"
        activeSurface="overview" terminalTabAvailable={true} onSurfacePress={() => {}} />);
    const tabMenu = () => screen.tree.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'project-cockpit-tab-menu');
    expect(tabMenu()).toBeUndefined();
    await act(async () => { screen.findHostByTestId('project-cockpit-tab-code')?.props.onLongPress(); });
    expect(tabMenu()?.props.open).toBe(true);
    expect(tabMenu()?.props.items.map((item: { id: string }) => item.id)).toEqual(['pinned', 'overflow', 'hidden', 'customize']);
    await act(async () => { await tabMenu()?.props.onSelect('overflow'); });
    expect(JSON.stringify(settingWrites.calls.at(-1)?.value)).toContain('"code":"overflow"');
    expect(tabMenu()).toBeUndefined();
    // The Project's primary page cannot leave the bar: its menu only offers Customize.
    await act(async () => { screen.findHostByTestId('project-cockpit-tab-overview')?.props.onLongPress(); });
    expect(tabMenu()?.props.items.map((item: { id: string }) => item.id)).toEqual(['customize']);
    await screen.unmount();
});
// FIN N4: inside a page's own bottom bar a phone bar folds to its More, and nothing it showed is lost.
it('folds a phone bar to one More that lists every item, showing the selected one', async () => {
    const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');
    const { CockpitBarFoldedContext } = await import('../pageBarChromeFold');
    const screen = await renderScreen(<CockpitBarFoldedContext.Provider value={true}>
        <ProjectCockpitTabBar pages={await projectPages()} workspaceRefId="workspace-a"
            activeSurface="code" terminalTabAvailable={true} onSurfacePress={() => {}} />
    </CockpitBarFoldedContext.Provider>);
    expect(screen.findHostByTestId('project-cockpit-tab-code')).toBeNull();
    expect(screen.findHostByTestId('project-cockpit-tab-more')?.props.accessibilityLabel).toContain('code');
    const items = (await openMore(screen, 'project')).props.items.map((item: { id: string }) => item.id);
    expect(items).toEqual(expect.arrayContaining(['overview', 'code', 'changes', 'scripts', 'services', 'context', 'customize']));
    await screen.unmount();
});
it('leaves the open page to the tabs on top, so the folded More does not repeat it', async () => {
    const { ProjectCockpitTabBar } = await import('./ProjectCockpitTabBar');
    const { CockpitBarFoldedContext } = await import('../pageBarChromeFold');
    surfacePlacementsState.value = { pageTabs: { project: 'top' } };
    const screen = await renderScreen(<CockpitBarFoldedContext.Provider value={true}>
        <ProjectCockpitTabBar pages={await projectPages()} workspaceRefId="workspace-a"
            activeSurface="code" terminalTabAvailable={true} onSurfacePress={() => {}} />
    </CockpitBarFoldedContext.Provider>);
    expect(screen.findHostByTestId('project-cockpit-tab-more')?.props.accessibilityLabel).not.toContain('code');
    await screen.unmount();
});
it('keeps every pinned Discussion entry on a narrow bar, scrolling, beside one permanent More', async () => {
    const { DiscussionCockpitTabBar } = await import('./DiscussionCockpitTabBar');
    windowState.width = 260;
    const props = { discussionId: 'thread', activeSurface: 'details' as const, onSurfacePress: vi.fn() };
    const screen = await renderScreen(<DiscussionCockpitTabBar {...props} />);
    expect(screen.findHostByTestId('discussion-cockpit-tab-chat')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-cockpit-tab-details')).not.toBeNull();
    expect(screen.tree.findAllByType('GestureHandlerScrollView' as never)).toHaveLength(1);
    expect(screen.root.findAll(node => typeof node.type === 'string' && node.props.testID === 'discussion-cockpit-tab-more')).toHaveLength(1);
    expect((await openMore(screen, 'discussion')).props.items.filter((item: { category?: string }) => item.category !== 'pinned')
        .map((item: { id: string }) => item.id)).not.toContain('discussionDetails');
    await screen.unmount();
});
it('keeps Discussion Chat in its bottom slot without a page strip when Top has only Chat', async () => {
    const { DiscussionCockpitTabBar, useDiscussionPhoneNavigation } = await import('./DiscussionCockpitTabBar');
    surfacePlacementsState.value = { pageTabs: { discussion: 'top' } };
    const props = { discussionId: 'thread', activeSurface: 'chat' as const, onSurfacePress: vi.fn() };
    let topPageIds: readonly string[] = [];
    function DiscussionPhone() {
        topPageIds = useDiscussionPhoneNavigation(props).topPages.map(item => item.id);
        return <DiscussionCockpitTabBar {...props} />;
    }
    const screen = await renderScreen(<DiscussionPhone />);
    expect(topPageIds).toEqual([]);
    expect(screen.findHostByTestId('discussion-cockpit-tab-chat')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-cockpit-tab-participants')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-cockpit-tab-agents')).not.toBeNull();
    expect(screen.findHostByTestId('discussion-cockpit-tab-details')).not.toBeNull();
    expect(screen.root.findAll(node => typeof node.type === 'string' && node.props.testID === 'discussion-cockpit-tab-more')).toHaveLength(1);
    await screen.unmount();
});

});
