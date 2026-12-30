import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { MachineRecipeV1Schema, resolveMachineRecipeStepInputsV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { MachineReachabilityInspectResultV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import { MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';

installSettingsViewCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text'),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ renderCustomModals: true }).module;
    },
});
afterEach(() => standardCleanup());
const { ModalProvider } = await import('@/modal');
const { prepareMachineSetupPresetApplyInput } = await import('./machineSetupApply');
const { reviewMachineSetupRecipeInputs } = await import('./MachineSetupRecipeInputs');
const { showManagedCreationReview } = await import('./ManagedCreationReview');
const { t } = await import('@/text');
const ref = { pluginId: 'example.host', recipeId: 'journal', revision: '1' };
const recipe = { id: 'example.host/journal', pluginId: ref.pluginId, pluginVersion: '1', definition: MachineRecipeV1Schema.parse({
    id: ref.recipeId, revision: ref.revision, title: 'Journal',
    inputSchema: { type: 'object', properties: { maximumUse: { type: 'string', minLength: 1 } }, required: ['maximumUse'], additionalProperties: false },
    inputHints: { fields: [{ path: 'maximumUse', title: 'Maximum disk use', widget: 'text', required: true }] }, steps: [],
}) };

it.each([2222, null])('reviews standalone Firewall with an inspected SSH port of %s', async (port) => {
    const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/machine-recipes/src/manifest');
    const definition = PLUGIN_MANIFEST.contributes.machineRecipes!.find(recipe => recipe.id === 'firewall')!;
    const firewallRef = { pluginId: PLUGIN_MANIFEST.id, recipeId: definition.id, revision: definition.revision };
    const id = `${firewallRef.pluginId}/${firewallRef.recipeId}`;
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION,
        machineRecipesById: { [id]: { id, pluginId: firewallRef.pluginId, pluginVersion: '1', definition } },
    })));
    const inspected = MachineReachabilityInspectResultV1Schema.parse({
        machineId: 'host', metadataVersion: 0, posture: null, selections: [], observation: {
            revision: 0, management: { daemon: 'ready', providers: [], publicSsh: port === null ? 'unknown' : 'open' },
            privateNetworks: [], ingress: [],
            nativeFirewall: port === null ? { status: 'unavailable', requiredFact: 'retainedSshPolicy' }
                : { status: 'available', ownedTable: 'absent', externalInterfaces: ['eth0'], privateInterfaces: [],
                    retainedSshEndpoints: [{ interfaceName: 'eth0', hostAddress: '0.0.0.0', port, sourceCidrs: ['0.0.0.0/0'] }] },
        },
    });
    const executeAction = vi.fn(async () => ({ ok: true as const, result: inspected }));
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let completed: boolean = false;
    let pending: ReturnType<typeof reviewMachineSetupRecipeInputs>;
    const review = { setup: { items: [{ kind: 'softwareRecipe' as const, selection: { ref: firewallRef, inputs: {} } }] },
        target: { machineId: 'host', executeAction },
        context: { surface: 'ui' as const, serverId: 'fixture-home', expectedAccountId: 'owner' }, isCurrent: () => true };
    await act(async () => {
        pending = reviewMachineSetupRecipeInputs(review).then(setup => { completed = true; return setup; });
    });
    if (port === null) {
        expect(completed).toBe(false);
        const field = screen.tree.findAll(node => node.props?.testID === 'machine-setup-inputs.0.open.tcp'
            && typeof node.props.onChangeText === 'function')[0];
        expect(field?.props.value).toBe('');
        expect(screen.findByTestId('machine-setup-inputs.confirm')?.props.disabled).toBe(true);
        await act(async () => { field!.props.onChangeText('2205'); });
        await screen.pressByTestIdAsync('machine-setup-inputs.confirm');
    } else {
        expect(completed).toBe(true);
    }
    const setup = await pending!;
    const item = setup?.items?.[0];
    if (item?.kind !== 'softwareRecipe') throw new Error('Expected the reviewed Firewall selection');
    expect(item.selection.inputs).toEqual({ open: { tcp: [String(port ?? 2205)] } });
    expect(resolveMachineRecipeStepInputsV1(definition.steps[0]!, item.selection.inputs))
        .toMatchObject({ kind: 'firewall', exposures: [{ hostPort: port ?? 2205, protocol: 'tcp' }] });
    expect(executeAction).toHaveBeenCalledExactlyOnceWith('machines.reachability.inspect',
        { serverId: 'fixture-home', machineId: 'host' }, review.context);
    await screen.unmount();
});

