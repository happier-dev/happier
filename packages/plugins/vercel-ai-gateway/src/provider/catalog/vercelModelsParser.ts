import {
  PROVIDER_REASONING_EFFORT_LEVELS_V1,
  buildProviderReasoningModelOptions,
  providerCatalogFields,
  type ProviderCatalogParser,
  type ProviderCatalogParsedModel,
} from '@happier-dev/plugin-sdk/providers';

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Gateway catalog entries must be objects');
  }
  return value as Record<string, unknown>;
}

function strings(value: unknown): readonly string[] {
  const entries = providerCatalogFields.array(value, 'Gateway catalog metadata');
  if (!entries.every(entry => typeof entry === 'string')) {
    throw new TypeError('Gateway catalog metadata must be an array of strings');
  }
  return entries;
}

/** Gateway owns format decoding; the host owns descriptor admission, dedupe and catalog bounds. */
export const parseVercelModels: ProviderCatalogParser = (body) => {
  const data = providerCatalogFields.array(providerCatalogFields.requiredData(body, 'data'), 'Gateway catalog data');
  const models: ProviderCatalogParsedModel[] = [];
  const languageIds = new Set<string>();
  const virtualRows: Record<string, unknown>[] = [];
  for (const entry of data) {
    const row = record(entry);
    const type = row.type;
    if (type === 'virtual') virtualRows.push(row);
    if (type !== 'language') continue;
    const id = providerCatalogFields.requiredString(row, 'id');
    if (!id.trim()) throw new TypeError('Gateway language model requires an id');
    const name = providerCatalogFields.optionalString(row, 'name');
    const context = providerCatalogFields.contextWindowTokens(row, 'context_window', 'reject');
    const maxOutputTokens = providerCatalogFields.maxOutputTokens(row, 'max_tokens');
    const tags = row.tags === undefined ? [] : strings(row.tags);
    const advertisedEfforts = new Set<string>();
    let hasReasoningControl = false;
    if (row.reasoning_options !== undefined) {
      for (const value of providerCatalogFields.array(row.reasoning_options, 'Gateway reasoning options')) {
        const option = record(value);
        if (option.type === 'effort') {
          for (const effort of strings(option.values)) advertisedEfforts.add(effort);
          hasReasoningControl = true;
        } else if (option.type === 'budget_tokens' || option.type === 'toggle') {
          hasReasoningControl = true;
        }
      }
    }
    // No Gateway default is advertised. Use the shared Happier selection policy.
    const modelOptions = buildProviderReasoningModelOptions({
      supportedLevels: PROVIDER_REASONING_EFFORT_LEVELS_V1.filter(level => advertisedEfforts.has(level)),
    });
    // Gateway language models use provider/model ids. Virtual models are user-defined routes.
    const upstream = /^(?!vmc\/)([^/\s]+)\/([^/\s]+)$/u.exec(id);
    languageIds.add(id);
    models.push({
      id,
      ...(upstream ? { upstreamRef: { vendor: upstream[1]!, vendorModelId: upstream[2]! } } : {}),
      ...(name === undefined ? {} : { name }),
      ...(context === undefined ? {} : { contextWindowTokens: context }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      capabilities: {
        toolRoundTrips: tags.includes('tool-use') ? 'supported' : 'unknown',
        reasoningControls: hasReasoningControl ? 'supported' : 'unknown',
      },
      ...(modelOptions.length ? { modelOptions } : {}),
    });
  }
  for (const row of virtualRows) {
    // The full catalog includes aliases for every modality. Only a paired
    // language model establishes that the alias belongs in the coding picker.
    const target = providerCatalogFields.optionalData(row, 'model_slug');
    if (typeof target !== 'string' || !languageIds.has(target)) continue;
    const id = providerCatalogFields.requiredString(row, 'id');
    if (!/^vmc\/[^/\s]+$/u.test(id)) throw new TypeError('Gateway virtual model requires a vmc/ id');
    const name = providerCatalogFields.optionalString(row, 'name');
    models.push({
      id,
      ...(name === undefined ? {} : { name }),
      capabilities: { toolRoundTrips: 'unknown', reasoningControls: 'unknown' },
    });
  }
  return { models };
};
