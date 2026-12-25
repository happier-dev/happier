import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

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
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/settings' }).module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(async () => true),
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();

const { AuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { NavigationPlacementCustomizer, DetailNavigationCustomizer } = await import(
    '@/components/ui/navigation/NavigationPlacementCustomizer'
);
const { PublicProfileSettingsScreen } = await import(
    '@/components/settings/account/publicProfile/PublicProfileSettingsScreen'
);
const { AccountEmailPasswordSection } = await import(
    '@/components/settings/account/AccountEmailPasswordSection'
);
const { DiagnosisView } = await import('@/components/settings/diagnosis/DiagnosisView');
const { MachinePoolEditorScreen } = await import(
    '@/components/settings/machines/pools/MachinePoolEditorScreen'
);
const { PromptsSettingsHome } = await import('@/components/settings/prompts/PromptsSettingsHome');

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

describe('W31-O UI Settings & Store Pass 6 — Subscription Locality Cost Contracts', () => {
    beforeEach(async () => {
        initialState = storage.getState();
        await home.reset();
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialState);
    });

    it('1. NavigationPlacementCustomizer and DetailNavigationCustomizer ignore unrelated profile mutations', async () => {
        storage.setState({
            profile: { ...storage.getState().profile, id: 'acct-nav-1', firstName: 'Initial' },
        });
        const items = [
            { id: 'home', title: 'Home', defaultPlacement: 'pinned' as const },
            { id: 'inbox', title: 'Inbox', defaultPlacement: 'overflow' as const },
        ];
        let navRenders = 0;
        let detailRenders = 0;

        await renderScreen(
            <>
                <React.Profiler id="nav-customizer" onRender={() => { navRenders += 1; }}>
                    <NavigationPlacementCustomizer
                        surfaceId="appRail"
                        items={items}
                        onClose={() => {}}
                    />
                </React.Profiler>
                <React.Profiler id="detail-customizer" onRender={() => { detailRenders += 1; }}>
                    <DetailNavigationCustomizer
                        pageKind="session"
                        pageTitle="Session"
                        device="desktop"
                        desktop={[{ id: 'rail', title: 'Rail', address: { pageKind: 'session', device: 'desktop', section: 'companions' }, items }]}
                        phone={[{ id: 'rail', title: 'Rail', address: { pageKind: 'session', device: 'phone', section: 'items' }, items }]}
                        onClose={() => {}}
                    />
                </React.Profiler>
            </>,
        );

        const navBefore = navRenders;
        const detailBefore = detailRenders;

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                updateUnrelatedProfileField(i);
            });
        }

        expect(navRenders - navBefore).toBe(0);
        expect(detailRenders - detailBefore).toBe(0);

        await act(async () => {
            storage.setState({
                profile: { ...storage.getState().profile, id: 'acct-nav-2' },
            });
        });
        expect(navRenders - navBefore).toBeGreaterThanOrEqual(1);
        expect(detailRenders - detailBefore).toBeGreaterThanOrEqual(1);
    });

    it('2. PublicProfileSettingsScreen ignores unrelated profile mutations and reacts to username changes', async () => {
        storage.setState({
            profile: { ...storage.getState().profile, id: 'acct-pub-1', username: 'alice', firstName: 'Alice' },
        });
        let renders = 0;

        await renderScreen(
            <React.Profiler id="public-profile" onRender={() => { renders += 1; }}>
                <PublicProfileSettingsScreen />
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
                profile: { ...storage.getState().profile, username: 'alice-renamed' },
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });

    it('3. AccountEmailPasswordSection ignores unrelated profile mutations including linkedProviders churn', async () => {
        storage.setState({
            profile: { ...storage.getState().profile, id: 'acct-sec-1', firstName: 'Initial', linkedProviders: [] },
        });
        let renders = 0;

        await renderScreen(
            <AuthProvider initialCredentials={null}>
                <React.Profiler id="account-email-password" onRender={() => { renders += 1; }}>
                    <AccountEmailPasswordSection />
                </React.Profiler>
            </AuthProvider>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                const current = storage.getState().profile;
                storage.setState({
                    profile: {
                        ...current,
                        firstName: `Name-${i}`,
                        username: `user-${i}`,
                        linkedProviders: [{ id: `provider-${i}`, login: `u${i}`, displayName: `U${i}`, avatarUrl: null, profileUrl: null, showOnProfile: false }],
                    },
                });
            });
        }

        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            storage.setState({
                profile: { ...storage.getState().profile, id: 'acct-sec-2' },
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });

    it('4. DiagnosisView ignores unrelated profile mutations and foreign-server machine list updates', async () => {
        const activeServerId = await home.addHome({
            name: 'Active Home',
            serverUrl: 'https://active.diagnosis.test',
            accountId: 'acct-diag-1',
        });
        const foreignServerId = 'foreign-server-diag';
        const activeMachine = createMachineFixture({ id: 'machine-active-1', activeAt: Date.now() });
        storage.setState({
            profile: { ...storage.getState().profile, id: 'acct-diag-1', firstName: 'Initial' },
            machineListByServerId: {
                [activeServerId]: [activeMachine],
                [foreignServerId]: [],
            },
            machineListStatusByServerId: {
                [activeServerId]: 'idle',
                [foreignServerId]: 'idle',
            },
        });

        let renders = 0;
        await renderScreen(
            <React.Profiler id="diagnosis-view" onRender={() => { renders += 1; }}>
                <DiagnosisView />
            </React.Profiler>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                updateUnrelatedProfileField(i);
                const foreignMachine = createMachineFixture({ id: `foreign-m-${i}`, activeAt: Date.now() + i });
                storage.setState({
                    machineListByServerId: {
                        ...storage.getState().machineListByServerId,
                        [foreignServerId]: [foreignMachine],
                    },
                });
            });
        }

        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            const addedActive = createMachineFixture({ id: 'machine-active-2', activeAt: Date.now() });
            storage.setState({
                machineListByServerId: {
                    ...storage.getState().machineListByServerId,
                    [activeServerId]: [activeMachine, addedActive],
                },
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });

    it('5. MachinePoolEditorScreen ignores foreign-server machine list and status updates', async () => {
        const targetServerId = 'target-pool-server';
        const foreignServerId = 'foreign-pool-server';
        const targetMachine = createMachineFixture({ id: 'pool-m-1', activeAt: Date.now() });
        storage.setState({
            machineListByServerId: {
                [targetServerId]: [targetMachine],
                [foreignServerId]: [],
            },
            machineListStatusByServerId: {
                [targetServerId]: 'idle',
                [foreignServerId]: 'idle',
            },
        });

        let renders = 0;
        await renderScreen(
            <React.Profiler id="machine-pool-editor" onRender={() => { renders += 1; }}>
                <MachinePoolEditorScreen serverId={targetServerId} />
            </React.Profiler>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                const foreignMachine = createMachineFixture({ id: `foreign-pool-m-${i}`, activeAt: Date.now() + i });
                storage.setState({
                    machineListByServerId: {
                        ...storage.getState().machineListByServerId,
                        [foreignServerId]: [foreignMachine],
                    },
                    machineListStatusByServerId: {
                        ...storage.getState().machineListStatusByServerId,
                        [foreignServerId]: i % 2 === 0 ? 'loading' : 'idle',
                    },
                });
            });
        }

        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            const targetMachine2 = createMachineFixture({ id: 'pool-m-2', activeAt: Date.now() });
            storage.setState({
                machineListByServerId: {
                    ...storage.getState().machineListByServerId,
                    [targetServerId]: [targetMachine, targetMachine2],
                },
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });

    it('6. PromptsSettingsHome ignores prompt doc edits and non-doc artifact additions', async () => {
        storage.setState({
            artifacts: {},
            artifactPromptLibraryArtifacts: {},
            artifactsLoaded: true,
            isDataReady: true,
        });
        storage.getState().updateArtifact({
            id: 'doc-1',
            title: 'Doc 1',
            header: { kind: 'prompt_doc.v2', title: 'Doc 1' },
            headerVersion: 1,
            createdAt: 1,
            updatedAt: 1,
            seq: 1,
            isDecrypted: true,
        });

        let renders = 0;
        await renderScreen(
            <React.Profiler id="prompts-settings-home" onRender={() => { renders += 1; }}>
                <PromptsSettingsHome />
            </React.Profiler>,
        );

        const rendersBefore = renders;
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                storage.getState().updateArtifact({
                    id: 'doc-1',
                    title: `Doc 1 edit ${i}`,
                    header: { kind: 'prompt_doc.v2', title: `Doc 1 edit ${i}` },
                    headerVersion: 1,
                    createdAt: 1,
                    updatedAt: 100 + i,
                    seq: 2 + i,
                    isDecrypted: true,
                });
                storage.getState().updateArtifact({
                    id: `skill-${i}`,
                    title: `Skill ${i}`,
                    header: { kind: 'prompt_bundle.v2', title: `Skill ${i}` },
                    headerVersion: 1,
                    createdAt: 1,
                    updatedAt: 200 + i,
                    seq: 1,
                    isDecrypted: true,
                });
            });
        }

        expect(renders - rendersBefore).toBe(0);

        await act(async () => {
            storage.getState().updateArtifact({
                id: 'doc-2',
                title: 'Doc 2',
                header: { kind: 'prompt_doc.v2', title: 'Doc 2' },
                headerVersion: 1,
                createdAt: 2,
                updatedAt: 500,
                seq: 1,
                isDecrypted: true,
            });
        });
        expect(renders - rendersBefore).toBeGreaterThanOrEqual(1);
    });
});
