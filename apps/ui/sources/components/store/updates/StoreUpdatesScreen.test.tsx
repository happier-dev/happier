import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createDeferred, createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { BrowserExtensionsListResultV1Schema, BrowserExtensionMutationResultV1Schema,
    BROWSER_EXTENSION_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions';
import { bindExternalActionExecutionAuthorizationHttpPathV1,
    ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ThemeProfileArtifactHeaderSchema } from '@happier-dev/protocol/account/settings/themeProfileArtifact';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createArtifactListHttpResponse, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { pushRuntimeFetchOverlay, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { t } from '@/text';

vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { StoreUpdatesScreen } = await import('./StoreUpdatesScreen');
const { NO_STORE_UPDATE_ROWS, StoreUpdateRow } = await import('./StoreUpdateRow');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { ModalProvider } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storage');
const { StoreMachineScopeContext } = await import('@/components/settings/plugins/model/useStoreMachineScope');

afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

it.each(['none', 'only', 'sibling'] as const)('keeps theme updates visible with this computer refusal: %s', async refusal => {
    const refused = refusal !== 'none';
    const themeCount = refused ? 1 : 200;
    const home = await account.restore({ currentAccount: true, serverIdentityId: `srv_store_theme_updates_${refusal}`,
        machines: [createMachineFixture({ id: 'updates-machine', createdAt: 2, activeAt: Date.now(), metadata: {
            ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: [] },
        } }), ...(refusal === 'sibling' ? [createMachineFixture({ id: 'second-machine', createdAt: 1, activeAt: Date.now() })] : [])] });
    const scope = storage.getState().settingsScope!;
    const rows: Extract<DecryptedArtifact, { isDecrypted: true }>[] = Array.from({ length: themeCount }, (_, index) => ({
        id: `update-theme-${index}`, sourceServerId: scope.serverId, ownerAccountId: scope.accountId, access: 'owner',
        isDecrypted: true, title: `Theme ${index}`, headerVersion: 1, bodyVersion: 1, seq: index, createdAt: 0, updatedAt: 0,
        rawHeader: ThemeProfileArtifactHeaderSchema.parse({ v: 1, kind: 'theme_profile.v1', title: `Theme ${index}`,
            mode: 'dark', themeSource: { kind: 'store', contributionId: 'dark', provenance: { sourceId: 'builtin:open-vsx',
                itemId: `sample/palette-${index}`, sourceUrl: 'https://open-vsx.org/api', format: 'open-vsx',
                importedAt: 1, ref: { kind: 'version', version: '1.0.0' } } },
            compatibility: { status: 'supported', unsupportedPaths: [] }, palette: { overrides: {}, radius: 'soft' } }),
    }));
    const persisted = rows.map(row => createPlainArtifactHttpFixture(row, scope.accountId));
    const catalog = createPromptLibraryCatalogBoundary();
    for (const path of ['/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/registry-sources']) {
        account.home.answer(home.serverId, `GET ${path}`, { select: async () => ({
            body: await (await catalog.handle(path))!.json(),
        }) });
    }
    // Public registry HTTP and Account HTTP are genuine boundaries; the theme tracker stays real.
    setRuntimeFetch(async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (url.origin === 'https://open-vsx.org') return Response.json({ namespace: 'sample',
            name: url.pathname.split('/')[3], version: '2.0.0', displayName: 'Palette',
            files: { manifest: 'https://open-vsx.org/manifest.json', download: 'https://open-vsx.org/package.vsix',
                sha256: 'https://open-vsx.org/package.sha256' } });
        return account.home.request(input, init);
    });
    for (const row of persisted) account.home.artifacts(home.serverId).replaceStoredRow(row);
    account.home.answer(home.serverId, 'GET /v1/artifacts', { select: async (_input, request) => ({ body:
        await createArtifactListHttpResponse(new URL(request.url), persisted).json(),
    }) });
    account.home.answer(home.serverId, '/v1/actions/browser.extensions.list', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        return { body: { v: 1, actionId: 'browser.extensions.list', requestId: envelope.requestId,
            execution: { ok: true, result: { status: 'ready', entries: [] } } } };
    } });
    const checks: Array<{ machineId: string; kind: unknown }> = [];
    account.home.answer(home.serverId, '/v1/actions/registries.updates.check', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        if (envelope.target?.kind !== 'machine') throw new Error('Expected a Machine update carrier');
        const { machineId } = envelope.target;
        const { kind } = envelope.input as { kind?: string };
        checks.push({ machineId, kind });
        const machineRefused = refusal === 'only' || (refusal === 'sibling' && machineId === 'second-machine' && kind === 'browserExtension');
        return { body: { v: 1, actionId: 'registries.updates.check', requestId: envelope.requestId,
            execution: machineRefused
                ? { ok: false, errorCode: 'machine_unavailable', error: 'Computer refused the check' }
                : { ok: true, result: { checkedAt: 10, results: [] } } } };
    } });
    const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
        <StoreMachineScopeContext.Provider value={null}><StoreUpdatesScreen /></StoreMachineScopeContext.Provider>
    </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
    await vi.waitFor(() => expect(screen.findAll(node => Array.isArray(node.props.families))[0]?.props.families
        .find((family: { kind: string }) => family.kind === 'theme')?.result.rows).toHaveLength(themeCount));
    await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('store.updates.checkNow');
    if (refusal === 'sibling') {
        await vi.waitFor(() => expect(checks).toContainEqual({ machineId: 'second-machine', kind: 'browserExtension' }));
        expect(checks[0]).toEqual({ machineId: 'updates-machine', kind: undefined });
    } else {
        await vi.waitFor(() => expect(checks).toHaveLength(1));
    }
    await vi.waitFor(() => expect(screen.tree.findAllByType(StoreUpdateRow).length, JSON.stringify({
        themeRows: screen.findAll(node => Array.isArray(node.props.families))[0]?.props.families
            .find((family: { kind: string }) => family.kind === 'theme')?.result.rows.length,
        failure: screen.findByTestId('store.updates.checkFailed')?.props.diagnosticCode,
    })).toBeGreaterThan(0));
    await act(async () => screen.findHostByTestId('store.updates')?.props.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 960, height: 600 } },
    }));
    const mounted = screen.tree.findAllByType(StoreUpdateRow);
    console.info('[theme-window-cost] Store updates', { source: rows.length, mounted: mounted.length });
    if (refused) {
        expect(mounted).toHaveLength(1);
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        await vi.waitFor(() => {
            const notices = screen.tree.findAllByType(SurfaceStateCard).filter(card => card.props.testID === 'store.updates.checkFailed');
            expect(notices[0]?.props.diagnosticCode).toBe(
                refusal === 'sibling' ? 'second-machine · browserExtension · machine_unavailable' : 'machine_unavailable',
            );
            expect(notices).toHaveLength(1);
        });
    } else {
        expect(mounted.length).toBeLessThan(themeCount);
    }
    expect(mounted[0]!.findAll(node => typeof node.props.description === 'string'
        && node.props.description.includes('1.0.0 → 2.0.0')).length).toBeGreaterThan(0);
    const { router } = await import('expo-router');
    await screen.pressByTestIdAsync(`${mounted[0]!.props.testID}.review`);
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/(app)/plugins/listing',
        params: { selection: JSON.stringify({ type: 'registryItem', kind: 'theme',
            ...mounted[0]!.props.entry.row.native.listing }) },
    }));
    await screen.unmount();
});

