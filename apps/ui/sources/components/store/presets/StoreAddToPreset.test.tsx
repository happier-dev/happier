import * as React from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { ManagedMachinePresetListInputV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginSettingSetupObservation } from '@/components/settings/plugins/model/pluginSettingSetupObservation';
import type { StorePresetChoice } from './StoreAddToPreset';
import type { StorePresetDoorItem } from './storePresetDoor';

vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPush } }).module;
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
const { StoreAddToPresetButton, StorePresetEditorHandoff } = await import('./StoreAddToPreset');
const { StoreListingPaneTitleContext } = await import('../storeListingPaneTitle');
beforeEach(async () => { await home.reset(); });
afterEach(() => standardCleanup());

const item = { kind: 'softwareRecipe' as const,
    selection: { ref: { pluginId: 'happier.machine.recipes', recipeId: 'google-chrome', revision: '1' }, inputs: {} } };
const settings: readonly PluginSettingSetupObservation[] = [
    { field: { key: 'workspace', title: 'Workspace', secretCustody: null, required: true }, status: 'missing' },
];

it.each(['press', 'command'] as const)('opens the setup row and both recipe choices by %s', async (entry) => {
    const { PluginSetupSection } = await import('@/components/settings/plugins/detail/PluginSetupSection');
    const { MachineProvisionerPicker } = await import('@/components/settings/machines/managed/MachineProvisionerPicker');
    const { ManagedMachineConfigurationView } = await import('@/components/settings/machines/managed/ManagedMachineConfigurationView');
    const { storage } = await import('@/sync/domains/state/storage');
    const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { Modal } = await import('@/modal');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { buildPluginDetailRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
        await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
    const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { t } = await import('@/text');
    const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } =
        await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { pluginId, recipeId, revision } = item.selection.ref;
    const serverIdentityId = 'srv_installed_recipe';
    const serverUrl = 'https://installed-recipe.test';
    const serverId = await home.addHome({ name: 'Recipe Home', serverUrl,
        serverIdentityId, accountId: 'owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const scope = { serverId, accountId: 'owner' };
    if (entry === 'command') {
        await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await restoreConnectionToActiveServer((await TokenStorage.getCredentialsForServerUrl(serverUrl))!);
    }
    await act(async () => {
        storage.getState().activateProfileScope(scope);
        await storage.getState().activateSettingsScope(scope);
        await publishMachineInventoryForTest(scope, [
            createMachineFixture({ id: 'first-machine', metadata: createMachineMetadataFixture({ displayName: 'First Machine' }), activeAt: Date.now() }),
            createMachineFixture({ id: 'chosen-machine', metadata: createMachineMetadataFixture({ displayName: 'Chosen Machine' }), activeAt: Date.now() }),
        ]);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    });
    const preset = createPlainManagedMachinePresetFixture({ homeId: serverIdentityId, id: 'ready', name: 'Ready to add',
        owner: { kind: 'account', accountId: scope.accountId }, revision: 3, setup: { scripts: [{ body: 'echo ready' }] } });
    const contains = createPlainManagedMachinePresetFixture({ homeId: serverIdentityId, id: 'contains', name: 'Already added',
        owner: { kind: 'account', accountId: scope.accountId }, revision: 1, setup: { items: [item] } });
    home.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset, contains] } });
    onTestFinished(() => { publishAppliedActiveServerRuntimeAvailability(false); });
    const projection = PluginProjectionV2Schema.parse({
        v: 2, generation: 1, agentsById: {}, familiesById: {
            machineRecipes: { family: 'machineRecipes', entriesById: {
                [`${pluginId}/${recipeId}`]: {
                    id: `${pluginId}/${recipeId}`, pluginId, pluginVersion: '1.0.0',
                    definition: { id: recipeId, revision, title: 'Set up browser', software: true,
                        inputSchema: { type: 'object', properties: {}, additionalProperties: false }, steps: [] },
                },
            } },
        },
    });
    const showModal = vi.fn(() => 'recipe-review');
    const releaseHost = Modal.registerProvider({
        showModal, hideModal: () => {}, hideAllModals: () => {}, updateCustomModalProps: () => {},
    });
    onTestFinished(releaseHost);
    function InstalledRecipe() {
        const [preset, setPreset] = React.useState<Readonly<{ choice: StorePresetChoice; item: StorePresetDoorItem }> | null>(null);
        return preset
            ? <StorePresetEditorHandoff {...preset} onReturn={() => setPreset(null)} />
            : <PluginSetupSection pluginId={pluginId} title="Machine tools" host="app" projection={projection}
                machineId="first-machine" serverId={serverId} settings={settings} testID="recipe-setup"
                onAddToPreset={(choice, item) => setPreset({ choice, item })} />;
    }
    function Publication() {
        const commands = useCurrentUiContextComposedCommands();
        usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
        return null;
    }
    const screen = entry === 'press'
        ? await renderScreen(<InstalledRecipe />)
        : await renderMountedCurrentUiContext(
            <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
                <Publication />
                <InstalledRecipe />
            </CurrentUiContextCommandsProvider>,
        );
    const caller = { serverId, surface: 'agent' as const, authority: 'account_automation' as const };
    const executor = createDefaultActionExecutor();
    async function listCommands() {
        const read = await executor.execute('ui.current_context.read', {}, caller);
        if (!read.ok) throw new Error(`Current UI read failed: ${JSON.stringify(read)}`);
        return (read.result as { commands: readonly { id: string; title: string }[] }).commands;
    }
    async function select(testID: string, title: string) {
        if (entry === 'press') {
            await act(async () => screen.pressByTestId(testID));
            return;
        }
        const command = (await listCommands()).find(row => row.title === title);
        expect(command, title).toBeDefined();
        await act(async () => {
            await expect(executor.execute(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, { commandId: command!.id }, caller))
                .resolves.toMatchObject({ ok: true });
        });
    }
    const choose = `${t('settingsPlugins.surfaces.setupChoose')}: Workspace`;
    const useOnMachine = `${t('settingsPlugins.surfaces.setupUseOnMachine')}: Set up browser`;
    const runOnChosenMachine = `${t('settingsPlugins.surfaces.setupRunNow')}: Chosen Machine`;
    const addToReadyPreset = `${t('settingsPlugins.surfaces.setupAddToPresetSetup')}: Ready to add`;
    const addToDisabledPreset = `${t('settingsPlugins.surfaces.setupAddToPresetSetup')}: Already added`;
    const newPreset = t('capabilities.store.softwarePage.presetsNew');
    if (entry === 'command') {
        const titles = (await listCommands()).map(row => row.title);
        expect(titles).toContain(`${t('settingsPlugins.surfaces.setupSkip')}: Workspace`);
        expect.soft(titles).toContain(choose);
        expect.soft(titles).toContain(useOnMachine);
        expect(titles).not.toContain(runOnChosenMachine);
        expect(titles).not.toContain(addToReadyPreset);
    }
    routerPush.mockClear();
    await select('recipe-setup.["setting","workspace",null,null].action', choose);
    expect(routerPush).toHaveBeenCalledWith(buildPluginDetailRoute('app', pluginId, null, 'workspace',
        { serverId, machineId: 'first-machine' }));

    const trigger = screen.root.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('recipe-setup.') && node.props.testID.endsWith('.use')
        && typeof node.props.onPress === 'function')[0];
    expect(trigger).toBeDefined();
    const prefix = trigger!.props.testID as string;
    expect(home.requestsFor('/v1/machines/presets/list')).toHaveLength(0);
    await select(prefix, useOnMachine);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}.machine.chosen-machine`)).not.toBeNull());
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}.preset.ready`)).not.toBeNull());
    if (entry === 'command') {
        const titles = (await listCommands()).map(row => row.title);
        expect(titles).toContain(addToReadyPreset);
        expect(titles).not.toContain(addToDisabledPreset);
    }
    await select(`${prefix}.machine.chosen-machine`, runOnChosenMachine);
    await waitForHomeGovernance(() => expect(showModal).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
        intent: 'recipe', item, scope: { serverId: serverIdentityId, accountId: scope.accountId }, machineId: 'chosen-machine',
    }) })));

    if (entry === 'command') {
        expect((await listCommands()).map(row => row.title)).not.toContain(runOnChosenMachine);
    }
    await select(prefix, useOnMachine);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}.preset.ready`)).not.toBeNull());
    await select(`${prefix}.preset.ready`, addToReadyPreset);
    const editor = () => screen.findAllByType(ManagedMachineConfigurationView)[0]?.props;
    await waitForHomeGovernance(() => expect(editor()).toMatchObject({ serverId: serverIdentityId, presetId: 'ready',
        presetContinuation: { item, preset: { id: 'ready', revision: 3 }, draft: { name: 'Ready to add' } } }));
    await act(async () => editor()?.presetContinuation?.onReturn?.());

    await select(prefix, useOnMachine);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}.new`)).not.toBeNull());
    await select(`${prefix}.new`, newPreset);
    const pickers = () => screen.findAllByType(MachineProvisionerPicker);
    await waitForHomeGovernance(() => expect(pickers()[0]?.props).toMatchObject({ serverId: serverIdentityId, presetOnly: true }));
    const provisioner = 'acme.cloud/vm';
    await act(async () => pickers()[0]?.props.onSelectProvisioner?.({ serverId: serverIdentityId, provisioner }));
    expect(screen.findAllByType(ManagedMachineConfigurationView)[0]?.props).toMatchObject({
        serverId: serverIdentityId, provisioner, presetOnly: true, presetContinuation: { item, draft: { name: '' } },
    });
});

