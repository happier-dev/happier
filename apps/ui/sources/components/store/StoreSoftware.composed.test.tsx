import { installationRecipientAnswerFixture, installationXWingFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import { afterAll, afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import sodium from 'libsodium-wrappers';
import axios from 'axios';
import { DaemonContributionRegistryProjectionDescribeRequestSchema, DaemonContributionRegistryProjectionDescribeResponseSchema,
    PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginProjectedMachineRecipeEntryV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema,
    ExternalActionExecutionAuthorizationRequestV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1,
    projectExternalActionDeploymentPreparationEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeExternalActionRequestEnvelopeDigestV1, signExternalActionApprovalInputV1,
    verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { actionInputOptionValueKey } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { MachineSetupApplyInputV1Schema, MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { getMachineSetupDesiredV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { act, changeTextTestInstance, createMachineFixture, createPlainSessionByIdResponseFixture, createSessionFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { t } from '@/text';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { StoreSoftwareList } from './catalog/storeSoftware';
import type { StoreSoftwareEntryState } from './StoreSoftwareEntry';
import type { ManagedInventoryQuery } from './inventory/useManagedInventory';

const homes = createHomeGovernanceHarness();
// The renderer has no native measurements; expose the same viewport as the Search composed harness.
vi.mock('@/components/ui/popover/measure', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/ui/popover/measure')>(),
    measureInWindow: async () => ({ x: 0, y: 0, width: 800, height: 600 }),
}));
installHomeGovernanceBoundaries(homes);
vi.doUnmock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
// Load the real receiving process graph before the per-test lifecycle starts.
const [{ createCliActionExecutorHarness }, { createHostActionOperationRuntime }, { createCombinedMachineSetupActionDeps }, { prepareMachineSetupPlanV1 }] = await Promise.all([
    import('../../../../cli/src/session/actions/createCliActionExecutorHarness'),
    import('../../../../cli/src/daemon/actionOperations/createHostActionOperationRuntime'),
    import('../../../../cli/src/machines/setup/composeMachineSetup'),
    import('../../../../cli/src/machines/setup/prepareMachineSetupPlan'),
]);
await sodium.ready;
const { storage } = await import('@/sync/domains/state/storage');
const { StoreKindScreen } = await import('./StoreKindScreen');
const { getServerProfileById, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { SoftwareListing } = await import('./StoreSoftwarePage');
let disposeLoader: (() => void) | undefined;

// Native layout boundary: page-virtualized collections need the viewport a real host reports.
const searchContentNode = {};
let searchContentRevision = 4000;
const searchRenderOptions = { createNodeMock: (node: Readonly<{ type: unknown }>) => node.type === 'ScrollView'
    ? { getInnerViewRef: () => searchContentNode, scrollTo: () => {} } : node.type === 'View' ? {} : null };
async function expectSearchRow(screen: Awaited<ReturnType<typeof renderScreen>>, rowID: string) {
    await waitForHomeGovernance(async () => {
        await act(async () => {
            for (const node of screen.root.findAll(candidate => typeof candidate.props.onScroll === 'function' && typeof candidate.props.onLayout === 'function')) {
                node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 800, height: 900 } } });
                node.props.onContentSizeChange?.(800, ++searchContentRevision);
            }
        });
        await flushHookEffects();
        expect(screen.findAllHostsByTestId(rowID).length).toBeGreaterThan(0);
    });
}

const ref = { pluginId: 'example.software', recipeId: 'package', revision: '3' };
const recipe = PluginProjectedMachineRecipeEntryV1Schema.parse({
    id: `${ref.pluginId}/${ref.recipeId}`, pluginId: ref.pluginId, pluginVersion: '1.0.0',
    definition: { id: ref.recipeId, revision: ref.revision, title: 'Exact package', software: true,
        inputSchema: { type: 'object', properties: { manager: { type: 'string', enum: ['apt', 'dnf', 'brew', 'winget'] },
            packages: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, version: { type: 'string' },
                kind: { type: 'string', enum: ['formula', 'cask'] }, source: { type: 'string' },
                scope: { type: 'string', enum: ['user', 'machine'] } }, required: ['name'], additionalProperties: false } } },
            required: ['manager', 'packages'], additionalProperties: false },
        inputHints: { fields: [{ path: 'manager', title: 'Manager', widget: 'select', options: [{ value: 'brew', label: 'Homebrew' }] }] },
        steps: [{ id: 'install', kind: 'package', manager: { kind: 'input', path: 'manager' }, packages: { kind: 'input', path: 'packages' } }],
        removeSteps: [{ id: 'remove', kind: 'package', state: 'absent', manager: { kind: 'input', path: 'manager' }, packages: { kind: 'input', path: 'packages' } }],
    },
});

beforeEach(async () => {
    await homes.reset(); network.resetRequests();
    network.setHttpResponder(async (input, init) => new URL(String(input)).pathname.startsWith('/v1/machines/') ? null : homes.request(input, init));
    disposeLoader = await installRealActionExecutorModuleLoader();
});
afterEach(async () => {
    await standardCleanup(); disposeLoader?.();
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    await serverScopedRpcSocketPool.stopAll();
});
afterAll(async () => { await network.dispose(); });

async function setup(accountEncryptionMode?: 'plain') {
    const url = 'https://store-software.test';
    await network.addHome(url, 'alice');
    const homeId = await homes.addHome({ name: 'Software Home', serverUrl: url, serverIdentityId: 'srv_software', accountId: 'alice', currentAccount: true, accountEncryptionMode });
    const profile = getServerProfileById(homeId)!;
    const scope = { serverId: homeId, accountId: 'alice' };
    const machines = Array.from({ length: 128 }, (_, i) => createMachineFixture({ id: `machine-${i}`, activeAt: Date.now() }));
    await act(async () => { await publishMachineInventoryForTest(scope, machines); });
    const target = { scope, machine: { serverIdentityId: profile.serverIdentityId!, machineId: 'machine-0' } };
    const entries = Array.from({ length: 100 }, (_, i) => i === 0 ? recipe : PluginProjectedMachineRecipeEntryV1Schema.parse({ ...recipe,
        id: `${ref.pluginId}/other-${i}`, definition: { ...recipe.definition, id: `other-${i}`, title: `Other ${i}` } }));
    const control: { targetFacts: { platform: string; arch: string }; firstMachineRecipeRevision?: string } = {
        targetFacts: { platform: 'linux', arch: 'x64' },
    };
    network.setRpcAckResponder(async request => {
        const input = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.payload);
        const targetEntries = input.machineId === 'machine-0' && control.firstMachineRecipeRevision
            ? [{ ...recipe, definition: { ...recipe.definition, revision: control.firstMachineRecipeRevision } }, ...entries.slice(1)]
            : entries;
        const selected = input.recipeRefs === undefined ? targetEntries : targetEntries.filter(entry => input.recipeRefs?.some(pick =>
            entry.pluginId === pick.pluginId && entry.definition.id === pick.recipeId && entry.definition.revision === pick.revision));
        return { ok: true, result: DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
            machineRecipeTarget: control.targetFacts,
            projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {},
                resourcesById: {}, settingsById: {}, familiesById: { machineRecipes: { family: 'machineRecipes',
                    entriesById: Object.fromEntries(selected.map(entry => [entry.id, entry])) } }, diagnostics: [] }),
        }) };
    });
    return { target, entries, homeId, control, machines };
}

async function publishSoftwareDeclarations(scope: { serverId: string; accountId: string }, entries: readonly typeof recipe[]) {
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { createEnabledMachinePluginIntentReadFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    const entry = entries[0];
    const manifest = entry ? PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, id: entry.pluginId, version: entry.pluginVersion, displayName: 'Example Software',
        runtime: { apiVersion: 1 }, entrypoints: { daemon: './dist/index.js' },
        hostAccess: { required: [], optional: [] }, contributes: { machineRecipes: entries.map(entry => entry.definition) },
    }) : null;
    const intentReads = manifest ? [{ pluginId: manifest.id, response: createEnabledMachinePluginIntentReadFixture(manifest) }] : [];
    onTestFinished(() => clearPluginAccountAvailabilityProjection());
    await act(async () => {
        replacePluginAccountAvailabilityProjection({ scope: { ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId) },
            snapshot: { availabilityCursor: 1, intentReads, materializations: [], snapshots: [] } });
    });
}

it('configures the selected journal remedy as the catalog’s Setup recipe', async () => {
    const { target, entries } = await setup();
    const { PLUGIN_MANIFEST } = await import('../../../../../packages/plugins/machine-recipes/src/manifest');
    const definition = PLUGIN_MANIFEST.contributes?.machineRecipes?.find(entry => entry.id === 'journal-reader');
    if (!definition) throw new Error('Journal reader recipe is missing');
    const value = { pluginId: PLUGIN_MANIFEST.id, recipeId: definition.id, revision: definition.revision };
    entries.push(PluginProjectedMachineRecipeEntryV1Schema.parse({ id: `${value.pluginId}/${value.recipeId}`,
        pluginId: value.pluginId, pluginVersion: PLUGIN_MANIFEST.version, definition }));
    const { StoreSoftwareEntry } = await import('./StoreSoftwareEntry');
    let detail: StoreSoftwareEntryState | undefined;
    const listing = await renderScreen(<StoreSoftwareEntry target={target} selection={{ value, label: 'Read system logs' }} demand={{ presented: true }}>
        {state => { detail = state; return null; }}
    </StoreSoftwareEntry>);
    try {
        await waitForHomeGovernance(() => expect(detail?.status).toBe('ready'));
        const inputs = { journalGroup: 'systemd-journal' };
        expect(detail?.configure(inputs)).toMatchObject({ ok: true, setup: {
            items: [{ kind: 'setupRecipe', selection: { ref: value, inputs } }],
        } });
    } finally { await listing.unmount(); }
});

it('mounts Software from the one option-demand owner: summaries only, exact selected declaration, hidden zero reads', async () => {
    const { target, entries } = await setup();
    let current: StoreSoftwareList | undefined;
    const tree = (presented: boolean) => <StoreKindScreen kind="software" input={{ query: '', softwareTarget: target }} demand={{ presented }}>
        {list => { current = list; return null; }}
    </StoreKindScreen>;
    const screen = await renderScreen(tree(false));
    expect(network.requests).toHaveLength(0);
    await screen.update(tree(true));
    await waitForHomeGovernance(() => expect({ error: current?.error, count: current?.items.length }).toEqual({ error: null, count: 102 }));
    expect(current?.items.filter(item => typeof item.value === 'object' && item.value && 'kind' in item.value)).toMatchObject([
        { value: { kind: 'toolchain', adapterId: 'mise', tool: 'node' } },
        { value: { kind: 'toolchain', adapterId: 'mise', tool: 'python' } },
    ]);
    expect(network.requests).toHaveLength(1);
    const { StoreSoftwareEntry } = await import('./StoreSoftwareEntry');
    let detail: StoreSoftwareEntryState | undefined;
    const listing = await renderScreen(<StoreSoftwareEntry target={target} selection={{ value: ref, label: 'Selected' }} demand={{ presented: true }}>
        {state => { detail = state; return null; }}
    </StoreSoftwareEntry>);
    await waitForHomeGovernance(() => expect(detail?.machineRecipeDetails).toEqual([recipe]));
    expect(network.requests).toHaveLength(2);
    expect(network.requests[1]?.payload).toMatchObject({ recipeRefs: [ref], machineId: 'machine-0' });
    expect(detail?.machineRecipeDetails?.[0]?.definition).toMatchObject({
        inputSchema: recipe.definition.inputSchema, inputHints: recipe.definition.inputHints, removeSteps: recipe.definition.removeSteps,
    });
    await listing.unmount();
    expect(network.requests[0]?.payload).not.toHaveProperty('recipeRefs');
    expect(current).not.toHaveProperty('machineRecipeDetails');
    const before = current?.items;
    await act(async () => { storage.getState().applyMachineActivityUpdates([{ id: 'machine-73', active: true, activeAt: Date.now() + 1 }],
        { sourceServerId: target.scope.serverId, sourceAccountId: target.scope.accountId }); });
    await screen.update(tree(true)); await flushHookEffects();
    expect(current?.items).toBe(before);
    expect(network.requests).toHaveLength(2);
    await act(async () => { current?.refresh(); });
    await waitForHomeGovernance(() => expect(network.requests).toHaveLength(3));
    await flushHookEffects();
    expect(current?.items).toBe(before);
    entries[1] = { ...entries[1]!, definition: { ...entries[1]!.definition, title: 'Changed offering' } };
    await act(async () => { current?.refresh(); });
    await waitForHomeGovernance(() => expect(current?.items.some(item => item.label === 'Changed offering')).toBe(true));
    expect(current?.items.filter((item, index) => item !== before?.[index])).toHaveLength(1);
    expect(network.requests).toHaveLength(4);
    const retainedRefresh = current?.refresh;
    await screen.update(tree(false)); await flushHookEffects();
    await act(async () => { retainedRefresh?.(); }); await flushHookEffects();
    expect(network.requests).toHaveLength(4);
});

it('withdraws the Software declaration while its retained layout is hidden', async () => {
    const { target } = await setup();
    await publishSoftwareDeclarations(target.scope, [recipe]);
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const tree = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
        <SoftwareListing target={target} item={{ value: ref, label: 'Exact package' }} machines={{ targets: [] }}
            pushed={false} onClose={() => {}} />
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(tree(false));
    await flushHookEffects();
    expect(screen.findByTestId('store.software.listing.addToPreset')).toBeNull();
    await screen.update(tree(true));
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.software.listing.addToPreset')).not.toBeNull());
    await screen.update(tree(false));
    await flushHookEffects();
    expect(screen.findByTestId('store.software.listing.addToPreset')).toBeNull();
    expect(network.requests).toHaveLength(0);
});