it.each([2, 20])('checks %i copies through a single selected-slug update request', async count => {
    const home = await account.restore({ currentAccount: true, serverIdentityId: 'srv_store_copy_batch' });
    const scope = storage.getState().settingsScope!;
    const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
    const { COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 } = await import('@happier-dev/protocol/registries');
    const { createUiRegistryActionExecuteV1 } = await import('@/registries/registryHostDeps');
    const registry = await import('@/registries/registryHostDeps');
    const copyActions = vi.fn();
    const executeSpy = vi.spyOn(registry, 'createUiRegistryActionExecuteV1').mockImplementation((...args) => {
        const execute = createUiRegistryActionExecuteV1(...args);
        return (operation: Parameters<typeof execute>[0]) => {
            if (operation.actionId === 'registries.updates.check' && operation.input && typeof operation.input === 'object'
                && ('source' in operation.input || 'copies' in operation.input)) copyActions(operation.input);
            return execute(operation);
        };
    });
    const url = 'https://copy-batch.test/v1/community-index/catalog.json';
    const sourceId = deriveMarketplaceSourceId(url);
    const slugs = Array.from({ length: count }, (_, index) => `copied-prompt-${index}`);
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, sources: [{ id: sourceId, title: 'Copy catalog', url, format: 'happier-catalog',
            kinds: ['prompt'], enabled: true, addedAt: 1 }], disabledSourceIds: [] } }] });
    for (const path of ['/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/registry-sources']) {
        account.home.answer(home.serverId, 'GET ' + path, { select: async () => ({ body: await (await catalog.handle(path))!.json() }) });
    }
    const exact: string[] = [];
    const selected: string[][] = [];
    const disposeFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
        const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (requested.origin !== 'https://copy-batch.test') return next(input, init);
        if (requested.pathname === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1) {
            const { slugs: requestedSlugs } = JSON.parse(String(init?.body)) as { slugs: string[] };
            selected.push(requestedSlugs);
            return Response.json({ listings: requestedSlugs.map(slug => ({ slug, kind: 'prompt', status: 'live', version: '2' })) });
        }
        const itemId = requested.pathname.split('/').at(-1)!;
        exact.push(itemId);
        return Response.json({ status: 'live', summary: { sourceId, itemId, kind: 'prompt', title: itemId, version: '2' },
            markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null, versions: [] });
    });
    try {
        const copies = slugs.map(itemId => createPlainArtifactHttpFixture({
            id: itemId, isDecrypted: true, title: itemId, sourceServerId: scope.serverId,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            rawHeader: { v: 1, kind: 'prompt_doc.v2', title: itemId, storeCopy: { lineage: {
                source: { sourceId, itemId, version: '1' }, baseContentHash: 'a'.repeat(64),
            } } },
        }, scope.accountId));
        for (const copy of copies) account.home.artifacts(home.serverId).replaceStoredRow(copy);
        account.home.answer(home.serverId, 'GET /v1/artifacts', { select: async (_input, request) => ({ body:
            await createArtifactListHttpResponse(new URL(request.url), copies).json(),
        }) });
        const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
            <StoreMachineScopeContext.Provider value={null}><StoreUpdatesScreen /></StoreMachineScopeContext.Provider>
        </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
        await vi.waitFor(() => {
            expect(storage.getState().artifacts[slugs.at(-1)!]).toBeDefined();
            expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false);
        });
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('1 → 2'));
        expect({ actions: copyActions.mock.calls.length, requests: selected.length, exact: exact.length })
            .toEqual({ actions: 1, requests: 1, exact: 0 });
        expect(new Set(selected[0])).toEqual(new Set(slugs));
        await screen.unmount();
    } finally {
        disposeFetch();
        executeSpy.mockRestore();
    }
});