it('keeps managed creation incomplete until the saved preset inputs are edited', async () => {
    const onConfirm = vi.fn();
    const onEditSetup = vi.fn();
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => { showManagedCreationReview({ name: 'Host', server: { title: 'Host', spec: 'Server', mark: null },
        preset: { name: 'Security', revision: 1 }, scope: null, confirmLabel: 'Create', onConfirm, onEditSetup,
        projection: { ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [recipe.id]: recipe } },
        setup: { items: [{ kind: 'setupRecipe', selection: { ref, inputs: {} } }] },
    }); });
    expect(screen.findByTestId('managed-config.review.confirm')?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync('managed-config.review.edit-inputs');
    expect(onEditSetup).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    await screen.unmount();
});

it.each([true, false])('reviews preset setup before Create with tools configured (%s)', async (withTools) => {
    const config = '[tools]\nnode = "22.14.0"\npython = "3.13"';
    const onConfirm = vi.fn();
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => { showManagedCreationReview({ name: 'Host', server: { title: 'Host', spec: 'Server', mark: null },
        preset: { name: 'Build tools', revision: 1 }, scope: null, confirmLabel: 'Create', onConfirm, onEditSetup: vi.fn(),
        projection: { ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [recipe.id]: recipe } },
        setup: {
            items: [{ kind: 'setupRecipe', selection: { ref, inputs: { maximumUse: '2G' } } }],
            ...(withTools ? { toolchain: { adapterId: 'mise', config } } : {}),
        },
    }); });
    const filesRow = 'managed-config.review.files';
    const summaryText = screen.getTextContent();
    expect(summaryText).toContain(t('machinePresets.setup.tab.recipesSetup'));
    expect(summaryText).toContain(t('machinePresets.setup.itemCount', { count: withTools ? 2 : 1 }));
    expect(summaryText).not.toContain(config);
    if (withTools) {
        expect(screen.findByTestId(filesRow)).not.toBeNull();
        await screen.pressByTestIdAsync(filesRow);
        expect(screen.getTextContent()).toContain(`mise · ${config}`);
    } else {
        expect(screen.findByTestId(filesRow)).toBeNull();
    }
    expect(onConfirm).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('managed-config.review.confirm');
    expect(onConfirm).toHaveBeenCalledOnce();
    await screen.unmount();
});

it('collects required selected recipe inputs before the first effects Plan and carries the reviewed source copy into Apply', async () => {
    const dispose = publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [recipe.id]: recipe } }));
    const requests: unknown[] = [];
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineSetupPlan: async ({ input }) => {
        requests.push(input);
        const single = 'targets' in input ? null : input;
        // An effects Plan addresses the scripts its Apply runs; this preset runs none.
        return MachineSetupPlanResultV1Schema.parse({ desiredRevision: 0,
            sources: single?.sources ?? [{ kind: 'direct', setup: {} }], support: [], exclusions: [],
            ...(single?.mode === 'effects' ? { recipePlans: [], review: { target: { homeId: 'home', machineId: 'machine' },
                administratorRequired: false, downtime: 'none', presetUpdateEffects: { toolchain: false, scripts: [] } } } : {}),
        });
    } }));
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let prepared: Awaited<ReturnType<typeof prepareMachineSetupPresetApplyInput>> | undefined;
    let pending: Promise<void>;
    await act(async () => { pending = prepareMachineSetupPresetApplyInput({ executeAction: executor.execute, context: { surface: 'ui', serverId: 'fixture-home', expectedAccountId: 'owner' },
        homeId: 'home', machineId: 'machine', preset: createPlainManagedMachinePresetFixture({ id: 'preset', homeId: 'home', revision: 1, name: 'Saved setup', owner: { kind: 'account', accountId: 'owner' }, setup: { items: [
            { kind: 'setupRecipe', selection: { ref, inputs: {} } },
        ] } }).opened, isCurrent: () => true }).then(value => { prepared = value; }); });
    expect(requests).toHaveLength(0);
    const field = screen.tree.findAll(node => node.props?.testID === 'machine-setup-inputs.0.maximumUse'
        && typeof node.props.onChangeText === 'function')[0];
    expect(field).toBeDefined();
    await act(async () => { field!.props.onChangeText('2G'); });
    await screen.pressByTestIdAsync('machine-setup-inputs.confirm');
    await act(async () => { await pending!; });
    expect(prepared).toMatchObject({ ok: true, input: { targets: [{ sources: [
        { kind: 'accountPresetOpaque', presetId: 'preset', presetRevision: 1, contentEncryptionMode: 'plain', presetContentOverride: { content: { t: 'plain', v: { setup: { items: [{ selection: { inputs: { maximumUse: '2G' } } }] } } } } },
        { kind: 'direct' },
    ] }] } });
    await screen.unmount();
    dispose();
});