it('keeps recipe fields and presets available when a selected Machine lacks the recipe', async () => {
    const { target, machines, entries, control } = await setup();
    control.firstMachineRecipeRevision = '2';
    await publishSoftwareDeclarations(target.scope, entries.slice(0, 2));
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const previousState = storage.getState();
    const previousApplied = applied.getAppliedActiveServerSnapshot();
    const previousAvailable = applied.isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => {
        storage.setState(previousState, true);
        applied.publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    });
    await act(async () => {
        storage.setState({ profileScope: target.scope, settingsScope: target.scope });
        applied.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.getState().applyMachines(machines, true, {
            sourceServerId: target.scope.serverId, sourceAccountId: target.scope.accountId, replace: false,
        });
    });
    const { MarketplaceCatalogReferenceV1Schema } = await import('@happier-dev/protocol/marketplace');
    const { buildStoreListingRoute, readStoreListingRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { StoreSoftwareRouteListing } = await import('./StoreSoftwarePage');
    const reference = MarketplaceCatalogReferenceV1Schema.parse({ type: 'software', value: ref });
    const route = readStoreListingRoute(buildStoreListingRoute(reference).params);
    if (route?.kind !== 'store' || route.reference.type !== 'software') throw new Error('Expected native Software listing');
    const listingReference = route.reference;
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const navigation = { push() {}, replace() {}, back() {} };
    const listing = (visible: boolean) => <DestinationInstanceHost tabId="software-listing"
        ref={{ kind: 'plugins', params: {} }} pathname="/plugins" focused={false} visible={visible} navigation={navigation}>
        <StoreSoftwareRouteListing reference={listingReference} pushed={false} onClose={() => {}} />
    </DestinationInstanceHost>;
    const screen = await renderScreen(listing(false));
    await flushHookEffects();
    expect(screen.findByTestId('store.software.listing.addToPreset')).toBeNull();
    expect(network.requests).toHaveLength(0);
    await screen.update(listing(true));
    const { Switch } = await import('@/components/ui/forms/Switch');
    const switches = () => screen.root.findAllByType(Switch);
    const targetSwitch = (machineId: string) => screen.root.findByProps({
        testID: `store.software.listing.target.${machineId}`,
    }).findByType(Switch);
    await waitForHomeGovernance(() => {
        expect(targetSwitch('machine-1')).toBeDefined();
        expect(screen.findByTestId('store.software.listing.addToPreset')).not.toBeNull();
    });
    expect(switches().filter(node => node.props.value)).toHaveLength(0);
    expect(network.requests).toHaveLength(0);
    const { SoftwareTargetsDraftProvider } = await import('./StoreSoftwareTargets');
    const page = (value: typeof ref, openedFor?: typeof target, pushed = false) => <SoftwareTargetsDraftProvider>
        <StoreSoftwareRouteListing key={openedFor ? `${value.recipeId}:${pushed}` : value.recipeId}
            reference={{ ...route.reference, value, target: openedFor }} pushed={pushed} onClose={() => {}} />
    </SoftwareTargetsDraftProvider>;
    await screen.update(page({ ...ref, recipeId: 'other-1' }));
    await act(async () => { targetSwitch('machine-0').props.onValueChange(true); });
    await screen.update(page(ref));
    expect(targetSwitch('machine-0').props.value).toBe(true);
    const openedFor = { ...target, machine: { ...target.machine, machineId: 'machine-1' } };
    for (const pushed of [false, true]) {
        await screen.update(page(ref, openedFor, pushed));
        expect(['machine-0', 'machine-1'].filter(id => targetSwitch(id).props.value)).toEqual(['machine-1']);
    }
    await screen.update(page(ref));
    expect(['machine-0', 'machine-1'].filter(id => targetSwitch(id).props.value)).toEqual(['machine-0']);
    await act(async () => { targetSwitch('machine-1').props.onValueChange(true); });
    expect(targetSwitch('machine-1').props.value).toBe(true);
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('Manager');
        expect(screen.findByTestId('store.software.listing.addToPreset')).not.toBeNull();
    });
    expect(network.requests).toHaveLength(0);
});

it('saves a routed Software offering without reading an unanswered Machine', async () => {
    const url = 'https://inert-store-software.test';
    const accountId = 'alice';
    await network.addHome(url, accountId);
    const homeId = 'srv_inert_software';
    const serverId = await homes.addHome({ name: 'Software Home', serverUrl: url,
        serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const scope = { serverId, accountId };
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const previousState = storage.getState();
    const previousApplied = applied.getAppliedActiveServerSnapshot();
    const previousAvailable = applied.isAppliedActiveServerRuntimeAvailable();
    const { PLUGIN_MANIFEST } = await import('../../../../../packages/plugins/machine-recipes/src/manifest');
    const definition = PLUGIN_MANIFEST.contributes?.machineRecipes?.find(entry => entry.id === 'coder');
    if (!definition) throw new Error('Expected the Coder declaration');
    const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
        availabilityCursor: 1, hostingCapability: { enabled: false },
        intent: { pluginId: PLUGIN_MANIFEST.id, desiredVersion: PLUGIN_MANIFEST.version, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1' },
        release: { ref: { pluginId: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
            archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: PLUGIN_MANIFEST,
            collectionContracts: [], uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
        packageAssets: [], uiArtifacts: [],
    });
    onTestFinished(() => {
        clearPluginAccountAvailabilityProjection();
        storage.setState(previousState, true);
        applied.publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    });
    await act(async () => {
        storage.setState({ profileScope: scope, settingsScope: scope });
        applied.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        // Retained inventory can be visible before the Machine answers presence.
        storage.getState().replaceMachineDisplays([createMachineFixture({ id: 'unanswered', active: false, activeAt: 0 })],
            { sourceServerId: serverId, sourceAccountId: accountId, replace: true });
        replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId },
            snapshot: { availabilityCursor: 1, intentReads: [{ pluginId: PLUGIN_MANIFEST.id, response }], materializations: [], snapshots: [] } });
    });
    const { useSoftwareMachines } = await import('./StoreSoftwareTargets');
    const machines = await renderHook(useSoftwareMachines);
    await waitForHomeGovernance(() => expect(machines.getCurrent().targets.map(entry => entry.machine.online)).toEqual([null]));
    const { StoreSoftwareRouteListing } = await import('./StoreSoftwarePage');
    const value = { pluginId: PLUGIN_MANIFEST.id, recipeId: definition.id, revision: definition.revision };
    const screen = await renderScreen(<StoreSoftwareRouteListing reference={{ type: 'software', value }} pushed={false} onClose={() => {}} />);
    const field = 'store.software.listing.input.accessUrl';
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(field), screen.getTextContent()).not.toBeNull());
    const accessUrl = 'https://coder.example.com';
    await act(async () => { changeTextTestInstance(screen.findHostByTestId(field), accessUrl); });
    const door = 'store.software.listing.addToPreset';
    expect(screen.findByTestId(door)).not.toBeNull();
    expect(screen.findHostByTestId('store.software.listing:primary')?.props.accessibilityState?.disabled).toBe(true);
    expect(network.requests).toHaveLength(0);

    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { ManagedMachinePresetUpdateInputV1Schema, ManagedMachinePresetV1Schema } =
        await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const preset = createPlainManagedMachinePresetFixture({ id: 'existing', homeId, name: 'Software',
        owner: { kind: 'account', accountId }, revision: 1, setup: {} });
    let saved: ReturnType<typeof ManagedMachinePresetV1Schema.parse> = preset;
    network.setHttpResponder(async (input, init) => homes.request(input, init));
    homes.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset] } });
    homes.answer(serverId, '/v1/machines/presets/get', { select: () => ({ body: { kind: 'found', preset: saved } }) });
    homes.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] } });
    homes.answer(serverId, '/v1/machines/presets/update', { select: raw => {
        const { expectedRevision, patch } = ManagedMachinePresetUpdateInputV1Schema.parse(raw);
        expect(expectedRevision).toBe(preset.revision);
        saved = ManagedMachinePresetV1Schema.parse({
            ...preset, content: patch.content, recipients: patch.recipients, revision: 2, setupRevision: 2,
        });
        return { body: { kind: 'saved', preset: saved } };
    } });
    await homes.setActionPolicy(serverId, ['machines.presets.update'], 'ui', 'allowed');
    const menu = () => screen.tree.findAll(node => node.props.testID === door + '.menu' && typeof node.props.onSelect === 'function')[0];
    await act(async () => menu()?.props.onOpenChange(true));
    await waitForHomeGovernance(() => expect(menu()?.props.items).toContainEqual(expect.objectContaining({ id: preset.id })));
    await act(async () => menu()?.props.onSelect(preset.id));
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.create')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('managed-config.create');
    await waitForHomeGovernance(() => expect(saved.revision).toBe(2));
    expect(saved.content).toMatchObject({ t: 'plain', v: { setup: {
        items: [{ kind: 'softwareRecipe', selection: { ref: value, inputs: { accessUrl } } }],
    } } });
    expect(network.requests).toHaveLength(0);
});

it('searches Software on the explicitly routed Machine without reading any of the other held Machines', async () => {
    const { target } = await setup();
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const previousState = storage.getState();
    const previousApplied = applied.getAppliedActiveServerSnapshot();
    const previousAvailable = applied.isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => {
        storage.setState(previousState, true);
        applied.publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    });
    // This screen starts from an admitted UI Account, unlike the credential-only
    // Software option tests. Publish that fixture input through the real lifetime owner.
    await act(async () => {
        storage.setState({ profileScope: target.scope, settingsScope: target.scope });
        applied.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    });
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { resolveCompactAppDestinations, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { StoreSearchPage } = await import('./StoreSearchPage');
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
    const destination = resolveDestinationRefFromHref(catalog, '/plugins?view=search')!;
    const screen = await renderScreen(<DestinationInstanceHost tabId="software-search" pathname="/plugins" focused visible
        ref={{ ...destination, params: { ...destination.params, softwareTarget: JSON.stringify(target), q: 'Exact package',
            filters: JSON.stringify({ kind: { include: ['software'], exclude: [] } }) } }}
        navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
        <AppPaneProvider><StoreSearchPage presented /></AppPaneProvider>
    </DestinationInstanceHost>, searchRenderOptions);
    await waitForHomeGovernance(() => expect({ text: screen.getTextContent(),
        targets: network.requests.map(request => request.targetId) }).toMatchObject({ targets: ['machine-0'] }));
    const rowID = `store.kind.search.row.${actionInputOptionValueKey(ref)}`;
    await expectSearchRow(screen, rowID);
    expect(screen.findAllByTestId(`${rowID}.add`).length).toBeGreaterThan(0);
});

