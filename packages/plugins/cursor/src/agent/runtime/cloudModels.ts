import { isRecord, PluginError } from '@happier-dev/plugin-sdk';
import { readNonBlankOpaqueIdentifier, type AgentSessionModel, type AgentSessionModelOption } from '@happier-dev/plugin-sdk/agents/runtime';

import type { createCursorCloudHttp } from './cloudHttp.js';

export type CursorCloudModelParameter = Readonly<{ id: string; value: string }>;

function readParameters(params: unknown): readonly CursorCloudModelParameter[] | null {
  if (!Array.isArray(params)) return null;
  const result = new Map<string, CursorCloudModelParameter>();
  for (const entry of params) {
    if (!isRecord(entry)) return null;
    const id = readNonBlankOpaqueIdentifier(entry.id);
    if (!id || typeof entry.value !== 'string' || result.has(id)) return null;
    result.set(id, { id, value: entry.value });
  }
  return [...result.values()];
}

function readOptions(value: unknown, defaults: readonly CursorCloudModelParameter[]): readonly AgentSessionModelOption[] {
  if (!Array.isArray(value)) return [];
  const options = new Map<string, AgentSessionModelOption>();
  for (const item of value) {
    if (!isRecord(item) || !Array.isArray(item.values)) continue;
    const id = readNonBlankOpaqueIdentifier(item.id);
    if (!id || options.has(id)) continue;
    const choices = new Map<string, Readonly<{ value: string; name: string }>>();
    for (const choice of item.values) {
      if (!isRecord(choice) || typeof choice.value !== 'string' || !choice.value.trim()) continue;
      choices.set(choice.value, { value: choice.value, name: readNonBlankOpaqueIdentifier(choice.displayName) ?? choice.value });
    }
    if (choices.size === 0) continue;
    const defaultValue = defaults.find(parameter => parameter.id === id)?.value;
    options.set(id, {
      id, name: readNonBlankOpaqueIdentifier(item.displayName) ?? id, type: 'select',
      currentValue: defaultValue !== undefined && choices.has(defaultValue) ? defaultValue : null,
      options: [...choices.values()],
    });
  }
  return [...options.values()];
}

export async function readCursorCloudModels(
  http: Pick<ReturnType<typeof createCursorCloudHttp>, 'json'>,
  signal: AbortSignal,
) {
  const catalog = await http.json('GET', '/v1/models', signal);
  if (!isRecord(catalog) || !Array.isArray(catalog.items)) {
    throw new PluginError({ code: 'cursor_cloud_model_catalog_unavailable', message: 'Cursor Cloud returned an unreadable model catalog.', effectAttempted: false });
  }
  const models = new Map<string, {
    descriptor: AgentSessionModel;
    variants: readonly (readonly CursorCloudModelParameter[])[];
  }>();
  for (const item of catalog.items) {
    if (!isRecord(item)) continue;
    const id = readNonBlankOpaqueIdentifier(item.id);
    if (!id || models.has(id)) continue;
    const name = typeof item.displayName === 'string' ? item.displayName.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    const variants: (readonly CursorCloudModelParameter[])[] = [];
    let defaults: readonly CursorCloudModelParameter[] = [];
    for (const variant of Array.isArray(item.variants) ? item.variants : []) {
      if (!isRecord(variant)) continue;
      const params = readParameters(variant.params);
      if (!params) continue;
      variants.push(params);
      if (variant.isDefault === true) defaults = params;
    }
    const modelOptions = readOptions(item.parameters, defaults);
    models.set(id, { variants, descriptor: {
      id, name: name || id, ...(description ? { description } : {}), searchRank: models.size,
      ...(modelOptions.length === 0 ? {} : { modelOptions }),
    } });
  }
  return models;
}
