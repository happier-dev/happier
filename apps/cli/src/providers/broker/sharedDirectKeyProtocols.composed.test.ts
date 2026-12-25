import { plainShareAdmission } from './teamCredentialShareAdmission.testkit';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, ProviderContributionV1Schema,
  ProviderSettingsV1Schema, formatSharedSavedSecretRefV1, sealSavedSecretResourceStoredContentV1, splitProviderSettingsV1,
  type ProviderContributionV1,
} from '@happier-dev/protocol';
import { TeamCredentialDirectMaterialPayloadV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolveProviderConnectionForMachine, type ProviderContributionRegistryView } from '@/providers/registry';
import { createProviderProbeHttpClient } from '@/providers/probe/client';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { readSessionTeamCredentialApplications } from '@/session/services/sessionTeamCredentialProviderCatalog';
import { projectTeamCredentialProviderModels } from '../../../../server/sources/app/teams/credentials/providerModelProjection';
import { OPENAI_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/openai-models/src/provider/contribution';
import { OPENROUTER_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/openrouter/src/provider/contribution';
import { catalogParsers as OPENROUTER_CATALOG_PARSERS } from '../../../../../packages/plugins/openrouter/src/accountProviderParsers';
import { CLIPROXYAPI_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/cliproxyapi/src/provider/contribution';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '../../../../../packages/plugins/codex/src/manifest';
import { CODEX_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/codex/src/agent/providerBinding/adapter';
import { PLUGIN_MANIFEST as CLAUDE_MANIFEST } from '../../../../../packages/plugins/claude/src/manifest';
import { CLAUDE_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/claude/src/agent/providerBinding/adapter';
import { PLUGIN_MANIFEST as GROK_MANIFEST } from '../../../../../packages/plugins/grok/src/manifest';
import { GROK_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/grok/src/agent/providerBinding';
import { GROK_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../packages/plugins/grok/src/agent/connectedAccount';
import { resolveProviderConnectionDirectSourceSnapshot } from './providerConnectionSource';
import { createProviderConnectionTeamCredentialSourceSnapshot } from './teamCredentialSourceSnapshot';
import { openSessionTeamCredentialProviderBinding } from './sessionTeamCredentialProviderBinding';

const machineId = 'custodian-machine';
const connectionId = ProviderConnectionIdSchema.parse('pc_team_key');
const agents = {
  codex: { manifest: CODEX_MANIFEST, adapter: CODEX_PROVIDER_BINDING_ADAPTER_V1, targetKey: 'agent:happier.agent.codex/codex' },
  claude: { manifest: CLAUDE_MANIFEST, adapter: CLAUDE_PROVIDER_BINDING_ADAPTER_V1, targetKey: 'agent:happier.agent.claude/claude' },
  grok: { manifest: GROK_MANIFEST, adapter: GROK_PROVIDER_BINDING_ADAPTER_V1, targetKey: 'agent:happier.agent.grok/grok' },
} as const;
const providers = { openai: OPENAI_PROVIDER_CONTRIBUTION, openrouter: OPENROUTER_PROVIDER_CONTRIBUTION };

/** A Provider connection with one key that its owner shares with a Team. */
async function shareConnection(providerId: keyof typeof providers, contribution: ProviderContributionV1 = ProviderContributionV1Schema.parse(providers[providerId])) {
  const pluginId = `happier.provider.${providerId}`;
  const directory = await mkdtemp(join(tmpdir(), 'happier-shared-key-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const registry: ProviderContributionRegistryView = {
    providersByContributionKey: new Map(([[pluginId, contribution],
      ['happier.provider.cliproxyapi', CLIPROXYAPI_PROVIDER_CONTRIBUTION]] as const).map(([pluginId, raw]) => {
      const definition = ProviderContributionV1Schema.parse(raw);
      return [`${pluginId}/${definition.id}`, { pluginId, identity: { pluginId, localId: definition.id }, definition,
        provenance: 'first_party' as const, source: { kind: 'bundled' as const } }];
    })),
    providerActivationOccurrenceIdsByPluginId: new Map([[pluginId, 'provider-occurrence']]),
  };
  const dnsEvidenceByEndpointUrl = new Map(contribution.endpointTemplates.flatMap(({ baseUrl }) => baseUrl ? [[baseUrl, ['1.1.1.1']] as const] : []));
  const secretRef = formatSharedSavedSecretRefV1('team-secret');
  const unconfirmed = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: `${pluginId}/${providerId}` },
      role: 'default', displayName: 'Team key', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1 }],
    manualModelsByConnectionId: { [connectionId]: [{ id: 'gpt-5.1', addedAt: 1 }] },
    secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: secretRef }, byMachineId: {} } } });
  const resolution = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: unconfirmed, registry, dnsEvidenceByEndpointUrl });
  if (resolution.status !== 'resolved') throw new Error('Expected a resolved connection');
  const { connectionSecurityFingerprint } = resolution.record;
  const settings = ProviderSettingsV1Schema.parse({ ...unconfirmed,
    accountGrants: [{ v: 1, connectionId, connectionSecurityFingerprint, confirmedAt: 1 }] });
  const source = { v: 1 as const, kind: 'provider_connection' as const, connectionId, connectionSecurityFingerprint, credentialSlotId: 'apiKey' };
  const snapshot: ActiveAccountSettingsSnapshot = { source: 'cache', scopeKey: 'custodian', settings: AccountSettingsSchema.parse({}),
    settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready',
    providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog },
    savedSecretResources: [{ resourceId: 'team-secret', ownerAccountId: 'custodian', displayName: 'Team key', kind: 'apiKey',
      encryptionMode: 'plain', revision: 1, materialStatus: 'ready', storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId: 'team-secret', mode: 'plain', content: { v: 1, name: 'Team key', kind: 'apiKey', value: 'shared-team-key' } }) }] };
  const lease = { source: 'active', durableRevision: 1, release: async () => undefined, registry: { generation: 1,
    contributes: { providersByContributionKey: registry.providersByContributionKey,
      agentDefinitionsById: new Map(Object.entries(agents).map(([id, { manifest }]) => [id,
        { definition: manifest.contributes.agents[0], identity: { pluginId: manifest.id, localId: id } }])) },
    agentRuntimesByAgentId: new Map(Object.entries(agents).map(([id, { manifest, adapter }]) => [id,
      { pluginId: manifest.id, providerBinding: adapter, ...(id === 'grok' ? { connectedAccountLaunch: GROK_CONNECTED_ACCOUNT_LAUNCH } : {}), isCurrent: () => true, retirementSignal: new AbortController().signal }])),
    acquireProviderCatalogParsers: async (identity: { localId: string }) => identity.localId === 'openrouter' ? { parsersByFormat: OPENROUTER_CATALOG_PARSERS } : null,
    readPluginOccurrenceId: (pluginId: string) => registry.providerActivationOccurrenceIdsByPluginId?.get(pluginId) ?? null,
  } as unknown as ResolvedExecutablePluginRuntimeRegistry } satisfies PluginRuntimeRegistryLease;
  const models = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId, registry,
    runtimeStore: createProviderRuntimeStateStore({ happyHomeDir: directory, machineId }),
    client: createProviderProbeHttpClient({ transport: async () => { throw new Error('No vendor contact'); } }),
    getAccountSettingsSnapshot: () => snapshot, featureGate: { isEnabled: () => true }, resolveAddresses: async () => ['1.1.1.1'],
    acquireRuntimeLease: async () => lease, modelSettingsMutation: async () => { throw new Error('No settings change'); } });

  /** What Home lists for a member's Agent: every application its computer names, answered by the owner's computer. */
  const offer = async (agentId: keyof typeof agents, deliveryMode: 'direct' | 'brokered') => {
    const agentTargetKey = agents[agentId].targetKey;
    const rows = [];
    for (const application of readSessionTeamCredentialApplications({ lease, agentId, agentTargetKey })) {
      const response = await models.projectModels({ machineId, agentTargetKey, application, sourceCatalog: true,
        ...(deliveryMode === 'direct' ? { includeDirectMaterialization: true as const } : {}),
        providerConnection: { connectionId, expectedConnectionSecurityFingerprint: connectionSecurityFingerprint } });
      rows.push(...projectTeamCredentialProviderModels({ resourceId: 'resource', teamId: 'team', resourceRevision: 1, agentTargetKey,
        application, allowedModelIds: null, source, deliveryMode, response,
        ...(deliveryMode === 'direct' ? { directMaterialReferences: [{ sourceMemberKey: 'member-key', sourceVersion: 'version-1' }] } : {}),
      }).models);
    }
    return rows;
  };
  /** The sealed copy each member receives. */
  const publish = () => {
    const resolved = resolveProviderConnectionDirectSourceSnapshot({ source, machineId, registry, dnsEvidenceByEndpointUrl,
      accountSettings: snapshot.settings, providerSettings: settings, savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot) });
    if (!resolved.ok) throw new Error(resolved.error.code);
    const shared = createProviderConnectionTeamCredentialSourceSnapshot({ sourceAccountId: 'custodian', expected: resolved.snapshot,
      resolvedCredential: { kind: 'apiKey', value: 'shared-team-key' }, isPersistedSourceCurrent: () => true, isProviderSourceCurrent: () => true });
    if (!shared) throw new Error('Expected shareable material');
    return TeamCredentialDirectMaterialPayloadV1Schema.parse({ v: 1, domain: 'happier.team-credential-direct-material',
      homeServerIdentityId: 'home', teamId: 'team', resourceId: 'resource', resourceRevision: 1, recipientAccountId: 'member',
      sourceMember: shared.currentness.sourceMember, sourceVersion: 'version-1', material: shared.material });
  };
  const start = (agentId: keyof typeof agents, rows: Awaited<ReturnType<typeof offer>>, payload = publish()) => openSessionTeamCredentialProviderBinding({
    sessionId: 'session', machineId: 'member-machine', agentId, agentTargetKey: agents[agentId].targetKey, modelId: 'gpt-5.1',
    binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource', expectedResourceRevision: 1, deliveryMode: 'direct' },
    lease, materializationBaseDir: directory, signal: new AbortController().signal,
    readCatalog: async () => rows, openTeamDirect: async () => ({ ok: true, payload }) });
  return { offer, publish, start };
}

