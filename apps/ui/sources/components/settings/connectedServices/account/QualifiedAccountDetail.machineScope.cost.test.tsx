import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { observeStorageSubscriptionDeliveries } from '@/dev/testkit/performance/storageSubscriptionCensus';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { buildMachineDisplayRenderableFromMachine } from '@/sync/domains/machines/machineDisplayRenderable';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { lockedMachineName } from '@/utils/sessions/machineDisplayNames';
import { AccountDetailWorksOnSection } from './AccountDetailSections';
import { QualifiedAccountDetail } from './QualifiedAccountDetail';
import { QualifiedAccountDetailView } from './QualifiedAccountDetailView';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => [],
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const ACCOUNT = {
    service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
    accountId: 'work',
} as const;

async function settleAsyncEffects(getCommitCount: () => number): Promise<void> {
    await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 40));
    });
    let stableRounds = 0;
    let previousCount = getCommitCount();
    for (let attempt = 0; attempt < 15 && stableRounds < 2; attempt += 1) {
        await act(async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 10));
        });
        await flushHookEffects({ cycles: 4, turns: 4 });
        const currentCount = getCommitCount();
        if (currentCount === previousCount) {
            stableRounds += 1;
        } else {
            stableRounds = 0;
            previousCount = currentCount;
        }
    }
}

