import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { RequestAuthHeadersV1Schema } from '@happier-dev/protocol/connect/connectedAccountRequestAuth';
import { scopeConnectedAccountPurposeBindingLease } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createExecutionRunConnectedServicesBridge } from '@/daemon/connectedServices/runs/executionRunMaterialization';
import { createExecutionRunConnectedServicesRunnerIdentityCapture } from '@/daemon/connectedServices/runs/runnerIdentity';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { readCurrentProcessStartTimeMs } from '@/daemon/processIdentity';
import { resolveConnectedServiceAuthForSpawn } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions, buildSpawnSessionOptionsFromRespawnDescriptorV1 } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { resolveSessionRuntimeSnapshot } from '@/daemon/sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { composeConnectedServiceTeamCredentialBindingIntents } from '../../../../ui/sources/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams';
import { projectTeamCredentialCatalogModels } from '../../../../server/sources/app/teams/credentials/catalogModels';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn, resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createRequesterTeamCredentialDirectMaterialClient } from '@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import { createTeamCredentialDirectMaterialRecipientFixture } from '@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialRecipient.testkit';
import { ApiClient } from '@/api/api';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { generateConnectedServiceMaterializationIdentityV1 } from '@/daemon/connectedServices/materialization/identity';
import { createConnectedAccountTeamCredentialSourceSnapshot } from '@/providers/broker/teamCredentialSourceSnapshot';
import { prepareTeamCredentialDirectMaterial } from '@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialProducer';
import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceReadInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { projectSessionRunnerLaunchAdmissionFailure, type SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { normalizeSessionTeamCredentialLaunch, readSessionTeamCredentialResourceCatalog, SessionTeamCredentialLaunchUnavailableError } from './sessionTeamCredentialLaunch';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { readSessionCreationTerminalSpawnErrorDetail } from '@/api/session/sessionCreationTerminalSpawnErrorDetail';
import { normalizeActionExecuteResult, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { projectSessionSpawnNewRefusalFailureV1, SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { ManagedCredentialDeliveryResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { projectTeamCredentialLaunchFailure } from './sessionTeamCredentialLaunchError';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { projectAgentProviderBrokerApplications, resolveManagedProviderBrokerPurpose } from '@/providers/broker/applicationProjection';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';

const target = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' });
const selection = { source: 'team_resource', resourceId: 'resource-a', deliveryMode: 'brokered' } as const;
const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
  id: 'resource-a', teamId: 'team-a', displayName: projectPrivateLabelForRecipientV1({
    stored: sealPrivateLabelV1({ mode: 'plain', binding: teamCredentialDisplayNamePrivateLabelBindingV1('resource-a'), value: 'Shared Pool' }),
    recipientAccountId: 'recipient',
  }), resourceRevision: 7,
  readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
  directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
  connectedServiceSelections: [selection],
  sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
  providerModels: [{
    selection: { kind: 'team_credential_provider_model', resourceId: 'resource-a', teamId: 'team-a',
      expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey: target, modelId: 'gpt-6-luna' },
    descriptor: { id: 'gpt-6-luna', name: 'GPT-6 Luna' }, sourceRevision: 'source-7', availability: 'available',
    application: { agentTargetKey: target, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
      endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
  }],
});
const options = {
  directory: '/tmp/team-launch',
  modelSelection: { v: 1, ref: { agentTargetKey: target, providerConnectionId: null, modelId: 'gpt-6-luna' }, updatedAt: 1 },
  connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': selection } },
} satisfies SpawnSessionOptions;
const applications = resource.providerModels.map(entry => entry.application);

describe('Session Team launch composition', () => {
  it.each(['codex', 'pi', 'opencode'] as const)('uses the offered OpenAI model for a brokered service on %s', async agentId => {
    const contributions = readCurrentContributionRegistry();
    const agent = contributions.agentDefinitionsById.get(agentId);
    if (!agent?.identity || !agent.definition.providerRequirements) throw new Error('Agent has no Provider requirements');
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: agent.identity });
    const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
    const application = projectAgentProviderBrokerApplications({ registry: contributions, agentTargetKey,
      acceptedProtocols: agent.definition.providerRequirements.acceptsProtocols }).find(candidate =>
      candidate.implementationIdentity.pluginId === 'happier.provider.openai' && candidate.protocol === 'openai-responses');
    if (!application) throw new Error('Agent has no OpenAI broker application');
    const modelId = 'gpt-6-luna';
    const offer = TeamCredentialResourceCatalogEntryV1Schema.parse({
      ...resource, sourcePresentation: { kind: 'connected_service', service },
      providerModels: [{ ...resource.providerModels[0], application, descriptor: { id: modelId, name: modelId },
        selection: { ...resource.providerModels[0]!.selection, agentTargetKey, modelId } }],
    });
    const normalize = (offers: typeof offer[], requestedModel?: string, supportedApplications = [application],
      registry: Parameters<typeof normalizeSessionTeamCredentialLaunch>[0]['contributions'] = contributions) =>
      normalizeSessionTeamCredentialLaunch({
        agentId, agentTargetKey, contributions: registry, applications: supportedApplications,
        options: { directory: '/tmp/team-openai',
          connectedServices: { v: 2, bindingsByServiceId: { 'happier.voice.openai/openai': selection } },
          ...(requestedModel ? { modelSelection: SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1,
            ref: { source: 'native', agentTargetKey, modelId: requestedModel } }) } : {}),
        },
        readCatalog: async () => offers,
      });
    await expect(normalize([offer])).resolves.toMatchObject({ teamModelRow: offer.providerModels[0] });
    const first = offer.providerModels[0]!;
    const secondModel = 'catalog/gpt-5.4-mini';
    const second = { ...first, descriptor: { id: secondModel, name: secondModel },
      selection: { ...first.selection, modelId: secondModel } };
    const twoModels = [{ ...offer, providerModels: [first, second] }];
    await expect(normalize(twoModels)).rejects.toMatchObject({ code: 'team_credential_model_selection_required' });
    await expect(normalize(twoModels, secondModel))
      .resolves.toMatchObject({ teamModelRow: second });
    if (agentId === 'pi') {
      const nativeModelId = 'openai-codex/gpt-5.3-codex';
      const normalized = await normalize([], nativeModelId);
      expect(normalized).toMatchObject({
        teamModelRow: null, options: { modelSelection: { v: 2, ref: { source: 'native', modelId: nativeModelId } } },
      });
      expect(normalized.options.connectedServices).toEqual({ v: 2, bindingsByServiceId: {} });
      await expect(normalize([], 'openai/gpt-6-luna')).rejects.toMatchObject({ reason: 'access_removed' });
      const richDefinition = agent.richDefinition;
      const connectedAccounts = richDefinition?.definition.connectedAccounts;
      if (!richDefinition || !connectedAccounts) throw new Error('Pi has no declared Connected Accounts');
      const { definition } = richDefinition;
      const agentDefinitionsById = new Map(contributions.agentDefinitionsById).set(agentId, { ...agent,
        richDefinition: { ...richDefinition, definition: { ...definition,
          connectedAccounts: [...connectedAccounts, { purpose: 'fixture-integration', service,
            credentialKinds: ['token'], materializationKinds: ['environment'] }],
        } },
      });
      await expect(normalize([], nativeModelId, [application], { ...contributions, agentDefinitionsById }))
        .rejects.toMatchObject({ reason: 'access_removed' });
    }
    await expect(normalize([offer], 'not-offered')).rejects.toMatchObject({ code: 'provider_model_not_found' });
    await expect(normalize([offer], undefined, [])).rejects.toMatchObject({ code: 'provider_incompatible_with_agent' });
    await expect(normalize([])).rejects.toMatchObject({ reason: 'access_removed' });
  });

  it.each([
    ['pi', 'service'],
    ['pi', 'qualified'],
    ['opencode', 'service'],
    ['opencode', 'qualified'],
  ] as const)('admits a recipient %s launch from the brokered Muse %s input', async (agentId, inputKind) => {
    const contributions = readCurrentContributionRegistry();
    const agent = contributions.agentDefinitionsById.get(agentId);
    if (!agent?.definition.providerRequirements) throw new Error('Agent has no Provider requirements');
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: agent.identity });
    const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
    const application = projectAgentProviderBrokerApplications({ registry: contributions, agentTargetKey,
      acceptedProtocols: agent.definition.providerRequirements.acceptsProtocols }).find(candidate =>
      resolveManagedProviderBrokerPurpose({ registry: contributions, application: candidate, service })?.purpose === 'meta-upstream');
    if (!application) throw new Error('Agent has no Meta broker application');
    const modelId = 'muse-spark-1.2';
    const offer = TeamCredentialResourceCatalogEntryV1Schema.parse({
      ...resource, sourcePresentation: { kind: 'connected_service', service },
      providerModels: [{ ...resource.providerModels[0], application, descriptor: { id: modelId, name: modelId },
        selection: { ...resource.providerModels[0]!.selection, agentTargetKey, modelId } }],
    });
    const modelSelection = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey, modelId, providerConnectionId: null } };
    const intent = { v: 1 as const, teamId: offer.teamId, resourceId: offer.id,
      expectedResourceRevision: offer.resourceRevision, deliveryMode: 'brokered' as const };
    const normalize = (options: SpawnSessionOptions, visible = true) => normalizeSessionTeamCredentialLaunch({
      options, agentId, agentTargetKey, executionMachineId: 'recipient-machine', contributions, applications: [application],
      readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope,
        homeDomainAction: async request => ({
          resources: visible ? [offer] : [], nextCursor: null,
          ...(TeamCredentialResourceDiscoverInputV1Schema.safeParse(request.input).success ? { failures: [] } : {}),
        }),
      }),
    });
    const base = { directory: '/tmp/team-muse-broker', modelSelection };
    const control = await normalize({ ...base, teamCredentialBindings: [{ ...intent, slot: { kind: 'provider_model' },
      providerModelSelection: { agentTargetKey, modelId } }] });
    expect(control.teamModelRow).toEqual(offer.providerModels[0]);
    const requested: SpawnSessionOptions = inputKind === 'service'
      ? { ...base, connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.muse/muse-account': selection } } }
      : { ...base, teamCredentialBindings: [{ ...intent,
        slot: { kind: 'connected_service_purpose', purpose: { consumer: agent.identity, purpose: 'meta-inference' } } }] };
    const admitted = await normalize(requested);
    expect(admitted.teamModelRow).toEqual(control.teamModelRow);
    expect(admitted.options.modelSelection).toEqual(control.options.modelSelection);
    expect(admitted.options.teamCredentialBindings).toEqual(control.options.teamCredentialBindings);
    await expect(normalize(requested, false)).rejects.toMatchObject({
      code: 'session_team_credential_binding_rejected', reason: 'access_removed',
    });
  });

  it('retains the stopped borrower’s withdrawal when the account share is absent from Home discovery', async () => {
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: {
      source: 'team_resource', resourceId: resource.id, teamId: null, deliveryMode: 'direct',
      agentTargetKey: target, modelId: 'gpt-6-luna', expectedResourceRevision: 7,
    } });
    await expect(normalizeSessionTeamCredentialLaunch({
      options: { directory: '/tmp/team-launch', existingSessionId: 'stopped-session', modelSelection: selection },
      agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope,
        homeDomainAction: async request => {
          expect(TeamCredentialResourceDiscoverInputV1Schema.parse(request.input)).toMatchObject({
            resourceIds: [resource.id], includeAccountShares: true,
          });
          return { resources: [], nextCursor: null, failures: [] };
        },
      }),
    })).rejects.toMatchObject({ code: 'session_team_credential_binding_rejected', reason: 'access_removed' });
  });

  it('reports a withdrawn direct share when a new Session starts without the account share', async () => {
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: {
      source: 'team_resource', resourceId: resource.id, teamId: null, deliveryMode: 'direct',
      agentTargetKey: target, modelId: 'gpt-6-luna', expectedResourceRevision: 7,
    } });
    await expect(normalizeSessionTeamCredentialLaunch({
      options: { directory: '/tmp/team-launch', modelSelection: selection },
      agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope,
        homeDomainAction: async request => {
          expect(TeamCredentialResourceDiscoverInputV1Schema.parse(request.input)).toMatchObject({
            resourceIds: [resource.id], includeAccountShares: true,
          });
          return { resources: [], nextCursor: null, failures: [] };
        },
      }),
    })).rejects.toMatchObject({ code: 'session_team_credential_binding_rejected', reason: 'access_removed' });
  });

  it('reports a withdrawn direct purpose share when a new Session starts without the account share', async () => {
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'muse', sourceKind: 'built_in' });
    const directSelection = { ...selection, deliveryMode: 'direct' as const, disclosedMember: {
      service: { pluginId: 'happier.agent.muse', localId: 'muse-account' }, accountId: 'source-muse-account',
    } };
    await expect(normalizeSessionTeamCredentialLaunch({
      options: { directory: '/tmp/team-muse', connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.muse/muse-account': directSelection,
      } } },
      agentId: 'muse', agentTargetKey, contributions: readCurrentContributionRegistry(), applications: [],
      readCatalog: async () => [],
    })).rejects.toMatchObject({ code: 'session_team_credential_binding_rejected', reason: 'access_removed' });
  });

  it.each(['pi', 'codex', 'opencode'])('refuses a completed empty broker catalog through %s spawn admission', async agentId => {
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.' + agentId, localId: agentId } });
    const empty = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource, providerModels: [],
      ...(agentId === 'pi' ? { sourcePresentation: { kind: 'connected_service',
        service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } } } : {}),
    });
    const agentApplications = applications.map(application => ({ ...application, agentTargetKey }));
    const launchOptions: SpawnSessionOptions = { directory: '/tmp/empty-broker',
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId: 'muse-spark-1.2' } },
      ...(agentId === 'pi'
        ? { connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.muse/muse-account': selection } } }
        : { teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
          teamId: resource.teamId, expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered' }] }),
    };
    // Home Action is the transport boundary; catalog decoding, merging, admission
    // and strict public spawn failure projection all run unchanged.
    const error: unknown = await normalizeSessionTeamCredentialLaunch({ options: launchOptions, agentId, agentTargetKey,
      contributions: readCurrentContributionRegistry(), applications: agentApplications,
      readCatalog: () => readSessionTeamCredentialResourceCatalog({ applications: agentApplications, teamIds: [resource.teamId],
        homeDomainAction: async () => ({ resources: [empty], nextCursor: null }),
      }),
    }).catch(failure => failure);
    expect(error).toMatchObject({ code: 'broker_unavailable' });
    if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected typed broker refusal');
    expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error.code,
    }))).toMatchObject({ launchError: { code: 'broker_unavailable' } });
  });

  it.each([undefined, 'native-model'])('refuses a shared native source without a delivery application before model selection (%s)', async modelId => {
    const museTarget = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'muse', sourceKind: 'built_in' });
    const failure = await normalizeSessionTeamCredentialLaunch({
      options: { directory: '/tmp/team-muse', connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.muse/muse-account': selection,
      } }, ...(modelId ? { modelSelection: { v: 1, updatedAt: 1,
        ref: { agentTargetKey: museTarget, providerConnectionId: null, modelId } } } : {}) },
      agentId: 'muse', agentTargetKey: museTarget, contributions: readCurrentContributionRegistry(),
      applications: [], readCatalog: async () => [{ ...resource, providerModels: [],
        sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
      }],
    }).catch(error => error);
    expect(failure).toMatchObject({ code: 'provider_incompatible_with_agent', phase: 'agent_requirements' });
  });
  it.each([undefined, 'native-model'])('admits direct Muse purpose material without a Provider application (%s)', async modelId => {
    const museTarget = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'muse', sourceKind: 'built_in' });
    const directSelection = { ...selection, deliveryMode: 'direct' as const, disclosedMember: {
      service: { pluginId: 'happier.agent.muse', localId: 'muse-account' }, accountId: 'source-muse-account',
    } };
    const directResource = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      mayReceiveDirect: true, directMaterialState: 'current', connectedServiceSelections: [directSelection],
      providerModels: [], sourcePresentation: { kind: 'connected_service',
        service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
    });
    const launch = await normalizeSessionTeamCredentialLaunch({
      options: { directory: '/tmp/team-muse', connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.muse/muse-account': directSelection,
      } }, ...(modelId ? { modelSelection: { v: 1, updatedAt: 1,
        ref: { agentTargetKey: museTarget, providerConnectionId: null, modelId } } } : {}) },
      agentId: 'muse', agentTargetKey: museTarget, contributions: readCurrentContributionRegistry(),
      applications: [], readCatalog: async () => [directResource],
    });
    expect(launch.teamModelRow).toBeNull();
    expect(launch.options.teamCredentialBindings).toEqual([expect.objectContaining({
      slot: { kind: 'connected_service_purpose', purpose: {
        consumer: { pluginId: 'happier.agent.muse', localId: 'muse' }, purpose: 'muse-native',
      } }, resourceId: resource.id, teamId: resource.teamId, deliveryMode: 'direct',
    })]);
  });
  it('preserves a typed Team source without requiring a second binding carrier', async () => {
    const selected = { v: 2, updatedAt: 1, ref: { source: 'team_resource',
      ...resource.providerModels[0]!.selection } } as const;
    const { kind: _kind, ...ref } = selected.ref;
    const selectionV2 = { ...selected, ref };
    const launch = await normalizeSessionTeamCredentialLaunch({
      options: { directory: options.directory,
        modelSelection: selectionV2,
        sessionConfigOptionOverrides: { v: 1, updatedAt: 1,
          overrides: { reasoning_effort: { value: 'low', updatedAt: 1 } } } },
      agentId: 'codex', agentTargetKey: target, executionMachineId: 'worker',
      contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [resource],
    });
    expect(launch.teamModelRow).toEqual(resource.providerModels[0]);
    expect(launch.options).toMatchObject({
      modelSelection: selectionV2,
      teamCredentialBindings: [{ resourceId: resource.id, providerModelSelection: { modelId: selectionV2.ref.modelId } }],
      sessionConfigOptionOverrides: { overrides: { reasoning_effort: { value: 'low' } } },
    });
  });
  it.each([
    { source: 'native', agentTargetKey: target, modelId: 'native-model' },
    { source: 'account_provider_connection', agentTargetKey: target, modelId: 'personal-model', providerConnectionId: 'pc_personal' },
  ] as const)('preserves an explicit typed $source model against a stale Team binding', async ref => {
    const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 10, ref });
    const launch = await normalizeSessionTeamCredentialLaunch({ options: { ...options, modelSelection,
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: resource.teamId, expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered' }] },
      agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(),
      applications, readCatalog: async () => [resource],
    });
    expect(launch.options.modelSelection).toEqual(modelSelection);
    expect(launch.teamModelRow).toBeNull();
    expect(launch.options.teamCredentialBindings).toContainEqual({ v: 1, slot: { kind: 'provider_model' }, resourceId: null });
  });
  it.each([
    { kind: 'unknown', code: 'action_outcome_unknown' },
    { kind: 'refused', code: 'credential_unavailable' },
  ])('preserves an unknown native delivery outcome or definite refusal $code through runtime and strict spawn failures', ({ kind, code }) => {
    const outcome = ManagedCredentialDeliveryResultV1Schema.parse({ kind, code });
    const error = projectTeamCredentialLaunchFailure(outcome, 'binding', 'team_credential_provider_selection_not_current');
    expect(error.code).toBe(code);
    expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error }))
      .toMatchObject({ code });
    expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error.code,
    }))).toMatchObject({ launchError: { code } });
  });
  it('shows the Team policy refusal for a model excluded from a new Session', async () => {
    const modelId = 'excluded-model';
    const http = vi.spyOn(axios, 'request').mockResolvedValue({ status: 403, data: { error: 'model_not_allowed' } });
    try {
      const home = createAccountServerActionDeps({ token: 'synthetic-recipient-token',
        serverId: 'home', serverHttpBaseUrl: 'https://home.test' }).homeDomainAction;
      if (!home) throw new Error('Expected Home action transport');
      const error: unknown = await normalizeSessionTeamCredentialLaunch({
        options: { ...options, modelSelection: { ...options.modelSelection, ref: { ...options.modelSelection.ref, modelId } } },
        agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
        readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope, homeDomainAction: home }),
      }).catch(failure => failure);
      expect(http).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ brokerModel: { resourceId: resource.id, modelId } }),
      }));
      const result = projectSessionSpawnFailure({
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error instanceof Error ? error.message : error,
        errorDetail: readSessionCreationTerminalSpawnErrorDetail(error),
      });
      expect(result).toMatchObject({ code: 'session_team_credential_binding_rejected', reason: 'model_not_allowed' });
      expect(projectCliActionFailure({ errorCode: result.code, details: result }).message)
        .toBe("This share doesn't allow that model. Choose another one.");
    } finally { http.mockRestore(); }
  });

  it.each([
    { modelId: 'excluded-model', expectedCode: 'model_not_allowed', expectedMessage: "This share doesn't allow that model. Choose another one." },
    { modelId: 'absent-model', expectedCode: 'provider_model_not_found', expectedMessage: describeProviderRefusalV1(createProviderErrorV1('provider_model_not_found')) },
  ])('preserves the Direct model refusal $expectedCode through a new Session Action', async ({ modelId, expectedCode, expectedMessage }) => {
    const offered = resource.providerModels[0]!;
    const direct = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current', connectedServiceSelections: [],
      providerModels: [{ ...offered, selection: { ...offered.selection, deliveryMode: 'direct' },
        direct: { sourceMemberKey: 'source-member', sourceVersion: offered.sourceRevision } }],
    });
    const http = vi.spyOn(axios, 'request').mockImplementation(async ({ data }) => {
      const selection = TeamCredentialResourceReadInputV1Schema.parse(data);
      if (selection.resourceId === direct.id && selection.brokerModelId === 'excluded-model') {
        return { status: 403, data: { error: 'model_not_allowed' } };
      }
      return { status: 200, data: { resources: [direct], nextCursor: null } };
    });
    try {
      const home = createAccountServerActionDeps({ token: 'synthetic-recipient-token',
        serverId: 'home', serverHttpBaseUrl: 'https://home.test' }).homeDomainAction;
      if (!home) throw new Error('Expected Home action transport');
      const normalize = (pickedModel: string) => normalizeSessionTeamCredentialLaunch({
        options: { directory: options.directory, modelSelection: { v: 2, updatedAt: 1, ref: {
          source: 'team_resource', agentTargetKey: target, modelId: pickedModel, teamId: direct.teamId,
          resourceId: direct.id, expectedResourceRevision: direct.resourceRevision, deliveryMode: 'direct',
        } } },
        agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
        readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope, homeDomainAction: home }),
      });
      await expect(normalize(offered.selection.modelId)).resolves.toMatchObject({ teamModelRow: direct.providerModels[0] });
      const error: unknown = await normalize(modelId).catch(failure => failure);
      if (expectedCode === 'model_not_allowed') {
        const result = projectSessionSpawnFailure({
          errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error instanceof Error ? error.message : error,
          errorDetail: readSessionCreationTerminalSpawnErrorDetail(error),
        });
        expect(result).toMatchObject({ code: 'session_team_credential_binding_rejected', reason: expectedCode });
        expect(projectCliActionFailure({ errorCode: result.code, details: result }).message).toBe(expectedMessage);
      } else {
        expect(error).toBeInstanceOf(SessionTeamCredentialLaunchUnavailableError);
        if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw error;
        const failure = projectSessionRunnerLaunchAdmissionFailure({
          kind: 'launch_error', code: error.code, message: error.message, failureCause: error.failureCause,
        })!;
        expect(projectSessionSpawnFailure(failure)).toMatchObject({ launchError: { code: expectedCode, message: expectedMessage } });
      }
    } finally { http.mockRestore(); }
  });

  it('tells the recipient of a signed-out Direct share who needs to reconnect on a new CLI start', async () => {
    const code = 'connected_service_credential_reconnect_required';
    const signedOut = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      mayBroker: false, mayReceiveDirect: true, directMaterialState: 'preparing',
      deliveryPolicy: { preferredAllowedModes: ['direct'] }, allowedRoutes: ['direct'],
      connectedServiceSelections: [], providerModels: [],
      readiness: { kind: 'source_unavailable', reason: code }, recoveryAction: 'source_owner_action',
    });
    const http = vi.spyOn(axios, 'request').mockResolvedValue({
      status: 200, data: { resources: [signedOut], nextCursor: null },
    });
    try {
      const home = createAccountServerActionDeps({ token: 'synthetic-recipient-token',
        serverId: 'home', serverHttpBaseUrl: 'https://home.test' }).homeDomainAction;
      if (!home) throw new Error('Expected Home action transport');
      const error: unknown = await normalizeSessionTeamCredentialLaunch({
        options: { directory: options.directory, modelSelection: { v: 2, updatedAt: 1, ref: {
          source: 'team_resource', agentTargetKey: target, modelId: resource.providerModels[0]!.selection.modelId,
          teamId: signedOut.teamId, resourceId: signedOut.id, expectedResourceRevision: signedOut.resourceRevision, deliveryMode: 'direct',
        } } },
        agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
        readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope, homeDomainAction: home }),
      }).catch(failure => failure);
      if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected shared launch refusal', { cause: error });
      const failure = projectSessionRunnerLaunchAdmissionFailure({
        kind: 'launch_error', code: error.code, message: error.message, failureCause: error.failureCause,
      })!;
      const action = projectSessionSpawnNewRefusalFailureV1(projectSessionSpawnFailure(failure));
      expect(action.failureCause?.errorCode).toBe(code);
      expect(normalizeActionExecuteResult(action)).toMatchObject({
        ok: false, errorMessage: 'Connected account needs reconnect. Ask the person who shared this credential to fix it.',
      });
    } finally { http.mockRestore(); }
  });

  it('carries the selected model refusal when the Home also returns another requested resource', async () => {
    const http = vi.spyOn(axios, 'request').mockImplementation(async ({ data }) => {
      const selection = TeamCredentialResourceDiscoverInputV1Schema.parse(data);
      expect(selection.brokerModel).toEqual({ resourceId: resource.id, modelId: 'excluded-model' });
      return { status: 200, data: { resources: [{ ...resource, id: 'other-resource' }], nextCursor: null,
        failures: [{ teamId: resource.teamId, error: 'model_not_allowed' }] } };
    });
    try {
      const home = createAccountServerActionDeps({ token: 'synthetic-recipient-token',
        serverId: 'home', serverHttpBaseUrl: 'https://home.test' }).homeDomainAction;
      if (!home) throw new Error('Expected Home action transport');
      const error: unknown = await readSessionTeamCredentialResourceCatalog({
        homeDomainAction: home, resourceIds: [resource.id, 'other-resource'], applications: [applications[0]!],
        brokerModel: { resourceId: resource.id, modelId: 'excluded-model' },
      }).catch(failure => failure);
      expect(readSessionCreationTerminalSpawnErrorDetail(error)).toMatchObject({
        kind: 'session_creation_team_credential_refused', reason: 'model_not_allowed',
      });
    } finally { http.mockRestore(); }
  });

  it('says the lender’s model list could not be read when Home carries that typed projection failure', async () => {
    const http = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { resources: [{
      ...resource, providerModels: [], readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' },
      deliveryUnavailableReason: 'provider_catalog_unavailable', recoveryAction: 'retry',
    }], nextCursor: null } });
    try {
      const home = createAccountServerActionDeps({ token: 'synthetic-recipient-token',
        serverId: 'home', serverHttpBaseUrl: 'https://home.test' }).homeDomainAction;
      if (!home) throw new Error('Expected Home action transport');
      const error: unknown = await normalizeSessionTeamCredentialLaunch({ options,
        agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
        readCatalog: () => readSessionTeamCredentialResourceCatalog({ applications, teamIds: [resource.teamId], homeDomainAction: home }),
      }).catch(failure => failure);
      if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected source catalog failure');
      expect(projectSessionSpawnFailure({
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error.message,
        errorDetail: { kind: 'launch_error', code: error.code, message: error.message, failureCause: error.failureCause },
      })).toMatchObject({ launchError: { code: 'provider_catalog_unavailable',
        message: 'Couldn’t list models on this machine.',
      } });
    } finally { http.mockRestore(); }
  });

  it('keeps a storage-backed Home 500 retryable through the real HTTP catalog and public spawn projection', async () => {
    // HTTP is the boundary. The Home adapter, catalog parsing, launch owner
    // and public result projection stay real; no database is opened.
    const http = vi.spyOn(axios, 'request').mockResolvedValue({ status: 500,
      data: { statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' } });
    try {
      const home = createAccountServerActionDeps({ token: 'synthetic-recipient-token',
        serverId: 'home', serverHttpBaseUrl: 'https://home.test' }).homeDomainAction;
      if (!home) throw new Error('Expected Home action transport');
      const error: unknown = await normalizeSessionTeamCredentialLaunch({ options,
        agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
        readCatalog: () => readSessionTeamCredentialResourceCatalog({ applications, teamIds: [resource.teamId], homeDomainAction: home }),
      }).catch(failure => failure);
      expect(error).toMatchObject({ code: 'provider_catalog_unavailable', phase: 'resource_catalog' });
      if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected Home catalog failure');
      expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error.message,
        errorDetail: { kind: 'launch_error', code: error.code, message: error.message, failureCause: error.failureCause },
      }))).toMatchObject({ retryable: true, launchError: { code: 'provider_catalog_unavailable',
        failureCause: { actionCause: { phase: 'providers.team_credential.resource_catalog', httpStatus: 500 } },
      } });
      expect(http).toHaveBeenCalledTimes(1);
    } finally { http.mockRestore(); }
  });

  it('carries the picked Direct effort and observed option through an ordinary fresh launch', async () => {
    const offered = resource.providerModels[0]!;
    const direct = { ...offered, selection: { ...offered.selection, deliveryMode: 'direct' as const },
      direct: { sourceMemberKey: 'source-member', sourceVersion: offered.sourceRevision } };
    const reasoning = { thinkingControl: 'reasoning-enabled' as const,
      option: { id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'on',
        options: [{ value: 'off', name: 'Off' }, { value: 'on', name: 'On' }] } };
    const model = { agentTargetKey: target, modelId: direct.selection.modelId };
    const ref = { source: 'team_resource' as const, ...model, teamId: resource.teamId, resourceId: resource.id,
      expectedResourceRevision: resource.resourceRevision, deliveryMode: 'direct' as const };
    const intent = { v: 1 as const, slot: { kind: 'provider_model' as const }, teamId: ref.teamId,
      resourceId: ref.resourceId, expectedResourceRevision: ref.expectedResourceRevision, deliveryMode: ref.deliveryMode,
      providerModelSelection: { ...model, reasoning, requestedReasoningEffort: 'off' } };
    const result = await normalizeSessionTeamCredentialLaunch({
      options: { directory: options.directory, modelSelection: { v: 2, updatedAt: 1, ref }, teamCredentialBindings: [intent] },
      agentId: 'codex', agentTargetKey: target, executionMachineId: 'worker', contributions: readCurrentContributionRegistry(),
      applications, readCatalog: async () => [{ ...resource, mayReceiveDirect: true, providerModels: [direct] }],
    });
    expect(result.options.teamCredentialBindings?.[0]).toMatchObject({ providerModelSelection: {
      ...model, application: direct.application, executionMachineId: 'worker', reasoning, requestedReasoningEffort: 'off',
    } });
  });

  it('chooses the custodian ordered usable Provider delivery for a fresh implicit model source', async () => {
    const brokered = resource.providerModels[0]!;
    const direct = { ...brokered, selection: { ...brokered.selection, deliveryMode: 'direct' as const },
      direct: { sourceMemberKey: 'source-member', sourceVersion: brokered.sourceRevision } };
    const allowedRoutes: Array<'direct' | 'brokered'> = ['direct', 'brokered'];
    const ordered = Object.assign({}, resource, { mayReceiveDirect: true,
      deliveryPolicy: { preferredAllowedModes: allowedRoutes }, allowedRoutes, providerModels: [brokered, direct] });
    const result = await normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      executionMachineId: 'worker', contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [ordered] });
    expect(result.teamModelRow?.selection.deliveryMode).toBe('direct');
    expect(result.options.teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model'))
      .toMatchObject({ resourceId: resource.id, deliveryMode: 'direct', providerModelSelection: {
        agentTargetKey: target, modelId: direct.selection.modelId, application: direct.application, executionMachineId: 'worker',
      } });
    await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      executionMachineId: 'worker', contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [{ ...resource, providerModels: [direct] }],
    })).rejects.toMatchObject({ code: 'provider_model_not_found' });
  });

  it('asks for a model of the shared account when its sharing rules offer none by themselves, and starts the one picked', async () => {
    const directOnly = { ...resource, deliveryPolicy: { preferredAllowedModes: ['direct' as const] }, allowedRoutes: ['direct' as const] };
    const launch = (picked: boolean) => normalizeSessionTeamCredentialLaunch({ options: { ...options, ...(picked ? {
      teamCredentialBindings: [{ v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: resource.id, teamId: resource.teamId,
        expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered' as const }] } : {}) },
      agentId: 'codex', agentTargetKey: target, executionMachineId: 'worker', contributions: readCurrentContributionRegistry(),
      applications, readCatalog: async () => [directOnly] });
    await expect(launch(false)).rejects.toMatchObject({ code: 'team_credential_model_selection_required', phase: 'model_selection' });
    await expect(launch(true)).resolves.toMatchObject({ teamModelRow: resource.providerModels[0] });
  });

  it('preserves the exact Machine native unavailability when Home cannot admit any model row', async () => {
    const unavailable = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      deliveryPolicy: { preferredAllowedModes: ['vendor-native'] }, allowedRoutes: ['vendor-native'],
      providerModels: [], readiness: { kind: 'source_unavailable' }, deliveryUnavailableReason: 'provider_credential_transport_unavailable',
    });
    await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      executionMachineId: 'worker', contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [unavailable],
    })).rejects.toMatchObject({ code: 'provider_credential_transport_unavailable' });
  });

  it('preserves Home source-owner readiness through the public Session launch failure', async () => {
    const unavailable = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource, providerModels: [],
      readiness: { kind: 'source_unavailable' }, recoveryAction: 'source_owner_action',
    });
    const error: unknown = await normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications,
      readCatalog: () => readSessionTeamCredentialResourceCatalog({ applications, teamIds: [resource.teamId],
        homeDomainAction: async () => ({ resources: [unavailable], nextCursor: null }),
      }),
    }).catch(failure => failure);
    expect(error).toMatchObject({ code: 'source_unavailable' });
    if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected typed source refusal');
    expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error.code,
    }))).toMatchObject({ launchError: { code: 'source_unavailable' } });
  });

  it('retains the exact canonical native row rather than reselecting an unusable row of the same mode', async () => {
    const native = { ...resource.providerModels[0]!,
      selection: { ...resource.providerModels[0]!.selection, deliveryMode: 'vendor-native' as const },
      nativeSource: { providerTicket: 't'.repeat(43) },
      compatibility: { confirmed: true, compatibilityFingerprint: `compatibility:v1:${'a'.repeat(64)}`,
        result: { status: 'verified' as const, selectedProtocol: 'openai-responses' as const,
          evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-20' } } } };
    const { nativeSource: _missingTicket, ...unusable } = native;
    const ordered = { ...resource, deliveryPolicy: { preferredAllowedModes: ['vendor-native' as const, 'brokered' as const] },
      allowedRoutes: ['vendor-native' as const, 'brokered' as const], providerModels: [unusable, native, ...resource.providerModels] };
    const result = await normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      executionMachineId: 'worker', contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [ordered] });
    expect(result.teamModelRow).toEqual(native);
    expect(result.options.teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model'))
      .toMatchObject({ deliveryMode: 'vendor-native', providerModelSelection: { application: native.application,
        executionMachineId: 'worker', nativeSource: { sourceRevision: native.sourceRevision, providerTicket: native.nativeSource.providerTicket } } });
  });

  it('retains update-required readiness through an explicit launch and its strict Action outcome', async () => {
    const unavailable = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      readiness: { kind: 'update_required' }, providerModels: [], connectedServiceSelections: [],
    });
    let reads = 0;
    const error = await normalizeSessionTeamCredentialLaunch({ options: { ...options, connectedServices: undefined,
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: resource.teamId, expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered' }],
    }, agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: () => readSessionTeamCredentialResourceCatalog({ applications, teamIds: [resource.teamId],
        homeDomainAction: async () => { reads++; return { resources: [unavailable], nextCursor: null }; },
      }),
    }).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'update_required', phase: 'readiness' });
    expect(reads).toBe(1);
    if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected readiness refusal');
    expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: error.code,
    }))).toMatchObject({ launchError: { code: 'update_required' } });
  });
  it('requires an exact model for a Direct Team launch with only a resource binding', async () => {
    let reads = 0;
    const error = await normalizeSessionTeamCredentialLaunch({
      options: { ...options, modelSelection: undefined, teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' },
        resourceId: resource.id, teamId: resource.teamId, expectedResourceRevision: resource.resourceRevision, deliveryMode: 'direct' }] },
      agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => { reads++; return [resource]; },
    }).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'team_credential_model_selection_required', phase: 'model_selection' });
    expect(reads).toBe(1);
    if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected Team launch refusal');
    expect(projectSessionSpawnFailure({ errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: error.code,
    })).toMatchObject({ retryable: false, launchError: { code: 'team_credential_model_selection_required' } });
    const selected = await normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [resource] });
    expect(selected.teamModelRow?.selection.modelId).toBe(options.modelSelection?.ref.modelId);
  });

  it.each(['resource_forbidden', 'provider_catalog_unavailable', 'connected_service_credential_reconnect_required'])(
    'preserves the Home %s refusal through catalog and strict spawn projection', async code => {
      let reads = 0;
      const error = await normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
        contributions: readCurrentContributionRegistry(), applications,
        readCatalog: () => readSessionTeamCredentialResourceCatalog({ applications, teamIds: [resource.teamId],
          homeDomainAction: async () => { reads++; return { ok: false, error: { code } }; },
        }),
      }).catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code, phase: 'resource_catalog' });
      expect(reads).toBe(1);
      if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Expected Team launch refusal');
      expect(projectSessionSpawnFailure({ errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: error.code,
      })).toMatchObject({ launchError: { code } });
    },
  );

  it('preserves withdrawal of an exact Team selection as a typed spawn refusal', async () => {
    const refused = await normalizeSessionTeamCredentialLaunch({
      options: { ...options, connectedServices: undefined, teamCredentialBindings: [{
        v: 1, slot: { kind: 'provider_model' }, teamId: resource.teamId, resourceId: resource.id,
        expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered',
      }] },
      agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope, homeDomainAction: async request => {
        expect(TeamCredentialResourceReadInputV1Schema.parse(request.input)).toMatchObject({
          teamId: resource.teamId, resourceId: resource.id,
        });
        return { ok: false, errorCode: 'not_found_or_not_visible', error: 'not_found_or_not_visible',
          details: { error: 'not_found_or_not_visible' } };
      } }),
    }).catch((error: unknown) => error);
    const { readSessionCreationTerminalSpawnErrorDetail } = await import('@/api/session/sessionCreationTerminalSpawnErrorDetail');
    const result = projectSessionSpawnFailure({ errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'The selected Team credential is unavailable', errorDetail: readSessionCreationTerminalSpawnErrorDetail(refused) });
    expect(SessionSpawnNewResultV1Schema.parse(result)).toMatchObject({
      type: 'error', code: 'session_team_credential_binding_rejected', reason: 'access_removed',
    });
  });

  it('distinguishes an invalid catalog page from a resource revision changing between applications', async () => {
    await expect(readSessionTeamCredentialResourceCatalog({ applications, teamIds: [resource.teamId],
      homeDomainAction: async () => ({ resources: 'invalid' }),
    })).rejects.toMatchObject({ code: 'provider_rpc_response_invalid', phase: 'resource_catalog' });
    let reads = 0;
    await expect(readSessionTeamCredentialResourceCatalog({ applications: [...applications, ...applications], teamIds: [resource.teamId],
      homeDomainAction: async () => ({ resources: [{ ...resource, resourceRevision: ++reads }], nextCursor: null }),
    })).rejects.toMatchObject({ code: 'resource_changed', phase: 'catalog_revision' });
  });

  it.each(['unsupported_action', 'invalid_resource_input'])('surfaces a refused Team offer batch (%s) after one Home request', async error => {
    const [firstApplication] = applications;
    const secondApplication = { ...firstApplication!, endpointTemplateId: 'other-responses' };
    const homeDomainAction = vi.fn(async (request: { input: unknown }) => {
      expect(TeamCredentialResourceDiscoverInputV1Schema.parse(request.input)).toMatchObject({
        teamIds: [resource.teamId], resourceIds: [resource.id], applications: [firstApplication, secondApplication],
      });
      return { ok: false, errorCode: error, error };
    });

    await expect(readSessionTeamCredentialResourceCatalog({
      homeDomainAction, applications: [firstApplication!, secondApplication], teamIds: [resource.teamId], resourceId: resource.id,
    })).rejects.toMatchObject({ code: 'provider_catalog_unavailable', phase: 'resource_catalog', failureCause: { actionCause: { errorCode: error } } });
    expect(homeDomainAction).toHaveBeenCalledTimes(1);
  });

  it('refuses malformed supplied Connected Account bindings through the typed launch refusal', async () => {
    await expect(normalizeSessionTeamCredentialLaunch({ options: { ...options, connectedServices: { v: 99 } },
      agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => { throw new Error('Unexpected Team catalog read'); },
    })).rejects.toBeInstanceOf(SessionTeamCredentialLaunchUnavailableError);
  });

  it('uses one Home batch for an Account in 50 Teams and preserves Team order', async () => {
    const teamIds = Array.from({ length: 50 }, (_, index) => `team-${index + 1}`);
    const requests: Array<unknown> = [];
    const result = readSessionTeamCredentialResourceCatalog({
      applications: [], teamIds,
      homeDomainAction: async request => {
        requests.push(request.input);
        const input = TeamCredentialResourceDiscoverInputV1Schema.parse(request.input);
        return {
          resources: input.teamIds.map(teamId => ({ ...resource, teamId, id: `${teamId}-resource` })),
          nextCursor: null,
          failures: [],
        };
      },
    });

    await expect(result).resolves.toMatchObject(
      teamIds.map(teamId => ({ teamId, id: `${teamId}-resource` })),
    );
    expect(requests).toHaveLength(1);
    expect(TeamCredentialResourceDiscoverInputV1Schema.parse(requests[0])).toMatchObject({ teamIds });
  });

  it('sends the exact application through the shared strict catalog transport and refuses failed reads', async () => {
    const application = resource.providerModels[0]!.application;
    const resources = await readSessionTeamCredentialResourceCatalog({ applications: [application], teamIds: ['team-a'],
      homeDomainAction: async request => {
        const consumed = TeamCredentialResourceReadInputV1Schema.parse(request.input);
        expect(consumed).toMatchObject({ teamId: 'team-a', application });
        return { resources: [resource], nextCursor: null };
      } });
    expect(resources.flatMap(entry => entry.providerModels)).toEqual(resource.providerModels);
    await expect(readSessionTeamCredentialResourceCatalog({ applications: [application], teamIds: ['team-a'],
      homeDomainAction: async () => ({ error: 'resource_forbidden' }),
    })).rejects.toMatchObject({ code: 'resource_forbidden', phase: 'resource_catalog' });
  });

  it.each([true, false])('asks Home for the chosen model on a shared broker offer (known Team: %s)', async knownTeam => {
    const row = resource.providerModels[0]!;
    const activeRow = { ...row, selection: { ...row.selection, modelId: 'standin-active' },
      descriptor: { ...row.descriptor, id: 'standin-active' } };
    const result = await normalizeSessionTeamCredentialLaunch({
      options: { ...options, connectedServices: undefined, teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' },
        resourceId: resource.id, ...(knownTeam ? { teamId: resource.teamId } : {}), expectedResourceRevision: 7, deliveryMode: 'brokered' }] },
      agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: scope => readSessionTeamCredentialResourceCatalog({ ...scope, homeDomainAction: async request => {
        const model = knownTeam ? TeamCredentialResourceReadInputV1Schema.parse(request.input).brokerModelId
          : TeamCredentialResourceDiscoverInputV1Schema.parse(request.input).brokerModel?.modelId;
        return { resources: [{ ...resource, providerModels: model === row.selection.modelId ? [row] : [activeRow] }],
          nextCursor: null, ...(knownTeam ? {} : { failures: [] }) };
      } }),
    });
    expect(result.teamModelRow).toEqual(row);
  });

  it('normalizes service-only Team intent and the effective model before strict binding admission', async () => {
    const result = await normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [resource] });
    const bindings = SessionTeamCredentialBindingIntentsV1Schema.parse(result.options.teamCredentialBindings);
    expect(bindings).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: { kind: 'provider_model' }, resourceId: 'resource-a', teamId: 'team-a',
        expectedResourceRevision: 7, deliveryMode: 'brokered' }),
      expect.objectContaining({ slot: expect.objectContaining({ kind: 'connected_service_purpose' }),
        resourceId: 'resource-a', expectedResourceRevision: 7 }),
    ]));
    expect(result.options.modelSelection).toMatchObject({ v: 2, updatedAt: 1,
      ref: { source: 'team_resource', resourceId: resource.id, teamId: resource.teamId,
        expectedResourceRevision: resource.resourceRevision, agentTargetKey: target, modelId: 'gpt-6-luna' } });
    expect(result.teamModelRow).toEqual(resource.providerModels[0]);
  });

  it('refuses an unavailable model instead of using native or personal authentication', async () => {
    await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [{ ...resource, providerModels: [] }] })).rejects.toMatchObject({ code: 'provider_model_not_found' });
  });

  it('distinguishes a present refused row without a reason from a genuinely absent model', async () => {
    const refused = { ...resource.providerModels[0]!, availability: 'policy_denied' as const };
    await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [{ ...resource, providerModels: [refused] }],
    })).rejects.toMatchObject({ code: 'team_credential_provider_selection_not_current', phase: 'model_catalog' });
    await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [{ ...resource, providerModels: [{ ...refused,
        deliveryUnavailableReason: 'provider_compatibility_unverified',
        selection: { ...refused.selection, modelId: 'another-model' },
        descriptor: { id: 'another-model', name: 'Another model' },
      }] }],
    })).rejects.toMatchObject({ code: 'provider_model_not_found', phase: 'model_catalog' });
  });

  it.each([false, true])('names an exhausted allowance for an exact Team selection (explicit=%s)', async explicit => {
    const exhausted = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      readiness: { kind: 'limit_reached', metric: 'inference_requests', resetsAtUtc: '2026-10-26T00:00:00.000Z' },
      usageLimit: { metric: 'inference_requests', remaining: '0', resetsAtUtc: '2026-10-26T00:00:00.000Z' },
      recoveryAction: 'retry', providerModels: [],
    });
    let reads = 0;
    await expect(normalizeSessionTeamCredentialLaunch({ options: { ...options,
      ...(explicit ? { connectedServices: undefined, teamCredentialBindings: [{ v: 1 as const,
        slot: { kind: 'provider_model' as const }, resourceId: resource.id, teamId: resource.teamId,
        expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered' as const }] } : {}),
    }, agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => { reads++; return [exhausted]; },
    })).rejects.toMatchObject({ code: 'team_credential_usage_limit', details: { v: 1, source: 'team_credential' } });
    expect(reads).toBe(1);
  });

  it.each([false, true])('preserves an unavailable source through catalog transport and launch (explicit=%s)', async explicit => {
    const unavailable = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' },
      recoveryAction: 'retry', providerModels: [], connectedServiceSelections: [],
    });
    let reads = 0;
    const error = await normalizeSessionTeamCredentialLaunch({ options: { ...options,
      ...(explicit ? { connectedServices: undefined, teamCredentialBindings: [{ v: 1 as const,
        slot: { kind: 'provider_model' as const }, resourceId: resource.id, teamId: resource.teamId,
        expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered' as const }] } : {}),
    }, agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: () => readSessionTeamCredentialResourceCatalog({ applications, teamIds: [resource.teamId],
        homeDomainAction: async () => { reads++; return { resources: [unavailable], nextCursor: null }; },
      }),
    }).catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'broker_unavailable', details: { v: 1, source: 'team_credential' } });
    expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error }))
      .toMatchObject({ source: 'team_credential', code: 'broker_unavailable' });
    if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw new Error('Missing launch refusal');
    expect(projectSessionSpawnFailure({ errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: error.code,
    })).toMatchObject({ type: 'error', retryable: true, launchError: { message: 'broker_unavailable' } });
    expect(reads).toBe(1);
  });

  it.each([
    ['its owner by name', 'Shared Pool', 'Ada', 'The key of Shared Pool can’t be read right now. Try again, or ask Ada.'],
    ['nobody by name', 'Shared Pool', null, 'The key of Shared Pool can’t be read right now. Try again, or ask the person who shares it.'],
    ['no connection it cannot name', null, 'Ada', describeProviderRefusalV1(createProviderErrorV1('provider_secret_unavailable'))],
  ])('names the shared connection whose key could not be read, and %s', async (_name, connectionName, sourceOwnerDisplayName, message) => {
    const error = await normalizeSessionTeamCredentialLaunch({ options: { ...options, connectedServices: undefined,
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: resource.teamId, expectedResourceRevision: resource.resourceRevision, deliveryMode: 'brokered' }],
    }, agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readConnectionName: async () => connectionName,
      readCatalog: async () => [{ ...resource, sourceOwnerDisplayName, providerModels: [], deliveryUnavailableReason: 'provider_secret_unavailable',
        readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' }, recoveryAction: 'retry',
      }],
    }).catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'provider_secret_unavailable', phase: 'readiness', message });
  });

  it('refuses a stale brokered selection when the current source cannot project its models', async () => {
    await expect(normalizeSessionTeamCredentialLaunch({ options: { ...options, connectedServices: undefined,
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: resource.teamId, expectedResourceRevision: 6, deliveryMode: 'brokered' }],
    }, agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [{ ...resource, providerModels: [],
        readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' }, recoveryAction: 'retry',
      }],
    })).rejects.toMatchObject({ code: 'broker_unavailable', phase: 'readiness', failureCause: {
      actionCause: { phase: 'providers.team_credential.readiness', errorCode: 'broker_unavailable',
        nativeErrorReason: 'projection_unavailable', httpStatus: null },
    } });
  });

  it('enforces the current brokered allowance when the chosen revision is stale', async () => {
    await expect(normalizeSessionTeamCredentialLaunch({ options: { ...options, connectedServices: undefined,
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: resource.teamId, expectedResourceRevision: 6, deliveryMode: 'brokered' }],
    }, agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [{ ...resource,
        readiness: { kind: 'limit_reached', metric: 'inference_requests', resetsAtUtc: '2026-10-26T00:00:00.000Z' },
      }],
    })).rejects.toMatchObject({ code: 'team_credential_usage_limit', phase: 'readiness' });
  });

  it('does not apply a brokered allowance to an offered direct model route', async () => {
    const directResource = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
      mayReceiveDirect: true, directMaterialState: 'current',
      readiness: { kind: 'limit_reached' as const, metric: 'inference_requests' as const, resetsAtUtc: '2026-10-26T00:00:00.000Z' },
      providerModels: resource.providerModels.map(row => ({ ...row,
        selection: { ...row.selection, deliveryMode: 'direct' as const },
      })),
    });
    const result = await normalizeSessionTeamCredentialLaunch({ options: { ...options, connectedServices: undefined,
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: resource.teamId, expectedResourceRevision: resource.resourceRevision, deliveryMode: 'direct' }],
    }, agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => [directResource],
    });
    expect(result.teamModelRow?.selection.deliveryMode).toBe('direct');
  });

  it.each([true, false])('preserves an explicit Provider-model route and carries its admitted Team (Team supplied: %s)', async includesTeam => {
    const explicit = { ...options, teamCredentialBindings: [{ v: 1 as const, slot: { kind: 'provider_model' as const },
      resourceId: 'explicit-resource', ...(includesTeam ? { teamId: 'team-b' } : {}), expectedResourceRevision: 2, deliveryMode: 'brokered' as const }] };
    const explicitResource = { ...resource, id: 'explicit-resource', teamId: 'team-b', resourceRevision: 2,
      providerModels: resource.providerModels.map(row => ({ ...row, selection: { ...row.selection,
        resourceId: 'explicit-resource', teamId: 'team-b', expectedResourceRevision: 2 } })) };
    const result = await normalizeSessionTeamCredentialLaunch({ options: explicit, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [resource, explicitResource] });
    expect(result.options.teamCredentialBindings?.find(entry => entry.slot.kind === 'provider_model'))
      .toEqual({ ...explicit.teamCredentialBindings[0], teamId: 'team-b', providerModelSelection: {
        agentTargetKey: target, modelId: explicitResource.providerModels[0]!.selection.modelId,
      } });
    expect(result.teamModelRow?.selection.resourceId).toBe('explicit-resource');
  });

  it.each([
    { teamId: 'team-other', expectedResourceRevision: 7, deliveryMode: 'brokered' },
    { teamId: 'team-a', expectedResourceRevision: 8, deliveryMode: 'brokered' },
    { teamId: 'team-a', expectedResourceRevision: 6, deliveryMode: 'direct' },
    { teamId: 'team-a', expectedResourceRevision: 6, deliveryMode: 'vendor-native' },
  ] as const)('refuses a fresh explicit model binding with an invalid currentness witness (%j)', async witness => {
      await expect(normalizeSessionTeamCredentialLaunch({ options: { ...options, teamCredentialBindings: [{ v: 1,
        slot: { kind: 'provider_model' }, resourceId: resource.id, ...witness }] },
        agentId: 'codex', agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications,
        readCatalog: async () => [resource] })).rejects.toMatchObject({ code: 'resource_changed', phase: 'resource_selection' });
    },
  );

  it('uses current offered model facts on resume without treating an old binding revision as a new intent', async () => {
    const result = await normalizeSessionTeamCredentialLaunch({ options: { ...options, existingSessionId: 'session-a',
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
        teamId: resource.teamId, expectedResourceRevision: 6, deliveryMode: 'brokered' }] }, agentId: 'codex',
      agentTargetKey: target, contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [resource] });
    expect(result.teamModelRow).toEqual(resource.providerModels[0]);
    expect(result.options.teamCredentialBindings).toMatchObject([{ expectedResourceRevision: 7 }]);
  });

  it('refuses another Agent target before reading a Team source', async () => {
    await expect(normalizeSessionTeamCredentialLaunch({ options, agentId: 'codex',
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'acme.worker/assistant', sourceKind: 'built_in' }),
      contributions: readCurrentContributionRegistry(), applications,
      readCatalog: async () => { throw new Error('unexpected Team source read'); },
    })).rejects.toMatchObject({ code: 'provider_incompatible_with_agent', phase: 'agent_target' });
  });

  it('uses qualified external-Agent declarations and ignores an unrelated tool service for model routing', async () => {
    const agentId = 'acme.worker/assistant';
    const externalTarget = buildBackendTargetKeyV2({ kind: 'backend', backendId: agentId, sourceKind: 'built_in' });
    const contributions = { providersByContributionKey: readCurrentContributionRegistry().providersByContributionKey,
      agentDefinitionsById: new Map([[agentId, { identity: { pluginId: 'acme.worker', localId: 'assistant' },
        richDefinition: { definition: { connectedAccounts: [
          { purpose: 'inference', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, materializationKinds: ['files'] },
          { purpose: 'repository', service: { pluginId: 'acme.integration', localId: 'github' }, materializationKinds: ['httpHeaders'] },
        ] } } }]]) };
    const externalResource = { ...resource, providerModels: resource.providerModels.map(row => ({ ...row,
      selection: { ...row.selection, agentTargetKey: externalTarget },
      application: { ...row.application, agentTargetKey: externalTarget } })) };
    const externalOptions = { ...options, modelSelection: { ...options.modelSelection!,
      ref: { ...options.modelSelection!.ref, agentTargetKey: externalTarget } } };
    const result = await normalizeSessionTeamCredentialLaunch({ agentId, agentTargetKey: externalTarget, options: externalOptions, contributions,
      applications: externalResource.providerModels.map(row => row.application), readCatalog: async () => [externalResource] });
    expect(result.teamModelRow?.selection.agentTargetKey).toBe(externalTarget);
    expect(result.options.teamCredentialBindings).toContainEqual(expect.objectContaining({
      slot: { kind: 'connected_service_purpose', purpose: { consumer: { pluginId: 'acme.worker', localId: 'assistant' }, purpose: 'inference' } },
    }));

    const toolSelection = { ...selection, resourceId: 'github-resource' };
    const toolResource = { ...resource, id: 'github-resource', providerModels: [], connectedServiceSelections: [toolSelection],
      sourcePresentation: { kind: 'connected_service' as const, service: { pluginId: 'acme.integration', localId: 'github' } } };
    const tool = await normalizeSessionTeamCredentialLaunch({ agentId, agentTargetKey: externalTarget, contributions,
      options: { ...externalOptions, connectedServices: { v: 2, bindingsByServiceId: { 'acme.integration/github': toolSelection } } },
      applications: externalResource.providerModels.map(row => row.application), readCatalog: async () => [toolResource] });
    expect(tool.teamModelRow).toBeNull();
    expect(tool.options.teamCredentialBindings?.some(binding => binding.slot.kind === 'provider_model')).toBe(false);
    expect(tool.options.teamCredentialBindings).toContainEqual(expect.objectContaining({
      resourceId: 'github-resource', slot: expect.objectContaining({ kind: 'connected_service_purpose' }),
    }));
  });

  it.each(['native', 'personal', 'personal_with_stale_team_binding'] as const)('preserves an explicit %s model source over a service-derived route', async source => {
    const explicit: SpawnSessionOptions = { ...options,
      ...(source === 'native' ? { teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: null }] }
        : { modelSelection: { ...options.modelSelection!, ref: { ...options.modelSelection!.ref, providerConnectionId: ProviderConnectionIdSchema.parse('pc_personal') } } }),
      ...(source === 'personal_with_stale_team_binding' ? { teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' },
        resourceId: 'previous-resource', teamId: 'previous-team', expectedResourceRevision: 1, deliveryMode: 'brokered' }] } : {}),
    };
    const result = await normalizeSessionTeamCredentialLaunch({ options: explicit, agentId: 'codex', agentTargetKey: target,
      contributions: readCurrentContributionRegistry(), applications, readCatalog: async () => [resource] });
    expect(result.teamModelRow).toBeNull();
    expect(result.options.teamCredentialBindings?.find(entry => entry.slot.kind === 'provider_model'))
      .toEqual(source === 'personal' ? undefined : explicit.teamCredentialBindings?.[0]);
    expect(result.options.modelSelection).toEqual(explicit.modelSelection);
  });
});

