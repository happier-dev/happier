import type {
  AgentSessionModel,
  AgentSessionModelsSnapshot,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { PI_PROVIDER_ID } from '../providerBinding.js';
import { normalizePiThinkingLevel } from '../../protocol/thinking.js';

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function normalizeThinkingEffort(value: unknown) {
  return readString(value)?.toLowerCase() === 'max' ? 'xhigh' : normalizePiThinkingLevel(value);
}

export function qualifyPiModelId(providerRaw: unknown, modelIdRaw: unknown, providerModelId?: string): string | null {
  const provider = readString(providerRaw);
  const modelId = readString(modelIdRaw);
  if (!provider || !modelId) return null;
  if (provider === PI_PROVIDER_ID && modelId === providerModelId) return providerModelId;
  const providerPrefix = `${provider}/`;
  return modelId.startsWith(providerPrefix) ? modelId : `${providerPrefix}${modelId}`;
}

export function parsePiModelId(id: string): Readonly<{ provider: string; modelId: string }> {
  const separator = id.indexOf('/');
  return separator < 0
    ? { provider: 'default', modelId: id }
    : { provider: id.slice(0, separator), modelId: id.slice(separator + 1) };
}

export function createPiModelCatalogEntry(params: Readonly<{
  providerModelId?: string;
  provider: unknown;
  modelId: unknown;
  name?: unknown;
  label?: unknown;
  rank?: unknown;
  supportsThinking?: boolean;
  thinkingEffort?: unknown;
}>): AgentSessionModel | null {
  const provider = readString(params.provider);
  const id = qualifyPiModelId(provider, params.modelId, params.providerModelId);
  if (!provider || !id) return null;
  const name = readString(params.name) ?? parsePiModelId(id).modelId;
  const label = readString(params.label);

  return {
    id,
    name: label ? `${name} (${label})` : name,
    description: provider,
    ...(typeof params.rank === 'number' && Number.isFinite(params.rank) ? { searchRank: params.rank } : {}),
    ...(params.supportsThinking === true ? {
      modelOptions: [{
        id: 'reasoning_effort',
        name: 'Thinking',
        type: 'select',
        currentValue: normalizeThinkingEffort(params.thinkingEffort),
        options: [
          { value: 'off', name: 'Off' },
          { value: 'minimal', name: 'Minimal' },
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Max' },
        ],
      }],
    } : {}),
  };
}

export function buildPiRuntimeModelsSnapshot(params: Readonly<{
  providerConnectionId?: string;
  providerModelId?: string;
  state: unknown;
  availableModels?: unknown;
  previous?: AgentSessionModelsSnapshot;
  observedAt?: number;
}>): AgentSessionModelsSnapshot | null {
  const state = readRecord(params.state);
  const current = readRecord(state?.model);
  const currentModelId = qualifyPiModelId(current?.provider, current?.id, params.providerModelId);
  const thinkingEffort = normalizeThinkingEffort(state?.thinkingLevel);
  const previousModels = params.previous?.models;
  let models = params.previous?.observedAt === 0 ? null : previousModels ?? null;
  if (params.availableModels !== undefined) {
    const available = readRecord(params.availableModels);
    if (!Array.isArray(available?.models)) return null;
    const rows = available.models;
    const previousById = new Map(previousModels?.map((model) => [model.id, model]));
    models = rows.flatMap((row) => {
      const model = readRecord(row);
      if (!model) return [];
      const entry = createPiModelCatalogEntry({
        providerModelId: params.providerModelId,
        provider: model.provider,
        modelId: model.id,
        name: model.name,
        label: model.label,
        rank: model.rank,
        supportsThinking: model.reasoning === true,
        thinkingEffort: qualifyPiModelId(model.provider, model.id, params.providerModelId) === currentModelId ? thinkingEffort : null,
      });
      if (!entry) return [];
      const previous = previousById.get(entry.id);
      // These are the variable fields produced by this catalog; option labels and values are fixed above.
      return previous && previous.name === entry.name && previous.description === entry.description
        && previous.searchRank === entry.searchRank
        && previous.modelOptions?.[0]?.currentValue === entry.modelOptions?.[0]?.currentValue
        ? [previous] : [entry];
    });
    if (rows.length > 0 && models.length === 0) return null;
  } else if (models) {
    // State refreshes update the normalized catalog, without re-reading the native observation.
    models = models.map((model) => {
      const thinking = model.modelOptions?.[0];
      const currentValue = model.id === currentModelId ? thinkingEffort : null;
      return !thinking || thinking.currentValue === currentValue ? model : {
        ...model,
        modelOptions: [{ ...thinking, currentValue }],
      };
    });
  } else if (currentModelId) {
    const currentModel = createPiModelCatalogEntry({
      providerModelId: params.providerModelId,
      provider: current?.provider,
      modelId: current?.id,
      name: current?.name,
      supportsThinking: current?.reasoning === true || (current?.reasoning !== false && thinkingEffort !== null && thinkingEffort !== 'off'),
      thinkingEffort,
    });
    const previous = previousModels?.[0];
    if (currentModel) {
      models = [previous && previous.id === currentModel.id && previous.name === currentModel.name
        && previous.modelOptions?.[0]?.currentValue === currentModel.modelOptions?.[0]?.currentValue
        && Boolean(previous.modelOptions) === Boolean(currentModel.modelOptions) ? previous : currentModel];
    }
  }
  if (models && previousModels && models.length === previousModels.length
    && models.every((model, index) => model === previousModels[index])) {
    models = previousModels;
  }
  const observedAt = params.observedAt ?? params.previous?.observedAt ?? (currentModelId ? 0 : undefined);
  const effort = params.providerConnectionId && currentModelId && currentModelId === params.providerModelId
    ? { modelId: currentModelId, providerConnectionId: params.providerConnectionId,
      value: normalizePiThinkingLevel(state?.thinkingLevel) }
    : undefined;
  const previousEffort = params.previous?.currentReasoningEffort;
  if (params.previous && params.previous.models === models
    && params.previous.currentModelId === (currentModelId ?? undefined)
    && params.previous.observedAt === observedAt
    && previousEffort?.modelId === effort?.modelId
    && previousEffort?.providerConnectionId === effort?.providerConnectionId
    && previousEffort?.value === effort?.value) return params.previous;
  return {
    models,
    // Registry refresh and configured auth establish candidates, not account entitlement.
    catalogConfidence: 'account_unverified',
    ...(currentModelId ? { currentModelId, currentModelEvidence: 'provider_observed' as const } : {}),
    ...(observedAt !== undefined ? { observedAt } : {}),
    ...(effort ? { currentReasoningEffort: effort } : {}),
  };
}
