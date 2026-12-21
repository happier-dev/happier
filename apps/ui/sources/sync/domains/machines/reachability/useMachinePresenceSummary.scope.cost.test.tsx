import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { observeStorageSubscriptionDeliveries } from '@/dev/testkit/performance/storageSubscriptionCensus';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';
import type { MachinePresenceMembership, MachinePresenceSummary } from './useMachinePresenceSummary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const home = createHomeGovernanceHarness();
const HOME_A = 'srv_presence_scope_a';
const HOME_B = 'srv_presence_scope_b';
installHomeGovernanceBoundaries(home);

const { storage } = await import('@/sync/domains/state/storageStore');
const {
    useMachinePresenceMembership,
    useMachinePresenceSummaries,
    useMachinePresenceSummary,
} = await import('./useMachinePresenceSummary');

const initialStorage = storage.getState();

const MACHINE_STORAGE_ROOTS = new Set<PropertyKey>([
    'machines',
    'machineListByServerId',
    'machineRecordsByServerId',
    'machineListStatusByServerId',
    'machinePresenceByServerId',
    'machinePresenceById',
]);

function isMachinePresenceStoragePath(paths: readonly (readonly PropertyKey[])[]): boolean {
    return paths.some((path) => path[0] === 'state' && path.length >= 2 && MACHINE_STORAGE_ROOTS.has(path[1]!));
}

