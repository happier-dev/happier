import { createHash } from 'node:crypto';
import { PluginError } from '@happier-dev/plugin-sdk';
import { requireAgentLaunchModelId } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentConnectedAccountLaunchContributionV1, AgentLaunchEnvironment, AgentPreflightSessionControlsContributionV1, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  KIMI_CONNECTED_ACCOUNT_SERVICE,
  KIMI_CODE_API_KEY_ENV,
  KIMI_CODE_API_BASE_ENV,
  OPENAI_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_SELECTED_API_KEY_ENV,
  findConflictingConnectedAccountAlternative,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { CODEX_PROVIDER_SECRET_ENV_KEY, CODEX_PROVIDER_OWNED_ENV_KEYS } from '../providerBinding/adapter.js';
import { buildCodexNativeUpstreamProvider, codexNativeUpstreamConfigOverrides, CODEX_NATIVE_UPSTREAM_CONFIG_ENV } from '../providerBinding/runtimeConfig.js';
import { buildCodexProviderShellOverrides } from './appServer/config/overrides.js';
import { CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE, CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE } from '../../connectedAccounts/workspaceAccessToken.js';

const OPENAI_API_KEY_ACCOUNT = {
  purpose: 'openai-api-key', service: OPENAI_CONNECTED_ACCOUNT_SERVICE, key: OPENAI_SELECTED_API_KEY_ENV, base: null,
} as const;

export const CODEX_OPENAI_API_KEY_SERVICE_ID =
  `${OPENAI_API_KEY_ACCOUNT.service.pluginId}/${OPENAI_API_KEY_ACCOUNT.service.localId}` as const;

export const CODEX_KEY_ACCOUNTS = [
  { purpose: 'kimi-code-api-key', service: KIMI_CONNECTED_ACCOUNT_SERVICE, key: KIMI_CODE_API_KEY_ENV, base: KIMI_CODE_API_BASE_ENV },
  OPENAI_API_KEY_ACCOUNT,
] as const;
/** Codex signs in with one of these accounts at a time. */
const MODEL_SOURCE = { exclusiveGroup: 'model' };
const CODEX_KEY_DECLARATIONS = CODEX_KEY_ACCOUNTS.map(({ purpose, service }) => ({ ...MODEL_SOURCE, purpose, service,
  materializationKinds: ['environment' as const], credentialKinds: ['token' as const] }));
export const CODEX_MODEL_SOURCE_ACCOUNTS = [{
  ...MODEL_SOURCE,
  purpose: 'primary',
  service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
  required: false,
  materializationKinds: ['files' as const],
  credentialKinds: ['oauth' as const],
}, {
  ...MODEL_SOURCE,
  purpose: CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE,
  service: CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE,
  required: false,
  materializationKinds: ['files' as const],
  credentialKinds: ['token' as const],
}, ...CODEX_KEY_DECLARATIONS];
export const CODEX_KEY_ENVIRONMENT_USES = CODEX_KEY_ACCOUNTS.flatMap(row => [row.key, ...(row.base ? [row.base] : [])]
  .map(environmentKey => ({ purpose: row.purpose, environmentKey })));

const MODEL_SOURCE_PURPOSES = CODEX_MODEL_SOURCE_ACCOUNTS.map(row => row.purpose);
function selectedKey(purposes: readonly string[], hasProvider = false) {
  const rows = CODEX_KEY_ACCOUNTS.filter(row => purposes.includes(row.purpose));
  if ((rows.length || purposes.includes(CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE)) && (hasProvider
    || findConflictingConnectedAccountAlternative(CODEX_MODEL_SOURCE_ACCOUNTS, row => purposes.includes(row.purpose)))) {
    throw new PluginError({ code: 'codex_connected_account_provider_conflict', message: 'Select one model source for Codex.' });
  }
  return rows[0];
}

function prepareWorkspaceTokenHome(environment: AgentLaunchEnvironment): AgentLaunchEnvironment {
  if (!environment.values.CODEX_HOME) throw new PluginError({
    code: 'codex_connected_account_material_unavailable',
    message: 'Selected Codex account home is unavailable.',
  });
  // The host produced auth.json for the selected Account. Native environment
  // logins take precedence over that file, so discard competing credentials.
  const owned = new Set<string>([...CODEX_PROVIDER_OWNED_ENV_KEYS, CODEX_NATIVE_UPSTREAM_CONFIG_ENV]);
  return {
    values: Object.fromEntries(Object.entries(environment.values).filter(([name]) => !owned.has(name.toUpperCase()))),
    unset: [...new Set([...environment.unset, ...owned])],
  };
}

function codexKeyAccountModelProvider(purpose: string): string {
  return `happier_${createHash('sha256').update(purpose).digest('hex').slice(0, 32)}`;
}

export function usesCodexOpenAiApiKey(modelProvider: string | undefined): boolean {
  return modelProvider === codexKeyAccountModelProvider(OPENAI_API_KEY_ACCOUNT.purpose);
}