it('composes recorded Software into Installed without native reads or confusing success history with presence', async () => {
    const { target, homeId } = await setup();
    const previousState = storage.getState();
    onTestFinished(() => { storage.setState(previousState, true); });
    const machineServerId = resolveServerProfileScopeIdForIdentifier(homeId);
    const publish = (machines: Machine[]) => {
        storage.getState().applyMachines(machines, true, { sourceServerId: target.scope.serverId });
        storage.getState().markMachineListSettled(target.scope.serverId);
    };
    const { useManagedInventory } = await import('./inventory/useManagedInventory');
    const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
    const wrapper = ({ children }: React.PropsWithChildren) => <InboxArtifactSourceBoundary>{children}</InboxArtifactSourceBoundary>;
    const current = storage.getState().machineListByServerId[machineServerId]![0]!;
    const selection = { ref, inputs: { manager: 'brew', packages: [{ name: 'exact/cask', version: '2', kind: 'cask' }] } };
    const machine = { ...current, metadata: { ...current.metadata!, setup: { version: 1 as const, revision: 2, exclusions: [], sources: [
        { kind: 'direct' as const, setup: { items: [{ kind: 'softwareRecipe' as const, selection }],
            toolchain: { adapterId: 'mise', config: '[tools]\nnode = "22"\n' } } },
    ] } }, daemonState: { ...current.daemonState, setup: { version: 1 as const, desiredRevision: 1,
        status: 'satisfied' as const, recipes: [{ ref, status: 'satisfied' as const, steps: [] }] } } };
    await act(async () => { publish([machine]); });
    let query: ManagedInventoryQuery = { ...target, projectKey: null, presented: true };
    const hook = await renderHook(() => useManagedInventory(query), { wrapper });
    await waitForHomeGovernance(() => expect({ coverage: hook.getCurrent().families.software.coverage,
        count: hook.getCurrent().families.software.rows.length }).toEqual({ coverage: 'available', count: 2 }));
    const rows = hook.getCurrent().families.software.rows;
    expect(rows.find(row => row.subject === 'recipe')).toMatchObject({ native: selection,
        installations: [{ machineId: 'machine-0', observation: null }] });
    expect(rows.find(row => row.subject === 'toolchain')).toMatchObject({ native: { adapterId: 'mise', config: '[tools]\nnode = "22"\n' } });
    const softwareReads = () => network.requests.filter(request => request.method === RPC_METHODS.MACHINE_SETUP_PLAN
        || request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    expect(softwareReads()).toHaveLength(0);
    const { presentInventoryRow } = await import('./inventory/inventoryRows');
    expect(presentInventoryRow(rows[0]!, { ...target, projectKey: null }).home.href).toContain(encodeURIComponent('machine-0'));
    await hook.rerender();
    expect(hook.getCurrent().families.software.rows).toBe(rows);
    await act(async () => { storage.getState().applyMachineActivityUpdates([{ id: machine.id, active: true, activeAt: Date.now() + 1 }],
        { sourceServerId: target.scope!.serverId, sourceAccountId: target.scope!.accountId }); });
    expect(hook.getCurrent().families.software.rows).toBe(rows);
    expect(softwareReads()).toHaveLength(0);
    // Count real Software item visits, including work hidden by equal-result row retention.
    const softwareKeys = vi.spyOn(await import('@happier-dev/protocol/actions/actionInputHintsRuntime'), 'actionInputOptionValueKey');
    const beforeResources = storage.getState().machineListByServerId[machineServerId];
    await act(async () => { storage.getState().applyMachines([{ ...machine, daemonStateVersion: machine.daemonStateVersion + 1,
        daemonState: { ...machine.daemonState, resources: { v: 1, attention: { level: 'calm', reasons: [] },
            vitals: { state: 'unavailable', since: 1, reason: 'reader_failed' } } },
    }], false, { sourceServerId: target.scope!.serverId }); });
    expect(storage.getState().machineListByServerId[machineServerId]).not.toBe(beforeResources);
    expect(storage.getState().machineRecordsByServerId[machineServerId]?.[machine.id]?.daemonState.resources?.v).toBe(1);
    expect(softwareKeys).not.toHaveBeenCalled();
    expect(hook.getCurrent().families.software.rows).toBe(rows);
    const resourceRecord = storage.getState().machineRecordsByServerId[machineServerId]![machine.id]!;
    await act(async () => { storage.getState().applyMachines([{ ...resourceRecord,
        metadataVersion: resourceRecord.metadataVersion + 1,
        metadata: { ...resourceRecord.metadata!, host: 'renamed-software-machine' },
    }], false, { sourceServerId: target.scope.serverId }); });
    expect(storage.getState().machineRecordsByServerId[machineServerId]?.[machine.id]?.metadata?.host)
        .toBe('renamed-software-machine');
    expect(softwareKeys).not.toHaveBeenCalled();
    expect(hook.getCurrent().families.software.rows).toBe(rows);
    query = { ...query, machine: null };
    await hook.rerender();
    expect(hook.getCurrent().families.software.rows.map(row => row.key)).toEqual(rows.map(row => row.key));
    const second = { ...machine, id: 'machine-1', daemonState: { ...machine.daemonState,
        setup: { ...machine.daemonState.setup, desiredRevision: 2 } } };
    await act(async () => { publish([machine, second]); });
    expect(softwareKeys).toHaveBeenCalled();
    softwareKeys.mockRestore();
    await waitForHomeGovernance(() => expect(hook.getCurrent().families.software.rows).toHaveLength(2));
    expect(hook.getCurrent().families.software.rows.find(row => row.subject === 'recipe'))
        .toMatchObject({ native: selection, installations: [{ machineId: 'machine-0', observation: null },
            { machineId: 'machine-1', observation: { ref, status: 'satisfied' } }] });
    expect(hook.getCurrent().families.software.rows.map(row => row.key)).toEqual(rows.map(row => row.key));
    const grouped = hook.getCurrent().families.software.rows;
    await act(async () => { publish([machine, second]); });
    expect(hook.getCurrent().families.software.rows).toBe(grouped);
    const updatedSecond = { ...second, daemonState: { ...second.daemonState, setup: { ...second.daemonState.setup,
        recipes: [{ ref, status: 'drifted' as const, steps: [] }] } } };
    await act(async () => { publish([machine, updatedSecond]); });
    const changed = hook.getCurrent().families.software.rows;
    expect(changed.find(row => row.subject === 'recipe')).not.toBe(grouped.find(row => row.subject === 'recipe'));
    expect(changed.find(row => row.subject === 'toolchain')).toBe(grouped.find(row => row.subject === 'toolchain'));
    expect(changed.find(row => row.subject === 'recipe')).toMatchObject({ installations: [
        { machineId: 'machine-0', observation: null }, { machineId: 'machine-1', observation: { status: 'drifted' } },
    ] });
    const alternate = { ...selection, inputs: { manager: 'brew', packages: [{ name: 'exact/cask', version: '3', kind: 'cask' }] } };
    const third = { ...machine, id: 'machine-2', metadata: { ...machine.metadata, setup: { ...machine.metadata.setup,
        sources: [{ kind: 'direct' as const, setup: { items: [{ kind: 'softwareRecipe' as const, selection: alternate }] } }],
    } } };
    await act(async () => { publish([machine, updatedSecond, third]); });
    expect(hook.getCurrent().families.software.rows).toHaveLength(3);
    expect(hook.getCurrent().families.software.rows.filter(row => row.subject === 'recipe')).toHaveLength(2);
    const preset = { kind: 'bundledPreset' as const, ref: { pluginId: ref.pluginId, localId: 'exact-packages', revision: '1' },
        setup: { items: [{ kind: 'softwareRecipe' as const, selection }] } };
    const withPreset = (record: Machine, excluded: boolean): Machine => ({
        ...record, metadataVersion: record.metadataVersion + 3, metadata: { ...record.metadata!,
            setup: { version: 1, revision: 3,
                sources: [{ kind: 'direct', setup: { toolchain: { adapterId: 'mise', config: '[tools]\nnode = "22"\n' } } }, preset],
                exclusions: excluded ? [{ ref, reason: 'not_selected' }] : [] },
        },
    });
    await act(async () => { publish([withPreset(machine, true), withPreset(second, false)]); });
    expect(hook.getCurrent().families.software.rows.find(row => row.subject === 'recipe'))
        .toMatchObject({ native: selection, installations: [{ machineId: 'machine-1', observation: null }] });
    expect(hook.getCurrent().families.software.rows.find(row => row.subject === 'toolchain')).toMatchObject({
        installations: [{ machineId: 'machine-0' }, { machineId: 'machine-1' }],
    });
    expect(softwareReads()).toHaveLength(0);
    query = { ...query, scope: { ...target.scope!, accountId: 'retired-account' } };
    await hook.rerender();
    expect(hook.getCurrent().families.software).toMatchObject({ rows: [], coverage: { unavailable: 'scope-retired' } });
    await act(async () => { publish([]); });
    query = { ...query, scope: target.scope };
    await hook.rerender();
    await waitForHomeGovernance(() => expect(hook.getCurrent().families.software).toMatchObject({ rows: [], coverage: 'available' }));
});

it('retains exact native package inputs and literal toolchain config through the mounted selected entry', async () => {
    const { target, control } = await setup();
    const { StoreSoftwareEntry } = await import('./StoreSoftwareEntry');
    let detail: StoreSoftwareEntryState | undefined;
    const tree = (value: typeof ref | { kind: 'toolchain'; adapterId: 'mise'; tool: 'node' }) =>
        <StoreSoftwareEntry target={target} selection={{ value, label: 'Selected' }} demand={{ presented: true }}>
            {state => { detail = state; return null; }}
        </StoreSoftwareEntry>;
    const screen = await renderScreen(tree(ref));
    await waitForHomeGovernance(() => expect(detail?.status).toBe('ready'));
    const inputs = { manager: 'winget', packages: [{ name: 'Exact.Package', version: '2.0', source: 'winget', scope: 'user' }] };
    expect(detail?.configure?.(inputs)).toMatchObject({ ok: true, setup: { items: [{ kind: 'softwareRecipe', selection: { ref, inputs } }] } });
    const cask = { manager: 'brew', packages: [{ name: 'vendor/cask', version: '3', kind: 'cask' }] };
    expect(detail?.configure?.(cask)).toMatchObject({ ok: true, setup: { items: [{ kind: 'softwareRecipe', selection: { ref, inputs: cask } }] } });
    await screen.update(tree({ kind: 'toolchain', adapterId: 'mise', tool: 'node' }));
    await waitForHomeGovernance(() => expect(detail?.options[0]?.value).toEqual({ kind: 'toolchain', adapterId: 'mise', tool: 'node' }));
    const config = '[tools]\r\nnode = "22.1.0"\r\n';
    expect(detail?.configure?.(config)).toEqual({ ok: true, setup: { toolchain: { adapterId: 'mise', config } } });
    expect(detail?.machineRecipeDetails).toBeUndefined();
    expect(network.requests).toHaveLength(2);
    control.targetFacts = { platform: 'darwin', arch: 'arm64' };
    await screen.update(<StoreSoftwareEntry target={target} selection={{ value: { kind: 'toolchain', adapterId: 'mise', tool: 'node' }, label: 'Node.js' }}
        demand={{ presented: true }} refreshKey="changed-target-facts">{state => { detail = state; return null; }}</StoreSoftwareEntry>);
    await waitForHomeGovernance(() => expect(detail?.options[0]?.disabled).toBe(true));
    expect(detail?.configure(config)).toEqual({ ok: true, setup: { toolchain: { adapterId: 'mise', config } } });
    expect(network.requests).toHaveLength(3);
});

it('collects deliberate Docker settings through the mounted native Software listing', async () => {
    const { target, entries } = await setup();
    const { PLUGIN_MANIFEST } = await import('../../../../../packages/plugins/machine-recipes/src/manifest');
    const { DOCKER_ENGINE_RECIPE_REF_V1: dockerRef } = await import('@happier-dev/protocol/machines/setup/machineRecipeReferenceV1');
    const definition = PLUGIN_MANIFEST.contributes.machineRecipes!.find(recipe => recipe.id === dockerRef.recipeId)!;
    entries.splice(0, entries.length, PluginProjectedMachineRecipeEntryV1Schema.parse({
        id: `${dockerRef.pluginId}/${dockerRef.recipeId}`, pluginId: dockerRef.pluginId,
        pluginVersion: PLUGIN_MANIFEST.version, definition,
    }));
    await publishSoftwareDeclarations(target.scope, entries);
    const screen = await renderScreen(<SoftwareListing target={target} item={{ value: dockerRef, label: 'Docker Engine' }}
        machines={{ targets: [{ target, machine: { machineId: target.machine.machineId, platform: 'posix', os: 'linux', arch: 'x64',
            agentIds: [], name: 'Docker host', online: true } }] }} pushed={false} onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.software.listing.input.daemonConfig').length).toBeGreaterThan(0));
    const { Switch } = await import('@/components/ui/forms/Switch');
    for (const config of [{}, { icc: false, 'no-new-privileges': true }]) {
        const input = () => screen.findByTestId('store.software.listing.input.daemonConfig')!;
        await act(async () => { changeTextTestInstance(input(), JSON.stringify(config)); });
        await flushHookEffects();
        // The text stays as typed while the person is in the field; leaving it lays the value out.
        expect(input().props.value).toBe(JSON.stringify(config));
        await act(async () => { input().props.onBlur!(); });
        expect(screen.findByTestId('store.software.listing.input.daemonConfig').props.value).toBe(JSON.stringify(config, null, 2));
        const targetSwitch = screen.root.findAllByType(Switch).find(node => node.props.accessibilityLabel === 'Docker host')!;
        await act(async () => { targetSwitch.props.onValueChange(true); });
        expect(screen.findHostByTestId('store.software.listing:primary')?.props.accessibilityHint).toBeUndefined();
    }
});

it.each([
    { alreadyReady: false, daemonConfig: {} },
    { alreadyReady: false, daemonConfig: { icc: false, 'no-new-privileges': true } },
    { alreadyReady: true, daemonConfig: {} },
])('reviews saved inputs for a confirmed Apps Machine setup need while retaining ready hosts (%j)', async ({ alreadyReady, daemonConfig }) => {
    const { target, entries, homeId, machines } = await setup();
    const { PLUGIN_MANIFEST } = await import('../../../../../packages/plugins/machine-recipes/src/manifest');
    const { DOCKER_ENGINE_RECIPE_REF_V1: dockerRef } = await import('@happier-dev/protocol/machines/setup/machineRecipeReferenceV1');
    entries.splice(0, entries.length, PluginProjectedMachineRecipeEntryV1Schema.parse({
        id: `${dockerRef.pluginId}/${dockerRef.recipeId}`, pluginId: dockerRef.pluginId,
        pluginVersion: PLUGIN_MANIFEST.version,
        definition: PLUGIN_MANIFEST.contributes.machineRecipes!.find(recipe => recipe.id === dockerRef.recipeId)!,
    }));
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const previousState = storage.getState();
    const previousApplied = applied.getAppliedActiveServerSnapshot();
    const previousAvailable = applied.isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => {
        storage.setState(previousState, true);
        applied.publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    });
    await act(async () => {
        storage.setState({ profileScope: target.scope, settingsScope: target.scope, endpointStatus: 'online' });
        applied.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        await publishMachineInventoryForTest(target.scope, [{ ...machines[0]!, installationId: 'docker-host' }]);
    });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(homeId);
    onTestFinished(() => account.dispose());
    const readMachine = (machineId: string) => createPlainMachineRowFixture({ id: machineId, accountId: 'alice' });
    network.setHttpResponder(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, readMachine);
        const exact = /^\/v1\/machines\/([^/]+)$/.exec(path);
        return exact ? Response.json({ machine: readMachine(decodeURIComponent(exact[1]!)) }) : homes.request(input, init);
    });
    const current = await getMachineSetupDesiredV1({
        read: async () => ({ status: 'ready', metadataVersion: 1, metadata: { setup: { version: 1, revision: 1,
            sources: [{ kind: 'direct', setup: { items: [{ kind: 'setupRecipe',
                selection: { ref: dockerRef, inputs: { daemonConfig } } }] } }], exclusions: [],
        } } }), compareAndSwap: async () => { throw new Error('Draft cannot write desired setup'); },
    });
    const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { ManagedMachineActionInputSchemasV1 } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    const plans: ReturnType<typeof ManagedMachineActionInputSchemasV1['machines.setup.plan']['parse']>[] = [];
    // Only the HTTP/process boundaries are substituted: the public Action, Software merge and native planner remain real.
    const deps = createActionExecutorBoundaryFixture({ machineSetupPlan: async ({ input }) => {
        if ('targets' in input) throw new Error('The native leaf receives one exact target');
        return prepareMachineSetupPlanV1({ input, current, readRecipes: async () => entries,
            observation: { version: 1, desiredRevision: 1, status: alreadyReady ? 'satisfied' : 'drifted',
                recipes: [{ ref: dockerRef, status: alreadyReady ? 'satisfied' : 'drifted', steps: [] }] },
            readAdminAccessObservation: async () => ({ version: 1, observedAt: 0, daemonUid: 1000, daemonUsername: 'happier',
                daemonPrimaryGroup: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], passwordlessSudoToRoot: 'allowed',
                managedDropIn: 'valid', tailscaledOperator: { authorization: 'unknown' } }),
            runNative: async command => {
                const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
                if (command.executable === 'grep' || command.executable === 'which') return ok();
                if (command.executable === 'getent') return ok(command.args.includes('group')
                    ? 'docker:x:109:happier\n' : 'happier:x:1000:1000::/home/happier:/bin/bash\n');
                if (command.executable === 'id') return ok('1000 109\n');
                if (command.executable === 'systemctl' && command.args[0] === 'show')
                    return ok('LoadState=loaded\nUnitFileState=enabled\nActiveState=active\n');
                throw new Error(`Draft attempted an unexpected native operation: ${command.executable} ${command.args.join(' ')}`);
            } });
    } });
    const combined = createCombinedMachineSetupActionDeps({ readDeps: () => deps, targetPlan: deps.machineSetupPlan!,
        readHostFacts: async () => ({ machines: [{ machineId: target.machine.machineId, online: true }] }), orchestrationDirectory: '.',
        startCombined: async () => { throw new Error('Draft cannot start a Run'); },
        waitForRun: async () => { throw new Error('Draft cannot wait for a Run'); },
    });
    const executor = createActionExecutor({ ...deps, machineSetupPlan: combined.machineSetupPlan });
    homes.answer(homeId, '/v1/actions/machines.setup.plan', { select: async input => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(input);
        const request = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(envelope.input);
        plans.push(request);
        return { body: { v: 1, actionId: 'machines.setup.plan', requestId: envelope.requestId,
            execution: await executor.execute('machines.setup.plan', request, { surface: 'ui', authority: 'present_user' }) } };
    } });
    const { DeploymentEnvironmentDraft } = await import('@/components/projects/deployments/DeploymentEnvironmentDraft');
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="docker-project"
        phone={false} actions={null} definitionKind="compose" onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    const fieldId = 'project-deployments.draft.hostSetup.inputs.0.daemonConfig';
    await waitForHomeGovernance(() => expect(plans.length).toBeGreaterThan(0));
    const modes = () => plans.flatMap(plan => 'targets' in plan ? plan.targets.map(target => target.mode) : [plan.mode]);
    if (alreadyReady) {
        await flushHookEffects();
        expect(screen.findAllByTestId(fieldId)).toHaveLength(0);
        expect(modes()).toEqual([undefined]);
        return;
    }
    await waitForHomeGovernance(() => expect(screen.findAllByTestId(fieldId).length).toBeGreaterThan(0));
    expect(modes()).toEqual([undefined]);
    const { MachineSetupPlanReview } = await import('@/components/settings/machines/managed/MachineSetupPlanReview');
    const beforeReview = modes();
    await act(async () => { changeTextTestInstance(screen.findByTestId(fieldId), JSON.stringify(daemonConfig)); });
    await flushHookEffects();
    expect(modes()).toEqual(beforeReview);
    await screen.pressByTestIdAsync('project-deployments.draft.hostSetup.prepare');
    if (Object.keys(daemonConfig).length === 0) {
        // An empty merge keeps the current file (af594ecc95a): the effects review settles the host ready, so none is offered.
        await waitForHomeGovernance(() => expect(modes()).toEqual([undefined, 'effects']));
        await flushHookEffects();
        expect(screen.findAllByType(MachineSetupPlanReview)).toHaveLength(0);
        expect(homes.requests.some(request => request.path === '/v1/actions/machines.setup.apply')).toBe(false);
        return;
    }
    await waitForHomeGovernance(() => expect(screen.findAllByType(MachineSetupPlanReview)[0]?.props.prepared).toMatchObject({
        ok: true, input: { targets: [{ sources: [{ kind: 'direct', setup: {
            items: [{ selection: { ref: dockerRef, inputs: { daemonConfig } } }],
        } }], recipePlans: [{ plan: { steps: expect.arrayContaining([expect.objectContaining({ kind: 'file',
            content: { kind: 'jsonMerge', value: daemonConfig } })]) } }] }] },
    }));
    expect(modes()).toEqual([undefined, 'effects']);
    expect(homes.requests.some(request => request.path === '/v1/actions/machines.setup.apply')).toBe(false);
});

