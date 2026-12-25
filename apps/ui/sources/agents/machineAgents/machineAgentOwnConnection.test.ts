import { describe, expect, it } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { serializeModelVisibilityRefV1 } from '@happier-dev/protocol/providers/selection/v1';
import { SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { publishDaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { formatMachineAgentStatus } from '@/components/machines/agents/machineAgentCopy';
import { resolveMachineAgentStatus } from '@/components/machines/agents/machineAgentPresentation';
import { readAccountAgentProviderRequirements, readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { projectVoiceSelectedAgentReadiness } from '@/voice/agent/projectVoiceAgentSelection';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { projectMachineAgentAuthentication } from './machineAgentAuthentication';
import { createMachineAgentInventoryStore } from './machineAgentInventoryStore';
import { projectMachineAgentForAuthoredSelection } from './machineAgentModel';

const identity = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude;
const target = { kind: 'agent' as const, identity };
const agentTargetKey = `agent:${identity.pluginId}/${identity.localId}`;
const inputs = publishDaemonMergedProjectionInputs({ projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {},
    agentsById: { claude: { id: 'claude', title: 'Claude', identity,
        providerRequirements: readAccountAgentProviderRequirements(agentTargetKey, { kind: 'account' }),
        capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } }) });

/** The person's own Z.AI connection, saved through the Account owner. */
async function savedZai(enable: boolean): Promise<ProviderConnectionsCatalogV1> {
    let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
    const execute = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 1,
        readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
        writeCatalog: async input => { catalog = input.catalog; return { status: 'updated' }; },
        readDefinitions: async () => readAccountProviderDeclarations({ kind: 'account' }) });
    expect(await execute(parseProviderActionRequestV1('providers.connections.create_contribution', {
        action: 'createContribution', connectionId: 'pc_zai', contributionKey: 'happier.provider.zai/zai', displayName: 'Z.AI',
        savedSecretId: formatSharedSavedSecretRefV1('zai-key'), enable,
    }), {})).toMatchObject({ ok: true });
    return catalog;
}

function claudeHere(providerCatalog: ProviderConnectionsCatalogV1 | null, facts: { status?: 'signedIn' | 'signedOut'; installed?: boolean; isShared?: boolean } = {}) {
    const store = createMachineAgentInventoryStore();
    store.publish('machine', { status: 'ready', lastCheckedAt: 1, items: [{ agentId: 'claude', title: 'Claude',
        installed: facts.installed ?? true, version: '2.1', latestVersion: null, update: { supported: false, command: null },
        signIn: { status: facts.status ?? 'signedOut', loginSupport: 'login_terminal' }, platform: { supported: true },
        install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] }],
    ...projectMachineAgentAuthentication({ projection: { phase: 'ready', inputs }, machine: { machineId: 'machine', isShared: facts.isShared ?? false },
        providerCatalog, scope: { serverId: 'home', accountId: 'ada' }, profile: profileDefaults, purposeBindings: null,
        features: { status: 'loading' }, accountGroupsEnabled: false }) });
    return store.read('machine');
}

const model = (source: 'native' | 'account_provider_connection') => ({ modelSelection: SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1,
    ref: { source, agentTargetKey, modelId: 'glm-5', ...(source === 'native' ? {} : { providerConnectionId: 'pc_zai' }) } }) });

describe('an Agent the person uses through their own connection', () => {
    it('can start while its own sign-in is missing, and says through what', async () => {
        const claude = claudeHere(await savedZai(true)).agents[0]!;
        expect(claude).toMatchObject({ state: 'ready', signIn: { status: 'signedOut' }, ownConnection: { label: 'Z.AI', startsAgent: true } });
        expect(claude.signInTrouble).toBeUndefined();
        expect(formatMachineAgentStatus(resolveMachineAgentStatus(claude))).toContain('Z.AI');
        // A preset names the sign-in only for a model that needs it.
        expect(projectMachineAgentForAuthoredSelection(claude, {})?.state).toBe('ready');
        expect(projectMachineAgentForAuthoredSelection(claude, { connectedServices: { v: 2, bindingsByServiceId: {} } })?.state).toBe('ready');
        expect(projectMachineAgentForAuthoredSelection(claude, model('account_provider_connection'))?.state).not.toBe('needsSignIn');
        expect(projectMachineAgentForAuthoredSelection(claude, model('native'))?.state).toBe('needsSignIn');
    });

    it('is ready but names nothing when no model of the connection can be chosen in Settings', async () => {
        const catalog = await savedZai(true);
        const declared = readAccountProviderDeclarations({ kind: 'account' }).find(row => row.contributionKey === 'happier.provider.zai/zai')!.definition.catalog;
        if (declared.source !== 'static') throw new Error('Expected Z.AI to declare its models');
        const models = declared.staticModels;
        const claude = claudeHere({ ...catalog, modelVisibilityByRef: Object.fromEntries(models.map(model => [
            serializeModelVisibilityRefV1({ scope: 'allAgents', providerConnectionId: catalog.connections[0]!.id, modelId: model.id }), 'hidden' as const])) }).agents[0]!;
        expect(claude).toMatchObject({ state: 'ready', ownConnection: { label: null, startsAgent: true } });
        expect(formatMachineAgentStatus(resolveMachineAgentStatus(claude))).not.toContain('Z.AI');
    });

    it('still needs its sign-in where a start uses its own default model', async () => {
        const inventory = claudeHere(await savedZai(true));
        expect(projectVoiceSelectedAgentReadiness(target, inventory, { serverId: 'home', machineId: 'machine' }))
            .toMatchObject({ runtime: 'missing', selectedAgent: { needsSignIn: true } });
        expect(resolvePreferredBackendTarget({ machineAgents: inventory.agents, lastUsedAgent: null, availableBackendTargets: [target] })).toBeNull();
    });

    it('needs its sign-in without a connection it can use here, and never when it is not installed', async () => {
        const catalog = await savedZai(true);
        expect(claudeHere(null).agents[0]?.state).toBe('needsSignIn');
        expect(claudeHere(await savedZai(false)).agents[0]?.state).toBe('needsSignIn');
        expect(claudeHere(catalog, { isShared: true }).agents[0]?.state).toBe('needsSignIn');
        expect(claudeHere(catalog, { installed: false }).agents[0]?.state).toBe('notInstalled');
        expect(claudeHere(catalog, { status: 'signedIn' }).agents[0]).toMatchObject({ state: 'ready', signIn: { via: { kind: 'native' } } });
        expect(claudeHere(catalog, { status: 'signedIn' }).agents[0]?.ownConnection).toBeUndefined();
    });
});