it('keeps a shared preset visible until its recipient key arrives', async () => {
    const { addSealingAccountHomeForTests } = await import('@/dev/testkit/harness/accountResourceRecipient');
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
    const { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } =
        await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { getRandomBytes } = await import('@/platform/cryptoRandom');
    const { storage } = await import('@/sync/domains/state/storage');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 } =
        await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const { StorePresetsShelf } = await import('./StorePresetsShelf');
    const { t } = await import('@/text');
    const accountId = 'member';
    const homeId = 'srv_shared_tools';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(43), 'base64url') };
    const { serverId, currentness } = await addSealingAccountHomeForTests(home, { name: 'Team presets',
        serverUrl: 'https://shared-tools.test', serverIdentityId: homeId, accountId, currentAccount: true, credentials });
    await act(async () => { await storage.getState().activateSettingsScope({ serverId, accountId }); });
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const id = 'shared-tools';
    const setup = { scripts: [{ body: 'echo ready' }] };
    const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId, encryption, preset: {
        presetId: id, teamId: 'team', content: { v: 1, name: 'Shared tools', setup }, randomBytes: getRandomBytes,
        recipientCensus: [createManagedPresetRecipientCensusFixture({
            accountId, currentness, contentPublicKey: encryption.contentDataKey,
        })],
    } });
    const ready = createPlainManagedMachinePresetFixture({ id: 'personal', homeId, name: 'Personal tools',
        revision: 1, owner: { kind: 'account', accountId }, setup });
    const shared = { id, homeId, revision: 1, owner: { kind: 'team', teamId: 'team' },
        contentEncryptionMode: 'e2ee', ...sealed };
    let listed: readonly (typeof shared | typeof ready)[] = [{ ...shared, recipients: [] }];
    home.answer(serverId, '/v1/machines/presets/list', { select: () => ({ body: { kind: 'listed', presets: listed } }) });
    async function publishList(presets: typeof listed) {
        listed = presets;
        await act(async () => publishHomeAccountChange(serverId, [MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1],
            { source: 'socket', changeKinds: ['account'] }));
    }

    const onChoose = vi.fn();
    const screen = await renderScreen(<>
        <StorePresetsShelf presented query="" />
        <StoreAddToPresetButton serverId={serverId} item={item} name="Google Chrome" onChoose={onChoose} testID="shared-door" />
    </>);
    await screen.pressByTestIdAsync('shared-door');
    const row = `store.kind.software.row.preset:${serverId}:${id}`;
    const choice = `shared-door.preset.${id}`;
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.software.presets.empty')).toBeNull();
        const shelfRow = screen.findHostByTestId(row);
        expect(shelfRow).not.toBeNull();
        const props = shelfRow!.props;
        const disabled = props.disabled ?? props.accessibilityState?.disabled ?? props['aria-disabled'];
        expect(disabled === true || typeof props.onPress !== 'function').toBe(true);
        expect(screen.getTextContent(screen.findByTestId(row)!)).toContain(t('machinePresets.keyPendingReason'));
        expect(screen.findByTestId(choice)?.props.disabled).toBe(true);
    });

    await publishList([ready, ...listed]);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('shared-door.preset.personal')).not.toBeNull();
        expect(screen.findByTestId(choice)?.props.disabled).toBe(true);
    });
    await publishList([ready, shared]);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(choice)).not.toBeNull();
        expect(screen.findByTestId(choice)?.props.disabled).not.toBe(true);
    });
    await screen.pressByTestIdAsync(choice);
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ serverId, preset: expect.objectContaining({ id, name: 'Shared tools' }) }));
    routerPush.mockClear();
    await screen.pressByTestIdAsync(row);
    expect(routerPush).toHaveBeenCalledWith(expect.stringContaining(id));
});

