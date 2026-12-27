import { join } from 'node:path';

import { buildQualifiedPluginContributionKey, PluginError } from '@happier-dev/plugin-sdk';
import { assertAgentLaunchModelSourceSelection, requireAgentLaunchModelId } from '@happier-dev/plugin-sdk/agents/runtime';
import { createSecureTempDirectorySync, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';
import type {
  AgentAcpModelControls,
  AgentRuntimeContext,
  AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';

import { COPILOT_ACP_MODEL_CONTROLS } from '../acp/modelControls.js';
import { COPILOT_CONNECTED_ACCOUNT_PURPOSES, COPILOT_GITHUB_PURPOSE_ID, COPILOT_NATIVE_KEY_PURPOSES } from '../auth/services/accountPurposes.js';
import { COPILOT_AUTH_ENV_VARS, COPILOT_GITHUB_TOKEN_ENV_VAR, COPILOT_NATIVE_HOME, COPILOT_NO_GITHUB_CLI_SIGN_IN } from '../auth/services/copilotAuth.js';
import { COPILOT_PROVIDER_OWNED_ENV_KEYS, buildCopilotProviderEnvironment } from '../providerBinding.js';

const PROVIDER_NAME = 'happier-chatgpt';
type CopilotAccountRequest = Pick<AgentSessionOpenRequest, 'providerBinding' | 'connectedAccounts' | 'launchEnvironment'>;

function withAccountEnvironment<T extends CopilotAccountRequest>(
  request: T, environment: Readonly<Record<string, string>>,
): T {
  const removed = new Set<string>(COPILOT_AUTH_ENV_VARS);
  // A prepared Provider route already owns its exact model environment.
  if (!request.providerBinding) for (const key of COPILOT_PROVIDER_OWNED_ENV_KEYS) removed.add(key);
  const values = {
    ...Object.fromEntries(Object.entries(request.launchEnvironment?.values ?? {}).filter(([key]) => !removed.has(key))),
    ...environment,
  };
  return { ...request, launchEnvironment: { values,
    unset: [...new Set([...(request.launchEnvironment?.unset ?? []), ...removed])]
      .filter(key => !Object.hasOwn(values, key)),
  } };
}

/**
 * Copilot gives a providers.json that declares any provider precedence over the legacy
 * COPILOT_PROVIDER_* variables. The selected route is those variables, so an explicitly
 * selected empty file keeps the user's saved registry from outranking them.
 * https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
 */
async function writePrivateEmptyProvidersFile(): Promise<Readonly<{ path: string; dispose(): void }>> {
  const directory = createSecureTempDirectorySync({ prefix: 'copilot-provider' });
  const path = join(directory.path, 'providers.json');
  try {
    await writeAtomicTextFile({ path, mode: 0o600, contents: JSON.stringify({ providers: [], models: [] }) });
  } catch (error) { directory.cleanup(); throw error; }
  return { path, dispose: directory.cleanup };
}

export const COPILOT_PROVIDERS_CONFIG_ENV_KEY = 'COPILOT_PROVIDERS_CONFIG';

function withProvidersFile<T extends CopilotAccountRequest>(request: T, path: string): T {
  const values = { ...request.launchEnvironment?.values, [COPILOT_PROVIDERS_CONFIG_ENV_KEY]: path };
  return { ...request, launchEnvironment: { values,
    unset: (request.launchEnvironment?.unset ?? []).filter(key => key !== COPILOT_PROVIDERS_CONFIG_ENV_KEY) } };
}

/**
 * Copilot 1.0.129 asks `gh auth token` when it has no sign-in, or when GitHub refuses the one it was given. That
 * reads the keyring of this computer's user from any home, so a guest would go on with the owner's account. `gh`
 * answers with GH_TOKEN first. Only a guest's launch moves both homes (COPILOT_CONNECTED_ACCOUNT_LAUNCH).
 */
function withGuestGithubCli<T extends CopilotAccountRequest>(request: T): T {
  const values = request.launchEnvironment?.values;
  if (!values?.HOME || values[COPILOT_NATIVE_HOME.environmentKey] !== values.HOME) return request;
  const token = COPILOT_AUTH_ENV_VARS.map(key => values[key]?.trim()).find(Boolean) ?? COPILOT_NO_GITHUB_CLI_SIGN_IN;
  return { ...request, launchEnvironment: { values: { ...values, GH_TOKEN: token },
    unset: (request.launchEnvironment?.unset ?? []).filter(key => key !== 'GH_TOKEN') } };
}

type PreparedCopilotAccount<T> = Readonly<{ request: T; models?: AgentAcpModelControls; connectedServiceId?: string; emptyProvidersFile?: string; dispose(): void }>;

export async function prepareCopilotConnectedAccount<T extends CopilotAccountRequest>(
  ...input: Parameters<typeof prepareSelectedAccount<T>>
): Promise<PreparedCopilotAccount<T>> {
  const prepared = await prepareSelectedAccount(...input);
  return { ...prepared, request: withGuestGithubCli(prepared.request) };
}

/** One static access-token snapshot per native process; the host owns renewal. */
async function prepareSelectedAccount<T extends CopilotAccountRequest>(
  request: T,
  context: Pick<AgentRuntimeContext, 'signal'> & Readonly<{
    services: Readonly<{ connectedAccounts: Pick<ConnectedAccountsService, 'getBinding' | 'materialize'> }>;
  }>,
  modelId?: string | null,
): Promise<PreparedCopilotAccount<T>> {
  const accounts = context.services.connectedAccounts;
  const selections = await Promise.all(COPILOT_CONNECTED_ACCOUNT_PURPOSES.map(async declaration => {
    // The host records this selection only after successful launch materialization.
    const admitted = request.connectedAccounts?.find(selection => selection.purpose === declaration.purpose);
    const binding = admitted ?? await accounts.getBinding(declaration.purpose, { signal: context.signal });
    return binding ? { declaration, account: binding.account, admitted: admitted !== undefined } : null;
  }));
  const selected = selections.filter(selection => selection !== null);
  const github = selected.find(({ declaration }) => declaration.purpose === COPILOT_GITHUB_PURPOSE_ID);
  const modelSources = selected.filter(({ declaration }) => declaration.purpose !== COPILOT_GITHUB_PURPOSE_ID);
  assertAgentLaunchModelSourceSelection({ modelAccountCount: modelSources.length, hasOtherModelSource: Boolean(request.providerBinding),
    conflict: { code: 'copilot_account_provider_conflict', message: 'Choose one model source for Copilot.' },
  });
  const selectedModelAccount = modelSources[0];
  const modelSource = selectedModelAccount && { ...selectedModelAccount,
    modelId: requireAgentLaunchModelId(modelId, 'Choose a model for the Copilot Connected Account.'),
  };

  const githubEnvironment: Record<string, string> = {};
  if (github) {
    const materialized = github.admitted
      ? { kind: 'environment' as const, env: request.launchEnvironment?.values ?? {} }
      : await accounts.materialize(COPILOT_GITHUB_PURPOSE_ID, {
        kind: 'environment', keys: [COPILOT_GITHUB_TOKEN_ENV_VAR],
      }, { signal: context.signal, expectedAccount: github.account });
    const token = materialized.kind === 'environment' ? materialized.env[COPILOT_GITHUB_TOKEN_ENV_VAR] : undefined;
    if (typeof token !== 'string' || !token.trim()) throw new PluginError({
      code: 'copilot_account_materialization_unavailable',
      message: 'The Copilot GitHub account did not provide a native access token.',
    });
    githubEnvironment[COPILOT_GITHUB_TOKEN_ENV_VAR] = token;
  }

  if (request.providerBinding) {
    const providers = await writePrivateEmptyProvidersFile();
    return { request: withProvidersFile(github ? withAccountEnvironment(request, githubEnvironment) : request, providers.path),
      // Native BYOK choices also lack an exact-account catalog observation.
      models: { ...COPILOT_ACP_MODEL_CONTROLS, catalogConfidence: 'account_unverified' as const },
      emptyProvidersFile: providers.path, dispose: providers.dispose };
  }
  if (!modelSource) {
    return { request: github ? withAccountEnvironment(request, githubEnvironment) : request, dispose() {} };
  }
  const { declaration, account, modelId: selectedModelId } = modelSource;
  const connectedServiceId = buildQualifiedPluginContributionKey(declaration.service);
  const nativeKey = COPILOT_NATIVE_KEY_PURPOSES.find(row => row.purpose === declaration.purpose);
  if (nativeKey) {
    const baseKey = 'baseUrlEnvironmentKey' in nativeKey ? nativeKey.baseUrlEnvironmentKey : undefined;
    const material = await accounts.materialize(declaration.purpose, { kind: 'environment',
      keys: [nativeKey.environmentKey, ...(baseKey ? [baseKey] : [])],
    }, { signal: context.signal, expectedAccount: account });
    const secret = material.kind === 'environment' ? material.env[nativeKey.environmentKey] : undefined;
    const baseUrl = baseKey && material.kind === 'environment' ? material.env[baseKey] : 'baseUrl' in nativeKey ? nativeKey.baseUrl : undefined;
    if (!secret?.trim() || !baseUrl) throw new PluginError({ code: 'copilot_account_materialization_unavailable', message: 'The selected Copilot account did not provide its native key and endpoint.' });
    const providers = await writePrivateEmptyProvidersFile();
    return { request: withAccountEnvironment(request, { ...githubEnvironment, ...buildCopilotProviderEnvironment({ protocol: nativeKey.protocol,
      baseUrl, modelId: selectedModelId, credential: { kind: nativeKey.protocol === 'anthropic' ? 'api-key' : 'bearer', value: secret } }),
      COPILOT_PROVIDERS_CONFIG: providers.path }),
      models: { ...COPILOT_ACP_MODEL_CONTROLS, catalogConfidence: 'account_unverified' }, connectedServiceId, dispose: providers.dispose };
  }
  const materialized = await accounts.materialize(declaration.purpose, {
    kind: 'httpHeaders', origin: 'https://chatgpt.com', headerNames: ['Authorization', 'ChatGPT-Account-Id'],
  }, { signal: context.signal, expectedAccount: account });
  if (materialized.kind !== 'httpHeaders') throw new PluginError({
    code: 'copilot_account_materialization_unavailable',
    message: 'The Copilot ChatGPT account did not provide request headers.',
  });
  const headers = new Headers(materialized.headers);
  const authorization = headers.get('authorization');
  const accountId = headers.get('chatgpt-account-id');
  if (!authorization?.startsWith('Bearer ') || !authorization.slice(7).trim() || !accountId?.trim()) throw new PluginError({
    code: 'copilot_account_materialization_unavailable',
    message: 'The Copilot ChatGPT account did not provide bearer access and account identity headers.',
  });
  const nativeModelId = `${PROVIDER_NAME}/${selectedModelId}`;
  const directory = createSecureTempDirectorySync({ prefix: 'copilot-chatgpt' });
  const configPath = join(directory.path, 'providers.json');
  try {
    await writeAtomicTextFile({ path: configPath, mode: 0o600, contents: JSON.stringify({
      providers: [{ name: PROVIDER_NAME, type: 'openai', baseUrl: 'https://chatgpt.com/backend-api/codex',
        bearerToken: authorization.slice(7), wireApi: 'responses',
        headers: { 'chatgpt-account-id': accountId, 'openai-beta': 'responses=experimental', originator: 'codex_cli_rs' } }],
      // Copilot 1.0.107 documents nonnegative counts. Zero omits the Responses
      // max_output_tokens field, which the subscription endpoint rejects.
      // https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
      models: [{ id: selectedModelId, provider: PROVIDER_NAME, maxOutputTokens: 0 }],
    }) });
  } catch (error) { directory.cleanup(); throw error; }
  const unavailable = () => new PluginError({
    code: 'copilot_account_model_unavailable', message: 'Copilot did not advertise the selected ChatGPT model.',
  });
  return {
    request: withAccountEnvironment(request, { ...githubEnvironment, COPILOT_PROVIDERS_CONFIG: configPath, COPILOT_MODEL: nativeModelId }),
    connectedServiceId,
    models: {
      ...COPILOT_ACP_MODEL_CONTROLS,
      // The generated model row is configuration, not an account catalog observation.
      catalogConfidence: 'account_unverified',
      projectModelState({ normalizedModelState }) {
        const model = normalizedModelState.availableModels.find(entry => entry.id === nativeModelId);
        if (!model) throw unavailable();
        return { currentModelId: normalizedModelState.currentModelId === nativeModelId ? selectedModelId : normalizedModelState.currentModelId,
          availableModels: [{ ...model, id: selectedModelId }] };
      },
      projectModelId: ({ modelId: selected }) => selected === nativeModelId ? selectedModelId : selected,
      resolveModelUpdate({ modelId: selected }) {
        if (selected !== selectedModelId && selected !== nativeModelId) throw new PluginError({
          code: 'copilot_account_model_unavailable', message: 'Restart Copilot to apply a different ChatGPT model.',
          details: { status: 'requires_restart' } });
        return { modelId: nativeModelId };
      },
    },
    dispose: directory.cleanup,
  };
}
