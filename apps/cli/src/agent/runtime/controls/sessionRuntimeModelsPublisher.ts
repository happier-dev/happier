import type { Metadata } from '@/api/types';
import type {
  AgentSessionModel,
  AgentSessionModelsSnapshot,
  AgentSessionModelsSource,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { projectSessionMetadataAgentVocabularyWriteCompatibilityV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { ProviderBoundModelRef } from '@happier-dev/protocol';
import { areConnectedAccountSessionModelRefsEqual, type SessionActiveModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { isProviderSourceModelCatalogConfidenceUsable } from '@/providers/modelManagement/sourceCatalog';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { applyActiveModelFacts, projectBoundModelDescriptor } from '@/providers/sessions/applyActiveModelFacts';
import type { AuthorizedSessionModelTransitionTarget } from '@/providers/sessions/sessionModelTransitionCoordinator';

type SessionModelsState = NonNullable<Metadata['sessionModelsV1']>;
type SessionModel = SessionModelsState['availableModels'][number];

type ModelPublisherSession = Readonly<{
  getMetadataSnapshot(): Metadata | null;
  updateMetadataAsCurrentPublisher(
    updater: (current: Metadata) => Metadata,
    signal?: AbortSignal,
  ): Promise<void> | void;
  on(event: 'metadata-updated', listener: () => void): unknown;
  off(event: 'metadata-updated', listener: () => void): unknown;
}>;

function publisherAuthorityLostError(message: string): Error & {
  code: 'session_publisher_authority_lost';
  retryable: false;
} {
  return Object.assign(new Error(message), {
    code: 'session_publisher_authority_lost' as const,
    retryable: false as const,
  });
}

// Compare catalogs as the Session stores them: the client's metadata view adds the
// predecessor write aliases and the owner schema's key order, neither of which this
// publisher writes. Comparing raw JSON made every unrelated metadata update a rewrite.
function stateFingerprint(state: SessionModelsState | null): string {
  const stored = projectSessionMetadataAgentVocabularyWriteCompatibilityV1({ sessionModelsV1: state }).sessionModelsV1;
  return JSON.stringify(stored ?? null, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
    : value);
}

function stateForAgent(
  state: SessionModelsState | null,
  agentId: string,
): SessionModelsState | null {
  return state?.agentId === agentId ? state : null;
}

function mergeOptions(
  runtime: NonNullable<NonNullable<AgentSessionModelsSnapshot['models']>[number]['modelOptions']> | undefined,
  base: SessionModel['modelOptions'],
  suppressedOptionIds: readonly string[] | undefined = undefined,
): SessionModel['modelOptions'] {
  const output: NonNullable<SessionModel['modelOptions']> = [];
  const seen = new Set<string>();
  const suppressed = new Set(suppressedOptionIds ?? []);
  for (const option of [...(runtime ?? []), ...(base ?? [])]) {
    if (seen.has(option.id) || suppressed.has(option.id)) continue;
    seen.add(option.id);
    output.push({
      id: option.id,
      name: option.name,
      ...(option.description === undefined ? {} : { description: option.description }),
      ...(option.category === undefined ? {} : { category: option.category }),
      type: option.type,
      currentValue: option.currentValue,
      ...(option.options === undefined ? {} : { options: [...option.options] }),
      ...(option.groups === undefined ? {} : { groups: option.groups.map(group => ({ ...group, options: [...group.options] })) }),
      // Keep the producer-declared override rule with its current option contribution.
      ...(option.overridesWhenOn === undefined
        ? {}
        : { overridesWhenOn: { ...option.overridesWhenOn, optionIds: [...option.overridesWhenOn.optionIds] } }),
    });
  }
  return output.length > 0 ? output : undefined;
}

export function projectRuntimeModel(model: AgentSessionModel): SessionModel {
  const modelOptions = mergeOptions(model.modelOptions, undefined, model.suppressedModelOptionIds);
  return {
    id: model.id,
    name: model.name,
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.searchRank === undefined ? {} : { searchRank: model.searchRank }),
    ...(model.contextWindowTokens === undefined ? {} : { contextWindowTokens: model.contextWindowTokens }),
    ...(model.extendedContextModelId === undefined ? {} : { extendedContextModelId: model.extendedContextModelId }),
    ...(modelOptions ? { modelOptions } : {}),
  };
}

function mergeState(params: Readonly<{
  agentId: string;
  base: SessionModelsState | null;
  previous: SessionModelsState | null;
  runtime: AgentSessionModelsSnapshot;
  authoritativeSelection: SessionActiveModelSelection | null;
  observedAt: number;
}>): SessionModelsState | null {
  if (params.runtime.models === null && !params.runtime.currentModel) return mergeBaseState(params.previous, params.base);
  const availableModels: SessionModel[] = [];
  const indexById = new Map<string, number>();
  const suppressedOptionIdsByModelId = new Map<string, readonly string[]>();
  const preserveBaseCatalog = params.runtime.observedAt === 0
    && isProviderSourceModelCatalogConfidenceUsable(params.runtime.catalogConfidence);
  const currentFactsOnly = preserveBaseCatalog && (params.base?.updatedAt ?? 0) > 0;
  for (const runtimeModel of params.runtime.models ?? []) {
    if (currentFactsOnly && runtimeModel.id !== params.runtime.currentModelId) continue;
    const model: NonNullable<AgentSessionModelsSnapshot['models']>[number] = currentFactsOnly ? {
      id: runtimeModel.id,
      name: runtimeModel.name,
      contextWindowTokens: runtimeModel.contextWindowTokens,
      suppressedModelOptionIds: runtimeModel.suppressedModelOptionIds,
    } : runtimeModel;
    if (indexById.has(model.id)) continue;
    indexById.set(model.id, availableModels.length);
    if (model.suppressedModelOptionIds?.length) {
      suppressedOptionIdsByModelId.set(model.id, model.suppressedModelOptionIds);
    }
    availableModels.push(projectRuntimeModel(model));
  }
  for (const model of preserveBaseCatalog ? params.base?.availableModels ?? [] : []) {
    const existingIndex = indexById.get(model.id);
    if (existingIndex === undefined) {
      indexById.set(model.id, availableModels.length);
      availableModels.push(model);
      continue;
    }
    const existing = availableModels[existingIndex]!;
    const modelOptions = mergeOptions(
      existing.modelOptions,
      model.modelOptions,
      suppressedOptionIdsByModelId.get(model.id),
    );
    availableModels[existingIndex] = {
      ...existing,
      ...(existing.description === undefined && model.description !== undefined
        ? { description: model.description }
        : {}),
      ...(existing.searchRank === undefined && model.searchRank !== undefined
        ? { searchRank: model.searchRank }
        : {}),
      ...(
        existing.contextWindowTokens === undefined
        && model.contextWindowTokens !== undefined
          ? { contextWindowTokens: model.contextWindowTokens }
          : {}
      ),
      ...(
        existing.extendedContextModelId === undefined
        && model.extendedContextModelId !== undefined
          ? { extendedContextModelId: model.extendedContextModelId }
          : {}
      ),
      ...(modelOptions ? { modelOptions } : {}),
    };
  }
  if (availableModels.length === 0 && preserveBaseCatalog && !params.runtime.currentModel) return params.base;
  const active = params.authoritativeSelection;
  const previousActive = params.previous?.activeSelectionV1;
  if (params.runtime.catalogConfidence === 'account_unverified'
    && active && 'connectedAccountSelection' in active
    && previousActive && 'connectedAccountSelection' in previousActive
    && areConnectedAccountSessionModelRefsEqual(active.connectedAccountSelection, previousActive.connectedAccountSelection)) {
    // Private Agent telemetry cannot replace the catalog row admitted for this exact route.
    const admitted = params.previous?.availableModels.find(model => model.id === active.selection.modelId);
    if (admitted) {
      const existingIndex = indexById.get(admitted.id);
      if (existingIndex === undefined) availableModels.push(admitted);
      else availableModels[existingIndex] = admitted;
    }
  }
  const candidates = [
    active?.selection.modelId,
    params.runtime.currentModelId ?? undefined,
    params.previous?.currentModelId,
    params.base?.currentModelId,
  ];
  const currentModelId = candidates.find((candidate) =>
    typeof candidate === 'string' && candidate.length > 0);
  if (!currentModelId) return null;
  return {
    v: 1,
    agentId: params.agentId,
    updatedAt: params.runtime.observedAt === 0 ? (preserveBaseCatalog ? params.base?.updatedAt ?? 0 : 0) : params.observedAt,
    currentModelId,
    availableModels,
    ...(params.runtime.currentModel?.id === currentModelId ? { currentModel: projectRuntimeModel(params.runtime.currentModel) } : {}),
    ...(params.previous?.activeSelectionV1
      ? { activeSelectionV1: params.previous.activeSelectionV1 }
      : {}),
  };
}

function mergeBaseState(
  canonical: SessionModelsState | null,
  legacyAcp: SessionModelsState | null,
): SessionModelsState | null {
  if (!canonical) return legacyAcp;
  if (!legacyAcp) return canonical;
  // Compatibility aliases are observations of one catalog, not independent membership sources.
  return legacyAcp.updatedAt > canonical.updatedAt ? legacyAcp : canonical;
}

function applyRuntimeReasoningEffort(
  state: SessionModelsState,
  runtime: AgentSessionModelsSnapshot,
  binding: Metadata['providerBindingV1'],
): SessionModelsState {
  const effort = runtime.currentReasoningEffort;
  if (!effort || !binding?.model || effort.providerConnectionId !== binding.connectionId
    || effort.modelId !== binding.model.id || effort.modelId !== state.currentModelId
    || runtime.currentModelEvidence === 'request_ack'
    || (runtime.currentModelId !== effort.modelId && !(runtime.currentModelId === null && effort.value === null))) {
    return state;
  }
  const modelIndex = state.availableModels.findIndex(model => model.id === effort.modelId);
  // Private catalog telemetry has no membership claim. The matching native
  // observation can still update the descriptor the binding already admitted.
  const boundDescriptor = runtime.catalogConfidence === 'account_unverified' ? projectBoundModelDescriptor(binding.model) : undefined;
  const model = state.currentModel ?? state.availableModels[modelIndex] ?? boundDescriptor;
  const options = mergeOptions(model?.modelOptions, boundDescriptor?.modelOptions, runtime.currentModel?.suppressedModelOptionIds);
  const optionIndex = options?.findIndex(option => option.id === PROVIDER_REASONING_EFFORT_OPTION_ID) ?? -1;
  const option = options?.[optionIndex];
  if (!model || !options || !option) return state;
  // Native Agents can report their disabled level as "off"; use the bound model's option value.
  const currentValue = effort.value === 'off' && option.options?.some(choice => choice.value === 'none')
    && !option.options.some(choice => choice.value === 'off') ? 'none' : effort.value;
  const observedModel = { ...model, modelOptions: options.with(optionIndex, { ...option, currentValue }) };
  return {
    ...state,
    ...(state.currentModel || modelIndex === -1
      ? { currentModel: observedModel }
      : { availableModels: state.availableModels.with(modelIndex, observedModel) }),
  };
}

export function readObservedRuntimeModelId(snapshot: AgentSessionModelsSnapshot | undefined): string | null {
  return snapshot?.currentModelEvidence === 'request_ack' ? null : readNonBlankOpaqueIdentifier(snapshot?.currentModelId);
}

export function createSessionRuntimeModelsPublisher(params: Readonly<{
  agentId: string;
  agentTargetKey?: string;
  runnerProcessIdentity?: Readonly<{
    pid: number;
    processStartTimeMs: number;
  }> | null;
  initialActiveSelection?: SessionActiveModelSelection | null;
  initialActiveTarget?: AuthorizedSessionModelTransitionTarget;
  startupSignal?: AbortSignal;
  applyInitialMetadata?: (metadata: Metadata) => Metadata;
  session: ModelPublisherSession;
  source: AgentSessionModelsSource;
  publishSharedModelPresentation?: (modelId: string) => Promise<void>;
}>): Readonly<{
  publishActiveSelection(input: Readonly<{
    selection: ProviderBoundModelRef;
    activeSelectionV1: SessionActiveModelSelection | null;
    publishActive(): Promise<void>;
  }>): Promise<void>;
  releaseActiveSelectionAuthority(input: Readonly<{
    selection: ProviderBoundModelRef;
  }>): Promise<void>;
  flush(): Promise<void>;
  stopAndDrain(): Promise<void>;
  dispose(): void;
}> {
  let stopped = false;
  let runtime = params.source.read();
  const applyStartupTargetFacts = (
    metadata: Metadata,
    target: AuthorizedSessionModelTransitionTarget,
  ): Metadata => {
    const currentModelId = runtime.currentModelId;
    // The runtime owns the observation; the admitted launch target supplies
    // descriptors/binding without becoming a second current-model producer.
    const observedMetadata = !stateForAgent(metadata.sessionModelsV1 ?? null, params.agentId)
      && typeof currentModelId === 'string' && currentModelId.length > 0
      ? { ...metadata, sessionModelsV1: { v: 1 as const, agentId: params.agentId,
          updatedAt: 0, currentModelId, availableModels: [] } }
      : metadata;
    return applyActiveModelFacts(observedMetadata, target, params.agentId,
      params.initialActiveSelection ?? null);
  };
  // Current-model/context telemetry does not observe the available catalog again.
  const catalogFingerprint = (snapshot: AgentSessionModelsSnapshot): string => JSON.stringify(
    snapshot.models?.map(({ contextWindowTokens: _context, ...model }) => model) ?? null,
  );
  let runtimeCatalogFingerprint = catalogFingerprint(runtime);
  let runtimeObservedAt = runtime.observedAt ?? (runtime.models === null ? 0 : Date.now());
  // Startup's accepted binding/facts and the first runtime catalog share one
  // publisher mutation. Consume the target once so later observations cannot
  // restore a superseded startup binding.
  let initialActiveTarget = params.initialActiveTarget ?? null;
  const metadataSnapshot = params.session.getMetadataSnapshot();
  const initialMetadata = initialActiveTarget && metadataSnapshot
    ? applyStartupTargetFacts(metadataSnapshot, initialActiveTarget)
    : metadataSnapshot;
  let canonicalBase = stateForAgent(
    initialMetadata?.sessionModelsV1 ?? null,
    params.agentId,
  );
  let legacyAcpBase = stateForAgent(
    initialMetadata?.acpSessionModelsV1 ?? null,
    params.agentId,
  );
  let observedLegacyAcpFingerprint = stateFingerprint(
    initialMetadata?.acpSessionModelsV1 ?? null,
  );
  let lastPublished: SessionModelsState | null = null;
  let lastSharedModelId: string | null = null;
  let pending: Promise<void> = Promise.resolve();
  let terminalError: unknown = null;
  // The last save the Home didn't answer. It stops nothing: the next one writes what is current by then.
  let unansweredError: unknown = null;
  let authoritativeSelection =
    params.initialActiveSelection
    && params.runnerProcessIdentity
    && params.initialActiveSelection.runner.pid
      === params.runnerProcessIdentity.pid
    && params.initialActiveSelection.runner.processStartTimeMs
      === params.runnerProcessIdentity.processStartTimeMs
    && params.initialActiveSelection.selection.agentTargetKey
      === params.agentTargetKey
      ? params.initialActiveSelection
      : null;
  let publicationSuppressed = false;
  let publicationRequestedWhileSuppressed = false;

  const stopAcceptingPublications = (): void => {
    if (stopped) return;
    stopped = true;
    unsubscribe.dispose();
    if (!params.publishSharedModelPresentation) params.session.off('metadata-updated', onMetadataUpdated);
  };

  const retainTerminalError = (error: unknown): void => {
    if (classifyServerEndpointError(error).retryable) {
      unansweredError = error;
      return;
    }
    terminalError ??= error;
    if (
      typeof (error as { code?: unknown } | null)?.code === 'string'
      && (error as { code: string }).code
        === 'session_publisher_authority_lost'
    ) {
      stopAcceptingPublications();
    }
  };

  const throwTerminalError = (): void => {
    if (terminalError !== null) throw terminalError;
  };

  const throwSaveError = (): void => {
    throwTerminalError();
    if (unansweredError !== null) throw unansweredError;
  };

  const ownOperation = (operation: Promise<void>): void => {
    pending = operation.then(() => { unansweredError = null; }, (error: unknown) => {
      retainTerminalError(error);
    });
  };

  const publish = (): void => {
    if (publicationSuppressed) {
      publicationRequestedWhileSuppressed = true;
      return;
    }
    const operation = pending.then(async () => {
      throwTerminalError();
      if (stopped) return;
      if (params.publishSharedModelPresentation) {
        const modelId = readObservedRuntimeModelId(runtime);
        if (modelId && modelId !== lastSharedModelId) {
          // Only a name to show: a failed write never stops the Session. The next report tries again.
          await params.publishSharedModelPresentation(modelId).then(() => { lastSharedModelId = modelId; }, () => {});
        }
        return;
      }
      const startupTarget = initialActiveTarget;
      const observedMetadata = params.session.getMetadataSnapshot();
      const metadata = startupTarget && observedMetadata
        ? applyStartupTargetFacts(observedMetadata, startupTarget)
        : observedMetadata;
      const observedCurrent = observedMetadata?.sessionModelsV1 ?? null;
      const current = stateForAgent(metadata?.sessionModelsV1 ?? null, params.agentId);
      const base = mergeBaseState(canonicalBase, legacyAcpBase);
      const merged = mergeState({
        agentId: params.agentId,
        base: runtime.observedAt === 0 ? mergeBaseState(current, base) : base,
        previous: current,
        runtime,
        observedAt: runtimeObservedAt,
        authoritativeSelection,
      });
      const desired = merged
        ? {
            ...applyRuntimeReasoningEffort(merged, runtime, metadata?.providerBindingV1),
            activeSelectionV1: authoritativeSelection ?? undefined,
          }
        : null;
      if (!startupTarget && stateFingerprint(observedCurrent) === stateFingerprint(desired)) {
        lastPublished = desired;
        return;
      }
      lastPublished = desired;
      await params.session.updateMetadataAsCurrentPublisher((metadata) => {
        const withTarget = startupTarget ? applyStartupTargetFacts(metadata, startupTarget) : metadata;
        const current = startupTarget && params.applyInitialMetadata ? params.applyInitialMetadata(withTarget) : withTarget;
        if (desired) return { ...current, sessionModelsV1: desired };
        const { sessionModelsV1: _removed, ...rest } = current;
        return rest;
      }, startupTarget ? params.startupSignal : undefined);
      initialActiveTarget = null;
    });
    ownOperation(operation);
  };

  const onMetadataUpdated = (): void => {
    const metadata = params.session.getMetadataSnapshot();
    const canonical = metadata?.sessionModelsV1 ?? null;
    const legacyAcp = metadata?.acpSessionModelsV1 ?? null;
    const canonicalWasPublished = stateFingerprint(canonical) === stateFingerprint(lastPublished);
    const legacyAcpFingerprint = stateFingerprint(legacyAcp);
    const legacyAcpChanged = legacyAcpFingerprint !== observedLegacyAcpFingerprint;
    if (canonicalWasPublished && !legacyAcpChanged) return;
    if (!canonicalWasPublished) {
      canonicalBase = stateForAgent(canonical, params.agentId);
    }
    if (legacyAcpChanged) {
      legacyAcpBase = stateForAgent(legacyAcp, params.agentId);
      observedLegacyAcpFingerprint = legacyAcpFingerprint;
    }
    publish();
  };
  if (!params.publishSharedModelPresentation) params.session.on('metadata-updated', onMetadataUpdated);
  const unsubscribe = params.source.subscribe((snapshot) => {
    if (stopped) return;
    if (params.publishSharedModelPresentation) {
      runtime = snapshot;
      publish();
      return;
    }
    const fingerprint = catalogFingerprint(snapshot);
    // The observation time dates the catalog, not each re-observation: a repeated identical
    // catalog keeps its time so an unchanged Turn publishes nothing. Zero (static/current-only
    // facts) and a first catalog are always taken.
    const catalogChanged = fingerprint !== runtimeCatalogFingerprint;
    if (snapshot.observedAt === 0 || (snapshot.observedAt !== undefined && (catalogChanged || runtimeObservedAt === 0))) {
      runtimeObservedAt = snapshot.observedAt;
    } else if (snapshot.observedAt === undefined && snapshot.models !== null && catalogChanged) runtimeObservedAt = Date.now();
    runtimeCatalogFingerprint = fingerprint;
    runtime = snapshot;
    publish();
  });

  return Object.freeze({
    publishActiveSelection: async (input) => {
      await pending;
      throwTerminalError();
      const operation = pending.then(async () => {
        if (stopped) {
          throw publisherAuthorityLostError(
            'Session runtime model publisher is stopped',
          );
        }
        const previousAuthority = authoritativeSelection;
        const ownRunner = params.runnerProcessIdentity;
        if (
          input.activeSelectionV1 && (!ownRunner
          || ownRunner.pid !== input.activeSelectionV1.runner.pid
          || ownRunner.processStartTimeMs
            !== input.activeSelectionV1.runner.processStartTimeMs
          || input.selection.agentTargetKey
            !== input.activeSelectionV1.selection.agentTargetKey
          || input.selection.providerConnectionId
            !== input.activeSelectionV1.selection.providerConnectionId
          || input.selection.modelId
            !== input.activeSelectionV1.selection.modelId)
        ) {
          throw new Error(
            'Active model publication requires the current host process witness and exact selection',
          );
        }
        authoritativeSelection = input.activeSelectionV1;
        publicationSuppressed = true;
        publicationRequestedWhileSuppressed = false;
        try {
          await input.publishActive();
        } catch (error) {
          // An unanswered save changes nothing about what runs; the next publication carries it.
          if (!classifyServerEndpointError(error).retryable) authoritativeSelection = previousAuthority;
          throw error;
        } finally {
          publicationSuppressed = false;
        }
      });
      ownOperation(operation);
      await operation;
      const shouldPublish = publicationRequestedWhileSuppressed || authoritativeSelection !== null;
      publicationRequestedWhileSuppressed = false;
      if (shouldPublish) publish();
      await pending;
      throwSaveError();
    },
    releaseActiveSelectionAuthority: async (input) => {
      await pending;
      throwTerminalError();
      if (stopped) {
        throw publisherAuthorityLostError(
          'Session runtime model publisher is stopped',
        );
      }
      if (
        authoritativeSelection
        && (
          authoritativeSelection.selection.agentTargetKey
            !== input.selection.agentTargetKey
          || authoritativeSelection.selection.providerConnectionId
            !== input.selection.providerConnectionId
          || authoritativeSelection.selection.modelId
            !== input.selection.modelId
        )
      ) {
        return;
      }
      authoritativeSelection = null;
      publish();
      await pending;
      throwSaveError();
    },
    flush: async () => {
      await pending;
      throwSaveError();
    },
    stopAndDrain: async () => {
      stopAcceptingPublications();
      await pending;
      throwSaveError();
    },
    dispose() {
      stopAcceptingPublications();
    },
  });
}