it('waits for the Home copy inventory and recovers it before checking a copied item', async () => {
    const home = await account.restore({ currentAccount: true, serverIdentityId: 'srv_store_copy_failure',
        machines: [createMachineFixture({ id: 'updates-machine', activeAt: Date.now() })] });
    const scope = storage.getState().settingsScope!;
    const source = { sourceId: 'copy-catalog', itemId: 'sample', version: '1' };
    const title = 'Copied prompt';
    const row = createPlainArtifactHttpFixture({
        id: 'copied-prompt', isDecrypted: true, title, sourceServerId: scope.serverId,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        rawHeader: { v: 1, kind: 'prompt_doc.v2', title,
            storeCopy: { lineage: { source, baseContentHash: 'a'.repeat(64) } } },
        body: JSON.stringify({ v: 1, markdown: 'Review the release.', createdAtMs: 1, updatedAtMs: 1 }),
    }, scope.accountId);
    account.home.artifacts(home.serverId).replaceStoredRow(row);
    const stalled = createDeferred<void>();
    let copyReads = 0;
    let recovered = false;
    account.home.answer(home.serverId, 'GET /v1/artifacts', { select: async (_input, request) => {
        const url = new URL(request.url);
        if (url.searchParams.get('kind') === 'prompt_doc.v2' || url.searchParams.get('kinds')?.includes('prompt_doc.v2')) {
            copyReads += 1;
            await stalled.promise;
            if (!recovered) return { status: 503, body: { error: 'unavailable' } };
        }
        return { body: await createArtifactListHttpResponse(url, [row]).json() };
    } });
    // A Home that cannot read its source catalog yields an Action-level typed refusal.
    account.home.answer(home.serverId, 'GET /v1/account/entity-rows/prompt-library/registry-sources',
        { body: { status: 'unavailable' } });
    const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
        <StoreMachineScopeContext.Provider value={null}><StoreUpdatesScreen /></StoreMachineScopeContext.Provider>
    </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
    try {
        await vi.waitFor(() => expect(copyReads).toBeGreaterThan(0));
        expect.soft(screen.findByTestId('store.updates.loading')).not.toBeNull();
        expect.soft(screen.findByTestId('store.updates.noSources')).toBeNull();
        expect.soft(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(true);
        await act(async () => { stalled.resolve(); });
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkFailed.retry')).not.toBeNull());
        expect(screen.findByTestId('store.updates.noSources')).toBeNull();
        recovered = true;
        await screen.pressByTestIdAsync('store.updates.checkFailed.retry');
        await vi.waitFor(() => {
            expect(storage.getState().artifacts[row.id]).toBeDefined();
            expect(screen.findByTestId('store.updates.checkFailed')).toBeNull();
            expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false);
        });
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('promptLibrary.registriesStatus.invalidSource')));
        expect(screen.getTextContent()).not.toContain(source.sourceId);
    } finally {
        stalled.resolve();
        await screen.unmount();
    }
});

async function renderExtensionUpdate(partial = false, selectedMachine = false) {
    const machineId = 'extensions-machine';
    const extensionId = 'a'.repeat(32);
    const scope = await account.restore({ currentAccount: true, serverIdentityId: 'srv_store_updates',
        machines: [createMachineFixture({ id: machineId, activeAt: Date.now(), metadata: {
            ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: [] },
        } }), ...(selectedMachine ? [createMachineFixture({ id: 'other-machine', activeAt: Date.now() })] : [])] });
    const inventory = BrowserExtensionsListResultV1Schema.parse({ status: 'ready', entries: [{ profileId: 'work',
        restartRequired: false, extension: { id: extensionId, name: 'Passwords', version: '1.0', enabled: true,
            source: { kind: 'webStore', extensionId }, directory: '/browser/extensions/passwords',
            permissions: ['storage'], hostPermissions: [],
            upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } },
        } }] });
    if (inventory.status !== 'ready') throw new Error('Expected ready extension inventory');
    const extension = inventory.entries[0]!;
    if (partial) {
        inventory.entries = [];
        await act(async () => { storage.setState({ machineListStatusByServerId: Object.fromEntries(
            Object.keys(storage.getState().machineListByServerId).map(serverId => [serverId, 'loading' as const]),
        ) }); });
    }
    const inventoryTargets: string[] = [];
    account.home.answer(scope.serverId, '/v1/actions/browser.extensions.list', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        if (envelope.target?.kind === 'machine') inventoryTargets.push(envelope.target.machineId);
        return { body: { v: 1, actionId: 'browser.extensions.list', requestId: envelope.requestId,
            execution: { ok: true, result: inventory } } };
    } });
    if (selectedMachine) {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishStoreUpdatesCount } = await import('./storeUpdatesSummary');
        publishStoreUpdatesCount(captureActiveServerAccountScopeLifetime()!, 3);
    }
    const { storeMachineRouteParams } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { machine: machineParam } = storeMachineRouteParams({ serverId: 'srv_store_updates', machineId });
    if (machineParam === undefined) throw new Error('Expected the selected machine route parameter');
    const navigation = { push: vi.fn(), pushRetainingCurrent: vi.fn(), replace: vi.fn(), back: vi.fn(), setParams: vi.fn() };
    const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
        {selectedMachine ? <DestinationInstanceHost tabId="updates" pathname="/plugins"
            ref={{ kind: 'plugins', params: { view: 'updates', machine: machineParam } }}
            focused visible navigation={navigation}>
            <StoreUpdatesScreen />
        </DestinationInstanceHost> : <StoreUpdatesScreen />}
    </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
    const rowId = `store.updates.row.${serverAccountScopedResourceKey(storage.getState().settingsScope!, 'browserExtension', machineId, 'work', extensionId)}`;
    await vi.waitFor(() => expect(screen.findHostByTestId(partial ? 'store.updates.coverage.partial' : rowId)).not.toBeNull());
    return { screen, rowId, scope, machineId, extensionId, inventory, extension, inventoryTargets };
}

