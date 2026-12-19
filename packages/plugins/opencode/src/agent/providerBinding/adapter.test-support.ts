import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import type { AgentProviderBindingMaterializeInput, AgentProviderBindingPrepareInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { OPENCODE_CONFIG_CONTENT_ENV_KEY, OPENCODE_PROVIDER_BINDING_ADAPTER_V1 } from './adapter.js';

export const connectionId = ProviderConnectionIdSchema.parse('pc_openrouter_work');

export function prepareInput(
  overrides: Partial<AgentProviderBindingPrepareInput> = {},
): AgentProviderBindingPrepareInput {
  return {
    v: 1,
    agentTargetKey: 'backend:opencode:built_in',
    connectionId,
    ...overrides,
  };
}

export function materializeInput(
  overrides: Partial<AgentProviderBindingMaterializeInput> = {},
): AgentProviderBindingMaterializeInput {
  return {
    v: 1,
    binding: {
      v: 1,
      agentTargetKey: 'backend:opencode:built_in',
      selection: { connectionId, model: { id: 'vendor/model', name: 'Vendor model' } },
      contributionKey: 'happier.provider.openrouter/openrouter',
      endpoint: {
        endpointTemplateId: 'openrouter-openai-chat',
        normalizedUrl: 'https://openrouter.ai/api/v1',
        protocol: 'openai-chat',
        publicHeaders: {},
      },
      runtimeCredentialTransport: null,
      compatibilityFingerprint: 'pcf1:opencode-fixture',
    },
    prepared: OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare(prepareInput()),
    credential: { kind: 'none' },
    ...overrides,
  };
}

export function inlineConfigText(output: Awaited<ReturnType<typeof OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize>>) {
  if (output.kind !== 'spawnEnv') throw new Error('Expected OpenCode environment materialization');
  const content = output.env.find(({ name }) => name === OPENCODE_CONFIG_CONTENT_ENV_KEY)?.value;
  if (typeof content !== 'string') throw new Error('Expected prepared inline config');
  return content;
}

export function inlineConfig(output: Awaited<ReturnType<typeof OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize>>) {
  return JSON.parse(inlineConfigText(output)) as Readonly<Record<string, unknown>>;
}
