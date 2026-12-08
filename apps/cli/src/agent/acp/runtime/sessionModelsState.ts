import type { Metadata } from '@/api/types';
import { isDeepStrictEqual } from 'node:util';
import { reconcileAcpCatalogRows } from '@/agent/acp/reconcileAcpCatalogRows';
import { updateMetadataBestEffort } from '@/api/session/sessionWritesBestEffort';
import { normalizeAcpConfigOptionChoices } from '@/agent/acp/configOptionChoiceNormalization';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';
import { readNewestSessionModelsMetadataStateV1 } from '@happier-dev/agents';

type NormalizedConfigOptionValue = string | number | boolean | null;

export type NormalizedConfigOption = {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: string;
  currentValue: NormalizedConfigOptionValue;
  options?: Array<{
    value: NormalizedConfigOptionValue;
    name: string;
    description?: string;
  }>;
};

type AcpSessionModelsState = NonNullable<Metadata['acpSessionModelsV1']>;
type AcpSessionModel = AcpSessionModelsState['availableModels'][number];

function normalizeOptionToken(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s_-]+/g, '-')
    : typeof value === 'number' && Number.isFinite(value) ? String(value)
    : typeof value === 'boolean' ? String(value)
    : '';
}

export function isAcpModelScopedConfigOption(option: Readonly<{
  id?: unknown;
  name?: unknown;
  category?: unknown;
}>): boolean {
  const category = normalizeOptionToken(option.category);
  if (category === 'model-config' || category === 'model-option' || category === 'thought-level') return true;

  const id = normalizeOptionToken(option.id);
  const name = normalizeOptionToken(option.name);
  return id === 'reasoning-effort'
    || id === 'reasoning'
    || id === 'effort'
    || id === 'thought-level'
    || id === 'service-tier'
    || id === 'fast'
    || id === 'thinking'
    || id === 'context'
    || id === 'context-size'
    || id === 'context-window'
    || name === 'reasoning-effort'
    || name === 'reasoning'
    || name === 'thought-level'
    || name === 'thinking'
    || name === 'fast'
    || name === 'context';
}

/** Current-session options are authoritative only for the observed model. */
export function applyObservedAcpModelOptions<
  TOption extends Readonly<{ id: string }>,
  TModel extends Readonly<{ id: string; modelOptions?: ReadonlyArray<TOption> }>,
>(
  models: ReadonlyArray<TModel>,
  currentModelId: unknown,
  observedOptions: ReadonlyArray<TOption>,
  previousModels: ReadonlyArray<TModel> = [],
): TModel[] {
  const previousById = new Map(previousModels.map((model) => [model.id, model]));
  const catalogModels = models.map((model) => {
    if (model.id === 'default') return model;
    const previous = previousById.get(model.id);
    return previous ? { ...previous, ...model } : model;
  });
  return reconcileAcpCatalogRows(previousModels, catalogModels.map((model) => {
    if (model.id === 'default' || model.id !== currentModelId) return model;
    return { ...model, modelOptions: observedOptions.length > 0
      ? reconcileAcpCatalogRows(previousById.get(model.id)?.modelOptions, [...observedOptions])
      : undefined };
  }));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeConfigOptionValue(value: unknown): NormalizedConfigOptionValue | null {
  return typeof value === 'string' ? value
    : typeof value === 'number' && Number.isFinite(value) ? value
    : typeof value === 'boolean' ? value
    : null;
}

export function normalizeConfigOptionsArray(raw: unknown): NormalizedConfigOption[] {
  if (!Array.isArray(raw)) return [];

  const out: NormalizedConfigOption[] = [];
  for (const entry of raw) {
    const o = asRecord(entry);
    const id = readNonBlankSessionControlIdentifier(o?.id) ?? '';
    const name = typeof o?.name === 'string' ? String(o.name).trim() : '';
    const type = typeof o?.type === 'string' ? String(o.type).trim() : '';
    if (!id || !name || !type) continue;

    const description = typeof o?.description === 'string' ? String(o.description).trim() : '';
    const category = typeof o?.category === 'string' ? String(o.category).trim() : '';
    const currentValueRaw = o?.currentValue;
    const currentValue = normalizeConfigOptionValue(currentValueRaw);

    const optionsRaw = o?.options;
    const options = Array.isArray(optionsRaw)
      ? normalizeAcpConfigOptionChoices(optionsRaw, normalizeConfigOptionValue)
      : [];

    out.push({
      id,
      name,
      type,
      currentValue,
      ...(description ? { description } : {}),
      ...(category ? { category } : {}),
      ...(options.length > 0 || (Array.isArray(optionsRaw) && optionsRaw.length === 0) ? { options } : {}),
    });
  }

  return out;
}

export function collectAcpModelScopedConfigOptions(
  configOptions: ReadonlyArray<NormalizedConfigOption>,
): NormalizedConfigOption[] {
  return configOptions.filter(isAcpModelScopedConfigOption);
}

function normalizeAcpSessionModel(raw: unknown): AcpSessionModel | null {
  const model = asRecord(raw);
  if (!model) return null;

  const idRaw = model.id ?? model.modelId;
  const nameRaw = model.name;
  if (typeof idRaw !== 'string' || typeof nameRaw !== 'string') return null;

  const descriptionRaw = model.description;
  const contextWindowTokensRaw = model.contextWindowTokens;
  const modelOptions = normalizeConfigOptionsArray(model.modelOptions ?? model.model_options);
  return {
    id: idRaw,
    name: nameRaw,
    ...(typeof descriptionRaw === 'string' ? { description: descriptionRaw } : {}),
    ...(typeof contextWindowTokensRaw === 'number'
      && Number.isInteger(contextWindowTokensRaw)
      && contextWindowTokensRaw > 0
      ? { contextWindowTokens: contextWindowTokensRaw }
      : {}),
    ...(modelOptions.length > 0 ? { modelOptions } : {}),
  };
}

function normalizeAcpSessionModels(raw: unknown): AcpSessionModel[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeAcpSessionModel)
    .filter((model): model is AcpSessionModel => model !== null);
}

