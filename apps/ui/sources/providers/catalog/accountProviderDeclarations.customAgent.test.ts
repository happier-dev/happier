import { describe, expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { AcpCatalogRecordV1Schema, type AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { readAccountModelProjectionAgent } from './accountProviderDeclarations';

const definitions = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
    id: 'member-own-agent', name: 'member-own-agent', title: 'Member Agent', createdAt: 1, updatedAt: 1,
    launch: { kind: 'command', command: 'member-agent', args: [] },
}] });
const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
    native: { id: 'native', identity: { pluginId: 'acme.agent', localId: 'native' }, title: 'Native Agent' },
} });
const readConfiguredCatalog = async (): Promise<AcpCatalogSnapshotV1> => ({
    status: 'ready', revision: 'absent', source: 'fresh', sourceSettingsVersion: 1,
    record: definitions,
});

// Real Account Action owner and the App's own declaration reader; only the stored Account row is substituted.
const execute = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10,
    readCatalog: async () => ({ status: 'ready', revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 }),
    writeCatalog: async () => { throw new Error('A read must not write'); },
    readDefinitions: async () => [],
    readAgentProviderRequirements: key => readAccountModelProjectionAgent(key, { kind: 'account', projection: key.startsWith('agent:acme.agent/') ? projection : null }, readConfiguredCatalog),
});
const list = (agentTargetKey: string) => execute(parseProviderActionRequestV1('providers.models.projection', { agentTargetKey }),
    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });

describe('New Session models on a shared computer', () => {
    it('control: a built-in Agent without saved Providers has an empty list', async () => {
        await expect(list('agent:happier.agent.codex/codex')).resolves.toMatchObject({ ok: true, result: { status: 'success', groups: [] } });
    });
    it('has an empty Provider list for a configured Agent in the requester catalog', async () => {
        const key = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'member-own-agent', configuredBackendId: 'member-own-agent' });
        await expect(list(key)).resolves.toMatchObject({ ok: true, result: { status: 'success', groups: [] } });
    });
    it('has an empty Provider list for an installed Agent without a Provider declaration', async () => {
        await expect(list('agent:acme.agent/native')).resolves.toMatchObject({ ok: true, result: { status: 'success', groups: [] } });
    });
    it('keeps the typed unsupported result for a definition absent from the requester catalog', async () => {
        const key = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'missing-agent', configuredBackendId: 'missing-agent' });
        await expect(list(key)).resolves.toMatchObject({ result: { status: 'error', error: { code: 'provider_agent_runtime_unsupported' } } });
    });
});
