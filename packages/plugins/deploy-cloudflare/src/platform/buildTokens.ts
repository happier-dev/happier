import { createHash } from 'node:crypto';
import { PluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { isObject } from '../connectedAccounts/probe.js';
import { cloudflareHasNextPage, CloudflareProviderRefusal } from './cloudflareRoutes.js';
import { request, type DeploymentContext } from './deploymentHttp.js';

export const workerBuildTokenChoicePath = 'providerEnvironment.selection.builds.buildTokenChoice';
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

async function readPage(context: DeploymentContext, accountId: string, page: number) {
  const reply = await request(context, accountId, `/builds/tokens?page=${page}`, 'link');
  if ('code' in reply) throw new PluginError({ code: reply.code, retryable: reply.retryable,
    details: { phase: reply.phase }, failureCause: projectActionFailureCauseV1(reply, 'deployment.cloudflare.link') });
  if (!Array.isArray(reply.value)) throw new PluginError({ code: 'provider_response_invalid' });
  let hasNext: boolean;
  try {
    hasNext = cloudflareHasNextPage({ result: projectNativeJsonValueForTransport(reply.value),
      ...(reply.resultInfo === undefined ? {} : { result_info: projectNativeJsonValueForTransport(reply.resultInfo) }),
    }, page, 'list Workers Builds tokens');
  } catch (error) {
    if (error instanceof CloudflareProviderRefusal) throw new PluginError({ code: 'provider_response_invalid' });
    throw error;
  }
  const rows = reply.value.flatMap(row => {
    if (!isObject(row) || typeof row.build_token_uuid !== 'string' || !uuidPattern.test(row.build_token_uuid)) return [];
    const uuid = row.build_token_uuid;
    const name = typeof row.build_token_name === 'string' ? row.build_token_name.trim() : '';
    const includesProviderId = name.toLowerCase().includes(uuid.toLowerCase())
      || (typeof row.cloudflare_token_id === 'string' && row.cloudflare_token_id !== '' && name.includes(row.cloudflare_token_id));
    const label = name && !includesProviderId ? name : 'Build token';
    // A picker value works only against the current Account's provider list. It never carries the native UUID.
    const value = createHash('sha256').update(JSON.stringify(['cloudflare-worker-build', accountId, uuid.toLowerCase()])).digest('base64url');
    return [{ uuid, value, label }];
  });
  return { rows, hasNext };
}

export async function readWorkerBuildTokenChoices(context: DeploymentContext, accountId: string, page: number, query?: string) {
  const { rows, hasNext } = await readPage(context, accountId, page);
  const search = query?.toLocaleLowerCase();
  return { options: rows.filter(row => !search || row.label.toLocaleLowerCase().includes(search))
    .map(({ value, label }) => ({ value, label })), ...(hasNext ? { nextCursor: String(page + 1) } : {}) };
}

export async function resolveWorkerBuildToken(context: DeploymentContext, accountId: string, choice?: string) {
  let sole: string | undefined;
  let page = 1;
  do {
    const { rows, hasNext } = await readPage(context, accountId, page);
    for (const row of rows) {
      if (choice === row.value) return row.uuid;
      if (choice === undefined && sole !== undefined && sole.toLowerCase() !== row.uuid.toLowerCase()) {
        throw new PluginError({ code: 'cloudflare_build_token_choice_required',
          details: { phase: 'link', requiredDraftPath: workerBuildTokenChoicePath, remedy: 'Choose a build token in More settings.' } });
      }
      sole ??= row.uuid;
    }
    if (!hasNext) break;
    page++;
  } while (true);
  if (sole === undefined) throw new PluginError({ code: 'cloudflare_build_token_missing', details: { phase: 'link',
    remedy: 'Create a Workers Builds token in Cloudflare, then try again.' } });
  if (choice !== undefined) throw new PluginError({ code: 'cloudflare_build_token_choice_unavailable',
    details: { phase: 'link', requiredDraftPath: workerBuildTokenChoicePath, remedy: 'Choose an available build token in More settings.' } });
  return sole;
}
