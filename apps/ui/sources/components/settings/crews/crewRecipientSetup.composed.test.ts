import { afterEach, expect, it, vi } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { readCrewRecipientChoicesForIdV1 } from '@happier-dev/protocol/account/settings/accountSettings';
import type { BotTemplateSoftwareFactV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import {
    MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowMutationV1Schema, type McpServerCatalogV1,
} from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { projectBotTemplateMcpDefinitionV1 } from '@happier-dev/protocol/mcp/servers/portableMcpDefinitionV1';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { resolveValueRefPlaintextV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';
import { createMcpServerActionExecuteV1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { PluginProjectedMachineRecipeEntryV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { getMachineSetupDesiredV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { SetupNeedsV1Schema } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createCombinedMachineSetupActionDeps } from '../../../../../cli/src/machines/setup/composeMachineSetup';
import { prepareMachineSetupPlanV1, MachineSetupLocalPlanInputV1Schema } from '../../../../../cli/src/machines/setup/prepareMachineSetupPlan';

installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { readCrewSoftwareProgress, saveCrewRecipientChoices } = await import('./crewRecipientChoices');
const { applyCrewSoftwareNeeds, projectCrewNeedReadiness, setCrewMcpNeed } = await import('./crewRecipientSetup');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { mutateMcpServerCatalogInContext, readMcpServerCatalogInContext } = await import('@/sync/api/account/apiMcpServerCatalog');
const { projectMcpServerCatalogSnapshot } = await import('@/sync/store/settings/mcpServerCatalogSnapshot');

async function readCrewRecipientChoices(target: import('./crewRecipientChoices').SavedCrewRecipientTarget) {
    const account = await captureLazyActionAccountContext(target.scope.serverId, undefined, undefined, target.scope);
    try {
        const { raw } = await account.readRawSettingsSnapshot();
        return readCrewRecipientChoicesForIdV1(settingsParse(raw).crewRecipientChoicesV1, target.crewId);
    } finally { account.dispose(); }
}

const needs = SetupNeedsV1Schema.parse({
    connectedAccounts: [],
    software: [{ key: 'linter', name: 'Linter', requirement: 'optional', purpose: '', skipConsequence: '',
        recipe: { pluginId: 'example.tools', recipeId: 'lint', revision: '1' } }],
    mcpServers: [{ key: 'search', name: 'Search', requirement: 'required', purpose: '', skipConsequence: '',
        definition: { name: 'search', transport: 'stdio', stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] },
            env: {}, inputs: [] } }],
});

afterEach(standardCleanup);

it('reopens the copier’s choices without putting the other Account or another Machine in scope', async () => {
    const served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://crew-setup.example.test',
        accountId: 'recipient', currentAccount: true }], route: () => undefined });
    try {
        const scope = { serverId: served.homes.home!.id, accountId: 'recipient' };
        const target = { scope, crewId: 'same-shared-id' };
        await saveCrewRecipientChoices(target, { kind: 'mcpServer', key: 'search', serverId: 'recipient-server' });
        expect(await applyCrewSoftwareNeeds({ target, needs: needs.software,
            machine: { homeId: 'crew-home', machineId: 'recipient-machine' },
            choices: [{ key: 'linter', selection: { action: 'skip' } }],
            execution: { binding: { scope }, isCurrent: () => true,
                execute: async () => { throw new Error('Skipping optional software cannot issue a Machine effect'); } },
        })).toEqual({ effect: null, saved: true });
        const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        try {
            const { raw } = await account.readRawSettingsSnapshot();
            expect(raw.crewRecipientChoicesV1).toEqual({
                [target.crewId]: { mcpServers: [{ key: 'search', serverId: 'recipient-server' }] },
            });
        } finally { account.dispose(); }
        await saveCrewRecipientChoices(target, { kind: 'software', machineId: 'another-machine',
            choices: [{ key: 'linter', action: 'install' }] });
        expect(await readCrewRecipientChoices(target)).toEqual({
            mcpServers: [{ key: 'search', serverId: 'recipient-server' }],
        });
        expect(readCrewSoftwareProgress(target, 'recipient-machine')).toEqual([{ key: 'linter', action: 'skip' }]);
        expect(readCrewSoftwareProgress(target, 'another-machine')).toEqual([{ key: 'linter', action: 'install' }]);
        expect(readCrewSoftwareProgress({ ...target, crewId: 'another-crew' }, 'recipient-machine')).toBeUndefined();
        expect(readCrewSoftwareProgress({ ...target, scope: { ...scope, accountId: 'other' } }, 'recipient-machine')).toBeUndefined();
        expect(await readCrewRecipientChoices({ ...target, crewId: 'another-crew' })).toBeUndefined();
        await served.switchAccount('home', 'other');
        expect(await readCrewRecipientChoices({ ...target, scope: { ...scope, accountId: 'other' } })).toBeUndefined();
        await expect(readCrewRecipientChoices(target)).rejects.toBeDefined();
    } finally { await served.dispose(); }
});

