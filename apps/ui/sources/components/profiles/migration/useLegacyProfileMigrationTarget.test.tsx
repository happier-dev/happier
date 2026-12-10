import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { ProviderSettingsMigrationPendingConflictV1Schema } from '@happier-dev/protocol/providers/settings/v1';
import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { adoptHomeProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
const { useLegacyProfileMigrationTarget } = await import('./useLegacyProfileMigrationTarget');
const { useAllProfileMachineInventorySnapshots } = await import('@/sync/domains/machines/useMachineInventorySnapshots');
// The inventory owner admits a Machine on its published Activity, as the live socket delivers it (495ca32fab6).
const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
const before = storage.getState();
afterEach(async () => { await standardCleanup(); storage.setState(before, true); clearMachineRequestReachabilityForTest(); network.resetRequests(); });
afterAll(() => network.dispose());

async function activateMigrationHome(suffix: string, accountId = `account-migration-${suffix}`) {
    const serverUrl = `https://migration-${suffix}.test`;
    await network.addHome(serverUrl, accountId);
    const home = await adoptHomeProfile({ source: 'manual', descriptor: { v: 1,
        homeServerIdentityId: `srv_migration_${suffix}`, canonicalServerUrl: serverUrl,
        revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    if (!home.serverIdentityId) throw new Error('Expected migration Home identity');
    await setActiveServerId(home.id);
    return { home, scope: { serverId: home.serverIdentityId, accountId } };
}

it('keeps the active migration roster stable on a foreign Home content push', async () => {
    const { scope } = await activateMigrationHome('content-local');
    const serverUrl = 'https://migration-content-foreign.test';
    const foreign = { serverId: 'srv_migration_content_foreign', accountId: 'foreign-owner' };
    await network.addHome(serverUrl, foreign.accountId);
    await adoptHomeProfile({ source: 'manual', descriptor: { v: 1, homeServerIdentityId: foreign.serverId,
        canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const machines = Array.from({ length: 128 }, (_, index) =>
        createMachineFixture({ id: `migration-content-${index}`, activeAt: Date.now() }));
    await publishMachineInventoryForTest(scope, machines);
    await publishMachineInventoryForTest(foreign, [machines[0]!]);
    const visits = vi.spyOn(await import('@/sync/domains/machines/administration/fleetUnion'), 'resolveFleetMachineAvailability');
    const hook = await renderHook(() => useLegacyProfileMigrationTarget());
    const rename = (target: typeof scope) => act(async () => {
        const row = storage.getState().machineRecordsByServerId[target.serverId]![machines[0]!.id]!;
        storage.getState().applyMachines([{ ...row, metadataVersion: row.metadataVersion + 1,
            metadata: { ...row.metadata!, displayName: 'Renamed' } }], false,
        { sourceServerId: target.serverId, sourceAccountId: target.accountId });
    });
    try {
        await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().targetMachines).toHaveLength(128)); });
        visits.mockClear();
        await rename(scope);
        const local = visits.mock.calls.length;
        const next = hook.getCurrent().targetMachines;
        visits.mockClear();
        await rename(foreign);
        expect({ local, foreign: visits.mock.calls.length }).toEqual({ local: 1, foreign: 0 });
        expect(hook.getCurrent().targetMachines).toBe(next);
    } finally { await hook.unmount(); visits.mockRestore(); }
});

it('offers only executable migration targets and withdraws a selected target after request failure', async () => {
    const { scope } = await activateMigrationHome('eligibility');
    const machines = [
        createMachineFixture({ id: 'replaced', activeAt: Date.now(), replacedByMachineId: 'first' }),
        createMachineFixture({ id: 'first', activeAt: Date.now() }),
        createMachineFixture({ id: 'second', activeAt: Date.now() }),
        createMachineFixture({ id: 'offline', active: false, activeAt: 0 }),
        createMachineFixture({ id: 'locked', activeAt: Date.now(), availability: { kind: 'locked', reason: 'encryption_material_unavailable' } }),
        createMachineFixture({ id: 'revoked', activeAt: Date.now(), revokedAt: Date.now() }),
    ];
    storage.setState({ profileScope: scope, machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [scope.serverId]: machines }, machineListStatusByServerId: { [scope.serverId]: 'idle' } });
    publishMachineActivityForTest(machines);
    const hook = await renderHook(() => useLegacyProfileMigrationTarget());
    await act(async () => { await vi.waitFor(() => {
        expect(hook.getCurrent().targetMachines.map(machine => machine.id)).toEqual(['first', 'second']);
    }); });
    expect(hook.getCurrent().machineId).toBeNull();
    await act(async () => hook.getCurrent().setPreferredMachineId('second'));
    expect(hook.getCurrent().machineId).toBe('second');
    await act(async () => recordMachineRequestFailed({ ...scope, accountId: 'another-account', machineId: 'second' }));
    expect(hook.getCurrent().machineId).toBe('second');
    await act(async () => recordMachineRequestFailed({ ...scope, machineId: 'second' }));
    expect(hook.getCurrent().machineId).toBe('first');
    expect(hook.getCurrent().targetMachines.map(machine => machine.id)).toEqual(['first']);
    await act(async () => recordMachineRequestFailed({ ...scope, machineId: 'first' }));
    expect(hook.getCurrent().machineId).toBeNull();
    expect(hook.getCurrent().targetMachines).toEqual([]);
    expect(network.requests).toEqual([]);
});

it('resolves the focused Home inventory through its portable identity, keeps it through a failed list read, and retires it when signed out', async () => {
    const { scope } = await activateMigrationHome('inventory');
    const machine = createMachineFixture({ id: 'canonical-member', activeAt: Date.now() });
    storage.setState({ profileScope: scope, machines: {},
        machineListByServerId: { [scope.serverId]: [machine], 'foreign-home': [createMachineFixture({ id: 'foreign' })] },
        machineListStatusByServerId: { [scope.serverId]: 'idle', 'foreign-home': 'idle' } });
    publishMachineActivityForTest([machine]);
    const hook = await renderHook(() => useLegacyProfileMigrationTarget());
    await act(async () => { await vi.waitFor(() => {
        expect(hook.getCurrent().machineId).toBe(machine.id);
    }); });
    expect(hook.getCurrent().serverId).toBe(scope.serverId);
    expect(hook.getCurrent().targetMachines.map(target => target.id)).toEqual([machine.id]);
    await act(async () => storage.setState({ machineListStatusByServerId: { [scope.serverId]: 'error' } }));
    expect(hook.getCurrent().machineId).toBe(machine.id);
    await act(async () => storage.setState({ machineListStatusByServerId: { [scope.serverId]: 'signedOut' } }));
    expect(hook.getCurrent().machineId).toBeNull();
    expect(hook.getCurrent().targetMachines).toEqual([]);
});

it.each(['migration', 'conflict'] as const)('keeps %s target selection available until an explicit choice admits the review', async kind => {
    const { scope } = await activateMigrationHome(`flow-${kind}`);
    const machines = ['first', 'second'].map(id => createMachineFixture({ id, activeAt: Date.now() }));
    storage.setState({ profileScope: scope, machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [scope.serverId]: machines }, machineListStatusByServerId: { [scope.serverId]: 'idle' } });
    publishMachineActivityForTest(machines);
    const [{ LegacyProfileMigrationFlow }, { LegacyProfileMigrationConflictFlow }, { LegacyProfileMigrationReview },
        { LegacyProfileMigrationConflictReview }, { SessionMachineField }] = await Promise.all([
        import('./LegacyProfileMigrationFlow'), import('./LegacyProfileMigrationConflictFlow'), import('./LegacyProfileMigrationReview'),
        import('./LegacyProfileMigrationConflictReview'), import('@/components/sessions/new/placement/SessionPlacementChips'),
    ]);
    const profile = AIBackendProfileSchema.parse({ id: 'legacy', name: 'Legacy profile' });
    const conflict = ProviderSettingsMigrationPendingConflictV1Schema.parse({ v: 1,
        sourceProfileId: profile.id, contributionKey: 'acme.provider/provider', existingConnectionId: 'pc_existing',
        kinds: ['credential_binding'], modelChoices: [], detectedAt: 1,
        candidateFingerprint: `legacy-profile-migration-conflict:v1:${'a'.repeat(43)}` });
    const onClose = () => {};
    const screen = await renderScreen(kind === 'migration'
        ? <LegacyProfileMigrationFlow profile={profile} secretBindings={{}} onClose={onClose} />
        : <LegacyProfileMigrationConflictFlow profileName={profile.name} conflict={conflict} onClose={onClose} />);
    const review = kind === 'migration' ? LegacyProfileMigrationReview : LegacyProfileMigrationConflictReview;
    await act(async () => { await vi.waitFor(() => {
        expect(screen.findAllByType(SessionMachineField)).toHaveLength(1);
        expect(screen.findByType(SessionMachineField).props.machineId).toBeNull();
        expect(screen.findAllByType(review)).toHaveLength(0);
    }); });
    await act(async () => screen.findByType(SessionMachineField).props.onSelectMachine(machines[1]!));
    expect(screen.findByType(review).props.machineId).toBe('second');
    await act(async () => recordMachineRequestFailed({ ...scope, machineId: 'second' }));
    expect(screen.findByType(review).props.machineId).toBe('first');
    expect(network.requests).toEqual([]);
});

it.each(['home', 'account'] as const)('does not carry an explicit preference across a %s change with matching machine ids', async kind => {
    const first = await activateMigrationHome(`preference-${kind}`);
    const machines = ['first', 'second'].map(id => createMachineFixture({ id, activeAt: Date.now() }));
    storage.setState({ profileScope: first.scope, machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [first.scope.serverId]: machines }, machineListStatusByServerId: { [first.scope.serverId]: 'idle' } });
    publishMachineActivityForTest(machines);
    const hook = await renderHook(() => ({ target: useLegacyProfileMigrationTarget(), snapshots: useAllProfileMachineInventorySnapshots() }));
    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().target.targetMachines).toHaveLength(2)); });
    await act(async () => hook.getCurrent().target.setPreferredMachineId('second'));
    expect(hook.getCurrent().target.machineId).toBe('second');
    let next = first;
    await act(async () => {
        next = await activateMigrationHome(kind === 'home' ? 'preference-next-home' : `preference-${kind}`, 'next-account');
        storage.setState({ profileScope: next.scope, machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
            machineListByServerId: { [next.scope.serverId]: machines }, machineListStatusByServerId: { [next.scope.serverId]: 'idle' } });
        publishMachineActivityForTest(machines);
    });
    await act(async () => { await vi.waitFor(() => {
        expect(hook.getCurrent().snapshots.find(snapshot => snapshot.kind === 'resolved'
            && snapshot.serverIdentityId === next.scope.serverId)).toMatchObject({ accountId: next.scope.accountId });
        expect(hook.getCurrent().target.targetMachines).toHaveLength(2);
    }); });
    expect(hook.getCurrent().target.machineId).toBeNull();
});
