import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionConfigurationSnapshot, AgentSessionProviderBinding, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  isProviderThinkingSwitchValue, readProviderReasoningEffortOption, readProviderReasoningEffortSelection,
} from '@happier-dev/plugin-sdk/providers';

import { asRecord } from '../runtime/server/openCodeParsing.js';
import { assertOpenCodeProviderConfigLiteral, OPENCODE_CONFIG_CONTENT_ENV_KEY } from './adapter.js';
import { readOpenCodeConfigPart, type OpenCodeConfigPart } from '../runtime/server/opencodeConfigContent.js';

export function readOpenCodeProviderConfigPart(
  binding: AgentSessionProviderBinding | undefined,
  env: Readonly<Record<string, string>> | undefined,
  options: ConfigurationOptions | undefined,
): OpenCodeConfigPart | undefined {
  if (binding === undefined) return undefined;
  const content = env?.[OPENCODE_CONFIG_CONTENT_ENV_KEY];
  if (binding.materialization.kind !== 'spawnEnv' || content === undefined) {
    throw new Error('OpenCode Provider binding requires its prepared inline config');
  }
  const config = readOpenCodeConfigPart(content);
  const effort = readProviderReasoningEffortSelection(options);
  if (effort && !isProviderThinkingSwitchValue(effort)
    && binding.model.capabilities?.reasoningControls !== 'unsupported'
    && !readProviderReasoningEffortOption(binding.model)) {
    const model = readBoundProviderModel(config);
    if (model && model.variants === undefined) {
      assertOpenCodeProviderConfigLiteral([effort]);
      Object.assign(model, { variants: { [effort]: { reasoningEffort: effort } } });
    }
  }
  return config;
}

type ConfigurationOptions = AgentSessionConfigurationSnapshot['options'];

function readBoundProviderModel(config: OpenCodeConfigPart | undefined) {
  if (typeof config?.model !== 'string') return undefined;
  const separator = config.model.indexOf('/');
  if (separator <= 0) return undefined;
  const providerId = config.model.slice(0, separator);
  const modelId = config.model.slice(separator + 1);
  const provider = asRecord(asRecord(config.provider)?.[providerId]);
  return asRecord(asRecord(provider?.models)?.[modelId]);
}

/** Legacy Responses drivers cannot send extraBody from the bound model or its selected variant. */
function readUnsupportedProviderRequestOption(
  config: OpenCodeConfigPart | undefined,
  options: ConfigurationOptions | undefined,
): Readonly<{ code: 'provider_model_config_option_unsupported'; severity: 'error'; message: string }> | undefined {
  const model = readBoundProviderModel(config);
  const effort = readProviderReasoningEffortSelection(options);
  const variant = effort ? asRecord(asRecord(model?.variants)?.[effort]) : null;
  const routing = asRecord(model?.options)?.extraBody !== undefined;
  if (!routing && variant?.extraBody === undefined) return undefined;
  return {
    code: 'provider_model_config_option_unsupported',
    severity: 'error',
    message: routing
      ? 'Provider request routing requires an OpenCode V2 managed server.'
      : 'Provider thinking selection requires an OpenCode V2 managed server.',
  };
}

export function requireOpenCodeProviderRequestBodySupport(
  config: OpenCodeConfigPart | undefined,
  options: ConfigurationOptions | undefined,
  supportsResponsesExtraBody: boolean,
): void {
  if (supportsResponsesExtraBody) return;
  const refusal = readUnsupportedProviderRequestOption(config, options);
  if (refusal) throw new PluginError(refusal);
}

export function withOpenCodeProviderRequestBodySupport(
  runtime: AgentSessionRuntime,
  config: OpenCodeConfigPart | undefined,
  supportsResponsesExtraBody: boolean,
): AgentSessionRuntime {
  if (supportsResponsesExtraBody || !config || !runtime.updateConfiguration) return runtime;
  const updateConfiguration = runtime.updateConfiguration.bind(runtime);
  return {
    ...runtime,
    async updateConfiguration(request, options) {
      const refusal = readUnsupportedProviderRequestOption(config, request.options);
      if (refusal) return { status: 'rejected', diagnostic: refusal };
      return await updateConfiguration(request, options);
    },
  };
}