it('keeps offline and retired Machines unavailable without a queued read or ambient target substitution', async () => {
    const { target } = await setup();
    const { recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
    await act(async () => { recordMachineRequestFailed({ ...target.scope!, machineId: target.machine!.machineId, observedAtMs: Date.now() + 1 }); });
    let current: StoreSoftwareList | undefined;
    await renderScreen(<StoreKindScreen kind="software" input={{ query: '', softwareTarget: target }} demand={{ presented: true }}>
        {list => { current = list; return null; }}
    </StoreKindScreen>);
    await waitForHomeGovernance(() => expect(current).toMatchObject({ items: [], error: 'offline', loading: false }));
    await act(async () => { current?.refresh(); }); await flushHookEffects();
    expect(network.requests).toHaveLength(0);
});

it.each([
    { name: 'reviews the explicitly opened Machine in the pane and pushed listing', explicitListing: true },
    { name: 'prepares one full-target review then submits one public Apply without executing effects during selection', explicitListing: false },
])('$name', async ({ explicitListing }) => {
    const { target, homeId, machines } = await setup();
    await publishSoftwareDeclarations(target.scope, [recipe]);
    const active = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const previousState = storage.getState();
    const previousActive = active.getAppliedActiveServerSnapshot();
    const previousAvailable = active.isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => {
        storage.setState(previousState, true);
        active.publishAppliedActiveServerSnapshot(previousActive, previousAvailable);
    });
    await act(async () => {
        storage.setState({ profileScope: target.scope, settingsScope: target.scope });
        active.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.getState().applyMachines(machines.slice(0, 2), true, {
            sourceServerId: target.scope.serverId, sourceAccountId: target.scope.accountId, replace: true,
        });
    });
    const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const journalRef = { pluginId: ref.pluginId, recipeId: 'journal', revision: '1' };
    const journal = PluginProjectedMachineRecipeEntryV1Schema.parse({
        id: `${journalRef.pluginId}/${journalRef.recipeId}`, pluginId: journalRef.pluginId, pluginVersion: '1.0.0',
        definition: { id: journalRef.recipeId, revision: journalRef.revision, title: 'Journal', steps: [],
            inputSchema: { type: 'object', properties: { maximumUse: { type: 'string', minLength: 1 } },
                required: ['maximumUse'], additionalProperties: false },
            inputHints: { fields: [{ path: 'maximumUse', title: 'Maximum disk use', widget: 'text', required: true }] },
        },
    });
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => ({ ...EMPTY_PLUGIN_UI_PROJECTION,
        machineRecipesById: { [journal.id]: journal },
    })));
    const applied: unknown[] = [];
    let lastAcceptedOperationId: string | undefined;
    const effects: unknown[] = [];
    let confirmation: ActionExecutorContext['presentUserConfirmation'];
    let earlierTargetUnavailable = false;
    let earlierTargetRefusesEffects = false;
    let secondTargetUnavailable = false;
    let refusePlan = false;
    let firstTargetRecipe = recipe;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { isApprovalExecutionOriginCurrentForAccountContext } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { writeApprovalRequestArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
    const { readOriginalAccountActionAuthentication } = await import('@/sync/api/externalActionAccountTransport');
    const account = await captureLazyActionAccountContext(homeId);
    onTestFinished(() => account.dispose());
    const installationKey = sodium.crypto_sign_seed_keypair(new Uint8Array(32).fill(19));
    const readMachine = (machineId: string) => ({ ...createPlainMachineRowFixture({ id: machineId, accountId: 'alice' }),
        installationPublicKey: encodeBase64(installationKey.publicKey, 'base64') });
    network.setHttpResponder(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, readMachine);
        const exact = /^\/v1\/machines\/([^/]+)$/.exec(path);
        return exact ? Response.json({ machine: readMachine(decodeURIComponent(exact[1]!)) }) : homes.request(input, init);
    });
    // The receiving process reads its Home through its own HTTP client; the same Home boundary answers it.
    const answerReceiverHttp = async (url: string, init?: RequestInit) => {
        const response = await homes.request(url, init);
        return { status: response.status, data: await response.json() };
    };
    const receiverHttp = [
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => answerReceiverHttp(String(url), { headers: config?.headers as HeadersInit })),
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => answerReceiverHttp(String(url), { method: 'POST', body: JSON.stringify(body) })),
        vi.spyOn(axios, 'request').mockImplementation(async config => answerReceiverHttp(String(config.url), { method: config.method?.toUpperCase(),
            ...(config.data === undefined ? {} : { body: typeof config.data === 'string' ? config.data : JSON.stringify(config.data) }) })),
    ];
    onTestFinished(() => { for (const spy of receiverHttp) spy.mockRestore(); });
    // The agent's requesting Session exists on its Home, as it does for every agent caller.
    const agentSession = createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'agent-session', encryptionMode: 'plain' }));
    homes.answer(homeId, '/v2/sessions/agent-session', { body: agentSession });
    homes.answer(homeId, '/v2/sessions/lookup-by-tags', { body: { sessions: [agentSession.session] } });
    const source = MachineSetupPlanResultV1Schema.parse({ desiredRevision: 4, sources: [
        { kind: 'direct', setup: { scripts: [{ body: 'echo retained\r\n' }] } },
    ], exclusions: [], support: [] });
    const current = await getMachineSetupDesiredV1({
        read: async () => ({ status: 'ready', metadataVersion: 4, metadata: { setup: {
            version: 1, revision: source.desiredRevision, sources: source.sources, exclusions: source.exclusions,
        } } }),
        compareAndSwap: async () => { throw new Error('Planning cannot write desired Software'); },
    });
    // The real planner reads this receiving process's metadata and declarations.
    // Only native process output and the completed OS effect are substituted.
    const receiverDeps = createActionExecutorBoundaryFixture({
        machineSetupPlan: async ({ input }) => {
            if ('targets' in input) throw new Error('The native leaf receives one target from the real combined Plan');
            if (input.machineId === 'machine-1' && secondTargetUnavailable)
                return { ok: false, errorCode: 'machine_offline', error: 'Target is offline' };
            if (input.machineId === target.machine.machineId && input.mode === 'effects' && earlierTargetRefusesEffects)
                return { ok: false, errorCode: 'permission_denied', error: 'Target refused effects Plan' };
            if (input.mode === 'effects') effects.push(input);
            return prepareMachineSetupPlanV1({ input, current, readRecipes: async () => input.machineId === target.machine.machineId ? [firstTargetRecipe, journal] : [recipe, journal], runNative: async command => {
                const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
                if (command.executable === 'dpkg') return ok('amd64\n');
                if (command.executable === 'apt-get' && command.args[0] === '--version') return ok('apt 2.6\n');
                if (command.executable === 'dpkg-query') return { code: 1, stdout: '', stderr: '' };
                if (command.executable === 'lslocks') return ok('{"locks":[]}');
                if (command.executable === 'apt-cache' && command.args[0] === 'policy')
                    return ok('exact-package:\n  Candidate: 2.1\n  Version table:\n     2.1 500\n');
                if (command.executable === 'apt-cache' && command.args[0] === 'show')
                    return ok('Package: exact-package\nVersion: 2.1\nArchitecture: amd64\n\n');
                throw new Error(`Unexpected native Software probe: ${command.executable} ${command.args.join(' ')}`);
            } });
        },
        machineSetupApply: async ({ input, context }) => {
            if (!context.operationAcceptance) throw new Error('The receiving operation must own native effect acceptance');
            const result = { operationId: context.operationAcceptance.operationId };
            applied.push(input);
            lastAcceptedOperationId = result.operationId;
            context.operationAcceptance.accept(result);
            return result;
        },
        approvalsCreate: async ({ request }) => ({ artifactId: await account.createArtifact(
            buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request)) }),
        approvalsGet: async ({ artifactId }) => {
            const artifact = await account.fetchArtifact(artifactId);
            if (!artifact?.header || typeof artifact.body !== 'string') return null;
            const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body);
            return parsed?.family === 'built_in' ? parsed.request : null;
        },
        approvalsUpdate: async ({ artifactId, request }) => writeApprovalRequestArtifact({ artifactId, request,
            read: account.fetchArtifact, write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis) }),
        isApprovalExecutionOriginCurrent: async ({ origin, request }) => isApprovalExecutionOriginCurrentForAccountContext({
            origin, accountServerId: homeId, accountId: account.accountId }) && Boolean(origin.externalActionExecutionAuthorization
            && origin.externalActionInputSignature && origin.target && verifyExternalActionApprovalInputV1({
                authorizationToken: origin.externalActionExecutionAuthorization.token, actionId: 'machines.setup.apply',
                input: request.actionArgs, target: origin.target, publicKey: installationKey.publicKey, signature: origin.externalActionInputSignature })),
    });
    const operations = createHostActionOperationRuntime({ machineId: target.machine.machineId,
        custodyBinding: { serverId: homeId, installationId: 'test-installation' }, resolveAccountId: async () => 'alice' });
    const setupPreparation = createCombinedMachineSetupActionDeps({ readDeps: () => receiverDeps,
        targetPlan: receiverDeps.machineSetupPlan!, orchestrationDirectory: process.cwd(),
        readHostFacts: async (context, selectedMachineId, targetIds) => {
            const receivingTarget = context.externalActionTarget;
            const machineId = receivingTarget?.kind === 'machine' ? receivingTarget.machineId : undefined;
            // Direct single-Machine planning has only the receiving daemon's own host facts.
            if (machineId && selectedMachineId === machineId && targetIds?.every(id => id === machineId))
                return { machines: [{ machineId, online: true }], offlineMachineIds: [] };
            const machines = [{ machineId: target.machine.machineId, online: !earlierTargetUnavailable },
                { machineId: 'machine-1', online: !secondTargetUnavailable }];
            return { machines, offlineMachineIds: machines.filter(machine => !machine.online).map(machine => machine.machineId) };
        },
        startCombined: async () => { throw new Error('The remote OS effect boundary must not start a local Workflow'); },
        waitForRun: async () => { throw new Error('The remote OS effect boundary must not observe a local Workflow'); },
    });
    const receiver = createCliActionExecutorHarness({ token: account.credentials.token,
        credentials: { token: account.credentials.token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
        serverId: homeId, serverIdentityId: target.machine.serverIdentityId, serverHttpBaseUrl: account.endpointUrl,
    }, { ...receiverDeps, machineSetupPlan: setupPreparation.machineSetupPlan,
        prepareMachineSetupApply: setupPreparation.prepareMachineSetupApply,
        runActionOperation: operations.runActionOperation }).executor;
    for (const actionId of ['machines.setup.plan', 'machines.setup.apply'] as const) {
    const authorize = (envelope: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>) => {
        const authentication = readOriginalAccountActionAuthentication(account.credentials.token);
        if (!authentication || envelope.target?.kind !== 'machine') throw new Error('Expected an authenticated Account Machine invocation');
        const deploymentPreparationAdmission = projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({ actionId, envelope });
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'software-test-authorization', installationRecipient: installationRecipientAnswerFixture({ publicKey: installationKey.privateKey.slice(32), secretKey: installationKey.privateKey }, 'test-installation'), binding: {
            accountId: 'alice', authentication, serverIdentityId: target.machine.serverIdentityId,
            machineId: envelope.target.machineId, custodianAccountId: 'alice', installationId: 'test-installation',
            accountEncryptionMode: 'plain', actionId, requestId: envelope.requestId, target: envelope.target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(deploymentPreparationAdmission ? { admittedMachineRole: 'manage', deploymentPreparationAdmission } : {}),
        } });
        if (actionId === 'machines.setup.apply') {
            expect(authorization.binding).toMatchObject({ admittedMachineRole: 'manage',
                deploymentPreparationAdmission: { operation: 'setup',
                    machineTargets: MachineSetupApplyInputV1Schema.parse(envelope.input).targets.map(target => target.machineId) },
            });
        }
        return authorization;
    };
    homes.answer(homeId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: input => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
        return { body: authorize(ExternalActionRequestEnvelopeV1Schema.parse(request.envelope)) };
    } });
    homes.answer(homeId, `/v1/actions/${actionId}`, {
        select: async input => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(input);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.success ? request.data.envelope : input);
            const authorization = request.success ? request.data.executionAuthorization! : authorize(envelope);
            if (actionId === 'machines.setup.plan' && earlierTargetUnavailable
                && envelope.target?.kind === 'machine' && envelope.target.machineId === target.machine.machineId) {
                return { body: { v: 1, actionId, requestId: envelope.requestId,
                    execution: { ok: false, errorCode: 'machine_offline', error: 'Receiving Machine is offline' } } };
            }
            if (actionId === 'machines.setup.plan' && refusePlan) {
                return { body: { v: 1, actionId, requestId: envelope.requestId,
                    execution: { ok: false, errorCode: 'machine_unavailable', error: 'Machine refused Plan' } } };
            }
            const requester = openExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
                machineId: authorization.binding.machineId, installationId: 'test-installation', serverIdentityId: target.machine.serverIdentityId,
                installationXWing: installationXWingFixture(installationKey.privateKey), includeInvocation: true });
            confirmation ??= requester?.invocation?.presentUserConfirmation;
            const execution = await receiver.execute(actionId, envelope.input, { surface: 'ui', authority: 'present_user',
                serverId: homeId, serverIdentityId: target.machine.serverIdentityId, runtimeAccountId: target.scope.accountId,
                actionCaller: requester?.invocation?.caller ?? { kind: 'host' },
                ...(requester?.invocation?.presentUserConfirmation ? { presentUserConfirmation: requester.invocation.presentUserConfirmation } : {}),
                actionRequestId: envelope.requestId, externalActionTarget: envelope.target, externalActionExecutionAuthorization: authorization,
                signExternalActionApprovalInput: ({ actionId, input, target, authorization }) => signExternalActionApprovalInputV1({
                    actionId, input, target, authorizationToken: authorization.token, privateKey: installationKey.privateKey }) });
            return { body: { v: 1, actionId, requestId: envelope.requestId, execution } };
        },
    });
    }
    if (explicitListing) {
        const { ModalProvider } = await import('@/modal');
        const { StoreSoftwareRouteListing } = await import('./StoreSoftwarePage');
        const { SoftwareTargetsDraftProvider } = await import('./StoreSoftwareTargets');
        const { Switch } = await import('@/components/ui/forms/Switch');
        const inputs = { manager: 'apt', packages: [{ name: 'exact-package', version: '2.1' }] };
        const openedFor = { ...target, machine: { ...target.machine, machineId: 'machine-1' } };
        const page = (pushed: boolean, explicit: boolean) => <ModalProvider>
            <SoftwareTargetsDraftProvider>
                <StoreSoftwareRouteListing key={explicit ? `explicit-${pushed}` : 'untargeted'}
                    reference={{ type: 'software', value: ref, inputs, target: explicit ? openedFor : undefined }}
                    pushed={pushed} onClose={() => {}} />
            </SoftwareTargetsDraftProvider>
        </ModalProvider>;
        const screen = await renderScreen(page(false, false));
        const firstSwitch = () => screen.root.findByProps({
            testID: 'store.software.listing.target.machine-0',
        }).findByType(Switch);
        await waitForHomeGovernance(() => expect(firstSwitch().props.disabled).toBe(false));
        await act(async () => { firstSwitch().props.onValueChange(true); });
        for (const pushed of [false, true]) {
            await screen.update(page(pushed, true));
            await screen.pressByTestIdAsync('store.software.listing:primary');
            await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId('store.software.review.target.machine-1'))).toBe(true));
            expect(screen.findByTestId('store.software.review.target.machine-0') === null).toBe(true);
            await screen.pressByTestIdAsync('store.software.review.cancel');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.software.review') === null).toBe(true));
        }
        await screen.update(page(false, false));
        expect(firstSwitch().props.value).toBe(true);
        expect(applied).toEqual([]);
        return;
    }
    const { StoreSoftwareEntry } = await import('./StoreSoftwareEntry');
    let detail: StoreSoftwareEntryState | undefined;
    const tree = (presented: boolean) => <StoreSoftwareEntry target={target} selection={{ value: ref, label: 'Exact package' }} demand={{ presented }}>
        {state => { detail = state; return null; }}
    </StoreSoftwareEntry>;
    const screen = await renderScreen(tree(true));
    await waitForHomeGovernance(() => expect(detail?.status).toBe('ready'));
    const targets = [target, { ...target, machine: { ...target.machine!, machineId: 'machine-1' } }];
    const inputs = { manager: 'apt', packages: [{ name: 'exact-package', version: '2.1' }] };
    let prepared: Awaited<ReturnType<StoreSoftwareEntryState['prepare']>> | undefined;
    await act(async () => { prepared = await detail?.prepare?.({ inputs, targets, planningMachine: target.machine }); });
    expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, input: { targets: targets.map(target => ({ machineId: target.machine!.machineId,
        sources: [{ kind: 'direct', setup: { scripts: [{ body: 'echo retained\r\n' }], items: [{ kind: 'softwareRecipe', selection: { ref, inputs } }] } }] })) } });
    expect(applied).toEqual([]);
    expect(effects).toMatchObject([{ machineId: 'machine-0' }, { machineId: 'machine-1' }]);
    if (!prepared?.ok) throw new Error('Expected the combined reviewed operands');
    expect(prepared.input.targets.map(target => target.recipePlans)).toEqual(targets.map(target => [expect.objectContaining({
        sourceIndex: 0, itemIndex: 0, plan: expect.objectContaining({
            basis: { kind: 'setup', machineId: target.machine.machineId, desiredRevision: 4, selection: { ref, inputs } },
            steps: [expect.objectContaining({ id: 'install', kind: 'package', manager: 'apt', packages: inputs.packages })],
        }),
    })]));
    const applyInput = prepared.input;
    const reviewedApply = detail!.apply;
    await screen.update(tree(false));
    const clickedInput = { ...applyInput, targets: applyInput.targets.map(target => ({ ...target })) };
    await act(async () => {
        const pending = reviewedApply(clickedInput);
        clickedInput.targets[0]!.desiredRevision += 1;
        const outcome = await pending;
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { operationId: expect.any(String) } });
        if (!outcome.ok || !outcome.result || typeof outcome.result !== 'object' || !('operationId' in outcome.result))
            throw new Error('Software Apply must expose the receiving operation');
        expect(await operations.handlers.getV2({ operationId: outcome.result.operationId, waitForTerminal: true }))
            .toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
    });
    expect(homes.artifacts(homeId).list()).toHaveLength(0);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual(applyInput);
    const agentApply = await receiver.execute('machines.setup.apply', applyInput, { surface: 'agent', authority: 'account_automation',
        actionCaller: { kind: 'host' }, serverId: homeId, serverIdentityId: target.machine.serverIdentityId,
        runtimeAccountId: 'alice', actionRequestId: 'agent-software-install', defaultSessionId: 'agent-session',
        defaultSessionMachineId: target.machine.machineId });
    expect(agentApply, JSON.stringify(agentApply)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ targets: [{ machineId: 'machine-0' }, { machineId: 'machine-1' }] });
    expect(homes.requests.filter(request => request.path === '/v1/actions/machines.setup.apply')).toHaveLength(1);

    const { ModalProvider } = await import('@/modal');
    const { showStoreMachineRecipeReview, showStoreSoftwarePresetReview, showStoreSoftwareReview } = await import('./StoreSoftwareReview');
    const review = await renderScreen(<ModalProvider />);
    const preset = { kind: 'bundledPreset' as const, ref: { pluginId: ref.pluginId, localId: 'exact-packages', revision: '1' },
        name: 'Exact packages', description: 'Exact packages', setup: {
        items: [
            { kind: 'setupRecipe' as const, selection: { ref: journalRef, inputs: {} } },
            { kind: 'softwareRecipe' as const, selection: { ref, inputs } },
        ],
    } };
    const planRequests = () => homes.requests.filter(request => request.path === '/v1/actions/machines.setup.plan');
    const journalField = () => review.root.findAll(node => node.props.testID === 'machine-setup-inputs.0.maximumUse'
        && typeof node.props.onChangeText === 'function')[0];
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const hostPicker = () => review.root.findAllByType(DropdownMenu)
        .find(node => node.props.itemTrigger?.itemProps?.testID === 'store.software.review.host');
    const chooseHost = async (machineId: string) => {
        const picker = hostPicker();
        expect(picker?.props.items).toContainEqual(expect.objectContaining({ id: machineId, disabled: false }));
        // The native test renderer cannot anchor the menu. Use its selection event.
        await act(async () => { picker!.props.onSelect(machineId); });
    };
    const planEnvelopesSince = (start: number) => planRequests().slice(start).map(request =>
        ExternalActionRequestEnvelopeV1Schema.parse(request.input));
    const retryPlan = 'store.software.review.retry';
    refusePlan = true;
    await act(async () => { showStoreMachineRecipeReview({
        name: 'Journal', item: { kind: 'setupRecipe', selection: { ref: journalRef, inputs: {} } },
        machineId: 'machine-1', scope: target.scope,
    }); });
    await waitForHomeGovernance(() => expect(journalField()).toBeDefined());
    await act(async () => { changeTextTestInstance(journalField(), '3G'); });
    await review.pressByTestIdAsync('machine-setup-inputs.confirm');
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.error') !== null).toBe(true));
    await waitForHomeGovernance(() => expect(journalField() === undefined).toBe(true));
    expect(review.findByTestId(retryPlan) !== null).toBe(true);
    const beforeRecipeRetry = planRequests().length;
    refusePlan = false;
    await review.pressByTestIdAsync(retryPlan);
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.install') !== null).toBe(true));
    expect(planRequests().slice(beforeRecipeRetry).map(request => ExternalActionRequestEnvelopeV1Schema.parse(request.input)))
        .toMatchObject([
            { target: { machineId: 'machine-1' }, input: { machineId: 'machine-1' } },
            { target: { machineId: 'machine-1' }, input: { targets: [{ machineId: 'machine-1', sources: [
                { kind: 'direct', setup: { items: [{ selection: { ref: journalRef, inputs: { maximumUse: '3G' } } }] } },
            ] }] } },
        ]);
    await review.pressByTestIdAsync('store.software.review.cancel');
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.install') === null).toBe(true));

    const readPicker = () => review.root.findAll(node => node.props.filter?.testID === 'store.software.review.machine')[0]?.props.filter;
    const openPresetAndChooseBoth = async () => {
        await act(async () => { showStoreSoftwarePresetReview({ name: preset.name, preset, scope: target.scope }); });
        // The test renderer cannot anchor this popover. Select its real options through the chip's selection event.
        await waitForHomeGovernance(() => expect(readPicker()?.options.map((option: { id: string }) => option.id)).toEqual(['machine-0', 'machine-1']));
        await act(async () => { readPicker().onChange('machine-0'); });
        expect(review.findByTestId('store.software.review.prepare')).not.toBeNull();
        await act(async () => { readPicker().onChange('machine-1'); });
        expect(readPicker()?.selectedIds).toEqual(new Set(['machine-0', 'machine-1']));
    };
    const preparePresetDraft = async (beforeReview: number) => {
        expect(planRequests()).toHaveLength(beforeReview);
        await review.pressByTestIdAsync('store.software.review.prepare');
        await waitForHomeGovernance(() => expect(journalField()).toBeDefined());
        expect(planRequests()).toHaveLength(beforeReview);
        await act(async () => { changeTextTestInstance(journalField(), '2G'); });
        await review.pressByTestIdAsync('machine-setup-inputs.confirm');
    };
    const reviewedEffects = effects.length;
    const initialPlanRequests = planRequests().length;
    await openPresetAndChooseBoth();
    await preparePresetDraft(initialPlanRequests);
    await waitForHomeGovernance(() => expect(['machine-0', 'machine-1'].every(machineId =>
        review.findByTestId(`store.software.review.target.${machineId}`) !== null)).toBe(true));
    await waitForHomeGovernance(() => expect(journalField() === undefined).toBe(true));
    expect(planRequests().slice(initialPlanRequests).map(request => ExternalActionRequestEnvelopeV1Schema.parse(request.input).input))
        .toMatchObject([
            { targets: [{ machineId: 'machine-0' }, { machineId: 'machine-1' }] },
            { targets: [{ machineId: 'machine-0', mode: 'effects' }, { machineId: 'machine-1', mode: 'effects' }] },
        ]);
    expect(effects.slice(reviewedEffects)).toMatchObject([{ machineId: 'machine-0' }, { machineId: 'machine-1' }]);
    await waitForHomeGovernance(() => expect(hostPicker()?.props.selectedId).toBe('machine-0'));
    refusePlan = true;
    await chooseHost('machine-1');
    await waitForHomeGovernance(() => expect(review.findByTestId(retryPlan) !== null).toBe(true));
    expect(review.findByTestId('store.software.review.install') === null).toBe(true);
    const beforePresetRetry = planRequests().length;
    refusePlan = false;
    earlierTargetUnavailable = true;
    const { recordMachineRequestFailed, recordMachineRequestSucceeded } = await import('@/sync/domains/machines/reachability/machineReachability');
    const offlineObservedAt = Date.now() + 1;
    await act(async () => { recordMachineRequestFailed({ ...target.scope, machineId: 'machine-0', observedAtMs: offlineObservedAt }); });
    await waitForHomeGovernance(() => expect(readPicker()?.options.find((option: { id: string }) => option.id === 'machine-0')?.subtitle)
        .toBe(t('capabilities.store.softwarePage.targetOffline')));
    expect(readPicker()?.selectedIds).toEqual(new Set(['machine-0', 'machine-1']));
    await review.pressByTestIdAsync(retryPlan);
    const unavailable = `store.software.review.unavailable.${target.machine.serverIdentityId}.machine-0`;
    const retained = 'store.software.review.target.machine-1';
    const retryTarget = 'store.software.review.retry.machine-0';
    const presetApply = 'store.software.review.install';
    await waitForHomeGovernance(() => {
        expect(review.findByTestId(retained)).not.toBeNull();
        expect(review.findByTestId(unavailable)).not.toBeNull();
        expect(review.findHostByTestId(presetApply)?.props.accessibilityState?.disabled).not.toBe(true);
    });
    expect(planEnvelopesSince(beforePresetRetry)).toMatchObject([
        { target: { machineId: 'machine-1' }, input: { selectedMachineId: 'machine-1', targets: [{ machineId: 'machine-0' }, { machineId: 'machine-1' }] } },
        { target: { machineId: 'machine-1' }, input: { selectedMachineId: 'machine-1', targets: [{ machineId: 'machine-1', mode: 'effects' }] } },
    ]);

    const { resolveHomeDisplayLabelForServerIdentity } = await import('@/components/settings/server/homeDisplayName');
    expect(review.getTextContent()).toContain(t('machinePresets.setup.review.leftOutOffline', {
        home: resolveHomeDisplayLabelForServerIdentity(target.machine.serverIdentityId),
    }));
    expect(review.findByTestId(retryTarget)).not.toBeNull();
    await review.pressByTestIdAsync(presetApply);
    await waitForHomeGovernance(() => expect(applied).toHaveLength(2));
    expect(applied[1]).toMatchObject({ machineId: 'machine-1', targets: [{ machineId: 'machine-1' }] });
    // Deliver the first Apply's actual terminal snapshot through the UI's operation store.
    if (!lastAcceptedOperationId) throw new Error('Expected the receiving operation for the partial Apply');
    const firstApply = await operations.handlers.getV2({ operationId: lastAcceptedOperationId, waitForTerminal: true });
    if (firstApply.kind !== 'found') throw new Error('Expected the partial Apply to settle');
    expect(firstApply.operation.state).toBe('succeeded');
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    await act(async () => actionOperationStore.mergeSnapshots({
        serverId: target.scope.serverId, snapshots: [firstApply.operation], snapshotComplete: true,
    }));
    await waitForHomeGovernance(() => expect(review.findByTestId('action-operation-done') !== null).toBe(true));
    await review.pressByTestIdAsync('action-operation-done');
    await waitForHomeGovernance(() => expect(review.findByTestId(retryTarget) !== null).toBe(true));
    expect(review.findByTestId(presetApply)).toBeNull();
    expect(review.findByTestId(unavailable)).not.toBeNull();

    // Restoring B keeps this review and the entered inputs. Retry never reopens A's accepted operands.
    earlierTargetUnavailable = false;
    await act(async () => { recordMachineRequestSucceeded({ ...target.scope, machineId: 'machine-0', observedAtMs: offlineObservedAt + 1 }); });
    earlierTargetRefusesEffects = true;
    const beforeRefusal = planRequests().length;
    await review.pressByTestIdAsync(retryTarget);
    await waitForHomeGovernance(() => expect(review.getTextContent()).toContain(t('errors.permissionDenied')));
    expect(review.findByTestId(retained)).toBeNull();
    expect(review.findByTestId(unavailable)).not.toBeNull();
    expect(review.findByTestId(presetApply)).toBeNull();
    expect(planEnvelopesSince(beforeRefusal).map(envelope => envelope.input)).toMatchObject([
        { selectedMachineId: 'machine-1', targets: [{ machineId: 'machine-0' }] },
        { selectedMachineId: 'machine-1', targets: [{ machineId: 'machine-0', mode: 'effects' }] },
    ]);

    earlierTargetRefusesEffects = false;
    const beforeRecovery = planRequests().length;
    const beforeRecoveryEffects = effects.length;
    await review.pressByTestIdAsync(retryTarget);
    await waitForHomeGovernance(() => {
        expect(review.findByTestId('store.software.review.target.machine-0')).not.toBeNull();
        expect(review.findByTestId(retained)).toBeNull();
        expect(review.findByTestId(unavailable)).toBeNull();
        expect(review.findHostByTestId(presetApply)?.props.accessibilityState?.disabled).not.toBe(true);
    });
    expect(planEnvelopesSince(beforeRecovery).map(envelope => envelope.input)).toMatchObject([
        { selectedMachineId: 'machine-1', targets: [{ machineId: 'machine-0' }] },
        { selectedMachineId: 'machine-1', targets: [{ machineId: 'machine-0', mode: 'effects', sources: expect.arrayContaining([
            expect.objectContaining({ kind: preset.kind, ref: preset.ref, setup: { items: [
                { kind: 'setupRecipe', selection: { ref: journalRef, inputs: { maximumUse: '2G' } } },
                { kind: 'softwareRecipe', selection: { ref, inputs } },
            ] } }),
        ]) }] },
    ]);
    expect(effects.slice(beforeRecoveryEffects)).toMatchObject([{ machineId: 'machine-0' }]);
    expect(journalField()).toBeUndefined();
    expect(applied).toHaveLength(2);
    await review.pressByTestIdAsync('store.software.review.install');
    await waitForHomeGovernance(() => expect(applied).toHaveLength(3));
    expect(applied[2]).toMatchObject({ machineId: 'machine-1', targets: [{
        machineId: 'machine-0', desiredRevision: 4, sources: [
            { kind: preset.kind, ref: preset.ref, setup: { items: [
                { kind: 'setupRecipe', selection: { ref: journalRef, inputs: { maximumUse: '2G' } } },
                { kind: 'softwareRecipe', selection: { ref, inputs } },
            ] } },
            { kind: 'direct', setup: { scripts: [{ body: 'echo retained\r\n' }] } },
        ],
    }] });
    expect(homes.requests.filter(request => request.path === '/v1/actions/machines.setup.apply')).toHaveLength(3);
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.install')).toBeNull());

    await screen.update(tree(true));
    await waitForHomeGovernance(() => expect(detail?.status).toBe('ready'));
    const planReads = homes.requests.filter(request => request.path === '/v1/actions/machines.setup.plan').length;
    await act(async () => { recordMachineRequestFailed({ ...target.scope, machineId: 'machine-1', observedAtMs: Date.now() + 1 }); });
    secondTargetUnavailable = true;
    // Native combined Plan owns unavailable dispositions even when Store already holds an offline observation.
    await act(async () => { prepared = await detail?.prepare({ inputs, targets, planningMachine: target.machine }); });
    expect(prepared).toMatchObject({ ok: true, unavailableTargets: [{ homeId: target.machine.serverIdentityId,
        machineId: 'machine-1', status: 'unavailable', reason: 'offline', errorCode: 'machine_offline' }],
        input: { targets: [{ machineId: 'machine-0' }] } });
    if (!prepared?.ok) throw new Error('Expected one review retaining the unavailable target');
    expect(prepared.input.targets).toHaveLength(1);
    expect(applied).toHaveLength(3);
    const offlinePlans = homes.requests.filter(request => request.path === '/v1/actions/machines.setup.plan').slice(planReads);
    expect(offlinePlans.map(request => ExternalActionRequestEnvelopeV1Schema.parse(request.input).input)).toMatchObject([
        { targets: [{ machineId: 'machine-0' }, { machineId: 'machine-1' }] },
        { targets: [{ machineId: 'machine-0', mode: 'effects' }] },
    ]);
    const beforeOfflineOnly = effects.length;
    await act(async () => { prepared = await detail?.prepare({ inputs, targets: [targets[1]!], planningMachine: target.machine }); });
    expect(prepared).toMatchObject({ ok: false, errorCode: 'machine_offline', details: { targets: [
        { homeId: target.machine.serverIdentityId, machineId: 'machine-1', status: 'unavailable', reason: 'offline' },
    ] } });
    expect(effects).toHaveLength(beforeOfflineOnly);
    expect(applied).toHaveLength(3);
    // Recovery is a fresh native plan of B only, not a Store replay of settled A.
    secondTargetUnavailable = false;
    const settledAEffects = effects.length;
    await act(async () => { prepared = await detail?.prepare({ inputs, targets: [targets[1]!], planningMachine: target.machine }); });
    expect(prepared).toMatchObject({ ok: true, input: { targets: [{ machineId: 'machine-1' }] } });
    expect(effects.slice(settledAEffects)).toMatchObject([{ machineId: 'machine-1' }]);
    expect(applied).toHaveLength(3);
    // The receiving catalog owns the exact revision. An older declaration on A leaves B's plan usable.
    firstTargetRecipe = { ...recipe, definition: { ...recipe.definition, revision: '2' } };
    let mixedRevision: Awaited<ReturnType<StoreSoftwareEntryState['prepare']>> | undefined;
    await act(async () => { mixedRevision = await detail?.prepare({ inputs, targets, planningMachine: target.machine }); });
    expect(mixedRevision, JSON.stringify(mixedRevision)).toMatchObject({
        ok: true, unavailableTargets: [{ machineId: 'machine-0', status: 'unavailable', reason: 'recipe_unavailable',
            errorCode: 'machine_recipe_unavailable' }], input: { targets: [{ machineId: 'machine-1' }] },
    });
    let unavailableRecipe: Awaited<ReturnType<StoreSoftwareEntryState['prepare']>> | undefined;
    await act(async () => { unavailableRecipe = await detail?.prepare({ inputs, targets: [targets[0]!], planningMachine: target.machine }); });
    expect(unavailableRecipe).toMatchObject({ ok: false, errorCode: 'machine_recipe_unavailable', details: { targets: [
        { machineId: 'machine-0', status: 'unavailable', reason: 'recipe_unavailable' },
    ] } });
    if (!confirmation?.inputDigest) throw new Error('Expected the native confirmation recovered from the private invocation');
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const changedInput = { ...applyInput, targets: applyInput.targets.map(value => ({ ...value,
        sources: value.sources.map(source => source.kind !== 'direct' ? source : { ...source, setup: { ...source.setup,
            scripts: [...(source.setup.scripts ?? []), { body: 'echo changed' }] } }),
    })) };
    const approvalsBeforeChangedInput = homes.artifacts(homeId).list().length;
    const changedOutcome = await createFrontDoorActionExecute().confirmed('machines.setup.apply', changedInput, { surface: 'ui',
        serverId: homeId, expectedAccountId: 'alice', presentUserConfirmation: confirmation });
    // docs/actions.md: a native confirmation admits only its exact normalized input;
    // a person's UI review stays local rather than manufacturing a self-approval Artifact.
    expect(changedOutcome, JSON.stringify(changedOutcome)).toMatchObject({
        ok: false, errorCode: 'action_interactive_review_required',
    });
    expect(homes.artifacts(homeId).list()).toHaveLength(approvalsBeforeChangedInput);
    expect(applied).toHaveLength(3);

    // A Store route keeps both choices and discloses why only B will receive the install.
    await act(async () => {
        recordMachineRequestSucceeded({ ...target.scope, machineId: 'machine-1', observedAtMs: Date.now() + 2 });
    });
    const readCount = network.requests.length;
    const { StoreSoftwareRouteListing } = await import('./StoreSoftwarePage');
    const { Switch } = await import('@/components/ui/forms/Switch');
    await screen.update(<StoreSoftwareRouteListing reference={{ type: 'software', value: ref, inputs, target }}
        pushed={false} onClose={() => {}} />);
    const secondSwitch = () => screen.root.findByProps({ testID: 'store.software.listing.target.machine-1' }).findByType(Switch);
    await waitForHomeGovernance(() => expect(secondSwitch().props.disabled).toBe(false));
    const firstSwitch = () => screen.root.findByProps({ testID: 'store.software.listing.target.machine-0' }).findByType(Switch);
    const primary = 'store.software.listing:primary';
    const exactPlanFor = (machineId: string) => ({
        target: { kind: 'machine', machineId },
        input: { machineId, selectedMachineId: machineId, targets: [{ machineId }] },
    });
    firstTargetRecipe = recipe;
    await act(async () => {
        firstSwitch().props.onValueChange(false);
        secondSwitch().props.onValueChange(true);
    });
    expect(network.requests.slice(readCount)).toHaveLength(0);
    const beforeSecondCheck = planRequests().length;
    await screen.pressByTestIdAsync(primary);
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.target.machine-1')).not.toBeNull());
    expect.soft(planEnvelopesSince(beforeSecondCheck)).toMatchObject([exactPlanFor('machine-1'), exactPlanFor('machine-1')]);
    await review.pressByTestIdAsync('store.software.review.cancel');
    await waitForHomeGovernance(() => expect(hostPicker()).toBeUndefined());

    await act(async () => {
        secondSwitch().props.onValueChange(false);
        firstSwitch().props.onValueChange(true);
    });
    await screen.pressByTestIdAsync(primary);
    await waitForHomeGovernance(() => expect(hostPicker()?.props.selectedId).toBe('machine-0'));
    expect(review.findByTestId('store.software.review.target.machine-0')).not.toBeNull();
    const beforeSwitch = planRequests().length;
    await chooseHost('machine-1');
    await waitForHomeGovernance(() => expect(hostPicker()?.props.selectedId).toBe('machine-1'));
    expect.soft(planEnvelopesSince(beforeSwitch)).toMatchObject([exactPlanFor('machine-1'), exactPlanFor('machine-1')]);
    expect.soft(review.findByTestId('store.software.review.target.machine-0') === null).toBe(true);
    expect.soft(review.findByTestId('store.software.review.target.machine-1')).not.toBeNull();
    const hostName = hostPicker()?.props.items.find((item: { id: string }) => item.id === 'machine-1')?.title;
    expect.soft(review.getTextContent()).toContain(t('capabilities.store.softwarePage.installOnOne', { machine: hostName! }));
    expect(applied).toHaveLength(3);

    firstTargetRecipe = { ...recipe, definition: { ...recipe.definition, revision: '2' } };
    await chooseHost('machine-0');
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.error')).not.toBeNull());
    expect.soft(review.getTextContent()).toContain('Couldn’t read this recipe.');
    expect(review.findByTestId('store.software.review.install') === null).toBe(true);
    expect(review.findByTestId('store.software.review.target.machine-1') === null).toBe(true);
    expect(review.findByTestId('store.software.review.retry')).not.toBeNull();
    firstTargetRecipe = recipe;
    const beforeRetry = planRequests().length;
    await review.pressByTestIdAsync('store.software.review.retry');
    await waitForHomeGovernance(() => expect(hostPicker()?.props.selectedId).toBe('machine-0'));
    expect(planEnvelopesSince(beforeRetry)).toMatchObject([exactPlanFor('machine-0'), exactPlanFor('machine-0')]);
    firstTargetRecipe = { ...recipe, definition: { ...recipe.definition, revision: '2' } };
    await review.pressByTestIdAsync('store.software.review.cancel');
    await waitForHomeGovernance(() => expect(hostPicker()).toBeUndefined());

    const beforeMultiSelection = network.requests.length;
    await act(async () => { secondSwitch().props.onValueChange(true); });
    await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId(primary)).not.toBeNull();
        expect(screen.findHostByTestId(primary)?.props.accessibilityState?.disabled).not.toBe(true);
    });
    expect(network.requests.slice(beforeMultiSelection)).toHaveLength(0);
    await screen.pressByTestIdAsync(primary);
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.install')).not.toBeNull());
    expect(review.findByTestId('store.software.review.target.machine-0')).toBeNull();
    const unavailableRow = review.findByTestId(`store.software.review.unavailable.${target.machine.serverIdentityId}.machine-0`);
    expect(unavailableRow).not.toBeNull();
    expect(review.getTextContent()).toContain('Couldn’t read this recipe.');
    await review.pressByTestIdAsync('store.software.review.install');
    await waitForHomeGovernance(() => expect(applied).toHaveLength(4));
    expect(applied[3]).toMatchObject({ targets: [{ machineId: 'machine-1' }] });
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.install')).toBeNull());

    // The Manage grant can be withdrawn after Plan. Home refuses the next, independent admission.
    const refusalCode = 'machine_manage_required';
    let refusedInput: unknown;
    homes.answer(homeId, `POST ${bindExternalActionExecutionAuthorizationHttpPathV1('machines.setup.apply')}`, {
        select: value => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(value);
            refusedInput = envelope.input;
            return { status: 403, body: { error: 'credential_scope_denied', requestId: envelope.requestId,
                failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: refusalCode, httpStatus: 403 } } };
        },
    });
    const preparedReview = prepared;
    if (!preparedReview?.ok) throw new Error('Expected the still-open, reviewed Plan');
    await act(async () => { showStoreSoftwareReview({
        name: 'Exact package', scope: target.scope, machines: { targets: [] }, prepared: preparedReview, apply: reviewedApply,
    }); });
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.install')).not.toBeNull());
    await review.pressByTestIdAsync('store.software.review.install');
    await waitForHomeGovernance(() => expect(review.findByTestId('store.software.review.error')).not.toBeNull());
    expect(refusedInput).toMatchObject({ targets: [{ machineId: 'machine-1' }] });
    expect(applied).toHaveLength(4);
    expect(review.findByTestId('store.software.review')).not.toBeNull();
    await review.pressByTestIdAsync('store.software.review.error-details-toggle');
    expect(review.findByTestId('store.software.review.error-details-code')?.props.children).toContain(refusalCode);
});

