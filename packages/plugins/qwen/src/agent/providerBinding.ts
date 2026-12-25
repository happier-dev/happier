import { isRecord, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { projectAnthropicNativeBasePath } from '@happier-dev/plugin-sdk/providers';
import { projectProviderSessionFailureCause } from '@happier-dev/plugin-sdk/sessions';
import type {
  AgentAcpModelControls,
  AgentAcpTerminalEvidence,
  AgentProviderBindingAdapter,
  AgentProviderBindingMaterializeInput,
  AgentSessionProviderBinding,
} from '@happier-dev/plugin-sdk/agents/runtime';

export const QWEN_PROVIDER_SECRET_ENV_KEY = 'HAPPIER_QWEN_PROVIDER_API_KEY';
export const QWEN_PROVIDER_SETTINGS_PATH = 'settings.json';
export const QWEN_PROVIDER_SETTINGS_ENV_KEY = 'QWEN_CODE_SYSTEM_SETTINGS_PATH';
export const QWEN_PROVIDER_OWNED_ENV_KEYS = Object.freeze([QWEN_PROVIDER_SECRET_ENV_KEY, QWEN_PROVIDER_SETTINGS_ENV_KEY] as const);

function sameTransport(left: AgentProviderBindingMaterializeInput['binding']['runtimeCredentialTransport'], right: AgentProviderBindingMaterializeInput['credential'] extends infer T ? T extends { transport: infer U } ? U : never : never): boolean {
  return left !== null && JSON.stringify(left) === JSON.stringify(right);
}

function assertCredential(input: AgentProviderBindingMaterializeInput, protocol: 'openai-chat' | 'openai-responses' | 'anthropic'): string {
  if (input.credential.kind !== 'apiKey') throw new Error('Qwen Provider transport requires an API key');
  const { transport, value } = input.credential;
  if (!value || !sameTransport(input.binding.runtimeCredentialTransport, transport)
    || !transport.protocols.includes(protocol) || !transport.uses.includes('runtime')
    || transport.destination.kind !== 'httpHeader'
    || transport.destination.name.toLowerCase() !== 'authorization'
    || transport.destination.format !== 'bearer') {
    throw new Error('Qwen Provider binding credential does not match its selected transport');
  }
  return value;
}

/** The sign-in type Qwen launches a kind of connection with. */
function qwenAuthType(protocol: string): 'openai' | 'anthropic' {
  return protocol === 'anthropic' ? 'anthropic' : 'openai';
}

export const QWEN_PROVIDER_BINDING_ADAPTER = {
  v: 1,
  adapterVersion: 1,
  prepare: () => ({ v: 1 as const, materialization: 'configFile' as const }),
  materialize(input) {
    if (input.prepared.materialization !== 'configFile') throw new Error('Qwen requires its settings file');
    const endpointProtocol = input.binding.endpoint.protocol;
    // Return the literal itself: neither a negated check nor `||` narrows the open protocol string.
    const protocol = endpointProtocol === 'openai-chat' ? 'openai-chat' as const
      : endpointProtocol === 'openai-responses' ? 'openai-responses' as const
        : endpointProtocol === 'anthropic' ? 'anthropic' as const : null;
    if (!protocol) throw new Error('Qwen supports OpenAI Chat, OpenAI Responses or Anthropic providers only');
    const model = input.binding.selection.model;
    const apiKey = assertCredential(input, protocol);
    const customHeaders = input.binding.endpoint.publicHeaders;
    const authType = qwenAuthType(protocol);
    // Qwen adds /v1/messages to an Anthropic address itself.
    const baseUrl = protocol === 'anthropic' ? projectAnthropicNativeBasePath(input.binding.endpoint.normalizedUrl).replace(/\/$/u, '')
      : input.binding.endpoint.normalizedUrl;
    return {
      v: 1 as const,
      kind: 'configFile' as const,
      env: [{ name: QWEN_PROVIDER_SECRET_ENV_KEY, value: apiKey, source: 'provider' as const },
        { name: QWEN_PROVIDER_SETTINGS_ENV_KEY, value: null, source: 'provider' as const }],
      files: [{ relativePath: QWEN_PROVIDER_SETTINGS_PATH, utf8: JSON.stringify({
        $version: 4,
        modelProviders: { [authType]: [{ id: model.id, envKey: QWEN_PROVIDER_SECRET_ENV_KEY, baseUrl,
          ...(protocol === 'openai-responses' ? { wireApi: 'responses' as const } : {}),
          ...(Object.keys(customHeaders).length ? { generationConfig: { customHeaders } } : {}) }] },
        security: { auth: { selectedType: authType } },
        model: { name: model.id, baseUrl },
      }) }],
    };
  },
} satisfies AgentProviderBindingAdapter;

export function projectQwenProviderRefusal(evidence: AgentAcpTerminalEvidence): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error') return null;
  // Qwen Code 0.29.4 reports an unknown native model as invalid params.
  if (evidence.code === -32602
    && /^Invalid params: Model '.*' not found for authType '(?:openai(?:-responses)?|anthropic)'$/u.test(evidence.message)) {
    return {
      code: 'acp_configuration_update_failed',
      severity: 'error',
      message: 'Qwen Code could not select the model for the bound Provider.',
      details: { v: 1, source: 'agent_session_error', failureCause: {
        code: 'native_model_not_selectable', phase: 'turn_start',
        failureReason: 'model_selection_required', providerErrorCode: evidence.code,
      } },
    };
  }
  // Qwen Code 0.29.4 puts the upstream status at the start of ACP error.data.details.
  // Keep the HTTP fact and leave the rest of the upstream message private.
  if (evidence.code === -32603 && isRecord(evidence.data)
    && typeof evidence.data.details === 'string' && /^401(?:\s|$)/u.test(evidence.data.details)) {
    const failureCause = projectProviderSessionFailureCause(evidence, 'turn', { httpStatus: 401 });
    if (failureCause) return {
      code: 'acp_turn_failed',
      severity: 'error',
      message: 'Qwen Code could not authenticate with the selected Provider.',
      details: { v: 1, source: 'auth_error', requestErrorCode: evidence.code, failureCause },
    };
  }
  // Qwen Code 0.29.4 reports missing OpenAI launch credentials via ACP authRequired.
  if (evidence.code !== -32000 || !isRecord(evidence.data)
    || !Array.isArray(evidence.data.authMethods)
    || !evidence.data.authMethods.some(method => isRecord(method) && method.id === 'openai')) return null;
  const code = 'provider_endpoint_auth_required';
  return {
    code,
    severity: 'error',
    message: 'Qwen Code could not authenticate with the selected Provider.',
    details: { v: 1, source: 'auth_error', failureCause: {
      code, phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: evidence.code,
    } },
  };
}

