import type { ConnectedAccountPortableReadContext } from '@happier-dev/plugin-sdk/connected-accounts';

type KimiModelEntry = Readonly<{
  id: string;
  limit: Readonly<{ context: number }>;
  display_name?: string;
  protocol?: string;
  modalities?: Readonly<{ input?: readonly string[] }>;
  supports_tool_use?: boolean;
  tools?: Readonly<{ dynamic_load?: boolean }>;
  reasoning?: Readonly<{ type: string; effort?: Readonly<{ valid?: readonly string[]; default?: string }> }>;
}>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function parseKimiModelResponse(value: unknown): readonly KimiModelEntry[] | null {
  if (!isPlainRecord(value) || !Array.isArray(value.data)) return null;
  const entries: KimiModelEntry[] = [];
  for (const raw of value.data) {
    if (!isPlainRecord(raw)) return null;
    if (typeof raw.id !== 'string' || raw.id.length < 1) return null;
    if (!isPlainRecord(raw.limit)) return null;
    const context = Number(raw.limit.context);
    if (!Number.isInteger(context) || context <= 0) return null;
    if (raw.display_name !== undefined && typeof raw.display_name !== 'string') return null;
    if (raw.protocol !== undefined && typeof raw.protocol !== 'string') return null;
    if (raw.supports_tool_use !== undefined && typeof raw.supports_tool_use !== 'boolean') return null;
    let modalities: KimiModelEntry['modalities'];
    if (raw.modalities !== undefined) {
      if (!isPlainRecord(raw.modalities)) return null;
      if (raw.modalities.input !== undefined && !isStringArray(raw.modalities.input)) return null;
      modalities = raw.modalities.input !== undefined ? { input: raw.modalities.input } : {};
    }
    let tools: KimiModelEntry['tools'];
    if (raw.tools !== undefined) {
      if (!isPlainRecord(raw.tools)) return null;
      if (raw.tools.dynamic_load !== undefined && typeof raw.tools.dynamic_load !== 'boolean') return null;
      tools = raw.tools.dynamic_load !== undefined ? { dynamic_load: raw.tools.dynamic_load } : {};
    }
    let reasoning: KimiModelEntry['reasoning'];
    if (raw.reasoning !== undefined) {
      if (!isPlainRecord(raw.reasoning) || typeof raw.reasoning.type !== 'string') return null;
      let effort: NonNullable<KimiModelEntry['reasoning']>['effort'];
      if (raw.reasoning.effort !== undefined) {
        if (!isPlainRecord(raw.reasoning.effort)) return null;
        if (raw.reasoning.effort.valid !== undefined && !isStringArray(raw.reasoning.effort.valid)) return null;
        if (raw.reasoning.effort.default !== undefined && typeof raw.reasoning.effort.default !== 'string') return null;
        effort = {
          ...(raw.reasoning.effort.valid !== undefined ? { valid: raw.reasoning.effort.valid } : {}),
          ...(raw.reasoning.effort.default !== undefined ? { default: raw.reasoning.effort.default } : {}),
        };
      }
      reasoning = { type: raw.reasoning.type, ...(effort !== undefined ? { effort } : {}) };
    }
    entries.push({
      id: raw.id,
      limit: { context },
      ...(raw.display_name !== undefined ? { display_name: raw.display_name } : {}),
      ...(raw.protocol !== undefined ? { protocol: raw.protocol } : {}),
      ...(modalities !== undefined ? { modalities } : {}),
      ...(raw.supports_tool_use !== undefined ? { supports_tool_use: raw.supports_tool_use } : {}),
      ...(tools !== undefined ? { tools } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
    });
  }
  return entries;
}
export function modelSelectionRequired(): never {
  throw Object.assign(new Error('Choose a model available to the selected Kimi account.'), { code: 'model_selection_required' });
}
/** Model IDs and capabilities come from this credential's /models response, never another home. */
export function buildKimiSelectedModelConfig(value: unknown, apiBase: string, defaultModel?: string) {
  const parsed = parseKimiModelResponse(value);
  if (!parsed || !parsed.length) return modelSelectionRequired();
  const models: Record<string, { max_context_size: number } & Record<string, unknown>> = {};
  for (const model of parsed) {
    const capabilities: string[] = [];
    if (model.reasoning?.type === 'only' || model.reasoning?.type === 'both') capabilities.push('thinking');
    if (model.reasoning?.type === 'only') capabilities.push('always_thinking');
    if (model.modalities?.input?.includes('image')) capabilities.push('image_in');
    if (model.modalities?.input?.includes('video')) capabilities.push('video_in');
    if (model.supports_tool_use !== false) capabilities.push('tool_use');
    if (model.tools?.dynamic_load === true) capabilities.push('dynamically_loaded_tools');
    models[`kimi-code/${model.id}`] = { provider: 'happier:kimi-code', model: model.id,
      max_context_size: model.limit.context, capabilities,
      ...(model.display_name ? { display_name: model.display_name } : {}),
      ...(model.protocol === 'anthropic' ? { protocol: 'anthropic' } : model.protocol === 'response' ? { protocol: 'openai_responses' } : {}),
      ...(model.protocol === 'anthropic' ? { beta_api: true, ...(capabilities.includes('thinking') ? { adaptive_thinking: true } : {}) } : {}),
      ...(model.reasoning?.effort?.valid ? { support_efforts: model.reasoning.effort.valid } : {}),
      ...(model.reasoning?.effort?.default ? { default_effort: model.reasoning.effort.default } : {}),
    };
  }
  const selected = defaultModel ?? Object.keys(models)[0]!;
  if (!Object.hasOwn(models, selected)) return modelSelectionRequired();
  return { default_model: selected, models,
    providers: { 'happier:kimi-code': { type: 'kimi', base_url: apiBase, api_key_env: 'HAPPIER_KIMI_ACCESS_TOKEN' } } };
}

export async function requestKimiModels(input: Readonly<{
  http: ConnectedAccountPortableReadContext['services']['http']; apiBase: string; token: string;
  deviceId: string | null; signal: AbortSignal;
}>) {
  return input.http.request({ url: `${input.apiBase.replace(/\/+$/u, '')}/models`, method: 'GET', redirect: 'error',
    headers: { Authorization: `Bearer ${input.token}`, ...(input.deviceId ? { 'X-Msh-Device-Id': input.deviceId } : {}) },
  }, { signal: input.signal });
}