it('checks only the linked Store Machine and preserves the Home badge', async () => {
    const { screen, rowId, scope, machineId, extensionId, inventory, inventoryTargets } = await renderExtensionUpdate(false, true);
    const targets: string[] = [];
    account.home.answer(scope.serverId, '/v1/actions/registries.updates.check', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        if (envelope.target?.kind !== 'machine') throw new Error('Expected a Machine update carrier');
        targets.push(envelope.target.machineId);
        inventory.entries[0]!.extension.upstream = { state: 'current' };
        return { body: { v: 1, actionId: 'registries.updates.check', requestId: envelope.requestId,
            execution: { ok: true, result: { checkedAt: 10, results: [{ kind: 'browserExtension',
                key: JSON.stringify(['work', extensionId]), upstream: { state: 'current' } }] } } } };
    } });
    await screen.pressByTestIdAsync('store.updates.checkNow');
    await vi.waitFor(() => expect(targets.length).toBeGreaterThan(0));
    expect([...new Set(targets)]).toEqual([machineId]);
    expect([...new Set(inventoryTargets)]).toEqual([machineId]);
    await vi.waitFor(() => expect(screen.findHostByTestId(`${rowId}.review`)).toBeNull());
    expect(screen.findHostByTestId(rowId)).not.toBeNull();
    const { useStoreUpdatesCount } = await import('./storeUpdatesSummary');
    const badge = await renderHook(() => useStoreUpdatesCount(storage.getState().settingsScope));
    expect(badge.getCurrent()).toBe(3);
});

it.each([false, true])('checks Account updates past a remembered computer (online: %s)', async online => {
    const { writeMachineAdministrationTargetPreferenceToDevice } = await import('@/sync/domains/state/machineAdministrationUiState');
    const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
    const machines = [
        createMachineFixture({ id: 'remembered', createdAt: 2, activeAt: online ? Date.now() : 1 }),
        createMachineFixture({ id: 'working', createdAt: 1, activeAt: Date.now() }),
    ];
    const scope = await account.restore({ currentAccount: true, serverIdentityId: 'srv_remembered_updates', machines });
    const settingsScope = storage.getState().settingsScope;
    if (!settingsScope) throw new Error('Expected the mounted Account settings scope');
    const { useStoreActionTarget } = await import('@/components/settings/plugins/model/useStoreMachineScope');
    writeMachineAdministrationTargetPreferenceToDevice(settingsScope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins,
        { serverIdentityId: settingsScope.serverId, machineId: 'remembered' });
    const target = await renderHook(() => useStoreActionTarget(undefined, true, settingsScope));
    await vi.waitFor(() => expect(target.getCurrent()).toEqual({ kind: 'machine', machineId: 'remembered' }));
    const targets: string[] = [];
    account.home.answer(scope.serverId, '/v1/actions/registries.updates.check', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        const machineId = envelope.target?.kind === 'machine' ? envelope.target.machineId : '';
        targets.push(machineId);
        return { body: { v: 1, actionId: 'registries.updates.check', requestId: envelope.requestId,
            execution: machineId === 'working'
                ? { ok: true, result: { checkedAt: 10, results: [{ kind: 'skill', key: 'held-skill',
                    upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0.0' } } }] } }
                : { ok: false, errorCode: 'machine_unavailable', error: 'Computer refused the check' } } };
    } });
    const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
        <StoreUpdatesScreen />
    </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(targets).toContain('working'));
        if (online) expect(targets[0]).toBe('remembered');
        else expect(targets).not.toContain('remembered');
    } finally {
        await screen.unmount();
        writeMachineAdministrationTargetPreferenceToDevice(settingsScope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins, null);
    }
});

