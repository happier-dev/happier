import { afterEach, expect, it, onTestFinished } from 'vitest';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { act, createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { PluginMachineMaterializationV1Schema } from '@happier-dev/protocol/plugins/availability';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSeededSkillsAccountHome } from '@/dev/testkit/harness/skillsSurfaceHarness';
import { REGISTRY_ACTION_INPUT_SCHEMAS_V1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { createPluginAccountAvailabilityReader } = await import('@/sync/domains/plugins/availability/reader');
const { createUiPromptLibraryArtifactStore } = await import('@/sync/ops/promptLibrary/promptLibraryArtifactStore');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { useStorePluginUpdates } = await import('@/components/store/updates/useStorePluginUpdates');
const { buildStoreUpdates } = await import('@/components/store/updates/storeUpdatesModel');
const { createUiRegistryHostV1 } = await import('./registryHostDeps');
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { useRegistryUpdateCheck } = await import('./useRegistryUpdateCheck');
afterEach(async () => { await standardCleanup(); await account.reset(); rpc.reset(); });

it.each(['none', 'first', 'last', 'all'] as const)('settles Check now with failed computers: %s', async failed => {
    const installedMachine = 'pl50-installed';
    const otherMachine = 'first-empty-carrier';
    const pluginId = 'pl50.fixture';
    const installedVersion = '1.0.0';
    const sourceVersion = '1.1.0';
    const source = { id: 'checked-skills', title: 'Checked Skills', format: 'happier-catalog' as const,
        kinds: ['skill' as const], url: 'https://checked-skills.example.test/catalog.json', enabled: true, addedAt: 1 };
    const first = failed === 'last' ? installedMachine : otherMachine;
    const second = first === installedMachine ? otherMachine : installedMachine;
    const machines = [
        createMachineFixture({ id: first, createdAt: 2, activeAt: Date.now() }),
        createMachineFixture({ id: second, createdAt: 1, activeAt: Date.now() }),
    ];
    const skillId = failed === 'all' ? 'account-skill' : 'retained-skill';
    const home = await createSeededSkillsAccountHome(account, {
        machines,
        records: [{ key: 'registry-sources', value: { v: 2, sources: [source], disabledSourceIds: [] } }],
        skills: failed === 'all' ? [{ id: skillId, unmodified: true, header: {
            skillLock: { updatePolicy: 'manual', upstream: { state: 'current', latest: { kind: 'version', version: '1' } },
                provenance: { kind: 'registry', registry: { sourceId: source.id, format: source.format, sourceUrl: source.url,
                    importedAt: 1, itemId: skillId, ref: { kind: 'version', version: '1' } } } },
        } }] : [],
        handleRequest: async path => {
            if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } });
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
            }
            return null;
        },
        handleExternalRequest: async url => url === source.url
            ? Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary: {
                sourceId: source.id, kind: 'skill', itemId: skillId, title: 'Account Skill', version: '1',
            } }] })
            : null,
    });
    const { scope } = home;
    const reader = createPluginAccountAvailabilityReader({ scope, snapshot: { availabilityCursor: 1, intentReads: [],
        snapshots: [], inventoryComplete: true, materializations: [PluginMachineMaterializationV1Schema.parse({
            serverIdentityId: 'srv_skills_account', machineId: installedMachine, materializationId: 'pl50-native',
            pluginId, version: installedVersion, sourceClass: 'registryPackage', portableRelease: false,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
        })] } });
    const admission = reader.readInstalledPlugins();
    if (admission.kind !== 'available') throw new Error('Expected installed plugin inventory');
    const rows = admission.plugins.map(native => ({ kind: 'plugin' as const, scope, native,
        installations: native.installations, key: serverAccountScopedResourceKey(scope, 'plugin', native.pluginId) }));
    const calls: { machineId: string; kind?: string }[] = [];
    // The daemon is a network boundary. Its finite reply uses the actual native plugin key
    // and version ref; the empty carrier has no plugin installed in its own registry.
    await answerExternalActionAccountForHome(account.home, scope.serverId, {
        machineId: otherMachine, additionalMachines: [{ machineId: installedMachine }],
        actionId: 'registries.updates.check', tokenEpoch: 0, requesterInvocation: 'none',
        failure: result => result === 'machine_unavailable' || result === 'permission_denied'
            ? { errorCode: result, error: 'External Action placement refused' } : null,
        execute: (input, context) => {
            const filter = REGISTRY_ACTION_INPUT_SCHEMAS_V1['registries.updates.check'].parse(input);
            if ('copies' in filter) throw new Error('Expected installed update demand');
            const machineId = context.target.machineId;
            calls.push({ machineId, ...(filter.kind ? { kind: filter.kind } : {}) });
            if (failed === 'all' && machineId === installedMachine) return 'permission_denied';
            if (failed !== 'none' && machineId === otherMachine) return 'machine_unavailable';
            return REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse({ checkedAt: 10,
                results: [
                    ...(context.target.machineId === installedMachine && (!filter.kind || filter.kind === 'plugin') ? [{ kind: 'plugin', key: pluginId, upstream: { state: 'update_available', latest: { kind: 'version', version: sourceVersion } } }] : []),
                    ...(!filter.kind || filter.kind === 'mcpServer' ? [{ kind: 'mcpServer', key: 'retained-mcp', upstream: { state: 'current' } }] : []),
                    ...(!filter.kind || filter.kind === 'agent' ? [{ kind: 'agent', key: 'retained-agent', upstream: { state: 'current' } }] : []),
                    ...(!filter.kind || filter.kind === 'skill' ? [{ kind: 'skill', key: 'retained-skill', upstream: { state: 'current' } }] : []),
                ] });
        },
    });
    const hook = await renderHook(() => {
        const execution = useMountedActionExecution(scope);
        return { ...useRegistryUpdateCheck({ scopeKey: scope.serverId, execute: execution.execute,
            isCurrent: execution.isCurrent, retry: () => {} }), ready: execution.ready };
    });
    onTestFinished(() => hook.unmount());
    await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
    await act(async () => { await hook.getCurrent().checkNow(); });
    const { check } = hook.getCurrent();
    expect(check.results).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'skill', key: skillId, upstream: expect.objectContaining({ state: 'current' }) }),
    ]));
    const nativeKinds = ['browserExtension', 'plugin'];
    const unavailable = nativeKinds.map(kind => ({ machineId: otherMachine, kind, errorCode: 'machine_unavailable' }));
    expect(check).toMatchObject({ checking: false, failed: failed !== 'none',
        checkedAt: failed === 'none' ? 10 : null, code: failed === 'none' ? null : 'machine_unavailable' });
    expect(check.machineFailures).toEqual(failed === 'none' ? undefined : failed === 'all'
        ? [...unavailable, ...nativeKinds.map(kind => ({ machineId: installedMachine, kind, errorCode: 'permission_denied' }))]
        : unavailable);
    const expectedCalls = failed === 'none' || failed === 'last'
        ? [{ machineId: first }, ...nativeKinds.map(kind => ({ machineId: second, kind }))]
        : [{ machineId: first }, { machineId: second }];
    expect(calls).toHaveLength(expectedCalls.length);
    expect(calls).toEqual(expect.arrayContaining(expectedCalls));
    if (failed !== 'all') {
        expect(check.results).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'mcpServer', key: 'retained-mcp' }),
            expect.objectContaining({ kind: 'agent', key: 'retained-agent' }),
            expect.objectContaining({ kind: 'plugin', key: pluginId, machineId: installedMachine,
                upstream: { state: 'update_available', latest: { kind: 'version', version: sourceVersion } } }),
        ]));
        const updates = await renderHook(() => useStorePluginUpdates({ rows, check }));
        const view = buildStoreUpdates(rows, check.results, check, updates.getCurrent().entries);
        expect(view.sections).toMatchObject([{ kind: 'plugin', entries: [{ state: 'available', from: installedVersion, to: sourceVersion }] }]);
    }
});