export function qwenProviderLaunchArgs(binding: AgentSessionProviderBinding): readonly string[] {
  if (binding.materialization.kind !== 'configFile'
    || binding.materialization.relativePaths.length !== 1
    || binding.materialization.relativePaths[0] !== QWEN_PROVIDER_SETTINGS_PATH) {
    throw new Error('Qwen requires its canonical Provider settings file');
  }
  return ['--auth-type', qwenAuthType(binding.upstream.protocol), '--model', binding.model.id];
}

export function qwenProviderModelControls(binding: AgentSessionProviderBinding): AgentAcpModelControls {
  const canonical = binding.model.id;
  // Qwen launches both OpenAI wire APIs with --auth-type openai. ACP model controls
  // qualify Responses entries by their wire API.
  const nativeAuthType = binding.upstream.protocol === 'openai-responses' ? 'openai-responses' : qwenAuthType(binding.upstream.protocol);
  const qualified = `${canonical}(${nativeAuthType})`;
  const decode = (id: string) => id === qualified ? canonical : id;
  return {
    catalogConfidence: 'account_unverified',
    projectModel: (_raw, model) => model,
    projectModelId: ({ modelId }) => decode(modelId),
    projectModelState: ({ normalizedModelState }) => ({
      currentModelId: decode(normalizedModelState.currentModelId),
      availableModels: normalizedModelState.availableModels.filter(model => model.id === qualified)
        .map(model => ({ ...model, id: canonical, name: binding.model.name })),
    }),
    resolveModelUpdate: ({ modelId }) => {
      if (modelId !== canonical && modelId !== qualified) throw new Error('Restart Qwen Code to apply a different Provider model');
      return { modelId: qualified };
    },
  };
}