it("opens a plugin's update on the Machine it was found on, not the one the surface shows", async () => {
    const { readStoreMachineRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const machines = [
        createMachineFixture({ id: 'desk', metadata: { ...createMachineFixture().metadata!, displayName: 'Desk computer' } }),
        createMachineFixture({ id: 'studio', metadata: { ...createMachineFixture().metadata!, displayName: 'Studio computer' } }),
    ];
    const scope = await account.restore({ currentAccount: true, serverIdentityId: 'srv_updates', machines });
    await account.publishMachines(scope.serverId, machines);
    const materialization = (machineId: string) => ({ serverIdentityId: 'srv_updates', machineId, materializationId: `tools-${machineId}`,
        pluginId: 'example.tools', version: '1.0.0', sourceClass: 'localPath' as const, portableRelease: false, uiArtifacts: [],
        enabled: true, trustState: 'trusted' as const, observedAt: 1 });
    const installations = ['desk', 'studio'].map(machineId => ({ materialization: materialization(machineId) }));
    // The row reads only these installed facts; nothing here installs or checks.
    const row = { kind: 'plugin', key: 'plugin:example.tools', scope: { serverId: 'srv_updates', accountId: 'account' },
        installations, native: { pluginId: 'example.tools', installations } } as unknown as Parameters<typeof StoreUpdateRow>[0]['entry']['row'];
    const go = vi.fn();
    const screen = await renderScreen(<><StoreUpdateRow testID="update" entry={{ key: 'update', row, machineId: 'studio', state: 'available', from: '1.0.0', to: '2.0.0' }}
        host={{ ...NO_STORE_UPDATE_ROWS, input: { ...NO_STORE_UPDATE_ROWS.input, machine: { serverIdentityId: 'srv_updates', machineId: 'desk' } }, go }} />
        <StoreUpdateRow testID="other-update" entry={{ key: 'other-update', row, machineId: 'desk', state: 'available', from: null, to: '3.0.0' }}
            host={{ ...NO_STORE_UPDATE_ROWS, go }} /></>);
    expect(screen.getTextContent()).toContain(`Studio computer · 1.0.0 → 2.0.0 · ${t('capabilities.store.updates.ready')}`);
    expect(screen.getTextContent()).toContain(`Desk computer · 3.0.0 · ${t('capabilities.store.updates.ready')}`);
    await screen.pressByTestIdAsync('update.review');
    expect(readStoreMachineRoute(go.mock.calls[0]![0].params)).toEqual({ serverId: 'srv_updates', machineId: 'studio' });
});

it('checks only the selected Project and keeps the last Home count in the badge', async () => {
    const machineId = 'project-app-machine';
    const serverId = 'srv_project_updates';
    const projects = ['alpha', 'beta'].map(projectKey => ({ serverId, projectKey }));
    const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
    const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
    const completeCensus = createDeferred<void>();
    const home = await account.restore({ currentAccount: true, serverIdentityId: serverId,
        httpAnswers: { ['POST ' + PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/list']: { select: async () => {
            await completeCensus.promise;
            return { body: createPlainProjectAccountRowListFixture({
                workspaceRefs: projects.map(({ projectKey, serverId }) => ({
                    id: 'workspace-' + projectKey, serverId, projectKey, machineId, label: projectKey,
                    rootPath: '/' + projectKey, createdAtMs: 1, source: { sourceId: projectKey + '-source', revision: 1 },
                })),
            }) };
        } } },
        machines: [machineId, 'second-project-machine'].map(id => createMachineFixture({
            id, activeAt: Date.now(), metadata: {
                ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: [] },
            },
        })) });
    const scope = storage.getState().settingsScope!;
    const { sync } = await import('@/sync/sync');
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const { router } = await import('expo-router');
    const { storeProjectRouteParams } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
    const { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/mcp/servers/serverRowsV1');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    const { useStoreUpdatesCount } = await import('./storeUpdatesSummary');
    function Badge() {
        const count = useStoreUpdatesCount(scope);
        return <React.Fragment>{count === null ? null : <BadgeValue count={count} />}</React.Fragment>;
    }
    function BadgeValue(_props: { count: number }) { return null; }

    const context = await captureLazyActionAccountContext(scope.serverId);
    const environments = projects.map(({ projectKey }) => createDeploymentEnvironmentHeaderV1({
        id: projectKey, contentArtifactId: projectKey + '-label', projectSourceId: projectKey + '-source',
        serverId: scope.serverId, controllerMachineId: machineId, buildMachineId: machineId,
        owner: { kind: 'account', accountId: scope.accountId },
    }));
    const appListDemands: (string | null)[] = [];
    let unrelatedFailures = true;
    account.home.answer(home.serverId, '/v1/deployments/environments', { select: (_input, request) => {
        const source = new URL(request.url).searchParams.get('projectSourceId');
        appListDemands.push(source);
        if (unrelatedFailures && source === 'beta-source') return { status: 503, body: { error: 'unavailable' } };
        return { body: { ok: true, items: environments.filter(environment => !source || environment.projectSourceId === source),
            runtimeTargetLinks: [], nextCursor: null, coverage: 'complete' } };
    } });
    const inventoryTargets: string[] = [];
    account.home.answer(home.serverId, '/v1/actions/browser.extensions.list', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        if (envelope.target?.kind === 'machine') inventoryTargets.push(envelope.target.machineId);
        return { body: { v: 1, actionId: 'browser.extensions.list', requestId: envelope.requestId,
            execution: { ok: true, result: { status: 'ready', entries: [] } } } };
    } });
    account.home.answer(home.serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, {
        body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } },
    });
    account.home.answer(home.serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, {
        body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } },
    });
    const upstream = { state: 'update_available', latest: { kind: 'version', version: '2.0.0' } };
    const unreachable = { state: 'unchecked', reason: { state: 'unreachable' } };
    const appCheckDemands: string[][] = [];
    account.home.answer(home.serverId, '/v1/actions/registries.updates.check', { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
        const { REGISTRY_ACTION_INPUT_SCHEMAS_V1 } = registryActions;
        const input = REGISTRY_ACTION_INPUT_SCHEMAS_V1['registries.updates.check'].parse(envelope.input);
        if ('environments' in input) appCheckDemands.push(input.environments.map(({ environmentId }) => environmentId));
        const results = 'environments' in input ? input.environments.map(({ environmentId }) => ({
            kind: 'app', key: environmentId, upstream: environmentId === 'alpha' ? { state: 'current' }
                : unrelatedFailures ? unreachable : upstream,
            ...(environmentId === 'beta' && unrelatedFailures ? { sourceTitle: 'Beta App source' } : {}),
        })) : unrelatedFailures && !('keys' in input && input.keys)
            ? [{ kind: 'mcpServer', key: 'unrelated-mcp', upstream: unreachable, sourceTitle: 'Other MCP source' }] : [];
        return { body: { v: 1, actionId: 'registries.updates.check', requestId: envelope.requestId,
            execution: { ok: true, result: { checkedAt: 10, results } } } };
    } });
    const registryActions = await import('@happier-dev/protocol/registries');
    const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
    const copySourceUrl = 'https://copy-catalog.test/catalog.json';
    const copySourceId = deriveMarketplaceSourceId(copySourceUrl);
    let copySourceReads = 0;
    let heldCopyResponse: Promise<Response> | null = null;
    let copySource: 'offered' | 'removed' | 'unreachable' = 'offered';
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, sources: [{ id: copySourceId, title: 'Copy catalog', url: copySourceUrl, format: 'happier-catalog',
            kinds: ['prompt'], enabled: true, addedAt: 1 }], disabledSourceIds: [] } }] });
    for (const path of ['/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/registry-sources']) {
        account.home.answer(home.serverId, 'GET ' + path, { select: async () => ({ body: await (await catalog.handle(path))!.json() }) });
    }
    const disposeFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (url.href === copySourceUrl) {
            copySourceReads++;
            if (heldCopyResponse) return heldCopyResponse;
            if (copySource === 'unreachable') return new Response('unavailable', { status: 503 });
            return Response.json({ v: 1, kind: 'happier-catalog', items: copySource === 'removed' ? [] : [{ summary: {
                sourceId: copySourceId, kind: 'prompt', itemId: 'sample', version: '2', title: 'Copied prompt',
            } }] });
        }
        if (url.origin === 'https://open-vsx.org') return Response.json({ namespace: 'sample',
            name: 'project-palette', version: '2.0.0', displayName: 'Palette',
            files: { manifest: 'https://open-vsx.org/manifest.json', download: 'https://open-vsx.org/package.vsix',
                sha256: 'https://open-vsx.org/package.sha256' } });
        return next(input, init);
    });
    const theme = createPlainArtifactHttpFixture({
        id: 'project-update-account-theme', isDecrypted: true, title: 'Account Theme', sourceServerId: scope.serverId,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        rawHeader: ThemeProfileArtifactHeaderSchema.parse({ v: 1, kind: 'theme_profile.v1', title: 'Account Theme',
            mode: 'dark', themeSource: { kind: 'store', contributionId: 'dark', provenance: { sourceId: 'builtin:open-vsx',
                itemId: 'sample/project-palette', sourceUrl: 'https://open-vsx.org/api', format: 'open-vsx',
                importedAt: 1, ref: { kind: 'version', version: '1.0.0' } } },
            compatibility: { status: 'supported', unsupportedPaths: [] }, palette: { overrides: {}, radius: 'soft' } }),
    }, scope.accountId);
    const copy = createPlainArtifactHttpFixture({
        id: 'project-updates-copied-prompt', isDecrypted: true, title: 'Copied prompt', sourceServerId: scope.serverId,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        rawHeader: { v: 1, kind: 'prompt_doc.v2', title: 'Copied prompt', storeCopy: { lineage: {
            source: { sourceId: copySourceId, itemId: 'sample', version: '1' }, baseContentHash: 'a'.repeat(64),
        } } },
        body: JSON.stringify({ v: 1, markdown: 'Review the release.', createdAtMs: 1, updatedAtMs: 1 }),
    }, scope.accountId);
    for (const artifact of [theme, copy]) account.home.artifacts(home.serverId).replaceStoredRow(artifact);
    account.home.answer(home.serverId, 'GET /v1/artifacts', { select: async (_input, request) => ({ body:
        await createArtifactListHttpResponse(new URL(request.url), [theme, copy]).json(),
    }) });
    const pick = (index: number | null) => act(async () => router.setParams(storeProjectRouteParams(index === null ? null : projects[index]!)));
    try {
        replacePluginAccountAvailabilityProjection({ scope: context.accountLifetime.scope, snapshot: { availabilityCursor: 1,
            intentReads: [], materializations: [], snapshots: [], inventoryComplete: true } });
        for (const environment of environments) {
            await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.id },
                body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content) });
        }
        await pick(0);
        const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
            <StoreMachineScopeContext.Provider value={null}><StoreUpdatesScreen /><Badge /></StoreMachineScopeContext.Provider>
        </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
        const updateNames = () => screen.tree.findAllByType(StoreUpdateRow).map(node => {
            const row = node.props.entry.row;
            return row.kind === 'app' ? row.native.environment.id : row.kind;
        }).sort();
        const families = () => screen.findAll(node => Array.isArray(node.props.families))[0]?.props.families;
        const familyRows = (kind: string) => families()?.find((family: { kind: string }) => family.kind === kind)?.result.rows;
        const badgeCount = () => screen.tree.findAllByType(BadgeValue)[0]?.props.count;
        expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(true);
        expect.soft(inventoryTargets).toEqual([]);
        await act(async () => {
            completeCensus.resolve();
            expect(await sync.refreshProjectAccountRows(undefined, { fresh: true })).toEqual({ status: 'ready' });
        });
        expect(screen.tree.findByType(SelectionListFilterChip).props.filter.valueLabel).toBe('alpha');
        await vi.waitFor(() => {
            expect(familyRows('app')).toHaveLength(1);
            expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false);
        });
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
        expect.soft(inventoryTargets).toEqual([]);
        expect.soft(screen.findByTestId('store.updates.upToDate') !== null).toBe(true);
        expect.soft(screen.findByTestId('store.updates.checkFailed') === null).toBe(true);
        expect.soft([...new Set(appListDemands)]).toEqual(['alpha-source']);
        expect.soft(appCheckDemands).toEqual([['alpha']]);
        expect.soft(copySourceReads).toBe(0);
        expect.soft(badgeCount()).toBeUndefined();

        inventoryTargets.length = 0;
        await pick(null);
        await vi.waitFor(() => {
            expect(familyRows('app')).toHaveLength(2);
            expect(familyRows('theme')).toHaveLength(1);
            expect(storage.getState().artifacts[copy.id]).toBeDefined();
            expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false);
        });
        await vi.waitFor(() => expect([...inventoryTargets].sort()).toEqual([machineId, 'second-project-machine']));
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => {
            const text = screen.getTextContent();
            expect(text).toContain('Beta App source');
            expect(text).toContain('Other MCP source');
        });
        expect(appCheckDemands.at(-1)).toEqual(['alpha', 'beta']);
        unrelatedFailures = false;
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(updateNames()).toEqual(['beta', 'theme']));
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.section.copies')).not.toBeNull());
        const expectBadge = () => expect(badgeCount()).toBe(3);
        await vi.waitFor(expectBadge);
        await pick(0);
        expect(screen.tree.findByType(SelectionListFilterChip).props.filter.valueLabel).toBe('alpha');
        await vi.waitFor(() => expect(updateNames()).toEqual([]));
        expect.soft(screen.findByTestId('store.updates.section.copies') === null).toBe(true);
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(expectBadge);
        await pick(1);
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(updateNames()).toEqual(['beta']));
        expectBadge();
        await pick(null);
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(updateNames()).toEqual(['beta', 'theme']));

        const copyRow = `store.updates.copy.${copy.id}`;
        const checkAgain = async () => {
            await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('store.updates.checkNow');
            await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
        };
        // Its source no longer has it: the copy stays on the page and in the count, without a newer version, and opens.
        const retired = createDeferred<Response>();
        heldCopyResponse = retired.promise;
        try {
            const previousReads = copySourceReads;
            await screen.pressByTestIdAsync('store.updates.checkNow');
            await vi.waitFor(() => expect(copySourceReads).toBe(previousReads + 1));
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
            const url = getServerProfileById(scope.serverId)!.serverUrl;
            const previous = await TokenStorage.getCredentialsForServerUrl(url, { serverId: scope.serverId });
            if (!previous) throw new Error('Expected the mounted Account credential');
            await act(async () => {
                await account.home.switchAccount(home.serverId, scope.accountId,
                    { ...previous, token: previous.token.replace(/[^.]+$/, 'renewed-signature') });
            });
            heldCopyResponse = null;
            await checkAgain();
            await vi.waitFor(() => expect(copySourceReads).toBeGreaterThan(previousReads + 1));
            expect(screen.findByTestId(copyRow)).not.toBeNull();
            await act(async () => retired.resolve(Response.json({ v: 1, kind: 'happier-catalog', items: [] })));
            expect(screen.getTextContent()).toContain('1 → 2');
        } finally {
            heldCopyResponse = null;
            retired.resolve(new Response(null, { status: 503 }));
        }
        copySource = 'removed';
        await checkAgain();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('capabilities.status.removed')));
        expect(screen.findByTestId(copyRow)).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('1 → 2');
        await vi.waitFor(expectBadge);
        expect(screen.findByTestId('store.updates.checkFailed')).toBeNull();
        await screen.pressByTestIdAsync(`${copyRow}.review`);
        expect(router.push).toHaveBeenLastCalledWith(`/settings/prompts/docs/${copy.id}?serverId=${encodeURIComponent(scope.serverId)}`);
        // An outage is not a removal.
        copySource = 'unreachable';
        await checkAgain();
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.checkFailed')).not.toBeNull());
        expect(screen.findByTestId(copyRow)).toBeNull();
        copySource = 'offered';
        await checkAgain();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('1 → 2'));
        await screen.unmount();
    } finally {
        completeCensus.resolve();
        await pick(null);
        disposeFetch();
        clearPluginAccountAvailabilityProjection();
    }
});

