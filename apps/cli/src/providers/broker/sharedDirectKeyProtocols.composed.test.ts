import { plainShareAdmission } from './teamCredentialShareAdmission.testkit';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, ProviderContributionV1Schema,
  ProviderSettingsV1Schema, formatSharedSavedSecretRefV1, sealSavedSecretResourceStoredContentV1, splitProviderSettingsV1,
  type ProviderContributionV1,
} from '@happier-dev/protocol';
import { applyNativeAgentConfigurationUpdate, projectNativeAgentProviderBindingConfiguration, resolveNativeAgentProviderBindingConfiguration } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import { PROVIDER_REASONING_EFFORT_OPTION_ID, readProviderReasoningEffortOption } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { readRestrictedSpawnTeamSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { readTeamDirectModelReasoningV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { computeTeamCredentialSourceMemberKeyV1, TeamCredentialDirectMaterialPayloadV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { createTeamCredentialDirectMaterialClient, type TeamCredentialDirectMaterialOpener } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolveProviderConnectionForMachine, type ProviderContributionRegistryView } from '@/providers/registry';
import { createProviderProbeHttpClient } from '@/providers/probe/client';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import { projectDirectProviderConnectionSourceCatalog } from '@/providers/modelManagement/directProviderConnectionSourceCatalog';
import { createProviderOperationLifetime } from '@/providers/operationLifetime';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { normalizeSessionTeamCredentialLaunch } from '@/session/services/sessionTeamCredentialLaunch';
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
import { PLUGIN_MANIFEST as OPENCODE_MANIFEST } from '../../../../../packages/plugins/opencode/src/manifest';
import { OPENCODE_CONFIG_CONTENT_ENV_KEY, OPENCODE_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter';
import { asRecord } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/openCodeParsing';
import { readOpenCodeProviderConfigPart } from '../../../../../packages/plugins/opencode/src/agent/providerBinding/runtime';
import { normalizeOpenCodePromptConfigUpdate, projectOpenCodeSessionConfiguration } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/promptConfig';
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
  opencode: { manifest: OPENCODE_MANIFEST, adapter: OPENCODE_PROVIDER_BINDING_ADAPTER_V1, targetKey: 'agent:happier.agent.opencode/opencode' },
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
  const start = (agentId: keyof typeof agents, rows: Awaited<ReturnType<typeof offer>>,
    openTeamDirect: NonNullable<Parameters<typeof openSessionTeamCredentialProviderBinding>[0]['openTeamDirect']> =
      async () => ({ ok: true, payload: publish() }),
  ) => openSessionTeamCredentialProviderBinding({
    sessionId: 'session', machineId: 'member-machine', agentId, agentTargetKey: agents[agentId].targetKey, modelId: 'gpt-5.1',
    binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource', expectedResourceRevision: 1, deliveryMode: 'direct' },
    lease, materializationBaseDir: directory, signal: new AbortController().signal,
    readCatalog: async () => rows, openTeamDirect });
  const projectLentCatalog = async (open?: TeamCredentialDirectMaterialOpener['open']) => {
    const payload = publish();
    const agentId = 'opencode';
    const agentTargetKey = agents[agentId].targetKey;
    const application = readSessionTeamCredentialApplications({ lease, agentId, agentTargetKey })
      .find(candidate => 'implementationIdentity' in candidate && candidate.implementationIdentity.pluginId === pluginId)!;
    const modelId = 'fixture/probed-reasoning';
    const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(payload.sourceMember);
    const response = await projectDirectProviderConnectionSourceCatalog({
      request: { machineId: 'member-machine', agentTargetKey, providerConnection: { connectionId,
        expectedConnectionSecurityFingerprint: connectionSecurityFingerprint }, application,
        directCatalog: { teamId: payload.teamId, resourceId: payload.resourceId,
          expectedResourceRevision: payload.resourceRevision, sourceMemberKey, sourceVersion: payload.sourceVersion } },
      open: open ?? (async () => ({ ok: true, payload })),
      registry,
      lifetime: createProviderOperationLifetime({}),
      resolveParsers: async () => ({ parsersByFormat: OPENROUTER_CATALOG_PARSERS }),
      client: createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport: async () => ({
        status: 200, headers: {}, body: Buffer.from(JSON.stringify({ data: [
          { id: modelId, name: 'Binary reasoning', supported_parameters: ['reasoning'],
            reasoning: { mandatory: false, default_enabled: false } },
        ] })),
      }) }),
    });
    return { response, payload, application, sourceMemberKey, agentId, agentTargetKey, modelId };
  };
  const startLent = async () => {
    const { response, payload, application, sourceMemberKey, agentId, agentTargetKey, modelId } = await projectLentCatalog();
    const row = projectTeamCredentialProviderModels({ resourceId: payload.resourceId, teamId: payload.teamId,
      resourceRevision: payload.resourceRevision, agentTargetKey, application, source, allowedModelIds: null,
      deliveryMode: 'direct', reasoningEffort: { allowedValues: ['on'], defaultValue: 'on' }, response,
      directMaterialReferences: [{ sourceMemberKey, sourceVersion: payload.sourceVersion }],
    }).models.find(row => row.descriptor.id === modelId)!;
    const effort = readProviderReasoningEffortOption(row.descriptor);
    expect(effort?.options?.map(option => option.value)).toEqual(['on']);
    const { kind: _kind, ...ref } = row.selection;
    const modelSelection = { v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const, ...ref } };
    const intent = sessionModelSelectionV2TeamBindingIntent(modelSelection);
    if (intent.resourceId === null || !intent.providerModelSelection) throw new Error('Expected the model pick');
    const reasoning = readTeamDirectModelReasoningV1(row.descriptor);
    const { options } = await normalizeSessionTeamCredentialLaunch({
      options: { directory, modelSelection,
        teamCredentialBindings: [{ ...intent, providerModelSelection: { ...intent.providerModelSelection, reasoning } }] },
      agentId, agentTargetKey, usesSessionGrants: true, contributions: lease.registry.contributes,
      applications: readSessionTeamCredentialApplications({ lease, agentId, agentTargetKey }),
      readCatalog: async () => { throw new Error('The lent start must not read the catalog again'); },
    });
    const [selected] = readRestrictedSpawnTeamSelectionV1({ connectedServices: undefined, modelSelection: options.modelSelection,
      teamCredentialBindings: options.teamCredentialBindings }) ?? [];
    if (!selected) throw new Error('Expected the restricted start to carry the model pick');
    const binding = selected.pick;
    return openSessionTeamCredentialProviderBinding({
      sessionId: 'session', machineId: 'member-machine', agentId, agentTargetKey, modelId, binding,
      lease, materializationBaseDir: directory, signal: new AbortController().signal, lentDirectMaterial: payload,
      readCatalog: async () => { throw new Error('The lent start must not read the catalog again'); },
    });
  };
  const startAdmitted = (modelId: string, allowedProtocols: ('openai-chat' | 'openai-responses')[], vendorUrl: string,
    agentId: 'codex' | 'opencode' = 'opencode',
    reasoningEffort = { allowedValues: ['off', 'on'], value: 'on' }) => {
    const payload = publish();
    if (payload.material.kind !== 'provider_api_key') throw new Error('Expected the same-key Provider share');
    const { runtimeBinding } = payload.material;
    expect(runtimeBinding.endpoints.map(endpoint => endpoint.protocol)).toEqual(expect.arrayContaining(['openai-chat', 'openai-responses']));
    const lentDirectMaterial = { ...payload, material: { ...payload.material, runtimeBinding: {
      ...runtimeBinding, endpoints: runtimeBinding.endpoints.map(endpoint => ({ ...endpoint, normalizedUrl: vendorUrl })),
    } } };
    const agentTargetKey = agents[agentId].targetKey;
    // The Home transaction checks this accepted record without a named application.
    const providerModelSelection = { agentTargetKey, modelId, directAdmission: {
      allowedProtocols, ...(agentId === 'opencode' ? { reasoningEffort } : {}),
    } };
    return openSessionTeamCredentialProviderBinding({
      sessionId: 'session', machineId: 'member-machine', agentId, agentTargetKey, modelId,
      binding: { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource', teamId: 'team',
        expectedResourceRevision: 1, deliveryMode: 'direct', providerModelSelection },
      lease, materializationBaseDir: directory, signal: new AbortController().signal, lentDirectMaterial,
      readCatalog: async () => { throw new Error('The lender is offline'); },
    });
  };
  return { offer, publish, start, startLent, startAdmitted, projectLentCatalog };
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

