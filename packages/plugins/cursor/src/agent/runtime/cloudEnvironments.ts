import { isPluginError, PluginError, type DefinePluginInput } from '@happier-dev/plugin-sdk';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { CloudSavedEnvironmentListV1Schema as output, CloudSavedEnvironmentV1Schema as row,
  defineProtocolObject as object, defineProtocolString as string } from '@happier-dev/plugin-sdk/protocol';
import { createCloudSavedEnvironmentOptionsResource } from '@happier-dev/plugin-sdk/resources';
import { parseScmRemoteUrl } from '@happier-dev/plugin-sdk/scm';
import { z } from 'zod';

import { CURSOR_CLOUD_ENVIRONMENT_ACTION, CURSOR_CLOUD_SESSION_PURPOSE } from '../cloudIdentity.js';
import { createCursorCloudHttp } from './cloudHttp.js';

const { purpose } = CURSOR_CLOUD_SESSION_PURPOSE;
const { pluginId, localId, fieldPath } = CURSOR_CLOUD_ENVIRONMENT_ACTION;
const optionsResourceId = 'cloud-environment-options';
const scope = { policy: 'closed' } as const;
const text = string({ minLength: 1 });
const inputs = object({
  credentialRef: QualifiedConnectedAccountRefSchema,
  repositoryOrigin: text.optional(),
  savedEnvironment: row.optional(),
  query: text.optional(),
  cursor: text.optional(),
}, scope);

// Cursor documents named/unnamed environments and omits the cursor on the last page.
const vendorPage = z.object({
  items: z.array(z.object({
    id: z.string().min(1),
    name: z.string().nullish(),
    repos: z.array(z.object({ url: z.string().min(1) })),
    updatedAt: z.string().min(1).optional(),
    pinned: z.boolean().optional(),
  })),
  nextCursor: z.string().min(1).optional(),
});

function githubRepository(origin: string): string | undefined {
  const remote = parseScmRemoteUrl(origin);
  if (!remote || remote.host !== 'github.com') return undefined;
  if (remote.syntax === 'url' && remote.port !== null
    && remote.port !== (remote.protocol === 'ssh:' ? 22 : 443)) return undefined;
  return /^[\w.-]+\/[\w.-]+$/u.test(remote.path) ? `github.com/${remote.path}` : undefined;
}

function repositoryLabel(repositories: readonly { url: string }[], selected?: string): string | undefined {
  const repo = (selected && repositories.find(({ url }) =>
    githubRepository(url)?.toLowerCase() === selected.toLowerCase())) || repositories[0];
  if (!repo) return undefined;
  const remote = parseScmRemoteUrl(repo.url);
  // Project only Git coordinates. An arbitrary vendor URL may contain user info or query parameters.
  return remote?.syntax === 'url' && remote.protocol === 'https:' ? repo.url : undefined;
}

function invalidResponse() {
  return new PluginError({ code: 'cursor_cloud_environment_response_invalid',
    message: 'Cursor Cloud returned an unreadable environment list.', effectAttempted: false });
}

async function listCursorCloudEnvironments(
  http: Pick<HttpService, 'request'>,
  input: Omit<ReturnType<typeof inputs.parse>, 'credentialRef'>,
  signal: AbortSignal,
): Promise<ReturnType<typeof output.parse>> {
  const repository = input.repositoryOrigin ? githubRepository(input.repositoryOrigin) : undefined;
  // 100 is the vendor's maximum page size. The Action's cursor controls each next read.
  const query = new URLSearchParams({ limit: '100', named: 'true' });
  if (repository) query.set('repo', repository);
  if (input.query) query.set('query', input.query);
  if (input.cursor) query.set('cursor', input.cursor);
  const cloud = createCursorCloudHttp(http);
  signal.throwIfAborted();
  const response = await cloud.request('GET', `/v1/environments?${query}`, signal).catch(error => {
    signal.throwIfAborted();
    if (isPluginError(error)) throw error;
    throw new PluginError({ code: 'cursor_cloud_environment_network_unavailable',
      message: 'Could not reach Cursor Cloud to list environments.', effectAttempted: false });
  });
  signal.throwIfAborted();

  if (response.status === 401 || response.status === 403) {
    throw new PluginError({ code: 'provider_endpoint_auth_required',
      message: 'Cursor Cloud refused to list environments with the selected API key.',
      details: { status: response.status }, effectAttempted: false });
  }
  if (response.status < 200 || response.status >= 300) {
    throw new PluginError({ code: 'cursor_cloud_environment_http_failed',
      message: `Cursor Cloud could not list environments (HTTP ${response.status}).`,
      details: { status: response.status }, effectAttempted: false });
  }

  let payload: unknown;
  try {
    payload = cloud.readJson(response);
  } catch (error) {
    if (error instanceof SyntaxError) throw invalidResponse();
    throw error;
  }
  const parsed = vendorPage.safeParse(payload);
  if (!parsed.success) throw invalidResponse();

  const items = parsed.data.items.flatMap(({ id, name, repos, updatedAt, pinned }) => {
    // The existing launch API selects a named environment.
    if (!name?.trim() || (input.savedEnvironment && id !== input.savedEnvironment.id)) return [];
    const label = repositoryLabel(repos, repository);
    return [{ id, name, ...(label ? { repository: label } : {}),
      ...(updatedAt === undefined ? {} : { updatedAt }), ...(pinned === undefined ? {} : { pinned }) }];
  });
  return { items, ...(parsed.data.nextCursor === undefined ? {} : { nextCursor: parsed.data.nextCursor }) };
}

const run: ActionHandler<ReturnType<typeof inputs.parse>, ReturnType<typeof output.parse>> = (input, context) =>
  listCursorCloudEnvironments(context.services.http, input, context.signal);

export const cursorCloudEnvironmentActions = {
  [localId]: {
    title: 'List Cursor Cloud environments',
    surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
    readOnly: true, returnsContent: 'none',
    dangerLevel: 'safe',
    hostAccess: ['cursor-cloud-session-network', purpose],
    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose }],
    inputSchema: inputs,
    resultSchema: output,
    inputHints: { fields: [{
      path: fieldPath, title: 'Saved environment', widget: 'select',
      inputType: { pluginId, localId: 'cloud-environment' },
    }] },
    run,
  },
} as const;

export const cursorCloudEnvironmentResources = {
  [optionsResourceId]: {
    source: 'dynamic', kind: 'config', scope: 'global', contentType: 'application/json',
    runtime: createCloudSavedEnvironmentOptionsResource({ pluginId, localId }, 'Select a Cursor API key to list cloud environments.', query => {
      const origin = query?.draftInput?.repositoryOrigin;
      return {
        ...(typeof origin === 'string' && origin.trim() ? { repositoryOrigin: origin } : {}),
        ...(query?.cursor ? { cursor: query.cursor } : {}),
      };
    }),
  },
} satisfies NonNullable<DefinePluginInput['resources']>;

export const cursorCloudEnvironmentInputTypes = {
  'cloud-environment': { title: 'Cursor Cloud environment', semantic: 'cursorCloudEnvironment',
    valueSchema: row.jsonSchema, options: { resource: optionsResourceId } },
} satisfies NonNullable<DefinePluginInput['inputTypes']>;
