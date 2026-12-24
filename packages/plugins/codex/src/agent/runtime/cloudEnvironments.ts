import { isPluginError, PluginError, type DefinePluginInput } from '@happier-dev/plugin-sdk';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import {
  CloudSavedEnvironmentListV1Schema as output, CloudSavedEnvironmentV1Schema as row,
  defineProtocolObject as object, defineProtocolString as string,
} from '@happier-dev/plugin-sdk/protocol';
import { createCloudSavedEnvironmentOptionsResource } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod';

import { CODEX_CLOUD_ENVIRONMENT_ACTION, CODEX_CLOUD_ORIGIN } from '../../connectedAccounts/service.js';

const { pluginId, localId, fieldPath } = CODEX_CLOUD_ENVIRONMENT_ACTION;
const optionsResourceId = 'cloud-environment-options';
export const CODEX_CLOUD_ENVIRONMENT_PURPOSE = 'codex-cloud-environments';

const closed = { policy: 'closed' } as const;
const text = string({ minLength: 1 });
const inputs = object({
  credentialRef: QualifiedConnectedAccountRefSchema,
  savedEnvironment: row.optional(),
  query: text.optional(),
}, closed);

// Codex 0.177.1's CatalogEntry and Page serde declarations use camelCase JSON.
const vendorPage = z.object({
  data: z.array(z.object({
    id: z.string(),
    name: z.string(),
    status: z.string(),
    latestReadyVersionId: z.string().nullish(),
    versionRevision: z.number().int().nonnegative().nullish(),
  })),
  nextCursor: z.string().nullish(),
});

function invalidResponse() {
  return new PluginError({ code: 'codex_cloud_environment_response_invalid',
    message: 'Codex Cloud returned an unreadable environment list.', effectAttempted: false });
}

async function readPage(http: Pick<HttpService, 'request'>, scope: 'user' | 'workspace', cursor: string | null, signal: AbortSignal) {
  const params = new URLSearchParams({ scope, limit: '100', omitDraft: 'true' });
  if (cursor !== null) params.set('cursor', cursor);
  signal.throwIfAborted();
  const response = await http.request({
    url: `${CODEX_CLOUD_ORIGIN}/v2/environment-configs?${params}`,
    method: 'GET',
    redirect: 'error',
    headers: { Accept: 'application/json', 'x-openai-product-sku': 'codex' },
    credentialBinding: { kind: 'connectedAccountPurpose', purpose: CODEX_CLOUD_ENVIRONMENT_PURPOSE,
      method: 'GET', origin: CODEX_CLOUD_ORIGIN, headerNames: ['authorization', 'chatgpt-account-id'] },
  }, { signal }).catch(error => {
    signal.throwIfAborted();
    if (isPluginError(error)) throw error;
    throw new PluginError({ code: 'codex_cloud_environment_network_unavailable',
      message: 'Could not reach Codex Cloud to list environments.', effectAttempted: false });
  });
  signal.throwIfAborted();
  if (response.status === 401 || response.status === 403) {
    throw new PluginError({ code: 'provider_endpoint_auth_required',
      message: 'Codex Cloud refused to list environments for the selected ChatGPT account.',
      details: { status: response.status }, effectAttempted: false });
  }
  if (response.status < 200 || response.status >= 300) {
    throw new PluginError({ code: 'codex_cloud_environment_http_failed',
      message: `Codex Cloud could not list environments (HTTP ${response.status}).`,
      details: { status: response.status }, effectAttempted: false });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(response.body));
  } catch {
    throw invalidResponse();
  }
  const parsed = vendorPage.safeParse(payload);
  if (!parsed.success) throw invalidResponse();
  return parsed.data;
}

type CloudSavedEnvironment = ReturnType<typeof row.parse>;

async function readScope(
  http: Pick<HttpService, 'request'>,
  scope: 'user' | 'workspace',
  signal: AbortSignal,
): Promise<CloudSavedEnvironment[]> {
  const entries: CloudSavedEnvironment[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await readPage(http, scope, cursor, signal);
    for (const { id, name, status, latestReadyVersionId, versionRevision } of page.data) {
      if (!id || id === 'asenvcfg_base' || !name.trim() || latestReadyVersionId == null || (versionRevision ?? 0) <= 1
        || (status !== 'ready' && status !== 'pending' && status !== 'failed')) continue;
      entries.push({ id, name, ...(scope === 'workspace' ? { shared: true } : {}) });
    }
    cursor = page.nextCursor ?? null;
    if (cursor !== null) {
      // The vendor client rejects a cursor that leads back to an already requested page.
      if (seenCursors.has(cursor)) throw invalidResponse();
      seenCursors.add(cursor);
    }
  } while (cursor !== null);
  return entries;
}

const run: ActionHandler<ReturnType<typeof inputs.parse>, ReturnType<typeof output.parse>> = async (input, context) => {
  const [userEntries, workspaceEntries] = await Promise.all([
    readScope(context.services.http, 'user', context.signal),
    readScope(context.services.http, 'workspace', context.signal),
  ]);
  const environments = new Map<string, CloudSavedEnvironment>();
  for (const entry of userEntries) {
    if (!environments.has(entry.id)) environments.set(entry.id, entry);
  }
  for (const entry of workspaceEntries) {
    if (!environments.has(entry.id)) environments.set(entry.id, entry);
  }
  const query = input.query?.trim().toLowerCase();
  const items = [...environments.values()].filter(({ id, name }) =>
    (!input.savedEnvironment || input.savedEnvironment.id === id) && (!query || name.toLowerCase().includes(query)));
  return { items };
};

export const codexCloudEnvironmentActions = {
  [localId]: {
    readsAccountContent: true,
    title: { key: 'plugins.codex.text.listCodexCloudEnvironments', fallback: 'List Codex Cloud environments' },
    surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
    placementBindings: [],
    readOnly: true, returnsContent: 'none',
    dangerLevel: 'safe',
    hostAccess: ['codex-cloud-environment-network', CODEX_CLOUD_ENVIRONMENT_PURPOSE],
    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: CODEX_CLOUD_ENVIRONMENT_PURPOSE }],
    inputSchema: inputs,
    resultSchema: output,
    inputHints: { fields: [{
      path: fieldPath, title: { key: 'bundledPlugins.shared.savedEnvironment', fallback: 'Saved environment' }, widget: 'select',
      inputType: { pluginId, localId: 'cloud-environment' },
    }] },
    run,
  },
} as const;

export const codexCloudEnvironmentResources = {
  [optionsResourceId]: {
    source: 'dynamic', kind: 'config', scope: 'global', contentType: 'application/json',
    runtime: createCloudSavedEnvironmentOptionsResource({ pluginId, localId }, 'Select a ChatGPT account to list Codex Cloud environments.'),
  },
} satisfies NonNullable<DefinePluginInput['resources']>;

export const codexCloudEnvironmentInputTypes = {
  'cloud-environment': { title: { key: 'plugins.codex.text.codexCloudEnvironment', fallback: 'Codex Cloud environment' }, semantic: 'codexCloudEnvironment',
    valueSchema: row.jsonSchema, options: { resource: optionsResourceId } },
} satisfies NonNullable<DefinePluginInput['inputTypes']>;