it('keeps Check now available and pages through Apps with no update rows', async () => {
    const scope = await account.restore({ currentAccount: true, serverIdentityId: 'srv_store_updates', machines: [
        createMachineFixture({ id: 'app-machine', activeAt: Date.now(), metadata: {
            ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: [] },
        } }),
    ] });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    const context = await captureLazyActionAccountContext(scope.serverId);
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: context.accountLifetime.scope.serverId,
        controllerMachineId: 'app-machine', buildMachineId: 'app-machine',
        owner: { kind: 'account', accountId: scope.accountId } });
    try {
        replacePluginAccountAvailabilityProjection({ scope: context.accountLifetime.scope, snapshot: { availabilityCursor: 1,
            intentReads: [], materializations: [], snapshots: [], inventoryComplete: true } });
        await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'App' },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content) });
        const pages: (string | null)[] = [];
        account.home.answer(scope.serverId, '/v1/deployments/environments', { select: (_input, request) => {
            const cursor = new URL(request.url).searchParams.get('cursor');
            pages.push(cursor);
            return { body: { ok: true, items: cursor ? [] : [environment], runtimeTargetLinks: [],
                nextCursor: cursor ? null : 'next-apps', coverage: 'complete' } };
        } });
        account.home.answer(scope.serverId, '/v1/actions/browser.extensions.list', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            return { body: { v: 1, actionId: 'browser.extensions.list', requestId: envelope.requestId,
                execution: { ok: true, result: { status: 'ready', entries: [] } } } };
        } });
        const checks: unknown[] = [];
        account.home.answer(scope.serverId, '/v1/actions/registries.updates.check', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            checks.push(envelope.input);
            return { body: { v: 1, actionId: 'registries.updates.check', requestId: envelope.requestId,
                execution: { ok: true, result: { checkedAt: 10, results: [] } } } };
        } });
        const screen = await renderScreen(<ModalProvider><PluginSurfaceFocusEligibilityProvider active>
            <StoreUpdatesScreen />
        </PluginSurfaceFocusEligibilityProvider></ModalProvider>);
        // The real inventory must have admitted the App before we exercise its first check.
        await vi.waitFor(() => {
            const app = screen.findAll(node => Array.isArray(node.props.families))[0]?.props.families
                .find((family: { kind: string }) => family.kind === 'app')?.result;
            expect({ rows: app?.rows.length, next: app?.navigation.hasNextPage }).toEqual({ rows: 1, next: true });
        });
        expect(screen.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('store.updates.checkNow');
        await vi.waitFor(() => expect(checks).toContainEqual({}));
        expect(screen.findHostByTestId('store.updates.coverage.incomplete.retry')).toBeNull();
        await screen.pressByTestIdAsync('store.updates.section.app.next');
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.section.app.previous')).not.toBeNull());
        expect(pages).toContain('next-apps');
        expect(screen.findByTestId('store.updates.section.app.next')).toBeNull();
        await screen.pressByTestIdAsync('store.updates.section.app.previous');
        await vi.waitFor(() => expect(screen.findByTestId('store.updates.section.app.next')).not.toBeNull());
        expect(screen.findByTestId('store.updates.section.app.previous')).toBeNull();
    } finally { clearPluginAccountAvailabilityProjection(); context.dispose(); }
});

