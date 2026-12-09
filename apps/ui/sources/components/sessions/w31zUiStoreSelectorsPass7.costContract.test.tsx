import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createInlinePopoverModuleMock } from '@/dev/testkit/mocks/popover';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';

const routeParamsState = vi.hoisted(() => ({
    params: { id: 'sess-w31z-1', serverId: 'w31z-home-a' } as Record<string, string | undefined>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/session/sess-w31z-1/permissions' }).module;
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover', async (importOriginal) => createInlinePopoverModuleMock(importOriginal));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/components/appShell/workspace/destinationRoute', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>();
    return {
        ...actual,
        useLocalSearchParams: () => routeParamsState.params,
        usePathname: () => '/session/sess-perm-1/permissions',
        useNavigation: () => ({ canGoBack: () => false }),
        useRouter: () => ({ back: vi.fn(), replace: vi.fn(), push: vi.fn() }),
    };
});
vi.mock('@/hooks/session/useHydrateSessionForRoute', () => ({
    useHydrateSessionForRoute: () => ({ kind: 'ready' }),
}));
vi.mock('@/components/sessions/permissions/SessionRemotePermissionGrantsView', () => ({
    SessionRemotePermissionGrantsView: () => React.createElement('SessionRemotePermissionGrantsView'),
}));
vi.mock('@/components/sessions/external/browse/ExternalSessionsBrowseRouteGate', () => ({
    ExternalSessionsBrowseRouteGate: (props: { children: React.ReactNode }) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('@/components/sessions/external/browse/ExternalSessionsBrowseModal', () => ({
    ExternalSessionsBrowseSurface: () => React.createElement('ExternalSessionsBrowseSurface'),
}));
vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', () => ({
    useDaemonMergedProjectionInputs: () => ({ phase: 'idle', inputs: null, failureReason: null }),
}));
vi.mock('@/components/sessions/external/browse/useExternalSessionBrowseSettings', () => ({
    EXTERNAL_SESSION_BROWSE_PROJECTION_SECTIONS: [],
    useExternalSessionBrowseSettings: () => ({ settings: {}, settingsPending: false }),
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { SessionRemotePermissionGrantsScreen } = await import('@/app/(app)/session/[id]/permissions');
const { WorkspaceRouteBody: ExternalSessionsBrowseRoute } = await import('@/app/(app)/external/browse');
const { VoiceCredentialSourceField } = await import('@/voice/settings/panels/realtime/VoiceCredentialSourceField');
const { SessionHandoffPickerModal } = await import('@/components/sessions/handoff/SessionHandoffPickerModal');

let initialState = storage.getState();

function updateUnrelatedProfileField(index: number) {
    const current = storage.getState().profile;
    storage.setState({
        profile: {
            ...current,
            firstName: `User-${index}`,
            lastName: `Last-${index}`,
            avatar: current.avatar,
        },
    });
}

describe('W31-Z UI Pass 7 — Store Subscription Locality Cost Contracts', () => {
    beforeEach(() => {
        initialState = storage.getState();
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialState);
    });

    it('1. SessionRemotePermissionGrantsScreen ignores unrelated profile mutations and reacts to profile.id changes', async () => {
        routeParamsState.params = { id: 'sess-perm-1', serverId: 'srv-perm-1' };
        storage.setState({
            profile: { ...storage.getState().profile, id: 'acct-perm-1', firstName: 'Alice' },
            sessions: {
                'sess-perm-1': {
                    id: 'sess-perm-1',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    metadata: { machineId: 'm-1', path: '/repo', host: 'box-1' },
                    metadataVersion: 1,
                    agentState: null,
                    agentStateVersion: 0,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 'online',
                    serverId: 'srv-perm-1',
                } as any,
            },
        });

        let renders = 0;
        await renderScreen(
            <React.Profiler id="session-permissions" onRender={() => { renders += 1; }}>
                <SessionRemotePermissionGrantsScreen />
            </React.Profiler>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                updateUnrelatedProfileField(i);
            });
        }
        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            storage.setState({
                profile: { ...storage.getState().profile, id: 'acct-perm-2' },
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });

    it('2. ExternalSessionsBrowseRoute ignores unrelated profile mutations and reacts to connectedServicesV2 changes', async () => {
        routeParamsState.params = {};
        storage.setState({
            profile: { ...storage.getState().profile, id: 'acct-ext-1', firstName: 'Alice', connectedServicesV2: [] },
        });

        let renders = 0;
        await renderScreen(
            <React.Profiler id="external-browse" onRender={() => { renders += 1; }}>
                <ExternalSessionsBrowseRoute />
            </React.Profiler>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                updateUnrelatedProfileField(i);
            });
        }
        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            storage.setState({
                profile: {
                    ...storage.getState().profile,
                    connectedServicesV2: [
                        { serviceId: 'openai-codex', profiles: [] } as any,
                    ],
                },
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });

    it('3. VoiceCredentialSourceField ignores unrelated profile mutations and reacts to connectedAccountsV4 changes', async () => {
        storage.setState({
            profile: {
                ...storage.getState().profile,
                id: 'acct-voice-1',
                firstName: 'Alice',
                connectedAccountsV4: [],
                connectedAccountGroupsV4: [],
            },
        });

        const contribution = Object.freeze({ pluginId: 'acme.voice', localId: 'realtime' });
        const declaration = VoiceProviderContributionSchema.parse({
            id: contribution.localId,
            title: 'Voice Realtime',
            kind: 'conversation',
            roles: ['realtime_conversation'],
            platforms: ['web'],
            capabilities: { turn: { cancelResponse: false, bargeIn: false } },
            credentials: {
                slot: { id: 'api_key', purpose: 'voice.client-auth', title: 'Voice Credential' },
                requirement: { kind: 'always' },
                sources: [{
                    kind: 'savedSecret',
                    secretKinds: ['apiKey'],
                    rawGrants: [{
                        realm: 'web',
                        phase: 'prepare',
                        request: { kind: 'httpHeaders', origin: 'https://api.openai.com', headerNames: ['authorization'] },
                    }],
                }],
            },
            client: { artifactId: 'web-runtime', exportName: 'activate' },
        });

        let renders = 0;
        await renderScreen(
            <React.Profiler id="voice-credential-field" onRender={() => { renders += 1; }}>
                <VoiceCredentialSourceField
                    contribution={contribution}
                    declaration={declaration}
                    credentials={declaration.credentials!}
                />
            </React.Profiler>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                updateUnrelatedProfileField(i);
            });
        }
        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            storage.setState({
                profile: {
                    ...storage.getState().profile,
                    connectedAccountsV4: [
                        {
                            ref: {
                                service: { pluginId: 'acme.svc', localId: 'acct' },
                                accountId: 'acct-1',
                            },
                            status: 'connected',
                        } as any,
                    ],
                },
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });

    it('4. SessionHandoffPickerModal ignores foreign-server machine list and status updates and reacts to target-server updates', async () => {
        const homeA = 'w31z-handoff-home-a';
        const homeB = 'w31z-handoff-home-b';
        await seedPersistedHomeProfilesForTests({
            activeServerId: homeA,
            profiles: [
                { id: homeA, name: 'Home A', serverUrl: 'https://home-a.w31z.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                { id: homeB, name: 'Home B', serverUrl: 'https://home-b.w31z.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
            ],
        });
        const m1 = createMachineFixture({
            id: 'machine-a1',
            metadata: { host: 'box-a1', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/u/.happier', homeDir: '/home/u' },
        });
        const m2 = createMachineFixture({
            id: 'machine-a2',
            metadata: { host: 'box-a2', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/u/.happier', homeDir: '/home/u' },
        });
        const mForeign = createMachineFixture({
            id: 'machine-b1',
            metadata: { host: 'box-b1', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/u/.happier', homeDir: '/home/u' },
        });
        const s1 = createSessionListRenderableSessionFixture({
            id: 's-handoff-1',
            updatedAt: 2_000,
            createdAt: 2_000,
            metadata: { machineId: m1.id, path: '/work/alpha', host: 'box-a1', name: 'Alpha' },
        });

        storage.setState({
            isDataReady: true,
            machines: { [m1.id]: m1 },
            machineListByServerId: { [homeA]: [m1], [homeB]: [mForeign] },
            machineListStatusByServerId: { [homeA]: 'idle', [homeB]: 'idle' },
            sessionListRowsByServerId: { [homeA]: { [s1.id]: s1 } },
        });

        let renders = 0;
        await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <React.Profiler id="handoff-picker-locality" onRender={() => { renders += 1; }}>
                    <SessionHandoffPickerModal
                        onClose={vi.fn()}
                        setChrome={vi.fn()}
                        onResolve={vi.fn()}
                        sessionId={s1.id}
                        sourceMachineId={m1.id}
                        serverId={homeA}
                    />
                </React.Profiler>
            </InjectedAuthProvider>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                storage.setState((state) => ({
                    machineListByServerId: {
                        ...state.machineListByServerId,
                        [homeB]: [
                            createMachineFixture({
                                id: `machine-b-${i}`,
                                metadata: { host: `box-b-${i}`, platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/u/.happier', homeDir: '/home/u' },
                            }),
                        ],
                    },
                    machineListStatusByServerId: {
                        ...state.machineListStatusByServerId,
                        [homeB]: i % 2 === 0 ? 'loading' : 'idle',
                    },
                }));
            });
        }
        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            storage.setState((state) => ({
                machineListByServerId: {
                    ...state.machineListByServerId,
                    [homeA]: [m1, m2],
                },
            }));
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });
});
