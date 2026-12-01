import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { openDaemonSessionTeamCredentialProviderBinding } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { resolveProviderSourceFacts } from '@/providers/registry/sourceFacts';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { TeamCredentialResourceReadInputV1Schema, TeamCredentialResourceCatalogEntryV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { TeamCredentialResourceReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { readSessionTeamCredentialProviderModels } from './sessionTeamCredentialLaunch';
import { prepareSessionTeamCredentialLaunch } from '@/daemon/startup/prepareSessionTeamCredentialLaunch';
import { qualifySessionTeamCredentialProviderModels } from '@/providers/broker/sessionTeamCredentialProviderBinding';
import { PROVIDER_REASONING_EFFORT_LEVELS_V1 } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';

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
  it('carries Direct delivery through the real daemon composition before opening disclosed material', async () => {
    const controller = createPluginReloadController();
    const worker = await createManagedRunLaunchFixture({ controller });
    const source = resolveProviderSourceFacts(worker.record);
    const endpoint = source.endpointTemplates[0];
    if (!endpoint) throw new Error('Expected the real fixture Provider endpoint');
    const disclosureBoundary = new Error('Controlled Direct disclosure boundary reached');
    let disclosures = 0;
    let reads = 0;
    let readInput: unknown;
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
        direct: { sourceMemberKey: 'provider:source-member', sourceVersion: 'source-v1' },
      }],
    });
    // Home HTTP and Direct disclosure are genuine external boundaries. The
    // composition, lease, catalog transport and admission remain production code.
    const home = vi.spyOn(axios, 'request').mockImplementation(async request => {
      readInput = request.data;
      const input = TeamCredentialResourceReadInputV1Schema.parse(request.data);
      expect(input.application?.agentTargetKey).toBe(worker.agentTargetKey);
      reads++;
      return { status: 200, data: { resources: [resource], nextCursor: null } };
    });
    try {
      await expect(openDaemonSessionTeamCredentialProviderBinding({ sessionId: 'session', teamId: 'team',
        resourceId: 'resource', expectedResourceRevision: 1, deliveryMode: 'direct', agentId: worker.agentId,
        agentTargetKey: worker.agentTargetKey, modelId: 'model-a', signal: new AbortController().signal,
      }, { machineId: worker.machineId, accountId: 'recipient', serverId: 'home', serverHttpBaseUrl: 'https://home.test',
        credentials: { token: 'synthetic-recipient-token', encryption: null }, happyHomeDir: worker.happyHomeDir, controller,
        resolveTrustRoots: () => [], openTeamDirect: async () => { disclosures++; throw disclosureBoundary; },
      })).rejects.toBe(disclosureBoundary);
      expect(reads).toBe(1);
      expect(readInput).toMatchObject({ executionMachineId: worker.machineId });
      expect(disclosures).toBe(1);
    } finally { home.mockRestore(); await worker.cleanup(); }
  });
  it.each([
    { deliveryMode: 'direct', readiness: { kind: 'limit_reached', metric: 'inference_requests', resetsAtUtc: '2026-10-29T00:00:00.000Z' }, code: null },
    { deliveryMode: 'brokered', readiness: { kind: 'limit_reached', metric: 'inference_requests', resetsAtUtc: '2026-10-29T00:00:00.000Z' }, code: 'team_credential_usage_limit' },
    { deliveryMode: 'direct', readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' }, code: 'connected_service_credential_reconnect_required' },
    { deliveryMode: 'brokered', readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' }, code: 'connected_service_credential_reconnect_required' },
    { deliveryMode: 'direct', readiness: { kind: 'source_unavailable' }, code: 'source_unavailable' },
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
          homeDomainAction: async () => { reads++; return { resources: [resource], nextCursor: null }; },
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