it('preserves an admitted registry failure diagnostic through the UI host and Action boundary', async () => {
    const machineId = 'registry-refused-machine';
    const scope = await account.restore({ currentAccount: true, serverIdentityId: 'srv_registry_refusal', machines: [
        createMachineFixture({ id: machineId, activeAt: Date.now() }),
    ] });
    await account.publishMachines(scope.serverId, [createMachineFixture({ id: machineId, activeAt: Date.now() })]);
    // The Account's own rows are readable and hold nothing to check.
    const catalog = createPromptLibraryCatalogBoundary();
    for (const path of ['/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/registry-sources']) {
        account.home.answer(scope.serverId, `GET ${path}`, { select: async () => ({ body: await (await catalog.handle(path))!.json() }) });
    }
    const details = { requiredFact: 'registry_access', remedy: 'request_access' };
    await answerExternalActionAccountForHome(account.home, scope.serverId, {
        machineId, actionId: 'registries.updates.check', tokenEpoch: 0, requesterInvocation: 'none',
        execute: () => ({}), failure: () => ({ errorCode: 'permission_denied', error: 'Registry access refused', details }),
    });
    const captured = await captureLazyActionAccountContext(scope.serverId);
    try {
        const port = createUiPromptLibraryArtifactStore(captured.workflowArtifacts, captured).organization!;
        const host = await createUiRegistryHostV1(captured, port, {}, { explicitRefresh: true });
        let thrown: unknown;
        try { await host.execute('registries.updates.check', {}); }
        catch (error) { thrown = error; }
        expect(normalizeActionExecutorThrownError(thrown)).toMatchObject({ errorCode: 'permission_denied', details });
    } finally { captured.dispose(); }
});