// r1113d request shape: explicit Team purpose intent with no provider_model
// slot. Home catalog and daemon RPC are network boundaries; both internal
// catalog projectors, launch normalization and native preflight stay real.
describe('Direct Team purpose selection through Agent preflight', () => {
  // Fixture publication changes the active view; retain the admitted declaration
  // universe used to author all seven selections before publishing any fixture.
  const contributions = readCurrentContributionRegistry();
  it.each([
    ['copilot', 'happier.scm.forge.github', 'github-account', 'gpt-6-luna'],
    ['gemini', 'happier.agent.gemini', 'gemini-account', 'gemini-2.5-flash'],
    ['opencode', 'happier.agent.gemini', 'gemini-account', 'google/gemini-2.5-flash'],
    ['pi', 'happier.agent.gemini', 'gemini-account', 'google/gemini-2.5-flash'],
    ['opencode', 'happier.voice.openai', 'openai', 'openai/gpt-4.1-mini'],
    ['pi', 'happier.voice.openai', 'openai', 'openai/gpt-4.1-mini'],
    ['gemini', 'happier.agent.gemini', 'gemini-account', 'gemini-2.5-flash', 'plain'],
    ['gemini', 'happier.agent.gemini', 'gemini-account', 'gemini-2.5-flash', 'e2ee'],
    ['claude', 'happier.agent.claude', 'claude-subscription', undefined, 'plain'],
    ['claude', 'happier.agent.claude', 'claude-subscription', undefined, 'e2ee'],
    ['qwen', 'happier.voice.openai', 'openai', undefined],
    ['pi', 'happier.agent.codex', 'openai-codex', 'openai-codex/gpt-5.3-codex', null, 'plain', 'team'],
    ['pi', 'happier.agent.codex', 'openai-codex', 'openai-codex/gpt-5.3-codex', null, 'e2ee', 'person'],
    ['codex', 'happier.agent.codex', 'openai-codex', 'gpt-5.3-codex', null, 'plain', 'team'],
    ['codex', 'happier.agent.codex', 'openai-codex', 'gpt-5.3-codex', null, 'e2ee', 'person'],
  ] as const)('keeps %s %s/%s on direct purpose preflight (%s, %s, %s, %s)', async (agentId, pluginId, localId, modelId, reopenMode, mode, route) => {
    const recipientMode = mode ?? reopenMode ?? 'e2ee';
    const teamId = route === 'person' ? null : resource.teamId;
    const chatgpt = localId === 'openai-codex';
    const declarations = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId, contributions });
    const scope = declarations?.authorizedPurposes.find(scope => scope.serviceRefs.some(ref => ref.pluginId === pluginId && ref.localId === localId));
    if (!scope) throw new Error('Fixture service must be declared by the real Agent: ' + agentId + '/' + pluginId + '/' + localId);
    const service = { pluginId, localId };
    const directSelection = { source: 'team_resource' as const, resourceId: 'direct-resource', deliveryMode: 'direct' as const,
      disclosedMember: { service, accountId: 'source-account' } };
    const directResource = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource, teamId, id: 'direct-resource',
      mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current', providerModels: [],
      connectedServiceSelections: [directSelection], sourcePresentation: { kind: 'connected_service', service } });
    const teamCredentialBindings = composeConnectedServiceTeamCredentialBindingIntents({
      consumer: scope.purpose.consumer,
      declarations: [{ purpose: scope.purpose.purpose, service }],
      bindings: { v: 2, bindingsByServiceId: { [pluginId + '/' + localId]: directSelection } },
      resources: [directResource],
    });
    // Launch can infer omitted intents; require the UI's authored intent so that
    // inference cannot conceal a broken selection producer in this journey.
    expect(teamCredentialBindings).toEqual([expect.objectContaining({
      teamId: directResource.teamId, resourceId: directResource.id, deliveryMode: 'direct',
      slot: { kind: 'connected_service_purpose', purpose: scope.purpose },
    })]);
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: scope.purpose.consumer });
    const normalize = (options: SpawnSessionOptions) => normalizeSessionTeamCredentialLaunch({ agentId, agentTargetKey, contributions,
      applications: applications.map(application => ({ ...application, agentTargetKey })),
      options,
      readCatalog: () => readSessionTeamCredentialResourceCatalog({
        applications: applications.map(application => ({ ...application, agentTargetKey })),
        ...(teamId === null ? { resourceIds: [directResource.id] } : { teamIds: [teamId] }),
        homeDomainAction: async request => {
          if (teamId === null) {
            expect(TeamCredentialResourceDiscoverInputV1Schema.parse(request.input)).toMatchObject({
              includeAccountShares: true, resourceIds: [directResource.id],
            });
            return { resources: [directResource], failures: [], nextCursor: null };
          }
          const application = TeamCredentialResourceReadInputV1Schema.parse(request.input).application;
          if (!application) throw new Error('Application catalog required to reproduce the direct-purpose refusal');
          return await projectTeamCredentialCatalogModels({
            forwardRpcForUser: async () => ({ ok: false, error: 'projection_unavailable' }),
          }, { ok: true, page: { resources: [TeamCredentialResourceCatalogEntryV1Schema.parse(directResource)], nextCursor: null },
            brokerReadinessRequests: [], projectionRequests: [{ resourceId: directResource.id, teamId: directResource.teamId,
              resourceRevision: directResource.resourceRevision, custodianAccountId: 'custodian',
              brokerMachineId: null, brokerPoolId: null, source: TeamCredentialSourceBindingV1Schema.parse({ v: 1,
                kind: 'connected_account', credentialIncarnation: 'incarnation',
                target: { kind: 'account', account: { service, accountId: 'source-account' } } }),
              allowedModelIds: null, deliveryMode: 'direct', directMaterialReferences: [] }],
            brokerReadiness: { unavailable: new Map(), poolSnapshots: new Map(),
              presenceByAccount: new Map([['custodian', { state: 'known', machineIds: new Set(['machine']) }]]) },
          }, application);
        },
      }) });
    const launch = await normalize({ directory: '/tmp/direct-team-preflight',
        ...(modelId ? { modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId } } } : {}),
        connectedServices: { v: 2, bindingsByServiceId: { [pluginId + '/' + localId]: directSelection } },
        ...(!reopenMode ? { teamCredentialBindings } : {}) });
    expect(launch.teamModelRow).toBeNull();
    // An account chosen for the Agent also signs in the machine tools that declare its service.
    const admittedPurposes = declarations!.authorizedPurposes
      .filter(candidate => candidate.serviceRefs.some(ref => ref.pluginId === pluginId && ref.localId === localId));
    expect(admittedPurposes.map(candidate => candidate.purpose.purpose).includes('github.cli')).toBe(agentId === 'copilot');
    expect(launch.options.teamCredentialBindings).toHaveLength(admittedPurposes.length);
    expect(launch.options.teamCredentialBindings).toEqual(expect.arrayContaining(admittedPurposes.map(({ purpose }) =>
      expect.objectContaining({ teamId, resourceId: directResource.id,
        slot: { kind: 'connected_service_purpose', purpose }, deliveryMode: 'direct' }))));
    const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId, contributions,
      bindings: ConnectedServiceBindingsV2IngressSchema.parse(launch.options.connectedServices), teamCredentialBindings: launch.options.teamCredentialBindings });
    const origin = snapshot?.directMaterialOrigins?.find(origin => origin.purpose.purpose === scope.purpose.purpose);
    if (!chatgpt) expect(origin).toMatchObject({ teamId, resourceId: directResource.id });
    if (!origin) throw new Error('Direct origin required');
    const token = pluginId === 'happier.scm.forge.github' ? 'github_pat_synthetic-key' : 'synthetic-key';
    const authenticationModeId = chatgpt ? 'oauth' : pluginId === 'happier.scm.forge.github' ? 'fine-grained-pat' : agentId === 'claude' ? 'setup-token' : 'api-key';
    const expectedEnvironmentKey = pluginId === 'happier.scm.forge.github' ? 'COPILOT_GITHUB_TOKEN'
      : pluginId === 'happier.agent.gemini' ? 'GEMINI_API_KEY' : agentId === 'claude' ? 'CLAUDE_CODE_OAUTH_TOKEN' : 'OPENAI_API_KEY';
    const credentialValues: Readonly<Record<string, string>> = chatgpt
      ? { accessToken: token, expiresAtMs: String(Date.now() + 120_000), providerAccountId: 'lender-billing' }
      : pluginId === 'happier.agent.gemini' ? { apiKey: token }
      : agentId === 'claude' ? { setupToken: token } : { token };
    const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_account',
      credentialIncarnation: 'incarnation', target: { kind: 'account', account: directSelection.disclosedMember } });
    if (source.kind !== 'connected_account') throw new Error('Connected Account source required');
    const sourceSnapshot = createConnectedAccountTeamCredentialSourceSnapshot({ source, authenticationKind: chatgpt ? 'oauth' : 'manual',
      material: { credential: { v: 1, values: credentialValues }, configuration: null, authenticationModeId,
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
        contributionContractVersion: 'fixture-service-contract',
        ...(chatgpt ? { accessOnlyExport: {
          contractVersion: 'happier.team-credential-access-only-connected-account-direct.v1',
          accessTokenKey: 'accessToken', expiresAtMsKey: 'expiresAtMs', metadataKeys: ['providerAccountId'],
        } } : { directExport: { contractVersion: 'happier.team-credential-manual-connected-account-direct.v1' } }),
        readCurrentness: async () => 'current',
        isCurrent: async () => true }, isPersistedSourceCurrent: () => true });
    if (!sourceSnapshot) throw new Error('Declared manual export required');
    const recoverySecret = new Uint8Array(32).fill(29);
    const { census } = recipientMode === 'plain' ? { census: { recipientMode,
      recipientContentPublicKeyFingerprint: null } } : await createTeamCredentialDirectMaterialRecipientFixture({ homeServerIdentityId: 'srv_team_direct',
      recipientAccountId: 'recipient',
      recipientSeed: withResourceContentRoot({ type: 'legacy', secret: recoverySecret }, deriveAccountXWingSeedV1) });
    const preparation = { sourceMember: sourceSnapshot.currentness.sourceMember, publishedSourceVersion: null,
      expectedResourceRevision: resource.resourceRevision, expectedStoredSourceVersion: null,
      recipientMode: census.recipientMode, recipientContentPublicKeyFingerprint: census.recipientContentPublicKeyFingerprint,
      ...('signedXWingRecipient' in census ? { signedXWingRecipient: census.signedXWingRecipient,
        recipientEd25519Pk: census.recipientEd25519Pk } : {}) };
    const publication = await prepareTeamCredentialDirectMaterial({ sourceSnapshot, expected: preparation,
      homeServerIdentityId: 'srv_team_direct', teamId,
      resourceId: directResource.id, recipientAccountId: 'recipient' });
    if (!publication.ok) throw new Error('Producer publication required');
    const published = publication.item;
    let revoked = false;
    // Only Home HTTP is substituted: the real producer's bytes enter the real recipient opener.
    const http = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (!String(url).endsWith('/direct-material')) throw new Error('Unexpected Home request in direct preflight');
      if (chatgpt) {
        expect(new URL(String(url)).pathname).toBe(teamId === null
          ? '/v2/credential-resources/direct-resource/direct-material'
          : '/v2/teams/team-a/credential-resources/direct-resource/direct-material');
        expect(config?.headers?.Authorization).toBe('Bearer synthetic-token');
        if (agentId === 'codex') expect(body.consumer).toMatchObject({ kind: 'execution_run', workerMachineId: 'borrower-machine' });
      }
      return { status: 200, data: revoked ? { status: 'unavailable', reason: 'access_removed' } : {
        status: 'ready', recipientMode, stored: published.stored,
        admittedResource: { teamId: directResource.teamId },
        expected: { homeServerIdentityId: 'srv_team_direct', teamId, resourceId: directResource.id,
          resourceRevision: resource.resourceRevision, recipientAccountId: 'recipient',
          sourceVersion: published.sourceVersion, sourceMemberKey: published.sourceMemberKey },
      } };
    });
    const directory = await mkdtemp(join(tmpdir(), 'team-native-preflight-'));
    const controller = pluginReloadController;
    const credentials = { token: 'synthetic-token', ...(recipientMode === 'e2ee'
      ? { encryption: { type: 'legacy' as const, secret: recoverySecret } } : {}) };
    const client = createRequesterTeamCredentialDirectMaterialClient({ credentials, serverHttpBaseUrl: 'https://home.test',
      readAccountEncryptionMode: async () => recipientMode });
    const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials, reloadController: controller,
      getAccountEncryptionMode: async () => recipientMode,
      configuration: { read: async () => null,
        secrets: { admit: async () => undefined, has: async () => false, read: async () => null } } });
    const purposes = createDaemonConnectedAccountPurposeBindingRuntime({ reloadController: controller,
      establishedRuntimeOwner: established, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      openTeamDirect: client.open, workerMachineId: 'borrower-machine' });
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    let cleanup: (() => void | Promise<void>) | null | undefined;
    try {
      runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: directory, controller,
        runtimeOptions: { contributes: contributions,
          pluginIds: [...new Set([pluginId, scope.purpose.consumer.pluginId])], connectedAccounts: purposes.owner } });
      const api = await ApiClient.create(credentials);
      const activation: { lease?: Awaited<ReturnType<typeof purposes.activatePurposeBindings>> } = {};
      const prepare = (options: SpawnSessionOptions, existingSessionId: string) => prepareDaemonConnectedServices({
        options,
        normalizedExistingSessionId: existingSessionId, requestedSessionId: 'admitted-session', effectiveResume: '',
        catalogAgentId: agentId, credentials, api,
        connectedAccountsOwner: purposes.owner, activatePurposeBindings: async input => {
          const lease = await purposes.activatePurposeBindings(input);
          activation.lease = lease;
          return lease;
        },
        activeServerDir: join(directory, 'server'), connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
        connectedServiceRefreshCoordinator: null, processEnv: {}, pluginRuntimeRegistry: runtime!.registry,
      });
      if (chatgpt && agentId === 'codex') {
        const runId = randomUUID();
        const processStartTimeMs = await readCurrentProcessStartTimeMs();
        const tracked = { trackingKey: mintSessionTrackingKey(), pid: process.pid, processStartTimeMs,
          startedBy: 'daemon' as const, happySessionId: 'admitted-session', spawnOptions: launch.options };
        await retainExecutionRunState({ runId, callId: 'run-call', sidechainId: 'run-sidechain', depth: 0,
          sessionId: tracked.happySessionId, intent: 'delegate', backendId: 'codex',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Inspect.',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          status: 'running', startedAtMs: 1, resumeHandle: null });
        const bridge = createExecutionRunConnectedServicesBridge({
          captureRunnerIdentity: createExecutionRunConnectedServicesRunnerIdentityCapture({
            machineId: 'borrower-machine', externalActionAccountId: 'recipient',
            trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
            getApiMachineForSessions: () => null, isCurrent: () => true,
          }),
          acquireAgentPurposeContributions: async () => ({ contributions, isCurrent: () => true, release: async () => undefined }),
          resolveAuthForSpawn: async input => await resolveConnectedServiceAuthForSpawn({ ...input, credentials, api,
            agentId, baseDir: join(directory, 'materialized'), activeServerDir: directory, connectedAccountsOwner: purposes.owner,
            pluginRuntimeRegistry: runtime!.registry, ownMachine: true, isAccountRuntimeCurrent: async () => true }),
          purposeBindingOwner: { activatePurposeBindings: async input => ({ lease: await purposes.activatePurposeBindings(input) }) },
          requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 42427,
          registerRunTargets: () => undefined, unregisterRunTargets: () => undefined,
          resolveRunMaterializedRoot: () => null, createAdoptedRootCleanup: () => null,
          createRedactionLease: () => ({ add() {}, close() {} }), clearTerminalCleanupReceipt: async () => undefined,
        });
        const activationId = randomUUID();
        try {
          const result = await bridge.materialize({ activationId, runId, runnerPid: process.pid, agentId,
            cwd: directory, modelId, connectedServices: launch.options.connectedServices });
          if (!result.ok) throw new Error(JSON.stringify(result));
          expect(await readFile(join(result.env.CODEX_HOME!, 'auth.json'), 'utf8')).toContain(token);
          expect(http).toHaveBeenCalledOnce();
        } finally {
          await bridge.release({ runId, runnerPid: process.pid, activationId });
        }
        return;
      }
      const prepared = await prepare({ ...launch.options, directory,
        connectedServiceMaterializationIdentityV1: generateConnectedServiceMaterializationIdentityV1() }, 'admitted-session');
      if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
      cleanup = prepared.auth?.cleanupOnExit;
      if (chatgpt) {
        const lease = activation.lease;
        if (!lease) throw new Error('The launch did not activate its sign-in purpose');
        const uses = (prepared.qualifiedPurposeBindingSnapshot?.requestAuthUses ?? []).filter(use => lease.resolvePurposeBinding(use.purpose));
        if (!uses.length) throw new Error('The Agent did not declare its ChatGPT bearer');
        const subject = scopeConnectedAccountPurposeBindingLease({ lease, subjectId: lease.subjectId,
          parentSessionId: 'admitted-session', uses, registerRedaction: () => undefined });
        const requestAuth = createConnectedAccountRequestAuthService({
          ...createDaemonQualifiedRequestAuthCallbacks({ assertSessionAccountCurrent: async () => undefined }),
          refreshAfterAuthFailure: async () => ({ status: 'denied' }),
          reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
        });
        const lookup = () => requestAuth.lookupRequestAuth({ subject, purpose: uses[0]!.purpose });
        expect(RequestAuthHeadersV1Schema.parse(await lookup())).toMatchObject({
          headers: { authorization: `Bearer ${token}` }, credentialContext: { credentialRevision: published.sourceVersion },
        });
        expect(http).toHaveBeenCalledOnce();
        revoked = true;
        await expect(lookup()).rejects.toMatchObject({ code: 'request_auth_binding_unavailable' });
        expect(http).toHaveBeenCalledTimes(2);
        await lease.dispose();
        return;
      }
      if (reopenMode) {
        expect(http.mock.calls.length).toBeGreaterThan(0);
        await prepared.auth?.materializationPurposeLease?.dispose();
        await cleanup?.();
        cleanup = undefined;
        const persistedMetadata = { path: directory, machineId: 'machine', flavor: agentId,
          connectedServices: prepared.effectiveBindings,
          connectedServiceMaterializationIdentityV1: prepared.materializationIdentity };
        const stopped = resolveSessionRuntimeSnapshot({
          incomingOptions: { directory, existingSessionId: 'admitted-session' },
          persistedMetadata,
        });
        expect(stopped.spawnOptions.teamCredentialBindings).toBeUndefined();
        const wakeOptions = [stopped.spawnOptions];
        if (recipientMode === 'plain' && agentId === 'gemini') {
          const resumed = buildInactiveSessionResumeSpawnOptions({
            sessionId: 'admitted-session', rawSession: {}, metadata: { ...persistedMetadata, geminiSessionId: 'native-conversation' },
          });
          if (!resumed) throw new Error('Resume could not reconstruct the started Session');
          const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
            ...launch.options, directory, existingSessionId: 'admitted-session',
            backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
            connectedServices: prepared.effectiveBindings,
            connectedServiceMaterializationIdentityV1: prepared.materializationIdentity,
          });
          if (!descriptor) throw new Error('Respawn could not serialize the started Session');
          wakeOptions.push(resumed, buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor));
          const homeCalls = http.mock.calls.length;
          expect(await prepare(stopped.spawnOptions, 'admitted-session')).toMatchObject({
            ok: false, result: { errorDetail: { code: 'plugin_connected_account_direct_team_route_missing' } },
          });
          expect(http.mock.calls).toHaveLength(homeCalls);
        }
        for (const options of wakeOptions) {
          const reopened = await normalize(options);
          const homeCalls = http.mock.calls.length;
          const woken = await prepare(reopened.options, 'admitted-session');
          if (!woken.ok) throw new Error(JSON.stringify(woken.result));
          cleanup = woken.auth?.cleanupOnExit;
          expect(http.mock.calls.length).toBeGreaterThan(homeCalls);
          if (agentId === 'claude') expect(woken.auth?.secretValues).toContain(token);
          await woken.auth?.materializationPurposeLease?.dispose();
          await cleanup?.();
          cleanup = undefined;
        }
        const reopened = await normalize(stopped.spawnOptions);
        const homeCalls = http.mock.calls.length;
        revoked = true;
        expect(await prepare(reopened.options, 'admitted-session')).toMatchObject({
          ok: false, result: { errorDetail: { code: 'plugin_connected_account_direct_access_removed' } },
        });
        expect(http.mock.calls.length).toBeGreaterThan(homeCalls);
        revoked = false;
      }
      if (agentId !== 'qwen' && agentId !== 'claude') expect(prepared.auth?.env).toMatchObject({ [expectedEnvironmentKey]: token });
      // Qwen's later no-model Agent hook is outside this daemon preparation test.
      // No model or environment-use declaration is manufactured here.
      const request = { teamId: origin.teamId, resourceId: origin.resourceId,
        consumer: { kind: 'session' as const, sessionId: 'admitted-session' },
        slot: { kind: 'connected_service_purpose' as const, purpose: origin.purpose }, disclosedMember: origin.disclosedMember };
      expect(await client.open(request)).toMatchObject({ ok: true });
      revoked = true;
      expect(await client.open(request)).toEqual({ ok: false, reason: 'access_removed' });
      expect(http.mock.calls[0]?.[0]).toContain('/teams/' + resource.teamId + '/');
    } finally {
      await cleanup?.(); await runtime?.dispose();
      await rm(directory, { recursive: true, force: true }); http.mockRestore();
    }
  }, 60_000);
});