it('while inventory is still loading, says only that, never "nothing waiting" or a Retry', async () => {
    const { screen } = await renderExtensionUpdate(true);
    expect(screen.findHostByTestId('store.updates.coverage.partial')).not.toBeNull();
    expect(screen.findHostByTestId('store.updates.coverage.partial.retry')).toBeNull();
    expect(screen.findHostByTestId('store.updates.notChecked')).toBeNull();
    expect(screen.findHostByTestId('store.updates.noSources')).toBeNull();
    expect(screen.findHostByTestId('store.updates.upToDate')).toBeNull();
});

it('renders an actionable review for an available extension update without inventing a destination', async () => {
    const { screen, rowId } = await renderExtensionUpdate();
    expect(screen.findHostByTestId(`${rowId}.review`)).not.toBeNull();
});

it('retains an extension update refusal cause and request reference behind Technical details', async () => {
    const { screen, rowId, scope } = await renderExtensionUpdate();
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert');
    let requestId = '';
    account.home.answer(scope.serverId, '/v1/actions/browser.extensions.update', { select: body => {
        const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
        if (!request.requestId) throw new Error('Expected the update request ID');
        requestId = request.requestId;
        return { body: { v: 1, actionId: 'browser.extensions.update', requestId, execution: {
            ok: false, errorCode: 'action_failed', error: 'action_failed', effectAttempted: false,
            failureCause: { phase: 'browser.extensions.update', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null },
            details: { privatePath: '/private/extensions' },
        } } };
    } });
    try {
        await screen.pressByTestIdAsync(`${rowId}.review`);
        await vi.waitFor(() => expect(alert).toHaveBeenCalledWith(t('common.error'), t('errors.daemonUnavailableBody'), expect.any(Array)));
        expect(alert.mock.calls.at(-1)?.[1]).not.toContain(requestId);
        await act(async () => { alert.mock.calls.at(-1)![2]!.find(button => button.text === t('approvals.technicalDetails'))!.onPress!(); });
        expect(readActionFailureDetails(alert.mock.calls.at(-1)?.[1])).toMatchObject({
            code: 'action_failed', requestId, causePhase: 'browser.extensions.update', causeCode: 'machine_unavailable', effectAttempted: 'false',
        });
        expect(alert.mock.calls.at(-1)?.[1]).not.toContain('/private/extensions');
    } finally { alert.mockRestore(); await screen.unmount(); }
});

