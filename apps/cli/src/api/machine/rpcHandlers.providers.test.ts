import { describe, expect, it, vi } from 'vitest';
import {
  DaemonProviderConnectionMutationResponseV1Schema,
  DaemonProviderConnectionViewV1Schema,
  DaemonProviderConnectionsDescribeResponseV1Schema,
  DaemonProviderProfileMigrationPreviewResponseV1Schema,
  DaemonProviderProfileMigrationConfirmResponseV1Schema,
  DaemonProviderProfileMigrationConflictConfirmResponseV1Schema,
  RPC_METHODS,
} from '@happier-dev/protocol/rpc';
import { createProviderErrorV1 } from '@happier-dev/protocol';
import type {
  DaemonProviderConnectionMutationRequestV1,
  DaemonProviderDraftProbeRequestV1,
  DaemonProviderModelSettingsMutationRequestV1,
} from '@happier-dev/protocol/rpc';

import { registerMachineProviderRpcHandlers } from './rpcHandlers.providers';
import { createLegacyProfileMigrationRpcServices } from '@/providers/migrations/rpc';
import { createProviderProbeScheduler } from '@/providers/probe/scheduler';
import type { ProviderCatalogRefreshResult } from '@/providers/probe/catalog';
import type { ProviderProbeWaiterLifetime } from '@/providers/probe/rpc';
import type { RpcHandlerContext } from '../rpc/types';