it('carries Home’s reconnect refusal through the Direct model opener to startup and catalog', async () => {
  const share = await shareConnection('openrouter');
  const error = 'connected_service_credential_reconnect_required';
  const client = createTeamCredentialDirectMaterialClient({
    fetchCurrent: async request => {
      expect(request).toMatchObject({ resourceId: 'resource', slot: { kind: 'provider_model' } });
      return { ok: false, operationError: { error } };
    },
    readRecipientEncryptionMaterial: async () => { throw new Error('A refused open cannot read recipient keys'); },
  });
  const rows = await share.offer('claude', 'direct');
  await expect(share.start('claude', rows, request => client.open({
    teamId: request.teamId, resourceId: request.resourceId, sourceMemberKey: request.sourceMemberKey,
    consumer: { kind: 'session', sessionId: 'session' }, slot: { kind: 'provider_model' },
  }))).rejects.toMatchObject({ code: error });
  const { response } = await share.projectLentCatalog(client.open);
  expect(response).toMatchObject({ status: 'error', error: { code: error } });
});

it('opens Responses for Codex when the admitted share lists Chat first', async () => {
  const share = await shareConnection('openai');
  const opened = await share.startAdmitted('gpt-5.1', ['openai-chat', 'openai-responses'], 'https://api.openai.com/v1', 'codex');
  onTestFinished(() => opened.cleanup());
  expect(opened.providerBinding.upstream.protocol).toBe('openai-responses');
  await expect(share.startAdmitted('gpt-5.1', ['openai-chat'], 'https://api.openai.com/v1', 'codex'))
    .rejects.toMatchObject({ code: 'provider_incompatible_with_agent' });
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
  await expect(partial.start('grok', await complete.offer('grok', 'direct'))).rejects.toMatchObject({ code: 'provider_incompatible_with_agent' });
});