describe('useMachinePresenceSummary scoped storage subscription cost contracts', () => {
    beforeEach(async () => {
        await home.reset();
        storage.setState(initialStorage, true);
        await home.addHome({
            name: 'Presence Scope Home A',
            serverUrl: 'https://presence-scope-a.example.test',
            serverIdentityId: HOME_A,
            accountId: 'account-a',
        });
        await home.addHome({
            name: 'Presence Scope Home B',
            serverUrl: 'https://presence-scope-b.example.test',
            serverIdentityId: HOME_B,
            accountId: 'account-b',
            active: false,
        });
    });

    afterEach(async () => {
        clearMachineRequestReachabilityForTest();
        await standardCleanup();
        vi.restoreAllMocks();
        storage.setState(initialStorage, true);
        await home.reset();
    });

    it('isolates single-(serverId, machineId) observers across unrelated machines and Homes while preserving rename/offline updates, Home/Machine switching, and removal/re-seed recovery', async () => {
        const now = Date.now();
        const machineTargetA = createMachineFixture({
            id: 'machine-a',
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Alpha Box', host: 'alpha.local' },
        });
        const machineOtherA = createMachineFixture({
            id: 'machine-other-a',
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Sibling Alpha', host: 'sibling-a.local' },
        });
        const machineTargetB = createMachineFixture({
            id: 'machine-b',
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Beta Box', host: 'beta.local' },
        });
        const machineOtherB = createMachineFixture({
            id: 'machine-other-b',
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Sibling Beta', host: 'sibling-b.local' },
        });

        await publishMachineInventoryForTest({ serverId: HOME_A, accountId: 'account-a' }, [machineTargetA, machineOtherA]);
        await publishMachineInventoryForTest({ serverId: HOME_B, accountId: 'account-b' }, [machineTargetB, machineOtherB]);

        const observed: { summary: MachinePresenceSummary | null } = { summary: null };
        let commits = 0;

        function SummaryProbe({ serverId, machineId }: Readonly<{ serverId: string; machineId: string }>) {
            observed.summary = useMachinePresenceSummary(serverId, machineId);
            return null;
        }

        const renderProbe = (serverId: string, machineId: string) => (
            <React.Profiler id="machine-presence-summary" onRender={() => { commits += 1; }}>
                <SummaryProbe serverId={serverId} machineId={machineId} />
            </React.Profiler>
        );

        const delivery = observeStorageSubscriptionDeliveries(isMachinePresenceStoragePath);
        const screen = await renderScreen(renderProbe(HOME_A, machineTargetA.id));
        try {
            await waitForHomeGovernance(() => expect(observed.summary?.reachability).toBe('reachable'));
            expect(observed.summary?.name).toBe('Alpha Box');
            expect(observed.summary?.machineIsKnown).toBe(true);

            // 1. Unrelated store mutation -> 0 storage deliveries and 0 Profiler commits on sibling & foreign-Home churn.
            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 8; tick += 1) {
                await act(async () => {
                    storage.getState().applyMachines([{
                        ...machineOtherA,
                        seq: 1 + tick,
                        updatedAt: now + tick * 1_000,
                        activeAt: now + tick * 1_000,
                        metadataVersion: 1 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineOtherA.metadata!, displayName: `Sibling Alpha ${tick}` },
                    }], false, { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
                    storage.getState().applyMachines([{
                        ...machineOtherB,
                        seq: 1 + tick,
                        updatedAt: now + tick * 1_000,
                        activeAt: now + tick * 1_000,
                        metadataVersion: 1 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineOtherB.metadata!, displayName: `Sibling Beta ${tick}` },
                    }], false, { sourceServerId: HOME_B, sourceAccountId: 'account-b' });
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> rename and offline transition update immediately (commits > 0).
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([{
                    ...machineTargetA,
                    seq: 20,
                    updatedAt: now + 20_000,
                    metadataVersion: 10,
                    presenceProtocolVersion: 1,
                    metadata: { ...machineTargetA.metadata!, displayName: 'Alpha Box Renamed' },
                }], false, { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.summary?.name).toBe('Alpha Box Renamed');

            commits = 0;
            await act(async () => {
                storage.getState().applyMachineActivityUpdates([
                    { id: machineTargetA.id, active: false, activeAt: now + 25_000 },
                ], { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.summary?.reachability).toBe('unreachable');
            expect(observed.summary?.lastSeenAt).toBe(now + 25_000);

            // 3. Scope / Home switch control -> switch to HOME_B/machine-b with zero stale data and 0 wakes on retired/foreign/same-ID active churn.
            await screen.update(renderProbe(HOME_B, machineTargetB.id));
            await waitForHomeGovernance(() => expect(observed.summary?.reachability).toBe('reachable'));
            expect(observed.summary?.name).toBe('Beta Box');

            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                await act(async () => {
                    storage.getState().applyMachines([{
                        ...machineTargetA,
                        seq: 30 + tick,
                        updatedAt: now + 30_000 + tick * 1_000,
                        metadataVersion: 20 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineTargetA.metadata!, displayName: `Retired Alpha ${tick}` },
                    }, {
                        ...machineTargetB,
                        seq: 30 + tick,
                        updatedAt: now + 30_000 + tick * 1_000,
                        metadataVersion: 20 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineTargetB.metadata!, displayName: `Foreign Same ID ${tick}` },
                    }], false, { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
                    storage.getState().applyMachines([{
                        ...machineOtherB,
                        seq: 30 + tick,
                        updatedAt: now + 30_000 + tick * 1_000,
                        metadataVersion: 20 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineOtherB.metadata!, displayName: `Sibling Beta Switch ${tick}` },
                    }], false, { sourceServerId: HOME_B, sourceAccountId: 'account-b' });
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);
            expect(observed.summary?.name).toBe('Beta Box');

            // 4. Removal / re-seed recovery control -> removing settled machine-b clears summary; re-seeding restores it and returns to 0 wakes.
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([machineOtherB], true, { sourceServerId: HOME_B, sourceAccountId: 'account-b' });
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.summary?.machineIsKnown).toBe(false);
            expect(observed.summary?.reachability).toBe('unknown');
            expect(observed.summary?.name).toBeNull();

            const recoveredTargetB = createMachineFixture({
                id: machineTargetB.id,
                active: true,
                activeAt: now + 50_000,
                updatedAt: now + 50_000,
                seq: 50,
                metadataVersion: 40,
                presenceProtocolVersion: 1,
                metadata: { ...machineTargetB.metadata!, displayName: 'Recovered Beta Box', host: 'beta.local' },
            });
            commits = 0;
            await act(async () => {
                await publishMachineInventoryForTest({ serverId: HOME_B, accountId: 'account-b' }, [recoveredTargetB, machineOtherB]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.summary?.machineIsKnown).toBe(true);
            expect(observed.summary?.reachability).toBe('reachable');
            expect(observed.summary?.name).toBe('Recovered Beta Box');

            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                await act(async () => {
                    storage.getState().applyMachines([{
                        ...machineOtherB,
                        seq: 60 + tick,
                        updatedAt: now + 60_000 + tick * 1_000,
                        metadataVersion: 50 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineOtherB.metadata!, displayName: `Sibling Beta PostRecovery ${tick}` },
                    }], false, { sourceServerId: HOME_B, sourceAccountId: 'account-b' });
                    storage.getState().applyMachines([{
                        ...machineTargetA,
                        seq: 60 + tick,
                        updatedAt: now + 60_000 + tick * 1_000,
                        metadataVersion: 50 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineTargetA.metadata!, displayName: `Retired Alpha PostRecovery ${tick}` },
                    }], false, { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);
        } finally {
            delivery.restore();
            await screen.unmount();
        }
    });

    it('attaches 0 machine storage subscriptions when machineId is null or blank', async () => {
        const now = Date.now();
        const machineA = createMachineFixture({
            id: 'machine-a',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
        });
        await publishMachineInventoryForTest({ serverId: HOME_A, accountId: 'account-a' }, [machineA]);

        let machineSubRegistrations = 0;
        const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
        const registerSpy = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
            if (isMachinePresenceStoragePath(paths)) machineSubRegistrations += 1;
            return origSubscribePaths(paths, listener);
        });

        let commits = 0;
        const observed: {
            absent: MachinePresenceSummary | null;
            blanks: readonly MachinePresenceSummary[];
        } = { absent: null, blanks: [] };

        function EmptyProbe() {
            observed.absent = useMachinePresenceSummary(HOME_A, null);
            observed.blanks = useMachinePresenceSummaries(HOME_A, [' ', '']);
            return null;
        }

        const screen = await renderScreen(
            <React.Profiler id="machine-presence-empty" onRender={() => { commits += 1; }}>
                <EmptyProbe />
            </React.Profiler>,
        );
        try {
            expect(machineSubRegistrations).toBe(0);
            expect(observed.absent).toMatchObject({ reachability: 'unknown', machineIsKnown: false, name: null });
            expect(observed.blanks.map((row) => row.reachability)).toEqual(['unknown', 'unknown']);

            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                await act(async () => {
                    storage.getState().applyMachines([{
                        ...machineA,
                        seq: 1 + tick,
                        updatedAt: now + tick * 1_000,
                        metadataVersion: 1 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineA.metadata!, displayName: `Empty Probe Churn ${tick}` },
                    }], false, { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
                });
            }
            expect(commits).toBe(0);
        } finally {
            registerSpy.mockRestore();
            await screen.unmount();
        }
    });

    it('scopes whole-Home useMachinePresenceMembership to its target Home with 0 wakes on foreign-Home churn', async () => {
        const now = Date.now();
        const machineA = createMachineFixture({
            id: 'machine-a',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
        });
        const machineB = createMachineFixture({
            id: 'machine-b',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
        });
        await publishMachineInventoryForTest({ serverId: HOME_A, accountId: 'account-a' }, [machineA]);
        await publishMachineInventoryForTest({ serverId: HOME_B, accountId: 'account-b' }, [machineB]);

        const observed: { membership: MachinePresenceMembership | null } = { membership: null };
        let commits = 0;

        function MembershipProbe() {
            observed.membership = useMachinePresenceMembership(HOME_B);
            return null;
        }

        const delivery = observeStorageSubscriptionDeliveries(isMachinePresenceStoragePath);
        const screen = await renderScreen(
            <React.Profiler id="machine-presence-membership" onRender={() => { commits += 1; }}>
                <MembershipProbe />
            </React.Profiler>,
        );
        try {
            await waitForHomeGovernance(() => expect(observed.membership?.onlineMachineIds).toEqual(['machine-b']));

            // Foreign-Home (active HOME_A) updates trigger 0 deliveries and 0 commits on HOME_B membership.
            delivery.reset();
            commits = 0;
            for (let tick = 1; tick <= 6; tick += 1) {
                await act(async () => {
                    storage.getState().applyMachines([{
                        ...machineA,
                        seq: 1 + tick,
                        updatedAt: now + tick * 1_000,
                        metadataVersion: 1 + tick,
                        presenceProtocolVersion: 1,
                        metadata: { ...machineA.metadata!, displayName: `Foreign Membership Churn ${tick}` },
                    }], false, { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
                });
            }
            expect(delivery.count).toBe(0);
            expect(commits).toBe(0);

            // Positive control: adding a second machine to HOME_B updates membership immediately.
            const machineB2 = createMachineFixture({
                id: 'machine-b-2',
                active: true,
                activeAt: now + 10_000,
                presenceProtocolVersion: 1,
            });
            commits = 0;
            await act(async () => {
                await publishMachineInventoryForTest({ serverId: HOME_B, accountId: 'account-b' }, [machineB, machineB2]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(observed.membership?.onlineMachineIds).toEqual(['machine-b', 'machine-b-2']);
        } finally {
            delivery.restore();
            await screen.unmount();
        }
    });

    it('shares one presence source, one storage subscription, and one delivery across 20 sibling useMachinePresenceSummary consumers of the same Machine', async () => {
        const now = Date.now();
        const machineA = createMachineFixture({
            id: 'machine-a',
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Shared Box', host: 'shared.local' },
        });
        await publishMachineInventoryForTest({ serverId: HOME_A, accountId: 'account-a' }, [machineA]);

        let machineSubRegistrations = 0;
        const CONSUMER_COUNT = 20;
        const names = new Array<string | null>(CONSUMER_COUNT).fill(null);
        const reachabilities = new Array<MachinePresenceSummary['reachability'] | null>(CONSUMER_COUNT).fill(null);
        let equalFilteredCommits = 0;

        const sameReachability = (left: MachinePresenceSummary, right: MachinePresenceSummary) =>
            left.reachability === right.reachability && left.machineIsKnown === right.machineIsKnown;

        function SiblingConsumer({ index }: Readonly<{ index: number }>) {
            const summary = useMachinePresenceSummary(HOME_A, machineA.id);
            names[index] = summary.name;
            reachabilities[index] = summary.reachability;
            return null;
        }

        function ReachabilityOnlyConsumer() {
            useMachinePresenceSummary(HOME_A, machineA.id, undefined, sameReachability);
            return null;
        }

        const delivery = observeStorageSubscriptionDeliveries((paths) => {
            const matched = isMachinePresenceStoragePath(paths);
            if (matched) machineSubRegistrations += 1;
            return matched;
        });
        const screen = await renderScreen(
            <>
                {Array.from({ length: CONSUMER_COUNT }, (_, index) => (
                    <SiblingConsumer key={index} index={index} />
                ))}
                <React.Profiler id="reachability-only" onRender={() => { equalFilteredCommits += 1; }}>
                    <ReachabilityOnlyConsumer />
                </React.Profiler>
            </>,
        );
        try {
            await waitForHomeGovernance(() => expect(reachabilities.every(value => value === 'reachable')).toBe(true));
            expect(names.every(name => name === 'Shared Box')).toBe(true);
            // 21 mounted consumers of (HOME_A, machine-a) share 1 storage subscription per scope phase instead of 21.
            expect(machineSubRegistrations).toBeLessThanOrEqual(2);

            // Target Machine rename delivers through the single shared subscription once (not 21x),
            // updates all 20 full consumers, and keeps the areEqual-filtered consumer at 0 commits.
            delivery.reset();
            equalFilteredCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([{
                    ...machineA,
                    seq: 2,
                    updatedAt: now + 5_000,
                    metadataVersion: 2,
                    presenceProtocolVersion: 1,
                    metadata: { ...machineA.metadata!, displayName: 'Shared Box Renamed' },
                }], false, { sourceServerId: HOME_A, sourceAccountId: 'account-a' });
            });
            expect(delivery.count).toBe(1);
            expect(names.every(name => name === 'Shared Box Renamed')).toBe(true);
            expect(equalFilteredCommits).toBe(0);

            // Target Machine offline transition wakes the areEqual-filtered consumer as well.
            await act(async () => {
                storage.getState().applyMachineActivityUpdates(
                    [{ id: machineA.id, active: false, activeAt: now + 10_000 }],
                    { sourceServerId: HOME_A, sourceAccountId: 'account-a' },
                );
            });
            expect(reachabilities.every(value => value === 'unreachable')).toBe(true);
            expect(equalFilteredCommits).toBeGreaterThan(0);
        } finally {
            delivery.restore();
            await screen.unmount();
        }
    });
});