it('stops Setup review when another Account coordinates an owned encrypted target', async () => {
    const { target } = await setup();
    const homeId = target.machine.serverIdentityId;
    await act(async () => { await publishMachineInventoryForTest(target.scope, [
        createMachineFixture({ id: 'foreign-coordinator', isShared: true, access: {
            custodian: { accountId: 'other', displayName: 'Other' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
        } }),
        createMachineFixture({ id: 'owned-target', access: {
            custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready',
        } }),
    ]); });
    const { machineSetupPreparedReviewFixture } = await import('@/dev/testkit/fixtures/machineSetupReviewFixtures');
    const { ModalProvider } = await import('@/modal');
    const { showStoreSoftwareReview } = await import('./StoreSoftwareReview');
    const targetPlan = machineSetupPreparedReviewFixture({ homeId, machineId: 'owned-target', administratorRequired: false });
    const apply = vi.fn();
    const screen = await renderScreen(<ModalProvider />);
    await act(async () => { showStoreSoftwareReview({
        name: 'Package', scope: target.scope, machines: { targets: [] }, apply,
        prepared: { ...targetPlan, input: { ...targetPlan.input, machineId: 'foreign-coordinator' } },
    }); });
    const install = () => screen.findHostByTestId('store.software.review.install');
    await waitForHomeGovernance(() => expect(install()).not.toBeNull());
    expect(screen.getTextContent()).toContain('Set up your own computer from its own page.');
    expect(install()?.props.accessibilityState?.disabled).toBe(true);
    expect(apply).not.toHaveBeenCalled();
});

it('asks a package recipe for its declared fields and enables Install only for a valid draft', async () => {
    const { target, entries } = await setup();
    const pkg = { ...ref, recipeId: 'by-name' };
    entries[0] = PluginProjectedMachineRecipeEntryV1Schema.parse({
        id: `${pkg.pluginId}/${pkg.recipeId}`, pluginId: pkg.pluginId, pluginVersion: '1.4.0', source: { kind: 'bundled', locator: pkg.pluginId },
        definition: { id: pkg.recipeId, revision: '1', title: 'Install a package by name', software: true, icon: 'download',
            inputSchema: { type: 'object', properties: { package: { type: 'object', properties: {
                manager: { type: 'string', enum: ['apt', 'brew'] },
                identity: { type: 'object', properties: { name: { type: 'string', pattern: '^[a-z0-9][a-z0-9+.-]*$' },
                    version: { type: 'string', pattern: '^[0-9][0-9.]*$' } }, required: ['name'], additionalProperties: false } },
                required: ['manager', 'identity'], additionalProperties: false } }, required: ['package'], additionalProperties: false },
            inputHints: { fields: [
                { path: 'package.manager', title: 'Package manager', widget: 'select', required: true,
                    options: [{ value: 'apt', label: 'APT' }, { value: 'brew', label: 'Homebrew' }] },
                { path: 'package.identity.name', title: 'Package name', widget: 'text', required: true },
                { path: 'package.identity.version', title: 'Exact version', widget: 'text' },
            ] },
            steps: [{ id: 'install', kind: 'package', manager: { kind: 'input', path: 'package.manager' }, packages: [{ kind: 'input', path: 'package.identity' }] }],
        },
    });
    await publishSoftwareDeclarations(target.scope, [entries[0]!]);
    const machines = { targets: [{ target, machine: { machineId: 'machine-0', platform: 'posix' as const, os: 'linux', arch: 'x64',
        agentIds: [], name: 'Build box', online: true } }] };
    const item = { value: { pluginId: pkg.pluginId, recipeId: pkg.recipeId, revision: '1' }, label: 'Install a package by name',
        icon: 'download' as const, version: '1.4.0', source: { kind: 'bundled', locator: pkg.pluginId } };
    const screen = await renderScreen(<SoftwareListing target={target} item={item} machines={machines} pushed={false} onClose={() => {}} />);
    const primary = () => screen.findHostByTestId('store.software.listing:primary')!;
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Package manager'));
    const text = screen.getTextContent();
    expect(text).not.toContain('Needs exact packages');
    expect(text).toContain('1.4.0');
    expect(text).toContain('Version of the plugin that offers this');
    expect(primary().props.accessibilityHint).toBe('Enter Package manager first');
    await act(async () => { screen.root.findByProps({ accessibilityLabel: 'APT' }).props.onPress?.(); });
    await flushHookEffects();
    expect(primary().props.accessibilityHint).toBe('Enter Package name first');
    await act(async () => { changeTextTestInstance(screen.findHostByTestId('store.software.listing.input.package.identity.name'), 'Bad Name'); });
    await flushHookEffects();
    expect(primary().props.accessibilityHint).toBe('Check the settings');
    await act(async () => { changeTextTestInstance(screen.findHostByTestId('store.software.listing.input.package.identity.name'), 'google-chrome-stable'); });
    await flushHookEffects();
    expect(primary().props.accessibilityHint).toBe('Turn on at least one Machine');
    const { Switch } = await import('@/components/ui/forms/Switch');
    const second = { target: { ...target, machine: { ...target.machine, machineId: 'machine-1' } },
        machine: { ...machines.targets[0]!.machine, machineId: 'machine-1', name: 'Second box' } };
    const listing = (online: boolean) => <SoftwareListing target={target} item={item}
        machines={{ targets: [machines.targets[0]!, { ...second, machine: { ...second.machine, online } }] }}
        pushed={false} onClose={() => {}} />;
    await screen.update(listing(true));
    const secondSwitch = () => screen.root.findAllByType(Switch).find(node => node.props.accessibilityLabel === 'Second box')!;
    await act(async () => { secondSwitch().props.onValueChange(true); });
    expect(secondSwitch().props.value).toBe(true);
    await waitForHomeGovernance(() => expect(primary().props.accessibilityHint).toBeUndefined());
    await screen.update(listing(false));
    // Losing reachability must preserve the person's exact choice and still let them explicitly remove it.
    expect(secondSwitch().props.value).toBe(true);
    expect(secondSwitch().props.disabled).toBe(false);
    expect(primary().props.accessibilityHint).toBeUndefined();
    expect(screen.getTextContent()).toContain('Offline');
    await act(async () => { secondSwitch().props.onValueChange(false); });
    expect(secondSwitch().props.value).toBe(false);
    expect(primary().props.accessibilityHint).toBe('Turn on at least one Machine');

    // The Store page holds the Install on… choice: closing the listing and opening it again keeps it.
    const { SoftwareTargetsDraftProvider } = await import('./StoreSoftwareTargets');
    await act(async () => { storage.setState({ settingsScope: target.scope }); });
    const page = (open: boolean) => <SoftwareTargetsDraftProvider>{open ? listing(true) : null}</SoftwareTargetsDraftProvider>;
    await screen.update(page(true));
    await act(async () => { secondSwitch().props.onValueChange(true); });
    await screen.update(page(false));
    expect(screen.root.findAllByType(Switch)).toHaveLength(0);
    await screen.update(page(true));
    await waitForHomeGovernance(() => expect(secondSwitch().props.value).toBe(true));
    await act(async () => { storage.setState({ settingsScope: { ...target.scope, accountId: 'bob' } }); });
    expect(secondSwitch().props.value).toBe(false);
    await act(async () => { storage.setState({ settingsScope: target.scope }); });
    expect(secondSwitch().props.value).toBe(false);
});

it('lets mixed-kind Search choose the one Machine whose Software it includes, writing the route target', async () => {
    const { target } = await setup();
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const previousState = storage.getState();
    const previousApplied = applied.getAppliedActiveServerSnapshot();
    const previousAvailable = applied.isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => {
        storage.setState(previousState, true);
        applied.publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    });
    await act(async () => {
        storage.setState({ profileScope: target.scope, settingsScope: target.scope });
        applied.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        // The active Account's own Machines, as the reach owner reads them once that Account is current.
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-0', activeAt: Date.now() }),
            createMachineFixture({ id: 'machine-1', activeAt: Date.now() })], true,
        { sourceServerId: target.scope!.serverId, sourceAccountId: target.scope!.accountId, replace: false });
    });
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { resolveCompactAppDestinations, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { StoreSearchPage } = await import('./StoreSearchPage');
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
    const destination = resolveDestinationRefFromHref(catalog, '/plugins?view=search')!;
    function Page() {
        const [params, setParams] = React.useState<Record<string, string>>({ ...destination.params, q: 'Exact package',
            filters: JSON.stringify({ kind: { include: ['software'], exclude: [] } }) });
        return <DestinationInstanceHost tabId="software-search-choose" pathname="/plugins" focused visible ref={{ ...destination, params }}
            navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: values => setParams(previous => {
                const next = { ...previous };
                for (const [key, value] of Object.entries(values)) {
                    if (value === undefined) delete next[key]; else next[key] = value;
                }
                return next;
            }) }}>
            <AppPaneProvider><StoreSearchPage presented /></AppPaneProvider>
        </DestinationInstanceHost>;
    }
    const screen = await renderScreen(<Page />, searchRenderOptions);
    // The shared chip owner the chooser renders.
    const chooser = () => screen.root.findAll(node => node.props.filter?.testID === 'store.search.software.machine')[0];
    await waitForHomeGovernance(() => expect(chooser()).toBeDefined());
    // Nothing is guessed: no Machine is named and no Machine is read until the person chooses one.
    expect(chooser()!.props.filter.selectedId).toBeNull();
    expect(screen.getTextContent()).not.toContain('Connect a Machine');
    expect(network.requests).toHaveLength(0);
    await act(async () => { chooser()!.props.filter.onChange('machine-0'); });
    await waitForHomeGovernance(() => expect(network.requests.map(request => request.targetId)).toEqual(['machine-0']));
    expect(chooser()!.props.filter.selectedId).toBe('machine-0');
    const rowID = `store.kind.search.row.${actionInputOptionValueKey(ref)}`;
    await expectSearchRow(screen, rowID);
});

