import { PluginError } from '@happier-dev/plugin-sdk';
import { assertAgentLaunchModelSourceSelection, requireAgentLaunchModelId } from '@happier-dev/plugin-sdk/agents/runtime';
import { createSecureTempDirectorySync, writeSecureTempTextFileSync } from '@happier-dev/plugin-sdk/fs';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AgentAcpModelControls, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  ANTHROPIC_CONNECTED_ACCOUNT_SERVICE,
  ANTHROPIC_API_KEY_ENV,
  OPENAI_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_SELECTED_API_KEY_ENV,
  GEMINI_CONNECTED_ACCOUNT_SERVICE,
  GEMINI_API_KEY_ENV,
  GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { QWEN_PROVIDER_SECRET_ENV_KEY } from './providerBinding.js';

const geminiAdc = GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1;
const geminiPurpose = 'google-model';

export const QWEN_ACCOUNT_SOURCES = [
  { purpose: 'anthropic-api-key', service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, protocol: 'anthropic', key: ANTHROPIC_API_KEY_ENV, baseUrl: 'https://api.anthropic.com/v1' },
  { purpose: 'openai-api-key', service: OPENAI_CONNECTED_ACCOUNT_SERVICE, protocol: 'openai', key: OPENAI_SELECTED_API_KEY_ENV, baseUrl: 'https://api.openai.com/v1' },
  { purpose: geminiPurpose, service: GEMINI_CONNECTED_ACCOUNT_SERVICE, protocol: 'gemini', key: GEMINI_API_KEY_ENV, baseUrl: 'https://generativelanguage.googleapis.com' },
] as const;

export const QWEN_ACCOUNT_ENV_KEYS = ['QWEN_CODE_SYSTEM_SETTINGS_PATH', ANTHROPIC_API_KEY_ENV, 'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY', OPENAI_SELECTED_API_KEY_ENV, 'OPENAI_BASE_URL', 'OPENAI_MODEL', GEMINI_API_KEY_ENV, 'GOOGLE_API_KEY',
  geminiAdc.vertexEnvironmentKey, geminiAdc.projectEnvironmentKey, geminiAdc.locationEnvironmentKey, geminiAdc.fileEnvironmentKey] as const;

export const QWEN_GEMINI_FILE_USE = Object.freeze({
  purpose: geminiPurpose,
  fileId: geminiAdc.fileId,
  environmentKey: geminiAdc.fileEnvironmentKey,
});

export async function prepareQwenConnectedAccount(
  request: Readonly<{ modelId?: string | null; providerBinding?: AgentSessionOpenRequest['providerBinding'];
    environment?: Readonly<Record<string, string>> }>,
  context: Readonly<{ services: { connectedAccounts: Pick<ConnectedAccountsService, 'getBinding' | 'materialize'> }; signal?: AbortSignal }>,
) {
  const accounts = context.services.connectedAccounts;
  const bindings = await Promise.all(
    QWEN_ACCOUNT_SOURCES.map(async (source) => ({
      source,
      binding: await accounts.getBinding(source.purpose, { signal: context.signal }),
    })),
  );
  const selections = bindings.filter(
    (entry): entry is { source: (typeof QWEN_ACCOUNT_SOURCES)[number]; binding: NonNullable<typeof entry.binding> } => entry.binding !== null,
  );
  if (selections.length === 0) return null;
  assertAgentLaunchModelSourceSelection({ modelAccountCount: selections.length, hasOtherModelSource: Boolean(request.providerBinding),
    conflict: { code: 'qwen_connected_account_conflict', message: 'Select one connected model account or Provider for Qwen Code.' } });
  const modelId = requireAgentLaunchModelId(request.modelId, 'Select an explicit model before starting Qwen Code with a connected account.');
  const { source, binding } = selections[0]!;
  const materialized = await accounts.materialize(source.purpose, { kind: 'environment',
    keys: source.protocol === 'gemini' ? [GEMINI_API_KEY_ENV, 'GOOGLE_API_KEY', geminiAdc.vertexEnvironmentKey, geminiAdc.projectEnvironmentKey, geminiAdc.locationEnvironmentKey] : [source.key],
  }, { signal: context.signal, expectedAccount: binding.account });
  if (materialized.kind !== 'environment') throw new PluginError({ code: 'qwen_account_materialization_invalid', message: 'The selected account did not supply native authentication.' });
  const vertex = source.protocol === 'gemini' && materialized.env[geminiAdc.vertexEnvironmentKey] === '1';
  if (!vertex && !materialized.env[source.key]) throw new PluginError({ code: 'qwen_account_materialization_invalid', message: 'The selected account did not supply its API key.' });
  const directory = createSecureTempDirectorySync({ prefix: 'qwen-account-settings' });
  try {
    const env: Record<string, string> = Object.fromEntries(QWEN_ACCOUNT_ENV_KEYS.map(key => [key, '']));
    // Qwen Code 0.31.1 replaces variables with those of a `.env` in or above the project, also ones it was started
    // with. A selected key therefore stands under no name such a file uses, and its address in the settings below.
    if (vertex) Object.assign(env, materialized.env);
    else env[QWEN_PROVIDER_SECRET_ENV_KEY] = materialized.env[source.key]!;
    const protocol = vertex ? 'vertex-ai' : source.protocol;
    if (vertex) {
      const path = request.environment?.[geminiAdc.fileEnvironmentKey];
      if (!path?.trim()) throw new PluginError({ code: 'qwen_account_materialization_invalid', message: 'The selected service account did not supply its credential file.' });
      env[geminiAdc.fileEnvironmentKey] = path;
    }
    // Qwen Code 0.25.3 system settings replace modelProviders after user/project
    // settings. An explicit envKey prevents saved credentials from taking over;
    // Vertex ADC requires no envKey and an empty saved API-key override.
    env.QWEN_CODE_SYSTEM_SETTINGS_PATH = writeSecureTempTextFileSync({ prefix: 'settings', suffix: '.json', tmpDir: directory.path,
      contents: JSON.stringify({ $version: 4, modelProviders: { [protocol]: [{ id: modelId,
        ...(!vertex ? { envKey: QWEN_PROVIDER_SECRET_ENV_KEY, baseUrl: source.baseUrl } : {}) }] },
      security: { auth: { selectedType: protocol, apiKey: '' } }, model: { name: modelId, baseUrl: vertex ? '' : source.baseUrl } }) });
    // Qwen 0.25.3 qualifies ACP model IDs with auth type. This overlay has one
    // selected entry, so its native option is the nonambiguous legacy form.
    const nativeModelId = `${modelId}(${protocol})`;
    const publicModelId = (id: string) => id === nativeModelId ? modelId : id;
    const models: AgentAcpModelControls = {
      catalogConfidence: 'account_unverified',
      projectModel: (_raw, normalized) => normalized,
      projectModelId: ({ modelId: id }) => publicModelId(id),
      projectModelState: ({ normalizedModelState }) => ({ ...normalizedModelState,
        currentModelId: publicModelId(normalizedModelState.currentModelId),
        availableModels: normalizedModelState.availableModels.filter(model => model.id === nativeModelId)
          .map(model => ({ ...model, id: modelId })) }),
      resolveModelUpdate: ({ modelId: next }) => {
        if (next !== modelId) throw new PluginError({ code: 'qwen_account_model_restart_required',
          message: 'Restart Qwen Code with the selected model to change models.', details: { status: 'requires_restart' } });
        return { modelId: nativeModelId };
      },
    };
    return { env, args: ['--auth-type', protocol, '--model', modelId], models, dispose: () => directory.cleanup() };
  } catch (error) { directory.cleanup(); throw error; }
}
