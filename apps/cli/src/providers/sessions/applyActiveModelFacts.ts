import type { ProviderModelDescriptorV1 } from '@happier-dev/protocol';
import { applySessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import type { SessionActiveModelSelection } from '@happier-dev/protocol/providers/selection/v2';

import type { Metadata } from '@/api/types';
import type { AuthorizedSessionModelTransitionTarget } from '@/providers/sessions/sessionModelTransitionCoordinator';

type SessionModel = NonNullable<Metadata['sessionModelsV1']>['availableModels'][number];

export function projectBoundModelDescriptor(providerDescriptor: ProviderModelDescriptorV1): SessionModel {
  return {
    id: providerDescriptor.id,
    name: providerDescriptor.name,
    ...(providerDescriptor.description === undefined
      ? {}
      : { description: providerDescriptor.description }),
    ...(providerDescriptor.contextWindowTokens === undefined
      ? {}
      : { contextWindowTokens: providerDescriptor.contextWindowTokens }),
    ...(providerDescriptor.extendedContextModelId === undefined
      ? {}
      : { extendedContextModelId: providerDescriptor.extendedContextModelId }),
    ...(providerDescriptor.modelOptions === undefined
      ? {}
      : {
          modelOptions: providerDescriptor.modelOptions.map((option) => ({
            id: option.id,
            name: option.name,
            ...(option.description === undefined
              ? {}
              : { description: option.description }),
            type: option.type,
            currentValue: option.currentValue,
            ...(option.options === undefined
              ? {}
              : {
                  options: option.options.map((value) => ({
                    value: value.value,
                    name: value.name,
                    ...(value.description === undefined
                      ? {}
                      : { description: value.description }),
                  })),
                }),
            // Producer-declared; only the authoring agent knows what its own toggle does,
            // so this hand-enumerated projection must carry it through verbatim.
            ...(option.overridesWhenOn === undefined
              ? {}
              : { overridesWhenOn: { ...option.overridesWhenOn, optionIds: [...option.overridesWhenOn.optionIds] } }),
          })),
        }),
  };
}

type ActiveModelFactsTarget = Readonly<{
  selection: Pick<AuthorizedSessionModelTransitionTarget['selection'], 'modelId'>;
  sessionBindingMetadata: AuthorizedSessionModelTransitionTarget['sessionBindingMetadata'];
  providerBinding: Pick<NonNullable<AuthorizedSessionModelTransitionTarget['providerBinding']>, 'model'> | null;
}>;

export function applyActiveModelFacts(
  metadata: Metadata,
  target: ActiveModelFactsTarget,
  agentId: string,
  activeSelectionV1: SessionActiveModelSelection | null,
): Metadata {
  const withBinding = applySessionProviderBindingMetadataV1(
    metadata,
    target.sessionBindingMetadata,
  ) as Metadata;
  const existingState = withBinding.sessionModelsV1;
  // Explicitly absent execution evidence updates the route/binding only. The
  // required currentModelId cannot be invented from the configured selector.
  if (activeSelectionV1 === null && existingState?.agentId !== agentId) {
    const { sessionModelsV1: _staleState, ...withoutObservedModel } = withBinding;
    return withoutObservedModel;
  }
  const state = existingState?.agentId === agentId ? existingState : {
    v: 1 as const,
    agentId,
    updatedAt: 0,
    currentModelId: target.selection.modelId,
    availableModels: [],
  };
  const {
    activeSelectionV1: _staleActiveSelection,
    ...stateWithoutActiveSelection
  } = state;

  const existing = state.availableModels.find(
    (model) => model.id === target.selection.modelId,
  );
  const providerDescriptor = target.providerBinding?.model;
  const activeDescriptor = providerDescriptor ? projectBoundModelDescriptor(providerDescriptor) : existing ?? {
    id: target.selection.modelId,
    name: target.selection.modelId,
  };
  const availableModels = state.availableModels.some(
    (model) => model.id === activeDescriptor.id,
  )
    ? state.availableModels.map((model) =>
        model.id === activeDescriptor.id ? activeDescriptor : model)
    : [...state.availableModels, activeDescriptor];
  return {
    ...withBinding,
    sessionModelsV1: {
      ...stateWithoutActiveSelection,
      agentId,
      updatedAt: state.updatedAt,
      currentModelId: activeSelectionV1 === null ? state.currentModelId : target.selection.modelId,
      availableModels,
      ...(activeSelectionV1 ? { activeSelectionV1 } : {}),
    },
  };
}