it('starts a lent OpenRouter model with the reasoning choice admitted by its Team catalog', async () => {
  const opened = await (await shareConnection('openrouter')).startLent();
  try {
    expect(opened?.providerBinding.model.thinkingControl).toBe('reasoning-enabled');
    const effort = opened && readProviderReasoningEffortOption(opened.providerBinding.model);
    expect(effort?.currentValue).toBe('on');
    expect(effort?.options?.map(option => option.value)).toEqual(['on']);
    const nativeConfig = opened?.environmentOverlay.find(entry => entry.name === OPENCODE_CONFIG_CONTENT_ENV_KEY)?.value;
    if (!nativeConfig) throw new Error('Expected the OpenCode launch configuration');
    const config = JSON.parse(nativeConfig);
    expect(opened?.providerBinding.upstream.protocol).toBe('openai-responses');
    expect(Object.values(config.provider)).toEqual([expect.objectContaining({
      models: { 'fixture/probed-reasoning': expect.objectContaining({
        variants: { on: { extraBody: { reasoning: { enabled: true } } } },
      }) },
    })]);
  } finally {
    await opened?.cleanup();
  }
});

it.each([
  { name: 'omitted effort', protocol: 'openai-responses', model: 'fixture/probed-reasoning', memberEffort: null, allowedValues: ['off', 'on'], enabled: true },
  { name: 'excluded same-key protocol', protocol: 'openai-chat', model: 'fixture/probed-reasoning', memberEffort: null, allowedValues: ['off', 'on'], enabled: true },
  { name: 'a running model change that still offers the member’s effort', protocol: 'openai-responses', model: 'fixture/replacement',
    memberEffort: 'off', allowedValues: ['off', 'on'], enabled: false },
  { name: 'a running model change that no longer offers the member’s effort', protocol: 'openai-responses', model: 'fixture/replacement',
    memberEffort: 'off', allowedValues: ['on'], enabled: true },
  { name: 'a running model change after accepting the first share default', protocol: 'openai-responses', model: 'fixture/replacement',
    memberEffort: null, allowedValues: ['off', 'on'], enabled: true },
] as const)('uses the admitted route and the effective effort on the first vendor request for $name', async ({ protocol, model, memberEffort, allowedValues, enabled }) => {
  const requests: unknown[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    requests.push({ path: request.url, authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString()) });
    response.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing vendor address');
  const share = await shareConnection('openrouter');
  const url = `http://127.0.0.1:${address.port}/v1`;
  const send = async (opened: Awaited<ReturnType<typeof share.startAdmitted>>,
    configuration: ReturnType<typeof projectNativeAgentProviderBindingConfiguration>, isUpdate: boolean) => {
    const env = Object.fromEntries(opened.environmentOverlay.flatMap(entry => entry.value === undefined ? [] : [[entry.name, entry.value]]));
    const config = readOpenCodeProviderConfigPart(opened.providerBinding, env, configuration.options);
    const prompt = normalizeOpenCodePromptConfigUpdate(projectOpenCodeSessionConfiguration(configuration, isUpdate).updates[0]!);
    // OpenCode's external process boundary consumes the real adapter config and prompt variant.
    const [providerId, ...modelParts] = String(config?.model).split('/');
    const modelId = modelParts.join('/');
    const provider = asRecord(asRecord(config?.provider)?.[providerId]);
    const nativeModel = asRecord(asRecord(provider?.models)?.[modelId]);
    const variant = prompt.variant ? asRecord(asRecord(nativeModel?.variants)?.[prompt.variant]) : undefined;
    const chat = provider?.npm === '@ai-sdk/openai-compatible';
    const options = asRecord(provider?.options);
    const baseURL = options?.baseURL;
    const keyName = /^\{env:(.+)\}$/.exec(String(options?.apiKey))?.[1];
    if (typeof baseURL !== 'string' || !keyName) throw new Error('Expected the native upstream and credential reference');
    const response = await fetch(baseURL + (chat ? '/chat/completions' : '/responses'), {
      method: 'POST', headers: { authorization: `Bearer ${env[keyName]}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: modelId, ...(chat ? variant : asRecord(variant?.extraBody)) }),
    });
    expect(response.ok).toBe(true);
  };
  const expectedRequest = (model: string, enabled: boolean) => ({
    path: protocol === 'openai-chat' ? '/v1/chat/completions' : '/v1/responses',
    authorization: 'Bearer shared-team-key', body: { model, reasoning: { enabled } },
  });
  const previousModel = 'fixture/probed-reasoning';
  const running = model !== previousModel;
  const unset = { value: null, updatedAtMs: 1 };
  const initial = { model: { ...unset, value: previousModel }, mode: unset, permissionIntent: unset,
    options: memberEffort === null ? {} : { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: memberEffort, updatedAtMs: 1 } } };
  const opened = await share.startAdmitted(model, [protocol], url, 'opencode', { allowedValues: [...allowedValues], value: 'on' });
  onTestFinished(() => opened.cleanup());
  if (!running) {
    await send(opened, projectNativeAgentProviderBindingConfiguration(initial, opened.providerBinding), false);
    expect(requests).toEqual([expectedRequest(model, enabled)]);
    return;
  }
  const first = await share.startAdmitted(previousModel, [protocol], url, 'opencode', { allowedValues: ['off', 'on'], value: 'off' });
  onTestFinished(() => first.cleanup());
  const started = resolveNativeAgentProviderBindingConfiguration(initial, first.providerBinding, 'start');
  await send(first, started.configuration, false);
  expect(requests).toEqual([expectedRequest(previousModel, false)]);

  const changed = applyNativeAgentConfigurationUpdate(started.intent, { modelId: model, providerBinding: opened.providerBinding }, undefined, first.providerBinding);
  await send(opened, changed.request, true);
  expect(requests).toEqual([expectedRequest(previousModel, false), expectedRequest(model, enabled)]);

  const reopened = resolveNativeAgentProviderBindingConfiguration(changed.snapshot, opened.providerBinding, 'existing');
  await send(opened, reopened.configuration, false);
  expect(requests[2]).toEqual(expectedRequest(model, enabled));
});