function prepareEnvironment(
  environment: AgentLaunchEnvironment,
  row: typeof CODEX_KEY_ACCOUNTS[number],
  target: 'native' | 'reviewRunner' = 'native',
) {
  const secret = environment.values[row.key];
  const baseUrl = row.base ? environment.values[row.base] : 'https://api.openai.com/v1';
  if (!secret || !baseUrl) throw new PluginError({ code: 'codex_connected_account_material_unavailable', message: 'The selected API key is unavailable. Reconnect the account.' });
  const modelProvider = codexKeyAccountModelProvider(row.purpose);
  // Review engines consume the runner descriptor directly. Keep its credential
  // under the selected account's key so a native Codex open can use that same material.
  const envKey = target === 'native' ? CODEX_PROVIDER_SECRET_ENV_KEY : row.key;
  const config = { v: 1, modelProvider, config: { [`model_providers.${modelProvider}`]: {
    ...buildCodexNativeUpstreamProvider(baseUrl), env_key: envKey } } };
  const owned = new Set<string>([...CODEX_PROVIDER_OWNED_ENV_KEYS, CODEX_NATIVE_UPSTREAM_CONFIG_ENV, row.key, ...(row.base ? [row.base] : [])]);
  const values = {
    ...Object.fromEntries(Object.entries(environment.values).filter(([name]) => !owned.has(name.toUpperCase()))),
    [envKey]: secret,
    ...(target === 'native' ? { [CODEX_NATIVE_UPSTREAM_CONFIG_ENV]: JSON.stringify(config) }
      : row.base ? { [row.base]: baseUrl } : {}),
  };
  return { config, launchEnvironment: {
    values, unset: [...new Set([...environment.unset, ...owned])].filter(name => !(name in values)),
  } };
}

/** An address of another vendor names no default model. Codex's own default is OpenAI's, so an OpenAI key starts on it. */
const MODEL_REQUIRED = 'Choose a model for the selected Codex Connected Account.';

type CodexKeyRequest = Pick<AgentSessionOpenRequest, 'launchEnvironment' | 'connectedAccounts' | 'configuration' | 'providerBinding'
  | 'runnerConnectedAccountPurposes'>;

export function readCodexConnectedAccountPurposes(
  request: Pick<CodexKeyRequest, 'runnerConnectedAccountPurposes' | 'connectedAccounts'>,
): readonly string[] {
  return request.runnerConnectedAccountPurposes ?? request.connectedAccounts?.map(selection => selection.purpose) ?? [];
}

export function prepareCodexConnectedAccountKeyRequest<T extends CodexKeyRequest>(request: T): T {
  const purposes = readCodexConnectedAccountPurposes(request);
  const row = selectedKey(purposes, Boolean(request.providerBinding));
  if (purposes.includes(CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE)) {
    return { ...request, launchEnvironment: prepareWorkspaceTokenHome(request.launchEnvironment ?? { values: {}, unset: [] }) };
  }
  if (!row) return request;
  if (row.base) requireAgentLaunchModelId(request.configuration?.model.value, MODEL_REQUIRED);
  return { ...request, launchEnvironment: prepareEnvironment(request.launchEnvironment ?? { values: {}, unset: [] }, row).launchEnvironment };
}

export const prepareCodexConnectedAccountLaunchEnvironment: NonNullable<AgentConnectedAccountLaunchContributionV1['prepareEnvironment']> = input => {
  const purposes = input.purposes.filter(purpose => MODEL_SOURCE_PURPOSES.includes(purpose));
  const row = selectedKey(purposes);
  if (row) {
    if (row.base) requireAgentLaunchModelId(input.modelId, MODEL_REQUIRED);
    const { launchEnvironment, config } = prepareEnvironment(input.launchEnvironment, row, 'reviewRunner');
    return { purposes, launchEnvironment, materialization: { v: 1, kind: 'engineConfig', engineConfig: config } };
  }
  if (purposes.length) {
    const launchEnvironment = purposes.includes(CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE)
      ? prepareWorkspaceTokenHome(input.launchEnvironment) : input.launchEnvironment;
    const rootPath = launchEnvironment.values.CODEX_HOME;
    if (!rootPath) throw new PluginError({ code: 'codex_connected_account_material_unavailable', message: 'Selected Codex account home is unavailable.' });
    return { purposes, launchEnvironment,
      materialization: { v: 1, kind: 'configFile', rootPath, relativePaths: ['auth.json'] } };
  }
  return { purposes, launchEnvironment: input.launchEnvironment };
};

export const prepareCodexConnectedAccountKeyPreflight: NonNullable<AgentPreflightSessionControlsContributionV1['prepareLaunchEnvironment']> = async ({ environment, modelId, connectedAccounts, signal }) => {
  const bindings = await Promise.all(MODEL_SOURCE_PURPOSES.map(async purpose =>
    await connectedAccounts.getBinding(purpose, { signal }) ? purpose : null));
  const purposes = bindings.filter((purpose): purpose is string => purpose !== null);
  const row = selectedKey(purposes);
  if (purposes.includes(CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE)) {
    const prepared = prepareWorkspaceTokenHome({ values: environment, unset: [] });
    return { environment: prepared.values, unset: prepared.unset, dispose() {} };
  }
  if (row) {
    const { launchEnvironment: prepared } = prepareEnvironment({ values: environment, unset: [] }, row);
    return { environment: prepared.values, unset: prepared.unset, catalogConfidence: 'account_unverified',
      commandArgsSuffix: [
        ...codexNativeUpstreamConfigOverrides(prepared.values, modelId),
        ...buildCodexProviderShellOverrides(prepared.values),
      ].flatMap(value => ['-c', value]), dispose() {} };
  }
  return { environment, dispose() {} };
};