it.each([true, false])('dispatches the selected version through real Action admission and permission review (accept=%s)', async accepted => {
    const { screen, rowId, scope, machineId, extensionId, inventory } = await renderExtensionUpdate();
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const serverUrl = getServerProfileById(scope.serverId)!.serverUrl;
    const review = { version: '2.0', permissions: ['storage', 'tabs'], hostPermissions: ['https://example.com/*'] };
    const requests: unknown[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: 'srv_store_updates',
        accountId: scope.accountId, machineId, actionId: 'browser.extensions.update', tokenEpoch: 0, requesterInvocation: 'none',
        execute: input => {
            const parsed = BROWSER_EXTENSION_ACTION_INPUT_SCHEMAS['browser.extensions.update'].parse(input);
            requests.push(parsed);
            if (!parsed.reviewedPermissions) return BrowserExtensionMutationResultV1Schema.parse({ status: 'needs_review', review, restartRequired: true });
            if (!parsed.restartConfirmed) return BrowserExtensionMutationResultV1Schema.parse({ status: 'needs_restart_confirmation', profileId: 'work' });
            inventory.entries = [];
            return BrowserExtensionMutationResultV1Schema.parse({ status: 'updated', restartRequired: true,
                entry: { profileId: 'work', restartRequired: true, extension: { ...inventoryExtension, ...review } } });
        },
    });
    const inventoryExtension = inventory.entries[0]!.extension;
    for (const path of [bindExternalActionExecutionAuthorizationHttpPathV1('browser.extensions.update'), '/v1/actions/browser.extensions.update']) {
        account.home.answer(scope.serverId, path, { select: async body => {
            const response = await boundary.handle(new URL(path, serverUrl), { method: 'POST', body: JSON.stringify(body) });
            if (!response) throw new Error('Expected the external Action boundary');
            return { body: await response.json() };
        } });
    }
    expect(requests).toEqual([]);
    await screen.pressByTestIdAsync(accepted ? rowId : `${rowId}.review`);
    await vi.waitFor(() => expect(screen.findHostByTestId('store.browserExtension.review.confirm')).not.toBeNull());
    expect(screen.findAll(node => node.props.testID === 'store.browserExtension.review.facts.version' && node.props.detail === review.version).length).toBeGreaterThan(0);
    expect(screen.findAll(node => node.props.testID === 'store.browserExtension.review.facts.permission.storage' && node.props.title !== 'storage').length).toBeGreaterThan(0);
    expect(requests).toEqual([{ machineId, profileId: 'work', extensionId, expectedVersion: '2.0' }]);
    await act(async () => screen.pressByTestId(accepted ? 'store.browserExtension.review.confirm' : 'store.browserExtension.review.cancel'));
    if (accepted) {
        await vi.waitFor(() => expect(requests).toHaveLength(2));
        expect(requests[1]).toMatchObject({ expectedVersion: '2.0', reviewedPermissions: review, restartConfirmed: true });
        await vi.waitFor(() => expect(screen.findHostByTestId(rowId)).toBeNull());
        expect(screen.findHostByTestId('web-modal-confirm')).toBeNull();
    } else {
        expect(requests).toHaveLength(1);
        expect(screen.findHostByTestId(rowId)).not.toBeNull();
    }
});