it('keeps preset Retry visible when the Software search has no matched preset', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { StorePresetsShelf } = await import('./StorePresetsShelf');
    const { t } = await import('@/text');
    const accountId = 'owner';
    const serverId = await home.addHome({ name: 'Presets', serverUrl: 'https://filtered-presets.test',
        serverIdentityId: 'srv_filtered_presets', accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    await act(async () => { await storage.getState().activateSettingsScope({ serverId, accountId }); });
    let available = false;
    const path = '/v1/machines/presets/list';
    home.answer(serverId, path, { select: () => available ? { body: { kind: 'listed', presets: [] } }
        : { status: 503, body: { error: 'unavailable' } } });
    const screen = await renderScreen(<StorePresetsShelf presented query="no such preset" />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.software.presets.state')).not.toBeNull());
    available = true;
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const failure = screen.root.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'store.software.presets.state');
    expect(failure?.props.action?.label).toBe(t('common.retry'));
    await act(async () => { await failure?.props.action?.onPress(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.software.presets')).toBeNull());
    expect(home.requestsFor(path).length).toBeGreaterThan(1);
});

it('reads one of two preset pages on open and keeps both pages after Load more', async () => {
    const homeId = 'srv_picker_pages';
    const accountId = 'owner';
    const serverId = await home.addHome({ name: 'Presets', serverUrl: 'https://picker-pages.test',
        serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const presets = Array.from({ length: 51 }, (_, index) => createPlainManagedMachinePresetFixture({
        id: 'preset-' + index, homeId, owner: { kind: 'account', accountId }, name: 'Preset ' + index, revision: 1,
        setup: { scripts: [{ body: 'echo ready' }] },
    }));
    home.answer(serverId, '/v1/machines/presets/list', { select: raw => {
        // The Home pages only a list that names a limit.
        const { cursor, limit } = ManagedMachinePresetListInputV1Schema.parse(raw);
        const rest = cursor === 'next' ? presets.slice(50) : presets;
        return { body: limit === undefined || rest.length <= limit
            ? { kind: 'listed', presets: rest }
            : { kind: 'listed', presets: rest.slice(0, limit), cursor: 'next' } };
    } });
    const onChoose = vi.fn();
    const screen = await renderScreen(<StoreAddToPresetButton serverId={serverId} item={item} name="Google Chrome"
        onChoose={onChoose} testID="paged-door" />);
    const menu = () => screen.tree.findAll(node => node.props.testID === 'paged-door.menu' && typeof node.props.onSelect === 'function')[0]!;
    const items = () => menu().props.items as readonly { id: string; testID?: string; keepMenuOpen?: boolean }[];
    const requests = () => home.requestsFor('/v1/machines/presets/list');
    expect(requests()).toHaveLength(0);
    await act(async () => menu().props.onOpenChange(true));
    await waitForHomeGovernance(() => expect(items()).toContainEqual(expect.objectContaining({ id: 'preset-49' })));
    expect(requests()).toHaveLength(1);
    expect(items().some(entry => entry.id === 'preset-50')).toBe(false);
    // Select the menu item through the same callback used when its virtualized row is visible.
    const more = items().find(entry => entry.testID === 'paged-door.more');
    expect(more).toMatchObject({ keepMenuOpen: true });
    await act(async () => menu().props.onSelect(more!.id));
    await waitForHomeGovernance(() => expect(items()).toContainEqual(expect.objectContaining({ id: 'preset-50' })));
    expect(requests()).toHaveLength(2);
    expect(requests()[1]?.input).toMatchObject({ cursor: 'next' });
    expect(menu().props.open).toBe(true);
    expect(items()).toContainEqual(expect.objectContaining({ id: 'preset-0' }));
    expect(onChoose).not.toHaveBeenCalled();
    await act(async () => menu().props.onOpenChange(false));
    await act(async () => menu().props.onOpenChange(true));
    expect(requests()).toHaveLength(2);
    expect(items()).toContainEqual(expect.objectContaining({ id: 'preset-50' }));

    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 } =
        await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const { flushHookEffects } = await import('@/dev/testkit');
    await act(async () => menu().props.onOpenChange(false));
    presets[0] = createPlainManagedMachinePresetFixture({ id: 'preset-0', homeId, owner: { kind: 'account', accountId },
        name: 'Updated preset', revision: 2, setup: { scripts: [{ body: 'echo ready' }] } });
    await act(async () => publishHomeAccountChange(serverId, [MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1],
        { source: 'socket', changeKinds: ['account'] }));
    await flushHookEffects();
    expect(requests()).toHaveLength(2);
    await act(async () => menu().props.onOpenChange(true));
    await waitForHomeGovernance(() => expect(items()).toContainEqual(expect.objectContaining({ id: 'preset-0', title: 'Updated preset' })));
});

it('says why its presets could not be read, with Retry, instead of an empty menu', async () => {
    const door = await renderScreen(<StoreAddToPresetButton serverId="srv" item={item} name="Google Chrome"
        onChoose={() => {}} testID="door" />);
    const menu = () => door.tree.findAll(node => node.props.testID === 'door.menu' && typeof node.props.onSelect === 'function')[0]!;
    await act(async () => menu().props.onOpenChange(true));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    // Every saved preset read in this harness resolves unavailable (no bound Account on this server).
    const state = menu().props.header as React.ReactElement<{ testID: string }>;
    expect(state?.props.testID).toBe('door.state');
    expect(typeof (state.props as { onRetry?: unknown }).onRetry).toBe('function');
    expect(menu().props.items.map((entry: { id: string }) => entry.id)).toEqual(['store.preset.new']);
    await door.unmount();
});

it('starts a new preset from the door with the picked item already in it, and Cancel goes back', async () => {
    const onChoose = vi.fn();
    const door = await renderScreen(<StoreAddToPresetButton serverId="srv" item={item} name="Google Chrome"
        onChoose={onChoose} testID="door" />);
    const menu = door.tree.findAll(node => node.props.testID === 'door.menu' && typeof node.props.onSelect === 'function')[0]!;
    await act(async () => menu.props.onSelect('store.preset.new'));
    expect(onChoose).toHaveBeenCalledWith({ serverId: 'srv', preset: null, itemName: 'Google Chrome' });
    await door.unmount();

    const onReturn = vi.fn();
    const setPaneTitle = vi.fn();
    const screen = await renderScreen(<StoreListingPaneTitleContext.Provider value={setPaneTitle}>
        <StorePresetEditorHandoff choice={{ serverId: 'srv', preset: null, itemName: 'Google Chrome' }} item={item} onReturn={onReturn} />
    </StoreListingPaneTitleContext.Provider>);
    // The person sees why they are here: the picked item joins this new preset's Setup (Store delta 2 fix 5).
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Google Chrome'));
    // The listing pane is titled for the editor it handed its room to, never the kind word again.
    expect(setPaneTitle).toHaveBeenLastCalledWith(expect.stringMatching(/\S/));
    // First the same provider picker the Presets page uses, kept in place so the item travels with it.
    const picker = screen.tree.findAll(node => typeof node.props.onSelectProvisioner === 'function')[0]!;
    expect(picker.props.presetOnly).toBe(true);
    await act(async () => picker.props.onSelectProvisioner({ serverId: 'srv', provisioner: 'acme.cloud/vm' }));
    const editor = screen.tree.findAll(node => node.props.presetContinuation !== undefined)[0]!;
    expect(editor.props).toMatchObject({ serverId: 'srv', provisioner: 'acme.cloud/vm', presetOnly: true });
    expect(editor.props.presetId).toBeUndefined();
    expect(editor.props.presetContinuation).toMatchObject({ item, draft: { name: '' } });
    expect(editor.props.presetContinuation.preset).toBeUndefined();
    await screen.unmount();
    expect(setPaneTitle).toHaveBeenLastCalledWith(null);

    const back = await renderScreen(<StorePresetEditorHandoff choice={{ serverId: 'srv', preset: null }} item={item}
        onReturn={onReturn} />);
    await act(async () => back.pressByTestId('store.preset.new.cancel'));
    expect(onReturn).toHaveBeenCalledTimes(1);
    await back.unmount();
});

it('saves and reads back the carried Software with the exact Lima #131 fields and no mounts edit', async () => {
    const { LIMA_PLUGIN } = await import('../../../../../../packages/plugins/machine-lima/src/manifest');
    const { DEVCONTAINER_PLUGIN } = await import('../../../../../../packages/plugins/devcontainer/src/manifest');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(LIMA_PLUGIN.manifest);
    const { installBundledPluginUiDeclarationsForTests } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
    onTestFinished(installBundledPluginUiDeclarationsForTests([{ pluginId: manifest.id, pluginVersion: manifest.version,
        packageName: '@happier-dev/plugins-machine-lima', displayName: 'Lima Machines', entriesById: {}, normalizedManifest: manifest },
        { pluginId: DEVCONTAINER_PLUGIN.manifest.id, pluginVersion: DEVCONTAINER_PLUGIN.manifest.version,
            packageName: '@happier-dev/plugins-devcontainer', displayName: 'Docker container Machines', entriesById: {},
            normalizedManifest: PluginPortableReleaseManifestV1Schema.parse(DEVCONTAINER_PLUGIN.manifest) }]));
    const serverId = await home.addHome({ name: 'Recipes', serverUrl: 'https://recipes.example.test',
        serverIdentityId: 'srv_recipes', accountId: 'owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState({ machineListByServerId: { [serverId]: [] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const { ManagedMachinePresetCreateInputV1Schema, ManagedMachinePresetRecipientCensusInputV1Schema,
        ManagedMachinePresetRecipientCensusResultV1Schema, ManagedMachinePresetV1Schema, PresetMutationResultV1Schema } =
        await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const descriptor = manifest.contributes.machineProvisioners[0]!;
    const provisioner = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: descriptor.id });
    const onReturn = vi.fn();
    // Written by the boundary handler; a holder keeps the closure write visible to control flow.
    const persisted: { preset: ReturnType<typeof ManagedMachinePresetV1Schema.parse> | null } = { preset: null };
    const runtime = await import('@/utils/system/runtimeFetch');
    const runtimeHost = vi.spyOn(runtime, 'readRuntimeFetchHost');
    onTestFinished(() => runtimeHost.mockRestore());
    routerPush.mockClear();
    const screen = await renderScreen(<StorePresetEditorHandoff choice={{ serverId, preset: null }} item={item} onReturn={onReturn} />);
    try {
        const row = `managed-picker.provisioners.local.${provisioner}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(row), screen.getTextContent()).not.toBeNull());
        await act(async () => screen.pressByTestId(screen.findByTestId(`${row}.action`) ? `${row}.action` : row));
        const setup = () => screen.tree.findAll(node => node.props.testID === 'managed-config.setup'
            && typeof node.props.onChange === 'function')[0]?.props.setup;
        await waitForHomeGovernance(() => expect(setup(), screen.getTextContent()).toMatchObject({ items: [item] }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.field:store')).not.toBeNull());
        expect(screen.findByTestId('managed-config.create')?.props.disabled).toBe(true);
        for (const [field, value] of Object.entries({ store: '/home/happier/.lima', image: 'https://images.example.test/lima.qcow2',
            cpus: '4', memoryGiB: '4', diskGiB: '100' })) {
            await act(async () => screen.changeTextByTestId(`managed-config.field:${field}`, value));
        }
        // Enum fields use the production field-selection contract, just like a press in their menu.
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        const form = screen.tree.findAllByType(ActionInputFields)[0]!;
        await act(async () => form.props.onPatch({ arch: 'x86_64', vmType: 'qemu' }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.create')?.props.disabled, screen.getTextContent()).toBe(false));
        expect(form.props.input.mounts).toEqual([]);
        home.answer(serverId, '/v1/machines/presets/recipient-census', { select: value => {
            ManagedMachinePresetRecipientCensusInputV1Schema.parse(value);
            return { body: ManagedMachinePresetRecipientCensusResultV1Schema.parse({
                kind: 'ready', contentEncryptionMode: 'plain', recipients: [],
            }) };
        } });
        home.answer(serverId, '/v1/machines/presets/create', { select: value => {
            const input = ManagedMachinePresetCreateInputV1Schema.parse(value);
            persisted.preset = ManagedMachinePresetV1Schema.parse({ ...input, revision: 1 });
            return { body: PresetMutationResultV1Schema.parse({ kind: 'saved', preset: persisted.preset }) };
        } });
        await act(async () => screen.pressByTestId('managed-config.create'));
        await waitForHomeGovernance(() => expect(onReturn).toHaveBeenCalledTimes(1));
        expect(home.requestsFor('/v1/machines/presets/recipient-census')).toHaveLength(1);
        const request = ManagedMachinePresetCreateInputV1Schema.parse(home.requestsFor('/v1/machines/presets/create')[0]?.input);
        expect(request).toMatchObject({ contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: {
            setup: { items: [item] }, launch: { provider: { pluginId: manifest.id, localId: descriptor.id },
                choices: { store: '/home/happier/.lima', image: 'https://images.example.test/lima.qcow2',
                    arch: 'x86_64', vmType: 'qemu', cpus: 4, memoryGiB: 4, diskGiB: 100, mounts: [] } },
        } } });
        expect(request).not.toHaveProperty('launch');
        expect(request).not.toHaveProperty('setup');
        expect(runtimeHost).not.toHaveBeenCalled();
        expect(routerPush).not.toHaveBeenCalled();
        expect(home.requests.filter(request => /machines\.provisioners\.(check|options)|machines\.managed\.acquire/.test(request.path))).toHaveLength(0);
        expect(home.requestsFor('/v4/connect/qualified/accounts')).toHaveLength(0);
    } finally { await screen.unmount(); }

    const saved = persisted.preset;
    if (!saved) throw new Error('Expected persisted Lima preset');
    home.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: saved } });
    const { createMachinePresetCollectionClient } = await import('@/sync/ops/machines/machinePresetCollectionClient');
    const readBack = await createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_recipes')
        .read('machines.presets.get', { homeId: 'srv_recipes', id: saved.id });
    if (readBack.kind !== 'succeeded' || readBack.value.kind !== 'found') throw new Error('Expected persisted Lima preset readback');
    expect(readBack.value.preset.launch?.choices).toMatchObject({ store: '/home/happier/.lima',
        image: 'https://images.example.test/lima.qcow2', arch: 'x86_64', vmType: 'qemu',
        cpus: 4, memoryGiB: 4, diskGiB: 100, mounts: [] });
    expect(home.requestsFor('/v1/machines/presets/get')).toHaveLength(1);

    // A second local descriptor takes the same authoring path; its native review digest is never a user field.
    const container = PluginPortableReleaseManifestV1Schema.parse(DEVCONTAINER_PLUGIN.manifest);
    const containerKey = buildQualifiedPluginContributionKey({ pluginId: container.id, localId: container.contributes.machineProvisioners[0]!.id });
    const next = await renderScreen(<StorePresetEditorHandoff choice={{ serverId, preset: null }} item={item} onReturn={onReturn} />);
    try {
        const row = `managed-picker.provisioners.local.${containerKey}`;
        await waitForHomeGovernance(() => expect(next.findByTestId(row)).not.toBeNull());
        await act(async () => next.pressByTestId(next.findByTestId(`${row}.action`) ? `${row}.action` : row));
        await waitForHomeGovernance(() => expect(next.findByTestId('managed-config.setup')).not.toBeNull());
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        const fields = next.tree.findAllByType(ActionInputFields).flatMap(form => form.props.fields);
        expect(fields.some(field => field.path === 'reviewedEffectDigest')).toBe(false);
        expect(next.findByTestId('managed-config.create')?.props.disabled).toBe(true);
    } finally { await next.unmount(); }
});

it('leaves profile publications out of a settings-only installed setup', async () => {
    const { useInstalledPluginSetup } = await import('@/components/settings/plugins/model/useInstalledPluginSetup');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { renderHook } = await import('@/dev/testkit');
    const pluginId = 'example.settings-only';
    const serverId = await home.addHome({ name: 'Settings Home', serverUrl: 'https://setup-observers.test',
        serverIdentityId: 'srv_setup_observers', accountId: 'owner', currentAccount: true, accountEncryptionMode: 'plain' });
    await act(async () => { storage.getState().activateProfileScope({ serverId, accountId: 'owner' }); });
    let projections = 0;
    const setup = await renderHook(() => {
        projections++;
        return useInstalledPluginSetup({ pluginId, host: 'app', projection: null,
            machineId: 'first-machine', serverId, settings });
    });
    expect(setup.getCurrent().rows).toMatchObject([{ kind: 'setting', fieldId: 'workspace' }]);
    projections = 0;
    await act(async () => {
        storage.setState(state => ({ profile: { ...state.profile, connectedAccountsV4: [] } }));
    });
    expect(projections).toBe(0);
});
