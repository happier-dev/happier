import type { AgentModelConfig } from '@happier-dev/agents';
import type { AgentModelDescriptor, ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';
import { resolveModelStructuredOutputSupport } from '@happier-dev/protocol/models/descriptor';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';

/** Native catalog membership can use the Agent's publication contract; explicit model evidence wins. */
export function projectNativeModelStructuredOutputCapabilities<Model extends Pick<AgentModelDescriptor, 'id' | 'capabilities'>>(
  models: readonly Model[],
  agentFormats?: readonly string[] | null,
): Model[] {
  return models.map(model => {
    const support = resolveModelStructuredOutputSupport({ model, catalogModel: true, endpointProtocol: null, agentFormats });
    return support === 'unknown' && model.capabilities?.structuredOutput === undefined && model.id !== 'default'
      ? model
      : { ...model, capabilities: { ...model.capabilities, structuredOutput: support } };
  });
}

/** Project Provider membership into the native Agent's model catalog. */
export function projectNativeCatalogModels(
  models: readonly ProviderModelDescriptorV1[],
  modelConfig: AgentModelConfig | null,
  agentFormats?: readonly string[] | null,
): AgentModelDescriptor[] {
  const nativeModels = new Map(modelConfig?.staticModels?.map(model => [model.id, model]));
  return projectNativeModelStructuredOutputCapabilities([{ id: 'default', name: 'Default' }, ...models.filter(model => model.id !== 'default').map(model => {
    const native = nativeModels.get(model.id);
    const nativeWindow = native?.contextWindowTokens;
    const nativeEffort = native?.modelOptions?.find(option => option.id === PROVIDER_REASONING_EFFORT_OPTION_ID)?.currentValue;
    const effort = model.capabilities?.reasoningControls === 'unsupported' ? undefined
      : model.modelOptions?.find(option => option.id === PROVIDER_REASONING_EFFORT_OPTION_ID);
    // A native default can only select a tier that this catalog offers.
    const modelOptions = effort && nativeEffort !== undefined && nativeEffort !== effort.currentValue
      && effort.options?.some(tier => tier.value === nativeEffort)
      ? model.modelOptions?.map(option => option === effort ? { ...effort, currentValue: nativeEffort } : option)
      : undefined;
    // Provider observations establish membership and API facts, not a larger
    // native Agent window. Unknown native sizes keep the observed fact unchanged.
    if (nativeWindow === undefined && modelOptions === undefined) return model;
    return {
      ...model,
      ...(nativeWindow === undefined ? {} : { contextWindowTokens: Math.min(nativeWindow, model.contextWindowTokens ?? nativeWindow) }),
      ...(modelOptions ? { modelOptions } : {}),
    };
  })], agentFormats);
}
