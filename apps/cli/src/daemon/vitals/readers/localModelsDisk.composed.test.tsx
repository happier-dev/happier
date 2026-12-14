import '../../../../../ui/sources/dev/vitestSetup';
import * as React from 'react';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { DaemonVoiceInferenceModelsStatusRequestSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { composeMachineResourceAttentionV1, deriveMachineVitalsAttentionV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsAttentionV1';
import { createProviderSettingsAccountHarness } from '../../../../../ui/sources/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { installSessionActionRpcBoundary } from '../../../../../ui/sources/dev/testkit/harness/sessionActionRpcBoundary';
import { answerVoiceModelCatalogRpcRequest } from '../../../../../ui/sources/dev/testkit/harness/voiceModelCatalogRpcBoundary';
import { createMachineFixture, createPlainMachineRowFixture } from '../../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '../../../../../ui/sources/dev/testkit/fixtures/featureFixtures';
import { renderScreen, flushHookEffects } from '../../../../../ui/sources/dev/testkit';
import { createLinuxMachineVitalsReader } from './linux';
import { createLinuxVitalsFixture } from './linux.testkit';

vi.mock('socket.io-client', async importOriginal => (
    await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (
    await import('../../../../../ui/sources/dev/testkit/mocks/reactNative')
).createReactNativeNativeMock({ platformOS: 'ios' }));

const account = createProviderSettingsAccountHarness();
const fixture = await createLinuxVitalsFixture();
let dataFreeBytes = 0;
await mkdir(join(fixture.root, '/data/happier'), { recursive: true });
const readerOptions = { root: fixture.root, dataPath: '/data/happier',
    statfs: async (path: string) => ({ bsize: 1, blocks: path.endsWith('/data') ? 100_000_000_000 : 200_000_000_000,
        bfree: path.endsWith('/data') ? dataFreeBytes : 0, bavail: path.endsWith('/data') ? dataFreeBytes : 0,
        files: 100, ffree: 50 }),
};
const reader = createLinuxMachineVitalsReader(readerOptions);
const sampledAt = Date.now() - 60_000;
const readInput = { sampledAt, monotonicMs: 0, intervalMs: 15_000, overviewExtras: false };
const requests = installSessionActionRpcBoundary(async (request, context) => {
    if (request.method.endsWith('machines.vitals.get')) {
        dataFreeBytes = request.method.startsWith('machine-b:') ? 0 : 25_000_000_000;
        const result = await reader.read(readInput);
        if (result.state !== 'reporting') throw new Error('OS fixture did not report');
        const sample = request.method.startsWith('machine-unknown:')
            ? { ...result.sample, disk: { reported: false, reason: 'unavailable' } as const }
            : result.sample;
        const snapshot = { state: 'reporting', sample,
            attention: composeMachineResourceAttentionV1([deriveMachineVitalsAttentionV1({ recent: [sample], previous: [], nearlyFull: { freeFraction: 0.1 } })]),
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        return snapshot;
    }
    if (request.method.endsWith('.models.status') && DaemonVoiceInferenceModelsStatusRequestSchema.parse(request.params).waitForInstallChange?.length) return await new Promise((_resolve, reject) => {
        context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    const catalog = answerVoiceModelCatalogRpcRequest(request, []);
    if (catalog) return catalog;
    throw new Error(`Unexpected RPC: ${request.method}`);
});

const { LocalModelsSettingsView } = await import('../../../../../ui/sources/components/settings/localModels/LocalModelsSettingsView');
const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('../../../../../ui/sources/sync/domains/machines/administration/selectionPreferences');
const { machineResourceStore } = await import('../../../../../ui/sources/sync/domains/machines/resources/machineResourceStore');
const { resolveMachineResourceKey } = await import('../../../../../ui/sources/sync/domains/machines/resources/machineRpc');
const { t } = await import('../../../../../ui/sources/text');
const { formatAsOfTime } = await import('../../../../../ui/sources/utils/time/formatAsOfTime');
afterEach(async () => { await account.reset(); machineResourceStore.reset(); await fixture.cleanup(); });

it('reads the real reader data-folder disk on direct Local models open, retargets once and dates held values', async () => {
    const serverIdentityId = 'srv_local_models_disk';
    const scope = await account.restore({ serverIdentityId,
        settings: { experiments: true, featureToggles: { 'voice.daemonInference': true } },
        machines: ['machine-a', 'machine-b', 'machine-unknown'].map(id => createMachineFixture({ id, activeAt: Date.now() })),
        features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
    });
    for (const id of ['machine-a', 'machine-b', 'machine-unknown']) {
        account.home.answer(scope.serverId, `/v1/machines/${id}`, {
            body: { machine: createPlainMachineRowFixture({ id, accountId: scope.accountId }) },
        });
    }
    // Producer control: the native/proc boundary owns the chosen volume; no consumer supplies its ID.
    const produced = await reader.read(readInput);
    expect(produced).toMatchObject({ state: 'reporting', sample: { disk: { homeVolumeId: '8:2' } } });
    await account.selectMachine(scope.serverId, 'machine-b', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels);
    requests.length = 0;
    const screen = await renderScreen(<LocalModelsSettingsView />);
    try {
        const settle = () => flushHookEffects({ cycles: 20, turns: 5 });
        const nodes = (testID: string) => screen.tree.root.findAll(node => node.props.testID === testID);
        const diskText = (free: number) => t('machineSummary.exact.disk', {
            free: formatHappierDataBytes(free, { kind: 'storage' }),
            total: formatHappierDataBytes(100_000_000_000, { kind: 'storage' }),
        });
        const resourceReads = () => requests.filter(request => request.method.endsWith('machines.vitals.get'));
        const settledDisk = async (machineId: string, free: number | null) => {
            const key = await resolveMachineResourceKey({ serverId: scope.serverId, machineId, expectedAccountId: scope.accountId });
            if (!key) throw new Error('Missing fixture Machine resource scope');
            await waitForHomeGovernance(() => {
                const state = machineResourceStore.getState({ ...key, view: 'summary' });
                expect(state.status).toBe('ready');
                expect(state.snapshot?.sample?.disk).toMatchObject(free === null
                    ? { reported: false }
                    : { reported: true, homeVolumeId: '8:2', volumes: expect.arrayContaining([expect.objectContaining({ id: '8:2', availableBytes: free })]) });
            });
            await settle();
            return key;
        };
        // Meta facts are host Views containing text, rather than Text elements themselves.
        const expectFact = (testID: string, text: string) => {
            const fact = screen.findHostByTestId(testID);
            expect(fact).not.toBeNull();
            expect(fact!.findAll(node => typeof node.type === 'string' && node.props.children === text).length).toBeGreaterThan(0);
        };
        await settle();
        expect(resourceReads().map(request => request.method)).toEqual(['machine-b:machines.vitals.get']);
        const key = await settledDisk('machine-b', 0);
        expectFact('local-models-free-disk', diskText(0));
        expectFact('local-models-free-disk-as-of', t('surfaceState.asOf', { time: formatAsOfTime(sampledAt) }));
        // The global warning remains on the fullest/startup disk, with its own different total.
        expect(machineResourceStore.getState({ ...key, view: 'summary' }).summary?.disk).toMatchObject({ totalBytes: 200_000_000_000 });
        await act(async () => account.selectMachine(scope.serverId, 'machine-a', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels));
        await settledDisk('machine-a', 25_000_000_000);
        expectFact('local-models-free-disk', diskText(25_000_000_000));
        expect(resourceReads()).toHaveLength(2);
        await screen.update(<LocalModelsSettingsView />);
        await settle();
        expect(resourceReads()).toHaveLength(2);
        await act(async () => account.selectMachine(scope.serverId, 'machine-unknown', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.localModels));
        await settledDisk('machine-unknown', null);
        expect(nodes('local-models-free-disk')).toHaveLength(0);
        expect(resourceReads()).toHaveLength(3);
        expect(requests.filter(request => request.method.includes('vitals') && !request.method.endsWith('machines.vitals.get'))).toHaveLength(0);
    } finally {
        await screen.unmount();
    }
});
