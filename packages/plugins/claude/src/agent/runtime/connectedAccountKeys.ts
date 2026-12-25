import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { requireAgentLaunchModelId } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentConnectedAccountLaunchContributionV1, AgentLaunchEnvironment, AgentPreflightSessionControlsContributionV1, AgentSessionOpenRequest, AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  ANTHROPIC_CONNECTED_ACCOUNT_SERVICE,
  findConflictingConnectedAccountAlternative,
  CLAUDE_CONNECTED_ACCOUNT_SERVICE,
  KIMI_CONNECTED_ACCOUNT_SERVICE,
  KIMI_CODE_API_KEY_ENV,
  KIMI_CODE_ANTHROPIC_BASE_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { buildClaudeNativeUpstreamEnvironment, isClaudeProviderOwnedEnvName } from '../providerBinding/adapter.js';

export const CLAUDE_KIMI_PURPOSE = 'kimi-code-api-key';
/** Claude signs in with one of these accounts at a time. */
const MODEL_SOURCE = { exclusiveGroup: 'model' };
const CLAUDE_KIMI_DECLARATION = { ...MODEL_SOURCE, purpose: CLAUDE_KIMI_PURPOSE, service: KIMI_CONNECTED_ACCOUNT_SERVICE,
  materializationKinds: ['environment' as const], credentialKinds: ['token' as const] };
export const CLAUDE_MODEL_SOURCE_ACCOUNTS = [{
  ...MODEL_SOURCE,
  purpose: 'model_upstream',
  service: CLAUDE_CONNECTED_ACCOUNT_SERVICE,
  required: false,
  materializationKinds: ['environment', 'files', 'httpHeaders'] as const,
  credentialKinds: ['oauth', 'token'] as const,
}, {
  ...MODEL_SOURCE,
  purpose: 'model_upstream_api_key',
  service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE,
  required: false,
  materializationKinds: ['environment'] as const,
  credentialKinds: ['token'] as const,
}, CLAUDE_KIMI_DECLARATION];
export const CLAUDE_KIMI_ENVIRONMENT_USES = [KIMI_CODE_API_KEY_ENV, KIMI_CODE_ANTHROPIC_BASE_ENV]
  .map(environmentKey => ({ purpose: CLAUDE_KIMI_PURPOSE, environmentKey }));

type ClaudeModelSourceRequest = Readonly<{
  providerBinding?: Pick<AgentSessionProviderBinding, 'upstream'>;
  connectedAccounts?: readonly Readonly<{ purpose: string }>[];
  runnerConnectedAccountPurposes?: readonly string[];
}>;

/**
 * The selected source with an address of its own: a Provider connection, or a connected account of another vendor.
 * Decided from the selection, because the person may also export an address.
 */
export function readClaudeOtherVendorSource(request: ClaudeModelSourceRequest): Readonly<{ pinsHelperModels: boolean }> | null {
  if (request.providerBinding) return { pinsHelperModels: request.providerBinding.upstream.normalizedUrl === null };
  const purposes = request.runnerConnectedAccountPurposes ?? request.connectedAccounts?.map(({ purpose }) => purpose);
  return purposes?.includes(CLAUDE_KIMI_PURPOSE) ? { pinsHelperModels: true } : null;
}

const MODEL_SOURCE_PURPOSES = CLAUDE_MODEL_SOURCE_ACCOUNTS.map(({ purpose }) => purpose);
function hasSelectedKey(purposes: readonly string[], providerBinding = false): boolean {
  if (!purposes.includes(CLAUDE_KIMI_PURPOSE)) return false;
  if (providerBinding || findConflictingConnectedAccountAlternative(CLAUDE_MODEL_SOURCE_ACCOUNTS, row => purposes.includes(row.purpose))) {
    throw new PluginError({ code: 'claude_connected_account_provider_conflict', message: 'Select one model source for Claude.' });
  }
  return true;
}

function prepareEnvironment(environment: AgentLaunchEnvironment, model?: string): AgentLaunchEnvironment {
  const key = environment.values[KIMI_CODE_API_KEY_ENV];
  const baseUrl = environment.values[KIMI_CODE_ANTHROPIC_BASE_ENV];
  if (!key || !baseUrl) throw new PluginError({ code: 'claude_connected_account_material_unavailable',
    message: 'The selected Kimi Code key is unavailable. Reconnect the account.' });
  const overlay = buildClaudeNativeUpstreamEnvironment({ baseUrl, apiKey: key, authToken: null,
    customHeaders: null, helperModels: model ? {} : undefined, sessionModelId: model ?? '' });
  const values = Object.fromEntries(Object.entries(environment.values).filter(([name]) => !isClaudeProviderOwnedEnvName(name)
    && name !== KIMI_CODE_API_KEY_ENV && name !== KIMI_CODE_ANTHROPIC_BASE_ENV));
  for (const row of overlay) if (row.value !== null) values[row.name] = row.value;
  return { values, unset: [...new Set([...environment.unset, ...overlay.map(row => row.name), KIMI_CODE_API_KEY_ENV, KIMI_CODE_ANTHROPIC_BASE_ENV])]
    .filter(name => !(name in values)) };
}

const MODEL_REQUIRED = 'Choose a model for the selected Claude Connected Account.';

export function prepareClaudeConnectedAccountKeyRequest<T extends Pick<AgentSessionOpenRequest, 'launchEnvironment' | 'connectedAccounts' | 'configuration' | 'providerBinding'>>(request: T): T {
  if (!hasSelectedKey(request.connectedAccounts?.map(row => row.purpose) ?? [], Boolean(request.providerBinding))) return request;
  const model = requireAgentLaunchModelId(request.configuration?.model.value, MODEL_REQUIRED);
  return { ...request, launchEnvironment: prepareEnvironment(request.launchEnvironment ?? { values: {}, unset: [] }, model) };
}

export const prepareClaudeConnectedAccountLaunchEnvironment: NonNullable<AgentConnectedAccountLaunchContributionV1['prepareEnvironment']> = input => {
  const purposes = input.purposes.filter(purpose => MODEL_SOURCE_PURPOSES.some(modelPurpose => modelPurpose === purpose));
  if (hasSelectedKey(purposes)) {
    const model = requireAgentLaunchModelId(input.modelId, MODEL_REQUIRED);
    return { purposes, launchEnvironment: prepareEnvironment(input.launchEnvironment, model), materialization: { v: 1, kind: 'spawnEnv' } };
  }
  return { purposes, launchEnvironment: input.launchEnvironment, ...(purposes.length ? { materialization: { v: 1 as const, kind: 'spawnEnv' as const } } : {}) };
};

export const prepareClaudeConnectedAccountKeyPreflight: NonNullable<AgentPreflightSessionControlsContributionV1['prepareLaunchEnvironment']> = async ({ environment, modelId, connectedAccounts, signal }) => {
  const bindings = await Promise.all(MODEL_SOURCE_PURPOSES.map(async purpose =>
    await connectedAccounts.getBinding(purpose, { signal }) ? purpose : null));
  if (!hasSelectedKey(bindings.filter((purpose): purpose is typeof MODEL_SOURCE_PURPOSES[number] => purpose !== null))) return { environment, dispose() {} };
  const prepared = prepareEnvironment({ values: environment, unset: [] }, modelId && modelId !== 'default' ? modelId : undefined);
  return { environment: prepared.values, unset: prepared.unset, catalogConfidence: 'account_unverified', dispose() {} };
};
