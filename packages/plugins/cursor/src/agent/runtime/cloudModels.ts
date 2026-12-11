import { isRecord, PluginError } from '@happier-dev/plugin-sdk';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/plugin-sdk/agents/runtime';

import type { createCursorCloudHttp } from './cloudHttp.js';

export async function readCursorCloudModels(
  http: Pick<ReturnType<typeof createCursorCloudHttp>, 'json'>,
  signal: AbortSignal,
) {
  const catalog = await http.json('GET', '/v1/models', signal);
  if (!isRecord(catalog) || !Array.isArray(catalog.items)) {
    throw new PluginError({ code: 'cursor_cloud_model_catalog_unavailable', message: 'Cursor Cloud returned an unreadable model catalog.', effectAttempted: false });
  }
  const models = new Map<string, { id: string; name: string; description?: string; searchRank: number }>();
  for (const item of catalog.items) {
    if (!isRecord(item)) continue;
    const id = readNonBlankOpaqueIdentifier(item.id);
    if (!id || models.has(id)) continue;
    const name = typeof item.displayName === 'string' ? item.displayName.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    models.set(id, { id, name: name || id, ...(description ? { description } : {}), searchRank: models.size });
  }
  return models;
}
