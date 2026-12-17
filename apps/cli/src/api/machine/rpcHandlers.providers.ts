import { DaemonProviderModelProjectionRpcRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { DaemonProviderModelLoadResponseV1Schema, DaemonProviderConnectionsDescribeRequestV1Schema, DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderConnectionMutationRequestV1Schema, DaemonProviderConnectionMutationResponseV1Schema, DaemonProviderProbeRequestV1Schema, DaemonProviderModelsResponseV1Schema, DaemonProviderProbeResponseV1Schema, DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema, DaemonProviderTeamCredentialRequestPolicySupportRequestV1Schema, DaemonProviderTeamCredentialRequestPolicySupportResponseV1Schema, DaemonProviderModelSettingsMutationRequestV1Schema, DaemonProviderModelSettingsMutationResponseV1Schema, DaemonProviderTeamCredentialResourceTestCandidateRequestV1Schema, DaemonProviderTeamCredentialResourceTestCandidateResponseV1Schema, DaemonProviderTeamCredentialBrokerEligibilityRequestV1Schema, DaemonProviderTeamCredentialBrokerEligibilityResponseV1Schema, DaemonProviderBindingStatusRequestV1Schema, DaemonProviderBindingStatusResponseV1Schema, DaemonProviderProfileMigrationPreviewRequestV1Schema, DaemonProviderProfileMigrationPreviewResponseV1Schema, DaemonProviderProfileMigrationConfirmRequestV1Schema, DaemonProviderProfileMigrationConfirmResponseV1Schema, DaemonProviderProfileMigrationConflictConfirmRequestV1Schema, DaemonProviderProfileMigrationConflictConfirmResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonProviderProfileMigrationPrepareSourceRequestV1Schema, DaemonProviderProfileMigrationPrepareSourceResponseV1Schema, type DaemonProviderProfileMigrationPrepareSourceRequestV1, type DaemonProviderProfileMigrationPrepareSourceResponseV1 } from '@happier-dev/protocol/rpc/providers';
import { ProviderBatchRequestV1Schema, ProviderBatchResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1, parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { verifySavedProviderConnectionV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { DaemonProviderUsageRefreshRequestV1Schema, DaemonProviderUsageRefreshResponseV1Schema,
  type DaemonProviderUsageRefreshRequestV1, type DaemonProviderUsageRefreshResponseV1 } from '@happier-dev/protocol/rpc/providers';
import type { ProviderCatalogRefreshResult } from '@/providers/probe/catalog';
import type { RuntimeProviderServices } from '@/providers/probe/runtimeServices';
import type { RuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import type {
  ProviderModelLoadRequest,
  ProviderModelLoadResult,
  ProviderModelUnloadRequest,
} from '@/providers/modelManagement/load';
import { hasInstalledRuntimeAccountCustody } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '../rpc/types';
import { createProviderModelLoadRpcHandler } from '@/providers/modelManagement/rpc';
import {
  createProviderSavedModelsRpcHandler,
} from '@/providers/probe/rpc';
import type {
  ProviderProbeWaiterLifetime,
  ProviderSavedModelsRpcResult,
} from '@/providers/probe/rpc';
import type { DaemonProviderDraftProbeRequestV1 } from '@happier-dev/protocol/rpc/providers';
import type { DaemonProviderConnectionMutationRequestV1, DaemonProviderConnectionMutationResponseV1, DaemonProviderConnectionsDescribeRequestV1, DaemonProviderConnectionsDescribeResponseV1, DaemonProviderModelProjectionRequestV1, DaemonProviderModelProjectionResponseV1, DaemonProviderTeamCredentialRequestPolicySupportRequestV1, DaemonProviderTeamCredentialRequestPolicySupportResponseV1, DaemonProviderModelSettingsMutationRequestV1, DaemonProviderModelSettingsMutationResponseV1, DaemonProviderTeamCredentialResourceTestCandidateRequestV1, DaemonProviderTeamCredentialResourceTestCandidateResponseV1, DaemonProviderTeamCredentialBrokerEligibilityRequestV1, DaemonProviderTeamCredentialBrokerEligibilityResponseV1, DaemonProviderBindingStatusRequestV1, DaemonProviderBindingStatusResponseV1, DaemonProviderProfileMigrationPreviewRequestV1, DaemonProviderProfileMigrationPreviewResponseV1, DaemonProviderProfileMigrationConfirmRequestV1, DaemonProviderProfileMigrationConfirmResponseV1, DaemonProviderProfileMigrationConflictConfirmRequestV1, DaemonProviderProfileMigrationConflictConfirmResponseV1 } from '@happier-dev/protocol/rpc/providers';

export type MachineProviderRpcServices = Readonly<{
  batch?: RuntimeProviderServices['batch'];
  refreshUsage(input: DaemonProviderUsageRefreshRequestV1, waiterLifetime?: ProviderProbeWaiterLifetime): Promise<DaemonProviderUsageRefreshResponseV1>;
  prepareProfileMigrationSource(input: DaemonProviderProfileMigrationPrepareSourceRequestV1, signal?: AbortSignal): Promise<DaemonProviderProfileMigrationPrepareSourceResponseV1>;
  probe(
    input: Readonly<{ connectionId: string; machineId: string }>,
    waiterLifetime?: ProviderProbeWaiterLifetime,
  ): Promise<ProviderCatalogRefreshResult>;
  probeDraft(
    input: DaemonProviderDraftProbeRequestV1,
    waiterLifetime?: ProviderProbeWaiterLifetime,
  ): Promise<ProviderCatalogRefreshResult>;
  models: RuntimeProviderServices['models'];
  loadModel(input: ProviderModelLoadRequest): Promise<ProviderModelLoadResult>;
  cancelModelLoad(input: ProviderModelLoadRequest): Promise<ProviderModelLoadResult>;
  unloadModel(input: ProviderModelUnloadRequest): Promise<ProviderModelLoadResult>;
  describeConnections(input: DaemonProviderConnectionsDescribeRequestV1, signal?: AbortSignal): Promise<DaemonProviderConnectionsDescribeResponseV1>;
  mutateConnection(input: DaemonProviderConnectionMutationRequestV1): Promise<DaemonProviderConnectionMutationResponseV1>;
  projectModels(input: DaemonProviderModelProjectionRequestV1, signal?: AbortSignal, context?: RpcHandlerContext): Promise<DaemonProviderModelProjectionResponseV1>;
  resolveTeamCredentialRequestPolicySupport: RuntimeProviderModelManagementServices['resolveTeamCredentialRequestPolicySupport'];
  resolveTeamCredentialResourceTestCandidate(
    input: DaemonProviderTeamCredentialResourceTestCandidateRequestV1,
    signal?: AbortSignal,
  ): Promise<DaemonProviderTeamCredentialResourceTestCandidateResponseV1>;
  resolveTeamCredentialBrokerEligibility?(
    input: DaemonProviderTeamCredentialBrokerEligibilityRequestV1,
    signal?: AbortSignal,
  ): Promise<DaemonProviderTeamCredentialBrokerEligibilityResponseV1>;
  mutateModelSettings(input: DaemonProviderModelSettingsMutationRequestV1, signal?: AbortSignal): Promise<DaemonProviderModelSettingsMutationResponseV1>;
  resolveBindingStatus(input: DaemonProviderBindingStatusRequestV1,
    context?: Pick<RpcHandlerContext, 'signal' | 'reportOperationDiagnostics'>): Promise<DaemonProviderBindingStatusResponseV1>;
  previewProfileMigration(input: DaemonProviderProfileMigrationPreviewRequestV1): Promise<DaemonProviderProfileMigrationPreviewResponseV1>;
  confirmProfileMigration(input: DaemonProviderProfileMigrationConfirmRequestV1): Promise<DaemonProviderProfileMigrationConfirmResponseV1>;
  confirmProfileMigrationConflict(input: DaemonProviderProfileMigrationConflictConfirmRequestV1): Promise<DaemonProviderProfileMigrationConflictConfirmResponseV1>;
}>;

/** Strict identity-only daemon RPC adapter; all provider behavior stays in services. */
export function registerMachineProviderRpcHandlers(input: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  machineId: string;
  services: MachineProviderRpcServices;
  featureGate: Readonly<{ isEnabled(featureId: 'providers'): boolean }>;
}>): void {
  const featureDisabled = (request: Readonly<{
    connectionId?: string;
    machineId: string;
    sourceProfileId?: string;
  }>) => ({
    status: 'error' as const,
    error: createProviderErrorV1('provider_feature_disabled', {
      ...(request.connectionId ? { connectionId: request.connectionId } : {}),
      machineId: request.machineId,
      ...(request.sourceProfileId ? { sourceProfileId: request.sourceProfileId } : {}),
    }),
  });
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_PREPARE_SOURCE,
    async (raw, context) => {
      const request = DaemonProviderProfileMigrationPrepareSourceRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers') ? featureDisabled(request)
        : request.machineId !== input.machineId
          ? { status: 'error' as const, error: createProviderErrorV1('provider_not_enabled_on_machine', { machineId: request.machineId }) }
          : await input.services.prepareProfileMigrationSource(request, context?.signal);
      return DaemonProviderProfileMigrationPrepareSourceResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE,
    async (raw, context) => {
      const request = DaemonProviderConnectionsDescribeRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(request)
        : request.machineId !== input.machineId
          ? { status: 'error' as const, error: createProviderErrorV1('provider_not_enabled_on_machine', {
              ...(request.connectionId ? { connectionId: request.connectionId } : {}),
              machineId: request.machineId,
            }) }
          : await input.services.describeConnections(request, context?.signal);
      return DaemonProviderConnectionsDescribeResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_PREVIEW,
    async (raw) => {
      const request = DaemonProviderProfileMigrationPreviewRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(request)
        : request.machineId !== input.machineId
          ? {
              status: 'error' as const,
              error: createProviderErrorV1('provider_not_enabled_on_machine', {
                machineId: request.machineId,
                sourceProfileId: request.sourceProfileId,
              }),
            }
          : await input.services.previewProfileMigration(request);
      return DaemonProviderProfileMigrationPreviewResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFIRM,
    async (raw) => {
      const request = DaemonProviderProfileMigrationConfirmRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(request)
        : request.machineId !== input.machineId
          ? {
              status: 'error' as const,
              error: createProviderErrorV1('provider_not_enabled_on_machine', {
                machineId: request.machineId,
                sourceProfileId: request.sourceProfileId,
              }),
            }
          : await input.services.confirmProfileMigration(request);
      return DaemonProviderProfileMigrationConfirmResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFLICT_CONFIRM,
    async (raw) => {
      const request = DaemonProviderProfileMigrationConflictConfirmRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(request)
        : request.machineId !== input.machineId
          ? {
              status: 'error' as const,
              error: createProviderErrorV1('provider_not_enabled_on_machine', {
                machineId: request.machineId,
                sourceProfileId: request.sourceProfileId,
              }),
            }
          : await input.services.confirmProfileMigrationConflict(request);
      return DaemonProviderProfileMigrationConflictConfirmResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE,
    async (raw, context) => {
      const request = DaemonProviderConnectionMutationRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(request)
        : request.machineId !== input.machineId
          ? { status: 'error' as const, error: createProviderErrorV1('provider_not_enabled_on_machine', request) }
          : await verifySavedProviderConnectionV1(
              parseProviderActionRequestV1(PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1[request.action], request),
              await input.services.mutateConnection(request), {
                probe: value => input.services.probe(value, context?.signal ? {
                  signal: context.signal, reportOperationDiagnostics: context.reportOperationDiagnostics,
                } : undefined),
                describe: value => input.services.describeConnections(value, context?.signal),
              },
            );
      return DaemonProviderConnectionMutationResponseV1Schema.parse(result);
    },
  );
  if (input.services.batch) {
    const batch = input.services.batch;
    input.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_PROVIDERS_BATCH, async (raw, context) => {
      const request = ProviderBatchRequestV1Schema.parse(raw);
      return ProviderBatchResultV1Schema.parse(await batch(request, context?.signal));
    });
  }
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_PROBE,
    async (raw, context) => {
      const request = DaemonProviderProbeRequestV1Schema.parse(raw);
      const identity = 'kind' in request
        ? { connectionId: request.draftConnectionId, machineId: request.machineId }
        : request;
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(identity)
        : identity.machineId !== input.machineId
        ? {
            status: 'error' as const,
            error: createProviderErrorV1('provider_not_enabled_on_machine', identity),
          }
        : 'kind' in request
            ? context?.signal
              ? await input.services.probeDraft(request, { signal: context.signal })
              : await input.services.probeDraft(request)
            : context?.signal
              ? await input.services.probe(request, { signal: context.signal,
                  reportOperationDiagnostics: context.reportOperationDiagnostics })
              : await input.services.probe(request);
      return DaemonProviderProbeResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH,
    async (raw, context) => {
      const request = DaemonProviderUsageRefreshRequestV1Schema.parse(raw);
      const identity = 'connectionId' in request ? request : { machineId: request.machineId };
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(identity)
        : request.machineId !== input.machineId
          ? { status: 'error' as const, error: createProviderErrorV1('provider_not_enabled_on_machine', identity) }
          : await input.services.refreshUsage(request, context?.signal ? {
              signal: context.signal, reportOperationDiagnostics: context.reportOperationDiagnostics,
            } : undefined);
      return DaemonProviderUsageRefreshResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_MODELS,
    async (raw, context) => DaemonProviderModelsResponseV1Schema.parse(
      await createProviderSavedModelsRpcHandler({
        machineId: input.machineId,
        models: async (request, signal) => input.featureGate.isEnabled('providers')
          ? input.services.models(request, signal)
          : featureDisabled(request),
      })(raw, context?.signal),
    ),
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD,
    async (raw, context) => DaemonProviderModelLoadResponseV1Schema.parse(
      await createProviderModelLoadRpcHandler({
        machineId: input.machineId,
        loadNow: async (request) => input.featureGate.isEnabled('providers')
          ? input.services.loadModel(request)
          : featureDisabled(request),
        cancelNow: input.services.cancelModelLoad,
        unloadNow: async (request) => input.featureGate.isEnabled('providers')
          ? input.services.unloadModel(request)
          : featureDisabled(request),
      })(raw, context),
    ),
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
    async (raw, context) => {
      const request = DaemonProviderModelProjectionRpcRequestV1Schema.parse(raw);
      if ('connectionId' in request) {
        const result = !input.featureGate.isEnabled('providers') ? featureDisabled(request)
          // A connection is the installed Account's own; a guest projects models only through its own sources.
          : !hasInstalledRuntimeAccountCustody(context?.machineAdmission, context?.callerInputAuthorization,
              context?.localActionContext?.externalActionExecutionAuthorization)
            ? { status: 'error' as const, error: createProviderErrorV1('provider_authorization_changed', { machineId: request.machineId }) }
          : await input.services.models({ machineId: request.machineId, connectionId: request.connectionId }, context?.signal, { forceRefresh: true });
        return DaemonProviderModelsResponseV1Schema.parse(result);
      }
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled(request)
        : request.machineId !== input.machineId
          ? { status: 'error' as const, error: createProviderErrorV1('provider_not_enabled_on_machine', {
              machineId: request.machineId,
            }) }
          : await input.services.projectModels(request, context?.signal, context);
      return DaemonProviderModelProjectionResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_REQUEST_POLICY_SUPPORT,
    async (raw, context) => {
      const request = DaemonProviderTeamCredentialRequestPolicySupportRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers') || request.machineId !== input.machineId
        ? { status: 'unavailable' as const, reason: 'source_unavailable' as const }
        : await input.services.resolveTeamCredentialRequestPolicySupport(request, context?.signal);
      return DaemonProviderTeamCredentialRequestPolicySupportResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_RESOURCE_TEST_CANDIDATE,
    async (raw, context) => {
      const request = DaemonProviderTeamCredentialResourceTestCandidateRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers') || request.machineId !== input.machineId
        ? { status: 'unavailable' as const, reason: 'source_unavailable' as const }
        : await input.services.resolveTeamCredentialResourceTestCandidate(request, context?.signal);
      return DaemonProviderTeamCredentialResourceTestCandidateResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY,
    async (raw, context) => {
      const request = DaemonProviderTeamCredentialBrokerEligibilityRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers') || request.machineId !== input.machineId
        ? { status: 'unavailable' as const, reason: 'source_unavailable' as const }
        : input.services.resolveTeamCredentialBrokerEligibility
          ? await input.services.resolveTeamCredentialBrokerEligibility(request, context?.signal)
          : { status: 'unavailable' as const, reason: 'source_unavailable' as const };
      return DaemonProviderTeamCredentialBrokerEligibilityResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_MODEL_SETTINGS_MUTATE,
    async (raw, context) => {
      const request = DaemonProviderModelSettingsMutationRequestV1Schema.parse(raw);
      const connectionId = 'connectionId' in request ? request.connectionId : undefined;
      const result = !input.featureGate.isEnabled('providers')
        ? featureDisabled({ machineId: request.machineId, ...(connectionId ? { connectionId } : {}) })
        : request.machineId !== input.machineId
          ? { status: 'error' as const, error: createProviderErrorV1('provider_not_enabled_on_machine', {
              machineId: request.machineId, ...(connectionId ? { connectionId } : {}),
            }) }
          : await input.services.mutateModelSettings(request, context?.signal);
      return DaemonProviderModelSettingsMutationResponseV1Schema.parse(result);
    },
  );
  input.rpcHandlerManager.registerHandler(
    RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS,
    async (raw, context) => {
      const request = DaemonProviderBindingStatusRequestV1Schema.parse(raw);
      const result = !input.featureGate.isEnabled('providers')
        ? {
            status: 'disabled' as const,
            error: createProviderErrorV1('provider_feature_disabled', {
              connectionId: request.launchBinding.connectionId,
              machineId: request.machineId,
            }),
          }
        : request.machineId !== input.machineId
          ? {
              status: 'disabled' as const,
              error: createProviderErrorV1('provider_not_enabled_on_machine', {
                connectionId: request.launchBinding.connectionId,
                machineId: request.machineId,
              }),
            }
          : await input.services.resolveBindingStatus(request, context);
      return DaemonProviderBindingStatusResponseV1Schema.parse(result);
    },
  );
}
