import { ActivityPersonalSessionMembershipProvider } from '@/activity/source/activityPersonalSessionMembership';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    collectHostText,
    createSessionFixture,
    invokeTestInstanceHandler,
    renderScreen as renderAppScreen,
    standardCleanup,
} from '@/dev/testkit';
import { resolveBuiltInPetPackage } from '@/components/pets/builtIns/builtInPetRegistry';
import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Settings } from '@/sync/domains/settings/settings';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { getPersistenceStorage, getPersistenceStorageWebKey } from '@/sync/domains/state/persistenceStorage';
import type { DesktopPetOverlaySyncPayload } from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';
import { petActivityDismissalsState } from '@/sync/domains/state/onboardingUiState';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync, isConcurrentOrdinarySessionListHome } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let homeA = '';
let homeB = '';
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

type PetAppShellCompanionTestState = {
    account: {
        petsEnabled: boolean;
        petsDesktopOverlayDefaultEnabled?: boolean;
        petsSelectedPetRef: Settings['petsSelectedPetRef'];
    };
    local: {
        petsEnabledOverride: LocalSettings['petsEnabledOverride'];
        petsSelectedPetOverride: LocalSettings['petsSelectedPetOverride'];
        petsCompanionSizeScale: number;
        activitySurfacePrivacyMode?: LocalSettings['activitySurfacePrivacyMode'];
    };
};

const platformState = vi.hoisted(() => ({
    os: 'web',
    tauri: false,
}));
const featureState = vi.hoisted(() => ({
    companion: { state: 'enabled' },
    sync: { state: 'disabled' },
}));
const settingsState = vi.hoisted((): PetAppShellCompanionTestState => ({
    account: {
        petsEnabled: false,
        petsSelectedPetRef: { kind: 'builtIn', petId: 'milo' },
    },
    local: {
        petsEnabledOverride: 'inherit',
        petsSelectedPetOverride: { kind: 'inherit' },
        petsCompanionSizeScale: 1,
    },
}));
const executePetCompanionActionSpy = vi.hoisted(() => vi.fn(async () => ({ ok: true, result: { status: 'accepted', localId: 'reply-1' } })));
const reducedMotionState = vi.hoisted(() => ({ enabled: false }));
const activityState = vi.hoisted(() => ({
    sessions: [] as Session[],
}));
const activitySourceState = vi.hoisted(() => ({
    source: {
        isDataReady: true,
        sessionsById: {},
        sessionListRowsByServerId: {},
        ordinarySessionListMembershipByServerId: {},
        sessionListIndexByServerId: {},
        concurrentSessionListCacheByServerId: {},
        serverProfilesById: {},
        activeServer: null,
    } as ActivityAttentionSource,
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    return style && typeof style === 'object' ? { ...style } as Record<string, unknown> : {};
}

/** The atlas offset behind the sprite's window (the image's positioned parent). */
function spriteTransform(screen: Awaited<ReturnType<typeof renderScreen>>) {
    return flattenStyle(screen.root.findAllByType('Image')[0]?.parent?.props.style).transform;
}

function closestMascot(selector: string): object | null {
    return selector.includes('data-pet-mascot') ? {} : null;
}

function enableAccountPetsForTest(petId = 'milo') {
    settingsState.account = {
        petsEnabled: true,
        petsSelectedPetRef: { kind: 'builtIn', petId },
    };
}

const initialStorageState = storage.getState();
let visibilityState: DocumentVisibilityState = 'visible';
const browserDocument = Object.defineProperty(new EventTarget(), 'visibilityState', {
    get: () => visibilityState,
});

function applyFixtureState() {
    const source = activitySourceState.source;
    storage.setState({
        settings: { ...settingsDefaults, ...settingsState.account },
        localSettings: { ...localSettingsDefaults, ...settingsState.local },
        isDataReady: source.isDataReady, sessions: source.sessionsById,
        sessionMessages: {}, sessionPending: {},
        sessionListRowsByServerId: source.sessionListRowsByServerId,
        ordinarySessionListMembershipByServerId: source.ordinarySessionListMembershipByServerId,
        sessionListIndexByServerId: Object.fromEntries(Object.entries(source.sessionListIndexByServerId).map(([id, rows]) => [id, rows ? [...rows] : rows])),
        concurrentSessionListCacheByServerId: source.concurrentSessionListCacheByServerId,
    });
}

async function renderScreen(element: React.ReactElement) {
    applyFixtureState();
    const screen = await renderAppScreen(<ActivityPersonalSessionMembershipProvider enabled={false}>{element}</ActivityPersonalSessionMembershipProvider>);
    return {
        ...screen,
        update: async (next: React.ReactElement) => {
            await act(async () => { applyFixtureState(); });
            await screen.update(<ActivityPersonalSessionMembershipProvider enabled={false}>{next}</ActivityPersonalSessionMembershipProvider>);
        },
    };
}

function createActivitySource(sessions: readonly Session[]): ActivityAttentionSource {
    return {
        isDataReady: true,
        sessionsById: Object.fromEntries(sessions.map((session) => [session.id, session])),
        sessionListRowsByServerId: {
            [homeA]: Object.fromEntries(
                sessions.map((session) => [session.id, buildSessionListRenderableFromSession(session)]),
            ),
        },
        ordinarySessionListMembershipByServerId: {
            [homeA]: sessions.map((session) => session.id),
        },
        sessionListIndexByServerId: {
            [homeA]: sessions.map((session) => ({
                type: 'session' as const,
                sessionId: session.id,
                serverId: homeA,
                serverName: 'Server A',
            })),
        },
        concurrentSessionListCacheByServerId: {},
        serverProfilesById: {
            [homeA]: {
                id: homeA,
                name: 'Server A',
                serverUrl: 'https://a.example.test',
                createdAt: 1,
                updatedAt: 1,
                lastUsedAt: 1,
                source: 'manual',
            },
        },
        activeServer: null,
    };
}

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        Platform: {
            ...actual.Platform,
            get OS() {
                return platformState.os;
            },
        },
    };
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const petOverlayNativeInvoke = vi.hoisted(() => vi.fn(async (_command: string, _args?: { payload: DesktopPetOverlaySyncPayload }) => {}));

vi.mock('@/utils/platform/desktopHost', async original => ({
    ...await original<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => platformState.tauri,
    useDesktopHostRoleAvailability: (role: string) => role === 'pet' && platformState.tauri ? { kind: 'available' } : null,
    requireDesktopHostRole: async () => {},
    invokeDesktopHost: petOverlayNativeInvoke,
    listenDesktopHostEvent: async () => () => {},
}));

vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => reducedMotionState.enabled);
});


vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: (featureId: string) => {
        if (featureId === 'pets.companion') return featureState.companion;
        if (featureId === 'pets.sync') return featureState.sync;
        return { state: 'disabled' };
    },
}));

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({
        execute: executePetCompanionActionSpy,
    }),
}));

describe('PetAppShellCompanionMount', () => {
    beforeEach(async () => {
        vi.stubGlobal('document', browserDocument);
        await homes.reset();
        homeA = await homes.addHome({ name: 'Home A', serverUrl: 'https://home-a.example.test', accountId: 'owner-a', currentAccount: true });
        homeB = await homes.addHome({ name: 'Home B', serverUrl: 'https://home-b.example.test', accountId: 'owner-b', active: false });
        homes.answer(homeA, '/v2/account/session-delivery-mutes', { body: { scopes: [] } });
        homes.answer(homeB, '/v2/account/session-delivery-mutes', { body: { scopes: [] } });
        await loadSyncSingletonForTests();
        connection = await restoreServerAccountForTest({ serverUrl: 'https://home-a.example.test', accountId: 'owner-a', additionalRequestOrigins: ['https://home-b.example.test'], request: homes.request });
        saveAccountSettings({ serverId: homeA, accountId: 'owner-a' }, settingsParse({}), 1);
        saveAccountSettings({ serverId: homeB, accountId: 'owner-b' }, settingsParse({}), 1);
        await homes.selectHomes([homeA, homeB]);
        startConcurrentSessionCacheSync();
        await vi.waitFor(() => expect(isConcurrentOrdinarySessionListHome(homeB)).toBe(true));
    });

    afterEach(async () => {
        await standardCleanup();
        visibilityState = 'visible';
        browserDocument.dispatchEvent(new Event('visibilitychange'));
        vi.useRealTimers();
        stopConcurrentSessionCacheSync();
        await connection?.dispose();
        connection = undefined;
        await homes.reset();
        vi.restoreAllMocks();
        vi.useRealTimers();
        standardCleanup();
        petActivityDismissalsState.set('tray', []);
        storage.setState(initialStorageState, true);
        platformState.os = 'web';
        platformState.tauri = false;
        featureState.companion = { state: 'enabled' };
        featureState.sync = { state: 'disabled' };
        settingsState.account = {
            petsEnabled: false,
            petsSelectedPetRef: { kind: 'builtIn', petId: 'milo' },
        };
        settingsState.local = {
            petsEnabledOverride: 'inherit',
            petsSelectedPetOverride: { kind: 'inherit' },
            petsCompanionSizeScale: 1,
        };
        reducedMotionState.enabled = false;
        activityState.sessions = [];
        activitySourceState.source = createActivitySource([]);
        petOverlayNativeInvoke.mockClear();
        executePetCompanionActionSpy.mockClear();
        vi.unstubAllGlobals();
    });

    it('shows admitted Home activity and never discloses the other Home restriction', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(12_000);
        enableAccountPetsForTest();
        saveAccountSettings({ serverId: homeB, accountId: 'owner-b' }, settingsParse({
            attentionDeliveryPolicyV1: { channels: { desktop_overlay: { enabled: false } } },
        }), 2);
        const allowed = createSessionFixture({ id: 'allowed-ask', serverId: homeA, active: true, activeAt: 12_000,
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: 12_000,
            metadata: { name: 'Allowed title', path: '/allowed', host: 'allowed-machine' } });
        const restricted = createSessionFixture({ id: 'restricted-ask', serverId: homeB, active: true, activeAt: 12_000,
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: 12_000,
            metadata: { name: 'Prohibited title', path: '/private', host: 'private-machine' } });
        activitySourceState.source = {
            ...createActivitySource([allowed]),
            sessionsById: { [allowed.id]: allowed, [restricted.id]: restricted },
            sessionListRowsByServerId: { [homeA]: { [allowed.id]: buildSessionListRenderableFromSession(allowed) },
                [homeB]: { [restricted.id]: buildSessionListRenderableFromSession(restricted) } },
            ordinarySessionListMembershipByServerId: { [homeA]: [allowed.id], [homeB]: [restricted.id] },
            sessionListIndexByServerId: { [homeA]: [{ type: 'session', sessionId: allowed.id, serverId: homeA }],
                [homeB]: [{ type: 'session', sessionId: restricted.id, serverId: homeB }] },
        };
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');
        const screen = await renderScreen(<PetAppShellCompanionMount />);
        await vi.waitFor(() => expect(screen.findByTestId('desktop-pet-overlay-tray-item-allowed-ask')).toBeTruthy());
        expect(screen.findByTestId('desktop-pet-overlay-tray-item-restricted-ask')).toBeNull();
        expect(JSON.stringify(screen.tree)).not.toContain('Prohibited title');
        await act(async () => {
            saveAccountSettings({ serverId: homeB, accountId: 'owner-b' }, settingsParse({}), 3);
        });
        await vi.waitFor(() => expect(screen.findByTestId('desktop-pet-overlay-tray-item-restricted-ask')).toBeTruthy());
    });

    it('updates the native pet payload after a dismissal in the other window and shows a fresh Ask', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(12_000);
        enableAccountPetsForTest();
        settingsState.account.petsDesktopOverlayDefaultEnabled = true;
        platformState.tauri = true;
        const browser = Object.assign(new EventTarget(), { localStorage: {}, location: { href: 'https://app.test/' } });
        vi.stubGlobal('window', browser);
        const ask = (observedAt: number) => createSessionFixture({ id: 'dismissed-ask', serverId: homeA, active: true,
            activeAt: observedAt, pendingPermissionRequestCount: 1, pendingRequestObservedAt: observedAt });
        activitySourceState.source = createActivitySource([ask(11_000)]);
        const { DesktopPetOverlayRuntimeMount } = await import('./DesktopPetOverlayRuntimeMount');
        const screen = await renderScreen(<DesktopPetOverlayRuntimeMount />);
        const payload = () => petOverlayNativeInvoke.mock.calls.filter(([command]) => command === 'sync_desktop_pet_overlay_state').at(-1)?.[1]?.payload;
        await vi.waitFor(() => expect(payload()?.activity.trayItems).toHaveLength(1));
        const firstAsk = payload()!.activity.trayItems[0];
        expect(firstAsk.sessionId).toBe('dismissed-ask');

        await act(async () => {
            const key = 'ui-state:pet-activity-dismissals-v1:tray';
            getPersistenceStorage().set(key, JSON.stringify([firstAsk.dismissKey]));
            browser.dispatchEvent(Object.assign(new Event('storage'), {
                key: getPersistenceStorageWebKey(key), storageArea: browser.localStorage,
            }));
        });
        expect(payload()).toMatchObject({ expanded: false, activity: { trayItems: [] } });
        activitySourceState.source = createActivitySource([ask(12_000)]);
        await screen.update(<DesktopPetOverlayRuntimeMount />);
        await vi.waitFor(() => expect(payload()).toMatchObject({ expanded: true, activity: { trayItems: [{
            sessionId: 'dismissed-ask',
        }] } }));
        expect(payload()?.activity.trayItems[0]?.dismissKey).not.toBe(firstAsk.dismissKey);
    });

    it('does not render from default account settings while the companion feature gate is enabled', async () => {
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        expect(screen.findByTestId('pet-app-shell-companion-root')).toBeNull();
    });

    it('renders the selected built-in pet in the ordinary web app shell', async () => {
        enableAccountPetsForTest();
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        expect(screen.findByTestId('pet-app-shell-companion-root')).not.toBeNull();
        const rootStyle = flattenStyle(screen.findByTestId('pet-app-shell-companion-root')?.props.style);
        expect(rootStyle.position).toBe('fixed');
        expect(rootStyle.zIndex).toBeGreaterThan(100);
        const sprite = screen.findByTestId('pet-app-shell-companion-sprite');
        expect(sprite?.props['data-pet-state']).toBe('idle');
    });

    it.each([
        { devicePrivacy: 'title_only', namesSession: true },
        { devicePrivacy: 'status_only', namesSession: false },
    ] as const)('names the Session in its activity bubble as this device allows ($devicePrivacy), not by the notification default', async ({ devicePrivacy, namesSession }) => {
        enableAccountPetsForTest();
        settingsState.local = { ...settingsState.local, activitySurfacePrivacyMode: devicePrivacy };
        vi.spyOn(Date, 'now').mockReturnValue(3_000);
        activityState.sessions = [
            createSessionFixture({
                id: 'session-needs-user',
                serverId: homeA,
                active: true,
                seq: 2,
                createdAt: 1_000,
                updatedAt: 2_000,
                activeAt: 2_000,
                lastViewedSessionSeq: 0,
                pendingPermissionRequestCount: 1,
                pendingUserActionRequestCount: 0,
                thinking: true,
                thinkingAt: 2_000,
            }),
        ];
        activitySourceState.source = createActivitySource(activityState.sessions);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        expect(screen.findByTestId('desktop-pet-overlay-tray')).toBeTruthy();
        expect(screen.findByTestId('desktop-pet-overlay-tray-item-session-needs-user')).toBeTruthy();
        const bubbleText = collectHostText(screen.tree);
        expect(bubbleText).toContainEqual(expect.stringContaining('Home A'));
        expect(bubbleText.includes('project')).toBe(namesSession);
    });

    it('offers opening, dismissing and replying as buttons beside each other, never one inside another', async () => {
        enableAccountPetsForTest();
        vi.spyOn(Date, 'now').mockReturnValue(3_000);
        activityState.sessions = [
            createSessionFixture({
                id: 'session-buttons',
                serverId: homeA,
                active: true,
                pendingPermissionRequestCount: 1,
                pendingRequestObservedAt: 2_000,
                updatedAt: 2_000,
                activeAt: 2_000,
            }),
        ];
        activitySourceState.source = createActivitySource(activityState.sessions);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);
        const isButton = (node: { props: Record<string, unknown> }) => node.props.accessibilityRole === 'button';
        const open = screen.findByTestId('desktop-pet-overlay-tray-item-session-buttons')!;
        expect(isButton(open)).toBe(true);
        for (const name of ['dismiss', 'reply-action']) {
            const button = screen.findByTestId(`desktop-pet-overlay-tray-${name}-session-buttons`)!;
            for (let parent = button.parent; parent; parent = parent.parent) {
                if (parent.props.testID !== button.props.testID) expect(isButton(parent)).toBe(false);
            }
        }
    });

    it('persists dismissed web app-shell activity bubbles by dismiss key', async () => {
        enableAccountPetsForTest();
        vi.spyOn(Date, 'now').mockReturnValue(3_000);
        activityState.sessions = [
            createSessionFixture({
                id: 'session-dismiss-web',
                serverId: homeA,
                active: true,
                pendingPermissionRequestCount: 1,
                pendingRequestObservedAt: 2_000,
                updatedAt: 2_000,
                activeAt: 2_000,
            }),
        ];
        activitySourceState.source = createActivitySource(activityState.sessions);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);
        await act(async () => {
            invokeTestInstanceHandler(
                screen.findByTestId('desktop-pet-overlay-tray-dismiss-session-dismiss-web'),
                'onPress',
                { stopPropagation: vi.fn() },
            );
        });

        expect(screen.findByTestId('desktop-pet-overlay-tray-item-session-dismiss-web')).toBeNull();
        expect(petActivityDismissalsState.read('tray')).toEqual(
            expect.arrayContaining([
                expect.stringContaining('session-dismiss-web'),
            ]),
        );
    });

    it('opens and replies to a secondary-Home activity item with its exact Home context', async () => {
        enableAccountPetsForTest();
        vi.spyOn(Date, 'now').mockReturnValue(12_000);
        const activeHomeSession = createSessionFixture({
            id: 'duplicate-session',
            serverId: homeA,
            active: true,
            updatedAt: 10_000,
            activeAt: 10_000,
        });
        const secondaryHomeSession = createSessionFixture({
            id: 'duplicate-session',
            serverId: homeB,
            active: true,
            pendingPermissionRequestCount: 1,
            pendingRequestObservedAt: 11_000,
            updatedAt: 11_000,
            activeAt: 11_000,
        });
        activityState.sessions = [activeHomeSession];
        activitySourceState.source = {
            ...createActivitySource([activeHomeSession]),
            sessionsById: {
                [secondaryHomeSession.id]: secondaryHomeSession,
            },
            sessionListRowsByServerId: {
                [homeA]: {
                    [activeHomeSession.id]: buildSessionListRenderableFromSession(activeHomeSession),
                },
                [homeB]: {
                    [secondaryHomeSession.id]: buildSessionListRenderableFromSession(secondaryHomeSession),
                },
            },
            ordinarySessionListMembershipByServerId: {
                [homeA]: [activeHomeSession.id],
                [homeB]: [secondaryHomeSession.id],
            },
            sessionListIndexByServerId: {
                [homeA]: [{
                    type: 'session',
                    sessionId: activeHomeSession.id,
                    serverId: homeA,
                    serverName: 'Home A',
                }],
                [homeB]: [{
                    type: 'session',
                    sessionId: secondaryHomeSession.id,
                    serverId: homeB,
                    serverName: 'Home B',
                }],
            },
            activeServer: {
                serverId: homeA,
                serverUrl: 'https://home-a.example.test',
                generation: 1,
            },
        };
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');
        const screen = await renderScreen(<PetAppShellCompanionMount />);

        await vi.waitFor(() => expect(screen.findByTestId('desktop-pet-overlay-tray-item-duplicate-session')).toBeTruthy());
        await screen.pressByTestIdAsync('desktop-pet-overlay-tray-item-duplicate-session');

        expect(executePetCompanionActionSpy).toHaveBeenCalledWith(
            'session.open',
            { sessionId: 'duplicate-session' },
            { defaultSessionId: 'duplicate-session', serverId: homeB },
        );
        executePetCompanionActionSpy.mockClear();

        await screen.pressByTestIdAsync('desktop-pet-overlay-tray-reply-action-duplicate-session');
        await act(async () => {
            invokeTestInstanceHandler(
                screen.findByTestId('desktop-pet-overlay-tray-reply-input-duplicate-session'),
                'onChangeText',
                '  Reply to Home B  ',
            );
        });
        await screen.pressByTestIdAsync('desktop-pet-overlay-tray-reply-send-duplicate-session');

        expect(executePetCompanionActionSpy).toHaveBeenCalledWith(
            'session.message.send',
            { sessionId: 'duplicate-session', message: 'Reply to Home B' },
            { defaultSessionId: 'duplicate-session', serverId: homeB },
        );
        expect(screen.findByTestId('desktop-pet-overlay-tray-reply-input-duplicate-session')?.props.value).toBe('');
    });

    it('updates the rendered built-in pet when the selected pet changes', async () => {
        enableAccountPetsForTest();
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        expect(screen.root.findAllByType('Image')[0]?.props.source).toBe(
            resolveBuiltInPetPackage('milo').spritesheetSource,
        );

        settingsState.account = {
            petsEnabled: true,
            petsSelectedPetRef: { kind: 'builtIn', petId: 'fury' },
        };

        await screen.update(<PetAppShellCompanionMount />);

        expect(screen.root.findAllByType('Image')[0]?.props.source).toBe(
            resolveBuiltInPetPackage('fury').spritesheetSource,
        );
    });

    it('keeps idle pets still between ambient actions', async () => {
        enableAccountPetsForTest();
        vi.useFakeTimers();
        vi.setSystemTime(0);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        expect(spriteTransform(screen)).toEqual([
            { translateX: 0 },
            { translateY: 0 },
        ]);

        await act(async () => {
            vi.advanceTimersByTime(300);
        });

        expect(spriteTransform(screen)).toEqual([
            { translateX: 0 },
            { translateY: 0 },
        ]);
    });

    it('plays a short ambient action after an idle delay', async () => {
        enableAccountPetsForTest();
        vi.useFakeTimers();
        vi.setSystemTime(0);
        const randomSpy = vi.spyOn(Math, 'random')
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        await act(async () => {
            vi.advanceTimersByTime(8_000);
        });

        expect(screen.findByTestId('pet-companion-state')?.props['data-pet-state']).toBe('waving');

        await act(async () => {
            vi.advanceTimersByTime(2_100);
        });

        expect(screen.findByTestId('pet-companion-state')?.props['data-pet-state']).toBe('idle');
        randomSpy.mockRestore();
    });

    it('holds the web companion still when the user prefers reduced motion', async () => {
        enableAccountPetsForTest();
        vi.useFakeTimers();
        vi.setSystemTime(0);
        reducedMotionState.enabled = true;
        const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        await act(async () => {
            vi.advanceTimersByTime(20_000);
        });

        expect(screen.findByTestId('pet-companion-state')?.props['data-pet-state']).toBe('idle');
        expect(spriteTransform(screen)).toEqual([
            { translateX: 0 },
            { translateY: 0 },
        ]);
        randomSpy.mockRestore();
    });

    it('stops the web companion frame loop while the document is hidden', async () => {
        enableAccountPetsForTest();
        vi.useFakeTimers();
        vi.setSystemTime(0);
        const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);
        await act(async () => {
            visibilityState = 'hidden';
            browserDocument.dispatchEvent(new Event('visibilitychange'));
        });
        await act(async () => {
            vi.advanceTimersByTime(20_000);
        });

        expect(screen.findByTestId('pet-companion-state')?.props['data-pet-state']).toBe('idle');
        expect(spriteTransform(screen)).toEqual([
            { translateX: 0 },
            { translateY: 0 },
        ]);
        randomSpy.mockRestore();
    });

    it('reacts to a tap with a bounded jumping animation', async () => {
        enableAccountPetsForTest();
        vi.useFakeTimers();
        vi.setSystemTime(0);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        await screen.pressByTestIdAsync('pet-app-shell-companion-hitbox');

        expect(screen.findByTestId('pet-companion-state')?.props['data-pet-state']).toBe('jumping');
        expect(screen.findByTestId('pet-app-shell-companion-sprite')?.props['data-pet-state']).toBe('jumping');

        await act(async () => {
            vi.advanceTimersByTime(980);
        });

        expect(screen.findByTestId('pet-companion-state')?.props['data-pet-state']).toBe('idle');
    });

    it('applies the local companion size scale to web app-shell dimensions and drag bounds', async () => {
        enableAccountPetsForTest();
        class TestPointerEvent extends Event {
            clientX: number;
            clientY: number;
            screenX: number;
            screenY: number;

            constructor(type: string, init: { clientX: number; clientY: number; screenX?: number; screenY?: number }) {
                super(type);
                this.clientX = init.clientX;
                this.clientY = init.clientY;
                this.screenX = init.screenX ?? init.clientX;
                this.screenY = init.screenY ?? init.clientY;
            }
        }
        settingsState.local = {
            ...settingsState.local,
            petsCompanionSizeScale: 1.5,
        };
        const fakeWindow = Object.assign(new EventTarget(), { innerWidth: 320, innerHeight: 260 });
        vi.stubGlobal('window', fakeWindow);
        vi.stubGlobal('PointerEvent', TestPointerEvent);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');
        const screen = await renderScreen(<PetAppShellCompanionMount />);

        const rootStyleBeforeDrag = flattenStyle(screen.findByTestId('pet-app-shell-companion-root')?.props.style);
        const spriteStyle = flattenStyle(screen.findByTestId('pet-app-shell-companion-sprite')?.props.style);

        expect(rootStyleBeforeDrag.width).toBeCloseTo(138, 4);
        expect(rootStyleBeforeDrag.height).toBeCloseTo(149.5, 4);
        expect(spriteStyle.width).toBeCloseTo(138, 4);
        expect(spriteStyle.height).toBeCloseTo(149.5, 4);

        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('pet-app-shell-companion-hitbox'), 'onPointerDown', {
                button: 0,
                clientX: 220,
                clientY: 180,
                screenX: 220,
                screenY: 180,
                target: { closest: closestMascot },
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            });
        });

        await act(async () => {
            fakeWindow.dispatchEvent(new TestPointerEvent('pointermove', {
                clientX: -200,
                clientY: -200,
                screenX: -200,
                screenY: -200,
            }));
        });

        const rootStyleAfterDrag = flattenStyle(screen.findByTestId('pet-app-shell-companion-root')?.props.style);
        expect(rootStyleAfterDrag.transform).toEqual([
            { translateX: -134 },
            { translateY: -62.5 },
        ]);
    });

    it('does not trigger the tap reaction after a web drag movement', async () => {
        enableAccountPetsForTest();
        vi.useFakeTimers();
        vi.setSystemTime(0);
        class TestPointerEvent extends Event {
            clientX: number;
            clientY: number;
            screenX: number;
            screenY: number;

            constructor(type: string, init: { clientX: number; clientY: number; screenX?: number; screenY?: number }) {
                super(type);
                this.clientX = init.clientX;
                this.clientY = init.clientY;
                this.screenX = init.screenX ?? init.clientX;
                this.screenY = init.screenY ?? init.clientY;
            }
        }
        const fakeWindow = Object.assign(new EventTarget(), { innerWidth: 320, innerHeight: 260 });
        vi.stubGlobal('window', fakeWindow);
        vi.stubGlobal('PointerEvent', TestPointerEvent);
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');
        const screen = await renderScreen(<PetAppShellCompanionMount />);
        const hitbox = screen.findByTestId('pet-app-shell-companion-hitbox');

        await act(async () => {
            invokeTestInstanceHandler(hitbox, 'onPointerDown', {
                button: 0,
                clientX: 220,
                clientY: 180,
                screenX: 220,
                screenY: 180,
                target: { closest: closestMascot },
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            });
        });

        await act(async () => {
            fakeWindow.dispatchEvent(new TestPointerEvent('pointermove', {
                clientX: 180,
                clientY: 180,
            }));
            fakeWindow.dispatchEvent(new TestPointerEvent('pointerup', {
                clientX: 180,
                clientY: 180,
            }));
        });

        await act(async () => {
            invokeTestInstanceHandler(hitbox, 'onPress', {
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            });
        });

        expect(screen.findByTestId('pet-companion-state')?.props['data-pet-state']).not.toBe('jumping');
    });

    it('does not duplicate the Tauri desktop overlay', async () => {
        enableAccountPetsForTest();
        platformState.tauri = true;
        const { PetAppShellCompanionMount } = await import('./PetAppShellCompanionMount');

        const screen = await renderScreen(<PetAppShellCompanionMount />);

        expect(screen.findByTestId('pet-app-shell-companion-root')).toBeNull();
    });
});