it('prepares bundled presets without account-preset operation metadata', async () => {
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineSetupPlan: async ({ input }) => {
        const single = 'targets' in input ? null : input;
        return MachineSetupPlanResultV1Schema.parse({ desiredRevision: 0,
            sources: single?.sources ?? [{ kind: 'direct', setup: {} }], support: [], exclusions: [],
            ...(single?.mode === 'effects' ? { recipePlans: [] } : {}),
        });
    } }));
    const prepared = await prepareMachineSetupPresetApplyInput({ executeAction: executor.execute,
        context: { surface: 'ui', serverId: 'fixture-home', expectedAccountId: 'owner' },
        homeId: 'home', machineId: 'machine', preset: { kind: 'bundledPreset',
            ref: { pluginId: 'example.setup', localId: 'secure', revision: '1' }, setup: {} }, isCurrent: () => true });
    expect(prepared).toMatchObject({ ok: true, input: { targets: [{
        sources: [{ kind: 'bundledPreset' }, { kind: 'direct' }],
    }] } });
    if (!prepared || !prepared.ok) throw new Error('Expected bundled preset preparation to succeed');
    expect(prepared.input.targets[0]).not.toHaveProperty('preset');
});

it('keeps every asked question on screen while its answer is typed, corrected and refused', async () => {
    const accessRef = { pluginId: 'example.host', recipeId: 'access', revision: '1' };
    const access = { id: 'example.host/access', pluginId: accessRef.pluginId, pluginVersion: '1', definition: MachineRecipeV1Schema.parse({
        id: accessRef.recipeId, revision: accessRef.revision, title: 'Access',
        inputSchema: { type: 'object', properties: { port: { type: 'integer', minimum: 1 }, owner: { type: 'string', minLength: 1 },
            key: { type: 'string', pattern: '^ssh-' } }, required: ['port', 'owner', 'key'], additionalProperties: false },
        inputHints: { fields: [{ path: 'port', title: 'Port', widget: 'integer', defaultValue: 22 },
            { path: 'owner', title: 'Who keeps access', widget: 'text', required: true },
            { path: 'key', title: 'Public key', widget: 'text', required: true }] }, steps: [],
    }) };
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [access.id]: access } })));
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let pending: ReturnType<typeof reviewMachineSetupRecipeInputs>;
    await act(async () => { pending = reviewMachineSetupRecipeInputs({ setup: { items: [{ kind: 'setupRecipe', selection: { ref: accessRef, inputs: {} } }] },
        context: { surface: 'ui', serverId: 'fixture-home', expectedAccountId: 'owner' }, isCurrent: () => true }); });
    const field = (path: string) => screen.tree.findAll(node => node.props?.testID === `machine-setup-inputs.0.${path}`
        && typeof node.props.onChangeText === 'function')[0];
    const canContinue = () => screen.findByTestId('machine-setup-inputs.confirm')?.props.disabled === false;
    for (const [path, value] of [['owner', 'a'], ['owner', 'al'], ['owner', ''], ['owner', 'alice'], ['key', 's'], ['key', 'rsa'], ['key', 'ssh-ed25519 AAAA']] as const) {
        const input = field(path);
        expect(input, `${path} before ${JSON.stringify(value)}`).toBeDefined();
        await act(async () => { input!.props.onChangeText(value); });
        expect(field('owner'), `owner after ${path}=${JSON.stringify(value)}`).toBeDefined();
        expect(field('key'), `key after ${path}=${JSON.stringify(value)}`).toBeDefined();
        // The value the recipe already decided is never pulled in by a half-typed answer elsewhere.
        expect(field('port')).toBeUndefined();
        expect(canContinue()).toBe(value === 'ssh-ed25519 AAAA');
    }
    await screen.pressByTestIdAsync('machine-setup-inputs.confirm');
    expect((await pending!)?.items?.[0]).toMatchObject({ selection: { inputs: { port: 22, owner: 'alice', key: 'ssh-ed25519 AAAA' } } });
    await screen.unmount();
});