it('keeps the Software Machine chooser out of a mixed-kind Search that found no Software', async () => {
    const { target } = await setup();
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const previousState = storage.getState();
    const previousApplied = applied.getAppliedActiveServerSnapshot();
    const previousAvailable = applied.isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => {
        storage.setState(previousState, true);
        applied.publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    });
    await act(async () => {
        storage.setState({ profileScope: target.scope, settingsScope: target.scope });
        applied.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-0', activeAt: Date.now() })], true,
            { sourceServerId: target.scope!.serverId, sourceAccountId: target.scope!.accountId, replace: false });
    });
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { resolveCompactAppDestinations, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { StoreSearchPage } = await import('./StoreSearchPage');
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
    const destination = resolveDestinationRefFromHref(catalog, '/plugins?view=search')!;
    const params = { ...destination.params, q: 'zz-no-software-matches-this' };
    const screen = await renderScreen(<DestinationInstanceHost tabId="software-search-none" pathname="/plugins" focused visible
        ref={{ ...destination, params }} navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
        <AppPaneProvider><StoreSearchPage presented /></AppPaneProvider>
    </DestinationInstanceHost>, searchRenderOptions);
    // The page and its held Machines are mounted (the chooser reads them synchronously), so a chooser would be here now.
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.search.field')).not.toBeNull());
    await flushHookEffects();
    await flushHookEffects();
    // The chooser narrows Software results; with none it would sit above every other kind's results.
    expect(screen.root.findAll(node => node.props.filter?.testID === 'store.search.software.machine')).toHaveLength(0);
    expect(screen.findHostByTestId('store.search.software.source')).toBeNull();
});


