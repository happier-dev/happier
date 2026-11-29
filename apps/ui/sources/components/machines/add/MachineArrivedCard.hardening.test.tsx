import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MachineSetupPlanInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';

installMachinesSettingsCommonModuleMocks();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { MachineArrivedCard } = await import('./MachineAddPanes');
const { MachinePageScreen } = await import('../page/MachinePageScreen');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } =
    await import('@/sync/domains/plugins/availability/projection');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { storage } = await import('@/sync/domains/state/storageStore');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const baseline = storage.getState();

afterEach(async () => {
    standardCleanup();
    await homes.reset();
    storage.setState(baseline, true);
});

it.each(['review', 'skip', 'attached', 'other-platform', 'managed'] as const)('offers hardening on arrival only when applicable (%s)', async choice => {
    const homeId = 'srv_arrival_hardening';
    const machineId = 'new-linux';
    const serverId = await homes.addHome({ name: 'Arrival', serverUrl: 'https://arrival.test',
        serverIdentityId: homeId, accountId: 'arrival-owner', currentAccount: true });
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'arrival-owner', machine: {
        activeAt: Date.now(), metadata: createMachineMetadataFixture({ platform: choice === 'other-platform' ? 'darwin' : 'linux' }),
    } });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'arrival-owner' };
    storage.setState({ settingsScope: scope });
    await publishMachineInventoryForTest(scope, [machine]);
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: {
        machine: createPlainMachineRowFixture({ id: machineId, accountId: scope.accountId, machine }),
    } });
    const pluginId = 'happier.machine.recipes';
    const presetId = 'secure-web-host-v1';
    const presetSource = { kind: 'bundledPreset', ref: { pluginId, localId: presetId, revision: '1' }, setup: { items: [] } } as const;
    const direct = { kind: 'direct', setup: {} } as const;
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId,
        version: '1.0.0', displayName: 'Machine Recipes', runtime: { apiVersion: 1 },
        contributes: { machineSetupPresets: [{ id: presetId, revision: '1', title: 'Secure web host',
            description: 'Configure the firewall', setup: presetSource.setup }] } });
    onTestFinished(installBundledPluginUiDeclarationsForTests([{ pluginId, pluginVersion: manifest.version,
        packageName: '@test/machine-recipes', displayName: 'Machine Recipes', entriesById: {}, normalizedManifest: manifest }]));
    onTestFinished(clearPluginAccountAvailabilityProjection);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    homes.answer(serverId, '/v1/actions/machines.setup.plan', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        const input = MachineSetupPlanInputV1Schema.parse(envelope.input);
        return { body: { v: 1, actionId: 'machines.setup.plan', requestId: envelope.requestId, execution: {
            ok: true, result: { desiredRevision: 0, sources: input.sources ?? (choice === 'attached' ? [presetSource, direct] : [direct]),
                exclusions: [], support: [], recipePlans: [],
                ...(input.mode === 'effects' ? { review: { target: { homeId, machineId }, administratorRequired: false, downtime: 'none' } } : {}),
            },
        } } };
    } });
    const managed = choice === 'managed';
    if (managed) await prepareSessionDraftPersistenceStorage();
    const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), setParams: vi.fn() };
    const offer = managed ? 'machine-page.arrival-hardening' : 'arrived.hardening';
    const screen = await renderScreen(
        managed ? <InjectedAuthProvider credentials={null}>
            <DestinationInstanceHost tabId="machine-arrival" pathname={`/machines/${machineId}`}
                ref={{ kind: 'machines', params: { id: machineId, serverId, arrival: '1', tab: 'security' } }}
                focused visible navigation={navigation}>
                <MachinePageScreen />
            </DestinationInstanceHost>
        </InjectedAuthProvider> : <MachineArrivedCard testID="arrived" machineId={machineId} serverId={serverId}
            name="New Linux" facts="Linux" onStartSession={() => {}} onAddAnother={() => {}} />,
    );
    try {
        const callsTo = (action: string) => homes.requests.filter(request => request.path === `/v1/actions/${action}`);
        if (choice === 'other-platform' || choice === 'attached') {
            if (choice === 'attached') await waitForHomeGovernance(() => expect(callsTo('machines.setup.plan')).toHaveLength(1));
            expect(screen.findByTestId('arrived.hardening.review')).toBeNull();
            expect(callsTo('machines.setup.plan')).toHaveLength(choice === 'attached' ? 1 : 0);
            return;
        }
        await waitForHomeGovernance(() => expect({
            setupReads: callsTo('machines.setup.plan').length,
            offer: screen.findByTestId(`${offer}.review`) !== null,
        }).toEqual({ setupReads: 1, offer: true }));
        if (choice === 'review') {
            await screen.pressByTestIdAsync('arrived.hardening.review');
            await waitForHomeGovernance(() => expect(screen.findByTestId('machine-setup-plan-review')).toBeTruthy());
            expect(callsTo('machines.setup.plan')).toHaveLength(2);
            expect(callsTo('machines.setup.apply')).toHaveLength(0);
            await screen.pressByTestIdAsync('machine-setup-review-cancel');
            expect(screen.findByTestId('arrived.hardening.review')).toBeTruthy();
            return;
        }
        if (managed) {
            expect(navigation.setParams).toHaveBeenCalledWith({ arrival: undefined });
            await screen.pressByTestIdAsync(`${offer}.skip`);
            expect(screen.findByTestId(`${offer}.review`)).toBeNull();
            return;
        }
        await screen.pressByTestIdAsync('arrived.hardening.skip');
        expect(screen.findByTestId('arrived.hardening.review')).toBeNull();
        expect(screen.findByTestId('arrived.startSession')).toBeTruthy();
    } finally {
        await screen.unmount();
    }
});