it('cancels input review without planning or changing the preset', async () => {
    const dispose = publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [recipe.id]: recipe } }));
    const requests: unknown[] = [];
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineSetupPlan: async ({ input }) => {
        requests.push(input);
        return MachineSetupPlanResultV1Schema.parse({ desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], support: [], exclusions: [] });
    } }));
    const preset = createPlainManagedMachinePresetFixture({ id: 'preset', homeId: 'home', revision: 1, name: 'Saved setup', owner: { kind: 'account', accountId: 'owner' }, setup: { items: [{ kind: 'setupRecipe' as const, selection: { ref, inputs: {} } }] } }).opened;
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let pending: ReturnType<typeof prepareMachineSetupPresetApplyInput>;
    await act(async () => { pending = prepareMachineSetupPresetApplyInput({ executeAction: executor.execute,
        context: { surface: 'ui', serverId: 'fixture-home', expectedAccountId: 'owner' }, homeId: 'home', machineId: 'machine', preset, isCurrent: () => true }); });
    await screen.pressByTestIdAsync('machine-setup-inputs.cancel');
    expect(await pending!).toBeNull();
    expect(requests).toHaveLength(0);
    const item = preset.setup?.items?.[0];
    if (item?.kind !== 'setupRecipe') throw new Error('Expected retained setup recipe');
    expect(item.selection.inputs).toEqual({});
    await screen.unmount();
    dispose();
});

it('asks a preset only its unanswered questions and plans with each recipe’s declared defaults', async () => {
    const bansRef = { pluginId: 'example.host', recipeId: 'bans', revision: '1' };
    const bans = { id: 'example.host/bans', pluginId: bansRef.pluginId, pluginVersion: '1', definition: MachineRecipeV1Schema.parse({
        id: bansRef.recipeId, revision: bansRef.revision, title: 'Bans', description: 'Ban addresses that keep failing to sign in.',
        inputSchema: { type: 'object', properties: { port: { type: 'integer', minimum: 1 }, owner: { type: 'string', minLength: 1 } },
            required: ['port', 'owner'], additionalProperties: false },
        inputHints: { fields: [{ path: 'port', title: 'Port', widget: 'integer', defaultValue: 22 },
            { path: 'owner', title: 'Who keeps access', widget: 'text', required: true }] }, steps: [],
    }) };
    const dispose = publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [bans.id]: bans } }));
    const requests: unknown[] = [];
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ machineSetupPlan: async ({ input }) => {
        requests.push(input);
        const single = 'targets' in input ? null : input;
        return MachineSetupPlanResultV1Schema.parse({ desiredRevision: 0,
            sources: single?.sources ?? [{ kind: 'direct', setup: {} }], support: [], exclusions: [],
            ...(single?.mode === 'effects' ? { recipePlans: [] } : {}),
        });
    } }));
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    let prepared: Awaited<ReturnType<typeof prepareMachineSetupPresetApplyInput>> | undefined;
    let pending: Promise<void>;
    await act(async () => { pending = prepareMachineSetupPresetApplyInput({ executeAction: executor.execute,
        context: { surface: 'ui', serverId: 'fixture-home', expectedAccountId: 'owner' }, homeId: 'home', machineId: 'machine',
        preset: { kind: 'bundledPreset', ref: { pluginId: 'example.setup', localId: 'secure', revision: '1' },
            setup: { items: [{ kind: 'setupRecipe', selection: { ref: bansRef, inputs: {} } }] } },
        isCurrent: () => true }).then(value => { prepared = value; }); });
    const fields = (path: string) => screen.tree.findAll(node => node.props?.testID === `machine-setup-inputs.0.${path}`);
    // The decided value is not asked again; the one real question is.
    expect(fields('port')).toHaveLength(0);
    const owner = fields('owner').find(node => typeof node.props.onChangeText === 'function');
    expect(owner).toBeDefined();
    await act(async () => { owner!.props.onChangeText('alice'); });
    await screen.pressByTestIdAsync('machine-setup-inputs.confirm');
    await act(async () => { await pending!; });
    expect(prepared).toMatchObject({ ok: true, input: { targets: [{ sources: [
        { kind: 'bundledPreset', setup: { items: [{ selection: { inputs: { port: 22, owner: 'alice' } } }] } },
        { kind: 'direct' },
    ] }] } });
    await screen.unmount();
    dispose();
});