it.each(['coded', 'uncoded'] as const)('retains the original %s cause through Team launch projection', kind => {
  const source = Object.assign(new TypeError('Authorization: Bearer fixture-private'),
    kind === 'coded' ? { code: 'ECONNREFUSED' } : {});
  const error = projectTeamCredentialLaunchFailure(source, 'purpose_binding', 'broker_unavailable');
  expect(error.failureCause).toMatchObject({ code: 'broker_unavailable', phase: 'authentication',
    actionCause: { errorClass: 'TypeError', errorCode: kind === 'coded' ? 'ECONNREFUSED' : null } });
  expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error })).toMatchObject({ code: 'broker_unavailable',
    failureCause: { actionCause: { errorClass: 'TypeError', errorCode: kind === 'coded' ? 'ECONNREFUSED' : null } } });
  expect(JSON.stringify(error.failureCause)).not.toContain('fixture-private');
});


it('retains the canonical runtime cause when a Team launch refusal is reclassified', () => {
  const original = new SessionTeamCredentialLaunchUnavailableError('broker_unavailable', 'binding',
    Object.assign(new TypeError('Bearer private-reclassification-fixture'), { code: 'ECONNREFUSED' }));
  const reclassified = new SessionTeamCredentialLaunchUnavailableError('resource_unavailable', 'binding', original);
  expect(reclassified.code).toBe('resource_unavailable');
  expect(reclassified.failureCause).toEqual(original.failureCause);
  expect(reclassified.failureCause).toMatchObject({ actionCause: { errorClass: 'TypeError', errorCode: 'ECONNREFUSED' } });
});