it('saves exact Node.js configuration to a new preset and keeps a conflicting toolchain intact', async () => {
    const { target, homeId } = await setup('plain');
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { ManagedMachinePresetCreateInputV1Schema, ManagedMachinePresetV1Schema } =
        await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const { Modal } = await import('@/modal');
    const { createMachinePresetCollectionClient } = await import('@/sync/ops/machines/machinePresetCollectionClient');
    const scope = target.scope!;
    const identity = target.machine.serverIdentityId;
    await publishSoftwareDeclarations(scope, []);
    const owner = { kind: 'account' as const, accountId: scope.accountId };
    const toolchain = { adapterId: 'mise', config: '[tools]\nnode = "22"' };
    const otherToolchain = { ...toolchain, config: '[tools]\nnode = "20"' };
    const existing = createPlainManagedMachinePresetFixture({ id: 'existing', homeId: identity, name: 'Existing toolchain',
        owner, revision: 1, setup: { toolchain: otherToolchain } });
    let saved = existing;
    network.setHttpResponder(async (input, init) => homes.request(input, init));
    homes.answer(homeId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [existing] } });
    homes.answer(homeId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] } });
    homes.answer(homeId, '/v1/machines/presets/get', { select: raw => ({ body: {
        kind: 'found', preset: (raw as { id: string }).id === existing.id ? existing : saved,
    } }) });
    homes.answer(homeId, '/v1/machines/presets/create', { select: raw => {
        const input = ManagedMachinePresetCreateInputV1Schema.parse(raw);
        saved = ManagedMachinePresetV1Schema.parse({ ...input, revision: 1, setupRevision: 1 });
        return { body: { kind: 'saved', preset: saved } };
    } });
    await homes.setActionPolicy(homeId, ['machines.presets.create'], 'ui', 'allowed');
    const item = { value: { kind: 'toolchain' as const, adapterId: 'mise', tool: 'node' }, label: 'Node.js' };
    const screen = await renderScreen(<SoftwareListing target={{ ...target, machine: null }} item={item}
        machines={{ targets: [] }} pushed={false} onClose={() => {}} />);
    const prefix = 'store.software.listing.addToPreset';
    const menu = () => screen.tree.findAll(node => node.props.testID === prefix + '.menu' && typeof node.props.onSelect === 'function')[0];
    const section = () => screen.tree.findAll(node => node.props.testID === 'managed-config.setup'
        && typeof node.props.onChange === 'function')[0]?.props.setup;
    const open = async (id: string) => {
        await waitForHomeGovernance(() => expect(menu()).toBeDefined());
        await act(async () => menu()?.props.onOpenChange(true));
        await waitForHomeGovernance(() => expect(menu()?.props.items).toContainEqual(expect.objectContaining({ id })));
        await act(async () => menu()?.props.onSelect(id));
    };
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('store.software.listing:primary')?.props.accessibilityHint,
        screen.getTextContent()).toBe('Turn on at least one Machine'));
    await act(async () => changeTextTestInstance(screen.findHostByTestId('store.software.listing.config'), toolchain.config));
    expect(screen.findByTestId(prefix)).not.toBeNull();
    await open(existing.id);
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.error')).not.toBeNull());
    expect(section()?.toolchain).toEqual(otherToolchain);
    expect(homes.requestsFor('/v1/machines/presets/update')).toHaveLength(0);
    await screen.pressByTestIdAsync('managed-config.continuation-cancel');
    await waitForHomeGovernance(() => expect(menu()).toBeDefined());
    expect(screen.findByTestId(prefix + '.open')).toBeNull();
    await open('store.preset.new');
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.setup-only')).not.toBeNull());
    await screen.pressByTestIdAsync('managed-picker.setup-only');
    await waitForHomeGovernance(() => expect(section()).toEqual({ toolchain }));
    expect(homes.requestsFor('/v1/machines/presets/create')).toHaveLength(0);
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValueOnce('Node build');
    onTestFinished(() => prompt.mockRestore());
    const rename = screen.tree.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.endsWith(':rename') && typeof node.props.onPress === 'function')[0]!;
    await act(async () => rename.props.onPress());
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.create')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('managed-config.create');
    await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/machines/presets/create')).toHaveLength(1));
    expect(saved.content).toMatchObject({ t: 'plain', v: { name: 'Node build', setup: { toolchain } } });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Added to Node build'));
    expect(screen.findByTestId(prefix + '.open')).not.toBeNull();
    const reopened = await createMachinePresetCollectionClient(scope, identity)
        .read('machines.presets.get', { homeId: identity, id: saved.id });
    expect(reopened).toMatchObject({ kind: 'succeeded', value: { kind: 'found', preset: { setup: { toolchain } } } });
});