function harness(providersEnabled: boolean | (() => boolean) = true) {
  const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
  const rpcHandlerManager = {
    registerHandler(method: string, handler: (raw: unknown, context?: RpcHandlerContext) => Promise<unknown>) { handlers.set(method, handler); },
  } as never;
  const services = {
    refreshUsage: vi.fn(async () => ({ status: 'success' as const, sources: [{ sourceId: 'credits', status: 'not_configured' as const }] })),
    // The new operation remains the real source owner, not a test-local translator.
    prepareProfileMigrationSource: createLegacyProfileMigrationRpcServices({ credentials: { token: 'boundary-token', encryption: null } }).prepareProfileMigrationSource,
    probe: vi.fn<(
      input: Readonly<{ connectionId: string; machineId: string }>,
      waiter?: Readonly<{ signal?: AbortSignal }>,
    ) => Promise<ProviderCatalogRefreshResult>>(async (
      _input,
      _waiter,
    ) => ({ status: 'success' as const, models: [], requestFingerprint: 'probe-request:v1:test' as never })),
    probeDraft: vi.fn<(
      input: DaemonProviderDraftProbeRequestV1,
      waiter?: ProviderProbeWaiterLifetime,
    ) => Promise<ProviderCatalogRefreshResult>>(async (
      _input,
      _waiter,
    ) => ({ status: 'success' as const, models: [], requestFingerprint: 'probe-request:v1:test' as never })),
    models: vi.fn(async () => ({
      status: 'success' as const, connectionId: 'pc_1', connectionRevision: 1,
      manualModelPolicy: 'allowed' as const, modelLoadAction: 'descriptor_absent' as const, models: [],
    })),
    loadModel: vi.fn(async () => ({ status: 'loaded' as const, source: 'requested' as const })),
    unloadModel: vi.fn(async () => ({ status: 'unloaded' as const, instanceId: 'instance-a' })),
    cancelModelLoad: vi.fn(async () => ({ status: 'cancelled' as const, providerMayContinue: true as const })),
    describeConnections: vi.fn(async () => DaemonProviderConnectionsDescribeResponseV1Schema.parse({
      status: 'success', connections: [], available: [], availableTruncated: false,
      discoveryCandidates: [], diagnostics: [], diagnosticsTruncated: false,
    })),
    mutateConnection: vi.fn(async (request: DaemonProviderConnectionMutationRequestV1) => DaemonProviderConnectionMutationResponseV1Schema.parse(request.action === 'delete'
      ? { status: 'success' as const, action: 'delete' as const, deletedConnectionId: request.connectionId }
      : {
          status: 'success' as const, action: request.action as 'setEnabled',
          connection: {
            connectionId: request.connectionId, contributionKey: null, displayName: 'Local', providerName: 'Local',
            role: 'named' as const, displayNameMode: 'custom' as const, sourceStatus: 'available' as const,
            grants: { accountEnabled: false, enabledMachineIds: [] },
            credential: null,
            endpoints: [],
            scope: null, authorized: false, authorizationError: null, revision: 0,
            runtime: { health: 'not_checked' as const, modelCount: null, checkedAt: null },
          },
        })),
    projectModels: vi.fn(async (request: { agentTargetKey: string }) => ({
      status: 'success' as const, agentTargetKey: request.agentTargetKey, groups: [],
    })),
    resolveTeamCredentialRequestPolicySupport: vi.fn(async () => ({
      status: 'unavailable' as const, reason: 'model_unavailable' as const,
    })),
    resolveTeamCredentialResourceTestCandidate: vi.fn(async () => ({
      status: 'unavailable' as const, reason: 'model_unavailable' as const,
    })),
    mutateModelSettings: vi.fn(async (request: DaemonProviderModelSettingsMutationRequestV1) => ({
      status: 'success' as const, action: request.action,
    })),
    resolveBindingStatus: vi.fn(async () => ({ status: 'current' as const })),
    previewProfileMigration: vi.fn(async (request: { sourceProfileId: string }) =>
      DaemonProviderProfileMigrationPreviewResponseV1Schema.parse({
        status: 'success', sourceProfileId: request.sourceProfileId,
        sourceFingerprint: 'legacy-profile-migration-source:v1:abc',
      })),
    confirmProfileMigration: vi.fn(async (request: { sourceProfileId: string; reviewedMapping: { connection: { id: string } } }) =>
      DaemonProviderProfileMigrationConfirmResponseV1Schema.parse({
        status: 'success', sourceProfileId: request.sourceProfileId,
        connectionId: request.reviewedMapping.connection.id, settingsVersion: 8,
      })),
    confirmProfileMigrationConflict: vi.fn(async (request: { sourceProfileId: string; decision: { kind: string; existingConnectionId?: string; connectionId?: string } }) =>
      DaemonProviderProfileMigrationConflictConfirmResponseV1Schema.parse({
        status: 'success', sourceProfileId: request.sourceProfileId,
        connectionId: request.decision.existingConnectionId ?? request.decision.connectionId,
        settingsVersion: 9,
      })),
  };
  registerMachineProviderRpcHandlers({
    rpcHandlerManager,
    machineId: 'machine-a',
    services,
    featureGate: {
      isEnabled: () => typeof providersEnabled === 'function'
        ? providersEnabled()
        : providersEnabled,
    },
  });
  return { handlers, services };
}