it('uses current catalog inventory and Machine observations when projecting readiness', () => {
    const choices = { mcpServers: [{ key: 'search', serverId: 'recipient-server' }] };
    const installed: BotTemplateSoftwareFactV1[] = [{ key: 'linter', status: 'found', versions: [] }];
    expect(projectCrewNeedReadiness({ needs, choices, accountStatus: 'unknown', softwareFacts: installed,
        mcpServerIds: ['recipient-server'] })).toEqual({
        connectedAccounts: {}, software: { linter: 'ready' }, mcpServers: { search: 'ready' },
    });
    expect(projectCrewNeedReadiness({ needs, choices, accountStatus: 'unknown', softwareFacts: [],
        mcpServerIds: [] })).toMatchObject({ software: { linter: 'unknown' }, mcpServers: { search: 'missing' } });
    expect(projectCrewNeedReadiness({ needs, choices, accountStatus: 'unknown', softwareFacts: [],
        mcpServerIds: null })).toMatchObject({ mcpServers: { search: 'unknown' } });
});

it('adds a reviewed MCP server, then reuses that installed entry under the copier’s own scope', async () => {
    const regionRef = formatSharedSavedSecretRefV1('region');
    const catalogs = new Map<string, { revision: number; catalog: McpServerCatalogV1 }>();
    for (const accountId of ['recipient', 'other']) {
        catalogs.set(accountId, { revision: 1, catalog: { v: 1, servers: [], bindings: [] } });
    }
    const served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://crew-mcp-setup.example.test',
        accountId: 'recipient', currentAccount: true }],
        route(request) {
            if (request.path === '/v1/account/saved-secrets/resources' && request.accountId === 'recipient') {
                return Response.json({ resources: [{ ref: regionRef, source: 'shared_resource', relationship: 'owner',
                    name: 'Region', kind: 'apiKey', encryptionMode: 'plain', ownerAccountId: 'recipient', revision: 1,
                    materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
                }] });
            }
            if (request.path !== MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return;
            const row = catalogs.get(request.accountId ?? '');
            if (!row) return Response.json({ error: 'unauthorized' }, { status: 401 });
            if (request.method !== 'POST') return Response.json({ status: 'present', revision: row.revision,
                content: { t: 'plain', v: row.catalog } });
            const mutation = McpServerCatalogRowMutationV1Schema.parse(request.body);
            if (mutation.expectedRevision !== row.revision) {
                return Response.json({ status: 'conflict', revision: row.revision }, { status: 409 });
            }
            if (mutation.content?.t !== 'plain') throw new Error('Expected the signed plain Account catalog');
            row.catalog = mutation.content.v;
            row.revision++;
            return Response.json({ status: 'updated', revision: row.revision, cursor: row.revision });
        },
    });
    const target = { scope: { serverId: served.homes.home!.id, accountId: 'recipient' }, crewId: 'copied-crew' };
    const owner = await captureLazyActionAccountContext(target.scope.serverId, undefined, undefined, target.scope);
    try {
        const readCatalog = async () => projectMcpServerCatalogSnapshot(await readMcpServerCatalogInContext(owner));
        const execute = createMcpServerActionExecuteV1({
            readCatalog: () => readMcpServerCatalogInContext(owner),
            mutate: (change, expectedRevision) => mutateMcpServerCatalogInContext(owner, { change, expectedRevision }),
            machine: async () => { throw new Error('Installing an MCP catalog entry must not call a Machine'); },
        });
        const execution = {
            binding: owner.accountLifetime,
            isCurrent: owner.accountLifetime.isCurrent,
            execute(actionId: ActionId, input: unknown) {
                if (actionId !== 'mcp.servers.create') throw new Error('Unexpected non-MCP operation');
                return execute({ actionId, input, context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
            },
        };
        const need = { ...needs.mcpServers[0]!, definition: projectBotTemplateMcpDefinitionV1(McpServerCatalogEntryV1Schema.parse({
            id: 'source', name: 'search', transport: 'http', env: {}, createdAt: 0, updatedAt: 0,
            remote: { url: 'https://mcp.example.test/mcp?team%2Bregion=original', headers: {} },
        })) };
        const inputs = { 'url:query:0': { t: 'savedSecret' as const, secretId: regionRef } };
        const input = { target, needs: [need], needKey: need.key, execution, catalog: await readCatalog() };
        await expect(setCrewMcpNeed({ ...input, target: { ...target, scope: { ...target.scope, accountId: 'other' } },
            selection: { kind: 'import', definition: need.definition, inputs } })).rejects.toMatchObject({
            errorCode: 'action_account_scope_changed',
        });
        await expect(setCrewMcpNeed({ ...input, selection: { kind: 'import', definition: { ...need.definition, name: 'changed' },
            inputs } })).rejects.toMatchObject({ errorCode: 'plan_changed' });
        const result = await setCrewMcpNeed({ ...input, selection: { kind: 'import', definition: need.definition, inputs } });
        const { serverId } = result.effect;
        expect(result).toEqual({ saved: true, effect: { serverId } });
        const catalog = await readCatalog();
        expect(catalog.value).toMatchObject({ servers: [{ id: serverId, transport: 'http' }], bindings: [] });
        const template = catalog.value?.servers[0]?.remote?.urlTemplate;
        if (!template) throw new Error('Expected a recipient address template');
        const address = resolveValueRefPlaintextV1(template, id => id === regionRef ? 'west' : null);
        expect(new URL(address!).searchParams.get('team+region')).toBe('west');
        const reopened = await readCrewRecipientChoices(target);
        expect(reopened).toEqual({ mcpServers: [{ key: need.key, serverId }] });
        const laterCopy = { ...target, crewId: 'copied-crew-again' };
        expect(await setCrewMcpNeed({ ...input, target: laterCopy, catalog, selection: { kind: 'existing', serverId } }))
            .toEqual({ saved: true, effect: { serverId } });
        expect((await readCatalog()).revision).toBe(catalog.revision);
        expect(await readCrewRecipientChoices(laterCopy)).toEqual(reopened);
        await served.switchAccount('home', 'other');
        expect(await readCrewRecipientChoices({ ...target, scope: { ...target.scope, accountId: 'other' } })).toBeUndefined();
        expect(catalogs.get('other')?.catalog.servers).toEqual([]);
    } finally {
        owner.dispose();
        await served.dispose();
    }
});