it('leads an unselected Node.js listing to the Machine chooser and leaves target support to Review', async () => {
    const { target } = await setup();
    await publishSoftwareDeclarations(target.scope, []);
    const item = { value: { kind: 'toolchain' as const, adapterId: 'mise', tool: 'node' }, label: 'Node.js' };
    const machines = { targets: ['machine-0', 'machine-1'].map(machineId => ({
        target: { ...target, machine: { ...target.machine, machineId } },
        machine: { machineId, platform: 'posix' as const, os: machineId === 'machine-0' ? 'darwin' : 'linux',
            arch: machineId === 'machine-0' ? 'arm64' : 'x64', agentIds: [], name: machineId, online: true, offline: false, lastSeenAt: null },
    })) };
    const screen = await renderScreen(<SoftwareListing target={target} item={item} machines={machines} pushed={false} onClose={() => {}} />);
    const primary = () => screen.findHostByTestId('store.software.listing:primary')!;
    await waitForHomeGovernance(() => expect(primary().props.accessibilityHint).toBe('Turn on at least one Machine'));
    const chooser = screen.root.findAll(node => node.props.filter?.testID === 'store.software.listing.chooseMachine')[0];
    expect(chooser).toBeDefined();
    await act(async () => { chooser!.props.filter.onChange('machine-0'); });
    expect(primary().props.accessibilityHint).toBe('Mise configuration');
    const { Switch } = await import('@/components/ui/forms/Switch');
    const switchFor = (machineId: string) => screen.root.findAllByType(Switch)
        .find(node => node.props.accessibilityLabel === machineId)!;
    expect(switchFor('machine-0').props.value).toBe(true);
    await act(async () => { changeTextTestInstance(screen.findHostByTestId('store.software.listing.config'), '[tools]\nnode = "22"'); });
    expect(primary().props.accessibilityState?.disabled).not.toBe(true);
    expect(screen.getTextContent()).not.toContain('Needs a Linux x64 Machine.');
    expect(switchFor('machine-1').props.disabled).toBe(false);
    await act(async () => { switchFor('machine-1').props.onValueChange(true); });
    await act(async () => { switchFor('machine-0').props.onValueChange(false); });
    await waitForHomeGovernance(() => expect(primary().props.accessibilityState?.disabled).not.toBe(true));
    expect(switchFor('machine-1').props.value).toBe(true);
    expect(network.requests).toHaveLength(0);
    expect(screen.root.findAll(node => node.props.filter?.testID === 'store.software.listing.chooseMachine')).toHaveLength(0);
});