describe('machine provider RPC registration', () => {
  it('rejects a selected Account usage request for another Machine before dispatch', async () => {
    const { handlers, services } = harness();
    const refresh = handlers.get(RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH)!;
    const connectedAccountSource = {
      purpose: { consumer: { pluginId: 'test.provider', localId: 'gateway' }, purpose: 'models' },
      account: { service: { pluginId: 'test.machine', localId: 'identity' }, accountId: 'chosen' },
      endpointTemplateId: 'chat', usageSourceId: 'credits',
    };
    await expect(refresh({ machineId: 'other-machine', connectedAccountSource })).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_not_enabled_on_machine' },
    });
    expect(services.refreshUsage).not.toHaveBeenCalled();
  });

  it.each(['provider_endpoint_unauthorized', 'provider_endpoint_unreachable'] as const)('retains a saved API-key connection with the canonical %s outcome', async code => {
    const h = harness();
    const connection = DaemonProviderConnectionViewV1Schema.parse({
      connectionId: 'pc_key', contributionKey: 'happier.provider.deepseek/deepseek', displayName: 'Key source', providerName: 'DeepSeek', icon: null,
      role: 'named', displayNameMode: 'custom', sourceStatus: 'available', scope: 'account',
      grants: { accountEnabled: true, enabledMachineIds: [] }, probeCapability: 'catalog', manualModelPolicy: 'allowed',
      credential: { required: true, accountBound: true, boundMachineIds: [] }, endpoints: [], compatibility: [],
      authorized: true, authorizationError: null, revision: 0,
      runtime: { health: 'not_checked', modelCount: null, checkedAt: null },
    });
    const error = createProviderErrorV1(code, { connectionId: connection.connectionId, machineId: 'machine-a' });
    h.services.mutateConnection.mockResolvedValue({ status: 'success', action: 'createContribution', connection, created: true });
    h.services.probe.mockResolvedValue({ status: 'error', error });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE)!({ action: 'createContribution',
      machineId: 'machine-a', connectionId: 'pc_key', contributionKey: connection.contributionKey,
      displayName: null, savedSecretId: 'ss_key', enable: true,
      authoringReview: { candidateId: null, fingerprint: 'authoring-review:v1:test', revision: 0 },
    })).resolves.toMatchObject({ status: 'success', created: true, connection: { connectionId: 'pc_key', authorizationError: error } });
    expect(h.services.probe).toHaveBeenCalledTimes(1);
  });

  it('refreshes usage through its strict machine identity boundary and preserves source refusals', async () => {
    const h = harness();
    const handler = h.handlers.get('daemon.providers.usage.refresh');
    expect(handler).toBeDefined();
    const request = { connectionId: 'pc_1', machineId: 'machine-a' };
    await expect(handler!(request)).resolves.toEqual({ status: 'success', sources: [{ sourceId: 'credits', status: 'not_configured' }] });
    await expect(handler!({ ...request, machineId: 'other-machine' }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
    await expect(handler!({ ...request, credentialSlotId: 'billing' })).rejects.toThrow();
    await expect(harness(false).handlers.get('daemon.providers.usage.refresh')!(request))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
  });
  it('dispatches source-only request-policy support discovery to its exact Machine service', async () => {
    const h = harness();
    const request = {
      machineId: 'machine-a',
      source: {
        v: 1, kind: 'connected_pool',
        target: {
          kind: 'group',
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          groupId: 'pool-1',
        },
        poolIncarnation: 'incarnation-1',
      },
      refreshPolicy: 'current_only',
    } as const;
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_REQUEST_POLICY_SUPPORT)!(request))
      .resolves.toEqual({ status: 'unavailable', reason: 'model_unavailable' });
    expect(h.services.resolveTeamCredentialRequestPolicySupport).toHaveBeenCalledWith(request, undefined);

    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_REQUEST_POLICY_SUPPORT)!({
      ...request, machineId: 'machine-b',
    })).resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    expect(h.services.resolveTeamCredentialRequestPolicySupport).toHaveBeenCalledOnce();
  });

  it('dispatches the strict resource-test candidate request only to its exact Machine service', async () => {
    const h = harness();
    const request = {
      machineId: 'machine-a', teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 3,
      refreshPolicy: 'current_only',
      source: {
        v: 1, kind: 'provider_connection', connectionId: 'connection-1', credentialSlotId: 'slot-1',
        connectionSecurityFingerprint: 'connection-security:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
    } as const;
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_RESOURCE_TEST_CANDIDATE)!(request))
      .resolves.toEqual({ status: 'unavailable', reason: 'model_unavailable' });
    expect(h.services.resolveTeamCredentialResourceTestCandidate).toHaveBeenCalledWith(request, undefined);

    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_RESOURCE_TEST_CANDIDATE)!({
      ...request, machineId: 'machine-b',
    })).resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    expect(h.services.resolveTeamCredentialResourceTestCandidate).toHaveBeenCalledOnce();
  });

  it('fails provider reads and new mutations closed before invoking runtime services when the root feature is disabled', async () => {
    const h = harness(false);
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!({ connectionId: 'pc_1', machineId: 'machine-a' }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODELS)!({ connectionId: 'pc_1', machineId: 'machine-a' }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD)!({
      action: 'load', connectionId: 'pc_1', machineId: 'machine-a', modelId: 'm',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE)!({ machineId: 'machine-a' }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE)!({
      action: 'delete', connectionId: 'pc_1', machineId: 'machine-a',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)!({
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_SETTINGS_MUTATE)!({
      action: 'setVisibility', machineId: 'machine-a',
      ref: { scope: 'agent', agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'm' },
      hidden: true,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!({
      kind: 'draft', draftConnectionId: 'pc_draft_1', machineId: 'machine-a',
      template: {
        v: 1, name: 'Draft',
        endpointTemplates: [{
          id: 'openai', protocol: 'openai-chat', baseUrl: 'https://models.example/v1',
          capabilities: {
            streaming: 'unknown', toolRoundTrips: 'unknown',
            statefulResponses: 'unknown', reasoningControls: 'unknown',
          },
        }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      },
      savedSecretId: null,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    const reviewedMapping = {
      connection: {
        v: 1, id: 'pc_company',
        source: { kind: 'custom', template: {
          v: 1, name: 'Company', endpointTemplates: [{
            id: 'chat', protocol: 'openai-chat', baseUrl: 'https://company.example/v1',
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
          }], catalog: { source: 'manual', manualModelPolicy: 'allowed' },
        } },
        role: 'named', displayName: 'Company', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1,
      },
      credentialMoves: [], routingEnvironmentVariableNames: ['OPENAI_BASE_URL'], manualModelIds: [],
    } as const;
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_PREVIEW)!({
      machineId: 'machine-a', sourceProfileId: 'company', reviewedMapping,
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFIRM)!({
      machineId: 'machine-a', sourceProfileId: 'company', reviewedMapping,
      expectedSourceFingerprint: 'legacy-profile-migration-source:v1:abc',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFLICT_CONFIRM)!({
      machineId: 'machine-a', sourceProfileId: 'deepseek',
      expectedCandidateFingerprint: 'legacy-profile-migration-conflict:v1:abc',
      decision: { kind: 'keep_existing', existingConnectionId: 'pc_existing' },
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_feature_disabled' } });
    expect(h.services.probe).not.toHaveBeenCalled();
    expect(h.services.probeDraft).not.toHaveBeenCalled();
    expect(h.services.models).not.toHaveBeenCalled();
    expect(h.services.loadModel).not.toHaveBeenCalled();
    expect(h.services.describeConnections).not.toHaveBeenCalled();
    expect(h.services.mutateConnection).not.toHaveBeenCalled();
    expect(h.services.projectModels).not.toHaveBeenCalled();
    expect(h.services.mutateModelSettings).not.toHaveBeenCalled();
    expect(h.services.resolveBindingStatus).not.toHaveBeenCalled();
    expect(h.services.previewProfileMigration).not.toHaveBeenCalled();
    expect(h.services.confirmProfileMigration).not.toHaveBeenCalled();
    expect(h.services.confirmProfileMigrationConflict).not.toHaveBeenCalled();
  });

  it('dispatches exact model-load cancellation after provider-feature revocation while keeping new loads gated', async () => {
    let providersEnabled = true;
    const h = harness(() => providersEnabled);
    const handler = h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD)!;
    const request = { connectionId: 'pc_1', machineId: 'machine-a', modelId: 'm' } as const;

    await expect(handler({ action: 'load', ...request })).resolves.toEqual({
      status: 'loaded',
      source: 'requested',
    });
    providersEnabled = false;

    await expect(handler({ action: 'cancel', ...request })).resolves.toEqual({
      status: 'cancelled',
      providerMayContinue: true,
    });
    await expect(handler({ action: 'load', ...request })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_feature_disabled' },
    });
    // No other person's Account came with this call, so the load belongs to the Machine's own Account.
    expect(h.services.cancelModelLoad).toHaveBeenCalledWith(request, undefined);
    expect(h.services.loadModel).toHaveBeenCalledTimes(1);
  });

  it('delegates strict guided profile-migration preview and confirmation only on the addressed machine', async () => {
    const h = harness();
    const reviewedMapping = {
      connection: {
        v: 1, id: 'pc_company',
        source: { kind: 'custom', template: {
          v: 1, name: 'Company', endpointTemplates: [{
            id: 'chat', protocol: 'openai-chat', baseUrl: 'https://company.example/v1',
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
          }], catalog: { source: 'manual', manualModelPolicy: 'allowed' },
        } },
        deployment: { kind: 'external' },
        role: 'named', displayName: 'Company', displayNameMode: 'custom', revision: 0, createdAt: 1, updatedAt: 1,
      },
      credentialMoves: [], routingEnvironmentVariableNames: ['OPENAI_BASE_URL'], manualModelIds: [],
    } as const;
    const preview = { machineId: 'machine-a', sourceProfileId: 'company', reviewedMapping } as const;
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_PREVIEW)!(preview))
      .resolves.toMatchObject({ status: 'success', sourceFingerprint: 'legacy-profile-migration-source:v1:abc' });
    expect(h.services.previewProfileMigration).toHaveBeenCalledWith(preview);

    const confirm = {
      ...preview, expectedSourceFingerprint: 'legacy-profile-migration-source:v1:abc',
    } as const;
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFIRM)!(confirm))
      .resolves.toEqual({ status: 'success', sourceProfileId: 'company', connectionId: 'pc_company', settingsVersion: 8 });
    expect(h.services.confirmProfileMigration).toHaveBeenCalledWith(confirm);

    const conflictConfirm = {
      machineId: 'machine-a', sourceProfileId: 'deepseek',
      expectedCandidateFingerprint: 'legacy-profile-migration-conflict:v1:abc',
      decision: { kind: 'keep_existing' as const, existingConnectionId: 'pc_existing' },
    };
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFLICT_CONFIRM)!(conflictConfirm))
      .resolves.toEqual({ status: 'success', sourceProfileId: 'deepseek', connectionId: 'pc_existing', settingsVersion: 9 });
    expect(h.services.confirmProfileMigrationConflict).toHaveBeenCalledWith(conflictConfirm);

    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_PREVIEW)!({
      ...preview, machineId: 'machine-b',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
    expect(h.services.previewProfileMigration).toHaveBeenCalledTimes(1);
  });

  it('delegates strict exact-target projection and intent-only model settings mutations', async () => {
    const h = harness();
    const projection = { machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex' } as const;
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)!(projection))
      .resolves.toEqual({ status: 'success', agentTargetKey: 'agent:happier.agent.codex/codex', groups: [] });

    const mutation = {
      action: 'setVisibility' as const, machineId: 'machine-a',
      ref: { scope: 'agent' as const, agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'm' },
      hidden: true,
    };
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_SETTINGS_MUTATE)!(mutation))
      .resolves.toEqual({ status: 'success', action: 'setVisibility' });
    expect(h.services.mutateModelSettings).toHaveBeenCalledWith(mutation, undefined);
  });

  it('registers strict connection describe/mutate handlers and validates redacted responses', async () => {
    const h = harness();
    const controller = new AbortController();
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE)!({ machineId: 'machine-a' }, { signal: controller.signal }))
      .resolves.toEqual({
        status: 'success', connections: [], available: [], availableTruncated: false,
        discoveryCandidates: [], discoveryCandidatesTruncated: false, localInstallations: [],
        diagnostics: [], diagnosticsTruncated: false,
      });
    const request = { action: 'delete' as const, connectionId: 'pc_1', machineId: 'machine-a' };
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE)!(request))
      .resolves.toEqual({ status: 'success', action: 'delete', deletedConnectionId: 'pc_1' });
    expect(h.services.describeConnections).toHaveBeenCalledWith({ machineId: 'machine-a' }, controller.signal);
    expect(h.services.mutateConnection).toHaveBeenCalledWith(request);

    h.services.describeConnections.mockResolvedValueOnce({
      status: 'success', connections: [], available: [], rawSecret: 'must-not-cross',
    } as never);
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE)!({ machineId: 'machine-a' }))
      .rejects.toThrow();
  });

  it('delegates one strict explicit draft Test action without exposing a daemon authorization id', async () => {
    const h = harness();
    const request = {
      kind: 'draft',
      draftConnectionId: 'pc_draft_1',
      machineId: 'machine-a',
      template: {
        v: 1,
        name: 'Draft',
        endpointTemplates: [{
          id: 'openai', protocol: 'openai-chat', baseUrl: 'https://models.example/v1',
          capabilities: {
            streaming: 'unknown', toolRoundTrips: 'unknown',
            statefulResponses: 'unknown', reasoningControls: 'unknown',
          },
        }],
        catalog: {
          source: 'probe', manualModelPolicy: 'allowed',
          probes: [{ endpointTemplateId: 'openai', path: '/models', parser: 'openai-models' }],
        },
      },
      savedSecretId: null,
    } as const;
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!(request))
      .resolves.toMatchObject({ status: 'success' });
    expect(h.services.probeDraft).toHaveBeenCalledWith(request);
    expect(h.services.probe).not.toHaveBeenCalled();
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!({
      ...request, probeAuthorizationId: 'must-stay-daemon-held',
    })).rejects.toThrow();
  });

  it('registers strict probe/models/load handlers and delegates identity only', async () => {
    const h = harness();
    await h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!({ connectionId: 'pc_1', machineId: 'machine-a' });
    await h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODELS)!({ connectionId: 'pc_1', machineId: 'machine-a' });
    await h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD)!({ action: 'load', connectionId: 'pc_1', machineId: 'machine-a', modelId: 'm' });
    await h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD)!({ action: 'cancel', connectionId: 'pc_1', machineId: 'machine-a', modelId: 'm' });
    expect(h.services.probe).toHaveBeenCalledWith({ connectionId: 'pc_1', machineId: 'machine-a' });
    expect(h.services.models).toHaveBeenCalledWith({ connectionId: 'pc_1', machineId: 'machine-a' }, undefined);
    expect(h.services.loadModel).toHaveBeenCalledWith({ connectionId: 'pc_1', machineId: 'machine-a', modelId: 'm' });
    expect(h.services.cancelModelLoad).toHaveBeenCalledWith({ connectionId: 'pc_1', machineId: 'machine-a', modelId: 'm' }, undefined);
  });

  it.each([['guest', 0], ['owner', 1]] as const)('reads the owner\'s connection catalog for %s %i times', async (actorAccountId, reads) => {
    const h = harness();
    const response = await h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)!(
      { machineId: 'machine-a', connectionId: 'pc_1', forceRefresh: true },
      { signal: new AbortController().signal, machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId: 'machine-a',
        installationId: 'installation-a', role: 'use', encryptionMode: 'plain' } });
    expect(h.services.models).toHaveBeenCalledTimes(reads);
    expect(response).toMatchObject(reads ? { status: 'success' } : { status: 'error', error: { code: 'provider_authorization_changed' } });
  });

  it('detaches an aborted RPC probe waiter while a second waiter retains the shared probe', async () => {
    const h = harness();
    const scheduler = createProviderProbeScheduler();
    let release!: (result: ProviderCatalogRefreshResult) => void;
    const operation = vi.fn(() => new Promise<ProviderCatalogRefreshResult>((resolve) => {
      release = resolve;
    }));
    h.services.probe.mockImplementation((identity, waiter?: Readonly<{ signal?: AbortSignal }>) => scheduler.runCatalog(
      'provider-observation-a',
      'manual_refresh',
      operation,
      {
        unavailable: () => ({
          status: 'error' as const,
          error: createProviderErrorV1('provider_endpoint_unavailable', identity),
        }),
        ...(waiter?.signal ? { signal: waiter.signal } : {}),
      },
    ));

    const handler = h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!;
    const firstController = new AbortController();
    const first = handler(
      { connectionId: 'pc_1', machineId: 'machine-a' },
      { signal: firstController.signal },
    );
    await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce());
    const second = handler({ connectionId: 'pc_1', machineId: 'machine-a' });

    firstController.abort();
    release({ status: 'success', models: [], requestFingerprint: 'probe-request:v1:test' as never });

    await expect(first).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_endpoint_unavailable' },
    });
    await expect(second).resolves.toMatchObject({ status: 'success' });
    expect(operation).toHaveBeenCalledOnce();
  });

  it('detaches an aborted RPC draft-probe waiter while a second waiter retains the shared probe', async () => {
    const h = harness();
    const scheduler = createProviderProbeScheduler();
    let release!: (result: ProviderCatalogRefreshResult) => void;
    const operation = vi.fn(() => new Promise<ProviderCatalogRefreshResult>((resolve) => {
      release = resolve;
    }));
    h.services.probeDraft.mockImplementation((request, waiter?: Readonly<{ signal?: AbortSignal }>) => scheduler.runCatalog(
      'draft-observation-a',
      'manual_refresh',
      operation,
      {
        unavailable: () => ({
          status: 'error' as const,
          error: createProviderErrorV1('provider_endpoint_unavailable', {
            connectionId: request.draftConnectionId,
            machineId: request.machineId,
          }),
        }),
        ...(waiter?.signal ? { signal: waiter.signal } : {}),
      },
    ));
    const request = {
      kind: 'draft' as const,
      draftConnectionId: 'pc_draft_1',
      machineId: 'machine-a',
      template: {
        v: 1 as const,
        name: 'Draft',
        endpointTemplates: [{
          id: 'openai', protocol: 'openai-chat' as const, baseUrl: 'https://models.example/v1',
          capabilities: {
            streaming: 'unknown' as const, toolRoundTrips: 'unknown' as const,
            statefulResponses: 'unknown' as const, reasoningControls: 'unknown' as const,
          },
        }],
        catalog: {
          source: 'probe' as const, manualModelPolicy: 'allowed' as const,
          probes: [{ endpointTemplateId: 'openai', path: '/models', parser: 'openai-models' as const }],
        },
      },
      savedSecretId: null,
    };
    const handler = h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!;
    const firstController = new AbortController();
    const first = handler(request, { signal: firstController.signal });
    await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce());
    const second = handler(request);

    firstController.abort();
    release({ status: 'success', models: [], requestFingerprint: 'probe-request:v1:test' as never });

    await expect(first).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_endpoint_unavailable' },
    });
    await expect(second).resolves.toMatchObject({ status: 'success' });
    expect(operation).toHaveBeenCalledOnce();
  });

  it('refuses another machine before invoking services', async () => {
    const h = harness();
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_PROBE)!({
      connectionId: 'pc_1', machineId: 'machine-b',
    })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
    expect(h.services.probe).not.toHaveBeenCalled();
  });

  it('rejects unknown fields before service invocation', async () => {
    const h = harness();
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD)!({
      action: 'load', connectionId: 'pc_1', machineId: 'machine-a', modelId: 'm', credential: 'secret',
    })).rejects.toThrow();
    expect(h.services.loadModel).not.toHaveBeenCalled();
  });

  it('rejects non-contract service output instead of forwarding secret-bearing fields', async () => {
    const h = harness();
    h.services.models.mockResolvedValueOnce([{ id: 'm', source: 'manual', stale: false, loadState: 'unknown', credential: 'secret' }] as never);
    await expect(h.handlers.get(RPC_METHODS.DAEMON_PROVIDERS_MODELS)!({
      connectionId: 'pc_1', machineId: 'machine-a',
    })).rejects.toThrow();
  });
});
