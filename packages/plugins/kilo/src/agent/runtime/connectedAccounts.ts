import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildQualifiedPluginContributionKey, PluginError } from '@happier-dev/plugin-sdk';
import { writeAtomicTextFileIfChanged } from '@happier-dev/plugin-sdk/fs';
import { buildConnectedAccountRequestAuthClientSource, CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AgentAcpModelControls, AgentExecutionRunOpenRequest, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { prepareKiloConnectedAccountKey, requireKiloConnectedAccountModel, selectKiloConnectedAccountKey } from './connectedAccountKeys.js';
import { kiloNativeUpstreamModelControls } from '../providerBinding/models.js';

export const KILO_CODEX_PURPOSE = 'openai-codex-model-request';
const MARKER = 'happier-kilo-request-auth';

// Kilo 7.8.27 runs configured auth loaders after its built-in Codex loader. The
// OAuth marker retains native model eligibility; this loader replaces native
// refresh/fetch with the host-owned access-only request-auth transport and its
// shared attempt policy (lookup, failure report, one replay).
function requestAuthPluginSource(): string {
  return `import { readFileSync } from 'node:fs';
${buildConnectedAccountRequestAuthClientSource({ capabilityPathEnv: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV })}
const purpose = ${JSON.stringify({ consumer: { pluginId: 'happier.agent.kilo', localId: 'kilo' }, purpose: KILO_CODEX_PURPOSE })};
export default async () => ({ auth: { provider: 'openai', methods: [], loader: async (getAuth) => {
  const auth = await getAuth();
  if (auth?.access !== ${JSON.stringify(MARKER)}) return {};
  return { apiKey: ${JSON.stringify(MARKER)}, baseURL: 'https://chatgpt.com/backend-api/codex',
    fetch: async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (!(url.origin === 'https://api.openai.com' && url.pathname === '/v1/responses')
        && !(url.origin === 'https://chatgpt.com' && url.pathname === '/backend-api/codex/responses')) {
        throw new Error('plugin_kilo_request_auth_destination_unsupported');
      }
      // The same SDK-owned leaf policy as OpenCode: report an exact 401/429 to the host and replay once
      // when the host names a changed credential.
      return await fetchWithConnectedAccountRequestAuth({ purpose, init,
        destination: 'https://chatgpt.com/backend-api/codex/responses',
        headers: (lease) => {
          const headers = new Headers(init?.headers);
          headers.delete('authorization');
          headers.delete('chatgpt-account-id');
          headers.delete('x-api-key');
          for (const [name, value] of Object.entries(lease.headers)) headers.set(name, value);
          return headers;
        },
        replayable: isConnectedAccountRequestReplayable(input, init),
        redirectError: 'plugin_kilo_request_auth_redirect_unsupported' });
    }
  };
} } });
`;
}

export type KiloConnectedAccountLaunch = Pick<AgentSessionOpenRequest, 'launchEnvironment' | 'providerBinding' | 'connectedAccounts'>
  & Pick<AgentExecutionRunOpenRequest, 'runnerConnectedAccountPurposes'>;

export async function prepareKiloConnectedAccount(request: KiloConnectedAccountLaunch & Readonly<{ modelId?: string | null }>): Promise<Readonly<{
  env: Readonly<Record<string, string>>;
  launchEnvironment?: AgentSessionOpenRequest['launchEnvironment'];
  models?: AgentAcpModelControls;
  /** Set when this process sends one account's own key. */
  connectedServiceId?: string;
}>> {
  const capabilityPath = request.launchEnvironment?.values[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV];
  const purposes = request.runnerConnectedAccountPurposes ?? request.connectedAccounts?.map(row => row.purpose) ?? [];
  const selected = selectKiloConnectedAccountKey(purposes, Boolean(request.providerBinding || capabilityPath || purposes.includes(KILO_CODEX_PURPOSE)));
  if (selected) {
    const model = requireKiloConnectedAccountModel(request.modelId);
    const prepared = prepareKiloConnectedAccountKey(request.launchEnvironment ?? { values: {}, unset: [] }, selected, model);
    return { env: prepared.env, launchEnvironment: prepared.launchEnvironment,
      connectedServiceId: buildQualifiedPluginContributionKey(selected.service),
      models: { ...kiloNativeUpstreamModelControls({ id: model, name: model }, prepared.nativeModelId!, true), catalogConfidence: 'account_unverified' } };
  }
  if (!capabilityPath) return { env: {} };
  if (request.providerBinding) throw new PluginError({ code: 'plugin_kilo_subscription_provider_conflict', message: 'Select either a Connected ChatGPT account or a Provider connection for Kilo.' });
  const model = requireKiloConnectedAccountModel(request.modelId);
  const resolveModel = (modelId: string) => {
    if (!modelId.startsWith('openai/')) throw new PluginError({ code: 'plugin_kilo_subscription_model_unsupported', message: 'Select an OpenAI model supported by the Kilo ChatGPT subscription catalog.' });
    return { modelId };
  };
  resolveModel(model);
  const path = join(dirname(capabilityPath), 'kilo-request-auth.mjs');
  await writeAtomicTextFileIfChanged({ path, contents: requestAuthPluginSource(), mode: 0o600 });
  return {
    env: {
      KILO_AUTH_CONTENT: JSON.stringify({ openai: { type: 'oauth', access: MARKER, refresh: '', expires: 0 } }),
      KILO_CONFIG_CONTENT: JSON.stringify({ enabled_providers: ['openai'], plugin: [pathToFileURL(path).href] }),
    },
    models: {
      // The native catalog sees the OAuth marker, not selected-account entitlement.
      catalogConfidence: 'account_unverified',
      projectModel: (_rawModel, model) => model,
      resolveModelUpdate: ({ modelId }) => resolveModel(modelId),
    },
  };
}
