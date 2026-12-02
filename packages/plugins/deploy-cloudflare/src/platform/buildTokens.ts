import { PluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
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
    return [{ uuid, label }];
  });
  return { rows, hasNext };
}

// A picker value works only against the current Account's provider list. It never carries the native UUID.
async function buildTokenChoice(accountId: string, uuid: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(['cloudflare-worker-build', accountId, uuid.toLowerCase()]));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return encodeBase64(new Uint8Array(digest), 'base64url');
}

const missingToken = () => new PluginError({ code: 'cloudflare_build_token_missing', details: { phase: 'link',
  remedy: 'Create a Workers Builds token in Cloudflare, then try again.' } });

export async function readWorkerBuildTokenChoices(context: DeploymentContext, accountId: string, page: number, query?: string) {
  const { rows, hasNext } = await readPage(context, accountId, page);
  if (page === 1 && rows.length === 0 && !hasNext) throw missingToken();
  const search = query?.toLocaleLowerCase();
  const options = await Promise.all(rows.filter(row => !search || row.label.toLocaleLowerCase().includes(search))
    .map(async ({ uuid, label }) => ({ value: await buildTokenChoice(accountId, uuid), label })));
  return { options, ...(hasNext ? { nextCursor: String(page + 1) } : {}) };
}

export async function resolveWorkerBuildToken(context: DeploymentContext, accountId: string, choice?: string) {
  let sole: string | undefined;
  let page = 1;
  do {
    const { rows, hasNext } = await readPage(context, accountId, page);
    if (choice !== undefined) {
      const choices = await Promise.all(rows.map(row => buildTokenChoice(accountId, row.uuid)));
      const selected = rows[choices.indexOf(choice)];
      if (selected) return selected.uuid;
    }
    for (const row of rows) {
      if (choice === undefined && sole !== undefined && sole.toLowerCase() !== row.uuid.toLowerCase()) {
        throw new PluginError({ code: 'cloudflare_build_token_choice_required',
          details: { phase: 'link', requiredDraftPath: workerBuildTokenChoicePath, remedy: 'Choose a build token in More settings.' } });
      }
      sole ??= row.uuid;
    }
    if (!hasNext) break;
    page++;
  } while (true);
  if (sole === undefined) throw missingToken();
  if (choice !== undefined) throw new PluginError({ code: 'cloudflare_build_token_choice_unavailable',
    details: { phase: 'link', requiredDraftPath: workerBuildTokenChoicePath, remedy: 'Choose an available build token in More settings.' } });
  return sole;
}