export type AcpSessionModelObservation = Readonly<{
  currentModelId?: string;
  availableModels?: AcpSessionModel[];
  modelOptions?: NormalizedConfigOption[];
  observedAt: number;
  modelEvidence?: 'request_ack' | 'options_ack';
}>;

export function readAcpConfigModelEvidence(
  raw: unknown,
  modelConfigId: string | undefined,
): AcpSessionModelObservation['modelEvidence'] {
  const payload = asRecord(raw);
  if (payload?.modelEvidence !== 'request_ack') return undefined;
  return modelConfigId !== undefined && payload.acknowledgedConfigId === modelConfigId ? 'request_ack' : 'options_ack';
}

export function readAcpSessionModelObservation(
  raw: unknown,
  requireAvailableModels = false,
): AcpSessionModelObservation | null {
  const payload = asRecord(raw);
  const currentModelId = readNonBlankSessionControlIdentifier(payload?.currentModelId);
  if (!currentModelId) return null;

  const modelsRaw = payload?.availableModels;
  if (!Array.isArray(modelsRaw) && (requireAvailableModels || modelsRaw !== undefined)) return null;
  const availableModels = Array.isArray(modelsRaw) ? normalizeAcpSessionModels(modelsRaw) : undefined;
  if (Array.isArray(modelsRaw) && modelsRaw.length > 0 && availableModels?.length === 0) return null;
  const observedAt = typeof payload?.observedAt === 'number'
    && Number.isFinite(payload.observedAt) && payload.observedAt >= 0
    ? payload.observedAt
    : Date.now();
  return {
    currentModelId,
    availableModels,
    observedAt,
    ...(payload?.modelEvidence === 'request_ack' || payload?.modelEvidence === 'options_ack'
      ? { modelEvidence: payload.modelEvidence }
      : {}),
  };
}

export function readAcpSessionModelsMetadata(
  metadata: Metadata | null,
  provider: string,
): AcpSessionModelsState | null {
  const state = readNewestSessionModelsMetadataStateV1(metadata as unknown as Record<string, unknown> | null);
  return state?.provider === provider ? state as AcpSessionModelsState : null;
}

export function applyAcpSessionModelObservation(
  provider: string,
  previous: AcpSessionModelsState | null,
  observation: AcpSessionModelObservation,
): AcpSessionModelsState | null {
  const currentModelId = observation.currentModelId ?? previous?.currentModelId;
  if (!currentModelId) return null;

  const catalog = observation.availableModels ?? previous?.availableModels ?? [];
  const availableModels = observation.modelOptions
    ? applyObservedAcpModelOptions(catalog, currentModelId, observation.modelOptions, previous?.availableModels)
    : reconcileAcpCatalogRows(previous?.availableModels, catalog);
  if (previous?.currentModelId === currentModelId && isDeepStrictEqual(previous.availableModels, availableModels)) {
    return previous;
  }
  return {
    v: 1,
    provider,
    // Current-model telemetry does not establish or renew catalog freshness.
    updatedAt: observation.availableModels ? observation.observedAt : previous?.updatedAt ?? 0,
    currentModelId,
    availableModels,
  };
}

export function applyAcpSessionModelObservationToMetadata(
  metadata: Metadata,
  provider: string,
  observation: AcpSessionModelObservation,
): Metadata {
  const previous = readAcpSessionModelsMetadata(metadata, provider);
  const next = applyAcpSessionModelObservation(provider, previous, observation);
  return next && next !== previous
    ? { ...metadata, sessionModelsV1: next, acpSessionModelsV1: next }
    : metadata;
}

export function publishAcpSessionModelsState(params: Readonly<{
  session: Readonly<{ updateMetadata: (updater: (metadata: Metadata) => Metadata) => Promise<void> | void }>;
  provider: string;
  payload: unknown;
  logPrefix: string;
  reason: string;
}>): void {
  const observation = readAcpSessionModelObservation(params.payload);
  if (!observation) return;
  updateMetadataBestEffort(
    params.session,
    (metadata) => applyAcpSessionModelObservationToMetadata(metadata, params.provider, observation),
    params.logPrefix,
    params.reason,
  );
}