it.each([
  ['openai', 'codex', ['openai-responses'], 'https://api.openai.com/v1'],
  ['openai', 'grok', ['openai-chat', 'openai-responses'], 'https://api.openai.com/v1'],
  ['openrouter', 'codex', ['openai-responses'], 'https://openrouter.ai/api/v1'],
  ['openrouter', 'claude', ['anthropic'], 'https://openrouter.ai/api'],
] as const)('offers a shared %s key to %s on %j and starts it on the first', async (providerId, agentId, protocols, normalizedUrl) => {
  const share = await shareConnection(providerId);
  const rows = await share.offer(agentId, 'direct');
  const brokered = await share.offer(agentId, 'brokered');
  expect(brokered.map(row => row.application.protocol)).toEqual(protocols);
  expect(rows).toEqual(protocols.map(protocol => expect.objectContaining({ availability: 'available', application: expect.objectContaining({ protocol }) })));
  const opened = await share.start(agentId, rows);
  expect(opened?.providerBinding.upstream).toEqual({ protocol: protocols[0], normalizedUrl, credential: 'apiKey' });
  await opened?.cleanup();
});

it('keeps an address that needs a second key with its owner', async () => {
  const [transport] = OPENAI_PROVIDER_CONTRIBUTION.credential.transports;
  const complete = await shareConnection('openai');
  const partial = await shareConnection('openai', ProviderContributionV1Schema.parse({ ...OPENAI_PROVIDER_CONTRIBUTION,
    credential: { ...OPENAI_PROVIDER_CONTRIBUTION.credential, transports: [
      { ...transport, id: 'responses-key', protocols: ['openai-responses'] },
      { ...transport, id: 'chat-pair', protocols: ['openai-chat'], additionalCredentials: [{ slotId: 'secondKey',
        destination: { kind: 'httpHeader', name: 'x-second-key', format: 'raw' } }] },
    ] } }));
  const { material } = partial.publish();
  if (material.kind !== 'provider_api_key') throw new Error('Expected a shared Provider key');
  expect(material.runtimeBinding.endpoints.map(endpoint => endpoint.protocol)).toEqual(['openai-responses']);
  expect((await partial.offer('grok', 'direct')).map(row => row.application.protocol)).toEqual(['openai-responses']);
  // A choice for an address the member did not receive never falls back to a shared one.
  await expect(partial.start('grok', await complete.offer('grok', 'direct'))).rejects.toThrow('team_credential_provider_selection_changed');
});