it('uses the ordinary Software review and remembers the choice, without storing reviewed inputs or declaring the Machine ready', async () => {
    const served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://crew-software-setup.example.test',
        accountId: 'recipient', currentAccount: true }], route: () => undefined });
    try {
        const scope = { serverId: served.homes.home!.id, accountId: 'recipient' };
        const target = { scope, crewId: 'copied-crew' };
        const machine = { homeId: 'crew-home', machineId: 'recipient-machine' };
        const need = needs.software[0]!;
        const ref = need.recipe;
        const recipe = PluginProjectedMachineRecipeEntryV1Schema.parse({
            id: `${ref.pluginId}/${ref.recipeId}`, pluginId: ref.pluginId, pluginVersion: '1.0.0',
            definition: { id: ref.recipeId, revision: ref.revision, software: true, title: 'Linter',
                inputSchema: { type: 'object', properties: { config: { type: 'string' } },
                    required: ['config'], additionalProperties: false },
                steps: [{ id: 'configure', kind: 'command', executable: 'fixture-install', args: [],
                    check: { executable: 'fixture-check', args: [], unsatisfiedExitCodes: [1] } }],
            },
        });
        const oldScript = { body: 'echo retained' };
        const current = await getMachineSetupDesiredV1({
            read: async () => ({ status: 'ready', metadataVersion: 1, metadata: { setup: {
                version: 1, revision: 1, sources: [{ kind: 'direct', setup: { scripts: [oldScript] } }],
                sourceFacts: {}, exclusions: [],
            } } }),
            compareAndSwap: async () => { throw new Error('Review must not mutate native desired Software'); },
        });
        const deps = createActionExecutorBoundaryFixture({
            presentUserActionConfirmation: async () => true,
            machineSetupPlan: async ({ input }) => {
                if ('targets' in input) throw new Error('Native planning only receives one exact Machine');
                return prepareMachineSetupPlanV1({ input: MachineSetupLocalPlanInputV1Schema.parse(input),
                    current, readRecipes: async () => [recipe], runNative: async command => {
                        if (command.executable !== 'fixture-check') throw new Error('Review attempted a native effect');
                        return { code: 1, stdout: '', stderr: '' };
                    } });
            },
        });
        const combined = createCombinedMachineSetupActionDeps({
            readDeps: () => deps, targetPlan: deps.machineSetupPlan!,
            readHostFacts: async () => ({ machines: [{ machineId: machine.machineId, online: true }] }),
            orchestrationDirectory: '.',
            startCombined: async () => { throw new Error('The review must not start a Run'); },
            waitForRun: async () => { throw new Error('The review must not wait for a Run'); },
            readInvocations: async () => { throw new Error('The review must not read Run invocations'); },
        });
        let dispatched: unknown;
        const executor = createActionExecutor({ ...deps, machineSetupPlan: combined.machineSetupPlan,
            // The native Machine dispatch is the substituted effect boundary.
            machineSetupApply: async ({ input }) => {
                dispatched = input;
                return { operationId: 'machine-setup-operation' };
            },
        });
        const config = 'recipient-reviewed-config';
        const result = await applyCrewSoftwareNeeds({
            target, machine, needs: needs.software, choices: [{ key: need.key, selection: { action: 'install', inputs: { config } } }],
            execution: { binding: { scope }, isCurrent: () => true,
                execute: (actionId, input) => executor.execute(actionId, input, { surface: 'ui', authority: 'present_user' }) },
        });
        expect(result).toEqual({ saved: true, effect: { operationId: 'machine-setup-operation' } });
        expect(dispatched).toMatchObject({ targets: [{ ...machine, sources: [{ kind: 'direct',
            setup: { scripts: [oldScript], items: [{ selection: { ref, inputs: { config } } }] },
        }] }] });
        const choices = await readCrewRecipientChoices(target);
        expect(choices).toBeUndefined();
        expect(readCrewSoftwareProgress(target, machine.machineId)).toEqual([{ key: need.key, action: 'install' }]);
        expect(projectCrewNeedReadiness({ needs, choices, accountStatus: 'unknown', softwareFacts: [], mcpServerIds: null })
            .software[need.key]).toBe('unknown');
    } finally { await served.dispose(); }
});
