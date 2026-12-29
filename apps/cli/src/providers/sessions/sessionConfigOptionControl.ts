import {
  applySessionConfigOptionOverrideRules,
  areSameAgentRoutingIdentity,
  computeSessionConfigOptionControls,
  computeSessionConfigOptionControlsFromOverride,
  findModelOptionForEffectiveModelId,
  getAgentStaticModels,
  readSessionReasoningEffortConfigOptionId,
  resolveAgentIdFromSessionMetadata,
  resolveSessionConfigOptionChoices,
  resolveSessionConfigOptionOverridesFromMetadata,
  type SessionConfigOptionInput,
} from '@happier-dev/agents';
import { applyAcpConfigOptionIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildBackendTargetKeyV2, convertBackendTargetRefV2ToV1, PersistedBackendTargetRefV2Schema } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PROVIDER_REASONING_EFFORT_OPTION_ID, REASONING_EFFORT_NOT_ALLOWED } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { isNativeAutomaticModelSelectionInputV1 } from '@happier-dev/protocol/providers/model-selection';
import { areConnectedAccountSessionModelRefsEqual, isSessionModelRefSourceBound, readSessionModelRefProviderConnectionId, type SessionModelRefV2 } from '@happier-dev/protocol/providers/selection/v2';
import { findCurrentSessionModel, readSessionModelCatalogV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readAuthoredSessionModelSelection, resolveRetainedTeamProviderBindingRevisionV1, SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { RpcError } from '@happier-dev/protocol/rpc/errors';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { DaemonProviderModelProjectionRequestV1, DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc/providers';
import {
  SESSION_CONTEXT_USAGE_REFRESH_OPTION_ID, SESSION_CONTEXT_USAGE_REFRESH_VALUE_ID,
  type SessionConfigOptionChoices, type SessionConfigOptionRequest, type SessionConfigOptionWriteReceipt,
} from '@happier-dev/protocol/sessions/control/sessionConfigOptionV1';

import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import type { StoredCredentials } from '@/persistence';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { updateSessionMetadataForTarget } from '@/session/services/updateSessionMetadataForTarget';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { probeAgentModelsBestEffort } from '@/session/actions/cliActionDeps/resolveAgentProbeInventoryDeps';
import { resolveAvailableAccountSettings } from '@/settings/accountSettings/resolveAvailableAccountSettings';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { logger } from '@/ui/logger';

type ModelDescriptor = Readonly<{
  id: string;
  extendedContextModelId?: string;
  modelOptions?: readonly SessionConfigOptionInput[];
}>;

export type ReadSessionConfigOptionTeamModel = (input: Readonly<{
  ref: Extract<SessionModelRefV2, { source: 'team_resource' }>;
  agentId: string;
  sessionId: string;
  machineId: string;
  credentials: StoredCredentials;
  signal?: AbortSignal;
}>) => Promise<ModelDescriptor | undefined>;

export type SessionConfigOptionControlEnvironment = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  signal?: AbortSignal;
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'];
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  readAccountSettings?: () => AccountSettings | null;
  readTeamModel?: ReadSessionConfigOptionTeamModel;
  readProviderModels?: (request: DaemonProviderModelProjectionRequestV1) => Promise<DaemonProviderModelProjectionResponseV1>;
}>;

type EffectiveConfigChoices = SessionConfigOptionChoices & Readonly<{
  nativeModelEffortId?: string;
  teamEffortValues?: readonly string[];
  modelChosenAt?: number;
}>;

async function readEffectiveConfigChoices(
  sessionId: string, metadata: Record<string, unknown>, env: SessionConfigOptionControlEnvironment,
): Promise<EffectiveConfigChoices> {
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  if (!agentId) return { options: [] };
  const target = resolveBackendTargetFromSessionMetadata(metadata);
  const persistedTarget = PersistedBackendTargetRefV2Schema.safeParse(metadata.backendTarget);
  const bindings = SessionTeamCredentialBindingIntentsV1Schema.safeParse(metadata.teamCredentialBindings);
  const selection = readAuthoredSessionModelSelection({
    modelSelection: target ? resolveSessionModelSelectionFromMetadata(metadata, buildBackendTargetKeyV2(target)) : null,
    agentTarget: persistedTarget.success ? persistedTarget.data : null,
    ...(bindings.success ? { teamCredentialBindings: bindings.data } : {}),
  });
  const ref = selection?.ref;
  const sessionModels = readSessionModelCatalogV1(metadata);
  const observed = sessionModels && areSameAgentRoutingIdentity(sessionModels.agentId, agentId) ? sessionModels : null;
  const currentModel = findCurrentSessionModel(observed);
  const active = observed?.activeSelectionV1;
  const binding = readSessionProviderBindingMetadataV1(metadata);
  const team = active && 'teamCredentialModel' in active ? active.teamCredentialModel : null;
  const teamRef = ref && 'source' in ref && ref.source === 'team_resource' ? ref : null;
  const exactTeam = teamRef && team && team.agentTargetKey === teamRef.agentTargetKey && team.modelId === teamRef.modelId
    && resolveRetainedTeamProviderBindingRevisionV1(teamRef, team) !== null;
  const exactConnectedAccount = ref && 'source' in ref && ref.source === 'connected_account'
    && active && 'connectedAccountSelection' in active && areConnectedAccountSessionModelRefsEqual(ref, active.connectedAccountSelection)
    && currentModel?.id === ref.modelId;
  let model: ModelDescriptor | null | undefined;
  if (ref && isSessionModelRefSourceBound(ref)) {
    const connectionId = readSessionModelRefProviderConnectionId(ref);
    if (binding?.model?.id === ref.modelId && (connectionId ? connectionId === binding.connectionId : exactTeam)) {
      model = binding.model;
    } else if (exactTeam) {
      model = currentModel?.id === ref.modelId
        ? currentModel : observed?.availableModels.find(candidate => candidate.id === ref.modelId);
    } else if (teamRef) {
      model = await env.readTeamModel?.({
        ref: teamRef, agentId, sessionId, machineId: env.machineId, credentials: env.credentials, signal: env.signal,
      });
    } else if ('source' in ref && ref.source === 'connected_account' && exactConnectedAccount
      && metadata.lifecycleState !== 'stopped') {
      model = currentModel;
    } else if ('source' in ref && ref.source === 'connected_account') {
      // Pending selection and reopen both need the catalog of the authored sign-in.
      // A model ID alone cannot identify its source.
      const connectedServices = ConnectedServiceBindingsV2Schema.safeParse(metadata.connectedServices);
      if (connectedServices.success && env.readProviderModels) {
        const projection = await env.readProviderModels({
          machineId: env.machineId, agentTargetKey: ref.agentTargetKey,
          connectedServices: connectedServices.data, connectedAccountSourcePurpose: ref.purpose, refreshPolicy: 'current_only',
        });
        if (projection.status === 'error') throw new RpcError(projection.error.code, projection.error.code);
        model = projection.groups.flatMap(group => group.rows).find(({ ref: candidate }) =>
          'source' in candidate && candidate.source === 'connected_account' && areConnectedAccountSessionModelRefsEqual(ref, candidate),
        )?.descriptor;
      }
    } else if (connectionId && env.readProviderModels) {
      const projection = await env.readProviderModels({
        machineId: env.machineId, agentTargetKey: ref.agentTargetKey,
        currentSelection: { agentTargetKey: ref.agentTargetKey, providerConnectionId: connectionId, modelId: ref.modelId },
        sourceConnectionId: connectionId, refreshPolicy: 'current_only',
      });
      if (projection.status === 'error') throw new RpcError(projection.error.code, projection.error.code);
      model = projection.groups.find(group => group.connectionId === connectionId)
        ?.rows.find(row => row.ref.modelId === ref.modelId)?.descriptor;
    }
  } else if (!ref && active && (active.v === 2 || active.selection.providerConnectionId !== null)) {
    model = binding?.model?.id === active.selection.modelId
      ? binding.model
      : observed?.availableModels.find(candidate => candidate.id === active.selection.modelId);
  } else {
    const selectedModelId = ref && !isNativeAutomaticModelSelectionInputV1(ref) ? ref.modelId : null;
    const modelId = selectedModelId ?? observed?.currentModelId ?? 'default';
    // Transition publishes the exact bound descriptor into the same catalog.
    // A bound row with the same name cannot describe the native route.
    const nativeModels = observed?.availableModels.filter(candidate => binding?.model?.id !== candidate.id) ?? [];
    model = currentModel?.id === modelId && binding?.model?.id !== modelId
      ? currentModel
      : findModelOptionForEffectiveModelId(nativeModels, modelId, candidate => candidate.id);
    if (!model && selectedModelId && target && typeof metadata.path === 'string') {
      const catalog = await probeAgentModelsBestEffort({
        agentId, backendTarget: convertBackendTargetRefV2ToV1(target),
        runtimeDescriptorV1: readRuntimeDescriptorV1FromMetadata(metadata) ?? undefined,
        cwd: metadata.path, credentials: env.credentials, signal: env.signal, modelId,
        machineAdmission: env.machineAdmission, savedSecretOperationContext: env.savedSecretOperationContext,
        accountSettings: env.readAccountSettings ? env.readAccountSettings()
          : await resolveAvailableAccountSettings({ credentials: env.credentials, publication: 'invocation', signal: env.signal }),
      });
      if (catalog.source !== 'unavailable') {
        model = findModelOptionForEffectiveModelId(catalog.availableModels, modelId, candidate => candidate.id);
      }
    }
    model ??= findModelOptionForEffectiveModelId(getAgentStaticModels(agentId, { catalogOnly: true }), modelId, candidate => candidate.id);
  }
  const nativeEffortId = readSessionReasoningEffortConfigOptionId(agentId, metadata);
  const sessionControls = (computeSessionConfigOptionControls({ agentId, metadata,
    ...(model ? { modelDescriptors: [model] } : {}) }) ?? []).filter(({ option }) =>
    !ref || !isSessionModelRefSourceBound(ref) || (option.id !== nativeEffortId && option.id !== PROVIDER_REASONING_EFFORT_OPTION_ID),
  );
  const modelControls = computeSessionConfigOptionControlsFromOverride({
    agentId,
    configOptions: model?.modelOptions,
    overrides: resolveSessionConfigOptionOverridesFromMetadata({ metadata, configOptions: model?.modelOptions }),
  }) ?? [];
  const controls = applySessionConfigOptionOverrideRules(
    [...modelControls, ...sessionControls.filter(control => !modelControls.some(modelControl => modelControl.option.id === control.option.id))],
    [...sessionControls, ...modelControls],
  );
  const options = controls.filter(control => !control.disabled && control.option.id !== SESSION_CONTEXT_USAGE_REFRESH_OPTION_ID)
    .map(({ option }) => ({
      id: option.id,
      label: option.name,
      values: resolveSessionConfigOptionChoices(option).map(choice => ({ id: choice.value, label: choice.name })),
    }));
  if (areSameAgentRoutingIdentity(agentId, 'claude')) options.push({
    id: SESSION_CONTEXT_USAGE_REFRESH_OPTION_ID, label: 'Context usage',
    values: [{ id: SESSION_CONTEXT_USAGE_REFRESH_VALUE_ID, label: 'Refresh' }],
  });
  const modelEffort = modelControls.find(control => control.option.id === PROVIDER_REASONING_EFFORT_OPTION_ID)?.option;
  return { options,
    ...(modelEffort || teamRef ? { nativeModelEffortId: nativeEffortId } : {}),
    ...(teamRef && model ? { teamEffortValues: modelEffort ? resolveSessionConfigOptionChoices(modelEffort).map(choice => choice.value) : [] } : {}),
    modelChosenAt: selection?.updatedAt,
  };
}

export async function readSessionConfigOptionChoicesForTarget(sessionId: string, env: SessionConfigOptionControlEnvironment): Promise<SessionConfigOptionChoices> {
  const transport = await resolveSessionTransportContext({
    credentials: env.credentials, idOrPrefix: sessionId, exact: true, reason: 'waitForMetadataUpdate', usage: 'read', signal: env.signal,
  });
  if (!transport.ok) throw new RpcError(transport.code, transport.code);
  const metadata = tryDecryptSessionOwnerMetadataView({
    credentials: env.credentials, rawSession: transport.rawSession, accountEncryptionMode: transport.accountEncryptionCurrentness.mode,
  });
  if (!metadata) throw new RpcError('session_metadata_unavailable', 'session_metadata_unavailable');
  const { options } = await readEffectiveConfigChoices(sessionId, metadata, env);
  return { options };
}

export async function writeSessionConfigOptionForTarget(
  request: SessionConfigOptionRequest, env: SessionConfigOptionControlEnvironment,
): Promise<SessionConfigOptionWriteReceipt> {
  const { sessionId, configId, valueId } = request;
  const updatedAt = Date.now();
  const result = await updateSessionMetadataForTarget({
    credentials: env.credentials, idOrPrefix: sessionId, expectedSessionId: sessionId, currentness: { signal: env.signal },
    updater: async metadata => {
      const agentId = resolveAgentIdFromSessionMetadata(metadata);
      const clearingNativeEffort = valueId === null && agentId && configId !== PROVIDER_REASONING_EFFORT_OPTION_ID
        && readSessionReasoningEffortConfigOptionId(agentId, metadata) === configId;
      const effective = valueId !== null || clearingNativeEffort ? await readEffectiveConfigChoices(sessionId, metadata, env) : null;
      const optionId = effective?.nativeModelEffortId === configId ? PROVIDER_REASONING_EFFORT_OPTION_ID : configId;
      if (valueId !== null && effective) {
        if (optionId === PROVIDER_REASONING_EFFORT_OPTION_ID && effective.teamEffortValues && !effective.teamEffortValues.includes(valueId)) {
          throw new RpcError(
            readSessionStartupFailurePreview(REASONING_EFFORT_NOT_ALLOWED) ?? REASONING_EFFORT_NOT_ALLOWED,
            REASONING_EFFORT_NOT_ALLOWED,
          );
        }
        if (!effective.options.find(option => option.id === optionId)?.values.some(value => value.id === valueId)) {
          const code = optionId === PROVIDER_REASONING_EFFORT_OPTION_ID
            ? 'session_config_option_choice_not_offered' : 'invalid_parameters';
          logger.infoFile('[API] session_config_option_choice_not_offered', { code });
          throw new RpcError(code, code);
        }
      }
      // The Claude runtime consumes a changing metadata value for each refresh.
      const value = optionId === SESSION_CONTEXT_USAGE_REFRESH_OPTION_ID && valueId !== null ? String(updatedAt) : valueId;
      return applyAcpConfigOptionIntentSessionMetadata(metadata, {
        v: 1, configId: optionId, value,
        updatedAt: optionId === PROVIDER_REASONING_EFFORT_OPTION_ID ? Math.max(updatedAt, effective?.modelChosenAt ?? 0) : updatedAt,
      });
    },
  });
  if (!result.ok) throw new RpcError(result.code, result.code);
  return { sessionId, configId, valueId, metadataVersion: result.version };
}
