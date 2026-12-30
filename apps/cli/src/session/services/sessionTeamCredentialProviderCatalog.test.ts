import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialStoredV1,
  TeamCredentialDirectMaterialMineResponseV1Schema, TeamCredentialDirectMaterialOpenRequestV1Schema,
  TeamCredentialDirectMaterialPayloadV1Schema, TeamCredentialSourceMemberV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { openDaemonSessionTeamCredentialProviderBinding } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { resolveProviderSourceFacts } from '@/providers/registry/sourceFacts';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { matchesTeamCredentialProviderApplicationV1, type TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceReadInputV1Schema, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceDiscoverInputV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { TeamCredentialResourceReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { readSessionTeamCredentialProviderModels } from './sessionTeamCredentialLaunch';
import { prepareSessionTeamCredentialLaunch } from '@/daemon/startup/prepareSessionTeamCredentialLaunch';
import { qualifySessionTeamCredentialProviderModels } from '@/providers/broker/sessionTeamCredentialProviderBinding';
import { PROVIDER_REASONING_EFFORT_LEVELS_V1 } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createCredentialAccountEncryptionCurrentness, registerConnectedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';

// r1116a Claude Team Session controls captured 2026-11-16, with the source
// capability supplied by the Muse catalog producer. The displayed currentValue
// is not billing evidence.
const capturedMuseModel = {
  id: 'muse-spark-1.3-contributor', name: 'muse-spark-1.3-contributor',
  contextWindowTokens: 200_000, capabilities: { reasoningControls: 'supported' },
  modelOptions: [{ id: 'reasoning_effort', name: 'Reasoning effort', type: 'select', currentValue: 'max',
    options: [{ value: 'minimal', name: 'Minimal' }, { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'XHigh', description: 'Use this for deepest analysis and complex fixes.' },
      { value: 'max', name: 'Max' }],
  }],
} satisfies ProviderModelDescriptorV1;

function expectApplicableMuseEfforts(model: ProviderModelDescriptorV1 | undefined) {
  expect(model?.modelOptions?.find(option => option.id === 'reasoning_effort')?.options?.map(option => option.value))
    .toEqual(PROVIDER_REASONING_EFFORT_LEVELS_V1);
}

const resourceDisplayName = projectPrivateLabelForRecipientV1({
  stored: sealPrivateLabelV1({ mode: 'plain', binding: teamCredentialDisplayNamePrivateLabelBindingV1('resource'), value: 'Team Pool' }),
  recipientAccountId: 'recipient',
});

describe('Session Team runtime catalog', () => {
  it('distinguishes Muse without a Provider adapter from an absent Agent before reading Home', async () => {
    const worker = await createManagedRunLaunchFixture({ includeBundledDeclarations: true });
    try {
      const request = { lease: worker.lease, homeDomainAction: async (): Promise<never> => { throw new Error('Home must not be read'); },
        resourceId: 'resource', teamId: 'team', deliveryMode: 'brokered' as const, signal: new AbortController().signal };
      expect(worker.contributes.agentDefinitionsById.has('muse')).toBe(true);
      await expect(readSessionTeamCredentialProviderModels({ ...request, agentId: 'absent-agent', agentTargetKey: 'agent:happier.agent.muse/muse' }))
        .rejects.toMatchObject({ code: 'agent_unavailable' });
      await expect(readSessionTeamCredentialProviderModels({ ...request, agentId: 'muse', agentTargetKey: 'agent:happier.agent.muse/muse' }))
        .rejects.toMatchObject({ code: 'provider_incompatible_with_agent' });
    } finally { await worker.cleanup(); }
  });

  it.each([false, true])('launches the exact offered Team model without directory discovery (experimental=%s)', async experimental => {
    const worker = await createManagedRunLaunchFixture({ experimental, acceptedCredentialFormats: ['raw', 'bearer'],
      supportsReasoningEffort: true, reasoningEffortValues: [...PROVIDER_REASONING_EFFORT_LEVELS_V1],
      catalogModels: [{ id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' }] });
    try {
      const source = resolveProviderSourceFacts(worker.record);
      const endpoint = source.endpointTemplates[0]!;
      const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
        id: 'resource', teamId: 'team', displayName: resourceDisplayName, resourceRevision: 4,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
        sourcePresentation: { kind: 'provider', provider: {
          identity: { pluginId: 'acme.managed-run', localId: 'gateway' }, definitionRevision: 1,
        } },
        providerModels: [{ application: { agentTargetKey: worker.agentTargetKey,
          implementationIdentity: { pluginId: 'acme.managed-run', localId: 'gateway' },
          endpointTemplateId: endpoint.id, protocol: endpoint.protocol },
          descriptor: { ...capturedMuseModel, id: 'gpt-5.6-luna' }, sourceRevision: 'source-v4', availability: 'available',
          confidence: 'account_unverified', sources: { manual: false, static: true, probe: false },
          sourceFacts: ProviderModelBindingSourceV1Schema.parse({ endpoint: {
            id: endpoint.id, protocol: endpoint.protocol, capabilities: endpoint.capabilities,
          }, credential: source.credential, compatibilityOverrides: source.compatibilityOverrides }),
          selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
            expectedResourceRevision: 4, deliveryMode: 'brokered', agentTargetKey: worker.agentTargetKey, modelId: 'gpt-5.6-luna' },
        }],
      });
      const qualified = await qualifySessionTeamCredentialProviderModels({ resource, lease: worker.lease, agentId: worker.agentId });
      expect(qualified.providerModels[0]).toMatchObject({ availability: 'available', compatibility: { confirmed: true } });
      expectApplicableMuseEfforts(qualified.providerModels[0]?.descriptor);
      let catalogReads = 0;
      const pending = prepareSessionTeamCredentialLaunch({
        options: { directory: worker.happyHomeDir,
          modelSelection: { v: 1, ref: { agentTargetKey: worker.agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.6-luna' }, updatedAt: 1 },
          teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource', teamId: 'team',
            expectedResourceRevision: 4, deliveryMode: 'brokered',
            providerModelSelection: { agentTargetKey: worker.agentTargetKey, modelId: 'gpt-5.6-luna',
              application: resource.providerModels[0]!.application, executionMachineId: worker.machineId },
          }],
        }, agentId: worker.agentId, agentTargetKey: worker.agentTargetKey, executionMachineId: worker.machineId, lease: worker.lease,
        // Home HTTP is the boundary. Plugin admission, source facts, worker
        // qualification, catalog parsing and launch normalization stay real.
        homeDomainAction: async request => {
          if (request.actionId === 'teams.list') throw new Error('Team directory response could not be read');
          expect(request.actionId).toBe('teams.credentials.entitled.list');
          expect(TeamCredentialResourceReadInputV1Schema.parse(request.input)).toMatchObject({
            teamId: 'team', resourceId: 'resource', executionMachineId: worker.machineId,
            application: resource.providerModels[0]!.application,
          });
          catalogReads++;
          return { resources: [resource], nextCursor: null };
        },
      });
      await expect(pending).resolves.toMatchObject({ teamModelRow: { confidence: 'account_unverified', availability: 'available' } });
      expectApplicableMuseEfforts((await pending).teamModelRow?.descriptor);
      expect(catalogReads).toBe(1);
    } finally { await worker.cleanup(); }
  });

  it.each([1, 2])('prepares an installed native Session from its accepted private model (selection v%s)', async version => {
    const worker = await createManagedRunLaunchFixture({ supportsReasoningEffort: true,
      reasoningEffortValues: [...PROVIDER_REASONING_EFFORT_LEVELS_V1] });
    const source = resolveProviderSourceFacts(worker.record);
    const endpoint = source.endpointTemplates[0]!;
    const nativeDelivery = { managedId: 'managed', controllerInstallationId: 'controller-installation',
      guestInstallationId: 'guest-installation', bindingKey: 'binding', placeholderRef: 'placeholder',
      sourceRevision: 'source-1', providerTicket: 't'.repeat(43) };
    const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource', teamId: 'team',
      expectedResourceRevision: 1, deliveryMode: 'vendor-native' as const, nativeDelivery };
    const row = { selection: { kind: 'team_credential_provider_model' as const, resourceId: binding.resourceId,
      teamId: binding.teamId, expectedResourceRevision: binding.expectedResourceRevision, deliveryMode: binding.deliveryMode, nativeDelivery,
      agentTargetKey: worker.agentTargetKey, modelId: 'model-a' },
      descriptor: { ...capturedMuseModel, id: 'model-a' }, sourceRevision: 'source-1', availability: 'available' as const,
      nativeSource: { providerTicket: nativeDelivery.providerTicket },
      application: { agentTargetKey: worker.agentTargetKey, implementationIdentity: { pluginId: 'acme.managed-run', localId: 'gateway' },
        endpointTemplateId: endpoint.id, protocol: endpoint.protocol },
      sourceFacts: ProviderModelBindingSourceV1Schema.parse({ endpoint: { id: endpoint.id, protocol: endpoint.protocol, capabilities: endpoint.capabilities },
        credential: source.credential, compatibilityOverrides: source.compatibilityOverrides }) };
    let privateReads = 0;
    let current = row;
    const prepare = (readInstalled = true, accepted: typeof binding | null = binding) => prepareSessionTeamCredentialLaunch({
      options: { directory: worker.happyHomeDir, existingSessionId: 'session', teamCredentialBindings: [binding],
        modelSelection: version === 1
          ? { v: 1, updatedAt: 1, ref: { agentTargetKey: worker.agentTargetKey, providerConnectionId: null, modelId: 'model-a' } }
          : { v: 2, updatedAt: 1, ref: { source: 'team_resource', resourceId: binding.resourceId, teamId: binding.teamId,
            expectedResourceRevision: binding.expectedResourceRevision, deliveryMode: binding.deliveryMode, nativeDelivery,
            agentTargetKey: worker.agentTargetKey, modelId: 'model-a' } } },
      acceptedTeamCredentialBinding: accepted, executionMachineId: worker.machineId, lease: worker.lease,
      agentId: worker.agentId, agentTargetKey: worker.agentTargetKey,
      homeDomainAction: async () => { throw new Error('Installed native preparation reached controller discovery'); },
      ...(readInstalled ? { readInstalledTeamCredentialProviderModel: async () => { privateReads++; return current; } } : {}),
    });
    try {
      const prepared = await prepare();
      const { modelOptions: _sourceOptions, ...modelFacts } = row.descriptor;
      expect(prepared.teamModelRow).toMatchObject({ ...row, descriptor: modelFacts });
      expectApplicableMuseEfforts(prepared.teamModelRow?.descriptor);
      expect(privateReads).toBe(1);
      await expect(prepare(false)).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
      await expect(prepare(true, null)).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
      current = { ...row, sourceRevision: 'changed-source' };
      await expect(prepare()).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current' });
    } finally { await worker.cleanup(); }
  });
  it('launches and opens the qualified external Direct model as the requester on another Account’s daemon', async () => {
    const controller = createPluginReloadController();
    const worker = await createManagedRunLaunchFixture({ controller, externalProvider: true });
    const source = resolveProviderSourceFacts(worker.record);
    const endpoint = source.endpointTemplates[0];
    if (!endpoint) throw new Error('Expected the real fixture Provider endpoint');
    const sourceMember = TeamCredentialSourceMemberV1Schema.parse({
      kind: 'provider_credential_slot', connectionId: 'pc_source', credentialSlotId: 'apiKey',
    });
    const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
      id: 'resource', teamId: 'team', displayName: resourceDisplayName, resourceRevision: 1,
      readiness: { kind: 'limit_reached', metric: 'inference_requests', resetsAtUtc: '2026-10-29T00:00:00.000Z' },
      recoveryAction: null, mayBroker: true, mayReceiveDirect: true, directMaterialState: 'current',
      sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
      sourcePresentation: { kind: 'connected_service', service: { pluginId: 'acme.managed-run', localId: 'accounts' } },
      providerModels: [{
        application: { agentTargetKey: worker.agentTargetKey, implementationIdentity: { pluginId: 'acme.managed-run', localId: 'gateway' },
          endpointTemplateId: 'responses', protocol: 'openai-responses' },
        descriptor: { id: 'model-a', name: 'Model A' }, sourceRevision: 'source-v1', availability: 'available',
        sourceFacts: ProviderModelBindingSourceV1Schema.parse({
          endpoint: { id: endpoint.id, protocol: endpoint.protocol, capabilities: endpoint.capabilities },
          credential: source.credential, compatibilityOverrides: source.compatibilityOverrides,
        }),
        selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
          expectedResourceRevision: 1, deliveryMode: 'direct', agentTargetKey: worker.agentTargetKey, modelId: 'model-a' },
        direct: { sourceMemberKey, sourceVersion: 'source-v1' },
      }],
    });
    const payload = TeamCredentialDirectMaterialPayloadV1Schema.parse({
      v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: 'home',
      teamId: resource.teamId, resourceId: resource.id, resourceRevision: resource.resourceRevision,
      recipientAccountId: 'recipient', sourceMember, sourceVersion: 'source-v1',
      material: {
        kind: 'provider_api_key', value: 'synthetic-provider-key',
        runtimeBinding: {
          provider: { identity: { pluginId: 'acme.managed-run', localId: 'gateway' }, definitionRevision: 1 },
          endpoints: [{ endpointTemplateId: endpoint.id, protocol: endpoint.protocol, normalizedUrl: 'https://provider.test/v1', publicHeaders: {}, credentialTransport: {
            id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
            destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
          } }],
        },
      },
    });
    const credentialsFor = (accountId: string) => ({
      token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null,
    });
    const recipient = credentialsFor('recipient');
    const selectedModel = resource.providerModels[0]!;
    const home = Fastify();
    let materialOpens = 0;
    let encryptionReads = 0;
    const projectOffer = (application?: TeamCredentialProviderApplicationQueryV1) => ({
      resources: [application && matchesTeamCredentialProviderApplicationV1(application, selectedModel.application)
        ? resource
        : { ...resource, readiness: { kind: 'broker_unavailable', reason: 'incompatible' },
          recoveryAction: 'source_owner_action', providerModels: [] }],
      nextCursor: null,
    });
    home.post('/v1/teams/credential-resources/entitled/list', (request, reply) => {
      const input = TeamCredentialResourceReadInputV1Schema.parse(request.body);
      expect(input.executionMachineId).toBe(worker.machineId);
      if (request.headers.authorization !== `Bearer ${recipient.token}`) {
        return reply.code(404).send({ error: 'not_found_or_not_visible' });
      }
      return projectOffer(input.application);
    });
    home.post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, request => {
      const input = TeamCredentialResourceDiscoverInputV1Schema.parse(request.body);
      expect(input).toMatchObject({
        teamIds: [resource.teamId], resourceIds: [resource.id], executionMachineId: worker.machineId,
      });
      const visible = request.headers.authorization === `Bearer ${recipient.token}`;
      const page = visible ? projectOffer(input.application) : { resources: [], nextCursor: null };
      return { ...page, failures: visible ? [] : [{ teamId: resource.teamId, error: 'not_found_or_not_visible' }],
        ...(input.applications ? { applicationPages: input.applications.map(application =>
          visible ? projectOffer(application) : page) } : {}) };
    });
    home.get('/v1/account/encryption', () => {
      encryptionReads++;
      return { mode: 'plain', updatedAt: 1 };
    });
    home.get('/v1/account/encryption/currentness', () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    home.post('/v2/teams/team/credential-resources/resource/direct-material', (request, reply) => {
      expect(TeamCredentialDirectMaterialOpenRequestV1Schema.parse(request.body)).toEqual({
        resourceId: resource.id, consumer: { kind: 'session', sessionId: 'session' },
        slot: { kind: 'provider_model' }, sourceMemberKey,
      });
      if (request.headers.authorization !== `Bearer ${recipient.token}`) {
        return reply.code(403).send({ error: 'resource_forbidden' });
      }
      materialOpens++;
      return TeamCredentialDirectMaterialMineResponseV1Schema.parse({
        status: 'ready', recipientMode: 'plain',
        stored: createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode: 'plain' }),
        expected: {
          homeServerIdentityId: payload.homeServerIdentityId, teamId: payload.teamId, resourceId: payload.resourceId,
          resourceRevision: payload.resourceRevision, recipientAccountId: payload.recipientAccountId,
          sourceMemberKey, sourceVersion: payload.sourceVersion,
        },
      });
    });
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: 'https://home.test' });
    const currentness = createCredentialAccountEncryptionCurrentness({ accountId: 'recipient',
      serverBaseUrl: 'https://home.test', readToken: () => recipient.token });
    currentness.connected({ refresh: false });
    const unregisterCurrentness = registerConnectedAccountEncryptionCurrentness({ accountId: 'recipient',
      token: recipient.token, serverBaseUrl: 'https://home.test' }, currentness);
    const homeDomainAction = createAccountServerActionDeps({ credentials: recipient, token: recipient.token,
      serverId: 'home', serverHttpBaseUrl: 'https://home.test' }).homeDomainAction!;
    const { kind: _kind, ...ref } = selectedModel.selection;
    const open = (accountId: string) => openDaemonSessionTeamCredentialProviderBinding({
      sessionId: 'session', teamId: 'team', resourceId: 'resource', expectedResourceRevision: 1,
      deliveryMode: 'direct', agentId: worker.agentId, agentTargetKey: worker.agentTargetKey,
      modelId: 'model-a', signal: new AbortController().signal,
      providerSettingsOperationContext: createInvocationSavedSecretOperationContextV1({
        credentials: credentialsFor(accountId), serverHttpBaseUrl: 'https://home.test',
        snapshot: { ...worker.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(credentialsFor(accountId).token) },
        isCurrent: async () => true,
      }),
    }, {
      machineId: worker.machineId, accountId: 'installed', serverId: 'home', serverHttpBaseUrl: 'https://installed-home.test',
      credentials: credentialsFor('installed'),
      happyHomeDir: worker.happyHomeDir, controller, resolveTrustRoots: () => [],
    });
    try {
      await currentness.readWitness();
      const beforeOpenEncryptionReads = encryptionReads;
      await expect(homeDomainAction({ actionId: 'teams.credentials.entitled.list',
        input: { teamId: resource.teamId, resourceId: resource.id, executionMachineId: worker.machineId, application: selectedModel.application },
        context: { surface: 'cli' },
      })).resolves.toMatchObject({ resources: [{ providerModels: [selectedModel] }] });
      await expect(prepareSessionTeamCredentialLaunch({ lease: worker.lease, agentId: worker.agentId,
        agentTargetKey: worker.agentTargetKey, executionMachineId: worker.machineId, homeDomainAction,
        options: { directory: worker.happyHomeDir, modelSelection: { v: 2, updatedAt: 1, ref: { ...ref, source: 'team_resource' } } },
      })).resolves.toMatchObject({ teamModelRow: { availability: 'available', selection: selectedModel.selection } });
      const binding = await open('recipient');
      try {
        expect(encryptionReads - beforeOpenEncryptionReads).toBe(0);
        expect(binding.providerBinding.upstream.normalizedUrl).toBe('https://provider.test/v1');
        expect(binding.additionalRedactionValues).toContain('synthetic-provider-key');
      } finally { await binding.cleanup(); }
      await expect(open('foreign')).rejects.toMatchObject({
        code: 'session_team_credential_binding_rejected',
        failureCause: { failureReason: 'permission_denied', providerErrorCode: 'access_removed' },
      });
      expect(materialOpens).toBe(1);
    } finally { unregisterCurrentness(); currentness.dispose(); restoreHttp(); await home.close(); await worker.cleanup(); }
  });
  it.each([
    { deliveryMode: 'direct', readiness: { kind: 'limit_reached', metric: 'inference_requests', resetsAtUtc: '2026-10-29T00:00:00.000Z' }, code: null },
    { deliveryMode: 'brokered', readiness: { kind: 'limit_reached', metric: 'inference_requests', resetsAtUtc: '2026-10-29T00:00:00.000Z' }, code: 'team_credential_usage_limit' },
    { deliveryMode: 'direct', readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' }, code: 'connected_service_credential_reconnect_required' },
    { deliveryMode: 'brokered', readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' }, code: 'connected_service_credential_reconnect_required' },
    { deliveryMode: 'direct', readiness: { kind: 'source_unavailable' }, code: 'source_unavailable' },
    { deliveryMode: 'direct', readiness: { kind: 'broker_unavailable', reason: 'incompatible' }, code: 'provider_incompatible_with_agent' },
    { deliveryMode: 'brokered', readiness: { kind: 'source_unavailable' }, code: 'source_unavailable' },
    { deliveryMode: 'brokered', readiness: { kind: 'update_required' }, code: 'update_required' },
    { deliveryMode: 'brokered', readiness: { kind: 'resource_corrupt' }, code: 'resource_corrupt' },
    { deliveryMode: 'direct', readiness: { kind: 'resource_corrupt' }, code: 'resource_corrupt' },
    { deliveryMode: 'brokered', readiness: { kind: 'resource_unavailable' }, code: 'resource_unavailable' },
    { deliveryMode: 'direct', readiness: { kind: 'resource_unavailable' }, code: 'resource_unavailable' },
    { deliveryMode: 'brokered', readiness: { kind: 'policy_denied' }, code: 'policy_denied' },
    { deliveryMode: 'direct', readiness: { kind: 'policy_denied' }, code: 'policy_denied' },
  ] satisfies readonly { deliveryMode: 'direct' | 'brokered'; readiness: TeamCredentialResourceReadinessV1; code: string | null }[])(
    'retains runtime readiness for $deliveryMode / $readiness.kind', async ({ deliveryMode, readiness, code }) => {
      const worker = await createManagedRunLaunchFixture();
      try {
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
          id: 'resource', teamId: 'team', displayName: readiness.kind === 'resource_corrupt' ? null : resourceDisplayName, resourceRevision: 1,
          readiness, recoveryAction: readiness.kind === 'source_unavailable' ? 'source_owner_action' : null,
          mayBroker: true, mayReceiveDirect: true,
          directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
          sourcePresentation: { kind: 'connected_service', service: { pluginId: 'acme.managed-run', localId: 'accounts' } },
          providerModels: code ? [] : [{
            application: { agentTargetKey: worker.agentTargetKey, implementationIdentity: { pluginId: 'acme.managed-run', localId: 'gateway' },
              endpointTemplateId: 'responses', protocol: 'openai-responses' },
            descriptor: { id: 'model-a', name: 'Model A' }, sourceRevision: 'source-v1', availability: 'available',
            selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
              expectedResourceRevision: 1, deliveryMode, agentTargetKey: worker.agentTargetKey, modelId: 'model-a' },
          }],
        });
        let reads = 0;
        const pending = readSessionTeamCredentialProviderModels({
          lease: worker.lease, agentId: worker.agentId, agentTargetKey: worker.agentTargetKey,
          resourceId: resource.id, teamId: resource.teamId, deliveryMode, signal: new AbortController().signal,
          homeDomainAction: async request => {
            reads++;
            const page = { resources: [resource], nextCursor: null };
            if (deliveryMode !== 'direct') return page;
            const { applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(request.input);
            return { ...page, failures: [], applicationPages: applications?.map(() => page) };
          },
        });
        if (code) await expect(pending).rejects.toMatchObject({ code, phase: 'readiness' });
        else await expect(pending).resolves.toEqual(resource.providerModels);
        expect(reads).toBe(1);
      } finally { await worker.cleanup(); }
    },
  );
  it('qualifies a runtime open with the locally admitted external Agent application', async () => {
    const worker = await createManagedRunLaunchFixture();
    try {
      const application = { agentTargetKey: worker.agentTargetKey,
        implementationIdentity: { pluginId: 'acme.managed-run', localId: 'gateway' },
        endpointTemplateId: 'responses', protocol: 'openai-responses' };
      const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
        id: 'resource', teamId: 'team', displayName: resourceDisplayName, resourceRevision: 1,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
        sourcePresentation: { kind: 'connected_service', service: { pluginId: 'acme.managed-run', localId: 'accounts' } },
        providerModels: [{ application, descriptor: { id: 'gpt-5.5', name: 'GPT-5.5' }, sourceRevision: 'source-v1', availability: 'available',
          selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
            expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: worker.agentTargetKey, modelId: 'gpt-5.5' } }],
      });
      const seen: unknown[] = [];
      let current: typeof resource | null = resource;
      const siblings = Array.from({ length: 350 }, (_, index) => ({ ...resource, id: `sibling-${index}`,
        providerModels: resource.providerModels.map(model => ({ ...model,
          selection: { ...model.selection, resourceId: `sibling-${index}` } })) }));
      const selectedApplication = resource.providerModels[0]!.application;
      const read = (application?: typeof selectedApplication) => readSessionTeamCredentialProviderModels({
        lease: worker.lease, agentId: worker.agentId, agentTargetKey: worker.agentTargetKey,
        resourceId: 'resource', teamId: 'team', deliveryMode: 'brokered', signal: new AbortController().signal,
        ...(application ? { application } : {}),
        homeDomainAction: async request => {
          const input = TeamCredentialResourceReadInputV1Schema.parse(request.input);
          seen.push(input);
          // Model Home's paginated HTTP boundary; internal catalog/application logic stays real.
          const inventory = input.application ? [...siblings, ...(current ? [current] : [])] : [];
          const selected = 'resourceId' in input ? inventory.filter(row => row.id === input.resourceId) : inventory;
          const offset = Number(input.cursor ?? 0);
          return { resources: selected.slice(offset, offset + input.limit),
            nextCursor: offset + input.limit < selected.length ? String(offset + input.limit) : null };
        },
      });
      const rows = await read();
      expect(rows).toEqual(resource.providerModels);
      expect(seen).toMatchObject([{ teamId: 'team', application: {
        agentTargetKey: worker.agentTargetKey,
        implementationIdentity: { pluginId: 'acme.managed-run', localId: 'gateway' },
        endpointTemplateId: 'responses', protocol: 'openai-responses',
      } }]);
      current = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource, resourceRevision: 2,
        providerModels: resource.providerModels.map(model => ({ ...model,
          selection: { ...model.selection, expectedResourceRevision: 2 } })),
      });
      expect(await read(selectedApplication)).toEqual(current.providerModels);
      expect(seen).toHaveLength(2);
      expect(seen[1]).toMatchObject({ application: selectedApplication, resourceId: resource.id });
      await expect(read({ ...selectedApplication, endpointTemplateId: 'retired-endpoint' }))
        .rejects.toMatchObject({ code: 'provider_incompatible_with_agent' });
      expect(seen).toHaveLength(2);
      current = null;
      await expect(read(selectedApplication)).rejects.toMatchObject({
        code: 'session_team_credential_binding_rejected', reason: 'access_removed',
      });
      expect(seen).toHaveLength(3);
    } finally { await worker.cleanup(); }
  });
});
