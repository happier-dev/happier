import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { readAcpConfigOptionIntentFromMetadata, resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { formatLegacyConfiguredAcpAgentId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { MultiProviderPoolPinV1Schema, type MultiProviderPoolModelV1, type MultiProviderPoolPinV1, type MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { resolveConnectedServicesLaunchAuth } from '@happier-dev/protocol/connect/resolveConnectedServicesLaunchAuthV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionAgentTransitionSelectionV1 } from '@happier-dev/protocol/sessions/agentTransition';
import { buildAcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import { resolveSessionContinuationCurrentAgentId } from './sessionContinuationInspection';

function poolModelAgentId(model: MultiProviderPoolModelV1): string {
  return model.agentTarget.definitionId
    ? formatLegacyConfiguredAcpAgentId(model.agentTarget.definitionId)
    : buildQualifiedPluginContributionKey(model.agentTarget.identity);
}

export function matchMultiProviderPoolModelRow(
  pool: MultiProviderPoolV1,
  legIndex: number,
  matchesModel: (model: MultiProviderPoolModelV1) => boolean,
  readEffort: (optionId: string) => unknown,
): MultiProviderPoolV1['models'][number] | undefined {
  let withoutEffort: MultiProviderPoolV1['models'][number] | undefined;
  let unmatchedEffort = false;
  for (const row of pool.models) {
    const model = row[legIndex];
    if (!model || !matchesModel(model)) continue;
    if (!model.effort) {
      withoutEffort ??= row;
      continue;
    }
    const value = readEffort(model.effort.optionId);
    if (value === model.effort.valueId) return row;
    unmatchedEffort ||= value != null;
  }
  return unmatchedEffort ? undefined : withoutEffort;
}

type PinnedSelection = Readonly<{
  selection: SessionAgentTransitionSelectionV1;
  model: MultiProviderPoolModelV1;
  serviceId: string;
}>;

export function readManualMultiProviderPoolTransitionSelection(sourceMetadata: Record<string, unknown>) {
  const parsed = MultiProviderPoolPinV1Schema.safeParse(sourceMetadata.multiProviderPoolPinV1);
  if (!parsed.success) return null;
  const pin = parsed.data;
  const agentId = resolveSessionContinuationCurrentAgentId(sourceMetadata);
  const selectTarget = createMultiProviderPoolTransitionSelection({ pin, sourceMetadata, sourceAgentId: agentId ?? '' });
  return {
    pin,
    agentId,
    selectTarget: (legIndex: number, nowMs: number) => legIndex === pin.activeLegIndex ? null : selectTarget(legIndex, nowMs),
  };
}

export function createMultiProviderPoolTransitionSelection(input: Readonly<{
  pin: MultiProviderPoolPinV1;
  sourceMetadata: Record<string, unknown>;
  sourceAgentId: string;
}>): (targetLegIndex: number, nowMs: number) => PinnedSelection | null {
  const { activeLegIndex, pool } = input.pin;
  const row = matchMultiProviderPoolModelRow(pool, activeLegIndex, model => {
    if (!areSameAgentRoutingIdentity(poolModelAgentId(model), input.sourceAgentId)) return false;
    const modelSelection = resolveSessionModelSelectionFromMetadata(input.sourceMetadata, buildBackendTargetKeyV2(model.agentTarget));
    return modelSelection?.ref.modelId === model.modelId;
  }, optionId => readAcpConfigOptionIntentFromMetadata(input.sourceMetadata, optionId)?.value);
  return (targetLegIndex, nowMs) => projectPinnedLeg(pool, row, targetLegIndex, nowMs);
}

function projectPinnedLeg(
  pool: MultiProviderPoolV1,
  row: MultiProviderPoolV1['models'][number] | undefined,
  targetLegIndex: number,
  nowMs: number,
): PinnedSelection | null {
  const leg = pool.legs[targetLegIndex];
  if (!leg) return null;
  const model = row?.[targetLegIndex] ?? leg.fallback;
  if (!model) return null;

  const serviceId = buildQualifiedPluginContributionKey(leg.group.service);
  const bindings = resolveConnectedServicesLaunchAuth({
    intent: { kind: 'connected', serviceId, selection: 'group', id: leg.group.groupId },
    supportedServiceIds: [serviceId],
    inventory: null,
  });
  if (!bindings) return null;

  return {
    serviceId,
    model,
    selection: {
      v: 1,
      agentId: poolModelAgentId(model),
      modelId: model.modelId,
      connectedServices: bindings,
      ...(model.effort ? { sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
        updatedAt: nowMs,
        overrides: { [model.effort.optionId]: { updatedAt: nowMs, value: model.effort.valueId } },
      }) } : {}),
    },
  };
}
