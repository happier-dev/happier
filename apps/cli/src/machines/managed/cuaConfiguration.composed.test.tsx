import '../../../../ui/sources/dev/vitestSetup';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFailed, vi } from 'vitest';
import { Dimensions } from 'react-native';
import { installApprovalCommonModuleMocks } from '../../../../ui/sources/components/approvals/approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, loadScopedHomeActionExecutorForTests, waitForHomeGovernance } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { createHydratedPlainMachineFixture } from '../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { createManagedControllerMachineFixture } from '../../../../ui/sources/dev/testkit/fixtures/machineProvisionerFixtures';
import { answerExternalActionAccountForHome } from '../../../../ui/sources/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '../../../../ui/sources/dev/testkit/harness/machinePresence';
import { renderScreen, standardCleanup } from '../../../../ui/sources/dev/testkit';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '../../../../ui/sources/dev/testkit/fixtures/pluginProviderDaemonProjection';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { CUA_PLUGIN } from '../../../../../packages/plugins/machine-cua/src/manifest';
import { createCuaNativeClient } from '../../../../../packages/plugins/machine-cua/src/machine/nativeClient';
import { createCuaLocalProvisioner } from '../../../../../packages/plugins/machine-cua/src/machine/localProvisioner';
import { createCuaByoc } from '../../../../../packages/plugins/machine-cua/src/machine/byoc';
import { ByocOptionsQueryV1Schema } from '../../../../../packages/plugins/machine-cua/src/machine/remoteSchemas';
import { MachineProvisionerOptionsResultV1Schema, projectMachineProvisionerSelectionV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { MachineProvisionersListResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { MachinePresetActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema,
    emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';

const boundary = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('../../../../ui/sources/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(boundary.rpc);
});
installApprovalCommonModuleMocks({ text: async () => vi.importActual('../../../../ui/sources/text'),
    router: async () => (await import('../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module });
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { resetScopedHomeActionExecutorsForTests } = await loadScopedHomeActionExecutorForTests();
const { clearDaemonMergedProjectionCacheForTests } = await import('../../../../ui/sources/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { resetMachineProjectionReadsForTests } = await import('../../../../ui/sources/sync/ops/machineContributionRegistryProjection');
const { ManagedMachineConfigurationView } = await import('../../../../ui/sources/components/settings/machines/managed/ManagedMachineConfigurationView');
let restoreViewport: (() => void) | undefined;
beforeEach(async () => {
    await home.reset(); resetScopedHomeActionExecutorsForTests(); clearDaemonMergedProjectionCacheForTests(); resetMachineProjectionReadsForTests();
    boundary.rpc.mockReset();
    const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1280, height: 844, scale: 1, fontScale: 1 });
    restoreViewport = () => viewport.mockRestore();
});
afterEach(() => { standardCleanup(); restoreViewport?.(); restoreViewport = undefined; });

const size = { cpu: 4, memoryBytes: 4096 * 1024 ** 2, diskBytes: 20 * 1024 ** 3 };
const imageId = 'ghcr.io/trycua/linux:24.04-disk';
const digest = `sha256:${'a'.repeat(64)}`;
function processResult(value: unknown): PluginProcessResult {
    return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(JSON.stringify(value)), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
}
// Only native processes are substituted. The actual declared query,
// native option parsing, shared form and strict launch owner execute together.
function nativeOptions(id: string, query: unknown) {
    const cloud = id === 'byoc' ? ByocOptionsQueryV1Schema.parse(query).cloud : 'aws';
    const native = createCuaNativeClient({ executable: { kind: 'systemTool', id: 'cua' }, exec: { async run(request) {
        const args = request.args ?? [];
        if (args.includes('doctor')) return processResult({ host: { os: 'linux', arch: 'x86_64', kvm: true, accel: { x86_64: 'kvm', aarch64: 'tcg' } },
            backends: [{ backend: 'qemu', ready: true, provisionable: false }], qemu: { version: '10.1.0' }, lume: { version: null },
            container: { reachable: false, gvisor: false, runtimes: [] } });
        if (args.includes('images')) return processResult([{ ref: imageId, os: 'linux', arch: ['amd64'], local: 'qemu', published: true, spacesd: true,
            digest, sizes: { digest, platforms: [{ arch: 'amd64', disk: size.diskBytes }] } }]);
        if (args.includes('status')) return processResult({ providers: [{ name: cloud, connected: true, region: 'us-west-2', ttl_hours: cloud === 'modal' ? 2 : 0,
            kinds: [{ image: 'linux', supported: true, machine_type: 't3.medium', usd_per_hour: 0.0416 }] }], resources: [] });
        throw new Error('Configuration must not allocate a resource');
    } } });
    if (id === 'byoc') return createCuaByoc(native).options(cloud, 10);
    return createCuaLocalProvisioner(native, id === 'local-space' ? 'local-space' : 'local-sandbox', 10).options(query);
}

describe('fresh Cua declarations through the mounted shared configurator', () => {
    it.each<{ id: string; fields: string[][]; savedCloud?: 'modal' | 'aws' | 'gcp' }>([
        { id: 'local-sandbox', fields: [['size.cpu', '4'], ['size.memoryBytes', String(size.memoryBytes / 1024 ** 3)]] },
        { id: 'local-space', fields: [['size.cpu', '4'], ['size.memoryBytes', String(size.memoryBytes / 1024 ** 3)], ['size.diskBytes', String(size.diskBytes / 1024 ** 3)]] },
        { id: 'byoc', fields: [['cloud', 'aws']] },
        { id: 'byoc', fields: [['cloud', 'modal']] },
        { id: 'byoc', fields: [], savedCloud: 'modal' },
        { id: 'byoc', fields: [], savedCloud: 'aws' },
        { id: 'byoc', fields: [], savedCloud: 'gcp' },
    ])('produces a strict complete $id launch ($savedCloud, $fields) with Create and Save enabled', async ({ id, fields, savedCloud }) => {
        let phase = 'discovering declared fields';
        let editedFields: Readonly<Record<string, unknown>> = {};
        onTestFailed(() => console.error('Cua configuration failed', { id, savedCloud, phase,
            optionRequests: home.requestsFor('/v1/actions/machines.provisioners.options').length, editedFields }));
        const descriptor = CUA_PLUGIN.manifest.contributes.machineProvisioners?.find(value => value.id === id);
        if (!descriptor) throw new Error('Missing actual Cua descriptor');
        const declaration = CUA_PLUGIN.manifest.contributes.actions?.find(value => value.id === descriptor.actions.options);
        if (!declaration?.inputSchema || !declaration.inputHints) throw new Error('Missing actual Cua options form');
        const machine = createHydratedPlainMachineFixture({ id: 'host', accountId: 'owner',
            machine: createManagedControllerMachineFixture({ id: 'host', activeAt: Date.now() }) });
        const controller = { machineId: machine.id, installationId: machine.installationId! };
        const contribution = { pluginId: CUA_PLUGIN.manifest.id, localId: id };
        const serverId = await home.addHome({ name: 'Cua', serverUrl: `https://${id}.example`, serverIdentityId: `srv_${id}`, accountId: 'owner', currentAccount: true });
        for (const key of ['configurations', 'purposes'] as const) home.answer(serverId, `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/${key}`, {
            body: ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1(key) } }),
        });
        home.answer(serverId, '/v1/machines/presets/list', {
            body: MachinePresetActionOutputSchemasV1['machines.presets.list'].parse({ kind: 'listed', presets: [] }),
        });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
        const projected = PluginProjectedActionV2Schema.parse({ id: declaration.id, pluginId: contribution.pluginId, occurrenceId: id,
            title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces, execution: declaration.execution,
            dangerLevel: declaration.dangerLevel, inputHints: declaration.inputHints, available: true });
        const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
            installedPackagesById: { [contribution.pluginId]: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.installedPackagesById['acme.review'], id: contribution.pluginId } },
            actionsById: { [buildQualifiedPluginContributionKey({ pluginId: contribution.pluginId, localId: declaration.id })]: projected },
        } });
        boundary.rpc.mockImplementation(async (request: { method: string }) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? projection : request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ ? { ok: true, inputSchema: declaration.inputSchema } : { ok: false, code: 'unsupported' });
        const acquire = CUA_PLUGIN.manifest.contributes.actions?.find(value => value.id === descriptor.actions.acquire);
        const catalog = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{ contribution, occurrenceId: id,
            acquireExecutionTarget: acquire?.execution.target, descriptor, credentialPurposes: [] }] });
        await answerExternalActionAccountForHome(home, serverId, { actionId: 'machines.provisioners.list',
            ...controller, tokenEpoch: 0, requesterInvocation: 'optional', execute: () => catalog });
        await answerExternalActionAccountForHome(home, serverId, { actionId: 'machines.provisioners.check',
            ...controller, tokenEpoch: 0, execute: () => ({ available: true }) });
        if (savedCloud) {
            const savedOptions = await nativeOptions(id, { cloud: savedCloud });
            const selection = Object.fromEntries(Object.entries(savedOptions.dimensions).flatMap(([dimension, entries]) =>
                entries[0] ? [[dimension, entries[0].id]] : []));
            const selected = projectMachineProvisionerSelectionV1({ options: savedOptions, selection, launchSchema: descriptor.launchSchema });
            if (selected.kind !== 'ready') throw new Error('Native BYOC setup must qualify the saved launch');
            const savedLaunch = selected.launch;
            const sealed = sealManagedMachinePresetContentV1({ mode: 'plain', presetId: 'saved-byoc', content: { v: 1, name: 'Saved BYOC',
                launch: { provider: contribution, schemaVersion: descriptor.schemaVersion, name: 'Saved BYOC', choices: savedLaunch } } });
            const saved = ManagedMachinePresetV1Schema.parse({ id: 'saved-byoc', homeId: `srv_${id}`, revision: 1,
                owner: { kind: 'account', accountId: 'owner' }, controller, contentEncryptionMode: 'plain', ...sealed,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true });
            home.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: saved } });
        }
        let options: ReturnType<typeof MachineProvisionerOptionsResultV1Schema.parse> | undefined;
        await answerExternalActionAccountForHome(home, serverId, { actionId: 'machines.provisioners.options',
            ...controller, tokenEpoch: 0, async execute(value) {
            const input = ManagedMachineActionInputSchemasV1['machines.provisioners.options'].parse(value);
            const validate = await compilePluginJsonSchema(declaration.inputSchema);
            const result = validate(input.selectors) ? MachineProvisionerOptionsResultV1Schema.parse(await nativeOptions(id, input.selectors))
                : { dimensions: { size: [], image: [], location: [], network: [], duration: [] } };
            options = result;
            return result;
        } });
        phase = 'mounting shared configurator';
        const screen = await renderScreen(<ManagedMachineConfigurationView serverId={serverId} provisioner={buildQualifiedPluginContributionKey(contribution)} initialController={controller}
            presetId={savedCloud ? 'saved-byoc' : undefined} />);
        if (fields.length) await waitForHomeGovernance(() => expect(screen.findByTestId(`managed-config.field:${fields[0][0]}`)).not.toBeNull());
        phase = 'editing declared fields';
        for (const [path, value] of fields) {
            await act(async () => screen.changeTextByTestId(`managed-config.field:${path}`, value));
            // A filled CPU field can fold into Advanced while Memory is still blank.
            if (!screen.findByTestId(`managed-config.field:${path}`) && screen.findByTestId('managed-config.advanced.header')) {
                await act(async () => screen.pressByTestId('managed-config.advanced.header'));
            }
            await waitForHomeGovernance(() => expect(screen.findByTestId(`managed-config.field:${path}`)?.props.value).toBe(value));
        }
        editedFields = Object.fromEntries(fields.map(([path]) => [path, screen.findByTestId(`managed-config.field:${path}`)?.props.value]));
        phase = 'waiting for edited native options';
        await waitForHomeGovernance(() => expect(options?.base?.launch).toBeDefined());
        if (id !== 'byoc') await waitForHomeGovernance(() => expect(options?.dimensions.size[0]?.nativeFacts?.size?.cpuCores).toBe(size.cpu));
        if (!options) throw new Error('Native options must produce a complete launch');
        const selection = Object.fromEntries(Object.entries(options.dimensions).flatMap(([dimension, entries]) =>
            entries[0] ? [[dimension, entries[0].id]] : []));
        const selected = projectMachineProvisionerSelectionV1({ options, selection, launchSchema: descriptor.launchSchema });
        if (selected.kind !== 'ready') throw new Error('Native option selection must produce a complete launch');
        const validateLaunch = await compilePluginJsonSchema(descriptor.launchSchema);
        expect(validateLaunch(selected.launch)).toBe(true);
        for (const dimension of savedCloud ? [] : ['size', 'image', 'location'] as const) {
            // Local Cua's size is authored by its declared fields; its sole native row echoes that form.
            if (dimension === 'size' && id !== 'byoc') continue;
            phase = `selecting ${dimension}`;
            const option = options.dimensions[dimension][0];
            if (!option) continue;
            const section = dimension === 'size' ? 'sizes' : dimension === 'image' ? 'images' : 'locations';
            await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props.testID === `managed-config.${section}` && typeof node.props.onChange === 'function').length).toBeGreaterThan(0));
            const control = screen.tree.findAll(node => node.props.testID === `managed-config.${section}` && typeof node.props.onChange === 'function')[0];
            await act(async () => control.props.onChange(option.id));
        }
        if (!savedCloud && options.dimensions.duration[0]) {
            phase = 'selecting native duration';
            const { ManagedMachineKeepControl } = await import('../../../../ui/sources/components/settings/machines/managed/ManagedMachineKeepControl');
            await waitForHomeGovernance(() => expect(screen.tree.findAllByType(ManagedMachineKeepControl)[0]?.props.nativeDuration).toBeDefined());
            const keep = screen.tree.findAllByType(ManagedMachineKeepControl)[0];
            await act(async () => keep.props.nativeDuration.onChange(options!.dimensions.duration[0]!.id));
        }
        phase = 'waiting for executable creation';
        await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.create')?.props.disabled).toBe(false));
        expect(screen.findByTestId('managed-config.save-preset')?.props.disabled).toBe(false);
        if (savedCloud) {
            const { ManagedMachineKeepControl } = await import('../../../../ui/sources/components/settings/machines/managed/ManagedMachineKeepControl');
            const controls = screen.tree.findAllByType(ManagedMachineKeepControl);
            expect(controls).toHaveLength(1);
            expect(controls[0].props.finiteOnly).toBe(savedCloud === 'modal');
            if (savedCloud === 'modal') {
                expect(controls[0].props.nativeDuration).toMatchObject({ value: '7200', choices: [{ id: '7200' }] });
                expect(controls[0].props.policy).toMatchObject({ retention: { kind: 'unused', effect: 'delete' }, wakeOnAcceptedMessage: false });
            } else {
                expect(controls[0].props.policy.retention).toEqual({ kind: 'until-delete' });
                expect(controls[0].props.nativeDuration).toBeUndefined();
            }
        }
        expect(home.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
        await screen.unmount();
    });
});