describe('QualifiedAccountDetail & AccountDetailWorksOnSection machine scope cost contracts', () => {
    const initialStorage = storage.getState();
    let secondaryServerId = '';

    beforeEach(async () => {
        storage.setState(initialStorage, true);
        secondaryServerId = (await upsertServerProfile({
            serverUrl: 'https://connected-account-scope-2.example.test',
            name: 'Secondary Home',
        })).id;
    });

    afterEach(async () => {
        await standardCleanup();
        vi.restoreAllMocks();
        storage.setState(initialStorage, true);
        if (secondaryServerId) {
            await removeServerProfile(secondaryServerId);
            secondaryServerId = '';
        }
    });

    it('keeps QualifiedAccountDetail at 0 commits on machine heartbeats and hidden sibling display updates while preserving rename, lock, Home switch, and removal/re-seed recovery controls', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const authMachine = createMachineFixture({
            id: 'machine-auth',
            active: true,
            activeAt: 1_000,
            updatedAt: 1_000,
            seq: 1,
            daemonStateVersion: 1,
            daemonState: { status: 'running', resources: { cpuPercent: 10 } },
            metadata: { ...createMachineFixture().metadata!, displayName: 'Auth Box', host: 'auth.local' },
        });
        const hiddenSiblingMachine = createMachineFixture({
            id: 'machine-sibling-revoked',
            active: false,
            activeAt: 1_000,
            revokedAt: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Revoked Sibling', host: 'sibling.local' },
        });
        const secondaryAuthMachine = createMachineFixture({
            id: 'machine-auth-2',
            active: true,
            activeAt: 1_000,
            updatedAt: 1_000,
            seq: 1,
            daemonStateVersion: 1,
            daemonState: { status: 'running', resources: { cpuPercent: 10 } },
            metadata: { ...createMachineFixture().metadata!, displayName: 'Secondary Auth Box', host: 'auth2.local' },
        });

        storage.setState({
            profileScope: { serverId, accountId: 'acct-a' },
            machines: { [authMachine.id]: authMachine, [hiddenSiblingMachine.id]: hiddenSiblingMachine },
            machineListByServerId: { [serverId]: [authMachine, hiddenSiblingMachine] },
            machineRecordsByServerId: { [serverId]: { [authMachine.id]: authMachine, [hiddenSiblingMachine.id]: hiddenSiblingMachine } },
            machineListStatusByServerId: { [serverId]: 'idle' },
            machineDisplayById: {
                [authMachine.id]: buildMachineDisplayRenderableFromMachine(authMachine),
                [hiddenSiblingMachine.id]: buildMachineDisplayRenderableFromMachine(hiddenSiblingMachine),
            },
        });
        await act(async () => {
            storage.getState().applyMachines([secondaryAuthMachine], true, { sourceServerId: secondaryServerId });
            storage.getState().markMachineListSettled(secondaryServerId);
        });

        let commits = 0;
        const renderDetail = (targetServerId: string, targetMachineId: string) => (
            <InjectedAuthProvider credentials={null}>
                <React.Profiler id="qualified-account-detail" onRender={() => { commits += 1; }}>
                    <QualifiedAccountDetail
                        account={ACCOUNT}
                        serviceLabel="Claude"
                        legacyServiceId={null}
                        serverId={targetServerId}
                        identity={{ email: 'dev@example.test', accountId: null }}
                        presentation={{ primaryLabel: 'Work', accessibilityLabel: 'Claude · Work' }}
                        authenticationProvenance={{
                            authenticatedAt: 1_000,
                            machine: { serverId: targetServerId, machineId: targetMachineId },
                        }}
                    />
                </React.Profiler>
            </InjectedAuthProvider>
        );

        const screen = await renderScreen(renderDetail(serverId, authMachine.id));
        try {
            await settleAsyncEffects(() => commits);
            expect(screen.findByType(QualifiedAccountDetailView).props.authenticationMachineName).toBe('Auth Box');

            // 1. Unrelated store mutation -> 0 commits across 10 machine resource/seq updates + hidden sibling display updates.
            commits = 0;
            for (let tick = 1; tick <= 10; tick += 1) {
                const updatedAuth = {
                    ...authMachine,
                    seq: 1 + tick,
                    daemonStateVersion: 1 + tick,
                    daemonState: { status: 'running', resources: { cpuPercent: 10 + tick } },
                };
                const siblingDisplay = buildMachineDisplayRenderableFromMachine({
                    ...hiddenSiblingMachine,
                    metadata: { ...hiddenSiblingMachine.metadata!, displayName: `Revoked Sibling ${tick}` },
                });
                await act(async () => {
                    storage.setState((state) => {
                        const nextMachines = markChangedStorageKeys(
                            { ...state.machines, [authMachine.id]: updatedAuth },
                            state.machines,
                            [authMachine.id],
                        );
                        const nextRecordsForHome = markChangedStorageKeys(
                            { ...state.machineRecordsByServerId[serverId], [authMachine.id]: updatedAuth },
                            state.machineRecordsByServerId[serverId],
                            [authMachine.id],
                        );
                        const nextDisplays = markChangedStorageKeys(
                            { ...state.machineDisplayById, [hiddenSiblingMachine.id]: siblingDisplay },
                            state.machineDisplayById,
                            [hiddenSiblingMachine.id],
                        );
                        return {
                            machines: nextMachines,
                            machineListByServerId: { ...state.machineListByServerId, [serverId]: [updatedAuth, hiddenSiblingMachine] },
                            machineRecordsByServerId: { ...state.machineRecordsByServerId, [serverId]: nextRecordsForHome },
                            machineDisplayById: nextDisplays,
                        };
                    });
                });
            }
            expect(commits).toBe(0);

            // 2. Changed-row positive update: rename and lock update authenticationMachineName immediately.
            const renamedAuth = {
                ...authMachine,
                metadata: { ...authMachine.metadata!, displayName: 'Renamed Auth Box' },
                metadataVersion: authMachine.metadataVersion + 1,
            };
            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    machines: markChangedStorageKeys({ ...state.machines, [authMachine.id]: renamedAuth }, state.machines, [authMachine.id]),
                    machineListByServerId: { ...state.machineListByServerId, [serverId]: [renamedAuth, hiddenSiblingMachine] },
                    machineRecordsByServerId: {
                        ...state.machineRecordsByServerId,
                        [serverId]: markChangedStorageKeys(
                            { ...state.machineRecordsByServerId[serverId], [authMachine.id]: renamedAuth },
                            state.machineRecordsByServerId[serverId],
                            [authMachine.id],
                        ),
                    },
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.findByType(QualifiedAccountDetailView).props.authenticationMachineName).toBe('Renamed Auth Box');

            const lockedAuth = {
                ...renamedAuth,
                metadata: null,
                availability: { kind: 'locked' as const, reason: 'decryption_failed' as const },
            };
            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    machines: markChangedStorageKeys({ ...state.machines, [authMachine.id]: lockedAuth }, state.machines, [authMachine.id]),
                    machineListByServerId: { ...state.machineListByServerId, [serverId]: [lockedAuth, hiddenSiblingMachine] },
                    machineRecordsByServerId: {
                        ...state.machineRecordsByServerId,
                        [serverId]: markChangedStorageKeys(
                            { ...state.machineRecordsByServerId[serverId], [authMachine.id]: lockedAuth },
                            state.machineRecordsByServerId[serverId],
                            [authMachine.id],
                        ),
                    },
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.findByType(QualifiedAccountDetailView).props.authenticationMachineName).toBe(lockedMachineName());

            // 3. Scope / Home switch control -> switch detail to secondaryServerId/machine-auth-2 with zero stale text and 0 commits on churn.
            await screen.update(renderDetail(secondaryServerId, secondaryAuthMachine.id));
            await settleAsyncEffects(() => commits);
            expect(screen.findByType(QualifiedAccountDetailView).props.authenticationMachineName).toBe('Secondary Auth Box');

            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                const updatedSecondary = {
                    ...secondaryAuthMachine,
                    seq: 10 + tick,
                    activeAt: 10_000 + tick * 1_000,
                    updatedAt: 10_000 + tick * 1_000,
                    daemonStateVersion: 10 + tick,
                    daemonState: { status: 'running', resources: { cpuPercent: 20 + tick } },
                };
                const retiredLockedUpdate = {
                    ...lockedAuth,
                    seq: 20 + tick,
                    daemonStateVersion: 20 + tick,
                    daemonState: { status: 'running', resources: { cpuPercent: 30 + tick } },
                };
                await act(async () => {
                    storage.getState().applyMachines([updatedSecondary], false, { sourceServerId: secondaryServerId });
                    storage.setState((state) => ({
                        machines: markChangedStorageKeys({ ...state.machines, [authMachine.id]: retiredLockedUpdate }, state.machines, [authMachine.id]),
                        machineListByServerId: { ...state.machineListByServerId, [serverId]: [retiredLockedUpdate, hiddenSiblingMachine] },
                        machineRecordsByServerId: {
                            ...state.machineRecordsByServerId,
                            [serverId]: markChangedStorageKeys(
                                { ...state.machineRecordsByServerId[serverId], [authMachine.id]: retiredLockedUpdate },
                                state.machineRecordsByServerId[serverId],
                                [authMachine.id],
                            ),
                        },
                    }));
                });
            }
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing secondaryAuthMachine clears the label; re-seeding restores updated label and stays quiet on churn.
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: secondaryServerId });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.findByType(QualifiedAccountDetailView).props.authenticationMachineName).toBeNull();

            const recoveredSecondary = {
                ...secondaryAuthMachine,
                seq: 40,
                activeAt: 40_000,
                updatedAt: 40_000,
                metadataVersion: 3,
                metadata: { ...secondaryAuthMachine.metadata!, displayName: 'Recovered Secondary Box' },
            };
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([recoveredSecondary], true, { sourceServerId: secondaryServerId });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.findByType(QualifiedAccountDetailView).props.authenticationMachineName).toBe('Recovered Secondary Box');

            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                await act(async () => {
                    storage.getState().applyMachines([{
                        ...recoveredSecondary,
                        seq: 40 + tick,
                        activeAt: 40_000 + tick * 1_000,
                        updatedAt: 40_000 + tick * 1_000,
                        daemonStateVersion: 40 + tick,
                        daemonState: { status: 'running', resources: { cpuPercent: 40 + tick } },
                    }], false, { sourceServerId: secondaryServerId });
                });
            }
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('key-scopes AccountDetailWorksOnSection machineDisplayById subscription to visible active machines with rename, account switch, and removal/re-seed recovery controls', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const activeMachine = createMachineFixture({
            id: 'machine-active',
            active: true,
            activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, displayName: 'Visible Builder', host: 'visible.local' },
        });
        const hiddenMachine = createMachineFixture({
            id: 'machine-revoked',
            revokedAt: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Hidden Builder', host: 'hidden.local' },
        });
        const accountTwoMachine = createMachineFixture({
            id: 'machine-acct-b',
            active: true,
            activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, displayName: 'Account Two Builder', host: 'acct2.local' },
        });
        const activeDisplay = buildMachineDisplayRenderableFromMachine(activeMachine);
        const hiddenDisplay = buildMachineDisplayRenderableFromMachine(hiddenMachine);
        const accountTwoDisplay = buildMachineDisplayRenderableFromMachine(accountTwoMachine);

        storage.setState({
            profileScope: { serverId, accountId: 'acct-a' },
            machines: { [activeMachine.id]: activeMachine, [hiddenMachine.id]: hiddenMachine },
            machineListByServerId: { [serverId]: [activeMachine, hiddenMachine] },
            machineRecordsByServerId: { [serverId]: { [activeMachine.id]: activeMachine, [hiddenMachine.id]: hiddenMachine } },
            machineListStatusByServerId: { [serverId]: 'idle' },
            machineDisplayById: { [activeMachine.id]: activeDisplay, [hiddenMachine.id]: hiddenDisplay },
        });

        const delivery = observeStorageSubscriptionDeliveries((paths) =>
            paths.some((path) => path[0] === 'state' && path[1] === 'machineDisplayById'));
        let commits = 0;
        const screen = await renderScreen(
            <React.Profiler id="account-detail-works-on" onRender={() => { commits += 1; }}>
                <AccountDetailWorksOnSection />
            </React.Profiler>,
        );
        try {
            expect(screen.getTextContent()).toContain('Visible Builder');

            // 1. Unrelated store mutation -> 0 deliveries and 0 commits across 10 hidden/revoked machineDisplayById updates.
            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 10; tick += 1) {
                const nextHidden = {
                    ...hiddenDisplay,
                    metadata: { ...hiddenDisplay.metadata, displayName: `Hidden Builder ${tick}` },
                };
                await act(async () => {
                    storage.setState((state) => ({
                        machineDisplayById: markChangedStorageKeys(
                            { ...state.machineDisplayById, [hiddenMachine.id]: nextHidden },
                            state.machineDisplayById,
                            [hiddenMachine.id],
                        ),
                    }));
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);

            // 2. Changed-row positive update: renaming the visible machine updates the rendered summary immediately.
            commits = 0;
            await act(async () => {
                const nextActive = {
                    ...activeDisplay,
                    metadata: { ...activeDisplay.metadata, displayName: 'Visible Builder Renamed' },
                };
                storage.setState((state) => ({
                    machineDisplayById: markChangedStorageKeys(
                        { ...state.machineDisplayById, [activeMachine.id]: nextActive },
                        state.machineDisplayById,
                        [activeMachine.id],
                    ),
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Visible Builder Renamed');

            // 3. Scope / Account switch control -> switch to acct-b inventory with zero stale names and 0 wakes on retired/hidden churn.
            await act(async () => {
                storage.setState({
                    profileScope: { serverId, accountId: 'acct-b' },
                    machines: { [accountTwoMachine.id]: accountTwoMachine, [hiddenMachine.id]: hiddenMachine },
                    machineListByServerId: { [serverId]: [accountTwoMachine, hiddenMachine] },
                    machineRecordsByServerId: { [serverId]: { [accountTwoMachine.id]: accountTwoMachine, [hiddenMachine.id]: hiddenMachine } },
                    machineListStatusByServerId: { [serverId]: 'idle' },
                    machineDisplayById: {
                        [activeMachine.id]: activeDisplay,
                        [accountTwoMachine.id]: accountTwoDisplay,
                        [hiddenMachine.id]: hiddenDisplay,
                    },
                });
            });
            expect(screen.getTextContent()).toContain('Account Two Builder');
            expect(screen.getTextContent()).not.toContain('Visible Builder Renamed');

            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                const retiredActiveDisplay = {
                    ...activeDisplay,
                    metadata: { ...activeDisplay.metadata, displayName: `Retired Builder ${tick}` },
                };
                const nextHidden = {
                    ...hiddenDisplay,
                    metadata: { ...hiddenDisplay.metadata, displayName: `Hidden Builder Switch ${tick}` },
                };
                await act(async () => {
                    storage.setState((state) => ({
                        machineDisplayById: markChangedStorageKeys(
                            {
                                ...state.machineDisplayById,
                                [activeMachine.id]: retiredActiveDisplay,
                                [hiddenMachine.id]: nextHidden,
                            },
                            state.machineDisplayById,
                            [activeMachine.id, hiddenMachine.id],
                        ),
                    }));
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> removing accountTwoMachine clears the section; re-seeding restores updated name and stays quiet on hidden churn.
            await act(async () => {
                storage.setState({
                    machines: { [hiddenMachine.id]: hiddenMachine },
                    machineListByServerId: { [serverId]: [hiddenMachine] },
                    machineRecordsByServerId: { [serverId]: { [hiddenMachine.id]: hiddenMachine } },
                });
            });
            expect(screen.getTextContent()).not.toContain('Account Two Builder');

            const recoveredAccountTwoMachine = {
                ...accountTwoMachine,
                metadataVersion: accountTwoMachine.metadataVersion + 1,
                metadata: { ...accountTwoMachine.metadata!, displayName: 'Recovered Account Two Builder' },
            };
            const recoveredAccountTwoDisplay = buildMachineDisplayRenderableFromMachine(recoveredAccountTwoMachine);
            commits = 0;
            await act(async () => {
                storage.setState((state) => ({
                    machines: { [recoveredAccountTwoMachine.id]: recoveredAccountTwoMachine, [hiddenMachine.id]: hiddenMachine },
                    machineListByServerId: { [serverId]: [recoveredAccountTwoMachine, hiddenMachine] },
                    machineRecordsByServerId: { [serverId]: { [recoveredAccountTwoMachine.id]: recoveredAccountTwoMachine, [hiddenMachine.id]: hiddenMachine } },
                    machineDisplayById: markChangedStorageKeys(
                        { ...state.machineDisplayById, [recoveredAccountTwoMachine.id]: recoveredAccountTwoDisplay },
                        state.machineDisplayById,
                        [recoveredAccountTwoMachine.id],
                    ),
                }));
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Recovered Account Two Builder');

            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                const nextHidden = {
                    ...hiddenDisplay,
                    metadata: { ...hiddenDisplay.metadata, displayName: `Hidden Builder Recovered ${tick}` },
                };
                await act(async () => {
                    storage.setState((state) => ({
                        machineDisplayById: markChangedStorageKeys(
                            { ...state.machineDisplayById, [hiddenMachine.id]: nextHidden },
                            state.machineDisplayById,
                            [hiddenMachine.id],
                        ),
                    }));
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);
        } finally {
            delivery.restore();
            await screen.unmount();
        }
    });
});
